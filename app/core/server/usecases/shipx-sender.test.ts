import { describe, expect, it, vi } from 'vitest';

import {
  CHANGE_PROPOSAL_LIMITS,
  changeProposalExpiresAt,
  ok,
  shipxSenderReview,
  type AppError,
  type Capability,
  type ChangeProposal,
  type Identity,
  type Product,
  type Result,
  type ShipxSender,
  type ShopManagementKey,
  type ShopManagementScope,
  type TenantSecret,
  type TenantSecretKey,
  type TenantSettings,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { ChangeProposalTransactionScope, ShipxConfigSnapshot, StorageProvider, TenantSecretResolver } from '../ports.js';
import type { ShipxSenderStore } from '../shipx-sender-ports.js';
import {
  changeProposalOwnerViewFakes,
  createChangeProposalStoreFake,
  createChangeProposalTransactionFake,
  createQuarantinedImagesFake,
  createUnreadNotificationsFake,
  emptyCatalogState,
  fakeContentHash,
  storedShipxSenderOf,
} from '../testing/change-proposal-fakes.js';
import { noProposedFiles } from '../testing/key-download-fakes.js';
import { createShipxSettingsRepositoryFake, workspaceShipxConfig } from '../testing/shipx-fakes.js';
import {
  approveChangeProposalGroup,
  createChangeProposalGroup,
  rejectChangeProposalGroup,
  submitGroupedChangeProposal,
} from './change-proposal-groups.js';
import { CHANGE_PROPOSAL_OPERATIONS } from './change-proposal-operations.js';
import {
  approveChangeProposal,
  getChangeProposal,
  rejectChangeProposal,
  submitChangeProposal,
  withdrawOwnChangeProposal,
} from './change-proposals.js';
import { shopManagementKeyCapabilities } from './shop-machine-auth.js';
import { getShipxSenderSettings, saveShipxSender, SHIPX_SENDER_UNCHANGED_MESSAGE } from './shipx-sender.js';

const TENANT = 'tenant-acme';
const NEIGHBOUR = 'tenant-studio';
const OWNER = 'user-owner';
const NOW = '2026-03-01T10:00:00.000Z';
const KEY_ID = 'key-sender';
const SENDER_SCOPES: ShopManagementScope[] = ['shop:integrations:write'];
const MIXED_SCOPES: ShopManagementScope[] = [
  'shop:catalog:read', 'shop:catalog:write', 'shop:settings:read', 'shop:settings:write', 'shop:integrations:write', 'shop:courses:read', 'shop:courses:write',
];

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  ...overrides,
});

const ownerSession: Ctx = { identity: identity() };
const neighbourOwner: Ctx = { identity: identity({ tenantId: NEIGHBOUR, tenantSlug: 'studio', userId: 'user-neighbour' }) };

const keyCtx = (scopes: ShopManagementScope[] = SENDER_SCOPES, mode: ShopManagementKey['mode'] = 'propose', apiKeyId = KEY_ID, tenantId = TENANT): Ctx => ({
  identity: identity({ tenantId }),
  capabilities: shopManagementKeyCapabilities({ scopes, mode }),
  machineActor: { kind: 'shop_management_key', apiKeyId, mode },
});

const shopKey = (overrides: Partial<ShopManagementKey> = {}): ShopManagementKey => ({
  id: KEY_ID, tenantId: TENANT, name: 'Shipping agent', keyHash: 'hash', scopes: MIXED_SCOPES, mode: 'propose',
  issuedByUserId: OWNER, createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-06-20T00:00:00.000Z', revokedAt: null,
  ...overrides,
});

const current: ShipxSender = {
  name: 'Acme Studio', company: null, email: 'parcels@acme.example.test', phone: '600000000',
  street: 'Main', buildingNumber: '1', city: 'Warsaw', postCode: '00-001',
};

const proposed: ShipxSender = { ...current, phone: '600000001', company: 'Acme Press' };

const product = (overrides: Partial<Product> = {}): Product => ({
  id: 'product-mug', tenantId: TENANT, type: 'physical', slug: 'mug', title: 'Mug', description: '', coverUrl: null,
  priceCents: 0, currency: 'EUR', published: false, visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup',
  accessItems: [], legacyId: null, createdAt: '2026-01-01T00:00:00.000Z', vatRate: null, vatExemptionBasis: null,
  ...overrides,
});

const shopSettings: TenantSettings = {
  name: 'Acme', socialLinks: [], signInNotice: { enabled: false, text: '' }, billingPortalUrl: null, bunnyStreamLibraryId: null,
  bunnyStreamCdnHostname: null, logoUrl: null, logoDarkUrl: null, accentColor: null, accentLight: null, faviconUrl: null,
  ogTitle: null, ogDescription: null, ogImageUrl: null, supportEmail: null, supportUrl: null, termsUrl: null,
  privacyUrl: null, defaultHomeSpaceId: null, invoiceVatMode: 'rate', invoiceVatRatePercent: 23, shippingRates: [],
};

const throwing = (name: string) => () => { throw new Error(`${name} must not be reached by the sender operation`); };

const refusingStorage: StorageProvider = {
  objectUrl: throwing('storage.objectUrl'), delete: throwing('storage.delete'), list: throwing('storage.list'), getObject: throwing('storage.getObject'),
  putObject: throwing('storage.putObject'), probe: throwing('storage.probe'), copyObject: throwing('storage.copyObject'), digestObject: throwing('storage.digestObject'),
  probeCors: throwing('storage.probeCors'), presignPut: throwing('storage.presignPut'), presignGet: throwing('storage.presignGet'), head: throwing('storage.head'),
  healthcheck: throwing('storage.healthcheck'), test: throwing('storage.test'),
};

const refusingSecrets: TenantSecretResolver = { resolve: throwing('secretResolver.resolve') };

const unwrap = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
};

const harness = (keys: ShopManagementKey[] = [shopKey()]) => {
  const state = emptyCatalogState();
  state.products.push(product(), product({ id: 'product-neighbour', tenantId: NEIGHBOUR, slug: 'neighbour' }));
  state.settings.push({ tenantId: TENANT, settings: structuredClone(shopSettings) }, { tenantId: NEIGHBOUR, settings: structuredClone(shopSettings) });
  state.shipxSenders.push({ tenantId: TENANT, stored: structuredClone(current) }, { tenantId: NEIGHBOUR, stored: { ...current, city: 'Krakow' } });
  state.courses.push({
    id: 'course-intro', tenantId: TENANT, name: 'Intro course', description: '', imageUrl: null, moduleOrder: [], publiclyVisible: false,
    archivedAt: null, legacyId: null, createdAt: NOW,
  });
  const store = createChangeProposalStoreFake(keys);
  const transaction = createChangeProposalTransactionFake(state, store, refusingSecrets);
  const accounts = [{ userId: OWNER, email: 'owner@example.test', ownerOf: [TENANT] }];
  let sequence = 0;
  const deps = {
    changeProposalTransaction: transaction,
    changeProposals: store.repository,
    changeProposalGroups: store.groups,
    changeProposalEvents: store.events,
    shopManagementKeys: { listByTenant: async (tenantId: string) => keys.filter((key) => key.tenantId === tenantId) },
    ...createUnreadNotificationsFake(accounts),
    ...changeProposalOwnerViewFakes(state, accounts),
    ...noProposedFiles(),
    storage: refusingStorage,
    quarantinedImages: createQuarantinedImagesFake(state, store).repository,
    secretResolver: refusingSecrets,
    contentHash: fakeContentHash,
    logger: { error: vi.fn<(message: string) => void>() },
    ids: { nextId: () => `generated-${String(++sequence)}` },
    clock: { nowIso: () => NOW },
  };
  const senderOf = (tenantId = TENANT): unknown => state.shipxSenders.find((entry) => entry.tenantId === tenantId)?.stored ?? null;
  const setStored = (stored: unknown, tenantId = TENANT) => {
    state.shipxSenders = [...state.shipxSenders.filter((entry) => entry.tenantId !== tenantId), { tenantId, stored }];
  };
  const propose = (sender: unknown, ctx = keyCtx()) => submitChangeProposal(ctx, { operation: 'shipx.set-sender', input: { sender } }, deps);
  const group = async (ctx = keyCtx()) => unwrap(await createChangeProposalGroup(ctx, { title: 'Shipping setup' }, deps)).id;
  const join = (groupId: string, operation: 'shipx.set-sender' | 'settings.update' | 'product.update' | 'course.create' | 'course.update', input: unknown, ctx = keyCtx(MIXED_SCOPES)) =>
    submitGroupedChangeProposal(ctx, { groupId, operation, input }, deps);
  const items = (groupId: string): ChangeProposal[] => store.proposals.filter((proposal) => proposal.groupId === groupId)
    .sort((left, right) => (left.groupPosition ?? 0) - (right.groupPosition ?? 0));
  return { state, store, transaction, deps, senderOf, setStored, propose, group, join, items };
};

const seedPending = (h: ReturnType<typeof harness>, count: number) => {
  for (let index = 0; index < count; index += 1) {
    const createdAt = '2026-02-01T00:00:00.000Z';
    h.store.seed({
      id: `seeded-${String(index)}`, tenantId: TENANT, groupId: null, groupPosition: null, operation: 'product.update',
      input: { id: 'product-mug', title: 'Big mug' }, effect: { title: { before: 'Mug', after: 'Big mug' } }, target: { kind: 'product', id: 'product-mug' },
      status: 'pending', proposedByKeyId: KEY_ID, proposedByKeyName: 'Shipping agent', proposedByIssuerUserId: OWNER, createdAt,
      expiresAt: changeProposalExpiresAt(createdAt), decidedByUserId: null, decidedAt: null, decisionNote: null, appliedResourceId: null,
      failureCode: null, failureMessage: null,
    });
  }
};

describe('the narrow sender read of a propose-mode key', () => {
  const secretRow = (key: TenantSecretKey): TenantSecret => ({
    id: key, tenantId: TENANT, key, ciphertext: 'ciphertext', iv: 'iv', authTag: 'tag', maskedPreview: '1234', updatedAt: NOW,
  });
  const readDeps = (stored: unknown, secrets: readonly TenantSecretKey[], override?: Partial<ShipxConfigSnapshot>) => {
    const shipxSender: ShipxSenderStore = { read: async () => storedShipxSenderOf(stored), save: throwing('save') };
    const shipxConfig = override === undefined
      ? workspaceShipxConfig({ listByTenant: async () => secrets.map(secretRow) }, createShipxSettingsRepositoryFake().repository)
      : {
        readShipx: async (): Promise<ShipxConfigSnapshot> => ({
          source: 'organization',
          organizationStatus: 'active',
          legacyEnvironment: null,
          sender: current,
          lockerSendingMethod: 'parcel_locker',
          courierSendingMethod: 'pop',
          secrets: Object.fromEntries(secrets.map((key) => [key, secretRow(key)])),
          ...override,
        }),
      };
    return { shipxSender, shipxConfig };
  };

  it('answers the sender and a configured flag per connection, never a credential', async () => {
    const view = unwrap(await getShipxSenderSettings(keyCtx(), readDeps(current, ['shipx.production.organizationId', 'shipx.production.token', 'shipx.sandbox.token'])));
    expect(view).toEqual({ sender: current, connections: { sandbox: { configured: false }, production: { configured: true } } });
    expect(JSON.stringify(view)).not.toContain('1234');
  });

  it('answers no sender both when none is stored and when the stored value does not parse strictly', async () => {
    for (const stored of [null, { ...current, extra: 'field' }, { name: 'only a name' }]) {
      expect(unwrap(await getShipxSenderSettings(keyCtx(), readDeps(stored, []))).sender).toBeNull();
    }
  });

  it('answers the organization sender and configured state when shipping_carrier is inherited', async () => {
    const orgSender: ShipxSender = { ...current, name: 'Holding Warehouse', city: 'Gdansk' };
    const view = unwrap(await getShipxSenderSettings(
      keyCtx(),
      readDeps(current, ['shipx.sandbox.organizationId', 'shipx.sandbox.token'], { sender: orgSender }),
    ));
    expect(view).toEqual({ sender: orgSender, connections: { sandbox: { configured: true }, production: { configured: false } } });
    const suspended = unwrap(await getShipxSenderSettings(
      keyCtx(),
      readDeps(current, ['shipx.sandbox.organizationId', 'shipx.sandbox.token'], { organizationStatus: 'suspended', sender: orgSender }),
    ));
    expect(suspended).toEqual({ sender: orgSender, connections: { sandbox: { configured: false }, production: { configured: false } } });
  });

  it.each([
    ['a direct-mode key with the integrations write scope', keyCtx(['shop:integrations:write'], 'direct')],
    ['a propose-mode key with the integrations read scope', keyCtx(['shop:integrations:read'])],
    ['a propose-mode settings key', keyCtx(['shop:settings:read', 'shop:settings:write'])],
  ])('refuses %s', async (_label, ctx) => {
    expect(await getShipxSenderSettings(ctx, readDeps(current, []))).toEqual({
      ok: false, error: { code: 'forbidden', message: 'integration:settings:read is not permitted' },
    });
  });
});

describe('the family check of a sender proposal at both submission paths', () => {
  it.each([
    ['an integrations-only key', SENDER_SCOPES, true],
    ['a key with every proposable family', MIXED_SCOPES, true],
    ['a settings-only key', ['shop:settings:read', 'shop:settings:write'], false],
    ['a catalogue-only key', ['shop:catalog:read', 'shop:catalog:write'], false],
    ['a key with the integrations read scope only', ['shop:integrations:read'], false],
  ] as const)('%s', async (_label, scopes, accepted) => {
    const h = harness([shopKey({ scopes: [...scopes] })]);
    const single = await h.propose(proposed, keyCtx([...scopes]));
    const groupId = await h.group(keyCtx([...scopes]));
    const grouped = await h.join(groupId, 'shipx.set-sender', { sender: proposed }, keyCtx([...scopes]));
    if (accepted) {
      expect(single.ok).toBe(true);
      expect(grouped.ok).toBe(true);
      return;
    }
    for (const result of [single, grouped]) {
      expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      expect(result.ok || result.error.message).toMatch(/^(proposal:submit:integrations|integration:settings:read) is not permitted$/u);
    }
    expect(h.store.proposals).toEqual([]);
    expect(h.transaction.calls).toEqual([]);
  });

  it('refuses a settings proposal from an integrations-only key at both paths', async () => {
    const h = harness([shopKey({ scopes: SENDER_SCOPES })]);
    expect(await submitChangeProposal(keyCtx(), { operation: 'settings.update', input: { name: 'Other' } }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'forbidden', message: 'proposal:submit:settings is not permitted' } });
    const groupId = await h.group();
    expect(await h.join(groupId, 'settings.update', { name: 'Other' }, keyCtx()))
      .toMatchObject({ ok: false, error: { code: 'forbidden', message: 'proposal:submit:settings is not permitted' } });
  });

  it('never joins another key\'s group', async () => {
    const h = harness([shopKey(), shopKey({ id: 'key-other', keyHash: 'hash-other' })]);
    const groupId = await h.group(keyCtx(MIXED_SCOPES, 'propose', 'key-other'));
    expect(await h.join(groupId, 'shipx.set-sender', { sender: proposed })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(h.store.proposals).toEqual([]);
  });

  it('counts a sender proposal against the per-key pending limit at both paths, taking the last slot and refusing the next', async () => {
    const h = harness();
    seedPending(h, CHANGE_PROPOSAL_LIMITS.pendingPerKey - 1);
    expect((await h.propose(proposed)).ok).toBe(true);
    expect(await h.propose({ ...proposed, city: 'Gdansk' })).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalCap: 'key_pending' } } });
    const groupId = await h.group();
    expect(await h.join(groupId, 'shipx.set-sender', { sender: proposed })).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalCap: 'key_pending' } } });
  });
});

describe('the family check with independently attenuated capabilities at both submission paths', () => {
  const full = shopManagementKeyCapabilities({ scopes: MIXED_SCOPES, mode: 'propose' });
  const without = (capability: Capability): Ctx => ({ ...keyCtx(MIXED_SCOPES), capabilities: full.filter((held) => held !== capability) });

  it.each([
    ['shipx.set-sender', 'proposal:submit:integrations'],
    ['shipx.set-sender', 'integration:settings:read'],
    ['product.update', 'proposal:submit:catalog'],
    ['product.update', 'product:read'],
    ['settings.update', 'proposal:submit:settings'],
    ['settings.update', 'tenant:settings:read'],
    ['course.create', 'proposal:submit:courses'],
    ['course.create', 'course:catalog:read'],
    ['course.update', 'proposal:submit:courses'],
    ['course.update', 'course:catalog:read'],
  ] as const)('refuses %s without %s and with the other capability of its family', async (operation, missing) => {
    const input = {
      'shipx.set-sender': { sender: proposed },
      'product.update': { id: 'product-mug', title: 'Shipping mug' },
      'settings.update': { name: 'Other' },
      'course.create': { name: 'Field course' },
      'course.update': { id: 'course-intro', name: 'Field course' },
    }[operation];
    expect(full).toContain(missing);
    const h = harness();
    const ctx = without(missing);
    const single = await submitChangeProposal(ctx, { operation, input }, h.deps);
    const groupId = await h.group(keyCtx(MIXED_SCOPES));
    const grouped = await h.join(groupId, operation, input, ctx);
    for (const result of [single, grouped]) expect(result).toEqual({ ok: false, error: { code: 'forbidden', message: `${missing} is not permitted` } });
    expect(h.store.proposals).toEqual([]);
    expect(h.transaction.calls).toEqual([]);
  });
});

describe('a sender proposal', () => {
  it('leaves the live sender unchanged on submission and stores a per-field effect bound to the stored value', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose({ ...proposed, phone: '+48 600 000 001' }));
    expect(h.senderOf()).toEqual(current);
    expect(h.transaction.calls).toEqual(['dryRun']);
    expect(receipt).toMatchObject({ operation: 'shipx.set-sender', target: { kind: 'settings', id: null }, input: { sender: proposed } });
    expect(JSON.stringify(receipt)).not.toContain('senderDigest');
    const [stored] = h.store.proposals;
    expect(stored?.effect).toMatchObject({
      senderPhone: { before: '600000000', after: '600000001' },
      senderCompany: { before: null, after: 'Acme Press' },
      senderDigest: { before: expect.any(String), after: expect.any(String) },
    });
    expect(Object.keys(stored?.effect ?? {}).sort()).toEqual(['senderCompany', 'senderDigest', 'senderPhone']);
  });

  it('is applied by the owner exactly as stored, through the transaction', async () => {
    const h = harness();
    const id = unwrap(await h.propose(proposed)).id;
    const view = unwrap(await approveChangeProposal(ownerSession, { id }, h.deps));
    expect(view).toMatchObject({ status: 'applied', appliedResourceId: null });
    expect(h.senderOf()).toEqual(proposed);
    expect(h.senderOf(NEIGHBOUR)).toEqual({ ...current, city: 'Krakow' });
  });

  it('ends stale and changes nothing when the stored sender moved after the proposal', async () => {
    const h = harness();
    const id = unwrap(await h.propose(proposed)).id;
    const moved = { ...current, street: 'Owner Street' };
    h.setStored(moved);
    expect(unwrap(await approveChangeProposal(ownerSession, { id }, h.deps)).status).toBe('stale');
    expect(h.senderOf()).toEqual(moved);
  });

  it('ends stale when one unreadable stored value was replaced by another', async () => {
    const h = harness();
    h.setStored({ legacy: 'first' });
    const id = unwrap(await h.propose(proposed)).id;
    h.setStored({ legacy: 'second' });
    expect(unwrap(await approveChangeProposal(ownerSession, { id }, h.deps)).status).toBe('stale');
    expect(h.senderOf()).toEqual({ legacy: 'second' });
  });

  it('replaces an unreadable stored sender and tells the owner so, from the stored proposal', async () => {
    const h = harness();
    h.setStored({ legacy: 'unreadable' });
    const id = unwrap(await h.propose(proposed)).id;
    const view = unwrap(await getChangeProposal(ownerSession, { id }, h.deps));
    const review = shipxSenderReview(view);
    expect(review).toMatchObject({ storedBefore: 'unreadable', storedUnreadable: true, proposed });
    expect(review?.rows.find((row) => row.field === 'name')).toEqual({ field: 'name', before: null, after: 'Acme Studio', change: 'set' });
    expect(unwrap(await approveChangeProposal(ownerSession, { id }, h.deps)).status).toBe('applied');
    expect(h.senderOf()).toEqual(proposed);
  });

  it('refuses a removal of a missing and of an unreadable sender with the same answer', async () => {
    const h = harness();
    h.setStored(null);
    const missing = await h.propose(null);
    h.setStored({ legacy: 'unreadable' });
    const unreadable = await h.propose(null);
    expect(missing).toEqual({ ok: false, error: { code: 'validation', message: SHIPX_SENDER_UNCHANGED_MESSAGE } });
    expect(unreadable).toEqual(missing);
    h.setStored(current);
    expect(await h.propose(current)).toEqual(missing);
    expect(h.store.proposals).toEqual([]);
  });

  it('refuses a proposal of the same eight values as a readable stored sender that differs only in form', async () => {
    const h = harness();
    const withoutCompanyKey = { name: current.name, email: current.email, phone: current.phone, street: current.street, buildingNumber: current.buildingNumber, city: current.city, postCode: current.postCode };
    h.setStored(withoutCompanyKey);
    expect(await h.propose({ ...current, company: null })).toEqual({ ok: false, error: { code: 'validation', message: SHIPX_SENDER_UNCHANGED_MESSAGE } });
    const groupId = await h.group();
    expect(await h.join(groupId, 'shipx.set-sender', { sender: { ...current, company: null } }))
      .toEqual({ ok: false, error: { code: 'validation', message: SHIPX_SENDER_UNCHANGED_MESSAGE } });
    expect(h.store.proposals).toEqual([]);
    expect(h.senderOf()).toEqual(withoutCompanyKey);
  });

  it('removes a readable sender once approved', async () => {
    const h = harness();
    const id = unwrap(await h.propose(null)).id;
    expect(unwrap(await approveChangeProposal(ownerSession, { id }, h.deps)).status).toBe('applied');
    expect(h.senderOf()).toBeNull();
  });

  it('leaves the sender unchanged when rejected or withdrawn', async () => {
    const h = harness();
    const rejected = unwrap(await h.propose(proposed)).id;
    expect(unwrap(await rejectChangeProposal(ownerSession, { id: rejected, note: 'Keep the old address' }, h.deps)).status).toBe('rejected');
    const withdrawn = unwrap(await h.propose({ ...proposed, city: 'Gdansk' })).id;
    expect(unwrap(await withdrawOwnChangeProposal(keyCtx(), { id: withdrawn }, h.deps)).status).toBe('withdrawn');
    expect(h.senderOf()).toEqual(current);
  });

  it('never reaches another workspace', async () => {
    const h = harness();
    const id = unwrap(await h.propose(proposed)).id;
    expect(await approveChangeProposal(neighbourOwner, { id }, h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(h.senderOf(NEIGHBOUR)).toEqual({ ...current, city: 'Krakow' });
    expect(h.senderOf()).toEqual(current);
  });

  it('runs against the sender column alone, never the secret resolver or storage of its scope', async () => {
    const h = harness();
    const prepared = CHANGE_PROPOSAL_OPERATIONS['shipx.set-sender'].prepare({ sender: proposed });
    if (!prepared.ok) throw new Error(prepared.error.message);
    const result = await h.transaction.run(TENANT, async (scope) => {
      const narrow: ChangeProposalTransactionScope = { ...scope, secretResolver: refusingSecrets };
      return prepared.value.run(ownerSession, narrow, { ...h.deps, storage: refusingStorage }, { keyId: KEY_ID, stage: 'approval' });
    });
    expect(result).toEqual(ok(null));
    expect(h.senderOf()).toEqual(proposed);
  });
});

describe('a sender proposal in a group', () => {
  it('applies together with a settings and a catalogue item', async () => {
    const h = harness();
    const groupId = await h.group();
    unwrap(await h.join(groupId, 'settings.update', { name: 'Acme shipping' }));
    unwrap(await h.join(groupId, 'shipx.set-sender', { sender: proposed }));
    unwrap(await h.join(groupId, 'product.update', { id: 'product-mug', title: 'Shipping mug' }));
    expect(h.senderOf()).toEqual(current);
    const approved = unwrap(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: h.items(groupId).map((item) => item.id) }, h.deps));
    expect(approved.items.map((item) => item.status)).toEqual(['applied', 'applied', 'applied']);
    expect(h.senderOf()).toEqual(proposed);
    expect(h.state.settings.find((entry) => entry.tenantId === TENANT)?.settings.name).toBe('Acme shipping');
    expect(h.state.products.find((candidate) => candidate.id === 'product-mug')?.title).toBe('Shipping mug');
  });

  it('applies nothing of the group when the live sender moved meanwhile', async () => {
    const h = harness();
    const groupId = await h.group();
    unwrap(await h.join(groupId, 'settings.update', { name: 'Acme shipping' }));
    unwrap(await h.join(groupId, 'shipx.set-sender', { sender: proposed }));
    unwrap(await h.join(groupId, 'product.update', { id: 'product-mug', title: 'Shipping mug' }));
    const moved = { ...current, city: 'Poznan' };
    h.setStored(moved);
    const approved = unwrap(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: h.items(groupId).map((item) => item.id) }, h.deps));
    expect(approved.items.map((item) => item.status)).toEqual(['stale', 'stale', 'stale']);
    expect(h.senderOf()).toEqual(moved);
    expect(h.state.settings.find((entry) => entry.tenantId === TENANT)?.settings.name).toBe('Acme');
    expect(h.state.products.find((candidate) => candidate.id === 'product-mug')?.title).toBe('Mug');
  });

  it('holds at most one sender item and refuses a second one before any dry run', async () => {
    const h = harness();
    const groupId = await h.group();
    const first = unwrap(await h.join(groupId, 'shipx.set-sender', { sender: proposed })).items[0]?.id;
    const calls = h.transaction.calls.length;
    expect(await h.join(groupId, 'shipx.set-sender', { sender: { ...proposed, city: 'Gdansk' } })).toEqual({
      ok: false,
      error: {
        code: 'conflict',
        message: 'A group holds at most one shipx.set-sender proposal and this group already has one; nothing was stored',
        details: { changeProposalGroupItem: first },
      },
    });
    expect(h.transaction.calls).toHaveLength(calls);
    expect(h.items(groupId)).toHaveLength(1);
  });

  it('ends with the general group-changed conflict, before the insert, when a sender item joins between the read and the dry run', async () => {
    const h = harness();
    const groupId = await h.group();
    const reading = h.deps.changeProposalGroups;
    const findByKey = reading.findByKey.bind(reading);
    const addItem = reading.addItem.bind(reading);
    let raced = false;
    let seenBefore: string[] = [];
    let inserts = 0;
    const deps = {
      ...h.deps,
      changeProposalGroups: {
        ...reading,
        findByKey: async (...args: Parameters<typeof findByKey>) => {
          const seen = await findByKey(...args);
          if (!raced) {
            raced = true;
            seenBefore = seen?.items.map((item) => item.operation) ?? [];
            unwrap(await h.join(groupId, 'shipx.set-sender', { sender: { ...proposed, city: 'Gdansk' } }));
          }
          return seen;
        },
        addItem: async (...args: Parameters<typeof addItem>) => {
          inserts += 1;
          return addItem(...args);
        },
      },
    };
    const dryRunsBefore = h.transaction.calls.filter((call) => call === 'dryRun').length;
    const result = await submitGroupedChangeProposal(keyCtx(), { groupId, operation: 'shipx.set-sender', input: { sender: proposed } }, deps);
    expect(seenBefore).toEqual([]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'conflict', message: 'Another proposal joined this group meanwhile; nothing was stored, submit again' },
    });
    expect(h.transaction.calls.filter((call) => call === 'dryRun').length).toBe(dryRunsBefore + 2);
    expect(inserts).toBe(0);
    expect(h.items(groupId).map((item) => item.input)).toEqual([{ sender: { ...proposed, city: 'Gdansk' } }]);
  });

  it('refuses a second sender item that joined under the group lock between the read and the insert', async () => {
    const h = harness();
    const groupId = await h.group();
    const racing = h.deps.changeProposalGroups;
    const addItem = racing.addItem.bind(racing);
    let raced = false;
    const deps = {
      ...h.deps,
      changeProposalGroups: {
        ...racing,
        addItem: async (...args: Parameters<typeof addItem>) => {
          if (!raced) {
            raced = true;
            unwrap(await h.join(groupId, 'shipx.set-sender', { sender: { ...proposed, city: 'Gdansk' } }));
          }
          return addItem(...args);
        },
      },
    };
    const result = await submitGroupedChangeProposal(keyCtx(), { groupId, operation: 'shipx.set-sender', input: { sender: proposed } }, deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const [stored] = h.items(groupId);
    if (stored === undefined) throw new Error('The racing item was not stored');
    expect(h.items(groupId).map((item) => item.input)).toEqual([{ sender: { ...proposed, city: 'Gdansk' } }]);
    const second = { ...structuredClone(stored), id: 'second-sender', groupPosition: 2 };
    const event = { id: 'event-second', actorUserId: null, apiKeyId: KEY_ID, note: null, at: NOW };
    expect(await racing.addItem(TENANT, second, event, { nowIso: () => NOW })).toEqual({ kind: 'repeated_item', existingId: stored.id });
  });

  it('is rejected with its group and leaves the sender unchanged', async () => {
    const h = harness();
    const groupId = await h.group();
    unwrap(await h.join(groupId, 'shipx.set-sender', { sender: proposed }));
    expect(unwrap(await rejectChangeProposalGroup(ownerSession, { id: groupId }, h.deps)).status).toBe('rejected');
    expect(h.senderOf()).toEqual(current);
  });
});

describe('the sender-only save of a direct-mode key', () => {
  const store = (source: 'workspace' | 'organization' = 'workspace') => {
    const saved: Array<ShipxSender | null> = [];
    const shipxSender: ShipxSenderStore = { read: async () => storedShipxSenderOf(current), save: async (_tenantId, sender) => { saved.push(sender); } };
    const shipxConfig = {
      readShipx: async (): Promise<ShipxConfigSnapshot> => ({
        source,
        organizationStatus: source === 'organization' ? 'active' : null,
        legacyEnvironment: null,
        sender: current,
        lockerSendingMethod: 'parcel_locker',
        courierSendingMethod: 'pop',
        secrets: {},
      }),
    };
    return { shipxSender, shipxConfig, saved };
  };

  it('saves the sender alone under the ShipX configuration grant', async () => {
    const { shipxSender, shipxConfig, saved } = store();
    expect(unwrap(await saveShipxSender(keyCtx(['shop:integrations:write'], 'direct'), { sender: { ...proposed, phone: '+48600000001' } }, { shipxSender, shipxConfig })))
      .toEqual({ sender: proposed });
    expect(saved).toEqual([proposed]);
  });

  it('refuses a direct sender save with config_inherited when shipping_carrier is inherited', async () => {
    const { shipxSender, shipxConfig, saved } = store('organization');
    expect(await saveShipxSender(keyCtx(['shop:integrations:write'], 'direct'), { sender: proposed }, { shipxSender, shipxConfig }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } });
    expect(saved).toEqual([]);
  });

  it('refuses a body carrying credentials and a propose-mode key', async () => {
    const { shipxSender, shipxConfig, saved } = store();
    expect(await saveShipxSender(keyCtx(['shop:integrations:write'], 'direct'), { sender: proposed, production: { token: 'canary' } }, { shipxSender, shipxConfig }))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await saveShipxSender(keyCtx(), { sender: proposed }, { shipxSender, shipxConfig })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(saved).toEqual([]);
  });
});
