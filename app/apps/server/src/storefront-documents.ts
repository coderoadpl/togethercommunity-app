import { createHash, randomUUID } from 'node:crypto';

import { CART_LINES_PARAM, currencyParameterSchema, parseCartLinesParam } from '#core/domain/index.js';
import { storefrontSalesLinkPath } from '#core/domain/storefront-discovery.js';
import { storefrontCheckoutAddress, storefrontQuantity, storefrontQuantityRefusal } from '#core/domain/storefront-product.js';
import { parseSalesLinkVariantParams, SALES_LINK_VARIANT_PARAM } from '#core/domain/sales-link-variants.js';
import { storableText } from '#core/domain/storable-text.js';
import { storefrontCheckoutUrl } from '#core/domain/storefront-sales-link.js';
import { storefrontBrandStylesheet, storefrontShell } from '#core/domain/storefront-shell.js';
import { storefrontProductSlug } from '#core/domain/surface-path.js';
import {
  getStorefrontCart,
  getStorefrontCatalogue,
  getStorefrontProduct,
  getStorefrontSalesLink,
  readStorefrontImage,
  type SalesLinkDeps,
  type StorefrontCatalogueDeps,
  type StorefrontImageDeps,
} from '#core/server/index.js';

import { respond } from './respond.js';
import { renderStorefrontPage, type StorefrontPage } from './storefront-pages.js';
import type { StorefrontDocumentRenderer, StorefrontDocumentRequest } from './surface-document-guard.js';

const shellOf = (request: StorefrontDocumentRequest) =>
  storefrontShell({ name: request.tenant.name, settings: request.settings, host: request.host });

const renderPage = (request: StorefrontDocumentRequest, page: StorefrontPage, nonce: string): string =>
  renderStorefrontPage({ shell: shellOf(request), page, cataloguePath: request.cataloguePath, storefront: request.storefront, nonce });

const pageResponse = (request: StorefrontDocumentRequest, page: StorefrontPage): Response =>
  new Response(renderPage(request, page, request.nonce), {
    status: page.kind === 'not_found' ? 404 : 200,
    headers: { 'content-type': 'text/html; charset=UTF-8', 'cache-control': 'no-store' },
  });

const digest = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 32);

const pageVersion = (request: StorefrontDocumentRequest, page: StorefrontPage): string => {
  const { tenant, host, checkoutOrigin } = request;
  return `"storefront-${tenant.id}-${String(tenant.contentVersion)}-${digest(JSON.stringify([host, checkoutOrigin, renderPage(request, page, '')]))}`;
};

const heldCopy = (ifNoneMatch: string | null, version: string): string | null =>
  (ifNoneMatch ?? '').split(',')
    .map((tag) => tag.trim().replace(/^W\//u, ''))
    .find((tag) => tag.startsWith(version) && /^\.[0-9a-f]{32}"$/u.test(tag.slice(version.length))) ?? null;

const browserCopyResponse = (request: StorefrontDocumentRequest, page: StorefrontPage): Response => {
  const version = pageVersion(request, page);
  const held = heldCopy(request.ifNoneMatch, version);
  // Every copy carries its own nonce, so only the browser that asked may keep it, and the tag names the copy: a 304, which sends no policy, confirms that copy alone.
  const headers = {
    'cache-control': 'private, max-age=30',
    vary: 'Host, x-tenant',
    etag: `W/${held ?? `${version}.${digest(request.nonce)}"`}`,
  };
  return held === null
    ? new Response(renderPage(request, page, request.nonce), { status: 200, headers: { ...headers, 'content-type': 'text/html; charset=UTF-8' } })
    : new Response(null, { status: 304, headers });
};

const stylesheetResponse = (request: StorefrontDocumentRequest): Response =>
  new Response(storefrontBrandStylesheet(shellOf(request).accent), {
    status: 200,
    headers: {
      'content-type': 'text/css; charset=utf-8',
      'cache-control': 'public, max-age=30',
      vary: 'Host, x-tenant',
      'x-content-type-options': 'nosniff',
    },
  });

const imageEntityTag = (bytes: Uint8Array): string => `"${createHash('sha256').update(bytes).digest('hex')}"`;

const QUOTED_TAG = /"[^"]*"/gu;

const matchesEntityTag = (ifNoneMatch: string | null, etag: string): boolean =>
  ifNoneMatch?.trim() === '*' || (ifNoneMatch ?? '').match(QUOTED_TAG)?.includes(etag) === true;

const imageResponse = async (request: StorefrontDocumentRequest, deps: StorefrontImageDeps): Promise<Response> => {
  const { tenant, settings, host } = request;
  const image = await readStorefrontImage({ tenant, settings, host, pathname: request.url.pathname }, deps);
  if (!image.ok) return image.error.code === 'not_found' ? pageResponse(request, { kind: 'not_found' }) : respond(image);
  const etag = imageEntityTag(image.value.bytes);
  const cacheHeaders = { etag, 'cache-control': 'public, max-age=30', vary: 'Host, x-tenant' };
  if (matchesEntityTag(request.ifNoneMatch, etag)) return new Response(null, { status: 304, headers: cacheHeaders });
  return new Response(new Uint8Array(image.value.bytes), {
    status: 200,
    headers: {
      ...cacheHeaders,
      'content-type': image.value.contentType,
      'content-length': String(image.value.bytes.byteLength),
      'x-content-type-options': 'nosniff',
    },
  });
};

const checkoutRedirect = (location: string): Response => new Response(null, {
  status: 302,
  headers: { location, 'cache-control': 'no-store' },
});

const catalogueResponse = async (request: StorefrontDocumentRequest, deps: StorefrontCatalogueDeps): Promise<Response> => {
  const products = await getStorefrontCatalogue(request.tenant, deps);
  if (!products.ok) return respond(products);
  return browserCopyResponse(request, {
    kind: 'catalogue', products: products.value, host: request.host, memberAreaUrl: `${request.memberOrigin}/`,
  });
};

const salesLinkSlug = (pathname: string): string | null => {
  const encoded = /^\/offer\/([^/]+)$/u.exec(pathname)?.[1];
  if (encoded === undefined) return null;
  try {
    const slug = decodeURIComponent(encoded);
    return storableText(slug) ? slug : null;
  } catch {
    return null;
  }
};

const isCheckoutReturn = (url: URL): boolean => ['success', 'cancelled'].includes(url.searchParams.get('status') ?? '');

const salesLinkResponse = async (request: StorefrontDocumentRequest, deps: SalesLinkDeps): Promise<Response> => {
  const { url, tenant, storefront, checkoutOrigin } = request;
  if (isCheckoutReturn(url)) return checkoutRedirect(`${checkoutOrigin}${url.pathname}${url.search}`);
  const slug = salesLinkSlug(url.pathname);
  const currency = currencyParameterSchema.safeParse(url.searchParams.getAll('currency'));
  if (slug === null || !currency.success) return pageResponse(request, { kind: 'not_found' });
  const selections = parseSalesLinkVariantParams(url.searchParams.getAll(SALES_LINK_VARIANT_PARAM));
  const salesLink = await getStorefrontSalesLink(tenant, { slug, currency: currency.data, selections }, deps);
  if (!salesLink.ok) return salesLink.error.code === 'not_found' ? pageResponse(request, { kind: 'not_found' }) : respond(salesLink);
  const salesLinkPath = storefrontSalesLinkPath(salesLink.value.slug);
  return pageResponse(request, {
    kind: 'sales_link',
    salesLink: salesLink.value,
    host: request.host,
    checkoutUrl: storefrontCheckoutUrl({
      checkoutOrigin,
      pageUrl: `${storefront.origin}${salesLinkPath}`,
      salesLinkPath,
      query: url.searchParams,
      selections: salesLink.value.selections,
    }),
  });
};

const productResponse = async (request: StorefrontDocumentRequest, deps: StorefrontCatalogueDeps): Promise<Response> => {
  const { tenant, url, host, storefront, cartOrigin, checkoutOrigin } = request;
  const slug = storefrontProductSlug(url.pathname);
  if (slug === null) return pageResponse(request, { kind: 'not_found' });
  const result = await getStorefrontProduct(tenant, slug, deps);
  if (!result.ok) return result.error.code === 'not_found' ? pageResponse(request, { kind: 'not_found' }) : respond(result);
  const product = result.value;
  const requested = url.searchParams.get('quantity');
  const quantity = storefrontQuantity(requested, product.maxQuantity);
  const buying = url.searchParams.has('buy') && product.maxQuantity > 0;
  const quantityRefusal = buying ? storefrontQuantityRefusal(requested, product.maxQuantity) : null;
  if (buying && quantityRefusal === null) return checkoutRedirect(storefrontCheckoutAddress({ checkoutOrigin, storefrontOrigin: storefront.origin, product, quantity }));
  const page: StorefrontPage = { kind: 'product', product, host, cartOrigin, quantity, quantityRefusal };
  return url.searchParams.has('buy') ? pageResponse(request, page) : browserCopyResponse(request, page);
};

const cartResponse = async (request: StorefrontDocumentRequest, deps: StorefrontCatalogueDeps): Promise<Response> => {
  const { tenant, url, storefront, cartOrigin, checkoutOrigin } = request;
  const lines = parseCartLinesParam(url.searchParams.get(CART_LINES_PARAM)) ?? [];
  const cart = await getStorefrontCart(tenant, { lines, checkoutOrigin, storefrontOrigin: storefront.origin, cartOrigin, handoffId: randomUUID() }, deps);
  return cart.ok ? pageResponse(request, { kind: 'cart', cart: cart.value, cartOrigin }) : respond(cart);
};

export type StorefrontDocumentDeps = StorefrontCatalogueDeps & StorefrontImageDeps & SalesLinkDeps;

export const storefrontDocumentRenderer = (deps: StorefrontDocumentDeps): StorefrontDocumentRenderer => async (request) => {
  switch (request.document) {
    case 'stylesheet': return stylesheetResponse(request);
    case 'offer_page': return salesLinkResponse(request, deps);
    case 'product': return productResponse(request, deps);
    case 'cart': return cartResponse(request, deps);
    case 'catalogue': return catalogueResponse(request, deps);
    case 'image': return imageResponse(request, deps);
    case 'storefront': return pageResponse(request, { kind: 'not_found' });
  }
};
