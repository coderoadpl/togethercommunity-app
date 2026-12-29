import { describe, expect, it, vi } from 'vitest';
import {
  memberSubscriptionSchema, ok, sha256HexOfBytes, type CancellationProviderState,
  type CancellationSource, type CreateSubscriptionCancellation,
} from '#core/domain/index.js';
import { marketingContactCtx } from '../testing/marketing-contact-fakes.js';
import type { SubscriptionCancellationRepository, SubscriptionCancellationState } from '../subscription-cancellation-ports.js';
import { createSubscriptionCancellation, previewSubscriptionCancellation, listSubscriptionCancellations, type SubscriptionCancellationDeps } from './subscription-cancellation.js';

const initial = '1998-07-01T10:00:00.000Z';
const end = '1998-08-01T00:00:00.000Z';
const context = marketingContactCtx();
const setup = () => {
  let now = initial; let eventSequence = 0; let ids = 0;
  let locked = false;
  let committed = false;
  let source: CancellationSource = { kind: 'workspace', reference: 'tenant-a', version: 'a'.repeat(64) };
  let provider: CancellationProviderState = { id: 'sub_example', mode: 'live', status: 'active', cancelAtPeriodEnd: false, currentPeriodEnd: end, cancelAt: null, endedAt: null, scheduleId: null, customerId: 'cus_example', metadataTenantId: 'tenant-a' };
  const state: SubscriptionCancellationState = {
    subscription: memberSubscriptionSchema.parse({ id: 's1', tenantId: 'tenant-a', memberId: 'm1', productId: 'p1', priceId: 'pr1', provider: 'stripe', providerSubscriptionId: 'sub_example', mode: 'live', status: 'active', currentPeriodEnd: end, cancelAtPeriodEnd: false, couponId: null, couponDiscountCents: 0, couponRecurringDuration: null, createdAt: initial, updatedAt: initial }),
    grant: null, attempts: [], source, decisionRevision: { request: '0', result: '0' }, databaseNow: now, actor: { role: 'owner', emailVerified: true },
  };
  const read = vi.fn(async () => { expect(locked).toBe(false); return { kind: 'observed' as const, state: { ...provider } }; });
  const write = vi.fn<SubscriptionCancellationDeps['payment']['cancelSubscription']>(async (input) => {
    expect(locked).toBe(false); expect(committed).toBe(true);
    provider = { ...provider, status: input.timing === 'now' ? 'canceled' : provider.status, endedAt: input.timing === 'now' ? now : null,
      cancelAt: input.timing === 'period_end' ? provider.currentPeriodEnd : null, cancelAtPeriodEnd: input.timing === 'period_end' };
    return ok({ canceled: input.timing === 'now', alreadySettled: false, outcome: { kind: 'observed', state: { ...provider } } });
  });
  const repository: SubscriptionCancellationRepository = {
    read: async (tenantId, id) => { state.databaseNow = now; return tenantId === state.subscription.tenantId && id === 's1' ? state : null; },
    change: async (tenantId, id, _actor, decide) => {
      if (tenantId !== state.subscription.tenantId || id !== 's1') throw new Error('Unscoped write');
      state.databaseNow = now; locked = true;
      try {
        const decision = decide(state, now);
        if (!decision.ok) return decision;
        const event = decision.value.event;
        if (event?.type === 'subscription-cancellation-requested') {
          state.decisionRevision.request = String(++eventSequence);
          state.attempts.push({ id: event.id, requestedAt: event.occurredAt, request: event.payload, result: null });
          committed = true;
        } else if (event?.type === 'subscription-cancellation-result') {
          const attempt = state.attempts.find((entry) => entry.id === event.payload.requestEventId);
          if (attempt === undefined) throw new Error('Request missing');
          attempt.result = event.payload; state.decisionRevision.result = String(++eventSequence);
        }
        return ok(decision.value.value);
      } finally { locked = false; }
    },
  };
  const deps: SubscriptionCancellationDeps = {
    repository, ids: { nextId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}` }, credentials: { resolve: async () => ok({ source: { ...source }, restrictedKey: 'rk_live_example' }) },
    payment: { readSubscriptionForCancellation: read, cancelSubscription: write },
    ownership: { hasForeignOwner: async () => false }, clock: { nowIso: () => now },
    hash: { sha256: (value) => sha256HexOfBytes(typeof value === 'string' ? new TextEncoder().encode(value) : value) },
  };
  const preview = async (timing: 'now' | 'period_end' = 'now') => {
    const result = await previewSubscriptionCancellation(context, 's1', timing, deps);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  };
  const input = async (timing: 'now' | 'period_end' = 'now', requestKey = 'key-1'): Promise<CreateSubscriptionCancellation> => { const expected = (await preview(timing)).expected; if (expected === null) throw new Error('No cancellation offer'); return { kind: 'cancel', timing, requestKey, expected }; };
  const observationInput = async (requestKey = 'observe-key'): Promise<CreateSubscriptionCancellation> => {
    const priorAttemptReference = state.attempts.at(-1)?.request.attemptReference;
    if (priorAttemptReference === undefined) throw new Error('Missing prior attempt');
    const result = await previewSubscriptionCancellation(context, 's1', { kind: 'observe', priorAttemptReference }, deps);
    if (!result.ok || result.value.expected === null) throw new Error('No observation offer');
    return { kind: 'observe', priorAttemptReference, requestKey, expected: result.value.expected };
  };
  return { deps, state, read, write, preview, input, observationInput, setNow: (value: string) => { now = value; }, setSource: (value: CancellationSource) => { source = value; state.source = value; }, setProvider: (value: Partial<CancellationProviderState>) => { provider = { ...provider, ...value }; } };
};

describe('staff subscription cancellation', () => {
  it.each(['now', 'period_end'] as const)('commits request before %s provider write without locks and never projects access', async (timing) => {
    const h = setup(); const before = structuredClone(h.state.subscription);
    const result = await createSubscriptionCancellation(context, 's1', await h.input(timing), h.deps);
    expect(result).toMatchObject({ ok: true, value: { attempt: { state: 'confirmed', result: { confirmedTiming: timing, providerWriteAttempted: true } } } });
    expect(h.write).toHaveBeenCalledTimes(1); expect(h.state.subscription).toEqual(before); expect(h.state.grant).toBe(null);
    expect(h.write.mock.calls[0]?.[0].idempotencyKey).toMatch(/^subscription-cancel-[a-f0-9]{64}$/u);
  });
  it('same-key transport delivery makes no second provider call; changed actor, timing or confirmation conflicts', async () => {
    const h = setup(); const input = await h.input();
    await createSubscriptionCancellation(context, 's1', input, h.deps);
    const calls = h.read.mock.calls.length;
    expect((await createSubscriptionCancellation(context, 's1', input, h.deps)).ok).toBe(true);
    expect(h.write).toHaveBeenCalledTimes(1); expect(h.read.mock.calls).toHaveLength(calls);
    for (const changed of [{ ...input, timing: 'period_end' }, { ...input, expected: { ...input.expected, localCancelAtPeriodEnd: true } }]) {
      expect(await createSubscriptionCancellation(context, 's1', changed, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    }
    expect(await createSubscriptionCancellation({ ...context, identity: { ...context.identity, userId: 'other-staff' } }, 's1', input, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
  it('no provider write follows a request commit failure', async () => {
    const h = setup(); const input = await h.input();
    h.deps.repository.change = async () => { throw new Error('Commit not acknowledged'); };
    await expect(createSubscriptionCancellation(context, 's1', input, h.deps)).rejects.toThrow('Commit not acknowledged');
    expect(h.write).not.toHaveBeenCalled();
  });
  it('does not re-deliver a missing result, and admits a new key exactly at two minutes', async () => {
    const h = setup(); const input = await h.input();
    h.write.mockRejectedValueOnce(new Error('Process lost'));
    await expect(createSubscriptionCancellation(context, 's1', input, h.deps)).rejects.toThrow('Process lost');
    h.setNow('1998-07-01T10:01:59.999Z');
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'in_progress' } } });
    expect(await createSubscriptionCancellation(context, 's1', { ...input, requestKey: 'key-2' }, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    h.setNow('1998-07-01T10:02:00.000Z');
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'unconfirmed' } } });
    expect((await createSubscriptionCancellation(context, 's1', await h.input('now', 'key-2'), h.deps)).ok).toBe(true);
    expect(h.write).toHaveBeenCalledTimes(2);
    expect(h.state.attempts[1]?.request.previousRequestId).toBe(null);
  });
  it.each(['active', 'trialing', 'past_due', 'unpaid', 'paused'])('offers provider status %s even with a false local cancellation', async (status) => {
    const h = setup(); h.setProvider({ status }); h.state.subscription.status = 'canceled';
    expect(await h.preview()).toMatchObject({ eligible: true, mismatch: true });
  });
  it.each(['incomplete', 'unknown', 'canceled', 'incomplete_expired'])('does not offer a write for %s', async (status) => {
    const h = setup(); h.setProvider({ status }); expect((await h.preview()).eligible).toBe(false);
  });
  it('provider-confirmed ending or schedule after preview records observation without attributing it to staff', async () => {
    for (const timing of ['now', 'period_end'] as const) {
      const h = setup(); const input = await h.input(timing);
      h.setProvider(timing === 'now' ? { status: 'canceled' } : { cancelAtPeriodEnd: true });
      expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { result: { outcome: timing === 'now' ? 'already_ended' : 'state_changed', confirmedTiming: timing === 'now' ? 'now' : null, providerWriteAttempted: false } } } });
      expect(h.write).not.toHaveBeenCalled();
    }
  });
  it('keeps 404, already-canceled adapter claims and unknown writes unconfirmed without usable proof', async () => {
    const h = setup(); const input = await h.input();
    h.write.mockResolvedValueOnce(ok({ canceled: true, alreadySettled: true, outcome: { kind: 'missing', diagnostic: 'provider_missing' } }));
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'unconfirmed', result: { confirmedTiming: null } } } });
  });
  it('does not verify a mutation 404 with another provider read or infer terminal proof', async () => {
    const h = setup(); const input = await h.input();
    h.write.mockImplementationOnce(async () => { h.setProvider({ status: 'canceled' }); return ok({ canceled: true, alreadySettled: true, outcome: { kind: 'missing', diagnostic: 'provider_missing' } }); });
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { result: { outcome: 'unconfirmed', confirmedTiming: null } } } });
    expect(h.read).toHaveBeenCalledTimes(2);
  });
  it('resumption invalidates a schedule confirmation; now remains a distinct explicit choice', async () => {
    const h = setup(); h.setProvider({ cancelAtPeriodEnd: true }); const input = await h.input('period_end');
    h.setProvider({ cancelAtPeriodEnd: false });
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'state_changed' } } });
    expect(h.write).not.toHaveBeenCalled();
    h.setProvider({ cancelAtPeriodEnd: true });
    expect((await createSubscriptionCancellation(context, 's1', await h.input('now', 'fresh-key'), h.deps)).ok).toBe(true);
    expect(h.write).toHaveBeenCalledTimes(1);
  });
  it('checks source version, local state and grant changes rather than trusting submitted confirmation', async () => {
    const h = setup(); const input = await h.input();
    h.setSource({ kind: 'organization', reference: 'org-example', version: 'b'.repeat(64) });
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.write).not.toHaveBeenCalled();
  });
  it.each<Partial<CancellationProviderState>>([{ mode: 'test' }, { id: 'sub_foreign' }, { metadataTenantId: 'tenant-b' }])('refuses unusable provider ownership or mode %j', async (patch) => {
    const h = setup(); h.setProvider(patch);
    expect((await previewSubscriptionCancellation(context, 's1', 'now', h.deps)).ok).toBe(false);
    expect(h.write).not.toHaveBeenCalled();
  });
  it('refuses foreign ownership before offering a decision', async () => {
    const h = setup(); h.deps.ownership.hasForeignOwner = async () => true;
    expect((await previewSubscriptionCancellation(context, 's1', 'now', h.deps)).ok).toBe(false);
  });
  it('rechecks authorization under the row locks and keeps history readable without write capability', async () => {
    const h = setup(); const input = await h.input(); const change = h.deps.repository.change;
    h.deps.repository.change = (...args) => { h.state.actor.role = null; return change(...args); };
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const reader = { ...context, identity: { ...context.identity, staffRole: 'admin' as const, emailVerified: false } };
    expect((await listSubscriptionCancellations(reader, 's1', {}, h.deps)).ok).toBe(true);
    expect(await previewSubscriptionCancellation(reader, 's1', 'now', h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.write).not.toHaveBeenCalled();
  });
  it('foreign workspace IDs are missing and history performs no provider read', async () => {
    const h = setup();
    expect(await listSubscriptionCancellations(context, 'other-subscription', {}, h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(h.read).not.toHaveBeenCalled();
  });
  it('records a rejected paused schedule as refused, with a specific safe diagnostic', async () => {
    const h = setup(); h.setProvider({ status: 'paused' });
    h.write.mockResolvedValueOnce(ok({ canceled: false, alreadySettled: false, outcome: { kind: 'refused', diagnostic: 'provider_refused' } }));
    expect(await createSubscriptionCancellation(context, 's1', await h.input('period_end'), h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'refused', result: { diagnostic: 'paused_schedule_refused', confirmedTiming: null } } } });
  });
  it.each(['now', 'period_end'] as const)('keeps now priority when the earlier %s write completes after a later attempt', async (firstTiming) => {
    const h = setup(); const original = h.write.getMockImplementation();
    if (original === undefined) throw new Error('Missing provider fake');
    let release = () => {}; let markStarted = () => {};
    const started = new Promise<void>((done) => { markStarted = done; });
    const barrier = new Promise<void>((done) => { release = done; });
    h.write.mockImplementationOnce(async (...args) => { markStarted(); await barrier; return original(...args); });
    const first = createSubscriptionCancellation(context, 's1', await h.input(firstTiming), h.deps);
    await started;
    h.setNow('1998-07-01T10:02:00.000Z');
    const nextTiming = firstTiming === 'now' ? 'period_end' : 'now';
    expect((await createSubscriptionCancellation(context, 's1', await h.input(nextTiming, 'key-2'), h.deps)).ok).toBe(true);
    release();
    expect((await first).ok).toBe(true);
    expect((await h.preview()).observed.providerStatus).toBe('canceled');
    expect(h.state.attempts).toHaveLength(2);
    expect(h.state.attempts[0]?.result).toMatchObject({ confirmedTiming: 'now', outcome: firstTiming === 'now' ? 'confirmed' : 'already_ended', requestedDecisionMatched: firstTiming === 'now' });
    expect(h.state.attempts[1]?.result?.confirmedTiming).toBe(nextTiming);
  });
  it('does not start a provider mutation when its own admitted request aged to two minutes', async () => {
    const h = setup(); const input = await h.input(); const original = h.read.getMockImplementation();
    if (original === undefined) throw new Error('Missing provider fake');
    h.read.mockImplementationOnce(async () => { h.setNow('1998-07-01T10:02:00.000Z'); return original(); });
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { result: { outcome: 'unconfirmed', diagnostic: 'attempt_expired' } } } });
    expect(h.write).not.toHaveBeenCalled();
  });
  it('retains a missing result after failed settlement and reconciles only with a fresh key and provider read', async () => {
    const h = setup(); const input = await h.input(); const change = h.deps.repository.change;
    let calls = 0;
    h.deps.repository.change = (...args) => { if (++calls === 2) throw new Error('Result commit failed'); return change(...args); };
    await expect(createSubscriptionCancellation(context, 's1', input, h.deps)).rejects.toThrow('Result commit failed');
    expect(h.state.attempts[0]?.result).toBe(null);
    const reads = h.read.mock.calls.length;
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'in_progress' } } });
    expect(h.read.mock.calls).toHaveLength(reads);
    h.setNow('1998-07-01T10:02:00.000Z');
    expect(await createSubscriptionCancellation(context, 's1', await h.observationInput('key-2'), h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'already_ended', result: { providerWriteAttempted: false } } } });
    expect(h.write).toHaveBeenCalledTimes(1);
  });
  it('rechecks source version after recording the request, without falling back or writing', async () => {
    const h = setup(); const input = await h.input(); const change = h.deps.repository.change;
    h.deps.repository.change = async (...args) => { const result = await change(...args); h.setSource({ kind: 'organization', reference: 'org-example', version: 'b'.repeat(64) }); return result; };
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'state_changed', result: { diagnostic: 'configuration_changed' } } } });
    expect(h.write).not.toHaveBeenCalled();
  });
  it('rejects machine actors even with a write-capability override', async () => {
    const h = setup(); const input = await h.input();
    expect(await createSubscriptionCancellation({ ...context, capabilities: ['order:refund'], machineActor: { kind: 'application_key', apiKeyId: 'key-example' } }, 's1', input, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.read).toHaveBeenCalledTimes(1); expect(h.write).not.toHaveBeenCalled();
  });
  it.each([{ tenantId: 'tenant-b' }, { subscriptionId: 's2' }, { providerSubscriptionId: 'sub_other' }, { timing: 'period_end' }])('binds confirmation to its target and timing %j', async (patch) => {
    const h = setup(); const input = await h.input();
    expect(await createSubscriptionCancellation(context, 's1', { ...input, expected: { ...input.expected, ...patch } }, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.write).not.toHaveBeenCalled(); expect(h.state.attempts).toEqual([]);
  });
  it('rejects an old preview after a schedule-and-resume ABA even without a webhook projection change', async () => {
    const h = setup(); const stale = await h.input();
    await createSubscriptionCancellation(context, 's1', await h.input('period_end', 'schedule-key'), h.deps);
    h.setProvider({ cancelAtPeriodEnd: false });
    expect(await createSubscriptionCancellation(context, 's1', stale, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.write).toHaveBeenCalledTimes(1);
  });
  it('includes result arrival in the revision and rechecks it inside admission locks', async () => {
    const h = setup(); const first = await h.input(); h.write.mockRejectedValueOnce(new Error('Lost'));
    await expect(createSubscriptionCancellation(context, 's1', first, h.deps)).rejects.toThrow('Lost');
    h.setNow('1998-07-01T10:02:00.000Z'); const input = await h.input('now', 'key-2');
    const change = h.deps.repository.change;
    h.deps.repository.change = (...args) => {
      h.state.decisionRevision.result = '2';
      const attempt = h.state.attempts[0]; if (attempt === undefined) throw new Error('Missing fixture');
      attempt.result = { requestEventId: attempt.id, subscriptionId: 's1', outcome: 'unconfirmed', confirmedTiming: null, diagnostic: 'provider_unavailable', providerWriteAttempted: true, observedAt: initial };
      return change(...args);
    };
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.state.attempts).toHaveLength(1);
  });
  it('returns the saved same-key answer locally despite provider failure and webhook changes, after current authorization', async () => {
    const h = setup(); const input = await h.input();
    const saved = await createSubscriptionCancellation(context, 's1', input, h.deps);
    h.state.subscription.status = 'canceled'; h.state.subscription.updatedAt = end;
    h.read.mockRejectedValue(new Error('Provider unavailable')); const reads = h.read.mock.calls.length;
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toEqual(saved);
    expect(h.read).toHaveBeenCalledTimes(reads); expect(h.write).toHaveBeenCalledTimes(1);
    h.state.actor.role = null;
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
  it.each(['now', 'period_end'] as const)('records later %s proof in a new observation pair without overwriting an unconfirmed result', async (timing) => {
    const h = setup(); const input = await h.input(timing);
    h.write.mockResolvedValueOnce(ok({ canceled: false, alreadySettled: false, outcome: { kind: 'unknown', diagnostic: 'provider_unavailable' } }));
    await createSubscriptionCancellation(context, 's1', input, h.deps);
    const original = structuredClone(h.state.attempts[0]);
    h.setProvider(timing === 'now' ? { status: 'canceled' } : { cancelAtPeriodEnd: true });
    const result = await createSubscriptionCancellation(context, 's1', await h.observationInput('observation-key'), h.deps);
    expect(result).toMatchObject({ ok: true, value: { attempt: { result: { outcome: timing === 'now' ? 'already_ended' : 'already_scheduled', providerWriteAttempted: false } } } });
    expect(h.state.attempts[0]).toEqual(original); expect(h.state.attempts[1]?.request.previousRequestId).toBe(original?.id);
    expect(h.write).toHaveBeenCalledTimes(1);
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'unconfirmed' } } });
  });
  it.each(['now', 'period_end'] as const)('does not offer or mutate a custom cancellation schedule for %s', async (timing) => {
    const h = setup(); h.setProvider({ cancelAt: '1998-07-15T00:00:00.000Z', cancelAtPeriodEnd: true });
    expect(await h.preview(timing)).toMatchObject({ eligible: false, blocker: 'custom_schedule' });
    expect((await h.preview(timing)).expected).toBe(null);
    expect(h.write).not.toHaveBeenCalled();
  });
  it.each(['now', 'period_end'] as const)('records a renewal race after the %s write without normal success or automatic correction', async (timing) => {
    const h = setup(); const input = await h.input(timing); const nextEnd = '1998-09-01T00:00:00.000Z';
    h.write.mockResolvedValueOnce(ok({ canceled: timing === 'now', alreadySettled: false, outcome: { kind: 'observed', state: { id: 'sub_example', mode: 'live', status: timing === 'now' ? 'canceled' : 'active', cancelAtPeriodEnd: true, cancelAt: nextEnd, currentPeriodEnd: nextEnd, endedAt: null, scheduleId: null, customerId: 'cus_example', metadataTenantId: 'tenant-a' } } }));
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: timing === 'now' ? 'confirmed' : 'provider_state_mismatch', result: { diagnostic: 'period_changed', confirmedTiming: timing === 'now' ? 'now' : null, observedProviderPeriodEnd: nextEnd, observedCancellationAt: nextEnd } } } });
    expect(h.write).toHaveBeenCalledTimes(1);
  });
  it.each([{ kind: 'organization', reference: 'org-example' }, { kind: 'workspace', reference: 'other-workspace' }] as const)('rejects credential source changes even when its digest is identical (%j)', async (patch) => {
    const h = setup(); const input = await h.input(); h.setSource({ ...input.expected.source, ...patch });
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } }); expect(h.write).not.toHaveBeenCalled();
  });
  it('returns opaque minimal history, stable cursors, strongest historical proof and separate current access', async () => {
    const h = setup(); await createSubscriptionCancellation(context, 's1', await h.input(), h.deps);
    h.setProvider({ status: 'active' });
    h.write.mockResolvedValueOnce(ok({ canceled: false, alreadySettled: false, outcome: { kind: 'refused', diagnostic: 'provider_refused' } }));
    await createSubscriptionCancellation(context, 's1', await h.input('period_end', 'key-2'), h.deps);
    const history = await listSubscriptionCancellations(context, 's1', { limit: 1 }, h.deps);
    expect(history).toMatchObject({ ok: true, value: { attempts: [{ state: 'refused' }], currentGrant: { state: 'missing' }, effectiveAttempt: { result: { confirmedTiming: 'now' } } } });
    if (!history.ok || history.value.nextCursor === null) throw new Error('Missing history page');
    expect(history.value.nextCursor).toMatch(/^[a-f0-9-]{36}$/u);
    const json = JSON.stringify(history.value);
    for (const privateField of ['actorUserId', 'requestKey', 'expected', 'requestEventId', 'restrictedKey', 'subscription-cancel-request']) expect(json).not.toContain(privateField);
    expect(await listSubscriptionCancellations(context, 's1', { before: history.value.nextCursor }, h.deps)).toMatchObject({ ok: true, value: { attempts: [{ state: 'confirmed' }], nextCursor: null } });
  });
  it.each([undefined, 'prior'] as const)('executes explicit now on an ordinary schedule with one read and one DELETE (link=%s)', async (link) => {
    const h = setup();
    if (link !== undefined) { h.write.mockResolvedValueOnce(ok({ canceled: false, alreadySettled: false, outcome: { kind: 'unknown', diagnostic: 'provider_unavailable' } })); await createSubscriptionCancellation(context, 's1', await h.input(), h.deps); }
    h.setProvider({ cancelAtPeriodEnd: true, cancelAt: end });
    const priorAttemptReference = h.state.attempts[0]?.request.attemptReference;
    const selection = { kind: 'cancel' as const, timing: 'now' as const, ...(priorAttemptReference === undefined ? {} : { priorAttemptReference }) };
    const preview = await previewSubscriptionCancellation(context, 's1', selection, h.deps);
    if (!preview.ok || preview.value.expected === null) throw new Error('Missing now offer');
    h.read.mockClear(); h.write.mockClear();
    expect(await createSubscriptionCancellation(context, 's1', { ...selection, requestKey: 'scheduled-now', expected: preview.value.expected }, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'confirmed', result: { confirmedTiming: 'now' } } } });
    expect(h.read).toHaveBeenCalledTimes(1); expect(h.write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ timing: 'now' }), expect.anything());
  });
  it('gives identity, active guard and stale revision their specified precedence without provider calls', async () => {
    const h = setup(); const input = await h.input(); h.write.mockRejectedValueOnce(new Error('Lost'));
    await expect(createSubscriptionCancellation(context, 's1', input, h.deps)).rejects.toThrow('Lost');
    h.read.mockClear(); h.write.mockClear();
    h.setNow('1998-07-01T10:01:59.999Z');
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'in_progress' } } });
    expect(await createSubscriptionCancellation(context, 's1', { ...input, timing: 'period_end' }, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await createSubscriptionCancellation(context, 's1', { ...input, requestKey: 'other' }, h.deps)).toMatchObject({ ok: false, error: { message: 'Another attempt is in progress' } });
    h.setNow('1998-07-01T10:02:00.000Z');
    expect(await createSubscriptionCancellation(context, 's1', { ...input, requestKey: 'other' }, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringContaining('state changed') } });
    expect(h.read).not.toHaveBeenCalled(); expect(h.write).not.toHaveBeenCalled();
    expect((await createSubscriptionCancellation(context, 's1', await h.input('now', 'fresh'), h.deps)).ok).toBe(true);
  });
  it('only offers linked observation and never turns resumed observation into cancellation', async () => {
    const h = setup(); h.setProvider({ status: 'canceled' });
    expect(await h.preview()).toMatchObject({ eligible: false, expected: null, blocker: 'already_ended' });
    h.read.mockClear();
    for (const selection of [{ kind: 'observe' }, { kind: 'observe', priorAttemptReference: '00000000-0000-4000-8000-000000000099' }]) expect((await previewSubscriptionCancellation(context, 's1', selection, h.deps)).ok).toBe(false);
    expect(h.read).not.toHaveBeenCalled();
    h.setProvider({ status: 'active' }); h.write.mockResolvedValueOnce(ok({ canceled: false, alreadySettled: false, outcome: { kind: 'unknown', diagnostic: 'provider_unavailable' } }));
    await createSubscriptionCancellation(context, 's1', await h.input(), h.deps); h.setProvider({ cancelAtPeriodEnd: true, cancelAt: end });
    const decision = await h.observationInput(); h.setProvider({ cancelAtPeriodEnd: false, cancelAt: null }); h.read.mockClear(); h.write.mockClear();
    expect(await createSubscriptionCancellation(context, 's1', decision, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'state_changed', request: { kind: 'observe', timing: null } } } });
    expect(h.read).toHaveBeenCalledTimes(1); expect(h.write).not.toHaveBeenCalled();
    expect(await createSubscriptionCancellation(context, 's1', { ...decision, kind: 'cancel', timing: 'now', requestKey: 'forged' }, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
  it('records a changed actual schedule after mismatch only through a fresh linked observation', async () => {
    const h = setup(); const next = '1998-09-01T00:00:00.000Z'; const input = await h.input('period_end');
    h.write.mockImplementationOnce(async () => { h.setProvider({ currentPeriodEnd: next, cancelAt: next, cancelAtPeriodEnd: true }); return ok({ canceled: false, alreadySettled: false, outcome: { kind: 'observed', state: { id: 'sub_example', mode: 'live', status: 'active', currentPeriodEnd: next, cancelAt: next, cancelAtPeriodEnd: true, scheduleId: null, endedAt: null, customerId: null, metadataTenantId: 'tenant-a' } } }); });
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'provider_state_mismatch', result: { possibleRenewal: true, requestedDecisionMatched: false } } } });
    const original = structuredClone(h.state.attempts[0]); const observation = await h.observationInput();
    expect(observation.expected.providerPeriodEnd).toBe(next); expect(observation.expected.kind).toBe('observe'); expect(observation.expected.timing).toBe(null);
    h.read.mockClear(); h.write.mockClear();
    expect(await createSubscriptionCancellation(context, 's1', observation, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'already_scheduled', result: { observedCancellationAt: next, providerWriteAttempted: false } } } });
    expect(h.state.attempts[0]).toEqual(original); expect(h.read).toHaveBeenCalledTimes(1); expect(h.write).not.toHaveBeenCalled();
  });
  it('rejects a matching-looking revision above safe integer precision when either sequence differs', async () => {
    const h = setup(); h.state.decisionRevision = { request: '9007199254740992', result: '9007199254740992' };
    const input = await h.input(); h.state.decisionRevision.result = '9007199254740993'; h.read.mockClear();
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } }); expect(h.read).not.toHaveBeenCalled(); expect(h.write).not.toHaveBeenCalled();
  });
  it('invalidates preview when local state changes during its unlocked provider read', async () => {
    const h = setup(); const read = h.read.getMockImplementation();
    if (read === undefined) throw new Error('Missing fake');
    h.read.mockImplementationOnce(async () => { h.state.subscription.updatedAt = end; return read(); });
    expect(await previewSubscriptionCancellation(context, 's1', 'now', h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
  it('resolves a concurrent same-key request under lock without reading the provider', async () => {
    const h = setup(); const input = await h.input(); const change = h.deps.repository.change;
    h.deps.repository.change = (...args) => {
      h.state.attempts.push({ id: 'subscription-cancel-request:["tenant-a","s1","key-1"]', requestedAt: initial, result: null, request: {
        ...input, kind: 'cancel', timing: 'now', priorAttemptReference: null, attemptReference: '00000000-0000-4000-8000-000000000099', subscriptionId: 's1', providerSubscriptionId: 'sub_example', actorUserId: context.identity.userId, mode: 'live', observedAt: initial, previousRequestId: null,
      } });
      return change(...args);
    };
    h.read.mockClear();
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { id: '00000000-0000-4000-8000-000000000099', state: 'in_progress' } } });
    expect(h.read).not.toHaveBeenCalled(); expect(h.write).not.toHaveBeenCalled();
  });
  it('records admission time after a lock wait rather than aging the request from preview start', async () => {
    const h = setup(); const input = await h.input(); const change = h.deps.repository.change;
    h.deps.repository.change = (...args) => { h.setNow('1998-07-01T10:02:00.000Z'); return change(...args); };
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'confirmed', requestedAt: '1998-07-01T10:02:00.000Z' } } });
    expect(h.write).toHaveBeenCalledTimes(1);
  });
  it.each(['now', 'period_end'] as const)('rejects period and custom schedule changes at the final %s provider read', async (timing) => {
    for (const patch of [{ currentPeriodEnd: '1998-09-01T00:00:00.000Z' }, { scheduleId: 'schedule-example' }, { cancelAt: '1998-07-15T00:00:00.000Z' }]) {
      const h = setup(); const input = await h.input(timing); h.setProvider(patch); h.read.mockClear();
      expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'state_changed', result: { providerWriteAttempted: false } } } });
      expect(h.read).toHaveBeenCalledTimes(1); expect(h.write).not.toHaveBeenCalled();
    }
  });
  it('stops on a local change observed during the provider read even if another read could see it restored', async () => {
    const h = setup(); const input = await h.input(); const read = h.deps.repository.read; let calls = 0;
    h.deps.repository.read = async (...args) => {
      const state = await read(...args);
      if (++calls !== 3 || state === null) return state;
      return { ...state, subscription: { ...state.subscription, updatedAt: end } };
    };
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'state_changed' } } });
    expect(h.write).not.toHaveBeenCalled();
  });
  it.each(['provider_read', 'before_write'] as const)('rechecks authorization at %s after admission', async (stage) => {
    const h = setup(); const input = await h.input(); const read = h.deps.repository.read; let calls = 0;
    h.deps.repository.read = async (...args) => {
      const state = await read(...args);
      return state !== null && ++calls === (stage === 'provider_read' ? 3 : 4) ? { ...state, actor: { ...state.actor, role: null } } : state;
    };
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'state_changed', result: { providerWriteAttempted: false } } } });
    expect(h.write).not.toHaveBeenCalled();
  });
  it.each(['impersonation', 'machine', 'capabilities'] as const)('preserves the full context under admission locks: %s', async (kind) => {
    const h = setup(); const input = await h.input(); const change = h.deps.repository.change;
    const ctx: Parameters<typeof createSubscriptionCancellation>[0] = { ...context, capabilities: ['order:refund'] };
    h.deps.repository.change = (...args) => {
      if (kind === 'impersonation') ctx.impersonation = { id: 'view-example', actorUserId: 'owner-example', actorEmail: 'owner@example.test', actorName: 'Owner', actorStaffRole: 'owner', subjectMemberId: 'm1', subjectName: 'Member', expiresAt: end };
      if (kind === 'machine') ctx.machineActor = { kind: 'application_key', apiKeyId: 'key-example' };
      if (kind === 'capabilities') ctx.capabilities = [];
      return change(...args);
    };
    expect((await createSubscriptionCancellation(ctx, 's1', input, h.deps)).ok).toBe(false);
    expect(h.state.attempts).toEqual([]); expect(h.write).not.toHaveBeenCalled();
  });
  it.each([false, true])('rejects actual impersonation on preview, create and history (override=%s)', async (override) => {
    const h = setup(); const input = await h.input(); h.read.mockClear();
    const ctx: Parameters<typeof createSubscriptionCancellation>[0] = { ...context,
      ...(override ? { capabilities: ['order:refund', 'member:commerce:read'] as const } : {}),
      impersonation: { id: 'view-example', actorUserId: 'owner-example', actorEmail: 'owner@example.test', actorName: 'Owner', actorStaffRole: 'owner', subjectMemberId: 'm1', subjectName: 'Member', expiresAt: end } };
    expect((await previewSubscriptionCancellation(ctx, 's1', 'now', h.deps)).ok).toBe(false);
    expect((await createSubscriptionCancellation(ctx, 's1', input, h.deps)).ok).toBe(false);
    expect((await listSubscriptionCancellations(ctx, 's1', {}, h.deps)).ok).toBe(false);
    expect(h.read).not.toHaveBeenCalled(); expect(h.write).not.toHaveBeenCalled(); expect(h.state.attempts).toEqual([]);
  });
  it('does not attribute an independently ended mutation response to a period-end decision', async () => {
    const h = setup(); const input = await h.input('period_end');
    h.write.mockResolvedValueOnce(ok({ canceled: true, alreadySettled: false, outcome: { kind: 'observed', state: { id: 'sub_example', mode: 'live', status: 'canceled', currentPeriodEnd: end, endedAt: initial, cancelAt: null, cancelAtPeriodEnd: false, scheduleId: null, customerId: null, metadataTenantId: 'tenant-a' } } }));
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'already_ended', result: { confirmedTiming: 'now', requestedDecisionMatched: false, providerWriteAttempted: true } } } });
  });
  it.each(['1997-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z'])('uses database time despite process time %s for preview, replay, history and admission', async (processNow) => {
    const h = setup(); const clock = vi.fn(() => processNow); h.deps.clock.nowIso = clock;
    h.state.grant = { id: 'grant-example', tenantId: 'tenant-a', memberId: 'm1', productId: 'p1', mode: 'live', startsAt: initial, expiresAt: end, source: 'stripe', legacyId: null, createdAt: initial };
    const input = await h.input(); expect(input.expected.grant.state).toBe('active');
    h.write.mockRejectedValueOnce(new Error('Lost'));
    await expect(createSubscriptionCancellation(context, 's1', input, h.deps)).rejects.toThrow('Lost');
    for (const [at, state] of [['1998-07-01T10:01:59.999Z', 'in_progress'], ['1998-07-01T10:02:00.000Z', 'unconfirmed']] as const) {
      h.setNow(at);
      expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state } } });
      expect(await listSubscriptionCancellations(context, 's1', {}, h.deps)).toMatchObject({ ok: true, value: { attempts: [{ state }], currentGrant: { state: 'active' } } });
      if (state === 'in_progress') expect(await createSubscriptionCancellation(context, 's1', { ...input, requestKey: 'next' }, h.deps)).toMatchObject({ ok: false, error: { message: 'Another attempt is in progress' } });
    }
    expect((await createSubscriptionCancellation(context, 's1', await h.input('now', 'next'), h.deps)).ok).toBe(true);
    expect(clock).not.toHaveBeenCalled();
  });
  it.each([{ displayedPeriodEnd: '2030-01-01T00:00:00.000Z' }, { providerStatus: 'incomplete' }, { providerScheduleId: 'schedule-example' }, { providerCancelAt: '1998-07-15T00:00:00.000Z' }])('rejects forged confirmation at admission without provider reads or events: %j', async (patch) => {
    const h = setup(); const input = await h.input(); h.read.mockClear();
    expect(await createSubscriptionCancellation(context, 's1', { ...input, expected: { ...input.expected, ...patch } }, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.read).not.toHaveBeenCalled(); expect(h.write).not.toHaveBeenCalled(); expect(h.state.attempts).toEqual([]);
  });
  it('compares immutable concurrent same-key request contents under lock', async () => {
    const h = setup(); const input = await h.input(); const change = h.deps.repository.change;
    h.deps.repository.change = (...args) => {
      h.state.attempts.push({ id: 'subscription-cancel-request:["tenant-a","s1","key-1"]', requestedAt: initial, result: null, request: {
        ...input, expected: { ...input.expected, providerPeriodEnd: '1998-09-01T00:00:00.000Z' }, kind: 'cancel', timing: 'now', priorAttemptReference: null, attemptReference: '00000000-0000-4000-8000-000000000099', subscriptionId: 's1', providerSubscriptionId: 'sub_example', actorUserId: context.identity.userId, mode: 'live', observedAt: initial, previousRequestId: null,
      } }); return change(...args);
    };
    h.read.mockClear();
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.read).not.toHaveBeenCalled(); expect(h.write).not.toHaveBeenCalled(); expect(h.state.attempts).toHaveLength(1);
  });
  it('validates the prior attempt inside admission even with a matching expected reference', async () => {
    const h = setup(); const input = await h.input(); h.read.mockClear();
    const priorAttemptReference = '00000000-0000-4000-8000-000000000099';
    expect(await createSubscriptionCancellation(context, 's1', { ...input, priorAttemptReference, expected: { ...input.expected, priorAttemptReference } }, h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(h.read).not.toHaveBeenCalled(); expect(h.write).not.toHaveBeenCalled(); expect(h.state.attempts).toEqual([]);
  });
  it('a later confirmed attempt supersedes an earlier request before its provider read', async () => {
    const h = setup(); const input = await h.input('period_end'); const change = h.deps.repository.change; let calls = 0;
    h.deps.repository.change = async (...args) => {
      const result = await change(...args);
      const first = h.state.attempts[0];
      if (++calls === 1 && first !== undefined) h.state.attempts.push({ ...structuredClone(first), id: 'later-request', request: { ...first.request, attemptReference: '00000000-0000-4000-8000-000000000099' }, result: { requestEventId: 'later-request', subscriptionId: 's1', outcome: 'confirmed', confirmedTiming: 'now', diagnostic: 'provider_observed', providerWriteAttempted: true, observedAt: initial } });
      return result;
    };
    h.read.mockClear();
    expect(await createSubscriptionCancellation(context, 's1', input, h.deps)).toMatchObject({ ok: true, value: { attempt: { state: 'state_changed', result: { diagnostic: 'superseded' } } } });
    expect(h.read).not.toHaveBeenCalled(); expect(h.write).not.toHaveBeenCalled();
  });
  it('uses the exact earlier paid end and access state in confirmation', async () => {
    const h = setup(); h.setProvider({ currentPeriodEnd: '1998-07-30T00:00:00.000Z' });
    expect(await h.preview()).toMatchObject({ expected: { displayedPeriodEnd: '1998-07-30T00:00:00.000Z', grant: { state: 'missing' } } });
  });
});
