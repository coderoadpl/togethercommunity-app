import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { renderFa3Invoice, type Invoice } from '#core/domain/index.js';

import { createKsefInvoicePdf, wrapText } from './ksef-pdf.js';

const invoice: Invoice = {
  id: 'invoice-1',
  tenantId: 'tenant-1',
  orderId: 'order-1',
  status: 'issued',
  provider: 'ksef',
  providerInvoiceId: 'reference-1',
  invoiceNumber: 'FV/2026/000001',
  pdfUrl: null,
  error: null,
  issuedAt: '2026-07-28T10:00:00.000Z',
  createdAt: '2026-07-28T09:00:00.000Z',
  ksef: {
    environment: 'test',
    schemaSystemCode: 'FA (3)',
    schemaVersion: '1-0E',
    contextNip: '5555555555',
    sellerName: 'Yellow Boat Ltd.',
    sellerAddress: '1 Simple St, 00-001 Warsaw',
    p2: 'FV/2026/000001',
    invoiceType: 'VAT',
    issueDate: '2026-07-28',
    xmlArtifactKey: 'invoice/invoice-1/fa3.xml',
    xmlByteSize: 1,
    xmlSha256: 'a'.repeat(64),
    state: 'succeeded',
    authConfigVersion: 1,
    sessionReference: 'session-1',
    invoiceReference: 'reference-1',
    ksefNumber: '5555555555-20260728-ABCDEF-01',
    lastStatusCode: 200,
    lastStatusDescription: 'Sukces',
    lastStatusDetails: [],
    lastStatusExtensions: {},
    lastPolledAt: '2026-07-28T10:00:00.000Z',
    acquisitionAt: '2026-07-28T10:00:00.000Z',
    invoicingAt: '2026-07-28T10:00:00.000Z',
    permanentStorageAt: '2026-07-28T10:00:00.000Z',
    upoArtifactKey: 'invoice/invoice-1/upo.xml',
    upoSha256: 'b'.repeat(64),
    upoRetrievedAt: '2026-07-28T10:00:00.000Z',
    originalSessionReference: null,
    originalKsefNumber: null,
    lastTransportError: null,
    retryAt: null,
    attempt: 1,
    correlationChecks: 0,
    version: 5,
  },
};

const xml = renderFa3Invoice({
  invoiceNumber: 'FV/2026/000001',
  issueDate: '2026-07-28',
  generatedAt: '2026-07-28T09:00:00.000Z',
  seller: {
    nip: '5555555555',
    name: 'Yellow Boat Ltd.',
    addressLine: '1 Simple St, 00-001 Warsaw',
  },
  buyer: {
    nip: '1111111111',
    name: 'Buyer Ltd.',
    addressLine: '2 Long St, 30-001 Krakow',
  },
  productName: 'Specialized course',
  grossAmountCents: 12300,
  discountCents: 0,
  vat: { kind: 'rate', percent: 23 },
});

const exemptXml = renderFa3Invoice({
  invoiceNumber: 'FV/2026/000002',
  issueDate: '2026-07-29',
  generatedAt: '2026-07-29T09:00:00.000Z',
  seller: { nip: '5555555555', name: 'Seller', addressLine: '1 Simple St' },
  buyer: null,
  productName: 'Course',
  grossAmountCents: 12345,
  discountCents: 0,
  vat: { kind: 'exempt', basisKind: 'art_113_1', basis: 'art. 113 ust. 1 ustawy' },
});

const withRowNames = (names: string[], exempt = false): string => (exempt ? exemptXml : xml)
  .replace(/<FaWiersz>[\s\S]*?<\/FaWiersz>/u, names.map((name, index) =>
    `<FaWiersz><NrWierszaFa>${String(index + 1)}</NrWierszaFa><P_7>${name}</P_7><P_8A>unit</P_8A><P_8B>1</P_8B><P_9A>100.00</P_9A><P_11>100.00</P_11><P_12>${exempt ? 'zw' : '23'}</P_12></FaWiersz>`,
  ).join(''));

const pdfStreams = (invoiceXml: string, preview = false): string[] => {
  const bytes = createKsefInvoicePdf().render(preview ? { xml: invoiceXml, preview } : { invoice, xml: invoiceXml });
  return [...new TextDecoder().decode(bytes).matchAll(/\nstream\n([\s\S]*?)\nendstream/gu)].map(([, stream = '']) => stream);
};

const pageText = (stream: string) => [...stream.matchAll(/(\d+) (\d+) Td\n\(((?:\\.|[^\\)\n])*)\) Tj/gu)]
  .map(([, x, y, text = '']) => ({ x: Number(x), y: Number(y), text: text.replace(/\\([\\()])/gu, '$1') }));

const pdfText = (invoiceXml: string) => pdfStreams(invoiceXml)
  .flatMap((stream, page) => pageText(stream).map((line) => ({ page, ...line })));

describe('KSeF invoice PDF', () => {
  it('keeps the short invoice byte-identical to the original output', () => {
    const bytes = createKsefInvoicePdf().render({ invoice, xml });
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('d57a35db2e47463cc2fc0b0f7441b049c7647c8906a332a3ec6e098ca2b7c593');
  });

  it('wraps a 100-character row at word boundaries without losing text or overlapping following content', () => {
    const fragment = 'Advanced course for new engineers';
    const name = `${fragment} ${fragment} ${fragment.slice(0, -1)}`;
    const lines = pdfText(withRowNames([name, 'Following item']));
    const row = lines.filter(({ x, text }) => x === 75 && text !== 'Nazwa' && text !== 'Following item');
    expect(name).toHaveLength(100);
    expect(row.map(({ text }) => text).join(' ')).toBe(name);
    expect(row.map(({ text }) => text)).toEqual([fragment, fragment, fragment.slice(0, -1)]);
    expect(row.every(({ text }) => text.length <= 40)).toBe(true);
    expect(row.map(({ y }) => y)).toEqual([600, 588, 576]);
    expect(lines.filter(({ x, y }) => x !== 75 && y <= 600 && y >= 552).map(({ x, y }) => [x, y])).toEqual(
      [600, 552].flatMap((y) => [45, 315, 370, 440, 495].map((x) => [x, y])),
    );
    expect(lines.find(({ text }) => text === 'Following item')?.y).toBe(552);
    expect(lines.find(({ text }) => text === 'Podsumowanie VAT')?.y).toBe(476);
    expect(lines.find(({ text }) => text === 'NUMER KSeF')?.y).toBe(341);
  });

  it.each([
    { label: 'one boundary space', input: `${'i'.repeat(40)} ${'B'.repeat(45)}`, expected: ['i'.repeat(40), 'B'.repeat(34), 'B'.repeat(11)] },
    { label: 'several boundary spaces', input: `${'i'.repeat(40)}     ${'B'.repeat(45)}`, expected: ['i'.repeat(40), 'B'.repeat(34), 'B'.repeat(11)] },
    { label: 'spaces straddling the boundary', input: `  ${'i'.repeat(35)}     Next  item `, expected: ['i'.repeat(35), 'Next  item'] },
    { label: 'trailing spaces past the boundary', input: `${'i'.repeat(40)}     `, expected: ['i'.repeat(40)] },
    { label: 'spaces on a fitting line', input: '  Short item  ', expected: ['  Short item  '] },
    { label: 'a trailing space at the limit of a fitting line', input: `${'i'.repeat(39)} `, expected: [`${'i'.repeat(39)} `] },
    { label: 'leading spaces past the boundary', input: `${' '.repeat(70)}Short item`, expected: ['Short item'] },
    { label: 'a short spaces-only name', input: '   ', expected: [''] },
    { label: 'spaces-only text past the boundary', input: ' '.repeat(70), expected: [''] },
    { label: 'empty text', input: '', expected: [''] },
  ])('renders exact row lines for $label', ({ input, expected }) => {
    const lines = pdfText(withRowNames([input])).filter(({ x, text }) => x === 75 && text !== 'Nazwa');
    expect(lines.map(({ text }) => text)).toEqual(expected);
  });

  it('keeps a glyph wider than the column and advances to the next glyph', () => {
    const glyphWidths = Array<number>(95).fill(200);
    expect(wrapText('W', 1, glyphWidths)).toEqual(['W']);
    expect(wrapText('Wi', 1, glyphWidths)).toEqual(['W', 'i']);
  });

  it('splits a 60-character word without dropping characters after transliteration or PDF escaping', () => {
    const word = 'aé(\\)b'.repeat(10);
    const lines = pdfText(withRowNames([word])).filter(({ x, text }) => x === 75 && text !== 'Nazwa');
    expect(lines.map(({ text }) => text.length)).toEqual([40, 20]);
    expect(lines.map(({ text }) => text).join('')).toBe(word.replaceAll('é', 'e'));
  });

  it('wraps a row below the character limit when wide letters would reach the quantity column', () => {
    const name = 'W'.repeat(30);
    const lines = pdfText(withRowNames([name])).filter(({ x, text }) => x === 75 && text !== 'Nazwa');
    expect(lines).toHaveLength(2);
    expect(lines.map(({ text }) => text).join('')).toBe(name);
    expect(lines.every(({ x, text }) => x + text.length * 9.44 < 315)).toBe(true);
  });

  it('keeps wrapped rows whole at page breaks and retains every line', () => {
    const names = Array.from({ length: 45 }, (_, index) => `${String(index).padStart(2, '0')}${'a'.repeat(38)}${'b'.repeat(38)}${String(index).padStart(2, '0')}`);
    const lines = pdfText(withRowNames(names));
    const rowNames = lines.filter(({ x, text }) => x === 75 && text !== 'Nazwa');
    expect(rowNames).toHaveLength(names.length * 2);
    expect(rowNames.at(-1)?.page).toBeGreaterThan(1);
    names.forEach((name, index) => {
      const first = rowNames[index * 2];
      const second = rowNames[index * 2 + 1];
      expect(first?.text).toBe(name.slice(0, 40));
      expect(second?.text).toBe(name.slice(40));
      expect(second?.page).toBe(first?.page);
      expect(second?.y).toBe((first?.y ?? 0) - 12);
      expect(lines.find(({ x, text }) => x === 45 && text === String(index + 1))).toMatchObject({ page: first?.page, y: first?.y });
    });
  });

  const wideRowNames = (long: number, short: number) => [
    ...Array.from({ length: long }, () => 'W'.repeat(60)),
    ...Array.from({ length: short }, () => 'W'.repeat(30)),
  ];

  describe.each(['preview', 'issued'])('%s pagination', (mode) => {
    it.each([
      { label: 'a split VAT summary', names: wideRowNames(11, 0), exempt: false },
      { label: 'a footer rule past the page edge', names: wideRowNames(7, 3), exempt: false },
      { label: 'an exemption note past the page edge', names: wideRowNames(6, 4), exempt: true },
    ])('moves the whole summary and footer to the next page for $label', ({ names, exempt }) => {
      const preview = mode === 'preview';
      const pages = pdfStreams(withRowNames(names, exempt), preview);
      expect(pages).toHaveLength(2);
      const [first = '', second = ''] = pages;
      expect(first).not.toContain('Podsumowanie VAT');
      const lines = pageText(second);
      expect(lines).toContainEqual({ x: 330, y: 790, text: 'Podsumowanie VAT' });
      expect(lines).toContainEqual({ x: 330, y: 750, text: exempt ? 'VAT: 0.00 PLN' : 'VAT 23%: 23.00 PLN' });
      expect(lines).toContainEqual({ x: 330, y: 726, text: exempt ? 'Razem: 123.45 PLN' : 'Razem brutto: 123.00 PLN' });
      if (exempt) {
        expect(lines).toContainEqual({ x: 45, y: 685, text: 'Zwolnienie z VAT: art. 113 ust. 1 ustawy' });
      }
      expect(lines.at(-1)?.y).toBe(preview ? (exempt ? 685 : 726) : 548);
      if (!preview) {
        expect(lines.at(-1)?.text).toBe(`SHA-256 XML: ${'a'.repeat(64)}`);
      }
      expect(second.split('\n').filter((line) => line.endsWith(' l S'))).toEqual([
        '45 700 m 550 700 l S',
        ...(preview ? [] : ['45 610 m 550 610 l S']),
      ]);
    });
  });

  it('keeps a taxable preview summary in place when only the shorter footer fits', () => {
    const pages = pdfStreams(withRowNames(wideRowNames(6, 4)), true);
    expect(pages).toHaveLength(1);
    const [page = ''] = pages;
    expect(pageText(page)).toContainEqual({ x: 330, y: 144, text: 'Podsumowanie VAT' });
    expect(page).toContain('45 54 m 550 54 l S');
  });

  it('keeps wide seller and buyer fields in their own columns and shifts the table by the taller column', () => {
    const sellerName = 'W'.repeat(54);
    const buyerName = 'W'.repeat(32);
    const sellerAddress = '@'.repeat(28);
    const buyerAddress = '@'.repeat(58);
    const lines = pdfText(xml.replace('Yellow Boat Ltd.', sellerName).replace('Buyer Ltd.', buyerName)
      .replace('1 Simple St, 00-001 Warsaw', sellerAddress).replace('2 Long St, 30-001 Krakow', buyerAddress));
    for (const [x, limit, name, address] of [[45, 310, sellerName, sellerAddress], [310, 595, buyerName, buyerAddress]] as const) {
      const nameLines = lines.filter((line) => line.x === x && /^W+$/u.test(line.text));
      const addressLines = lines.filter((line) => line.x === x && line.text.startsWith('@'));
      const nip = lines.find((line) => line.x === x && line.text.startsWith('NIP:'));
      expect(nameLines.length).toBeGreaterThan(1);
      expect(nameLines.map(({ text }) => text).join('')).toBe(name);
      expect(nameLines.every(({ text }) => x + text.length * 9.44 < limit)).toBe(true);
      expect(addressLines.length).toBeGreaterThan(1);
      expect(addressLines.map(({ text }) => text).join('')).toBe(address);
      expect(addressLines.every(({ text }) => x + text.length * 10.15 < limit)).toBe(true);
      expect(nip?.y).toBe((nameLines.at(-1)?.y ?? 0) - 16);
      expect(addressLines[0]?.y).toBe((nip?.y ?? 0) - 16);
    }
    expect(lines.find(({ text }) => text === 'Nazwa')?.y).toBe(589);
    expect(lines.find(({ text }) => text === 'Specialized course')?.y).toBe(564);
  });

  it('renders deterministic A4 bytes with FA(3) parties, positions, VAT and verification note', () => {
    const renderer = createKsefInvoicePdf();
    const first = renderer.render({ invoice, xml });
    const second = renderer.render({ invoice, xml });
    const source = Buffer.from(first).toString('latin1');

    expect(first).toEqual(second);
    expect(source.startsWith('%PDF-1.')).toBe(true);
    expect(source).toContain('FV/2026/000001');
    expect(source).toContain('5555555555-20260728-ABCDEF-01');
    expect(source).toContain('Specialized course');
    expect(source).toContain('23%');
    expect(source).toContain('Razem brutto: 123.00 PLN');
    expect(source).toContain('Wizualizacja');
  });

  it('prints the distinct sale date in both versions but hides sent-only metadata in the preview', () => {
    const laterXml = xml.replace('</P_2>', '</P_2><P_6>2026-07-26</P_6>');
    const renderer = createKsefInvoicePdf();
    const issuedWithoutSaleDate = Buffer.from(renderer.render({ invoice, xml })).toString('latin1');
    expect(issuedWithoutSaleDate).not.toContain('Data sprzedazy:');
    expect(issuedWithoutSaleDate).not.toContain('PODGLAD - NIE WYSLANO DO KSeF');
    const issued = Buffer.from(renderer.render({ invoice, xml: laterXml })).toString('latin1');
    const preview = Buffer.from(renderer.render({ preview: true, xml: laterXml.replace('FV/2026/000001', 'PREVIEW/2026/000000') })).toString('latin1');
    expect(issued).toContain('Data sprzedazy: 2026-07-26');
    expect(preview).toContain('Data sprzedazy: 2026-07-26');
    expect(issued).toContain('5555555555-20260728-ABCDEF-01');
    expect(issued).toContain('a'.repeat(64));
    expect(issued).not.toContain('PODGLAD - NIE WYSLANO DO KSeF');
    expect(preview).toContain('PODGLAD - NIE WYSLANO DO KSeF');
    expect(preview).toContain('PREVIEW/2026/000000');
    expect(preview).not.toContain('5555555555-20260728-ABCDEF-01');
    expect(preview).not.toContain('a'.repeat(64));
    expect(preview).not.toContain('Wizualizacja');
  });

  it('renders the exempt rate, summary, and legal basis', () => {
    const source = Buffer.from(createKsefInvoicePdf().render({ invoice, xml: exemptXml })).toString('latin1');
    expect(source).toContain('(zw)');
    expect(source).toContain('Wartosc sprzedazy zwolnionej: 123.45 PLN');
    expect(source).toContain('VAT: 0.00 PLN');
    expect(source).toContain('Razem: 123.45 PLN');
    expect(source).toContain('Zwolnienie z VAT: art. 113 ust. 1 ustawy');
    expect(source).not.toContain('VAT zw%');
  });
});

it('includes every mixed-rate summary and paginates long position lists', () => {
  const xml = renderFa3Invoice({ invoiceNumber: 'FV/2026/000003', issueDate: '2026-10-08', generatedAt: '2026-10-08T10:00:00Z',
    seller: { nip: '5555555555', name: 'Seller', addressLine: '1 Simple St' }, buyer: null, productName: 'Bundle', grossAmountCents: 228000, discountCents: 0, vat: { kind: 'rate', percent: 5 },
    positions: Array.from({ length: 20 }, (_, index) => index % 2 === 0
      ? { name: `Printed material ${String(index)}`, grossCents: 10500, netCents: 10000, vatCents: 500, vat: { kind: 'rate' as const, percent: 5 as const } }
      : { name: `Download ${String(index)}`, grossCents: 12300, netCents: 10000, vatCents: 2300, vat: { kind: 'rate' as const, percent: 23 as const } }),
  });
  const source = new TextDecoder().decode(createKsefInvoicePdf().render({ invoice, xml }));
  expect(source).toContain('/Count 2');
  expect(source).toContain('VAT 5%: 50.00 PLN');
  expect(source).toContain('VAT 23%: 230.00 PLN');
  expect(source).toContain('Download 19');
});
