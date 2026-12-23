import { describe, expect, it } from 'vitest';

import { storefrontExternalOrigin, storefrontSettingInputSchema } from './storefront-setting.js';
import { tenantSettingsSchema, updateTenantSettingsInputSchema } from './tenant.js';

describe('storefront setting input', () => {
  it.each([
    ['https://shop.example.com', 'https://shop.example.com'],
    ['  https://Shop.Example.com/  ', 'https://shop.example.com'],
    ['https://xn--sklep-6ya.example.com', 'https://xn--sklep-6ya.example.com'],
    ['https://shop123.example.com', 'https://shop123.example.com'],
    ['https://123shop.example', 'https://123shop.example'],
  ])('accepts the external address %s as %s', (externalOrigin, expected) => {
    expect(storefrontSettingInputSchema.parse({ mode: 'external', externalOrigin })).toEqual({ mode: 'external', externalOrigin: expected });
  });

  it.each([
    ['plain http', 'http://shop.example.com'],
    ['a path', 'https://shop.example.com/store'],
    ['a query', 'https://shop.example.com?ref=1'],
    ['a fragment', 'https://shop.example.com#top'],
    ['a user name', 'https://owner@shop.example.com'],
    ['a password', 'https://owner:secret@shop.example.com'],
    ['a wildcard', 'https://*.example.com'],
    ['an explicit port', 'https://shop.example.com:8443'],
    ['the default port written out', 'https://shop.example.com:443'],
    ['the default port written out with a slash', 'https://shop.example.com:443/'],
    ['the default port written out with an upper-case scheme', 'HTTPS://shop.example.com:443'],
    ['an empty port', 'https://shop.example.com:'],
    ['the default port after user info', 'https://owner@shop.example.com:443'],
    ['a trailing dot', 'https://shop.example.com.'],
    ['an IPv4 address', 'https://203.0.113.10'],
    ['an IPv6 address', 'https://[2001:db8::1]'],
    ['an IPv4 address in dotted form', 'https://198.51.100.4'],
    ['an IPv4 address as one number', 'https://2130706433'],
    ['an IPv4 address with a hexadecimal part', 'https://0x7f.1'],
    ['the IPv6 loopback address', 'https://[::1]'],
    ['a name whose last label is numeric', 'https://shop.example.123'],
    ['a single-label host', 'https://intranet'],
    ['localhost', 'https://localhost'],
    ['a localhost subdomain', 'https://acme.localhost'],
    ['a local network suffix', 'https://printer.home.arpa'],
    ['an internal suffix', 'https://shop.internal'],
    ['a non-URL', 'shop.example.com'],
  ])('refuses %s', (_name, externalOrigin) => {
    expect(storefrontSettingInputSchema.safeParse({ mode: 'external', externalOrigin }).success).toBe(false);
  });

  it('stores no address for the built-in storefront and refuses one sent with it', () => {
    expect(storefrontSettingInputSchema.parse({ mode: 'builtin' })).toEqual({ mode: 'builtin', externalOrigin: null });
    expect(storefrontSettingInputSchema.safeParse({ mode: 'builtin', externalOrigin: 'https://shop.example.com' }).success).toBe(false);
  });

  it('allows the external mode without an address and clears an empty one', () => {
    expect(storefrontSettingInputSchema.parse({ mode: 'external' })).toEqual({ mode: 'external', externalOrigin: null });
    expect(storefrontSettingInputSchema.parse({ mode: 'external', externalOrigin: ' ' })).toEqual({ mode: 'external', externalOrigin: null });
  });

  it('refuses unknown modes and fields', () => {
    expect(storefrontSettingInputSchema.safeParse({ mode: 'hosted' }).success).toBe(false);
    expect(storefrontSettingInputSchema.safeParse({ mode: 'external', externalOrigin: null, paths: [] }).success).toBe(false);
  });

  it('is part of the settings patch and the stored settings', () => {
    expect(updateTenantSettingsInputSchema.parse({ storefront: { mode: 'external', externalOrigin: 'https://shop.example.com' } }))
      .toEqual({ storefront: { mode: 'external', externalOrigin: 'https://shop.example.com' } });
    expect(tenantSettingsSchema.shape.storefront.parse(undefined)).toBeUndefined();
  });
});

describe('storefront external origin', () => {
  it('returns the address only in external mode', () => {
    expect(storefrontExternalOrigin({ mode: 'external', externalOrigin: 'https://shop.example.com' })).toBe('https://shop.example.com');
    expect(storefrontExternalOrigin({ mode: 'builtin', externalOrigin: 'https://shop.example.com' })).toBeNull();
    expect(storefrontExternalOrigin(undefined)).toBeNull();
  });
});
