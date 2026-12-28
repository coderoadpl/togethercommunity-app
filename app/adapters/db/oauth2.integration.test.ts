import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createOAuth2Crypto } from '#adapters/auth/oauth2-crypto.js';
import { createSignInClientCrypto } from '#adapters/auth/sign-in-client-crypto.js';
import { DELETED_MEMBER_DISPLAY, memberTombstone, signInClientHostsSchema } from '#core/domain/index.js';

import { createEmailHmac } from '../crypto/email-hmac.js';
import { closeDb, createDb, type Db } from './client.js';
import { createOAuth2Repository, removeCopiedSignInState } from './oauth2.js';
import { createMemberErasureRepository, createTenantAccessReader } from './repositories.js';
import {
  members, oauthAccessTokens, oauthAuthorizationCodes, oauthAuthorizationRequests, oauthGrants, oauthSubjects, platformAuditEvents,
  session, signInClientEvents, signInClientHostReservations, signInClients, tenantAdmins, tenantDomains, tenants, user,
} from './schema.js';
import { createSignInClientRepository } from './sign-in-clients.js';
import { createTestDatabase } from './test-database-name.js';

const now = '2026-12-11T12:00:00.000Z';
const daysLater = '2026-12-15T12:00:00.000Z';
const oneMinuteLater = '2026-12-11T12:01:00.000Z';
const tenMinutesLater = '2026-12-11T12:10:00.000Z';
const credentialExpiry = '2027-03-11T12:00:00.000Z';
const platform = 'platform.example.test';
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const codeChallenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const crypto = createOAuth2Crypto();
const credentials = createSignInClientCrypto();
const nextId = () => globalThis.crypto.randomUUID();
const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
};
const timestamp = (value?: string | null) => Date.parse(value ?? '');
const stamp = (at = now) => ({ at, eventId: nextId() });
let db: Db;
let close: (() => Promise<void>) | undefined;

beforeAll(async () => {
  const databaseUrl = process.env['DATABASE_URL'];
  if (databaseUrl === undefined) throw new Error('DATABASE_URL is required');
  if (process.env['TOGETHER_TEST_DATABASE_TEMPLATE'] === undefined) {
    db = createDb('node-postgres', databaseUrl);
    close = () => closeDb(db);
  } else {
    const database = await createTestDatabase('together_oauth2', databaseUrl);
    db = database.db;
    close = database.close;
  }
});
afterAll(async () => { await close?.(); });

const withRollback = async (test: (tx: Db) => Promise<void>): Promise<void> => {
  const rollback = new Error('Discard OAuth integration fixtures');
  try {
    await db.transaction(async (tx) => {
      await test(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
};

const waitForLockWaiter = async (observer: Db, blockerPid: number): Promise<void> => {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const [waiter] = await observer.select({ pid: sql<number>`pid` }).from(sql`pg_locks`)
      .where(sql`not granted and ${blockerPid} = any(pg_blocking_pids(pid))`).limit(1);
    if (waiter !== undefined) return;
  }
  throw new Error('No OAuth transaction was observed waiting for the user lock');
};

const seedIdentity = async (tx: Db) => {
  const userId = nextId();
  const sessionId = nextId();
  const email = `${userId}@example.test`;
  await tx.insert(user).values({ id: userId, name: 'OAuth integration user', email, emailVerified: true });
  await tx.insert(session).values({ id: sessionId, userId, token: nextId(), updatedAt: new Date(now), expiresAt: new Date(credentialExpiry) });
  return { userId, sessionId, email };
};

const seedWorkspace = async (tx: Db) => {
  const tenantId = nextId();
  const slug = `oauth-${tenantId}`;
  await tx.insert(tenants).values({ id: tenantId, slug, name: 'OAuth integration workspace', createdAt: now });
  return { tenantId, slug };
};

const seedClient = async (tx: Db, tenantId: string, active = true) => {
  const clientId = credentials.generateId();
  const redirectHost = `${nextId()}.example.test`;
  const redirectUri = `https://${redirectHost}/Return/a%2Fb`;
  const registry = createSignInClientRepository(tx, platform);
  expect(await registry.create(tenantId, {
    ...stamp(), id: clientId, name: 'Integration client', redirectHost, redirectUris: [redirectUri],
    secretHash: credentials.hash(credentials.generateSecret()), secretExpiresAt: credentialExpiry,
  })).toMatchObject({ ok: true });
  if (active) {
    await tx.update(signInClients).set({ state: 'active', hostVerifiedAt: now, hostProofMethod: 'dns_txt', activatedAt: now })
      .where(eq(signInClients.clientId, clientId));
  }
  return { registry, clientId, redirectUri, redirectHost, allowedHosts: signInClientHostsSchema.parse(`${tenantId}=${redirectHost}`) };
};

const seedOAuth = async (tx: Db, identity?: Awaited<ReturnType<typeof seedIdentity>>) => {
  const { tenantId, slug } = await seedWorkspace(tx);
  const client = await seedClient(tx, tenantId);
  const account = identity ?? await seedIdentity(tx);
  const { userId, sessionId } = account;
  let at = now;
  await tx.insert(tenantAdmins).values({ id: nextId(), tenantId, userId, role: 'owner' });
  const oauth = createOAuth2Repository(tx, { nowIso: () => at }, createTenantAccessReader);
  const binding = { userId, sessionId };
  const draft = (id = crypto.generateRequestId()): Parameters<typeof oauth.createRequest>[1] => ({
    id, clientId: client.clientId, redirectUri: client.redirectUri, scopes: ['openid', 'email'], nonce: 'consent-nonce',
    state: 'consent-state', prompt: [], maxAge: null, codeChallenge, binding: null,
  });
  const allow = (codeHash = crypto.hashCode(crypto.generateCode()), newSubject = crypto.generateSubject()) => ({
    kind: 'allow', code: { codeHash, authTime: now }, newSubject,
  } as const);
  const exchange = (codeHash: string, tokenHash = crypto.hashAccessToken(crypto.generateAccessToken())) => ({
    credentialVersion: 1, codeHash, tokenHash, redirectUri: client.redirectUri,
    verifyPkce: (challenge: string) => crypto.verifyPkceS256(verifier, challenge),
    issue: async (_code: unknown, subject: string) => Promise.resolve(subject),
  });
  const consent = async () => {
    const request = draft();
    await oauth.createRequest(tenantId, request);
    await oauth.bindRequest(tenantId, request.id, binding);
    const decision = allow();
    expect(await oauth.decideRequest(tenantId, request.id, binding, decision)).not.toBeNull();
    return decision;
  };
  const remove = async () => {
    await tx.delete(tenants).where(eq(tenants.id, tenantId));
    await tx.delete(signInClientHostReservations).where(eq(signInClientHostReservations.clientId, client.clientId));
    await tx.delete(user).where(eq(user.id, userId));
  };
  return { ...client, tenantId, slug, account, binding, oauth, draft, allow, exchange, consent, remove, setTime: (time: string) => { at = time; } };
};

describe('Postgres OAuth persistence', () => {
  it('scopes consent to a workspace and first session, and consumes the request on either decision', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    const { tenantId: otherTenant } = await seedWorkspace(tx);
    const request = f.draft();
    expect(await f.oauth.createRequest(otherTenant, request)).toBeNull();
    expect(await f.oauth.createRequest(f.tenantId, { ...request, redirectUri: request.redirectUri.replaceAll('%2F', '/') })).toBeNull();
    expect(await f.oauth.createRequest(f.tenantId, request)).toMatchObject({ binding: null, expiresAt: tenMinutesLater });
    expect(await f.oauth.findRequestTenant(request.id)).toBe(f.tenantId);
    expect(await f.oauth.decideRequest(f.tenantId, request.id, f.binding, { kind: 'deny' })).toBeNull();
    const other = await seedIdentity(tx);
    expect(await f.oauth.bindRequest(f.tenantId, request.id, { ...f.binding, userId: other.userId })).toBeNull();
    expect(await f.oauth.bindRequest(otherTenant, request.id, f.binding)).toBeNull();
    expect(await f.oauth.bindRequest(f.tenantId, request.id, f.binding)).toMatchObject({ binding: f.binding });
    expect(await f.oauth.bindRequest(f.tenantId, request.id, other)).toBeNull();
    expect(await f.oauth.decideRequest(f.tenantId, request.id, other, { kind: 'deny' })).toBeNull();
    expect(await f.oauth.decideRequest(f.tenantId, request.id, f.binding, { kind: 'deny' })).toMatchObject({ id: request.id });
    expect(await f.oauth.decideRequest(f.tenantId, request.id, f.binding, f.allow())).toBeNull();
    expect(await f.oauth.findRequestTenant(request.id)).toBeNull();
  }));

  it('purges at most 100 expired requests on insert and refuses an expired binding', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    const expired = Array.from({ length: 101 }, () => f.draft().id);
    await tx.insert(oauthAuthorizationRequests).values(expired.map((id) => ({
      ...f.draft(id), tenantId: f.tenantId, createdAt: now, expiresAt: oneMinuteLater,
    })));
    f.setTime(oneMinuteLater);
    expect(await f.oauth.bindRequest(f.tenantId, expired[0] ?? '', f.binding)).toBeNull();
    await f.oauth.createRequest(f.tenantId, f.draft());
    const requests = await tx.select().from(oauthAuthorizationRequests).where(eq(oauthAuthorizationRequests.tenantId, f.tenantId));
    expect(requests.filter(({ id }) => expired.includes(id))).toHaveLength(1);
    expect(requests).toHaveLength(2);
  }));

  it('purges old codes and their expired tokens while preserving live tokens and replay revocation', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    const issue = async () => {
      const { code } = await f.consent();
      const issued = f.exchange(code.codeHash);
      expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, issued)).toMatchObject({ ok: true });
      return issued;
    };
    const expired = await issue();
    const oldWithLiveToken = await issue();
    await tx.update(oauthAccessTokens).set({ expiresAt: '2026-12-11T12:15:00.000Z' })
      .where(eq(oauthAccessTokens.tokenHash, oldWithLiveToken.tokenHash));
    f.setTime('2026-12-11T12:09:00.000Z');
    const retained = await issue();
    f.setTime('2026-12-11T12:12:00.000Z');
    expect(await f.oauth.createRequest(f.tenantId, f.draft())).not.toBeNull();

    const codes = await tx.select({ codeHash: oauthAuthorizationCodes.codeHash }).from(oauthAuthorizationCodes)
      .where(eq(oauthAuthorizationCodes.tenantId, f.tenantId));
    expect(new Set(codes.map(({ codeHash }) => codeHash))).toEqual(new Set([oldWithLiveToken.codeHash, retained.codeHash]));
    expect(await tx.query.oauthAccessTokens.findFirst({ where: eq(oauthAccessTokens.tokenHash, expired.tokenHash) })).toBeUndefined();
    expect(await f.oauth.findAccessToken(oldWithLiveToken.tokenHash)).not.toBeNull();
    expect(await f.oauth.findAccessToken(retained.tokenHash)).not.toBeNull();
    expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, f.exchange(retained.codeHash))).toEqual({ ok: false, error: 'invalid_grant' });
    expect(await f.oauth.findAccessToken(retained.tokenHash)).toBeNull();
    expect(await f.oauth.findAccessToken(oldWithLiveToken.tokenHash)).not.toBeNull();
  }));

  it('cleans up older credentials during grant-based issuance and preserves usable credentials', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    await f.consent();
    const issue = async () => {
      const grant = { ...f.draft(), ...f.binding, ...f.allow().code };
      expect(await f.oauth.issueCodeForGrant(f.tenantId, f.clientId, grant)).toBe(true);
      const attempt = f.exchange(grant.codeHash);
      expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, attempt)).toMatchObject({ ok: true });
      return attempt;
    };
    const expired = await issue();
    const live = await issue();
    await tx.update(oauthAccessTokens).set({ expiresAt: '2026-12-11T12:15:00.000Z' })
      .where(eq(oauthAccessTokens.tokenHash, live.tokenHash));
    f.setTime('2026-12-11T12:11:00.000Z');
    const recent = await issue();
    f.setTime('2026-12-11T12:11:01.000Z');
    await issue();

    const code = (codeHash: string) => tx.query.oauthAuthorizationCodes.findFirst({ where: eq(oauthAuthorizationCodes.codeHash, codeHash) });
    expect(await code(expired.codeHash)).toBeUndefined();
    expect(await tx.query.oauthAccessTokens.findFirst({ where: eq(oauthAccessTokens.tokenHash, expired.tokenHash) })).toBeUndefined();
    expect(await code(live.codeHash)).toBeDefined();
    expect(await f.oauth.findAccessToken(live.tokenHash)).not.toBeNull();
    expect(await f.oauth.findAccessToken(recent.tokenHash)).not.toBeNull();
    expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, f.exchange(recent.codeHash))).toEqual({ ok: false, error: 'invalid_grant' });
    expect(await f.oauth.findAccessToken(recent.tokenHash)).toBeNull();
    expect(await f.oauth.findAccessToken(live.tokenHash)).not.toBeNull();
  }));

  it.each(['grant issuance', 'bound request creation'] as const)('locks the user before session and purge rows during %s', async (operation) => {
    const f = await seedOAuth(db);
    try {
      const other = await seedOAuth(db, f.account);
      try {
        await f.consent();
        const { code: expired } = await other.consent();
        const codeRow = eq(oauthAuthorizationCodes.codeHash, expired.codeHash);
        const sessionRow = eq(session.id, f.binding.sessionId);
        const request = { ...f.draft(), binding: f.binding };
        const grant = { ...request, ...f.binding, ...f.allow().code };
        f.setTime('2026-12-11T12:12:00.000Z');

        let pending: Promise<PromiseSettledResult<unknown>[]> | undefined;
        try {
          await db.transaction(async (holder) => {
            const [locked] = await holder.select({ pid: sql<number>`pg_backend_pid()` }).from(user)
              .where(eq(user.id, f.binding.userId)).for('update');
            if (locked === undefined) throw new Error('Missing user lock fixture');
            const result = operation === 'grant issuance' ? f.oauth.issueCodeForGrant(f.tenantId, f.clientId, grant)
              : f.oauth.createRequest(f.tenantId, request);
            pending = Promise.allSettled([result]);
            await withRollback(async (observer) => {
              await waitForLockWaiter(observer, locked.pid);
              expect(await observer.select({ codeHash: oauthAuthorizationCodes.codeHash }).from(oauthAuthorizationCodes)
                .where(codeRow).for('update', { noWait: true })).toEqual([{ codeHash: expired.codeHash }]);
              expect(await observer.select({ id: session.id }).from(session)
                .where(sessionRow).for('update', { noWait: true })).toEqual([{ id: f.binding.sessionId }]);
            });
          });
        } finally {
          await pending;
        }
        expect(await pending).toMatchObject([{ status: 'fulfilled', value: operation === 'grant issuance' ? true : { id: request.id } }]);
        expect(await db.query.oauthAuthorizationCodes.findFirst({ where: codeRow })).toBeUndefined();
      } finally {
        await other.remove();
      }
    } finally {
      await f.remove();
    }
  });

  it('starts the grant-based code lifetime at the write, not before cleanup', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    await f.consent();
    const writtenAt = '2026-12-11T12:02:00.000Z';
    const expiresAt = '2026-12-11T12:03:00.000Z';
    const nowIso = vi.fn(() => writtenAt).mockReturnValueOnce(now);
    const oauth = createOAuth2Repository(tx, { nowIso }, createTenantAccessReader);
    const grant = { ...f.draft(), ...f.binding, ...f.allow().code };
    expect(await oauth.issueCodeForGrant(f.tenantId, f.clientId, grant)).toBe(true);
    const stored = await tx.query.oauthAuthorizationCodes.findFirst({ where: eq(oauthAuthorizationCodes.codeHash, grant.codeHash) });
    expect(timestamp(stored?.createdAt)).toBe(Date.parse(writtenAt));
    expect(timestamp(stored?.expiresAt)).toBe(Date.parse(expiresAt));
  }));

  it('shares a 100-row cleanup limit across codes, linked tokens and orphan tokens', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    const codes = Array.from({ length: 60 }, () => f.allow().code.codeHash);
    const scope = { tenantId: f.tenantId, clientId: f.clientId, ...f.binding, scopes: ['openid'] as const, createdAt: now };
    await tx.insert(oauthAuthorizationCodes).values(codes.map((codeHash) => ({
      ...scope, scopes: [...scope.scopes], codeHash, redirectUri: f.redirectUri, nonce: 'nonce', codeChallenge,
      authTime: now, expiresAt: oneMinuteLater, consumedAt: now,
    })));
    await tx.insert(oauthAccessTokens).values(codes.map((authorizationCodeHash) => ({
      ...scope, scopes: [...scope.scopes], authorizationCodeHash, tokenHash: crypto.hashAccessToken(crypto.generateAccessToken()),
      expiresAt: tenMinutesLater,
    })));
    await tx.insert(oauthAccessTokens).values(Array.from({ length: 10 }, () => ({
      ...scope, scopes: [...scope.scopes], authorizationCodeHash: f.allow().code.codeHash,
      tokenHash: crypto.hashAccessToken(crypto.generateAccessToken()), expiresAt: tenMinutesLater, revokedAt: oneMinuteLater,
    })));
    const counts = async () => {
      const codes = await tx.select({ codeHash: oauthAuthorizationCodes.codeHash }).from(oauthAuthorizationCodes)
        .where(eq(oauthAuthorizationCodes.tenantId, f.tenantId));
      const tokens = await tx.select({ tokenHash: oauthAccessTokens.tokenHash }).from(oauthAccessTokens)
        .where(eq(oauthAccessTokens.tenantId, f.tenantId));
      return [codes.length, tokens.length];
    };
    f.setTime('2026-12-11T12:12:00.000Z');
    expect(await f.oauth.createRequest(f.tenantId, f.draft())).not.toBeNull();
    expect(await counts()).toEqual([20, 10]);
    expect(await f.oauth.createRequest(f.tenantId, f.draft())).not.toBeNull();
    expect(await counts()).toEqual([0, 0]);
  }));

  it('limits orphan token cleanup to the budget left after deleting unlinked codes', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    const scope = { tenantId: f.tenantId, clientId: f.clientId, userId: f.binding.userId, scopes: ['openid' as const], createdAt: now };
    await tx.insert(oauthAuthorizationCodes).values(Array.from({ length: 20 }, () => ({
      ...scope, sessionId: f.binding.sessionId, codeHash: f.allow().code.codeHash,
      redirectUri: f.redirectUri, nonce: 'nonce', codeChallenge, authTime: now, expiresAt: oneMinuteLater,
    })));
    await tx.insert(oauthAccessTokens).values(Array.from({ length: 90 }, () => ({
      ...scope, authorizationCodeHash: f.allow().code.codeHash,
      tokenHash: crypto.hashAccessToken(crypto.generateAccessToken()), expiresAt: tenMinutesLater,
    })));

    f.setTime('2026-12-11T12:12:00.000Z');
    expect(await f.oauth.createRequest(f.tenantId, f.draft())).not.toBeNull();
    expect(await tx.query.oauthAuthorizationCodes.findMany({ where: eq(oauthAuthorizationCodes.tenantId, f.tenantId) })).toHaveLength(0);
    expect(await tx.query.oauthAccessTokens.findMany({ where: eq(oauthAccessTokens.tenantId, f.tenantId) })).toHaveLength(10);
  }));

  it('creates stable workspace subjects and skips consent only when the stored grant covers the scopes', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    const first = await f.consent();
    await f.consent();
    const [subject] = await tx.select().from(oauthSubjects).where(eq(oauthSubjects.tenantId, f.tenantId));
    expect(subject?.subject).toBe(first.newSubject);
    expect(subject?.subject).not.toBe(f.binding.userId);
    const other = await seedWorkspace(tx);
    const client = await seedClient(tx, other.tenantId);
    const request = { ...f.draft(), clientId: client.clientId, redirectUri: client.redirectUri, binding: f.binding };
    await f.oauth.createRequest(other.tenantId, request);
    const otherDecision = f.allow();
    await f.oauth.decideRequest(other.tenantId, request.id, f.binding, otherDecision);
    expect(otherDecision.newSubject).not.toBe(first.newSubject);
    expect(await tx.query.oauthSubjects.findFirst({ where: eq(oauthSubjects.tenantId, other.tenantId) })).toMatchObject({ subject: otherDecision.newSubject });
    const code = { ...f.draft(), ...f.binding, ...f.allow().code };
    expect(await f.oauth.issueCodeForGrant(f.tenantId, f.clientId, { ...code, scopes: ['openid', 'profile'] })).toBe(false);
    expect(await f.oauth.issueCodeForGrant(f.tenantId, f.clientId, code)).toBe(true);
  }));

  it('consumes unused codes on a callback or PKCE mismatch but not on a different client', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    const peer = await seedClient(tx, f.tenantId);
    const invalid = { ok: false, error: 'invalid_grant' };
    for (const mismatch of [{ redirectUri: f.redirectUri.toLowerCase() }, { verifyPkce: () => false }]) {
      const { code } = await f.consent();
      const attempt = f.exchange(code.codeHash);
      const row = () => tx.query.oauthAuthorizationCodes.findFirst({ where: eq(oauthAuthorizationCodes.codeHash, code.codeHash) });
      expect(await f.oauth.exchangeCode(f.tenantId, peer.clientId, attempt)).toEqual(invalid);
      expect(await row()).toMatchObject({ consumedAt: null });
      expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, { ...attempt, ...mismatch })).toEqual(invalid);
      expect(timestamp((await row())?.consumedAt)).toBe(Date.parse(now));
    }
  }));

  it('keeps consumed code records available for revocation after the issuance window closes', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    const { code } = await f.consent();
    const attempt = f.exchange(code.codeHash);
    expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, attempt)).toMatchObject({ ok: true });
    const unused = await f.consent();
    f.setTime(oneMinuteLater);
    expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, f.exchange(unused.code.codeHash)))
      .toEqual({ ok: false, error: 'invalid_grant' });
    await f.oauth.createRequest(f.tenantId, f.draft());
    const consumed = await tx.query.oauthAuthorizationCodes.findFirst({ where: eq(oauthAuthorizationCodes.codeHash, code.codeHash) });
    expect(timestamp(consumed?.consumedAt)).toBe(Date.parse(now));
    expect(timestamp(consumed?.expiresAt)).toBe(Date.parse(oneMinuteLater));
    const verifyPkce = vi.fn(() => false);
    expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, { ...attempt, redirectUri: 'different', verifyPkce }))
      .toEqual({ ok: false, error: 'invalid_grant' });
    expect(verifyPkce).not.toHaveBeenCalled();
    const revoked = await tx.query.oauthAccessTokens.findFirst({ where: eq(oauthAccessTokens.tokenHash, attempt.tokenHash) });
    expect(timestamp(revoked?.revokedAt)).toBe(Date.parse(oneMinuteLater));
    expect(timestamp(revoked?.expiresAt)).toBe(Date.parse(tenMinutesLater));
  }));

  it.each(['deleted', 'expired'] as const)('rejects token issuance when the bound session is %s', (state) => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    const { code } = await f.consent();
    const where = eq(session.id, f.binding.sessionId);
    if (state === 'deleted') await tx.delete(session).where(where);
    else await tx.update(session).set({ expiresAt: new Date(now) }).where(where);
    const issue = vi.fn(async () => 'not issued');
    const attempt = { ...f.exchange(code.codeHash), issue };
    expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, attempt)).toEqual({ ok: false, error: 'invalid_grant' });
    expect(issue).not.toHaveBeenCalled();
    expect(await f.oauth.findAccessToken(attempt.tokenHash)).toBeNull();
  }));

  it('rolls back a failed token write with opaque errors and checks eligibility before issuing', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    const first = await f.consent();
    const attempt = f.exchange(first.code.codeHash);
    expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, attempt)).toMatchObject({ ok: true });
    const second = await f.consent();
    const conflict = f.exchange(second.code.codeHash, attempt.tokenHash);
    const failed = f.oauth.exchangeCode(f.tenantId, f.clientId, conflict);
    await expect(failed).rejects.toThrow(/^OAuth database operation failed$/u);
    await expect(failed).rejects.not.toHaveProperty('cause');
    expect(await tx.query.oauthAuthorizationCodes.findFirst({ where: eq(oauthAuthorizationCodes.codeHash, second.code.codeHash) }))
      .toMatchObject({ consumedAt: null });
    const ineligible = f.exchange(second.code.codeHash);
    expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, { ...ineligible, issue: async () => null }))
      .toEqual({ ok: false, error: 'invalid_grant' });
    expect(await f.oauth.findAccessToken(ineligible.tokenHash)).toBeNull();
  }));

  it('serializes competing exchanges and replay revokes only the tokens derived from that code', async () => {
    const f = await seedOAuth(db);
    try {
      const first = await f.consent();
      const unrelated = await f.consent();
      const other = f.exchange(unrelated.code.codeHash);
      expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, other)).toMatchObject({ ok: true });
      const a = f.exchange(first.code.codeHash);
      const b = f.exchange(first.code.codeHash);
      const results = await Promise.all([
        f.oauth.exchangeCode(f.tenantId, f.clientId, a), f.oauth.exchangeCode(f.tenantId, f.clientId, b),
      ]);
      expect(results).toEqual(expect.arrayContaining([{ ok: true, value: first.newSubject }, { ok: false, error: 'invalid_grant' }]));
      expect(await f.oauth.findAccessToken(a.tokenHash)).toBeNull();
      expect(await f.oauth.findAccessToken(b.tokenHash)).toBeNull();
      expect(await f.oauth.findAccessToken(other.tokenHash)).toMatchObject({ clientId: f.clientId, subject: first.newSubject });
      f.setTime(tenMinutesLater);
      expect(await f.oauth.findAccessToken(other.tokenHash)).toBeNull();
    } finally {
      await f.remove();
    }
  });

  it('rejects pre-rotation credentials at exchange without invalidating previously issued access', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    const earlier = await f.consent();
    const issued = f.exchange(earlier.code.codeHash);
    expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, issued)).toMatchObject({ ok: true });
    const { code } = await f.consent();
    expect(await f.registry.rotate(f.tenantId, f.clientId, {
      ...stamp(), expectedCredentialVersion: 1, secretHash: credentials.hash(credentials.generateSecret()), secretExpiresAt: credentialExpiry,
    })).toMatchObject({ ok: true, value: { credentialVersion: 2 } });
    const stale = f.exchange(code.codeHash);
    expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, stale)).toEqual({ ok: false, error: 'invalid_client' });
    expect(await f.oauth.findAccessToken(issued.tokenHash)).not.toBeNull();
    expect(await f.oauth.exchangeCode(f.tenantId, f.clientId, { ...stale, credentialVersion: 2 })).toMatchObject({ ok: true });
  }));

  it('serializes retirement with an in-flight exchange and leaves no usable token', async () => {
    const f = await seedOAuth(db);
    try {
      const { code } = await f.consent();
      const attempt = f.exchange(code.codeHash);
      const issuing = deferred();
      const release = deferred();
      const exchanged = f.oauth.exchangeCode(f.tenantId, f.clientId, { ...attempt, issue: async (_code, subject) => {
        issuing.resolve();
        await release.promise;
        return subject;
      } });
      await Promise.race([issuing.promise, exchanged.then(() => { throw new Error('Exchange did not reach token issuance'); })]);
      const retired = f.registry.disable(f.tenantId, f.clientId, stamp(oneMinuteLater));
      release.resolve();
      expect(await Promise.all([exchanged, retired])).toMatchObject([{ ok: true }, { ok: true, value: { state: 'retired' } }]);
      expect(await f.oauth.findAccessToken(attempt.tokenHash)).toBeNull();
      expect(await db.query.oauthAuthorizationCodes.findFirst({ where: eq(oauthAuthorizationCodes.codeHash, code.codeHash) })).toBeUndefined();
    } finally {
      await f.remove();
    }
  });

  it('scrubs retired clients while preserving their subjects and other clients', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    const other = await seedClient(tx, f.tenantId);
    const first = await f.consent();
    const attempt = f.exchange(first.code.codeHash);
    await f.oauth.exchangeCode(f.tenantId, f.clientId, attempt);
    await f.oauth.createRequest(f.tenantId, f.draft());
    const otherRequest = { ...f.draft(), clientId: other.clientId, redirectUri: other.redirectUri };
    await f.oauth.createRequest(f.tenantId, otherRequest);
    await tx.update(signInClients).set({ hostChallengeHash: 'challenge-digest', hostChallengeExpiresAt: daysLater, activatedByUserId: f.binding.userId })
      .where(eq(signInClients.clientId, f.clientId));
    const result = await f.registry.disable(f.tenantId, f.clientId, stamp(oneMinuteLater));
    expect(result).toMatchObject({ ok: true, value: { state: 'retired', hostVerifiedAt: null, activatedAt: null } });
    if (result.ok) expect(result.value).not.toHaveProperty('hostProofMethod');
    const retired = await tx.query.signInClients.findFirst({ where: eq(signInClients.clientId, f.clientId) });
    expect(retired).toMatchObject({ hostChallengeHash: null, hostChallengeExpiresAt: null, hostProofMethod: null, activatedByUserId: null });
    expect(await tx.query.oauthAuthorizationRequests.findMany({ where: eq(oauthAuthorizationRequests.tenantId, f.tenantId) })).toMatchObject([{ id: otherRequest.id }]);
    expect(await tx.query.oauthAuthorizationCodes.findMany({ where: eq(oauthAuthorizationCodes.clientId, f.clientId) })).toEqual([]);
    expect(await tx.query.oauthGrants.findMany({ where: eq(oauthGrants.clientId, f.clientId) })).toEqual([]);
    expect(await tx.query.oauthSubjects.findFirst({ where: eq(oauthSubjects.tenantId, f.tenantId) })).toBeDefined();
    const retiredToken = () => tx.query.oauthAccessTokens.findFirst({ where: eq(oauthAccessTokens.tokenHash, attempt.tokenHash) });
    expect(timestamp((await retiredToken())?.revokedAt)).toBe(Date.parse(oneMinuteLater));
    expect(await f.oauth.findActiveClient(f.clientId)).toBeNull();
    expect(await f.oauth.findAccessToken(attempt.tokenHash)).toBeNull();
    const otherRequestForPurge = () => ({ ...f.draft(), clientId: other.clientId, redirectUri: other.redirectUri });
    f.setTime(oneMinuteLater);
    expect(await f.oauth.createRequest(f.tenantId, otherRequestForPurge())).not.toBeNull();
    expect(await retiredToken()).toBeDefined();
    f.setTime(tenMinutesLater);
    expect(await f.oauth.createRequest(f.tenantId, otherRequestForPurge())).not.toBeNull();
    expect(await retiredToken()).toBeUndefined();
  }));

  it('removes copied sign-in state on request but keeps active clients, grants and subjects', () => withRollback(async (tx) => {
    const f = await seedOAuth(tx);
    const decision = await f.consent();
    const attempt = f.exchange(decision.code.codeHash);
    await f.oauth.exchangeCode(f.tenantId, f.clientId, attempt);
    const request = f.draft();
    await f.oauth.createRequest(f.tenantId, request);
    const pending = await seedClient(tx, f.tenantId, false);
    const challenge = { hostChallengeHash: 'challenge-digest', hostChallengeExpiresAt: daysLater };
    await tx.update(signInClients).set(challenge).where(eq(signInClients.clientId, f.clientId));
    await tx.update(signInClients).set({ ...challenge, pendingHostVerifiedAt: now, hostProofMethod: 'dns_txt' })
      .where(eq(signInClients.clientId, pending.clientId));
    await removeCopiedSignInState(tx);
    expect(await tx.query.oauthAuthorizationRequests.findMany()).toEqual([]);
    expect(await tx.query.oauthAuthorizationCodes.findMany()).toEqual([]);
    expect(await tx.query.oauthAccessTokens.findMany()).toEqual([]);
    expect(await tx.query.signInClients.findFirst({ where: eq(signInClients.clientId, f.clientId) }))
      .toMatchObject({ state: 'active', hostChallengeHash: null, hostChallengeExpiresAt: null, hostProofMethod: 'dns_txt' });
    expect(await tx.query.signInClients.findFirst({ where: eq(signInClients.clientId, pending.clientId) }))
      .toMatchObject({ state: 'pending_activation', hostChallengeHash: null, hostChallengeExpiresAt: null, pendingHostVerifiedAt: null, hostProofMethod: null });
    expect(await tx.query.oauthGrants.findFirst({ where: eq(oauthGrants.clientId, f.clientId) })).toBeDefined();
    expect(await tx.query.oauthSubjects.findFirst({ where: eq(oauthSubjects.tenantId, f.tenantId) })).toBeDefined();
  }));

  it.each([false, true])('erases workspace OAuth rows when another workspace retains the account: %s', (retained) => withRollback(async (tx) => {
    const erased = await seedOAuth(tx);
    const other = retained ? await seedOAuth(tx, erased.account) : null;
    const addMember = async (f: typeof erased) => {
      const id = nextId();
      await tx.delete(tenantAdmins).where(eq(tenantAdmins.tenantId, f.tenantId));
      await tx.insert(members).values({ id, tenantId: f.tenantId, userId: f.account.userId, email: f.account.email, createdAt: now });
      const decision = await f.consent();
      const access = f.exchange(decision.code.codeHash);
      await f.oauth.exchangeCode(f.tenantId, f.clientId, access);
      await f.oauth.createRequest(f.tenantId, { ...f.draft(), binding: f.binding });
      return id;
    };
    const memberId = await addMember(erased);
    if (other !== null) await addMember(other);
    const counts = async (f: typeof erased) => [
      await tx.query.oauthAuthorizationRequests.findMany({ where: eq(oauthAuthorizationRequests.tenantId, f.tenantId) }),
      await tx.query.oauthAuthorizationCodes.findMany({ where: eq(oauthAuthorizationCodes.clientId, f.clientId) }),
      await tx.query.oauthAccessTokens.findMany({ where: eq(oauthAccessTokens.clientId, f.clientId) }),
      await tx.query.oauthGrants.findMany({ where: eq(oauthGrants.clientId, f.clientId) }),
      await tx.query.oauthSubjects.findMany({ where: eq(oauthSubjects.tenantId, f.tenantId) }),
    ].map((rows) => rows.length);
    expect(await counts(erased)).toEqual([1, 1, 1, 1, 1]);
    const tombstone = memberTombstone(memberId);
    const erasure = createMemberErasureRepository(tx, createEmailHmac(Buffer.alloc(32, 7).toString('base64')));
    expect(await erasure.pseudonymize(erased.tenantId, {
      memberId, deletedAt: oneMinuteLater, severedUserId: tombstone.userId, tombstoneEmail: tombstone.email,
      postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    })).toMatchObject({ authUserErased: !retained });
    expect(await counts(erased)).toEqual([0, 0, 0, 0, 0]);
    if (other !== null) expect(await counts(other)).toEqual([1, 1, 1, 1, 1]);
  }));
});

const seedActivation = async (tx: Db) => {
  const { tenantId, slug } = await seedWorkspace(tx);
  const creator = await seedIdentity(tx);
  const operator = await seedIdentity(tx);
  const client = await seedClient(tx, tenantId, false);
  const owner = (at = now) => ({ ...stamp(at), actorUserId: creator.userId, clock: { nowIso: () => at }, allowedHosts: client.allowedHosts });
  const operation = (at = now) => ({ ...stamp(at), actorUserId: operator.userId, actorEmail: operator.email, auditId: nextId(), environment: 'staging', allowedHosts: client.allowedHosts });
  const approval = (at = oneMinuteLater) => ({
    ...operation(at), allowedHosts: client.allowedHosts, attestationEnabled: true, selfApprovalAllowed: false,
    authenticatedAt: now, clock: { nowIso: () => at },
  });
  const challenge = crypto.generateHostChallenge();
  const challengeHash = crypto.hashHostChallenge(challenge);
  const request = { ...owner(), allowedHosts: client.allowedHosts, challengeHash };
  const checkDns = vi.fn(async ({ challengeHash: hash }: { challengeHash: string }) => Promise.resolve(crypto.verifyHostChallenge(challenge, hash)));
  const readClient = () => tx.query.signInClients.findFirst({ where: eq(signInClients.clientId, client.clientId) });
  return { ...client, tenantId, slug, operator, owner, operation, approval, request, checkDns, readClient };
};

describe('Postgres sign-in client activation', () => {
  it('stores only the challenge digest, requires a valid proof and rechecks it inside approval', () => withRollback(async (tx) => {
    const f = await seedActivation(tx);
    expect(await f.registry.findActivationTenant(f.clientId)).toBe(f.tenantId);
    const request = await f.registry.requestActivation(f.tenantId, f.clientId, f.request);
    expect(request).toMatchObject({ ok: true, value: { state: 'pending_activation', hostVerifiedAt: null } });
    if (request.ok) expect(request.value).not.toHaveProperty('hostProofMethod');
    expect(JSON.stringify(request)).not.toContain(f.request.challengeHash);
    expect(await f.readClient()).toMatchObject({ hostChallengeHash: f.request.challengeHash, hostChallengeExpiresAt: expect.any(String) });
    expect((await f.registry.listPendingActivation()).find(({ id }) => id === f.clientId)).toBeUndefined();
    expect(await f.registry.checkActivation(f.tenantId, f.clientId, f.owner(daysLater), f.checkDns))
      .toEqual({ ok: false, error: 'challenge_expired' });
    expect(f.checkDns).not.toHaveBeenCalled();
    const expiredDuringLookup = { nowIso: vi.fn(() => now).mockReturnValueOnce(now).mockReturnValueOnce(daysLater) };
    expect(await f.registry.checkActivation(f.tenantId, f.clientId, { ...f.owner(), clock: expiredDuringLookup }, f.checkDns))
      .toEqual({ ok: false, error: 'challenge_expired' });
    expect(await f.registry.checkActivation(f.tenantId, f.clientId, f.owner(), f.checkDns))
      .toMatchObject({ ok: true, value: { state: 'pending_activation', hostProofMethod: 'dns_txt' } });
    expect((await f.registry.listPendingActivation()).find(({ id }) => id === f.clientId))
      .toEqual({ id: f.clientId, workspaceSlug: f.slug, redirectHost: f.redirectHost, name: 'Integration client', redirectUris: [f.redirectUri], hostProofMethod: 'dns_txt' });
    f.checkDns.mockResolvedValueOnce(false);
    expect(await f.registry.approveActivation(f.tenantId, f.clientId, f.approval(), f.checkDns))
      .toEqual({ ok: false, error: 'host_control_lost' });
    expect(await f.registry.approveActivation(f.tenantId, f.clientId, f.approval(daysLater), f.checkDns))
      .toEqual({ ok: false, error: 'challenge_expired' });
    expect(await f.registry.approveActivation(f.tenantId, f.clientId, f.approval(), f.checkDns))
      .toMatchObject({ ok: true, value: { state: 'active', hostProofMethod: 'dns_txt', activatedAt: oneMinuteLater } });
    expect(f.checkDns).toHaveBeenCalledTimes(4);
    expect(await f.readClient()).toMatchObject({ activatedByUserId: f.operator.userId });
    expect((await f.registry.listPendingActivation()).find(({ id }) => id === f.clientId)).toBeUndefined();
    expect(await f.registry.rejectActivation(f.tenantId, f.clientId, f.operation())).toEqual({ ok: false, error: 'client_not_pending' });
  }));

  it('rechecks the workspace host pair and verified custom-domain exclusion', () => withRollback(async (tx) => {
    const f = await seedActivation(tx);
    const other = await seedWorkspace(tx);
    expect(await f.registry.requestActivation(other.tenantId, f.clientId, f.request)).toEqual({ ok: false, error: 'client_not_found' });
    expect(await f.registry.requestActivation(f.tenantId, f.clientId, { ...f.request, allowedHosts: new Map() }))
      .toEqual({ ok: false, error: 'host_unavailable' });
    await tx.insert(tenantDomains).values({ id: nextId(), domain: f.redirectHost, tenantId: other.tenantId, kind: 'custom', verified: true, createdAt: now });
    expect(await f.registry.requestActivation(f.tenantId, f.clientId, f.request)).toEqual({ ok: false, error: 'host_unavailable' });
    await tx.update(tenantDomains).set({ verified: false }).where(eq(tenantDomains.domain, f.redirectHost));
    await f.registry.requestActivation(f.tenantId, f.clientId, f.request);
    await f.registry.checkActivation(f.tenantId, f.clientId, f.owner(), f.checkDns);
    expect(await f.registry.approveActivation(f.tenantId, f.clientId, { ...f.approval(), allowedHosts: new Map() }, f.checkDns))
      .toEqual({ ok: false, error: 'host_unavailable' });
    await tx.update(tenantDomains).set({ verified: true }).where(eq(tenantDomains.domain, f.redirectHost));
    expect(await f.registry.approveActivation(f.tenantId, f.clientId, f.approval(), f.checkDns)).toEqual({ ok: false, error: 'host_unavailable' });
    expect(f.checkDns).toHaveBeenCalledTimes(1);
  }));

  it('replaces stale proofs, audits decisions atomically and protects both approval separation rules', () => withRollback(async (tx) => {
    const f = await seedActivation(tx);
    const reason = 'The delegated host is controlled by the verified workspace operator.';
    await f.registry.requestActivation(f.tenantId, f.clientId, f.request);
    await f.registry.checkActivation(f.tenantId, f.clientId, f.owner(), f.checkDns);
    const rejected = f.operation();
    expect(await f.registry.rejectActivation(f.tenantId, f.clientId, rejected)).toMatchObject({ ok: true, value: { hostVerifiedAt: null } });
    expect(await f.readClient()).toMatchObject({ hostChallengeHash: null, hostChallengeExpiresAt: null, hostProofMethod: null });
    const attested = f.operation();
    expect(await f.registry.attestHost(f.tenantId, f.clientId, { ...attested, attestationEnabled: false, reason })).toEqual({ ok: false, error: 'attestation_disabled' });
    expect(await f.registry.attestHost(f.tenantId, f.clientId, { ...attested, attestationEnabled: true, reason }))
      .toMatchObject({ ok: true, value: { hostProofMethod: 'operator_attested' } });
    expect(await f.registry.approveActivation(f.tenantId, f.clientId, { ...f.approval(), attestationEnabled: false }, f.checkDns))
      .toEqual({ ok: false, error: 'attestation_disabled' });
    expect(await f.registry.approveActivation(f.tenantId, f.clientId, f.approval(), f.checkDns)).toEqual({ ok: false, error: 'attestation_session_reused' });
    const approval = { ...f.approval(), authenticatedAt: '2026-12-11T12:00:30.000Z' };
    await tx.insert(members).values({
      id: nextId(), tenantId: f.tenantId, userId: f.operator.userId, email: f.operator.email, createdAt: now,
    });
    expect(await f.registry.approveActivation(f.tenantId, f.clientId, approval, f.checkDns)).toEqual({ ok: false, error: 'self_approval_forbidden' });
    await expect(f.registry.approveActivation(f.tenantId, f.clientId, { ...approval, selfApprovalAllowed: true, auditId: rejected.auditId }, f.checkDns))
      .rejects.toThrow('Sign-in client registry database operation failed');
    expect(await f.readClient()).toMatchObject({ state: 'pending_activation', activatedAt: null });
    expect(await tx.query.signInClientEvents.findFirst({ where: eq(signInClientEvents.id, approval.eventId) })).toBeUndefined();
    expect(await f.registry.approveActivation(f.tenantId, f.clientId, { ...approval, selfApprovalAllowed: true }, f.checkDns))
      .toMatchObject({ ok: true, value: { state: 'active', hostProofMethod: 'operator_attested' } });
    expect(await tx.query.signInClientEvents.findFirst({ where: eq(signInClientEvents.id, attested.eventId) }))
      .toMatchObject({ kind: 'host_attested', actorKind: 'platform_owner', actorUserId: f.operator.userId, detail: reason });
    for (const [id, action] of [[rejected.auditId, 'reject'], [attested.auditId, 'attest-host'], [approval.auditId, 'activate']] as const) {
      expect(await tx.query.platformAuditEvents.findFirst({ where: eq(platformAuditEvents.id, id) })).toMatchObject({ action: `sign-in-client:${action}`, status: 'succeeded' });
    }
    expect(await tx.query.platformAuditEvents.findFirst({ where: eq(platformAuditEvents.id, approval.auditId) }))
      .toMatchObject({ detail: JSON.stringify({ tenantId: f.tenantId, clientId: f.clientId, selfApprovalWaived: true }) });
  }));

  it('resolves DNS without holding the workspace or client lock and refuses a challenge replaced meanwhile', async () => {
    const f = await seedActivation(db);
    const lockFreely = () => db.transaction(async (probe) => {
      await probe.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, f.tenantId)).for('update', { noWait: true });
      await probe.select({ id: signInClients.clientId }).from(signInClients)
        .where(eq(signInClients.clientId, f.clientId)).for('update', { noWait: true });
    });
    const replacement = () => ({ ...f.request, ...f.owner(), challengeHash: crypto.hashHostChallenge(crypto.generateHostChallenge()) });
    try {
      await f.registry.requestActivation(f.tenantId, f.clientId, f.request);
      f.checkDns.mockImplementationOnce(async () => { await lockFreely(); return true; });
      expect(await f.registry.checkActivation(f.tenantId, f.clientId, f.owner(), f.checkDns))
        .toMatchObject({ ok: true, value: { hostProofMethod: 'dns_txt' } });
      expect(await f.registry.approveActivation(f.tenantId, f.clientId, { ...f.approval(), allowedHosts: new Map() }, f.checkDns))
        .toEqual({ ok: false, error: 'host_unavailable' });
      expect(f.checkDns).toHaveBeenCalledTimes(1);
      await f.registry.requestActivation(f.tenantId, f.clientId, replacement());
      f.checkDns.mockImplementationOnce(async () => {
        expect(await f.registry.requestActivation(f.tenantId, f.clientId, replacement())).toMatchObject({ ok: true });
        return true;
      });
      expect(await f.registry.checkActivation(f.tenantId, f.clientId, f.owner(), f.checkDns))
        .toEqual({ ok: false, error: 'challenge_expired' });
      expect(await f.readClient()).toMatchObject({ pendingHostVerifiedAt: null, hostProofMethod: null });
    } finally {
      await db.delete(tenants).where(eq(tenants.id, f.tenantId));
      await db.delete(signInClientHostReservations).where(eq(signInClientHostReservations.clientId, f.clientId));
      await db.delete(user).where(eq(user.id, f.operator.userId));
      await db.delete(user).where(eq(user.id, f.owner().actorUserId));
    }
  });
});
