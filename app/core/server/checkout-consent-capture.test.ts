import { describe, expect, it } from 'vitest';

import { buildCheckoutConsentCapture, readCheckoutInvoiceRequest, resolveCheckoutInvoiceRequest } from './checkout-consent-capture.js';

const billing = { nip: null, companyName: 'Jane Example', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };

const context = {
  attachedDefinitionIds: ['marketing'],
  collectedAt: '2026-11-21T09:00:00.000Z',
  confirmationBaseUrl: 'https://example.com/marketing/confirm',
};

describe('checkout invoice request', () => {
  it.each([
    { input: {}, value: null },
    { input: { invoiceRequested: true }, value: true },
    { input: { invoiceRequested: false }, value: false },
    { input: { billing }, value: true },
    { input: { invoiceRequested: true, billing }, value: true },
    { input: { billing: null }, value: null },
  ])('resolves $input to $value', ({ input, value }) => {
    expect(resolveCheckoutInvoiceRequest(input)).toEqual({ ok: true, value });
  });

  it('rejects conflicting input but reads the explicit value from a stored capture', () => {
    const input = { invoiceRequested: false, billing };
    expect(resolveCheckoutInvoiceRequest(input)).toMatchObject({
      ok: false, error: { code: 'validation', message: 'billing requires invoiceRequested to be true or omitted' },
    });
    expect(readCheckoutInvoiceRequest(input)).toBe(false);
  });

  it('keeps the billing-only choice and consent evidence together', () => {
    expect(buildCheckoutConsentCapture({ billing, termsAccepted: true, marketingConsentDefinitionIds: ['marketing'] }, context))
      .toEqual({ ...context, billing, invoiceRequested: true, termsAccepted: true, selectedDefinitionIds: ['marketing'] });
  });

  it('distinguishes an explicit refusal from an unrecorded choice', () => {
    const input = { marketingConsentDefinitionIds: [] };
    expect(buildCheckoutConsentCapture({ ...input, invoiceRequested: false }, context)).toHaveProperty('invoiceRequested', false);
    expect(buildCheckoutConsentCapture(input, context)).not.toHaveProperty('invoiceRequested');
  });
});
