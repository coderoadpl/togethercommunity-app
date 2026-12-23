import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { hostServesPath, HostSurfacesContext, isAccountHost, useHostSession, type HostSurfaces } from './host-surfaces.js';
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
  it('treats a host without surface assignments as serving every surface', () => {
    expect(isAccountHost([])).toBe(true);
    expect(hostServesPath([], '/panel/products')).toBe(true);
    expect(hostServesPath([], '/checkout/course')).toBe(true);
  });

  it('serves the paths every host serves on a public host', () => {
    expect(isAccountHost(['checkout'])).toBe(false);
    expect(hostServesPath(['checkout'], '/legal/terms')).toBe(true);
    expect(hostServesPath(['checkout'], '/login')).toBe(false);
  });

  it('asks for no session on a host that serves neither Studio nor the Member area', async () => {
    const me = vi.fn(() => HttpResponse.json(signedIn));
    server.use(http.get('/api/me', me));

    renderOn(['checkout', 'storefront']);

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
