import { describe, expect, it } from 'vitest';

import {
  defaultInvoiceSeries,
  invoiceSeriesSchema,
  invoicingProviderConfigured,
  ksefInvoiceNumber,
  withOrganizationInvoicing,
} from './workspace-invoicing-source.js';
import { organizationSettingsSchema } from './organization.js';
import { tenantSettingsSchema } from './tenant.js';

const workspaceSettings = tenantSettingsSchema.parse({
  name: 'Acme',
  billingPortalUrl: null,
  bunnyStreamLibraryId: null,
  autoIssueInvoices: true,
  autoIssueInvoiceScope: 'all',
  invoiceVatRatePercent: 23,
  invoicingProvider: 'ifirma',
  ksefSubmissionMode: 'manual',
  invoiceSellerName: 'Acme Workspace',
  invoiceSellerAddress: 'Workspace Street 1, 00-001 Warsaw',
});

const organizationSettings = organizationSettingsSchema.parse({
  legalName: 'Acme Holding',
  legalAddress: 'Holding Street 2, 00-002 Warsaw',
  invoicingProvider: 'ksef',
  ksefSubmissionMode: 'automatic',
  shipxEnvironment: 'sandbox',
  shipxSender: null,
});

describe('KSeF invoice numbers', () => {
  it('keeps the standalone format and adds the series segment for organization numbering', () => {
    expect(ksefInvoiceNumber({ series: null, year: 2026, sequence: 1 })).toBe('FV/2026/000001');
    expect(ksefInvoiceNumber({ series: 'ACME', year: 2026, sequence: 1 })).toBe('FV/ACME/2026/000001');
    expect(ksefInvoiceNumber({ series: 'STUDIO', year: 2026, sequence: 1_234_567 })).toBe('FV/STUDIO/2026/1234567');
  });

  it('never gives two workspaces of one organization the same number', () => {
    const numbers = ['ACME', 'STUDIO', 'AKADEMIA'].flatMap((series) =>
      [1, 2, 3].map((sequence) => ksefInvoiceNumber({ series, year: 2026, sequence })));
    const standalone = [1, 2, 3].map((sequence) => ksefInvoiceNumber({ series: null, year: 2026, sequence }));
    expect(new Set([...numbers, ...standalone]).size).toBe(numbers.length + standalone.length);
  });

  it('stays within the FA(3) P_2 limit of 240 single-line characters', () => {
    const longest = ksefInvoiceNumber({ series: 'A'.repeat(12), year: 2026, sequence: 999_999 });
    expect(longest.length).toBeLessThanOrEqual(240);
    expect(longest).toMatch(/^\S+$/);
  });
});

describe('invoice series', () => {
  it('accepts 1 to 12 letters or digits and upper-cases them', () => {
    expect(invoiceSeriesSchema.parse(' acme1 ')).toBe('ACME1');
    expect(invoiceSeriesSchema.safeParse('').success).toBe(false);
    expect(invoiceSeriesSchema.safeParse('ACME/1').success).toBe(false);
    expect(invoiceSeriesSchema.safeParse('A'.repeat(13)).success).toBe(false);
  });

  it('derives the default from the workspace slug', () => {
    expect(defaultInvoiceSeries('acme')).toBe('ACME');
    expect(defaultInvoiceSeries('studio-north')).toBe('STUDIONORTH');
    expect(defaultInvoiceSeries('akademia-of-everything')).toBe('AKADEMIAOFEV');
    expect(defaultInvoiceSeries('---')).toBe('WS');
    expect(invoiceSeriesSchema.parse(defaultInvoiceSeries('akademia-of-everything'))).toBe('AKADEMIAOFEV');
  });
});

describe('organization invoicing settings', () => {
  it('takes the provider, the submission mode and the legal details only from the organization', () => {
    expect(withOrganizationInvoicing(workspaceSettings, organizationSettings)).toMatchObject({
      invoicingProvider: 'ksef',
      ksefSubmissionMode: 'automatic',
      invoiceSellerName: 'Acme Holding',
      invoiceSellerAddress: 'Holding Street 2, 00-002 Warsaw',
      autoIssueInvoices: true,
      autoIssueInvoiceScope: 'all',
      invoiceVatRatePercent: 23,
    });
  });

  it('never falls back to the workspace values when the organization has none', () => {
    expect(withOrganizationInvoicing(workspaceSettings, null)).toMatchObject({
      invoicingProvider: null,
      invoiceSellerName: null,
      invoiceSellerAddress: null,
    });
    expect(withOrganizationInvoicing(workspaceSettings, { ...organizationSettings, legalName: null, invoicingProvider: null })).toMatchObject({
      invoicingProvider: null,
      invoiceSellerName: null,
    });
    expect(withOrganizationInvoicing(null, organizationSettings)).toBeNull();
  });

  it('counts a provider as configured only with all of its credentials', () => {
    expect(invoicingProviderConfigured('ksef', (key) => key === 'ksef.token' || key === 'ksef.contextNip')).toBe(true);
    expect(invoicingProviderConfigured('ksef', (key) => key === 'ksef.token')).toBe(false);
    expect(invoicingProviderConfigured('ifirma', (key) => key.startsWith('ifirma.'))).toBe(true);
    expect(invoicingProviderConfigured(null, () => true)).toBe(false);
  });
});
