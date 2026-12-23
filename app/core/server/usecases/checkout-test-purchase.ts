import {
  CHECKOUT_TEST_MARKER_TTL_MS,
  CHECKOUT_TEST_TOKEN_FRAGMENT,
  CHECKOUT_TEST_TOKEN_RETENTION_MS,
  CHECKOUT_TEST_TOKEN_TTL_MS,
  checkoutTestMarkerPayloadSchema,
  checkoutTestTokenSchema,
  err,
  forbidden,
  internal,
  notFound,
  ok,
  stripeTestSessionEncryptedSchema,
  validation,
  type AppError,
  type Result,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { CheckoutTestTokenCodec, CheckoutTestTokenRepository } from '../checkout-test-purchase-ports.js';
import type { Ctx } from '../context.js';
import type { Clock, IdGenerator, SecretCrypto, TenantAccessReader } from '../ports.js';
import { resolveSurfaceOrigin, type SurfaceOriginDeps } from '../surface-origin.js';

export const CHECKOUT_TEST_TOKEN_REFUSAL = 'This test purchase link is not valid';
export const CHECKOUT_TEST_TOKEN_SHARED_HOST = 'Test purchase links are only for a Checkout host separate from Studio';

export interface CheckoutTestPurchaseDeps {
  checkoutTestTokens: CheckoutTestTokenRepository;
  checkoutTestTokenCodec: CheckoutTestTokenCodec;
  secretCrypto: SecretCrypto;
  clock: Clock;
  ids: IdGenerator;
}

const normalizeHost = (host: string): string => host.trim().toLowerCase();

export const mintCheckoutTestToken = async (
  ctx: Ctx,
  input: { productId: string; studioHost: string },
  deps: CheckoutTestPurchaseDeps & {
    products: { findById(tenantId: string, productId: string): Promise<{ id: string } | null> };
    surfaceOrigins: SurfaceOriginDeps;
  },
): Promise<Result<{ url: string; expiresAt: string }, AppError>> => {
  const tenantId = authorizeTenant(ctx, 'product:write');
  if (!tenantId.ok) return tenantId;
  if (ctx.identity.staffRole === null || ctx.impersonation !== undefined || ctx.machineActor !== undefined) return err(forbidden());
  const product = await deps.products.findById(tenantId.value, input.productId);
  if (product === null) return err(notFound('Product not found'));
  const origin = await resolveSurfaceOrigin({ id: tenantId.value, slug: ctx.identity.tenantSlug }, 'checkout', deps.surfaceOrigins);
  const checkoutHost = normalizeHost(new URL(origin).hostname);
  const studioHost = normalizeHost(input.studioHost);
  if (studioHost === '' || checkoutHost === studioHost) return err(validation(CHECKOUT_TEST_TOKEN_SHARED_HOST));
  const now = Date.parse(deps.clock.nowIso());
  const expiresAt = new Date(now + CHECKOUT_TEST_TOKEN_TTL_MS).toISOString();
  const { token, tokenHash } = deps.checkoutTestTokenCodec.issue();
  await deps.checkoutTestTokens.create(tenantId.value, {
    id: deps.ids.nextId(),
    tenantId: tenantId.value,
    checkoutHost,
    userId: ctx.identity.userId,
    email: ctx.identity.email,
    tokenHash,
    createdAt: new Date(now).toISOString(),
    expiresAt,
  });
  const fragment = new URLSearchParams({ [CHECKOUT_TEST_TOKEN_FRAGMENT]: token });
  return ok({ url: `${origin}/checkout/${encodeURIComponent(product.id)}#${fragment.toString()}`, expiresAt });
};

export const redeemCheckoutTestToken = async (
  input: { tenantId: string; host: string; token: unknown },
  deps: CheckoutTestPurchaseDeps,
): Promise<Result<{ marker: string; expiresAt: string }, AppError>> => {
  const refusal = err(notFound(CHECKOUT_TEST_TOKEN_REFUSAL));
  const token = checkoutTestTokenSchema.safeParse(input.token);
  if (!token.success) return refusal;
  const nowIso = deps.clock.nowIso();
  const host = normalizeHost(input.host);
  const grant = await deps.checkoutTestTokens.redeem(input.tenantId, {
    tokenHash: deps.checkoutTestTokenCodec.digest(token.data),
    checkoutHost: host,
    now: nowIso,
  });
  if (grant === null) return refusal;
  const expiresAt = Date.parse(nowIso) + CHECKOUT_TEST_MARKER_TTL_MS;
  const marker = deps.secretCrypto.encrypt(JSON.stringify(checkoutTestMarkerPayloadSchema.parse({
    purpose: 'checkout-test-marker',
    tenantId: grant.tenantId,
    host,
    userId: grant.userId,
    email: grant.email,
    expiresAt,
  })));
  return ok({ marker: JSON.stringify(marker), expiresAt: new Date(expiresAt).toISOString() });
};

const parseJson = (value: string): unknown => {
  try { return JSON.parse(value); } catch { return undefined; }
};

export const readCheckoutTestMarker = async (
  cookie: string | undefined,
  scope: { tenantId: string; host: string },
  deps: Pick<CheckoutTestPurchaseDeps, 'secretCrypto' | 'clock'> & { tenantAccess: Pick<TenantAccessReader, 'findStaffGrant'> },
): Promise<{ email: string } | null> => {
  if (cookie === undefined) return null;
  const encrypted = stripeTestSessionEncryptedSchema.safeParse(parseJson(cookie));
  if (!encrypted.success) return null;
  const decrypted = deps.secretCrypto.decrypt(encrypted.data);
  if (!decrypted.ok) return null;
  const marker = checkoutTestMarkerPayloadSchema.safeParse(parseJson(decrypted.value));
  if (!marker.success || marker.data.tenantId !== scope.tenantId || marker.data.host !== normalizeHost(scope.host)) return null;
  if (marker.data.expiresAt <= Date.parse(deps.clock.nowIso())) return null;
  const grant = await deps.tenantAccess.findStaffGrant(marker.data.userId, { tenantId: scope.tenantId });
  return grant === null ? null : { email: marker.data.email };
};

export const purgeExpiredCheckoutTestTokens = async (
  deps: Pick<CheckoutTestPurchaseDeps, 'checkoutTestTokens' | 'clock'>,
): Promise<Result<{ purged: number }, AppError>> => {
  const cutoff = new Date(Date.parse(deps.clock.nowIso()) - CHECKOUT_TEST_TOKEN_RETENTION_MS).toISOString();
  try {
    return ok({ purged: await deps.checkoutTestTokens.purgeExpiredBefore(cutoff) });
  } catch (cause) {
    return err(internal(cause instanceof Error ? cause.message : String(cause)));
  }
};
