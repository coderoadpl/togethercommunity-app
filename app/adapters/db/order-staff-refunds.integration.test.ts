import { and, asc, eq, like, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ok,
  orderRefundIssuedEmail,
  orderShipmentAllowed,
  outOfStockRefundJob,
  refundFailure,
  staffRefundAlertEmail,
  stripeRefundFailure,
  type Identity,
  type OrderLine,
  type OrderShipping,
  type ProviderRefund,
} from '#core/domain/index.js';
import {
  createStaffRefund,
  dispatchOrderRefundJobs,
  exportOrders,
  fulfillStripeWebhook,
  getOrder,
  listOrders,
  previewStaffRefund,
  shipRefundedOrderAnyway,
  ORDER_REFUND_CRON_TICK_MAX_JOBS,
  ORDER_REFUND_JOB_WORST_CASE_MS,
  ORDER_REFUND_TICK_BUDGET_MS,
  type Ctx,
  type DispatchOrderRefundJobsOptions,
} from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';
import { createRefundProviderFake, type RefundProviderStep } from '#core/server/testing/refund-provider-fake.js';
import { surfaceOriginsFixture } from '#core/server/testing/surface-origin-fakes.js';
import { withWorkspaceOnlyResolver } from '#core/server/testing/payment-source-fake.js';

import { createRecordedStripeProvider, signStripeFixture } from '../payment/stripe-testing.js';
import { STRIPE_WEBHOOK_API_VERSION } from '../payment/stripe.js';

import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { createLockWaitWatch, SESSION_DEFAULTS } from './lock-wait-test-helpers.js';
import { createOrderStaffRefundRepository } from './order-staff-refunds.js';
import { createOrderVerificationRepository } from './order-verification.js';
import { createPaymentTransactionPort } from './payment-transaction.js';
import { deadlockDetected, uniqueViolation } from './pg-errors.js';
import { createRefundJobQueue } from './refund-job-queue.js';
import { createShipxShipmentRepository } from './shipx.js';
import { createSurfaceAssignmentRepository } from './surface-assignment-repository.js';
import {
  createMemberRepository,
  createOrderRepository,
  createPaymentRefundRepository,
  createProcessedPaymentEventRepository,
  createTenantAccessReader,
  createTenantDomainRepository,
  createTenantRepository,
} from './repositories.js';
import {
  emailEvents,
  emailOutbox,
  members,
  orderChanges,
  orderIssueEvents,
  orderRefundJobs,
  orders,
  orderShipmentEvents,
  orderShipments,
  orderStaffRefunds,
  processedPaymentEvents,
  products,
  productStock,
  stockEvents,
  surfaceAssignments,
  tenantAdmins,
  tenantDomains,
  tenants,
  user,
} from './schema.js';
import { expectedStaffRefundAlertPl } from '#core/domain/transactional-email.expected.pl.js';

import * as schema from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const start = '2026-11-22T10:00:00.000Z';
const minutes = (count: number) => new Date(Date.parse(start) + count * 60_000).toISOString();
let database: Awaited<ReturnType<typeof createTestDatabase>>;
const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);

const shipping: OrderShipping = {
  rateId: 'courier', label: 'Courier', amountCents: 1999, vatRatePercent: 8, carrier: 'other', pickupPoint: null,
  address: { name: 'Jane Buyer', line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' }, phone: null,
};

const staff = (tenantId: string, overrides: Partial<Identity> = {}): Ctx => ({
  identity: {
    userId: `staff-${tenantId}`, email: `owner@${tenantId}.example.com`, name: 'Owner', emailVerified: true, tenantAccess: 'staff',
    tenantId, tenantSlug: tenantId, tenantName: tenantId, staffRole: 'owner', memberId: null, image: null, memberDisplayName: null,
    memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false, ...overrides,
  },
});

const orderLine = (productId: string, productType: OrderLine['productType'], quantity: number): OrderLine => ({
  productId, name: productId, productType, quantity, grossCents: 2100, netCents: 2100, vatRate: 'exempt',
  vatCents: 0, vatExemptionBasis: null, issuedCount: productType === 'physical' ? 0 : null,
});

const insertOrder = (id: string, over: Partial<typeof orders.$inferInsert> = {}) => database.db.insert(orders).values({
  id, tenantId: 'tenant-a', memberId: 'member-a', productId: 'book', kind: 'one_time', status: 'paid', amountCents: 4099,
  currency: 'PLN', provider: 'stripe', providerObjectIds: { checkoutSession: `cs_${id}`, paymentIntent: `pi_${id}` }, createdAt: start, ...over,
});

const stripeDeclined = (message: string) => stripeRefundFailure('Stripe rejected the refund', { statusCode: 400, message });

const handRefund = (amountCents: number): ProviderRefund => ({
  refundId: 're_hand', paymentIntentId: 'pi_order-1', amountCents, status: 'succeeded', failureReason: null, orderId: null, reason: null,
});

const harness = (input: { steps?: RefundProviderStep[]; pageSize?: number } = {}) => {
  let now = start;
  let sequence = 0;
  const logs: string[] = [];
  const paging = input.pageSize === undefined ? {} : {
    paging: { pageSize: input.pageSize, nowMs: () => Date.parse(now), readPage: () => { now = new Date(Date.parse(now) + 300).toISOString(); } },
  };
  const provider = createRefundProviderFake({ chargeAmountCents: 4099, ...(input.steps === undefined ? {} : { steps: input.steps }), ...paging });
  let listsHidden = false;
  let crashAfterCreate = false;
  const payment = {
    ...provider.payment,
    createRefund: async (call: Parameters<NonNullable<typeof provider.payment.createRefund>>[0]) => {
      const created = await provider.payment.createRefund?.(call);
      if (created === undefined || crashAfterCreate) throw new Error('Worker lost after the provider answered');
      return created;
    },
    listRefunds: async (call: Parameters<NonNullable<typeof provider.payment.listRefunds>>[0]) =>
      (listsHidden ? ok([]) : provider.payment.listRefunds?.(call) ?? ok([])),
  };
  const staffRefunds = createOrderStaffRefundRepository(database.db);
  const orderDetails = createOrderRepository(database.db);
  const logger = { warn: (message: string) => { logs.push(message); }, error: (message: string) => { logs.push(message); } };
  const deps = {
    orderDetails,
    staffRefunds,
    payment,
    ids: { nextId: () => { sequence += 1; return `refund-${String(sequence)}`; } },
    clock: { nowIso: () => now },
    logger,
  };
  const dispatchDeps = {
    refundJobs: createRefundJobQueue(database.db),
    orderDetails,
    members: createMemberRepository(database.db),
    payment,
    tenants: {
      findById: async (tenantId: string) => ({ id: tenantId, slug: 'acme', name: 'Acme', status: 'active' as const, plan: 'hosted' as const, contentVersion: 1 }),
      findSettings: async () => null,
    },
    tenantAccess: { listStaffForTenant: async () => [{ userId: 'owner', email: 'owner@acme.example.com', staffRole: 'owner' as const, language: 'en' as const }] },
    clock: { nowIso: () => now },
    logger,
    dispatchEmail: () => undefined,
    surfaceOrigins: surfaceOriginsFixture({ appBaseUrl: 'https://example.com', baseDomain: 'example.com', singleTenantMode: false }),
  };
  const refund = (orderId: string, body: Record<string, unknown>, ctx: Ctx = staff('tenant-a')) => createStaffRefund(ctx, orderId, body, deps);
  const dispatch = async (at: string, overrides: Partial<Parameters<typeof dispatchOrderRefundJobs>[0]> = {}, options: DispatchOrderRefundJobsOptions = {}) => {
    now = at;
    const result = await dispatchOrderRefundJobs({ ...dispatchDeps, ...overrides }, options);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  };
  const providerTotal = () => provider.created
    .filter((created) => created.status !== 'failed' && created.status !== 'canceled')
    .reduce((sum, created) => sum + created.amountCents, 0);
  const hideLists = (hidden: boolean) => { listsHidden = hidden; };
  const crashAfterEachCreate = (crash: boolean) => { crashAfterCreate = crash; };
  return { deps, dispatchDeps, provider, refund, dispatch, providerTotal, logs, hideLists, crashAfterEachCreate };
};

const refundRows = async (orderId: string) => (await createOrderStaffRefundRepository(database.db).listByOrder('tenant-a', orderId)).toReversed();

const buyerEmails = () => database.db.select({ id: emailOutbox.id, to: emailOutbox.to, payload: emailOutbox.payload }).from(emailOutbox)
  .where(like(emailOutbox.id, 'order-refund-issued:%')).orderBy(asc(emailOutbox.id));

const noticeMessage = (amountCents: number) => orderRefundIssuedEmail('pl', {
  tenantName: 'Acme', orderId: 'order-1', amountCents, currency: 'PLN', shopUrl: 'https://acme.example.com/',
});

const noticeSubject = (amountCents: number): string => noticeMessage(amountCents).subject;

const textOf = (payload: unknown): string =>
  (typeof payload === 'object' && payload !== null && 'text' in payload && typeof payload.text === 'string' ? payload.text : '');

const alertPayloads = async () => (await database.db.select({ id: emailOutbox.id, kind: emailOutbox.kind, sourceApp: emailOutbox.sourceApp, payload: emailOutbox.payload })
  .from(emailOutbox).where(like(emailOutbox.id, 'order-refund-alert:%')).orderBy(asc(emailOutbox.id)))
  .map((row) => ({ alert: row.id.split(':')[2], kind: row.kind, sourceApp: row.sourceApp, text: textOf(row.payload) }));

const carrierClaim = {
  id: 'claim-1', orderId: 'order-1', token: 'token-1', environment: 'sandbox' as const, organizationId: 'org-1', leaseExpiredBefore: start, actorUserId: 'staff',
  orderShippable: (locked: { status: string; fulfilmentStatus: 'to_pack' | 'shipped' | null } | null) => locked !== null && orderShipmentAllowed(locked).ok,
};

const fulfilmentOf = async (orderId: string) =>
  (await database.db.select({ fulfilmentStatus: orders.fulfilmentStatus }).from(orders).where(eq(orders.id, orderId)))[0]?.fulfilmentStatus;

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

beforeAll(async () => {
  database = await createTestDatabase('together_staff_refunds_it', baseDatabaseUrl);
  await database.db.insert(tenants).values([
    { id: 'tenant-a', slug: 'tenant-a', name: 'Workspace A', createdAt: start },
    { id: 'tenant-b', slug: 'tenant-b', name: 'Workspace B', createdAt: start },
  ]);
  await database.db.insert(user).values([
    { id: 'buyer', email: 'buyer@example.org', name: 'Buyer' },
    { id: 'owner', email: 'owner@example.test', name: 'Owner' },
  ]);
  await database.db.insert(tenantAdmins).values({ id: 'grant-owner', tenantId: 'tenant-a', userId: 'owner', role: 'owner' });
  await database.db.insert(tenantDomains).values({
    id: 'custom-domain', tenantId: 'tenant-a', domain: 'store.example.test', kind: 'custom', verified: true, createdAt: start,
  });
  await database.db.insert(surfaceAssignments).values({ tenantId: 'tenant-a', role: 'main', domainId: 'custom-domain', updatedAt: start });
  await database.db.insert(members).values([
    { id: 'member-a', tenantId: 'tenant-a', userId: 'buyer', email: 'buyer@example.org', displayName: 'Buyer', language: 'pl', createdAt: start },
    { id: 'member-b', tenantId: 'tenant-b', userId: 'buyer', email: 'buyer@example.org', displayName: 'Buyer', createdAt: start },
  ]);
  await database.db.insert(products).values(['tenant-a', 'tenant-b'].map((tenantId) => ({
    id: 'book', tenantId, type: 'physical' as const, description: '', slug: 'book', title: 'Book', priceCents: 4099, currency: 'PLN', published: true, createdAt: start,
  })));
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(async () => {
  await database.db.delete(emailEvents);
  await database.db.delete(emailOutbox);
  await database.db.delete(orderStaffRefunds);
  await database.db.delete(orderRefundJobs);
  await database.db.delete(stockEvents);
  await database.db.delete(productStock);
  await database.db.delete(orderChanges);
  await database.db.delete(orderIssueEvents);
  await database.db.delete(orderShipmentEvents);
  await database.db.delete(orderShipments);
  await database.db.delete(processedPaymentEvents);
  await database.db.delete(orders);
  await insertOrder('order-1', { shipping, fulfilmentStatus: 'to_pack' });
});

const commitStaffRefund = async (tx: Db, over: Partial<typeof orderStaffRefunds.$inferInsert> = {}) => {
  await tx.select({ id: orders.id }).from(orders).where(eq(orders.id, 'order-1')).for('update');
  await tx.insert(orderStaffRefunds).values({
    id: 'earlier', tenantId: 'tenant-a', orderId: 'order-1', paymentIntentId: 'pi_order-1', amountCents: 1000, currency: 'PLN', kind: 'amount',
    requestKey: 'req-earlier', idempotencyKey: 'staff-refund-earlier', status: 'succeeded', requestedByUserId: 'staff',
    requestedByEmail: 'staff@example.com', createdAt: start, updatedAt: start, ...over,
  });
};

describe.each(SESSION_DEFAULTS)('decisions made after waiting for the order, with %s as the session default', (sessionDefault) => {
  it('refuses a refund of money returned while the request waited', async () => {
    const h = harness();
    const requested = await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault,
      hold: (tx) => commitStaffRefund(tx),
      take: (db) => createStaffRefund(staff('tenant-a'), 'order-1', { requestKey: 'req-later', amountCents: 4099, expectedRemainderCents: 4099 },
        { ...h.deps, staffRefunds: createOrderStaffRefundRepository(db) }),
    });
    expect(requested).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect((await refundRows('order-1')).map(({ id }) => id)).toEqual(['earlier']);
  });

  it('keeps the packing choice of a staff refund committed while an external refund waited', async () => {
    const applied = await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault,
      hold: (tx) => commitStaffRefund(tx, { packingChoiceOffered: true }),
      take: (db) => createOrderStaffRefundRepository(db).applyExternalRefundFulfilment('tenant-a', {
        orderId: 'order-1', providerEventId: 'evt-refund', now: start, refundSucceeded: true,
      }),
    });
    expect(applied).toBe('staff_refund_exists');
    expect(await fulfilmentOf('order-1')).toBe('to_pack');
  });

  it('settles a payment on the order state left by the settlement it waited for', async () => {
    const settled = await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault,
      hold: (tx) => createPaymentTransactionPort(tx).run(async () => {
        await tx.update(orders).set({ status: 'refunded' }).where(eq(orders.id, 'order-1'));
        return ok(null);
      }, 'tenant-a'),
      take: (db) => createPaymentTransactionPort(db).run(async (repos) => ok(await repos.paymentRefunds.findOrderByProviderObjectIds('tenant-a', { paymentIntent: 'pi_order-1' })), 'tenant-a'),
    });
    expect(settled).toMatchObject({ ok: true, value: { status: 'refunded' } });
  });
});

describe('external refund fulfilment against a real database', () => {
  const refund = { orderId: 'order-1', providerEventId: 'evt-refund', now: start, refundSucceeded: true };
  const apply = (input = refund) => createOrderStaffRefundRepository(database.db).applyExternalRefundFulfilment('tenant-a', input);
  const webhookDeps = (db: Db, at: string) => ({
    ...createLegacyCheckoutHarness().webhookDeps,
    clock: { nowIso: () => at },
    tenants: createTenantRepository(db),
    tenantAccess: createTenantAccessReader(db),
    tenantDomains: createTenantDomainRepository(db),
    surfaceOrigins: {
      ...createLegacyCheckoutHarness().webhookDeps.surfaceOrigins,
      tenantDomains: createTenantDomainRepository(db), surfaceAssignments: createSurfaceAssignmentRepository(db),
    },
    paymentRefunds: createPaymentRefundRepository(db),
    paymentTransaction: createPaymentTransactionPort(db),
    processedPaymentEvents: createProcessedPaymentEventRepository(db),
  });
  const deliver = (
    eventId = refund.providerEventId, at = start, mode: 'live' | 'test' = 'live', refundSucceeded = true,
    { db = database.db, orderId = refund.orderId }: { db?: Db; orderId?: string } = {},
  ) => fulfillStripeWebhook(legacyTenant, {
    id: eventId, mode, livemode: mode === 'live', type: 'charge.refunded', objectId: `ch_${orderId}`, checkoutSession: null,
    adjustment: { chargeId: `ch_${orderId}`, paymentIntentId: `pi_${orderId}`, invoiceId: null, refund: {
      full: true, amountCents: 4099, amountRefundedCents: 4099, ...(refundSucceeded ? { allRefundsSucceeded: true } : {}),
    } },
  }, webhookDeps(db, at));
  const deliverSignedRefund = async (respond: (request: Request) => Promise<Response>) => {
    const provider = createRecordedStripeProvider(withWorkspaceOnlyResolver({
      resolver: { resolve: async () => ok('rk_live_test_fixture') },
    }), respond);
    const webhookSecret = 'whsec_external_refund_fixture';
    const payloadRaw = JSON.stringify({
      id: refund.providerEventId, type: 'charge.refunded', livemode: true, api_version: STRIPE_WEBHOOK_API_VERSION,
      data: { object: { id: 'ch_order-1', object: 'charge', payment_intent: 'pi_order-1', refunded: true, amount: 4099, amount_refunded: 4099 } },
    });
    const verified = unwrap(await provider.verifyWebhookEvent({
      tenantId: legacyTenant.id, mode: 'live', payloadRaw, webhookSecret, signatureHeader: signStripeFixture(payloadRaw, webhookSecret),
    }));
    return fulfillStripeWebhook(legacyTenant, { ...verified, mode: 'live' }, webhookDeps(database.db, start));
  };
  const refundPage = (status: string) => Response.json({ has_more: false, data: [{ id: 're_external', status, amount: 4099 }] });
  const stockOnHand = async (productId = 'book') => (await database.db.select({ onHand: productStock.onHand }).from(productStock)
    .where(and(eq(productStock.tenantId, 'tenant-a'), eq(productStock.productId, productId))))[0]?.onHand;
  const stockReturns = () => database.db.select({ quantity: stockEvents.quantity, reference: stockEvents.reference, actorUserId: stockEvents.actorUserId })
    .from(stockEvents).where(and(eq(stockEvents.tenantId, 'tenant-a'), eq(stockEvents.type, 'returned')));

  beforeEach(async () => {
    await database.db.insert(productStock).values({ tenantId: 'tenant-a', productId: 'book', onHand: 3, reserved: 1, updatedAt: start });
    await database.db.insert(stockEvents).values({
      tenantId: 'tenant-a', productId: 'book', type: 'committed', quantity: -2, reference: { orderId: refund.orderId, checkoutSnapshotId: 'snapshot-1' }, occurredAt: start,
    });
  });

  it('serializes competing deliveries and records one return that ship anyway can reverse', async () => {
    const [first, second] = await Promise.all([apply(), apply({ ...refund, providerEventId: 'evt-refund-2' })]);
    expect([first, second].toSorted()).toEqual(['already_applied', 'applied']);
    const providerEventId = first === 'applied' ? refund.providerEventId : 'evt-refund-2';
    expect(await fulfilmentOf(refund.orderId)).toBeNull();
    expect(await stockOnHand()).toBe(5);
    expect(await stockReturns()).toEqual([{ quantity: 2, reference: { orderId: refund.orderId, reason: 'staff_refund', providerEventId }, actorUserId: null }]);

    const h = harness();
    expect(unwrap(await shipRefundedOrderAnyway(staff('tenant-a'), refund.orderId, h.deps)).fulfilmentStatus).toBe('to_pack');
    expect(await stockOnHand()).toBe(3);
  });

  it.each(['live', 'test'] as const)('preserves Ship anyway after a second refund event in %s mode', async (mode) => {
    await database.db.update(orders).set({ mode }).where(eq(orders.id, refund.orderId));
    expect(await deliver(refund.providerEventId, start, mode)).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBeNull();
    const h = harness();
    expect(unwrap(await shipRefundedOrderAnyway(staff('tenant-a'), refund.orderId, h.deps)).fulfilmentStatus).toBe('to_pack');

    expect(await deliver('evt-refund-2', minutes(1), mode)).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBe('to_pack');
    expect(await stockOnHand()).toBe(3);
    expect(await stockReturns()).toHaveLength(mode === 'live' ? 1 : 0);
  });

  it('retries the same webhook after a token-only carrier claim is released', async () => {
    const shipments = createShipxShipmentRepository(database.db);
    expect(await shipments.acquire('tenant-a', { ...carrierClaim, now: start })).toMatchObject({
      kind: 'acquired', shipment: { operationToken: carrierClaim.token, shipxShipmentId: null, createAttemptedAt: null },
    });
    const first = await deliver();
    expect(await fulfilmentOf(refund.orderId)).toBe('to_pack');
    expect(await stockOnHand()).toBe(3);
    expect(first).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await database.db.select().from(processedPaymentEvents)).toEqual([]);
    expect(await createOrderRepository(database.db).findById('tenant-a', refund.orderId)).toMatchObject({ status: 'paid' });

    expect(await shipments.release('tenant-a', refund.orderId, carrierClaim.token, { actorUserId: null, at: start })).toEqual({ kind: 'released' });
    expect(await deliver()).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBeNull();
    expect(await stockOnHand()).toBe(5);
    expect(await deliver()).toEqual(ok({ processed: false }));
  });

  it('holds stock for staff review and preserves staff recovery across later events', async () => {
    expect(await deliver(refund.providerEventId, start, 'live', false)).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBeNull();
    expect(await stockOnHand()).toBe(3);
    expect(await deliver(refund.providerEventId, start, 'live', false)).toEqual(ok({ processed: false }));
    expect(await database.db.select({ to: emailOutbox.to, payload: emailOutbox.payload }).from(emailOutbox)).toEqual([{ to: 'owner@example.test', payload: expect.objectContaining({
      kind: 'm2m-transactional', text: expect.stringContaining('No stock was returned'),
    }) }]);

    const h = harness();
    expect(unwrap(await shipRefundedOrderAnyway(staff('tenant-a'), refund.orderId, h.deps)).fulfilmentStatus).toBe('to_pack');
    expect(await deliver('evt-later-succeeded', minutes(1))).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBe('to_pack');
    expect(await stockOnHand()).toBe(3);
    expect(await stockReturns()).toEqual([]);
    expect(await database.db.select().from(emailOutbox)).toHaveLength(1);
  });

  it('commits the packing hold and review email with only one database connection', async () => {
    const pool = new pg.Pool({ connectionString: database.url, max: 1, connectionTimeoutMillis: 1000 });
    const db = drizzle(pool, { schema });
    try {
      expect(await deliver(refund.providerEventId, start, 'live', false, { db })).toEqual(ok({ processed: true }));
      expect(await fulfilmentOf(refund.orderId)).toBeNull();
      expect(await stockReturns()).toEqual([]);
      expect(await database.db.select({ to: emailOutbox.to, payload: emailOutbox.payload }).from(emailOutbox)).toEqual([
        { to: 'owner@example.test', payload: expect.objectContaining({
          text: expect.stringContaining('https://store.example.test/panel/sales/order-1'),
        }) },
      ]);
    } finally {
      await pool.end();
    }
  });

  it('discards an expired carrier claim that did not reach the carrier', async () => {
    const shipments = createShipxShipmentRepository(database.db);
    expect(await shipments.acquire('tenant-a', { ...carrierClaim, now: start })).toMatchObject({ kind: 'acquired' });
    expect(await deliver(refund.providerEventId, minutes(2))).toEqual(ok({ processed: true }));
    expect(await shipments.findByOrder('tenant-a', refund.orderId)).toBeNull();
    expect(await fulfilmentOf(refund.orderId)).toBeNull();
    expect(await stockOnHand()).toBe(5);
  });

  const furgonetkaPlaceholder = {
    id: 'furgonetka-claim', tenantId: 'tenant-a', orderId: refund.orderId, provider: 'furgonetka',
    environment: 'sandbox', organizationId: '42', status: 'creating', createdAt: minutes(-2), updatedAt: minutes(-2),
  } as const satisfies typeof orderShipments.$inferInsert;

  it.each([
    ['released', null, null],
    ['expired', 'operation-1', minutes(-2)],
    ['at expiration', 'operation-1', '2026-11-22T09:58:30.000Z'],
  ] as const)('discards a %s unattempted Furgonetka claim and retains history in both workspaces', async (_label, operationToken, operationStartedAt) => {
    await insertOrder('order-b', { tenantId: 'tenant-b', memberId: 'member-b', shipping, fulfilmentStatus: 'to_pack' });
    const otherClaim = { ...furgonetkaPlaceholder, id: 'other-claim', orderId: 'order-b', tenantId: 'tenant-b' };
    await database.db.insert(orderShipments).values([{ ...furgonetkaPlaceholder, operationToken, operationStartedAt }, otherClaim]);
    await database.db.insert(orderShipmentEvents).values([
      { tenantId: 'tenant-a', orderId: refund.orderId, provider: 'furgonetka', type: 'attempt_claimed', createdAt: minutes(-2) },
      { tenantId: 'tenant-b', orderId: otherClaim.orderId, provider: 'furgonetka', type: 'attempt_claimed', createdAt: minutes(-2) },
    ]);

    expect(await apply()).toBe('applied');
    expect(await apply()).toBe('already_applied');
    expect(await fulfilmentOf(refund.orderId)).toBeNull();
    expect(await stockOnHand()).toBe(5);
    expect(await database.db.select().from(orderShipments)).toMatchObject([{
      tenantId: otherClaim.tenantId, orderId: otherClaim.orderId, id: otherClaim.id, provider: otherClaim.provider,
    }]);
    expect(await database.db.select().from(orderShipmentEvents).orderBy(orderShipmentEvents.sequence)).toMatchObject([
      { tenantId: 'tenant-a', orderId: refund.orderId, provider: 'furgonetka', type: 'attempt_claimed' },
      { tenantId: 'tenant-b', orderId: otherClaim.orderId, provider: 'furgonetka', type: 'attempt_claimed' },
      { tenantId: 'tenant-a', orderId: refund.orderId, provider: 'furgonetka', type: 'attempt_discarded', actorUserId: null,
        details: { reason: 'external_full_refund', providerEventId: refund.providerEventId } },
    ]);
  });

  it.each([
    ['active lease', { operationToken: 'operation-1', operationStartedAt: '2026-11-22T09:58:30.001Z' }, 'shipment_in_progress'],
    ['partial lease record', { operationToken: 'operation-1' }, 'shipment_exists'],
    ['stage dispatch marker', { createAttemptedAt: minutes(-2) }, 'shipment_exists'],
    ['stage intent', { furgonetkaStage: { reference: 'demo_01234567890123456', serviceId: 101, fingerprint: 'a'.repeat(64), format: 'digital' } }, 'shipment_exists'],
    ['charge intent', { furgonetkaCharge: { uuid: '9cb78eaf-50c4-42f9-a1b3-8cb70a6f27f1', grossCents: 1199 } }, 'shipment_exists'],
    ['consent intent', { furgonetkaConsent: { actorUserId: 'owner', token: 'terms', generation: 'grant', requestedAt: start, terms: [{ service: 'dpd', version: 1 }] } }, 'shipment_exists'],
    ['known package', { providerShipmentId: '99' }, 'shipment_exists'],
    ['ambiguous state', { status: 'unconfirmed' }, 'shipment_exists'],
    ['bought label', { status: 'bought', boughtAt: minutes(-2) }, 'label_bought'],
    ['label evidence', { labelFetchedAt: minutes(-2) }, 'shipment_exists'],
  ] as const satisfies ReadonlyArray<readonly [string, Partial<typeof orderShipments.$inferInsert>, string]>)('keeps a Furgonetka claim with %s', async (_label, shipment, outcome) => {
    const seeded = await database.db.insert(orderShipments).values({ ...furgonetkaPlaceholder, ...shipment }).returning();

    expect(await apply()).toBe(outcome);
    expect(await fulfilmentOf(refund.orderId)).toBe('to_pack');
    expect(await stockOnHand()).toBe(3);
    expect(await database.db.select().from(orderShipments)).toEqual(seeded);
    expect(await database.db.select().from(orderShipmentEvents)).toEqual([]);
  });

  it.each([
    [{ status: 'confirmed', trackingNumber: 'tracking-1' }, 'label_bought'],
    [{ status: 'confirmed', boughtAt: start }, 'label_bought'],
    [{ status: 'offer_selected', operationToken: 'operation-1' }, 'shipment_exists'],
    [{ status: 'unconfirmed', providerShipmentId: null, createAttemptedAt: minutes(-2), operationToken: 'operation-1', operationStartedAt: minutes(-2) }, 'shipment_exists'],
    [{ status: 'canceled', trackingNumber: 'tracking-1', boughtAt: start }, 'applied'],
  ] as const)('handles a carrier row %j as %s', async (shipment, outcome) => {
    await database.db.insert(orderShipments).values({
      id: 'shipment-1', tenantId: 'tenant-a', orderId: refund.orderId, provider: 'inpost_shipx', environment: 'sandbox', organizationId: 'org-1',
      providerShipmentId: 'shipment-provider-id', createdAt: start, updatedAt: start, ...shipment,
    });
    expect(await apply()).toBe(outcome);
    expect(await fulfilmentOf(refund.orderId)).toBe(outcome === 'applied' ? null : 'to_pack');
    expect(await stockOnHand()).toBe(outcome === 'applied' ? 5 : 3);
  });

  it.each([
    [true, true], [true, false], [false, true], [false, false],
  ])('queues one packing warning with bought label %s and confirmed refund success %s', async (boughtLabel, refundSucceeded) => {
    await database.db.update(orders).set({ lines: [{ ...orderLine('book', 'physical', 3), issuedCount: 1 }] })
      .where(and(eq(orders.tenantId, 'tenant-a'), eq(orders.id, refund.orderId)));
    await database.db.insert(orderShipments).values({
      id: 'shipment-1', tenantId: 'tenant-a', orderId: refund.orderId, provider: 'inpost_shipx', environment: 'sandbox', organizationId: 'org-1',
      providerShipmentId: 'shipment-provider-id', status: boughtLabel ? 'confirmed' : 'offer_selected', boughtAt: boughtLabel ? start : null,
      createdAt: start, updatedAt: start,
    });

    expect(await deliver(refund.providerEventId, start, 'live', refundSucceeded)).toEqual(ok({ processed: true }));
    expect(await database.db.select({ to: emailOutbox.to, payload: emailOutbox.payload }).from(emailOutbox)).toEqual([
      { to: 'owner@example.test', payload: expect.objectContaining({
        kind: 'm2m-transactional', text: expect.stringContaining('a shipment exists or its label was already bought. Do not pack the order before reviewing it.'),
      }) },
    ]);
    expect(await deliver(refund.providerEventId, start, 'live', refundSucceeded)).toEqual(ok({ processed: false }));
    await database.db.update(orderShipments).set({ status: 'confirmed', boughtAt: start }).where(eq(orderShipments.id, 'shipment-1'));
    expect(await deliver('evt-later-succeeded', minutes(1))).toEqual(ok({ processed: true }));
    expect(await database.db.select().from(emailOutbox)).toHaveLength(1);
    expect(await fulfilmentOf(refund.orderId)).toBe('to_pack');
    expect(await stockOnHand()).toBe(3);
    expect(await stockReturns()).toEqual([]);
  });

  it('dedupes a packing warning by normalized recipient rather than list position', async () => {
    await database.db.insert(orderShipments).values({
      id: 'shipment-1', tenantId: 'tenant-a', orderId: refund.orderId, provider: 'inpost_shipx', environment: 'sandbox', organizationId: 'org-1',
      providerShipmentId: 'shipment-provider-id', status: 'confirmed', boughtAt: start, createdAt: start, updatedAt: start,
    });
    const supportEmail = (email: string | null) => database.db.update(tenants).set({ supportEmail: email }).where(eq(tenants.id, 'tenant-a'));
    try {
      expect(await deliver()).toEqual(ok({ processed: true }));
      await supportEmail('OWNER@example.test');
      expect(await deliver('evt-same-recipient', minutes(1))).toEqual(ok({ processed: true }));
      await supportEmail('packing@example.test');
      expect(await deliver('evt-new-recipient', minutes(2))).toEqual(ok({ processed: true }));
      expect(await deliver('evt-new-recipient', minutes(2))).toEqual(ok({ processed: false }));
      expect(await database.db.select({ to: emailOutbox.to }).from(emailOutbox).orderBy(asc(emailOutbox.to))).toEqual([
        { to: 'owner@example.test' }, { to: 'packing@example.test' },
      ]);
    } finally {
      await supportEmail(null);
    }
  });

  it('returns only unissued units after confirming a signed Clover refund with the Stripe API', async () => {
    await database.db.update(orders).set({ lines: [{
      productId: 'book', name: 'Book', productType: 'physical', quantity: 2, grossCents: 2100,
      netCents: 2100, vatRate: 'exempt', vatCents: 0, vatExemptionBasis: null, issuedCount: 0,
    }] }).where(and(eq(orders.tenantId, 'tenant-a'), eq(orders.id, refund.orderId)));
    unwrap(await createOrderVerificationRepository(database.db).issueLine('tenant-a', {
      orderId: refund.orderId, productId: 'book', count: 1, staffUserId: 'staff-tenant-a', occurredAt: start,
    }));
    expect(await fulfilmentOf(refund.orderId)).toBe('to_pack');

    const list = vi.fn<(request: Request) => Promise<Response>>(async () => refundPage('succeeded'));
    expect(await deliverSignedRefund(list)).toEqual(ok({ processed: true }));
    expect(list.mock.calls.map(([request]) => new URL(request.url).searchParams.get('charge'))).toEqual(['ch_order-1']);
    expect(await fulfilmentOf(refund.orderId)).toBeNull();
    expect(await stockOnHand()).toBe(4);
    expect(await stockReturns()).toMatchObject([{ quantity: 1 }]);
  });

  it.each(['pending', 'failed', 'connection error'] as const)('holds stock and alerts staff for a Stripe refund list with %s', async (status) => {
    const list = vi.fn(async () => {
      if (status === 'connection error') throw new Error('Stripe connection failed');
      return refundPage(status);
    });
    expect(await deliverSignedRefund(list)).toEqual(ok({ processed: true }));
    expect(list).toHaveBeenCalledOnce();
    expect(await fulfilmentOf(refund.orderId)).toBeNull();
    expect(await stockOnHand()).toBe(3);
    expect(await stockReturns()).toEqual([]);
    expect(await database.db.select({ to: emailOutbox.to, payload: emailOutbox.payload }).from(emailOutbox)).toEqual([
      { to: 'owner@example.test', payload: expect.objectContaining({ text: expect.stringContaining('No stock was returned') }) },
    ]);
  });

  it('restocks a tracked digital line and the unissued part of a tracked physical line in the same order', async () => {
    await database.db.insert(products).values({
      id: 'download', tenantId: 'tenant-a', type: 'digital_download', description: '', slug: 'download', title: 'Download',
      priceCents: 500, currency: 'PLN', published: true, createdAt: start,
    });
    await database.db.insert(productStock).values({ tenantId: 'tenant-a', productId: 'download', onHand: 2, reserved: 0, updatedAt: start });
    await database.db.insert(stockEvents).values({
      tenantId: 'tenant-a', productId: 'download', type: 'committed', quantity: -1, reference: { orderId: refund.orderId }, occurredAt: start,
    });
    await database.db.update(orders).set({ lines: [orderLine('book', 'physical', 2), orderLine('download', 'digital_download', 1)] })
      .where(and(eq(orders.tenantId, 'tenant-a'), eq(orders.id, refund.orderId)));
    unwrap(await createOrderVerificationRepository(database.db).issueLine('tenant-a', {
      orderId: refund.orderId, productId: 'book', count: 1, staffUserId: 'staff-tenant-a', occurredAt: start,
    }));

    expect(await deliver()).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBeNull();
    expect(await stockOnHand()).toBe(4);
    expect(await stockOnHand('download')).toBe(3);
  });

  it('restocks a tracked book when an untracked physical line was handed over', async () => {
    await database.db.insert(products).values({
      id: 'poster', tenantId: 'tenant-a', type: 'physical', description: '', slug: 'poster', title: 'Poster',
      priceCents: 500, currency: 'PLN', published: true, createdAt: start,
    });
    await database.db.update(orders).set({ lines: [orderLine('book', 'physical', 2), orderLine('poster', 'physical', 1)] })
      .where(and(eq(orders.tenantId, 'tenant-a'), eq(orders.id, refund.orderId)));
    unwrap(await createOrderVerificationRepository(database.db).issueLine('tenant-a', {
      orderId: refund.orderId, productId: 'poster', count: 1, staffUserId: 'staff-tenant-a', occurredAt: start,
    }));

    expect(await deliver()).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBeNull();
    expect(await stockOnHand()).toBe(5);
    expect(await stockOnHand('poster')).toBeUndefined();
    expect(await stockReturns()).toMatchObject([{ quantity: 2 }]);
  });

  it('pauses packing without mapping issued stock when refund success is unconfirmed', async () => {
    await database.db.update(orders).set({ lines: [{ ...orderLine('book', 'physical', 3), issuedCount: 1 }] })
      .where(and(eq(orders.tenantId, 'tenant-a'), eq(orders.id, refund.orderId)));

    expect(await deliver(refund.providerEventId, start, 'live', false)).toEqual(ok({ processed: true }));
    expect(await database.db.select({ fulfilmentStatus: orders.fulfilmentStatus, eventId: orders.externalRefundFulfilmentEventId })
      .from(orders).where(and(eq(orders.tenantId, 'tenant-a'), eq(orders.id, refund.orderId))))
      .toEqual([{ fulfilmentStatus: null, eventId: refund.providerEventId }]);
    expect(await stockOnHand()).toBe(3);
    expect(await stockReturns()).toEqual([]);
    expect(await database.db.select({ payload: emailOutbox.payload }).from(emailOutbox)).toEqual([{ payload: expect.objectContaining({
      kind: 'm2m-transactional', text: expect.stringContaining('No stock was returned'),
    }) }]);
  });

  it.each([true, false])('retries an unmapped issued-stock refund during a carrier claim with success %s', async (refundSucceeded) => {
    await database.db.update(orders).set({ lines: [{ ...orderLine('book', 'physical', 3), issuedCount: 1 }] })
      .where(and(eq(orders.tenantId, 'tenant-a'), eq(orders.id, refund.orderId)));
    const shipments = createShipxShipmentRepository(database.db);
    expect(await shipments.acquire('tenant-a', { ...carrierClaim, now: start })).toMatchObject({ kind: 'acquired' });

    expect(await deliver(refund.providerEventId, start, 'live', refundSucceeded))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await database.db.select({ status: orders.status, fulfilmentStatus: orders.fulfilmentStatus, eventId: orders.externalRefundFulfilmentEventId })
      .from(orders).where(and(eq(orders.tenantId, 'tenant-a'), eq(orders.id, refund.orderId))))
      .toEqual([{ status: 'paid', fulfilmentStatus: 'to_pack', eventId: null }]);
    expect(await shipments.findByOrder('tenant-a', refund.orderId)).toMatchObject({ operationToken: carrierClaim.token });
    expect(await stockOnHand()).toBe(3);
    expect(await stockReturns()).toEqual([]);
    expect(await database.db.select().from(processedPaymentEvents)).toEqual([]);
    expect(await database.db.select().from(emailOutbox)).toEqual([]);

    expect(await shipments.release('tenant-a', refund.orderId, carrierClaim.token, { actorUserId: null, at: start }))
      .toEqual({ kind: 'released' });
    expect(await deliver(refund.providerEventId, start, 'live', refundSucceeded)).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBe(refundSucceeded ? 'to_pack' : null);
    expect(await stockOnHand()).toBe(3);
    expect(await stockReturns()).toEqual([]);
    expect(await deliver(refund.providerEventId, start, 'live', refundSucceeded)).toEqual(ok({ processed: false }));
  });

  it('marks the manual stock decision without changing packing or stock if issued units cannot be mapped', async () => {
    await database.db.update(orders).set({ lines: [{
      productId: 'book', name: 'Book', productType: 'physical', quantity: 3, grossCents: 2100,
      netCents: 2100, vatRate: 'exempt', vatCents: 0, vatExemptionBasis: null, issuedCount: 1,
    }] }).where(and(eq(orders.tenantId, 'tenant-a'), eq(orders.id, refund.orderId)));

    expect(await deliver()).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBe('to_pack');
    expect(await stockOnHand()).toBe(3);
    expect(await stockReturns()).toEqual([]);
    expect(await database.db.select({ eventId: orders.externalRefundFulfilmentEventId }).from(orders)
      .where(and(eq(orders.tenantId, 'tenant-a'), eq(orders.id, refund.orderId))))
      .toEqual([{ eventId: refund.providerEventId }]);
    expect(await database.db.select({ payload: emailOutbox.payload }).from(emailOutbox)).toEqual([{ payload: expect.objectContaining({
      kind: 'm2m-transactional', text: expect.stringContaining('remains on the packing list'),
    }) }]);
    expect(await deliver('evt-later-succeeded', minutes(1))).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBe('to_pack');
    expect(await stockOnHand()).toBe(3);
    expect(await stockReturns()).toEqual([]);
    expect(await database.db.select().from(emailOutbox)).toHaveLength(1);
  });

  it('does not treat a succeeded partial staff refund as a packing choice', async () => {
    const h = harness();
    unwrap(await h.refund(refund.orderId, { requestKey: 'refund-request', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    expect(await refundRows(refund.orderId)).toMatchObject([{ kind: 'amount', status: 'succeeded' }]);
    h.provider.refundByHand(handRefund(3099));

    expect(await deliver(refund.providerEventId, minutes(2))).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBeNull();
    expect(await stockOnHand()).toBe(5);
  });

  it('preserves the keep-packing choice of a failed typed refund for the remainder', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'failed' }] });
    h.provider.refundByHand(handRefund(1000));
    unwrap(await h.refund(refund.orderId, {
      requestKey: 'refund-request', amountCents: 3099, expectedRemainderCents: 3099, restock: false, removeFromPackingList: false,
    }));
    await h.dispatch(minutes(1));
    expect(await refundRows(refund.orderId)).toMatchObject([{ kind: 'amount', status: 'failed', restocked: false, removedFromPackingList: false }]);
    h.provider.refundByHand({ ...handRefund(3099), refundId: 're_hand_remaining' });

    expect(await deliver(refund.providerEventId, minutes(2))).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBe('to_pack');
    expect(await stockOnHand()).toBe(3);
  });

  it('updates fulfilment after a failed partial staff refund without a stock or packing change', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'failed' }] });
    unwrap(await h.refund(refund.orderId, { requestKey: 'refund-request', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    expect(await refundRows(refund.orderId)).toMatchObject([{ kind: 'amount', status: 'failed', restocked: false, removedFromPackingList: false }]);
    h.provider.refundByHand(handRefund(4099));

    expect(await deliver(refund.providerEventId, minutes(2))).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBeNull();
    expect(await stockOnHand()).toBe(5);
  });

  it('removes the order after a failed legacy partial staff refund without a stock or packing change', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'failed' }] });
    unwrap(await h.refund(refund.orderId, { requestKey: 'refund-request', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    await database.db.update(orderStaffRefunds).set({ packingChoiceOffered: null })
      .where(and(eq(orderStaffRefunds.tenantId, 'tenant-a'), eq(orderStaffRefunds.orderId, refund.orderId)));

    expect(await deliver(refund.providerEventId, minutes(2))).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(refund.orderId)).toBeNull();
    expect(await stockOnHand()).toBe(5);
  });

  it('still preserves the packing decision on a failed legacy full staff refund', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'failed' }] });
    unwrap(await h.refund(refund.orderId, { requestKey: 'refund-request', expectedAmountCents: 4099, restock: false, removeFromPackingList: false }));
    await h.dispatch(minutes(1));
    await database.db.update(orderStaffRefunds).set({ packingChoiceOffered: null })
      .where(and(eq(orderStaffRefunds.tenantId, 'tenant-a'), eq(orderStaffRefunds.orderId, refund.orderId)));

    expect(await apply()).toBe('staff_refund_exists');
    expect(await fulfilmentOf(refund.orderId)).toBe('to_pack');
    expect(await stockReturns()).toEqual([]);
  });

  it.each(['pending', 'failed'] as const)('keeps the packing choice on a %s full staff refund', async (status) => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'failed' }] });
    unwrap(await h.refund(refund.orderId, { requestKey: 'refund-request', expectedAmountCents: 4099, restock: false, removeFromPackingList: false }));
    if (status === 'failed') await h.dispatch(minutes(1));
    expect(await refundRows(refund.orderId)).toMatchObject([{ status }]);
    expect(await apply()).toBe('staff_refund_exists');
    expect(await fulfilmentOf(refund.orderId)).toBe('to_pack');
    expect(await stockOnHand()).toBe(3);
    expect(await stockReturns()).toEqual([]);
  });

  it('removes a test order after partial handover without a live stock commitment or review email', async () => {
    const orderId = 'test-order';
    await insertOrder(orderId, { mode: 'test', shipping, fulfilmentStatus: 'to_pack', lines: [orderLine('book', 'physical', 2)] });
    const issued = unwrap(await createOrderVerificationRepository(database.db).issueLine('tenant-a', {
      orderId, productId: 'book', count: 1, staffUserId: 'staff-tenant-a', occurredAt: start,
    }));
    expect(issued.lines?.[0]?.issuedCount).toBe(1);

    expect(await deliver(refund.providerEventId, start, 'test', true, { orderId })).toEqual(ok({ processed: true }));
    expect(await fulfilmentOf(orderId)).toBeNull();
    expect(await stockOnHand()).toBe(3);
    expect(await stockReturns()).toEqual([]);
    expect(await database.db.select().from(emailOutbox)).toEqual([]);
  });

  it('changes no order, carrier claim or stock of another workspace', async () => {
    await insertOrder('order-b', { tenantId: 'tenant-b', memberId: 'member-b', shipping, fulfilmentStatus: 'to_pack' });
    await database.db.insert(productStock).values({ tenantId: 'tenant-b', productId: 'book', onHand: 3, reserved: 1, updatedAt: start });
    await database.db.insert(stockEvents).values({
      tenantId: 'tenant-b', productId: 'book', type: 'committed', quantity: -2, reference: { orderId: 'order-b', checkoutSnapshotId: 'snapshot-b' }, occurredAt: start,
    });
    await database.db.insert(orderShipments).values(['tenant-a', 'tenant-b'].map((tenantId) => ({
      id: `shipment-${tenantId}`, tenantId, orderId: tenantId === 'tenant-a' ? refund.orderId : 'order-b', provider: 'inpost_shipx' as const,
      environment: 'sandbox' as const, organizationId: 'org-1', status: 'unconfirmed' as const, providerShipmentId: null, createAttemptedAt: null,
      operationToken: `operation-${tenantId}`, operationStartedAt: minutes(-10), createdAt: start, updatedAt: start,
    })));
    const repository = createOrderStaffRefundRepository(database.db);

    expect(await repository.applyExternalRefundFulfilment('tenant-b', refund)).toBe('order_missing');
    expect(await repository.applyExternalRefundFulfilment('tenant-a', { ...refund, orderId: 'order-b' })).toBe('order_missing');

    for (const [tenantId, orderId] of [['tenant-a', refund.orderId], ['tenant-b', 'order-b']] as const) {
      expect(await database.db.select({ fulfilmentStatus: orders.fulfilmentStatus, eventId: orders.externalRefundFulfilmentEventId })
        .from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))).toEqual([{ fulfilmentStatus: 'to_pack', eventId: null }]);
      expect(await database.db.select({ onHand: productStock.onHand }).from(productStock)
        .where(and(eq(productStock.tenantId, tenantId), eq(productStock.productId, 'book')))).toEqual([{ onHand: 3 }]);
      expect(await database.db.select({ id: stockEvents.id }).from(stockEvents)
        .where(and(eq(stockEvents.tenantId, tenantId), eq(stockEvents.type, 'returned')))).toEqual([]);
      expect(await createShipxShipmentRepository(database.db).findByOrder(tenantId, orderId)).toMatchObject({ operationToken: `operation-${tenantId}` });
    }
  });
});

describe('staff refunds against a real database', () => {
  it('answers a double submit with the same request key with one refund', async () => {
    const h = harness();
    const [first, second] = await Promise.all([h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 }), h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 })]);

    expect([unwrap(first).created, unwrap(second).created].toSorted()).toStrictEqual([false, true]);
    expect(unwrap(first).refund.id).toBe(unwrap(second).refund.id);
    expect(await refundRows('order-1')).toHaveLength(1);
    expect(h.logs.filter((line) => line.startsWith('[order-refund] staff refund requested'))).toStrictEqual([
      `[order-refund] staff refund requested tenant=tenant-a order=order-1 refund=${unwrap(first).refund.id} actor=staff-tenant-a amount=4099 currency=PLN kind=remainder`,
    ]);
  });

  it('replays a stored full refund by its request key without the remainder it was confirmed for', async () => {
    const h = harness();
    const first = unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 }));
    await h.dispatch(minutes(1));

    expect(unwrap(await h.refund('order-1', { requestKey: 'req-1' }))).toMatchObject({ created: false, refund: { id: first.refund.id } });
    expect(await h.refund('order-1', { requestKey: 'req-2' })).toMatchObject({ ok: false });
    expect(h.provider.calls).toHaveLength(1);
  });

  it('lets one of two refunds requested at once with different keys win and refuses the other', async () => {
    const h = harness();
    const results = await Promise.all([h.refund('order-1', { requestKey: 'req-a', expectedAmountCents: 4099 }), h.refund('order-1', { requestKey: 'req-b', amountCents: 1000, expectedRemainderCents: 4099 })]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.flatMap((result) => (result.ok ? [] : [result.error.code]))).toStrictEqual(['conflict']);
    expect(await refundRows('order-1')).toHaveLength(1);
  });

  it('names the waiting refund, not the request key, when another refund reopens while the request is being saved', async () => {
    const h = harness();
    const holder = new pg.Client({ connectionString: database.url });
    const observer = new pg.Client({ connectionString: database.url });
    await holder.connect();
    await observer.connect();
    try {
      await holder.query(
        `INSERT INTO order_staff_refunds (id, tenant_id, order_id, payment_intent_id, amount_cents, currency, kind, request_key, idempotency_key, status,
          requested_by_user_id, requested_by_email, created_at, updated_at)
         VALUES ('reopened', 'tenant-a', 'order-1', 'pi_order-1', 1000, 'PLN', 'remainder', 'req-reopened', 'staff-refund-reopened', 'submitted', 'staff', 'staff@example.com', $1, $1)`,
        [start],
      );
      // The order feed trigger locks the order row, which would make the request wait for the reopen before it reads the waiting refunds.
      await holder.query('ALTER TABLE order_staff_refunds DISABLE TRIGGER order_staff_refunds_record_status');
      await holder.query('BEGIN');
      await holder.query("UPDATE order_staff_refunds SET status = 'pending' WHERE id = 'reopened'");
      const requested = h.refund('order-1', { requestKey: 'req-1', amountCents: 500, expectedRemainderCents: 3099 });
      for (;;) {
        const waiting = await observer.query<{ count: number }>("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
        if ((waiting.rows[0]?.count ?? 0) >= 1) break;
      }
      await holder.query('COMMIT');

      expect(await requested).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringContaining('Another refund of this order is still waiting') } });
    } finally {
      await holder.query('ALTER TABLE order_staff_refunds ENABLE TRIGGER order_staff_refunds_record_status');
      await holder.end();
      await observer.end();
    }
  });

  it('lets a status check reopen a staff refund while a refund request of the same order is being saved without a deadlock', async () => {
    const h = harness();
    await insertOrder('order-2');
    await database.db.insert(orderStaffRefunds).values({
      id: 'reopened', tenantId: 'tenant-a', orderId: 'order-1', paymentIntentId: 'pi_order-1', amountCents: 1000, currency: 'PLN', kind: 'remainder',
      requestKey: 'req-reopened', idempotencyKey: 'staff-refund-reopened', status: 'submitted', requestedByUserId: 'staff', requestedByEmail: 'staff@example.com',
      submittedAt: start, lockedAt: minutes(1), createdAt: start, updatedAt: start,
    });
    const holder = new pg.Client({ connectionString: database.url });
    const observer = new pg.Client({ connectionString: database.url });
    await holder.connect();
    await observer.connect();
    const lockWaiters = async (count: number) => {
      for (;;) {
        const waiting = await observer.query<{ count: number }>("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
        if ((waiting.rows[0]?.count ?? 0) >= count) return;
      }
    };
    try {
      await holder.query('BEGIN');
      await holder.query(
        `INSERT INTO order_staff_refunds (id, tenant_id, order_id, payment_intent_id, amount_cents, currency, kind, request_key, idempotency_key, status,
          requested_by_user_id, requested_by_email, created_at, updated_at)
         VALUES ('held', 'tenant-a', 'order-2', 'pi_order-2', 1000, 'PLN', 'remainder', 'req-1', 'staff-refund-held', 'failed', 'staff', 'staff@example.com', $1, $1)`,
        [start],
      );
      const requested = h.refund('order-1', { requestKey: 'req-1', amountCents: 500, expectedRemainderCents: 3099 });
      await lockWaiters(1);
      const reopened = createRefundJobQueue(database.db)
        .release('tenant-a', 'reopened', { status: 'submitted', lockedAt: minutes(1), source: 'staff' }, { status: 'pending', nextAttemptAt: minutes(2), now: minutes(2) })
        .then((row) => ({ row }), (error: unknown) => ({ error }));
      await lockWaiters(2);
      await holder.query('ROLLBACK');

      const [request, reopen] = await Promise.all([requested, reopened]);
      expect(request).toMatchObject({ ok: true, value: { created: true, refund: { status: 'pending', amountCents: 500 } } });
      expect('error' in reopen && deadlockDetected(reopen.error)).toBe(false);
      expect('error' in reopen && uniqueViolation(reopen.error, 'order_staff_refunds_tenant_order_waiting_uidx')).toBe(true);
      expect(Object.fromEntries((await refundRows('order-1')).map((row) => [row.id, row.status]))).toStrictEqual({ reopened: 'submitted', [unwrap(request).refund.id]: 'pending' });
    } finally {
      await holder.end();
      await observer.end();
    }
  });

  it('returns the committed refund for a retried request after it settled and refuses the key for another amount', async () => {
    const h = harness();
    const first = unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    await database.db.update(orders).set({ status: 'partially_refunded' }).where(eq(orders.id, 'order-1'));

    expect(unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000 }))).toMatchObject({
      created: false, refund: { id: first.refund.id, status: 'succeeded', amountCents: 1000 },
    });
    expect(await h.refund('order-1', { requestKey: 'req-1', amountCents: 999 })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.provider.calls).toHaveLength(1);
  });

  it('never refunds twice when the provider response was lost, and tells the buyer once', async () => {
    const h = harness({ steps: [{ outcome: 'no_response', createsRefund: true }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 }));

    expect(await h.dispatch(minutes(0))).toMatchObject({ outcomes: { retrying: 1 } });
    expect(await refundRows('order-1')).toMatchObject([{ status: 'pending', keyGeneration: 0, providerRefundId: null }]);
    expect(await buyerEmails()).toStrictEqual([]);

    expect(await h.dispatch(minutes(1))).toMatchObject({ outcomes: { submitted: 1 } });
    expect(h.provider.calls.map((call) => call.idempotencyKey)).toStrictEqual(['staff-refund-refund-1']);
    expect(h.provider.calls[0]?.metadata).toStrictEqual({ orderId: 'order-1', reason: 'staff', refundJobId: 'refund-1' });
    expect(h.providerTotal()).toBe(4099);

    h.provider.setRefundStatus('re_1', 'succeeded');
    await h.dispatch(minutes(60 * 24 + 1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'succeeded', providerRefundId: 're_1' }]);
    expect(await buyerEmails()).toStrictEqual([{
      id: 'order-refund-issued:refund-1', to: 'buyer@example.org', payload: { kind: 'm2m-transactional', ...noticeMessage(4099) },
    }]);
    expect(await database.db.select({ kind: emailOutbox.kind, sourceApp: emailOutbox.sourceApp, tenantTransportRequired: emailOutbox.tenantTransportRequired,
      ownerMemberId: emailOutbox.ownerMemberId, ownerRecordedAt: emailOutbox.ownerRecordedAt })
      .from(emailOutbox).where(eq(emailOutbox.id, 'order-refund-issued:refund-1')))
      .toStrictEqual([{ kind: 'm2m-transactional', sourceApp: 'staff-refunds', tenantTransportRequired: false,
        ownerMemberId: 'member-a', ownerRecordedAt: expect.any(String) }]);
  });

  it('keeps the request key after a provider server error, so the refund the error hid is taken over and never made twice', async () => {
    const serverError = refundFailure('transient', 'Stripe rejected the refund: Something went wrong', null, false, true);
    const h = harness({ steps: [{ outcome: 'error', error: serverError, createsRefund: true }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    h.hideLists(true);

    await h.dispatch(minutes(1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'pending', keyGeneration: 0, createOutcomeUnknown: true }]);
    await h.dispatch(minutes(2));
    h.hideLists(false);
    await h.dispatch(minutes(30));

    expect(h.provider.calls.map((call) => call.idempotencyKey)).toStrictEqual(['staff-refund-refund-1', 'staff-refund-refund-1']);
    expect(h.providerTotal()).toBe(1000);
    expect(await refundRows('order-1')).toMatchObject([{ status: 'submitted', providerRefundId: 're_1', keyGeneration: 0, createOutcomeUnknown: false }]);
  });

  it('names the staff refund the provider already lists after its create response was lost, before the next dispatch takes it over', async () => {
    const h = harness({ steps: [{ outcome: 'no_response', createsRefund: true }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));

    expect(await refundRows('order-1')).toMatchObject([{ status: 'pending', createOutcomeUnknown: true, providerRefundId: null }]);
    expect(unwrap(await previewStaffRefund(staff('tenant-a'), 'order-1', h.deps))).toMatchObject({
      remainderSource: 'provider', refundedCents: 1000, remainderCents: 3099, providerListedRefundIds: ['refund-1'],
    });
  });

  it('ends a staff refund whose create outcome was unknown as unconfirmed, still counted, when its refunds cannot be read until the retries end', async () => {
    const h = harness({ steps: [{ outcome: 'no_response', createsRefund: true }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    h.provider.failLists(...Array.from({ length: 60 }, () => refundFailure('transient', 'Stripe could not list the refunds: Request aborted due to timeout')));

    for (let at = 2; at <= 60 * 24 * 8; at += 6 * 60) await h.dispatch(minutes(at));

    expect(await refundRows('order-1')).toMatchObject([{ status: 'unconfirmed', createOutcomeUnknown: true, nextAttemptAt: null }]);
    expect((await alertPayloads()).map((alert) => alert.alert)).toStrictEqual(['retrying', 'unconfirmed']);
    expect(await h.deps.staffRefunds.platformCommittedCents('tenant-a', 'order-1')).toBe(1000);
    expect(h.provider.created).toHaveLength(1);
  });

  it('stores only the provider\'s own words of an unknown outcome and words both alerts for a Polish recipient in Polish, the last error line included', async () => {
    const h = harness({ steps: [{ outcome: 'no_response', createsRefund: true }] });
    const polishStaff = { tenantAccess: { listStaffForTenant: async () => [{ userId: 'admin', email: 'admin@acme.example.com', staffRole: 'admin' as const, language: 'pl' as const }] } };
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1), polishStaff);
    h.provider.failLists(...Array.from({ length: 60 }, () => stripeRefundFailure('Stripe could not list the refunds', new Error('Connection timed out'))));
    for (let at = 2; at <= 60 * 24 * 8; at += 6 * 60) await h.dispatch(minutes(at), polishStaff);

    expect(await refundRows('order-1')).toMatchObject([{ status: 'unconfirmed', lastError: 'Connection timed out' }]);
    const [retrying, unconfirmedAlert] = await alertPayloads();
    expect(retrying?.text).toContain(expectedStaffRefundAlertPl.retryingOutcomeUnknown);
    expect(unconfirmedAlert?.text).toContain(expectedStaffRefundAlertPl.unconfirmedBecause.create_outcome_unknown);
    expect(unconfirmedAlert?.text).toContain(expectedStaffRefundAlertPl.checkInDashboard(expectedStaffRefundAlertPl.partialAmount));
    expect(unconfirmedAlert?.text).toContain(`${expectedStaffRefundAlertPl.lastErrorLabel}: Connection timed out`);
    const providerWords = 'Request aborted due to timeout being reached (80000ms)';
    expect(retrying?.text).toContain(`${expectedStaffRefundAlertPl.lastErrorLabel}: ${providerWords}`);
    for (const alert of [retrying?.text.replace(providerWords, ''), unconfirmedAlert?.text]) {
      expect(alert).not.toMatch(/\b(the|refund|refunds|request|check|dashboard|nothing|may|could|list)\b/iu);
    }
  });

  it('words the refusal alert of an adapter-shaped provider error for a Polish recipient in Polish, keeping only the provider\'s reason as the last error', async () => {
    const h = harness({ steps: [{ outcome: 'error', error: stripeDeclined('Card issuer declined') }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1), { tenantAccess: { listStaffForTenant: async () => [{ userId: 'admin', email: 'admin@acme.example.com', staffRole: 'admin' as const, language: 'pl' as const }] } });

    expect(await refundRows('order-1')).toMatchObject([{ status: 'failed', lastError: 'Card issuer declined', permissionBlockedAt: null }]);
    const [refused] = await alertPayloads();
    expect(refused?.text).toContain(expectedStaffRefundAlertPl.refusalState);
    expect(refused?.text).toContain(`${expectedStaffRefundAlertPl.lastErrorLabel}: Card issuer declined`);
    expect(refused?.text).not.toMatch(/\b(the|refund|provider|nothing|refused|rejected)\b/iu);
  });

  it('keeps an API key in the failure reason of a refund that failed after it was issued out of the stored refund, the Studio view and the staff alert', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'pending' }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    h.provider.failRefund('re_1', 'Card issuer said: key sk_live_51SYNTHETICmarker77 rejected for charge ch_3Visible02');
    await h.dispatch(minutes(60 * 24 + 1));

    const [stored] = await database.db.select({ status: orderStaffRefunds.status, lastError: orderStaffRefunds.lastError }).from(orderStaffRefunds);
    const detail = unwrap(await getOrder(staff('tenant-a'), 'order-1', { orders: createOrderRepository(database.db), staffRefunds: h.deps.staffRefunds }));
    const outbox = await database.db.select({ payload: emailOutbox.payload }).from(emailOutbox).where(like(emailOutbox.id, 'order-refund-alert:%'));
    expect(stored).toMatchObject({ status: 'failed', lastError: 'Card issuer said: key [credential] rejected for charge ch_3Visible02' });
    expect(outbox).toHaveLength(1);
    for (const sink of [stored?.lastError, JSON.stringify(detail), JSON.stringify(outbox)]) expect(sink).not.toMatch(/sk_live_|SYNTHETICmarker/);
  });

  it('ends a staff refund the provider accepted before its worker was lost as unconfirmed, still counted, when its refunds cannot be read until the retries end', async () => {
    const h = harness();
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    h.crashAfterEachCreate(true);
    await expect(h.dispatch(minutes(1))).rejects.toThrow('Worker lost after the provider answered');
    h.crashAfterEachCreate(false);
    expect(await refundRows('order-1')).toMatchObject([{ status: 'running', createOutcomeUnknown: true, keyGeneration: 0 }]);
    h.provider.failLists(...Array.from({ length: 60 }, () => refundFailure('transient', 'Stripe could not list the refunds: Request aborted due to timeout')));

    for (let at = 12; at <= 60 * 24 * 8; at += 6 * 60) await h.dispatch(minutes(at));

    expect(await refundRows('order-1')).toMatchObject([{ status: 'unconfirmed', createOutcomeUnknown: true, nextAttemptAt: null }]);
    expect(await h.deps.staffRefunds.platformCommittedCents('tenant-a', 'order-1')).toBe(1000);
    expect(h.provider.created).toHaveLength(1);
    expect(h.provider.calls).toHaveLength(1);
  });

  it('keeps a staff refund whose worker was lost before the provider call reserved but never reports it as refunded in the preview, the detail or the export', async () => {
    const h = harness();
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    const lostBeforeCall = { payment: { ...h.dispatchDeps.payment, createRefund: async () => { throw new Error('Worker lost before the provider call'); } } };
    await expect(h.dispatch(minutes(1), lostBeforeCall)).rejects.toThrow('Worker lost before the provider call');
    h.provider.failLists(...Array.from({ length: 60 }, () => refundFailure('transient', 'Stripe could not list the refunds: Request aborted due to timeout')));
    for (let at = 12; at <= 60 * 24 * 8; at += 6 * 60) await h.dispatch(minutes(at));

    expect(await refundRows('order-1')).toMatchObject([{ status: 'unconfirmed', createOutcomeUnknown: true, providerRefundId: null }]);
    expect(h.provider.calls).toStrictEqual([]);
    expect(h.providerTotal()).toBe(0);
    expect(await h.deps.staffRefunds.platformCommittedCents('tenant-a', 'order-1')).toBe(1000);
    expect(await h.deps.staffRefunds.platformRefundedCents('tenant-a', 'order-1')).toBe(0);
    h.provider.failLists(refundFailure('transient', 'Stripe could not list the refunds: Request aborted due to timeout'));
    expect(unwrap(await previewStaffRefund(staff('tenant-a'), 'order-1', h.deps))).toMatchObject({ remainderSource: 'platform', refundedCents: 0, remainderCents: 3099 });
    const detail = unwrap(await getOrder(staff('tenant-a'), 'order-1', { orders: createOrderRepository(database.db), staffRefunds: h.deps.staffRefunds }));
    expect(detail.refundTotals).toStrictEqual({ paidCents: 4099, refundedCents: 0, remainingCents: 3099, currency: 'PLN' });
    const exportDeps = { orders: createOrderRepository(database.db), staffRefunds: h.deps.staffRefunds };
    expect(await h.deps.staffRefunds.refundedCentsByOrder('tenant-a', ['order-1'])).toStrictEqual(new Map());
    const [, line = ''] = unwrap(await exportOrders(staff('tenant-a'), { format: 'csv' }, exportDeps)).content.split('\n');
    expect(line.split(',').at(-2)).toBe('"0"');
    expect(JSON.parse(unwrap(await exportOrders(staff('tenant-a'), { format: 'json' }, exportDeps)).content)).toMatchObject([{ id: 'order-1', refundedCents: 0 }]);
  });

  it('sends no refund request when another worker took the staff refund over before its attempt was recorded', async () => {
    const h = harness();
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));

    expect(await h.dispatch(minutes(1), { refundJobs: { ...h.dispatchDeps.refundJobs, markCreateAttempt: async () => false } })).toMatchObject({ outcomes: { lease_lost: 1 } });
    expect(h.provider.calls).toStrictEqual([]);
    expect(h.logs).toContain('[order-refund] lease lost before the refund request tenant=tenant-a order=order-1 job=refund-1');
  });

  it('takes the refund a lost worker made over with the key it recorded once the refunds can be read again', async () => {
    const h = harness();
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    h.crashAfterEachCreate(true);
    await expect(h.dispatch(minutes(1))).rejects.toThrow('Worker lost after the provider answered');
    h.crashAfterEachCreate(false);
    h.hideLists(true);

    await h.dispatch(minutes(12));
    h.hideLists(false);

    expect(h.provider.calls.map((call) => call.idempotencyKey)).toStrictEqual(['staff-refund-refund-1', 'staff-refund-refund-1']);
    expect(h.provider.created).toHaveLength(1);
    expect(await refundRows('order-1')).toMatchObject([{ status: 'succeeded', providerRefundId: 're_1', createOutcomeUnknown: false }]);
  });

  it.each([
    ['not_found', refundFailure('not_found', "Stripe could not list the refunds: No such payment_intent: 'pi_order-1'", 'resource_missing')],
    ['refund_failed', refundFailure('refund_failed', 'Stripe could not list the refunds: Invalid request')],
    ['permission_missing', refundFailure('permission_missing', 'Stripe could not list the refunds: The provided key does not have the required permissions', 'permission_denied')],
  ] as const)('never reads a %s refund list answer after an unknown create outcome as a refusal, and takes the refund over once the list is readable', async (_kind, listFailure) => {
    const h = harness({ steps: [{ outcome: 'no_response', createsRefund: true }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    h.provider.failLists(listFailure);

    await h.dispatch(minutes(2));
    const [afterRead] = await refundRows('order-1');
    expect(afterRead).toMatchObject({ status: 'pending', createOutcomeUnknown: true, keyGeneration: 0 });
    expect(afterRead?.lastError).not.toContain('refused');
    await h.dispatch(minutes(30));

    expect(await refundRows('order-1')).toMatchObject([{ status: 'submitted', providerRefundId: 're_1', createOutcomeUnknown: false }]);
    expect(h.provider.created).toHaveLength(1);
    expect(h.providerTotal()).toBe(1000);
  });

  it('tells the buyer only once the provider holds the refund as pending or succeeded, not while it requires action', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'requires_action' }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));

    await h.dispatch(minutes(1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'submitted', providerRefundStatus: 'requires_action', buyerNotifiedAt: null }]);
    expect(await buyerEmails()).toStrictEqual([]);

    h.provider.setRefundStatus('re_1', 'pending');
    await h.dispatch(minutes(60 * 24 + 1));
    expect(await buyerEmails()).toMatchObject([{ id: 'order-refund-issued:refund-1', payload: { subject: noticeSubject(1000) } }]);
  });

  it('tells the buyer once when the last scheduled check first sees the refund pending, and still ends it unconfirmed for staff', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'requires_action' }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    await h.dispatch(minutes(60 * 24 + 1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'submitted', providerRefundStatus: 'requires_action', buyerNotifiedAt: null }]);

    h.provider.setRefundStatus('re_1', 'pending');
    await h.dispatch(minutes(60 * 24 * 7 + 1));

    expect(await refundRows('order-1')).toMatchObject([{ status: 'unconfirmed', providerRefundStatus: 'pending', buyerNotifiedAt: minutes(60 * 24 * 7 + 1) }]);
    expect(await buyerEmails()).toMatchObject([{ id: 'order-refund-issued:refund-1', payload: { subject: noticeSubject(1000) } }]);
    expect(await alertPayloads()).toHaveLength(1);
  });

  it('words the alert of a refund that failed after it was issued from the order status at settlement, when charge.refunded lands during the provider call', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'pending' }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    h.provider.failRefund('re_1', 'expired_or_canceled_card');
    const webhookDuringCall = {
      payment: {
        ...h.dispatchDeps.payment,
        listRefunds: async (call: Parameters<NonNullable<typeof h.dispatchDeps.payment.listRefunds>>[0]) => {
          await database.db.update(orders).set({ status: 'refunded' }).where(eq(orders.id, 'order-1'));
          return h.dispatchDeps.payment.listRefunds(call);
        },
      },
    };
    await h.dispatch(minutes(60 * 24 + 1), webhookDuringCall);

    expect(await refundRows('order-1')).toMatchObject([{ status: 'failed', providerRefundStatus: 'failed' }]);
    const [alert] = await alertPayloads();
    expect(alert).toMatchObject({ alert: 'failed_after_submission' });
    expect(alert?.text).toContain('The order is already marked refunded, so it cannot be refunded again from its page.');
    expect(alert?.text).not.toContain('again from the order page');
  });

  it('never refunds an order marked refunded again after its full refund failed at the provider, and tells staff to refund it in the dashboard', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'pending' }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 }));
    await h.dispatch(minutes(1));
    await database.db.update(orders).set({ status: 'refunded' }).where(eq(orders.id, 'order-1'));
    h.provider.failRefund('re_1', 'expired_or_canceled_card');
    await h.dispatch(minutes(60 * 24 + 1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'failed', providerRefundStatus: 'failed' }]);
    const [alert] = await alertPayloads();
    expect(alert).toMatchObject({ alert: 'failed_after_submission' });
    expect(alert?.text).toContain('The order is already marked refunded, so it cannot be refunded again from its page. Check this refund of PLN\u00a040.99 in the Stripe Dashboard.');
    expect(alert?.text).toContain('If it is Failed or Canceled, or not listed, refund there only the unpaid part of the PLN\u00a040.99 requested here');
    expect(alert?.text).not.toContain('again from the order page');

    expect(unwrap(await previewStaffRefund(staff('tenant-a'), 'order-1', h.deps))).toMatchObject({
      refundable: false, remainderCents: 0, refundedCents: 0, refundedAmountUnknown: true,
      blockedReason: 'The order is marked refunded: refunded in full, refunded outside the platform or disputed; nothing more can be refunded here; check the payment in the payment provider\'s dashboard',
    });
    expect(await h.refund('order-1', { requestKey: 'req-2', expectedAmountCents: 4099 })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await refundRows('order-1')).toHaveLength(1);
    expect(h.provider.created).toHaveLength(1);
  });

  it('keeps a disputed order marked refunded unrefundable and its refunded amount unknown while the provider list cannot be read', async () => {
    await database.db.update(orders).set({ status: 'refunded' }).where(eq(orders.id, 'order-1'));
    const h = harness();
    h.provider.failLists(refundFailure('transient', 'Stripe could not list the refunds: Request aborted due to timeout'));

    expect(unwrap(await previewStaffRefund(staff('tenant-a'), 'order-1', h.deps))).toMatchObject({
      refundable: false, refundedCents: 0, remainderCents: 0, remainderSource: 'platform', refundedAmountUnknown: true,
    });
    const detail = unwrap(await getOrder(staff('tenant-a'), 'order-1', { orders: createOrderRepository(database.db), staffRefunds: h.deps.staffRefunds }));
    expect(detail.refundTotals).toStrictEqual({ paidCents: 4099, refundedCents: 0, remainingCents: 0, currency: 'PLN' });
    expect(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await refundRows('order-1')).toStrictEqual([]);
  });

  it('shows a refund blocked by a missing permission as requested, not refunded, in the preview and the order detail, while still reserving its amount', async () => {
    const permissionMissing = refundFailure('permission_missing', 'The provided key does not have the required permissions', 'permission_denied');
    const h = harness({ steps: [{ outcome: 'error', error: permissionMissing }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'blocked_permission' }]);
    h.provider.failLists(refundFailure('transient', 'Stripe could not list the refunds: Request aborted due to timeout'));

    expect(unwrap(await previewStaffRefund(staff('tenant-a'), 'order-1', h.deps))).toMatchObject({
      refundedCents: 0, remainderCents: 3099, remainderSource: 'platform', refundedAmountUnknown: false,
    });
    const detail = unwrap(await getOrder(staff('tenant-a'), 'order-1', { orders: createOrderRepository(database.db), staffRefunds: h.deps.staffRefunds }));
    expect(detail.refundTotals).toStrictEqual({ paidCents: 4099, refundedCents: 0, remainingCents: 3099, currency: 'PLN' });
    expect(h.provider.created).toStrictEqual([]);
  });

  it('refunds a test-mode order in test mode without a buyer e-mail', async () => {
    await database.db.update(orders).set({ mode: 'test' }).where(eq(orders.id, 'order-1'));
    const h = harness();
    unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 }));

    expect(await h.dispatch(minutes(1))).toMatchObject({ outcomes: { refunded: 1 } });
    expect(h.provider.calls).toHaveLength(1);
    expect(await refundRows('order-1')).toMatchObject([{ status: 'succeeded', buyerNotifiedAt: null }]);
    expect(await buyerEmails()).toStrictEqual([]);
  });

  it('issues partial, partial and then the full remainder, and refuses anything above what is left', async () => {
    const h = harness();
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    unwrap(await h.refund('order-1', { requestKey: 'req-2', amountCents: 500, expectedRemainderCents: 3099 }));
    await h.dispatch(minutes(2));
    expect(await h.refund('order-1', { requestKey: 'req-3', amountCents: 2600, expectedRemainderCents: 2599 })).toMatchObject({
      ok: false, error: { code: 'validation', message: 'Refund amount is above the refundable remainder of 25.99 PLN' },
    });
    expect(unwrap(await h.refund('order-1', { requestKey: 'req-4', expectedAmountCents: 2599 })).refund).toMatchObject({ kind: 'remainder', amountCents: 2599 });
    await h.dispatch(minutes(3));

    expect(h.provider.calls.map((call) => call.amountCents)).toStrictEqual([1000, 500, 2599]);
    expect(h.providerTotal()).toBe(4099);
    expect(await h.refund('order-1', { requestKey: 'req-5', amountCents: 1 })).toMatchObject({ ok: false, error: { code: 'conflict', message: 'Nothing is left to refund on this order' } });
    expect((await buyerEmails()).map((email) => email.id)).toStrictEqual(['order-refund-issued:refund-1', 'order-refund-issued:refund-2', 'order-refund-issued:refund-4']);
    const detail = unwrap(await getOrder(staff('tenant-a'), 'order-1', { orders: createOrderRepository(database.db), staffRefunds: h.deps.staffRefunds }));
    expect(detail.refundTotals).toStrictEqual({ paidCents: 4099, refundedCents: 4099, remainingCents: 0, currency: 'PLN' });
    expect(detail.staffRefunds?.map((refund) => [refund.amountCents, refund.status])).toStrictEqual([[2599, 'succeeded'], [500, 'succeeded'], [1000, 'succeeded']]);
  });

  it('refuses a full refund once a dashboard refund left less on the charge than its amount, with a staff alert naming its amount and no buyer e-mail', async () => {
    const h = harness();
    unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 }));
    h.provider.refundByHand(handRefund(1000));
    await h.dispatch(minutes(1));

    expect(h.provider.calls.map((call) => call.amountCents)).toStrictEqual([4099]);
    expect(h.provider.created).toStrictEqual([]);
    expect(await refundRows('order-1')).toMatchObject([{
      status: 'failed', amountCents: 4099, lastError: 'Refund amount is greater than the unrefunded amount on the charge',
    }]);
    expect(await buyerEmails()).toStrictEqual([]);
    const [refusedFull] = await alertPayloads();
    expect(refusedFull).toMatchObject({ alert: 'failed', kind: 'm2m-transactional', sourceApp: 'staff-refunds' });
    expect(refusedFull?.text).toContain('A staff member asked to refund PLN\u00a040.99 of order order-1.\nThe refund failed and is no longer retried. Nothing was refunded by this request.');
    expect(refusedFull?.text).toContain('The goods returned to stock and the order taken off the packing list with this refund stay that way.');
    expect(refusedFull?.text).toContain('Last error: Refund amount is greater than the unrefunded amount on the charge');
    const detail = unwrap(await getOrder(staff('tenant-a'), 'order-1', { orders: createOrderRepository(database.db), staffRefunds: h.deps.staffRefunds }));
    expect(detail.staffRefunds?.map((refund) => [refund.kind, refund.amountCents, refund.status])).toStrictEqual([['remainder', 4099, 'failed']]);
    expect(detail.refundTotals).toMatchObject({ refundedCents: 0, remainingCents: 4099 });
  });

  it('lets the provider refuse a partial refund above what a dashboard refund left on the charge, with a staff alert and no buyer e-mail', async () => {
    const h = harness();
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 3000, expectedRemainderCents: 4099 }));
    h.provider.refundByHand(handRefund(2000));
    await h.dispatch(minutes(1));

    expect(await refundRows('order-1')).toMatchObject([{ status: 'failed', lastError: 'Refund amount is greater than the unrefunded amount on the charge' }]);
    expect(h.provider.created).toStrictEqual([]);
    expect(await buyerEmails()).toStrictEqual([]);
    const [refusedPartial] = await alertPayloads();
    expect(refusedPartial).toMatchObject({ alert: 'failed', text: expect.stringContaining('A staff member asked to refund PLN\u00a030.00 of order order-1.') });
    expect(refusedPartial?.text).not.toContain('stock');
  });

  it('skips a partial refund of a charge the dashboard already refunded in full, without telling the buyer', async () => {
    const h = harness();
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    h.provider.refundByHand(handRefund(4099));
    await h.dispatch(minutes(1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'submitted', providerRefundId: null }]);

    await h.dispatch(minutes(60 * 24 + 1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'skipped_refunded', nextAttemptAt: null }]);
    expect(h.provider.created).toStrictEqual([]);
    expect(await buyerEmails()).toStrictEqual([]);
  });

  it('keeps watching a partial refund while a pending dashboard refund covers the charge and issues it once that refund fails', async () => {
    const h = harness();
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    h.provider.refundByHand({ ...handRefund(4099), status: 'pending' });
    await h.dispatch(minutes(1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'submitted', providerRefundId: null }]);

    await h.dispatch(minutes(60 * 24 + 1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'submitted', nextAttemptAt: minutes(60 * 24 * 7 + 1) }]);

    h.provider.failRefund('re_hand', 'expired_or_canceled_card');
    await h.dispatch(minutes(60 * 24 * 7 + 1));
    await h.dispatch(minutes(60 * 24 * 7 + 2));
    expect(h.provider.created.map((created) => created.amountCents)).toStrictEqual([1000]);
    expect(await refundRows('order-1')).toMatchObject([{ status: 'succeeded', amountCents: 1000 }]);
  });

  it('leaves the shortfall of a failed partial staff refund to that refund instead of paying it again with the full refund', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'pending' }, { outcome: 'refund' }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    unwrap(await h.refund('order-1', { requestKey: 'req-2', expectedAmountCents: 3099 }));
    await h.dispatch(minutes(2));
    h.provider.failRefund('re_1', 'expired_or_canceled_card');

    await h.dispatch(minutes(60 * 24 + 3));
    await h.dispatch(minutes(60 * 24 + 4));
    await h.dispatch(minutes(60 * 24 * 7 + 3));
    expect(h.provider.created.map((created) => created.amountCents)).toStrictEqual([1000, 3099]);
    expect(await refundRows('order-1')).toMatchObject([{ kind: 'amount', status: 'failed' }, { kind: 'remainder', status: 'succeeded' }]);
    expect(await alertPayloads()).toStrictEqual([expect.objectContaining({ alert: 'failed_after_submission', text: expect.stringContaining('refund PLN\u00a010.00 of order') })]);
  });

  it('leaves the shortfall of a partial staff refund requested after the full refund and failing later to that refund', async () => {
    const h = harness({ steps: [{ outcome: 'refund' }, { outcome: 'refund', status: 'pending' }] });
    h.provider.refundByHand(handRefund(1000));
    expect(unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 3099 })).refund).toMatchObject({ kind: 'remainder', amountCents: 3099 });
    await h.dispatch(minutes(1));
    h.provider.failRefund('re_hand', 'expired_or_canceled_card');
    expect(unwrap(await h.refund('order-1', { requestKey: 'req-2', amountCents: 1000, expectedRemainderCents: 1000 })).refund).toMatchObject({ kind: 'amount', amountCents: 1000 });
    await h.dispatch(minutes(2));

    await h.dispatch(minutes(60 * 24 + 1));
    await h.dispatch(minutes(60 * 24 + 2));
    h.provider.failRefund('re_2', 'expired_or_canceled_card');
    await h.dispatch(minutes(60 * 24 * 7 + 2));
    await h.dispatch(minutes(60 * 24 * 7 + 3));
    expect(h.provider.created.map((created) => created.amountCents)).toStrictEqual([3099, 1000]);
    expect(await refundRows('order-1')).toMatchObject([{ kind: 'remainder', status: 'succeeded' }, { kind: 'amount', status: 'failed' }]);
    expect(await alertPayloads()).toStrictEqual([expect.objectContaining({ alert: 'failed_after_submission', text: expect.stringContaining('refund PLN\u00a010.00 of order') })]);
  });

  it('pays the whole remainder of a full refund requested again after a full staff refund failed', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'failed' }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 }));
    await h.dispatch(minutes(1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'failed' }]);

    expect(unwrap(await h.refund('order-1', { requestKey: 'req-2', expectedAmountCents: 4099 })).refund).toMatchObject({ kind: 'remainder', amountCents: 4099 });
    await h.dispatch(minutes(2));
    expect(h.provider.created.map((created) => [created.amountCents, created.status])).toStrictEqual([[4099, 'failed'], [4099, 'succeeded']]);
    expect(await refundRows('order-1')).toMatchObject([{ status: 'failed' }, { status: 'succeeded', amountCents: 4099 }]);
    expect((await buyerEmails()).map((email) => email.payload)).toMatchObject([{ subject: noticeSubject(4099) }]);
  });

  it('pays the whole remainder of a full refund requested after a partial staff refund failed', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'failed' }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));

    expect(unwrap(await h.refund('order-1', { requestKey: 'req-2', expectedAmountCents: 4099 })).refund).toMatchObject({ kind: 'remainder', amountCents: 4099 });
    await h.dispatch(minutes(2));
    expect(h.provider.created.map((created) => created.amountCents)).toStrictEqual([1000, 4099]);
    expect(h.providerTotal()).toBe(4099);
    expect(await refundRows('order-1')).toMatchObject([{ status: 'failed' }, { status: 'succeeded' }]);
    const detail = unwrap(await getOrder(staff('tenant-a'), 'order-1', { orders: createOrderRepository(database.db), staffRefunds: h.deps.staffRefunds }));
    expect(detail.refundTotals).toStrictEqual({ paidCents: 4099, refundedCents: 4099, remainingCents: 0, currency: 'PLN' });
  });

  it('pays the rest of a full refund requested after a failed partial staff refund was refunded again by hand', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'failed' }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    h.provider.refundByHand(handRefund(1000));

    expect(unwrap(await h.refund('order-1', { requestKey: 'req-2', expectedAmountCents: 3099 })).refund).toMatchObject({ kind: 'remainder', amountCents: 3099 });
    await h.dispatch(minutes(2));
    expect(h.provider.created.map((created) => created.amountCents)).toStrictEqual([1000, 3099]);
    expect(h.providerTotal()).toBe(3099);
  });

  it('issues exactly the typed amount after a partial staff refund failed', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'failed' }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));

    expect(unwrap(await h.refund('order-1', { requestKey: 'req-2', amountCents: 2500, expectedRemainderCents: 4099 })).refund).toMatchObject({ kind: 'amount', amountCents: 2500 });
    await h.dispatch(minutes(2));
    expect(h.provider.created.map((created) => created.amountCents)).toStrictEqual([1000, 2500]);
  });

  it('never pays again for a dashboard refund that fails after a full refund paid its own amount', async () => {
    const h = harness();
    h.provider.refundByHand(handRefund(1000));
    unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 3099 }));
    await h.dispatch(minutes(1));
    h.provider.failRefund('re_hand', 'expired_or_canceled_card');

    await h.dispatch(minutes(60 * 24 + 1));
    await h.dispatch(minutes(60 * 24 + 2));
    await h.dispatch(minutes(60 * 24 * 7 + 1));
    expect(h.provider.created.map((created) => created.amountCents)).toStrictEqual([3099]);
    expect(await refundRows('order-1')).toMatchObject([{ status: 'succeeded', amountCents: 3099, nextAttemptAt: null }]);
    expect(await alertPayloads()).toStrictEqual([]);
  });

  it('pays each staff refund exactly its own amount when a failed sibling was refunded again and a dashboard refund fails later', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'pending' }] });
    h.provider.refundByHand(handRefund(1000));
    unwrap(await h.refund('order-1', { requestKey: 'req-s', amountCents: 500, expectedRemainderCents: 3099 }));
    await h.dispatch(minutes(1));
    expect(unwrap(await h.refund('order-1', { requestKey: 'req-r', expectedAmountCents: 2599 })).refund).toMatchObject({ kind: 'remainder', amountCents: 2599 });
    h.provider.failRefund('re_1', 'expired_or_canceled_card');
    await h.dispatch(minutes(2));
    await h.dispatch(minutes(60 * 24 + 1));
    expect(unwrap(await h.refund('order-1', { requestKey: 'req-t', expectedAmountCents: 500 })).refund).toMatchObject({ kind: 'remainder', amountCents: 500 });
    h.provider.failRefund('re_hand', 'expired_or_canceled_card');

    for (const at of [60 * 24 + 2, 60 * 24 * 2 + 3, 60 * 24 * 7 + 2, 60 * 24 * 8 + 3]) await h.dispatch(minutes(at));
    expect(h.provider.created.map((created) => created.amountCents)).toStrictEqual([500, 2599, 500]);
    expect(h.providerTotal()).toBe(3099);
    expect((await refundRows('order-1')).map((row) => [row.amountCents, row.status])).toStrictEqual([[500, 'failed'], [2599, 'succeeded'], [500, 'succeeded']]);
    expect(await buyerEmails()).toMatchObject([
      { id: 'order-refund-issued:refund-1', payload: { subject: noticeSubject(500) } },
      { id: 'order-refund-issued:refund-2', payload: { subject: noticeSubject(2599) } },
      { id: 'order-refund-issued:refund-3', payload: { subject: noticeSubject(500) } },
    ]);
    expect(await buyerEmails()).toHaveLength(3);
    expect(await alertPayloads()).toStrictEqual([expect.objectContaining({ alert: 'failed_after_submission', text: expect.stringContaining('refund PLN\u00a05.00 of order') })]);
  });

  it('pays a full refund exactly its amount when a dashboard refund and a sibling that failed at the provider before its status check shaped the remainder', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'pending' }] });
    h.provider.refundByHand(handRefund(2000));
    unwrap(await h.refund('order-1', { requestKey: 'req-s', amountCents: 1000, expectedRemainderCents: 2099 }));
    await h.dispatch(minutes(1));
    h.provider.failRefund('re_1', 'expired_or_canceled_card');
    expect(unwrap(await h.refund('order-1', { requestKey: 'req-r', expectedAmountCents: 2099 })).refund).toMatchObject({ kind: 'remainder', amountCents: 2099 });

    for (const at of [2, 60 * 24 + 1, 60 * 24 + 2, 60 * 24 * 7 + 2]) await h.dispatch(minutes(at));
    expect(h.provider.created.map((created) => created.amountCents)).toStrictEqual([1000, 2099]);
    expect(h.providerTotal()).toBe(2099);
    expect((await refundRows('order-1')).map((row) => [row.amountCents, row.status])).toStrictEqual([[1000, 'failed'], [2099, 'succeeded']]);
    expect(await buyerEmails()).toMatchObject([{ id: 'order-refund-issued:refund-1', payload: { subject: noticeSubject(1000) } }, { id: 'order-refund-issued:refund-2', payload: { subject: noticeSubject(2099) } }]);
    expect(await buyerEmails()).toHaveLength(2);
  });

  it('refuses a typed partial amount confirmed for a remainder that a dashboard refund shrank meanwhile, so it never becomes the whole charge unseen', async () => {
    await insertOrder('order-2', { amountCents: 10_000 });
    const h = harness();
    expect(unwrap(await previewStaffRefund(staff('tenant-a'), 'order-2', h.deps)).remainderCents).toBe(10_000);
    h.provider.refundByHand({ ...handRefund(6000), paymentIntentId: 'pi_order-2' });

    expect(await h.refund('order-2', { requestKey: 'req-1', amountCents: 4000, expectedRemainderCents: 10_000 })).toMatchObject({
      ok: false, error: { code: 'conflict', message: 'The refundable remainder is now 40.00 PLN; check the refund again before confirming it', details: { remainderCents: 4000 } },
    });
    expect(await refundRows('order-2')).toStrictEqual([]);
    expect(await h.refund('order-2', { requestKey: 'req-2', amountCents: 4000 })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(unwrap(await h.refund('order-2', { requestKey: 'req-1', amountCents: 4000, expectedRemainderCents: 4000 })).refund).toMatchObject({ kind: 'amount', amountCents: 4000 });
  });

  it('never creates again after a lost response while newer refunds push its own off the pages a cron tick can read, even after the provider forgot the key, and takes it over on a longer run', async () => {
    const h = harness({ pageSize: 100, steps: [{ outcome: 'no_response', createsRefund: true }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'pending', createOutcomeUnknown: true, providerRefundId: null }]);
    for (let index = 0; index < 150; index += 1) h.provider.refundByHand({ ...handRefund(1), refundId: `re_hand_${String(index)}` });
    h.provider.forgetResponses();
    const tick = (at: string) => h.dispatch(at, {}, {
      deadlineAt: Date.parse(at) + ORDER_REFUND_TICK_BUDGET_MS, maxJobs: ORDER_REFUND_CRON_TICK_MAX_JOBS, jobBudgetMs: ORDER_REFUND_JOB_WORST_CASE_MS,
    });

    for (const at of [2, 7, 40, 60 * 3, 60 * 9, 60 * 24]) await tick(minutes(at));
    expect(h.provider.calls).toHaveLength(1);
    expect(await refundRows('order-1')).toMatchObject([{ status: 'pending', createOutcomeUnknown: true, keyGeneration: 0 }]);

    await h.dispatch(minutes(60 * 36));
    expect(h.provider.calls).toHaveLength(1);
    expect(h.provider.created).toHaveLength(1);
    expect(await refundRows('order-1')).toMatchObject([{ status: 'submitted', providerRefundId: 're_1', createOutcomeUnknown: false }]);
  });

  it('ends a staff refund after a lost response unconfirmed, with one payout, when no run can read its refunds in full before the retries end', async () => {
    const h = harness({ pageSize: 100, steps: [{ outcome: 'no_response', createsRefund: true }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    for (let index = 0; index < 150; index += 1) h.provider.refundByHand({ ...handRefund(1), refundId: `re_hand_${String(index)}` });
    h.provider.forgetResponses();

    for (let at = 2; at <= 60 * 24 * 8; at += 6 * 60) {
      await h.dispatch(minutes(at), {}, { deadlineAt: Date.parse(minutes(at)) + ORDER_REFUND_JOB_WORST_CASE_MS });
    }

    expect(await refundRows('order-1')).toMatchObject([{ status: 'unconfirmed', createOutcomeUnknown: true, nextAttemptAt: null, lastError: 'refund_list_incomplete' }]);
    expect((await alertPayloads()).map((alert) => alert.alert)).toStrictEqual(['retrying', 'unconfirmed']);
    expect(h.provider.calls).toHaveLength(1);
    expect(h.providerTotal()).toBe(1000);
  });

  it('never reopens a staff refund watching a charge refunded in full outside the platform while its refund list cannot be read in full, and ends it unconfirmed', async () => {
    const h = harness({ pageSize: 100 });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    h.provider.refundByHand(handRefund(4099));
    await h.dispatch(minutes(1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'submitted', providerRefundId: null, submittedAt: minutes(1) }]);
    for (let index = 0; index < 1100; index += 1) h.provider.refundByHand({ ...handRefund(1), refundId: `re_failed_${String(index)}`, status: 'failed' });
    const tick = (at: string) => h.dispatch(at, {}, {
      deadlineAt: Date.parse(at) + ORDER_REFUND_TICK_BUDGET_MS, maxJobs: ORDER_REFUND_CRON_TICK_MAX_JOBS, jobBudgetMs: ORDER_REFUND_JOB_WORST_CASE_MS,
    });

    for (let at = 60 * 24 + 1; at <= 60 * 24 * 10; at += 60 * 24) await tick(minutes(at));

    expect(h.provider.calls).toHaveLength(1);
    expect(await refundRows('order-1')).toMatchObject([{ status: 'unconfirmed', submittedAt: minutes(1), nextAttemptAt: null, lastError: 'refund_list_incomplete' }]);
    expect((await alertPayloads()).map((alert) => alert.alert)).toStrictEqual(['unconfirmed']);
  });

  it('refuses a full refund confirmed for a remainder that grew because a sibling failed meanwhile, and pays the new remainder once confirmed', async () => {
    const h = harness({ steps: [{ outcome: 'refund', status: 'pending' }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-s', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    expect(unwrap(await previewStaffRefund(staff('tenant-a'), 'order-1', h.deps)).remainderCents).toBe(3099);
    h.provider.failRefund('re_1', 'expired_or_canceled_card');
    await h.dispatch(minutes(60 * 24 + 1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'failed' }]);

    expect(await h.refund('order-1', { requestKey: 'req-r', expectedAmountCents: 3099 })).toMatchObject({
      ok: false, error: { code: 'conflict', message: 'The refundable remainder is now 40.99 PLN; check the refund again before confirming it', details: { remainderCents: 4099 } },
    });
    expect(await refundRows('order-1')).toHaveLength(1);
    expect(unwrap(await h.refund('order-1', { requestKey: 'req-r', expectedAmountCents: 4099 })).refund).toMatchObject({ kind: 'remainder', amountCents: 4099 });
    await h.dispatch(minutes(60 * 24 + 2));
    expect(h.provider.created.map((created) => created.amountCents)).toStrictEqual([1000, 4099]);
    expect(h.providerTotal()).toBe(4099);
  });

  it('never pays the refund of a sibling that was marked failed while its lost provider refund was still pending', async () => {
    const h = harness();
    await database.db.insert(orderStaffRefunds).values({
      id: 'lost', tenantId: 'tenant-a', orderId: 'order-1', paymentIntentId: 'pi_order-1', amountCents: 1000, currency: 'PLN', kind: 'amount',
      requestKey: 'req-lost', idempotencyKey: 'staff-refund-lost', status: 'failed', requestedByUserId: 'staff', requestedByEmail: 'staff@example.com',
      createdAt: start, updatedAt: start,
    });
    h.provider.refundByHand({ ...handRefund(1000), refundId: 're_lost', status: 'pending', orderId: 'order-1', reason: 'staff', refundJobId: 'lost' });
    expect(unwrap(await h.refund('order-1', { requestKey: 'req-r', expectedAmountCents: 3099 })).refund).toMatchObject({ kind: 'remainder', amountCents: 3099 });
    await h.dispatch(minutes(1));
    h.provider.failRefund('re_lost', 'expired_or_canceled_card');

    await h.dispatch(minutes(60 * 24 + 1));
    await h.dispatch(minutes(60 * 24 + 2));
    await h.dispatch(minutes(60 * 24 * 7 + 1));
    expect(h.provider.created.map((created) => created.amountCents)).toStrictEqual([3099]);
    expect((await refundRows('order-1')).map((row) => [row.id, row.status])).toStrictEqual([['lost', 'failed'], ['refund-1', 'succeeded']]);
  });

  it('keeps a watched partial refund that must be issued after all as it is while another refund of the order waits, and checks again an hour later', async () => {
    const permissionMissing = refundFailure('permission_missing', 'The provided key does not have the required permissions', 'permission_denied');
    const h = harness({ steps: [{ outcome: 'refund' }, ...Array.from({ length: 30 }, () => ({ outcome: 'error' as const, error: permissionMissing }))] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    h.provider.refundByHand({ ...handRefund(4099), status: 'pending' });
    await h.dispatch(minutes(1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'submitted', providerRefundId: null }]);
    h.provider.failRefund('re_hand', 'expired_or_canceled_card');
    unwrap(await h.refund('order-1', { requestKey: 'req-2', amountCents: 500, expectedRemainderCents: 3099 }));
    await h.dispatch(minutes(2));

    await h.dispatch(minutes(60 * 24 + 1));
    const [watched, waiting] = await refundRows('order-1');
    expect(waiting).toMatchObject({ status: 'blocked_permission' });
    expect(watched).toMatchObject({ status: 'submitted', nextAttemptAt: minutes(60 * 25 + 1) });
    expect(watched?.lastError).toBe('waiting_for_other_refund');
    expect(h.provider.created).toStrictEqual([]);
    expect(h.logs.filter((line) => line.includes('settlement not saved'))).toStrictEqual([]);
  });

  it('waits for erasure before locking the order when releasing with only staff alerts', async () => {
    const h = harness();
    const tenantId = 'tenant-a';
    const orderId = 'order-1';
    const now = minutes(1);
    const { refund } = unwrap(await h.refund(orderId, { requestKey: 'lock-order', expectedAmountCents: 4099 }));
    const queue = createRefundJobQueue(database.db);
    const claimed = await queue.claimDue({ now, leaseMs: 60_000 });
    if (claimed === null || !('source' in claimed.lease)) throw new Error('The staff refund was not claimed');
    let announceLock: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { announceLock = resolve; });
    const holder = database.db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      announceLock();
      return vi.waitFor(async () => {
        const waiting = await tx.execute(sql`select exists (
          select 1 from pg_locks as taken
          where taken.pid = waiting.pid and taken.granted and taken.relation = 'orders'::regclass and taken.mode = 'RowShareLock'
        ) as "orderLock" from pg_locks as waiting
        where waiting.locktype = 'advisory' and not waiting.granted and pg_backend_pid() = any(pg_blocking_pids(waiting.pid))`);
        expect(waiting).toMatchObject({ rows: [{ orderLock: expect.any(Boolean) }] });
        return waiting;
      });
    });
    await Promise.race([held, holder]);
    const released = queue.release(tenantId, refund.id, claimed.lease, { status: 'failed', nextAttemptAt: null, now }, [{
      id: `order-refund-alert:${refund.id}:failed:1:0`, tenantId, to: 'owner@example.test', now, sourceApp: 'staff-refunds',
      owner: { memberId: null, contactId: null },
      payload: { kind: 'm2m-transactional', subject: 'Staff refund failed', html: '<p>Staff refund failed</p>', text: 'Staff refund failed' },
    }]);
    const [locks, settled] = await Promise.all([holder, released]);
    expect(locks).toMatchObject({ rows: [{ orderLock: false }] });
    expect(settled).toMatchObject({ id: refund.id, status: 'failed' });
    expect(await alertPayloads()).toMatchObject([{ alert: 'failed', sourceApp: 'staff-refunds' }]);
    expect(await buyerEmails()).toEqual([]);
  });

  it('renders the staff alert of a staff refund in each recipient\'s language and stores it in the shape every release renders', async () => {
    const h = harness({ steps: [{ outcome: 'error', error: stripeDeclined('Refund declined') }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1), {
      tenantAccess: { listStaffForTenant: async () => [
        { userId: 'owner', email: 'owner@acme.example.com', staffRole: 'owner' as const, language: 'en' as const },
        { userId: 'admin', email: 'admin@acme.example.com', staffRole: 'admin' as const, language: 'pl' as const },
      ] },
    });

    const rows = await database.db.select({ id: emailOutbox.id, to: emailOutbox.to, kind: emailOutbox.kind, sourceApp: emailOutbox.sourceApp, payload: emailOutbox.payload })
      .from(emailOutbox).orderBy(asc(emailOutbox.id));
    expect(rows.map((row) => [row.id, row.to, row.kind, row.sourceApp])).toStrictEqual([
      ['order-refund-alert:refund-1:failed:1:0', 'owner@acme.example.com', 'm2m-transactional', 'staff-refunds'],
      ['order-refund-alert:refund-1:failed:1:1', 'admin@acme.example.com', 'm2m-transactional', 'staff-refunds'],
    ]);
    const rendered = (language: string) => staffRefundAlertEmail(language, {
      tenantName: 'Acme', alert: 'failed', orderId: 'order-1', amountCents: 1000, currency: 'PLN', mayHaveRefunded: false, reason: null, restocked: false, removedFromPackingList: false,
      diagnostic: 'Refund declined', orderUrl: 'https://acme.example.com/panel/sales/order-1',
    });
    expect(rows.map((row) => row.payload)).toStrictEqual([{ kind: 'm2m-transactional', ...rendered('en') }, { kind: 'm2m-transactional', ...rendered('pl') }]);
    expect(rendered('pl').text).not.toBe(rendered('en').text);
    expect(textOf(rows[0]?.payload)).toBe('A staff member asked to refund PLN\u00a010.00 of order order-1.\nThe refund failed and is no longer retried. Nothing was refunded by this request. Refund PLN\u00a010.00 again from the order page by entering that amount as a partial refund, not the whole remainder, or refund at most PLN\u00a010.00 by hand in the Stripe Dashboard.\nLast error: Refund declined\nhttps://acme.example.com/panel/sales/order-1');
  });

  it('names in the staff alert the amount of a full refund the provider refused and says nothing was refunded', async () => {
    const h = harness({ steps: [{ outcome: 'error', error: stripeDeclined('Refund declined') }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 }));
    await h.dispatch(minutes(1));

    expect(await refundRows('order-1')).toMatchObject([{ status: 'failed', amountCents: 4099 }]);
    const [declined] = await alertPayloads();
    expect(declined).toMatchObject({ alert: 'failed', text: expect.stringContaining('A staff member asked to refund PLN\u00a040.99 of order order-1.') });
    expect(declined?.text).toContain('Nothing was refunded by this request.');
    expect(declined?.text).toContain('The goods returned to stock and the order taken off the packing list with this refund stay that way.');
    expect(declined?.text).toContain('Last error: Refund declined');
  });

  it('keeps an API key from a provider error out of the stored refund, the Studio view and the staff alert', async () => {
    const h = harness({ steps: [{ outcome: 'error', error: stripeDeclined('Invalid API Key provided: rk_live_51SYNTHETICmarker99 for charge ch_3Visible01') }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));

    const [stored] = await database.db.select({ lastError: orderStaffRefunds.lastError }).from(orderStaffRefunds);
    const detail = unwrap(await getOrder(staff('tenant-a'), 'order-1', { orders: createOrderRepository(database.db), staffRefunds: h.deps.staffRefunds }));
    const outbox = await database.db.select({ payload: emailOutbox.payload }).from(emailOutbox);
    expect(stored?.lastError).toContain('ch_3Visible01');
    expect(outbox).toHaveLength(1);
    for (const sink of [stored?.lastError, JSON.stringify(detail), JSON.stringify(outbox)]) expect(sink).not.toMatch(/rk_live_|SYNTHETICmarker/);
  });

  it('waits on a missing refund permission, refuses a second refund meanwhile and succeeds once the permission is granted', async () => {
    const permissionMissing = refundFailure('permission_missing', 'The provided key does not have the required permissions', 'permission_denied');
    const h = harness({ steps: [{ outcome: 'error', error: permissionMissing }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));

    expect(await refundRows('order-1')).toMatchObject([{ status: 'blocked_permission', nextAttemptAt: minutes(61) }]);
    expect(await alertPayloads()).toMatchObject([{ alert: 'blocked_permission', text: expect.stringContaining('A staff member asked to refund PLN\u00a010.00 of order order-1.') }]);
    const blockedDetail = unwrap(await getOrder(staff('tenant-a'), 'order-1', { orders: createOrderRepository(database.db), staffRefunds: h.deps.staffRefunds }));
    expect(blockedDetail.staffRefunds).toMatchObject([{ status: 'blocked_permission', permissionBlockedAt: minutes(1) }]);
    expect(await h.refund('order-1', { requestKey: 'req-2', amountCents: 500, expectedRemainderCents: 3099 })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await buyerEmails()).toStrictEqual([]);

    await h.dispatch(minutes(61));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'succeeded', permissionBlockedAt: null, keyGeneration: 1 }]);
    expect(h.providerTotal()).toBe(1000);
    expect(await buyerEmails()).toHaveLength(1);
  });

  it('returns tracked goods to stock, takes the order off the packing list and puts it back with ship anyway', async () => {
    const h = harness();
    await database.db.insert(productStock).values({ tenantId: 'tenant-a', productId: 'book', onHand: 3, reserved: 0, updatedAt: start });
    await database.db.insert(stockEvents).values({ tenantId: 'tenant-a', productId: 'book', type: 'committed', quantity: -2, reference: { orderId: 'order-1', checkoutSnapshotId: 'snap-1' }, occurredAt: start });
    expect(unwrap(await previewStaffRefund(staff('tenant-a'), 'order-1', h.deps))).toMatchObject({
      refundable: true, paidCents: 4099, remainderCents: 4099, remainderSource: 'provider', returnableStock: [{ productId: 'book', quantity: 2 }],
      onPackingList: true, hasShipment: false, fullRefundOptions: { restockDefault: true, removeFromPackingListDefault: true },
    });

    unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 }));
    expect((await database.db.select().from(productStock).where(eq(productStock.productId, 'book')))[0]?.onHand).toBe(5);
    expect(await database.db.select({ quantity: stockEvents.quantity, reference: stockEvents.reference, actorUserId: stockEvents.actorUserId }).from(stockEvents).where(eq(stockEvents.type, 'returned')))
      .toStrictEqual([{ quantity: 2, reference: { orderId: 'order-1', reason: 'staff_refund' }, actorUserId: 'staff-tenant-a' }]);
    expect(await fulfilmentOf('order-1')).toBeNull();
    expect(unwrap(await previewStaffRefund(staff('tenant-a'), 'order-1', h.deps)).returnableStock).toStrictEqual([]);

    await h.dispatch(minutes(1));
    await database.db.update(orders).set({ status: 'refunded' }).where(eq(orders.id, 'order-1'));
    expect(await shipRefundedOrderAnyway(staff('tenant-b'), 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await shipRefundedOrderAnyway(staff('tenant-a'), 'order-1', h.deps)).toMatchObject({ ok: true, value: { fulfilmentStatus: 'to_pack', status: 'refunded' } });
    expect((await database.db.select().from(productStock).where(eq(productStock.productId, 'book')))[0]?.onHand).toBe(3);
    expect(await database.db.select({ quantity: stockEvents.quantity, reference: stockEvents.reference, actorUserId: stockEvents.actorUserId }).from(stockEvents).where(eq(stockEvents.type, 'adjusted')))
      .toStrictEqual([{ quantity: -2, reference: { orderId: 'order-1', reason: 'staff_refund_ship_anyway' }, actorUserId: 'staff-tenant-a' }]);
    expect(await shipRefundedOrderAnyway(staff('tenant-a'), 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect((await database.db.select().from(productStock).where(eq(productStock.productId, 'book')))[0]?.onHand).toBe(3);
  });

  it.each([
    ['direct', { ...shipping, carrier: 'dpd' }, false],
    ['Furgonetka', { ...shipping, carrier: 'furgonetka', furgonetka: { serviceId: 102, companyId: 101, carrierCode: 'dpd', carrierLabel: 'DPD' } }, true],
  ] as const satisfies readonly (readonly [string, OrderShipping, boolean])[])('preserves the refund and applies ship anyway stock changes only for supported %s DPD delivery', async (_label, storedShipping, canShip) => {
    const h = harness();
    await database.db.update(orders).set({ shipping: storedShipping }).where(eq(orders.id, 'order-1'));
    await database.db.insert(productStock).values({ tenantId: 'tenant-a', productId: 'book', onHand: 3, reserved: 0, updatedAt: start });
    await database.db.insert(stockEvents).values({ tenantId: 'tenant-a', productId: 'book', type: 'committed', quantity: -2, reference: { orderId: 'order-1', checkoutSnapshotId: 'snap-1' }, occurredAt: start });
    expect(unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 })).refund)
      .toMatchObject({ restocked: true, removedFromPackingList: true });
    const stockOnHand = async () => (await database.db.select().from(productStock).where(eq(productStock.productId, 'book')))[0]?.onHand;
    expect(await stockOnHand()).toBe(5);
    expect(await fulfilmentOf('order-1')).toBeNull();

    const result = await h.deps.staffRefunds.shipAnyway('tenant-a', 'order-1', { actorUserId: 'staff-tenant-a', now: start });
    expect(result).toMatchObject(canShip ? { ok: true, value: { fulfilmentStatus: 'to_pack' } } : {
      ok: false, error: { code: 'validation', message: 'DPD delivery is read-only' },
    });
    expect(await stockOnHand()).toBe(canShip ? 3 : 5);
    expect(await fulfilmentOf('order-1')).toBe(canShip ? 'to_pack' : null);
    expect(await database.db.select().from(stockEvents).where(eq(stockEvents.type, 'adjusted'))).toHaveLength(canShip ? 1 : 0);
  });

  it('refuses ship anyway while fewer units are on hand than the refund returned to stock and keeps the order off the packing list', async () => {
    const h = harness();
    await database.db.insert(productStock).values({ tenantId: 'tenant-a', productId: 'book', onHand: 0, reserved: 0, updatedAt: start });
    await database.db.insert(stockEvents).values({ tenantId: 'tenant-a', productId: 'book', type: 'committed', quantity: -2, reference: { orderId: 'order-1', checkoutSnapshotId: 'snap-1' }, occurredAt: start });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 }));
    await database.db.update(productStock).set({ onHand: 1 }).where(eq(productStock.productId, 'book'));

    expect(await shipRefundedOrderAnyway(staff('tenant-a'), 'order-1', h.deps)).toMatchObject({
      ok: false, error: { code: 'conflict', message: 'The refund returned units of Book to stock and fewer are on hand and not reserved by other checkouts now; adjust the stock before shipping the order' },
    });
    expect(await fulfilmentOf('order-1')).toBeNull();
    expect((await database.db.select().from(productStock).where(eq(productStock.productId, 'book')))[0]?.onHand).toBe(1);
  });

  it('refuses ship anyway when another checkout reserved the units the refund returned to stock and leaves the stock alone', async () => {
    const h = harness();
    await database.db.insert(productStock).values({ tenantId: 'tenant-a', productId: 'book', onHand: 0, reserved: 0, updatedAt: start });
    await database.db.insert(stockEvents).values({ tenantId: 'tenant-a', productId: 'book', type: 'committed', quantity: -1, reference: { orderId: 'order-1', checkoutSnapshotId: 'snap-1' }, occurredAt: start });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 }));
    await database.db.update(productStock).set({ reserved: 1 }).where(eq(productStock.productId, 'book'));

    expect(await shipRefundedOrderAnyway(staff('tenant-a'), 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringContaining('units of Book') } });
    expect(await fulfilmentOf('order-1')).toBeNull();
    expect(await database.db.select({ onHand: productStock.onHand, reserved: productStock.reserved }).from(productStock)).toStrictEqual([{ onHand: 1, reserved: 1 }]);
  });

  it('refunds no more than a typed amount equal to the remainder when a dashboard refund fails before it is issued, and offers the full refund choices with it', async () => {
    const h = harness();
    h.provider.refundByHand({ ...handRefund(1000), status: 'pending' });
    expect(unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 3099, expectedRemainderCents: 3099 })).refund)
      .toMatchObject({ kind: 'amount', amountCents: 3099, restocked: true, removedFromPackingList: true });
    expect(await fulfilmentOf('order-1')).toBeNull();
    h.provider.failRefund('re_hand', 'expired_or_canceled_card');

    await h.dispatch(minutes(1));
    expect(h.provider.created.map((created) => created.amountCents)).toStrictEqual([3099]);
  });

  it('refuses a note holding a NUL as a validation error and saves nothing', async () => {
    const h = harness();
    expect(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, reason: 'damaged\u0000cover' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await refundRows('order-1')).toStrictEqual([]);
  });

  it('treats a carrier shipment whose create call started without a provider id yet as a possibly bought label', async () => {
    const h = harness();
    await database.db.insert(orderShipments).values({
      id: 'shipment-1', tenantId: 'tenant-a', orderId: 'order-1', provider: 'inpost_shipx', environment: 'sandbox', organizationId: 'org-1',
      providerShipmentId: null, status: 'unknown', createAttemptedAt: start, createdAt: start, updatedAt: start,
    });

    expect(unwrap(await previewStaffRefund(staff('tenant-a'), 'order-1', h.deps))).toMatchObject({
      hasShipment: true, fullRefundOptions: { restockDefault: false, removeFromPackingListDefault: false },
    });
    expect(unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 })).refund).toMatchObject({ restocked: false, removedFromPackingList: false });
    expect(await fulfilmentOf('order-1')).toBe('to_pack');
  });

  it('counts a carrier claim taken after the preview, before ShipX was called, as a possible label and refuses the refund confirmed without it', async () => {
    const h = harness();
    const shown = unwrap(await previewStaffRefund(staff('tenant-a'), 'order-1', h.deps));
    expect(await createShipxShipmentRepository(database.db).acquire('tenant-a', { ...carrierClaim, now: minutes(1) })).toMatchObject({ kind: 'acquired' });

    expect(await h.refund('order-1', {
      requestKey: 'req-1', expectedAmountCents: 4099, expectedShipmentState: { onPackingList: shown.onPackingList, hasShipmentOrLabel: shown.hasShipment },
    })).toMatchObject({ ok: false, error: { code: 'conflict', details: { shipmentState: { onPackingList: true, hasShipmentOrLabel: true } } } });
    expect(await refundRows('order-1')).toStrictEqual([]);
    expect(await fulfilmentOf('order-1')).toBe('to_pack');
  });

  it('makes a carrier claim wait for a staff refund holding the order and then refuses it, so ShipX is never called for an order taken off the packing list', async () => {
    const h = harness();
    const holder = new pg.Client({ connectionString: database.url, connectionTimeoutMillis: 2_000 });
    const observer = new pg.Client({ connectionString: database.url, connectionTimeoutMillis: 2_000, query_timeout: 2_000 });
    const refundClient = new pg.Client({ connectionString: database.url, connectionTimeoutMillis: 2_000, statement_timeout: 10_000 });
    const claimClient = new pg.Client({ connectionString: database.url, connectionTimeoutMillis: 2_000, statement_timeout: 10_000 });
    const running: Promise<unknown>[] = [];
    const waitForLock = async (client: pg.Client, message: string, event?: string) => {
      const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const pid = rows[0]?.pid;
      expect(pid, 'Worker backend PID').toBeDefined();
      return async () => {
        await expect.poll(async () => {
          const { rows: waiting } = await observer.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock' AND ($2::text IS NULL OR wait_event = $2)",
            [pid, event ?? null],
          );
          return waiting[0]?.count === 1;
        }, { timeout: 2_000, interval: 25, message }).toBe(true);
      };
    };
    try {
      await holder.connect();
      await observer.connect();
      await refundClient.connect();
      await claimClient.connect();
      const refundWaits = await waitForLock(refundClient, 'Refund did not reach the advisory lock', 'advisory');
      const claimWaits = await waitForLock(claimClient, 'Shipment claim did not wait for the refund');
      await holder.query('CREATE FUNCTION pause_staff_refund_insert() RETURNS trigger AS $$ BEGIN PERFORM pg_advisory_xact_lock(4242); RETURN NEW; END $$ LANGUAGE plpgsql');
      await holder.query('CREATE TRIGGER pause_staff_refund_insert BEFORE INSERT ON order_staff_refunds FOR EACH ROW EXECUTE FUNCTION pause_staff_refund_insert()');
      await holder.query('SELECT pg_advisory_lock(4242)');
      const staffRefunds = createOrderStaffRefundRepository(drizzle(refundClient, { schema }));
      const requested = createStaffRefund(staff('tenant-a'), 'order-1', { requestKey: 'req-1', expectedAmountCents: 4099 }, { ...h.deps, staffRefunds });
      running.push(Promise.allSettled([requested]));
      await refundWaits();
      const claimed = createShipxShipmentRepository(drizzle(claimClient, { schema })).acquire('tenant-a', { ...carrierClaim, now: minutes(1) });
      running.push(Promise.allSettled([claimed]));
      await claimWaits();
      await holder.query('SELECT pg_advisory_unlock(4242)');

      expect(unwrap(await requested).refund).toMatchObject({ restocked: true, removedFromPackingList: true });
      expect(await claimed).toStrictEqual({ kind: 'order_changed' });
      expect(await database.db.select().from(orderShipments)).toStrictEqual([]);
      expect(await fulfilmentOf('order-1')).toBeNull();
    } finally {
      try {
        if (running.length > 0) await holder.query('SELECT pg_advisory_unlock_all()');
        await Promise.all(running);
        await database.db.execute(sql`DROP TRIGGER IF EXISTS pause_staff_refund_insert ON order_staff_refunds`);
        await database.db.execute(sql`DROP FUNCTION IF EXISTS pause_staff_refund_insert()`);
      } finally {
        await Promise.all([holder.end(), observer.end(), refundClient.end(), claimClient.end()]);
      }
    }
  });

  it('refuses a refund confirmed for a packing and label state that changed since the preview, naming the new state, and changes nothing', async () => {
    const h = harness();
    const shown = unwrap(await previewStaffRefund(staff('tenant-a'), 'order-1', h.deps));
    expect(shown).toMatchObject({ onPackingList: true, hasShipment: false, fullRefundOptions: { restockDefault: true, removeFromPackingListDefault: true } });
    await database.db.insert(orderShipments).values({
      id: 'shipment-1', tenantId: 'tenant-a', orderId: 'order-1', provider: 'inpost_shipx', environment: 'sandbox', organizationId: 'org-1',
      providerShipmentId: 'shipx-1', status: 'confirmed', boughtAt: minutes(1), createAttemptedAt: minutes(1), createdAt: minutes(1), updatedAt: minutes(1),
    });

    expect(await h.refund('order-1', {
      requestKey: 'req-1', expectedAmountCents: 4099, restock: true, removeFromPackingList: true,
      expectedShipmentState: { onPackingList: shown.onPackingList, hasShipmentOrLabel: shown.hasShipment },
    })).toMatchObject({ ok: false, error: { code: 'conflict', details: { shipmentState: { onPackingList: true, hasShipmentOrLabel: true } } } });
    expect(await refundRows('order-1')).toStrictEqual([]);
    expect(await fulfilmentOf('order-1')).toBe('to_pack');

    const fresh = unwrap(await previewStaffRefund(staff('tenant-a'), 'order-1', h.deps));
    expect(unwrap(await h.refund('order-1', {
      requestKey: 'req-1', expectedAmountCents: 4099, expectedShipmentState: { onPackingList: fresh.onPackingList, hasShipmentOrLabel: fresh.hasShipment },
    })).refund).toMatchObject({ restocked: false, removedFromPackingList: false });
  });

  it('keeps stock and the packing list for a partial refund and refuses to restock with one', async () => {
    const h = harness();
    expect(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099, restock: true })).toMatchObject({ ok: false, error: { code: 'validation' } });
    unwrap(await h.refund('order-1', { requestKey: 'req-2', amountCents: 1000, expectedRemainderCents: 4099 }));
    expect(await fulfilmentOf('order-1')).toBe('to_pack');
  });

  it('claims a sold-out refund job before a staff refund due at the same instant', async () => {
    const h = harness();
    await insertOrder('order-sold-out', { cancelReason: 'out_of_stock' });
    await database.db.insert(orderRefundJobs).values(outOfStockRefundJob(
      { id: 'order-sold-out', tenantId: 'tenant-a', amountCents: 4099, currency: 'PLN', providerObjectIds: { paymentIntent: 'pi_order-sold-out' } },
      { id: 'zz-job', now: start },
    ));
    unwrap(await h.refund('order-1', { requestKey: 'req-1', expectedAmountCents: 4099 }));
    const queue = createRefundJobQueue(database.db);

    expect(await queue.countDue({ now: start })).toBe(2);
    const first = await queue.claimDue({ now: start, leaseMs: 600_000 });
    const second = await queue.claimDue({ now: start, leaseMs: 600_000 });
    expect([first?.job.id, second?.job.id]).toStrictEqual(['zz-job', 'refund-1']);
    expect(second?.lease).toStrictEqual({ status: 'running', lockedAt: start, source: 'staff' });
    expect(await queue.claimDue({ now: start, leaseMs: 600_000 })).toBeNull();
  });

  it('refuses another workspace, an admin without a verified e-mail, a member and a machine key', async () => {
    const h = harness();
    expect(await h.refund('order-1', { requestKey: 'req-1' }, staff('tenant-b'))).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await h.refund('order-1', { requestKey: 'req-1' }, staff('tenant-a', { staffRole: 'admin', emailVerified: false }))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await h.refund('order-1', { requestKey: 'req-1' }, staff('tenant-a', { staffRole: null, memberId: 'member-a' }))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await h.refund('order-1', { requestKey: 'req-1' }, { ...staff('tenant-a'), machineActor: { kind: 'shop_management_key', apiKeyId: 'key-1', mode: 'direct' } }))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await refundRows('order-1')).toStrictEqual([]);
  });

  it('makes a waiting staff refund due at once when the charge is refunded and logs its changes on the order feed', async () => {
    const h = harness({ steps: [{ outcome: 'error', error: refundFailure('transient', 'Stripe is unavailable') }] });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    expect(await refundRows('order-1')).toMatchObject([{ status: 'pending', nextAttemptAt: minutes(2) }]);

    expect(await h.deps.staffRefunds.noteChargeRefunded('tenant-b', 'order-1', minutes(1))).toStrictEqual([]);
    expect(await h.deps.staffRefunds.noteChargeRefunded('tenant-a', 'order-1', minutes(1))).toMatchObject([{ status: 'pending', nextAttemptAt: minutes(1) }]);
    const [changes] = await database.db.select({ count: sql<number>`count(*)::int` }).from(orderChanges)
      .where(and(eq(orderChanges.tenantId, 'tenant-a'), eq(orderChanges.orderId, 'order-1')));
    expect(changes?.count).toBeGreaterThanOrEqual(3);
  });

  it('shows the most recent unsettled staff refund on the Studio orders list in its own field and leaves the sold-out refund field and machine keys alone', async () => {
    const h = harness();
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    const listDeps = { orders: createOrderRepository(database.db), staffRefunds: h.deps.staffRefunds };
    const listed = unwrap(await listOrders(staff('tenant-a'), {}, listDeps));
    expect(listed.orders.map((order) => [order.id, order.staffRefundStatus, order.staffRefundAmountCents, order.refundJobStatus])).toStrictEqual([['order-1', 'pending', 1000, undefined]]);
    const machineKey: Ctx = { ...staff('tenant-a'), machineActor: { kind: 'shop_management_key', apiKeyId: 'key-1', mode: 'direct' } };
    const machineListed = unwrap(await listOrders(machineKey, {}, listDeps));
    expect(machineListed.orders.map((order) => [order.id, order.staffRefundStatus, order.staffRefundAmountCents, order.refundJobStatus])).toStrictEqual([['order-1', undefined, undefined, undefined]]);
    expect((await createOrderRepository(database.db).list('tenant-a', { page: 1, pageSize: 10 })).orders[0]?.refundJobStatus).toBeUndefined();
    await h.dispatch(minutes(1));
    const settled = unwrap(await listOrders(staff('tenant-a'), {}, listDeps));
    expect(settled.orders.map((order) => [order.id, order.staffRefundStatus])).toStrictEqual([['order-1', undefined]]);
  });

  it('exports only refunds that reached the provider, never the whole amount of an order marked refunded or a refund only requested', async () => {
    const h = harness();
    await insertOrder('order-2', { status: 'refunded', createdAt: minutes(-1) });
    await insertOrder('order-3', { createdAt: minutes(-2) });
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    unwrap(await h.refund('order-3', { requestKey: 'req-3', amountCents: 500, expectedRemainderCents: 4099 }));
    const exportDeps = { orders: createOrderRepository(database.db), staffRefunds: h.deps.staffRefunds };

    const [header = '', ...lines] = unwrap(await exportOrders(staff('tenant-a'), { format: 'csv' }, exportDeps)).content.split('\n');
    expect(header.split(',').at(-2)).toBe('refunded_amount');
    expect(lines.map((line) => line.split(',').at(-2))).toStrictEqual(['"1000"', '"0"', '"0"']);
    const json: unknown = JSON.parse(unwrap(await exportOrders(staff('tenant-a'), { format: 'json' }, exportDeps)).content);
    expect(json).toMatchObject([{ id: 'order-1', refundedCents: 1000 }, { id: 'order-2', refundedCents: 0 }, { id: 'order-3', refundedCents: 0 }]);
  });

  it('adds the amount of a sold-out refund the provider accepted to the export before charge.refunded marks the order refunded, but not of one with no refund of its own', async () => {
    const h = harness();
    await insertOrder('order-sold-out', { cancelReason: 'out_of_stock', createdAt: minutes(-1) });
    await database.db.insert(orderRefundJobs).values({
      ...outOfStockRefundJob(
        { id: 'order-sold-out', tenantId: 'tenant-a', amountCents: 4099, currency: 'PLN', providerObjectIds: { paymentIntent: 'pi_order-sold-out' } },
        { id: 'sold-out-job', now: start },
      ),
      status: 'succeeded',
      providerRefundId: 're_sold_out',
    });
    await insertOrder('order-sold-out-outside', { cancelReason: 'out_of_stock', createdAt: minutes(-2) });
    await database.db.insert(orderRefundJobs).values({
      ...outOfStockRefundJob(
        { id: 'order-sold-out-outside', tenantId: 'tenant-a', amountCents: 4099, currency: 'PLN', providerObjectIds: { paymentIntent: 'pi_order-sold-out-outside' } },
        { id: 'sold-out-job-outside', now: start },
      ),
      status: 'submitted',
    });
    const exportDeps = { orders: createOrderRepository(database.db), staffRefunds: h.deps.staffRefunds };

    expect(await h.deps.staffRefunds.refundedCentsByOrder('tenant-a', ['order-1', 'order-sold-out', 'order-sold-out-outside'])).toStrictEqual(new Map([['order-sold-out', 4099]]));
    const json: unknown = JSON.parse(unwrap(await exportOrders(staff('tenant-a'), { format: 'json' }, exportDeps)).content);
    expect(json).toMatchObject([{ id: 'order-1', refundedCents: 0 }, { id: 'order-sold-out', status: 'paid', refundedCents: 4099 }, { id: 'order-sold-out-outside', refundedCents: 0 }]);
  });

  it('sums refunded staff refunds for more order ids than one statement can bind', async () => {
    const h = harness();
    unwrap(await h.refund('order-1', { requestKey: 'req-1', amountCents: 1000, expectedRemainderCents: 4099 }));
    await h.dispatch(minutes(1));
    const orderIds = [...Array.from({ length: 66_000 }, (_value, index) => `order-x-${String(index)}`), 'order-1'];

    expect(await h.deps.staffRefunds.refundedCentsByOrder('tenant-a', orderIds)).toStrictEqual(new Map([['order-1', 1000]]));
  });
});
