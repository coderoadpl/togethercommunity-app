import { once } from 'node:events';
import { createServer } from 'node:http';

import { describe, expect, it, onTestFinished } from 'vitest';

import { createIfirmaInvoicing } from '../adapters/invoicing/ifirma.js';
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
  billing: { nip: '5260250274', companyName: 'Buyer Company', address: 'Main 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' },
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

const invoiceDepsSendingTo = (createUrl: string) => {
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
    invoicing: createIfirmaInvoicing((_url, init) => fetch(createUrl, init)),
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

describe('iFirma create request answered with a redirect', () => {
  it.each([302, 307, 308])('sends one create request and stores an unknown creation for HTTP %i', async (status) => {
    const received: string[] = [];
    const server = createServer((request, response) => {
      received.push(`${String(request.method)} ${String(request.url)}`);
      response.writeHead(request.url === '/create' ? status : 404, { location: '/moved' }).end();
    });
    onTestFinished(() => { server.close(); });
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('The local server did not bind to a TCP port');
    const { deps, invoices } = invoiceDepsSendingTo(`http://127.0.0.1:${String(address.port)}/create`);

    const unknownCreation = { ok: false, error: { details: { invoiceRefusal: 'provider_create_uncertain' } } };
    expect(await requestInvoice(ctx, order.id, deps)).toMatchObject(unknownCreation);
    expect(await requestInvoice(ctx, order.id, deps)).toMatchObject(unknownCreation);

    expect(received).toEqual(['POST /create']);
    expect(invoices).toMatchObject([{ status: 'failed', providerInvoiceId: null, error: 'provider_create_uncertain' }]);
  });
});
