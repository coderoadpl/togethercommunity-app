import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';

import { HOSTED_CART_PATH } from '#core/domain/index.js';

import { surfaceKeySchema, type SurfaceKey } from '#core/domain/surface-domain.js';
import { decideSurfacePath, surfacePathOwner, type EffectiveStorefrontMode } from '#core/domain/surface-path.js';

import { createAppRouter } from './app-router.js';
import { EVERY_SURFACE, HostSurfacesContext, type HostSurfaces } from './host-surfaces.js';
import { en } from './i18n/en.js';
import { renderWithProviders } from './test/render.js';
import { server, tenantlessMe } from './test/server.js';
import { ThemeModeProvider } from './theme-mode.js';

const SURFACE_SETS: SurfaceKey[][] = surfaceKeySchema.options.reduce<SurfaceKey[][]>(
  (sets, surface) => [...sets, ...sets.map((set) => [...set, surface])],
  [[]],
);

const WEB_ROUTES_WITHOUT_SURFACE_OWNER = ['/oauth/consent', '/oauth/error', '/platform/sign-in-clients'];

const documentPath = (fullPath: string): string =>
  (fullPath.length > 1 ? fullPath.replace(/\/$/u, '') : fullPath).replaceAll(/\$\w+/gu, 'sample');

const routedPaths = (surfaces: HostSurfaces): string[] =>
  [...new Set(Object.values(createAppRouter(surfaces).routesByPath).map((route) => documentPath(route.fullPath)))].sort();

const tableKeepsOnHost = (surfaces: readonly SurfaceKey[], path: string, storefrontMode: EffectiveStorefrontMode): boolean => {
  const decision = decideSurfacePath({ path, surfaces, storefrontMode });
  return decision.kind === 'serve' || decision.kind === 'home' || (decision.kind === 'redirect' && surfaces.includes(decision.surface));
};

const renderAt = (surfaces: HostSurfaces, path: string) => {
  const router = createAppRouter(surfaces, { history: createMemoryHistory({ initialEntries: [path] }) });
  const navigations: string[] = [];
  router.history.subscribe(({ location }) => navigations.push(location.pathname));
  renderWithProviders(
    <ThemeModeProvider>
      <HostSurfacesContext value={surfaces}>
        <RouterProvider router={router} />
      </HostSurfacesContext>
    </ThemeModeProvider>,
  );
  return Object.assign(router, { navigations });
};

const settledNavigations = async (navigations: readonly string[]): Promise<readonly string[]> => {
  let seen = -1;
  await waitFor(() => {
    const count = navigations.length;
    const settled = count === seen;
    seen = count;
    expect(settled).toBe(true);
  }, { interval: 150, timeout: 3000 });
  return navigations;
};

describe('createAppRouter', () => {
  const everyPath = routedPaths(EVERY_SURFACE);

  it.each(['cart', 'single'] as const)('loads the %s checkout through its lazy route', async (page) => {
    const productId = '00000000-0000-4000-8000-0000000000a2';
    const path = page === 'cart' ? `${HOSTED_CART_PATH}?lines=${productId}.1` : '/checkout/digital-notes';
    server.use(http.get('*/api/public/offer', () => HttpResponse.json({ ok: true, data: {
      tenant: { slug: 'acme', name: 'Acme School' }, contentVersion: 1,
      products: [{ id: productId, slug: 'digital-notes', title: 'Digital notes', description: '', coverUrl: null,
        type: 'digital_download', deliveryMethod: 'pickup', priceCents: 1000, currency: 'PLN',
        prices: [{ id: 'notes-price', kind: 'one_time', interval: null, amountCents: 1000, currency: 'PLN' }] }],
    } })));
    window.history.replaceState(null, '', path);
    renderAt(['checkout'], path);

    expect(await screen.findByRole('heading', { name: page === 'cart' ? en.checkout.cartTitle : 'Digital notes' })).toBeVisible();
    expect(await screen.findByLabelText(en.checkout.emailLabel)).toBeVisible();
    if (page === 'cart') expect(screen.getByTestId(`cart-line-${productId}`)).toBeVisible();
    else expect(screen.queryByTestId(`cart-line-${productId}`)).not.toBeInTheDocument();
    expect(screen.queryByTestId('route-not-found')).not.toBeInTheDocument();
  });

  it('gives every web route an owner in the shared path table, apart from the listed routes without one', () => {
    expect(everyPath.length).toBeGreaterThan(50);
    expect(everyPath.filter((path) => surfacePathOwner(path) === 'unknown')).toEqual(WEB_ROUTES_WITHOUT_SURFACE_OWNER);
  });

  it.each(SURFACE_SETS.map((surfaces) => [surfaces.join('+'), surfaces]))(
    'keeps exactly the routes the shared path table keeps on a %s host',
    (_label, surfaces) => {
      const expected = everyPath.filter((path) => tableKeepsOnHost(surfaces, path, 'off'));

      expect(routedPaths(surfaces)).toEqual(expected);
      expect(everyPath.filter((path) => tableKeepsOnHost(surfaces, path, 'builtin'))).toEqual(expected);
    },
  );

  it('keeps every route for a host the server answers with every surface', () => {
    expect(routedPaths(['studio', 'member', 'storefront', 'checkout'])).toEqual(everyPath);
  });

  it('shows the not-found screen without a way out on a known host that serves no surface', async () => {
    renderAt([], '/');

    expect(await screen.findByTestId('route-not-found')).toBeInTheDocument();
    expect(screen.queryByTestId('route-not-found-start')).not.toBeInTheDocument();
  });

  it('shows the not-found screen for a path owned by a surface the host does not serve', async () => {
    renderAt(['checkout'], '/panel/products');

    expect(await screen.findByTestId('route-not-found')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: en.errors.headingNotFound })).toBeInTheDocument();
    expect(screen.queryByTestId('route-not-found-start')).not.toBeInTheDocument();
  });

  it('shows the not-found screen after in-app navigation into a foreign surface', async () => {
    const router = renderAt(['studio'], '/no-such-page');
    expect(await screen.findByTestId('route-not-found')).toBeInTheDocument();

    await act(() => router.navigate({ to: '/checkout/$productRef', params: { productRef: 'course' } }));

    expect(router.state.location.pathname).toBe('/checkout/course');
    expect(await screen.findByTestId('route-not-found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: en.errors.backToStart })).toHaveAttribute('href', '/panel');
  });

  it('takes the start of a Studio host without the member surface to the panel', async () => {
    const router = renderAt(['studio'], '/');

    await act(() => router.load());

    expect(router.state.location.pathname).toBe('/panel');
    expect(screen.queryByTestId('route-not-found')).not.toBeInTheDocument();
  });

  it('points the way out of the not-found screen to the start of a member host', async () => {
    renderAt(['member'], '/panel');

    expect(await screen.findByRole('link', { name: en.errors.backToStart })).toHaveAttribute('href', '/');
  });

  it.each<[string, SurfaceKey[]]>([['studio', ['studio']], ['studio+checkout', ['studio', 'checkout']]])(
    'ends an account without a role in the workspace on the not-found screen of a %s host',
    async (_label, surfaces) => {
      server.use(tenantlessMe());
      const router = renderAt(surfaces, '/panel');

      expect(await screen.findByTestId('route-not-found')).toBeInTheDocument();
      expect((await settledNavigations(router.navigations)).length).toBeLessThanOrEqual(3);
      expect(screen.getByTestId('route-not-found')).toBeInTheDocument();
    },
  );

  it('sends an account without a role in the workspace from the panel to the start of a host that serves the member area', async () => {
    server.use(tenantlessMe());
    const router = renderAt(['studio', 'member'], '/panel');

    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(await settledNavigations(router.navigations)).toEqual(['/']);
    expect(screen.queryByTestId('route-not-found')).not.toBeInTheDocument();
  });
});
