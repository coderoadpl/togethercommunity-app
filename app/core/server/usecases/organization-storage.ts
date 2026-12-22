import {
  appError,
  err,
  ok,
  organizationRootStorageConfiguration,
  organizationStorageConfigurationInputSchema,
  organizationStorageConfigureInputSchema,
  organizationStorageLocationSchema,
  parseOrganizationStorageConfiguration,
  validation,
  type AppError,
  type OrganizationSecret,
  type OrganizationStorageLocation,
  type OrganizationStorageStatus,
  type ProviderDiagnostic,
  type Result,
} from '#core/domain/index.js';

import { authorizeOrganization, organizationSuspendedError } from '../authorize.js';
import type { OrganizationCtx } from '../context.js';
import type { Clock, IdGenerator, OrganizationStorageRepository, SecretCrypto, StorageProvider } from '../ports.js';

export interface OrganizationStorageDeps {
  organizationStorage: OrganizationStorageRepository;
  storage: Pick<StorageProvider, 'probe'>;
  secretCrypto: SecretCrypto;
  clock: Clock;
  ids: IdGenerator;
}

const INVALID_CONFIGURATION = 'Invalid organization storage configuration';

const storedLocation = (
  secret: OrganizationSecret | null,
  secretCrypto: Pick<SecretCrypto, 'decrypt'>,
): OrganizationStorageLocation | null => {
  if (secret === null) return null;
  const decrypted = secretCrypto.decrypt(secret);
  if (!decrypted.ok) return null;
  const configuration = parseOrganizationStorageConfiguration(decrypted.value);
  return configuration === null ? null : organizationStorageLocationSchema.parse(configuration);
};

export const getOrganizationStorage = async (
  octx: OrganizationCtx,
  input: { organizationId: string },
  deps: Pick<OrganizationStorageDeps, 'organizationStorage' | 'secretCrypto'>,
): Promise<Result<OrganizationStorageStatus, AppError>> => {
  const access = authorizeOrganization(octx, input.organizationId, 'organization:secret:read');
  if (!access.ok) return access;
  const state = await deps.organizationStorage.read(access.value.organizationId);
  return ok({
    connection: storedLocation(state.secret, deps.secretCrypto),
    updatedAt: state.secret?.updatedAt ?? null,
    inheritingWorkspaces: state.inheritingWorkspaces,
  });
};

export const probeOrganizationStorage = async (
  octx: OrganizationCtx,
  input: { organizationId: string; configuration: unknown },
  deps: Pick<OrganizationStorageDeps, 'storage'>,
): Promise<Result<{ diagnostic: ProviderDiagnostic }, AppError>> => {
  const access = authorizeOrganization(octx, input.organizationId, 'organization:secret:write');
  if (!access.ok) return access;
  const parsed = organizationStorageConfigurationInputSchema.safeParse(input.configuration);
  if (!parsed.success) return err(validation(INVALID_CONFIGURATION, parsed.error.flatten()));
  const probed = await deps.storage.probe(organizationRootStorageConfiguration(parsed.data));
  return probed.ok ? ok({ diagnostic: probed.value }) : probed;
};

export const configureOrganizationStorage = async (
  octx: OrganizationCtx,
  input: { organizationId: string; configuration: unknown },
  deps: OrganizationStorageDeps,
): Promise<Result<{ diagnostic: ProviderDiagnostic; status: OrganizationStorageStatus }, AppError>> => {
  const access = authorizeOrganization(octx, input.organizationId, 'organization:secret:write');
  if (!access.ok) return access;
  const parsed = organizationStorageConfigureInputSchema.safeParse(input.configuration);
  if (!parsed.success) return err(validation(INVALID_CONFIGURATION, parsed.error.flatten()));
  const { objectsCopied, ...configuration } = parsed.data;
  const probed = await deps.storage.probe(organizationRootStorageConfiguration(configuration));
  if (!probed.ok) return probed;
  const at = deps.clock.nowIso();
  const location = organizationStorageLocationSchema.parse(configuration);
  const result = await deps.organizationStorage.configure(access.value.organizationId, {
    secret: {
      id: deps.ids.nextId(),
      key: 's3.configuration',
      ...deps.secretCrypto.encrypt(JSON.stringify(configuration)),
      maskedPreview: '••••',
      updatedAt: at,
    },
    location,
    objectsCopied: objectsCopied === true,
    audit: {
      id: deps.ids.nextId(),
      kind: 'storage.configured',
      actorUserId: octx.identity.userId,
      actorEmail: octx.identity.email,
      actorKeyId: null,
      subjectTenantId: null,
      subjectUserId: null,
      at,
    },
  });
  switch (result.status) {
    case 'organization_suspended': return err(organizationSuspendedError());
    case 'inheriting_workspaces_present':
      return err(appError(
        'conflict',
        'Workspaces store their files in this storage; copy their objects to the new location and repeat the change with the objects-copied confirmation',
        { reason: 'inheriting_workspaces_present' },
      ));
    case 'configured':
      return ok({
        diagnostic: probed.value,
        status: { connection: location, updatedAt: at, inheritingWorkspaces: result.inheritingWorkspaces },
      });
  }
};
