import { describe, expect, it } from 'vitest';

import {
  correctionOf,
  renderFa3Invoice,
  summarizeFa3Invoice,
  validateFa3Structure,
  type ExchangeRateSnapshot,
  type Fa3InvoiceInput,
  type InvoicePosition,
} from '#core/domain/index.js';
import {
  splitGrossByTreatment,
  type LineVatTreatment,
} from '#core/domain/cross-border-vat.js';

import { createFa3XsdValidator } from './fa3-validator.js';

const eurRate: ExchangeRateSnapshot = {
  source: 'NBP_A',
  currency: 'EUR',
  tableNumber: '245/A/NBP/2026',
  effectiveDate: '2026-12-18',
  rate: '4.2512',
  rateScaled: 42_512,
  taxPointDate: '2026-12-21',
  fetchedAt: '2026-12-21T09:00:00.000Z',
};

const position = (name: string, grossCents: number, treatment: LineVatTreatment): InvoicePosition => ({
  name,
  grossCents,
  ...splitGrossByTreatment(grossCents, treatment),
  vat: treatment.kind === 'domestic' ? treatment.vat : { kind: 'rate', percent: 23 },
  treatment,
});

const invoice = (positions: InvoicePosition[], extra: Partial<Fa3InvoiceInput> = {}): Fa3InvoiceInput => ({
  invoiceNumber: 'FV/2026/000010',
  issueDate: '2026-12-21',
  generatedAt: '2026-12-21T10:00:00.000Z',
  seller: { nip: '5555555555', name: 'Acme sp. z o.o.', addressLine: 'Prosta 1, 00-001 Warszawa' },
  buyer: { country: 'DE', nip: null, name: 'Example GmbH', addressLine: 'Beispielstrasse 1, 10115 Berlin' },
  productName: positions[0]?.name ?? 'Item',
  grossAmountCents: positions.reduce((sum, line) => sum + line.grossCents, 0),
  discountCents: 0,
  vat: { kind: 'rate', percent: 23 },
  positions,
  ...extra,
});

const eu = { currency: 'EUR', exchangeRate: eurRate } as const;
const vatId = { country: 'DE', nip: null, vatId: { prefix: 'DE', number: '123456789' }, name: 'Example GmbH', addressLine: 'Beispielstrasse 1, 10115 Berlin' };

const ossInvoice = invoice([position('Course', 12_345, { kind: 'oss', country: 'DE', basisPoints: 1900 })], eu);
const distanceSale = (percent: 8 | 5): LineVatTreatment => ({ kind: 'domestic', vat: { kind: 'rate', percent }, procedure: 'WSTO_EE' });
const greekBusiness = { country: 'GR', nip: null, vatId: { prefix: 'EL', number: '123456789' }, name: 'Example AE', addressLine: 'Odos 1, 10552 Athens' };

const SHAPES: ReadonlyArray<readonly [string, Fa3InvoiceInput, readonly string[]]> = [
  ['foreign currency domestic sale', invoice([position('Course', 4900, { kind: 'domestic', vat: { kind: 'rate', percent: 23 }, procedure: null })], { ...eu, buyer: null }), [
    '<KodWaluty>EUR</KodWaluty>',
    '<P_13_1>39.84</P_13_1><P_14_1>9.16</P_14_1><P_14_1W>38.94</P_14_1W>',
    '<RodzajFaktury>VAT</RodzajFaktury><DodatkowyOpis><Klucz>Kurs waluty</Klucz><Wartosc>NBP tabela 245/A/NBP/2026 z dnia 2026-12-18: 1 EUR = 4.2512 PLN</Wartosc></DodatkowyOpis>',
    '<P_12>23</P_12><KursWaluty>4.2512</KursWaluty>',
  ]],
  ['distance sale below the threshold', invoice([position('Course', 4900, { kind: 'domestic', vat: { kind: 'rate', percent: 23 }, procedure: 'WSTO_EE' })], eu), [
    '<P_12>23</P_12><Procedura>WSTO_EE</Procedura><KursWaluty>4.2512</KursWaluty>',
  ]],
  ['foreign currency sale at the 8% and 5% rates', invoice([position('Printed book', 1080, distanceSale(8)), position('Ebook', 1050, distanceSale(5))], eu), [
    '<P_13_2>10.00</P_13_2><P_14_2>0.80</P_14_2><P_14_2W>3.40</P_14_2W><P_13_3>10.00</P_13_3><P_14_3>0.50</P_14_3><P_14_3W>2.13</P_14_3W>',
    '<P_12>8</P_12><Procedura>WSTO_EE</Procedura><KursWaluty>4.2512</KursWaluty>',
    '<P_12>5</P_12><Procedura>WSTO_EE</Procedura><KursWaluty>4.2512</KursWaluty>',
  ]],
  ['OSS destination sale', ossInvoice, [
    '<P_13_5>103.74</P_13_5><P_14_5>19.71</P_14_5><P_15>123.45</P_15>',
    '<P_11>103.74</P_11><P_12_XII>19</P_12_XII><KursWaluty>4.2512</KursWaluty>',
  ]],
  ['OSS destination sale with a fractional rate', invoice([position('Course', 12_345, { kind: 'oss', country: 'FI', basisPoints: 2550 })], eu), [
    '<P_13_5>98.37</P_13_5><P_14_5>25.08</P_14_5>',
    '<P_12_XII>25.5</P_12_XII>',
  ]],
  ['reverse charge service to an EU business', invoice([position('Course', 4900, { kind: 'reverse_charge' })], { ...eu, buyer: vatId }), [
    '<Podmiot1><PrefiksPodatnika>PL</PrefiksPodatnika><DaneIdentyfikacyjne>',
    '<DaneIdentyfikacyjne><KodUE>DE</KodUE><NrVatUE>123456789</NrVatUE><Nazwa>Example GmbH</Nazwa>',
    '<P_13_9>49.00</P_13_9><P_15>49.00</P_15>',
    '<P_18>1</P_18>',
    '<P_12>np II</P_12>',
  ]],
  ['reverse charge service to a Greek business', invoice([position('Course', 4900, { kind: 'reverse_charge' })], { ...eu, buyer: greekBusiness }), [
    '<DaneIdentyfikacyjne><KodUE>EL</KodUE><NrVatUE>123456789</NrVatUE><Nazwa>Example AE</Nazwa></DaneIdentyfikacyjne><Adres><KodKraju>GR</KodKraju>',
  ]],
  ['intra-Community supply of goods', invoice([position('Printed book', 2100, { kind: 'wdt' })], { ...eu, buyer: vatId }), [
    '<PrefiksPodatnika>PL</PrefiksPodatnika>',
    '<P_13_6_2>21.00</P_13_6_2>',
    '<P_18>2</P_18>',
    '<P_12>0 WDT</P_12>',
  ]],
  ['service outside the EU', invoice([position('Course', 4900, { kind: 'outside_scope' })], { currency: 'USD', exchangeRate: { ...eurRate, currency: 'USD', rate: '3.6001', rateScaled: 36_001 }, buyer: { country: 'US', nip: null, name: 'John Smith', addressLine: '1 Main St, Springfield' } }), [
    '<DaneIdentyfikacyjne><BrakID>1</BrakID><Nazwa>John Smith</Nazwa></DaneIdentyfikacyjne><Adres><KodKraju>US</KodKraju>',
    '<KodWaluty>USD</KodWaluty>',
    '<P_13_8>49.00</P_13_8>',
    '<P_12>np I</P_12><KursWaluty>3.6001</KursWaluty>',
    '1 USD = 3.6001 PLN',
  ]],
  ['export of goods', invoice([position('Printed book', 2100, { kind: 'export' })], { currency: 'GBP', exchangeRate: { ...eurRate, currency: 'GBP', rate: '4.9876', rateScaled: 49_876 }, buyer: { country: 'GB', nip: null, name: 'John Smith', addressLine: '1 High St, London' } }), [
    '<DaneIdentyfikacyjne><BrakID>1</BrakID><Nazwa>John Smith</Nazwa></DaneIdentyfikacyjne><Adres><KodKraju>GB</KodKraju>',
    '<P_13_6_3>21.00</P_13_6_3>',
    '<P_12>0 EX</P_12>',
  ]],
  ['mixed PLN-rate and OSS lines', invoice([
    position('Course', 4900, { kind: 'domestic', vat: { kind: 'rate', percent: 23 }, procedure: 'WSTO_EE' }),
    position('Ebook', 1000, { kind: 'oss', country: 'DE', basisPoints: 1900 }),
  ], eu), [
    '<P_13_1>39.84</P_13_1><P_14_1>9.16</P_14_1><P_14_1W>38.94</P_14_1W><P_13_5>8.40</P_13_5><P_14_5>1.60</P_14_5><P_15>59.00</P_15>',
  ]],
  ['mixed exempt and OSS lines', invoice([
    position('Workshop', 4900, { kind: 'domestic', vat: { kind: 'exempt', basisKind: 'art_43_1', basis: 'art. 43 ust. 1 pkt 29' }, procedure: null }),
    position('Ebook', 1000, { kind: 'oss', country: 'DE', basisPoints: 1900 }),
  ], { ...eu, buyer: null }), [
    '<P_13_5>8.40</P_13_5><P_14_5>1.60</P_14_5><P_13_7>49.00</P_13_7><P_15>59.00</P_15>',
    '<P_19>1</P_19><P_19A>art. 43 ust. 1 pkt 29</P_19A>',
    '<P_12>zw</P_12>',
    '<P_12_XII>19</P_12_XII>',
  ]],
  ['correction of an OSS invoice', correctionOf(ossInvoice, {
    invoiceNumber: 'FK/2026/000001',
    issueDate: '2026-12-28',
    generatedAt: '2026-12-28T10:00:00.000Z',
    reason: 'Zwrot',
    corrected: { issueDate: '2026-12-21', invoiceNumber: 'FV/2026/000010', ksefNumber: '5555555555-20261221-0100A0B1C2D3-4E' },
  }), [
    '<RodzajFaktury>KOR</RodzajFaktury><PrzyczynaKorekty>Zwrot</PrzyczynaKorekty><TypKorekty>2</TypKorekty><DaneFaKorygowanej><DataWystFaKorygowanej>2026-12-21</DataWystFaKorygowanej><NrFaKorygowanej>FV/2026/000010</NrFaKorygowanej><NrKSeF>1</NrKSeF><NrKSeFFaKorygowanej>5555555555-20261221-0100A0B1C2D3-4E</NrKSeFFaKorygowanej></DaneFaKorygowanej>',
    '<P_13_5>-103.74</P_13_5><P_14_5>-19.71</P_14_5><P_15>-123.45</P_15>',
    '<P_9A>-103.74</P_9A><P_11>-103.74</P_11><P_12_XII>19</P_12_XII><KursWaluty>4.2512</KursWaluty>',
    '1 EUR = 4.2512 PLN',
  ]],
  ['correction of an invoice issued outside KSeF', correctionOf(invoice([position('Course', 4900, { kind: 'reverse_charge' })], { ...eu, buyer: vatId }), {
    invoiceNumber: 'FK/2026/000002',
    issueDate: '2026-12-28',
    generatedAt: '2026-12-28T10:00:00.000Z',
    reason: 'Zwrot',
    corrected: { issueDate: '2026-12-21', invoiceNumber: 'FV/2026/000011', ksefNumber: null },
  }), [
    '<NrFaKorygowanej>FV/2026/000011</NrFaKorygowanej><NrKSeFN>1</NrKSeFN></DaneFaKorygowanej>',
    '<P_13_9>-49.00</P_13_9>',
    '<P_18>1</P_18>',
  ]],
];

describe('cross-border FA(3) shapes', () => {
  it.each(SHAPES)('renders %s with the treatment fields and passes the official XSD', async (_name, input, fragments) => {
    const xml = renderFa3Invoice(input);

    for (const fragment of fragments) expect(xml).toContain(fragment);
    expect(validateFa3Structure(xml)).toEqual({ ok: true, errors: [] });
    expect(await createFa3XsdValidator().validate(xml)).toEqual({ ok: true, value: undefined });
  });

  it('keeps the original rate and treatment on a correction', () => {
    const original = summarizeFa3Invoice(ossInvoice);
    const corrected = summarizeFa3Invoice(correctionOf(ossInvoice, {
      invoiceNumber: 'FK/2026/000001', issueDate: '2027-02-03', generatedAt: '2027-02-03T10:00:00.000Z',
      reason: 'Zwrot', corrected: { issueDate: '2026-12-21', invoiceNumber: 'FV/2026/000010', ksefNumber: null },
    }));

    expect(corrected.exchangeRate).toStrictEqual(original.exchangeRate);
    expect(corrected.positions.map(({ vatRate, ossPercent }) => ({ vatRate, ossPercent }))).toStrictEqual([{ vatRate: 'oss', ossPercent: '19' }]);
    expect(corrected.totals).toStrictEqual({ netCents: -10_374, vatCents: -1971, grossCents: -12_345 });
  });

  it('keeps the EU buyer VAT identifier on a correction of a reverse-charge invoice', () => {
    const reverseCharge = invoice([position('Course', 4900, { kind: 'reverse_charge' })], { ...eu, buyer: vatId });
    const corrected = correctionOf(reverseCharge, {
      invoiceNumber: 'FK/2026/000003', issueDate: '2027-02-03', generatedAt: '2027-02-03T10:00:00.000Z',
      reason: 'Zwrot', corrected: { issueDate: '2026-12-21', invoiceNumber: 'FV/2026/000012', ksefNumber: null },
    });

    expect(summarizeFa3Invoice(reverseCharge).buyerVatId).toBe('DE123456789');
    expect(summarizeFa3Invoice(corrected).buyerVatId).toBe('DE123456789');
    expect(renderFa3Invoice(corrected)).toContain('<KodUE>DE</KodUE><NrVatUE>123456789</NrVatUE>');
  });

  it('converts each domestic VAT total to PLN at the snapshot rate', () => {
    const summary = summarizeFa3Invoice(invoice([position('Course', 4900, { kind: 'domestic', vat: { kind: 'rate', percent: 23 }, procedure: null })], eu));

    expect(summary.vatTotals).toStrictEqual([{ vatRate: 23, netCents: 3984, vatCents: 916, grossCents: 4900, vatPlnCents: 3894 }]);
    expect(summary.exchangeRate).toStrictEqual({ tableNumber: '245/A/NBP/2026', effectiveDate: '2026-12-18', rate: '4.2512' });
  });
});
