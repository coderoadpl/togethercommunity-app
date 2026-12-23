import { and, asc, eq, getTableColumns, sql } from 'drizzle-orm';

import { orderSchema, SALES_LINK_TIME_ZONE, type ConsumerSalesQuery } from '#core/domain/index.js';
import type { ConsumerSalesRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { invoices, orderVatDecisions, orders } from './schema.js';
import { normalizeOrderDates } from './order-dates.js';

const uninvoicedConsumerOrders = (tenantId: string, query: ConsumerSalesQuery) => and(
  eq(orders.tenantId, tenantId),
  eq(orders.mode, 'live'),
  eq(orders.status, 'paid'),
  sql`nullif(${orders.billing}->>'nip', '') IS NULL`,
  sql`(${orders.createdAt}::timestamptz AT TIME ZONE ${SALES_LINK_TIME_ZONE})::date BETWEEN ${query.from}::date AND ${query.to}::date`,
  sql`NOT EXISTS (SELECT 1 FROM ${invoices}
    WHERE ${invoices.tenantId} = ${orders.tenantId}
      AND ${invoices.orderId} = ${orders.id}
      AND (${invoices.status} IN ('requested', 'queued', 'submitting', 'processing', 'issued', 'delivered', 'conflict')
        OR ${invoices.error} = 'provider_create_uncertain'
        OR ${invoices.issuedAt} IS NOT NULL
        OR (${invoices.provider} = 'ifirma' AND ${invoices.providerInvoiceId} IS NOT NULL)
        OR ${invoices.ksef}->>'ksefNumber' IS NOT NULL
        OR ${invoices.ksef}->>'originalKsefNumber' IS NOT NULL))`,
);

const outsideDomesticConsumerSales = sql<boolean>`EXISTS (SELECT 1 FROM ${orderVatDecisions}
  WHERE ${orderVatDecisions.tenantId} = ${orders.tenantId}
    AND ${orderVatDecisions.orderId} = ${orders.id}
    AND (NOT ${orderVatDecisions.domestic} OR ${orderVatDecisions.businessBuyer}))`;

export const createConsumerSalesRepository = (db: Db): ConsumerSalesRepository => ({
  listUninvoicedConsumerSales: async (tenantId, query) => {
    const rows = await db.select({ order: getTableColumns(orders), excluded: outsideDomesticConsumerSales }).from(orders)
      .where(uninvoicedConsumerOrders(tenantId, query))
      .orderBy(asc(orders.createdAt), asc(orders.id));
    return {
      orders: rows.filter((row) => !row.excluded).map((row) => orderSchema.parse(normalizeOrderDates(row.order))),
      crossBorderOrderIds: rows.filter((row) => row.excluded).map((row) => row.order.id),
    };
  },
});
