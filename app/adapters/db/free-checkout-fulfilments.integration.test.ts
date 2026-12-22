import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { FreeCheckoutEvent } from '#core/domain/index.js';

import { createFreeCheckoutFulfilmentRepository } from './free-checkout-fulfilments.js';
import { freeCheckoutFulfilments, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-12-22T10:00:00.000Z';
const later = '2026-12-22T10:10:00.000Z';
const leaseMs = 5 * 60_000;
let database: Awaited<ReturnType<typeof createTestDatabase>>;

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
beforeEach(async () => { await database.db.delete(freeCheckoutFulfilments); });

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
});
