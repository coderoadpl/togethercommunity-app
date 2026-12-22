import { appError, err, integrationNotConfigured, integrationUnavailable, lookupNipSchema, notFound, ok, validation, type AppError, type Result } from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { InvoiceRepository, OrderDetailRepository, VatRegister } from '../ports.js';
import { checkInvoiceBillingCorrectionOrder, checkInvoiceBillingCorrectionRecords } from './invoices.js';
import { claimRateLimitWindow, type PublicRateLimitDeps } from './public-rate-limit.js';

type BillingLookupDeps = PublicRateLimitDeps & { register: VatRegister };

const WARSAW = 'Europe/Warsaw';
const warsawDate = new Intl.DateTimeFormat('sv-SE', { timeZone: WARSAW, year: 'numeric', month: '2-digit', day: '2-digit' });
const warsawHour = new Intl.DateTimeFormat('en-GB', { timeZone: WARSAW, hour: 'numeric', hourCycle: 'h23' });
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const PUBLIC_ADDRESS_MINUTE_LIMIT = 5;
const DAILY_TOTAL_LIMIT = 80;
const DAILY_PUBLIC_LIMIT = 60;
const DAILY_TENANT_LIMIT = 30;
const DAILY_PUBLIC_ADDRESS_LIMIT = 10;
const warsawMidnight = (utcMidnight: number): number =>
  utcMidnight - Number(warsawHour.format(utcMidnight)) * HOUR_MS;

const normalized = (text: string): string => text.trim().replace(/\s+/gu, ' ');

const splitAddress = (address: string) => {
  const match = /^(.*), (\d{2}-\d{3}) (.+)$/u.exec(address);
  return match === null ? { address, postalCode: '', city: '' }
    : { address: (match[1] ?? '').trim(), postalCode: match[2] ?? '', city: match[3] ?? '' };
};

export const claimCheckoutBillingMinute = async (clientAddress: string, deps: PublicRateLimitDeps): Promise<Result<void, AppError>> => {
  const now = deps.clock.nowIso();
  const startsAt = new Date(Math.floor(Date.parse(now) / MINUTE_MS) * MINUTE_MS).toISOString();
  return claimRateLimitWindow({
    scope: 'billing-lookup:ip', key: `${clientAddress}:${startsAt}`, window: { limit: PUBLIC_ADDRESS_MINUTE_LIMIT, startsAt, windowMs: MINUTE_MS },
  }, { buckets: deps.buckets, clock: { nowIso: () => now } });
};

const MAX_RETRY_AFTER_SECONDS = 86_400;

const namesDelay = (details: unknown): boolean => {
  if (typeof details !== 'object' || details === null) return false;
  const seconds: unknown = Reflect.get(details, 'retryAfterSeconds');
  return typeof seconds === 'number' && Number.isInteger(seconds) && seconds >= 1 && seconds <= MAX_RETRY_AFTER_SECONDS;
};

const withRetryAfter = (error: AppError, nextMidnight: number, deps: BillingLookupDeps) => {
  if (error.code !== 'rate_limited' || namesDelay(error.details)) return err(error);
  const retryAfterSeconds = Math.max(1, Math.ceil((nextMidnight - Date.parse(deps.clock.nowIso())) / 1_000));
  const details = typeof error.details === 'object' && error.details !== null ? error.details : {};
  return err(appError(error.code, error.message, { ...details, retryAfterSeconds }));
};

const lookupBilling = async (input: { nip: string; tenantId: string; publicAddress?: string }, deps: BillingLookupDeps | undefined) => {
  const nip = lookupNipSchema.safeParse(input.nip);
  if (!nip.success) return err(validation('NIP must contain 10 digits and a valid checksum'));
  if (deps === undefined) return err(integrationUnavailable());

  const now = deps.clock.nowIso();
  const date = warsawDate.format(new Date(now));
  const utcMidnight = Date.parse(`${date}T00:00:00.000Z`);
  const midnight = warsawMidnight(utcMidnight);
  const nextMidnight = warsawMidnight(utcMidnight + DAY_MS);
  const startsAt = new Date(midnight).toISOString();
  const windowMs = nextMidnight - midnight;
  const limiter = { buckets: deps.buckets, clock: { nowIso: () => now } };
  const claimDaily = (scope: string, key: string, limit: number) => claimRateLimitWindow({
    scope, key: `${key}:${date}`, window: { limit, startsAt, windowMs },
  }, limiter);
  if (input.publicAddress !== undefined) {
    const perAddress = await claimDaily('billing-lookup:ip:daily', input.publicAddress, DAILY_PUBLIC_ADDRESS_LIMIT);
    if (!perAddress.ok) return perAddress;
  }
  const perTenant = await claimDaily('vat-register:tenant:daily', input.tenantId, DAILY_TENANT_LIMIT);
  if (!perTenant.ok) return perTenant;
  if (input.publicAddress !== undefined) {
    const publicShare = await claimDaily('vat-register:public:daily', 'platform', DAILY_PUBLIC_LIMIT);
    if (!publicShare.ok) return publicShare;
  }
  const budget = await claimDaily('vat-register:daily', 'platform', DAILY_TOTAL_LIMIT);
  if (!budget.ok) return budget;
  if (warsawDate.format(new Date(deps.clock.nowIso())) !== date) return err(appError('rate_limited', 'Too many requests', { retryAfterSeconds: 1 }));

  const result = await deps.register.lookup(nip.data, date);
  if (!result.ok) return withRetryAfter(result.error, nextMidnight, deps);
  if (result.value === null) return err(notFound('No company found for this NIP'));
  const working = normalized(result.value.workingAddress ?? '');
  const address = working || normalized(result.value.residenceAddress ?? '');
  return ok({ companyName: normalized(result.value.name), ...splitAddress(address), country: 'PL' as const });
};

export const lookupCheckoutBilling = (input: { nip: string; tenantId: string; clientAddress: string }, deps: BillingLookupDeps | undefined) =>
  lookupBilling({ nip: input.nip, tenantId: input.tenantId, publicAddress: input.clientAddress }, deps);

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
  return lookupBilling({ nip: eligible.value.nip, tenantId: tenant.value }, deps.billingLookup);
};
