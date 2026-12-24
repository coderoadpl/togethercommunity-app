import { HonoRequest } from 'hono/request';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { generateOidcSigningKey, loadOidcSigningKeys } from '#adapters/auth/oauth2-signing.js';
import {
  members,
  organizationMembers,
  organizations,
  shopManagementKeys,
  tenantAdmins,
  tenantApiKeys,
  tenants,
  user,
} from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { API_KEY_HEADER, API_ROUTES, SCHEDULER_OPERATOR_SECRET_HEADER } from '#core/contract/index.js';
import { storableText } from '#core/domain/index.js';
import { shopManagementKeyHash } from '#core/server/index.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';
import { publicRouteManifestEntry } from './public-route-manifest.js';

const startedAt = Date.parse('2026-12-24T10:00:00.000Z');
const createdAt = new Date(startedAt).toISOString();
const expiresAt = '2028-01-01T00:00:00.000Z';
const operatorSecret = 'request-text-operator-secret-32-chars';
const platformHost = 'localhost:48730';
const workspaceHost = `acme.${platformHost}`;
const cookie = 'better-auth.session_token=owner-session';
const missing = 'no-such-record';
const malformed = 'not%20a%20record';
const tooLong = 'x'.repeat(201);
const unstorable = ['%00', 'x%00', '%ED%A0%80'];
const existingParents: Record<string, string> = { organizationId: 'org', tenantId: 'tenant-acme' };
const readableQuery: Record<string, string> = {
  format: 'csv',
  slot: 'test',
  email: 'buyer@example.test',
  tenant: 'acme',
  kind: 'magic-link',
  since: createdAt,
  from: '2026-12-01',
  to: '2026-12-02',
  courseId: missing,
  contextKind: 'lesson',
  contextId: missing,
  query: 'lesson',
};

const callers: Record<string, Record<string, string>> = {
  'owner on the workspace host': { host: workspaceHost, cookie, origin: `http://${workspaceHost}` },
  'owner on the platform host': { host: platformHost, cookie, origin: `http://${platformHost}` },
  'workspace API key': { host: workspaceHost, [API_KEY_HEADER]: 'workspace-key' },
  'direct shop key': { host: workspaceHost, [API_KEY_HEADER]: 'direct-key' },
  'propose shop key': { host: workspaceHost, [API_KEY_HEADER]: 'propose-key' },
  'purchase smoke key': { host: workspaceHost, [API_KEY_HEADER]: 'smoke-key' },
  operator: { host: platformHost, [SCHEDULER_OPERATOR_SECRET_HEADER]: operatorSecret },
  nobody: { host: workspaceHost },
};

const refusedByTheirSchemas = /^\/api\/m2m\/shop\/(?:courses|lessons|coupons)\//u;

const refusesMissingRecords = new Set([
  `${API_ROUTES.memberProductDownload.method} ${API_ROUTES.memberProductDownload.path}`,
]);

let now = startedAt;
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let app: ReturnType<typeof buildApp>;
const databaseQuery = vi.fn<(query: string, parameters: unknown[]) => void>();

beforeAll(async () => {
  database = await createTestDatabase('together_request_text_routes_it', z.string().url().parse(process.env['DATABASE_URL']), undefined, { logQuery: databaseQuery });
  const { db } = database;
  const env = envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: `http://${platformHost}`, APP_BASE_DOMAIN: 'localhost', BUILTIN_STOREFRONT: 'enabled',
    PAYMENT_PROVIDER: 'fake', OIDC_PROVIDER: 'enabled', OIDC_SIGNING_KEYS: 'preloaded',
    PLATFORM_OWNER_EMAILS: 'owner@example.test', OPERATOR_SECRET: operatorSecret, CRON_SECRET: operatorSecret,
    MARKETING_TICK_SECRET: operatorSecret, BETTER_AUTH_SECRET: 'request-text-routes-secret-at-least-32-chars',
  });
  const oidcSigning = await loadOidcSigningKeys(JSON.stringify([await generateOidcSigningKey()]));
  const nowIso = () => new Date(now).toISOString();
  const deps = createDeps({ ...env, oidcSigning }, { db, clock: { nowIso } });
  const owner = { sessionId: 'session', userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null };
  app = buildApp({
    ...deps,
    sessionAuthentication: { read: async () => nowIso() },
    authPort: { ...deps.authPort, getAuthenticatedUser: async (headers) => headers.has('cookie') ? owner : null },
  });

  await db.insert(user).values({ id: 'owner', name: 'Owner', email: 'owner@example.test', emailVerified: true });
  await db.insert(organizations).values({ id: 'org', slug: 'org', name: 'Organization', createdAt, updatedAt: createdAt });
  await db.insert(organizationMembers).values({ id: 'organization-owner', organizationId: 'org', userId: 'owner', role: 'owner', createdAt, createdByUserId: 'owner' });
  await db.insert(tenants).values({ id: 'tenant-acme', slug: 'acme', name: 'Workspace', organizationId: 'org', createdAt });
  await db.insert(tenantAdmins).values({ id: 'workspace-owner', tenantId: 'tenant-acme', userId: 'owner', role: 'owner' });
  await db.insert(members).values({ id: 'member', tenantId: 'tenant-acme', userId: 'owner', email: 'owner@example.test', createdAt });
  await db.insert(tenantApiKeys).values({ id: 'workspace-key', tenantId: 'tenant-acme', name: 'Workspace', keyHash: deps.apiKeyCrypto.hash('workspace-key'), createdAt, scopes: null });
  const shopKey = (id: string, mode: 'direct' | 'propose', scopes: (typeof shopManagementKeys.$inferInsert)['scopes']) => ({
    id, tenantId: 'tenant-acme', name: id, keyHash: shopManagementKeyHash(deps.apiKeyCrypto, id, mode), scopes, mode,
    issuedByUserId: 'owner', createdAt, expiresAt, revokedAt: null,
  });
  await db.insert(shopManagementKeys).values([
    shopKey('direct-key', 'direct', ['shop:catalog:read', 'shop:catalog:write', 'shop:orders:read', 'shop:fulfilment:write', 'shop:settings:read', 'shop:settings:write', 'shop:integrations:read', 'shop:integrations:write', 'shop:courses:read', 'shop:coupons:read']),
    shopKey('propose-key', 'propose', ['shop:catalog:read', 'shop:catalog:write', 'shop:orders:read', 'shop:settings:read', 'shop:settings:write', 'shop:integrations:write', 'shop:courses:read', 'shop:courses:write', 'shop:coupons:read', 'shop:coupons:write']),
    { ...shopKey('smoke-key', 'direct', ['shop:catalog:read']), purpose: 'purchase-smoke', expiresAt: '1970-01-01T00:00:00.000Z', purposeExpiresAt: expiresAt },
  ]);
}, 120_000);

beforeEach(() => {
  databaseQuery.mockClear();
});

afterAll(async () => {
  await database?.close();
});

type Route = { method: string; path: string };

const nonPublicRoutes = (): Route[] => {
  const seen = new Set<string>();
  return app.routes.filter((route) => {
    const name = `${route.method} ${route.path}`;
    if (route.method === 'ALL' || route.path.includes('*') || publicRouteManifestEntry(route) !== undefined || seen.has(name)) return false;
    seen.add(name);
    return true;
  });
};

const parametersOf = ({ path }: Route): string[] => [...path.matchAll(/:([A-Za-z]+)/gu)].flatMap(([, name]) => name ?? []);

const addressOf = ({ path }: Route, values: Record<string, string>): string =>
  path.replaceAll(/:([A-Za-z]+)/gu, (_match, name: string) => values[name] ?? existingParents[name] ?? missing);

const request = async (method: string, address: string, caller: string): Promise<Response> => {
  now += 60_000;
  const headers = callers[caller] ?? {};
  return app.request(`http://${headers['host']}${address}`, {
    method,
    headers: { ...headers, ...(method === 'GET' ? {} : { 'content-type': 'application/json' }) },
    ...(method === 'GET' ? {} : { body: '{}' }),
  });
};

const answerOf = async (method: string, address: string, caller: string, value: string) => {
  const response = await request(method, address, caller);
  const decoded = new URLSearchParams(`value=${value}`).get('value') ?? value;
  const body = [encodeURIComponent(value), value, decoded]
    .reduce((text, echoed) => text.replaceAll(echoed, '{value}'), await response.text())
    .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/gu, '{time}')
    .replaceAll(/String must contain at most 200 character\(s\)|An id holds no NUL character/gu, '{refusal}');
  return { status: response.status, contentType: response.headers.get('content-type'), cacheControl: response.headers.get('cache-control'), body };
};

type Answer = Awaited<ReturnType<typeof answerOf>>;

const sameAnswer = (left: Answer, right: Answer): boolean => JSON.stringify(left) === JSON.stringify(right);

const isRefusal = ({ status }: Pick<Answer, 'status'>): boolean => status === 401 || status === 403;

const holdsUnstorableText = (value: unknown): boolean => {
  if (typeof value === 'string') return !storableText(value) || value.includes('\\u0000');
  return typeof value === 'object' && value !== null && !Buffer.isBuffer(value) && Object.values(value).some(holdsUnstorableText);
};

const unstorableTextReachedDatabase = (): boolean => {
  const reached = databaseQuery.mock.calls.some(([, parameters]) => holdsUnstorableText(parameters));
  databaseQuery.mockClear();
  return reached;
};

const queryNamesReadBy = async (route: Route, caller: string): Promise<string[]> => {
  const probe = 'request-text-probe';
  const one = vi.spyOn(HonoRequest.prototype, 'query');
  const many = vi.spyOn(HonoRequest.prototype, 'queries');
  const fromAddress = vi.spyOn(URLSearchParams.prototype, 'get');
  const parsed = vi.spyOn(z.ZodObject.prototype, '_parse');
  try {
    const { status } = await request(route.method, `${addressOf(route, {})}?${probe}=1`, caller);
    if (isRefusal({ status })) return [];
    const inSchemas = parsed.mock.calls.flatMap(([input], index) => {
      const schema = parsed.mock.contexts[index];
      const holdsProbe = z.record(z.unknown()).safeParse(input.data).data?.[probe] !== undefined;
      return holdsProbe && schema instanceof z.ZodObject ? Object.keys(z.record(z.unknown()).parse(schema.shape)) : [];
    });
    const byName = [...one.mock.calls, ...many.mock.calls, ...fromAddress.mock.calls].flatMap(([name]) => name === undefined ? [] : [String(name)]);
    return [...new Set([...inSchemas, ...byName])];
  } finally {
    for (const spy of [one, many, fromAddress, parsed]) spy.mockRestore();
  }
};

describe('request text of every route outside the public set', () => {
  it('reads no path parameter that the database cannot store, except where the schema of the route refuses it', () => {
    const routes = nonPublicRoutes().filter((route) => parametersOf(route).length > 0 && !refusedByTheirSchemas.test(route.path));

    expect(routes.length).toBeGreaterThan(200);
    expect(routes.filter((route) => unstorable.some((value) => {
      const values = Object.fromEntries(parametersOf(route).map((name) => [name, value]));
      return !storableText(app.getPath(new Request(`http://${workspaceHost}${addressOf(route, values)}`, { method: route.method })));
    })).map(({ method, path }) => `${method} ${path}`)).toEqual([]);
  });

  it('answers a path parameter that cannot be stored like a record that does not exist', async () => {
    const wrong: string[] = [];
    const unreached: string[] = [];
    for (const route of nonPublicRoutes()) {
      const name = `${route.method} ${route.path}`;
      for (const parameter of parametersOf(route)) {
        let admitted = refusesMissingRecords.has(name);
        for (const caller of Object.keys(callers)) {
          const answerFor = (value: string) => answerOf(route.method, addressOf(route, { [parameter]: value }), caller, value);
          const ordinary = [await answerFor(missing), await answerFor(malformed), ...(refusedByTheirSchemas.test(route.path) ? [await answerFor(tooLong)] : [])];
          admitted ||= ordinary.some((answer) => !isRefusal(answer));
          databaseQuery.mockClear();
          for (const value of unstorable) {
            const answer = await answerFor(value);
            const reached = unstorableTextReachedDatabase();
            if (reached || !ordinary.some((expected) => sameAnswer(expected, answer))) {
              wrong.push(`${name} :${parameter}=${value} as ${caller}: ${answer.status}, a missing record ${ordinary.map(({ status }) => status).join(' or ')}${reached ? ', reached the database' : ''}`);
            }
          }
        }
        if (!admitted) unreached.push(`${name} :${parameter}`);
      }
    }
    expect(unreached).toEqual([]);
    expect(wrong).toEqual([]);
  }, 300_000);

  it('answers a query parameter that cannot be stored like the same text that can', async () => {
    const wrong: string[] = [];
    const read = new Set<string>();
    for (const route of nonPublicRoutes().filter(({ method, path }) => method === 'GET' || path.includes('/:'))) {
      for (const caller of Object.keys(callers)) {
        const names = await queryNamesReadBy(route, caller);
        if (names.length === 0) continue;
        const address = addressOf(route, {});
        const withoutQuery = await answerOf(route.method, address, caller, missing);
        const asksFor = (other: string) => withoutQuery.status === 400
          && (!withoutQuery.body.includes('fieldErrors') || withoutQuery.body.includes(`"${other}"`));
        for (const name of names) {
          read.add(`${route.method} ${route.path} ?${name}`);
          const others = Object.entries(readableQuery).filter(([other]) => other !== name && names.includes(other) && asksFor(other));
          const answerFor = (value: string) => answerOf(route.method, `${address}?${new URLSearchParams(others)}&${name}=${value}`, caller, value === '%2500' ? '%00' : value);
          const ordinary = await answerFor('%2500');
          databaseQuery.mockClear();
          for (const value of ['%00', '%ED%A0%80']) {
            const answer = await answerFor(value);
            const reached = unstorableTextReachedDatabase();
            if (reached || !sameAnswer(ordinary, answer)) {
              wrong.push(`${route.method} ${route.path} ?${name}=${value} as ${caller}: ${answer.status}, storable text ${ordinary.status}${reached ? ', reached the database' : ''}`);
            }
          }
        }
      }
    }
    expect(read.size).toBeGreaterThan(100);
    expect(wrong).toEqual([]);
  }, 300_000);

  it.each<[Route, string, string]>([
    [API_ROUTES.downloadCopies, `orderId=${missing}&cursor=${createdAt}~`, 'owner on the workspace host'],
    [API_ROUTES.tenantAuditEvents, `cursor=${createdAt}~`, 'owner on the workspace host'],
    [API_ROUTES.emailSends, `cursor=${createdAt}~marketing~`, 'owner on the workspace host'],
    [API_ROUTES.tenantSchedulerRuns, `cursor=${createdAt}~`, 'owner on the workspace host'],
    [API_ROUTES.globalSchedulerRuns, `cursor=${createdAt}~`, 'operator'],
  ])('refuses a cursor of $path whose identifier decodes a second time to a NUL', async ({ method, path }, query, caller) => {
    const statusOf = async (id: string) => (await request(method, `${path}?${query}${id}`, caller)).status;

    expect(await statusOf(missing)).toBe(200);
    expect(await statusOf('%00')).toBe(400);
    expect(await statusOf('%2500')).toBe(400);
    expect(unstorableTextReachedDatabase()).toBe(false);
  });

  it.each([API_ROUTES.listMarketingContacts, API_ROUTES.exportMarketingContacts])('refuses a tag that $path reads from JSON escapes of text that cannot be stored', async ({ method, path }) => {
    const statusOf = async (tag: string) => (await request(method, `${path}?tags=${encodeURIComponent(`["${tag}"]`)}`, 'owner on the workspace host')).status;

    expect(await statusOf('buyers')).toBe(200);
    expect(await statusOf('\\u0000')).toBe(400);
    expect(await statusOf('\\ud800')).toBe(400);
    expect(unstorableTextReachedDatabase()).toBe(false);
  });
});
