import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ok,
  STORAGE_CONFIG_GROUP,
  type Identity,
  type OrganizationStorageConfigureInput,
  type ProviderDiagnostic,
  type StorageConfiguration,
  type StorageListInput,
} from '#core/domain/index.js';
import type { Ctx, OrganizationCtx } from '#core/server/context.js';
import { configureOrganizationStorage, getOrganizationStorage } from '#core/server/usecases/organization-storage.js';
import { deleteOrganizationSecret } from '#core/server/usecases/organization-secrets.js';
import { resolveStorageConfiguration } from '#core/server/usecases/storage-assets.js';
import {
  getWorkspaceStorageSource,
  restoreWorkspaceStorageSource,
  switchOrganizationWorkspaceStorageSource,
} from '#core/server/usecases/workspace-storage-source.js';

import { createEffectiveTenantSecretResolver } from '../crypto/effective-tenant-secret-resolver.js';
import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createTenantSecretResolver } from '../crypto/tenant-secret-resolver.js';
import { createOrganizationStorageRepository } from './organization-storage.js';
import {
  createEffectiveTenantConfigReader,
  createOrganizationRepository,
  createOrganizationSecretRepository,
} from './organizations.js';
import { createTenantSecretRepository } from './repositories.js';
import {
  organizationAuditEvents,
  organizationMembers,
  organizations,
  organizationSecrets,
  tenantAdmins,
  tenantAuditEvents,
  tenantConfigSources,
  tenants,
  tenantSecrets,
} from './schema.js';
import { createTestDatabase } from './test-database-name.js';
import { createWorkspaceStorageSourceRepository } from './workspace-storage-source.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const at = '2026-12-18T12:00:00.000Z';
const crypto = createSecretCrypto(Buffer.alloc(32, 37).toString('base64'));
const diagnostic: ProviderDiagnostic = { code: 'storage.available', message: 'Storage completed the write, read and delete probe.' };

const organizationConnection: OrganizationStorageConfigureInput = {
  provider: 'aws_s3', endpoint: 'https://s3.eu-central-1.amazonaws.com', region: 'eu-central-1', bucket: 'organization-bucket',
  accessKeyId: 'organization-access', secretAccessKey: 'organization-secret', rootPrefix: 'shops',
};

const workspaceConnection = (workspaceId: string): StorageConfiguration => ({
  provider: 'aws_s3', endpoint: 'https://s3.eu-central-1.amazonaws.com', region: 'eu-central-1', bucket: `${workspaceId}-bucket`,
  accessKeyId: `${workspaceId}-access`, secretAccessKey: `${workspaceId}-secret`,
});

describe('organization storage and the workspace storage source', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let sequence = 0;

  beforeAll(async () => {
    database = await createTestDatabase('together_storage_source_test', databaseUrl);
  });

  afterAll(async () => {
    await database?.close();
  });

  const world = async (options: { status?: 'active' | 'suspended'; configured?: boolean } = {}) => {
    const n = ++sequence;
    const org = `org-storage-${String(n)}`;
    const orgOwner = `${org}-owner`;
    const status = options.status ?? 'active';
    await database.db.insert(organizations).values({
      id: org, slug: org, name: `Organization ${String(n)}`, status, maxWorkspaces: 5, createdAt: at, updatedAt: at,
    });
    await database.db.insert(organizationMembers).values([
      { id: `${org}-m-owner`, organizationId: org, userId: orgOwner, role: 'owner', createdAt: at, createdByUserId: 'operator' },
      { id: `${org}-m-admin`, organizationId: org, userId: `${org}-admin`, role: 'admin', createdAt: at, createdByUserId: orgOwner },
    ]);

    const listings: StorageListInput[] = [];
    const objects = new Set<string>();
    const hooks = { whileListing: async (): Promise<void> => {} };
    let next = 0;
    const effective = createEffectiveTenantSecretResolver(
      createTenantSecretResolver(createTenantSecretRepository(database.db), crypto),
      createEffectiveTenantConfigReader(database.db),
      crypto,
    );
    const deps = {
      workspaceStorageSources: createWorkspaceStorageSourceRepository(database.db, crypto),
      organizationStorage: createOrganizationStorageRepository(database.db, crypto),
      organizations: createOrganizationRepository(database.db),
      organizationSecrets: createOrganizationSecretRepository(database.db),
      storage: {
        probe: async () => ok(diagnostic),
        list: async (input: StorageListInput) => {
          listings.push(input);
          await hooks.whileListing();
          const location = `${input.configuration.bucket}/${input.configuration.keyPrefix ?? ''}/${input.prefix}`;
          return ok({
            objects: objects.has(location) ? [{ key: `${input.prefix}object`, sizeBytes: 1, lastModified: at }] : [],
            continuationToken: null,
          });
        },
      },
      secretResolver: effective,
      secretCrypto: crypto,
      clock: { nowIso: () => at },
      ids: { nextId: () => `${org}-id-${String(++next)}` },
    };
    const octx: OrganizationCtx = {
      identity: { userId: orgOwner, email: `${orgOwner}@example.test`, emailVerified: true },
      membership: { organizationId: org, role: 'owner', organizationStatus: status },
    };
    if (options.configured !== false) {
      await database.db.insert(organizationSecrets).values({
        id: `${org}-storage`, organizationId: org, key: 's3.configuration',
        ...crypto.encrypt(JSON.stringify(organizationConnection)), maskedPreview: '••••', updatedAt: at,
      });
    }

    let workspaces = 0;
    const workspace = async (workspaceOptions: { ownStorage?: boolean; linked?: boolean } = {}) => {
      const tenantId = `ws-storage-${String(n)}-${String(++workspaces)}`;
      const owner = `${tenantId}-owner`;
      await database.db.insert(tenants).values({
        id: tenantId, slug: tenantId, name: tenantId, organizationId: workspaceOptions.linked === false ? null : org, createdAt: at,
      });
      await database.db.insert(tenantAdmins).values({ id: `${tenantId}-owner-grant`, tenantId, userId: owner, role: 'owner' });
      if (workspaceOptions.ownStorage === true) {
        await database.db.insert(tenantSecrets).values({
          id: `${tenantId}-storage`, tenantId, key: 's3.configuration',
          ...crypto.encrypt(JSON.stringify(workspaceConnection(tenantId))), maskedPreview: '••••', updatedAt: at,
        });
      }
      const identity: Identity = {
        userId: owner, email: `${owner}@example.test`, name: owner, emailVerified: true, image: null,
        tenantAccess: 'staff', tenantId, tenantSlug: tenantId, tenantName: tenantId, staffRole: 'owner', staffGrantSource: 'direct',
        memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: null,
      };
      const ctx: Ctx = { identity };
      const inherit = (subfolder: string | null, objectsCopied?: boolean) => switchOrganizationWorkspaceStorageSource(octx, {
        organizationId: org, tenantId, group: STORAGE_CONFIG_GROUP, source: 'organization', subfolder,
        ...(objectsCopied === undefined ? {} : { objectsCopied }),
      }, deps);
      const effectiveStorage = () => resolveStorageConfiguration(tenantId, effective);
      return { tenantId, owner, ctx, inherit, effectiveStorage };
    };
    return { n, org, orgOwner, octx, deps, listings, objects, hooks, workspace };
  };

  it('serves a new workspace without storage of its own from the organization storage under its subfolder', async () => {
    const w = await world();
    const shop = await w.workspace();
    expect(await shop.effectiveStorage()).toMatchObject({ ok: false, error: { code: 'integration_not_configured' } });
    expect(await getWorkspaceStorageSource(shop.ctx, w.deps))
      .toEqual(ok({ source: 'workspace', subfolder: null, organization: { slug: w.org, name: `Organization ${String(w.n)}` }, configured: false }));

    expect(await shop.inherit(' /acme-shop/ ')).toEqual(ok({ changed: true }));
    expect(await shop.effectiveStorage()).toEqual(ok({
      provider: 'aws_s3', endpoint: 'https://s3.eu-central-1.amazonaws.com', region: 'eu-central-1', bucket: 'organization-bucket',
      accessKeyId: 'organization-access', secretAccessKey: 'organization-secret',
      keyPrefix: `shops/acme-shop/workspaces/${shop.tenantId}`,
    }));
    expect(await getWorkspaceStorageSource(shop.ctx, w.deps)).toMatchObject({ ok: true, value: { source: 'organization', subfolder: 'acme-shop', configured: true } });
    expect(await database.db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, shop.tenantId))).toEqual([
      expect.objectContaining({ configGroup: 'storage', source: 'organization', subfolder: 'acme-shop', updatedByUserId: w.orgOwner }),
    ]);
    expect(await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, w.org))).toEqual([
      expect.objectContaining({
        kind: 'config_source.changed', subjectTenantId: shop.tenantId,
        data: { group: 'storage', from: 'workspace', to: 'organization', subfolder: 'acme-shop' },
      }),
    ]);
    expect(await database.db.select().from(tenantAuditEvents).where(eq(tenantAuditEvents.tenantId, shop.tenantId))).toEqual([
      expect.objectContaining({ kind: 'config_source.changed', reason: 'storage:workspace->organization/acme-shop' }),
    ]);
  });

  it('keeps two workspaces of one organization under separate prefixes with the same subfolder and with none', async () => {
    const w = await world();
    const [first, second, third, fourth] = [await w.workspace(), await w.workspace(), await w.workspace(), await w.workspace()];
    await first.inherit('shared');
    await second.inherit('shared');
    await third.inherit(null);
    await fourth.inherit(null);
    const prefixes: string[] = [];
    for (const workspace of [first, second, third, fourth]) {
      const storage = await workspace.effectiveStorage();
      if (!storage.ok || storage.value.keyPrefix === undefined) throw new Error('expected an inherited storage');
      prefixes.push(storage.value.keyPrefix);
    }
    expect(prefixes).toEqual([
      `shops/shared/workspaces/${first.tenantId}`,
      `shops/shared/workspaces/${second.tenantId}`,
      `shops/workspaces/${third.tenantId}`,
      `shops/workspaces/${fourth.tenantId}`,
    ]);
    for (const prefix of prefixes) {
      expect(prefixes.filter((other) => `${other}/`.startsWith(`${prefix}/`))).toEqual([prefix]);
    }
  });

  it('lets the storage of a workspace win until the workspace inherits, and never falls back to it afterwards', async () => {
    const w = await world();
    const shop = await w.workspace({ ownStorage: true });
    expect(await shop.effectiveStorage()).toEqual(ok(workspaceConnection(shop.tenantId)));

    expect(await shop.inherit(null)).toEqual(ok({ changed: true }));
    expect(await shop.effectiveStorage()).toMatchObject({ ok: true, value: { bucket: 'organization-bucket', keyPrefix: `shops/workspaces/${shop.tenantId}` } });

    await database.db.delete(organizationSecrets).where(eq(organizationSecrets.organizationId, w.org));
    expect(await shop.effectiveStorage()).toMatchObject({ ok: false, error: { code: 'integration_not_configured' } });
    expect(await database.db.select().from(tenantSecrets).where(eq(tenantSecrets.tenantId, shop.tenantId))).toHaveLength(1);

    expect(await restoreWorkspaceStorageSource(shop.ctx, { group: STORAGE_CONFIG_GROUP, source: 'workspace' }, w.deps)).toEqual(ok({ changed: true }));
    expect(await shop.effectiveStorage()).toEqual(ok(workspaceConnection(shop.tenantId)));
    expect(await restoreWorkspaceStorageSource(shop.ctx, { group: STORAGE_CONFIG_GROUP, source: 'workspace' }, w.deps)).toEqual(ok({ changed: false }));
    expect((await database.db.select().from(tenantAuditEvents).where(eq(tenantAuditEvents.tenantId, shop.tenantId))).map((event) => event.reason)).toEqual([
      'storage:workspace->organization',
      'storage:organization->workspace',
    ]);
  });

  it('refuses a switch while the storage in force holds objects of the workspace', async () => {
    const w = await world();
    const shop = await w.workspace({ ownStorage: true });
    w.objects.add(`${shop.tenantId}-bucket//image-assets/${shop.tenantId}/`);
    expect(await shop.inherit('acme-shop')).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stored_objects_present' } } });
    expect(await database.db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, shop.tenantId))).toEqual([]);
    expect(await shop.inherit('acme-shop', true)).toEqual(ok({ changed: true }));

    w.objects.add(`organization-bucket/shops/acme-shop/workspaces/${shop.tenantId}/${shop.tenantId}/`);
    expect(await shop.inherit('renamed')).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stored_objects_present' } } });
    expect(await restoreWorkspaceStorageSource(shop.ctx, { group: STORAGE_CONFIG_GROUP, source: 'workspace' }, w.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stored_objects_present' } } });
    expect(await shop.effectiveStorage()).toMatchObject({ ok: true, value: { keyPrefix: `shops/acme-shop/workspaces/${shop.tenantId}` } });
  });

  it('holds storage resolution back for everyone else while a switch checks the stored objects', async () => {
    const w = await world();
    const shop = await w.workspace({ ownStorage: true });
    const resolvedMeanwhile: Array<Awaited<ReturnType<typeof shop.effectiveStorage>>> = [];
    w.hooks.whileListing = async () => {
      resolvedMeanwhile.push(await shop.effectiveStorage());
    };
    expect(await shop.inherit('acme-shop')).toEqual(ok({ changed: true }));
    expect(resolvedMeanwhile).toHaveLength(4);
    for (const resolved of resolvedMeanwhile) expect(resolved).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    for (const listing of w.listings) expect(listing.configuration).toEqual(workspaceConnection(shop.tenantId));

    w.hooks.whileListing = async () => {};
    expect(await shop.effectiveStorage()).toMatchObject({ ok: true, value: { keyPrefix: `shops/acme-shop/workspaces/${shop.tenantId}` } });
  });

  it('sees an upload that lands after the switch was requested and before storage resolution is held back', async () => {
    const w = await world();
    const shop = await w.workspace({ ownStorage: true });
    const sources = w.deps.workspaceStorageSources;
    const uploadLandsFirst: typeof sources = {
      read: sources.read,
      change: async (tenantId, input) => {
        w.objects.add(`${tenantId}-bucket//image-asset-candidates/${tenantId}/`);
        return sources.change(tenantId, input);
      },
    };
    expect(await switchOrganizationWorkspaceStorageSource(w.octx, {
      organizationId: w.org, tenantId: shop.tenantId, group: STORAGE_CONFIG_GROUP, source: 'organization', subfolder: null,
    }, { ...w.deps, workspaceStorageSources: uploadLandsFirst }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stored_objects_present' } } });
    expect(await database.db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, shop.tenantId))).toEqual([]);
    expect(await shop.effectiveStorage()).toEqual(ok(workspaceConnection(shop.tenantId)));
  });

  it('answers busy instead of switching under a transaction that already resolved the storage', async () => {
    const w = await world();
    const shop = await w.workspace({ ownStorage: true });
    const impatient = { ...w.deps, workspaceStorageSources: createWorkspaceStorageSourceRepository(database.db, crypto, { fenceWaitMs: 200 }) };
    const inherit = () => switchOrganizationWorkspaceStorageSource(w.octx, {
      organizationId: w.org, tenantId: shop.tenantId, group: STORAGE_CONFIG_GROUP, source: 'organization', subfolder: null,
    }, impatient);
    await database.db.transaction(async (tx) => {
      expect(await createEffectiveTenantConfigReader(tx).findStorageInEffect(shop.tenantId)).toEqual({ source: 'workspace' });
      expect(await inherit()).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
      expect(await database.db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, shop.tenantId))).toEqual([]);
    });
    expect(await inherit()).toEqual(ok({ changed: true }));
  });

  it('refuses the organization source without a usable organization storage', async () => {
    const unconfigured = await world({ configured: false });
    const shop = await unconfigured.workspace();
    expect(await shop.inherit(null)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_storage_unconfigured' } } });

    const broken = await world({ configured: false });
    await database.db.insert(organizationSecrets).values({
      id: `${broken.org}-storage`, organizationId: broken.org, key: 's3.configuration',
      ...crypto.encrypt(JSON.stringify({ ...organizationConnection, rootPrefix: '../other' })), maskedPreview: '••••', updatedAt: at,
    });
    const other = await broken.workspace();
    expect(await other.inherit(null)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_storage_unconfigured' } } });
    expect(await database.db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, other.tenantId))).toEqual([]);
  });

  it('never lets an organization reach a workspace of another organization or an unlinked one', async () => {
    const mine = await world();
    const theirs = await world();
    const foreign = await theirs.workspace({ ownStorage: true });
    const unlinked = await mine.workspace({ linked: false });
    for (const tenantId of [foreign.tenantId, unlinked.tenantId]) {
      expect(await switchOrganizationWorkspaceStorageSource(mine.octx, {
        organizationId: mine.org, tenantId, group: STORAGE_CONFIG_GROUP, source: 'organization', subfolder: null, objectsCopied: true,
      }, mine.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(await mine.deps.workspaceStorageSources.change(tenantId, {
        organizationId: mine.org,
        expected: { source: 'workspace', subfolder: null },
        target: { source: 'organization', subfolder: null },
        storedObjectsCheck: null,
        actor: { side: 'organization', userId: mine.orgOwner },
        organizationAudit: { id: `${tenantId}-o`, kind: 'config_source.changed', actorUserId: mine.orgOwner, actorEmail: 'owner@example.test', actorKeyId: null, subjectTenantId: tenantId, subjectUserId: null, at },
        tenantAudit: { id: `${tenantId}-t`, kind: 'config_source.changed', actorUserId: mine.orgOwner, actorEmail: 'owner@example.test', subjectMemberId: null, at },
      })).toEqual({ status: 'not_in_organization' });
    }
    expect(mine.listings).toEqual([]);
    expect(await database.db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, foreign.tenantId))).toEqual([]);
    expect(await foreign.effectiveStorage()).toEqual(ok(workspaceConnection(foreign.tenantId)));
  });

  it('re-checks ownership, suspension and the expected source inside the transaction', async () => {
    const w = await world();
    const shop = await w.workspace();
    const change = (overrides: { userId?: string; side?: 'organization' | 'workspace'; expected?: 'organization' | 'workspace'; id: string }) =>
      w.deps.workspaceStorageSources.change(shop.tenantId, {
        organizationId: overrides.side === 'workspace' ? null : w.org,
        expected: { source: overrides.expected ?? 'workspace', subfolder: null },
        target: overrides.side === 'workspace' ? { source: 'workspace', subfolder: null } : { source: 'organization', subfolder: null },
        storedObjectsCheck: null,
        actor: { side: overrides.side ?? 'organization', userId: overrides.userId ?? w.orgOwner },
        organizationAudit: { id: `${overrides.id}-o`, kind: 'config_source.changed', actorUserId: w.orgOwner, actorEmail: 'owner@example.test', actorKeyId: null, subjectTenantId: shop.tenantId, subjectUserId: null, at },
        tenantAudit: { id: `${overrides.id}-t`, kind: 'config_source.changed', actorUserId: w.orgOwner, actorEmail: 'owner@example.test', subjectMemberId: null, at },
      });
    expect(await change({ id: `${shop.tenantId}-admin`, userId: `${w.org}-admin` })).toEqual({ status: 'organization_owner_required' });
    expect(await change({ id: `${shop.tenantId}-stale`, expected: 'organization' })).toEqual({ status: 'configuration_changed' });
    expect(await change({ id: `${shop.tenantId}-first` })).toEqual({ status: 'changed' });
    expect(await change({ id: `${shop.tenantId}-org-owner`, side: 'workspace', expected: 'organization' })).toEqual({ status: 'workspace_owner_required' });
    expect(await change({ id: `${shop.tenantId}-restale`, side: 'workspace', userId: shop.owner })).toEqual({ status: 'configuration_changed' });

    await database.db.update(organizations).set({ status: 'suspended' }).where(eq(organizations.id, w.org));
    expect(await change({ id: `${shop.tenantId}-suspended`, expected: 'organization' })).toEqual({ status: 'organization_suspended' });
    expect(await shop.effectiveStorage()).toMatchObject({ ok: true, value: { keyPrefix: `shops/workspaces/${shop.tenantId}` } });
    expect(await change({ id: `${shop.tenantId}-back`, side: 'workspace', userId: shop.owner, expected: 'organization' })).toEqual({ status: 'changed' });
  });

  it('rejects an unsafe subfolder at the database even when the application is bypassed', async () => {
    const w = await world();
    const shop = await w.workspace();
    const row = { tenantId: shop.tenantId, source: 'organization', updatedAt: at, updatedByUserId: w.orgOwner } as const;
    for (const subfolder of ['../other', 'a/../b', '/acme', 'acme/', 'workspaces', 'shops/Workspaces/ws-1', 'a b', 'a/b/c/d/e', 'x'.repeat(64), 'https://example.test']) {
      await expect(database.db.insert(tenantConfigSources).values({ ...row, configGroup: 'storage', subfolder })).rejects.toThrow();
    }
    await expect(database.db.insert(tenantConfigSources).values({ ...row, configGroup: 'invoicing', subfolder: 'acme' })).rejects.toThrow();
    await database.db.insert(tenantConfigSources).values({ ...row, configGroup: 'storage', subfolder: 'acme/shop_1/v2.0' });
    expect(await shop.effectiveStorage()).toMatchObject({ ok: true, value: { keyPrefix: `shops/acme/shop_1/v2.0/workspaces/${shop.tenantId}` } });
  });

  it('stores the organization connection encrypted and audits where it is without its access keys', async () => {
    const w = await world({ configured: false });
    expect(await getOrganizationStorage(w.octx, { organizationId: w.org }, w.deps)).toEqual(ok({ connection: null, updatedAt: null, inheritingWorkspaces: 0 }));
    const location = { provider: 'aws_s3', endpoint: 'https://s3.eu-central-1.amazonaws.com', region: 'eu-central-1', bucket: 'organization-bucket', rootPrefix: 'shops' };
    expect(await configureOrganizationStorage(w.octx, { organizationId: w.org, configuration: organizationConnection }, w.deps))
      .toEqual(ok({ diagnostic, status: { connection: location, updatedAt: at, inheritingWorkspaces: 0 } }));

    const [row] = await database.db.select().from(organizationSecrets).where(eq(organizationSecrets.organizationId, w.org));
    expect(row).toMatchObject({ key: 's3.configuration', maskedPreview: '••••' });
    expect(row?.ciphertext.includes('organization-secret')).toBe(false);
    const audits = await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, w.org));
    expect(audits).toEqual([expect.objectContaining({ kind: 'storage.configured', data: { ...location, objectsCopied: false } })]);
    expect(JSON.stringify(audits).includes('organization-access')).toBe(false);
    expect(await getOrganizationStorage(w.octx, { organizationId: w.org }, w.deps)).toEqual(ok({ connection: location, updatedAt: at, inheritingWorkspaces: 0 }));
  });

  it('keeps the bucket location of an inherited storage until its objects are confirmed as copied', async () => {
    const w = await world();
    const shop = await w.workspace();
    await shop.inherit('acme-shop');
    const configure = (configuration: OrganizationStorageConfigureInput) =>
      configureOrganizationStorage(w.octx, { organizationId: w.org, configuration }, w.deps);
    const moved = { reason: 'inheriting_workspaces_present' };

    expect(await configure({ ...organizationConnection, bucket: 'another-bucket' })).toMatchObject({ ok: false, error: { code: 'conflict', details: moved } });
    expect(await configure({ ...organizationConnection, rootPrefix: null })).toMatchObject({ ok: false, error: { code: 'conflict', details: moved } });
    expect(await configure({ ...organizationConnection, endpoint: 'https://s3.eu-west-1.amazonaws.com' })).toMatchObject({ ok: false, error: { code: 'conflict', details: moved } });
    expect(await shop.effectiveStorage()).toMatchObject({ ok: true, value: { bucket: 'organization-bucket', accessKeyId: 'organization-access' } });

    expect(await configure({ ...organizationConnection, accessKeyId: 'rotated-access', secretAccessKey: 'rotated-secret' }))
      .toMatchObject({ ok: true, value: { status: { inheritingWorkspaces: 1 } } });
    expect(await shop.effectiveStorage()).toMatchObject({ ok: true, value: { accessKeyId: 'rotated-access', keyPrefix: `shops/acme-shop/workspaces/${shop.tenantId}` } });

    expect(await configure({ ...organizationConnection, bucket: 'another-bucket', objectsCopied: true })).toMatchObject({ ok: true });
    expect(await shop.effectiveStorage()).toMatchObject({ ok: true, value: { bucket: 'another-bucket', keyPrefix: `shops/acme-shop/workspaces/${shop.tenantId}` } });
  });

  it('refuses to configure the storage of a suspended organization and to delete an inherited connection', async () => {
    const suspended = await world({ status: 'suspended', configured: false });
    expect(await configureOrganizationStorage(
      { ...suspended.octx, membership: { organizationId: suspended.org, role: 'owner', organizationStatus: 'active' } },
      { organizationId: suspended.org, configuration: organizationConnection },
      suspended.deps,
    )).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await database.db.select().from(organizationSecrets).where(eq(organizationSecrets.organizationId, suspended.org))).toEqual([]);

    const w = await world();
    const shop = await w.workspace();
    await shop.inherit(null);
    expect(await deleteOrganizationSecret(w.octx, { organizationId: w.org, key: 's3.configuration' }, w.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await restoreWorkspaceStorageSource(shop.ctx, { group: STORAGE_CONFIG_GROUP, source: 'workspace' }, w.deps)).toEqual(ok({ changed: true }));
    expect(await deleteOrganizationSecret(w.octx, { organizationId: w.org, key: 's3.configuration' }, w.deps)).toEqual(ok({ key: 's3.configuration' }));
    expect(await database.db.select().from(organizationSecrets).where(and(
      eq(organizationSecrets.organizationId, w.org), eq(organizationSecrets.key, 's3.configuration'),
    ))).toEqual([]);
  });
});
