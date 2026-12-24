import type { Language } from '#core/domain/index.js';
import type { StorefrontCataloguePrice, StorefrontStockState } from '#core/domain/storefront-catalogue.js';

import { formatDirectSalesLinkMoney } from './direct-sales-link-page.js';
import type { StorefrontMessages } from './storefront-copy.en.js';

export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character] ?? character);

const intervalPrice = (copy: StorefrontMessages, interval: StorefrontCataloguePrice['interval']): string => {
  switch (interval) {
    case 'day': return copy.priceDaily;
    case 'week': return copy.priceWeekly;
    case 'month': return copy.priceMonthly;
    case 'year': return copy.priceYearly;
    case null: return '{price}';
  }
};

export const priceLabel = (price: StorefrontCataloguePrice, copy: StorefrontMessages, language: Language): string => {
  if (price.amountCents === 0 && !price.from) return copy.priceFree;
  const amount = formatDirectSalesLinkMoney(language, price.amountCents, price.currency);
  const terms = intervalPrice(copy, price.interval).replace('{price}', () => amount);
  return price.from ? copy.priceFrom.replace('{price}', () => terms) : terms;
};

export const stockLabel = (stock: StorefrontStockState, copy: StorefrontMessages): string => {
  switch (stock) {
    case 'available': return copy.stockAvailable;
    case 'low': return copy.stockLow;
    case 'sold_out': return copy.stockSoldOut;
  }
};
