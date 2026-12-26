import { z } from 'zod';

import { checkoutAppearanceSchema, type CheckoutAppearance } from './checkout-appearance.js';
import { checkoutReturnOriginsSchema } from './checkout-return.js';
import { shippingRateTermsFrom, storedShippingRatesSchema, type StoredShippingRate } from './shipping.js';

const comparableSettingsSchema = z.object({
  checkoutAppearance: checkoutAppearanceSchema.nullable().optional(),
  checkoutReturnOrigins: checkoutReturnOriginsSchema.optional(),
  shippingRates: storedShippingRatesSchema.optional(),
});

export const settingsStartedFromSchema = comparableSettingsSchema.strict();

export const OUTDATED_COPY_REASON = 'outdated_copy';

type ComparableSettings = z.output<typeof comparableSettingsSchema>;

type Stored<Value> = Value | null | undefined;

const sorted = (values: readonly string[]): string[] => [...values].sort();

const sameWhenOrdered = (left: readonly string[], right: readonly string[]): boolean =>
  JSON.stringify(sorted(left)) === JSON.stringify(sorted(right));

export const sameCheckoutReturnOrigins = (left: Stored<readonly string[]>, right: Stored<readonly string[]>): boolean =>
  sameWhenOrdered(left ?? [], right ?? []);

const comparableRate = (rate: StoredShippingRate): string => {
  const { unlockedByCouponIds, shipsTo, ...terms } = shippingRateTermsFrom(rate);
  return JSON.stringify([rate.id, terms, unlockedByCouponIds && sorted(unlockedByCouponIds), Array.isArray(shipsTo) ? sorted(shipsTo) : shipsTo]);
};

export const sameShippingRates = (left: Stored<readonly StoredShippingRate[]>, right: Stored<readonly StoredShippingRate[]>): boolean =>
  JSON.stringify((left ?? []).map(comparableRate)) === JSON.stringify((right ?? []).map(comparableRate));

const chosenAppearance = (appearance: Stored<CheckoutAppearance>): string[] =>
  Object.entries(appearance ?? {}).filter(([, value]) => value).map((field) => JSON.stringify(field));

export const sameCheckoutAppearance = (left: Stored<CheckoutAppearance>, right: Stored<CheckoutAppearance>): boolean =>
  sameWhenOrdered(chosenAppearance(left), chosenAppearance(right));

export const settingsChangedSince = (startedFrom: ComparableSettings, current: ComparableSettings): (keyof ComparableSettings)[] => {
  const normalized = comparableSettingsSchema.safeParse(current);
  const stored = normalized.success ? normalized.data : current;
  const unchanged = {
    checkoutAppearance: startedFrom.checkoutAppearance === undefined
      || sameCheckoutAppearance(startedFrom.checkoutAppearance, stored.checkoutAppearance),
    checkoutReturnOrigins: startedFrom.checkoutReturnOrigins === undefined
      || sameCheckoutReturnOrigins(startedFrom.checkoutReturnOrigins, stored.checkoutReturnOrigins),
    shippingRates: startedFrom.shippingRates === undefined
      || sameShippingRates(startedFrom.shippingRates, stored.shippingRates),
  };
  return settingsStartedFromSchema.keyof().options.filter((field) => !unchanged[field]);
};
