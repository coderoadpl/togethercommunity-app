import { z } from 'zod';

export const storageProviderKindSchema = z.enum([
  'aws_s3',
  'cloudflare_r2',
  'backblaze_b2',
  'minio',
]);

export type StorageProviderKind = z.infer<typeof storageProviderKindSchema>;

const storageEndpointSchema = z.string().url().refine((value) => {
  const protocol = new URL(value).protocol;
  return protocol === 'http:' || protocol === 'https:';
});

export const storageConfigurationSchema = z.object({
  provider: storageProviderKindSchema,
  endpoint: storageEndpointSchema,
  region: z.string().trim().min(1).max(64),
  bucket: z.string().trim().min(1).max(255).regex(/^[A-Za-z0-9][A-Za-z0-9.-]*$/),
  accessKeyId: z.string().trim().min(1).max(512),
  secretAccessKey: z.string().min(1).max(2048),
});

export type StorageConfiguration = z.infer<typeof storageConfigurationSchema>;

const STORAGE_FOLDER_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const STORAGE_FOLDER_MAX_SEGMENTS = 4;
const STORAGE_FOLDER_MAX_LENGTH = 128;

export const STORAGE_WORKSPACE_SEGMENT = 'workspaces';

const isStorageFolderSegment = (segment: string): boolean =>
  STORAGE_FOLDER_SEGMENT.test(segment)
  && !segment.includes('..')
  && segment.toLowerCase() !== STORAGE_WORKSPACE_SEGMENT;

const isStorageFolder = (value: string): boolean => {
  const segments = value.split('/');
  return value.length <= STORAGE_FOLDER_MAX_LENGTH
    && segments.length <= STORAGE_FOLDER_MAX_SEGMENTS
    && segments.every(isStorageFolderSegment);
};

export const storageFolderSchema = z.string().refine(
  isStorageFolder,
  `A storage folder has at most ${String(STORAGE_FOLDER_MAX_SEGMENTS)} segments of letters, digits, ".", "_" and "-", `
    + `separated by "/", without "..", without the reserved segment "${STORAGE_WORKSPACE_SEGMENT}" `
    + `and at most ${String(STORAGE_FOLDER_MAX_LENGTH)} characters`,
);

export type StorageFolder = z.infer<typeof storageFolderSchema>;

const trimmedOfSlashes = (value: string): string => value.trim().replace(/^\/+|\/+$/g, '');

export const storageFolderInputSchema = z.string().max(4 * STORAGE_FOLDER_MAX_LENGTH).nullish()
  .transform((value) => {
    const folder = trimmedOfSlashes(value ?? '');
    return folder === '' ? null : folder;
  })
  .pipe(storageFolderSchema.nullable());

const STORAGE_WORKSPACE_ID = /^[A-Za-z0-9_-]{1,255}$/;

const isStorageKeyPrefix = (value: string): boolean => {
  const segments = value.split('/');
  const marker = segments.indexOf(STORAGE_WORKSPACE_SEGMENT);
  if (marker === -1) return segments.every(isStorageFolderSegment);
  return marker === segments.length - 2
    && STORAGE_WORKSPACE_ID.test(segments[marker + 1] ?? '')
    && segments.slice(0, marker).every(isStorageFolderSegment);
};

const storageKeyPrefixSchema = z.string().min(1).refine(isStorageKeyPrefix, 'Invalid storage key prefix');

export const resolvedStorageConfigurationSchema = storageConfigurationSchema.extend({
  keyPrefix: storageKeyPrefixSchema.optional(),
});

export type ResolvedStorageConfiguration = z.infer<typeof resolvedStorageConfigurationSchema>;

export const organizationStorageConfigurationSchema = storageConfigurationSchema.extend({
  rootPrefix: storageFolderSchema.nullable(),
});

export type OrganizationStorageConfiguration = z.infer<typeof organizationStorageConfigurationSchema>;

export const organizationStorageConfigurationInputSchema = storageConfigurationSchema.extend({
  rootPrefix: storageFolderInputSchema,
}).strict();

export type OrganizationStorageConfigurationInput = z.input<typeof organizationStorageConfigurationInputSchema>;

export const organizationStorageConfigureInputSchema = organizationStorageConfigurationInputSchema.extend({
  objectsCopied: z.boolean().optional(),
}).strict();

export type OrganizationStorageConfigureInput = z.input<typeof organizationStorageConfigureInputSchema>;

export const parseOrganizationStorageConfiguration = (stored: string): OrganizationStorageConfiguration | null => {
  let decoded: unknown;
  try {
    decoded = JSON.parse(stored);
  } catch {
    return null;
  }
  const parsed = organizationStorageConfigurationSchema.safeParse(decoded);
  return parsed.success ? parsed.data : null;
};

const connectionOf = ({ provider, endpoint, region, bucket, accessKeyId, secretAccessKey }: OrganizationStorageConfiguration): StorageConfiguration =>
  ({ provider, endpoint, region, bucket, accessKeyId, secretAccessKey });

export const organizationRootStorageConfiguration = (
  organization: OrganizationStorageConfiguration,
): ResolvedStorageConfiguration => ({
  ...connectionOf(organization),
  ...(organization.rootPrefix === null ? {} : { keyPrefix: organization.rootPrefix }),
});

/**
 * Every workspace gets `[rootPrefix/][subfolder/]workspaces/<workspaceId>`. Folders cannot contain the `workspaces`
 * segment, so its first occurrence fixes where the workspace id sits and two workspaces can never share a prefix,
 * whatever subfolders they were given.
 */
export const inheritedStorageConfiguration = (
  organization: OrganizationStorageConfiguration,
  workspace: { workspaceId: string; subfolder: string | null },
): ResolvedStorageConfiguration => ({
  ...connectionOf(organization),
  keyPrefix: [organization.rootPrefix, workspace.subfolder, STORAGE_WORKSPACE_SEGMENT, workspace.workspaceId]
    .filter((segment) => segment !== null)
    .join('/'),
});

export const inheritedStorageUsable = (
  organization: OrganizationStorageConfiguration,
  workspace: { workspaceId: string; subfolder: string | null },
): boolean => resolvedStorageConfigurationSchema.safeParse(inheritedStorageConfiguration(organization, workspace)).success;

const DOT_SEGMENT = /(^|\/)\.{1,2}(\/|$)/;

export const scopedStorageKey = (configuration: ResolvedStorageConfiguration, key: string): string => {
  if (configuration.keyPrefix === undefined) return key;
  // URL parsing resolves "." and ".." segments, which would address an object outside the workspace's prefix.
  if (DOT_SEGMENT.test(key)) throw new Error('A storage key with a dot segment cannot be scoped to a key prefix');
  return `${configuration.keyPrefix}/${key}`;
};

export const organizationStorageLocationSchema = organizationStorageConfigurationSchema
  .pick({ provider: true, endpoint: true, region: true, bucket: true, rootPrefix: true });

export type OrganizationStorageLocation = z.infer<typeof organizationStorageLocationSchema>;

type StorageBucketLocation = Pick<OrganizationStorageLocation, 'provider' | 'endpoint' | 'bucket' | 'rootPrefix'>;

export const sameStorageLocation = (left: StorageBucketLocation, right: StorageBucketLocation): boolean =>
  left.provider === right.provider
  && left.endpoint === right.endpoint
  && left.bucket === right.bucket
  && left.rootPrefix === right.rootPrefix;

export const storageCorsStatusSchema = z.enum(['ok', 'blocked', 'unknown']);

export const storageCorsProbeResultSchema = z.object({
  origin: z.string().url(),
  status: storageCorsStatusSchema,
});

export type StorageCorsProbeResult = z.infer<typeof storageCorsProbeResultSchema>;

export interface StorageCorsCacheEntry {
  checkedAt: string;
  results: StorageCorsProbeResult[];
}

export const STORAGE_PROBE_ERROR_CODES = [
  'storage.wrong_region',
  'storage.credentials',
  'storage.bucket',
  'storage.cors',
  'storage.unavailable',
] as const;

export type StorageProbeErrorCode = (typeof STORAGE_PROBE_ERROR_CODES)[number];
