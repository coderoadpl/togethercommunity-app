import {
  CROSS_BORDER_VAT_DISABLED,
  allocatePaidOrderLineGross,
  appError,
  crossBorderManualHandling,
  crossBorderVatSettingsSchema,
  destinationChoiceBindingEnds,
  effectiveInvoiceBilling,
  err,
  exchangeRateUnavailable,
  invoiceCurrencySchema,
  notFound,
  ok,
  resolveInvoiceVat,
  warsawCalendarDate,
  type AppError,
  type CrossBorderVatSettings,
  type ExchangeRateSnapshot,
  type InvoiceCurrency,
  type InvoiceVatTreatment,
  type OrderLine,
  type OrderListItem,
  type Result,
  type TenantSettings,
} from '#core/domain/index.js';
import { registrationImpliesDestinationChoice } from '#core/domain/cross-border-settings.js';
import {
  OSS_THRESHOLD_PLN_CENTS,
  countryForVatPrefix,
  decideOrderVat,
  orderCountsTowardThreshold,
  ossThresholdExceeded,
  supplyKindOf,
  type ManualHandlingReason,
  type OrderDecisionLineInput,
  type OrderVatDecision,
  type OssThresholdCounter,
  type PendingDecisionReason,
  type ViesConsultation,
} from '#core/domain/cross-border-vat.js';

import type { Ctx } from '../context.js';
import { authorizeTenant } from '../authorize.js';
import type {
  DecisionLockedOrder,
  InvoiceExchangeRatePort,
  OssThresholdTotals,
  OrderVatDecisionRepository,
  PaymentCountryReader,
  ViesPort,
} from '../cross-border-ports.js';
import type { Clock, TenantRepository } from '../ports.js';

export type CrossBorderOrder = Pick<
  OrderListItem,
  'id' | 'status' | 'currency' | 'amountCents' | 'paidAt' | 'createdAt' | 'mode' | 'lines' | 'billing' | 'billingCorrection' | 'shipping' | 'shipment' | 'providerObjectIds'
>;

export interface CrossBorderVatDeps {
  decisions: OrderVatDecisionRepository;
  exchangeRates: InvoiceExchangeRatePort;
  vies: ViesPort;
  paymentCountry?: PaymentCountryReader;
  clock: Clock;
}

const DECIDABLE_ORDER_STATUSES: ReadonlySet<string> = new Set(['paid', 'partially_refunded', 'refunded']);

export const crossBorderSettingsOf = (settings: Pick<TenantSettings, 'crossBorderVat'> | null): CrossBorderVatSettings =>
  settings?.crossBorderVat ?? CROSS_BORDER_VAT_DISABLED;

const orderBuyerCountry = (order: Pick<CrossBorderOrder, 'billing' | 'billingCorrection'>): string | null => {
  const country = effectiveInvoiceBilling(order)?.country.trim().toUpperCase() ?? '';
  return /^[A-Z]{2}$/u.test(country) ? country : null;
};

const orderDeliveryCountry = (order: Pick<CrossBorderOrder, 'shipping'>): string | null =>
  order.shipping?.address.country.toUpperCase() ?? null;

const orderEuVatId = (order: Pick<CrossBorderOrder, 'billing' | 'billingCorrection'>): string | undefined =>
  order.billingCorrection == null ? order.billing?.euVatId : undefined;

const vatNumberContradictsBuyerCountry = (order: Pick<CrossBorderOrder, 'billing' | 'billingCorrection'>): boolean => {
  const euVatId = orderEuVatId(order);
  return euVatId !== undefined && countryForVatPrefix(euVatId.slice(0, 2)) !== orderBuyerCountry(order);
};

export const needsVatDecision = (order: Pick<CrossBorderOrder, 'currency' | 'billing' | 'billingCorrection' | 'shipping'>): boolean =>
  isCrossBorderOrder(order) || orderBuyerCountry(order) === null || vatNumberContradictsBuyerCountry(order);

export const isCrossBorderOrder = (order: Pick<CrossBorderOrder, 'currency' | 'billing' | 'billingCorrection' | 'shipping'>): boolean => {
  const buyer = orderBuyerCountry(order);
  const delivery = orderDeliveryCountry(order);
  return order.currency !== 'PLN' || (buyer !== null && buyer !== 'PL') || (delivery !== null && delivery !== 'PL');
};

const orderTaxPointDate = (order: Pick<CrossBorderOrder, 'paidAt' | 'createdAt'>): string =>
  warsawCalendarDate(order.paidAt ?? order.createdAt);

export const destinationChoiceCovers = (
  order: Pick<CrossBorderOrder, 'mode' | 'paidAt' | 'createdAt'>,
  settings: CrossBorderVatSettings,
  firstChoiceSaleDate: string | null,
): boolean =>
  settings.destinationTaxationChosen
  && (order.mode ?? 'live') === 'live'
  && firstChoiceSaleDate !== null
  && orderTaxPointDate(order) < destinationChoiceBindingEnds(firstChoiceSaleDate);

const taxPointClear = (order: Pick<CrossBorderOrder, 'paidAt' | 'shipment'>): boolean => {
  if (order.paidAt == null) return false;
  const shippedAt = order.shipment?.shippedAt;
  return shippedAt === undefined || Date.parse(shippedAt) >= Date.parse(order.paidAt);
};

const invoiceRateAt = async (
  currency: InvoiceCurrency,
  taxPointDate: string,
  rates: InvoiceExchangeRatePort,
): Promise<Result<ExchangeRateSnapshot | null, AppError>> =>
  currency === 'PLN' ? ok(null) : rates.midRateBefore(currency, taxPointDate);

const NOT_GIVEN: ViesConsultation = { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null };

const vatNumberCountryMismatch = (euVatId: string, deps: Pick<CrossBorderVatDeps, 'clock'>): ViesConsultation => ({
  status: 'country_mismatch', countryCode: euVatId.slice(0, 2), vatNumber: euVatId.slice(2), name: null, requestIdentifier: null, requestDate: null, checkedAt: deps.clock.nowIso(),
});

const viesWithoutRegistry = (order: CrossBorderOrder, deps: Pick<CrossBorderVatDeps, 'clock'>): ViesConsultation => {
  const euVatId = orderEuVatId(order);
  return euVatId !== undefined && vatNumberContradictsBuyerCountry(order) ? vatNumberCountryMismatch(euVatId, deps) : NOT_GIVEN;
};

const consultVies = async (
  order: CrossBorderOrder,
  requesterNip: string | null,
  deps: Pick<CrossBorderVatDeps, 'vies' | 'clock'>,
): Promise<ViesConsultation> => {
  const euVatId = orderEuVatId(order);
  if (euVatId === undefined) return NOT_GIVEN;
  if (vatNumberContradictsBuyerCountry(order)) return vatNumberCountryMismatch(euVatId, deps);
  return deps.vies.checkVatNumber({ prefix: euVatId.slice(0, 2), number: euVatId.slice(2), requesterNip });
};

const lineProductVat = (line: Pick<OrderLine, 'vatRate' | 'vatExemptionBasisKind' | 'vatExemptionBasis'>, workspaceVat: InvoiceVatTreatment | null): InvoiceVatTreatment | null => {
  if (typeof line.vatRate === 'number') return { kind: 'rate', percent: line.vatRate };
  if (line.vatRate === null) return workspaceVat;
  const exemption = resolveInvoiceVat({ invoiceVatMode: 'exempt', invoiceExemptionBasisKind: line.vatExemptionBasisKind ?? null, invoiceExemptionBasis: line.vatExemptionBasis });
  return exemption.ok ? exemption.treatment : null;
};

const decisionLines = (
  order: CrossBorderOrder,
  settings: CrossBorderVatSettings,
  workspaceVat: InvoiceVatTreatment | null,
): OrderDecisionLineInput[] => {
  const lines = order.lines ?? [];
  if (lines.length === 0) return [{ supplyKind: 'electronic_service', productVat: workspaceVat, grossCents: order.amountCents }];
  const amounts = allocatePaidOrderLineGross(lines, order.amountCents);
  return lines.map((line, index) => ({
    supplyKind: supplyKindOf(line.productType, settings.courseSupplyClassification),
    productVat: lineProductVat(line, workspaceVat),
    grossCents: amounts[index] ?? 0,
  }));
};

const cardCountry = async (order: CrossBorderOrder, tenantId: string, reader: PaymentCountryReader | undefined): Promise<string | null> => {
  const paymentIntentId = order.providerObjectIds['paymentIntent'];
  if (reader === undefined || paymentIntentId === undefined) return null;
  const country = await reader.cardCountry(tenantId, order.mode ?? 'live', paymentIntentId);
  return country === null ? null : country.toUpperCase();
};

const sameBilling = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const orderUnchanged = (locked: DecisionLockedOrder, order: CrossBorderOrder): boolean =>
  locked.mode === (order.mode ?? 'live')
  && (locked.paidAt === null ? order.paidAt == null : order.paidAt != null && Date.parse(locked.paidAt) === Date.parse(order.paidAt))
  && sameBilling(effectiveInvoiceBilling(locked), effectiveInvoiceBilling(order))
  && locked.shippingCountry === orderDeliveryCountry(order);

export interface DecideOrderVatInput {
  tenantId: string;
  order: CrossBorderOrder;
  settings: CrossBorderVatSettings;
  workspaceVat: InvoiceVatTreatment | null;
  sellerVatExempt: boolean;
  requesterNip: string | null;
}

const MANUAL_REASON_TEXT: Readonly<Record<ManualHandlingReason['reason'], string>> = {
  order_lines_missing: 'the order has no lines',
  billing_country_missing: 'the billing address has no country',
  delivery_country_missing: 'the goods have no delivery country',
  delivery_country_mismatch: 'the goods for a VAT-registered business are delivered to another country',
  destination_rate_missing: 'no destination VAT rate is maintained for this product',
  oss_registration_missing: 'destination VAT applies, but no Union OSS registration is recorded for this sale',
  oss_registration_ended: 'no Union OSS registration is recorded for the sale, but one covered another sale dated from 1 January 2027, and the choice of taxation at destination it implied may still bind: Together cannot establish that deregistration satisfies the withdrawal-notification requirement, so the seller or their accountant decides',
  seller_vat_exempt: 'the seller is VAT-exempt',
  location_evidence_incomplete: 'the buyer location is not confirmed by the payment card',
  location_evidence_conflict: 'the payment card country contradicts the billing country',
  vies_unavailable: 'the EU VAT number could not be checked',
  vies_requester_error: 'the EU VAT number check rejected the seller details',
  vat_number_country_mismatch: 'the EU VAT number belongs to another country than the billing address',
  vat_number_not_tied_to_buyer: 'the EU VAT number is not registered to the buyer name',
  tax_point_unclear: 'the tax point cannot be established from the order',
  intra_community_supply: 'an intra-Community supply of goods needs its own tax point and transport evidence',
  product_vat_rate_missing: 'the product VAT rate cannot be resolved from the product or the workspace settings',
  vies_request_date_mismatch: 'the EU VAT number confirmation is not dated on the day it was requested',
  later_sale_decided_first: 'a later sale was decided first and this sale puts that decision in question: either counting this sale at its date changes the OSS threshold for the later one, or the Union OSS registration recorded for this sale may also bind the later one, which kept Polish VAT',
  currency_unsupported: 'invoices are not issued in the order currency',
};

export const manualHandlingMessage = (decision: Pick<OrderVatDecision, 'manualReasons'>, order: Pick<CrossBorderOrder, 'lines'>): string => {
  const reasons = decision.manualReasons.map((item) => {
    const product = item.lineIndex === null ? undefined : order.lines?.[item.lineIndex]?.name;
    const subject = [product === undefined ? null : `"${product}"`, item.country].filter((part) => part !== null).join(', ');
    return subject === '' ? MANUAL_REASON_TEXT[item.reason] : `${MANUAL_REASON_TEXT[item.reason]} (${subject})`;
  });
  return `This order needs manual VAT handling: ${reasons.join('; ')}.`;
};

const PENDING_REASON_TEXT: Readonly<Record<PendingDecisionReason, string>> = {
  exchange_rate_unavailable: 'The exchange rate for this sale is not available yet; retry later.',
  earlier_sale_pending: 'An earlier sale that counts toward the OSS threshold is still waiting for its VAT decision; retry later.',
};

const pendingDecisionError = (decision: Pick<OrderVatDecision, 'pendingReason'>): AppError =>
  exchangeRateUnavailable(PENDING_REASON_TEXT[decision.pendingReason ?? 'exchange_rate_unavailable']);

export const storedDecisionGate = (
  decision: OrderVatDecision,
  order: Pick<CrossBorderOrder, 'lines'>,
): Result<OrderVatDecision, AppError> => {
  if (decision.status === 'manual') return err(crossBorderManualHandling(manualHandlingMessage(decision, order)));
  if (decision.status === 'pending') return err(pendingDecisionError(decision));
  return ok(decision);
};

interface DecisionFacts {
  buyerCountry: string | null;
  deliveryCountry: string | null;
  taxPointDate: string;
  taxYear: number;
  mode: 'live' | 'test';
  lines: OrderDecisionLineInput[];
  currencySupported: boolean;
  rate: Result<ExchangeRateSnapshot | null, AppError>;
  vies: ViesConsultation;
  card: string | null;
}

const gatherDecisionFacts = async (
  input: DecideOrderVatInput,
  deps: CrossBorderVatDeps,
): Promise<Result<DecisionFacts, AppError>> => {
  const { tenantId, order, settings } = input;
  const buyerCountry = orderBuyerCountry(order);
  const taxPointDate = orderTaxPointDate(order);
  const currency = invoiceCurrencySchema.safeParse(order.currency);
  const rate = currency.success ? await invoiceRateAt(currency.data, taxPointDate, deps.exchangeRates) : ok(null);
  if (!rate.ok && rate.error.code !== 'exchange_rate_unavailable') return rate;
  return ok({
    buyerCountry,
    deliveryCountry: orderDeliveryCountry(order),
    taxPointDate,
    taxYear: Number(taxPointDate.slice(0, 4)),
    mode: order.mode ?? 'live',
    lines: decisionLines(order, settings, input.workspaceVat),
    currencySupported: currency.success,
    rate,
    vies: rate.ok && currency.success ? await consultVies(order, input.requesterNip, deps) : viesWithoutRegistry(order, deps),
    card: await cardCountry(order, tenantId, deps.paymentCountry),
  });
};

const baseDecision = (input: DecideOrderVatInput, facts: DecisionFacts, now: string) => ({
  orderId: input.order.id,
  mode: facts.mode,
  decidedAt: now,
  taxYear: facts.taxYear,
  taxPointDate: facts.taxPointDate,
  buyerCountry: facts.buyerCountry,
  deliveryCountry: facts.deliveryCountry,
  currency: input.order.currency,
  settings: input.settings,
  sellerVatExempt: input.sellerVatExempt,
});

type UndecidedOutcome =
  | { status: 'pending'; pendingReason: PendingDecisionReason; vies: ViesConsultation }
  | { status: 'manual'; manualReasons: ManualHandlingReason[]; vies: ViesConsultation };

const undecided = (input: DecideOrderVatInput, facts: DecisionFacts, now: string, outcome: UndecidedOutcome): OrderVatDecision => ({
  ...baseDecision(input, facts, now),
  pendingReason: null,
  exchangeRate: null,
  lines: [],
  thresholdNetPlnCents: null,
  thresholdExceeded: false,
  destinationTaxation: false,
  evidence: [],
  flags: [],
  manualReasons: [],
  legalBasis: [],
  ...outcome,
});

const pendingDecision = (input: DecideOrderVatInput, facts: DecisionFacts, now: string, pendingReason: PendingDecisionReason): OrderVatDecision =>
  undecided(input, facts, now, { status: 'pending', pendingReason, vies: NOT_GIVEN });

const pendingOutsideThreshold = (input: DecideOrderVatInput, facts: DecisionFacts, now: string): OrderVatDecision =>
  ({ ...pendingDecision(input, facts, now, 'exchange_rate_unavailable'), thresholdNetPlnCents: 0 });

const mayCountTowardThreshold = (facts: DecisionFacts): boolean =>
  orderCountsTowardThreshold({ buyerCountry: facts.buyerCountry, deliveryCountry: facts.deliveryCountry, cardCountry: facts.card, lines: facts.lines, business: false });

const mayCountAtUnknownPlace = (facts: DecisionFacts): boolean =>
  facts.buyerCountry === null && facts.deliveryCountry === null && facts.card === null
  && facts.lines.some((line) => line.supplyKind !== 'virtual_education');

const unsupportedCurrencyDecision = (input: DecideOrderVatInput, facts: DecisionFacts, totals: OssThresholdTotals, now: string): OrderVatDecision => {
  const mayCount = mayCountAtUnknownPlace(facts) || mayCountTowardThreshold(facts);
  const coversLaterPolishVatSale = mayCount && totals.laterSaleKeptPolishVat && registrationImpliesDestinationChoice(input.settings, facts.taxPointDate);
  const reasons = ['currency_unsupported', ...(coversLaterPolishVatSale ? ['later_sale_decided_first' as const] : [])] as const;
  return {
    ...undecided(input, facts, now, { status: 'manual', manualReasons: reasons.map((reason) => ({ reason, lineIndex: null, country: null })), vies: facts.vies }),
    thresholdNetPlnCents: mayCount ? null : 0,
  };
};

const computeDecision = (
  input: DecideOrderVatInput,
  facts: DecisionFacts,
  totals: OssThresholdTotals,
  now: string,
): Result<OrderVatDecision, AppError> => {
  const { order, settings } = input;
  if (!facts.currencySupported) return ok(unsupportedCurrencyDecision(input, facts, totals, now));
  const rateMissing = !facts.rate.ok;
  if (rateMissing && mayCountTowardThreshold(facts)) {
    return ok(pendingDecision(input, facts, now, 'exchange_rate_unavailable'));
  }
  const result = decideOrderVat({
    buyerCountry: facts.buyerCountry,
    deliveryCountry: facts.deliveryCountry,
    buyerName: effectiveInvoiceBilling(order)?.companyName.trim() || null,
    vies: facts.vies,
    cardCountry: facts.card,
    taxPointDate: facts.taxPointDate,
    linesKnown: (order.lines ?? []).length > 0,
    taxPointClear: taxPointClear(order),
    sellerVatExempt: input.sellerVatExempt,
    settings,
    lines: facts.lines,
    threshold: totals,
    plnRateScaled: facts.rate.ok ? facts.rate.value?.rateScaled ?? null : null,
  });
  if (result.status === 'blocked') return ok(pendingDecision(input, facts, now, 'earlier_sale_pending'));
  if (rateMissing && result.status !== 'manual') return ok(pendingOutsideThreshold(input, facts, now));
  return ok({
    ...baseDecision(input, facts, now),
    status: result.status,
    pendingReason: null,
    exchangeRate: facts.rate.ok ? facts.rate.value : null,
    lines: (result.lines ?? []).map((line, index) => ({ index, ...line })),
    thresholdNetPlnCents: result.thresholdNetPlnCents,
    thresholdExceeded: result.thresholdExceeded,
    destinationTaxation: result.destinationTaxation,
    vies: facts.vies,
    evidence: result.evidence,
    flags: result.flags,
    manualReasons: result.manualReasons,
    legalBasis: result.legalBasis,
  });
};

const refusingPending = (decided: Result<OrderVatDecision, AppError>, facts: DecisionFacts): Result<OrderVatDecision, AppError> => {
  if (!decided.ok || decided.value.status !== 'pending') return decided;
  return !facts.rate.ok ? facts.rate : err(pendingDecisionError(decided.value));
};

const notPaid = () => appError('conflict', 'A VAT decision is taken only for a paid order');

const withRecordedElection = (input: DecideOrderVatInput, stored: OrderVatDecision | null): DecideOrderVatInput =>
  stored === null ? input : { ...input, settings: stored.settings, sellerVatExempt: stored.sellerVatExempt };

const sameElection = (a: Pick<OrderVatDecision, 'settings' | 'sellerVatExempt'>, b: Pick<DecideOrderVatInput, 'settings' | 'sellerVatExempt'>): boolean =>
  a.sellerVatExempt === b.sellerVatExempt && crossBorderVatSettingsSchema.keyof().options.every((key) => a.settings[key] === b.settings[key]);

const unchangedPending = (stored: OrderVatDecision | null, computed: Result<OrderVatDecision, AppError>): stored is OrderVatDecision =>
  stored !== null && computed.ok && computed.value.status === 'pending'
  && computed.value.pendingReason === stored.pendingReason
  && computed.value.thresholdNetPlnCents === stored.thresholdNetPlnCents;

export const decideStoredOrderVat = async (
  input: DecideOrderVatInput,
  deps: CrossBorderVatDeps,
): Promise<Result<OrderVatDecision, AppError>> => {
  const { tenantId, order } = input;
  const stored = await deps.decisions.findByOrder(tenantId, order.id);
  if (stored !== null && stored.status !== 'pending') return ok(stored);
  if (!DECIDABLE_ORDER_STATUSES.has(order.status)) return err(notPaid());
  const recorded = withRecordedElection(input, stored);
  const facts = await gatherDecisionFacts(recorded, deps);
  if (!facts.ok) return facts;
  const position = { orderId: order.id, taxPointDate: facts.value.taxPointDate };
  const decided = await deps.decisions.decide(tenantId, { ...position, mode: facts.value.mode, taxYear: facts.value.taxYear }, (locked) => {
    if (locked.order === null) return err(notFound('Order not found'));
    if (locked.stored !== null && locked.stored.status !== 'pending') return ok(locked.stored);
    if (!DECIDABLE_ORDER_STATUSES.has(locked.order.status)) return err(notPaid());
    if (!orderUnchanged(locked.order, order)) return err(appError('conflict', 'The order changed while its VAT decision was taken; retry.', { reason: 'order_changed' }));
    if (locked.stored !== null && !sameElection(locked.stored, recorded)) {
      return err(appError('conflict', 'The VAT decision for this order changed while it was taken; retry.', { reason: 'vat_decision_changed' }));
    }
    const computed = computeDecision(recorded, facts.value, locked.totals, deps.clock.nowIso());
    return unchangedPending(locked.stored, computed) ? ok(locked.stored) : computed;
  });
  return refusingPending(decided, facts.value);
};

export const previewOrderVat = async (
  input: DecideOrderVatInput,
  deps: CrossBorderVatDeps,
): Promise<Result<OrderVatDecision, AppError>> => {
  const { tenantId, order } = input;
  const stored = await deps.decisions.findByOrder(tenantId, order.id);
  if (stored !== null && stored.status !== 'pending') return ok(stored);
  if (!DECIDABLE_ORDER_STATUSES.has(order.status)) return err(notPaid());
  const recorded = withRecordedElection(input, stored);
  const facts = await gatherDecisionFacts(recorded, deps);
  if (!facts.ok) return facts;
  const totals = await deps.decisions.thresholdTotals(tenantId, facts.value.mode, facts.value.taxYear, { orderId: order.id, taxPointDate: facts.value.taxPointDate });
  return refusingPending(computeDecision(recorded, facts.value, totals, deps.clock.nowIso()), facts.value);
};

export const getOssThresholdCounter = async (
  ctx: Ctx,
  deps: {
    decisions: Pick<OrderVatDecisionRepository, 'thresholdTotals' | 'firstDestinationChoiceSaleDate'>;
    tenants: Pick<TenantRepository, 'findSettings'>;
    clock: Clock;
  },
): Promise<Result<OssThresholdCounter, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:settings:read');
  if (!tenant.ok) return tenant;
  const settings = crossBorderSettingsOf(await deps.tenants.findSettings(tenant.value));
  const taxYear = Number(warsawCalendarDate(deps.clock.nowIso()).slice(0, 4));
  const totals = await deps.decisions.thresholdTotals(tenant.value, 'live', taxYear, null);
  const firstSale = await deps.decisions.firstDestinationChoiceSaleDate(tenant.value);
  return ok({
    enabled: settings.enabled,
    destinationTaxationChosen: settings.destinationTaxationChosen,
    ossRegistered: settings.ossRegistered,
    taxYear,
    currentYearNetPlnCents: totals.currentYearNetPlnCents,
    previousYearNetPlnCents: totals.previousYearNetPlnCents,
    thresholdPlnCents: OSS_THRESHOLD_PLN_CENTS,
    exceeded: ossThresholdExceeded(totals),
    pendingOrders: totals.pendingOrders,
    manualOrders: totals.manualOrders,
    destinationChoiceBindingEnds: firstSale === null ? null : destinationChoiceBindingEnds(firstSale),
    soldUnderOssRegistration: totals.soldUnderOssRegistration,
  });
};

export const getOrderVatDecision = async (
  ctx: Ctx,
  orderId: string,
  deps: { decisions: Pick<OrderVatDecisionRepository, 'findByOrder'> },
): Promise<Result<OrderVatDecision | null, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:read');
  if (!tenant.ok) return tenant;
  return ok(await deps.decisions.findByOrder(tenant.value, orderId));
};
