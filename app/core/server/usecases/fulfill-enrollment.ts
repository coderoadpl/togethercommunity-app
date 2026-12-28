import {
  allocatePaidOrderLineGross,
  emailBrandingFrom,
  emailContactUrl,
  err,
  notFound,
  ok,
  orderDeliveryDetails,
  resolveEmailLanguage,
  resolveOrderVat,
  resolveProductVat,
  type AppError,
  type GrantSource,
  type Member,
  type Order,
  type OrderLine,
  type Product,
  type Result,
  type Tenant,
} from '#core/domain/index.js';

import type {
  DevMagicLinkReader,
  EnrollmentEmailOutboxRepository,
  EnrollmentTransactionPort,
  ProductGrantRepository,
  ProductRepository,
  TenantRepository,
  EmailOutboxRepository,
} from '../ports.js';
import { surfaceUrl } from '../surface-links.js';
import type { SurfaceOriginDeps } from '../surface-origin.js';
import { ensureMember, type EnsureMemberDeps } from './ensure-member.js';
import { orderVerificationUrl } from '../order-verification-url.js';
import { createOrRenewGrant } from './grant-window.js';

export interface FulfillEnrollmentDeps extends EnsureMemberDeps {
  surfaceOrigins: SurfaceOriginDeps;
  products: ProductRepository;
  grants: ProductGrantRepository;
  tenants: TenantRepository;
  enrollmentTransaction: EnrollmentTransactionPort;
  dispatchEmail(): void;
  devMagicLinks: DevMagicLinkReader;
  exposeMagicLinks: boolean;
}

export interface FulfillEnrollmentResult {
  emailsQueued: boolean;
  memberId: string;
  grantId: string;
  renewed: boolean;
  magicLink: { email: string; url: string; token: string } | null;
}

export const fulfillEnrollment = async (
  tenant: Pick<Tenant, 'id' | 'name' | 'slug'>,
  input: {
    mode?: 'live' | 'test';
    email: string;
    name?: string | null;
    productId: string;
    expiresAt: string | null;
    language: string | null;
    source: GrantSource;
    sendEmail: boolean;
    allowUnpublished?: boolean;
  },
  deps: FulfillEnrollmentDeps,
): Promise<Result<FulfillEnrollmentResult, AppError>> => {
  const product = await deps.products.findById(tenant.id, input.productId);
  if (!product || (!product.published && input.allowUnpublished !== true)) {
    return err(notFound(`No published product "${input.productId}" in this tenant`));
  }

  await deps.authPort.initialize();
  const emailsQueued = input.sendEmail && input.mode !== 'test';
  const completed = await deps.enrollmentTransaction.run(async (transaction) => {
    const member = await ensureMember(tenant.id, input.email, { ...deps, members: transaction.members }, input.name, { requireExisting: input.mode === 'test' });
    if (!member.ok) return member;
    const grant = product.type === 'physical' ? { grantId: '', renewed: false } : await createOrRenewGrant(
      tenant.id,
      { mode: input.mode ?? 'live', memberId: member.value.id, productId: input.productId, expiresAt: input.expiresAt, source: input.source },
      { ...deps, grants: transaction.grants },
    );
    if (emailsQueued) {
      const queued = await queueEnrollmentWelcome(tenant, member.value, product, input.language, transaction.emailOutbox, deps);
      if (!queued.ok) return queued;
    }
    return ok({ member: member.value, grant });
  }, emailsQueued ? tenant.id : undefined);
  if (!completed.ok) return completed;
  const magicLink = emailsQueued && deps.exposeMagicLinks
    ? await deps.devMagicLinks.findByEmail(completed.value.member.email)
    : null;
  return ok({ memberId: completed.value.member.id, grantId: completed.value.grant.grantId, renewed: completed.value.grant.renewed, magicLink, emailsQueued });
};

const purchasePersonalizations = (lines: readonly OrderLine[]) => {
  const personalizations = lines.flatMap((line) => line.personalization === undefined ? [] : [{
    name: line.name, text: line.personalization.text, condition: line.personalization.condition,
  }]);
  return personalizations.length === 0 ? {} : { personalizations };
};

const purchaseProductTypes = (lines: readonly OrderLine[]) => {
  const productTypes = [...new Set(lines.flatMap((line) => line.productType === 'shipping' ? [] : [line.productType]))];
  return productTypes.length === 0 ? {} : { productTypes };
};

const queueEnrollmentMessage = async (
  tenant: Pick<Tenant, 'id' | 'name' | 'slug'>,
  member: Member,
  product: Product,
  inputLanguage: string | null,
  outbox: EmailOutboxRepository,
  deps: FulfillEnrollmentDeps,
  order?: Order,
  outboxId?: string,
) => {
  const tenantBaseUrl = await surfaceUrl(tenant, 'member', '/', deps.surfaceOrigins);
  const studioBaseUrl = await surfaceUrl(tenant, 'studio', '/', deps.surfaceOrigins);
  const settings = await deps.tenants.findSettings(tenant.id);
  const fallbackVat = order === undefined ? null : resolveOrderVat(order, settings);
  const fallbackRate = fallbackVat?.ok
    ? fallbackVat.treatment.kind === 'rate' ? fallbackVat.treatment.percent : 'exempt'
    : null;
  const productVat = resolveProductVat(product, settings);
  const amounts = allocatePaidOrderLineGross(order?.lines ?? [], order?.amountCents ?? 0);
  const language = resolveEmailLanguage(
    member.language,
    inputLanguage,
    settings?.defaultLanguage,
  );
  const downloadProductId = order?.lines?.find((line) => line.productType === 'digital_download')?.productId
    ?? (product.type === 'digital_download' ? product.id : undefined);
  const callbackURL = `${tenantBaseUrl}${downloadProductId === undefined ? 'start' : `my/course/${downloadProductId}`}`;
  const tokenIssuedAt = deps.clock.nowIso();
  const created = await deps.authPort.createEnrollmentMagicLink({
    email: member.email,
    callbackURL,
    baseUrl: tenantBaseUrl,
    tenantName: tenant.name,
    language,
  });
  const queued = await outbox.enqueue({
    owner: { memberId: member.id, contactId: null },
    id: outboxId ?? deps.ids.nextId(),
    tenantId: tenant.id,
    to: member.email,
    payload: {
      kind: 'welcome-sign-in',
      tokenIssuedAt,
      language,
      tenantName: tenant.name,
      actionUrl: created.url,
      productType: product.type,
      ...(order?.verificationToken === undefined ? {} : { purchase: {
        orderNumber: order.id,
        verificationUrl: orderVerificationUrl(studioBaseUrl, order.verificationToken),
        qrImageUrl: new URL(`/api/public/orders/qr/${order.verificationToken}`, tenantBaseUrl).toString(),
        lines: order.lines !== undefined && order.lines.length > 0
          ? order.lines.map(({ name, quantity, vatRate }, index) => ({ name, ...(quantity === undefined || quantity === 1 ? {} : { quantity }), grossCents: amounts[index] ?? 0, vatRate: vatRate ?? fallbackRate }))
          : [{ name: product.title, grossCents: order.amountCents, vatRate: productVat === null ? null : productVat.kind === 'rate' ? productVat.percent : 'exempt' }],
        currency: order.currency,
        totalCents: order.amountCents,
        ...(order.shipping == null ? {} : { delivery: orderDeliveryDetails(order.shipping) }),
        ...purchasePersonalizations(order.lines ?? []),
        ...purchaseProductTypes(order.lines ?? []),
        signInPageUrl: new URL('/login', tenantBaseUrl).toString(),
        contactUrl: emailContactUrl(settings, tenantBaseUrl),
      } }),
      ...(settings === null ? {} : { branding: emailBrandingFrom(settings, tenantBaseUrl) }),
    },
    now: deps.clock.nowIso(),
  });
  return queued;
};

export const queueEnrollmentWelcome = (
  tenant: Pick<Tenant, 'id' | 'name' | 'slug'>,
  member: Member,
  product: Product,
  language: string | null,
  outbox: EmailOutboxRepository,
  deps: FulfillEnrollmentDeps,
  order?: Order,
) => queueEnrollmentMessage(tenant, member, product, language, outbox, deps, order);

export const queueCheckoutConfirmation = async (
  tenant: Pick<Tenant, 'id' | 'name' | 'slug'>,
  member: Member,
  product: Product,
  language: string | null,
  outbox: EnrollmentEmailOutboxRepository,
  deps: FulfillEnrollmentDeps,
  order: Order,
): Promise<Result<boolean, AppError>> => {
  const outboxId = `checkout-confirmation:${tenant.id}:${order.id}`;
  if (await outbox.hasPurchaseConfirmation(tenant.id, { orderId: order.id, outboxId })) return ok(false);
  const queued = await queueEnrollmentMessage(tenant, member, product, language, outbox, deps, order, outboxId);
  return queued.ok ? ok(true) : queued;
};
