import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ok, type StripeMode } from '#core/domain/index.js';
import { configureOrganizationStripe, removeOrganizationStripeMode } from '#core/server/usecases/organization-stripe.js';
import { deleteOrganizationSecret } from '#core/server/usecases/organization-secrets.js';
import type { OrganizationCtx } from '#core/server/context.js';
import type { OrganizationStripeRepository, PaymentProvider } from '#core/server/ports.js';

import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createRecordedStripeProvider } from '../payment/stripe-testing.js';
import { tenantConfigSources, tenantSecrets, tenants } from './app-schema.js';
import type { Db } from './client.js';
import { organizationAuditEvents, organizationMembers, organizationSecrets, organizationStripeEndpoints, organizations } from './organization-schema.js';
import { createOrganizationStripeRepository } from './organization-stripe.js';
import { createOrganizationSecretRepository } from './organizations.js';
import * as dbSchema from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const at = '2026-11-25T12:00:00.000Z';
const crypto = createSecretCrypto(Buffer.alloc(32, 23).toString('base64'));
const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
};

describe('organization Stripe repository', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let repeatableRead: { database: Awaited<ReturnType<typeof createTestDatabase>>; pool: pg.Pool; db: Db };
  let sequence = 0;
  beforeAll(async () => {
    database = await createTestDatabase('together_orgstripe_configuration_test', databaseUrl);
    const repeatableDatabase = await createTestDatabase('together_orgstripe_repeatable_read_test', databaseUrl);
    const admin = new pg.Client({ connectionString: repeatableDatabase.url });
    await admin.connect();
    const name = new URL(repeatableDatabase.url).pathname.slice(1);
    await admin.query(`ALTER DATABASE ${pg.escapeIdentifier(name)} SET default_transaction_isolation = 'repeatable read'`);
    await admin.end();
    const pool = new pg.Pool({ connectionString: repeatableDatabase.url });
    repeatableRead = { database: repeatableDatabase, pool, db: drizzle(pool, { schema: dbSchema }) };
  });
  afterAll(async () => {
    await repeatableRead?.pool.end();
    await repeatableRead?.database.close();
    await database?.close();
  });
  const defaultTarget = () => ({ db: database.db, url: database.url });
  const repeatableReadTarget = () => ({ db: repeatableRead.db, url: repeatableRead.database.url });

  const advisoryLocks = async (granted: boolean, url = database.url): Promise<number> => {
    const observer = new pg.Client({ connectionString: url });
    await observer.connect();
    try {
      const counted = await observer.query<{ count: number }>(
        "select count(*)::int as count from pg_locks where locktype = 'advisory' and granted = $1 and database = (select oid from pg_database where datname = current_database())",
        [granted],
      );
      return counted.rows[0]?.count ?? 0;
    } finally {
      await observer.end();
    }
  };
  const untilAdvisoryWaiter = async (url = database.url) => {
    await vi.waitFor(async () => { expect(await advisoryLocks(false, url)).toBeGreaterThan(0); }, { timeout: 4_000, interval: 20 });
  };

  const harness = async (target: { db: Db; url: string } = defaultTarget()) => {
    const org = `org-${++sequence}`;
    await target.db.insert(organizations).values({ id: org, slug: org, name: org, createdAt: at, updatedAt: at });
    await target.db.insert(organizationMembers).values({ id: `${org}-member`, organizationId: org, userId: `${org}-owner`, role: 'owner', createdAt: at, createdByUserId: 'operator' });
    let next = 0;
    let now = at;
    const removed: string[] = [];
    const registered: string[] = [];
    const created = new Map<string, string>();
    const payment: PaymentProvider = {
      probeOrganizationStripePermissions: async () => ok([{ resource: 'Webhook Endpoints', permission: 'write', status: 'ok' }]),
      configureOrganizationWebhook: async () => {
        const webhookEndpointId = `we_${org}_${++next}`;
        registered.push(webhookEndpointId);
        created.set(webhookEndpointId, now);
        return ok({ webhookEndpointId, webhookSecret: `whsec_${org}_${next}`, apiVersion: '2025-09-30.clover' });
      },
      checkOrganizationWebhookEndpoint: async () => ok({ accessible: true }),
      deleteOrganizationWebhookEndpoint: async (input) => { removed.push(input.webhookEndpointId); return ok({ deleted: true }); },
      createCheckoutSession: async () => { throw new Error('unused'); },
      expireCheckoutSession: async () => { throw new Error('unused'); },
      cancelSubscription: async () => { throw new Error('unused'); },
      verifyWebhookEvent: async () => { throw new Error('unused'); },
      test: async () => { throw new Error('unused'); },
    };
    const repository = createOrganizationStripeRepository(target.db);
    const deps = { organizationStripe: repository, payment, secretCrypto: crypto, ids: { nextId: () => `${org}-id-${++next}` }, clock: { nowIso: () => now }, appBaseUrl: 'https://platform.example.test', logger: { error: vi.fn() } };
    const ctx: OrganizationCtx = { identity: { userId: `${org}-owner`, email: 'owner@example.test', emailVerified: true }, membership: { organizationId: org, role: 'owner', organizationStatus: 'active' } };
    const configure = (mode: StripeMode = 'live', overrides: Partial<typeof deps> = {}) =>
      configureOrganizationStripe(ctx, { organizationId: org, mode, restrictedKey: `rk_${mode}_private_1234` }, { ...deps, ...overrides });
    const inherit = async (mode: StripeMode = 'live') => {
      const tenantId = `${org}-${mode}`;
      await target.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: tenantId, organizationId: org, createdAt: at });
      await target.db.insert(tenantConfigSources).values({ tenantId, configGroup: `payments_${mode}`, source: 'organization', updatedAt: at, updatedByUserId: 'owner' });
      return tenantId;
    };
    const holdNextRegistration = () => {
      const register = payment.configureOrganizationWebhook;
      if (register === undefined) throw new Error('Missing organization registration');
      const entered = deferred();
      const release = deferred();
      payment.configureOrganizationWebhook = async (value) => {
        payment.configureOrganizationWebhook = register;
        const answer = await register(value);
        entered.resolve();
        await release.promise;
        return answer;
      };
      return { entered: entered.promise, release: release.resolve };
    };
    const listCreated = () => {
      payment.listOrganizationWebhookEndpoints = async () => ok([...created]
        .filter(([webhookEndpointId]) => !removed.includes(webhookEndpointId))
        .map(([webhookEndpointId, createdAt]) => ({ webhookEndpointId, createdAt })));
    };
    const advanceMinutes = (minutes: number) => { now = new Date(Date.parse(now) + minutes * 60 * 1000).toISOString(); };
    const waiter = () => untilAdvisoryWaiter(target.url);
    return { org, ctx, deps, configure, inherit, removed, registered, created, repository, holdNextRegistration, listCreated, advanceMinutes, waiter, target };
  };

  it('isolates each organization and mode, encrypts both generations and expires the previous secret in 24 hours', async () => {
    const a = await harness();
    const b = await harness();
    await a.configure();
    await a.configure('test');
    await b.configure();
    const live = await a.repository.readMode(a.org, 'live');
    const test = await a.repository.readMode(a.org, 'test');
    const foreign = await a.repository.readMode(b.org, 'live');
    expect(live.endpoint?.organizationId).toBe(a.org);
    expect(test.endpoint?.mode).toBe('test');
    expect(foreign.endpoint?.organizationId).toBe(b.org);
    expect(await a.repository.readMode('missing', 'live')).toEqual({ key: null, endpoint: null, inherited: false });
    await a.inherit();
    await a.configure();
    const rotated = await a.repository.readMode(a.org, 'live');
    expect(rotated.endpoint?.previousCiphertext).toBe(live.endpoint?.ciphertext);
    expect(rotated.endpoint?.previousExpiresAt).toBe('2026-11-26T12:00:00.000Z');
    if (rotated.endpoint === null) throw new Error('Missing endpoint');
    expect(crypto.decrypt(rotated.endpoint)).toMatchObject({ ok: true });
    expect(JSON.stringify(rotated)).not.toMatch(/rk_live_|whsec_/);
    expect(await a.repository.readMode(a.org, 'test')).toEqual(test);
    expect(await a.repository.readMode(b.org, 'live')).toEqual(foreign);
    expect(a.removed).toEqual([live.endpoint?.endpointId]);
  });

  it('retains only the immediately previous signing secret after two proven rotations', async () => {
    const h = await harness();
    const readEndpoint = async () => {
      const { endpoint } = await h.repository.readMode(h.org, 'live');
      if (endpoint === null) throw new Error('Missing endpoint');
      return endpoint;
    };
    expect(await h.configure()).toMatchObject({ ok: true });
    const first = await readEndpoint();
    await h.inherit();
    h.advanceMinutes(5);
    expect(await h.configure()).toMatchObject({ ok: true });
    const second = await readEndpoint();
    expect(second.previousCiphertext).toBe(first.ciphertext);
    h.advanceMinutes(5);
    expect(await h.configure()).toMatchObject({ ok: true });
    const third = await readEndpoint();
    const signingSecrets = [first, second, third].map((endpoint) => {
      const secret = crypto.decrypt(endpoint);
      if (!secret.ok) throw new Error('Unreadable signing secret');
      return secret.value;
    });
    expect(new Set(signingSecrets).size).toBe(3);
    const { previousCiphertext, previousIv, previousAuthTag } = third;
    if (previousCiphertext === null || previousIv === null || previousAuthTag === null) throw new Error('Missing previous envelope');
    const previous = crypto.decrypt({ ciphertext: previousCiphertext, iv: previousIv, authTag: previousAuthTag });
    expect(previousCiphertext).not.toBe(first.ciphertext);
    expect(previous).toEqual(crypto.decrypt(second));
  });

  it('persists no plaintext key or signing secret in any row the configuration and rotations write', async () => {
    const h = await harness();
    const plaintexts = ['rk_live_private_1234', 'rk_test_private_1234', 'whsec_'];
    await h.configure();
    await h.configure('test');
    await h.configure();
    await h.inherit();
    await h.configure();
    const live = await h.repository.readMode(h.org, 'live');
    if (live.endpoint?.previousCiphertext == null || live.endpoint.previousIv === null || live.endpoint.previousAuthTag === null || live.key === null) {
      throw new Error('Expected a proven rotation with a retained previous secret');
    }
    expect(crypto.decrypt(live.key)).toEqual({ ok: true, value: 'rk_live_private_1234' });
    expect(crypto.decrypt(live.endpoint)).toMatchObject({ ok: true, value: expect.stringMatching(/^whsec_/) });
    expect(crypto.decrypt({ ciphertext: live.endpoint.previousCiphertext, iv: live.endpoint.previousIv, authTag: live.endpoint.previousAuthTag }))
      .toMatchObject({ ok: true, value: expect.stringMatching(/^whsec_/) });
    const rows = JSON.stringify([
      await database.db.select().from(organizationSecrets).where(eq(organizationSecrets.organizationId, h.org)),
      await database.db.select().from(organizationStripeEndpoints).where(eq(organizationStripeEndpoints.organizationId, h.org)),
      await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, h.org)),
    ]);
    for (const plaintext of plaintexts) expect(rows).not.toContain(plaintext);
  });

  it.each(['live', 'test'] as const)('requires dedicated removal for a configured %s slot but allows generic deletion in the other mode', async (mode) => {
    const h = await harness();
    const deps = { ...h.deps, organizationSecrets: createOrganizationSecretRepository(database.db) };
    const configuredKey = mode === 'live' ? 'stripe.restrictedKey' : 'stripe.testRestrictedKey';
    const keyOnlyMode = mode === 'live' ? 'test' : 'live';
    const key = keyOnlyMode === 'live' ? 'stripe.restrictedKey' : 'stripe.testRestrictedKey';
    const input = { organizationId: h.org, key } as const;
    expect(await h.configure(mode)).toMatchObject({ ok: true });
    const before = await h.repository.readMode(h.org, mode);
    await database.db.insert(organizationSecrets).values({ id: `${h.org}-legacy-key`, ...input, ...crypto.encrypt(`rk_${keyOnlyMode}_private_1234`), maskedPreview: '••••1234', updatedAt: at });
    expect(await deleteOrganizationSecret(h.ctx, input, deps)).toEqual({ ok: true, value: { key } });
    expect(await h.repository.readMode(h.org, keyOnlyMode)).toEqual({ key: null, endpoint: null, inherited: false });
    const auditBefore = await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, h.org));
    expect(await deleteOrganizationSecret(h.ctx, { ...input, key: configuredKey }, deps)).toEqual({ ok: false, error: { code: 'conflict', message: 'Use the dedicated organization Stripe mode removal before deleting this key' } });
    expect(await h.repository.readMode(h.org, mode)).toEqual(before);
    expect(await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, h.org))).toEqual(auditBefore);
    expect(h.removed).toEqual([]);
  });

  it('clears every previous-secret column when account continuity was not proven', async () => {
    const h = await harness();
    await h.configure();
    const initial = await h.repository.readMode(h.org, 'live');
    await h.configure();
    await h.inherit();
    const rotated = await h.repository.readMode(h.org, 'live');
    expect(rotated.endpoint?.endpointId).not.toBe(initial.endpoint?.endpointId);
    expect(rotated.endpoint).toMatchObject({ previousCiphertext: null, previousIv: null, previousAuthTag: null, previousExpiresAt: null });
    expect(rotated.inherited).toBe(true);
  });

  it('refuses removal only for workspaces linked to this organization that inherit this mode', async () => {
    const a = await harness();
    const b = await harness();
    await a.configure();
    await a.configure('test');
    await b.configure();
    await a.inherit();
    expect((await a.repository.readMode(a.org, 'live')).inherited).toBe(true);
    expect((await a.repository.readMode(a.org, 'test')).inherited).toBe(false);
    expect((await a.repository.readMode(b.org, 'live')).inherited).toBe(false);
    expect(await removeOrganizationStripeMode(a.ctx, { organizationId: a.org, mode: 'live' }, a.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(a.removed).toEqual([]);
    expect(await removeOrganizationStripeMode(a.ctx, { organizationId: a.org, mode: 'test' }, a.deps)).toEqual({ ok: true, value: { removed: true } });
    expect(await removeOrganizationStripeMode(b.ctx, { organizationId: b.org, mode: 'live' }, b.deps)).toEqual({ ok: true, value: { removed: true } });
    expect((await a.repository.readMode(a.org, 'live')).endpoint).not.toBeNull();
  });

  it.each(['suspended', 'demoted'] as const)('rechecks %s ownership inside both write transactions without registering', async (change) => {
    const h = await harness();
    await h.configure();
    if (change === 'suspended') await database.db.update(organizations).set({ status: 'suspended' }).where(eq(organizations.id, h.org));
    else await database.db.update(organizationMembers).set({ role: 'admin' }).where(eq(organizationMembers.organizationId, h.org));
    expect(await h.configure()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.registered).toHaveLength(1);
    expect(h.removed).toEqual([]);
    expect(await removeOrganizationStripeMode(h.ctx, { organizationId: h.org, mode: 'live' }, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.removed).toEqual([]);
    expect((await h.repository.readMode(h.org, 'live')).endpoint).not.toBeNull();
  });

  it('refuses a snapshot that changed after it was read without registering', async () => {
    const h = await harness();
    await h.configure();
    const before = await h.repository.readMode(h.org, 'live');
    const configure = h.repository.configure;
    h.repository.configure = async (org, input) => {
      await database.db.update(organizationStripeEndpoints).set({ updatedAt: '2026-11-25T12:30:00.000Z' })
        .where(and(eq(organizationStripeEndpoints.organizationId, org), eq(organizationStripeEndpoints.mode, 'live')));
      return configure(org, input);
    };
    expect(await h.configure()).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'configuration_changed' } } });
    expect(h.registered).toHaveLength(1);
    expect(h.removed).toEqual([]);
    expect((await h.repository.readMode(h.org, 'live')).endpoint?.endpointId).toBe(before.endpoint?.endpointId);
  });

  it('refuses an inherited mode added after the probe without registering', async () => {
    const h = await harness();
    await h.configure();
    const before = await h.repository.readMode(h.org, 'live');
    const configure = h.repository.configure;
    h.repository.configure = async (org, input) => { await h.inherit(); return configure(org, input); };
    expect(await h.configure()).toMatchObject({ ok: false, error: { details: { reason: 'provider_account_mismatch' } } });
    expect((await h.repository.readMode(h.org, 'live')).endpoint).toEqual(before.endpoint);
    expect(h.registered).toHaveLength(1);
    expect(h.removed).toEqual([]);
  });

  it.each(['another organization', 'this organization'] as const)('rolls back key, endpoint and audit together when the audit id already belongs to %s and deletes the registered endpoint while holding the slot lock', async (owner) => {
    const h = await harness();
    const other = await harness();
    await h.configure();
    await other.configure();
    const initial = await h.repository.readMode(h.org, 'live');
    const [foreignAudit] = await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, other.org));
    const [audit] = await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, h.org));
    if (audit === undefined || foreignAudit === undefined) throw new Error('Missing audit');
    const heldDuringDeletion: number[] = [];
    const remove = h.deps.payment.deleteOrganizationWebhookEndpoint;
    if (remove === undefined) throw new Error('Missing organization cleanup');
    h.deps.payment.deleteOrganizationWebhookEndpoint = async (input) => {
      heldDuringDeletion.push(await advisoryLocks(true));
      return remove(input);
    };
    const collidingId = owner === 'this organization' ? audit.id : foreignAudit.id;
    h.deps.ids.nextId = () => collidingId;
    await expect(h.configure()).rejects.toThrow(/^Organization Stripe configuration could not be saved$/);
    expect(await h.repository.readMode(h.org, 'live')).toEqual(initial);
    expect(h.registered).toHaveLength(2);
    expect(h.removed).toEqual([h.registered[1]]);
    expect(heldDuringDeletion).toEqual([1]);
    const audits = await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, h.org));
    expect(audits).toEqual([audit]);
    expect(JSON.stringify(audits)).not.toMatch(/rk_live_|whsec_|we_org/);
  });

  it('waits for a save that is still committing under a repeatable read default and keeps its endpoint', async () => {
    const h = await harness(repeatableReadTarget());
    const isolation = await repeatableRead.pool.query<{ transaction_isolation: string }>('show transaction_isolation');
    expect(isolation.rows[0]?.transaction_isolation).toBe('repeatable read');
    await h.configure();
    const initial = await h.repository.readMode(h.org, 'live');
    const registered = deferred();
    const commit = deferred();
    const configure = h.repository.configure;
    let pending: Promise<unknown> = Promise.resolve();
    h.repository.configure = async (org, input) => {
      pending = configure(org, { ...input, register: async () => {
        const answer = await input.register();
        registered.resolve();
        await commit.promise;
        return answer;
      } });
      await registered.promise;
      throw new Error('Connection lost while the commit was outstanding');
    };
    const result = h.configure();
    await h.waiter();
    expect(h.removed).toEqual([]);
    commit.resolve();
    expect(await result).toMatchObject({ ok: true, value: { endpointConfigured: true } });
    await pending;
    expect((await h.repository.readMode(h.org, 'live')).endpoint?.endpointId).toBe(h.registered[1]);
    expect(h.removed).toEqual([initial.endpoint?.endpointId]);
    expect(h.deps.logger.error).not.toHaveBeenCalled();
  });

  it('reports a first configuration as committed when another configuration replaced it before the reconciliation', async () => {
    const h = await harness();
    const configure = h.repository.configure;
    h.repository.configure = async (org, input) => {
      const saved = await configure(org, input);
      expect(saved).toMatchObject({ status: 'configured' });
      expect(await h.configure('live', { organizationStripe: createOrganizationStripeRepository(database.db) })).toMatchObject({ ok: true });
      throw new Error('Lost commit acknowledgement');
    };
    expect(await h.configure()).toMatchObject({ ok: true, value: { endpointConfigured: true } });
    expect(h.registered).toHaveLength(2);
    expect((await h.repository.readMode(h.org, 'live')).endpoint?.endpointId).toBe(h.registered[1]);
    expect(h.removed).toEqual([h.registered[0]]);
    expect(h.deps.logger.error).not.toHaveBeenCalled();
  });

  it('deletes the endpoint a committed rotation replaced while holding the slot lock', async () => {
    const h = await harness();
    await h.configure();
    const initial = await h.repository.readMode(h.org, 'live');
    const heldDuringDeletion: number[] = [];
    const remove = h.deps.payment.deleteOrganizationWebhookEndpoint;
    if (remove === undefined) throw new Error('Missing organization cleanup');
    h.deps.payment.deleteOrganizationWebhookEndpoint = async (input) => {
      heldDuringDeletion.push(await advisoryLocks(true));
      return remove(input);
    };
    expect(await h.configure()).toMatchObject({ ok: true });
    expect(h.removed).toEqual([initial.endpoint?.endpointId]);
    expect(heldDuringDeletion).toEqual([1]);
    expect((await h.repository.readMode(h.org, 'live')).endpoint?.endpointId).toBe(h.registered[1]);
    expect(h.deps.logger.error).not.toHaveBeenCalled();
  });

  it('makes a second configuration of the same slot wait for the first and then answer by the snapshot rule', async () => {
    const h = await harness();
    await h.configure();
    const held = h.holdNextRegistration();
    const first = h.configure();
    await held.entered;
    const second = h.configure();
    await untilAdvisoryWaiter();
    expect(h.registered).toHaveLength(2);
    held.release();
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'configuration_changed' } } });
    expect(h.registered).toHaveLength(2);
    expect((await h.repository.readMode(h.org, 'live')).endpoint?.endpointId).toBe(h.registered[1]);
  });

  it('answers the conflict when the bounded wait for the slot expires', async () => {
    const h = await harness();
    await h.configure();
    const held = h.holdNextRegistration();
    const first = h.configure();
    await held.entered;
    const quick = createOrganizationStripeRepository(database.db, { lockWaitMs: 100 });
    expect(await h.configure('live', { organizationStripe: quick })).toEqual({
      ok: false, error: { code: 'conflict', message: 'Organization Stripe configuration changed; retry the operation', details: { reason: 'configuration_changed' } },
    });
    expect(await removeOrganizationStripeMode(h.ctx, { organizationId: h.org, mode: 'live' }, { ...h.deps, organizationStripe: quick }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'configuration_changed' } } });
    expect(h.registered).toHaveLength(2);
    held.release();
    expect(await first).toMatchObject({ ok: true });
  });

  it('refuses the owner of another organization in both write transactions before any provider callback', async () => {
    const a = await harness();
    const b = await harness();
    await b.configure();
    const before = await b.repository.readMode(b.org, 'live');
    const auditBefore = await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, b.org));
    const audit = { id: `${a.org}-foreign-audit`, kind: 'stripe.credential_configured' as const, actorUserId: `${a.org}-owner`, actorEmail: 'owner@example.test',
      actorKeyId: null, subjectTenantId: null, subjectUserId: null, at, data: {} };
    const register = vi.fn<Parameters<OrganizationStripeRepository['configure']>[1]['register']>(async () => { throw new Error('unexpected registration'); });
    expect(await b.repository.configure(b.org, {
      mode: 'live', actorUserId: `${a.org}-owner`, expectedEndpoint: before.endpoint, sameAccountProven: false,
      key: { id: `${a.org}-foreign-key`, key: 'stripe.restrictedKey', ...crypto.encrypt('rk_live_private_5678'), maskedPreview: '••••5678', updatedAt: at },
      audit, register,
    })).toEqual({ status: 'organization_owner_required' });
    const removeEndpoint = vi.fn(async () => ok(undefined));
    expect(await b.repository.remove(b.org, { mode: 'live', actorUserId: `${a.org}-owner`, audit, removeEndpoint }))
      .toEqual({ status: 'organization_owner_required' });
    expect(register).not.toHaveBeenCalled();
    expect(removeEndpoint).not.toHaveBeenCalled();
    expect(await b.repository.readMode(b.org, 'live')).toEqual(before);
    expect(await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, b.org))).toEqual(auditBefore);
    expect(b.removed).toEqual([]);
  });

  it('lets another organization proceed and another mode wait only for the organization row, not for the slot', async () => {
    const a = await harness();
    const b = await harness();
    await a.configure();
    const held = a.holdNextRegistration();
    const first = a.configure();
    await held.entered;
    expect(await b.configure()).toMatchObject({ ok: true });
    const quick = createOrganizationStripeRepository(database.db, { lockWaitMs: 100 });
    let otherModeSettled = false;
    const otherMode = a.configure('test', { organizationStripe: quick }).finally(() => { otherModeSettled = true; });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(otherModeSettled).toBe(false);
    held.release();
    expect(await first).toMatchObject({ ok: true });
    expect(await otherMode).toMatchObject({ ok: true, value: { mode: 'test', endpointConfigured: true } });
  });

  it.each(['waits for', 'skips behind'] as const)('keeps the endpoint of a configuration in flight past the grace period under a repeatable read default when an earlier sweep %s it', async (outcome) => {
    const h = await harness(repeatableReadTarget());
    h.listCreated();
    const list = h.deps.payment.listOrganizationWebhookEndpoints;
    if (list === undefined) throw new Error('Missing listing');
    const listed = deferred();
    const listing = deferred();
    h.deps.payment.listOrganizationWebhookEndpoints = async (input) => {
      h.deps.payment.listOrganizationWebhookEndpoints = list;
      listed.resolve();
      await listing.promise;
      return list(input);
    };
    const earlierRepository = outcome === 'waits for' ? h.repository : createOrganizationStripeRepository(h.target.db, { lockWaitMs: 100 });
    const earlier = h.configure('live', { organizationStripe: earlierRepository });
    await listed.promise;
    const held = h.holdNextRegistration();
    const inFlight = h.configure();
    await held.entered;
    const inFlightEndpoint = h.registered[1];
    h.advanceMinutes(16);
    listing.resolve();
    if (outcome === 'waits for') {
      await h.waiter();
      held.release();
      expect(await earlier).toMatchObject({ ok: true });
    } else {
      expect(await earlier).toMatchObject({ ok: true });
      held.release();
    }
    expect(await inFlight).toMatchObject({ ok: true });
    expect((await h.repository.readMode(h.org, 'live')).endpoint?.endpointId).toBe(inFlightEndpoint);
    expect(h.removed).not.toContain(inFlightEndpoint);
    expect(h.removed).toContain(h.registered[0]);
    expect(h.deps.logger.error).not.toHaveBeenCalled();
  });

  it('preserves workspace secrets, source rows and the other organization during configuration and removal', async () => {
    const a = await harness();
    const b = await harness();
    const tenantId = await a.inherit('test');
    const key = { id: `${tenantId}-key`, tenantId, key: 'stripe.restrictedKey' as const, ...crypto.encrypt('rk_live_workspace_key'), maskedPreview: '••••_key', updatedAt: at };
    await database.db.insert(tenantSecrets).values(key);
    const sources = await database.db.select().from(tenantConfigSources);
    const secrets = await database.db.select().from(tenantSecrets);
    await b.configure();
    const foreign = await a.repository.readMode(b.org, 'live');
    await a.configure();
    expect(await removeOrganizationStripeMode(a.ctx, { organizationId: a.org, mode: 'live' }, a.deps)).toMatchObject({ ok: true });
    expect(await database.db.select().from(tenantConfigSources)).toEqual(sources);
    expect(await database.db.select().from(tenantSecrets)).toEqual(secrets);
    expect(await a.repository.readMode(b.org, 'live')).toEqual(foreign);
  });

  it('refuses to treat a malformed stored slot as an empty one in configuration and removal', async () => {
    const h = await harness();
    await h.configure();
    await database.db.update(organizationStripeEndpoints).set({ updatedAt: 'not-a-timestamp' })
      .where(and(eq(organizationStripeEndpoints.organizationId, h.org), eq(organizationStripeEndpoints.mode, 'live')));
    await expect(h.repository.readMode(h.org, 'live')).rejects.toThrow();
    expect(await h.repository.loadSlot(h.org, 'live')).toEqual({ status: 'unreadable' });
    await expect(h.configure()).rejects.toThrow();
    await expect(removeOrganizationStripeMode(h.ctx, { organizationId: h.org, mode: 'live' }, h.deps)).rejects.toThrow();
    expect(h.registered).toHaveLength(1);
    expect(h.removed).toEqual([]);
    const [row] = await database.db.select().from(organizationStripeEndpoints).where(eq(organizationStripeEndpoints.organizationId, h.org));
    expect(row?.endpointId).toBe(h.registered[0]);
  });

  it('completes removal and its audit on retry after the provider succeeded but the audit insert failed', async () => {
    const h = await harness();
    await h.configure();
    const before = await h.repository.readMode(h.org, 'live');
    const [audit] = await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, h.org));
    if (audit === undefined || before.endpoint === null) throw new Error('Missing configuration');
    const endpointId = before.endpoint.endpointId;
    let deleted = false;
    const requests: string[] = [];
    const resolve = async () => { throw new Error('Unexpected workspace resolution'); };
    const provider = createRecordedStripeProvider({ resolver: { resolve }, workspaceResolver: { scope: 'workspace', resolve } }, async (request) => {
      requests.push(request.method);
      if (deleted) return Response.json({ error: { type: 'invalid_request_error', code: 'resource_missing' } }, { status: 404 });
      if (request.method === 'DELETE') deleted = true;
      return Response.json({ id: endpointId, livemode: true, metadata: { organizationId: h.org }, deleted });
    });
    if (provider.deleteOrganizationWebhookEndpoint === undefined) throw new Error('Missing organization cleanup');
    h.deps.payment.deleteOrganizationWebhookEndpoint = provider.deleteOrganizationWebhookEndpoint;
    const nextId = h.deps.ids.nextId;
    h.deps.ids.nextId = () => audit.id;
    await expect(removeOrganizationStripeMode(h.ctx, { organizationId: h.org, mode: 'live' }, h.deps)).rejects.toThrow();
    expect(deleted).toBe(true);
    expect(await h.repository.readMode(h.org, 'live')).toEqual(before);
    h.deps.ids.nextId = nextId;
    expect(await removeOrganizationStripeMode(h.ctx, { organizationId: h.org, mode: 'live' }, h.deps)).toEqual({ ok: true, value: { removed: true } });
    expect(requests).toEqual(['GET', 'DELETE', 'GET']);
    expect(await h.repository.readMode(h.org, 'live')).toEqual({ key: null, endpoint: null, inherited: false });
    expect(await database.db.select().from(organizationAuditEvents).where(and(eq(organizationAuditEvents.organizationId, h.org), eq(organizationAuditEvents.kind, 'secret.deleted')))).toHaveLength(1);
  });

  it('does not delete stored values or audit after provider removal refusal', async () => {
    const h = await harness();
    await h.configure();
    const before = await h.repository.readMode(h.org, 'live');
    h.deps.payment.deleteOrganizationWebhookEndpoint = vi.fn(async () => ok({ deleted: false }));
    expect(await removeOrganizationStripeMode(h.ctx, { organizationId: h.org, mode: 'live' }, h.deps)).toMatchObject({ ok: false });
    expect(await h.repository.readMode(h.org, 'live')).toEqual(before);
    expect(await database.db.select().from(organizationAuditEvents).where(and(eq(organizationAuditEvents.organizationId, h.org), eq(organizationAuditEvents.kind, 'secret.deleted')))).toEqual([]);
  });

  it.each(['unreadable', 'wrong-mode'] as const)('keeps the endpoint and audit unchanged when its stored key is %s', async (failure) => {
    const h = await harness();
    expect(await h.configure()).toMatchObject({ ok: true });
    const invalidKey = failure === 'unreadable' ? { ciphertext: 'unreadable' } : crypto.encrypt('rk_test_wrong_slot');
    await database.db.update(organizationSecrets).set(invalidKey)
      .where(and(eq(organizationSecrets.organizationId, h.org), eq(organizationSecrets.key, 'stripe.restrictedKey')));
    const before = await h.repository.readMode(h.org, 'live');
    const auditScope = eq(organizationAuditEvents.organizationId, h.org);
    const auditBefore = await database.db.select().from(organizationAuditEvents).where(auditScope);
    const list = vi.fn(async () => ok([]));
    h.deps.payment.listOrganizationWebhookEndpoints = list;
    expect(await removeOrganizationStripeMode(h.ctx, { organizationId: h.org, mode: 'live' }, h.deps)).toEqual({
      ok: false, error: { code: 'integration_unavailable', message: 'Organization Stripe operation failed' },
    });
    expect(await h.repository.readMode(h.org, 'live')).toEqual(before);
    expect(await database.db.select().from(organizationAuditEvents).where(auditScope)).toEqual(auditBefore);
    expect(h.removed).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });

  it('removes a never-configured mode without an audit event or provider calls', async () => {
    const h = await harness();
    const list = vi.fn(async () => ok([]));
    h.deps.payment.listOrganizationWebhookEndpoints = list;
    expect(await removeOrganizationStripeMode(h.ctx, { organizationId: h.org, mode: 'live' }, h.deps)).toEqual({
      ok: true, value: { removed: true },
    });
    expect(await database.db.select().from(organizationAuditEvents)
      .where(and(eq(organizationAuditEvents.organizationId, h.org), eq(organizationAuditEvents.kind, 'secret.deleted')))).toEqual([]);
    expect(h.removed).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });

  it('sweeps aged orphans against the committed row after configuration and after removal', async () => {
    const h = await harness();
    h.listCreated();
    await h.configure();
    const first = (await h.repository.readMode(h.org, 'live')).endpoint?.endpointId;
    h.created.set(`we_${h.org}_orphan_configure`, '2026-11-25T11:00:00.000Z');
    expect(await h.configure()).toMatchObject({ ok: true });
    const current = (await h.repository.readMode(h.org, 'live')).endpoint?.endpointId;
    if (first === undefined || current === undefined) throw new Error('Missing configuration');
    expect(h.removed).toEqual([first, `we_${h.org}_orphan_configure`]);
    h.created.set(`we_${h.org}_orphan_remove`, '2026-11-25T11:00:00.000Z');
    expect(await removeOrganizationStripeMode(h.ctx, { organizationId: h.org, mode: 'live' }, h.deps)).toEqual({ ok: true, value: { removed: true } });
    expect(h.removed).toEqual([first, `we_${h.org}_orphan_configure`, current, `we_${h.org}_orphan_remove`]);
    expect(h.deps.logger.error).not.toHaveBeenCalled();
  });
});
