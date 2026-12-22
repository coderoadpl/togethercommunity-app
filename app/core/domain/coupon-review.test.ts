import { describe, expect, it } from 'vitest';

import { couponArchiveReview, couponReviewCode, couponReviewScopeProductIds, couponReviewSentences, isCouponWarning, type CouponReviewSentence } from './coupon-review.js';
import { calculateDiscount } from './coupon.js';
import { COUPON_PROPOSAL_LIMITS } from './coupon-proposal.js';

interface Row {
  code: string;
  kind: 'percent' | 'amount';
  value: number;
  currency?: string;
  scope: ({ kind: 'all' } | { kind: 'products'; productIds: string[] }) & { mode?: 'whole_order' | 'per_unit' };
  appliesTo: 'one_time' | 'recurring' | 'both';
  recurringDuration: 'first_invoice' | 'forever';
  startsAt?: string;
  endsAt?: string;
  maxRedemptions?: number;
  maxRedemptionsPerMember?: number;
}

const SCOPE_OVER_LIMIT = Array.from({ length: COUPON_PROPOSAL_LIMITS.scopeProducts + 1 }, (_, index) => `p-${String(index).padStart(2, '0')}`);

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
  it('describes capped per-unit discounts and mixed carts without promising a free whole order', () => {
    const row: Row = { ...PERCENT, kind: 'amount', value: 1000, currency: 'PLN', scope: { kind: 'products', productIds: ['p-1'], mode: 'per_unit' } };
    const sentences = couponReviewSentences(stored(row), []);
    expect(sentences).toContainEqual({ kind: 'per-unit-off', amountMinor: 1000, currency: 'PLN' });
    expect(sentences).toContainEqual({ kind: 'scope-products', perUnit: true, products: [{ id: 'p-1', title: null }] });
    expect(sentences).toContainEqual({ kind: 'free-per-unit' });
    expect(sentences?.some((sentence) => sentence.kind === 'free-amount')).toBe(false);
    expect(couponReviewSentences(stored({ ...PERCENT, scope: row.scope }))).toBeNull();
    expect(couponReviewSentences(stored({ ...row, appliesTo: 'recurring' }))).toBeNull();
  });

  it('reads a one-time percent coupon for every product with no limits and no window', () => {
    expect(couponReviewSentences(stored(PERCENT))).toEqual([
      { kind: 'coupon-created', code: 'SPRING10' },
      { kind: 'percent-off', percent: 10 },
      { kind: 'products-total' },
      { kind: 'purchase-kinds', appliesTo: 'one_time' },
      { kind: 'scope-all' },
      { kind: 'coupon-where', salesLink: true },
      { kind: 'window', startsAt: null, endsAt: null },
      { kind: 'total-limit', count: null },
      { kind: 'buyer-limit', count: null },
    ]);
  });

  it('reads an amount coupon on both purchase kinds with limits, a window and a product scope', () => {
    const row: Row = {
      code: 'SAVE-50', kind: 'amount', value: 5_000, currency: 'PLN', scope: { kind: 'products', productIds: ['p-1', 'p-2'] },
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
      { kind: 'coupon-where', salesLink: true },
      { kind: 'window', startsAt: '2030-01-01T00:00:00.000Z', endsAt: '2030-02-01T00:00:00.000Z' },
      { kind: 'never-works', endsAt: '2030-02-01T00:00:00.000Z' },
      { kind: 'total-limit', count: 10 },
      { kind: 'buyer-limit', count: 1 },
      { kind: 'buyer-limit-email' },
      { kind: 'uses-kept' },
      { kind: 'renewals-not-counted' },
      { kind: 'page-opened', endsAt: '2030-02-01T00:00:00.000Z', limited: true },
    ]);
    expect(couponReviewCode(stored(row))).toBe('SAVE-50');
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

  it('reads a start without an end and a single limit, with one open-page sentence for the limit', () => {
    const sentences = couponReviewSentences(stored({ ...PERCENT, startsAt: '2030-01-01T00:00:00.000Z', maxRedemptionsPerMember: 2 }));
    expect(sentences?.slice(-6)).toEqual([
      { kind: 'window', startsAt: '2030-01-01T00:00:00.000Z', endsAt: null },
      { kind: 'total-limit', count: null },
      { kind: 'buyer-limit', count: 2 },
      { kind: 'buyer-limit-email' },
      { kind: 'uses-kept' },
      { kind: 'page-opened', endsAt: null, limited: true },
    ]);
  });

  it.each([
    ['an end and no limit', { endsAt: '2030-02-01T00:00:00.000Z' }, [{ kind: 'page-opened', endsAt: '2030-02-01T00:00:00.000Z', limited: false }]],
    ['neither an end nor a limit', {}, []],
  ])('states the open payment page once for %s', (_label, change, expected) => {
    expect(couponReviewSentences(stored({ ...PERCENT, ...change }))?.filter((sentence) => sentence.kind === 'page-opened')).toEqual(expected);
  });

  it.each([
    ['one-time', {}, true],
    ['both kinds', { appliesTo: 'both' as const }, true],
    ['subscriptions only', { appliesTo: 'recurring' as const }, false],
  ])('names the sales link only when one-time purchases are eligible (%s)', (_label, change, salesLink) => {
    expect(couponReviewSentences(stored({ ...PERCENT, ...change }))?.find((sentence) => sentence.kind === 'coupon-where')).toEqual({ kind: 'coupon-where', salesLink });
  });

  it.each([
    ['forever with a limit', { appliesTo: 'recurring' as const, recurringDuration: 'forever' as const, maxRedemptions: 5 }, true],
    ['forever without a limit', { appliesTo: 'recurring' as const, recurringDuration: 'forever' as const }, false],
    ['first invoice with a limit', { appliesTo: 'both' as const, maxRedemptions: 5 }, false],
  ])('says renewals are not counted only for %s', (_label, change, said) => {
    expect(kinds({ ...PERCENT, ...change })?.includes('renewals-not-counted')).toBe(said);
  });

  it.each([
    ['a per-buyer limit', { maxRedemptionsPerMember: 2 }, ['buyer-limit', 'buyer-limit-email']],
    ['only a total limit', { maxRedemptions: 5 }, ['buyer-limit']],
  ])('follows the buyer limit with the email-address sentence only for %s', (_label, change, expected) => {
    expect(kinds({ ...PERCENT, ...change })?.filter((kind) => kind.startsWith('buyer-limit'))).toEqual(expected);
  });

  it('shows hidden characters of the product ids and the live titles', () => {
    const row: Row = { ...PERCENT, scope: { kind: 'products', productIds: ['p\u202e1'] } };
    const sentences = couponReviewSentences(stored(row), [{ id: 'p\u202e1', title: 'T\u200bitle' }]) ?? [];
    expect(JSON.stringify(sentences)).not.toMatch(/[\u200b\u202e]/u);
    expect(sentences.find((sentence) => sentence.kind === 'scope-products')).toEqual({
      kind: 'scope-products', products: [{ id: 'p[U+202E]1', title: 'T[U+200B]itle' }],
    });
  });

  it.each([
    ['another operation', { ...stored(PERCENT), operation: 'coupon.update' }],
    ['an unknown field', stored(PERCENT, { partnerLabel: { before: null, after: 'x' } })],
    ['a currency on a percent', stored({ ...PERCENT, currency: 'PLN' })],
    ['an amount without a currency', stored({ ...PERCENT, kind: 'amount' })],
    ['a percent above 100', stored({ ...PERCENT, value: 101 })],
    ['an amount above the ceiling', stored({ ...PERCENT, kind: 'amount', currency: 'PLN', value: COUPON_PROPOSAL_LIMITS.amountMax + 1 })],
    ['a total limit above the ceiling', stored({ ...PERCENT, maxRedemptions: COUPON_PROPOSAL_LIMITS.maxRedemptions + 1 })],
    ['a per-buyer limit above the ceiling', stored({ ...PERCENT, maxRedemptionsPerMember: COUPON_PROPOSAL_LIMITS.maxRedemptionsPerMember + 1 })],
    ['a code in lower case', stored({ ...PERCENT, code: 'spring10' })],
    ['a code holding a zero-width character', stored({ ...PERCENT, code: 'A\u200bB1' })],
    ['more products than a submission takes', stored({ ...PERCENT, scope: { kind: 'products', productIds: SCOPE_OVER_LIMIT } })],
    ['a product id that is a proposal reference', stored({ ...PERCENT, scope: { kind: 'products', productIds: ['$proposal:p-1'] } })],
    ['product ids out of order', stored({ ...PERCENT, scope: { kind: 'products', productIds: ['p-2', 'p-1'] } })],
    ['a repeated product id', stored({ ...PERCENT, scope: { kind: 'products', productIds: ['p-1', 'p-1'] } })],
    ['a start not before the end', stored({ ...PERCENT, startsAt: '2030-02-01T00:00:00.000Z', endsAt: '2030-02-01T00:00:00.000Z' })],
    ['an end with seconds', stored({ ...PERCENT, endsAt: '2030-02-01T00:00:30.000Z' })],
    ['an end without its milliseconds', stored({ ...PERCENT, endsAt: '2030-02-01T00:00:00Z' })],
    ['a start that is no calendar day', stored({ ...PERCENT, startsAt: '2030-02-30T00:00:00.000Z' })],
    ['a one-time coupon with a forever duration', stored({ ...PERCENT, recurringDuration: 'forever' })],
    ['a per-buyer limit above the total limit', stored({ ...PERCENT, maxRedemptions: 1, maxRedemptionsPerMember: 2 })],
    ['kept products on an all-products scope', stored(PERCENT, { scopeProducts: { before: ['p-1'], after: ['p-1'] } })],
    ['kept products that differ from the scope', stored({ ...PERCENT, scope: { kind: 'products', productIds: ['p-1'] } }, { scopeProducts: { before: ['p-2'], after: ['p-2'] } })],
    ['kept earlier products in reverse order', stored({ ...PERCENT, scope: { kind: 'products', productIds: ['p-1', 'p-2'] } }, { scopeProducts: { before: ['p-2', 'p-1'], after: ['p-1', 'p-2'] } })],
    ['kept new products in reverse order', stored({ ...PERCENT, scope: { kind: 'products', productIds: ['p-1', 'p-2'] } }, { scopeProducts: { before: ['p-1', 'p-2'], after: ['p-2', 'p-1'] } })],
    ['a stored value that changed', stored(PERCENT, { codeFree: { before: false, after: true } })],
  ])('treats %s as unreadable', (_label, item) => {
    expect(couponReviewSentences(item, [])).toBeNull();
    expect(couponReviewCode(item)).toBeNull();
  });

  it('treats a product scope as unreadable without the product names', () => {
    const row: Row = { ...PERCENT, scope: { kind: 'products', productIds: ['p-1'] } };
    expect(couponReviewSentences(stored(row))).toBeNull();
    expect(kinds(row, [])).toContain('scope-products');
  });
});

describe('the stored effect of a proposed coupon archive', () => {
  const archived = (overrides: Record<string, unknown> = {}) => ({
    operation: 'coupon.archive',
    effect: {
      status: { before: 'active', after: 'archived' },
      code: { before: 'Spring\u200b10', after: 'Spring\u200b10' },
      appliesTo: { before: 'recurring', after: 'recurring' },
      recurringDuration: { before: 'forever', after: 'forever' },
      ...overrides,
    },
  });

  it('reads the canonical shape, showing hidden characters of the stored code', () => {
    expect(couponArchiveReview(archived())).toEqual({ code: 'Spring[U+200B]10', appliesTo: 'recurring', recurringDuration: 'forever' });
  });

  it.each([
    ['another operation', { ...archived(), operation: 'coupon.create' }],
    ['a kept fact that changed', archived({ code: { before: 'SPRING10', after: 'SPRING11' } })],
    ['a redemption count beside the facts', archived({ redemptions: { before: 3, after: 3 } })],
    ['a status other than active to archived', archived({ status: { before: 'archived', after: 'archived' } })],
  ])('treats %s as unreadable', (_label, item) => {
    expect(couponArchiveReview(item)).toBeNull();
    expect(couponReviewSentences(item, [])).toBeNull();
  });

  const archiveKinds = (appliesTo: string, recurringDuration: string): string[] | undefined =>
    couponReviewSentences(archived({ appliesTo: { before: appliesTo, after: appliesTo }, recurringDuration: { before: recurringDuration, after: recurringDuration } }))
      ?.map((sentence) => sentence.kind);

  it('names the stored code first and says what an archive leaves, with no warning', () => {
    const sentences = couponReviewSentences(archived());
    expect(sentences?.[0]).toEqual({ kind: 'archive-code', code: 'Spring[U+200B]10' });
    expect(sentences?.some(isCouponWarning)).toBe(false);
  });

  it.each([
    ['a forever subscription coupon', 'recurring', 'forever', ['archive-code', 'archive-page-opened', 'archive-free-first-invoice', 'archive-subscription-started', 'archive-renewals', 'archive-final']],
    ['a forever coupon for both purchase kinds', 'both', 'forever', ['archive-code', 'archive-page-opened', 'archive-free-first-invoice', 'archive-subscription-started', 'archive-renewals', 'archive-final']],
    ['a first-invoice subscription coupon', 'recurring', 'first_invoice', ['archive-code', 'archive-page-opened', 'archive-free-first-invoice', 'archive-final']],
    ['a first-invoice coupon for both purchase kinds', 'both', 'first_invoice', ['archive-code', 'archive-page-opened', 'archive-free-first-invoice', 'archive-final']],
    ['a one-time coupon', 'one_time', 'first_invoice', ['archive-code', 'archive-page-opened', 'archive-final']],
    ['a one-time coupon stored with a forever rule', 'one_time', 'forever', ['archive-code', 'archive-page-opened', 'archive-final']],
  ])('states a refused free first invoice for every coupon that is not one-time, and the provider discount and renewals only when it is also forever: %s', (_label, appliesTo, recurringDuration, expected) => {
    expect(archiveKinds(appliesTo, recurringDuration)).toEqual(expected);
  });
});
