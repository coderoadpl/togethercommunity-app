import { CART_LINES_PARAM, CART_MAX_LINES, CART_MAX_UNITS, CART_PHYSICAL_LINE_MAX_QUANTITY, cartUnitCount, formatCartLinesParam } from './cart-lines.js';

export const STOREFRONT_CART_PATH = '/cart';
export const STOREFRONT_CART_HOST_PARAM = 'host';
export const STOREFRONT_CART_STORAGE_KEY = 'storefront-cart';
export const STOREFRONT_CART_HANDOFF_STORAGE_KEY = 'storefront-cart-handoff';
export const STOREFRONT_CART_HANDOFF_MARKER = 'checkout-opened';
const STORED_CART_VERSION = 1;
const PRODUCT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

export interface StorefrontCartLine {
  productId: string;
  quantity: number;
}

export type StorefrontCartRefusal = 'invalid_quantity' | 'line_maximum' | 'line_limit' | 'unit_limit';

export type StorefrontCartChange =
  | { kind: 'changed'; lines: StorefrontCartLine[] }
  | { kind: 'refused'; refusal: StorefrontCartRefusal };

const refused = (refusal: StorefrontCartRefusal): StorefrontCartChange => ({ kind: 'refused', refusal });

const withLine = (lines: readonly StorefrontCartLine[], line: StorefrontCartLine, maxQuantity: number): StorefrontCartChange => {
  const { productId, quantity } = line;
  if (!Number.isInteger(quantity) || quantity < 1 || !PRODUCT_ID.test(productId)) return refused('invalid_quantity');
  if (!(quantity <= Math.min(maxQuantity, CART_PHYSICAL_LINE_MAX_QUANTITY))) return refused('line_maximum');
  const known = lines.some((candidate) => candidate.productId === productId);
  const next = known
    ? lines.map((candidate) => candidate.productId === productId ? { productId, quantity } : candidate)
    : [...lines, { productId, quantity }];
  if (next.length > CART_MAX_LINES) return refused('line_limit');
  return cartUnitCount(next) > CART_MAX_UNITS ? refused('unit_limit') : { kind: 'changed', lines: next };
};

export const addStorefrontCartLine = (
  lines: readonly StorefrontCartLine[],
  added: StorefrontCartLine,
  maxQuantity: number,
): StorefrontCartChange => {
  if (!Number.isInteger(added.quantity) || added.quantity < 1) return refused('invalid_quantity');
  const present = lines.find((line) => line.productId === added.productId)?.quantity ?? 0;
  return withLine(lines, { productId: added.productId, quantity: present + added.quantity }, maxQuantity);
};

export const changeStorefrontCartQuantity = (
  lines: readonly StorefrontCartLine[],
  changed: StorefrontCartLine,
  maxQuantity: number,
): StorefrontCartChange => lines.some((line) => line.productId === changed.productId)
  ? withLine(lines, changed, maxQuantity)
  : { kind: 'changed', lines: [...lines] };

export const removeStorefrontCartLine = (lines: readonly StorefrontCartLine[], productId: string): StorefrontCartLine[] =>
  lines.filter((line) => line.productId !== productId);

const parsedJson = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const storedLine = (value: unknown): StorefrontCartLine[] => {
  if (typeof value !== 'object' || value === null || !('productId' in value) || !('quantity' in value)) return [];
  const { productId, quantity } = value;
  return typeof productId === 'string' && typeof quantity === 'number' ? [{ productId: productId.toLowerCase(), quantity }] : [];
};

export const readStoredStorefrontCart = (stored: string | null): StorefrontCartLine[] => {
  const cart = stored === null ? null : parsedJson(stored);
  if (typeof cart !== 'object' || cart === null || !('version' in cart) || cart.version !== STORED_CART_VERSION) return [];
  if (!('lines' in cart) || !Array.isArray(cart.lines)) return [];
  return cart.lines.flatMap(storedLine).reduce<StorefrontCartLine[]>((lines, line) => {
    const change = addStorefrontCartLine(lines, line, CART_PHYSICAL_LINE_MAX_QUANTITY);
    return change.kind === 'changed' ? change.lines : lines;
  }, []);
};

export const storedStorefrontCart = (lines: readonly StorefrontCartLine[]): string =>
  JSON.stringify({ version: STORED_CART_VERSION, lines });

export const storefrontCartAddress = (lines: readonly StorefrontCartLine[]): string =>
  lines.length === 0 ? STOREFRONT_CART_PATH : `${STOREFRONT_CART_PATH}?${CART_LINES_PARAM}=${formatCartLinesParam(lines)}`;

export type StorefrontCartReturn = 'paid' | 'paid_without_handoff' | 'pending' | 'sold_out';

const SOLD_OUT_PRODUCT_PARAM = 'product';

// The checkout returns buyers only to the workspace's resolved Storefront origin, while the cart is stored on the host the buyer shopped on.
export const storefrontCartReturnAddress = (storefrontOrigin: string, otherCartHost: string | null, outcome: Record<string, string> = {}): string => {
  const query = new URLSearchParams({ ...(otherCartHost === null ? {} : { [STOREFRONT_CART_HOST_PARAM]: otherCartHost }), ...outcome }).toString();
  return `${storefrontOrigin}${STOREFRONT_CART_PATH}${query === '' ? '' : `?${query}`}`;
};

export const storefrontCartStockReturn = (input: { returnUrl: string | null; storefrontOrigin: string; productId: string }): string | null => {
  const { returnUrl, storefrontOrigin, productId } = input;
  if (returnUrl === null) return null;
  const otherCartHost = new URLSearchParams(returnUrl.split('?')[1]).get(STOREFRONT_CART_HOST_PARAM);
  if (otherCartHost === '' || returnUrl !== storefrontCartReturnAddress(storefrontOrigin, otherCartHost)) return null;
  return storefrontCartReturnAddress(storefrontOrigin, otherCartHost, { status: 'sold_out', [SOLD_OUT_PRODUCT_PARAM]: productId });
};

export const storefrontCartSoldOutProduct = (query: string): string | null => {
  const parameters = new URLSearchParams(query);
  return parameters.get('status') === 'sold_out' ? parameters.get(SOLD_OUT_PRODUCT_PARAM) : null;
};

export const storefrontCartReturn = (query: string, storedMarker: string | null): StorefrontCartReturn | null => {
  const status = new URLSearchParams(query).get('status');
  if (status === 'paid') return storedMarker === STOREFRONT_CART_HANDOFF_MARKER ? 'paid' : 'paid_without_handoff';
  return status === 'pending' || status === 'sold_out' ? status : null;
};
