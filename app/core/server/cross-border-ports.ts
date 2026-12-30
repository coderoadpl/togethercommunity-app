import type { AppError } from '#core/domain/errors.js';
import type { BillingData, OrderStatus } from '#core/domain/commerce.js';
import type { ExchangeRateSnapshot, ForeignInvoiceCurrency } from '#core/domain/exchange-rate.js';
import type { OrderVatDecision, ViesConsultation } from '#core/domain/cross-border-vat.js';
import type { Result } from '#core/domain/result.js';

export interface InvoiceExchangeRatePort {
  midRateBefore(currency: ForeignInvoiceCurrency, taxPointDate: string): Promise<Result<ExchangeRateSnapshot, AppError>>;
}

export interface ViesPort {
  checkVatNumber(input: { prefix: string; number: string; requesterNip: string | null }): Promise<ViesConsultation>;
}

export interface OssThresholdTotals {
  currentYearNetPlnCents: number;
  previousYearNetPlnCents: number;
  currentYearExceeded: boolean;
  previousYearExceeded: boolean;
  pendingOrders: number;
  pendingRegistrationOrders?: number;
  manualOrders: number;
  laterFinalSalesReachPlnCents: number | null;
  soldUnderOssRegistration: boolean;
  laterPolishVatOrderIds: string[];
}

export const emptyOssThresholdTotals = (): OssThresholdTotals => ({
  currentYearNetPlnCents: 0,
  previousYearNetPlnCents: 0,
  currentYearExceeded: false,
  previousYearExceeded: false,
  pendingOrders: 0,
  manualOrders: 0,
  laterFinalSalesReachPlnCents: null,
  soldUnderOssRegistration: false,
  laterPolishVatOrderIds: [],
});

export interface LedgerPosition {
  orderId: string;
  taxPointDate: string;
}

export interface DecisionLockedOrder {
  status: OrderStatus;
  mode: 'live' | 'test';
  paidAt: string | null;
  billing: BillingData | null;
  billingCorrection: BillingData | null;
  shippingCountry: string | null;
}

export interface OrderVatDecisionLock {
  order: DecisionLockedOrder | null;
  stored: OrderVatDecision | null;
  totals: OssThresholdTotals;
}

export interface OrderVatDecisionRepository {
  findByOrder(tenantId: string, orderId: string): Promise<OrderVatDecision | null>;
  thresholdTotals(tenantId: string, mode: 'live' | 'test', taxYear: number, position: LedgerPosition | null): Promise<OssThresholdTotals>;
  firstDestinationChoiceSaleDate(tenantId: string): Promise<string | null>;
  hasOssRegistrationExposure(tenantId: string, mode: 'live' | 'test'): Promise<boolean>;
  withOssThresholdLock<T>(tenantId: string, mode: 'live' | 'test', work: () => Promise<T>): Promise<T>;
  decide(
    tenantId: string,
    input: LedgerPosition & { mode: 'live' | 'test'; taxYear: number; readThresholdTotals?: boolean },
    compute: (locked: OrderVatDecisionLock) => Result<OrderVatDecision, AppError>,
  ): Promise<Result<OrderVatDecision, AppError>>;
}

export interface PaymentCountryReader {
  cardCountry(tenantId: string, mode: 'live' | 'test', paymentIntentId: string): Promise<string | null>;
}
