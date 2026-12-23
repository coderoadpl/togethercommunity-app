import { and, count, eq, gt, inArray, lt, ne, sql } from 'drizzle-orm';

import {
  billingDataSchema,
  orderBillingDataSchema,
  orderShippingSchema,
} from '#core/domain/index.js';
import {
  orderVatDecisionIsDomestic,
  orderVatDecisionSchema,
  viesBuyerVatId,
  type OrderVatDecision,
} from '#core/domain/cross-border-vat.js';
import type { OrderVatDecisionRepository, OssThresholdTotals } from '#core/server/index.js';

import type { Db } from './client.js';
import { orders, orderVatDecisions } from './app-schema.js';

type YearTotals = { net: number; exceeded: boolean; pending: number; manual: number };

const ownSequence = (orderId: string) =>
  sql`coalesce((select ${orderVatDecisions.sequence} from ${orderVatDecisions} where ${orderVatDecisions.orderId} = ${orderId}), 9223372036854775807)`;

const yearTotals = async (
  db: Db,
  tenantId: string,
  mode: 'live' | 'test',
  taxYear: number,
  precedingOrderId: string | null,
): Promise<YearTotals> => {
  const rows = await db
    .select({
      net: sql<string>`coalesce(sum(${orderVatDecisions.thresholdNetPlnCents}), 0)`,
      exceeded: sql<boolean>`coalesce(bool_or(${orderVatDecisions.thresholdExceeded}) filter (where ${orderVatDecisions.thresholdNetPlnCents} > 0), false)`,
      pending: count(sql`case when ${orderVatDecisions.status} = 'pending' then 1 end`),
      manual: count(sql`case when ${orderVatDecisions.status} = 'manual' then 1 end`),
    })
    .from(orderVatDecisions)
    .where(and(
      eq(orderVatDecisions.tenantId, tenantId),
      eq(orderVatDecisions.mode, mode),
      eq(orderVatDecisions.taxYear, taxYear),
      precedingOrderId === null ? undefined : ne(orderVatDecisions.orderId, precedingOrderId),
      precedingOrderId === null ? undefined : lt(orderVatDecisions.sequence, ownSequence(precedingOrderId)),
    ));
  const row = rows[0];
  return { net: Number(row?.net ?? 0), exceeded: row?.exceeded === true, pending: row?.pending ?? 0, manual: row?.manual ?? 0 };
};

const thresholdTotals = async (
  db: Db,
  tenantId: string,
  mode: 'live' | 'test',
  taxYear: number,
  orderId: string | null,
): Promise<OssThresholdTotals> => {
  const current = await yearTotals(db, tenantId, mode, taxYear, orderId);
  const previous = await yearTotals(db, tenantId, mode, taxYear - 1, null);
  return {
    currentYearNetPlnCents: current.net,
    previousYearNetPlnCents: previous.net,
    currentYearExceeded: current.exceeded,
    previousYearExceeded: previous.exceeded,
    pendingOrders: current.pending + previous.pending,
    manualOrders: current.manual + previous.manual,
  };
};

const storedDecision = async (db: Db, orderId: string): Promise<{ tenantId: string; decision: OrderVatDecision } | null> => {
  const [row] = await db
    .select({ tenantId: orderVatDecisions.tenantId, decision: orderVatDecisions.decision })
    .from(orderVatDecisions)
    .where(eq(orderVatDecisions.orderId, orderId))
    .limit(1);
  return row === undefined ? null : { tenantId: row.tenantId, decision: orderVatDecisionSchema.parse(row.decision) };
};

export const createOrderVatDecisionRepository = (db: Db): OrderVatDecisionRepository => ({
  findByOrder: async (tenantId, orderId) => {
    const [row] = await db
      .select({ decision: orderVatDecisions.decision })
      .from(orderVatDecisions)
      .where(and(eq(orderVatDecisions.tenantId, tenantId), eq(orderVatDecisions.orderId, orderId)))
      .limit(1);
    return row === undefined ? null : orderVatDecisionSchema.parse(row.decision);
  },
  thresholdTotals: async (tenantId, mode, taxYear, orderId) => thresholdTotals(db, tenantId, mode, taxYear, orderId),
  firstDestinationChoiceSaleDate: async (tenantId) => {
    const [row] = await db
      .select({ first: sql<string | null>`min(${orderVatDecisions.decision}->>'taxPointDate')` })
      .from(orderVatDecisions)
      .where(and(
        eq(orderVatDecisions.tenantId, tenantId),
        eq(orderVatDecisions.mode, 'live'),
        inArray(orderVatDecisions.status, ['decided', 'manual']),
        gt(orderVatDecisions.thresholdNetPlnCents, 0),
        sql`${orderVatDecisions.decision} @> '{"settings": {"destinationTaxationChosen": true}}'::jsonb`,
      ));
    return row?.first ?? null;
  },
  decide: async (tenantId, input, compute) => db.transaction(async (tx) => {
    const [orderRow] = await tx
      .select({
        status: orders.status,
        mode: orders.mode,
        paidAt: orders.paidAt,
        billing: orders.billing,
        billingCorrection: orders.billingCorrection,
        shipping: orders.shipping,
      })
      .from(orders)
      .where(and(eq(orders.tenantId, tenantId), eq(orders.id, input.orderId)))
      .for('update');
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`oss-threshold:${tenantId}:${input.mode}`}, 0))`);
    const existing = await storedDecision(tx, input.orderId);
    if (existing !== null && existing.tenantId !== tenantId) throw new Error('Order VAT decision belongs to another workspace');
    const stored = existing?.decision ?? null;
    const result = compute({
      order: orderRow === undefined ? null : {
        status: orderRow.status,
        mode: orderRow.mode,
        paidAt: orderRow.paidAt === null ? null : new Date(orderRow.paidAt).toISOString(),
        billing: orderRow.billing === null ? null : orderBillingDataSchema.parse(orderRow.billing),
        billingCorrection: orderRow.billingCorrection === null ? null : billingDataSchema.parse(orderRow.billingCorrection),
        shippingCountry: orderRow.shipping === null ? null : orderShippingSchema.parse(orderRow.shipping).address.country.toUpperCase(),
      },
      stored,
      totals: await thresholdTotals(tx, tenantId, input.mode, input.taxYear, input.orderId),
    });
    if (!result.ok || result.value === stored) return result;
    const decision = result.value;
    if (decision.orderId !== input.orderId || decision.mode !== input.mode || decision.taxYear !== input.taxYear) {
      throw new Error('Order VAT decision does not match the locked order');
    }
    if (stored !== null && stored.status !== 'pending') throw new Error('A final order VAT decision cannot be replaced');
    const values = {
      mode: decision.mode,
      status: decision.status,
      taxYear: decision.taxYear,
      decidedAt: decision.decidedAt,
      thresholdNetPlnCents: decision.status === 'pending' ? null : decision.thresholdNetPlnCents ?? 0,
      thresholdExceeded: decision.thresholdExceeded,
      domestic: orderVatDecisionIsDomestic(decision),
      businessBuyer: viesBuyerVatId(decision) !== null,
      decision,
    };
    await tx
      .insert(orderVatDecisions)
      .values({ orderId: decision.orderId, tenantId, ...values })
      .onConflictDoUpdate({ target: orderVatDecisions.orderId, set: values, setWhere: eq(orderVatDecisions.status, 'pending') });
    return result;
  }),
});
