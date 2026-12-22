import {
  err,
  notFound,
  ok,
  setTenantSecretInputSchema,
  stripeModeFromKey,
  validation,
  type AppError,
  type Result,
  type SetTenantSecretInput,
  type StripeMode,
  type TenantSecret,
  type TenantSecretKey,
  type TenantSecretMasked,
} from '#core/domain/index.js';

import { tenantUrl, type TenantUrlDeps } from '../tenant-url.js';
import type { Ctx } from '../context.js';
import { authorizeTenant } from '../authorize.js';
import type {
  Clock,
  EffectiveEmailTransport,
  IdGenerator,
  MarketingSesCredentialResolver,
  PaymentSourceReader,
  SecretCrypto,
  SesOnboardingControlPlane,
  TenantSecretRepository,
  TenantSesSettingsRepository,
} from '../ports.js';
import { refreshTenantSesIdentityStatus } from './marketing-ses-onboarding.js';
import type { SesWebhookBaseUrlResolver } from './ses-webhook-url.js';

export interface TenantSecretDeps {
  tenantSecrets: TenantSecretRepository;
  secretCrypto: SecretCrypto;
  ids: IdGenerator;
  clock: Clock;
  sesIdentity?: {
    emailTransport: EffectiveEmailTransport;
    settings: TenantSesSettingsRepository;
    credentials: MarketingSesCredentialResolver;
    controlPlane: SesOnboardingControlPlane;
    webhookBaseUrl: SesWebhookBaseUrlResolver;
  };
}

const sesCredentialKeys = ['ses.accessKeyId', 'ses.secretAccessKey', 'ses.region'] as const;

const checkSesIdentityAfterCredentialSave = async (
  tenantId: string,
  key: TenantSecretKey,
  deps: TenantSecretDeps,
): Promise<void> => {
  const sesIdentity = deps.sesIdentity;
  if (sesIdentity === undefined || !sesCredentialKeys.some((candidate) => candidate === key)) return;
  try {
    const bundle = await sesIdentity.emailTransport.read(tenantId);
    if (bundle.source !== 'workspace' || !sesCredentialKeys.every((key) => bundle.secrets[key] !== undefined)) return;
    const settings = bundle.settings;
    if (settings === null || settings.identity.trim() === '') return;
    await refreshTenantSesIdentityStatus(
      tenantId,
      settings,
      { ...sesIdentity, emailTransport: sesIdentity.emailTransport, clock: deps.clock },
      bundle,
    );
  } catch {
    return;
  }
};

const masked = (secret: TenantSecret): TenantSecretMasked => ({
  key: secret.key,
  maskedPreview: secret.maskedPreview,
  updatedAt: secret.updatedAt,
});

const maskValue = (value: string): string => {
  const suffix = value.slice(-4);
  return `••••${suffix}`;
};

export const buildTenantSecret = (
  tenantId: string,
  key: TenantSecretKey,
  value: string,
  deps: Pick<TenantSecretDeps, 'secretCrypto' | 'ids' | 'clock'>,
): TenantSecret => ({
  id: deps.ids.nextId(),
  tenantId,
  key,
  ...deps.secretCrypto.encrypt(value),
  maskedPreview: key === 'analyticsMetaCapiAccessToken' ? 'configured' : maskValue(value),
  updatedAt: deps.clock.nowIso(),
});

export const setTenantSecret = async (
  ctx: Ctx,
  input: SetTenantSecretInput,
  deps: TenantSecretDeps,
): Promise<Result<TenantSecretMasked, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:write', { shopManagementKeyGrant: { secretKey: input.key } });
  if (!tenant.ok) return tenant;
  const parsed = setTenantSecretInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid tenant secret', parsed.error.flatten()));
  if (parsed.data.key === 'stripe.restrictedKey' || parsed.data.key === 'stripe.testRestrictedKey') {
    const expected = parsed.data.key === 'stripe.testRestrictedKey' ? 'test' : 'live';
    if (stripeModeFromKey(parsed.data.value) !== expected) {
      return err(validation(`The Stripe ${expected} slot requires a ${expected} restricted key`));
    }
    await deps.tenantSecrets.delete(tenant.value, expected === 'test' ? 'stripe.testPublishableKey' : 'stripe.publishableKey');
  }
  if (parsed.data.key === 'stripe.publishableKey' || parsed.data.key === 'stripe.testPublishableKey') {
    return err(validation('Configure the Stripe key pair together'));
  }
  const stored = await deps.tenantSecrets.upsert(
    tenant.value,
    buildTenantSecret(tenant.value, parsed.data.key, parsed.data.value, deps),
  );
  await checkSesIdentityAfterCredentialSave(tenant.value, parsed.data.key, deps);
  return ok(masked(stored));
};

export interface TenantSecretsView {
  secrets: TenantSecretMasked[];
  stripeMode: StripeMode | null;
  stripeWebhookUrl: string;
  stripeElementsEnabled?: boolean;
  stripeTestLastEventAt: string | null;
}

const readStripeMode = (rows: TenantSecret[], secretCrypto: SecretCrypto): StripeMode | null => {
  const stored = rows.find((row) => row.key === 'stripe.restrictedKey');
  if (stored === undefined) return null;
  const decrypted = secretCrypto.decrypt(stored);
  if (!decrypted.ok) return null;
  return stripeModeFromKey(decrypted.value);
};

export const stripeWebhookUrl = (
  tenantSlug: string | null,
  tenantId: string,
  deps: TenantUrlDeps,
): string => tenantUrl(tenantSlug, `/api/webhooks/stripe/${encodeURIComponent(tenantId)}`, deps);

export type TenantSecretsViewDeps = TenantSecretDeps & TenantUrlDeps & { paymentSource: PaymentSourceReader; stripeElementsEnabled?: boolean };

export const getTenantSecretsMasked = async (
  ctx: Ctx,
  deps: TenantSecretsViewDeps,
): Promise<Result<TenantSecretsView, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:read');
  if (!tenant.ok) return tenant;
  const [rows, livePaymentSource] = await Promise.all([
    deps.tenantSecrets.listByTenant(tenant.value),
    deps.paymentSource.read(tenant.value, 'live'),
  ]);
  return ok({
    secrets: rows.filter((row) => !row.key.startsWith('furgonetka.')).map(masked),
    stripeTestLastEventAt: rows.find((row) => row.key === 'stripe.testLastEventAt')?.updatedAt ?? null,
    ...(deps.stripeElementsEnabled ? { stripeElementsEnabled: true } : {}),
    stripeMode: livePaymentSource.source === 'workspace' ? readStripeMode(rows, deps.secretCrypto) : livePaymentSource.keyMode,
    stripeWebhookUrl: stripeWebhookUrl(ctx.identity.tenantSlug, tenant.value, deps),
  });
};

export const deleteTenantSecret = async (
  ctx: Ctx,
  key: TenantSecretKey,
  deps: TenantSecretDeps,
): Promise<Result<{ key: TenantSecretKey }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:write', { shopManagementKeyGrant: { secretKey: key } });
  if (!tenant.ok) return tenant;
  if (key.startsWith('furgonetka.')) return err(validation('Use the Furgonetka configuration flow'));
  if (key === 'telemetry.mongodb') return err(validation('Use the telemetry disconnect flow'));
  if (!(await deps.tenantSecrets.delete(tenant.value, key))) {
    return err(notFound(`No secret "${key}" in this tenant`));
  }
  if (key === 'stripe.restrictedKey' || key === 'stripe.testRestrictedKey') {
    await deps.tenantSecrets.delete(tenant.value, key === 'stripe.testRestrictedKey' ? 'stripe.testPublishableKey' : 'stripe.publishableKey');
  }
  return ok({ key });
};
