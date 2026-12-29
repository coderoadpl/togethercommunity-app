import { afterEach, beforeEach, expect, it } from 'vitest';
import { and, asc, eq } from 'drizzle-orm';
import { orderShippingSchema } from '#core/domain/index.js';
import { createFurgonetkaShipmentRepository } from './furgonetka-shipments.js';
import { createOrderFulfilmentRepository } from './order-fulfilment.js';
import { furgonetkaSlots } from './furgonetka-schema.js';
import { createFurgonetkaTrackingRepository } from './furgonetka-tracking.js';
import { members, orders, orderShipmentEvents, products, tenants, user } from './schema.js';
import { createShipxShipmentRepository } from './shipx.js';
import { createTestDatabase } from './test-database-name.js';

const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-11-28T10:00:00.000Z';
const later = '2026-11-28T10:01:30.000Z';
const afterChargeLease = '2026-11-28T10:03:00.000Z';
const binding = { slot: 'sandbox' as const, companyId: 42, generation: 'track-generation' };
const hash = 'example-capability-hash';
const shipping = orderShippingSchema.parse({
  carrier: 'furgonetka', label: 'Delivery', rateId: 'rate', amountCents: 499, vatRatePercent: 23, pickupPoint: null,
  furgonetka: { companyId: 42, serviceId: 101, carrierCode: 'dpd', carrierLabel: 'DPD' }, phone: '+48500000000',
  address: { name: 'Example Receiver', line1: 'Example Road 1', line2: null, postalCode: '00-001', city: 'Example City', country: 'PL' },
});
let database: Awaited<ReturnType<typeof createTestDatabase>> | undefined;

beforeEach(async () => {
  database = await createTestDatabase('together_furgonetka_shipments', baseUrl);
  await database.db.insert(tenants).values([
    { id: 'workspace', slug: 'workspace', name: 'Example workspace', createdAt: now },
    { id: 'other', slug: 'other', name: 'Other workspace', createdAt: now },
  ]);
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.org', name: 'Example Receiver' });
  await database.db.insert(members).values({ id: 'member', tenantId: 'workspace', userId: 'buyer', email: 'buyer@example.org', createdAt: now });
  await database.db.insert(products).values({ id: 'product', tenantId: 'workspace', type: 'physical', deliveryMethod: 'shipping',
    description: '', slug: 'product', title: 'Example product', priceCents: 1001, currency: 'PLN', published: true, vatRate: 23, createdAt: now });
  await database.db.insert(furgonetkaSlots).values({ tenantId: 'workspace', ...binding, grant: { ciphertext: 'test-envelope' } });
  expect(await createFurgonetkaTrackingRepository(database.db).rotateWebhook('workspace', { ...binding, nonce: null }, 'example-nonce', hash)).toBe('rotated');
  await database.db.insert(orders).values(['workflow', 'shipx', 'discard', 'manual', 'tracking', 'old-tracking', 'consent', 'canceled'].map<typeof orders.$inferInsert>((id) => ({
    id, tenantId: 'workspace', memberId: 'member', productId: 'product', kind: 'one_time', status: 'paid',
    fulfilmentStatus: 'to_pack', amountCents: 1500, currency: 'PLN', provider: 'stripe', mode: 'test', shipping, createdAt: now,
    lines: [
      { productId: 'product', name: 'Example product', productType: 'physical', grossCents: 1001, netCents: 814, vatCents: 187, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 },
      { productId: 'shipping:rate', name: 'Delivery', productType: 'shipping', grossCents: 499, netCents: 406, vatCents: 93, vatRate: 23, vatExemptionBasis: null, issuedCount: null },
    ],
  })));
});

afterEach(async () => {
  const current = database;
  database = undefined;
  await current?.close();
});

const repos = () => {
  if (database === undefined) throw new Error('Test database unavailable');
  const db = database.db;
  return { db, furgonetka: createFurgonetkaShipmentRepository(db), shipx: createShipxShipmentRepository(db) };
};

const claim = (orderId: string, token: string, at = now) => ({ orderId, token, now: at, actorUserId: 'staff' });
const acquisition = (orderId: string, token: string, at = now) => ({
  ...claim(orderId, token, at), id: `${orderId}-${token}`, slot: 'sandbox' as const, companyId: 42, matchesOrder: () => true,
});
const stage = { reference: 'demo_01234567890123456', serviceId: 101, fingerprint: 'a'.repeat(64), format: 'digital' as const };
const charge = { uuid: '9cb78eaf-50c4-42f9-a1b3-8cb70a6f27f1', grossCents: 1199 };

it('preserves stage and charge intents across takeovers and prevents replays or cross-provider operations', async () => {
  const { db, furgonetka, shipx } = repos();
  const contenders = [acquisition('workflow', 'a'), acquisition('workflow', 'b')];
  const both = await Promise.all(contenders.map((attempt) => furgonetka.acquire('workspace', attempt)));
  expect(both.map((result) => result.kind).sort()).toEqual(['acquired', 'lease_held']);
  const first = contenders[both.findIndex((result) => result.kind === 'acquired')];
  if (first === undefined) throw new Error('Claim missing');
  expect(await shipx.acquire('workspace', {
    ...first, id: 'shipx-denied', environment: 'sandbox', organizationId: '42', leaseExpiredBefore: later, orderShippable: () => true,
  })).toEqual({ kind: 'other_provider' });
  expect(await shipx.findByOrder('workspace', first.orderId)).toBeNull();
  expect(await shipx.discardUnconfirmed('workspace', first.orderId, later, { at: later, actorUserId: null })).toBe(false);
  expect(await shipx.listEvents('workspace', first.orderId)).toEqual([]);
  expect(await furgonetka.beginStage('workspace', first, stage)).toBe(true);
  expect(await furgonetka.beginStage('workspace', first, stage)).toBe(false);
  expect(await furgonetka.discard('workspace', first.orderId, { now: later, actorUserId: null })).toBe(false);
  expect(await furgonetka.findByOrder('other', first.orderId)).toBeNull();
  expect(await furgonetka.recordPackage('workspace', { ...first, now: later }, '99', false)).toBe(false);
  const recovered = acquisition(first.orderId, 'recovered', later);
  expect(await furgonetka.acquire('workspace', recovered)).toMatchObject({ kind: 'acquired', shipment: { stage, packageId: null } });
  expect(await furgonetka.recordPackage('workspace', first, '99', false)).toBe(false);
  expect(await furgonetka.recordPackage('workspace', recovered, '99', true)).toBe(true);
  expect(await furgonetka.beginCharge('workspace', recovered, charge)).toBe(true);
  const resumedCharge = acquisition(first.orderId, 'resumed-charge', afterChargeLease);
  expect(await furgonetka.acquire('workspace', resumedCharge)).toMatchObject({ kind: 'acquired', shipment: { charge, packageId: '99', boughtAt: null } });
  expect(await furgonetka.beginCharge('workspace', resumedCharge, { ...charge, uuid: 'e88f4535-274d-446a-a644-00474a90a6bc' })).toBe(false);
  expect(await furgonetka.confirmBought('workspace', { ...recovered, now: afterChargeLease })).toBe(false);
  expect(await furgonetka.confirmBought('workspace', resumedCharge)).toBe(true);
  expect(await furgonetka.finish('workspace', resumedCharge)).toBe(true);
  expect(await furgonetka.findByOrder('workspace', first.orderId)).toMatchObject({ token: null, stage, charge, packageId: '99', boughtAt: afterChargeLease });
  const events = await db.select({ type: orderShipmentEvents.type }).from(orderShipmentEvents)
    .where(and(eq(orderShipmentEvents.tenantId, 'workspace'), eq(orderShipmentEvents.orderId, first.orderId))).orderBy(asc(orderShipmentEvents.sequence));
  expect(events.map(({ type }) => type)).toEqual(['attempt_claimed', 'attempt_marked', 'lease_taken_over', 'shipment_adopted', 'charge_intended', 'lease_taken_over', 'offer_bought', 'operation_finished']);
});

it('rejects existing ShipX rows, allows discard only before dispatch and rechecks eligibility before a write', async () => {
  const { db, furgonetka, shipx } = repos();
  await shipx.acquire('workspace', {
    ...claim('shipx', 'shipx-token'), id: 'shipx-shipment', environment: 'sandbox', organizationId: '42', leaseExpiredBefore: later, orderShippable: () => true,
  });
  expect(await furgonetka.acquire('workspace', acquisition('shipx', 'refused'))).toEqual({ kind: 'other_provider' });
  const noWrite = acquisition('discard', 'unwritten');
  expect(await furgonetka.acquire('workspace', { ...noWrite, matchesOrder: () => false })).toEqual({ kind: 'order_changed' });
  expect(await furgonetka.acquire('workspace', noWrite)).toMatchObject({ kind: 'acquired' });
  expect(await furgonetka.discard('workspace', noWrite.orderId, noWrite)).toBe(false);
  expect(await furgonetka.finish('workspace', noWrite)).toBe(true);
  expect(await furgonetka.discard('workspace', noWrite.orderId, noWrite)).toBe(true);
  const manual = acquisition('manual', 'claimed');
  expect(await furgonetka.acquire('workspace', manual)).toMatchObject({ kind: 'acquired' });
  await db.update(orders).set({ fulfilmentStatus: 'shipped' }).where(and(eq(orders.tenantId, 'workspace'), eq(orders.id, 'manual')));
  expect(await furgonetka.beginStage('workspace', manual, stage)).toBe(false);
});

it('fences tracking by connection and event time, and does not lose a signal during refresh', async () => {
  const { db, furgonetka } = repos();
  const queue = createFurgonetkaTrackingRepository(db);
  const tenantId = 'workspace';
  const target = { scope: 'workspace' as const, tenantId, binding };
  const job = { source: 'workspace' as const, organizationId: null, tenantId, binding, orderId: 'tracking' };
  expect(await queue.findWebhook(hash)).toEqual(target);
  const created = acquisition(job.orderId, 'purchase');
  expect(await furgonetka.acquire(tenantId, created)).toMatchObject({ kind: 'acquired' });
  expect(await furgonetka.beginStage(tenantId, created, stage)).toBe(true);
  expect(await furgonetka.recordPackage(tenantId, created, '450', false)).toBe(true);
  expect(await furgonetka.beginCharge(tenantId, created, charge)).toBe(true);
  expect(await furgonetka.confirmBought(tenantId, created)).toBe(true);
  expect(await furgonetka.finish(tenantId, created)).toBe(true);
  await queue.enqueue(target, 'not-the-hash', '450', now);
  await queue.enqueue(target, hash, '451', now);
  expect(await queue.listDue(later)).toEqual([]);
  await queue.enqueue(target, hash, '450', now);
  expect(await queue.listDue(later)).toEqual([job]);
  const refresh = { ...acquisition(job.orderId, 'track', later), trackingOnly: true };
  expect(await furgonetka.acquire(tenantId, refresh)).toMatchObject({ kind: 'acquired' });
  expect(await queue.listDue(later)).toEqual([]);
  const observation = { trackingState: 'delivered' as const, trackingObservedAt: later };
  expect(await furgonetka.recordTrackingStatus(tenantId, refresh, observation, 'replaced')).toBe(false);
  expect(await furgonetka.recordTrackingStatus(tenantId, refresh, observation, binding.generation)).toBe(true);
  expect(await furgonetka.recordTrackingStatus(tenantId, refresh, { trackingState: 'transit', trackingObservedAt: now }, binding.generation)).toBe(false);
  await queue.enqueue(target, hash, '450', later);
  await queue.settle(tenantId, job, refresh.token, later, null);
  await furgonetka.finish(tenantId, refresh);
  expect(await queue.listDue(afterChargeLease)).toEqual([job]);
  const final = { ...acquisition(job.orderId, 'final', afterChargeLease), trackingOnly: true };
  expect(await furgonetka.acquire(tenantId, final)).toMatchObject({ kind: 'acquired' });
  await queue.settle(tenantId, job, final.token, final.now, null);
  await furgonetka.finish(tenantId, final);
  expect(await queue.listDue(afterChargeLease)).toEqual([]);
  expect(await furgonetka.acquire(tenantId, { ...final, token: 'duplicate' })).toMatchObject({ kind: 'lease_held' });
  expect(await furgonetka.findByOrder(tenantId, job.orderId)).toMatchObject({ tracking: observation });
  const [order] = await db.select({ fulfilment: orders.fulfilmentStatus }).from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, job.orderId)));
  expect(order?.fulfilment).toBe('to_pack');
});

it('runs a targeted webhook for a 31-day-old shipment but excludes it from unidentified sweeps', async () => {
  const { db, furgonetka } = repos();
  const queue = createFurgonetkaTrackingRepository(db);
  const tenantId = 'workspace';
  const purchased = acquisition('old-tracking', 'purchase-old', '2026-10-28T09:00:00.000Z');
  expect(await furgonetka.acquire(tenantId, purchased)).toMatchObject({ kind: 'acquired' });
  expect(await furgonetka.beginStage(tenantId, purchased, stage)).toBe(true);
  expect(await furgonetka.recordPackage(tenantId, purchased, '452', false)).toBe(true);
  expect(await furgonetka.beginCharge(tenantId, purchased, charge)).toBe(true);
  expect(await furgonetka.confirmBought(tenantId, purchased)).toBe(true);
  await furgonetka.finish(tenantId, purchased);
  const target = { scope: 'workspace' as const, tenantId, binding };
  await queue.enqueue(target, hash, null, now);
  expect(await queue.listDue(later)).toEqual([]);
  await queue.enqueue(target, hash, '452', now);
  const job = { source: 'workspace' as const, organizationId: null, tenantId, binding, orderId: purchased.orderId };
  expect(await queue.listDue(later)).toEqual([job]);
  const refresh = { ...acquisition(job.orderId, 'refresh-old', later), trackingOnly: true };
  expect(await furgonetka.acquire(tenantId, refresh)).toMatchObject({ kind: 'acquired' });
  await queue.settle(tenantId, job, refresh.token, refresh.now, null);
  await furgonetka.finish(tenantId, refresh);
  expect(await queue.listDue(afterChargeLease)).toEqual([]);
});

it('keeps the original consent actor through a lease takeover and fences charges until readback', async () => {
  const { db, furgonetka } = repos();
  const tenantId = 'workspace';
  const owner = { ...acquisition('consent', 'owner-consent'), actorUserId: 'owner' };
  const reconciler = acquisition('consent', 'reconciler', later);
  const consent = { actorUserId: owner.actorUserId, generation: 'track-generation', token: owner.token, requestedAt: owner.now,
    terms: [{ service: 'dpd', version: 5 }] };
  expect(await furgonetka.acquire(tenantId, owner)).toMatchObject({ kind: 'acquired' });
  expect(await furgonetka.beginStage(tenantId, owner, stage)).toBe(true);
  expect(await furgonetka.recordPackage(tenantId, owner, '453', false)).toBe(true);
  expect(await furgonetka.beginConsent(tenantId, owner, { ...consent, generation: 'changed' })).toBe(false);
  expect(await furgonetka.beginConsent(tenantId, owner, consent)).toBe(true);
  expect(await furgonetka.acquire(tenantId, reconciler)).toMatchObject({ kind: 'acquired', shipment: { consent } });
  expect(await furgonetka.beginCharge(tenantId, reconciler, charge)).toBe(false);
  expect(await furgonetka.confirmConsent(tenantId, { ...owner, now: later }, consent, 'readback')).toBe(false);
  expect(await furgonetka.confirmConsent(tenantId, reconciler, consent, 'readback')).toBe(true);
  expect(await furgonetka.confirmConsent(tenantId, reconciler, consent, 'readback')).toBe(false);
  expect(await furgonetka.beginCharge(tenantId, reconciler, charge)).toBe(true);
  expect(await furgonetka.failCharge(tenantId, reconciler, charge.uuid)).toBe(true);
  expect(await furgonetka.failCharge(tenantId, reconciler, charge.uuid)).toBe(false);
  expect(await furgonetka.findByOrder(tenantId, owner.orderId)).toMatchObject({ consent: null, charge: { ...charge, failed: true } });
  const events = await db.select().from(orderShipmentEvents).where(and(eq(orderShipmentEvents.tenantId, tenantId), eq(orderShipmentEvents.orderId, owner.orderId)));
  expect(events.filter(({ type }) => type === 'regulations_accepted')).toMatchObject([{ actorUserId: owner.actorUserId, details: { evidence: 'readback', intent: owner.token } }]);
});

it('refuses manual dispatch with the same canceled tracking number even if another carrier is selected', async () => {
  const { db, furgonetka } = repos();
  const tenantId = 'workspace';
  const purchase = acquisition('canceled', 'purchase-canceled');
  const trackingNumber = 'TRACKCANCELED01';
  expect(await furgonetka.acquire(tenantId, purchase)).toMatchObject({ kind: 'acquired' });
  expect(await furgonetka.beginStage(tenantId, purchase, stage)).toBe(true);
  expect(await furgonetka.recordPackage(tenantId, purchase, '454', false)).toBe(true);
  expect(await furgonetka.beginCharge(tenantId, purchase, charge)).toBe(true);
  expect(await furgonetka.confirmBought(tenantId, purchase)).toBe(true);
  expect(await furgonetka.recordTracking(tenantId, purchase, trackingNumber)).toBe(true);
  expect(await furgonetka.recordTrackingStatus(tenantId, purchase, { trackingState: 'canceled', trackingObservedAt: now }, binding.generation)).toBe(true);
  await furgonetka.finish(tenantId, purchase);
  const result = await createOrderFulfilmentRepository(db).ship(tenantId, { orderId: purchase.orderId, eventId: 'canceled-dispatch', email: null,
    shipment: { carrier: 'other', trackingNumber, shippedAt: later, shippedBy: 'staff' } });
  expect(result).toMatchObject({ ok: false, error: { code: 'fulfilment_conflict' } });
  const [order] = await db.select({ fulfilment: orders.fulfilmentStatus }).from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, purchase.orderId)));
  expect(order?.fulfilment).toBe('to_pack');
});
