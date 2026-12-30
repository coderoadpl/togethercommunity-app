import { workspaceEmailTransport } from '#core/server/testing/email-transport-fake.js';
import { ensureTransactionalSesConfiguration } from '#core/server/usecases/transactional-ses-configuration.js';
import { describe, expect, it, vi } from 'vitest';

import { err, notFound, ok, tenantSesSettingsSchema, TRANSACTIONAL_SES_CONFIGURATION_FAILURE, type EmailTransportBundle, type TenantSesSettings } from '#core/domain/index.js';

import {
  createEmailIntegrationTransportResolver,
  createResendTransactionalResolver,
  createSmtpTransactionalResolver,
  createTenantSesTransactionalResolver,
} from './transactional-resolvers.js';

import { createLayeredTransactionalEmailSender } from '#core/server/usecases/layered-transactional-email.js';

const controlPlane = {
  ensureConfigurationSet: async (_credentials: unknown, name: string) => ok({ name }),
  ensureEventDestination: async () => ok({ ready: true as const }),
};
const infrastructure = {
  readiness: { ensure: (_tenantId: string, credentials: Parameters<typeof ensureTransactionalSesConfiguration>[0], settings: Parameters<typeof ensureTransactionalSesConfiguration>[1]) => ensureTransactionalSesConfiguration(credentials, settings, controlPlane) },
  logger: { warn: vi.fn() },
};
const message = { to: 'member@example.test', subject: 'Test', html: '<p>Test</p>', text: 'Test' };

describe('transactional e-mail transport resolvers', () => {
  it.each(['organization', 'workspace'] as const)('uses the platform pool only for an empty workspace, not a refused %s source', async (source) => {
    const settings = tenantSesSettingsSchema.parse({ tenantId: 'tenant-1', fromName: 'Example', fromAddress: 'sender@example.test', identity: 'example.test', identityVerifiedAt: null, webhookToken: 'example-webhook-token-123456', identityCheckedAt: null, identityCheckError: null, configurationSet: null, snsTopicArn: null, snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null, trackingEnabled: false, autoPauseOnCritical: false, quotaRatePerSec: 0, quotaDaily: 0, quotaSentLast24Hours: 0, quotaRefreshedAt: null, inSandbox: true, webhookVerifiedAt: null, footerLegalName: '', footerAddress: '', broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null });
    const bundle: EmailTransportBundle = { source, settings, secrets: source === 'organization' ? {
      'ses.accessKeyId': ok('example-key'), 'ses.secretAccessKey': ok('example-secret'), 'ses.region': ok('eu-central-1'),
    } : {} };
    const read = vi.fn(async () => bundle);
    const transport = { ...workspaceEmailTransport(), read };
    const send = vi.fn(async () => ok({ messageId: 'platform-message' }));
    const port = { send, healthcheck: async () => ok({ healthy: true as const }), test: async () => ok({ code: 'email.available' as const, message: 'Available' }) };
    const emailFor = vi.fn(() => port);
    const repository = { findByTenant: async () => settings, findByWebhookToken: async () => settings, upsert: async () => settings, updateQuotaIfSesStateMatches: async () => false };
    const transports = createEmailIntegrationTransportResolver({
      ses: createTenantSesTransactionalResolver(repository, transport, infrastructure, emailFor),
      smtp: createSmtpTransactionalResolver(transport, emailFor),
      resend: createResendTransactionalResolver(transport, emailFor),
    }, transport);
    const reserve = vi.fn(async () => true);
    const settle = vi.fn(async () => undefined);
    const sender = createLayeredTransactionalEmailSender({ transports, platform: port, platformLimit: 1000,
      pool: { reserve, settle, usage: async () => ({ sent: 0, reserved: 0 }), recordCapExemptSend: async () => undefined } });
    const result = await sender.send({ tenantId: 'tenant-1', ...message });
    if (source === 'organization') {
      expect(result).toMatchObject({ ok: false, error: { code: 'integration_not_configured' } });
      expect(reserve).not.toHaveBeenCalled();
      expect(settle).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    } else {
      expect(result).toEqual(ok({ messageId: 'platform-message', transport: 'platform' }));
      expect(reserve).toHaveBeenCalledExactlyOnceWith('tenant-1', 1000);
      expect(settle).toHaveBeenCalledExactlyOnceWith('tenant-1', true);
      expect(send).toHaveBeenCalledExactlyOnceWith({ tenantId: 'tenant-1', ...message });
    }
    expect(emailFor).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledExactlyOnceWith('tenant-1');
  });

  it('attaches the non-engagement configuration set to transactional SES', async () => {
    const tenantSettings = {
      tenantId: 'tenant-1',
      fromAddress: 'mail@example.test',
      fromName: 'Example',
      identity: 'example.test',
      replyTo: null, identityVerifiedAt: '2026-07-22T00:00:00.000Z',
      identityCheckedAt: null,
      identityCheckError: null,
      configurationSet: 'marketing',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:tenant-1',
      snsSubscriptionEndpoint: null,
      snsSubscriptionConfirmedAt: null,
      trackingEnabled: true,
      autoPauseOnCritical: true,
      webhookToken: 'token-token-token-token-token',
      quotaRatePerSec: 10,
      quotaDaily: 1000,
      quotaSentLast24Hours: 0,
      quotaRefreshedAt: '2026-07-22T00:00:00.000Z',
      inSandbox: false,
      webhookVerifiedAt: '2026-07-22T00:00:00.000Z',
      footerLegalName: 'Example sp. z o.o.',
      footerAddress: 'Example Street 1',
      broadcastsEnabled: true,
      reputationAlertStatus: null,
      reputationAlertedAt: null,
    };
    const settings = {
      findByTenant: async () => tenantSettings,
      findByWebhookToken: async () => tenantSettings,
      upsert: async () => tenantSettings,
      updateQuotaIfSesStateMatches: async () => false,
    };
    const emailFor = vi.fn(() => ({
      healthcheck: async () => ok({ healthy: true as const }),
      test: async () => ok({ code: 'email.available' as const, message: 'Email is available.' }),
      send: async () => ok({ messageId: 'message-1', transport: 'tenant-ses' as const }),
    }));
    const resolver = createTenantSesTransactionalResolver(
      settings,
      workspaceEmailTransport({ settings: settings, credentials: {
        resolve: async () => ok({
          accessKeyId: 'access-key',
          secretAccessKey: 'secret-key',
          region: 'eu-central-1',
        }),
      } }),
      infrastructure,
      emailFor,
    );

    await expect(resolver.resolve('tenant-1')).resolves.not.toBeNull();
    expect(emailFor).toHaveBeenCalledWith(expect.objectContaining({
      configurationSet: 'marketing-transactional',
    }));
  });

  it('sends without a configuration set when a verified tenant has none, with one warning', async () => {
    const warn = vi.fn();
    const tenantSettings = {
      tenantId: 'tenant-1',
      fromAddress: 'mail@example.test',
      fromName: 'Example',
      identity: 'example.test',
      replyTo: null, identityVerifiedAt: '2026-07-22T00:00:00.000Z',
      identityCheckedAt: null,
      identityCheckError: null,
      configurationSet: null,
      snsTopicArn: null,
      snsSubscriptionEndpoint: null,
      snsSubscriptionConfirmedAt: null,
      trackingEnabled: false,
      autoPauseOnCritical: false,
      webhookToken: 'token-token-token-token-token',
      quotaRatePerSec: 0,
      quotaDaily: 0,
      quotaSentLast24Hours: 0,
      quotaRefreshedAt: null,
      inSandbox: true,
      webhookVerifiedAt: null,
      footerLegalName: 'Example sp. z o.o.',
      footerAddress: 'Example Street 1',
      broadcastsEnabled: false,
      reputationAlertStatus: null,
      reputationAlertedAt: null,
    };
    const emailFor = vi.fn(() => ({
      healthcheck: async () => ok({ healthy: true as const }),
      test: async () => ok({ code: 'email.available' as const, message: 'Email is available.' }),
      send: async () =>
        ok({ messageId: 'message-1', transport: 'tenant-ses' as const }),
    }));
    const resolver = createTenantSesTransactionalResolver(
      {
        findByTenant: async () => tenantSettings,
        findByWebhookToken: async () => tenantSettings,
        upsert: async () => tenantSettings,
        updateQuotaIfSesStateMatches: async () => false,
      },
      workspaceEmailTransport({ settings: { findByTenant: async () => tenantSettings }, credentials: {
        resolve: async () =>
          ok({
            accessKeyId: 'access-key',
            secretAccessKey: 'secret-key',
            region: 'eu-central-1',
          }),
      } }),
      { ...infrastructure, logger: { warn } },
      emailFor,
    );

    const email = await resolver.resolve('tenant-1');
    expect(email).not.toBeNull();
    expect(await email?.send({ to: 'member@example.test', subject: 'Test', html: '<p>Test</p>', text: 'Test' }))
      .toMatchObject({ ok: true, value: { messageId: 'message-1' } });
    expect(emailFor).toHaveBeenCalledWith(expect.objectContaining({ configurationSet: null }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('tenant=tenant-1'));
  });

  describe('tenant SES states reachable before the transactional configuration repair', () => {
    const verified: TenantSesSettings = {
      tenantId: 'tenant-1',
      fromAddress: 'mail@example.test',
      fromName: 'Example',
      identity: 'example.test',
      replyTo: null,
      identityVerifiedAt: '2026-07-22T00:00:00.000Z',
      identityCheckedAt: null,
      identityCheckError: null,
      configurationSet: 'marketing',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:tenant-1',
      snsSubscriptionEndpoint: null,
      snsSubscriptionConfirmedAt: null,
      trackingEnabled: false,
      autoPauseOnCritical: false,
      webhookToken: 'token-token-token-token-token',
      quotaRatePerSec: 10,
      quotaDaily: 1000,
      quotaSentLast24Hours: 0,
      quotaRefreshedAt: null,
      inSandbox: false,
      webhookVerifiedAt: null,
      footerLegalName: 'Example sp. z o.o.',
      footerAddress: 'Example Street 1',
      broadcastsEnabled: false,
      reputationAlertStatus: null,
      reputationAlertedAt: null,
    };
    const repairError = `${TRANSACTIONAL_SES_CONFIGURATION_FAILURE}SES rejected the credentials.`;
    const build = (tenantSettings: TenantSesSettings | null, credentialsResolve = true) => {
      const warn = vi.fn();
      const emailFor = vi.fn(() => ({
        healthcheck: async () => ok({ healthy: true as const }),
        test: async () => ok({ code: 'email.available' as const, message: 'Email is available.' }),
        send: async () => ok({ messageId: 'message-1' }),
      }));
      const resolver = createTenantSesTransactionalResolver(
        {
          findByTenant: async () => tenantSettings,
          findByWebhookToken: async () => tenantSettings,
          upsert: async (_tenantId, next) => next,
          updateQuotaIfSesStateMatches: async () => false,
        },
        workspaceEmailTransport({ settings: { findByTenant: async () => tenantSettings }, credentials: {
          resolve: async () => credentialsResolve
            ? ok({ accessKeyId: 'access-key', secretAccessKey: 'secret-key', region: 'eu-central-1' })
            : err(notFound('SES credentials are not configured')),
        } }),
        { ...infrastructure, logger: { warn } },
        emailFor,
      );
      return { resolver, emailFor, warn };
    };

    it('falls through when the tenant has no SES settings', async () => {
      const test = build(null);
      await expect(test.resolver.resolve('tenant-1')).resolves.toBeNull();
      expect(test.emailFor).not.toHaveBeenCalled();
    });

    it.each([null, repairError])('falls through while the identity is unverified (identityCheckError=%s)', async (identityCheckError) => {
      const test = build({ ...verified, identityVerifiedAt: null, identityCheckError });
      await expect(test.resolver.resolve('tenant-1')).resolves.toBeNull();
      expect(test.emailFor).not.toHaveBeenCalled();
    });

    it('falls through when the SES credentials do not resolve', async () => {
      const test = build({ ...verified, identityCheckError: repairError }, false);
      await expect(test.resolver.resolve('tenant-1')).resolves.toBeNull();
      expect(test.emailFor).not.toHaveBeenCalled();
    });

    it('sends with the transactional set when the topic is missing', async () => {
      const test = build({ ...verified, snsTopicArn: null });
      const email = await test.resolver.resolve('tenant-1');
      expect(await email?.send(message)).toEqual(ok({ messageId: 'message-1' }));
      expect(test.emailFor).toHaveBeenCalledWith(expect.objectContaining({ configurationSet: 'marketing-transactional' }));
    });

    it('keeps sending with a stored repair error and warns about it', async () => {
      const test = build({ ...verified, identityCheckError: repairError });
      const email = await test.resolver.resolve('tenant-1');
      expect(await email?.send(message)).toEqual(ok({ messageId: 'message-1' }));
      expect(test.emailFor).toHaveBeenCalledWith(expect.objectContaining({ configurationSet: 'marketing-transactional' }));
      expect(test.warn).toHaveBeenCalledTimes(1);
      expect(test.warn).toHaveBeenCalledWith(expect.stringContaining('tenant=tenant-1'));
    });
  });

  it('resolves Resend from the tenant key and shared sender identity', async () => {
    const emailFor = vi.fn(() => ({
      healthcheck: async () => ok({ healthy: true as const }),
      test: async () => ok({ code: 'email.available' as const, message: 'Resend is available.' }),
      send: async () => ok({ messageId: 'resend-message-1' }),
    }));
    const resolver = createResendTransactionalResolver(
      workspaceEmailTransport({ settings: { findByTenant: async () => ({
          tenantId: 'tenant-1',
          fromAddress: 'mail@example.test',
          fromName: 'Example',
          identity: 'example.test',
          replyTo: null, identityVerifiedAt: null,
          identityCheckedAt: null,
          identityCheckError: null,
          configurationSet: null,
          snsTopicArn: null,
          snsSubscriptionEndpoint: null,
          snsSubscriptionConfirmedAt: null,
          trackingEnabled: false,
          autoPauseOnCritical: false,
          webhookToken: 'token-token-token-token-token',
          quotaRatePerSec: 0,
          quotaDaily: 0,
          quotaSentLast24Hours: 0,
          quotaRefreshedAt: null,
          inSandbox: true,
          webhookVerifiedAt: null,
          footerLegalName: '',
          footerAddress: '',
          broadcastsEnabled: false,
          reputationAlertStatus: null,
          reputationAlertedAt: null,
        }) }, resolver: {
        resolve: async (_tenantId, key) => key === 'resend.apiKey'
          ? ok('re_tenant_123')
          : { ok: false, error: notFound('Secret is not configured') },
      } }),
      emailFor,
    );

    await expect(resolver.resolve('tenant-1')).resolves.not.toBeNull();
    expect(emailFor).toHaveBeenCalledWith({
      apiKey: 're_tenant_123',
      from: 'Example <mail@example.test>',
    });
  });

  it.each(['workspace', 'organization'] as const)('chooses the first real transport with multiple usable %s transports', async (source) => {
    const settings = tenantSesSettingsSchema.parse({ tenantId: 'tenant-1', fromName: 'Example', fromAddress: 'sender@example.test', identity: 'example.test', identityVerifiedAt: '2026-07-22T00:00:00.000Z', webhookToken: 'example-webhook-token-123456', identityCheckedAt: null, identityCheckError: null, configurationSet: null, snsTopicArn: null, snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null, trackingEnabled: false, autoPauseOnCritical: false, quotaRatePerSec: 0, quotaDaily: 0, quotaSentLast24Hours: 0, quotaRefreshedAt: null, inSandbox: true, webhookVerifiedAt: null, footerLegalName: '', footerAddress: '', broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null });
    const bundle: EmailTransportBundle = {
      source,
      settings,
      verifiedWorkspaceDomains: ['example.test'],
      secrets: {
        'ses.accessKeyId': ok('example-key'), 'ses.secretAccessKey': ok('example-secret'), 'ses.region': ok('eu-central-1'),
        'smtp.host': ok('relay.example.test'), 'smtp.port': ok('465'), 'smtp.user': ok('example'), 'smtp.password': ok('example-password'), 'smtp.secure': ok('true'), 'resend.apiKey': ok('example-resend-key'),
      },
    };
    const transport = { ...workspaceEmailTransport(), read: vi.fn(async () => bundle) };
    const email = { send: async () => ok({ messageId: 'message-1' }), healthcheck: async () => ok({ healthy: true as const }), test: async () => ok({ code: 'email.available' as const, message: 'Available' }) };
    const ses = vi.fn(() => email);
    const smtp = vi.fn(() => email);
    const resend = vi.fn(() => email);
    const repository = { findByTenant: async () => settings, findByWebhookToken: async () => settings, upsert: async () => settings, updateQuotaIfSesStateMatches: async () => false };
    const resolver = createEmailIntegrationTransportResolver({
      ses: createTenantSesTransactionalResolver(repository, transport, infrastructure, ses),
      smtp: createSmtpTransactionalResolver(transport, smtp), resend: createResendTransactionalResolver(transport, resend),
    }, transport);
    expect(await resolver.resolveFirst('tenant-1')).toEqual({ outcome: 'selected', transport: 'tenant-ses', email });
    expect(ses).toHaveBeenCalledTimes(1);
    expect(smtp).not.toHaveBeenCalled();
    expect(resend).not.toHaveBeenCalled();
    expect(transport.read).toHaveBeenCalledExactlyOnceWith('tenant-1');
  });

  it('blocks inherited SMTP and Resend when a sibling workspace claimed the sender identity', async () => {
    const settings = tenantSesSettingsSchema.parse({ tenantId: 'tenant-1', fromName: 'Example', fromAddress: 'sender@example.test', identity: 'example.test', identityVerifiedAt: '2026-07-22T00:00:00.000Z', webhookToken: 'example-webhook-token-123456', identityCheckedAt: null, identityCheckError: null, configurationSet: null, snsTopicArn: null, snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null, trackingEnabled: false, autoPauseOnCritical: false, quotaRatePerSec: 0, quotaDaily: 0, quotaSentLast24Hours: 0, quotaRefreshedAt: null, inSandbox: true, webhookVerifiedAt: null, footerLegalName: '', footerAddress: '', broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null });
    const bundle: EmailTransportBundle = {
      source: 'organization',
      settings,
      claimedSenderIdentities: ['example.test'],
      verifiedWorkspaceDomains: ['example.test'],
      secrets: {
        'ses.accessKeyId': ok('example-key'), 'ses.secretAccessKey': ok('example-secret'), 'ses.region': ok('eu-central-1'),
        'smtp.host': ok('relay.example.test'), 'smtp.port': ok('465'), 'smtp.user': ok('example'), 'smtp.password': ok('example-password'), 'smtp.secure': ok('true'),
        'resend.apiKey': ok('re_org_key'),
      },
    };
    const transport = { ...workspaceEmailTransport(), read: vi.fn(async () => bundle) };
    const email = { send: async () => ok({ messageId: 'message-1' }), healthcheck: async () => ok({ healthy: true as const }), test: async () => ok({ code: 'email.available' as const, message: 'Available' }) };
    const ses = vi.fn(() => email);
    const smtp = vi.fn(() => email);
    const resend = vi.fn(() => email);
    const repository = { findByTenant: async () => settings, findByWebhookToken: async () => settings, upsert: async () => settings, updateQuotaIfSesStateMatches: async () => false };
    const resolver = createEmailIntegrationTransportResolver({
      ses: createTenantSesTransactionalResolver(repository, transport, infrastructure, ses),
      smtp: createSmtpTransactionalResolver(transport, smtp), resend: createResendTransactionalResolver(transport, resend),
    }, transport);
    expect(await resolver.resolveFirst('tenant-1')).toEqual({ outcome: 'blocked' });
    expect(ses).not.toHaveBeenCalled();
    expect(smtp).not.toHaveBeenCalled();
    expect(resend).not.toHaveBeenCalled();
    expect(transport.read).toHaveBeenCalledExactlyOnceWith('tenant-1');
  });

  it('withholds organization SMTP and Resend when organization SES is unverified or sender domain is unowned', async () => {
    const settings = tenantSesSettingsSchema.parse({ tenantId: 'tenant-1', fromName: 'Example', fromAddress: 'sender@example.test', identity: 'example.test', identityVerifiedAt: null, webhookToken: 'example-webhook-token-123456', identityCheckedAt: null, identityCheckError: null, configurationSet: null, snsTopicArn: null, snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null, trackingEnabled: false, autoPauseOnCritical: false, quotaRatePerSec: 0, quotaDaily: 0, quotaSentLast24Hours: 0, quotaRefreshedAt: null, inSandbox: true, webhookVerifiedAt: null, footerLegalName: '', footerAddress: '', broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null });
    for (const bundle of [
      {
        source: 'organization' as const,
        settings,
        claimedSenderIdentities: ['other.example'],
        verifiedWorkspaceDomains: ['example.test'],
        secrets: {
          'ses.accessKeyId': ok('example-key'), 'ses.secretAccessKey': ok('example-secret'), 'ses.region': ok('eu-central-1'),
          'smtp.host': ok('relay.example.test'), 'smtp.port': ok('465'), 'smtp.user': ok('example'), 'smtp.password': ok('example-password'), 'smtp.secure': ok('true'),
          'resend.apiKey': ok('re_org_key'),
        },
      },
      {
        source: 'organization' as const,
        settings: { ...settings, identityVerifiedAt: '2026-07-22T00:00:00.000Z' },
        claimedSenderIdentities: [],
        verifiedWorkspaceDomains: [],
        secrets: {
          'ses.accessKeyId': ok('example-key'), 'ses.secretAccessKey': ok('example-secret'), 'ses.region': ok('eu-central-1'),
          'smtp.host': ok('relay.example.test'), 'smtp.port': ok('465'), 'smtp.user': ok('example'), 'smtp.password': ok('example-password'), 'smtp.secure': ok('true'),
          'resend.apiKey': ok('re_org_key'),
        },
      },
    ]) {
      const transport = { ...workspaceEmailTransport(), read: vi.fn(async () => bundle) };
      const email = { send: async () => ok({ messageId: 'message-1' }), healthcheck: async () => ok({ healthy: true as const }), test: async () => ok({ code: 'email.available' as const, message: 'Available' }) };
      const ses = vi.fn(() => email);
      const smtp = vi.fn(() => email);
      const resend = vi.fn(() => email);
      const repository = { findByTenant: async () => bundle.settings, findByWebhookToken: async () => bundle.settings, upsert: async () => bundle.settings, updateQuotaIfSesStateMatches: async () => false };
      const resolver = createEmailIntegrationTransportResolver({
        ses: createTenantSesTransactionalResolver(repository, transport, infrastructure, ses),
        smtp: createSmtpTransactionalResolver(transport, smtp), resend: createResendTransactionalResolver(transport, resend),
      }, transport);
      expect(await resolver.resolveFirst('tenant-1')).toEqual({ outcome: 'blocked' });
      expect(ses).not.toHaveBeenCalled();
      expect(smtp).not.toHaveBeenCalled();
      expect(resend).not.toHaveBeenCalled();
      expect(transport.read).toHaveBeenCalledExactlyOnceWith('tenant-1');
    }
  });

  it('sanitizes raw AWS account IDs and ARNs when recording transactional SES repair errors', async () => {
    const tenantSettings = tenantSesSettingsSchema.parse({
      tenantId: 'tenant-1', fromName: 'Example', fromAddress: 'mail@example.test', identity: 'example.test',
      identityVerifiedAt: '2026-07-22T00:00:00.000Z', webhookToken: 'token-token-token-token-token',
      identityCheckedAt: null, identityCheckError: null, configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1', snsSubscriptionEndpoint: null,
      snsSubscriptionConfirmedAt: null, trackingEnabled: false, autoPauseOnCritical: false, quotaRatePerSec: 10,
      quotaDaily: 1000, quotaSentLast24Hours: 0, quotaRefreshedAt: null, inSandbox: false, webhookVerifiedAt: null,
      footerLegalName: '', footerAddress: '', broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null,
    });
    let persisted: TenantSesSettings = tenantSettings;
    let capturedRecovery: ((tenantId: string) => Promise<void>) | undefined;
    const repository = {
      findByTenant: async () => persisted,
      findByWebhookToken: async () => persisted,
      upsert: async (_tenantId: string, next: TenantSesSettings) => { persisted = next; return next; },
      updateQuotaIfSesStateMatches: async () => false,
    };
    const transport = workspaceEmailTransport({
      settings: repository,
      credentials: { resolve: async () => ok({ accessKeyId: 'access-key', secretAccessKey: 'secret-key', region: 'eu-central-1' }) },
    });
    const resolver = createTenantSesTransactionalResolver(
      repository,
      transport,
      {
        readiness: {
          ensure: async () => err({
            code: 'integration_unavailable',
            message: `${TRANSACTIONAL_SES_CONFIGURATION_FAILURE}AccessDenied on arn:aws:ses:eu-central-1:123456789012:configuration-set/x`,
          }),
        },
        logger: { warn: vi.fn() },
      },
      (input) => {
        capturedRecovery = input.configurationRecovery.repair;
        return {
          healthcheck: async () => ok({ healthy: true as const }),
          test: async () => ok({ code: 'email.available' as const, message: 'Available' }),
          send: async () => ok({ messageId: 'message-1' }),
        };
      },
    );
    await resolver.resolve('tenant-1');
    await capturedRecovery?.('tenant-1');
    expect(persisted.identityCheckError).toBe(`${TRANSACTIONAL_SES_CONFIGURATION_FAILURE}Provider request failed`);
    expect(persisted.identityCheckError).not.toContain('123456789012');
    expect(persisted.identityCheckError).not.toContain('arn:aws:');
  });

  it('selects the first transport using one coherent bundle across the priority order', async () => {
    const bundle = { source: 'organization' as const, settings: null, secrets: {} };
    const read = vi.fn(async () => bundle);
    const email = { healthcheck: async () => ok({ healthy: true as const }), test: async () => ok({ code: 'email.available' as const, message: 'Available' }), send: async () => ok({ messageId: 'message-1' }) };
    const ses = { resolve: vi.fn(async () => null) };
    const smtp = { resolve: vi.fn(async () => email) };
    const resend = { resolve: vi.fn(async () => null) };
    const resolver = createEmailIntegrationTransportResolver({ ses, smtp, resend }, { ...workspaceEmailTransport(), read });
    expect(await resolver.resolveFirst('tenant-1')).toEqual({ outcome: 'selected', transport: 'smtp', email });
    expect(read).toHaveBeenCalledExactlyOnceWith('tenant-1');
    expect(ses.resolve).toHaveBeenCalledWith('tenant-1', bundle);
    expect(smtp.resolve).toHaveBeenCalledWith('tenant-1', bundle);
    expect(resend.resolve).not.toHaveBeenCalled();
  });

  it('routes each wizard transport to its matching EmailPort resolver', async () => {
    const called: string[] = [];
    const resolver = createEmailIntegrationTransportResolver({
      smtp: { resolve: async () => { called.push('smtp'); return null; } },
      ses: { resolve: async () => { called.push('ses'); return null; } },
      resend: { resolve: async () => { called.push('resend'); return null; } },
    }, workspaceEmailTransport());

    for (const transport of ['smtp', 'ses', 'resend'] as const) {
      await resolver.resolve('tenant-1', transport);
    }

    expect(called).toEqual(['smtp', 'ses', 'resend']);
  });
});
