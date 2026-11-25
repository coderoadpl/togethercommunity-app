import { and, eq } from 'drizzle-orm';

import {
  organizationSecretSchema,
  organizationStripeEndpointSchema,
  type StripeMode,
} from '#core/domain/index.js';
import type { OrganizationStripeRepository, OrganizationStripeModeState } from '#core/server/ports.js';

import { tenantConfigSources, tenants } from './app-schema.js';
import { boundedAdvisoryLock, lockWaitMs } from './bounded-advisory-lock.js';
import type { Db } from './client.js';
import { organizationAuditEvents, organizationMembers, organizationSecrets, organizationStripeEndpoints, organizations } from './organization-schema.js';

const keyFor = (mode: StripeMode) => mode === 'test' ? 'stripe.testRestrictedKey' as const : 'stripe.restrictedKey' as const;
const endpointScope = (organizationId: string, mode: StripeMode) => and(
  eq(organizationStripeEndpoints.organizationId, organizationId), eq(organizationStripeEndpoints.mode, mode),
);
const keyScope = (organizationId: string, mode: StripeMode) => and(
  eq(organizationSecrets.organizationId, organizationId), eq(organizationSecrets.key, keyFor(mode)),
);

const readMode = async (db: Db, organizationId: string, mode: StripeMode): Promise<OrganizationStripeModeState> => {
  const [configuration] = await db.select({ key: organizationSecrets, endpoint: organizationStripeEndpoints }).from(organizations)
    .leftJoin(organizationSecrets, and(eq(organizationSecrets.organizationId, organizations.id), eq(organizationSecrets.key, keyFor(mode))))
    .leftJoin(organizationStripeEndpoints, and(eq(organizationStripeEndpoints.organizationId, organizations.id), eq(organizationStripeEndpoints.mode, mode)))
    .where(eq(organizations.id, organizationId));
  const inheriting = await db.select({ tenantId: tenantConfigSources.tenantId }).from(tenantConfigSources)
    .innerJoin(tenants, eq(tenants.id, tenantConfigSources.tenantId))
    .where(and(eq(tenants.organizationId, organizationId), eq(tenantConfigSources.configGroup, `payments_${mode}`),
      eq(tenantConfigSources.source, 'organization'))).limit(1);
  return {
    key: configuration?.key == null ? null : organizationSecretSchema.parse(configuration.key),
    endpoint: configuration?.endpoint == null ? null : organizationStripeEndpointSchema.parse(configuration.endpoint),
    inherited: inheriting.length > 0,
  };
};

const lockOwner = async (tx: Db, organizationId: string, actorUserId: string) => {
  const [organization] = await tx.select({ status: organizations.status }).from(organizations)
    .where(eq(organizations.id, organizationId)).for('no key update');
  if (organization === undefined) return { status: 'organization_owner_required' } as const;
  if (organization.status === 'suspended') return { status: 'organization_suspended' } as const;
  const [owner] = await tx.select({ id: organizationMembers.id }).from(organizationMembers).where(and(
    eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.userId, actorUserId), eq(organizationMembers.role, 'owner'),
  ));
  return owner === undefined ? { status: 'organization_owner_required' } as const : { status: 'allowed' } as const;
};

export const createOrganizationStripeRepository = (db: Db, options: { lockWaitMs?: number } = {}): OrganizationStripeRepository => {
  const waits = { lockWaitMs: lockWaitMs(options.lockWaitMs), lockWaitAfterMs: null };
  const lockSlot = (tx: Db, organizationId: string, mode: StripeMode) =>
    boundedAdvisoryLock(tx, `organization-stripe-slot:${organizationId}:${mode}`, waits);

  return {
    readMode: (organizationId, mode) => readMode(db, organizationId, mode),
    configure: (organizationId, input) => db.transaction(async (tx) => {
      if (!await lockSlot(tx, organizationId, input.mode)) return { status: 'configuration_changed' } as const;
      const access = await lockOwner(tx, organizationId, input.actorUserId);
      if (access.status !== 'allowed') return access;
      const current = await readMode(tx, organizationId, input.mode);
      if (current.endpoint?.endpointId !== input.expectedEndpoint?.endpointId
        || current.endpoint?.updatedAt !== input.expectedEndpoint?.updatedAt
        || current.endpoint?.ciphertext !== input.expectedEndpoint?.ciphertext) {
        return { status: 'configuration_changed' } as const;
      }
      if (current.inherited && !input.sameAccountProven) return { status: 'provider_account_mismatch' } as const;
      const registered = await input.register();
      if (!registered.ok) return { status: 'provider_failed', error: registered.error } as const;
      const key = { ...input.key, organizationId, key: keyFor(input.mode) };
      await tx.insert(organizationSecrets).values(key).onConflictDoUpdate({
        target: [organizationSecrets.organizationId, organizationSecrets.key],
        set: { ciphertext: key.ciphertext, iv: key.iv, authTag: key.authTag, maskedPreview: key.maskedPreview, updatedAt: key.updatedAt },
      });
      const previous = input.sameAccountProven ? current.endpoint : null;
      const endpoint = {
        ...registered.value, organizationId, mode: input.mode,
        previousCiphertext: previous?.ciphertext ?? null,
        previousIv: previous?.iv ?? null,
        previousAuthTag: previous?.authTag ?? null,
        previousExpiresAt: previous === null ? null : new Date(Date.parse(registered.value.updatedAt) + 24 * 60 * 60 * 1000).toISOString(),
      };
      await tx.insert(organizationStripeEndpoints).values(endpoint).onConflictDoUpdate({
        target: [organizationStripeEndpoints.organizationId, organizationStripeEndpoints.mode], set: endpoint,
      });
      await tx.insert(organizationAuditEvents).values({ ...input.audit, organizationId });
      return { status: 'configured', state: await readMode(tx, organizationId, input.mode) } as const;
    }),
    reconcileConfiguration: (organizationId, input) => db.transaction(async (tx) => {
      if (!await lockSlot(tx, organizationId, input.mode)) return { status: 'busy' } as const;
      const [audit] = await tx.select({ id: organizationAuditEvents.id }).from(organizationAuditEvents)
        .where(and(eq(organizationAuditEvents.id, input.auditId), eq(organizationAuditEvents.organizationId, organizationId)));
      if (audit !== undefined) return { status: 'committed', state: await readMode(tx, organizationId, input.mode) } as const;
      return { status: 'rolled_back', endpointRemoved: await input.removeEndpoint() } as const;
    }),
    sweep: (organizationId, input) => db.transaction(async (tx) => {
      if (!await lockSlot(tx, organizationId, input.mode)) return { status: 'busy' } as const;
      return { status: 'swept', complete: await input.removeOrphans(await readMode(tx, organizationId, input.mode)) } as const;
    }),
    remove: (organizationId, input) => db.transaction(async (tx) => {
      if (!await lockSlot(tx, organizationId, input.mode)) return { status: 'configuration_changed' } as const;
      const access = await lockOwner(tx, organizationId, input.actorUserId);
      if (access.status !== 'allowed') return access;
      const current = await readMode(tx, organizationId, input.mode);
      if (current.inherited) return { status: 'config_inherited' } as const;
      const removed = await input.removeEndpoint(current);
      if (!removed.ok) return { status: 'provider_failed', error: removed.error } as const;
      await tx.delete(organizationStripeEndpoints).where(endpointScope(organizationId, input.mode));
      await tx.delete(organizationSecrets).where(keyScope(organizationId, input.mode));
      if (current.endpoint !== null || current.key !== null) await tx.insert(organizationAuditEvents).values({ ...input.audit, organizationId });
      return { status: 'removed' } as const;
    }),
  };
};
