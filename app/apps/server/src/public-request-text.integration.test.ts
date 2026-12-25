import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { BETTER_AUTH_API_PATH_PATTERN } from '#adapters/auth/create-auth.js';
import { salesLinks } from '#adapters/db/sales-link-schema.js';
import { productPrices, products, spaces, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';
import { storefrontCopyEn } from './storefront-copy.en.js';

const fixedTime = '2026-12-24T10:00:00.000Z';
const workspaceHost = 'acme.localhost';
const storefrontHost = 'shop.example.net';
const missing = 'no-such-record';
const authPrefix = BETTER_AUTH_API_PATH_PATTERN.slice(0, -1);
const json = { 'content-type': 'application/json' };
const form = { 'content-type': 'application/x-www-form-urlencoded' };
const crossOrigin = { origin: 'https://example.com' };
const surveyResponse = JSON.stringify({ score: 5, comment: '', token: 'token', website: '' });

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let app: ReturnType<typeof buildApp>;

const answerOf = async (method: string, path: string, value: string, init: { host?: string; headers?: Record<string, string>; body?: string } = {}) => {
  const { host = workspaceHost } = init;
  const response = await app.request(`http://${host}${path.replace('{value}', value)}`, {
    method, headers: { host, ...init.headers }, ...(init.body === undefined ? {} : { body: init.body }),
  });
  const decodedValue = value.replaceAll(/%%30%30|%0%30/gu, '%00');
  const echoedValue = new RegExp(`${decodedValue.replaceAll('%00', '%2500')}|${decodedValue}|${value}`, 'giu');
  return {
    status: response.status,
    contentType: response.headers.get('content-type'),
    cacheControl: response.headers.get('cache-control'),
    location: response.headers.get('location'),
    body: (await response.text()).replaceAll(/nonce="[^"]*"/gu, '').replaceAll(echoedValue, '{value}'),
  };
};

beforeAll(async () => {
  database = await createTestDatabase('together_public_request_text_it', z.string().url().parse(process.env['DATABASE_URL']));
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: 'http://localhost:48730',
    APP_BASE_DOMAIN: 'localhost', BUILTIN_STOREFRONT: 'enabled',
  }), { db: database.db, clock: { nowIso: () => fixedTime } });
  app = buildApp(deps);
  await database.db.insert(tenants).values({
    id: 'acme', slug: 'acme', name: 'Workspace', createdAt: fixedTime, invoiceVatRatePercent: 23,
    termsUrl: 'https://example.com/terms', privacyUrl: 'https://example.com/privacy',
  });
  await database.db.insert(spaces).values({
    id: 'open-space', tenantId: 'acme', slug: 'open-space', name: 'Open space', visibility: 'members', publicReadOnly: true, createdAt: fixedTime,
  });
  await database.db.insert(products).values({
    id: 'course', tenantId: 'acme', slug: 'course', title: 'Course', description: '', priceCents: 10000, currency: 'EUR', published: true, createdAt: fixedTime,
  });
  await database.db.insert(productPrices).values({
    id: 'course-price', tenantId: 'acme', productId: 'course', kind: 'one_time', amountCents: 10000, currency: 'EUR', createdAt: fixedTime,
  });
  await database.db.insert(salesLinks).values({
    id: 'live-link', tenantId: 'acme', slug: 'live', title: 'Live', heading: 'Live', description: '', productIds: ['course'],
    active: true, listed: true, revision: 1, createdAt: fixedTime, updatedAt: fixedTime,
  });
  await database.db.insert(tenants).values({ id: 'studio', slug: 'studio', name: 'Storefront workspace', createdAt: fixedTime, invoiceVatRatePercent: 23 });
  await database.db.insert(products).values({
    id: 'poster', tenantId: 'studio', slug: 'poster', title: 'Poster', description: '', priceCents: 4900, currency: 'EUR', published: true, createdAt: fixedTime,
  });
  await database.db.insert(productPrices).values({
    id: 'poster-price', tenantId: 'studio', productId: 'poster', kind: 'one_time', amountCents: 4900, currency: 'EUR', createdAt: fixedTime,
  });
  await database.db.insert(salesLinks).values({
    id: 'storefront-link', tenantId: 'studio', slug: 'live', title: 'Live', heading: 'Live', description: '', productIds: ['poster'],
    active: true, listed: true, revision: 1, createdAt: fixedTime, updatedAt: fixedTime,
  });
  for (const [id, domain] of [['d-main', 'example.net'], ['d-shop', storefrontHost]] as const) {
    await deps.tenantDomains.insert('studio', tenantDomainFixture({
      id, tenantId: 'studio', domain, verified: true, providerVerified: true, verifiedAt: fixedTime, createdAt: fixedTime,
    }));
  }
  await deps.surfaceAssignments.replace('studio', [
    { role: 'main', domainId: 'd-main' }, { role: 'storefront', domainId: 'd-shop' },
  ], { id: 'seed-studio', actorUserId: null, at: fixedTime });
});

afterAll(async () => {
  await database?.close();
});

describe('public request text over a real database', () => {
  it.each<[string, string, number, { headers?: Record<string, string>; body?: string }?]>([
    ['GET', '/offer/{value}', 404],
    ['GET', '/offer/{value}?return=https://example.com/back', 404],
    ['GET', '/offer/{value}', 404, { headers: { 'user-agent': 'Twitterbot' } }],
    ['GET', '/offer/live?code={value}', 200],
    ['GET', '/api/public/sales-links/{value}', 404],
    ['POST', '/api/public/sales-links/{value}/checkout', 404, { headers: json, body: '{}' }],
    ['GET', '/api/public/surveys/{value}', 404],
    ['POST', '/api/public/surveys/{value}/submit', 404, { headers: json, body: surveyResponse }],
    ['GET', '/marketing/forms/{value}', 404],
    ['GET', '/marketing/forms/{value}/thanks', 404],
    ['OPTIONS', '/api/public/marketing/forms/{value}/submit', 404],
    ['OPTIONS', '/api/public/marketing/forms/{value}/submit', 404, { headers: crossOrigin }],
    ['POST', '/api/public/marketing/forms/{value}/submit', 404, { headers: json, body: '{}' }],
    ['POST', '/api/public/marketing/forms/{value}/submit', 404, { headers: form, body: 'email=a' }],
    ['POST', '/api/public/marketing/forms/{value}/submit', 404, { headers: { ...json, ...crossOrigin }, body: '{}' }],
    ['GET', '/api/public/courses/{value}/structure', 404],
    ['GET', '/api/public/spaces/{value}/feed', 404],
    ['GET', '/api/public/spaces/open-space/feed?cursor={value}', 200],
    ['GET', '/api/public/spaces/{value}/posts/post', 404],
    ['GET', '/api/public/spaces/open-space/posts/{value}', 404],
    ['GET', '/api/public/spaces/{value}/events', 404],
    ['GET', '/api/public/spaces/{value}/events/event', 404],
    ['GET', '/api/public/spaces/open-space/events/{value}', 404],
    ['GET', '/api/student/lessons/{value}', 401],
    ['GET', '/api/student/lessons/{value}/editions', 401],
    ['GET', '/api/student/lessons/{value}/editions/1', 401],
    ['POST', '/api/webhooks/stripe/{value}', 404, { headers: json, body: '{}' }],
    ['POST', '/api/webhooks/stripe-organization/{value}', 400, { headers: json, body: '{}' }],
    ['POST', '/api/webhooks/ses/{value}', 404, { headers: json, body: '{}' }],
    ['GET', '/u/{value}', 404],
    ['POST', '/u/{value}', 404, { headers: form, body: 'List-Unsubscribe=One-Click' }],
    ['POST', '/u/{value}/confirm', 404, { headers: form, body: '' }],
    ['POST', '/u/{value}/all', 404, { headers: form, body: '' }],
    ['POST', '/u/{value}/preferences', 404, { headers: form, body: '' }],
    ['GET', '/marketing/confirm/{value}', 200],
    ['POST', '/marketing/confirm/{value}', 200, { headers: form, body: '' }],
    ['GET', '/legal/{value}', 404],
    ['GET', '/legal/{value}/v/1', 404],
    ['GET', `${authPrefix}magic-link/verify?token={value}`, 302],
    ['GET', `${authPrefix}callback/google?state={value}&code=code`, 302],
  ])('answers %s %s with an encoded NUL like a value that matches no record (%i)', async (method, path, status, init) => {
    const expected = await answerOf(method, path, missing, init);

    expect(expected.status).toBe(status);
    for (const value of ['%00', 'x%00', '%%30%30', 'x%0%30']) expect(await answerOf(method, path, value, init), value).toEqual(expected);
  });

  it.each(['OPTIONS', 'POST'])('answers a cross-origin %s for a form whose address is not valid text like a missing form', async (method) => {
    const init = { headers: { ...json, ...crossOrigin }, ...(method === 'POST' ? { body: '{}' } : {}) };
    const path = '/api/public/marketing/forms/{value}/submit';
    const expected = await answerOf(method, path, missing, init);

    expect(expected.status).toBe(404);
    for (const value of ['%ED%A0%80', '%FF', '%%30%30', 'x%0%30']) expect(await answerOf(method, path, value, init), value).toEqual(expected);
  });

  it.each(['GET', 'HEAD'])('answers %s of a sales link whose slug cannot be stored with the not-found page on a host without Checkout', async (method) => {
    const init = { host: storefrontHost };
    const path = '/offer/{value}';
    const expected = await answerOf(method, path, missing, init);

    expect(await answerOf(method, path, 'live', init)).toMatchObject({ status: 200, contentType: 'text/html; charset=UTF-8' });
    expect(expected).toMatchObject({ status: 404, contentType: 'text/html; charset=UTF-8', cacheControl: 'no-store' });
    expect(expected.body.includes(storefrontCopyEn.notFoundMessage)).toBe(method === 'GET');
    for (const value of ['%00', 'x%00', '%%30%30', 'x%0%30', '%2500']) expect(await answerOf(method, path, value, init), value).toEqual(expected);
  });

  it.each(['', '/0'])('answers an image address with an identifier that cannot be stored as not found without counting it at position "%s"', async (position) => {
    const path = `/shop/images/products/{value}${position}`;
    const claim = vi.spyOn(deps.rateLimitBuckets, 'claim');
    const claimedScopes = () => claim.mock.calls.map(([{ scope }]) => scope);
    const expected = await answerOf('GET', path, missing);

    expect(expected).toMatchObject({ status: 404, contentType: 'text/html; charset=UTF-8', cacheControl: 'no-store' });
    expect(claimedScopes()).toEqual(['storefront-image:ip']);
    for (const value of ['%00', 'x%00', '%%30%30', 'x%0%30', '%ED%A0%80', 'x%ED%B0%80']) {
      claim.mockClear();
      expect(await answerOf('GET', path, value), value).toEqual(expected);
      expect(claimedScopes(), value).toEqual([]);
    }
    claim.mockRestore();
  });
});
