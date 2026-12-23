import { and, asc, eq, getTableColumns, inArray, isNotNull, or, sql } from 'drizzle-orm';

import { orderSchema, PLATFORM_REFUNDED_STATUSES, SALES_LINK_TIME_ZONE } from '#core/domain/index.js';
import type { ConsumerSalesRefund, ConsumerSalesRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { invoices, orderVatDecisions, orders } from './schema.js';
import { normalizeOrderDates } from './order-dates.js';
import { orderRefundJobs } from './order-refund-job-schema.js';
import { orderStaffRefunds } from './order-staff-refund-schema.js';

const refundStatusFilter = (table: typeof orderStaffRefunds | typeof orderRefundJobs) => and(
  inArray(table.status, [...PLATFORM_REFUNDED_STATUSES]),
  isNotNull(table.providerRefundId),
);

const storedCrossBorderDecision = sql<boolean>`EXISTS (SELECT 1 FROM ${orderVatDecisions}
  WHERE ${orderVatDecisions.tenantId} = ${orders.tenantId}
    AND ${orderVatDecisions.orderId} = ${orders.id}
    AND (NOT ${orderVatDecisions.domestic} OR ${orderVatDecisions.businessBuyer}))`;

const dayInRange = (value: ReturnType<typeof sql>, query: { from: string; to: string }) => sql`(${value} AT TIME ZONE ${SALES_LINK_TIME_ZONE})::date BETWEEN ${query.from}::date AND ${query.to}::date`;

export const createConsumerSalesRepository = (db: Db): ConsumerSalesRepository => ({
  listUninvoicedConsumers: async (tenantId, query) => {
    const refundInRange = or(
      sql`EXISTS (SELECT 1 FROM ${orderStaffRefunds} AS staff_refund
        WHERE staff_refund.tenant_id = ${orders.tenantId}
          AND staff_refund.order_id = ${orders.id}
          AND staff_refund.status IN ('submitted', 'succeeded', 'unconfirmed')
          AND staff_refund.provider_refund_id IS NOT NULL
          AND ${dayInRange(sql`staff_refund.created_at::timestamptz`, query)})`,
      sql`EXISTS (SELECT 1 FROM ${orderRefundJobs} AS refund_job
        WHERE refund_job.tenant_id = ${orders.tenantId}
          AND refund_job.order_id = ${orders.id}
          AND refund_job.status IN ('submitted', 'succeeded', 'unconfirmed')
          AND refund_job.provider_refund_id IS NOT NULL
          AND ${dayInRange(sql`refund_job.created_at::timestamptz`, query)})`,
    );
    const rows = await db.select({ order: getTableColumns(orders), crossBorderVatDecision: storedCrossBorderDecision }).from(orders).where(and(
      eq(orders.tenantId, tenantId),
      inArray(orders.status, ['paid', 'partially_refunded', 'refunded']),
      eq(orders.mode, 'live'),
      sql`${orders.amountCents} > 0`,
      sql`nullif(${orders.billing}->>'nip', '') IS NULL`,
      sql`coalesce(${orders.invoiceRequested}, false) = false`,
      sql`NOT EXISTS (SELECT 1 FROM ${invoices}
        WHERE ${invoices.tenantId} = ${orders.tenantId}
          AND ${invoices.orderId} = ${orders.id}
          AND (${invoices.status} IN ('requested', 'queued', 'submitting', 'processing', 'issued', 'delivered', 'conflict')
            OR ${invoices.error} = 'provider_create_uncertain'
            OR ${invoices.issuedAt} IS NOT NULL
            OR (${invoices.provider} = 'ifirma' AND ${invoices.providerInvoiceId} IS NOT NULL)
            OR ${invoices.ksef}->>'ksefNumber' IS NOT NULL
            OR ${invoices.ksef}->>'originalKsefNumber' IS NOT NULL))`,
      or(
        dayInRange(sql`coalesce(${orders.paidAt}, ${orders.createdAt}::timestamptz)`, query),
        refundInRange,
      ),
    )).orderBy(asc(orders.createdAt), asc(orders.id));
    const orderIds = rows.map((row) => row.order.id);
    if (orderIds.length === 0) return [];
    const [staffRefunds, soldOutRefunds] = await Promise.all([
      db.select({ id: orderStaffRefunds.id, orderId: orderStaffRefunds.orderId, amountCents: orderStaffRefunds.amountCents, currency: orderStaffRefunds.currency, recordedAt: orderStaffRefunds.createdAt })
        .from(orderStaffRefunds)
        .where(and(eq(orderStaffRefunds.tenantId, tenantId), inArray(orderStaffRefunds.orderId, orderIds), refundStatusFilter(orderStaffRefunds))),
      db.select({ id: orderRefundJobs.id, orderId: orderRefundJobs.orderId, amountCents: orderRefundJobs.amountCents, currency: orderRefundJobs.currency, recordedAt: orderRefundJobs.createdAt })
        .from(orderRefundJobs)
        .where(and(eq(orderRefundJobs.tenantId, tenantId), inArray(orderRefundJobs.orderId, orderIds), refundStatusFilter(orderRefundJobs))),
    ]);
    const refunds = new Map<string, ConsumerSalesRefund[]>();
    for (const refund of [...staffRefunds, ...soldOutRefunds]) {
      const list = refunds.get(refund.orderId) ?? [];
      list.push({ id: refund.id, amountCents: refund.amountCents, currency: refund.currency, recordedAt: new Date(refund.recordedAt).toISOString() });
      refunds.set(refund.orderId, list);
    }
    return rows.map((row) => {
      const order = orderSchema.parse(normalizeOrderDates(row.order));
      return { ...order, refunds: refunds.get(order.id) ?? [], crossBorderVatDecision: row.crossBorderVatDecision };
    });
  },
});
