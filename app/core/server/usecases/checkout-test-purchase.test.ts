import { describe, expect, it, vi } from 'vitest';

import { CHECKOUT_TEST_TOKEN_TTL_MS, ok, type Identity, type Membership, type TenantDomain } from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { TenantLookup } from '../ports.js';
import { createCheckoutTestTokenFake } from '../testing/checkout-test-token-fake.js';
import { createInMemorySurfaceAssignmentRepository } from '../testing/surface-assignment-fakes.js';
import { tenantDomainFixture } from '../testing/tenant-domain-fakes.js';
import {
  CHECKOUT_TEST_TOKEN_REFUSAL,
  CHECKOUT_TEST_TOKEN_SHARED_HOST,
  mintCheckoutTestToken,
  purgeExpiredCheckoutTestTokens,
  readCheckoutTestMarker,
  redeemCheckoutTestToken,
} from './checkout-test-purchase.js';

const identity: Identity = {
  userId: 'staff-1', email: 'staff@example.test', name: 'Staff', emailVerified: true, image: null,
  tenantAccess: 'staff', tenantId: 'tenant-1', tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'admin', memberId: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null,
  memberVideoAutoplay: null,
};
const ctx: Ctx = { identity };
const payDomain: TenantDomain = tenantDomainFixture({ id: 'd-pay', tenantId: 'tenant-1', domain: 'pay.example.net', verified: true });

const setup = (input: { assigned?: boolean } = {}) => {
  let now = Date.parse('2026-12-23T10:00:00.000Z');
  const clock = { nowIso: () => new Date(now).toISOString() };
  const tokens = createCheckoutTestTokenFake();
  const grant: Membership = {
    source: 'direct',
    tenant: { id: 'tenant-1', slug: 'acme', name: 'Acme', plan: 'hosted', status: 'active', contentVersion: 1 },
    staffRole: 'admin',
  };
  const findStaffGrant = vi.fn(async (userId: string, scope: TenantLookup): Promise<Membership | null> =>
    userId === 'staff-1' && 'tenantId' in scope && scope.tenantId === 'tenant-1' ? grant : null);
  const domains = input.assigned === false ? [] : [payDomain];
  const deps = {
    checkoutTestTokens: tokens.repository,
    checkoutTestTokenCodec: tokens.codec,
    secretCrypto: {
      encrypt: (plaintext: string) => ({ ciphertext: plaintext, iv: 'iv', authTag: 'tag' }),
      decrypt: (encrypted: { ciphertext: string }) => ok(encrypted.ciphertext),
    },
    clock,
    ids: { nextId: () => 'token-row-1' },
    products: { findById: async (tenantId: string, productId: string) => tenantId === 'tenant-1' && productId === 'course-1' ? { id: productId } : null },
    tenantAccess: { findStaffGrant },
    surfaceOrigins: {
      appBaseUrl: 'https://start.together.test',
      baseDomain: 'together.test',
      singleTenantMode: false,
      tenantDomains: { listByTenant: async () => domains },
      surfaceAssignments: createInMemorySurfaceAssignmentRepository(domains, new Map([['tenant-1', input.assigned === false ? [] : [{ role: 'checkout' as const, domainId: 'd-pay' }]]])),
    },
  };
  return { deps, tokens, findStaffGrant, advance: (ms: number) => { now += ms; } };
};

const mintInput = { productId: 'course-1', studioHost: 'acme.together.test' };

const tokenOf = (url: string): string => new URLSearchParams(new URL(url).hash.slice(1)).get('test_purchase_token') ?? '';

describe('checkout test purchase token', () => {
  it('opens the checkout host with a token in the fragment that expires ten minutes after minting', async () => {
    const { deps, tokens } = setup();
    const minted = await mintCheckoutTestToken(ctx, mintInput, deps);
    if (!minted.ok) throw new Error('mint failed');
    const url = new URL(minted.value.url);
    expect(url.origin).toBe('https://pay.example.net');
    expect(url.pathname).toBe('/checkout/course-1');
    expect(url.search).toBe('');
    expect(tokenOf(minted.value.url)).toMatch(/^ctt_/u);
    expect(minted.value.expiresAt).toBe(new Date(Date.parse('2026-12-23T10:00:00.000Z') + CHECKOUT_TEST_TOKEN_TTL_MS).toISOString());
    expect(tokens.rows()).toEqual([expect.objectContaining({
      tenantId: 'tenant-1', checkoutHost: 'pay.example.net', userId: 'staff-1', email: 'staff@example.test',
      tokenHash: `digest:${tokenOf(minted.value.url)}`, expiresAt: minted.value.expiresAt, redeemedAt: null,
    })]);
    expect(JSON.stringify(tokens.rows())).not.toContain(`"${tokenOf(minted.value.url)}"`);
  });

  it('binds the token to the workspace host when no checkout domain is assigned and Studio is elsewhere', async () => {
    const { deps, tokens } = setup({ assigned: false });
    const minted = await mintCheckoutTestToken(ctx, { ...mintInput, studioHost: 'studio.example.net' }, deps);
    expect(minted.ok && new URL(minted.value.url).origin).toBe('https://acme.together.test');
    expect(tokens.rows()[0]?.checkoutHost).toBe('acme.together.test');
  });

  it.each([
    ['no checkout domain is assigned', { assigned: false }, 'acme.together.test'],
    ['Studio runs on the assigned checkout domain', {}, 'PAY.example.net'],
    ['the request names no host', {}, ''],
    ['the request names a blank host', {}, '  '],
  ])('refuses to mint with the shared-host answer and stores nothing because %s', async (_label, input, studioHost) => {
    const { deps, tokens } = setup(input);
    expect(await mintCheckoutTestToken(ctx, { ...mintInput, studioHost }, deps))
      .toEqual({ ok: false, error: expect.objectContaining({ code: 'validation', message: CHECKOUT_TEST_TOKEN_SHARED_HOST }) });
    expect(tokens.rows()).toEqual([]);
  });

  it.each([
    ['a member without a staff role', { identity: { ...identity, staffRole: null, tenantAccess: 'member' as const } }, 'forbidden'],
    ['an operator viewing as a member', { identity, impersonation: { id: 'imp-1', actorUserId: 'op-1', actorEmail: 'op@example.test', actorName: 'Operator', actorStaffRole: 'owner' as const, subjectMemberId: 'm-1', subjectName: 'Member', expiresAt: '2026-12-23T11:00:00.000Z' } }, 'impersonation_read_only'],
    ['a shop management key', { identity, machineActor: { kind: 'shop_management_key' as const, apiKeyId: 'key-1', mode: 'direct' as const } }, 'forbidden'],
  ])('refuses %s', async (_label, refused: Ctx, code) => {
    const { deps, tokens } = setup();
    expect(await mintCheckoutTestToken(refused, mintInput, deps)).toMatchObject({ ok: false, error: { code } });
    expect(tokens.rows()).toEqual([]);
  });

  it('refuses a product of another workspace', async () => {
    const { deps } = setup();
    expect(await mintCheckoutTestToken(ctx, { ...mintInput, productId: 'course-2' }, deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('redeems once on the minted host and refuses every other attempt with one answer', async () => {
    const { deps, advance } = setup();
    const minted = await mintCheckoutTestToken(ctx, mintInput, deps);
    if (!minted.ok) throw new Error('mint failed');
    const token = tokenOf(minted.value.url);
    const refusal = { ok: false, error: { code: 'not_found', message: CHECKOUT_TEST_TOKEN_REFUSAL } };
    expect(await redeemCheckoutTestToken({ tenantId: 'tenant-2', host: 'pay.example.net', token }, deps)).toEqual(refusal);
    expect(await redeemCheckoutTestToken({ tenantId: 'tenant-1', host: 'shop.example.net', token }, deps)).toEqual(refusal);
    expect(await redeemCheckoutTestToken({ tenantId: 'tenant-1', host: 'pay.example.net', token: 'ctt_unknown' }, deps)).toEqual(refusal);
    expect(await redeemCheckoutTestToken({ tenantId: 'tenant-1', host: 'pay.example.net', token: `ctt_${'b'.repeat(43)}` }, deps)).toEqual(refusal);
    expect(await redeemCheckoutTestToken({ tenantId: 'tenant-1', host: 'pay.example.net', token: 42 }, deps)).toEqual(refusal);
    advance(60_000);
    const redeemed = await redeemCheckoutTestToken({ tenantId: 'tenant-1', host: 'PAY.example.net', token }, deps);
    expect(redeemed).toMatchObject({ ok: true, value: { expiresAt: '2026-12-23T11:01:00.000Z' } });
    expect(JSON.stringify(redeemed)).not.toContain(token);
    expect(await redeemCheckoutTestToken({ tenantId: 'tenant-1', host: 'pay.example.net', token }, deps)).toEqual(refusal);
  });

  it('refuses a token after its ten minutes', async () => {
    const { deps, advance } = setup();
    const minted = await mintCheckoutTestToken(ctx, mintInput, deps);
    if (!minted.ok) throw new Error('mint failed');
    advance(CHECKOUT_TEST_TOKEN_TTL_MS);
    expect(await redeemCheckoutTestToken({ tenantId: 'tenant-1', host: 'pay.example.net', token: tokenOf(minted.value.url) }, deps))
      .toEqual({ ok: false, error: { code: 'not_found', message: CHECKOUT_TEST_TOKEN_REFUSAL } });
  });

  it('reads the marker only for its workspace and host, before expiry, while the minter keeps a staff role', async () => {
    const { deps, advance, findStaffGrant } = setup();
    const minted = await mintCheckoutTestToken(ctx, mintInput, deps);
    if (!minted.ok) throw new Error('mint failed');
    const redeemed = await redeemCheckoutTestToken({ tenantId: 'tenant-1', host: 'pay.example.net', token: tokenOf(minted.value.url) }, deps);
    if (!redeemed.ok) throw new Error('redeem failed');
    const marker = redeemed.value.marker;
    const scope = { tenantId: 'tenant-1', host: 'pay.example.net' };
    expect(await readCheckoutTestMarker(marker, scope, deps)).toEqual({ email: 'staff@example.test' });
    expect(await readCheckoutTestMarker(marker, { ...scope, tenantId: 'tenant-2' }, deps)).toBeNull();
    expect(await readCheckoutTestMarker(marker, { ...scope, host: 'shop.example.net' }, deps)).toBeNull();
    expect(await readCheckoutTestMarker(undefined, scope, deps)).toBeNull();
    expect(await readCheckoutTestMarker('{"ciphertext":"{}","iv":"iv","authTag":"tag"}', scope, deps)).toBeNull();
    expect(await readCheckoutTestMarker('not json', scope, deps)).toBeNull();
    findStaffGrant.mockResolvedValueOnce(null);
    expect(await readCheckoutTestMarker(marker, scope, deps)).toBeNull();
    advance(60 * 60 * 1000);
    expect(await readCheckoutTestMarker(marker, scope, deps)).toBeNull();
  });

  it('purges tokens a day after they expire', async () => {
    const { deps, tokens, advance } = setup();
    await mintCheckoutTestToken(ctx, mintInput, deps);
    advance(CHECKOUT_TEST_TOKEN_TTL_MS + 23 * 60 * 60 * 1000);
    expect(await purgeExpiredCheckoutTestTokens(deps)).toEqual({ ok: true, value: { purged: 0 } });
    advance(60 * 60 * 1000);
    expect(await purgeExpiredCheckoutTestTokens(deps)).toEqual({ ok: true, value: { purged: 1 } });
    expect(tokens.rows()).toEqual([]);
  });
});
