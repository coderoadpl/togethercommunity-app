import {
  appError,
  err,
  forbidden,
  integrationUnavailable,
  notFound,
  ok,
  organizationWorkspaceSelectionSchema,
  organizationWorkspaceStorageSourceInputSchema,
  PROPOSAL_IMAGE_QUARANTINE_PREFIX,
  sameWorkspaceStorageSource,
  validation,
  workspaceStorageSourceInputSchema,
  type AppError,
  type OrganizationWorkspaceStorageSourceInput,
  type Result,
  type StorageSourceChange,
  type StorageSourceRefusalReason,
  type WorkspaceStorageSource,
  type WorkspaceStorageSourceInput,
  type WorkspaceStorageSourceStatus,
} from '#core/domain/index.js';

import { authorizeOrganization, authorizeTenant, organizationSuspendedError, requireDirectGrant } from '../authorize.js';
import type { Ctx, OrganizationCtx } from '../context.js';
import type {
  Clock,
  IdGenerator,
  StorageProvider,
  StoredObjectsCheck,
  TenantSecretResolver,
  WorkspaceStorageSourceRefusal,
  WorkspaceStorageSourceRepository,
  WorkspaceStorageSourceSnapshot,
} from '../ports.js';
import { resolveStorageConfiguration } from './storage-assets.js';

export interface WorkspaceStorageSourceDeps {
  workspaceStorageSources: WorkspaceStorageSourceRepository;
  storage: Pick<StorageProvider, 'list'>;
  secretResolver: TenantSecretResolver;
  clock: Clock;
  ids: IdGenerator;
}

const INVALID_CHANGE = 'Invalid storage source change';
const DIRECT_OWNER_REQUIRED = 'Switching storage back requires a direct owner grant in the workspace';

const MESSAGES: Readonly<Record<StorageSourceRefusalReason, string>> = {
  organization_storage_unconfigured: "The organization's storage is not configured",
  configuration_changed: 'The storage configuration changed meanwhile; retry the operation',
  stored_objects_present:
    'This workspace already has files in its current storage; copy them to the new location and repeat the change with the objects-copied confirmation',
  stored_objects_unverified:
    'The current storage could not be listed to confirm it holds no files of this workspace; retry, or repeat the change with the objects-copied confirmation',
};

const refusal = (reason: StorageSourceRefusalReason): AppError => appError('conflict', MESSAGES[reason], { reason });

const refusalError = (result: WorkspaceStorageSourceRefusal): AppError => {
  switch (result.status) {
    case 'organization_storage_unconfigured': return refusal('organization_storage_unconfigured');
    case 'configuration_changed': return refusal('configuration_changed');
    case 'stored_objects_present': return refusal('stored_objects_present');
    case 'stored_objects_unverified': return refusal('stored_objects_unverified');
    case 'storage_busy': return integrationUnavailable("This workspace's storage is in use by another operation; retry the change in a moment");
    case 'not_in_organization': return notFound('Workspace not found in this organization');
    case 'organization_owner_required': return forbidden('Organization ownership is required');
    case 'workspace_owner_required': return forbidden(DIRECT_OWNER_REQUIRED);
    case 'organization_suspended': return organizationSuspendedError();
  }
};

const workspaceObjectPrefixes = (tenantId: string): string[] => [
  `image-assets/${tenantId}/`,
  `image-asset-candidates/${tenantId}/`,
  `${PROPOSAL_IMAGE_QUARANTINE_PREFIX}/${tenantId}/`,
  `${tenantId}/`,
];

const storedObjectsCheck = (storage: Pick<StorageProvider, 'list'>, tenantId: string): StoredObjectsCheck => async (secretResolver) => {
  const configuration = await resolveStorageConfiguration(tenantId, secretResolver);
  if (!configuration.ok) return configuration.error.code === 'integration_not_configured' ? null : 'stored_objects_unverified';
  for (const prefix of workspaceObjectPrefixes(tenantId)) {
    const listed = await storage.list({ configuration: configuration.value, prefix, continuationToken: null, limit: 1 });
    if (!listed.ok) return 'stored_objects_unverified';
    if (listed.value.objects.length > 0) return 'stored_objects_present';
  }
  return null;
};

const sourceOf = ({ source, subfolder }: WorkspaceStorageSourceSnapshot): WorkspaceStorageSource => ({ source, subfolder });

const changeSource = async (
  deps: Omit<WorkspaceStorageSourceDeps, 'secretResolver'>,
  tenantId: string,
  snapshot: WorkspaceStorageSourceSnapshot,
  input: {
    organizationId: string | null;
    target: WorkspaceStorageSource;
    objectsCopied: boolean;
    actor: { side: 'organization' | 'workspace'; userId: string; email: string };
  },
): Promise<Result<StorageSourceChange, AppError>> => {
  const expected = sourceOf(snapshot);
  const at = deps.clock.nowIso();
  const actor = { actorUserId: input.actor.userId, actorEmail: input.actor.email, at };
  const result = await deps.workspaceStorageSources.change(tenantId, {
    organizationId: input.organizationId,
    expected,
    target: input.target,
    storedObjectsCheck: input.objectsCopied || sameWorkspaceStorageSource(expected, input.target) ? null : storedObjectsCheck(deps.storage, tenantId),
    actor: { side: input.actor.side, userId: input.actor.userId },
    organizationAudit: { ...actor, id: deps.ids.nextId(), kind: 'config_source.changed', actorKeyId: null, subjectTenantId: tenantId, subjectUserId: null },
    tenantAudit: { ...actor, id: deps.ids.nextId(), kind: 'config_source.changed', subjectMemberId: null },
  });
  if (result.status === 'changed' || result.status === 'unchanged') return ok({ changed: result.status === 'changed' });
  return err(refusalError(result));
};

export const switchOrganizationWorkspaceStorageSource = async (
  octx: OrganizationCtx,
  input: { organizationId: string; tenantId: string } & OrganizationWorkspaceStorageSourceInput,
  deps: WorkspaceStorageSourceDeps,
): Promise<Result<StorageSourceChange, AppError>> => {
  const access = authorizeOrganization(octx, input.organizationId, 'organization:config-source:write');
  if (!access.ok) return access;
  const selection = organizationWorkspaceSelectionSchema.safeParse({ tenantId: input.tenantId });
  const parsed = organizationWorkspaceStorageSourceInputSchema.safeParse({
    group: input.group,
    source: input.source,
    subfolder: input.subfolder,
    objectsCopied: input.objectsCopied,
  });
  if (!selection.success || !parsed.success) return err(validation(INVALID_CHANGE, parsed.error?.flatten()));
  const { tenantId } = selection.data;
  const snapshot = await deps.workspaceStorageSources.read(tenantId);
  if (snapshot.organization?.id !== access.value.organizationId) return err(notFound('Workspace not found in this organization'));
  return changeSource(deps, tenantId, snapshot, {
    organizationId: access.value.organizationId,
    target: { source: parsed.data.source, subfolder: parsed.data.subfolder },
    objectsCopied: parsed.data.objectsCopied === true,
    actor: { side: 'organization', userId: octx.identity.userId, email: octx.identity.email },
  });
};

export const restoreWorkspaceStorageSource = async (
  ctx: Ctx,
  input: WorkspaceStorageSourceInput,
  deps: WorkspaceStorageSourceDeps,
): Promise<Result<StorageSourceChange, AppError>> => {
  const tenant = requireDirectGrant(ctx, authorizeTenant(ctx, 'tenant:config-source:write'), DIRECT_OWNER_REQUIRED);
  if (!tenant.ok) return tenant;
  const parsed = workspaceStorageSourceInputSchema.safeParse({ group: input.group, source: input.source, objectsCopied: input.objectsCopied });
  if (!parsed.success) return err(validation(INVALID_CHANGE));
  const snapshot = await deps.workspaceStorageSources.read(tenant.value);
  return changeSource(deps, tenant.value, snapshot, {
    organizationId: null,
    target: { source: 'workspace', subfolder: null },
    objectsCopied: parsed.data.objectsCopied === true,
    actor: { side: 'workspace', userId: ctx.identity.userId, email: ctx.identity.email },
  });
};

export const getWorkspaceStorageSource = async (
  ctx: Ctx,
  deps: Pick<WorkspaceStorageSourceDeps, 'workspaceStorageSources' | 'secretResolver'>,
): Promise<Result<WorkspaceStorageSourceStatus, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:read');
  if (!tenant.ok) return tenant;
  const snapshot = await deps.workspaceStorageSources.read(tenant.value);
  const configuration = await resolveStorageConfiguration(tenant.value, deps.secretResolver);
  return ok({
    source: snapshot.source,
    subfolder: snapshot.subfolder,
    organization: snapshot.organization === null ? null : { slug: snapshot.organization.slug, name: snapshot.organization.name },
    configured: configuration.ok,
  });
};
