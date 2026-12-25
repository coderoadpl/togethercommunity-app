import {
  graceExpiresAt,
  isEarlierMoment,
  nextPeriodEnd,
  type GrantSource,
  type CouponRecurringDuration,
  type MemberSubscription,
  type Order,
  type OrderProvider,
  type ProductPrice,
  type BillingData,
} from '#core/domain/index.js';

import type {
  Clock,
  IdGenerator,
  MemberSubscriptionRepository,
  OrderRepository,
  OrderSettlement,
  PaymentRefundRepository,
  ProductGrantRepository,
  ProductPriceRepository,
} from '../ports.js';
import { createOrRenewGrant } from './grant-window.js';

export interface SubscriptionLifecycleDeps {
  prices: ProductPriceRepository;
  orders: OrderRepository;
  subscriptions: MemberSubscriptionRepository;
  grants: ProductGrantRepository;
  ids: IdGenerator;
  clock: Clock;
}

export interface RenewSubscriptionPeriodDeps extends SubscriptionLifecycleDeps {
  paymentRefunds: Pick<PaymentRefundRepository, 'recordPaidPeriodEnd' | 'hasPaidSubscriptionPeriod'>;
}

const grantSourceFor = (provider: OrderProvider): GrantSource =>
  provider === 'stripe' ? 'stripe' : 'simulated';

export const appendOrder = async (
  tenantId: string,
  input: Omit<Order, 'id' | 'tenantId' | 'createdAt' | 'couponId' | 'discountCents' | 'mode' | 'invoiceRequested'> & {
    mode?: 'live' | 'test';
    couponId?: string | null;
    discountCents?: number;
    billing?: BillingData | null;
    invoiceRequested?: boolean | null;
  },
  deps: Pick<SubscriptionLifecycleDeps, 'orders' | 'ids' | 'clock'>,
): Promise<Order> => {
  const now = deps.clock.nowIso();
  const { invoiceRequested, ...fields } = input;
  const order: Order = {
    ...fields,
    ...(invoiceRequested == null ? {} : { invoiceRequested }),
    paidAt: input.status === 'paid' ? input.paidAt ?? now : null,
    mode: input.mode ?? 'live',
    couponId: input.couponId ?? null,
    discountCents: input.discountCents ?? 0,
    billing: input.billing ?? null,
    id: deps.ids.nextId(),
    tenantId,
    createdAt: now,
  };
  await deps.orders.create(tenantId, order);
  return order;
};

export interface StartSubscriptionInput {
  mode?: 'live' | 'test';
  memberId: string;
  price: ProductPrice;
  provider: OrderProvider;
  providerSubscriptionId: string | null;
  providerObjectIds: Record<string, string>;
  currentPeriodEnd?: string;
  amountCents?: number;
  couponId?: string;
  couponDiscountCents?: number;
  couponRecurringDuration?: CouponRecurringDuration;
  paidOrder?: Order;
  billing?: BillingData | null;
  invoiceRequested?: boolean | null;
}

export const startSubscription = async (
  tenantId: string,
  input: StartSubscriptionInput,
  deps: SubscriptionLifecycleDeps,
): Promise<{ subscription: MemberSubscription; order: Order }> => {
  const now = deps.clock.nowIso();
  const periodEnd = input.currentPeriodEnd ?? nextPeriodEnd(now, input.price.interval ?? 'month');
  const subscription: MemberSubscription = {
    id: deps.ids.nextId(),
    tenantId,
    mode: input.mode ?? 'live',
    memberId: input.memberId,
    productId: input.price.productId,
    priceId: input.price.id,
    provider: input.provider,
    providerSubscriptionId: input.providerSubscriptionId,
    status: 'active',
    currentPeriodEnd: periodEnd,
    cancelAtPeriodEnd: false,
    couponId: input.couponId ?? null,
    couponDiscountCents: input.couponDiscountCents ?? 0,
    couponRecurringDuration: input.couponRecurringDuration ?? null,
    createdAt: now,
    updatedAt: now,
  };
  await deps.subscriptions.create(tenantId, subscription);
  await createOrRenewGrant(
    tenantId,
    {
      mode: input.mode ?? 'live',
      memberId: input.memberId,
      productId: input.price.productId,
      expiresAt: graceExpiresAt(periodEnd),
      source: grantSourceFor(input.provider),
    },
    deps,
  );
  const order =
    input.paidOrder ??
    (await appendOrder(
      tenantId,
      {
        mode: input.mode ?? 'live',
        memberId: input.memberId,
        productId: input.price.productId,
        priceId: input.price.id,
        kind: 'recurring',
        status: 'paid',
        amountCents: input.amountCents ?? input.price.amountCents,
        couponId: input.couponId ?? null,
        discountCents: input.couponDiscountCents ?? 0,
        currency: input.price.currency,
        provider: input.provider,
        providerObjectIds: input.providerObjectIds,
        billing: input.billing ?? null,
        invoiceRequested: input.invoiceRequested ?? null,
      },
      deps,
    ));
  return { subscription, order };
};

export interface InvoiceCycleInput {
  subscription: MemberSubscription;
  providerObjectIds: Record<string, string>;
  paidOrder?: Order;
  settleFailedOrder?: (tenantId: string, settlement: OrderSettlement) => Promise<Order>;
  billing?: BillingData | null;
  invoiceRequested?: boolean | null;
  amountCents?: number;
  currency?: string;
  periodEnd?: string;
}

const renewalOrderSettlement = (
  subscription: MemberSubscription,
  price: ProductPrice | null,
  input: InvoiceCycleInput,
): OrderSettlement => {
  const forever = subscription.couponRecurringDuration === 'forever';
  return {
    amountCents: input.amountCents ?? Math.max(0, (price?.amountCents ?? 0) - (forever ? subscription.couponDiscountCents : 0)),
    currency: input.currency ?? price?.currency ?? 'PLN',
    couponId: forever ? subscription.couponId : null,
    discountCents: forever ? subscription.couponDiscountCents : 0,
    billing: input.billing ?? null,
    invoiceRequested: input.invoiceRequested ?? null,
  };
};

const isElapsedPeriodBeforeStoredOne = (periodEnd: string, storedPeriodEnd: string, now: string): boolean =>
  isEarlierMoment(periodEnd, storedPeriodEnd) && !isEarlierMoment(now, periodEnd);

const isStoredPeriodPaid = async (
  tenantId: string,
  { providerSubscriptionId, mode, currentPeriodEnd }: MemberSubscription,
  deps: RenewSubscriptionPeriodDeps,
): Promise<boolean> =>
  providerSubscriptionId !== null &&
  await deps.paymentRefunds.hasPaidSubscriptionPeriod(tenantId, providerSubscriptionId, mode, currentPeriodEnd);

export const renewSubscriptionPeriod = async (
  tenantId: string,
  input: InvoiceCycleInput,
  deps: RenewSubscriptionPeriodDeps,
): Promise<{ subscription: MemberSubscription; order: Order }> => {
  const now = deps.clock.nowIso();
  const price = await deps.prices.findById(tenantId, input.subscription.priceId);
  const base = input.subscription.currentPeriodEnd > now ? input.subscription.currentPeriodEnd : now;
  const invoicedPeriodEnd = input.periodEnd ?? nextPeriodEnd(base, price?.interval ?? 'month', price?.intervalCount ?? 1);
  const laterPeriodAlreadyPaid = isElapsedPeriodBeforeStoredOne(invoicedPeriodEnd, input.subscription.currentPeriodEnd, now) &&
    await isStoredPeriodPaid(tenantId, input.subscription, deps);
  const periodEnd = laterPeriodAlreadyPaid ? input.subscription.currentPeriodEnd : invoicedPeriodEnd;
  const subscription: MemberSubscription = {
    ...input.subscription,
    status: 'active',
    currentPeriodEnd: periodEnd,
    updatedAt: now,
  };
  await deps.subscriptions.update(tenantId, subscription);
  if (!laterPeriodAlreadyPaid) {
    await createOrRenewGrant(
      tenantId,
      {
        mode: subscription.mode,
        memberId: subscription.memberId,
        productId: subscription.productId,
        expiresAt: graceExpiresAt(periodEnd),
        source: grantSourceFor(subscription.provider),
      },
      deps,
    );
  }
  const settlement = renewalOrderSettlement(subscription, price, input);
  const order = input.paidOrder ?? (input.settleFailedOrder === undefined
    ? await appendOrder(
      tenantId,
      {
        mode: subscription.mode,
        memberId: subscription.memberId,
        productId: subscription.productId,
        priceId: subscription.priceId,
        kind: 'recurring',
        status: 'paid',
        provider: subscription.provider,
        providerObjectIds: input.providerObjectIds,
        ...settlement,
      },
      deps,
    )
    : await input.settleFailedOrder(tenantId, settlement));
  await deps.paymentRefunds.recordPaidPeriodEnd(tenantId, order.id, invoicedPeriodEnd);
  return { subscription, order };
};

export const failSubscriptionPayment = async (
  tenantId: string,
  input: Pick<InvoiceCycleInput, 'subscription' | 'providerObjectIds' | 'amountCents' | 'currency' | 'billing' | 'invoiceRequested'>,
  deps: SubscriptionLifecycleDeps,
): Promise<{ subscription: MemberSubscription; order: Order }> => {
  const now = deps.clock.nowIso();
  const price = await deps.prices.findById(tenantId, input.subscription.priceId);
  const subscription: MemberSubscription = {
    ...input.subscription,
    status: 'past_due',
    updatedAt: now,
  };
  await deps.subscriptions.update(tenantId, subscription);
  const order = await appendOrder(
    tenantId,
    {
      mode: subscription.mode,
      memberId: subscription.memberId,
      productId: subscription.productId,
      priceId: subscription.priceId,
      kind: 'recurring',
      status: 'failed',
      amountCents: input.amountCents ?? price?.amountCents ?? 0,
      currency: input.currency ?? price?.currency ?? 'PLN',
      provider: subscription.provider,
      providerObjectIds: input.providerObjectIds,
      billing: input.billing ?? null,
      invoiceRequested: input.invoiceRequested ?? null,
    },
    deps,
  );
  return { subscription, order };
};

export const restoreSubscriptionAfterPayment = async (
  tenantId: string,
  subscription: MemberSubscription,
  deps: Pick<SubscriptionLifecycleDeps, 'subscriptions' | 'clock'>,
): Promise<MemberSubscription> => {
  const restored: MemberSubscription = { ...subscription, status: 'active', updatedAt: deps.clock.nowIso() };
  await deps.subscriptions.update(tenantId, restored);
  return restored;
};

export const paidPeriodEnd = (subscription: Pick<MemberSubscription, 'currentPeriodEnd'>, providerPeriodEnd: string | null): string =>
  providerPeriodEnd !== null && providerPeriodEnd < subscription.currentPeriodEnd ? providerPeriodEnd : subscription.currentPeriodEnd;

export const updateSubscriptionFromProvider = async (
  tenantId: string,
  input: {
    subscription: MemberSubscription;
    cancelAtPeriodEnd: boolean;
    currentPeriodEnd?: string | null;
    canceled?: boolean;
    updatedAt?: string;
  },
  deps: Pick<SubscriptionLifecycleDeps, 'subscriptions' | 'clock'>,
): Promise<MemberSubscription> => {
  const subscription: MemberSubscription = {
    ...input.subscription,
    cancelAtPeriodEnd: input.cancelAtPeriodEnd,
    status: input.canceled === true ? 'canceled' : input.subscription.status,
    currentPeriodEnd: paidPeriodEnd(input.subscription, input.currentPeriodEnd ?? null),
    updatedAt: input.updatedAt ?? deps.clock.nowIso(),
  };
  await deps.subscriptions.update(tenantId, subscription);
  return subscription;
};

export const syncGrantToSubscription = async (
  tenantId: string,
  subscription: MemberSubscription,
  paidThrough: string | null,
  deps: Pick<SubscriptionLifecycleDeps, 'grants' | 'clock'>,
): Promise<string | null> => {
  const grant = await deps.grants.findGrant(tenantId, subscription.memberId, subscription.productId, subscription.mode);
  if (grant === null) return null;
  const { expiresAt } = grant;
  const grantsLifetimeAccess = expiresAt === null;
  if (grantsLifetimeAccess) return null;
  const now = deps.clock.nowIso();
  const alreadyExpired = isEarlierMoment(expiresAt, now);
  if (alreadyExpired) return null;
  const computedExpiry =
    subscription.status === 'canceled'
      ? paidPeriodEnd(subscription, paidThrough)
      : subscription.cancelAtPeriodEnd
        ? subscription.currentPeriodEnd
        : graceExpiresAt(subscription.currentPeriodEnd);
  const cancellation = subscription.status === 'canceled' || subscription.cancelAtPeriodEnd;
  const appliedExpiry = cancellation || isEarlierMoment(expiresAt, computedExpiry) ? computedExpiry : expiresAt;
  const written = await deps.grants.setGrantWindow(tenantId, grant.id, {
    startsAt: grant.startsAt,
    expiresAt: appliedExpiry,
    occurredAt: now,
    expected: grant,
  });
  return written === 'changed' ? syncGrantToSubscription(tenantId, subscription, paidThrough, deps) : appliedExpiry;
};
