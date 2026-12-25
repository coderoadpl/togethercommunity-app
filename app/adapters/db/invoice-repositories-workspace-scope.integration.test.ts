import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ok, type FiscalArtifact, type Invoice, type InvoiceEvent, type KsefInvoiceData } from '#core/domain/index.js';
import type { KsefSubmissionJob, LockedInvoiceOrder } from '#core/server/index.js';

import { createInvoiceRepository } from './invoice-repositories.js';
import { organizations } from './organization-schema.js';
import {
  fiscalArtifacts,
  invoiceEvents,
  invoices,
  ksefSubmissionJobs,
  members,
  orders,
  products,
  tenantConfigSources,
  tenants,
} from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const ACME = 'tenant-acme';
const STUDIO = 'tenant-studio';
const WORKSPACES = [STUDIO, ACME] as const;
type Workspace = (typeof WORKSPACES)[number];
const NOW = '2026-12-01T10:00:00.000Z';
const MEMBER = 'member';
const PRODUCT = 'product';
const ACME_ORDER = 'order-acme';
const STUDIO_ORDER = 'order-studio';
const STUDIO_ORDER_NAMED_BY_ACME = 'order-studio-named-by-acme';
const BILLING = { nip: '5555555555', companyName: 'Example Company', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };

let database: Awaited<ReturnType<typeof createTestDatabase>>;

const invoice = (tenantId: Workspace, id: string, orderId: string, over: Partial<Invoice> = {}): Invoice => ({
  id, tenantId, orderId, status: 'requested', provider: 'ksef', providerInvoiceId: null, invoiceNumber: null, pdfUrl: null,
  error: null, issuedAt: null, createdAt: NOW, ksef: null, ...over,
});

const event = (tenantId: Workspace, invoiceId: string, orderId: string): InvoiceEvent => ({
  id: 'event', tenantId, invoiceId, orderId, type: 'requested', error: null, meta: {}, occurredAt: NOW,
});

const ksef: KsefInvoiceData = {
  environment: 'test', schemaSystemCode: 'FA (3)', schemaVersion: '1-0E', contextNip: '5555555555', sellerName: 'Example Seller',
  sellerAddress: 'Main Street 1', p2: 'FV/1', invoiceType: 'VAT', issueDate: '2026-12-01', xmlArtifactKey: 'artifact', xmlByteSize: 6,
  xmlSha256: 'a'.repeat(64), state: 'queued', authConfigVersion: 1, sessionReference: null, invoiceReference: null, ksefNumber: null,
  lastStatusCode: null, lastStatusDescription: null, lastStatusDetails: [], lastStatusExtensions: {}, lastPolledAt: null, acquisitionAt: null,
  invoicingAt: null, permanentStorageAt: null, upoArtifactKey: null, upoSha256: null, upoRetrievedAt: null, originalSessionReference: null,
  originalKsefNumber: null, lastTransportError: null, retryAt: null, attempt: 0, correlationChecks: 0, version: 1,
};

const heldKsef: Invoice['ksef'] = {
  ...ksef, state: 'held', p2: null, issueDate: null, xmlArtifactKey: null, xmlByteSize: null, xmlSha256: null,
};

const artifact = (tenantId: Workspace, invoiceId: string): FiscalArtifact => ({
  key: 'artifact', tenantId, invoiceId, kind: 'fa3', content: '<xml/>', sha256: 'a'.repeat(64), byteSize: 6, createdAt: NOW,
});

const job = (tenantId: Workspace, invoiceId: string): KsefSubmissionJob => ({
  id: 'job', tenantId, invoiceId, status: 'queued', attempts: 0, nextAttemptAt: NOW, lockedAt: null, lastError: null, createdAt: NOW,
});

const repository = () => createInvoiceRepository(database.db);
const storedInvoice = async (id: string) => (await database.db.select().from(invoices).where(eq(invoices.id, id)))[0];
const storedEvents = () => database.db.select().from(invoiceEvents);
const storedInAcme = (id: string) => [expect.objectContaining({ id, tenantId: ACME })];

beforeAll(async () => {
  database = await createTestDatabase('together_invoice_workspace_scope', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(organizations).values({ id: 'organization', slug: 'organization', name: 'Organization', createdAt: NOW, updatedAt: NOW });
  await database.db.insert(tenants).values(WORKSPACES.map((id) => ({ id, slug: id, name: id, organizationId: 'organization', createdAt: NOW })));
  await database.db.insert(tenantConfigSources).values({
    tenantId: STUDIO, configGroup: 'invoicing', source: 'organization', updatedAt: NOW, updatedByUserId: 'owner',
  });
  await database.db.insert(members).values(WORKSPACES.map((tenantId) => ({
    id: MEMBER, tenantId, userId: `user-${tenantId}`, email: 'buyer@example.test', createdAt: NOW,
  })));
  await database.db.insert(products).values(WORKSPACES.map((tenantId) => ({
    id: PRODUCT, tenantId, slug: PRODUCT, type: 'course' as const, title: 'Course', description: '', priceCents: 1000, currency: 'PLN', createdAt: NOW,
  })));
  await database.db.insert(orders).values(([
    [ACME, ACME_ORDER], [STUDIO, STUDIO_ORDER], [STUDIO, STUDIO_ORDER_NAMED_BY_ACME],
  ] as const).map(([tenantId, id]) => ({
    id, tenantId, memberId: MEMBER, productId: PRODUCT, kind: 'one_time' as const, status: 'paid' as const,
    amountCents: 1000, currency: 'PLN', provider: 'simulated' as const, createdAt: NOW,
  })));
});

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  for (const table of [ksefSubmissionJobs, fiscalArtifacts, invoiceEvents, invoices]) await database.db.delete(table);
});

describe('invoice order lock of two workspaces', () => {
  const inLock = <T>(tenantId: Workspace, orderId: string, work: (locked: LockedInvoiceOrder) => Promise<T>) =>
    repository().withInvoiceOrderLock?.(tenantId, orderId, async (locked) => ok(await work(locked)));

  it.each<[string, (locked: LockedInvoiceOrder) => Promise<unknown>]>([
    ['listing invoices', (locked) => locked.listInvoiceRecords(STUDIO)],
    ['writing a billing correction', (locked) => locked.writeBillingCorrection(STUDIO, BILLING)],
    ['locking the invoicing source', async (locked) => locked.lockInvoicingSource?.(STUDIO, 'organization')],
  ])('refuses %s for the other workspace', async (_label, work) => {
    await expect(inLock(ACME, ACME_ORDER, work)).rejects.toThrow('Invoice order lock tenant mismatch');
  });

  it('neither lists the invoices nor corrects the billing of an order of the other workspace', async () => {
    await database.db.insert(invoices).values(invoice(STUDIO, 'invoice-studio', STUDIO_ORDER));

    expect(await inLock(ACME, STUDIO_ORDER, async (locked) => {
      await locked.writeBillingCorrection(ACME, BILLING);
      return locked.listInvoiceRecords(ACME);
    })).toEqual(ok([]));

    expect(await database.db.select({ billingCorrection: orders.billingCorrection }).from(orders).where(eq(orders.id, STUDIO_ORDER)))
      .toEqual([{ billingCorrection: null }]);
  });

  it.each([[ACME, ACME_ORDER, 'workspace'], [STUDIO, STUDIO_ORDER, 'organization']] as const)(
    'reads the invoicing source of %s',
    async (tenantId, orderId, source) => {
      expect(await inLock(tenantId, orderId, async (locked) => locked.lockInvoicingSource?.(tenantId, source))).toEqual(ok('ok'));
    },
  );
});

describe('invoice reads of two workspaces', () => {
  beforeEach(async () => {
    await database.db.insert(invoices).values([
      invoice(ACME, 'invoice-acme', ACME_ORDER),
      invoice(STUDIO, 'invoice-studio', STUDIO_ORDER),
      invoice(ACME, 'invoice-acme-foreign-order', STUDIO_ORDER_NAMED_BY_ACME),
    ]);
    await database.db.insert(invoiceEvents).values(event(STUDIO, 'invoice-studio', STUDIO_ORDER));
  });

  it('does not find an invoice of the other workspace by id', async () => {
    expect(await repository().findById(ACME, 'invoice-studio')).toBeNull();
  });

  it('does not show a member the invoice of the same member id in the other workspace', async () => {
    expect(await repository().findByIdForMember?.(ACME, MEMBER, 'invoice-studio')).toBeNull();
  });

  it('does not match an invoice with an order of the other workspace that has the same member id', async () => {
    expect(await repository().findByIdForMember?.(ACME, MEMBER, 'invoice-acme-foreign-order')).toBeNull();
  });

  it('lists for a member only invoices whose invoice and order belong to the calling workspace', async () => {
    expect((await repository().listForMember?.(ACME, MEMBER))?.map(({ id }) => id)).toEqual(['invoice-acme']);
  });

  it('does not find invoices by an order of the other workspace', async () => {
    expect(await repository().listInvoiceRecordsByOrder?.(ACME, STUDIO_ORDER)).toEqual([]);
    expect(await repository().findCurrentByOrder(ACME, STUDIO_ORDER)).toBeNull();
  });

  it('does not find the requested event of an invoice of the other workspace', async () => {
    expect(await repository().findLatestRequestedEvent(ACME, 'invoice-studio')).toBeNull();
  });
});

describe('invoice writes of two workspaces', () => {
  it('stores a created invoice and its event in the calling workspace', async () => {
    expect(await repository().create(ACME, invoice(STUDIO, 'invoice', ACME_ORDER), event(STUDIO, 'invoice', ACME_ORDER))).toBe(true);

    expect(await storedInvoice('invoice')).toMatchObject({ tenantId: ACME });
    expect(await storedEvents()).toEqual(storedInAcme('event'));
  });

  it('does not claim a retry of an invoice of the other workspace', async () => {
    await database.db.insert(invoices).values(invoice(STUDIO, 'invoice', STUDIO_ORDER, { status: 'failed', error: 'refused' }));

    expect(await repository().claimRetry(ACME, invoice(ACME, 'invoice', STUDIO_ORDER), event(ACME, 'invoice', STUDIO_ORDER))).toBe(false);

    expect(await storedInvoice('invoice')).toMatchObject({ status: 'failed', error: 'refused' });
    expect(await storedEvents()).toEqual([]);
  });

  it('stores the retry event in the calling workspace', async () => {
    await database.db.insert(invoices).values(invoice(ACME, 'invoice', ACME_ORDER, { status: 'failed', error: 'refused' }));

    expect(await repository().claimRetry(ACME, invoice(ACME, 'invoice', ACME_ORDER), event(STUDIO, 'invoice', ACME_ORDER))).toBe(true);

    expect(await storedEvents()).toEqual(storedInAcme('event'));
  });

  it('does not update an invoice of the other workspace', async () => {
    await database.db.insert(invoices).values(invoice(STUDIO, 'invoice', STUDIO_ORDER));

    expect(await repository().update(ACME, invoice(ACME, 'invoice', STUDIO_ORDER, { status: 'issued' }), event(ACME, 'invoice', STUDIO_ORDER))).toBeNull();

    expect(await storedInvoice('invoice')).toMatchObject({ status: 'requested' });
    expect(await storedEvents()).toEqual([]);
  });

  it('stores the update event in the calling workspace', async () => {
    await database.db.insert(invoices).values(invoice(ACME, 'invoice', ACME_ORDER));

    expect(await repository().update(ACME, invoice(ACME, 'invoice', ACME_ORDER, { status: 'issued' }), event(STUDIO, 'invoice', ACME_ORDER)))
      .toMatchObject({ status: 'issued' });

    expect(await storedEvents()).toEqual(storedInAcme('event'));
  });

  it('stores an appended event in the calling workspace', async () => {
    await database.db.insert(invoices).values(invoice(ACME, 'invoice', ACME_ORDER));

    await repository().appendEvent(ACME, event(STUDIO, 'invoice', ACME_ORDER));

    expect(await storedEvents()).toEqual(storedInAcme('event'));
  });

  it('does not freeze a held invoice of the other workspace', async () => {
    await database.db.insert(invoices).values(invoice(STUDIO, 'invoice', STUDIO_ORDER, { ksef: heldKsef }));

    expect(await repository().createFrozenKsef?.(
      ACME, invoice(ACME, 'invoice', STUDIO_ORDER, { status: 'queued', ksef }), event(ACME, 'invoice', STUDIO_ORDER), artifact(ACME, 'invoice'), job(ACME, 'invoice'),
    )).toBe(false);

    expect(await storedInvoice('invoice')).toMatchObject({ tenantId: STUDIO, status: 'requested', ksef: { state: 'held' } });
    expect(await database.db.select().from(fiscalArtifacts)).toEqual([]);
  });

  it('stores a frozen invoice, its artifact, event and submission job in the calling workspace', async () => {
    expect(await repository().createFrozenKsef?.(
      ACME, invoice(STUDIO, 'invoice', ACME_ORDER, { status: 'queued', ksef }), event(STUDIO, 'invoice', ACME_ORDER), artifact(STUDIO, 'invoice'), job(STUDIO, 'invoice'),
    )).toBe(true);

    expect(await storedInvoice('invoice')).toMatchObject({ tenantId: ACME });
    expect(await database.db.select().from(fiscalArtifacts)).toEqual([expect.objectContaining({ key: 'artifact', tenantId: ACME })]);
    expect(await storedEvents()).toEqual(storedInAcme('event'));
    expect(await database.db.select().from(ksefSubmissionJobs)).toEqual(storedInAcme('job'));
  });

  it('stores the checkpoint event in the calling workspace', async () => {
    await database.db.insert(invoices).values(invoice(ACME, 'invoice', ACME_ORDER, { status: 'queued', ksef }));

    expect(await repository().checkpointKsef(
      ACME, invoice(ACME, 'invoice', ACME_ORDER, { status: 'processing', ksef: { ...ksef, version: 2 } }), event(STUDIO, 'invoice', ACME_ORDER),
    )).toMatchObject({ status: 'processing' });

    expect(await storedEvents()).toEqual(storedInAcme('event'));
  });
});
