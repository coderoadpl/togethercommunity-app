import { describe, expect, it } from 'vitest';

import type { CouponReviewSentence } from '#core/domain/index.js';

import { couponCliFormat, couponSentenceText } from '../apps/cli/src/change-proposal-output.js';
import { couponMessageText } from '../apps/web/src/features/home/proposals/coupon-message.js';
import { en } from '../apps/web/src/i18n/en.js';
import { formatMinorUnitsPrice } from '../apps/web/src/lib/format.js';

const straightQuotes = (text: string): string => text.replaceAll(/[“”]/gu, '"');

type SentenceFixtures = { [Kind in CouponReviewSentence['kind']]: ReadonlyArray<Extract<CouponReviewSentence, { kind: Kind }>> };

const START = '2030-01-01T08:00:00.000Z';

const END = '2030-01-31T22:00:00.000Z';

const FIXTURES: SentenceFixtures = {
  'coupon-created': [{ kind: 'coupon-created', code: 'SPRING60' }, { kind: 'coupon-created', code: 'A[U+200B]B' }],
  'coupon-where': [{ kind: 'coupon-where', salesLink: true }, { kind: 'coupon-where', salesLink: false }],
  'percent-off': [{ kind: 'percent-off', percent: 1 }, { kind: 'percent-off', percent: 60 }],
  'amount-off': [{ kind: 'amount-off', amountMinor: 5000, currency: 'PLN' }, { kind: 'amount-off', amountMinor: 5, currency: 'EUR' }],
  'per-unit-off': [{ kind: 'per-unit-off', amountMinor: 1000, currency: 'PLN' }],
  'free-per-unit': [{ kind: 'free-per-unit' }],
  'products-total': [{ kind: 'products-total' }],
  'purchase-kinds': [{ kind: 'purchase-kinds', appliesTo: 'one_time' }, { kind: 'purchase-kinds', appliesTo: 'recurring' }, { kind: 'purchase-kinds', appliesTo: 'both' }],
  'subscription-invoices': [{ kind: 'subscription-invoices', duration: 'first_invoice' }, { kind: 'subscription-invoices', duration: 'forever' }],
  'subscription-created': [{ kind: 'subscription-created' }],
  'scope-all': [{ kind: 'scope-all' }],
  'scope-products': [
    { kind: 'scope-products', perUnit: true, products: [{ id: 'product-acme-kit', title: 'Starter kit' }] },
    { kind: 'scope-products', products: [{ id: 'product-acme-kit', title: 'Starter kit' }] },
    { kind: 'scope-products', products: [{ id: 'product-acme-old', title: null }] },
    { kind: 'scope-products', products: [{ id: 'product-studio-bowl', title: 'Glazed bowl' }, { id: 'product-studio-mug', title: 'Glazed bowl' }, { id: 'product-studio-old', title: null }] },
  ],
  'total-limit': [{ kind: 'total-limit', count: null }, { kind: 'total-limit', count: 1 }, { kind: 'total-limit', count: 22 }],
  'buyer-limit': [{ kind: 'buyer-limit', count: null }, { kind: 'buyer-limit', count: 1 }, { kind: 'buyer-limit', count: 5 }],
  'buyer-limit-email': [{ kind: 'buyer-limit-email' }],
  'uses-kept': [{ kind: 'uses-kept' }],
  'renewals-not-counted': [{ kind: 'renewals-not-counted' }],
  window: [
    { kind: 'window', startsAt: null, endsAt: null },
    { kind: 'window', startsAt: null, endsAt: END },
    { kind: 'window', startsAt: START, endsAt: null },
    { kind: 'window', startsAt: START, endsAt: END },
  ],
  'page-opened': [
    { kind: 'page-opened', endsAt: END, limited: false },
    { kind: 'page-opened', endsAt: END, limited: true },
    { kind: 'page-opened', endsAt: null, limited: true },
  ],
  'never-works': [{ kind: 'never-works', endsAt: END }],
  'free-full': [{ kind: 'free-full' }],
  'free-amount': [{ kind: 'free-amount', amountMinor: 500, currency: 'EUR' }],
  'free-rounding': [{ kind: 'free-rounding', threshold: 1 }, { kind: 'free-rounding', threshold: 50 }],
  'free-shipped': [{ kind: 'free-shipped' }],
  'archive-code': [{ kind: 'archive-code', code: 'SPRING60' }, { kind: 'archive-code', code: 'A[U+200B]B' }],
  'archive-page-opened': [{ kind: 'archive-page-opened' }],
  'archive-free-first-invoice': [{ kind: 'archive-free-first-invoice' }],
  'archive-subscription-started': [{ kind: 'archive-subscription-started' }],
  'archive-renewals': [{ kind: 'archive-renewals' }],
  'archive-final': [{ kind: 'archive-final' }],
};

const SENTENCES: readonly CouponReviewSentence[] = Object.values(FIXTURES).flat();

describe('the owner CLI coupon sentences', () => {
  it.each(SENTENCES)('say in English what the panel formatter says for %j', (sentence) => {
    expect(couponSentenceText(sentence)).toBe(straightQuotes(couponMessageText(en.changeProposals, couponCliFormat, sentence)));
  });

  it('shows an instant in UTC with its label', () => {
    expect(couponSentenceText({ kind: 'never-works', endsAt: END })).toBe('If this is approved at or after 2030-01-31 22:00 UTC, the code never works.');
  });

  const majorUnits = { en: (text: string): string => text.replaceAll(/[^\d.-]/gu, ''), pl: (text: string): string => text.replaceAll(/[^\d,-]/gu, '').replace(',', '.') };

  it.each(['PLN', 'EUR', 'USD'].flatMap((currency) => ([[5_000, '50.00'], [1_234, '12.34'], [10_000_000, '100000.00'], [5, '0.05']] as const).map(([amountMinor, major]) => [currency, amountMinor, major] as const)))(
    'shows %s %i as %s in major units in the owner CLI and in the panel in both languages',
    (currency, amountMinor, major) => {
      expect(couponCliFormat.amount(amountMinor, currency)).toBe(`${major} ${currency}`);
      expect(majorUnits.en(formatMinorUnitsPrice(amountMinor, currency, 'en'))).toBe(major);
      expect(majorUnits.pl(formatMinorUnitsPrice(amountMinor, currency, 'pl'))).toBe(major);
    },
  );
});
