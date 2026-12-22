import { describe, expect, it } from 'vitest';

import {
  CROSS_BORDER_VAT_DISABLED,
  err,
  exchangeRateUnavailable,
  ok,
  type CrossBorderVatSettings,
  type ExchangeRateSnapshot,
  type OrderLine,
  type OrderVatDecision,
} from '#core/domain/index.js';

import type { InvoiceExchangeRatePort, OrderVatDecisionRepository, ViesPort } from '../cross-border-ports.js';
import {
  decideStoredOrderVat,
  getOrderVatDecision,
  getOssThresholdCounter,
  type CrossBorderOrder,
} from './cross-border-vat.js';

const enabled: CrossBorderVatSettings = { enabled: true, ossOptIn: false, courseSupplyClassification: 'electronic_service', vatUeRegistered: true };

const eurRate = (taxPointDate: string): ExchangeRateSnapshot => ({
  source: 'NBP_A', currency: 'EUR', tableNumber: '001/A/NBP/2027', effectiveDate: '2026-12-31', rate: '4.0000', rateScaled: 40_000, taxPointDate, fetchedAt: '2027-01-02T08:00:00.000Z',
});

const line = (productType: OrderLine['productType'], grossCents: number, vatRate: OrderLine['vatRate'] = 23): OrderLine => ({
  productId: `product-${productType}`, name: productType, productType, quantity: 1, grossCents, netCents: 0, vatRate, vatCents: 0, vatExemptionBasis: null, issuedCount: null,
});

const consumerBilling = { nip: null, companyName: '', address: 'Beispielstrasse 1', postalCode: '10115', city: 'Berlin', country: 'DE' };

const order = (overrides: Partial<CrossBorderOrder> = {}): CrossBorderOrder => ({
  id: 'order-1',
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

const harness = (options: {
  totals?: { current: number; previous: number };
  rate?: 'ok' | 'down';
  vies?: ViesPort;
  cardCountry?: string | null;
} = {}) => {
  const stored: OrderVatDecision[] = [];
  const rateLookups: string[] = [];
  const viesCalls: (string | null)[] = [];
  const decisions: OrderVatDecisionRepository = {
    record: async (_tenantId, decision) => {
      stored.push(decision);
      return decision;
    },
    findByOrder: async (_tenantId, orderId) => stored.find((decision) => decision.orderId === orderId) ?? null,
    thresholdTotals: async () => ({
      currentYearNetPlnCents: options.totals?.current ?? 0,
      previousYearNetPlnCents: options.totals?.previous ?? 0,
      unconvertedOrders: 0,
    }),
  };
  const exchangeRates: InvoiceExchangeRatePort = {
    midRateBefore: async (_currency, taxPointDate) => {
      rateLookups.push(taxPointDate);
      return options.rate === 'down' ? err(exchangeRateUnavailable('NBP is unavailable')) : ok(eurRate(taxPointDate));
    },
  };
  const vies: ViesPort = options.vies ?? {
    checkVatNumber: async ({ prefix, number, requesterNip }) => {
      viesCalls.push(requesterNip);
      return { status: 'valid', countryCode: prefix, vatNumber: number, requestIdentifier: 'WAPI1', checkedAt: '2026-12-21T10:01:00.000Z' };
    },
  };
  const deps = {
    decisions,
    exchangeRates,
    vies,
    paymentCountry: { cardCountry: async () => options.cardCountry === undefined ? 'DE' : options.cardCountry },
    clock: { nowIso: () => '2026-12-21T10:01:00.000Z' },
  };
  const decide = (target: CrossBorderOrder, settings: CrossBorderVatSettings = enabled) =>
    decideStoredOrderVat({ tenantId: 'tenant-1', order: target, settings, fallbackVat: { kind: 'rate', percent: 23 }, requesterNip: '5555555555' }, deps);
  return { decide, stored, rateLookups, viesCalls, decisions };
};

describe('decideStoredOrderVat', () => {
  it('keeps Polish VAT below the threshold and records two matching pieces of location evidence', async () => {
    const h = harness();
    const decided = await h.decide(order());

    expect(decided).toMatchObject({
      ok: true,
      value: {
        taxYear: 2026,
        buyerCountry: 'DE',
        destinationTaxation: false,
        thresholdNetPlnCents: 32_520,
        lines: [{ index: 0, row: 'E1', treatment: { kind: 'domestic', procedure: 'WSTO_EE' }, netCents: 8130, vatCents: 1870 }],
        evidence: [{ kind: 'billing_address', country: 'DE' }, { kind: 'payment_card', country: 'DE' }],
        flags: [],
      },
    });
    expect(h.rateLookups).toEqual(['2026-12-21']);
  });

  it('taxes the sale that crosses the threshold in the destination country', async () => {
    const below = await harness({ totals: { current: 4_200_000 - 32_520, previous: 0 } }).decide(order());
    const crossing = await harness({ totals: { current: 4_200_000 - 32_519, previous: 0 } }).decide(order());

    expect(below).toMatchObject({ ok: true, value: { destinationTaxation: false, lines: [{ row: 'E1' }] } });
    expect(crossing).toMatchObject({
      ok: true,
      value: { destinationTaxation: true, lines: [{ row: 'E2', treatment: { kind: 'oss', country: 'DE', basisPoints: 1900 } }] },
    });
  });

  it('keeps destination taxation for the whole year after a year above the threshold', async () => {
    expect(await harness({ totals: { current: 0, previous: 4_200_001 } }).decide(order())).toMatchObject({
      ok: true, value: { destinationTaxation: true, lines: [{ row: 'E2' }] },
    });
  });

  it('assigns a sale paid on New Year night in Warsaw to the new tax year', async () => {
    const h = harness();
    expect(await h.decide(order({ paidAt: '2026-12-31T23:30:00.000Z' }))).toMatchObject({ ok: true, value: { taxYear: 2027 } });
    expect(h.rateLookups).toEqual(['2027-01-01']);
  });

  it('records the VIES consultation for an EU business and applies reverse charge', async () => {
    const h = harness();
    const decided = await h.decide(order({ billing: { ...consumerBilling, companyName: 'Example GmbH', euVatId: 'DE123456789' } }));

    expect(decided).toMatchObject({
      ok: true,
      value: {
        vies: { status: 'valid', countryCode: 'DE', vatNumber: '123456789', requestIdentifier: 'WAPI1' },
        lines: [{ row: 'B1', treatment: { kind: 'reverse_charge' }, netCents: 10_000, vatCents: 0 }],
        thresholdNetPlnCents: 0,
        evidence: [],
      },
    });
    expect(h.viesCalls).toEqual(['5555555555']);
  });

  it('treats the buyer as a consumer and flags the order when VIES is down', async () => {
    const h = harness({
      vies: { checkVatNumber: async ({ prefix, number }) => ({ status: 'unavailable', countryCode: prefix, vatNumber: number, requestIdentifier: null, checkedAt: '2026-12-21T10:01:00.000Z' }) },
    });
    const decided = await h.decide(order({ lines: [line('physical', 10_000)], billing: { ...consumerBilling, euVatId: 'DE123456789' } }));

    expect(decided).toMatchObject({
      ok: true,
      value: { lines: [{ row: 'B5', treatment: { kind: 'domestic', procedure: 'WSTO_EE' } }], flags: ['vies_unavailable'] },
    });
  });

  it('rejects a VAT id from another country than the billing address without calling VIES', async () => {
    const h = harness();
    const decided = await h.decide(order({ billing: { ...consumerBilling, euVatId: 'ATU12345678' } }));

    expect(decided).toMatchObject({ ok: true, value: { vies: { status: 'invalid' }, lines: [{ row: 'B4' }] } });
    expect(h.viesCalls).toEqual([]);
  });

  it('blocks a destination sale without a maintained rate and stores nothing', async () => {
    const h = harness({ totals: { current: 0, previous: 5_000_000 } });
    const decided = await h.decide(order({ lines: [line('digital_download', 10_000, 8)] }));

    expect(decided).toMatchObject({ ok: false, error: { code: 'cross_border_rate_missing' } });
    expect(h.stored).toEqual([]);
  });

  it('fails retryably without a decision when the NBP rate is unavailable', async () => {
    const h = harness({ rate: 'down' });

    expect(await h.decide(order())).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    expect(h.stored).toEqual([]);
  });

  it('flags conflicting and missing location evidence', async () => {
    expect(await harness({ cardCountry: 'FR' }).decide(order())).toMatchObject({ ok: true, value: { flags: ['location_evidence_conflict'] } });
    expect(await harness({ cardCountry: null }).decide(order())).toMatchObject({ ok: true, value: { flags: ['location_evidence_incomplete'] } });
  });

  it('marks an export of goods for evidence and needs no rate for a PLN order', async () => {
    const h = harness();
    const decided = await h.decide(order({ currency: 'PLN', lines: [line('physical', 10_000)], billing: { ...consumerBilling, country: 'US' } }));

    expect(decided).toMatchObject({ ok: true, value: { lines: [{ row: 'N2', treatment: { kind: 'export' } }], flags: ['export_evidence_required'] } });
    expect(h.rateLookups).toEqual([]);
  });

  it('returns the stored decision instead of deciding again', async () => {
    const h = harness();
    const first = await h.decide(order());
    const second = await h.decide(order({ billing: { ...consumerBilling, country: 'FR' } }));

    expect(second).toEqual(first);
    expect(h.stored).toHaveLength(1);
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

  it('reports the current Warsaw tax year totals against the threshold', async () => {
    const years: number[] = [];
    const counter = await getOssThresholdCounter(ctx('owner'), {
      decisions: {
        thresholdTotals: async (_tenantId, taxYear) => {
          years.push(taxYear);
          return { currentYearNetPlnCents: 4_200_001, previousYearNetPlnCents: 10, unconvertedOrders: 1 };
        },
      },
      tenants: tenants(enabled),
      clock: { nowIso: () => '2026-12-31T23:30:00.000Z' },
    });

    expect(counter).toEqual(ok({
      enabled: true, ossOptIn: false, taxYear: 2027, currentYearNetPlnCents: 4_200_001, previousYearNetPlnCents: 10,
      thresholdPlnCents: 4_200_000, exceeded: true, unconvertedOrders: 1,
    }));
    expect(years).toEqual([2027]);
  });

  it('shows a disabled workspace as below the threshold with its zero totals', async () => {
    const counter = await getOssThresholdCounter(ctx('owner'), {
      decisions: { thresholdTotals: async () => ({ currentYearNetPlnCents: 0, previousYearNetPlnCents: 0, unconvertedOrders: 0 }) },
      tenants: tenants(null),
      clock: { nowIso: () => '2026-06-01T10:00:00.000Z' },
    });

    expect(counter).toMatchObject({ ok: true, value: { enabled: CROSS_BORDER_VAT_DISABLED.enabled, exceeded: false, taxYear: 2026 } });
  });

  it('refuses members', async () => {
    const counter = await getOssThresholdCounter(ctx(null), {
      decisions: { thresholdTotals: async () => ({ currentYearNetPlnCents: 0, previousYearNetPlnCents: 0, unconvertedOrders: 0 }) },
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
