import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { checkoutSnapshotSchema, orderSchema } from './commerce.js';
import { deliveryCorrectionInputSchema } from './delivery-correction.js';
import { renderEmailOutboxPayload } from './email-outbox.js';
import { memberFulfilmentSchema, memberFulfilmentView, orderDeliveryDetails, shipOrderInputSchema } from './fulfilment.js';
import {
  applyPickupPointLookup,
  checkoutShippingInputSchema,
  checkoutShippingSnapshotSchema,
  hasActiveParcelLockerRate,
  newCheckoutShippingSnapshotSchema,
  publicShippingRateSchema,
  publicShippingRates,
  resolveCheckoutShipping,
  orderShippingFrom,
  orderShippingSchema,
  SIMULATED_SHIPPING_DETAILS,
  shippingRateSchema,
  type CheckoutShippingSelection,
} from './shipping.js';
import { transactionalEmailMessagesPl } from './transactional-email.pl.js';
import { shopManifestSchema } from './shop-manifest.js';
import { tenantSettingsSchema, updateTenantSettingsInputSchema } from './tenant.js';

const previousRelease = (() => {
  const shippingVatRateSchema = z.union([z.literal(5), z.literal(8), z.literal(23)]);
  const shippingCarrierSchema = z.enum(['inpost', 'other']);
  const storedPickupPointSchema = z.object({
    provider: z.literal('inpost'),
    code: z.string().min(1),
    name: z.string().nullable(),
    address: z.string().nullable(),
  });
  const shippingSelectionFields = {
    rateId: z.string().min(1),
    label: z.string().min(1),
    amountCents: z.number().int().nonnegative(),
    vatRatePercent: shippingVatRateSchema,
    carrier: shippingCarrierSchema,
    pickupPoint: storedPickupPointSchema.nullable(),
  };
  const checkoutShippingSnapshotSchema = z.object({
    ...shippingSelectionFields,
    allowedCountries: z.array(z.string().length(2)).min(1),
  });
  const SHIPPING_FIELD_MAX_LENGTH = { name: 200, line1: 300, line2: 300, postalCode: 30, city: 120, phone: 40 } as const;
  const shippingAddressSchema = z.object({
    name: z.string().max(SHIPPING_FIELD_MAX_LENGTH.name),
    line1: z.string().max(SHIPPING_FIELD_MAX_LENGTH.line1),
    line2: z.string().max(SHIPPING_FIELD_MAX_LENGTH.line2).nullable(),
    postalCode: z.string().max(SHIPPING_FIELD_MAX_LENGTH.postalCode),
    city: z.string().max(SHIPPING_FIELD_MAX_LENGTH.city),
    country: z.string().length(2),
  });
  const orderShippingSchema = z.object({
    ...shippingSelectionFields,
    address: shippingAddressSchema,
    phone: z.string().max(SHIPPING_FIELD_MAX_LENGTH.phone).nullable(),
  });
  const purchaseDeliverySchema = z.object({
    method: z.string().min(1),
    pickupPoint: z.object({ code: z.string().min(1), name: z.string().nullable(), address: z.string().nullable() }).nullable(),
    address: z.object({
      name: z.string(),
      line1: z.string(),
      line2: z.string().nullable(),
      postalCode: z.string(),
      city: z.string(),
      country: z.string(),
    }).nullable(),
  });
  const shippingRateSchema = z.object({
    id: z.string().regex(/^[a-z0-9-]{1,40}$/u),
    label: z.string().trim().min(1).max(100),
    amountCents: z.number().int().nonnegative(),
    vatRatePercent: shippingVatRateSchema.default(23),
    carrier: shippingCarrierSchema,
    pickupPoint: z.enum(['none', 'inpost_locker']),
    active: z.boolean(),
    deliveryEstimateDays: z.object({ min: z.number().int().positive(), max: z.number().int().positive() })
      .refine(({ min, max }) => min <= max).optional(),
  });
  return { checkoutShippingSnapshotSchema, orderShippingSchema, purchaseDeliverySchema, shippingRateSchema };
})();

const selection: CheckoutShippingSelection = {
  rateId: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost',
  pickupPoint: { provider: 'inpost', code: 'WAW01M', name: null, address: null }, allowedCountries: ['PL'],
};

const written = (() => {
  const unverified = applyPickupPointLookup(selection, { kind: 'unavailable' });
  if (!unverified.ok) throw new Error('Expected the unverified selection to be accepted');
  const snapshot = checkoutShippingSnapshotSchema.parse(JSON.parse(JSON.stringify(unverified.value)));
  const order = orderShippingFrom(snapshot, SIMULATED_SHIPPING_DETAILS);
  if (!order.ok) throw new Error('Expected an order shipping value');
  return { snapshot, order: orderShippingSchema.parse(JSON.parse(JSON.stringify(order.value))) };
})();

describe('stored shipping-rate rollback compatibility', () => {
  it('drops international rate destinations on old reads and settings writes but honors saved snapshot countries', () => {
    const stored = shippingRateSchema.parse({ id: 'foreign', label: 'Foreign delivery', amountCents: 1500, carrier: 'other', pickupPoint: 'none', active: true, shipsTo: ['GB'] });
    const precedingRate = shippingRateSchema.innerType().omit({ shipsTo: true });
    const read = precedingRate.parse(stored);
    expect(read).not.toHaveProperty('shipsTo');
    const write = updateTenantSettingsInputSchema.parse({ shippingRates: [read] });
    expect(write.shippingRates?.[0]).not.toHaveProperty('shipsTo');
    expect(resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], [read], { rateId: read.id }, 1000)).toMatchObject({ ok: true, value: { allowedCountries: ['PL'] } });
    const snapshot = previousRelease.checkoutShippingSnapshotSchema.parse({ ...selection, carrier: 'other', pickupPoint: null, allowedCountries: ['GB'] });
    expect(snapshot.allowedCountries).toEqual(['GB']);
    expect(orderShippingFrom(snapshot, { ...SIMULATED_SHIPPING_DETAILS, phone: '+44 7700 900000', address: { ...SIMULATED_SHIPPING_DETAILS.address, country: 'GB', postalCode: 'SW1A 1AA' } }))
      .toMatchObject({ ok: true, value: { phone: '+44 7700 900000', address: { country: 'GB', postalCode: 'SW1A 1AA' } } });
  });

  it('documents that the preceding release drops coupon gates on read and erases them on a full settings write', () => {
    const stored = shippingRateSchema.parse({
      id: 'invited', label: 'Invited collection', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true,
      unlockedByCouponIds: ['coupon-a'],
    });
    const precedingRate = shippingRateSchema.innerType().omit({ unlockedByCouponIds: true });
    const read = precedingRate.parse(stored);
    expect(read).not.toHaveProperty('unlockedByCouponIds');
    expect(publicShippingRates([read]).map((rate) => rate.id)).toEqual(['invited']);
    const settingsWrite = updateTenantSettingsInputSchema.parse({ shippingRates: [read] });
    expect(settingsWrite.shippingRates?.[0]).not.toHaveProperty('unlockedByCouponIds');
  });

  it('lets the previous release read a rate and strip the free-delivery threshold', () => {
    const fields = {
      id: 'courier', label: 'Courier', amountCents: 1499, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none',
      active: true, deliveryEstimateDays: { min: 1, max: 2 },
    };
    const stored = JSON.parse(JSON.stringify(shippingRateSchema.parse({ ...fields, freeFromCents: 9900 })));
    expect(stored).toHaveProperty('freeFromCents', 9900);
    expect(previousRelease.shippingRateSchema.parse(stored)).toStrictEqual(fields);
  });
});

describe('stored pickup point rollback compatibility', () => {
  it('preserves the Stripe phone when the previous release completes a new snapshot', () => {
    const snapshot = previousRelease.checkoutShippingSnapshotSchema.parse({ ...selection, phone: '+48600000000' });
    expect(snapshot).not.toHaveProperty('phone');
    const completed = orderShippingFrom(snapshot, SIMULATED_SHIPPING_DETAILS);
    expect(completed).toMatchObject({ ok: true, value: { phone: SIMULATED_SHIPPING_DETAILS.phone } });
    if (!completed.ok) throw new Error('Expected shipping');
    expect(previousRelease.orderShippingSchema.parse(completed.value).phone).toBe('+48500000000');
  });
  it('lets the previous release read a corrected order and strip its staff audit', () => {
    const corrected = { ...written.order, phone: '+48500000000', corrections: [
      { field: 'phone', from: null, to: '+48500000000', at: '2026-11-25T10:00:00.000Z', byUserId: 'staff', byEmail: 'staff@example.org' },
    ] };
    expect(previousRelease.orderShippingSchema.parse(corrected)).toEqual(previousRelease.orderShippingSchema.parse({ ...written.order, phone: '+48500000000' }));
    expect(orderSchema.extend({ shipping: previousRelease.orderShippingSchema }).safeParse({
      id: 'order', tenantId: 'workspace', memberId: 'buyer', productId: 'book', priceId: null, kind: 'one_time', status: 'paid',
      amountCents: 1200, currency: 'PLN', provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0, shipping: corrected, createdAt: '2026-11-25T09:00:00.000Z',
    }).success).toBe(true);
  });
  it('writes the unverified mark as one optional key that this release reads back', () => {
    expect(written.snapshot.pickupPoint).toEqual({ provider: 'inpost', code: 'WAW01M', name: null, address: null, verified: false });
    expect(written.order.pickupPoint).toEqual({ provider: 'inpost', code: 'WAW01M', name: null, address: null, verified: false });
  });

  it('lets the previous release parse a snapshot and an order written with the unverified mark', () => {
    expect(previousRelease.checkoutShippingSnapshotSchema.safeParse(written.snapshot).success).toBe(true);
    expect(previousRelease.orderShippingSchema.safeParse(written.order).success).toBe(true);
    expect(previousRelease.orderShippingSchema.parse(written.order).pickupPoint).toEqual({ provider: 'inpost', code: 'WAW01M', name: null, address: null });
  });

  it('lets the previous release parse a verified point, which carries no extra key', () => {
    const verified = applyPickupPointLookup(selection, { kind: 'found', point: {
      name: 'WAW01M', status: 'Operating', types: ['parcel_locker'], functions: ['parcel_collect'],
      locationDescription: 'Next to the main entrance', address: { line1: 'Main Street 1', line2: null },
    } });
    if (!verified.ok) throw new Error('Expected the verified selection to be accepted');
    expect(verified.value.pickupPoint).toEqual({ provider: 'inpost', code: 'WAW01M', name: 'Next to the main entrance', address: 'Main Street 1' });
    expect(previousRelease.checkoutShippingSnapshotSchema.safeParse(verified.value).success).toBe(true);
  });

  it('keeps the delivery details in e-mail payloads in the shape the previous release parses', () => {
    const delivery = orderDeliveryDetails(written.order);
    expect(delivery.pickupPoint).toEqual({ code: 'WAW01M', name: null, address: null });
    expect(previousRelease.purchaseDeliverySchema.safeParse(delivery).success).toBe(true);
  });

  it('keeps the order and snapshot records non-strict so the added key never fails a parse', () => {
    const order = orderSchema.parse({
      id: 'order-1', tenantId: 'tenant-a', memberId: 'member-1', productId: 'accessory', priceId: null, kind: 'one_time', status: 'paid',
      amountCents: 6399, currency: 'PLN', provider: 'stripe', providerObjectIds: {}, couponId: null, discountCents: 0,
      shipping: written.order, createdAt: '2026-11-22T10:00:00.000Z',
    });
    expect(order.shipping?.pickupPoint?.verified).toBe(false);
    const snapshot = checkoutSnapshotSchema.parse({
      id: 'snapshot-1', tenantId: 'tenant-a', salesLinkId: null, currency: 'PLN', createdAt: '2026-11-22T10:00:00.000Z',
      lines: [{ productId: 'accessory', name: 'Accessory', productType: 'physical', grossCents: 4900, netCents: 3984, vatCents: 916, vatRate: 23, vatExemptionBasis: null, vatExemptionBasisKind: null, issuedCount: null }],
      shipping: written.snapshot,
    });
    expect(snapshot.shipping?.pickupPoint?.verified).toBe(false);
  });
});

describe('DPD read compatibility', () => {
  const point = { provider: 'dpd', code: 'PL00123', name: 'Example <shop>', address: 'Example Street 3' } as const;
  const orderShipping = { ...written.order, carrier: 'dpd', label: 'DPD Pickup', pickupPoint: point } as const;
  const snapshot = { ...written.snapshot, carrier: 'dpd', pickupPoint: point } as const;
  const shipment = { carrier: 'dpd', trackingNumber: '000123&X', shippedAt: '2026-11-05T10:00:00.000Z', shippedBy: 'staff' } as const;
  const trackingUrl = 'https://tracktrace.dpd.com.pl/parcelDetails?p1=000123%26X';

  it('reads stored order, checkout and member shipment data without dropping the DPD point ID', () => {
    expect(orderShippingSchema.parse(orderShipping)).toEqual(orderShipping);
    expect(checkoutShippingSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(previousRelease.orderShippingSchema.safeParse(orderShipping).success).toBe(false);
    expect(previousRelease.checkoutShippingSnapshotSchema.safeParse(snapshot).success).toBe(false);
    expect(memberFulfilmentSchema.parse(memberFulfilmentView({ fulfilmentStatus: 'shipped', shipment })))
      .toMatchObject({ carrier: 'dpd', trackingNumber: shipment.trackingNumber, trackingUrl });
    expect(orderDeliveryDetails(orderShipping)).toEqual({ method: 'DPD Pickup', pickupPoint: point, address: null });
  });

  it('does not make DPD rates selectable or writable through checkout, settings or a manifest', () => {
    const locker = { id: 'locker', label: 'Parcel locker', amountCents: 500, vatRatePercent: 23, active: true, carrier: 'inpost', pickupPoint: 'inpost_locker' } as const;
    const dpdCourier = { ...locker, id: 'dpd-courier', carrier: 'dpd', pickupPoint: 'none' } as const;
    const dpdPickup = { ...dpdCourier, id: 'dpd-pickup', pickupPoint: 'dpd_pickup' } as const;
    const pickupOnly = { ...locker, id: 'pickup-only', pickupPoint: 'dpd_pickup' } as const;
    const carrierOnly = { ...locker, id: 'carrier-only', carrier: 'dpd' } as const;
    const dpdRates = [dpdCourier, dpdPickup, pickupOnly, carrierOnly];
    const rates = tenantSettingsSchema.parse({ name: 'Workspace', billingPortalUrl: null, bunnyStreamLibraryId: null, shippingRates: [locker, ...dpdRates] }).shippingRates;
    expect(rates).toEqual([locker, ...dpdRates]);
    expect(publicShippingRates(rates).map((rate) => rate.id)).toEqual(['locker']);
    expect(hasActiveParcelLockerRate(dpdRates)).toBe(false);
    expect(hasActiveParcelLockerRate(rates)).toBe(true);
    const products = [{ deliveryMethod: 'shipping' as const }];
    for (const rate of dpdRates) {
      expect(updateTenantSettingsInputSchema.safeParse({ shippingRates: [rate] }).success).toBe(false);
      expect(publicShippingRateSchema.safeParse(rate).success).toBe(false);
      expect(shopManifestSchema.safeParse({ version: 1, shops: [{ workspace: 'example-shop', products: [], settings: { shippingRates: [rate] } }] }).success).toBe(false);
      expect(resolveCheckoutShipping(products, rates, { rateId: rate.id }, 1000)).toMatchObject({ ok: false, error: { code: 'validation', message: 'The selected delivery option is not available' } });
    }
    expect(resolveCheckoutShipping(products, rates, { rateId: 'locker', pickupPoint: { provider: 'inpost', code: 'WAW01M' }, phone: '500000000' }, 1000))
      .toMatchObject({ ok: true, value: { carrier: 'inpost', phone: '+48500000000', pickupPoint: { code: 'WAW01M' } } });
  });

  it('rejects new DPD snapshots, checkout points, delivery corrections and shipment input', () => {
    expect(newCheckoutShippingSnapshotSchema.safeParse(snapshot).success).toBe(false);
    expect(newCheckoutShippingSnapshotSchema.safeParse({ ...snapshot, carrier: 'inpost' }).success).toBe(false);
    expect(newCheckoutShippingSnapshotSchema.safeParse({ ...snapshot, pickupPoint: null }).success).toBe(false);
    expect(newCheckoutShippingSnapshotSchema.safeParse(selection).success).toBe(true);
    expect(orderShippingFrom(checkoutShippingSnapshotSchema.parse(snapshot), SIMULATED_SHIPPING_DETAILS)).toMatchObject({ ok: false });
    expect(checkoutShippingInputSchema.safeParse({ rateId: 'pickup', pickupPoint: point }).success).toBe(false);
    expect(deliveryCorrectionInputSchema.safeParse({ orderId: 'order', pickupPoint: point, expected: { pickupPoint: 'PL00100' } }).success).toBe(false);
    expect(shipOrderInputSchema.safeParse({ orderId: 'order', carrier: shipment.carrier, trackingNumber: shipment.trackingNumber }).success).toBe(false);
  });

  it.each([['en', 'DPD Pickup point'], ['pl', transactionalEmailMessagesPl.purchase.dpdPickupPoint]])('renders a stored DPD shipment email in %s with escaped point details', (language, label) => {
    const mail = renderEmailOutboxPayload({ kind: 'order-shipped', language, tenantName: 'Workspace', shipment: {
      orderNumber: 'order', items: ['Printed stand'], delivery: orderDeliveryDetails(orderShipping), carrier: 'dpd', trackingNumber: shipment.trackingNumber, trackingUrl,
    } });
    expect(mail).toMatchObject({ success: true, data: {
      text: expect.stringContaining(`${label}: PL00123`),
      html: expect.stringContaining('Example &lt;shop&gt;'),
    } });
    if (!mail.success) throw new Error('Stored DPD email could not be rendered');
    expect(mail.data.html).toContain(trackingUrl);
  });
});
