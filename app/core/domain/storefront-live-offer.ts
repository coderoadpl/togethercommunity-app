import type { PriceInterval, PriceKind } from './commerce.js';
import { PRODUCT_ID } from './storefront-cart-lines.js';

export type StorefrontStockState = 'available' | 'low' | 'sold_out';

export interface StorefrontPriceTerms {
  kind: PriceKind;
  interval: PriceInterval | null;
  amountCents: number;
  currency: string;
}

interface PricedProduct {
  priceCents: number;
  currency: string;
  prices: readonly StorefrontPriceTerms[];
}

export interface StorefrontAvailability {
  stock: StorefrontStockState;
  maxQuantity: number;
}

export interface StorefrontLiveVariant {
  slug: string;
  label: string;
  soldOut: boolean;
  current: boolean;
}

export interface StorefrontLiveOffer extends StorefrontAvailability {
  productId: string;
  singlePiece: boolean;
  prices: StorefrontPriceTerms[];
  variants: StorefrontLiveVariant[];
}

export interface StorefrontCartTerms {
  type: string;
  vatRate?: unknown;
  personalization: object | null;
}

export interface StorefrontOfferedProduct extends PricedProduct, StorefrontCartTerms {
  id: string;
  stock: { soldOut: boolean; low: boolean };
  maxQuantity: number;
  variants: { slug: string; soldOut: boolean }[];
}

export type StorefrontOfferAnswer =
  | { kind: 'unreadable' }
  | { kind: 'not_offered' }
  | { kind: 'offered'; product: StorefrontOfferedProduct };

export interface StorefrontCorrections {
  prices: StorefrontPriceTerms[] | null;
  availability: StorefrontAvailability | null;
  variants: { position: number; variant: StorefrontLiveVariant }[];
}

export type StorefrontHandoffRefusal = 'unavailable' | 'above_limit';

const PRICE_KINDS: Record<PriceKind, true> = { one_time: true, recurring: true };
const PRICE_INTERVALS: Record<PriceInterval, true> = { day: true, week: true, month: true, year: true };
const STOCK_STATES: Record<StorefrontStockState, true> = { available: true, low: true, sold_out: true };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isKeyOf = <Key extends string>(keys: Record<Key, true>, value: unknown): value is Key =>
  typeof value === 'string' && Object.hasOwn(keys, value);

const isListOf = <Item>(value: unknown, isItem: (item: unknown) => item is Item): value is Item[] =>
  Array.isArray(value) && value.every(isItem);

const isWholeNumber = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

const isCurrency = (value: unknown): value is string => typeof value === 'string' && /^[A-Z]{3}$/u.test(value);

const isPrice = (value: unknown): value is StorefrontPriceTerms => isRecord(value)
  && isKeyOf(PRICE_KINDS, value.kind)
  && (value.interval === null || isKeyOf(PRICE_INTERVALS, value.interval))
  && isWholeNumber(value.amountCents)
  && isCurrency(value.currency);

const isOfferedVariant = (value: unknown): value is { slug: string; soldOut: boolean } => isRecord(value)
  && typeof value.slug === 'string'
  && typeof value.soldOut === 'boolean';

const isLiveVariant = (value: unknown): value is StorefrontLiveVariant => isRecord(value)
  && typeof value.label === 'string'
  && typeof value.current === 'boolean'
  && isOfferedVariant(value);

const isOfferedProduct = (value: unknown): value is StorefrontOfferedProduct => isRecord(value)
  && typeof value.id === 'string'
  && typeof value.type === 'string'
  && (value.personalization === null || isRecord(value.personalization))
  && isWholeNumber(value.priceCents)
  && isCurrency(value.currency)
  && isListOf(value.prices, isPrice)
  && isRecord(value.stock)
  && typeof value.stock.soldOut === 'boolean'
  && typeof value.stock.low === 'boolean'
  && isWholeNumber(value.maxQuantity)
  && isListOf(value.variants, isOfferedVariant);

export const isStorefrontLiveOffer = (value: unknown): value is StorefrontLiveOffer => isRecord(value)
  && typeof value.productId === 'string'
  && typeof value.singlePiece === 'boolean'
  && isListOf(value.prices, isPrice)
  && isKeyOf(STOCK_STATES, value.stock)
  && isWholeNumber(value.maxQuantity)
  && isListOf(value.variants, isLiveVariant);

const basePrice = (product: PricedProduct): StorefrontPriceTerms =>
  ({ kind: 'one_time', interval: null, amountCents: product.priceCents, currency: product.currency });

export const storefrontLeadPrice = (product: PricedProduct): StorefrontPriceTerms =>
  product.prices.find((price) => price.kind === 'one_time' && price.currency === product.currency)
    ?? product.prices[0]
    ?? basePrice(product);

export const storefrontPrices = (product: PricedProduct): [StorefrontPriceTerms, ...StorefrontPriceTerms[]] => {
  const lead = storefrontLeadPrice(product);
  return [lead, ...product.prices.filter((price) => price !== lead)];
};

export const storefrontAvailability = (
  product: Pick<StorefrontOfferedProduct, 'stock' | 'maxQuantity'>,
  singlePiece: boolean,
): StorefrontAvailability => {
  const maxQuantity = singlePiece ? Math.min(product.maxQuantity, 1) : product.maxQuantity;
  if (product.stock.soldOut || maxQuantity < 1) return { stock: 'sold_out', maxQuantity: 0 };
  return { stock: product.stock.low ? 'low' : 'available', maxQuantity };
};

const cartTakesTerms = ({ type, vatRate, personalization }: StorefrontCartTerms): boolean =>
  type !== 'membership' && personalization === null && vatRate != null;

const hasCartPrice = ({ prices, currency }: Pick<PricedProduct, 'prices' | 'currency'>): boolean => {
  const oneTime = prices.filter(({ kind }) => kind === 'one_time');
  return oneTime.length === 1 || oneTime.filter((price) => price.currency === currency).length === 1;
};

export const cartTakesOffer = (product: StorefrontCartTerms & Pick<StorefrontOfferedProduct, 'id' | 'prices' | 'currency'>): boolean =>
  cartTakesTerms(product) && PRODUCT_ID.test(product.id) && hasCartPrice(product);

export const storefrontOfferTerms = (product: Omit<StorefrontOfferedProduct, 'id' | 'priceCents' | 'variants'>): string => {
  const prices = product.prices.map(({ kind, interval, amountCents, currency }) => `${kind}.${interval ?? ''}.${String(amountCents)}.${currency}`);
  return [String(storefrontAvailability(product, false).maxQuantity), String(cartTakesTerms(product)), product.currency, ...prices.sort()].join('~');
};

export const storefrontOfferAddress = (productId: string): string => `/api/public/offer?productRef=${encodeURIComponent(productId)}`;

export const readStorefrontOffer = (answer: unknown, productId: string): StorefrontOfferAnswer => {
  if (!isRecord(answer) || !isRecord(answer.data) || !Array.isArray(answer.data.products)) return { kind: 'unreadable' };
  const products: unknown[] = answer.data.products;
  const product = products.find((candidate) => isRecord(candidate) && candidate.id === productId);
  if (product === undefined) return { kind: 'not_offered' };
  return isOfferedProduct(product) ? { kind: 'offered', product } : { kind: 'unreadable' };
};

const variantSoldOut = (variant: StorefrontLiveVariant, product: StorefrontOfferedProduct, stock: StorefrontStockState): boolean =>
  variant.current ? stock === 'sold_out' : product.variants.find(({ slug }) => slug === variant.slug)?.soldOut ?? true;

export const freshStorefrontOffer = (shown: StorefrontLiveOffer, answer: StorefrontOfferAnswer): StorefrontLiveOffer => {
  if (answer.kind === 'unreadable') return shown;
  if (answer.kind === 'not_offered') {
    return {
      ...shown,
      stock: 'sold_out',
      maxQuantity: 0,
      variants: shown.variants.map((variant) => variant.current ? { ...variant, soldOut: true } : variant),
    };
  }
  const { product } = answer;
  const singlePiece = !cartTakesOffer(product);
  const availability = storefrontAvailability(product, singlePiece);
  return {
    ...shown,
    singlePiece,
    ...availability,
    prices: storefrontPrices(product),
    variants: shown.variants.map((variant) => ({ ...variant, soldOut: variantSoldOut(variant, product, availability.stock) })),
  };
};

const samePrices = (one: readonly StorefrontPriceTerms[], other: readonly StorefrontPriceTerms[]): boolean =>
  one.length === other.length && one.every((price, position) => {
    const counterpart = other[position];
    return counterpart !== undefined && price.kind === counterpart.kind && price.interval === counterpart.interval
      && price.amountCents === counterpart.amountCents && price.currency === counterpart.currency;
  });

export const storefrontCorrections = (shown: StorefrontLiveOffer, fresh: StorefrontLiveOffer): StorefrontCorrections => ({
  prices: samePrices(shown.prices, fresh.prices) ? null : fresh.prices,
  availability: shown.stock === fresh.stock && shown.maxQuantity === fresh.maxQuantity
    ? null
    : { stock: fresh.stock, maxQuantity: fresh.maxQuantity },
  variants: fresh.variants.flatMap((variant, position) => shown.variants[position]?.soldOut === variant.soldOut ? [] : [{ position, variant }]),
});

export const storefrontHandoffRefusal = (offer: StorefrontAvailability, quantity: number): StorefrontHandoffRefusal | null => {
  if (offer.stock === 'sold_out') return 'unavailable';
  return quantity > offer.maxQuantity ? 'above_limit' : null;
};
