import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '#adapters/db/client.js';
import { createLockErrorScenarios, type LockOrder } from '#adapters/db/lock-error-test-helpers.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import * as schema from '#adapters/db/schema.js';
import { API_PATHS, API_ROUTES, SHOP_CATALOG_ROUTES, TENANT_HEADER } from '#core/contract/index.js';
import type { Identity } from '#core/domain/index.js';
import { createShopManagementKey } from '#core/server/index.js';

import { buildApp } from './app.js';
import { createDeps, type AppDeps } from './composition.js';
import { envSchema } from './env.js';
import { ALL_OR_NOTHING_WRITES, lockErrorAnswer } from './lock-error-answer.js';
import { isSafeMethod } from './request-origin-policy.js';

const BASE_URL = 'http://localhost:48730';
const TENANT = 'acme';
const AT = '2026-11-15T10:00:00.000Z';
const OWNER = { sessionId: 'session-owner', userId: 'user-owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null };
const MEMBER = { sessionId: 'session-member', userId: 'user-member', email: 'member@example.test', name: 'Member', emailVerified: true, image: null };

const RETRYABLE_ANSWER = {
  status: 503,
  retryAfter: '5',
  body: JSON.stringify({ ok: false, error: { code: 'unavailable', message: 'The service is busy; retry the request', details: { retryAfterSeconds: 5 } } }),
};
const INTERNAL_ANSWER = {
  status: 500,
  retryAfter: null,
  body: JSON.stringify({ ok: false, error: { code: 'internal', message: 'Internal error' } }),
};

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: AppDeps;
let shopKey = '';

const { duringALockTimeout, duringASerializationFailure, asTheDeadlockVictim } = createLockErrorScenarios(beforeEach, () => database.url);

const depsOver = (db: Db): AppDeps => {
  const created = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: BASE_URL, APP_BASE_DOMAIN: 'localhost',
    PAYMENT_PROVIDER: 'fake', BETTER_AUTH_SECRET: 'lock-error-answer-test-secret-32-characters',
  }), { db, clock: { nowIso: () => AT } });
  return {
    ...created,
    logger: { error: () => undefined, warn: () => undefined },
    dispatchEmail: () => undefined,
    authPort: { ...created.authPort, getAuthenticatedUser: async (headers) => headers.get('cookie')?.includes('member') === true ? MEMBER : headers.has('cookie') ? OWNER : null },
  };
};

beforeAll(async () => {
  database = await createTestDatabase('together_lock_error_answer_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  const { db } = database;
  deps = depsOver(db);
  await db.insert(schema.user).values([OWNER, MEMBER].map(({ userId, name, email }) => ({ id: userId, name, email, emailVerified: true })));
  await db.insert(schema.tenants).values({ id: TENANT, slug: TENANT, name: 'Workspace', createdAt: AT });
  await db.insert(schema.tenantAdmins).values({ id: 'grant-owner', tenantId: TENANT, userId: OWNER.userId, role: 'owner' });
  await db.insert(schema.members).values({ id: 'member-1', tenantId: TENANT, userId: MEMBER.userId, email: MEMBER.email, createdAt: AT });
  await db.insert(schema.courses).values({ id: 'course-1', tenantId: TENANT, name: 'Course', description: '', createdAt: AT });
  await db.insert(schema.courseLessons).values({ id: 'lesson-1', tenantId: TENANT, name: 'Lesson', isPreview: false, contents: [], createdAt: AT });
  await db.insert(schema.courseModules).values({
    id: 'module-1', tenantId: TENANT, courseIds: ['course-1'], title: 'Module', prefix: null, createdAt: AT,
    chapters: [{ id: 'chapter-1', name: 'Chapter', contents: [{ id: 'content-1', name: 'Lesson', lessonId: 'lesson-1' }] }],
  });
  await db.insert(schema.products).values({
    id: 'product-1', tenantId: TENANT, type: 'course', slug: 'guide', title: 'Guide', description: '', priceCents: 4900, currency: 'PLN',
    published: true, accessItems: [{ level: 'course', courseId: 'course-1' }], createdAt: AT,
  });
  await db.insert(schema.productGrants).values({ id: 'grant-1', tenantId: TENANT, memberId: 'member-1', productId: 'product-1', source: 'manual', startsAt: AT, createdAt: AT });
  await db.insert(schema.productStock).values({ tenantId: TENANT, productId: 'product-1', onHand: 10, updatedAt: AT });
  await db.insert(schema.memberCourseProgress).values({ id: 'progress-1', tenantId: TENANT, memberId: 'member-1', courseId: 'course-1', updatedAt: AT });
  const identity: Identity = {
    userId: OWNER.userId, email: OWNER.email, name: OWNER.name, emailVerified: true, tenantAccess: 'staff', tenantId: TENANT, tenantSlug: TENANT,
    tenantName: 'Workspace', staffRole: 'owner', memberId: null, image: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null,
    memberLanguage: null, memberVideoAutoplay: false,
  };
  const key = await createShopManagementKey({ identity }, { name: 'Stock', scopes: ['shop:catalog:write'], expiresAt: '2026-11-20T00:00:00.000Z', mode: 'direct' }, deps);
  if (!key.ok) throw new Error(key.error.message);
  shopKey = key.value.secret;
}, 120_000);

afterAll(async () => { await database?.close(); });

interface RequestCase {
  name: string;
  method: string;
  path: string;
  caller: () => Record<string, string>;
  body?: Record<string, unknown>;
}

const session = (name: 'owner' | 'member') => (): Record<string, string> => ({ origin: BASE_URL, cookie: `better-auth.session_token=${name}` });
const anonymous = (): Record<string, string> => ({});

const send = async (app: ReturnType<typeof buildApp>, request: RequestCase) => {
  const response = await app.request(`${BASE_URL}${request.path}`, {
    method: request.method,
    headers: { host: 'localhost:48730', [TENANT_HEADER]: TENANT, 'content-type': 'application/json', ...request.caller() },
    body: request.body === undefined ? null : JSON.stringify(request.body),
  });
  return { status: response.status, retryAfter: response.headers.get('retry-after'), body: await response.text() };
};

const sendOver = (request: RequestCase) => (db: Db) => send(buildApp(depsOver(db)), request);

// The writes state READ COMMITTED, at which PostgreSQL makes a row lock wait and continue instead of reporting 40001.
const withRepeatableReadTransactions = (db: Db): Db => {
  const open = db.transaction.bind(db);
  const transaction: Db['transaction'] = (work, config) => open(work, { ...config, isolationLevel: 'repeatable read' });
  return Object.assign(db, { transaction });
};

const storedRows = async () => ({
  stock: await database.db.select().from(schema.productStock),
  stockEvents: await database.db.select().from(schema.stockEvents),
  progress: await database.db.select().from(schema.memberCourseProgress),
  memberEvents: await database.db.select().from(schema.memberEvents),
});

const STOCK_LOCKS: LockOrder = {
  firstRow: `select 1 from product_stock where tenant_id = 'acme' and product_id = 'product-1' for update`,
  touchFirstRow: `update product_stock set updated_at = updated_at where tenant_id = 'acme' and product_id = 'product-1'`,
  secondRow: `select 1 from products where tenant_id = 'acme' and id = 'product-1' for update`,
};
const PROGRESS_LOCKS: LockOrder = {
  firstRow: `select 1 from member_course_progress where tenant_id = 'acme' and id = 'progress-1' for update`,
  touchFirstRow: `update member_course_progress set updated_at = updated_at where tenant_id = 'acme' and id = 'progress-1'`,
  secondRow: `select 1 from members where tenant_id = 'acme' and id = 'member-1' for update`,
};

const stockAdjustment = { productId: 'product-1', delta: 3, reason: 'Delivery' };
const WRITES: Array<RequestCase & { locks: LockOrder }> = [
  { name: 'a member completing a lesson', ...API_ROUTES.studentLessonComplete, caller: session('member'), body: { lessonId: 'lesson-1', courseId: 'course-1' }, locks: PROGRESS_LOCKS },
  { name: 'a creator adjusting stock', ...API_ROUTES.productStockAdjust, caller: session('owner'), body: stockAdjustment, locks: STOCK_LOCKS },
  { name: 'a key adjusting stock', ...SHOP_CATALOG_ROUTES.adjustProductStock, caller: () => ({ 'x-api-key': shopKey }), body: stockAdjustment, locks: STOCK_LOCKS },
];

describe('a write that PostgreSQL ends because of a concurrent session', () => {
  it.each(WRITES)('answers $name with a retryable error after a lock timeout and writes nothing', async (request) => {
    const before = await storedRows();
    expect(await duringALockTimeout(request.locks.firstRow, sendOver(request))).toEqual(RETRYABLE_ANSWER);
    expect(await storedRows()).toEqual(before);
  });

  it.each(WRITES)('answers $name with a retryable error after a serialization failure and writes nothing', async (request) => {
    const before = await storedRows();
    expect(await duringASerializationFailure(request.locks, (db) => sendOver(request)(withRepeatableReadTransactions(db)))).toEqual(RETRYABLE_ANSWER);
    expect(await storedRows()).toEqual(before);
  });

  it.each(WRITES)('answers $name with a retryable error as the victim of a deadlock and writes nothing', async (request) => {
    const before = await storedRows();
    expect(await asTheDeadlockVictim(request.locks, sendOver(request))).toEqual(RETRYABLE_ANSWER);
    expect(await storedRows()).toEqual(before);
  });
});

describe('a read that waits longer than the lock timeout', () => {
  it('answers with a retryable error', async () => {
    const request = { name: 'the coupon list', ...API_ROUTES.couponStats, caller: session('owner') };
    expect(await duringALockTimeout('lock table coupons in access exclusive mode', sendOver(request))).toEqual(RETRYABLE_ANSWER);
  });
});

describe('webhook, payment and partly committing routes under the same database error', () => {
  const capability = 'a'.repeat(64);
  it.each<RequestCase & { table: string }>([
    { name: 'the workspace payment webhook', method: 'POST', path: API_PATHS.stripeWebhook.replace(':tenantId', TENANT), caller: anonymous, body: {}, table: 'tenants' },
    { name: 'the organization payment webhook', method: 'POST', path: API_ROUTES.organizationStripeWebhook.path.replace(':organizationId', 'org-1'), caller: anonymous, body: {}, table: 'organizations' },
    { name: 'the SNS webhook', method: 'POST', path: '/api/webhooks/ses/unknown-token', caller: anonymous, body: {}, table: 'tenant_ses_settings' },
    { name: 'the ShipX webhook', method: 'POST', path: API_ROUTES.shipxWebhookReceiver.path.replace(':capability', capability), caller: anonymous, body: {}, table: 'rate_limit_buckets' },
    { name: 'the ShipX webhook verification', method: 'GET', path: API_ROUTES.shipxWebhookProbe.path.replace(':capability', capability), caller: anonymous, table: 'rate_limit_buckets' },
    { name: 'the Furgonetka webhook', method: 'POST', path: API_ROUTES.furgonetkaWebhookReceiver.path.replace(':capability', capability), caller: anonymous, body: {}, table: 'rate_limit_buckets' },
    { name: 'the checkout session', method: 'POST', path: API_PATHS.checkoutSession, caller: anonymous, body: { productId: 'product-1', email: 'buyer@example.test', language: 'en' }, table: 'products' },
    { name: 'the public payment configuration', ...API_ROUTES.publicPaymentConfig, caller: anonymous, table: 'tenants' },
    { name: 'a tenant settings update', ...API_ROUTES.tenantSettingsUpdate, caller: session('owner'), body: { name: 'Renamed' }, table: 'tenants' },
  ])('leaves the answer of $name as it was', async ({ table, ...request }) => {
    expect(await duringALockTimeout(`lock table ${table} in access exclusive mode`, sendOver(request))).toEqual(INTERNAL_ANSWER);
  });
});

describe('an error that is not a lock error', () => {
  it('still answers with an internal error', async () => {
    const failing = buildApp({ ...deps, courses: { ...deps.courses, list: async () => { throw new Error('connection details that must stay private'); } } });
    expect(await send(failing, { name: 'the course list', method: 'GET', path: '/api/courses', caller: session('owner') })).toEqual(INTERNAL_ANSWER);
  });
});

describe('the routes that answer a lock error with a retryable error', () => {
  const LOCK_ERRORS = ['40001', '40P01', '55P03'].map((code) => new Error('query', { cause: Object.assign(new Error('driver'), { code }) }));
  const nameOf = ({ method, path }: { method: string; path: string }): string => `${method} ${path}`;
  const registeredRoutes = () => buildApp(deps).routes.filter(({ method, path }) => method !== 'ALL' && !path.includes('*'));
  const isRetryable = ({ method, path }: { method: string; path: string }): boolean =>
    LOCK_ERRORS.some((error) => lockErrorAnswer(error, { method, path: path.replaceAll(/:\w+/gu, 'value') }) !== null);

  it('are, among the writes, exactly the listed ones', () => {
    const retryableWrites = registeredRoutes().filter((route) => !isSafeMethod(route.method) && isRetryable(route)).map(nameOf);
    expect([...new Set(retryableWrites)].sort()).toEqual(ALL_OR_NOTHING_WRITES.map(nameOf).sort());
  });

  it('include no webhook, payment, carrier, sign-in or internal route', () => {
    const excluded = registeredRoutes().filter(({ path }) =>
      /webhook|stripe|checkout|payment|refund|purchase|shipx|furgonetka|oauth|\/auth|\/internal\/|\/dev\//u.test(path));
    expect(excluded.length).toBeGreaterThan(0);
    expect(excluded.filter(isRetryable).map(nameOf)).toEqual([]);
  });

  it('do not include the download that records a new row or a document outside the API', () => {
    expect(isRetryable(API_ROUTES.memberProductDownload)).toBe(false);
    expect(isRetryable({ method: 'GET', path: '/offer/guide' })).toBe(false);
  });
});
