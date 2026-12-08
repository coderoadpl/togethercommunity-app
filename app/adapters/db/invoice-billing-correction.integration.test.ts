import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { orderSchema, type Identity } from '#core/domain/index.js';
import { correctInvoiceBilling } from '#core/server/index.js';

import { createInvoiceRepository } from './invoice-repositories.js';
import { createOrderRepository } from './repositories.js';
import { invoiceEvents, invoices, members, orders, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const now = '2026-12-01T10:00:00.000Z';
const original = { nip: '5555555555', companyName: 'Example Company', address: '', postalCode: '', city: '', country: 'PL' };
const correction = { ...original, address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw' };
const identity: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null,
  tenantAccess: 'staff', tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner',
  memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
};
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
  database = await createTestDatabase('together_invoice_billing_correction', baseUrl);
  await database.db.insert(tenants).values(['workspace', 'other'].map((id) => ({ id, slug: id, name: id, createdAt: now })));
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.test', name: 'Buyer' });
  await database.db.insert(members).values({ id: 'buyer', tenantId: 'workspace', userId: 'buyer', email: 'buyer@example.test', createdAt: now });
  await database.db.insert(products).values({ id: 'product', tenantId: 'workspace', slug: 'download', type: 'digital_download', title: 'Download', description: '', priceCents: 100, currency: 'PLN', published: true, createdAt: now });
  const repo = createOrderRepository(database.db);
  for (const id of ['stored', 'rollback']) {
    await repo.create('workspace', orderSchema.parse({
      id, tenantId: 'workspace', memberId: 'buyer', productId: 'product', priceId: null, kind: 'one_time', status: 'paid',
      amountCents: 100, currency: 'PLN', provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0,
      billing: original, createdAt: now,
    }));
  }
});

afterAll(async () => { await database?.close(); });

const deps = (auditId: string) => ({
  invoices: createInvoiceRepository(database.db),
  ids: { nextId: () => auditId },
  clock: { nowIso: () => now },
});

describe('invoice billing correction persistence', () => {
  it('updates only the correction and commits an audit event without creating an invoice', async () => {
    const ctx = { identity };
    await expect(correctInvoiceBilling({ identity: { ...identity, tenantId: 'other' } }, 'stored', correction, deps('denied')))
      .resolves.toMatchObject({ ok: false, error: { code: 'not_found' } });
    await expect(correctInvoiceBilling(ctx, 'stored', correction, deps('saved'))).resolves.toEqual({ ok: true, value: null });
    const [order] = await database.db.select().from(orders).where(eq(orders.id, 'stored'));
    expect(order).toMatchObject({ billing: original, billingCorrection: correction });
    await expect(database.db.select().from(invoices).where(eq(invoices.orderId, 'stored'))).resolves.toEqual([]);
    expect(await database.db.select().from(invoiceEvents).where(eq(invoiceEvents.orderId, 'stored'))).toEqual([
      expect.objectContaining({ id: 'saved', tenantId: 'workspace', orderId: 'stored', type: 'billing_corrected', occurredAt: now, meta: {
        actorId: identity.userId, changedFields: ['address', 'postalCode', 'city'],
        before: { source: 'checkout', populatedFields: ['companyName', 'country'] },
        after: { source: 'staff', populatedFields: ['companyName', 'address', 'postalCode', 'city', 'country'] },
      } }),
    ]);
    const repo = createOrderRepository(database.db);
    await expect(repo.findById('workspace', 'stored')).resolves.toMatchObject({ billing: original, billingCorrection: correction });
    const list = await repo.list('workspace', { page: 1, pageSize: 10 });
    expect(list.orders.find((row) => row.id === 'stored')).toMatchObject({ billing: original, billingCorrection: correction });
    const purchases = await repo.listForMember('workspace', 'buyer');
    expect(purchases.find((row) => row.id === 'stored')).not.toHaveProperty('billingCorrection');
  });

  it('rolls back the replacement when its audit event cannot be appended', async () => {
    const ctx = { identity };
    const first = deps('duplicate-id');
    await expect(correctInvoiceBilling(ctx, 'rollback', correction, first)).resolves.toEqual({ ok: true, value: null });
    await expect(correctInvoiceBilling(ctx, 'rollback', { ...correction, address: 'Different Street 2' }, first)).rejects.toThrow();
    const [order] = await database.db.select().from(orders).where(eq(orders.id, 'rollback'));
    expect(order).toMatchObject({ billing: original, billingCorrection: correction });
    expect(await database.db.select().from(invoiceEvents).where(eq(invoiceEvents.orderId, 'rollback'))).toHaveLength(1);
  });
});
