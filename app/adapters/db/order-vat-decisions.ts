import { and, count, eq, sql } from 'drizzle-orm';

import { orderVatDecisionSchema, type OrderVatDecision } from '#core/domain/index.js';
import type { OrderVatDecisionRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { orderVatDecisions } from './app-schema.js';

const yearTotal = async (db: Db, tenantId: string, taxYear: number): Promise<{ net: number; unconverted: number }> => {
  const rows = await db
    .select({
      net: sql<string>`coalesce(sum(${orderVatDecisions.thresholdNetPlnCents}), 0)`,
      unconverted: count(sql`case when ${orderVatDecisions.thresholdNetPlnCents} is null then 1 end`),
    })
    .from(orderVatDecisions)
    .where(and(eq(orderVatDecisions.tenantId, tenantId), eq(orderVatDecisions.taxYear, taxYear)));
  const row = rows[0];
  return { net: Number(row?.net ?? 0), unconverted: row?.unconverted ?? 0 };
};

export const createOrderVatDecisionRepository = (db: Db): OrderVatDecisionRepository => {
  const findByOrder = async (tenantId: string, orderId: string): Promise<OrderVatDecision | null> => {
    const rows = await db
      .select({ decision: orderVatDecisions.decision })
      .from(orderVatDecisions)
      .where(and(eq(orderVatDecisions.tenantId, tenantId), eq(orderVatDecisions.orderId, orderId)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : orderVatDecisionSchema.parse(row.decision);
  };
  return {
    record: async (tenantId, decision) => {
      await db
        .insert(orderVatDecisions)
        .values({
          orderId: decision.orderId,
          tenantId,
          taxYear: decision.taxYear,
          decidedAt: decision.decidedAt,
          thresholdNetPlnCents: decision.thresholdNetPlnCents,
          decision,
        })
        .onConflictDoNothing({ target: orderVatDecisions.orderId });
      return (await findByOrder(tenantId, decision.orderId)) ?? decision;
    },
    findByOrder,
    thresholdTotals: async (tenantId, taxYear) => {
      const [current, previous] = await Promise.all([
        yearTotal(db, tenantId, taxYear),
        yearTotal(db, tenantId, taxYear - 1),
      ]);
      return {
        currentYearNetPlnCents: current.net,
        previousYearNetPlnCents: previous.net,
        unconvertedOrders: current.unconverted + previous.unconverted,
      };
    },
  };
};
