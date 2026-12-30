import { describe, expect, it } from 'vitest';

import {
  CROSS_BORDER_VAT_DISABLED,
  err,
  exchangeRateUnavailable,
  ok,
  type CrossBorderVatSettings,
  type ExchangeRateSnapshot,
  type InvoiceVatTreatment,
  type OrderLine,
} from '#core/domain/index.js';
import type { OrderVatDecision, ViesConsultation } from '#core/domain/cross-border-vat.js';

import { emptyOssThresholdTotals, type InvoiceExchangeRatePort, type LedgerPosition, type OssThresholdTotals, type ViesPort } from '../cross-border-ports.js';
import { EMPTY_THRESHOLD_TOTALS, createOrderVatDecisionsFake } from '../testing/order-vat-decisions-fake.js';
import {
  decideStoredOrderVat,
  getOrderVatDecision,
  getOssThresholdCounter,
  needsVatDecision,
  previewOrderVat,
  storedDecisionGate,
  sameElection,
  type CrossBorderOrder,
} from './cross-border-vat.js';

const enabled: CrossBorderVatSettings = {
  enabled: true,
  destinationTaxationChosen: false,
  ossRegistered: true,
  courseSupplyClassification: 'electronic_service',
  vatUeRegistered: true,
};

const standardVat: InvoiceVatTreatment = { kind: 'rate', percent: 23 };

const eurRate = (taxPointDate: string): ExchangeRateSnapshot => ({
  source: 'NBP_A', currency: 'EUR', tableNumber: '001/A/NBP/2027', effectiveDate: '2026-12-31', rate: '4.0000', rateScaled: 40_000, taxPointDate, fetchedAt: '2027-01-02T08:00:00.000Z',
});

const line = (productType: OrderLine['productType'], grossCents: number, vatRate: OrderLine['vatRate'] = 23): OrderLine => ({
  productId: `product-${productType}`, name: `Product ${productType}`, productType, quantity: 1, grossCents, netCents: 0, vatRate, vatCents: 0, vatExemptionBasis: null, issuedCount: null,
});

const consumerBilling = { nip: null, companyName: '', address: 'Beispielstrasse 1', postalCode: '10115', city: 'Berlin', country: 'DE' };
const businessBilling = { ...consumerBilling, companyName: 'Example GmbH', euVatId: 'DE123456789' };

const shippingTo = (country: string): CrossBorderOrder['shipping'] => ({
  rateId: 'courier', label: 'Courier', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: null, phone: null,
  address: { name: 'Example Buyer', line1: 'Street 2', line2: null, postalCode: '10115', city: 'Example City', country },
});

const order = (overrides: Partial<CrossBorderOrder> = {}): CrossBorderOrder => ({
  id: 'order-1',
  status: 'paid',
  currency: 'EUR',
  amountCents: 10_000,
  paidAt: '2026-12-21T10:00:00.000Z',
  createdAt: '2026-12-21T09:59:00.000Z',
  mode: 'live',
  lines: [line('course', 10_000)],
  billing: consumerBilling,
  providerObjectIds: { paymentIntent: 'pi_1' },
  ...overrides,
});

const viesAnswer = (status: ViesConsultation['status'], name: string | null = 'Example GmbH'): ViesPort => ({
  checkVatNumber: async ({ prefix, number }) => ({ status, countryCode: prefix, vatNumber: number, name, requestIdentifier: 'WAPI1', requestDate: '2026-12-21+01:00', checkedAt: '2026-12-21T10:01:00.000Z' }),
});

const harness = (options: {
  totals?: Partial<OssThresholdTotals>;
  rate?: 'ok' | 'down';
  vies?: ViesPort;
  cardCountry?: string | null;
  lockedOrder?: CrossBorderOrder;
  workspaceVat?: InvoiceVatTreatment | null;
} = {}) => {
  const rateLookups: string[] = [];
  const viesCalls: (string | null)[] = [];
  const decideCalls: { mode: string; taxYear: number }[] = [];
  const totalsCalls: { mode: string; taxYear: number; position: LedgerPosition | null }[] = [];
  let rateAvailable: (taxPointDate: string) => boolean = () => options.rate !== 'down';
  const known = new Map<string, CrossBorderOrder>();
  const fake = createOrderVatDecisionsFake({
    findOrder: async (orderId) => options.lockedOrder ?? known.get(orderId) ?? current,
    ...(options.totals === undefined ? {} : { totals: options.totals }),
  });
  let current = order();
  const decide = fake.repository.decide;
  const thresholdTotals = fake.repository.thresholdTotals;
  const decisions = {
    ...fake.repository,
    decide: async (...args: Parameters<typeof decide>) => {
      decideCalls.push({ mode: args[1].mode, taxYear: args[1].taxYear });
      return decide(...args);
    },
    thresholdTotals: async (...args: Parameters<typeof thresholdTotals>) => {
      totalsCalls.push({ mode: args[1], taxYear: args[2], position: args[3] });
      return thresholdTotals(...args);
    },
  };
  const exchangeRates: InvoiceExchangeRatePort = {
    midRateBefore: async (_currency, taxPointDate) => {
      rateLookups.push(taxPointDate);
      return rateAvailable(taxPointDate) ? ok(eurRate(taxPointDate)) : err(exchangeRateUnavailable('NBP is unavailable'));
    },
  };
  const vies = options.vies ?? viesAnswer('valid');
  const deps = {
    decisions,
    exchangeRates,
    vies: {
      checkVatNumber: async (input: Parameters<ViesPort['checkVatNumber']>[0]) => {
        viesCalls.push(input.requesterNip);
        return vies.checkVatNumber(input);
      },
    },
    paymentCountry: { cardCountry: async () => options.cardCountry === undefined ? 'DE' : options.cardCountry },
    clock: { nowIso: () => '2026-12-21T10:01:00.000Z' },
  };
  const input = (target: CrossBorderOrder, settings: CrossBorderVatSettings, sellerVatExempt: boolean) =>
    ({ tenantId: 'tenant-1', order: target, settings, workspaceVat: options.workspaceVat === undefined ? standardVat : options.workspaceVat, sellerVatExempt, requesterNip: '5555555555' });
  const run = (target: CrossBorderOrder = order(), settings: CrossBorderVatSettings = enabled, sellerVatExempt = false) => {
    current = target;
    known.set(target.id, target);
    return decideStoredOrderVat(input(target, settings, sellerVatExempt), deps);
  };
  const preview = (target: CrossBorderOrder = order()) => {
    current = target;
    return previewOrderVat(input(target, enabled, false), deps);
  };
  return {
    run, preview, fake,
    rateLookups, viesCalls, decideCalls, totalsCalls,
    setRate: (next: 'ok' | 'down') => { rateAvailable = () => next === 'ok'; },
    setRateOnlyFor: (taxPointDate: string) => { rateAvailable = (date) => date === taxPointDate; },
  };
};

describe('emptyOssThresholdTotals', () => {
  it('does not share mutable later-sale identifiers between reservations', () => {
    const first = emptyOssThresholdTotals();
    const second = emptyOssThresholdTotals();
    first.laterPolishVatOrderIds.push('reported-sale');
    expect(second.laterPolishVatOrderIds).toEqual([]);
    expect(emptyOssThresholdTotals().laterPolishVatOrderIds).toEqual([]);
  });
});

describe('sameElection', () => {
  const election = { settings: enabled, sellerVatExempt: false };
  it('compares values rather than the order in which fields were stored', () => {
    expect(sameElection(election, { sellerVatExempt: false, settings: { vatUeRegistered: true, courseSupplyClassification: 'electronic_service', ossRegistered: true, destinationTaxationChosen: false, enabled: true } })).toBe(true);
  });
  it.each([
    { enabled: false }, { destinationTaxationChosen: true }, { ossRegistered: false },
    { courseSupplyClassification: 'virtual_education' }, { vatUeRegistered: false },
  ] as const)('rejects a changed election field %j', (patch) => {
    expect(sameElection(election, { ...election, settings: { ...enabled, ...patch } })).toBe(false);
  });
  it('rejects a changed exemption state', () => {
    expect(sameElection(election, { ...election, sellerVatExempt: true })).toBe(false);
  });
});

describe('decideStoredOrderVat', () => {
  it('keeps Polish VAT below the threshold and records two matching pieces of location evidence', async () => {
    const h = harness();

    expect(await h.run()).toMatchObject({
      ok: true,
      value: {
        status: 'decided',
        taxYear: 2026,
        taxPointDate: '2026-12-21',
        buyerCountry: 'DE',
        destinationTaxation: false,
        thresholdNetPlnCents: 32_520,
        lines: [{ index: 0, row: 'E1', treatment: { kind: 'domestic', procedure: 'WSTO_EE' }, netCents: 8130, vatCents: 1870 }],
        evidence: [{ kind: 'billing_address', country: 'DE' }, { kind: 'payment_card', country: 'DE' }],
        manualReasons: [],
      },
    });
    expect(h.rateLookups).toEqual(['2026-12-21']);
  });

  it('taxes the sale that crosses the threshold in the destination country and marks the crossing', async () => {
    const below = await harness({ totals: { currentYearNetPlnCents: 4_200_000 - 32_520 } }).run();
    const crossing = await harness({ totals: { currentYearNetPlnCents: 4_200_000 - 32_519 } }).run();

    expect(below).toMatchObject({ ok: true, value: { destinationTaxation: false, thresholdExceeded: false, lines: [{ row: 'E1' }] } });
    expect(crossing).toMatchObject({
      ok: true,
      value: { destinationTaxation: true, thresholdExceeded: true, lines: [{ row: 'E2', treatment: { kind: 'oss', country: 'DE', basisPoints: 1900 } }] },
    });
  });

  it('keeps destination taxation after a crossing was recorded, even when later totals are lower', async () => {
    expect(await harness({ totals: { currentYearExceeded: true } }).run()).toMatchObject({ ok: true, value: { destinationTaxation: true, lines: [{ row: 'E2' }] } });
    expect(await harness({ totals: { previousYearExceeded: true } }).run()).toMatchObject({ ok: true, value: { destinationTaxation: true, lines: [{ row: 'E2' }] } });
  });

  it('assigns a sale paid on New Year night in Warsaw to the new tax year', async () => {
    const h = harness();

    expect(await h.run(order({ paidAt: '2026-12-31T23:30:00.000Z' }))).toMatchObject({ ok: true, value: { taxYear: 2027 } });
    expect(h.rateLookups).toEqual(['2027-01-01']);
    expect(h.decideCalls).toEqual([{ mode: 'live', taxYear: 2027 }, { mode: 'live', taxYear: 2027 }]);
  });

  it('decides a test-mode order against the test bucket only', async () => {
    const h = harness();

    expect(await h.run(order({ mode: 'test' }))).toMatchObject({ ok: true, value: { mode: 'test' } });
    expect(h.decideCalls).toEqual([{ mode: 'test', taxYear: 2026 }, { mode: 'test', taxYear: 2026 }]);
  });

  it('applies reverse charge only when VIES confirms the number and registers it to the buyer', async () => {
    const h = harness();

    expect(await h.run(order({ billing: businessBilling }))).toMatchObject({
      ok: true,
      value: {
        status: 'decided',
        vies: { status: 'valid', countryCode: 'DE', vatNumber: '123456789', requestIdentifier: 'WAPI1' },
        lines: [{ row: 'B1', treatment: { kind: 'reverse_charge' }, netCents: 10_000, vatCents: 0 }],
        thresholdNetPlnCents: 0,
        evidence: [],
      },
    });
    expect(h.viesCalls).toEqual(['5555555555']);
  });

  it('sends a valid number registered to another name to manual handling', async () => {
    const decided = await harness({ vies: viesAnswer('valid', 'Other Trading GmbH') }).run(order({ billing: businessBilling }));

    expect(decided).toMatchObject({ ok: true, value: { status: 'manual', lines: [], manualReasons: [{ reason: 'vat_number_not_tied_to_buyer' }] } });
  });

  it.each([
    ['unavailable', 'vies_unavailable'],
    ['requester_error', 'vies_requester_error'],
  ] as const)('sends an inconclusive VIES answer (%s) to manual handling and still counts the sale', async (status, reason) => {
    const decided = await harness({ vies: viesAnswer(status, null) }).run(order({ billing: businessBilling }));

    expect(decided).toMatchObject({ ok: true, value: { status: 'manual', manualReasons: [{ reason }], thresholdNetPlnCents: 32_520 } });
  });

  it('sends a VAT number from another country than the billing address to manual handling without calling VIES', async () => {
    const h = harness();

    expect(await h.run(order({ billing: { ...businessBilling, euVatId: 'ATU12345678' } }))).toMatchObject({
      ok: true, value: { status: 'manual', vies: { status: 'country_mismatch' }, manualReasons: [{ reason: 'vat_number_country_mismatch', country: 'AT' }] },
    });
    expect(h.viesCalls).toEqual([]);
  });

  it('keeps a destination sale without a maintained rate as a manual decision that still counts', async () => {
    const h = harness({ totals: { previousYearNetPlnCents: 5_000_000 } });

    expect(await h.run(order({ lines: [line('digital_download', 10_000, 8)] }))).toMatchObject({
      ok: true,
      value: { status: 'manual', manualReasons: [{ reason: 'destination_rate_missing', lineIndex: 0, country: 'DE' }], thresholdNetPlnCents: 37_036 },
    });
    expect(h.fake.outcomes()).toHaveLength(1);
  });

  it('records a pending entry when the NBP rate is unavailable and replaces it once the rate arrives', async () => {
    const h = harness({ rate: 'down' });

    expect(await h.run()).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    expect(h.fake.stored.get('order-1')).toMatchObject({ status: 'pending', thresholdNetPlnCents: null, exchangeRate: null });
    h.setRate('ok');
    expect(await h.run()).toMatchObject({ ok: true, value: { status: 'decided', thresholdNetPlnCents: 32_520 } });
    expect(h.fake.outcomes().map((decision) => decision.status)).toEqual(['pending', 'decided']);
  });

  it('records a counting sale as pending while an earlier sale waits for its rate', async () => {
    const h = harness({ totals: { pendingOrders: 1 } });

    expect(await h.run()).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    expect(h.fake.outcomes()).toEqual([expect.objectContaining({ status: 'pending', pendingReason: 'earlier_sale_pending', thresholdNetPlnCents: null })]);
  });

  it('resolves two pending counting sales and the sale they hold in either retry order, with sequential totals', async () => {
    const saleA = order({ id: 'sale-a' });
    const saleB = order({ id: 'sale-b' });
    const saleC = order({ id: 'sale-c', currency: 'PLN' });
    for (const retryOrder of [[saleA, saleB, saleC], [saleC, saleB, saleA]]) {
      const h = harness({ rate: 'down', totals: { currentYearNetPlnCents: 4_150_000 } });
      for (const sale of [saleA, saleB, saleC]) expect(await h.run(sale)).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
      expect([...h.fake.stored.values()].map((stored) => stored.pendingReason)).toEqual(['exchange_rate_unavailable', 'exchange_rate_unavailable', 'earlier_sale_pending']);

      h.setRate('ok');
      for (let pass = 0; pass < retryOrder.length; pass += 1) for (const sale of retryOrder) await h.run(sale);

      expect([...h.fake.stored.values()]).toMatchObject([
        { orderId: 'sale-a', status: 'decided', thresholdNetPlnCents: 32_520, thresholdExceeded: false, lines: [{ row: 'E1' }] },
        { orderId: 'sale-b', status: 'decided', thresholdNetPlnCents: 32_520, thresholdExceeded: true, lines: [{ row: 'E2' }] },
        { orderId: 'sale-c', status: 'decided', thresholdNetPlnCents: 8_130, thresholdExceeded: true, lines: [{ row: 'E2' }] },
      ]);
      expect(await h.fake.repository.thresholdTotals('tenant-1', 'live', 2026, null)).toMatchObject({ currentYearNetPlnCents: 4_150_000 + 73_170, pendingOrders: 0 });
    }
  });

  it('decides a sale that precedes a pending sale while the later one still has no rate', async () => {
    const h = harness({ rate: 'down' });
    const earlier = order({ id: 'earlier', paidAt: '2026-12-20T10:00:00.000Z', createdAt: '2026-12-20T09:59:00.000Z' });
    const later = order({ id: 'later' });
    await h.run(earlier);
    await h.run(later);
    h.setRateOnlyFor('2026-12-20');

    expect(await h.run(later)).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    expect(await h.run(earlier)).toMatchObject({ ok: true, value: { status: 'decided', taxPointDate: '2026-12-20', thresholdNetPlnCents: 32_520 } });
    expect(h.fake.stored.get('later')).toMatchObject({ status: 'pending', pendingReason: 'exchange_rate_unavailable' });
  });

  const notCounting: [string, Partial<CrossBorderOrder>, Partial<CrossBorderVatSettings>][] = [
    ['a buyer outside the EU', { lines: [line('physical', 10_000)], billing: { ...consumerBilling, country: 'US' }, shipping: shippingTo('US') }, {}],
    ['a domestic buyer', { lines: [line('physical', 10_000)], billing: { ...consumerBilling, country: 'PL' }, shipping: shippingTo('PL') }, {}],
    ['an EU consumer of virtual education', {}, { courseSupplyClassification: 'virtual_education' }],
  ];

  it.each(notCounting)('does not hold a counting sale while an earlier sale to %s waits for its rate', async (_label, overrides, classification) => {
    const h = harness({ rate: 'down' });

    expect(await h.run(order({ id: 'earlier', ...overrides }), { ...enabled, ...classification })).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    expect(await h.run(order({ id: 'later', currency: 'PLN' }))).toMatchObject({ ok: true, value: { status: 'decided', lines: [{ row: 'E1' }] } });
    expect(h.fake.stored.get('earlier')).toMatchObject({ status: 'pending', pendingReason: 'exchange_rate_unavailable', thresholdNetPlnCents: 0 });
  });

  it.each(notCounting)('does not start the binding period with a pending sale to %s', async (_label, overrides, classification) => {
    const h = harness({ rate: 'down' });
    const chosen = { ...enabled, destinationTaxationChosen: true };

    await h.run(order({ id: 'not-counting', ...overrides }), { ...chosen, ...classification });
    expect(h.fake.stored.get('not-counting')).toMatchObject({ status: 'pending' });
    expect(await h.fake.repository.firstDestinationChoiceSaleDate('tenant-1')).toBeNull();

    await h.run(order({ id: 'counting' }), chosen);
    expect(await h.fake.repository.firstDestinationChoiceSaleDate('tenant-1')).toBe('2026-12-21');
  });

  it('keeps a pending sale stored without its threshold share as holding until its next retry', async () => {
    const h = harness({ rate: 'down' });
    const outsideEu = order({ id: 'earlier', lines: [line('physical', 10_000)], billing: { ...consumerBilling, country: 'US' }, shipping: shippingTo('US') });
    const counting = order({ id: 'later', currency: 'PLN' });
    await h.run(outsideEu);
    const stored = h.fake.stored.get('earlier');
    if (stored === undefined) throw new Error('Missing pending decision');
    h.fake.stored.set('earlier', { ...stored, thresholdNetPlnCents: null });

    expect(await h.run(counting)).toMatchObject({ ok: false });
    expect(h.fake.stored.get('later')).toMatchObject({ status: 'pending', pendingReason: 'earlier_sale_pending', thresholdNetPlnCents: null });

    await h.run(outsideEu);
    expect(h.fake.stored.get('earlier')).toMatchObject({ status: 'pending', thresholdNetPlnCents: 0 });
    expect(await h.run(counting)).toMatchObject({ ok: true, value: { status: 'decided' } });
  });

  it('finalizes a pending sale under the election recorded when it became pending', async () => {
    const h = harness({ rate: 'down' });
    await h.run(order(), enabled, false);
    h.setRate('ok');

    expect(await h.run(order(), { ...enabled, destinationTaxationChosen: true, ossRegistered: false }, true)).toMatchObject({
      ok: true,
      value: { status: 'decided', destinationTaxation: false, settings: enabled, sellerVatExempt: false, lines: [{ row: 'E1' }] },
    });
  });

  const lastSecondOf2026InWarsaw = '2026-12-31T22:59:59.000Z';
  const firstSecondOf2027InWarsaw = '2026-12-31T23:00:00.000Z';
  const paidAt = (id: string, instant: string) => order({ id, paidAt: instant, createdAt: instant });

  it('treats the OSS registration as the destination choice from the first second of 2027 in Warsaw', async () => {
    const h = harness();
    const before = paidAt('before', lastSecondOf2026InWarsaw);
    const after = paidAt('after', firstSecondOf2027InWarsaw);
    const below = { status: 'decided', taxPointDate: '2026-12-31', taxYear: 2026, destinationTaxation: false, lines: [{ row: 'E1', treatment: { kind: 'domestic' } }] };
    const chosen = {
      status: 'decided', taxPointDate: '2027-01-01', taxYear: 2027, destinationTaxation: true, thresholdExceeded: false,
      lines: [{ row: 'E2', treatment: { kind: 'oss', country: 'DE', basisPoints: 1900 } }], legalBasis: [expect.stringContaining('art. 28k ust. 1 and 4a')],
    };

    expect(await h.preview(before)).toMatchObject({ ok: true, value: below });
    expect(await h.preview(after)).toMatchObject({ ok: true, value: chosen });
    expect(await h.run(before)).toMatchObject({ ok: true, value: below });
    expect(await h.run(after)).toMatchObject({ ok: true, value: chosen });
    expect(await h.fake.repository.firstDestinationChoiceSaleDate('tenant-1')).toBeNull();
  });

  it('applies the registration rule to a pending sale by its own date and its recorded settings, not by the time of the retry', async () => {
    const h = harness({ rate: 'down' });
    const unregistered = { ...enabled, ossRegistered: false };
    const before = paidAt('before', lastSecondOf2026InWarsaw);
    const after = paidAt('after', firstSecondOf2027InWarsaw);
    const afterUnregistered = paidAt('after-unregistered', '2027-01-02T10:00:00.000Z');
    await h.run(before, enabled);
    await h.run(after, enabled);
    await h.run(afterUnregistered, unregistered);
    h.setRate('ok');

    expect(await h.run(before, enabled)).toMatchObject({ ok: true, value: { status: 'decided', destinationTaxation: false, lines: [{ row: 'E1' }] } });
    expect(await h.run(after, unregistered)).toMatchObject({ ok: true, value: { status: 'decided', settings: enabled, destinationTaxation: true, lines: [{ row: 'E2' }] } });
    expect(await h.run(afterUnregistered, enabled)).toMatchObject({ ok: true, value: { status: 'manual', settings: unregistered, manualReasons: [{ reason: 'oss_registration_ended' }] } });
  });

  it('keeps a pending 2027 sale recorded without the registration under Polish VAT when no sale was covered before it', async () => {
    const h = harness({ rate: 'down' });
    const sale = paidAt('sale', '2027-01-02T10:00:00.000Z');
    await h.run(sale, { ...enabled, ossRegistered: false });
    h.setRate('ok');

    expect(await h.run(sale, enabled)).toMatchObject({ ok: true, value: { status: 'decided', destinationTaxation: false, lines: [{ row: 'E1' }] } });
  });

  it('returns a stored 2027 decision as it was taken before the registration was recorded', async () => {
    const h = harness();
    const sale = paidAt('sale', '2027-03-01T10:00:00.000Z');
    const stored = await h.run(sale, { ...enabled, ossRegistered: false });

    expect(stored).toMatchObject({ ok: true, value: { status: 'decided', lines: [{ row: 'E1' }] } });
    expect(await h.run(sale, enabled)).toEqual(stored);
    expect(h.fake.outcomes()).toHaveLength(1);
  });

  it('sends sales from 2027 to manual handling with no end date once a registration covered a sale and none is recorded', async () => {
    const h = harness();
    const ended = { ...enabled, ossRegistered: false };
    await h.run(paidAt('covered', '2027-02-10T10:00:00.000Z'), enabled);

    expect(await h.run(paidAt('in-2026', lastSecondOf2026InWarsaw), ended)).toMatchObject({ ok: true, value: { status: 'decided', lines: [{ row: 'E1' }] } });
    for (const date of ['2027-02-09', '2029-02-09', '2029-02-10', '2035-01-02']) {
      expect(await h.run(paidAt(date, `${date}T10:00:00.000Z`), ended)).toMatchObject({ ok: true, value: { status: 'manual', manualReasons: [{ reason: 'oss_registration_ended', country: 'DE' }] } });
    }
  });

  it.each([
    ['a German consumer', 'DE', {}, null, true],
    ['a German business whose VAT number was not checked', 'DE', { billing: businessBilling }, null, true],
    ['a buyer known only by a German card', 'DE', { billing: null }, null, true],
    ['a buyer in an unknown country', null, { billing: null }, null, true],
    ['a buyer outside the EU', 'US', { billing: { ...consumerBilling, country: 'US' } }, 0, false],
    ['a Polish buyer', 'PL', { billing: { ...consumerBilling, country: 'PL' } }, 0, false],
  ] as const)('remembers a registered sale without a PLN amount to %s only when it may count toward the threshold', async (_label, cardCountry, facts, net, soldUnderOssRegistration) => {
    const h = harness({ cardCountry });
    const covered = await h.run({ ...paidAt('covered', '2027-02-10T10:00:00.000Z'), currency: 'CZK', ...facts }, enabled);
    const totals = await h.fake.repository.thresholdTotals('tenant-1', 'live', 2027, null);

    expect(covered).toMatchObject({ ok: true, value: { status: 'manual', thresholdNetPlnCents: net, manualReasons: [{ reason: 'currency_unsupported' }] } });
    expect(totals).toMatchObject({ currentYearNetPlnCents: 0, soldUnderOssRegistration });
  });

  it.each([
    ['virtual education only', [line('course', 10_000)], 0, false],
    ['virtual education with a download', [line('course', 5_000), line('digital_download', 5_000)], null, true],
  ] as const)('remembers a registered sale of %s to an unknown place without a PLN amount only when a line may count', async (_label, lines, net, soldUnderOssRegistration) => {
    const h = harness({ cardCountry: null });
    const covered = await h.run({ ...paidAt('covered', '2027-02-10T10:00:00.000Z'), currency: 'CZK', billing: null, lines: [...lines] }, { ...enabled, courseSupplyClassification: 'virtual_education' });

    expect(covered).toMatchObject({ ok: true, value: { status: 'manual', thresholdNetPlnCents: net, manualReasons: [{ reason: 'currency_unsupported' }] } });
    expect(await h.fake.repository.thresholdTotals('tenant-1', 'live', 2027, null)).toMatchObject({ soldUnderOssRegistration });
  });

  it('sends the first registered sale to manual handling when a later one already kept Polish VAT, and only until a final decision names it', async () => {
    const h = harness();
    const later = paidAt('later', '2027-01-04T10:00:00.000Z');
    const kept = await h.run(later, { ...enabled, ossRegistered: false });
    const first = await h.run(paidAt('first', '2027-01-02T10:00:00.000Z'), enabled);

    expect(first).toMatchObject({ ok: true, value: { status: 'manual', manualReasons: [{ reason: 'later_sale_decided_first', lineIndex: null, country: null, laterOrderIds: ['later'] }] } });
    expect(await h.run(paidAt('next', '2027-01-03T10:00:00.000Z'), enabled)).toMatchObject({ ok: true, value: { status: 'decided', lines: [{ row: 'E2' }] } });
    expect(await h.run(paidAt('earliest', '2027-01-01T10:00:00.000Z'), enabled)).toMatchObject({ ok: true, value: { status: 'decided', lines: [{ row: 'E2' }] } });
    expect(await h.run(later, enabled)).toEqual(kept);
  });

  it.each([
    ['a sale that may count', 'DE', ['currency_unsupported', 'later_sale_decided_first'], null],
    ['a sale outside the threshold', 'US', ['currency_unsupported'], 0],
  ] as const)('adds the later sale that kept Polish VAT to the reasons of %s in an unsupported currency', async (_label, country, reasons, net) => {
    const h = harness({ cardCountry: country });
    const unsupported = (id: string, settings: CrossBorderVatSettings) =>
      h.run({ ...paidAt(id, '2027-01-02T10:00:00.000Z'), currency: 'CZK', billing: { ...consumerBilling, country } }, settings);
    const later = await harness().run(paidAt('later', '2027-01-04T10:00:00.000Z'), { ...enabled, ossRegistered: false });
    if (later.ok) h.fake.stored.set('later', later.value);

    expect(await unsupported('unregistered', { ...enabled, ossRegistered: false })).toMatchObject({ ok: true, value: { manualReasons: [{ reason: 'currency_unsupported' }] } });
    expect(await unsupported('registered', enabled)).toMatchObject({ ok: true, value: { thresholdNetPlnCents: net, manualReasons: reasons.map((reason) => reason === 'later_sale_decided_first' ? { reason, laterOrderIds: ['later'] } : { reason }) } });
  });

  it('records the election before any lookup and says that the decision was started when the lookup breaks off', async () => {
    const seen: (OrderVatDecision | undefined)[] = [];
    const h = harness({ vies: { checkVatNumber: async () => { seen.push(h.fake.stored.get('order-1')); throw new Error('VIES broke off'); } } });
    const sale = order({ billing: businessBilling });

    await expect(h.run(sale)).rejects.toThrow('VIES broke off');

    const reserved = h.fake.stored.get('order-1');
    expect(reserved).toMatchObject({ status: 'pending', pendingReason: null, thresholdNetPlnCents: 0, settings: enabled, sellerVatExempt: false, buyerCountry: 'DE', lines: [] });
    expect(seen).toEqual([reserved]);
    if (reserved === undefined) return;
    expect(storedDecisionGate(reserved, sale)).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable', message: expect.stringContaining('was started but not finished') } });
  });

  it('lists the later sales in the refusal up to a bound and with their full count', async () => {
    const h = harness();
    const covered = paidAt('first', '2027-01-02T10:00:00.000Z');
    const laterIds = Array.from({ length: 21 }, (_, index) => `later-${String(index).padStart(2, '0')}`);
    for (const id of laterIds) await h.run(paidAt(id, '2027-01-02T10:00:00.000Z'), { ...enabled, ossRegistered: false });
    const first = await h.run(covered, enabled);

    expect(first).toMatchObject({ ok: true, value: { manualReasons: [{ laterOrderIds: laterIds }] } });
    if (!first.ok) return;
    const refusal = storedDecisionGate(first.value, covered);
    expect(refusal).toMatchObject({ ok: false, error: { message: expect.stringContaining('a sale of the same day or later was decided first') } });
    expect(refusal).toMatchObject({ ok: false, error: { message: expect.stringContaining(`(21 sales, first 20 shown: ${laterIds.slice(0, 20).join(', ')})`) } });
  });

  it('explains to staff whether the registration ended or was never recorded', async () => {
    const h = harness();
    const unregistered = { ...enabled, ossRegistered: false };
    const refusal = async (sale: CrossBorderOrder, settings: CrossBorderVatSettings) => {
      const decision = await h.run(sale, settings);
      if (!decision.ok) return decision;
      return storedDecisionGate(decision.value, sale);
    };
    await h.run(paidAt('covered', '2027-02-10T10:00:00.000Z'), enabled);

    expect(await refusal(paidAt('ended', '2027-03-01T10:00:00.000Z'), unregistered)).toMatchObject({
      ok: false, error: { message: expect.stringContaining('no Union OSS registration is recorded for the sale, but one covered another sale dated from 1 January 2027') },
    });
    expect(await refusal(paidAt('missing', '2027-03-02T10:00:00.000Z'), { ...unregistered, destinationTaxationChosen: true })).toMatchObject({
      ok: false, error: { message: expect.stringContaining('destination VAT applies, but no Union OSS registration is recorded for this sale') },
    });
  });

  it('counts neither 2026 sales nor sales outside the threshold as covered by the registration, but counts explicitly chosen ones', async () => {
    const h = harness();
    await h.run(paidAt('in-2026', lastSecondOf2026InWarsaw), enabled);
    await h.run({ ...paidAt('business', '2027-01-05T10:00:00.000Z'), billing: businessBilling }, enabled);
    expect(await h.fake.repository.thresholdTotals('tenant-1', 'live', 2027, null)).toMatchObject({ soldUnderOssRegistration: false });

    await h.run(paidAt('explicit', '2027-01-06T10:00:00.000Z'), { ...enabled, destinationTaxationChosen: true });
    expect(await h.fake.repository.thresholdTotals('tenant-1', 'live', 2029, null)).toMatchObject({ soldUnderOssRegistration: true });
    expect(await h.fake.repository.thresholdTotals('tenant-1', 'test', 2027, null)).toMatchObject({ soldUnderOssRegistration: false });
  });

  it('sends a VAT number from an EU country to manual handling when the billing address is outside the EU', async () => {
    const h = harness({ cardCountry: 'US' });

    expect(await h.run(order({ currency: 'PLN', billing: { ...businessBilling, country: 'US' } }))).toMatchObject({
      ok: true, value: { status: 'manual', vies: { status: 'country_mismatch' }, manualReasons: [{ reason: 'vat_number_country_mismatch', country: 'DE' }] },
    });
    expect(h.viesCalls).toEqual([]);
  });

  it('takes a decision for a Polish billing address with a VAT number from another EU country and sends it to manual handling', async () => {
    const h = harness({ cardCountry: 'PL' });
    const polishAddress = order({ currency: 'PLN', billing: { ...businessBilling, country: 'PL' } });

    expect(needsVatDecision(polishAddress)).toBe(true);
    expect(needsVatDecision(order({ currency: 'PLN', billing: { ...consumerBilling, country: 'PL' } }))).toBe(false);
    expect(await h.run(polishAddress)).toMatchObject({
      ok: true, value: { status: 'manual', vies: { status: 'country_mismatch' }, manualReasons: [{ reason: 'vat_number_country_mismatch', country: 'DE' }] },
    });
    expect(h.viesCalls).toEqual([]);
  });

  it('stores a sale whose product VAT rate cannot be resolved as a manual decision that still counts', async () => {
    const h = harness({ workspaceVat: null });

    expect(await h.run(order({ lines: [line('course', 10_000, null)] }))).toMatchObject({
      ok: true, value: { status: 'manual', manualReasons: [{ reason: 'product_vat_rate_missing', lineIndex: 0 }], thresholdNetPlnCents: 40_000 },
    });
    expect(h.fake.outcomes()).toHaveLength(1);
    expect(await h.fake.repository.thresholdTotals('tenant-1', 'live', 2026, null)).toMatchObject({ currentYearNetPlnCents: 40_000, manualOrders: 1 });
  });

  it('resolves each line of a mixed order on its own: an explicit product rate stays, an inherited line takes the workspace rate', async () => {
    const h = harness({ workspaceVat: standardVat });
    const mixed = order({ currency: 'PLN', amountCents: 23_100, lines: [line('physical', 10_800, 8), line('physical', 12_300, null)], shipping: shippingTo('PL') });

    expect(await h.run(mixed, enabled)).toMatchObject({
      ok: true,
      value: {
        status: 'decided',
        lines: [
          { index: 0, row: 'D1', treatment: { kind: 'domestic', vat: { percent: 8 } } },
          { index: 1, row: 'D1', treatment: { kind: 'domestic', vat: { percent: 23 } } },
        ],
      },
    });
  });

  it('stores a mixed order whose inherited line has no workspace rate as manual and counts that line gross', async () => {
    const h = harness({ workspaceVat: null });
    const mixed = order({ amountCents: 23_100, lines: [line('course', 10_800, 8), line('course', 12_300, null)] });

    expect(await h.run(mixed)).toMatchObject({
      ok: true,
      value: { status: 'manual', lines: [], manualReasons: [{ reason: 'product_vat_rate_missing', lineIndex: 1 }], thresholdNetPlnCents: 40_000 + 49_200 },
    });
    expect(h.fake.outcomes()).toHaveLength(1);
  });

  const lineKinds = [['goods', 'physical'], ['service', 'digital_download'], ['course', 'course']] as const;
  const countries = ['PL', 'DE', null] as const;
  const unknownBillingCases = lineKinds.flatMap(([kind, productType]) => countries.flatMap((cardCountry) => countries.flatMap((deliveryCountry) =>
    [true, false].map((destinationTaxationChosen) => ({ kind, productType, cardCountry, deliveryCountry, destinationTaxationChosen })))));

  it.each(unknownBillingCases)('stores a decision without a billing country for a $kind line, card $cardCountry, delivery $deliveryCountry, destination taxation $destinationTaxationChosen', async ({ kind, productType, cardCountry, deliveryCountry, destinationTaxationChosen }) => {
    const h = harness({ cardCountry });
    const unknownBuyer = order({ currency: 'PLN', billing: null, lines: [line(productType, 10_000)], ...(deliveryCountry === null ? {} : { shipping: shippingTo(deliveryCountry) }) });
    const domesticGoods = kind === 'goods' && deliveryCountry === 'PL' && cardCountry !== 'DE';
    const manualReason = kind === 'goods' && deliveryCountry === null && cardCountry === 'PL' ? 'delivery_country_missing' : 'billing_country_missing';

    const result = await h.run(unknownBuyer, { ...enabled, destinationTaxationChosen });

    expect(result).toMatchObject(domesticGoods
      ? { ok: true, value: { status: 'decided', buyerCountry: null, lines: [{ row: 'D1' }] } }
      : { ok: true, value: { status: 'manual', manualReasons: expect.arrayContaining([expect.objectContaining({ reason: manualReason })]) } });
    expect(h.fake.stored.get('order-1')).toMatchObject({ status: domesticGoods ? 'decided' : 'manual' });
  });

  it.each<[string, Partial<CrossBorderOrder>, string | null, Record<string, unknown>]>([
    ['a service paid with a Polish card', { lines: [line('course', 10_000)] }, 'PL', { status: 'manual', exchangeRate: null, thresholdNetPlnCents: 0, manualReasons: [{ reason: 'billing_country_missing' }] }],
    ['a service without card or delivery country', { lines: [line('digital_download', 10_000)] }, null, { status: 'manual', exchangeRate: null, manualReasons: [{ reason: 'billing_country_missing' }] }],
    ['a service shipped to Poland', { lines: [line('course', 10_000)], shipping: shippingTo('PL') }, null, { status: 'manual', exchangeRate: null, manualReasons: [{ reason: 'billing_country_missing' }] }],
    ['a service paid with a card from another member state', { lines: [line('course', 10_000)] }, 'DE', { status: 'pending', pendingReason: 'exchange_rate_unavailable' }],
    ['goods shipped to Poland', { lines: [line('physical', 10_000)], shipping: shippingTo('PL') }, null, { status: 'pending', pendingReason: 'exchange_rate_unavailable' }],
    ['goods shipped to another member state', { lines: [line('physical', 10_000)], shipping: shippingTo('DE') }, 'DE', { status: 'pending', pendingReason: 'exchange_rate_unavailable' }],
  ])('stores a row for a foreign-currency order without a billing country while the rate is unavailable: %s', async (_label, overrides, cardCountry, expected) => {
    const h = harness({ cardCountry, rate: 'down' });

    await h.run(order({ billing: null, ...overrides }));

    expect(h.fake.stored.get('order-1')).toMatchObject(expected);
  });

  it.each<[string, Partial<OssThresholdTotals>]>([
    ['exceeded earlier this year', { currentYearExceeded: true }],
    ['reached but not passed this year', { currentYearNetPlnCents: 4_200_000 }],
    ['below it', {}],
  ])('sends a virtual education course without a billing country to manual handling when the threshold is %s', async (_label, totals) => {
    const unknownBuyer = order({ currency: 'PLN', billing: null, lines: [line('course', 10_000)], shipping: shippingTo('PL') });
    const virtualEducation: CrossBorderVatSettings = { ...enabled, courseSupplyClassification: 'virtual_education' };

    expect(await harness({ totals, cardCountry: 'PL' }).run(unknownBuyer, virtualEducation)).toMatchObject({ ok: true, value: { status: 'manual', manualReasons: [{ reason: 'billing_country_missing' }] } });
  });

  it.each([
    ['2026-12-20+01:00'],
    [null],
  ])('sends a VIES confirmation dated %s instead of the consultation day to manual handling', async (requestDate) => {
    const h = harness({ vies: { checkVatNumber: async ({ prefix, number }) => ({ status: 'valid', countryCode: prefix, vatNumber: number, name: 'Example GmbH', requestIdentifier: 'WAPI1', requestDate, checkedAt: '2026-12-21T10:01:00.000Z' }) } });

    expect(await h.run(order({ billing: businessBilling }))).toMatchObject({
      ok: true, value: { status: 'manual', vies: { status: 'valid', requestDate }, manualReasons: [{ reason: 'vies_request_date_mismatch' }] },
    });
  });

  it.each([
    ['FR', 'location_evidence_conflict'],
    [null, 'location_evidence_incomplete'],
  ] as const)('sends a consumer service with card country %s to manual handling', async (cardCountry, reason) => {
    expect(await harness({ cardCountry }).run()).toMatchObject({ ok: true, value: { status: 'manual', manualReasons: [{ reason }] } });
  });

  it('requires location evidence for a consumer service outside the EU as well', async () => {
    const outside = order({ currency: 'PLN', billing: { ...consumerBilling, country: 'US' } });

    expect(await harness({ cardCountry: null }).run(outside)).toMatchObject({ ok: true, value: { status: 'manual', manualReasons: [{ reason: 'location_evidence_incomplete' }] } });
    expect(await harness({ cardCountry: 'US' }).run(outside)).toMatchObject({ ok: true, value: { status: 'decided' } });
  });

  it('uses the shipping country for goods and exports only goods shipped outside the EU', async () => {
    const h = harness();
    const exported = await h.run(order({ currency: 'PLN', lines: [line('physical', 10_000)], billing: { ...consumerBilling, country: 'US' }, shipping: shippingTo('US') }));
    const toEu = await harness().run(order({ currency: 'PLN', lines: [line('physical', 10_000)], billing: { ...consumerBilling, country: 'US' }, shipping: shippingTo('DE') }));

    expect(exported).toMatchObject({ ok: true, value: { deliveryCountry: 'US', lines: [{ row: 'N2', treatment: { kind: 'export' } }], flags: ['export_evidence_required'] } });
    expect(h.rateLookups).toEqual([]);
    expect(toEu).toMatchObject({ ok: true, value: { deliveryCountry: 'DE', lines: [{ treatment: { kind: 'domestic' } }] } });
    expect(toEu.ok && toEu.value.lines.some((decided) => decided.row === 'N2')).toBe(false);
  });

  it('sends goods without a delivery country to manual handling', async () => {
    expect(await harness().run(order({ lines: [line('physical', 10_000)] }))).toMatchObject({
      ok: true, value: { status: 'manual', manualReasons: [{ reason: 'delivery_country_missing', lineIndex: 0 }] },
    });
  });

  it('sends goods for a business delivered to another country, and intra-Community supplies, to manual handling', async () => {
    const elsewhere = await harness().run(order({ lines: [line('physical', 10_000)], billing: businessBilling, shipping: shippingTo('AT') }));
    const intraCommunity = await harness().run(order({ lines: [line('physical', 10_000)], billing: businessBilling, shipping: shippingTo('DE') }));

    expect(elsewhere).toMatchObject({ ok: true, value: { status: 'manual', manualReasons: [{ reason: 'delivery_country_mismatch', country: 'AT' }] } });
    expect(intraCommunity).toMatchObject({ ok: true, value: { status: 'manual', manualReasons: [{ reason: 'intra_community_supply' }] } });
  });

  it('sends goods shipped before payment to manual handling because the tax point is unclear', async () => {
    const shipped = order({
      lines: [line('physical', 10_000)],
      shipping: shippingTo('DE'),
      shipment: { carrier: 'other', trackingNumber: 'TRACK1', shippedAt: '2026-12-20T10:00:00.000Z', shippedBy: 'staff-1' },
    });

    expect(await harness().run(shipped)).toMatchObject({ ok: true, value: { status: 'manual', manualReasons: [{ reason: 'tax_point_unclear' }] } });
  });

  it('sends an order without lines to manual handling', async () => {
    expect(await harness().run(order({ lines: [] }))).toMatchObject({ ok: true, value: { status: 'manual', manualReasons: [{ reason: 'order_lines_missing' }] } });
  });

  it('sends every cross-border sale of a VAT-exempt seller to manual handling', async () => {
    expect(await harness().run(order(), enabled, true)).toMatchObject({ ok: true, value: { status: 'manual', manualReasons: [{ reason: 'seller_vat_exempt' }] } });
  });

  it('decides only paid orders', async () => {
    const h = harness();

    expect(await h.run(order({ status: 'pending' }))).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.decideCalls).toEqual([]);
  });

  it('refuses to store a decision when the order changed after its facts were gathered', async () => {
    const h = harness({ lockedOrder: order({ billing: { ...consumerBilling, country: 'FR' } }) });

    expect(await h.run()).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'order_changed' } } });
    expect(h.fake.writes).toEqual([]);
  });

  it('returns the stored decision without consulting VIES or NBP again', async () => {
    const h = harness();
    const first = await h.run(order({ billing: businessBilling }));
    const second = await h.run(order({ billing: businessBilling }));

    expect(second).toEqual(first);
    expect(h.viesCalls).toHaveLength(1);
    expect(h.rateLookups).toHaveLength(1);
    expect(h.fake.outcomes()).toHaveLength(1);
  });
});

describe('previewOrderVat', () => {
  it('computes the decision without storing it, counting other sales only', async () => {
    const h = harness();

    expect(await h.preview()).toMatchObject({ ok: true, value: { status: 'decided', thresholdNetPlnCents: 32_520 } });
    expect(h.fake.writes).toEqual([]);
    expect(h.decideCalls).toEqual([]);
    expect(h.totalsCalls).toEqual([{ mode: 'live', taxYear: 2026, position: { orderId: 'order-1', taxPointDate: expect.any(String) } }]);
  });

  it('returns the stored decision once one exists', async () => {
    const h = harness();
    const decided = await h.run();

    expect(await h.preview()).toEqual(decided);
  });
});

const ctx = (staffRole: 'owner' | null) => ({
  identity: {
    userId: 'user-1', email: 'owner@example.com', name: 'Owner', emailVerified: true,
    tenantAccess: staffRole === null ? 'member' as const : 'staff' as const,
    tenantId: 'tenant-1', tenantSlug: 'acme', tenantName: 'Acme', staffRole,
    memberId: null, image: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  },
});

describe('OSS threshold counter', () => {
  const tenants = (crossBorderVat: CrossBorderVatSettings | null) => ({
    findSettings: async () => ({
      name: 'Acme', socialLinks: [], signInNotice: { enabled: false, text: '' }, billingPortalUrl: null, bunnyStreamLibraryId: null, bunnyStreamCdnHostname: null,
      logoUrl: null, logoDarkUrl: null, accentColor: null, accentLight: null, faviconUrl: null, ogTitle: null, ogDescription: null, ogImageUrl: null,
      supportEmail: null, supportUrl: null, termsUrl: null, privacyUrl: null, defaultHomeSpaceId: null, crossBorderVat,
    }),
  });

  it('reports the live totals of the current Warsaw tax year with pending and manual orders', async () => {
    const calls: unknown[][] = [];
    const counter = await getOssThresholdCounter(ctx('owner'), {
      decisions: {
        thresholdTotals: async (...args) => {
          calls.push(args);
          return { ...EMPTY_THRESHOLD_TOTALS, currentYearNetPlnCents: 4_200_001, previousYearNetPlnCents: 10, pendingOrders: 1, manualOrders: 2, soldUnderOssRegistration: true };
        },
        firstDestinationChoiceSaleDate: async () => '2026-03-02',
      },
      tenants: tenants({ ...enabled, destinationTaxationChosen: true }),
      clock: { nowIso: () => '2026-12-31T23:30:00.000Z' },
    });

    expect(counter).toEqual(ok({
      enabled: true,
      destinationTaxationChosen: true,
      ossRegistered: true,
      taxYear: 2027,
      currentYearNetPlnCents: 4_200_001,
      previousYearNetPlnCents: 10,
      thresholdPlnCents: 4_200_000,
      exceeded: true,
      pendingOrders: 1,
      manualOrders: 2,
      destinationChoiceBindingEnds: '2028-03-02',
      soldUnderOssRegistration: true,
    }));
    expect(calls).toEqual([['tenant-1', 'live', 2027, null]]);
  });

  it('shows a disabled workspace as below the threshold with its zero totals', async () => {
    const counter = await getOssThresholdCounter(ctx('owner'), {
      decisions: { thresholdTotals: async () => EMPTY_THRESHOLD_TOTALS, firstDestinationChoiceSaleDate: async () => null },
      tenants: tenants(null),
      clock: { nowIso: () => '2026-06-01T10:00:00.000Z' },
    });

    expect(counter).toMatchObject({ ok: true, value: { enabled: CROSS_BORDER_VAT_DISABLED.enabled, exceeded: false, taxYear: 2026, destinationChoiceBindingEnds: null, soldUnderOssRegistration: false } });
  });

  it('refuses members', async () => {
    const counter = await getOssThresholdCounter(ctx(null), {
      decisions: { thresholdTotals: async () => EMPTY_THRESHOLD_TOTALS, firstDestinationChoiceSaleDate: async () => null },
      tenants: tenants(null),
      clock: { nowIso: () => '2026-06-01T10:00:00.000Z' },
    });

    expect(counter).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});

describe('getOrderVatDecision', () => {
  it('returns null for an order without a cross-border decision', async () => {
    expect(await getOrderVatDecision(ctx('owner'), 'order-1', { decisions: { findByOrder: async () => null } })).toEqual(ok(null));
  });
});
