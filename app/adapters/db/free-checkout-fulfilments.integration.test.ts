import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS, type FreeCheckoutEvent } from '#core/domain/index.js';

import { failPendingFreeCheckoutsOfErasedBuyer } from './free-checkout-fulfilment-erasure.js';
import { createFreeCheckoutFulfilmentRepository } from './free-checkout-fulfilments.js';
import { createLockWaitWatch, SESSION_DEFAULTS } from './lock-wait-test-helpers.js';
import { freeCheckoutFulfilments, processedPaymentEvents, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-12-22T10:00:00.000Z';
const retryAt = '2026-12-22T10:01:00.000Z';
const later = '2026-12-22T10:10:00.000Z';
const leaseMs = 5 * 60_000;
let database: Awaited<ReturnType<typeof createTestDatabase>>;
const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);

const freeEvent = (tenantId: string, captureId: string): FreeCheckoutEvent => ({
  id: `event_free_${captureId}`,
  type: 'checkout.session.completed',
  objectId: `free_${captureId}`,
  checkoutSession: {
    email: 'buyer@example.org',
    paymentStatus: 'no_payment_required',
    subscriptionId: null,
    paymentIntentId: null,
    invoiceId: null,
    amountTotalCents: 0,
    discountTotalCents: 0,
    metadata: {
      tenantId,
      productId: 'product-1',
      priceId: null,
      memberEmail: 'buyer@example.org',
      language: null,
      checkoutConsentCaptureId: captureId,
      couponCheckoutSessionId: null,
      checkoutSnapshotId: `snapshot-${captureId}`,
      salesLinkId: null,
    },
  },
});

beforeAll(async () => {
  database = await createTestDatabase('together_free_checkout_fulfilments', baseDatabaseUrl);
  await database.db.insert(tenants).values([
    { id: 'tenant-a', slug: 'tenant-a', name: 'Workspace A', createdAt: now },
    { id: 'tenant-b', slug: 'tenant-b', name: 'Workspace B', createdAt: now },
  ]);
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(async () => {
  await database.db.delete(freeCheckoutFulfilments);
  await database.db.delete(processedPaymentEvents);
});

describe('free checkout fulfilments', () => {
  it('opens an intent once per event, already leased, and keeps it from the dispatcher until the lease runs out', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    const opened = await repository.open('tenant-a', { event: freeEvent('tenant-a', 'capture-1'), now, leaseMs });
    expect(opened).toMatchObject({
      intent: { tenantId: 'tenant-a', eventId: 'event_free_capture-1', checkoutSnapshotId: 'snapshot-capture-1', status: 'pending', attempts: 1 },
      lease: { lockedAt: now },
    });
    expect(await repository.open('tenant-a', { event: freeEvent('tenant-a', 'capture-1'), now, leaseMs })).toBeNull();
    expect(await repository.claimDue({ now, leaseMs })).toBeNull();
    expect(await repository.countDue({ now: later })).toBe(1);
    expect(await repository.claimDue({ now: later, leaseMs })).toMatchObject({ intent: { attempts: 2 }, lease: { lockedAt: later } });
  });

  it('keeps one tenant\'s intent from blocking another tenant\'s intent with the same event id', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    const first = await repository.open('tenant-a', { event: freeEvent('tenant-a', 'capture-shared'), now, leaseMs });
    const second = await repository.open('tenant-b', { event: freeEvent('tenant-b', 'capture-shared'), now, leaseMs });
    expect(first).toMatchObject({ intent: { tenantId: 'tenant-a', eventId: 'event_free_capture-shared' } });
    expect(second).toMatchObject({ intent: { tenantId: 'tenant-b', eventId: 'event_free_capture-shared' } });
    if (first === null || second === null) throw new Error('intent not opened');
    expect(await repository.settle('tenant-a', 'event_free_capture-shared', first.lease, {
      status: 'pending', nextAttemptAt: retryAt, lastError: 'internal', now,
    })).toBe(true);
    expect(await repository.claimDue({ now: retryAt, leaseMs })).toMatchObject({
      intent: { tenantId: 'tenant-a', eventId: 'event_free_capture-shared', attempts: 2 },
      lease: { lockedAt: retryAt },
    });
    const [otherWorkspaceRow] = await database.db.select({ attempts: freeCheckoutFulfilments.attempts })
      .from(freeCheckoutFulfilments)
      .where(eq(freeCheckoutFulfilments.tenantId, 'tenant-b'));
    expect(otherWorkspaceRow).toEqual({ attempts: 1 });
    expect(await repository.settle('tenant-b', 'event_free_capture-shared', second.lease, {
      status: 'completed', nextAttemptAt: null, lastError: null, now,
    })).toBe(true);
    expect(await repository.lockStatus('tenant-a', 'event_free_capture-shared')).toBe('pending');
    expect(await repository.lockStatus('tenant-b', 'event_free_capture-shared')).toBe('completed');
  });

  it('lets two concurrent dispatchers claim distinct intents and never the same one twice', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    await repository.open('tenant-a', { event: freeEvent('tenant-a', 'capture-a'), now, leaseMs });
    await repository.open('tenant-b', { event: freeEvent('tenant-b', 'capture-b'), now, leaseMs });
    const claims = await Promise.all([repository.claimDue({ now: later, leaseMs }), repository.claimDue({ now: later, leaseMs })]);
    expect(claims.map((claim) => claim?.intent.eventId).toSorted()).toEqual(['event_free_capture-a', 'event_free_capture-b']);
    const again = await Promise.all([repository.claimDue({ now: later, leaseMs }), repository.claimDue({ now: later, leaseMs })]);
    expect(again).toEqual([null, null]);
  });

  it('settles only through the current lease and drops the buyer e-mail once the intent is final', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    const opened = await repository.open('tenant-a', { event: freeEvent('tenant-a', 'capture-1'), now, leaseMs });
    const reclaimed = await repository.claimDue({ now: later, leaseMs });
    if (opened === null || reclaimed === null) throw new Error('intent not leased');
    const done = { status: 'completed' as const, nextAttemptAt: null, lastError: null, now: later };
    expect(await repository.settle('tenant-a', 'event_free_capture-1', opened.lease, done)).toBe(false);
    expect(await repository.settle('tenant-b', 'event_free_capture-1', reclaimed.lease, done)).toBe(false);
    expect(await repository.settle('tenant-a', 'event_free_capture-1', reclaimed.lease, done)).toBe(true);
    expect(await repository.settle('tenant-a', 'event_free_capture-1', reclaimed.lease, done)).toBe(false);
    const [row] = await database.db.select().from(freeCheckoutFulfilments);
    expect(row).toMatchObject({ status: 'completed', lockedAt: null, nextAttemptAt: null });
    expect(row?.event).toMatchObject({ checkoutSession: { email: null, metadata: { memberEmail: null, checkoutSnapshotId: 'snapshot-capture-1' } } });
  });

  it('keeps the buyer e-mail while the intent waits for a retry', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    const opened = await repository.open('tenant-a', { event: freeEvent('tenant-a', 'capture-1'), now, leaseMs });
    if (opened === null) throw new Error('intent not opened');
    expect(await repository.settle('tenant-a', 'event_free_capture-1', opened.lease, {
      status: 'pending', nextAttemptAt: later, lastError: 'internal', now,
    })).toBe(true);
    expect(await repository.countDue({ now: later })).toBe(1);
    expect(await repository.claimDue({ now: later, leaseMs })).toMatchObject({
      intent: { attempts: 2, lastError: 'internal', event: { checkoutSession: { email: 'buyer@example.org' } } },
    });
  });

  it('fails and scrubs the erased buyer\'s pending intents so no retry recreates them, and leaves other buyers and tenants alone', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    const erased = await repository.open('tenant-a', { event: freeEvent('tenant-a', 'capture-erased'), now, leaseMs });
    const otherTenant = await repository.open('tenant-b', { event: freeEvent('tenant-b', 'capture-other-tenant'), now, leaseMs });
    const otherBuyerEvent = freeEvent('tenant-a', 'capture-other-buyer');
    await repository.open('tenant-a', {
      event: { ...otherBuyerEvent, checkoutSession: { ...otherBuyerEvent.checkoutSession, email: 'other@example.org', metadata: { ...otherBuyerEvent.checkoutSession.metadata, memberEmail: 'other@example.org' } } },
      now,
      leaseMs,
    });
    if (erased === null || otherTenant === null) throw new Error('intent not opened');

    await failPendingFreeCheckoutsOfErasedBuyer(database.db, 'tenant-a', { email: ' Buyer@Example.org ', now });

    expect(await repository.settle('tenant-a', 'event_free_capture-erased', erased.lease, {
      status: 'completed', nextAttemptAt: null, lastError: null, now,
    })).toBe(false);
    const claimed = await Promise.all([repository.claimDue({ now: later, leaseMs }), repository.claimDue({ now: later, leaseMs })]);
    expect(claimed.map((claim) => claim?.intent.eventId).toSorted()).toEqual(['event_free_capture-other-buyer', 'event_free_capture-other-tenant']);
    expect(await repository.claimDue({ now: later, leaseMs })).toBeNull();
    const rows = await database.db.select().from(freeCheckoutFulfilments);
    expect(rows.find((row) => row.eventId === 'event_free_capture-erased')).toMatchObject({
      status: 'failed',
      lastError: 'member_erased',
      lockedAt: null,
      nextAttemptAt: null,
      event: { checkoutSession: { email: null, metadata: { memberEmail: null } } },
    });
  });

  it('matches the erased buyer with the application\'s e-mail normalisation, including whitespace other than spaces', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    const event = freeEvent('tenant-a', 'capture-whitespace');
    await repository.open('tenant-a', {
      event: { ...event, checkoutSession: { ...event.checkoutSession, email: '\u00a0Buyer@Example.org\t', metadata: { ...event.checkoutSession.metadata, memberEmail: null } } },
      now,
      leaseMs,
    });

    await failPendingFreeCheckoutsOfErasedBuyer(database.db, 'tenant-a', { email: 'buyer@example.org\n', now });

    expect(await database.db.select({ status: freeCheckoutFulfilments.status, lastError: freeCheckoutFulfilments.lastError }).from(freeCheckoutFulfilments))
      .toEqual([{ status: 'failed', lastError: 'member_erased' }]);
  });

  it('leases an intent with no attempts left as spent and leaves its attempt count alone', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    await repository.open('tenant-a', { event: freeEvent('tenant-a', 'capture-1'), now, leaseMs });
    await database.db.update(freeCheckoutFulfilments).set({ attempts: FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS - 1 });
    const last = { attempts: FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS };
    expect(await repository.claimDue({ now: later, leaseMs })).toMatchObject({ intent: last, attemptsSpent: false });
    const afterTheLastLease = '2026-12-22T10:20:00.000Z';
    expect(await repository.claimDue({ now: afterTheLastLease, leaseMs })).toMatchObject({
      intent: last, attemptsSpent: true, lease: { lockedAt: afterTheLastLease },
    });
    expect(await repository.claimDue({ now: afterTheLastLease, leaseMs })).toBeNull();
  });

  it.each([
    ['its event was processed', 'tenant-a', 'processed', { status: 'completed', lastError: null }],
    ['its event is only claimed', 'tenant-a', 'processing', { status: 'failed', lastError: 'exhausted:unsettled' }],
    ['only another workspace processed the same event id', 'tenant-b', 'processed', { status: 'failed', lastError: 'exhausted:unsettled' }],
  ] as const)('closes an intent by its payment event when %s', async (_label, eventTenantId, eventStatus, closed) => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    const opened = await repository.open('tenant-a', { event: freeEvent('tenant-a', 'capture-1'), now, leaseMs });
    if (opened === null) throw new Error('intent not opened');
    await database.db.insert(processedPaymentEvents).values({
      id: 'event_free_capture-1', tenantId: eventTenantId, type: 'checkout.session.completed', objectId: 'free_capture-1', processedAt: now, status: eventStatus,
    });
    const input = { lastError: 'exhausted:unsettled', now: later };
    expect(await repository.close('tenant-a', 'event_free_capture-1', { lockedAt: later }, input)).toBeNull();
    expect(await repository.close('tenant-b', 'event_free_capture-1', opened.lease, input)).toBeNull();
    expect(await repository.close('tenant-a', 'event_free_capture-1', opened.lease, input)).toBe(closed.status);
    const [row] = await database.db.select().from(freeCheckoutFulfilments);
    expect(row).toMatchObject({
      ...closed, lockedAt: null, nextAttemptAt: null, event: { checkoutSession: { email: null, metadata: { memberEmail: null } } },
    });
  });

  it.each(SESSION_DEFAULTS)('closes an intent as completed when its payment commits while the close waits, with %s as the session default', async (sessionDefault) => {
    const eventId = 'event_free_capture-1';
    const opened = await createFreeCheckoutFulfilmentRepository(database.db).open('tenant-a', { event: freeEvent('tenant-a', 'capture-1'), now, leaseMs });
    if (opened === null) throw new Error('intent not opened');
    const closed = await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault,
      hold: async (tx) => {
        await createFreeCheckoutFulfilmentRepository(tx).lockStatus('tenant-a', eventId);
        await tx.insert(processedPaymentEvents).values({
          id: eventId, tenantId: 'tenant-a', type: 'checkout.session.completed', objectId: 'free_capture-1', processedAt: now, status: 'processed',
        });
      },
      take: (db) => createFreeCheckoutFulfilmentRepository(db).close('tenant-a', eventId, opened.lease, { lastError: 'exhausted:unsettled', now: later }),
    });
    expect(closed).toBe('completed');
  });
});
