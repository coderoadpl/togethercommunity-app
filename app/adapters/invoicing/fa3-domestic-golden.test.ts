import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { lineInvoicePositions, renderFa3Invoice, type Fa3InvoiceInput } from '#core/domain/index.js';

const base = {
  invoiceNumber: 'FV/2026/000001', issueDate: '2026-11-15', generatedAt: '2026-11-15T10:00:00.000Z',
  seller: { nip: '5555555555', name: 'Acme sp. z o.o.', addressLine: 'Prosta 1, 00-001 Warszawa' },
} as const;

const DOMESTIC_CASES: ReadonlyArray<readonly [string, Fa3InvoiceInput, string]> = [
  ['single 23% line without buyer', { ...base, buyer: null, productName: 'Course', grossAmountCents: 7900, discountCents: 0, vat: { kind: 'rate', percent: 23 } },
    '402f8d91b82b0cb2e9531b2a0d66a11970512263d885a74f869416e6f498b4c7'],
  ['coupon discount line', { ...base, buyer: null, productName: 'Course & <Guide>', grossAmountCents: 5901, discountCents: 1999, vat: { kind: 'rate', percent: 8 } },
    'b9a03bc5af86ac10a865a22dc4f0adc8c03f83f4e40e0a005522e8d1fe3aa13d'],
  ['company buyer with sale date', { ...base, saleDate: '2026-11-14', buyer: { nip: '5260250274', name: 'Buyer Company', addressLine: 'Main 1, 00-001 Warsaw' }, productName: 'Course', grossAmountCents: 4900, discountCents: 0, vat: { kind: 'rate', percent: 23 } },
    '64a94e3529e66bc2755348973b7fcd71f39c93f7e90949ec79f3066f738cdba8'],
  ['consumer abroad', { ...base, buyer: { country: 'DE', nip: null, name: 'John Smith', addressLine: '10115 Berlin' }, productName: 'Course', grossAmountCents: 4900, discountCents: 0, vat: { kind: 'rate', percent: 23 } },
    '97f7c60a92cfc42455b2395557d83256a7dac7a12e8603a761f60050bbdacdfd'],
  ['exempt art 113', { ...base, buyer: null, productName: 'Course', grossAmountCents: 12345, discountCents: 0, vat: { kind: 'exempt', basisKind: 'art_113_1', basis: 'art. 113 ust. 1' } },
    'b2bc09d808fbe10a70d722c3cd1279f63d054a249f3764614f90332c7ff4695e'],
  ['every rate with quantities', { ...base, buyer: null, productName: 'Poster', grossAmountCents: 21300, discountCents: 0, vat: { kind: 'rate', percent: 23 }, positions: [
    ...lineInvoicePositions({ name: 'Poster', quantity: 3, grossCents: 300, vat: { kind: 'rate', percent: 23 } }),
    ...lineInvoicePositions({ name: 'Sticker', quantity: 99, grossCents: 9999, vat: { kind: 'rate', percent: 8 } }),
    ...lineInvoicePositions({ name: 'Book', quantity: 3, grossCents: 10001, vat: { kind: 'rate', percent: 5 } }),
    ...lineInvoicePositions({ name: 'Workshop', quantity: 7, grossCents: 1000, vat: { kind: 'exempt', basisKind: 'other', basis: 'art. 43 ust. 1 pkt 29' } }),
  ] }, '6c27cd5a638f3156990d124de4079f759253c58acc2673588b36a08065c97ffa'],
];

describe('domestic PLN FA(3) output', () => {
  it.each(DOMESTIC_CASES)('stays byte-identical for %s', (_name, input, sha256) => {
    expect(createHash('sha256').update(renderFa3Invoice(input)).digest('hex')).toBe(sha256);
  });
});
