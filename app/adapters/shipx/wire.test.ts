import { describe, expect, it } from 'vitest';

import { shipxSetSenderInputSchema, type ShipxSender } from '#core/domain/index.js';

import { toWireShipmentRequest } from './wire.js';

const request = (sender: ShipxSender) => toWireShipmentRequest({
  reference: 'order-acme-1',
  service: 'inpost_courier_standard',
  sendingMethod: 'pop',
  parcelTemplate: 'medium',
  targetPoint: null,
  receiver: { firstName: 'Ada', lastName: 'Buyer', email: 'buyer@example.test', phone: '600000002', address: null },
  sender,
});

const proposed = (raw: Record<string, unknown>): ShipxSender => {
  const parsed = shipxSetSenderInputSchema.parse({ sender: raw });
  if (parsed.sender === null) throw new Error('Expected a sender');
  return parsed.sender;
};

const longest = {
  name: `${'F'.repeat(49)} ${'L'.repeat(50)}`, company: 'C'.repeat(100), email: `${'p'.repeat(187)}@example.test`, phone: '+48 600 000 000',
  street: 'S'.repeat(100), buildingNumber: 'B'.repeat(20), city: 'W'.repeat(100), postCode: '00-001',
};

describe('the wire sender built from a proposed sender', () => {
  it('sends no field longer than the proposal schema allows, the name split included, and the phone as nine digits', () => {
    const wire = request(proposed(longest)).sender;
    expect(wire).toEqual({
      company_name: longest.company,
      first_name: 'F'.repeat(49),
      last_name: 'L'.repeat(50),
      email: longest.email,
      phone: '600000000',
      address: { street: longest.street, building_number: longest.buildingNumber, city: longest.city, post_code: '00-001', country_code: 'PL' },
    });
    expect(longest.email).toHaveLength(200);
  });

  it('sends a one-word name as both first and last name, each within the name limit', () => {
    const wire = request(proposed({ ...longest, name: 'N'.repeat(100) })).sender;
    expect(wire?.first_name).toHaveLength(100);
    expect(wire?.last_name).toHaveLength(100);
  });

  it('collapses inner whitespace of the name the way the split does, so no wire name holds a line break', () => {
    const wire = request(proposed({ ...longest, name: 'Ada   Lovelace' })).sender;
    expect(wire).toMatchObject({ first_name: 'Ada', last_name: 'Lovelace' });
  });
});
