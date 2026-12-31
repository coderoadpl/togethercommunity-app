import { and, count, eq, gte, inArray, notExists, or, sql } from 'drizzle-orm';

import { ACCESS_RETAINING_ORDER_STATUSES, orderSchema, productSchema, productGrantSchema, purchaseSmokeCheckoutSchema, purchaseSmokeReceiptSchema, purchaseSmokeStoredReceiptSchema, SMOKE_TENANT_ID, SMOKE_PURCHASE_COURSE_PRODUCT_ID } from '#core/domain/index.js';
import type { PurchaseSmokeRepository } from '#core/server/purchase-smoke-ports.js';

import type { Db } from './client.js';
import { normalizeOrderDates } from './order-dates.js';
import { orders, productGrants, products } from './schema.js';
import { purchaseSmokeCheckouts, purchaseSmokeReceipts } from './purchase-smoke-schema.js';

const containsPurchaseCourse = () => or(
  eq(orders.productId, SMOKE_PURCHASE_COURSE_PRODUCT_ID),
  sql`${orders.lines} @> ${JSON.stringify([{ productId: SMOKE_PURCHASE_COURSE_PRODUCT_ID, productType: 'course' }])}::jsonb`,
);

export const createPurchaseSmokeRepository = (db: Db): PurchaseSmokeRepository => ({
  hasCheckout: async (tenantId, sessionId) => {
    const [row] = await db.select({ reference: purchaseSmokeCheckouts.reference }).from(purchaseSmokeCheckouts)
      .where(and(eq(purchaseSmokeCheckouts.tenantId, tenantId), eq(purchaseSmokeCheckouts.sessionId, sessionId))).limit(1);
    return row !== undefined;
  },
  findRun: async (tenantId, apiKeyId, input) => {
    const [row] = await db.select().from(purchaseSmokeCheckouts).where(and(
      eq(purchaseSmokeCheckouts.tenantId, tenantId), eq(purchaseSmokeCheckouts.apiKeyId, apiKeyId),
      eq(purchaseSmokeCheckouts.runId, input.runId), eq(purchaseSmokeCheckouts.scenario, input.scenario),
    )).limit(1);
    return row === undefined ? null : purchaseSmokeCheckoutSchema.parse(row);
  },
  countSince: async (tenantId, since) => {
    const [row] = await db.select({ count: count() }).from(purchaseSmokeCheckouts)
      .where(and(eq(purchaseSmokeCheckouts.tenantId, tenantId), gte(purchaseSmokeCheckouts.createdAt, since)));
    return row?.count ?? 0;
  },
  hasRetainingCourseOrder: async (tenantId, memberId) => {
    if (tenantId !== SMOKE_TENANT_ID) return false;
    const [row] = await db.select({ id: orders.id }).from(orders).where(and(
      eq(orders.tenantId, tenantId), eq(orders.mode, 'test'), eq(orders.memberId, memberId),
      eq(orders.kind, 'one_time'), inArray(orders.status, [...ACCESS_RETAINING_ORDER_STATUSES]), containsPurchaseCourse(),
    )).limit(1);
    return row !== undefined;
  },
  create: async (tenantId, apiKeyId, checkout, createdAt) => {
    const values = { ...purchaseSmokeCheckoutSchema.parse(checkout), tenantId, apiKeyId, createdAt };
    try {
      await db.insert(purchaseSmokeCheckouts).values(values);
    } catch {
      throw new Error('Purchase smoke checkout write failed');
    }
  },
  result: (tenantId, apiKeyId, reference) => db.transaction(async (tx) => {
    if (tenantId !== SMOKE_TENANT_ID) return null;
    const [checkout] = await tx.select().from(purchaseSmokeCheckouts).where(and(
      eq(purchaseSmokeCheckouts.tenantId, tenantId), eq(purchaseSmokeCheckouts.apiKeyId, apiKeyId),
      eq(purchaseSmokeCheckouts.reference, reference),
    )).limit(1);
    if (checkout === undefined) return null;
    const [orderRow] = await tx.select().from(orders).where(and(
      eq(orders.tenantId, tenantId),
      sql`${orders.providerObjectIds}->>'checkoutSession' = ${checkout.sessionId}`,
    )).limit(1);

    if (orderRow !== undefined && (orderRow.mode !== 'test' || orderRow.clientReference !== checkout.reference
      || orderRow.memberId !== 'member-acme-smoke')) return null;
    const order = orderRow === undefined ? null : orderSchema.parse(normalizeOrderDates(orderRow));
    const storedReceipts = (await tx.select().from(purchaseSmokeReceipts).where(and(
      eq(purchaseSmokeReceipts.tenantId, tenantId), eq(purchaseSmokeReceipts.reference, reference),
    ))).map(({ receipt }) => purchaseSmokeStoredReceiptSchema.parse(receipt))
      .sort((a, b) => a.appliedAt.localeCompare(b.appliedAt) || a.eventId.localeCompare(b.eventId));
    const receipts = storedReceipts.map((receipt) => purchaseSmokeReceiptSchema.parse(receipt));
    const evidence = order === null ? undefined : storedReceipts.find((receipt) =>
      receipt.type !== 'charge.refunded' && receipt.accessEvidence?.orderId === order.id
      && receipt.accessEvidence.productId === SMOKE_PURCHASE_COURSE_PRODUCT_ID)?.accessEvidence;
    const [grant] = evidence === undefined || order === null ? [] : await tx.select().from(productGrants).where(and(
      eq(productGrants.tenantId, tenantId), eq(productGrants.id, evidence.grantId), eq(productGrants.mode, 'test'),
      eq(productGrants.memberId, order.memberId), eq(productGrants.productId, evidence.productId),
    )).limit(1);
    const [courseProduct] = order === null ? [] : await tx.select({
      id: products.id, tenantId: products.tenantId, accessItems: products.accessItems,
    }).from(products).where(and(eq(products.tenantId, tenantId), eq(products.id, SMOKE_PURCHASE_COURSE_PRODUCT_ID))).limit(1);
    const accessRetainingOrders = order === null ? [] : await tx.select().from(orders).where(and(
      eq(orders.tenantId, tenantId), eq(orders.mode, 'test'), eq(orders.memberId, order.memberId),
      eq(orders.kind, 'one_time'), inArray(orders.status, [...ACCESS_RETAINING_ORDER_STATUSES]), containsPurchaseCourse(),
    ));
    return {
      ...purchaseSmokeCheckoutSchema.omit({ url: true }).parse(checkout),
      orderRecord: order,
      courseGrant: grant === undefined ? null : productGrantSchema.parse(grant),
      courseProduct: courseProduct === undefined ? null : productSchema.pick({ id: true, tenantId: true, accessItems: true }).parse(courseProduct),
      courseAccessOrderId: evidence?.orderId ?? null,
      accessRetainingOrders: accessRetainingOrders.map((row) => orderSchema.parse(normalizeOrderDates(row))),
      paid: ['paid', 'partially_refunded', 'refunded'].includes(order?.status ?? ''),
      refundState: order?.status === 'refunded' ? 'full' : order?.status === 'partially_refunded' ? 'partial' : 'none',
      refundedAmountCents: Math.max(0, ...receipts.map((receipt) => receipt.refundedAmountCents ?? 0)),
      receipts,
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' }),
  recordAppliedEvent: async (tenantId, sessionId, receipt, refundAdvance, accessEvidence) => {
    if (tenantId !== SMOKE_TENANT_ID) return;
    const findCheckout = db.select({ reference: purchaseSmokeCheckouts.reference }).from(purchaseSmokeCheckouts)
      .where(and(eq(purchaseSmokeCheckouts.tenantId, tenantId), eq(purchaseSmokeCheckouts.sessionId, sessionId))).limit(1);
    const [checkout] = await (receipt.type === 'charge.refunded' ? findCheckout.for('no key update') : findCheckout);
    if (checkout === undefined) return;
    const parsed = purchaseSmokeReceiptSchema.parse(receipt);
    if (refundAdvance !== undefined) {
      const amount = parsed.refundedAmountCents;
      if (amount === null || amount === 0) return;
      const [advanced] = await db.select({ id: orders.id }).from(orders).where(and(
        eq(orders.tenantId, tenantId), eq(orders.id, refundAdvance.orderId), eq(orders.mode, 'test'),
        eq(orders.status, refundAdvance.status), sql`${orders.providerObjectIds}->>'checkoutSession' = ${sessionId}`,
        notExists(db.select({ eventId: purchaseSmokeReceipts.eventId }).from(purchaseSmokeReceipts).where(and(
          eq(purchaseSmokeReceipts.tenantId, tenantId), eq(purchaseSmokeReceipts.reference, checkout.reference),
          sql`(${purchaseSmokeReceipts.receipt}->>'refundedAmountCents')::numeric >= ${amount}`,
        ))),
      ));
      if (advanced === undefined) return;
    }
    await db.insert(purchaseSmokeReceipts).values({ tenantId, reference: checkout.reference, eventId: parsed.eventId, receipt: { ...parsed, ...(accessEvidence === undefined ? {} : { accessEvidence }) } })
      .onConflictDoNothing();
  },
});
