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

const ascii = (text: string): string =>
  text
    .replaceAll('Ł', 'L')
    .replaceAll('ł', 'l')
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/gu, '');

const escaped = (text: string): string =>
  ascii(text)
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');

interface TextLine {
  x: number;
  y: number;
  text: string;
  size?: number;
  bold?: boolean;
}

const helveticaWidths = [
  278, 278, 355, 556, 556, 889, 667, 222, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  222, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const helveticaBoldWidths = [
  278, 333, 474, 556, 556, 889, 722, 278, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  278, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
const asciiSpace = 32;
const defaultFontSize = 10;
const fontUnitsPerPoint = 1000 / defaultFontSize;
const lineStep = 12;
const pageTop = 790;
const pageStride = 745;
const rowStep = 24;

export const wrapText = (text: string, width: number, glyphWidths: readonly number[], characterLimit = Infinity): string[] => {
  const printable = ascii(text);
  if (printable.trim() === '') return [''];
  const lines: string[] = [];
  for (let start = 0; start < printable.length;) {
    let end = start;
    let lastBreak = start;
    let advance = 0;
    while (end < printable.length && (end === start || end - start < characterLimit)) {
      advance += glyphWidths[printable.charCodeAt(end) - asciiSpace] ?? 0;
      if (end > start && advance > width * fontUnitsPerPoint) break;
      end += 1;
      if (printable[end - 1] === ' ') lastBreak = end;
    }
    if (end < printable.length && printable[end] !== ' ' && lastBreak > start) end = lastBreak;
    if (start === 0 && end === printable.length) return [printable];
    const line = printable.slice(start, end).trim();
    if (line !== '') lines.push(line);
    start = end;
    while (printable[start] === ' ') start += 1;
  }
  return lines;
};

const stackedText = (lines: string[], x: number, y: number, bold = false): TextLine[] =>
  lines.map((text, index) => ({ x, y: y - index * lineStep, text, bold }));

const partyBlock = (x: number, width: number, title: string, name: string, nip: string, address: string) => {
  const names = wrapText(name, width, helveticaBoldWidths);
  const addresses = wrapText(address, width, helveticaWidths);
  const nameExtra = (names.length - 1) * lineStep;
  const lines: TextLine[] = [
    { x, y: 720, text: title, size: 9, bold: true },
    ...stackedText(names, x, 702, true),
    { x, y: 686 - nameExtra, text: nip },
    ...stackedText(addresses, x, 670 - nameExtra),
  ];
  return { lines, extraHeight: nameExtra + (addresses.length - 1) * lineStep };
};

const pageFor = (y: number): number => Math.max(0, Math.floor((pageTop - y) / pageStride));

const createPdf = (lines: TextLine[], rules: Array<{ y: number; width?: number }>, preview: boolean): Uint8Array => {
  const pageCount = Math.max(1, ...lines.map((line) => pageFor(line.y) + 1));
  const regularFont = 3 + pageCount * 2;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${String(3 + index * 2)} 0 R`).join(' ')}] /Count ${String(pageCount)} >>`,
  ];
  for (let page = 0; page < pageCount; page += 1) {
    const stream = [
      '0.82 G',
      ...rules.filter((rule) => pageFor(rule.y) === page).map((rule) =>
        `45 ${String(rule.y + page * pageStride)} m ${String(45 + (rule.width ?? 505))} ${String(rule.y + page * pageStride)} l S`),
      '0 g',
      ...(preview ? ['BT', '/F2 13 Tf', '45 815 Td', '(PODGLAD - NIE WYSLANO DO KSeF) Tj', 'ET'] : []),
      ...lines.filter((line) => pageFor(line.y) === page).flatMap((line) => [
        'BT',
        `/${line.bold === true ? 'F2' : 'F1'} ${String(line.size ?? defaultFontSize)} Tf`,
        `${String(line.x)} ${String(line.y + page * pageStride)} Td`,
        `(${escaped(line.text)}) Tj`,
        'ET',
      ]),
    ].join('\n');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${String(regularFont)} 0 R /F2 ${String(regularFont + 1)} 0 R >> >> /Contents ${String(4 + page * 2)} 0 R >>`,
      `<< /Length ${String(Buffer.byteLength(stream))} >>\nstream\n${stream}\nendstream`,
    );
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  let body = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += `${String(index + 1)} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  body += offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return new TextEncoder().encode(body);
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
    }));
    const exempt = rows.some((row) => row.vat === 'zw');
    const summaries = ([['23', '1'], ['8', '2'], ['5', '3'], ['zw', '7']] as const)
      .filter(([rate]) => rows.some((row) => row.vat === rate));
    const buyerNip = value(buyer, 'NIP');
    const sellerBlock = partyBlock(45, 255, 'SPRZEDAWCA', value(seller, 'Nazwa'), `NIP: ${value(seller, 'NIP')}`, value(seller, 'AdresL1'));
    const buyerBlock = partyBlock(310, 240, 'NABYWCA', value(buyer, 'Nazwa') || 'Konsument', buyerNip ? `NIP: ${buyerNip}` : 'bez NIP', value(buyer, 'AdresL1'));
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
        { x: 440, y, text: row.vat === 'zw' ? 'zw' : `${row.vat}%` },
        { x: 495, y, text: row.net },
      ];
    });
    const layoutExtra = firstRowY - nextRowY - rows.length * rowStep;
    const summaryTop = Math.min(500, 576 - rows.length * rowStep) - layoutExtra;
    const footerTop = summaryTop - 52 - summaries.length * 36;
    const lines: TextLine[] = [
      { x: 45, y: pageTop, text: 'FAKTURA VAT', size: 20, bold: true },
      { x: 45, y: 765, text: `Numer: ${value(xml, 'P_2')}`, size: 11, bold: true },
      { x: 360, y: 765, text: `Data wystawienia: ${value(xml, 'P_1')}` },
      ...(saleDate === '' ? [] : [{ x: 360, y: 735, text: `Data sprzedazy: ${saleDate}` }]),
      ...sellerBlock.lines,
      ...buyerBlock.lines,
      { x: 45, y: 625 - partyExtra, text: 'Lp.', bold: true },
      { x: 75, y: 625 - partyExtra, text: 'Nazwa', bold: true },
      { x: 315, y: 625 - partyExtra, text: 'Ilosc', bold: true },
      { x: 370, y: 625 - partyExtra, text: 'Netto', bold: true },
      { x: 440, y: 625 - partyExtra, text: 'VAT', bold: true },
      { x: 495, y: 625 - partyExtra, text: 'Wartosc', bold: true },
      ...rowLines,
    ];
    const summaryLines: TextLine[] = [
      { x: 330, y: summaryTop, text: 'Podsumowanie VAT', size: 11, bold: true },
      ...summaries.flatMap(([rate, suffix], index): TextLine[] => [
        { x: 330, y: summaryTop - 22 - index * 36, text: rate === 'zw' ? `Wartosc sprzedazy zwolnionej: ${value(xml, 'P_13_7')} PLN` : `Netto: ${value(xml, `P_13_${suffix}`)} PLN` },
        { x: 330, y: summaryTop - 40 - index * 36, text: rate === 'zw' ? 'VAT: 0.00 PLN' : `VAT ${rate}%: ${value(xml, `P_14_${suffix}`)} PLN` },
      ]),
      { x: 330, y: footerTop + 24, text: `${summaries.length === 1 && exempt ? 'Razem' : 'Razem brutto'}: ${value(xml, 'P_15')} PLN`, size: 12, bold: true },
      ...(exempt
        ? [{
            x: 45,
            y: footerTop - 17,
            text: `Zwolnienie z VAT: ${value(xml, 'P_19A') || value(xml, 'P_19C')}`,
          }]
        : []),
      ...(preview === true ? [] : [{ x: 45, y: footerTop - 47, text: 'NUMER KSeF', size: 9, bold: true },
      { x: 45, y: footerTop - 69, text: input.invoice.ksef?.ksefNumber ?? 'Oczekuje na przyjecie w KSeF', size: 12, bold: true },
      { x: 45, y: footerTop - 117, text: 'Weryfikacja', size: 9, bold: true },
      {
        x: 45,
        y: footerTop - 135,
        text: 'Wizualizacja faktury ustrukturyzowanej FA(3). Zweryfikuj numer KSeF w systemie Ministerstwa Finansow.',
        size: 8,
      },
      { x: 45, y: footerTop - 154, text: `SHA-256 XML: ${input.invoice.ksef?.xmlSha256 ?? ''}`, size: 7 }]),
    ];
    const footerRules = [{ y: footerTop - 2 }, ...(preview === true ? [] : [{ y: footerTop - 92 }])];
    const summaryBottom = Math.min(...summaryLines.map(({ y }) => y), ...footerRules.map(({ y }) => y));
    const summaryPage = pageFor(summaryTop);
    const summaryShift = pageFor(summaryBottom) === summaryPage ? 0 : pageTop - (summaryPage + 1) * pageStride - summaryTop;
    return createPdf(
      [...lines, ...summaryLines.map((line) => ({ ...line, y: line.y + summaryShift }))],
      [{ y: 750 }, { y: 642 - partyExtra }, { y: 612 - partyExtra }, ...footerRules.map(({ y }) => ({ y: y + summaryShift }))],
      preview === true,
    );
  },
});
