import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';

import type { MarketingSignupForm } from '#core/domain/index.js';
import {
  createMarketingSignupForm, createStaffRefund, dispatchOrderRefundJobs, fulfillStripeWebhook,
  getCheckoutSessionStatus, previewStaffRefund, submitMarketingSignupForm,
} from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyNow, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';
import { createRefundProviderFake } from '#core/server/testing/refund-provider-fake.js';

import { createContentHash } from '../crypto/content-hash.js';
import { createEmailHmac } from '../crypto/email-hmac.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { eraseMarketingMemberContact } from './marketing-contact-erasure.js';
import { createMarketingContactRepository } from './marketing-contact-repositories.js';
import { directoryCtx, directoryValue } from './marketing-contact-test-fixture.js';
import { createConsentDefinitionRepository } from './marketing-repositories.js';
import { createMarketingSignupFormRepository, createMarketingSignupTransaction } from './marketing-signup-forms.js';
import { createOrderRefundJobRepository } from './order-refund-jobs.js';
import { createOrderStaffRefundRepository } from './order-staff-refunds.js';
import { createPaymentTransactionPort } from './payment-transaction.js';
import { createRefundJobQueue } from './refund-job-queue.js';
import {
  createMemberRepository, createOrderRepository, createPaymentRefundRepository, createProcessedPaymentEventRepository,
  createProductRepository, createProductPriceRepository, createTenantAccessReader, createTenantRepository,
} from './repositories.js';
import { emailOutbox, marketingConsents, marketingContacts, members, orders, productPrices, products, suppressions, tenants, user } from './schema.js';
import { createStockRepository } from './stock.js';
import { createTestDatabase } from './test-database-name.js';

const tenantId = legacyTenant.id;
const ctx = directoryCtx(tenantId);
const productId = 'poster-1';
const paidCents = 3500;
const clock = { nowIso: () => legacyNow };
const ids = { nextId: () => crypto.randomUUID() };
const hmac = createEmailHmac(Buffer.alloc(32, 1).toString('base64'));
const infrastructure = { clock, ids, hmac, contentHash: createContentHash() };
const dispatchEmail = () => undefined;
const suppressedAddress = 'suppressed@example.test';
const originalAddress = 'before-erasure@example.test';
const erasedAddress = 'erased+deleted@example.invalid';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let form: MarketingSignupForm;

const signupDeps = () => ({
  ...infrastructure,
  forms: createMarketingSignupFormRepository(database.db, infrastructure),
  transaction: createMarketingSignupTransaction(database.db, infrastructure),
  tokens: { nextToken: () => crypto.randomUUID() },
  dispatchEmail,
});

beforeAll(async () => {
  database = await createTestDatabase('together_email_claims', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  const { db } = database;
  await db.insert(tenants).values({ ...legacyTenant, createdAt: legacyNow });
  await db.insert(products).values({
    id: productId, tenantId, slug: 'poster', title: 'Poster', description: '', type: 'physical',
    priceCents: paidCents, currency: 'PLN', published: true, deliveryMethod: 'pickup', createdAt: legacyNow,
  });
  const documentRef = { mode: 'url', url: 'https://example.test/legal' } as const;
  await createConsentDefinitionRepository(db).create(tenantId, {
    id: 'newsletter', tenantId, key: 'newsletter', kind: 'optional_marketing', channel: 'email',
    documentRef, doubleOptIn: true, status: 'active', createdAt: legacyNow, updatedAt: legacyNow,
  }, {
    id: 'newsletter-v1', tenantId, definitionId: 'newsletter', version: 1, label: 'Newsletter consent',
    documentVersionRef: documentRef, createdAt: legacyNow, createdBy: ctx.identity.userId,
  });
  form = directoryValue(await createMarketingSignupForm(ctx, {
    slug: 'newsletter', name: 'Newsletter', consentDefinitionId: 'newsletter', successText: { en: 'Thank you', pl: 'Thank you' },
  }, signupDeps())).form;
  await db.insert(suppressions).values({
    id: 'suppressed', tenantId, email: suppressedAddress, emailHmac: hmac.compute(tenantId, suppressedAddress), reason: 'manual', createdAt: legacyNow,
  });
  await createMarketingContactRepository(db, infrastructure).upsertByEmail(tenantId, { email: originalAddress });
  await db.transaction((tx) => eraseMarketingMemberContact(tx, tenantId, {
    memberId: 'erased-member', email: originalAddress, tombstoneEmail: erasedAddress, deletedAt: legacyNow,
  }, hmac));
}, 60_000);

afterAll(async () => { await database?.close(); });

const refund = (mode: 'live' | 'test') => async (email: string) => {
  const { db } = database;
  const memberId = `buyer-${mode}`;
  const orderId = `refund-order-${mode}`;
  await db.insert(user).values({ id: memberId, email, name: 'Buyer' });
  await db.insert(members).values({ id: memberId, tenantId, userId: memberId, email, displayName: 'Buyer', createdAt: legacyNow });
  await db.insert(orders).values({
    id: orderId, tenantId, memberId, productId, mode, kind: 'one_time', status: 'paid', amountCents: paidCents,
    currency: 'PLN', provider: 'stripe', providerObjectIds: { paymentIntent: `pi_${mode}` }, createdAt: legacyNow,
  });
  const { webhookDeps: { appBaseUrl, baseDomain, singleTenantMode, tenantDomains, logger } } = createLegacyCheckoutHarness();
  const orderDetails = createOrderRepository(db);
  const staffRefunds = createOrderStaffRefundRepository(db);
  const { payment } = createRefundProviderFake({ chargeAmountCents: paidCents });
  const deps = { orderDetails, staffRefunds, payment, ids, clock, logger };
  const preview = directoryValue(await previewStaffRefund(ctx, orderId, deps));
  const requested = directoryValue(await createStaffRefund(ctx, orderId, { requestKey: orderId, expectedAmountCents: paidCents }, deps));
  directoryValue(await dispatchOrderRefundJobs({
    orderDetails, payment, logger, appBaseUrl, baseDomain, singleTenantMode, tenantDomains, dispatchEmail,
    refundJobs: createRefundJobQueue(db), tenants: createTenantRepository(db), tenantAccess: createTenantAccessReader(db),
    members: createMemberRepository(db), clock: { nowIso: () => '2026-11-15T10:01:00.000Z' },
  }));
  const settled = (await staffRefunds.listByOrder(tenantId, orderId)).find((row) => row.id === requested.refund.id);
  return { mode: preview.mode, refundStatus: settled?.status, buyerNoticeRecorded: settled?.buyerNotifiedAt != null };
};

const cancelUnchargedCheckout = async (email: string) => {
  const { db } = database;
  await db.insert(productPrices).values({ id: 'price-free-poster', tenantId, productId, kind: 'one_time', amountCents: 0, currency: 'PLN', active: true, createdAt: legacyNow });
  const stock = createStockRepository(db);
  const { webhookDeps } = createLegacyCheckoutHarness({ stock });
  directoryValue(await stock.enableTracking(tenantId, { productId, onHand: 0, lowStockThreshold: null, actorUserId: ctx.identity.userId, now: legacyNow }));
  const paymentRefunds = createPaymentRefundRepository(db);
  const orderRefundJobs = createOrderRefundJobRepository(db);
  const deps = {
    ...webhookDeps, prices: createProductPriceRepository(db), paymentRefunds, orderRefundJobs, products: createProductRepository(db), tenants: createTenantRepository(db),
    paymentTransaction: createPaymentTransactionPort(db), processedPaymentEvents: createProcessedPaymentEventRepository(db),
    members: createMemberRepository(db), emailOutbox: createEmailOutboxRepository(db),
  };
  const sessionId = 'cs_live_uncharged';
  directoryValue(await fulfillStripeWebhook(legacyTenant, {
    id: 'evt_uncharged', type: 'checkout.session.completed', objectId: sessionId, tenantIds: [tenantId], livemode: true,
    checkoutSession: {
      email, subscriptionId: null, paymentStatus: 'no_payment_required', amountTotalCents: 0, discountTotalCents: 0,
      metadata: { tenantId, productId, priceId: null, memberEmail: email, language: 'en' },
    },
  }, deps));
  const response = directoryValue(await getCheckoutSessionStatus(tenantId, sessionId, deps));
  const order = await paymentRefunds.findOrderByProviderObjectIds(tenantId, { checkoutSession: sessionId }, 'live');
  if (order === null) throw new Error('The sold-out checkout did not record an order');
  return { response, refundJob: await orderRefundJobs.findByOrderId(tenantId, order.id) };
};

const signup = async (email: string) => {
  const { form: returnedForm, ...response } = directoryValue(await submitMarketingSignupForm(tenantId, form.slug, { email, token: form.token }, {
    language: 'en', ipHash: 'signup-fixture', userAgent: 'Integration test', confirmationBaseUrl: 'https://example.test/marketing/confirm',
  }, signupDeps()));
  expect(returnedForm.id).toBe(form.id);
  return response;
};

it.each([
  { name: 'test-mode staff refund', email: 'test-buyer@example.test', run: refund('test'), state: { mode: 'test', refundStatus: 'succeeded', buyerNoticeRecorded: false }, outbox: [] },
  { name: 'live staff refund', email: 'live-buyer@example.test', run: refund('live'), state: { mode: 'live', refundStatus: 'succeeded', buyerNoticeRecorded: true }, outbox: [{ kind: 'm2m-transactional', sourceApp: 'staff-refunds' }] },
  { name: 'zero-total sold-out cancellation', email: 'sold-out@example.test', run: cancelUnchargedCheckout, state: { response: { status: 'cancelled', charged: false }, refundJob: null }, outbox: [{ kind: 'order-sold-out-refund', payload: { amountCents: 0 } }] },
  { name: 'suppressed sign-up', email: suppressedAddress, run: signup, state: { status: 'pending' }, outbox: [] },
  { name: 'normal sign-up', email: 'signup@example.test', run: signup, state: { status: 'pending' }, outbox: [{ kind: 'marketing-consent-confirmation' }] },
])('keeps outgoing email and response state aligned: $name', async ({ name, email, run, state, outbox }) => {
  const actualState = await run(email);
  const queued = await database.db.select({ kind: emailOutbox.kind, status: emailOutbox.status, sourceApp: emailOutbox.sourceApp, payload: emailOutbox.payload })
    .from(emailOutbox).where(and(eq(emailOutbox.tenantId, tenantId), eq(emailOutbox.to, email)));
  expect(queued, `${name}: recipient outbox must match the expected email decision`).toMatchObject(outbox.map((message) => ({ ...message, status: 'queued' })));
  expect(actualState, `${name}: response state must not overstate the email or refund`).toStrictEqual(state);
});

it('silently refuses sign-up with the original address of an erased contact', async () => {
  const { db } = database;
  const addresses = [originalAddress, erasedAddress];
  const contacts = () => db.select().from(marketingContacts).where(and(eq(marketingContacts.tenantId, tenantId), inArray(marketingContacts.email, addresses)));
  const before = await contacts();
  expect(before).toMatchObject([{ email: erasedAddress, source: 'erasure' }]);

  expect(await signup(originalAddress)).toStrictEqual({ status: 'pending' });

  expect(await db.select().from(emailOutbox).where(and(eq(emailOutbox.tenantId, tenantId), inArray(emailOutbox.to, addresses)))).toStrictEqual([]);
  expect(await db.select().from(marketingConsents).where(and(eq(marketingConsents.tenantId, tenantId), inArray(marketingConsents.email, addresses)))).toStrictEqual([]);
  expect(await contacts()).toStrictEqual(before);
});
