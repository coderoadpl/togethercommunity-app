import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { orderSchema } from '#core/domain/index.js';
import { createOrderRepository } from './repositories.js';
import { invoices, members, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const company = { nip: '5555555555', companyName: 'Example Company', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };
const privatePerson = { nip: null, companyName: 'Jane Example', address: 'Side Street 2', postalCode: '00-002', city: 'Warsaw', country: 'PL' };
let database: Awaited<ReturnType<typeof createTestDatabase>>;

const ids = (page: { orders: Array<{ id: string }> }): string[] => page.orders.map((order) => order.id);

beforeAll(async () => {
  database = await createTestDatabase('together_order_list_filters', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  const now = '2026-11-01T12:00:00.000Z';
  await database.db.insert(tenants).values(['workspace', 'other'].map((id) => ({ id, slug: id, name: id, createdAt: now })));
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.com', name: 'Buyer' });
  await database.db.insert(members).values(['workspace', 'other'].map((tenantId) => ({ id: `${tenantId}-member`, tenantId, userId: 'buyer', email: 'buyer@example.com', createdAt: now })));
  await database.db.insert(products).values(['workspace', 'other'].map((tenantId) => ({ id: `${tenantId}-product`, tenantId, slug: `${tenantId}-download`, type: 'digital_download' as const, title: 'Download', description: '', priceCents: 100, currency: 'PLN', published: true, createdAt: now })));
  const repository = createOrderRepository(database.db);
  for (const [id, tenantId, billing, invoiceRequested, amountCents, createdAt] of [
    ['company-invoiced', 'workspace', company, true, 300, '2026-11-01T10:00:00.000Z'],
    ['company-pending', 'workspace', company, true, 100, '2026-11-02T10:00:00.000Z'],
    ['private-pending', 'workspace', privatePerson, false, 300, '2026-11-03T10:00:00.000Z'],
    ['no-billing', 'workspace', null, undefined, 200, '2026-11-04T10:00:00.000Z'],
    ['other-company', 'other', company, true, 500, '2026-11-05T10:00:00.000Z'],
  ] as const) {
    await repository.create(tenantId, orderSchema.parse({ id, tenantId, memberId: `${tenantId}-member`, productId: `${tenantId}-product`, priceId: null, kind: 'one_time', status: 'paid', amountCents, currency: 'PLN', provider: 'simulated', providerObjectIds: { checkoutSession: `cs-${id}` }, couponId: null, discountCents: 0, billing, invoiceRequested, createdAt }));
  }
  await database.db.insert(invoices).values([
    { id: 'invoice-workspace', tenantId: 'workspace', orderId: 'company-invoiced', status: 'issued', provider: 'simulated', createdAt: '2026-11-01T11:00:00.000Z' },
    { id: 'invoice-mismatched-tenant', tenantId: 'other', orderId: 'company-pending', status: 'issued', provider: 'simulated', createdAt: '2026-11-02T11:00:00.000Z' },
    { id: 'invoice-other', tenantId: 'other', orderId: 'other-company', status: 'issued', provider: 'simulated', createdAt: '2026-11-05T11:00:00.000Z' },
  ]);
});
afterAll(async () => { await database?.close(); });

describe('order list invoice and billing filters', () => {
  it.each([
    [{ invoice: 'with' as const }, ['company-invoiced']],
    [{ invoice: 'without' as const }, ['no-billing', 'private-pending', 'company-pending']],
    [{ billing: 'requested' as const }, ['private-pending', 'company-pending', 'company-invoiced']],
    [{ billing: 'company' as const }, ['company-pending', 'company-invoiced']],
    [{ billing: 'private' as const }, ['private-pending']],
    [{ invoiceRequested: 'yes' as const }, ['company-pending', 'company-invoiced']],
    [{ invoiceRequested: 'no' as const }, ['private-pending']],
    [{ invoiceRequested: 'unknown' as const }, ['no-billing']],
    [{ invoiceRequested: 'yes' as const, invoice: 'without' as const }, ['company-pending']],
    [{ billing: 'none' as const }, ['no-billing']],
    [{ invoice: 'without' as const, billing: 'company' as const }, ['company-pending']],
  ])('filters and counts %o inside the workspace', async (filter, expected) => {
    const page = await createOrderRepository(database.db).list('workspace', { ...filter, page: 1, pageSize: 20 });
    expect(ids(page)).toEqual(expected);
    expect(page.total).toBe(expected.length);
  });

  it('never counts another workspace\'s invoice or billing', async () => {
    const repository = createOrderRepository(database.db);
    expect(await repository.list('other', { invoice: 'without', page: 1, pageSize: 20 })).toMatchObject({ total: 0, orders: [] });
    expect(await repository.list('other', { invoiceRequested: 'unknown', page: 1, pageSize: 20 })).toMatchObject({ total: 0, orders: [] });
    expect(ids(await repository.list('other', { invoiceRequested: 'yes', page: 1, pageSize: 20 }))).toEqual(['other-company']);
    expect(ids(await repository.list('other', { billing: 'company', page: 1, pageSize: 20 }))).toEqual(['other-company']);
  });
});

describe('order list sort', () => {
  it('keeps newest first when no sort is given', async () => {
    expect(ids(await createOrderRepository(database.db).list('workspace', { page: 1, pageSize: 20 })))
      .toEqual(['no-billing', 'private-pending', 'company-pending', 'company-invoiced']);
  });

  it('sorts by creation date ascending', async () => {
    expect(ids(await createOrderRepository(database.db).list('workspace', { sortBy: 'createdAt', sortDirection: 'asc', page: 1, pageSize: 20 })))
      .toEqual(['company-invoiced', 'company-pending', 'private-pending', 'no-billing']);
  });

  it('sorts by amount with the creation date as the tie-breaker', async () => {
    const repository = createOrderRepository(database.db);
    expect(ids(await repository.list('workspace', { sortBy: 'amountCents', sortDirection: 'desc', page: 1, pageSize: 20 })))
      .toEqual(['private-pending', 'company-invoiced', 'no-billing', 'company-pending']);
    expect(ids(await repository.list('workspace', { sortBy: 'amountCents', sortDirection: 'asc', page: 1, pageSize: 20 })))
      .toEqual(['company-pending', 'no-billing', 'company-invoiced', 'private-pending']);
  });

  it('pages a sorted result without repeating rows', async () => {
    const repository = createOrderRepository(database.db);
    const first = await repository.list('workspace', { sortBy: 'amountCents', sortDirection: 'asc', page: 1, pageSize: 2 });
    const second = await repository.list('workspace', { sortBy: 'amountCents', sortDirection: 'asc', page: 2, pageSize: 2 });
    expect([...ids(first), ...ids(second)]).toEqual(['company-pending', 'no-billing', 'company-invoiced', 'private-pending']);
  });

  it('returns the same filtered and ordered rows from listAll as from list', async () => {
    const repository = createOrderRepository(database.db);
    const listAll = repository.listAll;
    expect(listAll).toBeDefined();
    if (listAll === undefined) return;
    const all = await listAll('workspace', { billing: 'company', sortBy: 'createdAt', sortDirection: 'desc' });
    const page = await repository.list('workspace', { billing: 'company', sortBy: 'createdAt', sortDirection: 'desc', page: 1, pageSize: 20 });
    expect(all.map((order) => order.id)).toEqual(ids(page));
    expect(all).toEqual(page.orders);
  });
});

describe('order list and unpaged read over more rows than one export page', () => {
  const BULK = 230;
  const ORDERS_PER_CREATION_TIME = 3;
  const expectedIds = (direction: 'asc' | 'desc'): string[] => {
    const rows = Array.from({ length: BULK }, (_value, index) => ({ id: `bulk-${String((index * 37) % 1000).padStart(3, '0')}-${String(index)}`, group: Math.floor(index / ORDERS_PER_CREATION_TIME) }));
    const sorted = rows.sort((left, right) => left.group - right.group || (left.id < right.id ? -1 : 1)).map((row) => row.id);
    return direction === 'asc' ? sorted : sorted.reverse();
  };

  beforeAll(async () => {
    const now = '2026-11-01T12:00:00.000Z';
    await database.db.insert(tenants).values({ id: 'bulk', slug: 'bulk', name: 'bulk', createdAt: now });
    await database.db.insert(members).values({ id: 'bulk-member', tenantId: 'bulk', userId: 'buyer', email: 'buyer@example.com', createdAt: now });
    await database.db.insert(products).values({ id: 'bulk-product', tenantId: 'bulk', slug: 'bulk-download', type: 'digital_download' as const, title: 'Download', description: '', priceCents: 100, currency: 'PLN', published: true, createdAt: now });
    const repository = createOrderRepository(database.db);
    for (let index = 0; index < BULK; index += 1) {
      const id = `bulk-${String((index * 37) % 1000).padStart(3, '0')}-${String(index)}`;
      await repository.create('bulk', orderSchema.parse({
        id, tenantId: 'bulk', memberId: 'bulk-member', productId: 'bulk-product', priceId: null, kind: 'one_time', status: index % 2 === 0 ? 'paid' : 'refunded',
        amountCents: 100 * (index % 4), currency: 'PLN', provider: 'simulated', providerObjectIds: { checkoutSession: `cs-${id}` }, couponId: null, discountCents: 0,
        billing: null, createdAt: new Date(Date.parse('2026-08-01T00:00:00.000Z') + Math.floor(index / ORDERS_PER_CREATION_TIME) * 60_000).toISOString(),
      }));
    }
    await database.db.insert(invoices).values([
      { id: 'bulk-invoice-failed', tenantId: 'bulk', orderId: 'bulk-000-0', status: 'failed', provider: 'simulated', createdAt: '2026-11-03T11:00:00.000Z' },
      { id: 'bulk-invoice-issued', tenantId: 'bulk', orderId: 'bulk-000-0', status: 'issued', provider: 'simulated', createdAt: '2026-11-02T11:00:00.000Z' },
    ]);
  }, 120_000);

  it.each(['desc', 'asc'] as const)('orders by creation time then id, %s, across pages', async (sortDirection) => {
    const repository = createOrderRepository(database.db);
    const pages = [];
    for (const page of [1, 2, 3]) pages.push(await repository.list('bulk', { sortDirection, page, pageSize: 100 }));
    expect(pages.flatMap(ids)).toEqual(expectedIds(sortDirection));
    expect(pages.map((page) => page.total)).toEqual([BULK, BULK, BULK]);
  });

  it('returns from listAll exactly the concatenated pages for every sort and filter', async () => {
    const repository = createOrderRepository(database.db);
    const listAll = repository.listAll;
    if (listAll === undefined) throw new Error('listAll is missing');
    for (const query of [
      {}, { sortDirection: 'asc' as const }, { sortBy: 'amountCents' as const }, { sortBy: 'amountCents' as const, sortDirection: 'asc' as const },
      { status: 'paid' as const }, { search: 'buyer' }, { search: 'nobody' }, { invoice: 'with' as const }, { mode: 'live' as const, status: 'refunded' as const },
    ]) {
      const first = await repository.list('bulk', { ...query, page: 1, pageSize: 100 });
      const rest = [];
      for (let page = 2; page <= Math.ceil(first.total / 100); page += 1) rest.push(await repository.list('bulk', { ...query, page, pageSize: 100 }));
      const paged = [...first.orders, ...rest.flatMap((page) => page.orders)];
      const all = await listAll('bulk', query);
      expect(all).toEqual(paged);
      expect(all).toHaveLength(first.total);
      expect(all.every((order) => order.tenantId === 'bulk')).toBe(true);
    }
  });

  it('counts the same rows with and without a search, and none of another workspace', async () => {
    const repository = createOrderRepository(database.db);
    expect((await repository.list('bulk', { page: 1, pageSize: 1 })).total).toBe(BULK);
    expect((await repository.list('bulk', { search: 'buyer@example', page: 1, pageSize: 1 })).total).toBe(BULK);
    expect((await repository.list('bulk', { status: 'paid', page: 1, pageSize: 1 })).total).toBe(BULK / 2);
    expect((await repository.list('workspace', { page: 1, pageSize: 1 })).total).toBe(4);
    expect(await repository.listAll?.('nobody', {})).toEqual([]);
  });

  it('keeps the working invoice first and flags several invoices on a long read', async () => {
    const all = await createOrderRepository(database.db).listAll?.('bulk', {});
    const invoiced = all?.find((order) => order.id === 'bulk-000-0');
    expect(invoiced).toMatchObject({ invoice: { id: 'bulk-invoice-issued' }, hasMultipleInvoices: true });
    expect(all?.filter((order) => order.invoice !== null)).toHaveLength(1);
  });
});

describe('unpaged read over an invoice history longer than the argument limit of a call', () => {
  const ORDER_COUNT = 60;
  const FAILED_PER_ORDER = 2500;
  const orderId = (index: number): string => `history-order-${String(index).padStart(2, '0')}`;
  const hasIssuedInvoice = (index: number): boolean => index % 2 === 0;
  const indexes = Array.from({ length: ORDER_COUNT }, (_value, index) => index);

  beforeAll(async () => {
    const now = '2026-11-01T12:00:00.000Z';
    await database.db.insert(tenants).values({ id: 'history', slug: 'history', name: 'history', createdAt: now });
    await database.db.insert(members).values({ id: 'history-member', tenantId: 'history', userId: 'buyer', email: 'buyer@example.com', createdAt: now });
    await database.db.insert(products).values({ id: 'history-product', tenantId: 'history', slug: 'history-download', type: 'digital_download' as const, title: 'Download', description: '', priceCents: 100, currency: 'PLN', published: true, createdAt: now });
    const repository = createOrderRepository(database.db);
    for (const index of indexes) {
      await repository.create('history', orderSchema.parse({
        id: orderId(index), tenantId: 'history', memberId: 'history-member', productId: 'history-product', priceId: null, kind: 'one_time', status: 'paid',
        amountCents: 100, currency: 'PLN', provider: 'simulated', providerObjectIds: { checkoutSession: `cs-${orderId(index)}` }, couponId: null, discountCents: 0,
        billing: null, createdAt: new Date(Date.parse('2026-08-01T00:00:00.000Z') + index * 60_000).toISOString(),
      }));
    }
    await database.db.execute(sql`
      INSERT INTO invoices (id, tenant_id, order_id, status, provider, created_at)
      SELECT orders.id || '-failed-' || attempt, orders.tenant_id, orders.id, 'failed', 'simulated',
        to_char(timestamp '2026-09-01' + attempt * interval '1 minute', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"')
      FROM orders CROSS JOIN generate_series(1, ${FAILED_PER_ORDER}::int) AS attempt
      WHERE orders.tenant_id = 'history'`);
    await database.db.insert(invoices).values(indexes.filter(hasIssuedInvoice).map((index) => ({
      id: `${orderId(index)}-issued`, tenantId: 'history', orderId: orderId(index), status: 'issued' as const, provider: 'simulated' as const, createdAt: '2026-08-15T00:00:00.000Z',
    })));
  }, 120_000);

  it('returns every order with its issued invoice first, otherwise its newest failed one', async () => {
    const all = await createOrderRepository(database.db).listAll?.('history', { sortDirection: 'asc' });
    expect(all?.map((order) => [order.id, order.invoice?.id, order.hasMultipleInvoices])).toEqual(indexes.map((index) => [
      orderId(index),
      hasIssuedInvoice(index) ? `${orderId(index)}-issued` : `${orderId(index)}-failed-${String(FAILED_PER_ORDER)}`,
      true,
    ]));
  }, 60_000);
});
