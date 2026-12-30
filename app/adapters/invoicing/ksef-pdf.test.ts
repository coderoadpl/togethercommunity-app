import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { renderFa3Invoice, type Invoice, type InvoicePosition, type KsefInvoiceData } from '#core/domain/index.js';
import { splitGrossByTreatment, type LineVatTreatment } from '#core/domain/cross-border-vat.js';

import { createKsefInvoicePdf, helveticaWidths, ksefVerificationUrl, wrapText } from './ksef-pdf.js';

const issuedKsef: KsefInvoiceData = {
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
};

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
  ksef: issuedKsef,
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

const eurRate = {
  source: 'NBP_A', currency: 'EUR', tableNumber: '245/A/NBP/2026', effectiveDate: '2026-12-18', rate: '4.2512', rateScaled: 42_512,
  taxPointDate: '2026-12-21', fetchedAt: '2026-12-21T09:00:00.000Z',
} as const;

const position = (name: string, grossCents: number, treatment: LineVatTreatment): InvoicePosition => ({
  name, grossCents, ...splitGrossByTreatment(grossCents, treatment), vat: { kind: 'rate', percent: 23 }, treatment,
});

const crossBorderXml = (positions: InvoicePosition[], buyer: Parameters<typeof renderFa3Invoice>[0]['buyer']) => renderFa3Invoice({
  invoiceNumber: 'FV/2026/000010',
  issueDate: '2026-12-21',
  generatedAt: '2026-12-21T10:00:00.000Z',
  seller: { nip: '5555555555', name: 'Yellow Boat Ltd.', addressLine: '1 Simple St, 00-001 Warsaw' },
  buyer,
  productName: positions[0]?.name ?? 'Item',
  grossAmountCents: positions.reduce((sum, line) => sum + line.grossCents, 0),
  discountCents: 0,
  vat: { kind: 'rate', percent: 23 },
  positions,
  currency: 'EUR',
  exchangeRate: eurRate,
});

const polishLetters = '\u0104\u0106\u0118\u0141\u0143\u00D3\u015A\u0179\u017B\u0105\u0107\u0119\u0142\u0144\u00F3\u015B\u017A\u017C';
const polishLetterBytes = [0xa5, 0xc6, 0xca, 0xa3, 0xd1, 0xd3, 0x8c, 0x8f, 0xaf, 0xb9, 0xe6, 0xea, 0xb3, 0xf1, 0xf3, 0x9c, 0x9f, 0xbf];
const fixtureUrl = 'https://qr-test.ksef.mf.gov.pl/invoice/5555555555/28-07-2026/qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqo';

const withRowNames = (names: string[], exempt = false): string => (exempt ? exemptXml : xml)
  .replace(/<FaWiersz>[\s\S]*?<\/FaWiersz>/u, names.map((name, index) =>
    `<FaWiersz><NrWierszaFa>${String(index + 1)}</NrWierszaFa><P_7>${name}</P_7><P_8A>unit</P_8A><P_8B>1</P_8B><P_9A>100.00</P_9A><P_11>100.00</P_11><P_12>${exempt ? 'zw' : '23'}</P_12></FaWiersz>`,
  ).join(''));

const decoded = (bytes: Uint8Array): string => new TextDecoder('windows-1250').decode(bytes);

const windows1250Codes = new Map(Array.from({ length: 224 }, (_, index) => [decoded(Uint8Array.of(index + 32)), index + 32] as const));

const textWidth = (text: string): number =>
  [...text].reduce((width, character) => width + (helveticaWidths[(windows1250Codes.get(character) ?? 32) - 32] ?? 0), 0) / 100;

const render = (invoiceXml: string, preview = false, issued: Invoice = invoice): Uint8Array =>
  createKsefInvoicePdf().render(preview ? { xml: invoiceXml, preview } : { invoice: issued, xml: invoiceXml });

const streamsOf = (bytes: Uint8Array): string[] =>
  [...decoded(bytes).matchAll(/\nstream\n([\s\S]*?)\nendstream/gu)].map(([, stream = '']) => stream);

const pdfStreams = (invoiceXml: string, preview = false): string[] => streamsOf(render(invoiceXml, preview));

const pageText = (stream: string) => [...stream.matchAll(/(\d+) (\d+) Td\n\(((?:\\.|[^\\)\n])*)\) Tj/gu)]
  .map(([, x, y, text = '']) => ({ x: Number(x), y: Number(y), text: text.replace(/\\([\\()])/gu, '$1') }));

const rectsOf = (stream: string) => [...stream.matchAll(/^(\d+) (\d+) (\d+) (\d+) re$/gmu)]
  .map(([, x, y, width, height]) => ({ x: Number(x), y: Number(y), width: Number(width), height: Number(height) }));

const pdfText = (invoiceXml: string, issued: Invoice = invoice) => streamsOf(render(invoiceXml, false, issued))
  .flatMap((stream, page) => pageText(stream).map((line) => ({ page, ...line })));

describe('KSeF invoice PDF', () => {
  it('keeps the short invoice byte-identical to the recorded output', () => {
    const bytes = createKsefInvoicePdf().render({ invoice, xml });
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('071a59ab0e7aa8cc0a676f4cd48fa827a3822462479db254bdad8bdc1424b94e');
  });

  it('decodes XML entities once so literal entity sequences round-trip verbatim', () => {
    const encodedXml = renderFa3Invoice({
      invoiceNumber: 'FV/2026/000004',
      issueDate: '2026-07-28',
      generatedAt: '2026-07-28T09:00:00.000Z',
      seller: {
        nip: '5555555555',
        name: 'A & B <C> "D" \'E\'',
        addressLine: '1 Simple St, 00-001 Warsaw',
      },
      buyer: {
        nip: '1111111111',
        name: 'Buyer &amp; Co',
        addressLine: '2 Long St, 30-001 Krakow',
      },
      productName: '&lt; &gt; &quot; &apos; &amp;',
      grossAmountCents: 12300,
      discountCents: 0,
      vat: { kind: 'rate', percent: 23 },
    });
    const lines = pdfText(encodedXml).map(({ text }) => text);
    expect(lines).toContain('A & B <C> "D" \'E\'');
    expect(lines).toContain('Buyer &amp; Co');
    expect(lines).toContain('&lt; &gt; &quot; &apos; &amp;');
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
    const glyphWidths = Array<number>(224).fill(200);
    expect(wrapText('W', 1, glyphWidths)).toEqual(['W']);
    expect(wrapText('Wi', 1, glyphWidths)).toEqual(['W', 'i']);
  });

  it('measures Polish letters at their encoded positions when wrapping', () => {
    const glyphWidths = Array<number>(224).fill(0);
    glyphWidths[0xb9 - 32] = 1000;
    expect(wrapText('\u0105a\u0105', 15, glyphWidths)).toEqual(['\u0105a', '\u0105']);
    expect(wrapText('aaaa', 15, glyphWidths)).toEqual(['aaaa']);
  });

  it('splits a 60-character word without dropping characters after encoding or PDF escaping', () => {
    const word = 'a\u00E9(\\)b'.repeat(10);
    const lines = pdfText(withRowNames([word])).filter(({ x, text }) => x === 75 && text !== 'Nazwa');
    expect(lines.map(({ text }) => text.length)).toEqual([40, 20]);
    expect(lines.map(({ text }) => text).join('')).toBe(word);
  });

  it('encodes Polish letters as single bytes through a Differences encoding shared by both fonts', () => {
    const bytes = render(withRowNames([polishLetters]));
    const source = Buffer.from(bytes).toString('latin1');
    expect(source).toContain(`(${String.fromCharCode(...polishLetterBytes)}) Tj`);
    expect(source).toContain('<< /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [140 /Sacute 143 /Zacute 156 /sacute 159 /zacute 163 /Lslash 165 /Aogonek 175 /Zdotaccent 179 /lslash 185 /aogonek 191 /zdotaccent 198 /Cacute 202 /Eogonek 209 /Nacute 230 /cacute 234 /eogonek 241 /nacute] >>');
    expect(source).toMatch(/\/BaseFont \/Helvetica \/Encoding (\d+) 0 R >>[\s\S]*\/BaseFont \/Helvetica-Bold \/Encoding \1 0 R >>/u);
    expect(pdfText(withRowNames([polishLetters])).find(({ x, text }) => x === 75 && text !== 'Nazwa')?.text).toBe(polishLetters);
    expect(decoded(bytes)).toContain('Ilo\u015B\u0107');
    expect(decoded(bytes)).toContain('Warto\u015B\u0107');
  });

  it('keeps encodable characters, decomposes accented ones and drops the rest', () => {
    const lines = pdfText(withRowNames(['\u0151 \u20AC \u4E2D x\u0301'])).filter(({ x, text }) => x === 75 && text !== 'Nazwa');
    expect(lines.map(({ text }) => text)).toEqual(['o \u20AC  x']);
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
      expect(rectsOf(first)).toEqual([]);
      const lines = pageText(second);
      expect(lines).toContainEqual({ x: 330, y: 790, text: 'Podsumowanie VAT' });
      expect(lines).toContainEqual({ x: 330, y: 750, text: exempt ? 'VAT: 0.00 PLN' : 'VAT 23%: 23.00 PLN' });
      expect(lines).toContainEqual({ x: 330, y: 726, text: exempt ? 'Razem: 123.45 PLN' : 'Razem brutto: 123.00 PLN' });
      if (exempt) {
        expect(lines).toContainEqual({ x: 45, y: 685, text: 'Zwolnienie z VAT: art. 113 ust. 1 ustawy' });
      }
      expect(lines.at(-1)?.y).toBe(preview ? (exempt ? 685 : 726) : 427);
      if (!preview) {
        expect(lines.at(-1)?.text).toBe('5555555555-20260728-ABCDEF-01');
        expect(Math.min(...rectsOf(second).map(({ y }) => y))).toBe(447);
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

  it('prints the second address line of both parties under the first', () => {
    const lines = pdfText(xml
      .replace('<AdresL1>1 Simple St, 00-001 Warsaw</AdresL1>', '<AdresL1>1 Simple St</AdresL1><AdresL2>00-001 Warsaw</AdresL2>')
      .replace('<AdresL1>2 Long St, 30-001 Krakow</AdresL1>', '<AdresL1>2 Long St</AdresL1><AdresL2>30-001 Krakow</AdresL2>'));
    expect(lines).toContainEqual({ page: 0, x: 45, y: 670, text: '1 Simple St' });
    expect(lines).toContainEqual({ page: 0, x: 45, y: 658, text: '00-001 Warsaw' });
    expect(lines).toContainEqual({ page: 0, x: 310, y: 670, text: '2 Long St' });
    expect(lines).toContainEqual({ page: 0, x: 310, y: 658, text: '30-001 Krakow' });
    expect(lines.find(({ text }) => text === 'Nazwa')?.y).toBe(613);
  });

  it('renders deterministic A4 bytes with FA(3) parties, positions, VAT and verification note', () => {
    const renderer = createKsefInvoicePdf();
    const first = renderer.render({ invoice, xml });
    const second = renderer.render({ invoice, xml });
    const source = decoded(first);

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
    const banner = 'PODGL\u0104D - NIE WYS\u0141ANO DO KSeF';
    const issuedWithoutSaleDate = decoded(render(xml));
    expect(issuedWithoutSaleDate).not.toContain('Data sprzeda\u017Cy:');
    expect(issuedWithoutSaleDate).not.toContain(banner);
    const issued = decoded(render(laterXml));
    const previewBytes = render(laterXml.replace('FV/2026/000001', 'PREVIEW/2026/000000'), true);
    const preview = decoded(previewBytes);
    expect(issued).toContain('Data sprzeda\u017Cy: 2026-07-26');
    expect(preview).toContain('Data sprzeda\u017Cy: 2026-07-26');
    expect(issued).toContain('5555555555-20260728-ABCDEF-01');
    expect(issued).toContain('a'.repeat(64));
    expect(issued).not.toContain(banner);
    expect(preview).toContain(banner);
    expect(preview).toContain('PREVIEW/2026/000000');
    expect(preview).not.toContain('5555555555-20260728-ABCDEF-01');
    expect(preview).not.toContain('a'.repeat(64));
    expect(preview).not.toContain('Wizualizacja');
    expect(preview).not.toContain('ksef.mf.gov.pl');
    expect(streamsOf(previewBytes).flatMap(rectsOf)).toEqual([]);
  });

  it('draws the verification code with its URL and KSeF number on an issued invoice', () => {
    const [page = ''] = pdfStreams(xml);
    const rects = rectsOf(page);
    const lines = pageText(page);
    const label = lines.filter(({ text }) => text === '5555555555-20260728-ABCDEF-01').at(-1);
    const urlStart = lines.findIndex(({ text }) => text.startsWith('https://'));
    const urlEnd = lines.findIndex(({ text }) => text.startsWith('SHA-256 XML: '));
    const urlText = lines.slice(urlStart, urlEnd).map(({ text }) => text).join('');
    const left = Math.min(...rects.map(({ x }) => x));
    const right = Math.max(...rects.map(({ x, width }) => x + width));
    const top = Math.max(...rects.map(({ y, height }) => y + height));
    const bottom = Math.min(...rects.map(({ y }) => y));

    expect(rects.length).toBeGreaterThan(100);
    expect(rects.every(({ height, width }) => height === 3 && width % 3 === 0)).toBe(true);
    expect([left, right - left, top - bottom]).toEqual([45, 123, 123]);
    expect(page).toContain('0 g\n');
    expect(page).toMatch(/ re\nf\n/u);
    expect(urlText).toBe(fixtureUrl);
    expect(label).toMatchObject({ x: 45, y: bottom - 20 });
    expect(lines.every(({ x, y }) => x >= right || y < bottom || y > top)).toBe(true);
  });

  it('omits the verification code until KSeF assigns a number', () => {
    const pending: Invoice = { ...invoice, status: 'requested', ksef: { ...issuedKsef, state: 'processing', ksefNumber: null } };
    const streams = streamsOf(render(xml, false, pending));
    const source = streams.join('\n');
    expect(streams.flatMap(rectsOf)).toEqual([]);
    expect(source).not.toContain('ksef.mf.gov.pl');
    expect(source).not.toContain('OFFLINE');
    expect(source).not.toContain('Zweryfikuj numer KSeF');
    expect(streams.flatMap(pageText).map(({ text }) => text)).toContain('Oczekuje na przyj\u0119cie w KSeF');
    expect(streams.flatMap(pageText).map(({ text }) => text).join(' ')).toContain('Numer KSeF i kod weryfikacyjny pojawi\u0105 si\u0119 po przyj\u0119ciu faktury');
  });

  it('points to the KSeF number when the verification address cannot be built', () => {
    const unverifiable: Invoice = { ...invoice, ksef: { ...issuedKsef, xmlSha256: 'not-a-hash' } };
    const streams = streamsOf(render(xml, false, unverifiable));
    expect(streams.flatMap(rectsOf)).toEqual([]);
    expect(streams.flatMap(pageText).map(({ text }) => text).join(' ')).toContain('Zweryfikuj numer KSeF w systemie Ministerstwa Finans\u00F3w.');
  });

  it('omits the verification code when the invoice holds no XML hash', () => {
    const held: Invoice = {
      ...invoice,
      status: 'requested',
      ksef: { ...issuedKsef, state: 'held', p2: null, issueDate: null, xmlArtifactKey: null, xmlByteSize: null, xmlSha256: null, ksefNumber: null },
    };
    const streams = streamsOf(render(xml, false, held));
    expect(streams.flatMap(rectsOf)).toEqual([]);
    expect(streams.join('\n')).not.toContain('ksef.mf.gov.pl');
    expect(streams.flatMap(pageText).map(({ text }) => text).join(' ')).toContain('Ministerstwa Finans\u00F3w');
  });

  it('renders the exempt rate, summary, and legal basis', () => {
    const source = decoded(render(exemptXml));
    expect(source).toContain('(zw)');
    expect(source).toContain('Warto\u015B\u0107 sprzeda\u017Cy zwolnionej: 123.45 PLN');
    expect(source).toContain('VAT: 0.00 PLN');
    expect(source).toContain('Razem: 123.45 PLN');
    expect(source).toContain('Zwolnienie z VAT: art. 113 ust. 1 ustawy');
    expect(source).not.toContain('VAT zw%');
  });

  it('prints the invoice currency, its exchange rate and the destination-rate summaries in the preview and the issued PDF', () => {
    const ossXml = crossBorderXml([
      position('Course', 4900, { kind: 'domestic', vat: { kind: 'rate', percent: 23 }, procedure: 'WSTO_EE' }),
      position('Ebook', 1000, { kind: 'oss', country: 'DE', basisPoints: 1900 }),
      position('Workbook', 2000, { kind: 'oss', country: 'FI', basisPoints: 2550 }),
    ], { country: 'DE', nip: null, name: 'Jane Doe', addressLine: 'Beispielstrasse 1, 10115 Berlin' });
    for (const preview of [true, false]) {
      const lines = streamsOf(render(ossXml, preview)).flatMap((stream) => pageText(stream)).map(({ text }) => text);
      expect(lines).toEqual(expect.arrayContaining([
        'Waluta: EUR; kurs: NBP tabela 245/A/NBP/2026 z dnia 2026-12-18: 1 EUR =',
        '4.2512 PLN',
        'Netto: 39.84 EUR',
        'VAT 23%: 9.16 EUR (38.94 PLN)',
        'Procedura szczeg\u00F3lna OSS: 24.34 EUR',
        'VAT: 5.66 EUR',
        'OSS 19%: netto 8.40 EUR',
        'OSS 25.5%: netto 15.94 EUR',
        '19% OSS',
        '25.5% OSS',
        'Razem brutto: 79.00 EUR',
      ]));
      expect(lines.filter((text) => /^(Netto|VAT|Procedura|OSS|Razem).* PLN$/u.test(text))).toEqual([]);
    }
  });

  it('prints the EU VAT identifier of a business buyer without a Polish NIP and the treatment code of each row', () => {
    const reverseChargeXml = crossBorderXml(
      [position('Course', 4900, { kind: 'reverse_charge' })],
      { country: 'DE', nip: null, vatId: { prefix: 'DE', number: '123456789' }, name: 'Example GmbH', addressLine: 'Beispielstrasse 1, 10115 Berlin' },
    );
    for (const preview of [true, false]) {
      const lines = streamsOf(render(reverseChargeXml, preview)).flatMap((stream) => pageText(stream)).map(({ text }) => text);
      expect(lines).toEqual(expect.arrayContaining(['VAT UE: DE123456789', 'np II', 'Us\u0142ugi z art. 100 ust. 1 pkt 4 ustawy: 49.00 EUR']));
      expect(lines).not.toContain('bez NIP');
      expect(lines).not.toContain('np II%');
    }
  });

  it('prints every FA(3) summary field present in the XML', () => {
    const totals = [
      '<P_13_4>4.00</P_13_4><P_14_4>0.32</P_14_4>',
      '<P_13_5>5.00</P_13_5><P_14_5>1.15</P_14_5>',
      '<P_13_6_1>61.00</P_13_6_1>',
      '<P_13_6_2>62.00</P_13_6_2>',
      '<P_13_6_3>63.00</P_13_6_3>',
      '<P_13_8>8.00</P_13_8>',
      '<P_13_9>9.00</P_13_9>',
      '<P_13_10>10.00</P_13_10>',
      '<P_13_11>11.00</P_13_11>',
    ].join('');
    const lines = pdfText(xml.replace('<P_15>', `${totals}<P_15>`)).map(({ text }) => text);
    expect(lines).toEqual(expect.arrayContaining([
      'Netto: 100.00 PLN',
      'VAT 23%: 23.00 PLN',
      'Rycza\u0142t dla taks\u00F3wek: 4.00 PLN',
      'VAT: 0.32 PLN',
      'Procedura szczeg\u00F3lna OSS: 5.00 PLN',
      'VAT: 1.15 PLN',
      'Stawka 0% w kraju: 61.00 PLN',
      'Stawka 0% WDT: 62.00 PLN',
      'Stawka 0% eksport: 63.00 PLN',
      'VAT 0%: 0.00 PLN',
      'Dostawa poza terytorium kraju: 8.00 PLN',
      'Us\u0142ugi z art. 100 ust. 1 pkt 4 ustawy: 9.00 PLN',
      'VAT: np',
      'Odwrotne obci\u0105\u017Cenie: 10.00 PLN',
      'VAT: oo',
      'Procedura mar\u017Cy: 11.00 PLN',
    ]));
    expect(lines.filter((text) => text !== 'VAT' && text.startsWith('VAT'))).toHaveLength(9);
  });

  it('prints the payment due date and form when the XML carries them', () => {
    const payment = '<Platnosc><TerminPlatnosci><Termin>2026-08-11</Termin></TerminPlatnosci><FormaPlatnosci>6</FormaPlatnosci></Platnosc>';
    const lines = pdfText(xml.replace('</Fa>', `${payment}</Fa>`));
    expect(lines).toContainEqual({ page: 0, x: 45, y: 500, text: 'P\u0142atno\u015B\u0107' });
    expect(lines).toContainEqual({ page: 0, x: 45, y: 478, text: 'Termin p\u0142atno\u015Bci: 2026-08-11' });
    expect(lines).toContainEqual({ page: 0, x: 45, y: 460, text: 'Forma p\u0142atno\u015Bci: przelew' });
    const other = pdfText(xml.replace('</Fa>', '<Platnosc><PlatnoscInna>1</PlatnoscInna><OpisPlatnosci>Barter</OpisPlatnosci></Platnosc></Fa>'));
    expect(other.map(({ text }) => text)).toContain('Forma p\u0142atno\u015Bci: Barter');
    expect(pdfText(xml).map(({ text }) => text)).not.toContain('P\u0142atno\u015B\u0107');
  });

  it('wraps long payment lines inside their column and moves the footer below them', () => {
    const description = Array.from({ length: 25 }, (_, index) => `Barter${String(index % 10)}`).join(' ').padEnd(200, 'x');
    const dueDates = ['2026-08-11', '2026-08-18', '2026-08-25', '2026-09-01', '2026-09-08', '2026-09-15'];
    const payment = `<Platnosc>${dueDates.map((date) => `<TerminPlatnosci><Termin>${date}</Termin></TerminPlatnosci>`).join('')}<PlatnoscInna>1</PlatnoscInna><OpisPlatnosci>${description}</OpisPlatnosci></Platnosc>`;
    const bytes = render(xml.replace('</Fa>', `${payment}</Fa>`));
    const lines = streamsOf(bytes).flatMap(pageText);
    const titleY = lines.find(({ text }) => text === 'P\u0142atno\u015B\u0107')?.y ?? 0;
    const footerY = lines.find(({ text }) => text.startsWith('Razem brutto'))?.y ?? 0;
    const between = ({ y }: { y: number }) => y < titleY && y > footerY;
    const paymentBody = lines.filter((line) => line.x === 45 && between(line));
    const vatLines = lines.filter((line) => line.x === 330 && between(line));
    const lastPaymentY = paymentBody.at(-1)?.y ?? 0;
    const ruleYs = streamsOf(bytes).flatMap((stream) => [...stream.matchAll(/^45 (\d+) m 550 \d+ l S$/gmu)].map(([, y]) => Number(y)));

    expect(description).toHaveLength(200);
    expect(paymentBody.length).toBeGreaterThan(3);
    expect(paymentBody.every(({ text }) => textWidth(text) <= 270)).toBe(true);
    expect(paymentBody.map(({ text }) => text).join(' ')).toBe(`Termin p\u0142atno\u015Bci: ${dueDates.join(', ')} Forma p\u0142atno\u015Bci: ${description}`);
    expect(paymentBody.map(({ y }) => y)).toEqual(paymentBody.map((_, index) => titleY - 22 - index * 18));
    expect(vatLines.length).toBeGreaterThan(0);
    expect(paymentBody.every((line) => vatLines.every((vat) => vat.y !== line.y || line.x + textWidth(line.text) < vat.x))).toBe(true);
    expect(lastPaymentY - footerY).toBeGreaterThanOrEqual(24);
    expect(ruleYs.filter((y) => y < titleY).every((y) => y < footerY)).toBe(true);
    expect(lines.find(({ text }) => text === 'NUMER KSeF')?.y).toBeLessThan(footerY);
  });

  it.each(['constructor', 'toString', '__proto__'])('ignores the inherited key %s as a payment form', (form) => {
    const withDescription = pdfText(xml.replace('</Fa>', `<Platnosc><FormaPlatnosci>${form}</FormaPlatnosci><OpisPlatnosci>Barter</OpisPlatnosci></Platnosc></Fa>`));
    expect(withDescription.map(({ text }) => text)).toContain('Forma p\u0142atno\u015Bci: Barter');
    const bare = pdfText(xml.replace('</Fa>', `<Platnosc><FormaPlatnosci>${form}</FormaPlatnosci></Platnosc></Fa>`));
    expect(bare.map(({ text }) => text).filter((text) => text.startsWith('Forma p\u0142atno\u015Bci'))).toEqual([]);
  });

  it.each([
    { label: 'an invoice-level form code', invoiceLevel: '<FormaPlatnosci>6</FormaPlatnosci>', expected: 'przelew' },
    { label: 'an invoice-level description', invoiceLevel: '<PlatnoscInna>1</PlatnoscInna><OpisPlatnosci>Barter</OpisPlatnosci>', expected: 'Barter' },
  ])('prints $label instead of the form of a partial payment', ({ invoiceLevel, expected }) => {
    const partial = '<ZnacznikZaplatyCzesciowej>1</ZnacznikZaplatyCzesciowej><ZaplataCzesciowa><KwotaZaplatyCzesciowej>50.00</KwotaZaplatyCzesciowej><DataZaplatyCzesciowej>2026-07-28</DataZaplatyCzesciowej><FormaPlatnosci>1</FormaPlatnosci></ZaplataCzesciowa>';
    const lines = pdfText(xml.replace('</Fa>', `<Platnosc>${partial}${invoiceLevel}</Platnosc></Fa>`)).map(({ text }) => text);
    expect(lines.filter((text) => text.startsWith('Forma p\u0142atno\u015Bci'))).toEqual([`Forma p\u0142atno\u015Bci: ${expected}`]);
  });
});

describe('KSeF verification URL', () => {
  it('builds the published test URL from the hash bytes', () => {
    const hash = 'UtQp9Gpc51y-u3xApZjIjgkpZ01js-J8KflSPW8WzIE';
    expect(ksefVerificationUrl({
      environment: 'test',
      sellerNip: '1111111111',
      issueDate: '2026-02-01',
      xmlSha256Hex: Buffer.from(hash, 'base64url').toString('hex'),
    })).toBe(`https://qr-test.ksef.mf.gov.pl/invoice/1111111111/01-02-2026/${hash}`);
  });

  it('uses the production host for production invoices', () => {
    expect(ksefVerificationUrl({ environment: 'production', sellerNip: '5555555555', issueDate: '2026-07-28', xmlSha256Hex: 'a'.repeat(64) }))
      .toBe(fixtureUrl.replace('qr-test.', 'qr.'));
  });

  it.each([
    { label: 'a short NIP', sellerNip: '555555555', issueDate: '2026-07-28', xmlSha256Hex: 'a'.repeat(64) },
    { label: 'a missing date', sellerNip: '5555555555', issueDate: '', xmlSha256Hex: 'a'.repeat(64) },
    { label: 'an uppercase hash', sellerNip: '5555555555', issueDate: '2026-07-28', xmlSha256Hex: 'A'.repeat(64) },
  ])('returns null for $label', ({ sellerNip, issueDate, xmlSha256Hex }) => {
    expect(ksefVerificationUrl({ environment: 'test', sellerNip, issueDate, xmlSha256Hex })).toBeNull();
  });
});

it('includes every mixed-rate summary and paginates long position lists', () => {
  const xml = renderFa3Invoice({ invoiceNumber: 'FV/2026/000003', issueDate: '2026-10-08', generatedAt: '2026-10-08T10:00:00Z',
    seller: { nip: '5555555555', name: 'Seller', addressLine: '1 Simple St' }, buyer: null, productName: 'Bundle', grossAmountCents: 228000, discountCents: 0, vat: { kind: 'rate', percent: 5 },
    positions: Array.from({ length: 20 }, (_, index) => index % 2 === 0
      ? { name: `Printed material ${String(index)}`, grossCents: 10500, netCents: 10000, vatCents: 500, vat: { kind: 'rate' as const, percent: 5 as const } }
      : { name: `Download ${String(index)}`, grossCents: 12300, netCents: 10000, vatCents: 2300, vat: { kind: 'rate' as const, percent: 23 as const } }),
  });
  const source = decoded(createKsefInvoicePdf().render({ invoice, xml }));
  expect(source).toContain('/Count 2');
  expect(source).toContain('VAT 5%: 50.00 PLN');
  expect(source).toContain('VAT 23%: 230.00 PLN');
  expect(source).toContain('Download 19');
});
