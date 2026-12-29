import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { en } from '../../i18n/en.js';
import { LanguageProvider, useTranslations } from '../../i18n/index.js';
import { pl } from '../../i18n/pl.js';
import { languagePreference } from '../../theme-mode.js';
import { LanguageSwitcher } from './LanguageSwitcher.js';

const Probe = () => {
  const t = useTranslations();
  return <p data-testid="checkout-cta">{t.checkout.submitPending}</p>;
};

const renderSwitcher = () =>
  render(
    <LanguageProvider>
      <LanguageSwitcher />
      <Probe />
    </LanguageProvider>,
  );

describe('LanguageSwitcher', () => {
  it('switches the English default to Polish and back', async () => {
    const user = userEvent.setup();
    renderSwitcher();

    expect(screen.getByTestId('language-switcher')).toBeInTheDocument();
    expect(screen.getByTestId('checkout-cta')).toHaveTextContent(en.checkout.submitPending);

    await user.click(screen.getByRole('button', { name: 'pl' }));

    expect(screen.getByTestId('checkout-cta')).toHaveTextContent(pl.checkout.submitPending);

    await user.click(screen.getByRole('button', { name: 'en' }));
    expect(screen.getByTestId('checkout-cta')).toHaveTextContent(en.checkout.submitPending);
  });

  it('restores the persisted language on a fresh mount', async () => {
    const user = userEvent.setup();
    const first = renderSwitcher();

    await user.click(screen.getByRole('button', { name: 'pl' }));
    expect(screen.getByTestId('checkout-cta')).toHaveTextContent(pl.checkout.submitPending);
    first.unmount();

    renderSwitcher();
    expect(screen.getByTestId('checkout-cta')).toHaveTextContent(pl.checkout.submitPending);
  });

  const renderStoredPolishWhileItLoads = async (settlePolish: () => Promise<void>) => {
    languagePreference.save('pl');
    vi.resetModules();
    vi.doMock('../../i18n/pl.js', async () => {
      await settlePolish();
      return { pl };
    });
    const [i18n, { LanguageSwitcher: FreshSwitcher }] = await Promise.all([
      import('../../i18n/index.js'),
      import('./LanguageSwitcher.js'),
    ]);
    const FreshProbe = () => <p data-testid="checkout-cta">{i18n.useTranslations().checkout.submitPending}</p>;
    render(
      <i18n.LanguageProvider>
        <FreshSwitcher />
        <FreshProbe />
      </i18n.LanguageProvider>,
    );
  };

  it('paints a persisted Polish choice only once its dictionary has arrived', async () => {
    let deliverDictionary: () => void = () => undefined;
    const dictionaryHeld = new Promise<void>((resolve) => {
      deliverDictionary = resolve;
    });

    try {
      await renderStoredPolishWhileItLoads(() => dictionaryHeld);
      expect(screen.queryByTestId('checkout-cta')).not.toBeInTheDocument();

      deliverDictionary();
      expect(await screen.findByTestId('checkout-cta')).toHaveTextContent(pl.checkout.submitPending);
      expect(screen.getByRole('button', { name: 'pl' })).toHaveAttribute('aria-pressed', 'true');
    } finally {
      vi.doUnmock('../../i18n/pl.js');
      vi.resetModules();
    }
  });

  it('shows English, and says so, when a persisted Polish choice cannot load its dictionary', async () => {
    try {
      await renderStoredPolishWhileItLoads(() => Promise.reject(new Error('chunk unavailable')));

      expect(await screen.findByTestId('checkout-cta')).toHaveTextContent(en.checkout.submitPending);
      expect(screen.getByRole('button', { name: 'en' })).toHaveAttribute('aria-pressed', 'true');
      expect(document.documentElement.lang).toBe('en');
    } finally {
      vi.doUnmock('../../i18n/pl.js');
      vi.resetModules();
    }
  });
});
