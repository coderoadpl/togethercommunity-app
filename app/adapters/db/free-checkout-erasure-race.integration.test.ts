import { and, eq, ne } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { appError, DELETED_MEMBER_DISPLAY, err, FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS, memberTombstone, ok, type FreeCheckoutEvent } from '#core/domain/index.js';
import {
  dispatchFreeCheckoutFulfilments,
  FREE_CHECKOUT_FULFILMENT_CLOSED,
  fulfilFreeCheckout,
  fulfillStripeWebhook,
  type DispatchFreeCheckoutFulfilmentsDeps,
  type FreeCheckoutFulfilmentRepository,
  type PaymentTransactionPort,
} from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyBaseUrl, legacyProducts, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';

import { createCheckoutSnapshotRepository } from './checkout-snapshots.js';
import type { Db } from './client.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { createFreeCheckoutFulfilmentRepository } from './free-checkout-fulfilments.js';
import { createPaymentTransactionPort } from './payment-transaction.js';
import {
  createCheckoutConsentCaptureRepository,
  createMemberErasureRepository,
  createMemberRepository,
  createOrderRepository,
  createPaymentRefundRepository,
  createProcessedPaymentEventRepository,
  createProductGrantRepository,
} from './repositories.js';
import {
  autoInvoiceJobs, checkoutConsentCaptures, consents, emailEvents, emailOutbox, freeCheckoutFulfilments, marketingContacts, metaCapiOutbox, memberEvents, members, orders, processedPaymentEvents, productGrants, productPrices, products, tenants, user,
} from './schema.js';
import { createStockRepository } from './stock.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const tenantId = legacyTenant.id;
const buyerEmail = 'erased-buyer@example.com';
const memberId = 'member-erased-buyer';
const openedAt = '2026-12-22T10:00:00.000Z';
const leaseMs = 5 * 60_000;
const afterLease = '2026-12-22T10:06:00.000Z';
const erasedAt = '2026-12-22T10:05:00.000Z';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let observer: pg.Client;

const freeEvent: FreeCheckoutEvent = {
  id: 'event_free_capture-race',
  type: 'checkout.session.completed',
  objectId: 'free_capture-race',
  checkoutSession: {
    email: buyerEmail,
    paymentStatus: 'no_payment_required',
    subscriptionId: null,
    paymentIntentId: null,
    invoiceId: null,
    amountTotalCents: 0,
    discountTotalCents: 0,
    metadata: {
      tenantId,
      productId: 'free-course',
      priceId: null,
      memberEmail: buyerEmail,
      language: 'en',
      checkoutConsentCaptureId: 'capture-race',
      couponCheckoutSessionId: null,
      checkoutSnapshotId: null,
      salesLinkId: null,
    },
  },
};

const erase = (db: Db = database.db) => createMemberErasureRepository(db, { compute: (_, value) => value }).pseudonymize(tenantId, {
  memberId,
  deletedAt: erasedAt,
  tombstoneEmail: memberTombstone(memberId).email,
  severedUserId: memberTombstone(memberId).userId,
  postAuthorDisplay: DELETED_MEMBER_DISPLAY,
});

const lockWaiters = async (): Promise<number> => {
  const waiting = await observer.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
  );
  return waiting.rows[0]?.count ?? 0;
};

const waitForLockWaiters = async (count: number) => {
  while (await lockWaiters() < count);
};

const waitsForLock = async (operation: Promise<unknown>): Promise<boolean> => {
  let settled = false;
  const markSettled = () => { settled = true; };
  void operation.then(markSettled, markSettled);
  for (;;) {
    if (settled) return false;
    if (await lockWaiters() > 0) return true;
  }
};

const setup = (options: { paymentTransaction?: PaymentTransactionPort; intents?: FreeCheckoutFulfilmentRepository; now?: string } = {}) => {
  const h = createLegacyCheckoutHarness({ stock: createStockRepository(database.db), checkoutSnapshots: createCheckoutSnapshotRepository(database.db) });
  Object.assign(h.webhookDeps, {
    checkoutConsentCaptures: createCheckoutConsentCaptureRepository(database.db),
    paymentTransaction: options.paymentTransaction ?? createPaymentTransactionPort(database.db),
    processedPaymentEvents: createProcessedPaymentEventRepository(database.db),
    paymentRefunds: createPaymentRefundRepository(database.db),
    members: createMemberRepository(database.db),
    grants: createProductGrantRepository(database.db),
    orders: createOrderRepository(database.db),
    emailOutbox: createEmailOutboxRepository(database.db),
  });
  const now = options.now ?? afterLease;
  const deps: DispatchFreeCheckoutFulfilmentsDeps = {
    freeCheckoutFulfilments: options.intents ?? createFreeCheckoutFulfilmentRepository(database.db),
    stock: createStockRepository(database.db),
    tenants: { findById: async (id) => id === tenantId ? legacyTenant : null },
    clock: { nowIso: () => now },
    logger: { warn: () => undefined, error: () => undefined },
    fulfil: (tenant, event) => fulfillStripeWebhook(tenant, event, h.webhookDeps, 'simulated'),
  };
  return deps;
};

const buyerState = async () => ({
  liveMembers: await database.db.select({ id: members.id }).from(members)
    .where(and(eq(members.tenantId, tenantId), eq(members.email, buyerEmail))),
  activeGrants: (await database.db.select({ expiresAt: productGrants.expiresAt }).from(productGrants).where(eq(productGrants.tenantId, tenantId)))
    .filter((grant) => grant.expiresAt === null || Date.parse(grant.expiresAt) > Date.parse(erasedAt)),
  memberIds: (await database.db.select({ id: members.id }).from(members).where(eq(members.tenantId, tenantId))).map((row) => row.id),
  intent: (await database.db.select({ status: freeCheckoutFulfilments.status, lastError: freeCheckoutFulfilments.lastError, event: freeCheckoutFulfilments.event })
    .from(freeCheckoutFulfilments).where(eq(freeCheckoutFulfilments.eventId, freeEvent.id)))[0],
  processedEvents: await database.db.select({ id: processedPaymentEvents.id }).from(processedPaymentEvents).where(ne(processedPaymentEvents.id, '')),
});

const expectErasedBuyerWithoutAccess = async () => {
  const state = await buyerState();
  expect(state.liveMembers).toEqual([]);
  expect(state.activeGrants).toEqual([]);
  expect(state.memberIds).toEqual([memberId]);
  expect(state.intent).toMatchObject({
    status: 'failed',
    lastError: 'member_erased',
    event: { checkoutSession: { email: null, metadata: { memberEmail: null } } },
  });
  return state;
};

beforeAll(async () => {
  database = await createTestDatabase('together_free_checkout_erasure_race', baseDatabaseUrl);
  observer = new pg.Client({ connectionString: database.url });
  await observer.connect();
  await database.db.insert(tenants).values({ id: tenantId, slug: legacyTenant.slug, name: legacyTenant.name, createdAt: '2026-11-01T09:00:00.000Z' });
  const course = legacyProducts.find((product) => product.id === 'course-1');
  if (course === undefined) throw new Error('Course fixture missing');
  await database.db.insert(products).values({
    id: 'free-course', tenantId, type: 'course', slug: 'free-course', title: 'Free Course', description: course.description,
    priceCents: 0, currency: course.currency, published: true, deliveryMethod: 'pickup', vatRate: 23, createdAt: course.createdAt,
  });
  await database.db.insert(productPrices).values({
    id: 'price-free-course', tenantId, productId: 'free-course', kind: 'one_time', interval: null,
    amountCents: 0, currency: course.currency, active: true, createdAt: course.createdAt,
  });
}, 60_000);
afterAll(async () => {
  await observer?.end();
  await database?.close();
});
beforeEach(async () => {
  for (const table of [autoInvoiceJobs, metaCapiOutbox, consents, checkoutConsentCaptures, emailEvents, emailOutbox, productGrants, processedPaymentEvents, orders, freeCheckoutFulfilments, memberEvents, marketingContacts, members, user]) {
    await database.db.delete(table);
  }
  await database.db.insert(user).values({ id: 'user-erased-buyer', name: 'Buyer', email: buyerEmail, emailVerified: true });
  await database.db.insert(members).values({ id: memberId, tenantId, userId: 'user-erased-buyer', email: buyerEmail, createdAt: '2026-11-01T09:00:00.000Z' });
  await createCheckoutConsentCaptureRepository(database.db).create(tenantId, {
    id: 'capture-race', createdAt: openedAt,
    capture: {
      termsAccepted: true, termsUrl: `${legacyBaseUrl}/terms`, privacyUrl: `${legacyBaseUrl}/privacy`,
      selectedDefinitionIds: [], attachedDefinitionIds: [], collectedAt: openedAt, confirmationBaseUrl: `${legacyBaseUrl}/marketing/confirm`,
    },
  });
});
afterEach(async () => {
  await database.db.delete(freeCheckoutFulfilments);
});

describe('zero-value checkout fulfilment racing member erasure', () => {
  it('fulfils the zero-value checkout for a member who was not erased', async () => {
    const deps = setup({ now: openedAt });
    expect(await fulfilFreeCheckout(legacyTenant, freeEvent, deps)).toEqual(ok('completed'));
    const state = await buyerState();
    expect(state.liveMembers).toEqual([{ id: memberId }]);
    expect(state.activeGrants).toHaveLength(1);
  });

  it('claim, erase, fulfil: refuses the claimed redelivery and leaves no member and no grant', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    expect(await repository.open(tenantId, { event: freeEvent, now: openedAt, leaseMs })).not.toBeNull();
    const intents: FreeCheckoutFulfilmentRepository = {
      ...repository,
      claimDue: async (input) => {
        const claim = await repository.claimDue(input);
        if (claim !== null) expect(await erase()).not.toBeNull();
        return claim;
      },
    };
    expect(await dispatchFreeCheckoutFulfilments(setup({ intents }))).toEqual(ok({ processedCount: 1, outcomes: { failed: 1 } }));
    const state = await expectErasedBuyerWithoutAccess();
    expect(state.processedEvents).toEqual([]);
  });

  it('erase, claim, fulfil: never claims the closed intent for redelivery', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    expect(await repository.open(tenantId, { event: freeEvent, now: openedAt, leaseMs })).not.toBeNull();
    expect(await erase()).not.toBeNull();
    expect(await dispatchFreeCheckoutFulfilments(setup())).toEqual(ok({ processedCount: 0, outcomes: {} }));
    await expectErasedBuyerWithoutAccess();
  });

  it('open, erase, fulfil: refuses the inline fulfilment of an intent erasure closed', async () => {
    const deps = setup({ now: openedAt });
    const fulfil = deps.fulfil;
    deps.fulfil = async (tenant, event) => {
      expect(await erase()).not.toBeNull();
      return fulfil(tenant, event);
    };
    expect(await fulfilFreeCheckout(legacyTenant, freeEvent, deps)).toEqual(err(appError('conflict', FREE_CHECKOUT_FULFILMENT_CLOSED)));
    const state = await expectErasedBuyerWithoutAccess();
    expect(state.processedEvents).toEqual([]);
  });

  it('erase after a closed intent: a replayed event is refused under the erasure lock', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    expect(await repository.open(tenantId, { event: freeEvent, now: openedAt, leaseMs })).not.toBeNull();
    expect(await erase()).not.toBeNull();
    const deps = setup();
    expect(await deps.fulfil(legacyTenant, freeEvent)).toEqual(err(appError('conflict', FREE_CHECKOUT_FULFILMENT_CLOSED)));
    await expectErasedBuyerWithoutAccess();
  });

  it('erase, open, fulfil: with no row to close at erasure, the later checkout is fulfilled as a new purchase by a new member', async () => {
    expect(await erase()).not.toBeNull();
    expect(await fulfilFreeCheckout(legacyTenant, freeEvent, setup({ now: openedAt }))).toEqual(ok('completed'));
    const state = await buyerState();
    expect(state.liveMembers).toHaveLength(1);
    expect(state.liveMembers[0]?.id).not.toBe(memberId);
    expect(state.memberIds.toSorted()).toEqual([memberId, state.liveMembers[0]?.id].toSorted());
    expect(state.activeGrants).toHaveLength(1);
    expect(state.intent).toMatchObject({ status: 'completed', lastError: null });
  });

  it('fulfil holding the lock, erase waiting: erasure runs after the commit and removes the access it granted', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    expect(await repository.open(tenantId, { event: freeEvent, now: openedAt, leaseMs })).not.toBeNull();
    const real = createPaymentTransactionPort(database.db);
    let erasure: ReturnType<typeof erase> | null = null;
    const paymentTransaction: PaymentTransactionPort = {
      run: (operation, lockTenantId) => real.run(async (transaction) => {
        const result = await operation(transaction);
        if (erasure === null && result.ok) {
          erasure = erase();
          await waitForLockWaiters(1);
          expect((await buyerState()).liveMembers).toEqual([{ id: memberId }]);
        }
        return result;
      }, lockTenantId),
    };
    const intents: FreeCheckoutFulfilmentRepository = {
      ...repository,
      settle: async (...input) => {
        expect(await erasure).not.toBeNull();
        return repository.settle(...input);
      },
    };
    expect(await dispatchFreeCheckoutFulfilments(setup({ paymentTransaction, intents }))).toMatchObject({ ok: true, value: { processedCount: 1 } });
    await expectErasedBuyerWithoutAccess();
    expect(await dispatchFreeCheckoutFulfilments(setup())).toEqual(ok({ processedCount: 0, outcomes: {} }));
  });

  it('erase uncommitted, open waiting: the intent is stored only after the erasure committed, as a new purchase', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    const { opening, waited } = await database.db.transaction(async (tx) => {
      expect(await erase(tx)).not.toBeNull();
      const pendingOpen = repository.open(tenantId, { event: freeEvent, now: openedAt, leaseMs });
      return { opening: [pendingOpen], waited: await waitsForLock(pendingOpen) };
    });
    expect(waited).toBe(true);
    expect((await Promise.all(opening))[0]).not.toBeNull();
    expect(await dispatchFreeCheckoutFulfilments(setup())).toEqual(ok({ processedCount: 1, outcomes: { completed: 1 } }));
    const state = await buyerState();
    expect(state.liveMembers).toHaveLength(1);
    expect(state.liveMembers[0]?.id).not.toBe(memberId);
  });

  it('open uncommitted, erase waiting: erasure scans after the insert committed and closes the intent', async () => {
    const { erasing, waited } = await database.db.transaction(async (tx) => {
      expect(await createFreeCheckoutFulfilmentRepository(tx).open(tenantId, { event: freeEvent, now: openedAt, leaseMs })).not.toBeNull();
      const pendingErasure = erase();
      return { erasing: [pendingErasure], waited: await waitsForLock(pendingErasure) };
    });
    expect(waited).toBe(true);
    expect((await Promise.all(erasing))[0]).not.toBeNull();
    expect(await dispatchFreeCheckoutFulfilments(setup())).toEqual(ok({ processedCount: 0, outcomes: {} }));
    await expectErasedBuyerWithoutAccess();
  });

  it('last attempt still committing, close waiting: the spent intent ends completed with the order it recorded', async () => {
    const repository = createFreeCheckoutFulfilmentRepository(database.db);
    expect(await repository.open(tenantId, { event: freeEvent, now: openedAt, leaseMs })).not.toBeNull();
    await database.db.update(freeCheckoutFulfilments).set({ attempts: FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS });
    const real = createPaymentTransactionPort(database.db);
    const waited: boolean[] = [];
    const closeDuringThePayment: FreeCheckoutFulfilmentRepository['close'] = async (...input) => {
      const closing: Array<ReturnType<FreeCheckoutFulfilmentRepository['close']>> = [];
      const paymentTransaction: PaymentTransactionPort = {
        run: (operation, lockTenantId) => real.run(async (transaction) => {
          const result = await operation(transaction);
          const pendingClose = repository.close(...input);
          closing.push(pendingClose);
          waited.push(await waitsForLock(pendingClose));
          return result;
        }, lockTenantId),
      };
      expect(await setup({ paymentTransaction }).fulfil(legacyTenant, freeEvent)).toEqual(ok({ processed: true }));
      return (await Promise.all(closing))[0] ?? null;
    };
    expect(await dispatchFreeCheckoutFulfilments(setup({ intents: { ...repository, close: closeDuringThePayment } })))
      .toEqual(ok({ processedCount: 1, outcomes: { completed: 1 } }));
    expect(waited).toEqual([true]);
    const state = await buyerState();
    expect(state.intent).toMatchObject({ status: 'completed', lastError: null });
    expect(state.activeGrants).toHaveLength(1);
  });
});
