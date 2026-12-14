import { useTheme } from '@mui/material/styles';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearListLayoutCopies,
  colorSchemePreference,
  onListLayoutCopiesCleared,
  persistedJsonPreference,
  sessionFlag,
  ThemeModeProvider,
} from '../../theme-mode.js';
import { MEMBER_BACKGROUND } from '../../theme.js';

const ThemeProbe = () => {
  const theme = useTheme();
  return (
    <div data-testid="theme-probe">
      {theme.palette.mode}:{theme.shape.borderRadius}:{theme.palette.background.default}:
      {theme.typography.fontFamily}
    </div>
  );
};

describe('ThemeModeProvider', () => {
  it('provides the warm light member theme by default', () => {
    render(
      <ThemeModeProvider>
        <ThemeProbe />
      </ThemeModeProvider>,
    );

    expect(screen.getByTestId('theme-probe')).toHaveTextContent(
      `light:8:${MEMBER_BACKGROUND.light}:'Inter'`,
    );
  });
});

const denyStorage = (): never => {
  throw new DOMException('Site data is blocked', 'SecurityError');
};

describe('unavailable preference storage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('uses local defaults and still notifies listeners when clearing copies', () => {
    vi.stubGlobal('localStorage', {
      get length() { return denyStorage(); },
      getItem: denyStorage,
      setItem: denyStorage,
      removeItem: denyStorage,
    });
    const preference = persistedJsonPreference('test-preference', () => 'stored', 'fallback');
    const listener = vi.fn();
    const unsubscribe = onListLayoutCopiesCleared(listener);
    try {
      expect(colorSchemePreference.load()).toBe('auto');
      expect(() => colorSchemePreference.save('dark')).not.toThrow();
      expect(preference.load()).toBe('fallback');
      expect(() => preference.save('new')).not.toThrow();
      expect(() => preference.clear()).not.toThrow();
      expect(clearListLayoutCopies).not.toThrow();
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      unsubscribe();
    }
  });

  it('falls back to an unset session flag when the storage getter throws', () => {
    const readStorage = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(denyStorage);
    const flag = sessionFlag('test-flag');

    expect(flag.load()).toBe(false);
    expect(flag.save).not.toThrow();
    expect(flag.clear).not.toThrow();
    expect(readStorage).toHaveBeenCalledTimes(3);
  });
});
