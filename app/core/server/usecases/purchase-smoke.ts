import {
  appError, err, forbidden, notFound, ok, validation,
  ACCESS_RETAINING_ORDER_STATUSES, PURCHASE_SMOKE_BUYER_ADDRESS, PURCHASE_SMOKE_DAILY_CHECKOUT_LIMIT, PURCHASE_SMOKE_LOCKER_CODE, PURCHASE_SMOKE_PHONE,
  SMOKE_PURCHASE_COURSE_ID, SMOKE_PURCHASE_PRIVACY_URL, SMOKE_PURCHASE_PRODUCT, SMOKE_PURCHASE_SALES_LINK,
  SMOKE_PURCHASE_SHIPPING_RATES, SMOKE_PURCHASE_TERMS_URL,
  SMOKE_PURCHASE_COURSE_PRODUCT_ID, SMOKE_TENANT_ID, SMOKE_TENANT_MEMBER_EMAIL, SMOKE_TENANT_SLUG,
  purchaseSmokeCheckoutSchema, purchaseSmokeResultSchema, purchaseSmokeStartSchema, stripeModeFromKey,
  type AppError, type CheckoutSessionInput, type PurchaseSmokeCheckout, type PurchaseSmokeResult,
  type PurchaseSmokeScenario, type Result, type ShopManagementKey,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { Clock } from '../ports.js';
import type { PurchaseSmokeRepository, PurchaseSmokeTransaction, PurchaseSmokeWriteDeps } from '../purchase-smoke-ports.js';
import { getPaymentConfig, startCheckoutSession, validateCheckoutSelection, type CheckoutSelection } from './checkout.js';
import { validateTermsConsent } from './terms-consent.js';

export interface PurchaseSmokeDeps {
  purchaseSmoke: PurchaseSmokeRepository;
  purchaseSmokeTransaction: PurchaseSmokeTransaction;
  fixtureBaseUrl: string;
  clock: Clock;
}

const permitsFixture = (key: ShopManagementKey, now: string): boolean =>
  key.revokedAt === null && Date.parse(key.expiresAt) > Date.parse(now) && key.purpose === 'purchase-smoke' && key.tenantId === SMOKE_TENANT_ID && key.mode === 'direct' && key.scopes.length === 0;

const scenarioInput = (scenario: PurchaseSmokeScenario): CheckoutSessionInput => ({
  productId: scenario === 'digital-course' ? SMOKE_PURCHASE_COURSE_PRODUCT_ID : SMOKE_PURCHASE_PRODUCT.id,
  ...(scenario === 'bundle-locker' ? { salesLinkId: SMOKE_PURCHASE_SALES_LINK.id } : {
    priceId: scenario === 'digital-course' ? `price-${SMOKE_PURCHASE_COURSE_PRODUCT_ID}` : SMOKE_PURCHASE_PRODUCT.priceId,
  }),
  email: SMOKE_TENANT_MEMBER_EMAIL,
  language: 'en',
  termsAccepted: true,
  ...(scenario === 'digital-course' ? {} : {
    shipping: {
      rateId: scenario === 'parcel-courier' ? SMOKE_PURCHASE_SHIPPING_RATES[1].id : SMOKE_PURCHASE_SHIPPING_RATES[0].id,
      phone: PURCHASE_SMOKE_PHONE,
      ...(scenario === 'parcel-courier' ? {} : { pickupPoint: { provider: 'inpost', code: PURCHASE_SMOKE_LOCKER_CODE } }),
    },
  }),
});

const fixtureSelectionMatches = (selection: CheckoutSelection, scenario: PurchaseSmokeScenario): boolean => {
  const expectedIds = scenario === 'bundle-locker' ? [...SMOKE_PURCHASE_SALES_LINK.productIds]
    : [scenario === 'digital-course' ? SMOKE_PURCHASE_COURSE_PRODUCT_ID : SMOKE_PURCHASE_PRODUCT.id];
  const products = selection.products ?? [selection.product];
  const prices = selection.productPrices ?? (selection.price === null ? [] : [selection.price]);
  return products.length === expectedIds.length && prices.length === expectedIds.length
    && products.every((product, index) => product.id === expectedIds[index]
      && product.tenantId === SMOKE_TENANT_ID && product.published && product.vatRate === 23
      && product.currency === 'PLN'
      && product.type === (product.id === SMOKE_PURCHASE_PRODUCT.id ? 'physical' : 'course')
      && (product.id !== SMOKE_PURCHASE_PRODUCT.id || product.deliveryMethod === 'shipping')
      && (product.id !== SMOKE_PURCHASE_COURSE_PRODUCT_ID || (product.accessItems.length === 1
        && product.accessItems[0]?.level === 'course' && product.accessItems[0].courseId === SMOKE_PURCHASE_COURSE_ID))
      && (product.checkoutConsentDefinitionIds?.length ?? 0) === 0)
    && prices.every((price, index) => price.productId === expectedIds[index]
      && price.id === `price-${price.productId}` && price.tenantId === SMOKE_TENANT_ID
      && price.kind === 'one_time' && price.active && price.currency === 'PLN'
      && price.amountCents === (price.productId === SMOKE_PURCHASE_PRODUCT.id ? SMOKE_PURCHASE_PRODUCT.priceCents : 9900));
};

const startLocked = async (
  keyId: string,
  input: { runId: string; scenario: PurchaseSmokeScenario },
  baseUrl: string,
  deps: PurchaseSmokeWriteDeps,
): Promise<Result<PurchaseSmokeCheckout, AppError>> => {
  const current = (await deps.shopManagementKeys.listByTenant(SMOKE_TENANT_ID)).find((candidate) => candidate.id === keyId);
  if (current === undefined || !permitsFixture(current, deps.clock.nowIso())) return err(forbidden('Purchase smoke key is no longer active'));
  const tenant = await deps.tenants.findById(SMOKE_TENANT_ID);
  if (tenant === null || tenant.slug !== SMOKE_TENANT_SLUG) return err(validation('Purchase fixture workspace is unavailable'));
  const liveSlots = await Promise.all((['stripe.restrictedKey', 'stripe.webhookSecret', 'stripe.webhookEndpointId'] as const).map((name) => deps.tenantSecrets.findByKey(SMOKE_TENANT_ID, name)));
  if (liveSlots.some((value) => value !== null)) return err(forbidden('Purchase smoke requires an empty live payment slot'));
  for (const name of ['stripe.restrictedKey', 'stripe.webhookSecret', 'stripe.webhookEndpointId'] as const) {
    const effective = await deps.secretResolver.resolve(SMOKE_TENANT_ID, name);
    if (effective.ok || effective.error.code !== 'not_found') return err(forbidden('Purchase smoke requires an empty effective live payment slot'));
  }
  const testSource = await deps.paymentSource.read(SMOKE_TENANT_ID, 'test');
  if (testSource.source !== 'workspace') return err(forbidden('Purchase smoke requires workspace-owned test payments'));
  const storedTestKey = await deps.tenantSecrets.findByKey(SMOKE_TENANT_ID, 'stripe.testRestrictedKey');
  if (storedTestKey === null) return err(validation('Purchase smoke test payment credentials are unavailable'));
  const testKey = deps.secretCrypto.decrypt(storedTestKey);
  const testWebhook = await deps.secretResolver.resolve(SMOKE_TENANT_ID, 'stripe.testWebhookSecret');
  const testEndpoint = await deps.secretResolver.resolve(SMOKE_TENANT_ID, 'stripe.testWebhookEndpointId');
  if (!testKey.ok || stripeModeFromKey(testKey.value) !== 'test' || !testWebhook.ok || !testEndpoint.ok) {
    return err(validation('Purchase smoke test payment credentials are unavailable'));
  }
  const test = await getPaymentConfig(SMOKE_TENANT_ID, deps, 'test');
  if (!test.ok) return test;
  if (!test.value.stripeConfigured) return err(validation('Purchase smoke test payments are not configured'));
  const existing = await deps.purchaseSmoke.findRun(SMOKE_TENANT_ID, keyId, input);
  if (existing !== null) return ok({ ...existing, keyExpiresAt: current.expiresAt });
  const settings = await deps.tenants.findSettings(SMOKE_TENANT_ID);
  if (settings?.termsUrl !== SMOKE_PURCHASE_TERMS_URL || settings.privacyUrl !== SMOKE_PURCHASE_PRIVACY_URL
    || SMOKE_PURCHASE_SHIPPING_RATES.some((rate) => !settings.shippingRates?.some((candidate) =>
      candidate.id === rate.id && candidate.active && candidate.amountCents === rate.amountCents
      && candidate.freeFromCents === undefined && candidate.vatRatePercent === rate.vatRatePercent
      && candidate.carrier === rate.carrier && candidate.pickupPoint === rate.pickupPoint))) {
    return err(validation('Purchase fixture settings do not match'));
  }
  const member = await deps.members.findByEmail(SMOKE_TENANT_ID, SMOKE_TENANT_MEMBER_EMAIL);
  if (member?.id !== 'member-acme-smoke' || member.tenantId !== SMOKE_TENANT_ID || member.email !== SMOKE_TENANT_MEMBER_EMAIL || member.bannedAt !== null) {
    return err(validation('Synthetic smoke member is unavailable'));
  }
  if (input.scenario === 'digital-course' && await deps.purchaseSmoke.hasRetainingCourseOrder(SMOKE_TENANT_ID, member.id)) {
    return err(validation('leftover paid test order; reseed required'));
  }
  const checkoutInput = scenarioInput(input.scenario);
  const selection = await validateCheckoutSelection(SMOKE_TENANT_ID, checkoutInput, deps);
  if (!selection.ok) return err(validation('Purchase fixture products or prices do not match'));
  if (!fixtureSelectionMatches(selection.value, input.scenario)) return err(validation('Purchase fixture products or prices do not match'));
  if (input.scenario === 'digital-course') {
    for (const scenario of ['parcel-courier', 'parcel-locker', 'bundle-locker'] as const) {
      const fixture = await validateCheckoutSelection(SMOKE_TENANT_ID, scenarioInput(scenario), deps);
      if (!fixture.ok || !fixtureSelectionMatches(fixture.value, scenario)) return err(validation('Purchase fixture products or prices do not match'));
    }
  }
  const consent = await validateTermsConsent(SMOKE_TENANT_ID, true, deps.tenants, { requireLegalUrls: true });
  if (!consent.ok) return consent;
  const now = deps.clock.nowIso();
  const since = new Date(Math.floor(Date.parse(now) / 86_400_000) * 86_400_000).toISOString();
  const requiredSlots = input.scenario === 'digital-course' ? 4 : 1;
  if (await deps.purchaseSmoke.countSince(SMOKE_TENANT_ID, since) + requiredSlots > PURCHASE_SMOKE_DAILY_CHECKOUT_LIMIT) {
    return err(appError('rate_limited', 'Purchase smoke daily checkout limit reached'));
  }
  const testOrders = await deps.orders.list(SMOKE_TENANT_ID, { mode: 'test', page: 1, pageSize: 1 });
  if (testOrders.total + requiredSlots > 300) return err(appError('rate_limited', 'Purchase smoke test order cap reached; reseed the fixture before buying'));
  const reference = deps.ids.nextId();
  const captureId = deps.ids.nextId();
  await deps.checkoutConsentCaptures.create(SMOKE_TENANT_ID, {
    id: captureId, createdAt: now,
    capture: { termsAccepted: true, termsUrl: settings.termsUrl, privacyUrl: settings.privacyUrl,
      selectedDefinitionIds: [], attachedDefinitionIds: [], collectedAt: now,
      confirmationBaseUrl: `${baseUrl}/marketing/confirm` },
  });
  const checkout = await startCheckoutSession(tenant, baseUrl, { ...checkoutInput, clientReference: reference }, selection.value,
    { ...deps, payment: {
      ...deps.payment,
      createCheckoutSession: (request) => deps.payment.createCheckoutSession({ ...request, purchaseSmokeReference: reference }, { restrictedKey: testKey.value }),
      expireCheckoutSession: (request) => deps.payment.expireCheckoutSession(request, { restrictedKey: testKey.value }),
    } },
    captureId, { mode: 'test', memberId: member.id });
  if (!checkout.ok) return checkout;
  const parsed = purchaseSmokeCheckoutSchema.safeParse({ ...input, reference, sessionId: checkout.value.sessionId, url: checkout.value.url });
  if (!parsed.success) return err(validation('Provider returned an invalid test checkout'));
  await deps.purchaseSmoke.create(SMOKE_TENANT_ID, keyId, parsed.data, now);
  return ok({ ...parsed.data, keyExpiresAt: current.expiresAt });
};

const fixtureKeyId = (ctx: Ctx, tenantId: string): Result<string, AppError> => {
  const keyId = ctx.machineActor?.apiKeyId;
  return tenantId === SMOKE_TENANT_ID && keyId !== undefined
    ? ok(keyId)
    : err(forbidden('An exclusive fixture purchase key is required'));
};

export const startPurchaseSmokeCheckout = async (
  ctx: Ctx,
  input: unknown,
  deps: PurchaseSmokeDeps,
): Promise<Result<PurchaseSmokeCheckout, AppError>> => {
  const tenant = authorizeTenant(ctx, 'purchase-smoke:run');
  if (!tenant.ok) return tenant;
  const keyId = fixtureKeyId(ctx, tenant.value);
  if (!keyId.ok) return keyId;
  const parsed = purchaseSmokeStartSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid purchase smoke scenario', parsed.error.flatten()));
  return deps.purchaseSmokeTransaction.run(SMOKE_TENANT_ID, (transaction) => startLocked(keyId.value, parsed.data, deps.fixtureBaseUrl, transaction));
};

export const getPurchaseSmokeResult = async (
  ctx: Ctx,
  reference: string,
  deps: Pick<PurchaseSmokeDeps, 'purchaseSmoke' | 'clock'>,
): Promise<Result<PurchaseSmokeResult, AppError>> => {
  const tenant = authorizeTenant(ctx, 'purchase-smoke:run');
  if (!tenant.ok) return tenant;
  const keyId = fixtureKeyId(ctx, tenant.value);
  if (!keyId.ok) return keyId;
  const result = await deps.purchaseSmoke.result(SMOKE_TENANT_ID, keyId.value, reference);
  if (result === null || result.reference !== reference) return err(notFound('Purchase smoke checkout not found'));
  const { orderRecord: saved, courseGrant: grant, courseProduct, courseAccessOrderId, accessRetainingOrders, ...checkoutResult } = result;
  const fixtureIds = [SMOKE_PURCHASE_COURSE_PRODUCT_ID, SMOKE_PURCHASE_PRODUCT.id, ...SMOKE_PURCHASE_SHIPPING_RATES.map((rate) => `shipping:${rate.id}`)];
  if (saved !== null && (saved.tenantId !== SMOKE_TENANT_ID || saved.mode !== 'test'
    || saved.clientReference !== result.reference || saved.providerObjectIds['checkoutSession'] !== result.sessionId
    || saved.memberId !== 'member-acme-smoke' || ![SMOKE_PURCHASE_COURSE_PRODUCT_ID, SMOKE_PURCHASE_PRODUCT.id].some((id) => id === saved.productId)
    || saved.lines?.some((line) => !fixtureIds.includes(line.productId))
    || (saved.salesLinkId != null && saved.salesLinkId !== SMOKE_PURCHASE_SALES_LINK.id))) {
    return err(notFound('Purchase smoke checkout not found'));
  }
  const shipping = saved?.shipping;
  const expectedAddress = PURCHASE_SMOKE_BUYER_ADDRESS;
  const order = saved === null ? null : {
    mode: saved.mode, status: saved.status, amountCents: saved.amountCents, currency: saved.currency,
    salesLinkId: saved.salesLinkId ?? null,
    lines: (saved.lines ?? []).map((line) => ({
      productId: line.productId, productType: line.productType, quantity: line.quantity ?? 1,
      grossCents: line.grossCents, unitPriceCents: line.grossCents / (line.quantity ?? 1),
    })),
    shipping: shipping == null ? null : {
      kind: shipping.pickupPoint == null ? 'courier' : 'locker',
      pickupPoint: shipping.pickupPoint == null ? null : { code: shipping.pickupPoint.code },
      addressMatches: Object.entries(expectedAddress).every(([field, value]) => Object.entries(shipping.address).some(([key, stored]) => key === field && stored === value))
        && (shipping.address.line2 === null || shipping.address.line2 === ''),
      phoneMatches: shipping.phone === PURCHASE_SMOKE_PHONE,
    },
  };
  const now = deps.clock.nowIso();
  const courseBound = courseProduct?.tenantId === SMOKE_TENANT_ID && courseProduct.id === SMOKE_PURCHASE_COURSE_PRODUCT_ID
    && courseProduct.accessItems.length === 1 && courseProduct.accessItems[0]?.level === 'course'
    && courseProduct.accessItems[0].courseId === SMOKE_PURCHASE_COURSE_ID;
  const courseAccess = saved === null || result.scenario !== 'digital-course' ? null : {
    productId: SMOKE_PURCHASE_COURSE_PRODUCT_ID, courseId: SMOKE_PURCHASE_COURSE_ID,
    linkedToOrder: courseBound && courseAccessOrderId === saved.id && grant !== null
      && grant.tenantId === SMOKE_TENANT_ID && grant.mode === 'test' && grant.memberId === saved.memberId
      && grant.productId === SMOKE_PURCHASE_COURSE_PRODUCT_ID,
    active: courseBound && grant !== null && grant.startsAt <= now && (grant.expiresAt === null || grant.expiresAt > now),
    retainedByOtherOrder: accessRetainingOrders.some((candidate) => candidate.id !== saved.id
      && candidate.tenantId === SMOKE_TENANT_ID && candidate.mode === 'test' && candidate.memberId === saved.memberId
      && candidate.kind === 'one_time' && ACCESS_RETAINING_ORDER_STATUSES.includes(candidate.status)
      && (candidate.lines === undefined ? candidate.productId === SMOKE_PURCHASE_COURSE_PRODUCT_ID
        : candidate.lines.some((line) => line.productId === SMOKE_PURCHASE_COURSE_PRODUCT_ID && line.productType !== 'physical'))),
  };
  const projected = purchaseSmokeResultSchema.safeParse({ ...checkoutResult, order, courseAccess });
  return projected.success ? ok(projected.data) : err(appError('internal', 'Invalid purchase smoke result'));
};
