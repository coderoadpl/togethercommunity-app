import type { AppError } from '#core/domain/errors.js';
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
  unconvertedOrders: number;
}

export interface OrderVatDecisionRepository {
  record(tenantId: string, decision: OrderVatDecision): Promise<OrderVatDecision>;
  findByOrder(tenantId: string, orderId: string): Promise<OrderVatDecision | null>;
  thresholdTotals(tenantId: string, taxYear: number): Promise<OssThresholdTotals>;
}

export interface PaymentCountryReader {
  cardCountry(tenantId: string, mode: 'live' | 'test', paymentIntentId: string): Promise<string | null>;
}
