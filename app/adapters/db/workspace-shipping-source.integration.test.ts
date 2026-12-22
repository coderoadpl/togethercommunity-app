import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  ok,
  SHIPPING_CONFIG_GROUP,
  type Identity,
  type ShipxSender,
} from '#core/domain/index.js';
import type { Ctx, OrganizationCtx } from '#core/server/context.js';
import { deleteOrganizationSecret } from '#core/server/usecases/organization-secrets.js';
import { updateOrganization } from '#core/server/usecases/organizations.js';
import { configureShipx } from '#core/server/usecases/shipx.js';
import { saveShipxSender } from '#core/server/usecases/shipx-sender.js';
import {
  restoreWorkspaceShippingSource,
  switchOrganizationWorkspaceShippingSource,
} from '#core/server/usecases/workspace-shipping-source.js';

import { createEffectiveTenantSecretResolver } from '../crypto/effective-tenant-secret-resolver.js';
import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createTenantSecretResolver } from '../crypto/tenant-secret-resolver.js';
import {
  createEffectiveTenantConfigReader,
  createOrganizationRepository,
  createOrganizationSecretRepository,
} from './organizations.js';
import { createTenantSecretRepository } from './repositories.js';
import { createShipxSettingsRepository } from './shipx.js';
import { createShipxSenderStore } from './shipx-sender.js';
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
import { createWorkspaceShippingSourceRepository } from './workspace-shipping-source.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const at = '2026-12-18T12:00:00.000Z';
const crypto = createSecretCrypto(Buffer.alloc(32, 31).toString('base64'));

const orgSender: ShipxSender = {
  name: 'Holding Warehouse',
  company: 'Holding Group',
  email: 'holding-shipx@example.test',
  phone: '600111222',
  street: 'Harbour',
  buildingNumber: '4',
  city: 'Gdansk',
  postCode: '80-001',
};

const wsSender: ShipxSender = {
  name: 'Workspace Shop',
  company: null,
  email: 'workspace-shipx@example.test',
  phone: '600333444',
  street: 'Garden',
  buildingNumber: '9',
  city: 'Warsaw',
  postCode: '00-001',
};

describe('workspace shipping source repository and effective ShipX reader', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let sequence = 0;

  beforeAll(async () => {
    database = await createTestDatabase('together_shipping_switch_test', databaseUrl);
  });

  afterAll(async () => {
    await database?.close();
  });

  const harness = async (options: {
    status?: 'active' | 'suspended';
    shipxEnvironment?: 'sandbox' | 'production';
    withOrgSender?: boolean;
    withOrgSlot?: 'sandbox' | 'production' | 'both' | 'none';
    withWorkspaceShipx?: boolean;
    linked?: boolean;
  } = {}) => {
    const n = ++sequence;
    const org = `org-ship-${String(n)}`;
    const tenantId = `ws-ship-${String(n)}`;
    const orgOwner = `${org}-owner`;
    const wsOwner = `${tenantId}-owner`;
    const status = options.status ?? 'active';
    const shipxEnvironment = options.shipxEnvironment ?? 'sandbox';

    await database.db.insert(organizations).values({
      id: org,
      slug: org,
      name: `Organization ${String(n)}`,
      status,
      shipxEnvironment,
      shipxSender: options.withOrgSender === false ? null : orgSender,
      maxWorkspaces: 5,
      createdAt: at,
      updatedAt: at,
    });
    await database.db.insert(organizationMembers).values([
      { id: `${org}-m-owner`, organizationId: org, userId: orgOwner, role: 'owner', createdAt: at, createdByUserId: 'operator' },
      { id: `${org}-m-admin`, organizationId: org, userId: `${org}-admin`, role: 'admin', createdAt: at, createdByUserId: orgOwner },
    ]);
    await database.db.insert(tenants).values({
      id: tenantId,
      slug: tenantId,
      name: `Workspace ${String(n)}`,
      organizationId: options.linked === false ? null : org,
      shipxEnvironment: 'production',
      shipxSender: options.withWorkspaceShipx === false ? null : wsSender,
      shipxLockerSendingMethod: 'dispatch_order',
      shipxCourierSendingMethod: 'pop',
      createdAt: at,
    });
    await database.db.insert(tenantAdmins).values({
      id: `${tenantId}-owner-grant`,
      tenantId,
      userId: wsOwner,
      role: 'owner',
    });

    const slot = options.withOrgSlot ?? 'sandbox';
    const orgSecretEntries: Array<readonly [string, string]> = [
      ...(slot === 'sandbox' || slot === 'both' ? [
        ['shipx.sandbox.organizationId', String(9000 + n)] as const,
        ['shipx.sandbox.token', `org-sbx-token-${String(n)}`] as const,
      ] : []),
      ...(slot === 'production' || slot === 'both' ? [
        ['shipx.production.organizationId', String(8000 + n)] as const,
        ['shipx.production.token', `org-prod-token-${String(n)}`] as const,
      ] : []),
    ];
    if (orgSecretEntries.length > 0) {
      await database.db.insert(organizationSecrets).values(orgSecretEntries.map(([key, value]) => ({
        id: `${org}-${key}`,
        organizationId: org,
        key,
        ...crypto.encrypt(value),
        maskedPreview: '••••1234',
        updatedAt: at,
      })));
    }

    if (options.withWorkspaceShipx !== false) {
      const workspaceSecrets: ReadonlyArray<readonly [string, string]> = [
        ['shipx.sandbox.organizationId', `ws-sbx-id-${String(n)}`],
        ['shipx.sandbox.token', `ws-sbx-token-${String(n)}`],
        ['shipx.production.organizationId', `ws-prod-id-${String(n)}`],
        ['shipx.production.token', `ws-prod-token-${String(n)}`],
        ['shipx.organizationId', `ws-legacy-id-${String(n)}`],
        ['shipx.token', `ws-legacy-token-${String(n)}`],
        ['furgonetka.sandbox.clientId', `ws-furg-id-${String(n)}`],
        ['furgonetka.sandbox.clientSecret', `ws-furg-secret-${String(n)}`],
      ];
      await database.db.insert(tenantSecrets).values(workspaceSecrets.map(([key, value]) => ({
        id: `${tenantId}-${key}`,
        tenantId,
        key,
        ...crypto.encrypt(value),
        maskedPreview: '••••9999',
        updatedAt: at,
      })));
    }

    let next = 0;
    const ids = { nextId: () => `${tenantId}-id-${String(++next)}` };
    const clock = { nowIso: () => at };
    const deps = {
      workspaceShippingSources: createWorkspaceShippingSourceRepository(database.db, crypto),
      organizations: createOrganizationRepository(database.db),
      organizationSecrets: createOrganizationSecretRepository(database.db),
      shipxSettings: createShipxSettingsRepository(database.db),
      shipxConfig: createEffectiveTenantConfigReader(database.db),
      shipxSender: createShipxSenderStore(database.db),
      secretCrypto: crypto,
      clock,
      ids,
    };
    const octx: OrganizationCtx = {
      identity: { userId: orgOwner, email: `${orgOwner}@example.test`, emailVerified: true },
      membership: { organizationId: org, role: 'owner', organizationStatus: status },
    };
    const wsIdentity: Identity = {
      userId: wsOwner,
      email: `${wsOwner}@example.test`,
      name: wsOwner,
      emailVerified: true,
      image: null,
      tenantAccess: 'staff',
      tenantId,
      tenantSlug: tenantId,
      tenantName: tenantId,
      staffRole: 'owner',
      staffGrantSource: 'direct',
      memberId: null,
      memberDisplayName: null,
      memberBannedAt: null,
      memberDmOptOutAt: null,
      memberLanguage: null,
      memberVideoAutoplay: null,
    };
    const ctx: Ctx = { identity: wsIdentity };
    const reader = createEffectiveTenantConfigReader(database.db);
    return { n, org, tenantId, orgOwner, wsOwner, deps, octx, ctx, reader };
  };

  it('switches workspace <-> organization atomically with dual audit events and enforces readiness checks', async () => {
    const h = await harness({ shipxEnvironment: 'sandbox', withOrgSlot: 'sandbox' });
    expect(await switchOrganizationWorkspaceShippingSource(h.octx, {
      organizationId: h.org,
      tenantId: h.tenantId,
      group: SHIPPING_CONFIG_GROUP,
      source: 'organization',
    }, h.deps)).toEqual(ok({ changed: true }));

    expect(await switchOrganizationWorkspaceShippingSource(h.octx, {
      organizationId: h.org,
      tenantId: h.tenantId,
      group: SHIPPING_CONFIG_GROUP,
      source: 'organization',
    }, h.deps)).toEqual(ok({ changed: false }));

    const orgAudits = await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, h.org));
    const tenantAudits = await database.db.select().from(tenantAuditEvents).where(eq(tenantAuditEvents.tenantId, h.tenantId));
    expect(orgAudits).toEqual([expect.objectContaining({
      kind: 'config_source.changed',
      subjectTenantId: h.tenantId,
      data: { group: 'shipping_carrier', from: 'workspace', to: 'organization' },
    })]);
    expect(tenantAudits).toEqual([expect.objectContaining({
      kind: 'config_source.changed',
      reason: 'shipping_carrier:workspace->organization',
    })]);

    expect(await deleteOrganizationSecret(h.octx, { organizationId: h.org, key: 'shipx.sandbox.token' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await updateOrganization(h.octx, { organizationId: h.org, update: { shipxSender: null } }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });

    expect(await restoreWorkspaceShippingSource(h.ctx, { group: SHIPPING_CONFIG_GROUP, source: 'workspace' }, h.deps))
      .toEqual(ok({ changed: true }));
    expect(await restoreWorkspaceShippingSource(h.ctx, { group: SHIPPING_CONFIG_GROUP, source: 'workspace' }, h.deps))
      .toEqual(ok({ changed: false }));

    expect(await deleteOrganizationSecret(h.octx, { organizationId: h.org, key: 'shipx.sandbox.token' }, h.deps))
      .toEqual(ok({ key: 'shipx.sandbox.token' }));
    expect(await updateOrganization(h.octx, { organizationId: h.org, update: { shipxSender: null } }, h.deps))
      .toMatchObject({ ok: true, value: { settings: { shipxSender: null }, changed: true } });
  });

  it('refuses switching to an unconfigured, senderless, mismatched-env, legacy-only, or suspended organization', async () => {
    const missingSender = await harness({ withOrgSender: false, withOrgSlot: 'sandbox' });
    expect(await switchOrganizationWorkspaceShippingSource(missingSender.octx, {
      organizationId: missingSender.org, tenantId: missingSender.tenantId, group: SHIPPING_CONFIG_GROUP, source: 'organization',
    }, missingSender.deps)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_shipping_unconfigured' } } });

    const wrongEnv = await harness({ shipxEnvironment: 'production', withOrgSlot: 'sandbox' });
    expect(await switchOrganizationWorkspaceShippingSource(wrongEnv.octx, {
      organizationId: wrongEnv.org, tenantId: wrongEnv.tenantId, group: SHIPPING_CONFIG_GROUP, source: 'organization',
    }, wrongEnv.deps)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_shipping_unconfigured' } } });

    const legacyOnly = await harness({ shipxEnvironment: 'sandbox', withOrgSlot: 'none' });
    await database.db.insert(organizationSecrets).values([
      { id: `${legacyOnly.org}-leg-id`, organizationId: legacyOnly.org, key: 'shipx.organizationId', ...crypto.encrypt('999'), maskedPreview: '••••', updatedAt: at },
      { id: `${legacyOnly.org}-leg-tok`, organizationId: legacyOnly.org, key: 'shipx.token', ...crypto.encrypt('legacy-tok'), maskedPreview: '••••', updatedAt: at },
    ]);
    expect(await switchOrganizationWorkspaceShippingSource(legacyOnly.octx, {
      organizationId: legacyOnly.org, tenantId: legacyOnly.tenantId, group: SHIPPING_CONFIG_GROUP, source: 'organization',
    }, legacyOnly.deps)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_shipping_unconfigured' } } });

    const suspended = await harness({ status: 'suspended', withOrgSlot: 'sandbox' });
    expect(await switchOrganizationWorkspaceShippingSource(
      { ...suspended.octx, membership: { organizationId: suspended.org, role: 'owner', organizationStatus: 'active' } },
      { organizationId: suspended.org, tenantId: suspended.tenantId, group: SHIPPING_CONFIG_GROUP, source: 'organization' },
      suspended.deps,
    )).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    const nonNumericOrgId = await harness({ shipxEnvironment: 'sandbox', withOrgSlot: 'none' });
    await database.db.insert(organizationSecrets).values([
      { id: `${nonNumericOrgId.org}-bad-id`, organizationId: nonNumericOrgId.org, key: 'shipx.sandbox.organizationId', ...crypto.encrypt('not-digits'), maskedPreview: '••••', updatedAt: at },
      { id: `${nonNumericOrgId.org}-tok`, organizationId: nonNumericOrgId.org, key: 'shipx.sandbox.token', ...crypto.encrypt('valid-token'), maskedPreview: '••••', updatedAt: at },
    ]);
    expect(await switchOrganizationWorkspaceShippingSource(nonNumericOrgId.octx, {
      organizationId: nonNumericOrgId.org, tenantId: nonNumericOrgId.tenantId, group: SHIPPING_CONFIG_GROUP, source: 'organization',
    }, nonNumericOrgId.deps)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_shipping_unconfigured' } } });

    const oversizedToken = await harness({ shipxEnvironment: 'sandbox', withOrgSlot: 'none' });
    await database.db.insert(organizationSecrets).values([
      { id: `${oversizedToken.org}-id`, organizationId: oversizedToken.org, key: 'shipx.sandbox.organizationId', ...crypto.encrypt('9001'), maskedPreview: '••••', updatedAt: at },
      { id: `${oversizedToken.org}-big-tok`, organizationId: oversizedToken.org, key: 'shipx.sandbox.token', ...crypto.encrypt('t'.repeat(4001)), maskedPreview: '••••', updatedAt: at },
    ]);
    expect(await switchOrganizationWorkspaceShippingSource(oversizedToken.octx, {
      organizationId: oversizedToken.org, tenantId: oversizedToken.tenantId, group: SHIPPING_CONFIG_GROUP, source: 'organization',
    }, oversizedToken.deps)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_shipping_unconfigured' } } });

    const undecryptable = await harness({ shipxEnvironment: 'sandbox', withOrgSlot: 'none' });
    await database.db.insert(organizationSecrets).values([
      { id: `${undecryptable.org}-corrupt-id`, organizationId: undecryptable.org, key: 'shipx.sandbox.organizationId', ciphertext: 'bad', iv: 'bad', authTag: 'bad', maskedPreview: '••••', updatedAt: at },
      { id: `${undecryptable.org}-tok`, organizationId: undecryptable.org, key: 'shipx.sandbox.token', ...crypto.encrypt('valid-token'), maskedPreview: '••••', updatedAt: at },
    ]);
    expect(await switchOrganizationWorkspaceShippingSource(undecryptable.octx, {
      organizationId: undecryptable.org, tenantId: undecryptable.tenantId, group: SHIPPING_CONFIG_GROUP, source: 'organization',
    }, undecryptable.deps)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_shipping_unconfigured' } } });
  });

  it('reads effective ShipX configuration in one statement with zero mixing and keeps Furgonetka workspace-scoped', async () => {
    const h = await harness({ shipxEnvironment: 'sandbox', withOrgSlot: 'sandbox' });
    await database.db.insert(organizationSecrets).values([
      { id: `${h.org}-legacy-id`, organizationId: h.org, key: 'shipx.organizationId', ...crypto.encrypt('org-legacy-id'), maskedPreview: '••••', updatedAt: at },
      { id: `${h.org}-legacy-tok`, organizationId: h.org, key: 'shipx.token', ...crypto.encrypt('org-legacy-tok'), maskedPreview: '••••', updatedAt: at },
    ]);

    const selectSpy = vi.spyOn(database.db, 'select');
    const before = await h.reader.readShipx(h.tenantId);
    expect(selectSpy).toHaveBeenCalledTimes(1);
    selectSpy.mockRestore();

    expect(before.source).toBe('workspace');
    expect(before.sender).toEqual(wsSender);
    expect(before.legacyEnvironment).toBe('production');
    expect(before.lockerSendingMethod).toBe('dispatch_order');
    expect(before.courierSendingMethod).toBe('pop');
    expect(crypto.decrypt(before.secrets['shipx.sandbox.token'] ?? { ciphertext: '', iv: '', authTag: '' })).toEqual(ok(`ws-sbx-token-${String(h.n)}`));

    expect(await switchOrganizationWorkspaceShippingSource(h.octx, {
      organizationId: h.org, tenantId: h.tenantId, group: SHIPPING_CONFIG_GROUP, source: 'organization',
    }, h.deps)).toEqual(ok({ changed: true }));

    const selectAfter = vi.spyOn(database.db, 'select');
    const inherited = await h.reader.readShipx(h.tenantId);
    expect(selectAfter).toHaveBeenCalledTimes(1);
    selectAfter.mockRestore();

    expect(inherited.source).toBe('organization');
    expect(inherited.organizationStatus).toBe('active');
    expect(inherited.legacyEnvironment).toBeNull();
    expect(inherited.sender).toEqual(orgSender);
    expect(inherited.lockerSendingMethod).toBe('dispatch_order');
    expect(inherited.courierSendingMethod).toBe('pop');
    expect(Object.keys(inherited.secrets).toSorted()).toEqual(['shipx.sandbox.organizationId', 'shipx.sandbox.token']);
    expect(crypto.decrypt(inherited.secrets['shipx.sandbox.token'] ?? { ciphertext: '', iv: '', authTag: '' })).toEqual(ok(`org-sbx-token-${String(h.n)}`));
    expect(inherited.secrets['shipx.production.token']).toBeUndefined();
    expect(inherited.secrets['shipx.organizationId']).toBeUndefined();
    expect(inherited.secrets['shipx.token']).toBeUndefined();

    const workspaceResolver = createTenantSecretResolver(createTenantSecretRepository(database.db), crypto);
    const effectiveResolver = createEffectiveTenantSecretResolver(workspaceResolver, h.reader, crypto);
    expect(await effectiveResolver.resolve(h.tenantId, 'furgonetka.sandbox.clientId')).toEqual(ok(`ws-furg-id-${String(h.n)}`));
    expect(await effectiveResolver.resolve(h.tenantId, 'furgonetka.sandbox.clientSecret')).toEqual(ok(`ws-furg-secret-${String(h.n)}`));

    await database.db.update(organizations).set({ status: 'suspended' }).where(eq(organizations.id, h.org));
    const suspendedView = await h.reader.readShipx(h.tenantId);
    expect(suspendedView.source).toBe('organization');
    expect(suspendedView.organizationStatus).toBe('suspended');

    expect(await restoreWorkspaceShippingSource(h.ctx, { group: SHIPPING_CONFIG_GROUP, source: 'workspace' }, h.deps))
      .toEqual(ok({ changed: true }));
    const restored = await h.reader.readShipx(h.tenantId);
    expect(restored.source).toBe('workspace');
    expect(restored.sender).toEqual(wsSender);
    expect(crypto.decrypt(restored.secrets['shipx.production.token'] ?? { ciphertext: '', iv: '', authTag: '' })).toEqual(ok(`ws-prod-token-${String(h.n)}`));
  });

  it('never mixes organization and workspace ShipX values during concurrent source switches', async () => {
    const h = await harness({ shipxEnvironment: 'sandbox', withOrgSlot: 'both' });
    for (let iteration = 0; iteration < 12; iteration += 1) {
      const [snapshot] = await Promise.all([
        h.reader.readShipx(h.tenantId),
        database.db.insert(tenantConfigSources).values({
          tenantId: h.tenantId,
          configGroup: SHIPPING_CONFIG_GROUP,
          source: 'organization',
          updatedAt: at,
          updatedByUserId: h.orgOwner,
        }).onConflictDoNothing(),
      ]);
      const expectedPrefix = snapshot.source === 'organization' ? 'org-' : 'ws-';
      const expectedSender = snapshot.source === 'organization' ? orgSender : wsSender;
      expect(snapshot.sender).toEqual(expectedSender);
      const token = snapshot.secrets['shipx.sandbox.token'];
      expect(token).toBeDefined();
      const decrypted = token === undefined ? null : crypto.decrypt(token);
      expect(decrypted).toEqual(ok(`${expectedPrefix}sbx-token-${String(h.n)}`));
      await database.db.delete(tenantConfigSources).where(and(
        eq(tenantConfigSources.tenantId, h.tenantId),
        eq(tenantConfigSources.configGroup, SHIPPING_CONFIG_GROUP),
      ));
    }
  });

  it('serializes switching to organization with deleting its ShipX secret under the organization row lock', async () => {
    const h = await harness({ shipxEnvironment: 'sandbox', withOrgSlot: 'sandbox' });
    const blocker = new pg.Client({ connectionString: database.url });
    await blocker.connect();
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for no key update', [h.org]);

      const switching = switchOrganizationWorkspaceShippingSource(h.octx, {
        organizationId: h.org,
        tenantId: h.tenantId,
        group: SHIPPING_CONFIG_GROUP,
        source: 'organization',
      }, h.deps);

      await blocker.query('delete from organization_secrets where organization_id = $1 and key = $2', [h.org, 'shipx.sandbox.token']);
      await blocker.query('commit');

      expect(await switching).toMatchObject({
        ok: false,
        error: { code: 'conflict', details: { reason: 'organization_shipping_unconfigured' } },
      });
      expect(await database.db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, h.tenantId))).toEqual([]);
    } finally {
      await blocker.end();
    }
  });

  it('serializes configureShipx and saveShipxSender with switching shipping_carrier to organization under the workspace row lock', async () => {
    const h = await harness({ shipxEnvironment: 'sandbox', withOrgSlot: 'sandbox' });
    const blocker = new pg.Client({ connectionString: database.url });
    const observer = new pg.Client({ connectionString: database.url });
    await Promise.all([blocker.connect(), observer.connect()]);
    const inflight: Array<Promise<unknown>> = [];
    try {
      await blocker.query('begin');
      await blocker.query('select id from tenants where id = $1 for no key update', [h.tenantId]);

      const updatedSender: ShipxSender = { ...wsSender, name: 'Concurrent Workspace Write' };
      const writeCreds = configureShipx(h.ctx, {
        sender: updatedSender,
        sandbox: { organizationId: '7777', token: 'concurrent-token' },
      }, h.deps);
      const clearCreds = configureShipx(h.ctx, { sandbox: { clearCredentials: true } }, h.deps);
      const writeSender = saveShipxSender(h.ctx, { sender: updatedSender }, h.deps);
      const methodsOnly = configureShipx(h.ctx, { lockerSendingMethod: 'pop' }, h.deps);
      inflight.push(writeCreds, clearCreds, writeSender, methodsOnly);

      await vi.waitFor(async () => {
        const { rows } = await observer.query<{ count: number }>(
          "select count(*)::int as count from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
        );
        expect(rows[0]?.count ?? 0).toBeGreaterThanOrEqual(4);
      }, { timeout: 4_000, interval: 20 });

      await blocker.query(
        'insert into tenant_config_sources (tenant_id, config_group, source, updated_at, updated_by_user_id) values ($1, $2, $3, $4, $5)',
        [h.tenantId, SHIPPING_CONFIG_GROUP, 'organization', at, h.orgOwner],
      );
      await blocker.query('commit');

      expect(await writeCreds).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });
      expect(await clearCreds).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });
      expect(await writeSender).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });
      expect(await methodsOnly).toMatchObject({ ok: true, value: { source: 'organization', lockerSendingMethod: 'pop' } });

      const [tenantRow] = await database.db.select({
        sender: tenants.shipxSender,
        lockerSendingMethod: tenants.shipxLockerSendingMethod,
      }).from(tenants).where(eq(tenants.id, h.tenantId));
      expect(tenantRow?.sender).toEqual(wsSender);
      expect(tenantRow?.lockerSendingMethod).toBe('pop');

      const [sandboxToken] = await database.db.select().from(tenantSecrets).where(and(
        eq(tenantSecrets.tenantId, h.tenantId),
        eq(tenantSecrets.key, 'shipx.sandbox.token'),
      ));
      expect(sandboxToken).toBeDefined();
      expect(sandboxToken === undefined ? null : crypto.decrypt(sandboxToken)).toEqual(ok(`ws-sbx-token-${String(h.n)}`));
    } finally {
      await blocker.end();
      await Promise.allSettled(inflight);
      await observer.end();
    }
  });
});
