import { and, asc, eq, isNull, lt, or, sql } from 'drizzle-orm';

import {
  DEFAULT_SHIPX_COURIER_SENDING_METHOD,
  DEFAULT_SHIPX_LOCKER_SENDING_METHOD,
  SHIPPING_CONFIG_GROUP,
  SHIPX_STATUS_CREATING,
  shipxCourierSendingMethodSchema,
  shipxEnvironmentSchema,
  shipxLockerSendingMethodSchema,
  shipxSenderSchema,
  shipxShipmentEventTypeSchema,
  shipxShipmentSchema,
  tenantSecretSchema,
  type ShipxEnvironment,
  type ShipxWorkspaceSettings,
} from '#core/domain/index.js';
import type {
  ShipxObservation,
  ShipxOwnedUpdate,
  ShipxSettingsRepository,
  ShipxShipmentAcquisition,
  ShipxShipmentEvent,
  ShipxShipmentEventDetails,
  ShipxShipmentPatch,
  ShipxShipmentRecord,
  ShipxShipmentRepository,
  ShipxShipmentVersion,
} from '#core/server/index.js';

import { orders, tenantConfigSources, tenants, tenantSecrets } from './app-schema.js';
import type { Db } from './client.js';
import { recordShipmentTrackingEvent } from './shipment-tracking.js';
import { orderShipmentEvents, orderShipments } from './shipx-schema.js';

type ShipmentRow = typeof orderShipments.$inferSelect;
type EventRow = typeof orderShipmentEvents.$inferSelect;

const iso = (value: string): string => new Date(value).toISOString();

const isoOrNull = (value: string | null): string | null => value === null ? null : iso(value);

const toShipment = (row: ShipmentRow): ShipxShipmentRecord => ({
  ...shipxShipmentSchema.parse({
    shipxShipmentId: row.providerShipmentId,
    status: row.status,
    trackingNumber: row.trackingNumber,
    environment: row.environment,
    createAttemptedAt: isoOrNull(row.createAttemptedAt),
    boughtAt: isoOrNull(row.boughtAt),
    labelFetchedAt: isoOrNull(row.labelFetchedAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  }),
  organizationId: row.organizationId,
  operationToken: row.operationToken,
  operationStartedAt: isoOrNull(row.operationStartedAt),
});

const patchValues = (patch: ShipxShipmentPatch) => ({
  ...(patch.shipxShipmentId === undefined ? {} : { providerShipmentId: patch.shipxShipmentId }),
  ...(patch.status === undefined ? {} : { status: patch.status }),
  ...(patch.trackingNumber === undefined ? {} : { trackingNumber: patch.trackingNumber }),
  ...(patch.createAttemptedAt === undefined ? {} : { createAttemptedAt: patch.createAttemptedAt }),
  ...(patch.trackingObservedAt === undefined ? {} : { trackingObservedAt: patch.trackingObservedAt }),
  ...(patch.boughtAt == null ? {} : {
    boughtAt: sql`coalesce(${orderShipments.boughtAt}, ${patch.boughtAt}::timestamptz)`,
    trackingRefreshDueAt: sql`case when ${orderShipments.boughtAt} is null then ${patch.boughtAt}::timestamptz + interval '15 minutes' else ${orderShipments.trackingRefreshDueAt} end`,
  }),
  updatedAt: patch.updatedAt,
});

type EventInput = Pick<ShipxShipmentEvent, 'type'> & Pick<typeof orderShipmentEvents.$inferInsert, 'providerShipmentId' | 'actorUserId' | 'operationToken' | 'details' | 'createdAt'>;

const toEvent = (row: EventRow): ShipxShipmentEvent => ({
  orderId: row.orderId,
  shipxShipmentId: row.providerShipmentId,
  type: shipxShipmentEventTypeSchema.parse(row.type),
  actorUserId: row.actorUserId,
  operationToken: row.operationToken,
  details: row.details,
  createdAt: iso(row.createdAt),
});

const attemptDetails = (row: ShipmentRow) => ({ status: row.status, createAttemptedAt: isoOrNull(row.createAttemptedAt) });

const sameInstant = (left: string | null, right: string | null): boolean =>
  left === null || right === null ? left === right : Date.parse(left) === Date.parse(right);

const storedChange = (before: ShipmentRow, after: Pick<ShipmentRow, 'providerShipmentId' | 'status' | 'trackingNumber' | 'createAttemptedAt'>): boolean =>
  before.providerShipmentId !== after.providerShipmentId
  || before.status !== after.status
  || before.trackingNumber !== after.trackingNumber
  || !sameInstant(before.createAttemptedAt, after.createAttemptedAt);

const patchChanges = (before: ShipmentRow, patch: ShipxShipmentPatch): boolean =>
  storedChange(before, {
    providerShipmentId: patch.shipxShipmentId ?? before.providerShipmentId,
    status: patch.status ?? before.status,
    trackingNumber: patch.trackingNumber === undefined ? before.trackingNumber : patch.trackingNumber,
    createAttemptedAt: patch.createAttemptedAt ?? before.createAttemptedAt,
  }) || (before.boughtAt === null && patch.boughtAt != null);

const sameVersion = (row: ShipmentRow, version: ShipxShipmentVersion): boolean =>
  !storedChange(row, {
    providerShipmentId: version.shipxShipmentId,
    status: version.status,
    trackingNumber: version.trackingNumber,
    createAttemptedAt: version.createAttemptedAt,
  })
  && sameInstant(row.boughtAt, version.boughtAt)
  && sameInstant(row.updatedAt, version.updatedAt);

const refreshRegresses = (row: ShipmentRow, patch: ShipxShipmentPatch): boolean =>
  row.boughtAt !== null || (row.trackingNumber !== null && patch.trackingNumber === null);

const statusRefresh = (before: ShipmentRow, after: ShipmentRow) =>
  storedChange(before, after)
    ? [{ type: 'status_refreshed' as const, details: { from: before.status, to: after.status, trackingNumber: after.trackingNumber } }]
    : [];

const boughtTransition = (before: ShipmentRow, after: ShipmentRow) =>
  before.boughtAt === null && after.boughtAt !== null
    ? [{ type: 'offer_bought' as const, details: { status: after.status, trackingNumber: after.trackingNumber } }]
    : [];

export const createShipxShipmentRepository = (db: Db): ShipxShipmentRepository => {
  const orderKey = (tenantId: string, orderId: string) =>
    and(eq(orderShipments.tenantId, tenantId), eq(orderShipments.orderId, orderId));
  const byOrder = (tenantId: string, orderId: string) =>
    and(orderKey(tenantId, orderId), eq(orderShipments.provider, 'inpost_shipx'));
  const owned = (tenantId: string, orderId: string, token: string) =>
    and(byOrder(tenantId, orderId), eq(orderShipments.operationToken, token));
  const operationFree = (leaseExpiredBefore: string) =>
    or(isNull(orderShipments.operationStartedAt), lt(orderShipments.operationStartedAt, leaseExpiredBefore));
  const record = async (tx: Db, tenantId: string, orderId: string, events: readonly EventInput[]) => {
    if (events.length === 0) return;
    await tx.insert(orderShipmentEvents).values(events.map((event) => ({ ...event, tenantId, orderId, provider: 'inpost_shipx' as const })));
  };
  const observed = async (tx: Db, accepted: ShipxShipmentRecord, observe: ShipxObservation | undefined): Promise<ShipxShipmentRecord> => {
    const event = observe?.(accepted) ?? null;
    if (event !== null) await recordShipmentTrackingEvent(tx, event);
    return accepted;
  };
  return {
    findByOrder: async (tenantId, orderId) => {
      const [row] = await db.select().from(orderShipments).where(byOrder(tenantId, orderId)).limit(1);
      return row === undefined ? null : toShipment(row);
    },
    acquire: async (tenantId, input) => await db.transaction(async (tx): Promise<ShipxShipmentAcquisition> => {
      const [order] = await tx.select({ status: orders.status, fulfilmentStatus: orders.fulfilmentStatus }).from(orders)
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, input.orderId)))
        .for('update');
      if (!input.orderShippable(order ?? null)) return { kind: 'order_changed' };
      const claimed = (row: ShipmentRow, type: 'attempt_claimed' | 'lease_taken_over', details: ShipxShipmentEventDetails) =>
        record(tx, tenantId, input.orderId, [{
          type, providerShipmentId: row.providerShipmentId, actorUserId: input.actorUserId, operationToken: input.token, details, createdAt: input.now,
        }]);
      const [inserted] = await tx.insert(orderShipments).values({
        id: input.id,
        tenantId,
        orderId: input.orderId,
        provider: 'inpost_shipx',
        environment: input.environment,
        organizationId: input.organizationId,
        providerShipmentId: null,
        status: SHIPX_STATUS_CREATING,
        trackingNumber: null,
        operationToken: input.token,
        operationStartedAt: input.now,
        createdAt: input.now,
        updatedAt: input.now,
      }).onConflictDoNothing().returning();
      if (inserted !== undefined) {
        await claimed(inserted, 'attempt_claimed', { environment: input.environment });
        return { kind: 'acquired', shipment: toShipment(inserted) };
      }
      const [current] = await tx.select().from(orderShipments).where(orderKey(tenantId, input.orderId)).for('update');
      if (current === undefined) throw new Error('Order shipment row vanished while acquiring it');
      if (current.provider !== 'inpost_shipx') return { kind: 'other_provider' };
      if (input.requireNewShipment === true && (current.providerShipmentId !== null || current.createAttemptedAt !== null)) {
        return { kind: 'shipment_already_attempted', shipment: toShipment(current) };
      }
      const [taken] = await tx.update(orderShipments)
        .set({ operationToken: input.token, operationStartedAt: input.now })
        .where(and(byOrder(tenantId, input.orderId), operationFree(input.leaseExpiredBefore)))
        .returning();
      if (taken === undefined) return { kind: 'in_progress', shipment: toShipment(current) };
      await (current.operationToken === null
        ? claimed(taken, 'attempt_claimed', { environment: taken.environment })
        : claimed(taken, 'lease_taken_over', {
          previousOperationToken: current.operationToken,
          previousOperationStartedAt: isoOrNull(current.operationStartedAt),
        }));
      return { kind: 'acquired', shipment: toShipment(taken) };
    }, { isolationLevel: 'read committed' }),
    update: async (tenantId, orderId, token, patch, step) => await db.transaction(async (tx): Promise<ShipxOwnedUpdate> => {
      const [before] = await tx.select().from(orderShipments).where(owned(tenantId, orderId, token)).for('update');
      if (before === undefined) return { kind: 'lost_lock' };
      if (step.event === null && !patchChanges(before, patch)) return { kind: 'updated', shipment: toShipment(before) };
      const [row] = await tx.update(orderShipments).set(patchValues(patch)).where(owned(tenantId, orderId, token)).returning();
      if (row === undefined) return { kind: 'lost_lock' };
      const steps = [
        ...(step.event === null ? statusRefresh(before, row) : [{ type: step.event.type, details: step.event.details ?? null }]),
        ...boughtTransition(before, row),
      ];
      await record(tx, tenantId, orderId, steps.map((event) => ({
        ...event, providerShipmentId: row.providerShipmentId, actorUserId: step.actorUserId, operationToken: token, createdAt: patch.updatedAt,
      })));
      return { kind: 'updated', shipment: toShipment(row) };
    }, { isolationLevel: 'read committed' }),
    finishOperation: async (tenantId, orderId, token, end) => await db.transaction(async (tx): Promise<{ kind: 'finished' } | { kind: 'lost_lock' }> => {
      const [finished] = await tx.update(orderShipments)
        .set({ operationToken: null, operationStartedAt: null })
        .where(owned(tenantId, orderId, token))
        .returning();
      if (finished === undefined) return { kind: 'lost_lock' };
      await record(tx, tenantId, orderId, [{
        type: 'operation_finished', providerShipmentId: finished.providerShipmentId, actorUserId: end.actorUserId, operationToken: token, details: { outcome: end.outcome }, createdAt: end.at,
      }]);
      return { kind: 'finished' };
    }),
    release: async (tenantId, orderId, token, audit) => await db.transaction(async (tx): Promise<{ kind: 'released' } | { kind: 'lost_lock' }> => {
      const [removed] = await tx.delete(orderShipments)
        .where(and(owned(tenantId, orderId, token), isNull(orderShipments.providerShipmentId)))
        .returning();
      if (removed === undefined) return { kind: 'lost_lock' };
      await record(tx, tenantId, orderId, [{
        type: 'attempt_released', providerShipmentId: removed.providerShipmentId, actorUserId: audit.actorUserId, operationToken: token, details: attemptDetails(removed), createdAt: audit.at,
      }]);
      return { kind: 'released' };
    }),
    refreshUnclaimed: async (tenantId, orderId, leaseExpiredBefore, readBefore, patch, actorUserId, observe) => await db.transaction(async (tx) => {
      const unclaimed = and(byOrder(tenantId, orderId), operationFree(leaseExpiredBefore));
      const [before] = await tx.select().from(orderShipments).where(unclaimed).for('update');
      if (before === undefined) return null;
      if (!sameVersion(before, readBefore) || refreshRegresses(before, patch) || !patchChanges(before, patch)) return await observed(tx, toShipment(before), observe);
      const [row] = await tx.update(orderShipments).set(patchValues(patch)).where(unclaimed).returning();
      if (row === undefined) return null;
      await record(tx, tenantId, orderId, [...statusRefresh(before, row), ...boughtTransition(before, row)].map((event) => ({
        ...event, providerShipmentId: row.providerShipmentId, actorUserId, operationToken: null, createdAt: patch.updatedAt,
      })));
      return await observed(tx, toShipment(row), observe);
    }, { isolationLevel: 'read committed' }),
    refreshTracked: async (tenantId, orderId, leaseExpiredBefore, readBefore, patch, actorUserId, observe) => await db.transaction(async (tx) => {
      const unclaimed = and(byOrder(tenantId, orderId), operationFree(leaseExpiredBefore));
      const [before] = await tx.select().from(orderShipments).where(unclaimed).for('update');
      if (before === undefined) return null;
      if (!sameVersion(before, readBefore) || (before.trackingNumber !== null && patch.trackingNumber === null)) return null;
      if (patch.trackingObservedAt !== undefined && before.trackingObservedAt !== null
        && Date.parse(patch.trackingObservedAt) < Date.parse(before.trackingObservedAt)) return null;
      if (!patchChanges(before, patch) && (patch.trackingObservedAt === undefined || sameInstant(before.trackingObservedAt, patch.trackingObservedAt))) return await observed(tx, toShipment(before), observe);
      const [row] = await tx.update(orderShipments).set(patchValues(patch)).where(unclaimed).returning();
      if (row === undefined) return null;
      await record(tx, tenantId, orderId, statusRefresh(before, row).map((event) => ({
        ...event, providerShipmentId: row.providerShipmentId, actorUserId, operationToken: null, createdAt: patch.updatedAt,
      })));
      return await observed(tx, toShipment(row), observe);
    }, { isolationLevel: 'read committed' }),
    markLabelFetched: async (tenantId, orderId, audit) => {
      await db.transaction(async (tx) => {
        const [row] = await tx.update(orderShipments).set({ labelFetchedAt: audit.at, updatedAt: audit.at }).where(byOrder(tenantId, orderId)).returning();
        if (row === undefined) return;
        await record(tx, tenantId, orderId, [{
          type: 'label_fetched', providerShipmentId: row.providerShipmentId, actorUserId: audit.actorUserId, operationToken: null, details: null, createdAt: audit.at,
        }]);
      });
    },
    discardUnconfirmed: async (tenantId, orderId, leaseExpiredBefore, audit) => await db.transaction(async (tx) => {
      const [removed] = await tx.delete(orderShipments).where(and(
        byOrder(tenantId, orderId),
        isNull(orderShipments.providerShipmentId),
        operationFree(leaseExpiredBefore),
      )).returning();
      if (removed === undefined) return false;
      await record(tx, tenantId, orderId, [{
        type: 'attempt_discarded', providerShipmentId: removed.providerShipmentId, actorUserId: audit.actorUserId, operationToken: null, details: attemptDetails(removed), createdAt: audit.at,
      }]);
      return true;
    }),
    listEvents: async (tenantId, orderId) => {
      const rows = await db.select().from(orderShipmentEvents)
        .where(and(eq(orderShipmentEvents.tenantId, tenantId), eq(orderShipmentEvents.orderId, orderId), eq(orderShipmentEvents.provider, 'inpost_shipx')))
        .orderBy(asc(orderShipmentEvents.createdAt), asc(orderShipmentEvents.sequence));
      return rows.map(toEvent);
    },
  };
};

const saveSettingsOn = async (executor: Db, tenantId: string, patch: Partial<ShipxWorkspaceSettings>): Promise<void> => {
  await executor.update(tenants).set({
    shipxSender: patch.sender,
    shipxLockerSendingMethod: patch.lockerSendingMethod,
    shipxCourierSendingMethod: patch.courierSendingMethod,
  }).where(eq(tenants.id, tenantId));
};

const legacyEnvironmentOn = async (executor: Db, tenantId: string): Promise<ShipxEnvironment | null> => {
  const [row] = await executor.select({ environment: tenants.shipxEnvironment }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return row === undefined ? null : shipxEnvironmentSchema.parse(row.environment);
};

export const createShipxSettingsRepository = (db: Db): ShipxSettingsRepository => ({
  findSettings: async (tenantId) => {
    const [row] = await db.select({
      sender: tenants.shipxSender,
      lockerSendingMethod: tenants.shipxLockerSendingMethod,
      courierSendingMethod: tenants.shipxCourierSendingMethod,
    })
      .from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    const sender = shipxSenderSchema.safeParse(row?.sender);
    return {
      sender: sender.success ? sender.data : null,
      lockerSendingMethod: row === undefined ? DEFAULT_SHIPX_LOCKER_SENDING_METHOD : shipxLockerSendingMethodSchema.parse(row.lockerSendingMethod),
      courierSendingMethod: row === undefined ? DEFAULT_SHIPX_COURIER_SENDING_METHOD : shipxCourierSendingMethodSchema.parse(row.courierSendingMethod),
    };
  },
  saveSettings: (tenantId, patch) => saveSettingsOn(db, tenantId, patch),
  withWorkspaceLock: (tenantId, operation) => db.transaction(async (tx) => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
    const [inherited] = await tx.select({ source: tenantConfigSources.source })
      .from(tenantConfigSources)
      .where(and(eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, SHIPPING_CONFIG_GROUP)))
      .limit(1);
    return operation({
      source: inherited?.source === 'organization' ? 'organization' : 'workspace',
      shipxSettings: {
        saveSettings: (id, patch) => saveSettingsOn(tx, id, patch),
        legacyEnvironment: (id) => legacyEnvironmentOn(tx, id),
      },
      tenantSecrets: {
        upsertMany: async (id, secrets) => {
          if (secrets.length === 0) return [];
          const rows = await tx.insert(tenantSecrets)
            .values(secrets.map((secret) => ({
              id: secret.id,
              tenantId: id,
              key: secret.key,
              ciphertext: secret.ciphertext,
              iv: secret.iv,
              authTag: secret.authTag,
              maskedPreview: secret.maskedPreview,
              updatedAt: secret.updatedAt,
            })))
            .onConflictDoUpdate({
              target: [tenantSecrets.tenantId, tenantSecrets.key],
              set: {
                ciphertext: sql`excluded.ciphertext`,
                iv: sql`excluded.iv`,
                authTag: sql`excluded.auth_tag`,
                maskedPreview: sql`excluded.masked_preview`,
                updatedAt: sql`excluded.updated_at`,
              },
            })
            .returning();
          return rows.map((row) => tenantSecretSchema.parse(row));
        },
        delete: async (id, key) => (await tx.delete(tenantSecrets)
          .where(and(eq(tenantSecrets.tenantId, id), eq(tenantSecrets.key, key)))
          .returning({ id: tenantSecrets.id })).length > 0,
      },
    });
  }, { isolationLevel: 'read committed' }),
  legacyEnvironment: (tenantId) => legacyEnvironmentOn(db, tenantId),
});
