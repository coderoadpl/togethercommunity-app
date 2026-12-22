import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  CONFIG_GROUP_POLICY,
  CONFIG_GROUPS,
  EMAIL_TRANSPORT_KEYS,
  emailTransportSecret,
  emailTransportSesCredentials,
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
import { createEffectiveTenantConfigReader, createOrganizationSecretRepository } from './organizations.js';
import { createMarketingDeliveryTransaction } from './marketing-delivery-transactions.js';
import { createTenantSesSettingsRepository } from './marketing-repositories.js';
import { createTenantSecretRepository } from './repositories.js';
import { organizationSecrets, organizations, tenantConfigSources, tenantDomains, tenantSecrets, tenantSesSettings, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const at = '2026-11-15T10:00:00.000Z';
const crypto = createSecretCrypto(Buffer.alloc(32, 7).toString('base64'));

const storageConnection = (owner: string) => ({
  provider: 'minio', endpoint: 'https://storage.example.test', region: 'us-east-1', bucket: `bucket-${owner}`,
  accessKeyId: `${owner}-s3-access`, secretAccessKey: `${owner}-s3-secret`,
});

const plaintext = (owner: string, key: string): string => key === 's3.configuration'
  ? JSON.stringify(storageConnection(owner))
  : `${owner}:${key}`;

const organizationPlaintext = (organizationId: string, key: string): string => key === 's3.configuration'
  ? JSON.stringify({ ...storageConnection(organizationId), rootPrefix: 'shared' })
  : plaintext(organizationId, key);

const tenantSecretRows = (tenantId: string, keys: readonly TenantSecretKey[]) => keys.map((key) => ({
  id: `tenant-secret-${tenantId}-${key}`, tenantId, key, ...crypto.encrypt(plaintext(tenantId, key)), maskedPreview: '***', updatedAt: at,
}));

const organizationSecretRows = (organizationId: string, keys: readonly string[]) => keys.map((key) => ({
  id: `org-secret-${organizationId}-${key}`, organizationId, key, ...crypto.encrypt(organizationPlaintext(organizationId, key)), maskedPreview: '***', updatedAt: at,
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
            : key.startsWith('furgonetka.')
              ? err(notFound('Inherited Furgonetka secret is not available'))
              : key === 's3.configuration'
                ? ok(JSON.stringify({ ...storageConnection('org-full'), keyPrefix: 'shared/workspaces/akademia' }))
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

  it('yields every organization e-mail key, including SES, but no dormant workspace keys', async () => {
    const transport = createEffectiveEmailTransport(createEffectiveTenantConfigReader(database.db), crypto);
    const bundle = await transport.read('akademia');
    expect(bundle.source).toBe('organization');
    for (const key of EMAIL_TRANSPORT_KEYS) expect(emailTransportSecret(bundle, key)).toEqual(ok(plaintext('org-full', key)));
    expect(await transport.status('akademia')).toMatchObject({ source: 'organization', inheritedSesAvailable: true, credentialsConfigured: false });
  });

  it('withholds every organization key while the organization is suspended', async () => {
    await database.db.insert(organizations).values({ id: 'org-held', slug: 'holding-held', name: 'Holding held', status: 'suspended', createdAt: at, updatedAt: at });
    await database.db.insert(tenants).values({ id: 'held-mail', slug: 'held-mail', name: 'Held mail', createdAt: at, organizationId: 'org-held' });
    await database.db.insert(organizationSecrets).values(organizationSecretRows('org-held', EMAIL_TRANSPORT_KEYS));
    await database.db.insert(tenantSecrets).values(tenantSecretRows('held-mail', EMAIL_TRANSPORT_KEYS));
    await database.db.insert(tenantConfigSources).values(sourceRows('held-mail', ['email_transport']));
    const transport = createEffectiveEmailTransport(createEffectiveTenantConfigReader(database.db), crypto);
    expect(await transport.read('held-mail')).toEqual({
      source: 'organization',
      settings: null,
      secrets: {},
      claimedSenderIdentities: [],
      verifiedWorkspaceDomains: [],
      sesStateFingerprint: expect.any(String),
    });
    expect(await transport.status('held-mail')).toMatchObject({ inheritedSesAvailable: false, smtpConfigured: false, emailSendingConfigured: false });
  });

  it('reports sender domains claimed by inheriting siblings even before verification and enforces verified custom domain ownership', async () => {
    await database.db.insert(organizations).values({ id: 'org-shared', slug: 'holding-shared', name: 'Holding shared', createdAt: at, updatedAt: at });
    await database.db.insert(tenants).values([
      { id: 'shared-first', slug: 'shared-first', name: 'Shared first', createdAt: at, organizationId: 'org-shared' },
      { id: 'shared-second', slug: 'shared-second', name: 'Shared second', createdAt: at, organizationId: 'org-shared' },
      { id: 'shared-pending', slug: 'shared-pending', name: 'Shared pending', createdAt: at, organizationId: 'org-shared' },
      { id: 'shared-unowned', slug: 'shared-unowned', name: 'Shared unowned', createdAt: at, organizationId: 'org-shared' },
      { id: 'shared-own', slug: 'shared-own', name: 'Shared own', createdAt: at, organizationId: 'org-shared' },
    ]);
    await database.db.insert(tenantDomains).values([
      { id: 'td-shared-first', tenantId: 'shared-first', domain: 'studio.example.test', kind: 'custom', verified: true, verifiedAt: at, createdAt: at },
      { id: 'td-shared-pending', tenantId: 'shared-pending', domain: 'pending.example.test', kind: 'custom', verified: true, verifiedAt: at, createdAt: at },
      { id: 'td-shared-unowned-sub', tenantId: 'shared-unowned', domain: 'unowned.example.test', kind: 'custom', verified: false, createdAt: at },
    ]);
    await database.db.insert(tenantSesSettings).values([
      { tenantId: 'shared-first', fromAddress: 'news@studio.example.test', fromName: 'First', identity: 'studio.example.test', webhookToken: 'shared-first-webhook-token-1', identityVerifiedAt: at },
      { tenantId: 'shared-second', fromAddress: 'news@studio.example.test', fromName: 'Second', identity: 'studio.example.test', webhookToken: 'shared-second-webhook-token' },
      { tenantId: 'shared-pending', fromAddress: 'news@mail.pending.example.test', fromName: 'Pending', identity: 'pending.example.test', webhookToken: 'shared-pending-webhook-token' },
      { tenantId: 'shared-unowned', fromAddress: 'news@unowned.example.test', fromName: 'Unowned', identity: 'unowned.example.test', webhookToken: 'shared-unowned-webhook-token', identityVerifiedAt: at },
      { tenantId: 'shared-own', fromAddress: 'news@acme.example.test', fromName: 'Own', identity: 'acme.example.test', webhookToken: 'shared-own-webhook-token-12', identityVerifiedAt: at },
    ]);
    await database.db.insert(organizationSecrets).values(organizationSecretRows('org-shared', EMAIL_TRANSPORT_KEYS));
    await database.db.insert(tenantConfigSources).values([
      ...sourceRows('shared-first', ['email_transport']),
      ...sourceRows('shared-second', ['email_transport']),
      ...sourceRows('shared-pending', ['email_transport']),
      ...sourceRows('shared-unowned', ['email_transport']),
    ]);
    const reader = createEffectiveTenantConfigReader(database.db);
    expect((await reader.readEmailTransport('shared-second')).claimedSenderIdentities)
      .toEqual(['mail.pending.example.test', 'pending.example.test', 'studio.example.test', 'unowned.example.test']);
    expect((await reader.readEmailTransport('shared-first')).claimedSenderIdentities)
      .toEqual(['mail.pending.example.test', 'pending.example.test', 'studio.example.test', 'unowned.example.test']);
    expect((await reader.readEmailTransport('shared-first')).verifiedWorkspaceDomains).toEqual(['studio.example.test']);
    expect((await reader.readEmailTransport('shared-unowned')).verifiedWorkspaceDomains).toEqual([]);
    expect((await reader.readEmailTransport('shared-own')).claimedSenderIdentities).toEqual([]);

    const transport = createEffectiveEmailTransport(reader, crypto);
    expect(emailTransportSesCredentials(await transport.read('shared-second'))).toMatchObject({ ok: false, error: { code: 'ses_not_configured' } });
    expect(emailTransportSesCredentials(await transport.read('shared-unowned'))).toMatchObject({ ok: false, error: { code: 'ses_not_configured' } });
    expect(emailTransportSesCredentials(await transport.read('shared-pending')).ok).toBe(true);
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
    expect(await transport.read('orphan-mail')).toEqual({
      source: 'organization',
      settings: null,
      secrets: {},
      claimedSenderIdentities: [],
      verifiedWorkspaceDomains: [],
      sesStateFingerprint: expect.any(String),
    });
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

  it('clears inherited SES verification on organization SES secret rotation and rejects stale optimistic verification writes', async () => {
    await database.db.insert(organizations).values({ id: 'org-rotate', slug: 'holding-rotate', name: 'Holding rotate', createdAt: at, updatedAt: at });
    await database.db.insert(tenants).values([
      { id: 'rot-inherited', slug: 'rot-inherited', name: 'Inherited', createdAt: at, organizationId: 'org-rotate' },
      { id: 'rot-local', slug: 'rot-local', name: 'Local', createdAt: at, organizationId: 'org-rotate' },
    ]);
    await database.db.insert(tenantSesSettings).values([
      {
        tenantId: 'rot-inherited', fromAddress: 'news@rot-a.example.test', fromName: 'Inherited', identity: 'rot-a.example.test',
        webhookToken: 'rot-inherited-webhook-token-1', identityVerifiedAt: at, broadcastsEnabled: true,
      },
      {
        tenantId: 'rot-local', fromAddress: 'news@rot-b.example.test', fromName: 'Local', identity: 'rot-b.example.test',
        webhookToken: 'rot-local-webhook-token-1234', identityVerifiedAt: at, broadcastsEnabled: true,
      },
    ]);
    await database.db.insert(organizationSecrets).values(organizationSecretRows('org-rotate', EMAIL_TRANSPORT_KEYS));
    await database.db.insert(tenantConfigSources).values(sourceRows('rot-inherited', ['email_transport']));

    const reader = createEffectiveTenantConfigReader(database.db);
    const transport = createEffectiveEmailTransport(reader, crypto);
    const beforeRotation = await transport.read('rot-inherited');
    expect(beforeRotation.sesStateFingerprint).toBeDefined();

    const secretRepo = createOrganizationSecretRepository(database.db);
    for (const key of ['ses.accessKeyId', 'ses.secretAccessKey', 'ses.region'] as const) {
      expect(await secretRepo.delete('org-rotate', {
        key,
        group: 'email_transport',
        audit: {
          id: `audit-del-${key}`,
          kind: 'secret.deleted',
          actorUserId: 'user-owner',
          actorEmail: 'owner@example.test',
          actorKeyId: null,
          subjectTenantId: null,
          subjectUserId: null,
          at: '2026-11-15T10:30:00.000Z',
        },
      })).toEqual({ status: 'config_inherited' });
    }
    const rotated = await secretRepo.set('org-rotate', {
      secret: {
        id: 'org-rotate-ses-rotated',
        key: 'ses.secretAccessKey',
        ...crypto.encrypt('rotated-org-secret'),
        maskedPreview: '••••cret',
        updatedAt: '2026-11-15T11:00:00.000Z',
      },
      group: 'email_transport',
      audit: {
        id: 'audit-rotate-1',
        kind: 'secret.set',
        actorUserId: 'user-owner',
        actorEmail: 'owner@example.test',
        actorKeyId: null,
        subjectTenantId: null,
        subjectUserId: null,
        at: '2026-11-15T11:00:00.000Z',
      },
    });
    expect(rotated.status).toBe('set');

    const sesRepo = createTenantSesSettingsRepository(database.db);
    const inheritedAfter = await sesRepo.findByTenant('rot-inherited');
    const localAfter = await sesRepo.findByTenant('rot-local');
    expect(inheritedAfter?.identityVerifiedAt).toBeNull();
    expect(inheritedAfter?.broadcastsEnabled).toBe(false);
    expect(localAfter?.identityVerifiedAt).toBe(at);
    expect(localAfter?.broadcastsEnabled).toBe(true);

    const afterRotation = await transport.read('rot-inherited');
    expect(afterRotation.sesStateFingerprint).not.toBe(beforeRotation.sesStateFingerprint);

    if (inheritedAfter === null || beforeRotation.sesStateFingerprint === undefined || afterRotation.sesStateFingerprint === undefined) {
      throw new Error('Expected rotated settings and fingerprints');
    }
    const staleWrite = await sesRepo.upsertIfSesStateMatches?.(
      'rot-inherited',
      { ...inheritedAfter, identityVerifiedAt: '2026-11-15T11:05:00.000Z' },
      {
        source: 'organization',
        sesStateFingerprint: beforeRotation.sesStateFingerprint,
        identity: inheritedAfter.identity,
        fromAddress: inheritedAfter.fromAddress,
      },
    );
    expect(staleWrite).toBeNull();
    expect((await sesRepo.findByTenant('rot-inherited'))?.identityVerifiedAt).toBeNull();

    const freshWrite = await sesRepo.upsertIfSesStateMatches?.(
      'rot-inherited',
      { ...inheritedAfter, identityVerifiedAt: '2026-11-15T11:05:00.000Z' },
      {
        source: 'organization',
        sesStateFingerprint: afterRotation.sesStateFingerprint,
        identity: inheritedAfter.identity,
        fromAddress: inheritedAfter.fromAddress,
      },
    );
    expect(freshWrite?.identityVerifiedAt).toBe('2026-11-15T11:05:00.000Z');

    await database.db.insert(tenants).values({
      id: 'first-save-guarded',
      slug: 'first-save-guarded',
      name: 'First Save Guarded',
      organizationId: 'org-rotate',
      createdAt: at,
    });
    const beforeFirstSave = await transport.read('first-save-guarded');
    if (beforeFirstSave.sesStateFingerprint === undefined) throw new Error('Expected initial fingerprint');
    const firstSaveRow = {
      ...inheritedAfter,
      tenantId: 'first-save-guarded',
      fromAddress: 'news@first.example.test',
      identity: 'first.example.test',
      webhookToken: 'first-save-token-123456',
      configurationSet: null,
      snsTopicArn: null,
      identityVerifiedAt: null,
      broadcastsEnabled: false,
    };
    expect(await sesRepo.upsertIfSesStateMatches?.('first-save-guarded', firstSaveRow, {
      source: 'organization',
      sesStateFingerprint: beforeFirstSave.sesStateFingerprint,
      identity: null,
      fromAddress: null,
    })).toBeNull();
    const inserted = await sesRepo.upsertIfSesStateMatches?.('first-save-guarded', firstSaveRow, {
      source: 'workspace',
      sesStateFingerprint: beforeFirstSave.sesStateFingerprint,
      identity: null,
      fromAddress: null,
    });
    expect(inserted?.fromAddress).toBe('news@first.example.test');
    expect(await sesRepo.upsertIfSesStateMatches?.('first-save-guarded', { ...firstSaveRow, fromName: 'Mismatch' }, {
      source: 'workspace',
      sesStateFingerprint: beforeFirstSave.sesStateFingerprint,
      identity: firstSaveRow.identity,
      fromAddress: firstSaveRow.fromAddress,
      configurationSet: 'together-first-save-guarded',
      snsTopicArn: null,
    })).toBeNull();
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
