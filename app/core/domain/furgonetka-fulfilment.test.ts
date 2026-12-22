import { describe, expect, it } from 'vitest';
import { furgonetkaDefaultsSchema } from './furgonetka.js';
import { buildFurgonetkaPackage, furgonetkaQuoteInputSchema } from './furgonetka-fulfilment.js';
import { orderShippingSchema } from './shipping.js';

const defaults = furgonetkaDefaultsSchema.parse({
  sender: { name: 'Example Sender', email: 'sender@example.test', phone: '+48500000000', street: 'Example Way 1', city: 'Example City', postcode: '00-001' },
  sendingPoints: { dpd: '001 Example A' }, parcel: { lengthCm: 20, widthCm: 10, heightCm: 5, weightKg: 1.2 }, labelMode: 'digital',
});
const shipping = orderShippingSchema.parse({
  carrier: 'furgonetka', label: 'Pickup', rateId: 'rate', amountCents: 100, vatRatePercent: 23,
  furgonetka: { carrierCode: 'dpd', carrierLabel: 'DPD', companyId: 42, serviceId: 101, pointType: 'parcel_machine' },
  pickupPoint: { provider: 'furgonetka', code: '001 Example B', carrierCode: 'dpd', name: null, address: null },
  phone: '+48 500 000 001', address: { name: 'Example Receiver', line1: 'Example Way 2', line2: 'Unit 3', postalCode: '00-002', city: 'Example City', country: 'PL' },
});
const order = { shipping, memberEmail: 'buyer@example.test' };
const input = furgonetkaQuoteInputSchema.parse({ orderId: 'order', receiverCompany: 'Example Company' });

describe('Furgonetka shipment payload', () => {
  it('uses separate drop-off and receiver points, domestic contact and the actual parcel', () => {
    expect(buildFurgonetkaPackage(order, defaults, input)).toMatchObject({ ok: true, value: { format: 'digital', payload: {
      service_id: 101,
      pickup: { point: '001 Example A', phone: '500000000', country_code: 'PL' },
      receiver: { point: '001 Example B', company: 'Example Company', phone: '500000001', street: 'Example Way 2 Unit 3', country_code: 'PL' },
      parcels: [{ type: 'package', quantity: 1, depth: 20, width: 10, height: 5, weight: 1.2 }], additional_services: { digital_label: true },
    } } });
  });

  it('does not send a DPD drop-off point or a door address for an ORLEN pickup shipment', () => {
    const orlen = orderShippingSchema.parse({ ...shipping, furgonetka: { ...shipping.furgonetka, carrierCode: 'orlen' }, pickupPoint: { ...shipping.pickupPoint, carrierCode: 'orlen' },
      address: { ...shipping.address, line1: '', line2: null, city: '', postalCode: '' } });
    const result = buildFurgonetkaPackage({ ...order, shipping: orlen }, defaults, { orderId: 'order', format: 'zpl' });
    expect(result).toMatchObject({ ok: true, value: { format: 'zpl', payload: { receiver: { point: '001 Example B' } } } });
    if (!result.ok) throw new Error('Expected a parcel payload');
    expect(result.value.payload.pickup.point).toBeUndefined();
    expect(result.value.payload.receiver.street).toBeUndefined();
    expect(result.value.payload.additional_services).toBeUndefined();
  });

  it('refuses unchecked points, invalid phones or email, and a missing real DPD recipient company', () => {
    const unverified = orderShippingSchema.parse({ ...shipping, pickupPoint: { ...shipping.pickupPoint, verified: false } });
    expect(buildFurgonetkaPackage({ ...order, shipping: unverified }, defaults, input)).toMatchObject({ ok: false, error: { details: { field: 'pickupPoint' } } });
    expect(buildFurgonetkaPackage({ ...order, shipping: { ...shipping, phone: '+447000000000' } }, defaults, input)).toMatchObject({ ok: false, error: { details: { field: 'receiverPhone' } } });
    expect(buildFurgonetkaPackage({ ...order, shipping: { ...shipping, address: { ...shipping.address, country: 'GB' } } }, defaults, input)).toMatchObject({ ok: false, error: { details: { field: 'receiverAddress' } } });
    expect(buildFurgonetkaPackage({ ...order, memberEmail: 'invalid' }, defaults, input)).toMatchObject({ ok: false, error: { details: { field: 'receiverEmail' } } });
    expect(buildFurgonetkaPackage(order, defaults, { orderId: 'order' })).toMatchObject({ ok: false, error: { details: { field: 'receiverCompany' } } });
    expect(buildFurgonetkaPackage(order, defaults, { ...input, parcel: { lengthCm: 20.2 } })).toMatchObject({ ok: false, error: { details: { field: 'parcel' } } });
  });
});
