import { and, eq, sql } from 'drizzle-orm';

import { memberSubscriptionSchema, ok } from '#core/domain/index.js';
import {
  fulfillStripeWebhook, grantProductToMember, m2mAdoptStripeSubscription, revokeGrant, type Ctx, type PaymentProvider, type PaymentWebhookEvent,
} from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyNow, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';
import { workspaceOnlyPaymentSource } from '#core/server/testing/payment-source-fake.js';
import { admitStripeWebhookSource } from '#core/server/usecases/stripe-webhook-source.js';

import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createPaymentTransactionPort } from './payment-transaction.js';
import {
  createMemberRepository, createMemberSubscriptionRepository, createPaymentRefundRepository, createProcessedPaymentEventRepository,
  createProductGrantRepository, createProductPriceRepository, createProductRepository,
} from './repositories.js';
import { members, orders, organizations, organizationSecrets, productGrants, productPrices, products, tenantConfigSources, tenants, user } from './schema.js';
import { createStripeWebhookOwnershipReader } from './stripe-webhook-ownership.js';
import { createStripeWebhookSourcePort } from './stripe-webhook-source.js';
import { createSubscriptionAdoptionTransaction } from './subscription-adoption.js';
import { createTestDatabase } from './test-database-name.js';

const tenantId = legacyTenant.id;
const productId = 'course';
const organizationId = 'organization';
const organizationKey = 'rk_live_organization';
const secretCrypto = createSecretCrypto(Buffer.alloc(32, 21).toString('base64'));

export type StripeKeyOwner = 'workspace' | 'organization';

const openDatabase = async (name: string, keyOwner: StripeKeyOwner) => {
  const database = await createTestDatabase(name, process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  const { db } = database;
  if (keyOwner === 'organization') {
    await db.insert(organizations).values({ id: organizationId, slug: organizationId, name: 'Organization', createdAt: legacyNow, updatedAt: legacyNow });
    await db.insert(organizationSecrets).values({ id: 'organization-key', organizationId, key: 'stripe.restrictedKey', ...secretCrypto.encrypt(organizationKey), maskedPreview: '', updatedAt: legacyNow });
  }
  await db.insert(tenants).values({
    id: tenantId, slug: legacyTenant.slug, name: legacyTenant.name, createdAt: legacyNow, ...(keyOwner === 'organization' ? { organizationId } : {}),
  });
  if (keyOwner === 'organization') {
    await db.insert(tenantConfigSources).values(organizationPayments);
  }
  await db.insert(products).values({ id: productId, tenantId, type: 'course', slug: 'course', title: 'Course', description: '', published: true, priceCents: 2900, currency: 'PLN', createdAt: legacyNow });
  await db.insert(productPrices).values([
    { id: 'monthly', tenantId, productId, kind: 'recurring', interval: 'month', amountCents: 2900, currency: 'PLN', createdAt: legacyNow },
    { id: 'once', tenantId, productId, kind: 'one_time', interval: null, amountCents: 9900, currency: 'PLN', createdAt: legacyNow },
  ]);
  return database;
};

const staff: Ctx = {
  identity: {
    userId: 'staff', email: 'staff@example.test', name: 'Staff', emailVerified: true, image: null,
    tenantAccess: 'staff', tenantId, tenantSlug: legacyTenant.slug, tenantName: legacyTenant.name, staffRole: 'owner',
    memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  },
  capabilities: ['member:grant:write'],
};

const assertSucceeded = (result: { ok: boolean }): void => {
  if (!result.ok) throw new Error(`Step failed: ${JSON.stringify(result)}`);
};
const assertSame = (actual: unknown, expected: unknown): void => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
};

export const day = (date: string): string => `${date}T10:00:00.000Z`;

export type Step = { on: string; subscription?: 'second' | 'third' } & (
  | { boughtOnce: string }
  | { paid: string; through?: string }
  | { failed: string }
  | { prorationPaid: string }
  | { partiallyRefunded: string }
  | { refunded: string }
  | { disputed: string }
  | { providerPeriodEnds: string; dated?: string }
  | { cancelsAtPeriodEnd: string; dated?: string }
  | { adoptedUnpaidUntil: string }
  | { adoptedPaidUntil: string }
  | { adoptedAfterEnding: string }
  | { bought: string }
  | { endedOn: string }
  | { providerDeletes: true }
  | { staffGrantsUntil: string }
  | { staffRevokes: true }
  | { staffGrantsLifetime: true }
  | { importedUntil: string }
  | { importMovesStartTo: string }
  | { recordedEndOf: string; becomes: string | null }
);
type WebhookStep = Exclude<Step, { adoptedUnpaidUntil: string } | { adoptedPaidUntil: string } | { adoptedAfterEnding: string } | { staffGrantsUntil: string } | { staffRevokes: true } | { staffGrantsLifetime: true } | { importedUntil: string } | { importMovesStartTo: string } | { recordedEndOf: string; becomes: string | null }>;

const invoiceEvent = (type: 'invoice.paid' | 'invoice.payment_failed', subscriptionId: string, invoice: string, over: Partial<NonNullable<PaymentWebhookEvent['invoice']>> = {}) => ({
  type, objectId: `in_${subscriptionId}_${invoice}`, checkoutSession: null,
  invoice: { subscriptionId, chargeId: `ch_${subscriptionId}_${invoice}`, paymentIntentId: null, amountCents: 2900, currency: 'PLN', periodEnd: null, ...over },
});

const adjustmentEvent = (type: 'charge.refunded' | 'charge.dispute.created', subscriptionId: string, invoice: string, amountRefundedCents: number) => ({
  type, objectId: `ch_${subscriptionId}_${invoice}`, checkoutSession: null,
  adjustment: {
    invoiceId: `in_${subscriptionId}_${invoice}`, chargeId: `ch_${subscriptionId}_${invoice}`, paymentIntentId: null,
    refund: type === 'charge.refunded' ? { full: amountRefundedCents === 2900, amountRefundedCents, amountCents: 2900 } : null,
  },
});

const deletionEvent = (subscriptionId: string, on: string) => ({
  type: 'customer.subscription.deleted', objectId: subscriptionId, checkoutSession: null, createdAt: day(on),
  subscription: { id: subscriptionId, status: 'canceled', cancelAtPeriodEnd: false, currentPeriodEnd: null, endedAt: day(on) },
});

const eventFor = (step: WebhookStep, subscriptionId: string, email: string): Omit<PaymentWebhookEvent, 'id'> => {
  if ('bought' in step) return {
    type: 'checkout.session.completed', objectId: `cs_${subscriptionId}_${step.bought}`,
    checkoutSession: {
      email, subscriptionId, paymentStatus: 'paid', amountTotalCents: 2900,
      metadata: { tenantId, productId, priceId: 'monthly', memberEmail: null, language: 'en' },
    },
  };
  if ('boughtOnce' in step) return {
    type: 'checkout.session.completed', objectId: `cs_${subscriptionId}_${step.boughtOnce}`,
    checkoutSession: {
      email, subscriptionId: null, paymentStatus: 'paid', amountTotalCents: 9900, paymentIntentId: `pi_${subscriptionId}_${step.boughtOnce}`,
      metadata: { tenantId, productId, priceId: 'once', memberEmail: null, language: 'en' },
    },
  };
  if ('providerDeletes' in step) return deletionEvent(subscriptionId, step.on);
  if ('endedOn' in step) return {
    type: 'customer.subscription.updated', objectId: subscriptionId, checkoutSession: null, createdAt: day(step.on),
    subscription: { id: subscriptionId, status: 'canceled', cancelAtPeriodEnd: false, currentPeriodEnd: null, endedAt: day(step.endedOn) },
  };
  if ('paid' in step) return invoiceEvent('invoice.paid', subscriptionId, step.paid, {
    periodEnd: step.through === undefined ? null : day(step.through),
  });
  if ('failed' in step) return invoiceEvent('invoice.payment_failed', subscriptionId, step.failed);
  if ('prorationPaid' in step) return invoiceEvent('invoice.paid', subscriptionId, step.prorationPaid, { renewsSubscription: false });
  if ('partiallyRefunded' in step) return adjustmentEvent('charge.refunded', subscriptionId, step.partiallyRefunded, 900);
  if ('refunded' in step) return adjustmentEvent('charge.refunded', subscriptionId, step.refunded, 2900);
  if ('disputed' in step) return adjustmentEvent('charge.dispute.created', subscriptionId, step.disputed, 2900);
  const cancelAtPeriodEnd = 'cancelsAtPeriodEnd' in step;
  return {
    type: 'customer.subscription.updated', objectId: subscriptionId, checkoutSession: null, createdAt: day(step.dated ?? step.on),
    subscription: {
      id: subscriptionId, status: 'active', cancelAtPeriodEnd, endedAt: null,
      currentPeriodEnd: day(cancelAtPeriodEnd ? step.cancelsAtPeriodEnd : step.providerPeriodEnds),
    },
  };
};

const organizationPayments = { tenantId, configGroup: 'payments_live', source: 'organization', updatedAt: legacyNow, updatedByUserId: 'owner' } as const;

export const openSubscriptionHistories = async (databaseName: string, keyOwner: StripeKeyOwner = 'workspace') => {
  const database = await openDatabase(databaseName, keyOwner);
  const { db } = database;
  let sequence = 0;
  const withWorkspaceKey = async <Value>(adoption: () => Promise<Value>): Promise<Value> => {
    if (keyOwner === 'workspace') return adoption();
    await db.delete(tenantConfigSources).where(and(eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, organizationPayments.configGroup)));
    const adopted = await adoption();
    await db.insert(tenantConfigSources).values(organizationPayments);
    return adopted;
  };
  const deliver = async (event: PaymentWebhookEvent, deps: Parameters<typeof fulfillStripeWebhook>[2]) => {
    if (keyOwner === 'workspace') return fulfillStripeWebhook(legacyTenant, event, deps);
    const admitted = await admitStripeWebhookSource(tenantId, {
      endpoint: { kind: 'organization', organizationId }, mode: 'live', stripeWebhookSource: createStripeWebhookSourcePort(db), secretCrypto,
    });
    if (admitted === null) throw new Error('The organization key was not admitted');
    return fulfillStripeWebhook(legacyTenant, event, deps, 'stripe', admitted);
  };
  const accessAfter = async (steps: readonly Step[]) => {
    sequence += 1;
    const memberId = `buyer-${sequence}`;
    const subscriptionId = `sub_ordering${sequence}`;
    await db.insert(user).values({ id: memberId, email: `${memberId}@example.test`, name: 'Buyer' });
    await db.insert(members).values({ id: memberId, tenantId, userId: memberId, email: `${memberId}@example.test`, createdAt: legacyNow });
    const subscriptions = createMemberSubscriptionRepository(db);
    await subscriptions.create(tenantId, memberSubscriptionSchema.parse({
      id: `subscription-${sequence}`, tenantId, memberId, productId, priceId: 'monthly', mode: 'live', provider: 'stripe', providerSubscriptionId: subscriptionId,
      status: 'active', currentPeriodEnd: day('2026-11-15'), cancelAtPeriodEnd: false, couponId: null, couponDiscountCents: 0, couponRecurringDuration: null,
      createdAt: legacyNow, updatedAt: legacyNow,
    }));
    const h = createLegacyCheckoutHarness();
    const cancellationRequests: string[] = [];
    const cancelSubscription: PaymentProvider['cancelSubscription'] = async ({ providerSubscriptionId }, credential) => {
      assertSame(credential, keyOwner === 'organization' ? { restrictedKey: organizationKey } : undefined);
      cancellationRequests.push(providerSubscriptionId.replace(subscriptionId, '') || 'first');
      return ok({ canceled: true, alreadySettled: false });
    };
    const deps = { ...h.webhookDeps, payment: { cancelSubscription },
      ids: { nextId: () => crypto.randomUUID() }, subscriptions, prices: createProductPriceRepository(db), paymentRefunds: createPaymentRefundRepository(db),
      paymentTransaction: createPaymentTransactionPort(db), processedPaymentEvents: createProcessedPaymentEventRepository(db) };
    const adopt = (adoptedId: string, status: 'active' | 'past_due' | 'canceled', currentPeriodEnd: string) => withWorkspaceKey(() => m2mAdoptStripeSubscription(tenantId, { subscriptionId: adoptedId, memberId, productId, allowEmailMismatch: true }, {
      subscriptions, subscriptionAdoptionTransaction: createSubscriptionAdoptionTransaction(db),
      paymentSource: workspaceOnlyPaymentSource, clock: deps.clock, ids: deps.ids, stripeWebhookOwnership: createStripeWebhookOwnershipReader(db),
      payment: { retrieveStripeSubscription: async () => ok({
        id: adoptedId, status, currentPeriodEnd, cancelAtPeriodEnd: false, customerId: `cus_${sequence}`,
        customerEmail: null, metadataTenantId: null, price: { id: 'price_monthly', amountCents: 2900, currency: 'PLN', interval: 'month', intervalCount: 1 },
      }) },
    }));
    for (const [index, step] of steps.entries()) {
      h.setNow(day(step.on));
      const steppedId = `${subscriptionId}${step.subscription ?? ''}`;
      if ('adoptedUnpaidUntil' in step) {
        assertSucceeded(await adopt(steppedId, 'past_due', day(step.adoptedUnpaidUntil)));
        continue;
      }
      if ('adoptedPaidUntil' in step) {
        assertSucceeded(await adopt(steppedId, 'active', day(step.adoptedPaidUntil)));
        continue;
      }
      if ('adoptedAfterEnding' in step) {
        assertSucceeded(await adopt(steppedId, 'canceled', day(step.adoptedAfterEnding)));
        continue;
      }
      if ('staffGrantsUntil' in step || 'staffGrantsLifetime' in step) {
        assertSucceeded(await grantProductToMember(staff, { memberId, productId, ...('staffGrantsUntil' in step ? { expiresAt: day(step.staffGrantsUntil) } : {}) }, {
          members: createMemberRepository(db), products: createProductRepository(db), grants: createProductGrantRepository(db), ids: deps.ids, clock: deps.clock,
        }));
        continue;
      }
      if ('staffRevokes' in step) {
        const [grant] = await db.select({ id: productGrants.id }).from(productGrants).where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.memberId, memberId)));
        assertSucceeded(await revokeGrant(staff, { grantId: grant?.id ?? '' }, { grants: createProductGrantRepository(db), clock: deps.clock }));
        continue;
      }
      if ('importedUntil' in step) {
        await db.insert(productGrants).values({ id: `imported-${sequence}`, tenantId, memberId, productId, source: 'import', startsAt: day(step.on), expiresAt: day(step.importedUntil), createdAt: day(step.on) });
        continue;
      }
      if ('importMovesStartTo' in step) {
        await db.update(productGrants).set({ startsAt: day(step.importMovesStartTo), transferredFromMemberId: null })
          .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.memberId, memberId)));
        continue;
      }
      if ('recordedEndOf' in step) {
        const recordedEnd = step.becomes === null ? sql`${orders.providerObjectIds} - 'periodEnd'` : sql`jsonb_set(${orders.providerObjectIds}, '{periodEnd}', to_jsonb(${step.becomes}::text))`;
        const changed = await db.update(orders).set({ providerObjectIds: recordedEnd })
          .where(and(eq(orders.tenantId, tenantId), sql`${orders.providerObjectIds} ->> 'invoice' = ${`in_${steppedId}_${step.recordedEndOf}`}`, sql`${orders.providerObjectIds} ? 'periodEnd'`)).returning({ id: orders.id });
        assertSame(changed.length, 1);
        continue;
      }
      const event = { ...eventFor(step, steppedId, `${memberId}@example.test`), id: `evt_${subscriptionId}_${index}`, mode: 'live', livemode: true } as const;
      const requestedBefore = cancellationRequests.length;
      const processed = await deliver(event, deps);
      assertSucceeded(processed);
      if (!('dated' in step)) assertSame(processed, ok({ processed: true }));
      assertSame(await deliver(event, deps), ok({ processed: false }));
      if (cancellationRequests.length > requestedBefore) {
        assertSame(await deliver({ ...deletionEvent(steppedId, step.on), id: `${event.id}_deleted`, mode: 'live', livemode: true }, deps), ok({ processed: true }));
      }
    }
    const stored = async (providerSubscriptionId: string) => {
      const subscription = await subscriptions.findByProviderSubscriptionId(tenantId, providerSubscriptionId);
      return subscription === null ? undefined : { status: subscription.status, periodEnds: subscription.currentPeriodEnd };
    };
    const [grant] = await db.select({ startsAt: productGrants.startsAt, expiresAt: productGrants.expiresAt }).from(productGrants)
      .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.memberId, memberId)));
    const first = await stored(subscriptionId);
    return {
      cancellationRequests, status: first?.status, periodEnds: first?.periodEnds, accessEnds: grant?.expiresAt,
      accessStarts: grant?.startsAt, second: await stored(`${subscriptionId}second`), third: await stored(`${subscriptionId}third`),
    };
  };
  return { accessAfter, close: () => database.close() };
};
