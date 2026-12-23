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

  it('paints a persisted Polish choice only once its dictionary has arrived', async () => {
    let deliverDictionary: () => void = () => undefined;
    const dictionaryHeld = new Promise<void>((resolve) => {
      deliverDictionary = resolve;
    });
    languagePreference.save('pl');
    vi.resetModules();
    vi.doMock('../../i18n/pl.js', async () => {
      await dictionaryHeld;
      return { pl };
    });

    try {
      const fresh = await import('../../i18n/index.js');
      const FreshProbe = () => <p data-testid="checkout-cta">{fresh.useTranslations().checkout.submitPending}</p>;
      render(
        <fresh.LanguageProvider>
          <FreshProbe />
        </fresh.LanguageProvider>,
      );

      expect(screen.queryByTestId('checkout-cta')).not.toBeInTheDocument();
      deliverDictionary();
      expect(await screen.findByTestId('checkout-cta')).toHaveTextContent(pl.checkout.submitPending);
    } finally {
      vi.doUnmock('../../i18n/pl.js');
      vi.resetModules();
    }
  });
});
