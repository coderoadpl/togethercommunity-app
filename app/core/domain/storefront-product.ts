import { z } from 'zod';

import { formatCartLinesParam, hostedCartAddress, parseCartLinesParam, resolveSellableOneTimePrice } from './checkout-cart.js';
import { CHECKOUT_RETURN_PARAM } from './checkout-return.js';
import { priceIntervalSchema, priceKindSchema } from './commerce.js';
import { publicProductComplianceSchema, publicProductVariantSchema, shownResponsiblePerson, type ResponsiblePerson } from './product-compliance.js';
import { productVatRateSchema, type ProductVatRate } from './product-vat.js';
import { productTypeSchema, type ProductImage } from './product.js';
import { deliveryMethodSchema, publicShippingRateSchema } from './shipping.js';
import type { StorefrontCataloguePrice } from './storefront-catalogue.js';
import { storefrontAvailability, storefrontPrices, type StorefrontLiveOffer, type StorefrontLiveVariant, type StorefrontStockState } from './storefront-live-offer.js';
import { storefrontProductPath } from './surface-path.js';

const complianceSourceSchema = publicProductComplianceSchema.pick({
  manufacturerName: true,
  manufacturerAddress: true,
  manufacturerEmail: true,
  manufacturerOutsideEu: true,
  responsiblePersonName: true,
  responsiblePersonAddress: true,
  responsiblePersonEmail: true,
  modelIdentifier: true,
  batchIdentifier: true,
  safetyWarningsHtml: true,
  instructionsUrl: true,
}).strip();

export const storefrontProductSourceSchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  type: productTypeSchema,
  deliveryMethod: deliveryMethodSchema,
  coverUrl: z.string().nullable(),
  images: z.array(z.object({ url: z.string(), alt: z.string() })),
  priceCents: z.number(),
  currency: z.string(),
  prices: z.array(z.object({
    kind: priceKindSchema,
    interval: priceIntervalSchema.nullable(),
    amountCents: z.number(),
    currency: z.string(),
  })),
  vatRate: productVatRateSchema.nullish(),
  vatExemptionBasis: z.string().nullish(),
  compliance: complianceSourceSchema.nullable(),
  personalization: z.object({ label: z.string() }).nullable(),
  variants: z.array(publicProductVariantSchema.pick({ productId: true, slug: true, label: true, soldOut: true })),
  stock: z.object({ soldOut: z.boolean(), low: z.boolean() }),
  maxQuantity: z.number().int().min(0),
});

export const storefrontDeliverySourceSchema = z.array(publicShippingRateSchema.pick({
  label: true,
  amountCents: true,
  freeFromCents: true,
  deliveryEstimateDays: true,
}));

type SourceProduct = z.output<typeof storefrontProductSourceSchema>;
type SourceRates = z.output<typeof storefrontDeliverySourceSchema>;

export interface StorefrontDeliveryRate {
  label: string;
  amountCents: number;
  freeFromCents: number | null;
  currency: string;
  estimateDays: { min: number; max: number } | null;
}

export type StorefrontDelivery =
  | { kind: 'online' | 'pickup' }
  | { kind: 'shipping'; rates: StorefrontDeliveryRate[] };

export interface StorefrontProductSafety {
  manufacturer: ResponsiblePerson;
  responsiblePerson: ResponsiblePerson | null;
  model: string;
  batch: string | null;
  warningsHtml: string;
  instructionsUrl: string | null;
}

export interface StorefrontProduct {
  id: string;
  slug: string;
  title: string;
  descriptionHtml: string;
  descriptionText: string;
  images: ProductImage[];
  price: StorefrontCataloguePrice;
  otherPrices: StorefrontCataloguePrice[];
  vat: { rate: ProductVatRate; exemptionBasis: string | null } | null;
  delivery: StorefrontDelivery;
  safety: StorefrontProductSafety | null;
  variants: StorefrontLiveVariant[];
  stock: StorefrontStockState;
  maxQuantity: number;
  singlePiece: boolean;
  cartable: boolean;
}

export const storefrontGallery = (product: { coverUrl: string | null; images: readonly ProductImage[] }): ProductImage[] => {
  const { coverUrl, images } = product;
  const cover = coverUrl === null ? [] : [images.find((image) => image.url === coverUrl) ?? { url: coverUrl, alt: '' }];
  return [...cover, ...images].filter((image, index, all) => all.findIndex((candidate) => candidate.url === image.url) === index);
};

export const cartHandoffTakes = (product: Pick<SourceProduct, 'id' | 'type' | 'currency' | 'prices' | 'personalization' | 'vatRate'>): boolean =>
  product.type !== 'membership'
  && product.personalization === null
  && product.vatRate != null
  && parseCartLinesParam(formatCartLinesParam([{ productId: product.id, quantity: 1 }])) !== null
  && resolveSellableOneTimePrice(product.prices, undefined, product.currency).kind === 'selected';

const delivery = (product: SourceProduct, rates: SourceRates, currency: string): StorefrontDelivery => {
  if (product.type !== 'physical') return { kind: 'online' };
  if (product.deliveryMethod === 'pickup') return { kind: 'pickup' };
  return {
    kind: 'shipping',
    rates: rates.map((rate) => ({
      label: rate.label,
      amountCents: rate.amountCents,
      freeFromCents: rate.freeFromCents ?? null,
      currency,
      estimateDays: rate.deliveryEstimateDays ?? null,
    })),
  };
};

const safety = (compliance: SourceProduct['compliance']): StorefrontProductSafety | null => compliance === null ? null : {
  manufacturer: { name: compliance.manufacturerName, address: compliance.manufacturerAddress, email: compliance.manufacturerEmail },
  responsiblePerson: shownResponsiblePerson(compliance),
  model: compliance.modelIdentifier,
  batch: compliance.batchIdentifier ?? null,
  warningsHtml: compliance.safetyWarningsHtml,
  instructionsUrl: compliance.instructionsUrl ?? null,
};

export const storefrontProduct = (
  product: SourceProduct,
  rates: SourceRates,
  description: Pick<StorefrontProduct, 'descriptionHtml' | 'descriptionText'>,
): StorefrontProduct => {
  const [lead, ...otherPrices] = storefrontPrices(product);
  const singlePiece = !cartHandoffTakes(product);
  const availability = storefrontAvailability(product, singlePiece);
  return {
    id: product.id,
    slug: product.slug,
    title: product.title,
    descriptionHtml: description.descriptionHtml,
    descriptionText: description.descriptionText,
    images: storefrontGallery(product),
    price: { ...lead, from: false },
    otherPrices: otherPrices.map((price) => ({ ...price, from: false })),
    vat: product.vatRate == null ? null : { rate: product.vatRate, exemptionBasis: product.vatExemptionBasis ?? null },
    delivery: delivery(product, rates, lead.currency),
    safety: safety(product.compliance),
    variants: product.variants.length < 2 ? [] : product.variants.map(({ productId, slug, label, soldOut }) => ({
      slug, label, soldOut, current: productId === product.id,
    })),
    ...availability,
    singlePiece,
    cartable: availability.maxQuantity > 0 && !singlePiece,
  };
};

const priceTerms = ({ kind, interval, amountCents, currency }: StorefrontCataloguePrice) => ({ kind, interval, amountCents, currency });

export const storefrontShownOffer = (product: StorefrontProduct): StorefrontLiveOffer => ({
  productId: product.id,
  singlePiece: product.singlePiece,
  prices: [product.price, ...product.otherPrices].map(priceTerms),
  stock: product.stock,
  maxQuantity: product.maxQuantity,
  variants: product.variants,
});

const wholeNumber = (value: string): number | null => /^[0-9]+$/u.test(value) ? Number(value) : null;

export const storefrontQuantity = (value: string | null, maxQuantity: number): number => {
  const requested = value === null ? 1 : wholeNumber(value) ?? 1;
  return Math.min(Math.max(requested, 1), Math.max(maxQuantity, 1));
};

export type StorefrontQuantityRefusal = 'above_limit' | 'invalid';

export const storefrontQuantityRefusal = (value: string | null, maxQuantity: number): StorefrontQuantityRefusal | null => {
  if (value === null || value === String(storefrontQuantity(value, maxQuantity))) return null;
  return (wholeNumber(value) ?? 0) > maxQuantity ? 'above_limit' : 'invalid';
};

// The single-product checkout always sells one piece, so a larger quantity goes through the hosted cart, the only checkout address that reads one.
export const storefrontCheckoutAddress = (input: {
  checkoutOrigin: string;
  storefrontOrigin: string;
  product: Pick<StorefrontProduct, 'id' | 'slug'>;
  quantity: number;
}): string => {
  const { checkoutOrigin, storefrontOrigin, product, quantity } = input;
  const returnAddress = `${storefrontOrigin}${storefrontProductPath(product.slug)}`;
  if (quantity === 1) {
    return `${checkoutOrigin}/checkout/${encodeURIComponent(product.id)}?${new URLSearchParams({ [CHECKOUT_RETURN_PARAM]: returnAddress }).toString()}`;
  }
  return hostedCartAddress({ checkoutOrigin, lines: [{ productId: product.id, quantity }], returnAddress });
};
