import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DELETED_MEMBER_DISPLAY, emailChangedNotice, maskEmailAddress, memberTombstone, prerenderedTransactionalPayload } from '#core/domain/index.js';
import type { EmailChangeNotice } from '#core/server/index.js';

import { createAccountEmailChangeRepository } from './account-email-change.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { captureMemberSignInBinding, recordMemberSignIn } from './member-events.js';
import { createMemberErasureRepository } from './repositories.js';
import * as dbSchema from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const NOW = '2026-12-20T12:00:00.000Z';
const LATER = '2026-12-20T12:10:00.000Z';
const EXPIRY = '2026-12-20T12:30:00.000Z';
const TENANT = 'tenant-email-change';
const NEIGHBOUR = 'tenant-email-change-neighbour';

let database: Awaited<ReturnType<typeof createTestDatabase>>;

const hashOf = (seed: string) => seed.repeat(64).slice(0, 64);

const seedAccount = async (key: string, emailVerified = false) => {
  const userId = `user-${key}`;
  const oldEmail = `${key}@example.test`;
  await database.db.insert(dbSchema.user).values({ id: userId, name: key, email: oldEmail, emailVerified });
  await database.db.insert(dbSchema.members).values([
    { id: `member-${key}`, tenantId: TENANT, userId, email: oldEmail, createdAt: NOW },
    { id: `member-${key}-n`, tenantId: NEIGHBOUR, userId, email: oldEmail, createdAt: NOW },
  ]);
  return { userId, oldEmail, newEmail: `${key}.new@example.test`, memberId: `member-${key}` };
};

const requestChange = (userId: string, newEmail: string, tokenHash: string, expiresAt = EXPIRY) =>
  createAccountEmailChangeRepository(database.db).replacePending({
    id: `request-${tokenHash.slice(0, 6)}`, userId, tenantId: TENANT, newEmail, language: 'en', tokenHash, createdAt: NOW, expiresAt,
  });

const noticeAs = (id: string): EmailChangeNotice => (changed) => ({
  id,
  tenantId: changed.tenantId,
  owner: { memberId: changed.memberId, contactId: null },
  to: changed.previousEmail,
  payload: prerenderedTransactionalPayload(emailChangedNotice(changed.language, { tenantName: 'Email change', maskedEmail: maskEmailAddress(changed.newEmail) })),
  tenantTransportRequired: false,
  now: LATER,
});

const outboxRow = async (id: string) =>
  (await database.db.select({ to: dbSchema.emailOutbox.to, ownerMemberId: dbSchema.emailOutbox.ownerMemberId }).from(dbSchema.emailOutbox).where(eq(dbSchema.emailOutbox.id, id)))[0];

const incarnationOf = async (userId: string) =>
  (await database.db.select({ value: sql<string>`"sign_in_incarnation"::text` }).from(dbSchema.user).where(eq(dbSchema.user.id, userId)))[0]?.value;

const accountOf = async (userId: string) =>
  (await database.db.select({ email: dbSchema.user.email, emailVerified: dbSchema.user.emailVerified }).from(dbSchema.user).where(eq(dbSchema.user.id, userId)))[0];

const waitingForAdvisoryLock = async () => {
  const result: unknown = await database.db.execute(sql`select exists (select 1 from pg_locks l join pg_stat_activity a on a.pid = l.pid
    where a.datname = current_database() and l.locktype = 'advisory' and l.granted = false) as waiting`);
  if (typeof result !== 'object' || result === null || !('rows' in result) || !Array.isArray(result.rows)) throw new Error('Missing lock state');
  const [row]: unknown[] = result.rows;
  return typeof row === 'object' && row !== null && 'waiting' in row && row.waiting === true;
};

const rowLockWaiters = async () => {
  const result: unknown = await database.db.execute(sql`select count(*)::int as waiting from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock' and wait_event in ('transactionid', 'tuple')`);
  if (typeof result !== 'object' || result === null || !('rows' in result) || !Array.isArray(result.rows)) throw new Error('Missing lock state');
  const [row]: unknown[] = result.rows;
  if (typeof row !== 'object' || row === null || !('waiting' in row) || typeof row.waiting !== 'number') throw new Error('Missing lock state');
  return row.waiting;
};

const latch = () => {
  let resolve: () => void = () => { throw new Error('Latch not initialized'); };
  const promise = new Promise<void>((notify) => { resolve = notify; });
  return { resolve, promise };
};

beforeAll(async () => {
  database = await createTestDatabase('together_account_email_change_test', baseDatabaseUrl);
  await database.db.insert(dbSchema.tenants).values([
    { id: TENANT, slug: 'email-change', name: 'Email change', createdAt: NOW },
    { id: NEIGHBOUR, slug: 'email-change-neighbour', name: 'Neighbour', createdAt: NOW },
  ]);
}, 60_000);

afterAll(async () => {
  await database.close();
});

describe('account email change repository', () => {
  it('moves the address atomically and signs the account out everywhere', async () => {
    const account = await seedAccount('ada', true);
    const { userId, oldEmail, newEmail } = account;
    await database.db.insert(dbSchema.members).values({ id: 'member-ada-erased', tenantId: NEIGHBOUR, userId: 'deleted:member-ada-erased', email: 'deleted-member@anonymized.invalid', createdAt: NOW, deletedAt: NOW });
    await database.db.insert(dbSchema.session).values([
      { id: 'session-ada-1', token: 'token-ada-1', userId, expiresAt: new Date(EXPIRY), updatedAt: new Date(NOW) },
      { id: 'session-ada-2', token: 'token-ada-2', userId, expiresAt: new Date(EXPIRY), updatedAt: new Date(NOW) },
    ]);
    await database.db.insert(dbSchema.verification).values([
      { id: 'v-reset', identifier: 'reset-password:abc', value: userId, expiresAt: new Date(EXPIRY), updatedAt: new Date(NOW) },
      { id: 'v-magic-old', identifier: 'magic-link:old', value: JSON.stringify({ email: oldEmail, name: '' }), expiresAt: new Date(EXPIRY), updatedAt: new Date(NOW) },
      { id: 'v-magic-new', identifier: 'magic-link:new', value: JSON.stringify({ email: newEmail }), expiresAt: new Date(EXPIRY), updatedAt: new Date(NOW) },
      { id: 'v-verify', identifier: 'email-verification:x', value: JSON.stringify({ userId }), expiresAt: new Date(EXPIRY), updatedAt: new Date(NOW) },
      { id: 'v-team', identifier: 'magic-link-team:magic-link:old', value: '{}', expiresAt: new Date(EXPIRY), updatedAt: new Date(NOW) },
      { id: 'v-other', identifier: 'magic-link:other', value: JSON.stringify({ email: 'other@example.test' }), expiresAt: new Date(EXPIRY), updatedAt: new Date(NOW) },
    ]);
    await database.db.insert(dbSchema.devMagicLinks).values([
      { email: oldEmail, url: 'https://platform.example.com/link', token: 'dev-old', createdAt: NOW },
      { email: 'other@example.test', url: 'https://platform.example.com/link', token: 'dev-other', createdAt: NOW },
    ]);
    await database.db.insert(dbSchema.tenantAdmins).values({ id: 'admin-ada', tenantId: TENANT, userId, role: 'admin' });
    await database.db.insert(dbSchema.tenantAdminInvitations).values({ id: 'invite-ada', tenantId: NEIGHBOUR, userId, email: oldEmail, invitedAt: NOW });
    const binding = await captureMemberSignInBinding(database.db, TENANT, userId);
    if (binding === null) throw new Error('Missing fixture sign-in binding');
    await recordMemberSignIn(database.db, TENANT, { userId, emailVerified: true, sessionId: 'session-ada-1', occurredAt: NOW, proof: { sessionId: 'session-ada-1', binding } });
    expect(await database.db.select().from(dbSchema.memberSignInProofs).where(eq(dbSchema.memberSignInProofs.userId, userId))).toHaveLength(1);
    const incarnation = await incarnationOf(userId);

    await requestChange(userId, ` ${newEmail.toUpperCase()} `, hashOf('a'));
    const outcome = await createAccountEmailChangeRepository(database.db).apply({ tokenHash: hashOf('a'), tenantId: TENANT, now: LATER, notice: noticeAs('notice-a') });

    expect(outcome).toEqual({ status: 'changed', userId, tenantId: TENANT, memberId: account.memberId, previousEmail: oldEmail, newEmail, language: 'en' });
    expect(await accountOf(userId)).toEqual({ email: newEmail, emailVerified: true });
    const memberEmails = await database.db.select({ id: dbSchema.members.id, email: dbSchema.members.email }).from(dbSchema.members)
      .where(sql`${dbSchema.members.id} LIKE 'member-ada%'`).orderBy(dbSchema.members.id);
    expect(memberEmails).toEqual([
      { id: 'member-ada', email: newEmail },
      { id: 'member-ada-erased', email: 'deleted-member@anonymized.invalid' },
      { id: 'member-ada-n', email: newEmail },
    ]);
    expect(await database.db.select().from(dbSchema.session).where(eq(dbSchema.session.userId, userId))).toEqual([]);
    expect((await database.db.select({ id: dbSchema.verification.id }).from(dbSchema.verification)).map(({ id }) => id)).toEqual(['v-other']);
    expect((await database.db.select({ email: dbSchema.devMagicLinks.email }).from(dbSchema.devMagicLinks)).map(({ email }) => email)).toEqual(['other@example.test']);
    expect(await database.db.select().from(dbSchema.memberSignInProofs).where(eq(dbSchema.memberSignInProofs.userId, userId))).toEqual([]);
    expect(await incarnationOf(userId)).not.toBe(incarnation);
    expect(await database.db.select({ role: dbSchema.tenantAdmins.role }).from(dbSchema.tenantAdmins).where(eq(dbSchema.tenantAdmins.userId, userId))).toEqual([{ role: 'admin' }]);
    expect(await database.db.select({ email: dbSchema.tenantAdminInvitations.email }).from(dbSchema.tenantAdminInvitations).where(eq(dbSchema.tenantAdminInvitations.userId, userId))).toEqual([{ email: oldEmail }]);
    expect(await database.db.select().from(dbSchema.accountEmailChangeRequests).where(eq(dbSchema.accountEmailChangeRequests.userId, userId))).toEqual([]);
    expect(await outboxRow('notice-a')).toEqual({ to: oldEmail, ownerMemberId: account.memberId });

    expect(await createAccountEmailChangeRepository(database.db).apply({ tokenHash: hashOf('a'), tenantId: TENANT, now: LATER, notice: noticeAs('notice-a') })).toEqual({ status: 'invalid' });
  });

  it('keeps only the latest request and stores the token hash alone', async () => {
    const { userId, newEmail } = await seedAccount('bea');
    const repository = createAccountEmailChangeRepository(database.db);
    await requestChange(userId, 'first@example.test', hashOf('b'));
    await requestChange(userId, newEmail, hashOf('c'));

    expect(await repository.findPending(hashOf('b'))).toBeNull();
    expect(await repository.findPending(hashOf('c'))).toEqual({ userId, tenantId: TENANT, newEmail, expiresAt: EXPIRY });
    expect(await repository.apply({ tokenHash: hashOf('b'), tenantId: TENANT, now: LATER, notice: noticeAs('notice-b') })).toEqual({ status: 'invalid' });

    await repository.discardPending(userId);
    expect(await repository.findPending(hashOf('c'))).toBeNull();

    await requestChange(userId, newEmail, hashOf('9'));
    expect(await repository.apply({ tokenHash: hashOf('9'), tenantId: TENANT, now: LATER, notice: noticeAs('notice-9') })).toMatchObject({ status: 'changed', newEmail });
    expect(await accountOf(userId)).toEqual({ email: newEmail, emailVerified: true });
  });

  it('refuses an expired link and a taken address without changing the account', async () => {
    const { userId, oldEmail, newEmail } = await seedAccount('cyd');
    const repository = createAccountEmailChangeRepository(database.db);

    await requestChange(userId, newEmail, hashOf('d'), LATER);
    expect(await repository.apply({ tokenHash: hashOf('d'), tenantId: TENANT, now: LATER, notice: noticeAs('notice-d') })).toEqual({ status: 'expired' });
    expect(await repository.findPending(hashOf('d'))).toBeNull();

    await requestChange(userId, newEmail, hashOf('f'));
    await database.db.insert(dbSchema.user).values({ id: 'user-cyd-rival', name: 'Rival', email: newEmail, emailVerified: true });
    expect(await repository.apply({ tokenHash: hashOf('f'), tenantId: TENANT, now: LATER, notice: noticeAs('notice-f') })).toEqual({ status: 'taken' });

    expect(await accountOf(userId)).toEqual({ email: oldEmail, emailVerified: false });
  });

  it('refuses a link on another workspace without consuming it, so it still works on its own', async () => {
    const { userId, oldEmail, newEmail } = await seedAccount('ivy');
    const repository = createAccountEmailChangeRepository(database.db);
    await requestChange(userId, newEmail, hashOf('e'));

    expect(await repository.apply({ tokenHash: hashOf('e'), tenantId: NEIGHBOUR, now: LATER, notice: noticeAs('notice-e') })).toEqual({ status: 'invalid' });
    expect(await repository.findPending(hashOf('e'))).toEqual({ userId, tenantId: TENANT, newEmail, expiresAt: EXPIRY });
    expect(await accountOf(userId)).toEqual({ email: oldEmail, emailVerified: false });

    expect(await repository.apply({ tokenHash: hashOf('e'), tenantId: TENANT, now: LATER, notice: noticeAs('notice-e') })).toMatchObject({ status: 'changed', newEmail });
    expect(await accountOf(userId)).toEqual({ email: newEmail, emailVerified: true });
  });

  it('rolls the whole change back and keeps the link usable when the notice cannot be queued', async () => {
    const { userId, oldEmail, newEmail, memberId } = await seedAccount('dee', true);
    await database.db.insert(dbSchema.session).values({ id: 'session-dee', token: 'token-dee', userId, expiresAt: new Date(EXPIRY), updatedAt: new Date(NOW) });
    await database.db.insert(dbSchema.verification).values({ id: 'v-dee-reset', identifier: 'reset-password:dee', value: userId, expiresAt: new Date(EXPIRY), updatedAt: new Date(NOW) });
    const occupied = await createEmailOutboxRepository(database.db).enqueue({
      id: 'notice-dee', tenantId: TENANT, owner: { memberId, contactId: null }, to: oldEmail,
      payload: prerenderedTransactionalPayload({ subject: 'Earlier message', html: '<p>Earlier</p>', text: 'Earlier' }), now: NOW,
    });
    expect(occupied.ok).toBe(true);
    const incarnation = await incarnationOf(userId);
    const repository = createAccountEmailChangeRepository(database.db);
    await requestChange(userId, newEmail, hashOf('4'));

    await expect(repository.apply({ tokenHash: hashOf('4'), tenantId: TENANT, now: LATER, notice: noticeAs('notice-dee') })).rejects.toThrow('not queued');

    expect(await accountOf(userId)).toEqual({ email: oldEmail, emailVerified: true });
    expect((await database.db.select({ email: dbSchema.members.email }).from(dbSchema.members).where(eq(dbSchema.members.userId, userId))).map(({ email }) => email))
      .toEqual([oldEmail, oldEmail]);
    expect(await incarnationOf(userId)).toBe(incarnation);
    expect((await database.db.select({ id: dbSchema.session.id }).from(dbSchema.session).where(eq(dbSchema.session.userId, userId)))).toEqual([{ id: 'session-dee' }]);
    expect((await database.db.select({ id: dbSchema.verification.id }).from(dbSchema.verification).where(eq(dbSchema.verification.value, userId)))).toEqual([{ id: 'v-dee-reset' }]);
    expect(await repository.findPending(hashOf('4'))).toEqual({ userId, tenantId: TENANT, newEmail, expiresAt: EXPIRY });

    expect(await repository.apply({ tokenHash: hashOf('4'), tenantId: TENANT, now: LATER, notice: noticeAs('notice-dee-retry') })).toMatchObject({ status: 'changed', newEmail });
    expect(await accountOf(userId)).toEqual({ email: newEmail, emailVerified: true });
    expect(await outboxRow('notice-dee-retry')).toEqual({ to: oldEmail, ownerMemberId: memberId });
  });

  it('waits for the workspace erasure lock before it touches the request, account or member rows', async () => {
    const { userId, newEmail } = await seedAccount('gil', true);
    const repository = createAccountEmailChangeRepository(database.db);
    await requestChange(userId, newEmail, hashOf('5'));
    const locked = latch();
    const release = latch();
    const erasure = database.db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, TENANT);
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    const confirm = repository.apply({ tokenHash: hashOf('5'), tenantId: TENANT, now: LATER, notice: noticeAs('notice-gil') });
    try {
      await vi.waitFor(async () => expect(await waitingForAdvisoryLock()).toBe(true));
      const untouched = await database.db.transaction(async (tx) => ({
        requests: await tx.select({ id: dbSchema.accountEmailChangeRequests.id }).from(dbSchema.accountEmailChangeRequests)
          .where(eq(dbSchema.accountEmailChangeRequests.tokenHash, hashOf('5'))).for('update', { noWait: true }),
        accounts: await tx.select({ id: dbSchema.user.id }).from(dbSchema.user).where(eq(dbSchema.user.id, userId)).for('update', { noWait: true }),
        members: await tx.select({ id: dbSchema.members.id }).from(dbSchema.members).where(eq(dbSchema.members.userId, userId)).orderBy(dbSchema.members.id).for('update', { noWait: true }),
      }));
      expect(untouched).toEqual({ requests: [{ id: `request-${hashOf('5').slice(0, 6)}` }], accounts: [{ id: userId }], members: [{ id: 'member-gil' }, { id: 'member-gil-n' }] });
    } finally {
      release.resolve();
      await erasure;
    }

    expect(await confirm).toMatchObject({ status: 'changed', newEmail });
    expect(await accountOf(userId)).toEqual({ email: newEmail, emailVerified: true });
  });

  it('confirms while another workspace erases the same account, both finishing without a deadlock', async () => {
    const { userId, newEmail, memberId } = await seedAccount('hal', true);
    const neighbourMemberId = `${memberId}-n`;
    const repository = createAccountEmailChangeRepository(database.db);
    await requestChange(userId, newEmail, hashOf('6'));
    const locked = latch();
    const release = latch();
    const holder = database.db.transaction(async (tx) => {
      await tx.select({ id: dbSchema.members.id }).from(dbSchema.members).where(eq(dbSchema.members.id, neighbourMemberId)).for('update');
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    const erasure = createMemberErasureRepository(database.db, { compute: (tenantId, email) => `${tenantId}:${email}` }).pseudonymize(NEIGHBOUR, {
      memberId: neighbourMemberId, deletedAt: LATER, tombstoneEmail: memberTombstone(neighbourMemberId).email,
      severedUserId: memberTombstone(neighbourMemberId).userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    });
    let confirm: ReturnType<typeof repository.apply> | undefined;
    try {
      await vi.waitFor(async () => expect(await rowLockWaiters()).toBe(1));
      confirm = repository.apply({ tokenHash: hashOf('6'), tenantId: TENANT, now: LATER, notice: noticeAs('notice-hal') });
      await vi.waitFor(async () => expect(await rowLockWaiters()).toBe(2));
    } finally {
      release.resolve();
      await holder;
    }

    expect(await Promise.allSettled([erasure, confirm])).toMatchObject([
      { status: 'fulfilled', value: { alreadyDeleted: false } },
      { status: 'fulfilled', value: { status: 'changed', newEmail } },
    ]);
    expect(await accountOf(userId)).toEqual({ email: newEmail, emailVerified: true });
    expect(await database.db.select({ id: dbSchema.members.id, email: dbSchema.members.email }).from(dbSchema.members)
      .where(inArray(dbSchema.members.id, [memberId, neighbourMemberId])).orderBy(dbSchema.members.id)).toEqual([
      { id: memberId, email: newEmail },
      { id: neighbourMemberId, email: memberTombstone(neighbourMemberId).email },
    ]);
  });

  it('removes pending requests in the workspace that erases the member', async () => {
    const { userId, newEmail } = await seedAccount('dot');
    await requestChange(userId, newEmail, hashOf('1'));

    await createMemberErasureRepository(database.db, { compute: (tenantId, email) => `${tenantId}:${email}` }).pseudonymize(TENANT, {
      memberId: 'member-dot', deletedAt: LATER, tombstoneEmail: memberTombstone('member-dot').email,
      severedUserId: memberTombstone('member-dot').userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    });

    expect(await database.db.select().from(dbSchema.accountEmailChangeRequests).where(eq(dbSchema.accountEmailChangeRequests.userId, userId))).toEqual([]);
  });

  it('purges only the requests that expired before the cutoff', async () => {
    const stale = await seedAccount('eve');
    const fresh = await seedAccount('fay');
    const repository = createAccountEmailChangeRepository(database.db);
    await requestChange(stale.userId, stale.newEmail, hashOf('2'), NOW);
    await requestChange(fresh.userId, fresh.newEmail, hashOf('3'), EXPIRY);

    expect(await repository.purgeExpiredBefore(LATER)).toBe(1);

    expect(await repository.findPending(hashOf('2'))).toBeNull();
    expect(await repository.findPending(hashOf('3'))).toMatchObject({ userId: fresh.userId });
  });
});
