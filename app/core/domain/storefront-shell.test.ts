import { describe, expect, it } from 'vitest';

import { sameHostAssetPath, STOREFRONT_DEFAULT_ACCENT, storefrontAccent, storefrontBrandStylesheet, storefrontShell } from './storefront-shell.js';
import { tenantSettingsSchema, type TenantSettings } from './tenant.js';

const host = 'shop.example.net';
const settings = (overrides: Partial<TenantSettings> = {}): TenantSettings => ({
  ...tenantSettingsSchema.parse({ name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null }),
  ...overrides,
});

describe('storefront shell', () => {
  it.each([
    ['/api/public/assets/logo/a.png', '/api/public/assets/logo/a.png'],
    ['/api/public/assets/logo/a.png?v=2', '/api/public/assets/logo/a.png?v=2'],
    [`https://${host}/api/public/assets/logo/a.png`, '/api/public/assets/logo/a.png'],
    ['//cdn.example.org/a.png', null],
    ['https://cdn.example.org/a.png', null],
    [`https://${host}.example.org/a.png`, null],
    ['javascript:alert(1)', null],
    ['data:image/png;base64,AAAA', null],
    ['/\\cdn.example.org/a.png', null],
    [`https://${host}//cdn.example.org/a.png`, null],
    ['/.//cdn.example.org/a.png', null],
    ['/%2e//cdn.example.org/a.png', null],
    ['/logo/..//cdn.example.org/a.png', null],
    ['/.\\\\cdn.example.org/a.png', null],
    ['/.\\/cdn.example.org/a.png', null],
    [`https://${host}/\\cdn.example.org/a.png`, null],
    [`https://${host}/\t/\n/cdn.example.org/a.png`, null],
    ['/\t/cdn.example.org/a.png', null],
    ['/logo//a.png', '/logo//a.png'],
    [null, null],
  ])('keeps only same-host assets: %s', (value, expected) => {
    expect(sameHostAssetPath(value, host)).toBe(expected);
  });

  it('keeps a port that is part of the host', () => {
    expect(sameHostAssetPath('/logo.png', 'acme.localhost:48730')).toBe('/logo.png');
    expect(sameHostAssetPath('http://acme.localhost:48731/logo.png', 'acme.localhost:48730')).toBeNull();
  });

  const assetsWith = (value: string, requestHost: string) => {
    const { logo, faviconPath } = storefrontShell({ name: 'Acme', host: requestHost, settings: settings({ logoUrl: value, faviconUrl: value }) });
    return { logo: logo?.light ?? null, favicon: faviconPath };
  };
  const foreignAddresses = [
    'https://cdn.example.org/a', '//cdn.example.org/a', `https://${host}.example.org/a`, `https://${host}//cdn.example.org/a`,
    '/\\cdn.example.org/a', '/.\\\\cdn.example.org/a', `ftp://${host}/a`, 'javascript:alert(1)', 'data:image/png;base64,AAAA',
  ];

  it.each<{ requestHosts: string[]; kept: string[]; dropped: string[] }>([
    {
      requestHosts: [host, 'SHOP.example.net', `${host}:443`, 'SHOP.Example.Net:443'],
      kept: ['/a', `https://${host}/a`, `https://${host}:443/a`, `//${host}/a`, `//${host}:443/a`, `http://${host}:443/a`, 'https://SHOP.example.net/a'],
      dropped: [
        `http://${host}/a`, `http://${host}:80/a`, `https://${host}:80/a`, `//${host}:80/a`,
        ...['8443', '9443'].flatMap((port) => [`https://${host}:${port}/a`, `http://${host}:${port}/a`, `//${host}:${port}/a`]),
      ],
    },
    {
      requestHosts: [`${host}:8443`, 'SHOP.example.net:8443'],
      kept: ['/a', `https://${host}:8443/a`, `http://${host}:8443/a`, `//${host}:8443/a`, 'https://SHOP.example.net:8443/a'],
      dropped: [
        `https://${host}/a`, `http://${host}/a`, `//${host}/a`,
        ...['80', '443', '9443'].flatMap((port) => [`https://${host}:${port}/a`, `http://${host}:${port}/a`, `//${host}:${port}/a`]),
      ],
    },
  ])('compares the host name and the effective port with the request hosts $requestHosts', ({ requestHosts, kept, dropped }) => {
    for (const requestHost of requestHosts) {
      for (const value of kept) expect(assetsWith(value, requestHost), `${value} on ${requestHost}`).toEqual({ logo: '/a', favicon: '/a' });
      for (const value of [...dropped, ...foreignAddresses]) expect(assetsWith(value, requestHost), `${value} on ${requestHost}`).toEqual({ logo: null, favicon: null });
    }
  });

  it('keeps a path on an IPv6 request host', () => {
    expect(sameHostAssetPath('/a', '[::1]:48730')).toBe('/a');
  });

  it.each([
    '', `@${host}`, `user@${host}`, `${host}/`, `${host}/path`, `${host}/p/..`, `${host}\\`, `${host}?query`, `${host}#`,
    ` ${host}`, `${host}:`, `${host}:port`, '%73hop.example.net',
  ])('keeps no asset for the malformed request host "%s"', (requestHost) => {
    for (const value of ['/a', `https://${host}/a`]) expect(assetsWith(value, requestHost), value).toEqual({ logo: null, favicon: null });
  });

  it('builds the shell from the public branding, legal, support and social settings only', () => {
    const shell = storefrontShell({
      name: 'Acme',
      host,
      settings: settings({
        defaultLanguage: 'pl',
        logoUrl: '/api/public/assets/logo/light.png',
        logoDarkUrl: 'https://cdn.example.org/dark.png',
        faviconUrl: '/api/public/assets/favicon/icon.png',
        termsUrl: 'https://example.org/terms',
        privacyUrl: 'javascript:alert(1)',
        supportUrl: 'https://example.org/help',
        supportEmail: 'help@example.org',
        socialLinks: [{ label: 'Video', url: 'https://video.example.org/acme' }, { label: 'Bad', url: 'javascript:alert(1)' }],
      }),
    });

    expect(shell).toEqual({
      name: 'Acme',
      language: 'pl',
      logo: { light: '/api/public/assets/logo/light.png', dark: '/api/public/assets/logo/light.png' },
      faviconPath: '/api/public/assets/favicon/icon.png',
      accent: STOREFRONT_DEFAULT_ACCENT,
      termsUrl: 'https://example.org/terms',
      privacyUrl: null,
      supportUrl: 'https://example.org/help',
      socialLinks: [{ label: 'Video', url: 'https://video.example.org/acme' }],
    });
    expect(JSON.stringify(shell)).not.toContain('help@example.org');
  });

  it('shows a stored logo and favicon through their storefront paths and leaves out a stored file it does not serve', () => {
    const file = '5b0f6a3e-2c41-4d8a-9f17-3e6d2b7c8a90';
    const stored = (overrides: Partial<TenantSettings>) => storefrontShell({ name: 'Acme', host, settings: settings(overrides) });

    expect(stored({
      logoUrl: `/api/public/assets/logo/${file}.png`,
      logoDarkUrl: `https://${host}/api/public/assets/logo-dark/${file}.webp`,
      faviconUrl: `/api/public/assets/favicon/${file}.ico`,
    })).toMatchObject({ logo: { light: '/shop/images/logo', dark: '/shop/images/logo-dark' }, faviconPath: '/shop/images/favicon' });
    expect(stored({ logoUrl: `/api/public/assets/logo/${file}.png` })).toMatchObject({ logo: { light: '/shop/images/logo', dark: '/shop/images/logo' } });
    expect(stored({ logoUrl: `/api/public/assets/logo/${file}.svg`, logoDarkUrl: `/api/public/assets/logo-dark/${file}.png` }))
      .toMatchObject({ logo: { light: '/shop/images/logo-dark', dark: '/shop/images/logo-dark' } });
    expect(stored({ logoUrl: `/api/public/assets/logo/${file}.svg`, faviconUrl: `/api/public/assets/favicon/${file}.svg` }))
      .toMatchObject({ logo: null, faviconPath: null });
  });

  it('builds a shell without settings', () => {
    expect(storefrontShell({ name: 'Acme', host, settings: null })).toMatchObject({ language: 'en', logo: null, faviconPath: null, socialLinks: [] });
  });

  it.each([
    [{ accentColor: '#aabbcc', accentLight: '#112233' }, { light: '#112233', dark: '#aabbcc' }],
    [{ accentColor: '#aabbcc', accentLight: null }, { light: '#aabbcc', dark: '#aabbcc' }],
    [{ accentColor: null, accentLight: null }, STOREFRONT_DEFAULT_ACCENT],
    [{ accentColor: 'red;} body{display:none', accentLight: '#12345' }, STOREFRONT_DEFAULT_ACCENT],
  ])('takes the accent from valid colours only: %j', (accents, expected) => {
    expect(storefrontAccent(accents)).toEqual(expected);
  });

  it('writes the brand stylesheet from validated colours only', () => {
    expect(storefrontBrandStylesheet({ light: '#112233', dark: '#aabbcc' })).toBe([
      ':root {',
      '  --brand-accent: #112233;',
      '  --brand-accent-light-scheme: #112233;',
      '  --brand-accent-dark-scheme: #aabbcc;',
      '}',
      '@media (prefers-color-scheme: dark) {',
      '  :root { --brand-accent: #aabbcc; }',
      '}',
      '',
    ].join('\n'));
    const hostile = storefrontBrandStylesheet({ light: '#000;}</style><script>', dark: 'url(https://example.org/x)' });
    expect(hostile).not.toMatch(/[<>;]\s*[^\n]*[<>]|url\(|script/iu);
    expect(hostile).toContain(STOREFRONT_DEFAULT_ACCENT.light);
    expect(hostile).toContain(STOREFRONT_DEFAULT_ACCENT.dark);
  });
});
