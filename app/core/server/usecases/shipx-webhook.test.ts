import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SHIPX_COURIER_SENDING_METHOD,
  DEFAULT_SHIPX_LOCKER_SENDING_METHOD,
  ok,
  type Identity,
} from '#core/domain/index.js';
import type { ShipxConfigSnapshot, StoredShipxSecret } from '../ports.js';
import type { ShipmentTrackingRepository } from '../shipment-tracking-ports.js';
import { createProviderWebhookOriginResolver, createSurfaceLinkResolver } from '../surface-links.js';
import { createScriptedShipxClient, createShipxShipmentRepositoryFake } from '../testing/shipx-fakes.js';
import { FOUR_SURFACE_HOSTS, PROVIDER_WEBHOOK_SCENARIOS, withoutAssignments } from '../testing/surface-origin-fakes.js';
import { receiveShipxWebhook, rotateShipxWebhook, type ShipxWebhookDeps } from './shipx.js';

const capability = 'a'.repeat(64);
const now = '2026-12-21T10:00:00.000Z';
const secret = 'shared-webhook-secret';
const organizationId = '1234';

const secretRow = (value: string): StoredShipxSecret => ({
  ciphertext: value,
  iv: 'iv',
  authTag: 'tag',
  maskedPreview: '••••',
  updatedAt: now,
});

const config = (overrides: Partial<ShipxConfigSnapshot> = {}): ShipxConfigSnapshot => ({
  source: 'workspace',
  organizationStatus: null,
  legacyEnvironment: null,
  sender: null,
  lockerSendingMethod: DEFAULT_SHIPX_LOCKER_SENDING_METHOD,
  courierSendingMethod: DEFAULT_SHIPX_COURIER_SENDING_METHOD,
  secrets: {
    'shipx.production.organizationId': secretRow(organizationId),
    'shipx.production.token': secretRow('shipx-token'),
    'shipx.production.webhookSecret': secretRow(secret),
  },
  ...overrides,
});

const unsignedConfig = (): ShipxConfigSnapshot => config({
  secrets: {
    'shipx.production.organizationId': secretRow(organizationId),
    'shipx.production.token': secretRow('shipx-token'),
  },
});

const body = JSON.stringify({
  event_ts: '2026-12-21 10:00:00 +0000',
  event: 'shipment_status_changed',
  organization_id: organizationId,
  payload: { shipment_id: 'shipment-1', status: 'dispatched', tracking_number: 'PL123' },
});

const harness = (overrides: Partial<ShipxWebhookDeps> = {}) => {
  const tracking: ShipmentTrackingRepository = {
    record: vi.fn(async () => true),
    list: vi.fn(async () => []),
    listInStoredOrder: vi.fn(async () => []),
    listDueShipx: vi.fn(async () => []),
    scheduleShipx: vi.fn(async () => undefined),
    settleShipx: vi.fn(async () => undefined),
    findShipxWebhook: vi.fn(async (hash: string) => hash === `hash:${capability}` ? { tenantId: 'workspace', environment: 'production' as const, organizationId } : null),
    findShipxShipment: vi.fn(async () => ({ orderId: 'order-1' })),
    rotateShipxWebhook: vi.fn(async () => true),
    readShipxWebhook: vi.fn(async () => null),
  };
  const verifySignature = vi.fn(({ secret: received }: { body: string; timestamp: string; signature: string; secret: string }) => received === secret);
  const shipmentRepository = createShipxShipmentRepositoryFake();
  const scripted = createScriptedShipxClient();
  const deps: ShipxWebhookDeps = {
    orderDetails: { findById: vi.fn(async () => null) },
    shipxShipments: shipmentRepository.repository,
    shipxConfig: { readShipx: vi.fn(async () => config()) },
    secretCrypto: { decrypt: vi.fn((row: StoredShipxSecret) => ok(row.ciphertext)) },
    shipx: { real: scripted.client, fake: scripted.client },
    clock: { nowIso: () => now },
    tracking,
    limiter: { buckets: { claim: vi.fn(async () => true), purgeExpired: vi.fn(async () => 0) }, clock: { nowIso: () => now } },
    studioOrigin: vi.fn(async () => 'https://workspace.example.org'),
    webhookOrigin: vi.fn(async () => 'https://workspace.example.org'),
    verifySignature,
    signer: { fingerprint: (value: string) => value },
    hashCapability: (value: string) => `hash:${value}`,
    randomState: () => 'nonce',
    ...overrides,
  };
  return { deps, tracking, verifySignature };
};

const input = (overrides: Partial<Parameters<typeof receiveShipxWebhook>[2]> = {}) => ({
  body,
  ...overrides,
});

describe('ShipX webhook receiver', () => {
  it('authenticates with the capability URL and schedules an authoritative refresh', async () => {
    const h = harness({ shipxConfig: { readShipx: vi.fn(async () => unsignedConfig()) } });

    await expect(receiveShipxWebhook(capability, '198.51.100.10', input(), h.deps)).resolves.toEqual({ ok: true, value: true });
    expect(h.verifySignature).not.toHaveBeenCalled();
    expect(h.tracking.findShipxShipment).toHaveBeenCalledWith({
      tenantId: 'workspace', environment: 'production', organizationId, shipmentId: 'shipment-1', trackingNumber: 'PL123',
    });
    expect(h.tracking.scheduleShipx).toHaveBeenCalledWith('workspace', 'order-1', now, 'webhook');
    expect(h.tracking.record).toHaveBeenCalledWith(expect.objectContaining({
      orderId: 'order-1', source: 'webhook', rawStatus: 'dispatched', trackingNumber: 'PL123', occurredAt: now, receivedAt: now,
    }));
  });

  it('requires a timestamped signature when a webhook secret is configured', async () => {
    const h = harness();

    for (const headers of [{}, { timestamp: now }, { signature: 'valid-signature' }]) {
      await expect(receiveShipxWebhook(capability, '198.51.100.10', input(headers), h.deps)).resolves.toEqual({ ok: true, value: false });
    }
    expect(h.tracking.findShipxShipment).not.toHaveBeenCalled();
    await expect(receiveShipxWebhook(capability, '198.51.100.10', input({ timestamp: now, signature: 'valid-signature' }), h.deps)).resolves.toEqual({ ok: true, value: true });
    expect(h.verifySignature).toHaveBeenCalledWith({ body, timestamp: now, signature: 'valid-signature', secret });
  });

  it('rejects timestamped signatures when no webhook secret is configured', async () => {
    const h = harness({ shipxConfig: { readShipx: vi.fn(async () => unsignedConfig()) } });

    await expect(receiveShipxWebhook(capability, '198.51.100.10', input({ timestamp: now, signature: 'valid-signature' }), h.deps)).resolves.toEqual({ ok: true, value: false });
  });

  it.each([
    ['2026-12-21T09:44:59.999Z', false],
    ['2026-12-21T09:45:00.000Z', true],
    ['2026-12-21T10:15:00.000Z', true],
    ['2026-12-21T10:15:00.001Z', false],
  ] as const)('enforces the 15-minute window for a signed notification at %s', async (timestamp, accepted) => {
    const h = harness();
    const notification = input({ timestamp, signature: 'valid-signature' });
    await expect(receiveShipxWebhook(capability, '198.51.100.10', notification, h.deps)).resolves.toEqual({ ok: true, value: accepted });
    expect(h.tracking.findShipxShipment).toHaveBeenCalledTimes(accepted ? 1 : 0);
  });

  it('rejects a mismatched organization binding before shipment lookup', async () => {
    const h = harness();
    const notification = input({ timestamp: now, signature: 'valid-signature' });
    await expect(receiveShipxWebhook(capability, '198.51.100.10', notification, {
      ...h.deps,
      shipxConfig: { readShipx: vi.fn(async () => config({ secrets: { ...config().secrets, 'shipx.production.organizationId': secretRow('different-org') } })) },
    })).resolves.toEqual({ ok: true, value: false });
    expect(h.tracking.findShipxShipment).not.toHaveBeenCalled();
  });

  it('acknowledges unsupported topics and malformed payloads without trusting webhook status', async () => {
    const h = harness({ shipxConfig: { readShipx: vi.fn(async () => unsignedConfig()) } });

    await expect(receiveShipxWebhook(capability, '198.51.100.10', input({ body: body.replace('shipment_status_changed', 'shipment_created') }), h.deps)).resolves.toEqual({ ok: true, value: true });
    await expect(receiveShipxWebhook(capability, '198.51.100.10', input({ body: JSON.stringify({ status: 'delivered' }) }), h.deps)).resolves.toEqual({ ok: true, value: true });
    expect(h.tracking.scheduleShipx).not.toHaveBeenCalled();
  });
});

describe('ShipX webhook address', () => {
  const owner: Identity = {
    userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null,
    tenantAccess: 'staff', tenantId: 'workspace', tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', staffGrantSource: 'direct',
    memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: null,
  };
  const routing = { appBaseUrl: 'https://start.example.org', baseDomain: 'example.org', singleTenantMode: false };
  const tenants = { findById: async (id: string) => ({ id, slug: 'acme', name: 'Acme', status: 'active' as const, plan: 'hosted' as const, contentVersion: 1 }) };

  it.each(PROVIDER_WEBHOOK_SCENARIOS)('is changed from the Studio origin only and keeps the unassigned address with $name', async (scenario) => {
    const origins = scenario.origins('workspace', routing);
    const link = createSurfaceLinkResolver(tenants, origins);
    const assigned = harness({ studioOrigin: (tenantId) => link(tenantId, 'studio'), webhookOrigin: createProviderWebhookOriginResolver(tenants, origins) });
    const unassigned = harness({ studioOrigin: (tenantId) => link(tenantId, 'studio'), webhookOrigin: createProviderWebhookOriginResolver(tenants, withoutAssignments(origins)) });
    const browserOn = (surface: 'studio' | 'checkout') => {
      const host = scenario.host(surface, 'acme.example.org');
      return { host, origin: `https://${host}`, sessionId: 'session-one' };
    };
    const studio = browserOn('studio');
    const rotated = await rotateShipxWebhook({ identity: owner }, studio, 'production', assigned.deps);
    expect(rotated).toEqual(await rotateShipxWebhook({ identity: owner }, studio, 'production', unassigned.deps));
    if (!rotated.ok || rotated.value.url === null) throw new Error('Expected a ShipX webhook address');
    expect(rotated.value.url).toMatch(/\/api\/webhooks\/shipx\//);
    expect(new URL(rotated.value.url).host).not.toBe(FOUR_SURFACE_HOSTS.studio);
    const checkout = browserOn('checkout');
    if (checkout.host !== studio.host) expect((await rotateShipxWebhook({ identity: owner }, checkout, 'production', assigned.deps)).ok).toBe(false);
  });
});
