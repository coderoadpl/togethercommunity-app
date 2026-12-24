import type { z } from 'zod';

import { cartCurrencies, hostedCartAddress, resolveSellableOneTimePrice } from './checkout-cart.js';
import { STOREFRONT_CART_PATH, type StorefrontCartLine } from './storefront-cart-lines.js';
import { storefrontOfferTerms } from './storefront-live-offer.js';
import { cartHandoffTakes, storefrontProductSourceSchema } from './storefront-product.js';

export const storefrontCartSourceSchema = storefrontProductSourceSchema.pick({
  id: true,
  slug: true,
  title: true,
  type: true,
  currency: true,
  prices: true,
  vatRate: true,
  personalization: true,
  stock: true,
  maxQuantity: true,
}).array();

type SourceProduct = z.output<typeof storefrontCartSourceSchema>[number];

interface StorefrontCartMoney {
  amountCents: number;
  currency: string;
}

export type StorefrontCartItem = StorefrontCartLine & { offerTerms: string } & (
  | { state: 'missing' }
  | { state: 'unavailable' | 'sold_out'; slug: string; title: string }
  | { state: 'ready' | 'above_maximum'; slug: string; title: string; maxQuantity: number; unitPrice: StorefrontCartMoney }
);

export interface StorefrontCart {
  items: StorefrontCartItem[];
  handoff:
    | { kind: 'open'; address: string; total: StorefrontCartMoney }
    | { kind: 'blocked'; reason: 'lines' | 'currencies' }
    | null;
}

export const STOREFRONT_CART_HOST_PARAM = 'host';

// The checkout returns buyers only to the workspace's resolved Storefront origin, while the cart is stored on the origin the buyer shopped on.
const cartReturnAddress = (storefrontOrigin: string, cartOrigin: string): string => {
  const address = `${storefrontOrigin}${STOREFRONT_CART_PATH}`;
  if (cartOrigin === storefrontOrigin) return address;
  return `${address}?${new URLSearchParams({ [STOREFRONT_CART_HOST_PARAM]: new URL(cartOrigin).hostname }).toString()}`;
};

const cartItem = (line: StorefrontCartLine, product: SourceProduct | undefined): StorefrontCartItem => {
  if (product === undefined) return { ...line, offerTerms: '', state: 'missing' };
  const { quantity } = line;
  const offered = { ...line, offerTerms: storefrontOfferTerms(product) };
  const { slug, title, maxQuantity } = product;
  const price = resolveSellableOneTimePrice(product.prices, undefined, product.currency);
  if (!cartHandoffTakes(product) || price.kind !== 'selected') return { ...offered, state: 'unavailable', slug, title };
  if (product.stock.soldOut || maxQuantity < 1) return { ...offered, state: 'sold_out', slug, title };
  const { amountCents, currency } = price.price;
  return { ...offered, state: quantity > maxQuantity ? 'above_maximum' : 'ready', slug, title, maxQuantity, unitPrice: { amountCents, currency } };
};

export const storefrontCart = (input: {
  lines: readonly StorefrontCartLine[];
  products: readonly SourceProduct[];
  checkoutOrigin: string;
  storefrontOrigin: string;
  cartOrigin: string;
}): StorefrontCart => {
  const { lines, products, checkoutOrigin, storefrontOrigin, cartOrigin } = input;
  const items = lines.map((line) => cartItem(line, products.find((product) => product.id === line.productId)));
  if (items.length === 0) return { items, handoff: null };
  const payable = items.flatMap((item) => item.state === 'ready' ? [{ quantity: item.quantity, ...item.unitPrice }] : []);
  if (payable.length < items.length) return { items, handoff: { kind: 'blocked', reason: 'lines' } };
  const [currency, ...otherCurrencies] = cartCurrencies(payable);
  if (currency === undefined || otherCurrencies.length > 0) return { items, handoff: { kind: 'blocked', reason: 'currencies' } };
  return {
    items,
    handoff: {
      kind: 'open',
      address: hostedCartAddress({ checkoutOrigin, lines, returnAddress: cartReturnAddress(storefrontOrigin, cartOrigin) }),
      total: { amountCents: payable.reduce((sum, item) => sum + item.amountCents * item.quantity, 0), currency },
    },
  };
};
