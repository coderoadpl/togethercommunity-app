import { z } from 'zod';

import { destinationStandardRate } from './destination-vat-rates.js';
import { invoiceVatTreatmentSchema, type InvoiceVatTreatment } from './tenant.js';

export const EU_MEMBER_STATES = [
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU',
  'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK',
] as const;

const euMemberStates: ReadonlySet<string> = new Set(EU_MEMBER_STATES);

export type BuyerRegion = 'PL' | 'EU' | 'NON_EU';

export const buyerRegion = (country: string): BuyerRegion => {
  if (country === 'PL') return 'PL';
  return euMemberStates.has(country) ? 'EU' : 'NON_EU';
};

export const vatPrefixForCountry = (country: string): string => country === 'GR' ? 'EL' : country;

export const countryForVatPrefix = (prefix: string): string => prefix === 'EL' ? 'GR' : prefix;

export const OSS_THRESHOLD_PLN_CENTS = 4_200_000;

export const COURSE_SUPPLY_CLASSIFICATIONS = ['electronic_service', 'virtual_education'] as const;
export const courseSupplyClassificationSchema = z.enum(COURSE_SUPPLY_CLASSIFICATIONS);
export type CourseSupplyClassification = z.infer<typeof courseSupplyClassificationSchema>;

export const crossBorderVatSettingsSchema = z.object({
  enabled: z.boolean(),
  ossOptIn: z.boolean(),
  courseSupplyClassification: courseSupplyClassificationSchema,
  vatUeRegistered: z.boolean(),
});
export type CrossBorderVatSettings = z.infer<typeof crossBorderVatSettingsSchema>;

export const CROSS_BORDER_VAT_DISABLED: CrossBorderVatSettings = {
  enabled: false,
  ossOptIn: false,
  courseSupplyClassification: 'electronic_service',
  vatUeRegistered: false,
};

export type SupplyKind = 'electronic_service' | 'virtual_education' | 'goods';

export const supplyKindOf = (
  lineType: 'course' | 'digital_download' | 'membership' | 'physical' | 'shipping',
  courseClassification: CourseSupplyClassification,
): SupplyKind => {
  if (lineType === 'physical' || lineType === 'shipping') return 'goods';
  if (lineType === 'course') return courseClassification;
  return 'electronic_service';
};

export const VIES_STATUSES = ['not_given', 'valid', 'invalid', 'unavailable'] as const;
export const viesStatusSchema = z.enum(VIES_STATUSES);
export type ViesStatus = z.infer<typeof viesStatusSchema>;

export const lineVatTreatmentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('domestic'), vat: invoiceVatTreatmentSchema, procedure: z.literal('WSTO_EE').nullable() }),
  z.object({ kind: z.literal('oss'), country: z.string().length(2), basisPoints: z.number().int().min(0).max(10_000) }),
  z.object({ kind: z.literal('reverse_charge') }),
  z.object({ kind: z.literal('wdt') }),
  z.object({ kind: z.literal('export') }),
  z.object({ kind: z.literal('outside_scope') }),
]);
export type LineVatTreatment = z.infer<typeof lineVatTreatmentSchema>;

export const DECISION_ROWS = ['D1', 'E1', 'E2', 'E3', 'E4', 'E5', 'B1', 'B2', 'B3', 'B4', 'B5', 'N1', 'N2'] as const;
export type DecisionRow = (typeof DECISION_ROWS)[number];

export const CROSS_BORDER_FLAGS = [
  'vies_unavailable',
  'export_evidence_required',
  'wdt_transport_evidence_required',
  'location_evidence_conflict',
  'location_evidence_incomplete',
  'threshold_value_unconverted',
] as const;
export const crossBorderFlagSchema = z.enum(CROSS_BORDER_FLAGS);
export type CrossBorderFlag = z.infer<typeof crossBorderFlagSchema>;

export interface LineDecisionInput {
  buyerCountry: string;
  viesStatus: ViesStatus;
  supplyKind: SupplyKind;
  productVat: InvoiceVatTreatment;
  destinationTaxation: boolean;
  vatUeRegistered: boolean;
}

export type LineDecision =
  | { ok: true; row: DecisionRow; treatment: LineVatTreatment; flags: CrossBorderFlag[]; countsTowardThreshold: boolean }
  | { ok: false; reason: 'destination_rate_missing'; country: string };

const domestic = (vat: InvoiceVatTreatment, procedure: 'WSTO_EE' | null = null): LineVatTreatment =>
  ({ kind: 'domestic', vat, procedure });

const consumerInEu = (input: LineDecisionInput): Omit<Extract<LineDecision, { ok: true }>, 'flags'> | Extract<LineDecision, { ok: false }> => {
  const destination = input.supplyKind === 'virtual_education' || input.destinationTaxation;
  const countsTowardThreshold = input.supplyKind !== 'virtual_education';
  const belowRow: DecisionRow = input.supplyKind === 'goods' ? 'E3' : 'E1';
  if (!destination) return { ok: true, row: belowRow, treatment: domestic(input.productVat, 'WSTO_EE'), countsTowardThreshold };
  const rate = destinationStandardRate(input.buyerCountry);
  if (rate === null || input.productVat.kind !== 'rate' || input.productVat.percent !== 23) {
    return { ok: false, reason: 'destination_rate_missing', country: input.buyerCountry };
  }
  const row: DecisionRow = input.supplyKind === 'virtual_education' ? 'E5' : input.supplyKind === 'goods' ? 'E4' : 'E2';
  return { ok: true, row, treatment: { kind: 'oss', country: rate.country, basisPoints: rate.basisPoints }, countsTowardThreshold };
};

export const decideLineVat = (input: LineDecisionInput): LineDecision => {
  const region = buyerRegion(input.buyerCountry);
  if (region === 'PL') return { ok: true, row: 'D1', treatment: domestic(input.productVat), flags: [], countsTowardThreshold: false };
  if (region === 'NON_EU') {
    return input.supplyKind === 'goods'
      ? { ok: true, row: 'N2', treatment: { kind: 'export' }, flags: ['export_evidence_required'], countsTowardThreshold: false }
      : { ok: true, row: 'N1', treatment: { kind: 'outside_scope' }, flags: [], countsTowardThreshold: false };
  }
  if (input.viesStatus === 'valid') {
    if (input.supplyKind !== 'goods') return { ok: true, row: 'B1', treatment: { kind: 'reverse_charge' }, flags: [], countsTowardThreshold: false };
    return input.vatUeRegistered
      ? { ok: true, row: 'B2', treatment: { kind: 'wdt' }, flags: ['wdt_transport_evidence_required'], countsTowardThreshold: false }
      : { ok: true, row: 'B3', treatment: domestic(input.productVat), flags: [], countsTowardThreshold: false };
  }
  const consumer = consumerInEu(input);
  if (!consumer.ok) return consumer;
  if (input.viesStatus === 'invalid') return { ...consumer, row: 'B4', flags: [] };
  if (input.viesStatus === 'unavailable') return { ...consumer, row: 'B5', flags: ['vies_unavailable'] };
  return { ...consumer, flags: [] };
};

export const ossThresholdExceeded = (input: {
  previousYearNetPlnCents: number;
  currentYearNetPlnCents: number;
  saleNetPlnCents: number;
}): boolean =>
  input.previousYearNetPlnCents > OSS_THRESHOLD_PLN_CENTS ||
  input.currentYearNetPlnCents + input.saleNetPlnCents > OSS_THRESHOLD_PLN_CENTS;

export const splitGrossByTreatment = (grossCents: number, treatment: LineVatTreatment): { netCents: number; vatCents: number } => {
  if (treatment.kind === 'oss') {
    const netCents = Math.round(grossCents * 10_000 / (10_000 + treatment.basisPoints));
    return { netCents, vatCents: grossCents - netCents };
  }
  if (treatment.kind === 'domestic' && treatment.vat.kind === 'rate') {
    const netCents = Math.round(grossCents * 100 / (100 + treatment.vat.percent));
    return { netCents, vatCents: grossCents - netCents };
  }
  return { netCents: grossCents, vatCents: 0 };
};

export const LOCATION_EVIDENCE_KINDS = ['billing_address', 'ip_address', 'payment_card'] as const;
export const locationEvidenceSchema = z.object({
  kind: z.enum(LOCATION_EVIDENCE_KINDS),
  country: z.string().regex(/^[A-Z]{2}$/u),
});
export type LocationEvidence = z.infer<typeof locationEvidenceSchema>;

export const evaluateLocationEvidence = (input: {
  billingCountry: string;
  ipCountry: string | null;
  paymentCountry: string | null;
}): { evidence: LocationEvidence[]; flags: CrossBorderFlag[] } => {
  const second: LocationEvidence | null = input.ipCountry !== null
    ? { kind: 'ip_address', country: input.ipCountry }
    : input.paymentCountry !== null ? { kind: 'payment_card', country: input.paymentCountry } : null;
  const evidence: LocationEvidence[] = [{ kind: 'billing_address', country: input.billingCountry }, ...(second === null ? [] : [second])];
  if (second === null) return { evidence, flags: ['location_evidence_incomplete'] };
  return { evidence, flags: second.country === input.billingCountry ? [] : ['location_evidence_conflict'] };
};

export const viesConsultationSchema = z.object({
  status: viesStatusSchema,
  countryCode: z.string().length(2).nullable(),
  vatNumber: z.string().max(14).nullable(),
  requestIdentifier: z.string().max(64).nullable(),
  checkedAt: z.string().nullable(),
});
export type ViesConsultation = z.infer<typeof viesConsultationSchema>;

export const orderVatDecisionLineSchema = z.object({
  index: z.number().int().min(0),
  row: z.enum(DECISION_ROWS),
  supplyKind: z.enum(['electronic_service', 'virtual_education', 'goods']),
  treatment: lineVatTreatmentSchema,
  netCents: z.number().int(),
  vatCents: z.number().int(),
  grossCents: z.number().int(),
  countsTowardThreshold: z.boolean(),
});
export type OrderVatDecisionLine = z.infer<typeof orderVatDecisionLineSchema>;

export const orderVatDecisionSchema = z.object({
  orderId: z.string().min(1),
  decidedAt: z.string().min(1),
  taxYear: z.number().int(),
  buyerCountry: z.string().regex(/^[A-Z]{2}$/u),
  currency: z.string().length(3),
  lines: z.array(orderVatDecisionLineSchema),
  thresholdNetPlnCents: z.number().int().nullable(),
  destinationTaxation: z.boolean(),
  vies: viesConsultationSchema,
  evidence: z.array(locationEvidenceSchema),
  flags: z.array(crossBorderFlagSchema),
  legalBasis: z.array(z.string()),
});
export type OrderVatDecision = z.infer<typeof orderVatDecisionSchema>;

export const LEGAL_BASIS_BY_ROW: Readonly<Record<DecisionRow, string>> = {
  D1: 'VAT Act art. 5 ust. 1 pkt 1, art. 28b ust. 1, art. 28c ust. 1, art. 22 ust. 1 pkt 3',
  E1: 'VAT Act art. 28k ust. 2 and 3; Directive 2006/112/EC art. 58, art. 59c(1)',
  E2: 'VAT Act art. 28k ust. 1, 3 and 4; Directive 2006/112/EC art. 58, art. 59c',
  E3: 'VAT Act art. 22 ust. 1 pkt 1a, art. 22a ust. 1-3; Directive 2006/112/EC art. 33(a), art. 59c',
  E4: 'VAT Act art. 22 ust. 1 pkt 1a, art. 22a ust. 2 and 4; Directive 2006/112/EC art. 33(a), art. 59c',
  E5: 'VAT Act art. 28g ust. 3; Directive 2006/112/EC art. 54(1)',
  B1: 'VAT Act art. 28b ust. 1, art. 106e ust. 1 pkt 18; Directive 2006/112/EC art. 44, art. 196',
  B2: 'VAT Act art. 13 ust. 1-2, art. 41 ust. 3, art. 42 ust. 1; Directive 2006/112/EC art. 138(1)',
  B3: 'VAT Act art. 42 ust. 1 pkt 2, art. 97 ust. 1',
  B4: 'Regulation (EU) 282/2011 art. 18(2)',
  B5: 'Regulation (EU) 282/2011 art. 18(1)(a) and 18(2)',
  N1: 'VAT Act art. 28k ust. 1, art. 28g ust. 3, art. 28b ust. 1; Directive 2006/112/EC art. 44, art. 54(1), art. 58',
  N2: 'VAT Act art. 2 pkt 8 lit. a, art. 41 ust. 4, 6 and 6a; Directive 2006/112/EC art. 146(1)(a)',
};

export interface OrderDecisionLineInput {
  supplyKind: SupplyKind;
  productVat: InvoiceVatTreatment;
  grossCents: number;
}

export interface OrderDecisionInput {
  buyerCountry: string;
  viesStatus: ViesStatus;
  settings: CrossBorderVatSettings;
  lines: readonly OrderDecisionLineInput[];
  previousYearNetPlnCents: number;
  currentYearNetPlnCents: number;
  toPlnCents: ((cents: number) => number) | null;
}

export type OrderDecisionResult =
  | {
    ok: true;
    destinationTaxation: boolean;
    lines: Omit<OrderVatDecisionLine, 'index'>[];
    thresholdNetPlnCents: number | null;
    flags: CrossBorderFlag[];
    legalBasis: string[];
  }
  | { ok: false; reason: 'destination_rate_missing'; country: string };

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

export const decideOrderVat = (input: OrderDecisionInput): OrderDecisionResult => {
  const decide = (line: OrderDecisionLineInput, destinationTaxation: boolean): LineDecision => decideLineVat({
    buyerCountry: input.buyerCountry,
    viesStatus: input.viesStatus,
    supplyKind: line.supplyKind,
    productVat: line.productVat,
    destinationTaxation,
    vatUeRegistered: input.settings.vatUeRegistered,
  });
  const provisional = input.lines.map((line) => ({ line, decision: decide(line, input.settings.ossOptIn) }));
  const counted = provisional.flatMap(({ line, decision }) =>
    decision.ok && decision.countsTowardThreshold ? [splitGrossByTreatment(line.grossCents, decision.treatment).netCents] : []);
  const saleNet = counted.reduce((sum, cents) => sum + cents, 0);
  const saleNetPln = input.toPlnCents === null ? null : input.toPlnCents(saleNet);
  const destinationTaxation = input.settings.ossOptIn || (counted.length > 0 && ossThresholdExceeded({
    previousYearNetPlnCents: input.previousYearNetPlnCents,
    currentYearNetPlnCents: input.currentYearNetPlnCents,
    saleNetPlnCents: saleNetPln ?? 0,
  }));
  const lines: Omit<OrderVatDecisionLine, 'index'>[] = [];
  const flags: CrossBorderFlag[] = [];
  const rows: DecisionRow[] = [];
  for (const line of input.lines) {
    const decision = decide(line, destinationTaxation);
    if (!decision.ok) return decision;
    lines.push({
      row: decision.row,
      supplyKind: line.supplyKind,
      treatment: decision.treatment,
      grossCents: line.grossCents,
      ...splitGrossByTreatment(line.grossCents, decision.treatment),
      countsTowardThreshold: decision.countsTowardThreshold,
    });
    flags.push(...decision.flags);
    rows.push(decision.row);
  }
  const countedNet = lines.filter((line) => line.countsTowardThreshold).reduce((sum, line) => sum + line.netCents, 0);
  const anyCounted = lines.some((line) => line.countsTowardThreshold);
  const thresholdNetPlnCents = !anyCounted ? 0 : input.toPlnCents === null ? null : input.toPlnCents(countedNet);
  if (thresholdNetPlnCents === null) flags.push('threshold_value_unconverted');
  return {
    ok: true,
    destinationTaxation,
    lines,
    thresholdNetPlnCents,
    flags: unique(flags),
    legalBasis: unique(rows).map((row) => `${row}: ${LEGAL_BASIS_BY_ROW[row]}`),
  };
};
