import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { orderSchema, type OrderVatDecision } from '#core/domain/index.js';

import { createOrderVatDecisionRepository } from './order-vat-decisions.js';
import { members, orders, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2027-01-02T10:00:00.000Z';
const orderIds = ['current-a', 'current-b', 'current-unconverted', 'previous', 'older', 'other-tenant'] as const;
let database: Awaited<ReturnType<typeof createTestDatabase>>;

const decision = (orderId: string, taxYear: number, thresholdNetPlnCents: number | null): OrderVatDecision => ({
  orderId,
  decidedAt: now,
  taxYear,
  buyerCountry: 'DE',
  currency: 'EUR',
  lines: [],
  thresholdNetPlnCents,
  destinationTaxation: false,
  vies: { status: 'not_given', countryCode: null, vatNumber: null, requestIdentifier: null, checkedAt: null },
  evidence: [],
  flags: [],
  legalBasis: [],
});

beforeAll(async () => {
  database = await createTestDatabase('together_order_vat_decisions', baseDatabaseUrl);
  await database.db.insert(tenants).values(['workspace', 'other'].map((id) => ({ id, slug: id, name: id, createdAt: now })));
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.org', name: 'Buyer' });
  await database.db.insert(members).values(['workspace', 'other'].map((tenantId) => ({ id: `${tenantId}-member`, tenantId, userId: 'buyer', email: 'buyer@example.org', displayName: 'Buyer', createdAt: now })));
  await database.db.insert(products).values(['workspace', 'other'].map((tenantId) => ({ id: `${tenantId}-product`, tenantId, type: 'course' as const, description: '', slug: 'course', title: 'Course', priceCents: 10_000, currency: 'EUR', createdAt: now })));
  await database.db.insert(orders).values(orderIds.map((id) => {
    const tenantId = id === 'other-tenant' ? 'other' : 'workspace';
    return orderSchema.parse({
      id, tenantId, memberId: `${tenantId}-member`, productId: `${tenantId}-product`, priceId: null, kind: 'one_time', status: 'paid', amountCents: 10_000, currency: 'EUR',
      provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0, createdAt: now,
    });
  }));
});

afterAll(async () => { await database?.close(); });

describe('order VAT decision repository', () => {
  it('keeps the first decision for an order and never overwrites it', async () => {
    const repository = createOrderVatDecisionRepository(database.db);
    const first = decision('current-a', 2027, 40_000);

    expect(await repository.record('workspace', first)).toEqual(first);
    expect(await repository.record('workspace', { ...first, destinationTaxation: true, thresholdNetPlnCents: 1 })).toEqual(first);
    expect(await repository.findByOrder('workspace', 'current-a')).toEqual(first);
    expect(await repository.findByOrder('other', 'current-a')).toBeNull();
  });

  it('sums the threshold base per tax year and workspace and counts unconverted orders', async () => {
    const repository = createOrderVatDecisionRepository(database.db);
    await repository.record('workspace', decision('current-b', 2027, 2_500));
    await repository.record('workspace', decision('current-unconverted', 2027, null));
    await repository.record('workspace', decision('previous', 2026, 4_200_001));
    await repository.record('workspace', decision('older', 2025, 9_999_999));
    await repository.record('other', decision('other-tenant', 2027, 7_000_000));

    expect(await repository.thresholdTotals('workspace', 2027)).toEqual({
      currentYearNetPlnCents: 42_500,
      previousYearNetPlnCents: 4_200_001,
      unconvertedOrders: 1,
    });
    expect(await repository.thresholdTotals('workspace', 2029)).toEqual({ currentYearNetPlnCents: 0, previousYearNetPlnCents: 0, unconvertedOrders: 0 });
  });
});
