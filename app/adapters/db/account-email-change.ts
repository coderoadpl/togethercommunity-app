import { and, eq, inArray, isNull, like, lte, ne, or, sql } from 'drizzle-orm';

import { languageSchema, normalizeEmail } from '#core/domain/index.js';
import type { AccountEmailChangeRepository, EmailChangeApplyOutcome, EmailChangeNotice } from '#core/server/index.js';

import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { uniqueViolation } from './pg-errors.js';
import { accountEmailChangeRequests, devMagicLinks, members, memberSignInProofs, session, user, verification } from './schema.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const magicLinkFor = (address: string) => and(
  like(verification.identifier, 'magic-link:%'),
  sql`strpos(lower(${verification.value}), ${`"email":${JSON.stringify(address)}`}) > 0`,
);

const deleteSignInTokens = async (tx: Tx, userId: string, addresses: readonly string[]): Promise<void> => {
  const pending = await tx.delete(verification).where(or(
    eq(verification.value, userId),
    sql`strpos(${verification.value}, ${`"userData":{"id":${JSON.stringify(userId)}`}) > 0`,
    sql`strpos(${verification.value}, ${`"userId":${JSON.stringify(userId)}`}) > 0`,
    ...addresses.map(magicLinkFor),
  )).returning({ identifier: verification.identifier });
  if (pending.length > 0) {
    await tx.delete(verification).where(inArray(verification.identifier, pending.flatMap(({ identifier }) => [
      `2fa-attempts-${identifier}`, `2fa-otp-${identifier}`, `magic-link-team:${identifier}`,
    ])));
  }
  await tx.delete(devMagicLinks).where(inArray(devMagicLinks.email, [...addresses]));
};

const applyInTransaction = async (
  tx: Tx,
  input: { tokenHash: string; tenantId: string; now: string; notice: EmailChangeNotice },
): Promise<EmailChangeApplyOutcome> => {
  // Member erasure in this workspace takes this lock before its member and account rows, so the two run one after the other.
  await lockEmailEventErasure(tx, input.tenantId);
  const [request] = await tx.delete(accountEmailChangeRequests)
    .where(and(eq(accountEmailChangeRequests.tokenHash, input.tokenHash), eq(accountEmailChangeRequests.tenantId, input.tenantId)))
    .returning();
  if (request === undefined) return { status: 'invalid' };
  if (request.expiresAt.getTime() <= Date.parse(input.now)) return { status: 'expired' };

  // Erasure in another workspace holds a different lock, so only locking the member rows before the account row, as erasure does, keeps the two from deadlocking.
  await tx.select({ id: members.id }).from(members)
    .where(eq(members.userId, request.userId))
    .orderBy(members.tenantId, members.id).for('update');
  const [account] = await tx.select({ email: user.email }).from(user)
    .where(eq(user.id, request.userId)).for('update');
  if (account === undefined) return { status: 'invalid' };
  const previousEmail = normalizeEmail(account.email);
  const newEmail = normalizeEmail(request.newEmail);
  if (previousEmail === newEmail) return { status: 'invalid' };

  const [holder] = await tx.select({ id: user.id }).from(user)
    .where(and(eq(user.email, newEmail), ne(user.id, request.userId))).limit(1);
  if (holder !== undefined) return { status: 'taken' };
  try {
    await tx.transaction(async (savepoint) => {
      await savepoint.update(user).set({
        email: newEmail,
        emailVerified: true,
        updatedAt: new Date(input.now),
      }).where(eq(user.id, request.userId));
      await savepoint.execute(sql`UPDATE ${user} SET "sign_in_incarnation" = gen_random_uuid() WHERE ${user.id} = ${request.userId}`);
    });
  } catch (error) {
    if (uniqueViolation(error)) return { status: 'taken' };
    throw error;
  }

  await tx.update(members).set({ email: newEmail }).where(and(
    eq(members.userId, request.userId),
    isNull(members.deletedAt),
    ne(members.userId, sql`'deleted:' || ${members.id}`),
  ));
  await tx.delete(memberSignInProofs).where(eq(memberSignInProofs.userId, request.userId));
  await deleteSignInTokens(tx, request.userId, [previousEmail, newEmail]);
  await tx.delete(accountEmailChangeRequests).where(eq(accountEmailChangeRequests.userId, request.userId));
  await tx.delete(session).where(eq(session.userId, request.userId));

  const [member] = await tx.select({ id: members.id }).from(members).where(and(
    eq(members.tenantId, request.tenantId),
    eq(members.userId, request.userId),
    isNull(members.deletedAt),
  )).limit(1);
  const changed = {
    status: 'changed',
    userId: request.userId,
    tenantId: request.tenantId,
    memberId: member?.id ?? null,
    previousEmail,
    newEmail,
    language: languageSchema.parse(request.language),
  } as const;
  const notice = input.notice(changed);
  const queued = await createEmailOutboxRepository(tx).enqueue(notice);
  if (!queued.ok) throw new Error(`Email change notice ${notice.id} not queued: ${queued.error.message}`);
  return changed;
};

export const createAccountEmailChangeRepository = (db: Db): AccountEmailChangeRepository => ({
  replacePending: async (input) => {
    await db.transaction(async (tx) => {
      await tx.delete(accountEmailChangeRequests).where(eq(accountEmailChangeRequests.userId, input.userId));
      await tx.insert(accountEmailChangeRequests).values({
        ...input,
        newEmail: normalizeEmail(input.newEmail),
        createdAt: new Date(input.createdAt),
        expiresAt: new Date(input.expiresAt),
      });
    });
  },
  discardPending: async (userId) => {
    await db.delete(accountEmailChangeRequests).where(eq(accountEmailChangeRequests.userId, userId));
  },
  findPending: async (tokenHash) => {
    const [row] = await db.select({
      userId: accountEmailChangeRequests.userId,
      tenantId: accountEmailChangeRequests.tenantId,
      newEmail: accountEmailChangeRequests.newEmail,
      expiresAt: accountEmailChangeRequests.expiresAt,
    }).from(accountEmailChangeRequests)
      .where(eq(accountEmailChangeRequests.tokenHash, tokenHash)).limit(1);
    return row === undefined ? null : { ...row, expiresAt: row.expiresAt.toISOString() };
  },
  apply: (input) => db.transaction((tx) => applyInTransaction(tx, input), { isolationLevel: 'read committed' }),
  purgeExpiredBefore: async (cutoff) => {
    const purged = await db.delete(accountEmailChangeRequests)
      .where(lte(accountEmailChangeRequests.expiresAt, new Date(cutoff)))
      .returning({ id: accountEmailChangeRequests.id });
    return purged.length;
  },
});
