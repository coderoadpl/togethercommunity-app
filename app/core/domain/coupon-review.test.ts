import { describe, expect, it } from 'vitest';

import { couponReviewScopeProductIds, couponReviewSentences, isCouponWarning, type CouponReviewSentence } from './coupon-review.js';
import { calculateDiscount } from './coupon.js';

interface Row {
  code: string;
  kind: 'percent' | 'amount';
  value: number;
  currency?: string;
  scope: { kind: 'all' } | { kind: 'products'; productIds: string[] };
  appliesTo: 'one_time' | 'recurring' | 'both';
  recurringDuration: 'first_invoice' | 'forever';
  startsAt?: string;
  endsAt?: string;
  maxRedemptions?: number;
  maxRedemptionsPerMember?: number;
}

const PERCENT: Row = { code: 'SPRING10', kind: 'percent', value: 10, scope: { kind: 'all' }, appliesTo: 'one_time', recurringDuration: 'first_invoice' };

const stored = (row: Row, extra: Record<string, unknown> = {}) => {
  const kept = row.scope.kind === 'products' ? [...row.scope.productIds].sort() : null;
  return {
    operation: 'coupon.create',
    effect: {
      exists: { before: false, after: true },
      codeFree: { before: true, after: true },
      ...Object.fromEntries(Object.entries({ ...row, status: 'active' }).map(([field, value]) => [field, { before: null, after: value }])),
      ...(kept === null ? {} : { scopeProducts: { before: kept, after: kept } }),
      ...extra,
    },
  };
};

const kinds = (row: Row, products?: Parameters<typeof couponReviewSentences>[1]) =>
  couponReviewSentences(stored(row), products)?.map((sentence) => sentence.kind);

const warnings = (row: Row): CouponReviewSentence[] => (couponReviewSentences(stored(row)) ?? []).filter(isCouponWarning);

describe('the sentences of a proposed coupon', () => {
  it('reads a one-time percent coupon for every product with no limits and no window', () => {
    expect(couponReviewSentences(stored(PERCENT))).toEqual([
      { kind: 'coupon-created', code: 'SPRING10' },
      { kind: 'percent-off', percent: 10 },
      { kind: 'products-total' },
      { kind: 'purchase-kinds', appliesTo: 'one_time' },
      { kind: 'scope-all' },
      { kind: 'coupon-where' },
      { kind: 'window', startsAt: null, endsAt: null },
      { kind: 'total-limit', count: null },
      { kind: 'buyer-limit', count: null },
    ]);
  });

  it('reads an amount coupon on both purchase kinds with limits, a window and a product scope', () => {
    const row: Row = {
      code: 'SAVE-50', kind: 'amount', value: 5_000, currency: 'PLN', scope: { kind: 'products', productIds: ['p-2', 'p-1'] },
      appliesTo: 'both', recurringDuration: 'forever', startsAt: '2030-01-01T00:00:00.000Z', endsAt: '2030-02-01T00:00:00.000Z',
      maxRedemptions: 10, maxRedemptionsPerMember: 1,
    };
    expect(couponReviewSentences(stored(row), [{ id: 'p-1', title: 'Course' }, { id: 'p-2', title: null }])).toEqual([
      { kind: 'coupon-created', code: 'SAVE-50' },
      { kind: 'amount-off', amountMinor: 5_000, currency: 'PLN' },
      { kind: 'products-total' },
      { kind: 'free-amount', amountMinor: 5_000, currency: 'PLN' },
      { kind: 'free-shipped' },
      { kind: 'purchase-kinds', appliesTo: 'both' },
      { kind: 'subscription-invoices', duration: 'forever' },
      { kind: 'subscription-created' },
      { kind: 'scope-products', products: [{ id: 'p-1', title: 'Course' }, { id: 'p-2', title: null }] },
      { kind: 'coupon-where' },
      { kind: 'window', startsAt: '2030-01-01T00:00:00.000Z', endsAt: '2030-02-01T00:00:00.000Z' },
      { kind: 'page-opened', endsAt: '2030-02-01T00:00:00.000Z' },
      { kind: 'never-works', endsAt: '2030-02-01T00:00:00.000Z' },
      { kind: 'total-limit', count: 10 },
      { kind: 'buyer-limit', count: 1 },
      { kind: 'uses-kept' },
    ]);
    expect(couponReviewScopeProductIds(stored(row))).toEqual(['p-1', 'p-2']);
  });

  it.each([
    ['49% one-time', { value: 49 }, []],
    ['50% one-time', { value: 50 }, [{ kind: 'free-rounding', threshold: 1 }, { kind: 'free-shipped' }]],
    ['75% on both kinds', { value: 75, appliesTo: 'both' as const }, [{ kind: 'free-rounding', threshold: 2 }, { kind: 'free-shipped' }]],
    ['99% one-time', { value: 99 }, [{ kind: 'free-rounding', threshold: 50 }, { kind: 'free-shipped' }]],
    ['100% one-time', { value: 100 }, [{ kind: 'free-full' }, { kind: 'free-shipped' }]],
    ['100% on subscriptions only', { value: 100, appliesTo: 'recurring' as const }, []],
  ])('warns about a free order for %s', (_label, change, expected) => {
    expect(warnings({ ...PERCENT, ...change })).toEqual(expected);
  });

  it.each([
    [49, null],
    [50, { kind: 'free-rounding', threshold: 1 }],
    [90, { kind: 'free-rounding', threshold: 5 }],
    [99, { kind: 'free-rounding', threshold: 50 }],
    [100, { kind: 'free-full' }],
  ])('warns at %i%% about exactly the positive totals up to 100 minor units that the checkout discounts in full', (percent, warning) => {
    const totals = Array.from({ length: 101 }, (_, total) => total);
    const freeTotals = totals.filter((total) => total > 0 && calculateDiscount(total, { kind: 'percent', value: percent }) === total);
    const warnedUpTo = warning === null ? 0 : 'threshold' in warning ? warning.threshold : 100;
    const warned = totals.filter((total) => total > 0 && total <= warnedUpTo);
    expect(calculateDiscount(0, { kind: 'percent', value: percent })).toBe(0);
    expect(warnings({ ...PERCENT, value: percent })[0] ?? null).toEqual(warning);
    expect(freeTotals).toEqual(warned);
  });

  it.each([
    ['49% first invoice', { value: 49, appliesTo: 'recurring' as const }, ['subscription-invoices']],
    ['50% first invoice', { value: 50, appliesTo: 'recurring' as const }, ['subscription-invoices', 'subscription-created']],
    ['one-time', { value: 100 }, []],
  ])('says what a subscription gets for %s', (_label, change, expected) => {
    expect(kinds({ ...PERCENT, ...change })?.filter((kind) => kind.startsWith('subscription'))).toEqual(expected);
  });

  it('reads a start without an end and a single limit', () => {
    const sentences = couponReviewSentences(stored({ ...PERCENT, startsAt: '2030-01-01T00:00:00.000Z', maxRedemptionsPerMember: 2 }));
    expect(sentences?.slice(-4)).toEqual([
      { kind: 'window', startsAt: '2030-01-01T00:00:00.000Z', endsAt: null },
      { kind: 'total-limit', count: null },
      { kind: 'buyer-limit', count: 2 },
      { kind: 'uses-kept' },
    ]);
  });

  it('shows hidden characters of the code, the ids and the titles', () => {
    const row: Row = { ...PERCENT, code: 'A​B', scope: { kind: 'products', productIds: ['p‮1'] } };
    const sentences = couponReviewSentences(stored(row), [{ id: 'p‮1', title: 'T​itle' }]) ?? [];
    expect(JSON.stringify(sentences)).not.toMatch(/[​‮]/u);
    expect(sentences[0]).toEqual({ kind: 'coupon-created', code: 'A[U+200B]B' });
  });

  it.each([
    ['another operation', { ...stored(PERCENT), operation: 'coupon.update' }],
    ['an unknown field', stored(PERCENT, { partnerLabel: { before: null, after: 'x' } })],
    ['a currency on a percent', stored({ ...PERCENT, currency: 'PLN' })],
    ['an amount without a currency', stored({ ...PERCENT, kind: 'amount' })],
    ['a percent above 100', stored({ ...PERCENT, value: 101 })],
    ['a start not before the end', stored({ ...PERCENT, startsAt: '2030-02-01T00:00:00.000Z', endsAt: '2030-02-01T00:00:00.000Z' })],
    ['an end with seconds', stored({ ...PERCENT, endsAt: '2030-02-01T00:00:30.000Z' })],
    ['an end without its milliseconds', stored({ ...PERCENT, endsAt: '2030-02-01T00:00:00Z' })],
    ['a start that is no calendar day', stored({ ...PERCENT, startsAt: '2030-02-30T00:00:00.000Z' })],
    ['a one-time coupon with a forever duration', stored({ ...PERCENT, recurringDuration: 'forever' })],
    ['a per-buyer limit above the total limit', stored({ ...PERCENT, maxRedemptions: 1, maxRedemptionsPerMember: 2 })],
    ['kept products on an all-products scope', stored(PERCENT, { scopeProducts: { before: ['p-1'], after: ['p-1'] } })],
    ['kept products that differ from the scope', stored({ ...PERCENT, scope: { kind: 'products', productIds: ['p-1'] } }, { scopeProducts: { before: ['p-2'], after: ['p-2'] } })],
    ['a stored value that changed', stored(PERCENT, { codeFree: { before: false, after: true } })],
  ])('treats %s as unreadable', (_label, item) => {
    expect(couponReviewSentences(item, [])).toBeNull();
  });

  it('treats a product scope as unreadable without the product names', () => {
    const row: Row = { ...PERCENT, scope: { kind: 'products', productIds: ['p-1'] } };
    expect(couponReviewSentences(stored(row))).toBeNull();
    expect(kinds(row, [])).toContain('scope-products');
  });
});
