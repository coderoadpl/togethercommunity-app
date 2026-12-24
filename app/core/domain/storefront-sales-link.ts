import { z } from 'zod';

import { distinctProductChoiceExists, formatSalesLinkVariantParam, SALES_LINK_VARIANT_PARAM, type SalesLinkVariantSelection } from './sales-link-variants.js';
import type { StorefrontCataloguePrice, StorefrontStockState } from './storefront-catalogue.js';

export const storefrontSalesLinkSourceSchema = z.object({
  salesLink: z.object({ slug: z.string(), heading: z.string(), description: z.string(), coverUrl: z.string().nullable() }),
  descriptionHtml: z.string(),
  lines: z.array(z.object({
    baseProductId: z.string(),
    productId: z.string(),
    coverUrl: z.string().nullable(),
    maxQuantity: z.number(),
    variants: z.array(z.object({ productId: z.string(), soldOut: z.boolean() })),
  })),
  currency: z.string(),
  totalCents: z.number(),
  soldOut: z.boolean(),
});

type SalesLinkSource = z.output<typeof storefrontSalesLinkSourceSchema>;
type SalesLinkLine = SalesLinkSource['lines'][number];

export interface StorefrontSalesLink {
  slug: string;
  heading: string;
  descriptionHtml: string;
  descriptionText: string;
  coverUrl: string | null;
  price: StorefrontCataloguePrice;
  stock: Exclude<StorefrontStockState, 'low'>;
  selections: SalesLinkVariantSelection[];
}

const appliedSelections = (source: SalesLinkSource, requested: readonly SalesLinkVariantSelection[]): SalesLinkVariantSelection[] =>
  source.lines
    .map((line) => ({ productId: line.baseProductId, variantProductId: line.productId }))
    .filter((applied) => requested.some((selection) =>
      selection.productId === applied.productId && selection.variantProductId === applied.variantProductId));

const inStockChoices = (line: SalesLinkLine): string[] => {
  if (line.variants.length === 0) return line.maxQuantity > 0 ? [line.productId] : [];
  return line.variants.filter((variant) => !variant.soldOut).map((variant) => variant.productId);
};

const purchasable = (source: SalesLinkSource, selections: readonly SalesLinkVariantSelection[]): boolean =>
  selections.length > 0 ? !source.soldOut : distinctProductChoiceExists(source.lines.map(inStockChoices));

const onlyLineCover = (source: SalesLinkSource): string | null =>
  source.lines.length === 1 ? source.lines[0]?.coverUrl ?? null : null;

export const storefrontSalesLink = (
  source: SalesLinkSource,
  descriptionText: string,
  requestedSelections: readonly SalesLinkVariantSelection[],
): StorefrontSalesLink => {
  const selections = appliedSelections(source, requestedSelections);
  return {
    slug: source.salesLink.slug,
    heading: source.salesLink.heading,
    descriptionHtml: source.descriptionHtml,
    descriptionText,
    coverUrl: source.salesLink.coverUrl ?? onlyLineCover(source),
    price: { kind: 'one_time', interval: null, amountCents: source.totalCents, currency: source.currency, from: false },
    stock: purchasable(source, selections) ? 'available' : 'sold_out',
    selections,
  };
};

export const storefrontCheckoutUrl = (input: {
  checkoutOrigin: string;
  pageUrl: string;
  salesLinkPath: string;
  query: URLSearchParams;
  selections: readonly SalesLinkVariantSelection[];
}): string => {
  const query = new URLSearchParams(input.query);
  const returnUrl = new URL(input.pageUrl);
  const currency = query.get('currency');
  if (currency !== null) returnUrl.searchParams.set('currency', currency);
  query.delete('status');
  query.delete(SALES_LINK_VARIANT_PARAM);
  for (const selection of input.selections) query.append(SALES_LINK_VARIANT_PARAM, formatSalesLinkVariantParam(selection));
  query.set('return', returnUrl.toString());
  return `${input.checkoutOrigin}${input.salesLinkPath}?${query}`;
};
