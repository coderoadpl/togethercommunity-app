import { and, eq, gt, isNotNull, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { furgonetkaCompanyIdSchema } from '#core/domain/furgonetka.js';
import { furgonetkaChargeIntentSchema, furgonetkaConsentIntentSchema, furgonetkaPackageIdSchema, furgonetkaStageIntentSchema, furgonetkaTrackingStateSchema } from '#core/domain/furgonetka-fulfilment.js';
import { FURGONETKA_CONFIG_GROUP, orderShipmentAllowed, orderShippingSchema } from '#core/domain/index.js';
import type { FurgonetkaClaim, FurgonetkaShipmentRecord, FurgonetkaShipmentRepository } from '#core/server/furgonetka-shipment-ports.js';
import { orders, tenantConfigSources, tenants } from './app-schema.js';
import type { Db } from './client.js';
import { furgonetkaSlots, organizationFurgonetkaSlots } from './furgonetka-schema.js';
import { organizations } from './organization-schema.js';
import { orderShipmentEvents, orderShipments } from './shipx-schema.js';

const rows = orderShipments;
const leaseMs = 90_000;
const leaseStart = (now: string) => new Date(Date.parse(now) - leaseMs).toISOString();
const iso = (value: string | null) => value === null ? null : new Date(value).toISOString();
const toShipment = (row: typeof rows.$inferSelect): FurgonetkaShipmentRecord => ({
  orderId: row.orderId, slot: row.environment, companyId: furgonetkaCompanyIdSchema.parse(Number(row.organizationId)),
  packageId: furgonetkaPackageIdSchema.nullable().parse(row.providerShipmentId),
  stage: furgonetkaStageIntentSchema.nullable().parse(row.furgonetkaStage),
  charge: furgonetkaChargeIntentSchema.nullable().parse(row.furgonetkaCharge),
  token: row.operationToken, stageAttemptedAt: iso(row.createAttemptedAt), boughtAt: iso(row.boughtAt),
  consent: furgonetkaConsentIntentSchema.nullable().parse(row.furgonetkaConsent),
  trackingNumber: row.trackingNumber,
  tracking: row.trackingObservedAt === null ? null : {
    trackingState: furgonetkaTrackingStateSchema.parse(row.status), trackingObservedAt: new Date(row.trackingObservedAt).toISOString(),
  },
});

const byOrder = (tenantId: string, orderId: string) => and(eq(rows.tenantId, tenantId), eq(rows.orderId, orderId));
const byProvider = (tenantId: string, orderId: string) => and(byOrder(tenantId, orderId), eq(rows.provider, 'furgonetka'));
const leaseFree = (now: string) => or(isNull(rows.operationStartedAt), lte(rows.operationStartedAt, leaseStart(now)));
const owned = (tenantId: string, claim: FurgonetkaClaim) =>
  and(byProvider(tenantId, claim.orderId), eq(rows.operationToken, claim.token), gt(rows.operationStartedAt, leaseStart(claim.now)));
const beforeStage = and(isNull(rows.furgonetkaStage), isNull(rows.createAttemptedAt), isNull(rows.providerShipmentId), isNull(rows.furgonetkaCharge));

type EventType = typeof orderShipmentEvents.$inferInsert.type;
const event = async (tx: Db, row: typeof rows.$inferSelect, type: EventType, audit: Pick<FurgonetkaClaim, 'actorUserId' | 'now'>, token: string | null, details?: typeof orderShipmentEvents.$inferInsert.details) => {
  const charge = row.furgonetkaCharge;
  await tx.insert(orderShipmentEvents).values({
    tenantId: row.tenantId, orderId: row.orderId, provider: 'furgonetka', providerShipmentId: row.providerShipmentId,
    type, actorUserId: audit.actorUserId, operationToken: token, createdAt: audit.now,
    details: type === 'attempt_marked' ? row.furgonetkaStage : type === 'charge_intended' && charge !== null ? { uuid: charge.uuid, grossCents: charge.grossCents } : details === undefined ? null : { ...details, slot: row.environment, companyId: row.organizationId },
  });
};

export const discardUnattemptedFurgonetkaShipment = async (
  tx: Db,
  tenantId: string,
  orderId: string,
  audit: Pick<FurgonetkaClaim, 'actorUserId' | 'now'>,
  details?: typeof orderShipmentEvents.$inferInsert.details,
): Promise<'discarded' | 'lease_held' | 'not_discardable'> => {
  const placeholder = and(byProvider(tenantId, orderId), beforeStage, eq(rows.status, 'creating'),
    isNull(rows.furgonetkaConsent), isNull(rows.boughtAt), isNull(rows.labelFetchedAt),
    isNull(rows.trackingNumber), isNull(rows.trackingObservedAt), isNull(rows.trackingRefreshDueAt),
    or(and(isNull(rows.operationToken), isNull(rows.operationStartedAt)),
      and(isNotNull(rows.operationToken), isNotNull(rows.operationStartedAt))));
  const available = leaseFree(audit.now);
  const [candidate] = await tx.select({ leaseFree: sql<boolean>`${available}` }).from(rows).where(placeholder).for('update');
  if (candidate === undefined) return 'not_discardable';
  if (!candidate.leaseFree) return 'lease_held';
  const [removed] = await tx.delete(rows).where(and(placeholder, available)).returning();
  if (removed === undefined) return 'not_discardable';
  await event(tx, removed, 'attempt_discarded', audit, null, details);
  return 'discarded';
};

export const createFurgonetkaShipmentRepository = (db: Db): FurgonetkaShipmentRepository => {
  const step = (tenantId: string, claim: FurgonetkaClaim, expected: SQL | undefined, patch: PgUpdateSetSource<typeof rows>, type: EventType, details?: typeof orderShipmentEvents.$inferInsert.details) => db.transaction(async (tx) => {
    if (type === 'attempt_marked' || type === 'charge_intended') {
      const [order] = await tx.select({ status: orders.status, fulfilmentStatus: orders.fulfilmentStatus })
        .from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, claim.orderId))).for('update');
      if (order === undefined || !orderShipmentAllowed(order).ok) return false;
    }
    const [row] = await tx.update(rows).set({ ...patch, updatedAt: claim.now }).where(and(owned(tenantId, claim), expected)).returning();
    if (row === undefined) return false;
    await event(tx, row, type, claim, claim.token, details);
    return true;
  }, { isolationLevel: 'read committed' });
  const sameGeneration = (
    tenantId: string,
    generation: string,
    expectedSource?: { source: 'workspace' } | { source: 'organization'; organizationId: string },
  ) => {
    const workspaceMatches = sql`(NOT EXISTS (
      SELECT 1 FROM ${tenantConfigSources}
      WHERE ${tenantConfigSources.tenantId} = ${tenantId}
        AND ${tenantConfigSources.configGroup} = ${FURGONETKA_CONFIG_GROUP}
    ) AND EXISTS (
      SELECT 1 FROM ${furgonetkaSlots}
      WHERE ${furgonetkaSlots.tenantId} = ${tenantId}
        AND ${furgonetkaSlots.slot} = ${rows.environment}
        AND ${furgonetkaSlots.generation} = ${generation}
        AND ${furgonetkaSlots.companyId}::text = ${rows.organizationId}
    ))`;
    const organizationMatches = (organizationId?: string) => sql`EXISTS (
      SELECT 1 FROM ${tenants}
      INNER JOIN ${tenantConfigSources}
        ON ${tenantConfigSources.tenantId} = ${tenants.id}
        AND ${tenantConfigSources.configGroup} = ${FURGONETKA_CONFIG_GROUP}
        AND ${tenantConfigSources.source} = 'organization'
      INNER JOIN ${organizations}
        ON ${organizations.id} = ${tenants.organizationId}
        AND ${organizations.status} = 'active'
        ${organizationId === undefined ? sql`` : sql`AND ${organizations.id} = ${organizationId}`}
      INNER JOIN ${organizationFurgonetkaSlots}
        ON ${organizationFurgonetkaSlots.organizationId} = ${organizations.id}
        AND ${organizationFurgonetkaSlots.slot} = ${rows.environment}
        AND ${organizationFurgonetkaSlots.generation} = ${generation}
        AND ${organizationFurgonetkaSlots.companyId}::text = ${rows.organizationId}
      WHERE ${tenants.id} = ${tenantId}
    )`;
    if (expectedSource?.source === 'workspace') return workspaceMatches;
    if (expectedSource?.source === 'organization') return organizationMatches(expectedSource.organizationId);
    return sql`(${workspaceMatches} OR ${organizationMatches()})`;
  };
  return {
    findByOrder: async (tenantId, orderId) => {
      const [row] = await db.select().from(rows).where(byProvider(tenantId, orderId)).limit(1);
      return row === undefined ? null : toShipment(row);
    },
    acquire: (tenantId, input) => db.transaction(async (tx) => {
      const [order] = await tx.select({ status: orders.status, fulfilmentStatus: orders.fulfilmentStatus, mode: orders.mode, provider: orders.provider, shipping: orders.shipping })
        .from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, input.orderId))).for('update');
      if (order === undefined) return { kind: 'order_changed' };
      const shipping = orderShippingSchema.safeParse(order.shipping);
      const slot = order.mode === 'test' || order.provider === 'simulated' ? 'sandbox' : 'production';
      if (slot !== input.slot || !shipping.success || shipping.data.carrier !== 'furgonetka' || shipping.data.furgonetka?.companyId !== input.companyId
        || !input.matchesOrder({ ...order, shipping: shipping.data })) return { kind: 'order_changed' };
      const [current] = await tx.select().from(rows).where(byOrder(tenantId, input.orderId)).for('update');
      if (current?.provider === 'inpost_shipx') return { kind: 'other_provider' };
      if (current !== undefined && (current.environment !== input.slot || current.organizationId !== String(input.companyId))) return { kind: 'other_account' };
      const lease = { operationToken: input.token, operationStartedAt: input.now };
      if (current === undefined) {
        if (input.trackingOnly === true || !orderShipmentAllowed(order).ok) return { kind: 'order_changed' };
        const [inserted] = await tx.insert(rows).values({
          id: input.id, tenantId, orderId: input.orderId, provider: 'furgonetka', environment: input.slot,
          organizationId: String(furgonetkaCompanyIdSchema.parse(input.companyId)), status: 'creating', ...lease, createdAt: input.now, updatedAt: input.now,
        }).returning();
        if (inserted === undefined) throw new Error('Furgonetka claim was not inserted');
        await event(tx, inserted, 'attempt_claimed', input, input.token);
        return { kind: 'acquired', shipment: toShipment(inserted) };
      }
      const due = input.trackingOnly === true ? and(isNotNull(rows.boughtAt), lte(rows.trackingRefreshDueAt, input.now)) : undefined;
      const [taken] = await tx.update(rows).set(lease).where(and(byProvider(tenantId, input.orderId), leaseFree(input.now), due)).returning();
      if (taken === undefined) return { kind: 'lease_held' };
      await event(tx, taken, current.operationToken === null ? 'attempt_claimed' : 'lease_taken_over', input, input.token);
      return { kind: 'acquired', shipment: toShipment(taken) };
    }, { isolationLevel: 'read committed' }),
    beginStage: (tenantId, claim, intent) => step(tenantId, claim, beforeStage,
      { furgonetkaStage: furgonetkaStageIntentSchema.parse(intent), createAttemptedAt: claim.now, status: 'unconfirmed' }, 'attempt_marked'),
    recordPackage: (tenantId, claim, packageId, adopted) => step(tenantId, claim, and(isNotNull(rows.furgonetkaStage), isNull(rows.providerShipmentId)),
      { providerShipmentId: furgonetkaPackageIdSchema.parse(packageId), status: 'staged' }, adopted ? 'shipment_adopted' : 'shipment_created'),
    failCharge: (tenantId, claim, uuid) => step(tenantId, claim, and(isNull(rows.boughtAt), sql`${rows.furgonetkaCharge}->>'uuid' = ${uuid}`,
      sql`${rows.furgonetkaCharge}->>'failed' IS NULL`),
      { furgonetkaCharge: sql`${rows.furgonetkaCharge} || '{"failed":true}'::jsonb`, status: 'charge_failed' }, 'payment_failed', { uuid, reason: 'terminal_unpaid' }),
    beginCharge: (tenantId, claim, intent) => step(tenantId, claim, and(isNotNull(rows.providerShipmentId), isNotNull(rows.furgonetkaStage),
      or(isNull(rows.furgonetkaCharge), sql`${rows.furgonetkaCharge}->>'failed' = 'true'`), isNull(rows.boughtAt), isNull(rows.furgonetkaConsent)),
      { furgonetkaCharge: furgonetkaChargeIntentSchema.parse(intent), status: 'charge_pending' }, 'charge_intended'),
    releaseRejectedCharge: (tenantId, claim, uuid, previous) => step(tenantId, claim, and(isNull(rows.boughtAt), sql`${rows.furgonetkaCharge}->>'uuid' = ${uuid}`),
      { furgonetkaCharge: previous, status: previous === null ? 'staged' : 'charge_failed' }, 'payment_failed', { uuid, reason: 'regulations_required' }),
    confirmBought: (tenantId, claim) => step(tenantId, claim, and(isNotNull(rows.furgonetkaCharge), isNull(rows.boughtAt), sql`${rows.furgonetkaCharge}->>'failed' IS NULL`),
      { boughtAt: claim.now, status: 'bought' }, 'offer_bought'),
    recordTracking: (tenantId, claim, trackingNumber) => step(tenantId, claim, and(isNotNull(rows.boughtAt), isNull(rows.trackingNumber)),
      { trackingNumber }, 'status_refreshed'),
    recordTrackingStatus: (tenantId, claim, observation, generation) => step(tenantId, claim, and(isNotNull(rows.boughtAt),
      or(isNull(rows.trackingObservedAt), lt(rows.trackingObservedAt, observation.trackingObservedAt)),
      sameGeneration(tenantId, generation)),
      { status: observation.trackingState, trackingObservedAt: observation.trackingObservedAt }, 'status_refreshed', observation),
    beginConsent: (tenantId, claim, intent, expectedSource) => step(tenantId, claim,
      and(isNotNull(rows.providerShipmentId), isNull(rows.boughtAt), isNull(rows.furgonetkaConsent), sameGeneration(tenantId, intent.generation, expectedSource)),
      { furgonetkaConsent: furgonetkaConsentIntentSchema.parse(intent) }, 'regulations_intended', { terms: JSON.stringify(intent.terms), intent: intent.token }),
    confirmConsent: (tenantId, claim, intent, evidence, expectedSource) => step(tenantId, { ...claim, actorUserId: intent.actorUserId },
      and(sql`${rows.furgonetkaConsent}->>'token' = ${intent.token}`, sameGeneration(tenantId, intent.generation, expectedSource)),
      { furgonetkaConsent: null }, 'regulations_accepted', { terms: JSON.stringify(intent.terms), intent: intent.token, requestedAt: intent.requestedAt, evidence }),
    finish: (tenantId, claim) => step(tenantId, claim, undefined, { operationToken: null, operationStartedAt: null }, 'operation_finished'),
    discard: (tenantId, orderId, audit) => db.transaction(async (tx) => {
      const [order] = await tx.select({ id: orders.id }).from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId))).for('update');
      if (order === undefined) return false;
      return await discardUnattemptedFurgonetkaShipment(tx, tenantId, orderId, audit) === 'discarded';
    }, { isolationLevel: 'read committed' }),
  };
};
