import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';

import { apiKeyCreateInputSchema } from '#core/contract/index.js';
import { checkoutAppearanceSchema, type CheckoutAppearance } from '#core/domain/index.js';
import type { StripeMode, TenantApiKeyPublic, TenantSecretMasked, WorkspaceStorageSourceStatus } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { en } from '../../../i18n/en.js';
import { formatDateTime } from '../../../lib/format.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { PanelContextProvider } from '../panel-context.js';
import { IntegrationsPanel } from './IntegrationsPanel.js';

interface TestSettings {
  checkoutAppearance?: CheckoutAppearance;
  name: string;
  socialLinks: [];
  billingPortalUrl: string | null;
  bunnyStreamLibraryId: string | null;
  bunnyStreamCdnHostname: string | null;
}

const defaultSettings: TestSettings = {
  name: 'Akademia',
  socialLinks: [],
  billingPortalUrl: null,
  bunnyStreamLibraryId: null,
  bunnyStreamCdnHostname: null,
};

const renderPanel = (
  initial: TenantSecretMasked[] = [],
  initialSettings: TestSettings = defaultSettings,
  initialStripeMode: StripeMode | null = null,
  secretsState: 'success' | 'pending' | 'error' = 'success',
  initialApiKeys: TenantApiKeyPublic[] = [],
  staffRole: 'owner' | 'admin' = 'owner',
  initialTestLastEventAt: string | null = null,
  effectivePayment?: { stripeConfigured: boolean; testConfigured: boolean },
  storageSource: WorkspaceStorageSourceStatus = { source: 'workspace', subfolder: null, organization: null, configured: false },
  settingsLoad: Promise<void> = Promise.resolve(),
) => {
  let secrets = [...initial];
  let settings = { ...initialSettings };
  const changeElsewhere = (patch: Partial<TestSettings>) => {
    settings = { ...settings, ...patch };
  };
  let stripeMode = initialStripeMode;
  let stripeTestLastEventAt = initialTestLastEventAt;
  const stripeTestRemovals: string[] = [];
  const tenantSecretRemovals: string[] = [];
  const testedProviders: string[] = [];
  const storageSubmissions: unknown[] = [];
  const stripeConfigurations: string[] = [];
  const apiKeySubmissions: unknown[] = [];
  const settingsSubmissions: unknown[] = [];
  let settingsSave = Promise.resolve();
  let apiKeys = [...initialApiKeys];

  server.use(
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      ...(effectivePayment ?? {
        stripeConfigured: stripeMode !== 'test' && ['stripe.restrictedKey', 'stripe.webhookSecret'].every((key) => secrets.some((secret) => secret.key === key)),
        testConfigured: ['stripe.testRestrictedKey', 'stripe.testWebhookSecret'].every((key) => secrets.some((secret) => secret.key === key)),
      }),
      simulatedPaymentsEnabled: false,
    } })),
    http.get('/api/api-keys', () => HttpResponse.json({ ok: true, data: { apiKeys } })),
    http.get('/api/api-keys/:id/import-audit', ({ params }) => HttpResponse.json({
      ok: true,
      data: {
        events: [{
          id: 'audit-1', tenantId: 'tenant-123', apiKeyId: String(params.id), kind: 'member',
          importKey: 'member-source', resourceId: 'member-source', action: 'created',
          payloadHash: 'a'.repeat(64), at: '1998-08-14T10:00:00.000Z',
        }],
        nextCursor: null,
      },
    })),
    http.post('/api/api-keys', async ({ request }) => {
      const body = await request.json();
      apiKeySubmissions.push(body);
      const parsed = apiKeyCreateInputSchema.parse(body);
      const apiKey: TenantApiKeyPublic = {
        id: `import-key-${apiKeys.length + 1}`,
        tenantId: 'tenant-123',
        name: parsed.name,
        scopes: parsed.scopes ?? null,
        createdAt: '1998-08-14T10:00:00.000Z',
        expiresAt: parsed.expiresAt ?? null,
        revokedAt: null,
      };
      apiKeys = [...apiKeys, apiKey];
      return HttpResponse.json({ ok: true, data: { apiKey, secret: 'together_import_secret' } });
    }),
    http.delete('/api/api-keys/:id', ({ params }) => {
      const apiKey = apiKeys.find((key) => key.id === params.id);
      if (apiKey === undefined) {
        return HttpResponse.json(
          { ok: false, error: { code: 'not_found', message: 'missing' } },
          { status: 404 },
        );
      }
      const revoked = { ...apiKey, revokedAt: '1998-08-14T10:05:00.000Z' };
      apiKeys = apiKeys.map((key) => key.id === revoked.id ? revoked : key);
      return HttpResponse.json({ ok: true, data: { apiKey: revoked } });
    }),
    http.get('/api/tenant-secrets', async () => {
      if (secretsState === 'pending') return new Promise<never>(() => undefined);
      if (secretsState === 'error') {
        return HttpResponse.json(
          { ok: false, error: { code: 'integration_unavailable', message: 'offline' } },
          { status: 503 },
        );
      }
      return HttpResponse.json({
        ok: true,
        data: {
          secrets,
          stripeMode,
          stripeTestLastEventAt,
          stripeWebhookUrl: 'https://app.example.test/base/api/webhooks/stripe/tenant-123',
        },
      });
    }),
    http.post('/api/tenant-secrets', async ({ request }) => {
      const body = await request.json();
      const key = typeof body === 'object' && body !== null && 'key' in body ? String(body.key) : '';
      const secret: TenantSecretMasked = {
        key:
          key === 'stripe.webhookSecret' ||
          key === 'bunny.apiKey' ||
          key === 'bunny.securityKey' ||
          key === 's3.accessKeyId' ||
          key === 's3.secretAccessKey' ||
          key === 's3.configuration' ||
          key === 'ifirma.invoiceApiKey' ||
          key === 'ifirma.username'
            ? key
            : 'stripe.restrictedKey',
        maskedPreview: '••••2345',
        updatedAt: '1998-07-12T10:00:00.000Z',
      };
      secrets = [...secrets.filter((s) => s.key !== secret.key), secret];
      return HttpResponse.json({ ok: true, data: { secret } });
    }),
    http.post('/api/integrations/stripe/configure', async ({ request }) => {
      const body = await request.json();
      const restrictedKey = typeof body === 'object' && body !== null && 'restrictedKey' in body
        ? String(body.restrictedKey)
        : '';
      stripeConfigurations.push(restrictedKey);
      const configuredMode = restrictedKey.startsWith('rk_live_') ? 'live' : 'test';
      const slotKeys: TenantSecretMasked['key'][] = configuredMode === 'test'
        ? ['stripe.testRestrictedKey', 'stripe.testWebhookSecret']
        : ['stripe.restrictedKey', 'stripe.webhookSecret'];
      if (configuredMode === 'live') stripeMode = 'live';
      secrets = [
        ...secrets.filter((secret) => !slotKeys.includes(secret.key)),
        ...slotKeys.map((key, index) => ({
          key,
          maskedPreview: index === 0 ? '••••2345' : '••••9876',
          updatedAt: '1998-07-12T10:00:00.000Z',
        })),
      ];
      return HttpResponse.json({
        ok: true,
        data: {
          mode: configuredMode,
          webhookUrl: `https://app.example.test/api/webhooks/stripe/tenant-123${configuredMode === 'test' ? '?mode=test' : ''}`,
        },
      });
    }),
    http.post('/api/integrations/stripe/test-mode/remove', () => {
      stripeTestRemovals.push('removed');
      secrets = secrets.filter((secret) => !secret.key.startsWith('stripe.test'));
      stripeTestLastEventAt = null;
      return HttpResponse.json({ ok: true, data: { removed: true } });
    }),
    http.delete('/api/tenant-secrets/:key', ({ params }) => {
      const key = String(params.key);
      tenantSecretRemovals.push(key);
      if (!secrets.some((secret) => secret.key === key)) {
        return HttpResponse.json(
          { ok: false, error: { code: 'not_found', message: `No secret "${key}" in this tenant` } },
          { status: 404 },
        );
      }
      secrets = secrets.filter((secret) => secret.key !== key);
      if (key === 'stripe.restrictedKey') stripeMode = null;
      return HttpResponse.json({ ok: true, data: { key } });
    }),
    http.get('/api/tenant/settings', async () => {
      await settingsLoad;
      return HttpResponse.json({ ok: true, data: { settings } });
    }),
    http.get('/api/tenant/config-sources/storage', () => HttpResponse.json({ ok: true, data: storageSource })),
    http.get('/api/tenant/routing', () => HttpResponse.json({
      ok: true,
      data: {
        routing: {
          tenantHost: 'akademia.together.example',
          storageCorsOrigins: ['https://akademia.together.example'],
          canonicalOrigin: 'https://akademia.together.example',
          customDomains: [],
          customDomainTarget: 'cname.vercel-dns.com',
          apexDomainsSupported: false,
          canAddCustomDomain: true,
        },
      },
    })),
    http.post('/api/tenant/settings', async ({ request }) => {
      const body = await request.json();
      if (typeof body === 'object' && body !== null && 'bunnyStreamLibraryId' in body) {
        settings = { ...settings, bunnyStreamLibraryId: body.bunnyStreamLibraryId === null ? null : String(body.bunnyStreamLibraryId) };
        settingsSubmissions.push(body);
      }
      if (typeof body === 'object' && body !== null && 'bunnyStreamCdnHostname' in body) {
        settings = { ...settings, bunnyStreamCdnHostname: body.bunnyStreamCdnHostname === null ? null : String(body.bunnyStreamCdnHostname) };
        settingsSubmissions.push(body);
      }
      if (typeof body === 'object' && body !== null && 'checkoutAppearance' in body) {
        settings = { ...settings, checkoutAppearance: checkoutAppearanceSchema.parse(body.checkoutAppearance) };
        settingsSubmissions.push(body);
      }
      if (typeof body === 'object' && body !== null && 'billingPortalUrl' in body) {
        settings = { ...settings, billingPortalUrl: body.billingPortalUrl === null ? null : String(body.billingPortalUrl) };
        settingsSubmissions.push(body);
      }
      await settingsSave;
      return HttpResponse.json({ ok: true, data: { settings } });
    }),
    http.post('/api/integrations/test', async ({ request }) => {
      const body = await request.json();
      const provider = typeof body === 'object' && body !== null && 'provider' in body
        ? String(body.provider)
        : '';
      testedProviders.push(provider);
      const code = provider === 'storage'
        ? 'storage.available'
        : provider === 'email'
          ? 'email.available'
          : 'payment.available';
      return HttpResponse.json({ ok: true, data: { diagnostic: { code, message: 'adapter message' } } });
    }),
    http.post('/api/integrations/storage/probe', async ({ request }) => {
      storageSubmissions.push(await request.json());
      return HttpResponse.json({
        ok: true,
        data: { diagnostic: { code: 'storage.available', message: 'probe complete' } },
      });
    }),
    http.post('/api/integrations/storage/configure', async ({ request }) => {
      storageSubmissions.push(await request.json());
      const secret: TenantSecretMasked = {
        key: 's3.configuration',
        maskedPreview: '••••',
        updatedAt: '1998-08-03T12:00:00.000Z',
      };
      secrets = [...secrets.filter((item) => item.key !== secret.key), secret];
      return HttpResponse.json({
        ok: true,
        data: {
          diagnostic: { code: 'storage.available', message: 'probe complete' },
          secret,
        },
      });
    }),
    http.post('/api/integrations/ifirma/test', () =>
      HttpResponse.json({
        ok: true,
        data: { ok: true, diagnostic: 'iFirma accepted the username and faktura API key.' },
      }),
    ),
    http.post('/api/integrations/bunny/test', () =>
      HttpResponse.json({
        ok: true,
        data: { ok: true, diagnostic: 'Bunny Stream accepted the API key. Library lib-1 contains 3 video(s).' },
      }),
    ),
    http.post('/api/integrations/ksef/test', () =>
      HttpResponse.json({
        ok: true,
        data: { ok: true, diagnostic: 'KSeF accepted the token for this NIP context.' },
      }),
    ),
    http.get('/api/marketing/ses-settings', () => HttpResponse.json({
      ok: true,
      data: {
        credentialsConfigured: false,
        smtpConfigured: false,
        resendConfigured: false,
        platformPool: { used: 12, limit: 1000 },
        webhookUrl: 'https://app.example.test/api/webhooks/ses/webhook-token',
        webhookEndpointStale: false,
        settings: null,
        lastSnsDelivery: null,
      },
    })),
    http.get('/api/marketing/reputation', () => HttpResponse.json({
      ok: true,
      data: {
        windowStart: '1998-08-14T10:00:00.000Z',
        windowEnd: '1998-08-14T10:00:00.000Z',
        hardBounce: { count: 0, sends: 0, rate: null, status: 'insufficient_data' },
        complaint: { count: 0, sends: 0, rate: null, status: 'insufficient_data' },
        overallStatus: 'insufficient_data',
      },
    })),
  );

  const rootRoute = createRootRoute();
  const integrationsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/integrations',
    component: () => (
      <PanelContextProvider
        value={{
          tenant: { id: 'tenant-123', slug: 'akademia', name: 'Akademia', staffRole, memberId: null },
          email: 'creator@together.dev',
          emailVerified: true,
        }}
      >
        <IntegrationsPanel />
      </PanelContextProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([integrationsRoute]),
    history: createMemoryHistory({
      initialEntries: [`${window.location.pathname}${window.location.hash}`],
    }),
  });

  return {
    ...renderWithProviders(<RouterProvider router={router} />),
    router,
    changeElsewhere,
    storageSubmissions,
    stripeConfigurations,
    stripeTestRemovals,
    tenantSecretRemovals,
    testedProviders,
    failSecretsRefresh: () => { secretsState = 'error'; },
    apiKeySubmissions,
    settingsSubmissions,
    holdSettingsSave: (until: Promise<void>) => { settingsSave = until; },
  };
};

const backToConnections = async () => {
  await screen.findByRole('heading', { level: 1 });
  const breadcrumbs = screen.queryByRole('navigation', { name: en.common.breadcrumbs });
  if (breadcrumbs !== null) await userEvent.click(within(breadcrumbs).getByRole('link', { name: en.integrations.heading }));
};

const openTab = async (label: string) => {
  await backToConnections();
  if (label === en.integrations.tabApiKeys || label === en.integrations.tabConnections) {
    await userEvent.click(await screen.findByRole('tab', { name: label }));
    return;
  }
  await userEvent.click(await screen.findByRole('tab', { name: en.integrations.tabConnections }));
  await userEvent.click((await screen.findAllByRole('link', { name: (name) => name.startsWith(label) }))[0] ?? document.body);
};

const fillMinioConfiguration = async () => {
  await openTab(en.integrations.tabStorage);
  await userEvent.click(await screen.findByTestId('storage-provider-minio'));
  await userEvent.click(screen.getByTestId('storage-provider-continue'));
  await userEvent.type(screen.getByTestId('storage-endpoint'), 'http://localhost:9000');
  await userEvent.type(screen.getByTestId('storage-bucket'), 'together-test');
  await userEvent.type(screen.getByTestId('storage-access-key'), 'minio-access');
  await userEvent.type(screen.getByTestId('storage-secret-key'), 'minio-secret');
  await userEvent.click(screen.getByTestId('storage-connection-continue'));
};

describe('IntegrationsPanel', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/panel/integrations#stripe');
  });

  it('opens the two-tab hub by default without claiming stored credentials passed a test', async () => {
    window.history.replaceState(null, '', '/panel/integrations');
    const { router } = renderPanel();

    expect(await screen.findByRole('tab', { name: en.integrations.tabConnections })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(await screen.findByTestId('connection-stripe-live')).toHaveTextContent(en.integrations.notTested);
    expect(screen.queryByTestId('stripe-webhook-url')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bunny-test-connection')).not.toBeInTheDocument();

    await openTab(en.integrations.tabVideo);

    expect(await screen.findByTestId('bunny-test-connection')).toBeInTheDocument();
    expect(screen.queryByTestId('stripe-webhook-url')).not.toBeInTheDocument();
    expect(router.state.location.hash).toBe('video');
  });

  it('keeps session diagnostics separate from configuration, other providers and the test environment', async () => {
    window.history.replaceState(null, '', '/panel/integrations');
    renderPanel([
      { key: 'stripe.restrictedKey', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' },
      { key: 'stripe.webhookSecret', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' },
      { key: 's3.configuration', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' },
    ]);
    const storage = await screen.findByTestId('connection-storage');
    await waitFor(() => expect(within(storage).getByText(en.integrations.configured)).toBeInTheDocument());
    expect(storage).toHaveTextContent(en.integrations.notTested);
    const email = screen.getByTestId('connection-email');
    expect(email).toHaveTextContent(en.marketing.poolTransport);
    expect(email).toHaveTextContent(`${en.marketing.campaignsHeading}: ${en.marketing.blocked}`);
    expect(email).not.toHaveTextContent(`${en.marketing.transactionalHeading}: ${en.marketing.blocked}`);

    await openTab(en.integrations.tabStripe);
    await waitFor(() => expect(screen.getByTestId('payment-test-connection')).toBeEnabled());
    await userEvent.click(screen.getByTestId('payment-test-connection'));
    await screen.findByTestId('payment-test-result');
    await openTab(en.integrations.tabConnections);
    expect(await screen.findByTestId('connection-stripe-live')).toHaveTextContent(en.integrations.testPassed);
    expect(screen.getByTestId('connection-stripe-live')).toHaveTextContent(en.integrations.readinessUnverified);
    expect(screen.getByTestId('connection-stripe-test')).toHaveTextContent(en.integrations.notTested);
    expect(screen.getByTestId('connection-storage')).toHaveTextContent(en.integrations.notTested);

    await openTab(en.integrations.tabStorage);
    server.use(http.post('/api/integrations/test', () => HttpResponse.json({
      ok: false, error: { code: 'integration_unavailable', message: 'Unavailable' },
    }, { status: 503 })));
    await userEvent.click(await screen.findByTestId('storage-test-connection'));
    await screen.findByTestId('storage-test-error');
    await openTab(en.integrations.tabConnections);
    expect(await screen.findByTestId('connection-storage')).toHaveTextContent(en.integrations.sessionTestFailed);
    expect(screen.getByTestId('connection-stripe-live')).toHaveTextContent(en.integrations.testPassed);
  });

  it.each(['configure', 'remove'] as const)('refreshes warm sales readiness after Stripe %s', async (operation) => {
    window.history.replaceState(null, '', '/panel/integrations');
    const { queryClient } = renderPanel(operation === 'remove' ? [
      { key: 'stripe.restrictedKey', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' },
      { key: 'stripe.webhookSecret', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' },
    ] : []);
    queryClient.setQueryDefaults(actions.publicPaymentConfig.queryKey, { staleTime: Infinity, gcTime: Infinity });
    const blocked = `${en.integrations.salesTask}: ${en.marketing.blocked}`;
    await waitFor(() => expect(queryClient.getQueryData(actions.publicPaymentConfig.queryKey)).toEqual(expect.objectContaining({ stripeConfigured: operation === 'remove' })));
    await openTab(en.integrations.tabStripe);
    if (operation === 'configure') {
      await userEvent.type(await screen.findByTestId('stripe-restricted-key'), 'rk_live_replacement2345');
      await userEvent.click(screen.getByTestId('stripe-configure'));
      await screen.findByTestId('stripe-configured');
    } else {
      await userEvent.click(await screen.findByTestId('stripe-remove'));
      await userEvent.click(screen.getByTestId('stripe-remove-confirm'));
      await waitFor(() => expect(screen.queryByTestId('stripe-remove')).not.toBeInTheDocument());
    }
    await openTab(en.integrations.tabConnections);
    const row = await screen.findByTestId('connection-stripe-live');
    await waitFor(() => operation === 'configure' ? expect(row).not.toHaveTextContent(blocked) : expect(row).toHaveTextContent(blocked));
    expect(queryClient.getQueryData(actions.publicPaymentConfig.queryKey)).toEqual(expect.objectContaining({ stripeConfigured: operation === 'configure' }));
  });

  it('uses inherited effective payment readiness without inventing local secrets', async () => {
    window.history.replaceState(null, '', '/panel/integrations');
    renderPanel([], defaultSettings, null, 'success', [], 'owner', null, { stripeConfigured: true, testConfigured: true });
    for (const id of ['connection-stripe-live', 'connection-stripe-test']) {
      const row = await screen.findByTestId(id);
      await waitFor(() => expect(row).toHaveTextContent(en.integrations.notConfigured));
      expect(row).not.toHaveTextContent(`${en.integrations.salesTask}: ${en.marketing.blocked}`);
      expect(row).toHaveTextContent(en.integrations.readinessUnverified);
    }
  });

  it.each(['test', 'live'] as const)('drops a %s key diagnostic after replacing the live-slot configuration', async (mode) => {
    renderPanel([
      { key: 'stripe.restrictedKey', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' },
      { key: 'stripe.webhookSecret', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' },
    ], defaultSettings, mode);
    await waitFor(() => expect(screen.getByTestId('payment-test-connection')).toBeEnabled());
    await userEvent.click(screen.getByTestId('payment-test-connection'));
    await screen.findByTestId('payment-test-result');
    await userEvent.type(screen.getByTestId('stripe-restricted-key'), 'rk_live_replacement2345');
    await userEvent.click(screen.getByTestId('stripe-configure'));
    await screen.findByTestId('stripe-configured');
    await waitFor(() => expect(screen.queryByTestId('payment-test-result')).not.toBeInTheDocument());
    await openTab(en.integrations.tabConnections);
    const row = await screen.findByTestId('connection-stripe-live');
    expect(row).toHaveTextContent(en.integrations.notTested);
    expect(row).not.toHaveTextContent(en.integrations.testPassed);
  });

  it('clears the displayed payment test result after removing Stripe keys', async () => {
    renderPanel([
      { key: 'stripe.restrictedKey', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' },
      { key: 'stripe.webhookSecret', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' },
    ], defaultSettings, 'live');
    await waitFor(() => expect(screen.getByTestId('payment-test-connection')).toBeEnabled());
    await userEvent.click(screen.getByTestId('payment-test-connection'));
    await screen.findByTestId('payment-test-result');
    await userEvent.click(screen.getByTestId('stripe-remove'));
    await userEvent.click(screen.getByTestId('stripe-remove-confirm'));
    await waitFor(() => expect(screen.getByTestId('stripe-key-status')).toHaveTextContent(en.integrations.notConfigured));
    expect(screen.queryByTestId('payment-test-result')).not.toBeInTheDocument();
  });

  it('clears the payment test result when secrets refresh fails after removing Stripe keys', async () => {
    const { failSecretsRefresh, queryClient, tenantSecretRemovals } = renderPanel([
      { key: 'stripe.restrictedKey', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' },
      { key: 'stripe.webhookSecret', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' },
    ], defaultSettings, 'live');
    await waitFor(() => expect(screen.getByTestId('payment-test-connection')).toBeEnabled());
    await userEvent.click(screen.getByTestId('payment-test-connection'));
    expect(await screen.findByTestId('payment-test-result')).toHaveTextContent(en.integrations.paymentAvailable);
    failSecretsRefresh();
    await userEvent.click(screen.getByTestId('stripe-remove'));
    await userEvent.click(screen.getByTestId('stripe-remove-confirm'));
    await waitFor(() => expect(queryClient.getQueryState(actions.tenantSecrets.queryKey)?.status).toBe('error'));
    expect(tenantSecretRemovals).toEqual([
      'stripe.webhookSecret', 'stripe.restrictedKey', 'stripe.webhookEndpointId',
    ]);
    expect(screen.queryByTestId('stripe-restricted-key')).not.toBeInTheDocument();
    expect(screen.queryByTestId('payment-test-result')).not.toBeInTheDocument();
    expect(screen.getByTestId('payment-test-connection')).toBeDisabled();
    expect(screen.getByTestId('stripe-webhook-url')).toHaveTextContent(
      'https://app.example.test/base/api/webhooks/stripe/tenant-123',
    );
  });

  it.each(['production', 'sandbox'] as const)('opens Furgonetka in the %s slot and saves to that slot', async (slot) => {
    const emptySlot = { status: 'not_configured', clientId: null, clientSecret: null, companyId: null, defaults: null, map: null };
    const submissions: unknown[] = [];
    server.use(
      http.get('/api/integrations/furgonetka', () => HttpResponse.json({ ok: true, data: {
        source: 'workspace',
        redirectUri: 'https://example.test/api/furgonetka/callback', slots: { production: emptySlot, sandbox: emptySlot },
      } })),
      http.post('/api/integrations/furgonetka/configure', async ({ request }) => {
        submissions.push(await request.json());
        return HttpResponse.json({ ok: true, data: emptySlot });
      }),
    );
    window.history.replaceState(null, '', '/panel/integrations');
    const { router } = renderPanel();
    const row = await screen.findByTestId(`connection-furgonetka-${slot}`);
    await userEvent.click(await within(row).findByRole('link'));
    expect(router.state.location.hash).toBe(`furgonetka-${slot}`);
    expect(await screen.findByRole('combobox', { name: en.furgonetka.connection })).toHaveTextContent(en.furgonetka[slot]);
    await userEvent.type(screen.getByLabelText(new RegExp(en.furgonetka.clientId)), 'client-id');
    await userEvent.type(screen.getByLabelText(new RegExp(en.furgonetka.clientSecret)), 'client-secret');
    await userEvent.click(screen.getByRole('button', { name: en.furgonetka.saveApp }));
    await waitFor(() => expect(submissions).toEqual([{ slot, app: { clientId: 'client-id', clientSecret: 'client-secret' } }]));
  });

  it('does not link to an unavailable Furgonetka editor', async () => {
    window.history.replaceState(null, '', '/panel/integrations');
    renderPanel();
    const row = await screen.findByTestId('connection-furgonetka-sandbox');
    await waitFor(() => expect(within(row).queryByRole('link')).not.toBeInTheDocument());
  });

  it('does not present a legacy test key in the live slot as production configuration or a passed production test', async () => {
    window.history.replaceState(null, '', '/panel/integrations');
    renderPanel([
      { key: 'stripe.restrictedKey', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' },
      { key: 'stripe.webhookSecret', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' },
    ], defaultSettings, 'test');
    const row = await screen.findByTestId('connection-stripe-live');
    await waitFor(() => expect(row).toHaveTextContent(en.integrations.stripeLiveSlotTestKey));
    expect(within(row).getByText(en.integrations.notConfigured)).toBeInTheDocument();
    await openTab(en.integrations.tabStripe);
    await waitFor(() => expect(screen.getByTestId('payment-test-connection')).toBeEnabled());
    await userEvent.click(screen.getByTestId('payment-test-connection'));
    await screen.findByTestId('payment-test-result');
    await openTab(en.integrations.tabConnections);
    expect(await screen.findByTestId('connection-stripe-live')).toHaveTextContent(en.integrations.notTested);
  });

  it.each(['owner', 'admin'] as const)('shows the proposals shortcut only to the owner, not role %s', async (role) => {
    window.history.replaceState(null, '', '/panel/integrations#api-keys');
    renderPanel([], defaultSettings, null, 'success', [], role);
    await screen.findByRole('tab', { name: en.integrations.tabApiKeys });
    if (role === 'owner') {
      expect(await screen.findByRole('link', { name: en.integrations.proposalsLink })).toHaveAttribute('href', '/panel/proposals');
    } else {
      expect(screen.queryByRole('link', { name: en.integrations.proposalsLink })).not.toBeInTheDocument();
    }
  });

  it.each([
    ['#payments', 'stripe-webhook-url'],
    ['#stripe', 'stripe-webhook-url'],
    ['#unknown', 'connection-stripe-live'],
    ['#sending', 'email-test-connection'],
    ['#email', 'email-test-connection'],
    ['#ses', 'email-test-connection'],
    ['#smtp', 'email-test-connection'],
    ['#resend', 'email-test-connection'],
    ['#storage', 'storage-test-connection'],
    ['#s3', 'storage-test-connection'],
    ['#video', 'bunny-test-connection'],
    ['#bunny', 'bunny-test-connection'],
    ['#invoicing', 'ifirma-test-connection'],
    ['#ifirma', 'ifirma-test-connection'],
    ['#ksef', 'ifirma-test-connection'],
  ])('opens the preserved %s provider address', async (hash, testId) => {
    window.history.replaceState(null, '', `/panel/integrations${hash}`);
    renderPanel();
    if (hash === '#unknown') {
      expect(await screen.findByRole('tab', { name: en.integrations.tabConnections })).toHaveAttribute('aria-selected', 'true');
    } else {
      const breadcrumbs = await screen.findByRole('navigation', { name: en.common.breadcrumbs });
      expect(within(breadcrumbs).getByRole('link', { name: en.integrations.heading })).toHaveAttribute('href', '/panel/integrations#connections');
      expect(screen.queryByRole('tab', { name: en.integrations.tabConnections })).not.toBeInTheDocument();
    }
    if (testId === 'email-test-connection') {
      const expected = hash === '#ses' ? en.marketing.campaignsHeading : en.marketing.transactionalHeading;
      expect(await screen.findByRole('tab', { name: expected })).toHaveAttribute('aria-selected', 'true');
    }
    expect(await screen.findByTestId(testId)).toBeInTheDocument();
  });

  it('marks a telemetry probe as failed when the server returns lastProbeResult error', async () => {
    let probeResult: 'error' | 'ok' = 'error';
    const baseView = (lastProbeResult: 'error' | 'ok' | null) => ({
      settings: {
        provider: 'mongodb' as const,
        region: 'EU',
        connectedAt: '2026-12-01T10:00:00.000Z',
        lastProbeAt: lastProbeResult === null ? null : '2026-12-14T10:00:00.000Z',
        lastProbeResult,
        egressMode: 'stable' as const,
      },
      egress: { mode: 'stable' as const, ip: '192.0.2.1' },
      sync: {
        lastAcknowledgedSequence: 1,
        lastAcknowledgedAt: '2026-12-14T09:00:00.000Z',
        pendingBytes: 0,
        oldestPendingAt: null,
        gapCount: 0,
        admissionPaused: false,
      },
      hidesStatistics: false,
    });
    server.use(
      http.get('/api/integrations/telemetry', () => HttpResponse.json({ ok: true, data: baseView(null) })),
      http.post('/api/integrations/telemetry/probe', () => HttpResponse.json({ ok: true, data: baseView(probeResult) })),
    );
    window.history.replaceState(null, '', '/panel/integrations#telemetry');
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: en.telemetryStore.probe }));
    await backToConnections();
    const row = await screen.findByTestId('connection-telemetry');
    expect(row).toHaveTextContent(en.integrations.sessionTestFailed);
    expect(row).not.toHaveTextContent(en.integrations.testPassed);

    probeResult = 'ok';
    await userEvent.click(within(row).getByRole('link', { name: en.telemetryStore.title }));
    await userEvent.click(await screen.findByRole('button', { name: en.telemetryStore.probe }));
    await backToConnections();
    expect(await screen.findByTestId('connection-telemetry')).toHaveTextContent(en.integrations.testPassed);
  });

  it('follows a router-driven hash change while the panel stays mounted', async () => {
    const { router } = renderPanel();
    await screen.findByTestId('stripe-webhook-url');

    await router.navigate({ to: '/panel/integrations', hash: 'storage' });

    expect(await screen.findByTestId('storage-test-connection')).toBeInTheDocument();
  });

  it('follows a router-driven hash alias change while the panel stays mounted', async () => {
    const { router } = renderPanel();
    await screen.findByTestId('stripe-webhook-url');

    await router.navigate({ to: '/panel/integrations', hash: 'ksef' });

    expect(await screen.findByRole('heading', { level: 1, name: en.integrations.tabInvoicing })).toBeInTheDocument();
    expect(await screen.findByTestId('ifirma-test-connection')).toBeInTheDocument();
  });

  it('heads the e-mail subsection with its breadcrumb, active transport and send journal', async () => {
    window.history.replaceState(null, '', '/panel/integrations#email');
    renderPanel();

    const breadcrumbs = await screen.findByRole('navigation', { name: en.common.breadcrumbs });
    expect(within(breadcrumbs).getByText(en.integrations.tabEmail)).toHaveAttribute('aria-current', 'page');
    expect(within(breadcrumbs).getByRole('link', { name: en.integrations.heading })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('heading', { level: 1, name: en.integrations.tabEmail })).toBeInTheDocument();
    expect(await screen.findByText(en.marketing.poolTransport, { selector: 'header p' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: en.marketing.sendsLink })).toHaveAttribute('href', '/panel/marketing/sends');
  });

  it('gathers the whole sending configuration under the e-mail tab', async () => {
    window.history.replaceState(null, '', '/panel/integrations#email');
    renderPanel();

    expect(await screen.findByTestId('email-test-connection')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: new RegExp(en.marketing.ownSes) }));
    await userEvent.click(screen.getByRole('button', { name: new RegExp(en.marketing.ownSmtp) }));
    await userEvent.click(screen.getByRole('button', { name: new RegExp(en.marketing.ownResend) }));
    expect(screen.getByLabelText(en.marketing.accessKeyLabel)).toBeVisible();
    expect(screen.getByLabelText(en.marketing.smtpHostLabel)).toBeVisible();
    expect(screen.getByLabelText(en.marketing.resendApiKeyLabel)).toBeVisible();
    await userEvent.click(screen.getByRole('tab', { name: en.marketing.campaignsHeading }));
    expect(await screen.findByTestId('marketing-readiness')).toBeVisible();
    expect(screen.getByTestId('marketing-webhook-url')).toHaveTextContent(
      'https://app.example.test/api/webhooks/ses/webhook-token',
    );
    expect(screen.getByLabelText(en.marketing.accessKeyLabel)).toBeInTheDocument();
    expect(screen.getByLabelText(en.marketing.fromAddressLabel)).toBeInTheDocument();
    expect(screen.getByLabelText(en.marketing.smtpHostLabel)).toBeInTheDocument();
    expect(screen.getByLabelText(en.marketing.resendApiKeyLabel)).toBeInTheDocument();
    expect(screen.getByLabelText(en.marketing.footerLegalNameLabel)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: en.marketing.wizardTitle })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: en.marketing.reputationTitle })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: en.marketing.quota })).toBeInTheDocument();
  });

  it('creates an exclusive read-only report key without expiry', async () => {
    const { apiKeySubmissions } = renderPanel();
    await openTab(en.integrations.tabApiKeys);
    await userEvent.type(await screen.findByTestId('import-api-key-name'), 'Activity reporting');
    await userEvent.click(screen.getByTestId('import-api-key-content-scope'));
    await userEvent.click(screen.getByRole('checkbox', { name: en.integrations.reportKeysScope }));
    expect(screen.getByRole('checkbox', { name: en.integrations.importKeysContentScope })).toBeDisabled();
    expect(screen.queryByTestId('import-api-key-expiry')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('import-api-key-create'));
    await screen.findByTestId('import-api-key-secret');
    expect(apiKeySubmissions).toEqual([{ name: 'Activity reporting', scopes: ['report:read'], expiresAt: null }]);
  });

  it('creates a short-lived import key with independently selectable scopes', async () => {
    const { apiKeySubmissions } = renderPanel();

    await openTab(en.integrations.tabApiKeys);
    await userEvent.type(await screen.findByTestId('import-api-key-name'), 'Migration from a previous platform');
    await userEvent.click(screen.getByTestId('import-api-key-content-scope'));
    await userEvent.click(screen.getByTestId('import-api-key-users-scope'));
    const expiry = screen.getByTestId('import-api-key-expiry');
    expect(expiry).toHaveAttribute('type', 'date');
    expect(expiry).toHaveAttribute('max');
    await userEvent.click(screen.getByTestId('import-api-key-create'));

    expect(await screen.findByRole('group', { name: en.integrations.importKeysSecretLabel })).toHaveTextContent(
      'together_import_secret',
    );
    expect(apiKeySubmissions).toHaveLength(1);
    expect(apiKeySubmissions[0]).toMatchObject({
      name: 'Migration from a previous platform',
      scopes: ['import:content', 'import:users'],
    });
    const submission = apiKeyCreateInputSchema.parse(apiKeySubmissions[0]);
    expect(submission.expiresAt).toBeDefined();
    expect(Date.parse(submission.expiresAt ?? '')).toBeGreaterThan(Date.now());
  });

  it('lists active, expired, and revoked import keys and revokes an active key', async () => {
    const base: Pick<TenantApiKeyPublic, 'tenantId' | 'scopes' | 'createdAt'> = {
      tenantId: 'tenant-123',
      scopes: ['import:content'],
      createdAt: '1998-08-01T10:00:00.000Z',
    };
    renderPanel([], defaultSettings, null, 'success', [
      {
        ...base,
        id: 'active-key',
        name: 'Active migration',
        expiresAt: null,
        revokedAt: null,
      },
      {
        ...base,
        id: 'expired-key',
        name: 'Expired migration',
        expiresAt: '1992-08-10T10:00:00.000Z',
        revokedAt: null,
      },
      {
        ...base,
        id: 'revoked-key',
        name: 'Revoked migration',
        expiresAt: null,
        revokedAt: '1998-08-05T10:00:00.000Z',
      },
    ]);

    await openTab(en.integrations.tabApiKeys);
    expect(await screen.findByTestId('import-api-key-active-key')).toHaveTextContent(
      en.integrations.importKeysActive,
    );
    expect(screen.getByTestId('import-api-key-expired-key')).toHaveTextContent(
      en.integrations.importKeysExpired,
    );
    expect(screen.getByTestId('import-api-key-revoked-key')).toHaveTextContent(
      en.integrations.importKeysRevoked,
    );

    await userEvent.click(screen.getByTestId('import-api-key-revoke-active-key'));
    await userEvent.click(await screen.findByTestId('import-api-key-revoke-confirm'));
    await waitFor(() => {
      expect(screen.getByTestId('import-api-key-active-key')).toHaveTextContent(
        en.integrations.importKeysRevoked,
      );
    });
  });

  it('opens the import audit from an import key', async () => {
    renderPanel([], defaultSettings, null, 'success', [{
      id: 'audited-key', tenantId: 'tenant-123', name: 'Audited migration',
      scopes: ['import:users'], createdAt: '1998-08-01T10:00:00.000Z',
      expiresAt: null, revokedAt: null,
    }]);

    await openTab(en.integrations.tabApiKeys);
    await userEvent.click(await screen.findByTestId('import-api-key-audit-audited-key'));

    expect(await screen.findByText(/Member member-source/)).toBeInTheDocument();
  });

  it.each(['pending', 'error'] as const)('does not claim credentials are missing while secrets are %s', async (state) => {
    renderPanel([], defaultSettings, null, state);

    if (state === 'error') await screen.findAllByRole('alert');
    expect(screen.queryByTestId('payment-test-hint')).not.toBeInTheDocument();

    await openTab(en.integrations.tabStorage);

    if (state === 'error') await screen.findAllByRole('alert');
    expect(screen.queryByTestId('storage-test-hint')).not.toBeInTheDocument();
  });

  it('shows the per-tenant webhook URL that Together registers automatically', async () => {
    renderPanel();
    const url = await screen.findByTestId('stripe-webhook-url');
    await waitFor(() => {
      expect(url).toHaveTextContent('https://app.example.test/base/api/webhooks/stripe/tenant-123');
    });
    expect(screen.getByText(en.integrations.webhookUrlHint)).toBeInTheDocument();
  });

  it('offers key pairing only when the server enables Elements and sends both keys together', async () => {
    const { queryClient } = renderPanel();
    await screen.findByTestId('stripe-key-status');
    expect(screen.queryByTestId('stripe-publishable-key')).toBeNull();
    const requests: unknown[] = [];
    server.use(
      http.get('/api/tenant-secrets', () => HttpResponse.json({ ok: true, data: {
        secrets: [], stripeMode: null, stripeElementsEnabled: true, stripeWebhookUrl: 'https://app.example.test/webhook',
      } })),
      http.post('/api/integrations/stripe/configure', async ({ request }) => {
        requests.push(await request.json());
        return HttpResponse.json({ ok: true, data: { mode: 'live', webhookUrl: 'https://app.example.test/webhook' } });
      }),
    );
    await queryClient.invalidateQueries(actions.tenantSecrets);
    await userEvent.type(await screen.findByTestId('stripe-publishable-key'), 'pk_live_example');
    await userEvent.type(screen.getByTestId('stripe-restricted-key'), 'rk_live_example');
    await userEvent.click(screen.getByTestId('stripe-configure'));
    await screen.findByTestId('stripe-configured');
    expect(requests).toEqual([{ mode: 'live', restrictedKey: 'rk_live_example', publishableKey: 'pk_live_example' }]);
    expect(screen.getByTestId('stripe-publishable-key')).toHaveValue('');
  });

  it('saves the restricted key, creates the webhook, and shows the persisted live-mode badge', async () => {
    const { stripeConfigurations } = renderPanel();

    const status = await screen.findByTestId('stripe-key-status');
    expect(status).toHaveTextContent(en.integrations.notConfigured);

    await userEvent.type(screen.getByTestId('stripe-restricted-key'), 'rk_live_secret2345');
    await userEvent.click(screen.getByTestId('stripe-configure'));

    expect(await screen.findByTestId('stripe-configured')).toHaveTextContent(en.integrations.stripeConfigured);
    await waitFor(() => {
      expect(screen.getByTestId('stripe-key-status')).toHaveTextContent(en.integrations.configured);
    });
    expect(screen.getByTestId('stripe-key-status')).toHaveTextContent('••••2345');
    expect(screen.getByTestId('stripe-mode-badge')).toHaveTextContent(en.integrations.stripeLiveMode);
    expect(stripeConfigurations).toEqual(['rk_live_secret2345']);
    expect(screen.getByText(en.integrations.webhookActiveHint)).toBeInTheDocument();
  });

  it('configures the sandbox slot and reports its endpoint and last event', async () => {
    const { stripeConfigurations } = renderPanel(
      [
        { key: 'stripe.restrictedKey', maskedPreview: '••••2345', updatedAt: '1998-07-12T10:00:00.000Z' },
        { key: 'stripe.webhookSecret', maskedPreview: '••••9876', updatedAt: '1998-07-12T10:00:00.000Z' },
      ],
      defaultSettings,
      'live',
    );

    expect(await screen.findByTestId('stripe-test-key-status')).toHaveTextContent(en.integrations.notConfigured);
    expect(screen.queryByTestId('stripe-test-remove')).not.toBeInTheDocument();

    await userEvent.type(screen.getByTestId('stripe-test-restricted-key'), 'rk_test_secret2345');
    await userEvent.click(screen.getByTestId('stripe-test-configure'));

    expect(await screen.findByTestId('stripe-test-configured')).toHaveTextContent(en.integrations.stripeConfigured);
    await waitFor(() => {
      expect(screen.getByTestId('stripe-test-mode-badge')).toHaveTextContent(en.integrations.stripeTestMode);
    });
    expect(screen.getByText(en.integrations.stripeTestEndpointRegistered)).toBeInTheDocument();
    expect(screen.getByTestId('stripe-mode-badge')).toHaveTextContent(en.integrations.stripeLiveMode);
    expect(stripeConfigurations).toEqual(['rk_test_secret2345']);
    await waitFor(() => {
      expect(screen.getByTestId('stripe-test-webhook-url'))
        .toHaveTextContent('https://app.example.test/base/api/webhooks/stripe/tenant-123?mode=test');
    });
  });

  it('localizes the last sandbox event instead of printing the stored timestamp', async () => {
    renderPanel(
      [
        { key: 'stripe.testRestrictedKey', maskedPreview: '••••2345', updatedAt: '1998-07-12T10:00:00.000Z' },
        { key: 'stripe.testWebhookSecret', maskedPreview: '••••9876', updatedAt: '1998-07-12T10:00:00.000Z' },
      ],
      defaultSettings,
      null,
      'success',
      [],
      'owner',
      '1998-07-12T10:00:00.000Z',
    );

    const label = await screen.findByText(
      en.integrations.stripeTestLastEvent({ value: formatDateTime('1998-07-12T10:00:00.000Z', 'en') }),
    );
    expect(label).toBeInTheDocument();
    expect(screen.queryByText(/1998-07-12T10:00:00.000Z/u)).not.toBeInTheDocument();
  });

  it('removes the sandbox slot through the dedicated endpoint and keeps the live slot', async () => {
    const { stripeTestRemovals } = renderPanel(
      [
        { key: 'stripe.restrictedKey', maskedPreview: '••••2345', updatedAt: '1998-07-12T10:00:00.000Z' },
        { key: 'stripe.webhookSecret', maskedPreview: '••••9876', updatedAt: '1998-07-12T10:00:00.000Z' },
        { key: 'stripe.testRestrictedKey', maskedPreview: '••••1111', updatedAt: '1998-07-12T10:00:00.000Z' },
        { key: 'stripe.testWebhookSecret', maskedPreview: '••••2222', updatedAt: '1998-07-12T10:00:00.000Z' },
      ],
      defaultSettings,
      'live',
    );

    await userEvent.click(await screen.findByTestId('stripe-test-remove'));
    await userEvent.click(await screen.findByTestId('stripe-test-remove-confirm'));

    await waitFor(() => {
      expect(screen.getByTestId('stripe-test-key-status')).toHaveTextContent(en.integrations.notConfigured);
    });
    expect(stripeTestRemovals).toEqual(['removed']);
    expect(screen.getByTestId('stripe-key-status')).toHaveTextContent(en.integrations.configured);
  });

  it('warns when the live slot still stores a sandbox key', async () => {
    renderPanel(
      [
        { key: 'stripe.restrictedKey', maskedPreview: '••••2345', updatedAt: '1998-07-12T10:00:00.000Z' },
        { key: 'stripe.webhookSecret', maskedPreview: '••••9876', updatedAt: '1998-07-12T10:00:00.000Z' },
      ],
      defaultSettings,
      'test',
    );

    expect(await screen.findByTestId('stripe-live-slot-test-key'))
      .toHaveTextContent(en.integrations.stripeLiveSlotTestKey);
    expect(screen.getByTestId('stripe-live-probe-permissions')).toBeDisabled();
  });

  it('badges the mode a previously configured tenant stored', async () => {
    renderPanel([
      { key: 'stripe.restrictedKey', maskedPreview: '••••2345', updatedAt: '1998-07-12T10:00:00.000Z' },
      { key: 'stripe.webhookSecret', maskedPreview: '••••9876', updatedAt: '1998-07-12T10:00:00.000Z' },
    ], defaultSettings, 'test');

    expect(await screen.findByTestId('stripe-mode-badge')).toHaveTextContent(
      en.integrations.stripeTestMode,
    );
  });

  it('guards the test button until both Stripe secrets are stored', async () => {
    renderPanel();
    const hint = await screen.findByTestId('payment-test-hint');
    expect(hint).toHaveTextContent(en.integrations.saveKeysFirst);
    expect(screen.getByTestId('payment-test-connection')).toBeDisabled();
  });

  it('requires the storage wizard when only legacy credentials are stored', async () => {
    renderPanel([
      { key: 's3.accessKeyId', maskedPreview: '••••KEY1', updatedAt: '1998-07-12T10:00:00.000Z' },
      { key: 's3.secretAccessKey', maskedPreview: '••••KEY2', updatedAt: '1998-07-12T10:00:00.000Z' },
    ]);

    await openTab(en.integrations.tabStorage);
    expect(await screen.findByTestId('storage-provider-minio')).toBeInTheDocument();
    expect(screen.getByTestId('storage-test-connection')).toBeDisabled();
    expect(screen.getByTestId('storage-test-hint')).toHaveTextContent(en.integrations.s3SaveFirst);
  });

  it('shows the organization storage and its subfolder instead of the wizard', async () => {
    window.history.replaceState(null, '', '/panel/integrations');
    renderPanel([], defaultSettings, null, 'success', [], 'owner', null, undefined, {
      source: 'organization', subfolder: 'shop', organization: { slug: 'holding', name: 'Holding' }, configured: true,
    });

    const storage = await screen.findByTestId('connection-storage');
    await waitFor(() => expect(within(storage).getByText(en.integrations.configured)).toBeInTheDocument());
    await openTab(en.integrations.tabStorage);
    const notice = await screen.findByTestId('storage-inherited-notice');
    expect(notice).toHaveTextContent(en.integrations.storageInheritedNotice({ organization: 'Holding' }));
    expect(notice).toHaveTextContent(en.integrations.storageInheritedFolder({ subfolder: 'shop' }));
    expect(notice).not.toHaveTextContent(en.integrations.storageInheritedUnconfigured);
    expect(screen.queryByTestId('storage-provider-minio')).not.toBeInTheDocument();
    expect(screen.getByTestId('storage-test-connection')).toBeEnabled();
    expect(screen.queryByTestId('storage-test-hint')).not.toBeInTheDocument();
  });

  it('warns when the organization storage is not usable for the workspace', async () => {
    renderPanel(
      [{ key: 's3.configuration', maskedPreview: '••••', updatedAt: '1998-07-12T10:00:00.000Z' }],
      defaultSettings, null, 'success', [], 'owner', null, undefined,
      { source: 'organization', subfolder: null, organization: { slug: 'holding', name: 'Holding' }, configured: false },
    );

    await openTab(en.integrations.tabStorage);
    expect(await screen.findByTestId('storage-inherited-notice')).toHaveTextContent(en.integrations.storageInheritedUnconfigured);
    expect(screen.getByTestId('storage-test-connection')).toBeDisabled();
    await openTab(en.integrations.tabConnections);
    expect(within(await screen.findByTestId('connection-storage')).getByText(en.integrations.notConfigured)).toBeInTheDocument();
  });

  it('runs storage, email and payment through one diagnostic contract', async () => {
    const { testedProviders } = renderPanel([
      { key: 'stripe.restrictedKey', maskedPreview: '••••2345', updatedAt: '1998-07-12T10:00:00.000Z' },
      { key: 'stripe.webhookSecret', maskedPreview: '••••9876', updatedAt: '1998-07-12T10:00:00.000Z' },
      { key: 's3.configuration', maskedPreview: '••••KEY2', updatedAt: '1998-07-12T10:00:00.000Z' },
    ]);

    await waitFor(() => expect(screen.getByTestId('payment-test-connection')).toBeEnabled());
    await userEvent.click(screen.getByTestId('payment-test-connection'));
    expect(await screen.findByTestId('payment-test-result')).toHaveTextContent(en.integrations.paymentAvailable);

    await openTab(en.integrations.tabEmail);
    await userEvent.click(await screen.findByTestId('email-test-connection'));
    expect(await screen.findByTestId('email-test-result')).toHaveTextContent(en.integrations.emailAvailable);

    await openTab(en.integrations.tabStorage);
    await userEvent.click(await screen.findByTestId('storage-test-connection'));
    expect(await screen.findByTestId('storage-test-result')).toHaveTextContent(en.integrations.storageAvailable);

    expect(testedProviders).toEqual(['payment', 'email', 'storage']);
  });

  it('probes MinIO before saving the encrypted storage configuration', async () => {
    const { storageSubmissions } = renderPanel();
    await fillMinioConfiguration();

    expect(screen.getByText(en.integrations.storageProbeDescription)).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('storage-probe'));
    expect(await screen.findByTestId('storage-probe-success')).toHaveTextContent(
      en.integrations.storageProbeSuccess,
    );
    expect(screen.getByTestId('storage-save')).toBeEnabled();

    await userEvent.click(screen.getByTestId('storage-save'));
    expect(await screen.findByTestId('storage-save-success')).toHaveTextContent(
      en.integrations.storageSaved,
    );
    expect(storageSubmissions).toEqual([
      {
        provider: 'minio',
        endpoint: 'http://localhost:9000',
        region: 'us-east-1',
        bucket: 'together-test',
        accessKeyId: 'minio-access',
        secretAccessKey: 'minio-secret',
      },
      {
        provider: 'minio',
        endpoint: 'http://localhost:9000',
        region: 'us-east-1',
        bucket: 'together-test',
        accessKeyId: 'minio-access',
        secretAccessKey: 'minio-secret',
      },
    ]);
  });

  it.each([
    ['aws_s3', en.integrations.storageInstructionAws, 'docs.aws.amazon.com'],
    ['cloudflare_r2', en.integrations.storageInstructionR2, 'developers.cloudflare.com'],
    ['backblaze_b2', en.integrations.storageInstructionB2, 'backblaze.com'],
    ['minio', en.integrations.storageInstructionMinio, 'min.io'],
  ])('shows scoped key instructions for %s', async (provider, instructions, host) => {
    renderPanel();
    await openTab(en.integrations.tabStorage);
    await userEvent.click(await screen.findByTestId(`storage-provider-${provider}`));
    await userEvent.click(screen.getByTestId('storage-provider-continue'));

    expect(screen.getByText(instructions)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: en.integrations.storageInstructionLink })).toHaveAttribute(
      'href',
      expect.stringContaining(host),
    );
  });

  it.each([
    ['storage.wrong_region', en.integrations.storageProbeWrongRegion],
    ['storage.credentials', en.integrations.storageProbeCredentials],
    ['storage.bucket', en.integrations.storageProbeBucket],
    ['storage.cors', en.integrations.storageProbeCors],
    ['storage.unavailable', en.integrations.storageProbeUnavailable],
  ])('renders the mapped %s failure without raw SDK text', async (providerCode, message) => {
    renderPanel();
    server.use(
      http.post('/api/integrations/storage/probe', () =>
        HttpResponse.json(
          {
            ok: false,
            error: {
              code: 'integration_unavailable',
              message: 'RAW SDK ERROR',
              details: { providerCode },
            },
          },
          { status: 503 },
        ),
      ),
    );
    await fillMinioConfiguration();
    await userEvent.click(screen.getByTestId('storage-probe'));

    const alert = await screen.findByTestId('storage-probe-error');
    expect(alert).toHaveTextContent(message);
    expect(alert).not.toHaveTextContent('RAW SDK ERROR');
  });

  it('guards the Bunny test button until the key and library id are stored', async () => {
    renderPanel();
    await openTab(en.integrations.tabVideo);
    const hint = await screen.findByTestId('bunny-test-hint');
    expect(hint).toHaveTextContent(en.integrations.bunnySaveFirst);
    expect(screen.getByTestId('bunny-test-connection')).toBeDisabled();
    expect(await screen.findByText(en.integrations.bunnySecurityHint)).toBeInTheDocument();
    expect(await screen.findByTestId('secret-input-bunny.securityKey')).toBeInTheDocument();
  });

  it('keeps iFirma credentials write-only and tests the stored authentication pair', async () => {
    renderPanel([
      { key: 'ifirma.invoiceApiKey', maskedPreview: '••••2345', updatedAt: '1998-07-12T10:00:00.000Z' },
      { key: 'ifirma.username', maskedPreview: '••••.com', updatedAt: '1998-07-12T10:00:00.000Z' },
    ]);

    await openTab(en.integrations.tabInvoicing);
    expect(await screen.findByTestId('secret-input-ifirma.invoiceApiKey')).toHaveAttribute('type', 'password');
    expect(screen.getByTestId('secret-input-ifirma.username')).toHaveAttribute('type', 'password');
    await userEvent.click(screen.getByTestId('ifirma-test-connection'));
    expect(await screen.findByTestId('ifirma-test-result')).toHaveTextContent(
      'iFirma accepted the username and faktura API key.',
    );
  });

  it('guards the iFirma test until both credentials are stored', async () => {
    renderPanel();
    await openTab(en.integrations.tabInvoicing);
    expect(await screen.findByTestId('ifirma-test-connection')).toBeDisabled();
    expect(screen.getByTestId('ifirma-test-hint')).toHaveTextContent(en.integrations.ifirmaSaveFirst);
  });

  it('tests stored KSeF credentials where they are configured', async () => {
    renderPanel([
      { key: 'ksef.token', maskedPreview: '••••2345', updatedAt: '1998-07-12T10:00:00.000Z' },
      { key: 'ksef.contextNip', maskedPreview: '••••5555', updatedAt: '1998-07-12T10:00:00.000Z' },
    ]);

    await openTab(en.integrations.tabInvoicing);
    const testButton = await screen.findByTestId('ksef-test-connection');
    await waitFor(() => {
      expect(testButton).toBeEnabled();
    });
    await userEvent.click(testButton);

    expect(await screen.findByTestId('ksef-test-result')).toHaveTextContent(
      'KSeF accepted the token for this NIP context.',
    );
  });

  it('keeps KSeF test credentials separate and probes the test slot', async () => {
    renderPanel([
      { key: 'ksef.test.token', maskedPreview: '••••6789', updatedAt: '1998-07-12T10:00:00.000Z' },
      { key: 'ksef.test.contextNip', maskedPreview: '••••5555', updatedAt: '1998-07-12T10:00:00.000Z' },
    ]);
    let probes = 0;
    server.use(http.post('/api/integrations/ksef/test', async ({ request }) => {
      expect(await request.json()).toEqual({ mode: 'test' });
      probes += 1;
      return HttpResponse.json({ ok: true, data: { ok: true, diagnostic: 'Test credentials accepted.' } });
    }));
    await openTab(en.integrations.tabInvoicing);
    expect(await screen.findByText(en.integrations.ksefTestHeading)).toBeInTheDocument();
    expect(screen.getByText(en.integrations.ksefTestDescription)).toBeInTheDocument();
    expect(screen.getByTestId('ksef-test-connection')).toBeDisabled();
    const testSlot = screen.getByTestId('ksef-test-slot-test-connection');
    await waitFor(() => expect(testSlot).toBeEnabled());
    await userEvent.click(testSlot);
    expect(await screen.findByTestId('ksef-test-slot-test-result')).toHaveTextContent('Test credentials accepted.');
    expect(probes).toBe(1);
    expect(screen.getByTestId('secret-input-ksef.test.token')).toHaveValue('');
  });

  it('guards the KSeF test until the token and context NIP are stored', async () => {
    renderPanel();
    await openTab(en.integrations.tabInvoicing);
    expect(await screen.findByTestId('ksef-test-connection')).toBeDisabled();
    expect(screen.getByTestId('ksef-test-hint')).toHaveTextContent(en.integrations.ksefSaveFirst);
  });

  it('saves the Bunny library id and reports the connection diagnostic', async () => {
    renderPanel([
      { key: 'bunny.apiKey', maskedPreview: '••••2345', updatedAt: '1998-07-12T10:00:00.000Z' },
    ]);

    await openTab(en.integrations.tabVideo);
    await userEvent.type(await screen.findByTestId('bunny-library-id'), 'lib-1');
    await userEvent.click(screen.getByTestId('bunny-library-id-save'));
    expect(await screen.findByTestId('bunny-library-id-saved')).toHaveTextContent(en.integrations.saved);

    const testButton = screen.getByTestId('bunny-test-connection');
    await waitFor(() => {
      expect(testButton).toBeEnabled();
    });
    await userEvent.click(testButton);
    expect(await screen.findByTestId('bunny-test-result')).toHaveTextContent('3 video(s)');
  });

  it('saves the Bunny Stream CDN hostname', async () => {
    renderPanel();

    await openTab(en.integrations.tabVideo);
    const input = await screen.findByTestId('bunny-cdn-hostname');
    expect(input).toHaveAttribute('placeholder', 'vz-xxxxxxx-xxx.b-cdn.net');
    expect(screen.getByText(en.integrations.bunnyCdnHostnameHelper)).toBeInTheDocument();
    await userEvent.type(input, 'vz-demo-123.b-cdn.net');
    await userEvent.click(screen.getByTestId('bunny-cdn-hostname-save'));

    expect(await screen.findByTestId('bunny-cdn-hostname-saved')).toHaveTextContent(
      en.integrations.saved,
    );
    await waitFor(() => {
      expect(screen.getByTestId('bunny-cdn-hostname')).toHaveValue('vz-demo-123.b-cdn.net');
    });
  });

  describe.each([
    { field: 'bunnyStreamLibraryId', testId: 'bunny-library-id', otherField: 'bunnyStreamCdnHostname', otherTestId: 'bunny-cdn-hostname', edited: 'library-2', newer: 'vz-newer.b-cdn.net' } as const,
    { field: 'bunnyStreamCdnHostname', testId: 'bunny-cdn-hostname', otherField: 'bunnyStreamLibraryId', otherTestId: 'bunny-library-id', edited: 'vz-edited.b-cdn.net', newer: 'library-3' } as const,
  ])('Bunny setting $field in an outdated copy', ({ field, testId, otherField, otherTestId, edited, newer }) => {
    const stored = { ...defaultSettings, bunnyStreamLibraryId: 'library-1', bunnyStreamCdnHostname: 'vz-stored.b-cdn.net' };
    const openVideo = async (settingsLoad?: Promise<void>) => {
      const panel = renderPanel([], stored, null, 'success', [], 'owner', null, undefined, undefined, settingsLoad);
      await openTab(en.integrations.tabVideo);
      return { ...panel, input: await screen.findByTestId(testId), save: screen.getByTestId(`${testId}-save`) };
    };

    it('is saved alone and the other setting shows its newer value', async () => {
      const { settingsSubmissions, changeElsewhere, input, save } = await openVideo();
      await waitFor(() => expect(save).toBeEnabled());
      changeElsewhere({ [otherField]: newer });

      await userEvent.clear(input);
      await userEvent.type(input, edited);
      await userEvent.click(save);

      expect(await screen.findByTestId(`${testId}-saved`)).toBeInTheDocument();
      expect(settingsSubmissions).toEqual([{ [field]: edited }]);
      expect(input).toHaveValue(edited);
      expect(screen.getByTestId(otherTestId)).toHaveValue(newer);
    });

    it('is not sent without an edit, so its newer value stays', async () => {
      const { queryClient, settingsSubmissions, changeElsewhere, input, save } = await openVideo();
      await waitFor(() => expect(save).toBeEnabled());
      changeElsewhere({ [field]: edited });

      await userEvent.click(save);
      await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());

      await waitFor(() => expect(input).toHaveValue(edited));
      expect(settingsSubmissions).toEqual([]);
    });

    it('shows the newer value and sends nothing after the edit was undone or was stored', async () => {
      const { queryClient, settingsSubmissions, changeElsewhere, input, save } = await openVideo();
      await waitFor(() => expect(save).toBeEnabled());
      const receive = async (value: string) => {
        changeElsewhere({ [field]: value });
        await act(async () => {
          await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      };
      const enter = (value: string) => fireEvent.change(input, { target: { value } });
      enter(edited);
      await receive('newer.example.org');
      enter(stored[field]);
      expect(input).toHaveValue('newer.example.org');

      enter(edited);
      await receive(edited);
      await receive('newest.example.org');
      expect(input).toHaveValue('newest.example.org');

      fireEvent.click(save);
      await act(() => queryClient.invalidateQueries(actions.tenantSettingsInvalidates()));
      expect(settingsSubmissions).toEqual([]);
    });

    it('cannot be saved before the settings have loaded', async () => {
      let finishLoading: () => void = () => undefined;
      const { settingsSubmissions, input, save } = await openVideo(new Promise((resolve) => { finishLoading = resolve; }));

      expect(save).toBeDisabled();
      const form = input.closest('form');
      if (form === null) throw new Error('The field has no form');
      fireEvent.submit(form);
      finishLoading();

      await waitFor(() => expect(save).toBeEnabled());
      expect(settingsSubmissions).toEqual([]);
    });
  });

  it('removes a configured iFirma invoice API key', async () => {
    renderPanel([
      { key: 'ifirma.invoiceApiKey', maskedPreview: '••••2345', updatedAt: '1998-07-12T10:00:00.000Z' },
    ]);

    await openTab(en.integrations.tabInvoicing);
    const field = (await screen.findByTestId('secret-input-ifirma.invoiceApiKey')).closest('form');
    expect(field).not.toBeNull();
    if (!field) return;
    await userEvent.click(within(field).getByTestId('secret-remove-ifirma.invoiceApiKey'));
    expect(await screen.findByText(en.integrations.removeSecretConfirmBody({ label: en.integrations.ifirmaInvoiceApiKeyLabel }))).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('secret-remove-confirm-ifirma.invoiceApiKey'));

    await waitFor(() => {
      expect(screen.getByTestId('secret-status-ifirma.invoiceApiKey')).toHaveTextContent(
        en.integrations.notConfigured,
      );
    });
  });

  it('removes a configured iFirma username', async () => {
    renderPanel([
      { key: 'ifirma.username', maskedPreview: '••••2345', updatedAt: '1998-07-12T10:00:00.000Z' },
    ]);

    await openTab(en.integrations.tabInvoicing);
    const field = (await screen.findByTestId('secret-input-ifirma.username')).closest('form');
    expect(field).not.toBeNull();
    if (!field) return;
    await userEvent.click(within(field).getByTestId('secret-remove-ifirma.username'));
    expect(await screen.findByText(en.integrations.removeSecretConfirmBody({ label: en.integrations.ifirmaUsernameLabel }))).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('secret-remove-confirm-ifirma.username'));

    await waitFor(() => {
      expect(screen.getByTestId('secret-status-ifirma.username')).toHaveTextContent(
        en.integrations.notConfigured,
      );
    });
  });

  it('removes all live Stripe records from the configuration card', async () => {
    const { tenantSecretRemovals } = renderPanel([
      { key: 'stripe.restrictedKey', maskedPreview: '••••2345', updatedAt: '1998-07-12T10:00:00.000Z' },
      { key: 'stripe.webhookSecret', maskedPreview: '••••9876', updatedAt: '1998-07-12T10:00:00.000Z' },
      { key: 'stripe.webhookEndpointId', maskedPreview: '••••oint', updatedAt: '1998-07-12T10:00:00.000Z' },
    ], defaultSettings, 'live');

    await userEvent.click(await screen.findByTestId('stripe-remove'));
    expect(await screen.findByText(en.integrations.stripeDisconnectConfirmBody)).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('stripe-remove-confirm'));

    await waitFor(() => {
      expect(screen.getByTestId('stripe-key-status')).toHaveTextContent(
        en.integrations.notConfigured,
      );
    });
    expect(screen.queryByTestId('stripe-mode-badge')).not.toBeInTheDocument();
    expect(screen.getByTestId('payment-test-connection')).toBeDisabled();
    expect(tenantSecretRemovals).toEqual([
      'stripe.webhookSecret',
      'stripe.restrictedKey',
      'stripe.webhookEndpointId',
    ]);
  });

  it('disconnects a legacy live Stripe configuration without an endpoint marker', async () => {
    const { tenantSecretRemovals } = renderPanel([
      { key: 'stripe.restrictedKey', maskedPreview: '••••2345', updatedAt: '1998-07-12T10:00:00.000Z' },
      { key: 'stripe.webhookSecret', maskedPreview: '••••9876', updatedAt: '1998-07-12T10:00:00.000Z' },
    ], defaultSettings, 'live');

    await userEvent.click(await screen.findByTestId('stripe-remove'));
    await userEvent.click(screen.getByTestId('stripe-remove-confirm'));

    await waitFor(() => {
      expect(screen.queryByText(en.integrations.stripeDisconnectConfirmBody)).not.toBeInTheDocument();
      expect(screen.getByTestId('stripe-key-status')).toHaveTextContent(en.integrations.notConfigured);
    });
    expect(tenantSecretRemovals).toEqual([
      'stripe.webhookSecret',
      'stripe.restrictedKey',
      'stripe.webhookEndpointId',
    ]);
  });

  it('edits and saves checkout appearance in the Stripe section', async () => {
    const { settingsSubmissions } = renderPanel();
    expect(await screen.findByText(en.integrations.checkoutAppearance.heading)).toBeInTheDocument();
    const displayName = await screen.findByTestId('checkout-appearance-displayName');
    await waitFor(() => expect(displayName).toBeEnabled());
    await userEvent.type(displayName, 'Studio Checkout');
    await userEvent.type(screen.getByTestId('checkout-appearance-logoUrl'), 'https://cdn.example.test/logo.png');
    await userEvent.type(screen.getByTestId('checkout-appearance-buttonColor'), '#123456');
    await userEvent.click(screen.getByRole('combobox', { name: en.integrations.checkoutAppearance.fontFamily }));
    await userEvent.click(screen.getByRole('option', { name: 'inter' }));
    await userEvent.click(screen.getByRole('combobox', { name: en.integrations.checkoutAppearance.borderStyle }));
    await userEvent.click(screen.getByRole('option', { name: 'pill' }));
    await userEvent.click(screen.getByTestId('checkout-appearance-save'));
    expect(await screen.findByTestId('checkout-appearance-saved')).toBeInTheDocument();
    expect(settingsSubmissions).toEqual([{ checkoutAppearance: {
      displayName: 'Studio Checkout', logoUrl: 'https://cdn.example.test/logo.png',
      buttonColor: '#123456', fontFamily: 'inter', borderStyle: 'pill',
    }, startedFrom: { checkoutAppearance: {} } }]);
  });

  it('keeps checkout appearance read-only for administrators', async () => {
    renderPanel([], defaultSettings, null, 'success', [], 'admin');
    expect(await screen.findByTestId('checkout-appearance-displayName')).toBeDisabled();
    expect(screen.queryByTestId('checkout-appearance-save')).not.toBeInTheDocument();
  });

  it('saves the member billing portal URL alongside the Stripe credentials', async () => {
    const { settingsSubmissions } = renderPanel();

    await userEvent.type(
      await screen.findByTestId('billing-portal-url'),
      'https://billing.stripe.com/p/login/test',
    );
    await userEvent.click(screen.getByTestId('billing-portal-save'));

    expect(await screen.findByTestId('billing-portal-saved')).toBeInTheDocument();
    expect(settingsSubmissions).toEqual([
      { billingPortalUrl: 'https://billing.stripe.com/p/login/test' },
    ]);
  });

  it('disables the billing portal URL and save button while its save is pending', async () => {
    const { settingsSubmissions, holdSettingsSave } = renderPanel();
    let release = () => {};
    holdSettingsSave(new Promise<void>((resolve) => { release = resolve; }));
    const field = await screen.findByTestId('billing-portal-url');
    const save = screen.getByTestId('billing-portal-save');
    const url = 'https://billing.example.test/pending';
    await userEvent.type(field, url);
    await userEvent.click(save);
    await waitFor(() => expect(settingsSubmissions).toEqual([{ billingPortalUrl: url }]));
    try {
      expect(field).toBeDisabled();
      expect(save).toBeDisabled();
      await userEvent.type(field, '/discarded');
      fireEvent.click(save);
      expect(field).toHaveValue(url);
      expect(settingsSubmissions).toHaveLength(1);
    } finally { release(); }
    expect(await screen.findByTestId('billing-portal-saved')).toBeInTheDocument();
    await waitFor(() => expect(field).toBeEnabled());
    expect(field).toHaveValue(url);
  });

  it('sends no billing portal URL without an edit', async () => {
    const { settingsSubmissions } = renderPanel([], { ...defaultSettings, billingPortalUrl: 'https://billing.example.com/stored' });
    const field = await screen.findByTestId('billing-portal-url');
    expect(field).toHaveValue('https://billing.example.com/stored');
    expect(screen.getByTestId('billing-portal-save')).toBeDisabled();

    await userEvent.type(field, '2{Backspace}');
    expect(screen.getByTestId('billing-portal-save')).toBeDisabled();
    fireEvent.submit(field);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(settingsSubmissions).toEqual([]);
  });

  it('cannot save the billing portal URL before the settings have loaded', async () => {
    const { settingsSubmissions } = renderPanel();
    let finishReading = () => {};
    const reading = new Promise<void>((resolve) => { finishReading = resolve; });
    server.use(http.get('/api/tenant/settings', async () => {
      await reading;
      return HttpResponse.json({ ok: true, data: { settings: defaultSettings } });
    }));

    const save = await screen.findByTestId('billing-portal-save');
    expect(screen.getByTestId('billing-portal-url-loading')).toBeInTheDocument();
    expect(save).toBeDisabled();
    fireEvent.submit(save);
    finishReading();
    expect(await screen.findByTestId('billing-portal-url')).toBeEnabled();
    expect(settingsSubmissions).toEqual([]);
  });

  it('shows a newer billing portal URL until the field is edited, then keeps the edit until it is saved', async () => {
    const { settingsSubmissions, queryClient } = renderPanel();
    const field = await screen.findByTestId('billing-portal-url');
    const readNewer = async (billingPortalUrl: string) => {
      server.use(http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings: { ...defaultSettings, billingPortalUrl } } })));
      await act(async () => {
        await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };

    await readNewer('https://billing.example.com/newer');
    await waitFor(() => expect(field).toHaveValue('https://billing.example.com/newer'));
    await userEvent.type(field, '-edited');
    await readNewer('https://billing.example.com/newest');
    expect(field).toHaveValue('https://billing.example.com/newer-edited');

    await userEvent.click(screen.getByTestId('billing-portal-save'));
    await screen.findByTestId('billing-portal-saved');
    expect(settingsSubmissions).toEqual([{ billingPortalUrl: 'https://billing.example.com/newer-edited' }]);
    await waitFor(() => expect(field).toHaveValue('https://billing.example.com/newest'));
  });

  it('sends nothing after an edit of an empty billing portal URL is undone while a newer URL arrived', async () => {
    const { settingsSubmissions, queryClient } = renderPanel();
    const field = await screen.findByTestId('billing-portal-url');
    await userEvent.type(field, 'h');
    server.use(http.get('/api/tenant/settings', () => HttpResponse.json({
      ok: true, data: { settings: { ...defaultSettings, billingPortalUrl: 'https://billing.example.com/newer' } },
    })));
    await act(() => queryClient.invalidateQueries(actions.tenantSettingsInvalidates()));
    expect(field).toHaveValue('h');

    await userEvent.type(field, '{Backspace}');
    await waitFor(() => expect(field).toHaveValue('https://billing.example.com/newer'));
    expect(screen.getByTestId('billing-portal-save')).toBeDisabled();
    fireEvent.submit(field);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(settingsSubmissions).toEqual([]);

    await userEvent.type(field, '-edited');
    await userEvent.click(screen.getByTestId('billing-portal-save'));
    await screen.findByTestId('billing-portal-saved');
    expect(settingsSubmissions).toEqual([{ billingPortalUrl: 'https://billing.example.com/newer-edited' }]);
  });

  it('locks the billing portal save after a failed re-read until the settings are read again', async () => {
    const { settingsSubmissions, queryClient } = renderPanel();
    const field = await screen.findByTestId('billing-portal-url');
    await userEvent.type(field, 'https://billing.example.com/edited');
    expect(screen.getByTestId('billing-portal-save')).toBeEnabled();
    let readsFail = true;
    server.use(http.get('/api/tenant/settings', () => readsFail
      ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'down' } }, { status: 500 })
      : HttpResponse.json({ ok: true, data: { settings: defaultSettings } })));
    await act(() => queryClient.invalidateQueries(actions.tenantSettingsInvalidates()));

    await waitFor(() => expect(screen.getByTestId('billing-portal-save')).toBeDisabled());
    expect(field).toHaveValue('https://billing.example.com/edited');
    fireEvent.submit(field);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(settingsSubmissions).toEqual([]);

    readsFail = false;
    await act(() => queryClient.invalidateQueries(actions.tenantSettingsInvalidates()));
    await waitFor(() => expect(screen.getByTestId('billing-portal-save')).toBeEnabled());
    await userEvent.click(screen.getByTestId('billing-portal-save'));
    await screen.findByTestId('billing-portal-saved');
    expect(settingsSubmissions).toEqual([{ billingPortalUrl: 'https://billing.example.com/edited' }]);
  });

  it('keeps the billing portal URL read-only for staff without the owner role', async () => {
    renderPanel([], defaultSettings, null, 'success', [], 'admin');

    expect(await screen.findByTestId('billing-portal-url')).toBeDisabled();
    expect(screen.queryByTestId('billing-portal-save')).not.toBeInTheDocument();
  });

  describe('Stripe permission check', () => {
    it('disables both buttons until their mode has a configured key', async () => {
      renderPanel();
      expect(await screen.findByTestId('stripe-live-probe-permissions')).toBeDisabled();
      expect(screen.getByTestId('stripe-test-probe-permissions')).toBeDisabled();
    });

    it.each(['live', 'test'] as const)('probes the %s slot and renders all three statuses and details', async (mode) => {
      const submissions: unknown[] = [];
      server.use(http.post('/api/integrations/stripe/probe', async ({ request }) => {
        submissions.push(await request.json());
        return HttpResponse.json({ ok: true, data: { mode, allOk: false, checkedAt: '2026-10-10T12:00:00.000Z', checks: [
          { resource: 'Subscriptions', permission: 'read', status: 'ok' },
          { resource: 'Coupons', permission: 'write', status: 'missing', detail: 'Coupon write denied' },
          { resource: 'Promotion Codes', permission: 'write', status: 'error', reason: 'coupon-probe-failed' },
        ] } });
      }));
      renderPanel([
        { key: mode === 'live' ? 'stripe.restrictedKey' : 'stripe.testRestrictedKey', maskedPreview: '••••1234', updatedAt: '2026-10-10T12:00:00.000Z' },
      ], defaultSettings, mode === 'live' ? 'live' : null);
      const button = await screen.findByTestId(`stripe-${mode}-probe-permissions`);
      expect(button).toBeEnabled();
      expect(button).toHaveTextContent(en.integrations.stripeProbePermissions);
      expect(screen.getByTestId(`stripe-${mode === 'live' ? 'test' : 'live'}-probe-permissions`)).toBeDisabled();
      await userEvent.click(button);
      expect(await screen.findByText(en.integrations.stripeProbeStatuses.missing)).toBeInTheDocument();
      expect(screen.getByText(en.integrations.stripeProbeStatuses.ok)).toBeInTheDocument();
      expect(screen.getByText(en.integrations.stripeProbeStatuses.error)).toBeInTheDocument();
      expect(screen.getByText('Coupon write denied')).toBeInTheDocument();
      expect(screen.getByText(en.integrations.stripeProbeReasons['coupon-probe-failed'])).toBeInTheDocument();
      expect(screen.getAllByText(en.integrations.stripeProbeNote)).toHaveLength(2);
      expect(submissions).toEqual([{ mode }]);
    });
  });
});
