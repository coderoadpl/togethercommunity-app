import type { StorefrontMessages } from './storefront-copy.en.js';

const LIVE_COPY_KEYS = [
  'priceFrom',
  'priceFree',
  'priceDaily',
  'priceWeekly',
  'priceMonthly',
  'priceYearly',
  'stockAvailable',
  'stockLow',
  'stockSoldOut',
] as const;

export type StorefrontLiveCopy = Pick<StorefrontMessages, (typeof LIVE_COPY_KEYS)[number]>;

export const storefrontLiveCopy = (copy: StorefrontMessages): StorefrontLiveCopy => ({
  priceFrom: copy.priceFrom,
  priceFree: copy.priceFree,
  priceDaily: copy.priceDaily,
  priceWeekly: copy.priceWeekly,
  priceMonthly: copy.priceMonthly,
  priceYearly: copy.priceYearly,
  stockAvailable: copy.stockAvailable,
  stockLow: copy.stockLow,
  stockSoldOut: copy.stockSoldOut,
});

export const isStorefrontLiveCopy = (value: unknown): value is StorefrontLiveCopy => {
  if (typeof value !== 'object' || value === null) return false;
  const messages = new Map<string, unknown>(Object.entries(value));
  return LIVE_COPY_KEYS.every((key) => typeof messages.get(key) === 'string');
};
