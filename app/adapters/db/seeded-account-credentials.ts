import { and, eq, inArray, isNotNull, like, or, sql } from 'drizzle-orm';

import { passwordMatchesHash } from '#adapters/auth/password-hash.js';
import {
  DEMO_SEED_PASSWORD,
  isSeededAccountEmail,
  SEED_ACCOUNT_EMAIL_DOMAIN,
  SMOKE_ACCOUNT_EMAILS,
} from '#core/domain/index.js';

import type { Db } from './client.js';
import { account, session, user } from './schema.js';

const seededUserIds = async (db: Db): Promise<string[]> => {
  const email = sql<string>`lower(${user.email})`;
  const rows = await db
    .select({ id: user.id, email: user.email })
    .from(user)
    .where(or(like(email, `%${SEED_ACCOUNT_EMAIL_DOMAIN}`), inArray(email, [...SMOKE_ACCOUNT_EMAILS])));
  return rows.filter((row) => isSeededAccountEmail(row.email)).map((row) => row.id);
};

const seededCredentialsAcceptingPassword = async (db: Db, password: string): Promise<string[]> => {
  const userIds = await seededUserIds(db);
  if (userIds.length === 0) return [];
  const credentials = await db
    .select({ id: account.id, hash: account.password })
    .from(account)
    .where(and(
      inArray(account.userId, userIds),
      eq(account.providerId, 'credential'),
      isNotNull(account.password),
    ));
  const matching: string[] = [];
  for (const credential of credentials) {
    if (credential.hash !== null && await passwordMatchesHash(credential.hash, password)) matching.push(credential.id);
  }
  return matching;
};

export const countSeededAccountsAcceptingDemoPassword = async (db: Db): Promise<number> =>
  (await seededCredentialsAcceptingPassword(db, DEMO_SEED_PASSWORD)).length;

export const removeSeededPasswordCredentials = async (db: Db, password: string): Promise<number> => {
  const credentialIds = await seededCredentialsAcceptingPassword(db, password);
  if (credentialIds.length === 0) return 0;
  const removed = await db
    .delete(account)
    .where(inArray(account.id, credentialIds))
    .returning({ id: account.id });
  return removed.length;
};

export const revokeSeededAccountSessions = async (db: Db): Promise<number> => {
  const userIds = await seededUserIds(db);
  if (userIds.length === 0) return 0;
  const revoked = await db
    .delete(session)
    .where(inArray(session.userId, userIds))
    .returning({ id: session.id });
  return revoked.length;
};
