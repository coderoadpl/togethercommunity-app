import type { Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';

import { API_PATHS, TENANT_HEADER, checkoutTestTokenRedeemInputSchema } from '#core/contract/index.js';
import { CHECKOUT_TEST_MARKER_TTL_MS, checkoutTestMarkerCookieName, err, notFound, ok, tenantNotFound } from '#core/domain/index.js';
import { CHECKOUT_TEST_TOKEN_REFUSAL, readCheckoutTestMarker, redeemCheckoutTestToken, resolveTenant } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import type { AppDeps } from './composition.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';

type CheckoutTestPurchaseRouteDeps = Pick<AppDeps,
  | 'checkoutTestTokens' | 'checkoutTestTokenCodec' | 'secretCrypto' | 'clock' | 'ids' | 'secureCookies' | 'tenantAccess'
  | 'tenants' | 'tenantDomains' | 'appBaseUrl' | 'baseDomain' | 'platformHost' | 'singleTenantMode'>;

const requestHostHeader = (c: Context<AppVars>): string => (c.req.header('host') ?? '').toLowerCase();

export const requestHost = (c: Context<AppVars>): string => {
  try {
    return new URL(`http://${requestHostHeader(c)}`).hostname;
  } catch {
    return '';
  }
};

export const isRequestHostOrigin = (c: Context<AppVars>, origin: string): boolean => {
  try {
    return new URL(origin).host.toLowerCase() === requestHostHeader(c);
  } catch {
    return false;
  }
};

const sameOriginRequest = (c: Context<AppVars>): boolean => {
  const origin = c.req.header('origin');
  return origin !== undefined && isRequestHostOrigin(c, origin);
};

export const checkoutTestMarkerBuyer = async (
  c: Context<AppVars>,
  tenantId: string,
  deps: Pick<AppDeps, 'secretCrypto' | 'clock' | 'secureCookies' | 'tenantAccess'>,
): Promise<{ email: string } | null> => {
  if (c.get('impersonation') !== undefined) return null;
  return readCheckoutTestMarker(getCookie(c, checkoutTestMarkerCookieName(deps.secureCookies)), { tenantId, host: requestHost(c) }, deps);
};

export const clearCheckoutTestMarker = (c: Context<AppVars>, deps: Pick<AppDeps, 'secureCookies'>): void => {
  const name = checkoutTestMarkerCookieName(deps.secureCookies);
  if (getCookie(c, name) !== undefined) deleteCookie(c, name, { path: '/', secure: deps.secureCookies });
};

export const clearCheckoutTestModes = (c: Context<AppVars>, deps: Pick<AppDeps, 'secureCookies'>): void => {
  if (getCookie(c, 'together_stripe_test') !== undefined) deleteCookie(c, 'together_stripe_test', { path: '/' });
  clearCheckoutTestMarker(c, deps);
};

export const registerCheckoutTestPurchaseRoute = (app: Hono<AppVars>, deps: CheckoutTestPurchaseRouteDeps): void => {
  app.post(API_PATHS.checkoutTestTokenRedeem, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respond(tenant);
    if (!tenant.value) return respond(err(tenantNotFound()));
    const parsed = checkoutTestTokenRedeemInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success || !sameOriginRequest(c)) return respond(err(notFound(CHECKOUT_TEST_TOKEN_REFUSAL)));
    const redeemed = await redeemCheckoutTestToken({ tenantId: tenant.value.tenant.id, host: requestHost(c), token: parsed.data.token }, deps);
    if (!redeemed.ok) return respond(redeemed);
    c.res = respond(ok({ enabled: true as const, expiresAt: redeemed.value.expiresAt }));
    setCookie(c, checkoutTestMarkerCookieName(deps.secureCookies), redeemed.value.marker, {
      httpOnly: true, secure: deps.secureCookies, sameSite: 'Strict', path: '/', maxAge: CHECKOUT_TEST_MARKER_TTL_MS / 1000,
    });
    return c.res;
  });
};
