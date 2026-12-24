import { changeProposalIdentifierSchema } from './change-proposal.js';
import {
  parseProposalImagePath,
  parseUploadedAssetPath,
  parseUploadedImagePath,
  proposalImageExtensionFor,
  type ProposalImageExtension,
  type ProposalImageKind,
} from './change-proposal-image.js';
import { storableText } from './storable-text.js';

export type StorefrontImage =
  | { kind: 'product_cover'; productId: string }
  | { kind: 'product_page'; productId: string; position: number }
  | { kind: 'logo' | 'logo_dark' | 'favicon' };

type StoredImageKind = ProposalImageKind | 'product-image';

export interface StoredStorefrontImage {
  kind: StoredImageKind;
  file: string;
}

export const STOREFRONT_IMAGE_ROOT = '/shop/images/';

const PRODUCT_ROOT = `${STOREFRONT_IMAGE_ROOT}products/`;

const productIdSchema = changeProposalIdentifierSchema.refine(storableText);

const PRODUCT_IMAGE = /^\/shop\/images\/products\/([^/]+)(?:\/(0|[1-9][0-9]?))?$/u;

const BRANDING_PATHS = {
  logo: `${STOREFRONT_IMAGE_ROOT}logo`,
  logo_dark: `${STOREFRONT_IMAGE_ROOT}logo-dark`,
  favicon: `${STOREFRONT_IMAGE_ROOT}favicon`,
} as const;

const RASTER_EXTENSIONS = ['png', 'jpg', 'webp'] as const satisfies readonly ProposalImageExtension[];

const SERVED_IMAGES: Record<StorefrontImage['kind'], { stored: readonly StoredImageKind[]; extensions: readonly ProposalImageExtension[] }> = {
  product_cover: { stored: ['product-cover'], extensions: RASTER_EXTENSIONS },
  product_page: { stored: ['product-cover', 'product-image'], extensions: RASTER_EXTENSIONS },
  logo: { stored: ['logo', 'logo-dark'], extensions: RASTER_EXTENSIONS },
  logo_dark: { stored: ['logo', 'logo-dark'], extensions: RASTER_EXTENSIONS },
  favicon: { stored: ['favicon'], extensions: [...RASTER_EXTENSIONS, 'ico'] },
};

export const storefrontImageExtensions = (kind: StorefrontImage['kind']): readonly ProposalImageExtension[] =>
  SERVED_IMAGES[kind].extensions;

export const storefrontImagePath = (image: StorefrontImage): string => {
  switch (image.kind) {
    case 'product_cover': return `${PRODUCT_ROOT}${encodeURIComponent(image.productId)}`;
    case 'product_page': return `${PRODUCT_ROOT}${encodeURIComponent(image.productId)}/${String(image.position)}`;
    case 'logo':
    case 'logo_dark':
    case 'favicon': return BRANDING_PATHS[image.kind];
  }
};

const decodedSegment = (segment: string): string | null => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
};

export const parseStorefrontImagePath = (pathname: string): StorefrontImage | null => {
  if (pathname === BRANDING_PATHS.logo) return { kind: 'logo' };
  if (pathname === BRANDING_PATHS.logo_dark) return { kind: 'logo_dark' };
  if (pathname === BRANDING_PATHS.favicon) return { kind: 'favicon' };
  const product = PRODUCT_IMAGE.exec(pathname);
  const identifier = productIdSchema.safeParse(product?.[1] === undefined ? null : decodedSegment(product[1]));
  if (!identifier.success) return null;
  const productId = identifier.data;
  return product?.[2] === undefined ? { kind: 'product_cover', productId } : { kind: 'product_page', productId, position: Number(product[2]) };
};

const storedImageAt = (path: string): StoredStorefrontImage | null => {
  const uploaded = parseUploadedImagePath(path);
  if (uploaded !== null) return uploaded;
  const asset = parseUploadedAssetPath(path);
  if (asset?.kind === 'product-image') return { kind: asset.kind, file: asset.file };
  const proposed = parseProposalImagePath(path);
  return proposed === null ? null : { kind: proposed.kind, file: `${proposed.digest}.${proposed.extension}` };
};

export const storedStorefrontImage = (kind: StorefrontImage['kind'], assetPath: string | null): StoredStorefrontImage | null => {
  const stored = assetPath === null ? null : storedImageAt(assetPath);
  if (stored === null) return null;
  const extension = proposalImageExtensionFor(stored.file);
  const served = SERVED_IMAGES[kind];
  return extension !== null && served.stored.includes(stored.kind) && served.extensions.includes(extension) ? stored : null;
};

export const storefrontImageSource = (image: StorefrontImage, assetPath: string | null): string | null => {
  if (assetPath === null || storedImageAt(assetPath) === null) return assetPath;
  return storedStorefrontImage(image.kind, assetPath) === null ? null : storefrontImagePath(image);
};
