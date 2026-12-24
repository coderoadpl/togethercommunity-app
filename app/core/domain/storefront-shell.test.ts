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

  it.each([
    'shop.example.net', 'SHOP.example.net', 'shop.example.net:443', 'SHOP.Example.Net:443',
    'shop.example.net:8443', 'SHOP.example.net:8443',
  ])('compares addresses with the request host %s in its normalised form', (requestHost) => {
    const [, port = ''] = requestHost.split(':');
    const authority = port === '8443' ? `${host}:8443` : host;
    for (const value of ['/logo.png', `https://${requestHost}/logo.png`, `https://${authority}/logo.png`, `https://${authority.toUpperCase()}/logo.png`]) {
      expect(sameHostAssetPath(value, requestHost), value).toBe('/logo.png');
    }
    for (const value of [
      'https://cdn.example.org/logo.png', `https://${host}:9443/logo.png`, `https://${port === '8443' ? host : `${host}:8443`}/logo.png`,
      '//cdn.example.org/logo.png', '/\\cdn.example.org/logo.png', `https://${requestHost}//cdn.example.org/logo.png`,
      `ftp://${requestHost}/logo.png`, 'javascript:alert(1)', 'data:image/png;base64,AAAA',
    ]) {
      expect(sameHostAssetPath(value, requestHost), value).toBeNull();
    }
  });

  it.each(['', 'user@shop.example.net', 'shop.example.net/path', 'shop.example.net?query', 'shop.example.net:port'])(
    'keeps no asset for the malformed request host "%s"',
    (requestHost) => {
      expect(sameHostAssetPath('/logo.png', requestHost)).toBeNull();
      expect(sameHostAssetPath(`https://${host}/logo.png`, requestHost)).toBeNull();
    },
  );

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
