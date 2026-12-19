import { and, eq, inArray } from 'drizzle-orm';

import { organizationShippingReady, SHIPPING_CONFIG_GROUP, SHIPX_SLOT_KEYS } from '#core/domain/index.js';
import type { SecretCrypto, WorkspaceShippingSourceRepository } from '#core/server/ports.js';

import type { Db } from './client.js';
import { holdsDirectOwnerGrant, holdsOrganizationOwnership } from './organizations.js';
import { organizationAuditEvents, organizationSecrets, organizations, tenantAuditEvents, tenantConfigSources, tenants } from './schema.js';

const shippingSourceRow = (tenantId: string) =>
  and(eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, SHIPPING_CONFIG_GROUP));

export const createWorkspaceShippingSourceRepository = (
  db: Db,
  secretCrypto: Pick<SecretCrypto, 'decrypt'>,
): WorkspaceShippingSourceRepository => ({
  change: (tenantId, input) => db.transaction(async (tx) => {
    const [read] = await tx.select({ organizationId: tenants.organizationId }).from(tenants).where(eq(tenants.id, tenantId));
    const linked = read?.organizationId ?? null;
    if (input.actor.side === 'organization' && (linked === null || linked !== input.organizationId)) return { status: 'not_in_organization' } as const;
    if (linked === null) return { status: 'unchanged' } as const;
    const [organization] = await tx.select({
      status: organizations.status,
      shipxEnvironment: organizations.shipxEnvironment,
      shipxSender: organizations.shipxSender,
    }).from(organizations).where(eq(organizations.id, linked)).for('no key update');
    const [workspace] = await tx.select({ organizationId: tenants.organizationId }).from(tenants)
      .where(eq(tenants.id, tenantId)).for('no key update');
    if (workspace?.organizationId !== linked) return { status: 'configuration_changed' } as const;
    if (input.actor.side === 'organization') {
      if (organization?.status === 'suspended') return { status: 'organization_suspended' } as const;
      if (!await holdsOrganizationOwnership(tx, linked, input.actor.userId)) return { status: 'organization_owner_required' } as const;
    } else if (!await holdsDirectOwnerGrant(tx, tenantId, input.actor.userId)) {
      return { status: 'workspace_owner_required' } as const;
    }
    const [current] = await tx.select({ source: tenantConfigSources.source }).from(tenantConfigSources).where(shippingSourceRow(tenantId));
    const from = current?.source ?? 'workspace';
    if (from === input.source) return { status: 'unchanged' } as const;
    if (input.source === 'organization') {
      const secretRows = await tx.select({
        key: organizationSecrets.key,
        ciphertext: organizationSecrets.ciphertext,
        iv: organizationSecrets.iv,
        authTag: organizationSecrets.authTag,
      }).from(organizationSecrets)
        .where(and(eq(organizationSecrets.organizationId, linked), inArray(organizationSecrets.key, SHIPX_SLOT_KEYS)));
      const secrets: Partial<Record<string, string>> = {};
      for (const row of secretRows) {
        const decrypted = secretCrypto.decrypt(row);
        if (decrypted.ok) secrets[row.key] = decrypted.value;
      }
      if (organization === undefined || !organizationShippingReady({ ...organization, secrets })) {
        return { status: 'organization_shipping_unconfigured' } as const;
      }
      await tx.insert(tenantConfigSources).values({
        tenantId, configGroup: SHIPPING_CONFIG_GROUP, source: 'organization',
        updatedAt: input.organizationAudit.at, updatedByUserId: input.actor.userId,
      });
    } else {
      await tx.delete(tenantConfigSources).where(shippingSourceRow(tenantId));
    }
    await tx.insert(organizationAuditEvents).values({
      ...input.organizationAudit, organizationId: linked, data: { group: SHIPPING_CONFIG_GROUP, from, to: input.source },
    });
    await tx.insert(tenantAuditEvents).values({ ...input.tenantAudit, tenantId, reason: `${SHIPPING_CONFIG_GROUP}:${from}->${input.source}` });
    return { status: 'changed' } as const;
  }, { isolationLevel: 'read committed' }),
});
