import { withWorkspaceEmailTransport } from '#core/server/testing/email-transport-fake.js';
import { describe, expect, it, vi } from 'vitest';

import {
  capabilitiesForPrincipal,
  emailTransportSecret,
  emailTransportStatus,
  type EmailTransportBundle,
  err,
  integrationUnavailable,
  ok,
  type TenantSecret,
  type TenantSecretKey,
  type TenantSesSettings,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { SecretCrypto, SesAccountIdentity, TenantSecretRepository } from '../ports.js';
import { updateTenantSesMarketingSettings } from './marketing-management.js';
import { setTenantSecret } from './tenant-secrets.js';
import {
  deriveSesOnboardingChecklist,
  listSesIdentities,
  pollSesOnboarding,
  provisionSesInfrastructure,
  refreshSesIdentity,
  refreshTenantSesIdentityStatus,
  resubscribeSesWebhookAfterDomainRemoval,
  sendSesSimulatorTest,
  startSesIdentityVerification,
  staleSesWebhookEndpoint,
  type SesOnboardingControlPlane,
} from './marketing-ses-onboarding.js';
import {
  InMemorySnsWebhookDeliveryRepository,
  InMemoryTenantSesSettingsRepository,
} from '../testing/marketing-fakes.js';

const NOW = '2026-07-27T10:00:00.000Z';
const WEBHOOK_URL = 'https://app.together.test/api/webhooks/ses/webhook_token_123456789012345';
const LEGACY_WEBHOOK_URL = 'https://together.test/api/webhooks/ses/webhook_token_123456789012345';
const CUSTOM_DOMAIN_WEBHOOK_URL = 'https://community.example.test/api/webhooks/ses/webhook_token_123456789012345';

const ctx = {
  identity: {
    userId: 'user-1',
    email: 'owner@tenant.test',
    name: 'Owner',
    emailVerified: true,
    tenantAccess: 'staff' as const,
    tenantId: 'tenant-1',
    tenantSlug: 'tenant',
    tenantName: 'Tenant',
    staffRole: 'owner' as const,
    memberId: null,
    image: null,
    memberDisplayName: null,
    memberBannedAt: null,
    memberDmOptOutAt: null,
    memberLanguage: null,
    memberVideoAutoplay: false,
  },
};

const settings = (overrides: Partial<TenantSesSettings> = {}): TenantSesSettings => ({
  tenantId: 'tenant-1',
  fromAddress: 'news@tenant.test',
  fromName: 'Tenant',
  identity: 'tenant.test',
  replyTo: null, identityVerifiedAt: null,
  identityCheckedAt: null,
  identityCheckError: null,
  configurationSet: null,
  snsTopicArn: null,
  snsSubscriptionEndpoint: null,
  snsSubscriptionConfirmedAt: null,
  trackingEnabled: false,
  autoPauseOnCritical: false,
  webhookToken: 'webhook_token_123456789012345',
  quotaRatePerSec: 0,
  quotaDaily: 0,
  quotaSentLast24Hours: 0,
  quotaRefreshedAt: null,
  inSandbox: true,
  webhookVerifiedAt: null,
  footerLegalName: 'Tenant Ltd',
  footerAddress: 'Street 1, Warsaw',
  broadcastsEnabled: false,
  reputationAlertStatus: null,
  reputationAlertedAt: null,
  ...overrides,
});

class FakeSesOnboardingControlPlane implements SesOnboardingControlPlane {
  failEventDestinationOnce = false;
  eventDestinationAttempts = 0;
  eventDestinationTracking: boolean[] = [];
  identityVerified = false;
  identityFailure = false;
  infrastructureReady = true;
  subscriptionConfirmed = true;
  feedbackForwardingAttempts = 0;
  simulatorRecipients: string[] = [];
  accountIdentities: SesAccountIdentity[] = [];
  accessDeniedAction: string | null = null;
  subscribedEndpoints: string[] = [];
  subscriptions: Array<{ arn: string | null; endpoint: string }> = [];
  unsubscribedArns: string[] = [];
  unsubscribeAttempts: string[] = [];
  unsubscribeFailureArns = new Set<string>();
  listSubscriptionsFailure = false;
  readSubscribedEndpoints: (string | null)[] = [];

  async listIdentities() {
    return ok({ identities: this.accountIdentities, accessDeniedAction: this.accessDeniedAction });
  }

  async startDomainIdentity() {
    return ok({
      records: [
        { name: 'token-1._domainkey.tenant.test', type: 'CNAME' as const, value: 'token-1.dkim.amazonses.com' },
        { name: 'token-2._domainkey.tenant.test', type: 'CNAME' as const, value: 'token-2.dkim.amazonses.com' },
        { name: 'token-3._domainkey.tenant.test', type: 'CNAME' as const, value: 'token-3.dkim.amazonses.com' },
      ],
    });
  }

  async startEmailIdentity() {
    return ok({ records: [] });
  }

  async readIdentity() {
    if (this.identityFailure) {
      return err(integrationUnavailable('SES identity lookup failed'));
    }
    return ok({ verified: this.identityVerified, dkimVerified: this.identityVerified, records: [] });
  }

  async ensureConfigurationSet(_credentials: unknown, name: string) {
    return ok({ name });
  }

  async ensureTopic() {
    return ok({ arn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1' });
  }

  async ensureSubscription(_credentials: unknown, input: { endpoint: string }) {
    this.subscribedEndpoints.push(input.endpoint);
    return ok({
      confirmed: this.subscriptionConfirmed,
      arn: this.subscriptionConfirmed ? 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1:sub' : null,
      endpoint: input.endpoint,
    });
  }

  async listSubscriptions() {
    if (this.listSubscriptionsFailure) {
      return err(integrationUnavailable('SNS subscriptions could not be listed'));
    }
    return ok(this.subscriptions);
  }

  async unsubscribe(_credentials: unknown, subscriptionArn: string) {
    this.unsubscribeAttempts.push(subscriptionArn);
    if (this.unsubscribeFailureArns.has(subscriptionArn)) {
      return err(integrationUnavailable('SNS subscription could not be removed'));
    }
    this.unsubscribedArns.push(subscriptionArn);
    this.subscriptions = this.subscriptions.filter((subscription) => subscription.arn !== subscriptionArn);
    return ok(undefined);
  }

  async readInfrastructure(_credentials: unknown, input: { subscribedEndpoint: string | null }) {
    this.readSubscribedEndpoints.push(input.subscribedEndpoint);
    return ok({
      configurationSetReady: this.infrastructureReady,
      eventDestinationReady: true,
      subscriptionConfirmed: this.subscriptionConfirmed,
    });
  }

  async ensureEventDestination(
    _credentials: unknown,
    input: { engagementTracking: boolean },
  ) {
    this.eventDestinationAttempts += 1;
    this.eventDestinationTracking.push(input.engagementTracking);
    if (this.failEventDestinationOnce && this.eventDestinationAttempts === 1) {
      return err(integrationUnavailable('SES event destination could not be created'));
    }
    return ok({ ready: true as const });
  }

  async disableFeedbackForwarding() {
    this.feedbackForwardingAttempts += 1;
    return ok({ disabled: true as const });
  }

  async readQuota() {
    return ok({ ratePerSecond: 14, daily: 50_000, sentLast24Hours: 120, inSandbox: false });
  }

  async sendSimulator(
    _credentials: { accessKeyId: string; secretAccessKey: string; region: string },
    input: { to: string },
  ) {
    this.simulatorRecipients.push(input.to);
    return ok({ messageId: 'ses-simulator-message' });
  }
}

const deps = (
  repository: InMemoryTenantSesSettingsRepository,
  controlPlane: FakeSesOnboardingControlPlane,
  warnings: string[] = [],
) => withWorkspaceEmailTransport({
  settings: repository,
  credentials: {
    resolve: async () => ok({
      accessKeyId: 'access-key',
      secretAccessKey: 'secret-key',
      region: 'eu-central-1',
    }),
  },
  controlPlane,
  clock: { nowIso: () => NOW },
  webhookBaseUrl: async () => 'https://app.together.test/api/webhooks/ses',
  logger: { warn: (message: string) => { warnings.push(message); } },
});

const sesSecretKeys: TenantSecretKey[] = ['ses.accessKeyId', 'ses.secretAccessKey', 'ses.region'];

const sesSecretRows: TenantSecret[] = sesSecretKeys.map(
  (key) => ({
    id: `secret-${key}`,
    tenantId: 'tenant-1',
    key,
    ciphertext: `cipher:${key}`,
    iv: 'iv',
    authTag: 'tag',
    maskedPreview: '••••2345',
    updatedAt: NOW,
  }),
);

const secretRepository = (rows: TenantSecret[]): TenantSecretRepository => ({
  listByTenant: async () => rows,
  findByKey: async (_tenantId, key) => rows.find((row) => row.key === key) ?? null,
  upsert: async (_tenantId, secret) => secret,
  upsertMany: async (_tenantId, secrets) => [...secrets],
  delete: async () => false,
});

const secretCrypto: SecretCrypto = {
  encrypt: (plaintext) => ({ ciphertext: `cipher:${plaintext}`, iv: 'iv', authTag: 'tag' }),
  decrypt: (input) => ok(input.ciphertext),
};

const platformPool = {
  usage: async () => ({ sent: 0, reserved: 0 }),
  reserve: async () => true,
  settle: async () => undefined,
  recordCapExemptSend: async () => undefined,
};

const senderInput = {
  fromAddress: 'news@tenant.test',
  fromName: 'Tenant',
  identity: 'tenant.test',
  configurationSet: null,
  snsTopicArn: null,
  trackingEnabled: false,
  autoPauseOnCritical: false,
  footerLegalName: 'Tenant Ltd',
  footerAddress: 'Street 1, Warsaw',
};

describe('SES onboarding wizard', () => {
  it.each(['scheduled', 'credential-save', 'sender-save'] as const)('uses the first coherent bundle for a %s identity check', async (operation) => {
    const first: EmailTransportBundle = { source: 'workspace', settings: settings(), secrets: {
      'ses.accessKeyId': ok('first-key'), 'ses.secretAccessKey': ok('first-secret'), 'ses.region': ok('eu-central-1'),
    } };
    const second: EmailTransportBundle = { source: 'workspace', settings: settings({ identity: 'other.example.test' }), secrets: { 'ses.region': ok('eu-west-1') } };
    const read = vi.fn<(tenantId: string) => Promise<EmailTransportBundle>>(async () => first).mockResolvedValueOnce(first).mockResolvedValue(second);
    const emailTransport = { read, status: async () => emailTransportStatus(first) };
    const credentials = { resolve: vi.fn(async (tenantId: string, snapshot?: EmailTransportBundle) => {
      const selected = snapshot ?? await read(tenantId);
      const region = emailTransportSecret(selected, 'ses.region');
      return region.ok ? ok({ accessKeyId: 'first-key', secretAccessKey: 'first-secret', region: region.value }) : region;
    }) };
    const repository = new InMemoryTenantSesSettingsRepository([settings()]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    const readIdentity = vi.spyOn(controlPlane, 'readIdentity');
    const identityDeps = { ...deps(repository, controlPlane), emailTransport, credentials };
    if (operation === 'scheduled') {
      expect((await refreshSesIdentity(ctx, identityDeps)).ok).toBe(true);
    } else if (operation === 'credential-save') {
      expect((await setTenantSecret(ctx, { key: 'ses.region', value: 'eu-central-1' }, {
        tenantSecrets: secretRepository(sesSecretRows), secretCrypto, ids: { nextId: () => 'secret-one' }, clock: { nowIso: () => NOW }, sesIdentity: identityDeps,
      })).ok).toBe(true);
    } else {
      expect((await updateTenantSesMarketingSettings(ctx, senderInput, {
        ...identityDeps, tokens: { nextToken: () => 'example-webhook-token-123456' }, pool: platformPool,
        snsDeliveries: new InMemorySnsWebhookDeliveryRepository(), sesOnboarding: { credentials, controlPlane },
      })).ok).toBe(true);
    }
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenNthCalledWith(1, 'tenant-1');
    expect(read).toHaveBeenNthCalledWith(2, 'tenant-1');
    expect(credentials.resolve).toHaveBeenCalledTimes(1);
    expect(readIdentity).toHaveBeenCalledWith({ accessKeyId: 'first-key', secretAccessKey: 'first-secret', region: 'eu-central-1' }, operation === 'sender-save' ? senderInput.identity : first.settings?.identity);
    expect((await repository.findByTenant('tenant-1'))?.identityVerifiedAt).toBeNull();
  });

  it('starts domain verification idempotently and returns copy-paste DKIM records', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings()]);
    const controlPlane = new FakeSesOnboardingControlPlane();

    const first = await startSesIdentityVerification(ctx, { kind: 'domain' }, withWorkspaceEmailTransport(deps(repository, controlPlane)));
    const second = await startSesIdentityVerification(ctx, { kind: 'domain' }, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(first).toEqual(second);
    expect(first).toMatchObject({ ok: true, value: { identity: 'tenant.test', kind: 'domain' } });
    expect(first.ok && first.value.records[0]).toEqual({
      name: 'token-1._domainkey.tenant.test',
      type: 'CNAME',
      value: 'token-1.dkim.amazonses.com',
    });
  });

  it('persists completed infrastructure steps so a partial failure resumes safely', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings()]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.failEventDestinationOnce = true;

    const first = await provisionSesInfrastructure(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(first).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
    });

    const resumed = await provisionSesInfrastructure(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(resumed).toMatchObject({
      ok: true,
      value: {
        configurationSet: 'together-tenant-1',
        topicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
        subscriptionConfirmed: true,
        feedbackForwardingDisabled: true,
      },
    });
    expect(controlPlane.eventDestinationAttempts).toBe(3);
    expect(controlPlane.eventDestinationTracking).toEqual([true, true, false]);
  });

  it('keeps SES feedback forwarding enabled while SNS confirmation is pending', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings()]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.subscriptionConfirmed = false;

    const result = await provisionSesInfrastructure(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(result).toMatchObject({
      ok: true,
      value: {
        subscriptionConfirmed: false,
        feedbackForwardingDisabled: false,
      },
    });
    expect(controlPlane.feedbackForwardingAttempts).toBe(0);
  });

  it('removes stale identity readiness and reports a verification regression', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null, identityVerifiedAt: NOW,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      quotaRefreshedAt: NOW,
      inSandbox: false,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();

    const result = await pollSesOnboarding(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(result).toMatchObject({
      ok: true,
      value: {
        identityVerified: false,
        identityRegressed: true,
      },
    });
    expect((await repository.findByTenant('tenant-1'))?.identityVerifiedAt).toBeNull();
  });

  it('refreshes identity state and clears verification after a regression', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null, identityVerifiedAt: '2026-07-20T10:00:00.000Z',
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();

    const result = await refreshSesIdentity(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(result).toMatchObject({
      ok: true,
      value: {
        replyTo: null, identityVerifiedAt: null,
        identityCheckedAt: NOW,
        identityCheckError: null,
      },
    });
  });

  it('authorizes scheduled identity refreshes through scheduler capabilities', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings()]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    const identity = {
      ...ctx.identity,
      userId: 'marketing-worker',
      email: 'worker@together.invalid',
      name: 'Marketing worker',
      staffRole: null,
      memberId: null,
      memberDisplayName: null,
      memberBannedAt: null,
      memberDmOptOutAt: null,
      memberLanguage: null,
      memberVideoAutoplay: false,
    };

    const forbidden = await refreshSesIdentity({ identity }, withWorkspaceEmailTransport(deps(repository, controlPlane)));
    const authorized = await refreshSesIdentity({
      identity,
      capabilities: capabilitiesForPrincipal('operator-secret'),
    }, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(forbidden).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(authorized).toMatchObject({
      ok: true,
      value: {
        identityCheckedAt: NOW,
        identityCheckError: null,
      },
    });
  });

  it('records a refresh error without clearing the last verified state', async () => {
    const verifiedAt = '2026-07-20T10:00:00.000Z';
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null, identityVerifiedAt: verifiedAt,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityFailure = true;

    const result = await refreshSesIdentity(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(result).toMatchObject({
      ok: true,
      value: {
        replyTo: null, identityVerifiedAt: verifiedAt,
        identityCheckedAt: NOW,
        identityCheckError: 'SES identity lookup failed',
      },
    });
  });

  it.each(['poll', 'refresh'] as const)('repairs transactional infrastructure before the %s readiness check', async (operation) => {
    const topicArn = 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1';
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      identityVerifiedAt: NOW, configurationSet: 'marketing', snsTopicArn: topicArn,
      snsSubscriptionEndpoint: WEBHOOK_URL,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    const configuration = vi.spyOn(controlPlane, 'ensureConfigurationSet');
    const destination = vi.spyOn(controlPlane, 'ensureEventDestination');
    const readiness = vi.spyOn(controlPlane, 'readInfrastructure');
    const dependencies = deps(repository, controlPlane);
    const run = operation === 'poll' ? pollSesOnboarding : refreshSesIdentity;

    expect((await run(ctx, dependencies)).ok).toBe(true);
    const credentials = { accessKeyId: 'access-key', secretAccessKey: 'secret-key', region: 'eu-central-1' };
    expect(configuration).toHaveBeenCalledExactlyOnceWith(credentials, 'marketing-transactional');
    expect(destination).toHaveBeenCalledExactlyOnceWith(credentials, {
      configurationSet: 'marketing-transactional', topicArn, engagementTracking: false,
    });
    expect(destination.mock.invocationCallOrder[0]).toBeLessThan(readiness.mock.invocationCallOrder[0] ?? 0);
  });

  it.each(['poll', 'refresh'] as const)('reports transactional repair failure during %s without losing the saved set', async (operation) => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      identityVerifiedAt: NOW, configurationSet: 'marketing',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: WEBHOOK_URL,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.failEventDestinationOnce = true;
    const readiness = vi.spyOn(controlPlane, 'readInfrastructure');
    const warnings: string[] = [];
    const dependencies = deps(repository, controlPlane, warnings);
    const result = await (operation === 'poll' ? pollSesOnboarding : refreshSesIdentity)(ctx, dependencies);

    expect(result).toMatchObject(operation === 'poll'
      ? { ok: false, error: { code: 'integration_unavailable' } }
      : { ok: true, value: { identityCheckError: 'Transactional SES configuration requires repair: SES event destination could not be created' } });
    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      configurationSet: 'marketing',
      identityCheckError: 'Transactional SES configuration requires repair: SES event destination could not be created',
    });
    expect(readiness).not.toHaveBeenCalled();
    expect(warnings).toEqual([expect.stringContaining('tenant=tenant-1')]);
    const blocked = await repository.findByTenant('tenant-1');
    if (blocked === null) throw new Error('Missing settings');
    const refreshed = await refreshTenantSesIdentityStatus('tenant-1', blocked, dependencies);
    expect(refreshed.identityCheckError).toBe(blocked.identityCheckError);
    expect(readiness).not.toHaveBeenCalled();
    expect((await (operation === 'poll' ? pollSesOnboarding : refreshSesIdentity)(ctx, dependencies)).ok).toBe(true);
    expect(await repository.findByTenant('tenant-1')).toMatchObject({ identityCheckError: null });
  });

  it('removes a configuration set that SES no longer reports', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null, identityVerifiedAt: NOW,
      configurationSet: 'missing-configuration-set',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      webhookVerifiedAt: NOW,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;
    controlPlane.infrastructureReady = false;

    const result = await refreshSesIdentity(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(result).toMatchObject({
      ok: true,
      value: {
        configurationSet: null,
        webhookVerifiedAt: null,
        broadcastsEnabled: false,
      },
    });
  });

  it('derives every M19 item from provider and webhook state', () => {
    expect(deriveSesOnboardingChecklist({
      credentialsConfigured: true,
      identityVerified: true,
      configurationSetReady: true,
      subscriptionConfirmed: true,
      webhookVerifiedAt: NOW,
      footerConfigured: true,
      quotaRefreshed: true,
      inSandbox: false,
    })).toEqual({
      credentials: true,
      identity: true,
      configurationSet: true,
      snsSubscription: true,
      webhook: true,
      footer: true,
      productionAccess: true,
    });
    expect(deriveSesOnboardingChecklist({
      credentialsConfigured: true,
      identityVerified: true,
      configurationSetReady: true,
      subscriptionConfirmed: false,
      webhookVerifiedAt: null,
      footerConfigured: true,
      quotaRefreshed: true,
      inSandbox: true,
    })).toMatchObject({
      snsSubscription: false,
      webhook: false,
      productionAccess: false,
    });
  });

  it('stamps the subscription confirmation and the subscribed endpoint when SNS confirms it', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings()]);
    const controlPlane = new FakeSesOnboardingControlPlane();

    const result = await provisionSesInfrastructure(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(result).toMatchObject({ ok: true, value: { subscriptionEndpoint: WEBHOOK_URL } });
    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      snsSubscriptionEndpoint: WEBHOOK_URL,
      snsSubscriptionConfirmedAt: NOW,
    });
    expect(controlPlane.subscribedEndpoints).toEqual([WEBHOOK_URL]);
  });

  it('classifies custom-domain endpoints as stale but normalizes platform host case and slashes', () => {
    expect(staleSesWebhookEndpoint(settings({
      snsSubscriptionEndpoint: `${CUSTOM_DOMAIN_WEBHOOK_URL}/`,
    }), WEBHOOK_URL)).toBe(`${CUSTOM_DOMAIN_WEBHOOK_URL}/`);
    expect(staleSesWebhookEndpoint(settings({
      snsSubscriptionEndpoint: 'HTTPS://APP.TOGETHER.TEST/api/webhooks/ses/webhook_token_123456789012345/',
    }), WEBHOOK_URL)).toBeNull();
  });

  it('leaves the subscription unconfirmed while SNS still reports it as pending', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings()]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.subscriptionConfirmed = false;

    await provisionSesInfrastructure(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      snsSubscriptionEndpoint: WEBHOOK_URL,
      snsSubscriptionConfirmedAt: null,
    });
  });

  it('keeps the verified subscription active while a replacement is pending', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null, identityVerifiedAt: NOW,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: LEGACY_WEBHOOK_URL,
      snsSubscriptionConfirmedAt: '2026-07-20T10:00:00.000Z',
      webhookVerifiedAt: '2026-07-20T10:00:00.000Z',
      broadcastsEnabled: true,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.subscriptionConfirmed = false;

    const result = await provisionSesInfrastructure(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(result).toMatchObject({ ok: true, value: { subscriptionEndpoint: WEBHOOK_URL } });
    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      snsSubscriptionEndpoint: LEGACY_WEBHOOK_URL,
      snsSubscriptionConfirmedAt: '2026-07-20T10:00:00.000Z',
      webhookVerifiedAt: '2026-07-20T10:00:00.000Z',
      broadcastsEnabled: true,
    });
    expect(controlPlane.subscribedEndpoints).toEqual([WEBHOOK_URL, WEBHOOK_URL]);
    expect(controlPlane.unsubscribedArns).toEqual([]);
  });

  it('resubscribes a webhook carried by a detached domain on the new canonical origin', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: LEGACY_WEBHOOK_URL,
      snsSubscriptionConfirmedAt: NOW,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.subscriptions = [
      { arn: 'arn:new', endpoint: WEBHOOK_URL },
      { arn: 'arn:old', endpoint: LEGACY_WEBHOOK_URL },
      { arn: 'arn:foreign', endpoint: 'https://other.test/api/webhooks/ses/another_webhook_token' },
    ];

    const result = await resubscribeSesWebhookAfterDomainRemoval(
      'tenant-1',
      'together.test',
      withWorkspaceEmailTransport(deps(repository, controlPlane)),
    );

    expect(result).toEqual({ ok: true, value: { endpoint: WEBHOOK_URL } });
    expect(controlPlane.subscribedEndpoints).toEqual([WEBHOOK_URL]);
    expect(controlPlane.unsubscribedArns).toEqual(['arn:old']);
    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      snsSubscriptionEndpoint: WEBHOOK_URL,
      snsSubscriptionConfirmedAt: NOW,
    });
  });

  it('does not touch a subscription carried by another domain', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: LEGACY_WEBHOOK_URL,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();

    expect(await resubscribeSesWebhookAfterDomainRemoval(
      'tenant-1',
      'courses.example.org',
      withWorkspaceEmailTransport(deps(repository, controlPlane)),
    )).toEqual({ ok: true, value: null });
    expect(controlPlane.subscribedEndpoints).toEqual([]);
    expect(controlPlane.unsubscribedArns).toEqual([]);
  });

  it('finishes a pending domain-removal migration during the scheduler refresh', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      identityVerifiedAt: NOW,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: LEGACY_WEBHOOK_URL,
      snsSubscriptionConfirmedAt: NOW,
      webhookVerifiedAt: NOW,
      quotaRefreshedAt: NOW,
      inSandbox: false,
      broadcastsEnabled: true,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;
    controlPlane.subscriptionConfirmed = false;
    const warnings: string[] = [];

    await resubscribeSesWebhookAfterDomainRemoval(
      'tenant-1',
      'together.test',
      withWorkspaceEmailTransport(deps(repository, controlPlane, warnings)),
    );
    controlPlane.subscriptionConfirmed = true;
    controlPlane.subscriptions = [
      { arn: 'arn:new', endpoint: WEBHOOK_URL },
      { arn: 'arn:old', endpoint: LEGACY_WEBHOOK_URL },
    ];

    const result = await refreshSesIdentity(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane, warnings)));

    expect(result).toMatchObject({
      ok: true,
      value: {
        snsSubscriptionEndpoint: WEBHOOK_URL,
        snsSubscriptionConfirmedAt: NOW,
        webhookVerifiedAt: NOW,
        broadcastsEnabled: true,
      },
    });
    expect(controlPlane.unsubscribedArns).toEqual(['arn:old']);
    expect(warnings).toContain('[marketing-ses] subscription migration pending tenant=tenant-1');
  });

  it('removes only superseded webhook subscriptions after the replacement is confirmed', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null,
      identityVerifiedAt: NOW,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: LEGACY_WEBHOOK_URL,
      snsSubscriptionConfirmedAt: '2026-07-20T10:00:00.000Z',
      webhookVerifiedAt: NOW,
      broadcastsEnabled: true,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;
    controlPlane.subscriptions = [
      { arn: 'arn:new', endpoint: WEBHOOK_URL },
      { arn: 'arn:old', endpoint: `${LEGACY_WEBHOOK_URL}/` },
      { arn: 'arn:foreign', endpoint: 'https://other.test/api/webhooks/ses/another_webhook_token' },
      { arn: 'arn:same-host-other-path', endpoint: `https://${new URL(WEBHOOK_URL).host}/api/webhooks/ses/another_webhook_token` },
    ];

    await pollSesOnboarding(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));
    await pollSesOnboarding(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      snsSubscriptionEndpoint: WEBHOOK_URL,
      snsSubscriptionConfirmedAt: NOW,
      webhookVerifiedAt: NOW,
    });
    expect(controlPlane.unsubscribedArns).toEqual(['arn:old']);
    expect(controlPlane.subscriptions).toEqual([
      { arn: 'arn:new', endpoint: WEBHOOK_URL },
      { arn: 'arn:foreign', endpoint: 'https://other.test/api/webhooks/ses/another_webhook_token' },
      { arn: 'arn:same-host-other-path', endpoint: `https://${new URL(WEBHOOK_URL).host}/api/webhooks/ses/another_webhook_token` },
    ]);
  });

  it('moves a confirmed custom-domain subscription to the platform host during the status poll', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null,
      identityVerifiedAt: NOW,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: CUSTOM_DOMAIN_WEBHOOK_URL,
      snsSubscriptionConfirmedAt: '2026-07-20T10:00:00.000Z',
      webhookVerifiedAt: NOW,
      broadcastsEnabled: true,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;
    controlPlane.subscriptions = [
      { arn: 'arn:platform', endpoint: WEBHOOK_URL },
      { arn: 'arn:custom-domain', endpoint: `${CUSTOM_DOMAIN_WEBHOOK_URL}/` },
      { arn: 'arn:foreign-token', endpoint: 'https://community.example.test/api/webhooks/ses/another_webhook_token' },
    ];

    const result = await pollSesOnboarding(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(result).toMatchObject({ ok: true, value: { checklist: { snsSubscription: true } } });
    expect(controlPlane.subscribedEndpoints).toEqual([WEBHOOK_URL]);
    expect(controlPlane.unsubscribedArns).toEqual(['arn:custom-domain']);
    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      snsSubscriptionEndpoint: WEBHOOK_URL,
      snsSubscriptionConfirmedAt: NOW,
    });
    expect(controlPlane.subscriptions).toEqual([
      { arn: 'arn:platform', endpoint: WEBHOOK_URL },
      { arn: 'arn:foreign-token', endpoint: 'https://community.example.test/api/webhooks/ses/another_webhook_token' },
    ]);
  });

  it('keeps poll readiness while the replacement subscription is pending', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null, identityVerifiedAt: NOW,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: LEGACY_WEBHOOK_URL,
      snsSubscriptionConfirmedAt: '2026-07-20T10:00:00.000Z',
      webhookVerifiedAt: '2026-07-20T10:00:00.000Z',
      broadcastsEnabled: true,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;
    controlPlane.subscriptionConfirmed = false;
    const warnings: string[] = [];

    const result = await pollSesOnboarding(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane, warnings)));

    expect(result).toMatchObject({ ok: true, value: { checklist: { snsSubscription: true, webhook: true } } });
    expect(controlPlane.subscribedEndpoints).toEqual([WEBHOOK_URL]);
    expect(controlPlane.unsubscribedArns).toEqual([]);
    expect(controlPlane.readSubscribedEndpoints).toEqual([LEGACY_WEBHOOK_URL]);
    expect(warnings).toEqual([
      '[marketing-ses] subscription migration pending tenant=tenant-1',
    ]);
    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      snsSubscriptionEndpoint: LEGACY_WEBHOOK_URL,
      snsSubscriptionConfirmedAt: '2026-07-20T10:00:00.000Z',
      webhookVerifiedAt: '2026-07-20T10:00:00.000Z',
      broadcastsEnabled: true,
    });
  });

  it('logs subscription cleanup failures without failing the poll or skipping later subscriptions', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null,
      identityVerifiedAt: NOW,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: WEBHOOK_URL,
      snsSubscriptionConfirmedAt: NOW,
      webhookVerifiedAt: NOW,
      broadcastsEnabled: true,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;
    controlPlane.subscriptions = [
      { arn: 'arn:old-one', endpoint: LEGACY_WEBHOOK_URL },
      { arn: 'arn:old-two', endpoint: 'https://legacy.example.test/api/webhooks/ses/webhook_token_123456789012345' },
    ];
    controlPlane.unsubscribeFailureArns.add('arn:old-one');
    const warnings: string[] = [];

    const result = await pollSesOnboarding(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane, warnings)));

    expect(result.ok).toBe(true);
    expect(controlPlane.unsubscribeAttempts).toEqual(['arn:old-one', 'arn:old-two']);
    expect(controlPlane.unsubscribedArns).toEqual(['arn:old-two']);
    expect(warnings).toEqual([
      '[marketing-ses] subscription cleanup failed tenant=tenant-1 step=unsubscribe error=integration_unavailable',
    ]);
  });

  it('logs a subscription listing failure without failing the poll', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null,
      identityVerifiedAt: NOW,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: WEBHOOK_URL,
      snsSubscriptionConfirmedAt: NOW,
      webhookVerifiedAt: NOW,
      broadcastsEnabled: true,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;
    controlPlane.listSubscriptionsFailure = true;
    const warnings: string[] = [];

    const result = await pollSesOnboarding(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane, warnings)));

    expect(result.ok).toBe(true);
    expect(warnings).toEqual([
      '[marketing-ses] subscription cleanup failed tenant=tenant-1 step=list error=integration_unavailable',
    ]);
  });

  it('leaves a subscription that only differs by trailing slash alone', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null, identityVerifiedAt: NOW,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: `${WEBHOOK_URL}/`,
      snsSubscriptionConfirmedAt: '2026-07-20T10:00:00.000Z',
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;

    await pollSesOnboarding(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(controlPlane.subscribedEndpoints).toEqual([]);
    expect(controlPlane.unsubscribedArns).toEqual([]);
  });

  it('clears the persisted confirmation when a poll no longer observes a confirmed subscription', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null, identityVerifiedAt: NOW,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: WEBHOOK_URL,
      snsSubscriptionConfirmedAt: '2026-07-20T10:00:00.000Z',
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;
    controlPlane.subscriptionConfirmed = false;

    const result = await pollSesOnboarding(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(result).toMatchObject({ ok: true, value: { checklist: { snsSubscription: false } } });
    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      snsSubscriptionConfirmedAt: null,
    });
    expect(controlPlane.readSubscribedEndpoints).toEqual([WEBHOOK_URL]);
  });

  it('keeps the confirmation when the poll cannot observe the subscription', async () => {
    const confirmedAt = '2026-07-20T10:00:00.000Z';
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null, identityVerifiedAt: NOW,
      configurationSet: null,
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: WEBHOOK_URL,
      snsSubscriptionConfirmedAt: confirmedAt,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;

    const result = await pollSesOnboarding(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(result).toMatchObject({ ok: true, value: { checklist: { snsSubscription: true } } });
    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      snsSubscriptionConfirmedAt: confirmedAt,
    });
    expect(controlPlane.readSubscribedEndpoints).toEqual([]);
  });

  it('keeps the poll and the stored readiness in sync and records the identity check time', async () => {
    const confirmedAt = '2026-07-20T10:00:00.000Z';
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null, identityVerifiedAt: NOW,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: WEBHOOK_URL,
      snsSubscriptionConfirmedAt: confirmedAt,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;

    const result = await pollSesOnboarding(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(result).toMatchObject({ ok: true, value: { checklist: { snsSubscription: true } } });
    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      snsSubscriptionConfirmedAt: confirmedAt,
      identityCheckedAt: NOW,
      identityCheckError: null,
    });
    expect(controlPlane.subscribedEndpoints).toEqual([]);
  });

  it('does not create a replacement when the confirmed platform-host endpoint only differs by case and slash', async () => {
    const confirmedAt = '2026-07-20T10:00:00.000Z';
    const endpoint = 'HTTPS://APP.TOGETHER.TEST/api/webhooks/ses/webhook_token_123456789012345/';
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null,
      identityVerifiedAt: NOW,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: endpoint,
      snsSubscriptionConfirmedAt: confirmedAt,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;

    const result = await pollSesOnboarding(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(result).toMatchObject({ ok: true, value: { checklist: { snsSubscription: true } } });
    expect(controlPlane.subscribedEndpoints).toEqual([]);
    expect(controlPlane.readSubscribedEndpoints).toEqual([endpoint]);
    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      snsSubscriptionEndpoint: endpoint,
      snsSubscriptionConfirmedAt: confirmedAt,
    });
  });

  it('sends the simulator bounce and leaves webhook readiness to the SNS round-trip', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      replyTo: null, identityVerifiedAt: NOW,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();

    const result = await sendSesSimulatorTest(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)));

    expect(result).toEqual(ok({
      messageId: 'ses-simulator-message',
      webhookVerifiedAt: null,
      waitingForWebhook: true,
    }));
    expect(controlPlane.simulatorRecipients).toEqual(['bounce@simulator.amazonses.com']);
    expect(WEBHOOK_URL).toContain('webhook_token_123456789012345');
  });

  it('offers the identities that already exist in the tenant AWS account', async () => {
    const repository = new InMemoryTenantSesSettingsRepository();
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.accountIdentities = [
      { identity: 'tenant.test', kind: 'domain', verified: true, dkimVerified: true },
      { identity: 'owner@tenant.test', kind: 'email', verified: false, dkimVerified: false },
    ];

    expect(await listSesIdentities(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)))).toEqual(ok({
      identities: controlPlane.accountIdentities,
      accessDeniedAction: null,
    }));
  });

  it('filters organization SES account identities to those overlapping the workspace sender identity', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({ identity: 'tenant.test' })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.accountIdentities = [
      { identity: 'tenant.test', kind: 'domain', verified: true, dkimVerified: true },
      { identity: 'mail.tenant.test', kind: 'domain', verified: true, dkimVerified: true },
      { identity: 'news@tenant.test', kind: 'email', verified: false, dkimVerified: false },
      { identity: 'other.example.test', kind: 'domain', verified: true, dkimVerified: true },
    ];
    const base = deps(repository, controlPlane);
    const bundle: EmailTransportBundle = {
      source: 'organization',
      settings: await repository.findByTenant('tenant-1'),
      secrets: {
        'ses.accessKeyId': ok('AKIAORG'),
        'ses.secretAccessKey': ok('org-secret'),
        'ses.region': ok('eu-central-1'),
      },
      claimedSenderIdentities: [],
      verifiedWorkspaceDomains: ['tenant.test'],
    };
    const result = await listSesIdentities(ctx, {
      ...base,
      emailTransport: { read: async () => bundle, status: async () => emailTransportStatus(bundle) },
    });
    expect(result).toEqual(ok({
      identities: [
        { identity: 'tenant.test', kind: 'domain', verified: true, dkimVerified: true },
        { identity: 'mail.tenant.test', kind: 'domain', verified: true, dkimVerified: true },
        { identity: 'news@tenant.test', kind: 'email', verified: false, dkimVerified: false },
      ],
      accessDeniedAction: null,
    }));
  });

  it('passes the missing list permission through as a hint instead of an error', async () => {
    const repository = new InMemoryTenantSesSettingsRepository();
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.accessDeniedAction = 'ses:ListIdentities';

    expect(await listSesIdentities(ctx, withWorkspaceEmailTransport(deps(repository, controlPlane)))).toEqual(ok({
      identities: [],
      accessDeniedAction: 'ses:ListIdentities',
    }));
  });

  it('refuses to list identities before the AWS credentials are configured', async () => {
    const repository = new InMemoryTenantSesSettingsRepository();
    const controlPlane = new FakeSesOnboardingControlPlane();

    const result = await listSesIdentities(ctx, withWorkspaceEmailTransport({
      ...deps(repository, controlPlane),
      credentials: { resolve: async () => err(integrationUnavailable('SES credentials are missing')) },
    }));

    expect(result).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
  });

  it('reads the identity status from AWS as soon as the sender is saved', async () => {
    const repository = new InMemoryTenantSesSettingsRepository();
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;

    const saved = await updateTenantSesMarketingSettings(ctx, senderInput, withWorkspaceEmailTransport({
      settings: repository,
      secrets: secretRepository(sesSecretRows),
      tokens: { nextToken: () => 'webhook_token_123456789012345' },
      clock: { nowIso: () => NOW },
      webhookBaseUrl: async () => 'https://app.together.test/api/webhooks/ses',
      pool: platformPool,
      snsDeliveries: new InMemorySnsWebhookDeliveryRepository(),
      sesOnboarding: { credentials: deps(repository, controlPlane).credentials, controlPlane },
    }));

    expect(saved).toMatchObject({
      ok: true,
      value: { settings: { identityCheckedAt: NOW, replyTo: null, identityVerifiedAt: NOW, identityCheckError: null } },
    });
  });

  it('preserves a transactional safety failure when the sender identity changes', async () => {
    const identityCheckError = 'Transactional SES configuration requires repair: Unsafe engagement destination';
    const repository = new InMemoryTenantSesSettingsRepository([settings({ identity: 'old.example.test', identityCheckError })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;
    const configuration = vi.spyOn(controlPlane, 'ensureConfigurationSet');
    const destination = vi.spyOn(controlPlane, 'ensureEventDestination');
    const saved = await updateTenantSesMarketingSettings(ctx, senderInput, withWorkspaceEmailTransport({
      settings: repository,
      secrets: secretRepository(sesSecretRows),
      tokens: { nextToken: () => 'webhook_token_123456789012345' },
      clock: { nowIso: () => NOW },
      webhookBaseUrl: async () => 'https://app.together.test/api/webhooks/ses',
      pool: platformPool,
      snsDeliveries: new InMemorySnsWebhookDeliveryRepository(),
      sesOnboarding: { credentials: deps(repository, controlPlane).credentials, controlPlane },
    }));
    expect(saved).toMatchObject({ ok: true, value: { settings: { identity: senderInput.identity, identityVerifiedAt: NOW, identityCheckError } } });
    expect(configuration).not.toHaveBeenCalled();
    expect(destination).not.toHaveBeenCalled();
  });

  it('still saves the sender when the AWS identity read fails', async () => {
    const repository = new InMemoryTenantSesSettingsRepository();
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityFailure = true;

    const saved = await updateTenantSesMarketingSettings(ctx, senderInput, withWorkspaceEmailTransport({
      settings: repository,
      secrets: secretRepository(sesSecretRows),
      tokens: { nextToken: () => 'webhook_token_123456789012345' },
      clock: { nowIso: () => NOW },
      webhookBaseUrl: async () => 'https://app.together.test/api/webhooks/ses',
      pool: platformPool,
      snsDeliveries: new InMemorySnsWebhookDeliveryRepository(),
      sesOnboarding: { credentials: deps(repository, controlPlane).credentials, controlPlane },
    }));

    expect(saved).toMatchObject({
      ok: true,
      value: {
        settings: {
          identity: 'tenant.test',
          identityCheckedAt: NOW,
          replyTo: null, identityVerifiedAt: null,
          identityCheckError: 'SES identity lookup failed',
        },
      },
    });
  });

  it('skips the immediate check while the AWS credentials are still missing', async () => {
    const repository = new InMemoryTenantSesSettingsRepository();
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;

    const saved = await updateTenantSesMarketingSettings(ctx, senderInput, withWorkspaceEmailTransport({
      settings: repository,
      secrets: secretRepository([]),
      tokens: { nextToken: () => 'webhook_token_123456789012345' },
      clock: { nowIso: () => NOW },
      webhookBaseUrl: async () => 'https://app.together.test/api/webhooks/ses',
      pool: platformPool,
      snsDeliveries: new InMemorySnsWebhookDeliveryRepository(),
      sesOnboarding: { credentials: deps(repository, controlPlane).credentials, controlPlane },
    }));

    expect(saved).toMatchObject({
      ok: true,
      value: { settings: { identityCheckedAt: null, replyTo: null, identityVerifiedAt: null } },
    });
  });

  it('does not refresh SES after saving a dormant workspace credential under an organization source', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings()]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    const readIdentity = vi.spyOn(controlPlane, 'readIdentity');
    const tenantSecrets = secretRepository(sesSecretRows);
    const identity = withWorkspaceEmailTransport({ ...deps(repository, controlPlane), tenantSecrets });
    const localRead = identity.emailTransport.read;
    const saved = await setTenantSecret(ctx, { key: 'ses.region', value: 'eu-central-1' }, {
      tenantSecrets, secretCrypto, ids: { nextId: () => 'secret-dormant' }, clock: { nowIso: () => NOW },
      sesIdentity: { ...identity, emailTransport: { ...identity.emailTransport, read: async (tenantId) => ({ ...await localRead(tenantId), source: 'organization' }) } },
    });
    expect(saved.ok).toBe(true);
    expect(readIdentity).not.toHaveBeenCalled();
    expect(await repository.findByTenant('tenant-1')).toMatchObject({ identityCheckedAt: null });
  });

  it('reads the identity status as soon as an AWS credential is saved', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings()]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;

    const stored = await setTenantSecret(ctx, { key: 'ses.region', value: 'eu-central-1' }, {
      tenantSecrets: secretRepository(sesSecretRows),
      secretCrypto,
      ids: { nextId: () => 'secret-1' },
      clock: { nowIso: () => NOW },
      sesIdentity: withWorkspaceEmailTransport({
        settings: repository,
        tenantSecrets: secretRepository(sesSecretRows),
        credentials: deps(repository, controlPlane).credentials,
        controlPlane,
        webhookBaseUrl: async () => 'https://app.together.test/api/webhooks/ses',
      }),
    });

    expect(stored.ok).toBe(true);
    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      identityCheckedAt: NOW,
      replyTo: null, identityVerifiedAt: NOW,
      identityCheckError: null,
    });
  });

  it('leaves non-SES secrets alone and stores the check error when AWS is unreachable', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings()]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityFailure = true;
    const secretDeps = {
      tenantSecrets: secretRepository(sesSecretRows),
      secretCrypto,
      ids: { nextId: () => 'secret-1' },
      clock: { nowIso: () => NOW },
      sesIdentity: withWorkspaceEmailTransport({
        settings: repository,
        tenantSecrets: secretRepository(sesSecretRows),
        credentials: deps(repository, controlPlane).credentials,
        controlPlane,
        webhookBaseUrl: async () => 'https://app.together.test/api/webhooks/ses',
      }),
    };

    await setTenantSecret(ctx, { key: 'resend.apiKey', value: 're_abcdefghijkl' }, secretDeps);
    expect(await repository.findByTenant('tenant-1')).toMatchObject({ identityCheckedAt: null });

    const stored = await setTenantSecret(ctx, { key: 'ses.accessKeyId', value: 'AKIAEXAMPLE12345' }, secretDeps);

    expect(stored.ok).toBe(true);
    expect(await repository.findByTenant('tenant-1')).toMatchObject({
      identityCheckedAt: NOW,
      identityCheckError: 'SES identity lookup failed',
    });
  });

  it('refuses to write stale verification during pollSesOnboarding when credentials or source change mid-call', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({ identityVerifiedAt: null })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;
    let fingerprint = 'fp-before';
    let source: 'organization' | 'workspace' = 'organization';
    const currentBundle = async () => ({
      source,
      settings: await repository.findByTenant('tenant-1'),
      secrets: {
        'ses.accessKeyId': ok('AKIAORG'),
        'ses.secretAccessKey': ok('org-secret'),
        'ses.region': ok('eu-central-1'),
      },
      claimedSenderIdentities: [],
      verifiedWorkspaceDomains: ['tenant.test'],
      sesStateFingerprint: fingerprint,
    });
    vi.spyOn(controlPlane, 'readIdentity').mockImplementation(async () => {
      fingerprint = 'fp-rotated';
      source = 'workspace';
      return ok({ verified: true, dkimVerified: true, records: [] });
    });
    const orgAccess = {
      workspaceEmailSources: {
        read: async () => ({
          organization: { id: 'org-1', slug: 'holding', name: 'Holding', suspended: false },
          source,
          settings: await repository.findByTenant('tenant-1'),
          organizationSecrets: {},
          claimedSenderIdentities: [],
          verifiedWorkspaceDomains: ['tenant.test'],
        }),
      },
      organizationMembers: {
        find: async () => ({ id: 'm-1', organizationId: 'org-1', userId: ctx.identity.userId, role: 'owner' as const, createdAt: NOW, createdByUserId: 'op' }),
      },
    };
    const result = await pollSesOnboarding(ctx, {
      ...deps(repository, controlPlane),
      organizationSenderAccess: orgAccess,
      emailTransport: {
        read: currentBundle,
        status: async () => emailTransportStatus(await currentBundle()),
      },
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'configuration_changed' } } });
    expect((await repository.findByTenant('tenant-1'))?.identityVerifiedAt).toBeNull();
  });

  it('refuses stale writes during provisionSesInfrastructure and webhook migration when SES state shifts mid-call', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      snsSubscriptionEndpoint: LEGACY_WEBHOOK_URL,
      snsSubscriptionConfirmedAt: NOW,
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    let fingerprint = 'fp-before';
    const currentBundle = async (): Promise<EmailTransportBundle> => ({
      source: 'organization',
      settings: await repository.findByTenant('tenant-1'),
      secrets: {
        'ses.accessKeyId': ok('AKIAORG'),
        'ses.secretAccessKey': ok('org-secret'),
        'ses.region': ok('eu-central-1'),
      },
      claimedSenderIdentities: [],
      verifiedWorkspaceDomains: ['tenant.test'],
      sesStateFingerprint: fingerprint,
    });
    vi.spyOn(controlPlane, 'ensureConfigurationSet').mockImplementation(async (_credentials, name) => {
      fingerprint = 'fp-rotated';
      return ok({ name });
    });
    const orgAccess = {
      workspaceEmailSources: {
        read: async () => ({
          organization: { id: 'org-1', slug: 'holding', name: 'Holding', suspended: false },
          source: 'organization' as const,
          settings: await repository.findByTenant('tenant-1'),
          organizationSecrets: {},
          claimedSenderIdentities: [],
          verifiedWorkspaceDomains: ['tenant.test'],
        }),
      },
      organizationMembers: {
        find: async () => ({ id: 'm-1', organizationId: 'org-1', userId: ctx.identity.userId, role: 'owner' as const, createdAt: NOW, createdByUserId: 'op' }),
      },
    };
    const provisioned = await provisionSesInfrastructure(ctx, {
      ...deps(repository, controlPlane),
      organizationSenderAccess: orgAccess,
      emailTransport: {
        read: currentBundle,
        status: async () => emailTransportStatus(await currentBundle()),
      },
    });
    expect(provisioned).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'configuration_changed' } } });
    expect((await repository.findByTenant('tenant-1'))?.configurationSet).toBeNull();

    const migrationControlPlane = new FakeSesOnboardingControlPlane();
    fingerprint = 'fp-before-migration';
    vi.spyOn(migrationControlPlane, 'ensureSubscription').mockImplementation(async (_credentials, input) => {
      fingerprint = 'fp-after-migration';
      return ok({ confirmed: true, arn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1:sub', endpoint: input.endpoint });
    });
    const resubscribed = await resubscribeSesWebhookAfterDomainRemoval('tenant-1', 'together.test', {
      ...deps(repository, migrationControlPlane),
      emailTransport: {
        read: currentBundle,
        status: async () => emailTransportStatus(await currentBundle()),
      },
    });
    expect(resubscribed).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'configuration_changed' } } });
    expect((await repository.findByTenant('tenant-1'))?.snsSubscriptionEndpoint).toBe(LEGACY_WEBHOOK_URL);
  });

  it('requires verified organization ownership via authorizeOrganization for inherited AWS control-plane operations', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings({
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
    })]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    controlPlane.identityVerified = true;
    const startDomain = vi.spyOn(controlPlane, 'startDomainIdentity');
    const ensureConfig = vi.spyOn(controlPlane, 'ensureConfigurationSet');
    const readIdentity = vi.spyOn(controlPlane, 'readIdentity');
    const sendSimulator = vi.spyOn(controlPlane, 'sendSimulator');
    let orgSuspended = false;
    let roleByUser: Record<string, 'owner' | 'admin'> = { [ctx.identity.userId]: 'owner', 'org-admin': 'admin' };
    const currentBundle = async (): Promise<EmailTransportBundle> => ({
      source: 'organization',
      settings: await repository.findByTenant('tenant-1'),
      secrets: {
        'ses.accessKeyId': ok('AKIAORG'),
        'ses.secretAccessKey': ok('org-secret'),
        'ses.region': ok('eu-central-1'),
      },
      claimedSenderIdentities: [],
      verifiedWorkspaceDomains: ['tenant.test'],
    });
    const orgDeps = {
      ...deps(repository, controlPlane),
      emailTransport: {
        read: currentBundle,
        status: async () => emailTransportStatus(await currentBundle()),
      },
      organizationSenderAccess: {
        workspaceEmailSources: {
          read: async () => ({
            organization: { id: 'org-1', slug: 'holding', name: 'Holding', suspended: orgSuspended },
            source: 'organization' as const,
            settings: await repository.findByTenant('tenant-1'),
            organizationSecrets: {},
            claimedSenderIdentities: [],
            verifiedWorkspaceDomains: ['tenant.test'],
          }),
        },
        organizationMembers: {
          find: async (_organizationId: string, userId: string) => {
            const role = roleByUser[userId];
            return role === undefined ? null : { id: `m-${userId}`, organizationId: 'org-1', userId, role, createdAt: NOW, createdByUserId: 'op' };
          },
        },
      },
    };
    const operations = [
      (actor: Ctx) => startSesIdentityVerification(actor, { kind: 'domain' }, orgDeps),
      (actor: Ctx) => provisionSesInfrastructure(actor, orgDeps),
      (actor: Ctx) => pollSesOnboarding(actor, orgDeps),
      (actor: Ctx) => sendSesSimulatorTest(actor, orgDeps),
    ];
    const refusedActors: ReadonlyArray<readonly [string, Ctx, string]> = [
      ['workspace owner outside organization', { ...ctx, identity: { ...ctx.identity, userId: 'ws-owner-only', staffRole: 'owner' } }, 'forbidden'],
      ['workspace admin outside organization', { ...ctx, identity: { ...ctx.identity, userId: 'ws-admin-only', staffRole: 'admin' } }, 'forbidden'],
      ['organization admin', { ...ctx, identity: { ...ctx.identity, userId: 'org-admin', staffRole: 'admin' } }, 'forbidden'],
      ['unverified organization owner', { ...ctx, identity: { ...ctx.identity, emailVerified: false } }, 'forbidden'],
      ['impersonated organization owner', {
        ...ctx,
        impersonation: {
          id: 'imp-1',
          actorUserId: ctx.identity.userId,
          actorEmail: 'owner@tenant.test',
          actorName: 'Owner',
          actorStaffRole: 'owner' as const,
          subjectMemberId: 'member-1',
          subjectName: 'Member',
          expiresAt: NOW,
        },
      }, 'impersonation_read_only'],
      ['machine key actor', { ...ctx, machineActor: { kind: 'shop_management_key', apiKeyId: 'key-1', mode: 'direct' } }, 'forbidden'],
    ];
    for (const [label, actor, code] of refusedActors) {
      for (const run of operations) {
        expect(await run(actor), label).toMatchObject({ ok: false, error: { code } });
      }
    }
    orgSuspended = true;
    for (const run of operations) {
      expect(await run(ctx), 'suspended organization').toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
    expect(startDomain).not.toHaveBeenCalled();
    expect(ensureConfig).not.toHaveBeenCalled();
    expect(readIdentity).not.toHaveBeenCalled();
    expect(sendSimulator).not.toHaveBeenCalled();

    orgSuspended = false;
    roleByUser = { [ctx.identity.userId]: 'owner' };
    for (const run of operations) {
      expect((await run(ctx)).ok).toBe(true);
    }
  });

  it('sanitizes raw AWS account IDs and ARNs before persisting identityCheckError', async () => {
    const repository = new InMemoryTenantSesSettingsRepository([settings()]);
    const controlPlane = new FakeSesOnboardingControlPlane();
    vi.spyOn(controlPlane, 'readIdentity').mockResolvedValue(
      err(integrationUnavailable('Could not read identity. AWS: User arn:aws:iam::123456789012:user/org-mailer denied')),
    );
    const updated = await refreshTenantSesIdentityStatus('tenant-1', settings(), {
      settings: repository,
      credentials: deps(repository, controlPlane).credentials,
      controlPlane,
      clock: { nowIso: () => NOW },
    });
    expect(updated.identityCheckError).toBe('SES provider request failed');
    expect(updated.identityCheckError).not.toContain('123456789012');
    expect(updated.identityCheckError).not.toContain('arn:aws:');
  });
});
