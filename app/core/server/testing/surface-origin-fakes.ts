import type { TenantDomain } from '#core/domain/index.js';
import { surfaceKeySchema, type SurfaceAssignment, type SurfaceKey } from '#core/domain/surface-domain.js';

import type { TenantDomainRepository } from '../ports.js';
import type { SurfaceOriginDeps } from '../surface-origin.js';
import type { TenantUrlDeps } from '../tenant-url.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from './tenant-domain-fakes.js';

const surfaceRoutingFixture: TenantUrlDeps = {
  appBaseUrl: 'https://togethercommunity.app',
  baseDomain: 'togethercommunity.app',
  singleTenantMode: false,
};

export const FOUR_SURFACE_HOSTS = {
  studio: 'studio.example.net',
  member: 'learn.example.net',
  storefront: 'shop.example.net',
  checkout: 'pay.example.net',
} as const satisfies Record<SurfaceKey, string>;

export const surfaceOriginsFixture = (
  routing: TenantUrlDeps = surfaceRoutingFixture,
  tenantDomains: Pick<TenantDomainRepository, 'listByTenant'> = createInMemoryTenantDomainRepository(),
  assignments: ReadonlyMap<string, readonly SurfaceAssignment[]> = new Map(),
): SurfaceOriginDeps => ({
  ...routing,
  tenantDomains,
  surfaceAssignments: { listByTenant: async (tenantId) => [...assignments.get(tenantId) ?? []] },
});

const verifiedDomain = (tenantId: string, domain: string): TenantDomain =>
  tenantDomainFixture({ id: `${tenantId}:${domain}`, tenantId, domain, verified: true });

export const mainDomainSurfaceOrigins = (
  tenantId: string,
  domain: string,
  routing: TenantUrlDeps = surfaceRoutingFixture,
): SurfaceOriginDeps => {
  const row = verifiedDomain(tenantId, domain);
  return surfaceOriginsFixture(routing, createInMemoryTenantDomainRepository([row]), new Map([[tenantId, [{ role: 'main', domainId: row.id }]]]));
};

export const fourSurfaceOrigins = (
  tenantId: string,
  routing: TenantUrlDeps = surfaceRoutingFixture,
  main = 'example.net',
): SurfaceOriginDeps => {
  const mainRow = verifiedDomain(tenantId, main);
  const rows = surfaceKeySchema.options.map((surface) => verifiedDomain(tenantId, FOUR_SURFACE_HOSTS[surface]));
  const assignments: SurfaceAssignment[] = [
    { role: 'main', domainId: mainRow.id },
    ...surfaceKeySchema.options.map((surface) => ({ role: surface, domainId: `${tenantId}:${FOUR_SURFACE_HOSTS[surface]}` })),
  ];
  return surfaceOriginsFixture(routing, createInMemoryTenantDomainRepository([mainRow, ...rows]), new Map([[tenantId, assignments]]));
};

const ONE_VERIFIED_DOMAIN = 'courses.example.org';

export interface SurfaceScenario {
  name: string;
  origins(tenantId: string, routing?: TenantUrlDeps): SurfaceOriginDeps;
  host(surface: SurfaceKey, platformHost: string): string;
}

export const NO_CUSTOM_DOMAIN: SurfaceScenario = {
  name: 'no custom domain',
  origins: (_tenantId, routing) => surfaceOriginsFixture(routing),
  host: (_surface, platformHost) => platformHost,
};

export const SURFACE_SCENARIOS: readonly SurfaceScenario[] = [
  NO_CUSTOM_DOMAIN,
  { name: 'one verified domain', origins: (tenantId, routing) => mainDomainSurfaceOrigins(tenantId, ONE_VERIFIED_DOMAIN, routing), host: () => ONE_VERIFIED_DOMAIN },
  { name: 'four surface domains', origins: (tenantId, routing) => fourSurfaceOrigins(tenantId, routing), host: (surface) => FOUR_SURFACE_HOSTS[surface] },
];

export const PROVIDER_WEBHOOK_SCENARIOS: readonly SurfaceScenario[] = [
  ...SURFACE_SCENARIOS,
  {
    name: 'four surface domains and a main domain that is not the canonical one',
    origins: (tenantId, routing) => fourSurfaceOrigins(tenantId, routing, 'www.example.net'),
    host: (surface) => FOUR_SURFACE_HOSTS[surface],
  },
];

export const withoutAssignments = (origins: SurfaceOriginDeps): SurfaceOriginDeps =>
  surfaceOriginsFixture(origins, origins.tenantDomains);
