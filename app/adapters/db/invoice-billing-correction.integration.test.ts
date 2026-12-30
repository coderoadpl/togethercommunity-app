import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CROSS_BORDER_VAT_DISABLED, ok, orderSchema, type Identity } from '#core/domain/index.js';
import { correctInvoiceBilling, decideStoredOrderVat, requestInvoice, type InvoiceDeps } from '#core/server/index.js';
import { workspaceInvoicingConfigReader } from '#core/server/testing/payment-source-fake.js';

import { createFakeInvoicing } from '../invoicing/fake.js';

import { createInvoiceRepository } from './invoice-repositories.js';
import { createOrderVatDecisionRepository } from './order-vat-decisions.js';
import { createLockWaitWatch, SESSION_DEFAULTS } from './lock-wait-test-helpers.js';
import { createOrderRepository, createTenantRepository, createTenantSecretRepository } from './repositories.js';
import { invoiceEvents, invoices, members, orders, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const now = '2026-12-01T10:00:00.000Z';
const original = { nip: '5555555555', companyName: 'Example Company', address: '', postalCode: '', city: '', country: 'PL' };
const correction = { ...original, address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw' };
const identity: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null,
  tenantAccess: 'staff', tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner',
  memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
};
let database: Awaited<ReturnType<typeof createTestDatabase>>;
const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);

beforeAll(async () => {
  const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
  database = await createTestDatabase('together_invoice_billing_correction', baseUrl);
  await database.db.insert(tenants).values(['workspace', 'other'].map((id) => ({ id, slug: id, name: id, invoicingProvider: 'ifirma' as const, invoiceVatRatePercent: 23, createdAt: now })));
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.test', name: 'Buyer' });
  await database.db.insert(members).values({ id: 'buyer', tenantId: 'workspace', userId: 'buyer', email: 'buyer@example.test', createdAt: now });
  await database.db.insert(products).values({ id: 'product', tenantId: 'workspace', slug: 'download', type: 'digital_download', title: 'Download', description: '', priceCents: 100, currency: 'PLN', published: true, createdAt: now });
  const repo = createOrderRepository(database.db);
  for (const id of ['stored', 'rollback', 'correction-first', 'issue-first', 'reservation-corrected', 'reservation-pending', 'reservation-domestic-reroute', ...SESSION_DEFAULTS]) {
    await repo.create('workspace', orderSchema.parse({
      id, tenantId: 'workspace', memberId: 'buyer', productId: 'product', priceId: null, kind: 'one_time', status: 'paid',
      amountCents: 100, currency: 'PLN', provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0,
      billing: id === 'issue-first' ? correction : { ...original, country: id === 'reservation-domestic-reroute' ? 'DE' : 'PL' }, createdAt: now,
      ...(id.startsWith('reservation-') ? { paidAt: now, providerObjectIds: { paymentIntent: 'pi_reservation' } } : {}),
    }));
  }
});

afterAll(async () => { await database?.close(); });

const crossBorderDeps = (cardCountry: () => Promise<string | null>): NonNullable<InvoiceDeps['crossBorder']> => ({
  settings: createTenantRepository(database.db),
  decisions: createOrderVatDecisionRepository(database.db),
  exchangeRates: { midRateBefore: async () => { throw new Error('No exchange rate needed'); } },
  vies: { checkVatNumber: async () => { throw new Error('No VIES consultation needed'); } },
  paymentCountry: { cardCountry },
});

const deps = (auditId: string) => ({
  invoices: createInvoiceRepository(database.db),
  ids: { nextId: () => auditId },
  clock: { nowIso: () => now },
  crossBorder: null,
});

describe('invoice billing correction persistence', () => {
  it('updates only the correction and commits an audit event without creating an invoice', async () => {
    const ctx = { identity };
    await expect(correctInvoiceBilling({ identity: { ...identity, tenantId: 'other' } }, 'stored', correction, deps('denied')))
      .resolves.toMatchObject({ ok: false, error: { code: 'not_found' } });
    await expect(correctInvoiceBilling(ctx, 'stored', correction, deps('saved'))).resolves.toEqual({ ok: true, value: null });
    const [order] = await database.db.select().from(orders).where(eq(orders.id, 'stored'));
    expect(order).toMatchObject({ billing: original, billingCorrection: correction });
    await expect(database.db.select().from(invoices).where(eq(invoices.orderId, 'stored'))).resolves.toEqual([]);
    expect(await database.db.select().from(invoiceEvents).where(eq(invoiceEvents.orderId, 'stored'))).toEqual([
      expect.objectContaining({ id: 'saved', tenantId: 'workspace', orderId: 'stored', type: 'billing_corrected', occurredAt: now, meta: {
        actorId: identity.userId, changedFields: ['address', 'postalCode', 'city'],
        before: { source: 'checkout', populatedFields: ['companyName', 'country'] },
        after: { source: 'staff', populatedFields: ['companyName', 'address', 'postalCode', 'city', 'country'] },
      } }),
    ]);
    const repo = createOrderRepository(database.db);
    await expect(repo.findById('workspace', 'stored')).resolves.toMatchObject({ billing: original, billingCorrection: correction });
    const list = await repo.list('workspace', { page: 1, pageSize: 10 });
    expect(list.orders.find((row) => row.id === 'stored')).toMatchObject({ billing: original, billingCorrection: correction });
    const purchases = await repo.listForMember('workspace', 'buyer');
    const purchase = purchases.find((row) => row.id === 'stored');
    expect(purchase).toMatchObject({ billing: original, billingCorrection: correction });
    expect(purchase).not.toHaveProperty('hasMultipleInvoices');
    const history = await repo.listBillingForMember?.('workspace', 'buyer', 1, 10);
    expect(history?.orders.find((row) => row.id === 'stored')).toEqual({ id: 'stored', createdAt: now, billing: correction, invoice: null });
  });

  it('rolls back the replacement when its audit event cannot be appended', async () => {
    const ctx = { identity };
    const first = deps('duplicate-id');
    await expect(correctInvoiceBilling(ctx, 'rollback', correction, first)).resolves.toEqual({ ok: true, value: null });
    await expect(correctInvoiceBilling(ctx, 'rollback', { ...correction, address: 'Different Street 2' }, first)).rejects.toThrow();
    const [order] = await database.db.select().from(orders).where(eq(orders.id, 'rollback'));
    expect(order).toMatchObject({ billing: original, billingCorrection: correction });
    expect(await database.db.select().from(invoiceEvents).where(eq(invoiceEvents.orderId, 'rollback'))).toHaveLength(1);
  });
});

it.each(SESSION_DEFAULTS)('sees an invoice recorded while the order lock was awaited, with %s as the session default', async (sessionDefault) => {
  const records = await takeAfterHolderCommits({
    databaseUrl: database.url,
    sessionDefault,
    hold: async (tx) => {
      await tx.select({ id: orders.id }).from(orders).where(eq(orders.id, sessionDefault)).for('update');
      await tx.insert(invoices).values({ id: sessionDefault, tenantId: 'workspace', orderId: sessionDefault, status: 'requested', provider: 'ifirma', createdAt: now });
    },
    take: async (db) => createInvoiceRepository(db).withInvoiceOrderLock?.('workspace', sessionDefault, async (locked) =>
      ok((await locked.listInvoiceRecords('workspace')).map(({ id }) => id))),
  });
  expect(records).toEqual(ok([sessionDefault]));
});

const withTransactionGate = (onEnter: () => void | Promise<void>): InvoiceDeps['invoices'] => {
  const repository = createInvoiceRepository(database.db);
  const lock = repository.withInvoiceOrderLock;
  if (lock === undefined) throw new Error('Expected invoice order locking');
  return {
    ...repository,
    withInvoiceOrderLock: (tenantId, orderId, work) => lock(tenantId, orderId, async (locked) => {
      await onEnter();
      return work(locked);
    }),
  };
};

const waitForLockOrEntry = async (secondEntered: () => boolean): Promise<boolean> => {
  let stopped = false;
  const probe = async (): Promise<boolean> => {
    while (!stopped && !secondEntered()) {
      const lockWaits = await database.db.select({ marker: sql`1` }).from(sql`pg_stat_activity`).where(sql`
        datname = current_database() and wait_event_type = 'Lock'
          and cardinality(pg_blocking_pids(pid)) > 0
      `).limit(1);
      if (lockWaits.length > 0) return !secondEntered();
    }
    return false;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Second invoice operation neither entered nor showed a PostgreSQL lock wait within 30 seconds'));
    }, 30_000);
  });
  try {
    return await Promise.race([probe(), deadline]);
  } finally {
    stopped = true;
    clearTimeout(timer);
  }
};

type InvoiceOrderOperation<T> = (repository: InvoiceDeps['invoices']) => Promise<T>;

const transactionSignal = () => {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
};

const overlapInvoiceOperations = async <A, B>(first: InvoiceOrderOperation<A>, second: InvoiceOrderOperation<B>) => {
  const firstEntered = transactionSignal();
  const release = transactionSignal();
  let secondEntered = false;
  const firstRun = first(withTransactionGate(() => {
    firstEntered.resolve();
    return release.promise;
  }));
  let secondRun: Promise<B> | undefined;
  try {
    await Promise.race([firstEntered.promise, firstRun.then(() => { throw new Error('First operation did not enter the lock'); })]);
    secondRun = second(withTransactionGate(() => { secondEntered = true; })).finally(() => { secondEntered = true; });
    void secondRun.catch(() => undefined);
    expect(await waitForLockOrEntry(() => secondEntered)).toBe(true);
    release.resolve();
    return await Promise.all([firstRun, secondRun]);
  } finally {
    release.resolve();
    await Promise.allSettled([firstRun, secondRun]);
  }
};

const issueDeps = () => {
  const invoicing = createFakeInvoicing();
  const issueInvoice = vi.fn(invoicing.issueInvoice);
  const tenants = createTenantRepository(database.db);
  const tenantSecrets = {
    ...createTenantSecretRepository(database.db),
    findByKey: async (tenantId: string, key: Parameters<InvoiceDeps['tenantSecrets']['findByKey']>[1]) => ({
      id: key, tenantId, key, ciphertext: 'test-credential', iv: 'test-iv', authTag: 'test-tag',
      maskedPreview: '', updatedAt: now,
    }),
  };
  return {
    issueInvoice,
    deps: {
      invoicing: { ...invoicing, issueInvoice },
      orderDetails: createOrderRepository(database.db),
      tenants,
      tenantSecrets,
      secretCrypto: {
        encrypt: (ciphertext) => ({ ciphertext, iv: 'test-iv', authTag: 'test-tag' }),
        decrypt: ({ ciphertext }) => ok(ciphertext),
      },
      configSources: workspaceInvoicingConfigReader({ tenants, tenantSecrets }),
      ids: { nextId: () => crypto.randomUUID() },
      clock: { nowIso: () => now },
      crossBorder: null,
    } satisfies Omit<InvoiceDeps, 'invoices'>,
  };
};

describe('invoice claim and billing correction serialization', () => {
  it('audits a correction during an unfinished reservation and refuses completion using the old billing', async () => {
    const orderId = 'reservation-corrected';
    const repository = createOrderRepository(database.db);
    const sold = await repository.findById('workspace', orderId);
    if (sold === null) throw new Error('Missing order');
    const entered = transactionSignal();
    const release = transactionSignal();
    const crossBorder = crossBorderDeps(async () => { entered.resolve(); await release.promise; return 'PL'; });
    const decisions = crossBorder.decisions;
    const input = { tenantId: 'workspace', order: sold, settings: { ...CROSS_BORDER_VAT_DISABLED, enabled: true }, workspaceVat: { kind: 'rate' as const, percent: 23 as const }, sellerVatExempt: false, requesterNip: null };
    const pending = decideStoredOrderVat(input, { ...crossBorder, clock: { nowIso: () => now } });
    try {
      await entered.promise;
      expect(await decisions.findByOrder('workspace', orderId)).toMatchObject({ status: 'pending', pendingReason: null, thresholdNetPlnCents: 0 });
      expect(await correctInvoiceBilling({ identity }, orderId, correction, { ...deps('reservation-audit'), crossBorder })).toEqual(ok(null));
    } finally { release.resolve(); }
    expect(await pending).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'order_changed' } } });
    expect(await database.db.select().from(invoiceEvents).where(eq(invoiceEvents.orderId, orderId))).toMatchObject([{ type: 'billing_corrected', meta: { actorId: 'owner' } }]);
    const corrected = await repository.findById('workspace', orderId);
    if (corrected === null) throw new Error('Missing corrected order');
    expect(await decideStoredOrderVat({ ...input, order: corrected }, { ...crossBorder, clock: { nowIso: () => now } })).toMatchObject({ ok: true, value: { status: 'decided' } });
    expect(await correctInvoiceBilling({ identity }, orderId, { ...correction, address: 'Second Street 2' }, { ...deps('refused-audit'), crossBorder })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('finishes an interrupted PLN reservation after a correction makes the order domestic', async () => {
    const orderId = 'reservation-domestic-reroute';
    const crossBorder = crossBorderDeps(async () => { throw new Error('Lookup process stopped'); });
    const sold = await createOrderRepository(database.db).findById('workspace', orderId);
    if (sold === null) throw new Error('Missing order');
    await expect(decideStoredOrderVat({ tenantId: 'workspace', order: sold, settings: { ...CROSS_BORDER_VAT_DISABLED, enabled: true }, workspaceVat: { kind: 'rate', percent: 23 }, sellerVatExempt: false, requesterNip: null }, { ...crossBorder, clock: { nowIso: () => now } })).rejects.toThrow('Lookup process stopped');
    expect(await crossBorder.decisions.findByOrder('workspace', orderId)).toMatchObject({ status: 'pending', pendingReason: null });
    expect(await correctInvoiceBilling({ identity }, orderId, correction, { ...deps('domestic-reroute-audit'), crossBorder })).toEqual(ok(null));
    crossBorder.paymentCountry = { cardCountry: async () => 'PL' };
    const { deps: issuance } = issueDeps();
    expect(await requestInvoice({ identity }, orderId, { ...issuance, invoices: createInvoiceRepository(database.db), crossBorder })).toMatchObject({ ok: true, value: { status: 'issued' } });
    expect(await crossBorder.decisions.findByOrder('workspace', orderId)).toMatchObject({ status: 'decided', pendingReason: null, lines: [{ row: 'D1' }] });
  });

  it('still refuses a correction for a pending outcome with a known cause', async () => {
    const orderId = 'reservation-pending';
    const crossBorder = crossBorderDeps(async () => { throw new Error('Interrupted lookup'); });
    const decisions = crossBorder.decisions;
    const sold = await createOrderRepository(database.db).findById('workspace', orderId);
    if (sold === null) throw new Error('Missing order');
    await expect(decideStoredOrderVat({ tenantId: 'workspace', order: sold, settings: { ...CROSS_BORDER_VAT_DISABLED, enabled: true }, workspaceVat: { kind: 'rate', percent: 23 }, sellerVatExempt: false, requesterNip: null }, { ...crossBorder, clock: { nowIso: () => now } })).rejects.toThrow('Interrupted lookup');
    const source = await decisions.findByOrder('workspace', orderId);
    if (source === null) throw new Error('Missing interrupted reservation');
    await decisions.decide('workspace', { orderId, mode: 'live', taxYear: source.taxYear, taxPointDate: source.taxPointDate }, () => ok({ ...source, status: 'pending', pendingReason: 'exchange_rate_unavailable', thresholdNetPlnCents: null }));
    expect(await correctInvoiceBilling({ identity }, orderId, correction, { ...deps('pending-refused'), crossBorder })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
  it('uses the correction committed by the transaction the issue waited for', async () => {
    const orderId = 'correction-first';
    const { deps, issueInvoice } = issueDeps();
    const [saved, issued] = await overlapInvoiceOperations(
      (invoices) => correctInvoiceBilling({ identity }, orderId, correction, { ...deps, invoices }),
      (invoices) => requestInvoice({ identity }, orderId, { ...deps, invoices }),
    );
    expect(saved).toEqual(ok(null));
    expect(issued).toMatchObject({ ok: true, value: { status: 'issued' } });
    expect(issueInvoice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ billing: correction }));
  });

  it('refuses a correction after the issue transaction it waited for claimed the invoice', async () => {
    const orderId = 'issue-first';
    const replacement = { ...correction, address: 'Different Street 2' };
    const { deps, issueInvoice } = issueDeps();
    const [issued, saved] = await overlapInvoiceOperations(
      (invoices) => requestInvoice({ identity }, orderId, { ...deps, invoices }),
      (invoices) => correctInvoiceBilling({ identity }, orderId, replacement, { ...deps, invoices }),
    );
    expect(issued).toMatchObject({ ok: true, value: { status: 'issued' } });
    expect(saved).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(issueInvoice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ billing: correction }));
    const [order] = await database.db.select().from(orders).where(eq(orders.id, orderId));
    expect(order?.billingCorrection).toBeNull();
    const events = await database.db.select().from(invoiceEvents).where(eq(invoiceEvents.orderId, orderId));
    expect(events.map((event) => event.type)).not.toContain('billing_corrected');
  });
});
