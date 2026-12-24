// Free of zod: the storefront cart script bundles this module into a public page.
export const CART_MAX_LINES = 20;
export const CART_MAX_UNITS = 200;
export const CART_PHYSICAL_LINE_MAX_QUANTITY = 99;
export const CART_LINES_PARAM = 'lines';
export const CART_LINE_SEPARATOR = '~';

export const cartUnitCount = (lines: readonly { quantity: number }[]): number =>
  lines.reduce((total, line) => total + line.quantity, 0);

export const formatCartLinesParam = (lines: readonly { productId: string; quantity: number }[]): string =>
  lines.map((line) => `${line.productId}.${String(line.quantity)}`).join(CART_LINE_SEPARATOR);
