import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETED_MEMBER_DISPLAY, err, mapShipmentTrackingStatus, memberTombstone, notFound, ok, orderSchema } from '#core/domain/index.js';
import type { Ctx, OrderShipmentEmail } from '#core/server/index.js';
import { createScriptedShipxClient, remoteShipment } from '#core/server/testing/shipx-fakes.js';
import { surfaceOriginsFixture } from '#core/server/testing/surface-origin-fakes.js';
import { shipOrder, shipOrderFromCarrier } from '#core/server/usecases/order-fulfilment.js';
import { refreshQueuedShipxShipment, type ShipxTrackingRefreshDeps } from '#core/server/usecases/shipx.js';
import { createAccountEmailChangeRepository } from './account-email-change.js';
import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { createLockWaitWatch } from './lock-wait-test-helpers.js';
import { createMemberEmailReassignmentTransaction } from './member-email-reassignment.js';
import { createOrderDeliveryRepository } from './order-delivery.js';
import { createShipmentTrackingRepository } from './shipment-tracking.js';
import { createOrderFulfilmentRepository } from './order-fulfilment.js';
import { createMemberErasureRepository, createMemberRepository, createOrderRepository, createTenantRepository } from './repositories.js';
import { emailOutbox, members, orderFulfilmentEvents, orderShipments, orders, products, session, tenantAdmins, tenants, user } from './schema.js';
import { createShipxShipmentRepository } from './shipx.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-11-05T09:00:00.000Z';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);

const shipping = {
  rateId: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost',
  pickupPoint: { provider: 'inpost', code: 'WAW01M', name: null, address: null },
  address: { name: 'Jane Buyer', line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' },
  phone: null,
};

const staff: Ctx = {
  identity: {
    userId: 'first-staff', email: 'first@example.org', name: 'First Packer', emailVerified: true, image: null, tenantAccess: 'staff',
    tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'admin', memberId: null, memberDisplayName: null,
    memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  },
  capabilities: ['order:write'],
};

const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { opened, open };
};

const order = (id: string, status: 'paid' | 'pending' = 'paid') => orderSchema.parse({
  id, tenantId: 'workspace', memberId: 'member', productId: 'stand', priceId: null, kind: 'one_time', status,
  amountCents: 7398, currency: 'PLN', provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0,
  createdAt: now, paidAt: status === 'paid' ? now : null, shipping, fulfilmentStatus: 'to_pack',
  lines: [
    { productId: 'stand', name: 'Printed stand', productType: 'physical', grossCents: 5899, netCents: 4796, vatCents: 1103, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 },
    { productId: 'shipping:locker', name: 'Parcel locker', productType: 'shipping', grossCents: 1499, netCents: 1219, vatCents: 280, vatRate: 23, vatExemptionBasis: null, issuedCount: null },
  ],
});

const shipment = (shippedBy: string, trackingNumber: string, shippedAt = '2026-11-05T10:00:00.000Z') => ({
  carrier: 'inpost' as const, trackingNumber, shippedAt, shippedBy,
});

const email = (id: string, trackingNumber: string): OrderShipmentEmail => ({
  id,
  to: 'buyer@example.org',
  payload: {
    kind: 'order-shipped',
    language: 'en',
    tenantName: 'Workspace',
    shipment: {
      orderNumber: 'order',
      items: ['Printed stand'],
      delivery: { method: 'Parcel locker', pickupPoint: { code: 'WAW01M', name: null, address: null }, address: null },
      carrier: 'inpost',
      trackingNumber,
      trackingUrl: `https://inpost.pl/sledzenie-przesylek?number=${trackingNumber}`,
    },
  },
});

beforeAll(async () => {
  database = await createTestDatabase('together_order_fulfilment', baseDatabaseUrl);
  await database.db.insert(tenants).values([
    { id: 'workspace', slug: 'workspace', name: 'Workspace', createdAt: now },
    { id: 'other', slug: 'other', name: 'Other workspace', createdAt: now },
  ]);
  await database.db.insert(products).values({ id: 'stand', tenantId: 'workspace', type: 'physical', deliveryMethod: 'shipping', description: '', slug: 'stand', title: 'Printed stand', priceCents: 5899, currency: 'PLN', published: true, vatRate: 23, createdAt: now });
  await database.db.insert(user).values([
    { id: 'buyer', email: 'buyer@example.org', name: 'Buyer' },
    { id: 'first-staff', email: 'first@example.org', name: 'First Packer' },
    { id: 'second-staff', email: 'second@example.org', name: 'Second Packer' },
  ]);
  await database.db.insert(tenantAdmins).values([
    { id: 'first-staff-role', tenantId: 'workspace', userId: 'first-staff', role: 'admin' },
    { id: 'second-staff-role', tenantId: 'workspace', userId: 'second-staff', role: 'admin' },
  ]);
  await database.db.insert(members).values({ id: 'member', tenantId: 'workspace', userId: 'buyer', email: 'buyer@example.org', displayName: 'Buyer', createdAt: now });
}, 60_000);
afterAll(async () => { await database?.close(); });

const eventsFor = async (orderId: string) => database.db.select().from(orderFulfilmentEvents)
  .where(and(eq(orderFulfilmentEvents.tenantId, 'workspace'), eq(orderFulfilmentEvents.orderId, orderId)));

const outboxFor = async (ids: string[]) => (await database.db.select().from(emailOutbox).where(eq(emailOutbox.tenantId, 'workspace')))
  .filter((row) => ids.includes(row.id));

const shipmentRecipients = async (memberId: string) => (await database.db.select({ to: emailOutbox.to }).from(emailOutbox)
  .where(and(eq(emailOutbox.tenantId, 'workspace'), eq(emailOutbox.kind, 'order-shipped'), eq(emailOutbox.ownerMemberId, memberId)))).map((row) => row.to);

const backendPid = async (db: Db) => (await db.select({ pid: sql<number>`pid` }).from(sql`(select pg_backend_pid() as pid) as backend`))[0]?.pid ?? 0;

const waiterOf = async (pid: number) => vi.waitFor(async () => {
  const [waiter] = await database.db.select({ pid: sql<number>`pid` }).from(sql`pg_stat_activity`)
    .where(sql`datname = current_database() and ${pid}::integer = any(pg_blocking_pids(pid))`);
  if (waiter === undefined) throw new Error('No transaction waits on this backend yet');
  return waiter.pid;
}, { timeout: 10_000 });

describe('order fulfilment storage', () => {
  it('builds delivery in the queued email from the locked row instead of a stale email payload', async () => {
    await createOrderRepository(database.db).create('workspace', order('corrected-mail'));
    const stale = email('corrected-mail', 'CORRECT01');
    await database.db.update(orders).set({ shipping: orderSchema.shape.shipping.parse({ ...shipping, pickupPoint: { provider: 'inpost', code: 'ABC02M', name: 'Corrected locker', address: 'New Street 2' } }) }).where(and(eq(orders.tenantId, 'workspace'), eq(orders.id, 'corrected-mail')));
    expect(await createOrderFulfilmentRepository(database.db).ship('workspace', { orderId: 'corrected-mail', eventId: 'corrected-mail-event', shipment: shipment('first-staff', 'CORRECT01'), email: stale })).toMatchObject({ ok: true });
    expect((await outboxFor(['corrected-mail']))[0]?.payload).toMatchObject({ shipment: { delivery: { pickupPoint: { code: 'ABC02M', name: 'Corrected locker' } } } });
    expect(stale.payload.shipment.delivery.pickupPoint?.code).toBe('WAW01M');
  });

  it('dispatches a ready label once under concurrent requests and writes one event and email', async () => {
    await createOrderRepository(database.db).create('workspace', order('concurrent'));
    await database.db.insert(orderShipments).values({
      id: 'label-concurrent', tenantId: 'workspace', orderId: 'concurrent', provider: 'inpost_shipx',
      environment: 'production', organizationId: '1234', providerShipmentId: '1001', status: 'confirmed',
      trackingNumber: 'LABEL1234', boughtAt: now, createdAt: now, updatedAt: now,
    });
    const ready = await createOrderRepository(database.db).findById('workspace', 'concurrent');
    expect(ready).toMatchObject({ fulfilmentStatus: 'to_pack', label: { carrier: 'inpost', trackingNumber: 'LABEL1234' } });
    const listed = await createOrderRepository(database.db).list('workspace', { fulfilmentStatus: 'to_pack', page: 1, pageSize: 20 });
    expect(listed.orders.find((item) => item.id === 'concurrent')?.label).toEqual(ready?.label);
    expect(await createOrderRepository(database.db).findById('other', 'concurrent')).toBeNull();
    const repo = createOrderFulfilmentRepository(database.db);
    const attempts = [
      { orderId: 'concurrent', eventId: 'event-first', shipment: shipment('first-staff', 'LABEL1234'), email: email('mail-first', 'LABEL1234') },
      { orderId: 'concurrent', eventId: 'event-second', shipment: shipment('second-staff', 'LABEL1234', '2026-11-05T10:00:01.000Z'), email: email('mail-second', 'LABEL1234') },
    ];
    const results = await Promise.all(attempts.map((input) => repo.ship('workspace', input)));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, error: { code: 'fulfilment_conflict', message: 'Order has already been shipped' } }]);
    const winner = attempts[results.findIndex((result) => result.ok)];
    const stored = await createOrderRepository(database.db).findById('workspace', 'concurrent');
    expect(stored).toMatchObject({
      fulfilmentStatus: 'shipped',
      shipment: { ...winner?.shipment, shippedByDisplayName: winner?.shipment.shippedBy === 'first-staff' ? 'First Packer' : 'Second Packer' },
    });
    const events = await eventsFor('concurrent');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: winner?.eventId, type: 'shipped', actorUserId: winner?.shipment.shippedBy, payload: { carrier: 'inpost', trackingNumber: winner?.shipment.trackingNumber } });
    expect(new Date(events[0]?.occurredAt ?? '').toISOString()).toBe(winner?.shipment.shippedAt);
    const outbox = await outboxFor(['mail-first', 'mail-second']);
    expect(outbox.map((row) => row.id)).toEqual([winner?.email.id]);
    expect(outbox[0]).toMatchObject({ kind: 'order-shipped', to: 'buyer@example.org', status: 'queued' });
  });

  it('keeps the first shipment when the same order is shipped again later', async () => {
    await createOrderRepository(database.db).create('workspace', order('repeat'));
    const repo = createOrderFulfilmentRepository(database.db);
    expect(await repo.ship('workspace', { orderId: 'repeat', eventId: 'repeat-1', shipment: shipment('first-staff', 'REPEAT01'), email: null })).toMatchObject({ ok: true });
    expect(await repo.ship('workspace', { orderId: 'repeat', eventId: 'repeat-2', shipment: shipment('second-staff', 'REPEAT02'), email: email('repeat-mail', 'REPEAT02') }))
      .toMatchObject({ ok: false, error: { code: 'fulfilment_conflict' } });
    expect(await createOrderRepository(database.db).findById('workspace', 'repeat')).toMatchObject({ shipment: { trackingNumber: 'REPEAT01' } });
    expect(await eventsFor('repeat')).toHaveLength(1);
    expect(await outboxFor(['repeat-mail'])).toEqual([]);
  });

  it('writes nothing when the e-mail cannot be queued', async () => {
    await createOrderRepository(database.db).create('workspace', order('mail-failure'));
    await database.db.insert(emailOutbox).values({ id: 'taken-id', tenantId: 'workspace', kind: 'order-shipped', to: 'x@example.org', payload: {}, nextAttemptAt: now, createdAt: now });
    const repo = createOrderFulfilmentRepository(database.db);
    expect(await repo.ship('workspace', { orderId: 'mail-failure', eventId: 'mail-failure-event', shipment: shipment('first-staff', 'MAIL0001'), email: email('taken-id', 'MAIL0001') }))
      .toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(await createOrderRepository(database.db).findById('workspace', 'mail-failure')).toMatchObject({ fulfilmentStatus: 'to_pack', shipment: null });
    expect(await eventsFor('mail-failure')).toEqual([]);
  });

  it('refuses unpaid orders and other workspaces without writing', async () => {
    await createOrderRepository(database.db).create('workspace', order('unpaid', 'pending'));
    const repo = createOrderFulfilmentRepository(database.db);
    const input = { orderId: 'unpaid', eventId: 'unpaid-event', shipment: shipment('first-staff', 'UNPAID01'), email: null };
    expect(await repo.ship('workspace', input)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await repo.ship('other', input)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await eventsFor('unpaid')).toEqual([]);
  });

  it('ships refunded orders that still wait to be packed', async () => {
    await createOrderRepository(database.db).create('workspace', order('refunded'));
    await database.db.update(orders).set({ status: 'refunded' }).where(eq(orders.id, 'refunded'));
    const repo = createOrderFulfilmentRepository(database.db);
    expect(await repo.ship('workspace', { orderId: 'refunded', eventId: 'refunded-event', shipment: shipment('first-staff', 'REFUND01'), email: null }))
      .toMatchObject({ ok: true, value: { status: 'refunded', fulfilmentStatus: 'shipped' } });
  });

  it('filters the order list by the shipped status', async () => {
    const listed = await createOrderRepository(database.db).list('workspace', { fulfilmentStatus: 'shipped', page: 1, pageSize: 20 });
    expect(listed.orders.map((item) => item.id).sort()).toEqual(['concurrent', 'corrected-mail', 'refunded', 'repeat']);
  });
  it('refuses an order shipped during the wait when the session default is repeatable read', async () => {
    await createOrderRepository(database.db).create('workspace', order('waited-shipment'));
    const ship = (session: Db, staffUserId: string) => createOrderFulfilmentRepository(session).ship('workspace', {
      orderId: 'waited-shipment', eventId: `waited-shipment-${staffUserId}`, shipment: shipment(staffUserId, 'WAITED01'), email: null,
    });
    expect(await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault: 'repeatable read',
      hold: (tx) => ship(tx, 'first-staff'),
      take: (session) => ship(session, 'second-staff'),
    })).toEqual({ ok: false, error: { code: 'fulfilment_conflict', message: 'Order has already been shipped' } });
    expect(await eventsFor('waited-shipment')).toMatchObject([{ actorUserId: 'first-staff' }]);
  });

  it('waits for erasure before locking the order for a shipment notice', async () => {
    const { db } = database;
    const id = 'erasure-shipment';
    const memberId = 'erasure-buyer';
    const tenantId = 'workspace';
    await db.insert(user).values({ id: memberId, email: 'erasure-buyer@example.test', name: 'Buyer' });
    await db.insert(members).values({ id: memberId, tenantId, userId: memberId, email: 'erasure-buyer@example.test', createdAt: now });
    await createOrderRepository(db).create(tenantId, { ...order(id), memberId, shipping: orderSchema.shape.shipping.parse({ ...shipping, pickupPoint: null }) });
    const held = gate();
    const resume = gate();
    const erased = db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      await tx.select({ id: members.id }).from(members).where(and(eq(members.tenantId, tenantId), eq(members.id, memberId))).for('update');
      held.open();
      await resume.opened;
      const tombstone = memberTombstone(memberId);
      return createMemberErasureRepository(tx, { compute: (scope, address) => scope + ':' + address }).pseudonymize(tenantId, {
        memberId, deletedAt: now, tombstoneEmail: tombstone.email, severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
      });
    });
    await Promise.race([held.opened, erased]);
    const shipped = createOrderFulfilmentRepository(db).ship(tenantId, {
      orderId: id, eventId: id, shipment: shipment('first-staff', 'RACE01'), email: { ...email(id, 'RACE01'), to: 'erasure-buyer@example.test' },
    });
    try {
      const wait = await vi.waitFor(async () => {
        const result = await db.execute(sql`select wait_event as "lock" from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
        expect(result).toMatchObject({ rows: [expect.objectContaining({ lock: expect.any(String) })] });
        return result;
      });
      expect(wait).toMatchObject({ rows: [{ lock: 'advisory' }] });
    } finally {
      resume.open();
      await Promise.allSettled([erased, shipped]);
    }
    expect(await erased).not.toBeNull();
    expect(await shipped).toMatchObject({ ok: true });
    expect(await outboxFor([id])).toMatchObject([{ ownerMemberId: memberId, payload: { shipment: { delivery: { address: { line1: DELETED_MEMBER_DISPLAY } } } } }]);
  });

  const buyerWithOrder = async (id: string, confirmedIn: 'workspace' | 'other' = 'workspace') => {
    const { db } = database;
    const oldEmail = `${id}@example.test`;
    const newEmail = `${id}.new@example.test`;
    await db.insert(user).values([{ id, email: oldEmail, name: 'Buyer' }, { id: `${id}-other`, email: `${id}.other@example.test`, name: 'Buyer' }]);
    const memberIds = { workspace: id, other: `${id}-elsewhere` };
    await db.insert(members).values([
      { id: memberIds.workspace, tenantId: 'workspace', userId: id, email: oldEmail, createdAt: now },
      { id: memberIds.other, tenantId: 'other', userId: id, email: oldEmail, createdAt: now },
    ]);
    await db.insert(session).values({ id, token: id, userId: id, expiresAt: new Date('2026-11-06T09:00:00.000Z') });
    await createOrderRepository(db).create('workspace', { ...order(id), memberId: id });
    const accounts = createAccountEmailChangeRepository(db);
    const tokenHash = Buffer.from(id).toString('hex').padEnd(64, '0');
    await accounts.replacePending({ id, userId: id, tenantId: confirmedIn, newEmail, language: 'en', tokenHash, createdAt: now, expiresAt: '2026-11-06T09:00:00.000Z' });
    const changeAccountEmail = async () => {
      const changed = await accounts.apply({ tokenHash, tenantId: confirmedIn, now, notice: () => ({
        id: `${id}-notice`, tenantId: confirmedIn, owner: { memberId: memberIds[confirmedIn], contactId: null }, to: oldEmail, now,
        payload: { kind: 'magic-link', language: 'en', tenantName: 'Workspace', url: 'https://example.test/account' },
      }) });
      expect(changed).toMatchObject({ status: 'changed', newEmail });
    };
    const reassignMember = async () => {
      const reassigned = await createMemberEmailReassignmentTransaction(db, () => ({ ensureUser: async () => { throw new Error('No account is created here'); } }))
        .run('workspace', async ({ store }) => {
          await store.lockMember('workspace', id);
          const member = await store.repointMember('workspace', id, { userId: `${id}-other`, email: newEmail });
          return member === null ? err(notFound('Member was not found')) : ok(member);
        });
      expect(reassigned).toMatchObject({ ok: true, value: { email: newEmail } });
    };
    return { oldEmail, newEmail, changeAccountEmail, reassignMember };
  };

  it.each(['account e-mail change', 'staff reassignment'] as const)('queues the shipment notice to the current address when it changes after the order was read: %s', async (kind) => {
    const { db } = database;
    const id = kind === 'staff reassignment' ? 'address-reassigned' : 'address-changed';
    const buyer = await buyerWithOrder(id);
    const fulfilment = createOrderFulfilmentRepository(db);
    const ctx: Ctx = { identity: {
      userId: 'first-staff', email: 'first@example.org', name: 'First Packer', emailVerified: true, image: null,
      tenantAccess: 'staff', tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner',
      memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
    } };
    const addressedTo: (string | undefined)[] = [];
    const shipped = await shipOrder(ctx, { orderId: id, carrier: 'inpost', trackingNumber: 'ADDRESS01' }, {
      surfaceOrigins: surfaceOriginsFixture({ appBaseUrl: 'https://app.example.test', baseDomain: 'example.test', singleTenantMode: false }),
      orderDetails: createOrderRepository(db), members: createMemberRepository(db), tenants: createTenantRepository(db),
      fulfilment: { ship: async (tenantId, input) => {
        addressedTo.push(input.email?.to);
        await (kind === 'staff reassignment' ? buyer.reassignMember() : buyer.changeAccountEmail());
        return fulfilment.ship(tenantId, input);
      } },
      ids: { nextId: () => crypto.randomUUID() }, clock: { nowIso: () => now }, dispatchEmail: () => undefined,
    });
    expect(shipped).toMatchObject({ ok: true });
    expect(addressedTo).toEqual([buyer.oldEmail]);
    expect(await shipmentRecipients(id)).toEqual([buyer.newEmail]);
  });

  it.each(['workspace', 'other'] as const)('reads the notice address after waiting for an account e-mail change confirmed in: %s', async (confirmedIn) => {
    const { db } = database;
    const id = `address-raced-${confirmedIn}`;
    const buyer = await buyerWithOrder(id, confirmedIn);
    const held = gate();
    const resume = gate();
    let holderPid = 0;
    const holder = db.transaction(async (tx) => {
      await tx.select({ id: session.id }).from(session).where(eq(session.id, id)).for('update');
      holderPid = await backendPid(tx);
      held.open();
      await resume.opened;
    });
    await Promise.race([held.opened, holder]);
    const changed = buyer.changeAccountEmail();
    const operations: Promise<unknown>[] = [holder, changed];
    const ship = async () => {
      const changePid = await waiterOf(holderPid);
      const shipped = createOrderFulfilmentRepository(db).ship('workspace', {
        orderId: id, eventId: id, shipment: shipment('first-staff', 'ADDRESS02'), email: { ...email(id, 'ADDRESS02'), to: buyer.oldEmail },
      });
      operations.push(shipped);
      await waiterOf(changePid);
      return { shipped };
    };
    const { shipped } = await ship().finally(async () => {
      resume.open();
      await Promise.allSettled(operations);
    });
    await changed;
    expect(await shipped).toMatchObject({ ok: true });
    expect(await shipmentRecipients(id)).toEqual([buyer.newEmail]);
  });

  it('finishes a shipment with a notice and a delivery correction of the same order without a deadlock', async () => {
    const { db } = database;
    const id = 'shipped-while-corrected';
    await createOrderRepository(db).create('workspace', order(id));
    const held = gate();
    const resume = gate();
    let holderPid = 0;
    const holder = db.transaction(async (tx) => {
      await tx.select({ id: orders.id }).from(orders).where(eq(orders.id, id)).for('update');
      holderPid = await backendPid(tx);
      held.open();
      await resume.opened;
    });
    await Promise.race([held.opened, holder]);
    const shipped = createOrderFulfilmentRepository(db).ship('workspace', {
      orderId: id, eventId: id, shipment: shipment('first-staff', 'ADDRESS03'), email: email(id, 'ADDRESS03'),
    });
    const operations: Promise<unknown>[] = [holder, shipped];
    const correct = async () => {
      const shipPid = await waiterOf(holderPid);
      const corrected = createOrderDeliveryRepository(db).correctDelivery('workspace', {
        input: { orderId: id, expected: { recipientName: shipping.address.name }, recipientName: 'Corrected Buyer' },
        pickupPoint: null, at: now, byUserId: 'first-staff', byEmail: 'first@example.org',
      });
      operations.push(corrected);
      await waiterOf(shipPid);
      return { corrected };
    };
    const { corrected } = await correct().finally(async () => {
      resume.open();
      await Promise.allSettled(operations);
    });
    expect(await shipped).toMatchObject({ ok: true });
    expect(await corrected).toMatchObject({ ok: false, error: { code: 'delivery_correction_shipped' } });
  });
});

it.each(['automatic', 'manual race'] as const)('commits one dispatch, tracking outcome and buyer email under %s retries', async (scenario) => {
  const orderId = `dispatch-${scenario.replace(' ', '-')}`;
  const trackingNumber = 'TRACK12345';
  await createOrderRepository(database.db).create('workspace', order(orderId));
  await database.db.insert(orderShipments).values({
    id: `label-${orderId}`, tenantId: 'workspace', orderId, provider: 'inpost_shipx', environment: 'production', organizationId: '1234',
    providerShipmentId: orderId, status: 'collected_from_sender', trackingNumber, boughtAt: now, createdAt: now, updatedAt: now,
  });
  const tracking = createShipmentTrackingRepository(database.db);
  const repo = createOrderFulfilmentRepository(database.db);
  const trackingEventId = `observation-${orderId}`;
  const attempt = (id: string) => ({ orderId, eventId: `${orderId}-${id}`, shipment: shipment('shipment-tracking', trackingNumber),
    email: email(`mail-${orderId}-${id}`, trackingNumber), trackingEventId });
  expect(await repo.ship('workspace', attempt('missing'))).toMatchObject({ ok: false, error: { code: 'fulfilment_conflict' } });
  await tracking.record({ tenantId: 'workspace', orderId, provider: 'inpost_shipx', environment: 'production', providerShipmentId: orderId,
    providerEventId: trackingEventId, rawStatus: 'collected_from_sender', status: 'dispatched', trackingNumber, source: 'poll',
    occurredAt: now, receivedAt: now, details: {} });
  const manual = { orderId, eventId: `${orderId}-manual`, shipment: shipment('first-staff', trackingNumber), email: email(`mail-${orderId}-manual`, trackingNumber) };
  const inputs = [attempt('first'), attempt('second'), ...(scenario === 'automatic' ? [] : [manual])];
  const results = await Promise.all(inputs.map((input) => repo.ship('workspace', input)));
  expect(results.filter((result) => result.ok)).toHaveLength(1);
  const events = await eventsFor(orderId);
  expect(events).toHaveLength(1);
  const automatic = events[0]?.actorUserId === 'shipment-tracking';
  if (scenario === 'automatic') expect(automatic).toBe(true);
  expect(await tracking.list('workspace', orderId)).toMatchObject([{ shipped: automatic, emailQueued: automatic }]);
  expect(await outboxFor(inputs.map((input) => input.email.id))).toMatchObject([{ kind: 'order-shipped', status: 'queued' }]);
});

describe('automatic carrier dispatch', () => {
  const trackingNumber = 'TRACK67890';

  const scenario = async (orderId: string, status: 'paid' | 'partially_refunded' | 'refunded') => {
    const { db } = database;
    const orderDetails = createOrderRepository(db);
    const tenantRepository = createTenantRepository(db);
    const tracking = createShipmentTrackingRepository(db);
    await orderDetails.create('workspace', order(orderId));
    await db.update(orders).set({ status }).where(and(eq(orders.tenantId, 'workspace'), eq(orders.id, orderId)));
    await db.insert(orderShipments).values({
      id: `label-${orderId}`, tenantId: 'workspace', orderId, provider: 'inpost_shipx', environment: 'production', organizationId: '1234',
      providerShipmentId: orderId, status: 'confirmed', trackingNumber, boughtAt: now, createdAt: now, updatedAt: now,
    });
    const dispatchEmail = vi.fn();
    const deps = {
      surfaceOrigins: surfaceOriginsFixture({ appBaseUrl: 'https://app.example.test', baseDomain: 'example.test', singleTenantMode: false }),
      orderDetails, fulfilment: createOrderFulfilmentRepository(db), members: createMemberRepository(db), tenants: tenantRepository,
      ids: { nextId: () => crypto.randomUUID() }, clock: { nowIso: () => now }, dispatchEmail, tenantLookup: tenantRepository, tracking,
    };
    const observe = async (rawStatus: string, occurredAt = now) => {
      const providerEventId = `${orderId}-${rawStatus}-${occurredAt}`;
      await db.update(orderShipments).set({ status: rawStatus }).where(and(eq(orderShipments.tenantId, 'workspace'), eq(orderShipments.orderId, orderId)));
      await tracking.record({ tenantId: 'workspace', orderId, provider: 'inpost_shipx', environment: 'production', providerShipmentId: orderId,
        providerEventId, rawStatus, status: mapShipmentTrackingStatus('inpost_shipx', rawStatus), trackingNumber, source: 'poll',
        occurredAt, receivedAt: occurredAt, details: {} });
      return shipOrderFromCarrier('workspace', { orderId, carrier: 'inpost', trackingNumber, trackingEventId: providerEventId, providerShipmentId: orderId }, deps);
    };
    const queued = async () => (await db.select().from(emailOutbox).where(eq(emailOutbox.tenantId, 'workspace')))
      .filter((row) => row.kind === 'order-shipped' && JSON.stringify(row.payload).includes(`"orderNumber":"${orderId}"`));
    const stored = () => orderDetails.findById('workspace', orderId);
    return { deps, dispatchEmail, observe, queued, stored, tracking };
  };

  it.each(['paid', 'partially_refunded'] as const)('queues exactly one e-mail for a %s order first seen moving, also after repeated and later readings', async (status) => {
    const h = await scenario(`moving-${status}`, status);
    expect(await h.observe('collected_from_sender')).toMatchObject({ ok: true, value: { order: { status, fulfilmentStatus: 'shipped' } } });
    expect(await h.queued()).toMatchObject([{ to: 'buyer@example.org', status: 'queued' }]);
    expect(await h.observe('collected_from_sender')).toMatchObject({ ok: true });
    expect(await h.observe('delivered', '2026-11-05T12:00:00.000Z')).toMatchObject({ ok: true });
    expect(await h.queued()).toHaveLength(1);
    expect(await eventsFor(`moving-${status}`)).toHaveLength(1);
    expect(h.dispatchEmail).toHaveBeenCalledTimes(1);
  });

  it.each(['paid', 'partially_refunded'] as const)('ships a %s order first seen delivered without an e-mail', async (status) => {
    const orderId = `delivered-${status}`;
    const h = await scenario(orderId, status);
    expect(await h.observe('delivered')).toMatchObject({ ok: true, value: { order: { status, fulfilmentStatus: 'shipped' } } });
    expect(await h.observe('delivered', '2026-11-05T12:00:00.000Z')).toMatchObject({ ok: true });
    expect(await h.queued()).toEqual([]);
    expect(h.dispatchEmail).not.toHaveBeenCalled();
    expect(await eventsFor(orderId)).toMatchObject([{ actorUserId: 'shipment-tracking', payload: { emailQueued: false } }]);
    expect((await h.tracking.list('workspace', orderId)).map(({ shipped, emailQueued }) => ({ shipped, emailQueued })))
      .toEqual([{ shipped: true, emailQueued: false }, { shipped: false, emailQueued: false }]);
  });

  it.each(['collected_from_sender', 'delivered'])('leaves a refunded order seen as %s for staff, who can still ship it with an e-mail', async (rawStatus) => {
    const orderId = `refunded-${rawStatus}`;
    const h = await scenario(orderId, 'refunded');
    expect(await h.observe(rawStatus)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await h.stored()).toMatchObject({ fulfilmentStatus: 'to_pack', shipment: null });
    expect(await eventsFor(orderId)).toEqual([]);
    expect(await h.queued()).toEqual([]);
    expect(await shipOrder(staff, { orderId, carrier: 'inpost', trackingNumber }, h.deps)).toMatchObject({ ok: true, value: { order: { fulfilmentStatus: 'shipped' } } });
    expect(await h.queued()).toHaveLength(1);
  });

  it('rechecks the refund under the order lock', async () => {
    const orderId = 'refunded-meanwhile';
    const h = await scenario(orderId, 'paid');
    const paid = await h.stored();
    await database.db.update(orders).set({ status: 'refunded' }).where(and(eq(orders.tenantId, 'workspace'), eq(orders.id, orderId)));
    h.deps.orderDetails = { ...h.deps.orderDetails, findById: async () => paid };
    expect(await h.observe('collected_from_sender')).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await h.stored()).toMatchObject({ status: 'refunded', fulfilmentStatus: 'to_pack', shipment: null });
    expect(await h.queued()).toEqual([]);
  });

  describe('with overlapping ShipX polls', () => {
    const movingAt = '2026-11-05T09:15:00.000Z';
    const deliveredAt = '2026-11-05T09:30:00.000Z';

    const pollScenario = async (orderId: string) => {
      const h = await scenario(orderId, 'paid');
      const shipxShipments = createShipxShipmentRepository(database.db);
      const secret = (ciphertext: string) => ({ ciphertext, iv: 'iv', authTag: 'tag', maskedPreview: '••••', updatedAt: now });
      const poll = (rawStatus: string, at: string, change: { shipxShipments?: typeof shipxShipments; tracking?: typeof h.tracking; beforeAnswer?: () => Promise<unknown>; afterHistoryRead?: () => Promise<unknown> } = {}) => {
        const { client } = createScriptedShipxClient({ polls: [(id) => ok(remoteShipment(id, { status: rawStatus, trackingNumber, updatedAt: at }))] });
        const tracking = change.tracking ?? h.tracking;
        const deps: ShipxTrackingRefreshDeps = {
          orderDetails: h.deps.orderDetails,
          shipxShipments: change.shipxShipments ?? shipxShipments,
          shipxConfig: { readShipx: async () => ({
            source: 'workspace', organizationStatus: null, legacyEnvironment: null, sender: null,
            lockerSendingMethod: 'parcel_locker', courierSendingMethod: 'dispatch_order',
            secrets: { 'shipx.production.organizationId': secret('1234'), 'shipx.production.token': secret('token') },
          }) },
          secretCrypto: { decrypt: (input) => ok(input.ciphertext) },
          shipx: { real: { ...client, getShipment: async (...input) => {
            await change.beforeAnswer?.();
            return client.getShipment(...input);
          } }, fake: client },
          clock: { nowIso: () => at },
          tracking,
          dispatchCarrier: (tenantId, input) => shipOrderFromCarrier(tenantId, input, { ...h.deps, tracking, orderDetails: {
            ...h.deps.orderDetails,
            findById: async (...lookup) => {
              await change.afterHistoryRead?.();
              return h.deps.orderDetails.findById(...lookup);
            },
          } }),
        };
        return refreshQueuedShipxShipment({ tenantId: 'workspace', orderId, environment: 'production', shipmentId: orderId, trackingRefreshDueAt: at }, deps);
      };
      const history = async () => (await h.tracking.list('workspace', orderId)).map(({ rawStatus, shipped, emailQueued }) => ({ rawStatus, shipped, emailQueued }));
      return { ...h, shipxShipments, poll, history };
    };

    it('queues the e-mail when a delivered poll overtakes the poll that saw the parcel moving', async () => {
      const orderId = 'overtaken-moving';
      const h = await pollScenario(orderId);
      const movingProjected = gate();
      const releaseMoving = gate();
      const historyRead = gate();
      const releaseDelivered = gate();
      const moving = h.poll('collected_from_sender', movingAt, { shipxShipments: { ...h.shipxShipments, refreshTracked: async (...input) => {
        const projected = await h.shipxShipments.refreshTracked(...input);
        movingProjected.open();
        await releaseMoving.opened;
        return projected;
      } } });
      await Promise.race([movingProjected.opened, moving]);
      const delivered = h.poll('delivered', deliveredAt, { tracking: { ...h.tracking, listInStoredOrder: async (...input) => {
        const readings = await h.tracking.listInStoredOrder(...input);
        historyRead.open();
        await releaseDelivered.opened;
        return readings;
      } } });
      try {
        await Promise.race([historyRead.opened, delivered]);
        releaseMoving.open();
        expect(await moving).toBe(true);
        expect(await h.stored()).toMatchObject({ fulfilmentStatus: 'to_pack' });
      } finally {
        releaseMoving.open();
        releaseDelivered.open();
        await Promise.allSettled([moving, delivered]);
      }
      expect(await delivered).toBe(true);
      expect(await h.stored()).toMatchObject({ fulfilmentStatus: 'shipped' });
      expect(await eventsFor(orderId)).toHaveLength(1);
      expect(await h.queued()).toHaveLength(1);
      expect(h.dispatchEmail).toHaveBeenCalledTimes(1);
      expect(await h.history()).toEqual([
        { rawStatus: 'collected_from_sender', shipped: false, emailQueued: false },
        { rawStatus: 'delivered', shipped: true, emailQueued: true },
      ]);
    });

    it.each(['earliest', 'latest'] as const)('ships a parcel first seen delivered without an e-mail when the %s of three overlapping polls dispatches first', async (first) => {
      const orderId = `overlapping-${first}`;
      const h = await pollScenario(orderId);
      const heldPoll = async (rawStatus: string, at: string) => {
        const historyRead = gate();
        const release = gate();
        const finished = h.poll(rawStatus, at, { afterHistoryRead: async () => {
          historyRead.open();
          await release.opened;
        } });
        await Promise.race([historyRead.opened, finished]);
        return async () => {
          release.open();
          return finished;
        };
      };
      const earliest = await heldPoll('delivered', movingAt);
      const moving = await heldPoll('collected_from_sender', deliveredAt);
      const latest = await heldPoll('delivered', '2026-11-05T09:45:00.000Z');
      expect(await h.history()).toHaveLength(3);
      expect(await h.stored()).toMatchObject({ fulfilmentStatus: 'to_pack' });
      for (const finish of first === 'earliest' ? [earliest, moving, latest] : [latest, moving, earliest]) await finish();
      expect(await h.stored()).toMatchObject({ fulfilmentStatus: 'shipped' });
      expect(await eventsFor(orderId)).toMatchObject([{ payload: { emailQueued: false } }]);
      expect(await h.queued()).toEqual([]);
      expect(h.dispatchEmail).not.toHaveBeenCalled();
    });

    it('stores no observation for a poll whose projection is refused', async () => {
      const orderId = 'refused-moving';
      const h = await pollScenario(orderId);
      expect(await h.poll('collected_from_sender', movingAt, { beforeAnswer: () => h.poll('delivered', deliveredAt) })).toBe(false);
      expect(await h.shipxShipments.findByOrder('workspace', orderId)).toMatchObject({ status: 'delivered' });
      expect(await h.history()).toEqual([{ rawStatus: 'delivered', shipped: true, emailQueued: false }]);
      expect(await eventsFor(orderId)).toHaveLength(1);
      expect(await h.queued()).toEqual([]);
    });
  });
});
