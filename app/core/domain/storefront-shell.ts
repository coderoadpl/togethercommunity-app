import { DEFAULT_LANGUAGE, type Language } from './language.js';
import { storefrontImageSource } from './storefront-image.js';
import { accentColorSchema, type TenantSettings, type TenantSocialLink } from './tenant.js';

export const STOREFRONT_DEFAULT_ACCENT = { light: '#4f46e5', dark: '#a5b4fc' } as const;

export interface StorefrontShell {
  name: string;
  language: Language;
  logo: { light: string; dark: string } | null;
  faviconPath: string | null;
  accent: { light: string; dark: string };
  termsUrl: string | null;
  privacyUrl: string | null;
  supportUrl: string | null;
  socialLinks: TenantSocialLink[];
}

const parsedUrl = (value: string, base?: string): URL | null => {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
};

const hostWithOptionalPort = /^(?:[A-Za-z0-9._-]+|\[[A-Fa-f0-9:.]+\])(?::[0-9]+)?$/u;

const requestAddress = (host: string): URL | null =>
  hostWithOptionalPort.test(host) ? parsedUrl(`https://${host}`) : null;

const effectivePort = (url: URL): string => url.port || (url.protocol === 'http:' ? '80' : '443');

export const sameHostAssetPath = (value: string | null | undefined, host: string): string | null => {
  if (value === null || value === undefined) return null;
  const address = requestAddress(host);
  if (address === null) return null;
  const url = parsedUrl(value, address.href);
  if (url === null || !['http:', 'https:'].includes(url.protocol)) return null;
  if (url.hostname !== address.hostname || effectivePort(url) !== effectivePort(address)) return null;
  const path = `${url.pathname}${url.search}`;
  return /^\/(?![/\\])/u.test(path) ? path : null;
};

export const webAddress = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const url = parsedUrl(value);
  return url !== null && ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
};

const accentOr = (value: string | null | undefined, fallback: string): string => {
  const parsed = accentColorSchema.safeParse(value);
  return parsed.success ? parsed.data : fallback;
};

export const storefrontAccent = (settings: Pick<TenantSettings, 'accentColor' | 'accentLight'> | null): StorefrontShell['accent'] => {
  const dark = accentOr(settings?.accentColor, STOREFRONT_DEFAULT_ACCENT.dark);
  const light = accentOr(settings?.accentLight, accentOr(settings?.accentColor, STOREFRONT_DEFAULT_ACCENT.light));
  return { light, dark };
};

export const storefrontShell = (input: { name: string; settings: TenantSettings | null; host: string }): StorefrontShell => {
  const { settings, host } = input;
  const light = storefrontImageSource({ kind: 'logo' }, sameHostAssetPath(settings?.logoUrl, host));
  const dark = storefrontImageSource({ kind: 'logo_dark' }, sameHostAssetPath(settings?.logoDarkUrl, host));
  const logo = light ?? dark;
  return {
    name: input.name,
    language: settings?.defaultLanguage ?? DEFAULT_LANGUAGE,
    logo: logo === null ? null : { light: logo, dark: dark ?? logo },
    faviconPath: storefrontImageSource({ kind: 'favicon' }, sameHostAssetPath(settings?.faviconUrl, host)),
    accent: storefrontAccent(settings),
    termsUrl: webAddress(settings?.termsUrl),
    privacyUrl: webAddress(settings?.privacyUrl),
    supportUrl: webAddress(settings?.supportUrl),
    socialLinks: (settings?.socialLinks ?? []).flatMap((link) => {
      const url = webAddress(link.url);
      return url === null ? [] : [{ label: link.label, url }];
    }),
  };
};

export const storefrontBrandStylesheet = (accent: StorefrontShell['accent']): string => {
  const light = accentOr(accent.light, STOREFRONT_DEFAULT_ACCENT.light);
  const dark = accentOr(accent.dark, STOREFRONT_DEFAULT_ACCENT.dark);
  return [
    ':root {',
    `  --brand-accent: ${light};`,
    `  --brand-accent-light-scheme: ${light};`,
    `  --brand-accent-dark-scheme: ${dark};`,
    '}',
    '@media (prefers-color-scheme: dark) {',
    `  :root { --brand-accent: ${dark}; }`,
    '}',
    '',
  ].join('\n');
};
