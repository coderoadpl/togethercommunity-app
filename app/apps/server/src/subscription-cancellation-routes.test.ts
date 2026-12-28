import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { API_ROUTES } from '#core/contract/index.js';
import { memberSubscriptionSchema, ok, type Identity } from '#core/domain/index.js';
import { cancellationExampleAttempt, cancellationExamplePreview } from '#core/domain/subscription-cancellation.fixture.js';
import type { PublicRateLimitRepository } from '#core/server/ports.js';
import type { SubscriptionCancellationRepository, SubscriptionCancellationState } from '#core/server/subscription-cancellation-ports.js';
import { marketingContactCtx } from '#core/server/testing/marketing-contact-fakes.js';
import { registerSubscriptionCancellationRoutes, SUBSCRIPTION_CANCELLATION_LIMITS } from './subscription-cancellation-routes.js';
import { ROUTE_HOST_CLASSES } from './route-host-class.js';
import type { AppVars } from './app-vars.js';

const harness = (verified = true) => {
  const preview = cancellationExamplePreview();
  const state: SubscriptionCancellationState = {
    subscription: memberSubscriptionSchema.parse({ id: preview.subscriptionId, tenantId: 'workspace-example', memberId: 'member-example', productId: 'product-example', priceId: 'price-example', mode: 'live', provider: 'stripe', providerSubscriptionId: 'sub_example', status: 'active', currentPeriodEnd: preview.expected.storedPeriodEnd, cancelAtPeriodEnd: false, couponId: null, couponDiscountCents: 0, couponRecurringDuration: null, createdAt: preview.observedAt, updatedAt: preview.expected.localUpdatedAt }),
    grant: { id: 'grant-example', tenantId: 'workspace-example', memberId: 'member-example', productId: 'product-example', mode: 'live', source: 'stripe', startsAt: '1998-01-01T00:00:00.000Z', expiresAt: preview.expected.storedPeriodEnd, legacyId: null, createdAt: preview.observedAt },
    source: preview.expected.source, decisionRevision: { request: '0', result: '0' }, databaseNow: preview.observedAt, actor: { role: 'owner', emailVerified: true }, attempts: [cancellationExampleAttempt()],
  };
  const repository: SubscriptionCancellationRepository = {
    read: async (tenantId, id) => tenantId === state.subscription.tenantId && id === state.subscription.id ? state : null,
    change: async (_tenantId, _id, _actor, decide) => {
      const answer = decide(state, preview.observedAt); if (!answer.ok) return answer;
      const event = answer.value.event;
      if (event?.type === 'subscription-cancellation-requested') state.attempts.push({ id: event.id, requestedAt: event.occurredAt, request: event.payload, result: null });
      if (event?.type === 'subscription-cancellation-result') { const row = state.attempts.find((entry) => entry.id === event.payload.requestEventId); if (row !== undefined) row.result = event.payload; }
      return ok(answer.value.value);
    },
  };
  const counts = new Map<string, number>();
  const claim = vi.fn<PublicRateLimitRepository['claim']>(async (input) => { const key = `${input.scope}:${input.key}`; const count = (counts.get(key) ?? 0) + 1; counts.set(key, count); return count <= input.limit; });
  const read = vi.fn(async () => ({ kind: 'observed' as const, state: { id: 'sub_example', status: 'active', mode: 'live' as const, currentPeriodEnd: preview.expected.providerPeriodEnd, cancelAtPeriodEnd: false, cancelAt: null, endedAt: null, scheduleId: null, customerId: null, metadataTenantId: 'workspace-example' } }));
  const write = vi.fn(async () => ok({ canceled: false, alreadySettled: false, outcome: { kind: 'unknown' as const, diagnostic: 'provider_unavailable' as const } }));
  let viewer: Identity = { ...marketingContactCtx().identity, tenantId: 'workspace-example', emailVerified: verified };
  const app = new Hono<AppVars>();
  app.use('*', async (c, next) => { c.set('identity', viewer); await next(); });
  registerSubscriptionCancellationRoutes(app, {
    ids: { nextId: () => '00000000-0000-4000-8000-000000000002' }, subscriptionCancellations: repository,
    subscriptionCancellationCredentials: { resolve: async () => ok({ source: preview.expected.source, restrictedKey: 'rk_live_example' }) },
    payment: { ...emptyPayment(), readSubscriptionForCancellation: read, cancelSubscription: write },
    stripeWebhookOwnership: { hasForeignOwner: async () => false }, clock: { nowIso: () => preview.observedAt }, contentHash: { sha256: () => 'a'.repeat(64) },
    rateLimitBuckets: { claim, purgeExpired: async () => 0 },
  });
  const get = (path: string) => app.request(`https://acme.example.test${path}`);
  const post = (body: unknown) => app.request('https://acme.example.test/api/subscriptions/subscription-example/cancellations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { app, state, claim, read, write, get, post, actAs: (value: Partial<Identity>) => { viewer = { ...viewer, ...value }; } };
};
const emptyPayment = () => ({ createCheckoutSession: async () => ok({ sessionId: 'session-example' }), expireCheckoutSession: async () => ok({ expired: true as const }), verifyWebhookEvent: async () => { throw new Error('Not used'); }, test: async () => { throw new Error('Not used'); } });
const previewPath = '/api/subscriptions/subscription-example/cancel-preview?timing=now';
const historyPath = '/api/subscriptions/subscription-example/cancellations';

describe('subscription cancellation session routes', () => {
  it('classifies preview, write and history as account-host routes only', () => {
    for (const route of [API_ROUTES.subscriptionCancelPreview, API_ROUTES.subscriptionCancellationCreate, API_ROUTES.subscriptionCancellations]) {
      expect(ROUTE_HOST_CLASSES.find((entry) => entry.method === route.method && entry.path === route.path)?.hostClass).toBe('account');
    }
  });
  it('retains readable history for an unverified staff account but refuses provider preview and mutation', async () => {
    const h = harness(false);
    expect((await h.get(historyPath)).status).toBe(200);
    expect((await h.get(previewPath)).status).toBe(403);
    expect((await h.post({})).status).toBe(403);
    expect(h.read).not.toHaveBeenCalled(); expect(h.write).not.toHaveBeenCalled(); expect(h.claim).not.toHaveBeenCalled();
  });
  it('returns strict preview data and records a typed, scoped unconfirmed result without removing a member', async () => {
    const h = harness(); const response = await h.get(previewPath);
    expect(response.status).toBe(200);
    const answer: unknown = await response.json(); expect(answer).toEqual({ ok: true, data: cancellationExamplePreview() });
    const result = await h.post({ kind: 'cancel', timing: 'now', requestKey: 'route-example', expected: cancellationExamplePreview().expected });
    expect(result.status).toBe(200); expect(await result.json()).toMatchObject({ ok: true, data: { attempt: { state: 'unconfirmed' } } });
    expect(h.write).toHaveBeenCalledTimes(1); expect(h.state.subscription.status).toBe('active');
  });
  it('enforces its own actor preview bucket and Retry-After without consuming refund allowance', async () => {
    const h = harness();
    for (let count = 0; count < 60; count += 1) expect((await h.get(previewPath)).status).toBe(200);
    const blocked = await h.get(previewPath); expect(blocked.status).toBe(429); expect(blocked.headers.get('retry-after')).toBe('60');
    expect(h.claim.mock.calls[0]?.[0]).toMatchObject({ scope: 'subscription-cancel-preview:actor', key: 'workspace-example:owner', limit: 60 });
    expect(h.claim.mock.calls[1]?.[0]).toMatchObject({ scope: 'subscription-cancel-preview:workspace', key: 'workspace-example', limit: 300 });
    expect(h.claim.mock.calls.some(([input]) => input.scope.includes('refund'))).toBe(false);
    expect(SUBSCRIPTION_CANCELLATION_LIMITS.write).toEqual({ actor: 10, workspace: 60 });
  });
  it('enforces the independent write bucket before any provider call on invalid decisions', async () => {
    const h = harness();
    for (let count = 0; count < 10; count += 1) expect((await h.post({})).status).toBe(400);
    const blocked = await h.post({}); expect(blocked.status).toBe(429); expect(blocked.headers.has('retry-after')).toBe(true);
    expect(h.claim.mock.calls[0]?.[0].scope).toBe('subscription-cancel-write:actor');
    expect(h.claim.mock.calls[1]?.[0]).toMatchObject({ scope: 'subscription-cancel-write:workspace', limit: 60 });
    expect(h.read).not.toHaveBeenCalled(); expect(h.write).not.toHaveBeenCalled();
  });
  it('answers foreign workspace subscription IDs as missing without provider reads', async () => {
    const h = harness(); h.actAs({ tenantId: 'workspace-other' });
    expect((await h.get(historyPath)).status).toBe(404); expect((await h.get(previewPath)).status).toBe(404);
    expect(h.read).not.toHaveBeenCalled();
  });
  it('requires an explicitly linked observation query and refuses any observation timing', async () => {
    const h = harness(); const reference = cancellationExampleAttempt().request.attemptReference;
    for (const query of ['kind=observe', `kind=observe&priorAttemptReference=${reference}&timing=now`, 'kind=observe&priorAttemptReference=00000000-0000-4000-8000-000000000099']) {
      expect((await h.get(`/api/subscriptions/subscription-example/cancel-preview?${query}`)).status).not.toBe(200);
    }
    expect(h.read).not.toHaveBeenCalled(); expect(h.write).not.toHaveBeenCalled();
  });
  it('rejects unknown confirmation fields rather than trusting caller-selected provider or workspace IDs', async () => {
    const h = harness();
    expect((await h.post({ kind: 'cancel', timing: 'now', requestKey: 'key-example', expected: cancellationExamplePreview().expected, providerSubscriptionId: 'sub_other' })).status).toBe(400);
    expect(h.write).not.toHaveBeenCalled();
  });
});
