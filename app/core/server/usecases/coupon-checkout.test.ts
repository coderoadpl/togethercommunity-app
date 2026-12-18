import { describe, expect, it, vi } from 'vitest';

import { couponCheckoutBreakdownSchema, tenantSettingsSchema, type Coupon } from '#core/domain/index.js';

import {
  COUPON_UNAVAILABLE_MESSAGE,
  unlockedCheckoutShippingRates,
  validateCouponForCheckout,
  type CouponCheckoutDeps,
  type CouponCheckoutInput,
} from './coupon-checkout.js';

const baseCoupon: Coupon = {
  id: 'coupon-1',
  tenantId: 'tenant-1',
  code: 'SAVE50',
  kind: 'percent',
  value: 50,
  scope: { kind: 'all' },
  appliesTo: 'both',
  recurringDuration: 'first_invoice',
  startsAt: null,
  endsAt: null,
  maxRedemptions: null,
  maxRedemptionsPerMember: null,
  status: 'active',
  partnerLabel: null,
  stripeCouponId: null,
  stripePromotionCodeId: null,
  createdAt: '2026-07-01T00:00:00.000Z',
};

const deps = (
  coupon: Coupon = baseCoupon,
  counts = { total: 0, member: 0 },
  lowestSince: CouponCheckoutDeps['priceHistory']['lowestSince'] =
    async (_tenantId, input) => Math.min(input.currentAmountCents, 800),
): CouponCheckoutDeps => ({
  coupons: {
    findByCode: async () => coupon,
    findById: async () => coupon,
    cacheStripeIds: async () => coupon,
  },
  redemptions: {
    counts: async () => counts,
    createOrderAndClaim: async () => true,
  },
  priceHistory: {
    lowestSince,
  },
  clock: { nowIso: () => '2026-07-27T12:00:00.000Z' },
});

const validInput: CouponCheckoutInput = {
  code: 'SAVE50',
  email: 'buyer@example.test',
  productId: 'product-1',
  priceId: 'price-1',
  priceKind: 'one_time',
  amountCents: 1000,
  currency: 'PLN',
};

describe('unlocked checkout shipping rates', () => {
  it('keeps active, carrier and connected-account filters and exposes no ordinary rates or coupon lists', async () => {
    const rate = { id: 'invited', label: 'Invited collection', amountCents: 0, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: ['coupon-1'] };
    const settings = tenantSettingsSchema.parse({ name: 'Workspace', billingPortalUrl: null, bunnyStreamLibraryId: null, shippingRates: [
      rate, { ...rate, id: 'inactive', active: false }, { ...rate, id: 'ordinary', unlockedByCouponIds: undefined },
      { ...rate, id: 'legacy', carrier: 'dpd', pickupPoint: 'dpd_pickup' },
      { ...rate, id: 'broker', carrier: 'furgonetka', furgonetka: { carrierCode: 'dpd', carrierLabel: 'DPD', services: { production: { serviceId: 10, companyId: 20 }, sandbox: { serviceId: 11, companyId: 21 } } } },
    ] });
    const tenants = { findSettings: vi.fn(async () => settings) };
    const unconnected = await unlockedCheckoutShippingRates('tenant-1', 'coupon-1', { tenants });
    expect(unconnected.map((item) => item.id)).toEqual(['invited']);
    const connected = await unlockedCheckoutShippingRates('tenant-1', 'coupon-1', { tenants, furgonetkaCheckout: { company: async () => 20 } });
    expect(connected.map((item) => item.id)).toEqual(['invited', 'broker']);
    const company = vi.fn(async () => 21);
    expect((await unlockedCheckoutShippingRates('tenant-1', 'coupon-1', { tenants, furgonetkaCheckout: { company } }, 'sandbox')).map((item) => item.id)).toEqual(['invited', 'broker']);
    expect(company).toHaveBeenCalledWith('tenant-1', 'sandbox');
    expect((await unlockedCheckoutShippingRates('tenant-1', 'coupon-1', { tenants, furgonetkaCheckout: { company } })).map((item) => item.id)).toEqual(['invited']);
    expect(connected[0]).not.toHaveProperty('unlockedByCouponIds');
    expect(tenants.findSettings).toHaveBeenCalledWith('tenant-1');
    expect(await unlockedCheckoutShippingRates('tenant-1', 'different-coupon', { tenants })).toEqual([]);
  });
});

describe('per-unit checkout evaluation', () => {
  const fixed: Coupon = { ...baseCoupon, kind: 'amount', value: 1000, currency: 'PLN', appliesTo: 'one_time', scope: { kind: 'products', productIds: ['product-2'], mode: 'per_unit' } };
  const mixed: CouponCheckoutInput = {
    ...validInput, amountCents: 7100, productIds: ['product-1', 'product-2', 'product-3'],
    products: [
      { productId: 'product-1', amountCents: 5000, quantity: 1 },
      { productId: 'product-2', amountCents: 700, quantity: 3 },
      { productId: 'product-3', amountCents: 0, quantity: 2 },
    ],
  };

  it('accepts a mixed cart starting with an ineligible product and caps each eligible unit', async () => {
    expect(await validateCouponForCheckout('tenant-1', mixed, deps(fixed)))
      .toMatchObject({ ok: true, value: { breakdown: { originalCents: 7100, discountCents: 2100, finalCents: 5000 }, lineDiscounts: [{ productId: 'product-2', discountCents: 2100 }] } });
  });

  it('covers every product when unrestricted and preserves legacy all-or-nothing scope', async () => {
    expect(await validateCouponForCheckout('tenant-1', mixed, deps({ ...fixed, scope: { kind: 'all', mode: 'per_unit' } })))
      .toMatchObject({ ok: true, value: { breakdown: { discountCents: 3100, finalCents: 4000 } } });
    expect(await validateCouponForCheckout('tenant-1', mixed, deps({ ...fixed, scope: { kind: 'products', productIds: ['product-2'] } }))).toMatchObject({ ok: false });
    expect(await validateCouponForCheckout('tenant-1', mixed, deps({ ...fixed, scope: { kind: 'products', productIds: ['missing'], mode: 'per_unit' } }))).toMatchObject({ ok: false });
  });

  it.each([
    { status: 'archived' as const }, { startsAt: '2026-08-01T00:00:00.000Z' },
    { endsAt: '2026-07-20T00:00:00.000Z' }, { currency: 'EUR' as const },
    { maxRedemptions: 1 }, { maxRedemptionsPerMember: 1 },
  ])('retains the existing coupon checks for %j', async (override) => {
    expect(await validateCouponForCheckout('tenant-1', mixed, deps({ ...fixed, ...override }, { total: 1, member: 1 })))
      .toEqual({ ok: false, error: { code: 'validation', message: COUPON_UNAVAILABLE_MESSAGE } });
  });

  it.each([
    { kind: 'percent' as const, value: 20, currency: null },
    { appliesTo: 'both' as const },
    { appliesTo: 'recurring' as const },
  ])('refuses incompatible per-unit coupon fields with a typed result: %j', async (override) => {
    expect(await validateCouponForCheckout('tenant-1', mixed, deps({ ...fixed, ...override })))
      .toEqual({ ok: false, error: { code: 'validation', message: COUPON_UNAVAILABLE_MESSAGE } });
  });

  it('requires an email for the buyer limit and answers a recurring checkout like an unknown code', async () => {
    const withoutEmail = { ...mixed };
    delete withoutEmail.email;
    expect(await validateCouponForCheckout('tenant-1', withoutEmail, deps({ ...fixed, maxRedemptionsPerMember: 1 })))
      .toMatchObject({ ok: false, error: { message: 'An email is required to validate this coupon' } });
    const recurring = await validateCouponForCheckout('tenant-1', { ...mixed, priceKind: 'recurring' }, deps(fixed));
    expect(recurring).toEqual({ ok: false, error: { code: 'validation', message: COUPON_UNAVAILABLE_MESSAGE } });
    const unknownCode = { ...deps(fixed), coupons: { ...deps(fixed).coupons, findByCode: async () => null } };
    expect(await validateCouponForCheckout('tenant-1', { ...mixed, priceKind: 'recurring' }, unknownCode)).toEqual(recurring);
  });
});

describe('validateCouponForCheckout', () => {
  it('refuses a one-percent coupon when the product total rounds its discount down to zero', async () => {
    expect(await validateCouponForCheckout('tenant-1', { ...validInput, amountCents: 49 }, deps({ ...baseCoupon, value: 1 })))
      .toMatchObject({ ok: false, error: { message: COUPON_UNAVAILABLE_MESSAGE } });
    expect(await validateCouponForCheckout('tenant-1', { ...validInput, amountCents: 50 }, deps({ ...baseCoupon, value: 1 })))
      .toMatchObject({ ok: true, value: { breakdown: { discountCents: 1, finalCents: 49 } } });
  });

  it('returns an integer-cents breakdown and Omnibus price', async () => {
    await expect(
      validateCouponForCheckout(
        'tenant-1',
        {
          code: ' save50 ',
          email: 'BUYER@example.test',
          productId: 'product-1',
          priceId: 'price-1',
          priceKind: 'one_time',
          amountCents: 1001,
          currency: 'PLN',
        },
        deps(),
      ),
    ).resolves.toEqual({
      ok: true,
      value: {
        coupon: baseCoupon,
        breakdown: {
          couponId: 'coupon-1',
          code: 'SAVE50',
          originalCents: 1001,
          discountCents: 501,
          finalCents: 500,
          lowestPriceLast30DaysCents: 800,
          currency: 'PLN',
        },
      },
    });
  });

  it('refuses a fixed-currency coupon in another checkout currency', async () => {
    await expect(validateCouponForCheckout('tenant-1', validInput, deps({ ...baseCoupon, kind: 'amount', value: 500, currency: 'EUR' })))
      .resolves.toEqual({ ok: false, error: { code: 'validation', message: COUPON_UNAVAILABLE_MESSAGE } });
  });

  it('keeps a percentage coupon portable across checkout currencies', async () => {
    const history = vi.fn(async () => 1000);
    const result = await validateCouponForCheckout('tenant-1', {
      ...validInput,
      currency: 'EUR',
    }, deps(baseCoupon, { total: 0, member: 0 }, history));
    expect(result).toMatchObject({ ok: true, value: { breakdown: {
      originalCents: 1000, discountCents: 500, finalCents: 500, lowestPriceLast30DaysCents: 1000, currency: 'EUR',
    } } });
    expect(history).toHaveBeenCalled();
  });

  it('requires an email when a per-member limit applies', async () => {
    const result = await validateCouponForCheckout(
      'tenant-1',
      {
        code: 'SAVE50',
        productId: 'product-1',
        priceId: null,
        priceKind: 'one_time',
        amountCents: 1000,
        currency: 'PLN',
      },
      deps({ ...baseCoupon, maxRedemptionsPerMember: 1 }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('rejects an archived per-member coupon without an email as unavailable', async () => {
    const result = await validateCouponForCheckout(
      'tenant-1',
      {
        code: 'SAVE50',
        productId: 'product-1',
        priceId: 'price-1',
        priceKind: 'one_time',
        amountCents: 1000,
        currency: 'PLN',
      },
      deps({ ...baseCoupon, maxRedemptionsPerMember: 1, status: 'archived' }),
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'validation', message: COUPON_UNAVAILABLE_MESSAGE },
    });
  });

  it.each([
    [{ ...baseCoupon, status: 'archived' }, { total: 0, member: 0 }, validInput],
    [{ ...baseCoupon, startsAt: '2026-08-01T00:00:00.000Z' }, { total: 0, member: 0 }, validInput],
    [{ ...baseCoupon, endsAt: '2026-07-20T00:00:00.000Z' }, { total: 0, member: 0 }, validInput],
    [
      { ...baseCoupon, scope: { kind: 'products', productIds: ['other-product'] } },
      { total: 0, member: 0 },
      validInput,
    ],
    [{ ...baseCoupon, appliesTo: 'recurring' }, { total: 0, member: 0 }, validInput],
    [
      { ...baseCoupon, kind: 'amount', value: 500, currency: 'EUR' },
      { total: 0, member: 0 },
      validInput,
    ],
    [{ ...baseCoupon, maxRedemptions: 2 }, { total: 2, member: 0 }, validInput],
    [{ ...baseCoupon, maxRedemptionsPerMember: 1 }, { total: 0, member: 1 }, validInput],
  ] satisfies Array<[
    Coupon,
    { total: number; member: number },
    CouponCheckoutInput,
  ]>)('rejects coupon #%# without naming the reason', async (coupon, counts, input) => {
    let priceHistoryCalls = 0;
    const result = await validateCouponForCheckout(
      'tenant-1',
      input,
      deps(coupon, counts, async () => {
        priceHistoryCalls += 1;
        return 800;
      }),
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'validation', message: COUPON_UNAVAILABLE_MESSAGE },
    });
    expect(priceHistoryCalls).toBe(0);
  });

  it('rejects an unknown code with the same payload as an exhausted one', async () => {
    const unknown = await validateCouponForCheckout('tenant-1', validInput, {
      ...deps(),
      coupons: { ...deps().coupons, findByCode: async () => null },
    });
    const exhausted = await validateCouponForCheckout(
      'tenant-1',
      validInput,
      deps({ ...baseCoupon, maxRedemptions: 1 }, { total: 1, member: 0 }),
    );
    expect(unknown).toEqual({
      ok: false,
      error: { code: 'validation', message: COUPON_UNAVAILABLE_MESSAGE },
    });
    expect(exhausted).toEqual(unknown);
  });

  it('rejects a coupon that rounds to zero discount before reading price history', async () => {
    let priceHistoryCalls = 0;
    const result = await validateCouponForCheckout(
      'tenant-1',
      { ...validInput, amountCents: 1 },
      deps({ ...baseCoupon, value: 1 }, { total: 0, member: 0 }, async () => {
        priceHistoryCalls += 1;
        return 1;
      }),
    );
    expect(result).toEqual({
      ok: false,
      error: {
        code: 'validation',
        message: COUPON_UNAVAILABLE_MESSAGE,
      },
    });
    expect(priceHistoryCalls).toBe(0);
  });

  it('rejects rendering a discounted payload without an Omnibus value', () => {
    const incomplete: unknown = {
      couponId: 'coupon-1',
      code: 'SAVE50',
      originalCents: 1000,
      discountCents: 500,
      finalCents: 500,
      currency: 'PLN',
    };
    expect(() => couponCheckoutBreakdownSchema.parse(incomplete)).toThrow();
  });
});

it('discounts the bundle total and combines the lowest price across its lines', async () => {
  const history = vi.fn(async () => 800);
  const result = await validateCouponForCheckout('tenant-1', {
    ...validInput, amountCents: 3000, productIds: ['product-1', 'product-2'],
    products: [{ productId: 'product-1', priceId: 'current-1', amountCents: 1000 }, { productId: 'product-2', priceId: 'current-2', amountCents: 2000 }],
  }, deps(baseCoupon, { total: 0, member: 0 }, history));
  expect(history).toHaveBeenCalledWith('tenant-1', expect.objectContaining({ productId: 'product-1', priceId: 'current-1', currentAmountCents: 1000 }));
  expect(history).toHaveBeenCalledWith('tenant-1', expect.objectContaining({ productId: 'product-2', priceId: 'current-2', currentAmountCents: 2000 }));
  expect(result).toMatchObject({ ok: true, value: { breakdown: { originalCents: 3000, discountCents: 1500, finalCents: 1500, lowestPriceLast30DaysCents: 1600 } } });
});

it('rejects a scoped coupon unless it covers every bundle product', async () => {
  const result = await validateCouponForCheckout('tenant-1', {
    ...validInput, productIds: ['product-1', 'product-2'], amountCents: 3000,
  }, deps({ ...baseCoupon, scope: { kind: 'products', productIds: ['product-1'] } }));
  expect(result).toEqual({ ok: false, error: { code: 'validation', message: COUPON_UNAVAILABLE_MESSAGE } });
});
