import { and, count, eq } from 'drizzle-orm';

import {
  organizationSecretSchema,
  parseOrganizationStorageConfiguration,
  sameStorageLocation,
  STORAGE_CONFIG_GROUP,
  type OrganizationStorageLocation,
} from '#core/domain/index.js';
import type { OrganizationStorageRepository, SecretCrypto } from '#core/server/ports.js';

import type { Db } from './client.js';
import { lockOrganization } from './organizations.js';
import { organizationAuditEvents, organizationSecrets, tenantConfigSources, tenants } from './schema.js';

const STORAGE_SECRET_KEY = 's3.configuration';

const storageSecretRow = (organizationId: string) =>
  and(eq(organizationSecrets.organizationId, organizationId), eq(organizationSecrets.key, STORAGE_SECRET_KEY));

const countInheritingWorkspaces = async (db: Db, organizationId: string): Promise<number> => {
  const [row] = await db.select({ workspaces: count() }).from(tenantConfigSources)
    .innerJoin(tenants, eq(tenants.id, tenantConfigSources.tenantId))
    .where(and(eq(tenants.organizationId, organizationId), eq(tenantConfigSources.configGroup, STORAGE_CONFIG_GROUP)));
  return row?.workspaces ?? 0;
};

const keepsLocation = (
  stored: typeof organizationSecrets.$inferSelect | undefined,
  location: OrganizationStorageLocation,
  secretCrypto: Pick<SecretCrypto, 'decrypt'>,
): boolean => {
  if (stored === undefined) return false;
  const decrypted = secretCrypto.decrypt(stored);
  if (!decrypted.ok) return false;
  const current = parseOrganizationStorageConfiguration(decrypted.value);
  return current !== null && sameStorageLocation(current, location);
};

export const createOrganizationStorageRepository = (
  db: Db,
  secretCrypto: Pick<SecretCrypto, 'decrypt'>,
): OrganizationStorageRepository => ({
  read: async (organizationId) => {
    const [[secret], inheritingWorkspaces] = await Promise.all([
      db.select().from(organizationSecrets).where(storageSecretRow(organizationId)),
      countInheritingWorkspaces(db, organizationId),
    ]);
    return { secret: secret === undefined ? null : organizationSecretSchema.parse(secret), inheritingWorkspaces };
  },
  configure: (organizationId, { secret, location, objectsCopied, audit }) => db.transaction(async (tx) => {
    if ((await lockOrganization(tx, organizationId))?.status === 'suspended') return { status: 'organization_suspended' } as const;
    const inheritingWorkspaces = await countInheritingWorkspaces(tx, organizationId);
    const [stored] = await tx.select().from(organizationSecrets).where(storageSecretRow(organizationId));
    if (inheritingWorkspaces > 0 && !objectsCopied && !keepsLocation(stored, location, secretCrypto)) {
      return { status: 'inheriting_workspaces_present' } as const;
    }
    await tx.insert(organizationSecrets).values({ ...secret, organizationId })
      .onConflictDoUpdate({
        target: [organizationSecrets.organizationId, organizationSecrets.key],
        set: {
          ciphertext: secret.ciphertext,
          iv: secret.iv,
          authTag: secret.authTag,
          maskedPreview: secret.maskedPreview,
          updatedAt: secret.updatedAt,
        },
      });
    await tx.insert(organizationAuditEvents).values({ ...audit, organizationId, data: { ...location, objectsCopied } });
    return { status: 'configured', inheritingWorkspaces } as const;
  }, { isolationLevel: 'read committed' }),
});
