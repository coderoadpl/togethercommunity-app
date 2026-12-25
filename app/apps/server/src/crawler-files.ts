import type { Hono } from 'hono';

import { TENANT_HEADER } from '#core/contract/index.js';
import { communitySpacePath, coursePath, err, ok, tenantNotFound, type AppError, type Result, type Tenant } from '#core/domain/index.js';
import { escapeXmlText } from '#core/domain/markup-escape.js';
import { describeCrawlerHost, getPublicNavigation, listStorefrontAddresses, resolveSurfaceOrigin, resolveTenant } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import type { AppDeps } from './composition.js';
import { respond } from './respond.js';

const crawlerHeaders = (): Record<string, string> => ({
  'cache-control': 'public, max-age=300',
  vary: `Host, ${TENANT_HEADER}`,
});

// The sitemaps.org protocol refuses a file with more addresses.
const SITEMAP_MAX_ADDRESSES = 50_000;

const listMemberAddresses = async (tenant: Tenant, origin: string, deps: AppDeps): Promise<Result<string[], AppError>> => {
  const navigation = await getPublicNavigation(tenant, deps);
  if (!navigation.ok) return navigation;
  const paths = [
    '/',
    ...navigation.value.courses.map((course) => coursePath(encodeURIComponent(course.id))),
    ...navigation.value.spaces.map((space) => communitySpacePath(encodeURIComponent(space.id))),
  ];
  return ok(paths.map((path) => new URL(path, origin).toString()));
};

export const registerCrawlerFiles = (app: Hono<AppVars>, deps: AppDeps): void => {
  app.get('/robots.txt', async (c) => {
    const resolved = await resolveTenant(
      c.req.header('host') ?? '',
      c.req.header(TENANT_HEADER) ?? null,
      deps,
    );
    if (!resolved.ok) return respond(resolved);
    if (resolved.value === null) return respond(err(tenantNotFound()));
    const host = await describeCrawlerHost(resolved.value, deps);
    if (host.studioOnly) return c.text('User-agent: *\nDisallow: /\n', 200, crawlerHeaders());
    const sitemapOrigin = host.storefront?.origin ?? await resolveSurfaceOrigin(resolved.value.tenant, 'member', deps.surfaceOrigins);
    return c.text([
      'User-agent: *',
      'Allow: /',
      'Allow: /my/courses/',
      'Disallow: /my/courses/*/lessons',
      'Disallow: /my',
      'Disallow: /start',
      'Disallow: /notifications',
      'Disallow: /messages',
      'Disallow: /panel',
      'Allow: /api/public/assets/',
      'Disallow: /api/public/assets/avatar/',
      'Disallow: /api',
      'Disallow: /login',
      `Sitemap: ${sitemapOrigin}/sitemap.xml`,
      '',
    ].join('\n'), 200, crawlerHeaders());
  });

  app.get('/sitemap.xml', async (c) => {
    const resolved = await resolveTenant(
      c.req.header('host') ?? '',
      c.req.header(TENANT_HEADER) ?? null,
      deps,
    );
    if (!resolved.ok) return respond(resolved);
    if (resolved.value === null) return respond(err(tenantNotFound()));
    const { tenant } = resolved.value;
    const { storefront } = await describeCrawlerHost(resolved.value, deps);
    const memberOrigin = await resolveSurfaceOrigin(tenant, 'member', deps.surfaceOrigins);
    const storefrontAddresses = storefront === null ? ok([]) : await listStorefrontAddresses(tenant, storefront, deps);
    if (!storefrontAddresses.ok) return respond(storefrontAddresses);
    const storefrontHasOwnOrigin = storefront !== null && storefront.origin !== memberOrigin;
    const memberAddresses = storefrontHasOwnOrigin ? ok([]) : await listMemberAddresses(tenant, memberOrigin, deps);
    if (!memberAddresses.ok) return respond(memberAddresses);
    const urls = [...storefrontAddresses.value, ...memberAddresses.value]
      .slice(0, SITEMAP_MAX_ADDRESSES)
      .map((address) => `  <url><loc>${escapeXmlText(address)}</loc></url>`);
    return c.body([
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...urls,
      '</urlset>',
      '',
    ].join('\n'), 200, {
      ...crawlerHeaders(),
      'content-type': 'application/xml; charset=UTF-8',
    });
  });
};
