import {
  err,
  organizationStorageErrorDetailsSchema,
  STORAGE_WORKSPACE_SEGMENT,
  storageSourceErrorDetailsSchema,
  type AppError,
  type OrganizationStorageStatus,
  type Result,
  type StorageSourceChange,
  type WorkspaceStorageSourceStatus,
} from '#core/domain/index.js';

import { terminalSafeText } from './output.js';

const withReason = <T>(result: Result<T, AppError>, json: boolean, reasonOf: (details: unknown) => string | null): Result<T, AppError> => {
  if (json || result.ok) return result;
  const reason = reasonOf(result.error.details);
  return reason === null ? result : err({ ...result.error, message: `${result.error.message} (${reason})` });
};

export const withStorageSourceReason = <T>(result: Result<T, AppError>, json: boolean): Result<T, AppError> =>
  withReason(result, json, (details) => {
    const parsed = storageSourceErrorDetailsSchema.safeParse(details);
    return parsed.success ? parsed.data.reason : null;
  });

export const withOrganizationStorageReason = <T>(result: Result<T, AppError>, json: boolean): Result<T, AppError> =>
  withReason(result, json, (details) => {
    const parsed = organizationStorageErrorDetailsSchema.safeParse(details);
    return parsed.success ? parsed.data.reason : null;
  });

export const storageSourceChangeText = (value: StorageSourceChange): string =>
  value.changed ? 'storage source switched' : 'storage source already in force';

const folderText = (folder: string | null): string => folder === null ? '(none)' : terminalSafeText(folder);

export const workspaceStorageSourceText = (value: WorkspaceStorageSourceStatus): string => [
  `organization: ${value.organization === null ? '(none)' : `${terminalSafeText(value.organization.name)} (${terminalSafeText(value.organization.slug)})`}`,
  `storage\t${value.source}\tsubfolder ${folderText(value.subfolder)}\tin force ${value.configured ? 'configured' : 'not configured'}`,
].join('\n');

export const organizationStorageText = (value: OrganizationStorageStatus): string => {
  if (value.connection === null) return 'organization storage: not configured';
  const { provider, endpoint, region, bucket, rootPrefix } = value.connection;
  const workspaceFolder = [rootPrefix, '<subfolder>', STORAGE_WORKSPACE_SEGMENT, '<workspace id>'].filter((segment) => segment !== null).join('/');
  return [
    `organization storage: ${provider}\t${terminalSafeText(endpoint)}\t${terminalSafeText(region)}\t${terminalSafeText(bucket)}`,
    `root prefix: ${folderText(rootPrefix)}`,
    `workspace objects: ${terminalSafeText(workspaceFolder)}/`,
    `inheriting workspaces: ${String(value.inheritingWorkspaces)}`,
    `updated: ${value.updatedAt ?? '(never)'}`,
  ].join('\n');
};
