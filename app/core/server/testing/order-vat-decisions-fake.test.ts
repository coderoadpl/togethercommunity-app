import { describe, expect, it } from 'vitest';

import { orderVatDecisionSchema } from '#core/domain/cross-border-vat.js';

import { createOrderVatDecisionsFake } from './order-vat-decisions-fake.js';

const olderRowWithoutAmount = (countries: { buyerCountry: string | null; deliveryCountry: string | null }) => orderVatDecisionSchema.parse({
  orderId: 'order-1',
  mode: 'live',
  status: 'manual',
  decidedAt: '2027-02-10T10:01:00.000Z',
  taxYear: 2027,
  taxPointDate: '2027-02-10',
  ...countries,
  currency: 'CZK',
  exchangeRate: null,
  lines: [],
  thresholdNetPlnCents: null,
  thresholdExceeded: false,
  destinationTaxation: false,
  settings: { enabled: true, destinationTaxationChosen: false, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: false },
  sellerVatExempt: false,
  pendingReason: null,
  vies: { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null },
  evidence: [],
  flags: [],
  manualReasons: [{ reason: 'currency_unsupported', lineIndex: null, country: null }],
  legalBasis: [],
});

describe('order VAT decisions fake', () => {
  it.each([
    ['ignores a buyer outside the EU', { buyerCountry: 'US', deliveryCountry: null }, false],
    ['ignores a Polish buyer with a Polish delivery', { buyerCountry: 'PL', deliveryCountry: 'PL' }, false],
    ['keeps a buyer in another member state', { buyerCountry: 'DE', deliveryCountry: null }, true],
    ['keeps a delivery to another member state', { buyerCountry: 'US', deliveryCountry: 'DE' }, true],
    ['keeps a buyer without a known country', { buyerCountry: null, deliveryCountry: 'US' }, true],
  ] as const)('%s when an older registered row has no PLN amount', async (_label, countries, soldUnderOssRegistration) => {
    const fake = createOrderVatDecisionsFake({ findOrder: async () => null });
    fake.stored.set('order-1', olderRowWithoutAmount(countries));

    expect(await fake.repository.thresholdTotals('tenant-1', 'live', 2027, null)).toMatchObject({ soldUnderOssRegistration });
  });
});
