import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { lineInvoicePositions, renderFa3Invoice } from '#core/domain/index.js';

import { fa3Schemas } from './fa3-schemas.generated.js';
import { compileFa3Schema, createFa3XsdValidator, getFa3ValidatorHealth } from './fa3-validator.js';

const loadValidatorLibrary = async (compile = compileFa3Schema) => {
  const { library, schema } = await compile(fa3Schemas);
  schema.dispose();
  return library;
};

const xml = renderFa3Invoice({
  invoiceNumber: 'FV/2026/000001',
  issueDate: '2026-07-27',
  generatedAt: '2026-07-27T10:00:00Z',
  seller: {
    nip: '5555555555',
    name: 'Example Seller',
    addressLine: '1 Simple St, 00-001',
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

describe('FA(3) XSD validator', () => {
  it('accepts canonical renderer output on cold start with no PATH or schema files in the working directory', async () => {
    const cwd = process.cwd();
    const empty = mkdtempSync(join(tmpdir(), 'fa3-validator-'));
    vi.stubEnv('PATH', '');
    try {
      process.chdir(empty);
      expect(await createFa3XsdValidator().validate(xml)).toEqual({ ok: true, value: undefined });
    } finally {
      process.chdir(cwd);
      vi.unstubAllEnvs();
      rmSync(empty, { recursive: true, force: true });
    }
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
        seller: { nip: '5555555555', name: 'Example Seller', addressLine: '1 Simple St' },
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

  it.each([
    ['<P_12>23</P_12>', '<P_12>99</P_12>', 'P_12'],
    ['<NIP>5555555555</NIP>', '<NIP>555</NIP>', 'NIP'],
    ['<P_1>2026-07-27</P_1>', '<P_1>not-a-date</P_1>', 'P_1'],
  ])('reports document diagnostics for an invalid %s', async (original, replacement, field) => {
    expect(await createFa3XsdValidator().validate(xml.replace(original, replacement))).toMatchObject({
      ok: false,
      error: {
        code: 'validation',
        message: 'Generated FA(3) failed XSD validation',
        details: expect.stringMatching(new RegExp('^-:\\d+: .*' + field, 'u')),
      },
    });
  });

  it('reports malformed XML as a document validation error', async () => {
    expect(await createFa3XsdValidator().validate('<Faktura>')).toMatchObject({
      ok: false,
      error: { code: 'validation', details: expect.stringMatching(/^-:1: .*Faktura/u) },
    });
  });

  it('fails closed when the parser returns no diagnostics', async () => {
    const { XmlDocument, XmlParseError } = await loadValidatorLibrary();
    const parse = vi.spyOn(XmlDocument, 'fromString').mockImplementationOnce(() => {
      throw new XmlParseError('private diagnostic', []);
    });
    try {
      await expect(createFa3XsdValidator().validate(xml)).resolves.toEqual(unavailableResult);
    } finally {
      parse.mockRestore();
    }
  });

  it('fails closed when schema validation returns no diagnostics', async () => {
    const { XmlValidateError, XsdValidator } = await loadValidatorLibrary();
    const validate = vi.spyOn(XsdValidator.prototype, 'validate').mockImplementationOnce(() => {
      throw new XmlValidateError('private diagnostic', []);
    });
    try {
      await expect(createFa3XsdValidator().validate(xml)).resolves.toEqual(unavailableResult);
    } finally {
      validate.mockRestore();
    }
  });

  it('rejects a document type declaration without loading external entities', async () => {
    const withDtd = xml.replace(/<\?xml.*?\?>/u, '$&<!DOCTYPE Faktura SYSTEM "file:///outside.dtd">');
    expect(await createFa3XsdValidator().validate(withDtd)).toMatchObject({
      ok: false,
      error: { code: 'validation', details: expect.stringContaining('Document type declarations are not allowed') },
    });
  });

  it.each(['missing.xsd', 'https://schemas.invalid/outside.xsd', 'file:///outside.xsd'])(
    'refuses a schema import outside the embedded set: %s',
    async (location) => {
      const schema = '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:import namespace="urn:outside" schemaLocation="' + location + '"/><xs:element name="probe" type="xs:string"/></xs:schema>';
      await expect(compileFa3Schema({
        'schemat_FA(3)_v1-0E.xsd': Buffer.from(schema).toString('base64'),
      })).rejects.toThrow('FA(3) schema location is outside the embedded set');
    },
  );

  it('caches a successful health probe', async () => {
    const first = getFa3ValidatorHealth();
    expect(getFa3ValidatorHealth()).toBe(first);
    await expect(first).resolves.toBe('ok');
  });

  it('fails closed when WASM cannot load', async () => {
    vi.resetModules();
    vi.doMock('libxml2-wasm', () => { throw new Error('private diagnostic'); });
    try {
      const offline = await import('./fa3-validator.js');
      await expect(offline.createFa3XsdValidator().validate(xml)).resolves.toEqual(unavailableResult);
      await expect(offline.getFa3ValidatorHealth()).resolves.toBe('unavailable');
    } finally {
      vi.doUnmock('libxml2-wasm');
    }
  });

  it('shares each compile attempt, retries after the backoff and caches success', async () => {
    vi.resetModules();
    const fresh = await import('./fa3-validator.js');
    const { XsdValidator } = await loadValidatorLibrary(fresh.compileFa3Schema);
    const compile = vi.spyOn(XsdValidator, 'fromDoc').mockImplementationOnce(() => {
      throw new Error('private diagnostic');
    });
    const now = vi.spyOn(performance, 'now').mockReturnValue(1_000);
    try {
      const validator = fresh.createFa3XsdValidator();
      const firstHealth = fresh.getFa3ValidatorHealth();
      await expect(Promise.all([firstHealth, validator.validate(xml)]))
        .resolves.toEqual(['unavailable', unavailableResult]);
      expect(compile).toHaveBeenCalledTimes(1);

      now.mockReturnValue(30_999);
      const backedOffHealth = fresh.getFa3ValidatorHealth();
      expect(backedOffHealth).not.toBe(firstHealth);
      await expect(Promise.all([backedOffHealth, validator.validate(xml)]))
        .resolves.toEqual(['unavailable', unavailableResult]);
      expect(compile).toHaveBeenCalledTimes(1);

      now.mockReturnValue(31_000);
      const workingHealth = fresh.getFa3ValidatorHealth();
      const valid = { ok: true, value: undefined };
      await expect(Promise.all([workingHealth, validator.validate(xml)])).resolves.toEqual(['ok', valid]);
      expect(compile).toHaveBeenCalledTimes(2);

      now.mockReturnValue(61_000);
      expect(fresh.getFa3ValidatorHealth()).toBe(workingHealth);
      await expect(validator.validate(xml)).resolves.toEqual(valid);
      expect(compile).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
      compile.mockRestore();
    }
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
