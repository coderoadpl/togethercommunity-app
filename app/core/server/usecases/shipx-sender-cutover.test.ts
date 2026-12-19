import { describe, expect, it, vi } from 'vitest';

import {
  err,
  notFound,
  ok,
  orderListItemSchema,
  productSchema,
  type Identity,
  type OrderListItem,
  type ShipxSender,
  type TenantSecret,
  type TenantSecretKey,
} from '#core/domain/index.js';

import type { ShipxSenderStore } from '../shipx-sender-ports.js';
import { storedShipxSenderOf } from '../testing/change-proposal-fakes.js';
import { createInMemoryTenantDomainRepository } from '../testing/tenant-domain-fakes.js';
import {
  createScriptedShipxClient,
  createShipxSettingsRepositoryFake,
  createShipxShipmentRepositoryFake,
  remoteShipment,
  workspaceShipxConfig,
} from '../testing/shipx-fakes.js';
import { applyShipxSender } from './shipx-sender.js';
import { createInpostShipment, type CreateInpostShipmentDeps } from './shipx.js';

const TENANT = 'workspace';
const NOW = '2026-11-08T10:00:00.000Z';

const identity: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme Shop', staffRole: 'owner', memberId: null, memberDisplayName: null,
  memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
};

const previous: ShipxSender = {
  name: 'Acme Studio', company: null, email: 'parcels@acme.example.test', phone: '600000000',
  street: 'Main', buildingNumber: '1', city: 'Warsaw', postCode: '00-001',
};

const approved: ShipxSender = { ...previous, street: 'Harbour', buildingNumber: '9', city: 'Gdansk', postCode: '80-001' };

const order = (id: string): OrderListItem => ({
  ...orderListItemSchema.parse({
    id, tenantId: TENANT, memberId: 'member-1', productId: 'stand', priceId: null, kind: 'one_time', status: 'paid', amountCents: 3499,
    currency: 'PLN', provider: 'stripe', providerObjectIds: {}, couponId: null, discountCents: 0, createdAt: '2026-11-04T09:00:00.000Z',
    paidAt: '2026-11-04T09:01:00.000Z', memberEmail: 'buyer@example.test', memberName: 'Ada Buyer', productTitle: 'Printed stand', couponCode: null,
    lines: [{ productId: 'stand', name: 'stand', productType: 'physical', grossCents: 1000, netCents: 1000, vatRate: 23, vatCents: 0, vatExemptionBasis: null, issuedCount: 0 }],
    shipping: {
      rateId: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost',
      pickupPoint: { provider: 'inpost', code: 'WAW01M', name: null, address: null },
      address: { name: 'Ada Buyer', line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' },
      phone: '+48600000002',
    },
    fulfilmentStatus: 'to_pack',
  }),
  mode: 'live',
});

const secrets: Partial<Record<TenantSecretKey, string>> = { 'shipx.production.organizationId': '1234', 'shipx.production.token': 'token' };

const secretRow = (key: TenantSecretKey, value: string): TenantSecret => ({
  id: key, tenantId: TENANT, key, ciphertext: value, iv: 'iv', authTag: 'tag', maskedPreview: '••••', updatedAt: NOW,
});

describe('the cutover of an approved sender', () => {
  it('keeps the previous sender for a label already being created and uses the approved one for the next label', async () => {
    const settings = createShipxSettingsRepositoryFake({ [TENANT]: { sender: previous } });
    const senderColumn: ShipxSenderStore = {
      read: async (tenantId) => storedShipxSenderOf(settings.rows.get(tenantId)?.sender ?? null),
      save: async (tenantId, sender) => { await settings.repository.saveSettings(tenantId, { sender }); },
      saveIfNotInherited: async (tenantId, sender) => {
        await settings.repository.saveSettings(tenantId, { sender });
        return { status: 'saved' };
      },
    };
    const approvalCommits = vi.fn(async () => {
      const applied = await applyShipxSender({ identity }, { sender: approved }, { shipxSender: senderColumn });
      expect(applied.ok).toBe(true);
    });
    let creates = 0;
    const client = createScriptedShipxClient({
      create: async () => {
        creates += 1;
        if (creates === 1) await approvalCommits();
        return ok(remoteShipment(`shipment-${String(creates)}`, { status: 'confirmed', trackingNumber: `52000001139520002575431${String(creates)}` }));
      },
    });
    const orders = new Map([['order-first', order('order-first')], ['order-next', order('order-next')]]);
    const findById = async (tenantId: string, id: string) => (tenantId === TENANT ? orders.get(id) ?? null : null);
    let id = 0;
    const deps: CreateInpostShipmentDeps = {
      orderDetails: { findById },
      products: { findByIds: async () => [productSchema.parse({
        id: 'stand', tenantId: TENANT, type: 'physical', slug: 'stand', title: 'Stand', description: '', coverUrl: null, priceCents: 1000,
        currency: 'PLN', published: true, deliveryMethod: 'shipping', parcelTemplate: 'small', accessItems: [], legacyId: null, createdAt: NOW,
      })] },
      shipxShipments: createShipxShipmentRepositoryFake().repository,
      shipxConfig: workspaceShipxConfig({
        listByTenant: async () => (['shipx.production.organizationId', 'shipx.production.token'] as const)
          .flatMap((key) => {
            const value = secrets[key];
            return value === undefined ? [] : [secretRow(key, value)];
          }),
      }, settings.repository),
      secretCrypto: { decrypt: (input) => ok(input.ciphertext) },
      shipx: { real: client.client, fake: createScriptedShipxClient().client },
      ids: { nextId: () => `id-${String(++id)}` },
      clock: { nowIso: () => NOW },
      wait: async () => undefined,
      ship: {
        tenantDomains: createInMemoryTenantDomainRepository(), appBaseUrl: 'https://app.together.test', baseDomain: 'together.test', singleTenantMode: false,
        orderDetails: { findById }, fulfilment: { ship: async () => err(notFound('not used')) }, members: { findById: async () => null },
        tenants: { findSettings: async () => null }, ids: { nextId: () => 'ship-id' }, clock: { nowIso: () => NOW }, dispatchEmail: vi.fn(),
      },
    };
    const staff = { identity, capabilities: ['order:read' as const, 'order:write' as const] };

    expect(await createInpostShipment(staff, { orderId: 'order-first' }, deps)).toMatchObject({ ok: true });
    expect(approvalCommits).toHaveBeenCalledTimes(1);
    expect(settings.rows.get(TENANT)?.sender).toEqual(approved);
    expect(await createInpostShipment(staff, { orderId: 'order-next' }, deps)).toMatchObject({ ok: true });

    expect(client.calls.create.map((request) => request.sender)).toEqual([previous, approved]);
  });
});
