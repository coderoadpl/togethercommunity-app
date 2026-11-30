import { z } from 'zod';

import type { ChangeProposal } from './change-proposal.js';
import { couponRecurringDurationSchema } from './coupon.js';
import { codeUnitOrder } from './course-reach.js';
import { SUPPORTED_CURRENCIES } from './product.js';
import { visibleUntrustedText } from './visible-text.js';

/** A null title marks an id that no longer names a product of the workspace. */
export interface CouponScopeProduct {
  id: string;
  title: string | null;
}

export type CouponReviewSentence =
  | { kind: 'coupon-created'; code: string }
  | { kind: 'coupon-where' }
  | { kind: 'percent-off'; percent: number }
  | { kind: 'amount-off'; amountMinor: number; currency: string }
  | { kind: 'products-total' }
  | { kind: 'purchase-kinds'; appliesTo: 'one_time' | 'recurring' | 'both' }
  | { kind: 'subscription-invoices'; duration: 'first_invoice' | 'forever' }
  | { kind: 'subscription-created' }
  | { kind: 'scope-all' }
  | { kind: 'scope-products'; products: CouponScopeProduct[] }
  | { kind: 'total-limit'; count: number | null }
  | { kind: 'buyer-limit'; count: number | null }
  | { kind: 'uses-kept' }
  | { kind: 'window'; startsAt: string | null; endsAt: string | null }
  | { kind: 'never-works'; endsAt: string }
  | { kind: 'page-opened'; endsAt: string }
  | { kind: 'free-full' }
  | { kind: 'free-amount'; amountMinor: number; currency: string }
  | { kind: 'free-rounding'; threshold: number }
  | { kind: 'free-shipped' };

const WARNING_KINDS: ReadonlySet<CouponReviewSentence['kind']> = new Set(['free-full', 'free-amount', 'free-rounding', 'free-shipped']);

export const isCouponWarning = (sentence: CouponReviewSentence): boolean => WARNING_KINDS.has(sentence.kind);

const pair = <B extends z.ZodTypeAny, A extends z.ZodTypeAny>(before: B, after: A) => z.object({ before, after }).strict();

const created = <A extends z.ZodTypeAny>(after: A) => pair(z.null(), after);

const storedInstant = z.string().datetime();

const storedScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }).strict(),
  z.object({ kind: z.literal('products'), productIds: z.array(z.string()).min(1) }).strict(),
]);

const couponCreateEffectSchema = z.object({
  exists: pair(z.literal(false), z.literal(true)),
  codeFree: pair(z.literal(true), z.literal(true)),
  code: created(z.string().min(1)),
  kind: created(z.enum(['percent', 'amount'])),
  value: created(z.number().int().min(1)),
  currency: created(z.enum(SUPPORTED_CURRENCIES)).optional(),
  scope: created(storedScopeSchema),
  appliesTo: created(z.enum(['one_time', 'recurring', 'both'])),
  recurringDuration: created(couponRecurringDurationSchema),
  startsAt: created(storedInstant).optional(),
  endsAt: created(storedInstant).optional(),
  maxRedemptions: created(z.number().int().min(1)).optional(),
  maxRedemptionsPerMember: created(z.number().int().min(1)).optional(),
  status: created(z.literal('active')),
  scopeProducts: pair(z.array(z.string()), z.array(z.string())).optional(),
}).strict();

type CouponCreateEffect = z.output<typeof couponCreateEffectSchema>;

const sameIds = (left: readonly string[], right: readonly string[]): boolean => {
  const sorted = [...right].sort(codeUnitOrder);
  return left.length === sorted.length && [...left].sort(codeUnitOrder).every((id, index) => id === sorted[index]);
};

const fitsTogether = (effect: CouponCreateEffect): boolean => {
  const scope = effect.scope.after;
  const kept = effect.scopeProducts;
  const scopeFits = scope.kind === 'all'
    ? kept === undefined
    : kept !== undefined && sameIds(kept.before, kept.after) && sameIds(kept.after, scope.productIds);
  const valueFits = effect.kind.after === 'percent'
    ? effect.value.after <= 100 && effect.currency === undefined
    : effect.currency !== undefined;
  const start = effect.startsAt?.after;
  const end = effect.endsAt?.after;
  return scopeFits && valueFits && (start === undefined || end === undefined || Date.parse(start) < Date.parse(end));
};

type StoredCoupon = Pick<ChangeProposal, 'operation' | 'effect'>;

const couponCreateEffect = (item: StoredCoupon): CouponCreateEffect | null => {
  if (item.operation !== 'coupon.create') return null;
  const parsed = couponCreateEffectSchema.safeParse(item.effect);
  return parsed.success && fitsTogether(parsed.data) ? parsed.data : null;
};

export const couponReviewScopeProductIds = (item: StoredCoupon): string[] => {
  const scope = couponCreateEffect(item)?.scope.after;
  return scope?.kind === 'products' ? [...scope.productIds].sort(codeUnitOrder) : [];
};

/** Below this percent no products' total of at least one minor unit rounds to a full discount. */
const ROUNDING_FREE_FROM_PERCENT = 50;

const freeOrderWarnings = (effect: CouponCreateEffect): CouponReviewSentence[] => {
  if (effect.appliesTo.after === 'recurring') return [];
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
    : { kind: 'amount-off', amountMinor: effect.value.after, currency };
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
    products: [...scope.productIds].sort(codeUnitOrder).map((id) => {
      const title = titles.get(id) ?? null;
      return { id: visibleUntrustedText(id), title: title === null ? null : visibleUntrustedText(title) };
    }),
  };
};

const windowSentences = (effect: CouponCreateEffect): CouponReviewSentence[] => {
  const startsAt = effect.startsAt?.after ?? null;
  const endsAt = effect.endsAt?.after ?? null;
  return [
    { kind: 'window', startsAt, endsAt },
    ...(endsAt === null ? [] : [{ kind: 'page-opened' as const, endsAt }, { kind: 'never-works' as const, endsAt }]),
  ];
};

/** Reads the stored effect only: a sentence never rests on the proposal input or on live rows other than the product names. */
export const couponReviewSentences = (
  item: StoredCoupon,
  products?: readonly CouponScopeProduct[],
): CouponReviewSentence[] | null => {
  const effect = couponCreateEffect(item);
  if (effect === null) return null;
  const scope = scopeSentence(effect, products);
  if (scope === null) return null;
  const total = effect.maxRedemptions?.after ?? null;
  const perBuyer = effect.maxRedemptionsPerMember?.after ?? null;
  return [
    { kind: 'coupon-created', code: visibleUntrustedText(effect.code.after) },
    discountSentence(effect),
    { kind: 'products-total' },
    ...freeOrderWarnings(effect),
    { kind: 'purchase-kinds', appliesTo: effect.appliesTo.after },
    ...subscriptionSentences(effect),
    scope,
    { kind: 'coupon-where' },
    ...windowSentences(effect),
    { kind: 'total-limit', count: total },
    { kind: 'buyer-limit', count: perBuyer },
    ...(total === null && perBuyer === null ? [] : [{ kind: 'uses-kept' as const }]),
  ];
};
