import type { ElementType } from 'react';
import { Accordion, Alert, Backdrop, Badge, Box, Breadcrumbs, Button, ButtonBase, Chip, Dialog, DialogActions, DialogTitle, Drawer, IconButton, LinearProgress, Link, List, ListItem, ListItemButton, ListItemText, MenuItem, OutlinedInput, Paper, Popover, Stack, SvgIcon, TableCell, TableContainer, Tabs, TextField, Typography } from '@mui/material';
import { alpha, createTheme, darken, lighten, styled, type CSSObject, type Theme, type TypographyVariantsOptions } from '@mui/material/styles';

import { accentOnSurface, mix, toHex, studioAvatarGradient, type AccentGradient } from './theme-branding.js';

import { progressTokens } from './theme-progress.js';

/**
 * The entire "engineer's logbook" visual language lives in this theme:
 * colors, fonts and component overrides. Pages only use MUI components
 * with their stock props/variants, plus `sx` for layout and spacing.
 * The accent hue is derived from the tenant slug, so each tenant gets
 * its own theme instance via a nested ThemeProvider.
 *
 * Values mirror the original hand-written stylesheet 1:1 (pixel-diffed
 * against it); do not "round" them to Material defaults.
 */

export const FONT_MONO = "ui-monospace, 'SF Mono', 'Cascadia Code', Menlo, Consolas, monospace";
export const MEMBER_BOTTOM_BAR_HEIGHT = '4.9375rem';
export const SHELL_TOOLBAR_MIN_HEIGHT = 52;
export const SHELL_ANCHOR_SCROLL_MARGIN = `calc(var(--member-app-bar-height, ${SHELL_TOOLBAR_MIN_HEIGHT}px) + 1rem)`;
export const SHELL_ANCHOR_TARGET_STYLE = {
  scrollMarginTop: SHELL_ANCHOR_SCROLL_MARGIN,
  '&:focus': { outline: 'none' },
} as const;
export const COURSE_TREE_SCROLL_PADDING_REM = 0.5;
const FONT_DISPLAY =
  "'Iowan Old Style', 'Palatino Linotype', 'Book Antiqua', Palatino, Georgia, serif";

declare module '@mui/material/styles' {
  interface Theme {
    surface?: ThemeSurface;
    headerRule?: string;
    borderStrong?: string;
    numericFontFamily?: string;
    statusAccent?: string;
    moneyColor?: string;
    primaryActive?: string;
    emberCta?: {
      main: string;
      hover: string;
      active: string;
      contrastText: string;
    };
    /** Focus-ring base color; themes that set it let applyBranding tint focus with the tenant accent. */
    focusRing?: string;
    /** Link ink; themes that leave it unset follow the branding-tinted primary. */
    linkColor?: string;
    /** Present only when a tenant supplied an accent, so accent-driven decoration can opt out. */
    brandAccent?: string;
    /** Input outline that clears the WCAG 1.4.11 non-text minimum against surface and background. */
    borderInput?: string;
    /** Label color on an accent fill. */
    accentInk?: string;
    /** Accent as type on the page background. */
    accentText?: string;
  }
  interface ThemeOptions {
    surface?: ThemeSurface;
    headerRule?: string;
    borderStrong?: string;
    numericFontFamily?: string;
    statusAccent?: string;
    moneyColor?: string;
    primaryActive?: string;
    emberCta?: {
      main: string;
      hover: string;
      active: string;
      contrastText: string;
    };
    focusRing?: string;
    linkColor?: string;
    brandAccent?: string;
    borderInput?: string;
    accentInk?: string;
    accentText?: string;
  }
}

const linkInk = (theme: Theme): string => theme.surface === 'studio'
  ? accentOnSurface(theme.brandAccent ?? theme.emberCta?.main ?? theme.palette.primary.main, theme.palette.background.paper, 4.5)
  : theme.accentText ?? theme.linkColor ?? theme.palette.primary.dark;

const PAPER = '#f6f2ea';
const PAPER_RAISED = '#fdfbf6';
const INK = '#191512';
const INK_SOFT = '#5c5348';
const LINE = 'rgba(25, 21, 18, 0.14)';
const LINE_STRONG = 'rgba(25, 21, 18, 0.55)';

/**
 * MUI picks `contrastText` against a 3:1 floor, which is WCAG AA for large text
 * only; filled chips and buttons render at 12–13px. Raising the floor makes the
 * automatic pick land on dark ink wherever white would fail AA.
 */
const CONTRAST_THRESHOLD = 4.5;

// Shadcn is the only maintained base theme; the other modes are Storybook-only BYO examples (see app/docs/storybook.md).
export const MODES = [
  { id: 'logbook', label: 'Logbook' },
  { id: 'material', label: 'Material' },
  { id: 'quiet-studio', label: 'Quiet Studio' },
  { id: 'scoreboard', label: 'Scoreboard' },
  { id: 'shadcn', label: 'Shadcn' },
  { id: 'signal-mono', label: 'Signal Mono' },
  { id: 'steady-frame', label: 'Steady Frame' },
] as const;

type ThemeModeOption = (typeof MODES)[number];
export type ThemeMode = ThemeModeOption['id'];
export type ResolvedColorScheme = 'light' | 'dark';

/**
 * Member and creator surfaces share one base theme and one accessibility floor
 * (perceivable input outlines, touch-sized controls); only the page palette
 * differs, so the member flavour reads as the warm sign-in surface while the
 * studio stays on the denser creator look.
 */
export type ThemeSurface = 'member' | 'studio';

export const MEMBER_BACKGROUND: Record<ResolvedColorScheme, string> = {
  light: '#F7F4EF',
  dark: '#0F1012',
};

export const BORDER_INPUT: Record<ResolvedColorScheme, string> = {
  light: '#8C8A85',
  dark: '#666B73',
};

const BORDER_INPUT_HOVER: Record<ResolvedColorScheme, string> = { light: '#71717a', dark: '#a1a1aa' };

const MEMBER_CONTROL_MIN_HEIGHT = 48;
const STUDIO_CONTROL_MIN_HEIGHT = 44;
const TOUCH_TARGET_MIN = 44;

/**
 * Stock Material UI look. Only the per-tenant accent carries over as the
 * primary color; h1/h2 are scaled down to page-title sizes (raw MUI h1 is a
 * 6rem display size and would break the layout), everything else is default.
 */
const createPlainTheme = (accentHue?: number): Theme =>
  createTheme({
    palette: {
      contrastThreshold: CONTRAST_THRESHOLD,
      ...(accentHue === undefined
        ? {}
        : {
            // The accent doubles as button text on white and as the AppBar fill;
            // darkened to hsl 70%/28% so both directions clear AA (5.3:1 on white).
            // contrastText is pinned white — at this darkness MUI would otherwise
            // auto-pick near-black, which fails on the accent-filled AppBar.
            primary: {
              main: `hsl(${accentHue} 70% 28%)`,
              dark: `hsl(${accentHue} 74% 22%)`,
              contrastText: '#ffffff',
            },
          }),
    },
    typography: {
      h1: { fontSize: '2.125rem', fontWeight: 400 },
      h2: { fontSize: '1.25rem', fontWeight: 500 },
      button: { textTransform: 'none' },
    },
    components: {
      MuiAlert: {
        defaultProps: {
          severity: 'error',
          variant: 'outlined',
        },
      },
      // The tenant switchers sit inline inside the primary-filled AppBar; their
      // stock dark control text is illegible on the accent, so force solid white
      // (semi-transparent whites do not reach AA on a mid-tone fill).
      MuiAppBar: {
        styleOverrides: {
          colorPrimary: {
            '& .MuiToggleButton-root': { color: '#ffffff' },
            '& .MuiToggleButton-root.Mui-selected': {
              color: '#ffffff',
              backgroundColor: 'rgba(0, 0, 0, 0.25)',
            },
            '& .MuiFormLabel-root': { color: '#ffffff' },
            '& .MuiInputBase-input': { color: '#ffffff' },
            '& .MuiSvgIcon-root': { color: '#ffffff' },
            '& .MuiOutlinedInput-notchedOutline': { borderColor: 'rgba(255, 255, 255, 0.6)' },
          },
        },
      },
    },
  });

export const createThemeForMode = (
  mode: ThemeMode,
  accentHue?: number,
  scheme: ResolvedColorScheme = 'light',
  surface: ThemeSurface = 'studio',
): Theme => {
  if (scheme === 'dark') return createShadcnTheme('dark', surface);
  switch (mode) {
    case 'logbook':
      return createAppTheme(accentHue);
    case 'quiet-studio':
      return createQuietStudioTheme();
    case 'scoreboard':
      return createScoreboardTheme();
    case 'shadcn':
      return createShadcnTheme('light', surface);
    case 'signal-mono':
      return createSignalMonoTheme();
    case 'steady-frame':
      return createSteadyFrameTheme();
    case 'material':
      return createPlainTheme(accentHue);
  }
};

const SHADCN_FONT =
  "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const SHADCN_FONT_DISPLAY = `'Poppins', ${SHADCN_FONT}`;

interface ShadcnTokens {
  background: string;
  surface: string;
  overlay: string;
  muted: string;
  pressed: string;
  input: string;
  toggleSelected: string;
  ink: string;
  inkSoft: string;
  disabledText: string;
  border: string;
  borderStrong: string;
  borderInput: string;
  ember: string;
  emberHover: string;
  emberActive: string;
  emberInk: string;
  primary: string;
  primaryHover: string;
  primaryActive: string;
  primaryType: string;
  primaryInk: string;
  ring: string;
  destructive: string;
  destructiveDark: string;
  destructiveContrast: string;
  success: string;
  successContrast: string;
  warning: string;
  warningText: string;
  warningContrast: string;
  info: string;
  infoContrast: string;
  shadowXs: string;
  shadowMd: string;
  shadowLg: string;
  tooltipBackground: string;
  tooltipText: string;
}

const SHADCN_LIGHT: ShadcnTokens = {
  background: '#FAFAF9',
  surface: '#FFFFFF',
  overlay: '#FFFFFF',
  muted: '#F4F4F2',
  pressed: '#ECEBE9',
  input: '#FFFFFF',
  toggleSelected: '#FFFFFF',
  ink: '#1B1A18',
  inkSoft: '#63615C',
  disabledText: '#8A8781',
  border: '#E6E5E2',
  borderStrong: '#D6D4D0',
  borderInput: '#E6E5E2',
  ember: '#E8682A',
  emberHover: '#DA5D22',
  emberActive: '#D8571F',
  emberInk: '#1C120B',
  primary: '#1B1A18',
  primaryHover: '#2F2D2A',
  primaryActive: '#3B3936',
  primaryType: '#1B1A18',
  primaryInk: '#FFFFFF',
  ring: '#E8682A',
  destructive: '#C21E1E',
  destructiveDark: '#A81A1A',
  destructiveContrast: '#FFFFFF',
  success: '#147036',
  successContrast: '#FFFFFF',
  warning: '#D97706',
  warningText: '#A34D08',
  warningContrast: '#231303',
  info: '#0E7490',
  infoContrast: '#FFFFFF',
  shadowXs: '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
  shadowMd: '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1)',
  shadowLg: '0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1)',
  tooltipBackground: '#1B1A18',
  tooltipText: '#FFFFFF',
};

const SHADCN_DARK: ShadcnTokens = {
  background: '#101113',
  surface: '#17181B',
  overlay: '#1D1F22',
  muted: '#1B1D20',
  pressed: '#26282D',
  input: '#101113',
  toggleSelected: '#26282D',
  ink: '#EDEEF0',
  inkSoft: '#A0A3A8',
  disabledText: '#686C72',
  border: '#26282C',
  borderStrong: '#33363C',
  borderInput: '#26282C',
  ember: '#E8682A',
  emberHover: '#EE7B40',
  emberActive: '#EE7B40',
  emberInk: '#1C120B',
  primary: '#EDEEF0',
  primaryHover: '#D9DBDE',
  primaryActive: '#C9CCD0',
  primaryType: '#EDEEF0',
  primaryInk: '#101113',
  ring: '#E8682A',
  destructive: '#F0857A',
  destructiveDark: '#F0857A',
  destructiveContrast: '#2A0F0B',
  success: '#55C382',
  successContrast: '#0C1F15',
  warning: '#E5A84B',
  warningText: '#E5A84B',
  warningContrast: '#231303',
  info: '#85B8DC',
  infoContrast: '#1B1815',
  shadowXs: '0 1px 2px 0 rgba(0, 0, 0, 0.45)',
  shadowMd: '0 4px 10px -2px rgba(0, 0, 0, 0.55)',
  shadowLg: '0 12px 24px -6px rgba(0, 0, 0, 0.60)',
  tooltipBackground: '#EDEEF0',
  tooltipText: '#16171A',
};

const MEMBER_TOKENS = (scheme: ResolvedColorScheme): Pick<ShadcnTokens, 'background' | 'input'> => ({
  background: MEMBER_BACKGROUND[scheme],
  input: scheme === 'dark' ? MEMBER_BACKGROUND[scheme] : '#FFFFFF',
});

const shadcnMemberTypeScale = (inkSoft: string): TypographyVariantsOptions => ({
  body1: { fontSize: '0.875rem', lineHeight: 1.6 },
  body2: { fontSize: '0.8125rem', lineHeight: 1.55 },
  h1: {
    fontFamily: SHADCN_FONT_DISPLAY,
    fontSize: '1.875rem',
    fontWeight: 700,
    letterSpacing: '-0.025em',
    lineHeight: 1.2,
  },
  h2: {
    fontFamily: SHADCN_FONT_DISPLAY,
    fontSize: '1.125rem',
    fontWeight: 600,
    letterSpacing: '-0.015em',
    lineHeight: 1.4,
  },
  h3: {
    fontFamily: SHADCN_FONT_DISPLAY,
    fontSize: '1rem',
    fontWeight: 600,
    lineHeight: 1.45,
  },
  overline: {
    fontSize: '0.75rem',
    fontWeight: 500,
    letterSpacing: 0,
    lineHeight: 1.7,
    textTransform: 'none',
    color: inkSoft,
  },
  caption: { fontSize: '0.75rem', lineHeight: 1.5, color: inkSoft },
});

const shadcnStudioTypeScale = (inkSoft: string): TypographyVariantsOptions => ({
  body1: { fontSize: '0.875rem', lineHeight: '1.25rem' },
  body2: { fontSize: '0.8125rem', lineHeight: '1.125rem' },
  h1: {
    fontFamily: SHADCN_FONT_DISPLAY,
    fontSize: '1.75rem',
    fontWeight: 700,
    letterSpacing: '-0.015em',
    lineHeight: '2.25rem',
  },
  h2: {
    fontFamily: SHADCN_FONT_DISPLAY,
    fontSize: '1.125rem',
    fontWeight: 600,
    letterSpacing: '-0.005em',
    lineHeight: '1.625rem',
  },
  h3: {
    fontFamily: SHADCN_FONT,
    fontSize: '0.9375rem',
    fontWeight: 600,
    lineHeight: '1.375rem',
  },
  overline: {
    fontSize: '0.75rem',
    fontWeight: 500,
    letterSpacing: 0,
    lineHeight: '1rem',
    textTransform: 'none',
    color: inkSoft,
  },
  caption: { fontSize: '0.75rem', lineHeight: '1rem', color: inkSoft },
});

const createShadcnTheme = (scheme: ResolvedColorScheme, surface: ThemeSurface = 'studio'): Theme => {
  const member = surface === 'member';
  const studioAccent = scheme === 'dark' ? SHADCN_DARK.ember : SHADCN_LIGHT.emberActive;
  const controlMinHeight = member ? MEMBER_CONTROL_MIN_HEIGHT : STUDIO_CONTROL_MIN_HEIGHT;
  const base = scheme === 'dark' ? SHADCN_DARK : SHADCN_LIGHT;
  const tokens: ShadcnTokens = {
    ...base,
    borderInput: member ? BORDER_INPUT[scheme] : base.inkSoft,
    ...(member ? MEMBER_TOKENS(scheme) : {}),
  };
  const {
    background: SHADCN_BG,
    surface: SHADCN_SURFACE,
    overlay: SHADCN_OVERLAY,
    muted: SHADCN_MUTED,
    pressed: SHADCN_PRESSED,
    input: SHADCN_INPUT,
    toggleSelected: SHADCN_TOGGLE_SELECTED,
    ink: SHADCN_INK,
    inkSoft: SHADCN_INK_SOFT,
    disabledText: SHADCN_DISABLED_TEXT,
    border: SHADCN_BORDER,
    borderStrong: SHADCN_BORDER_STRONG,
    borderInput: SHADCN_BORDER_INPUT,
    ember: SHADCN_EMBER,
    emberHover: SHADCN_EMBER_HOVER,
    emberActive: SHADCN_EMBER_ACTIVE,
    emberInk: SHADCN_EMBER_INK,
    primary: SHADCN_PRIMARY,
    primaryHover: SHADCN_PRIMARY_HOVER,
    primaryActive: SHADCN_PRIMARY_ACTIVE,
    primaryType: SHADCN_PRIMARY_TYPE,
    primaryInk: SHADCN_PRIMARY_INK,
    ring: SHADCN_RING,
    destructive: SHADCN_DESTRUCTIVE,
    destructiveDark: SHADCN_DESTRUCTIVE_DARK,
    destructiveContrast: SHADCN_DESTRUCTIVE_CONTRAST,
    success: SHADCN_SUCCESS,
    successContrast: SHADCN_SUCCESS_CONTRAST,
    warning: SHADCN_WARNING,
    warningText: SHADCN_WARNING_TEXT,
    warningContrast: SHADCN_WARNING_CONTRAST,
    info: SHADCN_INFO,
    infoContrast: SHADCN_INFO_CONTRAST,
    shadowXs: SHADCN_SHADOW_XS,
    shadowMd: SHADCN_SHADOW_MD,
    shadowLg: SHADCN_SHADOW_LG,
    tooltipBackground: SHADCN_TOOLTIP_BACKGROUND,
    tooltipText: SHADCN_TOOLTIP_TEXT,
  } = tokens;
  const chipTone = (base: string): CSSObject => ({
    backgroundColor: alpha(base, 0.12),
    color: accentOnSurface(base, mix(scheme === 'dark' ? SHADCN_SURFACE : SHADCN_BG, base, 0.18), 4.5),
    '&.MuiChip-clickable:hover': { backgroundColor: alpha(base, 0.18) },
  });
  return createTheme({
    surface,
    headerRule: `1px solid ${SHADCN_BORDER}`,
    borderStrong: SHADCN_BORDER_STRONG,
    focusRing: member ? accentOnSurface(SHADCN_RING, SHADCN_BG) : scheme === 'dark' ? SHADCN_RING : SHADCN_EMBER_ACTIVE,
    borderInput: SHADCN_BORDER_INPUT,
    primaryActive: SHADCN_PRIMARY_ACTIVE,
    emberCta: {
      main: SHADCN_EMBER,
      hover: SHADCN_EMBER_HOVER,
      active: SHADCN_EMBER_ACTIVE,
      contrastText: SHADCN_EMBER_INK,
    },
    palette: {
      mode: scheme,
      contrastThreshold: CONTRAST_THRESHOLD,
      primary: {
        main: SHADCN_PRIMARY,
        light: SHADCN_PRIMARY_HOVER,
        dark: SHADCN_PRIMARY_TYPE,
        contrastText: SHADCN_PRIMARY_INK,
      },
      secondary: {
        main: SHADCN_PRIMARY,
        light: SHADCN_PRIMARY_HOVER,
        dark: SHADCN_PRIMARY_TYPE,
        contrastText: SHADCN_PRIMARY_INK,
      },
      success: { main: SHADCN_SUCCESS, contrastText: SHADCN_SUCCESS_CONTRAST },
      error: {
        main: SHADCN_DESTRUCTIVE,
        dark: SHADCN_DESTRUCTIVE_DARK,
        contrastText: SHADCN_DESTRUCTIVE_CONTRAST,
      },
      warning: {
        main: SHADCN_WARNING,
        dark: SHADCN_WARNING_TEXT,
        contrastText: SHADCN_WARNING_CONTRAST,
      },
      info: { main: SHADCN_INFO, contrastText: SHADCN_INFO_CONTRAST },
      background: { default: SHADCN_BG, paper: SHADCN_SURFACE },
      text: {
        primary: SHADCN_INK,
        secondary: SHADCN_INK_SOFT,
        disabled: SHADCN_DISABLED_TEXT,
      },
      action: {
        disabled: SHADCN_DISABLED_TEXT,
        disabledBackground: SHADCN_PRESSED,
        hover: SHADCN_MUTED,
        selected: SHADCN_PRESSED,
      },
      divider: SHADCN_BORDER,
    },
    shape: { borderRadius: 8 },
    typography: {
      fontFamily: SHADCN_FONT,
      ...(member ? shadcnMemberTypeScale(SHADCN_INK_SOFT) : shadcnStudioTypeScale(SHADCN_INK_SOFT)),
      button: {
        fontSize: '0.875rem',
        fontWeight: 500,
        letterSpacing: 0,
        lineHeight: 1.45,
        textTransform: 'none',
      },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          ':root': {
            colorScheme: scheme,
            backgroundColor: SHADCN_BG,
          },
          body: {
            backgroundColor: SHADCN_BG,
            WebkitFontSmoothing: 'antialiased',
            MozOsxFontSmoothing: 'grayscale',
          },
          '@keyframes settle': {
            from: { opacity: 0, transform: 'translateY(0.5rem)' },
            to: { opacity: 1, transform: 'none' },
          },
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 8,
            minHeight: member ? MEMBER_CONTROL_MIN_HEIGHT : 36,
            padding: member ? '0.7rem 1rem' : '0.375rem 0.75rem',
            ...(!member ? {
              fontSize: '0.8125rem',
              lineHeight: '1.25rem',
              [theme.breakpoints.down('md')]: { minHeight: TOUCH_TARGET_MIN },
            } : {}),
            boxShadow: 'none',
            '&:focus-visible': {
              outline: `2px solid ${theme.focusRing ?? SHADCN_RING}`,
              outlineOffset: 2,
            },
          }),
          contained: ({ theme }) => ({
            backgroundColor: theme.palette.primary.main,
            color: theme.palette.primary.contrastText,
            boxShadow: member ? SHADCN_SHADOW_XS : 'none',
            '&:hover': { backgroundColor: theme.palette.primary.light, boxShadow: member ? SHADCN_SHADOW_XS : 'none' },
            '&:active': {
              backgroundColor: theme.primaryActive ?? theme.palette.primary.light,
              boxShadow: 'inset 0 1px 2px rgba(0, 0, 0, 0.18)',
            },
            '&.MuiButton-colorError': {
              backgroundColor: theme.palette.error.main,
              color: theme.palette.error.contrastText,
              '&:hover': { backgroundColor: theme.palette.error.dark },
              '&:active': {
                backgroundColor: theme.palette.error.dark,
                boxShadow: 'inset 0 1px 2px rgba(0, 0, 0, 0.18)',
              },
            },
            '&.Mui-disabled': {
              backgroundColor: SHADCN_PRESSED,
              color: SHADCN_DISABLED_TEXT,
              boxShadow: 'none',
              cursor: 'not-allowed',
              opacity: 1,
              pointerEvents: 'auto',
            },
          }),
          outlined: {
            border: `1px solid ${SHADCN_BORDER}`,
            color: SHADCN_INK,
            backgroundColor: SHADCN_SURFACE,
            boxShadow: member ? SHADCN_SHADOW_XS : 'none',
            '&:hover': {
              border: `1px solid ${SHADCN_BORDER_STRONG}`,
              backgroundColor: SHADCN_MUTED,
            },
            '&:active': { backgroundColor: SHADCN_PRESSED },
            '&.MuiButton-colorError': {
              border: `1px solid ${alpha(SHADCN_DESTRUCTIVE, 0.5)}`,
              color: SHADCN_DESTRUCTIVE,
              '&:hover': {
                border: `1px solid ${SHADCN_DESTRUCTIVE}`,
                backgroundColor: alpha(SHADCN_DESTRUCTIVE, 0.08),
              },
              '&:active': { backgroundColor: alpha(SHADCN_DESTRUCTIVE, 0.12) },
            },
            '&.Mui-disabled': {
              border: `1px solid ${SHADCN_BORDER}`,
              backgroundColor: SHADCN_SURFACE,
              color: SHADCN_DISABLED_TEXT,
              boxShadow: 'none',
              cursor: 'not-allowed',
              pointerEvents: 'auto',
            },
          },
          text: {
            color: SHADCN_INK,
            '&:hover': { backgroundColor: SHADCN_MUTED },
            '&:active': { backgroundColor: SHADCN_PRESSED },
            '&.MuiButton-colorError': {
              color: SHADCN_DESTRUCTIVE,
              '&:hover': { backgroundColor: alpha(SHADCN_DESTRUCTIVE, 0.08) },
              '&:active': { backgroundColor: alpha(SHADCN_DESTRUCTIVE, 0.12) },
            },
            '&.Mui-disabled': {
              color: SHADCN_DISABLED_TEXT,
              cursor: 'not-allowed',
              pointerEvents: 'auto',
            },
          },
        },
      },
      MuiCard: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: {
            border: `1px solid ${SHADCN_BORDER}`,
            borderRadius: member ? 12 : 14,
            backgroundImage: 'none',
            boxShadow: member ? SHADCN_SHADOW_XS : 'none',
          },
        },
      },
      MuiPaper: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: { backgroundImage: 'none', boxShadow: 'none' },
          rounded: { borderRadius: member ? 12 : 14 },
          outlined: {
            border: `1px solid ${SHADCN_BORDER}`,
            borderRadius: member ? 12 : 14,
            boxShadow: member ? SHADCN_SHADOW_XS : 'none',
          },
          elevation1: {
            border: `1px solid ${SHADCN_BORDER}`,
            borderRadius: member ? 12 : 14,
            boxShadow: member ? SHADCN_SHADOW_XS : 'none',
          },
          elevation8: {
            border: `1px solid ${SHADCN_BORDER}`,
            borderRadius: 8,
            backgroundColor: SHADCN_OVERLAY,
            boxShadow: SHADCN_SHADOW_MD,
          },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 8,
            minHeight: controlMinHeight,
            ...(!member ? {
              [theme.breakpoints.up('md')]: {
                minHeight: 40,
                '& .MuiOutlinedInput-input': { fontSize: '0.875rem', lineHeight: '1.25rem', padding: '10px 12px' },
                '& input.MuiOutlinedInput-input': { height: '1.25rem' },
              },
              '&.MuiInputBase-multiline': { padding: '10px 12px', minHeight: 96 },
              '&.MuiInputBase-multiline .MuiOutlinedInput-input': { padding: 0 },
            } : {}),
            backgroundColor: SHADCN_INPUT,
            '& .MuiOutlinedInput-notchedOutline': { borderColor: SHADCN_BORDER_INPUT },
            '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: BORDER_INPUT_HOVER[scheme] },
            '&.Mui-focused': { outline: `2px solid ${theme.focusRing ?? SHADCN_RING}`, outlineOffset: 2 },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderColor: theme.focusRing ?? SHADCN_RING,
              borderWidth: 1,
            },
          }),
          input: {
            padding: member ? '0.7rem 0.9rem' : '0.55rem 0.75rem',
            fontSize: '1rem',
            lineHeight: 1.5,
            '&[type="number"]': { fontVariantNumeric: 'tabular-nums' },
          },
        },
      },
      MuiFormLabel: {
        styleOverrides: {
          root: {
            color: SHADCN_INK,
            fontSize: '0.8125rem',
            fontWeight: 500,
            lineHeight: member ? 1.5 : '1.125rem',
            marginBottom: member ? '0.35rem' : '0.375rem',
            '&.Mui-focused': { color: SHADCN_INK },
          },
        },
      },
      MuiInputBase: {
        styleOverrides: {
          input: { '&::placeholder': { color: SHADCN_INK_SOFT, opacity: 1 } },
        },
      },
      MuiLink: {
        defaultProps: { underline: 'hover' },
        styleOverrides: {
          root: ({ theme }) => ({
            color: linkInk(theme),
            fontWeight: 500,
            textDecorationColor: alpha(linkInk(theme), 0.35),
            '&:hover': { textDecorationColor: linkInk(theme) },
            '&[aria-current="true"]': { fontWeight: 600 },
            '&:focus-visible': {
              outline: `2px solid ${theme.focusRing ?? SHADCN_RING}`,
              outlineOffset: 2,
              borderRadius: 4,
            },
          }),
        },
      },
      MuiChip: {
        styleOverrides: {
          root: {
            borderRadius: member ? 8 : 11,
            height: 'auto',
            fontSize: '0.75rem',
            fontWeight: 500,
            lineHeight: member ? 1.45 : 4 / 3,
          },
          label: { padding: member ? '0.16rem 0.6rem' : '3px 8px' },
          colorSuccess: member ? undefined : chipTone(SHADCN_SUCCESS),
          colorError: member ? undefined : chipTone(SHADCN_DESTRUCTIVE),
          colorInfo: member ? undefined : chipTone(SHADCN_INFO),
          colorWarning: member ? {
            backgroundColor: alpha(SHADCN_WARNING, 0.2),
            color: SHADCN_WARNING_TEXT,
          } : chipTone(SHADCN_WARNING),
          outlined: {
            border: `1px solid ${SHADCN_BORDER}`,
            color: SHADCN_INK,
            backgroundColor: SHADCN_SURFACE,
            ...(member ? {
              '&.MuiChip-colorSuccess': { borderColor: alpha(SHADCN_SUCCESS, 0.4), color: SHADCN_SUCCESS },
              '&.MuiChip-colorWarning': { borderColor: alpha(SHADCN_WARNING, 0.4), color: SHADCN_WARNING_TEXT },
            } : {
              '&.MuiChip-colorSuccess': { ...chipTone(SHADCN_SUCCESS), borderColor: 'transparent' },
              '&.MuiChip-colorError': { ...chipTone(SHADCN_DESTRUCTIVE), borderColor: 'transparent' },
              '&.MuiChip-colorInfo': { ...chipTone(SHADCN_INFO), borderColor: 'transparent' },
              '&.MuiChip-colorWarning': { ...chipTone(SHADCN_WARNING), borderColor: 'transparent' },
            }),
          },
        },
      },
      MuiToggleButtonGroup: {
        styleOverrides: {
          root: {
            gap: '0.125rem',
            padding: '0.1875rem',
            borderRadius: 8,
            backgroundColor: SHADCN_MUTED,
            '& .MuiToggleButtonGroup-grouped, & .MuiToggleButtonGroup-firstButton, & .MuiToggleButtonGroup-middleButton, & .MuiToggleButtonGroup-lastButton': {
              border: 0,
              borderRadius: 6,
              marginLeft: 0,
            },
          },
        },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            border: 0,
            borderRadius: 6,
            padding: '0.35rem 0.85rem',
            color: SHADCN_INK_SOFT,
            fontFamily: SHADCN_FONT,
            fontSize: '0.8125rem',
            fontWeight: 500,
            lineHeight: 1.45,
            textTransform: 'none',
            '&:hover': { backgroundColor: 'transparent', color: SHADCN_INK },
            '&.Mui-selected': {
              backgroundColor: SHADCN_TOGGLE_SELECTED,
              color: SHADCN_INK,
              boxShadow: SHADCN_SHADOW_XS,
              '&:hover': { backgroundColor: SHADCN_TOGGLE_SELECTED },
            },
            '&:focus-visible': {
              outline: `2px solid ${theme.focusRing ?? SHADCN_RING}`,
              outlineOffset: 2,
            },
          }),
        },
      },
      MuiTabs: {
        styleOverrides: {
          root: { minHeight: 40 },
          indicator: member
            ? { backgroundColor: SHADCN_INK, height: 2 }
            : { height: 2, padding: '0 10px', boxSizing: 'border-box', backgroundClip: 'content-box', backgroundColor: studioAccent },
        },
      },
      MuiTab: {
        styleOverrides: {
          root: ({ theme }) => ({
            minHeight: 40,
            padding: member ? '0.5rem 0.85rem' : '0 0.75rem',
            color: SHADCN_INK_SOFT,
            fontSize: '0.875rem',
            fontWeight: 500,
            textTransform: 'none',
            '&.Mui-selected': { color: SHADCN_INK },
            '&.Mui-focusVisible': { outline: `2px solid ${theme.focusRing ?? SHADCN_RING}`, outlineOffset: 2 },
          }),
        },
      },
      MuiList: {
        styleOverrides: { root: { paddingTop: 0, paddingBottom: 0 } },
      },
      MuiListItem: {
        styleOverrides: {
          root: {
            border: `1px solid ${SHADCN_BORDER}`,
            borderRadius: 10,
            marginBottom: '0.5rem',
            padding: '0.75rem 1rem',
            backgroundColor: SHADCN_SURFACE,
            transition: 'border-color 120ms ease',
            '&:hover': { borderColor: SHADCN_BORDER_STRONG },
            '&:last-of-type': { marginBottom: 0 },
            '& .MuiListItemText-primary': { fontWeight: 500 },
          },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 8,
            color: SHADCN_INK,
            '&:hover': { backgroundColor: SHADCN_MUTED },
            '&:focus-visible': {
              outline: `2px solid ${theme.focusRing ?? SHADCN_RING}`,
              outlineOffset: 2,
            },
            '& .MuiListItemText-secondary': { color: SHADCN_INK_SOFT },
          }),
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            minWidth: TOUCH_TARGET_MIN,
            minHeight: TOUCH_TARGET_MIN,
            '&:focus-visible': {
              outline: `2px solid ${theme.focusRing ?? SHADCN_RING}`,
              outlineOffset: 2,
            },
          }),
        },
      },
      MuiListItemText: {
        styleOverrides: { secondary: { color: SHADCN_INK_SOFT } },
      },
      MuiTableCell: {
        styleOverrides: {
          root: member
            ? { borderBottom: `1px solid ${SHADCN_BORDER}`, fontSize: '0.875rem', padding: '0.6rem 0.75rem' }
            : { borderBottom: `1px solid ${SHADCN_BORDER}`, fontSize: '0.875rem', lineHeight: '1.25rem', height: 48, padding: '6px 10px' },
          head: member
            ? { color: SHADCN_INK_SOFT, fontSize: '0.8125rem', fontWeight: 500, backgroundColor: 'transparent' }
            : { color: SHADCN_INK_SOFT, fontSize: '0.75rem', lineHeight: '1rem', fontWeight: 500, height: 40, paddingTop: 0, paddingBottom: 0, whiteSpace: 'nowrap', '&&&': { backgroundColor: SHADCN_MUTED } },
          alignRight: { fontVariantNumeric: 'tabular-nums' },
        },
      },
      MuiDivider: {
        styleOverrides: { root: { borderColor: SHADCN_BORDER } },
      },
      MuiAlert: {
        defaultProps: { severity: 'error', variant: 'outlined' },
        styleOverrides: {
          root: {
            borderRadius: 10,
            backgroundColor: SHADCN_SURFACE,
            boxShadow: 'none',
            '& .MuiAlert-icon': { color: 'inherit' },
            '&.MuiAlert-colorError': {
              border: `1px solid ${alpha(SHADCN_DESTRUCTIVE, 0.5)}`,
              color: SHADCN_DESTRUCTIVE,
            },
            '&.MuiAlert-colorSuccess': {
              border: `1px solid ${alpha(SHADCN_SUCCESS, 0.5)}`,
              color: SHADCN_SUCCESS,
            },
            '&.MuiAlert-colorWarning': {
              border: `1px solid ${alpha(SHADCN_WARNING, 0.4)}`,
              color: SHADCN_WARNING_TEXT,
            },
            '&.MuiAlert-colorInfo': {
              border: `1px solid ${alpha(SHADCN_INFO, 0.5)}`,
              color: SHADCN_INFO,
            },
          },
        },
      },
      MuiAppBar: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: {
            backgroundColor: SHADCN_SURFACE,
            color: SHADCN_INK,
            borderBottom: `1px solid ${SHADCN_BORDER}`,
            boxShadow: 'none',
          },
        },
      },
      MuiDrawer: {
        styleOverrides: {
          paper: {
            backgroundColor: SHADCN_BG,
            backgroundImage: 'none',
            borderRight: `1px solid ${SHADCN_BORDER}`,
            boxShadow: 'none',
          },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: {
            border: `1px solid ${SHADCN_BORDER}`,
            borderRadius: 12,
            backgroundColor: SHADCN_OVERLAY,
            boxShadow: SHADCN_SHADOW_LG,
          },
        },
      },
      MuiAutocomplete: {
        styleOverrides: {
          paper: {
            border: `1px solid ${SHADCN_BORDER}`,
            borderRadius: 8,
            backgroundColor: SHADCN_OVERLAY,
            boxShadow: SHADCN_SHADOW_MD,
          },
          option: {
            fontSize: '0.875rem',
            borderRadius: 6,
            margin: '0 0.25rem',
            '&[aria-selected="true"]': { backgroundColor: SHADCN_MUTED },
            '&.Mui-focused': { backgroundColor: SHADCN_MUTED },
          },
        },
      },
      MuiLinearProgress: {
        styleOverrides: {
          root: { height: 6, borderRadius: 999, backgroundColor: SHADCN_BORDER },
          bar: {
            borderRadius: 999,
            backgroundColor: SHADCN_INK,
          },
        },
      },
      MuiTooltip: {
        styleOverrides: {
          tooltip: {
            backgroundColor: SHADCN_TOOLTIP_BACKGROUND,
            color: SHADCN_TOOLTIP_TEXT,
            fontSize: '0.75rem',
            fontWeight: 500,
            borderRadius: 6,
            padding: '0.35rem 0.65rem',
          },
          arrow: { color: SHADCN_TOOLTIP_BACKGROUND },
        },
      },
    },
  });
};

const SIGNAL_FONT_UI =
  "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const SIGNAL_FONT_MONO = "'JetBrains Mono', ui-monospace, 'SFMono-Regular', Consolas, monospace";

const SIGNAL_BG = '#F5F5F3';
const SIGNAL_SURFACE = '#FFFFFF';
const SIGNAL_INK = '#111113';
const SIGNAL_INK_SOFT = '#5A5A5F';
const SIGNAL_ACCENT = '#FF5A36';
const SIGNAL_SUCCESS = '#1C8A5A';
const SIGNAL_ERROR = '#B3261E';
const SIGNAL_DIVIDER = '#DCDCD8';

const createSignalMonoTheme = (): Theme =>
  createTheme({
    headerRule: `1px solid ${SIGNAL_DIVIDER}`,
    linkColor: SIGNAL_INK,
    numericFontFamily: SIGNAL_FONT_MONO,
    statusAccent: SIGNAL_ACCENT,
    palette: {
      mode: 'light',
      contrastThreshold: CONTRAST_THRESHOLD,
      primary: {
        main: SIGNAL_INK,
        dark: SIGNAL_INK,
        contrastText: SIGNAL_SURFACE,
      },
      secondary: {
        main: SIGNAL_ACCENT,
        dark: SIGNAL_ACCENT,
        contrastText: SIGNAL_INK,
      },
      success: { main: SIGNAL_SUCCESS, contrastText: SIGNAL_SURFACE },
      error: { main: SIGNAL_ERROR, contrastText: SIGNAL_SURFACE },
      background: { default: SIGNAL_BG, paper: SIGNAL_SURFACE },
      text: { primary: SIGNAL_INK, secondary: SIGNAL_INK_SOFT },
      divider: SIGNAL_DIVIDER,
    },
    shape: { borderRadius: 4 },
    typography: {
      fontFamily: SIGNAL_FONT_UI,
      body1: { fontSize: '0.9375rem', lineHeight: 1.55 },
      body2: { fontSize: '0.85rem', lineHeight: 1.5 },
      h1: {
        fontSize: '2rem',
        fontWeight: 700,
        letterSpacing: '-0.035em',
        lineHeight: 1.12,
      },
      h2: {
        fontSize: '1.125rem',
        fontWeight: 700,
        letterSpacing: '-0.02em',
        lineHeight: 1.3,
      },
      overline: {
        fontSize: '0.75rem',
        fontWeight: 600,
        letterSpacing: '0.12em',
        lineHeight: 1.6,
        color: SIGNAL_INK_SOFT,
      },
      button: {
        fontSize: '0.75rem',
        fontWeight: 600,
        letterSpacing: '0.1em',
        lineHeight: 1.4,
        // Deliberate exception to the app-wide sentence-case default (D6):
        // uppercase microtype is core to Signal Mono's identity.
        textTransform: 'uppercase',
      },
      caption: { fontSize: '0.78rem', lineHeight: 1.5, color: SIGNAL_INK_SOFT },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          body: {
            backgroundColor: SIGNAL_BG,
            WebkitFontSmoothing: 'antialiased',
            MozOsxFontSmoothing: 'grayscale',
          },
          '@keyframes settle': {
            from: { opacity: 0, transform: 'translateY(0.5rem)' },
            to: { opacity: 1, transform: 'none' },
          },
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 4,
            padding: '0.62rem 1.1rem',
            boxShadow: 'none',
            '&:focus-visible': { outline: `3px solid ${theme.focusRing ?? SIGNAL_ACCENT}`, outlineOffset: 2 },
          }),
          contained: {
            backgroundColor: SIGNAL_INK,
            color: SIGNAL_SURFACE,
            '&:hover': { backgroundColor: SIGNAL_INK, boxShadow: 'none' },
            '&.MuiButton-colorSecondary': {
              backgroundColor: SIGNAL_INK,
              color: SIGNAL_SURFACE,
              '&:hover': { backgroundColor: SIGNAL_INK },
            },
            '&.Mui-disabled': {
              backgroundColor: SIGNAL_INK,
              color: SIGNAL_SURFACE,
              opacity: 0.42,
            },
          },
          outlined: {
            border: `1px solid ${SIGNAL_INK}`,
            color: SIGNAL_INK,
            '&:hover': {
              border: `1px solid ${SIGNAL_INK}`,
              backgroundColor: alpha(SIGNAL_INK, 0.05),
            },
          },
          text: {
            color: SIGNAL_INK,
            minWidth: 0,
            padding: '0.2rem 0',
            borderRadius: 0,
            borderBottom: `1px solid ${SIGNAL_DIVIDER}`,
            '&:hover': {
              backgroundColor: 'transparent',
              borderBottomColor: SIGNAL_ACCENT,
            },
          },
        },
      },
      MuiCard: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: {
            border: `1px solid ${SIGNAL_DIVIDER}`,
            borderRadius: 4,
            backgroundImage: 'none',
            boxShadow: 'none',
          },
        },
      },
      MuiPaper: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: { backgroundImage: 'none', boxShadow: 'none' },
          rounded: { borderRadius: 4 },
          outlined: {
            border: `1px solid ${SIGNAL_DIVIDER}`,
            borderRadius: 4,
            boxShadow: 'none',
            justifySelf: 'start',
            '&:is(form)': { borderTop: `2px solid ${SIGNAL_ACCENT}` },
            '&:is(form) .MuiButton-contained': { width: '100%' },
            '&:is(form) > .MuiStack-root > .MuiTypography-h1': {
              border: `1px solid ${SIGNAL_DIVIDER}`,
              borderBottom: 0,
              padding: '0.85rem 1rem 0.35rem',
            },
            '&:is(form) > .MuiStack-root > .MuiTypography-h1 + .MuiTypography-body1': {
              borderLeft: `1px solid ${SIGNAL_DIVIDER}`,
              borderRight: `1px solid ${SIGNAL_DIVIDER}`,
              padding: '0 1rem 0.65rem',
            },
            '&:is(form) > .MuiStack-root > .MuiTypography-body1 + .MuiTypography-h2': {
              border: `1px solid ${SIGNAL_DIVIDER}`,
              borderTop: 0,
              padding: '0.65rem 1rem',
              textAlign: 'right',
              fontFamily: SIGNAL_FONT_MONO,
              fontVariantNumeric: 'tabular-nums',
            },
          },
          elevation1: {
            border: `1px solid ${SIGNAL_DIVIDER}`,
            borderTop: `2px solid ${SIGNAL_ACCENT}`,
            borderRadius: 4,
            boxShadow: 'none',
          },
          elevation8: {
            border: `1px solid ${SIGNAL_DIVIDER}`,
            borderRadius: 4,
            boxShadow: 'none',
          },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: 4,
            backgroundColor: SIGNAL_SURFACE,
            '& .MuiOutlinedInput-notchedOutline': { borderColor: SIGNAL_DIVIDER },
            '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: SIGNAL_INK_SOFT },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderColor: SIGNAL_INK,
              borderWidth: 2,
            },
          },
          input: {
            padding: '0.65rem 0.8rem',
            fontSize: '0.9375rem',
            lineHeight: 1.5,
            '&[type="number"]': {
              fontFamily: SIGNAL_FONT_MONO,
              fontVariantNumeric: 'tabular-nums',
            },
          },
        },
      },
      MuiFormLabel: {
        styleOverrides: {
          root: {
            color: SIGNAL_INK,
            fontSize: '0.75rem',
            fontWeight: 600,
            letterSpacing: '0.06em',
            lineHeight: 1.5,
            textTransform: 'uppercase',
            marginBottom: '0.35rem',
            '&.Mui-focused': { color: SIGNAL_INK },
          },
        },
      },
      MuiInputBase: {
        styleOverrides: {
          input: { '&::placeholder': { color: SIGNAL_INK_SOFT, opacity: 1 } },
        },
      },
      MuiLink: {
        defaultProps: { underline: 'none' },
        styleOverrides: {
          root: ({ theme }) => ({
            color: linkInk(theme),
            fontWeight: 600,
            borderBottom: `1px solid ${SIGNAL_DIVIDER}`,
            '&[aria-current="true"]': { borderBottom: `2px solid ${SIGNAL_ACCENT}` },
            '&:hover': { borderBottomColor: SIGNAL_ACCENT },
            '&:focus-visible': { outline: `3px solid ${theme.focusRing ?? SIGNAL_ACCENT}`, outlineOffset: 2 },
          }),
        },
      },
      MuiChip: {
        styleOverrides: {
          root: {
            borderRadius: 4,
            height: 'auto',
            color: SIGNAL_INK,
            fontSize: '0.75rem',
            fontWeight: 600,
            letterSpacing: '0.06em',
            textTransform: 'uppercase',
          },
          label: { padding: '0.22rem 0.55rem' },
          outlined: { border: `1px solid ${SIGNAL_DIVIDER}`, backgroundColor: SIGNAL_SURFACE },
          filled: {
            // The `root` override above outranks MUI's own colour-variant rules,
            // so a filled primary chip would paint SIGNAL_INK ink on a SIGNAL_INK
            // fill; restate the declared contrastText here.
            '&.MuiChip-colorPrimary': { color: SIGNAL_SURFACE },
            '&.MuiChip-colorSuccess': { backgroundColor: '#177049', color: SIGNAL_SURFACE },
            '&.MuiChip-colorError': { backgroundColor: SIGNAL_ERROR, color: SIGNAL_SURFACE },
          },
        },
      },
      MuiToggleButtonGroup: {
        styleOverrides: {
          root: {
            gap: '1.5rem',
            backgroundColor: SIGNAL_SURFACE,
            borderBottom: `1px solid ${SIGNAL_DIVIDER}`,
            '& .MuiToggleButtonGroup-grouped, & .MuiToggleButtonGroup-firstButton, & .MuiToggleButtonGroup-middleButton, & .MuiToggleButtonGroup-lastButton': {
              border: 0,
              borderRadius: 0,
              marginLeft: 0,
            },
          },
        },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            border: 0,
            borderRadius: 0,
            padding: '0.75rem 0 0.65rem',
            color: SIGNAL_INK_SOFT,
            fontFamily: SIGNAL_FONT_UI,
            fontSize: '0.75rem',
            fontWeight: 600,
            letterSpacing: '0.12em',
            lineHeight: 1.4,
            textTransform: 'uppercase',
            '&:hover': { backgroundColor: 'transparent', color: SIGNAL_INK },
            '&.Mui-selected': {
              backgroundColor: 'transparent',
              color: SIGNAL_INK,
              boxShadow: `inset 0 -2px 0 ${SIGNAL_ACCENT}`,
              '&:hover': { backgroundColor: 'transparent' },
            },
            '&:focus-visible': { outline: `3px solid ${theme.focusRing ?? SIGNAL_ACCENT}`, outlineOffset: 2 },
          }),
        },
      },
      MuiList: {
        styleOverrides: {
          root: {
            paddingTop: 0,
            paddingBottom: 0,
            '&:has(.MuiListItemText-secondary > .MuiStack-root)': {
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(16rem, 1fr))',
            },
          },
        },
      },
      MuiListItem: {
        styleOverrides: {
          root: {
            borderBottom: `1px solid ${SIGNAL_DIVIDER}`,
            padding: '0.75rem 0.85rem',
            backgroundColor: SIGNAL_SURFACE,
            '&:first-of-type': { borderTop: `1px solid ${SIGNAL_DIVIDER}` },
            '&:has(.MuiListItemText-secondary > .MuiStack-root)': {
              border: `1px solid ${SIGNAL_DIVIDER}`,
              borderRadius: 4,
              marginRight: -1,
              marginBottom: -1,
            },
            '&:has(.MuiListItemText-secondary > .MuiStack-root) .MuiListItemText-primary': {
              fontWeight: 600,
            },
            '&:has(.MuiListItemText-secondary > .MuiStack-root) .MuiListItemText-secondary > .MuiStack-root > span:first-of-type': {
              fontFamily: SIGNAL_FONT_MONO,
              fontWeight: 700,
              fontVariantNumeric: 'tabular-nums',
            },
          },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 0,
            color: SIGNAL_INK,
            '&:hover': { backgroundColor: alpha(SIGNAL_INK, 0.04) },
            '&:focus-visible': { outline: `3px solid ${theme.focusRing ?? SIGNAL_ACCENT}`, outlineOffset: -3 },
            '& .MuiListItemText-secondary': {
              color: SIGNAL_INK_SOFT,
            },
          }),
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            '&:focus-visible': { outline: `3px solid ${theme.focusRing ?? SIGNAL_ACCENT}`, outlineOffset: 2 },
          }),
        },
      },
      MuiListItemText: {
        styleOverrides: { secondary: { color: SIGNAL_INK_SOFT } },
      },
      MuiTableCell: {
        styleOverrides: {
          root: {
            borderBottom: `1px solid ${SIGNAL_DIVIDER}`,
            fontSize: '0.8125rem',
            padding: '0.65rem 0.75rem',
          },
          head: {
            color: SIGNAL_INK,
            fontSize: '0.75rem',
            fontWeight: 600,
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
            backgroundColor: SIGNAL_BG,
          },
          alignRight: {
            fontFamily: SIGNAL_FONT_MONO,
            fontVariantNumeric: 'tabular-nums',
          },
        },
      },
      MuiDivider: {
        styleOverrides: { root: { borderColor: SIGNAL_DIVIDER } },
      },
      MuiAlert: {
        defaultProps: { severity: 'error', variant: 'outlined' },
        styleOverrides: {
          root: {
            border: `1px solid ${SIGNAL_ERROR}`,
            borderRadius: 4,
            backgroundColor: SIGNAL_SURFACE,
            color: SIGNAL_ERROR,
            boxShadow: 'none',
          },
        },
      },
      MuiAppBar: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: {
            backgroundColor: SIGNAL_SURFACE,
            color: SIGNAL_INK,
            borderBottom: `1px solid ${SIGNAL_DIVIDER}`,
            boxShadow: 'none',
          },
        },
      },
      MuiDrawer: {
        styleOverrides: {
          paper: {
            backgroundColor: SIGNAL_SURFACE,
            backgroundImage: 'none',
            borderRight: `1px solid ${SIGNAL_DIVIDER}`,
            boxShadow: 'none',
          },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: {
            border: `1px solid ${SIGNAL_DIVIDER}`,
            borderRadius: 4,
            boxShadow: 'none',
          },
        },
      },
      MuiAutocomplete: {
        styleOverrides: {
          paper: {
            border: `1px solid ${SIGNAL_DIVIDER}`,
            borderRadius: 4,
            boxShadow: 'none',
          },
          option: {
            '&[aria-selected="true"]': { backgroundColor: alpha(SIGNAL_INK, 0.08) },
            '&.Mui-focused': { backgroundColor: alpha(SIGNAL_INK, 0.05) },
          },
        },
      },
      MuiLinearProgress: {
        styleOverrides: {
          root: {
            height: 4,
            borderRadius: 0,
            backgroundColor: SIGNAL_DIVIDER,
          },
          bar: { borderRadius: 0, backgroundColor: SIGNAL_ACCENT },
        },
      },
    },
  });

const FRAME_FONT_UI =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const FRAME_FONT_HEADING =
  "'Manrope', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const FRAME_FONT_MONO = "ui-monospace, 'SF Mono', 'Cascadia Mono', 'Roboto Mono', monospace";

const FRAME_BG = '#F7F6F3';
const FRAME_SURFACE = '#FFFFFF';
const FRAME_PRIMARY = '#274C77';
const FRAME_PRIMARY_DARK = '#1F3D60';
const FRAME_ACCENT = '#A05A0C';
const FRAME_SUCCESS = '#1E7B34';
const FRAME_ERROR = '#B3261E';
const FRAME_INK = '#1C2B33';
const FRAME_INK_SOFT = '#52606D';
const FRAME_DIVIDER = '#E3E0DA';
const FRAME_SHADOW = '0 8px 24px rgba(28, 43, 51, 0.12)';
const FRAME_PRIMARY_TINT = 'rgba(39, 76, 119, 0.1)';

const createSteadyFrameTheme = (): Theme =>
  createTheme({
    headerRule: `1px solid ${FRAME_DIVIDER}`,
    linkColor: FRAME_PRIMARY,
    numericFontFamily: FRAME_FONT_HEADING,
    statusAccent: FRAME_SUCCESS,
    moneyColor: FRAME_ACCENT,
    palette: {
      mode: 'light',
      contrastThreshold: CONTRAST_THRESHOLD,
      primary: {
        main: FRAME_PRIMARY,
        dark: FRAME_PRIMARY_DARK,
        contrastText: FRAME_SURFACE,
      },
      secondary: {
        main: FRAME_PRIMARY,
        dark: FRAME_PRIMARY_DARK,
        contrastText: FRAME_SURFACE,
      },
      success: { main: FRAME_SUCCESS, contrastText: FRAME_SURFACE },
      error: { main: FRAME_ERROR, contrastText: FRAME_SURFACE },
      background: { default: FRAME_BG, paper: FRAME_SURFACE },
      text: { primary: FRAME_INK, secondary: FRAME_INK_SOFT },
      divider: FRAME_DIVIDER,
    },
    shape: { borderRadius: 8 },
    typography: {
      fontFamily: FRAME_FONT_UI,
      body1: { fontSize: '0.9375rem', lineHeight: 1.55 },
      body2: { fontSize: '0.85rem', lineHeight: 1.5 },
      h1: {
        fontFamily: FRAME_FONT_HEADING,
        fontSize: '1.75rem',
        fontWeight: 700,
        letterSpacing: '-0.01em',
        lineHeight: 1.2,
      },
      h2: {
        fontFamily: FRAME_FONT_HEADING,
        fontSize: '1.375rem',
        fontWeight: 600,
        letterSpacing: '-0.005em',
        lineHeight: 1.3,
      },
      h3: {
        fontFamily: FRAME_FONT_HEADING,
        fontSize: '1.0625rem',
        fontWeight: 600,
        lineHeight: 1.4,
      },
      overline: {
        fontSize: '0.72rem',
        fontWeight: 600,
        letterSpacing: '0.06em',
        lineHeight: 1.7,
        color: FRAME_INK_SOFT,
      },
      button: {
        fontSize: '0.9rem',
        fontWeight: 600,
        letterSpacing: 0,
        textTransform: 'none',
      },
      caption: { fontSize: '0.8125rem', lineHeight: 1.5, color: FRAME_INK_SOFT },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          body: {
            backgroundColor: FRAME_BG,
            WebkitFontSmoothing: 'antialiased',
            MozOsxFontSmoothing: 'grayscale',
          },
          code: { fontFamily: FRAME_FONT_MONO },
          '@keyframes settle': {
            from: { opacity: 0, transform: 'translateY(0.5rem)' },
            to: { opacity: 1, transform: 'none' },
          },
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 8,
            padding: '0.55rem 1.2rem',
            boxShadow: 'none',
            '&:hover': { boxShadow: 'none' },
            '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? FRAME_PRIMARY}`, outlineOffset: 2 },
          }),
          contained: {
            '&.Mui-disabled': {
              backgroundColor: FRAME_PRIMARY,
              color: FRAME_SURFACE,
              opacity: 0.42,
            },
          },
          outlined: {
            border: `1px solid ${alpha(FRAME_PRIMARY, 0.4)}`,
            color: FRAME_PRIMARY,
            '&:hover': {
              border: `1px solid ${FRAME_PRIMARY}`,
              backgroundColor: FRAME_PRIMARY_TINT,
            },
          },
          text: {
            color: FRAME_PRIMARY,
            '&:hover': { backgroundColor: alpha(FRAME_PRIMARY, 0.06) },
          },
        },
      },
      MuiPaper: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: { backgroundImage: 'none', boxShadow: 'none' },
          rounded: { borderRadius: 10 },
          outlined: {
            border: `1px solid ${FRAME_DIVIDER}`,
            borderRadius: 12,
            boxShadow: 'none',
          },
          elevation1: {
            border: `1px solid ${FRAME_DIVIDER}`,
            borderRadius: 10,
            boxShadow: 'none',
          },
          elevation8: {
            border: `1px solid ${FRAME_DIVIDER}`,
            borderRadius: 10,
            boxShadow: FRAME_SHADOW,
          },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: 8,
            backgroundColor: FRAME_SURFACE,
            '& .MuiOutlinedInput-notchedOutline': { borderColor: FRAME_DIVIDER },
            '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: FRAME_INK_SOFT },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderColor: FRAME_PRIMARY,
              borderWidth: 2,
            },
          },
          input: {
            padding: '0.6rem 0.8rem',
            fontSize: '0.9375rem',
            lineHeight: 1.5,
            '&[type="number"]': { fontFamily: FRAME_FONT_HEADING, fontVariantNumeric: 'tabular-nums' },
          },
        },
      },
      MuiFormLabel: {
        styleOverrides: {
          root: {
            color: FRAME_INK_SOFT,
            fontSize: '0.8125rem',
            fontWeight: 600,
            lineHeight: 1.5,
            marginBottom: '0.35rem',
            '&.Mui-focused': { color: FRAME_PRIMARY },
          },
        },
      },
      MuiInputBase: {
        styleOverrides: {
          input: { '&::placeholder': { color: FRAME_INK_SOFT, opacity: 1 } },
        },
      },
      MuiLink: {
        defaultProps: { underline: 'hover' },
        styleOverrides: {
          root: ({ theme }) => ({
            color: linkInk(theme),
            fontWeight: 600,
            '&[aria-current="true"]': { fontWeight: 700 },
            '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? FRAME_PRIMARY}`, outlineOffset: 2 },
          }),
        },
      },
      MuiChip: {
        styleOverrides: {
          root: {
            borderRadius: 999,
            height: 'auto',
            fontSize: '0.75rem',
            fontWeight: 600,
          },
          label: { padding: '0.22rem 0.66rem' },
          outlined: {
            border: `1px solid ${FRAME_DIVIDER}`,
            color: FRAME_INK_SOFT,
            backgroundColor: FRAME_SURFACE,
          },
        },
      },
      MuiToggleButtonGroup: {
        styleOverrides: {
          root: {
            gap: '0.4rem',
            '& .MuiToggleButtonGroup-grouped, & .MuiToggleButtonGroup-firstButton, & .MuiToggleButtonGroup-middleButton, & .MuiToggleButtonGroup-lastButton': {
              border: 0,
              borderRadius: 8,
              marginLeft: 0,
            },
          },
        },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            border: 0,
            borderRadius: 8,
            padding: '0.5rem 1rem',
            color: FRAME_INK_SOFT,
            fontFamily: FRAME_FONT_UI,
            fontSize: '0.9rem',
            fontWeight: 600,
            lineHeight: 1.4,
            textTransform: 'none',
            '&:hover': { backgroundColor: alpha(FRAME_INK, 0.05) },
            '&.Mui-selected': {
              backgroundColor: FRAME_PRIMARY_TINT,
              color: FRAME_PRIMARY,
              '&:hover': { backgroundColor: alpha(FRAME_PRIMARY, 0.16) },
            },
            '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? FRAME_PRIMARY}`, outlineOffset: 2 },
          }),
        },
      },
      MuiList: {
        styleOverrides: { root: { paddingTop: 0, paddingBottom: 0 } },
      },
      MuiListItem: {
        styleOverrides: {
          root: {
            border: `1px solid ${FRAME_DIVIDER}`,
            borderRadius: 10,
            marginBottom: '0.75rem',
            padding: '0.85rem 1rem',
            backgroundColor: FRAME_SURFACE,
            transition: 'border-color 0.15s ease',
            '&:hover': { borderColor: FRAME_PRIMARY },
            '&:last-of-type': { marginBottom: 0 },
            '& .MuiListItemText-primary': { fontFamily: FRAME_FONT_HEADING, fontWeight: 600 },
          },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 10,
            color: FRAME_INK,
            '&:hover': { backgroundColor: alpha(FRAME_PRIMARY, 0.05) },
            '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? FRAME_PRIMARY}`, outlineOffset: -2 },
            '& .MuiListItemText-secondary': { color: FRAME_INK_SOFT },
          }),
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? FRAME_PRIMARY}`, outlineOffset: 2 },
          }),
        },
      },
      MuiListItemText: {
        styleOverrides: { secondary: { color: FRAME_INK_SOFT } },
      },
      MuiTableCell: {
        styleOverrides: {
          root: {
            borderBottom: `1px solid ${FRAME_DIVIDER}`,
            fontSize: '0.85rem',
            padding: '0.65rem 0.75rem',
          },
          head: {
            color: FRAME_INK_SOFT,
            fontWeight: 600,
            fontSize: '0.72rem',
            letterSpacing: '0.05em',
            textTransform: 'uppercase',
            backgroundColor: FRAME_BG,
          },
          alignRight: { fontFamily: FRAME_FONT_HEADING, fontVariantNumeric: 'tabular-nums' },
        },
      },
      MuiDivider: {
        styleOverrides: { root: { borderColor: FRAME_DIVIDER } },
      },
      MuiAlert: {
        defaultProps: { severity: 'error', variant: 'outlined' },
        styleOverrides: {
          root: {
            border: `1px solid ${FRAME_ERROR}`,
            borderRadius: 8,
            backgroundColor: FRAME_SURFACE,
            color: FRAME_ERROR,
            boxShadow: 'none',
          },
        },
      },
      MuiAppBar: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: {
            backgroundColor: FRAME_SURFACE,
            color: FRAME_INK,
            borderBottom: `1px solid ${FRAME_DIVIDER}`,
            boxShadow: 'none',
          },
        },
      },
      MuiDrawer: {
        styleOverrides: {
          paper: {
            backgroundColor: FRAME_SURFACE,
            backgroundImage: 'none',
            borderRight: `1px solid ${FRAME_DIVIDER}`,
            boxShadow: 'none',
          },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: {
            border: `1px solid ${FRAME_DIVIDER}`,
            borderRadius: 12,
            boxShadow: FRAME_SHADOW,
          },
        },
      },
      MuiAutocomplete: {
        styleOverrides: {
          paper: {
            border: `1px solid ${FRAME_DIVIDER}`,
            borderRadius: 10,
            boxShadow: FRAME_SHADOW,
          },
          option: {
            '&[aria-selected="true"]': { backgroundColor: FRAME_PRIMARY_TINT },
            '&.Mui-focused': { backgroundColor: alpha(FRAME_PRIMARY, 0.05) },
          },
        },
      },
      MuiLinearProgress: {
        styleOverrides: {
          root: { height: 4, borderRadius: 999, backgroundColor: FRAME_DIVIDER },
          bar: { borderRadius: 999, backgroundColor: FRAME_PRIMARY },
        },
      },
    },
  });

const SCORE_FONT_UI =
  "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const SCORE_FONT_DISPLAY = "'Space Grotesk', 'Inter', sans-serif";

const SCORE_BG = '#F7F5F2';
const SCORE_SURFACE = '#FFFFFF';
const SCORE_INK = '#0B0B0C';
const SCORE_INK_SOFT = '#55524C';
const SCORE_ACCENT = '#FFC42B';
const SCORE_SUCCESS = '#1B8A5A';
const SCORE_ERROR = '#B3261E';
const SCORE_DIVIDER = '#111111';
const SCORE_SHADOW = `3px 3px 0 ${SCORE_INK}`;

const createScoreboardTheme = (): Theme =>
  createTheme({
    headerRule: `2px solid ${SCORE_DIVIDER}`,
    linkColor: SCORE_INK,
    palette: {
      mode: 'light',
      contrastThreshold: CONTRAST_THRESHOLD,
      primary: {
        main: SCORE_INK,
        dark: SCORE_INK,
        contrastText: SCORE_SURFACE,
      },
      secondary: {
        main: SCORE_ACCENT,
        dark: SCORE_ACCENT,
        contrastText: SCORE_INK,
      },
      success: { main: SCORE_SUCCESS, contrastText: SCORE_INK },
      error: { main: SCORE_ERROR, contrastText: SCORE_SURFACE },
      background: { default: SCORE_BG, paper: SCORE_SURFACE },
      text: { primary: SCORE_INK, secondary: SCORE_INK_SOFT },
      divider: SCORE_DIVIDER,
    },
    shape: { borderRadius: 8 },
    typography: {
      fontFamily: SCORE_FONT_UI,
      body1: { fontSize: '0.9375rem', lineHeight: 1.55 },
      body2: { fontSize: '0.85rem', lineHeight: 1.5 },
      h1: {
        fontFamily: SCORE_FONT_DISPLAY,
        fontSize: '1.875rem',
        fontWeight: 700,
        letterSpacing: '-0.025em',
        lineHeight: 1.15,
        fontVariantNumeric: 'tabular-nums',
      },
      h2: {
        fontFamily: SCORE_FONT_DISPLAY,
        fontSize: '1.125rem',
        fontWeight: 700,
        letterSpacing: '-0.015em',
        lineHeight: 1.3,
        fontVariantNumeric: 'tabular-nums',
      },
      overline: {
        fontFamily: SCORE_FONT_UI,
        fontSize: '0.72rem',
        fontWeight: 600,
        letterSpacing: '0.04em',
        lineHeight: 1.6,
        color: SCORE_INK_SOFT,
      },
      button: {
        fontFamily: SCORE_FONT_UI,
        fontSize: '0.75rem',
        fontWeight: 600,
        letterSpacing: '0.04em',
        lineHeight: 1.4,
        // Deliberate exception to the app-wide sentence-case default (D6):
        // Scoreboard's sports-graphics identity depends on uppercase labels.
        textTransform: 'uppercase',
      },
      caption: { fontSize: '0.78rem', lineHeight: 1.5, color: SCORE_INK_SOFT },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          body: {
            backgroundColor: SCORE_BG,
            WebkitFontSmoothing: 'antialiased',
            MozOsxFontSmoothing: 'grayscale',
          },
          '@keyframes settle': {
            from: { opacity: 0, transform: 'translateY(0.5rem)' },
            to: { opacity: 1, transform: 'none' },
          },
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 8,
            padding: '0.6rem 1.15rem',
            '&:focus-visible': { outline: `3px solid ${theme.focusRing ?? SCORE_ACCENT}`, outlineOffset: 2 },
          }),
          contained: {
            backgroundColor: SCORE_INK,
            color: SCORE_SURFACE,
            fontFamily: SCORE_FONT_DISPLAY,
            fontWeight: 600,
            '&:hover': { backgroundColor: SCORE_INK },
            '&.Mui-disabled': {
              backgroundColor: SCORE_INK,
              color: SCORE_SURFACE,
              opacity: 0.42,
            },
            '&.MuiButton-colorSecondary': {
              backgroundColor: SCORE_INK,
              color: SCORE_SURFACE,
              '&:hover': { backgroundColor: SCORE_INK },
            },
          },
          outlined: {
            border: `1.5px solid ${SCORE_INK}`,
            color: SCORE_INK,
            '&:hover': {
              border: `1.5px solid ${SCORE_INK}`,
              backgroundColor: alpha(SCORE_INK, 0.05),
            },
          },
          text: {
            color: SCORE_INK,
            borderRadius: 0,
            borderBottom: `1.5px solid ${SCORE_INK}`,
            padding: '0.15rem 0',
            minWidth: 0,
            '&:hover': { backgroundColor: 'transparent', borderBottomWidth: 3 },
          },
        },
      },
      MuiPaper: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: { backgroundImage: 'none' },
          rounded: { borderRadius: 8 },
          outlined: {
            border: `2px solid ${SCORE_INK}`,
            borderRadius: 12,
            boxShadow: 'none',
          },
          elevation1: {
            border: `1.5px solid ${SCORE_INK}`,
            borderRadius: 8,
            boxShadow: 'none',
          },
          elevation8: {
            border: `2px solid ${SCORE_INK}`,
            borderRadius: 12,
            boxShadow: 'none',
          },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: 4,
            backgroundColor: SCORE_SURFACE,
            '& .MuiOutlinedInput-notchedOutline': {
              borderColor: SCORE_INK,
              borderWidth: 1.5,
            },
            '&:hover .MuiOutlinedInput-notchedOutline': {
              borderColor: SCORE_INK,
              borderWidth: 2,
            },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderColor: SCORE_INK,
              borderWidth: 2,
            },
          },
          input: { padding: '0.65rem 0.8rem', fontSize: '0.9375rem', lineHeight: 1.5 },
        },
      },
      MuiFormLabel: {
        styleOverrides: {
          root: {
            fontSize: '0.72rem',
            fontWeight: 600,
            lineHeight: 1.5,
            color: SCORE_INK,
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            marginBottom: '0.35rem',
            '&.Mui-focused': { color: SCORE_INK },
          },
        },
      },
      MuiInputBase: {
        styleOverrides: {
          input: { '&::placeholder': { color: SCORE_INK_SOFT, opacity: 1 } },
        },
      },
      MuiLink: {
        defaultProps: { underline: 'none' },
        styleOverrides: {
          root: ({ theme }) => ({
            color: linkInk(theme),
            fontWeight: 600,
            borderBottom: `1.5px solid ${SCORE_INK}`,
            '&[aria-current="true"]': { borderBottomWidth: 3 },
            '&:hover': { borderBottomWidth: 3 },
          }),
        },
      },
      MuiChip: {
        styleOverrides: {
          root: {
            borderRadius: 6,
            height: 'auto',
            color: SCORE_INK,
            fontSize: '0.72rem',
            fontWeight: 600,
            letterSpacing: '0.04em',
            textTransform: 'uppercase',
          },
          label: { padding: '0.2rem 0.55rem' },
          outlined: { border: `1.5px solid ${SCORE_INK}`, backgroundColor: SCORE_SURFACE },
          filled: {
            '&.MuiChip-colorPrimary': { color: SCORE_SURFACE },
            '&.MuiChip-colorError': { backgroundColor: SCORE_ERROR, color: SCORE_SURFACE },
          },
          colorSecondary: {
            backgroundColor: SCORE_ACCENT,
            color: SCORE_INK,
            border: `1.5px solid ${SCORE_INK}`,
            boxShadow: SCORE_SHADOW,
          },
        },
      },
      MuiToggleButtonGroup: {
        styleOverrides: {
          root: {
            gap: '1.25rem',
            borderBottom: `2px solid ${SCORE_INK}`,
            '& .MuiToggleButtonGroup-grouped, & .MuiToggleButtonGroup-firstButton, & .MuiToggleButtonGroup-middleButton, & .MuiToggleButtonGroup-lastButton': {
              border: 0,
              borderRadius: 0,
              marginLeft: 0,
            },
          },
        },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: {
            border: 0,
            borderRadius: 0,
            padding: '0.65rem 0 0.55rem',
            color: SCORE_INK_SOFT,
            fontFamily: SCORE_FONT_UI,
            fontSize: '0.72rem',
            fontWeight: 600,
            lineHeight: 1.4,
            letterSpacing: '0.04em',
            textTransform: 'uppercase',
            '&:hover': { backgroundColor: 'transparent', color: SCORE_INK },
            '&.Mui-selected': {
              backgroundColor: 'transparent',
              color: SCORE_INK,
              boxShadow: `inset 0 -3px 0 ${SCORE_INK}`,
              '&:hover': { backgroundColor: 'transparent' },
            },
          },
        },
      },
      MuiList: {
        styleOverrides: { root: { paddingTop: 0, paddingBottom: 0 } },
      },
      MuiListItem: {
        styleOverrides: {
          root: {
            border: `1.5px solid ${SCORE_INK}`,
            borderRadius: 8,
            marginBottom: '0.75rem',
            padding: '0.85rem 1rem',
            backgroundColor: SCORE_SURFACE,
            '&:hover': { boxShadow: SCORE_SHADOW, transform: 'translate(-1px, -1px)' },
            '& .MuiListItemText-primary': {
              fontFamily: SCORE_FONT_DISPLAY,
              fontWeight: 700,
            },
            '& .MuiListItemText-secondary > .MuiStack-root > span:first-of-type': {
              fontFamily: SCORE_FONT_DISPLAY,
              fontWeight: 600,
              fontVariantNumeric: 'tabular-nums',
            },
          },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 6,
            color: SCORE_INK,
            '&:hover': { backgroundColor: alpha(SCORE_INK, 0.05) },
            '&:focus-visible': { outline: `3px solid ${theme.focusRing ?? SCORE_ACCENT}`, outlineOffset: -3 },
          }),
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            '&:focus-visible': { outline: `3px solid ${theme.focusRing ?? SCORE_ACCENT}`, outlineOffset: 2 },
          }),
        },
      },
      MuiListItemText: {
        styleOverrides: {
          secondary: { color: SCORE_INK_SOFT },
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: {
            borderBottom: `1px dashed ${SCORE_INK}`,
            fontSize: '0.85rem',
          },
          head: {
            color: SCORE_INK,
            fontWeight: 600,
            fontSize: '0.72rem',
            letterSpacing: '0.04em',
            textTransform: 'uppercase',
          },
          alignRight: {
            fontFamily: SCORE_FONT_DISPLAY,
            fontWeight: 600,
            fontVariantNumeric: 'tabular-nums',
          },
        },
      },
      MuiDivider: {
        styleOverrides: { root: { borderColor: SCORE_INK, borderStyle: 'dashed' } },
      },
      MuiAlert: {
        defaultProps: { severity: 'error', variant: 'outlined' },
        styleOverrides: {
          root: {
            border: `1.5px solid ${SCORE_ERROR}`,
            borderRadius: 4,
            backgroundColor: SCORE_SURFACE,
            color: SCORE_ERROR,
          },
        },
      },
      MuiAppBar: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: {
            backgroundColor: SCORE_BG,
            color: SCORE_INK,
            borderBottom: `2px solid ${SCORE_INK}`,
            boxShadow: 'none',
          },
        },
      },
      MuiDrawer: {
        styleOverrides: {
          paper: {
            backgroundColor: SCORE_SURFACE,
            backgroundImage: 'none',
            borderRight: `2px solid ${SCORE_INK}`,
            boxShadow: 'none',
          },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: {
            border: `2px solid ${SCORE_INK}`,
            borderRadius: 12,
            boxShadow: 'none',
          },
        },
      },
      MuiAutocomplete: {
        styleOverrides: {
          paper: {
            border: `1.5px solid ${SCORE_INK}`,
            borderRadius: 4,
            boxShadow: 'none',
          },
          option: {
            '&[aria-selected="true"]': { backgroundColor: alpha(SCORE_INK, 0.08) },
            '&.Mui-focused': { backgroundColor: alpha(SCORE_INK, 0.05) },
          },
        },
      },
      MuiLinearProgress: {
        styleOverrides: {
          root: {
            height: 6,
            border: `1.5px solid ${SCORE_INK}`,
            borderRadius: 6,
            backgroundColor: SCORE_SURFACE,
          },
          bar: { borderRadius: 0, backgroundColor: SCORE_ACCENT },
        },
      },
    },
  });

const STUDIO_FONT_UI =
  "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const STUDIO_FONT_EDITORIAL = "'Fraunces', 'Iowan Old Style', Georgia, serif";

const STUDIO_BG = '#FAFAF8';
const STUDIO_SURFACE = '#FFFFFF';
const STUDIO_INK = '#1C1B1A';
const STUDIO_INK_SOFT = '#59564F';
const STUDIO_PRIMARY = '#3730A3';
const STUDIO_PRIMARY_DARK = '#2A2482';
const STUDIO_ACCENT = '#C9622A';
const STUDIO_ACCENT_FILL = '#B0511E';
const STUDIO_ACCENT_FILL_DARK = '#96431A';
const STUDIO_SUCCESS = '#1F7A46';
const STUDIO_ERROR = '#B3261E';
const STUDIO_DIVIDER = '#E7E5E0';
const STUDIO_INPUT_BORDER = '#D8D5CD';
const STUDIO_SHADOW_REST = '0 1px 2px rgba(20, 18, 15, 0.04)';
const STUDIO_SHADOW_FLOAT = '0 12px 28px rgba(20, 18, 15, 0.08)';

const createQuietStudioTheme = (): Theme =>
  createTheme({
    headerRule: `1px solid ${STUDIO_DIVIDER}`,
    linkColor: STUDIO_PRIMARY,
    palette: {
      mode: 'light',
      contrastThreshold: CONTRAST_THRESHOLD,
      primary: {
        main: STUDIO_PRIMARY,
        dark: STUDIO_PRIMARY_DARK,
        contrastText: STUDIO_SURFACE,
      },
      secondary: {
        main: STUDIO_ACCENT_FILL,
        light: STUDIO_ACCENT,
        dark: STUDIO_ACCENT_FILL_DARK,
        contrastText: STUDIO_SURFACE,
      },
      success: { main: STUDIO_SUCCESS },
      error: { main: STUDIO_ERROR },
      background: { default: STUDIO_BG, paper: STUDIO_SURFACE },
      text: { primary: STUDIO_INK, secondary: STUDIO_INK_SOFT },
      divider: STUDIO_DIVIDER,
    },
    shape: { borderRadius: 10 },
    typography: {
      fontFamily: STUDIO_FONT_UI,
      body1: { fontSize: '0.9375rem', lineHeight: 1.55 },
      body2: { fontSize: '0.85rem', lineHeight: 1.55 },
      h1: {
        fontFamily: STUDIO_FONT_EDITORIAL,
        fontSize: '1.9rem',
        fontWeight: 500,
        letterSpacing: '-0.01em',
        lineHeight: 1.25,
      },
      h2: { fontSize: '1.1rem', fontWeight: 600, lineHeight: 1.4 },
      overline: {
        fontSize: '0.72rem',
        fontWeight: 600,
        letterSpacing: '0.08em',
        lineHeight: 1.7,
        color: STUDIO_INK_SOFT,
      },
      button: {
        fontSize: '0.9rem',
        fontWeight: 600,
        letterSpacing: 0,
        textTransform: 'none',
      },
      caption: { fontSize: '0.78rem', lineHeight: 1.5, color: STUDIO_INK_SOFT },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          body: {
            backgroundColor: STUDIO_BG,
            WebkitFontSmoothing: 'antialiased',
            MozOsxFontSmoothing: 'grayscale',
          },
          '@keyframes settle': {
            from: { opacity: 0, transform: 'translateY(0.5rem)' },
            to: { opacity: 1, transform: 'none' },
          },
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 10,
            padding: '0.55rem 1.25rem',
            '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? STUDIO_PRIMARY}`, outlineOffset: 2 },
          }),
          contained: {
            boxShadow: STUDIO_SHADOW_REST,
            '&:hover': { boxShadow: STUDIO_SHADOW_FLOAT },
          },
          outlined: {
            borderColor: alpha(STUDIO_INK, 0.22),
            color: STUDIO_INK,
            '&:hover': {
              borderColor: alpha(STUDIO_INK, 0.38),
              backgroundColor: alpha(STUDIO_INK, 0.03),
            },
          },
          text: {
            color: STUDIO_PRIMARY,
            '&:hover': { backgroundColor: alpha(STUDIO_PRIMARY, 0.06) },
          },
        },
      },
      MuiPaper: {
        styleOverrides: {
          root: { backgroundImage: 'none' },
          rounded: { borderRadius: 16 },
          outlined: {
            border: 'none',
            boxShadow: `${STUDIO_SHADOW_REST}, ${STUDIO_SHADOW_FLOAT}`,
          },
          elevation1: { boxShadow: STUDIO_SHADOW_REST },
          elevation8: { boxShadow: STUDIO_SHADOW_FLOAT },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: 10,
            backgroundColor: STUDIO_SURFACE,
            '& .MuiOutlinedInput-notchedOutline': { borderColor: STUDIO_INPUT_BORDER },
            '&:hover .MuiOutlinedInput-notchedOutline': {
              borderColor: alpha(STUDIO_INK, 0.35),
            },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderColor: STUDIO_PRIMARY,
              borderWidth: 2,
            },
          },
          input: { padding: '0.65rem 0.85rem', fontSize: '0.9375rem', lineHeight: 1.55 },
        },
      },
      MuiFormLabel: {
        styleOverrides: {
          root: {
            fontSize: '0.8rem',
            fontWeight: 500,
            lineHeight: 1.5,
            color: STUDIO_INK_SOFT,
            marginBottom: '0.35rem',
            '&.Mui-focused': { color: STUDIO_INK },
          },
        },
      },
      MuiInputBase: {
        styleOverrides: {
          input: {
            '&::placeholder': { color: STUDIO_INK_SOFT, opacity: 0.75 },
          },
        },
      },
      MuiLink: {
        defaultProps: { underline: 'hover' },
        styleOverrides: {
          root: ({ theme }) => ({
            color: linkInk(theme),
            fontWeight: 500,
            '&[aria-current="true"]': { fontWeight: 600 },
          }),
        },
      },
      MuiChip: {
        styleOverrides: {
          root: { borderRadius: 8, fontWeight: 500 },
          outlined: {
            borderColor: alpha(STUDIO_PRIMARY, 0.25),
            color: STUDIO_PRIMARY,
            backgroundColor: alpha(STUDIO_PRIMARY, 0.08),
          },
        },
      },
      MuiToggleButtonGroup: {
        styleOverrides: {
          root: {
            gap: '0.4rem',
            '& .MuiToggleButtonGroup-grouped, & .MuiToggleButtonGroup-firstButton, & .MuiToggleButtonGroup-middleButton, & .MuiToggleButtonGroup-lastButton':
              {
                border: 0,
                borderRadius: 10,
                marginLeft: 0,
              },
          },
        },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: {
            border: 0,
            borderRadius: 10,
            textTransform: 'none',
            fontFamily: STUDIO_FONT_UI,
            fontSize: '0.9rem',
            fontWeight: 500,
            lineHeight: 1.4,
            padding: '0.5rem 1rem',
            color: STUDIO_INK_SOFT,
            '&:hover': { backgroundColor: alpha(STUDIO_INK, 0.05) },
            '&.Mui-selected': {
              backgroundColor: alpha(STUDIO_PRIMARY, 0.08),
              color: STUDIO_PRIMARY,
              fontWeight: 600,
              '&:hover': { backgroundColor: alpha(STUDIO_PRIMARY, 0.12) },
            },
          },
        },
      },
      MuiList: {
        styleOverrides: {
          root: { paddingTop: 0, paddingBottom: 0 },
        },
      },
      MuiListItem: {
        styleOverrides: {
          root: {
            borderBottom: `1px solid ${STUDIO_DIVIDER}`,
            paddingTop: '0.75rem',
            paddingBottom: '0.75rem',
            '&:last-of-type': { borderBottom: 'none' },
          },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 10,
            '&:hover': { backgroundColor: alpha(STUDIO_PRIMARY, 0.05) },
            '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? STUDIO_PRIMARY}`, outlineOffset: -2 },
          }),
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? STUDIO_PRIMARY}`, outlineOffset: 2 },
          }),
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: {
            borderBottom: `1px solid ${STUDIO_DIVIDER}`,
            fontSize: '0.875rem',
          },
          head: {
            color: STUDIO_INK_SOFT,
            fontWeight: 600,
            fontSize: '0.75rem',
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
          },
        },
      },
      MuiAlert: {
        defaultProps: { severity: 'error' },
        styleOverrides: {
          root: { borderRadius: 10 },
        },
      },
      MuiAppBar: {
        styleOverrides: {
          root: {
            backgroundColor: STUDIO_SURFACE,
            color: STUDIO_INK,
            boxShadow: STUDIO_SHADOW_REST,
          },
        },
      },
      MuiDrawer: {
        styleOverrides: {
          paper: {
            backgroundColor: STUDIO_SURFACE,
            backgroundImage: 'none',
            borderRight: `1px solid ${STUDIO_DIVIDER}`,
            boxShadow: STUDIO_SHADOW_REST,
          },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: { borderRadius: 16, boxShadow: STUDIO_SHADOW_FLOAT },
        },
      },
      MuiAutocomplete: {
        styleOverrides: {
          paper: { borderRadius: 12, boxShadow: STUDIO_SHADOW_FLOAT },
        },
      },
    },
  });

/**
 * Baseline grid of the logbook theme. The ruled-paper background repeats
 * every GRID px and every piece of text sits on a line box that is a
 * multiple of GRID, so row borders land exactly on the background rules
 * (same color) and content never drifts off the paper lines. When adding
 * UI in logbook mode, keep vertical paddings + borders summing to GRID
 * multiples.
 */
const GRID = 24;

const createAppTheme = (accentHue = 24): Theme => {
  const accent = `hsl(${accentHue} 62% 42%)`;
  const accentInk = `hsl(${accentHue} 70% 28%)`;
  const accentWash = `hsl(${accentHue} 55% 50% / 0.09)`;

  return createTheme({
    linkColor: INK,
    palette: {
      mode: 'light',
      contrastThreshold: CONTRAST_THRESHOLD,
      primary: { main: accent, dark: accentInk, contrastText: PAPER },
      background: { default: PAPER, paper: PAPER_RAISED },
      text: { primary: INK, secondary: INK_SOFT },
      divider: LINE,
      error: { main: '#a03123' },
    },
    shape: { borderRadius: 0 },
    typography: {
      fontFamily: FONT_MONO,
      body1: { fontSize: '15px', lineHeight: `${GRID}px` },
      body2: { fontSize: '0.8rem', lineHeight: `${GRID}px` },
      h1: {
        fontFamily: FONT_DISPLAY,
        fontSize: '1.7rem',
        fontWeight: 600,
        letterSpacing: '-0.01em',
        lineHeight: `${GRID * 2}px`,
      },
      h2: {
        fontFamily: FONT_DISPLAY,
        fontSize: '1.05rem',
        fontStyle: 'italic',
        fontWeight: 700,
        lineHeight: `${GRID}px`,
        color: INK_SOFT,
      },
      overline: {
        fontSize: '0.72rem',
        letterSpacing: '0.1em',
        lineHeight: `${GRID}px`,
        color: INK_SOFT,
      },
      button: {
        fontSize: '0.78rem',
        letterSpacing: '0.14em',
        lineHeight: 'normal',
        fontWeight: 400,
        textTransform: 'none',
      },
      caption: { fontSize: '0.72rem', lineHeight: `${GRID}px`, color: INK_SOFT },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          body: {
            // One rule per 2×GRID (one ledger row), drawn on the last pixel of
            // the row so element bottom borders (same color) overlay it
            // exactly. A GRID-sized pitch would put a rule mid-row, striking
            // through the text like a completed task.
            background: `linear-gradient(${LINE} 1px, transparent 1px) 0 -1px / 100% ${GRID * 2}px, ${PAPER}`,
          },
          '@keyframes settle': {
            from: { opacity: 0, transform: 'translateY(0.5rem)' },
            to: { opacity: 1, transform: 'none' },
          },
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true, disableRipple: true },
        styleOverrides: {
          root: ({ theme }) => ({
            '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? accentInk}`, outlineOffset: 2 },
          }),
          contained: {
            backgroundColor: INK,
            color: PAPER,
            padding: '0.75rem 1.3rem',
            '&:hover': { backgroundColor: accentInk },
            '&.Mui-disabled': { backgroundColor: INK, color: PAPER, opacity: 0.4 },
          },
          text: {
            color: INK_SOFT,
            letterSpacing: '0.08em',
            padding: 0,
            minWidth: 0,
            borderBottom: `1px dashed ${LINE_STRONG}`,
            borderRadius: 0,
            '&:hover': { background: 'none', color: '#a03123', borderBottomColor: '#a03123' },
          },
          outlined: {
            color: accentInk,
            borderColor: alpha(accentInk, 0.5),
          },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: { borderRadius: 0, height: 'auto' },
          label: { padding: '0.05rem 0.5rem', lineHeight: 1.55 },
          outlined: {
            borderColor: accentInk,
            color: accentInk,
            backgroundColor: accentWash,
            textTransform: 'uppercase',
            letterSpacing: '0.12em',
            fontSize: '0.72rem',
          },
          filled: {
            '&.MuiChip-colorPrimary': { backgroundColor: accentInk, color: PAPER },
          },
        },
      },
      MuiPaper: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          // Cards (login, tenant picker): heavy offset shadow.
          outlined: {
            border: `1.5px solid ${LINE_STRONG}`,
            boxShadow: `0.5rem 0.5rem 0 ${accentWash}, 0.5rem 0.5rem 0 1.5px ${LINE}`,
            '&[role="alert"]': {
              '& .MuiTypography-h1': { fontSize: '1.6rem' },
              '& .MuiTypography-body2': { wordBreak: 'break-word' },
            },
          },
          // Inline surfaces (inline forms/panels): lighter offset shadow. Whole-pixel
          // border so the height stays on the grid at every devicePixelRatio.
          elevation: {
            border: `1px solid ${LINE_STRONG}`,
            boxShadow: `0.35rem 0.35rem 0 ${accentWash}`,
          },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            backgroundColor: PAPER,
            '& .MuiOutlinedInput-notchedOutline': { borderColor: LINE_STRONG, borderWidth: 1 },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderColor: accent,
              borderWidth: 2,
            },
          },
          // +1px compensates the border, which sits in the layout flow in the
          // original but is an absolutely-positioned fieldset in MUI.
          input: { padding: 'calc(0.6rem + 1px) 0.7rem', fontSize: '15px', lineHeight: 1.55 },
        },
      },
      MuiFormLabel: {
        styleOverrides: {
          root: {
            fontSize: '0.72rem',
            textTransform: 'uppercase',
            letterSpacing: '0.12em',
            lineHeight: 1.55,
            color: INK_SOFT,
            marginBottom: '0.3rem',
            '&.Mui-focused': { color: INK_SOFT },
          },
        },
      },
      MuiInputBase: {
        styleOverrides: {
          root: { fontSize: '15px', lineHeight: `${GRID}px` },
          input: {
            // MUI pins inputs to 1.4375em; snap them to the baseline grid.
            height: `${GRID}px`,
            '&::placeholder': { color: INK_SOFT, fontStyle: 'italic', opacity: 1 },
          },
        },
      },
      MuiLink: {
        defaultProps: { underline: 'none' },
        styleOverrides: {
          root: ({ theme }) => ({
            color: linkInk(theme),
            borderBottom: `1px dashed ${LINE_STRONG}`,
            paddingBottom: 1,
            '&[aria-current="true"]': {
              color: accentInk,
              fontWeight: 700,
              borderBottom: `2px solid ${accent}`,
            },
            '&:hover': { color: accentInk, borderBottomColor: accentInk },
          }),
        },
      },
      MuiListItem: {
        styleOverrides: {
          root: {
            alignItems: 'baseline',
            gap: '0.9rem',
            borderBottom: `1px solid ${LINE}`,
            // 12 + 25 (baseline-aligned mixed font sizes overflow the 24px
            // line box by 1) + 10 + 1 (border) = 2×GRID; wrapped title lines
            // add exactly one GRID each, so borders always meet a paper rule.
            paddingTop: '12px',
            paddingBottom: '10px',
            // Opaque rows: a wrapped (multi-line) entry shifts the page rules
            // by one GRID below it; rows paint over them and draw their own
            // line via the bottom border, so entries never get struck through.
            backgroundColor: PAPER,
            '&:hover': { backgroundImage: `linear-gradient(${accentWash}, ${accentWash})` },
          },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            '&:hover': { backgroundColor: accentWash },
            '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? accentInk}`, outlineOffset: -2 },
          }),
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? accentInk}`, outlineOffset: 2 },
          }),
        },
      },
      MuiAlert: {
        defaultProps: { severity: 'error', icon: false, variant: 'standard' },
        styleOverrides: {
          root: {
            background: 'none',
            color: '#a03123',
            padding: 0,
            fontSize: '0.8rem',
            lineHeight: 1.55,
          },
        },
      },
      MuiDivider: {
        styleOverrides: { root: { borderColor: LINE } },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: {
            fontFamily: FONT_MONO,
            fontSize: '0.72rem',
            letterSpacing: '0.1em',
            padding: '0.2rem 0.7rem',
            color: INK_SOFT,
            borderColor: LINE_STRONG,
            backgroundColor: PAPER_RAISED,
            '&:hover': { backgroundColor: accentWash },
            '&.Mui-selected': {
              backgroundColor: INK,
              color: PAPER,
              '&:hover': { backgroundColor: INK },
            },
          },
        },
      },
      MuiAppBar: {
        defaultProps: { elevation: 0, color: 'transparent' },
        styleOverrides: {
          root: {
            backgroundColor: PAPER_RAISED,
            backgroundImage: 'none',
            color: INK,
            border: 'none',
            borderBottom: `1.5px solid ${LINE_STRONG}`,
            boxShadow: 'none',
          },
        },
      },
      MuiDrawer: {
        styleOverrides: {
          paper: {
            backgroundColor: PAPER_RAISED,
            backgroundImage: 'none',
            borderRight: `1.5px solid ${LINE_STRONG}`,
            boxShadow: 'none',
          },
        },
      },
    },
  });
};

export type AsElement = { component?: ElementType };

export const CardTitle = styled(Typography)<AsElement>({ fontSize: '1.6rem' });

export const Wordmark = styled(CardTitle)({ letterSpacing: 'normal' });

export const ShellWordmark = styled(Wordmark)<AsElement>(({ theme }) => ({
  fontSize: '1.25rem',
  [theme.breakpoints.up('md')]: { fontSize: '1.6rem' },
}));

export const CompactWordmark = styled(Wordmark)(({ theme }) => ({
  color: theme.palette.text.primary,
  fontSize: '0.95rem',
  fontWeight: 600,
}));

export const CheckoutPriceOption = styled(Paper, {
  shouldForwardProp: (prop) => prop !== 'selected',
})<{ selected: boolean }>(({ selected, theme }) => ({
  ...(selected
    ? {
        borderColor: theme.palette.text.primary,
        backgroundColor: theme.palette.action.selected,
      }
    : {}),
}));

export const CheckoutDeliveryCard = styled(Paper, {
  shouldForwardProp: (prop) => prop !== 'selected',
})<{ selected: boolean }>(({ selected, theme }) => ({
  backgroundColor: theme.palette.background.paper,
  transition: 'border-color 0.15s ease, box-shadow 0.15s ease',
  '& > .MuiFormControlLabel-root': {
    display: 'flex',
    width: '100%',
    margin: 0,
    padding: '0.625rem 0.875rem 0.625rem 0.375rem',
    gap: '0.25rem',
  },
  ...(selected
    ? {
        borderColor: theme.palette.text.primary,
        boxShadow: `inset 0 0 0 1px ${theme.palette.text.primary}`,
      }
    : {}),
}));

export const CheckoutDeliveryLabel = styled('span')({
  flex: 1,
  minWidth: 0,
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  gridTemplateAreas: '"name price" "estimate price"',
  columnGap: '1rem',
  alignItems: 'baseline',
});

export const CheckoutDeliveryPrice = styled('span')(({ theme }) => ({
  ...theme.typography.body1,
  gridArea: 'price',
  alignSelf: 'start',
  textAlign: 'right',
  whiteSpace: 'nowrap',
  fontFamily: theme.numericFontFamily,
  fontVariantNumeric: 'tabular-nums',
  fontWeight: 600,
}));

export const checkoutDesktopQuery = '(min-width: 56rem)';
const checkoutDesktop = `@media ${checkoutDesktopQuery}`;

export const CheckoutColumns = styled('fieldset')(({ theme }) => ({
  '--gutter': 'clamp(1rem, 4vw, 3.5rem)',
  '--cart-tint': theme.palette.mode === 'dark' ? '#202126' : '#f5f6f8',
  display: 'grid',
  gridTemplateAreas: '"brand" "summary" "buyer"',
  gridTemplateColumns: 'minmax(0, 1fr)',
  alignContent: 'start',
  gap: '1.5rem',
  minWidth: 0,
  minHeight: '100dvh',
  margin: 0,
  border: 0,
  padding: '1.25rem var(--gutter) 3rem',
  background: theme.palette.background.paper,
  overflowWrap: 'anywhere',
  '& header img': { minWidth: 0, maxWidth: '45%' },
  '& .MuiOutlinedInput-root, & .MuiButton-root, & .MuiPaper-outlined': { borderRadius: '0.5rem' },
  '& .MuiOutlinedInput-root': { backgroundColor: theme.palette.background.paper },
  '& .MuiOutlinedInput-input': { padding: '0.8125rem' },
  '& .MuiButton-contained': { minHeight: '3.25rem', fontWeight: 650, fontSize: '1rem' },
  '& #checkout-delivery-label, & .MuiTypography-h2': { color: theme.palette.text.primary, fontSize: '1.125rem', fontWeight: 650, letterSpacing: '-0.02em' },
  '& h1': { fontSize: '1.125rem', lineHeight: 1.4, fontWeight: 650, letterSpacing: '-0.02em' },
  [checkoutDesktop]: {
    '--split': 'calc(50% + min(4vw, 3rem))',
    gridTemplateAreas: '". brand summary ." ". buyer summary ."',
    gridTemplateColumns: '1fr minmax(0, min(38rem, var(--split))) minmax(0, min(32rem, calc(100% - var(--split)))) 1fr',
    gridTemplateRows: 'auto 1fr',
    columnGap: 0,
    padding: '0 var(--gutter)',
    background: `linear-gradient(to right, ${theme.palette.background.paper} var(--split), var(--cart-tint) var(--split))`,
    '& > header': { marginTop: '2.5rem', marginRight: 'var(--gutter)' },
    '& > :last-child': { marginRight: 'var(--gutter)', paddingBottom: '3rem' },
  },
}));

export const CheckoutRail = styled('aside')(({ theme }) => ({
  gridArea: 'summary',
  background: 'var(--cart-tint)',
  marginInline: 'calc(-1 * var(--gutter))',
  padding: '0.875rem var(--gutter)',
  minWidth: 0,
  '&:focus-visible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: '-2px' },
  [checkoutDesktop]: {
    alignSelf: 'start',
    position: 'sticky',
    top: 0,
    marginInline: 0,
    padding: '2.75rem 0.5rem 2.75rem var(--gutter)',
    maxHeight: '100dvh',
    overflowY: 'auto',
    scrollbarWidth: 'thin',
  },
}));

export const CheckoutConsentLabel = styled('span')({
  display: 'flex', flexDirection: 'column', gap: '0.2rem', paddingTop: '0.5625rem', lineHeight: '1.5rem',
  '& a': { alignSelf: 'flex-start', textDecorationColor: 'currentColor', textUnderlineOffset: '0.15em' },
});

export const CheckoutLineTitle = styled(Typography)<AsElement>({
  fontSize: '1rem', fontWeight: 650, lineHeight: 1.3, letterSpacing: '-0.02em', overflowWrap: 'anywhere',
});

export const CheckoutThumb = styled('div')(({ theme }) => ({
  width: '3.75rem',
  height: '3.75rem',
  position: 'relative',
  '& > :first-of-type:not(output)': {
    aspectRatio: '1', height: '100%', width: '100%', padding: 0, border: `1px solid ${theme.palette.divider}`,
    borderRadius: '0.5rem', overflow: 'hidden', objectFit: 'cover',
  },
  '& > div > :first-of-type': { fontSize: '1rem' },
  '& > div > span:nth-of-type(2)': { display: 'none' },
  '& > output': {
    position: 'absolute', right: '-0.4rem', top: '-0.4rem', padding: '0 0.3rem',
    minWidth: '1.25rem', textAlign: 'center', fontSize: '0.75rem', lineHeight: '1.25rem',
    borderRadius: '1rem', background: theme.palette.text.primary, color: theme.palette.background.paper,
  },
}));

export const CheckoutAddOn = styled(Paper)(({ theme }) => ({
  display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) auto', gap: '0.875rem', alignItems: 'center', padding: '0.875rem',
  '& p': { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', color: theme.palette.text.secondary },
}));

export const CheckoutLockerChosen = styled(Stack, {
  shouldForwardProp: (prop) => prop !== 'rejected',
})<{ rejected?: boolean }>(({ rejected = false, theme }) => ({
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'space-between',
  alignSelf: 'stretch',
  gap: '0.75rem',
  padding: '0.5rem 0.5rem 0.5rem 0.875rem',
  border: `1px solid ${rejected ? theme.palette.error.main : theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
}));

export const CheckoutLockerChosenCaption = styled(Typography)(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: '0.25rem',
  fontSize: '0.75rem',
  '& svg': { width: '1rem', height: '1rem', color: theme.palette.success.main },
}));

export const CheckoutLockerName = styled(Typography)({ fontWeight: 600, overflowWrap: 'anywhere' });

export const CheckoutLockerRejection = styled(Typography)(({ theme }) => ({
  display: 'flex',
  alignItems: 'flex-start',
  gap: '0.25rem',
  color: theme.palette.error.main,
  overflowWrap: 'anywhere',
  '& svg': { flex: 'none', width: '1rem', height: '1rem', marginTop: '0.125rem', color: theme.palette.error.main },
}));

export const CheckoutLockerDialog = styled(Dialog)({
  '& .MuiDialog-paperFullScreen': { borderRadius: 0, border: 0 },
});

export const CheckoutLockerPickerBar = styled(Box, {
  shouldForwardProp: (prop) => prop !== 'fullScreen',
})<{ fullScreen: boolean }>(({ fullScreen, theme }) => ({
  flex: 'none',
  display: 'grid',
  alignItems: 'center',
  columnGap: '0.5rem',
  backgroundColor: theme.palette.background.paper,
  borderBottom: `1px solid ${theme.palette.divider}`,
  ...(fullScreen
    ? {
        gridTemplateColumns: 'auto minmax(0, 1fr) auto',
        gridTemplateAreas: '"back text code"',
        [theme.breakpoints.down('sm')]: { gridTemplateAreas: '"back . code" "text text text"' },
      }
    : { gridTemplateColumns: 'minmax(0, 1fr) auto auto', gridTemplateAreas: '"text code close"' }),
}));

export const CheckoutLockerPickerHeading = styled(Typography)<AsElement>(({ theme }) => ({
  outline: 'none',
  [theme.breakpoints.down('sm')]: {
    position: 'absolute',
    width: 1,
    height: 1,
    margin: -1,
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'nowrap',
  },
}));

export const CheckoutLockerMapArea = styled(Box)(({ theme }) => ({
  position: 'relative',
  flex: '1 1 auto',
  minHeight: 0,
  overflow: 'hidden',
  backgroundColor: theme.palette.action.hover,
}));

export const CheckoutLockerMapCover = styled(Stack)(({ theme }) => ({
  position: 'absolute',
  inset: 0,
  alignItems: 'center',
  justifyContent: 'center',
  gap: '0.75rem',
  padding: '1rem',
  color: theme.palette.text.secondary,
}));

export const FOCUS_CARD_INLINE_PADDING = 'var(--focus-card-inline-padding, 1.8rem)';

export const CheckoutSummaryText = styled(Typography)<AsElement>({ whiteSpace: 'nowrap' });

export const OfferLineGross = styled(Typography)<AsElement>({ flexShrink: 0, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' });

export const OfferTaxList = styled('dl')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  columnGap: '0.75rem',
  rowGap: '0.125rem',
  margin: '0.25rem 0 0',
  '& > div': { display: 'flex', columnGap: '0.25rem' },
  '& dt, & dd': { margin: 0, ...theme.typography.caption, color: theme.palette.text.secondary },
  '& dt::after': { content: '":"' },
  '& dd': { fontVariantNumeric: 'tabular-nums' },
}));

export const CheckoutTitle = styled(CardTitle)({ wordSpacing: '0.12em' });

export const CheckoutStepList = styled('ol')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '0.5rem',
  listStyle: 'none',
  margin: 0,
  padding: 0,
  fontSize: '0.8125rem',
  lineHeight: 1.4,
  color: theme.palette.text.secondary,
}));

export const CheckoutStepItem = styled('li', {
  shouldForwardProp: (prop) => prop !== 'current',
})<{ current: boolean }>(({ current, theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.4rem',
  ...(current ? { color: theme.palette.text.primary, fontWeight: 600 } : {}),
  '&:not(:first-of-type)::before': { content: '"·"', marginRight: '0.1rem', color: theme.palette.text.disabled },
}));

export const CheckoutStepNumber = styled('span', {
  shouldForwardProp: (prop) => prop !== 'current',
})<{ current: boolean }>(({ current, theme }) => ({
  display: 'inline-grid',
  placeItems: 'center',
  width: '1.25rem',
  height: '1.25rem',
  borderRadius: '50%',
  fontSize: '0.6875rem',
  fontWeight: 600,
  fontVariantNumeric: 'tabular-nums',
  ...(current
    ? { backgroundColor: theme.palette.text.primary, color: theme.palette.background.paper }
    : { border: `1px solid ${theme.palette.divider}` }),
}));

export const CheckoutSummarySurface = styled(Box)(({ theme }) => ({
  borderRadius: theme.shape.borderRadius,
  backgroundColor: theme.palette.action.hover,
}));

export const CheckoutSummaryTotal = styled('span')(({ theme }) => ({
  fontWeight: 650,
  fontFamily: theme.numericFontFamily,
  fontVariantNumeric: 'tabular-nums',
  color: theme.palette.text.primary,
}));

export const CheckoutBreakdownList = styled('dl')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: '1fr auto',
  rowGap: '0.625rem',
  margin: 0,
  fontSize: '0.875rem',
  '& dt': { margin: 0, color: theme.palette.text.secondary },
  '& dd': { margin: 0, paddingLeft: '1rem', textAlign: 'right', whiteSpace: 'nowrap', fontFamily: theme.numericFontFamily, fontVariantNumeric: 'tabular-nums' },
  '& > [data-discount] > *': { color: theme.palette.success.main, fontWeight: 650 },
  '& > :last-of-type > *': {
    paddingTop: '0.875rem',
    borderTop: `1px solid ${theme.palette.divider}`,
    fontSize: '1.25rem',
    fontWeight: 650,
    color: theme.palette.text.primary,
  },
}));

export const CheckoutVariantGroup = styled(Box)(({ theme }) => ({
  [theme.breakpoints.down('sm')]: {
    '& .MuiChip-root': { minHeight: '2.75rem', fontSize: '0.875rem' },
  },
}));

export const CheckoutInlineToggle = styled(ButtonBase)(({ theme }) => ({
  gap: '0.2rem',
  minHeight: '2.75rem',
  paddingTop: 0,
  paddingBottom: 0,
  paddingLeft: '0.25rem',
  paddingRight: '0.25rem',
  marginLeft: '-0.25rem',
  marginRight: '-0.25rem',
  borderRadius: theme.shape.borderRadius,
  fontFamily: theme.typography.fontFamily,
  fontSize: '0.875rem',
  fontWeight: 500,
  color: linkInk(theme),
  '&:hover': { textDecoration: 'underline' },
  '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: '-2px' },
  '& svg': { transition: 'transform 0.15s ease' },
  '&[aria-expanded="true"] svg': { transform: 'rotate(180deg)' },
}));

export const CheckoutNoWrap = styled('span')({ whiteSpace: 'nowrap' });

export const CHECKOUT_PAY_BAR_CLASS = 'CheckoutPayBar-root';

export const CheckoutRowGroup = styled(Box)(({ theme }) => ({
  borderTop: `1px solid ${theme.palette.divider}`,
  '& > *': { borderBottom: `1px solid ${theme.palette.divider}` },
  [`&:has(+ .${CHECKOUT_PAY_BAR_CLASS}) > :last-child`]: { borderBottom: 0 },
}));

export const CheckoutRowButton = styled(ButtonBase)(({ theme }) => ({
  width: '100%',
  minHeight: '3rem',
  justifyContent: 'space-between',
  gap: '0.75rem',
  textAlign: 'left',
  fontFamily: theme.typography.fontFamily,
  fontSize: '0.9375rem',
  fontWeight: 500,
  color: theme.palette.text.primary,
  '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: '2px' },
  '&.Mui-disabled': { color: theme.palette.text.disabled },
}));

export const CheckoutPayBarSurface = styled(Box)(({ theme }) => ({
  backgroundColor: theme.palette.background.paper,
  borderTop: `1px solid ${theme.palette.divider}`,
}));

export const CheckoutSafetySection = styled('section')(({ theme }) => ({
  color: theme.palette.text.secondary,
}));

export const CheckoutSafetyWarnings = styled(Box, {
  shouldForwardProp: (prop) => prop !== 'clamped',
})<{ clamped?: boolean }>(({ clamped = false, theme }) => ({
  ...theme.typography.body2,
  overflowWrap: 'anywhere',
  '& p, & ul, & ol': { margin: 0 },
  '& :is(p, ul, ol) + :is(p, ul, ol)': { marginTop: clamped ? 0 : '0.5em' },
  ...(clamped ? { maxHeight: `calc(3em * ${String(theme.typography.body2.lineHeight ?? 1.5)})`, overflow: 'hidden' } : {}),
}));

export const CheckoutSafetyProduct = styled('div')({
  display: 'flex',
  alignItems: 'flex-start',
  gap: '0.625rem',
  minWidth: 0,
});

const checkoutSafetyThumbnailColumn = { flexShrink: 0, width: '2.5rem' } as const;

export const CheckoutSafetyThumbnail = styled('img')(({ theme }) => ({
  ...checkoutSafetyThumbnailColumn,
  height: '2.5rem',
  objectFit: 'cover',
  borderRadius: theme.shape.borderRadius,
  backgroundColor: theme.palette.action.hover,
}));

export const CheckoutSafetyThumbnailSlot = styled('span')(checkoutSafetyThumbnailColumn);

export const CheckoutSafetyPart = styled('span', {
  shouldForwardProp: (prop) => prop !== 'emphasised',
})<{ emphasised?: boolean }>(({ emphasised = false, theme }) => ({
  display: 'block',
  maxWidth: '100%',
  overflowWrap: 'anywhere',
  ...(emphasised ? { color: theme.palette.text.primary, fontWeight: 500 } : {}),
}));

export const ProductSafetyOutsideEuGroup = styled('div')(({ theme }) => ({
  display: 'flex',
  flexDirection: 'column',
  gap: '1rem',
  paddingLeft: '1rem',
  borderLeft: `2px solid ${theme.palette.divider}`,
}));

export const CheckoutSafetyPartyName = styled('span', {
  shouldForwardProp: (prop) => prop !== 'emphasised',
})<{ emphasised?: boolean }>(({ emphasised = false, theme }) => ({
  color: theme.palette.text.primary,
  ...(emphasised ? { fontWeight: 500 } : {}),
}));

export const CheckoutSafetyHeading = styled(Typography)<AsElement>(({ theme }) => ({
  fontSize: '0.75rem',
  fontWeight: 600,
  letterSpacing: '0.02em',
  color: theme.palette.text.secondary,
}));

export const PostToolbarButton = styled(Button)({ whiteSpace: 'nowrap' });

export const PostMetaButton = styled(Button)(({ theme }) => ({
  whiteSpace: 'nowrap',
  padding: 0,
  minWidth: 0,
  fontWeight: 500,
  fontSize: 'inherit',
  lineHeight: 'inherit',
  color: linkInk(theme),
  textUnderlineOffset: '0.15em',
  '&:hover': { backgroundColor: 'transparent', textDecoration: 'underline' },
}));

export const EmberCtaButton = styled(Button)(({ theme }) => {
  const surface = theme.emberCta?.main ?? theme.palette.primary.main;
  const hover = theme.emberCta?.hover ?? theme.palette.primary.light;
  const active = theme.emberCta?.active ?? theme.palette.primary.dark;
  const ink = theme.emberCta?.contrastText ?? theme.palette.primary.contrastText;
  const fill = {
    backgroundColor: surface,
    color: ink,
    boxShadow: 'none',
    '&:hover': { backgroundColor: hover, color: ink, boxShadow: 'none' },
    '&:active': { backgroundColor: active, color: ink },
  };
  return {
    ...fill,
    // At equal specificity emotion's insertion order decides between this wrapper and
    // the contained styleOverride, so the ember fill is pinned on the variant class too.
    '&.MuiButton-contained': fill,
    '&.Mui-disabled, &.MuiButton-contained.Mui-disabled': {
      backgroundColor: theme.palette.action.disabledBackground,
      color: theme.palette.action.disabled,
      boxShadow: 'none',
    },
  };
});

export const EmberCtaLink = styled(EmberCtaButton)<{ component?: ElementType; to?: string }>({});

export const QuietNotice = styled(Paper)(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '0.6rem',
  padding: '0.6rem 0.9rem',
  backgroundColor: theme.palette.action.hover,
  color: theme.palette.text.secondary,
  ...theme.typography.body2,
  '& a': { marginLeft: 'auto', whiteSpace: 'nowrap' },
  '& a.MuiButton-root': { whiteSpace: 'normal' },
}));

export const Eyebrow = styled(Typography)<AsElement>({ fontSize: '0.78rem' });

export const CopyFieldSurface = styled(Stack)(({ theme }) => ({
  backgroundColor: theme.palette.action.hover,
  borderRadius: theme.shape.borderRadius,
}));

export const CopyFieldText = styled('code')({
  fontFamily: FONT_MONO,
  fontSize: '0.875rem',
  userSelect: 'text',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
});

export const PathText = styled(Typography)<AsElement>({
  fontFamily: FONT_MONO,
  fontSize: '0.8125rem',
  overflowWrap: 'anywhere',
});

export const ProgressPercentText = styled(Typography)<AsElement>(({ theme }) => ({
  color: theme.palette.text.secondary,
  fontSize: '0.6875rem',
  fontVariantNumeric: 'tabular-nums',
}));

export const LessonLinkButton = styled(Button)<AsElement & { href?: string; target?: string; rel?: string }>({
  maxWidth: '100%',
  whiteSpace: 'normal',
  textAlign: 'left',
  overflowWrap: 'anywhere',
  '& .MuiButton-startIcon': { flexShrink: 0 },
});

export const LedgerBreadcrumbs = styled(Breadcrumbs)({
  '& .MuiBreadcrumbs-li > a': { display: 'block', lineHeight: '44px', minHeight: 44, minWidth: 44 },
  '& .MuiBreadcrumbs-li:first-of-type': {
    minWidth: 0,
    '& > *': {
      display: 'block',
      maxWidth: '100%',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    },
  },
});

export const ShellBreadcrumbs = styled(Breadcrumbs)(({ theme }) => ({
  minWidth: 0,
  ...theme.typography.body2,
  color: theme.palette.text.secondary,
  '& .MuiBreadcrumbs-ol': { flexWrap: 'nowrap' },
  '& .MuiBreadcrumbs-separator': { marginInline: '0.35rem' },
  '& .MuiBreadcrumbs-li': {
    minWidth: 0,
    '& > *': {
      display: 'block',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    },
  },
  '& .MuiBreadcrumbs-li:not(:first-of-type):not(:last-of-type) > *': { maxWidth: '10rem' },
  '& .MuiBreadcrumbs-li:last-of-type': { color: theme.palette.text.primary },
  '& .MuiBreadcrumbs-li > a': { color: 'inherit', display: 'block', lineHeight: '44px', minHeight: 44, minWidth: 44 },
}));

export const LedgerTitle = styled(Typography, {
  shouldForwardProp: (prop) => prop !== 'dense',
})<AsElement & { dense?: boolean }>(({ theme, dense }) =>
  dense === true ? { [theme.breakpoints.down('md')]: { fontSize: '1.375rem' } } : {},
);

export const FinePrint = styled(Typography)<AsElement & { dateTime?: string }>({ fontSize: '0.75rem' });

export const WrapAnywhereFinePrint = styled(FinePrint)({ overflowWrap: 'anywhere' });

export const CartStockNote = styled(FinePrint)(({ theme }) => ({ fontWeight: 600, color: theme.palette.text.primary }));


export const EntryDate = styled(Typography)<AsElement & { dateTime?: string }>(({ theme }) => ({
  whiteSpace: 'nowrap',
  fontSize: 'inherit',
  fontFamily: theme.numericFontFamily,
  fontVariantNumeric: theme.numericFontFamily === undefined ? undefined : 'tabular-nums',
}));

export const DataValue = styled('span')(({ theme }) => ({
  fontFamily: theme.numericFontFamily,
  fontVariantNumeric: theme.numericFontFamily === undefined ? undefined : 'tabular-nums',
  color: theme.moneyColor,
}));

export const MemberProductLink = styled(Box)<AsElement & { to?: string }>(({ theme }) => ({
  fontWeight: 700,
  color: theme.palette.text.primary,
  textDecorationColor: alpha(theme.palette.text.primary, 0.4),
}));

export const PublishedStatus = styled('span')(({ theme }) => ({
  ...(theme.statusAccent === undefined
    ? {}
    : {
        '&::before': {
          display: 'inline-block',
          width: 7,
          height: 7,
          marginRight: 8,
          borderRadius: '50%',
          backgroundColor: theme.statusAccent,
          content: '""',
          verticalAlign: 'middle',
        },
      }),
}));

export const ChecklistDoneLabel = styled('span')(({ theme }) => ({
  textDecoration: 'line-through',
  textDecorationColor: alpha(theme.palette.text.primary, 0.4),
  color: theme.palette.text.secondary,
}));

export const DemoValue = styled('code')(({ theme }) => ({ color: theme.palette.text.primary }));

const LedgerHeader = styled(Box)<AsElement>(({ theme }) => ({
  borderBottom: theme.headerRule ?? `3px double ${alpha(theme.palette.text.primary, 0.55)}`,
}));

export const MemberLedgerHeader = styled(LedgerHeader)<AsElement>(({ theme }) => ({
  borderBottomColor: theme.palette.mode === 'dark' ? '#33363C' : '#D6D4D0',
}));

export const BrandSchemePreview = styled(Stack, {
  shouldForwardProp: (prop) => prop !== 'scheme' && prop !== 'accent',
})<{ scheme: ResolvedColorScheme; accent: string }>(({ scheme, accent }) => ({
  padding: '1rem',
  gap: '0.5rem',
  flex: 1,
  backgroundColor: MEMBER_BACKGROUND[scheme],
  color: accent,
}));

export const BrandPreviewControl = styled(Box, {
  shouldForwardProp: (prop) => prop !== 'accent' && prop !== 'ink',
})<{ accent: string; ink: string }>(({ accent, ink }) => ({
  padding: '0.5rem',
  minHeight: 44,
  backgroundColor: accent,
  color: ink,
}));

export const BrandSwatch = styled(Box, {
  shouldForwardProp: (prop) => prop !== 'swatchColor',
})<{ swatchColor: string | null }>(({ theme, swatchColor }) => ({
  width: '2.1rem',
  height: '2.1rem',
  flexShrink: 0,
  borderRadius: '0.4rem',
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: swatchColor ?? 'transparent',
}));

export const AppBarTitle = styled(Typography)<AsElement>({
  fontSize: '1.05rem',
  fontWeight: 700,
  lineHeight: 1.2,
});

export const TenantListItemText = styled(ListItemText)({
  '& .MuiListItemText-primary': { fontWeight: 700 },
});

export const WrapAnywhereText = styled(Typography)<AsElement>({ overflowWrap: 'anywhere' });
export const PreLineText = styled(Typography)<AsElement>({ whiteSpace: 'pre-line', overflowWrap: 'anywhere' });
export const PreWrapText = styled(Typography)<AsElement>({ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });
export const ProposedSourceText = styled(Typography)<AsElement>(({ theme }) => ({
  margin: 0,
  padding: '0.5rem',
  fontFamily: FONT_MONO,
  fontSize: '0.8125rem',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  backgroundColor: theme.palette.action.hover,
}));

export const InvoicePreviewXml = styled('pre')(({ theme }) => ({
  margin: 0,
  padding: '0.75rem',
  maxHeight: '15rem',
  overflow: 'auto',
  backgroundColor: theme.palette.action.hover,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
}));

export const CommandPaletteTrigger = styled(Button)(({ theme }) => ({
  flex: '1 1 auto',
  minWidth: 0,
  maxWidth: 400,
  minHeight: 44,
  borderRadius: 9,
  padding: '0 8px 0 12px',
  [theme.breakpoints.up('md')]: { minHeight: 36 },
  '& kbd': {
    height: 22,
    padding: '0 6px',
    borderRadius: 6,
    border: `1px solid ${theme.borderStrong ?? theme.palette.divider}`,
    backgroundColor: theme.palette.action.hover,
    fontSize: '0.75rem',
    lineHeight: '20px',
    fontWeight: 500,
  },
  gap: 10,
  justifyContent: 'flex-start',
  color: theme.palette.text.secondary,
  border: `1px solid ${theme.borderInput ?? theme.palette.divider}`,
  backgroundColor: theme.palette.background.paper,
  whiteSpace: 'nowrap',
}));

export const CommandPaletteResults = styled(Box)({
  maxHeight: '55dvh',
  overflowY: 'auto',
});

export const PanelNavItem = styled(ListItemButton)(({ theme }) => ({
  position: 'relative',
  flex: 'none',
  minHeight: 44,
  gap: 10,
  borderRadius: theme.shape.borderRadius,
  padding: '0 10px 0 12px',
  color: theme.palette.text.secondary,
  [theme.breakpoints.up('md')]: { minHeight: 38 },
  '& .MuiListItemIcon-root': { color: 'inherit', minWidth: 0 },
  '& .MuiListItemText-root': { margin: 0 },
  '& .MuiListItemText-primary': { fontSize: '0.875rem', lineHeight: '1.25rem', fontWeight: 500 },
  '&:hover': { backgroundColor: theme.palette.action.hover, color: theme.palette.text.primary },
  '&.Mui-selected': {
    color: theme.palette.text.primary,
    backgroundColor: theme.palette.action.selected,
    '&::before': { content: '""', position: 'absolute', left: -12, top: 9, bottom: 9, width: 3, borderRadius: '0 3px 3px 0', backgroundColor: theme.palette.mode === 'dark' ? SHADCN_DARK.ember : SHADCN_LIGHT.emberActive },
    '&:hover': { backgroundColor: theme.palette.action.selected },
  },
}));

export const NotificationTitle = styled(Typography, {
  shouldForwardProp: (prop) => prop !== 'unread',
})<AsElement & { unread?: boolean }>(({ unread }) => ({
  fontSize: '0.9rem',
  fontWeight: unread === true ? 700 : 500,
}));

export const NotificationSnippet = styled(Typography)<AsElement>(({ theme }) => ({
  fontSize: '0.8rem',
  color: theme.palette.text.secondary,
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
}));

export const CountBadge = styled('span')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  height: 18,
  minWidth: 18,
  padding: '0 6px',
  borderRadius: 999,
  backgroundColor: theme.palette.text.primary,
  color: theme.palette.background.default,
  fontSize: '0.6875rem',
  fontWeight: 600,
  flexShrink: 0,
}));

/** Direct messages stay ink: the red badge is reserved for the notification count. */
export const InkDotBadge = styled(Badge)(({ theme }) => ({
  '& .MuiBadge-badge': { backgroundColor: theme.palette.text.primary },
}));

export const UnreadDot = styled('span')(({ theme }) => ({
  display: 'inline-block',
  width: 8,
  height: 8,
  marginTop: 6,
  borderRadius: '50%',
  backgroundColor: theme.palette.text.primary,
  flexShrink: 0,
}));

export const NotificationBellIcon = styled(SvgIcon)({
  fontSize: '1.25rem',
});

/**
 * The unread count is the one red fill in the chrome: the tenant accent already
 * means "brand / active" and its contrast is not guaranteed, while the error
 * palette is fixed and contrast-tested in every scheme.
 */
export const NotificationCountBadge = styled(Badge)(({ theme }) => ({
  '& .MuiBadge-badge': {
    backgroundColor: theme.palette.error.main,
    color: theme.palette.error.contrastText,
    borderRadius: '999px',
    minWidth: 18,
    height: 18,
    padding: '0 5px',
    fontSize: '0.6875rem',
    fontWeight: 600,
  },
}));

export const NotificationPopover = styled(Popover)(({ theme }) => ({
  '& .MuiPaper-root': {
    width: 'min(24rem, 92vw)',
    backgroundColor: theme.palette.background.paper,
    backgroundImage: 'none',
    border: `1px solid ${theme.palette.divider}`,
  },
}));

export const NotificationPanel = styled(Box)({
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  maxHeight: '70vh',
});

export const NotificationPanelHeader = styled(Box)(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: '0.5rem',
  padding: '0.5rem 0.75rem',
  borderBottom: `1px solid ${theme.palette.divider}`,
}));

export const NotificationPanelAction = styled(Button)({
  flexShrink: 0,
  whiteSpace: 'nowrap',
});

export const NotificationPanelFooter = styled(Box)(({ theme }) => ({
  display: 'flex',
  borderTop: `1px solid ${theme.palette.divider}`,
}));

export const NotificationPanelBody = styled(Box)({
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
});

export const NotificationGroupHeading = styled(Typography)<AsElement>(({ theme }) => ({
  display: 'block',
  padding: '0.5rem 0.75rem 0.15rem',
  color: theme.palette.text.secondary,
}));

export const NotificationItems = styled('ul')({
  listStyle: 'none',
  margin: 0,
  padding: 0,
});

const notificationItemStyle = (theme: Theme, unread?: boolean): CSSObject => ({
  display: 'grid',
  gridTemplateColumns: 'auto minmax(0, 1fr)',
  gridTemplateAreas: '"actor main" "actor meta"',
  width: '100%',
  gap: '0.15rem 0.6rem',
  alignItems: 'flex-start',
  textAlign: 'left',
  minHeight: 56,
  padding: '0.625rem 0.75rem',
  backgroundColor: unread === true ? alpha(theme.palette.primary.main, 0.09) : 'transparent',
  [theme.breakpoints.up('sm')]: {
    display: 'flex',
    gap: '0.6rem',
    minHeight: 48,
  },
});

const forwardExceptUnread = { shouldForwardProp: (prop: PropertyKey) => prop !== 'unread' };

export const NotificationItem = styled(ButtonBase, forwardExceptUnread)<{ unread?: boolean }>(
  ({ theme, unread }) => ({
    ...notificationItemStyle(theme, unread),
    '&:hover': { backgroundColor: theme.palette.action.hover },
  }),
);

export const NotificationItemStatic = styled(Box, forwardExceptUnread)<{ unread?: boolean }>(
  ({ theme, unread }) => notificationItemStyle(theme, unread),
);

export const NotificationActor = styled(Box)({
  gridArea: 'actor',
  position: 'relative',
  flexShrink: 0,
  lineHeight: 0,
});

export const NotificationActorMark = styled(Box)(({ theme }) => ({
  width: 36,
  height: 36,
  display: 'grid',
  placeItems: 'center',
  borderRadius: '8px',
  backgroundColor: theme.palette.action.hover,
}));

export const NotificationTypeMark = styled(Box)(({ theme }) => ({
  position: 'absolute',
  right: -2,
  bottom: -2,
  width: 16,
  height: 16,
  display: 'grid',
  placeItems: 'center',
  borderRadius: '50%',
  backgroundColor: theme.palette.background.paper,
  border: `1px solid ${theme.palette.divider}`,
  '& .MuiSvgIcon-root': { fontSize: '0.7rem' },
}));

export const NotificationItemMain = styled(Box)({ gridArea: 'main', minWidth: 0, flex: 1 });

export const NotificationItemMeta = styled(Box)(({ theme }) => ({
  gridArea: 'meta',
  display: 'flex',
  flexDirection: 'row',
  justifyContent: 'flex-start',
  alignItems: 'center',
  gap: 6,
  flexShrink: 0,
  [theme.breakpoints.up('sm')]: {
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: 4,
  },
}));

export const NotificationLine = styled(Typography, {
  shouldForwardProp: (prop) => prop !== 'unread',
})<AsElement & { unread?: boolean }>(({ unread }) => ({
  fontSize: '0.9rem',
  fontWeight: unread === true ? 500 : 400,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}));

export const NotificationSubject = styled('span')({ fontWeight: 700 });

export const NotificationSnippetLine = styled(NotificationSnippet)<AsElement>(({ theme }) => ({
  display: 'none',
  WebkitLineClamp: 1,
  [theme.breakpoints.up('sm')]: { display: '-webkit-box' },
}));

export const SheetDrawer = styled(Drawer)(({ theme }) => ({
  '& .MuiDrawer-paper': {
    backgroundColor: theme.palette.background.paper,
    borderRight: 'none',
    borderTop: `1px solid ${theme.palette.divider}`,
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
    maxHeight: '80vh',
    paddingBottom: 'env(safe-area-inset-bottom)',
  },
}));

export const SheetHeader = styled(Box)(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: '0.5rem',
  padding: '12px 10px 8px',
  borderBottom: `1px solid ${theme.palette.divider}`,
}));

export const SheetTitle = styled(Typography)<AsElement>({ fontWeight: 600 });

/** The member shell keeps its identity block in the bottom-left corner, where a default snackbar would land. */
export const SHELL_SNACKBAR_ANCHOR = { vertical: 'bottom', horizontal: 'right' } as const;

export const AccessLockIcon = styled(SvgIcon)(({ theme }) => ({
  fontSize: '1.05rem',
  color: theme.palette.text.disabled,
}));

export const AccessLockOpenIcon = styled(SvgIcon)(({ theme }) => ({
  fontSize: '1.05rem',
  color: theme.palette.text.secondary,
}));

export const CompletionMarkIcon = styled(SvgIcon, {
  shouldForwardProp: (prop) => prop !== 'markSize',
})<{ markSize: 'sm' | 'md' }>(({ theme, markSize }) => ({
  fontSize: markSize === 'md' ? '1.4rem' : '1.15rem',
  flexShrink: 0,
  alignSelf: 'center',
  color: theme.palette.success.main,
}));

export const CompletionPartialIcon = styled(SvgIcon)(({ theme }) => ({
  fontSize: '1.15rem',
  color: theme.palette.success.main,
}));

export const SearchHighlight = styled('mark')(({ theme }) => ({
  backgroundColor: alpha(theme.palette.text.primary, theme.palette.mode === 'dark' ? 0.22 : 0.14),
  color: 'inherit',
  borderRadius: 2,
  padding: '0 1px',
}));

export const TreeModuleTitle = styled(Typography)<AsElement>({
  fontSize: '0.8125rem',
  fontWeight: 600,
  lineHeight: 1.3,
});

export const TreeChapterTitle = styled(Typography)<AsElement>(({ theme }) => ({
  fontSize: '0.8125rem',
  fontWeight: 600,
  color: theme.palette.text.secondary,
}));

export const CourseTreeModuleTitle = styled(TreeModuleTitle)<AsElement>({
  fontSize: '0.875rem',
  lineHeight: 1.4,
});

export const CourseTreeChapterTitle = styled(TreeChapterTitle)<AsElement>({
  fontSize: '0.875rem',
  lineHeight: 1.4,
});

export const TreeLessonTitle = styled(Typography)<AsElement>({
  fontSize: '0.875rem',
  lineHeight: 1.45,
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
  overflowWrap: 'anywhere',
});

export const TreeProgressCount = styled(Typography)<AsElement>(({ theme }) => ({
  fontSize: '0.75rem',
  whiteSpace: 'nowrap',
  flexShrink: 0,
  color: theme.palette.text.secondary,
  fontFamily: theme.numericFontFamily,
  fontVariantNumeric: theme.numericFontFamily === undefined ? undefined : 'tabular-nums',
}));

export const ReorderCard = styled(Paper, {
  shouldForwardProp: (prop) => prop !== 'dropTarget',
})<{ dropTarget?: boolean }>(({ theme, dropTarget }) => ({
  backgroundColor: dropTarget === true ? alpha(theme.palette.text.primary, 0.08) : undefined,
}));

export const ReorderRow = styled(ListItem, {
  shouldForwardProp: (prop) => prop !== 'dropTarget',
})<{ dropTarget?: boolean }>(({ theme, dropTarget }) => ({
  borderRadius: theme.shape.borderRadius,
  backgroundColor: dropTarget === true ? alpha(theme.palette.text.primary, 0.08) : undefined,
}));

export const VersionDiffRow = styled(Stack, {
  shouldForwardProp: (prop) => prop !== 'changed',
})<{ changed?: boolean }>(({ theme, changed }) => ({
  padding: '0.6rem',
  borderRadius: theme.shape.borderRadius,
  borderLeft: `3px solid ${changed === true ? theme.palette.warning.main : 'transparent'}`,
  backgroundColor: changed === true ? theme.palette.action.hover : undefined,
}));

export const BreakAnywhereText = styled(Typography)<AsElement>({ overflowWrap: 'anywhere' });

export const UnbrokenSegment = styled('span')({ whiteSpace: 'nowrap' });

export const TreeCaret = styled(SvgIcon)(({ theme }) => ({
  fontSize: '1.15rem',
  color: theme.palette.text.secondary,
}));

export const CourseCardRoot = styled(Box)<AsElement & { to?: string; href?: string }>(({ theme }) => ({
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  overflow: 'hidden',
  textDecoration: 'none',
  color: 'inherit',
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  transition: 'border-color 120ms ease, box-shadow 120ms ease',
  '&:hover': {
    borderColor: theme.palette.text.primary,
    boxShadow: `0 1px 0 ${alpha(theme.palette.text.primary, 0.12)}`,
  },
  '&:focus-visible': {
    outline: 'none',
    boxShadow: `0 0 0 3px ${alpha(theme.focusRing ?? theme.palette.primary.main, 0.5)}`,
  },
}));

const VISUALLY_HIDDEN: CSSObject = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
};

export const VisuallyHidden = styled('span')(VISUALLY_HIDDEN);

export type CoverFrame = 'card' | 'standalone';

const coverBox = (theme: Theme, frame: CoverFrame) => ({
  display: 'block',
  width: '100%',
  aspectRatio: '16 / 9',
  ...(frame === 'standalone'
    ? {
        border: `1px solid ${theme.palette.divider}`,
        borderRadius: theme.shape.borderRadius,
      }
    : { borderBottom: `1px solid ${theme.palette.divider}` }),
});

const forwardExceptFrame = { shouldForwardProp: (prop: PropertyKey) => prop !== 'frame' };

export const CoverImageElement = styled('img', forwardExceptFrame)<{ frame: CoverFrame }>(
  ({ theme, frame }) => ({
    ...coverBox(theme, frame),
    objectFit: 'cover',
  }),
);

export const CoverFallbackBox = styled(Box, {
  shouldForwardProp: (prop) => prop !== 'frame' && prop !== 'gradient',
})<{ frame: CoverFrame; gradient: AccentGradient }>(({ theme, frame, gradient }) => ({
  ...coverBox(theme, frame),
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '0.6rem',
  padding: '1rem',
  textAlign: 'center',
  background: `linear-gradient(135deg, ${gradient.from} 0%, ${gradient.to} 100%)`,
  color: gradient.ink,
}));

export const CoverFallbackMonogram = styled(Typography)<AsElement>({
  fontSize: '2.1rem',
  fontWeight: 700,
  letterSpacing: '0.12em',
  lineHeight: 1,
});

export const CoverFallbackTitle = styled(Typography)<AsElement>({
  maxWidth: '24rem',
  fontSize: '0.9375rem',
  fontWeight: 600,
  lineHeight: 1.35,
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
});

const galleryFocusRing = (theme: Theme): CSSObject => ({
  '&.Mui-focusVisible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: 2 },
});

export const ProductGalleryTrigger = styled(ButtonBase, forwardExceptFrame)<{ frame: CoverFrame }>(({ theme, frame }) => ({
  position: 'relative',
  display: 'block',
  width: '100%',
  padding: 0,
  cursor: 'zoom-in',
  ...(frame === 'standalone' ? { borderRadius: theme.shape.borderRadius } : {}),
  ...galleryFocusRing(theme),
}));

export const ProductGalleryStrip = styled(Box)({
  display: 'flex',
  gap: '0.5rem',
  padding: '0.25rem',
  margin: '-0.25rem',
  overflowX: 'auto',
  scrollSnapType: 'x proximity',
  scrollbarWidth: 'thin',
});

export const ProductGalleryThumbButton = styled(ButtonBase)(({ theme }) => ({
  flex: '0 0 auto',
  width: '4.5rem',
  aspectRatio: '16 / 9',
  overflow: 'hidden',
  scrollSnapAlign: 'start',
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  ...galleryFocusRing(theme),
}));

export const ProductGalleryThumbImage = styled('img')({
  display: 'block',
  width: '100%',
  height: '100%',
  objectFit: 'cover',
});

export const ProductGalleryCountBadge = styled('span')(({ theme }) => ({
  position: 'absolute',
  right: '0.25rem',
  bottom: '0.25rem',
  padding: '0 0.3rem',
  borderRadius: theme.shape.borderRadius,
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: alpha(theme.palette.background.paper, 0.92),
  color: theme.palette.text.primary,
  fontFamily: theme.typography.fontFamily,
  fontSize: '0.6875rem',
  fontWeight: 600,
  lineHeight: 1.5,
  pointerEvents: 'none',
}));

export const ProductViewerStage = styled(Box)(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  aspectRatio: '4 / 3',
  overflow: 'hidden',
  borderRadius: theme.shape.borderRadius,
  backgroundColor: theme.palette.action.hover,
  touchAction: 'pan-y',
  [theme.breakpoints.down('sm')]: { flex: '1 1 0', minHeight: 0, aspectRatio: 'auto' },
  '& img': { display: 'block', maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' },
}));

export const ProductViewerCaption = styled(Typography)<AsElement>(({ theme }) => ({
  fontSize: '0.875rem',
  color: theme.palette.text.secondary,
  textAlign: 'center',
  overflowWrap: 'anywhere',
}));

export const ProductGalleryEditorList = styled('ol')({
  display: 'grid',
  gap: '0.75rem',
  margin: 0,
  padding: 0,
  listStyle: 'none',
});

export const ProductGalleryEditorItem = styled('li')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: '6rem minmax(0, 1fr)',
  gap: '0.75rem',
  alignItems: 'start',
  padding: '0.75rem',
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  [theme.breakpoints.down('sm')]: { gridTemplateColumns: '4.5rem minmax(0, 1fr)', padding: '0.5rem' },
}));

export const ProductGalleryEditorThumb = styled(Box)(({ theme }) => ({
  position: 'relative',
  width: '100%',
  aspectRatio: '16 / 9',
  overflow: 'hidden',
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  backgroundColor: theme.palette.action.hover,
  color: theme.palette.text.secondary,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  '& img': { position: 'absolute', inset: 0, display: 'block', width: '100%', height: '100%', objectFit: 'cover' },
}));

export const ProductGalleryEditorPosition = styled(Typography)<AsElement>(({ theme }) => ({
  fontSize: '0.8125rem',
  fontWeight: 600,
  color: theme.palette.text.secondary,
}));

/** Fixed page backgrounds a logo has to sit on, so a preview shows its real contrast. */
const PREVIEW_SWATCH = {
  light: { surface: '#FFFFFF', ink: '#71717A' },
  dark: { surface: '#101113', ink: '#A1A1AA' },
} as const;

export type PreviewBackground = keyof typeof PREVIEW_SWATCH;

const COVER_PREVIEW_MAX_WIDTH = '30rem';

export const CoverPreviewSurface = styled(Box, {
  shouldForwardProp: (prop) => prop !== 'swatch',
})<{ swatch?: PreviewBackground | undefined }>(({ theme, swatch }) => ({
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  maxWidth: COVER_PREVIEW_MAX_WIDTH,
  aspectRatio: '16 / 9',
  overflow: 'hidden',
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  backgroundColor: swatch === undefined ? theme.palette.action.hover : PREVIEW_SWATCH[swatch].surface,
  color: swatch === undefined ? theme.palette.text.secondary : PREVIEW_SWATCH[swatch].ink,
}));

export const CoverPreviewIcon = styled(SvgIcon)({
  fontSize: '2.5rem',
});

export const CoverPreviewImage = styled('img', {
  shouldForwardProp: (prop) => prop !== 'swatch',
})<{ swatch?: PreviewBackground | undefined }>(({ swatch }) => ({
  position: 'absolute',
  inset: 0,
  display: 'block',
  width: '100%',
  height: '100%',
  objectFit: swatch === undefined ? 'cover' : 'contain',
  padding: swatch === undefined ? 0 : '1.5rem',
}));

export const StatTile = styled(Box)(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: '0.75rem',
  padding: '0.8rem 1rem',
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  backgroundColor: theme.palette.background.paper,
}));

export const CourseStatTile = styled(StatTile)(({ theme }) => ({
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '0.4rem',
  padding: '0.75rem',
  [theme.breakpoints.up('sm')]: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: '0.75rem',
    padding: '1rem',
  },
}));

const StatTileButton = styled(ButtonBase)(({ theme }) => ({
  display: 'flex',
  alignItems: 'stretch',
  flexDirection: 'column',
  justifyContent: 'flex-start',
  gap: '0.2rem',
  height: '100%',
  minHeight: '7rem',
  padding: '0.9rem 1rem',
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  backgroundColor: theme.palette.background.paper,
  textAlign: 'left',
  fontFamily: theme.typography.fontFamily,
  transition: 'border-color 120ms ease',
  '&:hover': { borderColor: theme.palette.text.primary },
  '&:focus-visible': {
    outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`,
    outlineOffset: 2,
  },
}));

const ellipsis: CSSObject = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

export const PanelPageHeader = styled(Box)<AsElement>({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  columnGap: 16,
  rowGap: 12,
  minHeight: 48,
  marginBottom: 20,
});

export const PanelTabsBar = styled(Box)(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  columnGap: 8,
  borderBottom: `1px solid ${theme.palette.divider}`,
  marginBottom: 20,
  '& > .MuiTabs-root': { flex: '0 1 auto', minWidth: 0 },
  '& .MuiTab-root': { flexDirection: 'row' },
  '&:has(> .PanelTabs-secondary)': { borderBottom: 'none' },
  '&:has(> .PanelTabs-secondary) > .MuiTabs-root:first-of-type': { flexBasis: '100%', borderBottom: `1px solid ${theme.palette.divider}` },
  '& > .PanelTabs-secondary': {
    flex: '0 1 auto',
    minHeight: 0,
    marginTop: 20,
    padding: 3,
    borderRadius: 10,
    border: `1px solid ${theme.palette.divider}`,
    backgroundColor: theme.palette.action.hover,
    '& .MuiTabs-indicator': { display: 'none' },
    '& .MuiTab-root': { minHeight: 30, padding: '0 12px', borderRadius: 7, fontSize: '0.8125rem' },
    '& .MuiTab-root.Mui-selected': { backgroundColor: theme.palette.background.paper, boxShadow: `0 1px 2px ${alpha(theme.palette.common.black, 0.08)}` },
  },
  '& > .PanelTabs-aside': { marginLeft: 'auto', gap: 6 },
}));

export const PanelTabCount = styled('span')(({ theme }) => ({
  display: 'inline-grid',
  placeItems: 'center',
  minWidth: 20,
  height: 20,
  marginLeft: 8,
  padding: '0 6px',
  borderRadius: 10,
  backgroundColor: theme.palette.action.selected,
  color: theme.palette.text.secondary,
  fontSize: '0.75rem',
  fontWeight: 600,
  lineHeight: 1,
  fontVariantNumeric: 'tabular-nums',
}));

export const PanelListCard = styled(Box)(({ theme }) => ({
  backgroundColor: theme.palette.background.paper,
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: 14,
  overflow: 'hidden',
  '& .ResponsiveTable-root': { border: 0, borderRadius: 0 },
}));

export const PanelListToolbar = styled(Box)(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  minHeight: 56,
  padding: '10px 12px',
  borderBottom: `1px solid ${theme.palette.divider}`,
  '& > .PanelList-search': { flex: '1 1 100%', minWidth: 0, [theme.breakpoints.up('sm')]: { flex: '0 1 340px' } },
  '& > .PanelList-search .MuiOutlinedInput-root': {
    width: '100%',
    minWidth: 0,
    [theme.breakpoints.up('md')]: { height: 36, minHeight: 36, '& input': { fontSize: '0.875rem' } },
  },
  '& > .PanelList-actions': { marginLeft: 'auto', display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
}));

export const PanelListMessage = styled(Box)({
  maxHeight: 320,
  overflow: 'auto',
  padding: '40px 24px',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  textAlign: 'center',
  gap: 8,
  '& > *': { width: '100%' },
  '& > .MuiPaper-root': { border: 0, boxShadow: 'none', backgroundColor: 'transparent', padding: 0 },
});

export const PanelListFooter = styled(Box)(({ theme }) => ({
  padding: '8px 12px',
  borderTop: `1px solid ${theme.palette.divider}`,
  '&:empty': { display: 'none' },
}));

export const PanelFilterChip = styled(ButtonBase)(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 30,
  padding: '0 11px',
  borderRadius: 15,
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: theme.palette.background.paper,
  color: theme.palette.text.secondary,
  fontFamily: theme.typography.fontFamily,
  fontSize: '0.8125rem',
  fontWeight: 500,
  lineHeight: '1.125rem',
  whiteSpace: 'nowrap',
  transition: 'background-color 120ms ease, border-color 120ms ease, color 120ms ease',
  '&:hover': { backgroundColor: theme.palette.action.hover, color: theme.palette.text.primary },
  '&[aria-pressed="true"]': {
    backgroundColor: theme.palette.action.selected,
    borderColor: theme.borderStrong ?? theme.palette.divider,
    color: theme.palette.text.primary,
  },
  '&.Mui-focusVisible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: 2 },
  '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
}));

export const PanelFilterCount = styled('span')(({ theme }) => ({
  display: 'inline-grid',
  placeItems: 'center',
  minWidth: 18,
  height: 18,
  padding: '0 5px',
  borderRadius: 9,
  backgroundColor: theme.palette.action.selected,
  color: theme.palette.text.secondary,
  fontSize: '0.6875rem',
  fontWeight: 600,
  lineHeight: 1,
  fontVariantNumeric: 'tabular-nums',
}));

export const ListRowRoot = styled(Box, {
  shouldForwardProp: (prop) => prop !== 'twoLine',
})<{ twoLine: boolean }>(({ theme, twoLine }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 12,
  minHeight: twoLine ? 56 : 48,
  [theme.breakpoints.up('md')]: { flexWrap: 'nowrap' },
  padding: '6px 12px',
  borderBottom: `1px solid ${theme.palette.divider}`,
  '&:last-of-type': { borderBottom: 0 },
  '&:hover': { backgroundColor: theme.palette.action.hover },
}));

export const ListRowTitle = styled(Typography)<AsElement>(({ theme }) => ({
  ...ellipsis,
  fontSize: '0.875rem',
  lineHeight: '1.25rem',
  fontWeight: 500,
  color: theme.palette.text.primary,
  '& a': { color: 'inherit', textDecoration: 'none' },
  '& a:hover': { textDecoration: 'underline' },
  '& a:focus-visible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: 2, borderRadius: 4 },
}));

export const ListRowSecondary = styled(Typography)<AsElement>(({ theme }) => ({
  ...ellipsis,
  fontSize: '0.8125rem',
  lineHeight: '1.125rem',
  color: theme.palette.text.secondary,
}));

export const ListCoverRoot = styled(Box)(({ theme }) => ({
  width: 40,
  height: 40,
  flex: 'none',
  display: 'grid',
  placeItems: 'center',
  overflow: 'hidden',
  borderRadius: 8,
  backgroundColor: theme.palette.action.hover,
  color: theme.palette.text.secondary,
  fontSize: '0.875rem',
  fontWeight: 600,
  '& img': { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
}));

export const DestructiveMenuItem = styled(MenuItem)(({ theme }) => ({ color: theme.palette.error.main }));

export const OutlineIcon = styled(SvgIcon)({
  width: 16,
  height: 16,
  fontSize: 16,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
});

export const PanelRowMeta = styled(Stack)(({ theme }) => ({
  ...theme.typography.body2,
  color: theme.palette.text.secondary,
}));

const StatTileIcon = styled(SvgIcon)(({ theme }) => ({
  fontSize: '1.3rem',
  color: theme.palette.text.primary,
}));

export const StatTileValue = styled(Typography)<AsElement>(({ theme }) => ({
  fontSize: '1.02rem',
  fontWeight: 700,
  lineHeight: 1.25,
  fontFamily: theme.numericFontFamily,
  fontVariantNumeric: theme.numericFontFamily === undefined ? undefined : 'tabular-nums',
}));

export const StatTileLabel = styled(Typography)<AsElement>(({ theme }) => ({
  fontSize: '0.75rem',
  letterSpacing: '0.02em',
  textTransform: 'none',
  color: theme.palette.text.secondary,
}));

export const ResponsiveTableRoot = styled(Box)(({ theme }) => ({
  overflowX: 'auto',
  backgroundColor: theme.palette.background.paper,
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: 12,
  '& th:first-of-type, & td:first-of-type': {
    position: 'sticky',
    left: 0,
    zIndex: 1,
    backgroundColor: theme.palette.background.paper,
    boxShadow: `2px 0 0 ${alpha(theme.palette.common.black, 0.08)}`,
    [theme.breakpoints.up('sm')]: {
      position: 'static',
      boxShadow: 'none',
      backgroundColor: 'inherit',
    },
  },
  '& th:first-of-type': { zIndex: 2 },
}));

export const ResponsiveTableContainer = styled(TableContainer)(({ theme }) => ({
  overflowX: 'auto',
  backgroundColor: theme.palette.background.paper,
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: 8,
  '& th:first-of-type, & td:first-of-type': {
    position: 'sticky',
    left: 0,
    zIndex: 1,
    backgroundColor: theme.palette.background.paper,
    boxShadow: `2px 0 0 ${alpha(theme.palette.common.black, 0.08)}`,
    [theme.breakpoints.up('sm')]: {
      position: 'static',
      boxShadow: 'none',
      backgroundColor: 'inherit',
    },
  },
  '& th:first-of-type': { zIndex: 2 },
}));

export const EllipsisTableCell = styled(TableCell)({
  maxWidth: '22rem',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
});

export const ContinueCtaLesson = styled('span')({
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
  maxWidth: '100%',
  overflowWrap: 'anywhere',
  textAlign: 'center',
  fontWeight: 400,
});

export const RailProgressBar = styled(LinearProgress)(({ theme }) => {
  const tokens = progressTokens(theme.palette.background.paper, theme.palette.primary.main);
  return {
    height: 8,
    boxSizing: 'border-box',
    borderRadius: 999,
    backgroundColor: tokens.track,
    border: `1px solid ${tokens.border}`,
    '& .MuiLinearProgress-bar': {
      borderRadius: 999,
      backgroundColor: tokens.fill,
    },
  };
});

export const LessonDurationText = styled('span')(({ theme }) => ({
  whiteSpace: 'nowrap',
  flexShrink: 0,
  fontSize: '0.75rem',
  color: theme.palette.text.secondary,
  fontFamily: theme.numericFontFamily,
  fontVariantNumeric: theme.numericFontFamily === undefined ? undefined : 'tabular-nums',
}));

export const SidebarProgressPercent = styled(Typography)<AsElement>(({ theme }) => ({
  fontSize: '0.6875rem',
  color: theme.palette.text.secondary,
  fontFamily: theme.numericFontFamily,
  fontVariantNumeric: theme.numericFontFamily === undefined ? undefined : 'tabular-nums',
}));

export const EmptyStateIcon = styled(SvgIcon)(({ theme }) => ({
  fontSize: '1.15rem',
  color: theme.palette.text.secondary,
}));

export const EmptyStateContent = styled(Stack, {
  shouldForwardProp: (prop) => prop !== 'align',
})<{ align?: 'center' | 'start' }>(({ align = 'center' }) => ({
  alignItems: align === 'start' ? 'flex-start' : 'center',
  textAlign: align,
}));

export const LESSON_CARD_PADDING_X = { xs: '0.75rem', sm: '1.5rem' } as const;

export const LESSON_CARD_OUTDENT_X = { xs: '-0.5rem', sm: 0 } as const;

export const LESSON_CARD_BLEED_X = { xs: `-${LESSON_CARD_PADDING_X.xs}`, sm: 0 } as const;

/**
 * Media stops short of the viewport so the next block still peeks in below it;
 * a player that exactly fills the screen reads as the end of the lesson. The
 * floor keeps short and landscape viewports, where the chrome eats most of the
 * height, from collapsing the media instead.
 */
const LESSON_MEDIA_HEIGHT_FLOOR = '60vh';

const LESSON_MEDIA_VIEWPORT_HEIGHT = '100vh - 14rem';

const LESSON_MEDIA_MAX_HEIGHT = `max(${LESSON_MEDIA_HEIGHT_FLOOR}, ${LESSON_MEDIA_VIEWPORT_HEIGHT})`;

/** A fixed-ratio frame takes its height from its width, so its cap is a max width. */
const ratioWidthAtMaxHeight = (ratioWidth: number, ratioHeight: number) => {
  const scaled = (height: string) => `(${height}) * ${ratioWidth} / ${ratioHeight}`;
  return `max(${scaled(LESSON_MEDIA_HEIGHT_FLOOR)}, ${scaled(LESSON_MEDIA_VIEWPORT_HEIGHT)})`;
};

export const LESSON_VIDEO_FRAME_SX = {
  aspectRatio: '16 / 9',
  maxWidth: ratioWidthAtMaxHeight(16, 9),
  mx: 'auto',
} as const;

export const LESSON_DOCUMENT_FRAME_SX = {
  aspectRatio: '10 / 7',
  minHeight: `min(24rem, ${LESSON_MEDIA_MAX_HEIGHT})`,
  maxWidth: ratioWidthAtMaxHeight(10, 7),
  mx: 'auto',
} as const;

export const LESSON_SANDBOX_FRAME_SX = {
  height: '70vh',
  maxHeight: LESSON_MEDIA_MAX_HEIGHT,
  minHeight: { sm: `min(600px, ${LESSON_MEDIA_MAX_HEIGHT})` },
  width: 'auto',
} as const;

export const LessonMediaFrame = styled(Box)(({ theme }) => ({
  position: 'relative',
  width: '100%',
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  backgroundColor: theme.palette.background.default,
}));

export const LessonMediaClip = styled(Box)(({ theme }) => ({
  position: 'absolute',
  inset: 0,
  overflow: 'hidden',
  borderRadius: theme.shape.borderRadius,
}));

export const LessonMediaIframe = styled('iframe')({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  border: 0,
  display: 'block',
});

const standardAlertTint = (theme: Theme, color: 'warning' | 'info'): CSSObject => {
  const light = theme.palette.mode === 'light';
  return {
    padding: '6px 16px',
    border: 'none',
    backgroundColor: light ? lighten(theme.palette[color].light, 0.9) : darken(theme.palette[color].light, 0.9),
    color: light ? darken(theme.palette[color].light, 0.6) : lighten(theme.palette[color].light, 0.6),
    '& .MuiAlert-icon': { color: theme.palette[color].main },
  };
};

export const LessonEditionWarning = styled(Alert)(({ theme }) => ({
  '&.MuiAlert-standard.MuiAlert-colorWarning': standardAlertTint(theme, 'warning'),
  '&.MuiAlert-standard.MuiAlert-colorInfo': standardAlertTint(theme, 'info'),
  alignItems: 'center',
  '& .MuiAlert-message > .MuiTypography-root': { fontWeight: 700 },
  '& .MuiAlert-action': { paddingTop: 0 },
  '& .MuiAlert-action .MuiButton-root': { whiteSpace: 'nowrap' },
  [theme.breakpoints.down('sm')]: {
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    '& .MuiAlert-message': { flex: '1 1 0', minWidth: 0 },
    '& .MuiAlert-action': { flexBasis: '100%', margin: 0, padding: '0 0 0.5rem' },
    '& .MuiAlert-icon ~ .MuiAlert-action': { paddingLeft: '2.125rem' },
  },
}));

export const LessonEditionTrigger = styled(Button)({
  minHeight: TOUCH_TARGET_MIN,
  whiteSpace: 'nowrap',
});

export const LessonEditionRows = styled(List)(({ theme }) => ({
  '& .MuiListItem-root, & .MuiListItem-root:first-of-type, & .MuiListItem-root:last-of-type, & .MuiListItem-root:hover': {
    padding: 0,
    margin: 0,
    border: 0,
    borderRadius: 0,
    backgroundColor: 'transparent',
    backgroundImage: 'none',
    boxShadow: 'none',
    transform: 'none',
    transition: 'none',
  },
  '& .MuiListItem-root + .MuiListItem-root': { borderTop: `1px solid ${theme.palette.divider}` },
  '& .MuiListItemButton-root': {
    alignItems: 'center',
    gap: '0.75rem',
    minHeight: TOUCH_TARGET_MIN,
    padding: '0.75rem 1.5rem',
    borderRadius: 0,
  },
  '& .MuiListItemText-root': { margin: 0 },
}));

export const LessonPlaceholder = styled(Box)(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  textAlign: 'center',
  minHeight: '9rem',
  padding: '2rem',
  border: `1px dashed ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  color: theme.palette.text.secondary,
  backgroundColor: theme.palette.background.default,
}));

export const LessonHtmlContent = styled(Box)(({ theme }) => ({
  overflowWrap: 'anywhere',
  maxWidth: '44rem',
  marginInline: 0,
  textAlign: 'left',
  '& img': { maxWidth: '100%', height: 'auto' },
  '& img[role="button"]': { cursor: 'zoom-in' },
  '& img[role="button"]:focus-visible': {
    outline: `2px solid ${theme.palette.primary.main}`,
    outlineOffset: 4,
  },
  '& iframe': { maxWidth: '100%' },
  '& a': { color: theme.palette.text.primary },
  '& h1, & h2, & h3, & h4, & h5, & h6': {
    scrollMarginTop: SHELL_ANCHOR_SCROLL_MARGIN,
  },
  '& pre': {
    overflowX: 'auto',
    padding: '0.75rem',
    borderRadius: theme.shape.borderRadius,
    backgroundColor: alpha(theme.palette.text.primary, 0.05),
  },
}));

export const LessonLightboxBackdrop = styled(Backdrop)(({ theme }) => ({
  backgroundColor: alpha(theme.palette.common.black, 0.96),
}));

export const LessonImageLightbox = styled(Box)(({ theme }) => ({
  position: 'fixed',
  inset: 0,
  display: 'flex',
  flexDirection: 'column',
  paddingTop: `calc(${String(TOUCH_TARGET_MIN)}px + 1.5rem + env(safe-area-inset-top))`,
  paddingBottom: 'env(safe-area-inset-bottom)',
  color: theme.palette.common.white,
  outline: 'none',
  '& [data-slot="close"]': {
    position: 'absolute',
    top: 'calc(0.75rem + env(safe-area-inset-top))',
    right: 'calc(0.75rem + env(safe-area-inset-right))',
    zIndex: 1,
    width: TOUCH_TARGET_MIN,
    height: TOUCH_TARGET_MIN,
    backgroundColor: theme.palette.common.white,
    color: theme.palette.common.black,
    '&:hover': { backgroundColor: theme.palette.grey[200] },
    '&:focus-visible': {
      outline: `3px solid ${theme.palette.common.white}`,
      outlineOffset: 3,
      boxShadow: 'none',
    },
  },
  '& [data-slot="stage"]': {
    flex: '1 1 0',
    minHeight: 0,
    containerType: 'size',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
  },
  '& [data-slot="caption"]': {
    flexShrink: 0,
    width: '100%',
    maxWidth: '44rem',
    maxHeight: '20dvh',
    padding: '0.75rem 1rem 1rem',
    overflowY: 'auto',
    overflowWrap: 'anywhere',
    textAlign: 'center',
    color: alpha(theme.palette.common.white, 0.92),
  },
  [theme.breakpoints.up('sm')]: {
    paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))',
    '& [data-slot="stage"]': { paddingInline: '2rem' },
  },
}));

const LIGHTBOX_IMAGE_ROOM = 'calc(100cqh - var(--lightbox-caption-height, 0px))';

export const LessonLightboxImage = styled('img', { shouldForwardProp: (prop) => prop !== 'fillRatio' && prop !== 'vector' })<{ vector: boolean; fillRatio: number | null }>(({ theme, vector, fillRatio }) => ({
  display: 'block',
  flexShrink: 0,
  width: fillRatio !== null ? `min(100cqw, calc(${LIGHTBOX_IMAGE_ROOM} * ${String(fillRatio)}))` : vector ? '100cqw' : 'auto',
  height: vector && fillRatio === null ? LIGHTBOX_IMAGE_ROOM : 'auto',
  maxWidth: '100cqw',
  maxHeight: LIGHTBOX_IMAGE_ROOM,
  objectFit: 'contain',
  backgroundColor: theme.palette.common.white,
}));

export const LessonFooterBar = styled(Box)<AsElement>(({ theme }) => ({
  position: 'sticky',
  bottom: `calc(${MEMBER_BOTTOM_BAR_HEIGHT} + env(safe-area-inset-bottom))`,
  zIndex: theme.zIndex.appBar - 1,
  padding: '0.75rem',
  backgroundColor: theme.palette.background.paper,
  borderTop: theme.headerRule ?? `1px solid ${theme.palette.divider}`,
  '& .MuiButton-root': { width: '100%', minHeight: 48, minWidth: 44 },
  [theme.breakpoints.up('md')]: {
    bottom: 0,
    '& .MuiButton-root': { width: 'auto' },
    '& .MuiAlert-root': { alignItems: 'center' },
    '& .MuiAlert-action': { paddingTop: 0, alignItems: 'center' },
    '& .MuiAlert-action .MuiButton-root': { minHeight: 0 },
  },
  [theme.breakpoints.down('md')]: {
    marginInline: '-1.25rem',
    padding: '0.5rem 0.75rem',
    '& .MuiButton-root': { width: 'auto', minHeight: 44 },
    '& .MuiAlert-action .MuiIconButton-root': { width: 44, height: 44 },
    '& [data-slot="compact"]': { flex: '0 0 auto' },
    '& .MuiButton-root[data-slot="compact"], & [data-slot="compact"] > .MuiButton-root': {
      width: 44,
      minWidth: 44,
      padding: 0,
    },
    '& [data-slot="compact"] .MuiButton-startIcon': { margin: 0 },
    '& [data-slot="primary"], & [data-slot="fill"]': {
      flex: '1 1 0',
      minWidth: 0,
      paddingInline: '0.75rem',
    },
    '& [data-slot="wide"]': { flex: '1 1 0', minWidth: 0 },
    '& [data-slot="wide"] ~ [data-slot="primary"]': { flexBasis: '100%' },
    '& [data-slot="primary"] > svg': { flexShrink: 0, marginInlineStart: '0.25rem' },
    '& [data-slot="undo"]': { minWidth: 44, paddingInline: '0.5rem' },
    '& [data-slot="status"]': { order: -1, flexBasis: '100%' },
  },
}));

export const LessonAlertDetail = styled('span')(({ theme }) => ({
  [theme.breakpoints.down('md')]: VISUALLY_HIDDEN,
}));

export const LessonNavIcon = styled(SvgIcon)(({ theme }) => ({
  fontSize: '1.5rem',
  [theme.breakpoints.up('md')]: { display: 'none' },
}));

export const LessonCompletionStatus = styled('span')(({ theme }) => ({
  ...theme.typography.body2,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.375rem',
  flex: '0 0 auto',
  color: theme.palette.text.secondary,
}));

export const LessonLockIcon = styled(SvgIcon)({
  fontSize: '1.15rem',
  color: 'inherit',
});

export const LockedLeadSvg = styled(SvgIcon)(({ theme }) => ({
  flexShrink: 0,
  fontSize: '1.5rem',
  color: theme.palette.text.primary,
}));

export const LockedLeadText = styled(Typography)<AsElement>({
  '&.MuiTypography-subtitle1': { lineHeight: 1.4 },
});

export const LockedScopeText = styled(Typography)<AsElement>(({ theme }) => ({
  color: theme.palette.text.secondary,
  display: '-webkit-box',
  WebkitLineClamp: 3,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
  [theme.breakpoints.up('sm')]: { WebkitLineClamp: 2 },
}));

export const LessonNavLabel = styled('span')(({ theme }) => ({
  [theme.breakpoints.down('md')]: {
    position: 'absolute', width: 1, height: 1, padding: 0, margin: -1,
    overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0,
  },
}));

export const LessonActionLabel = styled('span')(({ theme }) => ({
  [theme.breakpoints.down('md')]: {
    minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
}));

export const LessonDestinationLabel = styled('span')(({ theme }) => ({
  [theme.breakpoints.down('md')]: {
    display: '-webkit-box',
    WebkitLineClamp: 2,
    WebkitBoxOrient: 'vertical',
    minWidth: 0,
    overflow: 'hidden',
    overflowWrap: 'anywhere',
    lineHeight: 1.25,
    textAlign: 'center',
  },
}));

export const LessonBlockIcon = styled(SvgIcon)(({ theme }) => ({
  fontSize: '1.1rem',
  color: theme.palette.text.secondary,
}));

export const DiscussionThread = styled(Box)(({ theme }) => ({
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  backgroundColor: theme.palette.background.paper,
}));

export const SocialFooterBar = styled(Box)<AsElement>(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '0.35rem 1.25rem',
  marginTop: '2.5rem',
  paddingTop: '1rem',
  borderTop: `1px solid ${theme.palette.divider}`,
}));

export const QuietActionLink = styled(Link)<AsElement & { disabled?: boolean }>(({ theme }) => ({
  color: theme.palette.text.secondary,
  '&:disabled': { color: theme.palette.text.disabled },
}));

export const SocialFooterLink = styled(Link)(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.4rem',
  color: theme.palette.text.secondary,
  textDecoration: 'none',
  fontSize: '0.8125rem',
  '&:hover': {
    color: theme.palette.text.primary,
    textDecoration: 'underline',
  },
}));

export const SocialLinkIcon = styled(SvgIcon)({
  fontSize: '1rem',
});

export const ConversationCard = styled(Box)<AsElement & { to?: string }>(({ theme }) => ({
  display: 'block',
  padding: '0.9rem 1.1rem',
  textDecoration: 'none',
  color: 'inherit',
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  backgroundColor: theme.palette.background.paper,
  transition: 'border-color 120ms ease, background-color 120ms ease',
  '&:hover': {
    borderColor: theme.palette.text.primary,
    backgroundColor: theme.palette.action.hover,
  },
  '&:focus-visible': {
    outline: 'none',
    boxShadow: `0 0 0 3px ${alpha(theme.focusRing ?? theme.palette.primary.main, 0.5)}`,
  },
}));

export const MessageBubble = styled(Box, {
  shouldForwardProp: (prop) => prop !== 'own',
})<{ own?: boolean }>(({ theme, own }) => ({
  maxWidth: 'min(36rem, 82%)',
  alignSelf: own === true ? 'flex-end' : 'flex-start',
  padding: '0.6rem 0.85rem',
  borderRadius: theme.shape.borderRadius,
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: own === true ? theme.palette.action.selected : theme.palette.background.paper,
}));

export const ReplyIndent = styled(Box)(({ theme }) => ({
  borderLeft: `2px solid ${alpha(theme.palette.text.primary, 0.2)}`,
  paddingLeft: '1rem',
  marginLeft: '0.35rem',
}));

export const AuthorChip = styled('span')(({ theme }) => ({
  display: 'inline-block',
  padding: '0.05rem 0.5rem',
  borderRadius: 999,
  fontSize: '0.68rem',
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: theme.palette.text.primary,
  backgroundColor: alpha(theme.palette.text.primary, 0.08),
  border: `1px solid ${alpha(theme.palette.text.primary, 0.25)}`,
}));

export const PostAuthorName = styled(Typography)<AsElement>({
  fontSize: '0.9rem',
  fontWeight: 700,
});

export const PostMetaText = styled(Typography)<AsElement & { dateTime?: string }>(({ theme }) => ({
  fontSize: '0.75rem',
  color: theme.palette.text.secondary,
  fontFamily: theme.numericFontFamily,
}));

export const PostBody = styled(Typography)<AsElement>({
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
});

export const DeletedPostText = styled(Typography)<AsElement>(({ theme }) => ({
  fontStyle: 'italic',
  color: theme.palette.text.secondary,
}));

export const PendingPostBox = styled(Box)({ opacity: 0.55 });

export const DiscussionHitSnippet = styled(Typography)<AsElement>(({ theme }) => ({
  fontSize: '0.85rem',
  color: theme.palette.text.secondary,
  overflowWrap: 'anywhere',
}));

export const DiscussionHitCard = styled(Link)(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: '0.75rem',
  padding: '0.6rem 0.9rem',
  minHeight: 44,
  color: theme.palette.text.primary,
  fontWeight: 400,
  textDecoration: 'none',
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  backgroundColor: theme.palette.background.paper,
  transition: theme.transitions.create(['background-color', 'border-color'], { duration: theme.transitions.duration.shortest }),
  '&:hover': { backgroundColor: theme.palette.action.hover, borderColor: theme.palette.text.secondary },
  '&:focus-visible': { borderColor: theme.palette.primary.main },
}));

export const DiscussionHitText = styled('span')({
  display: 'flex',
  flexDirection: 'column',
  gap: '0.15rem',
  flex: 1,
  minWidth: 0,
});

export const DiscussionHitChevron = styled(SvgIcon)(({ theme }) => ({
  flexShrink: 0,
  fontSize: '1.25rem',
  color: theme.palette.text.secondary,
}));

export const ThreadHeadline = styled('span')({
  display: 'block',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const AccountPanel = styled(Box)<AsElement>(({ theme }) => ({
  display: 'grid',
  gap: '1rem',
  marginTop: '1.5rem',
  alignItems: 'start',
  minWidth: 0,
  '& > *': { minWidth: 0 },
  '& [data-account-wide]': { gridColumn: '1 / -1' },
  '& [data-account-danger] > .MuiPaper-root': { borderColor: theme.palette.error.main },
  '& [data-account-danger] h2': { color: theme.palette.error.main },
  '@media (min-width: 1024px)': {
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: '1.5rem',
    '& [data-account-identity]': { gridColumn: '1' },
    '& [data-account-compact]': { gridColumn: '2' },
  },
}));

export const AccountTabs = styled(Tabs)(({ theme }) => {
  const accent = accentOnSurface(theme.brandAccent ?? theme.emberCta?.main ?? '#E8682A', theme.palette.background.default, 4.5);
  return {
    '& .MuiTab-root': { minHeight: 48, gap: 8, color: theme.palette.text.secondary, '&:hover': { color: theme.palette.text.primary } },
    '& .MuiTab-root > .MuiTab-icon': { margin: 0 },
    '& .MuiTab-root.Mui-selected': { color: accent, fontWeight: 600 },
    '& .MuiTabs-indicator': { backgroundColor: accent, height: 3, borderRadius: 3 },
    '& .MuiTab-root.Mui-focusVisible': { outline: `2px solid ${accent}`, outlineOffset: -3 },
    '& .MuiTabScrollButton-root.Mui-disabled': { display: 'none' },
    [theme.breakpoints.down('sm')]: {
      '& .MuiTab-root': { minWidth: 0, paddingLeft: 10, paddingRight: 10 },
      '& .MuiTab-icon': { display: 'none' },
      '& .MuiTabScrollButton-root': { width: 24, position: 'relative', zIndex: 1, opacity: 1, '& svg': { display: 'none' } },
      '& .MuiTabScrollButton-root:first-of-type': { marginRight: -24, background: `linear-gradient(to left, transparent, ${theme.palette.background.default})` },
      '& .MuiTabScrollButton-root:last-of-type': { marginLeft: -24, background: `linear-gradient(to right, transparent, ${theme.palette.background.default})` },
    },
  };
});

export const AccountDisclosure = styled(Box)<AsElement>(({ theme }) => ({
  minWidth: 0,
  '& > summary': { cursor: 'pointer', minHeight: 44, display: 'flex', alignItems: 'center', gap: 8, listStyle: 'none', borderRadius: 6 },
  '& > summary::-webkit-details-marker': { display: 'none' },
  '& > summary:focus-visible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: 2 },
  '& > summary > svg:last-child': { marginLeft: 'auto', flexShrink: 0 },
  '&[open] > summary > svg:last-child': { transform: 'rotate(180deg)' },
  '& > :not(summary)': { marginTop: 16 },
}));

export const AccountSessionRow = styled(Stack)(({ theme }) => ({
  padding: '1rem',
  borderBottom: `1px solid ${theme.palette.divider}`,
  '&[data-current=true]': { backgroundColor: theme.palette.action.selected, borderRadius: 8 },
  '& p': { overflowWrap: 'anywhere' },
}));

export const AccountSessionDisclosure = styled(ButtonBase)(({ theme }) => ({
  display: 'flex', width: '100%', gap: 8, minHeight: 48, justifyContent: 'flex-start', textAlign: 'left', borderRadius: 6,
  '& > svg:last-of-type': { marginLeft: 'auto' },
  '&[aria-expanded=true] > svg:last-of-type': { transform: 'rotate(180deg)' },
  '&.Mui-focusVisible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: 2 },
}));

const consentScrollCue = (theme: Theme, towards: 'top' | 'bottom'): CSSObject => ({
  content: '""',
  position: 'absolute',
  left: 0,
  right: 0,
  height: 24,
  zIndex: 1,
  pointerEvents: 'none',
  backgroundImage: `linear-gradient(to ${towards}, transparent, ${alpha(theme.palette.text.primary, 0.12)})`,
});

export const ConsentDialog = styled(Dialog)(({ theme }) => ({
  '& .MuiDialog-paper:has(> .MuiDialogContent-root[data-more-above=true])::before': { ...consentScrollCue(theme, 'top'), top: 0 },
  '& .MuiDialogContent-root[data-more-below=true] + .MuiDialogActions-root::before': { ...consentScrollCue(theme, 'bottom'), bottom: 'calc(100% + 1px)' },
  '& .MuiDialogContent-root': { '@media (prefers-reduced-motion: no-preference)': { scrollBehavior: 'smooth' } },
  '& .MuiDialogActions-root': { position: 'relative', borderTop: `1px solid ${theme.palette.divider}` },
}));

export const ConsentDialogHeading = styled(Typography)<AsElement>(({ theme }) => ({
  [theme.breakpoints.down('sm')]: { fontSize: '1.0625rem', lineHeight: 1.45, fontWeight: 600 },
}));

export const AccountGlyph = styled(SvgIcon)({ fill: 'none' });
export const AccountWrappingText = styled(Typography)<AsElement>({ overflowWrap: 'anywhere' });
export const AccountBackupCode = styled(Typography)<AsElement>({ fontFamily: FONT_MONO });
export const AccountQrCanvas = styled('canvas')({
  width: 'min(240px, 100%)',
  height: 'auto',
  backgroundColor: '#fff',
  borderRadius: 8,
});

export const MarkdownEditorToolbar = styled(Stack)(({ theme }) => ({
  backgroundColor: theme.palette.action.hover,
  borderBottom: `1px solid ${theme.palette.divider}`,
}));

export const markdownEditorMinHeight = (rows: number): string =>
  `calc(${Math.max(2, rows)} * 1.5em + 1.75rem)`;

export const MarkdownEditorContent = styled(Box, {
  shouldForwardProp: (prop) => prop !== 'rows',
})<{ rows: number }>(({ theme, rows }) => ({
  '& .tiptap': {
    minHeight: markdownEditorMinHeight(rows),
    outline: 0,
    overflowWrap: 'anywhere',
    padding: '0.875rem 1rem',
  },
  '& .tiptap:focus-visible': {
    outline: `3px solid ${theme.focusRing ?? theme.palette.primary.main}`,
    outlineOffset: -3,
  },
  '& .tiptap > *:first-of-type': { marginTop: 0 },
  '& .tiptap > *:last-child': { marginBottom: 0 },
  '& .tiptap p': { marginBottom: '0.65em', marginTop: '0.65em' },
  '& .tiptap h2': { fontSize: '1.5rem', lineHeight: 1.25, marginBottom: '0.55em', marginTop: '1em' },
  '& .tiptap h3': { fontSize: '1.2rem', lineHeight: 1.3, marginBottom: '0.5em', marginTop: '0.9em' },
  '& .tiptap ul, & .tiptap ol': { marginBottom: '0.65em', marginTop: '0.65em', paddingLeft: '1.6rem' },
  '& .tiptap blockquote': { borderLeft: `3px solid ${theme.palette.divider}`, color: theme.palette.text.secondary, margin: '0.75em 0', paddingLeft: '0.9rem' },
  '& .tiptap code': { backgroundColor: theme.palette.action.hover, borderRadius: '0.25rem', fontFamily: FONT_MONO, padding: '0 0.25em' },
  '& .tiptap pre': { backgroundColor: theme.palette.action.hover, borderRadius: '0.5rem', margin: '0.75em 0', overflowX: 'auto', padding: '0.8rem' },
  '& .tiptap pre code': { backgroundColor: 'transparent', padding: 0 },
  '& .tiptap a': { color: linkInk(theme), textDecoration: 'underline', textUnderlineOffset: '0.16em' },
  '& .tiptap p.is-editor-empty:first-of-type::before': { color: theme.palette.text.disabled, content: 'attr(data-placeholder)', float: 'left', height: 0, pointerEvents: 'none' },
  '&[data-disabled=true]': { backgroundColor: theme.palette.action.disabledBackground, color: theme.palette.text.disabled },
}));

export const MarkdownSourceInput = styled(OutlinedInput)(({ theme }) => ({
  '& textarea': { fontFamily: FONT_MONO, lineHeight: 1.5 },
  '&[data-format="plain"] textarea': { fontFamily: theme.typography.fontFamily },
}));

export const OutlineEmptyStateIcon = styled(EmptyStateIcon)({ fill: 'none' });
export const OutlineStatTileIcon = styled(StatTileIcon)({ fill: 'none' });

export const SurveySurface = styled(Paper)({ borderRadius: '1rem' });
export const SurveyHeading = styled(Typography)(({ theme }) => ({ fontSize: '1.8rem', lineHeight: 1.2, [theme.breakpoints.up('sm')]: { fontSize: '2.4rem' } }));
export const SurveyScaleButton = styled(Button, { shouldForwardProp: (prop) => prop !== 'scaleType' })<{ scaleType: 'nps' | 'stars' }>(({ theme, scaleType }) => ({
  fontSize: scaleType === 'stars' ? '1.8rem' : '1rem',
  ...(scaleType === 'stars' ? {
    '& > [data-filled="true"]': { color: theme.palette.warning.main },
    ...(theme.palette.mode === 'light' ? { '&.MuiButton-outlined:hover, &.MuiButton-outlined:active': { backgroundColor: theme.palette.background.paper } } : {}),
  } : {}),
}));
export const SurveyCommentCell = styled(TableCell)({ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });

const TABLE_HEAD_KEYS = ['color', 'fontSize', 'fontWeight', 'letterSpacing', 'textTransform'] as const;
const isStyleObject = (value: unknown): value is CSSObject => typeof value === 'object' && value !== null && !Array.isArray(value);
const tableHeadTypography = (theme: Theme): CSSObject => {
  const head = theme.components?.MuiTableCell?.styleOverrides?.head;
  const style: CSSObject = isStyleObject(head) ? head : {};
  return {
    color: theme.palette.text.primary,
    fontWeight: theme.typography.fontWeightMedium,
    fontSize: theme.typography.body2.fontSize,
    letterSpacing: 'normal',
    textTransform: 'none',
    ...Object.fromEntries(TABLE_HEAD_KEYS.flatMap((key) => (style[key] === undefined ? [] : [[key, style[key]]]))),
  };
};

const tableRowDividerColor = (theme: Theme): string => {
  const root = theme.components?.MuiTableCell?.styleOverrides?.root;
  const border = isStyleObject(root) ? root.borderBottom : undefined;
  const color = typeof border === 'string' ? /^\S+\s+\S+\s+(.+)$/.exec(border)?.[1] : undefined;
  return color ?? theme.palette.divider;
};

export const STUDIO_GRID_CONTROL_CLASS = 'StudioDataGrid-control';
export const STUDIO_GRID_WRAP_CHIPS_CLASS = 'StudioDataGrid-wrapChips';

export const STUDIO_GRID_HEADER_HEIGHT = 56;

const studioGridSurface = (theme: Theme) => ({
  backgroundColor: theme.palette.background.paper,
  borderColor: theme.palette.divider,
  borderRadius: 12,
});

export const StudioGridSkeleton = styled('div')(({ theme }) => ({
  ...studioGridSurface(theme),
  borderStyle: 'solid',
  borderWidth: 1,
  minWidth: 0,
}));
export const StudioGridSkeletonRow = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: theme.spacing(2),
  paddingInline: theme.spacing(1),
  minHeight: 52,
  borderBottom: `1px solid ${tableRowDividerColor(theme)}`,
}));
export const StudioGridSkeletonHeader = styled(StudioGridSkeletonRow)({ minHeight: STUDIO_GRID_HEADER_HEIGHT });
export const StudioGridSkeletonFooter = styled(StudioGridSkeletonRow)({ justifyContent: 'flex-end', borderBottom: 0 });

export const StudioDataGridFrame = styled('div')(({ theme }) => ({
  minWidth: 0,
  '& .MuiDataGrid-root': {
    ...studioGridSurface(theme),
    '--DataGrid-containerBackground': theme.palette.background.paper,
    '--DataGrid-rowBorderColor': tableRowDividerColor(theme),
    '& .MuiDataGrid-columnHeaderTitle': {
      ...tableHeadTypography(theme),
      whiteSpace: 'normal',
      lineHeight: 1.3,
    },
    '& .MuiDataGrid-columnHeaders': { overflow: 'hidden' },
    '& .MuiDataGrid-columnHeader, & .MuiDataGrid-cell:not(.MuiDataGrid-cellEmpty)': { paddingLeft: '0.5rem', paddingRight: '0.5rem' },
    '& .MuiDataGrid-cell': {
      display: 'flex',
      alignItems: 'center',
      paddingTop: '0.625rem',
      paddingBottom: '0.625rem',
      whiteSpace: 'normal',
      lineHeight: 1.43,
      fontSize: '0.875rem',
    },
    '& .MuiDataGrid-cell > *': { minWidth: 0, maxWidth: '100%' },
    [`& .${STUDIO_GRID_CONTROL_CLASS}`]: { paddingLeft: 0, paddingRight: 0, justifyContent: 'center' },
    '& .MuiDataGrid-cell .MuiChip-root': { height: 'auto', minHeight: 24, maxWidth: '100%' },
    '& .MuiDataGrid-cell .MuiChip-label': { whiteSpace: 'nowrap', paddingTop: 2, paddingBottom: 2 },
    [`& .${STUDIO_GRID_WRAP_CHIPS_CLASS} .MuiChip-label`]: { whiteSpace: 'normal' },
    '& .MuiDataGrid-cell:focus, & .MuiDataGrid-cell:focus-within, & .MuiDataGrid-columnHeader:focus, & .MuiDataGrid-columnHeader:focus-within': {
      outline: `2px solid ${theme.palette.primary.main}`,
      outlineOffset: -2,
    },
    '& .MuiDataGrid-row:hover': { backgroundColor: theme.palette.action.hover },
    '& .MuiDataGrid-row:last-of-type .MuiDataGrid-cell': { borderBottom: 0 },
  },
  '@media (prefers-reduced-motion: reduce)': { '& *': { transition: 'none', animation: 'none' } },
}));
export const StudioGridCellStack = styled('div')({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '0.25rem',
  minWidth: 0,
  width: '100%',
  '& .MuiButton-text': { whiteSpace: 'nowrap', minWidth: 0, paddingLeft: '0.3125rem', paddingRight: '0.3125rem', marginLeft: '-0.3125rem' },
});
export const StudioGridChipRow = styled('div')({ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', minWidth: 0 });
export const StudioGridHint = styled('span')(({ theme }) => ({
  ...theme.typography.body2,
  borderRadius: 4,
  textDecorationStyle: 'dotted',
  textUnderlineOffset: '0.2em',
  cursor: 'help',
  '&:hover': { textDecorationLine: 'underline' },
  '&:focus-visible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: 2 },
}));
export const StudioGridMutedHint = styled(StudioGridHint)(({ theme }) => ({ color: theme.palette.text.secondary }));
export const StudioGridCaptionHint = styled(StudioGridMutedHint)(({ theme }) => ({ ...theme.typography.caption, display: 'block', marginTop: '-0.25rem' }));
export const StudioGridCount = styled(Typography)({ fontWeight: 600, whiteSpace: 'nowrap' });
export const StudioGridColumnRow = styled('li')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: '0.25rem',
  padding: '0.125rem 0',
  '& + &': { borderTop: `1px solid ${theme.palette.divider}` },
}));
export const StudioGridColumnList = styled('ul')({ listStyle: 'none', margin: 0, padding: 0 });
export const StudioGridNoWrap = styled('span')({ whiteSpace: 'nowrap' });
export const StudioGridEllipsis = styled('span')({ display: 'block', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
export const SalesGridMember = styled('span')({ display: 'block', minWidth: 0, width: '100%', whiteSpace: 'nowrap' });
export const SalesOrderCardList = styled('ul')(({ theme }) => ({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  backgroundColor: theme.palette.background.paper,
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: 14,
}));
export const SalesMemberName = styled('span')({ display: 'block', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', overflowWrap: 'anywhere' });
export const SalesMemberEmail = styled('span')(({ theme }) => ({
  ...theme.typography.body2,
  display: 'block',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  overflowWrap: 'anywhere',
  color: theme.palette.text.secondary,
  userSelect: 'text',
}));
export const OrderDetailValue = styled(Typography)<AsElement>(({ theme }) => ({ minWidth: 0, [theme.breakpoints.up('sm')]: { textAlign: 'right' } }));
export const SalesDateLink = styled(Link)<AsElement & { to?: string }>(({ theme }) => ({
  display: 'inline-flex',
  flexDirection: 'column',
  color: theme.palette.text.primary,
  textDecoration: 'none',
  '&:hover, &:focus-visible': { color: theme.palette.primary.main, textDecoration: 'underline' },
}));
export const SalesDateTime = styled('span')(({ theme }) => ({ ...theme.typography.caption, color: theme.palette.text.secondary }));
// Zero intrinsic width keeps a long first item or an expanded list from widening the product column.
const SALES_FILL_CELL: CSSObject = { width: 0, minWidth: '100%' };
export const SalesProductLine = styled('div')({ ...SALES_FILL_CELL, display: 'flex', alignItems: 'center', gap: '0.25rem' });
export const SalesProductName = styled('span')({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
export const SalesProductMore = styled('span')(({ theme }) => ({ flexShrink: 0, color: theme.palette.text.secondary, whiteSpace: 'nowrap' }));
export const SalesProductToggle = styled(IconButton, { shouldForwardProp: (prop) => prop !== 'expanded' })<{ expanded: boolean }>(({ theme, expanded }) => ({
  position: 'relative',
  zIndex: 1,
  flexShrink: 0,
  padding: '0.125rem',
  '& svg': {
    transform: expanded ? 'rotate(180deg)' : 'none',
    '@media (prefers-reduced-motion: no-preference)': { transition: theme.transitions.create('transform', { duration: 150 }) },
  },
}));
export const SalesProductItems = styled('ul')(({ theme }) => ({ ...SALES_FILL_CELL, ...theme.typography.body2, margin: '0.25rem 0 0', paddingLeft: '1.25rem', overflowWrap: 'anywhere' }));
export const SalesCardAmount = styled(Typography)({ fontWeight: 600, whiteSpace: 'nowrap' });
export const SalesOrderCard = styled('li')(({ theme }) => ({
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  gap: '0.35rem',
  padding: '0.875rem 1rem',
  minWidth: 0,
  '& + &': { borderTop: `1px solid ${theme.palette.divider}` },
}));
export const SalesCardControl = styled('span')({ position: 'relative', zIndex: 1, display: 'flex', flexDirection: 'column' });
export const SalesCardOrderLink = styled(Link)<AsElement & { to?: string }>(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '0.5rem',
  color: theme.palette.text.secondary,
  '&::after': { content: '""', position: 'absolute', inset: 0 },
}));
export const RefundStrokeIcon = styled(SvgIcon)({ fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' });
export const RefundAmountLabel = styled(Typography, { shouldForwardProp: (prop) => prop !== 'total' })<{ total: boolean }>(({ theme, total }) => ({
  color: total ? theme.palette.text.primary : theme.palette.text.secondary,
  fontWeight: total ? 600 : undefined,
}));
export const RefundAmountValue = styled(Typography, { shouldForwardProp: (prop) => prop !== 'total' })<{ total: boolean }>(({ total }) => (
  total ? { fontSize: '1.5rem', fontWeight: 700, lineHeight: 1.2 } : {}
));
export const RefundMutedRow = styled(Stack)(({ theme }) => ({ color: theme.palette.text.secondary }));
export const RefundHistoryItem = styled('li')({ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '0.75rem' });
export const RefundHistoryCard = styled(Box, { shouldForwardProp: (prop) => prop !== 'attention' })<{ attention: boolean }>(({ theme, attention }) => ({
  padding: '1rem',
  border: `1px solid ${attention ? theme.palette.warning.main : theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
}));
export const RefundWarningRow = styled(Stack)(({ theme }) => ({
  color: theme.palette.mode === 'light' ? theme.palette.warning.dark : theme.palette.warning.light,
  '& svg': { flexShrink: 0, marginTop: '0.1rem' },
}));
export const RefundNote = styled(Stack)(({ theme }) => ({
  padding: '0.75rem 1rem',
  borderRadius: theme.shape.borderRadius,
  backgroundColor: theme.palette.action.hover,
  border: `1px solid ${theme.palette.divider}`,
  '& svg': { flexShrink: 0, marginTop: '0.1rem', color: theme.palette.text.secondary },
}));
export const RefundHistoryAmount = styled(Typography)({ fontSize: '1.125rem', fontWeight: 700 });
export const RefundPlainList = styled('ul')({ listStyle: 'none', margin: 0, padding: 0 });
export const RefundConsequenceGroup = styled(RefundPlainList)(({ theme }) => ({ borderBottom: `1px solid ${theme.palette.divider}` }));
export const RefundConsequenceItem = styled('li')(({ theme }) => ({
  display: 'flex',
  gap: '0.75rem',
  padding: '0.75rem 0',
  borderBottom: `1px solid ${theme.palette.divider}`,
  '&:last-of-type': { borderBottom: 0 },
}));
export const RefundConsequenceIcon = styled(Box)(({ theme }) => ({ display: 'flex', paddingTop: '0.1rem', color: theme.palette.text.secondary }));
export const RefundConsequenceText = styled(Typography, { shouldForwardProp: (prop) => prop !== 'strong' })<{ strong: boolean }>(({ strong }) => ({
  fontWeight: strong ? 600 : undefined,
}));
export const RefundConsequencesPanel = styled(Box)(({ theme }) => ({
  padding: '1.5rem',
  backgroundColor: theme.palette.action.hover,
  borderTop: `1px solid ${theme.palette.divider}`,
  [theme.breakpoints.up('md')]: { borderTop: 0, borderLeft: `1px solid ${theme.palette.divider}` },
}));
export const RefundSheetDialog = styled(Dialog)(({ theme }) => ({
  [theme.breakpoints.down('sm')]: {
    '& .MuiDialog-container': { alignItems: 'flex-end' },
    '& .MuiDialog-paper': {
      margin: 0,
      width: '100%',
      maxWidth: '100%',
      maxHeight: '92dvh',
      borderRadius: '1rem 1rem 0 0',
      borderBottom: 0,
    },
  },
}));
export const RefundSheetHandle = styled('div')(({ theme }) => ({
  display: 'none',
  [theme.breakpoints.down('sm')]: {
    display: 'block',
    flexShrink: 0,
    width: '2.5rem',
    height: '0.25rem',
    margin: '0.5rem auto 0',
    borderRadius: '0.125rem',
    backgroundColor: theme.palette.divider,
  },
}));
export const RefundDialogTitle = styled(DialogTitle)<AsElement>(({ theme }) => ({
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '1rem',
  borderBottom: `1px solid ${theme.palette.divider}`,
  [theme.breakpoints.down('sm')]: { flexDirection: 'column', gap: '0.5rem', padding: '0.75rem 1rem 1rem' },
}));
export const RefundDialogActions = styled(DialogActions)(({ theme }) => ({
  flexWrap: 'wrap',
  gap: '0.5rem',
  padding: '1rem 1.5rem',
  borderTop: `1px solid ${theme.palette.divider}`,
  [theme.breakpoints.down('sm')]: {
    flexDirection: 'column',
    flexWrap: 'nowrap',
    alignItems: 'stretch',
    padding: '0.75rem 1rem',
    '& > .MuiButton-root': { width: '100%' },
  },
}));
export const RefundFinalNote = styled(Stack)(({ theme }) => ({
  alignItems: 'center',
  color: theme.palette.text.secondary,
  marginRight: 'auto',
  [theme.breakpoints.down('sm')]: { justifyContent: 'center', marginRight: 0 },
}));
export const RefundAmountField = styled(TextField, { shouldForwardProp: (prop) => prop !== 'locked' })<{ locked: boolean }>(({ theme, locked }) => (
  locked ? { '& .MuiOutlinedInput-root': { backgroundColor: theme.palette.action.hover } } : {}
));
export const RefundUnitChip = styled(Chip)({
  maxWidth: '100%',
  '& .MuiChip-label': { display: 'flex', minWidth: 0 },
});
export const RefundUnitName = styled('span')({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
export const RefundUnitQuantity = styled('span')({ flexShrink: 0, whiteSpace: 'pre' });
export const RefundFieldset = styled('fieldset')(({ theme }) => ({
  minWidth: 0,
  margin: 0,
  padding: '0.75rem 1rem',
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
}));

export const StudioCourseGrid = styled(Box)(({ theme }) => ({
  display: 'grid',
  gap: 16,
  padding: 16,
  gridTemplateColumns: 'minmax(0, 1fr)',
  [theme.breakpoints.up('sm')]: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  [theme.breakpoints.up('lg')]: { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
  [theme.breakpoints.up('xl')]: { gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' },
}));

export const StudioCourseCard = styled(Box)<AsElement>(({ theme }) => ({
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  overflow: 'hidden',
  borderRadius: 14,
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: theme.palette.background.paper,
  transition: 'border-color 120ms ease',
  '&:hover': { borderColor: theme.borderStrong ?? theme.palette.divider },
  '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
}));

export const StudioCourseCover = styled(Box)(({ theme }) => ({
  position: 'relative',
  aspectRatio: '16 / 9',
  display: 'grid',
  placeItems: 'center',
  overflow: 'hidden',
  backgroundColor: theme.palette.action.hover,
  borderBottom: `1px solid ${theme.palette.divider}`,
  color: theme.palette.text.secondary,
  fontSize: '2rem',
  fontWeight: 600,
  '& > img': { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
  '& > .CourseCard-status': { position: 'absolute', top: 10, left: 10 },
}));

export const StudioCourseBody = styled(Box)({
  display: 'flex',
  flexDirection: 'column',
  flex: '1 1 auto',
  gap: 8,
  minWidth: 0,
  padding: '14px 16px 16px',
});

export const StudioCourseTitle = styled(Typography)<AsElement>(({ theme }) => ({
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
  fontSize: '0.9375rem',
  lineHeight: '1.375rem',
  fontWeight: 600,
  color: theme.palette.text.primary,
  '& a': { color: 'inherit', textDecoration: 'none' },
  '& a:hover': { textDecoration: 'underline' },
  '& a:focus-visible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: 2, borderRadius: 4 },
}));

export const StudioCourseFooter = styled(Box)({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  marginTop: 'auto',
  paddingTop: 8,
});

export const StudioNewCourseLink = styled(Box)<AsElement & { to?: string }>(({ theme }) => ({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 8,
  minHeight: 220,
  padding: 24,
  borderRadius: 12,
  border: `1px dashed ${theme.borderStrong ?? theme.palette.divider}`,
  color: theme.palette.text.secondary,
  fontSize: '0.8125rem',
  lineHeight: '1.125rem',
  textAlign: 'center',
  textDecoration: 'none',
  transition: 'background-color 120ms ease',
  '&:hover': { backgroundColor: theme.palette.action.hover },
  '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: 2 },
  '& > .NewCourseCard-icon': {
    display: 'grid',
    placeItems: 'center',
    width: 40,
    height: 40,
    borderRadius: 10,
    border: `1px solid ${theme.palette.divider}`,
    backgroundColor: theme.palette.background.paper,
    color: theme.palette.text.primary,
  },
  '& > .NewCourseCard-title': { color: theme.palette.text.primary, fontSize: '0.875rem', fontWeight: 600 },
  '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
}));

export type StatusTone = 'positive' | 'neutral' | 'warning' | 'negative' | 'info';

export const StatusPill = styled('span', {
  shouldForwardProp: (prop) => prop !== 'tone',
})<{ tone: StatusTone }>(({ theme, tone }) => {
  const base = {
    positive: theme.palette.success.main,
    neutral: theme.palette.text.disabled,
    warning: theme.palette.warning.main,
    negative: theme.palette.error.main,
    info: theme.palette.info.main,
  }[tone];
  const background = tone === 'neutral' ? theme.palette.background.paper : mix(toHex(theme.palette.background.paper), toHex(base), 0.12);
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 22,
    padding: '0 8px',
    borderRadius: 11,
    border: `1px solid ${tone === 'neutral' ? theme.palette.divider : 'transparent'}`,
    backgroundColor: background,
    color: tone === 'neutral' ? theme.palette.text.primary : accentOnSurface(base, background, 4.5),
    fontSize: '0.75rem',
    fontWeight: 500,
    lineHeight: '1rem',
    whiteSpace: 'nowrap',
    verticalAlign: 'middle',
    '&::before': {
      content: '""',
      width: 6,
      height: 6,
      flex: 'none',
      borderRadius: '50%',
      backgroundColor: base,
    },
  };
});
export const ProductsTableFrame = styled(Box)(({ theme }) => ({
  '& table': { tableLayout: 'fixed', width: '100%' },
  '& .MuiTableCell-head': { color: theme.palette.text.secondary, fontSize: '0.75rem', fontWeight: 500, whiteSpace: 'nowrap' },
  '& .ProductsTable-select': { width: 52 },
  '& .ProductsTable-type': { width: 132 },
  '& .ProductsTable-price': { width: 128 },
  '& .ProductsTable-sales': { width: 150 },
  '& .ProductsTable-status': { width: 136 },
  '& .ProductsTable-actions': { width: 56 },
  '& .ProductsTable-narrow, & .ProductsTable-givesNarrow': { display: 'none' },
  '& .ProductsTable-notice > td': { paddingTop: 0 },
  [theme.breakpoints.down('lg')]: {
    '& .ProductsTable-lg': { display: 'none' },
    '& .ProductsTable-givesNarrow': { display: 'inline-block', marginTop: 4 },
  },
  [theme.breakpoints.down('md')]: {
    '& .ProductsTable-md': { display: 'none' },
    '& .ProductsTable-narrow': { display: 'block' },
  },
  [theme.breakpoints.down('sm')]: {
    '& .MuiTableCell-root': { paddingLeft: 8, paddingRight: 8 },
    '& .ProductsTable-select': { width: 44 },
    '& .ProductsTable-actions': { width: 48 },
  },
}));
export const ProductsTableProduct = styled('div')({ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 });
export const ProductsTableText = styled('div')({ minWidth: 0, flex: 1 });
export const OfferTagList = styled('div')({ display: 'flex', flexWrap: 'wrap', gap: 4, minWidth: 0 });
export const OfferTag = styled('span', { shouldForwardProp: (prop) => prop !== 'warning' })<{ warning?: boolean }>(({ theme, warning }) => ({
  ...ellipsis,
  display: 'inline-block',
  maxWidth: '100%',
  height: 22,
  padding: '0 8px',
  borderRadius: 6,
  border: `1px solid ${warning ? theme.palette.warning.main : theme.palette.divider}`,
  color: warning ? (theme.palette.mode === 'light' ? theme.palette.warning.dark : theme.palette.warning.light) : theme.palette.text.secondary,
  fontSize: '0.75rem',
  fontWeight: 500,
  lineHeight: '20px',
}));
export const OfferMutedText = styled(Typography)<AsElement>(({ theme }) => ({ color: theme.palette.text.secondary, fontSize: '0.75rem' }));
export const SalesListBody = styled('div')({
  minWidth: 0,
  '& .MuiDataGrid-root.MuiDataGrid-root, & .SalesList-flush.SalesList-flush': { border: 0, borderRadius: 0 },
  '& > .SalesList-inset': { padding: '12px 12px 0' },
});
export const SalesProductCell = styled('div')({ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, width: '100%' });
export const SalesProductText = styled('div')({ minWidth: 0, flex: 1 });
export const SalesProductType = styled('span')(({ theme }) => ({ ...theme.typography.caption, ...ellipsis, display: 'block', color: theme.palette.text.secondary }));
export const SalesCardLine = styled('div')({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, minWidth: 0 });
export const SalesCardSummary = styled('span')({ ...ellipsis, minWidth: 0, flex: 1 });
export const SalesCardMember = styled(SalesCardControl)({ minWidth: 0, '& > span': { whiteSpace: 'nowrap', overflowWrap: 'normal' } });

export const InitialsAvatar = styled('span', {
  shouldForwardProp: (prop) => prop !== 'seed' && prop !== 'large',
})<{ seed: string; large?: boolean }>(({ seed, large }) => {
  const gradient = studioAvatarGradient(seed);
  return {
    display: 'inline-grid',
    placeItems: 'center',
    flex: 'none',
    width: large === true ? 48 : 24,
    height: large === true ? 48 : 24,
    borderRadius: '50%',
    backgroundColor: gradient.from,
    backgroundImage: `linear-gradient(135deg, ${gradient.from}, ${gradient.to})`,
    color: gradient.ink,
    fontSize: large === true ? '1rem' : '0.6875rem',
    fontWeight: 600,
    lineHeight: 1,
    letterSpacing: '0.02em',
    verticalAlign: 'middle',
  };
});

export const MemberIdentity = styled(Box)({
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  minWidth: 0,
  '& > .MemberIdentity-text': { display: 'flex', flexDirection: 'column', minWidth: 0 },
});

export const ProductChipRow = styled(Box)(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  minWidth: 0,
  flexWrap: 'nowrap',
  overflow: 'hidden',
  [theme.breakpoints.down('md')]: { overflowX: 'auto', scrollbarWidth: 'none' },
  [theme.breakpoints.down('sm')]: { flexWrap: 'wrap', overflowX: 'visible' },
}));

export const ProductChip = styled('span')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  flex: 'none',
  maxWidth: 180,
  height: 24,
  padding: '0 8px 0 3px',
  borderRadius: 6,
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: theme.palette.background.paper,
  color: theme.palette.text.primary,
  fontSize: '0.75rem',
  lineHeight: 1,
  '& > .ProductChip-cover': {
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
    width: 18,
    height: 18,
    overflow: 'hidden',
    borderRadius: 4,
    backgroundColor: theme.palette.action.hover,
    color: theme.palette.text.secondary,
    fontSize: '0.625rem',
    fontWeight: 600,
  },
  '& > .ProductChip-cover > img': { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
  '& > .ProductChip-label': { ...ellipsis, minWidth: 0 },
  '&.ProductChip-overflow': { padding: '0 8px', color: theme.palette.text.secondary, fontWeight: 500 },
  [theme.breakpoints.down('sm')]: {
    maxWidth: '100%',
    height: 'auto',
    minHeight: 24,
    lineHeight: '1rem',
    '& > .ProductChip-label': { whiteSpace: 'normal', overflowWrap: 'anywhere' },
  },
}));

export const MembersTableFrame = styled(Box)(({ theme }) => ({
  '& .MembersTable-narrow': { display: 'none' },
  [theme.breakpoints.down('md')]: {
    '& .MembersTable-wide': { display: 'none' },
    '& .MembersTable-narrow': { display: 'flex', marginTop: 6, minWidth: 0, overflow: 'hidden' },
    '& table': { tableLayout: 'fixed', width: '100%' },
    '& .MembersTable-status': { width: 112 },
    '& .MembersTable-actions': { width: 52 },
  },
  [theme.breakpoints.down('sm')]: {
    '&.MembersTable-stacked': {
      '& .MuiTableCell-root': { paddingLeft: 8, paddingRight: 8 },
      '& .MuiTableCell-root.MembersTable-select': { width: 44, paddingLeft: 12, paddingRight: 8 },
      '& .MembersTable-actions': { width: 48 },
      '& .MembersTable-narrow': { flexWrap: 'wrap', gap: 6 },
      '& .MemberIdentity-text > .MuiTypography-root': { whiteSpace: 'normal', overflowWrap: 'anywhere' },
    },
  },
  '& .MuiTableCell-head': { color: theme.palette.text.secondary, fontSize: '0.75rem', fontWeight: 500 },
}));

export const GrantsTableFrame = styled(TableContainer)(({ theme }) => ({
  [theme.breakpoints.down('sm')]: {
    '& .MuiTable-root, & .MuiTableBody-root': { display: 'block' },
    '& .MuiTableHead-root': { display: 'none' },
    '& .MuiTableRow-root': { display: 'flex', flexDirection: 'column', padding: '0.5rem 0' },
    '& .MuiTableRow-root + .MuiTableRow-root': { borderTop: `1px solid ${theme.palette.divider}` },
    '& .MuiTableCell-root': {
      display: 'flex',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      height: 'auto',
      padding: '0.25rem 0',
      borderBottom: 0,
      overflowWrap: 'anywhere',
    },
    '& .MuiTableCell-root[data-label]::before': { content: 'attr(data-label)', flex: 'none', color: theme.palette.text.secondary, fontSize: '0.75rem' },
    '& .GrantsTable-product': { justifyContent: 'flex-start', fontWeight: 500 },
    '& .GrantsTable-actions': { justifyContent: 'flex-end' },
  },
}));

export const DetailTitle = styled('span')({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 14,
  minWidth: 0,
  maxWidth: '100%',
  verticalAlign: 'middle',
  '& > .DetailTitle-text': { minWidth: 0, overflowWrap: 'anywhere' },
});

export const DetailThumb = styled('span')(({ theme }) => ({
  display: 'inline-grid',
  placeItems: 'center',
  flex: 'none',
  width: 64,
  height: 36,
  overflow: 'hidden',
  borderRadius: 6,
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: theme.palette.action.hover,
  color: theme.palette.text.secondary,
  fontSize: '0.875rem',
  fontWeight: 600,
  '& > img': { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
}));

export const DetailMeta = styled('span')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  columnGap: 8,
  rowGap: 4,
  marginTop: 4,
  color: theme.palette.text.secondary,
  fontSize: '0.8125rem',
  lineHeight: '1.25rem',
  overflowWrap: 'anywhere',
  '& > .DetailMeta-separator': { color: theme.palette.text.disabled },
}));

export const RailCard = styled(Box)<AsElement>(({ theme }) => ({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: 16,
  borderRadius: 14,
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: theme.palette.background.paper,
  '& > .RailCard-header': { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  '& > .RailCard-header > h2': { margin: 0, fontSize: '0.875rem', fontWeight: 600, color: theme.palette.text.primary },
}));

export const RailFact = styled(Box)<AsElement>(({ theme }) => ({
  display: 'flex',
  justifyContent: 'space-between',
  gap: 12,
  margin: 0,
  fontSize: '0.8125rem',
  lineHeight: '1.25rem',
  '& > dt': { color: theme.palette.text.secondary },
  '& > dd': { margin: 0, color: theme.palette.text.primary, textAlign: 'right' },
}));

export const SegmentedTabs = styled(Tabs)(({ theme }) => ({
  display: 'inline-flex',
  alignSelf: 'flex-start',
  maxWidth: '100%',
  minHeight: 0,
  padding: 3,
  borderRadius: 10,
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: theme.palette.action.hover,
  '& .MuiTabs-indicator': { display: 'none' },
  '& .MuiTabs-flexContainer': { gap: 2 },
  '& .MuiTab-root': {
    minHeight: 32,
    minWidth: 0,
    maxWidth: '18rem',
    padding: '0 12px',
    borderRadius: 7,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    display: 'block',
    lineHeight: '32px',
    color: theme.palette.text.secondary,
  },
  '& .MuiTab-root.Mui-selected': {
    color: theme.palette.text.primary,
    backgroundColor: theme.palette.background.paper,
    boxShadow: `0 1px 2px ${alpha(theme.palette.common.black, 0.12)}`,
  },
  [theme.breakpoints.down('sm')]: {
    '& .MuiTabs-list': { flexWrap: 'wrap' },
    '& .MuiTab-root': { maxWidth: '100%', padding: '6px 12px', lineHeight: '1.25rem', whiteSpace: 'normal', textAlign: 'start' },
  },
}));

export const IntegrationColumns = styled(Box)(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: 20,
  alignItems: 'start',
  [theme.breakpoints.up('lg')]: { gridTemplateColumns: 'minmax(0, 1fr) 380px' },
  '& > .IntegrationColumns-rail': { display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 },
}));

export const TransportList = styled(Box)(({ theme }) => ({
  backgroundColor: theme.palette.background.paper,
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: 14,
  overflow: 'hidden',
  '& > .TransportList-header': { padding: '14px 18px' },
  '& > .TransportList-header > h2': { margin: 0, fontSize: '0.9375rem', fontWeight: 600, lineHeight: '1.375rem' },
  '& > .TransportList-header > p': { margin: '2px 0 0', fontSize: '0.8125rem', lineHeight: '1.125rem', color: theme.palette.text.secondary },
}));

export const TransportRow = styled(Accordion)(({ theme }) => ({
  borderTop: `1px solid ${theme.palette.divider}`,
  borderRadius: 0,
  boxShadow: 'none',
  backgroundColor: 'transparent',
  backgroundImage: 'none',
  '&::before': { display: 'none' },
  '&.Mui-expanded': { margin: 0, backgroundColor: theme.palette.action.hover },
  '& > .MuiAccordion-heading': { margin: 0 },
  '& .MuiAccordionSummary-root': { minHeight: 66, padding: '0 18px' },
  '& .MuiAccordionSummary-root.Mui-expanded': { minHeight: 66 },
  '& .MuiAccordionSummary-content': {
    display: 'grid',
    gridTemplateColumns: '24px minmax(0, 1fr) auto',
    alignItems: 'center',
    columnGap: 12,
    margin: '12px 0',
    minWidth: 0,
  },
  '& .TransportRow-index': {
    display: 'grid',
    placeItems: 'center',
    width: 24,
    height: 24,
    borderRadius: '50%',
    border: `1px solid ${theme.borderStrong ?? theme.palette.divider}`,
    backgroundColor: 'transparent',
    fontSize: '0.75rem',
    fontWeight: 600,
    lineHeight: 1,
    color: theme.palette.text.secondary,
  },
  '& .TransportRow-text': { minWidth: 0 },
  '& .TransportRow-text > strong, & .TransportRow-text > span': {
    display: 'block',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  '& .TransportRow-text > strong': { fontSize: '0.875rem', fontWeight: 600, lineHeight: '1.25rem' },
  '& .TransportRow-text > span': { fontSize: '0.8125rem', lineHeight: '1.125rem', color: theme.palette.text.secondary },
  '& .TransportRow-pills': { display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' },
  '& > .MuiCollapse-root .MuiAccordionDetails-root': { padding: '4px 18px 18px 54px' },
  [theme.breakpoints.down('sm')]: {
    '& .MuiAccordionSummary-content': { gridTemplateColumns: '24px minmax(0, 1fr)', rowGap: 6 },
    '& .TransportRow-pills': { gridColumn: 2, justifyContent: 'flex-start' },
    '& > .MuiCollapse-root .MuiAccordionDetails-root': { padding: '0 16px 16px' },
  },
}));

export const TransportForm = styled('form')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: 16,
  [theme.breakpoints.up('sm')]: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  '& > .MuiAlert-root, & > .TransportForm-wide': { gridColumn: '1 / -1' },
  '& .MuiOutlinedInput-root': { backgroundColor: theme.palette.background.paper },
  '& > .TransportForm-footer': {
    gridColumn: '1 / -1',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  '& > .TransportForm-footer > p': { margin: 0, flex: '1 1 16rem', fontSize: '0.8125rem', color: theme.palette.text.secondary },
  '& > .TransportForm-footer > .TransportForm-actions': { display: 'flex', gap: 8, marginLeft: 'auto' },
}));

export const RouteList = styled('ul')(({ theme }) => ({
  margin: 0,
  padding: 0,
  listStyle: 'none',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  fontSize: '0.8125rem',
  '& > li': { display: 'flex', gap: 8 },
  '& > li::before': { content: '"–"', color: theme.palette.text.secondary },
}));

export const SettingsLayout = styled(Box)(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: 16,
  alignItems: 'start',
  [theme.breakpoints.up('lg')]: { gridTemplateColumns: '220px minmax(0, 1fr)', gap: 32 },
  '& > .SettingsLayout-content': { minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 },
  '& > .SettingsLayout-content > h2': { ...theme.typography.h2, margin: 0 },
}));

export const SettingsNavTabs = styled(Tabs)(({ theme }) => ({
  minHeight: 0,
  '& .MuiTabs-indicator': { display: 'none' },
  '& .MuiTabs-flexContainer': { gap: 4 },
  '& .MuiTab-root': {
    minHeight: 36,
    minWidth: 0,
    padding: '0 12px',
    gap: 10,
    borderRadius: 8,
    justifyContent: 'flex-start',
    whiteSpace: 'nowrap',
    color: theme.palette.text.secondary,
  },
  '& .MuiTab-root > .MuiTab-iconWrapper': { margin: 0, flex: 'none' },
  '& .MuiTab-root.Mui-selected': { color: theme.palette.text.primary, backgroundColor: theme.palette.action.selected },
  [theme.breakpoints.up('lg')]: {
    position: 'sticky',
    top: 16,
    '& .MuiTab-root': { maxWidth: 'none', width: '100%' },
    '& .MuiTab-root > span:not(.MuiTab-iconWrapper)': { overflow: 'hidden', textOverflow: 'ellipsis' },
  },
}));

export const RailNotice = styled(Alert)(({ theme }) => ({
  border: 0,
  borderRadius: 12,
  color: theme.palette.text.primary,
  backgroundColor: alpha(theme.palette.info.main, theme.palette.mode === 'dark' ? 0.16 : 0.08),
  '& .MuiAlert-message': { color: theme.palette.text.primary },
  '& .MuiAlert-icon': { color: theme.palette.text.secondary },
}));

export type KpiTone = 'revenue' | 'orders' | 'members' | 'subscriptions';

export const KpiTile = styled(StatTileButton)(({ theme }) => ({
  gap: 10,
  minHeight: '9rem',
  padding: '16px 18px',
  borderRadius: 14,
  '& .KpiTile-head': { display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 },
  '& .KpiTile-label': { color: theme.palette.text.secondary, fontSize: '0.8125rem', fontWeight: 500, lineHeight: '1.25rem' },
  '& .KpiTile-value': {
    display: 'flex',
    flexDirection: 'column',
    color: theme.palette.text.primary,
    fontFamily: SHADCN_FONT_DISPLAY,
    fontSize: '1.625rem',
    fontWeight: 600,
    lineHeight: '2rem',
    letterSpacing: '-0.02em',
    fontVariantNumeric: 'tabular-nums',
  },
  '& .KpiTile-value:has(> span + span)': { fontSize: '1.25rem', lineHeight: '1.625rem' },
  '& .KpiTile-caption': { marginTop: 'auto', color: theme.palette.text.secondary, fontSize: '0.75rem', lineHeight: '1rem' },
}));

export const KpiTileIcon = styled('span', {
  shouldForwardProp: (prop) => prop !== 'tone',
})<{ tone: KpiTone }>(({ theme, tone }) => {
  const base = {
    revenue: theme.emberCta?.main ?? theme.palette.warning.main,
    orders: theme.palette.info.main,
    members: theme.palette.success.main,
    subscriptions: theme.palette.warning.main,
  }[tone];
  return {
    display: 'inline-grid',
    placeItems: 'center',
    flex: 'none',
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: alpha(base, 0.12),
    color: tone === 'revenue' && theme.palette.mode === 'light' ? theme.emberCta?.active ?? base : base,
    '& > svg': { width: 16, height: 16, fill: 'currentColor' },
  };
});

export const CountPillLink = styled(Box)<AsElement & { to?: string }>(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  minHeight: 34,
  padding: '0 10px 0 12px',
  borderRadius: 8,
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: theme.palette.background.paper,
  color: theme.palette.text.primary,
  fontSize: '0.875rem',
  textDecoration: 'none',
  transition: 'border-color 120ms ease',
  '&:hover': { borderColor: theme.palette.text.primary },
  '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: 2 },
  '& > .CountPill-value': { fontFamily: SHADCN_FONT_DISPLAY, fontSize: '0.9375rem', fontWeight: 600, lineHeight: 1, fontVariantNumeric: 'tabular-nums' },
  '& > svg': { width: 16, height: 16, fill: theme.palette.text.secondary },
  '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
}));

export const DashboardCard = styled(Box)<AsElement>(({ theme }) => ({
  minWidth: 0,
  overflow: 'hidden',
  borderRadius: 14,
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: theme.palette.background.paper,
  '& > .DashboardCard-header': {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    minHeight: 52,
    padding: '10px 18px',
    borderBottom: `1px solid ${theme.palette.divider}`,
  },
  '& > .DashboardCard-header h2': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 10,
    margin: 0,
    color: theme.palette.text.primary,
    fontSize: '0.9375rem',
    fontWeight: 600,
    lineHeight: '1.375rem',
  },
  '& .DashboardCard-count': {
    display: 'inline-grid',
    placeItems: 'center',
    minWidth: 20,
    height: 20,
    padding: '0 6px',
    borderRadius: 10,
    backgroundColor: theme.palette.action.selected,
    color: theme.palette.text.secondary,
    fontSize: '0.75rem',
    fontWeight: 600,
  },
  '& > .DashboardCard-body': { display: 'flex', flexDirection: 'column', gap: 10, padding: 18 },
  '& > .DashboardCard-text': {
    margin: 0,
    padding: '14px 18px 18px',
    color: theme.palette.text.secondary,
    fontSize: '0.8125rem',
    lineHeight: '1.25rem',
  },
  '& > .DashboardCard-text > a': { display: 'inline-block', marginTop: 2, color: theme.palette.text.primary, fontWeight: 500 },
}));

export const DashboardCardLink = styled(Box)<AsElement & { to?: string }>(({ theme }) => ({
  color: linkInk(theme),
  fontSize: '0.8125rem',
  fontWeight: 500,
  textDecoration: 'underline',
  textUnderlineOffset: 3,
  whiteSpace: 'nowrap',
  '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: 2 },
}));

export const QueueList = styled('ul')(({ theme }) => ({
  margin: 0,
  padding: 0,
  listStyle: 'none',
  '& > li': { borderBottom: `1px solid ${theme.palette.divider}` },
  '& > li:last-of-type': { borderBottom: 'none' },
  '& .QueueList-extra': {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    padding: '0 18px 12px 66px',
    color: theme.palette.text.secondary,
    fontSize: '0.75rem',
    [theme.breakpoints.down('sm')]: { paddingLeft: 18 },
  },
}));

export const QueueRowLink = styled(Box)<AsElement & { to?: string }>(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: '34px minmax(0, 1fr) auto 16px',
  alignItems: 'center',
  columnGap: 14,
  minHeight: 60,
  padding: '10px 18px',
  color: theme.palette.text.primary,
  textDecoration: 'none',
  transition: 'background-color 120ms ease',
  '&:hover': { backgroundColor: theme.palette.action.hover },
  '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: -2 },
  '& > .QueueRow-icon': {
    display: 'grid',
    placeItems: 'center',
    width: 34,
    height: 34,
    borderRadius: 9,
    border: `1px solid ${theme.palette.divider}`,
    backgroundColor: theme.palette.action.hover,
    color: theme.palette.text.secondary,
  },
  '& > .QueueRow-icon > svg, & > svg': { width: 16, height: 16, fill: 'currentColor' },
  '& > .QueueRow-text': { display: 'flex', flexDirection: 'column', minWidth: 0 },
  '& .QueueRow-title': { fontSize: '0.875rem', fontWeight: 600, lineHeight: '1.25rem' },
  '& .QueueRow-hint': { marginTop: 2, color: theme.palette.text.secondary, fontSize: '0.8125rem', lineHeight: '1.125rem' },
  '& > .QueueRow-count': {
    fontFamily: SHADCN_FONT_DISPLAY,
    fontSize: '1.25rem',
    fontWeight: 600,
    lineHeight: '1.5rem',
    minWidth: 40,
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'right',
  },
  '& > svg': { color: theme.palette.text.secondary },
  [theme.breakpoints.down('sm')]: { gridTemplateColumns: 'minmax(0, 1fr) auto 16px', '& > .QueueRow-icon': { display: 'none' } },
  '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
}));

export const QuickActionLink = styled(Box)<AsElement & { to?: string }>(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  minHeight: 54,
  padding: '0 14px',
  borderRadius: 10,
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: theme.palette.background.paper,
  color: theme.palette.text.primary,
  fontSize: '0.875rem',
  fontWeight: 500,
  textDecoration: 'none',
  transition: 'border-color 120ms ease',
  '&:hover': { borderColor: theme.palette.text.primary },
  '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: 2 },
  '& > .QuickAction-icon': {
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
    width: 30,
    height: 30,
    borderRadius: 8,
    border: `1px solid ${theme.palette.divider}`,
    backgroundColor: theme.palette.action.hover,
    color: theme.palette.text.primary,
  },
  '& > .QuickAction-icon > svg': { width: 16, height: 16, fill: 'currentColor' },
  '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
}));

export const RecentMemberLink = styled(Box)<AsElement & { to?: string }>(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  minHeight: 58,
  padding: '10px 18px',
  borderBottom: `1px solid ${theme.palette.divider}`,
  color: theme.palette.text.primary,
  textDecoration: 'none',
  '&:last-of-type': { borderBottom: 'none' },
  '&:hover': { backgroundColor: theme.palette.action.hover },
  '&:focus-visible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: -2 },
  '& > .RecentMember-text': { display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 },
  '& .RecentMember-name': { ...ellipsis, fontSize: '0.875rem', fontWeight: 600, lineHeight: '1.25rem' },
  '& .RecentMember-detail': { ...ellipsis, color: theme.palette.text.secondary, fontSize: '0.8125rem', lineHeight: '1.125rem' },
  '& > .RecentMember-time': { flex: 'none', color: theme.palette.text.secondary, fontSize: '0.8125rem', whiteSpace: 'nowrap' },
}));

export const StudioTableFrame = styled(Box)(({ theme }) => ({
  minWidth: 0,
  '& table': { width: '100%', borderCollapse: 'collapse' },
  '& th': {
    height: 40,
    padding: '0 10px',
    borderBottom: `1px solid ${theme.palette.divider}`,
    backgroundColor: theme.palette.action.hover,
    color: theme.palette.text.secondary,
    fontSize: '0.75rem',
    fontWeight: 500,
    lineHeight: '1rem',
    textAlign: 'left',
    whiteSpace: 'nowrap',
  },
  '& td': {
    height: 52,
    padding: '6px 10px',
    borderBottom: `1px solid ${theme.palette.divider}`,
    color: theme.palette.text.primary,
    fontSize: '0.875rem',
    verticalAlign: 'middle',
  },
  '& tbody tr:last-of-type td': { borderBottom: 'none' },
  '& .StudioTable-numeric': { textAlign: 'right', fontFamily: theme.numericFontFamily, fontVariantNumeric: 'tabular-nums' },
  '& .StudioTable-muted': { color: theme.palette.text.secondary, fontSize: '0.8125rem', whiteSpace: 'nowrap' },
  '& .StudioTable-actions': { width: 52, textAlign: 'right' },
  '& .StudioTable-narrow': { display: 'none' },
  [theme.breakpoints.down('md')]: {
    '& table': { tableLayout: 'fixed' },
    '& .StudioTable-wide': { display: 'none' },
    '& .StudioTable-narrow': { display: 'flex', flexWrap: 'wrap', columnGap: 8, rowGap: 4, marginTop: 4, minWidth: 0 },
  },
}));

export const SpaceIdentity = styled(Box, { shouldForwardProp: (prop) => prop !== 'seed' })<{ seed: string }>(({ theme, seed }) => {
  const gradient = studioAvatarGradient(seed);
  return {
    display: 'flex',
    alignItems: 'center',
    gap: 12,
    minWidth: 0,
    '& > .SpaceIdentity-cover': {
      display: 'grid',
      placeItems: 'center',
      flex: 'none',
      width: 40,
      height: 40,
      overflow: 'hidden',
      borderRadius: 8,
      backgroundColor: gradient.from,
      backgroundImage: `linear-gradient(135deg, ${gradient.from}, ${gradient.to})`,
      color: gradient.ink,
      fontSize: '0.875rem',
      fontWeight: 600,
    },
    '& > .SpaceIdentity-cover > img': { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
    '& > .SpaceIdentity-text': { display: 'flex', flexDirection: 'column', minWidth: 0 },
    '& .SpaceIdentity-name': {
      ...ellipsis,
      color: theme.palette.text.primary,
      fontSize: '0.875rem',
      fontWeight: 500,
      lineHeight: '1.25rem',
      textDecoration: 'none',
    },
    '& .SpaceIdentity-name:hover': { textDecoration: 'underline' },
    '& .SpaceIdentity-name:focus-visible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: 2 },
    '& .SpaceIdentity-access': { ...ellipsis, color: theme.palette.text.secondary, fontSize: '0.8125rem', lineHeight: '1.125rem' },
  };
});


export const ModerationItem = styled(Box)(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  minWidth: 0,
  '& > .ModerationItem-icon': {
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
    width: 28,
    height: 28,
    borderRadius: '50%',
    border: `1px solid ${theme.palette.divider}`,
    backgroundColor: theme.palette.action.hover,
    color: theme.palette.mode === 'dark' ? theme.palette.warning.light : theme.palette.warning.dark,
  },
  '& > .ModerationItem-icon > svg': { width: 14, height: 14, fill: 'none' },
  '& > .ModerationItem-text': { display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 },
  '& .ModerationItem-reason': { ...ellipsis, color: theme.palette.text.primary, fontSize: '0.875rem', fontWeight: 600 },
  '& .ModerationItem-where': { ...ellipsis, color: theme.palette.text.secondary, fontSize: '0.8125rem' },
  '& > .ModerationItem-time': { flex: 'none', color: theme.palette.text.secondary, fontSize: '0.8125rem', whiteSpace: 'nowrap' },
}));

export const ContactIdentity = styled(Box)(({ theme }) => ({
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  '& .ContactIdentity-name': {
    ...ellipsis,
    color: theme.palette.text.primary,
    fontSize: '0.875rem',
    fontWeight: 600,
    lineHeight: '1.25rem',
    textDecoration: 'none',
  },
  '& a.ContactIdentity-name:hover': { textDecoration: 'underline' },
  '& .ContactIdentity-name:focus-visible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: 2 },
  '& .ContactIdentity-detail': {
    ...ellipsis,
    color: theme.palette.text.secondary,
    fontSize: '0.8125rem',
    lineHeight: '1.125rem',
  },
  '& .ContactIdentity-detail > a': { color: theme.palette.text.primary, textUnderlineOffset: 2 },
}));

export const ListNameChip = styled('span')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  maxWidth: 160,
  height: 28,
  padding: '0 8px 0 2px',
  borderRadius: 8,
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: theme.palette.action.hover,
  color: theme.palette.text.primary,
  fontSize: '0.75rem',
  fontWeight: 400,
  lineHeight: '1.25rem',
  '& > span': { ...ellipsis, minWidth: 0 },
}));

const studioProgressInk = (theme: Theme): string => (theme.palette.mode === 'dark' ? SHADCN_DARK.ember : SHADCN_LIGHT.emberActive);

export const SetupBanner = styled(Box)<AsElement>(({ theme }) => ({
  minWidth: 0,
  borderRadius: 12,
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: theme.palette.background.paper,
  '& > .SetupBanner-row': { display: 'flex', alignItems: 'center', gap: 14, minHeight: 58, padding: '10px 18px' },
  '& .SetupBanner-text': { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0 },
  '& .SetupBanner-title': { margin: 0, color: theme.palette.text.primary, fontSize: '0.875rem', fontWeight: 600, lineHeight: '1.25rem' },
  '& .SetupBanner-next': { margin: 0, color: theme.palette.text.secondary, fontSize: '0.8125rem', lineHeight: '1.125rem' },
  '& .SetupBanner-toggle': { flex: 'none', color: theme.palette.text.secondary, fontWeight: 500 },
  '& .SetupBanner-toggle svg': { width: 16, height: 16, fill: 'currentColor' },
  '& > .SetupBanner-list': { display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 18px 16px', borderTop: `1px solid ${theme.palette.divider}` },
}));

export const SetupRing = styled('span')(({ theme }) => ({
  position: 'relative',
  display: 'inline-grid',
  placeItems: 'center',
  flex: 'none',
  width: 36,
  height: 36,
  '& > svg': { position: 'absolute', inset: 0, width: 36, height: 36, transform: 'rotate(-90deg)' },
  '& .SetupRing-track': { fill: 'none', stroke: theme.palette.divider, strokeWidth: 3 },
  '& .SetupRing-value': { fill: 'none', stroke: studioProgressInk(theme), strokeWidth: 3, strokeLinecap: 'round' },
  '& > .SetupRing-label': {
    position: 'relative',
    color: theme.palette.text.primary,
    fontFamily: theme.numericFontFamily,
    fontSize: '0.625rem',
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums',
  },
}));

export const StudioProgress = styled(LinearProgress)(({ theme }) => ({
  height: 6,
  borderRadius: 999,
  backgroundColor: theme.palette.action.selected,
  '& .MuiLinearProgress-bar': { borderRadius: 999, backgroundColor: studioProgressInk(theme) },
}));

export const GettingStartedSteps = styled('ul')(({ theme }) => ({
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  margin: 0,
  padding: 0,
  listStyle: 'none',
  '& .GettingStarted-step': {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    width: '100%',
    minHeight: 34,
    padding: '0 6px',
    border: 0,
    borderRadius: 8,
    background: 'none',
    color: theme.palette.text.primary,
    font: 'inherit',
    fontSize: '0.875rem',
    textAlign: 'left',
    cursor: 'pointer',
  },
  '& .GettingStarted-step:hover': { backgroundColor: theme.palette.action.hover },
  '& .GettingStarted-step:focus-visible': { outline: `2px solid ${theme.focusRing ?? theme.palette.primary.main}`, outlineOffset: 0 },
  '& .GettingStarted-mark': {
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
    width: 18,
    height: 18,
    borderRadius: '50%',
    border: `1px solid ${theme.palette.divider}`,
    backgroundColor: theme.palette.background.default,
  },
  '& .GettingStarted-mark > svg': { width: 12, height: 12, fill: theme.palette.success.main },
  '& .GettingStarted-mark[data-done="true"]': { borderColor: 'transparent', backgroundColor: alpha(theme.palette.success.main, 0.12) },
}));

export const ImportOrderHint = styled('p')(({ theme }) => ({
  margin: 0,
  color: theme.palette.text.secondary,
  fontSize: '0.8125rem',
  lineHeight: '1.25rem',
}));

export const SectionCardHeader = styled(Box)(({ theme }) => theme.surface === 'studio' ? {
  marginInline: '-1.125rem', marginTop: '-1.125rem', padding: '0.875rem 1.125rem',
  borderBottom: `1px solid ${theme.palette.divider}`,
  '& h2': { fontFamily: theme.typography.fontFamily, fontSize: '0.9375rem', fontWeight: 600, lineHeight: '1.375rem' },
} : {});

export const ProgrammeModuleCard = styled(ReorderCard)(({ theme }) => ({
  marginBlock: 0, padding: 0, border: 0, boxShadow: 'none',
  '& a': { fontSize: '0.8125rem', lineHeight: '1.125rem', color: theme.palette.text.secondary },
  '& > .MuiStack-root a': { color: theme.palette.text.primary, fontSize: '0.875rem', lineHeight: '1.25rem', fontWeight: 600 },
}));

export const ProgrammeChapterTitle = styled(Typography)({
  fontSize: '0.875rem', lineHeight: '1.25rem', fontWeight: 500,
});

export const DomainHost = styled(Typography)({
  fontFamily: SIGNAL_FONT_MONO, fontSize: '0.8125rem', fontWeight: 600, lineHeight: '1.25rem',
});
