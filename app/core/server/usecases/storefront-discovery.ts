import { err, internal, notFound, ok, type AppError, type Result, type SupportedCurrency, type Tenant } from '#core/domain/index.js';
import type { SalesLinkVariantSelection } from '#core/domain/sales-link-variants.js';
import type { StorefrontAddress } from '#core/domain/storefront-discovery.js';
import { storefrontSalesLink, storefrontSalesLinkSourceSchema, type StorefrontSalesLink } from '#core/domain/storefront-sales-link.js';
import { storefrontProductPath } from '#core/domain/surface-path.js';

import { renderPostContent } from '../post-content.js';
import type { SalesLinkDeps } from '../sales-link-ports.js';
import { getPublicOffer } from './public-offer.js';
import { getPublicSalesLinkWithSelections } from './sales-links.js';
import type { StorefrontCatalogueDeps } from './storefront-catalogue.js';

export const getStorefrontSalesLink = async (
  tenant: Tenant,
  input: { slug: string; currency: SupportedCurrency | undefined; selections: SalesLinkVariantSelection[] },
  deps: SalesLinkDeps,
): Promise<Result<StorefrontSalesLink, AppError>> => {
  const read = await getPublicSalesLinkWithSelections(tenant.id, input.slug, deps, input.selections, input.currency);
  if (!read.ok) return err(notFound('Sales link was not found'));
  const source = storefrontSalesLinkSourceSchema.safeParse(read.value.offer);
  if (!source.success) return err(internal('Public sales link does not match the storefront page'));
  return ok(storefrontSalesLink(source.data, renderPostContent(source.data.salesLink.description, 'markdown').plainText, read.value.appliedSelections));
};

export const listStorefrontAddresses = async (
  tenant: Tenant,
  storefront: StorefrontAddress,
  deps: StorefrontCatalogueDeps,
): Promise<Result<string[], AppError>> => {
  const { courses, lessons, products, prices, tenants, stock } = deps;
  const offer = await getPublicOffer(tenant, { courses, lessons, products, prices, tenants, stock }, undefined, 'standalone', { includePreviewLessons: false });
  if (!offer.ok) return offer;
  const paths = [storefront.cataloguePath, ...offer.value.products.map((product) => storefrontProductPath(product.slug))];
  return ok(paths.map((path) => `${storefront.origin}${path}`));
};
