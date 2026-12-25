import type { Context } from 'hono';

import type { Tenant, TenantSettings } from '#core/domain/index.js';
import type { StorefrontAddress } from '#core/domain/storefront-discovery.js';
import { parseStorefrontImagePath } from '#core/domain/storefront-image.js';
import type { StorefrontDocument } from '#core/domain/surface-path.js';
import { answerSurfaceDocument, type ResolvedTenant, type SurfaceDocumentDeps } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import { storefrontImageLimitResponse, type StorefrontImageLimitDeps } from './public-rate-limit.js';

export interface StorefrontDocumentRequest {
  tenant: Tenant;
  settings: TenantSettings | null;
  document: StorefrontDocument;
  cataloguePath: '/' | '/shop';
  url: URL;
  host: string;
  nonce: string;
  cartOrigin: string;
  ifNoneMatch: string | null;
  checkoutOrigin: string;
  memberOrigin: string;
  storefront: StorefrontAddress;
}

export type StorefrontDocumentRenderer = (request: StorefrontDocumentRequest) => Promise<Response>;

export const surfaceDocumentResponse = async (
  c: Context<AppVars>,
  resolved: ResolvedTenant,
  deps: SurfaceDocumentDeps & StorefrontImageLimitDeps & { storefrontDocuments?: StorefrontDocumentRenderer | undefined },
): Promise<Response | null> => {
  const url = new URL(c.req.url);
  const answer = await answerSurfaceDocument(resolved, `${url.pathname}${url.search}`, deps);
  if (answer.kind === 'serve') return null;
  if (answer.kind === 'storefront' && deps.storefrontDocuments !== undefined) {
    if (answer.document === 'image' && parseStorefrontImagePath(url.pathname) !== null) {
      const limited = await storefrontImageLimitResponse(c, deps);
      if (limited !== null) return limited;
    }
    c.set('storefrontDocument', { checkoutOrigin: answer.checkoutOrigin, document: answer.document });
    return deps.storefrontDocuments({
      tenant: resolved.tenant,
      settings: answer.settings,
      document: answer.document,
      cataloguePath: answer.cataloguePath,
      url,
      host: c.req.header('host') ?? url.host,
      nonce: c.get('secureHeadersNonce') ?? '',
      cartOrigin: answer.cartOrigin,
      ifNoneMatch: c.req.header('if-none-match') ?? null,
      checkoutOrigin: answer.checkoutOrigin,
      memberOrigin: answer.memberOrigin,
      storefront: answer.storefront,
    });
  }
  c.header('cache-control', 'no-store');
  return answer.kind === 'redirect' ? c.redirect(answer.location, answer.status) : c.notFound();
};
