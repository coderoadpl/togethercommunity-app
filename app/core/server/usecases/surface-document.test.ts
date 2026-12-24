import { describe, expect, it } from 'vitest';

import type { SurfaceAssignment } from '#core/domain/surface-domain.js';
import type { Tenant } from '#core/domain/tenant.js';

import { surfaceOriginsFixture } from '../testing/surface-origin-fakes.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '../testing/tenant-domain-fakes.js';
import { getPublicSurfaceMap } from './public-surface-map.js';
import type { ResolvedTenant } from './resolve-tenant.js';
import { answerSurfaceDocument } from './surface-document.js';

const acme: Tenant = { id: 'acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
const main = tenantDomainFixture({ id: 'd-main', tenantId: acme.id, domain: 'example.net', verified: true });
const studio = tenantDomainFixture({ id: 'd-studio', tenantId: acme.id, domain: 'studio.example.net', verified: true });
const member = tenantDomainFixture({ id: 'd-member', tenantId: acme.id, domain: 'learn.example.net', verified: true });
const platform: ResolvedTenant = { tenant: acme, source: 'subdomain' };

const answer = (resolved: ResolvedTenant, path: string, reachable: boolean) => {
  const assignments: SurfaceAssignment[] = [
    { role: 'main', domainId: main.id },
    { role: 'studio', domainId: studio.id, reachability: { reachable, checkedAt: '2026-12-24T00:00:00.000Z' } },
  ];
  return answerSurfaceDocument(resolved, path, {
    storefrontMode: 'off',
    surfaceOrigins: surfaceOriginsFixture(undefined, createInMemoryTenantDomainRepository([main, studio]), new Map([[acme.id, assignments]])),
  });
};

describe('Studio documents with a Studio override', () => {
  it('serves the panel on the platform subdomain while the override is unreachable', async () => {
    expect(await answer(platform, '/panel/settings', false)).toEqual({ kind: 'serve' });
  });

  it('redirects the panel to a healthy override', async () => {
    expect(await answer(platform, '/panel/settings', true))
      .toEqual({ kind: 'redirect', status: 302, location: 'https://studio.example.net/panel/settings' });
  });

  it('keeps redirecting the panel from the main domain to the assigned host', async () => {
    expect(await answer({ tenant: acme, source: 'custom-domain', domain: main }, '/panel', false))
      .toEqual({ kind: 'redirect', status: 302, location: 'https://studio.example.net/panel' });
  });
});

describe('Studio and Member each on their own domain', () => {
  const visitPlatform = async (reachable: boolean) => {
    const assignments: SurfaceAssignment[] = [
      { role: 'studio', domainId: studio.id, reachability: { reachable, checkedAt: '2026-12-24T00:00:00.000Z' } },
      { role: 'member', domainId: member.id },
    ];
    const surfaceOrigins = surfaceOriginsFixture(undefined, createInMemoryTenantDomainRepository([studio, member]), new Map([[acme.id, assignments]]));
    return {
      panel: await answerSurfaceDocument(platform, '/panel', { storefrontMode: 'off', surfaceOrigins }),
      map: await getPublicSurfaceMap(platform, surfaceOrigins),
    };
  };

  it('answers not found on the platform subdomain and leaves a healthy Studio address out of its map', async () => {
    const { panel, map } = await visitPlatform(true);
    expect(panel).toEqual({ kind: 'not_found' });
    expect(map.surfaces).toEqual(['storefront', 'checkout']);
    expect(JSON.stringify(map)).not.toContain(studio.domain);
  });

  it('serves Studio on the platform subdomain and names the unreachable address in its map', async () => {
    const { panel, map } = await visitPlatform(false);
    expect(panel).toEqual({ kind: 'serve' });
    expect(map).toMatchObject({
      surfaces: ['studio', 'storefront', 'checkout'],
      origins: { studio: 'https://studio.example.net' },
      unreachableStudioOrigin: 'https://studio.example.net',
    });
  });
});
