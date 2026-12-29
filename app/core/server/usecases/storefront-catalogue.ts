import { internal, ok, err, type AppError, type Result, type Tenant } from '#core/domain/index.js';
import {
  storefrontCatalogueProducts,
  storefrontCatalogueSourceSchema,
  type StorefrontCatalogueProduct,
} from '#core/domain/storefront-catalogue.js';

import { getPublicOffer, type PublicOfferDeps } from './public-offer.js';

export type StorefrontCatalogueDeps = Pick<PublicOfferDeps, 'courses' | 'lessons' | 'products' | 'prices' | 'tenants' | 'stock'>;

export const getStorefrontCatalogue = async (
  tenant: Tenant,
  deps: StorefrontCatalogueDeps,
): Promise<Result<StorefrontCatalogueProduct[], AppError>> => {
  const { courses, lessons, products, prices, tenants, stock } = deps;
  const offer = await getPublicOffer(tenant, { courses, lessons, products, prices, tenants, stock }, undefined, 'standalone', { includePreviewLessons: false });
  if (!offer.ok) return offer;
  const source = storefrontCatalogueSourceSchema.safeParse(offer.value.products);
  return source.success ? ok(storefrontCatalogueProducts(source.data)) : err(internal('Public offer does not match the storefront catalogue'));
};
