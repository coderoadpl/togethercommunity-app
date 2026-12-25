import { z } from 'zod';

import { CART_LINES_PARAM, CART_LINE_SEPARATOR, CART_MAX_LINES, CART_MAX_UNITS, CART_PHYSICAL_LINE_MAX_QUANTITY, cartUnitCount, formatCartLinesParam } from './cart-lines.js';
import { CHECKOUT_RETURN_PARAM } from './checkout-return.js';
import type { PriceKind } from './commerce.js';
import type { ProductType } from './product.js';

export { CART_LINES_PARAM, CART_MAX_LINES, CART_MAX_UNITS, CART_PHYSICAL_LINE_MAX_QUANTITY, formatCartLinesParam } from './cart-lines.js';

// A 36-minute stock hold on 99 pieces would let one abandoned cart lock a whole stock; lifted when holds stop.
export const CART_LINE_MAX_QUANTITY_WITH_HOLD = 10;
export const SINGLE_CHECKOUT_LINE_QUANTITY = 1;

const cartLineSchema = z.object({
  productId: z.string().uuid(),
  priceId: z.string().min(1).optional(),
  quantity: z.number().int().min(1).max(CART_PHYSICAL_LINE_MAX_QUANTITY),
}).strict();

export type CartLine = z.infer<typeof cartLineSchema>;

export const cartLinesSchema = z.array(cartLineSchema).min(1).max(CART_MAX_LINES).superRefine((lines, context) => {
  if (new Set(lines.map((line) => line.productId)).size !== lines.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Each product may appear in one cart line only' });
  }
  if (cartUnitCount(lines) > CART_MAX_UNITS) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: `A cart may hold at most ${String(CART_MAX_UNITS)} units` });
  }
});

export const CART_PRICE_REQUIRED_MESSAGE = 'Every cart product requires exactly one active one-time price';
export const CART_CURRENCY_MISMATCH_MESSAGE = 'Cart products must use the same currency';

interface SellablePriceCandidate {
  kind: PriceKind;
  active?: boolean | undefined;
  imported?: boolean | undefined;
}

export const isSellableOneTimePrice = (price: SellablePriceCandidate): boolean =>
  price.active !== false && price.kind === 'one_time' && price.imported !== true;

export type SellableOneTimePriceResolution<T> =
  | { kind: 'selected'; price: T }
  | { kind: 'missing' }
  | { kind: 'ambiguous' }
  | { kind: 'currency_unavailable' };

export const resolveSellableOneTimePrice = <T extends SellablePriceCandidate & { currency: string }>(
  prices: readonly T[],
  requestedCurrency?: string,
  baseCurrency?: string,
): SellableOneTimePriceResolution<T> => {
  const candidates = prices.filter(isSellableOneTimePrice);
  if (requestedCurrency !== undefined) {
    const matching = candidates.filter((price) => price.currency === requestedCurrency);
    if (matching.length === 1 && matching[0] !== undefined) return { kind: 'selected', price: matching[0] };
    return matching.length === 0 ? { kind: 'currency_unavailable' } : { kind: 'ambiguous' };
  }
  if (candidates.length === 1 && candidates[0] !== undefined) return { kind: 'selected', price: candidates[0] };
  if (candidates.length === 0) return { kind: 'missing' };
  const baseMatches = baseCurrency === undefined ? [] : candidates.filter((price) => price.currency === baseCurrency);
  return baseMatches.length === 1 && baseMatches[0] !== undefined ? { kind: 'selected', price: baseMatches[0] } : { kind: 'ambiguous' };
};

export const singleSellableOneTimePrice = <T extends SellablePriceCandidate>(prices: readonly T[]): T | null => {
  const [price, ...others] = prices.filter(isSellableOneTimePrice);
  return price === undefined || others.length > 0 ? null : price;
};

export const cartCurrencies = (prices: readonly { currency: string }[]): string[] =>
  [...new Set(prices.map((price) => price.currency))];

export const cartLineMaxQuantity = (
  productType: ProductType,
  physicalMaxQuantity: number = CART_LINE_MAX_QUANTITY_WITH_HOLD,
): number => productType === 'physical' ? physicalMaxQuantity : 1;

export const cartLineQuantityError = (
  product: { title: string; type: ProductType },
  quantity: number,
  physicalMaxQuantity: number = CART_LINE_MAX_QUANTITY_WITH_HOLD,
): string | null => {
  const max = cartLineMaxQuantity(product.type, physicalMaxQuantity);
  return quantity <= max ? null : `"${product.title}" can be ordered in a quantity of at most ${String(max)}`;
};

// `/checkout/$productRef` matches a single segment, so no product id or slug can reach a deeper path.
export const HOSTED_CART_PATH = '/checkout/cart/pay';
const cartLineParamPattern = /^([0-9a-f-]{36})\.([1-9][0-9]?)$/iu;

export const parseCartLinesParam = (value: string | null): CartLine[] | null => {
  if (value === null || value.length > 2000) return null;
  const entries = value.split(CART_LINE_SEPARATOR).map((entry) => cartLineParamPattern.exec(entry));
  const lines = entries.flatMap((match) => match?.[1] === undefined || match[2] === undefined
    ? [] : [{ productId: match[1].toLowerCase(), quantity: Number(match[2]) }]);
  if (lines.length !== entries.length) return null;
  const parsed = cartLinesSchema.safeParse(lines);
  return parsed.success ? parsed.data : null;
};

export const hostedCartAddress = (input: {
  checkoutOrigin: string;
  lines: readonly { productId: string; quantity: number }[];
  returnAddress: string;
}): string => {
  const query = new URLSearchParams({ [CART_LINES_PARAM]: formatCartLinesParam(input.lines), [CHECKOUT_RETURN_PARAM]: input.returnAddress });
  return `${input.checkoutOrigin}${HOSTED_CART_PATH}?${query.toString()}`;
};
