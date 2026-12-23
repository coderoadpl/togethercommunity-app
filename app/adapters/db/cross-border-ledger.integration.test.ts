import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CROSS_BORDER_VAT_DISABLED, err, exchangeRateUnavailable, ok, orderSchema, type Order } from '#core/domain/index.js';
import { decideStoredOrderVat, type CrossBorderVatDeps } from '#core/server/index.js';

import { createOrderVatDecisionRepository } from './order-vat-decisions.js';
import { members, orders, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const paidAt = '2026-12-21T10:00:00.000Z';
const workspaces = ['forward', 'backward'] as const;
const settings = { ...CROSS_BORDER_VAT_DISABLED, enabled: true, ossRegistered: true, vatUeRegistered: true };
let database: Awaited<ReturnType<typeof createTestDatabase>>;

const sale = (tenantId: string, id: string, currency: 'EUR' | 'PLN', grossCents: number): Order => orderSchema.parse({
  id, tenantId, memberId: `${tenantId}-member`, productId: `${tenantId}-product`, priceId: null, kind: 'one_time', status: 'paid', amountCents: grossCents, currency,
  provider: 'simulated', providerObjectIds: { paymentIntent: `pi_${id}` }, couponId: null, discountCents: 0, createdAt: paidAt, paidAt, mode: 'live',
  billing: { nip: null, companyName: '', address: 'Beispielstrasse 1', postalCode: '10115', city: 'Berlin', country: 'DE' },
  lines: [{ productId: `${tenantId}-product`, name: 'Course', productType: 'course', grossCents, netCents: 0, vatRate: 23, vatCents: 0, vatExemptionBasis: null, issuedCount: null }],
});

const salesOf = (tenantId: string) => ({
  a: sale(tenantId, `${tenantId}-a`, 'EUR', 1_000_000),
  b: sale(tenantId, `${tenantId}-b`, 'EUR', 1_000_000),
  c: sale(tenantId, `${tenantId}-c`, 'PLN', 10_000),
});

const ledger = () => {
  let rateUp = false;
  const deps: CrossBorderVatDeps = {
    decisions: createOrderVatDecisionRepository(database.db),
    exchangeRates: {
      midRateBefore: async (currency, taxPointDate) => rateUp
        ? ok({ source: 'NBP_A', currency, tableNumber: '246/A/NBP/2026', effectiveDate: '2026-12-18', rate: '4.0000', rateScaled: 40_000, taxPointDate, fetchedAt: paidAt })
        : err(exchangeRateUnavailable('NBP is unavailable')),
    },
    vies: { checkVatNumber: async () => { throw new Error('No VIES consultation expected'); } },
    paymentCountry: { cardCountry: async () => 'DE' },
    clock: { nowIso: () => paidAt },
  };
  const run = (tenantId: string, order: Order) => decideStoredOrderVat({ tenantId, order, settings, fallbackVat: { kind: 'rate', percent: 23 }, sellerVatExempt: false, requesterNip: null }, deps);
  return { deps, run, restoreRate: () => { rateUp = true; } };
};

beforeAll(async () => {
  database = await createTestDatabase('together_cross_border_ledger', baseDatabaseUrl);
  await database.db.insert(tenants).values(workspaces.map((id) => ({ id, slug: id, name: id, createdAt: paidAt })));
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.org', name: 'Buyer' });
  await database.db.insert(members).values(workspaces.map((tenantId) => ({ id: `${tenantId}-member`, tenantId, userId: 'buyer', email: 'buyer@example.org', displayName: 'Buyer', createdAt: paidAt })));
  await database.db.insert(products).values(workspaces.map((tenantId) => ({ id: `${tenantId}-product`, tenantId, type: 'course' as const, description: '', slug: 'course', title: 'Course', priceCents: 10_000, currency: 'EUR', createdAt: paidAt })));
  await database.db.insert(orders).values(workspaces.flatMap((tenantId) => Object.values(salesOf(tenantId))));
});

afterAll(async () => { await database?.close(); });

describe('OSS threshold ledger through the decision code and the local database', () => {
  it.each(workspaces)('resolves two pending sales and the sale they hold when retried %s, matching a sequential computation', async (tenantId) => {
    const { a, b, c } = salesOf(tenantId);
    const h = ledger();
    for (const order of [a, b, c]) expect(await h.run(tenantId, order)).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    expect(await h.deps.decisions.findByOrder(tenantId, c.id)).toMatchObject({ status: 'pending', pendingReason: 'earlier_sale_pending' });

    h.restoreRate();
    const retries = tenantId === 'forward' ? [a, b, c] : [c, b, a];
    for (let pass = 0; pass < retries.length; pass += 1) for (const order of retries) await h.run(tenantId, order);

    expect(await Promise.all([a, b, c].map((order) => h.deps.decisions.findByOrder(tenantId, order.id)))).toMatchObject([
      { status: 'decided', thresholdNetPlnCents: 3_252_032, thresholdExceeded: false, lines: [{ row: 'E1' }] },
      { status: 'decided', thresholdNetPlnCents: 3_252_032, thresholdExceeded: true, lines: [{ row: 'E2' }] },
      { status: 'decided', thresholdNetPlnCents: 8_130, thresholdExceeded: true, lines: [{ row: 'E2' }] },
    ]);
    expect(await h.deps.decisions.thresholdTotals(tenantId, 'live', 2026, null)).toMatchObject({ currentYearNetPlnCents: 6_512_194, currentYearExceeded: true, pendingOrders: 0 });
  });
});
