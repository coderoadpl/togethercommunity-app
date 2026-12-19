import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  CONFIG_GROUP_POLICY,
  CONFIG_GROUPS,
  EMAIL_TRANSPORT_KEYS,
  emailTransportSecret,
  err,
  notFound,
  ok,
  organizationSecretKeySchema,
  tenantSecretKeySchema,
  type ConfigGroup,
  type TenantSecretKey,
} from '#core/domain/index.js';

import { createEffectiveEmailTransport } from '../crypto/effective-email-transport.js';
import { createEffectiveTenantSecretResolver } from '../crypto/effective-tenant-secret-resolver.js';
import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createTenantSecretResolver } from '../crypto/tenant-secret-resolver.js';
import { createEffectiveTenantConfigReader } from './organizations.js';
import { createMarketingDeliveryTransaction } from './marketing-delivery-transactions.js';
import { createTenantSecretRepository } from './repositories.js';
import { organizationSecrets, organizations, tenantConfigSources, tenantSecrets, tenantSesSettings, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const at = '2026-11-15T10:00:00.000Z';
const crypto = createSecretCrypto(Buffer.alloc(32, 7).toString('base64'));

const plaintext = (owner: string, key: string): string => key === 's3.configuration'
  ? JSON.stringify({
    provider: 'minio', endpoint: 'https://storage.example.test', region: 'us-east-1', bucket: `bucket-${owner}`,
    accessKeyId: `${owner}-s3-access`, secretAccessKey: `${owner}-s3-secret`,
  })
  : `${owner}:${key}`;

const tenantSecretRows = (tenantId: string, keys: readonly TenantSecretKey[]) => keys.map((key) => ({
  id: `tenant-secret-${tenantId}-${key}`, tenantId, key, ...crypto.encrypt(plaintext(tenantId, key)), maskedPreview: '***', updatedAt: at,
}));

const organizationSecretRows = (organizationId: string, keys: readonly string[]) => keys.map((key) => ({
  id: `org-secret-${organizationId}-${key}`, organizationId, key, ...crypto.encrypt(plaintext(organizationId, key)), maskedPreview: '***', updatedAt: at,
}));

const sourceRows = (tenantId: string, groups: readonly ConfigGroup[]) => groups.map((group) => ({
  tenantId, configGroup: group, source: 'organization' as const, updatedAt: at, updatedByUserId: 'user-owner',
}));

const legacyKeys = tenantSecretKeySchema.options.filter((key) => key !== 's3.configuration');

describe('effective tenant secret resolver over the database', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let legacy: ReturnType<typeof createTenantSecretResolver>;
  let effective: ReturnType<typeof createEffectiveTenantSecretResolver>;

  beforeAll(async () => {
    database = await createTestDatabase('together_effective_config_test', databaseUrl);
    await database.db.insert(organizations).values([
      { id: 'org-full', slug: 'holding-full', name: 'Holding full', createdAt: at, updatedAt: at },
      { id: 'org-partial', slug: 'holding-partial', name: 'Holding partial', createdAt: at, updatedAt: at },
      { id: 'org-other', slug: 'holding-other', name: 'Holding other', createdAt: at, updatedAt: at },
    ]);
    await database.db.insert(tenants).values([
      { id: 'acme', slug: 'acme', name: 'Acme', createdAt: at },
      { id: 'studio', slug: 'studio', name: 'Studio', createdAt: at },
      { id: 'akademia', slug: 'akademia', name: 'Akademia', createdAt: at, organizationId: 'org-full' },
      { id: 'linked-partial', slug: 'linked-partial', name: 'Linked partial', createdAt: at, organizationId: 'org-partial' },
      { id: 'linked-idle', slug: 'linked-idle', name: 'Linked idle', createdAt: at, organizationId: 'org-full' },
      { id: 'legacy-storage', slug: 'legacy-storage', name: 'Legacy storage', createdAt: at },
      { id: 'partial-mail', slug: 'partial-mail', name: 'Partial mail', createdAt: at, organizationId: 'org-partial' },
      { id: 'orphan-mail', slug: 'orphan-mail', name: 'Orphan mail', createdAt: at },
      { id: 'racing-mail', slug: 'racing-mail', name: 'Racing mail', createdAt: at, organizationId: 'org-full' },
      { id: 'transaction-mail', slug: 'transaction-mail', name: 'Transaction mail', createdAt: at },
    ]);
    await database.db.insert(tenantSesSettings).values({ tenantId: 'transaction-mail', fromAddress: 'sender@example.test', fromName: 'Example', identity: 'example.test', webhookToken: 'example-webhook-token-123456' });
    await database.db.insert(tenantSecrets).values([
      ...tenantSecretRows('acme', tenantSecretKeySchema.options),
      ...tenantSecretRows('akademia', tenantSecretKeySchema.options),
      ...tenantSecretRows('linked-partial', tenantSecretKeySchema.options),
      ...tenantSecretRows('linked-idle', tenantSecretKeySchema.options),
      ...tenantSecretRows('legacy-storage', legacyKeys),
      ...tenantSecretRows('partial-mail', EMAIL_TRANSPORT_KEYS),
      ...tenantSecretRows('orphan-mail', EMAIL_TRANSPORT_KEYS),
      ...tenantSecretRows('racing-mail', EMAIL_TRANSPORT_KEYS),
    ]);
    await database.db.insert(organizationSecrets).values([
      ...organizationSecretRows('org-full', organizationSecretKeySchema.options),
      ...organizationSecretRows('org-other', organizationSecretKeySchema.options),
      ...organizationSecretRows('org-partial', ['stripe.restrictedKey', 'stripe.testRestrictedKey', 'ifirma.username', 'smtp.host', 'stripe.webhookSecret']),
    ]);
    await database.db.insert(tenantConfigSources).values([
      ...sourceRows('akademia', CONFIG_GROUPS),
      ...sourceRows('linked-partial', ['payments_live', 'invoicing']),
      ...sourceRows('partial-mail', ['email_transport']),
      ...sourceRows('orphan-mail', ['email_transport']),
    ]);
    legacy = createTenantSecretResolver(createTenantSecretRepository(database.db), crypto);
    effective = createEffectiveTenantSecretResolver(legacy, createEffectiveTenantConfigReader(database.db), crypto);
  });

  afterAll(async () => { await database?.close(); });

  it.each(['acme', 'studio', 'linked-idle', 'legacy-storage'])(
    'resolves every key of %s, which has no source row, exactly like the workspace resolver',
    async (tenantId) => {
      for (const key of tenantSecretKeySchema.options) {
        expect({ key, result: await effective.resolve(tenantId, key) }).toEqual({ key, result: await legacy.resolve(tenantId, key) });
      }
    },
  );

  it('keeps an unlinked workspace on its own values while other organizations hold every key', async () => {
    expect(await effective.resolve('acme', 'stripe.restrictedKey')).toEqual(ok('acme:stripe.restrictedKey'));
    expect(await effective.resolve('acme', 's3.accessKeyId')).toEqual(ok('acme-s3-access'));
    expect(await effective.resolve('legacy-storage', 's3.accessKeyId')).toEqual(ok('legacy-storage:s3.accessKeyId'));
    expect(await effective.resolve('studio', 'smtp.host')).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('takes every inheritable key from the organization and every never-inherit key from the workspace', async () => {
    for (const key of tenantSecretKeySchema.options) {
      const expected = CONFIG_GROUP_POLICY[key] === 'workspace'
        ? await legacy.resolve('akademia', key)
        : key.startsWith('ses.')
          ? err(notFound('Inherited SES is not available'))
          : key === 'shipx.organizationId' || key === 'shipx.token'
            ? err(notFound('Inherited single-connection ShipX secret is not available'))
            : ok(plaintext('org-full', key));
      expect({ key, result: await effective.resolve('akademia', key) }).toEqual({ key, result: expected });
    }
    expect(await effective.resolve('akademia', 'stripe.webhookSecret')).toEqual(ok('akademia:stripe.webhookSecret'));
  });

  it('switches only the groups with a source row and never falls back to the workspace row', async () => {
    expect(await effective.resolve('linked-partial', 'stripe.restrictedKey')).toEqual(ok('org-partial:stripe.restrictedKey'));
    expect(await effective.resolve('linked-partial', 'stripe.webhookSecret')).toEqual(ok('linked-partial:stripe.webhookSecret'));
    expect(await effective.resolve('linked-partial', 'stripe.webhookEndpointId')).toEqual(ok('linked-partial:stripe.webhookEndpointId'));
    expect(await effective.resolve('linked-partial', 'stripe.testRestrictedKey')).toEqual(ok('linked-partial:stripe.testRestrictedKey'));
    expect(await effective.resolve('linked-partial', 'smtp.host')).toEqual(ok('linked-partial:smtp.host'));
    expect(await effective.resolve('linked-partial', 'ifirma.username')).toEqual(ok('org-partial:ifirma.username'));
    expect(await effective.resolve('linked-partial', 'ifirma.invoiceApiKey')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await effective.resolve('linked-partial', 'ksef.token')).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it.each(['acme', 'studio', 'linked-idle'])('reads the local email bundle for %s exactly like workspace rows', async (tenantId) => {
    const bundle = await createEffectiveEmailTransport(createEffectiveTenantConfigReader(database.db), crypto).read(tenantId);
    expect(bundle.source).toBe('workspace');
    for (const key of EMAIL_TRANSPORT_KEYS) expect(emailTransportSecret(bundle, key)).toEqual(await legacy.resolve(tenantId, key));
  });

  it('yields organization SMTP and Resend but no inherited SES or dormant workspace keys', async () => {
    const transport = createEffectiveEmailTransport(createEffectiveTenantConfigReader(database.db), crypto);
    const bundle = await transport.read('akademia');
    expect(bundle.source).toBe('organization');
    for (const key of EMAIL_TRANSPORT_KEYS) {
      if (key.startsWith('ses.')) expect(bundle.secrets[key]).toBeUndefined();
      else expect(emailTransportSecret(bundle, key)).toEqual(ok(plaintext('org-full', key)));
    }
    expect(await transport.status('akademia')).toMatchObject({ source: 'organization', inheritedSesAvailable: false, credentialsConfigured: false });
  });

  it('executes one statement for source, selected keys and local sender settings', async () => {
    const select = vi.spyOn(database.db, 'select');
    try {
      await createEffectiveTenantConfigReader(database.db).readEmailTransport('acme');
      expect(select).toHaveBeenCalledTimes(1);
    } finally {
      select.mockRestore();
    }
  });

  it('keeps bundle reads on the marketing transaction connection', async () => {
    const result = await createMarketingDeliveryTransaction(database.db, crypto).run('transaction-mail', async (repos) => {
      const current = (await repos.emailTransport.read('transaction-mail')).settings;
      if (current === null) throw new Error('Expected sender settings');
      await repos.sesSettings.upsert('transaction-mail', { ...current, fromName: 'Updated sender' });
      expect((await repos.emailTransport.read('transaction-mail')).settings?.fromName).toBe('Updated sender');
      return ok(undefined);
    });
    expect(result.ok).toBe(true);
  });

  it('does not fill partial or orphaned inherited bundles from dormant local rows', async () => {
    const transport = createEffectiveEmailTransport(createEffectiveTenantConfigReader(database.db), crypto);
    const partial = await transport.read('partial-mail');
    expect(partial.source).toBe('organization');
    expect(emailTransportSecret(partial, 'smtp.host')).toEqual(ok('org-partial:smtp.host'));
    expect(emailTransportSecret(partial, 'smtp.password')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await transport.read('orphan-mail')).toEqual({ source: 'organization', settings: null, secrets: {} });
  });

  it('never pairs a workspace host with an organization password during concurrent source changes', async () => {
    const transport = createEffectiveEmailTransport(createEffectiveTenantConfigReader(database.db), crypto);
    for (let iteration = 0; iteration < 12; iteration++) {
      const [bundle] = await Promise.all([
        transport.read('racing-mail'),
        database.db.insert(tenantConfigSources).values(sourceRows('racing-mail', ['email_transport'])).onConflictDoNothing(),
      ]);
      const owner = bundle.source === 'workspace' ? 'racing-mail' : 'org-full';
      for (const key of ['smtp.host', 'smtp.password', 'resend.apiKey'] as const) {
        expect(emailTransportSecret(bundle, key)).toEqual(ok(plaintext(owner, key)));
      }
      await database.db.delete(tenantConfigSources).where(eq(tenantConfigSources.tenantId, 'racing-mail'));
    }
  });

  it('reads the inherited organization settings only for a switched group', async () => {
    const reader = createEffectiveTenantConfigReader(database.db);
    expect(await reader.findInheritedSettings('linked-partial', 'invoicing')).toEqual({
      source: 'organization',
      value: {
        legalName: null, legalAddress: null, invoicingProvider: null, ksefSubmissionMode: 'automatic',
        shipxEnvironment: 'sandbox', shipxSender: null,
      },
    });
    expect(await reader.findInheritedSettings('linked-partial', 'shipping_carrier')).toEqual({ source: 'workspace' });
    expect(await reader.findInheritedSettings('linked-idle', 'invoicing')).toEqual({ source: 'workspace' });
    expect(await reader.findInheritedSettings('acme', 'invoicing')).toEqual({ source: 'workspace' });
  });

  it('reads invoicing config in one statement and fails closed when the organization is suspended', async () => {
    const reader = createEffectiveTenantConfigReader(database.db);
    const select = vi.spyOn(database.db, 'select');
    try {
      const active = await reader.readInvoicing('akademia');
      expect(select).toHaveBeenCalledTimes(1);
      expect(active.source).toBe('organization');
      expect(active.organizationStatus).toBe('active');
      expect(active.secrets['ksef.token']).toBeDefined();
    } finally {
      select.mockRestore();
    }
    await database.db.update(organizations).set({ status: 'suspended' }).where(eq(organizations.id, 'org-full'));
    try {
      const suspended = await reader.readInvoicing('akademia');
      expect(suspended.source).toBe('organization');
      expect(suspended.organizationStatus).toBe('suspended');
      expect(suspended.organizationSettings).toBeNull();
      expect(suspended.secrets).toEqual({});
      expect(await reader.findInheritedSettings('akademia', 'invoicing')).toEqual({ source: 'organization', value: null });
      expect(await reader.findInheritedSecret('akademia', 'ksef.token')).toEqual({ source: 'organization', value: null });
    } finally {
      await database.db.update(organizations).set({ status: 'active' }).where(eq(organizations.id, 'org-full'));
    }
  });
});
