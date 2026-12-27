import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect, it, vi } from 'vitest';

import { oauthEn } from '../../i18n/oauth.en.js';
import { oauthPl } from '../../i18n/oauth.pl.js';
import { en } from '../../i18n/en.js';
import { pl } from '../../i18n/pl.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { LanguageProvider } from '../../i18n/index.js';
import { languagePreference } from '../../theme-mode.js';
import { PlatformSignInClients } from './PlatformSignInClients.js';

const id = 'sc_aaaaaaaaaaaaaaaaaaaaaa';
const host = 'return.example.com';
const date = '2026-03-01T10:00:00.000Z';
const client = {
  id, name: 'External app', redirectHost: host, redirectUris: [`https://${host}/callback`],
  state: 'pending_activation', credentialVersion: 1, createdAt: date, updatedAt: date,
  hostVerifiedAt: null, secretRotatedAt: null, secretExpiresAt: date, retiredAt: null, activatedAt: null,
};
const pending = { id, name: client.name, redirectHost: host, redirectUris: client.redirectUris, hostProofMethod: 'dns_txt', workspaceSlug: 'workspace' };
const platform = '/api/platform/sign-in-clients';
const success = <T,>(data: T) => HttpResponse.json({ ok: true, data });

const tenantListing = (enabled: boolean, oidcIssuerOrigin: string | null = window.location.origin) => http.get('/api/tenants', () => success({
  tenants: [], canCreateTenant: false, ...(enabled ? {
    oidcProviderEnabled: true, canManageSignInClients: true, ...(oidcIssuerOrigin === null ? {} : { oidcIssuerOrigin }),
  } : {}),
}));

it('does not load or offer activation controls when the provider is disabled', async () => {
  const pendingRequest = vi.fn(() => success({ clients: [pending] }));
  server.use(tenantListing(false), http.get(`${platform}/pending`, pendingRequest));
  renderWithProviders(<PlatformSignInClients />);
  expect(await screen.findByText(oauthEn.providerDisabled)).toBeVisible();
  expect(screen.queryByRole('button', { name: oauthEn.attest })).toBeNull();
  expect(screen.queryByRole('button', { name: oauthEn.approve })).toBeNull();
  expect(pendingRequest).not.toHaveBeenCalled();
});

it.each([
  ['en', 'https://start.platform.example.test'], ['pl', 'https://start.platform.example.test'],
  ['en', 'http://localhost:48730'], ['pl', 'http://localhost:48730'],
] as const)('explains a foreign-host visit in %s and links to %s without loading the queue', async (language, issuerOrigin) => {
  const pendingRequest = vi.fn(() => success({ clients: [pending] }));
  server.use(tenantListing(true, issuerOrigin), http.get(`${platform}/pending`, pendingRequest));
  languagePreference.save(language);
  renderWithProviders(<LanguageProvider><PlatformSignInClients /></LanguageProvider>);
  const oauth = language === 'pl' ? oauthPl : oauthEn;
  const messages = language === 'pl' ? pl : en;
  expect(await screen.findByText(oauth.approvalsAtIssuer)).toBeVisible();
  expect(screen.getByRole('link', { name: messages.tenant.signInClientApprovals }))
    .toHaveAttribute('href', `${issuerOrigin}/platform/sign-in-clients`);
  expect(screen.queryByRole('button', { name: oauth.approve })).toBeNull();
  expect(pendingRequest).not.toHaveBeenCalled();
});

it('offers sign-in with the approval continuation on an anonymous direct visit', async () => {
  const pendingRequest = vi.fn(() => success({ clients: [pending] }));
  server.use(http.get('/api/tenants', () => HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 })),
    http.get(`${platform}/pending`, pendingRequest));
  renderWithProviders(<PlatformSignInClients />);
  expect(await screen.findByRole('link', { name: oauthEn.signInAgain }))
    .toHaveAttribute('href', '/login?returnTo=%2Fplatform%2Fsign-in-clients');
  expect(pendingRequest).not.toHaveBeenCalled();
});

it('keeps an enabled direct visit understandable when issuer metadata is unavailable', async () => {
  const pendingRequest = vi.fn(() => success({ clients: [pending] }));
  server.use(tenantListing(true, null), http.get(`${platform}/pending`, pendingRequest));
  renderWithProviders(<PlatformSignInClients />);
  expect(await screen.findByText(oauthEn.approvalsAtIssuer)).toBeVisible();
  expect(pendingRequest).not.toHaveBeenCalled();
});

it.each(['approve', 'reject'] as const)('shows return addresses and confirms %s before the mutation', async (kind) => {
  let changed = false;
  server.use(
    tenantListing(true),
    http.get(`${platform}/pending`, () => success({ clients: changed ? [] : [pending] })),
    http.post(`${platform}/${id}/${kind}`, () => {
      changed = true;
      return success({ client: kind === 'reject' ? client : { ...client, state: 'active', hostVerifiedAt: date, hostProofMethod: 'dns_txt', activatedAt: date } });
    }),
  );
  renderWithProviders(<PlatformSignInClients />);
  expect(await screen.findByText(client.redirectUris[0] ?? '')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: oauthEn[kind] }));
  expect(changed).toBe(false);
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: oauthEn[kind] }));
  expect(await screen.findByText(oauthEn.emptyPending)).toBeVisible();
});

it('accepts a client ID and a reason for attestation before the client appears in the queue', async () => {
  const submissions: unknown[] = [];
  server.use(tenantListing(true),
    http.get(`${platform}/pending`, () => success({ clients: submissions.length === 0 ? [] : [{ ...pending, hostProofMethod: 'operator_attested' }] })),
    http.post(`${platform}/${id}/attest-host`, async ({ request }) => {
      submissions.push(await request.json());
      return success({ client: { ...client, hostVerifiedAt: date, hostProofMethod: 'operator_attested' } });
    }),
  );
  renderWithProviders(<PlatformSignInClients />);
  await userEvent.click(await screen.findByRole('button', { name: oauthEn.attest }));
  const submit = screen.getByRole('button', { name: oauthEn.attest });
  expect(submit).toBeDisabled();
  await userEvent.type(screen.getByRole('textbox', { name: oauthEn.clientId }), id);
  await userEvent.type(screen.getByRole('textbox', { name: oauthEn.attestReason }), 'Verified control with the hosting provider');
  await userEvent.click(submit);
  expect(await screen.findByText(oauthEn.operatorProof)).toBeVisible();
  expect(submissions).toEqual([{ reason: 'Verified control with the hosting provider' }]);
});

it('does not render operator controls when the server refuses access', async () => {
  server.use(tenantListing(true), http.get(`${platform}/pending`, () => HttpResponse.json({ ok: false, error: { code: 'forbidden', message: 'Forbidden' } }, { status: 403 })));
  renderWithProviders(<PlatformSignInClients />);
  await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
  expect(screen.queryByRole('button', { name: oauthEn.attest })).toBeNull();
});
