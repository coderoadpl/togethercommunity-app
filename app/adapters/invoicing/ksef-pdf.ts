import QRCode from 'qrcode';
import { z } from 'zod';

import type { Invoice } from '#core/domain/index.js';
import type { KsefInvoicePdf } from '#core/server/index.js';

const decodeXml = (value: string): string =>
  value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'");

const section = (xml: string, tag: string): string =>
  new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, 'u').exec(xml)?.[0] ?? '';

const sections = (xml: string, tag: string): string[] =>
  [...xml.matchAll(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, 'gu'))]
    .map((match) => match[0]);

const values = (xml: string, tag: string): string[] =>
  [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'gu'))]
    .map((match) => decodeXml(match[1] ?? ''));

const value = (xml: string, tag: string): string => values(xml, tag)[0] ?? '';

const polishGlyphs = [
  ['Ś', 0x8c, 'Sacute'], ['Ź', 0x8f, 'Zacute'], ['ś', 0x9c, 'sacute'], ['ź', 0x9f, 'zacute'],
  ['Ł', 0xa3, 'Lslash'], ['Ą', 0xa5, 'Aogonek'], ['Ż', 0xaf, 'Zdotaccent'], ['ł', 0xb3, 'lslash'],
  ['ą', 0xb9, 'aogonek'], ['ż', 0xbf, 'zdotaccent'], ['Ć', 0xc6, 'Cacute'], ['Ę', 0xca, 'Eogonek'],
  ['Ń', 0xd1, 'Nacute'], ['ć', 0xe6, 'cacute'], ['ę', 0xea, 'eogonek'], ['ń', 0xf1, 'nacute'],
] as const;
const winAnsiFrom0x80 = [
  '\u20AC', '', '\u201A', '\u0192', '\u201E', '\u2026', '\u2020', '\u2021', '\u02C6', '\u2030', '\u0160', '\u2039', '\u0152', '', '\u017D', '',
  '', '\u2018', '\u2019', '\u201C', '\u201D', '\u2022', '\u2013', '\u2014', '\u02DC', '\u2122', '\u0161', '\u203A', '\u0153', '', '\u017E', '\u0178',
];
const firstPrintableCode = 0x20;
const characterAtCode = Array.from({ length: 256 }, (_, code): string => {
  const polish = polishGlyphs.find(([, glyphCode]) => glyphCode === code);
  if (polish !== undefined) return polish[0];
  if (code < firstPrintableCode || code === 0x7f) return '';
  return code >= 0x80 && code < 0xa0 ? winAnsiFrom0x80[code - 0x80] ?? '' : String.fromCharCode(code);
});
const codeOfCharacter = new Map(characterAtCode.flatMap((character, code): Array<[string, number]> => character === '' ? [] : [[character, code]]));
const fontEncoding = `<< /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [${polishGlyphs
  .toSorted(([, left], [, right]) => left - right)
  .map(([, code, glyph]) => `${String(code)} /${glyph}`)
  .join(' ')}] >>`;

const encodedCharacter = (character: string): number[] => {
  const code = codeOfCharacter.get(character);
  if (code !== undefined) return [code];
  return [...character.normalize('NFKD')].flatMap((part) => {
    const fallback = codeOfCharacter.get(part);
    return fallback === undefined ? [] : [fallback];
  });
};

const encoded = (text: string): number[] => [...text.normalize('NFC')].flatMap(encodedCharacter);

const printable = (text: string): string => encoded(text).map((code) => characterAtCode[code] ?? '').join('');

const pdfString = (text: string): string =>
  encoded(text).map((code) => {
    const character = String.fromCharCode(code);
    return character === '\\' || character === '(' || character === ')' ? `\\${character}` : character;
  }).join('');

interface TextLine {
  x: number;
  y: number;
  text: string;
  size?: number;
  bold?: boolean;
}

interface FilledRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const helveticaWidths = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 0,
  556, 0, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 667, 0, 611, 611,
  0, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 333, 500, 0, 500, 500,
  278, 333, 556, 556, 556, 667, 260, 556, 333, 737, 370, 556, 584, 333, 737, 611,
  400, 584, 333, 222, 333, 556, 537, 278, 333, 556, 365, 556, 834, 834, 834, 500,
  667, 667, 667, 667, 667, 667, 722, 722, 667, 667, 667, 667, 278, 278, 278, 278,
  722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
  556, 556, 556, 556, 556, 556, 500, 500, 556, 556, 556, 556, 278, 278, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500,
];
const helveticaBoldWidths = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584, 0,
  556, 0, 278, 556, 500, 1000, 556, 556, 333, 1000, 667, 333, 667, 0, 611, 611,
  0, 278, 278, 500, 500, 350, 556, 1000, 333, 1000, 556, 333, 556, 0, 500, 500,
  278, 333, 556, 611, 556, 722, 280, 556, 333, 737, 370, 556, 584, 333, 737, 611,
  400, 584, 333, 278, 333, 611, 556, 278, 333, 556, 365, 556, 834, 834, 834, 500,
  722, 722, 722, 722, 722, 722, 722, 722, 667, 667, 667, 667, 278, 278, 278, 278,
  722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 278, 278,
  611, 611, 611, 611, 611, 611, 611, 584, 611, 611, 611, 611, 611, 556, 611, 556,
];
const defaultFontSize = 10;
const fontUnitsPerPoint = 1000 / defaultFontSize;
const lineStep = 12;
const pageTop = 790;
const pageStride = 745;
const rowStep = 24;
const qrModule = 3;
const qrQuietZone = 4 * qrModule;
const paymentLineWidth = 270;
const paymentLineStep = 18;
const paymentFooterGap = 48;

export const wrapText = (text: string, width: number, glyphWidths: readonly number[], characterLimit = Infinity): string[] => {
  const line = printable(text);
  if (line.trim() === '') return [''];
  const lines: string[] = [];
  for (let start = 0; start < line.length;) {
    let end = start;
    let lastBreak = start;
    let advance = 0;
    while (end < line.length && (end === start || end - start < characterLimit)) {
      advance += glyphWidths[(codeOfCharacter.get(line.charAt(end)) ?? 0) - firstPrintableCode] ?? 0;
      if (end > start && advance > width * fontUnitsPerPoint) break;
      end += 1;
      if (line[end - 1] === ' ') lastBreak = end;
    }
    if (end < line.length && line[end] !== ' ' && lastBreak > start) end = lastBreak;
    if (start === 0 && end === line.length) return [line];
    const part = line.slice(start, end).trim();
    if (part !== '') lines.push(part);
    start = end;
    while (line[start] === ' ') start += 1;
  }
  return lines;
};

const wrapSized = (text: string, width: number, size: number): string[] =>
  wrapText(text, width * defaultFontSize / size, helveticaWidths);

const verificationInputSchema = z.object({
  environment: z.enum(['test', 'production']),
  sellerNip: z.string().regex(/^\d{10}$/u),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  xmlSha256Hex: z.string().regex(/^[a-f0-9]{64}$/u),
});

const verificationHosts = { test: 'qr-test.ksef.mf.gov.pl', production: 'qr.ksef.mf.gov.pl' } as const;

export const ksefVerificationUrl = (input: z.input<typeof verificationInputSchema>): string | null => {
  const parsed = verificationInputSchema.safeParse(input);
  if (!parsed.success) return null;
  const { environment, sellerNip, issueDate, xmlSha256Hex } = parsed.data;
  const [year, month, day] = issueDate.split('-');
  const hash = Buffer.from(xmlSha256Hex, 'hex').toString('base64url');
  return `https://${verificationHosts[environment]}/invoice/${sellerNip}/${day ?? ''}-${month ?? ''}-${year ?? ''}/${hash}`;
};

const qrRects = (url: string, x: number, top: number): FilledRect[] => {
  const { modules } = QRCode.create(url, { errorCorrectionLevel: 'M' });
  return Array.from({ length: modules.size }, (_, row) => row).flatMap((row) => {
    const runs: FilledRect[] = [];
    for (let column = 0; column < modules.size; column += 1) {
      if (modules.get(row, column) === 0) continue;
      let end = column;
      while (end + 1 < modules.size && modules.get(row, end + 1) !== 0) end += 1;
      runs.push({ x: x + column * qrModule, y: top - (row + 1) * qrModule, width: (end - column + 1) * qrModule, height: qrModule });
      column = end;
    }
    return runs;
  });
};

const stackedText = (lines: string[], x: number, y: number, bold = false): TextLine[] =>
  lines.map((text, index) => ({ x, y: y - index * lineStep, text, bold }));

const partyBlock = (x: number, width: number, title: string, name: string, nip: string, addressLines: string[]) => {
  const names = wrapText(name, width, helveticaBoldWidths);
  const addresses = addressLines.flatMap((address) => wrapText(address, width, helveticaWidths));
  const nameExtra = (names.length - 1) * lineStep;
  const lines: TextLine[] = [
    { x, y: 720, text: title, size: 9, bold: true },
    ...stackedText(names, x, 702, true),
    { x, y: 686 - nameExtra, text: nip },
    ...stackedText(addresses, x, 670 - nameExtra),
  ];
  return { lines, extraHeight: nameExtra + (addresses.length - 1) * lineStep };
};

const partyAddress = (party: string): string[] =>
  [value(party, 'AdresL1'), value(party, 'AdresL2')].filter((line, index) => index === 0 || line !== '');

const taxedSummaries = [
  { field: '1', rates: ['23', '22'] },
  { field: '2', rates: ['8', '7'] },
  { field: '3', rates: ['5'] },
] as const;

const otherSummaries = [
  { field: '4', label: 'Ryczałt dla taksówek', vat: 'P_14_4' },
  { field: '5', label: 'Procedura szczególna OSS', vat: 'P_14_5' },
  { field: '6_1', label: 'Stawka 0% w kraju', vat: '0%' },
  { field: '6_2', label: 'Stawka 0% WDT', vat: '0%' },
  { field: '6_3', label: 'Stawka 0% eksport', vat: '0%' },
  { field: '7', label: 'Wartość sprzedaży zwolnionej', vat: 'zw' },
  { field: '8', label: 'Dostawa poza terytorium kraju', vat: 'np' },
  { field: '9', label: 'Usługi z art. 100 ust. 1 pkt 4 ustawy', vat: 'np' },
  { field: '10', label: 'Odwrotne obciążenie', vat: 'oo' },
  { field: '11', label: 'Procedura marży', vat: null },
] as const;

const paymentForms: ReadonlyMap<string, string> = new Map([
  ['1', 'gotówka'],
  ['2', 'karta'],
  ['3', 'bon'],
  ['4', 'czek'],
  ['5', 'kredyt'],
  ['6', 'przelew'],
  ['7', 'mobilna'],
]);

const centsOf = (amount: string): number => {
  const [whole = '0', fraction = ''] = amount.replace('-', '').split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2));
  return amount.startsWith('-') ? -cents : cents;
};

const amountOf = (cents: number): string =>
  `${cents < 0 ? '-' : ''}${String(Math.floor(Math.abs(cents) / 100))}.${String(Math.abs(cents) % 100).padStart(2, '0')}`;

const destinationRateSummaries = (rows: ReadonlyArray<{ destinationRate: string; net: string }>, currency: string): Array<[string, null]> => {
  const netByRate = new Map<string, number>();
  for (const row of rows) {
    if (row.destinationRate !== '') netByRate.set(row.destinationRate, (netByRate.get(row.destinationRate) ?? 0) + centsOf(row.net));
  }
  return [...netByRate].map(([rate, cents]): [string, null] => [`OSS ${rate}%: netto ${amountOf(cents)} ${currency}`, null]);
};

const vatSummaryLines = (xml: string, rows: ReadonlyArray<{ vat: string; destinationRate: string; net: string }>, currency: string): Array<[string, string | null]> => {
  const totals = section(xml, 'Fa').replace(/<FaWiersz>[\s\S]*?<\/FaWiersz>/gu, '');
  const has = (field: string) => values(totals, `P_13_${field}`).length > 0;
  const inPln = (field: string) => {
    const pln = value(totals, `P_14_${field}W`);
    return currency === 'PLN' || pln === '' ? '' : ` (${pln} PLN)`;
  };
  return [
    ...taxedSummaries.filter(({ field }) => has(field)).map(({ field, rates }): [string, string] => [
      `Netto: ${value(totals, `P_13_${field}`)} ${currency}`,
      `VAT ${rows.find((row) => rates.some((rate) => rate === row.vat))?.vat ?? rates[0]}%: ${value(totals, `P_14_${field}`)} ${currency}${inPln(field)}`,
    ]),
    ...otherSummaries.filter(({ field }) => has(field)).flatMap(({ field, label, vat }): Array<[string, string | null]> => [
      [
        `${label}: ${value(totals, `P_13_${field}`)} ${currency}`,
        vat === null ? null
          : vat === 'zw' ? `VAT: 0.00 ${currency}`
            : vat === '0%' ? `VAT 0%: 0.00 ${currency}`
              : vat === 'np' || vat === 'oo' ? `VAT: ${vat}`
                : `VAT: ${value(totals, vat)} ${currency}`,
      ],
      ...(field === '5' ? destinationRateSummaries(rows, currency) : []),
    ]),
  ];
};

const rateLabel = (row: { vat: string; destinationRate: string }): string => {
  if (row.destinationRate !== '') return `${row.destinationRate}% OSS`;
  return /^\d+(\.\d+)?$/u.test(row.vat) ? `${row.vat}%` : row.vat;
};

const paymentLines = (xml: string): string[] => {
  const payment = section(xml, 'Platnosc');
  const invoiceLevelPayment = payment.replace(/<ZaplataCzesciowa>[\s\S]*?<\/ZaplataCzesciowa>/gu, '');
  const dueDates = values(payment, 'Termin');
  const form = paymentForms.get(value(invoiceLevelPayment, 'FormaPlatnosci')) ?? value(invoiceLevelPayment, 'OpisPlatnosci');
  return [
    ...(dueDates.length === 0 ? [] : [`Termin płatności: ${dueDates.join(', ')}`]),
    ...(form === '' ? [] : [`Forma płatności: ${form}`]),
  ].flatMap((line) => wrapText(line, paymentLineWidth, helveticaWidths));
};

interface VerificationCode {
  url: string;
  ksefNumber: string;
}

const verificationCode = (ksef: NonNullable<Invoice['ksef']> | null, sellerNip: string, issueDate: string): VerificationCode | null => {
  if (ksef === null || ksef.ksefNumber === null || ksef.xmlSha256 === null) return null;
  const url = ksefVerificationUrl({ environment: ksef.environment, sellerNip, issueDate, xmlSha256Hex: ksef.xmlSha256 });
  return url === null ? null : { url, ksefNumber: ksef.ksefNumber };
};

const pageFor = (y: number): number => Math.max(0, Math.floor((pageTop - y) / pageStride));

const createPdf = (lines: TextLine[], rules: Array<{ y: number; width?: number }>, rects: FilledRect[], preview: boolean): Uint8Array => {
  const pageCount = Math.max(1, ...lines.map((line) => pageFor(line.y) + 1));
  const regularFont = 3 + pageCount * 2;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${String(3 + index * 2)} 0 R`).join(' ')}] /Count ${String(pageCount)} >>`,
  ];
  for (let page = 0; page < pageCount; page += 1) {
    const pageRects = rects.filter((rect) => pageFor(rect.y) === page);
    const stream = [
      '0.82 G',
      ...rules.filter((rule) => pageFor(rule.y) === page).map((rule) =>
        `45 ${String(rule.y + page * pageStride)} m ${String(45 + (rule.width ?? 505))} ${String(rule.y + page * pageStride)} l S`),
      '0 g',
      ...pageRects.map((rect) => `${String(rect.x)} ${String(rect.y + page * pageStride)} ${String(rect.width)} ${String(rect.height)} re`),
      ...(pageRects.length === 0 ? [] : ['f']),
      ...(preview ? ['BT', '/F2 13 Tf', '45 815 Td', `(${pdfString('PODGLĄD - NIE WYSŁANO DO KSeF')}) Tj`, 'ET'] : []),
      ...lines.filter((line) => pageFor(line.y) === page).flatMap((line) => [
        'BT',
        `/${line.bold === true ? 'F2' : 'F1'} ${String(line.size ?? defaultFontSize)} Tf`,
        `${String(line.x)} ${String(line.y + page * pageStride)} Td`,
        `(${pdfString(line.text)}) Tj`,
        'ET',
      ]),
    ].join('\n');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${String(regularFont)} 0 R /F2 ${String(regularFont + 1)} 0 R >> >> /Contents ${String(4 + page * 2)} 0 R >>`,
      `<< /Length ${String(stream.length)} >>\nstream\n${stream}\nendstream`,
    );
  }
  const encoding = `${String(regularFont + 2)} 0 R`;
  objects.push(
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding ${encoding} >>`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding ${encoding} >>`,
    fontEncoding,
  );
  let body = '%PDF-1.4\n%\u00E2\u00E3\u00CF\u00D3\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${String(index + 1)} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  body += offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return Uint8Array.from(body, (character) => character.charCodeAt(0));
};

const verificationNote = (code: VerificationCode | null, numbered: boolean): string => {
  if (code !== null) return 'Wizualizacja faktury ustrukturyzowanej FA(3). Zeskanuj kod QR lub otwórz poniższy adres, aby zweryfikować fakturę w KSeF.';
  if (numbered) return 'Wizualizacja faktury ustrukturyzowanej FA(3). Zweryfikuj numer KSeF w systemie Ministerstwa Finansów.';
  return 'Wizualizacja faktury ustrukturyzowanej FA(3). Numer KSeF i kod weryfikacyjny pojawią się po przyjęciu faktury w systemie Ministerstwa Finansów.';
};

const verificationBlock = (top: number, code: VerificationCode | null, numbered: boolean, xmlSha256: string): { lines: TextLine[]; rects: FilledRect[] } => {
  const rects = code === null ? [] : qrRects(code.url, 45, top);
  const qrSize = Math.max(0, ...rects.map((rect) => top - rect.y));
  const textX = code === null ? 45 : 45 + qrSize + qrQuietZone;
  const textWidth = 550 - textX;
  const note = verificationNote(code, numbered);
  const textLines: Array<{ text: string; size: number; step: number }> = [
    ...wrapSized(note, textWidth, 8).map((text) => ({ text, size: 8, step: 10 })),
    ...(code === null ? [] : wrapSized(code.url, textWidth, 7).map((text, index) => ({ text, size: 7, step: index === 0 ? 14 : 9 }))),
    { text: `SHA-256 XML: ${xmlSha256}`, size: 7, step: code === null ? 19 : 14 },
  ];
  let y = top - 3 + 10;
  const lines: TextLine[] = textLines.map(({ text, size, step }) => {
    y -= step;
    return { x: textX, y, text, size };
  });
  if (code !== null) lines.push({ x: 45, y: top - qrSize - qrQuietZone - 8, text: code.ksefNumber, size: 8, bold: true });
  return { lines, rects };
};

export const createKsefInvoicePdf = (): KsefInvoicePdf => ({
  render: (input) => {
    const { xml, preview } = input;
    const saleDate = value(xml, 'P_6');
    const seller = section(xml, 'Podmiot1');
    const buyer = section(xml, 'Podmiot2');
    const rows = sections(xml, 'FaWiersz').map((row, index) => ({
      number: value(row, 'NrWierszaFa') || String(index + 1),
      name: value(row, 'P_7'),
      quantity: value(row, 'P_8B'),
      unit: value(row, 'P_8A'),
      netUnit: value(row, 'P_9A'),
      net: value(row, 'P_11'),
      vat: value(row, 'P_12'),
      destinationRate: value(row, 'P_12_XII'),
    }));
    const exempt = rows.some((row) => row.vat === 'zw');
    const currency = value(section(xml, 'Fa'), 'KodWaluty') || 'PLN';
    const summaries = vatSummaryLines(xml, rows, currency);
    const payment = paymentLines(xml);
    const buyerNip = value(buyer, 'NIP');
    const buyerVatUe = `${value(buyer, 'KodUE')}${value(buyer, 'NrVatUE')}`;
    const buyerIdentifier = buyerNip ? `NIP: ${buyerNip}` : buyerVatUe ? `VAT UE: ${buyerVatUe}` : 'bez NIP';
    const exchangeRateNote = sections(xml, 'DodatkowyOpis').find((entry) => value(entry, 'Klucz') === 'Kurs waluty');
    const currencyLines = currency === 'PLN' ? [] : wrapSized(
      `Waluta: ${currency}${exchangeRateNote === undefined ? '' : `; kurs: ${value(exchangeRateNote, 'Wartosc')}`}`,
      300,
      8,
    ).slice(0, 2).map((text, index): TextLine => ({ x: 45, y: 740 - index * 9, text, size: 8 }));
    const sellerBlock = partyBlock(45, 255, 'SPRZEDAWCA', value(seller, 'Nazwa'), `NIP: ${value(seller, 'NIP')}`, partyAddress(seller));
    const buyerBlock = partyBlock(310, 240, 'NABYWCA', value(buyer, 'Nazwa') || 'Konsument', buyerIdentifier, partyAddress(buyer));
    const partyExtra = Math.max(sellerBlock.extraHeight, buyerBlock.extraHeight);
    const firstRowY = 600;
    let nextRowY = firstRowY - partyExtra;
    const rowLines = rows.flatMap((row): TextLine[] => {
      const name = wrapText(row.name, 230, helveticaWidths, 40);
      const extraHeight = (name.length - 1) * lineStep;
      const page = pageFor(nextRowY);
      if (extraHeight < pageStride && pageFor(nextRowY - extraHeight) !== page) {
        nextRowY = pageTop - (page + 1) * pageStride;
      }
      const y = nextRowY;
      nextRowY -= rowStep + extraHeight;
      return [
        { x: 45, y, text: row.number },
        ...stackedText(name, 75, y),
        { x: 315, y, text: `${row.quantity} ${row.unit}` },
        { x: 370, y, text: row.netUnit },
        { x: 440, y, text: rateLabel(row) },
        { x: 495, y, text: row.net },
      ];
    });
    const layoutExtra = firstRowY - nextRowY - rows.length * rowStep;
    const summaryTop = Math.min(500, 576 - rows.length * rowStep) - layoutExtra;
    const vatSummaryHeight = 52 + summaries.length * 36;
    const paymentHeight = payment.length === 0 ? 0 : 22 + (payment.length - 1) * paymentLineStep + paymentFooterGap;
    const footerTop = summaryTop - Math.max(vatSummaryHeight, paymentHeight);
    const lines: TextLine[] = [
      { x: 45, y: pageTop, text: 'FAKTURA VAT', size: 20, bold: true },
      { x: 45, y: 765, text: `Numer: ${value(xml, 'P_2')}`, size: 11, bold: true },
      { x: 360, y: 765, text: `Data wystawienia: ${value(xml, 'P_1')}` },
      ...(saleDate === '' ? [] : [{ x: 360, y: 735, text: `Data sprzedaży: ${saleDate}` }]),
      ...currencyLines,
      ...sellerBlock.lines,
      ...buyerBlock.lines,
      { x: 45, y: 625 - partyExtra, text: 'Lp.', bold: true },
      { x: 75, y: 625 - partyExtra, text: 'Nazwa', bold: true },
      { x: 315, y: 625 - partyExtra, text: 'Ilość', bold: true },
      { x: 370, y: 625 - partyExtra, text: 'Netto', bold: true },
      { x: 440, y: 625 - partyExtra, text: 'VAT', bold: true },
      { x: 495, y: 625 - partyExtra, text: 'Wartość', bold: true },
      ...rowLines,
    ];
    const ksef = preview === true ? null : input.invoice.ksef ?? null;
    const verification = preview === true ? { lines: [], rects: [] } : verificationBlock(
      footerTop - 132,
      verificationCode(ksef, value(seller, 'NIP'), value(xml, 'P_1')),
      (ksef?.ksefNumber ?? null) !== null,
      ksef?.xmlSha256 ?? '',
    );
    const summaryLines: TextLine[] = [
      { x: 330, y: summaryTop, text: 'Podsumowanie VAT', size: 11, bold: true },
      ...summaries.flatMap(([net, vat], index): TextLine[] => [
        { x: 330, y: summaryTop - 22 - index * 36, text: net },
        ...(vat === null ? [] : [{ x: 330, y: summaryTop - 40 - index * 36, text: vat }]),
      ]),
      ...(payment.length === 0 ? [] : [
        { x: 45, y: summaryTop, text: 'Płatność', size: 11, bold: true },
        ...payment.map((text, index) => ({ x: 45, y: summaryTop - 22 - index * paymentLineStep, text })),
      ]),
      { x: 330, y: footerTop + 24, text: `${summaries.length === 1 && exempt ? 'Razem' : 'Razem brutto'}: ${value(xml, 'P_15')} ${currency}`, size: 12, bold: true },
      ...(exempt
        ? [{
            x: 45,
            y: footerTop - 17,
            text: `Zwolnienie z VAT: ${value(xml, 'P_19A') || value(xml, 'P_19C')}`,
          }]
        : []),
      ...(preview === true ? [] : [{ x: 45, y: footerTop - 47, text: 'NUMER KSeF', size: 9, bold: true },
      { x: 45, y: footerTop - 69, text: input.invoice.ksef?.ksefNumber ?? 'Oczekuje na przyjęcie w KSeF', size: 12, bold: true },
      { x: 45, y: footerTop - 117, text: 'Weryfikacja', size: 9, bold: true },
      ...verification.lines]),
    ];
    const footerRules = [{ y: footerTop - 2 }, ...(preview === true ? [] : [{ y: footerTop - 92 }])];
    const summaryBottom = Math.min(...summaryLines.map(({ y }) => y), ...footerRules.map(({ y }) => y), ...verification.rects.map(({ y }) => y));
    const summaryPage = pageFor(summaryTop);
    const summaryShift = pageFor(summaryBottom) === summaryPage ? 0 : pageTop - (summaryPage + 1) * pageStride - summaryTop;
    return createPdf(
      [...lines, ...summaryLines.map((line) => ({ ...line, y: line.y + summaryShift }))],
      [{ y: 750 }, { y: 642 - partyExtra }, { y: 612 - partyExtra }, ...footerRules.map(({ y }) => ({ y: y + summaryShift }))],
      verification.rects.map((rect) => ({ ...rect, y: rect.y + summaryShift })),
      preview === true,
    );
  },
});
