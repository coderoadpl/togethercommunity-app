import {
  adoptStripeSubscriptionInputSchema, adoptionRefusal, appError, err, isEarlierMoment, isSameMoment, listStripeSubscriptionsInputSchema,
  normalizeEmail, notFound, ok, productPriceSchema, validation,
  type AdoptStripeSubscriptionInput, type AdoptStripeSubscriptionResult,
  type AppError, type ListStripeSubscriptionsInput, type Member, type MemberSubscription,
  type Product, type ProductPrice, type Result, type StripeSubscriptionListEntry, type StripeSubscriptionSnapshot,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type {
  Clock, IdGenerator, MemberSubscriptionRepository, PaymentProvider, PaymentSourceReader,
  StripeWebhookOwnershipReader, SubscriptionAdoptionRepositories, SubscriptionAdoptionTransaction,
} from '../ports.js';
import { requireLiveMember } from './member-status.js';
import { releaseHeldBackPeriod, releasePeriodsHeldBackByOtherSubscriptions } from './subscription-lifecycle.js';

export interface StripeSubscriptionAdoptionDeps {
  payment: Pick<PaymentProvider, 'retrieveStripeSubscription' | 'listStripeSubscriptions'>;
  paymentSource: Pick<PaymentSourceReader, 'read'>;
  stripeWebhookOwnership: StripeWebhookOwnershipReader;
  subscriptions: Pick<MemberSubscriptionRepository, 'findByProviderSubscriptionId'>;
  subscriptionAdoptionTransaction: SubscriptionAdoptionTransaction;
  clock: Clock;
  ids: IdGenerator;
}

type RemoteOwnership = Pick<StripeSubscriptionListEntry, 'id' | 'customerId' | 'metadataTenantId'>;

const hasForeignOwner = (tenantId: string, remote: RemoteOwnership, ownership: StripeWebhookOwnershipReader) =>
  ownership.hasForeignOwner(tenantId, { subscription: remote.id, customer: remote.customerId });

const adoptableByTenant = async (
  tenantId: string,
  remote: RemoteOwnership,
  ownership: StripeWebhookOwnershipReader,
): Promise<boolean> => (remote.metadataTenantId === null || remote.metadataTenantId === tenantId)
  && !await hasForeignOwner(tenantId, remote, ownership);

const foreignOwnerRefusal = () =>
  err(adoptionRefusal('conflict', 'conflict', 'Stripe subscription belongs to another workspace'));

// The organization's live key reaches the subscriptions of every workspace on its account. Callers check again after
// the provider call and inside the claim transaction, because a switch that committed meanwhile is visible only then.
const liveModeInherited = async (tenantId: string, paymentSource: Pick<PaymentSourceReader, 'read'>): Promise<boolean> =>
  (await paymentSource.read(tenantId, 'live')).source === 'organization';

const liveModeInheritedInTransaction = async (tenantId: string, repositories: SubscriptionAdoptionRepositories): Promise<boolean> =>
  (await repositories.configSources.findInheritedSecret(tenantId, 'stripe.restrictedKey')).source === 'organization';

const inheritedRefusal = () => err(appError('conflict',
  'Subscription adoption is unavailable while the workspace takes its live payments from its organization', { reason: 'config_inherited' }));

type AdoptionRepositories = SubscriptionAdoptionRepositories
  & Pick<StripeSubscriptionAdoptionDeps, 'clock' | 'ids'>;

interface GrantOutcome {
  grantId: string;
  grantCreated: boolean;
  grantExtended: boolean;
}

const resolvePrice = async (
  tenantId: string,
  productId: string,
  priceId: string | undefined,
  remote: StripeSubscriptionSnapshot,
  now: string,
  deps: AdoptionRepositories,
): Promise<Result<{ price: ProductPrice; created: boolean }, AppError>> => {
  const prices = await deps.prices.listByProduct(tenantId, productId);
  const selected = priceId === undefined
    ? prices.find((price) => price.providerPriceId === remote.price.id)
    : prices.find((price) => price.id === priceId);
  if (priceId !== undefined && selected === undefined) {
    return err(adoptionRefusal('validation', 'price', 'Price does not belong to the selected product'));
  }
  if (selected !== undefined) {
    if (selected.kind !== 'recurring') {
      return err(adoptionRefusal('validation', 'price', 'Only a recurring price can carry a subscription'));
    }
    if ((selected.providerPriceId ?? null) !== null && selected.providerPriceId !== remote.price.id) {
      return err(adoptionRefusal('validation', 'price', 'Price belongs to a different Stripe price'));
    }
    return ok({ price: selected, created: false });
  }
  const price = productPriceSchema.parse({
    id: deps.ids.nextId(), tenantId, productId, kind: 'recurring',
    interval: remote.price.interval, intervalCount: remote.price.intervalCount,
    amountCents: remote.price.amountCents, currency: remote.price.currency,
    providerPriceId: remote.price.id, imported: true, active: false, createdAt: now,
  });
  await deps.prices.create(tenantId, price);
  return ok({ price, created: true });
};

const backsAccess = (subscription: Pick<MemberSubscription, 'status' | 'currentPeriodEnd'>, now: string): boolean =>
  subscription.status === 'active' || subscription.status === 'past_due' || subscription.currentPeriodEnd > now;

const reconcileGrant = async (
  tenantId: string,
  subscription: MemberSubscription,
  now: string,
  deps: AdoptionRepositories,
): Promise<GrantOutcome> => {
  if (backsAccess(subscription, now)) await releasePeriodsHeldBackByOtherSubscriptions(tenantId, subscription, deps);
  const { memberId, productId, currentPeriodEnd: periodEnd } = subscription;
  const grant = await deps.grants.findGrant(tenantId, memberId, productId);
  if (grant === null) {
    const grantId = deps.ids.nextId();
    const created = await deps.grants.createGrant(tenantId, {
      id: grantId, tenantId, memberId, productId, source: 'stripe', mode: 'live',
      startsAt: now, expiresAt: periodEnd, legacyId: null, createdAt: now,
    });
    return created
      ? { grantId, grantCreated: true, grantExtended: false }
      : reconcileGrant(tenantId, subscription, now, deps);
  }
  if (!backsAccess(subscription, now)) return { grantId: grant.id, grantCreated: false, grantExtended: false };
  const grantExtended = grant.expiresAt !== null && isEarlierMoment(grant.expiresAt, periodEnd);
  const written = await deps.grants.setGrantWindow(tenantId, grant.id, {
    startsAt: isEarlierMoment(now, grant.startsAt) ? now : grant.startsAt,
    expiresAt: grantExtended ? periodEnd : grant.expiresAt,
    occurredAt: now,
    expected: grant,
  });
  return written === 'changed'
    ? reconcileGrant(tenantId, subscription, now, deps)
    : { grantId: grant.id, grantCreated: false, grantExtended };
};

interface ProviderAnswer {
  remote: StripeSubscriptionSnapshot;
  answeredAt: string;
}

const reconcileAdoption = async (
  tenantId: string,
  input: AdoptStripeSubscriptionInput,
  existing: MemberSubscription,
  member: Member,
  product: Product,
  { remote, answeredAt }: ProviderAnswer,
  deps: AdoptionRepositories,
): Promise<Result<AdoptStripeSubscriptionResult, AppError>> => {
  if (existing.memberId !== member.id || existing.productId !== product.id
    || (input.priceId !== undefined && input.priceId !== existing.priceId)) {
    return err(adoptionRefusal('conflict', 'conflict', 'Stripe subscription is already assigned to another member, product or price'));
  }
  const now = deps.clock.nowIso();
  const known = await deps.prices.findById(tenantId, existing.priceId);
  const resolved = known === null
    ? await resolvePrice(tenantId, product.id, undefined, remote, now, deps)
    : ok({ price: known, created: false });
  if (!resolved.ok) return resolved;
  // A customer held by another workspace does not take away a subscription this workspace already stores; the claim then writes nothing.
  await deps.customerOwners.claimStripeCustomer(tenantId, { customerId: remote.customerId, memberId: member.id, claimedAt: now });
  const billable: Partial<Pick<MemberSubscription, 'status' | 'currentPeriodEnd' | 'cancelAtPeriodEnd'>> =
    remote.status === 'active' || remote.status === 'past_due'
      ? { status: remote.status, currentPeriodEnd: remote.currentPeriodEnd, cancelAtPeriodEnd: remote.cancelAtPeriodEnd }
      : {};
  const stored = billable.currentPeriodEnd === undefined ? existing : await releaseHeldBackPeriod(tenantId, existing, deps);
  const refreshed: MemberSubscription = {
    ...stored, priceId: resolved.value.price.id, ...billable,
    updatedAt: answeredAt > stored.updatedAt ? answeredAt : stored.updatedAt,
  };
  const drifted = refreshed.priceId !== stored.priceId || refreshed.status !== stored.status
    || refreshed.currentPeriodEnd !== stored.currentPeriodEnd
    || refreshed.cancelAtPeriodEnd !== stored.cancelAtPeriodEnd;
  if (drifted) await deps.subscriptions.update(tenantId, refreshed, deps.ids.nextId());
  if (!isSameMoment(refreshed.currentPeriodEnd, existing.currentPeriodEnd)) await deps.paymentRefunds.recordPaidPeriod(tenantId, remote.id, existing.mode, null);
  const subscription = drifted ? refreshed : stored;
  const grant = await reconcileGrant(tenantId, subscription, now, deps);
  return ok({ subscription, price: resolved.value.price, subscriptionCreated: false,
    priceCreated: resolved.value.created, ...grant });
};

const sameStoredState = (before: MemberSubscription | null, current: MemberSubscription | null): boolean =>
  before?.updatedAt === current?.updatedAt && before?.status === current?.status
  && before?.currentPeriodEnd === current?.currentPeriodEnd && before?.cancelAtPeriodEnd === current?.cancelAtPeriodEnd;

const saveAdoption = async (
  tenantId: string,
  input: AdoptStripeSubscriptionInput,
  storedBeforeFetch: MemberSubscription | null,
  { remote, answeredAt }: ProviderAnswer,
  deps: AdoptionRepositories,
): Promise<Result<AdoptStripeSubscriptionResult | 'changed-since-fetch', AppError>> => {
  const memberId = input.memberId
    ?? (await deps.members.findByEmail(tenantId, normalizeEmail(input.email ?? '')))?.id;
  if (memberId === undefined) return err(notFound('No member with that e-mail address in this tenant'));
  const member = requireLiveMember(await deps.members.findByIdForShare(tenantId, memberId), memberId);
  if (!member.ok) return member;
  const product = await deps.products.findById(tenantId, input.productId);
  if (product === null) return err(notFound('Product was not found'));
  if (!product.published) return err(validation('Product must be published before adopting a subscription'));
  const existing = await deps.subscriptions.findByProviderSubscriptionId(tenantId, input.subscriptionId);
  if (!sameStoredState(storedBeforeFetch, existing)) return ok('changed-since-fetch');
  if (existing !== null) {
    return reconcileAdoption(tenantId, input, existing, member.value, product, { remote, answeredAt }, deps);
  }
  if (remote.status !== 'active' && remote.status !== 'past_due') {
    return err(adoptionRefusal('validation', 'status', 'Only active or past_due Stripe subscriptions can be adopted'));
  }
  if (input.allowEmailMismatch !== true && (remote.customerEmail === null
    || normalizeEmail(remote.customerEmail) !== normalizeEmail(member.value.email))) {
    return err(adoptionRefusal('validation', 'email-mismatch', 'Stripe customer email does not match the member'));
  }
  const now = deps.clock.nowIso();
  const claim = { customerId: remote.customerId, memberId: member.value.id, claimedAt: now };
  if (await deps.customerOwners.claimStripeCustomer(tenantId, claim) === 'another-workspace') {
    return foreignOwnerRefusal();
  }
  const resolved = await resolvePrice(tenantId, product.id, input.priceId, remote, now, deps);
  if (!resolved.ok) return resolved;
  const subscription: MemberSubscription = {
    id: deps.ids.nextId(), tenantId, memberId: member.value.id, productId: product.id,
    priceId: resolved.value.price.id, provider: 'stripe', providerSubscriptionId: remote.id,
    status: remote.status, currentPeriodEnd: remote.currentPeriodEnd, mode: 'live',
    cancelAtPeriodEnd: remote.cancelAtPeriodEnd, couponId: null,
    couponDiscountCents: 0, couponRecurringDuration: null, createdAt: now, updatedAt: answeredAt,
  };
  await deps.subscriptions.create(tenantId, subscription);
  const grant = await reconcileGrant(tenantId, subscription, now, deps);
  await deps.memberEvents.append(tenantId, {
    id: deps.ids.nextId(), memberId: member.value.id, type: 'subscription-adopted',
    payload: { subscriptionId: subscription.id, providerSubscriptionId: remote.id,
      productId: product.id, priceId: resolved.value.price.id }, occurredAt: now,
  });
  return ok({ subscription, price: resolved.value.price, subscriptionCreated: true,
    priceCreated: resolved.value.created, ...grant });
};

const fetchAndSaveAdoption = async (
  tenantId: string,
  input: AdoptStripeSubscriptionInput,
  deps: StripeSubscriptionAdoptionDeps,
): Promise<Result<AdoptStripeSubscriptionResult | 'changed-since-fetch', AppError>> => {
  if (deps.payment.retrieveStripeSubscription === undefined) return err(validation('Stripe subscription adoption is unavailable'));
  if (await liveModeInherited(tenantId, deps.paymentSource)) return inheritedRefusal();
  const storedBeforeFetch = await deps.subscriptions.findByProviderSubscriptionId(tenantId, input.subscriptionId);
  const remote = await deps.payment.retrieveStripeSubscription(tenantId, input.subscriptionId);
  const answeredAt = deps.clock.nowIso();
  if (await liveModeInherited(tenantId, deps.paymentSource)) return inheritedRefusal();
  if (!remote.ok) return remote;
  if (remote.value.id !== input.subscriptionId) return err(validation('Stripe returned a different subscription'));
  if (!await adoptableByTenant(tenantId, remote.value, deps.stripeWebhookOwnership)) return foreignOwnerRefusal();
  const stripe = { subscriptionId: remote.value.id, customerId: remote.value.customerId };
  return deps.subscriptionAdoptionTransaction.run(tenantId, stripe, async (repositories) => {
    if (await hasForeignOwner(tenantId, remote.value, repositories.stripeWebhookOwnership)) return foreignOwnerRefusal();
    const result = await saveAdoption(tenantId, input, storedBeforeFetch, { remote: remote.value, answeredAt },
      { ...repositories, clock: deps.clock, ids: deps.ids });
    if (!result.ok) return result;
    return await liveModeInheritedInTransaction(tenantId, repositories) ? inheritedRefusal() : result;
  });
};

const MAX_PROVIDER_FETCHES = 3;

export const m2mAdoptStripeSubscription = async (
  tenantId: string,
  input: AdoptStripeSubscriptionInput,
  deps: StripeSubscriptionAdoptionDeps,
): Promise<Result<AdoptStripeSubscriptionResult, AppError>> => {
  const parsed = adoptStripeSubscriptionInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid subscription adoption payload'));
  for (let fetches = 0; fetches < MAX_PROVIDER_FETCHES; fetches++) {
    const adopted = await fetchAndSaveAdoption(tenantId, parsed.data, deps);
    if (!adopted.ok) return adopted;
    if (adopted.value !== 'changed-since-fetch') return ok(adopted.value);
  }
  return err(appError('conflict', 'The subscription kept changing while it was being adopted; nothing was saved, repeat the adoption'));
};

export const adoptStripeSubscription = async (
  ctx: Ctx,
  input: AdoptStripeSubscriptionInput,
  deps: StripeSubscriptionAdoptionDeps,
): Promise<Result<AdoptStripeSubscriptionResult, AppError>> => {
  const tenant = authorizeTenant(ctx, 'subscriptions:adopt');
  if (!tenant.ok) return tenant;
  return m2mAdoptStripeSubscription(tenant.value, input, deps);
};

interface ListStripeSubscriptionsDeps {
  payment: Pick<PaymentProvider, 'retrieveStripeSubscription' | 'listStripeSubscriptions'>;
  paymentSource: Pick<PaymentSourceReader, 'read'>;
  subscriptions: Pick<MemberSubscriptionRepository, 'listKnownProviderSubscriptionIds'>;
  stripeWebhookOwnership: StripeWebhookOwnershipReader;
}

export const m2mListStripeSubscriptions = async (
  tenantId: string,
  input: ListStripeSubscriptionsInput,
  deps: ListStripeSubscriptionsDeps,
) => {
  const parsed = listStripeSubscriptionsInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid Stripe subscription query'));
  if (deps.payment.listStripeSubscriptions === undefined) return err(validation('Stripe subscription listing is unavailable'));
  if (await liveModeInherited(tenantId, deps.paymentSource)) return inheritedRefusal();
  const remote = await deps.payment.listStripeSubscriptions(tenantId, parsed.data);
  if (await liveModeInherited(tenantId, deps.paymentSource)) return inheritedRefusal();
  if (!remote.ok) return remote;
  const owned = await Promise.all(remote.value.subscriptions.map((subscription) =>
    adoptableByTenant(tenantId, subscription, deps.stripeWebhookOwnership)));
  const visible = remote.value.subscriptions.filter((_subscription, index) => owned[index] === true);
  const adopted = new Set(await deps.subscriptions.listKnownProviderSubscriptionIds(
    tenantId, visible.map((subscription) => subscription.id),
  ));
  const subscriptions = visible.map(({ id, status, providerPriceId }) => ({
    id, status, providerPriceId, adopted: adopted.has(id),
  }));
  return ok({ subscriptions: parsed.data.unadopted === true ? subscriptions.filter((subscription) => !subscription.adopted) : subscriptions,
    nextCursor: remote.value.nextCursor });
};

export const listStripeSubscriptions = async (
  ctx: Ctx,
  input: ListStripeSubscriptionsInput,
  deps: ListStripeSubscriptionsDeps,
) => {
  const tenant = authorizeTenant(ctx, 'subscriptions:read');
  if (!tenant.ok) return tenant;
  return m2mListStripeSubscriptions(tenant.value, input, deps);
};
