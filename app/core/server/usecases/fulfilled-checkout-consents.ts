import { err, validation, ok, type AppError, type Result, type Order, type Tenant } from '#core/domain/index.js';

import type { CheckoutConsentCaptureRepository, ConsentDefinitionRepository, PaymentTransactionPort, PaymentWebhookEvent, TokenGenerator } from '../ports.js';
import { recordCheckoutMarketingConsents } from './marketing-email.js';
import { enforceTermsConsent, type TermsConsentDeps } from './terms-consent.js';

export interface FulfilledCheckoutConsentDeps extends Pick<TermsConsentDeps, 'tenants' | 'ids' | 'clock'> {
  consentTokens: TokenGenerator;
  checkoutConsentCaptures?: CheckoutConsentCaptureRepository;
  marketing?: { definitions: ConsentDefinitionRepository };
}

export const recordFulfilledCheckoutConsents = async (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  order: Pick<Order, 'id' | 'productId'>,
  deps: FulfilledCheckoutConsentDeps,
  transaction: Parameters<Parameters<PaymentTransactionPort['run']>[0]>[0],
): Promise<Result<boolean, AppError>> => {
  if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') {
    return ok(false);
  }
  const checkout = event.checkoutSession;
  const captureId = checkout?.metadata.checkoutConsentCaptureId;
  if (checkout === null || captureId === undefined || captureId === null) return ok(false);
  const tenants = transaction.webhookReads?.tenants ?? deps.tenants;
  const marketing = transaction.webhookReads?.marketing ?? deps.marketing;
  const captures = transaction.checkoutConsentCaptures ?? deps.checkoutConsentCaptures;
  const capture = await captures?.findById(tenant.id, captureId);
  if (capture === null || capture === undefined) return err(validation('Checkout consent capture is missing'));
  const email = checkout.email ?? checkout.metadata.memberEmail;
  if (capture.termsAccepted && capture.termsUrl !== undefined && capture.privacyUrl !== undefined) {
    await transaction.consents.record(tenant.id, {
      id: deps.ids.nextId(), tenantId: tenant.id, userId: null, email, source: 'checkout',
      termsUrl: capture.termsUrl, privacyUrl: capture.privacyUrl, acceptedAt: deps.clock.nowIso(),
    });
  } else {
    const terms = await enforceTermsConsent(tenant.id, {
      accepted: capture.termsAccepted,
      userId: null,
      email,
      source: 'checkout',
    }, { ...deps, tenants, consents: transaction.consents });
    if (!terms.ok) return terms;
  }
  if (email === null || capture.selectedDefinitionIds.length === 0) return ok(false);
  if (marketing === undefined) return err(validation('Checkout marketing consent is not configured'));
  const recorded = await recordCheckoutMarketingConsents({
    identity: {
      userId: 'checkout',
      email: 'checkout@invalid.test',
      name: 'Checkout',
      emailVerified: true,
      tenantAccess: 'none',
      tenantId: tenant.id,
      tenantSlug: tenant.slug,
      tenantName: tenant.name,
      staffRole: null,
      memberId: null,
      image: null,
      memberDisplayName: null,
      memberBannedAt: null,
      memberDmOptOutAt: null,
      memberLanguage: null,
      memberVideoAutoplay: false,
    },
  }, {
    email,
    selectedDefinitionIds: capture.selectedDefinitionIds,
    attachedDefinitionIds: capture.attachedDefinitionIds,
    evidence: {
      collectedAt: capture.collectedAt,
      proofRef: `product:${order.productId};order:${order.id}`,
      ...(capture.ip === undefined ? {} : { ip: capture.ip }),
      ...(capture.userAgent === undefined ? {} : { userAgent: capture.userAgent }),
    },
    confirmationBaseUrl: capture.confirmationBaseUrl,
  }, {
    definitions: marketing.definitions,
    consents: transaction.marketingConsents,
    confirmations: transaction.confirmations,
    members: transaction.members,
    tenants,
    outbox: transaction.emailOutbox,
    ids: deps.ids,
    tokens: deps.consentTokens,
    clock: deps.clock,
  });
  return recorded.ok ? ok(recorded.value.pendingConfirmations > 0) : recorded;
};
