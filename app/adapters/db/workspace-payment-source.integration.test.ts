import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  err,
  ok,
  organizationAuditEventSchema,
  organizationStripeEndpointSchema,
  tenantAuditEventSchema,
  tenantConfigSourceSchema,
  validation,
  type Identity,
  type StripeMode,
} from '#core/domain/index.js';
import type { Ctx, OrganizationCtx } from '#core/server/context.js';
import type { PaymentProvider, PaymentWebhookEvent, WorkspacePaymentSourceChange } from '#core/server/ports.js';
import { createLegacyCheckoutHarness, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';
import { linkOrganizationWorkspace, unlinkOrganizationWorkspace } from '#core/server/usecases/organization-workspaces.js';
import { m2mAdoptStripeSubscription, m2mListStripeSubscriptions, type StripeSubscriptionAdoptionDeps } from '#core/server/usecases/stripe-subscription-adoption.js';
import { applyStripeWebhookDelivery } from '#core/server/usecases/stripe-webhook-delivery.js';
import { admitStripeWebhookSource, checkStripeWebhookSource, type StripeWebhookAdmission } from '#core/server/usecases/stripe-webhook-source.js';
import { restoreWorkspacePaymentSource, switchOrganizationWorkspacePaymentSource } from '#core/server/usecases/workspace-payment-source.js';

import { createSecretCrypto } from '../crypto/secret-crypto.js';
import type { Db } from './client.js';
import { createCheckoutSnapshotRepository } from './checkout-snapshots.js';
import { createOrganizationStripeRepository } from './organization-stripe.js';
import { createOrganizationWorkspaceRepository } from './organizations.js';
import * as paymentEvidence from './payment-source-evidence.js';
import { createPaymentSourceReader } from './payment-source.js';
import { createPaymentEventRejectionRepository } from './payment-event-rejections.js';
import { createMemberSubscriptionRepository, createPaymentRefundRepository, createProcessedPaymentEventRepository, createTenantSecretRepository, createTenantSecretScan } from './repositories.js';
import * as dbSchema from './schema.js';
import {
  checkoutSnapshots,
  couponCheckoutSessions,
  coupons,
  memberEvents,
  members,
  memberSubscriptions,
  orders,
  organizationAuditEvents,
  organizationMembers,
  organizationSecrets,
  organizationStripeEndpoints,
  organizations,
  paymentEventRejections,
  processedPaymentEvents,
  productGrants,
  productPrices,
  products,
  providerCustomerOwners,
  tenantAdmins,
  tenantAuditEvents,
  tenantConfigSources,
  tenantSecrets,
  tenants,
} from './schema.js';
import { createStripeWebhookSourcePort } from './stripe-webhook-source.js';
import { createStripeWebhookOwnershipReader } from './stripe-webhook-ownership.js';
import { createSubscriptionAdoptionTransaction } from './subscription-adoption.js';
import { createTestDatabase } from './test-database-name.js';
import { createWorkspacePaymentSourceRepository } from './workspace-payment-source.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const at = '2026-11-25T12:00:00.000Z';
const crypto = createSecretCrypto(Buffer.alloc(32, 29).toString('base64'));
const MODES = ['live', 'test'] as const;
const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
};
const workspaceKeys = (mode: StripeMode) => mode === 'live'
  ? { key: 'stripe.restrictedKey', webhookSecret: 'stripe.webhookSecret', endpointId: 'stripe.webhookEndpointId' } as const
  : { key: 'stripe.testRestrictedKey', webhookSecret: 'stripe.testWebhookSecret', endpointId: 'stripe.testWebhookEndpointId' } as const;

type Target = { db: Db; url: string };

describe('workspace payment source repository', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let repeatableRead: { database: Awaited<ReturnType<typeof createTestDatabase>>; pool: pg.Pool; db: Db };
  let sequence = 0;
  beforeAll(async () => {
    database = await createTestDatabase('together_payment_switch_test', databaseUrl);
    const repeatableDatabase = await createTestDatabase('together_payment_switch_rr_test', databaseUrl);
    const admin = new pg.Client({ connectionString: repeatableDatabase.url });
    await admin.connect();
    await admin.query(`ALTER DATABASE ${pg.escapeIdentifier(new URL(repeatableDatabase.url).pathname.slice(1))} SET default_transaction_isolation = 'repeatable read'`);
    await admin.end();
    const pool = new pg.Pool({ connectionString: repeatableDatabase.url });
    repeatableRead = { database: repeatableDatabase, pool, db: drizzle(pool, { schema: dbSchema }) };
  });
  afterAll(async () => {
    await repeatableRead?.pool.end();
    await repeatableRead?.database.close();
    await database?.close();
  });
  const defaultTarget = (): Target => ({ db: database.db, url: database.url });
  const targetFor = (isolation: 'database default' | 'repeatable read default'): Target =>
    isolation === 'database default' ? defaultTarget() : { db: repeatableRead.db, url: repeatableRead.database.url };

  const waiters = async (url: string): Promise<number> => {
    const observer = new pg.Client({ connectionString: url });
    await observer.connect();
    try {
      const counted = await observer.query<{ count: number }>(
        "select count(*)::int as count from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
      );
      return counted.rows[0]?.count ?? 0;
    } finally {
      await observer.end();
    }
  };
  const untilWaiting = async (url: string, count: number) => {
    await vi.waitFor(async () => { expect(await waiters(url)).toBeGreaterThanOrEqual(count); }, { timeout: 4_000, interval: 20 });
  };
  type LockWaiter = { pid: number; blockers: number[] };
  const lockQueue = async (url: string): Promise<LockWaiter[]> => {
    const observer = new pg.Client({ connectionString: url });
    await observer.connect();
    try {
      const waiting = await observer.query<LockWaiter>(
        "select pid, pg_blocking_pids(pid) as blockers from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
      );
      return waiting.rows;
    } finally {
      await observer.end();
    }
  };
  const blockersOf = (queue: LockWaiter[]) => queue.map((waiter) => waiter.blockers);
  const joinedAfter = (queue: LockWaiter[], earlier: LockWaiter[]) => queue.filter((waiter) => !earlier.some((other) => other.pid === waiter.pid));
  const holding = async (url: string, statements: (client: pg.Client) => Promise<void>) => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query('begin');
    const backend = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
    await statements(client);
    return {
      client,
      pid: backend.rows[0]?.pid ?? 0,
      commit: async () => { await client.query('commit'); await client.end(); },
      rollback: async () => { await client.query('rollback'); await client.end(); },
    };
  };

  const harness = async (target: Target = defaultTarget(), options: { lockWaitMs?: number; status?: 'active' | 'suspended' } = {}) => {
    const n = ++sequence;
    const org = `org-${n}`;
    const tenantId = `workspace-${n}`;
    const owner = `${org}-owner`;
    const workspaceOwner = `${tenantId}-owner`;
    await target.db.insert(organizations).values({ id: org, slug: org, name: `Organization ${n}`, status: options.status ?? 'active', maxWorkspaces: 5, createdAt: at, updatedAt: at });
    await target.db.insert(organizationMembers).values([
      { id: `${org}-member`, organizationId: org, userId: owner, role: 'owner', createdAt: at, createdByUserId: 'operator' },
      { id: `${org}-admin`, organizationId: org, userId: `${org}-admin`, role: 'admin', createdAt: at, createdByUserId: owner },
    ]);
    await target.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: tenantId, organizationId: org, createdAt: at });
    await target.db.insert(tenantAdmins).values({ id: `${tenantId}-grant`, tenantId, userId: workspaceOwner, role: 'owner' });
    let next = 0;
    const proofs: Array<{ restrictedKey: string; webhookEndpointId: string; webhookUrl: string; tenantId: string; mode: StripeMode }> = [];
    const payment: Pick<PaymentProvider, 'checkWorkspaceWebhookEndpoint' | 'checkOrganizationWebhookEndpoint'> = {
      checkOrganizationWebhookEndpoint: async () => ok({ accessible: true }),
      checkWorkspaceWebhookEndpoint: async (input) => { proofs.push(input); return ok({ accessible: true }); },
    };
    const repository = createWorkspacePaymentSourceRepository(target.db, options);
    const deps = {
      workspacePaymentSources: repository, payment, secretCrypto: crypto, clock: { nowIso: () => at }, ids: { nextId: () => `${tenantId}-id-${++next}` },
      appBaseUrl: 'https://app.example.test', baseDomain: 'example.test', singleTenantMode: false,
    };
    const octx: OrganizationCtx = {
      identity: { userId: owner, email: `${owner}@example.test`, emailVerified: true },
      membership: { organizationId: org, role: 'owner', organizationStatus: options.status ?? 'active' },
    };
    const identity: Identity = {
      userId: workspaceOwner, email: `${workspaceOwner}@example.test`, name: workspaceOwner, emailVerified: true, image: null,
      tenantAccess: 'staff', tenantId, tenantSlug: tenantId, tenantName: tenantId, staffRole: 'owner', staffGrantSource: 'direct',
      memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: null,
    };
    const ctx: Ctx = { identity };
    const configureOrganization = async (mode: StripeMode, key = `rk_${mode}_organization_${n}`) => {
      await target.db.insert(organizationSecrets).values({ id: `${org}-${mode}-key`, organizationId: org, key: mode === 'live' ? 'stripe.restrictedKey' : 'stripe.testRestrictedKey',
        ...crypto.encrypt(key), maskedPreview: '••••', updatedAt: at });
      await target.db.insert(organizationStripeEndpoints).values({ organizationId: org, mode, endpointId: `we_${org}_${mode}`, ...crypto.encrypt(`whsec_${org}_${mode}`),
        apiVersion: '2025-09-30.clover', updatedAt: at, updatedByUserId: owner });
    };
    const configureWorkspace = async (mode: StripeMode, key = `rk_${mode}_workspace_${n}`) => {
      const keys = workspaceKeys(mode);
      await target.db.insert(tenantSecrets).values([
        { id: `${tenantId}-${mode}-key`, tenantId, key: keys.key, ...crypto.encrypt(key), maskedPreview: '••••', updatedAt: at },
        { id: `${tenantId}-${mode}-secret`, tenantId, key: keys.webhookSecret, ...crypto.encrypt(`whsec_${tenantId}_${mode}`), maskedPreview: '••••', updatedAt: at },
        { id: `${tenantId}-${mode}-endpoint`, tenantId, key: keys.endpointId, ...crypto.encrypt(`we_${tenantId}_${mode}`), maskedPreview: '••••', updatedAt: at },
      ]);
    };
    const inherit = async (mode: StripeMode) => {
      await target.db.insert(tenantConfigSources).values({ tenantId, configGroup: `payments_${mode}`, source: 'organization', updatedAt: at, updatedByUserId: owner });
    };
    const switchTo = (source: 'organization' | 'workspace', mode: StripeMode = 'live', overrides: Partial<typeof deps> = {}) =>
      switchOrganizationWorkspacePaymentSource(octx, { organizationId: org, tenantId, group: `payments_${mode}`, source }, { ...deps, ...overrides });
    const restore = (mode: StripeMode = 'live', overrides: Partial<typeof deps> = {}) =>
      restoreWorkspacePaymentSource(ctx, { group: `payments_${mode}`, source: 'workspace' }, { ...deps, ...overrides });
    const removeOwn = async (mode: StripeMode) => {
      const keys = workspaceKeys(mode);
      await target.db.delete(tenantSecrets).where(and(eq(tenantSecrets.tenantId, tenantId), inArray(tenantSecrets.key, [keys.key, keys.webhookSecret, keys.endpointId])));
    };
    const state = async () => ({
      sources: (await target.db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, tenantId)))
        .map((row) => `${row.configGroup}:${row.source}`).sort(),
      organizationAudits: await target.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, org)),
      tenantAudits: await target.db.select().from(tenantAuditEvents).where(eq(tenantAuditEvents.tenantId, tenantId)),
    });
    return { n, org, tenantId, owner, workspaceOwner, octx, ctx, deps, repository, proofs, configureOrganization, configureWorkspace, inherit, removeOwn, switchTo, restore, state, target };
  };
  type Harness = Awaited<ReturnType<typeof harness>>;

  const conflict = (reason: string) => ({ ok: false, error: { code: 'conflict', message: expect.any(String), details: { reason } } });
  const changed = { ok: true, value: { changed: true } };
  const unchanged = { ok: true, value: { changed: false } };

  describe('reads', () => {
    it('reads both modes, the link and every evidence row of this workspace only', async () => {
      const h = await harness();
      const other = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('test');
      await h.inherit('live');
      await other.configureWorkspace('live');
      const snapshot = await h.repository.read(h.tenantId);
      expect(snapshot.workspaceSlug).toBe(h.tenantId);
      expect(snapshot.organization).toEqual({ id: h.org, slug: h.org, name: `Organization ${h.n}` });
      expect(await h.repository.readInOrganization(h.tenantId, h.org)).toEqual(snapshot);
      expect(await h.repository.readInOrganization(other.tenantId, h.org)).toBeNull();
      expect(await h.repository.readInOrganization('missing-workspace', h.org)).toBeNull();
      expect(snapshot.modes.live).toMatchObject({ source: 'organization', organizationEndpointReadable: true,
        evidence: { workspaceKey: null, workspaceWebhookSecret: null, workspaceEndpointId: null, organizationEndpoint: { endpointId: `we_${h.org}_live` } } });
      expect(snapshot.modes.test).toMatchObject({ source: 'workspace', organizationEndpointReadable: false,
        evidence: { organizationKey: null, organizationEndpoint: null } });
      expect(crypto.decrypt(snapshot.modes.test.evidence.workspaceKey ?? { ciphertext: '', iv: '', authTag: '' })).toEqual({ ok: true, value: `rk_test_workspace_${h.n}` });
      await h.target.db.update(tenants).set({ organizationId: null }).where(eq(tenants.id, other.tenantId));
      const unlinked = await h.repository.read(other.tenantId);
      expect(unlinked.organization).toBeNull();
      expect(await h.repository.readInOrganization(other.tenantId, other.org)).toBeNull();
      expect(unlinked.modes.live.evidence.organizationKey).toBeNull();
      expect(crypto.decrypt(unlinked.modes.live.evidence.workspaceKey ?? { ciphertext: '', iv: '', authTag: '' })).toEqual({ ok: true, value: `rk_live_workspace_${other.n}` });
      expect(await h.repository.read('missing-workspace')).toMatchObject({ organization: null, modes: { live: { source: 'workspace' }, test: { source: 'workspace' } } });
    });

    it('scopes webhook snapshots and fulfillment rechecks to the route organization in SQL', async () => {
      const h = await harness();
      const other = await harness();
      await other.configureOrganization('live');
      await other.configureWorkspace('live');
      const source = createStripeWebhookSourcePort(h.target.db);
      expect(await source.read(other.tenantId, 'live', other.org)).not.toBeNull();
      expect(await source.read(other.tenantId, 'live', h.org)).toBeNull();
      expect(await source.inspect(other.tenantId, 'live', (snapshot) => snapshot, h.org))
        .toEqual({ state: null, restrictedKey: null });
      const apply = vi.fn(async () => 'applied');
      expect(await source.recheckAndRun(other.tenantId, 'live', (state) => state !== null, apply, h.org))
        .toEqual({ admitted: false });
      expect(apply).not.toHaveBeenCalled();
    });

    it('reads no credentials for a workspace of another organization', async () => {
      const h = await harness();
      const other = await harness();
      await other.configureOrganization('live');
      await other.configureWorkspace('live');
      const statements: string[] = [];
      const credentialTables = ['tenant_secrets', 'organization_secrets', 'organization_stripe_endpoints'];
      const pool = new pg.Pool({ connectionString: database.url });
      try {
        const db = drizzle(pool, { schema: dbSchema, logger: { logQuery: (query) => { statements.push(query); } } });
        const repository = createWorkspacePaymentSourceRepository(db);
        expect(await repository.readInOrganization(other.tenantId, other.org)).not.toBeNull();
        for (const table of credentialTables) expect(statements.some((statement) => statement.includes(`"${table}"`))).toBe(true);
        statements.length = 0;

        expect(await repository.readInOrganization(other.tenantId, h.org)).toBeNull();
        expect(statements.some((statement) => statement.includes('"tenants"'))).toBe(true);
        expect(statements.filter((statement) => credentialTables.some((table) => statement.includes(`"${table}"`)))).toEqual([]);
      } finally {
        await pool.end();
      }
    });
  });

  it('keeps a paid checkout rejection committed when the staff outbox throws and counts the retry', async () => {
    const h = await harness();
    const { db } = h.target;
    const base = createLegacyCheckoutHarness();
    const tenant = { ...legacyTenant, id: h.tenantId, slug: h.tenantId };
    const enqueue = vi.fn(async () => { throw new Error('Outbox unavailable'); });
    const deps = {
      ...base.webhookDeps,
      tenantAccess: { listStaffForTenant: async () => [{ userId: h.workspaceOwner, email: 'owner@example.test', staffRole: 'owner' as const, language: null }] },
      emailOutbox: { ...base.webhookDeps.emailOutbox, enqueue },
      paymentEventRejections: createPaymentEventRejectionRepository(db),
    };
    const event: PaymentWebhookEvent = {
      id: 'evt_rejected_checkout', type: 'checkout.session.completed', objectId: null, mode: 'live', livemode: true,
      checkoutSession: { email: 'buyer@example.test', subscriptionId: null, paymentStatus: 'paid', metadata: {
        tenantId: h.tenantId, productId: null, priceId: null, memberEmail: null, language: null,
      } },
    };
    const source = createStripeWebhookSourcePort(db);
    const admission: StripeWebhookAdmission = { endpoint: { kind: 'workspace' }, mode: 'live', secretCrypto: crypto,
      stripeWebhookSource: { ...source, run: (tenantId, mode, operation, organizationId) => source.run(tenantId, mode, (tx) => {
        if (tx.tenantReaders === undefined) throw new Error('Missing transaction readers');
        return operation({ ...tx, emailOutbox: { ...tx.emailOutbox, enqueue },
          tenantReaders: { ...tx.tenantReaders, tenantAccess: deps.tenantAccess } });
      }, organizationId) } };
    for (const attempts of [1, 2]) {
      expect(await applyStripeWebhookDelivery(tenant, event, admission, deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
      expect(await db.select().from(paymentEventRejections).where(eq(paymentEventRejections.tenantId, tenant.id)))
        .toMatchObject([{ eventId: event.id, attempts, resolvedAt: null }]);
    }
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(base.errors).toContain(`[stripe-webhook] could not notify staff tenant=${tenant.id} event=${event.id}`);
    expect(base.errors.join(' ')).not.toContain('could not record outcome');
  });

  describe('webhook source grace', () => {
    const directions = ['workspace'] as const;
    const credentials = ['organization key', 'organization endpoint', 'workspace key', 'workspace signing secret', 'workspace endpoint id'] as const;
    const switchForGrace = async (target: 'organization' | 'workspace') => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      if (target === 'workspace') {
        await h.inherit('live');
        await h.target.db.insert(processedPaymentEvents).values({ tenantId: h.tenantId, id: 'evt_previous_account', type: 'invoice.paid', objectId: 'in_previous_account', processedAt: at });
      }
      expect(await h.switchTo(target)).toEqual(changed);
      expect((await h.state()).organizationAudits.at(-1)?.data).toMatchObject({ sameAccountProof: true });
      const endpoint = target === 'organization' ? { kind: 'workspace' as const } : { kind: 'organization' as const, organizationId: h.org };
      const stripeWebhookSource = createStripeWebhookSourcePort(h.target.db);
      const eligible = () => checkStripeWebhookSource(h.tenantId, { endpoint, mode: 'live', stripeWebhookSource, secretCrypto: crypto });
      return { ...h, eligible, stripeWebhookSource };
    };

    it.each(directions.flatMap((target) => credentials.map((part) => ({ target, part }))))(
      'ends grace when the $part changes after switching to $target', async ({ target, part }) => {
        const h = await switchForGrace(target);
        expect(await h.eligible()).toBe(true);
        if (part === 'organization key') {
          await h.target.db.update(organizationSecrets).set(crypto.encrypt('rk_live_replacement')).where(eq(organizationSecrets.organizationId, h.org));
        } else if (part === 'organization endpoint') {
          await h.target.db.update(organizationStripeEndpoints).set({ endpointId: 'we_replacement' }).where(eq(organizationStripeEndpoints.organizationId, h.org));
        } else {
          const keys = workspaceKeys('live');
          const key = part === 'workspace key' ? keys.key : part === 'workspace signing secret' ? keys.webhookSecret : keys.endpointId;
          await h.target.db.update(tenantSecrets).set(crypto.encrypt('replacement'))
            .where(and(eq(tenantSecrets.tenantId, h.tenantId), eq(tenantSecrets.key, key)));
        }
        expect(await h.eligible()).toBe(false);
      },
    );

    it.each(directions)('requires a digest when switching to %s', async (target) => {
      const h = await switchForGrace(target);
      expect(await h.eligible()).toBe(true);
      await h.target.db.update(organizationAuditEvents).set({
        data: { group: 'payments_live', to: target, sameAccountProof: true },
      }).where(eq(organizationAuditEvents.subjectTenantId, h.tenantId));
      expect(await h.eligible()).toBe(false);
    });

    it.each(['another account', 'no key'])('refuses organization grace after an unproven return with %s', async (configuration) => {
      const h = await harness();
      await h.configureOrganization('live');
      if (configuration === 'another account') await h.configureWorkspace('live', 'rk_live_other_account');
      await h.inherit('live');
      expect(await h.restore()).toEqual(changed);
      expect(h.proofs).toEqual([]);
      expect((await h.state()).organizationAudits.at(-1)?.data).toMatchObject({ sameAccountProof: false });
      expect(await checkStripeWebhookSource(h.tenantId, { endpoint: { kind: 'organization', organizationId: h.org }, mode: 'live',
        stripeWebhookSource: createStripeWebhookSourcePort(h.target.db), secretCrypto: crypto })).toBe(false);
    });

    it('admits organization grace only while the link has stayed unchanged since the switch', async () => {
      const h = await switchForGrace('workspace');
      const admission = { endpoint: { kind: 'organization' as const, organizationId: h.org }, mode: 'live' as const,
        stripeWebhookSource: h.stripeWebhookSource, secretCrypto: crypto };
      const inspect = () => admitStripeWebhookSource(h.tenantId, admission);
      expect(await inspect()).not.toBeNull();
      await h.target.db.insert(tenantAdmins).values({ id: `${h.tenantId}-organization-owner`, tenantId: h.tenantId, userId: h.owner, role: 'owner' });
      const linkDeps = { ...h.deps, organizationWorkspaces: createOrganizationWorkspaceRepository(h.target.db) };
      const selection = { organizationId: h.org, tenantId: h.tenantId };
      expect(await unlinkOrganizationWorkspace(h.octx, selection, linkDeps)).toMatchObject({ ok: true, value: { changed: true } });
      expect(await inspect()).toBeNull();
      expect(await linkOrganizationWorkspace(h.octx, selection, linkDeps)).toMatchObject({ ok: true, value: { changed: true } });
      expect(await h.eligible()).toBe(false);
      expect(await inspect()).toBeNull();
      expect(await h.switchTo('organization')).toEqual(changed);
      expect(await h.switchTo('workspace')).toEqual(changed);
      expect(await inspect()).not.toBeNull();
    });

    it.each(['a restored source with expired grace', 'an unlinked workspace'])('refuses a delivery for %s before applying or recording it', async (scenario) => {
      const h = await harness();
      const { db, url } = h.target;
      const mode = 'test';
      await h.configureOrganization(mode);
      await h.configureWorkspace(mode);
      await h.inherit(mode);
      await db.insert(tenantAdmins).values({ id: `${h.tenantId}-organization-owner`, tenantId: h.tenantId, userId: h.owner, role: 'owner' });
      if (scenario === 'an unlinked workspace') {
        await db.insert(processedPaymentEvents).values({ tenantId: h.tenantId, id: 'test:evt_before_return', type: 'invoice.paid', objectId: 'in_before_return', processedAt: at });
        expect(await h.switchTo('workspace', mode)).toEqual(changed);
        await db.delete(processedPaymentEvents).where(eq(processedPaymentEvents.tenantId, h.tenantId));
      }
      await db.insert(members).values({ id: 'buyer', tenantId: h.tenantId, userId: 'buyer', email: 'buyer@example.test', createdAt: at });
      await db.insert(products).values({ id: 'course', tenantId: h.tenantId, slug: 'course', title: 'Course', description: '', priceCents: 4900, currency: 'PLN', createdAt: at });
      await db.insert(orders).values({ id: `order-${h.n}`, tenantId: h.tenantId, memberId: 'buyer', productId: 'course', kind: 'one_time',
        status: 'paid', mode, amountCents: 4900, currency: 'PLN', provider: 'stripe', providerObjectIds: { charge: 'ch_order' }, createdAt: at });
      const event: PaymentWebhookEvent = {
        id: 'evt_refund', type: 'charge.refunded', objectId: 'ch_order', mode, livemode: false, checkoutSession: null,
        adjustment: { invoiceId: null, paymentIntentId: null, chargeId: 'ch_order', refund: { full: false, amountRefundedCents: 100, amountCents: 4900 } },
      };
      const { webhookDeps, errors } = createLegacyCheckoutHarness();
      const tenantSecrets = createTenantSecretRepository(db);
      const paymentRefunds = createPaymentRefundRepository(db);
      const eventClaims = createProcessedPaymentEventRepository(db);
      const release = vi.spyOn(eventClaims, 'release');
      const deps = { ...webhookDeps, dispatchEmail: vi.fn(), paymentRefunds, tenantSecrets, processedPaymentEvents: eventClaims,
        ids: { nextId: () => `${h.tenantId}-${webhookDeps.ids.nextId()}` },
        paymentEventRejections: createPaymentEventRejectionRepository(db),
      };
      const tenant = { ...legacyTenant, id: h.tenantId, slug: h.tenantId };
      const realSource = createStripeWebhookSourcePort(db);
      const second = new pg.Client({ connectionString: url });
      await second.connect();
      const secondDb = drizzle(second, { schema: dbSchema });
      try {
        const admission: StripeWebhookAdmission = { endpoint: { kind: 'organization', organizationId: h.org }, mode, secretCrypto: crypto,
          stripeWebhookSource: {
            ...realSource,
            inspect: async (tenantId, stripeMode, decide) => {
              const result = await realSource.inspect(tenantId, stripeMode, decide);
              expect(result).not.toBeNull();
              if (scenario === 'a restored source with expired grace') {
                const prior = new Date(Date.parse(await paymentEvidence.paymentDatabaseTime(secondDb)) - 61 * 60_000).toISOString();
                const databaseTime = vi.spyOn(paymentEvidence, 'paymentDatabaseTime').mockResolvedValueOnce(prior);
                try {
                  expect(await h.switchTo('workspace', mode, { workspacePaymentSources: createWorkspacePaymentSourceRepository(secondDb) })).toEqual(changed);
                } finally {
                  databaseTime.mockRestore();
                }
              } else {
                const selection = { organizationId: h.org, tenantId: h.tenantId };
                const linkDeps = { ...h.deps, organizationWorkspaces: createOrganizationWorkspaceRepository(secondDb) };
                expect(await unlinkOrganizationWorkspace(h.octx, selection, linkDeps)).toMatchObject(changed);
              }
              return result;
            },
          },
        };
        const ignored = ok({ received: true, processed: false });
        expect(await applyStripeWebhookDelivery(tenant, event, admission, deps)).toEqual(ignored);
        expect(await applyStripeWebhookDelivery(tenant, event, { ...admission, stripeWebhookSource: realSource }, deps)).toEqual(ignored);
        if (scenario === 'an unlinked workspace') expect(release).not.toHaveBeenCalled();
        else expect(release).toHaveBeenCalledExactlyOnceWith(tenant.id, `test:${event.id}`, expect.any(String));
        const refusals = await db.select().from(paymentEventRejections).where(eq(paymentEventRejections.tenantId, tenant.id));
        if (scenario === 'an unlinked workspace') expect(refusals).toEqual([]);
        else expect(refusals).toMatchObject([{ eventId: event.id, attempts: 2, resolvedAt: null }]);
        expect(await db.select().from(processedPaymentEvents).where(eq(processedPaymentEvents.tenantId, tenant.id))).toEqual([]);
        expect(await paymentRefunds.findOrderByProviderObjectIds(tenant.id, { charge: 'ch_order' }, mode)).toMatchObject({ status: 'paid' });
        expect(await tenantSecrets.findByKey(tenant.id, 'stripe.testLastEventAt')).toBeNull();
        expect(deps.dispatchEmail).not.toHaveBeenCalled();
        expect(errors).toEqual(Array.from({ length: 2 }, () => `[organization-stripe-webhook] inactive-source tenant=${tenant.id} mode=test event=${event.id} type=${event.type}`));
      } finally {
        await second.end();
      }
    });

    it.each([
      { scenario: 'applies a delivery on the own route when the workspace is unlinked after admission', failSettlement: false, route: 'workspace' as const },
      { scenario: 'returns the settlement error on the own route when the workspace is unlinked after admission', failSettlement: true, route: 'workspace' as const },
      { scenario: 'preserves a settlement error when the organization link disappears after cancellation', failSettlement: true, route: 'organization' as const },
    ])('$scenario', async ({ failSettlement, route }) => {
      const h = await harness();
      const { db, url } = h.target;
      const mode = 'test';
      await h.configureWorkspace(mode);
      await db.insert(tenantAdmins).values({ id: `${h.tenantId}-organization-owner`, tenantId: h.tenantId, userId: h.owner, role: 'owner' });
      await db.insert(members).values({ id: 'buyer', tenantId: h.tenantId, userId: 'buyer', email: 'buyer@example.test', createdAt: at });
      await db.insert(products).values({ id: 'course', tenantId: h.tenantId, slug: 'course', title: 'Course', description: '', priceCents: 4900, currency: 'PLN', createdAt: at });
      if (route === 'organization') { await h.configureOrganization(mode); await h.inherit(mode); }
      await db.insert(productPrices).values({ id: `${h.tenantId}-price`, tenantId: h.tenantId, productId: 'course', kind: 'recurring', interval: 'month', amountCents: 4900, currency: 'PLN', createdAt: at });
      await db.insert(memberSubscriptions).values({ id: `${h.tenantId}-subscription`, tenantId: h.tenantId, memberId: 'buyer', productId: 'course', priceId: `${h.tenantId}-price`,
        provider: 'stripe', providerSubscriptionId: 'sub_order', mode, status: 'active', currentPeriodEnd: at, createdAt: at, updatedAt: at });
      await db.insert(orders).values({ id: `order-${h.n}`, tenantId: h.tenantId, memberId: 'buyer', productId: 'course', kind: 'recurring',
        status: 'paid', mode, amountCents: 4900, currency: 'PLN', provider: 'stripe', providerObjectIds: { charge: 'ch_order', invoice: 'in_order', subscription: 'sub_order' }, createdAt: at });
      const event: PaymentWebhookEvent = {
        id: 'evt_own_route_refund', type: 'charge.refunded', objectId: 'ch_order', mode, livemode: false, checkoutSession: null,
        adjustment: { invoiceId: 'in_order', paymentIntentId: null, chargeId: 'ch_order', refund: { full: true, amountRefundedCents: 4900, amountCents: 4900 } },
      };
      const { webhookDeps } = createLegacyCheckoutHarness();
      const cancelSubscription = vi.fn(async () => {
        if (route === 'organization') {
          expect(await h.switchTo('workspace', mode)).toEqual(changed);
          await unlink();
        }
        return ok({ canceled: true as const, alreadySettled: false });
      });
      const deps = { ...webhookDeps, dispatchEmail: vi.fn(), paymentRefunds: createPaymentRefundRepository(db), tenantSecrets: createTenantSecretRepository(db),
        subscriptions: createMemberSubscriptionRepository(db), payment: { ...webhookDeps.payment, cancelSubscription },
        processedPaymentEvents: createProcessedPaymentEventRepository(db),
        ids: { nextId: () => `${h.tenantId}-${webhookDeps.ids.nextId()}` },
        paymentEventRejections: createPaymentEventRejectionRepository(db),
      };
      const tenant = { ...legacyTenant, id: h.tenantId, slug: h.tenantId };
      const realSource = createStripeWebhookSourcePort(db);
      const second = new pg.Client({ connectionString: url });
      await second.connect();
      const secondDb = drizzle(second, { schema: dbSchema });
      const unlink = async () => {
        const linkDeps = { ...h.deps, organizationWorkspaces: createOrganizationWorkspaceRepository(secondDb) };
        expect(await unlinkOrganizationWorkspace(h.octx, { organizationId: h.org, tenantId: h.tenantId }, linkDeps)).toMatchObject(changed);
      };
      try {
        const admission: StripeWebhookAdmission = { endpoint: route === 'workspace' ? { kind: 'workspace' } : { kind: 'organization', organizationId: h.org }, mode, secretCrypto: crypto,
          stripeWebhookSource: {
            ...realSource,
            run: (id, stripeMode, operation, organizationId) => realSource.run(id, stripeMode, (tx) => operation({
              ...tx, paymentTransaction: { run: (settle, tenantId) => tx.paymentTransaction.run(async (repositories) => {
                const result = await settle(repositories);
                return failSettlement ? err(validation('Refund settlement unavailable')) : result;
              }, tenantId) },
            }), organizationId),
            inspect: async (tenantId, stripeMode, decide, organizationId) => {
              const result = await realSource.inspect(tenantId, stripeMode, decide, organizationId);
              expect(result).not.toBeNull();
              if (route === 'workspace') await unlink();
              return result;
            },
          },
        };
        const result = await applyStripeWebhookDelivery(tenant, event, admission, deps);
        expect(result).toEqual(failSettlement
          ? err(validation(route === 'organization' ? 'Organization webhook refused: validation' : 'Refund settlement unavailable')) : ok({ received: true, processed: true }));
        expect(cancelSubscription).toHaveBeenCalledOnce();
        expect(await deps.paymentRefunds.findOrderByProviderObjectIds(tenant.id, { charge: 'ch_order' }, mode)).toMatchObject({ status: failSettlement ? 'paid' : 'refunded' });
        expect(await db.select().from(paymentEventRejections).where(eq(paymentEventRejections.tenantId, tenant.id))).toEqual([]);
        const claims = await db.select().from(processedPaymentEvents).where(eq(processedPaymentEvents.tenantId, tenant.id));
        if (failSettlement) expect(claims).toEqual([]);
        else expect(claims).toMatchObject([{ id: `test:${event.id}`, status: 'processed' }]);
      } finally {
        await second.end();
      }
    });

    it('settles partial refunds on the own route after unlink and rolls back a failed settlement', async () => {
      for (const failSettlement of [false, true]) {
        const h = await harness();
        const { db, url } = h.target;
        const mode = 'test';
        await h.configureWorkspace(mode);
        await db.insert(tenantAdmins).values({ id: `${h.tenantId}-organization-owner`, tenantId: h.tenantId, userId: h.owner, role: 'owner' });
        await db.insert(members).values({ id: 'buyer', tenantId: h.tenantId, userId: 'buyer', email: 'buyer@example.test', createdAt: at });
        await db.insert(products).values({ id: 'course', tenantId: h.tenantId, slug: 'course', title: 'Course', description: '', priceCents: 4900, currency: 'PLN', createdAt: at });
        await db.insert(orders).values({ id: `order-${h.n}`, tenantId: h.tenantId, memberId: 'buyer', productId: 'course', kind: 'one_time',
          status: 'paid', mode, amountCents: 4900, currency: 'PLN', provider: 'stripe', providerObjectIds: { charge: 'ch_order' }, createdAt: at });
        const event: PaymentWebhookEvent = {
          id: 'evt_own_route_partial_refund', type: 'charge.refunded', objectId: 'ch_order', mode, livemode: false, checkoutSession: null,
          adjustment: { invoiceId: null, paymentIntentId: null, chargeId: 'ch_order', refund: { full: false, amountRefundedCents: 100, amountCents: 4900 } },
        };
        const { webhookDeps } = createLegacyCheckoutHarness();
        const cancelSubscription = vi.spyOn(webhookDeps.payment, 'cancelSubscription');
        const deps = { ...webhookDeps, dispatchEmail: vi.fn(), paymentRefunds: createPaymentRefundRepository(db), tenantSecrets: createTenantSecretRepository(db),
          processedPaymentEvents: createProcessedPaymentEventRepository(db),
          ids: { nextId: () => `${h.tenantId}-${webhookDeps.ids.nextId()}` },
          paymentEventRejections: createPaymentEventRejectionRepository(db),
        };
        const tenant = { ...legacyTenant, id: h.tenantId, slug: h.tenantId };
        const realSource = createStripeWebhookSourcePort(db);
        const second = new pg.Client({ connectionString: url });
        await second.connect();
        const secondDb = drizzle(second, { schema: dbSchema });
        try {
          const admission: StripeWebhookAdmission = { endpoint: { kind: 'workspace' }, mode, secretCrypto: crypto,
            stripeWebhookSource: {
              ...realSource,
              run: (id, stripeMode, operation, organizationId) => realSource.run(id, stripeMode, (tx) => operation({
                ...tx, paymentTransaction: { run: (settle, tenantId) => tx.paymentTransaction.run(async (repositories) => {
                  const result = await settle(repositories);
                  return failSettlement ? err(validation('Refund settlement unavailable')) : result;
                }, tenantId) },
              }), organizationId),
              recheckAndRun: (id, stripeMode, admits, operation, organizationId) => realSource.recheckAndRun(id, stripeMode, admits, (tx) => operation({
                ...tx, paymentTransaction: { run: (settle, tenantId) => tx.paymentTransaction.run(async (repositories) => {
                  const result = await settle(repositories);
                  return failSettlement ? err(validation('Refund settlement unavailable')) : result;
                }, tenantId) },
              }), organizationId),
              inspect: async (tenantId, stripeMode, decide, organizationId) => {
                const result = await realSource.inspect(tenantId, stripeMode, decide, organizationId);
                expect(result).not.toBeNull();
                const linkDeps = { ...h.deps, organizationWorkspaces: createOrganizationWorkspaceRepository(secondDb) };
                expect(await unlinkOrganizationWorkspace(h.octx, { organizationId: h.org, tenantId: h.tenantId }, linkDeps)).toMatchObject(changed);
                return result;
              },
            },
          };
          expect(await applyStripeWebhookDelivery(tenant, event, admission, deps)).toEqual(failSettlement
            ? err(validation('Refund settlement unavailable')) : ok({ received: true, processed: true }));
          expect(await deps.paymentRefunds.findOrderByProviderObjectIds(tenant.id, { charge: 'ch_order' }, mode))
            .toMatchObject({ status: failSettlement ? 'paid' : 'partially_refunded' });
          expect(cancelSubscription).not.toHaveBeenCalled();
          expect(await db.select().from(paymentEventRejections).where(eq(paymentEventRejections.tenantId, tenant.id))).toEqual([]);
          const claims = await db.select().from(processedPaymentEvents).where(eq(processedPaymentEvents.tenantId, tenant.id));
          if (failSettlement) expect(claims).toEqual([]);
          else expect(claims).toMatchObject([{ id: `test:${event.id}`, status: 'processed' }]);
        } finally {
          await second.end();
        }
      }
    });

    it.each([false, true])('closes a consumed subscription refusal, retrying a failed resolution: %s', async (failResolve) => {
      const h = await harness();
      const { db } = h.target;
      await h.configureWorkspace('live');
      await db.insert(members).values({ id: 'buyer', tenantId: h.tenantId, userId: 'buyer', email: 'buyer@example.test', createdAt: at });
      await db.insert(products).values({ id: 'course', tenantId: h.tenantId, slug: 'course', title: 'Course', description: '', priceCents: 4900, currency: 'PLN', createdAt: at });
      await db.insert(productPrices).values({ id: `${h.tenantId}-price`, tenantId: h.tenantId, productId: 'course', kind: 'recurring', interval: 'month', amountCents: 4900, currency: 'PLN', createdAt: at });
      await db.insert(memberSubscriptions).values({ id: `${h.tenantId}-subscription`, tenantId: h.tenantId, memberId: 'buyer', productId: 'course', priceId: `${h.tenantId}-price`,
        provider: 'stripe', providerSubscriptionId: `sub_${h.n}`, mode: 'live', status: 'active', currentPeriodEnd: at, createdAt: at, updatedAt: at });
      const event: PaymentWebhookEvent = { id: 'evt_stale', type: 'customer.subscription.updated', objectId: `sub_${h.n}`,
        createdAt: '2026-11-24T12:00:00.000Z', mode: 'live', livemode: true, checkoutSession: null };
      const repository = createPaymentEventRejectionRepository(db);
      await repository.recordSourceRefusal(h.tenantId, { eventId: event.id, eventType: event.type, checkoutSessionId: null,
        reasonCode: 'conflict', reasonMessage: 'Payment event in live mode arrived on a route that is not the active payment source', seenAt: at }, 'live');
      const { webhookDeps } = createLegacyCheckoutHarness();
      const deps = { ...webhookDeps, subscriptions: createMemberSubscriptionRepository(db), stripeWebhookOwnership: createStripeWebhookOwnershipReader(db),
        paymentRefunds: createPaymentRefundRepository(db), paymentEventRejections: repository, tenantSecrets: createTenantSecretRepository(db),
        processedPaymentEvents: createProcessedPaymentEventRepository(db), ids: { nextId: () => `${h.tenantId}-${webhookDeps.ids.nextId()}` } };
      const source = createStripeWebhookSourcePort(db);
      let refuseResolution = failResolve;
      const admission: StripeWebhookAdmission = { endpoint: { kind: 'workspace' }, mode: 'live', secretCrypto: crypto, stripeWebhookSource: {
        ...source, run: (id, mode, action, organizationId) => source.run(id, mode, (tx) => action({ ...tx, paymentEventRejections: {
          ...tx.paymentEventRejections, resolve: async (...args) => {
            if (refuseResolution) { refuseResolution = false; throw new Error('Storage unavailable'); }
            await tx.paymentEventRejections.resolve(...args);
          },
        } }), organizationId),
      } };
      const tenant = { ...legacyTenant, id: h.tenantId, slug: h.tenantId };
      expect(await applyStripeWebhookDelivery(tenant, event, admission, deps)).toEqual(ok({ received: true, processed: false }));
      if (failResolve) {
        expect(await repository.listUnresolved(tenant.id, 10)).toHaveLength(1);
        expect(await applyStripeWebhookDelivery(tenant, event, admission, deps)).toEqual(ok({ received: true, processed: false }));
      }
      expect(await repository.listUnresolved(tenant.id, 10)).toEqual([]);
    });

    it('selects the switch of the currently linked organization', async () => {
      const h = await switchForGrace('workspace');
      const other = await harness();
      const [audit] = (await h.state()).organizationAudits;
      if (audit === undefined) throw new Error('Missing switch audit fixture');
      await h.target.db.insert(organizationAuditEvents).values({ ...audit, organizationId: other.org, id: 'later-audit',
        at: new Date(Date.parse(audit.at) + 60_000).toISOString(), data: { group: 'payments_live', to: 'workspace', sameAccountProof: true },
      });
      expect(await h.stripeWebhookSource.read(h.tenantId, 'live')).toMatchObject({ latestSwitch: { id: audit.id, organizationId: h.org } });
      expect(await h.eligible()).toBe(true);
    });

    it('strictly orders two switches at the same database millisecond', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      const databaseTime = vi.spyOn(paymentEvidence, 'paymentDatabaseTime').mockResolvedValue(at);
      try {
        expect(await h.switchTo('organization')).toEqual(changed);
        expect(await h.switchTo('workspace')).toEqual(changed);
      } finally {
        databaseTime.mockRestore();
      }
      const { organizationAudits, tenantAudits } = await h.state();
      const expected = [at, '2026-11-25T12:00:00.001Z'];
      expect(organizationAudits.map((row) => row.at).sort()).toEqual(expected);
      expect(tenantAudits.map((row) => row.at).sort()).toEqual(expected);
      expect(await createStripeWebhookSourcePort(h.target.db).read(h.tenantId, 'live')).toMatchObject({
        latestSwitch: { at: expected[1], change: { to: 'workspace' } },
      });
    });
  });

  describe('switching to the organization', () => {
    it('switches an empty workspace in both directions without provider proof and repeats without writing', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      expect(await h.switchTo('organization')).toEqual(changed);
      expect(h.proofs).toEqual([]);
      const after = await h.state();
      expect(after.sources).toEqual(['payments_live:organization']);
      expect(after.organizationAudits[0]?.data['credentialDigest']).toMatch(/^[0-9a-f]{64}$/);
      expect(after.organizationAudits.map((row) => organizationAuditEventSchema.parse(row))).toEqual([expect.objectContaining({
        kind: 'config_source.changed', actorUserId: h.owner, subjectTenantId: h.tenantId, actorKeyId: null,
        data: { group: 'payments_live', from: 'workspace', to: 'organization', sameAccountProof: false },
      })]);
      expect(after.tenantAudits.map((row) => tenantAuditEventSchema.parse({ ...row, subjectLabel: null }))).toEqual([expect.objectContaining({
        kind: 'config_source.changed', actorUserId: h.owner, reason: 'payments_live:workspace->organization',
      })]);
      const [row] = await h.target.db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, h.tenantId));
      expect(tenantConfigSourceSchema.parse({ tenantId: row?.tenantId, group: row?.configGroup, source: row?.source, subfolder: row?.subfolder, updatedAt: row?.updatedAt, updatedByUserId: row?.updatedByUserId }))
        .toEqual({ tenantId: h.tenantId, group: 'payments_live', source: 'organization', subfolder: null, updatedAt: after.organizationAudits[0]?.at, updatedByUserId: h.owner });
      expect(after.tenantAudits[0]?.at).toBe(after.organizationAudits[0]?.at);
      expect(await h.switchTo('organization')).toEqual(unchanged);
      expect(await h.state()).toEqual(after);
      expect(await h.switchTo('workspace')).toEqual(changed);
      expect(h.proofs).toEqual([]);
      expect((await h.state()).sources).toEqual([]);
      const rows = JSON.stringify(after);
      expect(rows).not.toMatch(/rk_|whsec_|we_/);
    });

    it.each([
      ['no key', async (h: Harness) => { await h.configureOrganization('live'); await h.target.db.delete(organizationSecrets).where(eq(organizationSecrets.organizationId, h.org)); }],
      ['a key of the other mode', async (h: Harness) => { await h.configureOrganization('live', 'rk_test_wrong_mode'); }],
      ['an unreadable key', async (h: Harness) => {
        await h.configureOrganization('live');
        await h.target.db.update(organizationSecrets).set({ ciphertext: 'unreadable' }).where(eq(organizationSecrets.organizationId, h.org));
      }],
      ['no endpoint', async (h: Harness) => { await h.configureOrganization('live'); await h.target.db.delete(organizationStripeEndpoints).where(eq(organizationStripeEndpoints.organizationId, h.org)); }],
      ['an unreadable endpoint secret', async (h: Harness) => {
        await h.configureOrganization('live');
        await h.target.db.update(organizationStripeEndpoints).set({ authTag: 'unreadable' }).where(eq(organizationStripeEndpoints.organizationId, h.org));
      }],
    ])('refuses an organization mode with %s and writes nothing', async (_name, arrange) => {
      const h = await harness();
      await arrange(h);
      const before = await h.state();
      expect(await h.switchTo('organization')).toEqual(conflict('organization_payments_unconfigured'));
      expect(await h.state()).toEqual(before);
      expect(h.proofs).toEqual([]);
    });

    it('requires the proof for a workspace holding its own key row, even without provider objects', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      expect(await h.switchTo('organization')).toEqual(changed);
      expect(h.proofs.map((proof) => proof.restrictedKey)).toEqual([`rk_live_organization_${h.n}`, `rk_live_workspace_${h.n}`]);
      expect(h.proofs.every((proof) => proof.webhookEndpointId === `we_${h.tenantId}_live` && proof.tenantId === h.tenantId && proof.mode === 'live'
        && proof.webhookUrl === `https://${h.tenantId}.example.test/api/webhooks/stripe/${h.tenantId}`)).toBe(true);
      expect((await h.state()).organizationAudits.at(-1)?.data).toMatchObject({ sameAccountProof: true });
    });

    const directChange = (h: Harness, evidence: Parameters<Harness['repository']['change']>[1]['expected'], input: { source: 'organization' | 'workspace'; expectedSource: 'organization' | 'workspace' }) => {
      const audit = { actorUserId: h.owner, actorEmail: 'owner@example.test', at };
      return h.repository.change(h.tenantId, {
        organizationId: h.org, mode: 'live', ...input, actor: { side: 'organization', userId: h.owner }, expected: evidence, sameAccountProven: false,
        checkoutInFlightSince: '2026-11-25T11:00:00.000Z',
        organizationAudit: { ...audit, id: `${h.tenantId}-direct`, kind: 'config_source.changed', actorKeyId: null, subjectTenantId: h.tenantId, subjectUserId: null },
        tenantAudit: { ...audit, id: `${h.tenantId}-direct-tenant`, kind: 'config_source.changed', subjectMemberId: null },
      });
    };

    it.each([
      ['a key row', ['stripe.restrictedKey']],
      ['only a signing secret row', ['stripe.webhookSecret']],
      ['only an endpoint id row', ['stripe.webhookEndpointId']],
    ])('refuses %s without the proof inside the transaction', async (_name, kept) => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      await h.target.db.delete(tenantSecrets).where(and(eq(tenantSecrets.tenantId, h.tenantId), notInArray(tenantSecrets.key, kept)));
      const snapshot = await h.repository.read(h.tenantId);
      expect(await directChange(h, snapshot.modes.live.evidence, { source: 'organization', expectedSource: 'workspace' })).toEqual({ status: 'configuration_changed' });
      expect((await h.state()).sources).toEqual([]);
    });

    it.each([
      ['an unreadable own key', async (h: Harness) => {
        await h.configureWorkspace('live');
        await h.target.db.update(tenantSecrets).set({ ciphertext: 'unreadable' }).where(and(eq(tenantSecrets.tenantId, h.tenantId), eq(tenantSecrets.key, 'stripe.restrictedKey')));
      }],
      ['an own key without an endpoint id', async (h: Harness) => {
        await h.configureWorkspace('live');
        await h.target.db.delete(tenantSecrets).where(and(eq(tenantSecrets.tenantId, h.tenantId), eq(tenantSecrets.key, 'stripe.webhookEndpointId')));
      }],
      ['only an own signing secret', async (h: Harness) => {
        await h.configureWorkspace('live');
        await h.target.db.delete(tenantSecrets).where(and(eq(tenantSecrets.tenantId, h.tenantId), inArray(tenantSecrets.key, ['stripe.restrictedKey', 'stripe.webhookEndpointId'])));
      }],
      ['only an own endpoint id', async (h: Harness) => {
        await h.configureWorkspace('live');
        await h.target.db.delete(tenantSecrets).where(and(eq(tenantSecrets.tenantId, h.tenantId), inArray(tenantSecrets.key, ['stripe.restrictedKey', 'stripe.webhookSecret'])));
      }],
    ])('cannot prove the account with %s', async (_name, arrange) => {
      const h = await harness();
      await h.configureOrganization('live');
      await arrange(h);
      expect(await h.switchTo('organization')).toEqual(conflict('workspace_payments_unconfigured'));
      expect(h.proofs).toEqual([]);
      expect((await h.state()).sources).toEqual([]);
    });
  });

  describe('provider objects of a fresh workspace', () => {
    const member = async (h: Harness, externalCustomerIds: Record<string, string> = {}) => {
      await h.target.db.insert(members).values({ id: `${h.tenantId}-member`, tenantId: h.tenantId, userId: `${h.tenantId}-buyer`, email: 'buyer@example.test', externalCustomerIds, createdAt: at });
      return `${h.tenantId}-member`;
    };
    const product = async (h: Harness) => {
      await h.target.db.insert(products).values({ id: `${h.tenantId}-product`, tenantId: h.tenantId, slug: 'course', title: 'Course', type: 'course', published: true, description: '', priceCents: 1000, currency: 'EUR', createdAt: at });
      return `${h.tenantId}-product`;
    };
    const order = (provider: 'stripe' | 'simulated', mode: StripeMode) => async (h: Harness) => {
      const memberId = await member(h);
      const productId = await product(h);
      await h.target.db.insert(orders).values({ id: `${h.tenantId}-order`, tenantId: h.tenantId, memberId, productId, kind: 'one_time', status: 'pending',
        amountCents: 1000, currency: 'EUR', provider, providerObjectIds: { checkoutSession: `cs_${h.tenantId}` }, mode, createdAt: at });
    };
    const subscription = (provider: 'stripe' | 'simulated', mode: StripeMode) => async (h: Harness) => {
      const memberId = await member(h);
      const productId = await product(h);
      await h.target.db.insert(productPrices).values({ id: `${h.tenantId}-price`, tenantId: h.tenantId, productId, kind: 'recurring', interval: 'month', amountCents: 1000, currency: 'EUR', createdAt: at });
      await h.target.db.insert(memberSubscriptions).values({ id: `${h.tenantId}-subscription`, tenantId: h.tenantId, memberId, productId, priceId: `${h.tenantId}-price`,
        provider, providerSubscriptionId: `sub_${h.tenantId}`, status: 'canceled', currentPeriodEnd: at, mode, createdAt: at, updatedAt: at });
    };
    const coupon = async (h: Harness, stripe: { stripeCouponId?: string; stripePromotionCodeId?: string } = {}) => {
      await h.target.db.insert(coupons).values({ id: `${h.tenantId}-coupon`, tenantId: h.tenantId, code: 'SAVE', kind: 'percent', value: 10,
        scope: { kind: 'all' }, appliesTo: 'both', status: 'archived', createdAt: at, ...stripe });
      return `${h.tenantId}-coupon`;
    };
    const couponSession = async (h: Harness, productId: string, providerSessionId: string) => {
      const couponId = await coupon(h);
      await h.target.db.insert(couponCheckoutSessions).values({ id: `${h.tenantId}-coupon-session`, tenantId: h.tenantId, couponId, providerSessionId,
        productId, originalCents: 1000, discountCents: 100, finalCents: 900, currency: 'EUR', startedAt: at });
    };
    const snapshot = async (h: Harness, createdAt: string, providerSessionId: string | null = null, mode: StripeMode | null = null) => {
      await h.target.db.insert(checkoutSnapshots).values({ id: `${h.tenantId}-snapshot-${providerSessionId ?? 'pending'}`,
        tenantId: h.tenantId, salesLinkId: null, lines: [], currency: 'EUR', createdAt, providerSessionId, mode });
    };
    const old = '2026-11-24T12:00:00.000Z';
    const both = ['live', 'test'] as const;
    type GuardCase = [string, (h: Harness) => Promise<void>, readonly StripeMode[], ('provider_objects_present' | 'checkout_in_progress')?];
    const cases: GuardCase[] = [
      ['a live Stripe order', order('stripe', 'live'), ['live']],
      ['a test Stripe order', order('stripe', 'test'), ['test']],
      ['a simulated order', order('simulated', 'live'), []],
      ['a canceled live Stripe subscription', subscription('stripe', 'live'), ['live']],
      ['a simulated subscription', subscription('simulated', 'live'), []],
      ['a price with a provider price id', async (h) => {
        const productId = await product(h);
        await h.target.db.insert(productPrices).values({ id: `${h.tenantId}-price`, tenantId: h.tenantId, productId, kind: 'recurring', interval: 'month',
          amountCents: 1000, currency: 'EUR', providerPriceId: 'price_remote', active: false, createdAt: at });
      }, both],
      ['an archived coupon with a provider coupon', async (h) => { await coupon(h, { stripeCouponId: 'coupon_remote' }); }, both],
      ['a coupon with only a provider promotion code', async (h) => { await coupon(h, { stripePromotionCodeId: 'promo_remote' }); }, both],
      ['a coupon checkout session with a provider session', async (h) => { await couponSession(h, await product(h), 'cs_coupon'); }, both],
      ['a coupon checkout session with a simulated prefix and no order', async (h) => {
        await couponSession(h, await product(h), `simulated_${h.tenantId}`);
      }, []],
      ['a coupon checkout session whose session id only resembles the simulated prefix', async (h) => {
        await couponSession(h, await product(h), `simulatedX${h.tenantId}`);
      }, both],
      ['an unprefixed coupon checkout session matching a simulated order in the workspace', async (h) => {
        await order('simulated', 'live')(h);
        await couponSession(h, `${h.tenantId}-product`, `cs_${h.tenantId}`);
      }, []],
      ['a claimed provider customer without a member', async (h) => {
        await h.target.db.insert(providerCustomerOwners).values({ provider: 'stripe', customerId: `cus_${h.tenantId}`, tenantId: h.tenantId, memberId: null, createdAt: at });
      }, both],
      ['a member with a stored provider customer', async (h) => { await member(h, { stripe: `cus_${h.tenantId}` }); }, both],
      ['a member with only a non-Stripe customer ID', async (h) => { await member(h, { other: 'customer_other' }); }, []],
      ['a member with an empty Stripe customer ID', async (h) => { await member(h, { stripe: '' }); }, []],
      ['a checkout snapshot without a mode and without a session', (h) => snapshot(h, at), []],
      ['a fresh session-less test checkout snapshot', (h) => snapshot(h, at, null, 'test'), ['test'], 'checkout_in_progress'],
      ['a session-less checkout snapshot at the in-flight bound', (h) => snapshot(h, '2026-11-25T11:00:00.000Z', null, 'live'), ['live'], 'checkout_in_progress'],
      ['a session-less checkout snapshot one millisecond before the bound', (h) => snapshot(h, '2026-11-25T10:59:59.999Z', null, 'live'), []],
      ['a session-less checkout snapshot after the switch instant', (h) => snapshot(h, '2026-11-25T12:00:00.001Z', null, 'live'), ['live'], 'checkout_in_progress'],
      ['an old checkout snapshot with a provider session and no mode', (h) => snapshot(h, old, 'cs_snapshot'), both],
      ['old and fresh checkout snapshots with free session ids', async (h) => {
        await snapshot(h, old, 'free_old');
        await snapshot(h, at, 'free_fresh');
      }, []],
      ['old and fresh checkout snapshots with simulated session ids', async (h) => {
        await snapshot(h, old, 'simulated_old');
        await snapshot(h, at, 'simulated_fresh');
      }, []],
      ['an old checkout snapshot whose session id only resembles the free prefix', (h) => snapshot(h, old, 'freeXold'), both],
      ['an old checkout snapshot whose session id only resembles the simulated prefix', (h) => snapshot(h, old, 'simulatedXold'), both],
      ...([['old', old], ['fresh', at]] as const).map(([age, createdAt]): GuardCase => [
        `a checkout snapshot matching a simulated order in the workspace when ${age}`, async (h) => {
          await order('simulated', 'live')(h);
          await snapshot(h, createdAt, `cs_${h.tenantId}`);
        }, [],
      ]),
      ['a provider session snapshot alongside a fresh session-less one', async (h) => {
        await snapshot(h, old, 'cs_snapshot');
        await snapshot(h, at);
      }, both],
      ['a test checkout snapshot with a session', async (h) => {
        await h.target.db.insert(checkoutSnapshots).values({ id: `${h.tenantId}-snapshot`, tenantId: h.tenantId, salesLinkId: null, lines: [], currency: 'EUR',
          mode: 'test', providerSessionId: 'cs_test_snapshot', createdAt: at });
      }, ['test']],
      ['a processed live event', async (h) => {
        await h.target.db.insert(processedPaymentEvents).values({ id: 'evt_live', tenantId: h.tenantId, type: 'invoice.paid', objectId: 'in_live', processedAt: at });
      }, ['live']],
      ['a processed test event', async (h) => {
        await h.target.db.insert(processedPaymentEvents).values({ id: 'test:evt_test', tenantId: h.tenantId, type: 'invoice.paid', objectId: 'in_test', processedAt: at });
      }, ['test']],
      ['a processed simulated event', async (h) => {
        await h.target.db.insert(processedPaymentEvents).values({ id: `sim_evt_${h.tenantId}`, tenantId: h.tenantId, type: 'checkout.session.completed',
          objectId: `sim_cs_${h.tenantId}`, processedAt: at });
      }, []],
      ['a processed live event whose id differs from the simulated prefix only in its first separator', async (h) => {
        await h.target.db.insert(processedPaymentEvents).values({ id: `simXevt_${h.tenantId}`, tenantId: h.tenantId, type: 'invoice.paid',
          objectId: `in_${h.tenantId}`, processedAt: at });
      }, ['live']],
      ['a processed live event whose id differs from the simulated prefix only in its second separator', async (h) => {
        await h.target.db.insert(processedPaymentEvents).values({ id: `sim_evtX${h.tenantId}`, tenantId: h.tenantId, type: 'invoice.paid',
          objectId: `in_${h.tenantId}`, processedAt: at });
      }, ['live']],
      ['an unresolved paid event refusal', async (h) => {
        await h.target.db.insert(paymentEventRejections).values({ tenantId: h.tenantId, eventId: 'evt_refused', eventType: 'checkout.session.completed',
          checkoutSessionId: 'cs_refused', reasonCode: 'not_found', reasonMessage: 'Refused', firstSeenAt: at, lastSeenAt: at });
      }, ['live']],
      ['a checkout consent capture of a provider session', async (h) => {
        await h.target.db.execute(sql`insert into checkout_consent_captures (id, tenant_id, capture, created_at) values (${`stripe:cs_consent_${h.tenantId}`}, ${h.tenantId}, '{}'::jsonb, ${at})`);
      }, both],
      ['an adopted subscription event', async (h) => {
        const memberId = await member(h);
        await h.target.db.insert(memberEvents).values({ id: `${h.tenantId}-event`, tenantId: h.tenantId, memberId, type: 'subscription-adopted',
          payload: { providerSubscriptionId: 'sub_adopted' }, occurredAt: at });
      }, ['live']],
    ];

    it.each(cases)('checks which modes are blocked by %s', async (_name, arrange, blocked, reason = 'provider_objects_present') => {
      const h = await harness();
      for (const mode of MODES) await h.configureOrganization(mode);
      await arrange(h);
      for (const mode of MODES) {
        const before = await h.state();
        const result = await h.switchTo('organization', mode);
        if (blocked.includes(mode)) {
          expect(result).toEqual(conflict(reason));
          expect(await h.state()).toEqual(before);
        } else {
          expect(result).toEqual(changed);
        }
      }
    });

    it.each(cases)('requires proof on restore for %s in the affected modes', async (_name, arrange, blocked, reason = 'provider_objects_present') => {
      const h = await harness();
      for (const mode of MODES) await h.inherit(mode);
      await arrange(h);
      for (const mode of MODES) {
        const result = await h.restore(mode);
        expect(result).toEqual(blocked.includes(mode)
          ? conflict(reason === 'checkout_in_progress' ? reason : 'workspace_payments_unconfigured')
          : changed);
      }
      expect(h.proofs).toEqual([]);
    });

    it('ignores a fresh session-less checkout snapshot in another workspace', async () => {
      const h = await harness();
      const other = await harness();
      await snapshot(other, at);
      for (const mode of MODES) {
        await h.configureOrganization(mode);
        expect(await h.switchTo('organization', mode)).toEqual(changed);
      }
    });

    it('counts a checkout snapshot whose session matches a simulated order of another workspace', async () => {
      const h = await harness();
      const other = await harness();
      await order('simulated', 'live')(other);
      await snapshot(h, old, `cs_${other.tenantId}`);
      for (const mode of MODES) {
        await h.configureOrganization(mode);
        expect(await h.switchTo('organization', mode)).toEqual(conflict('provider_objects_present'));
      }
    });

    it('ignores another workspace\'s provider objects', async () => {
      const h = await harness();
      const other = await harness();
      await h.configureOrganization('live');
      await order('stripe', 'live')(other);
      await other.target.db.insert(providerCustomerOwners).values({ provider: 'stripe', customerId: `cus_${other.tenantId}`, tenantId: other.tenantId, memberId: null, createdAt: at });
      expect(await h.switchTo('organization')).toEqual(changed);
    });
  });

  describe('switching back to the workspace', () => {
    it('needs the workspace configuration and the proof, from both sides, while the organization is suspended too', async () => {
      const h = await harness(defaultTarget(), { status: 'suspended' });
      await h.configureOrganization('live');
      await h.inherit('live');
      await h.target.db.insert(processedPaymentEvents).values({ tenantId: h.tenantId, id: 'evt_existing', type: 'invoice.paid', objectId: 'in_existing', processedAt: at });
      expect(await h.restore()).toEqual(conflict('workspace_payments_unconfigured'));
      await h.configureWorkspace('live');
      expect(await h.restore()).toEqual(changed);
      expect(h.proofs.map((proof) => proof.restrictedKey)).toEqual([`rk_live_organization_${h.n}`, `rk_live_workspace_${h.n}`]);
      const after = await h.state();
      expect(after.sources).toEqual([]);
      expect(after.organizationAudits.at(-1)).toMatchObject({ actorUserId: h.workspaceOwner, data: { from: 'organization', to: 'workspace', sameAccountProof: true } });
      expect(after.tenantAudits.at(-1)).toMatchObject({ actorUserId: h.workspaceOwner, reason: 'payments_live:organization->workspace' });
      expect(await h.restore()).toEqual(unchanged);
      expect(await h.state()).toEqual(after);
    });

    it('refuses an organization owner of a suspended organization and a workspace owner without a direct grant inside the transaction', async () => {
      const h = await harness(defaultTarget(), { status: 'suspended' });
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      await h.inherit('live');
      const before = await h.state();
      expect(await h.switchTo('workspace', 'live', {})).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      const activeCtx: OrganizationCtx = { ...h.octx, membership: { organizationId: h.org, role: 'owner', organizationStatus: 'active' } };
      expect(await switchOrganizationWorkspacePaymentSource(activeCtx, { organizationId: h.org, tenantId: h.tenantId, group: 'payments_live', source: 'workspace' }, h.deps))
        .toMatchObject({ ok: false, error: { code: 'forbidden' } });
      await h.target.db.delete(tenantAdmins).where(eq(tenantAdmins.tenantId, h.tenantId));
      expect(await h.restore()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      expect(await h.state()).toEqual(before);
    });

    it('refuses an organization owner who lost ownership and a workspace outside the organization', async () => {
      const h = await harness();
      const other = await harness();
      await h.configureOrganization('live');
      await h.target.db.update(organizationMembers).set({ role: 'admin' }).where(eq(organizationMembers.userId, h.owner));
      expect(await h.switchTo('organization')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      expect(await switchOrganizationWorkspacePaymentSource(h.octx, { organizationId: h.org, tenantId: other.tenantId, group: 'payments_live', source: 'organization' }, h.deps))
        .toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect((await other.state()).sources).toEqual([]);
    });
  });

  describe('the proof', () => {
    it.each([
      ['the organization key', 0],
      ['the workspace key', 1],
    ])('answers a mismatch when %s cannot reach the endpoint and unavailable when the provider refuses', async (_name, failing) => {
      for (const outcome of ['inaccessible', 'error'] as const) {
        const h = await harness();
        await h.configureOrganization('live');
        await h.configureWorkspace('live');
        let calls = 0;
        const payment: Pick<PaymentProvider, 'checkWorkspaceWebhookEndpoint' | 'checkOrganizationWebhookEndpoint'> = {
          checkOrganizationWebhookEndpoint: async () => ok({ accessible: true }),
          checkWorkspaceWebhookEndpoint: async () => {
            if (calls++ !== failing) return ok({ accessible: true });
            return outcome === 'error' ? err(validation('rk_live_private')) : ok({ accessible: false });
          },
        };
        const result = await h.switchTo('organization', 'live', { payment });
        expect(result).toEqual(outcome === 'inaccessible'
          ? conflict('provider_account_mismatch')
          : { ok: false, error: { code: 'integration_unavailable', message: 'Stripe could not be reached to confirm the account' } });
        expect(JSON.stringify(result)).not.toContain('rk_');
        expect((await h.state()).sources).toEqual([]);
      }
    });

    it.each([0, 1])('lets an unexpected rejection of proof call %i propagate and writes nothing', async (failing) => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      let calls = 0;
      const payment: Pick<PaymentProvider, 'checkWorkspaceWebhookEndpoint' | 'checkOrganizationWebhookEndpoint'> = {
        checkOrganizationWebhookEndpoint: async () => ok({ accessible: true }),
        checkWorkspaceWebhookEndpoint: async () => {
          if (calls++ !== failing) return ok({ accessible: true });
          throw new Error('adapter defect');
        },
      };
      const before = await h.state();
      await expect(h.switchTo('organization', 'live', { payment })).rejects.toThrow('adapter defect');
      expect(await h.state()).toEqual(before);
    });

    it('answers configuration_changed when a row the proof relied on changes before the transaction', async () => {
      const replacements: Array<[string, (h: Harness) => Promise<void>]> = [
        ['organization key', async (h) => { await h.target.db.update(organizationSecrets).set(crypto.encrypt(`rk_live_rotated_${h.n}`)).where(eq(organizationSecrets.organizationId, h.org)); }],
        ['organization endpoint', async (h) => { await h.target.db.update(organizationStripeEndpoints).set({ endpointId: 'we_rotated', ...crypto.encrypt('whsec_rotated') }).where(eq(organizationStripeEndpoints.organizationId, h.org)); }],
        ['workspace key', async (h) => { await h.target.db.update(tenantSecrets).set(crypto.encrypt(`rk_live_other_${h.n}`)).where(and(eq(tenantSecrets.tenantId, h.tenantId), eq(tenantSecrets.key, 'stripe.restrictedKey'))); }],
        ['workspace signing secret', async (h) => { await h.target.db.update(tenantSecrets).set(crypto.encrypt('whsec_other')).where(and(eq(tenantSecrets.tenantId, h.tenantId), eq(tenantSecrets.key, 'stripe.webhookSecret'))); }],
        ['workspace endpoint id', async (h) => { await h.target.db.update(tenantSecrets).set(crypto.encrypt('we_other')).where(and(eq(tenantSecrets.tenantId, h.tenantId), eq(tenantSecrets.key, 'stripe.webhookEndpointId'))); }],
        ['workspace signing secret deleted', async (h) => { await createTenantSecretRepository(h.target.db).delete(h.tenantId, 'stripe.webhookSecret'); }],
      ];
      for (const [, replace] of replacements) {
        for (const direction of ['organization', 'workspace'] as const) {
          const h = await harness();
          await h.configureOrganization('live');
          await h.configureWorkspace('live');
          if (direction === 'workspace') {
            await h.inherit('live');
            await h.target.db.insert(processedPaymentEvents).values({ tenantId: h.tenantId, id: 'evt_existing', type: 'invoice.paid', objectId: 'in_existing', processedAt: at });
          }
          const before = await h.state();
          const payment: Pick<PaymentProvider, 'checkWorkspaceWebhookEndpoint' | 'checkOrganizationWebhookEndpoint'> = {
          checkOrganizationWebhookEndpoint: async () => ok({ accessible: true }),
            checkWorkspaceWebhookEndpoint: async () => { await replace(h); return ok({ accessible: true }); },
          };
          expect(await h.switchTo(direction, 'live', { payment })).toEqual(conflict('configuration_changed'));
          expect(await h.state()).toEqual(before);
        }
      }
    });
  });

  describe('a snapshot that is no longer in force', () => {
    const committingFirst = (h: Harness, commit: () => Promise<void>): Partial<Harness['deps']> => ({
      workspacePaymentSources: {
        ...h.repository,
        change: async (tenantId: string, input: WorkspacePaymentSourceChange) => { await commit(); return h.repository.change(tenantId, input); },
      },
    });

    it('rechecks provider objects inside an unproven return transaction', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      await h.inherit('live');
      const before = await h.state();
      const result = await h.restore('live', committingFirst(h, async () => {
        await h.target.db.insert(processedPaymentEvents).values({ tenantId: h.tenantId, id: 'evt_before_return',
          type: 'invoice.paid', objectId: 'in_before_return', processedAt: at });
      }));
      expect(result).toEqual(conflict('provider_objects_present'));
      expect(await h.state()).toEqual(before);
    });

    it('refuses a request whose snapshot showed the organization in force after a switch back committed', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      await h.inherit('live');
      const result = await h.switchTo('organization', 'live', committingFirst(h, async () => { expect(await h.restore()).toEqual(changed); }));
      expect(result).toEqual(conflict('configuration_changed'));
      const after = await h.state();
      expect(after.sources).toEqual([]);
      expect(after.organizationAudits.map((row) => row.data)).toEqual([{ group: 'payments_live', from: 'organization', to: 'workspace', sameAccountProof: false, credentialDigest: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    });

    it('refuses a request whose snapshot showed the workspace in force after a switch to the organization committed', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      const result = await h.switchTo('workspace', 'live', committingFirst(h, async () => { expect(await h.switchTo('organization')).toEqual(changed); }));
      expect(result).toEqual(conflict('configuration_changed'));
      expect((await h.state()).sources).toEqual(['payments_live:organization']);
    });

    it('answers not found when a workspace was unlinked after the organization-scoped snapshot', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      const audit = { actorUserId: h.owner, actorEmail: 'owner@example.test', at };
      const result = await h.switchTo('organization', 'live', committingFirst(h, async () => {
        const unlink = await createOrganizationWorkspaceRepository(h.target.db).unlink(h.tenantId, {
          organizationId: h.org, actorUserId: h.owner,
          organizationAudit: { ...audit, id: `${h.tenantId}-unlink`, kind: 'workspace.unlinked', actorKeyId: null, subjectTenantId: h.tenantId, subjectUserId: null, data: {} },
          tenantAudit: { ...audit, id: `${h.tenantId}-unlink-tenant`, kind: 'organization.unlinked', subjectMemberId: null, reason: h.org },
        });
        expect(unlink).toMatchObject({ status: 'unlinked' });
      }));
      expect(result).toEqual({ ok: false, error: { code: 'not_found', message: 'Workspace not found in this organization' } });
      const after = await h.state();
      expect(after.sources).toEqual([]);
      expect(after.organizationAudits.map((row) => row.kind)).toEqual(['workspace.unlinked']);
      expect(after.tenantAudits.map((row) => row.kind)).toEqual(['organization.unlinked']);
    });

    it('never takes the fresh way on a snapshot that showed the organization in force', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.inherit('live');
      const result = await h.switchTo('organization', 'live', committingFirst(h, async () => {
        await h.configureWorkspace('live');
        expect(await h.restore()).toEqual(changed);
        await h.removeOwn('live');
      }));
      expect(result).toEqual(conflict('configuration_changed'));
      const after = await h.state();
      expect(after.sources).toEqual([]);
      expect(after.tenantAudits.map((row) => row.reason)).toEqual(['payments_live:organization->workspace']);
    });
  });

  describe('two connections', () => {
    it.each(['create', 'mark pending'] as const)('fences checkout %s until an unproven return commits and then reads the new source', async (write) => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      await h.inherit('live');
      const snapshots = createCheckoutSnapshotRepository(h.target.db);
      const snapshot = { id: `${h.tenantId}-checkout`, tenantId: h.tenantId, salesLinkId: null, lines: [], currency: 'EUR', createdAt: at };
      if (write === 'mark pending') await snapshots.create(h.tenantId, snapshot);
      const entered = deferred();
      const release = deferred();
      const client = new pg.Client({ connectionString: h.target.url });
      await client.connect();
      const db = drizzle(client, { schema: dbSchema });
      const transaction = db.transaction.bind(db);
      const pause = vi.spyOn(db, 'transaction').mockImplementation((operation, config) => transaction(async (tx) => {
        const result = await operation(tx);
        if (config?.isolationLevel === 'read committed') {
          entered.resolve();
          await release.promise;
        }
        return result;
      }, config));
      const restoring = h.restore('live', { workspacePaymentSources: createWorkspacePaymentSourceRepository(db) });
      let checkout: Promise<unknown> | undefined;
      try {
        await entered.promise;
        let committed = false;
        checkout = (write === 'create' ? snapshots.create(h.tenantId, { ...snapshot, mode: 'live' })
          : snapshots.markProviderPending(h.tenantId, snapshot.id, 'live')).then(async () => {
          committed = true;
          return createPaymentSourceReader(h.target.db, crypto).read(h.tenantId, 'live');
        });
        await untilWaiting(h.target.url, 1);
        expect(committed).toBe(false);
      } finally {
        release.resolve();
        pause.mockRestore();
      }
      try {
        expect(await restoring).toEqual(changed);
        expect(await checkout).toEqual({ source: 'workspace' });
      } finally {
        await client.end();
      }
    });

    it.each(['create', 'mark pending'] as const)('refuses an unproven return after checkout %s commits first', async (write) => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      await h.inherit('live');
      const client = new pg.Client({ connectionString: h.target.url });
      await client.connect();
      try {
        const snapshots = createCheckoutSnapshotRepository(drizzle(client, { schema: dbSchema }));
        const snapshot = { id: `${h.tenantId}-checkout`, tenantId: h.tenantId, salesLinkId: null, lines: [], currency: 'EUR', createdAt: at };
        if (write === 'create') await snapshots.create(h.tenantId, { ...snapshot, mode: 'live' });
        else {
          await snapshots.create(h.tenantId, snapshot);
          await snapshots.markProviderPending(h.tenantId, snapshot.id, 'live');
        }
        expect(await h.restore()).toEqual(conflict('checkout_in_progress'));
        expect((await h.state()).sources).toEqual(['payments_live:organization']);
      } finally {
        await client.end();
      }
    });

    it('never calls the provider when the checkout marker lock wait expires', async () => {
      const h = await harness();
      const snapshots = createCheckoutSnapshotRepository(h.target.db, { lockWaitMs: 30 });
      const id = `${h.tenantId}-pending`;
      await snapshots.create(h.tenantId, { id, tenantId: h.tenantId, salesLinkId: null, lines: [], currency: 'EUR', createdAt: at });
      const lock = await holding(h.target.url, async (client) => {
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`workspace-payment-mode:live:${h.tenantId}`]);
      });
      const provider = vi.fn(async () => undefined);
      try {
        await expect(snapshots.markProviderPending(h.tenantId, id, 'live').then(provider)).rejects.toThrow('Checkout payment source lock timed out');
        expect(provider).not.toHaveBeenCalled();
      } finally {
        await lock.rollback();
      }
    });

    it.each(['database default', 'repeatable read default'] as const)('refuses a switch that waited for an organization key rotation (%s)', async (isolation) => {
      const target = targetFor(isolation);
      const h = await harness(target);
      await h.configureOrganization('live');
      const organizationStripe = createOrganizationStripeRepository(target.db);
      const [endpointRow] = await target.db.select().from(organizationStripeEndpoints).where(eq(organizationStripeEndpoints.organizationId, h.org));
      const entered = deferred();
      const release = deferred();
      const rotation = organizationStripe.configure(h.org, {
        mode: 'live', actorUserId: h.owner, expectedEndpoint: organizationStripeEndpointSchema.parse(endpointRow), sameAccountProven: false,
        key: { id: `${h.org}-rotated`, key: 'stripe.restrictedKey', ...crypto.encrypt(`rk_live_rotated_${h.n}`), maskedPreview: '••••', updatedAt: at },
        audit: { id: `${h.org}-rotation`, kind: 'stripe.credential_configured', actorUserId: h.owner, actorEmail: 'owner@example.test', actorKeyId: null, subjectTenantId: null, subjectUserId: null, at, data: {} },
        register: async () => {
          entered.resolve();
          await release.promise;
          return ok({ organizationId: h.org, mode: 'live', endpointId: 'we_rotated', ...crypto.encrypt('whsec_rotated'), previousCiphertext: null, previousIv: null,
            previousAuthTag: null, previousExpiresAt: null, apiVersion: '2025-09-30.clover', updatedAt: at, updatedByUserId: h.owner });
        },
      });
      await entered.promise;
      const switched = h.switchTo('organization');
      await untilWaiting(target.url, 1);
      release.resolve();
      expect(await rotation).toMatchObject({ status: 'configured' });
      expect(await switched).toEqual(conflict('configuration_changed'));
      expect((await h.state()).sources).toEqual([]);
    });

    it('refuses a switch that waited for the removal of the organization mode', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      const entered = deferred();
      const release = deferred();
      const removal = createOrganizationStripeRepository(database.db).remove(h.org, {
        mode: 'live', actorUserId: h.owner,
        audit: { id: `${h.org}-removal`, kind: 'secret.deleted', actorUserId: h.owner, actorEmail: 'owner@example.test', actorKeyId: null, subjectTenantId: null, subjectUserId: null, at, data: {} },
        removeEndpoint: async () => { entered.resolve(); await release.promise; return ok(undefined); },
      });
      await entered.promise;
      const switched = h.switchTo('organization');
      await untilWaiting(database.url, 1);
      release.resolve();
      expect(await removal).toEqual({ status: 'removed' });
      expect(await switched).toEqual(conflict('configuration_changed'));
      expect((await h.state()).sources).toEqual([]);
    });

    it('refuses a switch that waited for an unlink of the workspace', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      const blocker = await holding(database.url, async (client) => { await client.query('select id from tenants where id = $1 for share', [h.tenantId]); });
      const audit = { actorUserId: h.owner, actorEmail: 'owner@example.test', at };
      const unlink = createOrganizationWorkspaceRepository(database.db).unlink(h.tenantId, {
        organizationId: h.org, actorUserId: h.owner,
        organizationAudit: { ...audit, id: `${h.tenantId}-unlink`, kind: 'workspace.unlinked', actorKeyId: null, subjectTenantId: h.tenantId, subjectUserId: null, data: {} },
        tenantAudit: { ...audit, id: `${h.tenantId}-unlink-tenant`, kind: 'organization.unlinked', subjectMemberId: null, reason: h.org },
      });
      await untilWaiting(database.url, 1);
      const switched = h.switchTo('organization');
      await untilWaiting(database.url, 2);
      await blocker.commit();
      expect(await unlink).toMatchObject({ status: 'unlinked' });
      expect(await switched).toEqual(conflict('configuration_changed'));
      expect((await h.state()).sources).toEqual([]);
    });

    it('applies only the first of two switches of the same slot', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      const blocker = await holding(database.url, async (client) => { await client.query('select id from tenants where id = $1 for share', [h.tenantId]); });
      const first = h.switchTo('organization');
      await untilWaiting(database.url, 1);
      const second = h.switchTo('organization');
      await untilWaiting(database.url, 2);
      await blocker.commit();
      expect([await first, await second]).toEqual([changed, unchanged]);
      const after = await h.state();
      expect(after.sources).toEqual(['payments_live:organization']);
      expect([after.organizationAudits.length, after.tenantAudits.length]).toEqual([1, 1]);
    });

    const awaitLockWait = async (statement: string, type: string): Promise<void> => {
      const observer = new pg.Client({ connectionString: database.url });
      await observer.connect();
      try {
        for (let attempt = 0; attempt < 1_000; attempt += 1) {
          const waiting = await observer.query<{ waiting: boolean }>(
            "select exists (select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and wait_event = $1 and query like $2) as waiting",
            [type, `%${statement}%`],
          );
          if (waiting.rows[0]?.waiting === true) return;
        }
        throw new Error('Expected a database lock wait');
      } finally {
        await observer.end();
      }
    };

    it('makes a webhook guard wait for the switch and read the committed source', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      const source = createStripeWebhookSourcePort(database.db);
      expect(await source.read(h.tenantId, 'live')).toMatchObject({ source: 'workspace' });
      const blocker = await holding(database.url, async (client) => {
        await client.query('select id from tenants where id = $1 for share', [h.tenantId]);
      });
      const switchResult = h.switchTo('organization');
      let guarded: Promise<unknown> | undefined;
      try {
        await awaitLockWait('for no key update', 'transactionid');
        guarded = source.inspect(h.tenantId, 'live', ({ state }) => state);
        await awaitLockWait('pg_advisory_xact_lock_shared', 'advisory');
      } finally {
        await blocker.commit();
      }
      expect(await switchResult).toEqual(changed);
      expect(await guarded).toMatchObject({ source: 'organization', latestSwitch: { change: { to: 'organization', sameAccountProof: false } } });
    });

    it('makes the switch wait for the open webhook guard without locking the workspace row', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      const entered = deferred();
      const commit = deferred();
      const source = createStripeWebhookSourcePort(database.db);
      const guarded = source.run(h.tenantId, 'live', async () => {
        entered.resolve();
        await commit.promise;
      });
      await Promise.race([entered.promise, guarded]);
      const switchResult = h.switchTo('organization');
      let releasedAt: string;
      try {
        await awaitLockWait('pg_advisory_xact_lock(', 'advisory');
        await database.db.update(tenants).set({ name: 'Updated workspace' }).where(eq(tenants.id, h.tenantId));
        releasedAt = await paymentEvidence.paymentDatabaseTime(database.db);
      } finally {
        commit.resolve();
      }
      await guarded;
      expect(await switchResult).toEqual(changed);
      const [audit] = (await h.state()).organizationAudits;
      expect(Date.parse(audit?.at ?? '')).toBeGreaterThanOrEqual(Date.parse(releasedAt));
    });

    it('answers configuration_changed when the slot lock is not obtained in time', async () => {
      const h = await harness(defaultTarget(), { lockWaitMs: 100 });
      await h.configureOrganization('live');
      const blocker = await holding(database.url, async (client) => {
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`organization-stripe-slot:${h.org}:live`]);
      });
      try {
        expect(await h.switchTo('organization')).toEqual(conflict('configuration_changed'));
      } finally {
        await blocker.rollback();
      }
      expect((await h.state()).sources).toEqual([]);
    });

    it('makes a switch wait for a workspace Stripe configuration that holds the workspace row and then see its rows', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      await h.inherit('live');
      const blocker = await holding(database.url, async (client) => {
        await client.query('select id from tenant_secrets where tenant_id = $1 and key = $2 for update', [h.tenantId, 'stripe.restrictedKey']);
      });
      const keys = workspaceKeys('live');
      const configured = createTenantSecretRepository(database.db).upsertMany(h.tenantId, [
        { id: 'replaced-key', tenantId: h.tenantId, key: keys.key, ...crypto.encrypt(`rk_live_replacement_${h.n}`), maskedPreview: '••••', updatedAt: at },
        { id: 'replaced-secret', tenantId: h.tenantId, key: keys.webhookSecret, ...crypto.encrypt('whsec_replacement'), maskedPreview: '••••', updatedAt: at },
        { id: 'replaced-endpoint', tenantId: h.tenantId, key: keys.endpointId, ...crypto.encrypt('we_replacement'), maskedPreview: '••••', updatedAt: at },
      ]);
      await untilWaiting(database.url, 1);
      const switched = h.restore();
      await untilWaiting(database.url, 2);
      await blocker.commit();
      expect(await configured).toHaveLength(3);
      expect(await switched).toEqual(conflict('configuration_changed'));
      expect((await h.state()).sources).toEqual(['payments_live:organization']);
    });

    it('makes a workspace Stripe configuration wait for a switch that holds the workspace row', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      const blocker = await holding(database.url, async (client) => {
        await client.query("insert into tenant_config_sources (tenant_id, config_group, source, updated_at, updated_by_user_id) values ($1, 'payments_live', 'organization', $2, 'blocker')", [h.tenantId, at]);
      });
      const switched = h.switchTo('organization');
      await untilWaiting(database.url, 1);
      const switching = await lockQueue(database.url);
      const keys = workspaceKeys('live');
      const configured = createTenantSecretRepository(database.db).upsert(h.tenantId,
        { id: 'standby-key', tenantId: h.tenantId, key: keys.key, ...crypto.encrypt(`rk_live_standby_${h.n}`), maskedPreview: '••••', updatedAt: at });
      await untilWaiting(database.url, 2);
      const queued = await lockQueue(database.url);
      await blocker.rollback();
      expect(await switched).toEqual(changed);
      expect(await configured).toMatchObject({ key: keys.key });
      expect(blockersOf(switching)).toEqual([[blocker.pid]]);
      expect(blockersOf(joinedAfter(queued, switching))).toEqual([switching.map((waiter) => waiter.pid)]);
      expect((await h.state()).sources).toEqual(['payments_live:organization']);
    });

    it('makes a switch back wait for a credential deletion that holds the workspace row and then refuses it', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      await h.inherit('live');
      const blocker = await holding(database.url, async (client) => {
        await client.query('select id from tenant_secrets where tenant_id = $1 and key = $2 for update', [h.tenantId, 'stripe.webhookSecret']);
      });
      const deleted = createTenantSecretRepository(database.db).delete(h.tenantId, 'stripe.webhookSecret');
      await untilWaiting(database.url, 1);
      const switched = h.restore();
      await untilWaiting(database.url, 2);
      await blocker.commit();
      expect(await deleted).toBe(true);
      expect(await switched).toEqual(conflict('configuration_changed'));
      expect((await h.state()).sources).toEqual(['payments_live:organization']);
    });

    it('makes a credential deletion wait for a switch back that holds the workspace row', async () => {
      const h = await harness();
      await h.configureOrganization('live');
      await h.configureWorkspace('live');
      await h.inherit('live');
      const blocker = await holding(database.url, async (client) => {
        await client.query('select tenant_id from tenant_config_sources where tenant_id = $1 for update', [h.tenantId]);
      });
      const switched = h.restore();
      await untilWaiting(database.url, 1);
      const switching = await lockQueue(database.url);
      const deleted = createTenantSecretRepository(database.db).delete(h.tenantId, 'stripe.webhookSecret');
      await untilWaiting(database.url, 2);
      const queued = await lockQueue(database.url);
      await blocker.commit();
      expect(await switched).toEqual(changed);
      expect(await deleted).toBe(true);
      expect(blockersOf(switching)).toEqual([[blocker.pid]]);
      expect(blockersOf(joinedAfter(queued, switching))).toEqual([switching.map((waiter) => waiter.pid)]);
    });

    it.each(['delete', 'deleteById', 'upsert', 'upsertMany'] as const)('lets a credential %s wait for a workspace update under a repeatable read default', async (kind) => {
      const target = targetFor('repeatable read default');
      const h = await harness(target);
      await h.configureWorkspace('live');
      const repository = createTenantSecretRepository(target.db);
      const key = 'stripe.webhookSecret';
      const id = `${h.tenantId}-live-secret`;
      const replacement = { id, tenantId: h.tenantId, key, ...crypto.encrypt('whsec_replacement'), maskedPreview: '••••', updatedAt: at } as const;
      const operations = {
        delete: () => repository.delete(h.tenantId, key),
        deleteById: () => createTenantSecretScan(target.db).deleteById(id),
        upsert: () => repository.upsert(h.tenantId, replacement),
        upsertMany: () => repository.upsertMany(h.tenantId, [replacement]),
      };
      const expected = { delete: true, deleteById: true, upsert: replacement, upsertMany: [replacement] };
      const blocker = await holding(target.url, async (client) => {
        await client.query('update tenants set content_version = content_version + 1 where id = $1', [h.tenantId]);
      });
      const operation = Promise.allSettled([operations[kind]()]);
      try {
        await untilWaiting(target.url, 1);
      } finally {
        await blocker.commit();
      }
      expect(await operation).toEqual([{ status: 'fulfilled', value: expected[kind] }]);
      expect(await repository.findByKey(h.tenantId, key)).toEqual(expected[kind] === true ? null : replacement);
    });

    const testCredentials = [
      ['stripe.testRestrictedKey', 'key', 'rk_test_replacement'],
      ['stripe.testWebhookSecret', 'secret', 'whsec_replacement'],
      ['stripe.testWebhookEndpointId', 'endpoint', 'we_replacement'],
    ] as const;
    const testCredentialOperations = (['delete', 'deleteById', 'upsert', 'upsertMany'] as const)
      .flatMap((operation) => testCredentials.map(([key, suffix, value]) => ({ operation, key, suffix, value })));

    it.each(testCredentialOperations)('waits for $operation of $key before restoring test payments', async ({ operation, key, suffix, value }) => {
      const h = await harness();
      await h.configureOrganization('test');
      await h.configureWorkspace('test');
      await h.inherit('test');
      const repository = createTenantSecretRepository(h.target.db);
      const id = `${h.tenantId}-test-${suffix}`;
      const replacement = { id, tenantId: h.tenantId, key, ...crypto.encrypt(value), maskedPreview: '••••', updatedAt: at };
      const operations = {
        delete: () => repository.delete(h.tenantId, key),
        deleteById: () => createTenantSecretScan(h.target.db).deleteById(id),
        upsert: () => repository.upsert(h.tenantId, replacement),
        upsertMany: () => repository.upsertMany(h.tenantId, [replacement]),
      };
      const expected = { delete: true, deleteById: true, upsert: replacement, upsertMany: [replacement] };
      const blocker = await holding(h.target.url, async (client) => {
        await client.query('select id from tenant_secrets where tenant_id = $1 and key = $2 for update', [h.tenantId, key]);
      });
      const mutation = Promise.allSettled([operations[operation]()]);
      let restoration: Promise<PromiseSettledResult<Awaited<ReturnType<Harness['restore']>>>[]> | undefined;
      let finished = false;
      let waited = false;
      try {
        await untilWaiting(h.target.url, 1);
        restoration = Promise.allSettled([h.restore('test').finally(() => { finished = true; })]);
        await vi.waitFor(async () => {
          if (finished) return;
          expect(await waiters(h.target.url)).toBeGreaterThanOrEqual(2);
          waited = true;
        }, { timeout: 4_000, interval: 20 });
      } finally {
        await blocker.commit();
      }
      expect(await mutation).toEqual([{ status: 'fulfilled', value: expected[operation] }]);
      expect(await restoration).toEqual([{ status: 'fulfilled', value: conflict('configuration_changed') }]);
      expect(waited).toBe(true);
      expect((await h.state()).sources).toEqual(['payments_test:organization']);
    });

    it('links to the organization with the name committed while waiting on a repeatable read database', async () => {
      const target = targetFor('repeatable read default');
      const h = await harness(target);
      await target.db.update(tenants).set({ organizationId: null }).where(eq(tenants.id, h.tenantId));
      await target.db.insert(tenantAdmins).values({ id: `${h.tenantId}-organization-owner-grant`, tenantId: h.tenantId, userId: h.owner, role: 'owner' });
      const name = 'Renamed workspace';
      const blocker = await holding(target.url, async (client) => {
        await client.query('update tenants set name = $1 where id = $2', [name, h.tenantId]);
      });
      const audit = { actorUserId: h.owner, actorEmail: 'owner@example.test', at };
      const linked = Promise.allSettled([createOrganizationWorkspaceRepository(target.db).link(h.tenantId, {
        organizationId: h.org, actorUserId: h.owner,
        organizationAudit: { ...audit, id: `${h.tenantId}-link`, kind: 'workspace.linked', actorKeyId: null, subjectTenantId: h.tenantId, subjectUserId: null, data: {} },
        tenantAudit: { ...audit, id: `${h.tenantId}-link-tenant`, kind: 'organization.linked', subjectMemberId: null, reason: h.org },
      })]);
      try {
        await untilWaiting(target.url, 1);
      } finally {
        await blocker.commit();
      }
      expect(await linked).toMatchObject([{ status: 'fulfilled', value: { status: 'linked', workspace: { id: h.tenantId, name } } }]);
      const [workspace] = await target.db.select({ organizationId: tenants.organizationId }).from(tenants).where(eq(tenants.id, h.tenantId));
      expect(workspace?.organizationId).toBe(h.org);
    });

    it.each(['unlink', 'unlinkAsWorkspaceOwner'] as const)('refuses an %s that waited for a switch on a repeatable read database', async (kind) => {
      const target = targetFor('repeatable read default');
      const h = await harness(target);
      await h.configureOrganization('live');
      const blocker = await holding(target.url, async (client) => { await client.query('select id from tenants where id = $1 for share', [h.tenantId]); });
      const switched = h.switchTo('organization');
      await untilWaiting(target.url, 1);
      const workspaces = createOrganizationWorkspaceRepository(target.db);
      const audit = { actorUserId: h.owner, actorEmail: 'owner@example.test', at };
      const organizationAudit = { ...audit, id: `${h.tenantId}-unlink`, kind: 'workspace.unlinked' as const, actorKeyId: null, subjectTenantId: h.tenantId, subjectUserId: null, data: {} };
      const tenantAudit = { ...audit, id: `${h.tenantId}-unlink-tenant`, kind: 'organization.unlinked' as const, subjectMemberId: null };
      const unlinked = kind === 'unlink'
        ? workspaces.unlink(h.tenantId, { organizationId: h.org, actorUserId: h.owner, organizationAudit, tenantAudit: { ...tenantAudit, reason: h.org } })
        : workspaces.unlinkAsWorkspaceOwner(h.tenantId, { actorUserId: h.workspaceOwner, organizationAudit: { ...organizationAudit, actorUserId: h.workspaceOwner }, tenantAudit });
      await untilWaiting(target.url, 2);
      await blocker.commit();
      expect(await switched).toEqual(changed);
      expect(await unlinked).toEqual({ status: 'config_sources_present' });
      const [workspace] = await target.db.select({ organizationId: tenants.organizationId }).from(tenants).where(eq(tenants.id, h.tenantId));
      expect(workspace?.organizationId).toBe(h.org);
      expect((await h.state()).sources).toEqual(['payments_live:organization']);
    });

    describe('subscription adoption', () => {
      const subscriptionId = 'sub_adoptionrace';
      const providerPriceId = 'price_adoption_race';
      const adoption = async (h: Harness, beforeClaim: () => Promise<void>, id = subscriptionId): Promise<StripeSubscriptionAdoptionDeps> => {
        await h.target.db.insert(members).values({ id: `${h.tenantId}-buyer`, tenantId: h.tenantId, userId: `${h.tenantId}-buyer`, email: 'buyer@example.test', createdAt: at });
        await h.target.db.insert(products).values({ id: `${h.tenantId}-product`, tenantId: h.tenantId, slug: 'course', title: 'Course', type: 'course', published: true,
          description: '', priceCents: 1000, currency: 'EUR', createdAt: at });
        const ownership = createStripeWebhookOwnershipReader(h.target.db);
        let next = 0;
        return {
          payment: { retrieveStripeSubscription: async () => ok({ id, status: 'active', currentPeriodEnd: '2026-12-25T12:00:00.000Z', cancelAtPeriodEnd: false,
            customerId: `cus_${h.tenantId}`, customerEmail: 'buyer@example.test', metadataTenantId: null,
            price: { id: providerPriceId, amountCents: 1000, currency: 'EUR', interval: 'month', intervalCount: 1 } }) },
          paymentSource: createPaymentSourceReader(h.target.db, crypto),
          stripeWebhookOwnership: { hasForeignOwner: async (tenantId, ids) => { await beforeClaim(); return ownership.hasForeignOwner(tenantId, ids); } },
          subscriptions: createMemberSubscriptionRepository(h.target.db),
          subscriptionAdoptionTransaction: createSubscriptionAdoptionTransaction(h.target.db),
          clock: { nowIso: () => at }, ids: { nextId: () => `${h.tenantId}-adoption-${++next}` },
        };
      };
      const claimed = async (h: Harness) => ({
        subscriptions: await h.target.db.select().from(memberSubscriptions).where(eq(memberSubscriptions.tenantId, h.tenantId)),
        grants: await h.target.db.select().from(productGrants).where(eq(productGrants.tenantId, h.tenantId)),
        customers: await h.target.db.select().from(providerCustomerOwners).where(eq(providerCustomerOwners.tenantId, h.tenantId)),
        prices: await h.target.db.select().from(productPrices).where(eq(productPrices.tenantId, h.tenantId)),
        events: await h.target.db.select().from(memberEvents).where(eq(memberEvents.tenantId, h.tenantId)),
      });
      const nothingClaimed = { subscriptions: [], grants: [], customers: [], prices: [], events: [] };
      const inherited = { ok: false, error: { code: 'conflict', message: expect.any(String), details: { reason: 'config_inherited' } } };

      it('lists and commits live adoption while only test payments are inherited', async () => {
        const h = await harness();
        await h.configureOrganization('test');
        await h.configureWorkspace('live');
        await h.inherit('test');
        const liveSubscriptionId = `sub_liveadoption${h.n}`;
        const deps = await adoption(h, async () => undefined, liveSubscriptionId);
        const customerId = `cus_${h.tenantId}`;
        const entry = { id: liveSubscriptionId, status: 'active', providerPriceId };
        const list = await m2mListStripeSubscriptions(h.tenantId, {}, {
          ...deps,
          payment: { ...deps.payment, listStripeSubscriptions: async () => ok({
            subscriptions: [{ ...entry, customerId, metadataTenantId: null }], nextCursor: null,
          }) },
          subscriptions: createMemberSubscriptionRepository(h.target.db),
        });
        expect(list).toEqual(ok({ subscriptions: [{ ...entry, adopted: false }], nextCursor: null }));
        const memberId = `${h.tenantId}-buyer`;
        const productId = `${h.tenantId}-product`;
        expect(await m2mAdoptStripeSubscription(h.tenantId, { subscriptionId: liveSubscriptionId, memberId, productId }, deps))
          .toMatchObject({ ok: true, value: { subscriptionCreated: true, grantCreated: true } });
        const saved = await claimed(h);
        expect(saved.subscriptions).toMatchObject([{ providerSubscriptionId: liveSubscriptionId, mode: 'live', memberId, productId }]);
        expect(saved.customers).toMatchObject([{ customerId, memberId }]);
        expect((await h.state()).sources).toEqual(['payments_test:organization']);
      });

      it('returns the invalid price error without rechecking live inheritance or committing the customer claim', async () => {
        const h = await harness();
        await h.configureOrganization('live');
        const deps = await adoption(h, async () => undefined);
        const finalLookup = vi.fn();
        const customerClaim = vi.fn();
        const subscriptionAdoptionTransaction: StripeSubscriptionAdoptionDeps['subscriptionAdoptionTransaction'] = {
          run: (tenantId, stripe, operation) => deps.subscriptionAdoptionTransaction.run(tenantId, stripe, (repositories) => operation({
            ...repositories,
            customerOwners: {
              claimStripeCustomer: async (id, claim) => {
                expect(await h.switchTo('organization')).toEqual(changed);
                const result = await repositories.customerOwners.claimStripeCustomer(id, claim);
                customerClaim(result);
                return result;
              },
            },
            configSources: {
              findInheritedSecret: (id, key) => {
                finalLookup(id, key);
                return repositories.configSources.findInheritedSecret(id, key);
              },
            },
          })),
        };
        const result = await m2mAdoptStripeSubscription(h.tenantId, {
          subscriptionId, memberId: `${h.tenantId}-buyer`, productId: `${h.tenantId}-product`, priceId: 'missing-price',
        }, { ...deps, subscriptionAdoptionTransaction });
        expect(result).toEqual({ ok: false, error: {
          code: 'validation', message: 'Price does not belong to the selected product', details: { adoptionRefusal: 'price' },
        } });
        expect(customerClaim).toHaveBeenCalledExactlyOnceWith('this-workspace');
        expect(finalLookup).not.toHaveBeenCalled();
        expect(await claimed(h)).toEqual(nothingClaimed);
        expect((await h.state()).sources).toEqual(['payments_live:organization']);
      });

      it.each(['database default', 'repeatable read default'] as const)('refuses a claim when a switch commits after the use-case checks (%s)', async (isolation) => {
        const h = await harness(targetFor(isolation));
        await h.configureOrganization('live');
        const deps = await adoption(h, async () => { expect(await h.switchTo('organization')).toEqual(changed); });
        expect(await m2mAdoptStripeSubscription(h.tenantId, { subscriptionId, memberId: `${h.tenantId}-buyer`, productId: `${h.tenantId}-product` }, deps)).toEqual(inherited);
        expect(await claimed(h)).toEqual(nothingClaimed);
      });

      it.each(['database default', 'repeatable read default'] as const)('makes a claim wait for a switch holding the workspace row and then refuses it (%s)', async (isolation) => {
        const target = targetFor(isolation);
        const h = await harness(target);
        await h.configureOrganization('live');
        let switching: Awaited<ReturnType<typeof holding>> | undefined;
        const deps = await adoption(h, async () => {
          switching = await holding(target.url, async (client) => {
            await client.query('select id from tenants where id = $1 for no key update', [h.tenantId]);
            await client.query("insert into tenant_config_sources (tenant_id, config_group, source, updated_at, updated_by_user_id) values ($1, 'payments_live', 'organization', $2, $3)",
              [h.tenantId, at, h.owner]);
          });
        });
        const claim = m2mAdoptStripeSubscription(h.tenantId, { subscriptionId, memberId: `${h.tenantId}-buyer`, productId: `${h.tenantId}-product` }, deps);
        await untilWaiting(target.url, 1);
        await switching?.commit();
        expect(await claim).toEqual(inherited);
        expect(await claimed(h)).toEqual(nothingClaimed);
      });

      it.each(['database default', 'repeatable read default'] as const)('lets a catalog writer lock the workspace while an adoption waits to import a price (%s)', async (isolation) => {
        const target = targetFor(isolation);
        const h = await harness(target);
        const deps = await adoption(h, async () => undefined);
        const productId = `${h.tenantId}-product`;
        const blocker = await holding(target.url, async (client) => {
          await client.query('select id from products where tenant_id = $1 and id = $2 for update', [h.tenantId, productId]);
        });
        const claim = Promise.allSettled([m2mAdoptStripeSubscription(h.tenantId, { subscriptionId, memberId: `${h.tenantId}-buyer`, productId }, deps)]);
        try {
          await untilWaiting(target.url, 1);
          await blocker.client.query('select id from tenants where id = $1 for no key update', [h.tenantId]);
        } catch (cause) {
          await blocker.rollback();
          await claim;
          throw cause;
        }
        await blocker.commit();
        expect(await claim).toMatchObject([{ status: 'fulfilled', value: { ok: true, value: { subscriptionCreated: true, priceCreated: true, grantCreated: true } } }]);
        expect((await claimed(h)).prices).toEqual([expect.objectContaining({ productId, imported: true })]);
      });
    });
  });
});
