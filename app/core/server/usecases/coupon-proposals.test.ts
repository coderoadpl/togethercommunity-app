import { describe, expect, it, vi } from 'vitest';

import {
  buildCouponCreation,
  CHANGE_PROPOSAL_LIMITS,
  changeProposalCouponGroupRefusal,
  COUPON_PROPOSAL_CODE_TAKEN,
  couponCreateFieldsOf,
  couponCreateProposalInputSchema,
  isCouponProposalOperation,
  ok,
  type AppError,
  type ChangeProposal,
  type Identity,
  type Product,
  type Result,
  type ShopManagementKey,
  type ShopManagementScope,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { ChangeProposalTransactionScope, CouponProposalRepository, StorageProvider } from '../ports.js';
import {
  changeProposalOwnerViewFakes,
  createChangeProposalStoreFake,
  createChangeProposalTransactionFake,
  createQuarantinedImagesFake,
  createUnreadNotificationsFake,
  emptyCatalogState,
  fakeContentHash,
} from '../testing/change-proposal-fakes.js';
import { noProposedFiles } from '../testing/key-download-fakes.js';
import { approveChangeProposalGroup, createChangeProposalGroup, getChangeProposalGroup, submitGroupedChangeProposal } from './change-proposal-groups.js';
import { approveChangeProposal, submitChangeProposal } from './change-proposals.js';
import { shopManagementKeyCapabilities } from './shop-machine-auth.js';

const TENANT = 'tenant-acme';
const NEIGHBOUR = 'tenant-studio';
const OWNER = 'user-owner';
const ISSUER = 'user-issuer';
const NOW = '2026-03-01T10:00:00.000Z';
const KEY_ID = 'key-coupons';
const OTHER_KEY_ID = 'key-coupons-other';
const SCOPES: ShopManagementScope[] = ['shop:catalog:read', 'shop:catalog:write', 'shop:coupons:read', 'shop:coupons:write'];
const RECEIPT_KEYS = ['appliedResourceId', 'createdAt', 'decisionNote', 'expiresAt', 'failureCode', 'groupId', 'id', 'input', 'operation', 'status', 'target'];

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  ...overrides,
});

const ownerSession: Ctx = { identity: identity() };

const keyCtx = (apiKeyId = KEY_ID, scopes = SCOPES): Ctx => ({
  identity: identity({ userId: ISSUER, email: 'issuer@example.test' }),
  capabilities: shopManagementKeyCapabilities({ scopes, mode: 'propose' }),
  machineActor: { kind: 'shop_management_key', apiKeyId, mode: 'propose' },
});

const shopKey = (id: string): ShopManagementKey => ({
  id, tenantId: TENANT, name: 'Coupon agent', keyHash: `hash-${id}`, scopes: SCOPES, mode: 'propose',
  issuedByUserId: ISSUER, createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
});

const product = (id: string, tenantId = TENANT): Product => ({
  id, tenantId, type: 'physical', slug: id, title: id, description: '', coverUrl: null,
  priceCents: 0, currency: 'EUR', published: false, visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup',
  accessItems: [], legacyId: null, createdAt: '2026-01-01T00:00:00.000Z', vatRate: null, vatExemptionBasis: null,
});

const liveCoupon = (code: string) => buildCouponCreation(
  TENANT,
  couponCreateFieldsOf(couponCreateProposalInputSchema.parse({ code, kind: 'percent', value: 5, scope: { kind: 'all' }, appliesTo: 'one_time' })),
  { couponId: `coupon-live-${code}`, eventId: `coupon-event-live-${code}` },
  '2026-01-01T00:00:00.000Z',
);

const refusingStorage = (): StorageProvider => {
  const refuse = () => { throw new Error('No storage call is expected'); };
  return {
    objectUrl: (_configuration, key) => new URL(`https://storage.example.test/${key}`),
    delete: refuse, list: refuse, getObject: refuse, putObject: refuse, probe: refuse, copyObject: refuse, digestObject: refuse, probeCors: refuse,
    presignPut: refuse, presignGet: refuse, head: refuse, healthcheck: refuse, test: refuse,
  };
};

const noSecrets = { resolve: async () => ok('{}') };

const unwrap = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const PERCENT = { code: 'spring10', kind: 'percent', value: 10, scope: { kind: 'all' }, appliesTo: 'one_time' };
const AMOUNT = { code: 'SAVE-50', kind: 'amount', value: 5_000, currency: 'PLN', scope: { kind: 'products', productIds: ['product-mug', 'product-bowl'] }, appliesTo: 'one_time' };
const FIRST_INVOICE = { code: 'FIRST_1', kind: 'percent', value: 50, scope: { kind: 'all' }, appliesTo: 'recurring', recurringDuration: 'first_invoice', maxRedemptions: 10, maxRedemptionsPerMember: 1 };
const FOREVER = { code: 'ALWAYS', kind: 'amount', value: 100, currency: 'EUR', scope: { kind: 'all' }, appliesTo: 'both', recurringDuration: 'forever', startsAt: '2026-04-01T00:00:00Z', endsAt: '2026-05-01T00:00:00Z' };

const harness = () => {
  const state = emptyCatalogState();
  state.products.push(product('product-mug'), product('product-bowl'), product('product-neighbour', NEIGHBOUR));
  const keys = [shopKey(KEY_ID), shopKey(OTHER_KEY_ID)];
  const store = createChangeProposalStoreFake(keys);
  const transaction = createChangeProposalTransactionFake(state, store, noSecrets);
  const accounts = [
    { userId: ISSUER, email: 'issuer@example.test', ownerOf: [TENANT] },
    { userId: OWNER, email: 'owner@example.test', ownerOf: [TENANT] },
  ];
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
    storage: refusingStorage(),
    quarantinedImages: createQuarantinedImagesFake(state, store).repository,
    secretResolver: noSecrets,
    contentHash: fakeContentHash,
    logger: { error: vi.fn<(message: string) => void>() },
    ids: { nextId: () => `generated-${String(++sequence)}` },
    clock: { nowIso: () => NOW },
  };
  const propose = (input: unknown, apiKeyId = KEY_ID) => submitChangeProposal(keyCtx(apiKeyId), { operation: 'coupon.create', input }, deps);
  const archive = (input: unknown, ctx = keyCtx()) => submitChangeProposal(ctx, { operation: 'coupon.archive', input }, deps);
  const approve = async (id: string) => unwrap(await approveChangeProposal(ownerSession, { id }, deps));
  return { state, store, deps, propose, archive, approve };
};

type CouponOperation = 'coupon.create' | 'coupon.archive';

const proposeCouponOperation = async (h: ReturnType<typeof harness>, operation: CouponOperation): Promise<void> => {
  if (operation === 'coupon.create') {
    unwrap(await h.propose(PERCENT));
    return;
  }
  const { coupon } = liveCoupon('LIVE5');
  h.state.coupons.push(coupon);
  unwrap(await h.archive({ couponId: coupon.id }));
};

const COUPON_INPUTS: Record<CouponOperation, unknown> = { 'coupon.create': PERCENT, 'coupon.archive': { couponId: 'coupon-live-LIVE5' } };

const archiveWriting = (h: ReturnType<typeof harness>, write: CouponProposalRepository['archive']): void => {
  const writing = (scope: ChangeProposalTransactionScope): ChangeProposalTransactionScope => ({
    ...scope,
    repositories: { ...scope.repositories, coupons: { ...scope.repositories.coupons, archive: write } },
    savepoint: (operation) => scope.savepoint((nested) => operation(writing(nested))),
  });
  const transaction = h.deps.changeProposalTransaction;
  h.deps.changeProposalTransaction = { ...transaction, run: (tenantId, operation, options) => transaction.run(tenantId, (scope) => operation(writing(scope)), options) };
};

const readingScopeOnce = (h: ReturnType<typeof harness>, firstRead: (found: string[]) => string[]): number[] => {
  const reads: number[] = [];
  const counted = (scope: ChangeProposalTransactionScope, read: CouponProposalRepository['lockProducts']): ChangeProposalTransactionScope => ({
    ...scope,
    repositories: { ...scope.repositories, coupons: { ...scope.repositories.coupons, lockProducts: read } },
    savepoint: (operation) => scope.savepoint((nested) => operation(counted(nested, read))),
  });
  const reading = (scope: ChangeProposalTransactionScope): ChangeProposalTransactionScope => {
    let slot = -1;
    return counted(scope, async (tenantId, productIds) => {
      if (slot < 0) slot = reads.push(0) - 1;
      reads[slot] = (reads[slot] ?? 0) + 1;
      const found = await scope.repositories.coupons.lockProducts(tenantId, productIds);
      return reads[slot] === 1 ? firstRead(found) : [];
    });
  };
  const transaction = h.deps.changeProposalTransaction;
  h.deps.changeProposalTransaction = {
    ...transaction,
    run: (tenantId, operation, options) => transaction.run(tenantId, (scope) => operation(reading(scope)), options),
    dryRun: (tenantId, operation, options) => transaction.dryRun(tenantId, (scope) => operation(reading(scope)), options),
  };
  return reads;
};

const recordedRepository = <T extends object>(name: string, repository: T, calls: string[]): T => new Proxy(repository, {
  get: (target, property) => {
    const value: unknown = Reflect.get(target, property);
    if (typeof value !== 'function') return value;
    return (...args: unknown[]) => {
      calls.push(`${name}.${String(property)}`);
      const result: unknown = Reflect.apply(value, target, args);
      return result;
    };
  },
});

const recordingScope = (scope: ChangeProposalTransactionScope, calls: string[]): ChangeProposalTransactionScope => ({
  ...scope,
  repositories: new Proxy(scope.repositories, {
    get: (target, property) => {
      const repository: unknown = Reflect.get(target, property);
      return typeof repository === 'object' && repository !== null ? recordedRepository(String(property), repository, calls) : repository;
    },
  }),
  savepoint: (operation) => scope.savepoint((nested) => operation(recordingScope(nested, calls))),
});

const recordingTransactions = (h: ReturnType<typeof harness>): string[] => {
  const calls: string[] = [];
  const transaction = h.deps.changeProposalTransaction;
  h.deps.changeProposalTransaction = {
    ...transaction,
    run: (tenantId, operation, options) => transaction.run(tenantId, (scope) => operation(recordingScope(scope, calls)), options),
    dryRun: (tenantId, operation, options) => transaction.dryRun(tenantId, (scope) => operation(recordingScope(scope, calls)), options),
  };
  return calls;
};

const COUPON_IN_GROUP_NOTE = 'A coupon cannot be applied as part of a group; it must be proposed on its own';

const courseRename = (proposal: ChangeProposal): ChangeProposal => ({
  ...proposal, operation: 'course.update', input: { id: 'course-glaze', name: 'Glaze two' },
  target: { kind: 'course', id: 'course-glaze' }, effect: { name: { before: 'Glaze', after: 'Glaze two' } },
});

const lessonRename = (proposal: ChangeProposal): ChangeProposal => ({
  ...proposal, operation: 'lesson.update', input: { id: 'lesson-glaze', name: 'Glazing two' },
  target: { kind: 'lesson', id: 'lesson-glaze' }, effect: { name: { before: 'Glazing', after: 'Glazing two' } },
});

const groupHoldingCoupon = async (h: ReturnType<typeof harness>, rename = courseRename, operation: CouponOperation = 'coupon.create'): Promise<string> => {
  h.state.courses.push({
    id: 'course-glaze', tenantId: TENANT, name: 'Glaze', description: '', imageUrl: null, salesUrl: null, moduleOrder: [],
    publiclyVisible: false, archivedAt: null, legacyId: null, createdAt: '2026-01-01T00:00:00.000Z',
  });
  h.state.lessons.push({ id: 'lesson-glaze', tenantId: TENANT, name: 'Glazing', isPreview: false, contents: [], legacyId: null, createdAt: '2026-01-01T00:00:00.000Z' });
  const groupId = unwrap(await createChangeProposalGroup(keyCtx(), { title: 'Spring' }, h.deps)).id;
  await proposeCouponOperation(h, operation);
  const [coupon] = h.store.proposals;
  if (coupon === undefined) throw new Error('No stored coupon proposal');
  h.store.proposals.splice(0, 1, { ...rename(coupon), id: 'grouped-rename', groupId, groupPosition: 1 }, { ...coupon, groupId, groupPosition: 2 });
  return groupId;
};

const outerReadWithoutCoupon = (h: ReturnType<typeof harness>): void => {
  const groups = h.deps.changeProposalGroups;
  h.deps.changeProposalGroups = {
    ...groups,
    findById: async (tenantId, id) => {
      const found = await groups.findById(tenantId, id);
      return found === null ? null : { ...found, items: found.items.map((item) => isCouponProposalOperation(item.operation) ? courseRename(item) : item) };
    },
  };
};

const repositoriesReached = (calls: readonly string[]): string[] => [...new Set(calls.map((call) => call.split('.')[0] ?? ''))].sort();

describe('proposing a coupon', () => {
  it.each([
    ['a one-time percent coupon for every product', PERCENT, { code: 'SPRING10', currency: null, scope: { kind: 'all' }, recurringDuration: 'first_invoice' }],
    ['a one-time amount coupon for two products', AMOUNT, { currency: 'PLN', scope: { kind: 'products', productIds: ['product-bowl', 'product-mug'] } }],
    ['a first-invoice subscription coupon', FIRST_INVOICE, { appliesTo: 'recurring', maxRedemptions: 10, maxRedemptionsPerMember: 1 }],
    ['a coupon that stays on every renewal', FOREVER, { recurringDuration: 'forever', startsAt: '2026-04-01T00:00:00.000Z', endsAt: '2026-05-01T00:00:00.000Z' }],
  ])('stores %s with nothing live and creates it, with its created event, on approval', async (_label, input, row) => {
    const h = harness();

    const receipt = unwrap(await h.propose(input));

    expect(Object.keys(receipt).sort()).toEqual(RECEIPT_KEYS);
    expect(receipt).toMatchObject({ status: 'pending', operation: 'coupon.create', target: { kind: 'coupon', id: null } });
    expect(h.store.proposals[0]?.effect).toMatchObject({ exists: { before: false, after: true }, codeFree: { before: true, after: true } });
    expect(h.state.coupons).toEqual([]);
    expect(h.state.couponEvents).toEqual([]);

    const applied = await h.approve(receipt.id);

    expect(applied).toMatchObject({ status: 'applied' });
    expect(h.state.coupons).toEqual([expect.objectContaining({ ...row, id: applied.appliedResourceId, tenantId: TENANT, status: 'active', partnerLabel: null, stripeCouponId: null })]);
    expect(h.state.couponEvents).toEqual([expect.objectContaining({ couponId: applied.appliedResourceId, type: 'created' })]);
  });

  it('records the scope products as a kept fact only for a product scope', async () => {
    const h = harness();
    unwrap(await h.propose(PERCENT));
    unwrap(await h.propose(AMOUNT));
    expect(h.store.proposals.map((proposal) => Object.keys(proposal.effect).filter((field) => field === 'codeFree' || field === 'scopeProducts'))).toEqual([
      ['codeFree'],
      ['codeFree', 'scopeProducts'],
    ]);
    expect(h.store.proposals[1]?.effect['scopeProducts']).toEqual({ before: ['product-bowl', 'product-mug'], after: ['product-bowl', 'product-mug'] });
  });

  it.each([
    ['an end already past', { endsAt: '2026-03-01T09:00:00Z' }, 'Invalid coupon: the coupon would end before it could be used'],
    ['an end at the submission minute', { endsAt: '2026-03-01T10:00:00Z' }, 'Invalid coupon: the coupon would end before it could be used'],
    ['a start beyond 1830 days', { startsAt: '2031-03-06T10:01:00Z' }, 'Invalid coupon: an instant is more than 1830 days away'],
  ])('refuses %s at submission before the dry run, storing nothing', async (_label, window, message) => {
    const h = harness();
    expect(await h.propose({ ...PERCENT, ...window })).toMatchObject({ ok: false, error: { code: 'validation', message } });
    expect(h.store.proposals).toEqual([]);
  });

  it.each([
    ['taken in another case', 'Spring10'],
    ['taken as given', 'SPRING10'],
  ])('refuses a code %s at submission with one fixed message, storing nothing', async (_label, taken) => {
    const h = harness();
    const { coupon } = liveCoupon(taken);
    h.state.coupons.push(coupon);
    expect(await h.propose(PERCENT)).toEqual({ ok: false, error: expect.objectContaining({ code: 'validation', message: COUPON_PROPOSAL_CODE_TAKEN }) });
    expect(h.store.proposals).toEqual([]);
    expect(h.state.coupons).toEqual([coupon]);
  });

  it.each([
    ['a missing product', 'product-missing'],
    ['a product of another workspace', 'product-neighbour'],
  ])('answers %s in the scope as not found at submission', async (_label, id) => {
    const h = harness();
    expect(await h.propose({ ...AMOUNT, scope: { kind: 'products', productIds: ['product-mug', id] } }))
      .toMatchObject({ ok: false, error: { code: 'not_found', message: 'Product not found' } });
    expect(h.store.proposals).toEqual([]);
  });

  it.each([
    ['the code was taken after submission', (h: ReturnType<typeof harness>) => { h.state.coupons.push(liveCoupon('save-50').coupon); }, 1],
    ['a scope product was removed after submission', (h: ReturnType<typeof harness>) => { h.state.products = h.state.products.filter((row) => row.id !== 'product-bowl'); }, 0],
  ])('closes the proposal as stale when %s, creating no coupon and no event', async (_label, change, coupons) => {
    const h = harness();
    const receipt = unwrap(await h.propose(AMOUNT));
    change(h);

    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale', appliedResourceId: null });
    expect(h.state.coupons).toHaveLength(coupons);
    expect(h.state.couponEvents).toEqual([]);
  });

  it.each([
    ['all of them', (found: string[]) => found, { status: 'pending' }],
    ['one of them', (found: string[]) => found.slice(1), { ok: false, error: { code: 'not_found', message: 'Product not found' } }],
  ])('reads the scope products once per transaction when the first read finds %s', async (_label, firstRead, submitted) => {
    const h = harness();
    const reads = readingScopeOnce(h, firstRead);

    const result = await h.propose(AMOUNT);

    expect(result.ok ? result.value : result).toMatchObject(submitted);
    expect(reads).toEqual([1]);
    if (!result.ok) return;
    const scope = h.store.proposals[0]?.effect['scope'];
    const kept = h.store.proposals[0]?.effect['scopeProducts'];
    expect(kept).toEqual({ before: ['product-bowl', 'product-mug'], after: ['product-bowl', 'product-mug'] });
    expect(scope).toEqual({ before: null, after: { kind: 'products', productIds: ['product-bowl', 'product-mug'] } });
    expect(await h.approve(result.value.id)).toMatchObject({ status: 'applied' });
    expect(reads).toEqual([1, 1]);
  });
});

describe('proposing to archive a coupon', () => {
  const ARCHIVE_UNCHANGED = 'Invalid coupon archive: it would change nothing the owner can see';
  const MINIMAL_SCOPES: ShopManagementScope[] = ['shop:catalog:read', 'shop:coupons:read', 'shop:coupons:write'];

  const withLiveCoupons = () => {
    const h = harness();
    const target = { ...liveCoupon('SPRING10').coupon, stripeCouponId: 'stripe-coupon-1', stripePromotionCodeId: 'stripe-promo-1' };
    const neighbour = { ...liveCoupon('SPRING10').coupon, id: 'coupon-neighbour', tenantId: NEIGHBOUR };
    h.state.coupons.push(target, neighbour);
    return { h, target, neighbour };
  };

  it('stores the archive with nothing live and on approval changes only the status, with one archived event', async () => {
    const { h, target, neighbour } = withLiveCoupons();

    const receipt = unwrap(await h.archive({ couponId: target.id }, keyCtx(KEY_ID, MINIMAL_SCOPES)));

    expect(Object.keys(receipt).sort()).toEqual(RECEIPT_KEYS);
    expect(receipt).toMatchObject({ status: 'pending', operation: 'coupon.archive', target: { kind: 'coupon', id: target.id } });
    expect(h.store.proposals[0]?.effect).toEqual({
      status: { before: 'active', after: 'archived' },
      code: { before: 'SPRING10', after: 'SPRING10' },
      appliesTo: { before: 'one_time', after: 'one_time' },
      recurringDuration: { before: 'first_invoice', after: 'first_invoice' },
    });
    expect(h.state.coupons).toEqual([target, neighbour]);
    expect(h.state.couponEvents).toEqual([]);

    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied', appliedResourceId: target.id });
    expect(h.state.coupons).toEqual([{ ...target, status: 'archived' }, neighbour]);
    expect(h.state.couponEvents).toEqual([{ id: expect.any(String), tenantId: TENANT, couponId: target.id, type: 'archived', occurredAt: NOW }]);
  });

  it.each([
    ['a missing coupon', { couponId: 'coupon-missing' }, { code: 'not_found', message: 'Coupon not found' }],
    ['a coupon of another workspace', { couponId: 'coupon-neighbour' }, { code: 'not_found', message: 'Coupon not found' }],
    ['an archived coupon', { couponId: 'coupon-archived' }, { code: 'validation', message: ARCHIVE_UNCHANGED }],
    ['an input with another field', { couponId: 'coupon-live-SPRING10', note: 'x' }, { code: 'validation', message: 'Invalid coupon archive' }],
  ])('refuses %s at submission, storing and changing nothing', async (_label, input, error) => {
    const { h } = withLiveCoupons();
    h.state.coupons.push({ ...liveCoupon('OLD').coupon, id: 'coupon-archived', status: 'archived' });
    const before = structuredClone(h.state.coupons);

    expect(await h.archive(input)).toMatchObject({ ok: false, error });
    expect(h.store.proposals).toEqual([]);
    expect(h.state.coupons).toEqual(before);
    expect(h.state.couponEvents).toEqual([]);
  });

  it.each([
    ['staff archived it', (row: { status: string }) => { row.status = 'archived'; }],
    ['its purchase kinds differ', (row: { appliesTo: string }) => { row.appliesTo = 'both'; }],
    ['its subscription duration differs', (row: { recurringDuration: string }) => { row.recurringDuration = 'forever'; }],
    ['its code differs', (row: { code: string }) => { row.code = 'SPRING11'; }],
  ])('closes the archive as stale when %s after submission, writing nothing', async (_label, change) => {
    const { h, target } = withLiveCoupons();
    const receipt = unwrap(await h.archive({ couponId: target.id }));
    const row = h.state.coupons.find((coupon) => coupon.tenantId === TENANT && coupon.id === target.id);
    if (row === undefined) throw new Error('No live coupon');
    change(row);
    const before = structuredClone(h.state.coupons);

    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale', appliedResourceId: null });
    expect(h.state.coupons).toEqual(before);
    expect(h.state.couponEvents).toEqual([]);
  });

  it('closes the archive as stale when the coupon is gone at approval', async () => {
    const { h, target, neighbour } = withLiveCoupons();
    const receipt = unwrap(await h.archive({ couponId: target.id }));
    h.state.coupons = [neighbour];

    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale', appliedResourceId: null });
    expect(h.state.coupons).toEqual([neighbour]);
    expect(h.state.couponEvents).toEqual([]);
  });

  it('closes the archive as stale whenever the archive write changes no row, whatever the effect compares to', async () => {
    const { h, target, neighbour } = withLiveCoupons();
    const receipt = unwrap(await h.archive({ couponId: target.id }));
    archiveWriting(h, async () => null);

    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale', appliedResourceId: null });
    expect(h.state.coupons).toEqual([target, neighbour]);
    expect(h.state.couponEvents).toEqual([]);
  });
});

describe('the pending coupon proposals of one key', () => {
  const fill = (h: ReturnType<typeof harness>, template: ChangeProposal, label: string, count: number, overrides: Partial<ChangeProposal> = {}) => {
    for (let index = 0; index < count; index += 1) h.store.seed({ ...template, ...overrides, id: `${label}-${String(index)}` });
  };

  it('refuses the proposal past the cap before reading the coupon to archive, and counts only unexpired pending coupon proposals of that key', async () => {
    const h = harness();
    unwrap(await h.propose(PERCENT));
    const [template] = h.store.proposals;
    if (template === undefined) throw new Error('No stored proposal');
    fill(h, template, 'pending', CHANGE_PROPOSAL_LIMITS.pendingCouponsPerKey - 2);
    fill(h, template, 'rejected', 3, { status: 'rejected', decidedAt: NOW, decidedByUserId: OWNER });
    fill(h, template, 'expired', 3, { expiresAt: '2026-03-01T09:00:00.000Z' });
    fill(h, template, 'other-operation', 3, { operation: 'product.update' });

    expect(unwrap(await h.propose({ ...PERCENT, code: 'LAST-ONE' }))).toMatchObject({ status: 'pending' });
    expect(await h.propose({ ...PERCENT, code: 'ONE-TOO-MANY' })).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { changeProposalCap: 'key_coupons' } },
    });
    h.state.coupons.push(liveCoupon('LIVE5').coupon);
    expect(await h.archive({ couponId: 'coupon-live-LIVE5' })).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { changeProposalCap: 'key_coupons' } },
    });
    expect(await h.archive({ couponId: 'coupon-missing' })).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { changeProposalCap: 'key_coupons' } },
    });
    expect(unwrap(await h.propose({ ...PERCENT, code: 'OTHER-KEY' }, OTHER_KEY_ID))).toMatchObject({ status: 'pending' });
  });
});

describe.each(['coupon.create', 'coupon.archive'] as const)('a %s proposal and a group', (operation) => {
  it('refuses a coupon proposal sent into a group before reading its input, storing nothing', async () => {
    const h = harness();
    const groupId = unwrap(await createChangeProposalGroup(keyCtx(), { title: 'Spring' }, h.deps)).id;
    for (const input of [COUPON_INPUTS[operation], { note: 'not a coupon' }]) {
      expect(await submitGroupedChangeProposal(keyCtx(), { groupId, operation, input }, h.deps)).toEqual({ ok: false, error: changeProposalCouponGroupRefusal() });
    }
    expect(h.store.proposals).toEqual([]);
  });

  it('refuses a coupon item at the group repository under the group lock', async () => {
    const h = harness();
    const groupId = unwrap(await createChangeProposalGroup(keyCtx(), { title: 'Spring' }, h.deps)).id;
    await proposeCouponOperation(h, operation);
    const [stored] = h.store.proposals;
    if (stored === undefined) throw new Error('No stored proposal');
    const event = { id: 'event-join', actorUserId: null, apiKeyId: KEY_ID, note: null, at: NOW };
    expect(await h.store.groups.addItem(TENANT, { ...stored, id: 'grouped-coupon', groupId, groupPosition: 1 }, event, { nowIso: () => NOW }))
      .toEqual({ kind: 'coupon_in_group' });
    expect(h.store.proposals.map((proposal) => proposal.id)).toEqual([stored.id]);
  });

  it.each([
    ['a group alone', true, null],
    ['a position alone', false, 1],
    ['a group and a position', true, 1],
  ])('refuses a coupon proposal carrying %s at the single-proposal store, writing no proposal and no event', async (_label, withGroup, groupPosition) => {
    const h = harness();
    const groupId = unwrap(await createChangeProposalGroup(keyCtx(), { title: 'Spring' }, h.deps)).id;
    await proposeCouponOperation(h, operation);
    const [stored] = h.store.proposals;
    if (stored === undefined) throw new Error('No stored proposal');
    const proposalsBefore = structuredClone(h.store.proposals);
    const eventsBefore = structuredClone(h.store.eventRows);
    const event = { id: 'event-grouped', actorUserId: null, apiKeyId: KEY_ID, note: null, at: NOW };
    expect(await h.store.repository.create(TENANT, { ...stored, id: 'grouped-coupon', groupId: withGroup ? groupId : null, groupPosition }, event, NOW))
      .toEqual({ kind: 'coupon_in_group' });
    expect(h.store.proposals).toEqual(proposalsBefore);
    expect(h.store.eventRows).toEqual(eventsBefore);
  });

  it.each([
    ['as the outer read shows it', (): void => undefined, courseRename, 'course.update'],
    ['when the outer read showed an eligible group and only the read under the transaction finds the coupon', outerReadWithoutCoupon, courseRename, 'course.update'],
    ['after a lesson rename item', (): void => undefined, lessonRename, 'lesson.update'],
  ])('never applies a coupon item found in a group and closes the group as stale with its note before any target lock or earlier item, %s', async (_label, outerRead, rename, renameOperation) => {
    const h = harness();
    const groupId = await groupHoldingCoupon(h, rename, operation);
    const shown = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps));
    outerRead(h);
    const calls = recordingTransactions(h);

    const decided = unwrap(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: shown.items.map((item) => item.id) }, h.deps));

    expect(decided).toMatchObject({ status: 'stale', items: [{ id: 'grouped-rename', operation: renameOperation, status: 'stale' }, { operation, status: 'stale' }] });
    expect(decided.items[1]?.events.at(-1)).toMatchObject({ kind: 'stale', note: COUPON_IN_GROUP_NOTE });
    expect(calls).not.toEqual([]);
    expect(repositoriesReached(calls)).toEqual(['changeProposalGroups']);
    expect(h.state.coupons.map((coupon) => coupon.status)).toEqual(operation === 'coupon.create' ? [] : ['active']);
    expect([...h.state.courses, ...h.state.lessons].map((row) => row.name)).toEqual(['Glaze', 'Glazing']);
  });

  it.each([
    ['the outer read shows the coupon', (): void => undefined, 0],
    ['only the read under the transaction finds the coupon', outerReadWithoutCoupon, 1],
  ])('reads the staged file of another item of a group holding a coupon before the transaction only when %s', async (_label, outerRead, stagedReads) => {
    const h = harness();
    const groupId = await groupHoldingCoupon(h, courseRename, operation);
    const [course] = h.store.proposals;
    if (course === undefined) throw new Error('No stored course rename');
    h.store.proposals.push({
      ...course, id: 'grouped-download', operation: 'download.add', input: { productId: 'product-bowl', stagedFileId: 'staged-1' },
      target: { kind: 'product', id: 'product-bowl' }, effect: {}, groupPosition: 3,
    });
    const shown = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps));
    outerRead(h);
    const findStaged = vi.fn(h.deps.keyDownloadFiles.findStaged);
    h.deps.keyDownloadFiles = { ...h.deps.keyDownloadFiles, findStaged };

    const decided = unwrap(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: shown.items.map((item) => item.id) }, h.deps));

    expect(decided.items.map((item) => item.status)).toEqual(['stale', 'stale', 'stale']);
    expect(decided.items[1]?.events.at(-1)).toMatchObject({ kind: 'stale', note: COUPON_IN_GROUP_NOTE });
    expect(findStaged).toHaveBeenCalledTimes(stagedReads);
    expect(h.state.coupons.map((coupon) => coupon.status)).toEqual(operation === 'coupon.create' ? [] : ['active']);
  });

  it('refuses a key adding to a group that holds a coupon item before any target lock or earlier item', async () => {
    const h = harness();
    const groupId = await groupHoldingCoupon(h, courseRename, operation);
    const calls = recordingTransactions(h);
    const before = structuredClone(h.store.proposals);

    const added = await submitGroupedChangeProposal(keyCtx(), { groupId, operation: 'product.update', input: { id: 'product-bowl', title: 'Big bowl' } }, h.deps);

    expect(added).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(added.ok ? '' : added.error.message).toContain('Item 2 of this group cannot be applied');
    expect(calls).toEqual([]);
    expect(h.store.proposals).toEqual(before);
    expect(h.state.products.map((row) => row.title)).toEqual(h.state.products.map((row) => row.id));
  });
});
