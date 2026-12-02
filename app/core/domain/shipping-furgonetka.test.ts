import { describe, expect, it } from 'vitest';
import { checkoutShippingInputSchema, checkoutShippingSnapshotSchema, orderShippingFrom, orderShippingSchema, publicShippingRates, resolveCheckoutShipping, shippingRateSchema, SIMULATED_SHIPPING_DETAILS } from './shipping.js';

const rawRate = {
  id: 'broker', label: 'Pickup delivered by DPD', amountCents: 1437, vatRatePercent: 8, active: true,
  carrier: 'furgonetka', pickupPoint: 'furgonetka_point',
  furgonetka: { carrierCode: 'dpd', carrierLabel: 'DPD', pointType: 'parcel_machine', services: {
    production: { serviceId: 301, companyId: 901 }, sandbox: { serviceId: 302, companyId: 902 },
  } },
};
const point = { provider: 'furgonetka', code: '001 DpD-1' };

describe('Furgonetka selection and shipping snapshots', () => {
  it('validates the service and point combinations without rewriting legacy rates', () => {
    const rate = shippingRateSchema.parse(rawRate);
    expect(rate).toEqual(rawRate);
    expect(shippingRateSchema.safeParse({ ...rawRate, pickupPoint: 'none' }).success).toBe(false);
    expect(shippingRateSchema.safeParse({ ...rawRate, carrier: 'inpost' }).success).toBe(false);
    expect(shippingRateSchema.safeParse({ ...rawRate, furgonetka: undefined }).success).toBe(false);
    expect(shippingRateSchema.safeParse({ ...rawRate, furgonetka: { ...rawRate.furgonetka, services: {} } }).success).toBe(false);
    expect(shippingRateSchema.parse({ ...rawRate, carrier: 'inpost', pickupPoint: 'inpost_locker', furgonetka: undefined })).toMatchObject({ carrier: 'inpost', pickupPoint: 'inpost_locker' });
  });

  it('exposes only checkout fields in the connected slot, never service and company identifiers', () => {
    const rate = shippingRateSchema.parse(rawRate);
    const sandbox = shippingRateSchema.parse({ ...rawRate, id: 'sandbox', furgonetka: { ...rawRate.furgonetka, services: { sandbox: rawRate.furgonetka.services.sandbox } } });
    const legacy = shippingRateSchema.parse({ ...rawRate, id: 'legacy', amountCents: 999, carrier: 'inpost', pickupPoint: 'inpost_locker', furgonetka: undefined });
    expect(publicShippingRates([rate, sandbox, legacy], { slot: 'production', companyId: 901 })).toEqual([
      { id: 'broker', label: rawRate.label, amountCents: 1437, carrier: 'furgonetka', pickupPoint: 'furgonetka_point', furgonetka: { carrierCode: 'dpd', carrierLabel: 'DPD', pointType: 'parcel_machine' } },
      { id: 'legacy', label: rawRate.label, amountCents: 999, carrier: 'inpost', pickupPoint: 'inpost_locker' },
    ]);
    expect(publicShippingRates([rate, sandbox], { slot: 'sandbox', companyId: 902 }).map(({ id }) => id)).toEqual(['broker', 'sandbox']);
    expect(publicShippingRates([rate], { slot: 'production', companyId: 902 })).toEqual([]);
  });

  it('stores only the selected mode’s service, server carrier, canonical phone and original code', () => {
    const input = checkoutShippingInputSchema.parse({ rateId: 'broker', phone: '+48 500 000 000', pickupPoint: { ...point, code: ` ${point.code} `, pointId: 'internal-42' } });
    const result = resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], [shippingRateSchema.parse(rawRate)], input, 4900, 'sandbox');
    if (!result.ok || result.value === null) throw new Error('Expected a shipping selection');
    const snapshot = checkoutShippingSnapshotSchema.parse(JSON.parse(JSON.stringify(result.value)));
    const order = orderShippingFrom(snapshot, SIMULATED_SHIPPING_DETAILS);
    expect(order.ok && orderShippingSchema.parse(JSON.parse(JSON.stringify(order.value)))).toMatchObject({
      rateId: 'broker', phone: '+48500000000', amountCents: 1437, vatRatePercent: 8,
      furgonetka: { serviceId: 302, companyId: 902, carrierCode: 'dpd', carrierLabel: 'DPD', pointType: 'parcel_machine' },
      pickupPoint: { ...point, carrierCode: 'dpd', name: null, address: null, verified: false },
    });
    expect(snapshot.furgonetka).not.toHaveProperty('services');
    expect(snapshot.pickupPoint).not.toHaveProperty('pointId');
    expect(checkoutShippingSnapshotSchema.safeParse({ ...snapshot, pickupPoint: { ...snapshot.pickupPoint, carrierCode: 'orlen' } }).success).toBe(false);
  });

  it('applies the free-delivery threshold without losing the verified service binding', () => {
    const rate = shippingRateSchema.parse({ ...rawRate, freeFromCents: 5000 });
    const products = [{ deliveryMethod: 'shipping' as const }];
    const input = checkoutShippingInputSchema.parse({ rateId: 'broker', phone: '500000000', pickupPoint: point });
    expect(resolveCheckoutShipping(products, [rate], input, 4999, 'production')).toMatchObject({ ok: true, value: { amountCents: 1437 } });
    expect(resolveCheckoutShipping(products, [rate], input, 5000, 'production')).toMatchObject({ ok: true, value: {
      amountCents: 0, baseAmountCents: 1437, furgonetka: { serviceId: 301, companyId: 901 },
    } });
  });

  it('requires a pickup point for a Furgonetka point rate', () => {
    const input = checkoutShippingInputSchema.parse({ rateId: 'broker', phone: '500000000' });
    expect(resolveCheckoutShipping([{ deliveryMethod: 'shipping' }], [shippingRateSchema.parse(rawRate)], input, 4900, 'sandbox'))
      .toEqual({ ok: false, error: { code: 'validation', message: 'Choose a pickup point for the selected delivery option' } });
  });

  it('requires a Polish phone for door delivery without accepting a point', () => {
    const doorRate = shippingRateSchema.parse({ ...rawRate, pickupPoint: 'none', furgonetka: { ...rawRate.furgonetka, pointType: undefined } });
    const products = [{ deliveryMethod: 'shipping' as const }];
    const resolve = (input: unknown) => resolveCheckoutShipping(products, [doorRate], checkoutShippingInputSchema.parse(input), 4900, 'production');
    expect(resolve({ rateId: 'broker' })).toMatchObject({ ok: false, error: { code: 'locker_phone_invalid' } });
    expect(resolve({ rateId: 'broker', phone: '500000000', pickupPoint: point })).toMatchObject({ ok: false });
    expect(resolve({ rateId: 'broker', phone: '500000000' })).toMatchObject({ ok: true, value: { phone: '+48500000000', pickupPoint: null, furgonetka: { serviceId: 301, companyId: 901 } } });
  });

  it.each(['001\nDPD', '\t001DPD', '001\u0000DPD', '001‮DPD', '001\ud800DPD', 'x'.repeat(101)])('rejects unstorable or overlong codes: %j', (code) => {
    expect(checkoutShippingInputSchema.safeParse({ rateId: 'broker', pickupPoint: { ...point, code } }).success).toBe(false);
  });
});
