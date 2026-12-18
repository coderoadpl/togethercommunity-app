import { z } from 'zod';

import type { ChangeProposal } from './change-proposal.js';
import { couponDiscountModeSchema, couponRecurringDurationSchema, type CouponScopeProduct } from './coupon.js';
import { COUPON_PROPOSAL_LIMITS, proposedCodeSchema, proposedProductIdSchema } from './coupon-proposal.js';
import { codeUnitOrder } from './course-reach.js';
import { SUPPORTED_CURRENCIES } from './product.js';
import { visibleUntrustedText } from './visible-text.js';

export type CouponReviewSentence =
  | { kind: 'coupon-created'; code: string }
  | { kind: 'coupon-where'; salesLink: boolean }
  | { kind: 'percent-off'; percent: number }
  | { kind: 'amount-off'; amountMinor: number; currency: string }
  | { kind: 'per-unit-off'; amountMinor: number; currency: string }
  | { kind: 'products-total' }
  | { kind: 'purchase-kinds'; appliesTo: 'one_time' | 'recurring' | 'both' }
  | { kind: 'subscription-invoices'; duration: 'first_invoice' | 'forever' }
  | { kind: 'subscription-created' }
  | { kind: 'scope-all' }
  | { kind: 'scope-products'; products: CouponScopeProduct[]; perUnit?: boolean }
  | { kind: 'total-limit'; count: number | null }
  | { kind: 'buyer-limit'; count: number | null }
  | { kind: 'buyer-limit-email' }
  | { kind: 'uses-kept' }
  | { kind: 'renewals-not-counted' }
  | { kind: 'window'; startsAt: string | null; endsAt: string | null }
  | { kind: 'never-works'; endsAt: string }
  | { kind: 'page-opened'; endsAt: string | null; limited: boolean }
  | { kind: 'free-full' }
  | { kind: 'free-amount'; amountMinor: number; currency: string }
  | { kind: 'free-per-unit' }
  | { kind: 'free-rounding'; threshold: number }
  | { kind: 'free-shipped' }
  | { kind: 'archive-code'; code: string }
  | { kind: 'archive-page-opened' }
  | { kind: 'archive-free-first-invoice' }
  | { kind: 'archive-subscription-started' }
  | { kind: 'archive-renewals' }
  | { kind: 'archive-final' };

const WARNING_KINDS: ReadonlySet<CouponReviewSentence['kind']> = new Set(['free-full', 'free-amount', 'free-per-unit', 'free-rounding', 'free-shipped']);

export const isCouponWarning = (sentence: CouponReviewSentence): boolean => WARNING_KINDS.has(sentence.kind);

const pair = <B extends z.ZodTypeAny, A extends z.ZodTypeAny>(before: B, after: A) => z.object({ before, after }).strict();

const created = <A extends z.ZodTypeAny>(after: A) => pair(z.null(), after);

const STORED_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/u;

const storedInstant = z.string().regex(STORED_INSTANT).refine((text) => {
  const date = new Date(text);
  return !Number.isNaN(date.getTime()) && date.toISOString() === text;
});

const storedScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all'), mode: couponDiscountModeSchema.optional() }).strict(),
  z.object({
    kind: z.literal('products'),
    mode: couponDiscountModeSchema.optional(),
    productIds: z.array(proposedProductIdSchema).min(1).max(COUPON_PROPOSAL_LIMITS.scopeProducts).refine((ids) => {
      const submitted = [...new Set(ids)].sort(codeUnitOrder);
      return submitted.length === ids.length && submitted.every((id, index) => id === ids[index]);
    }),
  }).strict(),
]);

const storedCode = z.string().refine((code) => proposedCodeSchema.safeParse(code).data === code);

const couponCreateEffectSchema = z.object({
  exists: pair(z.literal(false), z.literal(true)),
  codeFree: pair(z.literal(true), z.literal(true)),
  code: created(storedCode),
  kind: created(z.enum(['percent', 'amount'])),
  value: created(z.number().int().min(1)),
  currency: created(z.enum(SUPPORTED_CURRENCIES)).optional(),
  scope: created(storedScopeSchema),
  appliesTo: created(z.enum(['one_time', 'recurring', 'both'])),
  recurringDuration: created(couponRecurringDurationSchema),
  startsAt: created(storedInstant).optional(),
  endsAt: created(storedInstant).optional(),
  maxRedemptions: created(z.number().int().min(1).max(COUPON_PROPOSAL_LIMITS.maxRedemptions)).optional(),
  maxRedemptionsPerMember: created(z.number().int().min(1).max(COUPON_PROPOSAL_LIMITS.maxRedemptionsPerMember)).optional(),
  status: created(z.literal('active')),
  scopeProducts: pair(z.array(z.string()), z.array(z.string())).optional(),
}).strict();

type CouponCreateEffect = z.output<typeof couponCreateEffectSchema>;

const sameIds = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((id, index) => id === right[index]);

const fitsTogether = (effect: CouponCreateEffect): boolean => {
  const scope = effect.scope.after;
  const kept = effect.scopeProducts;
  const scopeFits = scope.kind === 'all'
    ? kept === undefined
    : kept !== undefined && sameIds(kept.before, scope.productIds) && sameIds(kept.after, scope.productIds);
  const valueFits = effect.kind.after === 'percent'
    ? effect.value.after <= COUPON_PROPOSAL_LIMITS.percentMax && effect.currency === undefined
    : effect.value.after <= COUPON_PROPOSAL_LIMITS.amountMax && effect.currency !== undefined;
  const kindsFit = effect.appliesTo.after !== 'one_time' || effect.recurringDuration.after === 'first_invoice';
  const start = effect.startsAt?.after;
  const end = effect.endsAt?.after;
  const windowFits = start === undefined || end === undefined || Date.parse(start) < Date.parse(end);
  const total = effect.maxRedemptions?.after;
  const perBuyer = effect.maxRedemptionsPerMember?.after;
  const limitsFit = total === undefined || perBuyer === undefined || perBuyer <= total;
  const modeFits = (effect.kind.after !== 'percent' || scope.mode === undefined)
    && (scope.mode !== 'per_unit' || effect.appliesTo.after === 'one_time');
  return scopeFits && valueFits && kindsFit && windowFits && limitsFit && modeFits;
};

type StoredCoupon = Pick<ChangeProposal, 'operation' | 'effect'>;

const couponCreateEffect = (item: StoredCoupon): CouponCreateEffect | null => {
  if (item.operation !== 'coupon.create') return null;
  const parsed = couponCreateEffectSchema.safeParse(item.effect);
  return parsed.success && fitsTogether(parsed.data) ? parsed.data : null;
};

const kept = <V extends z.ZodTypeAny>(value: V) => pair(value, value).refine((entry) => entry.before === entry.after);

const couponArchiveEffectSchema = z.object({
  status: pair(z.literal('active'), z.literal('archived')),
  code: kept(z.string().min(1)),
  appliesTo: kept(z.enum(['one_time', 'recurring', 'both'])),
  recurringDuration: kept(couponRecurringDurationSchema),
}).strict();

export interface CouponArchiveReview {
  code: string;
  appliesTo: 'one_time' | 'recurring' | 'both';
  recurringDuration: 'first_invoice' | 'forever';
}

export const couponArchiveReview = (item: StoredCoupon): CouponArchiveReview | null => {
  if (item.operation !== 'coupon.archive') return null;
  const parsed = couponArchiveEffectSchema.safeParse(item.effect);
  if (!parsed.success) return null;
  const { code, appliesTo, recurringDuration } = parsed.data;
  return { code: visibleUntrustedText(code.after), appliesTo: appliesTo.after, recurringDuration: recurringDuration.after };
};

export const couponReviewCode = (item: StoredCoupon): string | null => {
  const code = couponCreateEffect(item)?.code.after;
  return code === undefined ? null : visibleUntrustedText(code);
};

export const couponReviewScopeProductIds = (item: StoredCoupon): string[] => {
  const scope = couponCreateEffect(item)?.scope.after;
  return scope?.kind === 'products' ? [...scope.productIds].sort(codeUnitOrder) : [];
};

const ROUNDING_FREE_FROM_PERCENT = 50;

const freeOrderWarnings = (effect: CouponCreateEffect): CouponReviewSentence[] => {
  if (effect.appliesTo.after === 'recurring') return [];
  if (effect.scope.after.mode === 'per_unit') return [{ kind: 'free-per-unit' }, { kind: 'free-shipped' }];
  const value = effect.value.after;
  const currency = effect.currency?.after;
  const warning: CouponReviewSentence | null = currency !== undefined
    ? { kind: 'free-amount', amountMinor: value, currency }
    : value === 100 ? { kind: 'free-full' }
      : value >= ROUNDING_FREE_FROM_PERCENT ? { kind: 'free-rounding', threshold: Math.floor(50 / (100 - value)) } : null;
  return warning === null ? [] : [warning, { kind: 'free-shipped' }];
};

const discountSentence = (effect: CouponCreateEffect): CouponReviewSentence => {
  const currency = effect.currency?.after;
  return currency === undefined
    ? { kind: 'percent-off', percent: effect.value.after }
    : { kind: effect.scope.after.mode === 'per_unit' ? 'per-unit-off' : 'amount-off', amountMinor: effect.value.after, currency };
};

const subscriptionSentences = (effect: CouponCreateEffect): CouponReviewSentence[] => {
  if (effect.appliesTo.after === 'one_time') return [];
  const coversWhole = effect.kind.after === 'amount' || effect.value.after >= ROUNDING_FREE_FROM_PERCENT;
  return [
    { kind: 'subscription-invoices', duration: effect.recurringDuration.after },
    ...(coversWhole ? [{ kind: 'subscription-created' as const }] : []),
  ];
};

const scopeSentence = (effect: CouponCreateEffect, products: readonly CouponScopeProduct[] | undefined): CouponReviewSentence | null => {
  const scope = effect.scope.after;
  if (scope.kind === 'all') return { kind: 'scope-all' };
  if (products === undefined) return null;
  const titles = new Map(products.map((product) => [product.id, product.title]));
  return {
    kind: 'scope-products',
    ...(scope.mode === 'per_unit' ? { perUnit: true } : {}),
    products: [...scope.productIds].sort(codeUnitOrder).map((id) => {
      const title = titles.get(id) ?? null;
      return { id: visibleUntrustedText(id), title: title === null ? null : visibleUntrustedText(title) };
    }),
  };
};

const isLimited = (effect: CouponCreateEffect): boolean => effect.maxRedemptions !== undefined || effect.maxRedemptionsPerMember !== undefined;

const limitSentences = (effect: CouponCreateEffect): CouponReviewSentence[] => {
  const limited = isLimited(effect);
  const renewals = limited && effect.appliesTo.after !== 'one_time' && effect.recurringDuration.after === 'forever';
  return [
    { kind: 'total-limit', count: effect.maxRedemptions?.after ?? null },
    { kind: 'buyer-limit', count: effect.maxRedemptionsPerMember?.after ?? null },
    ...(effect.maxRedemptionsPerMember === undefined ? [] : [{ kind: 'buyer-limit-email' as const }]),
    ...(limited ? [{ kind: 'uses-kept' as const }] : []),
    ...(renewals ? [{ kind: 'renewals-not-counted' as const }] : []),
  ];
};

const archiveSentences = (review: CouponArchiveReview): CouponReviewSentence[] => [
  { kind: 'archive-code', code: review.code },
  { kind: 'archive-page-opened' },
  ...(review.appliesTo === 'one_time' ? [] : [{ kind: 'archive-free-first-invoice' as const }]),
  ...(review.appliesTo !== 'one_time' && review.recurringDuration === 'forever'
    ? [{ kind: 'archive-subscription-started' as const }, { kind: 'archive-renewals' as const }]
    : []),
  { kind: 'archive-final' },
];

export const couponReviewSentences = (
  item: StoredCoupon,
  products?: readonly CouponScopeProduct[],
): CouponReviewSentence[] | null => {
  const archive = couponArchiveReview(item);
  if (archive !== null) return archiveSentences(archive);
  const effect = couponCreateEffect(item);
  if (effect === null) return null;
  const scope = scopeSentence(effect, products);
  if (scope === null) return null;
  const startsAt = effect.startsAt?.after ?? null;
  const endsAt = effect.endsAt?.after ?? null;
  const limited = isLimited(effect);
  return [
    { kind: 'coupon-created', code: visibleUntrustedText(effect.code.after) },
    discountSentence(effect),
    { kind: 'products-total' },
    ...freeOrderWarnings(effect),
    { kind: 'purchase-kinds', appliesTo: effect.appliesTo.after },
    ...subscriptionSentences(effect),
    scope,
    { kind: 'coupon-where', salesLink: effect.appliesTo.after !== 'recurring' },
    { kind: 'window', startsAt, endsAt },
    ...(endsAt === null ? [] : [{ kind: 'never-works' as const, endsAt }]),
    ...limitSentences(effect),
    ...(endsAt === null && !limited ? [] : [{ kind: 'page-opened' as const, endsAt, limited }]),
  ];
};
