import { describe, expect, it } from 'vitest';

import type { Identity, Membership, TenantCreationMode } from '#core/domain/index.js';

import { listMyTenants } from './tenants.js';

const identity: Identity = {
  userId: 'user-1',
  email: 'creator@example.test',
  name: 'Creator',
  emailVerified: true,
  tenantAccess: 'none',
  tenantId: null,
  tenantSlug: null,
  tenantName: null,
  staffRole: null,
  memberId: null,
  image: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
};

const membership: Membership = {
  tenant: {
    id: 'tenant-1',
    slug: 'studio',
    name: 'Studio',
    status: 'active',
    plan: 'hosted',
    contentVersion: 1,
  },
  staffRole: 'owner',
  source: 'direct',
};

const deps = (hasAny: boolean, tenantCreationMode: TenantCreationMode) => ({
  tenantAccess: {
    listTenantsForStaff: async () => [membership],
    listStaffForTenant: async () => [],
    findStaffGrant: async () => null,
    findMember: async () => null,
  },
  accountAvatarTenants: { listTenantIdsForUser: async () => [] },
  tenants: { hasAny: async () => hasAny },
  tenantCreationMode,
});

describe('listMyTenants', () => {
  it('includes member communities without duplicating staff workspaces', async () => {
    const community = {
      id: 'tenant-member',
      slug: 'acme',
      name: 'Studio',
      staffRole: null,
      memberId: 'member-acme',
      displayName: null,
      banned: false,
      dmOptOut: false,
      language: null,
      videoAutoplay: null,
    };
    const result = await listMyTenants({ identity }, {
      ...deps(true, 'closed'),
      accountAvatarTenants: { listTenantIdsForUser: async () => [{ ...community, id: membership.tenant.id }, community] },
      tenants: { hasAny: async () => true },
    });
    expect(result).toMatchObject({ ok: true, value: { tenants: [membership], memberTenants: [community] } });
  });

  it.each([
    ['open', false, true],
    ['open', true, true],
    ['bootstrap', false, true],
    ['bootstrap', true, false],
    ['closed', false, false],
  ] as const)('reports the create verdict in %s mode', async (mode, hasAny, allowed) => {
    const result = await listMyTenants({ identity }, deps(hasAny, mode));
    expect(result).toEqual({
      ok: true,
      value: { memberTenants: [], tenants: [membership], canCreateTenant: allowed, dataResetEnvironment: null },
    });
  });

  it('allows an unverified account to create the first workspace', async () => {
    const result = await listMyTenants(
      { identity: { ...identity, emailVerified: false } },
      deps(false, 'open'),
    );
    expect(result).toEqual({
      ok: true,
      value: { memberTenants: [], tenants: [membership], canCreateTenant: true, dataResetEnvironment: null },
    });
  });

  it('requires verification from an unverified account after bootstrap', async () => {
    const result = await listMyTenants(
      { identity: { ...identity, emailVerified: false } },
      deps(true, 'open'),
    );
    expect(result).toEqual({
      ok: true,
      value: { memberTenants: [], tenants: [membership], canCreateTenant: false, dataResetEnvironment: null },
    });
  });

  it('reports the same principal denial used by creation', async () => {
    const result = await listMyTenants(
      { identity, capabilities: ['tenant:list-own'] },
      {
        tenantAccess: { listTenantsForStaff: async () => [] },
        tenants: { hasAny: async () => false },
        accountAvatarTenants: { listTenantIdsForUser: async () => [] },
        tenantCreationMode: 'open',
      },
    );

    expect(result).toEqual({
      ok: true,
      value: { memberTenants: [], tenants: [], canCreateTenant: false, dataResetEnvironment: null },
    });
  });

  it('offers the reset environment only to a listed platform owner', async () => {
    const platformReset = { environment: 'staging', ownerEmails: ['creator@example.test'] };

    await expect(listMyTenants({ identity }, { ...deps(true, 'open'), platformReset }))
      .resolves.toMatchObject({ ok: true, value: { dataResetEnvironment: 'staging' } });
    await expect(listMyTenants(
      { identity: { ...identity, email: 'someone@example.test' } },
      { ...deps(true, 'open'), platformReset },
    )).resolves.toMatchObject({ ok: true, value: { dataResetEnvironment: null } });
  });

  it('offers sign-in client approvals only to verified platform owners when the provider is enabled', async () => {
    const signInClientActivation = { ownerEmails: [identity.email], providerEnabled: true };
    await expect(listMyTenants({ identity }, { ...deps(true, 'closed'), signInClientActivation }))
      .resolves.toMatchObject({ ok: true, value: { canManageSignInClients: true, oidcProviderEnabled: true } });
    for (const [ctx, enabled] of [
      [{ identity }, false],
      [{ identity: { ...identity, email: 'other@example.test' } }, true],
      [{ identity: { ...identity, emailVerified: false } }, true],
      [{ identity, capabilities: ['tenant:list-own'] as const }, true],
    ] as const) {
      const result = await listMyTenants(ctx, { ...deps(true, 'closed'), signInClientActivation: { ...signInClientActivation, providerEnabled: enabled } });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).not.toHaveProperty('canManageSignInClients');
        if (enabled) expect(result.value.oidcProviderEnabled).toBe(true);
        else expect(result.value).not.toHaveProperty('oidcProviderEnabled');
      }
    }
  });

  it.each([false, true])('exposes only the public issuer origin when provider enablement is %s', async (providerEnabled) => {
    const result = await listMyTenants({ identity }, {
      ...deps(true, 'closed'), signInClientActivation: { ownerEmails: [], providerEnabled },
      oauth2: { issuer: 'https://issuer.example.test/api/oauth2' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    if (providerEnabled) expect(result.value.oidcIssuerOrigin).toBe('https://issuer.example.test');
    else expect(result.value).not.toHaveProperty('oidcIssuerOrigin');
    expect(result.value).not.toHaveProperty('canManageSignInClients');
    expect(result.value).not.toHaveProperty('oauth2');
  });

  it('withholds the reset environment from an owner whose e-mail is unverified', async () => {
    const platformReset = { environment: 'staging', ownerEmails: ['creator@example.test'] };

    await expect(listMyTenants(
      { identity: { ...identity, emailVerified: false } },
      { ...deps(true, 'open'), platformReset },
    )).resolves.toMatchObject({ ok: true, value: { dataResetEnvironment: null } });
  });
});
