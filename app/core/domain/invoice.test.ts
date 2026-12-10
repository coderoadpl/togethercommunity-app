import { describe, expect, it } from 'vitest';

import { INVOICE_BILLING_DETAILS_INCOMPLETE, invoiceAllowsBillingCorrection, type Invoice } from './invoice.js';

const failed: Invoice = {
  id: 'invoice-1', tenantId: 'workspace', orderId: 'order-1', provider: 'ifirma', status: 'failed',
  providerInvoiceId: null, invoiceNumber: null, pdfUrl: null, error: INVOICE_BILLING_DETAILS_INCOMPLETE,
  issuedAt: null, createdAt: '2026-12-01T10:00:00.000Z',
};

describe('invoiceAllowsBillingCorrection', () => {
  it.each([
    ['pre-provider billing failure', {}, true],
    ['provider id', { providerInvoiceId: 'provider-1' }, false],
    ['invoice number', { invoiceNumber: 'FV/1' }, false],
    ['validation error', { error: 'validation' }, false],
    ['uncertain create', { error: 'provider_create_uncertain' }, false],
    ['unavailable integration', { error: 'integration_unavailable' }, false],
    ['integration authentication error', { error: 'integration_auth' }, false],
    ['requested status', { status: 'requested' }, false],
    ['KSeF provider', { provider: 'ksef' }, false],
  ] as const)('handles %s', (_label, fields, allowed) => {
    expect(invoiceAllowsBillingCorrection({ ...failed, ...fields })).toBe(allowed);
  });
});
