import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { en } from '../apps/web/src/i18n/en.js';
import { pl } from '../apps/web/src/i18n/pl.js';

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

it.each([en, pl])('keeps carrier credential guidance aligned with the navigation labels', (dictionary) => {
  const destination = `${dictionary.sections.integrations} → ${dictionary.integrations.tabCarriers}`;
  for (const message of [
    dictionary.shipx.unavailableReasons.credentials_missing.sandbox,
    dictionary.shipx.unavailableReasons.credentials_missing.production,
    dictionary.shipx.failures.tokenRejected,
  ]) {
    expect(message).toContain(destination);
  }
});

it('documents one analytics save and its partial-failure ordering', () => {
  const capi = read('docs/integrations/meta-capi.md');
  expect(capi).not.toContain('separate write-only token card');
  expect(capi).toContain('one Save action');
  expect(capi).toContain('before saving settings');
  expect(read('apps/web/src/i18n/en.ts')).not.toContain('Saving or removing the token is separate');
});
