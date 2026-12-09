import { err, integrationUnavailable, lookupNipSchema, notFound, ok, validation, type AppError, type Result } from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { OrderDetailRepository, VatRegister } from '../ports.js';
import { claimRateLimitWindow, type PublicRateLimitDeps } from './public-rate-limit.js';

type BillingLookupDeps = PublicRateLimitDeps & { register: VatRegister };

const WARSAW = 'Europe/Warsaw';
const warsawDate = new Intl.DateTimeFormat('sv-SE', { timeZone: WARSAW, year: 'numeric', month: '2-digit', day: '2-digit' });
const warsawHour = new Intl.DateTimeFormat('en-GB', { timeZone: WARSAW, hour: 'numeric', hourCycle: 'h23' });
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const warsawMidnight = (utcMidnight: number): number =>
  utcMidnight - Number(warsawHour.format(utcMidnight)) * HOUR_MS;

const normalized = (text: string): string => text.trim().replace(/\s+/gu, ' ');

const splitAddress = (address: string) => {
  const match = /^(.*), (\d{2}-\d{3}) (.+)$/u.exec(address);
  return match === null ? { address, postalCode: '', city: '' }
    : { address: (match[1] ?? '').trim(), postalCode: match[2] ?? '', city: match[3] ?? '' };
};

export const lookupCheckoutBilling = async (input: { nip: string }, deps: BillingLookupDeps | undefined) => {
  const nip = lookupNipSchema.safeParse(input.nip);
  if (!nip.success) return err(validation('NIP must contain 10 digits and a valid checksum'));
  if (deps === undefined) return err(integrationUnavailable());

  const now = deps.clock.nowIso();
  const date = warsawDate.format(new Date(now));
  const utcMidnight = Date.parse(`${date}T00:00:00.000Z`);
  const midnight = warsawMidnight(utcMidnight);
  const budget = await claimRateLimitWindow({ scope: 'vat-register:daily', key: 'platform', window: {
    limit: 80, startsAt: new Date(midnight).toISOString(), windowMs: warsawMidnight(utcMidnight + DAY_MS) - midnight,
  } }, { buckets: deps.buckets, clock: { nowIso: () => now } });
  if (!budget.ok) return budget;

  const result = await deps.register.lookup(nip.data, date);
  if (!result.ok) return result;
  if (result.value === null) return err(notFound('No company found for this NIP'));
  const working = normalized(result.value.workingAddress ?? '');
  const address = working || normalized(result.value.residenceAddress ?? '');
  return ok({ companyName: normalized(result.value.name), ...splitAddress(address), country: 'PL' as const });
};

type LookupOutput = { companyName: string; address: string; postalCode: string; city: string; country: 'PL' };

export const lookupOrderBilling = async (
  ctx: Ctx,
  orderId: string,
  deps: { orderDetails?: OrderDetailRepository; billingLookup?: BillingLookupDeps },
): Promise<Result<LookupOutput, AppError>> => {
  const tenant = authorizeTenant(ctx, 'invoice:write');
  if (!tenant.ok) return tenant;
  if (deps.orderDetails === undefined) return err(integrationUnavailable());
  const order = await deps.orderDetails.findById(tenant.value, orderId);
  if (order === null) return err(notFound('Order was not found'));
  if (order.status !== 'paid' || order.billing?.nip == null) {
    return err(validation('Billing lookup requires a paid business order with a NIP'));
  }
  return lookupCheckoutBilling({ nip: order.billing.nip }, deps.billingLookup);
};
