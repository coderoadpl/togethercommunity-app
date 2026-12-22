import {
  CART_LINES_PARAM,
  CHECKOUT_RETURN_PARAM,
  HOSTED_CART_PATH,
  SALES_LINK_VARIANT_PARAM,
  SINGLE_CHECKOUT_LINE_QUANTITY,
  formatCartLinesParam,
  formatSalesLinkVariantParam,
  appError,
  attributionSchema,
  attributionToSearchParams,
  checkoutSessionInputSchema,
  err,
  FREE_ORDER_DELIVERY_UNAVAILABLE,
  isStandalonePurchasable,
  normalizeCouponCode,
  notFound,
  ok,
  productLines,
  resolveCheckoutBranding,
  resolveSellableOneTimePrice,
  stripeKeyModeConflicts,
  stripePublishableKeyMode,
  stripeModeFromKey,
  validation,
  type AppError,
  type CheckoutCartInput,
  type CheckoutInlineRetireInput,
  type CheckoutSessionInput,
  type Coupon,
  type CouponCheckoutBreakdown,
  type Product,
  type ProductPrice,
  type Result,
  type StripeMode,
  type Tenant,
} from '#core/domain/index.js';

import type {
  Clock,
  CouponCheckoutSessionRepository,
  CouponRedemptionRepository,
  CouponRepository,
  IdGenerator,
  PaymentProvider,
  PaymentSource,
  PaymentSourceReader,
  OrderRepository,
  ProductPriceRepository,
  ProductPriceHistoryRepository,
  ProductRepository,
  SalesLinkRepository,
  SecretCrypto,
  StripeTermsCollection,
  TenantSecretRepository,
  TenantRepository,
} from '../ports.js';
import type { CheckoutSnapshotRepository } from '../checkout-snapshot-ports.js';
import type { CheckoutInlineAttemptRepository } from '../checkout-inline-attempt-ports.js';
import type { FurgonetkaCheckoutDirectory } from '../furgonetka-ports.js';
import type { PickupPointDirectory } from '../pickup-point-ports.js';
import { resolveCheckoutInvoiceRequest } from '../checkout-consent-capture.js';
import type { StockRepository } from '../stock-ports.js';
import {
  attemptSessionExpiresAt,
  claimInlineAttempt,
  closeInlineAttempt,
  INLINE_ATTEMPT_REPLACED,
  recordInlineSession,
  retireInlineCheckout,
  type InlineAttemptClaim,
  type InlineCredentialLookup,
  type InlineSessionCredential,
} from './checkout-inline-attempt.js';
import { checkoutSessionExpiry, ensureCheckoutCouponPromotion, prepareCouponCheckoutCapture, validateSelectionCoupon, type CheckoutCouponDiscount } from './checkout-coupon.js';
import { checkCheckoutHandoff, checkSelectedShippingCoupon, validatedShippingCouponId, resolveCheckoutReturnAddresses, resolveSalesLinkPrices, salesLinkVariantEligible, selectSalesLinkVariants, withCheckoutPersonalizations, withCheckoutShipping, type CheckoutSelection } from './checkout-selection.js';
import { buildCheckoutLines, captureCheckoutSelection, paymentLines } from './checkout-lines.js';
import { memoizedPaymentSource, organizationCheckoutReady } from './payment-source.js';
import { cleanUpFailedCheckout, ensureProductsInStock, releaseCheckoutStock, reserveCheckoutStock, withCheckoutStockHold, type CheckoutStockDeps } from './stock.js';

export interface CheckoutDeps {
  stripeElementsEnabled?: boolean;
  salesLinks?: SalesLinkRepository;
  checkoutSnapshots?: CheckoutSnapshotRepository;
  checkoutInlineAttempts?: CheckoutInlineAttemptRepository;
  tenants?: TenantRepository;
  products: ProductRepository;
  prices: ProductPriceRepository;
  tenantSecrets: TenantSecretRepository;
  paymentSource: PaymentSourceReader;
  payment: PaymentProvider;
  orders?: OrderRepository;
  coupons?: CouponRepository;
  couponRedemptions?: CouponRedemptionRepository;
  couponCheckoutSessions?: CouponCheckoutSessionRepository;
  priceHistory?: ProductPriceHistoryRepository;
  secretCrypto?: SecretCrypto;
  ids?: IdGenerator;
  clock?: Clock;
  stock?: StockRepository;
  logger?: CheckoutStockDeps['logger'];
  furgonetkaCheckout?: FurgonetkaCheckoutDirectory;
  pickupPoints?: PickupPointDirectory;
}

export type { CheckoutSelection } from './checkout-selection.js';

const TERMS_REQUIRED_MESSAGE = 'Accepting the terms and privacy policy is required';

const STRIPE_NOT_CONFIGURED_MESSAGE = 'Stripe is not configured for this tenant';

type WorkspacePaymentConfigDeps = Pick<CheckoutDeps, 'tenantSecrets' | 'secretCrypto' | 'stripeElementsEnabled'>;

const workspaceCredential = (tenantId: string, deps: WorkspacePaymentConfigDeps, mode: StripeMode) =>
  deps.tenantSecrets.findByKey(tenantId, mode === 'test' ? 'stripe.testRestrictedKey' : 'stripe.restrictedKey');

const workspacePaymentsConfigured = async (tenantId: string, deps: WorkspacePaymentConfigDeps, mode: StripeMode): Promise<boolean> => {
  const [key, webhookSecret] = await Promise.all([
    workspaceCredential(tenantId, deps, mode),
    deps.tenantSecrets.findByKey(tenantId, mode === 'test' ? 'stripe.testWebhookSecret' : 'stripe.webhookSecret'),
  ]);
  if (key === null || webhookSecret === null) return false;
  if (deps.secretCrypto === undefined) return true;
  const decryptedKey = deps.secretCrypto.decrypt(key);
  return decryptedKey.ok && deps.secretCrypto.decrypt(webhookSecret).ok && !stripeKeyModeConflicts(decryptedKey.value, mode);
};

const paymentsConfigured = (tenantId: string, source: PaymentSource, deps: WorkspacePaymentConfigDeps, mode: StripeMode): Promise<boolean> =>
  source.source === 'organization' ? Promise.resolve(organizationCheckoutReady(source, mode)) : workspacePaymentsConfigured(tenantId, deps, mode);

const workspaceElementsKeys = async (tenantId: string, deps: WorkspacePaymentConfigDeps, mode: StripeMode) => {
  if (!deps.stripeElementsEnabled || deps.secretCrypto === undefined) return null;
  const [credential, stored] = await Promise.all([
    workspaceCredential(tenantId, deps, mode),
    deps.tenantSecrets.findByKey(tenantId, mode === 'test' ? 'stripe.testPublishableKey' : 'stripe.publishableKey'),
  ]);
  if (credential?.tenantId !== tenantId || stored?.tenantId !== tenantId) return null;
  const pair = deps.secretCrypto.decrypt(stored);
  const restricted = deps.secretCrypto.decrypt(credential);
  const binding = `${credential.authTag}:`;
  if (!pair.ok || !pair.value.startsWith(binding) || !restricted.ok || stripeModeFromKey(restricted.value) !== mode) return null;
  const publishableKey = pair.value.slice(binding.length);
  return stripePublishableKeyMode(publishableKey) === mode
    ? { publishableKey, restrictedKey: restricted.value, keyVersion: storedKeyVersion(credential) }
    : null;
};

const storedKeyVersion = (credential: { id: string; updatedAt: string }) => `${credential.id}:${credential.updatedAt}`;

const workspaceInlineCredential = (tenantId: string, deps: WorkspacePaymentConfigDeps): InlineCredentialLookup => async (mode) => {
  const credential = await workspaceCredential(tenantId, deps, mode);
  if (credential?.tenantId !== tenantId || deps.secretCrypto === undefined) return null;
  const restricted = deps.secretCrypto.decrypt(credential);
  return restricted.ok && stripeModeFromKey(restricted.value) === mode
    ? { restrictedKey: restricted.value, keyVersion: storedKeyVersion(credential) }
    : null;
};

const INLINE_ATTEMPT_UNAVAILABLE = 'This checkout can no longer continue here; reload the page';

interface BoundCheckoutAttempt {
  claim: InlineAttemptClaim;
  credential: InlineSessionCredential;
  inline: boolean;
}

const bindCheckoutAttempt = async (
  tenantId: string,
  attemptId: string | undefined,
  binding: { mode: StripeMode; source: PaymentSource; inlineCredential: InlineSessionCredential | null; credentialFor: InlineCredentialLookup },
  deps: CheckoutDeps,
): Promise<Result<BoundCheckoutAttempt | null, AppError>> => {
  if (attemptId === undefined) return ok(null);
  const { mode, source, inlineCredential, credentialFor } = binding;
  const credential = inlineCredential ?? (source.source === 'workspace' ? await credentialFor(mode) : null);
  if (credential === null) return err(appError('conflict', INLINE_ATTEMPT_UNAVAILABLE));
  const claim = await claimInlineAttempt(tenantId, attemptId, { mode, credential }, credentialFor, deps);
  return claim.ok ? ok({ claim: claim.value, credential, inline: inlineCredential !== null }) : claim;
};

export const retireCheckoutInlineAttempt = (
  tenantId: string,
  input: CheckoutInlineRetireInput,
  deps: WorkspacePaymentConfigDeps & Pick<CheckoutDeps, 'checkoutInlineAttempts' | 'payment' | 'clock'>,
) => retireInlineCheckout(tenantId, input, workspaceInlineCredential(tenantId, deps), deps);

export const getPaymentConfig = async (
  tenantId: string,
  deps: WorkspacePaymentConfigDeps & Pick<CheckoutDeps, 'paymentSource'>,
  mode: StripeMode = 'live',
): Promise<Result<{ stripeConfigured: boolean; stripePublishableKey?: string }, AppError>> => {
  const source = await deps.paymentSource.read(tenantId, mode);
  const stripeConfigured = await paymentsConfigured(tenantId, source, deps, mode);
  const keys = !stripeConfigured || source.source === 'organization' ? null : await workspaceElementsKeys(tenantId, deps, mode);
  return ok({
    stripeConfigured,
    ...(keys === null ? {} : { stripePublishableKey: keys.publishableKey }),
  });
};

// A workspace without Stripe still completes free orders, so only an inherited configuration is refused ahead of the free-order and coupon branches.
const inheritedPaymentsRefusal = (source: PaymentSource, mode: StripeMode): AppError | null =>
  source.source === 'organization' && !organizationCheckoutReady(source, mode) ? validation(STRIPE_NOT_CONFIGURED_MESSAGE) : null;

export const checkoutPaymentSource = async (
  tenantId: string,
  mode: StripeMode,
  deps: Pick<CheckoutDeps, 'paymentSource'>,
): Promise<Result<PaymentSourceReader, AppError>> => {
  const paymentSource = memoizedPaymentSource(deps.paymentSource);
  const refusal = inheritedPaymentsRefusal(await paymentSource.read(tenantId, mode), mode);
  return refusal === null ? ok(paymentSource) : err(refusal);
};

export const testCheckoutRejection = (
  input: Pick<CheckoutSessionInput, 'couponCode'>,
  selection: CheckoutSelection,
): AppError | null =>
  input.couponCode !== undefined ||
  (selection.productPrices?.reduce((total, price) => total + price.amountCents, 0) ?? selection.price?.amountCents ?? selection.product.priceCents) === 0
    ? validation('Test checkout requires a paid price without a coupon')
    : null;

const selectCheckoutProducts = async (
  tenantId: string,
  input: Pick<CheckoutSessionInput, 'productId' | 'priceId' | 'currency' | 'salesLinkId' | 'salesLinkSlug' | 'variantSelections'>,
  deps: Pick<CheckoutDeps, 'products' | 'prices' | 'salesLinks' | 'clock' | 'stock' | 'tenants'>,
): Promise<Result<CheckoutSelection, AppError>> => {
  const selections = input.variantSelections ?? [];
  if (selections.length > 0 && input.salesLinkId === undefined && input.salesLinkSlug === undefined) return err(validation('Invalid sales link selection'));
  if (input.salesLinkId !== undefined || input.salesLinkSlug !== undefined) {
    if (input.salesLinkId !== undefined && input.salesLinkSlug !== undefined) return err(validation('Invalid sales link selection'));
    const link = input.salesLinkSlug === undefined
      ? await deps.salesLinks?.findById(tenantId, input.salesLinkId ?? '')
      : await deps.salesLinks?.findBySlug(tenantId, input.salesLinkSlug);
    const now = deps.clock?.nowIso();
    if (link == null || !link.active || now === undefined ||
      (link.validFrom !== null && link.validFrom > now) || (link.validTo !== null && link.validTo <= now)) {
      return err(notFound('Sales link not found'));
    }
    if (input.priceId !== undefined || link.productIds[0] !== input.productId) return err(validation('Invalid sales link selection'));
    const bases: Product[] = [];
    for (const productId of link.productIds) {
      const item = await deps.products.findById(tenantId, productId);
      if (item === null || !item.published) return err(notFound('Sales link not found'));
      if (item.type === 'membership') return err(validation('Subscriptions cannot be included in a sales link'));
      bases.push(item);
    }
    const candidates: Product[] = [];
    for (const selection of selections) {
      const candidate = await deps.products.findById(tenantId, selection.variantProductId);
      if (candidate === null) return err(validation('Invalid sales link selection'));
      candidates.push(candidate);
    }
    const activePrices = await deps.prices.listActiveByProducts(tenantId, [...new Set([...link.productIds, ...candidates.map((product) => product.id)])]);
    const basePrices = resolveSalesLinkPrices(bases, activePrices, input.currency);
    if (!basePrices.ok) return basePrices;
    const settings = selections.length === 0 ? null : await deps.tenants?.findSettings(tenantId) ?? null;
    const selected = selectSalesLinkVariants(bases, selections, (base, id) => candidates.find((candidate) =>
      candidate.id === id && salesLinkVariantEligible(base, candidate, activePrices, basePrices.value[0]?.currency ?? '', settings)), true);
    if (!selected.ok) return selected;
    const products = selected.value;
    const resolvedPrices = resolveSalesLinkPrices(products, activePrices, input.currency ?? basePrices.value[0]?.currency);
    if (!resolvedPrices.ok) return resolvedPrices;
    const product = products[0];
    if (product === undefined) return err(notFound('Sales link not found'));
    const inStock = await ensureProductsInStock(tenantId, products.map((item) => ({ product: item, quantity: SINGLE_CHECKOUT_LINE_QUANTITY })), deps);
    if (!inStock.ok) return inStock;
    return ok({ product, price: null, products, productPrices: resolvedPrices.value, salesLinkId: link.id, salesLinkSlug: link.slug, variantSelections: selections.filter((selection) => selection.productId !== selection.variantProductId) });
  }
  const product = await deps.products.findById(tenantId, input.productId);
  if (!product || !isStandalonePurchasable(product)) {
    return err(notFound(`No published product "${input.productId}" in this tenant`));
  }

  let price: ProductPrice | null = null;
  if (input.priceId !== undefined) {
    price = await deps.prices.findById(tenantId, input.priceId);
    if (!price || price.productId !== product.id || !price.active || price.imported === true || (price.interval !== null && price.interval !== 'month' && price.interval !== 'year')) {
      return err(notFound(`No active price "${input.priceId}" for this product`));
    }
    if (input.currency !== undefined && price.currency !== input.currency) {
      return err(validation(`Price "${input.priceId}" uses ${price.currency}, but ${input.currency} was requested`));
    }
  } else if (input.currency !== undefined) {
    const activePrices = (await deps.prices.listActiveByProducts(tenantId, [product.id])).filter((price) => price.productId === product.id);
    const resolution = resolveSellableOneTimePrice(activePrices, input.currency, product.currency);
    if (resolution.kind === 'selected') price = resolution.price;
    else if (resolution.kind === 'currency_unavailable' || (resolution.kind === 'missing' && input.currency !== product.currency)) {
      return err(validation(`No active one-time price for "${product.title}" in ${input.currency}`));
    } else if (resolution.kind === 'ambiguous') {
      return err(validation('Product requires an explicit active one-time price'));
    }
  }

  if ((product.type === 'physical' || product.deliveryMethod === 'shipping') && price?.kind === 'recurring') {
    return err(validation('Physical products require a one-time price'));
  }
  if (product.type === 'membership' && price?.kind !== 'recurring') {
    return err(validation('Membership products require a recurring price'));
  }
  const inStock = await ensureProductsInStock(tenantId, [{ product, quantity: SINGLE_CHECKOUT_LINE_QUANTITY }], deps);
  if (!inStock.ok) return inStock;

  return ok({ product, price });
};

export const validateCheckoutSelection = async (
  tenantId: string,
  input: Pick<CheckoutSessionInput, 'productId' | 'priceId' | 'currency' | 'salesLinkId' | 'salesLinkSlug' | 'variantSelections' | 'shipping' | 'returnUrl' | 'cancelUrl' | 'personalizations' | 'couponCode' | 'email'>,
  deps: Pick<CheckoutDeps, 'products' | 'prices' | 'salesLinks' | 'clock' | 'tenants' | 'pickupPoints' | 'furgonetkaCheckout' | 'coupons' | 'couponRedemptions' | 'priceHistory'>,
  options: { shipping: 'resolve' | 'ignore'; mode?: 'live' | 'test'; coupons?: 'apply' } = { shipping: 'resolve' },
): Promise<Result<CheckoutSelection, AppError>> => {
  const returns = await resolveCheckoutReturnAddresses(tenantId, input, deps);
  if (!returns.ok) return returns;
  const selection = await selectCheckoutProducts(tenantId, input, deps);
  if (!selection.ok) return selection;
  const personalized = withCheckoutPersonalizations(selection.value, input.personalizations, deps.clock);
  if (!personalized.ok) return personalized;
  const withReturns = { ...personalized.value, ...returns.value };
  return options.shipping === 'ignore' ? ok(withReturns) : withCheckoutShipping(tenantId, withReturns, input.shipping, deps, options.mode, input, options.coupons === 'apply' ? 'live' : options.mode);
};

export const priceShippedCheckout = async (
  tenantId: string,
  input: Pick<CheckoutSessionInput, 'couponCode' | 'email'>,
  selection: CheckoutSelection,
  deps: CheckoutDeps,
): Promise<Result<{ selection: CheckoutSelection; coupon?: Awaited<ReturnType<typeof validateSelectionCoupon>> }, AppError>> => {
  const { shipping } = selection;
  if (shipping === undefined || shipping.amountCents > 0 || selection.price?.kind === 'recurring') return ok({ selection });
  const built = await buildCheckoutLines(tenantId, selection, deps);
  if (!built.ok) return built;
  const { totalCents, currency } = built.value;
  if (totalCents === 0) return err(validation(FREE_ORDER_DELIVERY_UNAVAILABLE));
  if (input.couponCode === undefined) return ok({ selection });
  const coupon = await validateSelectionCoupon(tenantId, {
    code: input.couponCode,
    ...(input.email === undefined ? {} : { email: input.email }),
    amountCents: totalCents, currency,
  }, selection, deps);
  if (!coupon.ok || coupon.value.breakdown.finalCents > 0) return ok({ selection, coupon });
  if (shipping.baseAmountCents === undefined) return err(validation(FREE_ORDER_DELIVERY_UNAVAILABLE));
  return ok({ selection: { ...selection, shipping: { ...shipping, amountCents: shipping.baseAmountCents } }, coupon });
};

export const startCheckoutSession = async (
  tenant: Tenant,
  tenantBaseUrl: string,
  input: CheckoutSessionInput | CheckoutCartInput,
  initialSelection: CheckoutSelection,
  deps: CheckoutDeps,
  checkoutConsentCaptureId?: string,
  testSession?: { mode: 'test'; memberId: string },
  stripeTerms?: StripeTermsCollection,
): Promise<Result<{
  url?: string;
  clientSecret?: string;
  inlineGeneration?: number;
  sessionId?: string;
  coupon?: CouponCheckoutBreakdown;
  couponCheckoutSessionId?: string;
  checkoutSnapshotId?: string;
  free: boolean;
}, AppError>> => {
  const invoiceRequest = resolveCheckoutInvoiceRequest(input);
  if (!invoiceRequest.ok) return invoiceRequest;
  const mode = testSession?.mode ?? 'live';
  if (input.expectedMode !== undefined && input.expectedMode !== mode) return err(validation('Checkout mode changed'));
  const paymentSource = await deps.paymentSource.read(tenant.id, mode);
  const inheritedRefusal = inheritedPaymentsRefusal(paymentSource, mode);
  if (inheritedRefusal !== null) return err(inheritedRefusal);
  if (initialSelection.shipping?.carrier === 'furgonetka' && initialSelection.furgonetkaMode !== mode) {
    return err(validation('Resolve the Furgonetka delivery option for the checkout mode'));
  }
  const fields = attributionSchema.parse(input.attribution);
  if (fields !== undefined && deps.clock === undefined) return err(validation('Checkout clock is not configured'));
  const attribution = fields === undefined || deps.clock === undefined ? undefined : { ...fields, capturedAt: deps.clock.nowIso() };
  const shippingCouponId = initialSelection.shipping === undefined ? undefined : await validatedShippingCouponId(tenant.id, initialSelection, input, deps, mode);
  const shippingAvailability = await checkSelectedShippingCoupon(tenant.id, initialSelection, deps, shippingCouponId);
  if (!shippingAvailability.ok) return shippingAvailability;
  const priced = await priceShippedCheckout(tenant.id, input, initialSelection, deps);
  if (!priced.ok) return priced;
  const { selection, coupon: pricedShippingCoupon } = priced.value;
  const { product, price, shipping } = selection;
  if (mode === 'test') {
    const rejected = testCheckoutRejection(input, selection);
    if (rejected !== null) return err(rejected);
  }
  let validatedCoupon: Awaited<ReturnType<typeof validateSelectionCoupon>> | undefined;
  if (input.couponCode !== undefined) {
    if (deps.coupons === undefined || deps.couponRedemptions === undefined || deps.couponCheckoutSessions === undefined ||
      deps.priceHistory === undefined || deps.ids === undefined || deps.clock === undefined) {
      return err(validation('Coupon checkout is not configured'));
    }
    const built = await buildCheckoutLines(tenant.id, selection, deps);
    if (!built.ok) return built;
    validatedCoupon = pricedShippingCoupon ?? await validateSelectionCoupon(tenant.id, {
      code: input.couponCode,
      ...(input.email === undefined ? {} : { email: input.email }),
      amountCents: built.value.totalCents, currency: built.value.currency,
    }, selection, deps);
    if (!validatedCoupon.ok) return validatedCoupon;
    const shippingAvailability = await checkSelectedShippingCoupon(tenant.id, selection, deps, validatedCoupon.value.breakdown.couponId);
    if (!shippingAvailability.ok) return shippingAvailability;
  }
  const captured = await captureCheckoutSelection(tenant.id, selection, deps, attribution, input.clientReference,
    validatedCoupon?.ok === true ? validatedCoupon.value.lineDiscounts : undefined);
  if (!captured.ok) return captured;
  const { totalCents, currency, lines, checkoutSnapshotId } = captured.value;
  const shippingCents = captured.value.shippingCents ?? 0;
  const invoiceRequested = invoiceRequest.value;
  if (testSession !== undefined && (deps.orders === undefined || deps.ids === undefined || deps.clock === undefined)) {
    return err(validation('Test checkout is not configured'));
  }
  const checkoutPath = selection.cartLines !== undefined ? `${tenantBaseUrl}${HOSTED_CART_PATH}`
    : selection.salesLinkSlug === undefined ? `${tenantBaseUrl}/checkout/${encodeURIComponent(product.id)}` : `${tenantBaseUrl}/offer/${encodeURIComponent(selection.salesLinkSlug)}`;
  const cartQuery = selection.cartLines === undefined ? '' : `&${CART_LINES_PARAM}=${encodeURIComponent(formatCartLinesParam(selection.cartLines))}`;
  const checkoutQuery = `${selection.salesLinkId === undefined ? '' : `&salesLinkId=${encodeURIComponent(selection.salesLinkId)}`}${input.currency === undefined ? '' : `&currency=${encodeURIComponent(input.currency)}`}`;
  const campaignQuery = attributionToSearchParams(fields).toString();
  const variantQuery = new URLSearchParams((selection.variantSelections ?? []).map((item) => [SALES_LINK_VARIANT_PARAM, formatSalesLinkVariantParam(item)])).toString();
  const returnQuery = selection.returnUrl === undefined || selection.salesLinkId !== undefined
    ? '' : `&${CHECKOUT_RETURN_PARAM}=${encodeURIComponent(selection.returnUrl)}`;
  const purchaseKind = price?.kind === 'recurring' ? 'subscription' : 'one_time';
  const reserveStock = () => mode === 'test' ? Promise.resolve(ok(null)) : reserveCheckoutStock(tenant.id, { checkoutSnapshotId, products: selection.products ?? [product], lines }, deps);
  const markProviderPending = async (): Promise<void> => {
    if (checkoutSnapshotId !== undefined) await deps.checkoutSnapshots?.markProviderPending(tenant.id, checkoutSnapshotId, mode);
  };
  const attemptCredential = workspaceInlineCredential(tenant.id, deps);
  const closeAttempt = () => input.inlineAttemptId === undefined
    ? Promise.resolve(ok(null))
    : closeInlineAttempt(tenant.id, input.inlineAttemptId, attemptCredential, deps);
  let pendingCoupon: { coupon: Coupon; breakdown: CouponCheckoutBreakdown; capture: () => Promise<string> } | undefined;
  if (validatedCoupon?.ok === true) {
    const validated = validatedCoupon;
    const freeCoupon = validated.value.breakdown.finalCents === 0 && shippingCents === 0 && price?.kind !== 'recurring';
    if (input.email === undefined && (stripeTerms === undefined || freeCoupon)) return err(validation('An email is required to use a coupon'));
    if (freeCoupon && stripeTerms !== undefined && input.termsAccepted !== true) return err(validation(TERMS_REQUIRED_MESSAGE));
    if (!freeCoupon && !await paymentsConfigured(tenant.id, paymentSource, deps, mode)) return err(validation(STRIPE_NOT_CONFIGURED_MESSAGE));
    const captureCoupon = prepareCouponCheckoutCapture(tenant.id, { ...validated.value, memberEmail: input.email ?? null }, selection, deps);
    if (!captureCoupon.ok) return captureCoupon;
    if (freeCoupon) {
      const closed = await closeAttempt();
      if (!closed.ok) return closed;
      const checkoutSessionId = await captureCoupon.value();
      if (shipping !== undefined) return err(validation(FREE_ORDER_DELIVERY_UNAVAILABLE));
      const freeHold = await reserveStock();
      if (!freeHold.ok) return freeHold;
      return ok({
        url: `${checkoutPath}?status=success&purchase_kind=${purchaseKind}`,
        coupon: validated.value.breakdown,
        couponCheckoutSessionId: checkoutSessionId,
        ...(checkoutSnapshotId === undefined ? {} : { checkoutSnapshotId }),
        free: true,
      });
    }
    pendingCoupon = { ...validated.value, capture: captureCoupon.value };
  }
  if (totalCents === 0 && shippingCents === 0 && price?.kind !== 'recurring') {
    if (shipping !== undefined) return err(validation(FREE_ORDER_DELIVERY_UNAVAILABLE));
    if (input.email === undefined) return err(validation('An email is required for free checkout'));
    if (stripeTerms !== undefined && input.termsAccepted !== true) return err(validation(TERMS_REQUIRED_MESSAGE));
    const closed = await closeAttempt();
    if (!closed.ok) return closed;
    const freeHold = await reserveStock();
    if (!freeHold.ok) return freeHold;
    return ok({ url: `${checkoutPath}?status=success&purchase_kind=${purchaseKind}`, free: true, ...(checkoutSnapshotId === undefined ? {} : { checkoutSnapshotId }) });
  }
  if (input.couponCode === undefined) {
    if (!await paymentsConfigured(tenant.id, paymentSource, deps, mode)) return err(validation(STRIPE_NOT_CONFIGURED_MESSAGE));
  }
  const keys = input.inline === true && input.expectedMode === mode && paymentSource.source === 'workspace' && shipping === undefined && stripeTerms === undefined &&
    input.inlinePublishableKey !== undefined && input.inlineAttemptId !== undefined && deps.checkoutInlineAttempts !== undefined && deps.clock !== undefined &&
    checkoutSessionInputSchema.shape.email.unwrap().safeParse(input.email).success &&
    (selection.products ?? [product]).every((item) => item.type !== 'physical' && item.deliveryMethod !== 'shipping')
    ? await workspaceElementsKeys(tenant.id, deps, mode) : null;
  if (stripeTerms !== undefined && stripeTerms.termsAcceptanceMessage.length > 1200) {
    return err(validation('Checkout terms acceptance text exceeds 1200 characters'));
  }
  let applied: { breakdown: CouponCheckoutBreakdown; discount: CheckoutCouponDiscount; checkoutSessionId: string } | undefined;
  if (pendingCoupon !== undefined && shipping === undefined) {
    const checkoutSessionId = await pendingCoupon.capture();
    const promotion = await ensureCheckoutCouponPromotion(tenant.id, pendingCoupon, deps, { beforeProvider: markProviderPending });
    if (!promotion.ok) return promotion;
    applied = { breakdown: pendingCoupon.breakdown, discount: promotion.value, checkoutSessionId };
  }
  const tenantSettings = await deps.tenants?.findSettings(tenant.id);
  const checkoutBranding = tenantSettings == null ? undefined : resolveCheckoutBranding(tenantSettings, tenantBaseUrl);
  const couponQuery = pendingCoupon === undefined || input.couponCode === undefined ? '' : `&code=${encodeURIComponent(normalizeCouponCode(input.couponCode))}`;
  const hold = await reserveStock();
  if (!hold.ok) return hold;
  const inlineCredential = hold.value === null && keys !== null && keys.publishableKey === input.inlinePublishableKey ? keys : null;
  const binding = await withCheckoutStockHold(tenant.id, hold.value, deps, () => bindCheckoutAttempt(
    tenant.id, input.inlineAttemptId, { mode, source: paymentSource, inlineCredential, credentialFor: attemptCredential }, deps,
  ));
  if (!binding.ok) return binding;
  const bound = binding.value;
  const credentials: [] | [{ restrictedKey: string }] = bound === null ? [] : [{ restrictedKey: bound.credential.restrictedKey }];
  const sessionExpiry = checkoutSessionExpiry(hold.value?.sessionExpiresAt, applied?.discount);
  const created = await withCheckoutStockHold(tenant.id, hold.value, deps, async () => {
    const finalShipping = await checkCheckoutHandoff(tenant.id, selection, input, pendingCoupon?.breakdown.couponId, deps, mode);
    if (!finalShipping.ok) return finalShipping;
    if (pendingCoupon !== undefined && applied === undefined) {
      const promotion = await ensureCheckoutCouponPromotion(tenant.id, pendingCoupon, deps, { beforeProvider: markProviderPending });
      if (!promotion.ok) return promotion;
      const promotedShipping = await checkCheckoutHandoff(tenant.id, selection, input, pendingCoupon.breakdown.couponId, deps, mode);
      if (!promotedShipping.ok) return promotedShipping;
      const checkoutSessionId = await pendingCoupon.capture();
      applied = { breakdown: pendingCoupon.breakdown, discount: promotion.value, checkoutSessionId };
    }
    if (applied?.discount.promotionCodeId === undefined) await markProviderPending();
    return deps.payment.createCheckoutSession({
      tenantId: tenant.id,
      ...(attribution === undefined ? {} : { attribution }),
      ...(checkoutBranding === undefined ? {} : { checkoutBranding }),
      mode,
      productId: product.id,
      productName: product.title,
      ...(selection.salesLinkId === undefined ? {} : { salesLinkId: selection.salesLinkId }),
      ...(checkoutSnapshotId === undefined ? {} : { checkoutSnapshotId }),
      ...(selection.products === undefined ? {} : { lines: paymentLines(productLines(lines)) }),
      ...(shipping === undefined ? {} : {
        shipping: {
          allowedCountries: shipping.allowedCountries,
          phone: true,
          option: {
            label: shipping.label,
            amountCents: shipping.amountCents,
            currency,
            ...(shipping.deliveryEstimateDays === undefined ? {} : { deliveryEstimateDays: shipping.deliveryEstimateDays }),
          },
        },
      }),
      priceCents: totalCents,
      currency,
      successUrl: `${checkoutPath}?status=success${mode === 'test' ? '&test_purchase=1' : ''}&purchase_kind=${purchaseKind}${checkoutQuery}&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: selection.cancelUrl ?? `${checkoutPath}?status=cancelled${cartQuery}${selection.salesLinkId !== undefined ? '&checkout=together' : ''}${checkoutQuery}${couponQuery}${campaignQuery === '' ? '' : `&${campaignQuery}`}${variantQuery === '' ? '' : `&${variantQuery}`}${returnQuery}`,
      ...(input.email === undefined ? {} : { customerEmail: input.email }),
      ...(input.language === undefined ? {} : { language: input.language }),
      ...(bound === null ? {} : {
        inlineAttempt: { id: bound.claim.attemptId, generation: bound.claim.generation },
        ...(bound.inline ? { inline: true } : {}),
      }),
      ...(price === null ? {} : { priceId: price.id }),
      ...(price !== null && price.kind === 'recurring' && (price.interval === 'month' || price.interval === 'year')
        ? { recurringInterval: price.interval }
        : {}),
      ...(checkoutConsentCaptureId === undefined ? {} : { checkoutConsentCaptureId }),
      ...(stripeTerms === undefined ? {} : { stripeTerms }),
      ...(applied === undefined
        ? {}
        : {
            ...applied.discount,
            couponCheckoutSessionId: applied.checkoutSessionId,
          }),
      ...(bound === null
        ? sessionExpiry
        : { idempotencyKey: bound.claim.idempotencyKey, expiresAt: attemptSessionExpiresAt(bound.claim, sessionExpiry.expiresAt) }),
    }, ...credentials);
  });
  if (!created.ok) return created;
  const expireFailedSession = async () => {
    const { sessionId } = created.value;
    try {
      const expired = await deps.payment.expireCheckoutSession({ tenantId: tenant.id, sessionId, mode }, ...credentials);
      if (!expired.ok) deps.logger?.error(`[checkout] Could not expire session=${sessionId} error=${expired.error.code}`);
    } catch {
      deps.logger?.error(`[checkout] Could not expire session=${sessionId}`);
    }
  };
  if (bound?.inline !== true ? !created.value.url || created.value.clientSecret !== undefined : !created.value.clientSecret || created.value.url !== undefined) {
    await cleanUpFailedCheckout([expireFailedSession, () => releaseCheckoutStock(tenant.id, hold.value, 'checkout_failed', deps)], deps.logger);
    return err(validation('Invalid checkout session response'));
  }
  const abandonCreatedSession = () => cleanUpFailedCheckout([
    expireFailedSession,
    () => releaseCheckoutStock(tenant.id, hold.value, 'checkout_failed', deps),
  ], deps.logger);
  if (bound !== null) {
    let recorded: boolean;
    try {
      recorded = await recordInlineSession(tenant.id, bound.claim, created.value.sessionId, deps);
    } catch (cause) {
      await abandonCreatedSession();
      throw cause;
    }
    if (!recorded) {
      await abandonCreatedSession();
      return err(appError('conflict', INLINE_ATTEMPT_REPLACED));
    }
  }
  if (checkoutSnapshotId !== undefined && deps.checkoutSnapshots !== undefined) {
    try {
      await deps.checkoutSnapshots.attachProviderSession(tenant.id, checkoutSnapshotId, created.value.sessionId);
    } catch (cause) {
      await cleanUpFailedCheckout([
        expireFailedSession,
        () => releaseCheckoutStock(tenant.id, hold.value, 'checkout_failed', deps),
      ], deps.logger);
      throw cause;
    }
  }
  if (testSession !== undefined && deps.orders !== undefined && deps.ids !== undefined && deps.clock !== undefined) {
    try {
      await deps.orders.create(tenant.id, {
        id: deps.ids.nextId(), tenantId: tenant.id, memberId: testSession.memberId,
        productId: product.id, priceId: price?.id ?? null, mode: 'test',
        kind: price?.kind ?? 'one_time', status: 'pending', attribution: attribution ?? null,
        ...(input.clientReference === undefined ? {} : { clientReference: input.clientReference }),
        amountCents: totalCents + shippingCents, currency,
        provider: 'stripe', providerObjectIds: { checkoutSession: created.value.sessionId },
        couponId: null, discountCents: 0, billing: null, lines, salesLinkId: selection.salesLinkId ?? null, createdAt: deps.clock.nowIso(),
        ...(invoiceRequested === null ? {} : { invoiceRequested }),
      });
    } catch (cause) {
      await expireFailedSession();
      throw cause;
    }
  }
  if (applied !== undefined && deps.couponCheckoutSessions !== undefined) {
    try {
      await deps.couponCheckoutSessions.attachProviderSession(
        tenant.id,
        applied.checkoutSessionId,
        created.value.sessionId,
      );
    } catch (cause) {
      await cleanUpFailedCheckout([expireFailedSession, () => releaseCheckoutStock(tenant.id, hold.value, 'checkout_failed', deps)], deps.logger);
      throw cause;
    }
  }
  return ok({
    ...(created.value.url === undefined ? {} : { url: created.value.url }),
    ...(created.value.clientSecret === undefined || bound === null ? {} : { clientSecret: created.value.clientSecret, inlineGeneration: bound.claim.generation }),
    ...(testSession === undefined ? {} : { sessionId: created.value.sessionId }),
    ...(applied === undefined ? {} : { coupon: applied.breakdown }),
    ...(applied === undefined ? {} : { couponCheckoutSessionId: applied.checkoutSessionId }),
    free: false,
  });
};

export const createCheckoutSession = async (
  tenant: Tenant,
  tenantBaseUrl: string,
  input: CheckoutSessionInput,
  deps: CheckoutDeps,
): Promise<Result<{
  url?: string;
  clientSecret?: string;
  inlineGeneration?: number;
  coupon?: CouponCheckoutBreakdown;
  couponCheckoutSessionId?: string;
  checkoutSnapshotId?: string;
  free: boolean;
}, AppError>> => {
  const parsed = checkoutSessionInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid checkout payload', parsed.error.flatten()));

  const selection = await validateCheckoutSelection(tenant.id, parsed.data, deps);
  if (!selection.ok) return selection;
  return startCheckoutSession(tenant, tenantBaseUrl, parsed.data, selection.value, deps);
};
