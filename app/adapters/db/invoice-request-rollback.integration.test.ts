import { eq, sql } from 'drizzle-orm';
import { foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { orderSchema, type BillingData, type OrderAttribution, type OrderLine, type OrderShipment, type OrderShipping } from '#core/domain/index.js';
import { createOrderRepository } from './repositories.js';
import { coupons, members, orders, productPrices, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

// Freeze the previous release's column list (identical at defcb65f and 0241773ec) to exercise its actual reads and inserts.
const previousOrders = pgTable(
  'orders',
  {
    mode: text('mode', { enum: ['live', 'test'] }).notNull().default('live'),
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    memberId: text('member_id').notNull(),
    productId: text('product_id').notNull(),
    priceId: text('price_id').references(() => productPrices.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: ['one_time', 'recurring'] }).notNull(),
    status: text('status', { enum: ['paid', 'pending', 'failed', 'refunded', 'partially_refunded'] }).notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    provider: text('provider', { enum: ['stripe', 'simulated'] }).notNull(),
    providerObjectIds: jsonb('provider_object_ids')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    couponId: text('coupon_id').references(() => coupons.id, { onDelete: 'set null' }),
    discountCents: integer('discount_cents').notNull().default(0),
    billing: jsonb('billing').$type<BillingData>(),
    attribution: jsonb('attribution').$type<OrderAttribution>(),
    clientReference: text('client_reference'),
    salesLinkId: text('sales_link_id'),
    lines: jsonb('lines').$type<OrderLine[]>().notNull().default([]),
    metaCapiConsent: text('meta_capi_consent', { enum: ['undecided', 'granted', 'denied'] }).notNull().default('undecided'),
    metaCapiConsentAt: timestamp('meta_capi_consent_at', { withTimezone: true, mode: 'string' }),
    metaCapiConsentTextVersion: text('meta_capi_consent_text_version'),
    metaCapiConsentSource: text('meta_capi_consent_source'),
    metaCapiConsentWithdrawnAt: timestamp('meta_capi_consent_withdrawn_at', { withTimezone: true, mode: 'string' }),
    shipping: jsonb('shipping').$type<OrderShipping>(),
    fulfilmentStatus: text('fulfilment_status', { enum: ['to_pack', 'shipped'] }),
    shipment: jsonb('shipment').$type<OrderShipment>(),
    cancelReason: text('cancel_reason', { enum: ['out_of_stock'] }),
    verificationToken: text('verification_token').notNull().default(sql`replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')`),
    paidAt: timestamp('paid_at', { withTimezone: true, mode: 'string' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'orders_tenant_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [members.tenantId, members.id],
    }).onDelete('no action'),
    foreignKey({
      name: 'orders_tenant_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }).onDelete('cascade'),
    uniqueIndex('orders_verification_token_uidx').on(table.verificationToken),
    uniqueIndex('orders_tenant_id_uidx').on(table.tenantId, table.id),
    index('orders_tenant_sales_link_idx').on(table.tenantId, table.salesLinkId),
    index('orders_tenant_created_idx').on(table.tenantId, table.createdAt.desc()),
    index('orders_tenant_member_idx').on(table.tenantId, table.memberId),
    index('orders_tenant_product_idx').on(table.tenantId, table.productId),
    index('orders_tenant_coupon_created_idx').on(table.tenantId, table.couponId, table.createdAt.desc()),
    index('orders_tenant_fulfilment_created_idx').on(table.tenantId, table.fulfilmentStatus, table.createdAt.desc())
      .where(sql`${table.fulfilmentStatus} is not null`),
    uniqueIndex('orders_tenant_provider_checkout_uidx')
      .on(table.tenantId, table.provider, sql`(${table.providerObjectIds}->>'checkoutSession')`)
      .where(sql`${table.providerObjectIds} ? 'checkoutSession'`),
    uniqueIndex('orders_tenant_provider_invoice_uidx')
      .on(table.tenantId, table.provider, sql`(${table.providerObjectIds}->>'invoice')`)
      .where(sql`${table.providerObjectIds} ? 'invoice'`),
  ],
);

const tenantId = 'workspace';
const createdAt = '2026-11-01T12:00:00.000Z';
const billing = { nip: null, companyName: 'Jane Example', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };
const base = {
  tenantId, memberId: 'buyer', productId: 'product', priceId: null, kind: 'one_time', status: 'paid', amountCents: 100,
  currency: 'PLN', provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0, billing, createdAt,
} as const;
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_invoice_request_rollback', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Example Studio', createdAt });
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.com', name: 'Buyer' });
  await database.db.insert(members).values({ id: 'buyer', tenantId, userId: 'buyer', email: 'buyer@example.com', createdAt });
  await database.db.insert(products).values({ id: 'product', tenantId, slug: 'download', type: 'digital_download', title: 'Download', description: '', priceCents: 100, currency: 'PLN', published: true, createdAt });
});
afterAll(async () => { await database?.close(); });

describe('invoice request rollback', () => {
  it('reads an order written by the previous release as unknown even when it carries billing data', async () => {
    const id = 'previous-order';
    await database.db.insert(previousOrders).values({ ...base, id });
    const repository = createOrderRepository(database.db);
    expect(await repository.findById(tenantId, id)).toMatchObject({ invoiceRequested: null, billing });
    expect((await repository.list(tenantId, { invoiceRequested: 'unknown', page: 1, pageSize: 20 })).orders.map((order) => order.id)).toContain(id);
    for (const invoiceRequested of ['yes', 'no'] as const) {
      expect((await repository.list(tenantId, { invoiceRequested, page: 1, pageSize: 20 })).orders.map((order) => order.id)).not.toContain(id);
    }
  });

  it.each([true, false])('reads a new order with choice %s using the previous release table', async (invoiceRequested) => {
    const id = `current-order-${invoiceRequested}`;
    const repository = createOrderRepository(database.db);
    const expected = { ...base, id, billing: invoiceRequested ? billing : null };
    await repository.create(tenantId, orderSchema.parse({ ...expected, invoiceRequested }));
    const [row] = await database.db.select().from(previousOrders).where(eq(previousOrders.id, id));
    const [current] = await database.db.select().from(orders).where(eq(orders.id, id));
    if (current === undefined) throw new Error('Missing current order');
    const { invoiceRequested: stored, externalRefundFulfilmentEventId, billingCorrection, ...previousColumns } = current;
    expect(externalRefundFulfilmentEventId).toBeNull();
    expect(billingCorrection).toBeNull();
    expect(stored).toBe(invoiceRequested);
    expect(row).toEqual(previousColumns);
    expect(row).toMatchObject(expected);
  });

  it('preserves an explicit no when a pending test checkout completes', async () => {
    const repository = createOrderRepository(database.db);
    const pending = orderSchema.parse({ ...base, id: 'test-order', status: 'pending', mode: 'test', billing: null, invoiceRequested: false });
    await repository.create(tenantId, pending);
    expect(await repository.completeTestCheckout(tenantId, { ...pending, status: 'paid', paidAt: createdAt })).toMatchObject({ status: 'paid', invoiceRequested: false });
    expect(await repository.findById(tenantId, pending.id)).toMatchObject({ invoiceRequested: false });
  });
});
