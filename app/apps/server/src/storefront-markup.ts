import type { Language } from '#core/domain/index.js';
import type { StorefrontCataloguePrice } from '#core/domain/storefront-catalogue.js';
import type { StorefrontLiveVariant, StorefrontStockState } from '#core/domain/storefront-live-offer.js';

import { formatDirectSalesLinkMoney } from './direct-sales-link-money.js';
import type { StorefrontLiveCopy } from './storefront-live-copy.js';

export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character] ?? character);

const intervalPrice = (copy: StorefrontLiveCopy, interval: StorefrontCataloguePrice['interval']): string => {
  switch (interval) {
    case 'day': return copy.priceDaily;
    case 'week': return copy.priceWeekly;
    case 'month': return copy.priceMonthly;
    case 'year': return copy.priceYearly;
    case null: return '{price}';
  }
};

export const priceLabel = (price: StorefrontCataloguePrice, copy: StorefrontLiveCopy, language: Language): string => {
  if (price.amountCents === 0 && !price.from) return copy.priceFree;
  const amount = formatDirectSalesLinkMoney(language, price.amountCents, price.currency);
  const terms = intervalPrice(copy, price.interval).replace('{price}', () => amount);
  return price.from ? copy.priceFrom.replace('{price}', () => terms) : terms;
};

export const stockLabel = (stock: StorefrontStockState, copy: StorefrontLiveCopy): string => {
  switch (stock) {
    case 'available': return copy.stockAvailable;
    case 'low': return copy.stockLow;
    case 'sold_out': return copy.stockSoldOut;
  }
};

export const variantLabel = (variant: StorefrontLiveVariant, copy: StorefrontLiveCopy): string =>
  variant.soldOut ? `${variant.label} · ${copy.stockSoldOut}` : variant.label;

export const quantityAboveLimitNotice = (maxQuantity: number, template: string): string =>
  template.replace('{max}', () => String(maxQuantity));
