import { describe, expect, it, vi } from 'vitest';

import {
  err, integrationUnavailable, ok,
  type OrganizationAuditEvent, type OrganizationStripeEndpoint, type StripeMode, type StripePermissionCheck,
} from '#core/domain/index.js';
import type { OrganizationCtx } from '../context.js';
import type { OrganizationStripeModeState, OrganizationStripeRepository, PaymentProvider, SecretCrypto } from '../ports.js';
import { configureOrganizationStripe, getOrganizationStripeStatus, removeOrganizationStripeMode } from './organization-stripe.js';

const at = '2026-11-25T12:00:00.000Z';
const restrictedKey = 'rk_live_private_value_1234';
const secret = 'whsec_private_value';
const endpointId = 'we_private_endpoint';
const input = { organizationId: 'org-1', mode: 'live' as const, restrictedKey };
const owner: OrganizationCtx = {
  identity: { userId: 'owner', email: 'owner@example.test', emailVerified: true },
  membership: { organizationId: 'org-1', role: 'owner', organizationStatus: 'active' },
};
const crypto: SecretCrypto = {
  encrypt: (value) => ({ ciphertext: `encrypted:${value}`, iv: 'iv', authTag: 'tag' }),
  decrypt: (envelope) => ok(envelope.ciphertext.replace('encrypted:', '')),
};
const sameSnapshot = (stored: OrganizationStripeEndpoint | null, expected: OrganizationStripeEndpoint | null) =>
  stored?.endpointId === expected?.endpointId && stored?.updatedAt === expected?.updatedAt && stored?.ciphertext === expected?.ciphertext;
const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
};

const harness = () => {
  let next = 0;
  let now = at;
  const states = new Map<string, OrganizationStripeModeState>();
  const audit: Omit<OrganizationAuditEvent, 'organizationId'>[] = [];
  const state = (org: string, mode: StripeMode) => states.get(`${org}:${mode}`) ?? { key: null, endpoint: null, inherited: false };
  const slots = new Map<string, Promise<void>>();
  const underSlot = async <T>(org: string, mode: StripeMode, work: () => Promise<T>): Promise<T> => {
    const slot = `${org}:${mode}`;
    const previous = slots.get(slot) ?? Promise.resolve();
    const held = deferred();
    slots.set(slot, previous.then(() => held.promise));
    await previous;
    try {
      return await work();
    } finally {
      held.resolve();
    }
  };
  const repository: OrganizationStripeRepository = {
    readMode: vi.fn(async (org, mode) => state(org, mode)),
    loadSlot: vi.fn<OrganizationStripeRepository['loadSlot']>(async (org, mode) => ({ status: 'loaded', state: state(org, mode) })),
    configure: vi.fn<OrganizationStripeRepository['configure']>(async (org, config) => underSlot(org, config.mode, async () => {
      const current = state(org, config.mode);
      if (!sameSnapshot(current.endpoint, config.expectedEndpoint)) return { status: 'configuration_changed' };
      if (current.inherited && !config.sameAccountProven) return { status: 'provider_account_mismatch' };
      const registered = await config.register();
      if (!registered.ok) return { status: 'provider_failed', error: registered.error };
      const written = { key: { ...config.key, organizationId: org }, endpoint: registered.value, inherited: current.inherited };
      states.set(`${org}:${config.mode}`, written);
      audit.push(config.audit);
      return { status: 'configured', state: written };
    })),
    reconcileConfiguration: vi.fn<OrganizationStripeRepository['reconcileConfiguration']>(async (org, config) => underSlot(org, config.mode, async () => {
      const current = state(org, config.mode);
      return audit.some((entry) => entry.id === config.auditId) && (current.endpoint?.endpointId ?? null) !== config.replacedEndpointId
        ? { status: 'committed', state: current }
        : { status: 'rolled_back', endpointRemoved: await config.removeEndpoint() };
    })),
    sweep: vi.fn<OrganizationStripeRepository['sweep']>(async (org, config) => underSlot(org, config.mode, async () =>
      ({ status: 'swept', complete: await config.removeOrphans(state(org, config.mode)) }))),
    remove: vi.fn<OrganizationStripeRepository['remove']>(async (org, config) => underSlot(org, config.mode, async () => {
      const current = state(org, config.mode);
      if (current.inherited) return { status: 'config_inherited' };
      const result = await config.removeEndpoint(current);
      if (!result.ok) return { status: 'provider_failed', error: result.error };
      states.delete(`${org}:${config.mode}`);
      audit.push(config.audit);
      return { status: 'removed' };
    })),
  };
  const checks: StripePermissionCheck[] = [{ resource: 'Webhook Endpoints', permission: 'write', status: 'ok' }];
  const probe = vi.fn(async () => ok(checks));
  const register = vi.fn<NonNullable<PaymentProvider['configureOrganizationWebhook']>>(async () => ok({ webhookEndpointId: endpointId, webhookSecret: secret, apiVersion: '2025-09-30.clover' }));
  const remove = vi.fn<NonNullable<PaymentProvider['deleteOrganizationWebhookEndpoint']>>(async () => ok({ deleted: true }));
  const check = vi.fn(async () => ok({ accessible: true }));
  const payment: PaymentProvider = {
    probeOrganizationStripePermissions: probe, configureOrganizationWebhook: register,
    deleteOrganizationWebhookEndpoint: remove, checkOrganizationWebhookEndpoint: check,
    createCheckoutSession: async () => { throw new Error('unused'); },
    expireCheckoutSession: async () => { throw new Error('unused'); },
    cancelSubscription: async () => { throw new Error('unused'); },
    verifyWebhookEvent: async () => { throw new Error('unused'); },
    test: async () => { throw new Error('unused'); },
  };
  const deps = { organizationStripe: repository, payment, secretCrypto: crypto, clock: { nowIso: () => now }, ids: { nextId: () => `id-${++next}` }, appBaseUrl: 'https://platform.example.test/base', logger: { error: vi.fn() } };
  const advanceMinutes = (minutes: number) => { now = new Date(Date.parse(now) + minutes * 60 * 1000).toISOString(); };
  const registerThenThrow = (failure: string): OrganizationStripeRepository['configure'] => async (_org, config) => {
    await config.register();
    throw new Error(failure);
  };
  return { deps, repository, audit, states, state, probe, register, remove, check, advanceMinutes, registerThenThrow, now: () => now };
};

const expectNoSecrets = (value: unknown) => {
  const text = JSON.stringify(value);
  for (const sensitive of [restrictedKey, secret, endpointId]) expect(text).not.toContain(sensitive);
};
const configuredStatus = (preview: string, updatedAt = at) => ({
  ok: true, value: { mode: 'live', maskedKeyPreview: preview, endpointConfigured: true, apiVersion: '2025-09-30.clover', updatedAt },
});

describe('organization Stripe configuration', () => {
  it('stores encrypted values, returns only a masked view and writes the existing audit kind', async () => {
    const h = harness();
    const result = await configureOrganizationStripe(owner, input, h.deps);
    expect(result).toEqual(configuredStatus('••••1234'));
    expect(h.register).toHaveBeenCalledWith({ organizationId: 'org-1', mode: 'live', restrictedKey, webhookUrl: 'https://platform.example.test/api/webhooks/stripe-organization/org-1' });
    expect(h.state('org-1', 'live').key).toMatchObject({ ciphertext: `encrypted:${restrictedKey}`, key: 'stripe.restrictedKey' });
    expect(h.state('org-1', 'live').endpoint).toMatchObject({ ciphertext: `encrypted:${secret}`, endpointId });
    expect(h.audit).toMatchObject([{ kind: 'stripe.credential_configured', data: { mode: 'live', keyPreview: '••••1234', rotated: false } }]);
    expectNoSecrets([result, h.audit, await getOrganizationStripeStatus(owner, { organizationId: 'org-1' }, h.deps)]);
  });

  it('registers only from inside the configuration transaction', async () => {
    const h = harness();
    const configure = h.repository.configure;
    h.repository.configure = async (org, config) => {
      expect(h.register).not.toHaveBeenCalled();
      return configure(org, config);
    };
    expect(await configureOrganizationStripe(owner, input, h.deps)).toMatchObject({ ok: true });
    expect(h.register).toHaveBeenCalledTimes(1);
  });

  it.each(['admin', 'suspended', 'foreign'] as const)('refuses %s configuration and removal before provider calls', async (kind) => {
    const h = harness();
    const ctx: OrganizationCtx = { ...owner, membership: { organizationId: kind === 'foreign' ? 'org-other' : 'org-1', role: kind === 'admin' ? 'admin' : 'owner', organizationStatus: kind === 'suspended' ? 'suspended' : 'active' } };
    const code = kind === 'foreign' ? 'not_found' : 'forbidden';
    expect(await configureOrganizationStripe(ctx, input, h.deps)).toMatchObject({ ok: false, error: { code } });
    expect(await removeOrganizationStripeMode(ctx, input, h.deps)).toMatchObject({ ok: false, error: { code } });
    expect(h.probe).not.toHaveBeenCalled();
    expect(h.repository.remove).not.toHaveBeenCalled();
  });

  it('allows admins and suspended members to read status but not a foreign member', async () => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    const admin: OrganizationCtx = { ...owner, membership: { organizationId: 'org-1', role: 'admin', organizationStatus: 'suspended' } };
    expect(await getOrganizationStripeStatus(admin, { organizationId: 'org-1' }, h.deps)).toMatchObject({ ok: true, value: { modes: [{ mode: 'live', endpointConfigured: true }, { mode: 'test', endpointConfigured: false }] } });
    expect(await getOrganizationStripeStatus(admin, { organizationId: 'org-other' }, h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('refuses a mode mismatch without repeating the input', async () => {
    const h = harness();
    const result = await configureOrganizationStripe(owner, { ...input, mode: 'test' }, h.deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expectNoSecrets(result);
    expect(h.probe).not.toHaveBeenCalled();
  });

  it('refuses missing probe permissions without exposing diagnostics', async () => {
    const h = harness();
    h.probe.mockResolvedValue(ok([{ resource: 'Webhook Endpoints', permission: 'write', status: 'missing', detail: `${restrictedKey} ${secret} ${endpointId}` }]));
    const result = await configureOrganizationStripe(owner, input, h.deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expectNoSecrets(result);
    expect(h.register).not.toHaveBeenCalled();
    expect(h.audit).toEqual([]);
  });

  it('reports missing invoice read as a validation failure before registration', async () => {
    const h = harness();
    h.deps.payment.probeOrganizationStripePermissions = async () => ok([
      { resource: 'Webhook Endpoints', permission: 'write', status: 'ok' },
      { resource: 'Invoices', permission: 'read', status: 'missing' },
    ]);
    expect(await configureOrganizationStripe(owner, input, h.deps)).toEqual({
      ok: false, error: { code: 'validation', message: 'The restricted key does not have the required permissions', details: { reason: 'stripe_permissions_missing' } },
    });
    expect(h.register).not.toHaveBeenCalled();
    expect(h.audit).toEqual([]);
  });

  it.each([
    { label: 'inconclusive', checks: [{ resource: 'Webhook Endpoints', permission: 'write', status: 'error' }],
      error: { code: 'integration_unavailable', message: 'Organization Stripe operation failed' } },
    { label: 'missing and inconclusive', checks: [
      { resource: 'Webhook Endpoints', permission: 'write', status: 'error' },
      { resource: 'Subscriptions', permission: 'read', status: 'missing' },
    ], error: { code: 'validation', details: { reason: 'stripe_permissions_missing' } } },
  ] as const)('reports a $label permission probe before registration', async ({ checks, error }) => {
    const h = harness();
    h.probe.mockResolvedValue(ok([...checks]));
    expect(await configureOrganizationStripe(owner, input, h.deps)).toMatchObject({ ok: false, error });
    expect(h.repository.configure).not.toHaveBeenCalled();
    expect(h.register).not.toHaveBeenCalled();
    expect(h.audit).toEqual([]);
  });

  it.each([false, true])('checks account identity only when inherited=%s', async (inherited) => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.states.set('org-1:live', { ...h.state('org-1', 'live'), inherited });
    h.check.mockResolvedValue(ok({ accessible: false }));
    const result = await configureOrganizationStripe(owner, { ...input, restrictedKey: 'rk_live_rotated_5678' }, h.deps);
    expect(result.ok).toBe(!inherited);
    expect(h.check).toHaveBeenCalledTimes(inherited ? 1 : 0);
    expect(h.register).toHaveBeenCalledTimes(inherited ? 1 : 2);
    if (inherited) expect(result).toMatchObject({ error: { details: { reason: 'provider_account_mismatch' } } });
  });

  it('refuses configuration of an inherited mode without a stored endpoint before requesting account proof', async () => {
    const h = harness();
    h.states.set('org-1:live', { ...h.state('org-1', 'live'), inherited: true });
    expect(await configureOrganizationStripe(owner, input, h.deps)).toEqual({
      ok: false, error: { code: 'conflict', message: 'The Stripe account could not be confirmed', details: { reason: 'provider_account_mismatch' } },
    });
    expect(h.check).not.toHaveBeenCalled();
    expect(h.repository.configure).not.toHaveBeenCalled();
    expect(h.register).not.toHaveBeenCalled();
  });

  it('reports an unavailable account proof without mistaking it for an account mismatch', async () => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.states.set('org-1:live', { ...h.state('org-1', 'live'), inherited: true });
    h.deps.payment.checkOrganizationWebhookEndpoint = async () => err(integrationUnavailable(secret));
    expect(await configureOrganizationStripe(owner, input, h.deps)).toEqual({
      ok: false, error: { code: 'integration_unavailable', message: 'Organization Stripe operation failed' },
    });
    expect(h.register).toHaveBeenCalledTimes(1);
    expect(h.remove).not.toHaveBeenCalled();
  });

  it('rotates a proven account and removes the old endpoint using its old key', async () => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_rotated_endpoint', webhookSecret: 'whsec_rotated', apiVersion: '2025-09-30.clover' }));
    h.states.set('org-1:live', { ...h.state('org-1', 'live'), inherited: true });
    expect(await configureOrganizationStripe(owner, { ...input, restrictedKey: 'rk_live_rotated_5678' }, h.deps)).toMatchObject({ ok: true });
    expect(h.check).toHaveBeenCalledWith({ organizationId: 'org-1', mode: 'live', restrictedKey: 'rk_live_rotated_5678', webhookEndpointId: endpointId });
    expect(h.remove).toHaveBeenCalledWith({ organizationId: 'org-1', mode: 'live', restrictedKey, webhookEndpointId: endpointId });
    expect(h.remove).toHaveBeenCalledTimes(1);
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe('we_rotated_endpoint');
    expect(h.audit[1]?.data).toEqual({ mode: 'live', keyPreview: '••••5678', rotated: true });
  });

  it('sweeps the aged replaced endpoint with the current key', async () => {
    const h = harness();
    const replacement = { ...input, restrictedKey: 'rk_live_replacement_5678' };
    await configureOrganizationStripe(owner, input, h.deps);
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_rotated_endpoint', webhookSecret: 'whsec_rotated', apiVersion: '2025-09-30.clover' }));
    h.advanceMinutes(16);
    h.deps.payment.listOrganizationWebhookEndpoints = vi.fn(async () => ok([{ webhookEndpointId: endpointId, createdAt: at }]));
    h.remove.mockResolvedValueOnce(err(integrationUnavailable('Provider refused deletion')));

    expect(await configureOrganizationStripe(owner, replacement, h.deps)).toEqual(configuredStatus('••••5678', h.now()));
    expect(h.deps.payment.listOrganizationWebhookEndpoints).toHaveBeenCalledExactlyOnceWith(replacement);
    expect(h.remove).toHaveBeenCalledTimes(2);
    expect(h.remove).toHaveBeenNthCalledWith(1, { ...input, webhookEndpointId: endpointId });
    expect(h.remove).toHaveBeenNthCalledWith(2, { ...replacement, webhookEndpointId: endpointId });
    expect(h.deps.logger.error).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'deletes an aged replaced endpoint once when the old key confirms deletion', age: 16,
      listing: ok([{ webhookEndpointId: endpointId, createdAt: at }]),
      oldKeyDeleted: true, retryWithCurrentKey: false, markers: [] },
    { label: 'reports both cleanup markers when neither key deletes an aged replaced endpoint', age: 16,
      listing: ok([{ webhookEndpointId: endpointId, createdAt: at }]),
      oldKeyDeleted: false, retryWithCurrentKey: true,
      markers: ['[organization-stripe] old-endpoint-cleanup-incomplete', '[organization-stripe] sweep-incomplete'] },
    { label: 'reports only the old-endpoint cleanup marker when the replaced endpoint is within the grace period', age: 14,
      listing: ok([{ webhookEndpointId: endpointId, createdAt: at }]),
      oldKeyDeleted: false, retryWithCurrentKey: false, markers: ['[organization-stripe] old-endpoint-cleanup-incomplete'] },
    { label: 'reports only the sweep marker when the listing fails and the old key confirms deletion', age: 16,
      listing: err(integrationUnavailable('Provider refused listing')),
      oldKeyDeleted: true, retryWithCurrentKey: false, markers: ['[organization-stripe] sweep-incomplete'] },
    { label: 'reports both cleanup markers when the listing and the old key do not confirm deletion', age: 16,
      listing: err(integrationUnavailable('Provider refused listing')),
      oldKeyDeleted: false, retryWithCurrentKey: false,
      markers: ['[organization-stripe] old-endpoint-cleanup-incomplete', '[organization-stripe] sweep-incomplete'] },
    { label: 'reports only the old-endpoint cleanup marker when the listing is empty and the old key does not confirm deletion', age: 16,
      listing: ok([]),
      oldKeyDeleted: false, retryWithCurrentKey: false, markers: ['[organization-stripe] old-endpoint-cleanup-incomplete'] },
  ])('$label', async ({ age, listing, oldKeyDeleted, retryWithCurrentKey, markers }) => {
    const h = harness();
    const replacement = { ...input, restrictedKey: 'rk_live_replacement_5678' };
    await configureOrganizationStripe(owner, input, h.deps);
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_rotated_endpoint', webhookSecret: 'whsec_rotated', apiVersion: '2025-09-30.clover' }));
    h.advanceMinutes(age);
    h.deps.payment.listOrganizationWebhookEndpoints = vi.fn(async () => listing);
    h.remove.mockResolvedValueOnce(ok({ deleted: oldKeyDeleted })).mockResolvedValue(err(integrationUnavailable('Provider refused deletion')));

    expect(await configureOrganizationStripe(owner, replacement, h.deps)).toEqual(configuredStatus('••••5678', h.now()));
    expect(h.deps.payment.listOrganizationWebhookEndpoints).toHaveBeenCalledExactlyOnceWith(replacement);
    expect(h.remove.mock.calls).toEqual([
      [{ ...input, webhookEndpointId: endpointId }],
      ...(retryWithCurrentKey ? [[{ ...replacement, webhookEndpointId: endpointId }]] : []),
    ]);
    expect(vi.mocked(h.deps.logger.error).mock.calls).toEqual(markers.map((marker) => [marker]));
  });

  it.each([
    { inherited: false, missing: true }, { inherited: false, missing: false },
    { inherited: true, missing: true }, { inherited: true, missing: false },
  ])('removes the old endpoint with the replacement key when the old key is missing or unreadable: %j', async ({ inherited, missing }) => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_replacement_endpoint', webhookSecret: 'whsec_replacement', apiVersion: '2025-09-30.clover' }));
    const state = h.state('org-1', 'live');
    h.states.set('org-1:live', { ...state, inherited, key: missing ? null : state.key });
    h.deps.secretCrypto = { ...crypto, decrypt: () => err(integrationUnavailable('Stored key is unreadable')) };
    expect(await configureOrganizationStripe(owner, { ...input, restrictedKey: 'rk_live_replacement_5678' }, h.deps)).toMatchObject({ ok: true });
    expect(h.check).toHaveBeenCalledTimes(inherited ? 1 : 0);
    expect(h.remove).toHaveBeenCalledExactlyOnceWith({ organizationId: 'org-1', mode: 'live', restrictedKey: 'rk_live_replacement_5678', webhookEndpointId: endpointId });
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe('we_replacement_endpoint');
    expect(h.deps.logger.error).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'the replacement key without a same-account proof', unreadable: true, inherited: false, marker: true },
    { label: 'the replacement key after a same-account proof', unreadable: true, inherited: true, marker: false },
    { label: 'the old key', unreadable: false, inherited: false, marker: false },
  ])('treats an absent old endpoint seen with $label accordingly', async ({ unreadable, inherited, marker }) => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_replacement_endpoint', webhookSecret: 'whsec_replacement', apiVersion: '2025-09-30.clover' }));
    h.states.set('org-1:live', { ...h.state('org-1', 'live'), inherited });
    if (unreadable) h.deps.secretCrypto = { ...crypto, decrypt: () => err(integrationUnavailable('Stored key is unreadable')) };
    h.remove.mockResolvedValue(ok({ deleted: true, absent: true }));
    const result = await configureOrganizationStripe(owner, { ...input, restrictedKey: 'rk_live_replacement_5678' }, h.deps);
    expect(result).toEqual(configuredStatus('••••5678'));
    expect(h.remove).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ webhookEndpointId: endpointId }));
    if (marker) expect(h.deps.logger.error).toHaveBeenCalledExactlyOnceWith('[organization-stripe] old-endpoint-cleanup-incomplete');
    else expect(h.deps.logger.error).not.toHaveBeenCalled();
  });

  it('keeps idempotent success for a dedicated removal whose endpoint is already absent', async () => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.remove.mockResolvedValue(ok({ deleted: true, absent: true }));
    expect(await removeOrganizationStripeMode(owner, input, h.deps)).toEqual({ ok: true, value: { removed: true } });
    expect(h.deps.logger.error).not.toHaveBeenCalled();
  });

  it('throws a fixed error without provider cleanup when the save fails before registration', async () => {
    const h = harness();
    h.repository.configure = async () => { throw new Error(`${restrictedKey} ${secret} ${endpointId}`); };
    await expect(configureOrganizationStripe(owner, input, h.deps)).rejects.toThrow(/^Organization Stripe configuration could not be saved$/);
    expect(h.register).not.toHaveBeenCalled();
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.repository.reconcileConfiguration).not.toHaveBeenCalled();
  });

  it('deletes the registered endpoint behind the slot when the save rolled back and sanitizes the exception', async () => {
    const h = harness();
    h.repository.configure = h.registerThenThrow(`${restrictedKey} ${secret} ${endpointId}`);
    await expect(configureOrganizationStripe(owner, input, h.deps)).rejects.toThrow(/^Organization Stripe configuration could not be saved$/);
    expect(h.repository.reconcileConfiguration).toHaveBeenCalledExactlyOnceWith('org-1', expect.objectContaining({ mode: 'live', auditId: 'id-1' }));
    expect(h.remove).toHaveBeenCalledExactlyOnceWith({ organizationId: 'org-1', mode: 'live', restrictedKey, webhookEndpointId: endpointId });
    expect(h.audit).toEqual([]);
  });

  it('waits for a save that is still committing when the caller sees an error and keeps its endpoint', async () => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_committed', webhookSecret: 'whsec_committed', apiVersion: '2025-09-30.clover' }));
    const configure = h.repository.configure;
    const registered = deferred();
    const commit = deferred();
    let pending: Promise<unknown> = Promise.resolve();
    h.repository.configure = async (org, value) => {
      pending = configure(org, { ...value, register: async () => {
        const answer = await value.register();
        registered.resolve();
        await commit.promise;
        return answer;
      } });
      await registered.promise;
      throw new Error('Connection lost while the commit was outstanding');
    };
    const replacement = { ...input, restrictedKey: 'rk_live_replacement_5678' };
    const result = configureOrganizationStripe(owner, replacement, h.deps);
    await vi.waitFor(() => { expect(h.repository.reconcileConfiguration).toHaveBeenCalledTimes(1); });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe(endpointId);
    commit.resolve();
    expect(await result).toEqual(configuredStatus('••••5678'));
    await pending;
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe('we_committed');
    expect(h.remove).toHaveBeenCalledExactlyOnceWith({ ...input, webhookEndpointId: endpointId });
  });

  it('reports a committed configuration as committed when another one superseded it before reconciliation', async () => {
    const h = harness();
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_committed', webhookSecret: 'whsec_committed', apiVersion: '2025-09-30.clover' }));
    const configure = h.repository.configure;
    h.repository.configure = async (org, value) => {
      const saved = await configure(org, value);
      if (saved.status !== 'configured' || saved.state.endpoint === null) throw new Error('Expected a committed save');
      h.advanceMinutes(1);
      h.states.set('org-1:live', { ...saved.state, endpoint: { ...saved.state.endpoint, endpointId: 'we_superseding', updatedAt: h.now() } });
      throw new Error('Lost commit acknowledgement');
    };
    expect(await configureOrganizationStripe(owner, input, h.deps)).toEqual(configuredStatus('••••1234', '2026-11-25T12:01:00.000Z'));
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.deps.logger.error).not.toHaveBeenCalled();
  });

  it('answers success from the confirmed write while the database stays unavailable after the commit', async () => {
    const h = harness();
    const configure = h.repository.configure;
    h.repository.configure = async (org, value) => {
      const saved = await configure(org, value);
      const unavailable = async () => { throw new Error(`${restrictedKey} database unavailable`); };
      h.repository.readMode = unavailable;
      h.repository.sweep = unavailable;
      h.repository.reconcileConfiguration = unavailable;
      return saved;
    };
    h.deps.payment.listOrganizationWebhookEndpoints = async () => ok([{ webhookEndpointId: 'we_orphan', createdAt: '2026-11-25T11:00:00.000Z' }]);
    expect(await configureOrganizationStripe(owner, input, h.deps)).toEqual(configuredStatus('••••1234'));
    expect(h.deps.logger.error).toHaveBeenCalledExactlyOnceWith('[organization-stripe] sweep-incomplete');
    expect(h.remove).not.toHaveBeenCalled();
  });

  it.each(['refused', 'result-error', 'thrown'] as const)('keeps a committed rotation successful when old endpoint cleanup is %s', async (failure) => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_rotated', webhookSecret: 'whsec_rotated', apiVersion: '2025-09-30.clover' }));
    const remove = vi.fn<NonNullable<PaymentProvider['deleteOrganizationWebhookEndpoint']>>(async () => {
      if (failure === 'thrown') throw new Error(`${secret} ${endpointId}`);
      return failure === 'refused' ? ok({ deleted: false }) : err(integrationUnavailable(secret));
    });
    h.deps.payment.deleteOrganizationWebhookEndpoint = remove;
    const result = await configureOrganizationStripe(owner, { ...input, restrictedKey: 'rk_live_replacement_5678' }, h.deps);
    expect(result).toEqual(configuredStatus('••••5678'));
    expect(remove).toHaveBeenCalledExactlyOnceWith({ ...input, webhookEndpointId: endpointId });
    expect(h.deps.logger.error).toHaveBeenCalledExactlyOnceWith('[organization-stripe] old-endpoint-cleanup-incomplete');
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe('we_rotated');
  });

  it('skips the replaced endpoint and writes the old-endpoint marker when the locked step cannot take the slot', async () => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_rotated', webhookSecret: 'whsec_rotated', apiVersion: '2025-09-30.clover' }));
    h.repository.sweep = async () => ({ status: 'busy' });
    expect(await configureOrganizationStripe(owner, { ...input, restrictedKey: 'rk_live_replacement_5678' }, h.deps)).toEqual(configuredStatus('••••5678'));
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.deps.logger.error).toHaveBeenCalledExactlyOnceWith('[organization-stripe] old-endpoint-cleanup-incomplete');
  });

  it('decides the replaced endpoint on the row read under the slot and never deletes it while that row names it', async () => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    const replaced = h.state('org-1', 'live');
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_rotated', webhookSecret: 'whsec_rotated', apiVersion: '2025-09-30.clover' }));
    const read = vi.fn();
    h.repository.sweep = async (_org, config) => {
      read();
      return { status: 'swept', complete: await config.removeOrphans(replaced) };
    };
    expect(await configureOrganizationStripe(owner, { ...input, restrictedKey: 'rk_live_replacement_5678' }, h.deps)).toEqual(configuredStatus('••••5678'));
    expect(read).toHaveBeenCalledTimes(1);
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.deps.logger.error).not.toHaveBeenCalled();
  });

  it.each(['refused', 'result-error', 'thrown'] as const)('reports an incomplete rollback cleanup with a fixed marker when deletion is %s', async (failure) => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_uncommitted', webhookSecret: 'whsec_uncommitted', apiVersion: '2025-09-30.clover' }));
    h.repository.configure = h.registerThenThrow(secret);
    if (failure === 'refused') h.remove.mockResolvedValue(ok({ deleted: false }));
    else if (failure === 'result-error') h.remove.mockResolvedValue(err(integrationUnavailable(secret)));
    else h.remove.mockRejectedValue(new Error(secret));
    const result = await configureOrganizationStripe(owner, input, h.deps);
    expect(result).toEqual({ ok: false, error: { code: 'integration_unavailable', message: 'Organization Stripe configuration cleanup is incomplete' } });
    expect(h.deps.logger.error).toHaveBeenCalledExactlyOnceWith('[organization-stripe] cleanup-incomplete');
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe(endpointId);
    expect(h.remove).toHaveBeenCalledExactlyOnceWith({ organizationId: 'org-1', mode: 'live', restrictedKey, webhookEndpointId: 'we_uncommitted' });
    expectNoSecrets(result);
  });

  it.each(['throws', 'cannot take the slot'] as const)('deletes nothing when the reconciliation %s', async (failure) => {
    const h = harness();
    h.repository.configure = h.registerThenThrow(secret);
    h.repository.reconcileConfiguration = failure === 'throws'
      ? async () => { throw new Error(secret); }
      : async () => ({ status: 'busy' });
    expect(await configureOrganizationStripe(owner, input, h.deps)).toEqual({ ok: false, error: { code: 'integration_unavailable', message: 'Organization Stripe configuration cleanup could not be confirmed' } });
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.deps.logger.error).toHaveBeenCalledExactlyOnceWith('[organization-stripe] cleanup-state-unavailable');
  });

  it.each(['configuration_changed', 'organization_suspended', 'organization_owner_required', 'provider_account_mismatch'] as const)('performs no registration and no compensation when the locked transaction refuses %s', async (status) => {
    const h = harness();
    h.repository.configure = async () => ({ status });
    expect(await configureOrganizationStripe(owner, input, h.deps)).toMatchObject({ ok: false, error: { code: status === 'configuration_changed' || status === 'provider_account_mismatch' ? 'conflict' : 'forbidden' } });
    expect(h.register).not.toHaveBeenCalled();
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.audit).toEqual([]);
  });

  it('answers a provider registration failure inside the transaction without compensation', async () => {
    const h = harness();
    h.register.mockResolvedValue(err(integrationUnavailable(secret)));
    expect(await configureOrganizationStripe(owner, input, h.deps)).toEqual({ ok: false, error: { code: 'integration_unavailable', message: 'Organization Stripe operation failed' } });
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.state('org-1', 'live').endpoint).toBeNull();
  });

  it('refuses removal while inherited without contacting the provider', async () => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.states.set('org-1:live', { ...h.state('org-1', 'live'), inherited: true });
    expect(await removeOrganizationStripeMode(owner, input, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.remove).not.toHaveBeenCalled();
  });

  it('removes only the selected mode and keeps response and audit secret-free', async () => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    await configureOrganizationStripe(owner, { ...input, mode: 'test', restrictedKey: 'rk_test_private_value_5678' }, h.deps);
    expect(h.register).toHaveBeenLastCalledWith({ organizationId: 'org-1', mode: 'test', restrictedKey: 'rk_test_private_value_5678', webhookUrl: 'https://platform.example.test/api/webhooks/stripe-organization/org-1?mode=test' });
    const removed = await removeOrganizationStripeMode(owner, input, h.deps);
    expect(removed).toEqual({ ok: true, value: { removed: true } });
    expect(h.state('org-1', 'live').key).toBeNull();
    expect(h.state('org-1', 'test').key).not.toBeNull();
    expectNoSecrets([removed, h.audit]);
  });

  it('sanitizes provider Result failures and thrown exceptions', async () => {
    const h = harness();
    h.deps.payment.probeOrganizationStripePermissions = async () => err(integrationUnavailable(`${restrictedKey} ${secret} ${endpointId}`));
    const result = await configureOrganizationStripe(owner, input, h.deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    expectNoSecrets(result);
    h.probe.mockRejectedValue(new Error(`${restrictedKey} ${secret} ${endpointId}`));
    h.deps.payment.probeOrganizationStripePermissions = h.probe;
    expectNoSecrets(await configureOrganizationStripe(owner, input, h.deps));
  });
});

const minutesBefore = (minutes: number) => new Date(Date.parse(at) - minutes * 60 * 1000).toISOString();
const sweepHarness = () => {
  const h = harness();
  const provider = new Map<string, string>();
  let registered = 0;
  h.register.mockImplementation(async () => {
    const webhookEndpointId = `we_registered_${String(++registered)}`;
    provider.set(webhookEndpointId, h.now());
    return ok({ webhookEndpointId, webhookSecret: `whsec_registered_${String(registered)}`, apiVersion: '2025-09-30.clover' });
  });
  h.remove.mockImplementation(async ({ webhookEndpointId }) => {
    provider.delete(webhookEndpointId);
    return ok({ deleted: true });
  });
  const list = vi.fn<NonNullable<PaymentProvider['listOrganizationWebhookEndpoints']>>(async () => ok(
    [...provider].map(([webhookEndpointId, createdAt]) => ({ webhookEndpointId, createdAt })),
  ));
  h.deps.payment.listOrganizationWebhookEndpoints = list;
  const deletionRequested = (webhookEndpointId: string) => h.remove.mock.calls.some(([call]) => call.webhookEndpointId === webhookEndpointId);
  return { ...h, provider, list, deletionRequested };
};

describe('organization Stripe orphan sweep', () => {
  it('deletes an aged orphan at the next configuration and keeps the current and the recent endpoints', async () => {
    const h = sweepHarness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.provider.set('we_orphan_aged', minutesBefore(15));
    h.provider.set('we_orphan_recent', minutesBefore(14.99));
    const result = await configureOrganizationStripe(owner, input, h.deps);
    expect(result).toEqual(configuredStatus('••••1234'));
    expect(h.list).toHaveBeenLastCalledWith({ organizationId: 'org-1', mode: 'live', restrictedKey });
    expect(h.deletionRequested('we_orphan_aged')).toBe(true);
    expect(h.deletionRequested('we_orphan_recent')).toBe(false);
    expect(h.deletionRequested('we_registered_2')).toBe(false);
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe('we_registered_2');
    expect([...h.provider.keys()].sort()).toEqual(['we_orphan_recent', 'we_registered_2']);
    expect(h.deps.logger.error).not.toHaveBeenCalled();
  });

  it('keeps the endpoint the stored row names even when it is older than the grace period', async () => {
    const h = sweepHarness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.register.mockImplementation(async () => {
      h.provider.set('we_current_aged', minutesBefore(60));
      return ok({ webhookEndpointId: 'we_current_aged', webhookSecret: 'whsec_current_aged', apiVersion: '2025-09-30.clover' });
    });
    expect(await configureOrganizationStripe(owner, input, h.deps)).toMatchObject({ ok: true });
    expect(h.deletionRequested('we_current_aged')).toBe(false);
    expect(h.provider.has('we_current_aged')).toBe(true);
  });

  it('never deletes the endpoint of a configuration in flight, even after its registration ages past the grace period', async () => {
    const h = sweepHarness();
    const listing = deferred();
    const listed = deferred();
    const list = h.list.getMockImplementation();
    if (list === undefined) throw new Error('Missing listing');
    h.list.mockImplementationOnce(async (value) => {
      listed.resolve();
      await listing.promise;
      return list(value);
    });
    const first = configureOrganizationStripe(owner, input, h.deps);
    await listed.promise;
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe('we_registered_1');
    const configure = h.repository.configure;
    const registeredSecond = deferred();
    const commitSecond = deferred();
    h.repository.configure = async (org, value) => configure(org, { ...value, register: async () => {
      const answer = await value.register();
      registeredSecond.resolve();
      await commitSecond.promise;
      return answer;
    } });
    const second = configureOrganizationStripe(owner, { ...input, restrictedKey: 'rk_live_second_5678' }, h.deps);
    await registeredSecond.promise;
    expect(h.provider.has('we_registered_2')).toBe(true);
    h.advanceMinutes(16);
    listing.resolve();
    await vi.waitFor(() => { expect(h.repository.sweep).toHaveBeenCalledTimes(1); });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.deletionRequested('we_registered_2')).toBe(false);
    commitSecond.resolve();
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: true });
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe('we_registered_2');
    expect(h.deletionRequested('we_registered_2')).toBe(false);
    expect(h.provider.has('we_registered_2')).toBe(true);
    expect(h.provider.has('we_registered_1')).toBe(false);
  });

  it('skips the sweep without a marker when another operation holds the slot', async () => {
    const h = sweepHarness();
    h.provider.set('we_orphan_aged', minutesBefore(30));
    h.repository.sweep = async () => ({ status: 'busy' });
    expect(await configureOrganizationStripe(owner, input, h.deps)).toEqual(configuredStatus('••••1234'));
    expect(h.list).toHaveBeenCalledTimes(1);
    expect(h.provider.has('we_orphan_aged')).toBe(true);
    expect(h.deps.logger.error).not.toHaveBeenCalled();
  });

  it('deletes every aged endpoint of the mode after a removal has committed, with the removed key', async () => {
    const h = sweepHarness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.provider.set('we_orphan_aged', minutesBefore(30));
    h.provider.set('we_orphan_recent', minutesBefore(1));
    const listedBeforeCommit = vi.fn();
    const removeTransaction = h.repository.remove;
    h.repository.remove = async (org, value) => {
      const answer = await removeTransaction(org, value);
      listedBeforeCommit(h.list.mock.calls.length);
      return answer;
    };
    expect(await removeOrganizationStripeMode(owner, input, h.deps)).toEqual({ ok: true, value: { removed: true } });
    expect(listedBeforeCommit).toHaveBeenCalledWith(1);
    expect(h.list).toHaveBeenCalledTimes(2);
    expect(h.list).toHaveBeenLastCalledWith({ organizationId: 'org-1', mode: 'live', restrictedKey });
    expect(h.deletionRequested('we_orphan_aged')).toBe(true);
    expect([...h.provider.keys()]).toEqual(['we_orphan_recent']);
    expect(h.state('org-1', 'live')).toEqual({ key: null, endpoint: null, inherited: false });
  });

  it('does not sweep after a refused removal', async () => {
    const h = sweepHarness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.provider.set('we_orphan_aged', minutesBefore(30));
    h.states.set('org-1:live', { ...h.state('org-1', 'live'), inherited: true });
    expect(await removeOrganizationStripeMode(owner, input, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.list).toHaveBeenCalledTimes(1);
    expect(h.provider.has('we_orphan_aged')).toBe(true);
  });

  it('does not sweep after a refused configuration', async () => {
    const h = sweepHarness();
    h.provider.set('we_orphan_aged', minutesBefore(30));
    h.repository.configure = async () => ({ status: 'configuration_changed' });
    expect(await configureOrganizationStripe(owner, input, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.list).not.toHaveBeenCalled();
    expect(h.provider.has('we_orphan_aged')).toBe(true);
  });

  const sensitive = 'rk_live_private_value_1234 whsec_private_value we_private_endpoint we_orphan_aged';
  it.each([
    ['listing returns an error', (h: ReturnType<typeof sweepHarness>) => { h.list.mockResolvedValue(err(integrationUnavailable(sensitive))); }],
    ['listing throws', (h: ReturnType<typeof sweepHarness>) => { h.list.mockRejectedValue(new Error(sensitive)); }],
    ['deletion returns an error', (h: ReturnType<typeof sweepHarness>) => { h.remove.mockImplementation(async () => err(integrationUnavailable(sensitive))); }],
    ['deletion throws', (h: ReturnType<typeof sweepHarness>) => { h.remove.mockRejectedValue(new Error(sensitive)); }],
    ['deletion is refused', (h: ReturnType<typeof sweepHarness>) => { h.remove.mockResolvedValue(ok({ deleted: false })); }],
    ['committed row cannot be read under the slot lock', (h: ReturnType<typeof sweepHarness>) => {
      h.repository.sweep = async () => { throw new Error(sensitive); };
    }],
  ] as const)('keeps a committed configuration and its answer when the %s and writes one fixed marker', async (_label, fail) => {
    const h = sweepHarness();
    h.provider.set('we_orphan_aged', minutesBefore(30));
    fail(h);
    const result = await configureOrganizationStripe(owner, input, h.deps);
    expect(result).toEqual(configuredStatus('••••1234'));
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe('we_registered_1');
    expect(h.audit).toMatchObject([{ kind: 'stripe.credential_configured' }]);
    expect(h.deps.logger.error).toHaveBeenCalledExactlyOnceWith('[organization-stripe] sweep-incomplete');
    const trace = JSON.stringify([result, h.audit, vi.mocked(h.deps.logger.error).mock.calls]);
    for (const value of [restrictedKey, secret, endpointId, 'we_orphan_aged', 'we_registered_1', 'whsec_registered_1']) expect(trace).not.toContain(value);
  });

  it.each([
    ['listing fails', (h: ReturnType<typeof sweepHarness>) => { h.list.mockRejectedValue(new Error(sensitive)); }],
    ['deletion fails', (h: ReturnType<typeof sweepHarness>) => {
      h.remove.mockImplementation(async ({ webhookEndpointId }) => {
        if (webhookEndpointId === 'we_orphan_aged') throw new Error(sensitive);
        h.provider.delete(webhookEndpointId);
        return ok({ deleted: true });
      });
    }],
  ] as const)('keeps a committed removal and its answer when the sweep %s', async (_label, fail) => {
    const h = sweepHarness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.provider.set('we_orphan_aged', minutesBefore(30));
    fail(h);
    const result = await removeOrganizationStripeMode(owner, input, h.deps);
    expect(result).toEqual({ ok: true, value: { removed: true } });
    expect(h.state('org-1', 'live')).toEqual({ key: null, endpoint: null, inherited: false });
    expect(h.deps.logger.error).toHaveBeenCalledExactlyOnceWith('[organization-stripe] sweep-incomplete');
    const trace = JSON.stringify([result, h.audit, vi.mocked(h.deps.logger.error).mock.calls]);
    for (const value of [restrictedKey, secret, 'we_orphan_aged', 'we_registered_1']) expect(trace).not.toContain(value);
  });
});
