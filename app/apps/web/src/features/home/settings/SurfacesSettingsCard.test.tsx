import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SURFACE_ASSIGNMENT_REFUSALS, type SurfaceRole } from '#core/domain/surface-domain.js';

import { ToastProvider } from '../../../components/ui/Toast.js';
import { en } from '../../../i18n/en.js';
import { LanguageProvider } from '../../../i18n/index.js';
import { currentHostName, navigateFresh } from '../../../lib/navigation.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { SurfacesSettingsCard } from './SurfacesSettingsCard.js';

vi.mock('../../../lib/navigation.js', () => ({ navigateFresh: vi.fn(), currentHostName: vi.fn() }));

const s = en.surfaceSettings;
const ROLES: readonly SurfaceRole[] = ['main', 'studio', 'member', 'storefront', 'checkout'];

const domain = (name: string, status: 'active' | 'pending-dns' = 'active') => ({
  domain: name,
  verified: status === 'active',
  status,
  records: [],
  lastCheckedAt: null,
  lastError: null,
  storageCorsStatus: 'ok',
});

const routingWith = (domains: readonly ReturnType<typeof domain>[]) => ({
  tenantHost: window.location.host,
  storageCorsOrigins: [window.location.origin, ...domains.filter((entry) => entry.verified).map((entry) => `https://${entry.domain}`)],
  canonicalOrigin: window.location.origin,
  customDomains: domains,
  customDomainTarget: 'cname.together.test',
  apexDomainsSupported: false,
  canAddCustomDomain: true,
});

const TWO_DOMAINS = [domain('learn.example.com'), domain('shop.example.net')];

type Assigned = Partial<Record<SurfaceRole, string>>;

const surfacesView = (assigned: Assigned, unreachableStudio: string | null = null) => ({
  assignments: ROLES.map((role) => ({ role, domain: assigned[role] ?? null })),
  origins: ['studio', 'member', 'storefront', 'checkout'].map((surface) => ({ surface, origin: window.location.origin })),
  ...(unreachableStudio !== null && assigned.studio === unreachableStudio ? { unreachableStudioOrigin: `https://${unreachableStudio}` } : {}),
});

const installBackend = (
  domains: readonly ReturnType<typeof domain>[],
  initial: Assigned = {},
  unreachableStudio: string | null = null,
) => {
  let assigned: Assigned = { ...initial };
  const calls: string[] = [];
  server.use(
    http.get('/api/tenant/routing', () => HttpResponse.json({ ok: true, data: { routing: routingWith(domains) } })),
    http.get('/api/tenant/surfaces', () => HttpResponse.json({ ok: true, data: { surfaces: surfacesView(assigned, unreachableStudio) } })),
    http.post('/api/tenant/surfaces', async ({ request }) => {
      const body = await request.json();
      if (typeof body !== 'object' || body === null || !('role' in body) || !('domain' in body)) {
        return HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Invalid body' } }, { status: 400 });
      }
      calls.push(`set ${String(body.role)} ${String(body.domain)}`);
      assigned = { ...assigned, [String(body.role)]: String(body.domain) };
      return HttpResponse.json({ ok: true, data: { surfaces: surfacesView(assigned, unreachableStudio) } });
    }),
    http.post('/api/tenant/surfaces/clear', async ({ request }) => {
      const body = await request.json();
      const role = typeof body === 'object' && body !== null && 'role' in body ? String(body.role) : '';
      calls.push(`clear ${role}`);
      assigned = Object.fromEntries(Object.entries(assigned).filter(([key]) => key !== role));
      return HttpResponse.json({ ok: true, data: { surfaces: surfacesView(assigned, unreachableStudio) } });
    }),
  );
  return { calls };
};

const refuseOnce = (role: SurfaceRole) => {
  let refused = false;
  return http.post('/api/tenant/surfaces', async ({ request }) => {
    const body = await request.clone().json();
    if (refused || typeof body !== 'object' || body === null || !('role' in body) || body.role !== role) return undefined;
    refused = true;
    return HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Surface assignments require a verified custom domain of this workspace' } }, { status: 400 });
  });
};

const renderCard = (canEdit = true) =>
  renderWithProviders(
    <LanguageProvider>
      <ToastProvider>
        <SurfacesSettingsCard canEdit={canEdit} />
      </ToastProvider>
    </LanguageProvider>,
  );

const choose = async (role: SurfaceRole, option: string | RegExp) => {
  await userEvent.click(screen.getByRole('combobox', { name: s.selectLabel({ role: s.roles[role] }) }));
  await userEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: option }));
};

beforeEach(() => {
  vi.mocked(currentHostName).mockReturnValue(window.location.hostname);
});

afterEach(() => {
  vi.mocked(navigateFresh).mockClear();
});

describe('SurfacesSettingsCard', () => {
  it('shows the loading state until the assignments and the routing arrive', async () => {
    installBackend(TWO_DOMAINS);
    renderCard();
    expect(screen.getByTestId('surface-settings-loading')).toBeInTheDocument();
    expect(await screen.findByTestId('surface-select-main')).toBeInTheDocument();
  });

  it('names the inherited address in a closed selector', async () => {
    installBackend(TWO_DOMAINS);
    renderCard();
    await screen.findByTestId('surface-select-main');
    expect(screen.getByRole('combobox', { name: s.selectLabel({ role: s.roles.main }) }))
      .toHaveTextContent(s.workspaceAddress({ origin: window.location.origin }));
    expect(screen.getByRole('combobox', { name: s.selectLabel({ role: s.roles.studio }) }))
      .toHaveTextContent(s.inherit({ origin: window.location.origin }));
  });

  it('explains that every part uses the workspace address when no domain is verified', async () => {
    installBackend([domain('new.example.org', 'pending-dns')]);
    renderCard();
    expect(await screen.findByTestId('surface-no-verified-domain')).toHaveTextContent(s.noVerifiedDomain);
    expect(screen.getByTestId('surface-preview-studio')).toHaveTextContent(window.location.origin);

    await userEvent.click(screen.getByRole('combobox', { name: s.selectLabel({ role: s.roles.studio }) }));
    const option = within(screen.getByRole('listbox')).getByRole('option', { name: /new\.example\.org/ });
    expect(option).toHaveAttribute('aria-disabled', 'true');
    expect(option).toHaveTextContent(s.unavailable({ status: en.tenantDomains.statusPendingDns }));
  });

  it('offers a single verified domain to every part', async () => {
    installBackend([domain('learn.example.com')]);
    renderCard();
    await screen.findByTestId('surface-select-main');
    expect(screen.queryByTestId('surface-no-verified-domain')).not.toBeInTheDocument();
    await choose('main', /learn\.example\.com/);
    for (const surface of ['studio', 'member', 'storefront', 'checkout']) {
      expect(screen.getByTestId(`surface-preview-${surface}`)).toHaveTextContent(`${s.afterSave}: https://learn.example.com`);
    }
  });

  it('previews a pending choice, lists what will happen and saves it with two verified domains', async () => {
    const { calls } = installBackend(TWO_DOMAINS);
    renderCard();
    await screen.findByTestId('surface-select-main');
    expect(screen.getByTestId('surface-save')).toBeDisabled();

    await choose('member', /learn\.example\.com/);
    expect(screen.getByTestId('surface-preview-member')).toHaveTextContent(`${s.today}: ${window.location.origin}`);
    expect(screen.getByTestId('surface-preview-member')).toHaveTextContent(`${s.afterSave}: https://learn.example.com`);
    const list = screen.getByTestId('surface-consequences');
    expect(list).toHaveTextContent(s.whatWillHappen);
    expect(within(list).getByTestId('surface-consequence-sign-in-again')).toHaveTextContent('Member area (https://learn.example.com)');
    expect(within(list).getByTestId('surface-consequence-passkeys')).toBeInTheDocument();
    expect(within(list).getByTestId('surface-consequence-google')).toBeInTheDocument();
    expect(within(list).queryByTestId('surface-consequence-studio-moves')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('combobox', { name: s.selectLabel({ role: s.roles.storefront }) }));
    const taken = within(screen.getByRole('listbox')).getByRole('option', { name: /learn\.example\.com/ });
    expect(taken).toHaveAttribute('aria-disabled', 'true');
    expect(taken).toHaveTextContent(s.conflict({ surface: s.roles.member }));
    await userEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: /shop\.example\.net/ }));

    await userEvent.click(screen.getByTestId('surface-save'));
    await waitFor(() => expect(calls).toEqual(['set member learn.example.com', 'set storefront shop.example.net']));
    await waitFor(() => expect(screen.queryByTestId('surface-consequences')).not.toBeInTheDocument());
    expect(screen.getByTestId('surface-preview-storefront')).toHaveTextContent('https://shop.example.net');
    expect(navigateFresh).not.toHaveBeenCalled();
  });

  it('clears an assignment back to inheritance', async () => {
    const { calls } = installBackend(TWO_DOMAINS, { checkout: 'shop.example.net' });
    renderCard();
    await screen.findByTestId('surface-select-main');
    expect(screen.getByTestId('surface-preview-checkout')).toHaveTextContent('https://shop.example.net');

    await choose('checkout', s.inherit({ origin: window.location.origin }));
    expect(screen.getByTestId('surface-preview-checkout')).toHaveTextContent(`${s.afterSave}: ${window.location.origin}`);
    await userEvent.click(screen.getByTestId('surface-save'));
    await waitFor(() => expect(calls).toEqual(['clear checkout']));
    await waitFor(() => expect(screen.getByTestId('surface-preview-checkout')).toHaveTextContent(window.location.origin));
  });

  it('discards a pending choice', async () => {
    installBackend(TWO_DOMAINS);
    renderCard();
    await screen.findByTestId('surface-select-main');
    await choose('studio', /learn\.example\.com/);
    await userEvent.click(screen.getByTestId('surface-discard'));
    expect(screen.queryByTestId('surface-consequences')).not.toBeInTheDocument();
    expect(screen.getByTestId('surface-save')).toBeDisabled();
  });

  it('shows the save in progress and keeps the controls locked until it settles', async () => {
    installBackend(TWO_DOMAINS);
    let release: () => void = () => undefined;
    server.use(http.post('/api/tenant/surfaces', async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return HttpResponse.json({ ok: true, data: { surfaces: surfacesView({ storefront: 'shop.example.net' }) } });
    }));
    renderCard();
    await screen.findByTestId('surface-select-main');
    await choose('storefront', /shop\.example\.net/);
    await userEvent.click(screen.getByTestId('surface-save'));

    expect(await screen.findByRole('button', { name: s.saving })).toBeDisabled();
    expect(screen.getByTestId('surface-discard')).toBeDisabled();
    release();
    await waitFor(() => expect(screen.getByTestId('surface-save')).toHaveTextContent(s.save));
  });

  it.each([
    { code: 'validation', message: 'Surface assignments require a verified custom domain of this workspace', copy: s.unavailableDomain },
    { code: 'validation', message: 'A domain cannot override both account and public surfaces', copy: s.mixedClasses },
    { code: 'validation', message: SURFACE_ASSIGNMENT_REFUSALS.externalStorefront, copy: s.externalStorefront },
    { code: 'forbidden', message: 'Forbidden', copy: s.readOnly },
  ])('maps a refused save ($code) to copy and keeps the pending choice', async ({ code, message, copy }) => {
    installBackend(TWO_DOMAINS);
    server.use(http.post('/api/tenant/surfaces', () =>
      HttpResponse.json({ ok: false, error: { code, message } }, { status: code === 'forbidden' ? 403 : 400 })));
    renderCard();
    await screen.findByTestId('surface-select-main');
    await choose('storefront', /shop\.example\.net/);
    await userEvent.click(screen.getByTestId('surface-save'));

    expect(await screen.findByTestId('surface-error')).toHaveTextContent(copy);
    expect(screen.getByTestId('surface-preview-storefront')).toHaveTextContent(`${s.afterSave}: https://shop.example.net`);
  });

  it('shows where Studio will be reachable and opens it after a save that moves Studio off this address', async () => {
    const { calls } = installBackend(TWO_DOMAINS);
    renderCard();
    await screen.findByTestId('surface-select-main');
    await choose('studio', /learn\.example\.com/);

    const destination = screen.getByTestId('surface-studio-destination');
    expect(destination).toHaveAttribute('href', 'https://learn.example.com/panel');
    expect(screen.getByTestId('surface-consequence-studio-moves')).toHaveTextContent(s.studioMovesAfter);

    await userEvent.click(screen.getByTestId('surface-save'));
    await waitFor(() => expect(navigateFresh).toHaveBeenCalledWith('https://learn.example.com/panel/settings#surfaces', { replace: true }));
    expect(calls).toEqual(['set studio learn.example.com']);
  });

  it('does not start a save that would leave this address without Studio partway and says what works', async () => {
    vi.mocked(currentHostName).mockReturnValue('learn.example.com');
    const { calls } = installBackend(TWO_DOMAINS);
    renderCard();
    await screen.findByTestId('surface-select-main');
    await choose('storefront', /learn\.example\.com/);
    await choose('checkout', /learn\.example\.com/);

    const notice = screen.getByTestId('surface-strands-host');
    expect(notice).toHaveTextContent(s.strandsHost({ host: 'learn.example.com' }));
    expect(notice).toHaveTextContent(s.strandsHostOneAtATime);
    expect(within(notice).getByTestId('surface-strands-host-alternative'))
      .toHaveAttribute('href', `${window.location.origin}/panel/settings#surfaces`);
    expect(screen.queryByTestId('surface-consequences')).not.toBeInTheDocument();
    expect(screen.getByTestId('surface-save')).toBeDisabled();
    expect(calls).toEqual([]);

    await choose('checkout', s.inherit({ origin: window.location.origin }));
    expect(screen.queryByTestId('surface-strands-host')).not.toBeInTheDocument();
    expect(screen.getByTestId('surface-save')).toBeEnabled();
  });

  it('saves a swap in an order that keeps this address serving an account part until the last step', async () => {
    vi.mocked(currentHostName).mockReturnValue('learn.example.com');
    const { calls } = installBackend(TWO_DOMAINS, { studio: 'learn.example.com', checkout: 'shop.example.net' });
    renderCard();
    await screen.findByTestId('surface-select-main');
    await choose('checkout', s.inherit({ origin: window.location.origin }));
    await choose('studio', /shop\.example\.net/);
    await choose('checkout', /learn\.example\.com/);

    await userEvent.click(screen.getByTestId('surface-save'));
    await waitFor(() => expect(navigateFresh).toHaveBeenCalledWith('https://shop.example.net/panel/settings#surfaces', { replace: true }));
    expect(calls).toEqual(['clear checkout', 'set studio shop.example.net', 'set checkout learn.example.com']);
  });

  it('keeps the draft and shows what was saved when a later step of a save is refused', async () => {
    const { calls } = installBackend(TWO_DOMAINS);
    server.use(refuseOnce('storefront'));
    renderCard();
    await screen.findByTestId('surface-select-main');
    await choose('member', /learn\.example\.com/);
    await choose('storefront', /shop\.example\.net/);
    await userEvent.click(screen.getByTestId('surface-save'));

    expect(await screen.findByTestId('surface-error')).toHaveTextContent(s.unavailableDomain);
    expect(calls).toEqual(['set member learn.example.com']);
    await waitFor(() => expect(screen.getByTestId('surface-preview-member')).toHaveTextContent(`${s.today}: https://learn.example.com`));
    expect(screen.getByTestId('surface-preview-storefront')).toHaveTextContent(`${s.today}: ${window.location.origin}`);
    expect(screen.getByTestId('surface-preview-storefront')).toHaveTextContent(`${s.afterSave}: https://shop.example.net`);
    expect(screen.getByRole('combobox', { name: s.selectLabel({ role: s.roles.storefront }) })).toHaveTextContent('shop.example.net');

    await userEvent.click(screen.getByTestId('surface-save'));
    await waitFor(() => expect(calls).toEqual(['set member learn.example.com', 'set storefront shop.example.net']));
    await waitFor(() => expect(screen.queryByTestId('surface-error')).not.toBeInTheDocument());
  });

  it('stops at the first refused step and never sends the steps after it', async () => {
    const { calls } = installBackend(TWO_DOMAINS);
    server.use(refuseOnce('storefront'));
    renderCard();
    await screen.findByTestId('surface-select-main');
    await choose('member', /learn\.example\.com/);
    await choose('storefront', /shop\.example\.net/);
    await choose('checkout', /shop\.example\.net/);
    await userEvent.click(screen.getByTestId('surface-save'));

    expect(await screen.findByTestId('surface-error')).toHaveTextContent(s.unavailableDomain);
    await waitFor(() => expect(screen.getByTestId('surface-save')).toBeEnabled());
    expect(calls).toEqual(['set member learn.example.com']);
  });

  it('shows where Studio now is after a refused step and opens it when the retry finishes the save', async () => {
    vi.mocked(currentHostName).mockReturnValue('learn.example.com');
    const { calls } = installBackend(TWO_DOMAINS);
    server.use(refuseOnce('checkout'));
    renderCard();
    await screen.findByTestId('surface-select-main');
    await choose('studio', /shop\.example\.net/);
    await choose('checkout', /learn\.example\.com/);
    await userEvent.click(screen.getByTestId('surface-save'));

    expect(await screen.findByTestId('surface-error')).toHaveTextContent(s.unavailableDomain);
    expect(calls).toEqual(['set studio shop.example.net']);
    expect(await screen.findByTestId('surface-studio-elsewhere-link'))
      .toHaveAttribute('href', 'https://shop.example.net/panel/settings#surfaces');
    expect(navigateFresh).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('surface-save'));
    await waitFor(() => expect(navigateFresh).toHaveBeenCalledWith('https://shop.example.net/panel/settings#surfaces', { replace: true }));
    expect(calls).toEqual(['set studio shop.example.net', 'set checkout learn.example.com']);
  });

  it('treats this address as Studio while the assigned Studio domain is unreachable', async () => {
    const { calls } = installBackend(TWO_DOMAINS, { studio: 'learn.example.com' }, 'learn.example.com');
    renderCard();
    await screen.findByTestId('surface-select-main');
    expect(screen.queryByTestId('surface-studio-elsewhere-link')).not.toBeInTheDocument();

    await choose('storefront', /shop\.example\.net/);
    await userEvent.click(screen.getByTestId('surface-save'));
    await waitFor(() => expect(calls).toEqual(['set storefront shop.example.net']));
    await waitFor(() => expect(screen.getByRole('combobox', { name: s.selectLabel({ role: s.roles.storefront }) })).toBeEnabled());
    expect(screen.queryByTestId('surface-error')).not.toBeInTheDocument();
    expect(navigateFresh).not.toHaveBeenCalled();
  });

  it('opens Studio at its new address after replacing the unreachable domain', async () => {
    const { calls } = installBackend(TWO_DOMAINS, { studio: 'learn.example.com' }, 'learn.example.com');
    renderCard();
    await screen.findByTestId('surface-select-main');
    await choose('studio', /shop\.example\.net/);
    await userEvent.click(screen.getByTestId('surface-save'));

    await waitFor(() => expect(navigateFresh).toHaveBeenCalledWith('https://shop.example.net/panel/settings#surfaces', { replace: true }));
    expect(calls).toEqual(['set studio shop.example.net']);
  });

  it('names the new Furgonetka redirect address when a connected integration loses its Studio origin', async () => {
    installBackend(TWO_DOMAINS);
    server.use(http.get('*/api/integrations/furgonetka', () => HttpResponse.json({
      ok: true,
      data: {
        source: 'workspace',
        redirectUri: `${window.location.origin}/api/integrations/furgonetka/oauth/callback`,
        slots: {
          sandbox: { status: 'not_configured', clientId: null, clientSecret: null, companyId: null, defaults: null, map: null },
          production: {
            status: 'connected', clientId: '••••1234', clientSecret: '••••5678', companyId: 4201, defaults: null,
            map: { origin: 'https://academy.example.org', status: 'configured', managed: false },
          },
        },
      },
    })));
    renderCard();
    await screen.findByTestId('surface-select-main');
    await choose('main', /learn\.example\.com/);

    expect(await screen.findByTestId('surface-consequence-furgonetka-redirect'))
      .toHaveTextContent('https://learn.example.com/api/integrations/furgonetka/oauth/callback');
    expect(screen.getByTestId('surface-consequence-furgonetka-map')).toHaveTextContent('https://learn.example.com');
  });

  it('shows a read-only view to staff without the capability', async () => {
    installBackend(TWO_DOMAINS, { main: 'learn.example.com', checkout: 'shop.example.net' });
    renderCard(false);
    expect(await screen.findByTestId('surface-read-only')).toHaveTextContent(s.readOnly);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByTestId('surface-save')).not.toBeInTheDocument();
    expect(screen.getByTestId('surface-value-main')).toHaveTextContent('learn.example.com');
    expect(screen.getByTestId('surface-value-studio')).toHaveTextContent(s.inherit({ origin: 'https://learn.example.com' }));
    expect(screen.getByTestId('surface-value-checkout')).toHaveTextContent('shop.example.net');
    expect(screen.getByTestId('surface-preview-studio')).toHaveTextContent('https://learn.example.com');
  });
});
