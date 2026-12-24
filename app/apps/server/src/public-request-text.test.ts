import { describe, expect, it } from 'vitest';

import { storableParameter, storableRequestPath, withStorableQuery } from './public-request-text.js';

const routes = [
  '/*',
  '/courses',
  '/offer/:slug',
  '/api/public/spaces/:spaceId/posts/:postId',
  '/api/webhooks/ses/:tenantId',
  '/api/orders/:orderId',
  '/api/m2m/shop/courses/:id',
].map((path) => ({ path }));

const pathOf = (path: string) => storableRequestPath(new Request(`https://example.com${path}`), routes);

describe('request text', () => {
  it.each([
    ['/offer/%00', '/offer/%2500'],
    ['/offer/x%00y%00', '/offer/x%2500y%2500'],
    ['/api/public/spaces/%00/posts/%00', '/api/public/spaces/%2500/posts/%2500'],
    ['/api/webhooks/ses/%00', '/api/webhooks/ses/%2500'],
    ['/api/orders/order%00id', '/api/orders/order%2500id'],
  ])('keeps an encoded NUL in the parameter of the path %s encoded', (path, expected) => {
    expect(pathOf(path)).toBe(expected);
  });

  it.each([
    ['/offer/summer%20sale', '/offer/summer sale'],
    ['/offer/caf%C3%A9', '/offer/caf\u00e9'],
    ['/offer/%2500', '/offer/%2500'],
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
  ])('leaves %s to the check of its own route', (path, expected) => {
    expect(pathOf(path)).toBe(expected);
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
