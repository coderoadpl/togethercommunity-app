import type { Hono } from 'hono';

import { TENANT_HEADER } from '#core/contract/index.js';
import { coursePath, normalizeRedirectPath, type TenantRedirect } from '#core/domain/index.js';
import { storableText } from '#core/domain/storable-text.js';
import { surfacePathOwner } from '#core/domain/surface-path.js';
import { claimRateLimitWindow, resolveTenant } from '#core/server/index.js';

import type { AppDeps } from './composition.js';
import type { AppVars } from './app-vars.js';
import { redirectLocation } from './redirect-location.js';
import { surfaceDocumentResponse } from './surface-document-guard.js';

const platformShortLinkPrefix = '/link';
const isPlatformShortLinkPath = (path: string): boolean =>
  path === platformShortLinkPrefix || path.startsWith(`${platformShortLinkPrefix}/`);

const staticAssetExtensions = new Set([
  'avif', 'css', 'eot', 'gif', 'ico', 'jpeg', 'jpg', 'js', 'json', 'map', 'mjs', 'otf', 'png',
  'svg', 'ttf', 'txt', 'webmanifest', 'webp', 'woff', 'woff2', 'xml',
]);

const isAssetRequest = (path: string): boolean => {
  if (path.startsWith('/assets/')) return true;
  const lastSegment = path.slice(path.lastIndexOf('/') + 1);
  const extension = lastSegment.includes('.') ? lastSegment.split('.').at(-1) : undefined;
  return extension !== undefined && staticAssetExtensions.has(extension.toLowerCase());
};

const hasAvailableCourseTarget = async (
  tenantId: string,
  redirect: TenantRedirect,
  deps: AppDeps,
): Promise<boolean> => {
  let segments: string[];
  try {
    segments = new URL(redirect.targetPath, 'http://localhost').pathname
      .split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return false;
  }
  const prefix = coursePath('').split('/').filter(Boolean);
  if (!prefix.every((segment, index) => segments[index]?.toLowerCase() === segment)) return true;
  const courseId = segments[prefix.length];
  if (!courseId) return false;
  const course = await deps.courses.findById(tenantId, courseId);
  return course !== null && !course.archivedAt;
};

export const registerTenantRedirects = (app: Hono<AppVars>, deps: AppDeps): void => {
  app.use('*', async (c, next) => {
    await next();
    const hit = c.get('tenantRedirectHit');
    if (hit === undefined) return;
    try {
      const claimed = await claimRateLimitWindow({
        scope: 'redirect-hit',
        key: `${hit.tenantId}:${hit.redirectId}`,
        window: deps.publicRateLimitPolicies.redirectHitsPerRedirect,
      }, { buckets: deps.rateLimitBuckets, clock: deps.clock });
      if (!claimed.ok) return;
      await deps.redirects.incrementHit(hit.tenantId, hit.redirectId);
    } catch {
      deps.logger.warn(`[tenant-redirect] hit increment failed for ${hit.tenantId}/${hit.redirectId}`);
    }
  });
  app.get('*', async (c, next) => {
    const asset = isAssetRequest(c.req.path);
    if (asset && surfacePathOwner(c.req.path) === 'shared') {
      await next();
      return;
    }
    const tenant = await resolveTenant(
      c.req.header('host') ?? '',
      c.req.header(TENANT_HEADER) ?? null,
      deps,
    );
    if (!tenant.ok || tenant.value === null) {
      await next();
      return;
    }
    const requestPath = normalizeRedirectPath(c.req.path);
    const redirect = asset || !storableText(requestPath) ? null : await deps.redirects.findByFromPath(
      tenant.value.tenant.id,
      requestPath,
    );
    if (redirect === null || !await hasAvailableCourseTarget(tenant.value.tenant.id, redirect, deps)) {
      if (isPlatformShortLinkPath(requestPath)) return c.redirect('/', 302);
      const answer = await surfaceDocumentResponse(c, tenant.value, deps);
      if (answer !== null) return answer;
      await next();
      return;
    }
    if (c.req.method === 'GET') c.set('tenantRedirectHit', { tenantId: tenant.value.tenant.id, redirectId: redirect.id });
    return c.redirect(
      redirectLocation(`${redirect.targetPath}${new URL(c.req.url).search}${redirect.targetAnchor === null ? '' : `#${redirect.targetAnchor}`}`),
      redirect.permanent ? 301 : 302,
    );
  });
};
