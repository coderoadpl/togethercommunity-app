import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CROSS_BORDER_VAT_DISABLED, err, exchangeRateUnavailable, ok, orderSchema, type Order } from '#core/domain/index.js';
import type { ViesConsultation } from '#core/domain/cross-border-vat.js';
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
  'registration-education-unknown-place': [['korunaEducationUnknownPlace', '2027-01-05', true], ['service', '2027-02-10', false]],
  'registration-mixed-unknown-place': [['korunaMixedUnknownPlace', '2027-01-05', true], ['service', '2027-02-10', false]],
} as const;
const registrationCases = [
  ['goods after the registration covered goods later than services', 'registration-goods-after-services', ['E2', 'E4', 'oss_registration_ended']],
  ['a service after a second registration ended', 'registration-renewed', ['E2', 'E2', 'oss_registration_ended']],
  ['services two years and more after the first covered sale', 'registration-long-ended', ['E2', 'oss_registration_ended', 'oss_registration_ended']],
  ['no sale of a workspace that never recorded a registration', 'registration-never-recorded', ['E1', 'E3']],
  ['a sale after the registration covered one in a currency without a PLN amount', 'registration-unsupported-currency', ['currency_unsupported', 'oss_registration_ended']],
  ['no sale after one outside the EU in a currency without a PLN amount', 'registration-unsupported-currency-outside-eu', ['currency_unsupported', 'E1']],
  ['a sale after the registered sale that crossed the threshold at its destination net', 'registration-crossing', ['E2', 'oss_registration_missing']],
  ['no sale after virtual education sold to an unknown place in a currency without a PLN amount', 'registration-education-unknown-place', ['currency_unsupported', 'E1']],
  ['a sale after virtual education sold with a download to an unknown place in a currency without a PLN amount', 'registration-mixed-unknown-place', ['currency_unsupported', 'oss_registration_ended']],
] as const;
const registrationTenants = registrationCases.map(([, tenantId]) => tenantId);
const overlapCases = [
  ['a later service', 'overlap-service', ['service', '2027-01-02'], ['service', '2027-01-04'], ['E1'], ['later_sale_decided_first']],
  ['later goods', 'overlap-goods', ['service', '2027-01-02'], ['goods', '2027-01-04'], ['E3'], ['later_sale_decided_first']],
  ['a sale of the same day', 'overlap-same-day', ['service', '2027-01-02'], ['service', '2027-01-02'], ['E1'], ['later_sale_decided_first']],
  ['a sale of the next year', 'overlap-next-year', ['service', '2027-12-30'], ['service', '2028-01-03'], ['E1'], ['later_sale_decided_first']],
  ['a later sale after one in a currency without a PLN amount', 'overlap-koruna', ['koruna', '2027-01-02'], ['service', '2027-01-04'], ['E1'], ['currency_unsupported', 'later_sale_decided_first']],
] as const;
const unaffectedOverlapCases = [
  ['a later sale to a business', 'overlap-business', ['service', '2027-01-02'], ['business', '2027-01-04'], ['B1'], ['E2']],
  ['a later sale of virtual education only', 'overlap-education', ['service', '2027-01-02'], ['education', '2027-01-04'], ['oss_registration_missing'], ['E2']],
  ['an earlier sale', 'overlap-earlier', ['service', '2027-01-02'], ['service', '2027-01-01'], ['E1'], ['E2']],
] as const;
const reverseOverlapTenant = 'overlap-reverse';
const simultaneousOverlapTenants = Array.from({ length: 8 }, (_, index) => `overlap-simultaneous-${String(index)}`);
const overlapTenants = [...overlapCases.map(([, id]) => id), ...unaffectedOverlapCases.map(([, id]) => id), reverseOverlapTenant, ...simultaneousOverlapTenants];
const attemptWorkspaces = ['attempts-second-first', 'attempts-first-first', 'attempts-simultaneous', 'attempt-crashed'] as const;
const followUpTenants = ['explicit-unsupported', 'supported-unknown', 'supported-unknown-overlap', 'free-download'] as const;
const noticeTenant = 'notices';
const allWorkspaces = [...followUpTenants, ...attemptWorkspaces, noticeTenant, ...workspaces, ...orderedWorkspaces, ...notCountingWorkspaces.map(([id]) => id), ...registrationTenants, ...overlapTenants];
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

const atUnknownPlace = (sold: Order): Order => ({ ...sold, billing: null, providerObjectIds: {} });

const withDownload = (sold: Order): Order => orderSchema.parse({
  ...sold,
  lines: sold.lines?.flatMap((line) => [{ ...line, grossCents: line.grossCents / 2 }, { ...line, grossCents: line.grossCents / 2, productType: 'digital_download' }]),
});

const businessSale = (tenantId: string, id: string, at: string): Order => orderSchema.parse({
  ...small(tenantId, id, at),
  billing: { nip: null, companyName: 'Example GmbH', address: 'Beispielstrasse 1', postalCode: '10115', city: 'Berlin', country: 'DE', euVatId: 'DE123456789' },
});

const koruna = (tenantId: string, id: string, at: string) => sale(tenantId, `${tenantId}-${id}`, 'CZK', 10_000, at);

const registrationSaleKinds = {
  business: businessSale,
  education: small,
  korunaEducationUnknownPlace: (tenantId: string, id: string, at: string) => atUnknownPlace(koruna(tenantId, id, at)),
  korunaMixedUnknownPlace: (tenantId: string, id: string, at: string) => atUnknownPlace(withDownload(koruna(tenantId, id, at))),
  service: small,
  goods: goodsSale,
  koruna,
  korunaOutsideEu: (tenantId: string, id: string, at: string) => sale(tenantId, `${tenantId}-${id}`, 'CZK', 10_000, at, 'US'),
  crossing: (tenantId: string, id: string, at: string) => sale(tenantId, `${tenantId}-${id}`, 'PLN', 5_000_000, at),
} as const;

const educationKinds: ReadonlySet<string> = new Set(['education', 'korunaEducationUnknownPlace', 'korunaMixedUnknownPlace']);

const registrationSale = (tenantId: string, id: string, kind: keyof typeof registrationSaleKinds, date: string, ossRegistered: boolean) => ({
  order: registrationSaleKinds[kind](tenantId, id, `${date}T10:00:00.000Z`),
  election: { ...settings, ossRegistered, courseSupplyClassification: educationKinds.has(kind) ? 'virtual_education' as const : 'electronic_service' as const },
});

const registrationSales = (tenantId: (typeof registrationTenants)[number]) => registrationWorkspaces[tenantId].map(([kind, date, ossRegistered], index) =>
  registrationSale(tenantId, String(index), kind, date, ossRegistered));

const overlappingSales = (tenantId: string) => {
  const [, , registered, unregistered] = [...overlapCases, ...unaffectedOverlapCases].find(([, id]) => id === tenantId) ?? overlapCases[0];
  return {
    registered: registrationSale(tenantId, 'b-registered', registered[0], registered[1], true),
    unregistered: registrationSale(tenantId, 'a-unregistered', unregistered[0], unregistered[1], false),
    nextRegistered: registrationSale(tenantId, 'c-registered', 'service', registered[1], true),
    nextUnregistered: registrationSale(tenantId, 'd-unregistered', 'service', '2028-02-01', false),
  };
};

const attemptedSales = (tenantId: string) => ({
  attempted: registrationSale(tenantId, 'attempted', 'service', '2027-01-02', true),
  later: registrationSale(tenantId, 'later', 'service', '2027-01-04', false),
});

const noticeSales = {
  second: registrationSale(noticeTenant, 'second', 'service', '2027-01-02', true),
  third: registrationSale(noticeTenant, 'third', 'service', '2027-01-03', true),
  fourth: registrationSale(noticeTenant, 'fourth', 'service', '2027-01-04', false),
  fifth: registrationSale(noticeTenant, 'fifth', 'service', '2027-01-05', false),
};

const confirmedBusiness: ViesConsultation = { status: 'valid', countryCode: 'DE', vatNumber: '123456789', name: 'Example GmbH', requestIdentifier: null, requestDate: '2026-12-21', checkedAt: paidAt };

const salesFor = (tenantId: (typeof orderedWorkspaces)[number]): Order[] => {
  if (tenantId.startsWith('dated')) return datedSales(tenantId);
  if (tenantId.startsWith('tied-mixed')) return tiedMixedSales(tenantId);
  if (tenantId.startsWith('tied')) return tiedSales(tenantId);
  if (tenantId.startsWith('mixed')) return mixedSales(tenantId);
  return pendingLaterSales(tenantId);
};

const ledger = (overrides: Partial<Pick<CrossBorderVatDeps, 'paymentCountry' | 'vies'>> = {}) => {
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
    ...overrides,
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
  await database.db.insert(orders).values([...workspaces.flatMap((tenantId) => Object.values(salesOf(tenantId))), ...orderedWorkspaces.flatMap(salesFor), ...notCountingWorkspaces.flatMap(([tenantId, country]) => Object.values(notCountingSales(tenantId, country))), ...registrationTenants.flatMap((tenantId) => registrationSales(tenantId).map((sold) => sold.order)), ...overlapTenants.flatMap((tenantId) => Object.values(overlappingSales(tenantId)).map((sold) => sold.order)), ...attemptWorkspaces.flatMap((tenantId) => Object.values(attemptedSales(tenantId)).map((sold) => sold.order)), ...Object.values(noticeSales).map((sold) => sold.order)]);
});

afterAll(async () => { await database?.close(); });

describe('OSS threshold ledger through the decision code and the local database', () => {
  it('starts the explicit binding with a qualifying unsupported-currency sale without inventing a PLN amount', async () => {
    const tenantId = 'explicit-unsupported';
    const sold = koruna(tenantId, 'sale', '2026-12-31T23:00:00.000Z');
    await database.db.insert(orders).values(sold);
    const h = ledger();
    expect(await h.run(tenantId, sold, { ...settings, destinationTaxationChosen: true })).toMatchObject({ ok: true, value: { status: 'manual', thresholdNetPlnCents: null } });
    expect(await h.deps.decisions.firstDestinationChoiceSaleDate(tenantId)).toBe('2027-01-01');
    expect(await h.deps.decisions.thresholdTotals(tenantId, 'live', 2027, null)).toMatchObject({ currentYearNetPlnCents: 0 });
  });

  it('keeps a supported-currency sale at an unknown place covered rather than recording a known zero', async () => {
    const tenantId = 'supported-unknown';
    const sold = atUnknownPlace(small(tenantId, 'unknown', '2026-12-31T23:00:00.000Z'));
    await database.db.insert(orders).values(sold);
    const h = ledger();
    expect(await h.run(tenantId, sold)).toMatchObject({ ok: true, value: { status: 'manual', thresholdNetPlnCents: null, manualReasons: [{ reason: 'billing_country_missing' }] } });
    expect(await h.deps.decisions.thresholdTotals(tenantId, 'live', 2027, null)).toMatchObject({ soldUnderOssRegistration: true });
    const later = small(tenantId, 'later', '2027-01-02T10:00:00Z');
    await database.db.insert(orders).values(later);
    expect(await h.run(tenantId, later, { ...settings, ossRegistered: false })).toMatchObject({ ok: true, value: { status: 'manual', manualReasons: [{ reason: 'oss_registration_ended' }] } });
  });

  it.each([false, true])('does not let a free download beside paid virtual education start a binding at unknown place=%s', async (unknownPlace) => {
    const tenantId = 'free-download';
    const original = koruna(tenantId, String(unknownPlace), '2026-12-31T23:00:00.000Z');
    const mixed = { ...original, lines: original.lines?.flatMap((line) => [line, { ...line, productType: 'digital_download' as const, grossCents: 0 }]) };
    const sold = unknownPlace ? atUnknownPlace(mixed) : mixed;
    await database.db.insert(orders).values(sold);
    const h = ledger();
    expect(await h.run(tenantId, sold, { ...settings, destinationTaxationChosen: true, courseSupplyClassification: 'virtual_education' })).toMatchObject({ ok: true, value: { status: 'manual', thresholdNetPlnCents: 0, manualReasons: [{ reason: 'currency_unsupported' }] } });
    expect(await h.deps.decisions.firstDestinationChoiceSaleDate(tenantId)).toBeNull();
    expect(await h.deps.decisions.thresholdTotals(tenantId, 'live', 2027, null)).toMatchObject({ soldUnderOssRegistration: false });
  });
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

  const pausedInCardLookup = (country: string | null = 'DE') => {
    let reached = () => {};
    let resume = () => {};
    const paused = new Promise<void>((resolve) => { reached = resolve; });
    const resumed = new Promise<void>((resolve) => { resume = resolve; });
    const h = ledger({ paymentCountry: { cardCountry: async () => { reached(); await resumed; return country; } } });
    h.restoreRate();
    return { run: h.run, paused, resume: () => { resume(); } };
  };
  const rowsOrReasons = (result: Awaited<ReturnType<typeof decideStoredOrderVat>>): string[] => {
    if (!result.ok) return [result.error.code];
    return result.value.status === 'decided' ? result.value.lines.map((line) => line.row) : result.value.manualReasons.map((manual) => manual.reason);
  };
  const decideUnregisteredDuringRegistered = async (tenantId: string) => {
    const { registered, unregistered } = overlappingSales(tenantId);
    const slow = pausedInCardLookup();
    const quick = ledger({ vies: { checkVatNumber: async () => confirmedBusiness } });
    quick.restoreRate();
    const started = slow.run(tenantId, registered.order, registered.election);
    await slow.paused;
    const overtaking = await quick.run(tenantId, unregistered.order, unregistered.election);
    slow.resume();
    const resumed = await started;
    expect(await quick.run(tenantId, unregistered.order, unregistered.election)).toEqual(overtaking);
    return { overtaking: rowsOrReasons(overtaking), resumed: rowsOrReasons(resumed), quick };
  };

  it('names the later Polish-VAT sale overtaking a registered PLN sale at an unknown place', async () => {
    const tenantId = 'supported-unknown-overlap';
    const registered = { ...small(tenantId, 'registered', '2027-01-01T10:00:00.000Z'), billing: null };
    const later = small(tenantId, 'later', '2027-01-02T10:00:00.000Z');
    await database.db.insert(orders).values([registered, later]);
    const slow = pausedInCardLookup(null);
    const quick = ledger();
    quick.restoreRate();
    const started = slow.run(tenantId, registered, settings);
    await slow.paused;
    try {
      expect(rowsOrReasons(await quick.run(tenantId, later, { ...settings, ossRegistered: false }))).toEqual(['E1']);
    } finally { slow.resume(); }
    const result = await started;
    expect(result).toMatchObject({ ok: true, value: { status: 'manual', thresholdNetPlnCents: null, manualReasons: expect.arrayContaining([
      { reason: 'billing_country_missing', lineIndex: null, country: null },
      { reason: 'later_sale_decided_first', lineIndex: null, country: null, laterOrderIds: [later.id] },
    ]) } });
    expect(await quick.deps.decisions.findByOrder(tenantId, later.id)).toMatchObject({ status: 'decided', lines: [{ row: 'E1' }] });
  });

  it.each(overlapCases)('asks staff to reconcile the first registered sale with %s that got Polish VAT while it was being decided', async (_, tenantId, _registered, _unregistered, overtaking, resumed) => {
    const result = await decideUnregisteredDuringRegistered(tenantId);
    expect(result).toMatchObject({ overtaking, resumed });

    const { nextRegistered, nextUnregistered } = overlappingSales(tenantId);
    expect(rowsOrReasons(await result.quick.run(tenantId, nextRegistered.order, nextRegistered.election))).toEqual(['E2']);
    expect(rowsOrReasons(await result.quick.run(tenantId, nextUnregistered.order, nextUnregistered.election))).toEqual(['oss_registration_ended']);
  });

  it.each(unaffectedOverlapCases)('decides the first registered sale when it was overtaken by %s', async (_, tenantId, _registered, _unregistered, overtaking, resumed) => {
    expect(await decideUnregisteredDuringRegistered(tenantId)).toMatchObject({ overtaking, resumed });
  });

  it('holds the unregistered sale when the registered one is stored during its card lookup', async () => {
    const { registered, unregistered } = overlappingSales(reverseOverlapTenant);
    const slow = pausedInCardLookup();
    const quick = ledger();
    quick.restoreRate();
    const started = slow.run(reverseOverlapTenant, unregistered.order, unregistered.election);
    await slow.paused;

    expect(rowsOrReasons(await quick.run(reverseOverlapTenant, registered.order, registered.election))).toEqual(['E2']);
    slow.resume();
    expect(rowsOrReasons(await started)).toEqual(['oss_registration_ended']);
  });

  it('never lets a registered and a later unregistered sale decided at the same moment both pass', async () => {
    const outcomes = await Promise.all(simultaneousOverlapTenants.map(async (tenantId) => {
      const { registered, unregistered } = overlappingSales(tenantId);
      const slow = pausedInCardLookup();
      const started = [registered, unregistered].map((sold) => slow.run(tenantId, sold.order, sold.election));
      await slow.paused;
      slow.resume();
      return (await Promise.all(started)).map(rowsOrReasons);
    }));

    for (const outcome of outcomes) {
      expect([[['later_sale_decided_first'], ['E1']], [['E2'], ['oss_registration_ended']]]).toContainEqual(outcome);
    }
  });

  const unregistered = { ...settings, ossRegistered: false };

  it.each([
    ['the second attempt finishes first', 'attempts-second-first'],
    ['the first attempt finishes first', 'attempts-first-first'],
  ] as const)('decides an order under the election of its first attempt when the registration is removed meanwhile and %s', async (_, tenantId) => {
    const { attempted, later } = attemptedSales(tenantId);
    const first = pausedInCardLookup();
    const second = pausedInCardLookup();
    const finishing = tenantId === 'attempts-second-first' ? [second, first] : [first, second];

    const firstAttempt = first.run(tenantId, attempted.order, attempted.election);
    await first.paused;
    const secondAttempt = second.run(tenantId, attempted.order, unregistered);
    await second.paused;
    for (const attempt of finishing) {
      attempt.resume();
      await (attempt === first ? firstAttempt : secondAttempt);
    }

    expect((await Promise.all([firstAttempt, secondAttempt])).map(rowsOrReasons)).toEqual([['E2'], ['E2']]);
    const quick = ledger();
    quick.restoreRate();
    expect(rowsOrReasons(await quick.run(tenantId, later.order, later.election))).toEqual(['oss_registration_ended']);
  });

  it('gives attempts for one order that start at the same moment one election', async () => {
    const tenantId = 'attempts-simultaneous';
    const { attempted } = attemptedSales(tenantId);
    const h = ledger();
    h.restoreRate();

    const results = await Promise.all([attempted.election, unregistered, attempted.election, unregistered].map((election) => h.run(tenantId, attempted.order, election)));

    const stored = await h.deps.decisions.findByOrder(tenantId, attempted.order.id);
    expect(stored).toMatchObject({ status: 'decided' });
    expect(results).toEqual(results.map(() => ok(stored)));
  });

  it('keeps an interrupted election retryable and outside monetary totals while exposing its potential binding', async () => {
    const tenantId = 'attempt-crashed';
    const { attempted, later } = attemptedSales(tenantId);
    const broken = ledger({ paymentCountry: { cardCountry: async () => { throw new Error('Card lookup broke off'); } } });
    broken.restoreRate();
    const chosen = { ...attempted.election, destinationTaxationChosen: true };
    await expect(broken.run(tenantId, attempted.order, chosen)).rejects.toThrow('Card lookup broke off');

    const h = ledger();
    h.restoreRate();
    expect(await h.deps.decisions.findByOrder(tenantId, attempted.order.id)).toMatchObject({ status: 'pending', pendingReason: null, thresholdNetPlnCents: 0, settings: chosen });
    expect(await h.deps.decisions.firstDestinationChoiceSaleDate(tenantId)).toBeNull();
    for (const taxYear of [2027, 2028]) {
      expect(await h.deps.decisions.thresholdTotals(tenantId, 'live', taxYear, null)).toEqual({
        currentYearNetPlnCents: 0, previousYearNetPlnCents: 0, currentYearExceeded: false, previousYearExceeded: false, pendingOrders: 0, manualOrders: 0,
        laterFinalSalesReachPlnCents: null, soldUnderOssRegistration: false, laterPolishVatOrderIds: [], pendingRegistrationOrders: 1,
      });
    }
    expect(rowsOrReasons(await h.run(tenantId, later.order, later.election))).toEqual(['E1']);
    expect(await h.run(tenantId, attempted.order, unregistered)).toMatchObject({
      ok: true, value: { status: 'manual', settings: chosen, manualReasons: [{ reason: 'later_sale_decided_first', laterOrderIds: [later.order.id] }] },
    });
  });

  it('names every later sale that kept Polish VAT to staff, once', async () => {
    const h = ledger();
    h.restoreRate();
    const decide = async ({ order, election }: (typeof noticeSales)[keyof typeof noticeSales]) => h.run(noticeTenant, order, election);
    expect((await Promise.all([noticeSales.fifth, noticeSales.fourth].map(decide))).map(rowsOrReasons)).toEqual([['E1'], ['E1']]);

    expect(await decide(noticeSales.second)).toMatchObject({ ok: true, value: { status: 'manual', manualReasons: [
      { reason: 'later_sale_decided_first', lineIndex: null, country: null, laterOrderIds: [noticeSales.fourth.order.id, noticeSales.fifth.order.id] },
    ] } });
    expect(rowsOrReasons(await decide(noticeSales.third))).toEqual(['E2']);
  });
});
