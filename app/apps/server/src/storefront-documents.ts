import { createHash } from 'node:crypto';

import { storefrontBrandStylesheet, storefrontShell } from '#core/domain/storefront-shell.js';
import { getStorefrontCatalogue, readStorefrontImage, type StorefrontCatalogueDeps, type StorefrontImageDeps } from '#core/server/index.js';

import { respond } from './respond.js';
import { renderStorefrontPage, type StorefrontPage } from './storefront-pages.js';
import type { StorefrontDocumentRenderer, StorefrontDocumentRequest } from './surface-document-guard.js';

const shellOf = (request: StorefrontDocumentRequest) =>
  storefrontShell({ name: request.tenant.name, settings: request.settings, host: request.host });

const pageResponse = (request: StorefrontDocumentRequest, page: StorefrontPage): Response =>
  new Response(renderStorefrontPage({ shell: shellOf(request), page, cataloguePath: request.cataloguePath, nonce: request.nonce }), {
    status: page.kind === 'not_found' ? 404 : 200,
    headers: { 'content-type': 'text/html; charset=UTF-8', 'cache-control': 'no-store' },
  });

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

const matchesEntityTag = (ifNoneMatch: string | null, etag: string): boolean =>
  (ifNoneMatch ?? '').split(',').map((candidate) => candidate.trim().replace(/^W\//u, ''))
    .some((candidate) => candidate === '*' || candidate === etag);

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

const checkoutRedirect = (request: StorefrontDocumentRequest): Response => new Response(null, {
  status: 302,
  headers: { location: `${request.checkoutOrigin}${request.url.pathname}${request.url.search}`, 'cache-control': 'no-store' },
});

const catalogueResponse = async (request: StorefrontDocumentRequest, deps: StorefrontCatalogueDeps): Promise<Response> => {
  const products = await getStorefrontCatalogue(request.tenant, deps);
  if (!products.ok) return respond(products);
  return pageResponse(request, {
    kind: 'catalogue', products: products.value, host: request.host, memberAreaUrl: `${request.memberOrigin}/`,
  });
};

export const storefrontDocumentRenderer = (deps: StorefrontCatalogueDeps & StorefrontImageDeps): StorefrontDocumentRenderer => async (request) => {
  switch (request.document) {
    case 'stylesheet': return stylesheetResponse(request);
    case 'offer_page': return checkoutRedirect(request);
    case 'catalogue': return catalogueResponse(request, deps);
    case 'image': return imageResponse(request, deps);
    case 'storefront': return pageResponse(request, { kind: 'not_found' });
  }
};
