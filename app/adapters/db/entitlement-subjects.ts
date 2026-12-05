import { and, eq, isNull, ne, sql } from 'drizzle-orm';

import { normalizeEmail } from '#core/domain/index.js';
import type { EntitlementSubjectReader, EntitlementSubjectReads } from '#core/server/index.js';

import type { Db } from './client.js';
import { createMemberRepository, createMemberSubscriptionRepository, createProductGrantRepository, createTenantAccessReader } from './repositories.js';
import { members, memberSignInProofs, user } from './schema.js';

const databaseErrorCode = (error: unknown): string | undefined => {
  const cause: unknown = error instanceof Error ? error.cause : error;
  const code: unknown = typeof cause === 'object' && cause !== null ? Reflect.get(cause, 'code') : undefined;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/u.test(code) ? code : undefined;
};

const sanitized = async <T>(query: () => Promise<T>): Promise<T> => {
  try {
    return await query();
  } catch (error) {
    // Driver errors carry the bound e-mail or member id of the person being checked; keep only SQLSTATE.
    const code = databaseErrorCode(error);
    throw new Error('Entitlement check database query failed', code !== undefined
      ? { cause: new Error(`PostgreSQL SQLSTATE ${code}`) }
      : undefined);
  }
};

const createEntitlementSubjectReads = (db: Db): EntitlementSubjectReads => {
  const memberRepository = createMemberRepository(db);
  const tenantAccess = createTenantAccessReader(db);
  const grants = createProductGrantRepository(db);
  const subscriptions = createMemberSubscriptionRepository(db);
  return {
    findAccountByEmail: async (email) => {
      const [row] = await db
        .select({ userId: user.id, emailVerified: user.emailVerified })
        .from(user)
        .where(eq(user.email, normalizeEmail(email)))
        .limit(1);
      return row ?? null;
    },
    findAccountById: async (userId) => {
      const [row] = await db
        .select({ userId: user.id, emailVerified: user.emailVerified })
        .from(user)
        .where(eq(user.id, userId))
        .limit(1);
      return row ?? null;
    },
    findMemberByUser: (tenantId, userId) => tenantAccess.findMember(tenantId, userId),
    findMemberById: (tenantId, memberId) => memberRepository.findById(tenantId, memberId),
    hasSignedIn: async (tenantId, memberId, userId) => {
      const [row] = await db
        .select({ eventId: memberSignInProofs.eventId })
        .from(memberSignInProofs)
        .innerJoin(members, and(eq(members.tenantId, memberSignInProofs.tenantId), eq(members.id, memberSignInProofs.memberId)))
        .innerJoin(user, eq(user.id, members.userId))
        .where(and(
          eq(memberSignInProofs.tenantId, tenantId),
          eq(memberSignInProofs.memberId, memberId),
          eq(memberSignInProofs.userId, userId),
          eq(members.userId, userId),
          isNull(members.deletedAt),
          isNull(members.bannedAt),
          ne(members.userId, sql`'deleted:' || ${members.id}`),
          eq(user.emailVerified, true),
        ))
        .limit(1);
      return row !== undefined;
    },
    listActiveGrants: (tenantId, memberId, now) => grants.listActiveForMember(tenantId, memberId, now),
    listSubscriptions: (tenantId, memberId) => subscriptions.listForMember(tenantId, memberId),
  };
};

export const createEntitlementSubjectReader = (db: Db): EntitlementSubjectReader => ({
  readInSnapshot: (read) => sanitized(() => db.transaction(
    (tx) => read(createEntitlementSubjectReads(tx)),
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )),
});
