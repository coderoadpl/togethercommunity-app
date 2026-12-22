import { and, eq, gt, inArray, isNull, or } from 'drizzle-orm';

import type { AppError, Result } from '#core/domain/index.js';
import type {
  AuthPort,
  MemberEmailReassignmentStore,
  MemberEmailReassignmentTransaction,
} from '#core/server/index.js';

import { createChangeProposalPeopleReader } from './change-proposal-people.js';
import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { createTenantAuditEventRepository } from './impersonation.js';
import { createMemberRepository, createProductGrantRepository } from './repositories.js';
import { memberSubscriptions, members, productGrants } from './schema.js';

type TransactionDb = Parameters<Parameters<Db['transaction']>[0]>[0];

const UNIQUE_VIOLATION = '23505';

const isUniqueViolation = (cause: unknown): boolean =>
  typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === UNIQUE_VIOLATION;

const createMemberEmailReassignmentStore = (tx: Db): MemberEmailReassignmentStore => {
  const memberRepository = createMemberRepository(tx);
  const grantRepository = createProductGrantRepository(tx);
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
    hasOpenSubscription: async (tenantId, memberId, now) => {
      const [open] = await tx
        .select({ id: memberSubscriptions.id })
        .from(memberSubscriptions)
        .where(and(
          eq(memberSubscriptions.tenantId, tenantId),
          eq(memberSubscriptions.memberId, memberId),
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
        .select({ id: productGrants.id })
        .from(productGrants)
        .where(and(
          eq(productGrants.tenantId, tenantId),
          eq(productGrants.memberId, memberId),
          or(isNull(productGrants.expiresAt), gt(productGrants.expiresAt, now)),
        ))
        .orderBy(productGrants.productId)
        .for('update');
      const grants = await Promise.all(rows.map(({ id }) => grantRepository.findById(tenantId, id)));
      return grants.flatMap((grant) => (grant === null ? [] : [grant]));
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
        });
        if (!result.ok) {
          rejected = result;
          tx.rollback();
        }
        return result;
      });
    } catch (cause) {
      if (rejected !== null) return rejected;
      throw cause;
    }
  },
});
