import {
  parseProposalImagePath,
  parseUploadedImagePath,
  proposalImageExtensionFor,
  type ProposalImageExtension,
  type ProposalImageKind,
} from './change-proposal-image.js';

export type StorefrontImage = { kind: 'product_cover'; productId: string } | { kind: 'logo' | 'logo_dark' | 'favicon' };

export interface StoredStorefrontImage {
  kind: ProposalImageKind;
  file: string;
}

export const STOREFRONT_IMAGE_ROOT = '/shop/images/';

const PRODUCT_COVER_ROOT = `${STOREFRONT_IMAGE_ROOT}products/`;

const BRANDING_PATHS = {
  logo: `${STOREFRONT_IMAGE_ROOT}logo`,
  logo_dark: `${STOREFRONT_IMAGE_ROOT}logo-dark`,
  favicon: `${STOREFRONT_IMAGE_ROOT}favicon`,
} as const;

const RASTER_EXTENSIONS = ['png', 'jpg', 'webp'] as const satisfies readonly ProposalImageExtension[];

const SERVED_IMAGES: Record<StorefrontImage['kind'], { stored: readonly ProposalImageKind[]; extensions: readonly ProposalImageExtension[] }> = {
  product_cover: { stored: ['product-cover'], extensions: RASTER_EXTENSIONS },
  logo: { stored: ['logo', 'logo-dark'], extensions: RASTER_EXTENSIONS },
  logo_dark: { stored: ['logo', 'logo-dark'], extensions: RASTER_EXTENSIONS },
  favicon: { stored: ['favicon'], extensions: [...RASTER_EXTENSIONS, 'ico'] },
};

export const storefrontImageExtensions = (kind: StorefrontImage['kind']): readonly ProposalImageExtension[] =>
  SERVED_IMAGES[kind].extensions;

export const storefrontImagePath = (image: StorefrontImage): string =>
  image.kind === 'product_cover' ? `${PRODUCT_COVER_ROOT}${encodeURIComponent(image.productId)}` : BRANDING_PATHS[image.kind];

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
  if (!pathname.startsWith(PRODUCT_COVER_ROOT)) return null;
  const segment = pathname.slice(PRODUCT_COVER_ROOT.length);
  const productId = segment === '' || segment.includes('/') ? null : decodedSegment(segment);
  return productId === null ? null : { kind: 'product_cover', productId };
};

const storedImageAt = (path: string): StoredStorefrontImage | null => {
  const uploaded = parseUploadedImagePath(path);
  if (uploaded !== null) return uploaded;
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
