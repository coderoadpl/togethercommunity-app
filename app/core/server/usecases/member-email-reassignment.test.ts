import { describe, expect, it, vi } from 'vitest';

import {
  appError, err, maskEmailAddress, memberMovedNotice, memberReceivedNotice, prerenderedTransactionalPayload,
  type AppError, type Capability, type Language, type Member, type ProductGrant, type TenantSettings,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { MemberEmailReassignmentTransaction, TransferableGrant } from '../member-email-reassignment-ports.js';
import type { EmailOutboxEnqueueInput, EmailOutboxRepository } from '../ports.js';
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

type Repositories = Omit<Parameters<Parameters<MemberEmailReassignmentTransaction['run']>[1]>[0], 'emailOutbox'>;

const receiver: Member = { ...member, id: 'member-b', userId: 'user-b', email: 'second.person@example.test' };

const sourceGrant: ProductGrant = {
  id: 'grant-a', tenantId: 'tenant', memberId: 'member-a', productId: 'course', mode: 'live', source: 'stripe',
  startsAt: '2026-01-01T00:00:00.000Z', expiresAt: null, legacyId: null, createdAt: now,
};

const movingGrant: TransferableGrant = { ...sourceGrant, transferredFromMemberId: null };

const repositoriesFor = (overrides: { store?: Partial<Repositories['store']> } = {}) => {
  const writes: string[] = [];
  let ensuredEmail: string | null = null;
  const repositories: Repositories = {
    authPort: {
      ensureUser: async (email) => {
        ensuredEmail = email;
        return { userId: 'user-b', created: false };
      },
    },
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
      createGrant: async (_tenantId, grant) => {
        writes.push(`create:${grant.memberId}:${grant.productId}`);
        return true;
      },
      setGrantWindow: async (_tenantId, grantId, window) => {
        writes.push(`window:${grantId}:${window.startsAt}`);
        return sourceGrant;
      },
      revokeGrant: async (_tenantId, grantId) => {
        writes.push(`revoke:${grantId}`);
        return sourceGrant;
      },
      listForMemberWithProductNames: async () => [],
      listActiveForMember: async () => [],
      listGrantedProducts: async () => [],
    },
    store: {
      lockMember: async () => member,
      findMemberByUserId: async () => null,
      isStaff: async () => false,
      lockAccountEmail: async () => ensuredEmail,
      repointMember: async () => ({ ...member, userId: 'user-b', email: 'second.person@example.test' }),
      hasOpenSubscription: async () => false,
      listUnexpiredGrants: async () => [],
      lockGrantsForProducts: async () => [],
      markTransferred: async (_tenantId, grantId, originMemberId) => {
        writes.push(`origin:${grantId}:${originMemberId}`);
        return true;
      },
      placeTransferredWindow: async (_tenantId, grantId, placement) => {
        writes.push(`place:${grantId}:${placement.startsAt}:${placement.originMemberId}`);
        return true;
      },
      ...overrides.store,
    },
    auditEvents: {
      record: async (_tenantId, event) => {
        writes.push(`audit:${event.kind}`);
      },
    },
  };
  return { repositories, writes };
};

const settingsWith = (defaultLanguage: Language): TenantSettings => ({
  name: 'Studio',
  defaultLanguage,
  socialLinks: [],
  signInNotice: { enabled: false, text: '' },
  billingPortalUrl: null,
  bunnyStreamLibraryId: null,
  bunnyStreamCdnHostname: null,
  logoUrl: null,
  logoDarkUrl: null,
  accentColor: null,
  accentLight: null,
  faviconUrl: null,
  ogTitle: null,
  ogDescription: null,
  ogImageUrl: null,
  supportEmail: null,
  supportUrl: null,
  termsUrl: null,
  privacyUrl: null,
  defaultHomeSpaceId: null,
});

const transferScenario = (store: Partial<Repositories['store']>) =>
  repositoriesFor({
    store: {
      lockMember: async (_tenantId, memberId) => (memberId === receiver.id ? receiver : member),
      findMemberByUserId: async (_tenantId, userId) => (userId === receiver.userId ? receiver : null),
      listUnexpiredGrants: async (_tenantId, memberId) => (memberId === member.id ? [movingGrant] : []),
      ...store,
    },
  });

const fixture = () => {
  const enqueued: EmailOutboxEnqueueInput[] = [];
  const emailOutbox: Pick<EmailOutboxRepository, 'enqueue'> = {
    enqueue: async (input) => {
      enqueued.push(input);
      return { ok: true, value: { id: input.id } };
    },
  };
  const opened: string[] = [];
  const script: { repositories: Repositories | null; refusal: AppError | null } = { repositories: null, refusal: null };
  const run: MemberEmailReassignmentTransaction['run'] = async (tenantId, operation) => {
    opened.push(tenantId);
    if (script.refusal !== null) return err(script.refusal);
    if (script.repositories === null) throw new Error('The test opened an unscripted transaction');
    return operation({ ...script.repositories, emailOutbox });
  };
  const dispatchEmail = vi.fn();
  const deps: MemberEmailReassignmentDeps = {
    memberEmailReassignment: { run },
    tenants: {
      findById: async () => ({ id: 'tenant', slug: 'workspace', name: 'Studio <b>', status: 'active', plan: 'hosted', contentVersion: 1 }),
      findSettings: async () => null,
    },
    dispatchEmail,
    clock: { nowIso: () => now },
    ids: { nextId: () => 'id' },
  };
  return { deps, opened, script, emailOutbox, enqueued, dispatchEmail };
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
    script.repositories = repositoriesFor().repositories;

    const result = await changeMemberEmail(ctxWith(['member:email:reassign']), { memberId: 'member-a', email: 'second.person@example.test' }, deps);

    expect(result).toEqual({ ok: true, value: { memberId: 'member-a' } });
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

describe.each([
  ['an email change', () => repositoriesFor().repositories, changeMemberEmail],
  ['an access transfer', () => transferScenario({}).repositories, transferMemberAccess],
] as const)('notices inside the transaction of %s', (_action, repositories, action) => {
  const OLD = member.email;
  const NEW = receiver.email;

  const scenario = (refused: string | null = null) => {
    const { deps, script, emailOutbox, enqueued, dispatchEmail } = fixture();
    script.repositories = repositories();
    const enqueue = emailOutbox.enqueue;
    emailOutbox.enqueue = async (input) => (input.to === refused ? err(appError('internal', 'outbox unavailable')) : enqueue(input));
    const run = () => action(ctxWith(['member:email:reassign']), { memberId: member.id, email: NEW }, deps);
    return { deps, run, enqueued, dispatchEmail };
  };

  it.each([OLD, NEW])('refuses the change so the transaction rolls back when the notice to %s cannot be queued', async (refused) => {
    const { run, dispatchEmail } = scenario(refused);

    const result = await run();

    expect(result).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(dispatchEmail).not.toHaveBeenCalled();
  });

  it('starts delivery only after the transaction has returned', async () => {
    const { deps, run, dispatchEmail } = scenario();
    const transaction = deps.memberEmailReassignment;
    const dispatchesBeforeCommit: number[] = [];
    deps.memberEmailReassignment = {
      run: async (tenantId, operation) => {
        const outcome = await transaction.run(tenantId, operation);
        dispatchesBeforeCommit.push(dispatchEmail.mock.calls.length);
        return outcome;
      },
    };

    expect((await run()).ok).toBe(true);

    expect(dispatchesBeforeCommit).toEqual([0]);
    expect(dispatchEmail).toHaveBeenCalledOnce();
  });

  it('opens no transaction when the workspace lookup fails', async () => {
    const { deps, opened, enqueued } = fixture();
    deps.tenants.findSettings = async () => { throw new Error('settings lookup unavailable'); };

    await expect(action(ctxWith(['member:email:reassign']), { memberId: member.id, email: NEW }, deps)).rejects.toThrow('settings lookup unavailable');

    expect(opened).toEqual([]);
    expect(enqueued).toEqual([]);
  });
});

describe('language of the reassignment notices', () => {
  const payloads = (mode: 'change' | 'transfer', languages: { moved: Language; received: Language }) => [
    prerenderedTransactionalPayload(memberMovedNotice(languages.moved, { mode, tenantName: 'Studio <b>', maskedEmail: maskEmailAddress(receiver.email) })),
    prerenderedTransactionalPayload(memberReceivedNotice(languages.received, { mode, tenantName: 'Studio <b>' })),
  ];
  const input = { memberId: member.id, email: receiver.email };

  it('writes a transfer to each member in their own language, then in the workspace language', async () => {
    const { deps, script, enqueued } = fixture();
    const source: Member = { ...member, language: 'en' };
    const target: Member = { ...receiver, language: null };
    deps.tenants.findSettings = async () => settingsWith('pl');
    script.repositories = transferScenario({
      lockMember: async (_tenantId, memberId) => (memberId === target.id ? target : source),
      findMemberByUserId: async () => target,
    }).repositories;

    await transferMemberAccess(ctxWith(['member:email:reassign']), input, deps);

    expect(enqueued.map(({ payload }) => payload)).toEqual(payloads('transfer', { moved: 'en', received: 'pl' }));
  });

  it.each([
    ['the member language', 'en', 'pl', 'en'],
    ['the workspace language when the member has none', null, 'pl', 'pl'],
  ] as const)('writes both notices of an email change in %s', async (_case, language, workspaceLanguage, expected) => {
    const { deps, script, enqueued } = fixture();
    deps.tenants.findSettings = async () => settingsWith(workspaceLanguage);
    script.repositories = repositoriesFor({ store: { lockMember: async () => ({ ...member, language }) } }).repositories;

    await changeMemberEmail(ctxWith(['member:email:reassign']), input, deps);

    expect(enqueued.map(({ payload }) => payload)).toEqual(payloads('change', { moved: expected, received: expected }));
  });
});

describe('member email reassignment onto an account that changes its address', () => {
  it.each([
    ['change', changeMemberEmail],
    ['transfer', transferMemberAccess],
  ] as const)('refuses the %s when the account no longer holds the address once locked', async (_mode, action) => {
    const { deps, script, enqueued } = fixture();
    const repointed: string[] = [];
    const { repositories, writes } = transferScenario({
      findMemberByUserId: async () => null,
      lockAccountEmail: async () => 'moved.on@example.test',
      repointMember: async (_tenantId, memberId) => {
        repointed.push(memberId);
        return null;
      },
    });
    script.repositories = repositories;

    const result = await action(ctxWith(['member:email:reassign']), { memberId: member.id, email: receiver.email }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect([...repointed, ...writes, ...enqueued.map(({ to }) => to)]).toEqual([]);
  });
});

describe('member access transfer onto a receiving member', () => {
  const transfer = (repositories: Repositories) => {
    const { deps, script } = fixture();
    script.repositories = repositories;
    return transferMemberAccess(ctxWith(['member:email:reassign']), { memberId: member.id, email: receiver.email }, deps);
  };

  const receivingRow = (fields: Partial<ProductGrant>): ProductGrant => ({
    ...sourceGrant, id: 'grant-b', memberId: receiver.id, source: 'manual', ...fields,
  });

  it.each([
    ['a manual grant', receivingRow({ source: 'manual' })],
    ['a payment-backed grant', receivingRow({ source: 'stripe', expiresAt: '2027-06-01T00:00:00.000Z' })],
    ['a grant in the other mode', receivingRow({ mode: 'test' })],
  ])('refuses the whole transfer when the receiving member holds %s for a moved product', async (_case, held) => {
    const { repositories, writes } = transferScenario({ lockGrantsForProducts: async () => [held] });

    const result = await transfer(repositories);

    expect(result).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'recipient_access' } } });
    expect(writes).toEqual([]);
  });

  it('refuses the whole transfer when the receiving member has an open subscription for a moved product', async () => {
    const subscriptionChecks: (readonly string[] | undefined)[] = [];
    const { repositories, writes } = transferScenario({
      hasOpenSubscription: async (_tenantId, memberId, _now, productIds) => {
        subscriptionChecks.push(productIds);
        return memberId === receiver.id;
      },
    });

    const result = await transfer(repositories);

    expect(result).toMatchObject({ ok: false, error: { details: { reason: 'recipient_subscription' } } });
    expect(subscriptionChecks).toEqual([undefined, ['course']]);
    expect(writes).toEqual([]);
  });

  it('reuses an expired receiving row of the same mode and stamps the original holder on it', async () => {
    const { repositories, writes } = transferScenario({
      lockGrantsForProducts: async () => [receivingRow({ source: 'stripe', expiresAt: '2026-02-01T00:00:00.000Z' })],
    });

    const result = await transfer(repositories);

    expect(result).toMatchObject({ ok: true, value: { movedGrants: 1 } });
    expect(writes).toEqual([
      'place:grant-b:2026-01-01T00:00:00.000Z:member-a',
      'revoke:grant-a',
      'audit:member.access_transferred',
    ]);
  });

  it('keeps the first holder as the origin when transferred access moves on', async () => {
    const { repositories, writes } = transferScenario({
      listUnexpiredGrants: async (_tenantId, memberId) => (memberId === member.id ? [{ ...movingGrant, transferredFromMemberId: 'member-origin' }] : []),
    });

    const result = await transfer(repositories);

    expect(result.ok).toBe(true);
    expect(writes).toEqual(['create:member-b:course', 'origin:id:member-origin', 'revoke:grant-a', 'audit:member.access_transferred']);
  });

  it('refuses to move a test grant onto an expired live record of the receiving member', async () => {
    const { repositories, writes } = transferScenario({
      listUnexpiredGrants: async (_tenantId, memberId) => (memberId === member.id ? [{ ...movingGrant, mode: 'test' }] : []),
      lockGrantsForProducts: async () => [receivingRow({ expiresAt: '2026-02-01T00:00:00.000Z' })],
    });

    const result = await transfer(repositories);

    expect(result).toMatchObject({ ok: false, error: { details: { reason: 'recipient_live_record' } } });
    expect(writes).toEqual([]);
  });
});
