import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createFakeShipxClient, fakeShipxShipmentId, fakeShipxTrackingNumber } from '#adapters/shipx/fake.js';
import { ok, orderListItemSchema, shipxOrderViewSchema, shipxSettingsViewSchema, type Identity, type OrderListItem, type Tenant } from '#core/domain/index.js';
import type { OrderFulfilmentRepository, ShipmentTrackingRepository } from '#core/server/index.js';
import { surfaceOriginsFixture } from '#core/server/testing/surface-origin-fakes.js';
import { createInMemoryTenantDomainRepository } from '#core/server/testing/tenant-domain-fakes.js';
import { createTenantSecretRepositoryFake } from '#core/server/testing/tenant-secret-fake.js';
import { createShipxSettingsRepositoryFake, createShipxShipmentRepositoryFake, shipmentRecord, workspaceShipxConfig } from '#core/server/testing/shipx-fakes.js';

import type { AppVars } from './app-vars.js';
import { requestOriginGuard } from './request-origin.js';
import { registerShipxWebhookReceiver, registerShipxWebhookSettings } from './shipx-webhook-routes.js';
import { registerShipxRoutes } from './shipx-routes.js';

const identity = (staffRole: 'owner' | 'admin' | null): Identity => ({
  userId: 'staff', email: 'staff@example.org', name: 'Staff', emailVerified: true, image: null,
  tenantAccess: staffRole === null ? 'member' : 'staff', tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole,
  memberId: staffRole === null ? 'member' : null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
});

const order = (mode: 'live' | 'test'): OrderListItem => orderListItemSchema.parse({
  id: 'order-1', tenantId: 'workspace', memberId: 'member', productId: 'stand', priceId: null, kind: 'one_time', status: 'paid', mode,
  amountCents: 7398, currency: 'PLN', provider: 'stripe', providerObjectIds: {}, couponId: null, discountCents: 0,
  createdAt: '2026-11-04T09:00:00.000Z', paidAt: '2026-11-04T09:01:00.000Z', memberEmail: 'buyer@example.org', memberName: 'Buyer',
  productTitle: 'Printed stand', couponCode: null, fulfilmentStatus: 'to_pack',
  shipping: {
    rateId: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost',
    pickupPoint: { provider: 'inpost', code: 'WAW01M', name: null, address: null },
    address: { name: 'Jane Buyer', line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' },
    phone: '+48500000000',
  },
});

const secretCrypto = {
  encrypt: (plaintext: string) => ({ ciphertext: plaintext, iv: 'iv', authTag: 'tag' }),
  decrypt: (input: { ciphertext: string }) => ok(input.ciphertext),
};

const workspace: Tenant = { id: 'workspace', slug: 'workspace', name: 'Workspace', status: 'active', plan: 'hosted', contentVersion: 1 };

const originGuard = (tenantDomains = createInMemoryTenantDomainRepository()) => requestOriginGuard({
  appBaseUrl: 'https://app.together.test',
  deploymentAuthOrigins: [],
  baseDomain: 'together.test',
  platformHost: null,
  singleTenantMode: false,
  tenants: {
    findById: async (id) => (id === workspace.id ? workspace : null),
    findBySlug: async (slug) => (slug === workspace.slug ? workspace : null),
    findSole: async () => workspace,
    findSettings: async () => null,
    changeSettings: async () => null,
    createTenantWithOwnerGrant: async () => null,
    hasAny: async () => true,
  },
  tenantDomains,
  surfaceOrigins: {
    appBaseUrl: 'https://app.together.test',
    baseDomain: 'together.test',
    singleTenantMode: false,
    tenantDomains,
    surfaceAssignments: { listByTenant: async () => [] },
  },
  authPort: { getAuthenticatedUser: async (headers) => (headers.get('cookie')?.includes('session=valid') === true ? { sessionId: 'session', userId: 'staff', email: 'staff@example.org', name: 'Staff', emailVerified: true, image: null } : null) },
});

const spiedClient = () => {
  const client = createFakeShipxClient();
  const spies = {
    createShipment: vi.spyOn(client, 'createShipment'),
    getShipment: vi.spyOn(client, 'getShipment'),
    fetchLabel: vi.spyOn(client, 'fetchLabel'),
  };
  return { client, spies };
};

const harness = (options: { staffRole?: 'owner' | 'admin' | null; mode?: 'live' | 'test'; guarded?: boolean; deployment?: 'fake' | 'real'; impersonating?: boolean } = {}) => {
  const secrets = createTenantSecretRepositoryFake();
  const stored = order(options.mode ?? 'test');
  const real = spiedClient();
  const fake = spiedClient();
  const carrier = fake.spies;
  const shipments = createShipxShipmentRepositoryFake();
  const shipxSettings = createShipxSettingsRepositoryFake({}, { tenantSecrets: secrets.repository }).repository;
  const writes = {
    refreshUnclaimed: vi.spyOn(shipments.repository, 'refreshUnclaimed'),
    markLabelFetched: vi.spyOn(shipments.repository, 'markLabelFetched'),
  };
  const ship = vi.fn<OrderFulfilmentRepository['ship']>(async (_tenantId, input) => ok({ ...stored, fulfilmentStatus: 'shipped', shipment: input.shipment }));
  const tracking: ShipmentTrackingRepository = {
    record: vi.fn(async () => true),
    list: vi.fn(async () => []),
    listInStoredOrder: vi.fn(async () => []),
    listDueShipx: vi.fn(async () => []),
    scheduleShipx: vi.fn(async () => undefined),
    settleShipx: vi.fn(async () => undefined),
    findShipxWebhook: vi.fn(async () => null),
    findShipxShipment: vi.fn(async () => null),
    rotateShipxWebhook: vi.fn(async () => true),
    readShipxWebhook: vi.fn(async () => null),
  };
  const dispatchCarrier = vi.fn(async () => ok({ order: stored }));
  const app = new Hono<AppVars>();
  const clock = { nowIso: () => '2026-11-08T10:00:00.000Z' };
  const webhook = {
    shipx: { real: real.client, fake: fake.client }, shipxConfig: workspaceShipxConfig(secrets.repository, shipxSettings),
    shipxShipments: shipments.repository, secretCrypto, tracking, dispatchCarrier, clock,
    orderDetails: { findById: async () => stored }, studioOrigin: async () => 'https://workspace.example.org', webhookOrigin: async () => 'https://workspace.example.org',
    signer: { fingerprint: () => 'a'.repeat(64) }, hashCapability: () => 'hash', randomState: () => 'nonce',
    limiter: { clock, buckets: { claim: vi.fn(async () => true), purgeExpired: async () => 0 } }, verifySignature: () => false,
  };
  registerShipxWebhookReceiver(app, webhook, null);
  if (options.guarded === true) app.use('/api/*', originGuard());
  app.use('*', async (c, next) => {
    c.set('identity', { ...identity(options.staffRole === undefined ? 'owner' : options.staffRole), staffGrantSource: 'direct' });
    c.set('sessionId', 'session');
    if (options.impersonating === true) c.set('impersonation', {
      id: 'impersonation', actorUserId: 'staff', actorEmail: 'staff@example.org', actorName: 'Staff', actorStaffRole: 'owner',
      subjectMemberId: 'member', subjectName: 'Member', expiresAt: '2026-11-08T11:00:00.000Z',
    });
    await next();
  });
  registerShipxWebhookSettings(app, webhook);
  const findOrder = vi.fn(async (tenantId: string, id: string) => tenantId === stored.tenantId && id === stored.id ? stored : null);
  registerShipxRoutes(app, {
    orderDetails: { findById: findOrder },
    orderFulfilment: { ship },
    products: { findByIds: async () => [] },
    tenantSecrets: secrets.repository,
    secretCrypto,
    shipxIntegration: {
      shipx: { real: options.deployment === 'real' ? real.client : null, fake: fake.client },
      secretCrypto,
      tracking,
      dispatchCarrier,
      shipxShipments: shipments.repository,
      shipxSettings,
      shipxConfig: workspaceShipxConfig(secrets.repository, shipxSettings),
      shipxSender: {
        read: async () => ({ state: 'absent' }),
        save: async () => undefined,
        saveIfNotInherited: async () => ({ status: 'saved' }),
      },
      wait: async () => undefined,
    },
    members: { findById: async () => null },
    tenants: { findSettings: async () => null },
    surfaceOrigins: surfaceOriginsFixture({ appBaseUrl: 'https://app.together.test', baseDomain: 'together.test', singleTenantMode: false }),
    ids: { nextId: () => `id-${String(Math.random()).slice(2)}` },
    clock: { nowIso: () => '2026-11-08T10:00:00.000Z' },
    dispatchEmail: vi.fn(),
  });
  const seed = () => shipments.rows.set(shipments.key('workspace', 'order-1'), shipmentRecord({ shipxShipmentId: '1001', status: 'offer_selected', environment: 'sandbox', organizationId: '5678' }));
  const events = async () => shipments.repository.listEvents('workspace', 'order-1');
  return { app, real: real.spies, ship, carrier, dispatchCarrier, tracking, findOrder, writes, seed, events, shipments, claim: webhook.limiter.buckets.claim };
};

const envelope = <S extends z.ZodTypeAny>(data: S) => z.object({ ok: z.literal(true), data });

const SLOT_CREDENTIALS = {
  sandbox: { organizationId: '5678', token: 'sandbox-token-5678' },
  production: { organizationId: '1234', token: 'production-token-1234' },
} as const;

const sender = { name: 'Anna Sender', email: 'shop@example.org', phone: '500600700', street: 'Factory Street', buildingNumber: '7', city: 'Warsaw', postCode: '00-001' };

const post = (app: Hono<AppVars>, body: unknown) => app.request('/api/integrations/shipx/configure', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const configure = (app: Hono<AppVars>, slots: ReadonlyArray<'sandbox' | 'production'> = ['sandbox']) =>
  post(app, { sender, ...Object.fromEntries(slots.map((slot) => [slot, SLOT_CREDENTIALS[slot]])) });

describe('InPost ShipX HTTP routes', () => {
  it('limits webhook reads and rotation to owner sessions on the canonical origin', async () => {
    const h = harness();
    await configure(h.app);
    const origin = 'https://workspace.example.org';
    const url = `${origin}/api/integrations/shipx/webhook?environment=sandbox`;
    const headers = { cookie: 'session=valid' };
    const read = await h.app.request(url, { headers });
    expect(read.status).toBe(200);
    expect(read.headers.get('cache-control')).toContain('no-store');
    expect(await read.json()).toMatchObject({ data: { url: null } });
    expect((await harness({ staffRole: 'admin' }).app.request(url, { headers })).status).toBe(403);
    expect((await h.app.request(url, { headers: { ...headers, authorization: 'Bearer test' } })).status).toBe(403);
    expect((await h.app.request(url.replace('workspace.', 'other.'), { headers })).status).toBe(403);
    const rotate = (source: string) => h.app.request(url, { method: 'POST', headers: { ...headers, origin: source, 'content-type': 'application/json' }, body: JSON.stringify({ environment: 'sandbox' }) });
    expect((await rotate('https://other.example.org')).status).toBe(403);
    expect(await (await rotate(origin)).json()).toMatchObject({ data: { url: `${origin}/api/webhooks/shipx/${'a'.repeat(64)}` } });
  });

  it('answers the Manager Paczek URL check only for an active capability without processing a notification', async () => {
    const h = harness();
    await configure(h.app);
    const path = `/api/webhooks/shipx/${'a'.repeat(64)}`;
    expect((await h.app.request(path)).status).toBe(404);
    const binding = { tenantId: 'workspace', environment: 'sandbox' as const, organizationId: '5678' };
    vi.mocked(h.tracking.findShipxWebhook).mockResolvedValueOnce({ ...binding, organizationId: '9999' }).mockResolvedValueOnce(binding);
    expect((await h.app.request(path)).status).toBe(404);
    const response = await h.app.request(path);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe('');
    expect(h.tracking.record).not.toHaveBeenCalled();
    expect(h.tracking.scheduleShipx).not.toHaveBeenCalled();
    expect(h.dispatchCarrier).not.toHaveBeenCalled();
  });

  it('rejects malformed probe capabilities before lookup and enforces both rate limits', async () => {
    const h = harness();
    const path = `/api/webhooks/shipx/${'a'.repeat(64)}`;
    expect((await h.app.request('/api/webhooks/shipx/invalid')).status).toBe(404);
    h.claim.mockResolvedValueOnce(false);
    expect((await h.app.request(path)).status).toBe(429);
    expect(h.tracking.findShipxWebhook).not.toHaveBeenCalled();
    vi.mocked(h.tracking.findShipxWebhook).mockResolvedValueOnce({ tenantId: 'workspace', environment: 'sandbox', organizationId: '5678' });
    h.claim.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await h.app.request(path)).status).toBe(429);
    expect(h.claim).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'shipx-webhook:workspace', key: 'workspace' }));
    expect(h.tracking.record).not.toHaveBeenCalled();
    expect(h.tracking.scheduleShipx).not.toHaveBeenCalled();
    expect(h.dispatchCarrier).not.toHaveBeenCalled();
  });

  it('rejects oversized webhook streams and invalid UTF-8 before parsing JSON', async () => {
    const h = harness();
    const send = (body: Uint8Array<ArrayBuffer>) => h.app.request(`/api/webhooks/shipx/${'a'.repeat(64)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
    });
    expect((await send(new Uint8Array(65_537))).status).toBe(413);
    expect((await send(new Uint8Array([255]))).status).toBe(400);
    expect(h.dispatchCarrier).not.toHaveBeenCalled();
  });

  it('configures one slot and never returns the token', async () => {
    const h = harness();
    const saved = await configure(h.app);
    expect(saved.status).toBe(200);
    const text = await saved.text();
    expect(text).not.toContain('sandbox-token-5678');
    expect(envelope(shipxSettingsViewSchema).parse(JSON.parse(text)).data).toMatchObject({
      sandbox: { configured: true, organizationId: { maskedPreview: '••••5678' }, token: { maskedPreview: '••••5678' } },
      production: { configured: false, organizationId: null, token: null },
    });
    const view = await h.app.request('/api/integrations/shipx');
    expect(await view.text()).not.toContain('sandbox-token-5678');
  });

  it.each([
    ['environment', { environment: 'production', organizationId: '1234', token: 'production-token-1234', sender }],
    ['credentials', { organizationId: '1234', token: 'production-token-1234' }],
    ['clear', { clearCredentials: true }],
  ])('refuses the previous top-level %s shape with validation and stores nothing', async (_shape, body) => {
    const h = harness();
    const refused = await post(h.app, body);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    const view = await h.app.request('/api/integrations/shipx');
    expect(envelope(shipxSettingsViewSchema).parse(await view.json()).data).toEqual({
      source: 'workspace',
      sender: null,
      lockerSendingMethod: 'parcel_locker',
      courierSendingMethod: 'pop',
      sandbox: { organizationId: null, token: null, configured: false },
      production: { organizationId: null, token: null, configured: false },
    });
  });

  it('creates the shipment of a test order with the fake client in a deployment without the real client, then serves the label as an attachment', async () => {
    const h = harness();
    await configure(h.app);
    const before = await h.app.request('/api/orders/order-1/shipx');
    expect(envelope(shipxOrderViewSchema).parse(await before.json()).data).toMatchObject({ available: true, environment: 'sandbox', service: 'inpost_locker_standard' });

    const created = await h.app.request('/api/orders/order-1/shipx', { method: 'POST' });
    expect(created.status).toBe(200);
    const tracking = fakeShipxTrackingNumber(fakeShipxShipmentId('order-1'));
    expect(h.ship).not.toHaveBeenCalled();
    const dispatched = await h.app.request('/api/orders/order-1/shipx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ markShipped: true }) });
    expect(dispatched.status).toBe(200);
    expect(h.ship).toHaveBeenCalledTimes(1);
    expect(h.ship.mock.calls[0]?.[1].shipment).toMatchObject({ carrier: 'inpost', trackingNumber: tracking });
    expect(h.carrier.createShipment.mock.calls[0]?.[0]).toEqual({ environment: 'sandbox', ...SLOT_CREDENTIALS.sandbox });
    expect(h.real.createShipment).not.toHaveBeenCalled();

    const label = await h.app.request('/api/orders/order-1/shipx/label', { method: 'POST' });
    expect(label.status).toBe(200);
    expect(label.headers.get('content-type')).toBe('application/pdf');
    expect(label.headers.get('content-disposition')).toBe(`attachment; filename="inpost-${tracking}.pdf"`);
    expect(label.headers.get('cache-control')).toBe('private, no-store');
    expect(new TextDecoder().decode((await label.arrayBuffer()).slice(0, 5))).toBe('%PDF-');
  });

  it('sends the chosen parcel template and method to ShipX and uses defaults without them', async () => {
    const createWith = async (init: RequestInit) => {
      const h = harness();
      await configure(h.app);
      const response = await h.app.request('/api/orders/order-1/shipx', { method: 'POST', ...init });
      const body: unknown = await response.json();
      return { status: response.status, body, requests: h.carrier.createShipment.mock.calls.map((call) => call[1]) };
    };
    const json = (body: unknown): RequestInit => ({ headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

    expect(await createWith(json({ orderId: 'order-1', parcelTemplate: 'large', sendingMethod: 'pop' }))).toMatchObject({ status: 200, requests: [{ parcelTemplate: 'large', sendingMethod: 'pop' }] });
    expect(await createWith({})).toMatchObject({ status: 200, requests: [{ parcelTemplate: 'medium', sendingMethod: 'parcel_locker' }] });
    expect(await createWith(json({}))).toMatchObject({ status: 200, requests: [{ parcelTemplate: 'medium', sendingMethod: 'parcel_locker' }] });
    expect(await createWith(json({ sendingMethod: 'branch' }))).toMatchObject({ status: 400, body: { ok: false, error: { code: 'validation' } }, requests: [] });
    expect(await createWith(json({ parcelTemplate: 'huge' }))).toMatchObject({ status: 400, body: { ok: false, error: { code: 'validation' } }, requests: [] });
    expect(await createWith({ headers: { 'content-type': 'application/json' }, body: '{' })).toMatchObject({ status: 400, body: { ok: false, error: { code: 'validation' } }, requests: [] });
  });

  it.each([
    ['test', 'sandbox'],
    ['live', 'production'],
  ] as const)('sends a %s order to the %s slot through the real client in a deployment that has one', async (mode, slot) => {
    const h = harness({ mode, deployment: 'real' });
    await configure(h.app, ['sandbox', 'production']);
    const created = await h.app.request('/api/orders/order-1/shipx', { method: 'POST' });
    expect(created.status).toBe(200);
    expect(h.real.createShipment.mock.calls.map((call) => call[0])).toEqual([{ environment: slot, ...SLOT_CREDENTIALS[slot] }]);
    expect(h.carrier.createShipment).not.toHaveBeenCalled();
    expect(h.shipments.rows.get(h.shipments.key('workspace', 'order-1'))).toMatchObject({ environment: slot, organizationId: SLOT_CREDENTIALS[slot].organizationId });
  });

  it.each([
    ['live', ['sandbox'], 'production'],
    ['test', ['production'], 'sandbox'],
  ] as const)('refuses a %s order whose slot is missing with HTTP 412 naming the slot, without calling ShipX', async (mode, slots, missing) => {
    const h = harness({ mode, deployment: 'real' });
    await configure(h.app, slots);
    const view = await h.app.request('/api/orders/order-1/shipx');
    expect(envelope(shipxOrderViewSchema).parse(await view.json()).data).toMatchObject({ available: false, reason: 'credentials_missing', environment: missing });
    const refused = await h.app.request('/api/orders/order-1/shipx', { method: 'POST' });
    expect(refused.status).toBe(412);
    expect(await refused.json()).toMatchObject({
      ok: false,
      error: { code: 'integration_not_configured', details: { state: 'setup_missing', reason: 'credentials_missing', environment: missing } },
    });
    expect(h.real.createShipment).not.toHaveBeenCalled();
    expect(h.carrier.createShipment).not.toHaveBeenCalled();
    expect(h.ship).not.toHaveBeenCalled();
  });

  it('discards only an unconfirmed attempt and requires order:write', async () => {
    const h = harness();
    const none = await h.app.request('/api/orders/order-1/shipx/discard', { method: 'POST' });
    expect(none.status).toBe(400);
    const member = harness({ staffRole: null });
    expect((await member.app.request('/api/orders/order-1/shipx/discard', { method: 'POST' })).status).toBe(403);
  });

  it('reports a missing configuration with HTTP 412 and keeps members out', async () => {
    const h = harness();
    const missing = await h.app.request('/api/orders/order-1/shipx', { method: 'POST' });
    expect(missing.status).toBe(412);
    expect(h.ship).not.toHaveBeenCalled();
    const member = harness({ staffRole: null });
    expect((await member.app.request('/api/orders/order-1/shipx/label', { method: 'POST' })).status).toBe(403);
    expect((await member.app.request('/api/orders/order-1/shipx/refresh', { method: 'POST' })).status).toBe(403);
    expect((await member.app.request('/api/integrations/shipx')).status).toBe(403);
  });

  it('keeps the owner-only configuration away from admins', async () => {
    const h = harness({ staffRole: 'admin' });
    expect((await configure(h.app)).status).toBe(403);
    expect((await h.app.request('/api/integrations/shipx')).status).toBe(200);
  });

  it('returns not found for a label before any shipment exists', async () => {
    const h = harness();
    const response = await h.app.request('/api/orders/order-1/shipx/label', { method: 'POST' });
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe('application/json');
  });

  it.each([[false, 'forbidden'], [true, 'impersonation_read_only']] as const)(
    'denies shipment history before reading the order for a member (impersonating: %s)', async (impersonating, code) => {
      const h = harness({ staffRole: null, impersonating });
      const response = await h.app.request('/api/orders/order-1/shipment-tracking');
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ ok: false, error: { code } });
      expect(h.findOrder).not.toHaveBeenCalled();
      expect(h.tracking.list).not.toHaveBeenCalled();
    },
  );

  it.each(['inpost_shipx', 'furgonetka'] as const)('omits internal %s account data from the admin history response', async (provider) => {
    const h = harness({ staffRole: 'admin' });
    const accountId = provider === 'inpost_shipx' ? '9876543210' : 'company-private';
    const observation = {
      id: 'event-1', provider, providerShipmentId: '123', providerEventId: JSON.stringify([provider, accountId, '123']),
      source: 'poll', trackingNumber: 'PARCEL123', status: 'in_transit', rawStatus: 'transit',
      occurredAt: '2026-11-08T10:00:00.000Z', receivedAt: '2026-11-08T10:10:00.000Z', shipped: true, emailQueued: true,
      details: { event: 'status_changed', accountId },
    } as const;
    vi.mocked(h.tracking.list).mockResolvedValueOnce([observation]);
    const response = await h.app.request('/api/orders/order-1/shipment-tracking');
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(body).toMatchObject({ ok: true, data: { events: [{ id: 'event-1', provider, shipped: true, emailQueued: true }] } });
    expect(JSON.stringify(body)).not.toContain('providerEventId');
    expect(JSON.stringify(body)).not.toContain(accountId);
  });

  it('only reads shipment history after finding the order in the staff workspace', async () => {
    const h = harness({ staffRole: 'admin' });
    const foreign = await h.app.request('/api/orders/other-tenant-order/shipment-tracking');
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(h.findOrder).toHaveBeenCalledWith('workspace', 'other-tenant-order');
    expect(h.tracking.list).not.toHaveBeenCalled();

    const own = await h.app.request('/api/orders/order-1/shipment-tracking');
    expect(own.status).toBe(200);
    expect(await own.json()).toEqual({ ok: true, data: { events: [] } });
    expect(h.tracking.list).toHaveBeenCalledWith('workspace', 'order-1');
  });
});

describe('InPost ShipX side effects stay behind POST and the request origin', () => {
  const crossSite = { cookie: 'session=valid', origin: 'https://evil.test', 'sec-fetch-site': 'cross-site' };
  const sameOrigin = { cookie: 'session=valid', origin: 'https://workspace.together.test', 'sec-fetch-site': 'same-origin' };
  const at = (path: string) => `https://workspace.together.test/api/orders/order-1/shipx${path}`;

  const untouched = async (h: ReturnType<typeof harness>) => {
    expect(h.carrier.getShipment).not.toHaveBeenCalled();
    expect(h.carrier.fetchLabel).not.toHaveBeenCalled();
    expect(h.writes.refreshUnclaimed).not.toHaveBeenCalled();
    expect(h.writes.markLabelFetched).not.toHaveBeenCalled();
    expect(await h.events()).toEqual([]);
    expect(h.shipments.rows.get(h.shipments.key('workspace', 'order-1'))).toMatchObject({ status: 'offer_selected', trackingNumber: null, labelFetchedAt: null });
  };

  it('serves the stored view of a shipment waiting for payment on GET without calling ShipX or writing', async () => {
    const h = harness();
    await configure(h.app);
    h.seed();
    const view = await h.app.request('/api/orders/order-1/shipx');
    expect(view.status).toBe(200);
    expect(envelope(shipxOrderViewSchema).parse(await view.json()).data.shipment).toMatchObject({ shipxShipmentId: '1001', status: 'offer_selected', trackingNumber: null });
    await untouched(h);
  });

  it('lets a cross-site cookie GET through the guard but reaches neither ShipX nor a write, and has no GET label route', async () => {
    const h = harness({ guarded: true });
    await configure(h.app);
    h.seed();
    expect((await h.app.request(at(''), { headers: crossSite })).status).toBe(200);
    expect((await h.app.request(at('/label'), { headers: crossSite })).status).toBe(404);
    await untouched(h);
  });

  it.each(['/refresh', '/label'])('rejects a cross-site cookie POST to %s before ShipX or the repository is reached', async (path) => {
    const h = harness({ guarded: true });
    await configure(h.app);
    h.seed();
    const response = await h.app.request(at(path), { method: 'POST', headers: crossSite });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ ok: false, error: { code: 'forbidden', message: 'Request origin is not allowed' } });
    await untouched(h);
  });

  it('refreshes the shipment and serves the label for a cookie POST from the workspace origin', async () => {
    const h = harness({ guarded: true });
    await configure(h.app);
    h.seed();
    const tracking = fakeShipxTrackingNumber('1001');
    const refreshed = await h.app.request(at('/refresh'), { method: 'POST', headers: sameOrigin });
    expect(refreshed.status).toBe(200);
    expect(envelope(shipxOrderViewSchema).parse(await refreshed.json()).data).toMatchObject({ available: true, shipment: { status: 'confirmed', trackingNumber: tracking } });
    expect(h.carrier.getShipment).toHaveBeenCalledTimes(1);
    const label = await h.app.request(at('/label'), { method: 'POST', headers: sameOrigin });
    expect(label.status).toBe(200);
    expect(label.headers.get('content-type')).toBe('application/pdf');
    expect(label.headers.get('content-disposition')).toBe(`attachment; filename="inpost-${tracking}.pdf"`);
    expect(label.headers.get('cache-control')).toBe('private, no-store');
    expect((await h.events()).map((event) => event.type)).toEqual(['status_refreshed', 'offer_bought', 'label_fetched']);
  });
});
