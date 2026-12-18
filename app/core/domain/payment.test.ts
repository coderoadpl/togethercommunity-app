import { describe, expect, it } from 'vitest';

import { redactProviderCredentials } from './refund.js';
import { checkoutBillingFromStripe, checkoutShippingFromStripe } from './payment.js';

describe('checkoutBillingFromStripe', () => {
  it.each([null, undefined, 'customer', 42, []])('reports no billing for customer details it cannot read: %j', (details) => {
    expect(checkoutBillingFromStripe(details)).toBeNull();
  });

  it('keeps a valid Polish NIP when every other field has an unexpected shape', () => {
    expect(checkoutBillingFromStripe({
      name: 7,
      business_name: { text: 'Buyer' },
      address: 'Main 1',
      tax_ids: [null, 'pl_nip', { type: 'pl_nip' }, { type: 'eu_vat', value: 'pl 526-025-02-74' }],
    })).toEqual({ companyName: '', address: '', postalCode: '', city: '', country: 'PL', nip: '5260250274' });
  });

  it('keeps the collected address without a NIP when the tax IDs are not a list', () => {
    expect(checkoutBillingFromStripe({
      name: 'Buyer',
      address: { line1: 'Main 1', country: 'PL' },
      tax_ids: { type: 'pl_nip', value: '5260250274' },
    })).toEqual({ companyName: 'Buyer', address: 'Main 1', postalCode: '', city: '', country: 'PL', nip: null });
  });
});

const address = (line1: string) => ({ line1, line2: null, postal_code: '00-950', city: 'Warsaw', state: null, country: 'PL' });

describe('checkoutShippingFromStripe', () => {
  it('prefers the newest delivery location when a session carries several', () => {
    expect(checkoutShippingFromStripe({
      collected_information: { shipping_details: { name: 'Basil Buyer', address: address('Basil Street 1') } },
      shipping_details: { name: 'Acacia Buyer', address: address('Acacia Street 1') },
      shipping: { name: 'Old Buyer', address: address('Old Street 1') },
    }).shipping).toMatchObject({ name: 'Basil Buyer', address: { line1: 'Basil Street 1' } });
    expect(checkoutShippingFromStripe({
      shipping_details: { name: 'Acacia Buyer', address: address('Acacia Street 1') },
      shipping: { name: 'Old Buyer', address: address('Old Street 1') },
    }).shipping).toMatchObject({ name: 'Acacia Buyer', address: { line1: 'Acacia Street 1' } });
  });

  it('reads the phone from the customer details first and from the delivery hash otherwise', () => {
    const shipping = { name: 'Test Buyer', phone: '+48500100900', address: address('Old Street 1') };
    expect(checkoutShippingFromStripe({ shipping, customer_details: { phone: '+48500100200' } }).shipping?.phone).toBe('+48500100200');
    expect(checkoutShippingFromStripe({ shipping, customer_details: { phone: null } }).shipping?.phone).toBe('+48500100900');
    expect(checkoutShippingFromStripe({ shipping: { name: 'Test Buyer', address: address('Old Street 1') } }).shipping?.phone).toBeNull();
  });

  it('keeps the delivery address when the delivery hash carries a phone of an unexpected shape', () => {
    const session = { shipping: { name: 'Test Buyer', phone: 48500100900, address: address('Old Street 1') } };
    expect(checkoutShippingFromStripe({ ...session, customer_details: { phone: '+48500100200' } }).shipping).toEqual({
      name: 'Test Buyer', phone: '+48500100200', address: { line1: 'Old Street 1', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL', state: null },
    });
    expect(checkoutShippingFromStripe(session).shipping).toMatchObject({ address: { line1: 'Old Street 1' }, phone: null });
  });

  it('reads the shipping cost from shipping_cost and falls back to total_details.amount_shipping', () => {
    const shipping = { name: 'Test Buyer', address: address('Old Street 1') };
    expect(checkoutShippingFromStripe({ shipping, shipping_cost: { amount_total: 1599 }, total_details: { amount_shipping: 999 } }).shippingCostCents).toBe(1599);
    expect(checkoutShippingFromStripe({ shipping, shipping_rate: 'shr_1', total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 } }).shippingCostCents).toBe(0);
    expect(checkoutShippingFromStripe({ shipping, shipping_rate: 'shr_1' }).shippingCostCents).toBeNull();
  });

  it('reports no shipping cost for a session that collected no delivery address', () => {
    expect(checkoutShippingFromStripe({ total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 } })).toEqual({ shipping: null, shippingCostCents: null });
    expect(checkoutShippingFromStripe({ shipping_cost: { amount_total: 0 } })).toEqual({ shipping: null, shippingCostCents: 0 });
  });

  it('keeps every readable field when another one has an unexpected shape', () => {
    expect(checkoutShippingFromStripe({
      collected_information: { shipping_details: 'unexpected' },
      shipping: { name: 'Test Buyer', phone: '+48500100900', address: address('Old Street 1') },
      customer_details: { phone: 48500100200 },
      shipping_cost: { amount_total: '1599' },
      total_details: { amount_discount: 'unexpected', amount_shipping: 1599 },
    })).toEqual({
      shipping: { name: 'Test Buyer', phone: '+48500100900', address: { line1: 'Old Street 1', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL', state: null } },
      shippingCostCents: 1599,
    });
  });

  it('reports nothing for a session it cannot read', () => {
    expect(checkoutShippingFromStripe({ shipping: { name: 'Test Buyer' } })).toEqual({ shipping: null, shippingCostCents: null });
    expect(checkoutShippingFromStripe(null)).toEqual({ shipping: null, shippingCostCents: null });
  });
});

it.each(['cs_live_Fixture123', 'cs_test_Fixture123', 'pi_Fixture123', 'seti_Fixture123'])(
  'redacts a client secret for %s but keeps the object id', (id) => {
    expect(redactProviderCredentials(`Object ${id}: ${id}_secret_FixtureToken123.`)).toBe(`Object ${id}: [credential].`);
  },
);
