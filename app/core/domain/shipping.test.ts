import { describe, expect, expectTypeOf, it } from 'vitest';

import { allocateOrderLineGross, allocatePaidOrderLineGross, orderLineSchema } from './commerce.js';
import { newProductSchema, productSchema } from './product.js';
import type { ProductCompliance } from './product-compliance.js';
import { storableText } from './storable-text.js';
import {
  applyPickupPointLookup,
  checkoutShippingInputSchema,
  checkoutShippingSnapshotFieldsSchema, checkoutShippingSnapshotSchema,
  effectiveShippingCents,
  normalizeInternationalPhone,
  normalizeLockerPhone,
  normalizeManualOrderPhone,
  deliveryMethodAllowed,
  hasActiveParcelLockerRate,
  inpostPointRejection,
  parcelLockerLookupView,
  pickupPointDetails,
  orderShippingFrom,
  orderShippingSchema,
  pickupPointCodeValid,
  publicShippingRates,
  requiresWorkspaceCheckout,
  resolveCheckoutShipping,
  SHIPPING_ALLOWED_COUNTRIES,
  shippingRateSchema,
  shippingRatesSchema,
  simulatedShippingDetails,
  shippingRateTermsFrom,
  shippingRateTermsMatch,
  type CheckoutShippingSelection,
  type InpostPoint,
  type ShippingRate,
} from './shipping.js';

const rate = (overrides: Partial<ShippingRate> = {}): ShippingRate => ({
  id: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true,
  ...overrides,
});

describe('shipping rates', () => {
  it('keeps international destinations independent of coupon access and exposes only effective countries', () => {
    const manual = rate({ carrier: 'other', pickupPoint: 'none', shipsTo: ['DE', 'GB'], unlockedByCouponIds: ['coupon-a'] });
    const saved = shippingRateSchema.parse(manual);
    expect(saved.shipsTo).toEqual(['DE', 'GB']);
    expect(publicShippingRates([saved])).toEqual([]);
    expect(publicShippingRates([saved], undefined, 'coupon-a')[0]).toMatchObject({ deliveryCountries: ['DE', 'GB'] });
    expect(resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], [saved], { rateId: saved.id }, 1000, undefined, 'coupon-a'))
      .toMatchObject({ ok: true, value: { allowedCountries: ['DE', 'GB'] } });
  });

  it.each([[[]], [['de']], [['DE', 'DE']], [['XX']], [['XK']], [['ZZ']], [['KP']]])('refuses invalid delivery country list %j', (shipsTo) => {
    expect(shippingRateSchema.safeParse({ ...rate({ carrier: 'other', pickupPoint: 'none' }), shipsTo }).success).toBe(false);
  });

  it('rejects country settings on integrated rates and keeps tampered integrated snapshots Poland only', () => {
    const integrated = rate({ shipsTo: ['DE'] });
    expect(shippingRateSchema.safeParse(integrated).success).toBe(false);
    expect(resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], [integrated], { rateId: integrated.id, phone: '500000000', pickupPoint: { provider: 'inpost', code: 'ABC01M' } }, 1000))
      .toMatchObject({ ok: true, value: { allowedCountries: ['PL'] } });
    expect(shippingRateSchema.safeParse({ ...integrated, carrier: 'other' }).success).toBe(false);
  });

  it('includes the destinations in the rate terms so a destination-only change makes them differ', () => {
    const manual = shippingRateSchema.parse(rate({ carrier: 'other', pickupPoint: 'none', shipsTo: ['DE', 'GB'] }));
    const terms = shippingRateTermsFrom(manual);
    expect(terms.shipsTo).toEqual(['DE', 'GB']);
    expect(terms.shipsTo).not.toBe(manual.shipsTo);
    expect(shippingRateTermsMatch(manual, terms)).toBe(true);
    expect(shippingRateTermsMatch({ ...manual, shipsTo: ['DE'] }, terms)).toBe(false);
    expect(shippingRateTermsMatch({ ...manual, shipsTo: 'all' }, terms)).toBe(false);
    expect(shippingRateTermsMatch({ ...manual, shipsTo: undefined }, terms)).toBe(false);
    expect(shippingRateTermsFrom({ ...manual, shipsTo: undefined })).not.toHaveProperty('shipsTo');
    expect(shippingRateTermsFrom({ ...manual, shipsTo: 'all' }).shipsTo).toBe('all');
  });

  it('keeps bounded, distinct unlocking coupon ids in stored rates but never in public rates', () => {
    const gated = shippingRateSchema.parse(rate({ unlockedByCouponIds: ['coupon-a', 'coupon-b'] }));
    expect(gated.unlockedByCouponIds).toEqual(['coupon-a', 'coupon-b']);
    expect(publicShippingRates([gated])).toEqual([]);
    expect(publicShippingRates([gated], undefined, 'coupon-other')).toEqual([]);
    const [visible] = publicShippingRates([gated], undefined, 'coupon-b');
    expect(visible?.id).toBe(gated.id);
    expect(visible).not.toHaveProperty('unlockedByCouponIds');
    expect(visible).not.toHaveProperty('code');
    for (const ids of [[], [''], ['coupon\u0000a'], ['coupon\ud800a'], ['coupon-a', 'coupon-a'], Array.from({ length: 21 }, (_, index) => `coupon-${index}`)]) {
      expect(shippingRateSchema.safeParse({ ...gated, unlockedByCouponIds: ids }).success).toBe(false);
    }
  });

  it('makes a gated rate indistinguishable from an unknown rate without the validated unlocking coupon', () => {
    const gated = rate({ carrier: 'other', pickupPoint: 'none', unlockedByCouponIds: ['coupon-a'] });
    const products = [{ deliveryMethod: 'shipping' as const }];
    const unknown = resolveCheckoutShipping(products, [gated], { rateId: 'missing' }, 1000);
    expect(resolveCheckoutShipping(products, [gated], { rateId: gated.id }, 1000)).toEqual(unknown);
    expect(resolveCheckoutShipping(products, [gated], { rateId: gated.id }, 1000, undefined, 'coupon-other')).toEqual(unknown);
    expect(resolveCheckoutShipping(products, [gated], { rateId: gated.id }, 1000, undefined, 'coupon-a')).toMatchObject({ ok: true, value: { rateId: gated.id } });
  });

  it('defaults the VAT rate to 23 percent and keeps the optional delivery estimate', () => {
    expect(shippingRateSchema.parse({ id: 'courier-1', label: ' Courier ', amountCents: 0, carrier: 'other', pickupPoint: 'none', active: false, deliveryEstimateDays: { min: 2, max: 4 } }))
      .toEqual({ id: 'courier-1', label: 'Courier', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: false, deliveryEstimateDays: { min: 2, max: 4 } });
  });

  it.each([
    ['an uppercase id', { id: 'Locker' }],
    ['an id longer than 40 characters', { id: 'a'.repeat(41) }],
    ['an empty label', { label: ' ' }],
    ['a label longer than 100 characters', { label: 'a'.repeat(101) }],
    ['a negative amount', { amountCents: -1 }],
    ['a fractional amount', { amountCents: 1.5 }],
    ['a zero free-delivery threshold', { freeFromCents: 0 }],
    ['a negative free-delivery threshold', { freeFromCents: -1 }],
    ['a fractional free-delivery threshold', { freeFromCents: 1.5 }],
    ['an unsupported VAT rate', { vatRatePercent: 7 }],
    ['an unknown carrier', { carrier: 'post' }],
    ['an unknown pickup point kind', { pickupPoint: 'kiosk' }],
    ['a delivery estimate ending before it starts', { deliveryEstimateDays: { min: 3, max: 1 } }],
    ['a zero-day delivery estimate', { deliveryEstimateDays: { min: 0, max: 1 } }],
  ])('rejects %s', (_case, overrides) => {
    expect(shippingRateSchema.safeParse({ ...rate(), ...overrides }).success).toBe(false);
  });

  it.each([[9899, 1499], [9900, 0], [9901, 0]])('prices delivery at a product total of %i cents', (total, expected) => {
    expect(effectiveShippingCents(rate({ freeFromCents: 9900 }), total)).toBe(expected);
  });

  it.each([[1, 0], [0, 1499]])('prices a qualifying rate with %i cents payable for products', (payable, expected) => {
    expect(effectiveShippingCents(rate({ freeFromCents: 9900 }), 9900, payable)).toBe(expected);
  });

  it('keeps the fixed price without a free-delivery threshold', () => {
    expect(effectiveShippingCents(rate(), 9900)).toBe(1499);
  });

  it('allows at most five rates with unique ids', () => {
    const five = ['a', 'b', 'c', 'd', 'e'].map((id) => rate({ id }));
    expect(shippingRatesSchema.safeParse(five).success).toBe(true);
    expect(shippingRatesSchema.safeParse([...five, rate({ id: 'f' })]).success).toBe(false);
    expect(shippingRatesSchema.safeParse([rate(), rate()]).success).toBe(false);
  });

  it('exposes only active rates without their VAT configuration', () => {
    expect(publicShippingRates([rate({ freeFromCents: 9900, deliveryEstimateDays: { min: 1, max: 2 } }), rate({ id: 'old', active: false })])).toEqual([
      { id: 'locker', label: 'Parcel locker', amountCents: 1499, freeFromCents: 9900, carrier: 'inpost', pickupPoint: 'inpost_locker', deliveryEstimateDays: { min: 1, max: 2 } },
    ]);
    expect(publicShippingRates(undefined)).toEqual([]);
  });

  it('omits the free-delivery threshold key for a fixed-price public rate', () => {
    expect(publicShippingRates([rate()])).toStrictEqual([
      { id: 'locker', label: 'Parcel locker', amountCents: 1499, carrier: 'inpost', pickupPoint: 'inpost_locker' },
    ]);
  });
});

describe('delivery method', () => {
  it('defaults products to collection in person', () => {
    expect(newProductSchema.parse({ title: 'Accessory', priceCents: 100 }).deliveryMethod).toBe('pickup');
    expect(productSchema.parse({
      id: 'p', tenantId: 't', type: 'physical', slug: 'p', title: 'P', description: '', coverUrl: null, priceCents: 1, currency: 'PLN',
      published: false, accessItems: [], legacyId: null, createdAt: '2026-11-05T12:00:00.000Z',
    }).deliveryMethod).toBe('pickup');
  });

  it.each([
    ['physical', 'shipping', true],
    ['physical', 'pickup', true],
    ['course', 'shipping', false],
    ['digital_download', 'shipping', false],
    ['membership', 'shipping', false],
    ['course', 'pickup', true],
  ] as const)('allows %s products with %s delivery: %s', (type, method, allowed) => {
    expect(deliveryMethodAllowed(type, method)).toBe(allowed);
  });

  it('routes shipped products and consent-bound products to the workspace checkout page', () => {
    expect(requiresWorkspaceCheckout({ deliveryMethod: 'shipping' })).toBe(true);
    expect(requiresWorkspaceCheckout({ deliveryMethod: 'pickup', checkoutConsentDefinitionIds: ['consent'] })).toBe(true);
    expect(requiresWorkspaceCheckout({ deliveryMethod: 'pickup', checkoutConsentDefinitionIds: [] })).toBe(false);
  });

  it('routes products with product safety information to the workspace checkout page', () => {
    const compliance = {
      manufacturerName: 'Maker', manufacturerAddress: 'Main Street 1, Warsaw', manufacturerEmail: 'maker@example.com',
      manufacturerOutsideEu: false, modelIdentifier: 'M-1', safetyWarnings: '',
    };
    expect(requiresWorkspaceCheckout({ deliveryMethod: 'pickup', compliance })).toBe(true);
    expect(requiresWorkspaceCheckout({ deliveryMethod: 'pickup', compliance: null })).toBe(false);
    expectTypeOf<Parameters<typeof requiresWorkspaceCheckout>[0]['compliance']>()
      .toEqualTypeOf<ProductCompliance | null | undefined>();
  });
});

describe('checkout shipping resolution', () => {
  const rates = [rate(), rate({ id: 'courier', label: 'Courier', pickupPoint: 'none', carrier: 'other', vatRatePercent: 8 })];

  it('normalizes a locker code before matching the pattern', () => {
    expect(pickupPointCodeValid(' waw01m ')).toBe(true);
    expect(pickupPointCodeValid('WAW-01M')).toBe(false);
    expect(pickupPointCodeValid('ABC')).toBe(false);
    expect(pickupPointCodeValid('A'.repeat(13))).toBe(false);
  });

  it('returns no shipping for collected products and freezes the selected rate otherwise', () => {
    expect(resolveCheckoutShipping([{ deliveryMethod: 'pickup' }], rates, undefined, 4900)).toEqual({ ok: true, value: null });
    expect(resolveCheckoutShipping([{ deliveryMethod: 'pickup' }, { deliveryMethod: 'shipping' }], rates, { rateId: 'courier' }, 4900)).toEqual({ ok: true, value: {
      rateId: 'courier', label: 'Courier', amountCents: 1499, vatRatePercent: 8, carrier: 'other', pickupPoint: null, allowedCountries: [...SHIPPING_ALLOWED_COUNTRIES],
    } });
  });

  it.each([[9899, 1499], [9900, 0]])('freezes the effective courier price for a product total of %i cents', (total, expected) => {
    const configured = rates.map((option) => ({ ...option, freeFromCents: 9900 }));
    expect(resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], configured, { rateId: 'courier' }, total))
      .toMatchObject({ ok: true, value: { rateId: 'courier', amountCents: expected } });
  });

  it.each(['500000000', '+48500000000', '0048500000000', '48500000000', '+48 500 000 000', '500-000-000'])('accepts and canonicalizes the locker phone %s', (phone) => {
    expect(normalizeLockerPhone(phone)).toBe('+48500000000');
    const input = checkoutShippingInputSchema.parse({ rateId: 'locker', phone, pickupPoint: { provider: 'inpost', code: 'ABC01M' } });
    const result = resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], rates, input, 4900);
    expect(result).toMatchObject({ ok: true, value: { phone: '+48500000000' } });
    if (!result.ok || result.value === null) throw new Error('Expected locker shipping');
    expect(checkoutShippingSnapshotSchema.parse(result.value).phone).toBe('+48500000000');
    expect(checkoutShippingSnapshotFieldsSchema.omit({ phone: true }).parse(result.value)).not.toHaveProperty('phone');
  });

  it.each([undefined, '', '+44 7700 900000', '50000000', '5000000000', '+44 7700900', 'abc500000000', '050000000', '+48 050000000', '0048 050000000'])('refuses the invalid locker phone %s', (phone) => {
    expect(resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], rates, { rateId: 'locker', phone, pickupPoint: { provider: 'inpost', code: 'ABC01M' } }, 4900))
      .toMatchObject({ ok: false, error: { code: 'locker_phone_invalid' } });
  });

  it.each([undefined, '+44 7700 900000'])('rejects locker phone %s even when delivery is free', (phone) => {
    expect(resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], [rate({ freeFromCents: 9900 })], {
      rateId: 'locker', phone, pickupPoint: { provider: 'inpost', code: 'ABC01M' },
    }, 9900)).toMatchObject({ ok: false, error: { code: 'locker_phone_invalid' } });
  });

  it('stores a canonical Polish phone on a threshold-waived locker selection', () => {
    const result = resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], [rate({ freeFromCents: 9900 })], {
      rateId: 'locker', phone: '500-000-000', pickupPoint: { provider: 'inpost', code: 'ABC01M' },
    }, 9900);
    if (!result.ok || result.value === null) throw new Error('Expected locker shipping');
    expect(checkoutShippingSnapshotSchema.parse(result.value)).toMatchObject({ phone: '+48500000000', amountCents: 0 });
  });

  it('ignores a foreign phone for courier delivery', () => {
    const result = resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], rates, { rateId: 'courier', phone: '+44 7700 900000' }, 4900);
    expect(result).toMatchObject({ ok: true, value: { rateId: 'courier' } });
    if (!result.ok) throw new Error('Expected courier shipping');
    expect(result.value).not.toHaveProperty('phone');
  });

  it('bounds phone input and requires canonical snapshot storage', () => {
    expect(checkoutShippingInputSchema.parse({ rateId: 'locker', phone: ' 500000000 ' }).phone).toBe('500000000');
    expect(checkoutShippingInputSchema.safeParse({ rateId: 'locker', phone: '5'.repeat(41) }).success).toBe(false);
    expect(checkoutShippingSnapshotFieldsSchema.shape.phone.safeParse('500000000').success).toBe(false);
    expect(checkoutShippingSnapshotFieldsSchema.shape.phone.safeParse(undefined).success).toBe(true);
  });

  it.each(['missing', 'inactive'])('rejects a %s shipping rate', (kind) => {
    const available = kind === 'missing' ? [] : [rate({ active: false })];
    expect(resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], available, {
      rateId: 'locker', phone: '+48500000000', pickupPoint: { provider: 'inpost', code: 'ABC01M' },
    }, 4900)).toEqual({ ok: false, error: { code: 'validation', message: 'The selected delivery option is not available' } });
  });

  it('requires a pickup point for a locker rate', () => {
    expect(resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], rates, { rateId: 'locker', phone: '+48500000000' }, 4900))
      .toEqual({ ok: false, error: { code: 'validation', message: 'Choose a parcel locker for the selected delivery option' } });
  });

  it('rejects a pickup point for a courier rate', () => {
    expect(resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], rates, {
      rateId: 'courier', pickupPoint: { provider: 'inpost', code: 'ABC01M' },
    }, 4900)).toEqual({ ok: false, error: { code: 'validation', message: 'The selected delivery option does not use a pickup point' } });
  });

  it('reports a missing delivery selection with its own error code', () => {
    expect(resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], rates, undefined, 4900)).toMatchObject({ ok: false, error: { code: 'shipping_required' } });
  });

  const nul = String.fromCharCode(0);
  const loneHigh = String.fromCharCode(0xd800);
  const loneLow = String.fromCharCode(0xdc00);

  it.each([
    ['ordinary non-ASCII text', 'Café Straße, Zürich 📦', true],
    ['a NUL character', `Kiosk${nul}`, false],
    ['a lone high surrogate', `Kiosk ${loneHigh}`, false],
    ['a lone low surrogate', `${loneLow} Kiosk`, false],
    ['a reversed surrogate pair', `${loneLow}${loneHigh}`, false],
  ])('judges whether %s is storable', (_case, value, storable) => {
    expect(storableText(value)).toBe(storable);
  });

  it('drops an unstorable map name or address the buyer sends and keeps the locker code', () => {
    const parsed = checkoutShippingInputSchema.parse({
      rateId: 'locker', phone: '500000000', pickupPoint: { provider: 'inpost', code: 'waw01m', name: `Kiosk${nul}`, address: `Main Street ${loneHigh}` },
    });
    expect(parsed.pickupPoint).toEqual({ provider: 'inpost', code: 'WAW01M' });
    expect(resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], rates, parsed, 4900)).toMatchObject({ ok: true, value: {
      pickupPoint: { provider: 'inpost', code: 'WAW01M', name: null, address: null },
    } });
    expect(checkoutShippingInputSchema.parse({ rateId: 'locker', pickupPoint: { provider: 'inpost', code: 'WAW01M', name: 'Café' } }).pickupPoint)
      .toMatchObject({ name: 'Café' });
  });
});

describe('order shipping from collected details', () => {
  const snapshot = { rateId: 'courier', label: 'Courier', amountCents: 1999, vatRatePercent: 23 as const, carrier: 'other' as const, pickupPoint: null, allowedCountries: ['PL'] };
  const collected = { name: 'Jane Buyer', phone: null, address: { line1: 'Garden Street 5', line2: '', postalCode: '00-950', city: 'Warsaw', country: 'pl', state: null } };

  it('prefers the validated snapshot phone and retains the collected courier phone otherwise', () => {
    const details = { ...collected, phone: '+44 7700 900000' };
    const inpostSnapshot = { ...snapshot, carrier: 'inpost' as const, phone: '+48500000000' };
    expect(orderShippingFrom(inpostSnapshot, collected)).toMatchObject({ ok: true, value: { phone: '+48500000000' } });
    expect(orderShippingFrom(inpostSnapshot, details)).toMatchObject({ ok: true, value: { phone: '+48500000000' } });
    expect(orderShippingFrom(snapshot, details)).toMatchObject({ ok: true, value: { phone: '+44 7700 900000' } });
  });

  it('combines the frozen rate with the collected address', () => {
    expect(orderShippingFrom(snapshot, collected)).toEqual({ ok: true, value: {
      rateId: 'courier', label: 'Courier', amountCents: 1999, vatRatePercent: 23, carrier: 'other', pickupPoint: null,
      address: { name: 'Jane Buyer', line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' }, phone: null,
    } });
  });

  it.each([
    ['missing details', null],
    ['a missing country', { ...collected, address: { ...collected.address, country: null } }],
    ['a country outside the allowed list', { ...collected, address: { ...collected.address, country: 'DE' } }],
  ])('rejects %s', (_case, details) => {
    expect(orderShippingFrom(snapshot, details)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('keeps the collected state of a foreign address in the stored city', () => {
    const foreign = { ...snapshot, carrier: 'other' as const, pickupPoint: null, allowedCountries: ['US', 'PL'] };
    const city = (details: Parameters<typeof orderShippingFrom>[1]) => {
      const result = orderShippingFrom(foreign, details);
      if (!result.ok) throw new Error('Expected collected shipping to be accepted');
      return result.value.address.city;
    };
    const us = { ...collected, address: { ...collected.address, city: 'Springfield', country: 'US', state: 'IL' } };
    expect(city(us)).toBe('Springfield, IL');
    expect(city({ ...us, address: { ...us.address, city: 'Indianapolis', state: 'IN' } })).toBe('Indianapolis, IN');
    expect(city({ ...us, address: { ...us.address, city: 'Albany', state: 'NY' } })).toBe('Albany, NY');
    expect(city({ ...us, address: { ...us.address, state: null } })).toBe('Springfield');
    expect(city({ ...us, address: { ...us.address, state: '  ' } })).toBe('Springfield');
    expect(city({ ...us, address: { ...us.address, city: 'Springfield, IL' } })).toBe('Springfield, IL');
    expect(city({ ...us, address: { ...us.address, city: '', state: 'IL' } })).toBe('IL');
    expect(city({ ...us, address: { ...us.address, city: 'c'.repeat(200) } })).toHaveLength(120);
    expect(city({ ...collected, address: { ...collected.address, state: 'Mazowieckie' } })).toBe('Warsaw');
  });

  it('refuses a foreign collected country for an integrated carrier even if the snapshot lists it', () => {
    const foreignDetails = { ...collected, address: { ...collected.address, country: 'GB', postalCode: 'SW1A 1AA' } };
    expect(orderShippingFrom({ ...snapshot, carrier: 'inpost', pickupPoint: null, allowedCountries: ['GB'] }, foreignDetails))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(orderShippingFrom({ ...snapshot, carrier: 'furgonetka', pickupPoint: null, allowedCountries: ['GB'] }, foreignDetails))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('truncates overlong collected values to the stored order limits', () => {
    const result = orderShippingFrom(snapshot, {
      name: 'n'.repeat(250), phone: '+48'.padEnd(60, '1'),
      address: { line1: 'a'.repeat(299) + '\u{1F4E6}', line2: 'b'.repeat(400), postalCode: '0'.repeat(50), city: 'c'.repeat(200), country: 'PL', state: null },
    });
    if (!result.ok) throw new Error('Expected collected shipping to be accepted');
    expect(orderShippingSchema.safeParse(result.value).success).toBe(true);
    expect(result.value.address).toEqual({
      name: 'n'.repeat(200), line1: 'a'.repeat(299), line2: 'b'.repeat(300), postalCode: '0'.repeat(30), city: 'c'.repeat(120), country: 'PL',
    });
    expect(result.value.phone).toBe('+48'.padEnd(40, '1'));
  });
});

describe('paid amount allocation with shipping', () => {
  const line = (grossCents: number, productType: 'course' | 'physical' | 'shipping' = 'course') => orderLineSchema.parse({
    productId: `${productType}-${grossCents}`, name: 'Line', productType, grossCents, netCents: grossCents, vatCents: 0, vatRate: 'exempt', vatExemptionBasis: null, issuedCount: null,
  });

  it('accepts a shipping order line type next to product types', () => {
    expect(line(1499, 'shipping').productType).toBe('shipping');
    expect(orderLineSchema.safeParse({ ...line(1), productType: 'gift' }).success).toBe(false);
  });

  it('matches the plain allocation when the order has no shipping', () => {
    const lines = [line(4900), line(5400, 'physical')];
    expect(allocatePaidOrderLineGross(lines, 10300)).toEqual(allocateOrderLineGross(lines, 10300));
  });

  it('keeps shipping at face value when the paid total is not discounted', () => {
    expect(allocatePaidOrderLineGross([line(4900), line(5400), line(1499, 'shipping')], 11799)).toEqual([4900, 5400, 1499]);
  });

  it('spreads a coupon over product lines only and still sums to the paid total', () => {
    const lines = [line(4900), line(5400), line(2100, 'physical'), line(1499, 'shipping')];
    const amounts = allocatePaidOrderLineGross(lines, 7699);
    expect(amounts.at(-1)).toBe(1499);
    expect(amounts.slice(0, 3)).toEqual(allocateOrderLineGross(lines.slice(0, 3), 6200));
    expect(amounts.reduce((sum, amount) => sum + amount, 0)).toBe(7699);
  });

  it('rounds odd discounts with the cumulative method so the lines add up', () => {
    const lines = [line(333), line(333), line(334), line(999, 'shipping')];
    const amounts = allocatePaidOrderLineGross(lines, 1666);
    expect(amounts).toEqual([222, 222, 223, 999]);
    expect(amounts.reduce((sum, amount) => sum + amount, 0)).toBe(1666);
  });
});

describe('InPost point verdict', () => {
  const point = (change: Partial<InpostPoint> = {}): InpostPoint => ({
    name: 'kra14a', status: 'Operating', types: ['parcel_locker'], functions: ['parcel_send', 'parcel_collect'],
    locationDescription: ' Next to the market ', address: { line1: ' Market Street 16 ', line2: null }, ...change,
  });

  it.each([
    ['an operating locker that holds parcels for collection', point(), null],
    ['an InPost partner pickup point the map also offers', point({ types: ['parcel_locker', 'parcel_locker_superpop', 'pop'] }), null],
    ['a removed point', point({ status: 'Removed', types: [] }), 'not_operating'],
    ['a disabled point', point({ status: 'Disabled' }), 'not_operating'],
    ['a non-operating point', point({ status: 'NonOperating' }), 'not_operating'],
    ['a point of another type', point({ types: ['pop'] }), 'not_usable'],
    ['a send-only point', point({ functions: ['parcel_send'] }), 'not_usable'],
  ])('judges %s', (_case, candidate, reason) => {
    expect(inpostPointRejection(candidate)).toBe(reason);
  });

  it('builds the stored name and address the way the map choice does', () => {
    expect(pickupPointDetails(point({ address: { line1: 'Market Street 16', line2: ' 31-630 Krakow ' } }))).toEqual({
      code: 'KRA14A', name: 'Next to the market', address: 'Market Street 16, 31-630 Krakow',
    });
    expect(pickupPointDetails(point({ locationDescription: '  ', address: null }))).toEqual({ code: 'KRA14A', name: null, address: null });
    expect(pickupPointDetails(point({ locationDescription: 'x'.repeat(250) })).name).toHaveLength(200);
  });

  it('describes a lookup for the page with the reason a point is refused', () => {
    expect(parcelLockerLookupView({ kind: 'found', point: point({ status: 'NonOperating' }) })).toEqual({
      status: 'found', code: 'KRA14A', name: 'Next to the market', address: 'Market Street 16', usable: false, reason: 'not_operating',
    });
    expect(parcelLockerLookupView({ kind: 'not_found' })).toEqual({ status: 'not_found' });
    expect(parcelLockerLookupView({ kind: 'unavailable' })).toEqual({ status: 'unavailable' });
  });

  const lockerSelection: CheckoutShippingSelection = {
    rateId: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost',
    pickupPoint: { provider: 'inpost', code: 'KRA14A', name: 'Typed', address: 'Typed street 1' }, allowedCountries: ['PL'],
  };

  it.each(['NonOperating', 'Disabled', 'Removed'])('refuses the sale for the known negative status %s', (status) => {
    expect(applyPickupPointLookup(lockerSelection, { kind: 'found', point: point({ status }) }))
      .toMatchObject({ ok: false, error: { code: 'validation', details: { pickupPointReason: 'not_operating' } } });
  });

  it.each(['Overloaded', 'Created', 'operating', ''])('reads the undocumented status %j as an unavailable answer and keeps only the unverified mark', (status) => {
    const lookup = { kind: 'found', point: point({ status }) } as const;
    expect(parcelLockerLookupView(lookup)).toEqual({ status: 'unavailable' });
    const applied = applyPickupPointLookup(lockerSelection, lookup);
    expect(applied).toEqual({ ok: true, value: { ...lockerSelection, pickupPoint: { ...lockerSelection.pickupPoint, verified: false } } });
  });

  it('accepts an operating locker with the carrier details and no unverified mark', () => {
    expect(applyPickupPointLookup(lockerSelection, { kind: 'found', point: point() })).toEqual({ ok: true, value: {
      ...lockerSelection, pickupPoint: { provider: 'inpost', code: 'KRA14A', name: 'Next to the market', address: 'Market Street 16' },
    } });
  });

  it('knows whether a workspace offers an active parcel locker rate', () => {
    expect(hasActiveParcelLockerRate([rate({ pickupPoint: 'inpost_locker', active: true })])).toBe(true);
    expect(hasActiveParcelLockerRate([rate({ pickupPoint: 'inpost_locker', active: false }), rate({ pickupPoint: 'none' })])).toBe(false);
    expect(hasActiveParcelLockerRate(null)).toBe(false);
  });
});

describe('international phone normalization', () => {
  it.each([
    ['+44 20 7946 0958', '+442079460958'],
    ['0044 20-7946-0958', '+442079460958'],
    ['+12025550143', '+12025550143'],
    ['+48 500 600 700', '+48500600700'],
  ])('canonicalizes %s', (raw, expected) => {
    expect(normalizeInternationalPhone(raw)).toBe(expected);
  });

  it.each(['500 600 700', '44 20 7946 0958', '+12345', '+1234567890123456', '0012345', '++442079460958', '+44 call me', '', '00'])('refuses %j', (raw) => {
    expect(normalizeInternationalPhone(raw)).toBeNull();
  });

  it('reads a Polish delivery phone as Polish first and every other country as international only', () => {
    expect(normalizeManualOrderPhone('500 600 700', 'PL')).toBe('+48500600700');
    expect(normalizeManualOrderPhone('+44 20 7946 0958', 'PL')).toBe('+442079460958');
    expect(normalizeManualOrderPhone('500 600 700', 'GB')).toBeNull();
    expect(normalizeManualOrderPhone('0044 20 7946 0958', 'GB')).toBe('+442079460958');
  });
});

describe('simulated shipping details', () => {
  it('keeps the Polish example address whenever Poland is allowed', () => {
    expect(simulatedShippingDetails(['DE', 'PL']).address).toMatchObject({ country: 'PL', city: 'Warsaw', postalCode: '00-001' });
    expect(simulatedShippingDetails(['PL']).phone).toBe('+48500000000');
  });

  it('uses neutral non-Polish values under the first allowed foreign country', () => {
    expect(simulatedShippingDetails(['DE', 'GB'])).toEqual({
      name: 'Simulated Buyer', phone: '+442079460000',
      address: { line1: 'Sample Road 1', line2: null, postalCode: '10000', city: 'Sample City', country: 'DE', state: null },
    });
  });

  it('carries no country when none is allowed', () => {
    expect(simulatedShippingDetails([]).address.country).toBeNull();
  });
});
