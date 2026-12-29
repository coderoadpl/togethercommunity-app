import { err, newCheckoutShippingSnapshotSchema, ok, orderLineSchema, resolveProductVat, SHIPPING_LINE_TYPE, splitProductGross, validation, type AppError, type CheckoutShippingSnapshot, type OrderAttribution, type OrderLine, type Result } from '#core/domain/index.js';
import { checkoutProductPricing, selectionLineQuantity, type CheckoutSelection } from './checkout-selection.js';
import type { TenantRepository, IdGenerator, Clock } from '../ports.js';
import type { CheckoutSnapshotRepository } from '../checkout-snapshot-ports.js';

interface CheckoutLineDeps {
  tenants?: TenantRepository;
  checkoutSnapshots?: CheckoutSnapshotRepository;
  ids?: IdGenerator;
  clock?: Clock;
}

interface CheckoutLines {
  lines: OrderLine[];
  totalCents: number;
  currency: string;
  shippingCents?: number;
}

const shippingLine = (shipping: CheckoutShippingSnapshot): OrderLine => ({
  productId: `shipping:${shipping.rateId}`,
  name: shipping.label,
  productType: SHIPPING_LINE_TYPE,
  ...splitProductGross(shipping.amountCents, shipping.vatRatePercent),
  vatRate: shipping.vatRatePercent,
  vatExemptionBasis: null,
  vatExemptionBasisKind: null,
  issuedCount: null,
});

export const buildCheckoutLines = async (
  tenantId: string,
  selection: CheckoutSelection,
  deps: Pick<CheckoutLineDeps, 'tenants'>,
): Promise<Result<CheckoutLines, AppError>> => {
  const { product, price } = selection;
  const selectedProducts = selection.products ?? [product];
  const pricing = checkoutProductPricing(selection);
  if (!pricing.ok) return pricing;
  const { productPrices, totalCents } = pricing.value;
  const settings = await deps.tenants?.findSettings(tenantId);
  const vatRequired = selection.salesLinkId !== undefined || selection.cartLines !== undefined;
  const lines: OrderLine[] = selectedProducts.map((item) => {
    const vat = resolveProductVat(item, settings ?? null);
    const linePrice = productPrices?.find((selectedPrice) => selectedPrice.productId === item.id);
    const priceId = linePrice?.id ?? price?.id;
    const snapshotVat = !vatRequired && item.vatRate == null ? null : vat;
    const quantity = selectionLineQuantity(selection, item.id);
    const personalization = selection.personalizations?.get(item.id);
    return {
      productId: item.id, name: item.title, productType: item.type,
      ...(priceId === undefined ? {} : { priceId }),
      ...(selection.cartLines === undefined ? {} : { quantity }),
      ...splitProductGross(linePrice === undefined ? totalCents : linePrice.amountCents * quantity, vat?.kind === 'rate' ? vat.percent : 'exempt'),
      vatRate: snapshotVat === null ? null : snapshotVat.kind === 'rate' ? snapshotVat.percent : 'exempt',
      vatExemptionBasis: snapshotVat?.kind === 'exempt' ? snapshotVat.basis : null,
      vatExemptionBasisKind: snapshotVat?.kind === 'exempt' ? snapshotVat.basisKind : null,
      issuedCount: item.type === 'physical' ? 0 : null,
      ...(personalization === undefined ? {} : { personalization }),
    };
  });
  if (vatRequired && lines.some((line) => line.vatRate === null)) return err(validation(`Configure a VAT rate for every ${selection.cartLines === undefined ? 'sales-link' : 'cart'} product`));
  const currency = productPrices?.[0]?.currency ?? price?.currency ?? product.currency;
  if (selection.shipping === undefined) return ok({ lines, totalCents, currency });
  return ok({ lines: [...lines, shippingLine(selection.shipping)], totalCents, currency, shippingCents: selection.shipping.amountCents });
};

export const withCheckoutLineDiscounts = (
  lines: OrderLine[],
  discounts: readonly { productId: string; discountCents: number }[] | undefined,
): OrderLine[] => lines.map((line) => {
  const discount = line.productType === SHIPPING_LINE_TYPE ? undefined : discounts?.find((item) => item.productId === line.productId);
  return discount === undefined ? line : { ...line, discountCents: discount.discountCents };
});

const paymentLineSchema = orderLineSchema.omit({ personalization: true, discountCents: true });

export const paymentLines = (lines: readonly OrderLine[]): OrderLine[] =>
  lines.map((line) => paymentLineSchema.parse(line));

export const captureCheckoutSelection = async (
  tenantId: string,
  selection: CheckoutSelection,
  deps: CheckoutLineDeps,
  attribution?: OrderAttribution,
  clientReference?: string,
  lineDiscounts?: readonly { productId: string; discountCents: number }[],
): Promise<Result<CheckoutLines & { checkoutSnapshotId?: string }, AppError>> => {
  const built = await buildCheckoutLines(tenantId, selection, deps);
  if (!built.ok) return built;
  built.value.lines = withCheckoutLineDiscounts(built.value.lines, lineDiscounts);
  if (deps.checkoutSnapshots === undefined || deps.ids === undefined || deps.clock === undefined) {
    if (selection.cartLines !== undefined) return err(validation('Cart checkout is not configured'));
    if (lineDiscounts !== undefined) return err(validation('Coupon checkout is not configured'));
    if (clientReference !== undefined) return err(validation('Checkout client references are not configured'));
    if (selection.returnUrl !== undefined) return err(validation('Checkout return addresses are not configured'));
    if (selection.personalizations !== undefined) return err(validation('Checkout personalisation is not configured'));
    return selection.salesLinkId === undefined ? built : err(validation('Sales link checkout is not configured'));
  }
  const shipping = selection.shipping === undefined ? undefined : newCheckoutShippingSnapshotSchema.safeParse(selection.shipping);
  if (shipping?.success === false) return err(validation('Checkout shipping selection is invalid'));
  const checkoutSnapshotId = deps.ids.nextId();
  await deps.checkoutSnapshots.create(tenantId, {
    attribution: attribution ?? null, ...(clientReference === undefined ? {} : { clientReference }),
    ...(selection.returnUrl === undefined ? {} : { returnUrl: selection.returnUrl }),
    id: checkoutSnapshotId, tenantId, salesLinkId: selection.salesLinkId ?? null,
    lines: built.value.lines, ...(shipping === undefined ? {} : { shipping: shipping.data }), currency: built.value.currency, createdAt: deps.clock.nowIso(),
  });
  return ok({ ...built.value, checkoutSnapshotId });
};
