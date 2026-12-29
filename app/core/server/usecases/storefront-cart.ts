import { err, internal, ok, type AppError, type Result, type Tenant } from '#core/domain/index.js';
import { storefrontCart, storefrontCartSourceSchema, type StorefrontCart } from '#core/domain/storefront-cart.js';
import type { StorefrontCartLine } from '#core/domain/storefront-cart-lines.js';

import { getPublicOffer } from './public-offer.js';
import type { StorefrontCatalogueDeps } from './storefront-catalogue.js';

export const getStorefrontCart = async (
  tenant: Tenant,
  input: { lines: readonly StorefrontCartLine[]; checkoutOrigin: string; storefrontOrigin: string; cartOrigin: string; handoffId: string },
  deps: StorefrontCatalogueDeps,
): Promise<Result<StorefrontCart, AppError>> => {
  if (input.lines.length === 0) return ok(storefrontCart({ ...input, products: [] }));
  const { courses, lessons, products, prices, tenants, stock } = deps;
  const offer = await getPublicOffer(tenant, { courses, lessons, products, prices, tenants, stock }, input.lines.map((line) => line.productId), 'standalone', { includePreviewLessons: false });
  if (!offer.ok) return offer;
  const source = storefrontCartSourceSchema.safeParse(offer.value.products);
  return source.success
    ? ok(storefrontCart({ ...input, products: source.data }))
    : err(internal('Public offer does not match the storefront cart'));
};
