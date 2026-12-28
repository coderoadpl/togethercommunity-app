import { describe, expect, it, vi } from 'vitest';
import { err, internal, ok, orderListItemSchema, type Identity, type OrderListItem, type TenantSecret } from '#core/domain/index.js';
import { FURGONETKA_CALLBACK_PATH, type FurgonetkaSlot } from '#core/domain/furgonetka.js';
import type { FurgonetkaConnection, FurgonetkaFulfilmentProvider, FurgonetkaPackage, FurgonetkaProvider, FurgonetkaQuoteProvider, FurgonetkaQuoteSigner, FurgonetkaSettingsStore, FurgonetkaState } from '../furgonetka-ports.js';
import { configureFurgonetka, createFurgonetkaMapClient, disconnectFurgonetka, finishFurgonetkaOAuth, getFurgonetkaSettings, listFurgonetkaServices, startFurgonetkaOAuth, type FurgonetkaSettingsDeps } from './furgonetka-settings.js';

import type { FurgonetkaClaim, FurgonetkaShipmentRecord, FurgonetkaShipmentRepository } from '../furgonetka-shipment-ports.js';
import type { OrderFulfilmentRepository } from '../order-fulfilment-ports.js';
import type { ShipmentTrackingEventInput } from '../shipment-tracking-ports.js';
import { createProviderWebhookOriginResolver, createSurfaceLinkResolver } from '../surface-links.js';
import { FOUR_SURFACE_HOSTS, PROVIDER_WEBHOOK_SCENARIOS, SURFACE_SCENARIOS, surfaceOriginsFixture, withoutAssignments } from '../testing/surface-origin-fakes.js';
import { acceptFurgonetkaRegulations, buyFurgonetkaShipment, getFurgonetkaSendingCode, getFurgonetkaShipment, readFurgonetkaLabel, refreshFurgonetkaShipment, type FurgonetkaPurchaseDeps } from './furgonetka-purchase.js';
import { confirmFurgonetkaQuote, quoteFurgonetkaShipment } from './furgonetka-fulfilment.js';
import { shipOrder } from './order-fulfilment.js';
import { dispatchFurgonetkaTracking, readFurgonetkaWebhook, receiveFurgonetkaWebhook, rotateFurgonetkaWebhook } from './furgonetka-webhook.js';
import type { FurgonetkaTrackingRepository } from '../furgonetka-tracking-ports.js';

const identity: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null,
  tenantAccess: 'staff', tenantId: 'tenant-one', tenantSlug: 'tenant-one', tenantName: 'Tenant', staffRole: 'owner', staffGrantSource: 'direct',
  memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: null,
};
const ctx = { identity };
const browser = { host: 'checkout.example.test', origin: 'https://checkout.example.test', sessionId: 'session-one' };
const app = { clientId: 'example-app-1234', clientSecret: 'example-secret-9876' };
const code = 'example-code';
const grant = { accessToken: 'example-access-token', refreshToken: 'example-refresh-token', expiresIn: 3600 };
const uuid = 'c0a8ad72-1a61-4d9a-afb9-7d1f45ea1038';
const sandbox = 'sandbox' as const;

const value = <T>(result: { ok: true; value: T } | { ok: false }): T => {
  if (!result.ok) throw new Error('Expected success');
  return result.value;
};

const harness = () => {
  let time = Date.UTC(2026, 10, 28);
  let id = 0;
  let loseCommit = false;
  const rows = new Map<string, { connection: FurgonetkaConnection; state: FurgonetkaState | null; credentials: TenantSecret[]; slot: FurgonetkaSlot }>();
  const fresh = (): FurgonetkaConnection => ({ generation: 'initial', attempt: null, defaults: null, companyId: null,
    grant: null, expiresAt: null, refreshVersion: 0, refreshClaimUntil: null, reconnectRequired: false, map: null, redirectUri: null });
  const origins = { studio: browser.origin, checkout: browser.origin, main: browser.origin };
  const read = (tenantId: string, slot: FurgonetkaSlot) => rows.get(`${tenantId}/${slot}`);
  const settings: FurgonetkaSettingsStore = {
    read: async (tenantId, slot) => structuredClone(read(tenantId, slot) ?? null),
    findStateSlot: async (tenantId, hash) => [...rows].find(([key, row]) => key.startsWith(`${tenantId}/`) && row.state?.hash === hash)?.[1].slot ?? null,
    change: async (tenantId, slot, apply) => {
      const previous = read(tenantId, slot);
      const row = structuredClone(previous ?? { connection: fresh(), state: null, credentials: [], slot });
      const next = apply(row.connection, row.credentials, row.state);
      if (!next.ok) return next;
      if (next.value.state !== undefined) row.state = next.value.state;
      if (next.value.credentials !== undefined) row.credentials = next.value.credentials;
      rows.set(`${tenantId}/${slot}`, row);
      if (loseCommit && previous?.connection.refreshClaimUntil != null && row.connection.refreshClaimUntil === null) {
        loseCommit = false;
        throw new Error('Snapshot committed but response was lost');
      }
      return ok(next.value.value);
    },
  };
  const defaults: FurgonetkaProvider = {
    authorize: (_slot, _app, redirectUri, state) => `${redirectUri}?${new URLSearchParams({ state })}`,
    exchange: async () => ok(grant), refresh: async () => ok({ ...grant, accessToken: 'example-new-access', refreshToken: 'example-new-refresh' }),
    company: async () => ok(42), services: async () => ok([]), listMapClients: async () => ok([]),
    lookupPoint: async () => ok({ kind: 'not_found' }),
    createMapClient: async () => ok({ uuid, apiKey: 'example-map-key' }),
  };
  const provider = {
    ...defaults, exchange: vi.fn(defaults.exchange), refresh: vi.fn(defaults.refresh), company: vi.fn(defaults.company),
    services: vi.fn(defaults.services), createMapClient: vi.fn(defaults.createMapClient), listMapClients: vi.fn(defaults.listMapClients),
  };
  const deps: FurgonetkaSettingsDeps = {
    store: settings, provider,
    clock: { nowIso: () => new Date(time).toISOString() }, ids: { nextId: () => `id-${++id}` },
    secretCrypto: { encrypt: (ciphertext) => ({ ciphertext, iv: 'fake', authTag: 'fake' }), decrypt: ({ ciphertext }) => ok(ciphertext) },
    studioOrigin: async () => origins.studio, checkoutOrigin: async () => origins.checkout, mainOrigin: async () => origins.main, randomState: () => `random-${++id}`, hashState: (state) => `hashed:${state}`, wait: async () => undefined,
  };
  const configure = (slot: FurgonetkaSlot = sandbox) => configureFurgonetka(ctx, { slot, app }, deps).then(value);
  const start = async (replace = false, slot: FurgonetkaSlot = sandbox) => new URL(value(await startFurgonetkaOAuth(ctx, browser, slot, replace, deps)).url).searchParams.get('state') ?? '';
  const finish = (state: string, current = browser, caller = ctx) => finishFurgonetkaOAuth(caller, current, { state, code }, deps);
  const connect = async (slot: FurgonetkaSlot = sandbox) => { await configure(slot); return value(await finish(await start(false, slot))); };
  return { deps, provider, configure, start, finish, connect, origins, advance: (ms: number) => { time += ms; },
    row: (slot: FurgonetkaSlot = sandbox) => read('tenant-one', slot), loseResponse: () => { loseCommit = true; } };
};

describe('Furgonetka settings and OAuth', () => {
  it('scopes each hash to tenant, session, actor and origin, consumes on first valid exchange and masks credentials', async () => {
    const h = harness();
    await h.configure();
    const state = await h.start();
    expect(h.row()?.state?.hash).toBe(`hashed:${state}`);
    expect((await h.finish(state, { ...browser, sessionId: 'other-session' })).ok).toBe(false);
    expect((await h.finish(state, { ...browser, origin: 'https://alias.example.test' })).ok).toBe(false);
    expect((await h.finish(state, browser, { identity: { ...identity, tenantId: 'tenant-two' } })).ok).toBe(false);
    expect((await h.finish(state, browser, { identity: { ...identity, userId: 'other-actor' } })).ok).toBe(false);
    expect((await h.finish(state, browser, { identity: { ...identity, staffRole: 'admin' } })).ok).toBe(false);
    expect(h.provider.exchange).not.toHaveBeenCalled();
    expect(await h.finish(state)).toMatchObject({ ok: true, value: { status: 'connected' } });
    expect((await h.finish(state)).ok).toBe(false);
    expect(h.provider.exchange).toHaveBeenCalledTimes(1);
    const settings = value(await getFurgonetkaSettings(ctx, h.deps));
    expect(settings.slots.sandbox).toMatchObject({ status: 'connected', companyId: 42, clientSecret: '••••9876' });
    expect(settings.slots.production.status).toBe('not_configured');
    expect(JSON.stringify(settings)).not.toMatch(/example-(?:access|refresh|secret)/);
  });

  it('asks for a new registration once Studio moves and clears it after a reconnect from the new Studio origin', async () => {
    const h = harness();
    await h.connect();
    expect(h.row()?.connection.redirectUri).toBe(`${browser.origin}${FURGONETKA_CALLBACK_PATH}`);
    expect(value(await getFurgonetkaSettings(ctx, h.deps)).slots.sandbox.registration).toBe('current');
    h.origins.studio = 'https://studio.example.test';
    const moved = value(await getFurgonetkaSettings(ctx, h.deps));
    expect(moved.redirectUri).toBe(`https://studio.example.test${FURGONETKA_CALLBACK_PATH}`);
    expect(moved.slots.sandbox).toMatchObject({ status: 'connected', registration: 'renew_required' });
    const studio = { host: 'studio.example.test', origin: 'https://studio.example.test', sessionId: browser.sessionId };
    const state = new URL(value(await startFurgonetkaOAuth(ctx, studio, sandbox, false, h.deps)).url).searchParams.get('state') ?? '';
    expect((await h.finish(state, studio)).ok).toBe(true);
    expect(value(await getFurgonetkaSettings(ctx, h.deps)).slots.sandbox.registration).toBe('current');
  });

  it.each(SURFACE_SCENARIOS)('registers the redirect on Studio and the map on Checkout with $name', async (scenario) => {
    const h = harness();
    const routing = { appBaseUrl: 'https://start.example.org', baseDomain: 'example.org', singleTenantMode: false };
    const tenants = { findById: async (id: string) => ({ id, slug: 'tenant-one', name: 'Tenant', status: 'active' as const, plan: 'hosted' as const, contentVersion: 1 }) };
    const link = createSurfaceLinkResolver(tenants, scenario.origins('tenant-one', routing));
    const deps: FurgonetkaSettingsDeps = { ...h.deps, studioOrigin: (tenantId) => link(tenantId, 'studio'), checkoutOrigin: (tenantId) => link(tenantId, 'checkout'), mainOrigin: (tenantId) => link(tenantId, 'main') };
    const hostOf = (surface: 'studio' | 'checkout') => scenario.host(surface, 'tenant-one.example.org');
    const studio = { host: hostOf('studio'), origin: `https://${hostOf('studio')}`, sessionId: browser.sessionId };
    await configureFurgonetka(ctx, { slot: sandbox, app }, deps).then(value);
    const authorize = new URL(value(await startFurgonetkaOAuth(ctx, studio, sandbox, false, deps)).url);
    expect(`${authorize.origin}${authorize.pathname}`).toBe(`${studio.origin}${FURGONETKA_CALLBACK_PATH}`);
    expect((await finishFurgonetkaOAuth(ctx, studio, { state: authorize.searchParams.get('state') ?? '', code }, deps)).ok).toBe(true);
    const settings = value(await getFurgonetkaSettings(ctx, deps));
    expect(settings).toMatchObject({ redirectUri: `${studio.origin}${FURGONETKA_CALLBACK_PATH}`, checkoutOrigin: `https://${hostOf('checkout')}` });
    expect(settings.slots.sandbox.registration).toBe('current');
  });

  it('compares a connection made before surfaces with the main-domain redirect', async () => {
    const h = harness();
    await h.connect();
    const row = h.row();
    if (row !== undefined) row.connection.redirectUri = null;
    h.origins.main = 'https://main.example.test';
    expect(value(await getFurgonetkaSettings(ctx, h.deps)).slots.sandbox.registration).toBe('renew_required');
    h.origins.studio = 'https://main.example.test';
    expect(value(await getFurgonetkaSettings(ctx, h.deps)).slots.sandbox.registration).toBe('current');
  });

  it('marks the map key as belonging to an old checkout origin and keeps it off the checkout', async () => {
    const h = harness();
    await h.connect();
    value(await createFurgonetkaMapClient(ctx, browser, sandbox, h.deps));
    h.origins.checkout = 'https://pay.example.test';
    const settings = value(await getFurgonetkaSettings(ctx, h.deps));
    expect(settings.checkoutOrigin).toBe('https://pay.example.test');
    expect(settings.slots.sandbox.map).toEqual({ origin: browser.origin, status: 'origin_changed', managed: true });
    expect((await configureFurgonetka(ctx, { slot: sandbox, map: { origin: browser.origin, apiKey: 'example-map-key' } }, h.deps)).ok).toBe(false);
  });

  it('rejects expired, superseded and changed-credential states while a denied reconnect keeps a healthy grant', async () => {
    const h = harness();
    await h.connect();
    const expired = await h.start();
    h.advance(600_000);
    expect((await h.finish(expired)).ok).toBe(false);
    const superseded = await h.start();
    const denied = await h.start();
    expect((await h.finish(superseded)).ok).toBe(false);
    expect((await finishFurgonetkaOAuth(ctx, browser, { state: denied }, h.deps)).ok).toBe(true);
    expect(h.row()?.connection.grant).not.toBeNull();
    const pending = await h.start();
    await h.configure();
    expect(h.row()?.state?.hash).toBe(`hashed:${pending}`);
    await configureFurgonetka(ctx, { slot: sandbox, app: { ...app, clientId: 'replacement' } }, h.deps);
    expect((await h.finish(pending)).ok).toBe(false);
    expect(h.provider.exchange).toHaveBeenCalledTimes(1);
    expect(h.row()?.connection.grant).toBeNull();
  });

  it('fences a delayed exchange against disconnect and requires explicit consent for a different company', async () => {
    const h = harness();
    await h.connect();
    h.provider.company.mockResolvedValue(ok(61));
    expect((await h.finish(await h.start())).ok).toBe(false);
    expect(h.row()?.connection.companyId).toBe(42);
    expect((await h.finish(await h.start(true))).ok).toBe(true);
    expect(h.row()?.connection.companyId).toBe(61);
    h.provider.exchange.mockImplementationOnce(async () => {
      await disconnectFurgonetka(ctx, browser, sandbox, h.deps);
      return ok(grant);
    });
    expect((await h.finish(await h.start())).ok).toBe(false);
    expect(h.row()?.connection.grant).toBeNull();
  });

  it('clears the selected grant and OAuth attempt but reports unconfirmed provider revocation', async () => {
    const h = harness();
    await h.connect();
    await h.configure('production');
    await h.finish(await h.start(false, 'production'));
    const pending = await h.start();
    const expected = ok({ disconnected: true, providerRevocation: 'unconfirmed' });
    expect(await disconnectFurgonetka(ctx, browser, sandbox, h.deps)).toEqual(expected);
    expect(h.row()).toMatchObject({ state: null, connection: { grant: null, expiresAt: null } });
    expect((await h.finish(pending)).ok).toBe(false);
    expect((await listFurgonetkaServices(ctx, sandbox, h.deps)).ok).toBe(false);
    expect(h.provider.services).not.toHaveBeenCalled();
    expect(await disconnectFurgonetka(ctx, browser, sandbox, h.deps)).toEqual(expected);
    expect(h.row('production')?.connection.grant).not.toBeNull();
  });

  it.each(['Sender\u0000name', 'Sender\ud800name'])('rejects unstorable sender defaults before updating the connection', async (name) => {
    const h = harness();
    expect(await configureFurgonetka(ctx, { slot: sandbox, defaults: {
      sender: { name, email: 'sender@example.test', phone: '+48500000001', street: 'Example Way 1', city: 'Example City', postcode: '00-002' },
      sendingPoints: {}, parcel: { lengthCm: 10, widthCm: 10, heightCm: 10, weightKg: 1 }, labelMode: 'printed',
    } }, h.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.row()).toBeUndefined();
  });

  it('rotates once across contenders and checks an ambiguous database commit without reusing the refresh token', async () => {
    const h = harness();
    await h.connect();
    h.advance(3_590_000);
    h.loseResponse();
    type Refresh = Awaited<ReturnType<FurgonetkaProvider['refresh']>>;
    let complete: (response: Refresh) => void = () => undefined;
    const pending = new Promise<Refresh>((resolve) => { complete = resolve; });
    h.provider.refresh.mockReturnValueOnce(pending);
    const first = listFurgonetkaServices(ctx, sandbox, h.deps);
    const contender = await listFurgonetkaServices(ctx, sandbox, h.deps);
    expect(contender.ok).toBe(false);
    complete(ok({ ...grant, accessToken: 'new-access', refreshToken: 'new-refresh' }));
    expect((await first).ok).toBe(true);
    expect((await listFurgonetkaServices(ctx, sandbox, h.deps)).ok).toBe(true);
    expect(h.provider.refresh).toHaveBeenCalledTimes(1);
  });

  it('never retries a possibly consumed token after provider response loss', async () => {
    const h = harness();
    await h.connect();
    h.advance(3_600_000);
    h.provider.refresh.mockResolvedValueOnce(err('ambiguous'));
    expect((await listFurgonetkaServices(ctx, sandbox, h.deps)).ok).toBe(false);
    expect((await listFurgonetkaServices(ctx, sandbox, h.deps)).ok).toBe(false);
    expect(h.provider.refresh).toHaveBeenCalledTimes(1);
    expect(value(await getFurgonetkaSettings(ctx, h.deps)).slots.sandbox.status).toBe('reconnect_required');
  });

  it('creates a map client once and never returns its key in the settings view', async () => {
    const h = harness();
    await h.connect();
    const first = value(await createFurgonetkaMapClient(ctx, browser, sandbox, h.deps));
    expect(first.map).toEqual({ origin: browser.origin, managed: true, status: 'configured' });
    expect(JSON.stringify(first)).not.toContain('example-map-key');
    expect((await createFurgonetkaMapClient(ctx, browser, sandbox, h.deps)).ok).toBe(true);
    expect(h.provider.createMapClient).toHaveBeenCalledExactlyOnceWith(sandbox, expect.objectContaining({ companyId: 42 }), browser.origin);
  });

  it('provisions only for the canonical origin and never auto-creates again after a lost response', async () => {
    const h = harness();
    await h.connect();
    h.provider.createMapClient.mockResolvedValueOnce(err('ambiguous'));
    expect((await createFurgonetkaMapClient(ctx, browser, sandbox, h.deps)).ok).toBe(false);
    h.advance(30_001);
    h.provider.listMapClients.mockResolvedValueOnce(ok([{ uuid, urls: [browser.origin], status: 'active' }]));
    expect((await createFurgonetkaMapClient(ctx, browser, sandbox, h.deps)).ok).toBe(false);
    expect(h.row()?.connection.map?.uuid).toBe(uuid);
    expect(h.provider.createMapClient).toHaveBeenCalledTimes(1);
    expect((await configureFurgonetka(ctx, { slot: sandbox, map: { origin: 'https://alias.example.test', apiKey: 'recovery-key' } }, h.deps)).ok).toBe(false);
    const configured = value(await configureFurgonetka(ctx, { slot: sandbox, map: { origin: browser.origin, apiKey: 'recovery-key' } }, h.deps));
    expect(configured.map).toEqual({ origin: browser.origin, managed: true, status: 'configured' });
    expect(JSON.stringify(configured)).not.toContain('recovery-key');
  });
});

const quoteOrder = orderListItemSchema.parse({
  id: 'order-1', tenantId: 'tenant-one', memberId: 'member-1', productId: 'order-item', priceId: null, kind: 'one_time',
  status: 'paid', amountCents: 2499, currency: 'PLN', provider: 'stripe', providerObjectIds: {}, couponId: null, discountCents: 0,
  createdAt: '2026-11-04T09:00:00.000Z', memberEmail: 'buyer@example.test', memberName: 'Example Receiver', productTitle: 'Example parcel', couponCode: null,
  mode: 'test', fulfilmentStatus: 'to_pack', shipping: {
    carrier: 'furgonetka', label: 'Delivery', rateId: 'rate', amountCents: 499, vatRatePercent: 23, pickupPoint: null,
    furgonetka: { companyId: 42, serviceId: 101, carrierCode: 'dpd', carrierLabel: 'DPD' }, phone: '+48500000000',
    address: { name: 'Example Receiver', line1: 'Example Road 5', line2: null, postalCode: '00-001', city: 'Example City', country: 'PL' },
  },
});

const setupQuote = async (slot: FurgonetkaSlot = sandbox) => {
  const h = harness();
  await h.connect(slot);
  value(await configureFurgonetka(ctx, { slot, defaults: {
    sender: { name: 'Example Sender', email: 'sender@example.test', phone: '+48500000001', street: 'Example Way 1', city: 'Example City', postcode: '00-002' },
    sendingPoints: { dpd: 'TEST01' }, parcel: { lengthCm: 10, widthCm: 10, heightCm: 10, weightKg: 1 }, labelMode: 'printed',
  } }, h.deps));
  const provider = {
    sendingPoint: vi.fn<FurgonetkaQuoteProvider['sendingPoint']>().mockResolvedValue(ok(true)),
    validatePackage: vi.fn<FurgonetkaQuoteProvider['validatePackage']>().mockResolvedValue(ok(null)),
    calculateGrossCents: vi.fn<FurgonetkaQuoteProvider['calculateGrossCents']>().mockResolvedValue(ok(1199)),
  };
  const signatures = new Map<string, string>();
  const sign = (message: string) => {
    const existing = signatures.get(message);
    if (existing !== undefined) return existing;
    const signature = (signatures.size + 1).toString(16).padStart(64, '0');
    signatures.set(message, signature);
    return signature;
  };
  const signer: FurgonetkaQuoteSigner = { fingerprint: sign, sign, verify: (message, signature) => signatures.get(message) === signature };
  const deps = { settings: h.deps, clock: h.deps.clock, orderDetails: { findById: vi.fn().mockResolvedValue(quoteOrder) }, provider, signer, shipments: { findByOrder: async () => null } };
  return { h, deps, quote: () => quoteFurgonetkaShipment(ctx, { orderId: quoteOrder.id }, deps) };
};

describe('Furgonetka quote confirmation', () => {
  it('does not request a broker quote for a stored direct DPD order', async () => {
    const { deps, quote } = await setupQuote();
    deps.orderDetails.findById.mockResolvedValue(orderListItemSchema.parse({ ...quoteOrder, shipping: {
      ...quoteOrder.shipping, carrier: 'dpd', furgonetka: undefined, pickupPoint: null,
    } }));
    expect(await quote()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(deps.provider.sendingPoint).not.toHaveBeenCalled();
    expect(deps.provider.validatePackage).not.toHaveBeenCalled();
    expect(deps.provider.calculateGrossCents).not.toHaveBeenCalled();
  });

  it('uses the sandbox account and authenticates a price, tenant, order, account, payload, format and expiry', async () => {
    const { deps, quote } = await setupQuote();
    const result = value(await quote());
    expect(result.grossCents).toBe(1199);
    expect(result.handle).toMatch(/^\d{13}\.1199\.[a-f0-9]{64}$/);
    expect(deps.orderDetails.findById).toHaveBeenCalledWith('tenant-one', 'order-1');
    const call = deps.provider.validatePackage.mock.calls[0];
    if (call === undefined) throw new Error('Expected package validation');
    expect(call[0]).toBe('sandbox');
    expect(call[1].companyId).toBe(42);
    expect(deps.provider.sendingPoint).toHaveBeenCalledWith('sandbox', call[1], { carrierCode: 'dpd', code: 'TEST01', digital: false });
    const binding = { tenantId: 'tenant-one', orderId: 'order-1', slot: sandbox, companyId: 42, serviceId: 101,
      fingerprint: deps.signer.fingerprint(JSON.stringify(call[2])), format: 'pdf_a6' as const };
    const now = Date.parse(deps.clock.nowIso());
    expect(confirmFurgonetkaQuote(result.handle, binding, 1199, now, deps.signer).ok).toBe(true);
    expect(confirmFurgonetkaQuote(result.handle, binding, 2999, now, deps.signer).ok).toBe(false);
    expect(confirmFurgonetkaQuote(result.handle, binding, 1199, Date.parse(result.expiresAt), deps.signer).ok).toBe(false);
    expect(confirmFurgonetkaQuote(result.handle.replace('.1199.', '.1200.'), binding, 1200, now, deps.signer).ok).toBe(false);
    for (const change of [
      { tenantId: 'another-tenant' }, { orderId: 'another-order' }, { companyId: 7 }, { serviceId: 102 },
      { slot: 'production' as const }, { format: 'zpl' as const }, { fingerprint: 'a'.repeat(64) },
    ]) expect(confirmFurgonetkaQuote(result.handle, { ...binding, ...change }, 1199, now, deps.signer).ok).toBe(false);
  });

  it('never sends parcel data to a replacement company and retries only an unauthorized quote read', async () => {
    const { h, deps, quote } = await setupQuote();
    h.provider.company.mockResolvedValueOnce(ok(81));
    expect((await quote()).ok).toBe(false);
    expect(deps.provider.validatePackage).not.toHaveBeenCalled();
    deps.provider.calculateGrossCents.mockResolvedValueOnce(err('unauthorized'));
    expect((await quote()).ok).toBe(true);
    expect(h.provider.refresh).toHaveBeenCalledTimes(1);
    expect(deps.provider.calculateGrossCents.mock.calls.map(([, account]) => account.accessToken)).toEqual(['example-access-token', 'example-new-access']);
    deps.provider.validatePackage.mockResolvedValueOnce(err('denied'));
    expect(await quote()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(deps.provider.calculateGrossCents).toHaveBeenCalledTimes(2);
  });
});

const setupPurchase = async (orderChange: Partial<OrderListItem> = {}) => {
  const slot = orderChange.mode === 'live' ? 'production' : sandbox;
  const { deps, h } = await setupQuote(slot);
  let shipment: FurgonetkaShipmentRecord | null = null;
  let currentOrder: OrderListItem = { ...quoteOrder, ...orderChange };
  const initial: FurgonetkaShipmentRecord = { orderId: quoteOrder.id, slot, companyId: 42, packageId: null, stage: null, charge: null,
    token: null, stageAttemptedAt: null, boughtAt: null, trackingNumber: null, tracking: null, consent: null };
  const changeShipment = (claim: FurgonetkaClaim, patch: Partial<FurgonetkaShipmentRecord>) => {
    if (shipment?.token !== claim.token) return false;
    shipment = { ...shipment, ...patch };
    return true;
  };
  const shipments: FurgonetkaShipmentRepository = {
    findByOrder: async () => shipment,
    acquire: async (_tenant, input) => {
      if (shipment?.token != null) return { kind: 'lease_held' };
      shipment = { ...shipment ?? initial, token: input.token };
      return { kind: 'acquired', shipment };
    },
    beginStage: async (_tenant, claim, stage) => changeShipment(claim, { stage, stageAttemptedAt: claim.now }),
    recordPackage: async (_tenant, claim, packageId) => changeShipment(claim, { packageId }),
    beginCharge: async (_tenant, claim, charge) => changeShipment(claim, { charge }),
    failCharge: async (_tenant, claim, chargeId) => {
      const charge = shipment?.charge;
      return charge?.uuid === chargeId && charge.failed !== true ? changeShipment(claim, { charge: { ...charge, failed: true } }) : false;
    },
    beginConsent: async (_tenant, claim, consent) => changeShipment(claim, { consent }),
    confirmConsent: vi.fn(async (_tenant, claim) => changeShipment(claim, { consent: null })),
    releaseRejectedCharge: async (_tenant, claim, _uuid, charge) => changeShipment(claim, { charge }),
    confirmBought: async (_tenant, claim) => changeShipment(claim, { boughtAt: claim.now }),
    recordTracking: async (_tenant, claim, trackingNumber) => changeShipment(claim, { trackingNumber }),
    recordTrackingStatus: async (_tenant, claim, tracking) => changeShipment(claim, { tracking }),
    finish: vi.fn(async (_tenant, claim) => changeShipment(claim, { token: null })),
    discard: async () => false,
  };
  const remote: FurgonetkaPackage = { id: '47001', reference: 'a'.repeat(22), serviceId: 101, grossCents: 1199, state: 'waiting',
    addedAt: deps.clock.nowIso(), draft: null, trackingNumber: null, sendingCode: null };
  const defaults: FurgonetkaFulfilmentProvider = {
    ...deps.provider, stage: async (_account, _slot, payload) => { remote.draft = structuredClone(payload); return ok(remote); }, recoverPackage: async () => ok(remote), packageDetails: async () => ok(remote),
    regulations: async () => ok([]), regulationsAccepted: async () => ok(false), acceptRegulations: async () => ok(null), order: async () => ok(null), orderResult: async () => ok('pending'),
    label: async () => ok(null), tracking: async () => ok(null),
  };
  const provider = { ...defaults, regulationsAccepted: vi.fn(defaults.regulationsAccepted), stage: vi.fn(defaults.stage), recoverPackage: vi.fn(defaults.recoverPackage), order: vi.fn(defaults.order),
    orderResult: vi.fn(defaults.orderResult), regulations: vi.fn(defaults.regulations), acceptRegulations: vi.fn(defaults.acceptRegulations),
    tracking: vi.fn(defaults.tracking), packageDetails: vi.fn(defaults.packageDetails), label: vi.fn(defaults.label) };
  const orderDetails = { findById: async () => currentOrder };
  const fulfilment = { ship: vi.fn<OrderFulfilmentRepository['ship']>(async (_tenant, command) => {
    currentOrder = { ...currentOrder, fulfilmentStatus: 'shipped', shipment: command.shipment };
    return ok(currentOrder);
  }) };
  const dispatchEmail = vi.fn();
  const tenants = { findById: async () => ({ id: 'tenant-one', slug: 'tenant-one', name: 'Tenant', status: 'active' as const, plan: 'hosted' as const, contentVersion: 1 }) };
  const purchase: FurgonetkaPurchaseDeps = {
    ...deps, provider, shipments, orderDetails, tenants, ids: { nextId: () => uuid }, settings: { ...deps.settings, randomState: () => remote.reference ?? '' },
    ship: { orderDetails, fulfilment, tenants: { findSettings: async () => null }, members: { findById: async () => null },
      surfaceOrigins: surfaceOriginsFixture({ appBaseUrl: browser.origin, baseDomain: browser.host, singleTenantMode: true }),
      ids: h.deps.ids, clock: deps.clock, dispatchEmail },
  };
  const input = { orderId: quoteOrder.id };
  const quote = (extra: Record<string, unknown> = {}) => quoteFurgonetkaShipment(ctx, { ...input, ...extra }, purchase);
  const confirmation = value(await quote()).handle;
  return { deps, purchase, provider, shipments, remote, fulfilment, dispatchEmail, input, confirmation, quote,
    refund: () => { currentOrder = { ...currentOrder, status: 'refunded' }; },
    buy: (confirm = confirmation) => buyFurgonetkaShipment(ctx, { ...input, confirmation: confirm }, purchase), row: () => shipment };
};

describe('Furgonetka purchase reconciliation', () => {
  it('reads a lost PUT answer with the stored UUID; refresh and buy retries never submit a second charge', async () => {
    const h = await setupPurchase();
    h.provider.order.mockResolvedValueOnce(err('ambiguous'));
    h.provider.orderResult.mockResolvedValueOnce(err('ambiguous'));
    expect(value(await h.buy()).state).toBe('charge_pending');
    expect(h.row()?.charge?.uuid).toBe(uuid);
    h.provider.orderResult.mockResolvedValue(ok('bought'));
    h.provider.packageDetails.mockResolvedValue(ok({ ...h.remote, state: 'ordered', trackingNumber: 'TRACK001' }));
    expect(value(await refreshFurgonetkaShipment(ctx, h.input, h.purchase))).toMatchObject({ state: 'bought', trackingNumber: 'TRACK001' });
    expect(value(await h.buy())).toMatchObject({ state: 'bought', trackingNumber: 'TRACK001' });
    expect(h.provider.order).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ companyId: 42 }), sandbox, uuid, h.remote.id, 'pdf_a6');
    expect(h.provider.orderResult.mock.calls.map(([, , commandId]) => commandId)).toEqual([uuid, uuid]);
    expect(h.provider.stage).toHaveBeenCalledTimes(1);
    expect(h.fulfilment.ship).not.toHaveBeenCalled();
    expect(value(await readFurgonetkaLabel(ctx, h.input, h.purchase))).toBeNull();
    await refreshFurgonetkaShipment(ctx, { ...h.input, markShipped: true }, h.purchase);
    await refreshFurgonetkaShipment(ctx, { ...h.input, markShipped: true }, h.purchase);
    expect(h.fulfilment.ship).toHaveBeenCalledExactlyOnceWith('tenant-one', expect.objectContaining({ email: null }));
    expect(h.dispatchEmail).not.toHaveBeenCalled();
  });

  it('never charges on a changed quote, stages once and adopts a package after a lost create response', async () => {
    const h = await setupPurchase();
    h.deps.provider.calculateGrossCents.mockResolvedValueOnce(ok(1200));
    expect(await h.buy()).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.provider.stage).not.toHaveBeenCalled();
    h.provider.stage.mockResolvedValueOnce(err('ambiguous'));
    expect(value(await h.buy()).state).toBe('reconciliation_required');
    expect(h.provider.order).not.toHaveBeenCalled();
    expect(value(await refreshFurgonetkaShipment(ctx, h.input, h.purchase))).toMatchObject({ state: 'staged', packageId: h.remote.id });
    expect(h.provider.stage).toHaveBeenCalledTimes(1);
    expect(h.provider.recoverPackage).toHaveBeenCalledTimes(1);
  });

  it('requires the direct owner to accept the exact displayed terms and never buys as part of consent', async () => {
    const h = await setupPurchase();
    const term = { service: 'dpd', name: 'Example terms', version: 1, content: 'Example term', datetime: '2026-11-01T08:00:00Z', documents: [] };
    h.provider.regulations.mockResolvedValue(ok([term]));
    const displayed = value(await h.buy());
    expect(displayed.state).toBe('regulations_required');
    h.provider.regulations.mockResolvedValue(ok([{ ...term, version: 2 }]));
    const consent = { ...h.input, consent: displayed.consent };
    const admin = { identity: { ...identity, staffRole: 'admin' as const } };
    expect(await acceptFurgonetkaRegulations(admin, consent, browser, h.purchase)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await acceptFurgonetkaRegulations(ctx, consent, browser, h.purchase)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.provider.acceptRegulations).not.toHaveBeenCalled();
    const updated = value(await refreshFurgonetkaShipment(ctx, h.input, h.purchase));
    expect(value(await acceptFurgonetkaRegulations(ctx, { ...h.input, consent: updated.consent }, browser, h.purchase)).state).toBe('staged');
    expect(h.provider.order).not.toHaveBeenCalled();
    expect(h.shipments.confirmConsent).toHaveBeenCalledWith('tenant-one', expect.anything(),
      expect.objectContaining({ actorUserId: identity.userId, terms: [{ service: 'dpd', version: 2 }] }), 'response', { source: 'workspace' });
  });
});

it('refreshes after purchase, ignores out-of-order REST events and retries dispatch fulfilment', async () => {
  const h = await setupPurchase();
  h.provider.orderResult.mockImplementation(async () => {
    h.remote.state = 'ordered';
    h.remote.trackingNumber = 'TRACK001';
    return ok('bought');
  });
  h.provider.tracking.mockResolvedValueOnce(ok({ trackingState: 'transit', trackingObservedAt: '2025-12-01T08:00:00.000Z' }));
  expect(value(await h.buy())).toMatchObject({ state: 'bought', trackingNumber: 'TRACK001', trackingState: 'transit' });
  h.provider.tracking.mockResolvedValueOnce(ok({ trackingState: 'collected', trackingObservedAt: '2025-11-30T08:00:00.000Z' }));
  expect(value(await refreshFurgonetkaShipment(ctx, h.input, h.purchase)).trackingState).toBe('transit');
  expect(h.fulfilment.ship).toHaveBeenCalledExactlyOnceWith('tenant-one', expect.objectContaining({
    orderId: h.input.orderId,
    shipment: expect.objectContaining({ carrier: 'furgonetka', trackingNumber: 'TRACK001' }),
  }));
  expect(h.dispatchEmail).not.toHaveBeenCalled();
  expect(h.provider.order).toHaveBeenCalledTimes(1);
});

const withTrackingHistory = (h: Awaited<ReturnType<typeof setupPurchase>>): FurgonetkaPurchaseDeps => {
  const readings: ShipmentTrackingEventInput[] = [];
  return { ...h.purchase, tracking: {
    record: async (event) => { readings.push(event); return true; },
    listInStoredOrder: async () => readings,
  } };
};

describe('Furgonetka carrier dispatch', () => {
  const setupDelivered = async (orderChange: Partial<OrderListItem> = {}) => {
    const h = await setupPurchase(orderChange);
    const purchase = withTrackingHistory(h);
    h.provider.orderResult.mockImplementation(async () => {
      h.remote.state = 'ordered';
      h.remote.trackingNumber = 'TRACK001';
      return ok('bought');
    });
    expect(value(await buyFurgonetkaShipment(ctx, { ...h.input, confirmation: h.confirmation }, purchase)).state).toBe('bought');
    h.provider.tracking.mockResolvedValue(ok({ trackingState: 'delivered', trackingObservedAt: h.purchase.clock.nowIso() }));
    return { ...h, purchase };
  };
  const mode = 'live' as const;

  it('ships without an e-mail when the first reading is delivered', async () => {
    const h = await setupDelivered({ mode });
    expect(value(await refreshFurgonetkaShipment(ctx, h.input, h.purchase)).trackingState).toBe('delivered');
    expect(h.fulfilment.ship).toHaveBeenCalledExactlyOnceWith('tenant-one', expect.objectContaining({
      email: null, trackingEventId: expect.any(String), shipment: expect.objectContaining({ shippedBy: 'shipment-tracking' }),
    }));
    expect(value(await refreshFurgonetkaShipment(ctx, { ...h.input, markShipped: true }, h.purchase)).state).toBe('bought');
    expect(await shipOrder(ctx, { orderId: h.input.orderId, carrier: 'furgonetka', trackingNumber: 'TRACK001' }, h.purchase.ship))
      .toMatchObject({ ok: false, error: { code: 'fulfilment_conflict' } });
    expect(h.fulfilment.ship).toHaveBeenCalledTimes(1);
    expect(h.dispatchEmail).not.toHaveBeenCalled();
  });

  it('ships a delivered parcel with an e-mail when an earlier moving reading failed to ship it', async () => {
    const h = await setupDelivered({ mode });
    h.provider.tracking.mockResolvedValueOnce(ok({ trackingState: 'transit', trackingObservedAt: '2025-12-01T08:00:00.000Z' }));
    h.fulfilment.ship.mockResolvedValueOnce(err(internal('Temporary email outbox failure')));
    expect(await refreshFurgonetkaShipment(ctx, h.input, h.purchase)).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(h.dispatchEmail).not.toHaveBeenCalled();
    expect(value(await refreshFurgonetkaShipment(ctx, h.input, h.purchase)).trackingState).toBe('delivered');
    expect(h.fulfilment.ship).toHaveBeenCalledTimes(2);
    expect(h.fulfilment.ship).toHaveBeenLastCalledWith('tenant-one', expect.objectContaining({
      email: expect.objectContaining({ to: 'buyer@example.test' }),
    }));
    expect(h.dispatchEmail).toHaveBeenCalledTimes(1);
  });

  it('keeps the e-mail of the staff Mark shipped action when the first reading is delivered', async () => {
    const h = await setupDelivered({ mode });
    expect(value(await refreshFurgonetkaShipment(ctx, { ...h.input, markShipped: true }, h.purchase)).trackingState).toBe('delivered');
    expect(h.fulfilment.ship).toHaveBeenCalledExactlyOnceWith('tenant-one', expect.objectContaining({
      email: expect.objectContaining({ to: 'buyer@example.test' }),
    }));
    expect(h.dispatchEmail).toHaveBeenCalledTimes(1);
  });

  it('leaves the dispatch to staff when they buy a shipment that is already moving', async () => {
    const h = await setupPurchase({ mode });
    h.provider.orderResult.mockImplementation(async () => {
      h.remote.state = 'ordered';
      h.remote.trackingNumber = 'TRACK001';
      return ok('bought');
    });
    h.provider.tracking.mockResolvedValue(ok({ trackingState: 'transit', trackingObservedAt: h.purchase.clock.nowIso() }));
    expect(value(await buyFurgonetkaShipment(ctx, { ...h.input, confirmation: h.confirmation, markShipped: true }, withTrackingHistory(h))).trackingState).toBe('transit');
    expect(h.fulfilment.ship).toHaveBeenCalledExactlyOnceWith('tenant-one', expect.objectContaining({
      email: expect.objectContaining({ to: 'buyer@example.test' }), shipment: expect.objectContaining({ shippedBy: identity.userId }),
    }));
    expect(h.dispatchEmail).toHaveBeenCalledTimes(1);
  });

  it('keeps the staff e-mail on a repeated purchase when movement follows a first delivered reading', async () => {
    const h = await setupDelivered({ mode });
    h.provider.tracking.mockResolvedValueOnce(ok({ trackingState: 'delivered', trackingObservedAt: '2025-12-01T08:00:00.000Z' }));
    h.fulfilment.ship.mockResolvedValueOnce(err(internal('Temporary order storage failure')));
    expect(await refreshFurgonetkaShipment(ctx, h.input, h.purchase)).toMatchObject({ ok: false, error: { code: 'internal' } });
    h.provider.tracking.mockResolvedValueOnce(ok({ trackingState: 'transit', trackingObservedAt: h.purchase.clock.nowIso() }));
    expect(value(await buyFurgonetkaShipment(ctx, { ...h.input, confirmation: h.confirmation, markShipped: true }, h.purchase)).trackingState).toBe('transit');
    expect(h.provider.order).toHaveBeenCalledTimes(1);
    expect(h.fulfilment.ship).toHaveBeenCalledTimes(2);
    expect(h.fulfilment.ship).toHaveBeenLastCalledWith('tenant-one', expect.objectContaining({
      email: expect.objectContaining({ to: 'buyer@example.test' }), shipment: expect.objectContaining({ shippedBy: identity.userId }),
    }));
    expect(h.dispatchEmail).toHaveBeenCalledTimes(1);
  });

  it('reports a failed staff dispatch and ships with one e-mail when staff try again', async () => {
    const h = await setupDelivered({ mode });
    h.provider.tracking.mockResolvedValue(ok({ trackingState: 'transit', trackingObservedAt: h.purchase.clock.nowIso() }));
    h.fulfilment.ship.mockResolvedValueOnce(err(internal('Temporary email outbox failure')));
    const markShipped = () => refreshFurgonetkaShipment(ctx, { ...h.input, markShipped: true }, h.purchase);
    expect(await markShipped()).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(h.dispatchEmail).not.toHaveBeenCalled();
    expect(value(await markShipped()).trackingState).toBe('transit');
    expect(h.fulfilment.ship).toHaveBeenCalledTimes(2);
    expect(h.dispatchEmail).toHaveBeenCalledTimes(1);
  });

  it('leaves a refunded order to staff', async () => {
    const h = await setupDelivered({ mode });
    h.refund();
    expect(value(await refreshFurgonetkaShipment(ctx, h.input, h.purchase)).trackingState).toBe('delivered');
    expect(h.fulfilment.ship).not.toHaveBeenCalled();
    expect(value(await refreshFurgonetkaShipment(ctx, { ...h.input, markShipped: true }, h.purchase)).state).toBe('bought');
    expect(h.fulfilment.ship).toHaveBeenCalledExactlyOnceWith('tenant-one', expect.objectContaining({
      email: expect.objectContaining({ to: 'buyer@example.test' }), shipment: expect.objectContaining({ shippedBy: identity.userId }),
    }));
  });
});

it('rotates the owner-only webhook URL and uses notification content only to schedule a scoped REST read', async () => {
  const h = await setupPurchase();
  const connected = await h.purchase.settings.store.read('tenant-one', sandbox);
  if (connected === null) throw new Error('Expected Furgonetka connection');
  const tenantId = 'tenant-one';
  const binding = { slot: sandbox, companyId: 42, generation: connected.connection.generation };
  let capability: { hash: string; nonce: string } | null = null;
  const enqueue = vi.fn(async () => undefined);
  const settle = vi.fn(async () => undefined);
  const repository: FurgonetkaTrackingRepository = {
    readWebhook: async () => ({ ...binding, nonce: capability?.nonce ?? null, hash: capability?.hash ?? null }),
    rotateWebhook: async (_tenant, current, nonce, hash) => {
      if (current.nonce !== (capability?.nonce ?? null)) return 'conflict' as const;
      capability = { hash, nonce };
      return 'rotated' as const;
    },
    findWebhook: async (hash) => hash === capability?.hash ? { scope: 'workspace' as const, tenantId, binding } : null,
    enqueue,
    listDue: async () => [{ source: 'workspace' as const, organizationId: null, tenantId, binding, orderId: h.input.orderId }],
    settle,
  };
  const allowed = vi.fn(async () => true);
  const deps = { purchase: { ...h.purchase, settings: { ...h.purchase.settings, randomState: h.deps.settings.randomState } }, repository,
    limiter: { clock: h.purchase.clock, buckets: { claim: allowed, purgeExpired: async () => 0 } }, webhookOrigin: async () => browser.origin };
  const prefix = '/api/webhooks/furgonetka/';
  const getToken = (url: string | null) => url?.split('/').at(-1) ?? '';
  expect(value(await readFurgonetkaWebhook(ctx, browser, sandbox, prefix, deps))).toEqual({ url: null });
  const first = value(await rotateFurgonetkaWebhook(ctx, browser, sandbox, prefix, deps));
  expect(first.url).toMatch(/^https:\/\/checkout\.example\.test\/api\/webhooks\/furgonetka\/[a-f0-9]{64}$/);
  expect(value(await readFurgonetkaWebhook(ctx, browser, sandbox, prefix, deps))).toEqual(first);
  expect(await readFurgonetkaWebhook({ identity: { ...identity, staffRole: 'admin' } }, browser, sandbox, prefix, deps))
    .toMatchObject({ ok: false, error: { code: 'forbidden' } });
  const [rotated, refused] = await Promise.all([
    rotateFurgonetkaWebhook(ctx, browser, sandbox, prefix, deps),
    rotateFurgonetkaWebhook(ctx, browser, sandbox, prefix, deps),
  ]);
  const next = value(rotated);
  expect(refused).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(value(await readFurgonetkaWebhook(ctx, browser, sandbox, prefix, deps))).toEqual(next);
  expect(next.url).not.toBe(first.url);
  const body = vi.fn(async () => ({ package_id: 47001, state: 'shipped', trackingNumber: 'UNTRUSTED', orderId: 'untrusted', companyId: 7 }));
  expect(value(await receiveFurgonetkaWebhook(getToken(first.url), 'example-client', body, deps))).toBe(false);
  expect(body).not.toHaveBeenCalled();
  expect(value(await receiveFurgonetkaWebhook(getToken(next.url), 'example-client', body, deps))).toBe(true);
  expect(enqueue).toHaveBeenCalledExactlyOnceWith({ scope: 'workspace', tenantId, binding }, expect.any(String), '47001', h.purchase.clock.nowIso(), expect.objectContaining({ rawStatus: 'shipped' }));
  expect(h.provider.tracking).not.toHaveBeenCalled();
  h.provider.orderResult.mockResolvedValue(ok('bought'));
  await h.buy();
  h.provider.tracking.mockResolvedValueOnce(ok({ trackingState: 'collected', trackingObservedAt: '2026-11-27T10:00:00.000Z' }));
  expect(await dispatchFurgonetkaTracking(deps)).toBe(0);
  expect(h.row()?.tracking?.trackingState).toBe('collected');
  expect(settle).toHaveBeenCalledExactlyOnceWith(tenantId, { source: 'workspace', organizationId: null, tenantId, binding, orderId: h.input.orderId }, uuid, h.purchase.clock.nowIso(), null);
  expect(h.fulfilment.ship).not.toHaveBeenCalled();
  allowed.mockResolvedValueOnce(false);
  body.mockClear();
  expect(await receiveFurgonetkaWebhook(getToken(next.url), 'example-client', body, deps))
    .toMatchObject({ ok: false, error: { code: 'rate_limited' } });
  expect(body).not.toHaveBeenCalled();
});

it.each(PROVIDER_WEBHOOK_SCENARIOS)('keeps the unassigned tracking webhook address with $name', async (scenario) => {
  const h = await setupPurchase();
  const connected = await h.purchase.settings.store.read('tenant-one', sandbox);
  if (connected === null) throw new Error('Expected Furgonetka connection');
  const binding = { slot: sandbox, companyId: 42, generation: connected.connection.generation };
  const repository: FurgonetkaTrackingRepository = {
    readWebhook: async () => ({ ...binding, nonce: null, hash: null }),
    rotateWebhook: async () => 'rotated' as const,
    findWebhook: async () => null,
    enqueue: async () => undefined,
    listDue: async () => [],
    settle: async () => undefined,
  };
  const routing = { appBaseUrl: 'https://start.example.org', baseDomain: 'example.org', singleTenantMode: false };
  const tenants = { findById: async (id: string) => ({ id, slug: 'tenant-one', name: 'Tenant', status: 'active' as const, plan: 'hosted' as const, contentVersion: 1 }) };
  const origins = scenario.origins('tenant-one', routing);
  const link = createSurfaceLinkResolver(tenants, origins);
  const host = scenario.host('studio', 'tenant-one.example.org');
  const studio = { host, origin: `https://${host}`, sessionId: browser.sessionId };
  const rotate = async (webhookOrigin: (tenantId: string) => Promise<string>) => value(await rotateFurgonetkaWebhook(ctx, studio, sandbox, '/api/webhooks/furgonetka/', {
    purchase: { ...h.purchase, settings: { ...h.purchase.settings, studioOrigin: (tenantId) => link(tenantId, 'studio'), randomState: () => 'nonce-one' } },
    repository,
    limiter: { clock: h.purchase.clock, buckets: { claim: async () => true, purgeExpired: async () => 0 } },
    webhookOrigin,
  }));
  const assigned = await rotate(createProviderWebhookOriginResolver(tenants, origins));
  expect(assigned).toEqual(await rotate(createProviderWebhookOriginResolver(tenants, withoutAssignments(origins))));
  expect(assigned.url).toMatch(/\/api\/webhooks\/furgonetka\/[a-f0-9]{64}$/);
  expect(new URL(assigned.url ?? '').host).not.toBe(FOUR_SURFACE_HOSTS.studio);
});

it.each(['queued', 'ordered', 'cancelled', null] as const)('reconciles an existing draft in state %s without submitting a charge', async (state) => {
  const h = await setupPurchase();
  h.remote.state = state;
  expect(value(await h.buy()).state).toBe('reconciliation_required');
  expect(h.provider.order).not.toHaveBeenCalled();
});

it('rejects a changed recipient even if the carrier package, service and price did not change', async () => {
  const h = await setupPurchase();
  const term = { service: 'dpd', name: 'Example terms', version: 1, content: 'Example term', datetime: '2026-11-01T08:00:00Z', documents: [] };
  h.provider.regulations.mockResolvedValueOnce(ok([term]));
  expect(value(await h.buy()).state).toBe('regulations_required');
  if (h.remote.draft === null) throw new Error('Expected saved draft');
  h.remote.draft.receiver.street = 'Another Example Road 7';
  const confirmation = value(await h.quote()).handle;
  expect(await h.buy(confirmation)).toMatchObject({ ok: false, error: { code: 'conflict', message: /draft/u } });
  expect(h.provider.order).not.toHaveBeenCalled();
});

it('requires a new quote tied to the failed charge before submitting a fresh command', async () => {
  const h = await setupPurchase();
  h.provider.orderResult.mockResolvedValueOnce(ok('failed'));
  expect(value(await h.buy()).state).toBe('charge_failed');
  expect(h.row()?.charge).toMatchObject({ uuid, failed: true });
  expect(value(await getFurgonetkaShipment(ctx, h.input, h.purchase)).state).toBe('charge_failed');
  expect(await h.buy()).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(h.provider.order).toHaveBeenCalledTimes(1);
  const freshUuid = 'e88f4535-274d-446a-a644-00474a90a6bc';
  h.purchase.ids = { nextId: () => freshUuid };
  const confirmation = value(await h.quote()).handle;
  expect(confirmation).not.toBe(h.confirmation);
  expect(value(await h.buy(confirmation)).state).toBe('charge_pending');
  expect(h.provider.order.mock.calls.map(([, , chargeId]) => chargeId)).toEqual([uuid, freshUuid]);
});

it('retains the pending charge when the terminal failure has no matching unpaid draft', async () => {
  const h = await setupPurchase();
  h.provider.orderResult.mockResolvedValue(ok('failed'));
  h.provider.order.mockImplementation(async () => { h.remote.state = 'queued'; return err('ambiguous'); });
  expect(value(await h.buy()).state).toBe('charge_pending');
  expect(value(await h.buy()).state).toBe('charge_pending');
  expect(h.provider.order).toHaveBeenCalledTimes(1);
});

it('only adopts the explicitly entered package under its original stage identity and time window', async () => {
  const h = await setupPurchase();
  h.provider.stage.mockResolvedValueOnce(err('ambiguous'));
  h.provider.recoverPackage.mockResolvedValueOnce(ok(null));
  expect(value(await h.buy()).state).toBe('reconciliation_required');
  expect(value(await refreshFurgonetkaShipment(ctx, h.input, h.purchase)).packageId).toBeNull();
  const known = { ...h.input, reconcilePackageId: h.remote.id };
  h.provider.packageDetails.mockResolvedValueOnce(ok({ ...h.remote, addedAt: '2026-11-27T23:50:00Z' }));
  expect(await refreshFurgonetkaShipment(ctx, known, h.purchase)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  h.provider.packageDetails.mockResolvedValueOnce(ok({ ...h.remote, reference: 'b'.repeat(22) }));
  expect(await refreshFurgonetkaShipment(ctx, known, h.purchase)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(await refreshFurgonetkaShipment(ctx, { ...known, markShipped: true }, h.purchase)).toMatchObject({ ok: false, error: { code: 'validation' } });
  expect(value(await refreshFurgonetkaShipment(ctx, known, h.purchase))).toMatchObject({ state: 'staged', packageId: h.remote.id });
  expect(h.provider.packageDetails).toHaveBeenLastCalledWith(expect.objectContaining({ companyId: 42 }), sandbox, h.remote.id);
  expect(h.provider.order).not.toHaveBeenCalled();
  expect(h.fulfilment.ship).not.toHaveBeenCalled();
});

it('reconciles a lost consent response only on proof of the exact audited versions', async () => {
  const h = await setupPurchase();
  const term = { service: 'dpd', name: 'Example terms', version: 4, content: 'Example term', datetime: '2026-11-01T08:00:00Z', documents: [] };
  h.provider.regulations.mockResolvedValueOnce(ok([term])).mockResolvedValueOnce(ok([term]));
  const displayed = value(await h.buy());
  h.provider.acceptRegulations.mockImplementation(async () => {
    expect(h.row()?.consent).toMatchObject({ actorUserId: identity.userId, terms: [{ service: 'dpd', version: 4 }] });
    return err('ambiguous');
  });
  expect(await acceptFurgonetkaRegulations(ctx, { ...h.input, consent: displayed.consent }, browser, h.purchase)).toMatchObject({ ok: false });
  expect(value(await h.buy()).state).toBe('reconciliation_required');
  expect(h.provider.order).not.toHaveBeenCalled();
  expect(h.shipments.confirmConsent).not.toHaveBeenCalled();
  h.provider.regulationsAccepted.mockResolvedValueOnce(ok(true));
  expect(value(await refreshFurgonetkaShipment(ctx, h.input, h.purchase)).state).toBe('staged');
  expect(h.provider.regulationsAccepted).toHaveBeenLastCalledWith(expect.objectContaining({ companyId: 42 }), sandbox, [{ service: 'dpd', version: 4 }]);
  expect(h.shipments.confirmConsent).toHaveBeenCalledExactlyOnceWith('tenant-one', expect.anything(),
    expect.objectContaining({ actorUserId: identity.userId, requestedAt: h.purchase.clock.nowIso(), terms: [{ service: 'dpd', version: 4 }] }), 'readback', { source: 'workspace' });
  expect(h.provider.acceptRegulations).toHaveBeenCalledTimes(1);
});

it.each(['pdf_a6', 'digital'] as const)('keeps the purchased %s shipment but blocks dispatch, label and sending code after cancellation', async (format) => {
  const h = await setupPurchase();
  h.provider.orderResult.mockImplementation(async () => {
    h.remote.state = 'ordered';
    h.remote.trackingNumber = 'TRACK001';
    return ok('bought');
  });
  const confirmation = value(await h.quote({ format })).handle;
  expect(value(await buyFurgonetkaShipment(ctx, { ...h.input, confirmation, format }, h.purchase)).state).toBe('bought');
  h.provider.tracking.mockResolvedValueOnce(ok({ trackingState: 'canceled', trackingObservedAt: h.purchase.clock.nowIso() }));
  expect(value(await refreshFurgonetkaShipment(ctx, h.input, h.purchase))).toMatchObject({ state: 'bought', trackingState: 'canceled' });
  expect(await refreshFurgonetkaShipment(ctx, { ...h.input, markShipped: true }, h.purchase)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  const read = format === 'digital' ? getFurgonetkaSendingCode : readFurgonetkaLabel;
  expect(await read(ctx, h.input, h.purchase)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(h.fulfilment.ship).not.toHaveBeenCalled();
  expect(h.dispatchEmail).not.toHaveBeenCalled();
  expect(h.provider.label).not.toHaveBeenCalled();
});

it('preserves the verified failed attempt when a retry is explicitly rejected for new terms', async () => {
  const h = await setupPurchase();
  h.provider.orderResult.mockResolvedValueOnce(ok('failed'));
  expect(value(await h.buy()).state).toBe('charge_failed');
  const original = h.row()?.charge;
  h.purchase.ids = { nextId: () => 'e88f4535-274d-446a-a644-00474a90a6bc' };
  h.provider.order.mockResolvedValueOnce(err('terms_required'));
  expect(value(await h.buy(value(await h.quote()).handle)).state).toBe('charge_failed');
  expect(h.row()?.charge).toEqual(original);
  expect(await h.buy()).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(h.provider.order).toHaveBeenCalledTimes(2);
});
