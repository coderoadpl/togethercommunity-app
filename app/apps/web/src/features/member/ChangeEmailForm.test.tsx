import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '#core/client/index.js';
import { appError } from '#core/domain/index.js';

import { en } from '../../i18n/en.js';
import { LanguageProvider, type Language } from '../../i18n/index.js';
import { pl } from '../../i18n/pl.js';
import { languagePreference } from '../../theme-mode.js';
import { ChangeEmailForm } from './ChangeEmailForm.js';

interface FormState {
  hasPassword?: boolean;
  sentTo?: string | null;
  error?: Error | null;
  language?: Language;
}

const renderForm = ({ hasPassword = true, sentTo = null, error = null, language = 'en' }: FormState = {}) => {
  languagePreference.save(language);
  const onSubmit = vi.fn();
  const view = render(
    <LanguageProvider>
      <ChangeEmailForm hasPassword={hasPassword} pending={false} sentTo={sentTo} error={error} onSubmit={onSubmit} />
    </LanguageProvider>,
  );
  const rerender = (next: FormState) => view.rerender(
    <LanguageProvider>
      <ChangeEmailForm hasPassword={hasPassword} pending={false} sentTo={next.sentTo ?? null} error={next.error ?? null} onSubmit={onSubmit} />
    </LanguageProvider>,
  );
  return { onSubmit, rerender };
};

const fillAndSubmit = async () => {
  const user = userEvent.setup();
  await user.click(screen.getByTestId('change-email-open'));
  await user.type(screen.getByLabelText(en.changeEmail.newEmailLabel), 'next@example.test');
  await user.type(screen.getByLabelText(en.changeEmail.passwordLabel), 'current-password');
  await user.click(screen.getByTestId('change-email-submit'));
};

describe('ChangeEmailForm', () => {
  it('submits the new address with the current password from labelled fields', async () => {
    const { onSubmit } = renderForm();

    await fillAndSubmit();

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ newEmail: 'next@example.test', password: 'current-password' });
  });

  it('shows the same neutral notice for every accepted request', () => {
    renderForm({ sentTo: 'next@example.test' });

    const notice = screen.getByTestId('change-email-sent');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent(en.changeEmail.sentTitle);
    expect(notice).toHaveTextContent(en.changeEmail.sentBody({ email: 'next@example.test', minutes: 30 }));
  });

  it('ties a rejected password to the password field', async () => {
    const { rerender } = renderForm();
    await fillAndSubmit();

    rerender({ error: new ApiError(appError('invalid_credentials', 'The password is incorrect')) });

    const password = screen.getByLabelText(en.changeEmail.passwordLabel);
    expect(password).toHaveAttribute('aria-invalid', 'true');
    expect(password).toHaveAccessibleDescription(`${en.changeEmail.passwordHint} ${en.changeEmail.invalidPassword}`);
  });

  it('ties the current address and a malformed address to the address field', async () => {
    const { rerender } = renderForm();
    await fillAndSubmit();

    rerender({ error: new ApiError(appError('validation', 'same', { reason: 'same_address' })) });
    expect(screen.getByLabelText(en.changeEmail.newEmailLabel)).toHaveAccessibleDescription(en.changeEmail.sameAddress);

    rerender({ error: new ApiError(appError('validation', 'Enter a valid email address and your password')) });
    expect(screen.getByLabelText(en.changeEmail.newEmailLabel)).toHaveAccessibleDescription(en.changeEmail.invalidEmail);
  });

  it('shows a rate limit as a form error', async () => {
    const { rerender } = renderForm();
    await fillAndSubmit();

    rerender({ error: new ApiError(appError('rate_limited', 'Too many requests')) });

    expect(screen.getByTestId('change-email-remote-error')).toBeInTheDocument();
  });

  it('asks a passwordless account to set a password first, in Polish too', () => {
    renderForm({ hasPassword: false, language: 'pl' });

    expect(screen.queryByTestId('change-email-open')).toBeNull();
    expect(screen.getByTestId('change-email-password-required')).toHaveTextContent(pl.changeEmail.passwordRequiredNotice);
  });
});
