import { z } from 'zod';

import { changeProposalIdentifierSchema, type ChangeProposalEffect, type ChangeProposalInput } from './change-proposal.js';
import { appError, validation, type AppError } from './errors.js';
import { IMAGE_ASSET_CONTENT_TYPE_BY_EXTENSION, IMAGE_ASSET_MAX_BYTES, IMAGE_ASSET_UPLOAD_TTL_SECONDS, imageAssetContentTypesFor } from './image-asset.js';

export const proposalImageKindSchema = z.enum(['product-cover', 'logo', 'logo-dark', 'favicon', 'share-image']);

export type ProposalImageKind = z.output<typeof proposalImageKindSchema>;

export const PRODUCT_COVER_PROPOSAL_IMAGE_KINDS = ['product-cover'] as const satisfies readonly ProposalImageKind[];

export const BRANDING_PROPOSAL_IMAGE_KINDS = ['logo', 'logo-dark', 'favicon', 'share-image'] as const satisfies readonly ProposalImageKind[];

const proposalImageExtensionSchema = z.enum(['png', 'jpg', 'webp', 'svg', 'ico']);

export type ProposalImageExtension = z.output<typeof proposalImageExtensionSchema>;

const proposalImageDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);

const PUBLICATION_WRITE_WINDOW_MS = 5 * 60 * 1000;

const UNRESOLVED_DELETE_GRACE_MS = 10 * 60 * 1000;

export const QUARANTINED_IMAGE_LIMITS = {
  /** The owner preview answers the whole image in one response, which must stay below the hosted 4.5 MB response limit. */
  imageMaxBytes: 4 * 1024 * 1024,
  assetsPerKey: 100,
  bytesPerKey: 50 * 1024 * 1024,
  unattachedMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
  sweepTenantsPerRun: 50,
  sweepAssetsPerTenant: 200,
  uploadsPerKey: 60,
  uploadSweepAfterMs: (IMAGE_ASSET_UPLOAD_TTL_SECONDS + 5 * 60) * 1000,
  uploadSecondDeleteAfterMs: 10 * 60 * 1000,
  sweepUploadsPerTenant: 200,
  publicationSweepAfterMs: PUBLICATION_WRITE_WINDOW_MS + UNRESOLVED_DELETE_GRACE_MS,
  publicationWriteWindowMs: PUBLICATION_WRITE_WINDOW_MS,
  unresolvedDeleteGraceMs: UNRESOLVED_DELETE_GRACE_MS,
  sweepPublicationsPerTenant: 20,
  sweepBudgetMs: 10_000,
} as const;

/** Each storage request of an approval, a preview or a publication answers within the statement bound of an approval. */
export const PROPOSAL_IMAGE_STORAGE_DEADLINES = {
  getMs: 5_000,
  putMs: 5_000,
  headMs: 5_000,
  deleteMs: 5_000,
} as const;

/** One budget for every reuse check, so the rest of the server function's time is left to the file checks, the transaction and the answer. */
export const PROPOSAL_IMAGE_REUSE_CHECKS = {
  concurrency: 4,
  budgetMs: 15_000,
  minimumRequestMs: 1_000,
  retryAfterSeconds: 5,
} as const;

export const changeProposalImageChecksOutOfTime = (): AppError =>
  appError('unavailable', 'The storage did not confirm every proposed image in time; nothing was decided, retry the request', {
    retryAfterSeconds: PROPOSAL_IMAGE_REUSE_CHECKS.retryAfterSeconds,
  });

export const PROPOSAL_IMAGE_QUARANTINE_PREFIX = 'image-asset-quarantine';

export interface ProposalImageReference {
  kind: ProposalImageKind;
  digest: string;
  extension: ProposalImageExtension;
}

export const quarantinedImageAssetSchema = z.object({
  tenantId: z.string().min(1),
  apiKeyId: z.string().min(1),
  kind: proposalImageKindSchema,
  digest: proposalImageDigestSchema,
  extension: proposalImageExtensionSchema,
  sizeBytes: z.number().int().min(1).max(IMAGE_ASSET_MAX_BYTES),
  createdAt: z.string().datetime({ precision: 3 }),
}).strict();

export type QuarantinedImageAsset = z.output<typeof quarantinedImageAssetSchema>;

// A later release may store an image kind this one does not know, so a stored row must still read.
const storedProposalImageKindSchema = z.string().min(1);

const storedQuarantinedImageAssetSchema = quarantinedImageAssetSchema.extend({ kind: storedProposalImageKindSchema });

export const knownQuarantinedImageAsset = (row: unknown): QuarantinedImageAsset | null => {
  const stored = storedQuarantinedImageAssetSchema.parse(row);
  const kind = proposalImageKindSchema.safeParse(stored.kind);
  return kind.success ? { ...stored, kind: kind.data } : null;
};

export const quarantinedImageUploadSchema = z.object({
  apiKeyId: z.string().min(1),
  objectKey: z.string().startsWith('image-asset-candidates/'),
  createdAt: z.string().datetime({ precision: 3 }),
}).strict();

export type QuarantinedImageUpload = z.output<typeof quarantinedImageUploadSchema>;

export const proposalImagePublicationSchema = z.object({
  attemptId: z.string().min(1),
  image: z.object({ kind: proposalImageKindSchema, digest: proposalImageDigestSchema, extension: proposalImageExtensionSchema }).strict(),
  startedAt: z.string().datetime({ precision: 3 }),
}).strict();

export type ProposalImagePublication = z.output<typeof proposalImagePublicationSchema>;

const storedProposalImagePublicationSchema = proposalImagePublicationSchema.extend({
  image: z.object({ kind: storedProposalImageKindSchema, digest: proposalImageDigestSchema, extension: proposalImageExtensionSchema }).strict(),
});

export const knownProposalImagePublication = (row: unknown): ProposalImagePublication | null => {
  const stored = storedProposalImagePublicationSchema.parse(row);
  const kind = proposalImageKindSchema.safeParse(stored.image.kind);
  return kind.success ? { ...stored, image: { ...stored.image, kind: kind.data } } : null;
};

export const PROPOSAL_IMAGE_KINDS: readonly ProposalImageKind[] = proposalImageKindSchema.options;

export const proposalImageExtensionFor = (file: string): ProposalImageExtension | null => {
  const parsed = proposalImageExtensionSchema.safeParse(file.split('.').at(-1));
  return parsed.success ? parsed.data : null;
};

export const proposalImageContentType = (extension: ProposalImageExtension): string =>
  IMAGE_ASSET_CONTENT_TYPE_BY_EXTENSION[extension];

const proposalImageKindAccepts = (kind: ProposalImageKind, extension: ProposalImageExtension): boolean =>
  imageAssetContentTypesFor(kind).includes(proposalImageContentType(extension));

export const proposalImageExtensionsFor = (kind: ProposalImageKind): ProposalImageExtension[] =>
  proposalImageExtensionSchema.options.filter((extension) => proposalImageKindAccepts(kind, extension));

export const proposalImagePublicPath = (reference: ProposalImageReference): string =>
  `/api/public/assets/${reference.kind}/${reference.digest}.${reference.extension}`;

export const proposalImageQuarantineKey = (
  tenantId: string,
  apiKeyId: string,
  reference: Omit<ProposalImageReference, 'kind'> & { kind: string },
): string =>
  `${PROPOSAL_IMAGE_QUARANTINE_PREFIX}/${tenantId}/${apiKeyId}/${reference.kind}/${reference.digest}.${reference.extension}`;

export const proposalImagePublishedKey = (tenantId: string, reference: ProposalImageReference): string =>
  `image-assets/${tenantId}/${reference.kind}/${reference.digest}.${reference.extension}`;

export const sameProposalImage = (left: ProposalImageReference, right: ProposalImageReference): boolean =>
  left.kind === right.kind && left.digest === right.digest && left.extension === right.extension;

const contentAddressedPathPattern = /^\/api\/public\/assets\/([a-z-]+)\/([0-9a-f]{64})\.([a-z]+)$/;

export const parseProposalImagePath = (value: string): ProposalImageReference | null => {
  const match = contentAddressedPathPattern.exec(value);
  if (match === null) return null;
  const kind = proposalImageKindSchema.safeParse(match[1]);
  const extension = proposalImageExtensionSchema.safeParse(match[3]);
  if (!kind.success || !extension.success || match[2] === undefined) return null;
  return proposalImageKindAccepts(kind.data, extension.data) ? { kind: kind.data, digest: match[2], extension: extension.data } : null;
};

const uploadedPublicPathPattern = /^\/api\/public\/assets\/([a-z-]+)\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[a-z]+)$/;

export const parseUploadedAssetPath = (value: string): { kind: string; file: string } | null => {
  const match = uploadedPublicPathPattern.exec(value);
  return match?.[1] === undefined || match[2] === undefined ? null : { kind: match[1], file: match[2] };
};

export const parseUploadedImagePath = (value: string): { kind: ProposalImageKind; file: string } | null => {
  const uploaded = parseUploadedAssetPath(value);
  if (uploaded === null) return null;
  const kind = proposalImageKindSchema.safeParse(uploaded.kind);
  const extension = proposalImageExtensionFor(uploaded.file);
  if (!kind.success || extension === null || !proposalImageKindAccepts(kind.data, extension)) return null;
  return { kind: kind.data, file: uploaded.file };
};

const PRODUCT_IMAGE_FIELDS: Readonly<Record<string, ProposalImageKind>> = { coverUrl: 'product-cover' };

const SETTINGS_IMAGE_FIELDS: Readonly<Record<string, ProposalImageKind>> = {
  logoUrl: 'logo',
  logoDarkUrl: 'logo-dark',
  faviconUrl: 'favicon',
  ogImageUrl: 'share-image',
};

const IMAGE_FIELDS_BY_OPERATION: Readonly<Record<string, Readonly<Record<string, ProposalImageKind>>>> = {
  'product.create': PRODUCT_IMAGE_FIELDS,
  'product.update': PRODUCT_IMAGE_FIELDS,
  'settings.update': SETTINGS_IMAGE_FIELDS,
};

export interface ChangeProposalImageField {
  field: string;
  kind: ProposalImageKind;
}

const changeProposalImageFields = (operation: string): ChangeProposalImageField[] =>
  Object.entries(IMAGE_FIELDS_BY_OPERATION[operation] ?? {}).map(([field, kind]) => ({ field, kind }));

/** Every operation and input field that can attach an image, the same fields `changeProposalImageReferences` reads. */
export const CHANGE_PROPOSAL_IMAGE_FIELDS: ReadonlyArray<ChangeProposalImageField & { operation: string }> =
  Object.keys(IMAGE_FIELDS_BY_OPERATION).flatMap((operation) => changeProposalImageFields(operation).map((field) => ({ operation, ...field })));

export const changeProposalImageReferences = (operation: string, input: ChangeProposalInput): ProposalImageReference[] => {
  const references: ProposalImageReference[] = [];
  for (const { field, kind } of changeProposalImageFields(operation)) {
    const value = input[field];
    const reference = typeof value === 'string' ? parseProposalImagePath(value) : null;
    if (reference !== null && reference.kind === kind && !references.some((known) => sameProposalImage(known, reference))) {
      references.push(reference);
    }
  }
  return references;
};

export const changeProposalImageChanges = (
  operation: string,
  effect: ChangeProposalEffect,
): Array<ChangeProposalImageField & { value: string }> =>
  changeProposalImageFields(operation).flatMap((field) => {
    const change = effect[field.field];
    if (change === undefined || !('after' in change) || typeof change.after !== 'string') return [];
    return [{ ...field, value: change.after }];
  });

const UNPROPOSABLE_IMAGE_FIELDS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  'settings.update': { checkoutAppearance: ['logoUrl', 'iconUrl'] },
};

const nestedImageAddressesSchema = z.record(z.string(), z.unknown()).nullable().catch(null);

const nestedAddress = (value: unknown, name: string): string | null => {
  const address = nestedImageAddressesSchema.parse(value)?.[name];
  return typeof address === 'string' && address.length > 0 ? address : null;
};

const nestedUnproposableImages = (operation: string, effect: ChangeProposalEffect): Array<{ field: string; name: string }> =>
  Object.entries(UNPROPOSABLE_IMAGE_FIELDS[operation] ?? {}).flatMap(([field, names]) => {
    const change = effect[field];
    if (change === undefined || !('after' in change)) return [];
    return names
      .filter((name) => {
        const after = nestedAddress(change.after, name);
        return after !== null && after !== nestedAddress(change.before, name);
      })
      .map((name) => ({ field, name }));
  });

const GALLERY_OPERATIONS: ReadonlySet<string> = new Set(['product.create', 'product.update']);

const galleryAddressesSchema = z.array(z.object({ url: z.string() })).nullable().catch(null);

const galleryAddresses = (value: unknown): string[] => galleryAddressesSchema.parse(value)?.map((entry) => entry.url) ?? [];

const unproposableGalleryImages = (operation: string, effect: ChangeProposalEffect): Array<{ field: string; name: string }> => {
  const change = effect['images'];
  if (!GALLERY_OPERATIONS.has(operation) || change === undefined || !('after' in change)) return [];
  const live = galleryAddresses(change.before);
  return galleryAddresses(change.after).filter((url) => !live.includes(url)).map((url) => ({ field: 'images', name: url }));
};

const SALES_LINK_COVER_OPERATIONS: ReadonlySet<string> = new Set(['sales-link.create', 'sales-link.update']);

const unproposableSalesLinkCovers = (operation: string, effect: ChangeProposalEffect): Array<{ field: string; name: string }> => {
  const change = effect['coverUrl'];
  if (!SALES_LINK_COVER_OPERATIONS.has(operation) || change === undefined || !('after' in change)) return [];
  return typeof change.after === 'string' && change.after.length > 0 && change.after !== change.before ? [{ field: 'coverUrl', name: change.after }] : [];
};

export const changeProposalUnproposableImageChanges = (operation: string, effect: ChangeProposalEffect): Array<{ field: string; name: string }> =>
  [...nestedUnproposableImages(operation, effect), ...unproposableGalleryImages(operation, effect), ...unproposableSalesLinkCovers(operation, effect)];

const NOT_PROPOSABLE_REASONS: Readonly<Record<string, string>> = {
  images: 'only an image already in the live gallery can be kept, reordered, re-described or removed',
};

export const changeProposalImageNotProposable = (
  invalidInputMessage: string,
  changes: ReadonlyArray<{ field: string; name: string }>,
): AppError => {
  const fieldErrors: Record<string, string[]> = {};
  for (const { field, name } of changes) {
    const reason = NOT_PROPOSABLE_REASONS[field] ?? 'this image must be empty or unchanged';
    fieldErrors[field] = [...fieldErrors[field] ?? [], `${name} cannot be proposed yet: ${reason}`];
  }
  return validation(invalidInputMessage, { formErrors: [], fieldErrors });
};

export type ChangeProposalImageCap ='key_quarantined_images' | 'key_quarantined_bytes' | 'key_image_uploads';

const imageCapMessages: Record<ChangeProposalImageCap, string> = {
  key_quarantined_images: `This key already holds ${String(QUARANTINED_IMAGE_LIMITS.assetsPerKey)} uploaded images awaiting approval`,
  key_quarantined_bytes: `This key already holds ${String(QUARANTINED_IMAGE_LIMITS.bytesPerKey)} bytes of uploaded images awaiting approval`,
  key_image_uploads: `This key already started ${String(QUARANTINED_IMAGE_LIMITS.uploadsPerKey)} image uploads for approval in the last ${String(IMAGE_ASSET_UPLOAD_TTL_SECONDS / 60)} minutes`,
};

export const changeProposalImageCapExceeded = (cap: ChangeProposalImageCap): AppError =>
  appError('conflict', imageCapMessages[cap], { changeProposalCap: cap });

export const changeProposalImageRefused = (invalidInputMessage: string, field: string, kind: ProposalImageKind): AppError =>
  validation(invalidInputMessage, {
    formErrors: [],
    fieldErrors: { [field]: [`Must be empty, unchanged, an existing ${kind} image of this workspace, or an image this key uploaded for approval`] },
  });

export const changeProposalImageInputSchema = z.object({
  id: changeProposalIdentifierSchema,
  digest: proposalImageDigestSchema,
}).strict();

export type ChangeProposalImageInput = z.input<typeof changeProposalImageInputSchema>;

const CHANGE_PROPOSAL_IMAGE_MISSING_NOTE_CODE = 'image_unavailable';

export const changeProposalImageMissingNote = (reference: ProposalImageReference): string =>
  `${CHANGE_PROPOSAL_IMAGE_MISSING_NOTE_CODE}: The proposed image ${proposalImagePublicPath(reference)} is no longer available, so the proposal cannot be applied; nothing was changed`;

export const isChangeProposalImageMissingNote = (note: string | null): boolean =>
  note !== null && note.startsWith(`${CHANGE_PROPOSAL_IMAGE_MISSING_NOTE_CODE}: `);
