import { and, asc, eq, gt, isNotNull, isNull, lte, notInArray, or, sql } from 'drizzle-orm';
import type { FurgonetkaTrackingBinding, FurgonetkaTrackingRepository } from '#core/server/furgonetka-tracking-ports.js';
import type { Db } from './client.js';
import { furgonetkaSlots as slots } from './furgonetka-schema.js';
import { orderShipments as shipments } from './shipx-schema.js';

const active = and(isNotNull(slots.companyId), isNotNull(slots.grant), eq(slots.reconnectRequired, false));
const activeWebhook = and(active, eq(slots.generation, slots.webhookGeneration));
const byBinding = (tenantId: string, binding: FurgonetkaTrackingBinding) => and(eq(slots.tenantId, tenantId),
  eq(slots.slot, binding.slot), eq(slots.companyId, binding.companyId), eq(slots.generation, binding.generation));
const carrier = and(eq(shipments.provider, 'furgonetka'), isNotNull(shipments.providerShipmentId), isNotNull(shipments.boughtAt));
const byCompany = (tenantId: string, binding: FurgonetkaTrackingBinding) => and(carrier, eq(shipments.tenantId, tenantId),
  eq(shipments.environment, binding.slot), eq(shipments.organizationId, String(binding.companyId)));
const shift = (time: string, ms: number) => new Date(Date.parse(time) + ms).toISOString();
const recent = (now: string) => gt(shipments.boughtAt, shift(now, -30 * 24 * 60 * 60_000));
const bindingFields = { slot: slots.slot, companyId: slots.companyId, generation: slots.generation };

export const createFurgonetkaTrackingRepository = (db: Db): FurgonetkaTrackingRepository => ({
  readWebhook: async (tenantId, slot) => {
    const [row] = await db.select({ ...bindingFields, nonce: slots.webhookNonce, hash: slots.webhookHash, webhookGeneration: slots.webhookGeneration })
      .from(slots).where(and(active, eq(slots.tenantId, tenantId), eq(slots.slot, slot)));
    if (row?.companyId == null) return null;
    return { slot, companyId: row.companyId, generation: row.generation,
      nonce: row.generation === row.webhookGeneration ? row.nonce : null, hash: row.generation === row.webhookGeneration ? row.hash : null };
  },
  rotateWebhook: async (tenantId, binding, nonce, hash) => {
    const [row] = await db.update(slots).set({ webhookNonce: nonce, webhookHash: hash, webhookGeneration: binding.generation })
      .where(and(active, byBinding(tenantId, binding))).returning({ tenantId: slots.tenantId });
    return row !== undefined;
  },
  findWebhook: async (hash) => {
    const [row] = await db.select({ tenantId: slots.tenantId, ...bindingFields }).from(slots)
      .where(and(activeWebhook, eq(slots.webhookHash, hash)));
    return row?.companyId == null ? null : { tenantId: row.tenantId, binding: { slot: row.slot, generation: row.generation, companyId: row.companyId } };
  },
  enqueue: (tenantId, binding, hash, packageId, now) => db.transaction(async (tx) => {
    const [slot] = await tx.select({ companyId: slots.companyId }).from(slots)
      .where(and(activeWebhook, byBinding(tenantId, binding), eq(slots.webhookHash, hash))).for('share');
    if (slot === undefined) return;
    const scope = byCompany(tenantId, binding);
    const eligible = packageId !== null ? eq(shipments.providerShipmentId, packageId) : and(recent(now), notInArray(shipments.status, ['delivered', 'canceled', 'returned']));
    const targets = tx.select({ id: shipments.id }).from(shipments).where(and(scope, eligible))
      .orderBy(sql`${shipments.trackingRefreshDueAt} ASC NULLS FIRST`, asc(shipments.updatedAt), asc(shipments.boughtAt), asc(shipments.id))
      .limit(packageId === null ? 12 : 1);
    await tx.update(shipments).set({ trackingRefreshDueAt: sql`greatest(${shipments.trackingRefreshDueAt}, ${shift(now, 1)}::timestamptz)` })
      .where(and(scope, sql`${shipments.id} IN (${targets})`));
  }),
  listDue: async (now) => {
    const rows = await db.select({ tenantId: shipments.tenantId, orderId: shipments.orderId, ...bindingFields }).from(shipments)
      .innerJoin(slots, and(eq(slots.tenantId, shipments.tenantId), eq(slots.slot, shipments.environment), sql`${slots.companyId}::text = ${shipments.organizationId}`))
      .where(and(activeWebhook, carrier, recent(now), lte(shipments.trackingRefreshDueAt, now),
        or(isNull(shipments.operationStartedAt), lte(shipments.operationStartedAt, shift(now, -90_000)))))
      .orderBy(asc(shipments.trackingRefreshDueAt), asc(shipments.id)).limit(4);
    return rows.flatMap(({ tenantId, orderId, companyId, slot, generation }) => companyId === null ? [] : [{ tenantId, orderId, binding: { companyId, slot, generation } }]);
  },
  settle: async (tenantId, job, token, startedAt, retryAt) => {
    await db.update(shipments).set({ trackingRefreshDueAt: retryAt }).where(and(byCompany(tenantId, job.binding), eq(shipments.orderId, job.orderId),
      eq(shipments.operationToken, token), lte(shipments.trackingRefreshDueAt, startedAt)));
  },
});
