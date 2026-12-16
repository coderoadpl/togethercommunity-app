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

it('documents the administrator list under its current settings destination', () => {
  const settings = read('docs/settings.md');
  expect(settings).toContain(`Settings → ${en.settingsNavigation.security}`);
  expect(settings).not.toContain('Settings → Security → Team');
});

it.each([en, pl])('keeps panel error and storage guidance aligned with the navigation labels', (dictionary) => {
  expect(dictionary.errors.panelHintInvoiceExemptionBasisMissing).toContain(
    `${dictionary.sections.settings} → ${dictionary.settingsNavigation.salesInvoicing} → ${dictionary.billing.invoiceHeading}`,
  );
  const emailDestination = `${dictionary.sections.integrations} → ${dictionary.integrations.tabEmail}`;
  expect(dictionary.errors.panelHintEmailSendingNotConfigured).toContain(emailDestination);
  expect(dictionary.errors.panelHintPlatformEmailPoolExhausted).toContain(emailDestination);
  expect(dictionary.imageAssets.storageLink).toBe(
    `${dictionary.sections.integrations} → ${dictionary.integrations.tabStorage}`,
  );
  const invoicingDestination = `${dictionary.sections.integrations} → ${dictionary.integrations.tabInvoicing}`;
  expect(dictionary.billing.ksefConfiguredInIntegrations).toContain(invoicingDestination);
  expect(dictionary.billing.ksefOpenIntegrations).toContain(invoicingDestination);
});

it('names integration and invoice destinations in the docs by their current labels', () => {
  const paymentDocs = ['docs/payments.md', 'docs/sales-links.md', 'docs/go-live-checklist.md'].map(read).join('\n');
  expect(paymentDocs).toContain(`Integrations → ${en.integrations.tabStripe}`);
  expect(paymentDocs).not.toContain('Integrations → Stripe');
  const invoicing = read('docs/invoicing.md');
  expect(invoicing).toContain(
    `Settings → ${en.settingsNavigation.salesInvoicing} → ${en.billing.invoiceHeading}`,
  );
  expect(invoicing).not.toContain('Settings → Automatic invoices');
  expect(invoicing).toContain(`Integrations → ${en.integrations.tabInvoicing} → KSeF`);
});

it('documents one analytics save and its partial-failure ordering', () => {
  const capi = read('docs/integrations/meta-capi.md');
  expect(capi).not.toContain('separate write-only token card');
  expect(capi).toContain('one Save action');
  expect(capi).toContain('before saving settings');
  expect(read('apps/web/src/i18n/en.ts')).not.toContain('Saving or removing the token is separate');
});
