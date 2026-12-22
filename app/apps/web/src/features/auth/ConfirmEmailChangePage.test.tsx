import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, type JsonBodyType } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';

import { API_PATHS } from '#core/contract/index.js';
import { EMAIL_CHANGE_CONFIRM_PATH } from '#core/domain/index.js';

import { en } from '../../i18n/en.js';
import { LanguageProvider } from '../../i18n/index.js';
import { pl } from '../../i18n/pl.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { languagePreference, ThemeModeProvider } from '../../theme-mode.js';
import { ConfirmEmailChangePage } from './ConfirmEmailChangePage.js';

const TOKEN = 'A'.repeat(43);

const renderConfirmPage = async (fragment: string, withLanguage = false) => {
  window.history.replaceState({}, '', `${EMAIL_CHANGE_CONFIRM_PATH}${fragment}`);
  const rootRoute = createRootRoute({ component: ConfirmEmailChangePage });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: [EMAIL_CHANGE_CONFIRM_PATH] }),
  });
  await router.load();
  const page = (
    <ThemeModeProvider>
      <RouterProvider router={router} />
    </ThemeModeProvider>
  );
  return renderWithProviders(withLanguage ? <LanguageProvider>{page}</LanguageProvider> : page);
};

const confirmResponds = (body: JsonBodyType, status = 200) => {
  const seen: unknown[] = [];
  server.use(http.post(API_PATHS.accountEmailChangeConfirm, async ({ request }) => {
    seen.push(await request.json());
    return HttpResponse.json(body, { status });
  }));
  return seen;
};

afterEach(() => {
  languagePreference.save('en');
  window.history.replaceState({}, '', '/');
});

describe('ConfirmEmailChangePage', () => {
  it('changes nothing on load and drops the token from the address bar', async () => {
    const seen = confirmResponds({ ok: true, data: { changed: true, signInRequired: true } });

    await renderConfirmPage(`#token=${TOKEN}`);

    expect(screen.getByTestId('email-change-confirm')).toHaveTextContent(en.confirmEmailChange.submitIdle);
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe(EMAIL_CHANGE_CONFIRM_PATH);
    expect(seen).toEqual([]);
  });

  it('posts the token only on an explicit confirmation and then asks to sign in again', async () => {
    const seen = confirmResponds({ ok: true, data: { changed: true, signInRequired: true } });
    await renderConfirmPage(`#token=${TOKEN}`);

    await userEvent.click(screen.getByTestId('email-change-confirm'));

    expect(await screen.findByRole('heading', { name: en.confirmEmailChange.successTitle })).toHaveFocus();
    expect(seen).toEqual([{ token: TOKEN }]);
    expect(screen.getByRole('link', { name: en.confirmEmailChange.goToLogin })).toHaveAttribute('href', '/login');
  });

  it.each([
    { reason: 'expired', testId: 'email-change-expired', title: en.confirmEmailChange.expiredTitle },
    { reason: 'invalid', testId: 'email-change-invalid', title: en.confirmEmailChange.invalidTitle },
  ])('shows the $reason link state', async ({ reason, testId, title }) => {
    confirmResponds({ ok: false, error: { code: 'not_found', message: 'unusable', details: { reason } } }, 404);
    await renderConfirmPage(`#token=${TOKEN}`);

    await userEvent.click(screen.getByTestId('email-change-confirm'));

    expect(await screen.findByTestId(testId)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: title })).toHaveFocus();
  });

  it('explains when the address was taken before the link was opened', async () => {
    confirmResponds({ ok: false, error: { code: 'conflict', message: 'taken', details: { reason: 'address_taken' } } }, 409);
    await renderConfirmPage(`#token=${TOKEN}`);

    await userEvent.click(screen.getByTestId('email-change-confirm'));

    expect(await screen.findByTestId('email-change-taken')).toHaveTextContent(en.confirmEmailChange.takenBody);
  });

  it.each(['', '#token=short', `?token=${TOKEN}`])('treats %j as an unusable link without calling the server', async (suffix) => {
    const seen = confirmResponds({ ok: true, data: { changed: true, signInRequired: true } });

    await renderConfirmPage(suffix);

    expect(screen.getByTestId('email-change-invalid')).toBeInTheDocument();
    expect(screen.queryByTestId('email-change-confirm')).toBeNull();
    expect(seen).toEqual([]);
  });

  it('speaks Polish', async () => {
    languagePreference.save('pl');
    await renderConfirmPage(`#token=${TOKEN}`, true);

    expect(screen.getByTestId('email-change-confirm')).toHaveTextContent(pl.confirmEmailChange.submitIdle);
  });
});
