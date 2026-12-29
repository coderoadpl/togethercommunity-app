import type { PriceInterval } from './commerce.js';
import type { StorefrontCataloguePrice } from './storefront-catalogue.js';
import type { StorefrontStockState } from './storefront-live-offer.js';
import { storefrontProductPath } from './surface-path.js';

export interface StorefrontAddress {
  origin: string;
  cataloguePath: '/' | '/shop';
}

export interface StorefrontPageTags {
  title: string;
  description: string;
  canonicalUrl: string | null;
  imageUrl: string | null;
  structuredData: Readonly<Record<string, unknown>> | null;
}

export interface StorefrontLinkPreview {
  path: string;
  title: string;
  description: string;
  imagePath: string | null;
}

export interface StorefrontProductPreview {
  slug: string;
  title: string;
  description: string;
  imagePath: string | null;
  price: StorefrontCataloguePrice;
  stock: StorefrontStockState;
}

const DESCRIPTION_MAX_CHARACTERS = 200;

export const storefrontSalesLinkPath = (slug: string): string => `/offer/${encodeURIComponent(slug)}`;

export const storefrontDescription = (text: string, fallback: string): string => {
  const characters = [...text.replaceAll(/\s+/gu, ' ').trim()];
  if (characters.length === 0) return fallback;
  return characters.length <= DESCRIPTION_MAX_CHARACTERS
    ? characters.join('')
    : `${characters.slice(0, DESCRIPTION_MAX_CHARACTERS - 1).join('').trimEnd()}…`;
};

export const storefrontLinkPreview = (preview: StorefrontLinkPreview, storefront: StorefrontAddress): StorefrontPageTags => ({
  title: preview.title,
  description: preview.description,
  canonicalUrl: `${storefront.origin}${preview.path}`,
  imageUrl: preview.imagePath === null ? null : `${storefront.origin}${preview.imagePath}`,
  structuredData: null,
});

const decimalAmount = (amountCents: number): string => (amountCents / 100).toFixed(2);

const intervalUnitCode = (interval: PriceInterval): string => {
  switch (interval) {
    case 'day': return 'DAY';
    case 'week': return 'WEE';
    case 'month': return 'MON';
    case 'year': return 'ANN';
  }
};

const recurringPriceSpecification = (price: StorefrontCataloguePrice) => price.interval === null ? undefined : {
  '@type': 'UnitPriceSpecification',
  price: decimalAmount(price.amountCents),
  priceCurrency: price.currency,
  billingIncrement: 1,
  unitCode: intervalUnitCode(price.interval),
};

const productOffer = (product: StorefrontProductPreview, url: string) => {
  const { price } = product;
  const shared = {
    url,
    priceCurrency: price.currency,
    availability: product.stock === 'sold_out' ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock',
    priceSpecification: recurringPriceSpecification(price),
  };
  return price.from
    ? { '@type': 'AggregateOffer', lowPrice: decimalAmount(price.amountCents), ...shared }
    : { '@type': 'Offer', price: decimalAmount(price.amountCents), ...shared };
};

export const storefrontProductTags = (product: StorefrontProductPreview, storefront: StorefrontAddress): StorefrontPageTags => {
  const path = storefrontProductPath(product.slug);
  const url = `${storefront.origin}${path}`;
  const preview = storefrontLinkPreview({ path, title: product.title, description: product.description, imagePath: product.imagePath }, storefront);
  return {
    ...preview,
    structuredData: {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: product.title,
      description: product.description,
      url,
      image: preview.imageUrl ?? undefined,
      offers: productOffer(product, url),
    },
  };
};
