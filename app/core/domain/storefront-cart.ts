import type { z } from 'zod';

import { cartCurrencies, hostedCartAddress, resolveSellableOneTimePrice } from './checkout-cart.js';
import { STOREFRONT_CART_HANDOFF_PARAM, STOREFRONT_CART_PATH, type StorefrontCartLine } from './storefront-cart-lines.js';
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

export type StorefrontCartItem = StorefrontCartLine & (
  | { state: 'missing' }
  | { state: 'unavailable' | 'sold_out'; slug: string; title: string }
  | { state: 'ready' | 'above_maximum'; slug: string; title: string; maxQuantity: number; unitPrice: StorefrontCartMoney }
);

export interface StorefrontCart {
  items: StorefrontCartItem[];
  handoff:
    | { kind: 'open'; id: string; address: string; total: StorefrontCartMoney }
    | { kind: 'blocked'; reason: 'lines' | 'currencies' }
    | null;
}

export const STOREFRONT_CART_HOST_PARAM = 'host';

// An alias or platform host that serves the storefront is not by itself an accepted checkout return origin, while the cart is stored on the origin the buyer shopped on.
const cartReturnAddress = (input: { storefrontOrigin: string; cartOrigin: string; handoffId: string }): string => {
  const { storefrontOrigin, cartOrigin, handoffId } = input;
  const params = new URLSearchParams({
    ...(cartOrigin === storefrontOrigin ? {} : { [STOREFRONT_CART_HOST_PARAM]: new URL(cartOrigin).hostname }),
    [STOREFRONT_CART_HANDOFF_PARAM]: handoffId,
  });
  return `${storefrontOrigin}${STOREFRONT_CART_PATH}?${params.toString()}`;
};

const cartItem = (line: StorefrontCartLine, product: SourceProduct | undefined): StorefrontCartItem => {
  const { productId, quantity } = line;
  if (product === undefined) return { productId, quantity, state: 'missing' };
  const { slug, title, maxQuantity } = product;
  const price = resolveSellableOneTimePrice(product.prices, undefined, product.currency);
  if (!cartHandoffTakes(product) || price.kind !== 'selected') return { productId, quantity, state: 'unavailable', slug, title };
  if (product.stock.soldOut || maxQuantity < 1) return { productId, quantity, state: 'sold_out', slug, title };
  const { amountCents, currency } = price.price;
  return { productId, quantity, state: quantity > maxQuantity ? 'above_maximum' : 'ready', slug, title, maxQuantity, unitPrice: { amountCents, currency } };
};

export const storefrontCart = (input: {
  lines: readonly StorefrontCartLine[];
  products: readonly SourceProduct[];
  checkoutOrigin: string;
  storefrontOrigin: string;
  cartOrigin: string;
  handoffId: string;
}): StorefrontCart => {
  const { lines, products, checkoutOrigin, handoffId } = input;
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
      id: handoffId,
      address: hostedCartAddress({ checkoutOrigin, lines, returnAddress: cartReturnAddress(input) }),
      total: { amountCents: payable.reduce((sum, item) => sum + item.amountCents * item.quantity, 0), currency },
    },
  };
};
