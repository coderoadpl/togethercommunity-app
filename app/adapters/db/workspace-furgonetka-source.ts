import { and, eq, inArray } from 'drizzle-orm';

import {
  FURGONETKA_APP_KEYS,
  furgonetkaAppSchema,
  furgonetkaEnvelopeSchema,
  furgonetkaTokensSchema,
} from '#core/domain/furgonetka.js';
import {
  FURGONETKA_CONFIG_GROUP,
  organizationFurgonetkaReady,
  type OrganizationFurgonetkaSlotState,
} from '#core/domain/index.js';
import type { Clock, SecretCrypto, WorkspaceFurgonetkaSourceRepository } from '#core/server/ports.js';

import type { Db } from './client.js';
import { holdsDirectOwnerGrant, holdsOrganizationOwnership } from './organizations.js';
import {
  organizationAuditEvents,
  organizationFurgonetkaSlots,
  organizations,
  organizationSecrets,
  tenantAuditEvents,
  tenantConfigSources,
  tenants,
} from './schema.js';

const furgonetkaSourceRow = (tenantId: string) =>
  and(eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, FURGONETKA_CONFIG_GROUP));

const ALL_FURGONETKA_SECRET_KEYS = [
  FURGONETKA_APP_KEYS.sandbox.clientId,
  FURGONETKA_APP_KEYS.sandbox.clientSecret,
  FURGONETKA_APP_KEYS.production.clientId,
  FURGONETKA_APP_KEYS.production.clientSecret,
] as const;

const decryptGrantValid = (grant: unknown, secretCrypto: Pick<SecretCrypto, 'decrypt'>): boolean => {
  const envelope = furgonetkaEnvelopeSchema.safeParse(grant);
  if (!envelope.success) return false;
  const decrypted = secretCrypto.decrypt(envelope.data);
  if (!decrypted.ok) return false;
  try {
    const raw: unknown = JSON.parse(decrypted.value);
    return furgonetkaTokensSchema.safeParse(raw).success;
  } catch {
    return false;
  }
};

export const createWorkspaceFurgonetkaSourceRepository = (
  db: Db,
  secretCrypto: Pick<SecretCrypto, 'decrypt'>,
  clock: Clock,
): WorkspaceFurgonetkaSourceRepository => ({
  change: (tenantId, input) => db.transaction(async (tx) => {
    const [read] = await tx.select({ organizationId: tenants.organizationId }).from(tenants).where(eq(tenants.id, tenantId));
    const linked = read?.organizationId ?? null;
    if (input.actor.side === 'organization' && (linked === null || linked !== input.organizationId)) return { status: 'not_in_organization' } as const;
    if (linked === null) return { status: 'unchanged' } as const;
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
    const [current] = await tx.select({ source: tenantConfigSources.source }).from(tenantConfigSources).where(furgonetkaSourceRow(tenantId));
    const from = current?.source ?? 'workspace';
    if (from === input.source) return { status: 'unchanged' } as const;
    if (input.source === 'organization') {
      const [slotRows, secretRows] = await Promise.all([
        tx.select().from(organizationFurgonetkaSlots).where(eq(organizationFurgonetkaSlots.organizationId, linked)),
        tx.select().from(organizationSecrets).where(and(
          eq(organizationSecrets.organizationId, linked),
          inArray(organizationSecrets.key, [...ALL_FURGONETKA_SECRET_KEYS]),
        )),
      ]);
      const decryptedSecrets: Partial<Record<string, string>> = {};
      for (const row of secretRows) {
        const decrypted = secretCrypto.decrypt(row);
        if (decrypted.ok) decryptedSecrets[row.key] = decrypted.value;
      }
      const slotStates: OrganizationFurgonetkaSlotState[] = slotRows.map((row) => {
        const keys = FURGONETKA_APP_KEYS[row.slot];
        const hasApp = furgonetkaAppSchema.safeParse({
          clientId: decryptedSecrets[keys.clientId],
          clientSecret: decryptedSecrets[keys.clientSecret],
        }).success;
        return {
          hasApp,
          hasGrant: decryptGrantValid(row.grant, secretCrypto),
          companyId: row.companyId,
          reconnectRequired: row.reconnectRequired,
          refreshClaimUntil: row.refreshClaimUntil,
          defaults: row.defaults,
        };
      });
      if (organization === undefined || !organizationFurgonetkaReady({
        status: organization.status,
        nowMs: Date.parse(clock.nowIso()),
        slots: slotStates,
      })) {
        return { status: 'organization_furgonetka_unconfigured' } as const;
      }
      await tx.insert(tenantConfigSources).values({
        tenantId,
        configGroup: FURGONETKA_CONFIG_GROUP,
        source: 'organization',
        updatedAt: input.organizationAudit.at,
        updatedByUserId: input.actor.userId,
      });
    } else {
      await tx.delete(tenantConfigSources).where(furgonetkaSourceRow(tenantId));
    }
    await tx.insert(organizationAuditEvents).values({
      ...input.organizationAudit, organizationId: linked, data: { group: FURGONETKA_CONFIG_GROUP, from, to: input.source },
    });
    await tx.insert(tenantAuditEvents).values({ ...input.tenantAudit, tenantId, reason: `${FURGONETKA_CONFIG_GROUP}:${from}->${input.source}` });
    return { status: 'changed' } as const;
  }, { isolationLevel: 'read committed' }),
});
