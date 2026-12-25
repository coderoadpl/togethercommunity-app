import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import {
  EVERY_SURFACE,
  hostRootRedirect,
  hostServesPath,
  HostSurfaceOriginsContext,
  HostSurfacesContext,
  isAccountHost,
  storefrontLink,
  surfaceLink,
  useHostSession,
  useSurfaceLink,
  type HostStorefront,
  type HostSurfaceOrigins,
  type HostSurfaces,
} from './host-surfaces.js';
import { renderWithProviders } from './test/render.js';
import { server } from './test/server.js';

const signedIn = { ok: true, data: { email: 'buyer@example.com' } };

const SessionProbe = () => {
  const session = useHostSession({ enabled: true });
  return <div data-testid="session">{String(session.pending)}</div>;
};

const renderOn = (surfaces: HostSurfaces) =>
  renderWithProviders(
    <HostSurfacesContext value={surfaces}>
      <SessionProbe />
    </HostSurfacesContext>,
  );

describe('host surfaces', () => {
  it('serves every surface route on a host the server answers with every surface', () => {
    expect(isAccountHost(EVERY_SURFACE)).toBe(true);
    expect(hostServesPath(EVERY_SURFACE, '/panel/products')).toBe(true);
    expect(hostServesPath(EVERY_SURFACE, '/checkout/course')).toBe(true);
  });

  it('serves no surface route on a known host that serves no surface', () => {
    expect(isAccountHost([])).toBe(false);
    expect(hostServesPath([], '/panel/products')).toBe(false);
    expect(hostServesPath([], '/checkout/course')).toBe(false);
    expect(hostServesPath([], '/')).toBe(false);
    expect(hostServesPath([], '/legal/terms')).toBe(true);
  });

  it('serves the paths every host serves on a public host', () => {
    expect(isAccountHost(['checkout'])).toBe(false);
    expect(hostServesPath(['checkout'], '/legal/terms')).toBe(true);
    expect(hostServesPath(['checkout'], '/login')).toBe(false);
  });

  it('sends the start of a host to the panel only when the host serves Studio and not the Member area', () => {
    expect(hostRootRedirect(['studio'])).toBe('/panel');
    expect(hostRootRedirect(['studio', 'checkout'])).toBe('/panel');
    expect(hostRootRedirect(EVERY_SURFACE)).toBeNull();
    expect(hostRootRedirect(['checkout'])).toBeNull();
    expect(hostRootRedirect([])).toBeNull();
  });

  it('asks for no session on a host that serves neither Studio nor the Member area', async () => {
    const me = vi.fn(() => HttpResponse.json(signedIn));
    server.use(http.get('/api/me', me));

    renderOn(['checkout', 'storefront']);

    expect(screen.getByTestId('session')).toHaveTextContent('false');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(me).not.toHaveBeenCalled();
  });

  it('asks for no session on a known host that serves no surface', async () => {
    const me = vi.fn(() => HttpResponse.json(signedIn));
    server.use(http.get('/api/me', me));

    renderOn([]);

    expect(screen.getByTestId('session')).toHaveTextContent('false');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(me).not.toHaveBeenCalled();
  });

  it('reads the session on a host that serves an account surface', async () => {
    const me = vi.fn(() => HttpResponse.json(signedIn));
    server.use(http.get('/api/me', me));

    renderOn(['member', 'checkout']);

    expect(screen.getByTestId('session')).toHaveTextContent('true');
    await vi.waitFor(() => expect(me).toHaveBeenCalledOnce());
  });
});

const splitOrigins: HostSurfaceOrigins = {
  studio: 'https://studio.example.com',
  member: 'https://learn.example.com',
  storefront: 'https://shop.example.com',
  checkout: 'https://pay.example.net',
};

const singleHostOrigins: HostSurfaceOrigins = {
  studio: 'https://acme.example.com',
  member: 'https://acme.example.com',
  storefront: 'https://acme.example.com',
  checkout: 'https://acme.example.com',
};

const publicHostOrigins: HostSurfaceOrigins = {
  member: 'https://learn.example.com',
  storefront: 'https://shop.example.com',
  checkout: 'https://pay.example.net',
};

describe('cross-surface links', () => {
  it('keeps every link in the app on a single-host workspace', () => {
    for (const path of ['/panel/products', '/start', '/my/products', '/checkout/course', '/offer/spring', '/login', '/']) {
      expect(surfaceLink(EVERY_SURFACE, singleHostOrigins, path)).toBe(path);
    }
  });

  it('keeps every link in the app on a host missing from the published map', () => {
    for (const path of ['/panel/settings#addresses', '/messages/thread-1', '/checkout/course?return=x']) {
      expect(surfaceLink(EVERY_SURFACE, null, path)).toBe(path);
    }
  });

  it('links Studio and the Member area across their own hosts', () => {
    expect(surfaceLink(['studio'], splitOrigins, '/start')).toBe('https://learn.example.com/start');
    expect(surfaceLink(['studio'], splitOrigins, '/messages/thread-1?draft=1')).toBe('https://learn.example.com/messages/thread-1?draft=1');
    expect(surfaceLink(['studio'], splitOrigins, '/panel/reports')).toBe('/panel/reports');
    expect(surfaceLink(['member'], splitOrigins, '/panel/settings#addresses')).toBe('https://studio.example.com/panel/settings#addresses');
    expect(surfaceLink(['member'], splitOrigins, '/community/space-1')).toBe('/community/space-1');
  });

  it('sends checkout links to a dedicated Checkout host and back', () => {
    expect(surfaceLink(['studio', 'member'], splitOrigins, '/checkout/course')).toBe('https://pay.example.net/checkout/course');
    expect(surfaceLink(['member'], splitOrigins, '/offer/spring')).toBe('https://pay.example.net/offer/spring');
    expect(surfaceLink(['checkout'], publicHostOrigins, '/checkout/course')).toBe('/checkout/course');
    expect(surfaceLink(['checkout'], publicHostOrigins, '/login')).toBe('https://learn.example.com/login');
    expect(surfaceLink(['checkout'], publicHostOrigins, '/')).toBe('https://learn.example.com/');
  });

  it('never links a public host to Studio', () => {
    expect(surfaceLink(['checkout'], publicHostOrigins, '/panel')).toBeNull();
    expect(surfaceLink(['checkout', 'storefront'], publicHostOrigins, '/panel/products')).toBeNull();
  });

  it('builds no link into the storefront, whether its address is external or not', () => {
    for (const origins of [splitOrigins, { ...splitOrigins, storefront: 'https://store.example.org' }]) {
      expect(surfaceLink(['member'], origins, '/shop')).toBeNull();
      expect(surfaceLink(['member'], origins, '/cart')).toBeNull();
      expect(surfaceLink(['member'], origins, '/checkout/course')).toBe('https://pay.example.net/checkout/course');
    }
  });

  it('builds no link when the map has no origin for the owning surface', () => {
    expect(surfaceLink(['member'], null, '/panel')).toBeNull();
    expect(surfaceLink(['studio'], null, '/start')).toBeNull();
  });

  it('refuses a target that is not a path on the site', () => {
    for (const path of ['//evil.example', '/\\evil.example', 'https://evil.example/panel', 'panel', '']) {
      expect(surfaceLink(['member'], splitOrigins, path)).toBeNull();
    }
    expect(surfaceLink(['member'], splitOrigins, '/\t/evil.example/panel')).toBeNull();
  });

  it('reads the origins the tenant gate provides', () => {
    const Probe = () => <span data-testid="link">{useSurfaceLink()('/panel') ?? 'none'}</span>;
    renderWithProviders(
      <HostSurfacesContext value={['member']}>
        <HostSurfaceOriginsContext value={splitOrigins}>
          <Probe />
        </HostSurfaceOriginsContext>
      </HostSurfacesContext>,
    );

    expect(screen.getByTestId('link')).toHaveTextContent('https://studio.example.com/panel');
  });
});

describe('storefront links', () => {
  const linksOf = (storefront: HostStorefront, origins: HostSurfaceOrigins | null = splitOrigins) => ({
    shop: storefrontLink(storefront, origins, { kind: 'catalogue' }),
    product: storefrontLink(storefront, origins, { kind: 'product', slug: 'desk-stand' }),
    bundle: storefrontLink(storefront, origins, { kind: 'bundle' }),
  });

  it('opens the catalogue and the product page on the Storefront origin with the built-in storefront', () => {
    expect(linksOf({ mode: 'builtin', externalOrigin: null })).toEqual({
      shop: 'https://shop.example.com/shop',
      product: 'https://shop.example.com/p/desk-stand',
      bundle: null,
    });
  });

  it('stays absolute on a host that serves every surface', () => {
    expect(linksOf({ mode: 'builtin', externalOrigin: null }, singleHostOrigins)).toEqual({
      shop: 'https://acme.example.com/shop',
      product: 'https://acme.example.com/p/desk-stand',
      bundle: null,
    });
  });

  it('keeps a slug inside one path segment of the Storefront origin', () => {
    expect(storefrontLink({ mode: 'builtin', externalOrigin: null }, splitOrigins, { kind: 'product', slug: '//evil.example/a?b#c' }))
      .toBe('https://shop.example.com/p/%2F%2Fevil.example%2Fa%3Fb%23c');
  });

  it('opens the external address for every link', () => {
    const address = 'https://store.example.org/';

    expect(linksOf({ mode: 'external', externalOrigin: 'https://store.example.org' })).toEqual({ shop: address, product: address, bundle: address });
  });

  it.each<{ name: string; storefront: HostStorefront; origins?: null }>([
    { name: 'an external storefront without an address', storefront: { mode: 'external', externalOrigin: null } },
    { name: 'a deployment with the built-in storefront switched off', storefront: undefined },
    { name: 'a host without published origins', storefront: { mode: 'builtin', externalOrigin: null }, origins: null },
    { name: 'a script address', storefront: { mode: 'external', externalOrigin: 'javascript:alert(document.domain)' } },
    { name: 'a data address', storefront: { mode: 'external', externalOrigin: 'data:text/html,<script>alert(1)</script>' } },
  ])('builds no link for $name', ({ storefront, origins }) => {
    expect(linksOf(storefront, origins === null ? null : splitOrigins)).toEqual({ shop: null, product: null, bundle: null });
  });
});
