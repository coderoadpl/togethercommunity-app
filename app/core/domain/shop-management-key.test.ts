import { describe, expect, it } from 'vitest';

import { capabilitiesForPrincipal } from './authorization.js';
import { changeProposalSubmitCapability } from './change-proposal.js';
import {
  createShopManagementKeyInputSchema,
  isKnownShopManagementScope,
  issuableShopManagementKeySchema,
  SHOP_COUPONS_READ_DISCLOSURE,
  SHOP_COUPONS_WRITE_DISCLOSURE,
  SHOP_COURSES_READ_DISCLOSURE,
  SHOP_COURSES_WRITE_DISCLOSURE,
  SHOP_MANAGEMENT_SCOPES_REFUSED_IN_DIRECT_MODE,
  SHOP_MANAGEMENT_SCOPES_REFUSED_IN_PROPOSE_MODE,
  shopManagementCapabilities,
  shopManagementKeySchema,
  shopManagementScopeSchema,
  toShopManagementKeyPublic,
} from './shop-management-key.js';

const EXPIRY = '2026-06-08T00:00:00.000Z';

describe('createShopManagementKeyInputSchema', () => {
  it('accepts explicit shop scopes and an expiry', () => {
    expect(createShopManagementKeyInputSchema.safeParse({
      name: 'Shop backend', scopes: ['shop:catalog:read'], expiresAt: EXPIRY,
    }).success).toBe(true);
  });

  it.each([
    ['no scopes', { expiresAt: EXPIRY }],
    ['an empty scope list', { scopes: [], expiresAt: EXPIRY }],
    ['no expiry', { scopes: ['shop:catalog:read'] }],
    ['a null expiry', { scopes: ['shop:catalog:read'], expiresAt: null }],
    ['a legacy scope', { scopes: ['shop:catalog:read', 'transactional'], expiresAt: EXPIRY }],
    ['an import scope', { scopes: ['shop:catalog:read', 'import:users'], expiresAt: EXPIRY }],
    ['only a report scope', { scopes: ['report:read'], expiresAt: EXPIRY }],
    ['a key kind field', { kind: 'shop_management', scopes: ['shop:catalog:read'], expiresAt: EXPIRY }],
  ])('rejects %s', (_label, input) => {
    expect(createShopManagementKeyInputSchema.safeParse({ name: 'Shop backend', ...input }).success).toBe(false);
  });

  it('creates a direct-mode key unless the owner chooses propose mode', () => {
    const parsed = createShopManagementKeyInputSchema.parse({ name: 'Shop backend', scopes: ['shop:catalog:write'], expiresAt: EXPIRY });
    expect(parsed.mode).toBe('direct');
    expect(createShopManagementKeyInputSchema.parse({
      name: 'Shop backend', scopes: ['shop:catalog:read', 'shop:catalog:write'], expiresAt: EXPIRY, mode: 'propose',
    }).mode).toBe('propose');
  });

  it('rejects an unknown mode', () => {
    expect(createShopManagementKeyInputSchema.safeParse({
      name: 'Shop backend', scopes: ['shop:catalog:read'], expiresAt: EXPIRY, mode: 'review',
    }).success).toBe(false);
  });

  it.each(SHOP_MANAGEMENT_SCOPES_REFUSED_IN_PROPOSE_MODE)('refuses %s for a propose-mode key', (scope) => {
    const parsed = createShopManagementKeyInputSchema.safeParse({
      name: 'Shop backend', scopes: ['shop:catalog:read', scope], expiresAt: EXPIRY, mode: 'propose',
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([['scopes', 1]]);
  });

  it.each([
    ['shop:catalog:write', 'shop:catalog:read'],
    ['shop:settings:write', 'shop:settings:read'],
  ] as const)('refuses %s on a propose-mode key without %s', (writeScope, readScope) => {
    const parsed = createShopManagementKeyInputSchema.safeParse({
      name: 'Shop backend', scopes: ['shop:orders:read', writeScope], expiresAt: EXPIRY, mode: 'propose',
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map(({ path, message }) => [path, message])).toEqual([
      [['scopes', 1], `${writeScope} on a propose-mode key needs ${readScope} as well`],
    ]);
    expect(createShopManagementKeyInputSchema.safeParse({
      name: 'Shop backend', scopes: [writeScope, readScope], expiresAt: EXPIRY, mode: 'propose',
    }).success).toBe(true);
    expect(createShopManagementKeyInputSchema.safeParse({
      name: 'Shop backend', scopes: [writeScope], expiresAt: EXPIRY, mode: 'direct',
    }).success).toBe(true);
  });

  it('grants shop:integrations:write alone to a propose-mode key and needs no read scope for it', () => {
    expect(createShopManagementKeyInputSchema.safeParse({
      name: 'Sender agent', scopes: ['shop:integrations:write'], expiresAt: EXPIRY, mode: 'propose',
    }).success).toBe(true);
    expect(createShopManagementKeyInputSchema.safeParse({
      name: 'Sender agent', scopes: ['shop:catalog:read', 'shop:catalog:write', 'shop:settings:read', 'shop:settings:write', 'shop:integrations:write'], expiresAt: EXPIRY, mode: 'propose',
    }).success).toBe(true);
  });

  it('refuses shop:integrations:read together with shop:integrations:write on a propose-mode key, in either order', () => {
    for (const scopes of [['shop:integrations:read', 'shop:integrations:write'], ['shop:integrations:write', 'shop:integrations:read']] as const) {
      const parsed = createShopManagementKeyInputSchema.safeParse({ name: 'Sender agent', scopes, expiresAt: EXPIRY, mode: 'propose' });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map(({ path }) => path)).toEqual([['scopes', scopes.indexOf('shop:integrations:write')]]);
      expect(parsed.error?.issues[0]?.message).toContain('cannot be granted together to a propose-mode key');
    }
    expect(createShopManagementKeyInputSchema.safeParse({
      name: 'Reader', scopes: ['shop:integrations:read'], expiresAt: EXPIRY, mode: 'propose',
    }).success).toBe(true);
    expect(createShopManagementKeyInputSchema.safeParse({
      name: 'Provisioner', scopes: ['shop:integrations:read', 'shop:integrations:write'], expiresAt: EXPIRY, mode: 'direct',
    }).success).toBe(true);
  });

  it.each(SHOP_MANAGEMENT_SCOPES_REFUSED_IN_PROPOSE_MODE)('still grants %s to a direct-mode key', (scope) => {
    expect(createShopManagementKeyInputSchema.safeParse({
      name: 'Shop backend', scopes: [scope], expiresAt: EXPIRY, mode: 'direct',
    }).success).toBe(true);
  });
});

describe('shopManagementKeySchema', () => {
  const stored = {
    id: 'k', tenantId: 't', name: 'n', keyHash: 'h', scopes: ['shop:orders:read'], mode: 'direct', issuedByUserId: 'owner',
    createdAt: EXPIRY, expiresAt: EXPIRY, revokedAt: null,
  };

  it('parses a stored key with an issuer, an expiry and shop scopes', () => {
    expect(shopManagementKeySchema.safeParse(stored).success).toBe(true);
  });

  it.each([
    ['no issuer', { issuedByUserId: null }],
    ['no expiry', { expiresAt: null }],
    ['no scopes', { scopes: null }],
    ['an empty scope list', { scopes: [] }],
    ['an empty scope', { scopes: [''] }],
    ['no mode', { mode: undefined }],
    ['an unknown mode', { mode: 'review' }],
  ])('rejects a stored key with %s', (_label, overrides) => {
    expect(shopManagementKeySchema.safeParse({ ...stored, ...overrides }).success).toBe(false);
  });

  it('reads and issues a purchase-smoke key only with no scopes', () => {
    const purchaseSmoke = { ...stored, purpose: 'purchase-smoke', scopes: [] };
    expect(shopManagementKeySchema.safeParse(purchaseSmoke).success).toBe(true);
    expect(issuableShopManagementKeySchema.safeParse(purchaseSmoke).success).toBe(true);
    for (const scopes of [['shop:orders:read'], ['shop:courses:write']]) {
      expect(shopManagementKeySchema.safeParse({ ...purchaseSmoke, scopes }).success).toBe(false);
      expect(issuableShopManagementKeySchema.safeParse({ ...purchaseSmoke, scopes }).success).toBe(false);
    }
    expect(issuableShopManagementKeySchema.safeParse({ ...stored, scopes: [] }).success).toBe(false);
  });

  it('reads a scope this release does not know as stored, and never issues one', () => {
    const later = shopManagementKeySchema.parse({ ...stored, scopes: ['shop:orders:read', 'shop:spaces:write', 'marketing'] });
    expect(later.scopes).toEqual(['shop:orders:read', 'shop:spaces:write', 'marketing']);
    expect(toShopManagementKeyPublic(later).scopes).toEqual(['shop:orders:read', 'shop:spaces:write', 'marketing']);
    expect(isKnownShopManagementScope('shop:spaces:write')).toBe(false);
    expect(isKnownShopManagementScope('shop:orders:read')).toBe(true);
    expect(issuableShopManagementKeySchema.safeParse(later).success).toBe(false);
    expect(issuableShopManagementKeySchema.safeParse({ ...stored, scopes: ['marketing'] }).success).toBe(false);
    expect(issuableShopManagementKeySchema.safeParse(stored).success).toBe(true);
    expect(createShopManagementKeyInputSchema.safeParse({ name: 'Later', scopes: ['shop:spaces:write'], expiresAt: EXPIRY }).success).toBe(false);
  });

  it('publishes the mode without the key hash', () => {
    const key = shopManagementKeySchema.parse({ ...stored, mode: 'propose' });
    expect(toShopManagementKeyPublic(key)).toEqual({
      id: 'k', tenantId: 't', name: 'n', scopes: ['shop:orders:read'], mode: 'propose', issuedByUserId: 'owner',
      createdAt: EXPIRY, expiresAt: EXPIRY, revokedAt: null,
    });
  });
});

describe('shop management capabilities', () => {
  it('maps each shop scope to the existing capabilities', () => {
    const shop = (scope: (typeof shopManagementScopeSchema.options)[number]) => shopManagementCapabilities([scope], 'direct');

    expect(shop('shop:catalog:read')).toEqual(['product:read', 'product:price:read']);
    expect(shop('shop:catalog:write')).toEqual(['product:write', 'product:price:write', 'product:publish']);
    expect(shop('shop:orders:read')).toEqual(['order:read', 'order:export']);
    expect(shop('shop:fulfilment:write')).toEqual(['order:write']);
    expect(shop('shop:settings:read')).toEqual(['tenant:settings:read']);
    expect(shop('shop:settings:write')).toEqual(['tenant:settings:write']);
    expect(shop('shop:integrations:read')).toEqual(['tenant:secret:read']);
    expect(shop('shop:integrations:write')).toEqual(['tenant:secret:write']);
    expect(shop('shop:courses:read')).toEqual(['course:catalog:read']);
    expect(shop('shop:courses:write')).toEqual([]);
  });

  it('never grants the staff course capabilities through any shop scope', () => {
    for (const mode of ['direct', 'propose'] as const) {
      const all = shopManagementCapabilities([...shopManagementScopeSchema.options], mode);
      expect(all.filter((capability) => capability.startsWith('course:') && capability !== 'course:catalog:read')).toEqual([]);
    }
  });

  it('never grants key administration through any shop scope', () => {
    for (const mode of ['direct', 'propose'] as const) {
      const all = shopManagementCapabilities([...shopManagementScopeSchema.options], mode);
      expect(all).not.toContain('api-key:write');
      expect(all).not.toContain('api-key:read');
      expect(all).not.toContain('proposal:read');
      expect(all).not.toContain('proposal:decide');
    }
  });

  it('never grants a proposal capability to a direct-mode key', () => {
    expect(shopManagementCapabilities([...shopManagementScopeSchema.options], 'direct')
      .filter((capability) => capability.startsWith('proposal:'))).toEqual([]);
  });
});

describe('propose-mode shop management capabilities', () => {
  const shop = (scope: (typeof shopManagementScopeSchema.options)[number]) => shopManagementCapabilities([scope], 'propose');
  const readScopes = shopManagementScopeSchema.options.filter((scope) => scope.endsWith(':read'));
  const writeScopes = shopManagementScopeSchema.options.filter((scope) => scope.endsWith(':write'));
  const directWriteCapabilities = shopManagementCapabilities(writeScopes, 'direct');

  it('keeps the read capabilities of every read scope', () => {
    for (const scope of readScopes) {
      expect(shop(scope)).toEqual([...shopManagementCapabilities([scope], 'direct'), 'proposal:own:manage']);
    }
  });

  it('turns the catalog and settings write scopes into proposal submission and image upload for proposals only', () => {
    expect(shop('shop:catalog:write')).toEqual(['proposal:submit:catalog', 'proposal:asset:upload', 'proposal:own:manage']);
    expect(shop('shop:settings:write')).toEqual(['proposal:submit:settings', 'proposal:asset:upload', 'proposal:own:manage']);
    expect(shop('shop:fulfilment:write')).toEqual(['proposal:own:manage']);
  });

  it('turns the integrations write scope into the integration proposal and its narrow read, never a secret capability', () => {
    const capabilities = shop('shop:integrations:write');
    expect(capabilities).toEqual(['proposal:submit:integrations', 'integration:settings:read', 'proposal:own:manage']);
    expect(capabilities).not.toContain('tenant:secret:read');
    expect(capabilities).not.toContain('tenant:secret:write');
    expect(capabilities).not.toContain('proposal:asset:upload');
    expect(shop('shop:integrations:read')).toEqual(['tenant:secret:read', 'proposal:own:manage']);
    expect(shopManagementCapabilities(['shop:integrations:write'], 'direct')).toEqual(['tenant:secret:write']);
  });

  it('grants the course structure read in propose mode as in direct mode', () => {
    expect(shop('shop:courses:read')).toEqual(['course:catalog:read', 'proposal:own:manage']);
  });

  it('holds no live write capability for any combination of scopes', () => {
    const all = shopManagementCapabilities([...shopManagementScopeSchema.options], 'propose');
    expect(directWriteCapabilities.length).toBeGreaterThan(0);
    expect(all.filter((capability) => directWriteCapabilities.includes(capability))).toEqual([]);
  });

  it('grants only the management of its own proposals to a key whose scopes map to nothing', () => {
    expect(shopManagementCapabilities(['shop:fulfilment:write'], 'propose')).toEqual(['proposal:own:manage']);
  });

  it('maps only to capabilities the owner holds, so the owner intersection keeps them', () => {
    const owner = capabilitiesForPrincipal('owner');
    const all = shopManagementCapabilities([...shopManagementScopeSchema.options], 'propose');
    expect(all.filter((capability) => !owner.includes(capability))).toEqual([]);
  });
});

describe('the course structure read scope', () => {
  it.each(['direct', 'propose'] as const)('is issued to a %s-mode key alone and beside other scopes', (mode) => {
    for (const scopes of [['shop:courses:read'], ['shop:catalog:read', 'shop:catalog:write', 'shop:courses:read']]) {
      const parsed = createShopManagementKeyInputSchema.safeParse({ name: 'Courses', scopes, expiresAt: EXPIRY, mode });
      expect(parsed.success, scopes.join(',')).toBe(true);
    }
    expect(isKnownShopManagementScope('shop:courses:read')).toBe(true);
  });

  it('states what it shows and what it never shows', () => {
    expect(SHOP_COURSES_READ_DISCLOSURE).toContain('every course, module and lesson of this workspace');
    expect(SHOP_COURSES_READ_DISCLOSURE).toContain('unpublished, unattached and archived');
    expect(SHOP_COURSES_READ_DISCLOSURE).toContain('paid courses');
    expect(SHOP_COURSES_READ_DISCLOSURE).toContain('which block types each lesson holds');
    expect(SHOP_COURSES_READ_DISCLOSURE).toContain('how many ready attachments it has');
    expect(SHOP_COURSES_READ_DISCLOSURE).toContain('names and titles are shown exactly as written');
    expect(SHOP_COURSES_READ_DISCLOSURE).toContain('no field for lesson content, course descriptions or addresses and none about members or buyers');
    expect(SHOP_COURSES_READ_DISCLOSURE).not.toContain('no addresses');
  });
});

describe('the course write scope', () => {
  const create = (scopes: string[], mode: 'direct' | 'propose' | undefined) =>
    createShopManagementKeyInputSchema.safeParse({ name: 'Courses', scopes, expiresAt: EXPIRY, ...(mode === undefined ? {} : { mode }) });

  it('is refused for a direct-mode key, the default mode included, alone and beside its read scope', () => {
    expect(SHOP_MANAGEMENT_SCOPES_REFUSED_IN_DIRECT_MODE).toEqual(['shop:courses:write', 'shop:coupons:write']);
    for (const mode of ['direct', undefined] as const) {
      for (const scopes of [['shop:courses:write'], ['shop:courses:read', 'shop:courses:write'], ['shop:catalog:read', 'shop:courses:read', 'shop:courses:write']]) {
        const parsed = create(scopes, mode);
        expect(parsed.success, `${String(mode)} ${scopes.join(',')}`).toBe(false);
        expect(parsed.error?.issues.map((issue) => issue.message)).toEqual(['shop:courses:write cannot be granted to a direct-mode key']);
      }
    }
  });

  it('needs the course read scope on a propose-mode key', () => {
    const alone = create(['shop:courses:write'], 'propose');
    expect(alone.success).toBe(false);
    expect(alone.error?.issues.map((issue) => issue.message)).toEqual(['shop:courses:write on a propose-mode key needs shop:courses:read as well']);
    expect(create(['shop:catalog:read', 'shop:courses:write'], 'propose').success).toBe(false);
    expect(create(['shop:courses:read', 'shop:courses:write'], 'propose').success).toBe(true);
    expect(create(['shop:catalog:read', 'shop:catalog:write', 'shop:courses:read', 'shop:courses:write'], 'propose').success).toBe(true);
  });

  it('grants nothing in direct mode and only course proposals in propose mode', () => {
    expect(shopManagementCapabilities(['shop:courses:write'], 'direct')).toEqual([]);
    expect(shopManagementCapabilities(['shop:courses:write'], 'propose')).toEqual(['proposal:submit:courses', 'proposal:own:manage']);
    expect(shopManagementCapabilities(['shop:courses:read', 'shop:courses:write'], 'propose'))
      .toEqual(['course:catalog:read', 'proposal:submit:courses', 'proposal:own:manage']);
    expect(shopManagementCapabilities(['shop:courses:read', 'shop:courses:write'], 'direct')).toEqual(['course:catalog:read']);
    expect(capabilitiesForPrincipal('owner')).toContain('proposal:submit:courses');
    for (const principal of ['admin', 'member'] as const) expect(capabilitiesForPrincipal(principal)).not.toContain('proposal:submit:courses');
  });

  it('states what a key with it can propose', () => {
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('propose a new course by its name');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('that also holds shop:courses:read');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('created private, not archived and without modules or lessons, and is not on the public course list');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('a signed-in member of this workspace who has its id can read its name');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).not.toMatch(/nobody/u);
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('a new name for an existing course of this workspace, archived ones included');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('Nothing changes until the owner approves');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('propose making a course public or private, a new sales address for a course or its removal, and archiving or restoring a course');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('keys issued with this scope before this release can propose all of these too');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('new lessons, by name and without content, and, in a group, new modules that place lessons proposed earlier in the same group in a course proposed earlier in the same group');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('cannot be granted to a direct-mode key');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('a new name for a lesson or a new title or prefix for a module, or the removal of its prefix');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('carries the key\'s own input, the status, a generic failure code and the note the owner writes when rejecting it');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('the key learns that the lesson or module id exists in this workspace, whether a proposed value equals the stored one and, through the size refusal, that the stored effect of the rename is over the size cap; that effect records the earlier and the new values and, for a module, also the title or prefix the rename keeps');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('can learn from the refusal of a group that a product access list names the lesson or module. When a rename follows a product item, that list is the one recorded in the earlier item, the list it proposes or the one it replaces or deletes, and can differ from the product\'s current list when staff changed it since. When a product item follows a rename, that list is the one the item would set, or the one it would replace or delete as read when it is submitted, and nothing of the refused item is stored. The key\'s shop:catalog:read scope returns the current list.');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).not.toMatch(/very large/u);
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('propose the whole content of a lesson: new text, link and embedded video blocks it writes, and blocks of the current content it keeps by their position; keys issued with this scope before this release can propose this too. It cannot read lesson content, and its refusals tell it whether the current content of a lesson is larger than 512 KiB.');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('It can also propose a lesson\'s duration, up to 1,440 minutes, or its removal, and whether a lesson is a free preview lesson; keys issued with this scope before this release can propose these too. A preview proposal is refused when no publicly visible course contains the lesson, which the course reads already tell the key.');
    expect(SHOP_COURSES_WRITE_DISCLOSURE).toContain('It can also propose a course\'s description as plain text of at most 5,000 characters, or its removal; keys issued with this scope before this release can propose this too. It cannot read course descriptions, and a description proposal equal to the stored description is refused, so the refusal tells the key whether the stored description is the one it proposed.');
  });
});

describe('the coupon scopes', () => {
  const create = (scopes: string[], mode: 'direct' | 'propose' | undefined) =>
    createShopManagementKeyInputSchema.safeParse({ name: 'Coupons', scopes, expiresAt: EXPIRY, ...(mode === undefined ? {} : { mode }) });
  const messages = (scopes: string[], mode: 'direct' | 'propose' | undefined) => create(scopes, mode).error?.issues.map((issue) => issue.message) ?? [];
  const FULL = ['shop:catalog:read', 'shop:coupons:read', 'shop:coupons:write'];

  it.each(['direct', 'propose'] as const)('issues the read scope to a %s-mode key, granting only the key coupon read', (mode) => {
    expect(create(['shop:coupons:read'], mode).success).toBe(true);
    expect(shopManagementCapabilities(['shop:coupons:read'], 'direct')).toEqual(['coupon:catalog:read']);
    expect(shopManagementCapabilities(['shop:coupons:read'], mode)).not.toContain('coupon:read');
  });

  it('refuses the write scope on a direct-mode key, the default mode included', () => {
    for (const mode of ['direct', undefined] as const) {
      expect(messages(FULL, mode)).toEqual(['shop:coupons:write cannot be granted to a direct-mode key']);
    }
  });

  it.each([
    [['shop:coupons:write'], ['shop:coupons:write on a propose-mode key needs shop:coupons:read as well', 'shop:coupons:write on a propose-mode key needs shop:catalog:read as well']],
    [['shop:catalog:read', 'shop:coupons:write'], ['shop:coupons:write on a propose-mode key needs shop:coupons:read as well']],
    [['shop:coupons:read', 'shop:coupons:write'], ['shop:coupons:write on a propose-mode key needs shop:catalog:read as well']],
    [FULL, []],
  ])('on a propose-mode key with %j answers %j', (scopes, expected) => {
    expect(messages(scopes, 'propose')).toEqual(expected);
    expect(create(scopes, 'propose').success).toBe(expected.length === 0);
  });

  it('grants nothing in direct mode and only coupon proposals in propose mode', () => {
    expect(shopManagementCapabilities(['shop:coupons:write'], 'direct')).toEqual([]);
    expect(shopManagementCapabilities(FULL, 'propose'))
      .toEqual(['product:read', 'product:price:read', 'coupon:catalog:read', 'proposal:submit:coupons', 'proposal:own:manage']);
    for (const capability of ['proposal:submit:coupons', 'coupon:catalog:read'] as const) {
      expect(capabilitiesForPrincipal('owner')).toContain(capability);
      for (const principal of ['admin', 'member'] as const) expect(capabilitiesForPrincipal(principal)).not.toContain(capability);
    }
  });

  it('states what each scope shows and lets a key do', () => {
    expect(SHOP_COUPONS_READ_DISCLOSURE).toContain('archived ones included');
    expect(SHOP_COUPONS_READ_DISCLOSURE).toContain('treat this key as able to hand out discounts');
    expect(SHOP_COUPONS_READ_DISCLOSURE).toContain('no partner labels, no payment-provider identifiers, no redemption records or counts and nothing about members or buyers');
    expect(SHOP_COUPONS_WRITE_DISCLOSURE).toContain('that also holds shop:coupons:read and shop:catalog:read');
    expect(SHOP_COUPONS_WRITE_DISCLOSURE).toContain('the answer tells the key whether such a code exists');
    expect(SHOP_COUPONS_WRITE_DISCLOSURE).toContain('cannot be granted to a direct-mode key');
    expect(SHOP_COUPONS_WRITE_DISCLOSURE).toContain('cannot be part of a group');
    expect(SHOP_COUPONS_WRITE_DISCLOSURE).toContain('50 pending coupon proposals');
    expect(SHOP_COUPONS_WRITE_DISCLOSURE).toContain('only that the workspace queue is full, not whose proposals fill it');
    expect(SHOP_COUPONS_WRITE_DISCLOSURE).not.toMatch(/look-alike|lookalike|partner/u);
  });

  it('tells a key holding the write scope, issued before this release or after, that it can also propose archiving a coupon', () => {
    expect(SHOP_COUPONS_WRITE_DISCLOSURE).toContain('The key can also propose archiving an active coupon of this workspace by its id; keys issued with this scope before this release can propose this too.');
    expect(SHOP_COUPONS_WRITE_DISCLOSURE).toContain('the id of the coupon it created or archived');
    expect(SHOP_COUPONS_WRITE_DISCLOSURE).toContain('refused when no coupon of this workspace has that id or the coupon is no longer active');
    expect(SHOP_COUPONS_WRITE_DISCLOSURE).toContain('counts toward the same 50 pending coupon proposals');
    expect(SHOP_COUPONS_WRITE_DISCLOSURE).not.toMatch(/restore|redemption|partner/u);
    expect(shopManagementCapabilities(['shop:catalog:read', 'shop:coupons:read', 'shop:coupons:write'], 'propose')).toContain('proposal:submit:coupons');
    expect(changeProposalSubmitCapability('coupon.archive')).toBe('proposal:submit:coupons');
  });
});

describe('a scope this release does not know', () => {
  const unknown = ['shop:spaces:write', 'shop:catalog', 'shop:catalog:read:all', 'SHOP:CATALOG:READ', 'constructor', '__proto__'];

  it('grants nothing in direct mode and only the own-proposal management of propose mode', () => {
    expect(shopManagementCapabilities(unknown, 'direct')).toEqual([]);
    expect(shopManagementCapabilities(unknown, 'propose')).toEqual(['proposal:own:manage']);
  });

  it('leaves exactly the grants of the known scopes beside it', () => {
    for (const mode of ['direct', 'propose'] as const) {
      for (const scope of shopManagementScopeSchema.options) {
        expect(shopManagementCapabilities([...unknown, scope], mode)).toEqual(shopManagementCapabilities([scope], mode));
      }
    }
  });
});
