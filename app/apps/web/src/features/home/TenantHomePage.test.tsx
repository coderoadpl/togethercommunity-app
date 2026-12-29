import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useQuery } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { actions } from '../../api.js';
import { ToastProvider } from '../../components/ui/Toast.js';
import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { TenantHomePage } from './TenantHomePage.js';

const meWithTenant = {
  userId: 'u1',
  email: 'creator@together.dev',
  name: 'Demo',
  emailVerified: true,
  tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: null, banned: false },
};

const meMemberOnly = {
  userId: 'u1',
  email: 'member@together.dev',
  name: 'Member',
  emailVerified: true,
  tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: null, memberId: 'm1', banned: false },
};

const meWithoutTenant = {
  userId: 'u1',
  email: 'creator@together.dev',
  name: 'Demo',
  emailVerified: true,
  tenant: null,
};

const tenantsBody = {
  tenants: [{
    tenant: {
      id: 't1', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1,
    },
    staffRole: 'owner',
  }],
  canCreateTenant: true,
};

const memberTenant = {
  id: 't1',
  slug: 'acme',
  name: 'Acme',
  staffRole: null,
  memberId: 'm1',
  displayName: null,
  banned: false,
  dmOptOut: false,
  language: null,
  videoAutoplay: null,
};

const stub = (label: string) => () => <div>{label}</div>;

const SessionHeldAbove = ({ children }: { children: ReactNode }) => {
  const me = useQuery(actions.me);
  return me.isPending ? <p>GATE</p> : <>{children}</>;
};

const renderHome = async (component: () => ReactNode = TenantHomePage) => {
  const rootRoute = createRootRoute();
  const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component });
  const panelRoute = createRoute({ getParentRoute: () => rootRoute, path: '/panel', component: stub('PANEL') });
  const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: '/login', component: stub('LOGIN') });
  const startRoute = createRoute({ getParentRoute: () => rootRoute, path: '/start', component: stub('START') });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, panelRoute, loginRoute, startRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  await router.load();
  return {
    ...renderWithProviders(
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>,
    ),
    router,
  };
};

afterEach(() => vi.unstubAllEnvs());

describe('TenantHomePage dispatcher', () => {
  it('renders the visitor home for a signed-in non-member on a tenant host', async () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'localhost');
    server.use(http.get('/api/me', () => HttpResponse.json({
      ok: true, data: { ...meWithoutTenant, tenantAccess: 'none' },
    })));
    await renderHome(() => <TenantHomePage hostname="studio.localhost" renderAnonymousHome={() => <div>Visitor home</div>} />);
    expect(await screen.findByText('Visitor home')).toBeInTheDocument();
    expect(screen.queryByText(en.tenant.choose)).not.toBeInTheDocument();
    expect(screen.queryByText(en.errors.messageForbidden)).not.toBeInTheDocument();
  });

  it('shows a session failure in a headed focus card with one retry', async () => {
    server.use(http.get('/api/me', () =>
      HttpResponse.json({ ok: false, error: { code: 'internal', message: 'boom' } }, { status: 500 })));

    await renderHome();

    const card = await screen.findByTestId('tenant-home-error');
    expect(screen.getByRole('heading', { level: 1, name: en.errors.bootHeading })).toBeInTheDocument();
    expect(card).toHaveTextContent(en.errors.bootEyebrow);
    expect(screen.getByRole('alert')).toHaveTextContent(en.errors.messageInternal);
    expect(card.querySelectorAll('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: en.common.retry })).toBeInTheDocument();
  });

  it('reuses an anonymous session answer held above it on a tenant host instead of loading again', async () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'localhost');
    const me = vi.fn(() =>
      HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 }));
    server.use(http.get('/api/me', me));

    await renderHome(() => (
      <SessionHeldAbove>
        <TenantHomePage hostname="studio.localhost" renderAnonymousHome={() => <div>Visitor home</div>} />
      </SessionHeldAbove>
    ));

    expect(await screen.findByText('Visitor home')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: en.common.loading })).not.toBeInTheDocument();
    expect(me).toHaveBeenCalledOnce();
  });

  it('redirects a staff member to their start page', async () => {
    server.use(http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithTenant })));
    await renderHome();
    expect(await screen.findByText('START')).toBeInTheDocument();
  });

  it('redirects a member-only account to their start page', async () => {
    server.use(http.get('/api/me', () => HttpResponse.json({ ok: true, data: meMemberOnly })));
    await renderHome();
    expect(await screen.findByText('START')).toBeInTheDocument();
  });

  it('redirects an unauthenticated visitor to sign in', async () => {
    server.use(
      http.get('/api/me', () =>
        HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 }),
      ),
    );
    await renderHome();
    expect(await screen.findByText('LOGIN')).toBeInTheDocument();
  });

  it('shows the tenant picker when no space is selected', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithoutTenant })),
      http.get('/api/tenants', () => HttpResponse.json({ ok: true, data: tenantsBody })),
      http.get('/api/public/auth-config', () => HttpResponse.json({
        ok: true,
        data: {
          googleEnabled: false,
          passkeysEnabled: true,
          totpEnabled: true,
          exposeMagicLinks: false,
        },
      })),
    );
    await renderHome();
    expect(await screen.findByText(en.tenant.choose)).toBeInTheDocument();
    expect(screen.getByText(en.tenant.welcome)).toBeInTheDocument();
    expect(await screen.findByLabelText(en.tenant.slugLabel)).toBeInTheDocument();
  });

  it.each(['https://start.platform.example.test', 'http://localhost:48730'])('links approvals to the server-provided issuer %s', async (oidcIssuerOrigin) => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithoutTenant })),
      http.get('/api/tenants', () => HttpResponse.json({ ok: true, data: {
        tenants: [], canCreateTenant: false, oidcProviderEnabled: true, canManageSignInClients: true, oidcIssuerOrigin,
      } })),
    );
    await renderHome();
    expect(await screen.findByRole('link', { name: en.tenant.signInClientApprovals }))
      .toHaveAttribute('href', `${oidcIssuerOrigin}/platform/sign-in-clients`);
  });

  it('links member-only communities from the workspace picker', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithoutTenant })),
      http.get('/api/tenants', () => HttpResponse.json({
        ok: true,
        data: { tenants: [], memberTenants: [memberTenant], canCreateTenant: false },
      })),
    );
    await renderHome();
    expect(await screen.findByRole('link', { name: /Acme/u })).toHaveAttribute('href', 'http://acme.localhost:3000');
  });

  it('hides tenant creation when the instance policy is closed', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithoutTenant })),
      http.get('/api/tenants', () => HttpResponse.json({
        ok: true,
        data: { ...tenantsBody, canCreateTenant: false },
      })),
      http.get('/api/public/auth-config', () => HttpResponse.json({
        ok: true,
        data: {
          googleEnabled: false,
          passkeysEnabled: true,
          totpEnabled: true,
          exposeMagicLinks: false,
        },
      })),
    );
    await renderHome();

    expect(await screen.findByText(en.tenant.choose)).toBeInTheDocument();
    expect(screen.queryByLabelText(en.tenant.nameLabel)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(en.tenant.slugLabel)).not.toBeInTheDocument();
  });

  it('offers first-workspace creation and resend for an unverified platform account', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({
        ok: true,
        data: { ...meWithoutTenant, emailVerified: false },
      })),
      http.get('/api/tenants', () => HttpResponse.json({
        ok: true,
        data: { ...tenantsBody, canCreateTenant: true },
      })),
    );
    await renderHome();

    expect(await screen.findByTestId('resend-verification-email')).toBeInTheDocument();
    expect(await screen.findByLabelText(en.tenant.nameLabel)).toBeInTheDocument();
  });

  it('creates a workspace from the platform picker and opens its tenant host', async () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'localhost');
    let body: unknown;
    const openTenant = vi.fn();
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithoutTenant })),
      http.get('/api/tenants', () => HttpResponse.json({
        ok: true,
        data: { tenants: [], canCreateTenant: true },
      })),
      http.post('/api/tenants', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({
          ok: true,
          data: {
            tenant: {
              id: 't-new',
              slug: 'new-workspace',
              name: 'New Workspace',
              status: 'active',
              plan: 'self_hosted',
              contentVersion: 1,
            },
          },
        });
      }),
    );
    await renderHome(() => (
      <TenantHomePage hostname="start.localhost" openTenant={openTenant} />
    ));

    await userEvent.type(await screen.findByLabelText(en.tenant.nameLabel), 'New Workspace');
    await userEvent.click(screen.getByRole('button', { name: en.tenant.createButton }));

    await waitFor(() => expect(openTenant).toHaveBeenCalledWith(
      'http://new-workspace.localhost:3000',
    ));
    expect(body).toEqual({ name: 'New Workspace', slug: 'new-workspace' });
  });

  it('offers the data reset only when the deployment reports a resettable environment', async () => {
    const withoutReset = async () => {
      server.use(
        http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithoutTenant })),
        http.get('/api/tenants', () => HttpResponse.json({ ok: true, data: tenantsBody })),
      );
      await renderHome();
      expect(await screen.findByText(en.tenant.choose)).toBeInTheDocument();
    };
    await withoutReset();
    expect(screen.queryByTestId('platform-reset-open')).not.toBeInTheDocument();

    cleanup();
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithoutTenant })),
      http.get('/api/tenants', () => HttpResponse.json({
        ok: true,
        data: { ...tenantsBody, dataResetEnvironment: 'staging' },
      })),
    );
    await renderHome();

    expect(await screen.findByTestId('platform-reset-open')).toHaveTextContent(en.platformReset.action);
  });

  it.each(['acme.localhost', 'courses.example.org'])('renders the anonymous home on %s instead of redirecting to sign in', async (hostname) => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'localhost');
    server.use(
      http.get('/api/me', () =>
        HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 }),
      ),
    );

    const { router } = await renderHome(() => (
      <TenantHomePage hostname={hostname} renderAnonymousHome={() => <div>ANON</div>} />
    ));

    expect(await screen.findByText('ANON')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
  });

  it('keeps the sign-in redirect on a tenant host without an anonymous surface', async () => {
    server.use(
      http.get('/api/me', () =>
        HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 }),
      ),
    );

    await renderHome(() => <TenantHomePage hostname="acme.localhost" />);

    expect(await screen.findByText('LOGIN')).toBeInTheDocument();
  });

  it('keeps the sign-in redirect on the platform host even with an anonymous surface', async () => {
    server.use(
      http.get('/api/me', () =>
        HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 }),
      ),
    );

    const { router } = await renderHome(() => (
      <TenantHomePage hostname="localhost" renderAnonymousHome={() => <div>ANON</div>} />
    ));

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(screen.queryByText('ANON')).not.toBeInTheDocument();
  });
});
