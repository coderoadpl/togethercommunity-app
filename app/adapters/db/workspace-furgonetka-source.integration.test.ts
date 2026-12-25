import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  FURGONETKA_CONFIG_GROUP,
  ok,
  orderShippingSchema,
  type Identity,
} from '#core/domain/index.js';
import type { Ctx, OrganizationCtx } from '#core/server/context.js';
import type { FurgonetkaTrackingRepository } from '#core/server/furgonetka-tracking-ports.js';
import { createFakeFurgonetkaProvider } from '#adapters/furgonetka/fake.js';
import { createFurgonetkaQuoteSigner } from '#adapters/crypto/furgonetka-quotes.js';
import { createEffectiveTenantSecretResolver } from '#adapters/crypto/effective-tenant-secret-resolver.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createTenantSecretResolver } from '#adapters/crypto/tenant-secret-resolver.js';
import {
  configureFurgonetka,
  configureOrganizationFurgonetka,
  createFurgonetkaCheckoutDirectory,
  createFurgonetkaMapClient,
  disconnectFurgonetka,
  disconnectOrganizationFurgonetka,
  finishFurgonetkaOAuth,
  finishOrganizationFurgonetkaOAuth,
  getFurgonetkaSettings,
  getOrganizationFurgonetkaSettings,
  listFurgonetkaServices,
  listOrganizationFurgonetkaServices,
  startFurgonetkaOAuth,
  startOrganizationFurgonetkaOAuth,
  type FurgonetkaSettingsDeps,
} from '#core/server/usecases/furgonetka-settings.js';
import {
  acceptFurgonetkaRegulations,
  buyFurgonetkaShipment,
  refreshFurgonetkaShipment,
  refreshQueuedFurgonetkaShipment,
  type FurgonetkaPurchaseDeps,
} from '#core/server/usecases/furgonetka-purchase.js';
import type { FurgonetkaTrackingObservation } from '#core/domain/furgonetka-fulfilment.js';
import { quoteFurgonetkaShipment } from '#core/server/usecases/furgonetka-fulfilment.js';
import {
  dispatchFurgonetkaTracking,
  readFurgonetkaWebhook,
  readOrganizationFurgonetkaWebhook,
  receiveFurgonetkaWebhook,
  rotateFurgonetkaWebhook,
  rotateOrganizationFurgonetkaWebhook,
  type FurgonetkaWebhookDeps,
} from '#core/server/usecases/furgonetka-webhook.js';
import { deleteOrganizationSecret } from '#core/server/usecases/organization-secrets.js';
import {
  restoreWorkspaceFurgonetkaSource,
  switchOrganizationWorkspaceFurgonetkaSource,
} from '#core/server/usecases/workspace-furgonetka-source.js';

import { createFurgonetkaSettingsStore, createOrganizationFurgonetkaSettingsStore, sanitizeFurgonetkaConnections } from './furgonetka-settings.js';
import { createFurgonetkaShipmentRepository } from './furgonetka-shipments.js';
import { createFurgonetkaTrackingRepository } from './furgonetka-tracking.js';
import { createShipmentTrackingRepository } from './shipment-tracking.js';
import { createOrderFulfilmentRepository } from './order-fulfilment.js';
import {
  createEffectiveTenantConfigReader,
  createOrganizationMemberRepository,
  createOrganizationSecretRepository,
} from './organizations.js';
import {
  createMemberRepository,
  createOrderRepository,
  createTenantDomainRepository,
  createTenantRepository,
  createTenantSecretRepository,
} from './repositories.js';
import { createSurfaceAssignmentRepository } from './surface-assignment-repository.js';
import {
  furgonetkaSlots,
  members,
  orders,
  emailOutbox,
  orderShipments,
  organizationAuditEvents,
  organizationFurgonetkaOAuthStates,
  organizationFurgonetkaSlots,
  organizationMembers,
  organizations,
  organizationSecrets,
  products,
  tenantAdmins,
  tenantAuditEvents,
  tenantConfigSources,
  tenants,
  user,
} from './schema.js';
import { createTestDatabase } from './test-database-name.js';
import { createWorkspaceFurgonetkaSourceRepository } from './workspace-furgonetka-source.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const appBaseUrl = 'https://app.example.test';
const cryptoKey = Buffer.alloc(32, 41).toString('base64');
const secretCrypto = createSecretCrypto(cryptoKey);
const sharedSigner = createFurgonetkaQuoteSigner(cryptoKey);

const sampleDefaults = {
  sender: {
    name: 'Org Warehouse',
    company: 'Holding Logistics',
    email: 'dispatch@example.test',
    phone: '+48600111222',
    street: 'Harbour 4',
    city: 'Gdansk',
    postcode: '80-001',
  },
  sendingPoints: { dpd: 'any_parcel_shop' },
  parcel: { lengthCm: 20, widthCm: 15, heightCm: 10, weightKg: 1.2 },
  labelMode: 'printed' as const,
  printFormat: 'pdf_a6' as const,
};

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let nowIso = '2026-12-19T12:00:00.000Z';
let stateSeq = 0;
const nextId = () => globalThis.crypto.randomUUID();
const randomState = () => `state_${String(++stateSeq).padStart(37, '0')}`;
const hashState = (value: string) => sharedSigner.fingerprint(value);

const orgOwnerCtx = (
  organizationId: string,
  status: 'active' | 'suspended' = 'active',
  emailVerified = true,
): OrganizationCtx => ({
  identity: { userId: 'org-owner', email: 'org-owner@example.test', emailVerified },
  membership: { organizationId, role: 'owner', organizationStatus: status },
});

const workspaceCtx = (tenantId: string, userId: string, staffGrantSource: 'direct' | 'organization' = 'direct'): Ctx => {
  const identity: Identity = {
    userId,
    email: `${userId}@example.test`,
    name: userId,
    emailVerified: true,
    image: null,
    tenantAccess: 'staff',
    tenantId,
    tenantSlug: tenantId,
    tenantName: tenantId,
    staffRole: 'owner',
    staffGrantSource,
    memberId: null,
    memberDisplayName: null,
    memberBannedAt: null,
    memberDmOptOutAt: null,
    memberLanguage: null,
    memberVideoAutoplay: null,
  };
  return { identity };
};

beforeAll(async () => {
  database = await createTestDatabase('together_org_furgonetka_source', databaseUrl);
  const { db } = database;
  await db.insert(user).values([
    { id: 'org-owner', email: 'org-owner@example.test', name: 'Org Owner', emailVerified: true },
    { id: 'ws-only-owner', email: 'ws-only-owner@example.test', name: 'Workspace Owner', emailVerified: true },
    { id: 'buyer', email: 'buyer@example.test', name: 'Buyer', emailVerified: true },
  ]);
  await db.insert(organizations).values([
    {
      id: 'org-1',
      slug: 'holding',
      name: 'Holding Org',
      status: 'active',
      maxWorkspaces: 10,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'org-2',
      slug: 'other-holding',
      name: 'Other Holding Org',
      status: 'active',
      maxWorkspaces: 10,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ]);
  await db.insert(organizationMembers).values({
    id: 'om-1',
    organizationId: 'org-1',
    userId: 'org-owner',
    role: 'owner',
    createdAt: nowIso,
    createdByUserId: 'org-owner',
  });
  await db.insert(tenants).values([
    { id: 'ws-1', slug: 'ws-one', name: 'Workspace One', createdAt: nowIso, organizationId: 'org-1' },
    { id: 'ws-2', slug: 'ws-two', name: 'Workspace Two', createdAt: nowIso, organizationId: 'org-1' },
    { id: 'ws-non-inheriting', slug: 'ws-non-inheriting', name: 'Non Inheriting Org One', createdAt: nowIso, organizationId: 'org-1' },
    { id: 'ws-org2', slug: 'ws-org-two', name: 'Workspace Org Two', createdAt: nowIso, organizationId: 'org-2' },
    { id: 'ws-solo', slug: 'ws-solo', name: 'Solo Workspace', createdAt: nowIso },
  ]);
  await db.insert(tenantAdmins).values([
    { id: 'ta-1', tenantId: 'ws-1', userId: 'org-owner', role: 'owner' },
    { id: 'ta-2', tenantId: 'ws-1', userId: 'ws-only-owner', role: 'owner' },
    { id: 'ta-3', tenantId: 'ws-2', userId: 'org-owner', role: 'owner' },
    { id: 'ta-4', tenantId: 'ws-solo', userId: 'ws-only-owner', role: 'owner' },
  ]);
  await db.insert(members).values([
    { id: 'm-1', tenantId: 'ws-1', userId: 'buyer', email: 'buyer@example.test', createdAt: nowIso },
    { id: 'm-2', tenantId: 'ws-2', userId: 'buyer', email: 'buyer@example.test', createdAt: nowIso },
    { id: 'm-non-inheriting', tenantId: 'ws-non-inheriting', userId: 'buyer', email: 'buyer@example.test', createdAt: nowIso },
    { id: 'm-org2', tenantId: 'ws-org2', userId: 'buyer', email: 'buyer@example.test', createdAt: nowIso },
    { id: 'm-solo', tenantId: 'ws-solo', userId: 'buyer', email: 'buyer@example.test', createdAt: nowIso },
  ]);
  await db.insert(products).values([
    { id: 'p-1', tenantId: 'ws-1', type: 'physical', deliveryMethod: 'shipping', description: '', slug: 'book', title: 'Book', priceCents: 2000, currency: 'PLN', published: true, vatRate: 23, createdAt: nowIso },
    { id: 'p-2', tenantId: 'ws-2', type: 'physical', deliveryMethod: 'shipping', description: '', slug: 'book', title: 'Book', priceCents: 2000, currency: 'PLN', published: true, vatRate: 23, createdAt: nowIso },
    { id: 'p-non-inheriting', tenantId: 'ws-non-inheriting', type: 'physical', deliveryMethod: 'shipping', description: '', slug: 'book', title: 'Book', priceCents: 2000, currency: 'PLN', published: true, vatRate: 23, createdAt: nowIso },
    { id: 'p-org2', tenantId: 'ws-org2', type: 'physical', deliveryMethod: 'shipping', description: '', slug: 'book', title: 'Book', priceCents: 2000, currency: 'PLN', published: true, vatRate: 23, createdAt: nowIso },
    { id: 'p-solo', tenantId: 'ws-solo', type: 'physical', deliveryMethod: 'shipping', description: '', slug: 'book', title: 'Book', priceCents: 2000, currency: 'PLN', published: true, vatRate: 23, createdAt: nowIso },
  ]);
});

afterAll(async () => {
  await database.close();
});

const buildHarness = () => {
  const { db } = database;
  const clock = { nowIso: () => nowIso };
  const ids = { nextId };
  const provider = createFakeFurgonetkaProvider();
  const store = createFurgonetkaSettingsStore(db, ids);
  const organizationStore = createOrganizationFurgonetkaSettingsStore(db, ids);
  const organizationMembersRepo = createOrganizationMemberRepository(db);
  const wait = vi.fn(async () => undefined);
  const origin = async (tenantId: string) => `https://${tenantId}.example.test`;
  const settingsDeps: FurgonetkaSettingsDeps = {
    store,
    organizationStore,
    organizationMembers: organizationMembersRepo,
    appBaseUrl,
    clock,
    ids,
    secretCrypto,
    provider,
    studioOrigin: origin,
    checkoutOrigin: origin,
    mainOrigin: origin,
    randomState,
    hashState,
    wait,
  };
  const warn = vi.fn();
  const trackingRepo = createFurgonetkaTrackingRepository(db, { warn });
  const shipmentRepo = createFurgonetkaShipmentRepository(db);
  const signer = createFurgonetkaQuoteSigner(cryptoKey);
  const orderRepo = createOrderRepository(db);
  const purchaseDeps: FurgonetkaPurchaseDeps = {
    settings: settingsDeps,
    provider,
    orderDetails: orderRepo,
    clock,
    signer,
    tenants: createTenantRepository(db),
    shipments: shipmentRepo,
    tracking: createShipmentTrackingRepository(db),
    ids,
    ship: {
      surfaceOrigins: {
        appBaseUrl, baseDomain: 'example.test', singleTenantMode: false,
        tenantDomains: createTenantDomainRepository(db), surfaceAssignments: createSurfaceAssignmentRepository(db),
      },
      tenants: createTenantRepository(db),
      members: createMemberRepository(db),
      ids,
      clock,
      dispatchEmail: () => undefined,
      orderDetails: orderRepo,
      fulfilment: createOrderFulfilmentRepository(db),
    },
  };
  const webhookDeps: FurgonetkaWebhookDeps = {
    repository: trackingRepo,
    purchase: purchaseDeps,
    limiter: { clock, buckets: { claim: async () => true, purgeExpired: async () => 0 } },
    webhookOrigin: origin,
  };
  const sourceRepo = createWorkspaceFurgonetkaSourceRepository(db, secretCrypto, clock);
  const secretRepo = createOrganizationSecretRepository(db);
  const checkout = createFurgonetkaCheckoutDirectory(
    settingsDeps,
    { clock, buckets: { claim: async () => true, purgeExpired: async () => 0 } },
    true,
  );
  return {
    db,
    clock,
    ids,
    provider,
    store,
    organizationStore,
    settingsDeps,
    trackingRepo,
    shipmentRepo,
    purchaseDeps,
    webhookDeps,
    sourceRepo,
    secretRepo,
    checkout,
    warn,
    wait,
  };
};

describe('organization Furgonetka inheritance integration', () => {
  it('enforces readiness, connects org OAuth, switches workspaces, enforces guards, single-flight refresh, webhooks, suspension, and sanitization', async () => {
    const h = buildHarness();
    const orgBrowser = { host: 'app.example.test', origin: appBaseUrl, sessionId: 'org-session-1' };
    const ws1Browser = { host: 'ws-1.example.test', origin: 'https://ws-1.example.test', sessionId: 'ws-session-1' };

    const refusedBeforeSetup = await switchOrganizationWorkspaceFurgonetkaSource(
      orgOwnerCtx('org-1'),
      { organizationId: 'org-1', tenantId: 'ws-1', group: FURGONETKA_CONFIG_GROUP, source: 'organization' },
      { workspaceFurgonetkaSources: h.sourceRepo, clock: h.clock, ids: h.ids },
    );
    expect(refusedBeforeSetup).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { reason: 'organization_furgonetka_unconfigured' } },
    });

    const configuredWs1 = await configureFurgonetka(
      workspaceCtx('ws-1', 'ws-only-owner'),
      { slot: 'production', app: { clientId: 'ws-client-id-1234', clientSecret: 'ws-client-secret-1234' }, defaults: sampleDefaults },
      h.settingsDeps,
    );
    expect(configuredWs1.ok).toBe(true);
    const wsStart = await startFurgonetkaOAuth(workspaceCtx('ws-1', 'ws-only-owner'), ws1Browser, 'production', false, h.settingsDeps);
    expect(wsStart.ok).toBe(true);
    if (!wsStart.ok) throw new Error('expected ws oauth start');
    const wsState = new URL(wsStart.value.url).searchParams.get('state') ?? '';
    const wsFinish = await finishFurgonetkaOAuth(workspaceCtx('ws-1', 'ws-only-owner'), { host: ws1Browser.host, sessionId: ws1Browser.sessionId }, { state: wsState, code: 'fake-code' }, h.settingsDeps);
    expect(wsFinish).toEqual(ok({ status: 'connected' }));
    const wsWebhook = await rotateFurgonetkaWebhook(workspaceCtx('ws-1', 'ws-only-owner'), ws1Browser, 'production', '/api/webhooks/furgonetka/', h.webhookDeps);
    expect(wsWebhook.ok).toBe(true);
    const wsWebhookToken = wsWebhook.ok ? (wsWebhook.value.url?.split('/').at(-1) ?? '') : '';

    const unverifiedOAuth = await startOrganizationFurgonetkaOAuth(
      orgOwnerCtx('org-1', 'active', false),
      orgBrowser,
      'org-1',
      'production',
      false,
      h.settingsDeps,
    );
    expect(unverifiedOAuth).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const unverifiedWebhook = await rotateOrganizationFurgonetkaWebhook(
      orgOwnerCtx('org-1', 'active', false),
      orgBrowser,
      'org-1',
      'production',
      '/api/webhooks/furgonetka/',
      h.webhookDeps,
    );
    expect(unverifiedWebhook).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    const orgConfig = await configureOrganizationFurgonetka(
      orgOwnerCtx('org-1'),
      'org-1',
      { slot: 'production', app: { clientId: 'org-client-id-5678', clientSecret: 'org-client-secret-5678' } },
      h.settingsDeps,
    );
    expect(orgConfig.ok).toBe(true);

    const orgStart = await startOrganizationFurgonetkaOAuth(orgOwnerCtx('org-1'), orgBrowser, 'org-1', 'production', false, h.settingsDeps);
    expect(orgStart.ok).toBe(true);
    if (!orgStart.ok) throw new Error('expected org oauth start');
    const orgAuthUrl = new URL(orgStart.value.url);
    expect(`${orgAuthUrl.origin}${orgAuthUrl.pathname}`).toBe(`${appBaseUrl}/api/organizations/org-1/furgonetka/oauth/callback`);
    const orgState = orgAuthUrl.searchParams.get('state') ?? '';

    const wrongHostFinish = await finishOrganizationFurgonetkaOAuth(
      orgOwnerCtx('org-1'),
      { host: 'wrong.example.test', sessionId: orgBrowser.sessionId },
      'org-1',
      { state: orgState, code: 'fake-code' },
      h.settingsDeps,
    );
    expect(wrongHostFinish).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    const orgFinish = await finishOrganizationFurgonetkaOAuth(
      orgOwnerCtx('org-1'),
      { host: orgBrowser.host, sessionId: orgBrowser.sessionId },
      'org-1',
      { state: orgState, code: 'fake-code' },
      h.settingsDeps,
    );
    expect(orgFinish).toEqual(ok({ status: 'connected' }));

    const stillMissingDefaults = await switchOrganizationWorkspaceFurgonetkaSource(
      orgOwnerCtx('org-1'),
      { organizationId: 'org-1', tenantId: 'ws-1', group: FURGONETKA_CONFIG_GROUP, source: 'organization' },
      { workspaceFurgonetkaSources: h.sourceRepo, clock: h.clock, ids: h.ids },
    );
    expect(stillMissingDefaults).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { reason: 'organization_furgonetka_unconfigured' } },
    });

    const orgDefaults = await configureOrganizationFurgonetka(
      orgOwnerCtx('org-1'),
      'org-1',
      { slot: 'production', defaults: sampleDefaults },
      h.settingsDeps,
    );
    expect(orgDefaults.ok).toBe(true);
    const orgSettings = await getOrganizationFurgonetkaSettings(orgOwnerCtx('org-1'), 'org-1', h.settingsDeps);
    expect(orgSettings.ok).toBe(true);
    if (!orgSettings.ok) throw new Error('expected org settings');
    const orgCompanyId = orgSettings.value.slots.production.companyId;
    expect(orgCompanyId).not.toBeNull();
    if (orgCompanyId === null) throw new Error('expected companyId');

    const orgServices = await listOrganizationFurgonetkaServices(orgOwnerCtx('org-1'), 'org-1', 'production', h.settingsDeps);
    expect(orgServices.ok).toBe(true);

    for (const tenantId of ['ws-1', 'ws-2'] as const) {
      const switched = await switchOrganizationWorkspaceFurgonetkaSource(
        orgOwnerCtx('org-1'),
        { organizationId: 'org-1', tenantId, group: FURGONETKA_CONFIG_GROUP, source: 'organization' },
        { workspaceFurgonetkaSources: h.sourceRepo, clock: h.clock, ids: h.ids },
      );
      expect(switched).toEqual(ok({ changed: true }));
    }

    const effectiveResolver = createEffectiveTenantSecretResolver(
      createTenantSecretResolver(createTenantSecretRepository(h.db), secretCrypto),
      createEffectiveTenantConfigReader(h.db),
      secretCrypto,
    );
    expect(await effectiveResolver.resolve('ws-1', 'furgonetka.production.clientId')).toMatchObject({
      ok: false,
      error: { code: 'not_found', message: 'Inherited Furgonetka secret is not available' },
    });

    const ws1View = await getFurgonetkaSettings(workspaceCtx('ws-1', 'ws-only-owner'), h.settingsDeps);
    expect(ws1View.ok).toBe(true);
    if (ws1View.ok) {
      expect(ws1View.value.source).toBe('organization');
      expect(ws1View.value.organizationStatus).toBe('active');
      expect(ws1View.value.slots.production.status).toBe('connected');
      expect(ws1View.value.slots.production.companyId).toBe(orgCompanyId);
    }

    expect(await configureFurgonetka(
      workspaceCtx('ws-1', 'ws-only-owner'),
      { slot: 'production', app: { clientId: 'new-id', clientSecret: 'new-secret' } },
      h.settingsDeps,
    )).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });
    expect(await configureFurgonetka(
      workspaceCtx('ws-1', 'ws-only-owner'),
      { slot: 'production', defaults: sampleDefaults },
      h.settingsDeps,
    )).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });
    expect(await startFurgonetkaOAuth(workspaceCtx('ws-1', 'ws-only-owner'), ws1Browser, 'production', false, h.settingsDeps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });
    expect(await disconnectFurgonetka(workspaceCtx('ws-1', 'ws-only-owner'), ws1Browser, 'production', h.settingsDeps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });
    expect(await readFurgonetkaWebhook(workspaceCtx('ws-1', 'ws-only-owner'), ws1Browser, 'production', '/api/webhooks/furgonetka/', h.webhookDeps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });
    expect(await rotateFurgonetkaWebhook(workspaceCtx('ws-1', 'ws-only-owner'), ws1Browser, 'production', '/api/webhooks/furgonetka/', h.webhookDeps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });

    const pastedMap = await configureFurgonetka(
      workspaceCtx('ws-1', 'ws-only-owner'),
      { slot: 'production', map: { origin: 'https://ws-1.example.test', apiKey: 'ws1-map-key-9999' } },
      h.settingsDeps,
    );
    expect(pastedMap.ok).toBe(true);
    expect(await h.checkout.map?.('ws-1', 'https://ws-1.example.test')).toEqual({ apiKey: 'ws1-map-key-9999' });

    expect(await createFurgonetkaMapClient(workspaceCtx('ws-1', 'ws-only-owner'), ws1Browser, 'production', h.settingsDeps))
      .toMatchObject({ ok: false, error: { code: 'not_found' } });
    const orgOwnerMapClient = await createFurgonetkaMapClient(workspaceCtx('ws-1', 'org-owner'), ws1Browser, 'production', h.settingsDeps);
    expect(orgOwnerMapClient.ok).toBe(true);

    expect(await deleteOrganizationSecret(
      orgOwnerCtx('org-1'),
      { organizationId: 'org-1', key: 'furgonetka.production.clientId' },
      { organizationSecrets: h.secretRepo, ids: h.ids, clock: h.clock },
    )).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await disconnectOrganizationFurgonetka(orgOwnerCtx('org-1'), orgBrowser, 'org-1', 'production', h.settingsDeps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });
    expect(await configureOrganizationFurgonetka(orgOwnerCtx('org-1'), 'org-1', { slot: 'production', defaults: null }, h.settingsDeps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });
    expect(await configureOrganizationFurgonetka(
      orgOwnerCtx('org-1'),
      'org-1',
      { slot: 'production', app: { clientId: 'other-id-9999', clientSecret: 'other-secret-9999' } },
      h.settingsDeps,
    )).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });
    expect(await startOrganizationFurgonetkaOAuth(orgOwnerCtx('org-1'), orgBrowser, 'org-1', 'production', true, h.settingsDeps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });

    await h.db.update(organizationFurgonetkaSlots)
      .set({ reconnectRequired: true, grant: null })
      .where(and(eq(organizationFurgonetkaSlots.organizationId, 'org-1'), eq(organizationFurgonetkaSlots.slot, 'production')));
    const reconnectStart = await startOrganizationFurgonetkaOAuth(orgOwnerCtx('org-1'), orgBrowser, 'org-1', 'production', false, h.settingsDeps);
    expect(reconnectStart.ok).toBe(true);
    if (!reconnectStart.ok) throw new Error('expected reconnect start');
    const reconnectState = new URL(reconnectStart.value.url).searchParams.get('state') ?? '';
    const reconnectFinish = await finishOrganizationFurgonetkaOAuth(
      orgOwnerCtx('org-1'),
      { host: orgBrowser.host, sessionId: orgBrowser.sessionId },
      'org-1',
      { state: reconnectState, code: 'fake-code' },
      h.settingsDeps,
    );
    expect(reconnectFinish).toEqual(ok({ status: 'connected' }));

    const orgWebhook = await rotateOrganizationFurgonetkaWebhook(
      orgOwnerCtx('org-1'),
      orgBrowser,
      'org-1',
      'production',
      '/api/webhooks/furgonetka/',
      h.webhookDeps,
    );
    expect(orgWebhook.ok).toBe(true);
    const orgWebhookToken = orgWebhook.ok ? (orgWebhook.value.url?.split('/').at(-1) ?? '') : '';
    expect(orgWebhookToken.length).toBe(64);
    expect(await readOrganizationFurgonetkaWebhook(
      orgOwnerCtx('org-1'),
      { host: orgBrowser.host, sessionId: orgBrowser.sessionId },
      'org-1',
      'production',
      '/api/webhooks/furgonetka/',
      h.webhookDeps,
    )).toEqual(orgWebhook);

    expect(await receiveFurgonetkaWebhook(wsWebhookToken, '127.0.0.1', async () => ({ package_id: 901 }), h.webhookDeps)).toEqual(ok(false));

    const servicesList = await listFurgonetkaServices(workspaceCtx('ws-1', 'ws-only-owner'), 'production', h.settingsDeps);
    expect(servicesList.ok).toBe(true);
    if (!servicesList.ok || servicesList.value[0] === undefined) throw new Error('expected services');
    const firstService = servicesList.value[0];
    const orderShipping = orderShippingSchema.parse({
      carrier: 'furgonetka',
      label: 'Furgonetka DPD',
      rateId: 'rate-1',
      amountCents: 1500,
      vatRatePercent: 23,
      pickupPoint: null,
      furgonetka: {
        companyId: orgCompanyId,
        serviceId: firstService.serviceId,
        carrierCode: firstService.carrierCode,
        carrierLabel: firstService.carrierLabel,
      },
      phone: '+48500111222',
      address: { name: 'Buyer One', line1: 'Main 1', line2: null, postalCode: '00-001', city: 'Warsaw', country: 'PL' },
    });
    const orderLines = [
      { productId: 'p-1', name: 'Book', productType: 'physical' as const, grossCents: 2000, netCents: 1626, vatCents: 374, vatRate: 23 as const, vatExemptionBasis: null, issuedCount: 0 },
      { productId: 'shipping:rate-1', name: 'Furgonetka DPD', productType: 'shipping' as const, grossCents: 1500, netCents: 1220, vatCents: 280, vatRate: 23 as const, vatExemptionBasis: null, issuedCount: null },
    ];
    await h.db.insert(orders).values([
      { id: 'ord-ws1', tenantId: 'ws-1', memberId: 'm-1', productId: 'p-1', kind: 'one_time', status: 'paid', fulfilmentStatus: 'to_pack', amountCents: 3500, currency: 'PLN', provider: 'stripe', mode: 'live', shipping: orderShipping, createdAt: nowIso, lines: orderLines },
      { id: 'ord-ws2', tenantId: 'ws-2', memberId: 'm-2', productId: 'p-2', kind: 'one_time', status: 'paid', fulfilmentStatus: 'to_pack', amountCents: 3500, currency: 'PLN', provider: 'stripe', mode: 'live', shipping: orderShipping, createdAt: nowIso, lines: orderLines.map((line) => line.productId === 'p-1' ? { ...line, productId: 'p-2' } : line) },
      { id: 'ord-non-inheriting', tenantId: 'ws-non-inheriting', memberId: 'm-non-inheriting', productId: 'p-non-inheriting', kind: 'one_time', status: 'paid', fulfilmentStatus: 'to_pack', amountCents: 3500, currency: 'PLN', provider: 'stripe', mode: 'live', shipping: orderShipping, createdAt: nowIso, lines: orderLines.map((line) => line.productId === 'p-1' ? { ...line, productId: 'p-non-inheriting' } : line) },
      { id: 'ord-org2', tenantId: 'ws-org2', memberId: 'm-org2', productId: 'p-org2', kind: 'one_time', status: 'paid', fulfilmentStatus: 'to_pack', amountCents: 3500, currency: 'PLN', provider: 'stripe', mode: 'live', shipping: orderShipping, createdAt: nowIso, lines: orderLines.map((line) => line.productId === 'p-1' ? { ...line, productId: 'p-org2' } : line) },
    ]);

    const quoted = await quoteFurgonetkaShipment(workspaceCtx('ws-1', 'ws-only-owner'), { orderId: 'ord-ws1' }, h.purchaseDeps);
    expect(quoted.ok).toBe(true);
    if (!quoted.ok) throw new Error('expected quote');
    const staged = await buyFurgonetkaShipment(
      workspaceCtx('ws-1', 'ws-only-owner'),
      { orderId: 'ord-ws1', confirmation: quoted.value.handle },
      h.purchaseDeps,
    );
    expect(staged.ok).toBe(true);
    if (!staged.ok || staged.value.packageId === null || staged.value.consent === undefined) throw new Error('expected staged package needing regulations');
    expect(staged.value.state).toBe('regulations_required');
    const ws1PackageId = staged.value.packageId;

    expect(await acceptFurgonetkaRegulations(
      workspaceCtx('ws-1', 'ws-only-owner'),
      { orderId: 'ord-ws1', consent: staged.value.consent },
      ws1Browser,
      h.purchaseDeps,
    )).toMatchObject({ ok: false, error: { code: 'not_found' } });

    const staleWorkspaceSourceStore = { ...h.store, source: async () => ({ source: 'workspace' as const }) };
    expect(await createFurgonetkaMapClient(
      workspaceCtx('ws-1', 'ws-only-owner'),
      ws1Browser,
      'production',
      { ...h.settingsDeps, store: staleWorkspaceSourceStore },
    )).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await acceptFurgonetkaRegulations(
      workspaceCtx('ws-1', 'ws-only-owner'),
      { orderId: 'ord-ws1', consent: staged.value.consent },
      ws1Browser,
      { ...h.purchaseDeps, settings: { ...h.settingsDeps, store: staleWorkspaceSourceStore } },
    )).toMatchObject({ ok: false, error: { code: 'conflict' } });

    const acceptedByOrgOwner = await acceptFurgonetkaRegulations(
      workspaceCtx('ws-1', 'org-owner'),
      { orderId: 'ord-ws1', consent: staged.value.consent },
      ws1Browser,
      h.purchaseDeps,
    );
    expect(acceptedByOrgOwner.ok).toBe(true);

    const bought = await buyFurgonetkaShipment(
      workspaceCtx('ws-1', 'ws-only-owner'),
      { orderId: 'ord-ws1', confirmation: quoted.value.handle },
      h.purchaseDeps,
    );
    expect(bought.ok).toBe(true);
    if (!bought.ok) throw new Error('expected bought package');
    expect(bought.value.state).toBe('bought');

    await h.db.insert(tenantConfigSources).values({
      tenantId: 'ws-org2',
      configGroup: FURGONETKA_CONFIG_GROUP,
      source: 'organization',
      updatedAt: nowIso,
      updatedByUserId: 'org-owner',
    });

    await h.db.insert(orderShipments).values([
      {
        id: 'isolated-non-inheriting',
        tenantId: 'ws-non-inheriting',
        orderId: 'ord-non-inheriting',
        provider: 'furgonetka',
        environment: 'production',
        organizationId: String(orgCompanyId),
        providerShipmentId: ws1PackageId,
        status: 'bought',
        boughtAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: 'isolated-org2',
        tenantId: 'ws-org2',
        orderId: 'ord-org2',
        provider: 'furgonetka',
        environment: 'production',
        organizationId: String(orgCompanyId),
        providerShipmentId: ws1PackageId,
        status: 'bought',
        boughtAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ]);

    const notify = () => receiveFurgonetkaWebhook(orgWebhookToken, '198.51.100.10', async () => ({
      package_id: ws1PackageId, tracking_state: 'collected', event_id: 'event-1', event_ts: nowIso,
    }), h.webhookDeps);
    expect(await Promise.all([notify(), notify()])).toEqual([ok(true), ok(true)]);
    const history = createShipmentTrackingRepository(h.db);
    const notifications = (await history.list('ws-1', 'ord-ws1')).filter((event) => event.source === 'webhook');
    expect(notifications).toMatchObject([{ rawStatus: 'collected', shipped: false, emailQueued: false }]);
    expect(await history.list('ws-org2', 'ord-org2')).toEqual([]);
    expect(await history.list('ws-non-inheriting', 'ord-non-inheriting')).toEqual([]);
    expect((await h.purchaseDeps.orderDetails.findById('ws-1', 'ord-ws1'))?.fulfilmentStatus).toBe('to_pack');
    nowIso = '2026-12-19T12:00:05.000Z';
    const due = await h.trackingRepo.listDue(nowIso);
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({ source: 'organization', organizationId: 'org-1', tenantId: 'ws-1', orderId: 'ord-ws1' });
    const isolatedRowsAfterTargeted = await h.db.select({ id: orderShipments.id, dueAt: orderShipments.trackingRefreshDueAt })
      .from(orderShipments)
      .where(eq(orderShipments.providerShipmentId, ws1PackageId));
    expect(isolatedRowsAfterTargeted.find((r) => r.id === 'isolated-non-inheriting')?.dueAt).toBeNull();
    expect(isolatedRowsAfterTargeted.find((r) => r.id === 'isolated-org2')?.dueAt).toBeNull();
    vi.spyOn(h.provider, 'tracking').mockResolvedValue(ok({ trackingState: 'transit', trackingObservedAt: nowIso }));
    expect(await dispatchFurgonetkaTracking(h.webhookDeps)).toBe(0);
    expect(await h.trackingRepo.listDue(nowIso)).toEqual([]);
    expect((await h.purchaseDeps.orderDetails.findById('ws-1', 'ord-ws1'))?.fulfilmentStatus).toBe('shipped');
    expect(await history.list('ws-1', 'ord-ws1')).toContainEqual(expect.objectContaining({
      source: 'poll', rawStatus: 'transit', shipped: true, emailQueued: true,
    }));
    expect(await h.db.select({ id: emailOutbox.id }).from(emailOutbox).where(and(
      eq(emailOutbox.tenantId, 'ws-1'), eq(emailOutbox.kind, 'order-shipped'),
    ))).toHaveLength(1);

    await h.db.update(orderShipments)
      .set({ trackingRefreshDueAt: nowIso })
      .where(eq(orderShipments.id, 'isolated-non-inheriting'));
    await h.db.update(orderShipments)
      .set({ trackingRefreshDueAt: nowIso })
      .where(eq(orderShipments.id, 'isolated-org2'));
    expect(await h.trackingRepo.listDue(nowIso)).toEqual([]);
    await h.db.update(orderShipments)
      .set({ trackingRefreshDueAt: null })
      .where(eq(orderShipments.id, 'isolated-non-inheriting'));
    await h.db.update(orderShipments)
      .set({ trackingRefreshDueAt: null })
      .where(eq(orderShipments.id, 'isolated-org2'));

    await h.db.insert(orderShipments).values({
      id: 'dup-pkg-ws2',
      tenantId: 'ws-2',
      orderId: 'ord-ws2',
      provider: 'furgonetka',
      environment: 'production',
      organizationId: String(orgCompanyId),
      providerShipmentId: ws1PackageId,
      status: 'bought',
      boughtAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    h.warn.mockClear();
    expect(await receiveFurgonetkaWebhook(orgWebhookToken, '127.0.0.1', async () => ({ package_id: ws1PackageId }), h.webhookDeps)).toEqual(ok(true));
    expect(h.warn).toHaveBeenCalledWith('[organization-furgonetka-webhook] package-owner-conflict');
    expect(await h.trackingRepo.listDue('2026-12-19T12:00:10.000Z')).toEqual([]);

    expect(await receiveFurgonetkaWebhook(orgWebhookToken, '127.0.0.1', async () => ({}), h.webhookDeps)).toEqual(ok(true));
    const sweepDue = await h.trackingRepo.listDue('2026-12-19T12:00:15.000Z');
    expect(sweepDue.map((job) => job.tenantId).sort()).toEqual(['ws-1', 'ws-2']);
    const isolatedRowsAfterSweep = await h.db.select({ id: orderShipments.id, dueAt: orderShipments.trackingRefreshDueAt })
      .from(orderShipments)
      .where(eq(orderShipments.providerShipmentId, ws1PackageId));
    expect(isolatedRowsAfterSweep.find((r) => r.id === 'isolated-non-inheriting')?.dueAt).toBeNull();
    expect(isolatedRowsAfterSweep.find((r) => r.id === 'isolated-org2')?.dueAt).toBeNull();

    await h.db.update(organizationFurgonetkaSlots)
      .set({ expiresAt: Date.parse(nowIso) - 1000 })
      .where(and(eq(organizationFurgonetkaSlots.organizationId, 'org-1'), eq(organizationFurgonetkaSlots.slot, 'production')));
    const [r1, r2] = await Promise.all([
      listFurgonetkaServices(workspaceCtx('ws-1', 'ws-only-owner'), 'production', h.settingsDeps),
      listFurgonetkaServices(workspaceCtx('ws-2', 'org-owner'), 'production', h.settingsDeps),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    const [afterRefresh] = await h.db.select().from(organizationFurgonetkaSlots)
      .where(and(eq(organizationFurgonetkaSlots.organizationId, 'org-1'), eq(organizationFurgonetkaSlots.slot, 'production')));
    expect(afterRefresh?.refreshVersion).toBe(1);

    await h.db.update(organizations).set({ status: 'suspended' }).where(eq(organizations.id, 'org-1'));
    const suspendedView = await getFurgonetkaSettings(workspaceCtx('ws-1', 'ws-only-owner'), h.settingsDeps);
    expect(suspendedView.ok).toBe(true);
    if (suspendedView.ok) {
      expect(suspendedView.value.source).toBe('organization');
      expect(suspendedView.value.organizationStatus).toBe('suspended');
      expect(suspendedView.value.slots.production).toEqual({
        status: 'not_configured', clientId: null, clientSecret: null, companyId: null, defaults: null, map: null,
      });
    }
    expect(await h.checkout.company('ws-1', 'production')).toBeNull();
    expect(await h.checkout.map?.('ws-1', 'https://ws-1.example.test')).toBeNull();
    expect(await listFurgonetkaServices(workspaceCtx('ws-1', 'ws-only-owner'), 'production', h.settingsDeps))
      .toMatchObject({ ok: false, error: { code: 'integration_not_configured' } });
    expect(await h.trackingRepo.listDue('2026-12-19T12:00:20.000Z')).toEqual([]);
    expect(await receiveFurgonetkaWebhook(orgWebhookToken, '127.0.0.1', async () => ({}), h.webhookDeps)).toEqual(ok(false));

    const restoredWhileSuspended = await restoreWorkspaceFurgonetkaSource(
      workspaceCtx('ws-1', 'ws-only-owner', 'direct'),
      { group: FURGONETKA_CONFIG_GROUP, source: 'workspace' },
      { workspaceFurgonetkaSources: h.sourceRepo, clock: h.clock, ids: h.ids },
    );
    expect(restoredWhileSuspended).toEqual(ok({ changed: true }));

    await h.db.update(furgonetkaSlots)
      .set({ companyId: orgCompanyId + 999 })
      .where(and(eq(furgonetkaSlots.tenantId, 'ws-1'), eq(furgonetkaSlots.slot, 'production')));

    const ws1RestoredView = await getFurgonetkaSettings(workspaceCtx('ws-1', 'ws-only-owner'), h.settingsDeps);
    expect(ws1RestoredView.ok).toBe(true);
    if (ws1RestoredView.ok) {
      expect(ws1RestoredView.value.source).toBe('workspace');
      expect(ws1RestoredView.value.slots.production.status).toBe('connected');
      expect(ws1RestoredView.value.slots.production.map).toBeNull();
    }
    expect(await h.checkout.map?.('ws-1', 'https://ws-1.example.test')).toBeNull();

    await h.db.update(organizations).set({ status: 'active' }).where(eq(organizations.id, 'org-1'));
    const otherCrypto = createSecretCrypto(Buffer.alloc(32, 99).toString('base64'));
    await sanitizeFurgonetkaConnections(h.db, otherCrypto, h.ids);
    const [sanitizedOrgSlot] = await h.db.select().from(organizationFurgonetkaSlots)
      .where(and(eq(organizationFurgonetkaSlots.organizationId, 'org-1'), eq(organizationFurgonetkaSlots.slot, 'production')));
    expect(sanitizedOrgSlot?.grant).toBeNull();
    expect(sanitizedOrgSlot?.companyId).toBeNull();
    expect(await h.db.select().from(organizationFurgonetkaOAuthStates)).toEqual([]);

    const [sanitizedWsSlot] = await h.db.select().from(furgonetkaSlots)
      .where(and(eq(furgonetkaSlots.tenantId, 'ws-1'), eq(furgonetkaSlots.slot, 'production')));
    expect(sanitizedWsSlot?.grant).toBeNull();

    const audits = await h.db.select().from(organizationAuditEvents);
    expect(audits.map((event) => event.kind)).toEqual(expect.arrayContaining([
      'furgonetka.configured',
      'furgonetka.connected',
      'furgonetka.webhook_rotated',
      'config_source.changed',
    ]));
    expect((await h.db.select().from(tenantAuditEvents)).some((event) => event.reason?.startsWith('shipping_furgonetka:'))).toBe(true);
    expect((await h.db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, 'ws-1')))).toEqual([]);
    expect((await h.db.select().from(organizationSecrets).where(eq(organizationSecrets.organizationId, 'org-1'))).length).toBe(2);

    const jobRow = sweepDue[0];
    if (jobRow !== undefined) {
      await refreshQueuedFurgonetkaShipment(jobRow, h.purchaseDeps, h.trackingRepo);
    }
  });

  const readTogether = (repository: FurgonetkaTrackingRepository, callers: number): FurgonetkaTrackingRepository => {
    let release = (): void => undefined;
    const allArrived = new Promise<void>((resolve) => { release = resolve; });
    let reads = 0;
    const meet = async <Row>(row: Row): Promise<Row> => {
      reads += 1;
      if (reads === callers) release();
      await allArrived;
      return row;
    };
    return {
      ...repository,
      readWebhook: async (tenantId, slot) => meet(await repository.readWebhook(tenantId, slot)),
      readOrganizationWebhook: async (organizationId, slot) => meet(await repository.readOrganizationWebhook?.(organizationId, slot) ?? null),
    };
  };

  it.each(['workspace', 'organization'] as const)('keeps the link of one of two overlapping %s webhook rotations and answers a conflict to the other', async (scope) => {
    const h = buildHarness();
    const prefix = '/api/webhooks/furgonetka/';
    const connection = { slot: 'sandbox' as const, companyId: 5201, generation: `overlap-${scope}`, grant: { ciphertext: 'test-envelope' } };
    await h.db.insert(furgonetkaSlots).values({ tenantId: 'ws-solo', ...connection }).onConflictDoNothing();
    await h.db.insert(organizationFurgonetkaSlots).values({ organizationId: 'org-2', ...connection }).onConflictDoNothing();
    const soloBrowser = { host: 'ws-solo.example.test', origin: 'https://ws-solo.example.test', sessionId: 'solo-session' };
    const orgBrowser = { host: 'app.example.test', origin: appBaseUrl, sessionId: 'org-session' };
    const rotate = (deps: FurgonetkaWebhookDeps) => scope === 'workspace'
      ? rotateFurgonetkaWebhook(workspaceCtx('ws-solo', 'ws-only-owner'), soloBrowser, 'sandbox', prefix, deps)
      : rotateOrganizationFurgonetkaWebhook(orgOwnerCtx('org-2'), orgBrowser, 'org-2', 'sandbox', prefix, deps);
    const current = () => scope === 'workspace'
      ? readFurgonetkaWebhook(workspaceCtx('ws-solo', 'ws-only-owner'), soloBrowser, 'sandbox', prefix, h.webhookDeps)
      : readOrganizationFurgonetkaWebhook(orgOwnerCtx('org-2'), orgBrowser, 'org-2', 'sandbox', prefix, h.webhookDeps);
    const rotationAudits = async () => (await h.db.select().from(organizationAuditEvents).where(and(
      eq(organizationAuditEvents.organizationId, 'org-2'),
      eq(organizationAuditEvents.kind, 'furgonetka.webhook_rotated'),
    ))).length;
    const rotateTogether = async () => {
      const deps = { ...h.webhookDeps, repository: readTogether(h.trackingRepo, 2) };
      const answers = await Promise.all([rotate(deps), rotate(deps)]);
      return { saved: answers.filter((answer) => answer.ok), refused: answers.filter((answer) => !answer.ok) };
    };
    const conflict = { ok: false, error: { code: 'conflict', message: 'The Furgonetka connection changed. Try again.' } };
    const auditsPerRotation = scope === 'organization' ? 1 : 0;

    expect(await current()).toEqual(ok({ url: null }));
    const creation = await rotateTogether();
    expect(creation.refused).toMatchObject([conflict]);
    expect(creation.saved).toEqual([await current()]);
    expect(await rotationAudits()).toBe(auditsPerRotation);

    const replacement = await rotateTogether();
    expect(replacement.refused).toMatchObject([conflict]);
    expect(replacement.saved).toEqual([await current()]);
    expect(replacement.saved).not.toEqual(creation.saved);
    expect(await rotationAudits()).toBe(2 * auditsPerRotation);

    const alone = await rotate(h.webhookDeps);
    expect(alone).toMatchObject({ ok: true });
    expect(alone).toEqual(await current());
    expect(alone).not.toEqual(replacement.saved[0]);
    expect(await rotationAudits()).toBe(3 * auditsPerRotation);

    const reconnected = { generation: `reconnected-${scope}` };
    await (scope === 'workspace'
      ? h.db.update(furgonetkaSlots).set(reconnected).where(eq(furgonetkaSlots.tenantId, 'ws-solo'))
      : h.db.update(organizationFurgonetkaSlots).set(reconnected).where(eq(organizationFurgonetkaSlots.organizationId, 'org-2')));
    expect(await current()).toEqual(ok({ url: null }));
    const afterReconnect = await rotate(h.webhookDeps);
    expect(afterReconnect).toMatchObject({ ok: true });
    expect(afterReconnect).toEqual(await current());
  });
});

describe('Furgonetka readings and the shipped e-mail', () => {
  const tenantId = 'ws-solo';
  const trackingNumber = 'TRACK001';
  const deliveredAt = '2026-12-19T11:50:00.000Z';
  const transitAt = '2026-12-19T11:40:00.000Z';
  const browser = { host: 'ws-solo.example.test', origin: 'https://ws-solo.example.test', sessionId: 'solo-session' };
  const ctx = workspaceCtx(tenantId, 'ws-only-owner');

  const gate = () => {
    let open: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => { open = resolve; });
    return { open, opened };
  };

  const boughtShipment = async (orderId: string, packageId: string) => {
    const h = buildHarness();
    const configured = await configureFurgonetka(ctx, { slot: 'production', app: { clientId: 'solo-client-id-1234', clientSecret: 'solo-client-secret-1234' }, defaults: sampleDefaults }, h.settingsDeps);
    expect(configured.ok).toBe(true);
    const started = await startFurgonetkaOAuth(ctx, browser, 'production', true, h.settingsDeps);
    if (!started.ok) throw new Error('expected oauth start');
    const state = new URL(started.value.url).searchParams.get('state') ?? '';
    expect(await finishFurgonetkaOAuth(ctx, browser, { state, code: 'fake-code' }, h.settingsDeps)).toEqual(ok({ status: 'connected' }));
    const stage = { reference: 'demo_01234567890123456', serviceId: 202, fingerprint: 'a'.repeat(64), format: 'pdf_a6' as const };
    await h.db.insert(orders).values({
      id: orderId, tenantId, memberId: 'm-solo', productId: 'p-solo', kind: 'one_time', status: 'paid', fulfilmentStatus: 'to_pack',
      amountCents: 3500, currency: 'PLN', provider: 'stripe', mode: 'live', createdAt: nowIso,
      shipping: orderShippingSchema.parse({
        carrier: 'furgonetka', label: 'Furgonetka DPD', rateId: 'rate-1', amountCents: 1500, vatRatePercent: 23, pickupPoint: null, phone: '+48500111222',
        furgonetka: { companyId: 201, serviceId: 202, carrierCode: 'dpd', carrierLabel: 'DPD test pickup' },
        address: { name: 'Buyer One', line1: 'Main 1', line2: null, postalCode: '00-001', city: 'Warsaw', country: 'PL' },
      }),
      lines: [
        { productId: 'p-solo', name: 'Book', productType: 'physical', grossCents: 2000, netCents: 1626, vatCents: 374, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 },
        { productId: 'shipping:rate-1', name: 'Furgonetka DPD', productType: 'shipping', grossCents: 1500, netCents: 1220, vatCents: 280, vatRate: 23, vatExemptionBasis: null, issuedCount: null },
      ],
    });
    await h.db.insert(orderShipments).values({
      id: `shipment-${orderId}`, tenantId, orderId, provider: 'furgonetka', environment: 'production', organizationId: '201', providerShipmentId: packageId,
      status: 'bought', furgonetkaStage: stage, furgonetkaCharge: { uuid: nextId(), grossCents: 1549 },
      createAttemptedAt: nowIso, boughtAt: nowIso, createdAt: nowIso, updatedAt: nowIso,
    });
    const refresh = async (
      { trackingNumber: observedNumber, ...observation }: FurgonetkaTrackingObservation & { trackingNumber: string | null },
      change: { now?: string; markShipped?: boolean; beforeAnswer?: () => Promise<unknown> } = {},
    ) => {
      const clock = { nowIso: () => change.now ?? nowIso };
      return refreshFurgonetkaShipment(ctx, { orderId, markShipped: change.markShipped }, {
        ...h.purchaseDeps, clock,
        provider: {
          ...h.provider,
          packageDetails: async () => ok({ id: packageId, reference: stage.reference, serviceId: stage.serviceId, grossCents: 1549, state: 'ordered' as const,
            addedAt: nowIso, draft: null, trackingNumber: observedNumber, sendingCode: null }),
          tracking: async () => {
            await change.beforeAnswer?.();
            return ok(observation);
          },
        },
      });
    };
    const shipped = async () => (await h.purchaseDeps.orderDetails.findById(tenantId, orderId))?.fulfilmentStatus === 'shipped';
    const shippedBy = async () => (await h.purchaseDeps.orderDetails.findById(tenantId, orderId))?.shipment?.shippedBy;
    const emails = async () => (await h.db.select().from(emailOutbox).where(and(eq(emailOutbox.tenantId, tenantId), eq(emailOutbox.kind, 'order-shipped'))))
      .filter((row) => JSON.stringify(row.payload).includes(`"orderNumber":"${orderId}"`));
    return { ...h, refresh, shipped, shippedBy, emails };
  };

  it('ships without an e-mail when a stale moving reading arrives after the first delivered one', async () => {
    const h = await boughtShipment('stale-transit', '9001');
    expect(await h.refresh({ trackingState: 'delivered', trackingObservedAt: deliveredAt, trackingNumber: null })).toMatchObject({ ok: true, value: { trackingState: 'delivered' } });
    expect(await h.refresh({ trackingState: 'transit', trackingObservedAt: transitAt, trackingNumber })).toMatchObject({ ok: true, value: { trackingState: 'delivered' } });
    expect(await h.shipped()).toBe(false);
    expect(await h.refresh({ trackingState: 'delivered', trackingObservedAt: deliveredAt, trackingNumber })).toMatchObject({ ok: true, value: { trackingState: 'delivered' } });
    expect(await h.shipped()).toBe(true);
    expect(await h.emails()).toEqual([]);
  });

  it('ships without an e-mail when a refresh that lost its lease stores a moving reading after the first delivered one', async () => {
    const h = await boughtShipment('lost-lease', '9002');
    const asked = gate();
    const release = gate();
    const abandoned = h.refresh({ trackingState: 'transit', trackingObservedAt: transitAt, trackingNumber: null }, { beforeAnswer: async () => {
      asked.open();
      await release.opened;
    } });
    await Promise.race([asked.opened, abandoned]);
    const takenOverAt = new Date(Date.parse(nowIso) + 91_000).toISOString();
    try {
      expect(await h.refresh({ trackingState: 'delivered', trackingObservedAt: deliveredAt, trackingNumber: null }, { now: takenOverAt }))
        .toMatchObject({ ok: true, value: { trackingState: 'delivered' } });
    } finally {
      release.open();
    }
    expect(await abandoned).toMatchObject({ ok: false });
    expect((await h.purchaseDeps.tracking?.listInStoredOrder(tenantId, 'lost-lease'))?.map((reading) => reading.status)).toEqual(['delivered', 'in_transit']);
    expect(await h.refresh({ trackingState: 'delivered', trackingObservedAt: deliveredAt, trackingNumber }, { now: takenOverAt })).toMatchObject({ ok: true });
    expect(await h.shipped()).toBe(true);
    expect(await h.emails()).toEqual([]);
  });

  it('ships a parcel first seen delivered without an e-mail on a plain refresh', async () => {
    const h = await boughtShipment('plain-refresh', '9003');
    expect(await h.refresh({ trackingState: 'delivered', trackingObservedAt: deliveredAt, trackingNumber })).toMatchObject({ ok: true });
    expect(await h.shippedBy()).toBe('shipment-tracking');
    expect(await h.emails()).toEqual([]);
  });

  it.each([
    { trackingState: 'delivered', packageId: '9004' },
    { trackingState: 'transit', packageId: '9005' },
    { trackingState: 'waiting', packageId: '9006' },
  ] as const)('sends one e-mail when staff mark a parcel as shipped while the carrier reports $trackingState', async ({ trackingState, packageId }) => {
    const h = await boughtShipment(`staff-${trackingState}`, packageId);
    const markShipped = () => h.refresh({ trackingState, trackingObservedAt: deliveredAt, trackingNumber }, { markShipped: true });
    expect(await markShipped()).toMatchObject({ ok: true, value: { trackingState } });
    expect(await markShipped()).toMatchObject({ ok: true, value: { trackingState } });
    expect(await h.emails()).toHaveLength(1);
    expect(await h.shippedBy()).toBe('ws-only-owner');
  });

  it('sends one e-mail when staff mark a parcel as shipped on a newer moving reading after the first delivered one', async () => {
    const h = await boughtShipment('staff-newer-transit', '9007');
    expect(await h.refresh({ trackingState: 'delivered', trackingObservedAt: deliveredAt, trackingNumber: null })).toMatchObject({ ok: true });
    expect(await h.refresh({ trackingState: 'transit', trackingObservedAt: transitAt, trackingNumber })).toMatchObject({ ok: true });
    expect(await h.shipped()).toBe(false);
    expect(await h.refresh({ trackingState: 'transit', trackingObservedAt: nowIso, trackingNumber }, { markShipped: true }))
      .toMatchObject({ ok: true, value: { trackingState: 'transit' } });
    expect(await h.emails()).toHaveLength(1);
    expect(await h.shippedBy()).toBe('ws-only-owner');
  });

  it('sends one e-mail when an expired refresh stores delivered before the staff refresh stores movement', async () => {
    const h = await boughtShipment('staff-takeover', '9008');
    const asked = gate();
    const release = gate();
    const expired = h.refresh({ trackingState: 'delivered', trackingObservedAt: deliveredAt, trackingNumber: null }, { beforeAnswer: async () => {
      asked.open();
      await release.opened;
    } });
    await Promise.race([asked.opened, expired]);
    try {
      expect(await h.refresh({ trackingState: 'transit', trackingObservedAt: nowIso, trackingNumber }, {
        now: new Date(Date.parse(nowIso) + 91_000).toISOString(), markShipped: true,
        beforeAnswer: async () => {
          release.open();
          expect(await expired).toMatchObject({ ok: false });
        },
      })).toMatchObject({ ok: true, value: { trackingState: 'transit' } });
    } finally {
      release.open();
    }
    expect((await h.purchaseDeps.tracking?.listInStoredOrder(tenantId, 'staff-takeover'))?.map((reading) => reading.status)).toEqual(['delivered', 'in_transit']);
    expect(await h.emails()).toHaveLength(1);
    expect(await h.shippedBy()).toBe('ws-only-owner');
  });
});
