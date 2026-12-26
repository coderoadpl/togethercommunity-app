import { describe, expect, it, vi } from 'vitest';

import { ok, tenantSettingsSchema, type Invoice, type InvoiceEvent, type OrderListItem } from '#core/domain/index.js';
import { dispatchAutoInvoiceJobs, requestInvoice, type InvoiceDeps } from '#core/server/index.js';
import { inMemoryChangeSettings } from '#core/server/testing/tenant-settings-fake.js';
import { workspaceInvoicingConfigReader } from '#core/server/testing/payment-source-fake.js';

import { createIfirmaInvoicing } from './ifirma.js';

const now = '2026-11-15T10:00:00.000Z';

const billing = { nip: '5260250274', companyName: 'Buyer Company', address: 'Main 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };

const orderBase = {
  mode: 'live', tenantId: 'tenant-a', memberId: 'member-1', kind: 'one_time', status: 'paid', currency: 'PLN', provider: 'stripe',
  couponId: null, discountCents: 0, billing, attribution: null, paidAt: now, createdAt: now,
  memberEmail: 'buyer@example.com', memberName: 'Buyer', couponCode: null,
} as const;

const courseOrder: OrderListItem = {
  ...orderBase, id: 'order-course', productId: 'course-1', priceId: null, amountCents: 4900, productTitle: 'Course One',
  providerObjectIds: { checkoutSession: 'cs_live_golden1', paymentIntent: 'pi_golden1' }, salesLinkId: null,
  lines: [{ productId: 'course-1', name: 'Course One', productType: 'course', grossCents: 4900, netCents: 3984, vatCents: 916, vatRate: 23, vatExemptionBasis: null, vatExemptionBasisKind: null, issuedCount: null }],
};

const printedOrder: OrderListItem = {
  ...orderBase, id: 'order-printed', productId: 'printed-1', priceId: 'price-printed-1', amountCents: 4099, productTitle: 'Printed book',
  providerObjectIds: { checkoutSession: 'cs_live_golden1', paymentIntent: 'pi_golden1' }, salesLinkId: null,
  lines: [
    { productId: 'printed-1', name: 'Printed book', productType: 'physical', grossCents: 2100, netCents: 2000, vatCents: 100, vatRate: 5, vatExemptionBasis: null, vatExemptionBasisKind: null, issuedCount: 0 },
    { productId: 'shipping:courier', name: 'Courier', productType: 'shipping', grossCents: 1999, netCents: 1851, vatCents: 148, vatRate: 8, vatExemptionBasis: null, vatExemptionBasisKind: null, issuedCount: null },
  ],
};

const bundleOrder: OrderListItem = {
  ...orderBase, id: 'order-bundle', productId: 'course-1', priceId: null, amountCents: 8400, productTitle: 'Course One',
  providerObjectIds: { checkoutSession: 'cs_live_golden1', paymentIntent: 'pi_golden1' }, salesLinkId: 'link-1',
  lines: [
    { productId: 'course-1', name: 'Course One', productType: 'course', priceId: 'price-course-1', grossCents: 4900, netCents: 3984, vatCents: 916, vatRate: 23, vatExemptionBasis: null, vatExemptionBasisKind: null, issuedCount: null },
    { productId: 'poster-1', name: 'Poster', productType: 'physical', priceId: 'price-poster-1', grossCents: 3500, netCents: 3241, vatCents: 259, vatRate: 8, vatExemptionBasis: null, vatExemptionBasisKind: null, issuedCount: 0 },
  ],
};

const ctx = {
  identity: {
    userId: 'user-1', email: 'owner@example.com', name: 'Owner', emailVerified: true, tenantAccess: 'staff' as const,
    tenantId: 'tenant-a', tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner' as const, memberId: null, image: null,
    memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  },
};

const goldenCaptureAnswer = () => Response.json({ response: { Kod: 500, Informacja: 'Golden capture only' } }, { status: 500 });

const invoiceHarness = (
  provider: 'ifirma' | 'ksef',
  order: OrderListItem,
  answerCreate: (attempt: number) => Response = goldenCaptureAnswer,
) => {
  const invoices: Invoice[] = [];
  const events: InvoiceEvent[] = [];
  const ifirmaBodies: string[] = [];
  const xml: string[] = [];
  let ids = 0;
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.method !== 'POST') return Response.json({ response: { Kod: 0, PelnyNumer: 'FV/1/2026' } });
    ifirmaBodies.push(await request.text());
    return answerCreate(ifirmaBodies.length);
  };
  const settings = tenantSettingsSchema.parse({
    name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null, invoicingProvider: provider, invoiceVatMode: 'rate', invoiceVatRatePercent: 23,
    invoiceSellerName: 'Acme sp. z o.o.', invoiceSellerAddress: 'Prosta 1, 00-001 Warszawa', ksefSubmissionMode: 'automatic',
    autoIssueInvoices: true, autoIssueInvoiceScope: 'all',
  });
  const deps: InvoiceDeps = {
    invoices: {
      findById: async (_tenantId, id) => invoices.find((invoice) => invoice.id === id) ?? null,
      findCurrentByOrder: async (_tenantId, orderId) => invoices.find((invoice) => invoice.orderId === orderId) ?? null,
      findLatestRequestedEvent: async (_tenantId, invoiceId) =>
        events.findLast((event) => event.invoiceId === invoiceId && event.type === 'requested') ?? null,
      create: async (_tenantId, invoice, event) => { invoices.push(invoice); events.push(event); return true; },
      claimRetry: async (_tenantId, invoice, event) => {
        const index = invoices.findIndex((item) => item.id === invoice.id && item.status === 'failed');
        if (index < 0) return false;
        invoices[index] = invoice;
        events.push(event);
        return true;
      },
      update: async (_tenantId, invoice, event) => {
        const index = invoices.findIndex((item) => item.id === invoice.id);
        invoices[index] = invoice;
        events.push(event);
        return invoice;
      },
      appendEvent: async (_tenantId, event) => { events.push(event); },
      createFrozenKsef: async (_tenantId, invoice, event, artifact) => {
        invoices.push(invoice);
        events.push(event);
        xml.push(artifact.content);
        return true;
      },
      checkpointKsef: async (_tenantId, invoice) => invoice,
    },
    invoicing: createIfirmaInvoicing(fetcher, () => '2026-11-15'),
    orderDetails: { findById: async () => order },
    tenants: {
      findById: async () => null, findBySlug: async () => null, findSole: async () => null, hasAny: async () => true,
      findSettings: async () => settings, changeSettings: inMemoryChangeSettings(() => settings),
      createTenantWithOwnerGrant: async () => { throw new Error('unused'); },
    },
    tenantSecrets: {
      listByTenant: async () => [],
      findByKey: async (_tenantId, key) => ({
        id: key,
        tenantId: 'tenant-a',
        key,
        ciphertext: key === 'ifirma.invoiceApiKey'
          ? 'EAB0D8ACF3308F3B'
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
      upsert: async (_tenantId, value) => value,
      upsertMany: async (_tenantId, values) => [...values],
      delete: async () => false,
    },
    secretCrypto: { encrypt: (plaintext) => ({ ciphertext: plaintext, iv: 'iv', authTag: 'tag' }), decrypt: (stored) => ok(stored.ciphertext) },
    configSources: workspaceInvoicingConfigReader({
      tenants: { findSettings: async () => settings },
      tenantSecrets: {
        findByKey: async (_tenantId, key) => ({
          id: key,
          tenantId: 'tenant-a',
          key,
          ciphertext: key === 'ifirma.invoiceApiKey'
            ? 'EAB0D8ACF3308F3B'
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
      },
    }),
    ids: { nextId: () => `invoice-id-${String(++ids)}` },
    clock: { nowIso: () => now },
    crossBorder: null,
    ksef: {
      environment: 'test',
      credentials: { resolve: async (_tenantId, mode = 'live') => ok({ tenantId: 'tenant-a', credentialSlot: mode, token: 'ksef-token', contextNip: '5555555555' }) },
      numbers: { allocate: async (_tenantId, input) => ok({ p2: `FV/${String(input.year)}/000001`, sequence: 1 }) },
      artifacts: { findByKey: async () => null, store: async () => true },
      hash: { sha256: () => 'a'.repeat(64) },
      validator: { validate: async () => ok(undefined) },
      client: {
        validateCredentials: async () => ok({ diagnostic: 'unused' }),
        openSession: async () => ok({ sessionReference: 'session-1' }),
        submitInvoice: async () => ok({ invoiceReference: 'invoice-reference-1' }),
        listSessionInvoices: async () => ok([]),
        getInvoiceStatus: async () => ok({ code: 150, description: 'Processing', details: [], extensions: {}, ksefNumber: null, acquisitionAt: null, invoicingAt: null, permanentStorageAt: null }),
        downloadUpo: async () => ok('<upo/>'),
        verifyDuplicateOriginal: async () => ok(false),
        closeSession: async () => ok(undefined),
      },
    },
  };
  deps.invoices.withInvoiceOrderLock = async (_tenantId, _orderId, work) => {
    if (deps.ksef === undefined) throw new Error('KSeF test dependencies missing');
    return work({
      order,
      invoices: deps.invoices,
      numbers: deps.ksef.numbers,
      listInvoiceRecords: async () => invoices,
      writeBillingCorrection: async () => { throw new Error('Unexpected billing correction'); },
    });
  };
  return { deps, events, ifirmaBodies, invoices, xml };
};

const ifirmaRefused = {
  ok: false,
  error: { code: 'validation', message: 'iFirma could not issue the invoice. Check the account configuration and invoice data. iFirma says: Golden capture only' },
};

describe('iFirma payload of legacy orders', () => {
  it('sends one position from the order total for a one-line order', async () => {
    const h = invoiceHarness('ifirma', courseOrder);
    expect(await requestInvoice(ctx, courseOrder.id, h.deps)).toStrictEqual(ifirmaRefused);
    expect(h.ifirmaBodies).toStrictEqual([
      '{"Zaplacono":49,"ZaplaconoNaDokumencie":49,"LiczOd":"BRT","NumerKontaBankowego":null,"DataWystawienia":"2026-11-15","DataSprzedazy":"2026-11-15","FormatDatySprzedazy":"DZN","TerminPlatnosci":null,"SposobZaplaty":"ELE","RodzajPodpisuOdbiorcy":"BWO","WidocznyNumerBdo":false,"Numer":null,"Pozycje":[{"StawkaVat":0.23,"Ilosc":1,"CenaJednostkowa":49,"NazwaPelna":"Course One","Jednostka":"szt.","PKWiU":"","TypStawkiVat":"PRC"}],"Kontrahent":{"Nazwa":"Buyer Company","Identyfikator":null,"PrefiksUE":null,"NIP":"5260250274","Ulica":"Main 1","KodPocztowy":"00-001","Kraj":"Polska","KodKraju":"PL","Miejscowosc":"Warsaw","OsobaFizyczna":false}}',
    ]);
    expect(h.events.find((event) => event.type === 'requested')?.meta).toStrictEqual({
      vat: { kind: 'rate', percent: 23 },
      positions: [{ name: 'Course One', grossCents: 4900, netCents: 3984, vatCents: 916, vat: { kind: 'rate', percent: 23 } }],
    });
  });

  it('sends one position per line for a single product with a delivery line', async () => {
    const h = invoiceHarness('ifirma', printedOrder);
    expect(await requestInvoice(ctx, printedOrder.id, h.deps)).toStrictEqual(ifirmaRefused);
    expect(h.ifirmaBodies).toStrictEqual([
      '{"Zaplacono":40.99,"ZaplaconoNaDokumencie":40.99,"LiczOd":"BRT","NumerKontaBankowego":null,"DataWystawienia":"2026-11-15","DataSprzedazy":"2026-11-15","FormatDatySprzedazy":"DZN","TerminPlatnosci":null,"SposobZaplaty":"ELE","RodzajPodpisuOdbiorcy":"BWO","WidocznyNumerBdo":false,"Numer":null,"Pozycje":[{"StawkaVat":0.05,"Ilosc":1,"CenaJednostkowa":21,"NazwaPelna":"Printed book","Jednostka":"szt.","PKWiU":"","TypStawkiVat":"PRC"},{"StawkaVat":0.08,"Ilosc":1,"CenaJednostkowa":19.99,"NazwaPelna":"Courier","Jednostka":"szt.","PKWiU":"","TypStawkiVat":"PRC"}],"Kontrahent":{"Nazwa":"Buyer Company","Identyfikator":null,"PrefiksUE":null,"NIP":"5260250274","Ulica":"Main 1","KodPocztowy":"00-001","Kraj":"Polska","KodKraju":"PL","Miejscowosc":"Warsaw","OsobaFizyczna":false}}',
    ]);
    expect(h.events.find((event) => event.type === 'requested')?.meta).toStrictEqual({
      vat: { kind: 'rate', percent: 5 },
      positions: [
        { name: 'Printed book', grossCents: 2100, netCents: 2000, vatCents: 100, vat: { kind: 'rate', percent: 5 } },
        { name: 'Courier', grossCents: 1999, netCents: 1851, vatCents: 148, vat: { kind: 'rate', percent: 8 } },
      ],
    });
  });

  it('sends one position per line for a multi-line sales-link order', async () => {
    const h = invoiceHarness('ifirma', bundleOrder);
    expect(await requestInvoice(ctx, bundleOrder.id, h.deps)).toStrictEqual(ifirmaRefused);
    expect(h.ifirmaBodies).toStrictEqual([
      '{"Zaplacono":84,"ZaplaconoNaDokumencie":84,"LiczOd":"BRT","NumerKontaBankowego":null,"DataWystawienia":"2026-11-15","DataSprzedazy":"2026-11-15","FormatDatySprzedazy":"DZN","TerminPlatnosci":null,"SposobZaplaty":"ELE","RodzajPodpisuOdbiorcy":"BWO","WidocznyNumerBdo":false,"Numer":null,"Pozycje":[{"StawkaVat":0.23,"Ilosc":1,"CenaJednostkowa":49,"NazwaPelna":"Course One","Jednostka":"szt.","PKWiU":"","TypStawkiVat":"PRC"},{"StawkaVat":0.08,"Ilosc":1,"CenaJednostkowa":35,"NazwaPelna":"Poster","Jednostka":"szt.","PKWiU":"","TypStawkiVat":"PRC"}],"Kontrahent":{"Nazwa":"Buyer Company","Identyfikator":null,"PrefiksUE":null,"NIP":"5260250274","Ulica":"Main 1","KodPocztowy":"00-001","Kraj":"Polska","KodKraju":"PL","Miejscowosc":"Warsaw","OsobaFizyczna":false}}',
    ]);
    expect(h.events.find((event) => event.type === 'requested')?.meta).toStrictEqual({
      vat: { kind: 'rate', percent: 23 },
      positions: [
        { name: 'Course One', grossCents: 4900, netCents: 3984, vatCents: 916, vat: { kind: 'rate', percent: 23 } },
        { name: 'Poster', grossCents: 3500, netCents: 3241, vatCents: 259, vat: { kind: 'rate', percent: 8 } },
      ],
    });
  });
});

describe('iFirma retry after a create answer', () => {
  const answer = (status: number, body: string) => () => new Response(body, { status });
  const code = (status: number, Kod: number) => () => Response.json({ response: { Kod, Informacja: 'provider detail' } }, { status });
  const fields = (status: number, response: Record<string, unknown>) => () => Response.json({ response }, { status });
  const cutOff = (status: number) => () => new Response(new ReadableStream({
    start: (controller) => { controller.error(new Error('The connection closed before the end of the body')); },
  }), { status });
  const created = () => Response.json({ response: { Kod: 0, Identyfikator: 77 } });
  const behindBrokenBytes = (status: number, body: string) => () =>
    new Response(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body)]), { status });
  const confirmedCreation = '{"response":{"Kod":0,"Identyfikator":77}}';
  const runPaymentEventJobs = async (h: ReturnType<typeof invoiceHarness>, webhookEventIds: string[]) => {
    const pending = [...webhookEventIds];
    const complete = vi.fn().mockResolvedValue(true);
    const reschedule = vi.fn().mockResolvedValue(true);
    const result = await dispatchAutoInvoiceJobs({
      ...h.deps,
      jobs: {
        enqueue: async () => true,
        claimDue: async () => {
          const webhookEventId = pending.shift();
          return webhookEventId === undefined ? null : {
            id: `job-${webhookEventId}`, tenantId: 'tenant-a', webhookEventId, orderId: courseOrder.id, status: 'running',
            attempts: 1, nextAttemptAt: now, lockedAt: now, lastError: null, createdAt: now,
          };
        },
        reschedule,
        complete,
      },
    });
    return { result, complete, reschedule };
  };
  const verifyFirst = {
    ok: false,
    error: { message: expect.stringContaining('Verify the document in iFirma'), details: { invoiceRefusal: 'provider_create_uncertain' } },
  };

  it.each([
    { name: 'HTTP 500 without a readable body', first: answer(500, '') },
    { name: 'HTTP 502', first: answer(502, '<html>Bad Gateway</html>') },
    { name: 'HTTP 503', first: answer(503, '') },
    { name: 'HTTP 504', first: answer(504, '') },
    { name: 'HTTP 408', first: answer(408, '') },
    { name: 'code 100 with HTTP 200', first: code(200, 100) },
    { name: 'code 100 with HTTP 500', first: code(500, 100) },
    { name: 'code 100 with HTTP 401', first: code(401, 100) },
    { name: 'code 100 with HTTP 403', first: code(403, 100) },
    { name: 'code 0 with HTTP 502', first: code(502, 0) },
    { name: 'code 0 with HTTP 400', first: code(400, 0) },
    { name: 'an undocumented code with HTTP 200', first: code(200, 999) },
    { name: 'an undocumented code with HTTP 500', first: code(500, 999) },
    { name: 'an undocumented code with HTTP 502', first: code(502, 999) },
    { name: 'code 100 with HTTP 409', first: code(409, 100) },
    { name: 'code 0, an identifier and null information with HTTP 400', first: fields(400, { Kod: 0, Identyfikator: 77, Informacja: null }) },
    { name: 'code 0 and an identifier with HTTP 502', first: fields(502, { Kod: 0, Identyfikator: 77 }) },
    { name: 'code 100 and null information with HTTP 429', first: fields(429, { Kod: 100, Informacja: null }) },
    { name: 'an undocumented code and an identifier with HTTP 409', first: fields(409, { Kod: 999, Identyfikator: 77 }) },
    { name: 'a documented refusal code and an identifier with HTTP 200', first: fields(200, { Kod: 201, Identyfikator: '77' }) },
    { name: 'an identifier without a code with HTTP 404', first: fields(404, { Identyfikator: 77 }) },
    { name: 'an identifier without a code with HTTP 200', first: fields(200, { Identyfikator: 77 }) },
    { name: 'an identifier of another type with HTTP 400', first: fields(400, { Kod: 201, Identyfikator: { id: 77 } }) },
    { name: 'the text "0" as code with HTTP 400', first: fields(400, { Kod: '0' }) },
    { name: 'the text "0" as code and an identifier with HTTP 200', first: fields(200, { Kod: '0', Identyfikator: 77 }) },
    { name: 'the text "201" as code with HTTP 400', first: fields(400, { Kod: '201' }) },
    { name: 'code 0 and a blank identifier with HTTP 200', first: fields(200, { Kod: 0, Identyfikator: ' ' }) },
    { name: 'the identifier 0 without a code with HTTP 404', first: fields(404, { Identyfikator: 0 }) },
    { name: 'the identifier 0 and a documented refusal code with HTTP 200', first: fields(200, { Kod: 201, Identyfikator: 0 }) },
    { name: 'the code true with HTTP 400', first: fields(400, { Kod: true }) },
    { name: 'the code false with HTTP 400', first: fields(400, { Kod: false }) },
    { name: 'an object as code with HTTP 400', first: fields(400, { Kod: { value: 201 } }) },
    { name: 'a list as code with HTTP 400', first: fields(400, { Kod: [201] }) },
    { name: 'a documented refusal code and an identifier with HTTP 503', first: fields(503, { Kod: 201, Identyfikator: 77 }) },
    ...[200, 400, 503].flatMap((status) => [
      { name: 'an identifier next to the response', body: '{"response":{"Kod":201,"Informacja":null},"Identyfikator":77}' },
      { name: 'an identifier in a nested result', body: '{"response":{"Kod":201,"Informacja":null,"Wynik":{"Identyfikator":77}}}' },
      { name: 'an identifier repeated as null', body: '{"response":{"Kod":201,"Informacja":null,"Identyfikator":77,"Identyfikator":null}}' },
      { name: 'code 0 repeated as 201', body: '{"response":{"Kod":0,"Kod":201,"Informacja":null}}' },
      { name: 'a confirmed creation before a second response', body: '{"response":{"Kod":0,"Identyfikator":77},"response":{"Kod":201}}' },
      { name: 'a second, different identifier', body: '{"response":{"Kod":0,"Identyfikator":77},"Identyfikator":78}' },
      { name: 'a confirmed creation inside a list', body: `[${confirmedCreation}]` },
      { name: 'a confirmed creation inside a JSON string', body: JSON.stringify(confirmedCreation) },
    ].map(({ name, body }) => ({ name: `${name} with HTTP ${String(status)}`, first: answer(status, body) }))),
    ...[400, 401].map((status) => (
      { name: `a confirmed creation behind broken bytes with HTTP ${String(status)}`, first: behindBrokenBytes(status, confirmedCreation) }
    )),
    { name: 'an HTTP 400 body that is cut off', first: cutOff(400) },
    ...[200, 302, 400, 401, 502].map((status) => (
      { name: `an unfinished JSON object with HTTP ${String(status)}`, first: answer(status, '{"response":{"Kod":0,"Identyfikator":7') }
    )),
    { name: 'an unfinished JSON object after a line break with HTTP 400', first: answer(400, '\n{"response":{"Kod":201') },
    { name: 'an unreadable HTTP 200 body', first: answer(200, 'accepted') },
    { name: 'a timeout', first: () => { throw new DOMException('The operation timed out', 'TimeoutError'); } },
  ])('sends no second create request, by staff or by a job, after $name', async ({ first }) => {
    const h = invoiceHarness('ifirma', courseOrder, (attempt) => attempt === 1 ? first() : created());
    const issued = await requestInvoice(ctx, courseOrder.id, h.deps);
    const retried = await requestInvoice(ctx, courseOrder.id, h.deps);
    const { complete } = await runPaymentEventJobs(h, ['event-1', 'event-2']);

    expect(h.ifirmaBodies).toHaveLength(1);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(issued).toMatchObject(verifyFirst);
    expect(retried).toMatchObject(verifyFirst);
    expect(h.invoices).toMatchObject([{ status: 'failed', providerInvoiceId: null, error: 'provider_create_uncertain' }]);
    expect(h.events.filter((event) => event.type === 'requested')).toHaveLength(1);
  });

  it('sends no create request for an older technical failure without an identifier', async () => {
    const h = invoiceHarness('ifirma', courseOrder, created);
    h.invoices.push({
      id: 'older-invoice', tenantId: 'tenant-a', orderId: courseOrder.id, status: 'failed', provider: 'ifirma',
      providerInvoiceId: null, invoiceNumber: null, pdfUrl: null, error: 'integration_unavailable', issuedAt: null, createdAt: now,
    });
    h.events.push({
      id: 'older-request', tenantId: 'tenant-a', orderId: courseOrder.id, invoiceId: 'older-invoice', type: 'requested',
      error: null, meta: { vat: { kind: 'rate', percent: 23 } }, occurredAt: now,
    });

    const retried = await requestInvoice(ctx, courseOrder.id, h.deps);

    expect(h.ifirmaBodies).toHaveLength(0);
    expect(retried).toMatchObject(verifyFirst);
  });

  it.each([
    { name: 'HTTP 400', first: answer(400, '') },
    { name: 'HTTP 400 with an HTML page', first: answer(400, '<html>Bad Request</html>') },
    { name: 'HTTP 400 with a JSON object that has no response', first: answer(400, '{"message":"Bad Request"}') },
    { name: 'HTTP 400 with broken bytes before a JSON object without creation fields', first: behindBrokenBytes(400, '{"message":"Bad Request"}') },
    { name: 'validation code 201 with information that names the creation fields', first: fields(200, { Kod: 201, Informacja: 'Set "Kod": 0 and "Identyfikator": 77' }) },
    { name: 'validation code 201 with unknown extra fields', first: fields(200, { Kod: 201, Wynik: { PelnyNumer: null, KodKraju: 'PL' } }) },
    { name: 'HTTP 401', first: answer(401, '') },
    { name: 'HTTP 403', first: answer(403, '') },
    { name: 'HTTP 404', first: answer(404, 'Not Found') },
    { name: 'HTTP 429', first: answer(429, '') },
    { name: 'an undocumented code with HTTP 409', first: code(409, 999) },
    { name: 'a null code and a null identifier with HTTP 400', first: fields(400, { Kod: null, Identyfikator: null }) },
    { name: 'validation code 201 with a blank identifier and null information', first: fields(200, { Kod: 201, Identyfikator: '', Informacja: null }) },
    ...[101, 102, 200, 201, 202, 400, 401, 402, 403, 499, 500].flatMap((documented) => [
      { name: `documented code ${String(documented)} with HTTP 408`, first: code(408, documented) },
      { name: `documented code ${String(documented)} with HTTP 502`, first: code(502, documented) },
    ]),
    { name: 'validation code 201 with HTTP 200', first: code(200, 201) },
    { name: 'configuration code 202 with HTTP 503', first: code(503, 202) },
    { name: 'authentication code 403 with HTTP 500', first: code(500, 403) },
    { name: 'permission code 500 with HTTP 500', first: code(500, 500) },
  ])('creates the document on a retry after the refusal $name', async ({ first }) => {
    const h = invoiceHarness('ifirma', courseOrder, (attempt) => attempt === 1 ? first() : created());
    expect((await requestInvoice(ctx, courseOrder.id, h.deps)).ok).toBe(false);
    expect(h.invoices).toMatchObject([{ status: 'failed', providerInvoiceId: null }]);

    expect(await requestInvoice(ctx, courseOrder.id, h.deps)).toMatchObject({
      ok: true,
      value: { status: 'issued', providerInvoiceId: '77', invoiceNumber: 'FV/1/2026' },
    });
    expect(h.ifirmaBodies).toHaveLength(2);
  });

  it('completes a repeated payment-event job without a second create request', async () => {
    const h = invoiceHarness('ifirma', courseOrder, (attempt) => attempt === 1 ? answer(502, '')() : created());
    const { result, complete, reschedule } = await runPaymentEventJobs(h, ['event-1', 'event-2']);
    expect(result).toMatchObject({ ok: true, value: { processedCount: 2 } });
    expect(complete.mock.calls.map((call: unknown[]) => call[1])).toEqual(['job-event-1', 'job-event-2']);
    expect(reschedule).not.toHaveBeenCalled();
    expect(h.ifirmaBodies).toHaveLength(1);
    expect(h.invoices).toMatchObject([{ status: 'failed', error: 'provider_create_uncertain' }]);
  });
});

describe('FA(3) document of legacy orders', () => {
  it('renders one row from the order total for a one-line order', async () => {
    const h = invoiceHarness('ksef', courseOrder);
    expect((await requestInvoice(ctx, courseOrder.id, h.deps)).ok).toBe(true);
    expect(h.xml).toStrictEqual([
      '<?xml version="1.0" encoding="UTF-8"?>\n<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/"><Naglowek><KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza><WariantFormularza>3</WariantFormularza><DataWytworzeniaFa>2026-11-15T10:00:00.000Z</DataWytworzeniaFa><SystemInfo>Together</SystemInfo></Naglowek><Podmiot1><DaneIdentyfikacyjne><NIP>5555555555</NIP><Nazwa>Acme sp. z o.o.</Nazwa></DaneIdentyfikacyjne><Adres><KodKraju>PL</KodKraju><AdresL1>Prosta 1, 00-001 Warszawa</AdresL1></Adres></Podmiot1><Podmiot2><DaneIdentyfikacyjne><NIP>5260250274</NIP><Nazwa>Buyer Company</Nazwa></DaneIdentyfikacyjne><Adres><KodKraju>PL</KodKraju><AdresL1>Main 1, 00-001 Warsaw</AdresL1></Adres><JST>2</JST><GV>2</GV></Podmiot2><Fa><KodWaluty>PLN</KodWaluty><P_1>2026-11-15</P_1><P_2>FV/2026/000001</P_2><P_13_1>39.84</P_13_1><P_14_1>9.16</P_14_1><P_15>49.00</P_15><Adnotacje><P_16>2</P_16><P_17>2</P_17><P_18>2</P_18><P_18A>2</P_18A><Zwolnienie><P_19N>1</P_19N></Zwolnienie><NoweSrodkiTransportu><P_22N>1</P_22N></NoweSrodkiTransportu><P_23>2</P_23><PMarzy><P_PMarzyN>1</P_PMarzyN></PMarzy></Adnotacje><RodzajFaktury>VAT</RodzajFaktury><FaWiersz><NrWierszaFa>1</NrWierszaFa><P_7>Course One</P_7><P_8A>szt.</P_8A><P_8B>1</P_8B><P_9A>39.84</P_9A><P_11>39.84</P_11><P_12>23</P_12></FaWiersz></Fa></Faktura>\n',
    ]);
    expect(h.events.find((event) => event.type === 'frozen')?.meta).toStrictEqual({
      p2: 'FV/2026/000001',
      xmlSha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      vat: { kind: 'rate', percent: 23 },
      positions: [{ name: 'Course One', grossCents: 4900, netCents: 3984, vatCents: 916, vat: { kind: 'rate', percent: 23 } }],
    });
  });

  it('renders one row per line for a single product with a delivery line', async () => {
    const h = invoiceHarness('ksef', printedOrder);
    expect((await requestInvoice(ctx, printedOrder.id, h.deps)).ok).toBe(true);
    expect(h.xml).toStrictEqual([
      '<?xml version="1.0" encoding="UTF-8"?>\n<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/"><Naglowek><KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza><WariantFormularza>3</WariantFormularza><DataWytworzeniaFa>2026-11-15T10:00:00.000Z</DataWytworzeniaFa><SystemInfo>Together</SystemInfo></Naglowek><Podmiot1><DaneIdentyfikacyjne><NIP>5555555555</NIP><Nazwa>Acme sp. z o.o.</Nazwa></DaneIdentyfikacyjne><Adres><KodKraju>PL</KodKraju><AdresL1>Prosta 1, 00-001 Warszawa</AdresL1></Adres></Podmiot1><Podmiot2><DaneIdentyfikacyjne><NIP>5260250274</NIP><Nazwa>Buyer Company</Nazwa></DaneIdentyfikacyjne><Adres><KodKraju>PL</KodKraju><AdresL1>Main 1, 00-001 Warsaw</AdresL1></Adres><JST>2</JST><GV>2</GV></Podmiot2><Fa><KodWaluty>PLN</KodWaluty><P_1>2026-11-15</P_1><P_2>FV/2026/000001</P_2><P_13_2>18.51</P_13_2><P_14_2>1.48</P_14_2><P_13_3>20.00</P_13_3><P_14_3>1.00</P_14_3><P_15>40.99</P_15><Adnotacje><P_16>2</P_16><P_17>2</P_17><P_18>2</P_18><P_18A>2</P_18A><Zwolnienie><P_19N>1</P_19N></Zwolnienie><NoweSrodkiTransportu><P_22N>1</P_22N></NoweSrodkiTransportu><P_23>2</P_23><PMarzy><P_PMarzyN>1</P_PMarzyN></PMarzy></Adnotacje><RodzajFaktury>VAT</RodzajFaktury><FaWiersz><NrWierszaFa>1</NrWierszaFa><P_7>Printed book</P_7><P_8A>szt.</P_8A><P_8B>1</P_8B><P_9A>20.00</P_9A><P_11>20.00</P_11><P_12>5</P_12></FaWiersz><FaWiersz><NrWierszaFa>2</NrWierszaFa><P_7>Courier</P_7><P_8A>szt.</P_8A><P_8B>1</P_8B><P_9A>18.51</P_9A><P_11>18.51</P_11><P_12>8</P_12></FaWiersz></Fa></Faktura>\n',
    ]);
    expect(h.events.find((event) => event.type === 'frozen')?.meta).toStrictEqual({
      p2: 'FV/2026/000001',
      xmlSha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      vat: { kind: 'rate', percent: 5 },
      positions: [
        { name: 'Printed book', grossCents: 2100, netCents: 2000, vatCents: 100, vat: { kind: 'rate', percent: 5 } },
        { name: 'Courier', grossCents: 1999, netCents: 1851, vatCents: 148, vat: { kind: 'rate', percent: 8 } },
      ],
    });
  });

  it('renders one row per line for a multi-line sales-link order', async () => {
    const h = invoiceHarness('ksef', bundleOrder);
    expect((await requestInvoice(ctx, bundleOrder.id, h.deps)).ok).toBe(true);
    expect(h.xml).toStrictEqual([
      '<?xml version="1.0" encoding="UTF-8"?>\n<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/"><Naglowek><KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza><WariantFormularza>3</WariantFormularza><DataWytworzeniaFa>2026-11-15T10:00:00.000Z</DataWytworzeniaFa><SystemInfo>Together</SystemInfo></Naglowek><Podmiot1><DaneIdentyfikacyjne><NIP>5555555555</NIP><Nazwa>Acme sp. z o.o.</Nazwa></DaneIdentyfikacyjne><Adres><KodKraju>PL</KodKraju><AdresL1>Prosta 1, 00-001 Warszawa</AdresL1></Adres></Podmiot1><Podmiot2><DaneIdentyfikacyjne><NIP>5260250274</NIP><Nazwa>Buyer Company</Nazwa></DaneIdentyfikacyjne><Adres><KodKraju>PL</KodKraju><AdresL1>Main 1, 00-001 Warsaw</AdresL1></Adres><JST>2</JST><GV>2</GV></Podmiot2><Fa><KodWaluty>PLN</KodWaluty><P_1>2026-11-15</P_1><P_2>FV/2026/000001</P_2><P_13_1>39.84</P_13_1><P_14_1>9.16</P_14_1><P_13_2>32.41</P_13_2><P_14_2>2.59</P_14_2><P_15>84.00</P_15><Adnotacje><P_16>2</P_16><P_17>2</P_17><P_18>2</P_18><P_18A>2</P_18A><Zwolnienie><P_19N>1</P_19N></Zwolnienie><NoweSrodkiTransportu><P_22N>1</P_22N></NoweSrodkiTransportu><P_23>2</P_23><PMarzy><P_PMarzyN>1</P_PMarzyN></PMarzy></Adnotacje><RodzajFaktury>VAT</RodzajFaktury><FaWiersz><NrWierszaFa>1</NrWierszaFa><P_7>Course One</P_7><P_8A>szt.</P_8A><P_8B>1</P_8B><P_9A>39.84</P_9A><P_11>39.84</P_11><P_12>23</P_12></FaWiersz><FaWiersz><NrWierszaFa>2</NrWierszaFa><P_7>Poster</P_7><P_8A>szt.</P_8A><P_8B>1</P_8B><P_9A>32.41</P_9A><P_11>32.41</P_11><P_12>8</P_12></FaWiersz></Fa></Faktura>\n',
    ]);
    expect(h.events.find((event) => event.type === 'frozen')?.meta).toStrictEqual({
      p2: 'FV/2026/000001',
      xmlSha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      vat: { kind: 'rate', percent: 23 },
      positions: [
        { name: 'Course One', grossCents: 4900, netCents: 3984, vatCents: 916, vat: { kind: 'rate', percent: 23 } },
        { name: 'Poster', grossCents: 3500, netCents: 3241, vatCents: 259, vat: { kind: 'rate', percent: 8 } },
      ],
    });
  });
});
