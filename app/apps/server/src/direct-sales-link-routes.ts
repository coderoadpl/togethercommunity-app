import type { Hono } from 'hono';

import { API_PATHS, HTTP_STATUS_BY_ERROR_CODE, salesLinkContracts, TENANT_HEADER } from '#core/contract/index.js';
import { attributionFields, attributionFromSearchParams, attributionToSearchParams, CHECKOUT_TERMS_ON_PAGE, CHECKOUT_TERMS_PARAM, COUPON_CODE_MAX_LENGTH, err, forbidden, internal, isStripeTermsUrlMissing, normalizeCouponCode, ok, requiresWorkspaceCheckout, resolveCancelReturnUrl, resolveCheckoutBranding, currencyParameterSchema, tenantNotFound, validation, type Attribution } from '#core/domain/index.js';
import { createDirectSalesLinkCheckout, getPublicSalesLink, resolveDirectSalesLinkCoupon, resolveSurfaceOrigin, resolveTenant, workspaceReturnOrigins } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import type { AppDeps } from './composition.js';
import { formatDirectSalesLinkMoney } from './direct-sales-link-money.js';
import { directSalesLinkCopy, renderDirectSalesLinkPage } from './direct-sales-link-page.js';
import { buyerFacingPayment } from './buyer-payment.js';
import { claimCouponPreview } from './public-rate-limit.js';
import { storableParameter } from './public-request-text.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';
import { SOCIAL_CRAWLER_PATTERN } from './social-preview.js';
import { surfaceDocumentResponse } from './surface-document-guard.js';

const togetherCheckoutUrl = (
  baseUrl: string,
  slug: string,
  input: { attribution?: Attribution | undefined; currency?: string | undefined; couponCode?: string | undefined; returnUrl?: string | undefined },
): string => {
  const query = attributionToSearchParams(input.attribution);
  if (input.currency !== undefined) query.set('currency', input.currency);
  if (input.couponCode !== undefined && input.couponCode !== '') query.set('code', input.couponCode);
  if (input.returnUrl !== undefined) query.set('return', input.returnUrl);
  query.set('checkout', 'together');
  query.set(CHECKOUT_TERMS_PARAM, CHECKOUT_TERMS_ON_PAGE);
  return `${baseUrl}/offer/${encodeURIComponent(slug)}?${query}`;
};

export const registerDirectSalesLinkRoutes = (app: Hono<AppVars>, deps: AppDeps): void => {
  app.get('/offer/:slug', async (c, next) => {
    const crawler = SOCIAL_CRAWLER_PATTERN.test(c.req.header('user-agent') ?? '');
    const status = c.req.query('status');
    if (!crawler && (status === 'success' || status === 'cancelled')) {
      await next();
      return;
    }
    const resolved = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!resolved.ok) return respond(resolved);
    if (resolved.value === null) return respond(err(tenantNotFound()));
    const surfaceAnswer = await surfaceDocumentResponse(c, resolved.value, deps);
    if (surfaceAnswer !== null) return surfaceAnswer;
    if (deps.salesLinkManagement === undefined) return respond(err(internal('Sales links are unavailable')));
    const tenant = resolved.value.tenant;
    const slug = c.req.param('slug');
    const currencyQuery = currencyParameterSchema.safeParse(c.req.queries('currency') ?? []);
    const currency = currencyQuery.success ? currencyQuery.data : undefined;
    const offer = currencyQuery.success ? await getPublicSalesLink(tenant.id, slug, deps.salesLinkManagement, [], currency) : err(validation('Invalid sales-link query'));
    const settings = await deps.tenants.findSettings(tenant.id);
    const baseUrl = await resolveSurfaceOrigin(resolved.value.tenant, 'checkout', deps.surfaceOrigins);
    const requestedReturnUrl = c.req.query('return');
    const link = requestedReturnUrl === undefined ? null : await deps.salesLinkManagement.salesLinks.findBySlug(tenant.id, slug);
    const workspaceOrigins = requestedReturnUrl === undefined ? [] : await workspaceReturnOrigins(tenant.id, settings, deps);
    const returnUrl = requestedReturnUrl !== undefined && resolveCancelReturnUrl(link?.cancelReturnUrl, requestedReturnUrl, workspaceOrigins) === requestedReturnUrl
      ? requestedReturnUrl : undefined;
    const page = {
      attribution: attributionFromSearchParams(new URLSearchParams(new URL(c.req.url).search)),
      heading: offer.ok ? offer.value.salesLink.heading : directSalesLinkCopy(settings?.defaultLanguage ?? 'en').offerUnavailableTitle,
      description: offer.ok ? offer.value.salesLink.description : '',
      tenantName: tenant.name,
      branding: settings === null ? undefined : resolveCheckoutBranding(settings, baseUrl),
      faviconUrl: settings?.faviconUrl ?? null,
      canonicalUrl: `${baseUrl}/offer/${encodeURIComponent(slug)}`,
      language: settings?.defaultLanguage ?? 'en',
      endpoint: API_PATHS.directSalesLinkCheckout.replace(':slug', encodeURIComponent(slug)),
      ...(returnUrl === undefined ? {} : { returnUrl }),
      ...(currency === undefined ? {} : { currency }),
      crawler,
      nonce: c.get('secureHeadersNonce') ?? '',
      homeUrl: `${baseUrl}/`,
      offerKnown: offer.ok,
      total: offer.ok ? { cents: offer.value.totalCents, currency: offer.value.currency } : undefined,
    };
    const headers = { 'cache-control': 'no-store', vary: 'User-Agent' };
    if (!offer.ok) return new Response(renderDirectSalesLinkPage({ ...page, mode: 'live', error: currencyQuery.success ? 'unavailable' : 'invalidCurrency' }), {
      status: HTTP_STATUS_BY_ERROR_CODE[offer.error.code], headers: { ...headers, 'content-type': 'text/html; charset=UTF-8' },
    });
    const products = await deps.products.findByIds(tenant.id, offer.value.lines.map((line) => line.productId));
    const missingLegal = settings?.termsUrl == null || settings.privacyUrl === null;
    if (!crawler && !missingLegal && c.req.query('checkout') === 'together') {
      await next();
      return;
    }
    const variantChoice = offer.value.lines.some((line) => line.variants.length >= 2);
    if (!crawler && offer.value.soldOut && !(variantChoice && !missingLegal)) return new Response(renderDirectSalesLinkPage({ ...page, mode: 'live', error: 'soldOut' }), {
      status: HTTP_STATUS_BY_ERROR_CODE.sold_out, headers: { ...headers, 'content-type': 'text/html; charset=UTF-8' },
    });
    const code = c.req.query('code');
    const couponCode = code === undefined ? undefined : normalizeCouponCode(storableParameter(code));
    const couponTooLong = couponCode !== undefined && couponCode.length > COUPON_CODE_MAX_LENGTH;
    const previewAllowed = !crawler && !missingLegal && couponCode !== undefined && (couponTooLong || await claimCouponPreview(c, tenant.id, deps));
    const coupon = previewAllowed && !couponTooLong
      ? await resolveDirectSalesLinkCoupon(tenant.id, { slug, couponCode, ...(currency === undefined ? {} : { currency }) }, deps) : undefined;
    if (coupon !== undefined && !coupon.ok) deps.logger.warn(`[direct-checkout] Coupon preview unavailable tenant=${tenant.id}: ${coupon.error.message}`);
    const couponDecision = coupon?.ok ? coupon.value : undefined;
    if (!page.crawler && !missingLegal && (couponDecision?.kind === 'together' || variantChoice || products.some(requiresWorkspaceCheckout))) {
      const query = new URLSearchParams(new URL(c.req.url).search);
      if (returnUrl === undefined) query.delete('return');
      else query.set('return', returnUrl);
      query.set('checkout', 'together');
      return c.redirect(`/offer/${encodeURIComponent(slug)}?${query}`, 302);
    }
    if (missingLegal) deps.logger.warn(`[direct-checkout] Sales link unavailable until terms and privacy URLs are configured tenant=${tenant.id} slug=${slug}`);
    c.set('signupRedirectOrigin', 'https://checkout.stripe.com');
    return c.html(renderDirectSalesLinkPage({
      ...page,
      mode: 'live',
      ...(!crawler && couponCode !== undefined && !couponTooLong ? { couponCode } : {}),
      ...(couponDecision?.kind === 'applied' ? { coupon: couponDecision.breakdown }
        : previewAllowed && (couponDecision?.kind === 'invalid' || couponTooLong) ? { coupon: null } : {}),
      ...(missingLegal ? { error: 'unavailable' as const } : {}),
    }), missingLegal ? 503 : 200, headers);
  });

  app.post(API_PATHS.directSalesLinkCheckout, async (c) => {
    if (SOCIAL_CRAWLER_PATTERN.test(c.req.header('user-agent') ?? '')) return respond(err(forbidden('Checkout is unavailable to crawlers')));
    const resolved = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!resolved.ok) return respond(resolved);
    if (resolved.value === null) return respond(err(tenantNotFound()));
    const contentType = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase();
    const form = contentType === 'application/x-www-form-urlencoded';
    if (!form && contentType !== 'application/json') return c.body(null, 415);
    const origin = c.req.header('origin');
    if (origin !== undefined && (!URL.canParse(origin) || new URL(origin).host !== (c.req.header('host') ?? new URL(c.req.url).host))) return respond(err(forbidden('Checkout must start from this workspace')));
    const formFields = form ? new URLSearchParams(await c.req.text()) : null;
    if (formFields !== null && !currencyParameterSchema.safeParse(formFields.getAll('currency')).success) return respond(err(validation('Invalid checkout payload')));
    const parsed = salesLinkContracts.directSalesLinkCheckout.input.safeParse(formFields === null ? await readJson(c.req.raw) : {
      ...Object.fromEntries([...formFields].filter(([key]) => !Object.values(attributionFields).some((parameter) => parameter === key))),
      attribution: attributionFromSearchParams(formFields),
    });
    if (!parsed.success) return respond(err(validation('Invalid checkout payload')));
    const baseUrl = await resolveSurfaceOrigin(resolved.value.tenant, 'checkout', deps.surfaceOrigins);
    const slug = c.req.param('slug') ?? '';
    const created = await createDirectSalesLinkCheckout(resolved.value.tenant, baseUrl, {
      slug,
      ...(parsed.data.couponCode === undefined ? {} : { couponCode: parsed.data.couponCode }),
      ...(parsed.data.currency === undefined ? {} : { currency: parsed.data.currency }),
      ...(parsed.data.attribution === undefined ? {} : { attribution: parsed.data.attribution }),
      ...(parsed.data.returnUrl === undefined ? {} : { returnUrl: parsed.data.returnUrl }),
      termsAcceptanceMessage: (legal, language) => directSalesLinkCopy(language).termsAcceptanceMessage(legal),
      couponDisclosureMessage: (breakdown, language) => directSalesLinkCopy(language).couponLowestPrice(
        formatDirectSalesLinkMoney(language, breakdown.lowestPriceLast30DaysCents, breakdown.currency),
      ),
    }, { ...deps, payment: buyerFacingPayment(deps.payment, deps.logger) });
    const termsRefused = !created.ok && isStripeTermsUrlMissing(created.error);
    if (termsRefused) deps.logger.warn(`[direct-checkout] Stripe refused to collect the terms without a Dashboard terms URL; sending the buyer to the workspace checkout page tenant=${resolved.value.tenant.id}`);
    const result = termsRefused ? ok({ url: togetherCheckoutUrl(baseUrl, slug, parsed.data) }) : created;
    if (!result.ok) return respond(result);
    const output = salesLinkContracts.directSalesLinkCheckout.output.safeParse(result.value);
    if (!output.success) return respond(err(internal('Checkout response does not match the contract')));
    if (form) {
      c.set('signupRedirectOrigin', new URL(output.data.url).origin);
      c.res = c.redirect(output.data.url, 303);
    } else {
      c.res = respond({ ok: true, value: output.data }, { headers: { 'cache-control': 'no-store' } });
    }
    return c.res;
  });
};
