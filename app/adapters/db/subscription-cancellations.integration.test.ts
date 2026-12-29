import { createContentHash } from '#adapters/crypto/content-hash.js';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DELETED_MEMBER_DISPLAY, cancellationRequestId, memberTombstone, ok,
  type CancellationProviderState, type CreateSubscriptionCancellation, type Identity,
} from '#core/domain/index.js';
import { createSubscriptionCancellation, previewSubscriptionCancellation, listSubscriptionCancellations, type SubscriptionCancellationDeps } from '#core/server/usecases/subscription-cancellation.js';
import { createSubscriptionCancellationRepository } from './subscription-cancellations.js';
import { createTestDatabase } from './test-database-name.js';
import { createLockWaitWatch, openTestSession } from './lock-wait-test-helpers.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { lockPaymentSettlement } from './payment-transaction.js';
import { appendMemberEvent } from './member-events.js';
import { createMemberErasureRepository } from './repositories.js';
import { memberEvents, memberSubscriptions, members, productPrices, products, tenantAdmins, tenants, user } from './schema.js';
import type { Db } from './client.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;
let f: { tenantId: string; otherTenantId: string; memberId: string; subscriptionId: string; otherSubscriptionId: string };
const hash = createContentHash();
const now = '1998-07-01T10:00:00.000Z';
const end = '1998-08-01T00:00:00.000Z';
const watch = createLockWaitWatch(beforeEach);
const deferred = () => { let resolve = () => {}; const promise = new Promise<void>((done) => { resolve = done; }); return { promise, resolve }; };
const ctx = (): { identity: Identity } => ({ identity: { userId: 'owner-example', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null, tenantAccess: 'staff', tenantId: f.tenantId, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false } });

beforeAll(async () => {
  database = await createTestDatabase('together_staff_subscription_cancellation', process.env['DATABASE_URL'] ?? '');
  await database.db.insert(user).values({ id: 'owner-example', email: 'owner@example.test', name: 'Owner', emailVerified: true });
});
afterAll(async () => { await database?.close(); });
beforeEach(async () => {
  const n = ++sequence;
  f = { tenantId: `workspace-${n}-a`, otherTenantId: `workspace-${n}-b`, memberId: `member-${n}-a`, subscriptionId: `subscription-${n}-a`, otherSubscriptionId: `subscription-${n}-b` };
  for (const [suffix, tenantId, slug, mode] of [['a', f.tenantId, `acme-${n}`, 'live'], ['b', f.otherTenantId, `studio-${n}`, 'test']] as const) {
    await database.db.insert(tenants).values({ id: tenantId, slug, name: suffix === 'a' ? 'Acme' : 'Studio', createdAt: now });
    await database.db.insert(tenantAdmins).values({ id: `staff-${n}-${suffix}`, tenantId, userId: 'owner-example', role: 'owner' });
    await database.db.insert(user).values({ id: `buyer-${n}-${suffix}`, email: `buyer-${n}-${suffix}@example.test`, name: 'Buyer', emailVerified: true });
    await database.db.insert(members).values({ id: `member-${n}-${suffix}`, tenantId, userId: `buyer-${n}-${suffix}`, email: `buyer-${n}-${suffix}@example.test`, createdAt: now });
    await database.db.insert(products).values({ id: `product-${n}-${suffix}`, tenantId, slug: 'course', title: 'Course', type: 'course', description: '', published: true, priceCents: 1000, currency: 'PLN', createdAt: now });
    await database.db.insert(productPrices).values({ id: `price-${n}-${suffix}`, tenantId, productId: `product-${n}-${suffix}`, kind: 'recurring', interval: 'month', amountCents: 1000, currency: 'PLN', createdAt: now });
    await database.db.insert(memberSubscriptions).values({ id: `subscription-${n}-${suffix}`, tenantId, memberId: `member-${n}-${suffix}`, productId: `product-${n}-${suffix}`, priceId: `price-${n}-${suffix}`, provider: 'stripe', providerSubscriptionId: `sub_example_${n}_${suffix}`, status: 'active', mode, currentPeriodEnd: end, cancelAtPeriodEnd: false, createdAt: now, updatedAt: now });
  }
});
const deps = (): SubscriptionCancellationDeps => {
  let idSequence = 0;
  const repository = createSubscriptionCancellationRepository(database.db);
  const provider: CancellationProviderState = { id: `sub_example_${sequence}_a`, status: 'active', mode: 'live', currentPeriodEnd: end, cancelAtPeriodEnd: false, cancelAt: null, endedAt: null, scheduleId: null, customerId: null, metadataTenantId: f.tenantId };
  return {
    repository, ids: { nextId: () => `00000000-0000-4000-8000-${String(++idSequence).padStart(12, '0')}` }, credentials: { resolve: async (tenantId) => {
      const target = tenantId === f.tenantId ? f.subscriptionId : f.otherSubscriptionId;
      const source = (await repository.read(tenantId, target, 'owner-example'))?.source;
      if (source == null) throw new Error('Missing source');
      return ok({ source, restrictedKey: 'rk_live_example' });
    } },
    clock: { nowIso: () => now }, hash, ownership: { hasForeignOwner: async () => false },
    payment: { readSubscriptionForCancellation: async () => ({ kind: 'observed', state: { ...provider } }), cancelSubscription: async (input) => {
      provider.status = input.timing === 'now' ? 'canceled' : 'active'; provider.cancelAtPeriodEnd = input.timing === 'period_end';
      return ok({ canceled: input.timing === 'now', alreadySettled: false, outcome: { kind: 'observed', state: { ...provider } } });
    } },
  };
};
const inputFor = async (d: SubscriptionCancellationDeps, requestKey = 'key-1'): Promise<CreateSubscriptionCancellation> => {
  const preview = await previewSubscriptionCancellation(ctx(), f.subscriptionId, 'now', d);
  if (!preview.ok) throw new Error(preview.error.message);
  if (preview.value.expected === null) throw new Error('No offer');
  return { kind: 'cancel', timing: 'now', requestKey, expected: preview.value.expected };
};
const erase = (db: Db) => {
  const tombstone = memberTombstone(f.memberId);
  return createMemberErasureRepository(db, { compute: (tenantId, value) => hash.sha256(`${tenantId}:${value}`) })
    .pseudonymize(f.tenantId, { memberId: f.memberId, deletedAt: now, tombstoneEmail: tombstone.email, severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY });
};
const memberCondition = () => and(eq(members.tenantId, f.tenantId), eq(members.id, f.memberId));
const subscriptionCondition = () => and(eq(memberSubscriptions.tenantId, f.tenantId), eq(memberSubscriptions.id, f.subscriptionId));
const backend = async (tx: Db) => {
  const [row] = await tx.select({ pid: sql<number>`pg_backend_pid()` }).from(sql`(values (1)) as backend(value)`);
  if (row === undefined) throw new Error('Backend is missing');
  return row.pid;
};
const webhookEvent = () => ({ id: `webhook-${sequence}`, tenantId: f.tenantId, memberId: f.memberId, type: 'subscription-change' as const,
  payload: { subscriptionId: f.subscriptionId, productId: `product-${sequence}-a`, status: 'canceled' as const, currentPeriodEnd: end, cancelAtPeriodEnd: false, provider: 'stripe' as const }, occurredAt: now });

describe('staff cancellation PostgreSQL boundaries', () => {
  it('commits typed request before provider I/O and holds neither member nor subscription lock during the call', async () => {
    const d = deps(); const input = await inputFor(d); const original = await d.repository.read(f.tenantId, f.subscriptionId, 'owner-example');
    const write = vi.fn<SubscriptionCancellationDeps['payment']['cancelSubscription']>(async () => {
      const reader = await openTestSession(database.url);
      try {
        expect((await reader.query('select type from member_events where tenant_id=$1 and id=$2', [f.tenantId, cancellationRequestId(f.tenantId, f.subscriptionId, input.requestKey)])).rows).toEqual([{ type: 'subscription-cancellation-requested' }]);
        await reader.query('begin');
        await reader.query('select id from members where tenant_id=$1 and id=$2 for update nowait', [f.tenantId, f.memberId]);
        await reader.query('select id from member_subscriptions where tenant_id=$1 and id=$2 for update nowait', [f.tenantId, f.subscriptionId]);
        await reader.query('commit');
      } finally { await reader.end(); }
      return ok({ canceled: true, alreadySettled: false, outcome: { kind: 'observed', state: { id: `sub_example_${sequence}_a`, status: 'canceled', mode: 'live', currentPeriodEnd: end, cancelAtPeriodEnd: false, cancelAt: null, endedAt: null, scheduleId: null, customerId: null, metadataTenantId: f.tenantId } } });
    });
    d.payment.cancelSubscription = write;
    expect((await createSubscriptionCancellation(ctx(), f.subscriptionId, input, d)).ok).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    expect((await d.repository.read(f.tenantId, f.subscriptionId, 'owner-example'))?.subscription).toEqual(original?.subscription);
    expect(await d.repository.read(f.tenantId, f.otherSubscriptionId, 'owner-example')).toBe(null);
    expect((await d.repository.read(f.otherTenantId, f.otherSubscriptionId, 'owner-example'))?.attempts).toEqual([]);
  });
  it.each(['webhook_first', 'staff_first'] as const)('does not deadlock with settlement update then member-event foreign key: %s', async (order) => {
    const observer = await openTestSession(database.url);
    const ready = deferred(); const release = deferred(); let webhookPid = 0;
    const webhook = () => database.db.transaction(async (tx) => {
      await lockPaymentSettlement(tx, f.tenantId); await lockEmailEventErasure(tx, f.tenantId);
      await tx.update(memberSubscriptions).set({ status: 'canceled' }).where(subscriptionCondition());
      webhookPid = await backend(tx); ready.resolve(); await release.promise;
      await appendMemberEvent(tx, webhookEvent());
    }, { isolationLevel: 'read committed' });
    try {
      const runStaff = async (tx: Db) => {
        if (order === 'staff_first') await tx.select({ id: members.id }).from(members).where(memberCondition()).for('no key update');
        const delivery = webhook(); await ready.promise;
        const staff = createSubscriptionCancellationRepository(tx).change(f.tenantId, f.subscriptionId, 'owner-example', (state) => ok({ value: state.subscription.status }));
        await watch.untilBlockedBy(observer, webhookPid); release.resolve();
        const result = await staff; await delivery;
        expect(result).toEqual(ok('canceled'));
      };
      if (order === 'staff_first') await database.db.transaction(runStaff, { isolationLevel: 'read committed' });
      else await runStaff(database.db);
    } finally { release.resolve(); await observer.end(); }
  });
  it.each(['erasure_first', 'staff_first'] as const)('serializes member erasure without acquiring its advisory lock after a member lock: %s', async (order) => {
    const d = deps(); const input = await inputFor(d); const observer = await openTestSession(database.url);
    try {
      if (order === 'erasure_first') {
        let pending: ReturnType<typeof d.repository.change> | undefined;
        await database.db.transaction(async (tx) => {
          await lockEmailEventErasure(tx, f.tenantId);
          await tx.select({ id: members.id }).from(members).where(memberCondition()).for('update');
          const pid = await backend(tx);
          pending = d.repository.change(f.tenantId, f.subscriptionId, 'owner-example', (state) => ok({ value: state.subscription.status }));
          await watch.untilBlockedBy(observer, pid);
          expect(await erase(tx)).not.toBe(null);
        }, { isolationLevel: 'read committed' });
        expect(await pending).toEqual(ok('canceled'));
      } else {
        let erasure: ReturnType<typeof erase> | undefined;
        await database.db.transaction(async (tx) => {
          await tx.select({ id: members.id }).from(members).where(memberCondition()).for('no key update');
          const pid = await backend(tx); erasure = erase(database.db); await watch.untilBlockedBy(observer, pid);
          const id = cancellationRequestId(f.tenantId, f.subscriptionId, input.requestKey);
          expect((await createSubscriptionCancellationRepository(tx).change(f.tenantId, f.subscriptionId, 'owner-example', () => ok({ value: true,
            event: { id, tenantId: f.tenantId, memberId: f.memberId, type: 'subscription-cancellation-requested', occurredAt: now,
              payload: { ...input, kind: 'cancel', timing: 'now', priorAttemptReference: null, attemptReference: '00000000-0000-4000-8000-000000000001', subscriptionId: f.subscriptionId, providerSubscriptionId: `sub_example_${sequence}_a`, actorUserId: 'owner-example', mode: 'live', observedAt: now, previousRequestId: null } },
          }))).ok).toBe(true);
        }, { isolationLevel: 'read committed' });
        expect(await erasure).not.toBe(null);
        const history = await listSubscriptionCancellations(ctx(), f.subscriptionId, {}, d);
        expect(history).toMatchObject({ ok: true, value: { attempts: [{ request: { timing: 'now', mode: 'live' } }] } });
        expect(JSON.stringify(history)).not.toContain('actorUserId');
        expect(JSON.stringify(history)).not.toContain('buyer-');
        expect(JSON.stringify(history)).not.toContain('@');
      }
      expect((await database.db.select().from(members).where(memberCondition()))[0]?.deletedAt).toBe(now);
    } finally { await observer.end(); }
  });
  it('permits a narrow new billing cancellation of a retained erased member without restoring identity or access', async () => {
    const d = deps(); await erase(database.db);
    const input = await inputFor(d); expect(input.expected.localStatus).toBe('canceled');
    expect((await createSubscriptionCancellation(ctx(), f.subscriptionId, input, d)).ok).toBe(true);
    expect((await database.db.select().from(members).where(memberCondition()))[0]?.deletedAt).toBe(now);
    expect((await database.db.select().from(memberSubscriptions).where(subscriptionCondition()))[0]?.status).toBe('canceled');
  });
  it('keeps test-mode cancellation in its selected workspace and mode', async () => {
    const d = deps(); const other = { identity: { ...ctx().identity, tenantId: f.otherTenantId } };
    const observed = (input: { tenantId: string; providerSubscriptionId: string; mode?: 'live' | 'test' }, status: string): CancellationProviderState => ({ id: input.providerSubscriptionId, mode: input.mode ?? 'live', status, cancelAtPeriodEnd: false, currentPeriodEnd: end, cancelAt: null, endedAt: null, scheduleId: null, customerId: null, metadataTenantId: input.tenantId });
    const read = vi.fn<NonNullable<SubscriptionCancellationDeps['payment']['readSubscriptionForCancellation']>>(async (input) => ({ kind: 'observed', state: observed(input, 'active') }));
    const write = vi.fn<SubscriptionCancellationDeps['payment']['cancelSubscription']>(async (input) => ok({ canceled: true, alreadySettled: false, outcome: { kind: 'observed', state: observed(input, 'canceled') } }));
    d.payment = { readSubscriptionForCancellation: read, cancelSubscription: write };
    const preview = await previewSubscriptionCancellation(other, f.otherSubscriptionId, 'now', d);
    if (!preview.ok) throw new Error(preview.error.message);
  if (preview.value.expected === null) throw new Error('No offer');
    expect(preview.value.expected.mode).toBe('test');
    expect((await createSubscriptionCancellation(other, f.otherSubscriptionId, { kind: 'cancel', timing: 'now', requestKey: 'same-key', expected: preview.value.expected }, d)).ok).toBe(true);
    expect(write.mock.calls[0]?.[0]).toMatchObject({ tenantId: f.otherTenantId, mode: 'test', providerSubscriptionId: `sub_example_${sequence}_b` });
    expect((await d.repository.read(f.tenantId, f.subscriptionId, 'owner-example'))?.attempts).toEqual([]);
    expect(await createSubscriptionCancellation(ctx(), f.otherSubscriptionId, { kind: 'cancel', timing: 'now', requestKey: 'same-key', expected: preview.value.expected }, d)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(write).toHaveBeenCalledTimes(1);
  });
  it('does not reserve another subscription of the same member during provider I/O', async () => {
    const d = deps(); const secondId = `${f.subscriptionId}-second`;
    const first = await d.repository.read(f.tenantId, f.subscriptionId, 'owner-example');
    if (first === null) throw new Error('Missing subscription');
    await database.db.insert(memberSubscriptions).values({ ...first.subscription, id: secondId, providerSubscriptionId: 'sub_second' });
    d.payment.readSubscriptionForCancellation = async (input) => ({ kind: 'observed', state: { id: input.providerSubscriptionId, mode: 'live', status: 'active', cancelAtPeriodEnd: false, currentPeriodEnd: end, cancelAt: null, endedAt: null, scheduleId: null, customerId: null, metadataTenantId: f.tenantId } });
    const started = deferred(); const finish = deferred(); let calls = 0;
    d.payment.cancelSubscription = async (input) => {
      if (++calls === 1) { started.resolve(); await finish.promise; }
      return ok({ canceled: true, alreadySettled: false, outcome: { kind: 'observed', state: { id: input.providerSubscriptionId, mode: 'live', status: 'canceled', cancelAtPeriodEnd: false, currentPeriodEnd: end, cancelAt: null, endedAt: null, scheduleId: null, customerId: null, metadataTenantId: f.tenantId } } });
    };
    const pending = createSubscriptionCancellation(ctx(), f.subscriptionId, await inputFor(d), d); await started.promise;
    try {
      const preview = await previewSubscriptionCancellation(ctx(), secondId, 'now', d);
      if (!preview.ok) throw new Error(preview.error.message);
  if (preview.value.expected === null) throw new Error('No offer');
      expect((await createSubscriptionCancellation(ctx(), secondId, { kind: 'cancel', timing: 'now', requestKey: 'key-1', expected: preview.value.expected }, d)).ok).toBe(true);
    } finally { finish.resolve(); }
    expect((await pending).ok).toBe(true); expect(calls).toBe(2);
  });
  it('includes retained events from an earlier member/provider binding in the subscription revision', async () => {
    const d = deps(); const input = await inputFor(d); const oldMember = `retained-member-${sequence}`;
    await database.db.insert(user).values({ id: oldMember, email: `${oldMember}@example.test`, name: 'Retained' });
    await database.db.insert(members).values({ id: oldMember, tenantId: f.tenantId, userId: oldMember, email: `${oldMember}@example.test`, createdAt: now });
    const id = cancellationRequestId(f.tenantId, f.subscriptionId, 'older-binding');
    await appendMemberEvent(database.db, { id, tenantId: f.tenantId, memberId: oldMember, type: 'subscription-cancellation-requested', occurredAt: now,
      payload: { kind: 'cancel', timing: 'now', requestKey: 'older-binding', priorAttemptReference: null, attemptReference: '00000000-0000-4000-8000-000000000099', subscriptionId: f.subscriptionId, providerSubscriptionId: 'sub_old_binding', actorUserId: 'owner-example', mode: 'live', observedAt: now, previousRequestId: null,
        expected: { ...input.expected, memberId: oldMember, providerSubscriptionId: 'sub_old_binding' } } });
    const state = await d.repository.read(f.tenantId, f.subscriptionId, 'owner-example');
    expect(state?.attempts).toHaveLength(1); expect(state?.decisionRevision.request).not.toBe('0');
    expect(await createSubscriptionCancellation(ctx(), f.subscriptionId, input, d)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
  it('reads exact request and result sequences above the JavaScript safe integer boundary', async () => {
    await database.db.execute(sql`select setval(pg_get_serial_sequence('member_events', 'sequence'), 9007199254740992)`);
    const d = deps(); const input = await inputFor(d);
    expect((await createSubscriptionCancellation(ctx(), f.subscriptionId, input, d)).ok).toBe(true);
    const state = await d.repository.read(f.tenantId, f.subscriptionId, 'owner-example');
    expect(state?.decisionRevision).toEqual({ request: '9007199254740993', result: '9007199254740994' });
    expect(Date.parse(state?.attempts[0]?.requestedAt ?? '')).toBeGreaterThan(Date.parse(now));
  });
  it('records requestedAt only after a real PostgreSQL subscription row-lock wait is released', async () => {
    const d = deps(); const input = await inputFor(d); const holder = await openTestSession(database.url); const observer = await openTestSession(database.url);
    let pending: ReturnType<typeof createSubscriptionCancellation> | undefined;
    try {
      await holder.query('begin');
      const backend = await holder.query<{ pid: number }>('select pg_backend_pid() as pid');
      const pid = backend.rows[0]?.pid; if (pid === undefined) throw new Error('Missing backend');
      await holder.query('select id from member_subscriptions where tenant_id=$1 and id=$2 for update', [f.tenantId, f.subscriptionId]);
      pending = createSubscriptionCancellation(ctx(), f.subscriptionId, input, d);
      await watch.untilBlockedBy(observer, pid);
      const release = await holder.query<{ releasedAt: string }>(`select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "releasedAt"`);
      const releasedAt = release.rows[0]?.releasedAt; if (releasedAt === undefined) throw new Error('Missing database time');
      await holder.query('commit');
      const result = await pending;
      expect(result.ok).toBe(true); if (!result.ok) throw new Error(result.error.message);
      expect(Date.parse(result.value.attempt.requestedAt)).toBeGreaterThanOrEqual(Date.parse(releasedAt));
      const saved = await d.repository.read(f.tenantId, f.subscriptionId, 'owner-example');
      expect(saved?.attempts[0]?.requestedAt).toBe(result.value.attempt.requestedAt);
    } finally { await holder.query('rollback'); await pending; await Promise.all([holder.end(), observer.end()]); }
  });
  it('one of two concurrent new keys wins admission and same-key re-delivery remains local', async () => {
    const d = deps(); const input = await inputFor(d); const started = deferred(); const finish = deferred();
    d.payment.cancelSubscription = async () => { started.resolve(); await finish.promise; return ok({ canceled: false, alreadySettled: false, outcome: { kind: 'unknown', diagnostic: 'provider_unavailable' } }); };
    const first = createSubscriptionCancellation(ctx(), f.subscriptionId, input, d); await started.promise;
    try {
      expect(await createSubscriptionCancellation(ctx(), f.subscriptionId, input, d)).toMatchObject({ ok: true, value: { attempt: { state: 'in_progress' } } });
      expect(await createSubscriptionCancellation(ctx(), f.subscriptionId, { ...input, requestKey: 'key-2' }, d)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    } finally { finish.resolve(); }
    expect(await first).toMatchObject({ ok: true, value: { attempt: { state: 'unconfirmed' } } });
    expect((await database.db.select().from(memberEvents).where(and(eq(memberEvents.tenantId, f.tenantId), eq(memberEvents.type, 'subscription-cancellation-requested'))))).toHaveLength(1);
  });
});
