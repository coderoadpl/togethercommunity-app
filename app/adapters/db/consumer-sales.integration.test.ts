import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CROSS_BORDER_VAT_DISABLED, ksefInvoiceDataSchema, ok, orderLineSchema, orderSchema, type Identity } from '#core/domain/index.js';
import { orderVatDecisionSchema } from '#core/domain/cross-border-vat.js';
import { consumerSalesToCsv, decideStoredOrderVat, summarizeUninvoicedConsumerSales } from '#core/server/index.js';

import { createConsumerSalesRepository } from './consumer-sales.js';
import { createOrderVatDecisionRepository } from './order-vat-decisions.js';
import { orderRefundJobs } from './order-refund-job-schema.js';
import { orderStaffRefunds } from './order-staff-refund-schema.js';
import * as dbSchema from './schema.js';
import { coupons, invoiceEvents, invoices, members, orders, orderVatDecisions, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-09-10T12:00:00.000Z';
const identity: Identity = { userId: 'staff', email: 'staff@example.org', name: 'Staff', emailVerified: true, image: null, tenantAccess: 'staff', tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner', memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false };
const line = orderLineSchema.parse({ productId: 'product', name: 'Material', productType: 'digital_download', grossCents: 105, netCents: 100, vatCents: 5, vatRate: 5, vatExemptionBasis: null, issuedCount: null });
const acceptedKsef = ksefInvoiceDataSchema.parse({
  environment: 'test', schemaSystemCode: 'FA (3)', schemaVersion: '1-0E', contextNip: '5555555555', sellerName: 'Workspace', sellerAddress: 'Main Street 1', p2: 'FV/2026/1', invoiceType: 'VAT', issueDate: '2026-09-10',
  xmlArtifactKey: 'invoice/fa3.xml', xmlByteSize: 100, xmlSha256: 'a'.repeat(64), state: 'awaiting_upo', authConfigVersion: 1, sessionReference: 'session', invoiceReference: 'reference', ksefNumber: '5555555555-20260910-ABC-01',
  lastStatusCode: 200, lastStatusDescription: 'Accepted', lastStatusDetails: [], lastStatusExtensions: {}, lastPolledAt: now, acquisitionAt: now, invoicingAt: now, permanentStorageAt: now,
  upoArtifactKey: null, upoSha256: null, upoRetrievedAt: null, originalSessionReference: null, originalKsefNumber: null, lastTransportError: null, retryAt: null, attempt: 1, correlationChecks: 0, version: 1,
});
const excludedInvoiceStates = ['requested', 'queued', 'submitting', 'processing', 'conflict'] as const;
const order = (id: string, overrides: object = {}) => orderSchema.parse({ id, tenantId: 'workspace', memberId: 'member', productId: 'product', priceId: null, kind: 'one_time', status: 'paid', amountCents: 105, currency: 'PLN', provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0, lines: [line], createdAt: now, ...overrides });
const orderVatDecisionFor = (orderId: string, decidedAt: string) => orderVatDecisionSchema.parse({
  orderId, mode: 'live', status: 'manual', decidedAt, taxYear: 2026, taxPointDate: decidedAt.slice(0, 10), buyerCountry: 'DE', deliveryCountry: null, currency: 'PLN', exchangeRate: null,
  lines: [], thresholdNetPlnCents: 100, thresholdExceeded: false, destinationTaxation: false, settings: { ...CROSS_BORDER_VAT_DISABLED, enabled: true }, sellerVatExempt: false, pendingReason: null,
  vies: { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null },
  evidence: [], flags: [], manualReasons: [{ reason: 'location_evidence_incomplete', lineIndex: null, country: null }], legalBasis: [],
});
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_consumer_sales', baseDatabaseUrl);
  await database.db.insert(tenants).values(['workspace', 'other'].map((id) => ({ id, slug: id, name: id, createdAt: now })));
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.org', name: 'Buyer' });
  await database.db.insert(members).values(['workspace', 'other'].map((tenantId) => ({ id: tenantId === 'workspace' ? 'member' : 'other-member', tenantId, userId: 'buyer', email: 'buyer@example.org', displayName: 'Buyer', createdAt: now })));
  await database.db.insert(products).values(['workspace', 'other'].map((tenantId) => ({ id: tenantId === 'workspace' ? 'product' : 'other-product', tenantId, type: 'digital_download' as const, description: '', slug: 'material', title: 'Material', priceCents: 105, currency: 'PLN', vatRate: 5 as const, createdAt: now })));
  await database.db.insert(products).values({ id: 'inherited-product', tenantId: 'workspace', type: 'digital_download', description: '', slug: 'inherited-material', title: 'Inherited material', priceCents: 105, currency: 'PLN', vatRate: null, createdAt: now });
  await database.db.insert(coupons).values([
    { id: 'half-coupon', tenantId: 'workspace', code: 'HALF', kind: 'percent', value: 50, scope: { kind: 'all' }, appliesTo: 'one_time', createdAt: now },
    { id: 'free-coupon', tenantId: 'workspace', code: 'FREE', kind: 'percent', value: 100, scope: { kind: 'all' }, appliesTo: 'one_time', createdAt: now },
  ]);
  await database.db.insert(orders).values([
    order('absent'), order('skipped', { paidAt: '2026-09-10T12:01:00.000Z' }), order('issued'), order('delivered'), order('failed-invoice'), order('foreign-invoice'),
    order('refunded', { status: 'refunded' }), order('partial', { status: 'partially_refunded' }), order('pending', { status: 'pending' }), order('failed', { status: 'failed' }),
    order('nip', { billing: { nip: '5555555555', companyName: 'Company', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' } }),
    order('consumer-billing', { billing: { nip: null, companyName: 'Buyer', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' } }),
    order('other', { tenantId: 'other', memberId: 'other-member', productId: 'other-product' }), order('test-mode', { mode: 'test' }),
    order('before', { createdAt: '2026-08-31T21:59:59.999Z' }), order('start', { createdAt: '2026-08-31T22:00:00.000Z' }),
    order('end', { createdAt: '2026-09-30T21:59:59.999Z' }), order('after', { createdAt: '2026-09-30T22:00:00.000Z' }),
    order('winter-before', { createdAt: '2026-11-30T22:59:59.999Z' }), order('winter-start', { createdAt: '2026-11-30T23:00:00.000Z' }),
    ...excludedInvoiceStates.map((status) => order(`${status}-invoice`)),
    order('accepted-ksef'), order('uncertain-ifirma'), order('created-ifirma'), order('failed-accepted-ksef'),
    order('discounted', { amountCents: 53, couponId: 'half-coupon', discountCents: 52, createdAt: '2026-10-03T12:00:00.000Z' }),
    order('free', { amountCents: 0, couponId: 'free-coupon', discountCents: 105, createdAt: '2026-10-03T12:00:00.000Z' }),
    order('subscription', { kind: 'recurring', productId: 'inherited-product', lines: [], createdAt: '2026-10-02T12:00:00.000Z' }),
    order('inherited-vat', { lines: [{ ...line, vatRate: null }], createdAt: '2026-10-02T12:00:00.000Z' }),
    order('historical', { productId: 'inherited-product', lines: [], createdAt: '2026-10-02T12:00:00.000Z' }),
    order('rated-subscription', { kind: 'recurring', lines: [], createdAt: '2026-10-04T12:00:00.000Z' }),
  ]);
  await database.db.insert(orderStaffRefunds).values({
    id: 'refund-refunded', tenantId: 'workspace', orderId: 'refunded', paymentIntentId: 'payment-refunded', amountCents: 105, currency: 'PLN', kind: 'amount', requestKey: 'refund-refunded', idempotencyKey: 'refund-refunded', status: 'succeeded', providerRefundId: 'provider-refunded', requestedByUserId: 'staff', requestedByEmail: 'staff@example.org', createdAt: now, updatedAt: now,
  });
  await database.db.insert(orderRefundJobs).values({
    id: 'refund-partial', tenantId: 'workspace', orderId: 'partial', paymentIntentId: 'payment-partial', amountCents: 50, currency: 'PLN', reason: 'out_of_stock', idempotencyKey: 'refund-partial', status: 'succeeded', providerRefundId: 'provider-partial', createdAt: now, updatedAt: now,
  });
  await database.db.insert(invoices).values([
    { id: 'issued-invoice', tenantId: 'workspace', orderId: 'issued', status: 'issued' as const },
    { id: 'delivered-invoice', tenantId: 'workspace', orderId: 'delivered', status: 'delivered' as const },
    { id: 'failed-invoice', tenantId: 'workspace', orderId: 'failed-invoice', status: 'failed' as const },
    { id: 'older-failure', tenantId: 'workspace', orderId: 'issued', status: 'failed' as const },
    { id: 'foreign-invoice', tenantId: 'other', orderId: 'foreign-invoice', status: 'issued' as const },
  ].map((invoice) => ({ ...invoice, provider: 'ifirma', createdAt: now })));
  await database.db.insert(invoices).values([
    ...excludedInvoiceStates.map((status) => ({ id: `${status}-invoice`, tenantId: 'workspace', orderId: `${status}-invoice`, status, provider: 'ksef', createdAt: now })),
    { id: 'accepted-ksef', tenantId: 'workspace', orderId: 'accepted-ksef', status: 'processing', provider: 'ksef', ksef: acceptedKsef, createdAt: now },
    { id: 'uncertain-ifirma', tenantId: 'workspace', orderId: 'uncertain-ifirma', status: 'failed', provider: 'ifirma', error: 'provider_create_uncertain', createdAt: now },
    { id: 'created-ifirma', tenantId: 'workspace', orderId: 'created-ifirma', status: 'failed', provider: 'ifirma', providerInvoiceId: 'remote-invoice', createdAt: now },
    { id: 'failed-accepted-ksef', tenantId: 'workspace', orderId: 'failed-accepted-ksef', status: 'failed', provider: 'ksef', ksef: acceptedKsef, createdAt: now },
  ]);
  await database.db.insert(invoiceEvents).values({ id: 'skipped-event', tenantId: 'workspace', orderId: 'skipped', invoiceId: null, type: 'skipped', meta: {}, occurredAt: now });
});

afterAll(async () => { await database?.close(); });

const summarize = (from = '2026-09-01', to = '2026-09-30', actor = identity) => summarizeUninvoicedConsumerSales({ identity: actor }, { from, to }, { consumerSales: createConsumerSalesRepository(database.db) });

describe('consumer sales selection through the use case and local database', () => {
  it('normalizes stored payment timestamps while retaining historical null payment dates', async () => {
    const stored = await createConsumerSalesRepository(database.db).listUninvoicedConsumers('workspace', { from: '2026-09-01', to: '2026-09-30' });
    expect(stored).toContainEqual(expect.objectContaining({ id: 'skipped', paidAt: '2026-09-10T12:01:00.000Z' }));
    expect(stored).toContainEqual(expect.objectContaining({ id: 'absent', paidAt: null }));
    expect(await summarize()).toMatchObject({ ok: true, value: { totals: { orderCount: 9, grossCents: 790 } } });
  });
  it('includes absent, skipped, failed invoices, refunds and billing without a NIP', async () => {
    expect(await summarize()).toMatchObject({ ok: true, value: { orderIds: expect.arrayContaining(['start', 'absent', 'consumer-billing', 'failed-invoice', 'foreign-invoice', 'skipped', 'end', 'refunded', 'partial']), totals: { orderCount: 9, lineCount: 11, netCents: 752, vatCents: 38, grossCents: 790 } } });
  });
  it.each(['issued', 'delivered', 'nip', 'other', 'before', 'after', 'pending', 'failed', 'test-mode', 'free'])('excludes %s', async (id) => {
    const result = await summarize();
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.orderIds).not.toContain(id);
  });
  it('excludes in-flight, accepted and ambiguous invoices before UPO or delivery', async () => {
    const result = await summarize();
    if (!result.ok) throw new Error('Summary failed');
    for (const id of [...excludedInvoiceStates.map((status) => `${status}-invoice`), 'accepted-ksef', 'uncertain-ifirma', 'created-ifirma', 'failed-accepted-ksef']) expect(result.value.orderIds).not.toContain(id);
  });
  it('reconciles discounted orders and excludes fully discounted orders', async () => {
    expect(await summarize('2026-10-03', '2026-10-03')).toMatchObject({ ok: true, value: { orderIds: ['discounted'], totals: { orderCount: 1, lineCount: 1, netCents: 50, vatCents: 3, grossCents: 53 } } });
  });
  it('reports unresolved inherited VAT in checkout, subscription and backfill-shaped lines', async () => {
    const stored = await createConsumerSalesRepository(database.db).listUninvoicedConsumers('workspace', { from: '2026-10-02', to: '2026-10-02' });
    expect(stored.filter((item) => item.id !== 'inherited-vat').map((item) => item.lines)).toEqual([
      [expect.objectContaining({ vatRate: null, grossCents: 105 })],
      [expect.objectContaining({ vatRate: null, grossCents: 105 })],
    ]);
    expect(await summarize('2026-10-02', '2026-10-02')).toMatchObject({ ok: false, error: { code: 'validation', details: { orderIds: ['historical', 'inherited-vat', 'subscription'] } } });
  });
  it('summarizes subscription lines captured by the database trigger when product VAT is explicit', async () => {
    expect(await summarize('2026-10-04', '2026-10-04')).toMatchObject({ ok: true, value: { orderIds: ['rated-subscription'], totals: { orderCount: 1, lineCount: 1, netCents: 100, vatCents: 5, grossCents: 105 } } });
  });
  it('isolates the workspace even for invoice joins', async () => {
    expect(await summarize('2026-09-01', '2026-09-30', { ...identity, tenantId: 'other' })).toMatchObject({ ok: true, value: { orderIds: ['other'] } });
  });
  it('isolates the workspace for refund records', async () => {
    await database.db.insert(orders).values(order('other-refunded', { tenantId: 'other', memberId: 'other-member', productId: 'other-product', status: 'partially_refunded', createdAt: '2026-08-10T12:00:00.000Z' }));
    await database.db.insert(orderStaffRefunds).values({ id: 'other-staff-refund', tenantId: 'other', orderId: 'other-refunded', paymentIntentId: 'payment-other', amountCents: 30, currency: 'PLN', kind: 'amount', requestKey: 'other-staff-refund', idempotencyKey: 'other-staff-refund', status: 'succeeded', providerRefundId: 'provider-other-staff', requestedByUserId: 'staff', requestedByEmail: 'staff@example.org', createdAt: '2026-12-10T12:00:00.000Z', updatedAt: '2026-12-10T12:00:00.000Z' });
    await database.db.insert(orderRefundJobs).values({ id: 'other-refund-job', tenantId: 'other', orderId: 'other-refunded', paymentIntentId: 'payment-other', amountCents: 20, currency: 'PLN', reason: 'out_of_stock', idempotencyKey: 'other-refund-job', status: 'succeeded', providerRefundId: 'provider-other-job', createdAt: '2026-12-10T13:00:00.000Z', updatedAt: '2026-12-10T13:00:00.000Z' });
    expect(await summarize('2026-12-10', '2026-12-10')).toMatchObject({ ok: true, value: { orderIds: [], details: [], refundsToReconcile: [], totals: { grossCents: 0 } } });
    expect(await summarize('2026-12-10', '2026-12-10', { ...identity, tenantId: 'other' })).toMatchObject({ ok: true, value: {
      orderIds: ['other-refunded'],
      totals: { grossCents: -50 },
      refundsToReconcile: [{ orderId: 'other-refunded', recordedRefundCents: 50, unrecordedRefundCents: null, reason: 'provider_refunds_unverified' }],
    } });
    const september = await summarize();
    if (!september.ok) throw new Error('Summary failed');
    expect(september.value.refundsToReconcile).toEqual([expect.objectContaining({ orderId: 'partial', recordedRefundCents: 50, reason: 'provider_refunds_unverified' })]);
  });
  it('includes both calendar endpoints at summer midnight and uses winter offset', async () => {
    const result = await summarize();
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.orders).toContainEqual(expect.objectContaining({ id: 'start', date: '2026-09-01' }));
    expect(result.value.orders).toContainEqual(expect.objectContaining({ id: 'end', date: '2026-09-30' }));
    expect(await summarize('2026-12-01', '2026-12-01')).toMatchObject({ ok: true, value: { orderIds: ['winter-start'] } });
  });
  it('selects by paidAt and finds earlier sales through observed refund dates', async () => {
    await database.db.insert(orders).values([
      order('payment-period', { createdAt: '2026-10-15T12:00:00.000Z', paidAt: '2026-11-15T23:00:00.000Z', invoiceRequested: false }),
      order('invoice-request-period', { createdAt: '2026-11-16T12:00:00.000Z', invoiceRequested: true }),
      order('created-not-paid-period', { createdAt: '2026-11-16T12:00:00.000Z', paidAt: '2026-10-15T12:00:00.000Z' }),
    ]);
    expect(await summarize('2026-11-16', '2026-11-16')).toMatchObject({ ok: true, value: { orderIds: ['payment-period'], details: [expect.objectContaining({ paidDate: '2026-11-16', paidDateSource: 'paidAt' })] } });
    await database.db.insert(orderStaffRefunds).values([
      { id: 'later-observed', tenantId: 'workspace', orderId: 'payment-period', paymentIntentId: 'payment', amountCents: 50, currency: 'PLN', kind: 'amount', requestKey: 'later-observed', idempotencyKey: 'later-observed', status: 'submitted', providerRefundId: 'provider-later', requestedByUserId: 'staff', requestedByEmail: 'staff@example.org', createdAt: '2026-11-16T23:00:00.000Z', updatedAt: '2026-11-16T23:00:00.000Z' },
      { id: 'later-failed', tenantId: 'workspace', orderId: 'payment-period', paymentIntentId: 'payment', amountCents: 55, currency: 'PLN', kind: 'amount', requestKey: 'later-failed', idempotencyKey: 'later-failed', status: 'failed', providerRefundId: 'provider-failed', requestedByUserId: 'staff', requestedByEmail: 'staff@example.org', createdAt: '2026-11-17T12:00:00.000Z', updatedAt: '2026-11-17T12:00:00.000Z' },
    ]);
    expect(await summarize('2026-11-17', '2026-11-17')).toMatchObject({ ok: true, value: { orderIds: ['payment-period'], details: [expect.objectContaining({ kind: 'refund', refundDate: '2026-11-17', grossCents: -50 })], totals: { grossCents: -50 } } });
  });

  it('exports rows in sale order when a failed order is paid after a later order', async () => {
    await database.db.insert(orders).values([
      order('failed-then-paid', { createdAt: '2027-01-05T10:00:00.000Z', paidAt: '2027-01-20T10:00:00.000Z' }),
      order('created-later-paid-earlier', { createdAt: '2027-01-10T10:00:00.000Z', paidAt: '2027-01-10T10:05:00.000Z' }),
    ]);
    const result = await summarize('2027-01-01', '2027-01-31');
    if (!result.ok) throw new Error('Summary failed');
    const exportedOrderNumbers = consumerSalesToCsv(result.value).split('\n')
      .filter((exportedRow) => exportedRow.startsWith('"details","') && !exportedRow.startsWith('"details","order_number"'))
      .map((exportedRow) => exportedRow.split(',')[1]);
    expect(exportedOrderNumbers).toEqual(['"created-later-paid-earlier"', '"failed-then-paid"']);
  });

  it('changes the past-period summary when an invoice is issued later', async () => {
    await database.db.insert(invoices).values({ id: 'later-invoice', tenantId: 'workspace', orderId: 'absent', status: 'issued', provider: 'ifirma', createdAt: '2026-10-09T12:00:00.000Z' });
    const result = await summarize();
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.orderIds).not.toContain('absent');
  });
});

describe('stored cross-border VAT decisions in the consumer sales selection', () => {
  it('reports orders with a non-domestic or manual stored decision separately instead of as domestic consumer sales', async () => {
    const july = '2026-07-10T12:00:00.000Z';
    await database.db.insert(orders).values([order('domestic-decision', { createdAt: july }), order('oss-decision', { currency: 'EUR', createdAt: july }), order('manual-decision', { createdAt: july }), order('undecided', { createdAt: july })]);
    await database.db.insert(orderVatDecisions).values([
      { orderId: 'domestic-decision', domestic: true, status: 'decided' as const },
      { orderId: 'oss-decision', domestic: false, status: 'decided' as const },
      { orderId: 'manual-decision', domestic: false, status: 'manual' as const },
    ].map((row) => ({ ...row, tenantId: 'workspace', mode: 'live' as const, taxYear: 2026, decidedAt: july, thresholdNetPlnCents: 100, thresholdExceeded: false, businessBuyer: false, decision: {} })));
    const summary = await summarize('2026-07-01', '2026-07-31');
    expect(summary).toMatchObject({ ok: true, value: { orderIds: ['domestic-decision', 'undecided'], crossBorderOrders: [expect.objectContaining({ orderId: 'manual-decision', currency: 'PLN', grossCents: 105 }), expect.objectContaining({ orderId: 'oss-decision', currency: 'EUR', grossCents: 105 })], totals: { orderCount: 2, grossCents: 210 } } });
  });

  it('keeps a refunded cross-border order in its own section in the sale period and in a period holding only the refund', async () => {
    const paidAt = '2026-03-10T12:00:00.000Z';
    const refundedAt = '2026-04-05T12:00:00.000Z';
    await database.db.insert(orders).values(order('abroad-refunded', { status: 'refunded', currency: 'EUR', createdAt: paidAt, paidAt }));
    await database.db.insert(orderStaffRefunds).values({ id: 'abroad-refund', tenantId: 'workspace', orderId: 'abroad-refunded', paymentIntentId: 'payment-abroad', amountCents: 105, currency: 'EUR', kind: 'amount', requestKey: 'abroad-refund', idempotencyKey: 'abroad-refund', status: 'succeeded', providerRefundId: 'provider-abroad', requestedByUserId: 'staff', requestedByEmail: 'staff@example.org', createdAt: refundedAt, updatedAt: refundedAt });
    await database.db.insert(orderVatDecisions).values({ orderId: 'abroad-refunded', tenantId: 'workspace', mode: 'live', status: 'decided', taxYear: 2026, decidedAt: paidAt, thresholdNetPlnCents: 100, thresholdExceeded: false, domestic: false, businessBuyer: false, decision: {} });
    const emptyElsewhere = { orderIds: [], details: [], foreignOrders: [], ordersNeedingManualHandling: [], refundsToReconcile: [], totals: { grossCents: 0 } };
    expect(await summarize('2026-03-01', '2026-03-31')).toMatchObject({ ok: true, value: { ...emptyElsewhere, crossBorderOrders: [{ orderId: 'abroad-refunded', paidDate: '2026-03-10', status: 'refunded', currency: 'EUR', grossCents: 105 }] } });
    expect(await summarize('2026-04-01', '2026-04-30')).toMatchObject({ ok: true, value: { ...emptyElsewhere, crossBorderOrders: [{ orderId: 'abroad-refunded', paidDate: '2026-03-10', status: 'refunded', currency: 'EUR', grossCents: -105 }] } });
  });
});

describe('consumer sales selection with decisions made by the decision code', () => {
  it('lists a sale to a business confirmed in VIES as excluded although its goods are taxed in Poland', async () => {
    const paidAt = '2026-06-10T12:00:00.000Z';
    const euBusiness = order('eu-business', {
      createdAt: paidAt, paidAt, providerObjectIds: { paymentIntent: 'pi_eu_business' },
      billing: { nip: null, companyName: 'Example GmbH', euVatId: 'DE123456789', address: 'Beispielstrasse 1', postalCode: '10115', city: 'Berlin', country: 'DE' },
      lines: [{ ...line, productType: 'physical', grossCents: 105 }],
      shipping: { rateId: 'courier', label: 'Courier', amountCents: 0, vatRatePercent: 5, carrier: 'other', pickupPoint: null, phone: null, address: { name: 'Example GmbH', line1: 'Beispielstrasse 1', line2: null, postalCode: '10115', city: 'Berlin', country: 'DE' } },
    });
    await database.db.insert(orders).values(euBusiness);
    const decided = await decideStoredOrderVat({
      tenantId: 'workspace', order: euBusiness, settings: { ...CROSS_BORDER_VAT_DISABLED, enabled: true }, workspaceVat: { kind: 'rate', percent: 5 }, sellerVatExempt: false, requesterNip: '5555555555',
    }, {
      decisions: createOrderVatDecisionRepository(database.db),
      exchangeRates: { midRateBefore: async () => { throw new Error('No exchange rate expected'); } },
      vies: { checkVatNumber: async ({ prefix, number }) => ({ status: 'valid', countryCode: prefix, vatNumber: number, name: 'Example GmbH', requestIdentifier: 'WAPI1', requestDate: paidAt, checkedAt: paidAt }) },
      paymentCountry: { cardCountry: async () => 'DE' },
      clock: { nowIso: () => paidAt },
    });
    expect(decided).toMatchObject({ ok: true, value: { status: 'decided', lines: [{ row: 'B3', treatment: { kind: 'domestic' } }] } });

    expect(await summarize('2026-06-01', '2026-06-30')).toMatchObject({ ok: true, value: { orderIds: [], crossBorderOrders: [expect.objectContaining({ orderId: 'eu-business', status: 'paid', grossCents: 105 })] } });
  });

  it('reads the domestic and the excluded sales from one snapshot while a decision is stored in between', async () => {
    const august = '2026-08-12T12:00:00.000Z';
    await database.db.insert(orders).values(order('raced', { createdAt: august }));
    const pool = new pg.Pool({ connectionString: database.url });
    const query = pool.query.bind(pool);
    let reads = 0;
    Object.assign(pool, {
      query: async (...args: unknown[]) => {
        const result: unknown = await Reflect.apply(query, pool, args);
        reads += 1;
        if (reads === 1) {
          await createOrderVatDecisionRepository(database.db).decide('workspace', { orderId: 'raced', mode: 'live', taxYear: 2026, taxPointDate: '2026-08-12' }, () => ok(orderVatDecisionFor('raced', august)));
        }
        return result;
      },
    });
    try {
      const racing = drizzle(pool, { schema: dbSchema });
      const result = await summarizeUninvoicedConsumerSales({ identity }, { from: '2026-08-12', to: '2026-08-12' }, { consumerSales: createConsumerSalesRepository(racing) });
      if (!result.ok) throw new Error('Summary failed');
      expect([...result.value.orderIds, ...result.value.crossBorderOrders.map((item) => item.orderId)]).toEqual(['raced']);
    } finally {
      await pool.end();
    }
  });
});
