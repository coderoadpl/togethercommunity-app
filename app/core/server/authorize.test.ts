import { describe, expect, it } from 'vitest';

import { capabilitiesForPrincipal, type Identity, type ImpersonationPrincipal } from '#core/domain/index.js';

import { authorize, authorizeOrganization, authorizeRequiredTenant, authorizeTenant } from './authorize.js';
import type { OrganizationCtx } from './context.js';

const identity = (tenantId: string | null): Identity => ({
  userId: 'user-1',
  email: 'person@example.test',
  name: 'Person',
  emailVerified: true,
  tenantAccess: tenantId === null ? 'none' : 'staff',
  tenantId,
  tenantSlug: tenantId === null ? null : 'tenant',
  tenantName: tenantId === null ? null : 'Tenant',
  staffRole: 'owner',
  memberId: null,
  image: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
});

describe('authorize', () => {
  it('derives capabilities from the caller identity', () => {
    expect(authorize({ identity: identity('tenant-1') }, 'product:read')).toBeNull();
    expect(authorize({ identity: { ...identity('tenant-1'), staffRole: 'admin' } }, 'integration:test')).toEqual({
      code: 'forbidden',
      message: 'integration:test is not permitted',
    });
  });

  it.each(['subscriptions:read', 'subscriptions:adopt'] as const)('grants %s only to staff and explicit capability contexts', (capability) => {
    const staffIdentity = identity('tenant-1');
    expect(authorize({ identity: staffIdentity }, capability)).toBeNull();
    expect(authorize({ identity: { ...staffIdentity, staffRole: 'admin' } }, capability)).toBeNull();
    expect(authorize({ identity: { ...staffIdentity, staffRole: null, memberId: 'member-1' } }, capability))
      .toMatchObject({ code: 'forbidden' });
    expect(authorize({ identity: staffIdentity, capabilities: ['member:commerce:read', 'member:grant:write'] }, capability))
      .toMatchObject({ code: 'forbidden' });
    expect(authorize({ identity: staffIdentity, capabilities: [capability] }, capability)).toBeNull();
  });

  it('allows only a capability declared on the context', () => {
    const ctx = { identity: identity('tenant-1'), capabilities: ['product:read'] as const };
    expect(authorize(ctx, 'product:read')).toBeNull();
    expect(authorize(ctx, 'product:write')).toEqual({
      code: 'forbidden',
      message: 'product:write is not permitted',
    });
  });

  it('preserves a membership grant on an identity that also carries a staff role', () => {
    const dualIdentity = { ...identity('tenant-1'), memberId: 'member-1' };
    expect(authorize({ identity: dualIdentity }, 'member:billing:read')).toBeNull();
    expect(authorize({ identity: identity('tenant-1') }, 'member:billing:read')).toBeNull();
  });

  it('withholds only tenant:create from an unverified granted principal', () => {
    const unverified = { ...identity(null), emailVerified: false };
    expect(authorize({ identity: unverified }, 'tenant:create')).toEqual({
      code: 'forbidden',
      message: 'tenant:create requires a verified email address',
    });
    expect(authorize({ identity: unverified }, 'tenant:list-own')).toBeNull();
  });

  it('preserves principal denial before checking verification', () => {
    const unverified = { ...identity(null), emailVerified: false };
    expect(authorize({ identity: unverified, capabilities: [] }, 'tenant:create')).toEqual({
      code: 'forbidden',
      message: 'tenant:create is not permitted',
    });
  });
});

describe('authorizeTenant', () => {
  it('denies tenant capabilities to a signed-in visitor', () => {
    expect(authorizeTenant({ identity: { ...identity(null), staffRole: null, tenantAccess: 'none' } }, 'product:read'))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('returns the tenant id after authorization', () => {
    expect(authorizeTenant(
      { identity: identity('tenant-1'), capabilities: ['product:read'] },
      'product:read',
    )).toEqual({ ok: true, value: 'tenant-1' });
  });

  it('returns tenant_not_found for a permitted tenantless context', () => {
    expect(authorizeTenant(
      { identity: identity(null), capabilities: ['tenant:create'] },
      'tenant:create',
    )).toMatchObject({
      ok: false,
      error: { code: 'tenant_not_found' },
    });
  });
});

const subjectIdentity: Identity = {
  ...identity('tenant-1'),
  userId: 'user-2',
  email: 'member@example.test',
  name: 'Member',
  staffRole: null,
  memberId: 'member-1',
};

const impersonation: ImpersonationPrincipal = {
  id: 'imp-1',
  actorUserId: 'user-1',
  actorEmail: 'person@example.test',
  actorName: 'Person',
  actorStaffRole: 'owner',
  subjectMemberId: 'member-1',
  subjectName: 'Member',
  expiresAt: '1998-08-14T11:00:00.000Z',
};

describe('authorize under impersonation', () => {
  it.each(['subscriptions:read', 'subscriptions:adopt'] as const)('blocks %s while impersonating a member', (capability) => {
    expect(authorize({ identity: subjectIdentity, impersonation }, capability))
      .toMatchObject({ code: 'impersonation_read_only' });
  });

  it('passes allowlisted reads through the ordinary subject checks', () => {
    expect(authorize({ identity: subjectIdentity, impersonation }, 'community:read')).toBeNull();
    expect(authorize({ identity: subjectIdentity, impersonation }, 'lesson:play')).toBeNull();
  });

  it('refuses every mutation with the impersonation code', () => {
    expect(authorize({ identity: subjectIdentity, impersonation }, 'community:write')).toEqual({
      code: 'impersonation_read_only',
      message: 'community:write is blocked while viewing as a member',
    });
    expect(authorize({ identity: subjectIdentity, impersonation }, 'member:profile:self-write'))
      .toMatchObject({ code: 'impersonation_read_only' });
  });

  it('refuses the whole direct-message surface', () => {
    for (const capability of ['dm:read', 'dm:write'] as const) {
      expect(authorize({ identity: subjectIdentity, impersonation }, capability)).toMatchObject({
        code: 'impersonation_read_only',
      });
    }
  });

  it('decides the leave path against the acting staff account', () => {
    const asActor = { asImpersonationActor: true };
    expect(
      authorize({ identity: subjectIdentity, impersonation }, 'member:impersonate', asActor),
    ).toBeNull();
    expect(
      authorize(
        { identity: subjectIdentity, impersonation: { ...impersonation, actorStaffRole: 'admin' } },
        'member:impersonate',
        asActor,
      ),
    ).toBeNull();
    expect(authorize({ identity: subjectIdentity }, 'member:impersonate')).toMatchObject({
      code: 'forbidden',
    });
  });

  it('keeps the staff-only reads behind member:impersonate out of the member view', () => {
    expect(
      authorize({ identity: subjectIdentity, impersonation }, 'member:impersonate'),
    ).toMatchObject({ code: 'impersonation_read_only' });
  });

  it('refuses the personal-data export', () => {
    expect(
      authorize({ identity: subjectIdentity, impersonation }, 'member:data-export:self-read'),
    ).toMatchObject({ code: 'impersonation_read_only' });
  });

  it('refuses cross-tenant and platform-account reads outside the member surface', () => {
    for (const capability of ['tenant:list-own', 'account:session:self-read'] as const) {
      expect(authorize({ identity: subjectIdentity, impersonation }, capability)).toMatchObject({
        code: 'impersonation_read_only',
      });
    }
  });

  it('refuses a capability the context declares but the allowlist omits', () => {
    expect(
      authorize(
        { identity: subjectIdentity, capabilities: ['community:write'], impersonation },
        'community:write',
      ),
    ).toMatchObject({ code: 'impersonation_read_only' });
  });
});

describe('authorizeRequiredTenant', () => {
  it('preserves forbidden for a tenantless caller denied the capability', () => {
    expect(
      authorizeRequiredTenant({ identity: identity(null) }, 'marketing:delivery:read'),
    ).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('preserves forbidden for a capable tenantless caller', () => {
    expect(
      authorizeRequiredTenant(
        { identity: identity(null), capabilities: ['marketing:consent:write'] },
        'marketing:consent:write',
      ),
    ).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});


describe('member self-service authorization matrix', () => {
  const allowedInView = new Set([
    'member:settings:read', 'member:billing:read', 'member:erasure:self-request',
    'member:product:read', 'member:progress:read', 'lesson:play', 'community:read',
    'space:read', 'notification:read', 'event:read', 'invoice:member-read',
    'marketing:consent:read', 'marketing:message:read',
  ]);

  it.each(['owner', 'admin', 'member'] as const)('grants every member capability to %s acting on their own account', (role) => {
    const own = role === 'member' ? subjectIdentity : { ...identity('tenant-1'), staffRole: role };
    for (const capability of capabilitiesForPrincipal('member')) {
      expect(capabilitiesForPrincipal(role), capability).toContain(capability);
      expect(authorize({ identity: own }, capability), capability).toBeNull();
    }
  });

  it.each(['owner', 'admin'] as const)('preserves the exact member read allowlist for an impersonating %s', (actorStaffRole) => {
    for (const capability of capabilitiesForPrincipal('member')) {
      const result = authorize({ identity: subjectIdentity, impersonation: { ...impersonation, actorStaffRole } }, capability);
      if (allowedInView.has(capability)) expect(result, capability).toBeNull();
      else expect(result, capability).toMatchObject({ code: 'impersonation_read_only' });
    }
  });
});

describe('authorizeOrganization', () => {
  const octx = (
    role: 'owner' | 'admin' | null,
    organizationId = 'org-1',
    organizationStatus: 'active' | 'suspended' = 'active',
  ): OrganizationCtx => ({
    identity: { userId: 'user-1', email: 'person@example.test', emailVerified: true },
    membership: role === null ? null : { organizationId, role, organizationStatus },
  });
  const writes = [
    'organization:member:write',
    'organization:settings:write',
    'organization:secret:write',
    'organization:workspace:create',
    'organization:workspace:link',
    'organization:config-source:write',
    'organization:api-key:read',
    'organization:api-key:write',
  ] as const;
  const reads = ['organization:read', 'organization:member:read', 'organization:secret:read', 'organization:workspace:configure', 'organization:audit:read'] as const;

  it('answers not_found to a non-member and to a member of another organization', () => {
    expect(authorizeOrganization(octx(null), 'org-1', 'organization:read')).toEqual({
      ok: false, error: { code: 'not_found', message: 'Organization not found' },
    });
    expect(authorizeOrganization(octx('owner', 'org-2'), 'org-1', 'organization:read')).toEqual({
      ok: false, error: { code: 'not_found', message: 'Organization not found' },
    });
  });

  it('lets an admin read but refuses every organization write', () => {
    for (const capability of reads) {
      expect(authorizeOrganization(octx('admin'), 'org-1', capability)).toEqual({ ok: true, value: { organizationId: 'org-1', role: 'admin' } });
    }
    for (const capability of writes) {
      expect(authorizeOrganization(octx('admin'), 'org-1', capability)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
    expect(authorizeOrganization(
      { ...octx('owner'), identity: { ...octx('owner').identity, emailVerified: false } },
      'org-1',
      'organization:config-source:write',
    )).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('lets an owner use every organization capability and no workspace capability', () => {
    for (const capability of [...reads, ...writes]) {
      expect(authorizeOrganization(octx('owner'), 'org-1', capability)).toEqual({ ok: true, value: { organizationId: 'org-1', role: 'owner' } });
    }
    expect(authorizeOrganization(octx('owner'), 'org-1', 'tenant:settings:write')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('keeps only the organization reads open while the organization is suspended', () => {
    const suspendedReads = ['organization:read', 'organization:member:read', 'organization:secret:read', 'organization:api-key:read', 'organization:audit:read'];
    for (const capability of [...reads, ...writes]) {
      const result = authorizeOrganization(octx('owner', 'org-1', 'suspended'), 'org-1', capability);
      if (suspendedReads.includes(capability)) {
        expect(result, capability).toEqual({ ok: true, value: { organizationId: 'org-1', role: 'owner' } });
      } else {
        expect(result, capability).toEqual({
          ok: false, error: { code: 'forbidden', message: 'This organization is suspended; only reads are allowed until it is reactivated' },
        });
      }
    }
    expect(authorizeOrganization(octx(null, 'org-1', 'suspended'), 'org-1', 'organization:read')).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('intersects declared context capabilities with the member role', () => {
    const owner = { ...octx('owner'), capabilities: ['organization:read', 'organization:member:write'] as const };
    expect(authorizeOrganization(owner, 'org-1', 'organization:read').ok).toBe(true);
    expect(authorizeOrganization(owner, 'org-1', 'organization:audit:read')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const admin = { ...octx('admin'), capabilities: ['organization:member:write'] as const };
    expect(authorizeOrganization(admin, 'org-1', 'organization:member:write')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});

