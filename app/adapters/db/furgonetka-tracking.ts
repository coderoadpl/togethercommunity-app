import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, notInArray, or, sql } from 'drizzle-orm';
import { FURGONETKA_CONFIG_GROUP, mapShipmentTrackingStatus } from '#core/domain/index.js';
import type { FurgonetkaTrackingBinding, FurgonetkaTrackingJob, FurgonetkaTrackingRepository, FurgonetkaWebhookVersion } from '#core/server/furgonetka-tracking-ports.js';
import { tenantConfigSources, tenants } from './app-schema.js';
import type { Db } from './client.js';
import { furgonetkaSlots as slots, organizationFurgonetkaSlots as orgSlots } from './furgonetka-schema.js';
import { organizationAuditEvents, organizations } from './organization-schema.js';
import { orderShipmentTrackingEvents, orderShipments as shipments } from './shipx-schema.js';

const active = and(isNotNull(slots.companyId), isNotNull(slots.grant), eq(slots.reconnectRequired, false));
const activeWebhook = and(active, eq(slots.generation, slots.webhookGeneration));
const orgActive = and(isNotNull(orgSlots.companyId), isNotNull(orgSlots.grant), eq(orgSlots.reconnectRequired, false));
const orgActiveWebhook = and(orgActive, eq(orgSlots.generation, orgSlots.webhookGeneration));

const byBinding = (tenantId: string, binding: FurgonetkaTrackingBinding) => and(
  eq(slots.tenantId, tenantId),
  eq(slots.slot, binding.slot),
  eq(slots.companyId, binding.companyId),
  eq(slots.generation, binding.generation),
);
const byOrgBinding = (organizationId: string, binding: FurgonetkaTrackingBinding) => and(
  eq(orgSlots.organizationId, organizationId),
  eq(orgSlots.slot, binding.slot),
  eq(orgSlots.companyId, binding.companyId),
  eq(orgSlots.generation, binding.generation),
);
const byWebhookNonce = (table: typeof slots | typeof orgSlots, nonce: string | null) => sql`(
  CASE WHEN ${table.webhookGeneration} = ${table.generation} THEN ${table.webhookNonce} END
) IS NOT DISTINCT FROM ${nonce}`;
const byWebhookVersion = (tenantId: string, current: FurgonetkaWebhookVersion) =>
  and(byBinding(tenantId, current), byWebhookNonce(slots, current.nonce));
const byOrgWebhookVersion = (organizationId: string, current: FurgonetkaWebhookVersion) =>
  and(byOrgBinding(organizationId, current), byWebhookNonce(orgSlots, current.nonce));
const notInheritedSql = (tenantIdColumn: typeof slots.tenantId | typeof shipments.tenantId) => sql`NOT EXISTS (
  SELECT 1 FROM ${tenantConfigSources}
  WHERE ${tenantConfigSources.tenantId} = ${tenantIdColumn}
    AND ${tenantConfigSources.configGroup} = ${FURGONETKA_CONFIG_GROUP}
)`;
const furgonetkaSourceWhere = (tenantId: string) =>
  and(eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, FURGONETKA_CONFIG_GROUP));

const carrier = and(eq(shipments.provider, 'furgonetka'), isNotNull(shipments.providerShipmentId), isNotNull(shipments.boughtAt));
const byCompany = (tenantId: string, binding: FurgonetkaTrackingBinding) => and(
  carrier,
  eq(shipments.tenantId, tenantId),
  eq(shipments.environment, binding.slot),
  eq(shipments.organizationId, String(binding.companyId)),
);
const shift = (time: string, ms: number) => new Date(Date.parse(time) + ms).toISOString();
const recent = (now: string) => gt(shipments.boughtAt, shift(now, -30 * 24 * 60 * 60_000));
const bindingFields = { slot: slots.slot, companyId: slots.companyId, generation: slots.generation };
const orgBindingFields = { slot: orgSlots.slot, companyId: orgSlots.companyId, generation: orgSlots.generation };

export const createFurgonetkaTrackingRepository = (
  db: Db,
  logger: { warn(message: string): void } = { warn: (message) => { console.warn(message); } },
): FurgonetkaTrackingRepository => ({
  readWebhook: async (tenantId, slot) => db.transaction(async (tx) => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
    const [inherited] = await tx.select({ source: tenantConfigSources.source }).from(tenantConfigSources).where(furgonetkaSourceWhere(tenantId)).limit(1);
    if (inherited !== undefined) return 'inherited' as const;
    const [row] = await tx.select({ ...bindingFields, nonce: slots.webhookNonce, hash: slots.webhookHash, webhookGeneration: slots.webhookGeneration })
      .from(slots).where(and(active, eq(slots.tenantId, tenantId), eq(slots.slot, slot)));
    if (row?.companyId == null) return null;
    return {
      slot,
      companyId: row.companyId,
      generation: row.generation,
      nonce: row.generation === row.webhookGeneration ? row.nonce : null,
      hash: row.generation === row.webhookGeneration ? row.hash : null,
    };
  }, { isolationLevel: 'read committed' }),
  rotateWebhook: async (tenantId, current, nonce, hash) => db.transaction(async (tx) => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
    const [inherited] = await tx.select({ source: tenantConfigSources.source }).from(tenantConfigSources).where(furgonetkaSourceWhere(tenantId)).limit(1);
    if (inherited !== undefined) return 'inherited' as const;
    const [row] = await tx.update(slots).set({ webhookNonce: nonce, webhookHash: hash, webhookGeneration: current.generation })
      .where(and(active, byWebhookVersion(tenantId, current))).returning({ tenantId: slots.tenantId });
    return row !== undefined ? 'rotated' as const : 'conflict' as const;
  }, { isolationLevel: 'read committed' }),
  readOrganizationWebhook: async (organizationId, slot) => {
    const [row] = await db.select({
      ...orgBindingFields,
      nonce: orgSlots.webhookNonce,
      hash: orgSlots.webhookHash,
      webhookGeneration: orgSlots.webhookGeneration,
    }).from(orgSlots)
      .innerJoin(organizations, and(eq(organizations.id, orgSlots.organizationId), eq(organizations.status, 'active')))
      .where(and(orgActive, eq(orgSlots.organizationId, organizationId), eq(orgSlots.slot, slot)));
    if (row?.companyId == null) return null;
    return {
      slot,
      companyId: row.companyId,
      generation: row.generation,
      nonce: row.generation === row.webhookGeneration ? row.nonce : null,
      hash: row.generation === row.webhookGeneration ? row.hash : null,
    };
  },
  rotateOrganizationWebhook: async (organizationId, current, nonce, hash, audit) => db.transaction(async (tx) => {
    const [org] = await tx.select({ status: organizations.status }).from(organizations)
      .where(eq(organizations.id, organizationId)).for('no key update');
    if (org?.status !== 'active') return false;
    const [row] = await tx.update(orgSlots).set({ webhookNonce: nonce, webhookHash: hash, webhookGeneration: current.generation })
      .where(and(orgActive, byOrgWebhookVersion(organizationId, current))).returning({ organizationId: orgSlots.organizationId });
    if (row === undefined) return false;
    if (audit !== undefined) {
      await tx.insert(organizationAuditEvents).values({ ...audit, organizationId });
    }
    return true;
  }, { isolationLevel: 'read committed' }),
  findWebhook: async (hash) => {
    const [workspaceRow] = await db.select({ tenantId: slots.tenantId, ...bindingFields }).from(slots)
      .where(and(activeWebhook, eq(slots.webhookHash, hash), notInheritedSql(slots.tenantId)));
    if (workspaceRow?.companyId != null) {
      return {
        scope: 'workspace' as const,
        tenantId: workspaceRow.tenantId,
        binding: { slot: workspaceRow.slot, generation: workspaceRow.generation, companyId: workspaceRow.companyId },
      };
    }
    const [orgRow] = await db.select({ organizationId: orgSlots.organizationId, ...orgBindingFields }).from(orgSlots)
      .innerJoin(organizations, and(eq(organizations.id, orgSlots.organizationId), eq(organizations.status, 'active')))
      .where(and(orgActiveWebhook, eq(orgSlots.webhookHash, hash)));
    if (orgRow?.companyId != null) {
      return {
        scope: 'organization' as const,
        organizationId: orgRow.organizationId,
        binding: { slot: orgRow.slot, generation: orgRow.generation, companyId: orgRow.companyId },
      };
    }
    return null;
  },
  enqueue: (target, hash, packageId, now, notification) => db.transaction(async (tx) => {
    const fields = { tenantId: shipments.tenantId, orderId: shipments.orderId, trackingNumber: shipments.trackingNumber };
    const record = async (row: { tenantId: string; orderId: string; trackingNumber: string | null } | undefined) => {
      if (row === undefined || notification === undefined || packageId === null) return;
      await tx.insert(orderShipmentTrackingEvents).values({
        tenantId: row.tenantId, orderId: row.orderId, provider: 'furgonetka', environment: target.binding.slot,
        providerShipmentId: packageId, providerEventId: notification.providerEventId, rawStatus: notification.rawStatus,
        status: mapShipmentTrackingStatus('furgonetka', notification.rawStatus), occurredAt: notification.occurredAt, receivedAt: now,
        details: { source: 'webhook', trackingNumber: row.trackingNumber, event: notification.event },
      }).onConflictDoNothing();
    };
    if (target.scope === 'workspace') {
      const [slot] = await tx.select({ companyId: slots.companyId }).from(slots)
        .where(and(activeWebhook, byBinding(target.tenantId, target.binding), eq(slots.webhookHash, hash), notInheritedSql(slots.tenantId))).for('share');
      if (slot === undefined) return;
      const scope = byCompany(target.tenantId, target.binding);
      const eligible = packageId !== null ? eq(shipments.providerShipmentId, packageId) : and(recent(now), notInArray(shipments.status, ['delivered', 'canceled', 'returned']));
      const targets = tx.select({ id: shipments.id }).from(shipments).where(and(scope, eligible))
        .orderBy(sql`${shipments.trackingRefreshDueAt} ASC NULLS FIRST`, asc(shipments.updatedAt), asc(shipments.boughtAt), asc(shipments.id))
        .limit(packageId === null ? 12 : 1);
      const [updated] = await tx.update(shipments).set({ trackingRefreshDueAt: sql`greatest(${shipments.trackingRefreshDueAt}, ${shift(now, 1)}::timestamptz)` })
        .where(and(scope, sql`${shipments.id} IN (${targets})`)).returning(fields);
      await record(updated);
      return;
    }
    const [org] = await tx.select({ status: organizations.status }).from(organizations)
      .where(and(eq(organizations.id, target.organizationId), eq(organizations.status, 'active'))).for('share');
    if (org === undefined) return;
    const [orgSlot] = await tx.select({ companyId: orgSlots.companyId }).from(orgSlots)
      .where(and(orgActiveWebhook, byOrgBinding(target.organizationId, target.binding), eq(orgSlots.webhookHash, hash))).for('share');
    if (orgSlot === undefined) return;
    const orgScope = and(
      carrier,
      eq(shipments.environment, target.binding.slot),
      eq(shipments.organizationId, String(target.binding.companyId)),
    );
    const eligible = packageId !== null
      ? eq(shipments.providerShipmentId, packageId)
      : and(recent(now), notInArray(shipments.status, ['delivered', 'canceled', 'returned']));
    const matched = await tx.select({ id: shipments.id, tenantId: shipments.tenantId }).from(shipments)
      .innerJoin(tenants, and(eq(tenants.id, shipments.tenantId), eq(tenants.organizationId, target.organizationId)))
      .innerJoin(organizations, and(eq(organizations.id, tenants.organizationId), eq(organizations.status, 'active')))
      .innerJoin(tenantConfigSources, and(
        eq(tenantConfigSources.tenantId, tenants.id),
        eq(tenantConfigSources.configGroup, FURGONETKA_CONFIG_GROUP),
        eq(tenantConfigSources.source, 'organization'),
      ))
      .where(and(orgScope, eligible))
      .orderBy(sql`${shipments.trackingRefreshDueAt} ASC NULLS FIRST`, asc(shipments.updatedAt), asc(shipments.boughtAt), asc(shipments.id))
      .limit(packageId === null ? 12 : 2);
    if (matched.length === 0) return;
    if (packageId !== null) {
      if (matched.length > 1) {
        logger.warn('[organization-furgonetka-webhook] package-owner-conflict');
        return;
      }
      const [single] = matched;
      if (single === undefined) return;
      const [updated] = await tx.update(shipments).set({ trackingRefreshDueAt: sql`greatest(${shipments.trackingRefreshDueAt}, ${shift(now, 1)}::timestamptz)` })
        .where(and(orgScope, eq(shipments.tenantId, single.tenantId), eq(shipments.providerShipmentId, packageId), eq(shipments.id, single.id))).returning(fields);
      await record(updated);
      return;
    }
    const ids = matched.map((row) => row.id);
    await tx.update(shipments).set({ trackingRefreshDueAt: sql`greatest(${shipments.trackingRefreshDueAt}, ${shift(now, 1)}::timestamptz)` })
      .where(and(orgScope, inArray(shipments.id, ids)));
  }, { isolationLevel: 'read committed' }),
  listDue: async (now) => {
    const duePredicate = and(
      carrier,
      lte(shipments.trackingRefreshDueAt, now),
      or(isNull(shipments.operationStartedAt), lte(shipments.operationStartedAt, shift(now, -90_000))),
    );
    const [workspaceRows, orgRows] = await Promise.all([
      db.select({
        id: shipments.id,
        dueAt: shipments.trackingRefreshDueAt,
        tenantId: shipments.tenantId,
        orderId: shipments.orderId,
        ...bindingFields,
      }).from(shipments)
        .innerJoin(slots, and(eq(slots.tenantId, shipments.tenantId), eq(slots.slot, shipments.environment), sql`${slots.companyId}::text = ${shipments.organizationId}`))
        .where(and(activeWebhook, duePredicate, notInheritedSql(shipments.tenantId)))
        .orderBy(asc(shipments.trackingRefreshDueAt), asc(shipments.id))
        .limit(4),
      db.select({
        id: shipments.id,
        dueAt: shipments.trackingRefreshDueAt,
        organizationId: organizations.id,
        tenantId: shipments.tenantId,
        orderId: shipments.orderId,
        ...orgBindingFields,
      }).from(shipments)
        .innerJoin(tenants, eq(tenants.id, shipments.tenantId))
        .innerJoin(tenantConfigSources, and(
          eq(tenantConfigSources.tenantId, tenants.id),
          eq(tenantConfigSources.configGroup, FURGONETKA_CONFIG_GROUP),
          eq(tenantConfigSources.source, 'organization'),
        ))
        .innerJoin(organizations, and(eq(organizations.id, tenants.organizationId), eq(organizations.status, 'active')))
        .innerJoin(orgSlots, and(eq(orgSlots.organizationId, organizations.id), eq(orgSlots.slot, shipments.environment), sql`${orgSlots.companyId}::text = ${shipments.organizationId}`))
        .where(and(orgActiveWebhook, duePredicate))
        .orderBy(asc(shipments.trackingRefreshDueAt), asc(shipments.id))
        .limit(4),
    ]);
    type Candidate = { id: string; dueMs: number; job: FurgonetkaTrackingJob };
    const candidates: Candidate[] = [];
    for (const row of workspaceRows) {
      if (row.companyId === null) continue;
      candidates.push({
        id: row.id,
        dueMs: row.dueAt === null ? 0 : Date.parse(row.dueAt),
        job: { source: 'workspace', organizationId: null, tenantId: row.tenantId, orderId: row.orderId, binding: { companyId: row.companyId, slot: row.slot, generation: row.generation } },
      });
    }
    for (const row of orgRows) {
      if (row.companyId === null) continue;
      candidates.push({
        id: row.id,
        dueMs: row.dueAt === null ? 0 : Date.parse(row.dueAt),
        job: { source: 'organization', organizationId: row.organizationId, tenantId: row.tenantId, orderId: row.orderId, binding: { companyId: row.companyId, slot: row.slot, generation: row.generation } },
      });
    }
    candidates.sort((left, right) => left.dueMs - right.dueMs || left.id.localeCompare(right.id));
    return candidates.slice(0, 4).map((candidate) => candidate.job);
  },
  settle: async (tenantId, job, token, startedAt, retryAt) => {
    await db.update(shipments).set({ trackingRefreshDueAt: retryAt }).where(and(
      byCompany(tenantId, job.binding),
      eq(shipments.orderId, job.orderId),
      eq(shipments.operationToken, token),
      lte(shipments.trackingRefreshDueAt, startedAt),
    ));
  },
});
