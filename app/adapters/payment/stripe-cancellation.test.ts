import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import { ok } from '#core/domain/index.js';
import { createStripePaymentProvider } from './stripe.js';

const raw = (patch: Record<string, unknown> = {}) => ({
  id: 'sub_example', status: 'active', livemode: true, cancel_at_period_end: false,
  schedule: null, cancel_at: null, ended_at: null, customer: 'cus_example', metadata: { tenantId: 'workspace-example' },
  items: { data: [{ current_period_end: 901929600 }] }, ...patch,
});
const setup = (body: unknown, status = 200) => {
  const requests: Request[] = [];
  const resolve = vi.fn(async () => ok('rk_live_unused'));
  const client = new Stripe('rk_live_example', { maxNetworkRetries: 2, httpClient: Stripe.createFetchHttpClient(async (url: string, init?: RequestInit) => {
    requests.push(new Request(url, init));
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) });
  const retrieve = vi.spyOn(client.subscriptions, 'retrieve');
  const cancel = vi.spyOn(client.subscriptions, 'cancel');
  const update = vi.spyOn(client.subscriptions, 'update');
  const provider = createStripePaymentProvider({ resolver: { resolve }, workspaceResolver: { scope: 'workspace', resolve }, clientFactory: () => client });
  return { requests, provider, retrieve, cancel, update, resolve };
};
const input = { tenantId: 'workspace-example', mode: 'live' as const, providerSubscriptionId: 'sub_example' };
const credential = { restrictedKey: 'rk_live_example' };

describe('shared Stripe cancellation boundary', () => {
  it('uses the explicit credential for a bounded, zero-retry read without adoption-policy restrictions', async () => {
    const h = setup(raw({ status: 'paused' }));
    const result = await h.provider.readSubscriptionForCancellation?.(input, credential);
    expect(result).toMatchObject({ kind: 'observed', state: { status: 'paused', mode: 'live', metadataTenantId: 'workspace-example' } });
    expect(h.retrieve).toHaveBeenCalledWith('sub_example', {}, { timeout: 10_000, maxNetworkRetries: 0 });
    expect(h.resolve).not.toHaveBeenCalled();
  });
  it.each(['now', 'period_end'] as const)('makes only the cancellation-only %s write with bounded zero-retry options', async (timing) => {
    const h = setup(raw(timing === 'now' ? { status: 'canceled' } : { cancel_at_period_end: true }));
    const result = await h.provider.cancelSubscription({ ...input, timing, idempotencyKey: 'subscription-cancel-example' }, credential);
    expect(result).toMatchObject({ ok: true, value: { outcome: { kind: 'observed' } } });
    const options = { timeout: 10_000, maxNetworkRetries: 0, idempotencyKey: 'subscription-cancel-example' };
    if (timing === 'now') { expect(h.cancel).toHaveBeenCalledWith('sub_example', {}, options); expect(h.update).not.toHaveBeenCalled(); }
    else { expect(h.update).toHaveBeenCalledWith('sub_example', { cancel_at_period_end: true }, options); expect(h.cancel).not.toHaveBeenCalled(); }
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]?.headers.get('idempotency-key')).toBe('subscription-cancel-example');
    expect(h.resolve).not.toHaveBeenCalled();
  });
  it.each([
    [404, { code: 'resource_missing', message: 'No such subscription' }, 'missing'],
    [400, { message: 'This is an already canceled subscription' }, 'missing'],
    [403, { code: 'permission_denied', message: 'Permission denied' }, 'refused'],
    [400, { message: 'Paused subscriptions cannot be scheduled' }, 'refused'],
    [500, { message: 'Provider failed' }, 'unknown'],
    [429, { message: 'Too many requests' }, 'unknown'],
  ] as const)('does not turn provider failure %s into staff confirmation (%s)', async (status, error, kind) => {
    const h = setup({ error: { type: 'invalid_request_error', ...error } }, status);
    expect(await h.provider.cancelSubscription({ ...input, timing: 'now', idempotencyKey: 'key-example' }, credential)).toMatchObject({ ok: true, value: { canceled: false, alreadySettled: false, outcome: { kind } } });
    expect(h.requests).toHaveLength(1);
  });
  it.each([
    [404, { code: 'resource_missing', message: 'No such subscription' }],
    [400, { message: 'This is an already canceled subscription' }],
  ] as const)('preserves legacy immediate missing-object behavior for %s', async (status, error) => {
    const h = setup({ error: { type: 'invalid_request_error', ...error } }, status);
    expect(await h.provider.cancelSubscription({ ...input, idempotencyKey: 'legacy-example' }, credential)).toEqual(ok({ canceled: true, alreadySettled: true }));
  });
  it.each([false, true])('preserves legacy immediate DELETE and inherited request options (explicit credential=%s)', async (explicit) => {
    const h = setup(raw({ status: 'canceled' }));
    expect(await h.provider.cancelSubscription({ ...input, idempotencyKey: 'legacy-example' }, explicit ? credential : undefined)).toEqual(ok({ canceled: true, alreadySettled: false }));
    expect(h.cancel).toHaveBeenCalledExactlyOnceWith('sub_example', {}, { idempotencyKey: 'legacy-example' });
    expect(h.update).not.toHaveBeenCalled(); expect(h.retrieve).not.toHaveBeenCalled();
    expect(h.requests).toHaveLength(1); expect(h.requests[0]?.method).toBe('DELETE');
    expect(h.resolve).toHaveBeenCalledTimes(explicit ? 0 : 1);
  });
  it('keeps the legacy client retry policy instead of the staff zero-retry override', async () => {
    const h = setup({ error: { type: 'api_error', message: 'Provider failed' } }, 500);
    expect(await h.provider.cancelSubscription({ ...input, idempotencyKey: 'legacy-example' })).toMatchObject({ ok: false });
    expect(h.cancel).toHaveBeenCalledExactlyOnceWith('sub_example', {}, { idempotencyKey: 'legacy-example' });
    expect(h.requests).toHaveLength(3); expect(h.requests.every((request) => request.method === 'DELETE')).toBe(true);
    expect(h.update).not.toHaveBeenCalled();
  });
  it('refuses staff writes without an explicitly resolved credential', async () => {
    const h = setup(raw());
    expect(await h.provider.cancelSubscription({ ...input, timing: 'now', idempotencyKey: 'key-example' })).toMatchObject({ ok: false });
    expect(h.requests).toHaveLength(0);
  });
  it.each([{}, raw({ items: { data: [] } }), raw({ livemode: undefined }), raw({ current_period_end: 9e99 })])('rejects unusable successful provider observations', async (body) => {
    const h = setup(body);
    expect(await h.provider.readSubscriptionForCancellation?.(input, credential)).toEqual({ kind: 'unknown', diagnostic: 'invalid_observation' });
  });
  it('preserves independent custom cancel_at without treating it as a period-end confirmation', async () => {
    const h = setup(raw({ cancel_at: 901000000 }));
    expect(await h.provider.readSubscriptionForCancellation?.(input, credential)).toMatchObject({ kind: 'observed', state: { cancelAt: new Date(901000000000).toISOString(), cancelAtPeriodEnd: false } });
  });
  it.each([raw({ items: { data: [{ current_period_end: 901929600 }, { current_period_end: 902000000 }] } }), raw({ current_period_end: 902000000 })])('refuses ambiguous billing periods instead of selecting the earliest item', async (body) => {
    const h = setup(body);
    expect(await h.provider.readSubscriptionForCancellation?.(input, credential)).toEqual({ kind: 'unknown', diagnostic: 'ambiguous_period' });
  });
  it.each([{ schedule: undefined }, { cancel_at: undefined }, { ended_at: undefined }, { metadata: { tenantId: '' } }])('refuses missing scheduling or malformed ownership evidence %j', async (patch) => {
    const h = setup(raw(patch));
    expect(await h.provider.readSubscriptionForCancellation?.(input, credential)).toEqual({ kind: 'unknown', diagnostic: 'invalid_observation' });
  });
  it('retains an attached schedule reference so the use case can refuse unsupported control', async () => {
    const h = setup(raw({ schedule: { id: 'schedule-example' } }));
    expect(await h.provider.readSubscriptionForCancellation?.(input, credential)).toMatchObject({ kind: 'observed', state: { scheduleId: 'schedule-example' } });
  });
  it('accepts actual terminal end evidence without inventing a future period', async () => {
    const h = setup(raw({ status: 'canceled', items: { data: [] }, ended_at: 901000000 }));
    expect(await h.provider.readSubscriptionForCancellation?.(input, credential)).toMatchObject({ kind: 'observed', state: { status: 'canceled', currentPeriodEnd: new Date(901000000000).toISOString(), endedAt: new Date(901000000000).toISOString() } });
  });
  it('retains the payment mode of the provider object for independent core verification', async () => {
    const h = setup(raw({ livemode: false }));
    expect(await h.provider.readSubscriptionForCancellation?.({ ...input, mode: 'test' }, { restrictedKey: 'rk_test_example' })).toMatchObject({ kind: 'observed', state: { mode: 'test' } });
  });
});
