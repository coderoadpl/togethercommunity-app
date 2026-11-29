import { describe, expect, it, vi } from 'vitest';
import { err, ok, type Identity, type TenantSecret } from '#core/domain/index.js';
import type { FurgonetkaSlot } from '#core/domain/furgonetka.js';
import type { FurgonetkaConnection, FurgonetkaProvider, FurgonetkaSettingsStore, FurgonetkaState } from '../furgonetka-ports.js';
import { configureFurgonetka, createFurgonetkaMapClient, disconnectFurgonetka, finishFurgonetkaOAuth, getFurgonetkaSettings, listFurgonetkaServices, startFurgonetkaOAuth, type FurgonetkaSettingsDeps } from './furgonetka-settings.js';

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
    grant: null, expiresAt: null, refreshVersion: 0, refreshClaimUntil: null, reconnectRequired: false, map: null });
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
    origin: async () => browser.origin, randomState: () => `random-${++id}`, hashState: (state) => `hashed:${state}`, wait: async () => undefined,
  };
  const configure = (slot: FurgonetkaSlot = sandbox) => configureFurgonetka(ctx, { slot, app }, deps).then(value);
  const start = async (replace = false, slot: FurgonetkaSlot = sandbox) => new URL(value(await startFurgonetkaOAuth(ctx, browser, slot, replace, deps)).url).searchParams.get('state') ?? '';
  const finish = (state: string, current = browser, caller = ctx) => finishFurgonetkaOAuth(caller, current, { state, code }, deps);
  const connect = async () => { await configure(); return value(await finish(await start())); };
  return { deps, provider, configure, start, finish, connect, advance: (ms: number) => { time += ms; },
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
