import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import { text } from 'node:stream/consumers';
import { setImmediate as nextEventLoopTurn } from 'node:timers/promises';

import { describe, expect, it, onTestFinished } from 'vitest';

import { createIfirmaInvoicing, ifirmaAuthenticationHeader } from '../adapters/invoicing/ifirma.js';
import { ok, tenantSettingsSchema, type Invoice, type InvoiceEvent, type OrderListItem, type TenantSecret } from '../core/domain/index.js';
import { requestInvoice, type InvoiceDeps } from '../core/server/index.js';
import { workspaceInvoicingConfigReader } from '../core/server/testing/payment-source-fake.js';
import { createTenantSecretRepositoryFake } from '../core/server/testing/tenant-secret-fake.js';
import { inMemoryChangeSettings } from '../core/server/testing/tenant-settings-fake.js';

const now = '2026-11-15T10:00:00.000Z';
const tenantId = 'tenant-a';

const order: OrderListItem = {
  id: 'order-1', mode: 'live', tenantId, memberId: 'member-1', productId: 'course-1', priceId: null, kind: 'one_time', status: 'paid',
  amountCents: 4900, currency: 'PLN', provider: 'stripe', providerObjectIds: {}, couponId: null, discountCents: 0, attribution: null,
  billing: { nip: '5555555555', companyName: 'Café Company 🎓', address: 'Main 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' },
  paidAt: now, createdAt: now, memberEmail: 'buyer@example.com', memberName: 'Buyer', productTitle: 'Course One', couponCode: null,
};

const ctx = {
  identity: {
    userId: 'user-1', email: 'owner@example.com', name: 'Owner', emailVerified: true, tenantAccess: 'staff' as const,
    tenantId, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner' as const, memberId: null, image: null,
    memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  },
};

const secret = (key: TenantSecret['key'], ciphertext: string): TenantSecret =>
  ({ id: key, tenantId, key, ciphertext, iv: 'iv', authTag: 'tag', maskedPreview: '••••', updatedAt: now });

const invoiceDepsSendingTo = (createUrl: string, timeout = new AbortController()) => {
  const invoices: Invoice[] = [];
  const events: InvoiceEvent[] = [];
  const store = async (_tenantId: string, invoice: Invoice, event: InvoiceEvent) => {
    invoices.splice(0, invoices.length, invoice);
    events.push(event);
    return true;
  };
  const settings = tenantSettingsSchema.parse({
    name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null, invoicingProvider: 'ifirma', invoiceVatMode: 'rate', invoiceVatRatePercent: 23,
  });
  const tenants: InvoiceDeps['tenants'] = {
    findById: async () => null, findBySlug: async () => null, findSole: async () => null, hasAny: async () => true,
    findSettings: async () => settings, changeSettings: inMemoryChangeSettings(() => settings),
    createTenantWithOwnerGrant: async () => { throw new Error('unused'); },
  };
  const tenantSecrets = createTenantSecretRepositoryFake([
    secret('ifirma.invoiceApiKey', 'EAB0D8ACF3308F3B'),
    secret('ifirma.username', 'owner@example.com'),
  ]).repository;
  const deps: Omit<InvoiceDeps, 'crossBorder'> & { crossBorder: null } = {
    invoices: {
      findById: async () => invoices[0] ?? null,
      findCurrentByOrder: async () => invoices[0] ?? null,
      findLatestRequestedEvent: async () => events.findLast((event) => event.type === 'requested') ?? null,
      create: store,
      claimRetry: store,
      update: async (owner, invoice, event) => {
        await store(owner, invoice, event);
        return invoice;
      },
      appendEvent: async (_tenantId, event) => { events.push(event); },
    },
    invoicing: createIfirmaInvoicing((_url, init) => fetch(createUrl, { ...init, signal: timeout.signal })),
    orderDetails: { findById: async () => order },
    tenants,
    tenantSecrets,
    secretCrypto: { encrypt: (plaintext) => ({ ciphertext: plaintext, iv: 'iv', authTag: 'tag' }), decrypt: (stored) => ok(stored.ciphertext) },
    configSources: workspaceInvoicingConfigReader({ tenants, tenantSecrets }),
    ids: { nextId: () => `id-${String(events.length)}` },
    clock: { nowIso: () => now },
    crossBorder: null,
  };
  return { deps, invoices };
};

interface ReceivedRequest {
  line: string;
  headers: IncomingHttpHeaders;
  body: string;
  clientPort: number | undefined;
}

type Answer = (response: ServerResponse, timeout: AbortController) => void;

const reply = (status: number, response?: Record<string, unknown>, headers: Record<string, string> = {}): Answer => (outgoing) => {
  outgoing.writeHead(status, headers).end(response === undefined ? '' : JSON.stringify({ response }));
};
const replyThenEndConnection = (status: number, body: string, headers: string[] = []): Answer => (outgoing) => {
  outgoing.socket?.end([`HTTP/1.1 ${String(status)} Answer`, 'connection: close', ...headers, '', body].join('\r\n'));
};
const closeConnection: Answer = (outgoing) => { outgoing.destroy(); };
const timeOutWithoutAnswer: Answer = (_outgoing, timeout) => { timeout.abort(new DOMException('The operation timed out', 'TimeoutError')); };

const startServer = async (answerCreate: Answer, timeout = new AbortController()) => {
  const received: ReceivedRequest[] = [];
  const server = createServer((request, response) => {
    void text(request).then((body) => {
      received.push({
        line: `${String(request.method)} ${String(request.url)}`, headers: request.headers, body, clientPort: request.socket.remotePort,
      });
      if (request.url === '/create') answerCreate(response, timeout);
      else response.end('ok');
    });
  });
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The local server did not bind to a TCP port');
  return { origin: `http://127.0.0.1:${String(address.port)}`, received };
};

const unfinishedJson = '{"response":{"Kod":0,"Identyfikator":7';
const unknownCreation = { ok: false, error: { details: { invoiceRefusal: 'provider_create_uncertain' } } };

describe('iFirma create request on the wire', () => {
  it.each([
    { name: 'HTTP 302', answer: reply(302, undefined, { location: '/moved' }) },
    { name: 'HTTP 303', answer: reply(303, undefined, { location: '/moved' }) },
    { name: 'HTTP 307', answer: reply(307, undefined, { location: '/moved' }) },
    { name: 'HTTP 308', answer: reply(308, undefined, { location: '/moved' }) },
    { name: 'HTTP 408', answer: reply(408) },
    { name: 'HTTP 421 with code 0 and an identifier', answer: reply(421, { Kod: 0, Identyfikator: 77, Informacja: null }) },
    { name: 'HTTP 421 with code 100', answer: reply(421, { Kod: 100, Informacja: null }) },
    { name: 'HTTP 400 without a length that ends inside its JSON body', answer: replyThenEndConnection(400, unfinishedJson) },
    { name: 'HTTP 401 without a length that ends inside its JSON body', answer: replyThenEndConnection(401, unfinishedJson) },
    {
      name: 'HTTP 400 with a JSON body that is cut off at its declared length',
      answer: replyThenEndConnection(400, unfinishedJson, [`content-length: ${String(Buffer.byteLength(unfinishedJson))}`]),
    },
    { name: 'a connection closed after the request was read', answer: closeConnection },
    { name: 'a timeout', answer: timeOutWithoutAnswer },
  ])('arrives once, also after a retry, and stores an unknown creation for $name', async ({ answer }) => {
    const timeout = new AbortController();
    const { origin, received } = await startServer(answer, timeout);
    const { deps, invoices } = invoiceDepsSendingTo(`${origin}/create`, timeout);

    expect(await requestInvoice(ctx, order.id, deps)).toMatchObject(unknownCreation);
    expect(await requestInvoice(ctx, order.id, deps)).toMatchObject(unknownCreation);

    expect(received.map(({ line }) => line)).toEqual(['POST /create']);
    expect(invoices).toMatchObject([{ status: 'failed', providerInvoiceId: null, error: 'provider_create_uncertain' }]);
  });

  it('arrives once when a reused keep-alive connection closes after the request was read', async () => {
    const { origin, received } = await startServer(closeConnection);
    await (await fetch(`${origin}/warm-up`)).text();
    await nextEventLoopTurn();
    const { deps } = invoiceDepsSendingTo(`${origin}/create`);

    expect(await requestInvoice(ctx, order.id, deps)).toMatchObject(unknownCreation);

    expect(received.map(({ line }) => line)).toEqual(['GET /warm-up', 'POST /create']);
    expect(received[1]?.clientPort).toBe(received[0]?.clientPort);
  });

  it.each([
    { name: 'HTTP 421 without a body', answer: reply(421), error: 'validation' },
    { name: 'HTTP 400 with an HTML page and no length', answer: replyThenEndConnection(400, '<html>Bad Request</html>'), error: 'validation' },
    { name: 'HTTP 400 without a body and without a length', answer: replyThenEndConnection(400, ''), error: 'validation' },
    { name: 'HTTP 401', answer: reply(401, undefined, { 'www-authenticate': 'Basic realm="test"' }), error: 'integration_auth' },
  ])('arrives once and stores the refusal for $name', async ({ answer, error }) => {
    const { origin, received } = await startServer(answer);
    const { deps, invoices } = invoiceDepsSendingTo(`${origin}/create`);

    expect(await requestInvoice(ctx, order.id, deps)).toMatchObject({ ok: false, error: { code: error } });

    expect(received.map(({ line }) => line)).toEqual(['POST /create']);
    expect(invoices).toMatchObject([{ status: 'failed', providerInvoiceId: null, error }]);
  });

  it('carries the signed body with its byte length and without chunked encoding', async () => {
    const { origin, received } = await startServer(reply(400));
    const { deps } = invoiceDepsSendingTo(`${origin}/create`);
    await requestInvoice(ctx, order.id, deps);

    const [create] = received;
    if (create === undefined) throw new Error('No create request arrived');
    expect(JSON.parse(create.body)).toMatchObject({ Zaplacono: 49, Kontrahent: { Nazwa: 'Café Company 🎓' } });
    expect(create.headers).toMatchObject({
      'content-length': String(Buffer.byteLength(create.body)),
      'content-type': 'application/json; charset=UTF-8',
      authentication: ifirmaAuthenticationHeader(
        'https://www.ifirma.pl/iapi/fakturakraj.json',
        { username: 'owner@example.com', invoiceApiKey: 'EAB0D8ACF3308F3B' },
        create.body,
      ),
    });
    expect(create.headers).not.toHaveProperty('transfer-encoding');
  });
});
