import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ShipmentTrackingEventInput } from '#core/server/index.js';
import { createShipmentTrackingRepository } from './shipment-tracking.js';
import { createShipxShipmentRepository } from './shipx.js';
import { orderShipments } from './shipx-schema.js';
import { tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-12-21T10:00:00.000Z';
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_shipment_tracking', baseDatabaseUrl);
  await database.db.insert(tenants).values([
    { id: 'workspace', slug: 'workspace', name: 'Workspace', createdAt: now },
    { id: 'other', slug: 'other', name: 'Other workspace', createdAt: now },
  ]);
});

afterAll(async () => {
  await database?.close();
});

const event = (tenantId: string, orderId: string, providerEventId: string, occurredAt: string): ShipmentTrackingEventInput => ({
  tenantId,
  orderId,
  environment: 'production',
  provider: 'inpost_shipx',
  providerShipmentId: 'shipment-1',
  providerEventId,
  rawStatus: 'FUL.1003',
  status: 'dispatched',
  occurredAt,
  receivedAt: now,
  source: 'poll', trackingNumber: 'TRACK-1', details: {},
});

describe('shipment tracking storage', () => {
  it('inserts a provider event only once under concurrent delivery', async () => {
    const repository = createShipmentTrackingRepository(database.db);
    const input = event('workspace', 'order-concurrent', 'event-concurrent', now);

    const results = await Promise.all([
      repository.record(input),
      repository.record(input),
      repository.record(input),
      repository.record(input),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await repository.list('workspace', 'order-concurrent')).toHaveLength(1);
    await expect(repository.record(event('other', 'order-concurrent', 'event-concurrent', now))).resolves.toBe(true);
    await expect(repository.record({ ...event('workspace', 'order-sandbox', 'event-concurrent', now), environment: 'sandbox' })).resolves.toBe(true);
  });

  it.each(['inpost_shipx', 'furgonetka'] as const)('keeps %s observation keys out of staff history', async (provider) => {
    const repository = createShipmentTrackingRepository(database.db);
    const orderId = `private-key-${provider}`;
    const accountId = provider === 'inpost_shipx' ? '9876543210' : 'company-private';
    const key = JSON.stringify([provider, accountId, 'shipment-1', 'transit', now]);
    const input = { ...event('workspace', orderId, key, now), provider };
    expect(await repository.record(input)).toBe(true);
    expect(await repository.record(input)).toBe(false);
    const history = await repository.list('workspace', orderId);
    expect(history).toMatchObject([{ provider, trackingNumber: 'TRACK-1' }]);
    expect(history[0]).not.toHaveProperty('providerEventId');
    expect(JSON.stringify(history)).not.toContain(accountId);
  });

  it('reads each tenant history chronologically and keeps tenant-scoped shipment lookup', async () => {
    const repository = createShipmentTrackingRepository(database.db);
    await repository.record(event('workspace', 'order-history', 'event-later', '2026-12-21T10:02:00.000Z'));
    await repository.record({ ...event('workspace', 'order-history', 'event-earlier', '2026-12-21T10:01:00.000Z'), rawStatus: 'EOL.1001', status: 'delivered' });
    await repository.record({ ...event('other', 'order-history', 'event-other', '2026-12-21T10:00:00.000Z'), rawStatus: 'RTS.1002', status: 'returned' });

    expect((await repository.list('workspace', 'order-history')).map((row) => row.rawStatus)).toEqual(['EOL.1001', 'FUL.1003']);
    expect((await repository.list('other', 'order-history')).map((row) => row.rawStatus)).toEqual(['RTS.1002']);

    await database.db.insert(orderShipments).values([
      {
        id: 'shipment-workspace', tenantId: 'workspace', orderId: 'order-history', provider: 'inpost_shipx', environment: 'production', organizationId: 'org-1',
        providerShipmentId: 'provider-shared', status: 'confirmed', trackingNumber: 'TRACK-WORKSPACE', boughtAt: now, createdAt: now, updatedAt: now,
      },
      {
        id: 'shipment-other', tenantId: 'other', orderId: 'order-history', provider: 'inpost_shipx', environment: 'production', organizationId: 'org-1',
        providerShipmentId: 'provider-shared', status: 'confirmed', trackingNumber: 'TRACK-OTHER', boughtAt: now, createdAt: now, updatedAt: now,
      },
    ]);

    expect(await repository.findShipxShipment({ tenantId: 'workspace', environment: 'production', organizationId: 'org-1', shipmentId: 'provider-shared' })).toEqual({ orderId: 'order-history' });
    expect(await repository.findShipxShipment({ tenantId: 'workspace', environment: 'production', organizationId: 'org-2', shipmentId: 'provider-shared' })).toBeNull();
    expect(await repository.findShipxShipment({ tenantId: 'other', environment: 'production', organizationId: 'org-1', trackingNumber: 'TRACK-WORKSPACE' })).toBeNull();
  });

  it('invalidates the previous capability after rotation and keeps webhook slots isolated', async () => {
    const repository = createShipmentTrackingRepository(database.db);

    await expect(repository.rotateShipxWebhook('workspace', 'production', 'org-1', 'nonce-1', 'hash-1')).resolves.toBe(true);
    await expect(repository.rotateShipxWebhook('other', 'production', 'org-1', 'nonce-other', 'hash-other')).resolves.toBe(true);
    expect(await repository.findShipxWebhook('hash-1')).toEqual({ tenantId: 'workspace', environment: 'production', organizationId: 'org-1' });
    expect(await repository.findShipxWebhook('hash-other')).toEqual({ tenantId: 'other', environment: 'production', organizationId: 'org-1' });

    await expect(repository.rotateShipxWebhook('workspace', 'production', 'org-2', 'nonce-2', 'hash-2')).resolves.toBe(true);
    expect(await repository.findShipxWebhook('hash-1')).toBeNull();
    expect(await repository.readShipxWebhook('workspace', 'production', 'org-1')).toBeNull();
    expect(await repository.readShipxWebhook('workspace', 'production', 'org-2')).toEqual({ nonce: 'nonce-2', hash: 'hash-2' });
  });

  it('preserves purchase time, refuses stale REST observations and keeps a concurrent webhook due', async () => {
    const shipments = createShipxShipmentRepository(database.db);
    const tracking = createShipmentTrackingRepository(database.db);
    const orderId = 'order-race';
    await database.db.insert(orderShipments).values({
      id: 'shipment-race', tenantId: 'workspace', orderId, provider: 'inpost_shipx', environment: 'production', organizationId: '1234',
      providerShipmentId: '123456', status: 'confirmed', trackingNumber: 'TRACK-RACE', boughtAt: now, createdAt: now, updatedAt: now,
    });
    const before = await shipments.findByOrder('workspace', orderId);
    if (before === null) throw new Error('Expected shipment');
    const later = '2026-12-21T10:15:00.000Z';
    const patch = { status: 'canceled', trackingObservedAt: later, updatedAt: later, boughtAt: later };
    const updated = await shipments.refreshTracked('workspace', orderId, now, before, patch, 'shipment-tracking');
    if (updated === null) throw new Error('Expected update');
    expect(updated).toMatchObject({ status: 'canceled', boughtAt: now });
    const stale = { ...patch, status: 'delivered', trackingObservedAt: now };
    expect(await shipments.refreshTracked('workspace', orderId, now, before, stale, 'shipment-tracking')).toBeNull();
    expect(await shipments.refreshTracked('workspace', orderId, now, updated, stale, 'shipment-tracking')).toBeNull();
    await tracking.scheduleShipx('workspace', orderId, now);
    await tracking.scheduleShipx('workspace', orderId, now, 'webhook');
    await tracking.settleShipx('workspace', orderId, null, now, now);
    const job = (await tracking.listDueShipx(later, 10)).find((candidate) => candidate.orderId === orderId);
    if (job === undefined) throw new Error('Expected concurrent webhook');
    await tracking.settleShipx('workspace', orderId, null, now, job.trackingRefreshDueAt);
    expect(await tracking.listDueShipx(later, 10)).not.toContainEqual(expect.objectContaining({ orderId }));
  });

  it('schedules and settles only the requested tenant shipment', async () => {
    const repository = createShipmentTrackingRepository(database.db);
    await database.db.insert(orderShipments).values([
      {
        id: 'shipment-schedule-workspace', tenantId: 'workspace', orderId: 'order-schedule', provider: 'inpost_shipx', environment: 'production', organizationId: 'org-1',
        providerShipmentId: 'provider-schedule', status: 'confirmed', trackingNumber: 'TRACK-SCHEDULE', boughtAt: now, createdAt: now, updatedAt: now,
      },
      {
        id: 'shipment-schedule-other', tenantId: 'other', orderId: 'order-schedule', provider: 'inpost_shipx', environment: 'production', organizationId: 'org-1',
        providerShipmentId: 'provider-schedule-other', status: 'confirmed', trackingNumber: 'TRACK-SCHEDULE-OTHER', boughtAt: now, createdAt: now, updatedAt: now,
      },
    ]);

    await repository.scheduleShipx('workspace', 'order-schedule', '2026-12-21T11:00:00.000Z');
    const [scheduled] = await database.db.select({ dueAt: orderShipments.trackingRefreshDueAt }).from(orderShipments).where(eq(orderShipments.id, 'shipment-schedule-workspace'));
    expect(new Date(scheduled?.dueAt ?? '').toISOString()).toBe('2026-12-21T11:00:00.000Z');
    expect(await database.db.select({ dueAt: orderShipments.trackingRefreshDueAt }).from(orderShipments).where(eq(orderShipments.id, 'shipment-schedule-other'))).toEqual([{ dueAt: null }]);

    await repository.scheduleShipx('workspace', 'order-schedule', '2026-12-21T11:15:00.000Z');
    await repository.settleShipx('workspace', 'order-schedule', null, now, '2026-12-21T10:59:00.000Z');
    expect(await repository.listDueShipx('2026-12-21T11:00:00.000Z', 10)).toContainEqual(expect.objectContaining({ orderId: 'order-schedule' }));
    await repository.settleShipx('workspace', 'order-schedule', null, '2026-12-21T11:05:00.000Z', '2026-12-21T11:00:00.000Z');
    const [settled] = await database.db.select({ dueAt: orderShipments.trackingRefreshDueAt, observedAt: orderShipments.trackingObservedAt }).from(orderShipments).where(and(
      eq(orderShipments.tenantId, 'workspace'), eq(orderShipments.orderId, 'order-schedule'),
    ));
    expect(settled?.dueAt).toBeNull();
    expect(new Date(settled?.observedAt ?? '').toISOString()).toBe('2026-12-21T11:05:00.000Z');
  });
});
