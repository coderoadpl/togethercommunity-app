import { describe, expect, it, vi } from 'vitest';

import type { Member, TenantAuditEventInput } from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { MemberCreationTransaction } from '../member-creation-ports.js';
import { createMember } from './create-member.js';

const ctx: Ctx = {
  identity: {
    userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null,
    tenantAccess: 'staff', tenantId: 'tenant', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner',
    memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null,
    memberVideoAutoplay: false,
  },
};

const input = { email: '  NEW@example.test  ', displayName: '  New Member  ' };
const now = '2026-07-12T10:00:00.000Z';
const clock = { nowIso: () => now };

const fixture = () => {
  const members: Member[] = [];
  const audit: TenantAuditEventInput[] = [];
  const ensureUser = vi.fn(async () => ({ userId: 'new-user', created: true }));
  const record = vi.fn(async (_tenantId: string, entry: TenantAuditEventInput) => { audit.push(entry); });
  const run: MemberCreationTransaction['run'] = async (_tenantId, operation) => operation({
    authPort: { ensureUser },
    members: {
      findById: async (tenantId, memberId) => members.find((row) => row.tenantId === tenantId && row.id === memberId) ?? null,
      findByEmail: async (tenantId, email) => members.find((row) => row.tenantId === tenantId && row.email === email) ?? null,
      create: async (_tenantId, row) => { members.push(row); },
      listWithProductIds: async () => [],
      updateEmail: async () => null,
      updateDisplayName: async () => null,
      updateLanguage: async () => null,
      updateVideoAutoplay: async () => null,
      updateDmOptOut: async () => null,
      setBanned: async () => null,
    },
    grants: {
      findById: async () => null,
      findGrant: async () => null,
      createGrant: async () => true,
      setGrantWindow: async () => null,
      revokeGrant: async () => null,
      listForMemberWithProductNames: async () => [],
      listActiveForMember: async () => [],
      listGrantedProducts: async () => [],
    },
    products: {
      findById: async () => null,
      listByTenant: async () => [],
      listPublishedByTenant: async () => [],
      create: async () => 'created',
      updateAccessItems: async () => null,
      setPublished: async () => undefined,
      bumpContentVersion: async () => undefined,
    },
    auditEvents: { record },
  });
  let seq = 0;
  return { deps: { memberCreation: { run }, clock, ids: { nextId: () => `id-${++seq}` } }, ensureUser, members, audit };
};

describe('createMember', () => {
  it('creates a normalized member and records the actor and subject', async () => {
    const { deps, ensureUser, members, audit } = fixture();
    const result = await createMember({ ...ctx, capabilities: ['member:create'] }, input, deps);
    expect(result).toEqual({ ok: true, value: { memberId: 'id-1' } });
    expect(ensureUser).toHaveBeenCalledExactlyOnceWith('new@example.test');
    expect(members).toMatchObject([{ id: 'id-1', displayName: 'New Member', tenantId: 'tenant' }]);
    expect(audit).toEqual([{
      tenantId: 'tenant', id: 'id-2', kind: 'member.created', actorUserId: 'owner', actorEmail: 'owner@example.test',
      subjectMemberId: 'id-1', reason: null, at: now,
    }]);
  });

  it('does not allow member removal permission to substitute for creation permission', async () => {
    const { deps, ensureUser } = fixture();
    await expect(createMember({ ...ctx, capabilities: ['member:remove'] }, input, deps))
      .resolves.toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(ensureUser).not.toHaveBeenCalled();
  });

  it('requires both capabilities before opening the transaction when granting products', async () => {
    const run = vi.fn(async () => { throw new Error('Forbidden requests must not open a transaction'); });
    const deps = { memberCreation: { run }, clock, ids: { nextId: () => 'unused' } };
    for (const capabilities of [['member:create'], ['member:grant:write']] as const) {
      await expect(createMember({ ...ctx, capabilities }, { ...input, productIds: ['product'] }, deps))
        .resolves.toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('does not overwrite a member or audit a duplicate request', async () => {
    const { deps, ensureUser, members, audit } = fixture();
    await createMember(ctx, input, deps);
    await expect(createMember(ctx, { ...input, displayName: 'Replacement' }, deps))
      .resolves.toMatchObject({ ok: false, error: { code: 'member_email_exists' } });
    expect(members).toMatchObject([{ displayName: 'New Member' }]);
    expect(ensureUser).toHaveBeenCalledTimes(1);
    expect(audit).toHaveLength(1);
  });
});
