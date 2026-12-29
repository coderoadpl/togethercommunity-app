import { and, count, eq, gt, inArray, isNotNull, isNull, ne, not, notInArray, or, sql } from 'drizzle-orm';

import {
  billingDataSchema,
  orderBillingDataSchema,
  orderShippingSchema,
} from '#core/domain/index.js';
import { OSS_REGISTRATION_IMPLIES_CHOICE_FROM } from '#core/domain/cross-border-settings.js';
import {
  EU_STATES_OUTSIDE_POLAND,
  OSS_THRESHOLD_PLN_CENTS,
  orderVatDecisionIsDomestic,
  orderVatDecisionSchema,
  ossRegistrationHistorySchema,
  viesBuyerVatId,
  type OrderVatDecision,
} from '#core/domain/cross-border-vat.js';
import { emptyOssThresholdTotals, type LedgerPosition, type OrderVatDecisionRepository, type OssThresholdTotals } from '#core/server/index.js';

import type { Db } from './client.js';
import { orders, orderVatDecisions } from './app-schema.js';

type YearTotals = { net: number; exceeded: boolean; pending: number; manual: number };

const taxPointDate = sql<string>`${orderVatDecisions.decision}->>'taxPointDate'`;
const ledgerOrder = sql`${taxPointDate} collate "C", ${orderVatDecisions.orderId} collate "C"`;
const positionKey = sql`(${taxPointDate} collate "C", ${orderVatDecisions.orderId} collate "C")`;
const positionOf = (position: LedgerPosition) => sql`(${position.taxPointDate}::text collate "C", ${position.orderId}::text collate "C")`;

const yearScope = (tenantId: string, mode: 'live' | 'test', taxYear: number) => and(
  eq(orderVatDecisions.tenantId, tenantId),
  eq(orderVatDecisions.mode, mode),
  eq(orderVatDecisions.taxYear, taxYear),
);

const countedOrAmountUnknown = sql`${orderVatDecisions.decision}->>'thresholdNetPlnCents' is distinct from '0'`;
const pendingTowardThreshold = sql`(${orderVatDecisions.status} = 'pending' and ${countedOrAmountUnknown})`;

const yearTotals = async (
  db: Db,
  tenantId: string,
  mode: 'live' | 'test',
  taxYear: number,
  before: LedgerPosition | null,
): Promise<YearTotals> => {
  const rows = await db
    .select({
      net: sql<string>`coalesce(sum(${orderVatDecisions.thresholdNetPlnCents}), 0)`,
      exceeded: sql<boolean>`coalesce(bool_or(${orderVatDecisions.thresholdExceeded}) filter (where ${orderVatDecisions.thresholdNetPlnCents} > 0), false)`,
      pending: count(sql`case when ${pendingTowardThreshold} then 1 end`),
      manual: count(sql`case when ${orderVatDecisions.status} = 'manual' then 1 end`),
    })
    .from(orderVatDecisions)
    .where(and(
      yearScope(tenantId, mode, taxYear),
      before === null ? undefined : ne(orderVatDecisions.orderId, before.orderId),
      before === null ? undefined : sql`${positionKey} < ${positionOf(before)}`,
    ));
  const row = rows[0];
  return { net: Number(row?.net ?? 0), exceeded: row?.exceeded === true, pending: row?.pending ?? 0, manual: row?.manual ?? 0 };
};

const laterFinalSalesReach = async (
  db: Db,
  tenantId: string,
  mode: 'live' | 'test',
  taxYear: number,
  position: LedgerPosition,
): Promise<number | null> => {
  const precedingNet = sql`coalesce(sum(${orderVatDecisions.thresholdNetPlnCents}) over (order by ${ledgerOrder} rows between unbounded preceding and 1 preceding), 0)`;
  const precedingExceeded = sql`coalesce(bool_or(${orderVatDecisions.thresholdExceeded}) filter (where ${orderVatDecisions.thresholdNetPlnCents} > 0) over (order by ${ledgerOrder} rows between unbounded preceding and 1 preceding), false)`;
  const ledger = db
    .select({
      later: sql<boolean>`${positionKey} > ${positionOf(position)}`.as('later'),
      settledBefore: sql<boolean>`(${precedingExceeded} or ${precedingNet} > ${OSS_THRESHOLD_PLN_CENTS})`.as('settled_before'),
      reach: sql<string>`case when ${precedingNet} + ${orderVatDecisions.thresholdNetPlnCents} > ${OSS_THRESHOLD_PLN_CENTS} then ${precedingNet} else ${precedingNet} + ${orderVatDecisions.thresholdNetPlnCents} end`.as('reach'),
    })
    .from(orderVatDecisions)
    .where(and(
      yearScope(tenantId, mode, taxYear),
      inArray(orderVatDecisions.status, ['decided', 'manual']),
      ne(orderVatDecisions.orderId, position.orderId),
    ))
    .as('ledger');
  const [row] = await db
    .select({ reach: sql<string | null>`max(${ledger.reach})` })
    .from(ledger)
    .where(and(sql`${ledger.later}`, sql`not ${ledger.settledBefore}`));
  return row?.reach == null ? null : Number(row.reach);
};

const buyerCountry = sql`${orderVatDecisions.decision}->>'buyerCountry'`;
const deliveryCountry = sql`${orderVatDecisions.decision}->>'deliveryCountry'`;
const countriesRuleOutThresholdSale = and(
  isNotNull(buyerCountry),
  notInArray(buyerCountry, EU_STATES_OUTSIDE_POLAND),
  or(isNull(deliveryCountry), notInArray(deliveryCountry, EU_STATES_OUTSIDE_POLAND)),
) ?? sql`false`;
const amountUnknownOutsideThreshold = sql`(${orderVatDecisions.decision}->>'thresholdNetPlnCents' is null and ${countriesRuleOutThresholdSale})`;
const countsTowardThreshold = or(
  pendingTowardThreshold,
  and(inArray(orderVatDecisions.status, ['decided', 'manual']), gt(orderVatDecisions.thresholdNetPlnCents, 0)),
  and(eq(orderVatDecisions.status, 'manual'), sql`${orderVatDecisions.decision}->>'thresholdNetPlnCents' is null`, not(amountUnknownOutsideThreshold)),
);
const coveredByOssRegistration = and(
  sql`${orderVatDecisions.decision} @> '{"settings": {"ossRegistered": true}}'::jsonb`,
  sql`${taxPointDate} collate "C" >= ${OSS_REGISTRATION_IMPLIES_CHOICE_FROM}`,
  countedOrAmountUnknown,
  not(amountUnknownOutsideThreshold),
);
const reservedUnderOssRegistration = and(
  eq(orderVatDecisions.status, 'pending'),
  sql`${orderVatDecisions.decision}->>'pendingReason' is null`,
  sql`${orderVatDecisions.decision}->>'thresholdNetPlnCents' = '0'`,
  sql`${orderVatDecisions.decision} @> '{"settings": {"ossRegistered": true}}'::jsonb`,
  sql`${taxPointDate} collate "C" >= ${OSS_REGISTRATION_IMPLIES_CHOICE_FROM}`,
  not(countriesRuleOutThresholdSale),
);
const keptPolishVat = sql`${orderVatDecisions.decision} @> '{"lines": [{"treatment": {"kind": "domestic", "procedure": "WSTO_EE"}}]}'::jsonb`;

const registrationHistory = async (db: Db, tenantId: string, mode: 'live' | 'test', position: LedgerPosition | null) => {
  const result = await db.execute(sql`
    with history as materialized (
      select coalesce(bool_or(${coveredByOssRegistration}), false) as sold,
             count(*) filter (where ${reservedUnderOssRegistration} and ${orderVatDecisions.orderId} <> ${position?.orderId ?? ''})::int as pending,
             coalesce(array_agg(${orderVatDecisions.orderId} order by ${ledgerOrder}) filter (
               where ${position === null ? sql`false` : keptPolishVat}
                 and ${orderVatDecisions.orderId} <> ${position?.orderId ?? ''}
                 and ${taxPointDate} collate "C" >= ${position?.taxPointDate ?? ''}
             ), array[]::text[]) as candidates,
             ${position === null ? sql`'[]'::jsonb` : sql`coalesce(jsonb_agg(jsonb_path_query_array(${orderVatDecisions.decision}, '$.manualReasons[*].laterOrderIds[*]'))
               filter (where ${orderVatDecisions.decision} @? '$.manualReasons[*].laterOrderIds[*]'), '[]'::jsonb)`} as reported
      from ${orderVatDecisions}
      where ${orderVatDecisions.tenantId} = ${tenantId} and ${orderVatDecisions.mode} = ${mode}
    ), reported as materialized (
      select distinct jsonb_path_query(history.reported, '$[*][*]') #>> '{}' as order_id from history
    )
    select history.sold as "soldUnderOssRegistration", history.pending as "pendingRegistrationOrders",
           array(select candidate.order_id from unnest(history.candidates) with ordinality as candidate(order_id, position)
             where candidate.order_id not in (select reported.order_id from reported)
             order by candidate.position) as "laterPolishVatOrderIds"
    from history
  `);
  if (typeof result !== 'object' || result === null || !('rows' in result)) throw new Error('VAT registration history query returned no rows');
  return ossRegistrationHistorySchema.array().parse(result.rows)[0] ?? { soldUnderOssRegistration: false, pendingRegistrationOrders: 0, laterPolishVatOrderIds: [] };
};

const thresholdTotals = async (
  db: Db,
  tenantId: string,
  mode: 'live' | 'test',
  taxYear: number,
  position: LedgerPosition | null,
): Promise<OssThresholdTotals> => {
  const current = await yearTotals(db, tenantId, mode, taxYear, position);
  const previous = await yearTotals(db, tenantId, mode, taxYear - 1, null);
  const history = await registrationHistory(db, tenantId, mode, position);
  return {
    currentYearNetPlnCents: current.net,
    previousYearNetPlnCents: previous.net,
    currentYearExceeded: current.exceeded,
    previousYearExceeded: previous.exceeded,
    pendingOrders: current.pending + previous.pending,
    ...(history.pendingRegistrationOrders === 0 ? {} : { pendingRegistrationOrders: history.pendingRegistrationOrders }),
    manualOrders: current.manual + previous.manual,
    laterFinalSalesReachPlnCents: position === null ? null : await laterFinalSalesReach(db, tenantId, mode, taxYear, position),
    soldUnderOssRegistration: history.soldUnderOssRegistration,
    laterPolishVatOrderIds: history.laterPolishVatOrderIds,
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
  thresholdTotals: async (tenantId, mode, taxYear, position) => thresholdTotals(db, tenantId, mode, taxYear, position),
  hasOssRegistrationExposure: async (tenantId, mode) => {
    const covered = await db.select({ orderId: orderVatDecisions.orderId }).from(orderVatDecisions)
      .where(and(eq(orderVatDecisions.tenantId, tenantId), eq(orderVatDecisions.mode, mode), or(coveredByOssRegistration, reservedUnderOssRegistration))).limit(1);
    return covered.length > 0;
  },
  withOssThresholdLock: async (tenantId, mode, work) => db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`oss-threshold:${tenantId}:${mode}`}, 0))`);
    return work();
  }, { isolationLevel: 'read committed' }),
  firstDestinationChoiceSaleDate: async (tenantId) => {
    const [row] = await db
      .select({ first: sql<string | null>`min(${orderVatDecisions.decision}->>'taxPointDate')` })
      .from(orderVatDecisions)
      .where(and(
        eq(orderVatDecisions.tenantId, tenantId),
        eq(orderVatDecisions.mode, 'live'),
        countsTowardThreshold,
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
      totals: input.readThresholdTotals === false ? emptyOssThresholdTotals() : await thresholdTotals(tx, tenantId, input.mode, input.taxYear, { orderId: input.orderId, taxPointDate: input.taxPointDate }),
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
  }, { isolationLevel: 'read committed' }),
});
