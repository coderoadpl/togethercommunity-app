import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, expect, it, vi } from 'vitest';

import { actions } from '../../api.js';
import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { OAuthConsentPage } from './OAuthConsentPage.js';
import { OAuthErrorPage } from './OAuthErrorPage.js';

const id = 'a'.repeat(43);
const consent = '/oauth/consent';
const endpoint = `/api/oauth2/consent-requests/${id}`;
const restartTo = '/api/oauth2/authorize?client_id=sc_sample&prompt=consent';
const data = {
  clientName: '<img src=x onerror=alert(1)>', redirectHost: 'sign-in.long-name.example.com',
  workspaceName: 'Workspace Name', email: 'account@example.com', scopes: ['openid', 'profile', 'email'], restartTo,
};

const renderRoute = (component: () => React.JSX.Element, url: string) => {
  const routeTree = createRootRoute({ component });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [url] }) });
  return renderWithProviders(<RouterProvider router={router} />);
};

const serveConsent = (overrides = {}) => server.use(http.get(endpoint, () => HttpResponse.json({ ...data, ...overrides })));
const needsStepUp = () => HttpResponse.json({ error: 'reauthentication_required' }, { status: 409 });
const serveAccount = (twoFactorEnabled: boolean) => server.use(http.get('/api/me', () => HttpResponse.json({ ok: true, data: {
  userId: 'account', email: data.email, name: 'Account', emailVerified: true, hasPassword: true, twoFactorEnabled, tenant: null,
} })));

afterEach(() => vi.restoreAllMocks());

it('renders the full destination, disclosures and signed-in identity as text without a cross-origin referrer', async () => {
  serveConsent();
  renderRoute(OAuthConsentPage, `${consent}?request=${id}`);
  const heading = await screen.findByRole('heading', { name: en.oauth.requestTitle({ name: data.clientName }) });
  expect(heading.querySelector('img')).toBeNull();
  for (const text of [data.redirectHost, data.workspaceName, data.email, en.oauth.disclosureId, en.oauth.disclosureProfile, en.oauth.disclosureEmail]) {
    expect(screen.getByText(text)).toBeVisible();
  }
  expect(screen.getByRole('button', { name: en.oauth.switchAccount })).toBeVisible();
  expect(document.head.querySelector('meta[name="referrer"]')).toHaveAttribute('content', 'same-origin');
});

it('omits profile and email disclosures not requested and only posts the choice', async () => {
  serveConsent({ scopes: ['openid'] });
  const choices: unknown[] = [];
  server.use(http.post(`${endpoint}/decision`, async ({ request }) => {
    choices.push(await request.json());
    return HttpResponse.json({ error: 'unexpected_error' }, { status: 500 });
  }));
  renderRoute(OAuthConsentPage, `${consent}?request=${id}`);
  await userEvent.click(await screen.findByRole('button', { name: en.oauth.deny }));
  expect(await screen.findByText(en.oauth.actionFailed)).toBeVisible();
  expect(screen.queryByText(en.oauth.disclosureProfile)).toBeNull();
  expect(screen.queryByText(en.oauth.disclosureEmail)).toBeNull();
  expect(choices).toEqual([{ decision: 'deny' }]);
});

it('retries the same choice after password proof for a non-MFA account', async () => {
  serveConsent();
  serveAccount(false);
  const posts: unknown[] = [];
  const verify = vi.spyOn(actions.verifyPassword, 'mutationFn').mockResolvedValue(undefined);
  server.use(http.post(`${endpoint}/decision`, async ({ request }) => {
    posts.push(await request.json());
    return posts.length === 1 ? needsStepUp() : HttpResponse.json({ error: 'invalid_request' }, { status: 400 });
  }));
  renderRoute(OAuthConsentPage, `${consent}?request=${id}`);
  await userEvent.click(await screen.findByRole('button', { name: en.oauth.allow }));
  await userEvent.type(await screen.findByLabelText(en.oauth.password), 'password-for-test');
  await userEvent.click(screen.getByRole('button', { name: en.oauth.verify }));
  expect(await screen.findByText(en.oauth.actionFailed)).toBeVisible();
  expect(verify).toHaveBeenCalledWith({ password: 'password-for-test' }, expect.anything());
  expect(posts).toEqual([{ decision: 'allow' }, { decision: 'allow' }]);
});

it.each([false, true])('restarts rather than retrying bound consent after passkey sign-in (TOTP challenge: %s)', async (twoFactorRedirect) => {
  serveConsent();
  serveAccount(true);
  let submissions = 0;
  vi.spyOn(actions.signInWithPasskey, 'mutationFn').mockResolvedValue({ token: null, twoFactorRedirect });
  const verify = vi.spyOn(actions.verifyTotp, 'mutationFn')
    .mockRejectedValueOnce(new Error('Invalid code'))
    .mockResolvedValue({ token: 'new-session-token', twoFactorRedirect: false });
  server.use(http.post(`${endpoint}/decision`, () => { submissions += 1; return needsStepUp(); }));
  renderRoute(OAuthConsentPage, `${consent}?request=${id}`);
  await userEvent.click(await screen.findByRole('button', { name: en.oauth.allow }));
  expect(await screen.findByRole('textbox', { name: en.oauth.totp })).toBeVisible();
  expect(screen.queryByLabelText(en.oauth.password)).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: en.auth.passkeyLink }));

  if (twoFactorRedirect) {
    await waitFor(() => expect(screen.queryByRole('button', { name: en.auth.passkeyLink })).not.toBeInTheDocument());
    expect(screen.queryByRole('link', { name: en.oauth.restart })).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: en.oauth.totp }), '111111');
    await userEvent.click(screen.getByRole('button', { name: en.oauth.verify }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('link', { name: en.oauth.restart })).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: en.oauth.totp }), '123456');
    await userEvent.click(screen.getByRole('button', { name: en.oauth.verify }));
  }

  expect(await screen.findByRole('link', { name: en.oauth.restart })).toHaveAttribute('href', restartTo);
  expect(submissions).toBe(1);
  expect(verify).toHaveBeenCalledTimes(twoFactorRedirect ? 2 : 0);
});

const denialCallback = 'https://sign-in.example.com/callback?error=access_denied&state=state&iss=https%3A%2F%2Fissuer.example.com';
const denyRead = () => server.use(http.get(endpoint, () => HttpResponse.json({ error: 'access_denied' }, { status: 403 })));
const denyDecision = () => HttpResponse.json({ error: 'access_denied', redirectTo: denialCallback }, { status: 403 });

it.each(['allow', 'deny', 'read'] as const)('shows a manual callback without navigating when %s returns a callback', async (operation) => {
  if (operation === 'read') server.use(http.get(endpoint, denyDecision));
  else {
    serveConsent();
    server.use(http.post(`${endpoint}/decision`, denyDecision));
  }
  const navigate = vi.fn<(url: string) => void>();
  renderRoute(() => <OAuthConsentPage navigate={navigate} />, `${consent}?request=${id}`);
  if (operation !== 'read') await userEvent.click(await screen.findByRole('button', { name: en.oauth[operation] }));
  const link = await screen.findByRole('link', { name: en.oauth.continueToClient });
  expect(link).toHaveAttribute('href', denialCallback);
  expect(link).toHaveAttribute('rel', 'noreferrer');
  expect(screen.getByRole('alert')).toHaveTextContent('access_denied');
  expect(screen.getByText(en.oauth.consentDeniedDescription)).toBeVisible();
  expect(navigate).not.toHaveBeenCalled();
});

it('returns through an explicit deny decision after a read without a callback', async () => {
  denyRead();
  const navigate = vi.fn<(url: string) => void>();
  const choices: unknown[] = [];
  let finish: () => void = () => undefined;
  const response = new Promise<ReturnType<typeof denyDecision>>((resolve) => { finish = () => resolve(denyDecision()); });
  server.use(http.post(`${endpoint}/decision`, async ({ request }) => {
    choices.push(await request.json());
    return response;
  }));
  renderRoute(() => <OAuthConsentPage navigate={navigate} />, `${consent}?request=${id}`);
  try {
    const button = await screen.findByRole('button', { name: en.oauth.continueToClient });
    expect(screen.getByRole('alert')).toHaveTextContent('access_denied');
    expect(screen.queryByRole('link', { name: en.oauth.continueToClient })).toBeNull();
    expect(choices).toEqual([]);
    expect(navigate).not.toHaveBeenCalled();
    await userEvent.click(button);
    await waitFor(() => expect(choices).toEqual([{ decision: 'deny' }]));
    expect(button).toBeDisabled();
    expect(navigate).not.toHaveBeenCalled();
  } finally {
    finish();
  }
  await waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith(denialCallback));
});

it.each([401, 404])('shows restart instead of navigating when the denial decision returns %s', async (status) => {
  denyRead();
  server.use(http.post(`${endpoint}/decision`, () => HttpResponse.json({ error: 'unavailable' }, { status })));
  const navigate = vi.fn<(url: string) => void>();
  renderRoute(() => <OAuthConsentPage navigate={navigate} />, `${consent}?request=${id}`);
  await userEvent.click(await screen.findByRole('button', { name: en.oauth.continueToClient }));
  expect(await screen.findByRole('heading', { name: en.oauth.restartTitle })).toBeVisible();
  expect(navigate).not.toHaveBeenCalled();
});

it('builds a safe returnTo for a signed-out browser and ignores query-supplied returnTo', async () => {
  server.use(http.get(endpoint, () => HttpResponse.json({ error: 'login_required' }, { status: 401 })));
  renderRoute(OAuthConsentPage, `${consent}?request=${id}&returnTo=//attacker.example`);
  const href = (await screen.findByRole('link', { name: en.oauth.signInAgain })).getAttribute('href') ?? '';
  const target = new URL(href, window.location.origin);
  expect(target.pathname).toBe('/login');
  expect(target.searchParams.get('returnTo')).toBe(`${consent}?request=${id}`);
});

it.each([
  ['access_denied', 'access_denied'],
  ['%3Cscript%3E', 'invalid_request'],
  ['invalid_client&code=access_denied', 'invalid_request'],
])('shows only an allow-listed error for code %s', async (input, expected) => {
  renderRoute(OAuthErrorPage, `/oauth/error?code=${input}&error_description=private-data&returnTo=//attacker.example`);
  expect(await screen.findByRole('alert')).toHaveTextContent(expected);
  expect(screen.queryByText('private-data')).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
  await waitFor(() => expect(document.head.querySelector('meta[name="referrer"]')).toHaveAttribute('content', 'same-origin'));
});
