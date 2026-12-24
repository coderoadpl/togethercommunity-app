import { describe, expect, it, vi } from 'vitest';

import type { SurfaceAssignment } from '#core/domain/surface-domain.js';
import { tenantSettingsSchema, type Tenant, type TenantSettings } from '#core/domain/tenant.js';

import { tenantDomainFixture } from '../testing/tenant-domain-fakes.js';
import { answerSurfaceDocument, type SurfaceDocumentDeps } from './surface-document.js';

const tenant: Tenant = { id: 'acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
const hosts = { main: 'example.net', studio: 'studio.example.net', shop: 'shop.example.net', pay: 'pay.example.net' } as const;
const roles: Record<keyof typeof hosts, SurfaceAssignment['role']> = { main: 'main', studio: 'studio', shop: 'storefront', pay: 'checkout' };
const kinds = ['main', 'studio', 'shop', 'pay'] as const;
const domains = kinds.map((kind) => tenantDomainFixture({ id: kind, tenantId: tenant.id, domain: hosts[kind], verified: true }));
const settings: TenantSettings = tenantSettingsSchema.parse({ name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null });

const answerWith = async (
  findSettings: SurfaceDocumentDeps['tenants']['findSettings'],
  kind: keyof typeof hosts,
  path: string,
) => {
  const domain = tenantDomainFixture({ id: kind, tenantId: tenant.id, domain: hosts[kind], verified: true });
  return answerSurfaceDocument({ tenant, source: 'custom-domain', domain }, path, {
    builtinStorefront: 'enabled',
    tenants: { findSettings },
    surfaceOrigins: {
      appBaseUrl: 'https://togethercommunity.app', baseDomain: 'togethercommunity.app', singleTenantMode: false,
      tenantDomains: { listByTenant: async () => domains },
      surfaceAssignments: { listByTenant: async () => kinds.map((id) => ({ role: roles[id], domainId: id })) },
      clock: { nowIso: () => '2026-12-23T00:00:00.000Z' },
    },
  });
};

describe('storefront settings read of a surface document', () => {
  it.each([
    ['main', '/', { kind: 'serve' }],
    ['studio', '/', { kind: 'redirect', status: 302, location: `https://${hosts.studio}/panel` }],
    ['pay', '/offer/x', { kind: 'serve' }],
    ['pay', '/offer/x?status=success', { kind: 'serve' }],
    ['pay', '/offer/x?status=cancelled', { kind: 'serve' }],
  ] as const)('answers %s %s without the settings the storefront mode cannot change', async (kind, path, expected) => {
    const findSettings = vi.fn(async () => { throw new Error('Settings lookup failed'); });

    expect(await answerWith(findSettings, kind, path)).toEqual(expected);
    expect(findSettings).not.toHaveBeenCalled();
  });

  it.each([
    ['shop', '/', { kind: 'storefront', document: 'catalogue', settings }],
    ['shop', '/shop', { kind: 'redirect', location: `https://${hosts.shop}/` }],
    ['shop', '/p/missing', { kind: 'storefront', document: 'storefront', settings }],
    ['shop', '/brand.css', { kind: 'storefront', document: 'stylesheet', settings }],
    ['shop', '/offer/x', { kind: 'storefront', document: 'offer_page', settings }],
    ['main', '/shop', { kind: 'redirect', location: `https://${hosts.shop}/shop` }],
    ['pay', '/', { kind: 'redirect', location: `https://${hosts.shop}/` }],
  ] as const)('reads the settings once for %s %s', async (kind, path, expected) => {
    const findSettings = vi.fn(async () => settings);

    expect(await answerWith(findSettings, kind, path)).toMatchObject(expected);
    expect(findSettings).toHaveBeenCalledExactlyOnceWith(tenant.id);
  });
});
