import { describe, expect, it } from 'vitest';

import { storefrontCopyEn } from '../apps/server/src/storefront-copy.en.js';
import { storefrontCopyPl } from '../apps/server/src/storefront-copy.pl.js';
import { en } from '../apps/web/src/i18n/en.js';
import { pl } from '../apps/web/src/i18n/pl.js';

describe('stock refusal of an order', () => {
  it.each([['en', storefrontCopyEn, en], ['pl', storefrontCopyPl, pl]] as const)('reads the same in the storefront cart and at the checkout (%s)', (_language, storefront, checkout) => {
    expect(storefront.cartStockRefusal).toBe(checkout.checkout.cartStockRefusal({ title: '{title}' }));
    expect(storefront.cartStockRefusalUntitled).toBe(checkout.errors.messageSoldOut);
  });
});
