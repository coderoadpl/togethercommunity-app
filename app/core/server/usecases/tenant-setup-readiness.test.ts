import { describe, expect, it } from 'vitest';

import type {
  Identity,
  Space,
  StaffRole,
  TenantSecret,
  TenantSecretKey,
  TenantSesSettings,
  TenantSettings,
  TenantSetupItemId,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import {
  getTenantSetupReadiness,
  type TenantSetupReadinessDeps,
} from './tenant-setup-readiness.js';
import { workspaceEmailTransport } from '../testing/email-transport-fake.js';
import { workspaceInvoicingConfigReader, workspaceOnlyPaymentSource } from '../testing/payment-source-fake.js';

import { emailTransportStatus, err, integrationUnavailable, tenantSesSettingsSchema, type EmailTransportBundle } from '#core/domain/index.js';

const NOW = '2026-08-01T00:00:00.000Z';

const ctx = (staffRole: StaffRole | null = 'owner', tenantId: string | null = 'tenant-1'): Ctx => ({
  identity: {
    userId: 'user-1',
    email: 'owner@together.dev',
    name: 'Owner',
    emailVerified: true,
    tenantAccess: tenantId === null ? 'none' : staffRole === null ? 'member' : 'staff',
    tenantId,
    tenantSlug: tenantId === null ? null : 'acme',
    tenantName: tenantId === null ? null : 'Acme',
    staffRole,
    memberId: null,
    image: null,
    memberDisplayName: null,
    memberBannedAt: null,
    memberDmOptOutAt: null,
    memberLanguage: null,
    memberVideoAutoplay: false,
  } satisfies Identity,
});

const settings = (overrides: Partial<TenantSettings> = {}): TenantSettings => ({
  name: 'Acme',
  socialLinks: [],
  signInNotice: { enabled: false, text: '' },
  billingPortalUrl: null,
  bunnyStreamLibraryId: null,
  bunnyStreamCdnHostname: null,
  logoUrl: null,
  logoDarkUrl: null,
  accentColor: null,
  accentLight: null,
  faviconUrl: null,
  ogTitle: null,
  ogDescription: null,
  ogImageUrl: null,
  supportEmail: null,
  supportUrl: null,
  termsUrl: null,
  privacyUrl: null,
  defaultHomeSpaceId: null,
  ...overrides,
});

const space = (overrides: Partial<Space> = {}): Space => ({
  id: 'space-1',
  tenantId: 'tenant-1',
  slug: 'community',
  name: 'Community',
  description: null,
  visibility: 'members',
  productIds: [],
  publicReadOnly: false,
  position: 0,
  archivedAt: null,
  createdAt: NOW,
  ...overrides,
});

const senderSettings = (overrides: Partial<TenantSesSettings> = {}): TenantSesSettings => ({
  tenantId: 'tenant-1',
  fromAddress: 'hello@acme.test',
  fromName: 'Acme',
  identity: 'acme.test',
  replyTo: null, identityVerifiedAt: null,
  identityCheckedAt: null,
  identityCheckError: null,
  configurationSet: null,
  snsTopicArn: null,
  snsSubscriptionEndpoint: null,
  snsSubscriptionConfirmedAt: null,
  trackingEnabled: true,
  autoPauseOnCritical: true,
  webhookToken: 'token-token-token-token',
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
  ...overrides,
});

const secret = (key: TenantSecretKey): TenantSecret => ({
  id: `secret-${key}`,
  tenantId: 'tenant-1',
  key,
  ciphertext: 'cipher',
  iv: 'iv',
  authTag: 'tag',
  maskedPreview: '••••',
  updatedAt: NOW,
});

const deps = (input: {
  settings?: TenantSettings | null;
  secretKeys?: TenantSecretKey[];
  spaces?: Space[];
  sender?: TenantSesSettings | null;
  configSources?: TenantSetupReadinessDeps['configSources'];
}): TenantSetupReadinessDeps => {
  const tenants = { findSettings: async () => (input.settings === undefined ? settings() : input.settings) };
  const secretRows = (input.secretKeys ?? []).map(secret);
  const tenantSecrets = {
    listByTenant: async () => secretRows,
    findByKey: async (_tenantId: string, key: TenantSecretKey) => secretRows.find((row) => row.key === key) ?? null,
  };
  return {
    paymentSource: workspaceOnlyPaymentSource,
    configSources: input.configSources ?? workspaceInvoicingConfigReader({ tenants, tenantSecrets }),
    tenants,
    tenantSecrets,
    spaces: { list: async () => input.spaces ?? [] },
    emailTransport: workspaceEmailTransport({
      settings: { findByTenant: async () => input.sender ?? null },
      tenantSecrets: { listByTenant: async () => secretRows },
    }),
  };
};

const configuredById = async (
  input: Parameters<typeof deps>[0],
): Promise<Partial<Record<TenantSetupItemId, boolean>>> => {
  const result = await getTenantSetupReadiness(ctx(), deps(input));
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error.code);
  const configured: Partial<Record<TenantSetupItemId, boolean>> = {};
  for (const item of result.value.items) configured[item.id] = item.configured;
  return configured;
};

const SMTP_KEYS: TenantSecretKey[] = [
  'smtp.host',
  'smtp.port',
  'smtp.user',
  'smtp.password',
  'smtp.secure',
];

describe('getTenantSetupReadiness', () => {
  it.each(['workspace', 'organization'] as const)('keeps %s readiness consistent for unreadable selected mail', async (source) => {
    const bundle: EmailTransportBundle = { source, settings: tenantSesSettingsSchema.parse({ tenantId: 'tenant-1', fromName: 'Example', fromAddress: 'sender@example.test', identity: 'example.test', webhookToken: 'example-webhook-token-123456', identityVerifiedAt: null, identityCheckedAt: null, identityCheckError: null, configurationSet: null, snsTopicArn: null, snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null, trackingEnabled: false, autoPauseOnCritical: false, quotaRatePerSec: 0, quotaDaily: 0, quotaSentLast24Hours: 0, quotaRefreshedAt: null, inSandbox: true, webhookVerifiedAt: null, footerLegalName: '', footerAddress: '', broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null }), secrets: { 'resend.apiKey': err(integrationUnavailable('Unreadable')) } };
    const result = await getTenantSetupReadiness(ctx(), { ...deps({}), emailTransport: { read: async () => bundle, status: async () => emailTransportStatus(bundle) } });
    expect(result.ok && result.value.items.find((item) => item.id === 'email_sending')?.configured).toBe(source === 'workspace');
  });

  it('uses the effective bundle status even when workspace email rows are empty', async () => {
    const result = await getTenantSetupReadiness(ctx(), {
      ...deps({}),
      emailTransport: {
        read: async () => { throw new Error('Readiness must request status'); },
        status: async () => ({ source: 'organization', inheritedSesAvailable: false, credentialsConfigured: false, smtpConfigured: true, resendConfigured: false, emailSendingConfigured: true }),
      },
    });
    expect(result.ok && result.value.items.find((item) => item.id === 'email_sending')?.configured).toBe(true);
  });

  it('reports a bare tenant as unconfigured everywhere', async () => {
    expect(await configuredById({})).toEqual({
      stripe: false,
      email_sending: false,
      storage: false,
      legal_terms: false,
      public_home: false,
      billing_portal: false,
      video: false,
      branding: false,
      invoicing: false,
    });
  });

  it('requires both the Stripe key and the webhook secret, like the checkout payment config', async () => {
    expect((await configuredById({ secretKeys: ['stripe.restrictedKey'] })).stripe).toBe(false);
    expect(
      (await configuredById({ secretKeys: ['stripe.restrictedKey', 'stripe.webhookSecret'] })).stripe,
    ).toBe(true);
  });

  it('accepts any tenant transport the send path resolves, but only with a sender identity', async () => {
    expect((await configuredById({ secretKeys: SMTP_KEYS })).email_sending).toBe(false);
    expect(
      (await configuredById({ secretKeys: SMTP_KEYS, sender: senderSettings() })).email_sending,
    ).toBe(true);
    expect(
      (await configuredById({ secretKeys: ['resend.apiKey'], sender: senderSettings() })).email_sending,
    ).toBe(true);
    expect(
      (await configuredById({ secretKeys: SMTP_KEYS.slice(1), sender: senderSettings() })).email_sending,
    ).toBe(false);
  });

  it('treats SES as a transport only once the identity is verified and credentials exist', async () => {
    const sesKeys: TenantSecretKey[] = ['ses.accessKeyId', 'ses.secretAccessKey', 'ses.region'];
    expect(
      (await configuredById({ secretKeys: sesKeys, sender: senderSettings() })).email_sending,
    ).toBe(false);
    expect(
      (
        await configuredById({
          secretKeys: sesKeys,
          sender: senderSettings({ replyTo: null, identityVerifiedAt: NOW }),
        })
      ).email_sending,
    ).toBe(true);
    expect(
      (
        await configuredById({
          secretKeys: ['ses.accessKeyId', 'ses.region'],
          sender: senderSettings({ replyTo: null, identityVerifiedAt: NOW }),
        })
      ).email_sending,
    ).toBe(false);
  });

  it('reads storage, video, branding, terms and billing portal from settings and secrets', async () => {
    const readiness = await configuredById({
      secretKeys: ['s3.configuration', 'bunny.apiKey'],
      settings: settings({
        bunnyStreamLibraryId: '4242',
        termsUrl: 'https://acme.test/terms',
        signInNotice: { enabled: false, text: '' },
        billingPortalUrl: 'https://billing.acme.test',
        logoUrl: '/assets/logo.png',
        logoDarkUrl: null,
        accentColor: '#112233',
        accentLight: null,
      }),
    });

    expect(readiness.storage).toBe(true);
    expect(readiness.video).toBe(true);
    expect(readiness.legal_terms).toBe(true);
    expect(readiness.billing_portal).toBe(true);
    expect(readiness.branding).toBe(true);
  });

  it('needs both the logo and the accent colour for branding', async () => {
    expect((await configuredById({ settings: settings({ logoUrl: '/assets/logo.png' }) })).branding).toBe(false);
  });

  it('needs a Bunny library id next to the API key', async () => {
    expect((await configuredById({ secretKeys: ['bunny.apiKey'] })).video).toBe(false);
  });

  it('counts the public home as ready once one publicly readable space exists', async () => {
    expect((await configuredById({ spaces: [space()] })).public_home).toBe(false);
    expect((await configuredById({ spaces: [space({ publicReadOnly: true })] })).public_home).toBe(true);
  });

  it('checks the invoicing provider the tenant actually issues with', async () => {
    const ifirmaKeys: TenantSecretKey[] = ['ifirma.invoiceApiKey', 'ifirma.username'];
    const ksefKeys: TenantSecretKey[] = ['ksef.token', 'ksef.contextNip'];

    expect((await configuredById({ secretKeys: ifirmaKeys })).invoicing).toBe(false);
    expect(
      (await configuredById({ secretKeys: ifirmaKeys, settings: settings({ invoicingProvider: 'ifirma' }) }))
        .invoicing,
    ).toBe(true);
    expect(
      (await configuredById({ secretKeys: ifirmaKeys, settings: settings({ invoicingProvider: 'ksef' }) }))
        .invoicing,
    ).toBe(false);
    expect(
      (await configuredById({ secretKeys: ksefKeys, settings: settings({ invoicingProvider: 'ksef' }) }))
        .invoicing,
    ).toBe(true);
  });

  it('uses inherited organization invoicing settings and secrets without falling back to workspace rows', async () => {
    const envelope = { ciphertext: 'cipher', iv: 'iv', authTag: 'tag' };
    const inherited = (
      provider: 'ksef' | 'ifirma' | null,
      present: ReadonlySet<string>,
      organizationStatus: 'active' | 'suspended' = 'active',
    ): TenantSetupReadinessDeps['configSources'] => ({
      findInheritedStorage: async () => ({ source: 'workspace' }),
      readInvoicing: async () => ({
        source: 'organization',
        organizationStatus,
        workspaceSettings: settings({ invoicingProvider: 'ifirma' }),
        organizationSettings: organizationStatus === 'active'
          ? { legalName: 'Holding', legalAddress: 'Main 1, 00-001 Warsaw', invoicingProvider: provider, ksefSubmissionMode: 'automatic' }
          : null,
        secrets: organizationStatus === 'active'
          ? {
              ...(present.has('ksef.token') ? { 'ksef.token': envelope } : {}),
              ...(present.has('ksef.contextNip') ? { 'ksef.contextNip': envelope } : {}),
              ...(present.has('ifirma.invoiceApiKey') ? { 'ifirma.invoiceApiKey': envelope } : {}),
              ...(present.has('ifirma.username') ? { 'ifirma.username': envelope } : {}),
            }
          : {},
      }),
    });

    expect((await configuredById({
      settings: settings({ invoicingProvider: null }),
      secretKeys: [],
      configSources: inherited('ksef', new Set(['ksef.token', 'ksef.contextNip'])),
    })).invoicing).toBe(true);
    expect((await configuredById({
      settings: settings({ invoicingProvider: 'ksef' }),
      secretKeys: ['ksef.token', 'ksef.contextNip'],
      configSources: inherited('ksef', new Set(['ksef.token'])),
    })).invoicing).toBe(false);
    expect((await configuredById({
      settings: settings({ invoicingProvider: 'ifirma' }),
      secretKeys: ['ifirma.invoiceApiKey', 'ifirma.username'],
      configSources: inherited(null, new Set(['ifirma.invoiceApiKey', 'ifirma.username'])),
    })).invoicing).toBe(false);
    expect((await configuredById({
      settings: settings({ invoicingProvider: null }),
      secretKeys: [],
      configSources: inherited('ifirma', new Set(['ifirma.invoiceApiKey', 'ifirma.username'])),
    })).invoicing).toBe(true);
    expect((await configuredById({
      settings: settings({ invoicingProvider: 'ksef' }),
      secretKeys: ['ksef.token', 'ksef.contextNip'],
      configSources: inherited('ksef', new Set(['ksef.token', 'ksef.contextNip']), 'suspended'),
    })).invoicing).toBe(false);
  });

  it('accepts either legal document link, like the consent gate', async () => {
    expect(
      (await configuredById({ settings: settings({ privacyUrl: 'https://acme.test/privacy' }) }))
        .legal_terms,
    ).toBe(true);
  });

  it('survives a tenant without stored settings', async () => {
    expect((await configuredById({ settings: null })).legal_terms).toBe(false);
  });

  it('rejects non-staff callers', async () => {
    const result = await getTenantSetupReadiness(ctx(null), deps({}));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('forbidden');
  });

  it('requires a tenant', async () => {
    const result = await getTenantSetupReadiness(ctx('owner', null), deps({}));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('tenant_not_found');
  });
});
