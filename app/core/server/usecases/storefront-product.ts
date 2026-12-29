import { err, internal, isStandalonePurchasable, notFound, ok, type AppError, type ProductImage, type Result, type Tenant } from '#core/domain/index.js';
import {
  storefrontDeliverySourceSchema,
  storefrontGallery,
  storefrontProduct,
  storefrontProductSourceSchema,
  type StorefrontProduct,
} from '#core/domain/storefront-product.js';

import type { ProductRepository } from '../ports.js';
import { plainTextFromHtml, sanitizeCommunityHtml } from '../post-content.js';
import { getPublicOffer } from './public-offer.js';
import type { StorefrontCatalogueDeps } from './storefront-catalogue.js';

const offerOf = (tenant: Tenant, productRef: string, deps: StorefrontCatalogueDeps) => {
  const { courses, lessons, products, prices, tenants, stock } = deps;
  return getPublicOffer(tenant, { courses, lessons, products, prices, tenants, stock }, productRef, 'standalone', { includePreviewLessons: false });
};

export const getStorefrontGallery = async (
  tenant: Tenant,
  productId: string,
  deps: { products: Pick<ProductRepository, 'findById'> },
): Promise<ProductImage[]> => {
  const product = await deps.products.findById(tenant.id, productId);
  return product !== null && isStandalonePurchasable(product)
    ? storefrontGallery({ coverUrl: product.coverUrl, images: product.images ?? [] })
    : [];
};

export const getStorefrontProduct = async (
  tenant: Tenant,
  slug: string,
  deps: StorefrontCatalogueDeps,
): Promise<Result<StorefrontProduct, AppError>> => {
  const offer = await offerOf(tenant, slug, deps);
  if (!offer.ok) return offer;
  const offered = offer.value.products.find((product) => product.slug === slug);
  if (offered === undefined) return err(notFound('Product not found'));
  const product = storefrontProductSourceSchema.safeParse(offered);
  const rates = storefrontDeliverySourceSchema.safeParse(offer.value.shippingRates);
  if (!product.success || !rates.success) return err(internal('Public offer does not match the storefront product page'));
  const descriptionHtml = sanitizeCommunityHtml(product.data.description);
  return ok(storefrontProduct(product.data, rates.data, { descriptionHtml, descriptionText: plainTextFromHtml(descriptionHtml) }));
};
