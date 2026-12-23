import { CHECKOUT_TERMS_ON_PAGE, CHECKOUT_TERMS_PARAM, attributionSchema, attributionToSearchParams, COUPON_CODE_MAX_LENGTH, type Attribution, type AppError, type CouponCheckoutBreakdown, type Result, type SupportedCurrency, err, normalizeCouponCode, notFound, ok, requiresWorkspaceCheckout, resolveCancelReturnUrl, resolveCheckoutBranding, validation, type Tenant } from '#core/domain/index.js';
import { workspaceReturnOrigins } from '../checkout-return-origins.js';
import { checkoutSessionExpiry, ensureCheckoutCouponPromotion, evaluateSelectionCoupon, prepareCouponCheckoutCapture, type CheckoutCouponDiscount } from './checkout-coupon.js';
import { buildCheckoutLines, withCheckoutLineDiscounts } from './checkout-lines.js';
import type { ValidatedCheckoutCoupon } from './coupon-checkout.js';
import { getPaymentConfig, validateCheckoutSelection, type CheckoutDeps, type CheckoutSelection } from './checkout.js';
import { cleanUpFailedCheckout, releaseCheckoutStock, reserveCheckoutStock, withCheckoutStockHold } from './stock.js';

type DirectSalesLinkCoupon =
  | { kind: 'none' | 'invalid' | 'together' }
  | ({ kind: 'applied' } & ValidatedCheckoutCoupon);

const resolveSelectionCoupon = async (
  tenantId: string,
  couponCode: string | undefined,
  selection: CheckoutSelection,
  amount: { totalCents: number; currency: string },
  deps: CheckoutDeps,
): Promise<Result<DirectSalesLinkCoupon, AppError>> => {
  if (couponCode === undefined || normalizeCouponCode(couponCode) === '') return ok({ kind: 'none' });
  const code = normalizeCouponCode(couponCode);
  if (code.length > COUPON_CODE_MAX_LENGTH) return ok({ kind: 'invalid' });
  const coupon = await deps.coupons?.findByCode(tenantId, code);
  if (coupon == null) return ok({ kind: 'invalid' });
  const evaluated = await evaluateSelectionCoupon(tenantId, {
    code, coupon, amountCents: amount.totalCents, currency: amount.currency,
  }, selection, deps);
  if (!evaluated.ok) return ok({ kind: 'invalid' });
  // A per-member limit needs the buyer e-mail, and a zero-total Stripe session cannot enforce the redemption limit.
  if (evaluated.value.kind === 'emailRequired' || evaluated.value.breakdown.finalCents === 0) return ok({ kind: 'together' });
  const { coupon: validCoupon, breakdown, lineDiscounts } = evaluated.value;
  return ok({ kind: 'applied', coupon: validCoupon, breakdown, ...(lineDiscounts === undefined ? {} : { lineDiscounts }) });
};

export const resolveDirectSalesLinkCoupon = async (
  tenantId: string,
  input: { slug: string; currency?: SupportedCurrency; couponCode?: string },
  deps: CheckoutDeps,
): Promise<Result<DirectSalesLinkCoupon, AppError>> => {
  if (input.couponCode === undefined || normalizeCouponCode(input.couponCode) === '') return ok({ kind: 'none' });
  const link = await deps.salesLinks?.findBySlug(tenantId, input.slug);
  const productId = link?.productIds[0];
  if (productId === undefined) return err(notFound('Sales link not found'));
  const selection = await validateCheckoutSelection(tenantId, { productId, salesLinkSlug: input.slug, ...(input.currency === undefined ? {} : { currency: input.currency }) }, deps, { shipping: 'ignore' });
  if (!selection.ok) return selection;
  const built = await buildCheckoutLines(tenantId, selection.value, deps);
  if (!built.ok) return built;
  return resolveSelectionCoupon(tenantId, input.couponCode, selection.value, built.value, deps);
};

export const createDirectSalesLinkCheckout = async (
  tenant: Tenant,
  tenantBaseUrl: string,
  input: {
    slug: string;
    currency?: SupportedCurrency;
    couponCode?: string;
    attribution?: Attribution;
    returnUrl?: string;
    termsAcceptanceMessage: (legal: { termsUrl: string; privacyUrl: string }, language: 'en' | 'pl') => string;
    couponDisclosureMessage: (breakdown: CouponCheckoutBreakdown, language: 'en' | 'pl') => string;
  },
  deps: CheckoutDeps & { logger: { warn(message: string): void; error(message: string): void } },
) => {
  const link = await deps.salesLinks?.findBySlug(tenant.id, input.slug);
  const productId = link?.productIds[0];
  if (link == null || productId === undefined) return err(notFound('Sales link not found'));
  const selection = await validateCheckoutSelection(tenant.id, { productId, salesLinkSlug: input.slug, ...(input.currency === undefined ? {} : { currency: input.currency }) }, deps, { shipping: 'ignore' });
  if (!selection.ok) return selection;
  if (selection.value.products?.some(requiresWorkspaceCheckout)) {
    return err(validation('This sales link requires the workspace checkout page'));
  }
  const settings = await deps.tenants?.findSettings(tenant.id);
  if (!settings?.termsUrl || !settings.privacyUrl) return err(validation('Configure terms and privacy URLs before starting checkout'));
  const { checkoutSnapshots, clock } = deps;
  if (checkoutSnapshots === undefined || deps.ids === undefined || clock === undefined) {
    return err(validation('Sales link checkout is not configured'));
  }
  const workspaceOrigins = input.returnUrl === undefined ? [] : await workspaceReturnOrigins(tenant.id, settings, deps);
  const mode = 'live';
  const configured = await getPaymentConfig(tenant.id, deps, mode);
  if (!configured.ok) return configured;
  if (!configured.value.stripeConfigured) return err(validation('Stripe is not configured for this tenant'));
  const built = await buildCheckoutLines(tenant.id, selection.value, deps);
  if (!built.ok) return built;
  const coupon = await resolveSelectionCoupon(tenant.id, input.couponCode, selection.value, built.value, deps);
  if (!coupon.ok) return coupon;
  const elements = configured.value.stripePublishableKey !== undefined && link.cancelReturnUrl == null && input.returnUrl === undefined &&
    (selection.value.products ?? [selection.value.product]).every((item) => item.type !== 'physical' && item.deliveryMethod !== 'shipping');
  if (coupon.value.kind === 'together' || elements) {
    const query = attributionToSearchParams(input.attribution);
    if (input.currency !== undefined) query.set('currency', input.currency);
    query.set('checkout', 'together');
    if (elements) query.set(CHECKOUT_TERMS_PARAM, CHECKOUT_TERMS_ON_PAGE);
    if (input.couponCode !== undefined) query.set('code', normalizeCouponCode(input.couponCode));
    const returnUrl = resolveCancelReturnUrl(link.cancelReturnUrl, input.returnUrl, workspaceOrigins);
    if (returnUrl !== undefined && returnUrl !== null) query.set('return', returnUrl);
    return ok({ url: `${tenantBaseUrl}/offer/${encodeURIComponent(input.slug)}?${query}` });
  }
  const language = settings.defaultLanguage ?? 'en';
  const legal = { termsUrl: settings.termsUrl, privacyUrl: settings.privacyUrl };
  const termsAcceptanceMessage = input.termsAcceptanceMessage(legal, language);
  if (termsAcceptanceMessage.length > 1200) return err(validation('Checkout terms acceptance text exceeds 1200 characters'));
  const disclosureMessage = coupon.value.kind === 'applied' ? input.couponDisclosureMessage(coupon.value.breakdown, language) : undefined;
  if (disclosureMessage !== undefined && disclosureMessage.length > 1200) return err(validation('Checkout coupon disclosure text exceeds 1200 characters'));
  const fields = attributionSchema.parse(input.attribution);
  const attribution = fields === undefined ? undefined : { ...fields, capturedAt: clock.nowIso() };
  const prepareCoupon = () => {
    if (coupon.value.kind !== 'applied') return ok(null);
    const capture = prepareCouponCheckoutCapture(tenant.id, { ...coupon.value, memberEmail: null }, selection.value, deps);
    if (!capture.ok) return capture;
    return ok({ ...coupon.value, capture: capture.value });
  };
  const preparedCoupon = prepareCoupon();
  if (!preparedCoupon.ok) {
    deps.logger.warn(`[direct-checkout] Coupon capture unavailable tenant=${tenant.id}: ${preparedCoupon.error.message}`);
    return preparedCoupon;
  }
  const checkoutSnapshotId = deps.ids.nextId();
  const checkoutBranding = resolveCheckoutBranding(settings, tenantBaseUrl);
  const checkoutPath = `${tenantBaseUrl}/offer/${encodeURIComponent(input.slug)}`;
  const checkoutQuery = `&salesLinkId=${encodeURIComponent(link.id)}${input.currency === undefined ? '' : `&currency=${encodeURIComponent(input.currency)}`}`;
  const couponQuery = coupon.value.kind === 'applied' ? `&code=${encodeURIComponent(normalizeCouponCode(input.couponCode ?? ''))}` : '';
  let cancelUrl = resolveCancelReturnUrl(link.cancelReturnUrl, input.returnUrl, workspaceOrigins) ?? `${checkoutPath}?status=cancelled${checkoutQuery}${couponQuery}`;
  if (fields !== undefined) {
    const attributedUrl = new URL(cancelUrl);
    attributionToSearchParams(fields).forEach((value, key) => attributedUrl.searchParams.set(key, value));
    cancelUrl = attributedUrl.toString();
  }
  const markProviderPending = () => checkoutSnapshots.create(tenant.id, {
    id: checkoutSnapshotId, tenantId: tenant.id, salesLinkId: link.id,
    attribution: attribution ?? null,
    lines: withCheckoutLineDiscounts(built.value.lines, coupon.value.kind === 'applied' ? coupon.value.lineDiscounts : undefined), currency: built.value.currency,
    mode, createdAt: clock.nowIso(),
  });
  let applied: (CheckoutCouponDiscount & { couponCheckoutSessionId: string }) | undefined;
  if (preparedCoupon.value !== null) {
    const promotion = await ensureCheckoutCouponPromotion(tenant.id, preparedCoupon.value, deps, {
      beforeProvider: markProviderPending,
    });
    if (!promotion.ok) {
      deps.logger.warn(`[direct-checkout] Coupon promotion unavailable tenant=${tenant.id}: ${promotion.error.message}`);
      return promotion;
    }
    applied = { ...promotion.value, couponCheckoutSessionId: await preparedCoupon.value.capture() };
  }
  const hold = await reserveCheckoutStock(tenant.id, { checkoutSnapshotId, products: selection.value.products ?? [selection.value.product], lines: built.value.lines }, deps);
  if (!hold.ok) return hold;
  const created = await withCheckoutStockHold(tenant.id, hold.value, deps, async () => {
    if (applied?.promotionCodeId === undefined) await markProviderPending();
    return deps.payment.createCheckoutSession({
      tenantId: tenant.id,
      mode,
      productId,
      productName: selection.value.product.title,
      salesLinkId: link.id,
      checkoutSnapshotId,
      ...(attribution === undefined ? {} : { attribution }),
      lines: built.value.lines,
      priceCents: built.value.totalCents,
      currency: built.value.currency,
      language,
      successUrl: `${checkoutPath}?status=success&purchase_kind=one_time${checkoutQuery}&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl,
      directCheckout: { ...legal, termsAcceptanceMessage, ...(disclosureMessage === undefined ? {} : { disclosureMessage }) },
      ...applied,
      ...(checkoutBranding === undefined ? {} : { checkoutBranding }),
      ...checkoutSessionExpiry(hold.value?.sessionExpiresAt, applied),
    });
  });
  if (!created.ok) return created;
  const { sessionId, url } = created.value;
  const abandonCreatedSession = async () => {
    let expired = false;
    try {
      const outcome = await deps.payment.expireCheckoutSession({ tenantId: tenant.id, sessionId, mode });
      if (!outcome.ok) deps.logger.error(`[direct-checkout] Could not expire session=${sessionId} error=${outcome.error.code}`);
      expired = outcome.ok;
    } catch {
      deps.logger.error(`[direct-checkout] Could not expire session=${sessionId}`);
    }
    if (expired) await cleanUpFailedCheckout([() => releaseCheckoutStock(tenant.id, hold.value, 'checkout_failed', deps)], deps.logger);
  };
  if (url === undefined) {
    await abandonCreatedSession();
    return err(validation('Hosted checkout URL is missing'));
  }
  try {
    if (applied !== undefined && deps.couponCheckoutSessions !== undefined) {
      await deps.couponCheckoutSessions.attachProviderSession(tenant.id, applied.couponCheckoutSessionId, sessionId);
    }
    await checkoutSnapshots.attachProviderSession(tenant.id, checkoutSnapshotId, sessionId);
  } catch (cause) {
    await abandonCreatedSession();
    throw cause;
  }
  return ok({ url });
};
