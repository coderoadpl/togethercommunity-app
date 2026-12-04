import { createBuyerConversationRepository } from '#adapters/db/buyer-conversations.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { marketingContacts, tenants } from '#adapters/db/schema.js';
import { createHash, createHmac, hkdfSync } from 'node:crypto';
import { BETTER_AUTH_PASSWORD_SIGN_IN_PATH } from '#adapters/auth/create-auth.js';
import { signInTimingMiddleware } from './sign-in-timing.js';
import { SpanStatusCode } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type ReadableSpan,
} from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { err, internal, validation, type Identity } from '#core/domain/index.js';

import { buyerContactRevision } from '#adapters/db/buyer-timeline-owner.js';
import { recordAppError, recordException, telemetryMiddleware } from './telemetry.js';

const exporter = new InMemorySpanExporter();
const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });

const identity: Identity = {
  userId: 'user-1',
  email: 'creator@together.dev',
  name: 'Demo',
  emailVerified: true,
  tenantAccess: 'staff',
  tenantId: 'tenant-1',
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole: 'owner',
  memberId: null,
  image: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
};

type Vars = { Variables: { identity?: Identity } };

const QUERY_FAILURE = 'Failed query: select "email" from "members" where "email" = $1\nparams: buyer@example.test';
const QUERY_FAILURE_WITHOUT_PARAMS = 'Failed query: select "email" from "members" where "email" = $1';

const buildProbeApp = () => {
  const app = new Hono<Vars>();
  app.use('*', telemetryMiddleware);
  app.onError((error) => {
    recordException(error);
    return new Response(JSON.stringify(err(internal())), { status: 500 });
  });
  app.get('/api/products', (c) => {
    c.set('identity', identity);
    return c.json({ ok: true, data: { products: [] } });
  });
  app.get('/api/reports/member-activity', (c) => c.json({ members: [{ email: 'report-member@example.test' }] }));
  app.get('/api/boom', () => {
    throw new Error('kaboom');
  });
  app.get('/api/boom-query', () => {
    throw Object.assign(new Error(QUERY_FAILURE), { code: 'query_failed' });
  });
  app.get('/api/boom-query-stack/:shape', (c) => {
    const error = new Error(QUERY_FAILURE);
    error.stack =
      c.req.param('shape') === 'repeated'
        ? `Error: ${QUERY_FAILURE}\n    at first\nError: ${QUERY_FAILURE}\n    at second`
        : 'Error: custom stack\n    at first';
    throw Object.assign(error, { code: 23505 });
  });
  app.get('/api/boom-numeric-message', () => {
    throw Object.assign(new Error('placeholder'), { message: 42 });
  });
  app.get('/api/boom-stack-params/:shape', (c) => {
    const shape = c.req.param('shape');
    const error = new Error(shape === 'cause' ? 'Saving the member failed' : QUERY_FAILURE);
    error.stack =
      shape === 'cause'
        ? `Error: Saving the member failed\n    at first\nCaused by: ${QUERY_FAILURE}\n    at second`
        : `Error: ${QUERY_FAILURE_WITHOUT_PARAMS}\n    params: buyer@example.test\n    at first\n${QUERY_FAILURE}`;
    throw error;
  });
  app.get('/api/boom-type/:source/:message', (c) => {
    const error = new Error(c.req.param('message') === 'query' ? QUERY_FAILURE : 'kaboom');
    const type = 'query_failed\nparams: buyer@example.test';
    throw c.req.param('source') === 'code' ? Object.assign(error, { code: type }) : Object.assign(error, { name: type });
  });
  app.get('/api/boom-unreadable/:field', (c) => {
    const field = c.req.param('field');
    const error = Object.assign(new Error('kaboom'), { code: 'query_failed', stack: 'Error: kaboom\n    at first' });
    Object.defineProperty(error, field, {
      get: () => {
        throw new Error('unreadable');
      },
    });
    throw error;
  });
  app.get('/api/query-answer', () => {
    recordAppError(validation(QUERY_FAILURE));
    return new Response(JSON.stringify(err(validation('Invalid input'))), { status: 400 });
  });
  app.get('/u/:token', (c) => c.text(c.req.param('token')));
  app.post('/api/webhooks/ses/:webhookToken', (c) => c.text(c.req.param('webhookToken')));
  app.post('/marketing/confirm/:token', (c) => c.text(c.req.param('token')));
  app.all('/api/*', (c) => c.json({ ok: false }, 404));
  app.get('*', (c) => c.text(`redirect ${c.req.path}`, 404));
  app.get('*', (c) => c.text(`preview ${c.req.path}`, 404));
  return app;
};

const soleSpan = async (): Promise<ReadableSpan> => {
  await provider.forceFlush();
  const spans = exporter.getFinishedSpans();
  expect(spans).toHaveLength(1);
  const [span] = spans;
  if (!span) throw new Error('expected exactly one span');
  return span;
};

beforeAll(() => {
  provider.register();
});

afterEach(() => {
  exporter.reset();
});

afterAll(async () => {
  await provider.shutdown();
});

describe('telemetryMiddleware', () => {
  it('keeps report response emails, exclusion filters and API keys out of telemetry', async () => {
    const response = await buildProbeApp().request('/api/reports/member-activity?excludeEmailPatterns=private@example.test', { headers: { 'x-api-key': 'report-secret' } });
    expect(response.status).toBe(200);
    const span = await soleSpan();
    const logged = JSON.stringify({ attributes: span.attributes, events: span.events, status: span.status, name: span.name });
    expect(logged).not.toContain('example.test');
    expect(logged).not.toContain('report-secret');
    expect(logged).not.toContain('excludeEmailPatterns');
  });

  it('emits exactly one wide event per request with the expected attributes', async () => {
    const response = await buildProbeApp().request('/api/products');
    expect(response.status).toBe(200);

    const span = await soleSpan();
    expect(span.name).toBe('GET /api/products');
    expect(span.attributes['http.request.method']).toBe('GET');
    expect(span.attributes['url.path']).toBeUndefined();
    expect(span.attributes['http.route']).toBe('/api/products');
    expect(span.attributes['http.response.status_code']).toBe(200);
    expect(typeof span.attributes['http.server.duration_ms']).toBe('number');
    expect(span.attributes['app.user.id']).toBe('user-1');
    expect(span.attributes['app.tenant.id']).toBe('tenant-1');
    expect(span.attributes['app.tenant.slug']).toBe('acme');
  });

  it('continues an incoming W3C traceparent as the same trace', async () => {
    const traceId = '0af7651916cd43dd8448eb211c80319c';
    await buildProbeApp().request('/api/products', {
      headers: { traceparent: `00-${traceId}-b7ad6b7169203331-01` },
    });

    const span = await soleSpan();
    expect(span.spanContext().traceId).toBe(traceId);
  });

  it('records the exception and a 500 status on an unhandled throw', async () => {
    const response = await buildProbeApp().request('/api/boom');
    expect(response.status).toBe(500);

    const span = await soleSpan();
    expect(span.name).toBe('GET /api/boom');
    expect(span.attributes['url.path']).toBeUndefined();
    expect(span.attributes['http.response.status_code']).toBe(500);
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.events.some((event) => event.name === 'exception')).toBe(true);
  });

  it('records a thrown query failure without its parameters', async () => {
    const response = await buildProbeApp().request('/api/boom-query');
    expect(response.status).toBe(500);

    const span = await soleSpan();
    const exception = span.events.find((event) => event.name === 'exception');
    expect(exception?.attributes?.['exception.type']).toBe('query_failed');
    expect(exception?.attributes?.['exception.message']).toBe(QUERY_FAILURE_WITHOUT_PARAMS);
    expect(String(exception?.attributes?.['exception.stacktrace'])).toContain(`Error: ${QUERY_FAILURE_WITHOUT_PARAMS}\n    at `);
    expect(JSON.stringify({ attributes: span.attributes, events: span.events, status: span.status })).not.toContain('example.test');
  });

  it.each([
    {
      shape: 'repeated',
      stacktrace: `Error: ${QUERY_FAILURE_WITHOUT_PARAMS}\n    at first\nError: ${QUERY_FAILURE_WITHOUT_PARAMS}\n    at second`,
    },
    { shape: 'custom', stacktrace: undefined },
  ])('records a query failure with a $shape stack without its parameters', async ({ shape, stacktrace }) => {
    const response = await buildProbeApp().request(`/api/boom-query-stack/${shape}`);
    expect(response.status).toBe(500);

    const span = await soleSpan();
    const exception = span.events.find((event) => event.name === 'exception');
    expect(exception?.attributes?.['exception.type']).toBe('23505');
    expect(exception?.attributes?.['exception.message']).toBe(QUERY_FAILURE_WITHOUT_PARAMS);
    expect(exception?.attributes?.['exception.stacktrace']).toBe(stacktrace);
    expect(JSON.stringify({ attributes: span.attributes, events: span.events, status: span.status })).not.toContain('example.test');
  });

  it('records a thrown error whose message is not a string without a message', async () => {
    const response = await buildProbeApp().request('/api/boom-numeric-message');
    expect(response.status).toBe(500);

    const span = await soleSpan();
    const exceptions = span.events.filter((event) => event.name === 'exception');
    expect(exceptions).toHaveLength(1);
    expect(exceptions[0]?.attributes?.['exception.type']).toBe('Error');
    expect(exceptions[0]?.attributes?.['exception.message']).toBeUndefined();
  });

  it.each([
    { shape: 'cause', message: 'Saving the member failed' },
    { shape: 'reformatted', message: QUERY_FAILURE_WITHOUT_PARAMS },
  ])('leaves out a $shape stack that still holds query parameters', async ({ shape, message }) => {
    const response = await buildProbeApp().request(`/api/boom-stack-params/${shape}`);
    expect(response.status).toBe(500);

    const span = await soleSpan();
    const exception = span.events.find((event) => event.name === 'exception');
    expect(exception?.attributes?.['exception.message']).toBe(message);
    expect(exception?.attributes?.['exception.stacktrace']).toBeUndefined();
    expect(JSON.stringify({ attributes: span.attributes, events: span.events, status: span.status })).not.toContain('example.test');
  });

  it.each([
    { source: 'code', message: 'plain' },
    { source: 'code', message: 'query' },
    { source: 'name', message: 'plain' },
    { source: 'name', message: 'query' },
  ])('records the fallback type for a $source holding query parameters with a $message message', async ({ source, message }) => {
    const response = await buildProbeApp().request(`/api/boom-type/${source}/${message}`);
    expect(response.status).toBe(500);

    const span = await soleSpan();
    const exception = span.events.find((event) => event.name === 'exception');
    expect(exception?.attributes?.['exception.type']).toBe('Error');
    expect(JSON.stringify({ attributes: span.attributes, events: span.events, status: span.status })).not.toContain('example.test');
  });

  it.each(['message', 'stack', 'code'])('keeps the error answer when the thrown error %s cannot be read', async (field) => {
    const response = await buildProbeApp().request(`/api/boom-unreadable/${field}`);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(err(internal()));

    const span = await soleSpan();
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    const exceptions = span.events.filter((event) => event.name === 'exception');
    expect(exceptions).toHaveLength(1);
    expect(exceptions[0]?.attributes).toEqual({ 'exception.type': 'Error' });
  });

  it('does not read the name of a thrown error that has a code', async () => {
    const response = await buildProbeApp().request('/api/boom-unreadable/name');
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(err(internal()));

    const span = await soleSpan();
    const exception = span.events.find((event) => event.name === 'exception');
    expect(exception?.attributes?.['exception.type']).toBe('query_failed');
    expect(exception?.attributes?.['exception.message']).toBe('kaboom');
  });

  it('records a returned error status without its query parameters', async () => {
    const response = await buildProbeApp().request('/api/query-answer');
    expect(response.status).toBe(400);

    const span = await soleSpan();
    expect(span.attributes['app.error.code']).toBe('validation');
    expect(span.status).toEqual({ code: SpanStatusCode.ERROR, message: QUERY_FAILURE_WITHOUT_PARAMS });
  });

  it.each([
    { method: 'GET', path: '/u/live-unsubscribe-token', template: '/u/:token' },
    { method: 'POST', path: '/marketing/confirm/live-consent-token', template: '/marketing/confirm/:token' },
    { method: 'POST', path: '/api/webhooks/ses/live-ses-webhook-token', template: '/api/webhooks/ses/:webhookToken' },
  ])('redacts path tokens for $method $template', async ({ method, path, template }) => {
    const response = await buildProbeApp().request(path, { method });
    expect(response.status).toBe(200);

    const span = await soleSpan();
    expect(span.name).toBe(`${method} ${template}`);
    expect(span.attributes['url.path']).toBeUndefined();
    expect(span.attributes['http.route']).toBe(template);
    expect(span.name).not.toContain('live-');
    expect(String(span.attributes['url.path'])).not.toContain('live-');
  });

  it('omits route attributes when only catch-all routes match', async () => {
    const response = await buildProbeApp().request('/api/unknown/live-api-token');
    expect(response.status).toBe(404);

    const span = await soleSpan();
    expect(span.name).toBe('GET');
    expect(span.attributes['url.path']).toBeUndefined();
    expect(span.attributes['http.route']).toBeUndefined();
    expect(span.name).not.toContain('live-');
  });
});


it('records only an email hash and uniform sign-in outcome codes', async () => {
  const app = new Hono();
  app.use('*', telemetryMiddleware);
  app.use('*', signInTimingMiddleware('test-sign-in-telemetry-secret'));
  app.post(BETTER_AUTH_PASSWORD_SIGN_IN_PATH, (c) => c.json({ error: 'invalid_credentials' }, 401));
  await app.request(BETTER_AUTH_PASSWORD_SIGN_IN_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: '  Member@Example.com  ', password: 'secret-password', callbackURL: 'https://example.com/private-link' }),
  });
  const span = await soleSpan();
  expect(span.attributes['auth.email_hash']).toBe(
    createHmac('sha256', Buffer.from(hkdfSync('sha256', 'test-sign-in-telemetry-secret', '', 'together:sign-in-telemetry:email-hash:v1', 32))).update('member@example.com').digest('hex'),
  );
  expect(span.attributes['auth.email_hash']).not.toBe(createHash('sha256').update('member@example.com').digest('hex'));
  expect(span.attributes['auth.email_hash']).not.toBe(createHmac('sha256', 'test-sign-in-telemetry-secret').update('member@example.com').digest('hex'));
  expect(span.attributes['auth.outcome']).toBe('rejected');
  expect(span.attributes['auth.reason']).toBe('invalid_credentials');
  const serialized = JSON.stringify(span.attributes);
  expect(serialized).not.toContain('Member@Example.com');
  expect(serialized).not.toContain('secret-password');
  expect(serialized).not.toContain('private-link');
});

it('omits the note and its author from a failed insert exception and exported span', async () => {
  const baseUrl = process.env['DATABASE_URL'];
  if (baseUrl === undefined) throw new Error('A base database is required');
  const fixture = await createTestDatabase('together_buyer_note_telemetry', baseUrl);
  try {
    const at = '2026-11-25T10:00:00.000Z';
    const tenantId = 'note-telemetry';
    const id = 'contact';
    const body = 'Distinctive private note 4058';
    const authorEmail = 'hidden-author@example.test';
    await fixture.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', createdAt: at });
    await fixture.db.insert(marketingContacts).values({ id, tenantId, email: 'buyer@example.test', emailHmac: 'hash', createdAt: at, updatedAt: at });
    await fixture.db.execute('alter table buyer_conversation_entries add constraint buyer_note_insert_probe check (false) not valid');
    const repo = createBuyerConversationRepository(fixture.db);
    const app = new Hono();
    const errors: Error[] = [];
    app.use('*', telemetryMiddleware);
    app.onError((error) => {
      errors.push(error);
      recordException(error);
      return new Response(null, { status: 500 });
    });
    app.post('/notes', async (c) => {
      const result = await repo.addNote(tenantId, { scope: 'contact', id }, { body, at, authorUserId: 'staff', authorEmail,
        ownerRevision: buyerContactRevision(id, false, 0, null, false) });
      return c.json(result);
    });
    expect((await app.request('/notes', { method: 'POST' })).status).toBe(500);
    const span = await soleSpan();
    expect(errors).toHaveLength(1);
    const [error] = errors;
    expect(error?.message).toBe('Buyer conversation write failed (check violation: buyer_note_insert_probe)');
    expect(error?.cause).toBeUndefined();
    expect(span.events).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'exception' })]));
    const recorded = JSON.stringify({ stack: error?.stack, attributes: span.attributes, events: span.events, status: span.status });
    expect(recorded).not.toContain(body);
    expect(recorded).not.toContain(authorEmail);
  } finally {
    await fixture.close();
  }
});
