import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { crossBorderVatContracts } from '#core/contract/cross-border-vat.js';
import { type Identity } from '#core/domain/index.js';
import { orderVatDecisionSchema, type OrderVatDecision } from '#core/domain/cross-border-vat.js';
import type { InvoiceCrossBorderDeps } from '#core/server/index.js';
import { createOrderVatDecisionsFake } from '#core/server/testing/order-vat-decisions-fake.js';

import type { AppVars } from './app-vars.js';
import { registerCrossBorderVatRoutes } from './cross-border-vat-routes.js';

const identity = (staffRole: 'owner' | null): Identity => ({
  userId: 'person', email: 'person@example.org', name: 'Person', emailVerified: true, image: null,
  tenantAccess: staffRole === null ? 'member' : 'staff', tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace',
  staffRole, memberId: staffRole === null ? 'member' : null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null,
  memberLanguage: null, memberVideoAutoplay: false,
});

const decision: OrderVatDecision = orderVatDecisionSchema.parse({
  orderId: 'order-eu', mode: 'live', status: 'decided', decidedAt: '2027-03-02T10:00:00.000Z', taxYear: 2027, taxPointDate: '2027-03-02',
  buyerCountry: 'DE', deliveryCountry: null, currency: 'EUR', exchangeRate: null,
  lines: [{ index: 0, row: 'E2', supplyKind: 'electronic_service', treatment: { kind: 'oss', country: 'DE', basisPoints: 1900 }, netCents: 8403, vatCents: 1597, grossCents: 10_000, countsTowardThreshold: true }],
  thresholdNetPlnCents: 35_720, thresholdExceeded: true, destinationTaxation: true, settings: { enabled: true, destinationTaxationChosen: false, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: true }, sellerVatExempt: false, pendingReason: null,
  vies: { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null },
  evidence: [{ kind: 'billing_address', country: 'DE' }, { kind: 'payment_card', country: 'DE' }],
  flags: [], manualReasons: [], legalBasis: ['art. 28k'],
});

const unused = (): never => { throw new Error('not used'); };

const crossBorder = (): InvoiceCrossBorderDeps => {
  const decisions = createOrderVatDecisionsFake({
    findOrder: async () => null,
    totals: { currentYearNetPlnCents: 4_100_000, previousYearNetPlnCents: 1_000_000, currentYearExceeded: true, pendingOrders: 1, manualOrders: 2 },
    firstDestinationChoiceSaleDate: '2026-03-02',
  });
  decisions.stored.set(decision.orderId, decision);
  return {
    settings: {
      findSettings: async () => ({
        name: 'Acme', socialLinks: [], signInNotice: { enabled: false, text: '' }, billingPortalUrl: null, bunnyStreamLibraryId: null, bunnyStreamCdnHostname: null,
        logoUrl: null, logoDarkUrl: null, accentColor: null, accentLight: null, faviconUrl: null, ogTitle: null, ogDescription: null, ogImageUrl: null,
        supportEmail: null, supportUrl: null, termsUrl: null, privacyUrl: null, defaultHomeSpaceId: null,
        crossBorderVat: { enabled: true, destinationTaxationChosen: true, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: true },
      }),
    },
    decisions: {
      ...decisions.repository,
      findByOrder: async (tenantId, orderId) => tenantId === 'workspace' ? decisions.repository.findByOrder(tenantId, orderId) : null,
    },
    exchangeRates: { midRateBefore: unused },
    vies: { checkVatNumber: unused },
    paymentCountry: { cardCountry: unused },
  };
};

const harness = (staffRole: 'owner' | null, deps: InvoiceCrossBorderDeps | null = crossBorder()) => {
  const app = new Hono<AppVars>();
  app.use('*', async (c, next) => { c.set('identity', identity(staffRole)); await next(); });
  registerCrossBorderVatRoutes(app, { ...(deps === null ? {} : { crossBorder: deps }), clock: { nowIso: () => '2027-03-02T10:00:00.000Z' } });
  return app;
};

describe('cross-border VAT HTTP contracts', () => {
  it('returns the OSS threshold counter of the Warsaw tax year with pending, manual and binding details', async () => {
    const response = await harness('owner').request('/api/sales/oss-threshold');
    expect(response.status).toBe(200);
    expect(z.object({ data: crossBorderVatContracts.ossThresholdCounter.output }).parse(await response.json()).data).toEqual({
      enabled: true, destinationTaxationChosen: true, ossRegistered: true, taxYear: 2027,
      currentYearNetPlnCents: 4_135_720, previousYearNetPlnCents: 1_000_000, thresholdPlnCents: 4_200_000, exceeded: true,
      pendingOrders: 1, manualOrders: 2, destinationChoiceBindingEnds: '2028-03-02', registrationChoiceBindingEnds: '2029-03-02',
    });
  });

  it('returns the stored decision of an order and null when none was made', async () => {
    const app = harness('owner');
    const stored = await app.request('/api/orders/order-eu/vat-decision');
    expect(stored.status).toBe(200);
    const envelope = z.object({ data: crossBorderVatContracts.orderVatDecision.output });
    expect(envelope.parse(await stored.json()).data).toEqual(decision);
    const missing = await app.request('/api/orders/order-pl/vat-decision');
    expect(envelope.parse(await missing.json()).data).toBeNull();
  });

  it('refuses members and answers 500 when the adapters are not wired', async () => {
    expect((await harness(null).request('/api/sales/oss-threshold')).status).toBe(403);
    expect((await harness(null).request('/api/orders/order-eu/vat-decision')).status).toBe(403);
    expect((await harness('owner', null).request('/api/sales/oss-threshold')).status).toBe(500);
  });
});
