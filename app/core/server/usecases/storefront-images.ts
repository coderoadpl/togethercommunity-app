import {
  IMAGE_ASSET_CONTENT_TYPE_BY_EXTENSION,
  IMAGE_ASSET_MAX_BYTES,
  PROPOSAL_IMAGE_STORAGE_DEADLINES,
  err,
  integrationUnavailable,
  isCatalogueListed,
  isStandalonePurchasable,
  notFound,
  ok,
  type AppError,
  type Result,
  type Tenant,
  type TenantSettings,
} from '#core/domain/index.js';
import {
  parseStorefrontImagePath,
  storedStorefrontImage,
  storefrontImageExtensions,
  type StorefrontImage,
} from '#core/domain/storefront-image.js';
import { sameHostAssetPath } from '#core/domain/storefront-shell.js';

import { imageContentMatches } from '../image-content.js';
import type { ProductRepository, StorageProvider, TenantSecretResolver } from '../ports.js';
import { resolveStorageConfiguration } from './storage-assets.js';
import type { StorefrontCatalogueDeps } from './storefront-catalogue.js';
import { getStorefrontGallery } from './storefront-product.js';

export interface StorefrontImageDeps extends StorefrontCatalogueDeps {
  products: StorefrontCatalogueDeps['products'] & Pick<ProductRepository, 'findById'>;
  storage: Pick<StorageProvider, 'getObject' | 'objectUrl'>;
  secretResolver: TenantSecretResolver;
}

export interface StorefrontImageContent {
  bytes: Uint8Array;
  contentType: string;
}

const missingImage = (): Result<never, AppError> => err(notFound('Image not found'));
const unavailableImage = (): Result<never, AppError> => err(integrationUnavailable('The image storage is unavailable'));

const shownAddress = async (
  image: StorefrontImage,
  tenant: Tenant,
  settings: TenantSettings | null,
  deps: StorefrontImageDeps,
): Promise<string | null | undefined> => {
  switch (image.kind) {
    case 'logo': return settings?.logoUrl;
    case 'logo_dark': return settings?.logoDarkUrl;
    case 'favicon': return settings?.faviconUrl;
    case 'product_cover': {
      const product = await deps.products.findById(tenant.id, image.productId);
      return product !== null && isStandalonePurchasable(product) && isCatalogueListed(product) ? product.coverUrl : null;
    }
    case 'product_page': {
      const gallery = await getStorefrontGallery(tenant, image.productId, deps);
      return gallery.ok ? gallery.value[image.position]?.url : null;
    }
  }
};

export const readStorefrontImage = async (
  input: { tenant: Tenant; settings: TenantSettings | null; host: string; pathname: string },
  deps: StorefrontImageDeps,
): Promise<Result<StorefrontImageContent, AppError>> => {
  const { tenant, settings, host } = input;
  const image = parseStorefrontImagePath(input.pathname);
  if (image === null) return missingImage();
  const address = await shownAddress(image, tenant, settings, deps);
  const stored = storedStorefrontImage(image.kind, sameHostAssetPath(address, host));
  if (stored === null) return missingImage();
  const configuration = await resolveStorageConfiguration(tenant.id, deps.secretResolver);
  if (!configuration.ok) return configuration.error.code === 'integration_not_configured' ? missingImage() : unavailableImage();
  const { accessKeyId, secretAccessKey, region } = configuration.value;
  const read = await deps.storage.getObject({
    url: deps.storage.objectUrl(configuration.value, `image-assets/${tenant.id}/${stored.kind}/${stored.file}`).toString(),
    accessKeyId,
    secretAccessKey,
    region,
    deadlineMs: PROPOSAL_IMAGE_STORAGE_DEADLINES.getMs,
  }, { maxBytes: IMAGE_ASSET_MAX_BYTES });
  if (!read.ok) return read.error.code === 'not_found' ? missingImage() : unavailableImage();
  const extension = storefrontImageExtensions(image.kind).find((candidate) => imageContentMatches(read.value, candidate));
  return extension === undefined ? missingImage() : ok({ bytes: read.value, contentType: IMAGE_ASSET_CONTENT_TYPE_BY_EXTENSION[extension] });
};
