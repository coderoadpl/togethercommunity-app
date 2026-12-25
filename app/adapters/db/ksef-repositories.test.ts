import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { ok, err, integrationUnavailable, validation } from '#core/domain/index.js';
import type { KsefSubmissionJob } from '#core/server/index.js';
import { dispatchKsefJob, type DispatchKsefJobDeps } from '#core/server/usecases/dispatch-ksef-job.js';
import { requestInvoice, sendInvoice, type InvoiceDeps } from '#core/server/usecases/invoices.js';
import { createContentHash } from '../crypto/content-hash.js';
import { createKsefCredentialResolver } from '../crypto/ksef-credential-resolver.js';
import { createTenantSecretResolver } from '../crypto/tenant-secret-resolver.js';
import { createFakeInvoicing } from '../invoicing/fake.js';
import { createInvoiceRepository } from './invoice-repositories.js';
import { createEffectiveTenantConfigReader } from './organizations.js';
import { createOrderRepository, createTenantRepository, createTenantSecretRepository } from './repositories.js';
import { fiscalArtifacts, invoiceEvents, ksefInvoiceSeries, ksefNumberAllocations, ksefNumberSequences } from './schema.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from './client.js';
import * as schema from './schema.js';
import {
  createKsefNumberRepository,
  createFiscalArtifactRepository,
  createKsefSubmissionJobRepository,
} from './ksef-repositories.js';
import {
  invoices,
  ksefSubmissionJobs,
  members,
  orders,
  products,
  tenants,
} from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-07-27T10:00:00.000Z';
let db: Db;
let testDatabaseUrl: string;
let closeTestDatabase: () => Promise<void>;

afterAll(async () => {
  await closeTestDatabase();
});

beforeAll(async () => {
  const testDatabase = await createTestDatabase('together_ksef_test', baseDatabaseUrl);
  db = testDatabase.db;
  testDatabaseUrl = testDatabase.url;
  closeTestDatabase = testDatabase.close;
  await db.insert(tenants).values({
    id: 'tenant-ksef',
    slug: 'ksef',
    name: 'KSeF',
    createdAt: now,
  });
  await db.insert(members).values({
    id: 'member-ksef',
    tenantId: 'tenant-ksef',
    userId: 'user-ksef',
    email: 'buyer@example.com',
    createdAt: now,
  });
  await db.insert(products).values({
    id: 'product-ksef',
    tenantId: 'tenant-ksef',
    type: 'course',
    slug: 'course',
    title: 'Course',
    description: '',
    priceCents: 7900,
    currency: 'PLN',
    createdAt: now,
  });
  await db.insert(orders).values(Array.from({ length: 30 }, (_, index) => ({
    id: `order-${String(index + 1)}`,
    tenantId: 'tenant-ksef',
    memberId: 'member-ksef',
    productId: 'product-ksef',
    kind: 'one_time' as const,
    status: 'paid' as const,
    amountCents: 7900,
    currency: 'PLN',
    provider: 'simulated' as const,
    createdAt: now,
  })));
}, 60_000);

describe('KSeF invoice numbering', () => {
  it('allocates a unique immutable sequence under concurrency', async () => {
    const repository = createKsefNumberRepository(db);
    const settled = await Promise.allSettled(
      Array.from({ length: 20 }, (_, index) =>
        repository.allocate('tenant-ksef', {
          orderId: `order-${String(index + 1)}`,
          invoiceType: 'VAT',
          environment: 'production',
          year: 2026,
          allocatedAt: now,
          source: 'workspace',
        })),
    );

    expect(settled.filter((item) => item.status === 'rejected')).toEqual([]);
    const allocated = settled.flatMap((item) => item.status === 'fulfilled' ? [item.value] : []);
    expect(allocated.every((item) => item.ok)).toBe(true);
    expect(new Set(allocated.map((item) => item.ok ? item.value.p2 : null)).size).toBe(20);
    expect(allocated.map((item) => item.ok ? item.value.sequence : 0).sort((a, b) => a - b))
      .toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(await repository.allocate('tenant-ksef', {
      orderId: 'order-1',
      invoiceType: 'VAT',
      environment: 'production',
      year: 2026,
      allocatedAt: now,
      source: 'workspace',
    })).toEqual(allocated[0]);
  });

  it('starts TEST at one without changing the production sequence', async () => {
    const repository = createKsefNumberRepository(db);
    const liveBefore = await db.select().from(ksefNumberSequences).where(eq(ksefNumberSequences.invoiceType, 'VAT'));
    const input = {
      orderId: 'order-26', invoiceType: 'VAT', environment: 'test', year: 2026, allocatedAt: now, source: 'workspace',
    } as const;
    const results = await Promise.all([
      repository.allocate('tenant-ksef', input),
      repository.allocate('tenant-ksef', input),
    ]);
    expect(results).toEqual([
      ok({ p2: 'FV/2026/000001', sequence: 1 }),
      ok({ p2: 'FV/2026/000001', sequence: 1 }),
    ]);
    expect(await db.select().from(ksefNumberAllocations).where(eq(ksefNumberAllocations.orderId, input.orderId)))
      .toMatchObject([{ invoiceType: 'VAT_TEST', sequence: 1 }]);
    expect(await db.select().from(ksefNumberSequences).where(eq(ksefNumberSequences.invoiceType, 'VAT_TEST')))
      .toMatchObject([{ nextValue: 2 }]);
    expect(await db.select().from(ksefNumberSequences).where(eq(ksefNumberSequences.invoiceType, 'VAT'))).toEqual(liveBefore);
  });

  it('advances only the sequence of the allocating tenant', async () => {
    await db.insert(tenants).values({ id: 'tenant-ksef-other', slug: 'ksef-other', name: 'KSeF other', createdAt: now });
    await db.insert(members).values({
      id: 'member-ksef-other',
      tenantId: 'tenant-ksef-other',
      userId: 'user-ksef-other',
      email: 'other-buyer@example.com',
      createdAt: now,
    });
    await db.insert(products).values({
      id: 'product-ksef-other',
      tenantId: 'tenant-ksef-other',
      type: 'course',
      slug: 'course',
      title: 'Course',
      description: '',
      priceCents: 7900,
      currency: 'PLN',
      createdAt: now,
    });
    const paidOrder = {
      kind: 'one_time' as const,
      status: 'paid' as const,
      amountCents: 7900,
      currency: 'PLN',
      provider: 'simulated' as const,
      createdAt: now,
    };
    await db.insert(orders).values([
      { ...paidOrder, id: 'order-ksef-other', tenantId: 'tenant-ksef-other', memberId: 'member-ksef-other', productId: 'product-ksef-other' },
      { ...paidOrder, id: 'order-ksef-isolation', tenantId: 'tenant-ksef', memberId: 'member-ksef', productId: 'product-ksef' },
    ]);
    const repository = createKsefNumberRepository(db);
    const input = { invoiceType: 'VAT', environment: 'production', year: 2026, allocatedAt: now, source: 'workspace' } as const;
    const vatSequenceOf = async (tenantId: string) => db
      .select()
      .from(ksefNumberSequences)
      .where(and(
        eq(ksefNumberSequences.tenantId, tenantId),
        eq(ksefNumberSequences.invoiceType, 'VAT'),
        eq(ksefNumberSequences.year, 2026),
      ));

    const firstBefore = await vatSequenceOf('tenant-ksef');
    expect(await repository.allocate('tenant-ksef-other', { ...input, orderId: 'order-ksef-other' }))
      .toEqual(ok({ p2: 'FV/2026/000001', sequence: 1 }));
    expect(await vatSequenceOf('tenant-ksef')).toEqual(firstBefore);

    const otherBefore = await vatSequenceOf('tenant-ksef-other');
    expect(otherBefore).toMatchObject([{ nextValue: 2 }]);
    expect(await repository.allocate('tenant-ksef', { ...input, orderId: 'order-ksef-isolation' })).toMatchObject({ ok: true });
    expect(await vatSequenceOf('tenant-ksef-other')).toEqual(otherBefore);
    expect(await vatSequenceOf('tenant-ksef')).toMatchObject([{ nextValue: (firstBefore[0]?.nextValue ?? 1) + 1 }]);
  });

  it('keeps formatting with a reserved series even when the invoicing source is workspace', async () => {
    await db.insert(tenants).values({ id: 'tenant-ksef-series', slug: 'ksef-series', name: 'KSeF series', createdAt: now });
    await db.insert(members).values({
      id: 'member-ksef-series', tenantId: 'tenant-ksef-series', userId: 'user-ksef-series', email: 'series-buyer@example.com', createdAt: now,
    });
    await db.insert(products).values({
      id: 'product-ksef-series', tenantId: 'tenant-ksef-series', type: 'course', slug: 'course', title: 'Course',
      description: '', priceCents: 7900, currency: 'PLN', createdAt: now,
    });
    await db.insert(orders).values({
      id: 'order-ksef-series', tenantId: 'tenant-ksef-series', memberId: 'member-ksef-series', productId: 'product-ksef-series',
      kind: 'one_time', status: 'paid', amountCents: 7900, currency: 'PLN', provider: 'simulated', createdAt: now,
    });
    await db.insert(ksefInvoiceSeries).values({
      series: 'SERIES1', tenantId: 'tenant-ksef-series', reservedAt: now, reservedByUserId: 'owner-ksef',
    });
    const repository = createKsefNumberRepository(db);
    expect(await repository.allocate('tenant-ksef-series', {
      orderId: 'order-ksef-series', invoiceType: 'VAT', environment: 'production', year: 2026, allocatedAt: now, source: 'workspace',
    })).toEqual(ok({ p2: 'FV/SERIES1/2026/000001', sequence: 1 }));
  });
});

describe('KSeF submission jobs', () => {
  it('serializes each tenant under concurrent claims and reclaims an expired lease', async () => {
    await db.insert(invoices).values([1, 2].map((sequence) => ({
      id: `invoice-job-${String(sequence)}`,
      tenantId: 'tenant-ksef',
      orderId: `order-${String(sequence)}`,
      status: 'queued' as const,
      provider: 'ksef',
      createdAt: new Date(Date.parse(now) + sequence).toISOString(),
    })));
    await db.insert(ksefSubmissionJobs).values([1, 2].map((sequence) => ({
      id: `job-${String(sequence)}`,
      tenantId: 'tenant-ksef',
      invoiceId: `invoice-job-${String(sequence)}`,
      status: 'queued' as const,
      nextAttemptAt: now,
      createdAt: new Date(Date.parse(now) + sequence).toISOString(),
    })));
    const repository = createKsefSubmissionJobRepository(db);

    const claimed = await Promise.all([
      repository.claimDue(now),
      repository.claimDue(now),
    ]);

    expect(claimed.filter((job) => job !== null)).toHaveLength(1);
    expect(claimed.filter((job) => job === null)).toHaveLength(1);
    expect(claimed.find((job) => job !== null)).toMatchObject({
      id: 'job-1',
      status: 'running',
      attempts: 1,
    });

    const reclaimed = await repository.claimDue(
      new Date(Date.parse(now) + 16 * 60 * 1000).toISOString(),
    );

    expect(reclaimed).toMatchObject({
      id: 'job-1',
      status: 'running',
      attempts: 2,
    });
  });
});

const ownerContext = {
  identity: {
    userId: 'owner-ksef', email: 'owner@example.com', name: 'Owner', emailVerified: true,
    tenantAccess: 'staff' as const, tenantId: 'tenant-ksef', tenantSlug: 'ksef', tenantName: 'KSeF',
    staffRole: 'owner' as const, memberId: null, image: null, memberDisplayName: null,
    memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  },
};

const unexpectedTransport = async (): Promise<never> => {
  throw new Error('Invoice creation and sending must not call a transport');
};

const invoiceDeps = (database: Db = db): InvoiceDeps => ({
  invoices: createInvoiceRepository(database),
  invoicing: createFakeInvoicing(),
  orderDetails: createOrderRepository(database),
  tenants: createTenantRepository(database),
  tenantSecrets: createTenantSecretRepository(database),
  secretCrypto: {
    encrypt: (plaintext) => ({ ciphertext: plaintext, iv: 'iv', authTag: 'tag' }),
    decrypt: (secret) => ok(secret.ciphertext),
  },
  configSources: createEffectiveTenantConfigReader(database),
  ids: { nextId: () => crypto.randomUUID() },
  clock: { nowIso: () => now },
  crossBorder: null,
  ksef: {
    environment: 'production',
    credentials: { resolve: async (_tenantId, mode = 'live') => ok({ tenantId: 'tenant-ksef', credentialSlot: mode, token: 'synthetic-token', contextNip: '5555555555' }) },
    numbers: createKsefNumberRepository(database),
    artifacts: createFiscalArtifactRepository(database),
    hash: createContentHash(),
    validator: { validate: async () => ok(undefined) },
    client: {
      validateCredentials: unexpectedTransport,
      openSession: unexpectedTransport,
      submitInvoice: unexpectedTransport,
      listSessionInvoices: unexpectedTransport,
      getInvoiceStatus: unexpectedTransport,
      downloadUpo: unexpectedTransport,
      verifyDuplicateOriginal: unexpectedTransport,
      closeSession: unexpectedTransport,
    },
  },
});

describe('controlled KSeF send persistence', () => {
  it('requests and concurrently sends with database-backed credentials on a single-connection pool', async () => {
    const pool = new pg.Pool({ connectionString: testDatabaseUrl, max: 1, connectionTimeoutMillis: 2_000 });
    try {
      const database = drizzle(pool, { schema });
      const deps = invoiceDeps(database);
      if (deps.ksef === undefined) throw new Error('Expected KSeF dependencies');
      deps.ksef.credentials = createKsefCredentialResolver(createTenantSecretResolver(deps.tenantSecrets, deps.secretCrypto));
      for (const [key, value] of [['ksef.token', 'synthetic-token'], ['ksef.contextNip', '5555555555']] as const) {
        await deps.tenantSecrets.upsert('tenant-ksef', {
          id: crypto.randomUUID(), tenantId: 'tenant-ksef', key, ciphertext: value,
          iv: 'iv', authTag: 'tag', maskedPreview: 'masked', updatedAt: now,
        });
      }
      await database.update(tenants).set({ invoicingProvider: 'ksef', ksefSubmissionMode: 'manual',
        invoiceVatRatePercent: 23, invoiceSellerName: 'Sample seller', invoiceSellerAddress: 'Sample Street 1' })
        .where(eq(tenants.id, 'tenant-ksef'));
      expect(await requestInvoice(ownerContext, 'order-24', deps)).toMatchObject({ ok: true, value: { ksef: { state: 'held' } } });
      const results = await Promise.all([
        sendInvoice(ownerContext, 'order-24', deps),
        sendInvoice(ownerContext, 'order-24', deps),
      ]);
      expect(results[0]).toEqual(results[1]);
      expect(results[0]).toMatchObject({ ok: true, value: { ksef: { state: 'queued' } } });
      expect(await database.select().from(ksefNumberAllocations).where(eq(ksefNumberAllocations.orderId, 'order-24'))).toHaveLength(1);
      await database.update(tenants).set({ ksefSubmissionMode: 'automatic' }).where(eq(tenants.id, 'tenant-ksef'));
      expect(await requestInvoice(ownerContext, 'order-25', deps)).toMatchObject({ ok: true, value: { ksef: { state: 'queued' } } });
      await deps.tenantSecrets.delete('tenant-ksef', 'ksef.token');
      expect(await sendInvoice(ownerContext, 'order-24', deps)).toEqual(results[0]);
    } finally {
      await pool.end();
    }
  });

  it('holds without artifacts and freezes one number under concurrent sends', async () => {
    await db.update(tenants).set({ invoicingProvider: 'ksef', ksefSubmissionMode: 'manual',
      invoiceVatRatePercent: 23, invoiceSellerName: 'Sample seller', invoiceSellerAddress: 'Sample Street 1' })
      .where(eq(tenants.id, 'tenant-ksef'));
    const deps = invoiceDeps();
    for (const [key, value] of [
      ['ksef.token', 'live-token'],
      ['ksef.contextNip', '5555555555'],
      ['ksef.test.token', 'test-token'],
      ['ksef.test.contextNip', '5555555555'],
    ] as const) {
      await deps.tenantSecrets.upsert('tenant-ksef', {
        id: crypto.randomUUID(), tenantId: 'tenant-ksef', key, ciphertext: value,
        iv: 'iv', authTag: 'tag', maskedPreview: 'masked', updatedAt: now,
      });
    }
    const held = await requestInvoice(ownerContext, 'order-21', deps);
    expect(held).toMatchObject({ ok: true, value: { status: 'requested', invoiceNumber: null,
      ksef: { state: 'held', p2: null, issueDate: null, xmlArtifactKey: null } } });
    expect(await db.select().from(ksefNumberAllocations).where(eq(ksefNumberAllocations.orderId, 'order-21'))).toEqual([]);
    if (!held.ok) throw new Error('Expected held invoice');
    expect(await db.select().from(fiscalArtifacts).where(eq(fiscalArtifacts.invoiceId, held.value.id))).toEqual([]);
    expect(await db.select().from(ksefSubmissionJobs).where(eq(ksefSubmissionJobs.invoiceId, held.value.id))).toEqual([]);
    await db.update(tenants).set({ ksefSubmissionMode: 'automatic' }).where(eq(tenants.id, 'tenant-ksef'));
    expect(await requestInvoice(ownerContext, 'order-21', deps)).toMatchObject({ ok: true, value: { ksef: { state: 'held' } } });
    deps.clock = { nowIso: () => '2026-07-28T10:00:00.000Z' };
    const results = await Promise.all([sendInvoice(ownerContext, 'order-21', deps), sendInvoice(ownerContext, 'order-21', deps)]);
    expect(results[0]).toEqual(results[1]);
    expect(results[0]).toMatchObject({ ok: true, value: { id: held.value.id, status: 'queued',
      ksef: { issueDate: '2026-07-28', state: 'queued' } } });
    expect(await db.select().from(ksefNumberAllocations).where(eq(ksefNumberAllocations.orderId, 'order-21'))).toHaveLength(1);
    expect(await db.select().from(fiscalArtifacts).where(eq(fiscalArtifacts.invoiceId, held.value.id))).toHaveLength(1);
    expect(await db.select().from(ksefSubmissionJobs).where(eq(ksefSubmissionJobs.invoiceId, held.value.id))).toHaveLength(1);
    const events = await db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, held.value.id));
    expect(events.filter((event) => event.type === 'frozen')).toMatchObject([
      { meta: { actorId: 'owner-ksef' }, occurredAt: '2026-07-28T10:00:00.000Z' },
    ]);
    const listed = await createOrderRepository(db).list('tenant-ksef', { page: 1, pageSize: 100 });
    expect(listed.orders.find((order) => order.id === 'order-21')?.invoice).toMatchObject({ id: held.value.id, ksef: { state: 'queued' } });
  });

  it.each(['live', 'test'] as const)('freezes %s orders with their matching credential slot', async (mode) => {
    await db.update(tenants).set({ ksefSubmissionMode: 'automatic' }).where(eq(tenants.id, 'tenant-ksef'));
    const orderId = mode === 'test' ? 'order-22' : 'order-27';
    await db.update(orders).set({ mode }).where(eq(orders.id, orderId));
    const liveBefore = await db.select().from(ksefNumberSequences).where(eq(ksefNumberSequences.invoiceType, 'VAT'));
    const deps = invoiceDeps();
    const frozen = await requestInvoice(ownerContext, orderId, deps);
    expect(frozen).toMatchObject({ ok: true, value: { ksef: {
      state: 'queued', invoiceType: 'VAT', environment: mode === 'test' ? 'test' : 'production', credentialMode: mode,
    } } });
    expect(await requestInvoice(ownerContext, orderId, deps)).toEqual(frozen);
    expect(await db.select().from(ksefNumberAllocations).where(eq(ksefNumberAllocations.orderId, orderId)))
      .toMatchObject([{ invoiceType: mode === 'test' ? 'VAT_TEST' : 'VAT' }]);
    if (!frozen.ok) throw new Error('Expected frozen invoice');
    const artifacts = await db.select().from(fiscalArtifacts).where(eq(fiscalArtifacts.invoiceId, frozen.value.id));
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.content).toContain('<RodzajFaktury>VAT</RodzajFaktury>');
    expect(artifacts[0]?.content).not.toContain('VAT_TEST');
    if (mode === 'test') {
      expect(await db.select().from(ksefNumberSequences).where(eq(ksefNumberSequences.invoiceType, 'VAT'))).toEqual(liveBefore);
    }
  });

  it('shares TEST numbering across concurrent live and test orders with the same seller NIP', async () => {
    const deps = invoiceDeps();
    if (deps.ksef === undefined) throw new Error('Expected KSeF dependencies');
    deps.ksef.environment = 'test';
    await db.update(orders).set({ mode: 'test' }).where(eq(orders.id, 'order-30'));
    const productionBefore = await db.select().from(ksefNumberSequences).where(eq(ksefNumberSequences.invoiceType, 'VAT'));
    const testBefore = await db.select().from(ksefNumberSequences).where(eq(ksefNumberSequences.invoiceType, 'VAT_TEST'));
    const nextValue = testBefore[0]?.nextValue;
    if (nextValue === undefined) throw new Error('Expected TEST sequence');
    const results = await Promise.all([
      requestInvoice(ownerContext, 'order-28', deps),
      requestInvoice(ownerContext, 'order-30', deps),
    ]);
    expect(results).toMatchObject([
      { ok: true, value: { ksef: { state: 'queued', environment: 'test', credentialMode: 'live', contextNip: '5555555555' } } },
      { ok: true, value: { ksef: { state: 'queued', environment: 'test', credentialMode: 'test', contextNip: '5555555555' } } },
    ]);
    expect(new Set(results.map((result) => result.ok ? result.value.ksef?.p2 : null)).size).toBe(2);
    const allocations = await Promise.all(['order-28', 'order-30'].map((orderId) =>
      db.select().from(ksefNumberAllocations).where(eq(ksefNumberAllocations.orderId, orderId))));
    expect(allocations.flat().map((allocation) => allocation.sequence).sort((a, b) => a - b))
      .toEqual([nextValue, nextValue + 1]);
    expect(allocations.flat().map((allocation) => allocation.invoiceType)).toEqual(['VAT_TEST', 'VAT_TEST']);
    expect(await db.select().from(ksefNumberSequences).where(eq(ksefNumberSequences.invoiceType, 'VAT'))).toEqual(productionBefore);
    expect(await requestInvoice(ownerContext, 'order-28', deps)).toEqual(results[0]);
  });

  it.each(['live', 'test'] as const)('rolls back %s numbering and invoice writes when XML validation fails', async (mode) => {
    const orderId = mode === 'test' ? 'order-29' : 'order-23';
    await db.update(orders).set({ mode }).where(eq(orders.id, orderId));
    await db.update(tenants).set({ ksefSubmissionMode: 'automatic' }).where(eq(tenants.id, 'tenant-ksef'));
    const before = await db.select().from(ksefNumberSequences).orderBy(ksefNumberSequences.id);
    const deps = invoiceDeps();
    if (deps.ksef === undefined) throw new Error('Expected KSeF dependencies');
    deps.ksef.validator = { validate: async () => err(validation('Synthetic invalid XML')) };
    expect(await requestInvoice(ownerContext, orderId, deps)).toMatchObject({ ok: false });
    expect(await db.select().from(ksefNumberSequences).orderBy(ksefNumberSequences.id)).toEqual(before);
    expect(await db.select().from(ksefNumberAllocations).where(eq(ksefNumberAllocations.orderId, orderId))).toEqual([]);
    expect(await deps.invoices.findCurrentByOrder('tenant-ksef', orderId)).toBeNull();
    await db.update(tenants).set({ ksefSubmissionMode: 'manual' }).where(eq(tenants.id, 'tenant-ksef'));
    const held = await requestInvoice(ownerContext, orderId, deps);
    expect(held).toMatchObject({ ok: true, value: { ksef: { state: 'held' } } });
    expect(await sendInvoice(ownerContext, orderId, deps)).toMatchObject({ ok: false });
    expect(await deps.invoices.findCurrentByOrder('tenant-ksef', orderId)).toEqual(held.ok ? held.value : null);
    expect(await db.select().from(ksefNumberSequences).orderBy(ksefNumberSequences.id)).toEqual(before);
    expect(await db.select().from(ksefNumberAllocations).where(eq(ksefNumberAllocations.orderId, orderId))).toEqual([]);
  });
});

const signal = () => {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((settle) => { resolve = settle; });
  return { promise, resolve: () => resolve() };
};

describe('KSeF submission job claims after a lost lease', () => {
  const later = (minutes: number): string => new Date(Date.parse(now) + minutes * 60_000).toISOString();

  let minutes = 0;
  const submittedBy: string[] = [];
  const warnings: string[] = [];

  const storedJob = async (id: string) =>
    (await db.select().from(ksefSubmissionJobs).where(eq(ksefSubmissionJobs.id, id)))[0];

  const claim = async (at = now): Promise<KsefSubmissionJob> => {
    const claimed = await createKsefSubmissionJobRepository(db).claimDue(at);
    if (claimed === null) throw new Error('Expected a due KSeF job');
    return claimed;
  };

  const expireLease = async (id: string): Promise<void> => {
    await db.update(ksefSubmissionJobs).set({ lockedAt: later(-16) }).where(eq(ksefSubmissionJobs.id, id));
  };

  const claimTakenOver = async () => {
    const lost = await claim();
    await expireLease(lost.id);
    const current = await claim();
    expect(current).toMatchObject({ id: lost.id, status: 'running', attempts: lost.attempts + 1, lockedAt: lost.lockedAt });
    return { lost, current };
  };

  beforeEach(async () => {
    minutes = 0;
    submittedBy.length = 0;
    warnings.length = 0;
    await db.delete(ksefSubmissionJobs);
    await db.insert(orders).values([1, 2, 3, 4, 5, 6].map((sequence) => ({
      id: `order-lease-${String(sequence)}`, tenantId: 'tenant-ksef', memberId: 'member-ksef', productId: 'product-ksef',
      kind: 'one_time' as const, status: 'paid' as const, amountCents: 7900, currency: 'PLN',
      provider: 'simulated' as const, createdAt: now,
    }))).onConflictDoNothing();
  });

  const queueTwoJobs = async (): Promise<void> => {
    const sequences = [1, 2];
    await db.insert(invoices).values(sequences.map((sequence) => ({
      id: `invoice-lease-${String(sequence)}`, tenantId: 'tenant-ksef', orderId: `order-lease-${String(sequence)}`,
      status: 'queued' as const, provider: 'ksef', createdAt: now,
    }))).onConflictDoNothing();
    await db.insert(ksefSubmissionJobs).values(sequences.map((sequence) => ({
      id: `job-lease-${String(sequence)}`, tenantId: 'tenant-ksef', invoiceId: `invoice-lease-${String(sequence)}`,
      status: 'queued' as const, nextAttemptAt: now, createdAt: later(sequence),
    })));
  };

  it('keeps a running claim when the previous claim reschedules the job', async () => {
    await queueTwoJobs();
    const repository = createKsefSubmissionJobRepository(db);
    const { lost, current } = await claimTakenOver();

    const written = await repository.reschedule('tenant-ksef', lost.id, lost, { nextAttemptAt: now, error: 'lost claim' });

    expect(await storedJob(lost.id)).toEqual(current);
    expect(await repository.claimDue(now)).toBeNull();
    expect(written).toBe(false);
  });

  it('keeps a running claim, and the workspace serialized, when the previous claim completes the job', async () => {
    await queueTwoJobs();
    const repository = createKsefSubmissionJobRepository(db);
    const { lost, current } = await claimTakenOver();

    const written = await repository.complete('tenant-ksef', lost.id, lost);

    expect(await storedJob(lost.id)).toEqual(current);
    expect(await repository.claimDue(now)).toBeNull();
    expect(written).toBe(false);
  });

  it('keeps the retry time and error of the later claim when the previous claim reschedules the job', async () => {
    await queueTwoJobs();
    const repository = createKsefSubmissionJobRepository(db);
    const { lost, current } = await claimTakenOver();
    await repository.reschedule('tenant-ksef', current.id, current, { nextAttemptAt: later(60), error: 'retry in an hour' });

    const written = await repository.reschedule('tenant-ksef', lost.id, lost, { nextAttemptAt: now, error: 'lost claim' });

    expect(await storedJob(lost.id)).toMatchObject({ status: 'queued', nextAttemptAt: later(60), lastError: 'retry in an hour' });
    expect(written).toBe(false);
  });

  it('does not requeue a job that the later claim completed', async () => {
    await queueTwoJobs();
    const repository = createKsefSubmissionJobRepository(db);
    const { lost, current } = await claimTakenOver();
    await repository.complete('tenant-ksef', current.id, current);

    const written = await repository.reschedule('tenant-ksef', lost.id, lost, { nextAttemptAt: now, error: 'lost claim' });

    expect(await storedJob(lost.id)).toMatchObject({ status: 'completed', lockedAt: null, lastError: null });
    expect(written).toBe(false);
  });

  it('ends a claim with its first write', async () => {
    await queueTwoJobs();
    const repository = createKsefSubmissionJobRepository(db);
    const claimed = await claim();
    const rescheduled = await repository.reschedule('tenant-ksef', claimed.id, claimed, { nextAttemptAt: later(1), error: null });

    const completed = await repository.complete('tenant-ksef', claimed.id, claimed);

    expect(await storedJob(claimed.id)).toMatchObject({ status: 'queued', nextAttemptAt: later(1), lockedAt: null });
    expect([rescheduled, completed]).toEqual([true, false]);
  });

  const queueFrozenInvoice = async (orderId: string): Promise<string> => {
    await db.update(tenants).set({ invoicingProvider: 'ksef', ksefSubmissionMode: 'automatic',
      invoiceVatRatePercent: 23, invoiceSellerName: 'Sample seller', invoiceSellerAddress: 'Sample Street 1' })
      .where(eq(tenants.id, 'tenant-ksef'));
    const deps = invoiceDeps();
    for (const [key, value] of [['ksef.token', 'synthetic-token'], ['ksef.contextNip', '5555555555']] as const) {
      await deps.tenantSecrets.upsert('tenant-ksef', {
        id: crypto.randomUUID(), tenantId: 'tenant-ksef', key, ciphertext: value,
        iv: 'iv', authTag: 'tag', maskedPreview: 'masked', updatedAt: now,
      });
    }
    const requested = await requestInvoice(ownerContext, orderId, deps);
    if (!requested.ok) throw new Error(requested.error.message);
    return requested.value.id;
  };

  const worker = (name: string, client: Partial<DispatchKsefJobDeps['ksef']>): DispatchKsefJobDeps => ({
    jobs: createKsefSubmissionJobRepository(db),
    invoices: createInvoiceRepository(db),
    artifacts: createFiscalArtifactRepository(db),
    credentials: {
      resolve: async (tenantId, mode = 'live') =>
        ok({ tenantId, credentialSlot: mode, token: 'synthetic-token', contextNip: '5555555555' }),
    },
    hash: createContentHash(),
    ids: { nextId: () => crypto.randomUUID() },
    clock: { nowIso: () => later(minutes) },
    retry: { baseMs: 1000, capMs: 60_000, jitter: () => 0 },
    ksef: {
      validateCredentials: unexpectedTransport,
      openSession: async () => ok({ sessionReference: `session-${name}` }),
      submitInvoice: async () => {
        submittedBy.push(name);
        return ok({ invoiceReference: `reference-${name}` });
      },
      listSessionInvoices: async () => ok([]),
      getInvoiceStatus: async () => ok({
        code: 150, description: 'Processing', details: [], extensions: {},
        ksefNumber: null, acquisitionAt: null, invoicingAt: null, permanentStorageAt: null,
      }),
      downloadUpo: unexpectedTransport,
      verifyDuplicateOriginal: unexpectedTransport,
      closeSession: async () => ok(undefined),
      ...client,
    },
    logger: { warn: (message) => { warnings.push(message); } },
  });

  it('submits an invoice once when a worker that lost its lease reports a failure during the submission', async () => {
    const invoiceId = await queueFrozenInvoice('order-lease-3');
    const firstOpening = signal();
    const firstMayFail = signal();
    const first = dispatchKsefJob(worker('first', {
      openSession: async () => {
        firstOpening.resolve();
        await firstMayFail.promise;
        return err(integrationUnavailable('Synthetic session failure'));
      },
    }));
    await firstOpening.promise;
    const [job] = await db.select().from(ksefSubmissionJobs).where(eq(ksefSubmissionJobs.invoiceId, invoiceId));
    if (job === undefined) throw new Error('Expected a KSeF job');
    await expireLease(job.id);

    const secondSubmitting = signal();
    const secondMayFinish = signal();
    const second = dispatchKsefJob(worker('second', {
      submitInvoice: async () => {
        submittedBy.push('second');
        secondSubmitting.resolve();
        await secondMayFinish.promise;
        return ok({ invoiceReference: 'reference-second' });
      },
    }));
    await secondSubmitting.promise;

    firstMayFail.resolve();
    const firstResult = await first;
    for (minutes = 1; minutes <= 5; minutes += 1) await dispatchKsefJob(worker('third', {}));
    secondMayFinish.resolve();
    const secondResult = await second;

    expect(submittedBy).toEqual(['second']);
    expect(firstResult).toEqual(ok({ processed: false, invoiceId: null, processedCount: 0 }));
    expect(secondResult).toEqual(ok({ processed: true, invoiceId, processedCount: 1 }));
    expect(await storedJob(job.id)).toMatchObject({ status: 'queued', attempts: 2, lockedAt: null });
    expect((await createInvoiceRepository(db).findById('tenant-ksef', invoiceId))?.ksef)
      .toMatchObject({ state: 'processing', sessionReference: 'session-second', invoiceReference: 'reference-second', attempt: 1 });
    const events = await db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, invoiceId));
    expect(events.filter((event) => event.type === 'send_started')).toHaveLength(1);
  });

  const openedInvoice = async (orderId: string) => {
    const invoiceId = await queueFrozenInvoice(orderId);
    const repository = createInvoiceRepository(db);
    const queued = await repository.findById('tenant-ksef', invoiceId);
    if (queued?.ksef?.state !== 'queued') throw new Error('Expected a queued KSeF invoice');
    const opened = {
      ...queued,
      ksef: { ...queued.ksef, state: 'session_opened' as const, sessionReference: 'session-open', version: queued.ksef.version + 1 },
    };
    const event = {
      id: crypto.randomUUID(), tenantId: 'tenant-ksef', invoiceId, orderId,
      type: 'session_opened' as const, error: null, meta: {}, occurredAt: now,
    };
    return { repository, queued, opened, event };
  };

  it('refuses an invoice checkpoint for another tenant, another invoice or an already advanced version', async () => {
    const { repository, queued, opened, event } = await openedInvoice('order-lease-4');

    expect(await repository.checkpointKsef?.('tenant-other', opened, event)).toBeNull();
    expect(await repository.checkpointKsef?.('tenant-ksef', { ...opened, id: 'invoice-missing' }, event)).toBeNull();
    expect(await repository.findById('tenant-ksef', queued.id)).toEqual(queued);
    expect(await repository.checkpointKsef?.('tenant-ksef', opened, event)).toEqual(opened);
    expect(await repository.checkpointKsef?.('tenant-ksef', opened, { ...event, id: crypto.randomUUID() })).toBeNull();
    const events = await db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, queued.id));
    expect(events.filter(({ type }) => type === 'session_opened')).toHaveLength(1);
  });

  it('submits an invoice once when a worker that lost its lease resumes during the submission of the later claim', async () => {
    const { repository, opened, event } = await openedInvoice('order-lease-5');
    await repository.checkpointKsef?.('tenant-ksef', opened, event);
    const firstResolving = signal();
    const secondSubmitting = signal();
    const firstWorker = worker('first', {});
    const first = dispatchKsefJob({
      ...firstWorker,
      credentials: {
        resolve: async (tenantId, mode) => {
          firstResolving.resolve();
          await secondSubmitting.promise;
          return firstWorker.credentials.resolve(tenantId, mode);
        },
      },
    });
    await firstResolving.promise;
    const [job] = await db.select().from(ksefSubmissionJobs).where(eq(ksefSubmissionJobs.invoiceId, opened.id));
    if (job === undefined) throw new Error('Expected a KSeF job');
    await expireLease(job.id);

    const second = dispatchKsefJob(worker('second', {
      submitInvoice: async () => {
        submittedBy.push('second');
        secondSubmitting.resolve();
        await first;
        return ok({ invoiceReference: 'reference-second' });
      },
    }));
    const results = await Promise.all([first, second]);

    expect(submittedBy).toEqual(['second']);
    expect(results).toEqual([
      ok({ processed: false, invoiceId: null, processedCount: 0 }),
      ok({ processed: true, invoiceId: opened.id, processedCount: 1 }),
    ]);
    expect(await storedJob(job.id)).toMatchObject({ status: 'queued', attempts: 2, lockedAt: null, lastError: null });
    expect((await repository.findById('tenant-ksef', opened.id))?.ksef)
      .toMatchObject({ state: 'processing', invoiceReference: 'reference-second', attempt: 1 });
    expect(warnings).toEqual([
      `[ksef] skipped job ${job.id} (tenant tenant-ksef, claim 1): The stored KSeF invoice is missing or no longer has the version this checkpoint was based on`,
    ]);
  });

  it('counts checks without a match for the current submission only, also when a check of the previous one ends late', async () => {
    const invoiceId = await queueFrozenInvoice('order-lease-6');
    const storedKsef = async () => (await createInvoiceRepository(db).findById('tenant-ksef', invoiceId))?.ksef;
    const losingAnswer = (name: string) => worker(name, {
      submitInvoice: async () => {
        submittedBy.push(name);
        return err(integrationUnavailable('Synthetic lost answer'));
      },
    });
    const dispatchAt = async (minute: number, name: string): Promise<void> => {
      minutes = minute;
      expect(await dispatchKsefJob(losingAnswer(name))).toMatchObject({ ok: true, value: { processedCount: 1 } });
    };
    await dispatchAt(0, 'first');
    await dispatchAt(1, 'first');
    await dispatchAt(2, 'first');
    expect(await storedKsef()).toMatchObject({ state: 'submitting', attempt: 1, correlationChecks: 2 });

    minutes = 3;
    const lateListing = signal();
    const lateMayFinish = signal();
    const late = dispatchKsefJob(worker('late', {
      listSessionInvoices: async () => {
        lateListing.resolve();
        await lateMayFinish.promise;
        return ok([]);
      },
    }));
    await lateListing.promise;
    const [job] = await db.select().from(ksefSubmissionJobs).where(eq(ksefSubmissionJobs.invoiceId, invoiceId));
    if (job === undefined) throw new Error('Expected a KSeF job');
    await expireLease(job.id);
    await dispatchAt(3, 'second');
    expect(await storedKsef()).toMatchObject({ state: 'queued', attempt: 1 });
    await dispatchAt(4, 'second');
    const secondSubmission = await storedKsef();
    expect(secondSubmission).toMatchObject({ state: 'submitting', attempt: 2, correlationChecks: 0 });

    lateMayFinish.resolve();
    expect(await late).toEqual(ok({ processed: false, invoiceId: null, processedCount: 0 }));
    expect(await storedKsef()).toEqual(secondSubmission);

    await dispatchAt(5, 'second');
    await dispatchAt(6, 'second');
    expect(await storedKsef()).toMatchObject({ state: 'submitting', attempt: 2, correlationChecks: 2 });
    await dispatchAt(7, 'second');
    expect(await storedKsef()).toMatchObject({ state: 'queued', attempt: 2, sessionReference: null });
    expect(submittedBy).toEqual(['first', 'second']);
  });
});
