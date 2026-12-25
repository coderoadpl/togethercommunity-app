import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CROSS_BORDER_VAT_DISABLED, err, exchangeRateUnavailable, ok, orderSchema, type Order } from '#core/domain/index.js';
import { decideStoredOrderVat, type CrossBorderVatDeps } from '#core/server/index.js';

import { createOrderVatDecisionRepository } from './order-vat-decisions.js';
import { members, orders, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const paidAt = '2026-12-21T10:00:00.000Z';
const workspaces = ['forward', 'backward'] as const;
const orderedWorkspaces = ['dated-position', 'dated-reverse', 'dated-stored-out-of-time', 'tied-position', 'tied-reverse', 'mixed-position', 'mixed-shuffled', 'tied-mixed-position', 'tied-mixed-shuffled', 'pending-later'] as const;
const notCountingWorkspaces = [['buyer-outside-eu', 'US'], ['buyer-domestic', 'PL']] as const;
const registrationWorkspaces = {
  'registration-goods-after-services': [['service', '2027-01-05', true], ['goods', '2028-12-01', true], ['goods', '2029-03-01', false]],
  'registration-renewed': [['service', '2027-01-05', true], ['service', '2030-01-10', true], ['service', '2030-04-15', false]],
  'registration-long-ended': [['service', '2027-01-05', true], ['service', '2029-01-05', false], ['service', '2029-03-10', false]],
  'registration-never-recorded': [['service', '2027-01-05', false], ['goods', '2029-03-01', false]],
  'registration-unsupported-currency': [['koruna', '2027-01-05', true], ['service', '2027-02-10', false]],
  'registration-unsupported-currency-outside-eu': [['korunaOutsideEu', '2027-01-05', true], ['service', '2027-02-10', false]],
  'registration-crossing': [['crossing', '2027-01-05', true], ['service', '2027-02-10', false]],
} as const;
const registrationCases = [
  ['goods after the registration covered goods later than services', 'registration-goods-after-services', ['E2', 'E4', 'oss_registration_ended']],
  ['a service after a second registration ended', 'registration-renewed', ['E2', 'E2', 'oss_registration_ended']],
  ['services two years and more after the first covered sale', 'registration-long-ended', ['E2', 'oss_registration_ended', 'oss_registration_ended']],
  ['no sale of a workspace that never recorded a registration', 'registration-never-recorded', ['E1', 'E3']],
  ['a sale after the registration covered one in a currency without a PLN amount', 'registration-unsupported-currency', ['currency_unsupported', 'oss_registration_ended']],
  ['no sale after one outside the EU in a currency without a PLN amount', 'registration-unsupported-currency-outside-eu', ['currency_unsupported', 'E1']],
  ['a sale after the registered sale that crossed the threshold at its destination net', 'registration-crossing', ['E2', 'oss_registration_missing']],
] as const;
const registrationTenants = registrationCases.map(([, tenantId]) => tenantId);
const allWorkspaces = [...workspaces, ...orderedWorkspaces, ...notCountingWorkspaces.map(([id]) => id), ...registrationTenants];
const settings = { ...CROSS_BORDER_VAT_DISABLED, enabled: true, ossRegistered: true, vatUeRegistered: true };
let database: Awaited<ReturnType<typeof createTestDatabase>>;

const sale = (tenantId: string, id: string, currency: 'EUR' | 'PLN' | 'CZK', grossCents: number, at = paidAt, country = 'DE'): Order => orderSchema.parse({
  id, tenantId, memberId: `${tenantId}-member`, productId: `${tenantId}-product`, priceId: null, kind: 'one_time', status: 'paid', amountCents: grossCents, currency,
  provider: 'simulated', providerObjectIds: { paymentIntent: `${country}_${id}` }, couponId: null, discountCents: 0, createdAt: at, paidAt: at, mode: 'live',
  billing: { nip: null, companyName: '', address: 'Beispielstrasse 1', postalCode: '10115', city: 'Berlin', country },
  lines: [{ productId: `${tenantId}-product`, name: 'Course', productType: 'course', grossCents, netCents: 0, vatRate: 23, vatCents: 0, vatExemptionBasis: null, issuedCount: null }],
});

const salesOf = (tenantId: string) => ({
  a: sale(tenantId, `${tenantId}-a`, 'EUR', 1_000_000),
  b: sale(tenantId, `${tenantId}-b`, 'EUR', 1_000_000),
  c: sale(tenantId, `${tenantId}-c`, 'PLN', 10_000),
});

const big = (tenantId: string, id: string, at: string) => sale(tenantId, `${tenantId}-${id}`, 'EUR', 1_000_000, at);
const small = (tenantId: string, id: string, at: string) => sale(tenantId, `${tenantId}-${id}`, 'PLN', 10_000, at);
const december = (day: number) => `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`;

const datedSales = (tenantId: string) => [big(tenantId, 'a', december(1)), big(tenantId, 'b', december(2)), small(tenantId, 'c', december(3)), big(tenantId, 'd', december(4))];
const tiedSales = (tenantId: string) => [big(tenantId, 'a', december(5)), big(tenantId, 'b', december(5)), small(tenantId, 'c', december(5)), big(tenantId, 'd', december(5))];
const mixedSales = (tenantId: string) => [small(tenantId, 'a', december(1)), big(tenantId, 'b', december(2)), big(tenantId, 'c', december(3))];
const tiedMixedSales = (tenantId: string) => [small(tenantId, 'a', december(5)), big(tenantId, 'b', december(5)), big(tenantId, 'c', december(5))];
const pendingLaterSales = (tenantId: string) => [big(tenantId, 'a', december(1)), big(tenantId, 'b', december(2))];

const notCountingSales = (tenantId: string, country: string) => ({
  notCounting: sale(tenantId, `${tenantId}-a`, 'EUR', 1_000_000, december(1), country),
  counting: small(tenantId, 'b', december(2)),
  countingWithoutRate: big(tenantId, 'c', december(3)),
});

const goodsSale = (tenantId: string, id: string, at: string): Order => {
  const course = small(tenantId, id, at);
  return orderSchema.parse({
    ...course,
    lines: course.lines?.map((line) => ({ ...line, productType: 'physical' })),
    shipping: {
      rateId: 'courier', label: 'Courier', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: null, phone: null,
      address: { name: 'Buyer', line1: 'Beispielstrasse 1', line2: null, postalCode: '10115', city: 'Berlin', country: 'DE' },
    },
  });
};

const registrationSaleKinds = {
  service: small,
  goods: goodsSale,
  koruna: (tenantId: string, id: string, at: string) => sale(tenantId, `${tenantId}-${id}`, 'CZK', 10_000, at),
  korunaOutsideEu: (tenantId: string, id: string, at: string) => sale(tenantId, `${tenantId}-${id}`, 'CZK', 10_000, at, 'US'),
  crossing: (tenantId: string, id: string, at: string) => sale(tenantId, `${tenantId}-${id}`, 'PLN', 5_000_000, at),
} as const;

const registrationSales = (tenantId: (typeof registrationTenants)[number]) => registrationWorkspaces[tenantId].map(([kind, date, ossRegistered], index) => ({
  order: registrationSaleKinds[kind](tenantId, String(index), `${date}T10:00:00.000Z`),
  election: { ...settings, ossRegistered },
}));

const salesFor = (tenantId: (typeof orderedWorkspaces)[number]): Order[] => {
  if (tenantId.startsWith('dated')) return datedSales(tenantId);
  if (tenantId.startsWith('tied-mixed')) return tiedMixedSales(tenantId);
  if (tenantId.startsWith('tied')) return tiedSales(tenantId);
  if (tenantId.startsWith('mixed')) return mixedSales(tenantId);
  return pendingLaterSales(tenantId);
};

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
    paymentCountry: { cardCountry: async (_tenantId, _mode, paymentIntentId) => paymentIntentId.slice(0, 2) },
    clock: { nowIso: () => paidAt },
  };
  const run = (tenantId: string, order: Order, election = settings) => decideStoredOrderVat({ tenantId, order, settings: election, workspaceVat: { kind: 'rate', percent: 23 }, sellerVatExempt: false, requesterNip: null }, deps);
  return { deps, run, restoreRate: () => { rateUp = true; } };
};

beforeAll(async () => {
  database = await createTestDatabase('together_cross_border_ledger', baseDatabaseUrl);
  await database.db.insert(tenants).values(allWorkspaces.map((id) => ({ id, slug: id, name: id, createdAt: paidAt })));
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.org', name: 'Buyer' });
  await database.db.insert(members).values(allWorkspaces.map((tenantId) => ({ id: `${tenantId}-member`, tenantId, userId: 'buyer', email: 'buyer@example.org', displayName: 'Buyer', createdAt: paidAt })));
  await database.db.insert(products).values(allWorkspaces.map((tenantId) => ({ id: `${tenantId}-product`, tenantId, type: 'course' as const, description: '', slug: 'course', title: 'Course', priceCents: 10_000, currency: 'EUR', createdAt: paidAt })));
  await database.db.insert(orders).values([...workspaces.flatMap((tenantId) => Object.values(salesOf(tenantId))), ...orderedWorkspaces.flatMap(salesFor), ...notCountingWorkspaces.flatMap(([tenantId, country]) => Object.values(notCountingSales(tenantId, country))), ...registrationTenants.flatMap((tenantId) => registrationSales(tenantId).map((sold) => sold.order))]);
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

  const outcome = async (tenantId: string, order: Order) => {
    const stored = await ledger().deps.decisions.findByOrder(tenantId, order.id);
    return stored === null ? null : {
      status: stored.status,
      thresholdNetPlnCents: stored.thresholdNetPlnCents,
      thresholdExceeded: stored.thresholdExceeded,
      destinationTaxation: stored.destinationTaxation,
      rows: stored.lines.map((line) => line.row),
      manualReasons: stored.manualReasons.map((manual) => manual.reason),
    };
  };
  const decideInOrder = async (tenantId: string, sales: readonly Order[], order: readonly number[]) => {
    const h = ledger();
    h.restoreRate();
    for (const index of order) {
      const sold = sales[index];
      if (sold !== undefined) await h.run(tenantId, sold);
    }
    return Promise.all(sales.map(async (sold) => outcome(tenantId, sold)));
  };

  it.each([
    ['distinct tax points', 'dated-position', 'dated-reverse'],
    ['equal tax points ordered by order id', 'tied-position', 'tied-reverse'],
  ] as const)('sends an earlier sale that would move a later decided crossing to manual handling and counts it afterwards, %s', async (_, positionTenant, reverseTenant) => {
    const sequential = await decideInOrder(positionTenant, salesFor(positionTenant), [0, 1, 2, 3]);
    expect(sequential).toMatchObject([
      { status: 'decided', thresholdExceeded: false, rows: ['E1'] },
      { status: 'decided', thresholdExceeded: true, rows: ['E2'] },
      { status: 'decided', thresholdExceeded: true, rows: ['E2'] },
      { status: 'decided', thresholdExceeded: true, rows: ['E2'] },
    ]);

    const reverse = await decideInOrder(reverseTenant, salesFor(reverseTenant), [2, 1, 0, 3]);
    expect(reverse).toMatchObject([
      { status: 'manual', thresholdNetPlnCents: 3_252_032, thresholdExceeded: false, manualReasons: ['later_sale_decided_first'] },
      { status: 'decided', thresholdNetPlnCents: 3_252_032, thresholdExceeded: false, rows: ['E1'], manualReasons: [] },
      { status: 'decided', thresholdNetPlnCents: 8_130, thresholdExceeded: false, rows: ['E1'], manualReasons: [] },
      { status: 'decided', thresholdNetPlnCents: 3_252_032, thresholdExceeded: true, rows: ['E2'], manualReasons: [] },
    ]);
    expect(await ledger().deps.decisions.thresholdTotals(reverseTenant, 'live', 2026, null)).toMatchObject({ currentYearNetPlnCents: 9_764_226, currentYearExceeded: true, manualOrders: 1 });
  });

  it('computes the later-sale check in time order when the stored rows were written out of time order', async () => {
    const decided = await decideInOrder('dated-stored-out-of-time', salesFor('dated-stored-out-of-time'), [0, 3, 1, 2]);
    expect(decided).toMatchObject([
      { status: 'decided', thresholdExceeded: false, rows: ['E1'], manualReasons: [] },
      { status: 'manual', thresholdExceeded: true, manualReasons: ['later_sale_decided_first'] },
      { status: 'decided', thresholdNetPlnCents: 8_130, thresholdExceeded: true, rows: ['E2'], manualReasons: [] },
      { status: 'decided', thresholdExceeded: true, rows: ['E2'], manualReasons: [] },
    ]);
  });

  it.each([
    ['distinct tax points', 'mixed-position', 'mixed-shuffled'],
    ['equal tax points ordered by order id', 'tied-mixed-position', 'tied-mixed-shuffled'],
  ] as const)('matches the sequential computation by position when an earlier sale decided late changes no final decision, %s', async (_, positionTenant, shuffledTenant) => {
    const sequential = await decideInOrder(positionTenant, salesFor(positionTenant), [0, 1, 2]);
    expect(sequential).toMatchObject([
      { status: 'decided', thresholdExceeded: false, rows: ['E1'] },
      { status: 'decided', thresholdExceeded: false, rows: ['E1'] },
      { status: 'decided', thresholdExceeded: true, rows: ['E2'] },
    ]);
    expect(await decideInOrder(shuffledTenant, salesFor(shuffledTenant), [1, 2, 0])).toEqual(sequential);
  });

  it('decides an earlier sale while a later-positioned sale waits for its rate', async () => {
    const [a, b] = salesFor('pending-later');
    if (a === undefined || b === undefined) throw new Error('Missing fixture sales');
    const h = ledger();
    expect(await h.run('pending-later', b)).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    h.restoreRate();
    expect(await h.run('pending-later', a)).toMatchObject({ ok: true, value: { status: 'decided', thresholdExceeded: false } });
    expect(await h.run('pending-later', b)).toMatchObject({ ok: true, value: { status: 'decided', thresholdExceeded: true } });
  });

  it.each(notCountingWorkspaces)('neither holds a counting sale nor starts the binding period with a pending sale that does not count, %s', async (tenantId, country) => {
    const { notCounting, counting, countingWithoutRate } = notCountingSales(tenantId, country);
    const chosen = { ...settings, destinationTaxationChosen: true };
    const h = ledger();

    expect(await h.run(tenantId, notCounting, chosen)).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    expect(await h.deps.decisions.findByOrder(tenantId, notCounting.id)).toMatchObject({ status: 'pending' });
    expect.soft(await h.deps.decisions.firstDestinationChoiceSaleDate(tenantId)).toBeNull();
    expect.soft(await h.deps.decisions.thresholdTotals(tenantId, 'live', 2026, null)).toMatchObject({ pendingOrders: 0 });
    expect.soft(await h.deps.decisions.thresholdTotals(tenantId, 'live', 2027, null)).toMatchObject({ pendingOrders: 0 });
    expect.soft(await h.run(tenantId, counting)).toMatchObject({ ok: true, value: { status: 'decided', lines: [{ row: 'E1' }] } });

    expect(await h.run(tenantId, countingWithoutRate, chosen)).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    expect(await h.deps.decisions.firstDestinationChoiceSaleDate(tenantId)).toBe('2026-12-03');
    expect(await h.deps.decisions.thresholdTotals(tenantId, 'live', 2026, null)).toMatchObject({ pendingOrders: 1 });

    h.restoreRate();
    expect(await h.run(tenantId, notCounting)).toMatchObject({ ok: true, value: { status: 'decided', thresholdNetPlnCents: 0 } });
  });

  it.each(registrationCases)('sends to manual handling, once no registration is recorded, %s', async (_, tenantId, expected) => {
    const h = ledger();
    h.restoreRate();
    const results: (string | undefined)[] = [];
    for (const sold of registrationSales(tenantId)) {
      const decision = await h.run(tenantId, sold.order, sold.election);
      results.push(decision.ok ? decision.value.lines[0]?.row ?? decision.value.manualReasons[0]?.reason : decision.error.code);
    }
    expect(results).toEqual(expected);
  });
});
