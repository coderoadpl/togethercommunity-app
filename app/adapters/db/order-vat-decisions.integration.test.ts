import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CROSS_BORDER_VAT_DISABLED, ok, orderSchema } from '#core/domain/index.js';
import { OSS_THRESHOLD_PLN_CENTS, type OrderVatDecision } from '#core/domain/cross-border-vat.js';
import type { OssThresholdTotals } from '#core/server/index.js';
import { createOrderVatDecisionsFake } from '#core/server/testing/order-vat-decisions-fake.js';

import { createOrderVatDecisionRepository } from './order-vat-decisions.js';
import { members, orders, orderVatDecisions, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2027-01-02T10:00:00.000Z';
const raceOrderIds = Array.from({ length: 10 }, (_, index) => `race-${String(index)}`);
const amountUnknown: Partial<OrderVatDecision> = { status: 'manual', currency: 'CZK', thresholdNetPlnCents: null, manualReasons: [{ reason: 'currency_unsupported', lineIndex: null, country: null }] };
const amountUnknownOutsideScope: [string, Partial<OrderVatDecision>][] = [
  ['unknown-amount-outside-eu', { buyerCountry: 'US' }],
  ['unknown-amount-delivered-outside-eu', { buyerCountry: 'US', deliveryCountry: 'CH' }],
  ['unknown-amount-domestic', { buyerCountry: 'PL' }],
  ['unknown-amount-domestic-delivered-outside-eu', { buyerCountry: 'PL', deliveryCountry: 'US' }],
];
const registeredOrderIds = [...amountUnknownOutsideScope.map(([orderId]) => orderId), 'registered-2026', 'registered-business', 'registered-unsupported-currency-outside', 'registered-pending-business', 'unregistered'];
const registered = { ...CROSS_BORDER_VAT_DISABLED, enabled: true, ossRegistered: true };
const coveredSales: [string, Partial<OrderVatDecision>][] = [
  ['covered-decided', {}],
  ['covered-manual', { status: 'manual' }],
  ['covered-pending', { status: 'pending', pendingReason: 'exchange_rate_unavailable', thresholdNetPlnCents: null }],
  ['covered-unsupported-currency', amountUnknown],
  ['covered-unknown-amount-buyer-unknown', { ...amountUnknown, buyerCountry: null }],
  ['covered-unknown-amount-buyer-unknown-delivered-outside-eu', { ...amountUnknown, buyerCountry: null, deliveryCountry: 'US' }],
  ['covered-unknown-amount-delivered-in-eu', { ...amountUnknown, buyerCountry: 'US', deliveryCountry: 'DE' }],
  ['covered-unknown-amount-domestic-buyer-delivered-in-eu', { ...amountUnknown, buyerCountry: 'PL', deliveryCountry: 'DE' }],
  ['covered-unknown-amount-delivered-outside-eu', { ...amountUnknown, buyerCountry: 'DE', deliveryCountry: 'US' }],
  ['covered-known-amount-buyer-outside-eu', { buyerCountry: 'US' }],
  ['covered-first-day', { taxPointDate: '2027-01-01' }],
  ['covered-explicitly-chosen', { settings: { ...registered, destinationTaxationChosen: true } }],
];
const polishVatTenant = 'polish-vat';
const polishVatOrderIds = ['kept', 'kept-later', 'kept-last', 'kept-test', 'other-treatment', 'resolving', 'outside', 'unnamed', 'reporting', 'reporting-test'];
const parityCountries = [null, 'PL', 'DE', 'GR', 'US', 'GB', 'ZZ'];
const parityCases = parityCountries.flatMap((buyerCountry) => parityCountries.flatMap((deliveryCountry) => ['2026-12-31', '2027-01-01'].flatMap((taxPointDate) => [false, true].map((reservation) => ({ buyerCountry, deliveryCountry, taxPointDate, reservation })))));
const parityTenantIds = parityCases.map((_item, index) => `parity-${String(index)}`);
const positionTenant = 'position-parity';
const positionIds = ['position-A', 'position-Z', 'position-a', 'position-z'];
const tenantIds = [positionTenant, ...parityTenantIds, 'workspace', 'other', polishVatTenant, ...coveredSales.map(([tenantId]) => tenantId)];
const recordedQueries: string[] = [];
const workspaceOrderIds = ['no-totals', 'first', 'pending', 'previous', 'test-mode', 'excluded', 'manual', 'chosen-manual', 'chosen-pending', ...registeredOrderIds, ...raceOrderIds];
let database: Awaited<ReturnType<typeof createTestDatabase>>;

const decision = (orderId: string, overrides: Partial<OrderVatDecision> = {}): OrderVatDecision => ({
  orderId,
  mode: 'live',
  status: 'decided',
  decidedAt: now,
  taxYear: 2027,
  taxPointDate: '2027-01-02',
  buyerCountry: 'DE',
  deliveryCountry: null,
  currency: 'EUR',
  exchangeRate: null,
  lines: [],
  thresholdNetPlnCents: 0,
  thresholdExceeded: false,
  destinationTaxation: false,
  settings: { ...CROSS_BORDER_VAT_DISABLED, enabled: true },
  sellerVatExempt: false,
  pendingReason: null,
  vies: { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null },
  evidence: [],
  flags: [],
  manualReasons: [],
  legalBasis: [],
  ...overrides,
});

const input = (orderId: string, overrides: { mode?: 'live' | 'test'; taxYear?: number } = {}) =>
  ({ orderId, mode: overrides.mode ?? 'live', taxYear: overrides.taxYear ?? 2027, taxPointDate: `${String(overrides.taxYear ?? 2027)}-01-02` });

beforeAll(async () => {
  database = await createTestDatabase('together_order_vat_decisions', baseDatabaseUrl, undefined, { logQuery: (query) => { recordedQueries.push(query); } });
  await database.db.insert(tenants).values(tenantIds.map((id) => ({ id, slug: id, name: id, createdAt: now })));
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.org', name: 'Buyer' });
  await database.db.insert(members).values(tenantIds.map((tenantId) => ({ id: `${tenantId}-member`, tenantId, userId: 'buyer', email: 'buyer@example.org', displayName: 'Buyer', createdAt: now })));
  await database.db.insert(products).values(tenantIds.map((tenantId) => ({ id: `${tenantId}-product`, tenantId, type: 'course' as const, description: '', slug: 'course', title: 'Course', priceCents: 10_000, currency: 'EUR', createdAt: now })));
  const rows = [...positionIds.map((id) => ({ id, tenantId: positionTenant })), ...parityTenantIds.map((id) => ({ id, tenantId: id })), ...workspaceOrderIds.map((id) => ({ id, tenantId: 'workspace' })), { id: 'other-order', tenantId: 'other' }, ...polishVatOrderIds.map((id) => ({ id, tenantId: polishVatTenant })), ...coveredSales.map(([tenantId]) => ({ id: tenantId, tenantId }))];
  await database.db.insert(orders).values(rows.map(({ id, tenantId }) => orderSchema.parse({
    id, tenantId, memberId: `${tenantId}-member`, productId: `${tenantId}-product`, priceId: null, kind: 'one_time', status: 'paid', amountCents: 10_000, currency: 'EUR',
    provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0, createdAt: now, paidAt: now, mode: ['test-mode', 'kept-test', 'reporting-test'].includes(id) ? 'test' : 'live',
  })));
});

afterAll(async () => { await database?.close(); });

describe('order VAT decision repository', () => {
  it('reserves an election without aggregate or JSON history scans under the ledger lock', async () => {
    const repository = createOrderVatDecisionRepository(database.db);
    const start = recordedQueries.length;
    await repository.decide('workspace', { ...input('no-totals'), readThresholdTotals: false }, () => ok(decision('no-totals', { status: 'pending', thresholdNetPlnCents: 0 })));
    const statements = recordedQueries.slice(start);
    expect(statements.some((query) => query.includes('pg_advisory_xact_lock'))).toBe(true);
    expect(statements.filter((query) => /sum\(|bool_or\(|jsonb_path_query/u.test(query))).toEqual([]);
    expect(await repository.findByOrder('workspace', 'no-totals')).toMatchObject({ status: 'pending', pendingReason: null, thresholdNetPlnCents: 0 });
  });
  it('keeps SQL country exclusions and the registration date cutoff equal to the TypeScript rule', async () => {
    const repository = createOrderVatDecisionRepository(database.db);
    for (const [index, facts] of parityCases.entries()) {
      const tenantId = `parity-${String(index)}`;
      const { reservation, ...countries } = facts;
      const stored = decision(tenantId, { ...amountUnknown, ...countries, status: reservation ? 'pending' : 'manual', thresholdNetPlnCents: reservation ? 0 : null, taxYear: Number(facts.taxPointDate.slice(0, 4)), settings: { ...registered, destinationTaxationChosen: true } });
      const fake = createOrderVatDecisionsFake({ findOrder: async () => null });
      fake.stored.set(tenantId, stored);
      await repository.decide(tenantId, { orderId: tenantId, mode: 'live', taxYear: stored.taxYear, taxPointDate: stored.taxPointDate }, () => ok(stored));
      expect(await repository.thresholdTotals(tenantId, 'live', 2027, null), JSON.stringify(facts)).toEqual(await fake.repository.thresholdTotals(tenantId, 'live', 2027, null));
      expect(await repository.firstDestinationChoiceSaleDate(tenantId), JSON.stringify(facts)).toEqual(await fake.repository.firstDestinationChoiceSaleDate(tenantId));
      expect(await repository.thresholdTotals(tenantId, 'live', 2040, null), JSON.stringify(facts)).toEqual(await fake.repository.thresholdTotals(tenantId, 'live', 2040, null));
      const start = recordedQueries.length;
      expect(await repository.hasOssRegistrationExposure(tenantId, 'live'), JSON.stringify(facts)).toEqual(await fake.repository.hasOssRegistrationExposure(tenantId, 'live'));
      expect(recordedQueries.slice(start).filter((query) => /sum\(|bool_or\(|jsonb_path_query/u.test(query))).toEqual([]);
      expect(await repository.hasOssRegistrationExposure(tenantId, 'test')).toBe(false);
    }
  });
  it('keeps SQL date and C-collation position comparisons equal to the fake across a year boundary', async () => {
    const repository = createOrderVatDecisionRepository(database.db);
    const fake = createOrderVatDecisionsFake({ findOrder: async () => null });
    const dates = ['2026-12-31', '2027-01-01', '2027-01-01', '2027-01-02'];
    for (const [index, orderId] of positionIds.entries()) {
      const taxPointDate = dates[index] ?? '2027-01-02';
      const stored = decision(orderId, { taxPointDate, taxYear: Number(taxPointDate.slice(0, 4)), thresholdNetPlnCents: 100 });
      fake.stored.set(orderId, stored);
      await repository.decide(positionTenant, { orderId, mode: 'live', taxYear: stored.taxYear, taxPointDate }, () => ok(stored));
    }
    for (const taxPointDate of dates) for (const orderId of ['position-', ...positionIds, 'position-zz']) {
      const position = { orderId, taxPointDate };
      expect(await repository.thresholdTotals(positionTenant, 'live', Number(taxPointDate.slice(0, 4)), position), JSON.stringify(position))
        .toEqual(await fake.repository.thresholdTotals(positionTenant, 'live', Number(taxPointDate.slice(0, 4)), position));
    }
  });

  it('stores the first final decision for an order and never replaces it', async () => {
    const repository = createOrderVatDecisionRepository(database.db);
    const first = decision('first', { thresholdNetPlnCents: 40_000 });

    expect(await repository.decide('workspace', input('first'), (locked) => {
      expect(locked.order).toMatchObject({ status: 'paid', mode: 'live' });
      expect(locked.stored).toBeNull();
      return ok(first);
    })).toEqual(ok(first));
    expect(await repository.decide('workspace', input('first'), (locked) => locked.stored === null ? ok(first) : ok(locked.stored))).toEqual(ok(first));
    await expect(repository.decide('workspace', input('first'), () => ok(decision('first', { thresholdNetPlnCents: 1 })))).rejects.toThrow('cannot be replaced');
    expect(await repository.findByOrder('workspace', 'first')).toEqual(first);
    expect(await repository.findByOrder('other', 'first')).toBeNull();
  });

  it('replaces a pending entry once the decision is final', async () => {
    const repository = createOrderVatDecisionRepository(database.db);
    const pending = decision('pending', { status: 'pending', pendingReason: 'exchange_rate_unavailable', thresholdNetPlnCents: null });
    const final = decision('pending', { thresholdNetPlnCents: 1_000 });

    await repository.decide('workspace', input('pending'), () => ok(pending));
    expect(await repository.thresholdTotals('workspace', 'live', 2027, null)).toMatchObject({ pendingOrders: 1 });
    await repository.decide('workspace', input('pending'), (locked) => {
      expect(locked.stored).toEqual(pending);
      return ok(final);
    });
    expect(await repository.findByOrder('workspace', 'pending')).toEqual(final);
    expect(await repository.thresholdTotals('workspace', 'live', 2027, null)).toMatchObject({ pendingOrders: 0 });
  });

  it('serializes concurrent decisions of one workspace so each sees the earlier-positioned sales stored before it', async () => {
    const repository = createOrderVatDecisionRepository(database.db);
    const seen = new Map<string, number>();
    const decidedFirst: string[] = [];
    const precedingRace = (orderId: string) => ({ orderId: 'race-', taxPointDate: input(orderId).taxPointDate });
    const before = (await repository.thresholdTotals('workspace', 'live', 2027, precedingRace('race-0'))).currentYearNetPlnCents;
    const results = await Promise.all(raceOrderIds.map((orderId) => repository.decide('workspace', input(orderId), (locked) => {
      seen.set(orderId, locked.totals.currentYearNetPlnCents - before);
      decidedFirst.push(orderId);
      return ok(decision(orderId, {
        thresholdNetPlnCents: 1_000_000,
        thresholdExceeded: locked.totals.currentYearExceeded || locked.totals.currentYearNetPlnCents + 1_000_000 > OSS_THRESHOLD_PLN_CENTS,
      }));
    })));

    expect(results.every((result) => result.ok)).toBe(true);
    expect(Object.fromEntries(seen)).toEqual(Object.fromEntries(decidedFirst.map((orderId, index) => [
      orderId,
      decidedFirst.slice(0, index).filter((earlier) => earlier < orderId).length * 1_000_000,
    ])));
    expect((await repository.thresholdTotals('workspace', 'live', 2027, null)).currentYearNetPlnCents - before).toBe(raceOrderIds.length * 1_000_000);
  });

  it('keeps test-mode decisions out of the live totals and carries the previous year crossing', async () => {
    const repository = createOrderVatDecisionRepository(database.db);
    await repository.decide('workspace', input('test-mode', { mode: 'test' }), () => ok(decision('test-mode', { mode: 'test', thresholdNetPlnCents: 9_000_000, thresholdExceeded: true })));
    await repository.decide('workspace', input('previous', { taxYear: 2026 }), () => ok(decision('previous', { taxYear: 2026, thresholdNetPlnCents: 5, thresholdExceeded: true })));
    await repository.decide('workspace', input('manual'), () => ok(decision('manual', { status: 'manual', thresholdNetPlnCents: 7 })));

    const live: OssThresholdTotals = await repository.thresholdTotals('workspace', 'live', 2028, null);
    expect(live).toEqual({ currentYearNetPlnCents: 0, previousYearNetPlnCents: expect.any(Number), currentYearExceeded: false, previousYearExceeded: true, pendingOrders: 0, manualOrders: 1, laterFinalSalesReachPlnCents: null, soldUnderOssRegistration: false, laterPolishVatOrderIds: [] });
    expect(await repository.thresholdTotals('workspace', 'live', 2027, null)).toMatchObject({ previousYearNetPlnCents: 5, previousYearExceeded: true, manualOrders: 1 });
    expect(await repository.thresholdTotals('workspace', 'test', 2027, null)).toMatchObject({ currentYearNetPlnCents: 9_000_000, manualOrders: 0 });
  });

  it('leaves the order being decided out of its own totals', async () => {
    const repository = createOrderVatDecisionRepository(database.db);
    await repository.decide('workspace', input('excluded'), () => ok(decision('excluded', { thresholdNetPlnCents: 123 })));

    const all = await repository.thresholdTotals('workspace', 'live', 2027, null);
    const others = await repository.thresholdTotals('workspace', 'live', 2027, { orderId: 'excluded', taxPointDate: '2027-12-31' });
    expect(all.currentYearNetPlnCents - others.currentYearNetPlnCents).toBe(123);
  });

  it('starts the binding period of taxation at destination with the first counting sale, manual ones included', async () => {
    const repository = createOrderVatDecisionRepository(database.db);
    expect(await repository.firstDestinationChoiceSaleDate('workspace')).toBeNull();
    await repository.decide('workspace', input('chosen-manual'), () => ok(decision('chosen-manual', {
      status: 'manual', taxPointDate: '2027-01-02', thresholdNetPlnCents: 500, settings: { ...CROSS_BORDER_VAT_DISABLED, enabled: true, destinationTaxationChosen: true },
    })));

    expect(await repository.firstDestinationChoiceSaleDate('workspace')).toBe('2027-01-02');
    expect(await repository.firstDestinationChoiceSaleDate('other')).toBeNull();

    await repository.decide('workspace', { ...input('chosen-pending'), taxPointDate: '2027-01-01' }, () => ok(decision('chosen-pending', {
      status: 'pending', pendingReason: 'exchange_rate_unavailable', taxPointDate: '2027-01-01', thresholdNetPlnCents: null,
      settings: { ...CROSS_BORDER_VAT_DISABLED, enabled: true, destinationTaxationChosen: true },
    })));
    expect(await repository.firstDestinationChoiceSaleDate('workspace')).toBe('2027-01-01');
  });

  it.each(coveredSales)('takes the %s sale from 2027 as recorded under the OSS registration in its own mode and workspace only', async (tenantId, overrides) => {
    const repository = createOrderVatDecisionRepository(database.db);
    const covered = async (mode: 'live' | 'test', taxYear: number) => (await repository.thresholdTotals(tenantId, mode, taxYear, null)).soldUnderOssRegistration;
    expect(await covered('live', 2027)).toBe(false);

    await repository.decide(tenantId, { ...input(tenantId), taxPointDate: overrides.taxPointDate ?? '2027-01-02' }, () => ok(decision(tenantId, { settings: registered, thresholdNetPlnCents: 500, ...overrides })));

    expect(await covered('live', 2027)).toBe(true);
    expect(await covered('live', 2040)).toBe(true);
    expect(await repository.thresholdTotals(tenantId, 'live', 2027, null)).toMatchObject({ currentYearNetPlnCents: overrides.thresholdNetPlnCents === null ? 0 : 500 });
    expect(await covered('test', 2027)).toBe(false);
    expect((await repository.thresholdTotals('other', 'live', 2027, null)).soldUnderOssRegistration).toBe(false);
  });

  it('takes no sale dated 2026, outside the threshold or without the registration as covered by it', async () => {
    const repository = createOrderVatDecisionRepository(database.db);
    const store = async (orderId: string, overrides: Partial<OrderVatDecision>) => {
      const stored = decision(orderId, { settings: registered, thresholdNetPlnCents: 500, ...overrides });
      await repository.decide('workspace', { orderId, mode: stored.mode, taxYear: stored.taxYear, taxPointDate: stored.taxPointDate }, () => ok(stored));
    };
    await store('registered-2026', { taxYear: 2026, taxPointDate: '2026-12-31' });
    await store('registered-business', { thresholdNetPlnCents: 0 });
    await store('registered-unsupported-currency-outside', { status: 'manual', currency: 'CZK', thresholdNetPlnCents: 0 });
    await store('registered-pending-business', { status: 'pending', pendingReason: 'exchange_rate_unavailable', thresholdNetPlnCents: 0 });
    await store('unregistered', { settings: { ...registered, ossRegistered: false } });

    expect(await repository.thresholdTotals('workspace', 'live', 2027, null)).toMatchObject({ soldUnderOssRegistration: false });
  });

  it.each(amountUnknownOutsideScope)('takes the %s sale without a stored PLN amount as outside the registration', async (orderId, overrides) => {
    const repository = createOrderVatDecisionRepository(database.db);
    const stored = decision(orderId, { settings: registered, ...amountUnknown, ...overrides });
    await repository.decide('workspace', input(orderId), () => ok(stored));

    expect(await repository.findByOrder('workspace', orderId)).toEqual(stored);
    expect(await repository.thresholdTotals('workspace', 'live', 2027, null)).toMatchObject({ soldUnderOssRegistration: false });
  });

  it('lists the sales that kept Polish VAT from the given date on, in order, until a stored decision of the same mode names them', async () => {
    const repository = createOrderVatDecisionRepository(database.db);
    const store = async (orderId: string, taxPointDate: string, overrides: Partial<OrderVatDecision>) => {
      const stored = decision(orderId, { taxPointDate, taxYear: Number(taxPointDate.slice(0, 4)), thresholdNetPlnCents: 500, ...overrides });
      expect(await repository.decide(polishVatTenant, { orderId, mode: stored.mode, taxYear: stored.taxYear, taxPointDate }, () => ok(stored))).toEqual(ok(stored));
    };
    const keptFrom = async (taxPointDate: string, orderId = 'asking', mode: 'live' | 'test' = 'live') =>
      (await repository.thresholdTotals(polishVatTenant, mode, Number(taxPointDate.slice(0, 4)), { orderId, taxPointDate })).laterPolishVatOrderIds;
    const domesticLine = (procedure: 'WSTO_EE' | null): OrderVatDecision['lines'][number] => ({
      index: 0, row: procedure === null ? 'D1' : 'E1', supplyKind: 'electronic_service',
      treatment: { kind: 'domestic', vat: { kind: 'rate', percent: 23 }, procedure },
      grossCents: 12_300, netCents: 10_000, vatCents: 2_300, countsTowardThreshold: procedure !== null,
    });

    await store('other-treatment', '2027-05-01', { lines: [domesticLine(null)] });
    const naming = (laterOrderIds?: string[]): Partial<OrderVatDecision> => ({
      status: 'manual', settings: registered,
      manualReasons: [{ reason: 'currency_unsupported', lineIndex: null, country: null }, { reason: 'later_sale_decided_first', lineIndex: null, country: null, ...(laterOrderIds === undefined ? {} : { laterOrderIds }) }],
    });
    expect(await keptFrom('2027-01-01')).toEqual([]);
    await store('kept-later', '2028-02-01', { lines: [domesticLine('WSTO_EE')] });
    await store('kept-last', '2029-01-15', { lines: [domesticLine('WSTO_EE')] });
    await store('kept', '2027-03-10', { lines: [domesticLine(null), { ...domesticLine('WSTO_EE'), index: 1 }] });
    await store('kept-test', '2027-08-01', { mode: 'test', lines: [domesticLine('WSTO_EE')] });

    expect(await Promise.all(['2027-01-01', '2027-03-10', '2027-03-11', '2028-02-02', '2029-01-16'].map((date) => keptFrom(date))))
      .toEqual([['kept', 'kept-later', 'kept-last'], ['kept', 'kept-later', 'kept-last'], ['kept-later', 'kept-last'], ['kept-last'], []]);
    expect(await keptFrom('2027-03-10', 'kept')).toEqual(['kept-later', 'kept-last']);
    expect(await keptFrom('2027-07-01', 'asking', 'test')).toEqual(['kept-test']);
    expect((await repository.thresholdTotals(polishVatTenant, 'live', 2027, null)).laterPolishVatOrderIds).toEqual([]);
    expect((await repository.thresholdTotals('other', 'live', 2027, { orderId: 'asking', taxPointDate: '2027-01-01' })).laterPolishVatOrderIds).toEqual([]);

    await store('resolving', '2027-02-01', { status: 'pending', pendingReason: 'exchange_rate_unavailable', thresholdNetPlnCents: null, settings: registered });
    await store('outside', '2027-02-01', { thresholdNetPlnCents: 0, settings: registered });
    await store('unnamed', '2027-02-02', naming());
    await store('reporting-test', '2027-02-03', { mode: 'test', ...naming(['kept', 'kept-later']) });
    expect(await repository.findByOrder(polishVatTenant, 'unnamed')).toMatchObject({ manualReasons: naming().manualReasons });
    expect(await keptFrom('2027-01-01')).toEqual(['kept', 'kept-later', 'kept-last']);

    await store('reporting', '2027-04-01', naming(['kept-later']));
    expect(await keptFrom('2027-01-01')).toEqual(['kept', 'kept-last']);
    expect(await keptFrom('2027-07-01', 'asking', 'test')).toEqual(['kept-test']);
  });

  it('ties every stored decision to an order of the same workspace', async () => {
    const repository = createOrderVatDecisionRepository(database.db);

    await expect(database.db.insert(orderVatDecisions).values({
      orderId: 'other-order', tenantId: 'workspace', mode: 'live', status: 'decided', taxYear: 2027, decidedAt: now,
      thresholdNetPlnCents: 0, thresholdExceeded: false, domestic: true, businessBuyer: false, decision: decision('other-order'),
    })).rejects.toThrow();
    await expect(repository.decide('other', input('first'), () => ok(decision('first')))).rejects.toThrow('another workspace');
    expect(await repository.decide('other', input('other-order'), (locked) => {
      expect(locked.order).toMatchObject({ status: 'paid' });
      return ok(decision('other-order'));
    })).toMatchObject({ ok: true });
  });
});
