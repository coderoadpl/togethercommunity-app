import { and, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';

import { productGrantSchema, type AppError, type Result } from '#core/domain/index.js';
import type {
  AuthPort,
  MemberEmailReassignmentStore,
  MemberEmailReassignmentTransaction,
} from '#core/server/index.js';

import { createChangeProposalPeopleReader } from './change-proposal-people.js';
import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { appendGrantMemberEvent } from './member-events.js';
import { createTenantAuditEventRepository } from './impersonation.js';
import { createMemberRepository, createProductGrantRepository } from './repositories.js';
import { memberSubscriptions, members, productGrants, user } from './schema.js';

type TransactionDb = Parameters<Parameters<Db['transaction']>[0]>[0];

const UNIQUE_VIOLATION = '23505';

const isUniqueViolation = (cause: unknown): boolean =>
  typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === UNIQUE_VIOLATION;

const createMemberEmailReassignmentStore = (tx: Db): MemberEmailReassignmentStore => {
  const memberRepository = createMemberRepository(tx);
  return {
    lockMember: async (tenantId, memberId) => {
      const [locked] = await tx
        .select({ id: members.id })
        .from(members)
        .where(and(eq(members.tenantId, tenantId), eq(members.id, memberId)))
        .for('update');
      return locked === undefined ? null : memberRepository.findById(tenantId, locked.id);
    },
    findMemberByUserId: async (tenantId, userId) => {
      const [row] = await tx
        .select({ id: members.id })
        .from(members)
        .where(and(eq(members.tenantId, tenantId), eq(members.userId, userId)));
      return row === undefined ? null : memberRepository.findById(tenantId, row.id);
    },
    isStaff: async (tenantId, userId) =>
      (await createChangeProposalPeopleReader(tx).read(tenantId, [userId])).length > 0,
    lockAccountEmail: async (userId) => {
      const [row] = await tx.select({ email: user.email }).from(user).where(eq(user.id, userId)).for('share');
      return row?.email ?? null;
    },
    repointMember: async (tenantId, memberId, account) => {
      try {
        const rows = await tx.transaction(async (savepoint) => savepoint
          .update(members)
          .set({ userId: account.userId, email: account.email })
          .where(and(eq(members.tenantId, tenantId), eq(members.id, memberId), isNull(members.deletedAt)))
          .returning({ id: members.id }));
        const [row] = rows;
        return row === undefined ? null : memberRepository.findById(tenantId, row.id);
      } catch (cause) {
        if (isUniqueViolation(cause)) return null;
        throw cause;
      }
    },
    hasOpenSubscription: async (tenantId, memberId, now, productIds) => {
      const [open] = await tx
        .select({ id: memberSubscriptions.id })
        .from(memberSubscriptions)
        .where(and(
          eq(memberSubscriptions.tenantId, tenantId),
          eq(memberSubscriptions.memberId, memberId),
          productIds === undefined ? undefined : inArray(memberSubscriptions.productId, [...productIds]),
          or(
            inArray(memberSubscriptions.status, ['active', 'past_due']),
            gt(memberSubscriptions.currentPeriodEnd, now),
          ),
        ))
        .limit(1);
      return open !== undefined;
    },
    listUnexpiredGrants: async (tenantId, memberId, now) => {
      const rows = await tx
        .select()
        .from(productGrants)
        .where(and(
          eq(productGrants.tenantId, tenantId),
          eq(productGrants.memberId, memberId),
          or(isNull(productGrants.expiresAt), gt(productGrants.expiresAt, now)),
        ))
        .orderBy(productGrants.productId)
        .for('update');
      return rows.map((row) => ({ ...productGrantSchema.parse(row), transferredFromMemberId: row.transferredFromMemberId }));
    },
    lockGrantsForProducts: async (tenantId, memberId, productIds) => {
      if (productIds.length === 0) return [];
      const rows = await tx
        .select()
        .from(productGrants)
        .where(and(
          eq(productGrants.tenantId, tenantId),
          eq(productGrants.memberId, memberId),
          inArray(productGrants.productId, [...productIds]),
        ))
        .orderBy(productGrants.productId)
        .for('update');
      return rows.map((row) => productGrantSchema.parse(row));
    },
    markTransferred: async (tenantId, grantId, originMemberId) => {
      const rows = await tx
        .update(productGrants)
        .set({ source: 'manual', transferredFromMemberId: originMemberId })
        .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.id, grantId)))
        .returning({ id: productGrants.id });
      return rows.length > 0;
    },
    placeTransferredWindow: async (tenantId, grantId, { startsAt, expiresAt, occurredAt, originMemberId }) => {
      const [row] = await tx
        .update(productGrants)
        .set({
          startsAt,
          expiresAt,
          source: 'manual',
          transferredFromMemberId: originMemberId,
          eventRevision: sql`${productGrants.eventRevision} + 1`,
        })
        .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.id, grantId)))
        .returning();
      if (row === undefined) return false;
      await appendGrantMemberEvent(tx, {
        tenantId,
        memberId: row.memberId,
        type: 'grant',
        payload: { grantId: row.id, productId: row.productId, source: row.source, startsAt: row.startsAt, expiresAt: row.expiresAt },
        occurredAt,
      }, row.eventRevision);
      return true;
    },
  };
};

export const createMemberEmailReassignmentTransaction = (
  db: Db,
  bindAuth: (tx: TransactionDb) => Pick<AuthPort, 'ensureUser'>,
): MemberEmailReassignmentTransaction => ({
  run: async (tenantId, operation) => {
    let rejected: Result<never, AppError> | null = null;
    try {
      return await db.transaction(async (tx) => {
        await lockEmailEventErasure(tx, tenantId);
        const result = await operation({
          authPort: bindAuth(tx),
          members: createMemberRepository(tx),
          grants: createProductGrantRepository(tx),
          store: createMemberEmailReassignmentStore(tx),
          auditEvents: createTenantAuditEventRepository(tx),
          emailOutbox: createEmailOutboxRepository(tx),
        });
        if (!result.ok) {
          rejected = result;
          tx.rollback();
        }
        return result;
      }, { isolationLevel: 'read committed' });
    } catch (cause) {
      if (rejected !== null) return rejected;
      throw cause;
    }
  },
});
