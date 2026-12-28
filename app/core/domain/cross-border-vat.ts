import { z } from 'zod';

import {
  crossBorderVatSettingsSchema,
  OSS_REGISTRATION_IMPLIES_CHOICE_FROM,
  registrationImpliesDestinationChoice,
  type CourseSupplyClassification,
  type CrossBorderVatSettings,
} from './cross-border-settings.js';
import { destinationStandardRate } from './destination-vat-rates.js';
import { exchangeRateSnapshotSchema, toPlnCents, warsawCalendarDate } from './exchange-rate.js';
import { invoiceVatTreatmentSchema, type InvoiceVatTreatment } from './tenant.js';

export const EU_MEMBER_STATES = [
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU',
  'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK',
] as const;

const euMemberStates: ReadonlySet<string> = new Set(EU_MEMBER_STATES);

type BuyerRegion = 'PL' | 'EU' | 'NON_EU';

const buyerRegion = (country: string): BuyerRegion => {
  if (country === 'PL') return 'PL';
  return euMemberStates.has(country) ? 'EU' : 'NON_EU';
};

export const EU_STATES_OUTSIDE_POLAND = EU_MEMBER_STATES.filter((country) => buyerRegion(country) === 'EU');

export const countriesRuleOutThresholdSale = ({ buyerCountry, deliveryCountry }: { buyerCountry: string | null; deliveryCountry: string | null }): boolean =>
  buyerCountry !== null && [buyerCountry, deliveryCountry].every((country) => country === null || buyerRegion(country) !== 'EU');

export const vatPrefixForCountry = (country: string): string => country === 'GR' ? 'EL' : country;

export const countryForVatPrefix = (prefix: string): string => prefix === 'EL' ? 'GR' : prefix;

export const OSS_THRESHOLD_PLN_CENTS = 4_200_000;

export type SupplyKind = 'electronic_service' | 'virtual_education' | 'goods';

export const supplyKindOf = (
  lineType: 'course' | 'digital_download' | 'membership' | 'physical' | 'shipping',
  courseClassification: CourseSupplyClassification,
): SupplyKind => {
  if (lineType === 'physical' || lineType === 'shipping') return 'goods';
  if (lineType === 'course') return courseClassification;
  return 'electronic_service';
};

const VIES_STATUSES = ['not_given', 'valid', 'invalid', 'unavailable', 'requester_error', 'country_mismatch'] as const;
const viesStatusSchema = z.enum(VIES_STATUSES);

const lineVatTreatmentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('domestic'), vat: invoiceVatTreatmentSchema, procedure: z.literal('WSTO_EE').nullable() }),
  z.object({ kind: z.literal('oss'), country: z.string().length(2), basisPoints: z.number().int().min(0).max(10_000) }),
  z.object({ kind: z.literal('reverse_charge') }),
  z.object({ kind: z.literal('wdt') }),
  z.object({ kind: z.literal('export') }),
  z.object({ kind: z.literal('outside_scope') }),
]);
export type LineVatTreatment = z.infer<typeof lineVatTreatmentSchema>;

const DECISION_ROWS = ['D1', 'E1', 'E2', 'E3', 'E4', 'E5', 'B1', 'B2', 'B3', 'B4', 'N1', 'N2'] as const;
export type DecisionRow = (typeof DECISION_ROWS)[number];

const CROSS_BORDER_FLAGS = ['export_evidence_required'] as const;
const crossBorderFlagSchema = z.enum(CROSS_BORDER_FLAGS);
type CrossBorderFlag = z.infer<typeof crossBorderFlagSchema>;

const MANUAL_HANDLING_REASONS = [
  'order_lines_missing',
  'billing_country_missing',
  'delivery_country_missing',
  'delivery_country_mismatch',
  'destination_rate_missing',
  'oss_registration_missing',
  'oss_registration_ended',
  'seller_vat_exempt',
  'location_evidence_incomplete',
  'location_evidence_conflict',
  'vies_unavailable',
  'vies_requester_error',
  'vat_number_country_mismatch',
  'vat_number_not_tied_to_buyer',
  'tax_point_unclear',
  'intra_community_supply',
  'product_vat_rate_missing',
  'vies_request_date_mismatch',
  'later_sale_decided_first',
  'currency_unsupported',
] as const;
const manualHandlingReasonSchema = z.object({
  reason: z.enum(MANUAL_HANDLING_REASONS),
  lineIndex: z.number().int().min(0).nullable(),
  country: z.string().regex(/^[A-Z]{2}$/u).nullable(),
  laterOrderIds: z.array(z.string().min(1)).optional(),
});
export type ManualHandlingReason = z.infer<typeof manualHandlingReasonSchema>;

const LISTED_LATER_SALES = 20;

export const listedLaterSales = ({ laterOrderIds = [] }: Pick<ManualHandlingReason, 'laterOrderIds'>): { shown: string[]; total: number } | null =>
  laterOrderIds.length === 0 ? null : { shown: laterOrderIds.slice(0, LISTED_LATER_SALES), total: laterOrderIds.length };

export const laterSaleDecidedFirst = (laterOrderIds: readonly string[]): ManualHandlingReason => ({
  reason: 'later_sale_decided_first', lineIndex: null, country: null, ...(laterOrderIds.length === 0 ? {} : { laterOrderIds: [...laterOrderIds] }),
});

type ManualHandlingReasonCode = ManualHandlingReason['reason'];

const ORDER_VAT_DECISION_STATUSES = ['decided', 'manual', 'pending'] as const;

const PENDING_DECISION_REASONS = ['exchange_rate_unavailable', 'earlier_sale_pending'] as const;
const pendingDecisionReasonSchema = z.enum(PENDING_DECISION_REASONS);
export type PendingDecisionReason = z.infer<typeof pendingDecisionReasonSchema>;

export interface LineDecisionInput {
  placeCountry: string;
  business: boolean;
  invalidVatNumber: boolean;
  supplyKind: SupplyKind;
  productVat: InvoiceVatTreatment;
  destinationTaxation: boolean;
  earlierRegistrationMayBind: boolean;
  vatUeRegistered: boolean;
  ossRegistered: boolean;
}

export type LineDecision =
  | { ok: true; row: DecisionRow; treatment: LineVatTreatment; flags: CrossBorderFlag[] }
  | { ok: false; reason: ManualHandlingReasonCode; country: string };

const domestic = (vat: InvoiceVatTreatment, procedure: 'WSTO_EE' | null = null): LineVatTreatment =>
  ({ kind: 'domestic', vat, procedure });

const taxedAtDestination = (supplyKind: SupplyKind, destinationTaxation: boolean): boolean =>
  supplyKind === 'virtual_education' || destinationTaxation;

const destinationTreatment = (placeCountry: string, productVat: InvoiceVatTreatment): LineVatTreatment | null => {
  const rate = destinationStandardRate(placeCountry);
  return rate === null || productVat.kind !== 'rate' || productVat.percent !== 23
    ? null
    : { kind: 'oss', country: rate.country, basisPoints: rate.basisPoints };
};

const consumerInEu = (input: LineDecisionInput): LineDecision => {
  const destination = taxedAtDestination(input.supplyKind, input.destinationTaxation);
  const belowRow: DecisionRow = input.invalidVatNumber ? 'B4' : input.supplyKind === 'goods' ? 'E3' : 'E1';
  if (!destination && input.earlierRegistrationMayBind) return { ok: false, reason: 'oss_registration_ended', country: input.placeCountry };
  if (!destination) return { ok: true, row: belowRow, treatment: domestic(input.productVat, 'WSTO_EE'), flags: [] };
  if (!input.ossRegistered) return { ok: false, reason: 'oss_registration_missing', country: input.placeCountry };
  const treatment = destinationTreatment(input.placeCountry, input.productVat);
  if (treatment === null) return { ok: false, reason: 'destination_rate_missing', country: input.placeCountry };
  const destinationRow: DecisionRow = input.supplyKind === 'virtual_education' ? 'E5' : input.supplyKind === 'goods' ? 'E4' : 'E2';
  return {
    ok: true,
    row: input.invalidVatNumber ? 'B4' : destinationRow,
    treatment,
    flags: [],
  };
};

export const decideLineVat = (input: LineDecisionInput): LineDecision => {
  const region = buyerRegion(input.placeCountry);
  if (region === 'PL') return { ok: true, row: 'D1', treatment: domestic(input.productVat), flags: [] };
  if (region === 'NON_EU') {
    return input.supplyKind === 'goods'
      ? { ok: true, row: 'N2', treatment: { kind: 'export' }, flags: ['export_evidence_required'] }
      : { ok: true, row: 'N1', treatment: { kind: 'outside_scope' }, flags: [] };
  }
  if (input.business) {
    if (input.supplyKind !== 'goods') return { ok: true, row: 'B1', treatment: { kind: 'reverse_charge' }, flags: [] };
    return input.vatUeRegistered
      ? { ok: false, reason: 'intra_community_supply', country: input.placeCountry }
      : { ok: true, row: 'B3', treatment: domestic(input.productVat), flags: [] };
  }
  return consumerInEu(input);
};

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

const LOCATION_EVIDENCE_KINDS = ['billing_address', 'payment_card', 'delivery_address'] as const;
const locationEvidenceSchema = z.object({
  kind: z.enum(LOCATION_EVIDENCE_KINDS),
  country: z.string().regex(/^[A-Z]{2}$/u),
});
export type LocationEvidence = z.infer<typeof locationEvidenceSchema>;

export const evaluateLocationEvidence = (input: {
  billingCountry: string;
  paymentCountry: string | null;
}): { evidence: LocationEvidence[]; manual: 'location_evidence_incomplete' | 'location_evidence_conflict' | null } => {
  const evidence: LocationEvidence[] = [
    { kind: 'billing_address', country: input.billingCountry },
    ...(input.paymentCountry === null ? [] : [{ kind: 'payment_card' as const, country: input.paymentCountry }]),
  ];
  if (input.paymentCountry === null) return { evidence, manual: 'location_evidence_incomplete' };
  return { evidence, manual: input.paymentCountry === input.billingCountry ? null : 'location_evidence_conflict' };
};

const viesConsultationSchema = z.object({
  status: viesStatusSchema,
  countryCode: z.string().length(2).nullable(),
  vatNumber: z.string().max(14).nullable(),
  name: z.string().max(300).nullable(),
  requestIdentifier: z.string().max(64).nullable(),
  requestDate: z.string().max(40).nullable(),
  checkedAt: z.string().nullable(),
});
export type ViesConsultation = z.infer<typeof viesConsultationSchema>;

const comparableName = (name: string): string =>
  name.normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^\p{L}\p{N}]+/gu, '');

export const viesNameMatchesBuyer = (viesName: string | null, buyerName: string | null): boolean => {
  if (viesName === null || buyerName === null) return false;
  const registered = comparableName(viesName);
  return registered.length > 0 && registered === comparableName(buyerName);
};

const registryCalendarDate = (requestDate: string): string | null => {
  const dateOnly = /^(\d{4}-\d{2}-\d{2})(?:Z|[+-]\d{2}:\d{2})?$/u.exec(requestDate);
  if (dateOnly?.[1] !== undefined) return dateOnly[1];
  return Number.isNaN(Date.parse(requestDate)) ? null : warsawCalendarDate(requestDate);
};

const confirmedOnConsultationDay = ({ requestDate, checkedAt }: Pick<ViesConsultation, 'requestDate' | 'checkedAt'>): boolean =>
  requestDate !== null && checkedAt !== null && registryCalendarDate(requestDate) === warsawCalendarDate(checkedAt);

type ViesOutcome = { business: boolean; invalidVatNumber: boolean; manual: ManualHandlingReasonCode | null };

const viesOutcome = (vies: ViesConsultation, buyerName: string | null): ViesOutcome => {
  const consumer = { business: false, invalidVatNumber: false, manual: null };
  switch (vies.status) {
    case 'not_given': return consumer;
    case 'invalid': return { ...consumer, invalidVatNumber: true };
    case 'valid':
      if (!confirmedOnConsultationDay(vies)) return { ...consumer, manual: 'vies_request_date_mismatch' };
      return viesNameMatchesBuyer(vies.name, buyerName)
        ? { ...consumer, business: true }
        : { ...consumer, manual: 'vat_number_not_tied_to_buyer' };
    case 'unavailable': return { ...consumer, manual: 'vies_unavailable' };
    case 'requester_error': return { ...consumer, manual: 'vies_requester_error' };
    case 'country_mismatch': return { ...consumer, manual: 'vat_number_country_mismatch' };
  }
};

export const viesConfirmsBusinessBuyer = (vies: ViesConsultation, buyerName: string | null): boolean =>
  viesOutcome(vies, buyerName).business;

const orderVatDecisionLineSchema = z.object({
  index: z.number().int().min(0),
  row: z.enum(DECISION_ROWS),
  supplyKind: z.enum(['electronic_service', 'virtual_education', 'goods']),
  treatment: lineVatTreatmentSchema,
  netCents: z.number().int(),
  vatCents: z.number().int(),
  grossCents: z.number().int(),
  countsTowardThreshold: z.boolean(),
});
type OrderVatDecisionLine = z.infer<typeof orderVatDecisionLineSchema>;

export const orderVatDecisionSchema = z.object({
  orderId: z.string().min(1),
  mode: z.enum(['live', 'test']),
  status: z.enum(ORDER_VAT_DECISION_STATUSES),
  decidedAt: z.string().min(1),
  taxYear: z.number().int(),
  taxPointDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  buyerCountry: z.string().regex(/^[A-Z]{2}$/u).nullable(),
  deliveryCountry: z.string().regex(/^[A-Z]{2}$/u).nullable(),
  currency: z.string().length(3),
  exchangeRate: exchangeRateSnapshotSchema.nullable(),
  lines: z.array(orderVatDecisionLineSchema),
  thresholdNetPlnCents: z.number().int().nonnegative().nullable(),
  thresholdExceeded: z.boolean(),
  destinationTaxation: z.boolean(),
  settings: crossBorderVatSettingsSchema,
  sellerVatExempt: z.boolean(),
  pendingReason: pendingDecisionReasonSchema.nullable(),
  vies: viesConsultationSchema,
  evidence: z.array(locationEvidenceSchema),
  flags: z.array(crossBorderFlagSchema),
  manualReasons: z.array(manualHandlingReasonSchema),
  legalBasis: z.array(z.string()),
});
export type OrderVatDecision = z.infer<typeof orderVatDecisionSchema>;

export const viesBuyerVatId = ({ status, vies }: Pick<OrderVatDecision, 'status' | 'vies'>): { prefix: string; number: string } | null =>
  status === 'decided' && vies.status === 'valid' && vies.countryCode !== null && vies.vatNumber !== null
    ? { prefix: vies.countryCode, number: vies.vatNumber }
    : null;

export const orderVatDecisionIsDomestic = (decision: Pick<OrderVatDecision, 'status' | 'lines'>): boolean =>
  decision.status === 'decided' && decision.lines.every((line) => line.treatment.kind === 'domestic');

export const LEGAL_BASIS_BY_ROW: Readonly<Record<DecisionRow, string>> = {
  D1: 'VAT Act art. 5 ust. 1 pkt 1, art. 28b ust. 1, art. 28c ust. 1, art. 22 ust. 1 pkt 3',
  E1: 'VAT Act art. 28k ust. 2 and 3; Directive 2006/112/EC art. 58, art. 59c(1)',
  E2: 'VAT Act art. 28k ust. 1, 3 and 4; Directive 2006/112/EC art. 58, art. 59c',
  E3: 'VAT Act art. 22 ust. 1 pkt 1a, art. 22a ust. 1-3; Directive 2006/112/EC art. 33(a), art. 59c',
  E4: 'VAT Act art. 22 ust. 1 pkt 1a, art. 22a ust. 2 and 3; Directive 2006/112/EC art. 33(a), art. 59c',
  E5: 'VAT Act art. 28g ust. 3; Directive 2006/112/EC art. 54(1)',
  B1: 'VAT Act art. 28b ust. 1, art. 106e ust. 1 pkt 18; Directive 2006/112/EC art. 44, art. 196',
  B2: 'VAT Act art. 13 ust. 1-2, art. 41 ust. 3, art. 42 ust. 1; Directive 2006/112/EC art. 138(1)',
  B3: 'VAT Act art. 42 ust. 1 pkt 3, art. 97 ust. 1',
  B4: 'Regulation (EU) 282/2011 art. 18(2)',
  N1: 'VAT Act art. 28k ust. 1, art. 28g ust. 3, art. 28b ust. 1; Directive 2006/112/EC art. 44, art. 54(1), art. 58',
  N2: 'VAT Act art. 2 pkt 8 lit. a, art. 41 ust. 4, 6 and 6a; Directive 2006/112/EC art. 146(1)(a)',
};

const REGISTRATION_CHOICE_LEGAL_BASIS: Readonly<Record<Exclude<SupplyKind, 'virtual_education'>, string>> = {
  electronic_service: 'VAT Act art. 28k ust. 1 and 4a; Directive 2006/112/EC art. 58, art. 59c',
  goods: 'VAT Act art. 22 ust. 1 pkt 1a, art. 22a ust. 3a; Directive 2006/112/EC art. 33(a), art. 59c',
};

const lineLegalBasis = (line: Pick<OrderVatDecisionLine, 'row' | 'supplyKind' | 'treatment'>, chosenByRegistration: boolean): string => {
  if (!chosenByRegistration || line.treatment.kind !== 'oss' || line.supplyKind === 'virtual_education') return `${line.row}: ${LEGAL_BASIS_BY_ROW[line.row]}`;
  const basis = REGISTRATION_CHOICE_LEGAL_BASIS[line.supplyKind];
  return line.row === 'B4' ? `B4: ${LEGAL_BASIS_BY_ROW.B4}; ${basis}` : `${line.row}: ${basis}`;
};

export interface OrderDecisionLineInput {
  supplyKind: SupplyKind;
  productVat: InvoiceVatTreatment | null;
  grossCents: number;
}

export interface OssThresholdState {
  currentYearNetPlnCents: number;
  previousYearNetPlnCents: number;
  currentYearExceeded: boolean;
  previousYearExceeded: boolean;
  pendingOrders: number;
  pendingRegistrationOrders?: number;
  laterFinalSalesReachPlnCents: number | null;
  soldUnderOssRegistration: boolean;
  laterPolishVatOrderIds: string[];
}

export interface OrderDecisionInput {
  buyerCountry: string | null;
  deliveryCountry: string | null;
  buyerName: string | null;
  vies: ViesConsultation;
  cardCountry: string | null;
  linesKnown: boolean;
  taxPointDate: string;
  taxPointClear: boolean;
  sellerVatExempt: boolean;
  settings: CrossBorderVatSettings;
  lines: readonly OrderDecisionLineInput[];
  threshold: OssThresholdState;
  plnRateScaled: number | null;
}

export type OrderDecisionResult =
  | { status: 'blocked' }
  | {
    status: 'decided' | 'manual';
    lines: Omit<OrderVatDecisionLine, 'index'>[] | null;
    thresholdNetPlnCents: number;
    thresholdExceeded: boolean;
    destinationTaxation: boolean;
    evidence: LocationEvidence[];
    flags: CrossBorderFlag[];
    manualReasons: ManualHandlingReason[];
    legalBasis: string[];
  };

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

type ThresholdFacts = Pick<OrderDecisionInput, 'buyerCountry' | 'deliveryCountry' | 'cardCountry' | 'lines'> & { business: boolean };

const placeOfSupply = (line: OrderDecisionLineInput, facts: Pick<ThresholdFacts, 'buyerCountry' | 'deliveryCountry'>): string | null =>
  line.supplyKind === 'goods' ? facts.deliveryCountry ?? facts.buyerCountry : facts.buyerCountry;

const likelyPlaceOfSupply = (line: OrderDecisionLineInput, facts: ThresholdFacts): string | null =>
  line.supplyKind === 'goods'
    ? facts.deliveryCountry ?? facts.buyerCountry ?? facts.cardCountry
    : facts.buyerCountry ?? facts.cardCountry ?? facts.deliveryCountry;

const countsTowardThreshold = (line: OrderDecisionLineInput, facts: ThresholdFacts): boolean => {
  const place = likelyPlaceOfSupply(line, facts);
  return !facts.business && line.grossCents > 0 && line.supplyKind !== 'virtual_education' && place !== null && buyerRegion(place) === 'EU';
};

const thresholdNetCents = (line: OrderDecisionLineInput): number =>
  line.productVat === null ? line.grossCents : splitGrossByTreatment(line.grossCents, domestic(line.productVat)).netCents;

const destinationNetCents = (line: OrderDecisionLineInput, facts: ThresholdFacts): number | null => {
  const place = likelyPlaceOfSupply(line, facts);
  const treatment = place === null || line.productVat === null ? null : destinationTreatment(place, line.productVat);
  return treatment === null ? null : splitGrossByTreatment(line.grossCents, treatment).netCents;
};

const orderThresholdBaseCents = (facts: ThresholdFacts, taxedByRegistrationAlone: boolean): number =>
  facts.lines
    .filter((line) => countsTowardThreshold(line, facts))
    .reduce((sum, line) => sum + ((taxedByRegistrationAlone ? destinationNetCents(line, facts) : null) ?? thresholdNetCents(line)), 0);

const unknownBuyerEvidence = (input: Pick<OrderDecisionInput, 'cardCountry' | 'deliveryCountry'>): LocationEvidence[] => [
  ...(input.cardCountry === null ? [] : [{ kind: 'payment_card' as const, country: input.cardCountry }]),
  ...(input.deliveryCountry === null ? [] : [{ kind: 'delivery_address' as const, country: input.deliveryCountry }]),
];

const domesticByEvidence = (evidence: readonly LocationEvidence[]): boolean =>
  evidence.length > 0 && evidence.every((item) => item.country === 'PL');

export const orderMayCountAtUnknownPlace = (facts: Pick<ThresholdFacts, 'buyerCountry' | 'deliveryCountry' | 'cardCountry' | 'lines'>): boolean =>
  facts.buyerCountry === null && facts.deliveryCountry === null && facts.cardCountry === null
  && facts.lines.some((line) => line.supplyKind !== 'virtual_education' && line.grossCents > 0);

export const orderCountsTowardThreshold = (facts: ThresholdFacts): boolean =>
  facts.lines.some((line) => countsTowardThreshold(line, facts));

const thresholdSettled = (settings: CrossBorderVatSettings, threshold: OssThresholdState): boolean =>
  settings.destinationTaxationChosen
  || threshold.previousYearExceeded
  || threshold.previousYearNetPlnCents > OSS_THRESHOLD_PLN_CENTS
  || threshold.currentYearExceeded
  || threshold.currentYearNetPlnCents > OSS_THRESHOLD_PLN_CENTS;

const changesLaterFinalSale = (threshold: OssThresholdState, netPlnCents: number, exceeded: boolean): boolean => {
  const reach = threshold.laterFinalSalesReachPlnCents;
  return netPlnCents > 0 && reach !== null && (exceeded || reach + netPlnCents > OSS_THRESHOLD_PLN_CENTS);
};

export const decideOrderVat = (input: OrderDecisionInput): OrderDecisionResult => {
  const vies = viesOutcome(input.vies, input.buyerName);
  const facts: ThresholdFacts = { ...input, business: vies.business };
  if (orderCountsTowardThreshold(facts) && input.threshold.pendingOrders > 0) return { status: 'blocked' };
  if (!input.settings.enabled && (input.threshold.pendingRegistrationOrders ?? 0) > 0
    && (orderCountsTowardThreshold(facts) || orderMayCountAtUnknownPlace(facts))) return { status: 'blocked' };
  const settled = thresholdSettled(input.settings, input.threshold);
  const impliedByRegistration = registrationImpliesDestinationChoice(input.settings, input.taxPointDate);
  const baseCents = orderThresholdBaseCents(facts, impliedByRegistration && !settled);
  const thresholdNetPlnCents = input.plnRateScaled === null ? baseCents : toPlnCents(baseCents, input.plnRateScaled);
  const thresholdExceeded = input.threshold.currentYearExceeded
    || input.threshold.currentYearNetPlnCents + thresholdNetPlnCents > OSS_THRESHOLD_PLN_CENTS;
  const chosenOrExceeded = settled || thresholdExceeded;
  const destinationTaxation = chosenOrExceeded || impliedByRegistration;
  const earlierRegistrationMayBind = input.threshold.soldUnderOssRegistration
    && !input.settings.ossRegistered
    && input.taxPointDate >= OSS_REGISTRATION_IMPLIES_CHOICE_FROM;
  const manualReasons: ManualHandlingReason[] = [];
  const manual = (reason: ManualHandlingReasonCode, lineIndex: number | null = null, country: string | null = null) => {
    manualReasons.push({ reason, lineIndex, country });
  };
  const covered = impliedByRegistration && !vies.business && (thresholdNetPlnCents > 0 || orderMayCountAtUnknownPlace(facts));
  const coveredLaterOrderIds = covered ? input.threshold.laterPolishVatOrderIds : [];
  if (coveredLaterOrderIds.length > 0 || changesLaterFinalSale(input.threshold, thresholdNetPlnCents, thresholdExceeded)) {
    manualReasons.push(laterSaleDecidedFirst(coveredLaterOrderIds));
  }
  if (!input.linesKnown) manual('order_lines_missing');
  const consumerServices = input.lines.some((line) => line.supplyKind !== 'goods') && !vies.business;
  const buyerEvidence = input.buyerCountry === null ? unknownBuyerEvidence(input) : [];
  const evidencedPolishBuyer = input.buyerCountry === null
    && !consumerServices
    && domesticByEvidence(buyerEvidence);
  const buyerCountry = evidencedPolishBuyer ? 'PL' : input.buyerCountry;
  if (buyerCountry === null) manual('billing_country_missing');
  if (input.sellerVatExempt) manual('seller_vat_exempt');
  if (!input.taxPointClear) manual('tax_point_unclear');
  if (vies.manual !== null) manual(vies.manual, null, input.vies.countryCode === null ? null : countryForVatPrefix(input.vies.countryCode));
  const location = evidencedPolishBuyer
    ? { evidence: buyerEvidence, manual: null }
    : consumerServices && input.buyerCountry !== null
      ? evaluateLocationEvidence({ billingCountry: input.buyerCountry, paymentCountry: input.cardCountry })
      : { evidence: [], manual: null };
  if (location.manual !== null) manual(location.manual, null, input.buyerCountry);
  const lines: Omit<OrderVatDecisionLine, 'index'>[] = [];
  const flags: CrossBorderFlag[] = [];
  input.lines.forEach((line, index) => {
    if (line.supplyKind === 'goods') {
      if (input.deliveryCountry === null) return manual('delivery_country_missing', index);
      if (vies.business && input.deliveryCountry !== input.buyerCountry) return manual('delivery_country_mismatch', index, input.deliveryCountry);
    }
    if (line.productVat === null) return manual('product_vat_rate_missing', index);
    const place = placeOfSupply(line, { buyerCountry, deliveryCountry: input.deliveryCountry });
    if (place === null) return undefined;
    const decided = decideLineVat({
      placeCountry: place,
      business: vies.business,
      invalidVatNumber: vies.invalidVatNumber,
      supplyKind: line.supplyKind,
      productVat: line.productVat,
      destinationTaxation,
      earlierRegistrationMayBind,
      vatUeRegistered: input.settings.vatUeRegistered,
      ossRegistered: input.settings.ossRegistered,
    });
    if (!decided.ok) return manual(decided.reason, index, decided.country);
    flags.push(...decided.flags);
    lines.push({
      row: decided.row,
      supplyKind: line.supplyKind,
      treatment: decided.treatment,
      grossCents: line.grossCents,
      ...splitGrossByTreatment(line.grossCents, decided.treatment),
      countsTowardThreshold: countsTowardThreshold(line, facts),
    });
    return undefined;
  });
  const status = manualReasons.length === 0 ? 'decided' : 'manual';
  return {
    status,
    lines: status === 'decided' ? lines : null,
    thresholdNetPlnCents,
    thresholdExceeded,
    destinationTaxation,
    evidence: location.evidence,
    flags: status === 'decided' ? unique(flags) : [],
    manualReasons,
    legalBasis: status === 'decided' ? unique(lines.map((line) => lineLegalBasis(line, !chosenOrExceeded && impliedByRegistration))) : [],
  };
};

export const ossRegistrationHistorySchema = z.object({
  soldUnderOssRegistration: z.boolean(),
  pendingRegistrationOrders: z.number().int().nonnegative(),
  laterPolishVatOrderIds: z.array(z.string()),
});

export const ossThresholdCounterSchema = z.object({
  enabled: z.boolean(),
  destinationTaxationChosen: z.boolean(),
  ossRegistered: z.boolean(),
  taxYear: z.number().int(),
  currentYearNetPlnCents: z.number().int(),
  previousYearNetPlnCents: z.number().int(),
  thresholdPlnCents: z.number().int(),
  exceeded: z.boolean(),
  pendingOrders: z.number().int().nonnegative(),
  manualOrders: z.number().int().nonnegative(),
  destinationChoiceBindingEnds: z.string().nullable(),
  soldUnderOssRegistration: z.boolean(),
});
export type OssThresholdCounter = z.infer<typeof ossThresholdCounterSchema>;

export const ossThresholdExceeded = (threshold: Pick<OssThresholdState, 'currentYearNetPlnCents' | 'previousYearNetPlnCents' | 'currentYearExceeded' | 'previousYearExceeded'>): boolean =>
  threshold.previousYearExceeded
  || threshold.currentYearExceeded
  || threshold.previousYearNetPlnCents > OSS_THRESHOLD_PLN_CENTS
  || threshold.currentYearNetPlnCents > OSS_THRESHOLD_PLN_CENTS;
