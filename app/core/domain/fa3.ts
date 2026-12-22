import { z } from 'zod';

import { basisPointsPercent } from './destination-vat-rates.js';
import type { LineVatTreatment } from './cross-border-vat.js';
import { invoiceCurrencySchema, toPlnCents, type ExchangeRateSnapshot, type InvoiceCurrency } from './exchange-rate.js';
import type { InvoiceVatTreatment } from './tenant.js';

interface Fa3Party {
  nip: string;
  name: string;
  addressLine: string;
}

interface Fa3Buyer {
  country?: string;
  nip: string | null;
  vatId?: { prefix: string; number: string } | null;
  name: string;
  addressLine: string;
}

export interface InvoicePosition {
  name: string;
  quantity?: number;
  grossCents: number;
  netCents: number;
  vatCents: number;
  vat: InvoiceVatTreatment;
  treatment?: LineVatTreatment;
}

export interface Fa3Correction {
  reason: string;
  corrected: { issueDate: string; invoiceNumber: string; ksefNumber: string | null };
}

export const invoicePositionQuantity = (position: { quantity?: number | undefined }): number => position.quantity ?? 1;

export const invoicePositionUnitCents = (position: { quantity?: number | undefined }, totalCents: number): number =>
  Math.round(totalCents / invoicePositionQuantity(position));

export interface Fa3InvoiceInput {
  positions?: InvoicePosition[];
  invoiceNumber: string;
  issueDate: string;
  saleDate?: string;
  generatedAt: string;
  seller: Fa3Party;
  buyer: Fa3Buyer | null;
  productName: string;
  grossAmountCents: number;
  discountCents: number;
  vat: InvoiceVatTreatment;
  currency?: InvoiceCurrency;
  exchangeRate?: ExchangeRateSnapshot;
  correction?: Fa3Correction;
}

const escaped = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

const money = (cents: number): string =>
  cents < 0 ? `-${money(-cents)}` : `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

const UNIT_PRICE_SUBUNITS_PER_CENT = 1_000_000n;
const UNIT_PRICE_SUBUNITS_PER_PLN = 100n * UNIT_PRICE_SUBUNITS_PER_CENT;

const unitPrice = (totalCents: number, quantity: number): string => {
  if (totalCents < 0) return `-${unitPrice(-totalCents, quantity)}`;
  const divisor = 2n * BigInt(quantity);
  const subunits = (2n * BigInt(totalCents) * UNIT_PRICE_SUBUNITS_PER_CENT + BigInt(quantity)) / divisor;
  const fraction = String(subunits % UNIT_PRICE_SUBUNITS_PER_PLN).padStart(8, '0').replace(/0{1,6}$/u, '');
  return `${String(subunits / UNIT_PRICE_SUBUNITS_PER_PLN)}.${fraction}`;
};

const vatSummarySuffix = (rate: 5 | 8 | 23): '1' | '2' | '3' => {
  if (rate === 23) return '1';
  if (rate === 8) return '2';
  return '3';
};

const fiscalAmountsSchema = z.object({ netCents: z.number(), vatCents: z.number(), grossCents: z.number() });
const fiscalVatRates = [23, 8, 5, 'oss', 'wdt', 'export', 'exempt', 'np_i', 'np_ii'] as const;
const fiscalVatRateSchema = z.union([
  z.literal(23), z.literal(8), z.literal(5), z.literal('exempt'),
  z.literal('oss'), z.literal('wdt'), z.literal('export'), z.literal('np_i'), z.literal('np_ii'),
]);
export type Fa3FiscalRate = z.infer<typeof fiscalVatRateSchema>;
const partySchema = z.object({ name: z.string(), nip: z.string(), addressLine: z.string() });

export const fa3InvoiceSummarySchema = z.object({
  invoiceNumber: z.string(),
  issueDate: z.string(),
  saleDate: z.string().nullable(),
  seller: partySchema,
  buyer: partySchema.extend({ nip: z.string().nullable(), addressLine: z.string().nullable(), country: z.string().nullable() }),
  positions: z.array(fiscalAmountsSchema.extend({
    name: z.string(),
    quantity: z.number(),
    unitNet: z.string(),
    vatRate: fiscalVatRateSchema,
    ossPercent: z.string().optional(),
    procedure: z.literal('WSTO_EE').optional(),
  })),
  vatTotals: z.array(fiscalAmountsSchema.extend({ vatRate: fiscalVatRateSchema, vatPlnCents: z.number().optional() })),
  totals: fiscalAmountsSchema,
  exemption: z.object({ field: z.enum(['P_19A', 'P_19C']), basis: z.string() }).nullable(),
  currency: invoiceCurrencySchema,
  exchangeRate: z.object({ tableNumber: z.string(), effectiveDate: z.string(), rate: z.string() }).optional(),
  reverseCharge: z.literal(true).optional(),
  buyerVatId: z.string().optional(),
  correction: z.object({
    reason: z.string(),
    corrected: z.object({ issueDate: z.string(), invoiceNumber: z.string(), ksefNumber: z.string().nullable() }),
  }).optional(),
});

type Fa3InvoiceSummary = z.infer<typeof fa3InvoiceSummarySchema>;

const buyerOnInvoice = (buyer: Fa3Buyer | null): Fa3InvoiceSummary['buyer'] => ({
  nip: buyer?.nip ?? null,
  name: buyer?.name || 'Klient detaliczny',
  addressLine: buyer?.addressLine || null,
  country: buyer?.addressLine ? buyer.country ?? 'PL' : null,
});

const buyerIdentifierXml = (nip: string | null, vatId: Fa3Buyer['vatId']): string => {
  if (nip !== null) return `<NIP>${escaped(nip)}</NIP>`;
  if (vatId) return `<KodUE>${escaped(vatId.prefix)}</KodUE><NrVatUE>${escaped(vatId.number)}</NrVatUE>`;
  return '<BrakID>1</BrakID>';
};

const buyerXml = (buyer: Fa3InvoiceSummary['buyer'], vatId: Fa3Buyer['vatId']): string => {
  const identifier = buyerIdentifierXml(buyer.nip, vatId);
  const address = buyer.addressLine
    ? `<Adres><KodKraju>${escaped(buyer.country ?? 'PL')}</KodKraju><AdresL1>${escaped(buyer.addressLine)}</AdresL1></Adres>`
    : '';
  return `<Podmiot2><DaneIdentyfikacyjne>${identifier}<Nazwa>${escaped(buyer.name)}</Nazwa></DaneIdentyfikacyjne>${address}<JST>2</JST><GV>2</GV></Podmiot2>`;
};

const positionsOnInvoice = (input: Fa3InvoiceInput): InvoicePosition[] => input.positions ?? [{
  name: input.discountCents === 0 ? input.productName : `${input.productName} (rabat kuponowy: ${money(input.discountCents)} PLN)`,
  grossCents: input.grossAmountCents,
  netCents: input.vat.kind === 'exempt' ? input.grossAmountCents : Math.round(input.grossAmountCents * 100 / (100 + input.vat.percent)),
  vatCents: input.vat.kind === 'exempt' ? 0 : input.grossAmountCents - Math.round(input.grossAmountCents * 100 / (100 + input.vat.percent)),
  vat: input.vat,
}];

const sumAmounts = (positions: ReadonlyArray<z.infer<typeof fiscalAmountsSchema>>) => positions.reduce((sum, position) => ({
  netCents: sum.netCents + position.netCents,
  vatCents: sum.vatCents + position.vatCents,
  grossCents: sum.grossCents + position.grossCents,
}), { netCents: 0, vatCents: 0, grossCents: 0 });

const domesticRate = (vat: InvoiceVatTreatment): Fa3FiscalRate => vat.kind === 'exempt' ? vat.kind : vat.percent;

const fiscalRateOf = (position: InvoicePosition): Fa3FiscalRate => {
  const { treatment } = position;
  if (treatment === undefined) return domesticRate(position.vat);
  switch (treatment.kind) {
    case 'domestic': return domesticRate(treatment.vat);
    case 'oss': return 'oss';
    case 'wdt': return 'wdt';
    case 'export': return 'export';
    case 'outside_scope': return 'np_i';
    case 'reverse_charge': return 'np_ii';
  }
};

const treatmentExtras = (treatment: LineVatTreatment | undefined): { ossPercent?: string; procedure?: 'WSTO_EE' } => {
  if (treatment?.kind === 'oss') return { ossPercent: basisPointsPercent(treatment.basisPoints) };
  if (treatment?.kind === 'domestic' && treatment.procedure !== null) return { procedure: treatment.procedure };
  return {};
};

const exemptionOf = ({ treatment, vat }: InvoicePosition): InvoiceVatTreatment | null => {
  if (treatment === undefined) return vat;
  return treatment.kind === 'domestic' ? treatment.vat : null;
};

const buyerVatIdOf = ({ buyer }: Fa3InvoiceInput): Fa3Buyer['vatId'] => buyer?.nip == null ? buyer?.vatId ?? null : null;

const foreignCurrencyExtras = (input: Fa3InvoiceInput): Pick<Fa3InvoiceSummary, 'exchangeRate'> => {
  if (input.exchangeRate === undefined || (input.currency ?? 'PLN') === 'PLN') return {};
  const { tableNumber, effectiveDate, rate } = input.exchangeRate;
  return { exchangeRate: { tableNumber, effectiveDate, rate } };
};

export const summarizeFa3Invoice = (input: Fa3InvoiceInput): Fa3InvoiceSummary => {
  const invoicePositions = positionsOnInvoice(input);
  const rateScaled = (input.currency ?? 'PLN') === 'PLN' ? null : input.exchangeRate?.rateScaled ?? null;
  const positions = invoicePositions.map((position) => {
    const { name, netCents, vatCents, grossCents, quantity: units } = position;
    const quantity = invoicePositionQuantity({ quantity: units });
    return { name, netCents, vatCents, grossCents, quantity, unitNet: unitPrice(netCents, quantity), vatRate: fiscalRateOf(position), ...treatmentExtras(position.treatment) };
  });
  const vatTotals = fiscalVatRates.flatMap((vatRate) => {
    const lines = positions.filter((position) => position.vatRate === vatRate);
    if (lines.length === 0) return [];
    const amounts = sumAmounts(lines);
    const pln = rateScaled !== null && typeof vatRate === 'number' ? { vatPlnCents: toPlnCents(amounts.vatCents, rateScaled) } : {};
    return [{ vatRate, ...amounts, ...pln }];
  });
  const exemptions = invoicePositions.flatMap((position) => {
    const vat = exemptionOf(position);
    return vat?.kind === 'exempt' ? [vat] : [];
  });
  const vatId = buyerVatIdOf(input);
  const bases = [...new Set(exemptions.map(({ basis }) => basis))];
  return {
    invoiceNumber: input.invoiceNumber,
    issueDate: input.issueDate,
    saleDate: input.saleDate === undefined || input.saleDate === input.issueDate ? null : input.saleDate,
    seller: input.seller,
    buyer: buyerOnInvoice(input.buyer),
    positions,
    vatTotals,
    totals: { ...sumAmounts(positions), grossCents: input.grossAmountCents },
    exemption: bases.length === 0 ? null : {
      field: exemptions.length === 1 && exemptions[0]?.basisKind !== 'other' ? 'P_19A' : 'P_19C',
      basis: bases.join('; ').trim().replace(/\s+/gu, ' ').slice(0, 256),
    },
    currency: input.currency ?? 'PLN',
    ...foreignCurrencyExtras(input),
    ...(invoicePositions.some((position) => position.treatment?.kind === 'reverse_charge') ? { reverseCharge: true as const } : {}),
    ...(vatId == null ? {} : { buyerVatId: `${vatId.prefix}${vatId.number}` }),
    ...(input.correction === undefined ? {} : { correction: input.correction }),
  };
};

const fiscalTotalXml = ({ vatRate, netCents, vatCents, vatPlnCents }: Fa3InvoiceSummary['vatTotals'][number]): string => {
  switch (vatRate) {
    case 'exempt': return `<P_13_7>${money(netCents)}</P_13_7>`;
    case 'oss': return `<P_13_5>${money(netCents)}</P_13_5><P_14_5>${money(vatCents)}</P_14_5>`;
    case 'wdt': return `<P_13_6_2>${money(netCents)}</P_13_6_2>`;
    case 'export': return `<P_13_6_3>${money(netCents)}</P_13_6_3>`;
    case 'np_i': return `<P_13_8>${money(netCents)}</P_13_8>`;
    case 'np_ii': return `<P_13_9>${money(netCents)}</P_13_9>`;
    case 23:
    case 8:
    case 5: {
      const suffix = vatSummarySuffix(vatRate);
      const pln = vatPlnCents === undefined ? '' : `<P_14_${suffix}W>${money(vatPlnCents)}</P_14_${suffix}W>`;
      return `<P_13_${suffix}>${money(netCents)}</P_13_${suffix}><P_14_${suffix}>${money(vatCents)}</P_14_${suffix}>${pln}`;
    }
  }
};

const FA3_RATE_LABELS = { exempt: 'zw', oss: null, wdt: '0 WDT', export: '0 EX', np_i: 'np I', np_ii: 'np II' } as const;

export const fa3RateLabel = (position: { vatRate: Fa3FiscalRate; ossPercent?: string | undefined }): string =>
  typeof position.vatRate === 'number'
    ? `${String(position.vatRate)}%`
    : FA3_RATE_LABELS[position.vatRate] ?? (position.ossPercent === undefined ? 'OSS' : `${position.ossPercent}%`);

const rowRateXml = (position: Fa3InvoiceSummary['positions'][number]): string => {
  if (position.vatRate === 'oss') return `<P_12_XII>${position.ossPercent ?? ''}</P_12_XII>`;
  return `<P_12>${typeof position.vatRate === 'number' ? String(position.vatRate) : FA3_RATE_LABELS[position.vatRate]}</P_12>`;
};

const rowExtrasXml = (position: Fa3InvoiceSummary['positions'][number], rate: string | null): string =>
  `${position.procedure === undefined ? '' : `<Procedura>${position.procedure}</Procedura>`}${rate === null ? '' : `<KursWaluty>${rate}</KursWaluty>`}`;

const invoiceKindXml = (summary: Fa3InvoiceSummary): string => {
  if (summary.correction === undefined) return '<RodzajFaktury>VAT</RodzajFaktury>';
  const { reason, corrected } = summary.correction;
  const ksef = corrected.ksefNumber === null
    ? '<NrKSeFN>1</NrKSeFN>'
    : `<NrKSeF>1</NrKSeF><NrKSeFFaKorygowanej>${escaped(corrected.ksefNumber)}</NrKSeFFaKorygowanej>`;
  return `<RodzajFaktury>KOR</RodzajFaktury><PrzyczynaKorekty>${escaped(reason)}</PrzyczynaKorekty><TypKorekty>2</TypKorekty><DaneFaKorygowanej><DataWystFaKorygowanej>${escaped(corrected.issueDate)}</DataWystFaKorygowanej><NrFaKorygowanej>${escaped(corrected.invoiceNumber)}</NrFaKorygowanej>${ksef}</DaneFaKorygowanej>`;
};

const additionalDescriptionXml = (summary: Fa3InvoiceSummary): string => {
  if (summary.exchangeRate === undefined) return '';
  const { tableNumber, effectiveDate, rate } = summary.exchangeRate;
  return `<DodatkowyOpis><Klucz>Kurs waluty</Klucz><Wartosc>NBP tabela ${escaped(tableNumber)} z dnia ${escaped(effectiveDate)}: 1 ${summary.currency} = ${escaped(rate)} PLN</Wartosc></DodatkowyOpis>`;
};

const sellerPrefixXml = (summary: Fa3InvoiceSummary): string =>
  summary.positions.some((position) => position.vatRate === 'wdt' || position.vatRate === 'np_ii') ? '<PrefiksPodatnika>PL</PrefiksPodatnika>' : '';

export const correctionOf = (original: Fa3InvoiceInput, correction: Fa3Correction & { invoiceNumber: string; issueDate: string; generatedAt: string }): Fa3InvoiceInput => {
  const { invoiceNumber, issueDate, generatedAt, ...meta } = correction;
  return {
    ...original,
    invoiceNumber,
    issueDate,
    generatedAt,
    positions: positionsOnInvoice(original).map((position) => ({
      ...position,
      grossCents: -position.grossCents,
      netCents: -position.netCents,
      vatCents: -position.vatCents,
    })),
    grossAmountCents: -original.grossAmountCents,
    correction: meta,
  };
};

export const renderFa3Invoice = (input: Fa3InvoiceInput): string => {
  const summary = summarizeFa3Invoice(input);
  const totals = summary.vatTotals.map(fiscalTotalXml).join('');
  const rowRate = summary.exchangeRate?.rate ?? null;
  const exemption = summary.exemption === null
    ? '<P_19N>1</P_19N>'
    : `<P_19>1</P_19><${summary.exemption.field}>${escaped(summary.exemption.basis)}</${summary.exemption.field}>`;
  const rows = summary.positions.map((position, index) => `<FaWiersz><NrWierszaFa>${String(index + 1)}</NrWierszaFa><P_7>${escaped(position.name)}</P_7><P_8A>szt.</P_8A><P_8B>${String(position.quantity)}</P_8B><P_9A>${position.unitNet}</P_9A><P_11>${money(position.netCents)}</P_11>${rowRateXml(position)}${rowExtrasXml(position, rowRate)}</FaWiersz>`).join('');
  const buyer = buyerXml(summary.buyer, buyerVatIdOf(input));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/"><Naglowek><KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza><WariantFormularza>3</WariantFormularza><DataWytworzeniaFa>${escaped(input.generatedAt)}</DataWytworzeniaFa><SystemInfo>Together</SystemInfo></Naglowek><Podmiot1>${sellerPrefixXml(summary)}<DaneIdentyfikacyjne><NIP>${escaped(input.seller.nip)}</NIP><Nazwa>${escaped(input.seller.name)}</Nazwa></DaneIdentyfikacyjne><Adres><KodKraju>PL</KodKraju><AdresL1>${escaped(input.seller.addressLine)}</AdresL1></Adres></Podmiot1>${buyer}<Fa><KodWaluty>${summary.currency}</KodWaluty><P_1>${escaped(input.issueDate)}</P_1><P_2>${escaped(input.invoiceNumber)}</P_2>${summary.saleDate === null ? '' : `<P_6>${escaped(summary.saleDate)}</P_6>`}${totals}<P_15>${money(input.grossAmountCents)}</P_15><Adnotacje><P_16>2</P_16><P_17>2</P_17><P_18>${summary.reverseCharge ? '1' : '2'}</P_18><P_18A>2</P_18A><Zwolnienie>${exemption}</Zwolnienie><NoweSrodkiTransportu><P_22N>1</P_22N></NoweSrodkiTransportu><P_23>2</P_23><PMarzy><P_PMarzyN>1</P_PMarzyN></PMarzy></Adnotacje>${invoiceKindXml(summary)}${additionalDescriptionXml(summary)}${rows}</Fa></Faktura>\n`;
};

const requiredFragments = [
  ['schema', '<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/">'],
  ['KodFormularza', '<KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza>'],
  ['WariantFormularza', '<WariantFormularza>3</WariantFormularza>'],
  ['DataWytworzeniaFa', '<DataWytworzeniaFa>'],
  ['Podmiot1', '<Podmiot1>'],
  ['Podmiot2', '<Podmiot2>'],
  ['P_1', '<P_1>'],
  ['P_2', '<P_2>'],
  ['P_15', '<P_15>'],
  ['Adnotacje', '<Adnotacje>'],
  ['Zwolnienie', '<Zwolnienie>'],
  ['FaWiersz', '<FaWiersz>'],
] as const;

export const validateFa3Structure = (
  xml: string,
): { ok: boolean; errors: string[] } => {
  const errors: string[] = requiredFragments
    .filter(([, fragment]) => !xml.includes(fragment))
    .map(([name]) => name);
  if (!/<RodzajFaktury>(VAT|KOR)<\/RodzajFaktury>/u.test(xml)) errors.push('RodzajFaktury');
  if (xml.startsWith('\uFEFF')) errors.push('utf8-bom');
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(xml)) errors.push('xml-characters');
  const ordered = ['<Naglowek>', '<Podmiot1>', '<Podmiot2>', '<Fa>'];
  if (ordered.some((fragment, index) =>
    index > 0 && xml.indexOf(fragment) < xml.indexOf(ordered[index - 1] ?? ''))) {
    errors.push('element-order');
  }
  if (xml.includes('<P_19>1</P_19>')) {
    const bases = ['P_19A', 'P_19B', 'P_19C'].filter((tag) => xml.includes(`<${tag}>`));
    if (bases.length === 0) errors.push('exemption-basis');
    if (bases.length > 1) errors.push('exemption-basis-choice');
    if (xml.includes('<P_19N>')) errors.push('exemption-both-branches');
    if (!xml.includes('<P_12>zw</P_12>')) errors.push('exemption-line-rate');
    const hasVatBearingPositions = /<P_12>(5|8|23)<\/P_12>|<P_12_XII>/u.test(xml);
    const hasNonExemptPositions = /<P_12>(?!zw<\/P_12>)[^<]*<\/P_12>|<P_12_XII>/u.test(xml);
    if (!hasVatBearingPositions && xml.includes('<P_14_')) errors.push('exemption-vat-amount');
    const exemptSummary = xml.match(/<P_13_7>([^<]+)<\/P_13_7>/u)?.[1];
    const total = xml.match(/<P_15>([^<]+)<\/P_15>/u)?.[1];
    if (exemptSummary === undefined) errors.push('exemption-summary');
    else if (!hasNonExemptPositions && exemptSummary !== total) errors.push('exemption-total-mismatch');
  }
  if (xml.includes('<P_19N>') && xml.includes('<P_12>zw</P_12>')) {
    errors.push('exemption-line-rate');
  }
  return { ok: errors.length === 0, errors };
};
