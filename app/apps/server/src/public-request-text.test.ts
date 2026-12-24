import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { API_PATHS } from '#core/contract/index.js';

import { submissionSlug } from './marketing-signup-routes.js';
import { publicRequestPath, storableParameter, withStorableQuery } from './public-request-text.js';

const pathOf = (path: string) => publicRequestPath(new Request(`https://example.com${path}`));

const valuesUpToLength = (alphabet: string[], maxLength: number): string[] => {
  const values: string[] = [];
  let ofLength = [''];
  for (let length = 1; length <= maxLength; length += 1) {
    ofLength = ofLength.flatMap((value) => alphabet.map((character) => value + character));
    values.push(...ofLength);
  }
  return values;
};

const formSlugReader = (app: Hono) => {
  app.post(API_PATHS.submitMarketingSignupForm, (c) => c.json([c.req.param('slug'), submissionSlug(c.req.path)]));
  return async (value: string) => {
    const path = API_PATHS.submitMarketingSignupForm.replace(':slug', value);
    const response = await app.request(`https://example.com${path}`, { method: 'POST' });
    return z.tuple([z.string(), z.string()]).parse(await response.json());
  };
};

describe('public request text', () => {
  it.each([
    ['/offer/%00', '/offer/%2500'],
    ['/offer/x%00y%00', '/offer/x%2500y%2500'],
    ['/api/public/spaces/%00/posts/%00', '/api/public/spaces/%2500/posts/%2500'],
    ['/api/webhooks/ses/%00', '/api/webhooks/ses/%2500'],
    ['/offer/%%30%30', '/offer/%2500'],
    ['/offer/x%0%30', '/offer/x%2500'],
    ['/api/public/spaces/%%30%30/posts/x%0%30', '/api/public/spaces/%2500/posts/x%2500'],
  ])('keeps an encoded NUL in the parameter of the public path %s encoded', (path, expected) => {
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
  ])('reads the public path %s as the framework does', (path, expected) => {
    expect(pathOf(path)).toBe(expected);
  });

  it.each([
    ['/courses/%00', '/courses/\u0000'],
    ['/shop/images/products/%00', '/shop/images/products/\u0000'],
    ['/api/orders/order%00id', '/api/orders/order\u0000id'],
  ])('leaves %s to the check of its own route', (path, expected) => {
    expect(pathOf(path)).toBe(expected);
  });

  it('hands no short value to the handler or the form address check with a NUL and changes no value that holds none', async () => {
    const values = valuesUpToLength(['%', '0', '2', '3', '5', 'a'], 6);
    const read = formSlugReader(new Hono({ getPath: publicRequestPath }));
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
