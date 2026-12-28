import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPaymentEventRejectionRepository } from './payment-event-rejections.js';
import { members, orders, paymentEventRejections, processedPaymentEvents, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-11-20T10:00:00.000Z';
let database: Awaited<ReturnType<typeof createTestDatabase>>;

const rejection = (eventId: string, seenAt: string, reasonMessage = 'Checkout snapshot not found') => ({
  eventId,
  eventType: 'checkout.session.completed',
  checkoutSessionId: `cs_${eventId}`,
  reasonCode: 'validation' as const,
  reasonMessage,
  seenAt,
});

const holding = async (url: string, statements: (client: pg.Client) => Promise<void>) => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query('begin');
  await statements(client);
  return {
    commit: async () => { await client.query('commit'); await client.end(); },
  };
};

const lockQueue = async (url: string, advisoryOnly = false): Promise<number> => {
  const observer = new pg.Client({ connectionString: url });
  await observer.connect();
  try {
    const result = await observer.query<{ count: number }>("select count(*)::int as count from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database() and (not $1::boolean or query like 'select pg_advisory_xact_lock(%')", [advisoryOnly]);
    return result.rows[0]?.count ?? 0;
  } finally {
    await observer.end();
  }
};

beforeAll(async () => {
  database = await createTestDatabase('together_payment_event_rejections', baseDatabaseUrl);
  await database.db.insert(tenants).values([
    { id: 'tenant-acme', slug: 'acme', name: 'Acme', createdAt: now },
    { id: 'tenant-studio', slug: 'studio', name: 'Studio', createdAt: now },
  ]);
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.org', name: 'Buyer' });
  for (const tenantId of ['tenant-acme', 'tenant-studio']) {
    await database.db.insert(members).values({ id: `member-${tenantId}`, tenantId, userId: 'buyer', email: 'buyer@example.org', createdAt: now });
    await database.db.insert(products).values({
      id: `product-${tenantId}`, tenantId, description: '', slug: 'course', title: 'Course', priceCents: 4900, currency: 'PLN', published: true, createdAt: now,
    });
  }
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(async () => {
  await database.db.delete(paymentEventRejections);
  await database.db.delete(processedPaymentEvents);
  await database.db.delete(orders);
});

const insertOrder = (tenantId: string, checkoutSession: string, mode: 'live' | 'test') => database.db.insert(orders).values({
  id: `order-${tenantId}-${checkoutSession}-${mode}`, tenantId, mode, memberId: `member-${tenantId}`, productId: `product-${tenantId}`, kind: 'one_time',
  status: 'paid', amountCents: 4900, currency: 'PLN', provider: 'stripe', providerObjectIds: { checkoutSession }, createdAt: now,
});

describe('payment event rejection repository', () => {
  it('serializes resolution with a refusal paused after finding no processed event', async () => {
    const blocker = new pg.Client({ connectionString: database.url });
    await blocker.connect();
    await blocker.query('begin');
    await blocker.query('lock table payment_event_rejections in share mode');
    const repository = createPaymentEventRejectionRepository(database.db);
    const refused = repository.recordSourceRefusal('tenant-acme', rejection('evt_racing', now), 'live');
    let completed = Promise.resolve();
    try {
      await vi.waitFor(async () => {
        await blocker.query('select pg_stat_clear_snapshot()');
        const waiting = await blocker.query<{ found: number }>(`select 1 as found from pg_stat_activity where datname = current_database()
          and wait_event_type = 'Lock' and query like 'insert into "payment_event_rejections"%'`);
        expect(waiting.rows.length).toBe(1);
      });
      await database.db.insert(processedPaymentEvents).values({ tenantId: 'tenant-acme', id: 'evt_racing',
        type: 'checkout.session.completed', objectId: 'cs_racing', processedAt: now });
      completed = repository.resolve('tenant-acme', 'evt_racing', now);
      await vi.waitFor(async () => {
        await blocker.query('select pg_stat_clear_snapshot()');
        const waiting = await blocker.query<{ found: number }>(`select 1 as found from pg_stat_activity where datname = current_database()
          and wait_event_type = 'Lock' and query like 'select pg_advisory_xact_lock(%'`);
        expect(waiting.rows.length).toBe(1);
      });
    } finally {
      await blocker.query('commit');
      await blocker.end();
      await Promise.all([refused, completed]);
    }
    expect(await repository.listUnresolved('tenant-acme', 10)).toEqual([]);
    const [row] = await database.db.select().from(paymentEventRejections);
    expect(new Date(row?.resolvedAt ?? '').toISOString()).toBe(now);
  });

  it('serializes ordinary recording before resolution for an existing event row', async () => {
    const repository = createPaymentEventRejectionRepository(database.db);
    await repository.record('tenant-acme', rejection('evt_existing', now));
    await insertOrder('tenant-acme', 'cs_evt_existing', 'live');
    const blocker = await holding(database.url, async (client) => {
      await client.query('select 1 from payment_event_rejections where tenant_id = $1 and event_id = $2 for update', ['tenant-acme', 'evt_existing']);
    });
    const recording = repository.record('tenant-acme', rejection('evt_existing', '2026-11-20T11:00:00.000Z'));
    let resolving: Promise<void> | undefined;
    try {
      await vi.waitFor(async () => expect(await lockQueue(database.url)).toBeGreaterThanOrEqual(1));
      resolving = repository.resolve('tenant-acme', 'evt_existing', '2026-11-20T12:00:00.000Z');
      await vi.waitFor(async () => expect(await lockQueue(database.url, true)).toBe(1));
    } finally {
      await blocker.commit();
      await Promise.all([recording, resolving ?? Promise.resolve()]);
    }
    const [row] = await database.db.select().from(paymentEventRejections).where(eq(paymentEventRejections.eventId, 'evt_existing'));
    expect(row?.attempts).toBe(2);
    expect(row?.resolvedAt === null ? null : new Date(row?.resolvedAt ?? '').toISOString()).toBe('2026-11-20T12:00:00.000Z');
  });

  it.each(['live', 'test'] as const)('deduplicates %s source refusals and leaves processed events and resolved records unchanged', async (mode) => {
    const repository = createPaymentEventRejectionRepository(database.db);
    const input = rejection('evt_refused', now);
    await repository.recordSourceRefusal('tenant-acme', input, mode);
    await repository.recordSourceRefusal('tenant-acme', input, mode);
    expect(await repository.listUnresolved('tenant-acme', 10)).toMatchObject([{ attempts: 2, resolvedAt: null }]);
    await database.db.insert(processedPaymentEvents).values({ tenantId: 'tenant-acme', id: mode === 'test' ? 'test:evt_refused' : 'evt_refused',
      type: input.eventType, objectId: input.checkoutSessionId, processedAt: now });
    await repository.resolve('tenant-acme', input.eventId, now);
    const before = await database.db.select().from(paymentEventRejections);
    await repository.recordSourceRefusal('tenant-acme', input, mode);
    expect(await database.db.select().from(paymentEventRejections)).toEqual(before);
    await database.db.delete(paymentEventRejections);
    await repository.recordSourceRefusal('tenant-acme', input, mode);
    expect(await database.db.select().from(paymentEventRejections)).toEqual([]);
  });

  it('creates the record on the first refusal and counts later refusals of the same event', async () => {
    const repository = createPaymentEventRejectionRepository(database.db);

    const first = await repository.record('tenant-acme', rejection('evt_1', now));
    const third = await repository.record('tenant-acme', rejection('evt_1', '2026-11-20T11:00:00.000Z'))
      .then(() => repository.record('tenant-acme', rejection('evt_1', '2026-11-20T12:00:00.000Z', 'Checkout total does not match its lines')));

    expect(first).toEqual({
      tenantId: 'tenant-acme', eventId: 'evt_1', eventType: 'checkout.session.completed', checkoutSessionId: 'cs_evt_1',
      reasonCode: 'validation', reasonMessage: 'Checkout snapshot not found',
      firstSeenAt: now, lastSeenAt: now, attempts: 1, resolvedAt: null,
    });
    expect(third).toMatchObject({
      firstSeenAt: now, lastSeenAt: '2026-11-20T12:00:00.000Z', attempts: 3, reasonMessage: 'Checkout total does not match its lines',
    });
    expect(await database.db.select().from(paymentEventRejections)).toHaveLength(1);
  });

  it('keeps the earliest first sighting, the latest last sighting and the latest reason when refusals arrive out of order', async () => {
    const repository = createPaymentEventRejectionRepository(database.db);
    const later = '2026-11-20T12:00:00.000Z';

    await repository.record('tenant-acme', { ...rejection('evt_late', later, 'Checkout total does not match its lines'), eventType: 'checkout.session.async_payment_succeeded' });
    const recorded = await repository.record('tenant-acme', rejection('evt_late', now));

    expect(recorded).toMatchObject({
      firstSeenAt: now, lastSeenAt: later, attempts: 2,
      eventType: 'checkout.session.async_payment_succeeded', reasonMessage: 'Checkout total does not match its lines',
    });
  });

  it('keeps the same event id of two workspaces apart', async () => {
    const repository = createPaymentEventRejectionRepository(database.db);

    await repository.record('tenant-acme', rejection('evt_shared', now));
    await repository.record('tenant-studio', rejection('evt_shared', now));
    await repository.resolve('tenant-studio', 'evt_shared', '2026-11-20T11:00:00.000Z');

    expect(await repository.listUnresolved('tenant-acme', 10)).toMatchObject([{ tenantId: 'tenant-acme', eventId: 'evt_shared', attempts: 1 }]);
    expect(await repository.listUnresolved('tenant-studio', 10)).toEqual([]);
  });

  it('resolves once, lists only unresolved records newest first, and reopens a resolved record that is refused again', async () => {
    const repository = createPaymentEventRejectionRepository(database.db);
    await repository.record('tenant-acme', rejection('evt_old', now));
    await repository.record('tenant-acme', rejection('evt_new', '2026-11-20T11:00:00.000Z'));
    await repository.record('tenant-acme', rejection('evt_done', now));

    await repository.resolve('tenant-acme', 'evt_done', '2026-11-20T12:00:00.000Z');
    await repository.resolve('tenant-acme', 'evt_done', '2026-11-20T13:00:00.000Z');

    expect((await repository.listUnresolved('tenant-acme', 10)).map((row) => row.eventId)).toEqual(['evt_new', 'evt_old']);
    expect((await repository.listUnresolved('tenant-acme', 1)).map((row) => row.eventId)).toEqual(['evt_new']);
    const [done] = await database.db.select().from(paymentEventRejections).where(eq(paymentEventRejections.eventId, 'evt_done'));
    expect(done?.resolvedAt === null ? null : new Date(done?.resolvedAt ?? '').toISOString()).toBe('2026-11-20T12:00:00.000Z');

    expect(await repository.record('tenant-acme', rejection('evt_done', '2026-11-20T14:00:00.000Z'))).toMatchObject({ attempts: 2, resolvedAt: null });
  });

  it('leaves out an unresolved record whose checkout session now has a live order of the same workspace', async () => {
    const repository = createPaymentEventRejectionRepository(database.db);
    await repository.record('tenant-acme', rejection('evt_ordered', now));
    await repository.record('tenant-acme', rejection('evt_test_order', now));
    await repository.record('tenant-acme', rejection('evt_other_workspace', now));
    await repository.record('tenant-acme', { ...rejection('evt_no_session', now), checkoutSessionId: null });
    await insertOrder('tenant-acme', 'cs_evt_ordered', 'live');
    await insertOrder('tenant-acme', 'cs_evt_test_order', 'test');
    await insertOrder('tenant-studio', 'cs_evt_other_workspace', 'live');

    expect((await repository.listUnresolved('tenant-acme', 10)).map((row) => row.eventId).sort()).toEqual([
      'evt_no_session', 'evt_other_workspace', 'evt_test_order',
    ]);
  });

  it('resolves only the matching lookup cause in the requested tenant and preserves the first resolution time', async () => {
    const repository = createPaymentEventRejectionRepository(database.db);
    const reasonMessage = 'Stripe invoice lookup failed';
    await repository.record('tenant-acme', rejection('evt_lookup', now, reasonMessage));
    await repository.record('tenant-studio', rejection('evt_lookup', now, reasonMessage));
    await repository.record('tenant-acme', rejection('evt_business', now, 'The payment did not pass validation'));
    await repository.resolve('tenant-acme', 'evt_lookup', '2026-11-20T11:00:00.000Z', { reasonMessage });
    await repository.resolve('tenant-acme', 'evt_lookup', '2026-11-20T12:00:00.000Z', { reasonMessage });
    await repository.resolve('tenant-acme', 'evt_business', '2026-11-20T11:00:00.000Z', { reasonMessage });
    expect(await repository.listUnresolved('tenant-acme', 10)).toMatchObject([{ eventId: 'evt_business', resolvedAt: null }]);
    expect(await repository.listUnresolved('tenant-studio', 10)).toMatchObject([{ eventId: 'evt_lookup', resolvedAt: null }]);
    const rows = await database.db.select().from(paymentEventRejections);
    const resolved = rows.find((row) => row.tenantId === 'tenant-acme' && row.eventId === 'evt_lookup');
    expect(new Date(resolved?.resolvedAt ?? '').toISOString()).toBe('2026-11-20T11:00:00.000Z');
  });

  it('leaves an unknown event alone on resolve', async () => {
    const repository = createPaymentEventRejectionRepository(database.db);

    await repository.resolve('tenant-acme', 'evt_missing', now);

    expect(await database.db.select().from(paymentEventRejections)).toEqual([]);
  });
});
