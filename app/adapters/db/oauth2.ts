import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, lte, notExists, or } from 'drizzle-orm';

import { err, ok } from '#core/domain/index.js';
import { OAUTH2_ACCESS_TOKEN_LIFETIME_SECONDS, type OAuth2Scope } from '#core/domain/oauth2.js';
import type { OAuth2Client, OAuth2Repository, OAuth2Request, OAuth2SessionBinding, OAuth2User } from '#core/server/oauth2-ports.js';
import type { Clock, TenantAccessReader } from '#core/server/ports.js';

import type { Db } from './client.js';
import {
  oauthAccessTokens, oauthAuthorizationCodes, oauthAuthorizationRequests, oauthGrants, oauthSubjects,
  session, signInClients, tenants, user,
} from './schema.js';
import { withoutBoundValues } from './without-bound-values.js';

const MINUTE = 60 * 1000;
const accessTokenLifetimeMs = OAUTH2_ACCESS_TOKEN_LIFETIME_SECONDS * 1000;
const purgeBatchSize = 100;
const expiresAfter = (at: string, minutes: number): string => new Date(Date.parse(at) + minutes * MINUTE).toISOString();
const iso = (value: string): string => new Date(value).toISOString();
const oauth2Query = <T>(query: () => Promise<T>): Promise<T> => withoutBoundValues('OAuth database operation failed', query);
const transactionOptions = { isolationLevel: 'read committed' } as const;

const activeClientColumns = {
  id: signInClients.clientId, tenantId: signInClients.tenantId, workspaceName: tenants.name,
  name: signInClients.name, redirectHost: signInClients.redirectHost, redirectUris: signInClients.redirectUris,
  secretHash: signInClients.secretHash, secretExpiresAt: signInClients.secretExpiresAt,
  credentialVersion: signInClients.credentialVersion,
};

const selectClient = (db: Db, clientId: string, tenantId?: string) => db.select(activeClientColumns).from(signInClients)
  .innerJoin(tenants, eq(tenants.id, signInClients.tenantId)).where(and(
    eq(signInClients.clientId, clientId), tenantId === undefined ? undefined : eq(signInClients.tenantId, tenantId),
    eq(signInClients.state, 'active'), eq(tenants.status, 'active'),
  ));

type ClientRow = Omit<OAuth2Client, 'name' | 'secretHash' | 'secretExpiresAt'> & {
  name: string | null; secretHash: string | null; secretExpiresAt: string | null;
};

const readClient = (row: ClientRow | undefined, at: string): OAuth2Client | null => {
  if (row === undefined || row.name === null || row.secretHash === null || row.secretExpiresAt === null
    || Date.parse(row.secretExpiresAt) <= Date.parse(at)) return null;
  return { ...row, name: row.name, secretHash: row.secretHash, secretExpiresAt: iso(row.secretExpiresAt) };
};

const requestScope = (tenantId: string, id: string) => and(
  eq(oauthAuthorizationRequests.tenantId, tenantId), eq(oauthAuthorizationRequests.id, id),
);

const readRequest = ({ sessionId, userId, createdAt, expiresAt, ...row }: typeof oauthAuthorizationRequests.$inferSelect): OAuth2Request => {
  if ((sessionId === null) !== (userId === null)) throw new Error('Partial OAuth request binding');
  return {
    ...row, binding: sessionId === null || userId === null ? null : { sessionId, userId },
    createdAt: iso(createdAt), expiresAt: iso(expiresAt),
  };
};

const lockRequest = async (tx: Db, tenantId: string, id: string) => {
  const [row] = await tx.select().from(oauthAuthorizationRequests).where(requestScope(tenantId, id)).for('update');
  return row;
};

const lockClientForRequest = async (tx: Db, tenantId: string, id: string) => {
  const [owner] = await tx.select({ clientId: oauthAuthorizationRequests.clientId })
    .from(oauthAuthorizationRequests).where(requestScope(tenantId, id));
  if (owner === undefined) return undefined;
  const [client] = await selectClient(tx, owner.clientId, tenantId).for('share');
  return client;
};

const purgeExpiredRequests = async (tx: Db, at: string): Promise<void> => {
  const expired = tx.select({ id: oauthAuthorizationRequests.id }).from(oauthAuthorizationRequests)
    .where(lte(oauthAuthorizationRequests.expiresAt, at))
    .orderBy(asc(oauthAuthorizationRequests.expiresAt), asc(oauthAuthorizationRequests.id)).limit(purgeBatchSize)
    .for('update', { skipLocked: true });
  await tx.delete(oauthAuthorizationRequests).where(inArray(oauthAuthorizationRequests.id, expired));
};

const purgeExpiredCodes = async (tx: Db, at: string): Promise<number> => {
  const cutoff = new Date(Date.parse(at) - accessTokenLifetimeMs).toISOString();
  const tokensForCode = (onlyLive: boolean) => tx.select({ tokenHash: oauthAccessTokens.tokenHash }).from(oauthAccessTokens)
    .where(and(eq(oauthAccessTokens.authorizationCodeHash, oauthAuthorizationCodes.codeHash),
      onlyLive ? gt(oauthAccessTokens.expiresAt, at) : undefined));
  const candidates = await tx.select({ codeHash: oauthAuthorizationCodes.codeHash }).from(oauthAuthorizationCodes)
    .where(and(lt(oauthAuthorizationCodes.expiresAt, cutoff), notExists(tokensForCode(true))))
    .orderBy(asc(oauthAuthorizationCodes.expiresAt), asc(oauthAuthorizationCodes.codeHash)).limit(purgeBatchSize)
    .for('update', { skipLocked: true });
  if (candidates.length === 0) return 0;

  const hashes = candidates.map(({ codeHash }) => codeHash);
  const expiredTokens = tx.select({ tokenHash: oauthAccessTokens.tokenHash }).from(oauthAccessTokens)
    .where(and(inArray(oauthAccessTokens.authorizationCodeHash, hashes), lte(oauthAccessTokens.expiresAt, at)))
    .limit(purgeBatchSize);
  const deletedTokens = await tx.delete(oauthAccessTokens).where(inArray(oauthAccessTokens.tokenHash, expiredTokens))
    .returning({ tokenHash: oauthAccessTokens.tokenHash });
  const remaining = purgeBatchSize - deletedTokens.length;
  if (remaining === 0) return deletedTokens.length;

  const expiredCodes = tx.select({ codeHash: oauthAuthorizationCodes.codeHash }).from(oauthAuthorizationCodes)
    .where(and(inArray(oauthAuthorizationCodes.codeHash, hashes), notExists(tokensForCode(false))))
    .orderBy(asc(oauthAuthorizationCodes.expiresAt), asc(oauthAuthorizationCodes.codeHash)).limit(remaining);
  const deletedCodes = await tx.delete(oauthAuthorizationCodes).where(inArray(oauthAuthorizationCodes.codeHash, expiredCodes))
    .returning({ codeHash: oauthAuthorizationCodes.codeHash });
  return deletedTokens.length + deletedCodes.length;
};

const purgeExpiredCredentials = async (tx: Db, at: string): Promise<void> => {
  const remaining = purgeBatchSize - await purgeExpiredCodes(tx, at);
  if (remaining === 0) return;

  const linkedCode = tx.select({ codeHash: oauthAuthorizationCodes.codeHash }).from(oauthAuthorizationCodes)
    .where(eq(oauthAuthorizationCodes.codeHash, oauthAccessTokens.authorizationCodeHash));
  const expiredOrphanTokens = tx.select({ tokenHash: oauthAccessTokens.tokenHash }).from(oauthAccessTokens)
    .where(and(lte(oauthAccessTokens.expiresAt, at), notExists(linkedCode)))
    .orderBy(asc(oauthAccessTokens.expiresAt), asc(oauthAccessTokens.tokenHash)).limit(remaining)
    .for('update', { skipLocked: true });
  await tx.delete(oauthAccessTokens).where(inArray(oauthAccessTokens.tokenHash, expiredOrphanTokens));
};

const lockSessionExpiry = async (tx: Db, binding: OAuth2SessionBinding, at: string): Promise<Date | null> => {
  // Account erasure locks the user before deleting dependent OAuth rows or sessions.
  await tx.select({ id: user.id }).from(user).where(eq(user.id, binding.userId)).for('key share');
  const [row] = await tx.select({ expiresAt: session.expiresAt }).from(session).where(and(
    eq(session.id, binding.sessionId), eq(session.userId, binding.userId), gt(session.expiresAt, new Date(at)),
  )).for('share');
  return row?.expiresAt ?? null;
};

const lockSession = async (tx: Db, binding: OAuth2SessionBinding, at: string): Promise<boolean> =>
  await lockSessionExpiry(tx, binding, at) !== null;

const grantScope = (tenantId: string, clientId: string, userId: string) => and(
  eq(oauthGrants.tenantId, tenantId), eq(oauthGrants.clientId, clientId), eq(oauthGrants.userId, userId),
);
const subjectScope = (tenantId: string, userId: string) => and(eq(oauthSubjects.tenantId, tenantId), eq(oauthSubjects.userId, userId));

const readGrantedSubject = async (tx: Db, tenantId: string, clientId: string, userId: string, scopes: OAuth2Scope[]) => {
  const [row] = await tx.select({ subject: oauthSubjects.subject, scopes: oauthGrants.scopes })
    .from(oauthGrants).innerJoin(oauthSubjects, subjectScope(tenantId, userId))
    .where(grantScope(tenantId, clientId, userId)).for('share');
  return row !== undefined && scopes.every((scope) => row.scopes.includes(scope)) ? row.subject : null;
};

const recordConsent = async (tx: Db, request: OAuth2Request, userId: string, newSubject: string, at: string): Promise<void> => {
  const { tenantId, clientId, scopes } = request;
  await tx.insert(oauthGrants).values({ tenantId, clientId, userId, scopes, grantedAt: at, updatedAt: at })
    .onConflictDoUpdate({ target: [oauthGrants.tenantId, oauthGrants.clientId, oauthGrants.userId], set: { scopes, updatedAt: at } });
  await tx.insert(oauthSubjects).values({ tenantId, userId, subject: newSubject, createdAt: at })
    .onConflictDoNothing({ target: [oauthSubjects.tenantId, oauthSubjects.userId] });
};

const writeCode = async (
  tx: Db, authorization: Pick<typeof oauthAuthorizationCodes.$inferInsert, 'redirectUri' | 'scopes' | 'nonce' | 'codeChallenge'>,
  binding: OAuth2SessionBinding,
  details: { tenantId: string; clientId: string; codeHash: string; authTime: string }, at: string,
): Promise<void> => {
  const { redirectUri, scopes, nonce, codeChallenge } = authorization;
  await tx.insert(oauthAuthorizationCodes).values({
    ...binding, ...details, redirectUri, scopes, nonce, codeChallenge, createdAt: at, expiresAt: expiresAfter(at, 1),
  });
};

type TenantAccess = (db: Db) => Pick<TenantAccessReader, 'findMember' | 'findStaffGrant'>;

const eligibleUser = async (tx: Db, tenantAccess: TenantAccess, tenantId: string, userId: string): Promise<OAuth2User | null> => {
  const [account] = await tx.select({ email: user.email, name: user.name, image: user.image })
    .from(user).where(and(eq(user.id, userId), eq(user.emailVerified, true)));
  if (account === undefined) return null;
  const access = tenantAccess(tx);
  const member = await access.findMember(tenantId, userId);
  if (member !== null && (member.deletedAt !== null || member.bannedAt !== null)) return null;
  if (member === null && (await access.findStaffGrant(userId, { tenantId }))?.tenant.status !== 'active') return null;
  return account;
};

export const createOAuth2Repository = (db: Db, clock: Clock, tenantAccess: TenantAccess): OAuth2Repository => ({
  findEligibleUser: (tenantId, userId) => oauth2Query(() => eligibleUser(db, tenantAccess, tenantId, userId)),
  findActiveClient: (id) => oauth2Query(async () => {
    const [row] = await selectClient(db, id);
    return readClient(row, clock.nowIso());
  }),
  createRequest: (tenantId, { binding, ...input }) => oauth2Query(() => db.transaction(async (tx) => {
    const [row] = await selectClient(tx, input.clientId, tenantId).for('share');
    const at = clock.nowIso();
    const client = readClient(row, at);
    if (client === null || !client.redirectUris.includes(input.redirectUri)) return null;
    if (binding !== null && !await lockSession(tx, binding, at)) return null;
    await purgeExpiredRequests(tx, at);
    await purgeExpiredCredentials(tx, at);
    const [inserted] = await tx.insert(oauthAuthorizationRequests).values({
      ...input, tenantId, ...binding, createdAt: at, expiresAt: expiresAfter(at, 10),
    }).returning();
    if (inserted === undefined) throw new Error('OAuth request insert returned no row');
    return readRequest(inserted);
  }, transactionOptions)),
  findRequestTenant: (id) => oauth2Query(async () => {
    const [row] = await db.select({ tenantId: oauthAuthorizationRequests.tenantId })
      .from(oauthAuthorizationRequests).where(and(eq(oauthAuthorizationRequests.id, id), gt(oauthAuthorizationRequests.expiresAt, clock.nowIso())));
    return row?.tenantId ?? null;
  }),
  bindRequest: (tenantId, id, binding) => oauth2Query(() => db.transaction(async (tx) => {
    const client = await lockClientForRequest(tx, tenantId, id);
    if (client === undefined || !await lockSession(tx, binding, clock.nowIso())) return null;
    const row = await lockRequest(tx, tenantId, id);
    const at = clock.nowIso();
    if (row === undefined || readClient(client, at) === null || Date.parse(row.expiresAt) <= Date.parse(at)) return null;
    if (row.sessionId === binding.sessionId && row.userId === binding.userId) return readRequest(row);
    if (row.sessionId !== null || row.userId !== null) return null;
    const [bound] = await tx.update(oauthAuthorizationRequests).set(binding).where(requestScope(tenantId, id)).returning();
    if (bound === undefined) throw new Error('Locked OAuth request could not be bound');
    return readRequest(bound);
  }, transactionOptions)),
  decideRequest: (tenantId, id, binding, decision) => oauth2Query(() => db.transaction(async (tx) => {
    const rowClient = await lockClientForRequest(tx, tenantId, id);
    if (rowClient === undefined || !await lockSession(tx, binding, clock.nowIso())) return null;
    const row = await lockRequest(tx, tenantId, id);
    const at = clock.nowIso();
    if (row === undefined || row.sessionId !== binding.sessionId || row.userId !== binding.userId
      || readClient(rowClient, at) === null || Date.parse(row.expiresAt) <= Date.parse(at)) return null;
    const request = readRequest(row);
    if (decision.kind === 'allow') {
      await recordConsent(tx, request, binding.userId, decision.newSubject, at);
      await writeCode(tx, request, binding, { tenantId, clientId: row.clientId, ...decision.code }, at);
    }
    await tx.delete(oauthAuthorizationRequests).where(requestScope(tenantId, id));
    return request;
  }, transactionOptions)),
  issueCodeForGrant: (tenantId, clientId, code) => oauth2Query(() => db.transaction(async (tx) => {
    const [row] = await selectClient(tx, clientId, tenantId).for('share');
    const at = clock.nowIso();
    const client = readClient(row, at);
    if (client === null || !client.redirectUris.includes(code.redirectUri) || !await lockSession(tx, code, at)
      || await readGrantedSubject(tx, tenantId, clientId, code.userId, code.scopes) === null) return false;
    await purgeExpiredCredentials(tx, at);
    await writeCode(tx, code, { sessionId: code.sessionId, userId: code.userId }, {
      tenantId, clientId, codeHash: code.codeHash, authTime: code.authTime,
    }, clock.nowIso());
    return true;
  }, transactionOptions)),
  exchangeCode: (tenantId, clientId, input) => oauth2Query(() => db.transaction(async (tx) => {
    const [row] = await selectClient(tx, clientId, tenantId).for('share');
    if (row?.credentialVersion !== input.credentialVersion || readClient(row, clock.nowIso()) === null) return err('invalid_client');
    const scope = and(eq(oauthAuthorizationCodes.tenantId, tenantId), eq(oauthAuthorizationCodes.clientId, clientId),
      eq(oauthAuthorizationCodes.codeHash, input.codeHash));
    const [binding] = await tx.select({
      sessionId: oauthAuthorizationCodes.sessionId, userId: oauthAuthorizationCodes.userId, consumedAt: oauthAuthorizationCodes.consumedAt,
    }).from(oauthAuthorizationCodes).where(scope);
    if (binding === undefined) return err('invalid_grant');
    // Session deletion locks the session before clearing the code's foreign key.
    const sessionExpiry = binding.consumedAt !== null || binding.sessionId === null ? null
      : await lockSessionExpiry(tx, { userId: binding.userId, sessionId: binding.sessionId }, clock.nowIso());
    const [code] = await tx.select().from(oauthAuthorizationCodes).where(scope).for('update');
    const at = clock.nowIso();
    if (readClient(row, at) === null) return err('invalid_client');
    if (code === undefined) return err('invalid_grant');
    if (code.consumedAt !== null) {
      await tx.update(oauthAccessTokens).set({ revokedAt: at }).where(and(
        eq(oauthAccessTokens.tenantId, tenantId), eq(oauthAccessTokens.clientId, clientId),
        eq(oauthAccessTokens.authorizationCodeHash, code.codeHash), isNull(oauthAccessTokens.revokedAt),
      ));
      return err('invalid_grant');
    }
    if (Date.parse(code.expiresAt) <= Date.parse(at)) return err('invalid_grant');
    await tx.update(oauthAuthorizationCodes).set({ consumedAt: at }).where(scope);
    if (code.sessionId === null || code.sessionId !== binding.sessionId || sessionExpiry === null || sessionExpiry.getTime() <= Date.parse(at)
      || code.redirectUri !== input.redirectUri || !input.verifyPkce(code.codeChallenge)) return err('invalid_grant');
    const subject = await readGrantedSubject(tx, tenantId, clientId, code.userId, code.scopes);
    if (subject === null) return err('invalid_grant');
    const { userId, sessionId, redirectUri, scopes, nonce, codeChallenge, authTime } = code;
    const account = await eligibleUser(tx, tenantAccess, tenantId, userId);
    if (account === null) return err('invalid_grant');
    const issued = await input.issue({ tenantId, clientId, userId, sessionId, redirectUri, scopes, nonce, codeChallenge, authTime: iso(authTime) }, subject, account);
    if (issued === null) return err('invalid_grant');
    await tx.insert(oauthAccessTokens).values({
      tenantId, clientId, userId, authorizationCodeHash: code.codeHash, scopes,
      tokenHash: input.tokenHash, createdAt: at, expiresAt: new Date(Date.parse(at) + accessTokenLifetimeMs).toISOString(),
    });
    return ok(issued);
  }, transactionOptions)),
  findAccessToken: (tokenHash) => oauth2Query(async () => {
    const [row] = await db.select({
      tenantId: oauthAccessTokens.tenantId, clientId: oauthAccessTokens.clientId, userId: oauthAccessTokens.userId,
      scopes: oauthAccessTokens.scopes, subject: oauthSubjects.subject, redirectHost: signInClients.redirectHost,
    }).from(oauthAccessTokens)
      .innerJoin(signInClients, and(eq(oauthAccessTokens.tenantId, signInClients.tenantId), eq(oauthAccessTokens.clientId, signInClients.clientId)))
      .innerJoin(tenants, eq(oauthAccessTokens.tenantId, tenants.id))
      .innerJoin(oauthSubjects, and(eq(oauthAccessTokens.tenantId, oauthSubjects.tenantId), eq(oauthAccessTokens.userId, oauthSubjects.userId)))
      .where(and(eq(oauthAccessTokens.tokenHash, tokenHash), isNull(oauthAccessTokens.revokedAt),
        gt(oauthAccessTokens.expiresAt, clock.nowIso()), eq(signInClients.state, 'active'), eq(tenants.status, 'active')));
    return row ?? null;
  }),
});

export const retireOAuth2Client = (tx: Db, tenantId: string, clientId: string, at: string): Promise<void> => oauth2Query(async () => {
  await tx.delete(oauthAuthorizationRequests).where(and(eq(oauthAuthorizationRequests.tenantId, tenantId), eq(oauthAuthorizationRequests.clientId, clientId)));
  await tx.delete(oauthAuthorizationCodes).where(and(eq(oauthAuthorizationCodes.tenantId, tenantId), eq(oauthAuthorizationCodes.clientId, clientId)));
  await tx.delete(oauthGrants).where(and(eq(oauthGrants.tenantId, tenantId), eq(oauthGrants.clientId, clientId)));
  await tx.update(oauthAccessTokens).set({ revokedAt: at }).where(and(
    eq(oauthAccessTokens.tenantId, tenantId), eq(oauthAccessTokens.clientId, clientId), isNull(oauthAccessTokens.revokedAt),
  ));
});

export const eraseWorkspaceOAuth2 = (tx: Db, tenantId: string, userId: string): Promise<void> => oauth2Query(async () => {
  await tx.delete(oauthAuthorizationRequests).where(and(eq(oauthAuthorizationRequests.tenantId, tenantId), eq(oauthAuthorizationRequests.userId, userId)));
  await tx.delete(oauthAuthorizationCodes).where(and(eq(oauthAuthorizationCodes.tenantId, tenantId), eq(oauthAuthorizationCodes.userId, userId)));
  await tx.delete(oauthAccessTokens).where(and(eq(oauthAccessTokens.tenantId, tenantId), eq(oauthAccessTokens.userId, userId)));
  await tx.delete(oauthGrants).where(and(eq(oauthGrants.tenantId, tenantId), eq(oauthGrants.userId, userId)));
  await tx.delete(oauthSubjects).where(subjectScope(tenantId, userId));
});

export const removeCopiedSignInState = (db: Db): Promise<void> => oauth2Query(() => db.transaction(async (tx) => {
  await tx.update(signInClients).set({ pendingHostVerifiedAt: null, hostProofMethod: null })
    .where(and(eq(signInClients.state, 'pending_activation'), eq(signInClients.hostProofMethod, 'dns_txt')));
  await tx.update(signInClients).set({ hostChallengeHash: null, hostChallengeExpiresAt: null })
    .where(or(isNotNull(signInClients.hostChallengeHash), isNotNull(signInClients.hostChallengeExpiresAt)));
  await tx.delete(oauthAuthorizationRequests);
  await tx.delete(oauthAuthorizationCodes);
  await tx.delete(oauthAccessTokens);
}, transactionOptions));
