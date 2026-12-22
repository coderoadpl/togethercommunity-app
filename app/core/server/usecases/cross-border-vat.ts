import {
  CROSS_BORDER_VAT_DISABLED,
  OSS_THRESHOLD_PLN_CENTS,
  allocatePaidOrderLineGross,
  buyerRegion,
  countryForVatPrefix,
  crossBorderRateMissing,
  decideOrderVat,
  effectiveInvoiceBilling,
  err,
  evaluateLocationEvidence,
  invoiceCurrencySchema,
  ok,
  orderLineVatTreatment,
  supplyKindOf,
  toPlnCents,
  validation,
  warsawCalendarDate,
  type AppError,
  type CrossBorderVatSettings,
  type ExchangeRateSnapshot,
  type InvoiceVatTreatment,
  type OrderDecisionLineInput,
  type OrderListItem,
  type OrderVatDecision,
  type Result,
  type TenantSettings,
  type ViesConsultation,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import { authorizeTenant } from '../authorize.js';
import type {
  InvoiceExchangeRatePort,
  OrderVatDecisionRepository,
  PaymentCountryReader,
  ViesPort,
} from '../cross-border-ports.js';
import type { Clock, TenantRepository } from '../ports.js';

export type CrossBorderOrder = Pick<
  OrderListItem,
  'id' | 'currency' | 'amountCents' | 'paidAt' | 'createdAt' | 'mode' | 'lines' | 'billing' | 'billingCorrection' | 'providerObjectIds'
>;

export interface CrossBorderVatDeps {
  decisions: OrderVatDecisionRepository;
  exchangeRates: InvoiceExchangeRatePort;
  vies: ViesPort;
  paymentCountry?: PaymentCountryReader;
  clock: Clock;
}

export const crossBorderSettingsOf = (settings: Pick<TenantSettings, 'crossBorderVat'> | null): CrossBorderVatSettings =>
  settings?.crossBorderVat ?? CROSS_BORDER_VAT_DISABLED;

const orderBuyerCountry = (order: Pick<CrossBorderOrder, 'billing' | 'billingCorrection'>): string =>
  effectiveInvoiceBilling(order)?.country.toUpperCase() ?? 'PL';

export const isCrossBorderOrder = (order: Pick<CrossBorderOrder, 'currency' | 'billing' | 'billingCorrection'>): boolean =>
  order.currency !== 'PLN' || orderBuyerCountry(order) !== 'PL';

export const orderTaxPointDate = (order: Pick<CrossBorderOrder, 'paidAt' | 'createdAt'>): string =>
  warsawCalendarDate(order.paidAt ?? order.createdAt);

export const invoiceRateAt = async (
  currency: string,
  taxPointDate: string,
  rates: InvoiceExchangeRatePort,
): Promise<Result<ExchangeRateSnapshot | null, AppError>> => {
  if (currency === 'PLN') return ok(null);
  const parsed = invoiceCurrencySchema.exclude(['PLN']).safeParse(currency);
  if (!parsed.success) return err(validation(`Invoices in ${currency} are not supported`));
  return rates.midRateBefore(parsed.data, taxPointDate);
};

const NOT_GIVEN: ViesConsultation = { status: 'not_given', countryCode: null, vatNumber: null, requestIdentifier: null, checkedAt: null };

const consultVies = async (
  order: CrossBorderOrder,
  buyerCountry: string,
  requesterNip: string | null,
  deps: Pick<CrossBorderVatDeps, 'vies' | 'clock'>,
): Promise<ViesConsultation> => {
  const euVatId = order.billingCorrection == null ? order.billing?.euVatId : undefined;
  if (euVatId === undefined || buyerRegion(buyerCountry) !== 'EU') return NOT_GIVEN;
  const prefix = euVatId.slice(0, 2);
  const number = euVatId.slice(2);
  if (countryForVatPrefix(prefix) !== buyerCountry) {
    return { status: 'invalid', countryCode: prefix, vatNumber: number, requestIdentifier: null, checkedAt: deps.clock.nowIso() };
  }
  return deps.vies.checkVatNumber({ prefix, number, requesterNip });
};

const decisionLines = (
  order: CrossBorderOrder,
  settings: CrossBorderVatSettings,
  fallbackVat: InvoiceVatTreatment,
): OrderDecisionLineInput[] => {
  const lines = order.lines ?? [];
  if (lines.length === 0) return [{ supplyKind: 'electronic_service', productVat: fallbackVat, grossCents: order.amountCents }];
  const amounts = allocatePaidOrderLineGross(lines, order.amountCents);
  return lines.map((line, index) => ({
    supplyKind: supplyKindOf(line.productType, settings.courseSupplyClassification),
    productVat: orderLineVatTreatment(line, fallbackVat),
    grossCents: amounts[index] ?? 0,
  }));
};

const cardCountry = async (order: CrossBorderOrder, tenantId: string, reader: PaymentCountryReader | undefined): Promise<string | null> => {
  const paymentIntentId = order.providerObjectIds['paymentIntent'];
  if (reader === undefined || paymentIntentId === undefined) return null;
  const country = await reader.cardCountry(tenantId, order.mode, paymentIntentId);
  return country === null ? null : country.toUpperCase();
};

export interface DecideOrderVatInput {
  tenantId: string;
  order: CrossBorderOrder;
  settings: CrossBorderVatSettings;
  fallbackVat: InvoiceVatTreatment;
  requesterNip: string | null;
}

export const decideStoredOrderVat = async (
  input: DecideOrderVatInput,
  deps: CrossBorderVatDeps,
): Promise<Result<OrderVatDecision, AppError>> => {
  const { tenantId, order, settings } = input;
  const stored = await deps.decisions.findByOrder(tenantId, order.id);
  if (stored !== null) return ok(stored);
  const buyerCountry = orderBuyerCountry(order);
  const taxPointDate = orderTaxPointDate(order);
  const rate = await invoiceRateAt(order.currency, taxPointDate, deps.exchangeRates);
  if (!rate.ok) return rate;
  const taxYear = Number(taxPointDate.slice(0, 4));
  const totals = await deps.decisions.thresholdTotals(tenantId, taxYear);
  const vies = await consultVies(order, buyerCountry, input.requesterNip, deps);
  const rateScaled = rate.value?.rateScaled;
  const decided = decideOrderVat({
    buyerCountry,
    viesStatus: vies.status,
    settings,
    lines: decisionLines(order, settings, input.fallbackVat),
    previousYearNetPlnCents: totals.previousYearNetPlnCents,
    currentYearNetPlnCents: totals.currentYearNetPlnCents,
    toPlnCents: rateScaled === undefined ? (cents) => cents : (cents) => toPlnCents(cents, rateScaled),
  });
  if (!decided.ok) {
    return err(crossBorderRateMissing(
      `No destination VAT rate is maintained for ${decided.country} and this product's VAT rate. Invoice this order manually and ask for the rate table to be extended.`,
    ));
  }
  const digitalConsumerSale = decided.lines.some((line) => line.countsTowardThreshold || line.supplyKind === 'virtual_education')
    && buyerRegion(buyerCountry) === 'EU' && vies.status !== 'valid';
  const location = digitalConsumerSale
    ? evaluateLocationEvidence({ billingCountry: buyerCountry, ipCountry: null, paymentCountry: await cardCountry(order, tenantId, deps.paymentCountry) })
    : { evidence: [], flags: [] };
  const decision: OrderVatDecision = {
    orderId: order.id,
    decidedAt: deps.clock.nowIso(),
    taxYear,
    buyerCountry,
    currency: order.currency,
    lines: decided.lines.map((line, index) => ({ index, ...line })),
    thresholdNetPlnCents: decided.thresholdNetPlnCents,
    destinationTaxation: decided.destinationTaxation,
    vies,
    evidence: location.evidence,
    flags: [...decided.flags, ...location.flags],
    legalBasis: decided.legalBasis,
  };
  return ok(await deps.decisions.record(tenantId, decision));
};

export interface OssThresholdCounter {
  enabled: boolean;
  ossOptIn: boolean;
  taxYear: number;
  currentYearNetPlnCents: number;
  previousYearNetPlnCents: number;
  thresholdPlnCents: number;
  exceeded: boolean;
  unconvertedOrders: number;
}

export const getOssThresholdCounter = async (
  ctx: Ctx,
  deps: { decisions: Pick<OrderVatDecisionRepository, 'thresholdTotals'>; tenants: Pick<TenantRepository, 'findSettings'>; clock: Clock },
): Promise<Result<OssThresholdCounter, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:settings:read');
  if (!tenant.ok) return tenant;
  const settings = crossBorderSettingsOf(await deps.tenants.findSettings(tenant.value));
  const taxYear = Number(warsawCalendarDate(deps.clock.nowIso()).slice(0, 4));
  const totals = await deps.decisions.thresholdTotals(tenant.value, taxYear);
  return ok({
    enabled: settings.enabled,
    ossOptIn: settings.ossOptIn,
    taxYear,
    currentYearNetPlnCents: totals.currentYearNetPlnCents,
    previousYearNetPlnCents: totals.previousYearNetPlnCents,
    thresholdPlnCents: OSS_THRESHOLD_PLN_CENTS,
    exceeded: totals.previousYearNetPlnCents > OSS_THRESHOLD_PLN_CENTS || totals.currentYearNetPlnCents > OSS_THRESHOLD_PLN_CENTS,
    unconvertedOrders: totals.unconvertedOrders,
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
