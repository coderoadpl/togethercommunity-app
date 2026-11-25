import { describe, expect, it, vi } from 'vitest';

import { err, integrationUnavailable, ok, type OrganizationAuditEvent, type StripeMode, type StripePermissionCheck } from '#core/domain/index.js';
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
const harness = () => {
  let next = 0;
  const states = new Map<string, OrganizationStripeModeState>();
  const audit: Omit<OrganizationAuditEvent, 'organizationId'>[] = [];
  const state = (org: string, mode: StripeMode) => states.get(`${org}:${mode}`) ?? { key: null, endpoint: null, inherited: false };
  const repository: OrganizationStripeRepository = {
    readMode: vi.fn(async (org, mode) => state(org, mode)),
    configure: vi.fn<OrganizationStripeRepository['configure']>(async (org, config) => {
      const previous = state(org, config.mode);
      states.set(`${org}:${config.mode}`, { key: { ...config.key, organizationId: org }, endpoint: config.endpoint, inherited: previous.inherited });
      audit.push(config.audit);
      return { status: 'configured' };
    }),
    remove: vi.fn<OrganizationStripeRepository['remove']>(async (org, config) => {
      const current = state(org, config.mode);
      if (current.inherited) return { status: 'config_inherited' };
      const result = await config.removeEndpoint(current);
      if (!result.ok) return { status: 'provider_failed', error: result.error };
      states.delete(`${org}:${config.mode}`);
      audit.push(config.audit);
      return { status: 'removed' };
    }),
  };
  const checks: StripePermissionCheck[] = [{ resource: 'Webhook Endpoints', permission: 'write', status: 'ok' }];
  const probe = vi.fn(async () => ok(checks));
  const register = vi.fn(async () => ok({ webhookEndpointId: endpointId, webhookSecret: secret, apiVersion: '2025-09-30.clover' }));
  const remove = vi.fn(async () => ok({ deleted: true }));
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
  const deps = { organizationStripe: repository, payment, secretCrypto: crypto, clock: { nowIso: () => at }, ids: { nextId: () => `id-${++next}` }, appBaseUrl: 'https://platform.example.test/base', logger: { error: vi.fn() } };
  return { deps, repository, audit, states, state, probe, register, remove, check };
};

const expectNoSecrets = (value: unknown) => {
  const text = JSON.stringify(value);
  for (const sensitive of [restrictedKey, secret, endpointId]) expect(text).not.toContain(sensitive);
};

describe('organization Stripe configuration', () => {
  it('stores encrypted values, returns only a masked view and writes the existing audit kind', async () => {
    const h = harness();
    const result = await configureOrganizationStripe(owner, input, h.deps);
    expect(result).toEqual({ ok: true, value: { mode: 'live', maskedKeyPreview: '••••1234', endpointConfigured: true, apiVersion: '2025-09-30.clover', updatedAt: at } });
    expect(h.register).toHaveBeenCalledWith({ organizationId: 'org-1', mode: 'live', restrictedKey, webhookUrl: 'https://platform.example.test/api/webhooks/stripe-organization/org-1' });
    expect(h.state('org-1', 'live').key).toMatchObject({ ciphertext: `encrypted:${restrictedKey}`, key: 'stripe.restrictedKey' });
    expect(h.state('org-1', 'live').endpoint).toMatchObject({ ciphertext: `encrypted:${secret}`, endpointId });
    expect(h.audit).toMatchObject([{ kind: 'stripe.credential_configured', data: { mode: 'live', keyPreview: '••••1234', rotated: false } }]);
    expectNoSecrets([result, h.audit, await getOrganizationStripeStatus(owner, { organizationId: 'org-1' }, h.deps)]);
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

  it.each([
    { inherited: false, missing: true }, { inherited: false, missing: false },
    { inherited: true, missing: true }, { inherited: true, missing: false },
  ])('restores a missing or unreadable key without needing it for registration: %j', async ({ inherited, missing }) => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    const state = h.state('org-1', 'live');
    h.states.set('org-1:live', { ...state, inherited, key: missing ? null : state.key });
    h.deps.secretCrypto = { ...crypto, decrypt: () => err(integrationUnavailable('Stored key is unreadable')) };
    expect(await configureOrganizationStripe(owner, { ...input, restrictedKey: 'rk_live_replacement_5678' }, h.deps)).toMatchObject({ ok: true });
    expect(h.check).toHaveBeenCalledTimes(inherited ? 1 : 0);
    expect(h.remove).toHaveBeenCalledTimes(1);
    expect(h.remove).toHaveBeenCalledWith({ organizationId: 'org-1', mode: 'live', restrictedKey: 'rk_live_replacement_5678', webhookEndpointId: endpointId });
  });

  it('cleans up a newly registered endpoint when the transaction throws and sanitizes the exception', async () => {
    const h = harness();
    h.repository.configure = async () => { throw new Error(`${restrictedKey} ${secret} ${endpointId}`); };
    await expect(configureOrganizationStripe(owner, input, h.deps)).rejects.toThrow('Organization Stripe configuration could not be saved');
    expect(h.remove).toHaveBeenCalledWith({ organizationId: 'org-1', mode: 'live', restrictedKey, webhookEndpointId: endpointId });
    expect(h.audit).toEqual([]);
  });

  it('completes a committed rotation when its transaction acknowledgement is lost', async () => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_committed', webhookSecret: 'whsec_committed', apiVersion: '2025-09-30.clover' }));
    const configure = h.repository.configure;
    h.repository.configure = async (org, value) => { await configure(org, value); throw new Error('Lost commit acknowledgement'); };
    const list = vi.fn<NonNullable<PaymentProvider['listOrganizationWebhookEndpoints']>>(async () =>
      ok([{ webhookEndpointId: 'we_orphan', createdAt: '2026-11-25T11:00:00.000Z' }]));
    h.deps.payment.listOrganizationWebhookEndpoints = list;
    const replacement = { ...input, restrictedKey: 'rk_live_replacement_5678' };
    expect(await configureOrganizationStripe(owner, replacement, h.deps)).toEqual({
      ok: true, value: { mode: 'live', maskedKeyPreview: '••••5678', endpointConfigured: true, apiVersion: '2025-09-30.clover', updatedAt: at },
    });
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe('we_committed');
    expect(list).toHaveBeenCalledExactlyOnceWith(replacement);
    expect(h.remove).toHaveBeenCalledBefore(list);
    expect(h.remove.mock.calls).toEqual([
      [{ ...input, webhookEndpointId: endpointId }],
      [{ ...replacement, webhookEndpointId: 'we_orphan' }],
    ]);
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
    expect(result).toEqual({
      ok: true, value: { mode: 'live', maskedKeyPreview: '••••5678', endpointConfigured: true, apiVersion: '2025-09-30.clover', updatedAt: at },
    });
    expect(remove).toHaveBeenCalledExactlyOnceWith({ ...input, webhookEndpointId: endpointId });
    expect(h.deps.logger.error).toHaveBeenCalledExactlyOnceWith('[organization-stripe] old-endpoint-cleanup-incomplete');
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe('we_rotated');
  });

  it.each(['refused', 'result-error', 'thrown'] as const)('reports incomplete compensation with a fixed marker when deletion is %s', async (failure) => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_uncommitted', webhookSecret: 'whsec_uncommitted', apiVersion: '2025-09-30.clover' }));
    h.repository.configure = async () => ({ status: 'configuration_changed' });
    if (failure === 'refused') h.remove.mockResolvedValue(ok({ deleted: false }));
    else if (failure === 'result-error') h.deps.payment.deleteOrganizationWebhookEndpoint = async () => err(integrationUnavailable(secret));
    else h.remove.mockRejectedValue(new Error(secret));
    const result = await configureOrganizationStripe(owner, input, h.deps);
    expect(result).toEqual({ ok: false, error: { code: 'integration_unavailable', message: 'Organization Stripe configuration cleanup is incomplete' } });
    expect(h.deps.logger.error).toHaveBeenCalledExactlyOnceWith('[organization-stripe] cleanup-incomplete');
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe(endpointId);
    if (failure !== 'result-error') expect(h.remove).toHaveBeenCalledWith({ organizationId: 'org-1', mode: 'live', restrictedKey, webhookEndpointId: 'we_uncommitted' });
    expectNoSecrets(result);
  });

  it('does not delete an endpoint when the committed state cannot be read back', async () => {
    const h = harness();
    h.repository.configure = async () => {
      h.repository.readMode = async () => { throw new Error(secret); };
      throw new Error(secret);
    };
    expect(await configureOrganizationStripe(owner, input, h.deps)).toEqual({ ok: false, error: { code: 'integration_unavailable', message: 'Organization Stripe configuration cleanup could not be confirmed' } });
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.deps.logger.error).toHaveBeenCalledExactlyOnceWith('[organization-stripe] cleanup-state-unavailable');
  });

  it.each(['configuration_changed', 'organization_suspended', 'organization_owner_required', 'provider_account_mismatch'] as const)('cleans up when the locked transaction refuses %s', async (status) => {
    const h = harness();
    h.repository.configure = async () => ({ status });
    expect(await configureOrganizationStripe(owner, input, h.deps)).toMatchObject({ ok: false });
    expect(h.remove).toHaveBeenCalledTimes(1);
    expect(h.audit).toEqual([]);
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
    provider.set(webhookEndpointId, at);
    return ok({ webhookEndpointId, webhookSecret: `whsec_registered_${String(registered)}`, apiVersion: '2025-09-30.clover' });
  });
  const remove = vi.fn<NonNullable<PaymentProvider['deleteOrganizationWebhookEndpoint']>>(async ({ webhookEndpointId }) => {
    provider.delete(webhookEndpointId);
    return ok({ deleted: true });
  });
  const list = vi.fn<NonNullable<PaymentProvider['listOrganizationWebhookEndpoints']>>(async () => ok(
    [...provider].map(([webhookEndpointId, createdAt]) => ({ webhookEndpointId, createdAt })),
  ));
  h.deps.payment.deleteOrganizationWebhookEndpoint = remove;
  h.deps.payment.listOrganizationWebhookEndpoints = list;
  const deletionRequested = (webhookEndpointId: string) => remove.mock.calls.some(([call]) => call.webhookEndpointId === webhookEndpointId);
  return { ...h, remove, provider, list, deletionRequested };
};

describe('organization Stripe orphan sweep', () => {
  it('deletes an aged orphan at the next configuration and keeps the current and the recent endpoints', async () => {
    const h = sweepHarness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.provider.set('we_orphan_aged', minutesBefore(15));
    h.provider.set('we_orphan_recent', minutesBefore(14.99));
    const result = await configureOrganizationStripe(owner, input, h.deps);
    expect(result).toEqual({ ok: true, value: { mode: 'live', maskedKeyPreview: '••••1234', endpointConfigured: true, apiVersion: '2025-09-30.clover', updatedAt: at } });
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

  it('never deletes the endpoint of a concurrent configuration that registered and has not committed', async () => {
    const h = sweepHarness();
    const committed = h.repository.configure;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    h.repository.configure = async (org, value) => {
      calls += 1;
      if (calls === 1) await gate;
      return committed(org, value);
    };
    const first = configureOrganizationStripe(owner, input, h.deps);
    await vi.waitFor(() => { expect(h.provider.has('we_registered_1')).toBe(true); });
    expect(await configureOrganizationStripe(owner, input, h.deps)).toMatchObject({ ok: true });
    expect(h.list).toHaveBeenCalledTimes(1);
    expect(h.deletionRequested('we_registered_1')).toBe(false);
    expect(h.provider.has('we_registered_1')).toBe(true);
    release();
    expect(await first).toMatchObject({ ok: true });
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe('we_registered_1');
    expect(h.deletionRequested('we_registered_1')).toBe(false);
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
    ['the committed row cannot be read', (h: ReturnType<typeof sweepHarness>) => {
      const read = h.repository.readMode;
      let reads = 0;
      h.repository.readMode = async (org, mode) => {
        reads += 1;
        if (reads === 2) throw new Error(sensitive);
        return read(org, mode);
      };
    }],
  ] as const)('keeps a committed configuration and its answer when the %s and writes one fixed marker', async (_label, fail) => {
    const h = sweepHarness();
    h.provider.set('we_orphan_aged', minutesBefore(30));
    fail(h);
    const result = await configureOrganizationStripe(owner, input, h.deps);
    expect(result).toEqual({ ok: true, value: { mode: 'live', maskedKeyPreview: '••••1234', endpointConfigured: true, apiVersion: '2025-09-30.clover', updatedAt: at } });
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
