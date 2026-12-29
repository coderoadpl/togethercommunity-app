import { describe, expect, it } from 'vitest';

import {
  INVOICE_BILLING_DETAILS_INCOMPLETE,
  appError,
  err,
  exchangeRateUnavailable,
  integrationUnavailable,
  ok,
  renderFa3Invoice,
  validation,
  type Invoice,
  type InvoiceEvent,
  type InvoicePosition,
  type OrderListItem,
  type TenantSettings,
} from '#core/domain/index.js';

import type { AutoInvoiceJob } from '../ports.js';
import { createAutoInvoiceJobFake } from '../testing/auto-invoice-job-fake.js';
import type { InvoiceDeps } from './invoices.js';
import {
  autoIssueOnPayment,
  correctInvoiceBilling,
  downloadInvoice,
  downloadInvoiceUpo,
  downloadMemberInvoice,
  issueAutoInvoiceOnPayment,
  previewKsefInvoice,
  refreshInvoiceStatus,
  requestInvoice,
  sendInvoice,
  testIfirmaConnection,
  testKsefConnection,
} from './invoices.js';
import { dispatchAutoInvoiceJobs } from './dispatch-auto-invoice-jobs.js';
import { updateTenantSettings } from './tenant-settings.js';
import { inMemoryChangeSettings } from '../testing/tenant-settings-fake.js';
import { workspaceInvoicingConfigReader } from '../testing/payment-source-fake.js';
import { createOrderVatDecisionsFake } from '../testing/order-vat-decisions-fake.js';

const now = '2026-07-27T10:00:00.000Z';
const billing = {
  nip: '5555555555',
  companyName: 'Acme sp. z o.o.',
  address: 'Prosta 1',
  postalCode: '00-001',
  city: 'Warszawa',
  country: 'PL',
};

const order = (billingSnapshot: OrderListItem['billing'] = billing): OrderListItem => ({
  mode: 'live',
  id: 'order-1',
  tenantId: 'tenant-1',
  memberId: 'member-1',
  productId: 'product-1',
  priceId: null,
  kind: 'one_time',
  status: 'paid',
  amountCents: 7900,
  currency: 'PLN',
  provider: 'stripe',
  providerObjectIds: {},
  couponId: null,
  discountCents: 0,
  billing: billingSnapshot,
  createdAt: now,
  memberEmail: 'buyer@example.com',
  memberName: 'Buyer',
  productTitle: 'Course',
  couponCode: null,
});

const harness = (options: {
  auto?: boolean;
  submissionMode?: 'automatic' | 'manual';
  scope?: 'b2b_only' | 'all';
  fail?: boolean;
  failAfterCreate?: boolean;
  uncertainFailure?: boolean;
  providerValidationFailure?: boolean;
  provider?: 'ifirma' | 'ksef' | null;
  nowIso?: string;
} = {}) => {
  const invoices: Invoice[] = [];
  const events: InvoiceEvent[] = [];
  let calls = 0;
  let issuedBilling: OrderListItem['billing'];
  let issuedPositions: InvoicePosition[] | undefined;
  let allocationCount = 0;
  let allocatedYear: number | null = null;
  let frozenXml: string | null = null;
  let testedConfig: { invoiceApiKey: string; username: string } | null = null;
  let testedKsefCredentials: { tenantId: string; token: string; contextNip: string } | null = null;
  let ids = 0;
  const deps: InvoiceDeps = {
    invoices: {
      findById: async (_tenantId, id) => invoices.find((invoice) => invoice.id === id) ?? null,
      findCurrentByOrder: async (_tenantId, orderId) =>
        invoices.find((invoice) => invoice.orderId === orderId) ?? null,
      findLatestRequestedEvent: async (_tenantId, invoiceId) =>
        [...events].reverse().find((event) =>
          event.invoiceId === invoiceId && event.type === 'requested') ?? null,
      create: async (_tenantId, invoice, event) => {
        if (invoices.some((item) => item.orderId === invoice.orderId && item.status !== 'failed')) {
          return false;
        }
        invoices.push(invoice);
        events.push(event);
        return true;
      },
      claimRetry: async (_tenantId, invoice, event) => {
        const index = invoices.findIndex((item) => item.id === invoice.id && item.status === 'failed');
        if (index < 0) return false;
        invoices[index] = invoice;
        events.push(event);
        return true;
      },
      update: async (_tenantId, invoice, event) => {
        const index = invoices.findIndex((item) => item.id === invoice.id);
        if (index < 0) return null;
        invoices[index] = invoice;
        events.push(event);
        return invoice;
      },
      appendEvent: async (_tenantId, event) => {
        events.push(event);
      },
      createFrozenKsef: async (_tenantId, invoice, event, artifact) => {
        const index = invoices.findIndex((item) => item.id === invoice.id);
        if (index < 0) invoices.push(invoice);
        else invoices[index] = invoice;
        events.push(event);
        frozenXml = artifact.content;
        return true;
      },
      checkpointKsef: async (_tenantId, invoice) => invoice,
    },
    invoicing: {
      issueInvoice: async ({
        billing,
        positions,
        providerInvoiceId,
        onProviderInvoiceCreateUncertain,
        onProviderInvoiceCreated,
      }) => {
        calls += 1;
        issuedBilling = billing;
        issuedPositions = positions;
        if (options.uncertainFailure === true) {
          await onProviderInvoiceCreateUncertain();
          return err(integrationUnavailable('connection lost'));
        }
        if (options.providerValidationFailure === true) return err(validation('Provider rejected the invoice'));
        if (providerInvoiceId === null && options.failAfterCreate === true) {
          await onProviderInvoiceCreated('provider-1');
          return err(integrationUnavailable('read-back offline'));
        }
        return options.fail
          ? err(integrationUnavailable('offline'))
          : ok({
              providerInvoiceId: providerInvoiceId ?? 'provider-1',
              invoiceNumber: 'FV/1',
              status: 'issued',
            });
      },
      getInvoiceStatus: async () => ok('issued'),
      downloadInvoice: async () => ok({
        content: new TextEncoder().encode('%PDF-1.7'),
        contentType: 'application/pdf',
      }),
      testConnection: async ({ config }) => {
        testedConfig = config;
        return ok({ diagnostic: 'iFirma accepted the credentials.' });
      },
    },
    orderDetails: { findById: async () => order() },
    tenants: {
      findById: async () => null,
      findBySlug: async () => null,
      findSole: async () => null,
      hasAny: async () => false,
      findSettings: async () => ({
        name: 'Acme',
        socialLinks: [],
        signInNotice: { enabled: false, text: '' },
        billingPortalUrl: null,
        bunnyStreamLibraryId: null,
        bunnyStreamCdnHostname: null,
        logoUrl: null,
        logoDarkUrl: null,
        accentColor: null,
        accentLight: null,
        faviconUrl: null,
        ogTitle: null,
        ogDescription: null,
        ogImageUrl: null,
        supportEmail: null,
        supportUrl: null,
        termsUrl: null,
        privacyUrl: null,
        defaultHomeSpaceId: null,
        ksefSubmissionMode: options.submissionMode ?? 'automatic',
        autoIssueInvoices: options.auto ?? false,
        autoIssueInvoiceScope: options.scope ?? 'b2b_only',
        invoiceVatRatePercent: 23,
        invoicingProvider: options.provider === undefined ? 'ifirma' : options.provider,
        invoiceSellerName: 'Together sp. z o.o.',
        invoiceSellerAddress: 'Prosta 1, 00-001 Warszawa',
      }),
      changeSettings: async () => null,
      createTenantWithOwnerGrant: async () => {
        throw new Error('unused');
      },
    },
    tenantSecrets: {
      listByTenant: async () => [],
      findByKey: async (_tenantId, key) => ({
        id: key,
        tenantId: 'tenant-1',
        key,
        ciphertext: key === 'ifirma.invoiceApiKey'
          ? 'key'
          : key === 'ifirma.username'
            ? 'owner@example.com'
            : key === 'ksef.token' || key === 'ksef.test.token'
              ? 'ksef-token'
              : key === 'ksef.contextNip' || key === 'ksef.test.contextNip'
                ? '5555555555'
                : 'owner@example.com',
        iv: 'iv',
        authTag: 'tag',
        maskedPreview: '••••',
        updatedAt: now,
      }),
      upsert: async (_tenantId, secret) => secret,
      upsertMany: async (_tenantId, secrets) => [...secrets],
      delete: async () => false,
    },
    secretCrypto: {
      encrypt: (plaintext) => ({ ciphertext: plaintext, iv: 'iv', authTag: 'tag' }),
      decrypt: (secret) => ok(secret.ciphertext),
    },
    configSources: {
      readInvoicing: (tenantId) => workspaceInvoicingConfigReader({
        tenants: { findSettings: (id) => deps.tenants.findSettings(id) },
        tenantSecrets: { findByKey: (id, key) => deps.tenantSecrets.findByKey(id, key) },
      }).readInvoicing(tenantId),
    },
    ids: { nextId: () => `id-${++ids}` },
    clock: { nowIso: () => options.nowIso ?? now },
    crossBorder: null,
    ksef: {
      environment: 'test',
      credentials: {
        resolve: async (_tenantId, mode = 'live') => ok({
          tenantId: 'tenant-1',
          credentialSlot: mode,
          token: 'ksef-token',
          contextNip: '5555555555',
        }),
      },
      numbers: {
        allocate: async (_tenantId, input) => {
          allocationCount += 1;
          allocatedYear = input.year;
          return ok({ p2: `FV/${String(input.year)}/000001`, sequence: 1 });
        },
      },
      artifacts: {
        findByKey: async () => null,
        store: async () => true,
      },
      hash: {
        sha256: () => 'a'.repeat(64),
      },
      validator: {
        validate: async () => ok(undefined),
      },
      client: {
        validateCredentials: async ({ credentials }) => {
          testedKsefCredentials = credentials;
          return ok({ diagnostic: 'KSeF accepted the token for this NIP context.' });
        },
        openSession: async () => ok({ sessionReference: 'session-1' }),
        submitInvoice: async () => ok({ invoiceReference: 'invoice-reference-1' }),
        listSessionInvoices: async () => ok([]),
        getInvoiceStatus: async () => ok({
          code: 150,
          description: 'Processing',
          details: [],
          extensions: {},
          ksefNumber: null,
          acquisitionAt: null,
          invoicingAt: null,
          permanentStorageAt: null,
        }),
        downloadUpo: async () => ok('<upo/>'),
        verifyDuplicateOriginal: async () => ok(false),
        closeSession: async () => ok(undefined),
      },
    },
  };
  let saved: OrderListItem['billingCorrection'];
  deps.invoices.withInvoiceOrderLock = async (tenantId, orderId, work) => {
    if (deps.ksef === undefined) throw new Error('KSeF test dependencies missing');
    const detail = await deps.orderDetails.findById(tenantId, orderId);
    return work({
      order: detail === null || detail.tenantId !== tenantId || detail.id !== orderId ? null : { ...detail, billingCorrection: saved ?? detail.billingCorrection },
      invoices: deps.invoices,
      numbers: deps.ksef.numbers,
      listInvoiceRecords: async () => invoices.filter((invoice) => invoice.orderId === orderId && invoice.tenantId === tenantId),
      writeBillingCorrection: async (_tenantId, correction) => { saved = correction; },
    });
  };
  return {
    allocationCount: () => allocationCount,
    deps,
    invoices,
    events,
    calls: () => calls,
    issuedBilling: () => issuedBilling,
    issuedPositions: () => issuedPositions,
    allocatedYear: () => allocatedYear,
    frozenXml: () => frozenXml,
    testedConfig: () => testedConfig,
    testedKsefCredentials: () => testedKsefCredentials,
  };
};

const ctx = {
  identity: {
    userId: 'user-1',
    email: 'owner@example.com',
    name: 'Owner',
    emailVerified: true,
    tenantAccess: 'staff' as const,
    tenantId: 'tenant-1',
    tenantSlug: 'acme',
    tenantName: 'Acme',
    staffRole: 'owner' as const,
    memberId: null,
    image: null,
    memberDisplayName: null,
    memberBannedAt: null,
    memberDmOptOutAt: null,
    memberLanguage: null,
    memberVideoAutoplay: false,
  },
};

describe('previewKsefInvoice', () => {
  it('refuses a non-PLN order ledger before freezing or issuing a KSeF invoice', async () => {
    const h = harness({ provider: 'ksef' });
    h.deps.orderDetails.findById = async () => ({ ...order(), currency: 'EUR' });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toEqual(err(validation('KSeF invoices require an order ledger amount in PLN')));
    expect(h.invoices).toEqual([]);
    expect(h.events).toEqual([]);
    expect(h.frozenXml()).toBeNull();
  });

  it('preserves the first 20 nonempty XSD diagnostics and limits each to 300 characters', async () => {
    const { deps } = harness({ provider: 'ksef' });
    if (deps.ksef === undefined) throw new Error('Expected KSeF test dependencies');
    const lines = Array.from({ length: 25 }, (_, index) => `Diagnostic ${String(index + 1)}: ${'x'.repeat(300)}`);
    const result = await previewKsefInvoice(ctx, 'order-1', {
      ...deps,
      invoices: { listInvoiceRecordsByOrder: async () => [] },
      ksef: {
        ...deps.ksef,
        validator: { validate: async () => err(validation('Invalid invoice', lines.join('\r\n \r\n'))) },
      },
    });
    expect(result).toMatchObject({
      ok: true,
      value: { xsdValid: false, xsdErrors: lines.slice(0, 20).map((line) => line.slice(0, 300)) },
    });
  });
});

describe('correctInvoiceBilling', () => {
  const incomplete = { ...billing, companyName: '', address: '' };

  it.each(['ifirma', 'ksef'] as const)('issues using the correction read under the %s claim lock', async (provider) => {
    const h = harness({ provider });
    h.deps.orderDetails.findById = async () => order(incomplete);
    expect(await correctInvoiceBilling(ctx, 'order-1', billing, h.deps)).toEqual(ok(null));
    expect(h.invoices).toHaveLength(0);
    expect(h.calls()).toBe(0);
    expect(h.allocationCount()).toBe(0);
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    if (provider === 'ifirma') expect(h.issuedBilling()).toEqual(billing);
    else expect(h.frozenXml()).toContain(billing.address);
  });

  it('corrects the same failed iFirma record and issues it using the saved billing', async () => {
    const h = harness();
    h.deps.orderDetails.findById = async () => order(incomplete);

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toEqual(
      err(validation('Invoicing requires complete billing details and a Polish billing address')),
    );
    expect(h.invoices).toMatchObject([{
      status: 'failed', error: INVOICE_BILLING_DETAILS_INCOMPLETE, providerInvoiceId: null, invoiceNumber: null,
    }]);
    expect(h.calls()).toBe(0);
    expect(h.events.filter((event) => event.type === 'failed')).toMatchObject([{
      error: 'validation', meta: { message: 'Invoicing requires complete billing details and a Polish billing address' },
    }]);
    const id = h.invoices[0]?.id;

    expect(await correctInvoiceBilling(ctx, 'order-1', billing, h.deps)).toEqual(ok(null));
    const lock = h.deps.invoices.withInvoiceOrderLock;
    if (lock === undefined) throw new Error('Expected invoice order locking');
    expect(await lock('tenant-1', 'order-1', async ({ order }) => ok(order?.billingCorrection))).toEqual(ok(billing));
    expect(h.events.at(-1)).toMatchObject({ type: 'billing_corrected', invoiceId: id });
    expect(h.calls()).toBe(0);

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true, value: { id, status: 'issued' } });
    expect(h.calls()).toBe(1);
    expect(h.issuedBilling()).toEqual(billing);
    expect(h.invoices).toMatchObject([{ id, status: 'issued', error: null }]);
  });

  it('marks a legacy iFirma validation failure as incomplete billing without contacting iFirma', async () => {
    const h = harness();
    const detail = order(incomplete);
    h.deps.orderDetails.findById = async () => detail;
    const legacy: Invoice = {
      id: 'legacy-invoice', tenantId: detail.tenantId, orderId: detail.id, provider: 'ifirma', status: 'failed',
      providerInvoiceId: null, invoiceNumber: null, pdfUrl: null, error: 'validation', issuedAt: null, createdAt: now,
    };
    h.invoices.push(legacy);
    h.events.push({
      id: 'legacy-request', tenantId: detail.tenantId, orderId: detail.id, invoiceId: legacy.id,
      type: 'requested', error: null, meta: { vat: { kind: 'rate', percent: 23 } }, occurredAt: now,
    });

    expect(await requestInvoice(ctx, detail.id, h.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.invoices).toEqual([{ ...legacy, error: INVOICE_BILLING_DETAILS_INCOMPLETE }]);
    expect(h.calls()).toBe(0);
  });

  it.each([
    { options: { providerValidationFailure: true }, error: 'validation', code: 'validation' },
    { options: { uncertainFailure: true }, error: 'provider_create_uncertain', code: 'integration_unavailable' },
  ] as const)('refuses a correction after a provider failure stored as $error', async ({ options, error, code }) => {
    const h = harness(options);
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code } });
    expect(h.calls()).toBe(1);
    expect(h.invoices).toMatchObject([{ status: 'failed', error, providerInvoiceId: null, invoiceNumber: null }]);

    expect(await correctInvoiceBilling(ctx, 'order-1', { ...billing, address: 'Second Street 2' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', message: 'Billing details cannot be changed after an invoice has been created' } });
    const lock = h.deps.invoices.withInvoiceOrderLock;
    if (lock === undefined) throw new Error('Expected invoice order locking');
    expect(await lock('tenant-1', 'order-1', async ({ order }) => ok(order?.billingCorrection))).toEqual(ok(undefined));
    expect(h.events.filter((event) => event.type === 'billing_corrected')).toEqual([]);
  });

  it('rejects an invalid address from an internal caller without storing or auditing it', async () => {
    const h = harness();
    h.deps.orderDetails.findById = async () => order(incomplete);
    expect(await correctInvoiceBilling(ctx, 'order-1', { ...billing, address: ' ' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.events).toEqual([]);
    const lock = h.deps.invoices.withInvoiceOrderLock;
    if (lock === undefined) throw new Error('Expected invoice order locking');
    expect(await lock('tenant-1', 'order-1', async ({ order }) => ok(order?.billingCorrection))).toEqual(ok(undefined));
  });

  it('audits replacements without duplicating personal values', async () => {
    const h = harness();
    h.deps.orderDetails.findById = async () => order(incomplete);
    const replacement = { ...billing, address: 'Second Street 2' };
    expect(await correctInvoiceBilling(ctx, 'order-1', billing, h.deps)).toEqual(ok(null));
    expect(await correctInvoiceBilling(ctx, 'order-1', replacement, h.deps)).toEqual(ok(null));
    expect(h.events).toEqual([
      expect.objectContaining({ type: 'billing_corrected', orderId: 'order-1', tenantId: 'tenant-1', invoiceId: null, occurredAt: now, meta: {
        actorId: 'user-1', before: { source: 'checkout', populatedFields: ['postalCode', 'city', 'country'] },
        after: { source: 'staff', populatedFields: ['companyName', 'address', 'postalCode', 'city', 'country'] }, changedFields: ['companyName', 'address'],
      } }),
      expect.objectContaining({ type: 'billing_corrected', meta: {
        actorId: 'user-1', before: { source: 'staff', populatedFields: ['companyName', 'address', 'postalCode', 'city', 'country'] },
        after: { source: 'staff', populatedFields: ['companyName', 'address', 'postalCode', 'city', 'country'] }, changedFields: ['address'],
      } }),
    ]);
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    expect(h.issuedBilling()).toEqual(replacement);
  });

  it('allows updating the sole held invoice and freezes corrected data only when sent', async () => {
    const h = harness({ provider: 'ksef', submissionMode: 'manual' });
    const held = await requestInvoice(ctx, 'order-1', h.deps);
    expect(held).toMatchObject({ ok: true, value: { ksef: { state: 'held', ksefNumber: null, xmlArtifactKey: null } } });
    h.deps.orderDetails.findById = async () => order(incomplete);
    expect(await correctInvoiceBilling(ctx, 'order-1', billing, h.deps)).toEqual(ok(null));
    expect(h.frozenXml()).toBeNull();
    expect(await sendInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true, value: { ksef: { state: 'queued' } } });
    const xml = h.frozenXml();
    expect(xml).toContain(billing.address);
    expect(await correctInvoiceBilling(ctx, 'order-1', { ...billing, address: 'Never Printed' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.frozenXml()).toBe(xml);
    expect(h.events.filter((event) => event.type === 'billing_corrected')).toHaveLength(1);
  });
});

describe('requestInvoice', () => {
  it.each(['ifirma', 'ksef'] as const)('uses the recorded per-unit line discount in mixed-rate %s positions', async (provider) => {
    const h = harness({ provider });
    h.deps.orderDetails.findById = async () => ({ ...order(), amountCents: 8000, discountCents: 3000, lines: [
      { productId: 'p1', name: 'Eligible item', productType: 'physical', quantity: 3, grossCents: 7500, discountCents: 3000, netCents: 6944, vatCents: 556, vatRate: 8, vatExemptionBasis: null, issuedCount: 0 },
      { productId: 'p2', name: 'Other item', productType: 'course', grossCents: 3500, netCents: 2846, vatCents: 654, vatRate: 23, vatExemptionBasis: null, issuedCount: null },
    ] });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    const expected = [
      { name: 'Eligible item', quantity: 3, grossCents: 4500, netCents: 4167, vatCents: 333, vat: { kind: 'rate', percent: 8 } },
      { name: 'Other item', grossCents: 3500, netCents: 2846, vatCents: 654, vat: { kind: 'rate', percent: 23 } },
    ];
    expect(h.events.find((event) => event.type === (provider === 'ksef' ? 'frozen' : 'requested'))?.meta.positions).toEqual(expected);
    if (provider === 'ksef') expect(h.frozenXml()).toContain('<P_15>80.00</P_15>');
    else expect(h.issuedPositions()).toEqual(expected);
  });

  it.each(['ifirma', 'ksef'] as const)('freezes mixed-rate discounted positions for %s', async (provider) => {
    const h = harness({ provider });
    h.deps.orderDetails.findById = async () => ({ ...order(), amountCents: 20519, discountCents: 2281, lines: [
      { productId: 'p1', name: 'Printed material', productType: 'physical', grossCents: 10500, netCents: 10000, vatCents: 500, vatRate: 5, vatExemptionBasis: null, issuedCount: 0 },
      { productId: 'p2', name: 'Download', productType: 'digital_download', grossCents: 12300, netCents: 10000, vatCents: 2300, vatRate: 23, vatExemptionBasis: null, issuedCount: null },
    ] });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    const snapshot = h.events.find((event) => event.type === (provider === 'ksef' ? 'frozen' : 'requested'));
    expect(snapshot?.meta.positions).toEqual([
      { name: 'Printed material', grossCents: 9450, netCents: 9000, vatCents: 450, vat: { kind: 'rate', percent: 5 } },
      { name: 'Download', grossCents: 11069, netCents: 8999, vatCents: 2070, vat: { kind: 'rate', percent: 23 } },
    ]);
    if (provider === 'ksef') {
      expect(h.frozenXml()).toContain('<P_15>205.19</P_15>');
      expect(h.frozenXml()).not.toContain('<P_6>');
    }
  });

  it.each(['ifirma', 'ksef'] as const)('invoices the shipping fee as its own %s position at its own VAT rate and face value', async (provider) => {
    const h = harness({ provider });
    h.deps.orderDetails.findById = async () => ({ ...order(), amountCents: 10949, discountCents: 1050, lines: [
      { productId: 'p1', name: 'Printed material', productType: 'physical', grossCents: 10500, netCents: 10000, vatCents: 500, vatRate: 5, vatExemptionBasis: null, issuedCount: 0 },
      { productId: 'shipping:locker', name: 'Parcel locker', productType: 'shipping', grossCents: 1499, netCents: 1219, vatCents: 280, vatRate: 23, vatExemptionBasis: null, issuedCount: null },
    ] });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    const snapshot = h.events.find((event) => event.type === (provider === 'ksef' ? 'frozen' : 'requested'));
    expect(snapshot?.meta.positions).toEqual([
      { name: 'Printed material', grossCents: 9450, netCents: 9000, vatCents: 450, vat: { kind: 'rate', percent: 5 } },
      { name: 'Parcel locker', grossCents: 1499, netCents: 1219, vatCents: 280, vat: { kind: 'rate', percent: 23 } },
    ]);
    if (provider === 'ksef') {
      expect(h.frozenXml()).toContain('<P_15>109.49</P_15>');
      expect(h.frozenXml()).toContain('Parcel locker');
    }
  });

  it.each(['ifirma', 'ksef'] as const)('uses current Settings for an implicit single-product %s invoice requested later', async (provider) => {
    const h = harness({ provider });
    h.deps.orderDetails.findById = async () => ({
      ...order({ ...billing, nip: null }),
      lines: [{ productId: 'product-1', name: 'Course', productType: 'course', grossCents: 7900,
        netCents: 7900, vatCents: 0, vatRate: null, vatExemptionBasis: null, issuedCount: null }],
    });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    const snapshot = h.events.find((event) => event.type === (provider === 'ksef' ? 'frozen' : 'requested'));
    expect(snapshot?.meta.vat).toEqual({ kind: 'rate', percent: 23 });
    expect(snapshot?.meta.positions).toEqual([
      { name: 'Course', grossCents: 7900, netCents: 6423, vatCents: 1477, vat: { kind: 'rate', percent: 23 } },
    ]);
  });

  it.each(['ifirma', 'ksef'] as const)('rejects an invalid exemption in any %s position', async (provider) => {
    for (const basisKind of [null, 'art_43_1'] as const) {
      const h = harness({ provider });
      h.deps.orderDetails.findById = async () => ({ ...order(), lines: [
        { productId: 'p1', name: 'Taxed material', productType: 'physical', grossCents: 5000,
          netCents: 4762, vatCents: 238, vatRate: 5, vatExemptionBasis: null, issuedCount: 0 },
        { productId: 'p2', name: 'Exempt material', productType: 'course', grossCents: 2900,
          netCents: 2900, vatCents: 0, vatRate: 'exempt', vatExemptionBasis: 'art. 43 ust. 1',
          vatExemptionBasisKind: basisKind, issuedCount: null },
      ] });
      expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
        ok: false, error: { code: 'invoice_exemption_basis_missing' },
      });
      expect(h.calls()).toBe(0);
      expect(h.frozenXml()).toBeNull();
    }
  });

  it('renders the quantity and unit net of a single multi-unit line in the frozen KSeF XML', async () => {
    const h = harness({ provider: 'ksef' });
    h.deps.orderDetails.findById = async () => ({ ...order(), amountCents: 9000, lines: [
      { productId: 'p1', name: 'Poster', productType: 'physical', quantity: 3, grossCents: 9000, netCents: 7317, vatCents: 1683, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 },
    ] });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    expect(h.events.find((event) => event.type === 'frozen')?.meta.positions).toEqual([
      { name: 'Poster', quantity: 3, grossCents: 9000, netCents: 7317, vatCents: 1683, vat: { kind: 'rate', percent: 23 } },
    ]);
    expect(h.frozenXml()).toContain('<P_7>Poster</P_7><P_8A>szt.</P_8A><P_8B>3</P_8B><P_9A>24.39</P_9A><P_11>73.17</P_11><P_12>23</P_12>');
    expect(h.frozenXml()).not.toContain('<P_6>');
  });

  it('sends iFirma positions for a single multi-unit line', async () => {
    const h = harness({ provider: 'ifirma' });
    h.deps.orderDetails.findById = async () => ({ ...order(), amountCents: 9000, lines: [
      { productId: 'p1', name: 'Poster', productType: 'physical', quantity: 3, grossCents: 9000, netCents: 7317, vatCents: 1683, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 },
    ] });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    expect(h.issuedPositions()).toEqual([
      { name: 'Poster', quantity: 3, grossCents: 9000, netCents: 7317, vatCents: 1683, vat: { kind: 'rate', percent: 23 } },
    ]);
  });

  it.each(['ifirma', 'ksef'] as const)('splits a discounted multi-unit line into whole-grosz %s positions summing to the paid amount', async (provider) => {
    const h = harness({ provider });
    h.deps.orderDetails.findById = async () => ({ ...order(), amountCents: 10001, discountCents: 1999, lines: [
      { productId: 'p1', name: 'Poster', productType: 'physical', quantity: 3, grossCents: 12000, netCents: 9756, vatCents: 2244, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 },
    ] });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    const expected = [
      { name: 'Poster', quantity: 2, grossCents: 6666, netCents: 5420, vatCents: 1246, vat: { kind: 'rate', percent: 23 } },
      { name: 'Poster', grossCents: 3335, netCents: 2711, vatCents: 624, vat: { kind: 'rate', percent: 23 } },
    ];
    expect(h.events.find((event) => event.type === (provider === 'ksef' ? 'frozen' : 'requested'))?.meta.positions).toEqual(expected);
    if (provider === 'ksef') expect(h.frozenXml()).toContain('<P_15>100.01</P_15>');
    else expect(h.issuedPositions()).toEqual(expected);
  });

  it.each([
    { paidAt: '2026-07-25T22:30:00.000Z', saleDate: '2026-07-26' },
    { paidAt: null, saleDate: '2026-07-25' },
  ])('uses the Warsaw sale date $saleDate for a non-itemized KSeF invoice', async ({ paidAt, saleDate }) => {
    const h = harness({ provider: 'ksef' });
    h.deps.orderDetails.findById = async () => ({ ...order(), paidAt, createdAt: '2026-07-24T22:30:00.000Z' });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    expect(h.frozenXml()).toContain(`<P_1>2026-07-27</P_1><P_2>FV/2026/000001</P_2><P_6>${saleDate}</P_6>`);
  });

  it('preserves the complete single-product KSeF XML without a sale-date element on the issue date', async () => {
    const h = harness({ provider: 'ksef' });
    h.deps.orderDetails.findById = async () => ({ ...order(), lines: [
      { productId: 'product-1', name: 'Course', productType: 'course', grossCents: 7900,
        netCents: 6423, vatCents: 1477, vatRate: null, vatExemptionBasis: null, issuedCount: null },
    ] });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    expect(h.frozenXml()).toBe(renderFa3Invoice({
      invoiceNumber: 'FV/2026/000001', issueDate: '2026-07-27', generatedAt: now,
      seller: { nip: '5555555555', name: 'Together sp. z o.o.', addressLine: 'Prosta 1, 00-001 Warszawa' },
      buyer: { nip: billing.nip, name: billing.companyName, addressLine: `${billing.address}, ${billing.postalCode} ${billing.city}` },
      productName: 'Course', grossAmountCents: 7900, discountCents: 0, vat: { kind: 'rate', percent: 23 },
    }));
    expect(h.frozenXml()).not.toContain('<P_6>');
  });

  it('requires the declared invoice write capability', async () => {
    const h = harness();
    expect(await requestInvoice(
      { ...ctx, capabilities: ['invoice:read'] },
      'order-1',
      h.deps,
    )).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('is idempotent per order', async () => {
    const h = harness();
    expect((await requestInvoice(ctx, 'order-1', h.deps)).ok).toBe(true);
    expect((await requestInvoice(ctx, 'order-1', h.deps)).ok).toBe(true);
    expect(h.calls()).toBe(1);
    expect(h.invoices).toHaveLength(1);
  });

  it('supports a B2C order without a billing snapshot', async () => {
    const h = harness();
    h.deps.orderDetails.findById = async () => order(null);
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
  });

  it('records missing provider configuration as a failed lifecycle', async () => {
    const h = harness();
    h.deps.tenantSecrets.findByKey = async () => null;
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
      ok: false,
      error: { code: 'integration_not_configured' },
    });
    expect(h.invoices).toMatchObject([{ status: 'failed', error: 'integration_not_configured' }]);
    expect(h.events.some((event) => event.type === 'failed')).toBe(true);
  });

  it('refuses to issue while no invoicing provider is selected', async () => {
    const h = harness();
    const findSettings = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const settings = await findSettings(tenantId);
      return settings === null ? null : { ...settings, invoicingProvider: null };
    };

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
      ok: false,
      error: { code: 'integration_not_configured' },
    });
    expect(h.calls()).toBe(0);
    expect(h.invoices).toHaveLength(0);
  });

  it('persists a provider checkpoint and resumes a failed read-back without creating again', async () => {
    const h = harness({ failAfterCreate: true });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
      ok: false,
      error: { code: 'integration_unavailable' },
    });
    expect(h.invoices[0]).toMatchObject({
      status: 'failed',
      providerInvoiceId: 'provider-1',
    });
    expect(h.events.some((event) => event.type === 'provider_created')).toBe(true);

    expect((await requestInvoice(ctx, 'order-1', h.deps)).ok).toBe(true);
    expect(h.calls()).toBe(2);
    expect(h.invoices).toHaveLength(1);
    expect(h.invoices[0]).toMatchObject({ status: 'issued', providerInvoiceId: 'provider-1' });
  });

  it('fails before contacting iFirma when the VAT rate is not configured', async () => {
    const h = harness();
    const findSettings = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const settings = await findSettings(tenantId);
      return settings === null ? null : { ...settings, invoiceVatRatePercent: null };
    };
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
      ok: false,
      error: { code: 'validation' },
    });
    expect(h.calls()).toBe(0);
  });

  it.each(['ifirma', 'ksef'] as const)('refuses incomplete exemption settings for %s', async (provider) => {
    const h = harness({ provider });
    const findSettings = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const settings = await findSettings(tenantId);
      return settings === null ? null : {
        ...settings,
        invoiceVatMode: 'exempt',
        invoiceVatRatePercent: null,
        invoiceExemptionBasisKind: null,
        invoiceExemptionBasis: null,
      };
    };
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
      ok: false,
      error: { code: 'invoice_exemption_basis_missing' },
    });
    expect(h.calls()).toBe(0);
  });

  it('records the applied treatment and blocks a changed-treatment retry', async () => {
    const h = harness({ providerValidationFailure: true });
    expect((await requestInvoice(ctx, 'order-1', h.deps)).ok).toBe(false);
    expect(h.events.find((event) => event.type === 'requested')).toMatchObject({
      meta: { vat: { kind: 'rate', percent: 23 } },
    });
    const findSettings = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const settings = await findSettings(tenantId);
      return settings === null ? null : {
        ...settings,
        invoiceVatMode: 'exempt',
        invoiceVatRatePercent: null,
        invoiceExemptionBasisKind: 'art_113_1',
        invoiceExemptionBasis: 'art. 113 ust. 1',
      };
    };
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    expect(h.calls()).toBe(1);
  });

  it('retries an unchanged exempt treatment after object keys are reordered', async () => {
    const h = harness({ providerValidationFailure: true });
    const findSettings = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const current = await findSettings(tenantId);
      return current === null ? null : {
        ...current,
        invoiceVatMode: 'exempt',
        invoiceVatRatePercent: null,
        invoiceExemptionBasisKind: 'art_113_1',
        invoiceExemptionBasis: 'art. 113 ust. 1',
      };
    };
    expect((await requestInvoice(ctx, 'order-1', h.deps)).ok).toBe(false);
    const requested = h.events.find((event) => event.type === 'requested');
    if (requested !== undefined) {
      requested.meta.vat = {
        kind: 'exempt',
        basis: 'art. 113 ust. 1',
        basisKind: 'art_113_1',
      };
    }

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
      ok: false,
      error: { code: 'validation' },
    });
    expect(h.calls()).toBe(2);
  });

  it('blocks a retry when the previous request has no frozen VAT treatment', async () => {
    const h = harness({ providerValidationFailure: true });
    expect((await requestInvoice(ctx, 'order-1', h.deps)).ok).toBe(false);
    const requested = h.events.find((event) => event.type === 'requested');
    if (requested !== undefined) requested.meta = {};

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    expect(h.calls()).toBe(1);
  });

  it('blocks an automatic retry when the create outcome is unknown', async () => {
    const h = harness({ uncertainFailure: true });
    expect((await requestInvoice(ctx, 'order-1', h.deps)).ok).toBe(false);
    expect(h.invoices[0]).toMatchObject({
      status: 'failed',
      providerInvoiceId: null,
      error: 'provider_create_uncertain',
    });
    expect((await requestInvoice(ctx, 'order-1', h.deps)).ok).toBe(false);
    expect(h.calls()).toBe(1);
  });

  it('freezes and queues KSeF issuance without making a provider HTTP call', async () => {
    const h = harness({ provider: 'ksef' });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
      ok: true,
      value: {
        status: 'queued',
        provider: 'ksef',
        invoiceNumber: 'FV/2026/000001',
        ksef: {
          state: 'queued',
          xmlSha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        },
      },
    });
    expect(h.calls()).toBe(0);
    expect(h.events.at(-1)).toMatchObject({ type: 'frozen' });
  });

  it('freezes an exempt KSeF basis into the hashed XML', async () => {
    const h = harness({ provider: 'ksef' });
    const findSettings = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const settings = await findSettings(tenantId);
      return settings === null ? null : {
        ...settings,
        invoiceVatMode: 'exempt',
        invoiceVatRatePercent: null,
        invoiceExemptionBasisKind: 'art_113_1',
        invoiceExemptionBasis: 'art. 113 ust. 1 ustawy',
      };
    };
    expect((await requestInvoice(ctx, 'order-1', h.deps)).ok).toBe(true);
    expect(h.frozenXml()).toContain('<P_19A>art. 113 ust. 1 ustawy</P_19A>');
    expect(h.events.filter((event) => event.type === 'frozen')).toHaveLength(1);
  });

  it('preserves a frozen KSeF row after the tenant switches to iFirma', async () => {
    const h = harness({ provider: 'ksef' });
    await requestInvoice(ctx, 'order-1', h.deps);
    const frozen = h.invoices[0];
    if (frozen === undefined) throw new Error('Expected a frozen invoice');
    frozen.status = 'failed';
    frozen.error = 'ksef_430';
    const findSettings = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const settings = await findSettings(tenantId);
      return settings === null ? null : { ...settings, invoicingProvider: 'ifirma' };
    };

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
      ok: true,
      value: {
        id: frozen.id,
        provider: 'ksef',
        invoiceNumber: 'FV/2026/000001',
        status: 'failed',
      },
    });
    expect(h.calls()).toBe(0);
  });

  it('preserves a failed iFirma row after the tenant switches to KSeF', async () => {
    const h = harness({ fail: true });
    await requestInvoice(ctx, 'order-1', h.deps);
    const findSettings = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const settings = await findSettings(tenantId);
      return settings === null ? null : { ...settings, invoicingProvider: 'ksef' };
    };

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
      ok: true,
      value: { provider: 'ifirma', status: 'failed' },
    });
    expect(h.calls()).toBe(1);
  });

  it('keeps the captured B2C identity in the frozen FA(3)', async () => {
    const h = harness({ provider: 'ksef' });
    h.deps.orderDetails.findById = async () => order({ ...billing, nip: null });

    await requestInvoice(ctx, 'order-1', h.deps);

    expect(h.frozenXml()).toContain('<BrakID>1</BrakID>');
    expect(h.frozenXml()).toContain('<Nazwa>Acme sp. z o.o.</Nazwa>');
    expect(h.frozenXml()).toContain('<AdresL1>Prosta 1, 00-001 Warszawa</AdresL1>');
  });

  it('uses the Warsaw calendar date for P_1 and the numbering year', async () => {
    const h = harness({
      provider: 'ksef',
      nowIso: '2025-12-31T23:30:00.000Z',
    });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
      ok: true,
      value: {
        invoiceNumber: 'FV/2026/000001',
        ksef: { issueDate: '2026-01-01' },
      },
    });
    expect(h.allocatedYear()).toBe(2026);
    expect(h.frozenXml()).toContain('<P_1>2026-01-01</P_1>');
  });
});

describe('refreshInvoiceStatus', () => {
  it('persists forward transitions and ignores provider status regressions', async () => {
    const h = harness();
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    let providerStatus: 'issued' | 'delivered' | 'failed' | 'conflict' = 'delivered';
    let statusCalls = 0;
    h.deps.invoicing.getInvoiceStatus = async () => {
      statusCalls += 1;
      return ok(providerStatus);
    };

    expect(await refreshInvoiceStatus(ctx, h.invoices[0]?.id ?? '', h.deps)).toMatchObject({
      ok: true,
      value: { status: 'delivered' },
    });
    expect(h.invoices[0]).toMatchObject({ status: 'delivered' });
    expect(h.events.at(-1)).toMatchObject({
      type: 'refreshed',
      meta: { status: 'delivered' },
    });

    providerStatus = 'issued';
    expect(await refreshInvoiceStatus(ctx, h.invoices[0]?.id ?? '', h.deps)).toMatchObject({
      ok: true,
      value: { status: 'delivered' },
    });
    expect(h.invoices[0]).toMatchObject({ status: 'delivered' });
    expect(statusCalls).toBe(2);

    providerStatus = 'failed';
    expect(await refreshInvoiceStatus(ctx, h.invoices[0]?.id ?? '', h.deps)).toMatchObject({
      ok: true,
      value: { status: 'failed', error: 'provider_failed' },
    });
    expect(h.invoices[0]).toMatchObject({ status: 'failed', error: 'provider_failed' });

    providerStatus = 'conflict';
    expect(await refreshInvoiceStatus(ctx, h.invoices[0]?.id ?? '', h.deps)).toMatchObject({
      ok: true,
      value: { status: 'conflict', error: null },
    });
    expect(h.invoices[0]).toMatchObject({ status: 'conflict', error: null });
    expect(statusCalls).toBe(4);
  });
});

describe('autoIssueOnPayment', () => {
  it.each(['ifirma', 'ksef'] as const)('issues country-and-postcode-only consumer billing through %s under All orders', async (provider) => {
    const h = harness({ auto: true, scope: 'all', provider });
    const consumerBilling = { nip: null, companyName: '', address: '', postalCode: '00-001', city: '', country: 'PL' };
    const paidOrder = order(consumerBilling);
    h.deps.orderDetails.findById = async () => paidOrder;

    await autoIssueOnPayment('tenant-1', paidOrder, h.deps);

    expect(h.invoices).toMatchObject([{ provider, status: provider === 'ifirma' ? 'issued' : 'queued' }]);
    expect(h.events.filter((event) => event.type === 'failed' || event.type === 'skipped')).toEqual([]);
    if (provider === 'ifirma') {
      expect(h.issuedBilling()).toEqual(consumerBilling);
    } else {
      expect(h.frozenXml()).toContain('<BrakID>1</BrakID>');
      expect(h.frozenXml()).toContain('<Adres><KodKraju>PL</KodKraju><AdresL1>00-001</AdresL1></Adres>');
      expect(h.frozenXml()).not.toContain('<Nazwa></Nazwa>');
    }
  });

  it.each(['ifirma', 'ksef'] as const)('keeps company billing without a NIP excluded from B2B-only issuance through %s', async (provider) => {
    const h = harness({ auto: true, scope: 'b2b_only', provider });
    const paidOrder = order({ ...billing, nip: null });
    h.deps.orderDetails.findById = async () => paidOrder;

    await autoIssueOnPayment('tenant-1', paidOrder, h.deps);

    expect(h.invoices).toEqual([]);
    expect(h.calls()).toBe(0);
    expect(h.frozenXml()).toBeNull();
    expect(h.events).toMatchObject([{ type: 'skipped', meta: { reason: 'b2b_only' } }]);
  });

  it.each([
    { scope: 'b2b_only' as const, billingSnapshot: null, issued: 0, skipped: 1 },
    { scope: 'b2b_only' as const, billingSnapshot: { ...billing, nip: null }, issued: 0, skipped: 1 },
    { scope: 'b2b_only' as const, billingSnapshot: billing, issued: 1, skipped: 0 },
    { scope: 'b2b_only' as const, billingSnapshot: { ...billing, address: '', city: '', postalCode: '' }, issued: 0, skipped: 0 },
    { scope: 'all' as const, billingSnapshot: null, issued: 1, skipped: 0 },
  ])('applies the $scope scope', async ({ scope, billingSnapshot, issued, skipped }) => {
    const h = harness({ auto: true, scope });
    const paidOrder = order(billingSnapshot);
    h.deps.orderDetails.findById = async () => paidOrder;
    await autoIssueOnPayment('tenant-1', paidOrder, h.deps);
    expect(h.calls()).toBe(issued);
    expect(h.events.filter((event) => event.type === 'skipped')).toHaveLength(skipped);
  });

  it.each([
    { provider: 'ifirma' as const, billingSnapshot: { ...billing, address: '', city: '', postalCode: '' } },
    { provider: 'ksef' as const, billingSnapshot: { ...billing, address: '', city: '', postalCode: '' } },
    { provider: 'ifirma' as const, billingSnapshot: { ...billing, country: 'DE' } },
    { provider: 'ksef' as const, billingSnapshot: { ...billing, country: 'DE' } },
  ])('records unsupported B2B billing for $provider as failure rather than skipping the order', async ({ provider, billingSnapshot }) => {
    const h = harness({ auto: true, scope: 'b2b_only', provider });
    const paidOrder = order(billingSnapshot);
    h.deps.orderDetails.findById = async () => paidOrder;
    await autoIssueOnPayment('tenant-1', paidOrder, h.deps);
    expect(h.calls()).toBe(0);
    expect(h.frozenXml()).toBeNull();
    expect(h.events.filter((event) => event.type === 'failed')).toMatchObject([{ error: 'validation',
      meta: { message: 'Invoicing requires complete billing details and a Polish billing address' } }]);
    expect(h.events.filter((event) => event.type === 'skipped')).toHaveLength(0);
    if (provider === 'ifirma') expect(h.invoices).toMatchObject([{ status: 'failed', error: INVOICE_BILLING_DETAILS_INCOMPLETE }]);
  });

  it('records a skipped event when no invoicing provider is chosen', async () => {
    const h = harness({ auto: true, scope: 'all', provider: null });
    await autoIssueOnPayment('tenant-1', order(), h.deps);
    expect(h.calls()).toBe(0);
    expect(h.invoices).toEqual([]);
    expect(h.events).toMatchObject([{ type: 'skipped', meta: { reason: 'provider_unset' } }]);
  });

  it('records a failed projection without throwing', async () => {
    const h = harness({ auto: true, scope: 'all', fail: true });
    await expect(autoIssueOnPayment('tenant-1', order(), h.deps)).resolves.toBeUndefined();
    expect(h.invoices).toMatchObject([{ status: 'failed', error: 'integration_unavailable' }]);
    expect(h.events.some((event) => event.type === 'failed')).toBe(true);
  });
});

describe('dispatchAutoInvoiceJobs', () => {
  it('issues a persisted webhook job on a later scheduler tick', async () => {
    const h = harness({ auto: true, scope: 'all' });
    let claimed = false;
    const completed: string[] = [];
    const result = await dispatchAutoInvoiceJobs({
      ...h.deps,
      jobs: {
        enqueue: async () => true,
        claimDue: async () => {
          if (claimed) return null;
          claimed = true;
          return {
            id: 'job-1',
            tenantId: 'tenant-1',
            webhookEventId: 'event-1',
            orderId: 'order-1',
            status: 'running',
            attempts: 1,
            nextAttemptAt: now,
            lockedAt: now,
            lastError: null,
            createdAt: now,
          };
        },
        reschedule: async () => true,
        complete: async (_tenantId, jobId) => {
          completed.push(jobId);
          return true;
        },
      },
    });

    expect(result).toEqual({
      ok: true,
      value: { processed: true, processedCount: 1, orderId: 'order-1' },
    });
    expect(h.calls()).toBe(1);
    expect(h.invoices).toHaveLength(1);
    expect(completed).toEqual(['job-1']);
  });

  it('reschedules a job after an unexpected infrastructure rejection', async () => {
    const h = harness({ auto: true, scope: 'all' });
    h.deps.orderDetails.findById = async () => {
      throw new Error('database unavailable');
    };
    let claimed = false;
    const rescheduled: Array<{ nextAttemptAt: string; error: string }> = [];
    const result = await dispatchAutoInvoiceJobs({
      ...h.deps,
      jobs: {
        enqueue: async () => true,
        claimDue: async () => {
          if (claimed) return null;
          claimed = true;
          return {
            id: 'job-1',
            tenantId: 'tenant-1',
            webhookEventId: 'event-1',
            orderId: 'order-1',
            status: 'running',
            attempts: 1,
            nextAttemptAt: now,
            lockedAt: now,
            lastError: null,
            createdAt: now,
          };
        },
        reschedule: async (_tenantId, _jobId, _claim, input) => {
          rescheduled.push(input);
          return true;
        },
        complete: async () => true,
      },
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(rescheduled).toEqual([{
      nextAttemptAt: '2026-07-27T10:01:00.000Z',
      error: 'database unavailable',
    }]);
  });

  it.each(['ifirma', 'ksef'] as const)('reschedules a %s auto-invoice job on configuration_changed without marking it complete', async (provider) => {
    const h = harness({ auto: true, scope: 'all', provider });
    if (provider === 'ifirma') {
      const baseLock = h.deps.invoices.withInvoiceOrderLock;
      if (baseLock === undefined) throw new Error('Expected invoice order lock');
      h.deps.invoices.withInvoiceOrderLock = (tenantId, orderId, work) =>
        baseLock(tenantId, orderId, (locked) => work({
          ...locked,
          lockInvoicingSource: async () => 'configuration_changed',
        }));
    } else {
      if (h.deps.ksef === undefined) throw new Error('Expected KSeF dependencies');
      h.deps.ksef.numbers.allocate = async () =>
        err(appError('conflict', 'The invoicing configuration changed; retry the operation', { reason: 'configuration_changed' }));
    }
    let claimed = false;
    const completed: string[] = [];
    const rescheduled: Array<{ nextAttemptAt: string; error: string }> = [];
    const result = await dispatchAutoInvoiceJobs({
      ...h.deps,
      jobs: {
        enqueue: async () => true,
        claimDue: async () => {
          if (claimed) return null;
          claimed = true;
          return {
            id: 'job-1',
            tenantId: 'tenant-1',
            webhookEventId: 'event-1',
            orderId: 'order-1',
            status: 'running',
            attempts: 1,
            nextAttemptAt: now,
            lockedAt: now,
            lastError: null,
            createdAt: now,
          };
        },
        reschedule: async (_tenantId, _jobId, _claim, input) => {
          rescheduled.push(input);
          return true;
        },
        complete: async (_tenantId, jobId) => {
          completed.push(jobId);
          return true;
        },
      },
    });

    expect(result).toEqual(ok({ processed: true, processedCount: 1, orderId: 'order-1' }));
    expect(completed).toEqual([]);
    expect(h.invoices).toEqual([]);
    expect(h.calls()).toBe(0);
    expect(rescheduled).toEqual([{
      nextAttemptAt: '2026-07-27T10:01:00.000Z',
      error: provider === 'ifirma'
        ? 'Invoicing configuration changed during issuance'
        : 'The invoicing configuration changed; retry the operation',
    }]);
    await expect(autoIssueOnPayment('tenant-1', order(), h.deps)).resolves.toBeUndefined();
  });

  it.each(['complete', 'retry', 'failure'] as const)('leaves a job to its later claim when the write after a %s is refused and goes on to the next job', async (ending) => {
    const h = harness({ auto: true, scope: 'all' });
    const queue = createAutoInvoiceJobFake();
    for (const [index, orderId] of ['order-lost', 'order-next'].entries()) {
      await queue.repository.enqueue('tenant-1', {
        id: `job-${orderId}`, tenantId: 'tenant-1', webhookEventId: `event-${orderId}`, orderId, status: 'queued', attempts: 0,
        nextAttemptAt: now, lockedAt: null, lastError: null, createdAt: new Date(Date.parse(now) + index).toISOString(),
      });
    }
    const afterLease = new Date(Date.parse(now) + 16 * 60_000).toISOString();
    let laterClaim: AutoInvoiceJob | null = null;
    h.deps.orderDetails.findById = async (_tenantId, orderId) => {
      if (orderId === 'order-lost' && laterClaim === null) {
        h.deps.clock.nowIso = () => afterLease;
        laterClaim = await queue.repository.claimDue(afterLease);
        if (ending === 'failure') throw new Error('database unavailable');
      }
      return { ...order(), id: orderId };
    };
    const baseLock = h.deps.invoices.withInvoiceOrderLock;
    if (baseLock === undefined) throw new Error('Expected invoice order lock');
    h.deps.invoices.withInvoiceOrderLock = (tenantId, orderId, work) =>
      baseLock(tenantId, orderId, (locked) => work(ending === 'retry' && orderId === 'order-lost'
        ? { ...locked, lockInvoicingSource: async () => 'configuration_changed' }
        : locked));
    const writes: Array<{ method: string; jobId: string; held: boolean }> = [];
    const result = await dispatchAutoInvoiceJobs({
      ...h.deps,
      jobs: {
        ...queue.repository,
        reschedule: async (tenantId, jobId, claim, input) => {
          const held = await queue.repository.reschedule(tenantId, jobId, claim, input);
          writes.push({ method: 'reschedule', jobId, held });
          return held;
        },
        complete: async (tenantId, jobId, claim) => {
          const held = await queue.repository.complete(tenantId, jobId, claim);
          writes.push({ method: 'complete', jobId, held });
          return held;
        },
      },
    });

    expect(result).toEqual(ok({ processed: true, processedCount: 1, orderId: 'order-next' }));
    expect(writes).toEqual([
      { method: ending === 'complete' ? 'complete' : 'reschedule', jobId: 'job-order-lost', held: false },
      { method: 'complete', jobId: 'job-order-next', held: true },
    ]);
    expect(laterClaim).toMatchObject({ id: 'job-order-lost', status: 'running', attempts: 2 });
    expect(queue.jobs[0]).toEqual(laterClaim);
    expect(queue.jobs[1]).toMatchObject({ status: 'completed' });
  });

  it('stops after the claim limit when every write is refused', async () => {
    const h = harness();
    let claims = 0;
    const result = await dispatchAutoInvoiceJobs({
      ...h.deps,
      jobs: {
        enqueue: async () => true,
        claimDue: async () => {
          claims += 1;
          return claims > 100 ? null : {
            id: `job-${String(claims)}`, tenantId: 'tenant-1', webhookEventId: `event-${String(claims)}`, orderId: 'order-1',
            status: 'running', attempts: 1, nextAttemptAt: now, lockedAt: now, lastError: null, createdAt: now,
          };
        },
        reschedule: async () => false,
        complete: async () => false,
      },
    });

    expect(result).toEqual(ok({ processed: false, processedCount: 0, orderId: null }));
    expect(claims).toBe(25);
  });
});

describe('testIfirmaConnection', () => {
  it('decrypts both iFirma secrets and exercises the invoicing authentication path', async () => {
    const h = harness();
    expect(await testIfirmaConnection(ctx, h.deps)).toEqual({
      ok: true,
      value: { ok: true, diagnostic: 'iFirma accepted the credentials.' },
    });
    expect(h.testedConfig()).toEqual({
      invoiceApiKey: 'key',
      username: 'owner@example.com',
    });
  });

  it('allows only the tenant owner to test iFirma', async () => {
    const h = harness();
    expect(await testIfirmaConnection({
      identity: { ...ctx.identity, staffRole: 'admin' },
    }, h.deps)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(h.testedConfig()).toBeNull();
  });
});

describe('testKsefConnection', () => {
  it('runs the real token authentication bootstrap with resolved tenant credentials', async () => {
    const h = harness();
    expect(await testKsefConnection(ctx, h.deps)).toEqual({
      ok: true,
      value: { ok: true, diagnostic: 'KSeF accepted the token for this NIP context.' },
    });
    expect(h.testedKsefCredentials()).toEqual({
      tenantId: 'tenant-1',
      credentialSlot: 'live',
      token: 'ksef-token',
      contextNip: '5555555555',
    });
  });

  it('allows only the tenant owner to test KSeF', async () => {
    const h = harness();
    expect(await testKsefConnection({
      identity: { ...ctx.identity, staffRole: 'admin' },
    }, h.deps)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(h.testedKsefCredentials()).toBeNull();
  });
});

describe('KSeF artifact downloads', () => {
  it('allows only the owning member to render an issued frozen invoice', async () => {
    const h = harness({ provider: 'ksef' });
    await requestInvoice(ctx, 'order-1', h.deps);
    const frozen = h.invoices[0];
    if (frozen?.ksef === null || frozen?.ksef === undefined || frozen.ksef.state === 'held' || h.deps.ksef === undefined) {
      throw new Error('Expected a frozen KSeF invoice');
    }
    frozen.status = 'issued';
    frozen.ksef = {
      ...frozen.ksef,
      state: 'succeeded',
      ksefNumber: '5555555555-20260727-ABC-01',
    };
    h.deps.invoices.findByIdForMember = async (_tenantId, memberId) =>
      memberId === 'member-1' ? frozen : null;
    h.deps.ksef.artifacts.findByKey = async () => ({
      key: frozen.ksef?.xmlArtifactKey ?? '',
      tenantId: 'tenant-1',
      invoiceId: frozen.id,
      kind: 'fa3',
      content: '<Faktura/>',
      sha256: 'a'.repeat(64),
      byteSize: 11,
      createdAt: now,
    });
    h.deps.ksef.pdf = {
      render: () => new TextEncoder().encode('%PDF-1.4 own invoice'),
    };

    const memberCtx = {
      identity: { ...ctx.identity, staffRole: null, memberId: 'member-1' },
    };
    expect(await downloadMemberInvoice(memberCtx, frozen.id, h.deps)).toMatchObject({
      ok: true,
      value: { contentType: 'application/pdf', filename: 'FV_2026_000001.pdf' },
    });
    expect(await downloadMemberInvoice({
      identity: { ...memberCtx.identity, memberId: 'member-2' },
    }, frozen.id, h.deps)).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
  });

  it('downloads a hash-verified UPO for tenant staff', async () => {
    const h = harness({ provider: 'ksef' });
    await requestInvoice(ctx, 'order-1', h.deps);
    const frozen = h.invoices[0];
    if (frozen?.ksef === null || frozen?.ksef === undefined || frozen.ksef.state === 'held' || h.deps.ksef === undefined) {
      throw new Error('Expected a frozen KSeF invoice');
    }
    frozen.ksef = {
      ...frozen.ksef,
      upoArtifactKey: `invoice/${frozen.id}/upo.xml`,
      upoSha256: 'a'.repeat(64),
    };
    h.deps.ksef.artifacts.findByKey = async () => ({
      key: frozen.ksef?.upoArtifactKey ?? '',
      tenantId: 'tenant-1',
      invoiceId: frozen.id,
      kind: 'upo',
      content: '<UPO>signed</UPO>',
      sha256: 'a'.repeat(64),
      byteSize: 17,
      createdAt: now,
    });

    expect(await downloadInvoiceUpo(ctx, frozen.id, h.deps)).toMatchObject({
      ok: true,
      value: { contentType: 'application/xml', filename: 'FV_2026_000001-UPO.xml' },
    });
  });
});


describe('an order cancelled out of stock', () => {
  const refusal = {
    ok: false,
    error: {
      code: 'conflict',
      message: 'This order was cancelled because its goods sold out before the payment arrived and is being refunded, so it gets no invoice',
      details: { invoiceRefusal: 'order_cancelled_out_of_stock' },
    },
  };

  it.each(['ifirma', 'ksef'] as const)('refuses a %s invoice request and records nothing', async (provider) => {
    const h = harness({ provider });
    h.deps.orderDetails.findById = async () => ({ ...order(), cancelReason: 'out_of_stock' });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toEqual(refusal);
    expect(h.invoices).toEqual([]);
    expect(h.events).toEqual([]);
    expect(h.allocationCount()).toBe(0);
  });

  it('refuses to send a held KSeF invoice once the order is cancelled', async () => {
    const h = harness({ provider: 'ksef', submissionMode: 'manual' });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true, value: { ksef: { state: 'held' } } });
    h.deps.orderDetails.findById = async () => ({ ...order(), cancelReason: 'out_of_stock' });
    expect(await sendInvoice(ctx, 'order-1', h.deps)).toEqual(refusal);
    expect(h.invoices).toMatchObject([{ status: 'requested', ksef: { state: 'held' } }]);
    expect(h.allocationCount()).toBe(0);
  });
});

describe('controlled KSeF submission', () => {
  it.each([
    { mode: 'live', deployment: 'production', environment: 'production' },
    { mode: 'live', deployment: 'test', environment: 'test' },
    { mode: 'test', deployment: 'production', environment: 'test' },
    { mode: 'test', deployment: 'test', environment: 'test' },
  ] as const)('allocates $mode orders on $deployment using the $environment sequence', async ({ mode, deployment, environment }) => {
    const h = harness({ provider: 'ksef' });
    if (h.deps.ksef === undefined) throw new Error('KSeF test dependencies missing');
    h.deps.ksef.environment = deployment;
    h.deps.orderDetails.findById = async () => ({ ...order(), mode });
    const allocate = h.deps.ksef.numbers.allocate;
    h.deps.ksef.numbers.allocate = async (tenantId, input) => {
      expect(input.environment).toBe(environment);
      return allocate(tenantId, input);
    };
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({
      ok: true, value: { ksef: { environment, credentialMode: mode } },
    });
    expect(h.allocationCount()).toBe(1);
  });

  it('refuses test orders without their own credential slot', async () => {
    const h = harness({ provider: 'ksef' });
    if (h.deps.ksef === undefined) throw new Error('KSeF test dependencies missing');
    h.deps.orderDetails.findById = async () => ({ ...order(), mode: 'test' });
    const findByKey = h.deps.tenantSecrets.findByKey;
    h.deps.tenantSecrets.findByKey = async (tenantId, key) => key.startsWith('ksef.test.') ? null : findByKey(tenantId, key);
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'integration_not_configured' } });
    expect(h.invoices).toEqual([]);
    expect(h.allocationCount()).toBe(0);
  });

  it('holds manual requests without allocating, dating or rendering, then sends once using today', async () => {
    const h = harness({ provider: 'ksef', submissionMode: 'manual' });
    const held = await requestInvoice(ctx, 'order-1', h.deps);
    expect(held).toMatchObject({ ok: true, value: { status: 'requested', invoiceNumber: null, ksef: {
      state: 'held', p2: null, issueDate: null, xmlArtifactKey: null, xmlSha256: null,
    } } });
    expect(h.frozenXml()).toBeNull();
    expect(h.allocationCount()).toBe(0);
    h.deps.clock.nowIso = () => '2026-08-02T10:00:00.000Z';
    const sent = await sendInvoice(ctx, 'order-1', h.deps);
    expect(sent).toMatchObject({ ok: true, value: { status: 'queued', ksef: { state: 'queued', issueDate: '2026-08-02' } } });
    expect(await sendInvoice(ctx, 'order-1', h.deps)).toEqual(sent);
    expect(h.allocationCount()).toBe(1);
    expect(h.invoices).toHaveLength(1);
    expect(h.events.filter((event) => event.type === 'frozen')).toMatchObject([
      { meta: { actorId: 'user-1' }, occurredAt: '2026-08-02T10:00:00.000Z' },
    ]);
  });

  it('keeps held invoices when manual mode switches to automatic', async () => {
    const options = { provider: 'ksef', submissionMode: 'manual', auto: true } as const;
    const h = harness(options);
    await requestInvoice(ctx, 'order-1', h.deps);
    const findSettings = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const settings = await findSettings(tenantId);
      return settings === null ? null : { ...settings, ksefSubmissionMode: 'automatic' };
    };
    await autoIssueOnPayment('tenant-1', order(), h.deps);
    expect(h.invoices[0]?.ksef?.state).toBe('held');
    expect(h.allocationCount()).toBe(0);
  });

  it('honors automatic invoice scope for test orders', async () => {
    const h = harness({ provider: 'ksef', auto: true, scope: 'b2b_only', submissionMode: 'manual' });
    const testOrder: OrderListItem = { ...order(), mode: 'test' };
    h.deps.orderDetails.findById = async () => testOrder;
    await autoIssueOnPayment('tenant-1', { ...testOrder, billing: { ...billing, nip: null } }, h.deps);
    expect(h.invoices).toHaveLength(0);
    await autoIssueOnPayment('tenant-1', testOrder, h.deps);
    expect(h.invoices[0]?.ksef).toMatchObject({ state: 'held', environment: 'test', credentialMode: 'test' });
  });

  it('uses test credentials and TEST for the test connection', async () => {
    const h = harness({ provider: 'ksef' });
    if (h.deps.ksef === undefined) throw new Error('KSeF test dependencies missing');
    h.deps.ksef.environment = 'production';
    h.deps.ksef.credentials.resolve = async (_tenantId, mode) => ok({ tenantId: 'tenant-1', credentialSlot: mode ?? 'live', token: `${mode}-token`, contextNip: '5555555555' });
    h.deps.ksef.client.validateCredentials = async (input) => {
      expect(input.environment).toBe('test');
      expect(input.credentials.token).toBe('test-token');
      return ok({ diagnostic: 'Configured' });
    };
    expect(await testKsefConnection(ctx, h.deps, 'test')).toMatchObject({ ok: true });
  });

  it('fails closed on suspended organization invoicing for both KSeF and iFirma without workspace fallback', async () => {
    const envelope = (ciphertext: string) => ({ ciphertext, iv: 'iv', authTag: 'tag' });
    for (const provider of ['ksef', 'ifirma'] as const) {
      const h = harness({ provider, auto: true });
      let readCount = 0;
      h.deps.configSources = {
        readInvoicing: async () => {
          readCount += 1;
          return {
            source: 'organization',
            organizationStatus: 'suspended',
            workspaceSettings: {
              autoIssueInvoices: true,
              autoIssueInvoiceScope: 'all',
              invoiceVatMode: 'rate',
              invoiceVatRatePercent: 23,
              invoiceExemptionBasisKind: null,
              invoiceExemptionBasis: null,
              invoicingProvider: provider,
              ksefSubmissionMode: 'automatic',
              invoiceSellerName: 'Workspace Seller',
              invoiceSellerAddress: 'Workspace Street 1, 00-001 Warsaw',
            },
            organizationSettings: null,
            secrets: {
              'ksef.token': envelope('ws-token'),
              'ksef.contextNip': envelope('5555555555'),
              'ifirma.invoiceApiKey': envelope('ws-key'),
              'ifirma.username': envelope('ws-user'),
            },
          };
        },
      };
      expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      expect(h.invoices).toEqual([]);
      expect(h.allocationCount()).toBe(0);
      expect(h.calls()).toBe(0);
      expect(readCount).toBe(1);

      if (provider === 'ksef') {
        expect(await previewKsefInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(await sendInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        let pdfRenderCalls = 0;
        const ksefInv: Invoice = {
          id: 'ksef-inv-1', tenantId: 'tenant-1', orderId: 'order-1', status: 'issued', provider: 'ksef',
          providerInvoiceId: 'ref-1', invoiceNumber: 'FV/ACME/2026/000001', pdfUrl: null, error: null, issuedAt: now, createdAt: now,
          ksef: {
            environment: 'test', credentialMode: 'live', schemaSystemCode: 'FA (3)', schemaVersion: '1-0E',
            contextNip: '5555555555', sellerName: 'Org Seller', sellerAddress: 'Org Street 1',
            p2: 'FV/ACME/2026/000001', invoiceType: 'VAT', issueDate: '2026-07-27',
            xmlArtifactKey: 'invoice/ksef-inv-1/fa3.xml', xmlByteSize: 10, xmlSha256: 'a'.repeat(64),
            state: 'succeeded', authConfigVersion: 1, sessionReference: 's-1', invoiceReference: 'ref-1',
            ksefNumber: '5555555555-20260727-ABC-01', lastStatusCode: 200, lastStatusDescription: 'OK',
            lastStatusDetails: [], lastStatusExtensions: {}, lastPolledAt: now, acquisitionAt: now,
            invoicingAt: now, permanentStorageAt: now, upoArtifactKey: null, upoSha256: null,
            upoRetrievedAt: null, originalSessionReference: null, originalKsefNumber: null,
            lastTransportError: null, retryAt: null, attempt: 1, correlationChecks: 0, version: 1,
          },
        };
        h.invoices.push(ksefInv);
        h.deps.invoices.findByIdForMember = async (_tenantId, memberId, id) =>
          memberId === 'member-1' && id === ksefInv.id ? ksefInv : null;
        if (h.deps.ksef === undefined) throw new Error('Expected KSeF dependencies');
        h.deps.ksef.artifacts.findByKey = async () => ({
          key: 'invoice/ksef-inv-1/fa3.xml', tenantId: 'tenant-1', invoiceId: ksefInv.id, kind: 'fa3',
          content: '<Faktura/>', sha256: 'a'.repeat(64), byteSize: 10, createdAt: now,
        });
        h.deps.ksef.pdf = {
          render: () => {
            pdfRenderCalls += 1;
            return new TextEncoder().encode('%PDF-1.4');
          },
        };
        const memberCtx = { identity: { ...ctx.identity, staffRole: null, memberId: 'member-1' } };
        expect(await downloadInvoice(ctx, ksefInv.id, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(await downloadMemberInvoice(memberCtx, ksefInv.id, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(await refreshInvoiceStatus(ctx, ksefInv.id, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(pdfRenderCalls).toBe(0);
      } else {
        expect(await testIfirmaConnection(ctx, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        h.invoices.push({
          id: 'inv-1', tenantId: 'tenant-1', orderId: 'order-1', status: 'issued', provider: 'ifirma',
          providerInvoiceId: 'ifirma-1', invoiceNumber: 'IF/1', pdfUrl: null, error: null, issuedAt: now, createdAt: now,
        });
        expect(await downloadInvoice(ctx, 'inv-1', h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(await refreshInvoiceStatus(ctx, 'inv-1', h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      }

      const eventCount = h.events.length;
      await autoIssueOnPayment('tenant-1', order(), h.deps);
      expect(h.events).toHaveLength(eventCount);
    }
  });

  it('reads invoicing settings and credentials from one atomic snapshot per issuance', async () => {
    const envelope = (ciphertext: string) => ({ ciphertext, iv: 'iv', authTag: 'tag' });
    const ksefHarness = harness({ provider: 'ksef' });
    let ksefReads = 0;
    ksefHarness.deps.configSources = {
      readInvoicing: async () => {
        ksefReads += 1;
        return {
          source: 'organization',
          organizationStatus: 'active',
          workspaceSettings: {
            autoIssueInvoices: false,
            autoIssueInvoiceScope: 'b2b_only',
            invoiceVatMode: 'rate',
            invoiceVatRatePercent: 23,
            invoiceExemptionBasisKind: null,
            invoiceExemptionBasis: null,
            invoicingProvider: 'ifirma',
            ksefSubmissionMode: 'manual',
            invoiceSellerName: 'Workspace Seller',
            invoiceSellerAddress: 'Workspace Street 1',
          },
          organizationSettings: {
            legalName: 'Org Seller',
            legalAddress: 'Org Street 2, 00-002 Warsaw',
            invoicingProvider: 'ksef',
            ksefSubmissionMode: 'automatic',
          },
          secrets: {
            'ksef.token': envelope('org-token'),
            'ksef.contextNip': envelope('5260250274'),
          },
        };
      },
    };
    const ksefIssued = await requestInvoice(ctx, 'order-1', ksefHarness.deps);
    expect(ksefIssued).toMatchObject({
      ok: true,
      value: { ksef: { contextNip: '5260250274', sellerName: 'Org Seller' } },
    });
    expect(ksefReads).toBe(1);

    const ifirmaHarness = harness({ provider: 'ifirma' });
    let ifirmaReads = 0;
    ifirmaHarness.deps.configSources = {
      readInvoicing: async () => {
        ifirmaReads += 1;
        return {
          source: 'organization',
          organizationStatus: 'active',
          workspaceSettings: {
            autoIssueInvoices: false,
            autoIssueInvoiceScope: 'b2b_only',
            invoiceVatMode: 'rate',
            invoiceVatRatePercent: 23,
            invoiceExemptionBasisKind: null,
            invoiceExemptionBasis: null,
            invoicingProvider: 'ksef',
            ksefSubmissionMode: 'automatic',
            invoiceSellerName: 'Workspace Seller',
            invoiceSellerAddress: 'Workspace Street 1',
          },
          organizationSettings: {
            legalName: null,
            legalAddress: null,
            invoicingProvider: 'ifirma',
            ksefSubmissionMode: 'automatic',
          },
          secrets: {
            'ifirma.invoiceApiKey': envelope('org-key'),
            'ifirma.username': envelope('org-user'),
          },
        };
      },
    };
    expect(await requestInvoice(ctx, 'order-1', ifirmaHarness.deps)).toMatchObject({ ok: true, value: { provider: 'ifirma' } });
    expect(ifirmaReads).toBe(1);
  });

  it('aborts iFirma claim when lockInvoicingSource reports a concurrent source change or suspension', async () => {
    for (const outcome of ['configuration_changed', 'organization_suspended'] as const) {
      const h = harness({ provider: 'ifirma' });
      const baseLock = h.deps.invoices.withInvoiceOrderLock;
      if (baseLock === undefined) throw new Error('Expected invoice order lock');
      let seenExpected: string | null = null;
      h.deps.invoices.withInvoiceOrderLock = (tenantId, orderId, work) =>
        baseLock(tenantId, orderId, (locked) => work({
          ...locked,
          lockInvoicingSource: async (_scopedTenantId, expectedSource) => {
            seenExpected = expectedSource;
            return outcome;
          },
        }));
      const result = await requestInvoice(ctx, 'order-1', h.deps);
      expect(seenExpected).toBe('workspace');
      if (outcome === 'configuration_changed') {
        expect(result).toMatchObject({
          ok: false,
          error: { code: 'conflict', details: { reason: 'configuration_changed' } },
        });
      } else {
        expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      }
      expect(h.invoices).toEqual([]);
      expect(h.calls()).toBe(0);
    }
  });
});

describe('cross-border KSeF invoices', () => {
  const foreignBilling = { nip: null, companyName: '', address: 'Beispielstrasse 1', postalCode: '10115', city: 'Berlin', country: 'DE' };
  const courseLine = { productId: 'p1', name: 'Course', productType: 'course' as const, quantity: 1, grossCents: 10_000, netCents: 8130, vatCents: 1870, vatRate: 23 as const, vatExemptionBasis: null, issuedCount: 0 };
  const euroOrder = (overrides: Partial<OrderListItem> = {}): OrderListItem => ({
    ...order(foreignBilling),
    currency: 'EUR',
    amountCents: 10_000,
    paidAt: '2026-07-27T08:00:00.000Z',
    providerObjectIds: { paymentIntent: 'pi_1' },
    lines: [courseLine],
    ...overrides,
  });
  const crossBorderHarness = (options: {
    provider?: 'ksef' | 'ifirma';
    enabled?: boolean;
    ossRegistered?: boolean;
    coveredHistory?: boolean;
    courseSupplyClassification?: 'electronic_service' | 'virtual_education';
    rate?: 'ok' | 'down';
    previousYearNetPlnCents?: number;
    submissionMode?: 'automatic' | 'manual';
    cardCountry?: string | null;
    viesName?: string;
    order?: OrderListItem;
  } = {}) => {
    const h = harness({ provider: options.provider ?? 'ksef', ...(options.submissionMode === undefined ? {} : { submissionMode: options.submissionMode }) });
    let current = options.order ?? euroOrder();
    let rateDown = options.rate === 'down';
    h.deps.orderDetails.findById = async () => current;
    const findSettings = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const settings = await findSettings(tenantId);
      return settings === null ? null : {
        ...settings,
        crossBorderVat: {
          enabled: options.enabled ?? true,
          destinationTaxationChosen: false,
          ossRegistered: options.ossRegistered ?? true,
          courseSupplyClassification: options.courseSupplyClassification ?? 'electronic_service',
          vatUeRegistered: true,
        },
      };
    };
    const cardCountryReads: string[] = [];
    const fake = createOrderVatDecisionsFake({
      findOrder: async () => current,
      totals: { previousYearNetPlnCents: options.previousYearNetPlnCents ?? 0, soldUnderOssRegistration: options.coveredHistory ?? false },
    });
    h.deps.crossBorder = {
      settings: h.deps.tenants,
      decisions: fake.repository,
      exchangeRates: {
        midRateBefore: async (currency, taxPointDate) => rateDown
          ? err(exchangeRateUnavailable('NBP did not answer'))
          : ok({ source: 'NBP_A', currency, tableNumber: '143/A/NBP/2026', effectiveDate: '2026-07-24', rate: '4.2512', rateScaled: 42_512, taxPointDate, fetchedAt: now }),
      },
      vies: {
        checkVatNumber: async ({ prefix, number }) => ({
          status: 'valid', countryCode: prefix, vatNumber: number, name: options.viesName ?? 'Example GmbH', requestIdentifier: 'WAPI1', requestDate: now, checkedAt: now,
        }),
      },
      paymentCountry: { cardCountry: async (_tenantId, _mode, paymentIntentId) => {
        cardCountryReads.push(paymentIntentId);
        return options.cardCountry === undefined ? 'DE' : options.cardCountry;
      } },
    };
    const withSettings = (extra: { autoIssueInvoices?: boolean; autoIssueInvoiceScope?: 'all' | 'b2b_only' }) => {
      const base = h.deps.tenants.findSettings;
      h.deps.tenants.findSettings = async (tenantId) => {
        const settings = await base(tenantId);
        return settings === null ? null : { ...settings, ...extra };
      };
    };
    return {
      ...h,
      fake,
      cardCountryReads,
      withSettings,
      setOrder: (next: OrderListItem) => { current = next; },
      restoreRate: () => { rateDown = false; },
    };
  };
  const businessOrder = () => euroOrder({ billing: { ...foreignBilling, companyName: 'Example GmbH', euVatId: 'DE123456789' } });

  it.each(['enabled', 'binding_choice'] as const)('issues a domestic KSeF invoice with cross-border settings %s', async (setting) => {
    const sold = euroOrder({
      currency: 'PLN',
      paidAt: '2027-01-02T10:00:00.000Z',
      billing: { nip: null, companyName: '', address: 'Example Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' },
    });
    const h = crossBorderHarness({ order: sold, enabled: setting === 'enabled', cardCountry: 'PL' });
    if (setting === 'binding_choice') {
      const readSettings = h.deps.tenants.findSettings;
      h.deps.tenants.findSettings = async (tenantId) => {
        const settings = await readSettings(tenantId);
        return settings === null ? null : { ...settings, crossBorderVat: { ...settings.crossBorderVat, enabled: false, destinationTaxationChosen: true, ossRegistered: true, vatUeRegistered: true, courseSupplyClassification: 'electronic_service' } };
      };
      h.fake.repository.firstDestinationChoiceSaleDate = async () => '2026-12-20';
    }

    expect(await requestInvoice(ctx, sold.id, h.deps)).toMatchObject({ ok: true, value: { provider: 'ksef', status: 'queued' } });
    expect(h.fake.outcomes()).toEqual([]);
    expect(h.frozenXml()).toContain('<P_13_1>');
    expect(h.frozenXml()).not.toContain('<P_14_5>');
  });

  it('keeps a qualifying foreign sale on the cross-border KSeF path', async () => {
    const sold = euroOrder({ currency: 'PLN', paidAt: '2027-01-02T10:00:00.000Z' });
    const h = crossBorderHarness({ order: sold });

    expect(await requestInvoice(ctx, sold.id, h.deps)).toMatchObject({ ok: true, value: { provider: 'ksef', status: 'queued' } });
    expect(h.fake.outcomes()).toMatchObject([{ status: 'decided', destinationTaxation: true, lines: [{ row: 'E2' }] }]);
    expect(h.frozenXml()).toContain('<P_14_5>15.97</P_14_5>');
  });

  it.each([true, false])('records VAT while organization invoicing is suspended with automatic issuing %s', async (auto) => {
    const sold = euroOrder({ currency: 'PLN', paidAt: '2027-01-02T10:00:00.000Z' });
    const h = crossBorderHarness({ order: sold });
    h.withSettings({ autoIssueInvoices: auto, autoIssueInvoiceScope: 'all' });
    const reader = h.deps.configSources.readInvoicing;
    h.deps.configSources = { readInvoicing: async (tenantId) => ({ ...await reader(tenantId), source: 'organization', organizationStatus: 'suspended' }) };
    expect(await issueAutoInvoiceOnPayment('tenant-1', sold, h.deps)).toEqual({ status: 'done' });
    expect(h.fake.stored.get(sold.id)).toMatchObject({ status: 'decided', lines: [{ row: 'E2' }] });
    expect(await h.fake.repository.thresholdTotals('tenant-1', 'live', 2027, null)).toMatchObject({ soldUnderOssRegistration: true });
    expect(h.invoices).toHaveLength(0);
    expect(h.frozenXml()).toBeNull();
    expect(h.events).toEqual(auto ? [expect.objectContaining({ type: 'skipped', meta: { reason: 'organization_suspended' } })] : []);
  });

  it('binds the destination choice from a pending sale and keeps deciding the orders it covers', async () => {
    const h = crossBorderHarness({ rate: 'down' });
    const initial = await h.deps.tenants.findSettings('tenant-1');
    if (initial === null) throw new Error('Missing workspace settings');
    let stored: TenantSettings = initial;
    h.deps.tenants.findSettings = async () => stored;
    const settingsDeps = {
      tenants: { findSettings: async () => stored, changeSettings: inMemoryChangeSettings(() => stored, (next) => { stored = next; }, h.fake.repository) },
      products: { bumpContentVersion: async () => undefined },
      clock: { nowIso: () => now },
    };
    const settingsCtx = { ...ctx, capabilities: ['tenant:settings:write' as const] };
    const chosen = { enabled: true, destinationTaxationChosen: true, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: true } as const;

    expect(await updateTenantSettings(settingsCtx, { crossBorderVat: chosen }, settingsDeps)).toMatchObject({ ok: true });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    expect(h.fake.stored.get('order-1')).toMatchObject({ status: 'pending', settings: { destinationTaxationChosen: true } });

    const refused = { ok: false, error: { code: 'conflict', message: 'Taxation at destination was chosen and binds until 2028-07-27; it cannot be withdrawn or switched off before then' } };
    expect(await updateTenantSettings(settingsCtx, { crossBorderVat: { ...chosen, enabled: false } }, settingsDeps)).toMatchObject(refused);
    expect(await updateTenantSettings(settingsCtx, { crossBorderVat: { ...chosen, destinationTaxationChosen: false } }, settingsDeps)).toMatchObject(refused);
    expect(stored.crossBorderVat).toEqual(chosen);

    h.restoreRate();
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    expect(h.fake.stored.get('order-1')).toMatchObject({ status: 'decided', destinationTaxation: true });

    for (const [orderId, crossBorderVat] of [['order-2', chosen], ['order-3', { ...chosen, enabled: false }]] as const) {
      stored = { ...stored, crossBorderVat };
      h.setOrder(euroOrder({ id: orderId }));
      expect(await requestInvoice(ctx, orderId, h.deps)).toMatchObject({ ok: true });
      expect(h.fake.stored.get(orderId)).toMatchObject({ status: 'decided', destinationTaxation: true, lines: [{ row: 'E2' }] });
      expect(h.frozenXml()).toContain('<P_13_5>');
      expect(h.frozenXml()).not.toContain('<P_13_1>');
    }
  });

  it.each([
    ['cross-border VAT is enabled after an exemption was read', { invoiceVatMode: 'exempt', invoiceVatRatePercent: null }, { invoiceVatMode: 'rate', invoiceVatRatePercent: 23 }],
    ['the VAT rate changes after it was read', { invoiceVatMode: 'rate', invoiceVatRatePercent: 8 }, { invoiceVatMode: 'rate', invoiceVatRatePercent: 23 }],
  ] as const)('decides under the settings of one moment when %s', async (_label, before, after) => {
    const h = crossBorderHarness({ order: euroOrder({ lines: [{ ...courseLine, vatRate: null }] }) });
    const enabled = await h.deps.tenants.findSettings('tenant-1');
    if (enabled === null) throw new Error('Missing workspace settings');
    const exemption = { invoiceExemptionBasisKind: 'art_113_1', invoiceExemptionBasis: 'art. 113 ust. 1' } as const;
    let stored: TenantSettings = { ...enabled, ...exemption, ...before, crossBorderVat: null };
    h.deps.tenants.findSettings = async () => stored;
    const readInvoicing = h.deps.configSources.readInvoicing;
    h.deps.configSources = {
      readInvoicing: async (tenantId) => {
        const snapshot = await readInvoicing(tenantId);
        stored = { ...enabled, ...after };
        return snapshot;
      },
    };

    await requestInvoice(ctx, 'order-1', h.deps);

    expect(h.fake.stored.get('order-1')).toMatchObject({
      status: 'decided', sellerVatExempt: false, settings: enabled.crossBorderVat, lines: [{ row: 'E1', treatment: { vat: { percent: 23 } } }],
    });
  });

  describe('a mixed order with an explicit and an inherited product rate', () => {
    const mixedOrder = () => euroOrder({
      amountCents: 22_350,
      lines: [{ ...courseLine, grossCents: 10_800, vatRate: 8 }, { ...courseLine, productId: 'p2', grossCents: 11_550, vatRate: null }],
    });

    it('takes the workspace rate for the inherited line and keeps the explicit rate', async () => {
      const h = crossBorderHarness({ order: mixedOrder() });

      expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
      expect(h.fake.stored.get('order-1')).toMatchObject({
        status: 'decided',
        lines: [{ row: 'E1', treatment: { vat: { percent: 8 } } }, { row: 'E1', treatment: { vat: { percent: 23 } } }],
      });
    });

    it('stores a manual decision counted gross when the workspace has no rate for the inherited line', async () => {
      const h = crossBorderHarness({ order: mixedOrder() });
      const withRate = h.deps.tenants.findSettings;
      h.deps.tenants.findSettings = async (tenantId) => {
        const settings = await withRate(tenantId);
        return settings === null ? null : { ...settings, invoiceVatRatePercent: null };
      };

      expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
      expect(h.fake.stored.get('order-1')).toMatchObject({
        status: 'manual',
        manualReasons: [{ reason: 'product_vat_rate_missing', lineIndex: 1 }],
        thresholdNetPlnCents: Math.round(10_000 * 4.2512) + Math.round(11_550 * 4.2512),
      });
    });
  });

  it('stores a manual decision for an order in a currency invoices are not issued in', async () => {
    const h = crossBorderHarness({ order: euroOrder({ currency: 'CHF' }) });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
    expect(h.fake.stored.get('order-1')).toMatchObject({
      status: 'manual',
      currency: 'CHF',
      exchangeRate: null,
      thresholdNetPlnCents: null,
      manualReasons: [{ reason: 'currency_unsupported', lineIndex: null, country: null }],
    });
  });

  it('issues a euro invoice with the NBP rate and stores the decision in the frozen event', async () => {
    const h = crossBorderHarness();

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    expect(h.frozenXml()).toContain('<KodWaluty>EUR</KodWaluty>');
    expect(h.frozenXml()).toContain('<KursWaluty>4.2512</KursWaluty>');
    expect(h.events.find((event) => event.type === 'frozen')?.meta.crossBorder).toMatchObject({
      currency: 'EUR',
      exchangeRate: { tableNumber: '143/A/NBP/2026', taxPointDate: '2026-07-27' },
      decision: { status: 'decided', lines: [{ row: 'E1' }] },
    });
    expect(h.fake.outcomes()).toHaveLength(1);
  });

  it('taxes a consumer in the destination country under OSS after the threshold', async () => {
    const h = crossBorderHarness({ previousYearNetPlnCents: 5_000_000 });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    expect(h.frozenXml()).toContain('<P_13_5>84.03</P_13_5><P_14_5>15.97</P_14_5><P_15>100.00</P_15>');
    expect(h.frozenXml()).toContain('<P_12_XII>19</P_12_XII><KursWaluty>4.2512</KursWaluty>');
  });

  it('applies reverse charge with the buyer EU VAT id after a valid VIES consultation naming the buyer', async () => {
    const h = crossBorderHarness({ order: businessOrder() });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    expect(h.frozenXml()).toContain('<KodUE>DE</KodUE><NrVatUE>123456789</NrVatUE>');
    expect(h.frozenXml()).toContain('<P_18>1</P_18>');
  });

  it('writes the Greek VAT prefix EL with the address country GR for a Greek business', async () => {
    const greekBilling = { ...foreignBilling, companyName: 'Example AE', address: 'Odos 1', postalCode: '10552', city: 'Athens', country: 'GR', euVatId: 'EL123456789' };
    const h = crossBorderHarness({ order: euroOrder({ billing: greekBilling }), viesName: 'Example AE', cardCountry: 'GR' });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    expect(h.fake.stored.get('order-1')).toMatchObject({ status: 'decided', buyerCountry: 'GR', lines: [{ row: 'B1' }] });
    expect(h.frozenXml()).toContain('<KodUE>EL</KodUE><NrVatUE>123456789</NrVatUE>');
    expect(h.frozenXml()).toContain('<Adres><KodKraju>GR</KodKraju>');
  });

  it('sends a valid VAT number registered to another name to manual handling instead of reverse charge', async () => {
    const h = crossBorderHarness({ order: businessOrder(), viesName: 'Other Trading GmbH' });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
    expect(h.fake.outcomes()).toMatchObject([{ status: 'manual', manualReasons: [{ reason: 'vat_number_not_tied_to_buyer' }] }]);
    expect(h.allocationCount()).toBe(0);
  });

  it('sends a consumer service to manual handling when the card country contradicts the billing country', async () => {
    const h = crossBorderHarness({ cardCountry: 'FR' });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
    expect(h.fake.outcomes()).toMatchObject([{ status: 'manual', manualReasons: [{ reason: 'location_evidence_conflict' }], thresholdNetPlnCents: 34_562 }]);
    expect(h.allocationCount()).toBe(0);
  });

  it('fails retryably without a number and keeps the sale as a pending threshold entry when the NBP rate is unavailable', async () => {
    const h = crossBorderHarness({ rate: 'down' });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    expect(h.allocationCount()).toBe(0);
    expect(h.frozenXml()).toBeNull();
    expect(h.fake.outcomes()).toMatchObject([{ status: 'pending', thresholdNetPlnCents: null, exchangeRate: null }]);
  });

  it('asks the automatic invoice job to retry and records a failed event while the NBP rate is unavailable', async () => {
    const h = crossBorderHarness({ rate: 'down' });
    h.withSettings({ autoIssueInvoices: true, autoIssueInvoiceScope: 'all' });

    expect(await issueAutoInvoiceOnPayment('tenant-1', euroOrder(), h.deps)).toEqual({ status: 'retry', reason: expect.stringContaining('NBP did not answer') });
    expect(await issueAutoInvoiceOnPayment('tenant-1', euroOrder(), h.deps)).toEqual({ status: 'retry', reason: expect.stringContaining('NBP did not answer') });
    expect(h.events).toMatchObject([
      { type: 'failed', error: 'exchange_rate_unavailable' },
      { type: 'failed', error: 'exchange_rate_unavailable' },
    ]);
    expect(h.allocationCount()).toBe(0);
  });

  it('records the decision at payment even when invoices are not issued automatically', async () => {
    const h = crossBorderHarness();

    expect(await issueAutoInvoiceOnPayment('tenant-1', euroOrder(), h.deps)).toEqual({ status: 'done' });
    expect(h.fake.outcomes()).toMatchObject([{ orderId: 'order-1', taxYear: 2026, status: 'decided', thresholdNetPlnCents: 34_562 }]);
    expect(h.events).toEqual([]);
    expect(h.allocationCount()).toBe(0);
  });

  it('skips the automatic invoice and records why when the order needs manual VAT handling', async () => {
    const h = crossBorderHarness({ cardCountry: null });
    h.withSettings({ autoIssueInvoices: true, autoIssueInvoiceScope: 'all' });

    expect(await issueAutoInvoiceOnPayment('tenant-1', euroOrder(), h.deps)).toEqual({ status: 'done' });
    expect(h.events).toMatchObject([{ type: 'skipped', meta: { reason: 'cross_border_manual_handling' } }]);
    expect(h.allocationCount()).toBe(0);
  });

  it('records a manual decision that still counts when no VAT rate of the product can be resolved', async () => {
    const unrated = euroOrder({ lines: [{ ...courseLine, vatRate: null }] });
    const h = crossBorderHarness({ order: unrated });
    const findSettings = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const settings = await findSettings(tenantId);
      return settings === null ? null : { ...settings, invoiceVatMode: null, invoiceVatRatePercent: null };
    };

    expect(await issueAutoInvoiceOnPayment('tenant-1', unrated, h.deps)).toEqual({ status: 'done' });
    expect(h.fake.outcomes()).toMatchObject([{ status: 'manual', manualReasons: [{ reason: 'product_vat_rate_missing', lineIndex: 0 }], thresholdNetPlnCents: 42_512 }]);
  });

  const goodsShippedToPoland = (): OrderListItem => euroOrder({
    currency: 'PLN',
    billing: null,
    lines: [{ ...courseLine, productType: 'physical' }],
    shipping: {
      rateId: 'courier', label: 'Courier', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: null, phone: null,
      address: { name: 'Example Buyer', line1: 'Street 2', line2: null, postalCode: '00-001', city: 'Example City', country: 'PL' },
    },
  });

  it('records a domestic decision with its evidence for goods without a billing country paid with a Polish card and shipped to Poland', async () => {
    const h = crossBorderHarness({ order: goodsShippedToPoland(), cardCountry: 'PL' });

    expect(await issueAutoInvoiceOnPayment('tenant-1', goodsShippedToPoland(), h.deps)).toEqual({ status: 'done' });
    expect(h.fake.outcomes()).toMatchObject([{
      status: 'decided', buyerCountry: null, lines: [{ row: 'D1' }], evidence: [{ kind: 'payment_card', country: 'PL' }, { kind: 'delivery_address', country: 'PL' }],
    }]);
  });

  it('sends a service without a billing country paid with a Polish card to manual handling', async () => {
    const unknownBuyer = euroOrder({ currency: 'PLN', billing: null });
    const h = crossBorderHarness({ order: unknownBuyer, cardCountry: 'PL' });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
    expect(h.fake.outcomes()).toMatchObject([{ status: 'manual', manualReasons: [{ reason: 'billing_country_missing' }] }]);
  });

  it('refuses an iFirma invoice for an order without a billing country when the evidence points abroad', async () => {
    const unknownBuyer = euroOrder({ currency: 'PLN', billing: null });
    const h = crossBorderHarness({ provider: 'ifirma', order: unknownBuyer, cardCountry: 'DE' });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
    expect(h.fake.outcomes()).toMatchObject([{ status: 'manual', manualReasons: [{ reason: 'billing_country_missing' }] }]);
    expect(h.calls()).toBe(0);
  });

  it('issues a reverse-charge invoice automatically under the business-only scope', async () => {
    const h = crossBorderHarness({ order: businessOrder() });
    h.withSettings({ autoIssueInvoices: true, autoIssueInvoiceScope: 'b2b_only' });

    expect(await issueAutoInvoiceOnPayment('tenant-1', businessOrder(), h.deps)).toEqual({ status: 'done' });
    expect(h.frozenXml()).toContain('<P_18>1</P_18>');
  });

  it('names the product when a destination sale has no maintained rate and allocates no number', async () => {
    const ebook = { ...courseLine, name: 'Ebook', productType: 'digital_download' as const, netCents: 9259, vatCents: 741, vatRate: 8 as const };
    const h = crossBorderHarness({ previousYearNetPlnCents: 5_000_000, order: euroOrder({ lines: [ebook] }) });

    const result = await requestInvoice(ctx, 'order-1', h.deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling', message: expect.stringContaining('"Ebook"') } });
    expect(h.allocationCount()).toBe(0);
    expect(h.events).toMatchObject([{ type: 'failed', error: 'cross_border_manual_handling' }]);
  });

  it('sends an order without lines to manual handling instead of assuming an electronic service', async () => {
    const h = crossBorderHarness({ order: euroOrder({ lines: [] }) });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
    expect(h.fake.outcomes()).toMatchObject([{ status: 'manual', manualReasons: [{ reason: 'order_lines_missing' }] }]);
  });

  it('gates sending a held invoice on the stored VAT decision', async () => {
    const h = crossBorderHarness({ submissionMode: 'manual' });
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true, value: { ksef: { state: 'held' } } });
    const decided = h.fake.stored.get('order-1');
    if (decided === undefined) throw new Error('Expected a stored decision');
    h.fake.stored.set('order-1', { ...decided, status: 'manual', lines: [], manualReasons: [{ reason: 'tax_point_unclear', lineIndex: null, country: null }] });

    expect(await sendInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
    expect(h.allocationCount()).toBe(0);
    expect(h.frozenXml()).toBeNull();
  });

  it('previews a cross-border invoice without storing a decision', async () => {
    const h = crossBorderHarness();

    const preview = await previewKsefInvoice(ctx, 'order-1', { ...h.deps, invoices: { listInvoiceRecordsByOrder: async () => [] } });
    expect(preview).toMatchObject({ ok: true });
    expect(preview.ok && preview.value.xml).toContain('<KodWaluty>EUR</KodWaluty>');
    expect(h.fake.writes).toEqual([]);
  });

  it.each([
    ['a service paid with a card from another member state', () => euroOrder({ currency: 'PLN', billing: null }), 'DE', { ok: false, error: { code: 'cross_border_manual_handling' } }],
    ['a service paid with a Polish card', () => euroOrder({ currency: 'PLN', billing: null }), 'PL', { ok: false, error: { code: 'cross_border_manual_handling' } }],
    ['goods paid with a Polish card and shipped to Poland', goodsShippedToPoland, 'PL', { ok: true }],
  ] as const)('previews %s without a billing country as issuing would treat it', async (_label, unknownBuyer, cardCountry, expected) => {
    const h = crossBorderHarness({ order: unknownBuyer(), cardCountry });

    const preview = await previewKsefInvoice(ctx, 'order-1', { ...h.deps, invoices: { listInvoiceRecordsByOrder: async () => [] } });
    expect(preview).toMatchObject(expected);
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject(expected);
  });

  it.each([
    ['manual', { order: euroOrder({ currency: 'PLN', billing: null }), cardCountry: 'PL' }, 'cross_border_manual_handling'],
    ['pending', { rate: 'down' }, 'exchange_rate_unavailable'],
  ] as const)('answers the preview of a %s order with the refusal issuing gives, before the seller check', async (_state, options, code) => {
    const h = crossBorderHarness(options);
    const findSettings = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const settings = await findSettings(tenantId);
      return settings === null ? null : { ...settings, invoiceSellerName: null };
    };

    const preview = await previewKsefInvoice(ctx, 'order-1', { ...h.deps, invoices: { listInvoiceRecordsByOrder: async () => [] } });
    const issued = await requestInvoice(ctx, 'order-1', h.deps);

    expect(issued).toMatchObject({ ok: false, error: { code } });
    expect(preview).toEqual(issued);
  });

  it('answers the preview of a manual order with the decision refusal before the existing-invoice refusal', async () => {
    const h = crossBorderHarness();
    expect(await requestInvoice(ctx, 'order-1', h.deps)).toMatchObject({ ok: true });
    const decided = h.fake.stored.get('order-1');
    if (decided === undefined) throw new Error('Expected a stored decision');
    h.fake.stored.set('order-1', { ...decided, status: 'manual', lines: [], manualReasons: [{ reason: 'tax_point_unclear', lineIndex: null, country: null }] });

    const preview = await previewKsefInvoice(ctx, 'order-1', { ...h.deps, invoices: { listInvoiceRecordsByOrder: async () => h.invoices } });

    expect(h.invoices).toHaveLength(1);
    expect(preview).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
  });

  it('refuses a billing correction once the VAT decision for the order was taken', async () => {
    const h = crossBorderHarness({ order: euroOrder({ billing }) });
    expect(await issueAutoInvoiceOnPayment('tenant-1', euroOrder({ billing }), h.deps)).toEqual({ status: 'done' });
    expect(h.fake.outcomes()).toHaveLength(1);

    expect(await correctInvoiceBilling(ctx, 'order-1', { ...billing, address: 'Second Street 2' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.events.filter((event) => event.type === 'billing_corrected')).toEqual([]);
  });

  it('allows audited billing corrections after an interrupted reservation and resumes with corrected billing', async () => {
    const sold = euroOrder({ billing });
    const h = crossBorderHarness({ order: sold });
    if (h.deps.crossBorder === null) throw new Error('Missing VAT dependencies');
    h.deps.crossBorder.paymentCountry = { cardCountry: async () => { throw new Error('Interrupted lookup'); } };
    await expect(issueAutoInvoiceOnPayment('tenant-1', sold, h.deps)).rejects.toThrow('Interrupted lookup');
    expect(h.fake.stored.get(sold.id)).toMatchObject({ status: 'pending', pendingReason: null, thresholdNetPlnCents: 0 });
    const correction = { ...billing, address: 'Second Street 2' };
    expect(await correctInvoiceBilling(ctx, sold.id, correction, h.deps)).toEqual(ok(null));
    expect(h.events.filter((event) => event.type === 'billing_corrected')).toHaveLength(1);
    h.setOrder({ ...sold, billingCorrection: correction });
    h.deps.crossBorder.paymentCountry = { cardCountry: async () => 'PL' };
    expect(await issueAutoInvoiceOnPayment('tenant-1', { ...sold, billingCorrection: correction }, h.deps)).toEqual({ status: 'done' });
    expect(h.fake.stored.get(sold.id)).toMatchObject({ status: 'decided' });
  });

  it.each(['request', 'preview', 'automatic'] as const)('keeps the deemed binding after disabling handling for %s', async (entry) => {
    const h = crossBorderHarness({ order: euroOrder({ paidAt: '2027-01-01T00:00:00+01:00' }) });
    await issueAutoInvoiceOnPayment('tenant-1', euroOrder({ paidAt: '2027-01-01T00:00:00+01:00' }), h.deps);
    const readSettings = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const current = await readSettings(tenantId);
      return current === null ? null : { ...current, crossBorderVat: { ...current.crossBorderVat, enabled: false, ossRegistered: false, destinationTaxationChosen: false, vatUeRegistered: true, courseSupplyClassification: 'electronic_service' } };
    };
    const later = euroOrder({ id: 'later', currency: 'PLN', paidAt: '2027-01-02T10:00:00Z' });
    h.setOrder(later);
    if (entry === 'automatic') {
      await issueAutoInvoiceOnPayment('tenant-1', later, h.deps);
      expect(h.fake.stored.get('later')).toMatchObject({ status: 'manual', manualReasons: [{ reason: 'oss_registration_ended' }] });
    } else {
      const result = entry === 'request' ? await requestInvoice(ctx, 'later', h.deps) : await previewKsefInvoice(ctx, 'later', h.deps);
      expect(result).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
    }
  });

  it('refuses cross-border invoices through iFirma', async () => {
    const h = crossBorderHarness({ provider: 'ifirma' });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toEqual(err(validation('Cross-border and foreign-currency invoices are issued only through Direct KSeF')));
    expect(h.calls()).toBe(0);
  });

  it.each([false, true])('reads card-country evidence for a new hosted order with cross-border VAT enabled=%s', async (enabled) => {
    const h = crossBorderHarness({ enabled });
    await requestInvoice(ctx, 'order-1', h.deps);
    expect(h.cardCountryReads).toEqual(enabled ? ['pi_1'] : []);
  });

  it.each([
    ['a non-EU consumer in PLN', { currency: 'PLN', billing: { ...foreignBilling, country: 'US' } }, false],
    ['a Polish consumer in EUR', { billing: { ...foreignBilling, country: 'PL' } }, true],
    ['an EU business in PLN', { currency: 'PLN', billing: { ...foreignBilling, companyName: 'Example GmbH', euVatId: 'DE123456789' } }, false],
    ['an EU business in EUR', { billing: { ...foreignBilling, companyName: 'Example GmbH', euVatId: 'DE123456789' } }, true],
  ] as const)('keeps the disabled-handling result for %s despite covered history', async (_label, fields, refused) => {
    const sold = euroOrder({ ...fields, paidAt: '2027-01-02T10:00:00.000Z' });
    const h = crossBorderHarness({ enabled: false, coveredHistory: true, ossRegistered: false, order: sold });
    const result = await requestInvoice(ctx, sold.id, h.deps);
    if (refused) expect(result).toEqual(err(validation('KSeF invoices require an order ledger amount in PLN')));
    else {
      expect(result).toMatchObject({ ok: true });
      expect(h.frozenXml()).toContain('<P_13_1>');
      expect(h.frozenXml()).not.toContain('<P_13_8>');
      expect(h.frozenXml()).not.toContain('<P_13_9>');
    }
    expect(h.fake.writes).toEqual([]);
    expect(h.cardCountryReads).toEqual([]);
  });

  it.each(['request', 'preview'] as const)('does not bypass uncertain EU VAT evidence in a disabled-handling %s', async (entry) => {
    for (const euVatId of ['FR123456789', 'DE123456789']) {
      const sold = euroOrder({ currency: 'PLN', paidAt: '2027-01-02T10:00:00.000Z', billing: { ...foreignBilling, companyName: 'Example GmbH', euVatId } });
      const h = crossBorderHarness({ enabled: false, coveredHistory: true, ossRegistered: false, order: sold });
      if (h.deps.crossBorder === null) throw new Error('Missing decision dependencies');
      h.deps.crossBorder.vies = { checkVatNumber: async ({ prefix, number }) => ({ status: 'invalid', countryCode: prefix, vatNumber: number, name: null, requestIdentifier: null, requestDate: now, checkedAt: now }) };
      const result = entry === 'request' ? await requestInvoice(ctx, sold.id, h.deps) : await previewKsefInvoice(ctx, sold.id, h.deps);
      expect(result).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
      expect(h.frozenXml()).toBeNull();
      expect(h.invoices).toHaveLength(0);
      if (entry === 'request') expect(h.fake.stored.get(sold.id)).toMatchObject({ status: 'manual', manualReasons: expect.arrayContaining([expect.objectContaining({ reason: 'oss_registration_ended' })]) });
    }
  });

  it.each(['request', 'preview'] as const)('uses the KSeF requester NIP for disabled-handling VIES decisions on %s', async (entry) => {
    const sold = euroOrder({ currency: 'PLN', paidAt: '2027-01-02T10:00:00.000Z', billing: { ...foreignBilling, companyName: 'Example GmbH', euVatId: 'DE123456789' } });
    const h = crossBorderHarness({ enabled: false, coveredHistory: true, ossRegistered: false, order: sold });
    if (h.deps.crossBorder === null) throw new Error('Missing decision dependencies');
    const requesterNips: (string | null)[] = [];
    h.deps.crossBorder.vies = { checkVatNumber: async (input) => {
      requesterNips.push(input.requesterNip);
      return input.requesterNip === '5555555555'
        ? { status: 'unavailable', countryCode: input.prefix, vatNumber: input.number, name: null, requestIdentifier: null, requestDate: now, checkedAt: now }
        : { status: 'valid', countryCode: input.prefix, vatNumber: input.number, name: 'Example GmbH', requestIdentifier: 'WAPI1', requestDate: now, checkedAt: now };
    } };
    const result = entry === 'request' ? await requestInvoice(ctx, sold.id, h.deps) : await previewKsefInvoice(ctx, sold.id, h.deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
    expect(requesterNips).toEqual(['5555555555', '5555555555']);
  });

  it('refuses a freeze when locked billing differs from the VIES consultation', async () => {
    const sold = euroOrder({ currency: 'PLN', paidAt: '2027-01-02T10:00:00.000Z', billing: { ...foreignBilling, companyName: 'Example GmbH', euVatId: 'DE123456789' } });
    const h = crossBorderHarness({ enabled: false, coveredHistory: true, ossRegistered: false, order: sold });
    if (h.deps.crossBorder === null || h.deps.invoices.withInvoiceOrderLock === undefined) throw new Error('Missing invoice dependencies');
    const baseLock = h.deps.invoices.withInvoiceOrderLock;
    h.deps.invoices.withInvoiceOrderLock = async (tenantId, orderId, work) => baseLock(tenantId, orderId, async (locked) => {
      const lockedBilling = locked.order?.billing;
      if (locked.order === null || lockedBilling === null || lockedBilling === undefined) return work(locked);
      return work({
        ...locked,
        order: {
          ...locked.order,
          billing: {
            address: lockedBilling.address ?? 'Example Street 1',
            city: lockedBilling.city ?? 'Berlin',
            postalCode: lockedBilling.postalCode ?? '10115',
            country: lockedBilling.country ?? 'DE',
            nip: lockedBilling.nip ?? null,
            companyName: 'Changed GmbH',
          },
        },
      });
    });
    expect(await requestInvoice(ctx, sold.id, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'vat_decision_changed' } } });
    expect(h.frozenXml()).toBeNull();
  });

  it('retains the historical binding when the current setting was removed', async () => {
    const sold = euroOrder({ currency: 'PLN', paidAt: '2027-01-02T10:00:00.000Z' });
    const h = crossBorderHarness({ enabled: false, coveredHistory: true, ossRegistered: false, order: sold });
    const read = h.deps.tenants.findSettings;
    h.deps.tenants.findSettings = async (tenantId) => {
      const settings = await read(tenantId);
      return settings === null ? null : { ...settings, crossBorderVat: null };
    };
    expect(await requestInvoice(ctx, sold.id, h.deps)).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
  });

  it('keeps virtual education outside the disabled-handling binding override', async () => {
    const sold = euroOrder({ currency: 'PLN', paidAt: '2027-01-02T10:00:00.000Z' });
    const h = crossBorderHarness({ enabled: false, coveredHistory: true, ossRegistered: false, courseSupplyClassification: 'virtual_education', order: sold });
    expect(await requestInvoice(ctx, sold.id, h.deps)).toMatchObject({ ok: true });
    expect(h.fake.writes).toEqual([]);
    expect(h.frozenXml()).toContain('<P_13_1>');
  });

  it.each([true, false])('keeps an existing invoice unchanged on manual and automatic retries with registration %s', async (ossRegistered) => {
    const sold = euroOrder({ currency: 'PLN', paidAt: '2027-01-02T10:00:00.000Z' });
    const h = crossBorderHarness({ enabled: false, ossRegistered, order: sold });
    const first = await requestInvoice(ctx, sold.id, h.deps);
    expect(first).toMatchObject({ ok: true });
    const covered = crossBorderHarness({ order: euroOrder({ id: 'covered', paidAt: '2027-01-01T10:00:00.000Z' }) });
    await issueAutoInvoiceOnPayment('tenant-1', euroOrder({ id: 'covered', paidAt: '2027-01-01T10:00:00.000Z' }), covered.deps);
    const registered = covered.fake.stored.get('covered');
    if (registered === undefined) throw new Error('Missing covered sale');
    h.fake.stored.set('covered', registered);
    const xml = h.frozenXml();
    const eventCount = h.events.length;
    expect(await requestInvoice(ctx, sold.id, h.deps)).toEqual(first);
    expect(await issueAutoInvoiceOnPayment('tenant-1', sold, h.deps)).toEqual({ status: 'done' });
    expect(h.frozenXml()).toBe(xml);
    expect(h.fake.stored.has(sold.id)).toBe(false);
    expect(h.invoices).toHaveLength(1);
    expect(h.events).toHaveLength(eventCount);
    h.fake.stored.set(sold.id, { ...registered, orderId: sold.id, status: 'manual', manualReasons: [{ reason: 'oss_registration_ended', lineIndex: 0, country: 'DE' }] });
    expect(await requestInvoice(ctx, sold.id, h.deps)).toEqual(first);
    expect(await issueAutoInvoiceOnPayment('tenant-1', sold, h.deps)).toEqual({ status: 'done' });
    expect(await previewKsefInvoice(ctx, sold.id, h.deps)).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
    expect(h.frozenXml()).toBe(xml);
    expect(h.events).toHaveLength(eventCount);
  });

  it.each(['2026-12-31T22:59:59.000Z', '2026-12-31T23:00:00.000Z'])('keeps domestic invoice treatment with handling off and no covered history at %s', async (paidAt) => {
    const sold = euroOrder({ currency: 'PLN', billing, paidAt });
    const h = crossBorderHarness({ enabled: false, order: sold });
    expect(await requestInvoice(ctx, sold.id, h.deps)).toMatchObject({ ok: true });
    expect(h.fake.writes).toEqual([]);
    expect(h.cardCountryReads).toEqual([]);
    expect(h.frozenXml()).toContain('<P_13_1>');
    expect(h.frozenXml()).not.toContain('<P_13_5>');
  });

  it('keeps refusing foreign-currency orders while the workspace has cross-border VAT off and no decision is stored', async () => {
    const h = crossBorderHarness({ enabled: false });

    expect(await requestInvoice(ctx, 'order-1', h.deps)).toEqual(err(validation('KSeF invoices require an order ledger amount in PLN')));
    expect(h.fake.writes).toEqual([]);
  });

  it('keeps applying a stored decision after the workspace turns cross-border VAT off', async () => {
    const h = crossBorderHarness();
    expect(await issueAutoInvoiceOnPayment('tenant-1', euroOrder(), h.deps)).toEqual({ status: 'done' });
    const disabled = crossBorderHarness({ enabled: false });
    const decided = h.fake.stored.get('order-1');
    if (decided === undefined) throw new Error('Expected a stored decision');
    disabled.fake.stored.set('order-1', decided);

    expect(await requestInvoice(ctx, 'order-1', disabled.deps)).toMatchObject({ ok: true });
    expect(disabled.frozenXml()).toContain('<KodWaluty>EUR</KodWaluty>');
    expect(disabled.fake.writes).toEqual([]);
  });
});
