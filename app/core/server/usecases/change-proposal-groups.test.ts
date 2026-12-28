import { describe, expect, it, vi } from 'vitest';

import {
  appError,
  buildCouponCreation,
  couponCreateInputSchema,
  CHANGE_PROPOSAL_GROUP_LIMITS,
  CHANGE_PROPOSAL_LIMITS,
  CHANGE_PROPOSAL_LIST_MAX_BYTES,
  changeProposalExpiresAt,
  changeProposalGroupKeyReceiptSchema,
  changeProposalGroupOwnerViewSchema,
  changeProposalReference,
  LESSON_CONTENT_PROPOSAL_LIMITS,
  LESSON_HTML_TEXT_BUDGET,
  ok,
  type AppError,
  type ChangeProposal,
  type ChangeProposalGroupKeyReceipt,
  type ChangeProposalOperation,
  type Identity,
  type Product,
  type ProductDownloadAsset,
  type ProductPrice,
  type Result,
  type ShopManagementKey,
  type ShopManagementScope,
  type TenantSettings,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import { groupLessonHtmlTexts, lessonHtmlText } from '../lesson-html-text.js';
import type { ChangeProposalGroupRepository, ChangeProposalTransaction, StorageProvider } from '../ports.js';
import {
  createChangeProposalStoreFake,
  changeProposalOwnerViewFakes,
  createChangeProposalTransactionFake,
  createQuarantinedImagesFake,
  createUnreadNotificationsFake,
  emptyCatalogState,
  failingSalesLinkSaves,
  fakeContentHash,
  type FakeChangeProposalStore,
  type FakeChangeProposalTransaction,
} from '../testing/change-proposal-fakes.js';
import {
  approveChangeProposalGroup,
  createChangeProposalGroup,
  getChangeProposalGroup,
  getOwnChangeProposalGroup,
  rejectChangeProposalGroup,
  submitGroupedChangeProposal,
  withdrawOwnChangeProposalGroup,
} from './change-proposal-groups.js';
import {
  approveChangeProposal,
  getChangeProposal,
  listChangeProposals,
  rejectChangeProposal,
  submitChangeProposal,
  withdrawOwnChangeProposal,
} from './change-proposals.js';
import { shopManagementKeyCapabilities } from './shop-machine-auth.js';

const TENANT = 'tenant-acme';
const NEIGHBOUR = 'tenant-studio';
const OWNER = 'user-owner';
const ISSUER = 'user-issuer';
const NOW = '2026-03-01T10:00:00.000Z';
const KEY_ID = 'key-propose';
const OTHER_KEY_ID = 'key-other';
const NEIGHBOUR_KEY_ID = 'key-neighbour';
const SCOPES: ShopManagementScope[] = ['shop:catalog:read', 'shop:catalog:write', 'shop:settings:read', 'shop:settings:write'];

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  ...overrides,
});

const ownerSession: Ctx = { identity: identity() };
const neighbourOwner: Ctx = { identity: identity({ tenantId: NEIGHBOUR, tenantSlug: 'studio', userId: 'user-neighbour' }) };

const keyCtx = (apiKeyId = KEY_ID, tenantId = TENANT, mode: ShopManagementKey['mode'] = 'propose'): Ctx => ({
  identity: identity({ userId: ISSUER, email: 'issuer@example.test', tenantId }),
  capabilities: shopManagementKeyCapabilities({ scopes: SCOPES, mode }),
  machineActor: { kind: 'shop_management_key', apiKeyId, mode },
});

const shopKey = (overrides: Partial<ShopManagementKey> = {}): ShopManagementKey => ({
  id: KEY_ID, tenantId: TENANT, name: 'Catalogue agent', keyHash: 'hash', scopes: SCOPES, mode: 'propose',
  issuedByUserId: ISSUER, createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-06-20T00:00:00.000Z', revokedAt: null,
  ...overrides,
});

const product = (overrides: Partial<Product> = {}): Product => ({
  id: 'product-mug', tenantId: TENANT, type: 'physical', slug: 'mug', title: 'Mug', description: '', coverUrl: null,
  priceCents: 0, currency: 'EUR', published: false, visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup',
  accessItems: [], legacyId: null, createdAt: '2026-01-01T00:00:00.000Z', vatRate: null, vatExemptionBasis: null,
  ...overrides,
});

const price = (overrides: Partial<ProductPrice> = {}): ProductPrice => ({
  id: 'price-mug', tenantId: TENANT, productId: 'product-mug', kind: 'one_time', interval: null, amountCents: 1500,
  currency: 'EUR', active: true, createdAt: '2026-01-01T00:00:00.000Z', ...overrides,
});

const downloadAsset: ProductDownloadAsset = {
  id: 'asset-1', tenantId: TENANT, lineageId: 'lineage-1', versionNumber: 1, versionNote: null, supersededAt: null,
  replacesAssetId: null, productId: 'product-draft', fileName: 'guide.pdf', contentType: 'application/pdf', sizeBytes: 10,
  storageKey: 'downloads/guide.pdf', status: 'ready', createdAt: '2026-01-01T00:00:00.000Z',
};

const shopSettings: TenantSettings = {
  name: 'Acme', socialLinks: [], signInNotice: { enabled: false, text: '' }, billingPortalUrl: null, bunnyStreamLibraryId: null,
  bunnyStreamCdnHostname: null, logoUrl: null, logoDarkUrl: null, accentColor: null, accentLight: null, faviconUrl: null,
  ogTitle: null, ogDescription: null, ogImageUrl: null, supportEmail: null, supportUrl: null, termsUrl: null,
  privacyUrl: null, defaultHomeSpaceId: null,
  invoiceVatMode: 'rate', invoiceVatRatePercent: 23, shippingRates: [],
};

const storageSecrets = {
  resolve: async () => ok(JSON.stringify({ provider: 'aws_s3', endpoint: 'https://storage.example.test', bucket: 'downloads', region: 'auto', accessKeyId: 'a', secretAccessKey: 's' })),
};

const recordingStorage = (deletes: string[]): StorageProvider => {
  const refuse = () => { throw new Error('Only object deletes are expected'); };
  return {
    objectUrl: (_configuration, key) => new URL(`https://storage.example.test/${key}`),
    delete: async (input) => {
      deletes.push(input.url);
      return ok({ deleted: true });
    },
    list: refuse, getObject: refuse, putObject: refuse, probe: refuse, copyObject: refuse, digestObject: refuse, probeCors: refuse, presignPut: refuse,
    presignGet: refuse, head: refuse, healthcheck: refuse, test: refuse,
  };
};

const unwrap = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
};

const harness = (keys: ShopManagementKey[] = [
  shopKey(),
  shopKey({ id: OTHER_KEY_ID, name: 'Second agent', keyHash: 'hash-other' }),
  shopKey({ id: NEIGHBOUR_KEY_ID, tenantId: NEIGHBOUR, keyHash: 'hash-neighbour' }),
]) => {
  const state = emptyCatalogState();
  state.products.push(
    product(),
    product({ id: 'product-draft', slug: 'draft', title: 'Draft guide', type: 'digital_download' }),
    product({ id: 'product-live', slug: 'live', title: 'Live mug', published: true }),
    product({ id: 'product-neighbour', tenantId: NEIGHBOUR, slug: 'neighbour', title: 'Neighbour mug' }),
  );
  state.everPublished.push('product-live');
  state.prices.push(price(), price({ id: 'price-live', productId: 'product-live' }));
  state.stock.push({ tenantId: TENANT, productId: 'product-live', onHand: 12, reserved: 0, lowStockThreshold: 2, lowStockNotifiedAt: null, updatedAt: NOW });
  state.downloadAssets.push(downloadAsset);
  state.settings.push({ tenantId: TENANT, settings: structuredClone(shopSettings) }, { tenantId: NEIGHBOUR, settings: structuredClone(shopSettings) });
  const store: FakeChangeProposalStore = createChangeProposalStoreFake(keys);
  const transaction: FakeChangeProposalTransaction = createChangeProposalTransactionFake(state, store, storageSecrets);
  const deletes: string[] = [];
  const accounts = [
    { userId: ISSUER, email: 'issuer@example.test', ownerOf: [TENANT] },
    { userId: OWNER, email: 'owner@example.test', ownerOf: [TENANT] },
  ];
  const notificationFakes = createUnreadNotificationsFake(accounts);
  let sequence = 0;
  const clock = { now: NOW };
  const deps = {
    changeProposalTransaction: transaction,
    changeProposals: store.repository,
    changeProposalGroups: store.groups,
    changeProposalEvents: store.events,
    shopManagementKeys: { listByTenant: async (tenantId: string) => keys.filter((key) => key.tenantId === tenantId) },
    ...notificationFakes,
    ...changeProposalOwnerViewFakes(state, accounts),
    storage: recordingStorage(deletes),
    quarantinedImages: createQuarantinedImagesFake(state, store).repository,
    secretResolver: storageSecrets,
    contentHash: fakeContentHash,
    logger: { error: vi.fn<(message: string) => void>() },
    ids: { nextId: () => `generated-${String(++sequence)}` },
    clock: { nowIso: () => clock.now },
  };
  const group = async (title = 'Spring launch', ctx = keyCtx()): Promise<string> => unwrap(await createChangeProposalGroup(ctx, { title }, deps)).id;
  const join = (groupId: string, operation: ChangeProposalOperation, input: unknown, ctx = keyCtx()) =>
    submitGroupedChangeProposal(ctx, { groupId, operation, input }, deps);
  const add = async (groupId: string, operation: ChangeProposalOperation, input: unknown): Promise<ChangeProposalGroupKeyReceipt> =>
    unwrap(await join(groupId, operation, input));
  const lastItemId = (receipt: ChangeProposalGroupKeyReceipt): string => {
    const last = receipt.items.at(-1);
    if (last === undefined) throw new Error('The group has no items');
    return last.id;
  };
  const items = (groupId: string): ChangeProposal[] =>
    store.proposals.filter((proposal) => proposal.groupId === groupId).sort((left, right) => (left.groupPosition ?? 0) - (right.groupPosition ?? 0));
  const approve = (groupId: string, itemIds = items(groupId).map((item) => item.id), ctx = ownerSession) =>
    approveChangeProposalGroup(ctx, { id: groupId, itemIds }, deps);
  const events = (id: string): string[] => store.eventRows.filter((event) => event.proposalId === id)
    .map(({ sequence: position, kind }) => `${String(position)}:${kind}`);
  return { state, store, transaction, deps, deletes, clock, group, join, add, lastItemId, items, approve, events, notifications: notificationFakes };
};

type Harness = ReturnType<typeof harness>;

const liveProduct = (h: Harness, id: string) => h.state.products.find((candidate) => candidate.id === id);

const launchChain = async (h: Harness) => {
  const groupId = await h.group();
  const created = h.lastItemId(await h.add(groupId, 'product.create', { title: 'Teapot', slug: 'teapot', type: 'physical', priceCents: 0, currency: 'EUR' }));
  const teapot = changeProposalReference(created);
  const priced = h.lastItemId(await h.add(groupId, 'price.create', { productId: teapot, kind: 'one_time', amountCents: 2500, currency: 'EUR' }));
  const stocked = h.lastItemId(await h.add(groupId, 'stock.enable', { productId: teapot, onHand: 4, lowStockThreshold: 1 }));
  const published = h.lastItemId(await h.add(groupId, 'product.publish', { id: teapot }));
  const linked = h.lastItemId(await h.add(groupId, 'sales-link.create', { slug: 'teapot-offer', title: 'Teapot', heading: 'Teapot offer', productIds: [teapot, 'product-live'] }));
  return { groupId, created, priced, stocked, published, linked, teapot };
};

describe('grouped settings proposals', () => {
  it.each(['delivery-a', 'delivery-b', 'delivery-c'])('refuses newly associated delivery coupons before the proposal dry run lookup on %s', async (rateId) => {
    const h = harness();
    const coupon = buildCouponCreation(TENANT, couponCreateInputSchema.parse({ code: 'EXAMPLE', kind: 'percent', value: 5, scope: { kind: 'all' }, appliesTo: 'one_time' }), { couponId: 'coupon-live', eventId: 'coupon-event' }, NOW).coupon;
    h.state.coupons.push(coupon, { ...coupon, id: 'coupon-owned', code: 'OWNED' }, { ...coupon, id: 'coupon-foreign', code: 'FOREIGN', tenantId: NEIGHBOUR });
    const groupId = await h.group();
    const lookups: string[] = [];
    const dryRun = h.transaction.dryRun;
    h.transaction.dryRun = (tenantId, operation, options) => dryRun(tenantId, (scope) => {
      const findById = scope.repositories.coupons.findById;
      scope.repositories.coupons.findById = (workspaceId, couponId) => {
        lookups.push(couponId);
        return findById(workspaceId, couponId);
      };
      return operation(scope);
    }, options);
    const [stored] = h.state.settings;
    if (stored === undefined) throw new Error('Expected settings');
    stored.settings = {
      ...shopSettings,
      shippingRates: [
        { id: 'delivery-a', label: 'A', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: ['coupon-live'] },
        { id: 'delivery-b', label: 'B', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true },
      ],
    };
    const answers = [];
    for (const id of ['coupon-live', 'coupon-owned', 'coupon-missing', 'coupon-foreign']) {
      if (rateId === 'delivery-a' && id === 'coupon-live') continue;
      answers.push(await h.join(groupId, 'settings.update', {
        shippingRates: [{ id: rateId, label: 'B', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: [id] }],
      }, keyCtx()));
      expect(h.items(groupId)).toEqual([]);
    }
    expect(answers[0]).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(answers).toHaveLength(rateId === 'delivery-a' ? 3 : 4);
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(lookups).toEqual([]);

    const retainedHarness = harness();
    retainedHarness.state.coupons.push(coupon);
    const retainedGroup = await retainedHarness.group();
    const [retainedStored] = retainedHarness.state.settings;
    if (retainedStored === undefined) throw new Error('Expected settings');
    retainedStored.settings = {
      ...shopSettings,
      shippingRates: [{ id: 'delivery-a', label: 'A', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: ['coupon-live'] }],
    };
    const retained = await retainedHarness.join(retainedGroup, 'settings.update', {
      shippingRates: [{ id: 'delivery-a', label: 'A', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: ['coupon-live'] }],
    }, keyCtx());
    expect(retained).toMatchObject({ ok: true, value: { status: 'open', items: [{ status: 'pending' }] } });
    expect(retainedHarness.items(retainedGroup)).toHaveLength(1);

    const allowed = await retainedHarness.join(retainedGroup, 'settings.update', {
      shippingRates: [{ id: 'delivery-b', label: 'B', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: ['coupon-live'] }],
    }, { ...keyCtx(), capabilities: shopManagementKeyCapabilities({ scopes: [...SCOPES, 'shop:coupons:read'], mode: 'propose' }) });
    expect(allowed).toMatchObject({ ok: true, value: { status: 'open' } });
    expect(retainedHarness.items(retainedGroup)).toHaveLength(2);
  });

  it('checks a delivery coupon against the settings left by the earlier proposals of the group', async () => {
    const h = harness();
    const coupon = buildCouponCreation(TENANT, couponCreateInputSchema.parse({ code: 'EXAMPLE', kind: 'percent', value: 5, scope: { kind: 'all' }, appliesTo: 'one_time' }), { couponId: 'coupon-live', eventId: 'coupon-event' }, NOW).coupon;
    h.state.coupons.push(coupon);
    const groupId = await h.group();
    const [stored] = h.state.settings;
    if (stored === undefined) throw new Error('Expected settings');
    const gated = { id: 'delivery-a', label: 'A', amountCents: 0, vatRatePercent: 23 as const, carrier: 'other' as const, pickupPoint: 'none' as const, active: true, unlockedByCouponIds: ['coupon-live'] };
    const ungated = { id: 'delivery-a', label: 'A', amountCents: 0, vatRatePercent: 23 as const, carrier: 'other' as const, pickupPoint: 'none' as const, active: true };
    stored.settings = { ...shopSettings, shippingRates: [gated] };

    const removed = await h.join(groupId, 'settings.update', { shippingRates: [ungated] }, keyCtx());
    expect(removed).toMatchObject({ ok: true, value: { status: 'open', items: [{ status: 'pending' }] } });
    expect(h.items(groupId)).toHaveLength(1);

    const restored = await h.join(groupId, 'settings.update', { shippingRates: [gated] }, keyCtx());
    expect(restored).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.items(groupId)).toHaveLength(1);

    const allowed = await h.join(groupId, 'settings.update', { shippingRates: [gated] }, { ...keyCtx(), capabilities: shopManagementKeyCapabilities({ scopes: [...SCOPES, 'shop:coupons:read'], mode: 'propose' }) });
    expect(allowed).toMatchObject({ ok: true, value: { status: 'open' } });
    expect(h.items(groupId)).toHaveLength(2);
  });
});

describe('creating a change proposal group', () => {
  it('opens an empty group for a propose-mode key and answers its key receipt', async () => {
    const h = harness();
    const receipt = unwrap(await createChangeProposalGroup(keyCtx(), { title: '  Spring launch  ' }, h.deps));

    expect(changeProposalGroupKeyReceiptSchema.parse(receipt)).toEqual(receipt);
    expect(receipt).toEqual({ id: 'generated-1', title: 'Spring launch', status: 'open', createdAt: NOW, expiresAt: changeProposalExpiresAt(NOW), items: [] });
    expect(h.store.groupRows).toEqual([{ id: 'generated-1', tenantId: TENANT, title: 'Spring launch', proposedByKeyId: KEY_ID, createdAt: NOW }]);
  });

  it.each<[string, Ctx]>([
    ['an owner session', ownerSession],
    ['a direct-mode key', keyCtx(KEY_ID, TENANT, 'direct')],
  ])('refuses %s', async (_label, ctx) => {
    const h = harness();
    expect(await createChangeProposalGroup(ctx, { title: 'Launch' }, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.store.groupRows).toEqual([]);
  });

  it('caps the open groups of one key and stops counting a group once it expired or settled', async () => {
    const h = harness();
    for (let index = 0; index < CHANGE_PROPOSAL_GROUP_LIMITS.openGroupsPerKey; index += 1) await h.group(`Group ${String(index)}`);

    expect(await createChangeProposalGroup(keyCtx(), { title: 'One too many' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalCap: 'key_open_groups' } } });
    expect(await createChangeProposalGroup(keyCtx(OTHER_KEY_ID), { title: 'Another key' }, h.deps)).toMatchObject({ ok: true });

    h.clock.now = '2026-04-01T10:00:00.000Z';
    expect(await createChangeProposalGroup(keyCtx(), { title: 'After expiry' }, h.deps)).toMatchObject({ ok: true });
  });

  it('frees the slot of an empty group its key withdraws', async () => {
    const h = harness();
    const groupId = await h.group();

    expect(await withdrawOwnChangeProposalGroup(keyCtx(), { id: groupId }, h.deps)).toMatchObject({ ok: true, value: { status: 'withdrawn', items: [] } });
    expect(h.store.groupRows).toEqual([]);
    expect(await getOwnChangeProposalGroup(keyCtx(), { id: groupId }, h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});

describe('a group built item by item and applied as one unit', () => {
  it('previews every item against the state the group produces, leaves live state alone, then applies all of it', async () => {
    const h = harness();
    const before = structuredClone(h.state);
    const { groupId, created, priced, stocked, published, linked, teapot } = await launchChain(h);

    expect(h.state).toEqual(before);
    expect(h.transaction.calls).toEqual(['dryRun', 'dryRun', 'dryRun', 'dryRun', 'dryRun']);
    expect(h.deletes).toEqual([]);
    const stored = h.items(groupId);
    expect(stored.map((item) => [item.groupPosition, item.operation, item.target])).toEqual([
      [1, 'product.create', { kind: 'product', id: null }],
      [2, 'price.create', { kind: 'product', id: teapot }],
      [3, 'stock.enable', { kind: 'product', id: teapot }],
      [4, 'product.publish', { kind: 'product', id: teapot }],
      [5, 'sales-link.create', { kind: 'sales-link', id: null }],
    ]);
    expect(new Set(stored.map((item) => item.expiresAt))).toEqual(new Set([changeProposalExpiresAt(NOW)]));
    expect(stored[1]?.effect).toEqual({ activePrices: { before: [], after: [{ kind: 'one_time', interval: null, amountCents: 2500, currency: 'EUR' }] } });
    expect(stored[2]?.effect).toEqual({
      tracked: { before: false, after: true }, onHand: { before: null, after: 4 }, lowStockThreshold: { before: null, after: 1 },
    });
    expect(stored[3]?.effect).toEqual({ published: { before: false, after: true } });
    expect(stored[4]?.input).toMatchObject({ productIds: [teapot, 'product-live'] });
    expect(stored[4]?.effect).toMatchObject({ exists: { before: false, after: true }, productIds: { before: null, after: [teapot, 'product-live'] } });
    expect(JSON.stringify(stored.map((item) => item.effect)).replaceAll(/\$proposal:generated-\d+/gu, '')).not.toMatch(/generated-/u);

    const approved = unwrap(await h.approve(groupId, [created, priced, stocked, published, linked]));

    expect(changeProposalGroupOwnerViewSchema.parse(approved)).toEqual(approved);
    expect(approved.status).toBe('applied');
    expect(approved.items.map((item) => item.status)).toEqual(['applied', 'applied', 'applied', 'applied', 'applied']);
    const teapotRow = h.state.products.find((candidate) => candidate.slug === 'teapot');
    if (teapotRow === undefined) throw new Error('The approved product is missing');
    expect(teapotRow).toMatchObject({ published: true, title: 'Teapot' });
    expect(h.state.prices.filter((candidate) => candidate.productId === teapotRow.id)).toEqual([expect.objectContaining({ amountCents: 2500, active: true })]);
    expect(h.state.stock.find((level) => level.productId === teapotRow.id)).toMatchObject({ onHand: 4, lowStockThreshold: 1 });
    const link = h.state.salesLinks.find((candidate) => candidate.slug === 'teapot-offer');
    expect(link?.productIds).toEqual([teapotRow.id, 'product-live']);
    expect(approved.items.map((item) => item.appliedResourceId)).toEqual([
      teapotRow.id, h.state.prices.find((candidate) => candidate.productId === teapotRow.id)?.id, teapotRow.id, teapotRow.id, link?.id,
    ]);
    for (const item of stored) {
      expect(h.events(item.id)).toEqual(['1:proposed', '2:applied']);
      expect(h.store.proposals.find((candidate) => candidate.id === item.id)).toMatchObject({ status: 'applied', decidedByUserId: OWNER, decidedAt: NOW });
    }
    expect(h.transaction.calls.at(-1)).toBe('run');

    expect(await h.approve(groupId)).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { changeProposalGroupStatus: 'applied', changeProposalStatuses: stored.map((item) => ({ id: item.id, status: 'applied' })) } },
    });
  });

  it('keeps the key receipts free of effects and before values', async () => {
    const h = harness();
    const { groupId } = await launchChain(h);

    const receipt = unwrap(await getOwnChangeProposalGroup(keyCtx(), { id: groupId }, h.deps));

    expect(changeProposalGroupKeyReceiptSchema.parse(receipt)).toEqual(receipt);
    expect(receipt.items).toHaveLength(5);
    expect(JSON.stringify(receipt)).not.toContain('effect');
    expect(JSON.stringify(receipt)).not.toContain('"before"');
  });

  it('refuses a later item whose dry run fails on the state the group produces, and stores nothing', async () => {
    const h = harness();
    const groupId = await h.group();
    const created = h.lastItemId(await h.add(groupId, 'product.create', { title: 'Teapot', slug: 'teapot', type: 'physical', priceCents: 0 }));

    expect(await h.join(groupId, 'product.publish', { id: changeProposalReference(created) }))
      .toMatchObject({ ok: false, error: { code: 'validation', message: 'Physical products require an active one-time price' } });
    expect(h.items(groupId)).toHaveLength(1);
    expect(h.store.eventRows).toHaveLength(1);
  });

  it('answers 409 and stores nothing when an earlier item no longer applies to the live state', async () => {
    const h = harness();
    const groupId = await h.group();
    const renamed = h.lastItemId(await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' }));
    Object.assign(liveProduct(h, 'product-mug') ?? {}, { title: 'Owner title' });

    expect(await h.join(groupId, 'product.publish', { id: 'product-mug' }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupItem: renamed } } });
    expect(h.items(groupId)).toHaveLength(1);
  });

  it('runs earlier draft deletions in the dry run without any storage call', async () => {
    const h = harness();
    const groupId = await h.group();
    await h.add(groupId, 'product.delete-draft', { productId: 'product-draft' });
    await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' });

    expect(h.deletes).toEqual([]);
    expect(h.transaction.deferredDropped).toBe(2);
    expect(liveProduct(h, 'product-draft')).toBeDefined();

    expect(unwrap(await h.approve(groupId)).status).toBe('applied');
    expect(h.deletes).toEqual(['https://storage.example.test/downloads/guide.pdf']);
  });
});

describe('group approval is all or nothing', () => {
  const partiallyStaleGroup = async (h: Harness, third: [ChangeProposalOperation, unknown]) => {
    const groupId = await h.group();
    const created = h.lastItemId(await h.add(groupId, 'product.create', { title: 'Teapot', slug: 'teapot', type: 'physical', priceCents: 0 }));
    await h.add(groupId, 'price.create', { productId: changeProposalReference(created), kind: 'one_time', amountCents: 2500, currency: 'EUR' });
    const offending = h.lastItemId(await h.add(groupId, third[0], third[1]));
    await h.add(groupId, 'product.publish', { id: changeProposalReference(created) });
    return { groupId, offending };
  };

  it('records the moved third item stale, every other item stale with a note naming it, and changes nothing live', async () => {
    const h = harness();
    const { groupId, offending } = await partiallyStaleGroup(h, ['product.update', { id: 'product-mug', title: 'Big mug' }]);
    Object.assign(liveProduct(h, 'product-mug') ?? {}, { title: 'Owner title' });
    const live = structuredClone(h.state);

    const approved = unwrap(await h.approve(groupId));

    expect(h.state).toEqual(live);
    expect(approved.status).toBe('stale');
    expect(approved.items.map((item) => [item.status, item.appliedResourceId])).toEqual([['stale', null], ['stale', null], ['stale', null], ['stale', null]]);
    const note = `Not applied: item 3 (${offending}) of this group could not be applied, so nothing in the group was changed`;
    expect(approved.items.map((item) => item.events.at(-1)?.note)).toEqual([note, note, null, note]);
    for (const item of h.items(groupId)) expect(h.events(item.id)).toEqual(['1:proposed', '2:stale']);
  });

  it('records the failing third item with its failure and changes nothing live', async () => {
    const h = harness();
    const { groupId, offending } = await partiallyStaleGroup(h, ['stock.adjust', { productId: 'product-live', delta: -10, reason: 'Count' }]);
    const level = h.state.stock.find((candidate) => candidate.productId === 'product-live');
    if (level === undefined) throw new Error('stock missing');
    level.onHand = 5;
    const live = structuredClone(h.state);

    const approved = unwrap(await h.approve(groupId));

    expect(h.state).toEqual(live);
    expect(approved.status).toBe('failed');
    expect(approved.items.find((item) => item.id === offending)).toMatchObject({
      status: 'failed', failureCode: 'validation', failureMessage: 'Stock on hand cannot go below zero', appliedResourceId: null,
    });
    expect(approved.items.filter((item) => item.id !== offending).map((item) => item.status)).toEqual(['stale', 'stale', 'stale']);
    expect(h.events(offending)).toEqual(['1:proposed', '2:apply_failed']);
  });

  it('marks the group stale when a stored reference was moved to another item, although the effect names were kept', async () => {
    const h = harness();
    const groupId = await h.group();
    const first = h.lastItemId(await h.add(groupId, 'product.create', { title: 'Teapot', slug: 'teapot', type: 'physical', priceCents: 0 }));
    const second = h.lastItemId(await h.add(groupId, 'product.create', { title: 'Kettle', slug: 'kettle', type: 'physical', priceCents: 0 }));
    const link = h.lastItemId(await h.add(groupId, 'sales-link.create', { slug: 'offer', title: 'Offer', heading: 'Offer', productIds: [changeProposalReference(first)] }));
    const stored = h.store.proposals.find((candidate) => candidate.id === link);
    if (stored === undefined) throw new Error('link item missing');
    stored.input = { ...stored.input, productIds: [changeProposalReference(second)] };

    expect(unwrap(await h.approve(groupId)).items.find((item) => item.id === link)).toMatchObject({ status: 'stale' });
    expect(h.state.products.some((candidate) => candidate.slug === 'teapot' || candidate.slug === 'kettle')).toBe(false);
  });

  it('applies nothing when the items differ from the list the owner was shown', async () => {
    const h = harness();
    const groupId = await h.group();
    const first = h.lastItemId(await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' }));
    const shown = [first];
    const later = h.lastItemId(await h.add(groupId, 'stock.adjust', { productId: 'product-live', delta: 3, reason: 'Delivery' }));

    for (const itemIds of [shown, [later, first], [first, later, first], [first, 'unknown']]) {
      expect(await h.approve(groupId, itemIds)).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupItemIds: [first, later] } } });
    }
    expect(liveProduct(h, 'product-mug')?.title).toBe('Mug');
    expect(h.items(groupId).map((item) => item.status)).toEqual(['pending', 'pending']);
    expect(h.transaction.calls.filter((call) => call === 'run')).toEqual([]);
  });

  it('leaves the group pending and the live state unchanged when recording the outcome fails', async () => {
    const h = harness();
    const { groupId } = await launchChain(h);
    const live = structuredClone(h.state);
    const failing: ChangeProposalTransaction = {
      ...h.transaction,
      run: (tenantId, operation) => h.transaction.run(tenantId, (scope) => operation({
        ...scope,
        repositories: {
          ...scope.repositories,
          changeProposalGroups: { ...scope.repositories.changeProposalGroups, transition: () => Promise.reject(new Error('connection lost')) },
        },
      })),
    };

    await expect(approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: h.items(groupId).map((item) => item.id) }, { ...h.deps, changeProposalTransaction: failing }))
      .rejects.toThrow('connection lost');

    expect(h.state).toEqual(live);
    expect(h.items(groupId).map((item) => item.status)).toEqual(['pending', 'pending', 'pending', 'pending', 'pending']);
  });

  it.each([
    appError('unavailable', 'The database is busy'),
    appError('internal', 'Lost the connection'),
    appError('forbidden', 'Not allowed for this session'),
  ])('rolls the whole group back and keeps every item pending when its sales link item returns $code', async (error) => {
    const h = harness();
    const { groupId, linked } = await launchChain(h);
    const live = structuredClone(h.state);
    const eventsBefore = h.store.eventRows.length;

    const approved = await approveChangeProposalGroup(
      ownerSession,
      { id: groupId, itemIds: h.items(groupId).map((item) => item.id) },
      { ...h.deps, changeProposalTransaction: failingSalesLinkSaves(h.transaction, error) },
    );

    expect(approved).toEqual({ ok: false, error });
    expect(h.state).toEqual(live);
    expect(h.items(groupId).map((item) => [item.status, item.failureCode])).toEqual(Array.from({ length: 5 }, () => ['pending', null]));
    expect(h.store.eventRows).toHaveLength(eventsBefore);
    expect(h.events(linked)).toEqual(['1:proposed']);
    expect(unwrap(await h.approve(groupId)).status).toBe('applied');
  });

  it('records a refusal of the sales link item as the group failure', async () => {
    const h = harness();
    const { groupId, linked } = await launchChain(h);

    const approved = unwrap(await approveChangeProposalGroup(
      ownerSession,
      { id: groupId, itemIds: h.items(groupId).map((item) => item.id) },
      { ...h.deps, changeProposalTransaction: failingSalesLinkSaves(h.transaction, appError('conflict', 'The slug is taken')) },
    ));

    expect(approved.status).toBe('failed');
    expect(approved.items.find((item) => item.id === linked)).toMatchObject({ status: 'failed', failureCode: 'conflict', failureMessage: 'The slug is taken' });
  });

  it('answers the transient error of an earlier item at submit instead of the earlier-item conflict', async () => {
    const h = harness();
    const { groupId } = await launchChain(h);
    const proposalsBefore = h.store.proposals.length;
    const failingDeps = { ...h.deps, changeProposalTransaction: failingSalesLinkSaves(h.transaction, appError('unavailable', 'The database is busy')) };

    expect(await submitGroupedChangeProposal(keyCtx(), { groupId, operation: 'stock.adjust', input: { productId: 'product-live', delta: 1, reason: 'Count' } }, failingDeps))
      .toEqual({ ok: false, error: appError('unavailable', 'The database is busy') });
    expect(h.store.proposals).toHaveLength(proposalsBefore);
  });

  it('answers busy and keeps the group pending when the transaction is busy', async () => {
    const h = harness();
    const { groupId } = await launchChain(h);
    const busy: ChangeProposalTransaction = {
      ...h.transaction,
      run: async () => ({ ok: false, error: { code: 'unavailable', message: 'busy', details: { retryAfterSeconds: 5 } } }),
    };

    expect(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: h.items(groupId).map((item) => item.id) }, { ...h.deps, changeProposalTransaction: busy }))
      .toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(h.items(groupId).every((item) => item.status === 'pending')).toBe(true);
  });
});

describe('proposal references inside a group', () => {
  it.each<[string, (h: Harness, groupId: string, earlier: { product: string; price: string; otherGroupItem: string }) => [ChangeProposalOperation, unknown], RegExp]>([
    ['a forward reference', () => ['price.create', { productId: changeProposalReference('generated-999'), kind: 'one_time', amountCents: 1, currency: 'EUR' }], /names no earlier proposal/u],
    ['a wrong-kind reference', (_h, _groupId, earlier) => ['price.create', { productId: changeProposalReference(earlier.price), kind: 'one_time', amountCents: 1, currency: 'EUR' }], /does not create a product/u],
    ['a reference to another group\'s item', (_h, _groupId, earlier) => ['product.publish', { id: changeProposalReference(earlier.otherGroupItem) }], /names no earlier proposal/u],
    ['a reference outside an id position', (_h, _groupId, earlier) => ['product.update', { id: 'product-mug', title: changeProposalReference(earlier.product) }], /cannot hold a proposal reference/u],
    ['a reference nested outside an id position', (_h, _groupId, earlier) => ['sales-link.create', { slug: 'x', title: 'X', heading: 'X', productIds: ['product-live'], description: changeProposalReference(earlier.product) }], /cannot hold a proposal reference/u],
    ['a malformed reference', () => ['product.publish', { id: '$proposal:' }], /not a valid proposal reference/u],
    ['a reference-like string', () => ['product.update', { id: 'product-mug', title: '$proposals are fun' }], /cannot hold a proposal reference/u],
  ])('refuses %s with 400 and stores nothing', async (_label, build, message) => {
    const h = harness();
    const groupId = await h.group();
    const otherGroup = await h.group('Other');
    const otherGroupItem = h.lastItemId(await h.add(otherGroup, 'product.create', { title: 'Kettle', slug: 'kettle', type: 'physical', priceCents: 0 }));
    const productItem = h.lastItemId(await h.add(groupId, 'product.create', { title: 'Teapot', slug: 'teapot', type: 'physical', priceCents: 0 }));
    const priceItem = h.lastItemId(await h.add(groupId, 'price.create', { productId: changeProposalReference(productItem), kind: 'one_time', amountCents: 2500, currency: 'EUR' }));
    const stored = h.store.proposals.length;
    const [operation, input] = build(h, groupId, { product: productItem, price: priceItem, otherGroupItem });

    const result = await h.join(groupId, operation, input);

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    if (result.ok) throw new Error('expected a refusal');
    expect(result.error.message).toMatch(message);
    expect(h.store.proposals).toHaveLength(stored);
  });

  it('never resolves a reference against a live id', async () => {
    const h = harness();
    const groupId = await h.group();

    expect(await h.join(groupId, 'product.publish', { id: changeProposalReference('product-mug') }))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('refuses a value in the reference namespace in a single proposal before any dry run, and leaves other single proposals as they were', async () => {
    const h = harness();

    for (const [operation, input] of [
      ['product.publish', { id: changeProposalReference('generated-1') }],
      ['product.update', { id: 'product-mug', title: '$proposal:' }],
    ] as const) {
      expect(await submitChangeProposal(keyCtx(), { operation, input }, h.deps), operation).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(h.transaction.calls).toEqual([]);
    expect(unwrap(await submitChangeProposal(keyCtx(), { operation: 'product.update', input: { id: 'product-mug', title: '$proposal' } }, h.deps)).groupId).toBeNull();
    const single = unwrap(await submitChangeProposal(keyCtx(), { operation: 'product.update', input: { id: 'product-mug', title: 'Big mug' } }, h.deps));
    expect(single.groupId).toBeNull();
    expect(await approveChangeProposal(ownerSession, { id: single.id }, h.deps)).toMatchObject({ ok: true, value: { status: 'applied', groupId: null, groupTitle: null } });
  });
});

describe('who reaches a group', () => {
  it.each<[string, Ctx]>([
    ['another key of the workspace', keyCtx(OTHER_KEY_ID)],
    ['a key of another workspace', keyCtx(NEIGHBOUR_KEY_ID, NEIGHBOUR)],
  ])('answers %s 404 on join, show and withdraw, as for an unknown id', async (_label, ctx) => {
    const h = harness();
    const groupId = await h.group();
    await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' });

    const unknown = await h.join('group-unknown', 'product.update', { id: 'product-mug', title: 'Other' }, ctx);
    const joined = await h.join(groupId, 'product.update', { id: 'product-mug', title: 'Other' }, ctx);
    expect(joined).toMatchObject({ ok: false, error: { code: 'not_found' } });
    if (joined.ok || unknown.ok) throw new Error('expected refusals');
    expect(joined.error.message).toBe(unknown.error.message.replace('group-unknown', groupId));
    expect(await getOwnChangeProposalGroup(ctx, { id: groupId }, h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await withdrawOwnChangeProposalGroup(ctx, { id: groupId }, h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(h.items(groupId).map((item) => item.status)).toEqual(['pending']);
  });

  it('answers the owner of another workspace 404 on show, approve and reject', async () => {
    const h = harness();
    const groupId = await h.group();
    const item = h.lastItemId(await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' }));

    expect(await getChangeProposalGroup(neighbourOwner, { id: groupId }, h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await approveChangeProposalGroup(neighbourOwner, { id: groupId, itemIds: [item] }, h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await rejectChangeProposalGroup(neighbourOwner, { id: groupId }, h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it.each<[string, Ctx]>([
    ['a propose-mode key', keyCtx()],
    ['an admin session', { identity: identity({ staffRole: 'admin', userId: 'user-admin' }) }],
    ['an owner with an unverified e-mail', { identity: identity({ emailVerified: false }) }],
  ])('refuses %s every owner decision', async (_label, ctx) => {
    const h = harness();
    const groupId = await h.group();
    const item = h.lastItemId(await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' }));

    expect(await approveChangeProposalGroup(ctx, { id: groupId, itemIds: [item] }, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await rejectChangeProposalGroup(ctx, { id: groupId }, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await getChangeProposalGroup(ctx, { id: groupId }, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.items(groupId).map((candidate) => candidate.status)).toEqual(['pending']);
  });
});

describe('other decisions on a group', () => {
  it('refuses to decide a grouped item on its own', async () => {
    const h = harness();
    const groupId = await h.group();
    const item = h.lastItemId(await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' }));
    const refused = { ok: false, error: { code: 'conflict', details: { changeProposalGroupId: groupId } } };

    expect(await approveChangeProposal(ownerSession, { id: item }, h.deps)).toMatchObject(refused);
    expect(await rejectChangeProposal(ownerSession, { id: item }, h.deps)).toMatchObject(refused);
    expect(await withdrawOwnChangeProposal(keyCtx(), { id: item }, h.deps)).toMatchObject(refused);
    expect(h.events(item)).toEqual(['1:proposed']);
    expect(liveProduct(h, 'product-mug')?.title).toBe('Mug');
  });

  it('rejects every item of the group with the owner note, once', async () => {
    const h = harness();
    const { groupId } = await launchChain(h);

    const rejected = unwrap(await rejectChangeProposalGroup(ownerSession, { id: groupId, note: 'Not this season' }, h.deps));

    expect(rejected.status).toBe('rejected');
    expect(rejected.items.every((item) => item.status === 'rejected' && item.decisionNote === 'Not this season' && item.decidedByUserId === OWNER)).toBe(true);
    expect(rejected.items.map((item) => item.events.map((event) => event.kind))).toEqual(Array.from({ length: 5 }, () => ['proposed', 'rejected']));
    expect(await rejectChangeProposalGroup(ownerSession, { id: groupId }, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'rejected' } } });
    expect(await h.approve(groupId)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('lets its key withdraw the whole group, after which nothing can join or be approved', async () => {
    const h = harness();
    const { groupId } = await launchChain(h);

    const withdrawn = unwrap(await withdrawOwnChangeProposalGroup(keyCtx(), { id: groupId }, h.deps));

    expect(withdrawn.status).toBe('withdrawn');
    expect(withdrawn.items.every((item) => item.status === 'withdrawn')).toBe(true);
    expect(await h.join(groupId, 'product.update', { id: 'product-mug', title: 'Late' })).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'withdrawn' } } });
    expect(await h.approve(groupId)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await withdrawOwnChangeProposalGroup(keyCtx(), { id: groupId }, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('expires the whole group with its first item, records the expiry on every item and keeps later items on that expiry', async () => {
    const h = harness();
    const groupId = await h.group();
    const first = h.lastItemId(await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' }));
    h.clock.now = '2026-03-20T10:00:00.000Z';
    const second = h.lastItemId(await h.add(groupId, 'stock.adjust', { productId: 'product-live', delta: 1, reason: 'Count' }));
    expect(h.items(groupId).map((item) => item.expiresAt)).toEqual([changeProposalExpiresAt(NOW), changeProposalExpiresAt(NOW)]);

    h.clock.now = changeProposalExpiresAt(NOW);
    expect(await h.join(groupId, 'product.update', { id: 'product-live', title: 'Late' })).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'expired' } } });
    expect(await h.approve(groupId, [first, second])).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'expired' } } });
    expect(h.events(first)).toEqual(['1:proposed', '2:expired']);
    expect(h.events(second)).toEqual(['1:proposed', '2:expired']);
    expect(liveProduct(h, 'product-mug')?.title).toBe('Mug');
    expect(unwrap(await getOwnChangeProposalGroup(keyCtx(), { id: groupId }, h.deps)).status).toBe('expired');
  });

  it('expires a group whose expiry passes while the approval waits for its locks', async () => {
    const h = harness();
    const groupId = await h.group();
    const item = h.lastItemId(await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' }));
    const late: ChangeProposalTransaction = {
      ...h.transaction,
      run: (tenantId, operation) => h.transaction.run(tenantId, (scope) => operation({
        ...scope,
        repositories: {
          ...scope.repositories,
          changeProposalGroups: {
            ...scope.repositories.changeProposalGroups,
            lock: async (lockTenantId, id) => {
              const locked = await scope.repositories.changeProposalGroups.lock(lockTenantId, id);
              h.clock.now = changeProposalExpiresAt(NOW);
              return locked;
            },
          },
        },
      })),
    };

    expect(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: [item] }, { ...h.deps, changeProposalTransaction: late }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'expired' } } });
    expect(h.events(item)).toEqual(['1:proposed', '2:expired']);
    expect(liveProduct(h, 'product-mug')?.title).toBe('Mug');
  });

  it('caps the items of one group', async () => {
    const h = harness();
    const groupId = await h.group();
    for (let position = 1; position <= CHANGE_PROPOSAL_GROUP_LIMITS.itemsPerGroup; position += 1) {
      h.store.seed({
        id: `seeded-${String(position)}`, tenantId: TENANT, groupId, groupPosition: position, operation: 'stock.adjust',
        input: { productId: 'product-live', delta: 1, reason: 'Count' }, effect: { onHand: { delta: 1 } }, target: { kind: 'product', id: 'product-live' },
        status: 'pending', proposedByKeyId: KEY_ID, proposedByKeyName: 'Catalogue agent', proposedByIssuerUserId: ISSUER, createdAt: NOW,
        expiresAt: changeProposalExpiresAt(NOW), decidedByUserId: null, decidedAt: null, decisionNote: null, appliedResourceId: null,
        failureCode: null, failureMessage: null,
      });
    }

    expect(await h.join(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalCap: 'group_items' } } });
    expect(h.transaction.calls).toEqual([]);
  });
});

describe('a group holding an item this release cannot apply', () => {
  const groupWithItemOf = async (h: Harness, operation: string, target: ChangeProposal['target']) => {
    const groupId = await h.group();
    const known = h.lastItemId(await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' }));
    h.store.seed({
      id: 'item-later', tenantId: TENANT, groupId, groupPosition: 2, operation, input: { id: 'space-1', title: 'Intro' },
      effect: { title: { before: 'Old', after: 'Intro' } }, target, status: 'pending', proposedByKeyId: KEY_ID, proposedByKeyName: 'Catalogue agent',
      proposedByIssuerUserId: ISSUER, createdAt: NOW, expiresAt: changeProposalExpiresAt(NOW), decidedByUserId: null, decidedAt: null,
      decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
    });
    return { groupId, known };
  };

  it.each<[string, string, ChangeProposal['target'], string]>([
    ['an unknown operation on an unknown target kind', 'space.update', { kind: 'space', id: 'space-1' },
      'This release does not know the operation "space.update", so the proposal cannot be applied; nothing was changed'],
    ['a known operation stored with an unknown target kind', 'product.update', { kind: 'space', id: 'space-1' },
      'This release applies the operation "product.update" only to a product target, not to a "space" target, so the proposal cannot be applied; nothing was changed'],
  ])('shows %s, ends its approval stale before any lock and applies no item', async (_label, operation, target, note) => {
    const h = harness();
    const { groupId, known } = await groupWithItemOf(h, operation, target);
    const shown = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps));
    expect(changeProposalGroupOwnerViewSchema.parse(shown).items.map((item) => item.target)).toEqual([{ kind: 'product', id: 'product-mug' }, target]);
    expect(changeProposalGroupKeyReceiptSchema.parse(unwrap(await getOwnChangeProposalGroup(keyCtx(), { id: groupId }, h.deps))).items).toHaveLength(2);
    const live = structuredClone(h.state);
    const runsBefore = h.transaction.calls.length;

    const approved = unwrap(await h.approve(groupId));

    expect(changeProposalGroupOwnerViewSchema.parse(approved).status).toBe('stale');
    expect(h.state).toEqual(live);
    expect(liveProduct(h, 'product-mug')?.title).toBe('Mug');
    expect(h.transaction.calls.slice(runsBefore)).toEqual(['run']);
    expect(approved.items.map((item) => [item.id, item.status, item.events.at(-1)?.note])).toEqual([
      [known, 'stale', 'Not applied: item 2 (item-later) of this group could not be applied, so nothing in the group was changed'],
      ['item-later', 'stale', note],
    ]);
  });

  const seedItem = (h: Harness, groupId: string, groupPosition: number, fields: Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'effect' | 'target'>): void => {
    h.store.seed({
      ...fields, tenantId: TENANT, groupId, groupPosition, status: 'pending', proposedByKeyId: KEY_ID, proposedByKeyName: 'Catalogue agent',
      proposedByIssuerUserId: ISSUER, createdAt: NOW, expiresAt: changeProposalExpiresAt(NOW), decidedByUserId: null, decidedAt: null,
      decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
    });
  };

  const accessItems = [{ level: 'course', courseId: 'course-intro' }];

  const courseAccess = (id: string): Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'effect' | 'target'> => ({
    id, operation: 'product.set-access', input: { id: 'product-draft', accessItems },
    effect: { accessItems: { before: [], after: accessItems } }, target: { kind: 'product', id: 'product-draft' },
  });

  const laterItem = (id: string): Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'effect' | 'target'> => ({
    id, operation: 'space.update', input: { id: 'space-1', title: 'Intro' }, effect: { title: { before: 'Old', after: 'Intro' } },
    target: { kind: 'space', id: 'space-1' },
  });

  const misfiledItem = (id: string): Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'effect' | 'target'> => ({
    id, operation: 'product.update', input: { id: 'product-mug', title: 'Big mug' }, effect: { title: { before: 'Mug', after: 'Big mug' } },
    target: { kind: 'price', id: 'price-mug' },
  });

  const stagedFileItem = (id: string): Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'effect' | 'target'> => ({
    id, operation: 'download.add', input: { productId: 'product-draft', stagedFileId: 'staged-1' },
    effect: { files: { before: [], after: [{ id: 'staged-1' }] } }, target: { kind: 'product', id: 'product-draft' },
  });

  const watchingAssets = (h: Harness) => {
    const calls: string[] = [];
    const transaction: FakeChangeProposalTransaction = {
      ...h.transaction,
      run: (tenantId, operation) => h.transaction.run(tenantId, (scope) => operation({
        ...scope,
        repositories: {
          ...scope.repositories,
          quarantinedImages: {
            ...scope.repositories.quarantinedImages,
            lockForPublication: async (...args) => {
              calls.push('lockForPublication');
              return scope.repositories.quarantinedImages.lockForPublication(...args);
            },
          },
          productFiles: {
            ...scope.repositories.productFiles,
            lockStaged: async (...args) => {
              calls.push('lockStaged');
              return scope.repositories.productFiles.lockStaged(...args);
            },
          },
        },
      })),
    };
    const deps: Harness['deps'] = {
      ...h.deps,
      changeProposalTransaction: transaction,
      keyDownloadFiles: {
        ...h.deps.keyDownloadFiles,
        findStaged: async (...args) => {
          calls.push('findStaged');
          return h.deps.keyDownloadFiles.findStaged(...args);
        },
        proposable: async () => {
          calls.push('proposable');
          return true;
        },
      },
      quarantinedImages: {
        ...h.deps.quarantinedImages,
        recordPublications: async (...args) => {
          calls.push('recordPublications');
          return h.deps.quarantinedImages.recordPublications(...args);
        },
      },
    };
    return { calls, deps };
  };

  it.each<[string, (id: string) => Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'effect' | 'target'>]>([
    ['an unknown operation', laterItem],
    ['a known operation stored with another target kind', misfiledItem],
  ])('takes no target or course lock at approval beside a sibling that would lock a course, for %s', async (_label, item) => {
    const h = harness();
    const groupId = await h.group();
    seedItem(h, groupId, 1, courseAccess('item-access'));
    seedItem(h, groupId, 2, item('item-later'));
    const locksBefore = h.transaction.locks.length;
    const courseLocksBefore = h.transaction.courseLocks.length;

    expect(unwrap(await h.approve(groupId)).status).toBe('stale');

    expect(h.transaction.locks.length).toBe(locksBefore);
    expect(h.transaction.courseLocks.length).toBe(courseLocksBefore);
  });

  it('runs no file check, records no publication and prepares no image or file beside an item with a quarantined image and one with a staged file', async () => {
    const h = harness();
    const groupId = await h.group();
    const cover = `/api/public/assets/product-cover/${'ab'.repeat(32)}.png`;
    seedItem(h, groupId, 1, {
      id: 'item-cover', operation: 'product.update', input: { id: 'product-mug', coverUrl: cover },
      effect: { coverUrl: { before: null, after: cover } }, target: { kind: 'product', id: 'product-mug' },
    });
    seedItem(h, groupId, 2, stagedFileItem('item-file'));
    seedItem(h, groupId, 3, misfiledItem('item-later'));
    const watched = watchingAssets(h);
    const live = structuredClone(h.state);

    const approved = unwrap(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: ['item-cover', 'item-file', 'item-later'] }, watched.deps));

    expect(approved.items.map((item) => [item.id, item.status])).toEqual([['item-cover', 'stale'], ['item-file', 'stale'], ['item-later', 'stale']]);
    expect(approved.items.at(-1)?.events.at(-1)?.note)
      .toBe('This release applies the operation "product.update" only to a product target, not to a "price" target, so the proposal cannot be applied; nothing was changed');
    expect(watched.calls).toEqual([]);
    expect(h.transaction.locks).toEqual([]);
    expect(h.state).toEqual(live);
  });

  it.each<[string, (id: string) => Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'effect' | 'target'>]>([
    ['an unknown operation', laterItem],
    ['a known operation stored with another target kind', misfiledItem],
  ])('refuses a new item before any file check, lock or replay when the group holds %s', async (_label, item) => {
    const h = harness();
    const groupId = await h.group();
    seedItem(h, groupId, 1, courseAccess('item-access'));
    seedItem(h, groupId, 2, item('item-later'));
    const watched = watchingAssets(h);
    const callsBefore = [...h.transaction.calls];
    const locksBefore = h.transaction.locks.length;
    const courseLocksBefore = h.transaction.courseLocks.length;
    const live = structuredClone(h.state);

    expect(await submitGroupedChangeProposal(keyCtx(), {
      groupId, operation: 'download.add', input: { productId: 'product-draft', stagedFileId: 'staged-incoming' },
    }, watched.deps)).toMatchObject({
      ok: false,
      error: {
        code: 'conflict',
        message: 'Item 2 of this group cannot be applied by this release, so the group can no longer be applied as recorded; nothing was stored',
        details: { changeProposalGroupItem: 'item-later' },
      },
    });

    expect(watched.calls).toEqual([]);
    expect(h.transaction.calls).toEqual(callsBefore);
    expect(h.transaction.locks.length).toBe(locksBefore);
    expect(h.transaction.courseLocks.length).toBe(courseLocksBefore);
    expect(h.items(groupId).map((stored) => stored.id)).toEqual(['item-access', 'item-later']);
    expect(h.state).toEqual(live);
  });

  const joiningWhileWaiting = (h: Harness, joining: ChangeProposal): ChangeProposalTransaction => {
    const groups: ChangeProposalGroupRepository = {
      ...h.store.groups,
      findByKey: async (...args) => {
        const found = await h.store.groups.findByKey(...args);
        return found === null ? found : { ...found, items: [...found.items, joining] };
      },
    };
    return {
      ...h.transaction,
      dryRun: (tenantId, operation, options) => h.transaction.dryRun(tenantId, (scope) => operation({
        ...scope, repositories: { ...scope.repositories, changeProposalGroups: groups },
      }), options),
    };
  };

  it.each<[string, (id: string) => Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'effect' | 'target'>, { message: string; details?: { changeProposalGroupItem: string } }]>([
    ['an item it cannot apply', laterItem, {
      message: 'Item 2 of this group cannot be applied by this release, so the group can no longer be applied as recorded; nothing was stored',
      details: { changeProposalGroupItem: 'item-joined' },
    }],
    ['an item it can apply', (id) => ({ ...misfiledItem(id), target: { kind: 'product', id: 'product-mug' } }), {
      message: 'Another proposal joined this group meanwhile; nothing was stored, submit again',
    }],
  ])('answers a submission whose group gains %s while the submission waits for its dry run, before any lock or replay', async (_label, make, error) => {
    const h = harness();
    const groupId = await h.group();
    seedItem(h, groupId, 1, courseAccess('item-access'));
    const [first] = h.items(groupId);
    if (first === undefined) throw new Error('The seeded item is missing');
    const joining: ChangeProposal = { ...first, ...make('item-joined'), groupPosition: 2 };
    const courseLocksBefore = h.transaction.courseLocks.length;
    const locksBefore = h.transaction.locks.length;
    const live = structuredClone(h.state);

    expect(await submitGroupedChangeProposal(keyCtx(), { groupId, operation: 'product.update', input: { id: 'product-live', title: 'Late' } }, {
      ...h.deps, changeProposalTransaction: joiningWhileWaiting(h, joining),
    })).toMatchObject({ ok: false, error: { code: 'conflict', ...error } });

    expect(h.transaction.courseLocks.length).toBe(courseLocksBefore);
    expect(h.transaction.locks.length).toBe(locksBefore);
    expect(h.items(groupId).map((stored) => stored.id)).toEqual(['item-access']);
    expect(h.state).toEqual(live);
  });

  it.each<[string, Array<(id: string) => Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'effect' | 'target'>>]>([
    ['beside an item it cannot apply', [courseAccess, laterItem]],
    ['when every item applies', [courseAccess, (id) => ({ ...misfiledItem(id), target: { kind: 'product', id: 'product-mug' } })]],
  ])('records the expiry of a group that expires while its approval waits for the group lock, before any course lock, %s', async (_label, makers) => {
    const h = harness();
    const groupId = await h.group();
    const ids = makers.map((make, index) => {
      const itemId = `item-${String(index + 1)}`;
      seedItem(h, groupId, index + 1, make(itemId));
      return itemId;
    });
    const late: ChangeProposalTransaction = {
      ...h.transaction,
      run: (tenantId, operation) => h.transaction.run(tenantId, (scope) => operation({
        ...scope,
        repositories: {
          ...scope.repositories,
          changeProposalGroups: {
            ...scope.repositories.changeProposalGroups,
            lock: async (lockTenantId, id) => {
              const locked = await scope.repositories.changeProposalGroups.lock(lockTenantId, id);
              h.clock.now = changeProposalExpiresAt(NOW);
              return locked;
            },
          },
        },
      })),
    };
    const courseLocksBefore = h.transaction.courseLocks.length;
    const locksBefore = h.transaction.locks.length;
    const live = structuredClone(h.state);

    expect(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: ids }, { ...h.deps, changeProposalTransaction: late }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'expired' } } });

    expect(h.transaction.courseLocks.length).toBe(courseLocksBefore);
    expect(h.transaction.locks.length).toBe(locksBefore);
    expect(h.store.eventRows.map((event) => [event.proposalId, event.kind, event.at])).toEqual(ids.map((itemId) => [itemId, 'expired', changeProposalExpiresAt(NOW)]));
    expect(h.state).toEqual(live);
  });

  it('records the expiry of a group that expires while its approval waits for a course lock, at that time, without a savepoint or replay', async () => {
    const h = harness();
    const groupId = await h.group();
    seedItem(h, groupId, 1, courseAccess('item-access'));
    const observed = '2026-03-31T10:00:07.000Z';
    const savepoints: string[] = [];
    const late: ChangeProposalTransaction = {
      ...h.transaction,
      run: (tenantId, operation) => h.transaction.run(tenantId, (scope) => operation({
        ...scope,
        savepoint: (nested) => {
          savepoints.push('savepoint');
          return scope.savepoint(nested);
        },
        repositories: {
          ...scope.repositories,
          targets: {
            ...scope.repositories.targets,
            lockCourses: async (lockTenantId, courseIds) => {
              const locked = await scope.repositories.targets.lockCourses(lockTenantId, courseIds);
              h.clock.now = observed;
              return locked;
            },
          },
        },
      })),
    };
    const locksBefore = h.transaction.locks.length;
    const live = structuredClone(h.state);

    expect(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: ['item-access'] }, { ...h.deps, changeProposalTransaction: late }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'expired' } } });

    expect(h.transaction.courseLocks.map((lock) => lock.courseIds)).toEqual([['course-intro']]);
    expect(savepoints).toEqual([]);
    expect(h.transaction.locks.length).toBe(locksBefore);
    expect(h.store.eventRows.map((event) => [event.proposalId, event.kind, event.at])).toEqual([['item-access', 'expired', observed]]);
    expect(h.state).toEqual(live);
  });

  it('locks the settings row, then the products its items name without references, before any other target', async () => {
    const h = harness();
    const groupId = await h.group();
    const created = h.lastItemId(await h.add(groupId, 'product.create', { title: 'Teapot', slug: 'teapot', type: 'physical', priceCents: 0, currency: 'EUR' }));
    await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' });
    await h.add(groupId, 'price.create', { productId: 'product-draft', kind: 'one_time', amountCents: 2500, currency: 'EUR' });
    await h.add(groupId, 'price.deactivate', { id: 'price-mug' });
    await h.add(groupId, 'sales-link.create', { slug: 'offer', title: 'Offer', heading: 'Offer', productIds: ['product-live', changeProposalReference(created)] });
    await h.add(groupId, 'settings.update', { supportEmail: 'help@example.test' });
    const locksBefore = h.transaction.locks.length;
    const productLocksBefore = h.transaction.groupProductLocks.length;

    expect(unwrap(await h.approve(groupId)).status).toBe('applied');

    expect(h.transaction.locks[locksBefore]).toEqual({ kind: 'settings', id: null });
    expect(h.transaction.groupProductLocks.slice(productLocksBefore)).toEqual([{
      salesLinks: true, changedProductIds: ['product-draft', 'product-mug'], exclusiveProductIds: [], linkedProductIds: ['product-live'], priceIds: ['price-mug'],
      targetLocksBefore: locksBefore + 1,
    }]);
  });

  it.each([
    { change: 'a product change', operation: 'product.update' as const, input: { id: 'product-mug', title: 'Big mug' }, settingsFirst: true, exclusiveProductIds: [] },
    { change: 'a stock adjustment', operation: 'stock.adjust' as const, input: { productId: 'product-live', delta: 1, reason: 'Count' }, settingsFirst: false, exclusiveProductIds: [] },
    { change: 'a draft deletion', operation: 'product.delete-draft' as const, input: { productId: 'product-draft' }, settingsFirst: false, exclusiveProductIds: ['product-draft'] },
  ])('takes for $change the settings row only when the content version may move, and a deleted draft exclusively', async ({ operation, input, settingsFirst, exclusiveProductIds }) => {
    const h = harness();
    const groupId = await h.group();
    await h.add(groupId, operation, input);
    const locksBefore = h.transaction.locks.length;
    const productLocksBefore = h.transaction.groupProductLocks.length;

    await h.approve(groupId);

    expect(h.transaction.locks[locksBefore]?.kind === 'settings').toBe(settingsFirst);
    expect(h.transaction.groupProductLocks.slice(productLocksBefore)).toMatchObject([{
      exclusiveProductIds, targetLocksBefore: locksBefore + (settingsFirst ? 1 : 0),
    }]);
  });

  it('locks no product in advance for a group that names none', async () => {
    const h = harness();
    const groupId = await h.group();
    await h.add(groupId, 'product.create', { title: 'Teapot', slug: 'teapot', type: 'physical', priceCents: 0, currency: 'EUR' });
    expect(unwrap(await h.approve(groupId)).status).toBe('applied');
    expect(h.transaction.groupProductLocks).toEqual([]);
  });

  it('is rejected by the owner and withdrawn by its key like any other group', async () => {
    const h = harness();
    const { groupId } = await groupWithItemOf(h, 'space.update', { kind: 'space', id: 'space-1' });
    expect(unwrap(await rejectChangeProposalGroup(ownerSession, { id: groupId, note: 'Not in this version' }, h.deps)).items.map((item) => item.status))
      .toEqual(['rejected', 'rejected']);

    const withdrawing = harness();
    const { groupId: withdrawnGroup } = await groupWithItemOf(withdrawing, 'space.update', { kind: 'space', id: 'space-1' });
    expect(unwrap(await withdrawOwnChangeProposalGroup(keyCtx(), { id: withdrawnGroup }, withdrawing.deps)).items.map((item) => item.status))
      .toEqual(['withdrawn', 'withdrawn']);
  });
});

describe('reading groups', () => {
  it('gives the owner the group with its ordered items, effects and events, and lists items with their group', async () => {
    const h = harness();
    const { groupId, created, linked } = await launchChain(h);
    await submitChangeProposal(keyCtx(), { operation: 'product.update', input: { id: 'product-mug', title: 'Big mug' } }, h.deps);

    const view = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps));

    expect(changeProposalGroupOwnerViewSchema.parse(view)).toEqual(view);
    expect(view).toMatchObject({
      id: groupId, title: 'Spring launch', status: 'open', createdAt: NOW, expiresAt: changeProposalExpiresAt(NOW),
      proposedBy: { keyId: KEY_ID, keyName: 'Catalogue agent', issuerUserId: ISSUER, keyState: 'active' },
    });
    expect(view.items.map((item) => [item.groupPosition, item.groupTitle, item.events.map((event) => event.kind)])).toEqual(
      [1, 2, 3, 4, 5].map((position) => [position, 'Spring launch', ['proposed']]),
    );
    expect(view.items[0]?.effect).toMatchObject({ title: { before: null, after: 'Teapot' } });

    const listed = unwrap(await listChangeProposals(ownerSession, {}, h.deps));
    expect(listed.proposals.map((item) => JSON.stringify([item.groupId, item.groupTitle, item.groupPosition])).toSorted()).toEqual([
      [null, null, null], ...[1, 2, 3, 4, 5].map((position) => [groupId, 'Spring launch', position]),
    ].map((row) => JSON.stringify(row)).toSorted());
    const filtered = unwrap(await listChangeProposals(ownerSession, { groupId }, h.deps));
    expect(filtered.proposals.map((item) => item.id).toSorted()).toEqual(h.items(groupId).map((item) => item.id).toSorted());
    expect(unwrap(await getChangeProposal(ownerSession, { id: linked }, h.deps))).toMatchObject({ groupId, groupTitle: 'Spring launch', groupPosition: 5 });
    expect(unwrap(await getChangeProposal(ownerSession, { id: created }, h.deps)).groupPosition).toBe(1);
  });

  const seedLessonItem = (h: Harness, groupId: string, id: string, groupPosition: number, contents: { type: string; html: string }[]): void => {
    h.store.seed({
      id, tenantId: TENANT, groupId, groupPosition, operation: 'lesson.update-content', input: { id: 'lesson-clay', contents },
      effect: { contents: { before: [], after: contents }, isPreview: { before: false, after: false }, publicCourseIds: { before: [], after: [] } },
      target: { kind: 'lesson', id: 'lesson-clay' }, status: 'pending', proposedByKeyId: KEY_ID, proposedByKeyName: 'Catalogue agent',
      proposedByIssuerUserId: ISSUER, createdAt: NOW, expiresAt: changeProposalExpiresAt(NOW), decidedByUserId: null, decidedAt: null,
      decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
    });
  };
  const WEDGING = [{ type: 'html', html: '<p>Wedge <a href="https://studio.example/wedging">the clay</a></p>' }];
  const WEDGING_TEXTS = [{
    entry: 1,
    text: {
      available: true,
      lines: [[{ kind: 'text', text: 'Wedge the clay' }, { kind: 'address', number: 1 }]],
      addresses: ['https://studio.example/wedging'],
    },
  }];
  const bytesOf = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;
  const HOSTED_RESPONSE_LIMIT_BYTES = 4_500_000;

  it('gives the owner the text view of a new HTML block on a lesson content item, and the key receipt none', async () => {
    const h = harness();
    const groupId = await h.group();
    const product = h.lastItemId(await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' }));
    seedLessonItem(h, groupId, 'item-lesson', 2, WEDGING);

    const view = changeProposalGroupOwnerViewSchema.parse(unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps)));

    expect(view.items.map((item) => [item.id, item.lessonHtmlTexts])).toEqual([[product, undefined], ['item-lesson', WEDGING_TEXTS]]);
    expect(view.items[0]).not.toHaveProperty('lessonHtmlTexts');
    const receipt = changeProposalGroupKeyReceiptSchema.parse(unwrap(await getOwnChangeProposalGroup(keyCtx(), { id: groupId }, h.deps)));
    expect(JSON.stringify(receipt)).not.toContain('lessonHtmlTexts');
  });

  it('carries the text view of a new HTML block in the answer of a group decision', async () => {
    const h = harness();
    const groupId = await h.group();
    const product = h.lastItemId(await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' }));
    seedLessonItem(h, groupId, 'item-lesson', 2, WEDGING);

    const rejected = changeProposalGroupOwnerViewSchema.parse(unwrap(await rejectChangeProposalGroup(ownerSession, { id: groupId, note: 'Later' }, h.deps)));

    expect(rejected.items.map((item) => [item.id, item.status, item.lessonHtmlTexts])).toEqual([
      [product, 'rejected', undefined],
      ['item-lesson', 'rejected', WEDGING_TEXTS],
    ]);
  });

  it('answers text views up to 1 MiB over all items of a group in item order, and every later block as not available', async () => {
    const h = harness();
    const groupId = await h.group();
    const html = `<pre>${'clay '.repeat(3_900)}</pre>`;
    const blocks = Array.from({ length: 20 }, () => ({ type: 'html', html }));
    const ids = ['item-1', 'item-2', 'item-3'];
    ids.forEach((id, index) => { seedLessonItem(h, groupId, id, index + 1, blocks); });
    const view = lessonHtmlText(html);
    const shown = Math.floor(LESSON_HTML_TEXT_BUDGET.groupBytes / bytesOf(view));
    expect(shown).toBeGreaterThan(2 * blocks.length);
    expect(shown).toBeLessThan(3 * blocks.length);
    const expected = ids.map((_, item) => blocks.map((_block, index) => ({
      entry: index + 1,
      text: item * blocks.length + index < shown ? view : { available: false },
    })));
    const source = h.items(groupId).reduce((total, item) => total + bytesOf(item.input) + bytesOf(item.effect), 0);
    expect(source + LESSON_HTML_TEXT_BUDGET.groupBytes).toBeLessThan(CHANGE_PROPOSAL_LIST_MAX_BYTES);

    const detail = changeProposalGroupOwnerViewSchema.parse(unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps)));
    const rejected = changeProposalGroupOwnerViewSchema.parse(unwrap(await rejectChangeProposalGroup(ownerSession, { id: groupId }, h.deps)));

    for (const answer of [detail, rejected]) {
      expect(answer.items.map((item) => item.lessonHtmlTexts)).toEqual(expected);
      const views = answer.items.flatMap((item) => (item.lessonHtmlTexts ?? []).flatMap(({ text }) => (text.available ? [text] : [])));
      expect(bytesOf(views)).toBeLessThanOrEqual(LESSON_HTML_TEXT_BUDGET.groupBytes);
      expect(bytesOf(views)).toBeGreaterThan(LESSON_HTML_TEXT_BUDGET.groupBytes - bytesOf(view));
      expect(bytesOf(answer)).toBeLessThan(source + LESSON_HTML_TEXT_BUDGET.groupBytes + 64 * 1024);
    }
    expect(rejected.items.map((item) => item.status)).toEqual(['rejected', 'rejected', 'rejected']);
  });

  it('carries the text view of a new HTML block in the answer of a group approval', async () => {
    const h = harness();
    h.state.lessons.push({ id: 'lesson-clay', tenantId: TENANT, name: 'Clay', isPreview: false, contents: [], legacyId: null, createdAt: '2026-01-01T00:00:00.000Z' });
    const groupId = await h.group();
    const product = h.lastItemId(await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' }));
    seedLessonItem(h, groupId, 'item-lesson', 2, WEDGING);

    const approved = changeProposalGroupOwnerViewSchema.parse(unwrap(await h.approve(groupId)));

    expect(approved.status).toBe('applied');
    expect(approved.items.map((item) => [item.id, item.status, item.lessonHtmlTexts])).toEqual([
      [product, 'applied', undefined],
      ['item-lesson', 'applied', WEDGING_TEXTS],
    ]);
    expect(h.state.lessons.find((row) => row.id === 'lesson-clay')?.contents).toEqual(WEDGING);
  });

  it('gives the text views of a group only the room its items leave under 4 MiB, so the whole answer stays below 4.5 MB', async () => {
    const h = harness();
    const groupId = await h.group();
    const html = `<pre>${'clay '.repeat(3_900)}</pre>`;
    const blocks = Array.from({ length: 25 }, () => ({ type: 'html', html }));
    const ids = ['item-1', 'item-2', 'item-3', 'item-4'];
    ids.forEach((id, index) => { seedLessonItem(h, groupId, id, index + 1, blocks); });
    const view = lessonHtmlText(html);
    const source = h.items(groupId).reduce((total, item) => total + bytesOf(item.input) + bytesOf(item.effect), 0);
    const room = CHANGE_PROPOSAL_LIST_MAX_BYTES - source;
    expect(room).toBeGreaterThan(bytesOf(view));
    expect(room).toBeLessThan(LESSON_HTML_TEXT_BUDGET.groupBytes / 2);
    const shown = Math.floor(room / bytesOf(view));
    expect(shown).toBeLessThan(blocks.length);
    const expected = ids.map((_, item) => blocks.map((_block, index) => ({
      entry: index + 1,
      text: item * blocks.length + index < shown ? view : { available: false },
    })));

    const detail = changeProposalGroupOwnerViewSchema.parse(unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps)));
    const rejected = changeProposalGroupOwnerViewSchema.parse(unwrap(await rejectChangeProposalGroup(ownerSession, { id: groupId }, h.deps)));

    for (const answer of [detail, rejected]) {
      expect(answer.items.map((item) => item.lessonHtmlTexts)).toEqual(expected);
      const views = answer.items.flatMap((item) => (item.lessonHtmlTexts ?? []).flatMap(({ text }) => (text.available ? [text] : [])));
      expect(bytesOf(views)).toBeLessThanOrEqual(room);
      expect(bytesOf(answer)).toBeLessThan(HOSTED_RESPONSE_LIMIT_BYTES);
    }
    expect(rejected.items.map((item) => item.status)).toEqual(['rejected', 'rejected', 'rejected', 'rejected']);
  });

  it('answers every text view of a group as not available when the views would take the whole answer past 4 MiB', async () => {
    const h = harness();
    const title = 'Glaze café — crème 🏺 '.repeat(30).slice(0, CHANGE_PROPOSAL_LIMITS.groupTitleMaxLength).trim();
    const note = 'Later, after the kiln — crème brûlée 🏺 '.repeat(20).slice(0, CHANGE_PROPOSAL_LIMITS.decisionNoteMaxLength).trim();
    expect(bytesOf(title)).toBeGreaterThan(title.length);
    expect(bytesOf(note)).toBeGreaterThan(note.length);
    const groupId = await h.group(title);
    const html = `<pre>${'clay '.repeat(3_900)}</pre>`;
    const blocks = [{ type: 'html', html }, { type: 'html', html }];
    const ids = Array.from({ length: CHANGE_PROPOSAL_GROUP_LIMITS.itemsPerGroup }, (_, index) => `item-${String(index + 1)}`);
    ids.forEach((id, index) => { seedLessonItem(h, groupId, id, index + 1, blocks); });
    const source = h.items(groupId).reduce((total, item) => total + bytesOf(item.input) + bytesOf(item.effect), 0);
    expect(source).toBeLessThan(CHANGE_PROPOSAL_LIST_MAX_BYTES);
    expect(CHANGE_PROPOSAL_LIST_MAX_BYTES - source).toBeGreaterThan(bytesOf(lessonHtmlText(html)));
    const textsOf = groupLessonHtmlTexts(h.items(groupId));
    const notAvailable = blocks.map((_block, index) => ({ entry: index + 1, text: { available: false } }));

    const detail = changeProposalGroupOwnerViewSchema.parse(unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps)));
    const rejected = changeProposalGroupOwnerViewSchema.parse(unwrap(await rejectChangeProposalGroup(ownerSession, { id: groupId, note }, h.deps)));

    for (const answer of [detail, rejected]) {
      expect(answer.items.map((item) => item.lessonHtmlTexts)).toEqual(ids.map(() => notAvailable));
      expect(bytesOf(answer)).toBeLessThanOrEqual(CHANGE_PROPOSAL_LIST_MAX_BYTES);
      const withViews = { ...answer, items: answer.items.map((item) => ({ ...item, lessonHtmlTexts: textsOf(item) })) };
      expect(withViews.items.some((item) => item.lessonHtmlTexts?.some(({ text }) => text.available) === true)).toBe(true);
      expect(bytesOf(withViews)).toBeGreaterThan(CHANGE_PROPOSAL_LIST_MAX_BYTES);
    }
    expect(rejected.items.map((item) => [item.status, item.groupTitle, item.decisionNote])).toEqual(ids.map(() => ['rejected', title, note]));
  });

  it('leaves the text views out of a group answer when even its not-available entries would take it past 4 MiB', async () => {
    const h = harness();
    const groupId = await h.group();
    const html = `<p>${'clay '.repeat(158)}</p>`;
    const blocks = Array.from({ length: LESSON_CONTENT_PROPOSAL_LIMITS.entries }, () => ({ type: 'html', html }));
    const ids = Array.from({ length: CHANGE_PROPOSAL_GROUP_LIMITS.itemsPerGroup }, (_, index) => `item-${String(index + 1)}`);
    ids.forEach((id, index) => { seedLessonItem(h, groupId, id, index + 1, blocks); });
    const source = h.items(groupId).reduce((total, item) => total + bytesOf(item.input) + bytesOf(item.effect), 0);
    expect(source).toBeLessThan(CHANGE_PROPOSAL_LIST_MAX_BYTES);
    expect(groupLessonHtmlTexts(h.items(groupId))({ id: 'item-1' })?.[0]?.text).toEqual(lessonHtmlText(html));
    const notAvailable = blocks.map((_block, index) => ({ entry: index + 1, text: { available: false } }));

    const detail = changeProposalGroupOwnerViewSchema.parse(unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps)));

    for (const item of detail.items) expect(item).not.toHaveProperty('lessonHtmlTexts');
    expect(bytesOf(detail)).toBeLessThanOrEqual(CHANGE_PROPOSAL_LIST_MAX_BYTES);
    expect(bytesOf({ ...detail, items: detail.items.map((item) => ({ ...item, lessonHtmlTexts: notAvailable })) })).toBeGreaterThan(CHANGE_PROPOSAL_LIST_MAX_BYTES);
  });

  it('gives no text view to a group whose items alone take more than 4 MiB', async () => {
    const h = harness();
    const groupId = await h.group();
    const html = `<pre>${'clay '.repeat(3_900)}</pre>`;
    const blocks = Array.from({ length: 25 }, () => ({ type: 'html', html }));
    const ids = ['item-1', 'item-2', 'item-3', 'item-4', 'item-5'];
    ids.forEach((id, index) => { seedLessonItem(h, groupId, id, index + 1, blocks); });
    const source = h.items(groupId).reduce((total, item) => total + bytesOf(item.input) + bytesOf(item.effect), 0);
    expect(source).toBeGreaterThan(CHANGE_PROPOSAL_LIST_MAX_BYTES);

    const detail = changeProposalGroupOwnerViewSchema.parse(unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps)));

    expect(detail.items.map((item) => item.lessonHtmlTexts)).toEqual(ids.map(() => blocks.map((_block, index) => ({ entry: index + 1, text: { available: false } }))));
  });
});

const reversingIds = (h: Harness) => {
  let count = 0;
  let descending = false;
  h.deps.ids.nextId = () => {
    count += 1;
    return descending ? `id-${String(9000 - count)}` : `id-${String(1000 + count)}`;
  };
  return { reverse: () => { descending = true; } };
};

describe('stable effects when the ids created at approval sort the other way', () => {
  it('applies a draft deletion of a product whose two prices the group created', async () => {
    const h = harness();
    const ids = reversingIds(h);
    const groupId = await h.group();
    const created = h.lastItemId(await h.add(groupId, 'product.create', { title: 'Teapot', slug: 'teapot', type: 'physical', priceCents: 0 }));
    const teapot = changeProposalReference(created);
    await h.add(groupId, 'price.create', { productId: teapot, kind: 'one_time', amountCents: 2500, currency: 'EUR' });
    await h.add(groupId, 'price.create', { productId: teapot, kind: 'one_time', amountCents: 3500, currency: 'EUR' });
    await h.add(groupId, 'product.delete-draft', { productId: teapot });
    ids.reverse();

    const approved = unwrap(await h.approve(groupId));

    expect(approved.items.map((item) => item.status)).toEqual(['applied', 'applied', 'applied', 'applied']);
    expect(h.state.products.some((candidate) => candidate.slug === 'teapot')).toBe(false);
  });

  it('applies a draft deletion of a product with one existing price and one the group created', async () => {
    const h = harness();
    h.state.prices.push(price({ id: 'id-5000', productId: 'product-draft', amountCents: 900 }));
    const ids = reversingIds(h);
    const groupId = await h.group();
    await h.add(groupId, 'price.create', { productId: 'product-draft', kind: 'one_time', amountCents: 2500, currency: 'EUR' });
    await h.add(groupId, 'product.delete-draft', { productId: 'product-draft' });
    ids.reverse();

    expect(unwrap(await h.approve(groupId)).status).toBe('applied');
    expect(liveProduct(h, 'product-draft')).toBeUndefined();
  });

  it('keeps a literal text equal to an id the approval creates as written, and maps only the typed id positions', async () => {
    const h = harness();
    let sequence = 0;
    let approving = false;
    let named = false;
    h.deps.ids.nextId = () => {
      sequence += 1;
      if (approving && !named) {
        named = true;
        return 'teapot-twin';
      }
      return `replayed-${String(sequence)}`;
    };
    const groupId = await h.group();
    const created = h.lastItemId(await h.add(groupId, 'product.create', { title: 'Teapot', slug: 'teapot', type: 'physical', priceCents: 0 }));
    await h.add(groupId, 'sales-link.create', { slug: 'twin-offer', title: 'teapot-twin', heading: 'teapot-twin', productIds: [changeProposalReference(created)] });
    expect(h.items(groupId)[1]?.effect).toMatchObject({
      title: { before: null, after: 'teapot-twin' },
      heading: { before: null, after: 'teapot-twin' },
      productIds: { before: null, after: [changeProposalReference(created)] },
    });
    approving = true;

    const approved = unwrap(await h.approve(groupId));

    expect(approved.items.map((item) => item.status)).toEqual(['applied', 'applied']);
    expect(liveProduct(h, 'teapot-twin')).toMatchObject({ slug: 'teapot' });
    expect(h.state.salesLinks.find((link) => link.slug === 'twin-offer')).toMatchObject({ title: 'teapot-twin', heading: 'teapot-twin', productIds: ['teapot-twin'] });
  });

  it('keeps the order of a sales link\'s products as given', async () => {
    const h = harness();
    const groupId = await h.group();
    const created = h.lastItemId(await h.add(groupId, 'product.create', { title: 'Teapot', slug: 'teapot', type: 'physical', priceCents: 0 }));
    await h.add(groupId, 'sales-link.create', { slug: 'offer', title: 'Offer', heading: 'Offer', productIds: ['product-live', changeProposalReference(created)] });

    expect(h.items(groupId)[1]?.effect).toMatchObject({ productIds: { before: null, after: ['product-live', changeProposalReference(created)] } });
  });
});

describe('group decisions read the clock after their locks', () => {
  const expiringWhileLocked = (h: Harness): ChangeProposalGroupRepository => ({
    ...h.store.groups,
    decide: (tenantId, id, guard, decide) => h.store.groups.decide(tenantId, id, guard, (locked) => {
      h.clock.now = changeProposalExpiresAt(NOW);
      return decide(locked);
    }),
    addItem: (tenantId, proposal, event, clock) => {
      h.clock.now = changeProposalExpiresAt(NOW);
      return h.store.groups.addItem(tenantId, proposal, event, clock);
    },
  });

  it('records the expiry on every item instead of rejecting a group that expired while the reject waited', async () => {
    const h = harness();
    const { groupId } = await launchChain(h);

    expect(await rejectChangeProposalGroup(ownerSession, { id: groupId, note: 'Late' }, { ...h.deps, changeProposalGroups: expiringWhileLocked(h) }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'expired' } } });
    for (const item of h.items(groupId)) {
      expect(item.status).toBe('pending');
      expect(h.events(item.id)).toEqual(['1:proposed', '2:expired']);
    }
  });

  it('records the expiry on every item instead of withdrawing a group that expired while the withdrawal waited', async () => {
    const h = harness();
    const { groupId } = await launchChain(h);

    expect(await withdrawOwnChangeProposalGroup(keyCtx(), { id: groupId }, { ...h.deps, changeProposalGroups: expiringWhileLocked(h) }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'expired' } } });
    for (const item of h.items(groupId)) expect(h.events(item.id)).toEqual(['1:proposed', '2:expired']);
  });

  it('answers the group conflict to a join whose group expired while it waited', async () => {
    const h = harness();
    const groupId = await h.group();
    await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' });

    expect(await submitGroupedChangeProposal(keyCtx(), { groupId, operation: 'stock.adjust', input: { productId: 'product-live', delta: 1, reason: 'Count' } }, {
      ...h.deps, changeProposalGroups: expiringWhileLocked(h),
    })).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'expired' } } });
    expect(h.items(groupId)).toHaveLength(1);
  });

  it('records the expiry on every item when its key withdraws a group that is already expired', async () => {
    const h = harness();
    const { groupId } = await launchChain(h);
    h.clock.now = changeProposalExpiresAt(NOW);

    expect(await withdrawOwnChangeProposalGroup(keyCtx(), { id: groupId }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'expired' } } });
    for (const item of h.items(groupId)) {
      expect(item.status).toBe('pending');
      expect(h.events(item.id)).toEqual(['1:proposed', '2:expired']);
    }
  });

  it.each([
    ['reject', (h: Harness, groupId: string) => rejectChangeProposalGroup(ownerSession, { id: groupId }, { ...h.deps, changeProposalGroups: { ...h.store.groups, decide: async () => ({ kind: 'busy' }) } })],
    ['withdraw', (h: Harness, groupId: string) => withdrawOwnChangeProposalGroup(keyCtx(), { id: groupId }, { ...h.deps, changeProposalGroups: { ...h.store.groups, decide: async () => ({ kind: 'busy' }) } })],
  ] as const)('answers busy when the %s runs out of lock wait', async (_label, decide) => {
    const h = harness();
    const { groupId } = await launchChain(h);

    expect(await decide(h, groupId)).toMatchObject({ ok: false, error: { code: 'unavailable', details: { retryAfterSeconds: 5 } } });
    expect(h.items(groupId).every((item) => item.status === 'pending')).toBe(true);
  });
});

describe('the group dry run', () => {
  it('runs one dry run per group at a time', async () => {
    const h = harness();
    const groupId = await h.group();
    await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' });

    expect(h.transaction.dryRunGroups).toEqual([groupId]);
  });

  it.each([
    ['withdrawn', async (h: Harness, groupId: string) => { unwrap(await withdrawOwnChangeProposalGroup(keyCtx(), { id: groupId }, h.deps)); }],
    ['rejected', async (h: Harness, groupId: string) => { unwrap(await rejectChangeProposalGroup(ownerSession, { id: groupId }, h.deps)); }],
    ['applied', async (h: Harness, groupId: string) => { unwrap(await h.approve(groupId)); }],
  ] as const)('answers the group status, not a stale earlier item, when the group was %s while the submit waited', async (status, decide) => {
    const h = harness();
    const groupId = await h.group();
    await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' });
    const waiting: ChangeProposalTransaction = {
      ...h.transaction,
      dryRun: async (tenantId, operation, options) => {
        await decide(h, groupId);
        return h.transaction.dryRun(tenantId, operation, options);
      },
    };

    const joined = await submitGroupedChangeProposal(keyCtx(), { groupId, operation: 'stock.adjust', input: { productId: 'product-live', delta: 1, reason: 'Count' } }, {
      ...h.deps, changeProposalTransaction: waiting,
    });

    expect(joined).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: status } } });
    if (joined.ok) throw new Error('expected a conflict');
    expect(joined.error.details).not.toHaveProperty('changeProposalGroupItem');
    expect(h.items(groupId)).toHaveLength(1);
  });

  it('answers the group conflict when another item joined while the submit waited', async () => {
    const h = harness();
    const groupId = await h.group();
    await h.add(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' });
    const waiting: ChangeProposalTransaction = {
      ...h.transaction,
      dryRun: async (tenantId, operation, options) => {
        unwrap(await h.join(groupId, 'stock.adjust', { productId: 'product-live', delta: 2, reason: 'Count' }));
        return h.transaction.dryRun(tenantId, operation, options);
      },
    };

    expect(await submitGroupedChangeProposal(keyCtx(), { groupId, operation: 'stock.adjust', input: { productId: 'product-live', delta: 1, reason: 'Count' } }, {
      ...h.deps, changeProposalTransaction: waiting,
    })).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'open' } } });
    expect(h.items(groupId)).toHaveLength(2);
  });
});

const seedProposals = (h: Harness, count: number, fields: Partial<ChangeProposal>) => {
  for (let index = 0; index < count; index += 1) {
    h.store.seed({
      id: `seeded-${String(index)}`, tenantId: TENANT, groupId: null, groupPosition: null, operation: 'stock.adjust',
      input: { productId: 'product-live', delta: 1, reason: 'Count' }, effect: { onHand: { delta: 1 } }, target: { kind: 'product', id: 'product-live' },
      status: 'pending', proposedByKeyId: KEY_ID, proposedByKeyName: 'Catalogue agent', proposedByIssuerUserId: ISSUER, createdAt: NOW,
      expiresAt: changeProposalExpiresAt(NOW), decidedByUserId: null, decidedAt: null, decisionNote: null, appliedResourceId: null,
      failureCode: null, failureMessage: null, ...fields,
    });
  }
};

describe('the proposal limits on a group join', () => {
  it.each([
    ['key_pending', CHANGE_PROPOSAL_LIMITS.pendingPerKey, {}],
    ['key_daily', CHANGE_PROPOSAL_LIMITS.createdPerKeyPerWindow, { status: 'rejected' }],
    ['workspace_pending', CHANGE_PROPOSAL_LIMITS.pendingPerWorkspace, { proposedByKeyId: OTHER_KEY_ID }],
  ] as const)('refuses a join of a key at the %s limit and stores nothing', async (cap, count, fields) => {
    const h = harness();
    const groupId = await h.group();
    seedProposals(h, count, fields);

    expect(await h.join(groupId, 'product.update', { id: 'product-mug', title: 'Big mug' }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalCap: cap } } });
    expect(h.items(groupId)).toEqual([]);
    expect(h.transaction.calls).toEqual([]);
  });

  it('refuses at the repository a join that reached a limit after the pre-check', async () => {
    const h = harness();
    const groupId = await h.group();
    const filling: ChangeProposalTransaction = {
      ...h.transaction,
      dryRun: async (tenantId, operation, options) => {
        const result = await h.transaction.dryRun(tenantId, operation, options);
        seedProposals(h, CHANGE_PROPOSAL_LIMITS.pendingPerKey, {});
        return result;
      },
    };

    expect(await submitGroupedChangeProposal(keyCtx(), { groupId, operation: 'product.update', input: { id: 'product-mug', title: 'Big mug' } }, {
      ...h.deps, changeProposalTransaction: filling,
    })).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalCap: 'key_pending' } } });
    expect(h.items(groupId)).toEqual([]);
  });
});

describe('sales links created earlier in the same group', () => {
  const linkFields = { slug: 'teapot-offer', title: 'Teapot', heading: 'Teapot offer', productIds: ['product-live'] };

  it('updates the link through its reference and applies both items', async () => {
    const h = harness();
    const groupId = await h.group();
    const created = h.lastItemId(await h.add(groupId, 'sales-link.create', linkFields));
    const reference = changeProposalReference(created);
    await h.add(groupId, 'sales-link.update', { ...linkFields, id: reference, title: 'Renamed offer', expectedRevision: 1 });

    const stored = h.items(groupId);
    expect(stored[1]?.target).toEqual({ kind: 'sales-link', id: reference });
    expect(stored[1]?.effect).toMatchObject({ title: { before: 'Teapot', after: 'Renamed offer' } });
    expect(unwrap(await h.approve(groupId)).status).toBe('applied');
    expect(h.state.salesLinks.find((link) => link.slug === 'teapot-offer')).toMatchObject({ title: 'Renamed offer', deleted: false });
  });

  it('deletes the link through its reference and leaves no link behind', async () => {
    const h = harness();
    const groupId = await h.group();
    const created = h.lastItemId(await h.add(groupId, 'sales-link.create', linkFields));
    await h.add(groupId, 'sales-link.delete', { id: changeProposalReference(created) });

    expect(h.items(groupId)[1]?.effect).toMatchObject({ exists: { before: true, after: false } });
    expect(unwrap(await h.approve(groupId)).status).toBe('applied');
    expect(h.state.salesLinks.filter((link) => link.slug === 'teapot-offer' && !link.deleted)).toEqual([]);
  });

  it('deactivates a price through its reference', async () => {
    const h = harness();
    const groupId = await h.group();
    const created = h.lastItemId(await h.add(groupId, 'price.create', { productId: 'product-mug', kind: 'one_time', amountCents: 2500, currency: 'EUR' }));
    await h.add(groupId, 'price.deactivate', { id: changeProposalReference(created) });

    expect(h.items(groupId)[1]?.effect).toEqual({ active: { before: true, after: false } });
    const approved = unwrap(await h.approve(groupId));
    expect(approved.status).toBe('applied');
    expect(h.state.prices.find((candidate) => candidate.id === approved.items[0]?.appliedResourceId)).toMatchObject({ amountCents: 2500, active: false });
  });
});

describe('the owner notification of a group', () => {
  it('raises one notification for the group when its first item joins and signals every owner for every item', async () => {
    const h = harness();
    const { groupId } = await launchChain(h);

    expect(h.notifications.rows.map(({ recipientUserId, kind, sourceKey, payload }) => ({ recipientUserId, kind, sourceKey, changeProposal: payload.changeProposal }))).toEqual([
      { recipientUserId: ISSUER, kind: 'change-proposal', sourceKey: `change-proposal:${KEY_ID}`, changeProposal: { keyName: 'Catalogue agent', groupId, groupTitle: 'Spring launch' } },
      { recipientUserId: OWNER, kind: 'change-proposal', sourceKey: `change-proposal:${KEY_ID}`, changeProposal: { keyName: 'Catalogue agent', groupId, groupTitle: 'Spring launch' } },
    ]);
    expect(h.notifications.rows.every((row) => row.payload.authorDisplay === 'Catalogue agent' && row.payload.snippet === 'Spring launch' && row.payload.contextId === groupId)).toBe(true);
    const rowIds = new Map(h.notifications.rows.map((row) => [row.recipientUserId, row.id]));
    expect(h.notifications.published).toHaveLength(10);
    expect(h.notifications.published.every((event) => event.kind === 'notification'
      && event.notificationKind === 'change-proposal' && event.notificationId === rowIds.get(event.recipientUserId))).toBe(true);

    for (const row of h.notifications.rows) row.readAt = NOW;
    await h.add(groupId, 'stock.adjust', { productId: 'product-live', delta: 1, reason: 'Count' });
    expect(h.notifications.rows.every((row) => row.readAt === NOW)).toBe(true);
    expect(h.notifications.published).toHaveLength(12);
    expect(h.notifications.published.slice(-2).map((event) => [event.recipientUserId, event.kind === 'notification' ? event.notificationId : null]))
      .toEqual([[ISSUER, rowIds.get(ISSUER)], [OWNER, rowIds.get(OWNER)]]);

    expect((await submitChangeProposal(keyCtx(), { operation: 'product.update', input: { id: 'product-mug', title: 'Big mug' } }, h.deps)).ok).toBe(true);
    expect(h.notifications.rows.map((row) => [row.readAt, row.payload.changeProposal?.groupId])).toEqual([[null, null], [null, null]]);
    expect(h.notifications.published).toHaveLength(14);
  });

  it('keeps one notification per key, so a second key adds its own', async () => {
    const h = harness();
    await h.add(await h.group(), 'product.update', { id: 'product-mug', title: 'Big mug' });
    expect((await submitChangeProposal(keyCtx(OTHER_KEY_ID), { operation: 'stock.adjust', input: { productId: 'product-live', delta: 1, reason: 'Count' } }, h.deps)).ok).toBe(true);
    expect(h.notifications.rows.map((row) => [row.recipientUserId, row.sourceKey, row.payload.changeProposal?.keyName])).toEqual([
      [ISSUER, `change-proposal:${KEY_ID}`, 'Catalogue agent'],
      [OWNER, `change-proposal:${KEY_ID}`, 'Catalogue agent'],
      [ISSUER, `change-proposal:${OTHER_KEY_ID}`, 'Second agent'],
      [OWNER, `change-proposal:${OTHER_KEY_ID}`, 'Second agent'],
    ]);
  });
});
