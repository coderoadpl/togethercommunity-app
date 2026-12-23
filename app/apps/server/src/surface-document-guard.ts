import type { Context } from 'hono';

import type { Tenant } from '#core/domain/index.js';
import type { StorefrontDocument } from '#core/domain/surface-path.js';
import { answerSurfaceDocument, type ResolvedTenant, type SurfaceDocumentDeps } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';

export type StorefrontDocumentRenderer = (request: { tenant: Tenant; document: StorefrontDocument; url: URL }) => Promise<Response>;

export const surfaceDocumentResponse = async (
  c: Context<AppVars>,
  resolved: ResolvedTenant,
  deps: SurfaceDocumentDeps & { storefrontDocuments?: StorefrontDocumentRenderer | undefined },
): Promise<Response | null> => {
  const url = new URL(c.req.url);
  const answer = await answerSurfaceDocument(resolved, `${url.pathname}${url.search}`, deps);
  if (answer.kind === 'serve') return null;
  if (answer.kind === 'storefront' && deps.storefrontDocuments !== undefined) {
    return deps.storefrontDocuments({ tenant: resolved.tenant, document: answer.document, url });
  }
  c.header('cache-control', 'no-store');
  return answer.kind === 'redirect' ? c.redirect(answer.location, answer.status) : c.notFound();
};
