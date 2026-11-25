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

  it('keeps a committed endpoint when its transaction acknowledgement is lost', async () => {
    const h = harness();
    await configureOrganizationStripe(owner, input, h.deps);
    h.register.mockResolvedValue(ok({ webhookEndpointId: 'we_committed', webhookSecret: 'whsec_committed', apiVersion: '2025-09-30.clover' }));
    const configure = h.repository.configure;
    h.repository.configure = async (org, value) => { await configure(org, value); throw new Error('Lost commit acknowledgement'); };
    await expect(configureOrganizationStripe(owner, input, h.deps)).rejects.toThrow('Organization Stripe configuration could not be saved');
    expect(h.state('org-1', 'live').endpoint?.endpointId).toBe('we_committed');
    expect(h.remove).not.toHaveBeenCalled();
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
