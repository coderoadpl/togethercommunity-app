import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ok, type StripeMode } from '#core/domain/index.js';
import { configureOrganizationStripe, removeOrganizationStripeMode } from '#core/server/usecases/organization-stripe.js';
import { deleteOrganizationSecret } from '#core/server/usecases/organization-secrets.js';
import type { OrganizationCtx } from '#core/server/context.js';
import type { OrganizationStripeRepository, PaymentProvider } from '#core/server/ports.js';

import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createRecordedStripeProvider } from '../payment/stripe-testing.js';
import { tenantConfigSources, tenantSecrets, tenants } from './app-schema.js';
import { organizationAuditEvents, organizationMembers, organizationSecrets, organizations } from './organization-schema.js';
import { createOrganizationStripeRepository } from './organization-stripe.js';
import { createOrganizationSecretRepository } from './organizations.js';
import { createTestDatabase } from './test-database-name.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const at = '2026-11-25T12:00:00.000Z';
const crypto = createSecretCrypto(Buffer.alloc(32, 23).toString('base64'));

describe('organization Stripe repository', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let sequence = 0;
  beforeAll(async () => { database = await createTestDatabase('together_orgstripe_configuration_test', databaseUrl); });
  afterAll(async () => { await database?.close(); });

  const harness = async () => {
    const org = `org-${++sequence}`;
    await database.db.insert(organizations).values({ id: org, slug: org, name: org, createdAt: at, updatedAt: at });
    await database.db.insert(organizationMembers).values({ id: `${org}-member`, organizationId: org, userId: `${org}-owner`, role: 'owner', createdAt: at, createdByUserId: 'operator' });
    let next = 0;
    const removed: string[] = [];
    const payment: PaymentProvider = {
      probeOrganizationStripePermissions: async () => ok([{ resource: 'Webhook Endpoints', permission: 'write', status: 'ok' }]),
      configureOrganizationWebhook: async () => ok({ webhookEndpointId: `we_${org}_${++next}`, webhookSecret: `whsec_${org}_${next}`, apiVersion: '2025-09-30.clover' }),
      checkOrganizationWebhookEndpoint: async () => ok({ accessible: true }),
      deleteOrganizationWebhookEndpoint: async (input) => { removed.push(input.webhookEndpointId); return ok({ deleted: true }); },
      createCheckoutSession: async () => { throw new Error('unused'); },
      expireCheckoutSession: async () => { throw new Error('unused'); },
      cancelSubscription: async () => { throw new Error('unused'); },
      verifyWebhookEvent: async () => { throw new Error('unused'); },
      test: async () => { throw new Error('unused'); },
    };
    const repository = createOrganizationStripeRepository(database.db);
    const deps = { organizationStripe: repository, payment, secretCrypto: crypto, ids: { nextId: () => `${org}-id-${++next}` }, clock: { nowIso: () => at }, appBaseUrl: 'https://platform.example.test', logger: { error: vi.fn() } };
    const ctx: OrganizationCtx = { identity: { userId: `${org}-owner`, email: 'owner@example.test', emailVerified: true }, membership: { organizationId: org, role: 'owner', organizationStatus: 'active' } };
    const configure = (mode: StripeMode = 'live') => configureOrganizationStripe(ctx, { organizationId: org, mode, restrictedKey: `rk_${mode}_private_1234` }, deps);
    const inherit = async (mode: StripeMode = 'live') => {
      const tenantId = `${org}-${mode}`;
      await database.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: tenantId, organizationId: org, createdAt: at });
      await database.db.insert(tenantConfigSources).values({ tenantId, configGroup: `payments_${mode}`, source: 'organization', updatedAt: at, updatedByUserId: 'owner' });
      return tenantId;
    };
    return { org, ctx, deps, configure, inherit, removed, repository };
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

  it.each(['live', 'test'] as const)('requires dedicated removal for a configured %s slot but preserves key-only deletion', async (mode) => {
    const h = await harness();
    const deps = { ...h.deps, organizationSecrets: createOrganizationSecretRepository(database.db) };
    const key = mode === 'live' ? 'stripe.restrictedKey' as const : 'stripe.testRestrictedKey' as const;
    const input = { organizationId: h.org, key };
    await database.db.insert(organizationSecrets).values({ id: `${h.org}-legacy-key`, ...input, ...crypto.encrypt(`rk_${mode}_private_1234`), maskedPreview: '••••1234', updatedAt: at });
    expect(await deleteOrganizationSecret(h.ctx, input, deps)).toEqual({ ok: true, value: { key } });
    await h.configure(mode);
    const before = await h.repository.readMode(h.org, mode);
    const auditBefore = await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, h.org));
    expect(await deleteOrganizationSecret(h.ctx, input, deps)).toEqual({ ok: false, error: { code: 'conflict', message: 'Use the dedicated organization Stripe mode removal before deleting this key' } });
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

  it.each(['suspended', 'demoted'] as const)('rechecks %s ownership inside both write transactions', async (change) => {
    const h = await harness();
    await h.configure();
    if (change === 'suspended') await database.db.update(organizations).set({ status: 'suspended' }).where(eq(organizations.id, h.org));
    else await database.db.update(organizationMembers).set({ role: 'admin' }).where(eq(organizationMembers.organizationId, h.org));
    expect(await h.configure()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.removed).toHaveLength(1);
    expect(await removeOrganizationStripeMode(h.ctx, { organizationId: h.org, mode: 'live' }, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.removed).toHaveLength(1);
    expect((await h.repository.readMode(h.org, 'live')).endpoint).not.toBeNull();
  });

  it('rolls back key, endpoint and audit together and removes the newly registered provider endpoint', async () => {
    const h = await harness();
    await h.configure();
    const initial = await h.repository.readMode(h.org, 'live');
    const [audit] = await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, h.org));
    if (audit === undefined) throw new Error('Missing audit');
    h.deps.ids.nextId = () => audit.id;
    await expect(h.configure()).rejects.toThrow('Organization Stripe configuration could not be saved');
    expect(await h.repository.readMode(h.org, 'live')).toEqual(initial);
    expect(h.removed).toHaveLength(1);
    expect(h.removed[0]).not.toBe(initial.endpoint?.endpointId);
    const audits = await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.organizationId, h.org));
    expect(audits).toEqual([audit]);
    expect(JSON.stringify(audits)).not.toMatch(/rk_live_|whsec_|we_org/);
  });

  it('refuses an inherited mode added after the probe instead of committing an unproven rotation', async () => {
    const h = await harness();
    await h.configure();
    const before = await h.repository.readMode(h.org, 'live');
    const configure = h.repository.configure;
    h.repository.configure = async (org, input) => { await h.inherit(); return configure(org, input); };
    expect(await h.configure()).toMatchObject({ ok: false, error: { details: { reason: 'provider_account_mismatch' } } });
    expect((await h.repository.readMode(h.org, 'live')).endpoint).toEqual(before.endpoint);
    expect(h.removed).toHaveLength(1);
  });

  it('serializes concurrent registrations so only one snapshot commits', async () => {
    const h = await harness();
    await h.configure();
    const configure = h.repository.configure;
    let release = () => {};
    const ready = new Promise<void>((resolve) => { release = resolve; });
    const inputs: Parameters<OrganizationStripeRepository['configure']>[1][] = [];
    h.repository.configure = async (org, input) => {
      inputs.push(input);
      if (inputs.length === 2) release();
      await ready;
      return configure(org, input);
    };
    const results = await Promise.all([h.configure(), h.configure()]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toMatchObject([{ error: { details: { reason: 'configuration_changed' } } }]);
    expect(h.removed).toHaveLength(2);
  });

  it('rechecks organization ownership on every write even when called with another organization snapshot', async () => {
    const a = await harness();
    const b = await harness();
    await b.configure();
    const before = await b.repository.readMode(b.org, 'live');
    const configure = a.repository.configure;
    a.repository.configure = async (org, input) => {
      expect(await b.repository.configure(b.org, input)).toEqual({ status: 'organization_owner_required' });
      const removeEndpoint = vi.fn(async () => ok(undefined));
      expect(await b.repository.remove(b.org, { mode: 'live', actorUserId: input.actorUserId, audit: input.audit, removeEndpoint }))
        .toEqual({ status: 'organization_owner_required' });
      expect(removeEndpoint).not.toHaveBeenCalled();
      return configure(org, input);
    };
    expect(await a.configure()).toMatchObject({ ok: true });
    expect(await b.repository.readMode(b.org, 'live')).toEqual(before);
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

  it('sweeps aged orphans against the committed row after configuration and after removal', async () => {
    const h = await harness();
    const provider = new Set<string>();
    const register = h.deps.payment.configureOrganizationWebhook;
    if (register === undefined) throw new Error('Missing organization registration');
    h.deps.payment.configureOrganizationWebhook = async (value) => {
      const registered = await register(value);
      if (registered.ok) provider.add(registered.value.webhookEndpointId);
      return registered;
    };
    h.deps.payment.listOrganizationWebhookEndpoints = async () => ok([...provider]
      .filter((webhookEndpointId) => !h.removed.includes(webhookEndpointId))
      .map((webhookEndpointId) => ({ webhookEndpointId, createdAt: '2026-11-25T11:00:00.000Z' })));
    await h.configure();
    const first = (await h.repository.readMode(h.org, 'live')).endpoint?.endpointId;
    provider.add(`we_${h.org}_orphan_configure`);
    expect(await h.configure()).toMatchObject({ ok: true });
    const current = (await h.repository.readMode(h.org, 'live')).endpoint?.endpointId;
    if (first === undefined || current === undefined) throw new Error('Missing configuration');
    expect(h.removed).toEqual([first, `we_${h.org}_orphan_configure`]);
    provider.add(`we_${h.org}_orphan_remove`);
    expect(await removeOrganizationStripeMode(h.ctx, { organizationId: h.org, mode: 'live' }, h.deps)).toEqual({ ok: true, value: { removed: true } });
    expect(h.removed).toEqual([first, `we_${h.org}_orphan_configure`, current, `we_${h.org}_orphan_remove`]);
    expect(h.deps.logger.error).not.toHaveBeenCalled();
  });
});
