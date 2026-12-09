import { err, integrationNotConfigured, integrationUnavailable, lookupNipSchema, notFound, ok, validation, type AppError, type Result } from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { InvoiceRepository, OrderDetailRepository, VatRegister } from '../ports.js';
import { checkInvoiceBillingCorrectionOrder, checkInvoiceBillingCorrectionRecords } from './invoices.js';
import { claimRateLimitWindow, type PublicRateLimitDeps } from './public-rate-limit.js';

type BillingLookupDeps = PublicRateLimitDeps & { register: VatRegister };

const WARSAW = 'Europe/Warsaw';
const warsawDate = new Intl.DateTimeFormat('sv-SE', { timeZone: WARSAW, year: 'numeric', month: '2-digit', day: '2-digit' });
const warsawHour = new Intl.DateTimeFormat('en-GB', { timeZone: WARSAW, hour: 'numeric', hourCycle: 'h23' });
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const DAILY_TOTAL_LIMIT = 80;
const DAILY_PUBLIC_LIMIT = 60;
const DAILY_PUBLIC_ADDRESS_LIMIT = 10;
const warsawMidnight = (utcMidnight: number): number =>
  utcMidnight - Number(warsawHour.format(utcMidnight)) * HOUR_MS;

const normalized = (text: string): string => text.trim().replace(/\s+/gu, ' ');

const splitAddress = (address: string) => {
  const match = /^(.*), (\d{2}-\d{3}) (.+)$/u.exec(address);
  return match === null ? { address, postalCode: '', city: '' }
    : { address: (match[1] ?? '').trim(), postalCode: match[2] ?? '', city: match[3] ?? '' };
};

const lookupBilling = async (input: { nip: string; publicAddress?: string }, deps: BillingLookupDeps | undefined) => {
  const nip = lookupNipSchema.safeParse(input.nip);
  if (!nip.success) return err(validation('NIP must contain 10 digits and a valid checksum'));
  if (deps === undefined) return err(integrationUnavailable());

  const now = deps.clock.nowIso();
  const date = warsawDate.format(new Date(now));
  const utcMidnight = Date.parse(`${date}T00:00:00.000Z`);
  const midnight = warsawMidnight(utcMidnight);
  const startsAt = new Date(midnight).toISOString();
  const windowMs = warsawMidnight(utcMidnight + DAY_MS) - midnight;
  const limiter = { buckets: deps.buckets, clock: { nowIso: () => now } };
  const claimDaily = (scope: string, key: string, limit: number) => claimRateLimitWindow({
    scope, key: `${key}:${date}`, window: { limit, startsAt, windowMs },
  }, limiter);
  if (input.publicAddress !== undefined) {
    const perAddress = await claimDaily('billing-lookup:ip:daily', input.publicAddress, DAILY_PUBLIC_ADDRESS_LIMIT);
    if (!perAddress.ok) return perAddress;
    const publicShare = await claimDaily('vat-register:public:daily', 'platform', DAILY_PUBLIC_LIMIT);
    if (!publicShare.ok) return publicShare;
  }
  const budget = await claimDaily('vat-register:daily', 'platform', DAILY_TOTAL_LIMIT);
  if (!budget.ok) return budget;

  const result = await deps.register.lookup(nip.data, date);
  if (!result.ok) return result;
  if (result.value === null) return err(notFound('No company found for this NIP'));
  const working = normalized(result.value.workingAddress ?? '');
  const address = working || normalized(result.value.residenceAddress ?? '');
  return ok({ companyName: normalized(result.value.name), ...splitAddress(address), country: 'PL' as const });
};

export const lookupCheckoutBilling = (input: { nip: string; clientAddress: string }, deps: BillingLookupDeps | undefined) =>
  lookupBilling({ nip: input.nip, publicAddress: input.clientAddress }, deps);

type LookupOutput = { companyName: string; address: string; postalCode: string; city: string; country: 'PL' };

export const lookupOrderBilling = async (
  ctx: Ctx,
  orderId: string,
  deps: { orderDetails?: OrderDetailRepository; invoices: Pick<InvoiceRepository, 'listInvoiceRecordsByOrder'>; billingLookup?: BillingLookupDeps },
): Promise<Result<LookupOutput, AppError>> => {
  const tenant = authorizeTenant(ctx, 'invoice:write');
  if (!tenant.ok) return tenant;
  if (deps.orderDetails === undefined) return err(integrationUnavailable());
  const eligible = checkInvoiceBillingCorrectionOrder(await deps.orderDetails.findById(tenant.value, orderId));
  if (!eligible.ok) return eligible;
  if (deps.invoices.listInvoiceRecordsByOrder === undefined) return err(integrationNotConfigured('Billing corrections are unavailable'));
  const allowed = checkInvoiceBillingCorrectionRecords(await deps.invoices.listInvoiceRecordsByOrder(tenant.value, orderId));
  if (!allowed.ok) return allowed;
  return lookupBilling({ nip: eligible.value.nip }, deps.billingLookup);
};
