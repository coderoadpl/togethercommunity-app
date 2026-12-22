import { describe, expect, it, vi } from 'vitest';

import { appError, err, type AppError, type Capability, type Member } from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { MemberEmailReassignmentTransaction } from '../member-email-reassignment-ports.js';
import type { EmailOutboxEnqueueInput } from '../ports.js';
import { changeMemberEmail, transferMemberAccess, type MemberEmailReassignmentDeps } from './member-email-reassignment.js';

const now = '2026-12-20T12:00:00.000Z';

const ctxWith = (capabilities: readonly Capability[], emailVerified = true): Ctx => ({
  identity: {
    userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified, image: null,
    tenantAccess: 'staff', tenantId: 'tenant', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'admin',
    memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null,
    memberVideoAutoplay: false,
  },
  capabilities,
});

const member: Member = {
  id: 'member-a', tenantId: 'tenant', userId: 'user-a', email: 'first@example.test', displayName: null, language: 'pl',
  tags: [], marketingConsents: {}, externalCustomerIds: {}, createdAt: now, deletedAt: null,
  bannedAt: null, bannedReason: null, bannedByUserId: null, dmOptOutAt: null,
};

type Repositories = Parameters<Parameters<MemberEmailReassignmentTransaction['run']>[1]>[0];

const fixture = () => {
  const opened: string[] = [];
  const script: { repositories: Repositories | null; refusal: AppError | null } = { repositories: null, refusal: null };
  const run: MemberEmailReassignmentTransaction['run'] = async (tenantId, operation) => {
    opened.push(tenantId);
    if (script.refusal !== null) return err(script.refusal);
    if (script.repositories === null) throw new Error('The test opened an unscripted transaction');
    return operation(script.repositories);
  };
  const enqueued: EmailOutboxEnqueueInput[] = [];
  const dispatchEmail = vi.fn();
  const deps: MemberEmailReassignmentDeps = {
    memberEmailReassignment: { run },
    tenants: {
      findById: async () => ({ id: 'tenant', slug: 'workspace', name: 'Studio <b>', status: 'active', plan: 'hosted', contentVersion: 1 }),
      findSettings: async () => null,
    },
    emailOutbox: {
      enqueue: async (input) => {
        enqueued.push(input);
        return { ok: true, value: { id: input.id } };
      },
    },
    dispatchEmail,
    clock: { nowIso: () => now },
    ids: { nextId: () => 'id' },
  };
  return { deps, opened, script, enqueued, dispatchEmail };
};

describe('member email reassignment authorization and input', () => {
  it.each([
    ['change', changeMemberEmail],
    ['transfer', transferMemberAccess],
  ] as const)('refuses %s without the reassignment capability before opening a transaction', async (_mode, action) => {
    const { deps, opened } = fixture();

    const result = await action(ctxWith(['member:remove', 'member:ban']), { memberId: 'member-a', email: 'next@example.test' }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(opened).toEqual([]);
  });

  it('refuses a staff account whose own address is unverified', async () => {
    const { deps, opened } = fixture();

    const result = await changeMemberEmail(ctxWith(['member:email:reassign'], false), { memberId: 'member-a', email: 'next@example.test' }, deps);

    expect(result.ok).toBe(false);
    expect(opened).toEqual([]);
  });

  it.each([
    { memberId: 'member-a', email: 'not-an-address' },
    { memberId: 'member-a', email: 'next@example.test', reason: 'Moved to next@example.test' },
    { memberId: 'member-a', email: 'next@example.test', extra: true },
    { memberId: 'member-a', email: 'next@example.test', reason: 'x'.repeat(501) },
  ])('rejects the payload %j as a validation error', async (payload) => {
    const { deps, opened } = fixture();

    const result = await transferMemberAccess(ctxWith(['member:email:reassign']), payload, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(opened).toEqual([]);
  });
});

describe('member email reassignment notices', () => {
  it('tells the old address only a masked new address and the new address no old one', async () => {
    const { deps, script, enqueued, dispatchEmail } = fixture();
    script.repositories = {
      authPort: { ensureUser: async () => ({ userId: 'user-b', created: false }) },
      members: {
        findById: async () => member,
        findByEmail: async () => null,
        create: async () => undefined,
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
      store: {
        lockMember: async () => member,
        findMemberByUserId: async () => null,
        isStaff: async () => false,
        repointMember: async () => ({ ...member, userId: 'user-b', email: 'second.person@example.test' }),
        hasOpenSubscription: async () => false,
        listUnexpiredGrants: async () => [],
      },
      auditEvents: { record: async () => undefined },
    };

    const result = await changeMemberEmail(ctxWith(['member:email:reassign']), { memberId: 'member-a', email: 'second.person@example.test' }, deps);

    expect(result).toEqual({ ok: true, value: { memberId: 'member-a', createdAccount: false } });
    expect(enqueued.map(({ to }) => to)).toEqual(['first@example.test', 'second.person@example.test']);
    const [toOld, toNew] = enqueued.map(({ payload }) => JSON.stringify(payload));
    expect(toOld).not.toContain('second.person@example.test');
    expect(toNew).not.toContain('first@example.test');
    expect(toOld).toContain('Studio &lt;b&gt;');
    expect(dispatchEmail).toHaveBeenCalledOnce();
  });

  it('sends nothing when the transaction refuses', async () => {
    const { deps, script, enqueued, dispatchEmail } = fixture();
    script.refusal = appError('conflict', 'refused', { reason: 'staff' });

    const result = await transferMemberAccess(ctxWith(['member:email:reassign']), { memberId: 'member-a', email: 'next@example.test' }, deps);

    expect(result).toMatchObject({ ok: false, error: { details: { reason: 'staff' } } });
    expect(enqueued).toEqual([]);
    expect(dispatchEmail).not.toHaveBeenCalled();
  });
});
