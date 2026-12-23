import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { EVERY_SURFACE, hostRootRedirect, hostServesPath, HostSurfacesContext, isAccountHost, useHostSession, type HostSurfaces } from './host-surfaces.js';
import { renderWithProviders } from './test/render.js';
import { server } from './test/server.js';

const signedIn = { ok: true, data: { email: 'buyer@example.com' } };

const SessionProbe = () => {
  const session = useHostSession({ enabled: true });
  return <div data-testid="session">{`${String(session.checked)}:${String(session.pending)}`}</div>;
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

    expect(screen.getByTestId('session')).toHaveTextContent('false:false');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(me).not.toHaveBeenCalled();
  });

  it('asks for no session on a known host that serves no surface', async () => {
    const me = vi.fn(() => HttpResponse.json(signedIn));
    server.use(http.get('/api/me', me));

    renderOn([]);

    expect(screen.getByTestId('session')).toHaveTextContent('false:false');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(me).not.toHaveBeenCalled();
  });

  it('reads the session on a host that serves an account surface', async () => {
    const me = vi.fn(() => HttpResponse.json(signedIn));
    server.use(http.get('/api/me', me));

    renderOn(['member', 'checkout']);

    expect(screen.getByTestId('session')).toHaveTextContent('true:true');
    await vi.waitFor(() => expect(me).toHaveBeenCalledOnce());
  });
});
