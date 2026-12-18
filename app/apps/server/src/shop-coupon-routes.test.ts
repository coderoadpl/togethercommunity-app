import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { changeProposalEvents, changeProposals, couponEvents, coupons, tenantAdmins, tenantApiKeys, tenants, user } from '#adapters/db/schema.js';
import { API_ROUTES, SHOP_COUPON_ROUTES, SHOP_PROPOSAL_ROUTES, shopCouponContracts, shopProposalContracts } from '#core/contract/index.js';
import { type Identity, type ShopManagementKeyMode, type ShopManagementScope } from '#core/domain/index.js';
import { approveChangeProposal, createShopManagementKey, rejectChangeProposal, type Ctx } from '#core/server/index.js';

import { buildApp } from './app.js';
import { DEFAULT_API_BODY_LIMIT } from './body-limits.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const baseUrl = 'http://localhost:48730';
const OWNER = 'user-coupon-routes-owner';
const T0 = '2026-11-01T00:00:00.000Z';
const START = Date.parse('2026-11-15T10:00:00.000Z');
const EXPIRES_AT = '2026-11-20T00:00:00.000Z';
const KC8_KEYS = ['appliesTo', 'code', 'createdAt', 'currency', 'endsAt', 'id', 'kind', 'maxRedemptions', 'maxRedemptionsPerMember', 'recurringDuration', 'scope', 'startsAt', 'status', 'value'];
const HIDDEN = ['partner-label-sentinel', 'stripe-coupon-sentinel', 'stripe-promotion-sentinel', 'legacy-scope-sentinel'];

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let app: ReturnType<typeof buildApp>;
let deps: ReturnType<typeof createDeps>;
let minute = 0;
const secrets: Record<string, string> = {};

const ownerOf = (tenantId: string): Ctx => {
  const identity: Identity = {
    userId: OWNER, email: 'coupon-routes-owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
    tenantId, tenantSlug: tenantId, tenantName: 'Workspace', staffRole: 'owner', memberId: null, image: null,
    memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  };
  return { identity };
};

const send = (method: string, path: string, headers: Record<string, string>, body?: string, tenantId = 'acme') => {
  minute += 1;
  return app.request(`${baseUrl}${path}`, {
    method, headers: { host: `${tenantId}.localhost:48730`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, body: body ?? null,
  });
};

const keyed = (key: string, path: string, tenantId = 'acme') => send('GET', path, { 'x-api-key': secrets[key] ?? key }, undefined, tenantId);

const posted = (key: string, body: unknown, path: string = SHOP_COUPON_ROUTES.createCoupon.path) =>
  send('POST', path, { 'x-api-key': secrets[key] ?? key }, typeof body === 'string' ? body : JSON.stringify(body));

const errorOf = async (response: Response) =>
  z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }).parse(await response.json()).error;

const dataOf = async <S extends z.ZodTypeAny>(response: Response, schema: S): Promise<z.output<S>> => {
  expect(response.status).toBe(200);
  return z.object({ ok: z.literal(true), data: schema }).strict().parse(await response.json()).data;
};

const createKey = async (name: string, scopes: ShopManagementScope[], mode: ShopManagementKeyMode, tenantId = 'acme') => {
  const created = await createShopManagementKey(ownerOf(tenantId), { name, scopes, expiresAt: EXPIRES_AT, mode }, deps);
  if (!created.ok) throw new Error(created.error.message);
  secrets[name] = created.value.secret;
};

const detailPath = (id: string) => SHOP_COUPON_ROUTES.getCoupon.path.replace(':id', encodeURIComponent(id));

const listIds = async (key: string, query: string, tenantId = 'acme') =>
  (await dataOf(await keyed(key, `${SHOP_COUPON_ROUTES.listCoupons.path}${query}`, tenantId), shopCouponContracts.listCoupons.output));

const walk = async (key: string, tenantId: string, query = '') => {
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof listIds>> = await listIds(key, `?limit=1${query}${cursor === null ? '' : `&cursor=${cursor}`}`, tenantId);
    seen.push(...page.coupons.map((coupon) => coupon.id));
    cursor = page.nextCursor;
  } while (cursor !== null);
  return seen;
};

const proposalCount = async () => (await database.db.select().from(changeProposals)).length;

const COUPON_BODY = { code: 'spring-ten', kind: 'percent', value: 10, scope: { kind: 'all' }, appliesTo: 'one_time' };

beforeAll(async () => {
  database = await createTestDatabase(
    'together_shop_coupon_routes_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres',
  );
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost',
    BETTER_AUTH_SECRET: 'shop-coupon-routes-test-secret-at-least-32-characters',
  }), { db: database.db, clock: { nowIso: () => new Date(START + minute * 60_000).toISOString() } });
  app = buildApp(deps);
  const { db } = database;
  await db.insert(user).values({ id: OWNER, name: 'Owner', email: 'coupon-routes-owner@example.test', emailVerified: true });
  for (const id of ['acme', 'studio', 'akademia']) {
    await db.insert(tenants).values({ id, slug: id, name: 'Workspace', createdAt: T0 });
    await db.insert(tenantAdmins).values({ id: `grant-${id}`, tenantId: id, userId: OWNER, role: 'owner' });
  }
  const base = { kind: 'percent' as const, value: 10, currency: null, scope: { kind: 'all' as const }, appliesTo: 'one_time' as const, recurringDuration: 'first_invoice' as const, createdAt: T0 };
  await db.insert(coupons).values([
    {
      ...base, id: 'coupon-partner', tenantId: 'acme', code: 'PARTNER', kind: 'amount', value: 2500, currency: 'PLN', appliesTo: 'both', recurringDuration: 'forever',
      startsAt: '2026-11-01T10:15:30.123Z', endsAt: '2026-12-01T00:00:00Z', maxRedemptions: 40, maxRedemptionsPerMember: 2,
      partnerLabel: 'partner-label-sentinel', stripeCouponId: 'stripe-coupon-sentinel', stripePromotionCodeId: 'stripe-promotion-sentinel',
    },
    { ...base, id: 'coupon-archived', tenantId: 'acme', code: 'OLD', status: 'archived', createdAt: '2026-11-02T00:00:00Z' },
    { ...base, id: 'coupon-studio', tenantId: 'studio', code: 'STUDIO' },
    { ...base, id: 'coupon-b', tenantId: 'akademia', code: 'spring sale 50%!' },
    { ...base, id: 'coupon-a', tenantId: 'akademia', code: 'B', kind: 'amount', value: 500, currency: 'EUR', scope: { kind: 'products', productIds: Array.from({ length: 60 }, (_, index) => `product-${String(index)}`) } },
    { ...base, id: 'coupon-c', tenantId: 'akademia', code: 'C', createdAt: '2026-11-01T01:00:00+01:00' },
    { ...base, id: 'coupon-b-archived', tenantId: 'akademia', code: 'OLD-B', status: 'archived' },
    { ...base, id: 'coupon-broken', tenantId: 'studio', code: 'BROKEN', createdAt: '2026-11-02T00:00:00Z' },
  ]);
  await db.execute(`update coupons set scope = '${JSON.stringify({ kind: 'products', productIds: ['product-1'], label: 'legacy-scope-sentinel' })}'::jsonb where id = 'coupon-b'`);
  await db.execute(`update coupons set scope = '"legacy-scope-sentinel"'::jsonb where id = 'coupon-broken'`);
  await db.insert(tenantApiKeys).values({ id: 'legacy-key', tenantId: 'acme', name: 'Legacy', keyHash: deps.apiKeyCrypto.hash('legacy-key-secret'), scopes: null, createdAt: T0, expiresAt: null, revokedAt: null });
  await createKey('reader', ['shop:coupons:read'], 'direct');
  await createKey('reader-propose', ['shop:coupons:read'], 'propose');
  await createKey('writer', ['shop:catalog:read', 'shop:coupons:read', 'shop:coupons:write'], 'propose');
  await createKey('without-scope', ['shop:catalog:read', 'shop:catalog:write', 'shop:courses:read'], 'propose');
  await createKey('direct-catalog', ['shop:catalog:read', 'shop:catalog:write'], 'direct');
  await createKey('studio', ['shop:coupons:read'], 'direct', 'studio');
  await createKey('akademia', ['shop:coupons:read'], 'direct', 'akademia');
}, 120_000);

afterAll(async () => {
  await database?.close();
});

describe('coupon reads for a shop management key', () => {
  it.each(['reader', 'reader-propose', 'writer'])('answer %s the coupons of its workspace with exactly the listed fields', async (key) => {
    const response = await keyed(key, SHOP_COUPON_ROUTES.listCoupons.path);
    const text = await response.clone().text();
    const page = await dataOf(response, shopCouponContracts.listCoupons.output);
    expect(page).toEqual({
      nextCursor: null,
      coupons: [
        {
          id: 'coupon-partner', code: 'PARTNER', kind: 'amount', value: 2500, currency: 'PLN', scope: { kind: 'all' }, appliesTo: 'both', recurringDuration: 'forever',
          startsAt: '2026-11-01T10:15:30.123Z', endsAt: '2026-12-01T00:00:00Z', maxRedemptions: 40, maxRedemptionsPerMember: 2, status: 'active', createdAt: T0,
        },
        expect.objectContaining({ id: 'coupon-archived', status: 'archived', createdAt: '2026-11-02T00:00:00Z' }),
      ],
    });
    for (const coupon of page.coupons) expect(Object.keys(coupon).sort()).toEqual(KC8_KEYS);
    for (const hidden of HIDDEN) expect(text).not.toContain(hidden);
    const detail = await keyed(key, detailPath('coupon-partner'));
    const detailText = await detail.clone().text();
    expect(Object.keys((await dataOf(detail, shopCouponContracts.getCoupon.output)).coupon).sort()).toEqual(KC8_KEYS);
    for (const hidden of HIDDEN) expect(detailText).not.toContain(hidden);
  });

  it('project legacy rows: any stored code, more than fifty products, an extra scope key, no limits or validity window', async () => {
    const page = await listIds('akademia', '?limit=10', 'akademia');
    expect(page.coupons.map((coupon) => [coupon.id, coupon.code, coupon.scope])).toEqual([
      ['coupon-a', 'B', { kind: 'products', productIds: Array.from({ length: 60 }, (_, index) => `product-${String(index)}`) }],
      ['coupon-b', 'spring sale 50%!', { kind: 'products', productIds: ['product-1'] }],
      ['coupon-b-archived', 'OLD-B', { kind: 'all' }],
      ['coupon-c', 'C', { kind: 'all' }],
    ]);
    expect(page.coupons[0]).toMatchObject({ kind: 'amount', currency: 'EUR', startsAt: null, endsAt: null, maxRedemptions: null, maxRedemptionsPerMember: null });
    expect(JSON.stringify(page)).not.toContain('legacy-scope-sentinel');
  });

  it('page deterministically by creation instant and id when sort keys are equal', async () => {
    expect(await walk('akademia', 'akademia')).toEqual(['coupon-a', 'coupon-b', 'coupon-b-archived', 'coupon-c']);
  });

  it('bind the status filter in the query and in its cursor, and continue after a position edited by hand inside the same binding', async () => {
    expect((await listIds('reader', '?status=archived')).coupons.map((coupon) => coupon.id)).toEqual(['coupon-archived']);
    expect((await listIds('reader', '?status=active')).coupons.map((coupon) => coupon.id)).toEqual(['coupon-partner']);
    const cursor = (await listIds('akademia', '?limit=1&status=active', 'akademia')).nextCursor;
    const crossed = await keyed('akademia', `${SHOP_COUPON_ROUTES.listCoupons.path}?status=archived&cursor=${cursor ?? ''}`, 'akademia');
    expect(crossed.status).toBe(400);
    expect(await errorOf(crossed)).toEqual({ code: 'validation', message: 'Invalid coupons cursor: it is malformed or belongs to another list, workspace or status filter' });
    const position = z.object({ i: z.literal('coupon-a') }).passthrough().parse(JSON.parse(Buffer.from(cursor ?? '', 'base64url').toString('utf8')));
    const edited = Buffer.from(JSON.stringify({ ...position, i: 'coupon-b' })).toString('base64url');
    expect((await listIds('akademia', `?limit=10&status=active&cursor=${edited}`, 'akademia')).coupons.map((coupon) => coupon.id)).toEqual(['coupon-c']);
    for (const query of ['?status=deleted', '?limit=0', '?partner=x']) {
      expect((await keyed('reader', `${SHOP_COUPON_ROUTES.listCoupons.path}${query}`)).status, query).toBe(400);
    }
  });

  it('answer an id of another workspace exactly like a missing id', async () => {
    const foreign = await keyed('reader', detailPath('coupon-studio'));
    const missing = await keyed('reader', detailPath('coupon-missing'));
    expect([foreign.status, missing.status]).toEqual([404, 404]);
    const text = await foreign.text();
    expect(text).toBe(await missing.text());
    expect(JSON.parse(text)).toEqual({ ok: false, error: { code: 'not_found', message: 'Coupon not found' } });
  });

  it('answer a stored scope the view cannot hold with a fixed server error that keeps the stored value out', async () => {
    const response = await keyed('studio', detailPath('coupon-broken'), 'studio');
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain('legacy-scope-sentinel');
    expect(JSON.parse(text)).toEqual({ ok: false, error: { code: 'internal', message: 'The stored coupon coupon-broken does not fit the coupon answer' } });
  });

  it('refuse a key without the read scope, a session, mixed credentials and a legacy key on both read routes', async () => {
    for (const path of [SHOP_COUPON_ROUTES.listCoupons.path, detailPath('coupon-partner')]) {
      const unscoped = await keyed('without-scope', path);
      expect(unscoped.status, path).toBe(403);
      expect(await errorOf(unscoped)).toEqual({ code: 'forbidden', message: 'shop:coupons:read is not permitted' });
      for (const headers of [
        {},
        { 'x-api-key': 'wrong-secret' },
        { 'x-api-key': 'legacy-key-secret' },
        { cookie: 'better-auth.session_token=owner-session' },
        { authorization: 'Bearer owner-session-token' },
        { 'x-api-key': secrets['reader'] ?? '', cookie: 'better-auth.session_token=owner-session' },
        { 'x-api-key': secrets['reader'] ?? '', authorization: 'Bearer owner-session-token' },
      ]) {
        expect((await send('GET', path, headers)).status, `${path} ${Object.keys(headers).join(',')}`).toBe(401);
      }
    }
  });
});

describe('coupon proposals for a shop management key', () => {
  it('store a coupon proposal for a propose-mode key with the write scope and change nothing live', async () => {
    const live = (await database.db.select().from(coupons)).length;
    const response = await posted('writer', COUPON_BODY);
    expect(response.status).toBe(202);
    const { proposal } = (await z.object({ ok: z.literal(true), data: shopCouponContracts.createCoupon.output }).strict().parseAsync(await response.json())).data;
    expect(proposal).toMatchObject({ operation: 'coupon.create', status: 'pending', target: { kind: 'coupon', id: null }, input: { ...COUPON_BODY, code: 'SPRING-TEN' } });
    expect((await database.db.select().from(coupons)).length).toBe(live);
  });

  it('refuse a key without the write scope, in either mode, before its handler, whatever its body under the transport size limit', async () => {
    const count = await proposalCount();
    for (const key of ['reader', 'reader-propose', 'direct-catalog', 'without-scope']) {
      for (const body of [COUPON_BODY, '{not json', 'x'.repeat(20_000)]) {
        const response = await posted(key, body);
        expect(response.status, key).toBe(403);
        expect(await errorOf(response)).toEqual({ code: 'forbidden', message: 'shop:coupons:write is not permitted' });
      }
    }
    expect(await proposalCount()).toBe(count);
  });

  it('refuse a session, mixed credentials and a legacy key on the write route and store nothing', async () => {
    const count = await proposalCount();
    for (const headers of [
      {},
      { 'x-api-key': 'legacy-key-secret' },
      { cookie: 'better-auth.session_token=owner-session' },
      { 'x-api-key': secrets['writer'] ?? '', cookie: 'better-auth.session_token=owner-session' },
      { 'x-api-key': secrets['writer'] ?? '', authorization: 'Bearer owner-session-token' },
    ]) {
      expect((await send('POST', SHOP_COUPON_ROUTES.createCoupon.path, headers, JSON.stringify(COUPON_BODY))).status, Object.keys(headers).join(',')).toBe(401);
    }
    expect(await proposalCount()).toBe(count);
  });

  it('answer 400 to a body over the size limit, and an invalid coupon, storing nothing', async () => {
    const count = await proposalCount();
    const oversized = await posted('writer', { ...COUPON_BODY, padding: 'x'.repeat(DEFAULT_API_BODY_LIMIT) });
    expect(oversized.status).toBe(400);
    expect(await errorOf(oversized)).toEqual({ code: 'validation', message: `Request body exceeds the ${String(DEFAULT_API_BODY_LIMIT)} byte limit` });
    const invalid = await posted('writer', { ...COUPON_BODY, kind: 'amount' });
    expect(invalid.status).toBe(400);
    expect(await errorOf(invalid)).toMatchObject({ code: 'validation', message: 'Invalid coupon' });
    expect(await proposalCount()).toBe(count);
  });

  it.each([
    ['an invalid coupon', { ...COUPON_BODY, kind: 'amount' }, 400, { code: 'validation', message: 'Invalid coupon' }],
    ['a valid coupon', { ...COUPON_BODY, code: 'grouped-coupon' }, 409, { code: 'conflict', message: 'Coupon proposals cannot be part of a group: submit each coupon proposal on its own, outside a group; nothing was stored' }],
  ] as const)('answer %s sent with a group header with %i; no proposal is stored', async (label, body, status, error) => {
    const created = await send('POST', SHOP_PROPOSAL_ROUTES.createGroup.path, { 'x-api-key': secrets['writer'] ?? '' }, JSON.stringify({ title: label }));
    expect(created.status).toBe(201);
    const { group } = z.object({ ok: z.literal(true), data: shopProposalContracts.createGroup.output }).parse(await created.json()).data;
    const count = await proposalCount();
    const response = await send('POST', SHOP_COUPON_ROUTES.createCoupon.path, { 'x-api-key': secrets['writer'] ?? '', 'x-proposal-group': group.id }, JSON.stringify(body));
    expect(response.status, label).toBe(status);
    expect(await errorOf(response), label).toMatchObject(error);
    expect(await proposalCount()).toBe(count);
  });

  it('refuse a key holding only the coupon scopes on every staff coupon route and on the owner decisions', async () => {
    const proposed = await posted('writer', { ...COUPON_BODY, code: 'owner-decides' });
    expect(proposed.status).toBe(202);
    const pending = (await z.object({ data: shopCouponContracts.createCoupon.output }).parseAsync(await proposed.json())).data.proposal;
    const byId = <T extends { id: string }>(rows: readonly T[]): T[] => [...rows].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    const state = async () => ({
      coupons: byId(await database.db.select().from(coupons)),
      couponEvents: byId(await database.db.select().from(couponEvents)),
      proposals: byId(await database.db.select().from(changeProposals)),
      proposalEvents: byId(await database.db.select().from(changeProposalEvents)),
    });
    const before = await state();
    expect(before.proposals.find((row) => row.id === pending.id)).toMatchObject({ status: 'pending' });
    for (const [route, body] of [
      [API_ROUTES.couponStats, undefined],
      [API_ROUTES.couponOptions, undefined],
      [{ ...API_ROUTES.couponStatsDetail, path: API_ROUTES.couponStatsDetail.path.replace(':couponId', 'coupon-partner') }, undefined],
      [API_ROUTES.couponStatsExport, undefined],
      [API_ROUTES.couponsCreate, JSON.stringify({ ...COUPON_BODY, code: 'STAFF' })],
      [API_ROUTES.couponArchive, JSON.stringify({ id: 'coupon-partner' })],
      [{ ...API_ROUTES.changeProposalApprove, path: API_ROUTES.changeProposalApprove.path.replace(':id', pending.id) }, '{}'],
      [{ ...API_ROUTES.changeProposalReject, path: API_ROUTES.changeProposalReject.path.replace(':id', pending.id) }, '{}'],
    ] as const) {
      const response = await send(route.method, route.path, { 'x-api-key': secrets['writer'] ?? '' }, body);
      expect(response.status, `${route.method} ${route.path}`).toBe(401);
    }
    expect(await state()).toEqual(before);
  });

  it('answer the key its own receipt with the owner note once rejected and the created coupon id once applied', async () => {
    const receiptOf = async (id: string) => {
      const response = await keyed('writer', SHOP_PROPOSAL_ROUTES.getProposal.path.replace(':id', id));
      return z.object({ ok: z.literal(true), data: z.object({ proposal: z.object({ status: z.string(), decisionNote: z.string().nullable(), appliedResourceId: z.string().nullable(), input: z.unknown() }).passthrough() }) })
        .parse(await response.json()).data.proposal;
    };
    const propose = async (code: string) => {
      const response = await posted('writer', { ...COUPON_BODY, code });
      expect(response.status).toBe(202);
      return (await z.object({ data: shopCouponContracts.createCoupon.output }).parseAsync(await response.json())).data.proposal.id;
    };
    const rejected = await propose('rejected-one');
    expect(await rejectChangeProposal(ownerOf('acme'), { id: rejected, note: 'Too generous' }, deps)).toMatchObject({ ok: true });
    expect(await receiptOf(rejected)).toMatchObject({ status: 'rejected', decisionNote: 'Too generous', appliedResourceId: null, input: { code: 'REJECTED-ONE' } });
    const applied = await propose('applied-one');
    expect(await approveChangeProposal(ownerOf('acme'), { id: applied }, deps)).toMatchObject({ ok: true });
    const receipt = await receiptOf(applied);
    expect(receipt).toMatchObject({ status: 'applied', decisionNote: null });
    const created = (await database.db.select().from(coupons)).find((row) => row.code === 'APPLIED-ONE');
    expect(created?.id).toBeDefined();
    expect(receipt.appliedResourceId).toBe(created?.id);
    const read = await dataOf(await keyed('writer', detailPath(created?.id ?? '')), shopCouponContracts.getCoupon.output);
    expect(read.coupon).toMatchObject({ code: 'APPLIED-ONE', kind: 'percent', value: 10, status: 'active' });
  });
});

describe('coupon archive proposals for a shop management key', () => {
  const archivePath = (id: string) => SHOP_COUPON_ROUTES.archiveCoupon.path.replace(':id', encodeURIComponent(id));
  const GROUP_REFUSAL = { code: 'conflict', message: 'Coupon proposals cannot be part of a group: submit each coupon proposal on its own, outside a group; nothing was stored' };
  const liveStatus = async (id: string) => (await database.db.select().from(coupons)).find((row) => row.tenantId === 'acme' && row.id === id)?.status;

  beforeAll(async () => {
    await database.db.insert(coupons).values({
      id: 'coupon-to-archive', tenantId: 'acme', code: 'ARCHIVE-ME', kind: 'percent', value: 10, currency: null, scope: { kind: 'all' },
      appliesTo: 'one_time', recurringDuration: 'first_invoice', createdAt: T0,
    });
  });

  it('store an archive proposal that changes nothing live until the owner approves it', async () => {
    const response = await posted('writer', {}, archivePath('coupon-to-archive'));
    expect(response.status).toBe(202);
    const { proposal } = (await z.object({ ok: z.literal(true), data: shopCouponContracts.archiveCoupon.output }).strict().parseAsync(await response.json())).data;
    expect(proposal).toMatchObject({ operation: 'coupon.archive', status: 'pending', target: { kind: 'coupon', id: 'coupon-to-archive' }, input: { couponId: 'coupon-to-archive' } });
    expect(await liveStatus('coupon-to-archive')).toBe('active');
    expect(await approveChangeProposal(ownerOf('acme'), { id: proposal.id }, deps)).toMatchObject({ ok: true });
    expect(await liveStatus('coupon-to-archive')).toBe('archived');
    const receipt = await keyed('writer', SHOP_PROPOSAL_ROUTES.getProposal.path.replace(':id', proposal.id));
    expect(await receipt.json()).toMatchObject({ data: { proposal: { status: 'applied', appliedResourceId: 'coupon-to-archive' } } });
  });

  it.each([
    ['a missing coupon', 'writer', 'coupon-missing', '{}', 404, { code: 'not_found', message: 'Coupon not found' }],
    ['a coupon of another workspace', 'writer', 'coupon-studio', '{}', 404, { code: 'not_found', message: 'Coupon not found' }],
    ['an archived coupon', 'writer', 'coupon-archived', '{}', 400, { code: 'validation', message: 'Invalid coupon archive: it would change nothing the owner can see' }],
    ['a body with a field', 'writer', 'coupon-partner', '{"note":"x"}', 400, { code: 'validation', message: 'Invalid coupon archive' }],
    ['a body that is no JSON object', 'writer', 'coupon-partner', '[]', 400, { code: 'validation', message: 'Invalid coupon archive' }],
    ['a direct-mode key', 'reader', 'coupon-partner', '{}', 403, { code: 'forbidden', message: 'shop:coupons:write is not permitted' }],
    ['a propose-mode key without the write scope', 'reader-propose', 'coupon-partner', '{}', 403, { code: 'forbidden', message: 'shop:coupons:write is not permitted' }],
  ] as const)('answer %s with %i and store nothing', async (_label, key, id, body, status, error) => {
    const count = await proposalCount();
    const response = await posted(key, body, archivePath(id));
    expect(response.status).toBe(status);
    expect(await errorOf(response)).toEqual(error);
    expect(await proposalCount()).toBe(count);
    expect(await liveStatus('coupon-partner')).toBe('active');
  });

  it('answer a coupon of another workspace with the same bytes as a missing one', async () => {
    const foreign = await posted('writer', {}, archivePath('coupon-studio'));
    const missing = await posted('writer', {}, archivePath('coupon-missing'));
    expect(await foreign.text()).toBe(await missing.text());
  });

  it('refuse a missing, wrong or legacy key, a session and mixed credentials with 401', async () => {
    const count = await proposalCount();
    for (const headers of [
      {},
      { 'x-api-key': 'wrong-secret' },
      { 'x-api-key': 'legacy-key-secret' },
      { cookie: 'better-auth.session_token=owner-session' },
      { 'x-api-key': secrets['writer'] ?? '', cookie: 'better-auth.session_token=owner-session' },
      { 'x-api-key': secrets['writer'] ?? '', authorization: 'Bearer owner-session-token' },
    ]) {
      expect((await send('POST', archivePath('coupon-partner'), headers, '{}')).status, Object.keys(headers).join(',')).toBe(401);
    }
    expect(await proposalCount()).toBe(count);
  });

  it.each([
    ['an invalid body', '{"note":"x"}', 400, { code: 'validation', message: 'Invalid coupon archive' }],
    ['a valid body', '{}', 409, GROUP_REFUSAL],
  ] as const)('answer %s sent with a group header with %i; no proposal is stored', async (label, body, status, error) => {
    const created = await send('POST', SHOP_PROPOSAL_ROUTES.createGroup.path, { 'x-api-key': secrets['writer'] ?? '' }, JSON.stringify({ title: `Archive ${label}` }));
    const { group } = z.object({ ok: z.literal(true), data: shopProposalContracts.createGroup.output }).parse(await created.json()).data;
    const count = await proposalCount();
    const response = await send('POST', archivePath('coupon-partner'), { 'x-api-key': secrets['writer'] ?? '', 'x-proposal-group': group.id }, body);
    expect(response.status).toBe(status);
    expect(await errorOf(response)).toEqual(error);
    expect(await proposalCount()).toBe(count);
  });

  describe.each([
    ['a malformed id', 'coupon\u0000partner'],
    ['an over-long id', 'c'.repeat(201)],
  ])('%s in the path', (_label, id) => {
    it('answers 400 and stores nothing, without a group header', async () => {
      const count = await proposalCount();
      const response = await posted('writer', {}, archivePath(id));
      expect(response.status).toBe(400);
      expect(await errorOf(response)).toEqual({ code: 'validation', message: 'Invalid coupon archive' });
      expect(await proposalCount()).toBe(count);
    });

    it('answers 400 and stores nothing, with a group header', async () => {
      const created = await send('POST', SHOP_PROPOSAL_ROUTES.createGroup.path, { 'x-api-key': secrets['writer'] ?? '' }, JSON.stringify({ title: `Archive ${String(id.length)}` }));
      const { group } = z.object({ ok: z.literal(true), data: shopProposalContracts.createGroup.output }).parse(await created.json()).data;
      const count = await proposalCount();
      const response = await send('POST', archivePath(id), { 'x-api-key': secrets['writer'] ?? '', 'x-proposal-group': group.id }, '{}');
      expect(response.status).toBe(400);
      expect(await errorOf(response)).toEqual({ code: 'validation', message: 'Invalid coupon archive' });
      expect(await proposalCount()).toBe(count);
    });

    it('answers 401 without a key and 403 without the write scope before reading the id', async () => {
      expect((await send('POST', archivePath(id), {}, '{}')).status).toBe(401);
      expect((await posted('reader-propose', {}, archivePath(id))).status).toBe(403);
    });
  });

  it.each(['.', '..'])('never reads %s as a coupon id: the path does not reach the archive route and nothing is stored', async (id) => {
    const count = await proposalCount();
    const response = await posted('writer', {}, archivePath(id));
    expect(response.status).toBe(404);
    expect(await proposalCount()).toBe(count);
    expect(await liveStatus('coupon-partner')).toBe('active');
  });

  it('answer a malformed group header with 400 before reading the coupon', async () => {
    const response = await send('POST', archivePath('coupon-missing'), { 'x-api-key': secrets['writer'] ?? '', 'x-proposal-group': 'not a group id!' }, '{}');
    expect(response.status).toBe(400);
    expect(await errorOf(response)).toMatchObject({ code: 'validation' });
  });

  it('answer a malformed group header with its own 400 before reading an invalid body, storing nothing', async () => {
    const count = await proposalCount();
    const response = await send('POST', archivePath('coupon-partner'), { 'x-api-key': secrets['writer'] ?? '', 'x-proposal-group': 'not a group id!' }, '{"note":"x"}');
    expect(response.status).toBe(400);
    expect(await errorOf(response)).toEqual({ code: 'validation', message: 'Invalid x-proposal-group header' });
    expect(await proposalCount()).toBe(count);
    expect(await liveStatus('coupon-partner')).toBe('active');
  });
});

it('keeps per-unit mode through proposal approval, raw SQL storage, and shop detail reads', async () => {
  const body = { code: 'PERUNIT', kind: 'amount', value: 1000, currency: 'PLN', scope: { kind: 'all', mode: 'per_unit' }, appliesTo: 'one_time' };
  const response = await posted('writer', body);
  expect(response.status).toBe(202);
  const { proposal } = z.object({ data: shopCouponContracts.createCoupon.output }).parse(await response.json()).data;
  expect(proposal.input).toMatchObject(body);
  const approved = await approveChangeProposal(ownerOf('acme'), { id: proposal.id }, deps);
  if (!approved.ok || approved.value.appliedResourceId === null) throw new Error('Expected applied per-unit coupon');
  const id = approved.value.appliedResourceId;
  const detail = await dataOf(await keyed('reader', detailPath(id)), shopCouponContracts.getCoupon.output);
  expect(detail.coupon.scope).toEqual(body.scope);
  expect(shopCouponContracts.getCoupon.output.parse(JSON.parse(JSON.stringify(detail)))).toEqual(detail);
});
