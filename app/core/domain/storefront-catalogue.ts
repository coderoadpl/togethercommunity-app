import { z } from 'zod';

import { priceIntervalSchema, priceKindSchema, type PriceInterval, type PriceKind } from './commerce.js';

export const storefrontCatalogueSourceSchema = z.array(z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  coverUrl: z.string().nullable(),
  priceCents: z.number(),
  currency: z.string(),
  prices: z.array(z.object({
    kind: priceKindSchema,
    interval: priceIntervalSchema.nullable(),
    amountCents: z.number(),
    currency: z.string(),
  })),
  stock: z.object({ soldOut: z.boolean(), low: z.boolean() }),
  variants: z.array(z.object({ productId: z.string(), soldOut: z.boolean() })),
}));

type SourceProduct = z.output<typeof storefrontCatalogueSourceSchema>[number];
type SourcePrice = SourceProduct['prices'][number];

export type StorefrontStockState = 'available' | 'low' | 'sold_out';

export interface StorefrontCataloguePrice {
  kind: PriceKind;
  interval: PriceInterval | null;
  amountCents: number;
  currency: string;
  from: boolean;
}

export interface StorefrontCatalogueProduct {
  id: string;
  slug: string;
  title: string;
  coverUrl: string | null;
  price: StorefrontCataloguePrice;
  stock: StorefrontStockState;
}

type PricedProduct = Pick<SourceProduct, 'priceCents' | 'currency' | 'prices'>;

const basePrice = (product: PricedProduct): SourcePrice =>
  ({ kind: 'one_time', interval: null, amountCents: product.priceCents, currency: product.currency });

export const storefrontLeadPrice = (product: PricedProduct): SourcePrice =>
  product.prices.find((price) => price.kind === 'one_time' && price.currency === product.currency)
    ?? product.prices[0]
    ?? basePrice(product);

const comparablePrices = (product: PricedProduct, lead: SourcePrice): number[] =>
  (product.prices.length === 0 ? [basePrice(product)] : product.prices)
    .filter((price) => price.kind === lead.kind && price.interval === lead.interval && price.currency === lead.currency)
    .map((price) => price.amountCents);

const cataloguePrice = (product: SourceProduct, products: readonly SourceProduct[]): StorefrontCataloguePrice => {
  const lead = storefrontLeadPrice(product);
  const variantIds = new Set(product.variants.map((variant) => variant.productId));
  const amounts = [product, ...products.filter((candidate) => candidate.id !== product.id && variantIds.has(candidate.id))]
    .flatMap((candidate) => comparablePrices(candidate, lead));
  const lowest = Math.min(...amounts);
  return { ...lead, amountCents: lowest, from: amounts.some((amount) => amount !== lowest) };
};

const catalogueStock = (product: SourceProduct): StorefrontStockState => {
  if (product.stock.soldOut) return product.variants.every((variant) => variant.soldOut) ? 'sold_out' : 'available';
  return product.stock.low ? 'low' : 'available';
};

export const storefrontCatalogueProducts = (
  products: z.output<typeof storefrontCatalogueSourceSchema>,
): StorefrontCatalogueProduct[] => products.map((product) => ({
  id: product.id,
  slug: product.slug,
  title: product.title,
  coverUrl: product.coverUrl,
  price: cataloguePrice(product, products),
  stock: catalogueStock(product),
}));
