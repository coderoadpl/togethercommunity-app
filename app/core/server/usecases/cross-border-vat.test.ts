import { describe, expect, it } from 'vitest';

import {
  CROSS_BORDER_VAT_DISABLED,
  err,
  exchangeRateUnavailable,
  ok,
  type CrossBorderVatSettings,
  type ExchangeRateSnapshot,
  type OrderLine,
  type ViesConsultation,
} from '#core/domain/index.js';

import type { InvoiceExchangeRatePort, OssThresholdTotals, ViesPort } from '../cross-border-ports.js';
import { EMPTY_THRESHOLD_TOTALS, createOrderVatDecisionsFake } from '../testing/order-vat-decisions-fake.js';
import {
  decideStoredOrderVat,
  getOrderVatDecision,
  getOssThresholdCounter,
  previewOrderVat,
  type CrossBorderOrder,
} from './cross-border-vat.js';

const enabled: CrossBorderVatSettings = {
  enabled: true,
  destinationTaxationChosen: false,
  ossRegistered: true,
  courseSupplyClassification: 'electronic_service',
  vatUeRegistered: true,
};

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
  checkVatNumber: async ({ prefix, number }) => ({ status, countryCode: prefix, vatNumber: number, name, requestIdentifier: 'WAPI1', checkedAt: '2026-12-21T10:01:00.000Z' }),
});

const harness = (options: {
  totals?: Partial<OssThresholdTotals>;
  rate?: 'ok' | 'down';
  vies?: ViesPort;
  cardCountry?: string | null;
  lockedOrder?: CrossBorderOrder;
} = {}) => {
  const rateLookups: string[] = [];
  const viesCalls: (string | null)[] = [];
  const decideCalls: { mode: string; taxYear: number }[] = [];
  const totalsCalls: { mode: string; taxYear: number; excludeOrderId: string | null }[] = [];
  let rate = options.rate ?? 'ok';
  const fake = createOrderVatDecisionsFake({
    findOrder: async () => options.lockedOrder ?? current,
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
      totalsCalls.push({ mode: args[1], taxYear: args[2], excludeOrderId: args[3] });
      return thresholdTotals(...args);
    },
  };
  const exchangeRates: InvoiceExchangeRatePort = {
    midRateBefore: async (_currency, taxPointDate) => {
      rateLookups.push(taxPointDate);
      return rate === 'down' ? err(exchangeRateUnavailable('NBP is unavailable')) : ok(eurRate(taxPointDate));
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
    ({ tenantId: 'tenant-1', order: target, settings, fallbackVat: { kind: 'rate' as const, percent: 23 as const }, sellerVatExempt, requesterNip: '5555555555' });
  const run = (target: CrossBorderOrder = order(), settings: CrossBorderVatSettings = enabled, sellerVatExempt = false) => {
    current = target;
    return decideStoredOrderVat(input(target, settings, sellerVatExempt), deps);
  };
  const preview = (target: CrossBorderOrder = order()) => {
    current = target;
    return previewOrderVat(input(target, enabled, false), deps);
  };
  return {
    run, preview, fake, rateLookups, viesCalls, decideCalls, totalsCalls,
    setRate: (next: 'ok' | 'down') => { rate = next; },
  };
};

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
    expect(h.decideCalls).toEqual([{ mode: 'live', taxYear: 2027 }]);
  });

  it('decides a test-mode order against the test bucket only', async () => {
    const h = harness();

    expect(await h.run(order({ mode: 'test' }))).toMatchObject({ ok: true, value: { mode: 'test' } });
    expect(h.decideCalls).toEqual([{ mode: 'test', taxYear: 2026 }]);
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
    expect(h.fake.writes).toHaveLength(1);
  });

  it('records a pending entry when the NBP rate is unavailable and replaces it once the rate arrives', async () => {
    const h = harness({ rate: 'down' });

    expect(await h.run()).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    expect(h.fake.stored.get('order-1')).toMatchObject({ status: 'pending', thresholdNetPlnCents: null, exchangeRate: null });
    h.setRate('ok');
    expect(await h.run()).toMatchObject({ ok: true, value: { status: 'decided', thresholdNetPlnCents: 32_520 } });
    expect(h.fake.writes.map((decision) => decision.status)).toEqual(['pending', 'decided']);
  });

  it('refuses to decide a counting sale while an earlier sale of an unsettled year waits for its rate', async () => {
    const h = harness({ totals: { pendingOrders: 1 } });

    expect(await h.run()).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    expect(h.fake.writes).toEqual([]);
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
    expect(h.fake.writes).toHaveLength(1);
  });
});

describe('previewOrderVat', () => {
  it('computes the decision without storing it, counting other sales only', async () => {
    const h = harness();

    expect(await h.preview()).toMatchObject({ ok: true, value: { status: 'decided', thresholdNetPlnCents: 32_520 } });
    expect(h.fake.writes).toEqual([]);
    expect(h.decideCalls).toEqual([]);
    expect(h.totalsCalls).toEqual([{ mode: 'live', taxYear: 2026, excludeOrderId: 'order-1' }]);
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
          return { ...EMPTY_THRESHOLD_TOTALS, currentYearNetPlnCents: 4_200_001, previousYearNetPlnCents: 10, pendingOrders: 1, manualOrders: 2 };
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
    }));
    expect(calls).toEqual([['tenant-1', 'live', 2027, null]]);
  });

  it('shows a disabled workspace as below the threshold with its zero totals', async () => {
    const counter = await getOssThresholdCounter(ctx('owner'), {
      decisions: { thresholdTotals: async () => EMPTY_THRESHOLD_TOTALS, firstDestinationChoiceSaleDate: async () => null },
      tenants: tenants(null),
      clock: { nowIso: () => '2026-06-01T10:00:00.000Z' },
    });

    expect(counter).toMatchObject({ ok: true, value: { enabled: CROSS_BORDER_VAT_DISABLED.enabled, exceeded: false, taxYear: 2026, destinationChoiceBindingEnds: null } });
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
