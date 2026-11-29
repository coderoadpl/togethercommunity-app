import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { checkoutSnapshotSchema, orderSchema } from './commerce.js';
import { correctedOrderShipping } from './delivery-correction.js';
import { emailOutboxPayloadSchema } from './email-outbox.js';
import { memberFulfilmentSchema, memberFulfilmentView, orderDeliveryDetails, shipOrderInputSchema } from './fulfilment.js';
import {
  applyPickupPointLookup,
  checkoutShippingInputSchema,
  checkoutShippingSnapshotSchema,
  orderShippingFrom,
  orderShippingSchema,
  publicShippingRateSchema,
  shippingCarrierSchema,
  shippingRateSchema,
  SIMULATED_SHIPPING_DETAILS,
  type CheckoutShippingSelection,
} from './shipping.js';
import { shopManifestSchema } from './shop-manifest.js';
import { shopSettingsPatchSchema } from './shop-settings.js';
import { tenantSettingsSchema, updateTenantSettingsInputSchema } from './tenant.js';

const previousRelease = (() => {
  const shippingVatRateSchema = z.union([z.literal(5), z.literal(8), z.literal(23)]);
  const shippingCarrierSchema = z.enum(['inpost', 'other']);
  const pickupPointKindSchema = z.enum(['none', 'inpost_locker']);
  const deliveryEstimateDaysSchema = z
    .object({ min: z.number().int().positive(), max: z.number().int().positive() })
    .refine((estimate) => estimate.min <= estimate.max, {
      message: 'The minimum delivery estimate must not exceed the maximum',
      path: ['max'],
    });
  const shippingRateIdSchema = z
    .string()
    .regex(/^[a-z0-9-]{1,40}$/, 'Rate id must be 1–40 lowercase letters, digits or hyphens');
  const shippingRateSchema = z.object({
    id: shippingRateIdSchema,
    label: z.string().trim().min(1).max(100),
    amountCents: z.number().int().nonnegative(),
    vatRatePercent: shippingVatRateSchema.default(23),
    carrier: shippingCarrierSchema,
    pickupPoint: pickupPointKindSchema,
    active: z.boolean(),
    deliveryEstimateDays: deliveryEstimateDaysSchema.optional(),
  });
  const orderShipmentSchema = z.object({
    carrier: shippingCarrierSchema,
    trackingNumber: z.string().min(4).max(64),
    shippedAt: z.string().datetime(),
    shippedBy: z.string().min(1),
  });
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
  return {
    checkoutShippingSnapshotSchema, orderShippingSchema, orderShipmentSchema, pickupPointKindSchema,
    purchaseDeliverySchema, shippingCarrierSchema, shippingRateSchema, storedPickupPointSchema,
  };
})();

const stagingRelease = (() => {
  const shippingVatRateSchema = z.union([z.literal(5), z.literal(8), z.literal(23)]);
  const shippingCarrierSchema = z.enum(['inpost', 'other']);
  const pickupPointKindSchema = z.enum(['none', 'inpost_locker']);
  const deliveryEstimateDaysSchema = z
    .object({ min: z.number().int().positive(), max: z.number().int().positive() })
    .refine((estimate) => estimate.min <= estimate.max, {
      message: 'The minimum delivery estimate must not exceed the maximum',
      path: ['max'],
    });
  const shippingRateIdSchema = z
    .string()
    .regex(/^[a-z0-9-]{1,40}$/, 'Rate id must be 1–40 lowercase letters, digits or hyphens');
  const shippingRateSchema = z.object({
    id: shippingRateIdSchema,
    label: z.string().trim().min(1).max(100),
    amountCents: z.number().int().nonnegative(),
    vatRatePercent: shippingVatRateSchema.default(23),
    carrier: shippingCarrierSchema,
    pickupPoint: pickupPointKindSchema,
    active: z.boolean(),
    deliveryEstimateDays: deliveryEstimateDaysSchema.optional(),
  });
  const orderShipmentSchema = z.object({
    carrier: shippingCarrierSchema,
    trackingNumber: z.string().min(4).max(64),
    shippedAt: z.string().datetime(),
    shippedBy: z.string().min(1),
  });
  const storedPickupPointSchema = z.object({
    provider: z.literal('inpost'),
    code: z.string().min(1),
    name: z.string().nullable(),
    address: z.string().nullable(),
    verified: z.literal(false).optional(),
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
    phone: z.string().refine((phone) => /^\+48[1-9]\d{8}$/.test(phone), 'Phone must be a canonical Polish number').optional(),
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
    corrections: z.array(z.object({
      field: z.enum(['phone', 'recipient_name', 'address', 'pickup_point']),
      from: z.string().nullable(),
      to: z.string(),
      at: z.string().datetime(),
      byUserId: z.string().min(1),
      byEmail: z.string().nullable(),
    })).max(50).optional(),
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
  return {
    checkoutShippingSnapshotSchema, orderShippingSchema, orderShipmentSchema, pickupPointKindSchema,
    purchaseDeliverySchema, shippingCarrierSchema, shippingRateSchema, storedPickupPointSchema,
  };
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
    expect(previousRelease.purchaseDeliverySchema.parse(delivery)).toEqual(delivery);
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

describe('DPD readers one release before DPD writers', () => {
  const inpostLocker = { id: 'locker', label: ' Parcel locker ', amountCents: 1499, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true } as const;
  const otherCourier = { ...inpostLocker, id: 'courier', label: 'Courier', carrier: 'other', pickupPoint: 'none' } as const;
  const dpdCourier = { ...otherCourier, id: 'dpd-courier', label: 'DPD Courier', carrier: 'dpd' } as const;
  const dpdPickup = { ...dpdCourier, id: 'dpd-pickup', label: 'DPD Pickup', pickupPoint: 'dpd_pickup' } as const;
  const dpdPoint = { provider: 'dpd', code: 'PL12345', name: null, address: null } as const;
  const dpdOrder = { ...written.order, carrier: 'dpd', pickupPoint: dpdPoint } as const;
  const dpdShipment = { carrier: 'dpd', trackingNumber: '0000123456789U', shippedAt: '2026-11-28T10:00:00.000Z', shippedBy: 'staff' } as const;

  it('limits every writer to the carriers, pickup point kinds and pickup point provider the staging release parses', () => {
    expect(shippingCarrierSchema.options).toEqual(stagingRelease.shippingCarrierSchema.options);
    expect(shipOrderInputSchema.shape.carrier.options).toEqual(stagingRelease.shippingCarrierSchema.options);
    expect(shippingRateSchema.shape.carrier.options).toEqual(stagingRelease.shippingCarrierSchema.options);
    expect(shippingRateSchema.shape.pickupPoint.options).toEqual(stagingRelease.pickupPointKindSchema.options);
    expect(checkoutShippingInputSchema.shape.pickupPoint.unwrap().shape.provider.value).toBe(stagingRelease.storedPickupPointSchema.shape.provider.value);
  });

  it('refuses dpd and dpd_pickup in every writer with the enum error it gave before', () => {
    const shipment = shipOrderInputSchema.safeParse({ orderId: 'order', carrier: 'dpd', trackingNumber: 'ABCD' });
    const previous = stagingRelease.orderShipmentSchema.safeParse({ ...dpdShipment, trackingNumber: 'ABCD' });
    if (shipment.success || previous.success) throw new Error('Expected both writers to refuse a DPD carrier');
    expect(shipment.error.issues[0]).toMatchObject({ code: 'invalid_enum_value', options: ['inpost', 'other'], path: ['carrier'] });
    expect(shipment.error.issues).toEqual(previous.error.issues);

    for (const rate of [dpdCourier, { ...otherCourier, pickupPoint: 'dpd_pickup' }]) {
      const previousRate = stagingRelease.shippingRateSchema.safeParse(rate);
      const updatedRate = shippingRateSchema.safeParse(rate);
      if (previousRate.success || updatedRate.success) throw new Error('Expected both writers to refuse a DPD rate');
      expect(updatedRate.error.issues).toEqual(previousRate.error.issues);
      expect(updateTenantSettingsInputSchema.safeParse({ shippingRates: [rate] }).success).toBe(false);
      expect(shopSettingsPatchSchema.safeParse({ shippingRates: [rate] }).success).toBe(false);
      const manifest = shopManifestSchema.safeParse({ version: 1, shops: [{ workspace: 'example-shop', products: [], settings: { shippingRates: [rate] } }] });
      expect(manifest).toMatchObject({ success: false, error: { issues: [expect.objectContaining({ code: 'invalid_enum_value' })] } });
    }
    expect(checkoutShippingInputSchema.safeParse({ rateId: 'pickup', pickupPoint: { provider: 'dpd', code: 'PL12345' } }).success).toBe(false);
  });

  it('lets the staging release parse the rates and shipments this release saves', () => {
    const rates = updateTenantSettingsInputSchema.parse({ shippingRates: [inpostLocker, otherCourier] }).shippingRates;
    expect(rates).toHaveLength(2);
    expect(rates?.map((rate) => stagingRelease.shippingRateSchema.parse(rate))).toEqual(rates);
    const { carrier, trackingNumber } = shipOrderInputSchema.parse({ orderId: 'o', carrier: 'other', trackingNumber: 'RR123456789PL' });
    const shipment = { carrier, trackingNumber, shippedAt: dpdShipment.shippedAt, shippedBy: dpdShipment.shippedBy };
    expect(stagingRelease.orderShipmentSchema.parse(shipment)).toEqual(shipment);
  });

  it('preserves the canonical checkout phone, unverified pickup point and staff correction on rollback', () => {
    const snapshot = checkoutShippingSnapshotSchema.parse({ ...written.snapshot, phone: '+48600000000' });
    expect(snapshot.pickupPoint?.verified).toBe(false);
    expect(snapshot.phone).toBe('+48600000000');
    expect(stagingRelease.checkoutShippingSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(stagingRelease.checkoutShippingSnapshotSchema.safeParse({ ...snapshot, phone: '600000000' }).success).toBe(false);
    const order = orderShippingFrom(snapshot, SIMULATED_SHIPPING_DETAILS);
    if (!order.ok) throw new Error('Expected an order shipping value');
    const correction = correctedOrderShipping(order.value, {
      input: { orderId: 'order', expected: { recipientName: order.value.address.name }, recipientName: 'Updated Buyer' },
      pickupPoint: null, at: dpdShipment.shippedAt, byUserId: dpdShipment.shippedBy, byEmail: null,
    });
    if (!correction.ok) throw new Error('Expected a corrected order shipping value');
    expect(correction.value).toMatchObject({
      phone: snapshot.phone, pickupPoint: { verified: false }, corrections: [{ field: 'recipient_name', to: 'Updated Buyer' }],
    });
    expect(stagingRelease.orderShippingSchema.parse(correction.value)).toEqual(correction.value);
    const delivery = orderDeliveryDetails(correction.value);
    expect(delivery.pickupPoint).toEqual({ code: 'WAW01M', name: null, address: null });
    expect(stagingRelease.purchaseDeliverySchema.parse(delivery)).toEqual(delivery);
  });

  it('parses the DPD records the next release will write', () => {
    expect(orderShippingSchema.parse(dpdOrder)).toEqual(dpdOrder);
    expect(checkoutShippingSnapshotSchema.safeParse({ ...written.snapshot, carrier: 'dpd', pickupPoint: dpdPoint }).success).toBe(true);
    expect(orderSchema.parse({
      id: 'order', tenantId: 'workspace', memberId: 'buyer', productId: 'book', priceId: null, kind: 'one_time', status: 'paid',
      amountCents: 1200, currency: 'PLN', provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0,
      shipping: dpdOrder, fulfilmentStatus: 'shipped', shipment: dpdShipment, createdAt: '2026-11-28T09:00:00.000Z',
    }).shipment?.carrier).toBe('dpd');
    const rates = tenantSettingsSchema.parse({ name: 'Workspace', billingPortalUrl: null, bunnyStreamLibraryId: null, shippingRates: [dpdCourier, dpdPickup] }).shippingRates;
    expect(rates?.map((rate) => [rate.carrier, rate.pickupPoint])).toEqual([['dpd', 'none'], ['dpd', 'dpd_pickup']]);
    expect(publicShippingRateSchema.parse(dpdPickup)).toMatchObject({ carrier: 'dpd', pickupPoint: 'dpd_pickup' });
    const trackingUrl = 'https://tracktrace.dpd.com.pl/parcelDetails?p1=0000123456789U';
    const fulfilment = memberFulfilmentView({ fulfilmentStatus: 'shipped', shipment: dpdShipment });
    expect(memberFulfilmentSchema.parse(fulfilment)).toMatchObject({ carrier: 'dpd', trackingUrl });
    const delivery = orderDeliveryDetails(dpdOrder);
    const payload = {
      kind: 'order-shipped', language: 'en', tenantName: 'Acme',
      shipment: { orderNumber: 'o', items: ['Item'], delivery, carrier: 'dpd', trackingNumber: dpdShipment.trackingNumber, trackingUrl },
    };
    expect(emailOutboxPayloadSchema.safeParse(payload).success).toBe(true);
    expect(delivery.pickupPoint).toEqual(dpdPoint);
    expect(stagingRelease.purchaseDeliverySchema.parse(delivery)).toEqual({
      ...delivery, pickupPoint: { code: dpdPoint.code, name: dpdPoint.name, address: dpdPoint.address },
    });
  });

  it('shows why writers wait a release: the staging release refuses DPD records', () => {
    expect(stagingRelease.orderShippingSchema.safeParse(dpdOrder).success).toBe(false);
    expect(stagingRelease.checkoutShippingSnapshotSchema.safeParse({ ...written.snapshot, carrier: 'dpd', pickupPoint: dpdPoint }).success).toBe(false);
    expect(stagingRelease.storedPickupPointSchema.safeParse(dpdPoint).success).toBe(false);
    expect(stagingRelease.shippingRateSchema.safeParse({ ...otherCourier, pickupPoint: 'dpd_pickup' }).success).toBe(false);
    expect(stagingRelease.shippingRateSchema.safeParse(dpdCourier).success).toBe(false);
    expect(stagingRelease.orderShipmentSchema.safeParse(dpdShipment).success).toBe(false);
  });
});
