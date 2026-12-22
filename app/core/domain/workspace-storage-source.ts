import { z } from 'zod';

import { configSourceSchema } from './organization.js';
import { organizationStorageLocationSchema, storageFolderInputSchema, storageFolderSchema } from './storage.js';

export const STORAGE_CONFIG_GROUP = 'storage' as const;

const objectsCopiedSchema = z.boolean().optional();

export const storageSourceGroupSchema = z.object({ group: z.literal(STORAGE_CONFIG_GROUP) }).passthrough();

export const organizationWorkspaceStorageSourceInputSchema = z.object({
  group: z.literal(STORAGE_CONFIG_GROUP),
  source: configSourceSchema,
  subfolder: storageFolderInputSchema,
  objectsCopied: objectsCopiedSchema,
}).strict().refine(
  (input) => input.source === 'organization' || input.subfolder === null,
  { path: ['subfolder'], message: 'A subfolder applies only to the organization storage' },
);

export type OrganizationWorkspaceStorageSourceInput = z.input<typeof organizationWorkspaceStorageSourceInputSchema>;

export const workspaceStorageSourceInputSchema = z.object({
  group: z.literal(STORAGE_CONFIG_GROUP),
  source: z.literal('workspace'),
  objectsCopied: objectsCopiedSchema,
}).strict();

export type WorkspaceStorageSourceInput = z.input<typeof workspaceStorageSourceInputSchema>;

export const storageSourceChangeSchema = z.object({ changed: z.boolean() }).strict();

export type StorageSourceChange = z.infer<typeof storageSourceChangeSchema>;

export const STORAGE_SOURCE_REFUSAL_REASONS = [
  'organization_storage_unconfigured',
  'configuration_changed',
  'stored_objects_present',
  'stored_objects_unverified',
] as const;

export const storageSourceErrorDetailsSchema = z.object({ reason: z.enum(STORAGE_SOURCE_REFUSAL_REASONS) });

export type StorageSourceRefusalReason = z.infer<typeof storageSourceErrorDetailsSchema>['reason'];

export const workspaceStorageSourceSchema = z.object({
  source: configSourceSchema,
  subfolder: storageFolderSchema.nullable(),
}).strict();

export type WorkspaceStorageSource = z.infer<typeof workspaceStorageSourceSchema>;

export const sameWorkspaceStorageSource = (left: WorkspaceStorageSource, right: WorkspaceStorageSource): boolean =>
  left.source === right.source && left.subfolder === right.subfolder;

export const ORGANIZATION_STORAGE_REFUSAL_REASONS = ['inheriting_workspaces_present'] as const;

export const organizationStorageErrorDetailsSchema = z.object({ reason: z.enum(ORGANIZATION_STORAGE_REFUSAL_REASONS) });

export const organizationStorageStatusSchema = z.object({
  connection: organizationStorageLocationSchema.nullable(),
  updatedAt: z.string().datetime().nullable(),
  inheritingWorkspaces: z.number().int().nonnegative(),
}).strict();

export type OrganizationStorageStatus = z.infer<typeof organizationStorageStatusSchema>;

export const workspaceStorageSourceStatusSchema = workspaceStorageSourceSchema.extend({
  organization: z.object({ slug: z.string().min(1), name: z.string().min(1) }).nullable(),
  configured: z.boolean(),
}).strict();

export type WorkspaceStorageSourceStatus = z.infer<typeof workspaceStorageSourceStatusSchema>;
