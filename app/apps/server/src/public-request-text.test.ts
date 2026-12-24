import { Hono } from 'hono';
import { HonoRequest } from 'hono/request';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { API_PATHS } from '#core/contract/index.js';
import {
  downloadCopyQuerySchema,
  emailSendListQuerySchema,
  schedulerRunListQuerySchema,
  tenantAuditEventListQuerySchema,
} from '#core/domain/index.js';

import { shortPercentTexts } from '../testing/short-percent-texts.js';
import { submissionSlug } from './marketing-signup-routes.js';
import { storableParameter, storableRequestPath, withStorableQuery } from './public-request-text.js';

const routes = [
  '/*',
  '/courses',
  '/offer/:slug',
  '/api/public/spaces/:spaceId/posts/:postId',
  '/api/webhooks/ses/:tenantId',
  '/api/orders/:orderId',
  API_PATHS.submitMarketingSignupForm,
  '/api/m2m/shop/courses/:id',
].map((path) => ({ path }));

const requestPath = (request: Request): string => storableRequestPath(request, routes);

const pathOf = (path: string) => requestPath(new Request(`https://example.com${path}`));

const formSlugReader = (app: Hono) => {
  app.post(API_PATHS.submitMarketingSignupForm, (c) => c.json([c.req.param('slug'), submissionSlug(c.req.path)]));
  return async (value: string) => {
    const path = API_PATHS.submitMarketingSignupForm.replace(':slug', value);
    const response = await app.request(`https://example.com${path}`, { method: 'POST' });
    return z.tuple([z.string(), z.string()]).parse(await response.json());
  };
};

const orderIdReader = (app: Hono) => {
  app.get('/api/orders/:orderId', (c) => c.json(c.req.param('orderId')));
  return async (value: string) => z.string().parse(await (await app.request(`https://example.com/api/orders/${value}`)).json());
};

const cursorTime = '2026-12-24T10:00:00.000Z';

const lastPartDecodedByRepository = (cursor: string | undefined): string => decodeURIComponent(cursor?.split('~').at(-1) ?? '');

const decodedOrNull = (text: string): string | null => {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
};

describe('request text', () => {
  it.each([
    ['/offer/%00', '/offer/%2500'],
    ['/offer/x%00y%00', '/offer/x%2500y%2500'],
    ['/api/public/spaces/%00/posts/%00', '/api/public/spaces/%2500/posts/%2500'],
    ['/api/webhooks/ses/%00', '/api/webhooks/ses/%2500'],
    ['/api/orders/order%00id', '/api/orders/order%2500id'],
    ['/offer/%%30%30', '/offer/%2500'],
    ['/offer/x%0%30', '/offer/x%2500'],
    ['/api/public/spaces/%%30%30/posts/x%0%30', '/api/public/spaces/%2500/posts/x%2500'],
    ['/api/orders/%%30%30', '/api/orders/%2500'],
  ])('keeps an encoded NUL in the parameter of the path %s encoded', (path, expected) => {
    expect(pathOf(path)).toBe(expected);
  });

  it.each([
    ['/offer/summer%20sale', '/offer/summer sale'],
    ['/offer/caf%C3%A9', '/offer/caf\u00e9'],
    ['/offer/%2500', '/offer/%2500'],
    ['/offer/%25%30%30', '/offer/%2500'],
    ['/offer/%252500', '/offer/%252500'],
    ['/offer/%ED%A0%80', '/offer/%ED%A0%80'],
    ['/offer/live?code=%00', '/offer/live'],
  ])('reads the path %s as the framework does', (path, expected) => {
    expect(pathOf(path)).toBe(expected);
  });

  it.each([
    ['/courses/%00', '/courses/\u0000'],
    ['/shop/images/products/%00', '/shop/images/products/\u0000'],
    ['/api/orders/%00/unknown', '/api/orders/\u0000/unknown'],
    ['/api/m2m/shop/courses/%00', '/api/m2m/shop/courses/\u0000'],
    ['/api/m2m/shop/courses/%%30%30', '/api/m2m/shop/courses/%00'],
  ])('leaves %s to the check of its own route', (path, expected) => {
    expect(pathOf(path)).toBe(expected);
  });

  it('hands no short value to the handler or the form address check with a NUL and changes no value that holds none', async () => {
    const values = shortPercentTexts();
    const read = formSlugReader(new Hono({ getPath: requestPath }));
    const readByFramework = formSlugReader(new Hono());
    const withNul: string[] = [];
    const changed: string[] = [];
    let valuesFrameworkReadsWithNul = 0;
    for (const value of values) {
      const [frameworkSlug] = await readByFramework(value);
      const slugs = await read(value);
      if (slugs.some((slug) => slug.includes('\u0000'))) withNul.push(value);
      if (frameworkSlug.includes('\u0000')) valuesFrameworkReadsWithNul += 1;
      else if (slugs.some((slug) => slug !== frameworkSlug)) changed.push(value);
    }

    expect(values).toHaveLength(55_986);
    expect(valuesFrameworkReadsWithNul).toBeGreaterThan(0);
    expect(withNul).toEqual([]);
    expect(changed).toEqual([]);
  });

  it('hands no short value to a handler outside the public set with a NUL and changes no value that holds none', async () => {
    const read = orderIdReader(new Hono({ getPath: requestPath }));
    const readByFramework = orderIdReader(new Hono());
    const withNul: string[] = [];
    const changed: string[] = [];
    let valuesFrameworkReadsWithNul = 0;
    for (const value of shortPercentTexts()) {
      const frameworkId = await readByFramework(value);
      const id = await read(value);
      if (id.includes('\u0000')) withNul.push(value);
      if (frameworkId.includes('\u0000')) valuesFrameworkReadsWithNul += 1;
      else if (id !== frameworkId) changed.push(value);
    }

    expect(valuesFrameworkReadsWithNul).toBeGreaterThan(0);
    expect(withNul).toEqual([]);
    expect(changed).toEqual([]);
  });

  it('hands no short query value to either query reader with a NUL and changes no value that holds none', () => {
    const readBoth = (request: Request): string[] => [
      new HonoRequest(request).query('value') ?? '',
      new URL(request.url).searchParams.get('value') ?? '',
    ];
    const withNul: string[] = [];
    const changed: string[] = [];
    let valuesReadWithNul = 0;
    for (const value of shortPercentTexts()) {
      const request = new Request(`https://example.com/api/orders?value=${value}`);
      const original = readBoth(request);
      const storable = readBoth(withStorableQuery(request));
      if (storable.some((text) => text.includes('\u0000'))) withNul.push(value);
      if (original.some((text) => text.includes('\u0000'))) valuesReadWithNul += 1;
      else if (original.some((text, index) => text !== storable[index])) changed.push(value);
    }

    expect(valuesReadWithNul).toBeGreaterThan(0);
    expect(withNul).toEqual([]);
    expect(changed).toEqual([]);
  });

  it.each<[string, (id: string) => string | null]>([
    ['download copies', (id) => {
      const parsed = downloadCopyQuerySchema.safeParse({ orderId: 'order', cursor: `${cursorTime}~${id}` });
      return parsed.success ? parsed.data.cursor?.id ?? '' : null;
    }],
    ['audit events', (id) => {
      const parsed = tenantAuditEventListQuerySchema.safeParse({ cursor: `${cursorTime}~${id}` });
      return parsed.success ? lastPartDecodedByRepository(parsed.data.cursor) : null;
    }],
    ['e-mail sends', (id) => {
      const parsed = emailSendListQuerySchema.safeParse({ cursor: `${cursorTime}~marketing~${id}` });
      return parsed.success ? lastPartDecodedByRepository(parsed.data.cursor) : null;
    }],
    ['scheduler runs', (id) => {
      const parsed = schedulerRunListQuerySchema.safeParse({ cursor: `${cursorTime}~${id}` });
      return parsed.success ? lastPartDecodedByRepository(parsed.data.cursor) : null;
    }],
  ])('refuses every short cursor identifier of %s that decodes to a NUL and no other valid one', (_name, idReadFrom) => {
    const wrong = shortPercentTexts().filter((id) => {
      const decoded = decodedOrNull(id);
      return idReadFrom(id) !== (decoded?.includes('\u0000') === true ? null : decoded);
    });

    expect(wrong).toEqual([]);
  });

  it('writes a NUL character of a parameter as its encoded form', () => {
    expect(storableParameter('SAVE\u0000\u000010')).toBe('SAVE%00%0010');
    expect(storableParameter('SAVE10')).toBe('SAVE10');
  });

  it('returns the same request when its query holds no encoded NUL', () => {
    const request = new Request('https://example.com/callback?state=a%2500&code=b+c');

    expect(withStorableQuery(request)).toBe(request);
  });

  it('keeps the method, headers and body of a request whose query it changes', async () => {
    const changed = withStorableQuery(new Request('https://example.com/verify/x%00?token=%00&next=%2Fa+b', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"kept":true}',
    }));

    expect(changed.url).toBe('https://example.com/verify/x%00?token=%2500&next=%2Fa+b');
    expect(new URL(changed.url).searchParams.get('token')).toBe('%00');
    expect(changed.method).toBe('POST');
    expect(changed.headers.get('content-type')).toBe('application/json');
    expect(await changed.json()).toEqual({ kept: true });
  });
});
