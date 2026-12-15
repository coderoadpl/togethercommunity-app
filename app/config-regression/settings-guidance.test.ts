import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

it('documents the current settings and carrier destinations', () => {
  const settings = read('docs/settings.md');
  expect(settings).toContain('Settings → Platform → Video playback');
  expect(settings).toContain('Settings → Platform → Sign-in');
  expect(settings).toContain('Settings → Sales and invoicing → Return to your shop');
  expect(read('docs/shop-integration.md')).toContain('Settings → Sales and invoicing');
  const shop = read('docs/shop.md');
  expect(shop).toContain('Integrations → Carriers → InPost ShipX');
  expect(shop).toContain('Integrations → Carriers → Furgonetka');
  expect(shop).not.toContain('Settings → Shipping → Furgonetka');
  expect(shop).not.toContain('Settings → Shipping → InPost ShipX');
  expect(shop).not.toContain('connect the sandbox in **Settings → Shipping**');
});

it('documents one analytics save and its partial-failure ordering in both locales', () => {
  const capi = read('docs/integrations/meta-capi.md');
  expect(capi).not.toContain('separate write-only token card');
  expect(capi).toContain('one Save action');
  expect(capi).toContain('before saving settings');
  for (const locale of ['en', 'pl']) {
    const dictionary = read(`apps/web/src/i18n/${locale}.ts`);
    expect(dictionary).not.toContain(locale === 'en'
      ? 'Saving or removing the token is separate'
      : 'niezależne od zapisu ustawień analityki');
  }
});
