import { useQuery } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { actions } from '../../api.js';
import { en } from '../../i18n/en.js';
import { pl } from '../../i18n/pl.js';
import {
  hostHasTenantSubdomain,
  isConfiguredBaseDomainHost,
  isTenantHost,
  tenantUrl,
  usesPlatformAuthSurface,
} from '../../lib/tenant.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import type { SurfaceKey } from '#core/domain/surface-domain.js';

import { useHostSurfaces, useStorefrontLink, useSurfaceLink } from '../../host-surfaces.js';
import { TenantGate } from './TenantNotFoundPage.js';

const children = <div>APP</div>;

const okOffer = () =>
  http.get('/api/public/offer', () =>
    HttpResponse.json({ ok: true, data: { tenant: { slug: 'acme', name: 'Acme' }, contentVersion: 1, products: [] } }));

const anonymousMe = () =>
  http.get('/api/me', () =>
    HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 }));

const emptyNavigation = () =>
  http.get('/api/public/navigation', () =>
    HttpResponse.json({ ok: true, data: { navigation: { defaultHomeSpaceId: null, spaces: [], courses: [], lockedSpaces: [] } } }));

const hostSurfaces = (surfaces: SurfaceKey[]) =>
  http.get('/api/public/surfaces', () =>
    HttpResponse.json({ ok: true, data: {
      surfaces,
      origins: { member: 'https://acme.example.com', storefront: 'https://shop.example.net', checkout: 'https://pay.example.org' },
    } }));

const SurfacesProbe = () => <div data-testid="host-surfaces">{useHostSurfaces().join(',')}</div>;

const SignInLinkProbe = () => <a href={useSurfaceLink()('/login') ?? undefined}>sign in</a>;

const ShopLinkProbe = () => <a href={useStorefrontLink()({ kind: 'catalogue' }) ?? undefined}>shop</a>;

const deferred = () => {
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
};

afterEach(() => vi.unstubAllEnvs());

describe('tenantUrl', () => {
  it('uses the configured base domain on the apex host', () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'example.com');

    expect(tenantUrl('acme', new URL('https://example.com'))).toBe(
      'https://acme.example.com',
    );
  });

  it('keeps a bare hostname intact without a configured base domain', () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', '');

    expect(tenantUrl('acme', new URL('https://example.com'))).toBe(
      'https://acme.example.com',
    );
  });

  it('uses the configured base domain on a tenant subdomain and preserves the port', () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'example.com');

    expect(tenantUrl('studio', new URL('https://acme.example.com:8443'))).toBe(
      'https://studio.example.com:8443',
    );
  });

  it('keeps the localhost fallback for local development', () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', '');

    expect(tenantUrl('studio', new URL('http://acme.localhost:48731'))).toBe(
      'http://studio.localhost:48731',
    );
  });

  it('infers the base from a tenant-shaped host without configuration', () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', '');

    expect(tenantUrl('studio', new URL('https://acme.preview.example'))).toBe(
      'https://studio.preview.example',
    );
  });

  it('uses the configured platform base domain from a custom domain', () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'example.com');

    expect(tenantUrl('acme', new URL('https://community.customer.example'))).toBe(
      'https://acme.example.com',
    );
  });

  it('keeps tenant links on the configured base domain from the start host', () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'example.com');

    expect(tenantUrl('acme', new URL('https://start.example.com'))).toBe(
      'https://acme.example.com',
    );
  });
});

describe('platform host helpers', () => {
  it('recognizes both the configured base domain and its start host', () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'example.com');

    expect(isConfiguredBaseDomainHost('example.com')).toBe(true);
    expect(isConfiguredBaseDomainHost('START.EXAMPLE.COM')).toBe(true);
    expect(isConfiguredBaseDomainHost('acme.example.com')).toBe(false);
  });

  it('uses the platform auth surface on the base and start hosts only', () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'example.com');

    expect(usesPlatformAuthSurface('example.com')).toBe(true);
    expect(usesPlatformAuthSurface('start.example.com')).toBe(true);
    expect(usesPlatformAuthSurface('acme.example.com')).toBe(false);
  });

  it('keeps the existing single-tenant platform fallback without configuration', () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', '');

    expect(isConfiguredBaseDomainHost('start.example.com')).toBe(false);
    expect(usesPlatformAuthSurface('start.example.com')).toBe(true);
  });
});

describe('hostHasTenantSubdomain', () => {
  it('is false on the configured apex domain', () => {
    expect(hostHasTenantSubdomain('example.com', 'example.com')).toBe(false);
  });

  it('is true for a single-label tenant subdomain', () => {
    expect(hostHasTenantSubdomain('acme.example.com', 'example.com')).toBe(true);
  });

  it('is false on the derived platform host', () => {
    expect(hostHasTenantSubdomain('start.example.com', 'example.com')).toBe(false);
  });

  it('supports the localhost fallback', () => {
    expect(hostHasTenantSubdomain('acme.localhost', 'localhost')).toBe(true);
  });

  it('ignores custom domains and multi-label tenant hosts', () => {
    expect(hostHasTenantSubdomain('community.customer.example', 'example.com')).toBe(false);
    expect(hostHasTenantSubdomain('a.b.example.com', 'example.com')).toBe(false);
  });
});

describe('isTenantHost', () => {
  it.each([
    ['example.com', false],
    ['start.example.com', false],
    ['acme.example.com', true],
    ['courses.example.org', true],
  ])('classifies %s with a configured base domain', (hostname, expected) => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'example.com');

    expect(isTenantHost(hostname)).toBe(expected);
  });

  it('does not treat a custom-looking host as a tenant without a configured base domain', () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', '');

    expect(isTenantHost('courses.example.org')).toBe(false);
    expect(isTenantHost('acme.localhost')).toBe(true);
  });
});

describe('TenantGate', () => {
  it('renders the app on the apex domain without probing', () => {
    renderWithProviders(<TenantGate hostname="localhost">{children}</TenantGate>);
    expect(screen.getByText('APP')).toBeInTheDocument();
  });

  it('renders the app on the platform host without probing', () => {
    renderWithProviders(<TenantGate hostname="start.localhost">{children}</TenantGate>);
    expect(screen.getByText('APP')).toBeInTheDocument();
  });

  it('renders the app on a bare host without a configured base domain without probing', () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', '');
    const probe = vi.fn(() =>
      HttpResponse.json({ ok: false, error: { code: 'tenant_not_found', message: 'no such tenant' } }, { status: 404 }),
    );
    server.use(http.get('/api/public/offer', probe));

    renderWithProviders(<TenantGate hostname="example.org">{children}</TenantGate>);

    expect(screen.getByText('APP')).toBeInTheDocument();
    expect(probe).not.toHaveBeenCalled();
  });

  it('probes a custom domain and shows a friendly 404 when its tenant fails to resolve', async () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'example.com');
    const probe = vi.fn(() =>
      HttpResponse.json({ ok: false, error: { code: 'tenant_not_found', message: 'no such tenant' } }, { status: 404 }),
    );
    server.use(http.get('/api/public/offer', probe), anonymousMe());

    renderWithProviders(<TenantGate hostname="courses.example.org" pathname="/panel">{children}</TenantGate>);

    expect(await screen.findByTestId('tenant-not-found')).toBeInTheDocument();
    expect(probe).toHaveBeenCalledOnce();
    expect(screen.queryByText('APP')).not.toBeInTheDocument();
  });

  it('renders the app when the tenant subdomain resolves', async () => {
    server.use(okOffer(), anonymousMe());
    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/panel">{children}</TenantGate>);
    expect(await screen.findByText('APP')).toBeInTheDocument();
  });

  it('gives the page the storefront of the published map', async () => {
    server.use(
      okOffer(),
      anonymousMe(),
      emptyNavigation(),
      http.get('/api/public/surfaces', () =>
        HttpResponse.json({ ok: true, data: {
          surfaces: ['member'],
          origins: { member: 'https://acme.example.com', storefront: 'https://shop.example.net', checkout: 'https://pay.example.org' },
          storefront: { mode: 'external', externalOrigin: 'https://store.example.org' },
        } })),
    );

    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/"><ShopLinkProbe /></TenantGate>);

    expect(await screen.findByRole('link', { name: 'shop' })).toHaveAttribute('href', 'https://store.example.org/');
  });

  it('starts the surfaces, the session and the home navigation while the offer is still loading', async () => {
    const offerHeld = deferred();
    const requested: string[] = [];
    server.use(
      http.get('/api/public/offer', async () => {
        requested.push('offer');
        await offerHeld.gate;
        return HttpResponse.json({ ok: true, data: { tenant: { slug: 'acme', name: 'Acme' }, contentVersion: 1, products: [] } });
      }),
      http.get('/api/public/surfaces', () => {
        requested.push('surfaces');
        return HttpResponse.json({ ok: true, data: { surfaces: ['studio', 'member'], origins: {
          studio: 'https://acme.example.com', member: 'https://acme.example.com', storefront: 'https://shop.example.net', checkout: 'https://pay.example.org',
        } } });
      }),
      http.get('/api/me', () => {
        requested.push('me');
        return HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 });
      }),
      http.get('/api/public/navigation', () => {
        requested.push('navigation');
        return HttpResponse.json({ ok: true, data: { navigation: { defaultHomeSpaceId: null, spaces: [], courses: [], lockedSpaces: [] } } });
      }),
    );

    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/">{children}</TenantGate>);

    await waitFor(() => expect([...requested].sort()).toEqual(['me', 'navigation', 'offer', 'surfaces']));
    expect(screen.getByTestId('tenant-gate-pending')).toBeInTheDocument();
    offerHeld.release();
    expect(await screen.findByText('APP')).toBeInTheDocument();
  });

  const renderGateWhilePolishLoads = async (settlePolish: () => Promise<void>) => {
    let sessionAnswered = false;
    vi.resetModules();
    vi.doMock('../../i18n/pl.js', async () => {
      await settlePolish();
      return { pl };
    });
    const [{ TenantGate: FreshGate }, { LanguageProvider, useTranslations }] = await Promise.all([
      import('./TenantNotFoundPage.js'),
      import('../../i18n/index.js'),
    ]);
    const TranslatedApp = () => <p data-testid="translated-app">{useTranslations().common.retry}</p>;
    server.use(
      http.get('/api/public/offer', () =>
        HttpResponse.json({
          ok: true,
          data: { tenant: { slug: 'acme', name: 'Acme', defaultLanguage: 'pl' }, contentVersion: 1, products: [] },
        })),
      http.get('/api/me', () => {
        sessionAnswered = true;
        return HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 });
      }),
      emptyNavigation(),
    );
    renderWithProviders(
      <LanguageProvider>
        <FreshGate hostname="acme.localhost" pathname="/">
          <TranslatedApp />
        </FreshGate>
      </LanguageProvider>,
    );
    await waitFor(() => expect(sessionAnswered).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
  };

  it('keeps the splash until the workspace language dictionary arrives', async () => {
    const dictionaryHeld = deferred();
    try {
      await renderGateWhilePolishLoads(() => dictionaryHeld.gate);
      expect(screen.getByTestId('tenant-gate-pending')).toBeInTheDocument();
      expect(screen.queryByTestId('translated-app')).not.toBeInTheDocument();

      dictionaryHeld.release();
      expect(await screen.findByTestId('translated-app')).toHaveTextContent(pl.common.retry);
      expect(document.documentElement.lang).toBe('pl');
    } finally {
      vi.doUnmock('../../i18n/pl.js');
      vi.resetModules();
    }
  });

  it('leaves the splash for English when the workspace language dictionary fails to load', async () => {
    const dictionaryHeld = deferred();
    try {
      await renderGateWhilePolishLoads(async () => {
        await dictionaryHeld.gate;
        throw new Error('chunk unavailable');
      });
      expect(screen.getByTestId('tenant-gate-pending')).toBeInTheDocument();

      dictionaryHeld.release();
      expect(await screen.findByTestId('translated-app')).toHaveTextContent(en.common.retry);
      expect(screen.queryByTestId('tenant-gate-pending')).not.toBeInTheDocument();
      expect(document.documentElement.lang).toBe('en');
    } finally {
      vi.doUnmock('../../i18n/pl.js');
      vi.resetModules();
    }
  });

  it('lets session observers on other routes reuse the anonymous answer without a second request', async () => {
    const me = vi.fn(() =>
      HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 }));
    server.use(okOffer(), http.get('/api/me', me));
    const RouteSession = () => {
      const session = useQuery(actions.me);
      return <div>{session.isError ? 'ROUTE SIGNED OUT' : 'ROUTE PENDING'}</div>;
    };

    renderWithProviders(
      <TenantGate hostname="acme.localhost" pathname="/community/s1">
        <RouteSession />
      </TenantGate>,
    );

    expect(await screen.findByText('ROUTE SIGNED OUT')).toBeInTheDocument();
    expect(me).toHaveBeenCalledTimes(1);
  });

  it('leaves the public navigation alone outside the home path', async () => {
    const navigation = vi.fn(() =>
      HttpResponse.json({ ok: true, data: { navigation: { defaultHomeSpaceId: null, spaces: [], courses: [], lockedSpaces: [] } } }));
    server.use(okOffer(), anonymousMe(), http.get('/api/public/navigation', navigation));

    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/login">{children}</TenantGate>);

    expect(await screen.findByText('APP')).toBeInTheDocument();
    expect(navigation).not.toHaveBeenCalled();
  });

  it('keeps one splash mounted until the session answers', async () => {
    const sessionHeld = deferred();
    server.use(
      okOffer(),
      emptyNavigation(),
      http.get('/api/me', async () => {
        await sessionHeld.gate;
        return HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 });
      }),
    );

    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/">{children}</TenantGate>);

    const splash = screen.getByTestId('tenant-gate-pending');
    expect(splash).toHaveAccessibleName(en.common.loading);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByTestId('tenant-gate-pending')).toBe(splash);
    expect(screen.queryByText('APP')).not.toBeInTheDocument();
    sessionHeld.release();
    expect(await screen.findByText('APP')).toBeInTheDocument();
    expect(screen.queryByTestId('tenant-gate-pending')).not.toBeInTheDocument();
  });

  it('paints the splash on the member background outside the panel and on the theme background inside it', () => {
    server.use(
      http.get('/api/public/offer', () => new Promise<never>(() => undefined)),
      http.get('/api/me', () => new Promise<never>(() => undefined)),
      http.get('/api/public/navigation', () => new Promise<never>(() => undefined)),
    );

    const home = renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/">{children}</TenantGate>);
    expect(screen.getByTestId('tenant-gate-pending')).toHaveAttribute('data-surface', 'member');
    home.unmount();

    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/panel/spaces">{children}</TenantGate>);
    expect(screen.getByTestId('tenant-gate-pending')).toHaveAttribute('data-surface', 'theme');
  });

  it('shows a friendly 404 when an unknown subdomain fails to resolve', async () => {
    server.use(
      http.get('/api/public/offer', () =>
        HttpResponse.json({ ok: false, error: { code: 'tenant_not_found', message: 'no such tenant' } }, { status: 404 }),
      ),
      http.get('/api/me', () =>
        HttpResponse.json({ ok: false, error: { code: 'tenant_not_found', message: 'no such tenant' } }, { status: 404 })),
    );
    renderWithProviders(<TenantGate hostname="ghost.localhost" pathname="/panel">{children}</TenantGate>);

    expect(await screen.findByTestId('tenant-not-found')).toBeInTheDocument();
    expect(screen.getByAltText(en.common.appName)).toBeInTheDocument();
    expect(screen.getByText(en.tenantNotFound.title)).toBeInTheDocument();
    expect(screen.queryByText('APP')).not.toBeInTheDocument();
    expect(en.tenantNotFound.title).not.toBe(pl.tenantNotFound.title);
  });

  it('labels the not-found card in words and offers one way out to the start host', async () => {
    server.use(
      http.get('/api/public/offer', () =>
        HttpResponse.json({ ok: false, error: { code: 'tenant_not_found', message: 'no such tenant' } }, { status: 404 }),
      ),
      http.get('/api/me', () =>
        HttpResponse.json({ ok: false, error: { code: 'tenant_not_found', message: 'no such tenant' } }, { status: 404 })),
    );
    renderWithProviders(<TenantGate hostname="ghost.localhost" pathname="/panel">{children}</TenantGate>);

    const card = await screen.findByTestId('tenant-not-found');
    expect(card).toHaveTextContent(en.tenantNotFound.eyebrow);
    expect(card).not.toHaveTextContent('404');
    expect(screen.getByRole('heading', { level: 1, name: en.errors.headingTenantNotFound })).toBeInTheDocument();
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link', { name: en.tenantNotFound.startCta })).toHaveAttribute(
      'href',
      expect.stringContaining('//start.localhost'),
    );
  });

  it('shows an offer failure in a headed focus card with one retry', async () => {
    let calls = 0;
    server.use(
      http.get('/api/public/offer', () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'boom' } }, { status: 500 })
          : HttpResponse.json({ ok: true, data: { tenant: { slug: 'acme', name: 'Acme' }, contentVersion: 1, products: [] } });
      }),
      anonymousMe(),
    );
    const user = userEvent.setup();
    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/panel">{children}</TenantGate>);

    const card = await screen.findByTestId('tenant-gate-error');
    expect(within(card).getByRole('heading', { level: 1, name: en.errors.bootHeading })).toBeInTheDocument();
    expect(card).toHaveTextContent(en.errors.bootEyebrow);
    expect(within(card).getByRole('alert')).toHaveTextContent(en.errors.messageInternal);
    expect(within(card).getAllByRole('button')).toHaveLength(1);
    await user.click(within(card).getByRole('button', { name: en.common.retry }));
    expect(await screen.findByText('APP')).toBeInTheDocument();
  });

  it('hands the served surfaces to the app and asks for no session on a host without account surfaces', async () => {
    const me = vi.fn(() => HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'Not found' } }, { status: 404 }));
    const authConfig = vi.fn(() => HttpResponse.json({ ok: true, data: {} }));
    server.use(okOffer(), hostSurfaces(['checkout']), http.get('/api/me', me), http.get('/api/public/auth-config', authConfig));

    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/checkout/course"><SurfacesProbe /></TenantGate>);

    expect(await screen.findByTestId('host-surfaces')).toHaveTextContent('checkout');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(me).not.toHaveBeenCalled();
    expect(authConfig).not.toHaveBeenCalled();
  });

  it('hands the published origins to the app so links to an unserved surface leave for its origin', async () => {
    server.use(okOffer(), hostSurfaces(['checkout']));

    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/checkout/course"><SignInLinkProbe /></TenantGate>);

    expect(await screen.findByRole('link', { name: 'sign in' })).toHaveAttribute('href', 'https://acme.example.com/login');
  });

  it('keeps sign-in on a host that lists Studio without publishing its address', async () => {
    server.use(okOffer(), hostSurfaces(['studio', 'storefront', 'checkout']), anonymousMe());

    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/login"><SignInLinkProbe /></TenantGate>);

    expect(await screen.findByRole('link', { name: 'sign in' })).toHaveAttribute('href', '/login');
  });

  it('holds the first session answer on a host that serves Studio and the Member area', async () => {
    const me = vi.fn(() => HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 }));
    server.use(okOffer(), hostSurfaces(['studio', 'member']), http.get('/api/me', me));

    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/panel"><SurfacesProbe /></TenantGate>);

    expect(await screen.findByTestId('host-surfaces')).toHaveTextContent('studio,member');
    expect(me).toHaveBeenCalledOnce();
  });

  it('asks for the session only after the surfaces of an account host have answered', async () => {
    const surfacesHeld = deferred();
    const requested: string[] = [];
    server.use(
      okOffer(),
      http.get('/api/public/surfaces', async () => {
        requested.push('surfaces');
        await surfacesHeld.gate;
        return HttpResponse.json({ ok: true, data: { surfaces: ['studio', 'member'], origins: {
          studio: 'https://acme.example.com', member: 'https://acme.example.com', storefront: 'https://shop.example.net', checkout: 'https://pay.example.org',
        } } });
      }),
      http.get('/api/me', () => {
        requested.push('me');
        return HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 });
      }),
    );

    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/panel"><SurfacesProbe /></TenantGate>);

    await waitFor(() => expect(requested).toEqual(['surfaces']));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requested).toEqual(['surfaces']);
    surfacesHeld.release();
    expect(await screen.findByTestId('host-surfaces')).toHaveTextContent('studio,member');
    expect(requested).toEqual(['surfaces', 'me']);
  });

  it('asks for no session on a known host that serves no surface', async () => {
    const me = vi.fn(() => HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 }));
    server.use(okOffer(), hostSurfaces([]), http.get('/api/me', me));

    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/"><SurfacesProbe /></TenantGate>);

    expect(await screen.findByTestId('host-surfaces')).toHaveTextContent(/^$/u);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(me).not.toHaveBeenCalled();
  });

  it('renders nothing of the app while the surfaces of the host are loading', async () => {
    const surfacesHeld = deferred();
    server.use(
      okOffer(),
      anonymousMe(),
      http.get('/api/public/surfaces', async () => {
        await surfacesHeld.gate;
        return HttpResponse.json({ ok: true, data: { surfaces: ['storefront'], origins: {
          member: 'https://acme.example.com', storefront: 'https://shop.example.net', checkout: 'https://pay.example.org',
        } } });
      }),
    );

    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/"><SurfacesProbe /></TenantGate>);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByTestId('tenant-gate-pending')).toBeInTheDocument();
    expect(screen.queryByTestId('host-surfaces')).not.toBeInTheDocument();
    surfacesHeld.release();
    expect(await screen.findByTestId('host-surfaces')).toHaveTextContent('storefront');
  });

  it('shows a surfaces failure in the boot error card and renders the app after a retry', async () => {
    let calls = 0;
    server.use(
      okOffer(),
      anonymousMe(),
      http.get('/api/public/surfaces', () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'boom' } }, { status: 500 })
          : HttpResponse.json({ ok: true, data: { surfaces: ['checkout'], origins: {
            member: 'https://acme.example.com', storefront: 'https://shop.example.net', checkout: 'https://pay.example.org',
          } } });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/checkout/course"><SurfacesProbe /></TenantGate>);

    const card = await screen.findByTestId('tenant-gate-error');
    expect(within(card).getByRole('alert')).toHaveTextContent(en.errors.messageInternal);
    expect(screen.queryByTestId('host-surfaces')).not.toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: en.common.retry }));
    expect(await screen.findByTestId('host-surfaces')).toHaveTextContent('checkout');
  });

  it('shows the friendly 404 when the surfaces of the host name no workspace', async () => {
    server.use(
      okOffer(),
      http.get('/api/public/surfaces', () =>
        HttpResponse.json({ ok: false, error: { code: 'tenant_not_found', message: 'no such tenant' } }, { status: 404 })),
    );

    renderWithProviders(<TenantGate hostname="acme.localhost" pathname="/">{children}</TenantGate>);

    expect(await screen.findByTestId('tenant-not-found')).toBeInTheDocument();
    expect(screen.queryByText('APP')).not.toBeInTheDocument();
  });
});
