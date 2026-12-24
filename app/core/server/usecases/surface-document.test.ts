import { describe, expect, it } from 'vitest';

import type { SurfaceAssignment } from '#core/domain/surface-domain.js';
import type { Tenant } from '#core/domain/tenant.js';

import { surfaceOriginsFixture } from '../testing/surface-origin-fakes.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '../testing/tenant-domain-fakes.js';
import type { ResolvedTenant } from './resolve-tenant.js';
import { answerSurfaceDocument } from './surface-document.js';

const acme: Tenant = { id: 'acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
const main = tenantDomainFixture({ id: 'd-main', tenantId: acme.id, domain: 'example.net', verified: true });
const studio = tenantDomainFixture({ id: 'd-studio', tenantId: acme.id, domain: 'studio.example.net', verified: true });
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
