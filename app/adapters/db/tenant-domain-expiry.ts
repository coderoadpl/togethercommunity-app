import { and, eq, isNull, lte, sql } from 'drizzle-orm';

import { PENDING_CUSTOM_DOMAIN_TTL_MS } from '#core/domain/custom-domain.js';
import { assignmentsAfterRemoval } from '#core/domain/surface-domain.js';

import type { Db } from './client.js';
import { tenantDomainEvents, tenantDomains } from './schema.js';
import { lockSurfaceWorkspace, reconcileSurfaceAssignments } from './surface-assignment-repository.js';

export const domainOwnershipVerifiedAt = sql<string | null>`coalesce(
  "tenant_domains"."ownership_verified_at",
  (select "at" from "tenant_domain_events"
   where "id" = 'domain-ownership:' || "tenant_domains"."id"
     and "tenant_id" = "tenant_domains"."tenant_id")
)`;

export const expiredPendingDomainCondition = (at: string) => and(
  eq(tenantDomains.kind, 'custom'),
  eq(tenantDomains.verified, false),
  eq(tenantDomains.providerVerified, false),
  isNull(tenantDomains.verifiedAt),
  isNull(domainOwnershipVerifiedAt),
  lte(tenantDomains.createdAt, new Date(Date.parse(at) - PENDING_CUSTOM_DOMAIN_TTL_MS).toISOString()),
);

export const expirePendingDomain = async (
  tx: Db,
  tenantId: string,
  id: string,
  change: { at: string; eventId: string },
): Promise<boolean> => {
  if (!await lockSurfaceWorkspace(tx, tenantId)) return false;
  const [locked] = await tx.select({ id: tenantDomains.id }).from(tenantDomains)
    .where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.id, id))).for('update');
  if (locked === undefined) return false;
  const [eligible] = await tx.select({ domain: tenantDomains.domain }).from(tenantDomains).where(and(
    eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.id, id), expiredPendingDomainCondition(change.at),
  ));
  if (eligible === undefined) return false;
  await reconcileSurfaceAssignments(tx, tenantId,
    (current, domains) => assignmentsAfterRemoval(tenantId, current, domains, id),
    { id: change.eventId, actorUserId: null, at: change.at });
  await tx.delete(tenantDomains).where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.id, id)));
  await tx.insert(tenantDomainEvents).values({
    id: change.eventId, tenantId, domain: eligible.domain, kind: 'domain_removed',
    actorUserId: null, detail: 'pending_expired', at: change.at,
  });
  return true;
};

export const recordDomainOwnership = async (tx: Db, row: typeof tenantDomains.$inferSelect): Promise<void> => {
  if (row.ownershipVerifiedAt === null) return;
  await tx.insert(tenantDomainEvents).values({
    id: `domain-ownership:${row.id}`, tenantId: row.tenantId, domain: row.domain,
    kind: 'domain_ownership_verified', actorUserId: null, detail: row.id, at: row.ownershipVerifiedAt,
  }).onConflictDoNothing({ target: tenantDomainEvents.id });
};
