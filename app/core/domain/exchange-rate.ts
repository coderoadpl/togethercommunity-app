import { z } from 'zod';

export const INVOICE_CURRENCIES = ['PLN', 'EUR', 'USD', 'GBP'] as const;
export const invoiceCurrencySchema = z.enum(INVOICE_CURRENCIES);
export type InvoiceCurrency = z.infer<typeof invoiceCurrencySchema>;
export type ForeignInvoiceCurrency = Exclude<InvoiceCurrency, 'PLN'>;

export const RATE_SCALE = 10_000;

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

export const exchangeRateSnapshotSchema = z.object({
  source: z.literal('NBP_A'),
  currency: z.enum(['EUR', 'USD', 'GBP']),
  tableNumber: z.string().min(1).max(64),
  effectiveDate: isoDateSchema,
  rate: z.string().regex(/^\d{1,4}\.\d{1,4}$/u),
  rateScaled: z.number().int().positive(),
  taxPointDate: isoDateSchema,
  fetchedAt: z.string().min(1),
});
export type ExchangeRateSnapshot = z.infer<typeof exchangeRateSnapshotSchema>;

export const parseScaledRate = (decimal: string): number | null => {
  const match = /^(\d{1,4})\.(\d{1,4})$/u.exec(decimal);
  if (match === null) return null;
  const [, whole = '', fraction = ''] = match;
  const scaled = Number(whole) * RATE_SCALE + Number(fraction.padEnd(4, '0'));
  return scaled > 0 ? scaled : null;
};

export const toPlnCents = (cents: number, rateScaled: number): number =>
  Math.sign(cents) * Math.round(Math.abs(cents) * rateScaled / RATE_SCALE);

const addDays = (isoDate: string, days: number): string => {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

export const RATE_LOOKBACK_DAYS = 10;

export const rateLookupWindow = (taxPointDate: string): { from: string; to: string } => ({
  from: addDays(taxPointDate, -RATE_LOOKBACK_DAYS),
  to: addDays(taxPointDate, -1),
});

export const wdtTaxPointDate = (supplyDate: string, issueDate: string): string => {
  const [year = 0, month = 1] = supplyDate.split('-').map(Number);
  const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  const cap = `${String(next.year)}-${String(next.month).padStart(2, '0')}-15`;
  return issueDate < cap ? issueDate : cap;
};

export const warsawCalendarDate = (iso: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
