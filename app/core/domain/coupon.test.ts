import { describe, expect, it } from 'vitest';

import {
  calculateDiscount,
  couponCreateInputSchema,
  couponSchema,
  normalizeCouponCode,
  validateCoupon,
  type Coupon,
} from './coupon.js';

const coupon = (overrides: Partial<Coupon> = {}): Coupon => ({
  id: 'coupon-1',
  tenantId: 'tenant-1',
  code: 'PARTNER20',
  kind: 'percent',
  value: 20,
  scope: { kind: 'all' },
  appliesTo: 'both',
  recurringDuration: 'first_invoice',
  startsAt: null,
  endsAt: null,
  maxRedemptions: null,
  maxRedemptionsPerMember: null,
  status: 'active',
  partnerLabel: 'Partner',
  stripeCouponId: null,
  stripePromotionCodeId: null,
  createdAt: '1998-07-01T00:00:00.000Z',
  ...overrides,
});

describe('coupon discount math', () => {
  it.each([
    [0, 50, 0],
    [100, 0, 0],
    [1, 50, 1],
    [3, 50, 2],
    [100, 100, 100],
  ])('rounds %i cents at %i percent half-up to %i', (amountCents, percent, expected) => {
    expect(calculateDiscount(amountCents, { kind: 'percent', value: percent })).toBe(expected);
  });

  it('caps fixed discounts at the original amount', () => {
    expect(calculateDiscount(1, { kind: 'amount', value: 200 })).toBe(1);
  });
});

describe('fixed-amount coupon modes', () => {
  const lines = [{ amountCents: 5000, quantity: 3, eligible: true }];

  it('applies the value once for legacy and explicit whole-order coupons, or to every unit', () => {
    expect(calculateDiscount(lines, { kind: 'amount', value: 1000 })).toBe(1000);
    expect(calculateDiscount(lines, { kind: 'amount', value: 1000, scope: { kind: 'all', mode: 'whole_order' } })).toBe(1000);
    expect(calculateDiscount(lines, { kind: 'amount', value: 1000, scope: { kind: 'all', mode: 'per_unit' } })).toBe(3000);
    expect(calculateDiscount(lines, { kind: 'percent', value: 20 })).toBe(3000);
  });

  it.each([1, 3])('caps a unit below the discount amount with quantity %i', (quantity) => {
    expect(calculateDiscount([{ amountCents: 700, quantity, eligible: true }], {
      kind: 'amount', value: 1000, scope: { kind: 'all', mode: 'per_unit' },
    })).toBe(700 * quantity);
  });

  it('keeps the aggregate discount exact at twenty lines and two hundred units', () => {
    const cart = Array.from({ length: 20 }, (_, index) => ({ amountCents: 1001 + index, quantity: 10, eligible: true }));
    expect(calculateDiscount(cart, { kind: 'amount', value: 1000, scope: { kind: 'all', mode: 'per_unit' } })).toBe(200000);
  });

  it('caps each eligible unit before multiplying and never discounts an ineligible or free unit', () => {
    expect(calculateDiscount([
      { amountCents: 300, quantity: 2, eligible: true },
      { amountCents: 0, quantity: 4, eligible: true },
      { amountCents: 5000, quantity: 3, eligible: false },
      { amountCents: 1200, eligible: true },
    ], { kind: 'amount', value: 1000, scope: { kind: 'all', mode: 'per_unit' } })).toBe(1600);
  });

  it.each(['whole_order', 'per_unit'])('round-trips %s in creation and stored schemas and rejects it on percent coupons', (mode) => {
    const fixed = { ...coupon(), kind: 'amount', value: 1000, currency: 'PLN', appliesTo: 'one_time', scope: { kind: 'all', mode } };
    expect(couponSchema.parse(fixed).scope).toEqual({ kind: 'all', mode });
    expect(couponCreateInputSchema.parse(fixed).scope).toEqual({ kind: 'all', mode });
    for (const schema of [couponSchema, couponCreateInputSchema]) {
      expect(schema.safeParse({ ...fixed, kind: 'percent', value: 20, currency: null }).success).toBe(false);
      expect(schema.safeParse({ ...fixed, scope: { kind: 'all', mode: 'unknown' } }).success).toBe(false);
    }
  });

  it('preserves the missing mode key and refuses subscriptions for per-unit coupons', () => {
    expect(couponSchema.parse(coupon()).scope).toEqual({ kind: 'all' });
    for (const appliesTo of ['recurring', 'both']) {
      const fixed = { ...coupon(), kind: 'amount', value: 1000, currency: 'PLN', appliesTo, scope: { kind: 'all', mode: 'per_unit' } };
      expect(couponSchema.safeParse(fixed).success).toBe(false);
      expect(couponCreateInputSchema.safeParse(fixed).success).toBe(false);
    }
  });
});

describe('coupon validation', () => {
  it('requires fixed discounts to declare their currency', () => {
    const input = {
      code: 'SAVE5',
      kind: 'amount',
      value: 500,
      scope: { kind: 'all' },
      appliesTo: 'both',
    };
    expect(couponCreateInputSchema.safeParse(input).success).toBe(false);
    expect(couponCreateInputSchema.safeParse({ ...input, currency: 'PLN' }).success).toBe(true);
  });

  it('rejects zero-value discounts and unsupported currencies', () => {
    const input = {
      code: 'SAVE',
      kind: 'percent',
      value: 0,
      scope: { kind: 'all' },
      appliesTo: 'both',
    };
    expect(couponCreateInputSchema.safeParse(input).success).toBe(false);
    expect(
      couponCreateInputSchema.safeParse({
        ...input,
        kind: 'amount',
        value: 500,
        currency: 'GBP',
      }).success,
    ).toBe(false);
  });

  it('requires the end date to be later than the start date', () => {
    const input = {
      code: 'SUMMER',
      kind: 'percent',
      value: 10,
      scope: { kind: 'all' },
      appliesTo: 'both',
      startsAt: '1998-08-20T00:00:00.000Z',
      endsAt: '1998-08-19T00:00:00.000Z',
    };
    expect(couponCreateInputSchema.safeParse(input).success).toBe(false);
    expect(
      couponCreateInputSchema.safeParse({
        ...input,
        endsAt: '1998-08-21T00:00:00.000Z',
      }).success,
    ).toBe(true);
  });

  it('normalizes codes case-insensitively', () => {
    expect(normalizeCouponCode('  partner20 ')).toBe('PARTNER20');
  });

  it.each([
    ['archived', coupon({ status: 'archived' }), 'inactive'],
    ['not started', coupon({ startsAt: '1998-08-01T00:00:00.000Z' }), 'not_started'],
    ['expired', coupon({ endsAt: '1998-07-20T00:00:00.000Z' }), 'expired'],
    ['wrong product', coupon({ scope: { kind: 'products', productIds: ['other'] } }), 'scope'],
    ['wrong purchase kind', coupon({ appliesTo: 'recurring' }), 'purchase_kind'],
    ['wrong currency', coupon({ kind: 'amount', value: 500, currency: 'EUR' }), 'currency'],
    ['global limit', coupon({ maxRedemptions: 2 }), 'limit'],
    ['member limit', coupon({ maxRedemptionsPerMember: 1 }), 'member_limit'],
  ] as const)('rejects %s', (_label, candidate, reason) => {
    expect(
      validateCoupon(candidate, {
        now: '1998-07-27T00:00:00.000Z',
        productId: 'product-1',
        priceKind: 'one_time',
        currency: 'PLN',
        totalRedemptions: 2,
        memberRedemptions: 1,
      }),
    ).toEqual({ valid: false, reason });
  });

  it('honors expiry after a session started while still re-checking limits', () => {
    const expiring = coupon({ endsAt: '1998-07-26T00:00:00.000Z', maxRedemptions: 2 });
    expect(
      validateCoupon(expiring, {
        now: '1998-07-27T00:00:00.000Z',
        sessionStartedAt: '1998-07-25T00:00:00.000Z',
        productId: 'product-1',
        priceKind: 'one_time',
        currency: 'PLN',
        totalRedemptions: 1,
        memberRedemptions: 0,
      }),
    ).toEqual({ valid: true });
    expect(
      validateCoupon(expiring, {
        now: '1998-07-27T00:00:00.000Z',
        sessionStartedAt: '1998-07-25T00:00:00.000Z',
        productId: 'product-1',
        priceKind: 'one_time',
        currency: 'PLN',
        totalRedemptions: 2,
        memberRedemptions: 0,
      }),
    ).toEqual({ valid: false, reason: 'limit' });
  });
});
