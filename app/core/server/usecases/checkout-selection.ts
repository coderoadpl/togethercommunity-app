import { CART_CURRENCY_MISMATCH_MESSAGE, CART_PRICE_REQUIRED_MESSAGE, cartCurrencies, checkoutShippingInputSchema, distinctProductChoiceExists, err, isSellableOneTimePrice, notFound, ok, resolveCheckoutPersonalizations, resolveCheckoutReturnUrl, resolveCheckoutShipping, resolveProductVat, resolveSellableOneTimePrice, validation, type CheckoutPersonalizationRequest, type OrderLinePersonalization, type AppError, type CartLine, type CheckoutSessionInput, type CheckoutShippingSelection, type Product, type ProductPrice, type Result, type SalesLinkVariantSelection, type SupportedCurrency, type TenantSettings } from '#core/domain/index.js';
import type { FurgonetkaCheckoutDirectory } from '../furgonetka-ports.js';
import type { PickupPointDirectory } from '../pickup-point-ports.js';
import type { Clock, CouponRepository, CouponRedemptionRepository, ProductPriceHistoryRepository, TenantRepository } from '../ports.js';
import { acceptedCheckoutReturnOrigins, type WorkspaceReturnOriginDeps } from '../checkout-return-origins.js';
import type { SurfaceOriginDeps } from '../surface-origin.js';
import { shippingRateAvailable, shippingRateTermsFrom, shippingRateTermsMatch, type ShippingRateTerms } from '#core/domain/shipping.js';
import { evaluateCouponForCheckout } from './coupon-checkout.js';
import { verifyCheckoutPickupPoint, verifyFurgonetkaPickupPoint } from './pickup-points.js';

export interface CheckoutSelection {
  product: Product;
  price: ProductPrice | null;
  products?: Product[];
  productPrices?: ProductPrice[];
  salesLinkId?: string;
  salesLinkSlug?: string;
  variantSelections?: SalesLinkVariantSelection[];
  cartLines?: { productId: string; quantity: number }[];
  shipping?: CheckoutShippingSelection;
  shippingRateTerms?: ShippingRateTerms;
  furgonetkaMode?: 'live' | 'test';
  returnUrl?: string;
  cancelUrl?: string;
  personalizations?: ReadonlyMap<string, OrderLinePersonalization>;
}

export type CheckoutReturnAddresses = Pick<CheckoutSelection, 'returnUrl' | 'cancelUrl'>;

export const resolveCheckoutReturnAddresses = async (
  tenantId: string,
  input: { returnUrl?: string | undefined; cancelUrl?: string | undefined },
  deps: { tenants?: (Pick<TenantRepository, 'findSettings'> & Partial<Pick<TenantRepository, 'findById'>>) | undefined; surfaceOrigins?: SurfaceOriginDeps | undefined; tenantDomains?: WorkspaceReturnOriginDeps['tenantDomains'] },
): Promise<Result<CheckoutReturnAddresses, AppError>> => {
  if (input.returnUrl === undefined && input.cancelUrl === undefined) return ok({});
  const origins = await acceptedCheckoutReturnOrigins(tenantId, await deps.tenants?.findSettings(tenantId) ?? null, deps);
  const resolved: CheckoutReturnAddresses = {};
  for (const field of ['returnUrl', 'cancelUrl'] as const) {
    const requested = input[field];
    if (requested === undefined) continue;
    const allowed = resolveCheckoutReturnUrl(requested, origins);
    if (allowed === null) return err(validation(`${field} must be an https address on an origin this workspace accepts as a checkout return origin`));
    resolved[field] = allowed;
  }
  return ok(resolved);
};

export interface ShippingCouponDeps {
  coupons?: CouponRepository | undefined;
  couponRedemptions?: CouponRedemptionRepository | undefined;
  priceHistory?: ProductPriceHistoryRepository | undefined;
  clock?: Clock | undefined;
}

export const validatedShippingCouponId = async (
  tenantId: string,
  selection: CheckoutSelection,
  input: Pick<CheckoutSessionInput, 'couponCode' | 'email'>,
  deps: ShippingCouponDeps,
  mode: 'live' | 'test',
): Promise<string | undefined> => {
  if (mode === 'test' || input.couponCode === undefined || deps.coupons === undefined || deps.couponRedemptions === undefined || deps.priceHistory === undefined || deps.clock === undefined) return undefined;
  const pricing = checkoutProductPricing(selection);
  if (!pricing.ok) return undefined;
  const evaluated = await evaluateCouponForCheckout(tenantId, {
    code: input.couponCode,
    ...(input.email === undefined ? {} : { email: input.email }),
    productId: selection.product.id,
    productIds: (selection.products ?? [selection.product]).map((product) => product.id),
    ...(selection.productPrices === undefined ? {} : { products: selection.productPrices.map((price) => ({
      productId: price.productId, priceId: price.id, amountCents: price.amountCents, quantity: selectionLineQuantity(selection, price.productId),
    })) }),
    priceId: selection.price?.id ?? null,
    priceKind: selection.price?.kind ?? 'one_time',
    amountCents: pricing.value.totalCents,
    currency: selection.productPrices?.[0]?.currency ?? selection.price?.currency ?? selection.product.currency,
  }, { coupons: deps.coupons, redemptions: deps.couponRedemptions, priceHistory: deps.priceHistory, clock: deps.clock });
  return evaluated.ok && evaluated.value.kind === 'valid' ? evaluated.value.coupon.id : undefined;
};

export const checkSelectedShippingCoupon = async (
  tenantId: string,
  selection: CheckoutSelection,
  deps: { tenants?: Pick<TenantRepository, 'findSettings'> | undefined },
  appliedCouponId?: string,
): Promise<Result<null, AppError>> => {
  if (selection.shipping === undefined) return ok(null);
  const settings = await deps.tenants?.findSettings(tenantId);
  const rate = settings?.shippingRates?.find((candidate) => candidate.id === selection.shipping?.rateId);
  return rate === undefined || !rate.active || !shippingRateAvailable(rate, appliedCouponId) ||
    (selection.shippingRateTerms !== undefined && !shippingRateTermsMatch(rate, selection.shippingRateTerms))
    ? err(validation('The selected delivery option is not available')) : ok(null);
};

export const checkCheckoutHandoff = async (
  tenantId: string,
  selection: CheckoutSelection,
  input: Pick<CheckoutSessionInput, 'couponCode' | 'email'>,
  appliedCouponId: string | undefined,
  deps: ShippingCouponDeps & { tenants?: Pick<TenantRepository, 'findSettings'> | undefined },
  mode: 'live' | 'test' = 'live',
): Promise<Result<null, AppError>> => {
  if (selection.shipping !== undefined && selection.shippingRateTerms === undefined) {
    return err(validation('The selected delivery option is not available'));
  }
  const freshCouponId = input.couponCode === undefined
    ? undefined
    : await validatedShippingCouponId(tenantId, selection, input, deps, mode);
  const availability = await checkSelectedShippingCoupon(tenantId, selection, deps, freshCouponId);
  if (!availability.ok) return availability;
  if (selection.shipping !== undefined && freshCouponId !== appliedCouponId) {
    return err(validation('The selected delivery option is not available'));
  }
  return ok(null);
};

export const withCheckoutShipping = async (
  tenantId: string,
  selection: CheckoutSelection,
  shipping: CheckoutSessionInput['shipping'],
  deps: ShippingCouponDeps & { tenants?: Pick<TenantRepository, 'findSettings'> | undefined; pickupPoints?: PickupPointDirectory | undefined; furgonetkaCheckout?: FurgonetkaCheckoutDirectory | undefined },
  mode: 'live' | 'test' = 'live',
  couponInput: Pick<CheckoutSessionInput, 'couponCode' | 'email'> = {},
  couponMode: 'live' | 'test' = mode,
): Promise<Result<CheckoutSelection, AppError>> => {
  const shippingInput = shipping === undefined ? undefined : checkoutShippingInputSchema.safeParse(shipping);
  if (shippingInput !== undefined && !shippingInput.success) return err(validation('Invalid delivery selection', shippingInput.error.flatten()));
  const products = selection.products ?? [selection.product];
  const settings = products.some((product) => product.deliveryMethod === 'shipping') ? await deps.tenants?.findSettings(tenantId) : null;
  const slot = mode === 'test' ? 'sandbox' : 'production';
  const pricing = checkoutProductPricing(selection);
  if (!pricing.ok) return pricing;
  const couponId = couponInput.couponCode === undefined
    ? undefined
    : await validatedShippingCouponId(tenantId, selection, couponInput, deps, couponMode);
  const resolved = resolveCheckoutShipping(products, settings?.shippingRates, shippingInput?.data, pricing.value.totalCents, slot, couponId);
  if (!resolved.ok) return resolved;
  const resolvedShipping = resolved.value;
  if (resolvedShipping === null) return ok(selection);
  const point = shippingInput?.data.pickupPoint;
  const selectedRate = settings?.shippingRates?.find((rate) => rate.id === resolvedShipping.rateId);
  const verified = resolvedShipping.furgonetka === undefined ? await verifyCheckoutPickupPoint(resolvedShipping, deps.pickupPoints)
    : await verifyFurgonetkaPickupPoint(tenantId, slot, resolvedShipping, point?.provider === 'furgonetka' ? point.pointId : undefined, deps.furgonetkaCheckout);
  return verified.ok ? ok({ ...selection, shipping: verified.value, ...(selectedRate === undefined ? {} : { shippingRateTerms: shippingRateTermsFrom(selectedRate) }), ...(verified.value.furgonetka === undefined ? {} : { furgonetkaMode: mode }) }) : verified;
};

export const withCheckoutPersonalizations = (
  selection: CheckoutSelection,
  requests: readonly CheckoutPersonalizationRequest[] | undefined,
  clock: Clock | undefined,
): Result<CheckoutSelection, AppError> => {
  if (requests === undefined || requests.length === 0) return ok(selection);
  if (selection.price?.kind === 'recurring') return err(validation('A subscription purchase cannot carry a personalisation'));
  if (clock === undefined) return err(validation('Checkout personalisation is not configured'));
  const resolved = resolveCheckoutPersonalizations(requests, selection.products ?? [selection.product], clock.nowIso());
  return resolved.ok ? ok({ ...selection, personalizations: resolved.value }) : resolved;
};

export const selectionLineQuantity = (selection: Pick<CheckoutSelection, 'cartLines'>, productId: string): number =>
  selection.cartLines?.find((line) => line.productId === productId)?.quantity ?? 1;

const sellableOneTimePrice = (price: ProductPrice, productId: string): boolean =>
  price.productId === productId && isSellableOneTimePrice(price);

const priceResolutionError = (resolution: ReturnType<typeof resolveSellableOneTimePrice>): string =>
  resolution.kind === 'ambiguous' ? 'Every sales-link product requires exactly one active one-time price' :
    resolution.kind === 'currency_unavailable' ? 'No active one-time price is available in the requested currency' :
      'Every sales-link product requires exactly one active one-time price';

export const resolveSalesLinkPrices = (
  products: Product[],
  prices: ProductPrice[],
  requestedCurrency?: string,
): Result<ProductPrice[], AppError> => {
  const resolved: ProductPrice[] = [];
  for (const product of products) {
    const resolution = resolveSellableOneTimePrice(
      prices.filter((price) => price.productId === product.id),
      requestedCurrency,
      product.currency,
    );
    if (resolution.kind !== 'selected') return err(validation(priceResolutionError(resolution)));
    resolved.push(resolution.price);
  }
  if (cartCurrencies(resolved).length !== 1) return err(validation('Sales-link products must use the same currency'));
  return ok(resolved);
};

export const checkoutProductPricing = (selection: CheckoutSelection): Result<{
  productPrices: ProductPrice[] | undefined;
  totalCents: number;
}, AppError> => {
  if (selection.products === undefined) {
    if (selection.price === null || !selection.price.active || selection.price.imported === true ||
      selection.price.tenantId !== selection.product.tenantId || selection.price.productId !== selection.product.id) {
      return err(validation('Checkout requires an active configured price'));
    }
    return ok({ productPrices: undefined, totalCents: selection.price.amountCents });
  }
  const prices = resolveSalesLinkPrices(selection.products, selection.productPrices ?? []);
  if (!prices.ok) return prices;
  return ok({
    productPrices: prices.value,
    totalCents: prices.value.reduce((total, price) => total + price.amountCents * selectionLineQuantity(selection, price.productId), 0),
  });
};

export const resolveCartPrices = (
  lines: readonly Pick<CartLine, 'productId' | 'priceId'>[],
  prices: ProductPrice[],
  requestedCurrency?: SupportedCurrency,
  productNames?: ReadonlyMap<string, string>,
  baseCurrencies?: ReadonlyMap<string, string>,
): Result<ProductPrice[], AppError> => {
  const resolved: ProductPrice[] = [];
  for (const line of lines) {
    if (line.priceId === undefined) {
      const resolution = resolveSellableOneTimePrice(
        prices.filter((candidate) => candidate.productId === line.productId),
        requestedCurrency,
        baseCurrencies?.get(line.productId),
      );
      if (resolution.kind !== 'selected') {
        if (resolution.kind === 'currency_unavailable') {
          const name = productNames?.get(line.productId) ?? line.productId;
          return err(validation(`No active one-time price for "${name}" in ${requestedCurrency}`));
        }
        return err(validation(CART_PRICE_REQUIRED_MESSAGE));
      }
      resolved.push(resolution.price);
      continue;
    }
    const price = prices.find((candidate) => candidate.id === line.priceId && candidate.productId === line.productId && candidate.active && candidate.imported !== true);
    if (price === undefined) return err(notFound(`No active price "${line.priceId}" for this product`));
    if (!sellableOneTimePrice(price, line.productId)) return err(validation('Cart products require a one-time price'));
    if (requestedCurrency !== undefined && price.currency !== requestedCurrency) {
      return err(validation(`Price "${line.priceId}" uses ${price.currency}, but ${requestedCurrency} was requested`));
    }
    resolved.push(price);
  }
  if (requestedCurrency === undefined && cartCurrencies(resolved).length > 1) return err(validation(CART_CURRENCY_MISMATCH_MESSAGE));
  return ok(resolved);
};

export const salesLinkVariantEligible = (
  base: Product,
  candidate: Product,
  prices: ProductPrice[],
  currency: string,
  settings: TenantSettings | null,
): boolean => {
  if (!candidate.published || base.variantGroup == null || candidate.variantGroup !== base.variantGroup ||
    candidate.type !== base.type || candidate.type === 'membership' ||
    (candidate.deliveryMethod ?? 'pickup') !== (base.deliveryMethod ?? 'pickup')) return false;
  const resolved = resolveSalesLinkPrices([candidate], prices, currency);
  return resolved.ok && resolved.value[0]?.currency === currency && resolveProductVat(candidate, settings) !== null;
};

interface SelectedSalesLinkVariants {
  products: Product[];
  appliedSelections: SalesLinkVariantSelection[];
}

export const selectSalesLinkVariants = (
  bases: Product[],
  selections: readonly SalesLinkVariantSelection[],
  eligible: (base: Product, chosenId: string) => Product | undefined,
  strict: boolean,
): Result<SelectedSalesLinkVariants, AppError> => {
  const chosen = new Map<string, Product>();
  const seen = new Set<string>();
  for (const selection of selections) {
    const base = bases.find((product) => product.id === selection.productId);
    const duplicate = seen.has(selection.productId);
    seen.add(selection.productId);
    const product = base === undefined || duplicate ? undefined
      : selection.variantProductId === base.id ? base : eligible(base, selection.variantProductId);
    if (product === undefined) {
      if (strict) return err(validation('Invalid sales link selection'));
    } else chosen.set(selection.productId, product);
  }
  const products = bases.map((base) => chosen.get(base.id) ?? base);
  if (!distinctProductChoiceExists(products.map((product) => [product.id]))) {
    return strict ? err(validation('Invalid sales link selection')) : ok({ products: bases, appliedSelections: [] });
  }
  const appliedSelections = bases.flatMap((base) => {
    const product = chosen.get(base.id);
    return product === undefined ? [] : [{ productId: base.id, variantProductId: product.id }];
  });
  return ok({ products, appliedSelections });
};
