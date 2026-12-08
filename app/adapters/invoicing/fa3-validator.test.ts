import { promises } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { lineInvoicePositions, renderFa3Invoice } from '#core/domain/index.js';

import { createFa3XsdValidator } from './fa3-validator.js';

const xml = renderFa3Invoice({
  invoiceNumber: 'FV/2026/000001',
  issueDate: '2026-07-27',
  generatedAt: '2026-07-27T10:00:00Z',
  seller: {
    nip: '5555555555',
    name: 'Together sp. z o.o.',
    addressLine: 'Prosta 1, 00-001 Warszawa',
  },
  buyer: null,
  productName: 'Course',
  grossAmountCents: 7900,
  discountCents: 0,
  vat: { kind: 'rate', percent: 23 },
});

const unavailableResult = {
  ok: false,
  error: { code: 'integration_unavailable', message: 'FA(3) XSD validator is unavailable' },
};

const withValidatorExecutable = async (script: string, run: (executable: string) => Promise<void>) => {
  const dir = await promises.mkdtemp(`${process.env.TMPDIR ?? '/tmp'}/fa3-validator-`);
  try {
    const executable = `${dir}/validator`;
    await promises.writeFile(executable, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
    await run(executable);
  } finally {
    await promises.rm(dir, { recursive: true, force: true });
  }
};

describe('FA(3) XSD validator', () => {
  it('accepts the canonical renderer output', async () => {
    expect(await createFa3XsdValidator().validate(xml)).toEqual({
      ok: true,
      value: undefined,
    });
  });

  it.each([
    { nip: null, name: '', country: 'PL', addressLine: '00-123' },
    { nip: null, name: 'John Smith', country: 'DE', addressLine: '10115' },
    { nip: null, name: 'John Smith', country: 'PL', addressLine: '' },
  ])('accepts partial consumer details against the official XSD: $country / $addressLine', async (buyer) => {
    const consumerXml = renderFa3Invoice({
      invoiceNumber: 'FV/2026/000004', issueDate: '2026-10-11', generatedAt: '2026-10-11T10:00:00Z',
      seller: { nip: '5555555555', name: 'Seller', addressLine: '1 Simple St' },
      buyer, productName: 'Course', grossAmountCents: 7900, discountCents: 0, vat: { kind: 'rate', percent: 23 },
    });

    expect(await createFa3XsdValidator().validate(consumerXml)).toEqual({ ok: true, value: undefined });
  });

  it.each(['art_113_1', 'other'] as const)('accepts exempt XML for %s', async (basisKind) => {
    const exemptXml = renderFa3Invoice({
      ...{
        invoiceNumber: 'FV/2026/000002',
        issueDate: '2026-07-29',
        generatedAt: '2026-07-29T10:00:00Z',
        seller: { nip: '5555555555', name: 'Together', addressLine: 'Prosta 1' },
        buyer: null,
        productName: 'Course',
        grossAmountCents: 12345,
        discountCents: 0,
      },
      vat: { kind: 'exempt', basisKind, basis: 'art. 113 ust. 1' },
    });
    expect(await createFa3XsdValidator().validate(exemptXml)).toEqual({ ok: true, value: undefined });
  });

  it('accepts multi-unit and split positions of a discounted line', async () => {
    const positions = lineInvoicePositions({ name: 'Poster', quantity: 3, grossCents: 10001, vat: { kind: 'rate', percent: 23 } });
    const quantityXml = renderFa3Invoice({
      invoiceNumber: 'FV/2026/000005', issueDate: '2026-11-15', saleDate: '2026-11-15', generatedAt: '2026-11-15T10:00:00Z',
      seller: { nip: '5555555555', name: 'Seller', addressLine: '1 Simple St' },
      buyer: null, productName: 'Poster', grossAmountCents: 10001, discountCents: 1999, vat: { kind: 'rate', percent: 23 },
      positions,
    });

    expect(quantityXml).toContain('<P_8B>2</P_8B><P_9A>27.10</P_9A><P_11>54.20</P_11>');
    expect(quantityXml).toContain('<P_8B>1</P_8B><P_9A>27.11</P_9A><P_11>27.11</P_11>');
    expect(await createFa3XsdValidator().validate(quantityXml)).toEqual({ ok: true, value: undefined });
  });

  it('accepts unit net prices with extra decimals across split multi-unit positions of every rate', async () => {
    const positions = [
      ...lineInvoicePositions({ name: 'Poster', quantity: 3, grossCents: 300, vat: { kind: 'rate', percent: 23 } }),
      ...lineInvoicePositions({ name: 'Sticker', quantity: 99, grossCents: 9999, vat: { kind: 'rate', percent: 8 } }),
      ...lineInvoicePositions({ name: 'Book', quantity: 3, grossCents: 10001, vat: { kind: 'rate', percent: 5 } }),
      ...lineInvoicePositions({ name: 'Workshop', quantity: 7, grossCents: 1000, vat: { kind: 'exempt', basisKind: 'art_113_1', basis: 'art. 113 ust. 1' } }),
    ];
    const quantityXml = renderFa3Invoice({
      invoiceNumber: 'FV/2026/000006', issueDate: '2026-11-15', saleDate: '2026-11-15', generatedAt: '2026-11-15T10:00:00Z',
      seller: { nip: '5555555555', name: 'Seller', addressLine: '1 Simple St' },
      buyer: null, productName: 'Poster', grossAmountCents: 21300, discountCents: 0, vat: { kind: 'rate', percent: 23 },
      positions,
    });

    expect(positions).toHaveLength(6);
    expect(quantityXml).toContain('<P_8B>3</P_8B><P_9A>0.81333333</P_9A><P_11>2.44</P_11>');
    expect(quantityXml).toContain('<P_8B>99</P_8B><P_9A>0.93515152</P_9A><P_11>92.58</P_11>');
    expect(quantityXml).toContain('<P_8B>2</P_8B><P_9A>31.745</P_9A><P_11>63.49</P_11>');
    expect(await createFa3XsdValidator().validate(quantityXml)).toEqual({ ok: true, value: undefined });
  });

  it('rejects a structurally plausible schema violation', async () => {
    const malformed = xml.replace('<P_12>23</P_12>', '<P_12>99</P_12>');

    expect(await createFa3XsdValidator().validate(malformed)).toMatchObject({
      ok: false,
      error: { code: 'validation', details: expect.stringMatching(/^-:[^\n]*(?:\n-:[^\n]*)*$/) },
    });
  });

  it('reports malformed XML as a document validation error', async () => {
    expect(await createFa3XsdValidator().validate('<Faktura>')).toMatchObject({
      ok: false,
      error: { code: 'validation' },
    });
  });

  it('fails closed without leaking a missing schema path', async () => {
    const schemaPath = fileURLToPath(new URL('./missing-schema-for-ksef-test.xsd', import.meta.url));
    expect(await createFa3XsdValidator({ schemaPath }).validate(xml)).toEqual(unavailableResult);
  });

  it('returns only document diagnostics from stderr', async () => {
    const diagnostic = '-:3: element P_12: Schemas validity error : sample';
    await withValidatorExecutable(
      `printf '%s\\n' '${diagnostic}' '/srv/private/schema.xsd:1: warning: sample' >&2\nexit 3`,
      async (executable) => {
        expect(await createFa3XsdValidator({ executable }).validate(xml)).toMatchObject({
          ok: false,
          error: { code: 'validation', details: diagnostic },
        });
      },
    );
  });

  it.each([1, 4])('reports an unparsable document for exit %i', async (code) => {
    const diagnostic = '-:1: parser error : Premature end of data in tag Faktura line 1';
    await withValidatorExecutable(
      `printf '%s\\n' '${diagnostic}' >&2\nexit ${code}`,
      async (executable) => {
        expect(await createFa3XsdValidator({ executable }).validate('<Faktura>')).toMatchObject({
          ok: false,
          error: { code: 'validation', details: diagnostic },
        });
      },
    );
  });

  it.each([1, 3, 4])('fails closed for exit %i without a document diagnostic', async (code) => {
    await withValidatorExecutable(
      `printf '%s\\n' '/srv/private/schema.xsd:1: warning: sample' >&2\nexit ${code}`,
      async (executable) => {
        expect(await createFa3XsdValidator({ executable }).validate(xml)).toEqual(unavailableResult);
      },
    );
  });

  it.each([
    { outcome: 'is killed', timeoutMs: 10_000, script: `: > "$0.started"\nprintf 'private diagnostic' >&2\nkill -TERM "$$"` },
    { outcome: 'times out', timeoutMs: 200, script: `printf 'private diagnostic' >&2\nexec sleep 30` },
  ])('fails closed without exposing stderr when the validator $outcome', async ({ outcome, timeoutMs, script }) => {
    await withValidatorExecutable(script, async (executable) => {
      const startedAt = performance.now();
      const result = await createFa3XsdValidator({ executable, timeoutMs }).validate(xml);
      const elapsedMs = performance.now() - startedAt;
      expect(result).toEqual(unavailableResult);
      if (outcome === 'is killed') {
        expect((await promises.stat(`${executable}.started`)).isFile()).toBe(true);
      } else {
        expect(elapsedMs).toBeGreaterThanOrEqual(150);
      }
    });
  });

  it('fails closed when the XSD validator executable name is empty', async () => {
    await expect(createFa3XsdValidator({ executable: '' }).validate(xml)).resolves.toEqual(unavailableResult);
  });

  it('fails closed when the XSD validator executable is unavailable', async () => {
    expect(await createFa3XsdValidator({
      executable: 'missing-xmllint-for-ksef-test',
    }).validate(xml)).toMatchObject({
      ok: false,
      error: { code: 'integration_unavailable' },
    });
  });
});

it('accepts mixed taxed and exempt FA(3) positions against the official XSD', async () => {
  const mixed = renderFa3Invoice({ invoiceNumber: 'FV/2026/000003', issueDate: '2026-10-08', saleDate: '2026-10-07', generatedAt: '2026-10-08T10:00:00Z',
    seller: { nip: '5555555555', name: 'Seller', addressLine: '1 Simple St' }, buyer: null, productName: 'Bundle', grossAmountCents: 22800, discountCents: 0, vat: { kind: 'rate', percent: 5 },
    positions: [
      { name: 'Printed material', grossCents: 10500, netCents: 10000, vatCents: 500, vat: { kind: 'rate', percent: 5 } },
      { name: 'Download', grossCents: 12300, netCents: 12300, vatCents: 0, vat: { kind: 'exempt', basisKind: 'other', basis: 'Section 1' } },
    ],
  });
  expect(await createFa3XsdValidator().validate(mixed)).toEqual({ ok: true, value: undefined });
});

it('accepts a product with a shipping position and no duplicate sale date against the official XSD', async () => {
  const shipped = renderFa3Invoice({ invoiceNumber: 'FV/2026/000004', issueDate: '2026-11-05', saleDate: '2026-11-05', generatedAt: '2026-11-05T10:00:00Z',
    seller: { nip: '5555555555', name: 'Seller', addressLine: '1 Simple St' }, buyer: null, productName: 'Printed accessory', grossAmountCents: 6399, discountCents: 0, vat: { kind: 'rate', percent: 5 },
    positions: [
      { name: 'Printed accessory', grossCents: 4900, netCents: 4667, vatCents: 233, vat: { kind: 'rate', percent: 5 } },
      { name: 'Parcel locker', grossCents: 1499, netCents: 1219, vatCents: 280, vat: { kind: 'rate', percent: 23 } },
    ],
  });
  expect(shipped).toContain('Parcel locker');
  expect(shipped).not.toContain('<P_6>');
  expect(await createFa3XsdValidator().validate(shipped)).toEqual({ ok: true, value: undefined });
});
