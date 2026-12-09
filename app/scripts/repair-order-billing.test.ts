import { execFile } from 'node:child_process';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { z } from 'zod';

import { applyOrderBillingRepair, previewOrderBillingRepair, restoreOrderBillingRepair, type OrderBillingRestoreEntry } from '#adapters/db/order-billing-repair.js';
import { invoices, members, orders, products, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { createRecordedStripeCheckoutBillingReader } from '#adapters/payment/stripe-testing.js';
import { ok } from '#core/domain/index.js';

import { readOrderBillingRestoreFile, writeOrderBillingRestoreFile } from './order-billing-restore-file.js';

const execute = promisify(execFile);
const key = Buffer.alloc(32, 7).toString('base64');
const at = '2026-11-04T12:00:00.000Z';
const tenantId = 'workspace-one';
const anotherTenant = 'workspace-two';
const providerNip = '1234563218';
const storedNip = '5555555555';
const personalText = ['Buyer Name', 'Company Name', 'Main Street', 'Warsaw', '00-001', providerNip, storedNip, 'buyer@example.test'];
const bogus = { nip: null, companyName: 'Buyer Name', address: '', postalCode: '', city: '', country: 'PL' };
const address = { nip: null, companyName: 'Buyer Name', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };
const providerAddress = { line1: 'Main Street 1', line2: null, city: 'Warsaw', postal_code: '00-001', country: 'PL' };
const sessions: Record<string, { status: number; body: unknown }> = {
  'cs_nip_paid': { status: 200, body: { directCheckout: 'true', customer_details: { name: 'Buyer Name', business_name: null, address: { ...providerAddress, line1: null, city: null, postal_code: null }, tax_ids: [{ type: 'pl_nip', value: providerNip }] } } },
  'cs_nip_none': { status: 200, body: { directCheckout: 'true', customer_details: { name: 'Buyer Name', business_name: 'Company Name', address: providerAddress, tax_ids: [{ type: 'pl_nip', value: providerNip }] } } },
  'cs_bogus': { status: 200, body: { directCheckout: 'true', customer_details: { name: 'Buyer Name', address: { ...providerAddress, line1: null, city: null, postal_code: null }, tax_ids: [] } } },
  'cs_address': { status: 200, body: { directCheckout: 'true', customer_details: { name: 'Buyer Name', address: providerAddress, tax_ids: [] } } },
  'cs_failing': { status: 500, body: null },
};
const providerRequests: string[] = [];
const respond = async (request: Request) => {
  const id = new URL(request.url).pathname.split('/').at(-1) ?? '';
  providerRequests.push(id);
  const session = sessions[id];
  if (session === undefined || session.status !== 200) {
    return Response.json({ error: { type: 'api_error', message: 'Unavailable' } }, { status: session?.status ?? 404 });
  }
  const body = z.object({ directCheckout: z.string(), customer_details: z.unknown() }).parse(session.body);
  return Response.json({ id, object: 'checkout.session', metadata: { tenantId, directCheckout: body.directCheckout }, customer_details: body.customer_details });
};
const reader = createRecordedStripeCheckoutBillingReader({ resolve: async () => ok('rk_live_fixture') }, respond);
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let directory: string;

const stripeOrder = (id: string, checkoutSession: string) => ({ id, provider: 'stripe' as const, providerObjectIds: { checkoutSession }, salesLinkId: 'sales-link' });

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'order-billing-repair-'));
  database = await createTestDatabase('together_order_billing_repair_cli', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  const { db } = database;
  await db.insert(tenants).values([tenantId, anotherTenant].map((id) => ({ id, slug: id, name: 'Workspace', createdAt: at })));
  await db.insert(members).values([tenantId, anotherTenant].map((tenant) => ({ id: 'buyer', tenantId: tenant, userId: 'buyer-user', email: 'buyer@example.test', createdAt: at })));
  const offer = { type: 'physical', slug: 'print', title: 'Print', description: '', priceCents: 1000, currency: 'PLN', published: true, accessItems: [], createdAt: at } as const;
  await db.insert(products).values([tenantId, anotherTenant].map((tenant) => ({ ...offer, id: 'print', tenantId: tenant, accessItems: [] })));
  const purchase = { tenantId, memberId: 'buyer', productId: 'print', kind: 'one_time', status: 'paid', amountCents: 1000, currency: 'PLN', provider: 'simulated', createdAt: at } as const;
  await db.insert(orders).values([
    { ...purchase, ...stripeOrder('restore-nip-paid', 'cs_nip_paid'), billing: bogus, invoiceRequested: true },
    { ...purchase, ...stripeOrder('restore-nip-refunded', 'cs_nip_none'), status: 'partially_refunded' },
    { ...purchase, ...stripeOrder('bogus-direct', 'cs_bogus'), billing: bogus, invoiceRequested: true },
    { ...purchase, id: 'bogus-simulated', billing: bogus },
    { ...purchase, ...stripeOrder('bogus-unverified', 'cs_failing'), billing: bogus, invoiceRequested: true },
    { ...purchase, id: 'bogus-invoiced', billing: bogus },
    { ...purchase, id: 'nip-unknown', billing: { ...address, nip: storedNip } },
    { ...purchase, id: 'address-together', billing: address },
    { ...purchase, ...stripeOrder('address-direct', 'cs_address'), billing: address },
    { ...purchase, id: 'no-billing', status: 'refunded' },
    { ...purchase, id: 'already-false', invoiceRequested: false },
    { ...purchase, id: 'pending-bogus', status: 'pending', billing: bogus },
    { ...purchase, id: 'other-bogus', tenantId: anotherTenant, billing: bogus },
    { ...purchase, id: 'other-unknown', tenantId: anotherTenant, billing: { ...address, nip: storedNip } },
  ]);
  await db.insert(invoices).values({ id: 'invoice', tenantId, orderId: 'bogus-invoiced', status: 'issued', provider: 'ifirma', createdAt: at });
}, 60000);
afterAll(async () => { await database?.close(); });

const allOrders = async () => (await database.db.query.orders.findMany()).sort((left, right) => left.id.localeCompare(right.id));
const ids = (orderIds: string[]) => ({ count: orderIds.length, orderIds });
const expectNoPersonalData = (output: string) => {
  for (const text of personalText) expect(output).not.toContain(text);
};
const expectedPlan = {
  changedOrders: 7,
  taxIdRestored: { count: 2, orders: [{ orderId: 'restore-nip-paid', nip: '*******218' }, { orderId: 'restore-nip-refunded', nip: '*******218' }] },
  bogusBillingCleared: ids(['bogus-direct', 'bogus-simulated']),
  invoiceRequestedYes: ids(['address-together', 'nip-unknown']),
  invoiceRequestedNo: ids(['no-billing']),
  skipped: { unverified: ids(['bogus-unverified']), invoiced: ids(['bogus-invoiced']), directCheckoutAddressOnly: ids(['address-direct']), unreadable: ids([]) },
};
const nothingLeft = {
  ...expectedPlan, changedOrders: 0, taxIdRestored: { count: 0, orders: [] }, bogusBillingCleared: ids([]), invoiceRequestedYes: ids([]), invoiceRequestedNo: ids([]),
};

const saveTo = (path: string) => (entries: OrderBillingRestoreEntry[]) => writeOrderBillingRestoreFile(path, tenantId, at, entries);
const restoreFrom = async (path: string) => restoreOrderBillingRepair(database.db, tenantId, await readOrderBillingRestoreFile(path, tenantId));

it('previews every operation with masked tax ids and changes nothing', async () => {
  const before = await allOrders();
  const report = await previewOrderBillingRepair(database.db, tenantId, reader);
  expect(report).toEqual(expectedPlan);
  expectNoPersonalData(JSON.stringify(report));
  expect([...providerRequests].sort()).toEqual(['cs_address', 'cs_bogus', 'cs_failing', 'cs_nip_none', 'cs_nip_paid']);
  expect(await allOrders()).toEqual(before);
}, 60000);

it('refuses to apply above --expect-max or onto an existing restore file without writing', async () => {
  const before = await allOrders();
  const refused = join(directory, 'refused.json');
  await expect(applyOrderBillingRepair(database.db, tenantId, reader, { saveRestorePoint: saveTo(refused), expectMax: 6 }))
    .rejects.toThrow('7 orders would change, more than --expect-max 6');
  await expect(stat(refused)).rejects.toMatchObject({ code: 'ENOENT' });
  const existing = join(directory, 'existing.json');
  await writeFile(existing, 'kept\n');
  await expect(applyOrderBillingRepair(database.db, tenantId, reader, { saveRestorePoint: saveTo(existing) })).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await readFile(existing, 'utf8')).toBe('kept\n');
  expect(await allOrders()).toEqual(before);
}, 60000);

it('applies the repair through the paid-order trigger, keeps other tenants, records a restore file and replays as a no-op', async () => {
  const before = await allOrders();
  const restoreFile = join(directory, 'first.json');
  const result = await applyOrderBillingRepair(database.db, tenantId, reader, { saveRestorePoint: saveTo(restoreFile), expectMax: 7 });
  expect(result).toEqual({ applied: expectedPlan, after: nothingLeft });
  expectNoPersonalData(JSON.stringify(result));

  const after = new Map((await allOrders()).map((row) => [row.id, row]));
  expect(after.get('restore-nip-paid')).toMatchObject({ status: 'paid', billing: { ...bogus, nip: providerNip }, invoiceRequested: true });
  expect(after.get('restore-nip-refunded')).toMatchObject({
    status: 'partially_refunded', invoiceRequested: true,
    billing: { nip: providerNip, companyName: 'Company Name', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' },
  });
  for (const id of ['bogus-direct', 'bogus-simulated']) expect(after.get(id)).toMatchObject({ status: 'paid', billing: null, invoiceRequested: false });
  for (const id of ['nip-unknown', 'address-together']) expect(after.get(id)).toMatchObject({ invoiceRequested: true });
  expect(after.get('no-billing')).toMatchObject({ status: 'refunded', billing: null, invoiceRequested: false });
  const untouched = ['bogus-unverified', 'bogus-invoiced', 'address-direct', 'already-false', 'pending-bogus', 'other-bogus', 'other-unknown'];
  for (const id of untouched) expect(after.get(id)).toEqual(before.find((row) => row.id === id));

  expect((await stat(restoreFile)).mode & 0o777).toBe(0o600);
  const saved = z.object({ tenantId: z.string(), orders: z.array(z.object({ id: z.string(), status: z.string(), billing: z.unknown(), invoiceRequested: z.boolean().nullable() })) })
    .parse(JSON.parse(await readFile(restoreFile, 'utf8')));
  expect(saved.tenantId).toBe(tenantId);
  expect([...saved.orders].sort((left, right) => left.id.localeCompare(right.id))).toEqual(before
    .filter((row) => row.tenantId === tenantId && !untouched.includes(row.id))
    .map(({ id, status, billing, invoiceRequested }) => ({ id, status, billing, invoiceRequested })));

  const replay = await applyOrderBillingRepair(database.db, tenantId, reader, { saveRestorePoint: saveTo(join(directory, 'second.json')), expectMax: 0 });
  expect(replay).toEqual({ applied: nothingLeft, after: nothingLeft });
  expect(await allOrders()).toEqual([...after.values()]);
}, 60000);

it('restores the recorded values in one pass and replays the restore as a no-op', async () => {
  const restoreFile = join(directory, 'first.json');
  const original = z.object({ orders: z.array(z.object({ id: z.string() })) }).parse(JSON.parse(await readFile(restoreFile, 'utf8')));
  const restored = await restoreFrom(restoreFile);
  expect(restored).toMatchObject({ restored: ids(original.orders.map((entry) => entry.id)), unchanged: ids([]), missing: ids([]) });
  expect(restored.after.changedOrders).toBe(4);
  expectNoPersonalData(JSON.stringify(restored));
  const rows = new Map((await allOrders()).map((row) => [row.id, row]));
  expect(rows.get('restore-nip-paid')).toMatchObject({ status: 'paid', billing: bogus, invoiceRequested: true });
  expect(rows.get('restore-nip-refunded')).toMatchObject({ billing: null, invoiceRequested: null });
  expect(rows.get('bogus-direct')).toMatchObject({ status: 'paid', billing: bogus, invoiceRequested: true });
  expect(rows.get('no-billing')).toMatchObject({ billing: null, invoiceRequested: null });
  expect(await previewOrderBillingRepair(database.db, tenantId, reader)).toEqual(expectedPlan);

  const again = await restoreFrom(restoreFile);
  expect(again).toMatchObject({ restored: ids([]), unchanged: ids(original.orders.map((entry) => entry.id)), missing: ids([]) });
  await expect(readOrderBillingRestoreFile(restoreFile, anotherTenant)).rejects.toThrow('Restore file belongs to a different tenant');
}, 60000);

const runScript = (args: string[]) => execute(process.execPath, ['--import', 'tsx', 'scripts/repair-order-billing.ts', ...args], {
  env: { ...process.env, DATABASE_URL: database.url, SECRETS_MASTER_KEY: key },
});

it('prints a tenant-scoped dry run from the command line without personal data or writes', async () => {
  const before = await allOrders();
  const { stdout } = await runScript(['--tenant', anotherTenant]);
  const output = z.object({ tenantId: z.string(), mode: z.string(), planned: z.object({ changedOrders: z.number(), bogusBillingCleared: z.unknown(), invoiceRequestedYes: z.unknown() }) })
    .parse(JSON.parse(stdout));
  expect(output).toEqual({ tenantId: anotherTenant, mode: 'dry-run', planned: { changedOrders: 2, bogusBillingCleared: ids(['other-bogus']), invoiceRequestedYes: ids(['other-unknown']) } });
  expectNoPersonalData(stdout);
  expect(await allOrders()).toEqual(before);
}, 60000);

it('refuses an unknown tenant without writing', async () => {
  const before = await allOrders();
  await expect(runScript(['--tenant', 'unknown-workspace', '--apply', '--restore-file', join(directory, 'unknown.json')])).rejects.toThrow('Tenant id was not found');
  expect(await allOrders()).toEqual(before);
}, 60000);

it.each([
  { args: [], field: 'tenant' },
  { args: ['--tenant', tenantId, '--apply'], field: 'restore-file' },
  { args: ['--tenant', tenantId, '--apply', '--restore-file', 'unused.json', '--expect-max=-1'], field: 'expect-max' },
  { args: ['--tenant', tenantId, '--expect-max', '3'], field: 'apply' },
  { args: ['--tenant', tenantId, '--restore', 'unused.json', '--apply', '--restore-file', 'unused.json'], field: 'restore' },
])('refuses invalid arguments $args without writing', async ({ args, field }) => {
  const before = await allOrders();
  await expect(runScript(args)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(`"${field}"`) });
  expect(await allOrders()).toEqual(before);
}, 60000);
