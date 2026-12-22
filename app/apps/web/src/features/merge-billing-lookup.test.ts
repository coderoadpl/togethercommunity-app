import { describe, expect, it } from 'vitest';

import { clearLookupFill, mergeBillingLookup } from '../lib/merge-billing-lookup.js';

const found = { companyName: 'Example Company', address: 'Example Street 12', postalCode: '00-916', city: 'Warsaw', country: 'PL' };
const draft = { nip: '0000000000', companyName: 'Draft Company', address: 'Draft Street 1', postalCode: '00-001', city: 'Draft City', country: 'PL' };

describe('mergeBillingLookup', () => {
  it('returns the current draft unchanged when the NIP changed since the click', () => {
    const current = { ...draft, nip: '5260250274' };
    expect(mergeBillingLookup(current, { nip: draft.nip, edited: new Set() }, found)).toBe(current);
  });

  it('keeps a field edited since the click even when its value equals the value at the click', () => {
    expect(mergeBillingLookup(draft, { nip: draft.nip, edited: new Set(['companyName'] as const) }, found)).toEqual({
      ...found, nip: draft.nip, companyName: draft.companyName,
    });
  });

  it('keeps the current value when the register returns the field empty', () => {
    expect(mergeBillingLookup(draft, { nip: draft.nip, edited: new Set() }, { ...found, city: '' })).toEqual({
      ...found, nip: draft.nip, city: draft.city,
    });
  });

  it('fills an untouched field with the found value', () => {
    expect(mergeBillingLookup(draft, { nip: draft.nip, edited: new Set() }, found)).toEqual({ ...found, nip: draft.nip });
  });

  it('resets only the fields that still hold the found value', () => {
    const blank = { companyName: '', address: '', postalCode: '', city: '', country: 'PL' };
    const current = { ...found, nip: '5260250274', city: 'Typed City' };
    expect(clearLookupFill(current, { ...found, address: '' }, blank)).toEqual({
      ...blank, nip: '5260250274', address: found.address, city: 'Typed City',
    });
  });
});
