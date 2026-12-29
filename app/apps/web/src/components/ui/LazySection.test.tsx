import { render, screen } from '@testing-library/react';
import { lazy, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { en } from '../../i18n/en.js';
import { LanguageProvider } from '../../i18n/index.js';
import { LazySection } from './LazySection.js';

const renderInLanguage = (ui: ReactNode) => render(<LanguageProvider>{ui}</LanguageProvider>);

describe('LazySection', () => {
  it('renders the loaded section', async () => {
    const Loaded = lazy(async () => ({ default: () => <p>Loaded section</p> }));
    renderInLanguage(<LazySection><Loaded /></LazySection>);
    expect(await screen.findByText('Loaded section')).toBeVisible();
  });

  it('shows a reload prompt in place of a section whose chunk fails to load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Failing = lazy(() => Promise.reject(new Error('chunk load failed')));
    renderInLanguage(<><p>Rest of the page</p><LazySection><Failing /></LazySection></>);
    expect(await screen.findByText(en.common.sectionLoadFailed)).toBeVisible();
    expect(screen.getByRole('button', { name: en.common.reload })).toBeVisible();
    expect(screen.getByText('Rest of the page')).toBeVisible();
  });
});
