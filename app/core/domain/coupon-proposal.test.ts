import { describe, expect, it } from 'vitest';

import { CHANGE_PROPOSAL_INPUT_SCHEMAS } from './change-proposal-inputs.js';
import {
  changeProposalCouponGroupRefusal,
  couponCreateFieldsOf,
  couponCreateProposalInputSchema,
  couponProposalWindowRefusal,
} from './coupon-proposal.js';

const PERCENT = { code: 'spring10', kind: 'percent', value: 10, scope: { kind: 'all' }, appliesTo: 'one_time' };
const AMOUNT = { code: 'SAVE-50', kind: 'amount', value: 5_000, currency: 'PLN', scope: { kind: 'products', productIds: ['p-2', 'p-1', 'p-2'] }, appliesTo: 'one_time' };
const FIRST_INVOICE = { code: 'FIRST_1', kind: 'percent', value: 50, scope: { kind: 'all' }, appliesTo: 'recurring', recurringDuration: 'first_invoice', maxRedemptions: 10, maxRedemptionsPerMember: 1 };
const FOREVER = { code: 'ALWAYS', kind: 'amount', value: 100, currency: 'EUR', scope: { kind: 'all' }, appliesTo: 'both', recurringDuration: 'forever', startsAt: '2030-01-01T00:00:00Z', endsAt: '2030-02-01T00:00:00.000Z' };

const parse = (input: unknown) => couponCreateProposalInputSchema.safeParse(input);

describe('the coupon proposal input', () => {
  it.each(['whole_order', 'per_unit'])('round-trips the %s mode without widening the existing limits', (mode) => {
    const request = { ...AMOUNT, scope: { kind: 'products', productIds: ['p-2', 'p-1'], mode } };
    const first = couponCreateProposalInputSchema.parse(request);
    expect(first.scope).toEqual({ kind: 'products', productIds: ['p-1', 'p-2'], mode });
    expect(couponCreateFieldsOf(couponCreateProposalInputSchema.parse(JSON.parse(JSON.stringify(first)))).scope).toEqual(first.scope);
    expect(parse({ ...PERCENT, scope: { kind: 'all', mode } }).success).toBe(false);
    expect(parse({ ...request, value: 10_000_001 }).success).toBe(false);
    expect(parse({ ...request, maxRedemptions: 100_001 }).success).toBe(false);
    expect(parse({ ...request, maxRedemptionsPerMember: 1_001 }).success).toBe(false);
    if (mode === 'per_unit') expect(parse({ ...request, appliesTo: 'recurring', recurringDuration: 'first_invoice' }).success).toBe(false);
  });

  it.each([
    ['one-time percent', PERCENT, { ...PERCENT, code: 'SPRING10' }, { currency: null, recurringDuration: 'first_invoice', startsAt: null, maxRedemptions: null }],
    ['one-time amount', AMOUNT, { ...AMOUNT, scope: { kind: 'products', productIds: ['p-1', 'p-2'] } }, { currency: 'PLN', recurringDuration: 'first_invoice' }],
    ['first invoice', FIRST_INVOICE, FIRST_INVOICE, { recurringDuration: 'first_invoice', maxRedemptionsPerMember: 1 }],
    ['forever', FOREVER, { ...FOREVER, startsAt: '2030-01-01T00:00:00.000Z' }, { recurringDuration: 'forever', endsAt: '2030-02-01T00:00:00.000Z' }],
  ])('stores a %s request as the command it carries and survives the stored round trip', (_label, request, stored, row) => {
    const first = CHANGE_PROPOSAL_INPUT_SCHEMAS['coupon.create'].parse(request);
    expect(first).toEqual(stored);
    const again = CHANGE_PROPOSAL_INPUT_SCHEMAS['coupon.create'].parse(JSON.parse(JSON.stringify(first)));
    expect(again).toEqual(first);
    expect(couponCreateFieldsOf(again)).toMatchObject({ ...row, partnerLabel: null });
  });

  it.each([
    ['a sharp s inside the code', { code: 'SPRINßG' }],
    ['a zero-width character at an edge', { code: '​SPRING' }],
    ['a direction override', { code: 'SPR‮ING' }],
    ['surrounding spaces', { code: ' SPRING ' }],
    ['a code of two characters', { code: 'AB' }],
    ['a code of 41 characters', { code: 'A'.repeat(41) }],
    ['a code starting with a hyphen', { code: '-SPRING' }],
    ['a percent above 100', { value: 101 }],
    ['a zero value', { value: 0 }],
    ['a currency on a percent', { currency: 'PLN' }],
    ['a recurring duration on a one-time coupon', { recurringDuration: 'forever' }],
    ['a partner label', { partnerLabel: 'Partner' }],
    ['an unknown field', { note: 'x' }],
    ['a nested unknown field', { scope: { kind: 'all', productIds: [] } }],
    ['a product reference', { scope: { kind: 'products', productIds: ['$proposal:item-1'] } }],
    ['an empty product list', { scope: { kind: 'products', productIds: [] } }],
    ['51 products', { scope: { kind: 'products', productIds: Array.from({ length: 51 }, (_, index) => `p-${String(index)}`) } }],
    ['an empty product id', { scope: { kind: 'products', productIds: [''] } }],
    ['a product id of 201 characters', { scope: { kind: 'products', productIds: ['p'.repeat(201)] } }],
    ['a product id with a NUL', { scope: { kind: 'products', productIds: ['p\u0000'] } }],
    ['an instant with seconds', { startsAt: '2030-01-01T00:00:30Z' }],
    ['an instant with milliseconds', { startsAt: '2030-01-01T00:00:00.500Z' }],
    ['an instant with an offset', { startsAt: '2030-01-01T00:00:00+01:00' }],
    ['an instant off the calendar', { startsAt: '2030-02-30T00:00:00Z' }],
    ['a start not before the end', { startsAt: '2030-01-01T00:00:00Z', endsAt: '2030-01-01T00:00:00.000Z' }],
    ['a total limit above 100,000', { maxRedemptions: 100_001 }],
    ['a per-buyer limit above 1,000', { maxRedemptionsPerMember: 1_001 }],
    ['a per-buyer limit above the total', { maxRedemptions: 2, maxRedemptionsPerMember: 3 }],
  ])('refuses %s', (_label, change) => {
    expect(parse({ ...PERCENT, ...change }).success).toBe(false);
  });

  it.each([
    ['an amount without a currency', { ...AMOUNT, currency: undefined }],
    ['an amount above 10,000,000', { ...AMOUNT, value: 10_000_001 }],
    ['a subscription coupon without a recurring duration', { ...FIRST_INVOICE, recurringDuration: undefined }],
  ])('refuses %s', (_label, request) => {
    expect(parse(request).success).toBe(false);
  });

  it('accepts each bound at its edge', () => {
    for (const request of [
      { ...PERCENT, code: 'abc', value: 100 },
      { ...PERCENT, code: `A${'_'.repeat(39)}`, value: 1 },
      { ...AMOUNT, value: 10_000_000, scope: { kind: 'products', productIds: Array.from({ length: 50 }, (_, index) => `p-${String(index)}`) } },
      { ...PERCENT, maxRedemptions: 100_000, maxRedemptionsPerMember: 1_000 },
      { ...PERCENT, maxRedemptions: null, maxRedemptionsPerMember: null, startsAt: null, endsAt: null },
    ]) expect(parse(request).success, JSON.stringify(request).slice(0, 60)).toBe(true);
  });
});

describe('the coupon proposal window', () => {
  const NOW = '2026-11-30T12:00:00.000Z';
  const LAST = '2031-12-04T12:00:00.000Z';

  it.each([
    ['no instants', {}, null],
    ['a start in the past and an end after now', { startsAt: '2020-01-01T00:00:00.000Z', endsAt: '2026-11-30T12:01:00.000Z' }, null],
    ['an end at the submission instant', { endsAt: NOW }, 'Invalid coupon: the coupon would end before it could be used'],
    ['an end before it', { endsAt: '2026-11-30T11:59:00.000Z' }, 'Invalid coupon: the coupon would end before it could be used'],
    ['an end exactly 1830 days away', { endsAt: LAST }, null],
    ['an end a minute later', { endsAt: '2031-12-04T12:01:00.000Z' }, 'Invalid coupon: an instant is more than 1830 days away'],
    ['a start exactly 1830 days away', { startsAt: LAST }, null],
    ['a start a minute later', { startsAt: '2031-12-04T12:01:00.000Z' }, 'Invalid coupon: an instant is more than 1830 days away'],
  ])('answers %s', (_label, window, message) => {
    expect(couponProposalWindowRefusal(window, NOW)?.message ?? null).toBe(message);
  });

  it('refuses a coupon in a group with one fixed conflict', () => {
    expect(changeProposalCouponGroupRefusal()).toMatchObject({
      code: 'conflict',
      message: 'Coupon proposals cannot be part of a group: submit each coupon proposal on its own, outside a group; nothing was stored',
    });
  });
});
