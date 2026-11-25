import { SpanStatusCode } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { organizationAuditEvents, organizationMembers, organizations } from '#adapters/db/schema.js';
import { ok } from '#core/domain/index.js';

import { buildApp } from './app.js';
import { createDeps, type AppDeps } from './composition.js';
import { envSchema } from './env.js';

const at = '2026-11-25T12:00:00.000Z';
const key = 'rk_live_private_value_1234';
const secret = 'whsec_private_signing';
const endpoint = 'we_private_endpoint';
const baseUrl = 'http://localhost:48730';
const path = '/api/organizations/org-1/stripe';
const exporter = new InMemorySpanExporter();
const tracer = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
const logs: string[] = [];
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: AppDeps;
let registrations = 0;

beforeAll(async () => {
  tracer.register();
  database = await createTestDatabase('together_orgstripe_routes_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  deps = createDeps(envSchema.parse({ NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost', PAYMENT_PROVIDER: 'fake', BETTER_AUTH_SECRET: 'organization-stripe-routes-test-secret-32-characters' }), { db: database.db, clock: { nowIso: () => at } });
  deps.logger = { error: (message) => logs.push(message), warn: (message) => logs.push(message) };
  deps.payment = {
    ...deps.payment,
    probeOrganizationStripePermissions: async () => ok([{ resource: 'Webhook Endpoints', permission: 'write', status: 'ok' }]),
    configureOrganizationWebhook: async () => { registrations++; return ok({ webhookEndpointId: endpoint, webhookSecret: secret, apiVersion: '2025-09-30.clover' }); },
    checkOrganizationWebhookEndpoint: async () => ok({ accessible: true }),
    deleteOrganizationWebhookEndpoint: async () => ok({ deleted: true }),
  };
  await database.db.insert(organizations).values(['org-1', 'org-2', 'org-suspended'].map((id) => ({ id, slug: id, name: id, status: id === 'org-suspended' ? 'suspended' as const : 'active' as const, createdAt: at, updatedAt: at })));
  await database.db.insert(organizationMembers).values([
    { id: 'member-owner', organizationId: 'org-1', userId: 'owner', role: 'owner', createdAt: at, createdByUserId: 'operator' },
    { id: 'member-admin', organizationId: 'org-1', userId: 'admin', role: 'admin', createdAt: at, createdByUserId: 'owner' },
    { id: 'member-other', organizationId: 'org-2', userId: 'other', role: 'owner', createdAt: at, createdByUserId: 'operator' },
    { id: 'suspended-owner', organizationId: 'org-suspended', userId: 'owner', role: 'owner', createdAt: at, createdByUserId: 'operator' },
    { id: 'suspended-admin', organizationId: 'org-suspended', userId: 'admin', role: 'admin', createdAt: at, createdByUserId: 'owner' },
  ]);
});
afterAll(async () => { await tracer.shutdown(); await database?.close(); });

const appFor = (userId: string | null, overrides: Partial<AppDeps> = {}) => buildApp({
  ...deps, ...overrides,
  authPort: { ...deps.authPort, getAuthenticatedUser: async () => userId === null ? null : ({ sessionId: `session-${userId}`, userId, email: `${userId}@example.test`, name: userId, emailVerified: true, image: null }) },
});
const request = (userId: string | null, method = 'GET', requestPath = path, body?: unknown, headers: Record<string, string> = {}, overrides: Partial<AppDeps> = {}) => appFor(userId, overrides).request(`${baseUrl}${requestPath}`, {
  method, headers: { host: 'localhost:48730', origin: baseUrl, 'content-type': 'application/json', ...(userId === null ? {} : { cookie: 'better-auth.session_token=test-session' }), ...headers },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const noSecrets = (values: unknown) => {
  const output = JSON.stringify(values);
  for (const value of [key, secret, endpoint]) expect(output).not.toContain(value);
};

describe('organization Stripe HTTP routes', () => {
  it.each(['GET', 'POST', 'DELETE'])('requires a session for %s even when a key is provided', async (method) => {
    const before = registrations;
    for (const headers of [{}, { 'x-api-key': 'shop-management-key' }, { authorization: 'Bearer application-key' }]) {
      const response = await request(null, method, method === 'DELETE' ? `${path}/live` : path, method === 'POST' ? { mode: 'live', restrictedKey: key } : undefined, headers);
      expect(response.status).toBe(401);
    }
    expect(registrations).toBe(before);
  });

  it('permits only owners to configure and remove and hides other organizations', async () => {
    for (const [actor, status] of [['admin', 403], ['other', 404]] as const) {
      const configured = await request(actor, 'POST', path, { mode: 'live', restrictedKey: key });
      expect(configured.status).toBe(status);
      expect((await request(actor, 'DELETE', `${path}/live`)).status).toBe(status);
      noSecrets(await configured.json());
    }
    expect((await request('other')).status).toBe(404);
    expect((await request('owner', 'POST', path, { mode: 'live', restrictedKey: key })).status).toBe(200);
    const status = await request('admin');
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({ ok: true, data: { modes: [{ mode: 'live', maskedKeyPreview: '••••1234', endpointConfigured: true }, { mode: 'test', endpointConfigured: false }] } });
  });

  it('refuses writes during suspension while preserving status reads', async () => {
    const suspendedPath = '/api/organizations/org-suspended/stripe';
    const before = registrations;
    expect((await request('owner', 'POST', suspendedPath, { mode: 'live', restrictedKey: key })).status).toBe(403);
    expect((await request('owner', 'DELETE', `${suspendedPath}/live`)).status).toBe(403);
    expect((await request('admin', 'GET', suspendedPath)).status).toBe(200);
    expect(registrations).toBe(before);
  });

  it('rejects invalid payloads and mode parameters without echoing values', async () => {
    const response = await request('owner', 'POST', path, { mode: key, restrictedKey: key, [secret]: endpoint });
    expect(response.status).toBe(400);
    noSecrets(await response.json());
    const invalidMode = await request('owner', 'DELETE', `${path}/invalid-mode`);
    expect(invalidMode.status).toBe(400);
  });

  it('requires the first-party request origin on writes', async () => {
    expect((await request('owner', 'POST', path, { mode: 'live', restrictedKey: key }, { origin: 'https://foreign.example.test' })).status).toBe(403);
    expect((await request('owner', 'DELETE', `${path}/live`, undefined, { origin: 'https://foreign.example.test' })).status).toBe(403);
  });

  it('keeps secrets out of responses, errors, audit rows, logs and request spans', async () => {
    exporter.reset();
    const configured = await request('owner', 'POST', path, { mode: 'live', restrictedKey: key });
    const rejected = await request('owner', 'POST', path, { mode: 'live', restrictedKey: key }, {}, {
      payment: { ...deps.payment, probeOrganizationStripePermissions: async () => { throw new Error(`${key} ${secret} ${endpoint}`); } },
    });
    expect(configured.status).toBe(200);
    expect(rejected.status).toBeGreaterThanOrEqual(400);
    await tracer.forceFlush();
    const earlierSpans = [...exporter.getFinishedSpans()];
    exporter.reset();
    const uncommittedEndpoint = 'we_uncommitted_private_endpoint';
    const failed = await request('owner', 'POST', path, { mode: 'live', restrictedKey: key }, {}, {
      organizationStripe: { ...deps.organizationStripe, configure: async (_organizationId, input) => {
        await input.register();
        throw new Error(`${key} ${secret} ${uncommittedEndpoint}`);
      } },
      payment: { ...deps.payment, configureOrganizationWebhook: async () => ok({ webhookEndpointId: uncommittedEndpoint, webhookSecret: secret, apiVersion: '2025-09-30.clover' }) },
    });
    expect(failed.status).toBe(500);
    await tracer.forceFlush();
    const failureSpans = exporter.getFinishedSpans();
    const span = failureSpans.find((entry) => entry.name === 'POST /api/organizations/:organizationId/stripe');
    expect(span?.attributes['http.response.status_code']).toBe(500);
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.events.some((event) => event.name === 'exception')).toBe(true);
    const inspected = [await configured.json(), await rejected.json(), await failed.json(), logs,
      await database.db.select().from(organizationAuditEvents),
      [...earlierSpans, ...failureSpans].map(({ name, attributes, events, status }) => ({ name, attributes, events, status })),
    ];
    noSecrets(inspected);
    expect(JSON.stringify(inspected)).not.toContain(uncommittedEndpoint);
    expect((await request('owner', 'DELETE', `${path}/live`)).status).toBe(200);
  });

  it('answers a committed configuration and removal unchanged when the orphan sweep fails and keeps its values out of every trace', async () => {
    const orphan = 'we_private_orphan';
    const failure = `${key} ${secret} ${endpoint} ${orphan}`;
    const sweepFails = { payment: {
      ...deps.payment,
      listOrganizationWebhookEndpoints: async () => { throw new Error(failure); },
    } };
    const deletionFails = { payment: {
      ...deps.payment,
      listOrganizationWebhookEndpoints: async () => ok([{ webhookEndpointId: orphan, createdAt: '2026-11-25T11:00:00.000Z' }]),
      deleteOrganizationWebhookEndpoint: async (input: { webhookEndpointId: string }) => {
        if (input.webhookEndpointId === orphan) throw new Error(failure);
        return ok({ deleted: true });
      },
    } };
    const logged = logs.length;
    exporter.reset();
    const configured = await request('owner', 'POST', path, { mode: 'live', restrictedKey: key }, {}, sweepFails);
    expect(configured.status).toBe(200);
    const configuredBody: unknown = await configured.json();
    expect(configuredBody).toEqual({ ok: true, data: { mode: 'live', maskedKeyPreview: '••••1234', endpointConfigured: true, apiVersion: '2025-09-30.clover', updatedAt: at } });
    const removed = await request('owner', 'DELETE', `${path}/live`, undefined, {}, deletionFails);
    expect(removed.status).toBe(200);
    const removedBody: unknown = await removed.json();
    expect(removedBody).toEqual({ ok: true, data: { removed: true } });
    expect(logs.slice(logged)).toEqual(['[organization-stripe] sweep-incomplete', '[organization-stripe] sweep-incomplete']);
    await tracer.forceFlush();
    const spans = exporter.getFinishedSpans();
    const routeSpans = (name: string) => spans.filter((span) => span.name === name);
    expect(routeSpans('POST /api/organizations/:organizationId/stripe').map((span) => span.attributes['http.response.status_code'])).toEqual([200]);
    expect(routeSpans('DELETE /api/organizations/:organizationId/stripe/:mode').map((span) => span.attributes['http.response.status_code'])).toEqual([200]);
    const trace = JSON.stringify([configuredBody, removedBody, logs,
      await database.db.select().from(organizationAuditEvents),
      spans.map((span) => ({ name: span.name, attributes: span.attributes, events: span.events, status: span.status })),
    ]);
    for (const value of [key, secret, endpoint, orphan]) expect(trace).not.toContain(value);
  });
});
