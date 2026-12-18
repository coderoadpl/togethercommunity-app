import { CART_CURRENCY_MISMATCH_MESSAGE, CART_PRICE_REQUIRED_MESSAGE, cartCurrencies, checkoutShippingInputSchema, err, isSellableOneTimePrice, notFound, ok, resolveCheckoutPersonalizations, resolveCheckoutReturnUrl, resolveCheckoutShipping, resolveProductVat, resolveSellableOneTimePrice, validation, type CheckoutPersonalizationRequest, type OrderLinePersonalization, type AppError, type CartLine, type CheckoutSessionInput, type CheckoutShippingSelection, type Product, type ProductPrice, type Result, type SalesLinkVariantSelection, type SupportedCurrency, type TenantSettings } from '#core/domain/index.js';
import type { FurgonetkaCheckoutDirectory } from '../furgonetka-ports.js';
import type { PickupPointDirectory } from '../pickup-point-ports.js';
import type { Clock, TenantRepository } from '../ports.js';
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
  furgonetkaMode?: 'live' | 'test';
  returnUrl?: string;
  cancelUrl?: string;
  personalizations?: ReadonlyMap<string, OrderLinePersonalization>;
}

export type CheckoutReturnAddresses = Pick<CheckoutSelection, 'returnUrl' | 'cancelUrl'>;

export const resolveCheckoutReturnAddresses = async (
  tenantId: string,
  input: { returnUrl?: string | undefined; cancelUrl?: string | undefined },
  deps: { tenants?: Pick<TenantRepository, 'findSettings'> | undefined },
): Promise<Result<CheckoutReturnAddresses, AppError>> => {
  if (input.returnUrl === undefined && input.cancelUrl === undefined) return ok({});
  const origins = (await deps.tenants?.findSettings(tenantId))?.checkoutReturnOrigins ?? [];
  const resolved: CheckoutReturnAddresses = {};
  for (const field of ['returnUrl', 'cancelUrl'] as const) {
    const requested = input[field];
    if (requested === undefined) continue;
    const allowed = resolveCheckoutReturnUrl(requested, origins);
    if (allowed === null) return err(validation(`${field} must be an https address on an origin allowed in the workspace checkout return origins`));
    resolved[field] = allowed;
  }
  return ok(resolved);
};

export const withCheckoutShipping = async (
  tenantId: string,
  selection: CheckoutSelection,
  shipping: CheckoutSessionInput['shipping'],
  deps: { tenants?: Pick<TenantRepository, 'findSettings'> | undefined; pickupPoints?: PickupPointDirectory | undefined; furgonetkaCheckout?: FurgonetkaCheckoutDirectory | undefined },
  mode: 'live' | 'test' = 'live',
): Promise<Result<CheckoutSelection, AppError>> => {
  const shippingInput = shipping === undefined ? undefined : checkoutShippingInputSchema.safeParse(shipping);
  if (shippingInput !== undefined && !shippingInput.success) return err(validation('Invalid delivery selection', shippingInput.error.flatten()));
  const products = selection.products ?? [selection.product];
  const settings = products.some((product) => product.deliveryMethod === 'shipping') ? await deps.tenants?.findSettings(tenantId) : null;
  const slot = mode === 'test' ? 'sandbox' : 'production';
  const pricing = checkoutProductPricing(selection);
  if (!pricing.ok) return pricing;
  const resolved = resolveCheckoutShipping(products, settings?.shippingRates, shippingInput?.data, pricing.value.totalCents, slot);
  if (!resolved.ok) return resolved;
  if (resolved.value === null) return ok(selection);
  const point = shippingInput?.data.pickupPoint;
  const verified = resolved.value.furgonetka === undefined ? await verifyCheckoutPickupPoint(resolved.value, deps.pickupPoints)
    : await verifyFurgonetkaPickupPoint(tenantId, slot, resolved.value, point?.provider === 'furgonetka' ? point.pointId : undefined, deps.furgonetkaCheckout);
  return verified.ok ? ok({ ...selection, shipping: verified.value, ...(verified.value.furgonetka === undefined ? {} : { furgonetkaMode: mode }) }) : verified;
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
    return ok({ productPrices: undefined, totalCents: selection.price?.amountCents ?? selection.product.priceCents });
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

export const selectSalesLinkVariants = (
  bases: Product[],
  selections: readonly SalesLinkVariantSelection[],
  eligible: (base: Product, chosenId: string) => Product | undefined,
  strict: boolean,
): Result<Product[], AppError> => {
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
  if (new Set(products.map((product) => product.id)).size !== products.length) {
    return strict ? err(validation('Invalid sales link selection')) : ok(bases);
  }
  return ok(products);
};
