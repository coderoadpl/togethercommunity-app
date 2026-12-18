import { z } from 'zod';

import { changeProposalIdentifierSchema } from './change-proposal.js';
import { isChangeProposalReference } from './change-proposal-group.js';
import { couponDiscountModeSchema, couponRecurringDurationSchema, type CouponCreateFields } from './coupon.js';
import { codeUnitOrder } from './course-reach.js';
import { shopCourseCatalogIdSchema } from './shop-course-catalog.js';
import { appError, validation, type AppError } from './errors.js';
import { SUPPORTED_CURRENCIES } from './product.js';
import { strictInput } from './strict-input.js';

export const COUPON_PROPOSAL_LIMITS = {
  scopeProducts: 50,
  percentMax: 100,
  amountMax: 10_000_000,
  maxRedemptions: 100_000,
  maxRedemptionsPerMember: 1_000,
  instantMaxDaysAhead: 1_830,
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

const PROPOSED_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,39}$/u;

const WHOLE_MINUTE_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00(?:\.000)?Z$/u;

const UNPAIRED_SURROGATE = /\p{Cs}/u;

export const proposedCodeSchema = z.string()
  .regex(PROPOSED_CODE, 'must be 3 to 40 ASCII letters, digits, hyphens or underscores, starting with a letter or digit')
  .transform((code) => code.toUpperCase());

const canonicalInstant = (text: string): string | null => {
  const withMillis = text.endsWith('.000Z') ? text : `${text.slice(0, -1)}.000Z`;
  const date = new Date(withMillis);
  return !Number.isNaN(date.getTime()) && date.toISOString() === withMillis ? withMillis : null;
};

const proposedInstantSchema = z.string()
  .regex(WHOLE_MINUTE_UTC, 'must be a UTC instant on a whole minute, like 2030-01-31T09:30:00Z')
  .transform((text, context) => {
    const instant = canonicalInstant(text);
    if (instant !== null) return instant;
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'is not a calendar instant' });
    return z.NEVER;
  });

export const proposedProductIdSchema = changeProposalIdentifierSchema
  .refine((id) => !id.includes('\u0000') && !UNPAIRED_SURROGATE.test(id), 'An id is well-formed text')
  .refine((id) => !isChangeProposalReference(id), 'A coupon names existing products only');

const proposedScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all'), mode: couponDiscountModeSchema.optional() }).strict(),
  z.object({
    kind: z.literal('products'),
    productIds: z.array(proposedProductIdSchema).min(1).max(COUPON_PROPOSAL_LIMITS.scopeProducts)
      .transform((ids) => [...new Set(ids)].sort(codeUnitOrder)),
    mode: couponDiscountModeSchema.optional(),
  }).strict(),
]);

const custom = (context: z.RefinementCtx, path: string, message: string): void => {
  context.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
};

export const couponCreateProposalInputSchema = strictInput(z.object({
  code: proposedCodeSchema,
  kind: z.enum(['percent', 'amount']),
  value: z.number().int().min(1),
  currency: z.enum(SUPPORTED_CURRENCIES).optional(),
  scope: proposedScopeSchema,
  appliesTo: z.enum(['one_time', 'recurring', 'both']),
  recurringDuration: couponRecurringDurationSchema.optional(),
  startsAt: proposedInstantSchema.nullable().optional(),
  endsAt: proposedInstantSchema.nullable().optional(),
  maxRedemptions: z.number().int().min(1).max(COUPON_PROPOSAL_LIMITS.maxRedemptions).nullable().optional(),
  maxRedemptionsPerMember: z.number().int().min(1).max(COUPON_PROPOSAL_LIMITS.maxRedemptionsPerMember).nullable().optional(),
}).strict().superRefine((input, context) => {
  const valueMax = input.kind === 'percent' ? COUPON_PROPOSAL_LIMITS.percentMax : COUPON_PROPOSAL_LIMITS.amountMax;
  if (input.value > valueMax) custom(context, 'value', `A ${input.kind} discount is at most ${String(valueMax)}`);
  if (input.kind === 'amount' && input.currency === undefined) custom(context, 'currency', 'A fixed discount requires a currency');
  if (input.kind === 'percent' && input.currency !== undefined) custom(context, 'currency', 'A percentage discount cannot declare a currency');
  if (input.kind === 'percent' && input.scope.mode !== undefined) custom(context, 'scope', 'Only fixed-amount coupons can declare a mode');
  if (input.scope.mode === 'per_unit' && input.appliesTo !== 'one_time') custom(context, 'appliesTo', 'Per-unit fixed coupons are available only for one-time purchases');
  if (input.appliesTo === 'one_time' && input.recurringDuration !== undefined) {
    custom(context, 'recurringDuration', 'A one-time coupon cannot declare a recurring duration');
  }
  if (input.appliesTo !== 'one_time' && input.recurringDuration === undefined) {
    custom(context, 'recurringDuration', 'A coupon for subscriptions requires a recurring duration');
  }
  if (input.startsAt != null && input.endsAt != null && input.startsAt >= input.endsAt) custom(context, 'endsAt', 'Coupon end must be after its start');
  if (input.maxRedemptions != null && input.maxRedemptionsPerMember != null && input.maxRedemptionsPerMember > input.maxRedemptions) {
    custom(context, 'maxRedemptionsPerMember', 'The per-buyer limit cannot exceed the total limit');
  }
}));

export type CouponCreateProposalInput = z.output<typeof couponCreateProposalInputSchema>;

export const couponArchiveProposalInputSchema = strictInput(z.object({ couponId: shopCourseCatalogIdSchema }).strict());

export type CouponArchiveProposalInput = z.output<typeof couponArchiveProposalInputSchema>;

export const COUPON_PROPOSAL_CODE_TAKEN = 'Invalid coupon: this code is already used by a coupon of this workspace';

export const couponCreateFieldsOf = (input: CouponCreateProposalInput): CouponCreateFields => ({
  code: input.code,
  kind: input.kind,
  value: input.value,
  currency: input.currency ?? null,
  scope: input.scope,
  appliesTo: input.appliesTo,
  recurringDuration: input.recurringDuration ?? 'first_invoice',
  startsAt: input.startsAt ?? null,
  endsAt: input.endsAt ?? null,
  maxRedemptions: input.maxRedemptions ?? null,
  maxRedemptionsPerMember: input.maxRedemptionsPerMember ?? null,
  partnerLabel: null,
});

export const couponProposalWindowRefusal = (
  input: Pick<CouponCreateProposalInput, 'startsAt' | 'endsAt'>,
  nowIso: string,
): AppError | null => {
  const now = Date.parse(nowIso);
  if (input.endsAt != null && Date.parse(input.endsAt) <= now) {
    return validation('Invalid coupon: the coupon would end before it could be used');
  }
  const farthest = now + COUPON_PROPOSAL_LIMITS.instantMaxDaysAhead * DAY_MS;
  const tooFar = [input.startsAt, input.endsAt].some((instant) => instant != null && Date.parse(instant) > farthest);
  return tooFar ? validation(`Invalid coupon: an instant is more than ${String(COUPON_PROPOSAL_LIMITS.instantMaxDaysAhead)} days away`) : null;
};

export const isCouponProposalOperation = (operation: string): boolean => operation.startsWith('coupon.');

export const changeProposalCouponGroupRefusal = (): AppError =>
  appError('conflict', 'Coupon proposals cannot be part of a group: submit each coupon proposal on its own, outside a group; nothing was stored');
