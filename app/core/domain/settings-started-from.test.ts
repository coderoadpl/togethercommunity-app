import { describe, expect, it } from 'vitest';

import { settingsChangedSince, settingsStartedFromSchema } from './settings-started-from.js';
import { shopSettingsPatchSchema } from './shop-settings.js';
import { updateTenantSettingsInputSchema } from './tenant.js';

const courier = {
  id: 'courier', label: 'Courier', amountCents: 1999, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true,
  shipsTo: ['PL', 'DE'], unlockedByCouponIds: ['coupon-1', 'coupon-2'],
} as const;
const locker = {
  id: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true,
} as const;
const changedFields = (startedFrom: unknown, current: unknown) =>
  settingsChangedSince(settingsStartedFromSchema.parse(startedFrom), settingsStartedFromSchema.parse(current));

describe('settings changed since they were read', () => {
  it.each([
    ['the order of return origins', { checkoutReturnOrigins: ['https://a.example.test', 'https://b.example.test'] }, { checkoutReturnOrigins: ['https://b.example.test', 'https://a.example.test'] }],
    ['the spelling of a return origin', { checkoutReturnOrigins: [' https://A.Example.Test:443/ '] }, { checkoutReturnOrigins: ['https://a.example.test'] }],
    ['the order inside a delivery option', { shippingRates: [courier] }, { shippingRates: [{ ...courier, shipsTo: ['DE', 'PL'], unlockedByCouponIds: ['coupon-2', 'coupon-1'] }] }],
    ['spaces around a delivery label', { shippingRates: [{ ...locker, label: ' Parcel locker ' }] }, { shippingRates: [locker] }],
    ['the order of appearance fields', { checkoutAppearance: { displayName: 'Studio', buttonColor: '#123456' } }, { checkoutAppearance: { buttonColor: '#123456', displayName: 'Studio' } }],
    ['cleared and missing appearance fields', { checkoutAppearance: { displayName: '', logoUrl: null } }, { checkoutAppearance: {} }],
    ['an empty and a missing appearance', { checkoutAppearance: {} }, { checkoutAppearance: null }],
    ['empty lists and lists never stored', { checkoutReturnOrigins: [], shippingRates: [] }, {}],
  ])('ignores %s', (_difference, startedFrom, current) => {
    expect(changedFields(startedFrom, current)).toEqual([]);
  });

  it.each([
    ['checkoutReturnOrigins', { checkoutReturnOrigins: ['https://a.example.test'] }, { checkoutReturnOrigins: [] }],
    ['checkoutReturnOrigins', { checkoutReturnOrigins: ['https://a.example.test'] }, { checkoutReturnOrigins: ['https://a.example.test:8443'] }],
    ['shippingRates', { shippingRates: [locker] }, { shippingRates: [{ ...locker, amountCents: 1599 }] }],
    ['shippingRates', { shippingRates: [courier] }, { shippingRates: [{ ...courier, unlockedByCouponIds: ['coupon-1'] }] }],
    ['shippingRates', { shippingRates: [locker] }, { shippingRates: [locker, courier] }],
    ['shippingRates', { shippingRates: [courier, locker] }, { shippingRates: [locker, courier] }],
    ['shippingRates', { shippingRates: [locker] }, { shippingRates: [{ ...locker, id: 'locker-2' }] }],
    ['shippingRates', { shippingRates: [courier] }, { shippingRates: [{ ...courier, shipsTo: ['PL', 'CZ'] }] }],
    ['shippingRates', { shippingRates: [courier] }, { shippingRates: [{ ...courier, shipsTo: 'all' }] }],
    ['checkoutAppearance', { checkoutAppearance: {} }, { checkoutAppearance: { displayName: 'Studio' } }],
    ['checkoutAppearance', { checkoutAppearance: { logoUrl: 'https://cdn.example.test/a.png' } }, { checkoutAppearance: { iconUrl: 'https://cdn.example.test/a.png' } }],
  ])('names a changed %s', (field, startedFrom, current) => {
    expect(changedFields(startedFrom, current)).toEqual([field]);
  });

  it('normalizes the stored value before the comparison', () => {
    const storedEarlier = { checkoutReturnOrigins: ['https://A.Example.Test:443/'], shippingRates: [{ ...locker, label: ' Parcel locker ', active: true }] };
    const startedFrom = settingsStartedFromSchema.parse({ checkoutReturnOrigins: ['https://a.example.test'], shippingRates: [locker] });
    expect(settingsChangedSince(startedFrom, storedEarlier)).toEqual([]);
  });

  it('leaves the lists of the caller in their order', () => {
    const { shippingRates } = settingsStartedFromSchema.parse({ shippingRates: [courier] });
    expect(settingsChangedSince({ shippingRates }, { shippingRates })).toEqual([]);
    expect(shippingRates).toMatchObject([{ shipsTo: ['PL', 'DE'], unlockedByCouponIds: ['coupon-1', 'coupon-2'] }]);
  });

  it('compares only the fields that were named', () => {
    expect(changedFields({}, { checkoutReturnOrigins: ['https://a.example.test'], shippingRates: [locker] })).toEqual([]);
  });

  it('accepts a stored delivery option of a withdrawn carrier only as a starting point', () => {
    const withdrawn = { ...locker, carrier: 'dpd', pickupPoint: 'dpd_pickup' };
    expect(updateTenantSettingsInputSchema.safeParse({ startedFrom: { shippingRates: [withdrawn] } }).success).toBe(true);
    expect(updateTenantSettingsInputSchema.safeParse({ shippingRates: [withdrawn] }).success).toBe(false);
  });

  it('refuses other settings as a starting point and any starting point from a shop management key', () => {
    expect(updateTenantSettingsInputSchema.safeParse({ startedFrom: { name: 'Studio' } }).success).toBe(false);
    expect(shopSettingsPatchSchema.safeParse({ shippingRates: [locker] }).success).toBe(true);
    expect(shopSettingsPatchSchema.safeParse({ shippingRates: [locker], startedFrom: { shippingRates: [] } }).success).toBe(false);
  });
});
