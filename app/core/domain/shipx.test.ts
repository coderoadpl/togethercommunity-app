import { describe, expect, it } from 'vitest';

import {
  buildShipxShipmentRequest,
  configureShipxInputSchema,
  largestParcelTemplate,
  normalizeShipxPhone,
  sanitizeShipxError,
  shipxAttemptUnconfirmed,
  SHIPX_LEGACY_SECRET_KEYS,
  SHIPX_SLOT_SECRET_KEYS,
  shipxCreateInputSchema,
  shipxEnvironmentForMode,
  shipxLabelUsable,
  shipxOfferToBuy,
  shipxPurchaseFailure,
  shipxReference,
  shipxRejected,
  shipxSenderSchema,
  shipxServiceFor,
  shipxShipmentBought,
  splitPersonName,
  splitStreetAddress,
  type OrderShipping,
  type ShipxRemoteShipment,
} from './index.js';

const sender = shipxSenderSchema.parse({
  name: 'Anna Sender', email: 'shop@example.org', phone: '+48 500 600 700',
  street: 'Factory Street', buildingNumber: '7', city: 'Warsaw', postCode: '00-001',
});

const shipping = (change: Partial<OrderShipping> = {}): OrderShipping => ({
  rateId: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost',
  pickupPoint: { provider: 'inpost', code: 'WAW01M', name: null, address: null },
  address: { name: 'Jane Maria Buyer', line1: 'ul. Dluga 12/4', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' },
  phone: '+48 500 000 000',
  ...change,
});

const remote = (change: Partial<ShipxRemoteShipment>): ShipxRemoteShipment => ({
  id: '1', status: 'created', trackingNumber: null, offers: [], selectedOffer: null, transactions: [], ...change,
});

describe('ShipX domain', () => {
  it('picks the largest parcel template and defaults to medium', () => {
    expect(largestParcelTemplate(['small', 'large', 'medium'])).toBe('large');
    expect(largestParcelTemplate(['small'])).toBe('small');
    expect(largestParcelTemplate([])).toBe('medium');
  });

  it('accepts an optional parcel template from the known templates when creating a shipment', () => {
    expect(shipxCreateInputSchema.parse({ orderId: 'order-1' })).toEqual({ orderId: 'order-1', markShipped: false });
    expect(shipxCreateInputSchema.parse({ orderId: 'order-1', parcelTemplate: 'large' })).toEqual({ orderId: 'order-1', parcelTemplate: 'large', markShipped: false });
    expect(shipxCreateInputSchema.safeParse({ orderId: 'order-1', parcelTemplate: 'huge' }).success).toBe(false);
    expect(shipxCreateInputSchema.safeParse({ orderId: 'order-1', parcelTemplate: null }).success).toBe(false);
    expect(shipxCreateInputSchema.parse({ orderId: 'order-1', markShipped: true }).markShipped).toBe(true);
    expect(shipxCreateInputSchema.safeParse({ orderId: 'order-1', markShipped: 'true' }).success).toBe(false);
  });

  it('accepts a sending method or its omission, but not null', () => {
    expect(shipxCreateInputSchema.parse({ orderId: 'order-1', sendingMethod: 'dispatch_order' })).toEqual({
      orderId: 'order-1', markShipped: false, sendingMethod: 'dispatch_order',
    });
    expect(shipxCreateInputSchema.safeParse({ orderId: 'order-1', sendingMethod: null }).success).toBe(false);
  });

  it('derives the service from the carrier and pickup point', () => {
    expect(shipxServiceFor(shipping())).toBe('inpost_locker_standard');
    expect(shipxServiceFor(shipping({ pickupPoint: null }))).toBe('inpost_courier_standard');
    expect(shipxServiceFor(shipping({ carrier: 'other' }))).toBeNull();
  });

  it('normalises Polish phone numbers to nine digits', () => {
    expect(normalizeShipxPhone('+48 500 600 700')).toBe('500600700');
    expect(normalizeShipxPhone('0048500600700')).toBe('500600700');
    expect(normalizeShipxPhone('500-600-700')).toBe('500600700');
    expect(normalizeShipxPhone('+49 1512 3456789')).toBeNull();
    expect(normalizeShipxPhone('12345')).toBeNull();
    expect(normalizeShipxPhone('500000000')).toBe('500000000');
    expect(normalizeShipxPhone('+48 500 000 000')).toBe('500000000');
    expect(normalizeShipxPhone('0048500000000')).toBe('500000000');
    expect(normalizeShipxPhone('48 500-000-000')).toBe('500000000');
    expect(normalizeShipxPhone('+44 7700 900000')).toBeNull();
    expect(normalizeShipxPhone('50000000')).toBeNull();
    expect(normalizeShipxPhone('+44 7700900')).toBeNull();
    expect(normalizeShipxPhone('abc500000000')).toBeNull();
  });

  it('splits names and street lines', () => {
    expect(splitPersonName('Jane Maria Buyer')).toEqual({ firstName: 'Jane Maria', lastName: 'Buyer' });
    expect(splitPersonName('Cher')).toEqual({ firstName: 'Cher', lastName: 'Cher' });
    expect(splitStreetAddress('ul. Dluga 12/4', null)).toEqual({ street: 'ul. Dluga', buildingNumber: '12/4' });
    expect(splitStreetAddress('Aleje Jerozolimskie 123A', 'lok. 5')).toEqual({ street: 'Aleje Jerozolimskie', buildingNumber: '123A lok. 5' });
    expect(splitStreetAddress('Garden Street 5 m. 7', null)).toEqual({ street: 'Garden Street', buildingNumber: '5 m. 7' });
    expect(splitStreetAddress('Rynek', '3')).toEqual({ street: 'Rynek', buildingNumber: '3' });
    expect(splitStreetAddress('Rynek', null)).toBeNull();
  });

  it.each([
    ['Czerniakowska 87A', { street: 'Czerniakowska', buildingNumber: '87A' }],
    ['Dluga 5/12', { street: 'Dluga', buildingNumber: '5/12' }],
    ['Dluga 5 / 12', { street: 'Dluga', buildingNumber: '5 / 12' }],
    ['Krotka 3 m. 4', { street: 'Krotka', buildingNumber: '3 m. 4' }],
    ['Prosta 10 lok 2', { street: 'Prosta', buildingNumber: '10 lok 2' }],
    ['al. Jerozolimskie 123B', { street: 'al. Jerozolimskie', buildingNumber: '123B' }],
    ['  Dluga   5/12b  ', { street: 'Dluga', buildingNumber: '5/12b' }],
    ['3 Maja 7', { street: '3 Maja', buildingNumber: '7' }],
    ['Prosta 10/', null],
    ['Prosta', null],
    ['', null],
  ])('splits %j into the street and the building number', (line, expected) => {
    expect(splitStreetAddress(line, null)).toEqual(expected);
  });

  it('takes the building number from the second line when the first has none', () => {
    expect(splitStreetAddress('Plac Zamkowy', ' 4 m. 2 ')).toEqual({ street: 'Plac Zamkowy', buildingNumber: '4 m. 2' });
    expect(splitStreetAddress('', '4')).toBeNull();
  });

  it('splits a 10 000-character address line in linear time', () => {
    const numbers = `Dluga${' 1'.repeat(4_997)}`;
    const spaces = `Dluga${' '.repeat(9_990)}x`;
    const startedAt = performance.now();
    expect(splitStreetAddress(numbers, null)).toEqual({ street: numbers.slice(0, -2), buildingNumber: '1' });
    expect(splitStreetAddress(spaces, null)).toBeNull();
    expect(performance.now() - startedAt).toBeLessThan(50);
  });

  it('builds a locker request without an address and a courier request with one', () => {
    const locker = buildShipxShipmentRequest({ orderId: 'order-1', memberEmail: 'buyer@example.org', shipping: shipping(), sender, lockerSendingMethod: 'parcel_locker', courierSendingMethod: 'dispatch_order', parcelTemplate: 'small' });
    expect(locker).toEqual({
      ok: true,
      value: {
        reference: 'order-1', service: 'inpost_locker_standard', sendingMethod: 'parcel_locker', parcelTemplate: 'small', targetPoint: 'WAW01M', sender,
        receiver: { firstName: 'Jane Maria', lastName: 'Buyer', email: 'buyer@example.org', phone: '500000000', address: null },
      },
    });
    const courier = buildShipxShipmentRequest({ orderId: 'order-1', memberEmail: 'buyer@example.org', shipping: shipping({ pickupPoint: null }), sender, lockerSendingMethod: 'parcel_locker', courierSendingMethod: 'pop', parcelTemplate: 'medium' });
    expect(courier).toMatchObject({
      ok: true,
      value: {
        service: 'inpost_courier_standard', sendingMethod: 'pop', targetPoint: null,
        receiver: { address: { street: 'ul. Dluga', buildingNumber: '12/4', city: 'Warsaw', postCode: '00-950', countryCode: 'PL' } },
      },
    });
  });

  it('builds a request without a sender when the workspace saved none', () => {
    expect(buildShipxShipmentRequest({ orderId: 'order-1', memberEmail: 'buyer@example.org', shipping: shipping(), sender: null, lockerSendingMethod: 'parcel_locker', courierSendingMethod: 'pop', parcelTemplate: 'small' }))
      .toMatchObject({ ok: true, value: { sender: null, receiver: { phone: '500000000' } } });
  });

  it('uses the point drop-off default for a courier request', () => {
    const request = buildShipxShipmentRequest({
      orderId: 'order-1', memberEmail: 'buyer@example.org', shipping: shipping({ pickupPoint: null }), sender,
      lockerSendingMethod: 'parcel_locker', courierSendingMethod: 'pop', parcelTemplate: 'medium',
    });
    expect(request).toMatchObject({ ok: true, value: { service: 'inpost_courier_standard', sendingMethod: 'pop', targetPoint: null } });
  });

  it('refuses requests ShipX cannot accept', () => {
    const input = { orderId: 'order-1', memberEmail: 'buyer@example.org', sender, lockerSendingMethod: 'parcel_locker', courierSendingMethod: 'pop', parcelTemplate: 'small' } as const;
    expect(buildShipxShipmentRequest({ ...input, shipping: shipping({ phone: null }) })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(buildShipxShipmentRequest({ ...input, shipping: shipping({ carrier: 'other' }) })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(buildShipxShipmentRequest({ ...input, shipping: shipping({ address: { ...shipping().address, country: 'GB' } }) }))
      .toMatchObject({ ok: false, error: { code: 'validation', message: 'The delivery country must be Poland' } });
    expect(buildShipxShipmentRequest({ ...input, shipping: shipping({ pickupPoint: null, address: { ...shipping().address, country: 'GB' } }) }))
      .toMatchObject({ ok: false, error: { code: 'validation', message: 'The delivery country must be Poland' } });
    expect(buildShipxShipmentRequest({
      ...input,
      shipping: shipping({ pickupPoint: null, address: { ...shipping().address, line1: 'Rynek' } }),
    })).toMatchObject({ ok: false, error: { code: 'validation', message: 'The building number cannot be read from the delivery address', details: { state: 'receiver_invalid', field: 'building_number' } } });
  });

  it('treats a shipment as bought only with a tracking number past the offer stages', () => {
    expect(shipxShipmentBought(remote({ status: 'confirmed', trackingNumber: '6001' }))).toBe(true);
    expect(shipxShipmentBought(remote({ status: 'offer_selected', trackingNumber: '6001' }))).toBe(false);
    expect(shipxShipmentBought(remote({ status: 'confirmed' }))).toBe(false);
  });

  it('keeps a canceled label bought but not usable', () => {
    const canceled = remote({ status: 'canceled', trackingNumber: '6001' });
    expect(shipxShipmentBought(canceled)).toBe(true);
    expect(shipxLabelUsable(canceled)).toBe(false);
    expect(shipxLabelUsable({ ...canceled, status: 'confirmed' })).toBe(true);
    expect(shipxLabelUsable({ ...canceled, status: 'offer_selected' })).toBe(false);
  });

  it('chooses an offer to buy only when no purchase is running', () => {
    const selected = { id: '7', status: 'selected', service: 'inpost_locker_standard' };
    expect(shipxOfferToBuy(remote({ status: 'offer_selected', selectedOffer: selected, transactions: [{ status: 'failure' }] }), 'inpost_locker_standard')).toBe('7');
    expect(shipxOfferToBuy(remote({ status: 'offer_selected', selectedOffer: selected, transactions: [{ status: 'initiated' }] }), 'inpost_locker_standard')).toBeNull();
    expect(shipxOfferToBuy(remote({
      status: 'offers_prepared',
      offers: [{ id: '8', status: 'available', service: 'inpost_courier_standard' }, { id: '9', status: 'available', service: 'inpost_locker_standard' }],
    }), 'inpost_locker_standard')).toBe('9');
    expect(shipxOfferToBuy(remote({ status: 'confirmed', selectedOffer: selected }), 'inpost_locker_standard')).toBeNull();
  });

  it('maps a live order to the production slot and a test-mode order to the sandbox slot', () => {
    expect(shipxEnvironmentForMode('live')).toBe('production');
    expect(shipxEnvironmentForMode('test')).toBe('sandbox');
  });

  it('keeps the secret names of the two slots apart from each other and from the legacy names', () => {
    const names = [SHIPX_SLOT_SECRET_KEYS.sandbox, SHIPX_SLOT_SECRET_KEYS.production, SHIPX_LEGACY_SECRET_KEYS].flatMap((keys) => [keys.organizationId, keys.token]);
    expect(new Set(names).size).toBe(names.length);
    expect(SHIPX_SLOT_SECRET_KEYS).toEqual({
      sandbox: { organizationId: 'shipx.sandbox.organizationId', token: 'shipx.sandbox.token' },
      production: { organizationId: 'shipx.production.organizationId', token: 'shipx.production.token' },
    });
  });

  it('recognises an attempt that ShipX never confirmed and keeps the reference within the ShipX limit', () => {
    expect(shipxAttemptUnconfirmed({ shipxShipmentId: null, createAttemptedAt: '2026-11-08T10:00:00.000Z' })).toBe(true);
    expect(shipxAttemptUnconfirmed({ shipxShipmentId: null, createAttemptedAt: null })).toBe(false);
    expect(shipxAttemptUnconfirmed({ shipxShipmentId: '1', createAttemptedAt: '2026-11-08T10:00:00.000Z' })).toBe(false);
    expect(shipxReference('x'.repeat(120))).toHaveLength(100);
  });

  it('reports a failed payment or a dead offer and ignores running or earlier failures', () => {
    expect(shipxPurchaseFailure(remote({ status: 'offer_selected', transactions: [{ status: 'failure' }] }), 'inpost_locker_standard', 0)).toMatchObject({
      code: 'shipx_rejected', details: { error: 'transaction_failed', state: 'failed' },
    });
    expect(shipxPurchaseFailure(remote({ status: 'offer_selected', transactions: [{ status: 'failure' }] }), 'inpost_locker_standard', 1)).toBeNull();
    expect(shipxPurchaseFailure(remote({ status: 'offer_selected', transactions: [{ status: 'failure' }, { status: 'initiated' }] }), 'inpost_locker_standard', 0)).toBeNull();
    expect(shipxPurchaseFailure(remote({
      status: 'offers_prepared',
      offers: [{ id: '9', status: 'expired', service: 'inpost_locker_standard', unavailabilityReasons: ['Offer\nexpired'] }],
    }), 'inpost_locker_standard', 0)).toMatchObject({ code: 'shipx_rejected', message: 'The InPost offer expired before it was paid', details: { description: 'Offer expired' } });
    expect(shipxPurchaseFailure(remote({
      status: 'offers_prepared',
      offers: [{ id: '9', status: 'available', service: 'inpost_locker_standard' }],
    }), 'inpost_locker_standard', 0)).toBeNull();
    expect(shipxPurchaseFailure(remote({ status: 'confirmed', trackingNumber: '6001', transactions: [{ status: 'failure' }] }), 'inpost_locker_standard', 0)).toBeNull();
  });

  it('keeps only error keys, a short description and field keys from ShipX error bodies', () => {
    const sanitized = sanitizeShipxError(400, {
      status: 400,
      error: 'validation_failed',
      description: 'Some data are invalid.\nCheck details.',
      details: { receiver: [{ phone: ['invalid'], email: ['Bearer abc.def'] }], 'bad key!': ['invalid'], parcels: { template: ['required'] } },
      token: 'Bearer leaked',
    });
    expect(sanitized).toEqual({
      status: 400,
      error: 'validation_failed',
      description: 'Some data are invalid. Check details.',
      fields: { 'receiver.0.phone': ['invalid'], 'parcels.template': ['required'] },
    });
    expect(JSON.stringify(sanitized)).not.toContain('leaked');
    expect(sanitizeShipxError(502, '<html>gateway</html>')).toEqual({ status: 502, error: null, description: null, fields: {} });
    expect(sanitizeShipxError(400, { error: 'Not A Key', description: 'x'.repeat(400) })).toMatchObject({ error: null, description: 'x'.repeat(300) });
  });

  it('maps known ShipX errors to readable messages', () => {
    expect(shipxRejected({ status: 400, error: 'invalid_action', description: null, fields: {} })).toMatchObject({
      code: 'shipx_rejected', message: 'The InPost label is available only after the shipment is paid',
    });
    expect(shipxRejected({ status: 401, error: null, description: null, fields: {} }).message).toBe('InPost rejected the stored ShipX token');
    expect(shipxRejected({ status: 409, error: 'unknown_key', description: null, fields: {} }).message).toBe('InPost rejected the request (HTTP 409)');
  });

  it('validates the sender and the settings input', () => {
    expect(sender.phone).toBe('+48 500 600 700');
    expect(shipxSenderSchema.safeParse({ ...sender, phone: '123' }).success).toBe(false);
    expect(shipxSenderSchema.safeParse({ ...sender, postCode: '00001' }).success).toBe(false);
    expect(configureShipxInputSchema.safeParse({ production: { organizationId: '12a' } }).success).toBe(false);
    expect(configureShipxInputSchema.safeParse({ unexpected: true }).success).toBe(false);
    expect(configureShipxInputSchema.safeParse({ sendingMethod: 'pop' }).success).toBe(false);
    expect(configureShipxInputSchema.safeParse({ lockerSendingMethod: 'branch' }).success).toBe(false);
    expect(configureShipxInputSchema.safeParse({ lockerSendingMethod: null }).success).toBe(false);
    expect(configureShipxInputSchema.safeParse({ courierSendingMethod: 'parcel_locker' }).success).toBe(false);
    expect(configureShipxInputSchema.safeParse({ courierSendingMethod: null }).success).toBe(false);
    expect(configureShipxInputSchema.parse({ lockerSendingMethod: 'pop', courierSendingMethod: 'pop' }))
      .toEqual({ lockerSendingMethod: 'pop', courierSendingMethod: 'pop' });
    expect(configureShipxInputSchema.parse({})).toEqual({});
    expect(configureShipxInputSchema.safeParse({ sandbox: { environment: 'production' } }).success).toBe(false);
    expect(configureShipxInputSchema.parse({ sandbox: { organizationId: ' 1234 ', token: ' abc ' } })).toEqual({ sandbox: { organizationId: '1234', token: 'abc' } });
    expect(configureShipxInputSchema.parse({ sender: null, production: { clearCredentials: true } })).toEqual({ sender: null, production: { clearCredentials: true } });
  });

  it.each([
    ['environment', { environment: 'production' }],
    ['organizationId', { organizationId: '1234' }],
    ['token', { token: 'abc' }],
    ['clearCredentials', { clearCredentials: true }],
  ])('refuses the previous top-level %s field', (_field, input) => {
    expect(configureShipxInputSchema.safeParse(input).success).toBe(false);
  });
});
