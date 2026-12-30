import { render, screen } from '@testing-library/react';
import { Chip, Link } from '@mui/material';
import { decomposeColor, ThemeProvider } from '@mui/material/styles';
import { describe, expect, it } from 'vitest';

import { applyBranding, contrastRatio, toHex } from '../../theme-branding.js';
import { createThemeForMode, StatusPill } from '../../theme.js';

const composite = (foreground: string, background: string): string => {
  const values = decomposeColor(foreground).values;
  const opacity = values[3] ?? 1;
  const backdrop = decomposeColor(background).values;
  return `#${values.slice(0, 3).map((value, index) => Math.round(value * opacity + (backdrop[index] ?? 0) * (1 - opacity)).toString(16).padStart(2, '0')).join('')}`;
};

describe('Studio accent readability', () => {
  it.each(['light', 'dark'] as const)('keeps every %s status readable on a page or card', (scheme) => {
    const theme = createThemeForMode('shadcn', undefined, scheme, 'studio');
    const tones = ['positive', 'neutral', 'warning', 'negative', 'info'] as const;
    render(<ThemeProvider theme={theme}>{tones.map((tone) => <StatusPill key={tone} tone={tone}>{tone}</StatusPill>)}</ThemeProvider>);
    for (const tone of tones) {
      const style = getComputedStyle(screen.getByText(tone));
      for (const backdrop of [theme.palette.background.paper, theme.palette.background.default]) {
        expect(contrastRatio(toHex(style.color), composite(style.backgroundColor, backdrop))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it.each(['light', 'dark'] as const)('keeps every %s semantic chip readable on a page or card', (scheme) => {
    const theme = createThemeForMode('shadcn', undefined, scheme, 'studio');
    const colors = ['success', 'warning', 'error', 'info'] as const;
    const variants = ['filled', 'outlined'] as const;
    render(<ThemeProvider theme={theme}>{variants.flatMap((variant) => colors.map((color) => <Chip key={`${variant}-${color}`} variant={variant} color={color} label={`${variant}-${color}`} />))}</ThemeProvider>);
    for (const variant of variants) for (const color of colors) {
      const root = screen.getByText(`${variant}-${color}`).closest('.MuiChip-root');
      if (root === null) throw new Error('Missing chip');
      const style = getComputedStyle(root);
      for (const backdrop of [theme.palette.background.paper, theme.palette.background.default]) {
        expect(contrastRatio(toHex(style.color), composite(style.backgroundColor, backdrop))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it.each(['light', 'dark'] as const)('keeps the %s link accent independent of neutral primary buttons', (scheme) => {
    const theme = applyBranding(createThemeForMode('shadcn', undefined, scheme, 'studio'), null);
    render(<ThemeProvider theme={theme}><Link href="/account">Open account</Link></ThemeProvider>);
    const ink = toHex(getComputedStyle(screen.getByRole('link')).color);
    expect(ink).not.toBe(toHex(theme.palette.primary.main));
    expect(contrastRatio(ink, theme.palette.background.paper)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(ink, theme.palette.background.default)).toBeGreaterThanOrEqual(4.5);
  });
});
