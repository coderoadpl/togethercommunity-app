import type { AppError } from '#core/domain/errors.js';
import type { ExchangeRateSnapshot, ForeignInvoiceCurrency } from '#core/domain/exchange-rate.js';
import type { ViesConsultation } from '#core/domain/cross-border-vat.js';
import type { Result } from '#core/domain/result.js';

export interface InvoiceExchangeRatePort {
  midRateBefore(currency: ForeignInvoiceCurrency, taxPointDate: string): Promise<Result<ExchangeRateSnapshot, AppError>>;
}

export interface ViesPort {
  checkVatNumber(input: { prefix: string; number: string; requesterNip: string }): Promise<ViesConsultation>;
}
