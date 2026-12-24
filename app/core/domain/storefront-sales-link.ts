import { z } from 'zod';

import type { StorefrontCataloguePrice, StorefrontStockState } from './storefront-catalogue.js';

export const storefrontSalesLinkSourceSchema = z.object({
  salesLink: z.object({ slug: z.string(), heading: z.string(), description: z.string(), coverUrl: z.string().nullable() }),
  descriptionHtml: z.string(),
  lines: z.array(z.object({
    coverUrl: z.string().nullable(),
    maxQuantity: z.number(),
    variants: z.array(z.object({ soldOut: z.boolean() })),
  })),
  currency: z.string(),
  totalCents: z.number(),
  soldOut: z.boolean(),
});

type SalesLinkSource = z.output<typeof storefrontSalesLinkSourceSchema>;

export interface StorefrontSalesLink {
  slug: string;
  heading: string;
  descriptionHtml: string;
  descriptionText: string;
  coverUrl: string | null;
  price: StorefrontCataloguePrice;
  stock: Exclude<StorefrontStockState, 'low'>;
}

const purchasableInSomeVariant = (source: SalesLinkSource): boolean =>
  source.lines.every((line) => line.maxQuantity > 0 || line.variants.some((variant) => !variant.soldOut));

const purchasableAfterVariantChoice = (source: SalesLinkSource): boolean =>
  source.lines.some((line) => line.variants.length >= 2) && purchasableInSomeVariant(source);

const onlyLineCover = (source: SalesLinkSource): string | null =>
  source.lines.length === 1 ? source.lines[0]?.coverUrl ?? null : null;

export const storefrontSalesLink = (source: SalesLinkSource, descriptionText: string): StorefrontSalesLink => ({
  slug: source.salesLink.slug,
  heading: source.salesLink.heading,
  descriptionHtml: source.descriptionHtml,
  descriptionText,
  coverUrl: source.salesLink.coverUrl ?? onlyLineCover(source),
  price: { kind: 'one_time', interval: null, amountCents: source.totalCents, currency: source.currency, from: false },
  stock: !source.soldOut || purchasableAfterVariantChoice(source) ? 'available' : 'sold_out',
});

export const storefrontCheckoutUrl = (input: {
  checkoutOrigin: string;
  pageUrl: string;
  salesLinkPath: string;
  query: URLSearchParams;
}): string => {
  const query = new URLSearchParams(input.query);
  const returnUrl = new URL(input.pageUrl);
  const currency = query.get('currency');
  if (currency !== null) returnUrl.searchParams.set('currency', currency);
  query.delete('status');
  query.set('return', returnUrl.toString());
  return `${input.checkoutOrigin}${input.salesLinkPath}?${query}`;
};
