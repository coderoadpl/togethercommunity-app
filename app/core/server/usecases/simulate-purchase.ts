import {
  err,
  isShippingLine,
  normalizeEmail,
  ok,
  orderShippingFrom,
  productLines,
  simulatedShippingDetails,
  stockQuantitiesFromLines,
  tenantNotFound,
  validation,
  type AppError,
  type Result,
  type BillingData,
  type SalesLinkVariantSelection,
  type CheckoutShippingInput,
  type CheckoutPersonalizationRequest,
  type SupportedCurrency,
} from '#core/domain/index.js';

import type { AuthPort, EmailOutboxRepository, MemberRepository, ProductRepository, PurchaseRepository, SalesLinkRepository, TenantRepository } from '../ports.js';
import type { FurgonetkaCheckoutDirectory } from '../furgonetka-ports.js';
import type { PickupPointDirectory } from '../pickup-point-ports.js';
import { resolveCheckoutInvoiceRequest } from '../checkout-consent-capture.js';
import type { StockRepository } from '../stock-ports.js';
import { buildCheckoutLines } from './checkout-lines.js';
import { verifyCheckoutPriceEvidence } from './checkout-price-evidence.js';
import { validateCheckoutSelection } from './checkout.js';
import { checkCheckoutHandoff, checkSelectedShippingCoupon, type CheckoutSelection } from './checkout-selection.js';
import { createOrRenewGrant } from './grant-window.js';
import { ensureMember } from './ensure-member.js';
import { appendOrder, startSubscription, type SubscriptionLifecycleDeps } from './subscription-lifecycle.js';
import { commitCheckoutStock, reserveCheckoutStock, type CommitCheckoutStockDeps } from './stock.js';

export interface SimulatePurchaseResult {
  memberId: string;
  productId: string;
  alreadyOwned: boolean;
  subscriptionId: string | null;
  orderId: string | null;
}

export interface SimulatePurchaseDeps extends SubscriptionLifecycleDeps, Omit<CommitCheckoutStockDeps, 'stock' | 'emailOutbox'> {
  products: ProductRepository;
  purchases: PurchaseRepository;
  members: MemberRepository;
  authPort: AuthPort;
  tenants: TenantRepository;
  salesLinks?: SalesLinkRepository;
  stock?: StockRepository;
  furgonetkaCheckout?: FurgonetkaCheckoutDirectory;
  pickupPoints?: PickupPointDirectory;
  paymentTransaction?: {
    run<T>(operation: (transaction: Pick<SimulatePurchaseDeps, 'members' | 'orders' | 'grants' | 'stock'> & { emailOutbox: Pick<EmailOutboxRepository, 'enqueue'> }) => Promise<Result<T, AppError>>, tenantId?: string): Promise<Result<T, AppError>>;
  };
}

export interface SimulatePurchaseInputData {
  email: string;
  productId: string;
  salesLinkId?: string;
  salesLinkSlug?: string;
  variantSelections?: SalesLinkVariantSelection[];
  priceId?: string;
  currency?: SupportedCurrency;
  billing?: BillingData;
  invoiceRequested?: boolean;
  shipping?: CheckoutShippingInput;
  personalizations?: CheckoutPersonalizationRequest[];
}

export const simulatePurchase = async (
  tenantId: string,
  input: SimulatePurchaseInputData,
  deps: SimulatePurchaseDeps,
): Promise<Result<SimulatePurchaseResult, AppError>> => {
  const selection = await validateCheckoutSelection(tenantId, input, deps, { shipping: 'resolve', mode: 'test' });
  if (!selection.ok) return selection;
  return simulateValidatedPurchase(tenantId, input, selection.value, deps);
};

export const simulateValidatedPurchase = async (
  tenantId: string,
  input: Pick<SimulatePurchaseInputData, 'email' | 'productId' | 'billing' | 'invoiceRequested'>,
  selection: CheckoutSelection,
  deps: SimulatePurchaseDeps,
): Promise<Result<SimulatePurchaseResult, AppError>> => {
  if (selection.shipping?.carrier === 'furgonetka' && selection.furgonetkaMode !== 'test') {
    return err(validation('Resolve the Furgonetka delivery option in sandbox before simulating payment'));
  }
  const shippingAvailability = await checkSelectedShippingCoupon(tenantId, selection, deps);
  if (!shippingAvailability.ok) return shippingAvailability;
  const invoiceRequest = resolveCheckoutInvoiceRequest(input);
  if (!invoiceRequest.ok) return invoiceRequest;
  const invoiceRequested = invoiceRequest.value;
  await deps.authPort.initialize();
  const { product, price } = selection;
  const built = await buildCheckoutLines(tenantId, selection, deps);
  if (!built.ok) return built;
  const evidence = await verifyCheckoutPriceEvidence(tenantId, productLines(built.value.lines), built.value.currency, deps.prices);
  if (!evidence.ok) return evidence;
  const shipping = selection.shipping === undefined ? null : orderShippingFrom(selection.shipping, simulatedShippingDetails(selection.shipping.allowedCountries));
  if (shipping !== null && !shipping.ok) return shipping;
  const selectedProducts = selection.products ?? [product];
  const tracked = price?.kind !== 'recurring' && deps.stock !== undefined &&
    (await deps.stock.listByProducts(tenantId, selectedProducts.map((item) => item.id))).length > 0;
  if (selection.salesLinkId !== undefined || product.type === 'physical' || tracked) {
    if (deps.paymentTransaction === undefined) return err(validation('Simulated purchase transaction is not configured'));
    return deps.paymentTransaction.run(async (transaction) => {
      const checkoutSession = `sim_cs_${deps.ids.nextId()}`;
      const hold = await reserveCheckoutStock(tenantId, { checkoutSnapshotId: checkoutSession, products: selectedProducts, lines: built.value.lines }, { stock: transaction.stock, clock: deps.clock });
      if (!hold.ok) return hold;
      const finalShipping = await checkCheckoutHandoff(tenantId, selection, { email: input.email }, undefined, deps, 'test');
      if (!finalShipping.ok) return finalShipping;
      const member = await ensureMember(tenantId, input.email, { ...deps, members: transaction.members });
      if (!member.ok) return member;
      for (const line of built.value.lines) {
        if (line.productType === 'physical' || isShippingLine(line)) continue;
        await createOrRenewGrant(tenantId, { memberId: member.value.id, productId: line.productId, expiresAt: null, source: 'simulated' }, { ...deps, grants: transaction.grants });
      }
      const order = await appendOrder(tenantId, {
        memberId: member.value.id, productId: product.id, priceId: price?.id ?? null,
        kind: 'one_time', status: 'paid', amountCents: built.value.totalCents + (built.value.shippingCents ?? 0), currency: built.value.currency,
        provider: 'simulated', providerObjectIds: { checkoutSession },
        billing: input.billing ?? null, invoiceRequested, salesLinkId: selection.salesLinkId ?? null, lines: built.value.lines,
        ...(shipping === null ? {} : { shipping: shipping.value, fulfilmentStatus: 'to_pack' as const }),
      }, { ...deps, orders: transaction.orders });
      if (hold.value !== null) {
        const tenant = await deps.tenants.findById(tenantId);
        if (tenant === null) return err(tenantNotFound());
        await commitCheckoutStock(tenant, { checkoutSnapshotId: checkoutSession, orderId: order.id, items: stockQuantitiesFromLines(built.value.lines) }, { ...deps, stock: transaction.stock, emailOutbox: transaction.emailOutbox });
      }
      return ok({ memberId: member.value.id, productId: product.id, alreadyOwned: false, subscriptionId: null, orderId: order.id });
    }, tenantId);
  }

  if (price?.kind === 'recurring') {
    const member = await ensureMember(tenantId, input.email, deps);
    if (!member.ok) return member;

    const existing = (await deps.subscriptions.listForMember(tenantId, member.value.id)).find(
      (subscription) => subscription.productId === product.id && subscription.status !== 'canceled',
    );
    if (existing) {
      return ok({
        memberId: member.value.id,
        productId: product.id,
        alreadyOwned: true,
        subscriptionId: existing.id,
        orderId: null,
      });
    }

    const started = await startSubscription(
      tenantId,
      {
        memberId: member.value.id,
        price,
        provider: 'simulated',
        providerSubscriptionId: `sim_sub_${deps.ids.nextId()}`,
        providerObjectIds: { checkoutSession: `sim_cs_${deps.ids.nextId()}` },
        billing: input.billing ?? null,
        invoiceRequested,
      },
      deps,
    );
    return ok({
      memberId: member.value.id,
      productId: product.id,
      alreadyOwned: false,
      subscriptionId: started.subscription.id,
      orderId: started.order.id,
    });
  }

  const normalizedEmail = normalizeEmail(input.email);
  const { userId } = await deps.authPort.ensureUser(normalizedEmail);
  const purchase = await deps.purchases.createMemberGrant({
    tenantId,
    userId,
    email: normalizedEmail,
    memberId: deps.ids.nextId(),
    grantId: deps.ids.nextId(),
    productId: input.productId,
    createdAt: deps.clock.nowIso(),
  });

  let orderId: string | null = null;
  if (purchase.grantCreated) {
    const order = await appendOrder(
      tenantId,
      {
        memberId: purchase.member.id,
        productId: product.id,
        priceId: price?.id ?? null,
        kind: 'one_time',
        status: 'paid',
        amountCents: built.value.totalCents,
        lines: built.value.lines,
        currency: price?.currency ?? product.currency,
        provider: 'simulated',
        providerObjectIds: { checkoutSession: `sim_cs_${deps.ids.nextId()}` },
        billing: input.billing ?? null,
        invoiceRequested,
      },
      deps,
    );
    orderId = order.id;
  }
  return ok({
    memberId: purchase.member.id,
    productId: input.productId,
    alreadyOwned: !purchase.grantCreated,
    subscriptionId: null,
    orderId,
  });
};
