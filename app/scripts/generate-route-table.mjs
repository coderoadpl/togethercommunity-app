import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';

import { API_ROUTES, PLATFORM_SIGN_IN_CLIENT_ROUTES } from '#core/contract/index.js';
import { OAUTH2_ROUTES } from '#core/contract/oauth2.js';

import { buildApp } from '../apps/server/src/app.js';
import { publicRouteManifestEntry } from '../apps/server/src/public-route-manifest.js';
import { selfAuthenticatingRouteManifestEntry } from '../apps/server/src/self-authenticating-route-manifest.js';

const dependency = new Proxy(
  () => undefined,
  {
    get: () => dependency,
    apply: () => dependency,
  },
);

const routeNames = new Map(
  Object.entries(API_ROUTES).map(([name, route]) => [
    `${route.method} ${route.path}`,
    name.replaceAll(/([a-z])([A-Z])/g, '$1 $2').toLowerCase(),
  ]),
);

const routePurposes = new Map([
  [OAUTH2_ROUTES.consentRequest.path, 'Bind a pending OAuth authorization request to the browser session'],
  [OAUTH2_ROUTES.consentDecision.path, 'Record OAuth consent with recent authentication'],
  [API_ROUTES.orderTimeline.path, 'Staff session: buyer timeline (order:read)'],
  [API_ROUTES.contactTimeline.path, 'Staff session: buyer timeline (order:read and marketing:contact:read)'],
  [API_ROUTES.orderNoteAdd.path, 'Staff session: add internal note (order:write)'],
  [API_ROUTES.contactNoteAdd.path, 'Staff session: add internal note (order:write)'],
]);

const purposeFor = (route) => {
  if (Object.values(PLATFORM_SIGN_IN_CLIENT_ROUTES).some(({ method, path }) => route.method === method && route.path === path)) {
    return `Issuer host only: ${routeNames.get(`${route.method} ${route.path}`)}`;
  }
  const publicEntry = publicRouteManifestEntry(route);
  if (publicEntry !== undefined) return publicEntry.why;
  if (route.method === API_ROUTES.tenantSettings.method && route.path === API_ROUTES.tenantSettings.path) {
    return 'staff-only tenant settings';
  }
  return routePurposes.get(route.path) ?? routeNames.get(`${route.method} ${route.path}`)
    ?? route.path
      .replaceAll(/[:*]/g, '')
      .split('/')
      .filter(Boolean)
      .join(' ');
};

export const collectRuntimeRoutes = () => buildApp(dependency).routes
  .filter((route) => route.method !== 'ALL');

const mutatingAuthenticatedGets = [
  API_ROUTES.furgonetkaOAuthCallback,
  API_ROUTES.organizationFurgonetkaOAuthCallback,
  OAUTH2_ROUTES.consentRequest,
];

const rows = () => [...new Set(collectRuntimeRoutes()
  .map((route) => {
    const publicEntry = publicRouteManifestEntry(route);
    const selfAuthenticatingEntry = selfAuthenticatingRouteManifestEntry(route);
    const access = route.path.startsWith('/api/dev/')
      ? 'local-development-only'
      : selfAuthenticatingEntry !== undefined
        ? 'self-authenticating'
        : publicEntry !== undefined ? 'public' : 'authenticated';
    const mutating = publicEntry?.mutating ?? (
      !['GET', 'HEAD', 'OPTIONS'].includes(route.method)
      || mutatingAuthenticatedGets.some(({ method, path }) => route.method === method && route.path === path)
    );
    return `| \`${route.method} ${route.path}\` | ${access} | ${mutating ? 'mutating' : 'read'} | ${purposeFor(route)} |`;
  }))];

const document = () => [
  '# Server route table',
  '',
  'Generated from the Hono route table by `pnpm exec tsx scripts/generate-route-table.mjs`.',
  'Self-authenticating routes enforce their own session or credential before the shared tenant identity middleware.',
  'Local-development-only routes are registered exclusively when the process runs locally (`NODE_ENV` other than `production` with `APP_ENV` unset or `development`); production, staging and preview never mount them.',
  'The [Buyer timeline reference](buyer-timeline.md#staff-api) documents the staff API and its response envelopes.',
  'Handlers that share a method, path, access and purpose — such as the two `GET /*` catch-alls — are listed once.',
  'OAuth endpoints and the four platform sign-in client routes first require an enabled provider and its issuer host; they answer not-found everywhere with the provider disabled. The two workspace activation routes also answer not-found while it is disabled.',
  '',
  '| Route | Access | Operation | Purpose |',
  '|---|---|---|---|',
  ...rows(),
  '',
].join('\n');

const output = new URL('../docs/route-table.md', import.meta.url);
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const rendered = document();
  if (process.argv.includes('--check')) {
    if (readFileSync(output, 'utf8') !== rendered) {
      throw new Error(
        'docs/route-table.md is stale; run pnpm exec tsx scripts/generate-route-table.mjs',
      );
    }
  } else {
    writeFileSync(output, rendered);
  }
}
