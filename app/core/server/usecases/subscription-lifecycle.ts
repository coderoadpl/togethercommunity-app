import {
  ACCESS_RETAINING_ORDER_STATUSES,
  graceExpiresAt,
  isEarlierMoment,
  isSameMoment,
  memberSubscriptionSchema,
  nextPeriodEnd,
  ORDER_HELD_BACK_GRANT_REVISION_KEY,
  ORDER_HELD_BACK_PERIOD_END_KEY,
  ORDER_PAID_PERIOD_END_KEY,
  ORDER_PAID_PERIOD_START_KEY,
  type GrantSource,
  type CouponRecurringDuration,
  type MemberSubscription,
  type Order,
  type OrderProvider,
  type ProductGrant,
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
  paymentRefunds: Pick<PaymentRefundRepository, 'recordPaidPeriod' | 'findOrderWithPaidPeriod' | 'holdBackPeriodEnd'>;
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
  periodStart?: string;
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

const grantRevision = (grant: ProductGrant): string => `${grant.id}:${grant.eventRevision ?? 0}`;

type GrantTaker = Pick<MemberSubscription, 'memberId' | 'productId' | 'mode' | 'providerSubscriptionId'>;

const sharesGrantWith = ({ productId, mode, providerSubscriptionId }: GrantTaker) => (other: MemberSubscription): boolean =>
  other.productId === productId && other.mode === mode && other.providerSubscriptionId !== providerSubscriptionId;

const findHeldBackPeriod = async (
  tenantId: string,
  { providerSubscriptionId, mode, currentPeriodEnd }: MemberSubscription,
  deps: { paymentRefunds: Pick<PaymentRefundRepository, 'findOrderWithPaidPeriod'> },
): Promise<{ orderId: string; end: string; grantRevision: string | undefined } | null> => {
  if (providerSubscriptionId === null) return null;
  const order = await deps.paymentRefunds.findOrderWithPaidPeriod(tenantId, providerSubscriptionId, mode);
  if (order === null || !isSameMoment(order.providerObjectIds[ORDER_PAID_PERIOD_END_KEY] ?? null, currentPeriodEnd)) return null;
  const end = memberSubscriptionSchema.shape.currentPeriodEnd.safeParse(order.providerObjectIds[ORDER_HELD_BACK_PERIOD_END_KEY]);
  return end.success ? { orderId: order.id, end: end.data, grantRevision: order.providerObjectIds[ORDER_HELD_BACK_GRANT_REVISION_KEY] } : null;
};

const findOrderKeepingStoredPeriod = async (
  tenantId: string,
  subscription: MemberSubscription,
  invoiced: { start: string | undefined; end: string },
  now: string,
  deps: RenewSubscriptionPeriodDeps,
): Promise<{ id: string; grantRevision: string } | null> => {
  const { providerSubscriptionId, mode, memberId, productId, currentPeriodEnd } = subscription;
  if (providerSubscriptionId === null || invoiced.start === undefined || isEarlierMoment(now, invoiced.end)) return null;
  const order = await deps.paymentRefunds.findOrderWithPaidPeriod(tenantId, providerSubscriptionId, mode);
  const paidStart = order?.providerObjectIds[ORDER_PAID_PERIOD_START_KEY];
  const paidEnd = order?.providerObjectIds[ORDER_PAID_PERIOD_END_KEY];
  if (order === null || paidStart === undefined || paidEnd === undefined) return null;
  const paidPeriodIsRunning = ACCESS_RETAINING_ORDER_STATUSES.includes(order.status)
    && isSameMoment(paidEnd, currentPeriodEnd)
    && !isEarlierMoment(now, paidStart)
    && isEarlierMoment(now, paidEnd);
  if (!paidPeriodIsRunning || !isEarlierMoment(invoiced.start, paidStart)) return null;
  const others = (await deps.subscriptions.listForMember(tenantId, memberId)).filter(sharesGrantWith(subscription));
  if (others.some((other) => other.status !== 'canceled' && isEarlierMoment(now, other.currentPeriodEnd))) return null;
  const grant = await deps.grants.findGrant(tenantId, memberId, productId, mode);
  const isAutomatic = [currentPeriodEnd, graceExpiresAt(currentPeriodEnd)].some((end) => isSameMoment(grant?.expiresAt ?? null, end));
  return grant !== null && isAutomatic ? { id: order.id, grantRevision: grantRevision(grant) } : null;
};

export const renewSubscriptionPeriod = async (
  tenantId: string,
  input: InvoiceCycleInput,
  deps: RenewSubscriptionPeriodDeps,
): Promise<{ subscription: MemberSubscription; order: Order }> => {
  const now = deps.clock.nowIso();
  const price = await deps.prices.findById(tenantId, input.subscription.priceId);
  const periodEndAfter = (end: string): string =>
    nextPeriodEnd(end > now ? end : now, price?.interval ?? 'month', price?.intervalCount ?? 1);
  const invoicedPeriodEnd = input.periodEnd
    ?? periodEndAfter((await findHeldBackPeriod(tenantId, input.subscription, deps))?.end ?? input.subscription.currentPeriodEnd);
  const keepingOrder = await findOrderKeepingStoredPeriod(
    tenantId, input.subscription, { start: input.periodStart, end: invoicedPeriodEnd }, now, deps,
  );
  const periodEnd = keepingOrder !== null ? input.subscription.currentPeriodEnd : invoicedPeriodEnd;
  const subscription: MemberSubscription = {
    ...input.subscription,
    status: 'active',
    currentPeriodEnd: periodEnd,
    updatedAt: now,
  };
  await deps.subscriptions.update(tenantId, subscription);
  if (keepingOrder === null) {
    await releasePeriodsHeldBackByOtherSubscriptions(tenantId, subscription, deps);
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
  if (keepingOrder !== null) {
    await deps.paymentRefunds.holdBackPeriodEnd(tenantId, keepingOrder.id, invoicedPeriodEnd, keepingOrder.grantRevision);
  } else if (subscription.providerSubscriptionId !== null) {
    const paidPeriod = input.periodStart === undefined || input.periodEnd === undefined
      ? null
      : { orderId: order.id, start: input.periodStart, end: input.periodEnd };
    await deps.paymentRefunds.recordPaidPeriod(tenantId, subscription.providerSubscriptionId, subscription.mode, paidPeriod);
  }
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

interface ReleaseHeldBackPeriodDeps {
  subscriptions: Pick<MemberSubscriptionRepository, 'update' | 'listForMember'>;
  grants: Pick<ProductGrantRepository, 'findGrant' | 'setGrantWindow'>;
  paymentRefunds: Pick<PaymentRefundRepository, 'findOrderWithPaidPeriod' | 'recordPaidPeriod'>;
  clock: Clock;
}

export const releaseHeldBackPeriod = async (
  tenantId: string,
  subscription: MemberSubscription,
  deps: ReleaseHeldBackPeriodDeps,
): Promise<MemberSubscription> => {
  const { providerSubscriptionId, memberId, productId, mode } = subscription;
  const heldBack = await findHeldBackPeriod(tenantId, subscription, deps);
  if (providerSubscriptionId === null || heldBack === null) return subscription;
  const released: MemberSubscription = { ...subscription, currentPeriodEnd: heldBack.end };
  await deps.subscriptions.update(tenantId, released);
  await deps.paymentRefunds.recordPaidPeriod(tenantId, providerSubscriptionId, mode, null);
  const now = deps.clock.nowIso();
  const expiresAt = graceExpiresAt(heldBack.end);
  const grant = await deps.grants.findGrant(tenantId, memberId, productId, mode);
  if (grant?.expiresAt == null || grantRevision(grant) !== heldBack.grantRevision || isEarlierMoment(grant.expiresAt, now)) return released;
  await deps.grants.setGrantWindow(tenantId, grant.id, {
    startsAt: grant.startsAt,
    expiresAt: isEarlierMoment(expiresAt, now) ? now : expiresAt,
    occurredAt: now,
    expected: grant,
  });
  return released;
};

export const releasePeriodsHeldBackByOtherSubscriptions = async (
  tenantId: string,
  taker: GrantTaker,
  deps: ReleaseHeldBackPeriodDeps,
): Promise<void> => {
  const subscriptions = await deps.subscriptions.listForMember(tenantId, taker.memberId);
  for (const other of subscriptions.filter(sharesGrantWith(taker))) await releaseHeldBackPeriod(tenantId, other, deps);
};

export const releasePeriodHeldBackByRefundedOrder = async (
  tenantId: string,
  order: Order,
  deps: ReleaseHeldBackPeriodDeps & { subscriptions: Pick<MemberSubscriptionRepository, 'findByProviderSubscriptionId'> },
): Promise<MemberSubscription | null> => {
  const providerSubscriptionId = order.providerObjectIds['subscription'];
  if (providerSubscriptionId === undefined || order.providerObjectIds[ORDER_HELD_BACK_PERIOD_END_KEY] === undefined) return null;
  const subscription = await deps.subscriptions.findByProviderSubscriptionId(tenantId, providerSubscriptionId);
  return subscription === null || subscription.mode !== order.mode ? null : releaseHeldBackPeriod(tenantId, subscription, deps);
};

export const syncGrantToSubscription = async (
  tenantId: string,
  subscription: MemberSubscription,
  paidThrough: string | null,
  deps: Pick<RenewSubscriptionPeriodDeps, 'grants' | 'clock' | 'paymentRefunds'>,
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
  if (written === 'changed') return syncGrantToSubscription(tenantId, subscription, paidThrough, deps);
  const heldBack = written === null || grantRevision(written) === grantRevision(grant) ? null : await findHeldBackPeriod(tenantId, subscription, deps);
  if (written !== null && heldBack?.grantRevision === grantRevision(grant)) {
    await deps.paymentRefunds.holdBackPeriodEnd(tenantId, heldBack.orderId, heldBack.end, grantRevision(written));
  }
  return appliedExpiry;
};
