import {
  computeTenantSetupReadiness,
  ok,
  resolveTenantLogo,
  type AppError,
  type Result,
  type TenantSecret,
  type TenantSecretKey,
  type TenantSetupReadiness,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import { authorizeTenant } from '../authorize.js';
import { tenantLegalUrls } from './terms-consent.js';
import { organizationPaymentsReady } from './payment-source.js';
import type {
  PaymentSourceReader,
  SpaceRepository,
  TenantRepository,
  TenantSecretRepository,
  EffectiveEmailTransport,
} from '../ports.js';

export interface TenantSetupReadinessDeps {
  tenants: Pick<TenantRepository, 'findSettings'>;
  tenantSecrets: Pick<TenantSecretRepository, 'listByTenant'>;
  paymentSource: PaymentSourceReader;
  spaces: Pick<SpaceRepository, 'list'>;
  emailTransport: EffectiveEmailTransport;
}

export const getTenantSetupReadiness = async (
  ctx: Ctx,
  deps: TenantSetupReadinessDeps,
): Promise<Result<TenantSetupReadiness, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:onboarding:read');
  if (!tenant.ok) return tenant;
  const tenantId = tenant.value;

  const [settings, secrets, livePaymentSource, spaces, emailStatus] = await Promise.all([
    deps.tenants.findSettings(tenantId),
    deps.tenantSecrets.listByTenant(tenantId),
    deps.paymentSource.read(tenantId, 'live'),
    deps.spaces.list(tenantId),
    deps.emailTransport.status(tenantId),
  ]);

  const stored = new Set(secrets.map((secret: TenantSecret) => secret.key));
  const has = (key: TenantSecretKey): boolean => stored.has(key);

  const invoicingProvider = settings?.invoicingProvider ?? null;

  return ok(
    computeTenantSetupReadiness({
      stripeConfigured: livePaymentSource.source === 'workspace'
        ? has('stripe.restrictedKey') && has('stripe.webhookSecret')
        : organizationPaymentsReady(livePaymentSource),
      emailSendingConfigured: emailStatus.emailSendingConfigured,
      storageConfigured: has('s3.configuration'),
      legalTermsConfigured: tenantLegalUrls(settings) !== null,
      publicHomeConfigured: spaces.some((space) => space.publicReadOnly),
      billingPortalConfigured: (settings?.billingPortalUrl ?? null) !== null,
      videoConfigured: has('bunny.apiKey') && (settings?.bunnyStreamLibraryId ?? null) !== null,
      brandingConfigured:
        (settings === null ? null : resolveTenantLogo(settings, 'light')) !== null
        && (settings?.accentColor ?? null) !== null,
      invoicingConfigured:
        invoicingProvider === 'ksef'
          ? has('ksef.token') && has('ksef.contextNip')
          : invoicingProvider === 'ifirma'
            && has('ifirma.invoiceApiKey')
            && has('ifirma.username'),
    }),
  );
};
