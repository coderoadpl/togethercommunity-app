import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { LanguageProvider } from '../../../i18n/index.js';
import { pl } from '../../../i18n/pl.js';
import { en } from '../../../i18n/en.js';
import { languagePreference } from '../../../theme-mode.js';
import { EmailTab } from './EmailTab.js';

const now = '2026-07-27T10:00:00.000Z';

const sesSettings = {
  ok: true,
  data: {
    credentialsConfigured: true,
    smtpConfigured: true,
    resendConfigured: true,
    platformPool: { used: 25, limit: 1000 },
    webhookUrl: 'https://app.test/api/webhooks/ses/webhook-token',
    webhookEndpointStale: false,
    lastSnsDelivery: null,
    settings: {
      tenantId: 'tenant-1',
      fromAddress: 'news@tenant.test',
      fromName: 'Tenant',
      identity: 'tenant.test',
      identityVerifiedAt: now,
      identityCheckedAt: '2026-07-20T10:00:00.000Z',
      identityCheckError: null,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123:together-tenant-1',
      snsSubscriptionEndpoint: 'https://app.test/api/webhooks/ses/webhook-token',
      snsSubscriptionConfirmedAt: now,
      trackingEnabled: false,
      autoPauseOnCritical: false,
      webhookToken: 'webhook_token_123456789012345',
      quotaRatePerSec: 10,
      quotaDaily: 50_000,
      quotaSentLast24Hours: 25,
      quotaRefreshedAt: now,
      inSandbox: false,
      webhookVerifiedAt: null,
      footerLegalName: 'Tenant Ltd',
      footerAddress: 'Street 1, Warsaw',
      broadcastsEnabled: false,
      reputationAlertStatus: null,
      reputationAlertedAt: null,
    },
  },
};

const reputation = {
  ok: true,
  data: {
    windowStart: now,
    windowEnd: now,
    hardBounce: { count: 0, sends: 0, rate: null, status: 'insufficient_data' },
    complaint: { count: 0, sends: 0, rate: null, status: 'insufficient_data' },
    overallStatus: 'insufficient_data',
  },
};

const unconfiguredSender = {
  ok: true,
  data: {
    credentialsConfigured: true,
    smtpConfigured: false,
    resendConfigured: false,
    platformPool: { used: 0, limit: 1000 },
    webhookUrl: null,
    webhookEndpointStale: false,
    settings: null,
    lastSnsDelivery: null,
  },
};

describe('email transport wizard', () => {
  it('uses the platform fallback without implying SMTP or Resend can send campaigns', async () => {
    server.use(
      http.get('/api/marketing/ses-settings', () => HttpResponse.json({
        ...unconfiguredSender,
        data: { ...unconfiguredSender.data, credentialsConfigured: false },
      })),
      http.get('/api/marketing/reputation', () => HttpResponse.json(reputation)),
    );
    renderWithProviders(<EmailTab />);
    expect(await screen.findByText(en.marketing.authTransportNotice)).toBeVisible();
    const pool = screen.getByRole('button', { name: new RegExp(en.marketing.poolTransport) });
    expect(within(pool).getByText(en.marketing.inUse)).toBeInTheDocument();
    expect(screen.getByTestId('email-test-connection')).toBeEnabled();
    await userEvent.click(screen.getByRole('tab', { name: en.marketing.campaignsHeading }));
    expect(screen.getByText(en.marketing.ownSesRequired)).toBeVisible();
    expect(within(screen.getByText(en.marketing.identityVerified).closest('li') ?? document.body).getByText(en.marketing.blocked)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: en.marketing.ownSes }));
    expect(screen.getByLabelText(en.marketing.accessKeyLabel)).toBeVisible();
    expect(screen.getByRole('button', { name: `1. ${en.marketing.ownSes}` })).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(screen.getByRole('button', { name: `1. ${en.marketing.ownSes}` })).toHaveFocus());
  });

  it('saves independent preferences immediately without submitting other unsaved drafts', async () => {
    let settings = { ...sesSettings.data.settings };
    const updates: unknown[] = [];
    server.use(
      http.get('/api/marketing/ses-settings', () => HttpResponse.json({
        ...sesSettings, data: { ...sesSettings.data, settings },
      })),
      http.get('/api/marketing/reputation', () => HttpResponse.json(reputation)),
      http.post('/api/marketing/ses-settings', async ({ request }) => {
        const body = await request.json();
        updates.push(body);
        if (typeof body === 'object' && body !== null && 'trackingEnabled' in body && 'autoPauseOnCritical' in body) {
          settings = { ...settings, trackingEnabled: body.trackingEnabled === true, autoPauseOnCritical: body.autoPauseOnCritical === true };
        }
        return HttpResponse.json({ ok: true, data: { ...sesSettings.data, settings } });
      }),
    );
    renderWithProviders(<EmailTab />);
    await userEvent.click(await screen.findByRole('tab', { name: en.marketing.campaignsHeading }));
    fireEvent.change(screen.getByLabelText(en.marketing.fromNameLabel), { target: { value: 'Unsaved sender' } });
    fireEvent.change(screen.getByLabelText(en.marketing.footerLegalNameLabel), { target: { value: 'Unsaved footer' } });
    await userEvent.click(screen.getByRole('switch', { name: en.marketing.trackingEnabledLabel }));
    await waitFor(() => expect(updates).toHaveLength(1));
    expect(updates[0]).toMatchObject({
      fromName: sesSettings.data.settings.fromName,
      footerLegalName: sesSettings.data.settings.footerLegalName,
      trackingEnabled: true, autoPauseOnCritical: false,
    });
    const autoPause = screen.getByRole('switch', { name: en.marketing.autoPauseOnCriticalLabel });
    await waitFor(() => expect(autoPause).toBeEnabled());
    await userEvent.click(autoPause);
    await waitFor(() => expect(updates).toHaveLength(2));
    expect(updates[1]).toMatchObject({
      fromName: sesSettings.data.settings.fromName,
      footerLegalName: sesSettings.data.settings.footerLegalName,
      trackingEnabled: true, autoPauseOnCritical: true,
    });
    expect(screen.getByLabelText(en.marketing.fromNameLabel)).toHaveValue('Unsaved sender');
    expect(screen.getByLabelText(en.marketing.footerLegalNameLabel)).toHaveValue('Unsaved footer');
  });

  it('keeps SES onboarding and runs the shared SMTP, SES and Resend test-email flow', async () => {
    const testedTransports: string[] = [];
    server.use(
      http.get('/api/marketing/ses-settings', () => HttpResponse.json(sesSettings)),
      http.get('/api/marketing/reputation', () => HttpResponse.json(reputation)),
      http.post('/api/marketing/ses-onboarding/poll', () => HttpResponse.json({
        ok: true,
        data: {
          identityVerified: false,
          dkimVerified: false,
          identityRegressed: true,
          records: [{
            name: 'token._domainkey.tenant.test',
            type: 'CNAME',
            value: 'token.dkim.amazonses.com',
          }],
          configurationSetReady: true,
          eventDestinationReady: true,
          subscriptionConfirmed: true,
          feedbackForwardingDisabled: true,
          checklist: {
            credentials: true,
            identity: false,
            configurationSet: true,
            snsSubscription: true,
            webhook: false,
            footer: true,
            productionAccess: true,
          },
        },
      })),
      http.post('/api/integrations/test', async ({ request }) => {
        const body = await request.json();
        if (typeof body === 'object' && body !== null && 'emailTransport' in body) {
          testedTransports.push(String(body.emailTransport));
        }
        return HttpResponse.json({
          ok: true,
          data: { diagnostic: { code: 'email.available', message: 'Test e-mail sent.' } },
        });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<EmailTab />);
    await userEvent.click(await screen.findByRole('tab', { name: /Amazon SES/ }));

    expect(within((await screen.findByText("SES configuration set")).closest('li') ?? document.body).getByText("Ready")).toBeInTheDocument();
    expect(within(screen.getByText("SNS subscription").closest('li') ?? document.body).getByText("Ready")).toBeInTheDocument();
    expect(screen.getByText(/Stale verification/)).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: "Poll AWS status" }));

    expect(await screen.findByText(/AWS no longer reports this identity/)).toBeInTheDocument();
    expect(screen.getByTestId('dkim-record-name-token._domainkey.tenant.test'))
      .toHaveTextContent('token._domainkey.tenant.test');
    expect(screen.getByTestId('dkim-record-value-token._domainkey.tenant.test'))
      .toHaveTextContent('token.dkim.amazonses.com');
    expect(screen.getByText(/Identity feedback forwarding is disabled/)).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: en.marketing.transactionalHeading }));
    expect(screen.getByText(en.marketing.authTransportNotice)).toBeVisible();
    await user.click(screen.getByRole('button', { name: `2. ${en.marketing.ownSmtp}` }));
    await user.click(screen.getByRole('button', { name: `3. ${en.marketing.ownResend}` }));
    const testButtons = screen.getAllByRole('button', { name: "Send test to myself" });
    expect(testButtons).toHaveLength(3);
    for (const button of testButtons) await user.click(button);

    expect(await screen.findAllByText(/The transport passed its diagnostic/)).toHaveLength(3);
    expect(testedTransports).toEqual(['ses', 'smtp', 'resend']);
  }, 15_000);

  it('reports an unconfirmed SNS subscription as optional instead of blocking sending', async () => {
    server.use(
      http.get('/api/marketing/ses-settings', () => HttpResponse.json({
        ...sesSettings,
        data: {
          ...sesSettings.data,
          settings: { ...sesSettings.data.settings, snsSubscriptionConfirmedAt: null },
          lastSnsDelivery: {
            tenantId: 'tenant-1',
            receivedAt: new Date(Date.now() - 120_000).toISOString(),
            messageType: 'SubscriptionConfirmation',
            outcome: 'confirm_failed',
            errorMessage: 'SNS confirmation returned HTTP 503',
            sourceIp: null,
            userAgent: null,
          },
        },
      })),
      http.get('/api/marketing/reputation', () => HttpResponse.json(reputation)),
    );
    renderWithProviders(<EmailTab />);
    await userEvent.click(await screen.findByRole('tab', { name: /Amazon SES/ }));

    const subscriptionRow = (await screen.findByText("SNS subscription")).closest('li') ?? document.body;
    expect(within(subscriptionRow).getByText("Optional")).toBeInTheDocument();
    expect(within(subscriptionRow).queryByText("Action needed")).not.toBeInTheDocument();
    expect(await screen.findByTestId('marketing-sns-last-delivery')).toHaveTextContent(
      /Last SNS event: SubscriptionConfirmation · .* · confirmation failed/,
    );
  }, 15_000);

  it('blocks a stale verified identity, localizes the AWS error and offers a re-check', async () => {
    const rawError = 'Could not poll the SES identity status. Check the tenant AWS key permissions and Region, then retry. AWS: InvalidClientTokenId: The security token included in the request is invalid';
    const recheckError = 'Could not poll the SES identity status. Check the tenant AWS key permissions and Region, then retry. AWS: AccessDeniedException: User is not authorized to perform this action';
    let rechecks = 0;
    languagePreference.save('pl');
    server.use(
      http.get('/api/marketing/ses-settings', () => HttpResponse.json({
        ...sesSettings,
        data: {
          ...sesSettings.data,
          settings: {
            ...sesSettings.data.settings,
            identityCheckError: rawError,
            webhookVerifiedAt: now,
            broadcastsEnabled: true,
          },
        },
      })),
      http.get('/api/marketing/reputation', () => HttpResponse.json(reputation)),
      http.post('/api/marketing/ses-onboarding/poll', () => {
        rechecks += 1;
        return HttpResponse.json(
          { ok: false, error: { code: 'integration_unavailable', message: recheckError } },
          { status: 503 },
        );
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<LanguageProvider><EmailTab /></LanguageProvider>);
    await userEvent.click(await screen.findByRole('tab', { name: /Amazon SES/ }));

    const identityRow = (await screen.findByText(pl.marketing.identityVerified)).closest('li') ?? document.body;
    expect(within(identityRow).getByText(pl.marketing.identityCheckFailedChip)).toBeInTheDocument();
    expect(within(identityRow).queryByText(pl.marketing.ready)).not.toBeInTheDocument();
    expect(screen.getByText(new RegExp(pl.marketing.identityErrorInvalidClientTokenId.slice(0, 20)))).toBeVisible();
    expect(screen.getByText(pl.marketing.readinessAttentionItems({ items: pl.marketing.identityVerified }))).toBeInTheDocument();
    expect(screen.getByText(/Zweryfikowano:/)).toBeInTheDocument();

    const technicalDetails = screen.getByText(pl.marketing.identityCheckDetails);
    expect(screen.getByText(rawError)).not.toBeVisible();
    await user.click(technicalDetails);
    expect(screen.getByText(rawError)).toBeVisible();

    await user.click(screen.getByRole('button', { name: pl.marketing.identityCheckRetry }));
    await vi.waitFor(() => expect(rechecks).toBe(1));
    expect(await screen.findByText(pl.marketing.wizardAwsRejected)).toBeInTheDocument();
    expect(screen.getByText(recheckError)).toBeVisible();
  }, 15_000);

  it.each([
    ['AccessDeniedException', /AWS key cannot check the identity/],
    ['ThrottlingException', /AWS temporarily limited the requests/],
  ])('localizes the %s AWS identity error variant', async (code, expectedMessage) => {
    server.use(
      http.get('/api/marketing/ses-settings', () => HttpResponse.json({
        ...sesSettings,
        data: {
          ...sesSettings.data,
          settings: {
            ...sesSettings.data.settings,
            identityCheckError: `Could not poll the SES identity status. Check the tenant AWS key permissions and Region, then retry. AWS: ${code}: Request failed`,
          },
        },
      })),
      http.get('/api/marketing/reputation', () => HttpResponse.json(reputation)),
    );
    renderWithProviders(<EmailTab />);
    await userEvent.click(await screen.findByRole('tab', { name: /Amazon SES/ }));

    expect(await screen.findByText(expectedMessage)).toBeVisible();
  });

  it('reports what provisioning created and polls AWS again without a page reload', async () => {
    let settingsReads = 0;
    server.use(
      http.get('/api/marketing/ses-settings', () => {
        settingsReads += 1;
        return HttpResponse.json(sesSettings);
      }),
      http.get('/api/marketing/reputation', () => HttpResponse.json(reputation)),
      http.post('/api/marketing/ses-onboarding/infrastructure', () => HttpResponse.json({
        ok: true,
        data: {
          configurationSet: 'together-tenant-1',
          topicArn: 'arn:aws:sns:eu-central-1:123:together-tenant-1',
          subscriptionEndpoint: 'https://app.test/api/webhooks/ses/webhook-token',
          subscriptionConfirmed: false,
          feedbackForwardingDisabled: false,
        },
      })),
      http.post('/api/marketing/ses-onboarding/poll', () => HttpResponse.json({
        ok: true,
        data: {
          identityVerified: true,
          dkimVerified: true,
          identityRegressed: false,
          records: [],
          configurationSetReady: true,
          eventDestinationReady: true,
          subscriptionConfirmed: false,
          feedbackForwardingDisabled: false,
          checklist: {
            credentials: true, identity: true, configurationSet: true, snsSubscription: false,
            webhook: false, footer: true, productionAccess: true,
          },
        },
      })),
    );
    const user = userEvent.setup();
    renderWithProviders(<EmailTab />);
    await userEvent.click(await screen.findByRole('tab', { name: /Amazon SES/ }));

    await user.click(await screen.findByRole('button', { name: "Create SES + SNS infrastructure" }));

    expect(await screen.findByText("SES + SNS infrastructure is in place")).toBeInTheDocument();
    expect(screen.getByTestId('ses-configuration-set')).toHaveTextContent('together-tenant-1');
    expect(screen.getByTestId('ses-topic-arn'))
      .toHaveTextContent('arn:aws:sns:eu-central-1:123:together-tenant-1');
    expect(screen.getByTestId('ses-subscription-endpoint'))
      .toHaveTextContent('https://app.test/api/webhooks/ses/webhook-token');
    await screen.findByText(/The SNS subscription is still pending/);
    await vi.waitFor(() => {
      expect(settingsReads).toBeGreaterThan(1);
    });

    await user.click(screen.getByRole('button', { name: "Poll AWS status" }));

    await vi.waitFor(() => {
      expect(screen.queryByText("SES + SNS infrastructure is in place")).not.toBeInTheDocument();
    });
  }, 15_000);

  it('asks for a new provisioning run when the subscribed webhook address is stale', async () => {
    server.use(
      http.get('/api/marketing/ses-settings', () => HttpResponse.json({
        ...sesSettings,
        data: { ...sesSettings.data, webhookEndpointStale: true },
      })),
      http.get('/api/marketing/reputation', () => HttpResponse.json(reputation)),
    );
    renderWithProviders(<EmailTab />);
    await userEvent.click(await screen.findByRole('tab', { name: /Amazon SES/ }));

    expect(await screen.findByText(/The webhook address changed/)).toBeInTheDocument();
  }, 15_000);

  it('shows the AWS message verbatim when provisioning fails as integration_unavailable', async () => {
    const awsMessage = 'Could not create the SNS topic. AWS: InvalidParameterException: Invalid parameter: Policy statement action out of service scope!';
    server.use(
      http.get('/api/marketing/ses-settings', () => HttpResponse.json(sesSettings)),
      http.get('/api/marketing/reputation', () => HttpResponse.json(reputation)),
      http.post('/api/marketing/ses-onboarding/infrastructure', () => HttpResponse.json(
        { ok: false, error: { code: 'integration_unavailable', message: awsMessage } },
        { status: 503 },
      )),
    );
    const user = userEvent.setup();
    renderWithProviders(<EmailTab />);
    await userEvent.click(await screen.findByRole('tab', { name: /Amazon SES/ }));

    await user.click(await screen.findByRole('button', { name: "Create SES + SNS infrastructure" }));

    expect(await screen.findByText("AWS rejected the operation")).toBeInTheDocument();
    expect(screen.getByText(awsMessage)).toBeInTheDocument();
  }, 15_000);

  it('prefills the single verified SES domain and badges the detected identities', async () => {
    server.use(
      http.get('/api/marketing/ses-settings', () => HttpResponse.json(unconfiguredSender)),
      http.get('/api/marketing/reputation', () => HttpResponse.json(reputation)),
      http.get('/api/marketing/ses-onboarding/identities', () => HttpResponse.json({
        ok: true,
        data: {
          identities: [
            { identity: 'owner@tenant.test', kind: 'email', verified: true, dkimVerified: true },
            { identity: 'old.tenant.test', kind: 'domain', verified: false, dkimVerified: false },
            { identity: 'tenant.test', kind: 'domain', verified: true, dkimVerified: true },
          ],
          accessDeniedAction: null,
        },
      })),
    );
    const user = userEvent.setup();
    renderWithProviders(<EmailTab />);
    await userEvent.click(await screen.findByRole('tab', { name: /Amazon SES/ }));

    expect(await screen.findByText(/The from address must belong to the tenant\.test domain/, {}, { timeout: 5_000 })).toBeInTheDocument();
    expect(screen.getByLabelText("Verified domain or address")).toHaveValue('tenant.test');
    expect(screen.getByText("Checked after the sender is saved")).toBeInTheDocument();
    expect(screen.getByText(/The domain is already verified in SES/)).toBeInTheDocument();

    await user.click(screen.getByTitle("Open"));

    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'owner@tenant.testVerified in SES',
      'tenant.testVerified in SESDKIM verified',
      'old.tenant.testDKIM pending',
    ]);
  }, 15_000);

  it('keeps the DNS shortcut hidden for a verified e-mail identity', async () => {
    server.use(
      http.get('/api/marketing/ses-settings', () => HttpResponse.json(unconfiguredSender)),
      http.get('/api/marketing/reputation', () => HttpResponse.json(reputation)),
      http.get('/api/marketing/ses-onboarding/identities', () => HttpResponse.json({
        ok: true,
        data: {
          identities: [{ identity: 'owner@tenant.test', kind: 'email', verified: true, dkimVerified: true }],
          accessDeniedAction: null,
        },
      })),
    );
    const user = userEvent.setup();
    renderWithProviders(<EmailTab />);
    await userEvent.click(await screen.findByRole('tab', { name: /Amazon SES/ }));

    await user.type(await screen.findByLabelText("Verified domain or address"), 'owner@tenant.test');

    expect(screen.queryByText(/The domain is already verified in SES/)).not.toBeInTheDocument();
  }, 15_000);

  it('confirms the sender form save instead of leaving the creator guessing', async () => {
    server.use(
      http.get('/api/marketing/ses-settings', () => HttpResponse.json(sesSettings)),
      http.get('/api/marketing/reputation', () => HttpResponse.json(reputation)),
      http.post('/api/marketing/ses-settings', () => HttpResponse.json(sesSettings)),
    );
    const user = userEvent.setup();
    renderWithProviders(<EmailTab />);
    await userEvent.click(await screen.findByRole('tab', { name: /Amazon SES/ }));

    const senderForm = (await screen.findByText("Sender and identity")).closest('form');
    await user.click(within(senderForm ?? document.body).getByRole('button', { name: "Save settings" }));

    expect(await screen.findByTestId('marketing-sender-status')).toHaveTextContent("Saved.");
  }, 15_000);

  it('names the denied AWS action instead of failing the form', async () => {
    server.use(
      http.get('/api/marketing/ses-settings', () => HttpResponse.json(unconfiguredSender)),
      http.get('/api/marketing/reputation', () => HttpResponse.json(reputation)),
      http.get('/api/marketing/ses-onboarding/identities', () => HttpResponse.json({
        ok: true,
        data: { identities: [], accessDeniedAction: 'ses:GetIdentityDkimAttributes' },
      })),
    );
    renderWithProviders(<EmailTab />);
    await userEvent.click(await screen.findByRole('tab', { name: /Amazon SES/ }));

    expect(await screen.findByText(/Add the ses:GetIdentityDkimAttributes/, {}, { timeout: 5_000 })).toBeInTheDocument();
  }, 15_000);
});
