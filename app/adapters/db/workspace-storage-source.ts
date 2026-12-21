import { and, eq } from 'drizzle-orm';

import {
  inheritedStorageUsable,
  parseOrganizationStorageConfiguration,
  sameWorkspaceStorageSource,
  STORAGE_CONFIG_GROUP,
  workspaceStorageSourceSchema,
  type WorkspaceStorageSource,
} from '#core/domain/index.js';
import type { SecretCrypto, WorkspaceStorageSourceRepository } from '#core/server/ports.js';

import type { Db } from './client.js';
import { effectiveSecretResolverOver } from './effective-secret-resolver.js';
import { holdsDirectOwnerGrant, holdsOrganizationOwnership } from './organizations.js';
import {
  organizationAuditEvents,
  organizations,
  organizationSecrets,
  tenantAuditEvents,
  tenantConfigSources,
  tenants,
} from './schema.js';
import { closeStorageFence } from './storage-source-fence.js';

const storageSourceRow = (tenantId: string) =>
  and(eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, STORAGE_CONFIG_GROUP));

const readSource = async (db: Db, tenantId: string): Promise<WorkspaceStorageSource> => {
  const [row] = await db.select({ subfolder: tenantConfigSources.subfolder }).from(tenantConfigSources).where(storageSourceRow(tenantId));
  return workspaceStorageSourceSchema.parse(
    row === undefined ? { source: 'workspace', subfolder: null } : { source: 'organization', subfolder: row.subfolder },
  );
};

const organizationStorageUsable = async (
  tx: Db,
  secretCrypto: Pick<SecretCrypto, 'decrypt'>,
  input: { organizationId: string; workspaceId: string; subfolder: string | null },
): Promise<boolean> => {
  const [secret] = await tx.select().from(organizationSecrets).where(and(
    eq(organizationSecrets.organizationId, input.organizationId),
    eq(organizationSecrets.key, 's3.configuration'),
  ));
  if (secret === undefined) return false;
  const decrypted = secretCrypto.decrypt(secret);
  if (!decrypted.ok) return false;
  const configuration = parseOrganizationStorageConfiguration(decrypted.value);
  return configuration !== null && inheritedStorageUsable(configuration, input);
};

const describe = ({ source, subfolder }: WorkspaceStorageSource): string => subfolder === null ? source : `${source}/${subfolder}`;

export const createWorkspaceStorageSourceRepository = (
  db: Db,
  secretCrypto: SecretCrypto,
  options: { fenceWaitMs?: number } = {},
): WorkspaceStorageSourceRepository => ({
  read: async (tenantId) => {
    const [[workspace], source] = await Promise.all([
      db.select({ id: organizations.id, slug: organizations.slug, name: organizations.name }).from(tenants)
        .innerJoin(organizations, eq(organizations.id, tenants.organizationId))
        .where(eq(tenants.id, tenantId)),
      readSource(db, tenantId),
    ]);
    return { ...source, organization: workspace ?? null };
  },
  change: (tenantId, input) => db.transaction(async (tx) => {
    const [read] = await tx.select({ organizationId: tenants.organizationId }).from(tenants).where(eq(tenants.id, tenantId));
    const linked = read?.organizationId ?? null;
    if (input.actor.side === 'organization' && (linked === null || linked !== input.organizationId)) return { status: 'not_in_organization' } as const;
    if (linked === null) return { status: 'unchanged' } as const;
    if (!await closeStorageFence(tx, tenantId, options.fenceWaitMs)) return { status: 'storage_busy' } as const;
    const blocked = input.storedObjectsCheck === null ? null : await input.storedObjectsCheck(effectiveSecretResolverOver(secretCrypto)(tx));
    if (blocked !== null) return { status: blocked } as const;
    const [organization] = await tx.select({ status: organizations.status })
      .from(organizations).where(eq(organizations.id, linked)).for('no key update');
    const [workspace] = await tx.select({ organizationId: tenants.organizationId }).from(tenants)
      .where(eq(tenants.id, tenantId)).for('no key update');
    if (workspace?.organizationId !== linked) return { status: 'configuration_changed' } as const;
    if (input.actor.side === 'organization') {
      if (organization?.status === 'suspended') return { status: 'organization_suspended' } as const;
      if (!await holdsOrganizationOwnership(tx, linked, input.actor.userId)) return { status: 'organization_owner_required' } as const;
    } else if (!await holdsDirectOwnerGrant(tx, tenantId, input.actor.userId)) {
      return { status: 'workspace_owner_required' } as const;
    }
    const current = await readSource(tx, tenantId);
    if (!sameWorkspaceStorageSource(current, input.expected)) return { status: 'configuration_changed' } as const;
    if (sameWorkspaceStorageSource(current, input.target)) return { status: 'unchanged' } as const;
    if (input.target.source === 'organization') {
      const { subfolder } = input.target;
      if (!await organizationStorageUsable(tx, secretCrypto, { organizationId: linked, workspaceId: tenantId, subfolder })) {
        return { status: 'organization_storage_unconfigured' } as const;
      }
      const stamp = { updatedAt: input.organizationAudit.at, updatedByUserId: input.actor.userId };
      await tx.insert(tenantConfigSources)
        .values({ tenantId, configGroup: STORAGE_CONFIG_GROUP, source: 'organization', subfolder, ...stamp })
        .onConflictDoUpdate({
          target: [tenantConfigSources.tenantId, tenantConfigSources.configGroup],
          set: { subfolder, ...stamp },
        });
    } else {
      await tx.delete(tenantConfigSources).where(storageSourceRow(tenantId));
    }
    await tx.insert(organizationAuditEvents).values({
      ...input.organizationAudit,
      organizationId: linked,
      data: { group: STORAGE_CONFIG_GROUP, from: current.source, to: input.target.source, subfolder: input.target.subfolder },
    });
    await tx.insert(tenantAuditEvents).values({
      ...input.tenantAudit, tenantId, reason: `${STORAGE_CONFIG_GROUP}:${describe(current)}->${describe(input.target)}`,
    });
    return { status: 'changed' } as const;
  }, { isolationLevel: 'read committed' }),
});
