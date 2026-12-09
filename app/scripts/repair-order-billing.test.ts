import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import {
  applyOrderBillingRepair, MAX_REPAIR_ENTRIES, previewOrderBillingRepair, restoreOrderBillingRepair, type OrderBillingRestoreEntry,
} from '#adapters/db/order-billing-repair.js';
import { erasedMemberImports, invoices, members, orders, products, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { createRecordedStripeCheckoutBillingReader } from '#adapters/payment/stripe-testing.js';
import { ok } from '#core/domain/index.js';

import { readOrderBillingRestoreFile, writeOrderBillingRestoreFile } from './order-billing-restore-file.js';

type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>;
type SessionBody = Record<string, unknown> | null;

const execute = promisify(execFile);
const key = Buffer.alloc(32, 7).toString('base64');
const at = '2026-11-04T12:00:00.000Z';
const recordingBegan = '2026-11-20T00:00:00.000Z';
const afterRecording = '2026-11-21T00:00:00.000Z';
const tenantId = 'workspace-one';
const anotherTenant = 'workspace-two';
const providerNip = '1234563218';
const storedNip = '5555555555';
const invalidNip = '1234567890';
const personalText = ['Buyer Name', 'Company Name', 'Main Street', 'Warsaw', '00-001', providerNip, storedNip, invalidNip, 'buyer@example.test'];
const placeholder = { nip: null, companyName: 'Buyer Name', address: '', postalCode: '', city: '', country: 'PL' };
const address = { nip: null, companyName: 'Buyer Name', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };
const nipTaxId = { type: 'pl_nip', value: providerNip };
const noAddress = { line1: null, line2: null, city: null, postal_code: null, country: 'PL' };
const providerAddress = { line1: 'Main Street 1', line2: null, city: 'Warsaw', postal_code: '00-001', country: 'PL' };

const checkoutSession = (directCheckout: string, details: Record<string, unknown>, metadata: Record<string, string> = {}) => ({
  metadata: { tenantId, directCheckout, ...metadata },
  customer_details: { name: 'Buyer Name', business_name: null, address: noAddress, tax_ids: [], ...details },
});

const sessions: Readonly<Record<string, SessionBody>> = {
  cs_nip_paid: checkoutSession('true', { tax_ids: [nipTaxId] }),
  cs_nip_none: checkoutSession('true', { business_name: 'Company Name', address: providerAddress, tax_ids: [nipTaxId] }),
  cs_nip_fill: checkoutSession('true', { address: providerAddress, tax_ids: [nipTaxId] }),
  cs_nip_country: checkoutSession('true', { tax_ids: [nipTaxId] }),
  cs_bogus: checkoutSession('true', {}),
  cs_address: checkoutSession('true', { address: providerAddress }),
  cs_direct_none: checkoutSession('true', {}),
  cs_link_form: checkoutSession('false', { business_name: 'Company Name', address: providerAddress, tax_ids: [nipTaxId] }),
  cs_tenant_mismatch: checkoutSession('true', { tax_ids: [nipTaxId] }, { tenantId: anotherTenant }),
  cs_incomplete: { metadata: { tenantId, directCheckout: 'true' } },
  cs_failing: null,
  cs_failing_flag: null,
};

const fakeProvider = (onRead: (sessionId: string) => Promise<void> = async () => {}) => {
  const requests: string[] = [];
  const reader = createRecordedStripeCheckoutBillingReader({ resolve: async () => ok('rk_live_fixture') }, async (request) => {
    const id = new URL(request.url).pathname.split('/').at(-1) ?? '';
    requests.push(id);
    await onRead(id);
    const body = sessions[id];
    if (body === undefined || body === null) {
      return Response.json({ error: { type: 'api_error', message: 'Unavailable' } }, { status: body === null ? 500 : 404 });
    }
    return Response.json({ id, object: 'checkout.session', ...body });
  });
  return { reader, requests };
};

const purchase = { tenantId, memberId: 'buyer', productId: 'print', kind: 'one_time', status: 'paid', amountCents: 1000, currency: 'PLN', provider: 'simulated', createdAt: at } as const;
const linked = (id: string, checkoutSession: string) => ({ id, provider: 'stripe' as const, providerObjectIds: { checkoutSession }, salesLinkId: 'sales-link' });
const form = (id: string, checkoutSession: string) => ({ id, provider: 'stripe' as const, providerObjectIds: { checkoutSession } });

const createWorkspace = async () => {
  const directory = await mkdtemp(join(tmpdir(), 'order-billing-repair-'));
  const database = await createTestDatabase('together_order_billing_repair', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  onTestFinished(async () => {
    await database.close();
    await rm(directory, { recursive: true, force: true });
  });
  const { db } = database;
  await db.insert(tenants).values([tenantId, anotherTenant].map((id) => ({ id, slug: id, name: 'Workspace', createdAt: at })));
  await db.insert(members).values([tenantId, anotherTenant].map((tenant) => ({ id: 'buyer', tenantId: tenant, userId: 'buyer-user', email: 'buyer@example.test', createdAt: at })));
  const offer = { type: 'physical', slug: 'print', title: 'Print', description: '', priceCents: 1000, currency: 'PLN', published: true, accessItems: [], createdAt: at } as const;
  await db.insert(products).values([tenantId, anotherTenant].map((tenant) => ({ ...offer, id: 'print', tenantId: tenant, accessItems: [] })));
  return { database, directory };
};

const insertMainOrders = async (db: TestDatabase['db']) => {
  await db.insert(orders).values([
    { ...purchase, ...linked('restore-nip-paid', 'cs_nip_paid'), billing: placeholder, invoiceRequested: true },
    { ...purchase, ...linked('restore-nip-refunded', 'cs_nip_none'), status: 'partially_refunded' },
    { ...purchase, ...linked('placeholder-fill', 'cs_nip_fill'), billing: placeholder },
    { ...purchase, ...linked('bogus-direct', 'cs_bogus'), billing: placeholder },
    { ...purchase, id: 'bogus-simulated', billing: placeholder },
    { ...purchase, ...form('bogus-form', 'cs_form_bogus'), billing: placeholder },
    { ...purchase, ...linked('bogus-unverified', 'cs_failing'), billing: placeholder, invoiceRequested: true },
    { ...purchase, id: 'bogus-invoiced', billing: placeholder },
    { ...purchase, id: 'whitespace-nip', billing: { ...placeholder, nip: '   ' }, invoiceRequested: true },
    { ...purchase, id: 'nip-unknown', billing: { ...address, nip: storedNip } },
    { ...purchase, id: 'address-together', billing: address },
    { ...purchase, ...linked('address-direct', 'cs_address'), billing: address },
    { ...purchase, ...linked('direct-none', 'cs_direct_none') },
    { ...purchase, ...form('form-no-billing', 'cs_form'), status: 'refunded' },
    { ...purchase, ...linked('link-form-nip', 'cs_link_form') },
    { ...purchase, id: 'simulated-no-billing', status: 'refunded' },
    { ...purchase, id: 'already-false', invoiceRequested: false },
    { ...purchase, id: 'pending-bogus', status: 'pending', billing: placeholder },
    { ...purchase, id: 'link-no-session', provider: 'stripe', salesLinkId: 'sales-link', billing: placeholder },
    { ...purchase, ...linked('failing-flag-set', 'cs_failing_flag'), billing: address, invoiceRequested: true },
    { ...purchase, id: 'invalid-nip', billing: { ...address, nip: invalidNip } },
    { ...purchase, id: 'unknown-key', status: 'refunded', billing: address },
    { ...purchase, ...linked('invalid-country', 'cs_nip_country'), billing: { ...placeholder, country: 'POL' } },
    { ...purchase, ...linked('tenant-mismatch', 'cs_tenant_mismatch'), billing: placeholder },
    { ...purchase, ...linked('incomplete-body', 'cs_incomplete') },
    { ...purchase, id: 'other-bogus', tenantId: anotherTenant, billing: placeholder },
    { ...purchase, id: 'other-unknown', tenantId: anotherTenant, billing: { ...address, nip: storedNip } },
  ]);
  await db.execute(`update orders set billing = billing || '{"note": "kept"}'::jsonb where id = 'unknown-key'`);
  await db.insert(invoices).values({ id: 'invoice', tenantId, orderId: 'bogus-invoiced', status: 'issued', provider: 'ifirma', createdAt: at });
};

const allOrders = async (db: TestDatabase['db']) => (await db.query.orders.findMany()).sort((left, right) => left.id.localeCompare(right.id));
const billingState = async (db: TestDatabase['db']) => (await allOrders(db)).map(({ id, tenantId: tenant, status, billing, invoiceRequested }) => ({
  id, tenant, status, billing, invoiceRequested,
}));
const markerCounts = async (db: TestDatabase['db']) => {
  const counts = new Map<string, number>();
  for (const { orderId } of await db.query.orderChanges.findMany({ columns: { orderId: true } })) counts.set(orderId, (counts.get(orderId) ?? 0) + 1);
  return counts;
};
const ids = (orderIds: string[]) => ({ count: orderIds.length, orderIds });
const noRestoreConflicts = { erasedMember: ids([]), invoicedSinceApply: ids([]), changedSinceApply: ids([]), missing: ids([]) };
const expectNoPersonalData = (output: string) => {
  for (const text of personalText) expect(output).not.toContain(text);
};
const saveTo = (path: string) => (entries: OrderBillingRestoreEntry[]) => writeOrderBillingRestoreFile(path, tenantId, at, entries);
const recordingOption = { recordingBegan };

const changedIds = [
  'address-together', 'bogus-direct', 'bogus-form', 'bogus-simulated', 'form-no-billing', 'link-form-nip', 'nip-unknown',
  'placeholder-fill', 'restore-nip-paid', 'restore-nip-refunded', 'whitespace-nip',
];
const skipped = {
  erasedMember: ids([]),
  unverified: ids(['bogus-unverified', 'failing-flag-set', 'incomplete-body', 'link-no-session', 'tenant-mismatch']),
  invoiced: ids(['bogus-invoiced']),
  directCheckoutAddressOnly: ids(['address-direct']),
  unreadable: ids(['unknown-key']),
  invalidTaxId: ids(['invalid-nip']),
  invalidBilling: ids(['invalid-country']),
};
const expectedPlan = {
  changedOrders: 11,
  taxIdRestored: { count: 3, orders: ['placeholder-fill', 'restore-nip-paid', 'restore-nip-refunded'].map((orderId) => ({ orderId, nip: '*******218' })) },
  bogusBillingCleared: ids(['bogus-direct', 'bogus-form', 'bogus-simulated', 'whitespace-nip']),
  invoiceRequestedYes: ids(['address-together', 'nip-unknown']),
  invoiceRequestedNo: ids(['form-no-billing', 'link-form-nip']),
  skipped,
};
const nothingLeft = {
  changedOrders: 0, taxIdRestored: { count: 0, orders: [] }, bogusBillingCleared: ids([]), invoiceRequestedYes: ids([]), invoiceRequestedNo: ids([]), skipped,
};
const expectedAfterApply = {
  'restore-nip-paid': { status: 'paid', billing: { ...placeholder, nip: providerNip }, invoiceRequested: true },
  'restore-nip-refunded': {
    status: 'partially_refunded', invoiceRequested: true,
    billing: { nip: providerNip, companyName: 'Company Name', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' },
  },
  'placeholder-fill': {
    status: 'paid', invoiceRequested: true,
    billing: { nip: providerNip, companyName: 'Buyer Name', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' },
  },
  'bogus-direct': { status: 'paid', billing: null, invoiceRequested: null },
  'bogus-simulated': { status: 'paid', billing: null, invoiceRequested: null },
  'bogus-form': { status: 'paid', billing: null, invoiceRequested: false },
  'whitespace-nip': { status: 'paid', billing: null, invoiceRequested: null },
  'nip-unknown': { status: 'paid', billing: { ...address, nip: storedNip }, invoiceRequested: true },
  'address-together': { status: 'paid', billing: address, invoiceRequested: true },
  'form-no-billing': { status: 'refunded', billing: null, invoiceRequested: false },
  'link-form-nip': { status: 'paid', billing: null, invoiceRequested: false },
};

it('previews every operation with masked tax ids and changes nothing', async () => {
  const { database } = await createWorkspace();
  await insertMainOrders(database.db);
  const before = await allOrders(database.db);
  const provider = fakeProvider();
  const report = await previewOrderBillingRepair(database.db, tenantId, provider.reader, recordingOption);
  expect(report).toEqual(expectedPlan);
  expectNoPersonalData(JSON.stringify(report));
  expect([...provider.requests].sort()).toEqual([
    'cs_address', 'cs_bogus', 'cs_direct_none', 'cs_failing', 'cs_failing_flag', 'cs_incomplete', 'cs_link_form',
    'cs_nip_country', 'cs_nip_fill', 'cs_nip_none', 'cs_nip_paid', 'cs_tenant_mismatch',
  ]);
  expect(await allOrders(database.db)).toEqual(before);
}, 60000);

it('refuses to apply above --expect-max or onto an existing restore file without writing', async () => {
  const { database, directory } = await createWorkspace();
  await insertMainOrders(database.db);
  const before = await allOrders(database.db);
  const refused = join(directory, 'refused.json');
  await expect(applyOrderBillingRepair(database.db, tenantId, fakeProvider().reader, { ...recordingOption, saveRestorePoint: saveTo(refused), expectMax: 10 }))
    .rejects.toMatchObject({ name: 'ExpectMaxExceeded', message: 'Refusing to apply: 11 orders would change, more than --expect-max 10' });
  await expect(stat(refused)).rejects.toMatchObject({ code: 'ENOENT' });
  const existing = join(directory, 'existing.json');
  await writeFile(existing, 'kept\n');
  await expect(applyOrderBillingRepair(database.db, tenantId, fakeProvider().reader, { ...recordingOption, saveRestorePoint: saveTo(existing) }))
    .rejects.toMatchObject({ code: 'EEXIST' });
  expect(await readFile(existing, 'utf8')).toBe('kept\n');
  expect(await allOrders(database.db)).toEqual(before);
}, 60000);

it('applies the repair, keeps other tenants, records before and after images and replays as a no-op', async () => {
  const { database, directory } = await createWorkspace();
  await insertMainOrders(database.db);
  const before = await allOrders(database.db);
  const restoreFile = join(directory, 'first.json');
  const result = await applyOrderBillingRepair(database.db, tenantId, fakeProvider().reader, { ...recordingOption, saveRestorePoint: saveTo(restoreFile), expectMax: 11 });
  expect(result).toEqual({ applied: expectedPlan });
  expectNoPersonalData(JSON.stringify(result));

  const after = new Map((await allOrders(database.db)).map((row) => [row.id, row]));
  for (const [id, expected] of Object.entries(expectedAfterApply)) expect(after.get(id)).toMatchObject(expected);
  for (const row of before.filter((order) => !changedIds.includes(order.id) || order.tenantId !== tenantId)) expect(after.get(row.id)).toEqual(row);

  expect((await stat(restoreFile)).mode & 0o777).toBe(0o600);
  const saved = z.object({
    version: z.number(), tenantId: z.string(),
    orders: z.array(z.object({ id: z.string(), before: z.unknown(), after: z.unknown() })),
  }).parse(JSON.parse(await readFile(restoreFile, 'utf8')));
  expect(saved).toMatchObject({ version: 2, tenantId });
  expect(saved.orders.map((entry) => entry.id)).toEqual(changedIds);
  expect(saved.orders.find((entry) => entry.id === 'restore-nip-paid')).toEqual({
    id: 'restore-nip-paid', before: { billing: placeholder, invoiceRequested: true }, after: { billing: { ...placeholder, nip: providerNip }, invoiceRequested: true },
  });
  expect(saved.orders.find((entry) => entry.id === 'bogus-direct')).toEqual({
    id: 'bogus-direct', before: { billing: placeholder, invoiceRequested: null }, after: { billing: null, invoiceRequested: null },
  });

  const replay = await applyOrderBillingRepair(database.db, tenantId, fakeProvider().reader, { ...recordingOption, saveRestorePoint: saveTo(join(directory, 'second.json')), expectMax: 0 });
  expect(replay).toEqual({ applied: nothingLeft });
  expect(await allOrders(database.db)).toEqual([...after.values()]);
}, 60000);

it('restores its own apply in one pass and replays the restore as a no-op', async () => {
  const { database, directory } = await createWorkspace();
  await insertMainOrders(database.db);
  const before = await billingState(database.db);
  const restoreFile = join(directory, 'apply.json');
  await applyOrderBillingRepair(database.db, tenantId, fakeProvider().reader, { ...recordingOption, saveRestorePoint: saveTo(restoreFile) });

  const restored = await restoreOrderBillingRepair(database.db, tenantId, await readOrderBillingRestoreFile(restoreFile, tenantId));
  expect(restored).toEqual({ restored: ids(changedIds), unchanged: ids([]), ...noRestoreConflicts });
  expectNoPersonalData(JSON.stringify(restored));
  expect(await billingState(database.db)).toEqual(before);
  expect(await previewOrderBillingRepair(database.db, tenantId, fakeProvider().reader, recordingOption)).toEqual(expectedPlan);

  const again = await restoreOrderBillingRepair(database.db, tenantId, await readOrderBillingRestoreFile(restoreFile, tenantId));
  expect(again).toEqual({ restored: ids([]), unchanged: ids(changedIds), ...noRestoreConflicts });
  await expect(readOrderBillingRestoreFile(restoreFile, anotherTenant)).rejects.toMatchObject({ name: 'RestoreFileTenantMismatch' });
}, 60000);

it('adds two change markers for a paid billing change and one for a flag-only change, on apply and on restore', async () => {
  const { database, directory } = await createWorkspace();
  await database.db.insert(orders).values([
    { ...purchase, id: 'paid-placeholder', billing: placeholder },
    { ...purchase, id: 'flag-only', billing: { ...address, nip: storedNip } },
  ]);
  const initial = await markerCounts(database.db);
  const restoreFile = join(directory, 'markers.json');
  await applyOrderBillingRepair(database.db, tenantId, fakeProvider().reader, { saveRestorePoint: saveTo(restoreFile) });
  const applied = await markerCounts(database.db);
  await restoreOrderBillingRepair(database.db, tenantId, await readOrderBillingRestoreFile(restoreFile, tenantId));
  const restored = await markerCounts(database.db);
  const added = (later: Map<string, number>, earlier: Map<string, number>, id: string) => (later.get(id) ?? 0) - (earlier.get(id) ?? 0);
  expect({ paid: added(applied, initial, 'paid-placeholder'), flag: added(applied, initial, 'flag-only') }).toEqual({ paid: 2, flag: 1 });
  expect({ paid: added(restored, applied, 'paid-placeholder'), flag: added(restored, applied, 'flag-only') }).toEqual({ paid: 2, flag: 1 });
}, 60000);

it('rolls a failed apply back without leaving any order pending', async () => {
  const { database, directory } = await createWorkspace();
  await insertMainOrders(database.db);
  const before = await allOrders(database.db);
  await database.db.execute(`alter table orders add constraint reject_restored_tax_id check (billing->>'nip' is distinct from '${providerNip}') not valid`);
  const restoreFile = join(directory, 'rolled-back.json');
  await expect(applyOrderBillingRepair(database.db, tenantId, fakeProvider().reader, { ...recordingOption, saveRestorePoint: saveTo(restoreFile) }))
    .rejects.toMatchObject({ cause: { code: '23514' } });
  expect(await allOrders(database.db)).toEqual(before);
  expect((await readOrderBillingRestoreFile(restoreFile, tenantId)).map((entry) => entry.id)).toEqual(changedIds);
}, 60000);

it('restores what is still as applied and reports orders changed, invoiced or removed since', async () => {
  const { database, directory } = await createWorkspace();
  await database.db.insert(orders).values([
    { ...purchase, id: 'paid-then-refunded', billing: placeholder },
    { ...purchase, id: 'invoiced-after', billing: placeholder },
    { ...purchase, id: 'flag-invoiced-after', billing: { ...address, nip: storedNip } },
    { ...purchase, id: 'changed-after', billing: { ...address, nip: storedNip } },
  ]);
  const restoreFile = join(directory, 'conflicts.json');
  await applyOrderBillingRepair(database.db, tenantId, fakeProvider().reader, { saveRestorePoint: saveTo(restoreFile) });
  await database.db.execute(`update orders set status = 'refunded' where id = 'paid-then-refunded'`);
  await database.db.execute(`update orders set invoice_requested = false where id = 'changed-after'`);
  await database.db.insert(invoices).values([
    { id: 'invoice-one', tenantId, orderId: 'invoiced-after', status: 'issued', provider: 'ifirma', createdAt: at },
    { id: 'invoice-two', tenantId, orderId: 'flag-invoiced-after', status: 'issued', provider: 'ifirma', createdAt: at },
  ]);
  const entries = await readOrderBillingRestoreFile(restoreFile, tenantId);
  const missing = { id: 'missing-order', before: { billing: null, invoiceRequested: null }, after: { billing: null, invoiceRequested: true } };

  const result = await restoreOrderBillingRepair(database.db, tenantId, [...entries, missing]);
  expect(result).toEqual({
    restored: ids(['flag-invoiced-after', 'paid-then-refunded']),
    unchanged: ids([]),
    erasedMember: ids([]),
    invoicedSinceApply: ids(['invoiced-after']),
    changedSinceApply: ids(['changed-after']),
    missing: ids(['missing-order']),
  });
  const rows = new Map((await allOrders(database.db)).map((row) => [row.id, row]));
  expect(rows.get('paid-then-refunded')).toMatchObject({ status: 'refunded', billing: placeholder, invoiceRequested: null });
  expect(rows.get('flag-invoiced-after')).toMatchObject({ status: 'paid', invoiceRequested: null });
  expect(rows.get('invoiced-after')).toMatchObject({ status: 'paid', billing: null, invoiceRequested: null });
  expect(rows.get('changed-after')).toMatchObject({ invoiceRequested: false });
}, 60000);

it('treats an order whose checkout session or mode changed during the provider read as unverified', async () => {
  const { database } = await createWorkspace();
  await database.db.insert(orders).values([
    { ...purchase, ...linked('session-swap', 'cs_nip_paid'), billing: placeholder },
    { ...purchase, ...linked('mode-swap', 'cs_nip_fill'), billing: placeholder },
  ]);
  const swaps: Record<string, string> = {
    cs_nip_paid: `update orders set provider_object_ids = '{"checkoutSession": "cs_swapped"}'::jsonb where id = 'session-swap'`,
    cs_nip_fill: `update orders set mode = 'test' where id = 'mode-swap'`,
  };
  const provider = fakeProvider(async (sessionId) => {
    const swap = swaps[sessionId];
    if (swap !== undefined) await database.db.execute(swap);
  });
  const result = await applyOrderBillingRepair(database.db, tenantId, provider.reader, { saveRestorePoint: async () => {} });
  expect(result.applied).toMatchObject({ changedOrders: 0, skipped: { unverified: ids(['mode-swap', 'session-swap']) } });
  expect((await allOrders(database.db)).map(({ billing }) => billing)).toEqual([placeholder, placeholder]);
}, 60000);

it('writes no only for hosted-form orders created before recording began and never keeps an answer on a cleared stub', async () => {
  const { database, directory } = await createWorkspace();
  await database.db.insert(orders).values([
    { ...purchase, ...form('form-before', 'cs_form_before') },
    { ...purchase, ...form('form-at', 'cs_form_at'), createdAt: recordingBegan },
    { ...purchase, ...form('form-after', 'cs_form_after'), createdAt: afterRecording },
    { ...purchase, ...form('stub-form-after', 'cs_stub_after'), billing: placeholder, createdAt: afterRecording },
    { ...purchase, ...linked('direct-stub-yes', 'cs_bogus'), billing: placeholder, invoiceRequested: true },
    { ...purchase, id: 'tab-nip-stub', billing: { ...placeholder, nip: '\t' }, invoiceRequested: true },
  ]);
  const before = await billingState(database.db);
  const cleared = ids(['direct-stub-yes', 'stub-form-after', 'tab-nip-stub']);

  expect(await previewOrderBillingRepair(database.db, tenantId, fakeProvider().reader))
    .toMatchObject({ changedOrders: 3, bogusBillingCleared: cleared, invoiceRequestedNo: ids([]) });
  const report = await previewOrderBillingRepair(database.db, tenantId, fakeProvider().reader, { recordingBegan: '2026-11-20T01:00:00+01:00' });
  expect(report).toMatchObject({ changedOrders: 4, bogusBillingCleared: cleared, invoiceRequestedNo: ids(['form-before']) });

  const restoreFile = join(directory, 'recording.json');
  await applyOrderBillingRepair(database.db, tenantId, fakeProvider().reader, { ...recordingOption, saveRestorePoint: saveTo(restoreFile) });
  const rows = new Map((await allOrders(database.db)).map((row) => [row.id, row]));
  expect(rows.get('form-before')).toMatchObject({ billing: null, invoiceRequested: false });
  for (const id of ['form-at', 'form-after', 'stub-form-after', 'direct-stub-yes', 'tab-nip-stub']) {
    expect(rows.get(id)).toMatchObject({ status: 'paid', billing: null, invoiceRequested: null });
  }

  const restored = await restoreOrderBillingRepair(database.db, tenantId, await readOrderBillingRestoreFile(restoreFile, tenantId));
  expect(restored.restored).toEqual(ids(['direct-stub-yes', 'form-before', 'stub-form-after', 'tab-nip-stub']));
  expect(await billingState(database.db)).toEqual(before);
  expect(before.find((row) => row.id === 'direct-stub-yes')).toMatchObject({ billing: placeholder, invoiceRequested: true });
}, 60000);

it('leaves orders of erased members untouched on the dry run and on apply and lists them', async () => {
  const { database, directory } = await createWorkspace();
  await database.db.insert(members).values([
    { id: 'erased', tenantId, userId: 'erased-user', email: 'erased@example.test', createdAt: at, deletedAt: at },
    { id: 'recorded-erased', tenantId, userId: 'recorded-user', email: 'recorded@example.test', createdAt: at },
  ]);
  await database.db.insert(erasedMemberImports).values([
    { tenantId, memberId: 'recorded-erased', emailHmac: 'hmac', erasedAt: at },
    { tenantId: anotherTenant, memberId: 'buyer', emailHmac: 'hmac', erasedAt: at },
  ]);
  await database.db.execute(`update members set deleted_at = '${at}' where tenant_id = '${anotherTenant}' and id = 'buyer'`);
  await database.db.insert(orders).values([
    { ...purchase, ...linked('erased-nip', 'cs_nip_paid'), memberId: 'erased', billing: placeholder },
    { ...purchase, id: 'erased-stub', memberId: 'erased', billing: placeholder },
    { ...purchase, ...form('erased-form', 'cs_form_before'), memberId: 'erased' },
    { ...purchase, id: 'recorded-erased-flag', memberId: 'recorded-erased', billing: { ...address, nip: storedNip } },
    { ...purchase, id: 'kept-buyer', billing: { ...address, nip: storedNip } },
  ]);
  const before = await allOrders(database.db);
  const expected = {
    changedOrders: 1, taxIdRestored: { count: 0, orders: [] }, bogusBillingCleared: ids([]), invoiceRequestedYes: ids(['kept-buyer']), invoiceRequestedNo: ids([]),
    skipped: {
      erasedMember: ids(['erased-form', 'erased-nip', 'erased-stub', 'recorded-erased-flag']), unverified: ids([]), invoiced: ids([]),
      directCheckoutAddressOnly: ids([]), unreadable: ids([]), invalidTaxId: ids([]), invalidBilling: ids([]),
    },
  };
  const provider = fakeProvider();
  expect(await previewOrderBillingRepair(database.db, tenantId, provider.reader, recordingOption)).toEqual(expected);
  expect(provider.requests).toEqual([]);
  expect(await allOrders(database.db)).toEqual(before);

  const restoreFile = join(directory, 'erased.json');
  expect(await applyOrderBillingRepair(database.db, tenantId, provider.reader, { ...recordingOption, saveRestorePoint: saveTo(restoreFile) }))
    .toEqual({ applied: expected });
  expect(provider.requests).toEqual([]);
  const after = new Map((await allOrders(database.db)).map((row) => [row.id, row]));
  for (const row of before.filter((order) => order.id !== 'kept-buyer')) expect(after.get(row.id)).toEqual(row);
  expect(after.get('kept-buyer')).toMatchObject({ billing: { ...address, nip: storedNip }, invoiceRequested: true });
  expect((await readOrderBillingRestoreFile(restoreFile, tenantId)).map((entry) => entry.id)).toEqual(['kept-buyer']);
}, 60000);

it('leaves orders of members erased after the apply untouched on restore and lists them', async () => {
  const { database, directory } = await createWorkspace();
  await database.db.insert(members).values([
    { id: 'erased-later', tenantId, userId: 'later-user', email: 'later@example.test', createdAt: at },
    { id: 'recorded-later', tenantId, userId: 'recorded-later-user', email: 'recorded-later@example.test', createdAt: at },
  ]);
  await database.db.insert(orders).values([
    { ...purchase, id: 'stub-erased-later', memberId: 'erased-later', billing: placeholder },
    { ...purchase, id: 'flag-recorded-later', memberId: 'recorded-later', billing: { ...address, nip: storedNip } },
    { ...purchase, id: 'stub-kept', billing: placeholder },
  ]);
  const restoreFile = join(directory, 'erased-later.json');
  await applyOrderBillingRepair(database.db, tenantId, fakeProvider().reader, { saveRestorePoint: saveTo(restoreFile) });
  await database.db.execute(`update members set deleted_at = '${at}' where tenant_id = '${tenantId}' and id = 'erased-later'`);
  await database.db.insert(erasedMemberImports).values([
    { tenantId, memberId: 'recorded-later', emailHmac: 'hmac', erasedAt: at },
    { tenantId: anotherTenant, memberId: 'buyer', emailHmac: 'hmac', erasedAt: at },
  ]);

  const result = await restoreOrderBillingRepair(database.db, tenantId, await readOrderBillingRestoreFile(restoreFile, tenantId));
  expect(result).toEqual({
    ...noRestoreConflicts, restored: ids(['stub-kept']), unchanged: ids([]), erasedMember: ids(['flag-recorded-later', 'stub-erased-later']),
  });
  expectNoPersonalData(JSON.stringify(result));
  const rows = new Map((await allOrders(database.db)).map((row) => [row.id, row]));
  expect(rows.get('stub-erased-later')).toMatchObject({ billing: null, invoiceRequested: null });
  expect(rows.get('flag-recorded-later')).toMatchObject({ billing: { ...address, nip: storedNip }, invoiceRequested: true });
  expect(rows.get('stub-kept')).toMatchObject({ billing: placeholder, invoiceRequested: null });
}, 60000);

it('refuses more entries than one restore file holds and rejects damaged, duplicate or old restore files', async () => {
  const { database, directory } = await createWorkspace();
  const bulk = Array.from({ length: MAX_REPAIR_ENTRIES + 1 }, (_, index) => ({ ...purchase, id: `bulk-${String(index)}`, billing: { ...address, nip: storedNip } }));
  for (let start = 0; start < bulk.length; start += 1000) await database.db.insert(orders).values(bulk.slice(start, start + 1000));
  const tooMany = join(directory, 'too-many.json');
  await expect(applyOrderBillingRepair(database.db, tenantId, fakeProvider().reader, { saveRestorePoint: saveTo(tooMany) }))
    .rejects.toMatchObject({ name: 'EntryLimitExceeded' });
  await expect(stat(tooMany)).rejects.toMatchObject({ code: 'ENOENT' });

  const entry = { id: 'order', before: { billing: null, invoiceRequested: null }, after: { billing: null, invoiceRequested: true } };
  await expect(writeOrderBillingRestoreFile(join(directory, 'duplicate.json'), tenantId, at, [entry, entry])).rejects.toMatchObject({ name: 'ZodError' });
  const fileWith = (fields: Record<string, unknown>) => JSON.stringify({ kind: 'order-billing-repair', version: 2, tenantId, createdAt: at, orders: [], ...fields });
  const cases = [
    { text: fileWith({ orders: [entry, entry] }), name: 'ZodError' },
    { text: fileWith({ orders: Array.from({ length: MAX_REPAIR_ENTRIES + 1 }, (_, index) => ({ ...entry, id: `order-${String(index)}` })) }), name: 'ZodError' },
    { text: fileWith({ version: 1, orders: [{ id: 'order', status: 'paid', billing: null, invoiceRequested: null }] }), name: 'RestoreFileUnsupportedFormat' },
    { text: fileWith({}).slice(0, -5), name: 'RestoreFileNotJson' },
    { text: fileWith({ orders: [{ ...entry, before: { billing: { ...address, nip: storedNip, phone: '+48000000000' }, invoiceRequested: true } }] }), name: 'ZodError' },
    { text: fileWith({ orders: [{ ...entry, after: { billing: { ...address, city: 7 }, invoiceRequested: true } }] }), name: 'ZodError' },
  ];
  for (const [index, { text, name }] of cases.entries()) {
    const path = join(directory, `case-${String(index)}.json`);
    await writeFile(path, text);
    await expect(readOrderBillingRestoreFile(path, tenantId)).rejects.toMatchObject({ name });
  }
}, 120000);

const runScript = (url: string, args: string[], secretsMasterKey = key) => execute(process.execPath, ['--import', 'tsx', 'scripts/repair-order-billing.ts', ...args], {
  env: { ...process.env, DATABASE_URL: url, SECRETS_MASTER_KEY: secretsMasterKey },
});

const failedRun = async (url: string, args: string[], secretsMasterKey = key) => {
  const failure = await runScript(url, args, secretsMasterKey).then(() => null, (error: unknown) => z.object({ code: z.number(), stdout: z.string(), stderr: z.string() }).parse(error));
  if (failure === null) throw new Error('The script was expected to fail');
  expectNoPersonalData(failure.stdout + failure.stderr);
  const lines = failure.stderr.trim().split('\n');
  expect(lines).toHaveLength(1);
  return { code: failure.code, error: z.object({ error: z.record(z.unknown()) }).parse(JSON.parse(lines[0] ?? '')).error };
};

it('prints a tenant-scoped dry run from the command line without personal data or writes', async () => {
  const { database } = await createWorkspace();
  await database.db.insert(orders).values([
    { ...purchase, id: 'other-bogus', tenantId: anotherTenant, billing: placeholder },
    { ...purchase, id: 'other-unknown', tenantId: anotherTenant, billing: { ...address, nip: storedNip } },
    { ...purchase, ...form('other-form', 'cs_other_form'), tenantId: anotherTenant },
    { ...purchase, id: 'own-bogus', billing: placeholder },
  ]);
  const before = await allOrders(database.db);
  const { stdout } = await runScript(database.url, ['--tenant', anotherTenant, '--recording-began', '2026-11-20T01:00:00+01:00']);
  const output = z.object({ tenantId: z.string(), mode: z.string(), recordingBegan: z.string().nullable(), planned: z.object({
    changedOrders: z.number(), bogusBillingCleared: z.unknown(), invoiceRequestedYes: z.unknown(), invoiceRequestedNo: z.unknown(),
  }) }).parse(JSON.parse(stdout));
  expect(output).toEqual({ tenantId: anotherTenant, mode: 'dry-run', recordingBegan, planned: {
    changedOrders: 3, bogusBillingCleared: ids(['other-bogus']), invoiceRequestedYes: ids(['other-unknown']), invoiceRequestedNo: ids(['other-form']),
  } });
  expectNoPersonalData(stdout);
  expect(await allOrders(database.db)).toEqual(before);
}, 60000);

it('refuses an unknown tenant without writing', async () => {
  const { database, directory } = await createWorkspace();
  const result = await failedRun(database.url, ['--tenant', 'unknown-workspace', '--apply', '--restore-file', join(directory, 'unknown.json')]);
  expect(result).toEqual({ code: 1, error: { stage: 'database', name: 'TenantNotFound', step: 'tenant' } });
  await expect(stat(join(directory, 'unknown.json'))).rejects.toMatchObject({ code: 'ENOENT' });
}, 60000);

it('reports a failed write as one line without personal data', async () => {
  const { database, directory } = await createWorkspace();
  await database.db.insert(orders).values({ ...purchase, id: 'cli-target' });
  const restoreFile = join(directory, 'cli.json');
  await writeOrderBillingRestoreFile(restoreFile, tenantId, at, [{
    id: 'cli-target', before: { billing: { ...address, nip: storedNip }, invoiceRequested: true }, after: { billing: null, invoiceRequested: null },
  }]);
  await database.db.execute(`alter table orders add constraint reject_restore check (billing is null) not valid`);
  const before = await allOrders(database.db);
  const result = await failedRun(database.url, ['--tenant', tenantId, '--restore', restoreFile]);
  expect(result).toEqual({ code: 1, error: { stage: 'database', name: 'Error', code: '23514', step: 'restore' } });
  expect(await allOrders(database.db)).toEqual(before);
}, 60000);

it('reports a malformed secrets master key at the environment stage', async () => {
  const { database } = await createWorkspace();
  const result = await failedRun(database.url, ['--tenant', tenantId], Buffer.alloc(8, 7).toString('base64'));
  expect(result).toEqual({ code: 1, error: { stage: 'environment', name: 'Error', step: 'secrets-master-key' } });
}, 60000);

it('reports a damaged restore file as one line without personal data', async () => {
  const { database, directory } = await createWorkspace();
  const restoreFile = join(directory, 'damaged.json');
  const entry = { id: 'order', before: { billing: { ...address, nip: storedNip }, invoiceRequested: true }, after: { billing: null, invoiceRequested: null } };
  await writeFile(restoreFile, JSON.stringify({ kind: 'order-billing-repair', version: 2, tenantId, createdAt: at, orders: [entry] }).slice(0, -20));
  const result = await failedRun(database.url, ['--tenant', tenantId, '--restore', restoreFile]);
  expect(result).toEqual({ code: 1, error: { stage: 'restore-file', name: 'RestoreFileNotJson', step: 'read' } });
}, 60000);

it.each([
  { args: [], field: 'tenant' },
  { args: ['--tenant', tenantId, '--apply'], field: 'restore-file' },
  { args: ['--tenant', tenantId, '--apply', '--restore-file', 'unused.json', '--expect-max=-1'], field: 'expect-max' },
  { args: ['--tenant', tenantId, '--expect-max', '3'], field: 'apply' },
  { args: ['--tenant', tenantId, '--restore', 'unused.json', '--apply', '--restore-file', 'unused.json'], field: 'restore' },
  { args: ['--tenant', tenantId, '--restore', 'unused.json', '--recording-began', recordingBegan], field: 'restore' },
  { args: ['--tenant', tenantId, '--recording-began', '2026-11-20T00:00:00'], field: 'recording-began' },
  { args: ['--tenant', tenantId, '--recording-began', '2026-11-20'], field: 'recording-began' },
])('refuses invalid arguments $args before touching the database', async ({ args, field }) => {
  const { database } = await createWorkspace();
  const result = await failedRun(database.url, args);
  expect(result).toMatchObject({ code: 1, error: { stage: 'arguments', name: 'ZodError', step: 'parse' } });
  expect(result.error['issues']).toEqual(expect.arrayContaining([expect.objectContaining({ path: [field] })]));
}, 60000);
