import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BASE_ERROR_CODES } from 'better-auth';
import { signJWT } from 'better-auth/crypto';
import { asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { z } from 'zod';

import { err, MAGIC_LINK_TOKEN_EXPIRES_IN_SECONDS, normalizeEmail, ok, PASSWORD_MIN_LENGTH, unavailable, validation } from '#core/domain/index.js';
import type { Db } from '#adapters/db/client.js';
import { createLockWaitWatch, SESSION_DEFAULTS } from '#adapters/db/lock-wait-test-helpers.js';
import * as schema from '#adapters/db/schema.js';
import { account, emailEvents, emailOutbox as emailOutboxTable, members, passkey, session, tenants, twoFactor, user, verification } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { createDevEmailPort } from '#adapters/email/dev.js';
import { createDevEmailReader, createDevMagicLinkReader, createTenantTeamRepository } from '#adapters/db/repositories.js';
import { createEmailOutboxRepository, createPlatformAuthSendLog } from '#adapters/db/email-outbox.js';
import { createEmailEventRepository } from '#adapters/db/email-events.js';
import { createEmailSendRepository } from '#adapters/db/email-sends.js';
import { dispatchEmailBatch } from '#core/server/index.js';
import { SESSION_AUTHENTICATION_MAX_AGE_SECONDS } from '#core/server/session-authentication.js';
import { InMemorySchedulerRunRepository } from '#core/server/testing/marketing-fakes.js';

import {
  authRequestHost,
  baseRelyingPartyId,
  createAuth,
  createAuthPort,
  createSessionAuthenticationReader,
  hostServedByBaseDomain,
  isPasskeyCeremonyPath,
  passkeyRelyingParty,
  sharedCookieDomain,
  EMAIL_VERIFICATION_CONTEXT_MAX_ENTRIES,
  isAdditionalTwoFactorPath,
  isSensitivePasskeyPath,
  isSuccessfulPasswordVerification,
  magicLinkCallbackOriginCheck,
  magicLinkCallbackOriginMatches,
  MAGIC_LINK_CONTEXT_MAX_ENTRIES,
  PASSKEY_SENSITIVE_PROOF_MAX_AGE_SECONDS,
  passwordResetOriginMatches,
  PASSWORD_RESET_TOKEN_EXPIRES_IN_SECONDS,
  primarySignInFactor,
  RESET_PASSWORD_CONTEXT_MAX_ENTRIES,
} from './create-auth.js';
import { createTestPasskey } from './passkey-test-authenticator.js';
import { totpCode } from './totp-test-helper.js';
import { readSessionAuthentication } from './session-authentication.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);
beforeAll(async () => {
  database = await createTestDatabase(
    'together_create_auth_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together',
  );
});
afterAll(async () => { await database?.close(); });

const currentAccountIncarnation = async (userId: string): Promise<string> => {
  const [current] = await database.db.select({ value: sql<string>`${user}."sign_in_incarnation"` })
    .from(user).where(eq(user.id, userId));
  if (current === undefined) throw new Error('Missing fixture account');
  return current.value;
};

let signUpIpSuffix = 1;

const passwordFixture = (value: string): string =>
  value.padEnd(PASSWORD_MIN_LENGTH, 'x');
const SIGN_UP_PASSWORD = passwordFixture('signup-password');
const OLD_PASSWORD = passwordFixture('old-password');
const NEW_PASSWORD = passwordFixture('new-password');
const CURRENT_PASSWORD = passwordFixture('current-password');

describe('ASVS authentication policy', () => {
  it.each([
    '/callback/google',
    '/magic-link/verify',
    '/passkey/verify-authentication',
    '/sign-in/social',
    '/one-tap/callback',
    '/verify-email',
  ])('requires the existing two-factor plugin after %s', (path) => {
    expect(isAdditionalTwoFactorPath(path)).toBe(true);
  });

  it('does not challenge an ordinary authenticated command', () => {
    expect(isAdditionalTwoFactorPath('/change-password')).toBe(false);
  });

  it('confines password-reset redirects to the exact requesting origin', () => {
    const headers = new Headers({ origin: 'https://one.example' });
    expect(passwordResetOriginMatches(
      { redirectTo: 'https://one.example/reset-password' },
      headers,
    )).toBe(true);
    expect(passwordResetOriginMatches(
      { redirectTo: 'https://two.example/reset-password' },
      headers,
    )).toBe(false);
    expect(passwordResetOriginMatches({ redirectTo: 'not-a-url' }, headers)).toBe(false);
    expect(passwordResetOriginMatches({ redirectTo: 'https://one.example/reset' }, undefined)).toBe(false);
  });

  it('confines magic-link callbacks to the requesting origin while allowing returnTo', () => {
    const headers = new Headers({ origin: 'https://one.example' });
    expect(magicLinkCallbackOriginMatches(
      { callbackURL: 'https://one.example/login?verification=verified&returnTo=%2Fmy%2Fcourses%2Fc1' },
      headers,
    )).toBe(true);
    expect(magicLinkCallbackOriginMatches(
      { callbackURL: 'https://two.example/login?verification=verified&returnTo=%2Fmy%2Fcourses%2Fc1' },
      headers,
    )).toBe(false);
    expect(magicLinkCallbackOriginMatches({ callbackURL: '/my' }, headers)).toBe(true);
    expect(magicLinkCallbackOriginCheck({ callbackURL: 'https://two.example/login' }, headers)).toBe('origin-mismatch');
    expect(magicLinkCallbackOriginCheck({ callbackURL: '' }, headers)).toBe('invalid-callback-url');
    expect(magicLinkCallbackOriginMatches(
      { callbackURL: 'https://one.example/login?verification=verified' },
      undefined,
    )).toBe(true);
  });

  it.each([
    '/passkey/generate-register-options',
    '/passkey/verify-registration',
    '/passkey/delete-passkey',
  ])('requires a recent user-bound proof for %s', (path) => {
    expect(isSensitivePasskeyPath(path)).toBe(true);
  });

  it('recognizes only successful password proof responses', () => {
    expect(isSuccessfulPasswordVerification({ status: true })).toBe(true);
    expect(isSuccessfulPasswordVerification({ status: false })).toBe(false);
  });
});

describe('real-provider sign-in and passkey proofs', () => {
  it.each([false, true])('preserves magic-link sign-in and event recording when team activation fails (capture fails: %s)', async (captureFails) => {
    const warning = vi.fn();
    const recordSignIn = vi.fn<NonNullable<Parameters<typeof createAuth>[1]['recordSignIn']>>(async () => undefined);
    const sessionCounts: number[] = [];
    const captureSignInBinding = vi.fn(async (_request: Request, userId: string) => {
      sessionCounts.push((await database.db.select({ id: session.id }).from(session).where(eq(session.userId, userId))).length);
      if (captureFails) throw new Error('Binding unavailable');
      return Object.freeze({ tenantId: 'fixture', memberId: 'member', userId, accountIncarnation: await currentAccountIncarnation(userId), membershipIncarnation: 'membership' });
    });
    const activateTeamInvitation = vi.fn(async () => {
      throw new Error('Team activation failed', { cause: new Error('Database unavailable\nConnection refused') });
    });
    const { auth, authPort, magicLinks } = buildAuth({
      logger: { warn: warning }, captureSignInBinding, recordSignIn, activateTeamInvitation,
    });
    const email = `activation-failure-${crypto.randomUUID()}@together.dev`;
    await authPort.requestMagicLink({
      email,
      callbackURL: 'http://studio.localhost:48730/',
      tenantName: 'Studio',
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });
    const link = await magicLinks.findByEmail(normalizeEmail(email));
    const signedIn = await auth.handler(new Request(link?.url ?? ''));

    expect(signedIn.status).toBe(302);
    expect(await authPort.getAuthenticatedUser(new Headers({
      authorization: `Bearer ${signedIn.headers.get('set-auth-token') ?? ''}`,
    }))).toMatchObject({ email, emailVerified: true });
    expect(activateTeamInvitation).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => { expect(recordSignIn).toHaveBeenCalledTimes(1); });
    expect(sessionCounts).toEqual([0]);
    expect(captureSignInBinding).toHaveBeenCalledBefore(activateTeamInvitation);
    expect(activateTeamInvitation).toHaveBeenCalledBefore(recordSignIn);
    const event = recordSignIn.mock.calls[0]?.[0];
    expect(event?.emailVerified).toBe(true);
    if (captureFails) {
      expect(event?.proof).toBeUndefined();
      expect(warning).toHaveBeenCalledWith('[auth] tenant-sign-in-events reason=capture_sign_in_binding_failed');
    } else {
      expect(event?.proof?.sessionId).toBe(event?.sessionId);
      expect(event?.proof?.binding).toBe(await captureSignInBinding.mock.results[0]?.value);
    }
    expect(warning).toHaveBeenCalledTimes(captureFails ? 2 : 1);
    expect(warning).toHaveBeenCalledWith(
      '[auth] tenant-sign-in-events reason=team_invitation_activation_failed errors=[{"name":"Error","message":"Team activation failed"},{"name":"Error","message":"Database unavailable\\nConnection refused"}]',
    );
  });

  it.each([false, true])('keeps password credentials and sessions without activating an invitation on email verification (existing session: %s)', async (useExistingSession) => {
    const tenantId = crypto.randomUUID();
    const team = createTenantTeamRepository(database.db);
    const recordSignIn = vi.fn<NonNullable<Parameters<typeof createAuth>[1]['recordSignIn']>>(async () => undefined);
    const captureSignInBinding = vi.fn(async (_request: Request, userId: string) => Object.freeze({
      tenantId, memberId: 'member', userId, accountIncarnation: await currentAccountIncarnation(userId), membershipIncarnation: 'membership',
    }));
    const activateTeamInvitation = vi.fn(async (input: { userId: string; email: string; occurredAt: string }) => {
      await team.activateInvitation(tenantId, input.userId, crypto.randomUUID(), {
        id: crypto.randomUUID(), tenantId, kind: 'team.admin_activated',
        actorUserId: input.userId, actorEmail: input.email,
        subjectMemberId: null, reason: input.userId, at: input.occurredAt,
      });
    });
    const { auth, authPort, db, emails, flushEmails } = buildAuth({ captureSignInBinding, recordSignIn, activateTeamInvitation });
    const email = `activation-verification-${crypto.randomUUID()}@together.dev`;
    await db.insert(tenants).values({
      id: tenantId, slug: `verification-${tenantId}`, name: 'Studio', createdAt: new Date().toISOString(),
    });
    const signedUp = await signUp(auth, email);
    expect(signedUp.status).toBe(200);
    const originalToken = signedUp.headers.get('set-auth-token');
    expect(originalToken).not.toBeNull();
    await vi.waitFor(() => { expect(recordSignIn).toHaveBeenCalledTimes(1); });
    recordSignIn.mockClear();
    const { internalAdapter } = await auth.$context;
    const account = await internalAdapter.findUserByEmail(email);
    const userId = account?.user.id ?? '';
    await team.inviteAdmin(tenantId, userId, normalizeEmail(email), crypto.randomUUID(), {
      id: crypto.randomUUID(), tenantId, kind: 'team.admin_invited', actorUserId: userId,
      actorEmail: email, subjectMemberId: null, reason: userId, at: new Date().toISOString(),
    });
    expect(await team.list(tenantId)).toContainEqual(expect.objectContaining({ userId, status: 'invited' }));
    expect(activateTeamInvitation).not.toHaveBeenCalled();
    await flushEmails();
    const message = await emails.findByRecipient(normalizeEmail(email));
    const verificationUrl = message?.text.match(/https?:\/\/\S+/)?.[0] ?? '';
    captureSignInBinding.mockClear();
    const verificationRequest = new Request(verificationUrl, {
      headers: useExistingSession ? { authorization: `Bearer ${originalToken}` } : {},
    });
    const verified = await auth.handler(verificationRequest);

    expect(verified.status).toBe(302);
    expect(await authPort.getAuthenticatedUser(new Headers({
      authorization: `Bearer ${originalToken}`,
    }))).toMatchObject({ email, emailVerified: true });
    expect(await internalAdapter.findAccounts(userId)).toContainEqual(
      expect.objectContaining({ providerId: 'credential' }),
    );
    expect(activateTeamInvitation).not.toHaveBeenCalled();
    expect(await team.list(tenantId)).toContainEqual(expect.objectContaining({ userId, status: 'invited' }));
    const expectedRecordCount = useExistingSession ? 0 : 1;
    if (!useExistingSession) {
      await vi.waitFor(() => { expect(recordSignIn).toHaveBeenCalledTimes(1); });
      const authenticated = await authPort.getAuthenticatedUser(new Headers({
        authorization: `Bearer ${verified.headers.get('set-auth-token') ?? ''}`,
      }));
      expect(authenticated).toMatchObject({ userId, emailVerified: true });
      expect(captureSignInBinding).toHaveBeenCalledExactlyOnceWith(verificationRequest, userId);
      expect(recordSignIn).toHaveBeenCalledWith(expect.objectContaining({
        request: verificationRequest, userId, sessionId: authenticated?.sessionId,
        proof: { sessionId: authenticated?.sessionId, binding: await captureSignInBinding.mock.results[0]?.value },
      }));
    }
    const replayed = await auth.handler(new Request(verificationUrl));
    expect(replayed.status).toBe(302);
    expect(captureSignInBinding).toHaveBeenCalledTimes(expectedRecordCount);
    expect(recordSignIn).toHaveBeenCalledTimes(expectedRecordCount);
    expect(activateTeamInvitation).not.toHaveBeenCalled();
  });

  it.each([
    { twoFactorEnabled: true, useExistingSession: false },
    { twoFactorEnabled: false, useExistingSession: false },
    { twoFactorEnabled: true, useExistingSession: true },
  ])('verifies email without bypassing two-factor (enabled: $twoFactorEnabled, existing session: $useExistingSession)', async ({ twoFactorEnabled, useExistingSession }) => {
    const recordSignIn = vi.fn<NonNullable<Parameters<typeof createAuth>[1]['recordSignIn']>>(async () => undefined);
    const captureSignInBinding = vi.fn(async (_request: Request, userId: string) => Object.freeze({
      tenantId: 'fixture', memberId: 'member', userId, accountIncarnation: await currentAccountIncarnation(userId), membershipIncarnation: 'membership',
    }));
    const { auth, authPort, db, emails, flushEmails } = buildAuth({ captureSignInBinding, recordSignIn });
    const email = `two-factor-verification-${crypto.randomUUID()}@together.dev`;
    const callbackURL = 'http://studio.localhost:48730/login?verification=verified';
    let authenticated = await signUp(auth, email, { callbackURL });
    expect(authenticated.status).toBe(200);
    const post = (path: string, body: unknown, headers: Record<string, string>) => auth.handler(
      new Request(`http://studio.localhost:48730/api/auth${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    );
    let secret = '';
    if (twoFactorEnabled) {
      const headers = { authorization: `Bearer ${authenticated.headers.get('set-auth-token') ?? ''}` };
      const enabled = await post('/two-factor/enable', { password: SIGN_UP_PASSWORD }, headers);
      expect(enabled.status).toBe(200);
      const enrollment = z.object({ totpURI: z.string() }).parse(await enabled.json());
      secret = new URL(enrollment.totpURI).searchParams.get('secret') ?? '';
      authenticated = await post('/two-factor/verify-totp', { code: totpCode(secret) }, headers);
      expect(authenticated.status).toBe(200);
    }
    const originalToken = authenticated.headers.get('set-auth-token');
    expect(originalToken).not.toBeNull();
    const originalCookie = authenticated.headers.getSetCookie()
      .find((entry) => entry.startsWith('better-auth.session_token='))?.split(';')[0] ?? '';
    expect(originalCookie).not.toBe('');
    const { internalAdapter } = await auth.$context;
    const account = await internalAdapter.findUserByEmail(email);
    expect(account?.user).toMatchObject({ emailVerified: false, twoFactorEnabled });
    const userId = account?.user.id ?? '';
    if (!useExistingSession) {
      expect((await post('/sign-out', {}, { cookie: originalCookie })).status).toBe(200);
      expect(await authPort.getAuthenticatedUser(new Headers({ cookie: originalCookie }))).toBeNull();
    }
    await flushEmails();
    const message = await emails.findByRecipient(normalizeEmail(email));
    const verificationUrl = message?.text.match(/https?:\/\/\S+/)?.[0] ?? '';
    recordSignIn.mockClear();
    captureSignInBinding.mockClear();
    const verified = await auth.handler(new Request(verificationUrl, {
      headers: useExistingSession ? { cookie: originalCookie } : {},
      redirect: 'manual',
    }));

    expect(verified.status).toBe(302);
    expect((await internalAdapter.findUserByEmail(email))?.user).toMatchObject({
      emailVerified: true, twoFactorEnabled,
    });
    const challengeCookie = verified.headers.getSetCookie()
      .find((entry) => entry.startsWith('better-auth.two_factor='))?.split(';')[0] ?? '';
    if (twoFactorEnabled && !useExistingSession) {
      expect(verified.headers.get('location')).toBe('http://studio.localhost:48730/login?twoFactor=required&verification=verified');
      expect(challengeCookie).not.toBe('');
      expect(await authPort.getAuthenticatedUser(new Headers({
        authorization: `Bearer ${verified.headers.get('set-auth-token') ?? ''}`,
      }))).toBeNull();
      expect(await db.select().from(session).where(eq(session.userId, userId))).toEqual([]);
      const responseCookies = verified.headers.getSetCookie()
        .map((entry) => entry.split(';')[0]).join('; ');
      expect(await authPort.getAuthenticatedUser(new Headers({ cookie: responseCookies }))).toBeNull();
      expect(recordSignIn).not.toHaveBeenCalled();
      expect(captureSignInBinding).toHaveBeenCalledTimes(1);
      const provisionalBinding = await captureSignInBinding.mock.results[0]?.value;
      const completed = await post('/two-factor/verify-totp', { code: totpCode(secret) }, {
        cookie: challengeCookie,
      });
      expect(completed.status).toBe(200);
      const authenticated = await authPort.getAuthenticatedUser(new Headers({
        authorization: `Bearer ${completed.headers.get('set-auth-token') ?? ''}`,
      }));
      expect(authenticated).toMatchObject({ email, emailVerified: true });
      await vi.waitFor(() => { expect(recordSignIn).toHaveBeenCalledTimes(1); });
      expect(captureSignInBinding).toHaveBeenCalledTimes(2);
      const event = recordSignIn.mock.calls[0]?.[0];
      expect(event?.proof?.sessionId).toBe(authenticated?.sessionId);
      expect(event?.proof?.binding).toBe(await captureSignInBinding.mock.results[1]?.value);
      expect(event?.proof?.binding).not.toBe(provisionalBinding);
    } else {
      expect(verified.headers.get('location')).toBe(callbackURL);
      expect(challengeCookie).toBe('');
      const token = verified.headers.get('set-auth-token');
      if (useExistingSession) {
        expect(token).toBeNull();
        expect(verified.headers.getSetCookie().map((entry) => entry.split(';')[0])).toContain(originalCookie);
        expect(await authPort.getAuthenticatedUser(new Headers({ cookie: originalCookie })))
          .toMatchObject({ email, emailVerified: true });
        expect(captureSignInBinding).not.toHaveBeenCalled();
        expect(recordSignIn).not.toHaveBeenCalled();
      } else {
        expect(await authPort.getAuthenticatedUser(new Headers({
          authorization: `Bearer ${token ?? ''}`,
        }))).toMatchObject({ email, emailVerified: true });
      }
    }
  });

  it.each([false, true])('scopes magic-link credential cleanup to previously unverified users (verified: %s)', async (emailVerified) => {
    const email = `magic-cleanup-${crypto.randomUUID()}@together.dev`;
    let originalToken = '';
    const activationState = vi.fn();
    const activateTeamInvitation = vi.fn(async (input: { userId: string }) => {
      const { internalAdapter } = await auth.$context;
      const verifiedUser = await internalAdapter.findUserById(input.userId);
      const accounts = await internalAdapter.findAccounts(input.userId);
      const originalSession = await authPort.getAuthenticatedUser(new Headers({
        authorization: `Bearer ${originalToken}`,
      }));
      activationState({
        emailVerified: verifiedUser?.emailVerified,
        hasCredential: accounts.some((account) => account.providerId === 'credential'),
        hasOriginalSession: originalSession !== null,
        hasPasskey: (await db.select().from(passkey).where(eq(passkey.userId, input.userId))).length > 0,
      });
    });
    const { auth, authPort, db, magicLinks } = buildAuth({ activateTeamInvitation });
    const signedUp = await signUp(auth, email);
    expect(signedUp.status).toBe(200);
    originalToken = signedUp.headers.get('set-auth-token') ?? '';
    expect(originalToken).not.toBe('');
    const registrant = await authPort.getAuthenticatedUser(new Headers({ authorization: `Bearer ${originalToken}` }));
    await db.insert(passkey).values({
      id: crypto.randomUUID(), userId: registrant?.userId ?? '', publicKey: 'test-public-key',
      credentialID: crypto.randomUUID(), counter: 0, deviceType: 'singleDevice', backedUp: false,
    });
    if (emailVerified) await db.update(user).set({ emailVerified: true }).where(eq(user.email, email));
    await authPort.requestMagicLink({
      email, callbackURL: 'http://studio.localhost:48730/', tenantName: 'Studio',
      language: 'en', baseUrl: 'http://studio.localhost:48730',
    });
    const link = await magicLinks.findByEmail(normalizeEmail(email));
    const signedIn = await auth.handler(new Request(link?.url ?? ''));
    expect(signedIn.status).toBe(302);
    expect(await authPort.getAuthenticatedUser(new Headers({
      authorization: `Bearer ${signedIn.headers.get('set-auth-token') ?? ''}`,
    }))).toMatchObject({ email, emailVerified: true });
    expect(activateTeamInvitation).toHaveBeenCalledTimes(1);
    const passwordSignIn = await auth.handler(new Request('http://studio.localhost:48730/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json', origin: 'http://studio.localhost:48730',
        'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
      },
      body: JSON.stringify({ email, password: SIGN_UP_PASSWORD }),
    }));
    expect(activationState).toHaveBeenCalledExactlyOnceWith({
      emailVerified: true, hasCredential: emailVerified, hasOriginalSession: emailVerified, hasPasskey: emailVerified,
    });
    expect(passwordSignIn.status).toBe(emailVerified ? 200 : 401);
    expect(activateTeamInvitation).toHaveBeenCalledTimes(1);
  });

  it('revokes existing sessions even when an unverified magic-link user has no password credential', async () => {
    const { auth, authPort, magicLinks } = buildAuth();
    const email = `magic-passwordless-${crypto.randomUUID()}@together.dev`;
    const { userId } = await authPort.ensureUser(email);
    const { internalAdapter } = await auth.$context;
    const originalSession = await internalAdapter.createSession(userId);
    expect(originalSession).not.toBeNull();
    await authPort.requestMagicLink({
      email, callbackURL: 'http://studio.localhost:48730/', tenantName: 'Studio',
      language: 'en', baseUrl: 'http://studio.localhost:48730',
    });
    const link = await magicLinks.findByEmail(normalizeEmail(email));
    const signedIn = await auth.handler(new Request(link?.url ?? ''));
    expect(signedIn.status).toBe(302);
    expect(await authPort.getAuthenticatedUser(new Headers({
      authorization: `Bearer ${originalSession?.token ?? ''}`,
    }))).toBeNull();
    expect(await authPort.getAuthenticatedUser(new Headers({
      authorization: `Bearer ${signedIn.headers.get('set-auth-token') ?? ''}`,
    }))).toMatchObject({ email, emailVerified: true });
  });

  it.each(['invalid', 'expired'])('keeps credentials and sessions when a magic-link token is %s', async (tokenState) => {
    const activateTeamInvitation = vi.fn(async () => undefined);
    const { auth, authPort, db, magicLinks } = buildAuth({ activateTeamInvitation });
    const email = `magic-rejected-${crypto.randomUUID()}@together.dev`;
    const signedUp = await signUp(auth, email);
    const headers = new Headers({ authorization: `Bearer ${signedUp.headers.get('set-auth-token') ?? ''}` });
    const registrant = await authPort.getAuthenticatedUser(headers);
    expect(registrant).toMatchObject({ email, emailVerified: false });
    await authPort.requestMagicLink({
      email, callbackURL: 'http://studio.localhost:48730/', tenantName: 'Studio',
      language: 'en', baseUrl: 'http://studio.localhost:48730',
    });
    const link = await magicLinks.findByEmail(normalizeEmail(email));
    const url = new URL(link?.url ?? '');
    if (tokenState === 'invalid') {
      url.searchParams.set('token', 'invalid-magic-link-token');
    } else {
      await db.update(verification).set({ expiresAt: new Date(0) })
        .where(eq(verification.identifier, `magic-link:${url.searchParams.get('token') ?? ''}`));
    }
    const rejected = await auth.handler(new Request(url));
    expect(rejected.status).toBe(302);
    expect(rejected.headers.get('set-auth-token')).toBeNull();
    expect(await authPort.getAuthenticatedUser(headers)).toMatchObject({ email, emailVerified: false });
    const { internalAdapter } = await auth.$context;
    expect(await internalAdapter.findAccounts(registrant?.userId ?? '')).toContainEqual(
      expect.objectContaining({ providerId: 'credential' }),
    );
    expect(activateTeamInvitation).not.toHaveBeenCalled();
  });

  it('rolls back magic-link credential and session cleanup when marking the address verified fails', async () => {
    const activateTeamInvitation = vi.fn(async () => undefined);
    const { auth, authPort, db, magicLinks } = buildAuth({ activateTeamInvitation });
    const email = `magic-rollback-${crypto.randomUUID()}@together.dev`;
    const signedUp = await signUp(auth, email);
    const headers = new Headers({ authorization: `Bearer ${signedUp.headers.get('set-auth-token') ?? ''}` });
    const registrant = await authPort.getAuthenticatedUser(headers);
    expect(registrant).toMatchObject({ email, emailVerified: false });
    const userId = registrant?.userId ?? '';
    const authenticatorId = crypto.randomUUID();
    await db.insert(passkey).values({
      id: authenticatorId, userId, publicKey: 'rollback-public-key',
      credentialID: authenticatorId, counter: 0, deviceType: 'singleDevice', backedUp: false,
    });
    await db.insert(twoFactor).values({
      id: authenticatorId, userId, secret: 'rollback-secret', backupCodes: 'rollback-backup-codes',
    });
    await db.update(user).set({ twoFactorEnabled: true }).where(eq(user.id, userId));
    await db.insert(verification).values({
      id: authenticatorId, identifier: `2fa-${authenticatorId}`, value: userId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await authPort.requestMagicLink({
      email, callbackURL: 'http://studio.localhost:48730/', tenantName: 'Studio',
      language: 'en', baseUrl: 'http://studio.localhost:48730',
    });
    const link = await magicLinks.findByEmail(normalizeEmail(email));
    await db.execute(sql`CREATE FUNCTION reject_magic_verification() RETURNS trigger AS $$ BEGIN IF NEW.email LIKE 'magic-rollback-%' AND NOT OLD.email_verified AND NEW.email_verified THEN RAISE EXCEPTION 'Test verification failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await db.execute(sql`CREATE TRIGGER reject_magic_verification BEFORE UPDATE ON "user" FOR EACH ROW EXECUTE FUNCTION reject_magic_verification()`);
    try {
      const rejected = await auth.handler(new Request(link?.url ?? ''));
      expect(rejected.status).toBe(500);
      expect(rejected.headers.get('set-auth-token')).toBeNull();
      expect(await authPort.getAuthenticatedUser(headers)).toMatchObject({ email, emailVerified: false });
      const { internalAdapter } = await auth.$context;
      expect(await internalAdapter.findAccounts(registrant?.userId ?? '')).toContainEqual(
        expect.objectContaining({ providerId: 'credential' }),
      );
      expect(await db.select().from(passkey).where(eq(passkey.userId, userId))).toHaveLength(1);
      expect(await db.select().from(twoFactor).where(eq(twoFactor.userId, userId))).toHaveLength(1);
      expect(await db.select().from(verification).where(eq(verification.id, authenticatorId))).toHaveLength(1);
      expect(await db.select().from(user).where(eq(user.id, userId))).toEqual([
        expect.objectContaining({ emailVerified: false, twoFactorEnabled: true }),
      ]);
      expect(activateTeamInvitation).not.toHaveBeenCalled();
    } finally {
      await db.execute(sql`DROP TRIGGER reject_magic_verification ON "user"`);
      await db.execute(sql`DROP FUNCTION reject_magic_verification()`);
    }
  });

  it('keeps a magic link usable once more when the locked mailbox-proof transaction fails', async () => {
    const { auth, authPort, db, magicLinks } = buildAuth();
    const email = `magic-restore-${crypto.randomUUID()}@together.dev`;
    const { userId } = await authPort.ensureUser(email);
    await authPort.requestMagicLink({
      email, callbackURL: 'http://studio.localhost:48730/', tenantName: 'Studio',
      language: 'en', baseUrl: 'http://studio.localhost:48730',
    });
    const link = await magicLinks.findByEmail(normalizeEmail(email));
    const verifyLink = () => auth.handler(new Request(link?.url ?? ''));
    const sessionCount = async () => (await db.select().from(session).where(eq(session.userId, userId))).length;
    await db.execute(sql`CREATE FUNCTION reject_magic_restore() RETURNS trigger AS $$ BEGIN IF NEW.email LIKE 'magic-restore-%' AND NOT OLD.email_verified AND NEW.email_verified THEN RAISE EXCEPTION 'Test lock timeout'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await db.execute(sql`CREATE TRIGGER reject_magic_restore BEFORE UPDATE ON "user" FOR EACH ROW EXECUTE FUNCTION reject_magic_restore()`);
    try {
      const failed = await verifyLink();
      expect(failed.status).toBe(500);
      expect(failed.headers.get('set-auth-token')).toBeNull();
    } finally {
      await db.execute(sql`DROP TRIGGER reject_magic_restore ON "user"`);
      await db.execute(sql`DROP FUNCTION reject_magic_restore()`);
    }
    expect(await sessionCount()).toBe(0);

    const signedIn = await verifyLink();
    expect(signedIn.status).toBe(302);
    expect(await authPort.getAuthenticatedUser(new Headers({
      authorization: `Bearer ${signedIn.headers.get('set-auth-token') ?? ''}`,
    }))).toMatchObject({ email, emailVerified: true });

    const reused = await verifyLink();
    expect(reused.headers.get('location')).toContain('error=INVALID_TOKEN');
    expect(reused.headers.get('set-auth-token')).toBeNull();
    expect(await sessionCount()).toBe(1);
  });

  it.each(SESSION_DEFAULTS)('rejects a password sign-in whose credential is removed while the session check waits, with %s as the session default', async (sessionDefault) => {
    const email = `credential-removed-${crypto.randomUUID()}@example.test`;
    expect((await signUp(buildAuth().auth, email)).status).toBe(200);
    const [signedUp] = await database.db.select({ id: user.id }).from(user).where(eq(user.email, email));
    if (signedUp === undefined) throw new Error('Expected the signed-up user');
    const response = await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault,
      hold: async (tx) => {
        await tx.select({ id: user.id }).from(user).where(eq(user.id, signedUp.id)).for('no key update');
        await tx.delete(account).where(eq(account.userId, signedUp.id));
      },
      take: (db) => buildAuth({ db }).auth.handler(new Request('http://studio.localhost:48730/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
        },
        body: JSON.stringify({ email, password: SIGN_UP_PASSWORD }),
      })),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('set-auth-token')).toBeNull();
  });

  it.each(SESSION_DEFAULTS.flatMap((sessionDefault) => [
    { accountChange: 'moves to another address', sessionDefault },
    { accountChange: 'is deleted', sessionDefault },
  ]))('refuses and consumes a magic link whose account $accountChange while the mailbox proof waits, with $sessionDefault as the session default', async ({ accountChange, sessionDefault }) => {
    const email = `magic-moved-${crypto.randomUUID()}@example.test`;
    const { authPort, magicLinks } = buildAuth();
    const { userId } = await authPort.ensureUser(email);
    await database.db.update(user).set({ emailVerified: true }).where(eq(user.id, userId));
    await authPort.requestMagicLink({
      email, callbackURL: 'http://studio.localhost:48730/', tenantName: 'Studio',
      language: 'en', baseUrl: 'http://studio.localhost:48730',
    });
    const link = await magicLinks.findByEmail(normalizeEmail(email));
    const response = await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault,
      hold: async (tx) => {
        await tx.delete(session).where(eq(session.userId, userId));
        if (accountChange === 'is deleted') await tx.delete(user).where(eq(user.id, userId));
        else await tx.update(user).set({ email: `new-${email}` }).where(eq(user.id, userId));
      },
      take: (db) => buildAuth({ db }).auth.handler(new Request(link?.url ?? '', {
        headers: { 'x-forwarded-for': `198.51.100.${signUpIpSuffix++}` },
      })),
    });
    const token = new URL(link?.url ?? '').searchParams.get('token') ?? '';
    expect(await database.db.select().from(verification).where(eq(verification.identifier, `magic-link:${token}`))).toEqual([]);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('http://studio.localhost:48730/?error=INVALID_TOKEN');
    expect(response.headers.get('set-auth-token')).toBeNull();
    expect(await database.db.select().from(session).where(eq(session.userId, userId))).toEqual([]);
  });

  it.each(SESSION_DEFAULTS)('keeps a magic link usable when the mailbox proof cannot lock the account, with %s as the session default', async (sessionDefault) => {
    const email = `magic-lock-timeout-${crypto.randomUUID()}@example.test`;
    const { authPort, magicLinks } = buildAuth();
    const { userId } = await authPort.ensureUser(email);
    await authPort.requestMagicLink({
      email, callbackURL: 'http://studio.localhost:48730/', tenantName: 'Studio',
      language: 'en', baseUrl: 'http://studio.localhost:48730',
    });
    const link = await magicLinks.findByEmail(normalizeEmail(email));
    const impatient = new pg.Pool({
      connectionString: database.url,
      options: `-c default_transaction_isolation=${sessionDefault.replace(' ', '\\ ')} -c lock_timeout=100`,
    });
    try {
      const { auth } = buildAuth({ db: drizzle(impatient, { schema }) });
      const verifyLink = () => auth.handler(new Request(link?.url ?? '', {
        headers: { 'x-forwarded-for': `198.51.100.${signUpIpSuffix++}` },
      }));
      const failed = await database.db.transaction(async (tx) => {
        await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update');
        return verifyLink();
      });
      expect(failed.status).toBe(500);
      expect(await database.db.select().from(session).where(eq(session.userId, userId))).toEqual([]);

      const signedIn = await verifyLink();
      expect(signedIn.status).toBe(302);
      expect(signedIn.headers.get('location')).toBe('http://studio.localhost:48730/');
      expect(await database.db.select().from(session).where(eq(session.userId, userId))).toHaveLength(1);
    } finally {
      await impatient.end();
    }
  });

  it('rejects a magic-link session whose account moves to another address after the mailbox proof', async () => {
    const email = `magic-session-moved-${crypto.randomUUID()}@example.test`;
    const { auth, authPort, magicLinks } = buildAuth();
    const { userId } = await authPort.ensureUser(email);
    await database.db.update(user).set({ emailVerified: true }).where(eq(user.id, userId));
    await authPort.requestMagicLink({
      email, callbackURL: 'http://studio.localhost:48730/', tenantName: 'Studio',
      language: 'en', baseUrl: 'http://studio.localhost:48730',
    });
    const link = await magicLinks.findByEmail(normalizeEmail(email));
    const { internalAdapter } = await auth.$context;
    const createSession = internalAdapter.createSession;
    const sessionSpy = vi.spyOn(internalAdapter, 'createSession').mockImplementationOnce(async (...input) => {
      await database.db.transaction(async (tx) => {
        await tx.update(user).set({ email: `new-${email}` }).where(eq(user.id, userId));
        await tx.delete(session).where(eq(session.userId, userId));
      });
      return createSession(...input);
    });
    try {
      const response = await auth.handler(new Request(link?.url ?? '', {
        headers: { 'x-forwarded-for': `198.51.100.${signUpIpSuffix++}` },
      }));
      expect(sessionSpy).toHaveBeenCalledTimes(1);
      expect(await database.db.select().from(session).where(eq(session.userId, userId))).toEqual([]);
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('http://studio.localhost:48730/?error=INVALID_TOKEN');
      expect(response.headers.get('set-auth-token')).toBeNull();
      expect(response.headers.getSetCookie().findLast((cookie) => cookie.includes('session_token='))).toContain('Max-Age=0');
    } finally {
      sessionSpy.mockRestore();
    }
  });

  it('rejects a password sign-in that finishes after magic-link sign-in revokes its credential', async () => {
    const { auth, authPort, magicLinks } = buildAuth();
    const email = `verification-overlap-${crypto.randomUUID()}@together.dev`;
    expect((await signUp(auth, email)).status).toBe(200);
    await authPort.requestMagicLink({
      email, callbackURL: 'http://studio.localhost:48730/', tenantName: 'Studio',
      language: 'en', baseUrl: 'http://studio.localhost:48730',
    });
    const link = await magicLinks.findByEmail(normalizeEmail(email));
    const verificationUrl = link?.url ?? '';
    const { password } = await auth.$context;
    const verifyPassword = password.verify;
    let releasePassword: () => void = () => undefined;
    let passwordVerified: () => void = () => undefined;
    const passwordReleased = new Promise<void>((resolve) => { releasePassword = resolve; });
    const passwordChecked = new Promise<void>((resolve) => { passwordVerified = resolve; });
    const verificationSpy = vi.spyOn(password, 'verify').mockImplementation(async (input) => {
      const valid = await verifyPassword(input);
      passwordVerified();
      await passwordReleased;
      return valid;
    });
    const pendingSignIn = auth.handler(new Request('http://studio.localhost:48730/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://studio.localhost:48730',
        'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
      },
      body: JSON.stringify({ email, password: SIGN_UP_PASSWORD }),
    }));
    try {
      await passwordChecked;
      const verified = await auth.handler(new Request(verificationUrl));
      expect(verified.status).toBe(302);
      expect(await authPort.getAuthenticatedUser(new Headers({
        authorization: `Bearer ${verified.headers.get('set-auth-token') ?? ''}`,
      }))).toMatchObject({ email, emailVerified: true });
      releasePassword();
      const delayedSignIn = await pendingSignIn;
      expect(delayedSignIn.status).toBe(401);
      expect(delayedSignIn.headers.get('set-auth-token')).toBeNull();
    } finally {
      releasePassword();
      try {
        await pendingSignIn;
      } finally {
        verificationSpy.mockRestore();
      }
    }
  });

  it('rejects a sign-up session created after magic-link sign-in revokes its credential', async () => {
    const { auth, authPort, magicLinks } = buildAuth();
    const email = `signup-verification-overlap-${crypto.randomUUID()}@together.dev`;
    const { internalAdapter } = await auth.$context;
    const createSession = internalAdapter.createSession;
    let releaseSignUp: () => void = () => undefined;
    let signUpReady: () => void = () => undefined;
    const signUpReleased = new Promise<void>((resolve) => { releaseSignUp = resolve; });
    const signUpPaused = new Promise<void>((resolve) => { signUpReady = resolve; });
    const sessionSpy = vi.spyOn(internalAdapter, 'createSession').mockImplementationOnce(async (...input) => {
      signUpReady();
      await signUpReleased;
      return createSession(...input);
    });
    const pendingSignUp = signUp(auth, email);
    try {
      await signUpPaused;
      await authPort.requestMagicLink({
        email, callbackURL: 'http://studio.localhost:48730/', tenantName: 'Studio',
        language: 'en', baseUrl: 'http://studio.localhost:48730',
      });
      const link = await magicLinks.findByEmail(normalizeEmail(email));
      const verificationUrl = link?.url ?? '';
      const verified = await auth.handler(new Request(verificationUrl));
      expect(verified.status).toBe(302);
      const mailboxOwnerHeaders = new Headers({
        authorization: `Bearer ${verified.headers.get('set-auth-token') ?? ''}`,
      });
      expect(await authPort.getAuthenticatedUser(mailboxOwnerHeaders))
        .toMatchObject({ email, emailVerified: true });
      releaseSignUp();
      const delayedSignUp = await pendingSignUp;
      expect(delayedSignUp.status).toBe(401);
      expect(delayedSignUp.headers.get('set-auth-token')).toBeNull();
      expect(await authPort.getAuthenticatedUser(mailboxOwnerHeaders))
        .toMatchObject({ email, emailVerified: true });
    } finally {
      releaseSignUp();
      try {
        await pendingSignUp;
      } finally {
        sessionSpy.mockRestore();
      }
    }
  });

  it.each(['current', 'absent', 'wrong-user', 'ambiguous'] as const)('records password sign-in independently of proof (%s binding)', async (mode) => {
    const recordSignIn = vi.fn<NonNullable<Parameters<typeof createAuth>[1]['recordSignIn']>>(async () => undefined);
    const activateTeamInvitation = vi.fn(async () => { throw new Error('Tenant resolution unavailable'); });
    const warning = vi.fn();
    let createAnotherSession: ((userId: string) => Promise<unknown>) | undefined;
    const captureSignInBinding = vi.fn(async (_request: Request, userId: string) => {
      await createAnotherSession?.(userId);
      if (mode === 'absent') return null;
      return Object.freeze({
        tenantId: 'fixture', memberId: 'member', userId: mode === 'wrong-user' ? 'other-user' : userId,
        accountIncarnation: await currentAccountIncarnation(userId), membershipIncarnation: 'membership',
      });
    });
    const { auth, authPort, db } = buildAuth({ captureSignInBinding, recordSignIn, activateTeamInvitation, logger: { warn: warning } });
    const email = `activation-password-${crypto.randomUUID()}@together.dev`;
    expect((await signUp(auth, email)).status).toBe(200);
    await vi.waitFor(() => { expect(recordSignIn).toHaveBeenCalledTimes(1); });
    recordSignIn.mockClear();
    expect(activateTeamInvitation).not.toHaveBeenCalled();
    await db.update(user).set({ emailVerified: true }).where(eq(user.email, email));
    captureSignInBinding.mockClear();
    const { internalAdapter } = await auth.$context;
    if (mode === 'ambiguous') createAnotherSession = (userId) => internalAdapter.createSession(userId);

    const signInRequest = new Request('http://studio.localhost:48730/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://studio.localhost:48730',
        'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
      },
      body: JSON.stringify({ email, password: SIGN_UP_PASSWORD }),
    });
    const signedIn = await auth.handler(signInRequest);

    expect(signedIn.status).toBe(200);
    expect(await signedIn.clone().text()).not.toContain(await currentAccountIncarnation((await internalAdapter.findUserByEmail(email))?.user.id ?? ''));
    const authenticated = await authPort.getAuthenticatedUser(new Headers({
      authorization: `Bearer ${signedIn.headers.get('set-auth-token') ?? ''}`,
    }));
    expect(authenticated).toMatchObject({ email, emailVerified: true });
    expect(activateTeamInvitation).not.toHaveBeenCalled();
    await vi.waitFor(() => { expect(recordSignIn).toHaveBeenCalledTimes(1); });
    const event = recordSignIn.mock.calls[0]?.[0];
    expect(event?.request).toBe(signInRequest);
    expect(event?.sessionId).toBe(authenticated?.sessionId);
    expect(captureSignInBinding).toHaveBeenCalledExactlyOnceWith(signInRequest, authenticated?.userId);
    if (mode === 'current') {
      expect(event?.proof?.sessionId).toBe(authenticated?.sessionId);
      expect(event?.proof?.binding).toBe(await captureSignInBinding.mock.results[0]?.value);
    } else {
      expect(event?.proof).toBeUndefined();
    }
    if (mode === 'ambiguous') {
      expect(await internalAdapter.listSessions(authenticated?.userId ?? '')).toHaveLength(3);
    }
    expect(warning).not.toHaveBeenCalled();
  });

  it('contains sign-in event recorder failures after creating a session', async () => {
    const warning = vi.fn();
    const recordSignIn = vi.fn(async () => {
      throw new Error('member-events unavailable for ada@example.test');
    });
    const { auth } = buildAuth({ logger: { warn: warning }, recordSignIn });
    const email = `contained-recorder-${Date.now()}@together.dev`;
    const password = passwordFixture('password-1234');
    const signedUp = await signUp(auth, email, { password });
    expect(signedUp.status).toBe(200);
    await vi.waitFor(() => {
      expect(warning).toHaveBeenCalledWith('[auth] tenant-sign-in-events reason=record_sign_in_failed');
    });
    warning.mockClear();
    recordSignIn.mockClear();

    const signedIn = await auth.handler(
      new Request('http://studio.localhost:48730/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          host: 'studio.localhost:48730',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
        },
        body: JSON.stringify({ email, password }),
      }),
    );

    expect(signedIn.status).toBe(200);
    expect(signedIn.headers.get('set-auth-token')).not.toBeNull();
    await vi.waitFor(() => {
      expect(recordSignIn).toHaveBeenCalledTimes(1);
      expect(warning).toHaveBeenCalledWith('[auth] tenant-sign-in-events reason=record_sign_in_failed');
    });
  });

  it.each(['totp', 'backup-code'])('activates only magic-link invitations after %s proof and redeems each backup code once', async (proof) => {
    const recordSignIn = vi.fn<NonNullable<Parameters<typeof createAuth>[1]['recordSignIn']>>(async () => undefined);
    const captureSignInBinding = vi.fn(async (_request: Request, userId: string) => Object.freeze({
      tenantId: 'fixture', memberId: 'member', userId, accountIncarnation: await currentAccountIncarnation(userId), membershipIncarnation: 'membership',
    }));
    const activateTeamInvitation = vi.fn(async () => undefined);
    const { auth, db } = buildAuth({ captureSignInBinding, recordSignIn, activateTeamInvitation });
    const email = `two-factor-${Date.now()}@together.dev`;
    const password = passwordFixture('password-1234');
    const signedUp = await signUp(auth, email, { password });
    const token = signedUp.headers.get('set-auth-token') ?? '';
    await db.update(user).set({ emailVerified: true }).where(eq(user.email, email));
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) => auth.handler(
      new Request(`http://studio.localhost:48730/api/auth${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    );

    const enabled = await post('/two-factor/enable', { password }, {
      authorization: `Bearer ${token}`,
    });
    const enrollment = z.object({
      totpURI: z.string(),
      backupCodes: z.array(z.string()).min(1),
    }).parse(await enabled.json());
    const secret = new URL(enrollment.totpURI).searchParams.get('secret') ?? '';
    await vi.waitFor(() => { expect(recordSignIn).toHaveBeenCalledTimes(1); });
    recordSignIn.mockClear();
    captureSignInBinding.mockClear();
    const verifiedEnrollment = await post('/two-factor/verify-totp', {
      code: totpCode(secret),
    }, { authorization: `Bearer ${token}` });
    expect(verifiedEnrollment.status).toBe(200);
    const replacementToken = verifiedEnrollment.headers.get('set-auth-token');
    expect(replacementToken).not.toBeNull();
    expect(replacementToken).not.toBe(token);
    await vi.waitFor(() => { expect(recordSignIn).toHaveBeenCalledTimes(1); });
    expect(recordSignIn.mock.calls[0]?.[0].proof).toBeUndefined();
    expect(captureSignInBinding).not.toHaveBeenCalled();
    expect(activateTeamInvitation).not.toHaveBeenCalled();

    recordSignIn.mockClear();
    captureSignInBinding.mockClear();
    const challenged = await post('/sign-in/email', { email, password });
    expect(challenged.status).toBe(200);
    expect(await challenged.json()).toMatchObject({ twoFactorRedirect: true });
    expect(recordSignIn).not.toHaveBeenCalled();
    expect(captureSignInBinding).toHaveBeenCalledTimes(1);
    const provisionalBinding = await captureSignInBinding.mock.results[0]?.value;
    const provisionalToken = challenged.headers.get('set-auth-token') ?? '';
    expect(await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${provisionalToken}` }),
    })).toBeNull();
    const challengeCookie = challenged.headers.getSetCookie()
      .find((entry) => entry.startsWith('better-auth.two_factor='))
      ?.split(';')[0] ?? '';
    expect(challengeCookie).not.toBe('');
    expect(challenged.headers.getSetCookie().some((entry) =>
      entry.startsWith('better-auth.session_token=') && entry.includes('Max-Age=0'))).toBe(true);

    const backupCode = enrollment.backupCodes[0] ?? '';
    const completed = await post('/two-factor/verify-backup-code', {
      code: backupCode,
      trustDevice: true,
    }, {
      cookie: challengeCookie,
    });
    expect(completed.status).toBe(200);
    expect(activateTeamInvitation).not.toHaveBeenCalled();
    expect(recordSignIn).toHaveBeenCalledTimes(1);
    expect(captureSignInBinding).toHaveBeenCalledTimes(2);
    const event = recordSignIn.mock.calls[0]?.[0];
    expect(event?.proof?.binding).toBe(await captureSignInBinding.mock.results[1]?.value);
    expect(event?.proof?.binding).not.toBe(provisionalBinding);
    expect(event?.proof?.sessionId).toBe(event?.sessionId);
    expect(completed.headers.get('set-auth-token')).not.toBeNull();
    const completedCookies = completed.headers.getSetCookie();
    const completedSessionCookie = completedCookies
      .find((entry) => entry.startsWith('better-auth.session_token='))
      ?.split(';')[0] ?? '';
    const trustDeviceCookie = completedCookies
      .find((entry) => entry.includes('.trust_device='))
      ?.split(';')[0] ?? '';
    expect(completedCookies.some((entry) => entry.includes('.passkey_sensitive='))).toBe(false);
    expect(trustDeviceCookie).not.toBe('');
    const passkeyOptions = await auth.handler(new Request(
      'http://studio.localhost:48730/api/auth/passkey/generate-register-options',
      {
        headers: {
          origin: 'http://studio.localhost:48730',
          cookie: completedSessionCookie,
        },
      },
    ));
    expect(passkeyOptions.status).toBe(403);

    const challengedAgain = await post('/sign-in/email', { email, password }, {
      cookie: trustDeviceCookie,
    });
    expect(await challengedAgain.clone().json()).toMatchObject({ twoFactorRedirect: true });
    const nextChallengeCookie = challengedAgain.headers.getSetCookie()
      .find((entry) => entry.startsWith('better-auth.two_factor='))
      ?.split(';')[0] ?? '';
    const replayed = await post('/two-factor/verify-backup-code', { code: backupCode }, {
      cookie: nextChallengeCookie,
    });
    expect(replayed.status).toBe(401);
    const invalidTotp = await post('/two-factor/verify-totp', { code: 'not-a-code' }, {
      cookie: nextChallengeCookie,
    });
    expect(invalidTotp.status).toBeGreaterThanOrEqual(400);

    auth.setMagicLinkDeliveryContext(email, {
      language: 'en',
      mode: 'capture',
      baseUrl: 'http://studio.localhost:48730',
    });
    await post('/sign-in/magic-link', {
      email,
      callbackURL: 'http://studio.localhost:48730/my',
    });
    const captured = auth.consumeCapturedMagicLink(email);
    const magicResponse = await auth.handler(new Request(captured?.url ?? '', { redirect: 'manual' }));
    expect(magicResponse.status).toBe(302);
    expect(magicResponse.headers.get('location')).toBe(
      'http://studio.localhost:48730/login?twoFactor=required',
    );
    const magicChallengeCookie = magicResponse.headers.getSetCookie()
      .find((entry) => entry.startsWith('better-auth.two_factor='))
      ?.split(';')[0] ?? '';
    expect(magicChallengeCookie).not.toBe('');
    expect(activateTeamInvitation).not.toHaveBeenCalled();
    const invalidMagicProof = await post('/two-factor/verify-totp', { code: 'not-a-code' }, {
      cookie: magicChallengeCookie,
    });
    expect(invalidMagicProof.status).toBeGreaterThanOrEqual(400);
    expect(activateTeamInvitation).not.toHaveBeenCalled();
    const magicCompleted = await post(`/two-factor/verify-${proof}`, {
      code: proof === 'totp' ? totpCode(secret) : enrollment.backupCodes[1],
    }, { cookie: magicChallengeCookie });
    expect(magicCompleted.status).toBe(200);
    expect(magicCompleted.headers.get('set-auth-token')).not.toBeNull();
    expect(activateTeamInvitation).toHaveBeenCalledTimes(1);
    const passwordCompleted = await post('/two-factor/verify-backup-code', {
      code: enrollment.backupCodes[2],
    }, { cookie: nextChallengeCookie });
    expect(passwordCompleted.status).toBe(200);
    expect(activateTeamInvitation).toHaveBeenCalledTimes(1);

    const factorSessionToken = passwordCompleted.headers.get('set-auth-token');
    const headers = { authorization: `Bearer ${factorSessionToken ?? ''}` };
    await vi.waitFor(() => { expect(recordSignIn).toHaveBeenCalledTimes(3); });
    recordSignIn.mockClear();
    captureSignInBinding.mockClear();
    const disabled = await post('/two-factor/disable', { password }, headers);
    expect(disabled.status).toBe(200);
    const rotatedToken = disabled.headers.get('set-auth-token');
    expect(rotatedToken).not.toBeNull();
    expect(rotatedToken).not.toBe(factorSessionToken);
    const rotatedHeaders = new Headers({ authorization: `Bearer ${rotatedToken ?? ''}` });
    const rotated = await auth.api.getSession({ headers: rotatedHeaders });
    expect(rotated).not.toBeNull();
    const updated = await db.update(session).set({ expiresAt: new Date(Date.now() + 60 * 60 * 1000) })
      .where(eq(session.id, rotated?.session.id ?? '')).returning({ id: session.id });
    expect(updated).toEqual([{ id: rotated?.session.id }]);
    const refreshed = await auth.api.getSession({ headers: rotatedHeaders });
    expect(refreshed?.session.id).toBe(rotated?.session.id);
    expect(refreshed?.session.expiresAt.getTime()).toBeGreaterThan(Date.now() + 24 * 60 * 60 * 1000);
    expect(captureSignInBinding).not.toHaveBeenCalled();
    expect(recordSignIn).not.toHaveBeenCalled();
    expect(activateTeamInvitation).toHaveBeenCalledTimes(1);
  });

  it('issues and accepts the prefixed challenge cookie used by HTTPS deployments', async () => {
    const { auth } = buildAuth({ secureCookies: true });
    const email = `secure-two-factor-${Date.now()}@together.dev`;
    const password = passwordFixture('password-1234');
    const signedUp = await signUp(auth, email, { password });
    const token = signedUp.headers.get('set-auth-token') ?? '';
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) => auth.handler(
      new Request(`http://studio.localhost:48730/api/auth${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    );

    const enabled = await post('/two-factor/enable', { password }, {
      authorization: `Bearer ${token}`,
    });
    const enrollment = z.object({
      totpURI: z.string(),
      backupCodes: z.array(z.string()).min(1),
    }).parse(await enabled.json());
    const secret = new URL(enrollment.totpURI).searchParams.get('secret') ?? '';
    expect((await post('/two-factor/verify-totp', {
      code: totpCode(secret),
    }, { authorization: `Bearer ${token}` })).status).toBe(200);

    const challenged = await post('/sign-in/email', { email, password });
    const challengeCookie = challenged.headers.getSetCookie()
      .find((entry) => entry.startsWith('__Secure-better-auth.two_factor='))
      ?.split(';')[0] ?? '';
    expect(await challenged.json()).toMatchObject({ twoFactorRedirect: true });
    expect(challengeCookie).not.toBe('');

    const completed = await post('/two-factor/verify-backup-code', {
      code: enrollment.backupCodes[0] ?? '',
    }, { cookie: challengeCookie });
    expect(completed.status).toBe(200);
    expect(completed.headers.get('set-auth-token')).not.toBeNull();
  });

  it.each(['/callback/google', '/passkey/verify-authentication', '/sign-in/social', '/one-tap/callback'])(
    'extends the two-factor after hook to %s when the route supplies a new session',
    async (path) => {
      const { auth } = buildAuth();
      const email = `additional-two-factor-${path.replaceAll('/', '-')}-${Date.now()}@together.dev`;
      const password = passwordFixture('password-1234');
      const signedUp = await signUp(auth, email, { password });
      const token = signedUp.headers.get('set-auth-token') ?? '';
      const post = (endpointPath: string, body: unknown) => auth.handler(
        new Request(`http://studio.localhost:48730/api/auth${endpointPath}`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            origin: 'http://studio.localhost:48730',
            'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
          },
          body: JSON.stringify(body),
        }),
      );
      const enabled = await post('/two-factor/enable', { password });
      const enrollment = z.object({ totpURI: z.string() }).parse(await enabled.json());
      const secret = new URL(enrollment.totpURI).searchParams.get('secret') ?? '';
      expect((await post('/two-factor/verify-totp', { code: totpCode(secret) })).status).toBe(200);

      const context = await auth.$context;
      const found = await context.internalAdapter.findUserByEmail(email);
      if (found === null) throw new Error('Two-factor test user was not found');
      const session = await context.internalAdapter.createSession(found.user.id);
      if (session === null) throw new Error('Two-factor test session was not created');
      const plugin: unknown = context.options.plugins?.find(
        (candidate) => candidate.id === 'two-factor',
      );
      const hooks = typeof plugin === 'object' && plugin !== null
        ? Reflect.get(plugin, 'hooks')
        : undefined;
      const after = typeof hooks === 'object' && hooks !== null
        ? Reflect.get(hooks, 'after')
        : undefined;
      const hook = z.object({
        matcher: z.function()
          .args(z.object({ path: z.string().optional() }))
          .returns(z.boolean()),
        handler: z.function().args(z.unknown()).returns(z.promise(z.unknown())),
      }).parse(Array.isArray(after) ? after[0] : undefined);
      let pendingSession: unknown = { session, user: found.user };

      expect(hook.matcher({ path })).toBe(true);
      const challenged = z.object({
        headers: z.instanceof(Headers),
        response: z.unknown(),
      }).parse(await hook.handler({
        path,
        headers: new Headers({ origin: 'http://studio.localhost:48730' }),
        context: {
          ...context,
          newSession: pendingSession,
          setNewSession: (value: unknown) => { pendingSession = value; },
        },
        returnHeaders: true,
      }));

      expect(challenged.response).toMatchObject({ twoFactorRedirect: true });
      expect(challenged.headers.getSetCookie().some((entry) =>
        entry.startsWith('better-auth.two_factor='))).toBe(true);
      expect(pendingSession).toBeNull();
      expect(await auth.api.getSession({
        headers: new Headers({ authorization: `Bearer ${session.token}` }),
      })).toBeNull();
    },
  );

  it('requires a fresh user-bound password proof before passkey registration', async () => {
    const { auth } = buildAuth();
    const email = `passkey-proof-${Date.now()}@together.dev`;
    const password = passwordFixture('password-1234');
    const signedUp = await signUp(auth, email, { password });
    const sessionCookie = signedUp.headers.getSetCookie()
      .find((entry) => entry.startsWith('better-auth.session_token='))
      ?.split(';')[0] ?? '';
    const registrationOptions = (proofCookie = '') => auth.handler(
      new Request(
        'http://studio.localhost:48730/api/auth/passkey/generate-register-options',
        {
          headers: {
            origin: 'http://studio.localhost:48730',
            cookie: [sessionCookie, proofCookie].filter(Boolean).join('; '),
          },
        },
      ),
    );

    expect((await registrationOptions()).status).toBe(403);
    const rejected = await auth.handler(new Request(
      'http://studio.localhost:48730/api/auth/verify-password',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          cookie: sessionCookie,
        },
        body: JSON.stringify({ password: 'wrong-password' }),
      },
    ));
    expect(rejected.status).toBe(400);
    expect(rejected.headers.getSetCookie().some((entry) =>
      entry.includes('.passkey_sensitive='))).toBe(false);

    const verified = await auth.handler(new Request(
      'http://studio.localhost:48730/api/auth/verify-password',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          cookie: sessionCookie,
        },
        body: JSON.stringify({ password }),
      },
    ));
    const proofCookie = verified.headers.getSetCookie()
      .find((entry) => entry.includes('.passkey_sensitive='))
      ?.split(';')[0] ?? '';
    const proofSetCookie = verified.headers.getSetCookie()
      .find((entry) => entry.includes('.passkey_sensitive=')) ?? '';
    expect(proofCookie).not.toBe('');
    expect(proofSetCookie).toContain(
      `Max-Age=${String(PASSKEY_SENSITIVE_PROOF_MAX_AGE_SECONDS)}`,
    );
    expect((await registrationOptions(proofCookie)).status).toBe(200);
  });
});

const authBaseUrl = 'http://localhost:48730';

const longStandingDomainAddedAt = '2000-01-01T00:00:00.000Z';

const accountDomainLookup = (options: {
  customAccountHosts?: string[];
  customAccountDomains?: Map<string, string>;
  customAccountDomainAddedAt?(host: string): Promise<string | null>;
}) => {
  const { customAccountHosts, customAccountDomains, customAccountDomainAddedAt } = options;
  if (customAccountDomainAddedAt !== undefined) return customAccountDomainAddedAt;
  if (customAccountDomains !== undefined) return async (host: string) => customAccountDomains.get(host) ?? null;
  if (customAccountHosts === undefined) return undefined;
  return async (host: string) => customAccountHosts.includes(host) ? longStandingDomainAddedAt : null;
};

const buildAuth = (options: {
  db?: Db;
  consentRequired?: boolean;
  recordedEmails?: string[];
  secureCookies?: boolean;
  trackRecentAuthentication?: boolean;
  baseUrl?: string;
  baseDomain?: string;
  singleTenantMode?: boolean;
  verifiedCustomHosts?: string[];
  customAccountHosts?: string[];
  customAccountDomains?: Map<string, string>;
  customAccountDomainAddedAt?(host: string): Promise<string | null>;
  trustedOrigins?: Parameters<typeof createAuth>[1]['trustedOrigins'];
  captureSignInBinding?: Parameters<typeof createAuth>[1]['captureSignInBinding'];
  recordSignIn?: Parameters<typeof createAuth>[1]['recordSignIn'];
  activateTeamInvitation?(input: { request: Request; userId: string; email: string; occurredAt: string }): Promise<void>;
  platformTransportFails?: boolean;
  platformSendBlocker?: Promise<void>;
  keepAlive?(task: Promise<unknown>): void;
  importGoogleAvatar?(input: { userId: string; sourceUrl: string }): Promise<void>;
  logger?: { warn(message: string): void };
} = {}) => {
  const db = options.db ?? database.db;
  const emailOutbox = createEmailOutboxRepository(db);
  const clock = { nowIso: () => new Date().toISOString() };
  const flushEmails = () =>
    dispatchEmailBatch({
      emailOutbox,
      events: createEmailEventRepository(db),
      email: {
        send: async (message) => {
          const sent = await createDevEmailPort(db).send(message);
          return sent.ok ? ok({ ...sent.value, transport: 'platform' as const }) : sent;
        },
      },
      clock,
      logger: console,
      batchSize: 100,
      attemptsCap: 5,
      backoffBaseMs: 1000,
      backoffCapMs: 900000,
      ids: { nextId: () => crypto.randomUUID() },
      runs: new InMemorySchedulerRunRepository(),
      trigger: 'manual',
    });
  const consentRequired = options.consentRequired ?? false;
  const accountDomainAddedAt = accountDomainLookup(options);
  let platformSendAttempts = 0;
  const auth = createAuth(db, {
    secret: 'create-auth-test-secret-at-least-32-characters',
    baseUrl: options.baseUrl ?? authBaseUrl,
    baseDomain: options.baseDomain ?? 'localhost',
    singleTenantMode: options.singleTenantMode ?? false,
    trustedOrigins: options.trustedOrigins ??
      ['http://localhost:48730', 'http://studio.localhost:48730'],
    secureCookies: options.secureCookies ?? false,
    trackRecentAuthentication: options.trackRecentAuthentication ?? false,
    isVerifiedCustomHost: async (host) =>
      (options.verifiedCustomHosts ?? []).includes(host),
    ...(accountDomainAddedAt === undefined ? {} : { customAccountDomainAddedAt: accountDomainAddedAt }),
    exposeMagicLinks: true,
    emailOutbox,
    emailSender: {
      send: async (message) => {
        platformSendAttempts += 1;
        await options.platformSendBlocker;
        if (options.platformTransportFails === true) {
          return err(unavailable('Platform transport is throttling'));
        }
        const sent = await createDevEmailPort(db).send(message);
        return sent.ok ? ok({ ...sent.value, transport: 'platform' as const }) : sent;
      },
    },
    authSendLog: createPlatformAuthSendLog(db),
    ids: { nextId: () => crypto.randomUUID() },
    clock,
    dispatchEmail: () => undefined,
    ...(options.keepAlive === undefined ? {} : { keepAlive: options.keepAlive }),
    defaultTenantName: 'Together',
    google: null,
    ...(options.captureSignInBinding === undefined ? {} : { captureSignInBinding: options.captureSignInBinding }),
    ...(options.recordSignIn === undefined ? {} : { recordSignIn: options.recordSignIn }),
    ...(options.activateTeamInvitation === undefined ? {} : { activateTeamInvitation: options.activateTeamInvitation }),
    ...(options.importGoogleAvatar === undefined ? {} : { importGoogleAvatar: options.importGoogleAvatar }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    validateSignUpConsent: async ({ accepted }) =>
      consentRequired && accepted !== true
        ? err(validation('Accepting the terms and privacy policy is required'))
        : ok({ required: consentRequired }),
    recordSignUpConsent: async ({ email }) => {
      if (!consentRequired) return ok({ recorded: false });
      options.recordedEmails?.push(email);
      return ok({ recorded: true });
    },
  });
  return {
    auth,
    authPort: createAuthPort(auth),
    db,
    emailOutbox,
    magicLinks: createDevMagicLinkReader(db),
    emails: createDevEmailReader(db),
    flushEmails,
    platformSendAttempts: () => platformSendAttempts,
  };
};

describe('recent authentication after-hooks during sign-in', () => {
  it.each([
    { factor: 'passkey', outcome: 'success', issues: true },
    { factor: 'passkey', outcome: 'failed', issues: false },
    { factor: 'passkey', outcome: 'malformed', issues: false },
    { factor: 'passkey', outcome: 'mismatched session', issues: false },
    { factor: 'totp', outcome: 'success', issues: true },
    { factor: 'totp', outcome: 'failed', issues: false },
    { factor: 'totp', outcome: 'malformed', issues: false },
    { factor: 'totp', outcome: 'mismatched user', issues: false },
  ])('$factor $outcome issues recent authentication: $issues', async ({ factor, outcome, issues }) => {
    const { auth } = buildAuth({ trackRecentAuthentication: true, secureCookies: true });
    const context = await auth.$context;
    const account = await context.internalAdapter.createUser({
      name: 'Example account', email: `${crypto.randomUUID()}@example.test`, emailVerified: true,
    }, { method: 'admin' });
    const session = await context.internalAdapter.createSession(account.id);
    if (session === null) throw new Error('Missing new sign-in session');
    const plugin: unknown = context.options.plugins?.find((candidate) => candidate.id === 'sensitive-passkey-management');
    const hooks = typeof plugin === 'object' && plugin !== null ? Reflect.get(plugin, 'hooks') : undefined;
    const after = typeof hooks === 'object' && hooks !== null ? Reflect.get(hooks, 'after') : undefined;
    const hook = z.object({
      matcher: z.function().args(z.object({ path: z.string() })).returns(z.boolean()),
      handler: z.function().args(z.unknown()).returns(z.promise(z.unknown())),
    }).parse(Array.isArray(after) ? after[1] : undefined);
    const path = factor === 'passkey' ? '/passkey/verify-authentication' : '/two-factor/verify-totp';
    const success = factor === 'passkey' ? { session: { id: session.id } } : { token: session.token, user: { id: account.id } };
    const returned = outcome === 'success' ? success
      : outcome === 'failed' ? { error: 'verification_failed' }
        : outcome === 'mismatched session' ? { session: { id: 'other-session' } }
          : outcome === 'mismatched user' ? { token: session.token, user: { id: 'other-user' } }
            : factor === 'passkey' ? { session: { id: 42 } } : { token: '', user: { id: account.id } };
    expect(hook.matcher({ path })).toBe(true);
    const result = z.object({ headers: z.instanceof(Headers) }).parse(await hook.handler({
      path,
      headers: new Headers(),
      context: { ...context, session: null, newSession: { session, user: account }, returned },
      returnHeaders: true,
    }));
    const cookie = result.headers.getSetCookie().find((entry) => entry.startsWith('__Secure-better-auth.recent_authentication='));
    expect(cookie !== undefined).toBe(issues);
    if (cookie !== undefined) {
      expect(/; HttpOnly(?:;|$)/u.test(cookie)).toBe(true);
      expect(/; Secure(?:;|$)/u.test(cookie)).toBe(true);
      expect(/; SameSite=Lax(?:;|$)/iu.test(cookie)).toBe(true);
      expect(/;\s*Max-Age=900(?:;|$)/u.test(cookie)).toBe(true);
      const proof = cookie.split(';')[0]?.split('=')[1];
      expect(readSessionAuthentication({ id: session.id, createdAt: session.createdAt, twoFactorEnabled: true },
        proof === undefined ? undefined : decodeURIComponent(proof), context.secret, new Date().toISOString())).not.toBeNull();
    }
  });
});

describe('recent authentication evidence from real authentication flows', () => {
  const cookiesFrom = (...responses: Response[]) => responses.flatMap((response) => response.headers.getSetCookie())
    .map((entry) => entry.split(';')[0] ?? '').filter((entry) => !entry.endsWith('=')).join('; ');
  const recentProof = (response: Response) => response.headers.getSetCookie()
    .find((entry) => entry.startsWith('better-auth.recent_authentication='));

  it('refuses a sign-up session kept across email verification inside the freshness window', async () => {
    const { auth, emails, flushEmails } = buildAuth({ trackRecentAuthentication: true });
    const reader = createSessionAuthenticationReader(auth, { nowIso: () => new Date().toISOString() });
    const email = `recent-sign-up-${crypto.randomUUID()}@together.dev`;
    const signedUp = await signUp(auth, email);
    expect(signedUp.status).toBe(200);
    expect(recentProof(signedUp)).toBeUndefined();
    const signUpCookie = cookiesFrom(signedUp);
    await flushEmails();
    const verificationUrl = (await emails.findByRecipient(normalizeEmail(email)))?.text.match(/https?:\/\/\S+/)?.[0] ?? '';
    expect((await auth.handler(new Request(verificationUrl, { headers: { cookie: signUpCookie } }))).status).toBe(302);
    const signUpHeaders = new Headers({ cookie: signUpCookie });
    const kept = await auth.api.getSession({ headers: signUpHeaders });
    expect(kept?.user.emailVerified).toBe(true);
    expect(Date.now() - (kept?.session.createdAt.getTime() ?? 0)).toBeLessThan(SESSION_AUTHENTICATION_MAX_AGE_SECONDS * 1000);
    expect(await reader.read(signUpHeaders, kept?.session.id ?? '')).toBeNull();

    const signedIn = await auth.handler(new Request('http://studio.localhost:48730/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json', origin: 'http://studio.localhost:48730',
        'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
      },
      body: JSON.stringify({ email, password: SIGN_UP_PASSWORD }),
    }));
    expect(signedIn.status).toBe(200);
    expect(recentProof(signedIn)).toBeDefined();
    const signedInHeaders = new Headers({ cookie: cookiesFrom(signedIn) });
    const current = await auth.api.getSession({ headers: signedInHeaders });
    expect(await reader.read(signedInHeaders, current?.session.id ?? '')).toBe(current?.session.createdAt.toISOString());
    const borrowedProof = new Headers({ cookie: `${signUpCookie}; ${cookiesFrom(signedIn).split('; ').filter((entry) => entry.startsWith('better-auth.recent_authentication=')).join('')}` });
    expect(await reader.read(borrowedProof, kept?.session.id ?? '')).toBeNull();
  });

  it('writes no proof for a primary sign-in on an account with two-factor authentication', async () => {
    const { auth, db } = buildAuth({ trackRecentAuthentication: true });
    const email = `recent-two-factor-${crypto.randomUUID()}@together.dev`;
    const signedUp = await signUp(auth, email);
    const account = await auth.api.getSession({ headers: new Headers({ cookie: cookiesFrom(signedUp) }) });
    const userId = account?.user.id ?? '';
    await db.insert(twoFactor).values({
      id: crypto.randomUUID(), userId, secret: 'recent-two-factor-secret', backupCodes: 'recent-two-factor-backup-codes',
    });
    await db.update(user).set({ emailVerified: true, twoFactorEnabled: true }).where(eq(user.id, userId));

    const challenged = await auth.handler(new Request('http://studio.localhost:48730/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json', origin: 'http://studio.localhost:48730',
        'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
      },
      body: JSON.stringify({ email, password: SIGN_UP_PASSWORD }),
    }));

    expect(challenged.status).toBe(200);
    expect(await challenged.json()).toMatchObject({ twoFactorRedirect: true });
    expect(recentProof(challenged)).toBeUndefined();
  });

  it.each([
    { twoFactorEnabled: true, issues: false },
    { twoFactorEnabled: false, issues: true },
  ])('the primary sign-in hook issues a proof for two-factor $twoFactorEnabled: $issues', async ({ twoFactorEnabled, issues }) => {
    const { auth } = buildAuth({ trackRecentAuthentication: true });
    const context = await auth.$context;
    const account = await context.internalAdapter.createUser({
      name: 'Example account', email: `${crypto.randomUUID()}@example.test`, emailVerified: true, twoFactorEnabled,
    }, { method: 'admin' });
    const session = await context.internalAdapter.createSession(account.id);
    if (session === null) throw new Error('Missing new sign-in session');
    const plugin: unknown = context.options.plugins?.find((candidate) => candidate.id === 'sensitive-passkey-management');
    const hooks = typeof plugin === 'object' && plugin !== null ? Reflect.get(plugin, 'hooks') : undefined;
    const after = typeof hooks === 'object' && hooks !== null ? Reflect.get(hooks, 'after') : undefined;
    const hook = z.object({
      matcher: z.function().args(z.object({ path: z.string() })).returns(z.boolean()),
      handler: z.function().args(z.unknown()).returns(z.promise(z.unknown())),
    }).parse(Array.isArray(after) ? after[2] : undefined);
    expect(hook.matcher({ path: '/sign-in/email' })).toBe(true);

    const result = z.object({ headers: z.instanceof(Headers) }).parse(await hook.handler({
      path: '/sign-in/email',
      headers: new Headers(),
      context: { ...context, session: null, newSession: { session, user: { ...account, twoFactorEnabled } }, returned: { token: session.token } },
      returnHeaders: true,
    }));

    expect(result.headers.getSetCookie().some((entry) => entry.startsWith('better-auth.recent_authentication='))).toBe(issues);
  });

  it.each([
    ['/sign-in/email', 'password'], ['/magic-link/verify', 'magic_link'], ['/callback/:id', 'social'], ['/one-tap/callback', 'social'],
    ['/sign-up/email', null], ['/verify-email', null], ['/two-factor/verify-backup-code', null], ['/get-session', null],
  ] as const)('records %s as the qualifying factor %s', (path, factor) => {
    expect(primarySignInFactor(path)).toBe(factor);
  });
});

const googleIdToken = (picture: string): string =>
  `header.${Buffer.from(JSON.stringify({ picture })).toString('base64url')}.signature`;

describe('provider avatar hooks', () => {
  it('removes a raw provider image before creating the auth user', async () => {
    const { auth } = buildAuth();
    const { internalAdapter } = await auth.$context;
    const created = await internalAdapter.createUser({
      name: 'Provider User',
      email: `provider-image-${Date.now()}@together.dev`,
      emailVerified: true,
      image: 'https://images.example.org/profile.png',
    }, { method: 'admin' });

    expect(created.image).toBeNull();
  });

  it('passes Google pictures from account create and update hooks to the importer', async () => {
    const imported: Array<{ userId: string; sourceUrl: string }> = [];
    const { auth } = buildAuth({
      importGoogleAvatar: async (input) => { imported.push(input); },
    });
    const { internalAdapter } = await auth.$context;
    const createdUser = await internalAdapter.createUser({
      name: 'Google User',
      email: `google-avatar-${Date.now()}@together.dev`,
      emailVerified: true,
    }, { method: 'admin' });
    const createdAccount = await internalAdapter.createAccount({
      accountId: `google-${Date.now()}`,
      providerId: 'google',
      userId: createdUser.id,
      idToken: googleIdToken('https://images.example.org/first.png'),
    });
    await internalAdapter.updateAccount(createdAccount.id, {
      idToken: googleIdToken('https://images.example.org/second.png'),
    });

    expect(imported).toEqual([
      { userId: createdUser.id, sourceUrl: 'https://images.example.org/first.png' },
      { userId: createdUser.id, sourceUrl: 'https://images.example.org/second.png' },
    ]);
  });
});

describe('auth cookie scope', () => {
  it('returns identical password failures and magic-link acknowledgements for known and unknown accounts', async () => {
    const { auth, authPort } = buildAuth();
    const known = `uniform-known-${crypto.randomUUID()}@example.com`;
    const unknown = `uniform-unknown-${crypto.randomUUID()}@example.com`;
    expect((await signUp(auth, known)).status).toBe(200);
    const passwordless = `uniform-passwordless-${crypto.randomUUID()}@example.com`;
    await authPort.ensureUser(passwordless);
    const request = (path: string, email: string) => auth.handler(new Request(`http://studio.localhost:48730/api/auth/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://studio.localhost:48730', 'x-forwarded-for': '198.51.100.249' },
      body: JSON.stringify({ email, password: 'incorrect-password', callbackURL: 'http://studio.localhost:48730/' }),
    }));
    for (const path of ['sign-in/email', 'sign-in/magic-link']) {
      const knownResponse = await request(path, known);
      const unknownResponse = await request(path, unknown);
      expect(knownResponse.status).toBe(path === 'sign-in/email' ? 401 : 200);
      expect(unknownResponse.status).toBe(knownResponse.status);
      const knownBody: unknown = await knownResponse.json();
      expect(await unknownResponse.json()).toEqual(knownBody);
      const passwordlessResponse = await request(path, passwordless);
      expect(passwordlessResponse.status).toBe(knownResponse.status);
      expect(await passwordlessResponse.json()).toEqual(knownBody);
    }
  });

  it('composes soft email verification without blocking password sign-in', async () => {
    const { auth } = buildAuth();
    const options = (await auth.$context).options;
    expect(options.emailAndPassword?.requireEmailVerification).toBe(false);
    expect(options.emailVerification?.sendOnSignUp).toBe(true);
    expect(options.emailVerification?.autoSignInAfterVerification).toBe(true);
    expect(options.emailVerification?.sendVerificationEmail).toBeTypeOf('function');
  });

  it('keeps cookies host-only in single-tenant mode on a non-localhost domain', async () => {
    const { auth } = buildAuth({
      baseDomain: 'learn.example.com',
      singleTenantMode: true,
    });

    expect((await auth.$context).options.advanced?.crossSubDomainCookies).toBeUndefined();
  });

  it('shares cookies across tenant subdomains only in multi-tenant mode', async () => {
    const { auth } = buildAuth({
      baseDomain: 'example.com',
      singleTenantMode: false,
    });

    expect((await auth.$context).options.advanced?.crossSubDomainCookies).toEqual({
      enabled: true,
      domain: '.example.com',
    });
  });
});

describe('host scope derivation', () => {
  const deployed = {
    baseUrl: 'https://start.together.example',
    baseDomain: 'together.example',
    singleTenantMode: false,
  };

  it('shares the base domain across tenant subdomains when one is routable', () => {
    expect(sharedCookieDomain(deployed)).toBe('.together.example');
    expect(baseRelyingPartyId(deployed)).toBe('together.example');
  });

  it.each([
    ['single-tenant mode', { ...deployed, singleTenantMode: true }],
    ['a localhost base domain', {
      baseUrl: 'http://acme.localhost:48730',
      baseDomain: 'localhost',
      singleTenantMode: false,
    }],
  ])('keeps cookies and the relying party on the configured host for %s', (_case, routing) => {
    expect(sharedCookieDomain(routing)).toBeNull();
    expect(baseRelyingPartyId(routing)).toBe(new URL(routing.baseUrl).hostname);
  });

  it('separates hosts served by the base domain from custom ones', () => {
    expect(hostServedByBaseDomain('together.example', 'together.example')).toBe(true);
    expect(hostServedByBaseDomain('acme.together.example', 'together.example')).toBe(true);
    expect(hostServedByBaseDomain('course.acme.example', 'together.example')).toBe(false);
    expect(hostServedByBaseDomain('course.acme.localhost', 'localhost')).toBe(false);
  });

  describe('passkey relying party', () => {
    const customHost = 'course.acme.example';
    const platformOrigin = 'https://start.together.example';
    const wildcard = 'https://*.together.example';
    const customOrigin = `https://${customHost}`;
    const trustedOrigins = [platformOrigin, wildcard, customOrigin, `http://${customHost}:8443`, 'https://unrelated.example'];
    const derive = (host: string | null, customAccountHost: string | null = null) =>
      passkeyRelyingParty({ routing: deployed, host, customAccountHost, trustedOrigins });

    it.each([
      ['the platform host', 'start.together.example', []],
      ['a workspace subdomain', 'acme.together.example', ['https://acme.together.example']],
      ['the base domain', 'together.example', []],
      ['a server-side call without a host', null, []],
    ])('shares the base relying party on %s', (_case, host, servingOrigins) => {
      expect(derive(host)).toEqual({
        rpId: 'together.example',
        trustedOrigins: [platformOrigin, wildcard, ...servingOrigins],
      });
    });

    it('gives a verified custom account host its own relying party and only its own origins', () => {
      expect(derive(customHost, customHost)).toEqual({
        rpId: customHost,
        trustedOrigins: [customOrigin, `http://${customHost}:8443`],
        expectedServerOrigin: customOrigin,
      });
    });

    it.each([
      ['a pending or unverified custom domain', customHost],
      ['a foreign domain', 'unrelated.example'],
      ['a host two labels under the base domain', 'deep.acme.together.example'],
      ['a lookalike of the base domain', 'together.example.attacker.example'],
    ])('gives no relying party to %s', (_case, host) => {
      expect(derive(host)).toBeNull();
    });

    it('gives no relying party to a custom account host without an exactly trusted origin', () => {
      expect(passkeyRelyingParty({
        routing: deployed, host: customHost, customAccountHost: customHost, trustedOrigins: [platformOrigin, wildcard],
      })).toBeNull();
    });

    it.each([
      ['a custom domain origin reported on the platform host', 'start.together.example', null, customOrigin],
      ['the platform origin reported on the custom host', customHost, customHost, platformOrigin],
      ['an unrelated trusted origin reported on a workspace host', 'acme.together.example', null, 'https://unrelated.example'],
    ])('never expects %s', (_case, host, customAccountHost, spoofedOrigin) => {
      expect(derive(host, customAccountHost)?.trustedOrigins).not.toContain(spoofedOrigin);
    });

    it('adds the serving workspace origin only when the matching wildcard is trusted', () => {
      expect(passkeyRelyingParty({
        routing: deployed, host: 'acme.together.example', customAccountHost: null, trustedOrigins: [platformOrigin],
      })?.trustedOrigins).toEqual([platformOrigin]);
    });
  });

  it('recognizes the ceremonies that carry a relying party', () => {
    expect(isPasskeyCeremonyPath('/passkey/verify-authentication')).toBe(true);
    expect(isPasskeyCeremonyPath('/passkey/list-user-passkeys')).toBe(false);
    expect(isPasskeyCeremonyPath(undefined)).toBe(false);
  });

  it('reads the request host from the header, then the URL, without its port', () => {
    expect(authRequestHost({ headers: new Headers({ host: 'COURSE.acme.example:8443' }) }))
      .toBe('course.acme.example');
    expect(authRequestHost({ request: new Request('http://acme.localhost:48730/api/auth/ok') }))
      .toBe('acme.localhost');
    expect(authRequestHost({})).toBeNull();
  });
});

describe('host-scoped credentials', () => {
  const baseDomain = 'together.example';
  const tenantHost = `acme.${baseDomain}`;
  const customHost = 'course.acme.example';
  let hostScopeClient = 0;

  const nextHostScopeIp = () => {
    const sequence = hostScopeClient++;
    return `198.18.${Math.floor(sequence / 254)}.${sequence % 254 + 1}`;
  };

  const browserOrigin = (host: string) =>
    host === 'localhost:48730' ? authBaseUrl : `https://${host}`;

  const buildHostAuth = () => buildAuth({
    baseUrl: browserOrigin(baseDomain),
    baseDomain,
    verifiedCustomHosts: [customHost],
    customAccountHosts: [customHost],
    trustedOrigins: [baseDomain, tenantHost, customHost].map(browserOrigin),
  });

  const call = (
    auth: ReturnType<typeof buildAuth>['auth'],
    host: string,
    path: string,
    init: { body?: unknown; cookie?: string; authorization?: string; transportOrigin?: string } = {},
  ) => auth.handler(new Request(`http://${host}/api/auth${path}`, {
    ...(init.body === undefined ? {} : { method: 'POST', body: JSON.stringify(init.body) }),
    headers: {
      'content-type': 'application/json',
      host,
      origin: init.transportOrigin ?? browserOrigin(host),
      'x-forwarded-for': nextHostScopeIp(),
      ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
      ...(init.authorization === undefined ? {} : { authorization: init.authorization }),
    },
  }));

  const sessionCookie = (response: Response): string =>
    response.headers.getSetCookie()
      .find((entry) => entry.startsWith('better-auth.session_token=') && !entry.includes('Max-Age=0'))
    ?? '';

  const register = async (
    auth: ReturnType<typeof buildAuth>['auth'],
    host: string,
    email: string,
    password: string,
  ) => {
    const response = await call(auth, host, '/sign-up/email', {
      body: { name: 'Ada', email, password, callbackURL: `${browserOrigin(host)}/my` },
    });
    expect(response.status).toBe(200);
    return response.headers.get('set-auth-token') ?? '';
  };

  it('keeps the shared base-domain scope for a tenant subdomain sign-in', async () => {
    const { auth } = buildHostAuth();
    const email = `subdomain-scope-${Date.now()}@together.dev`;
    const password = passwordFixture('subdomain-scope');
    await register(auth, tenantHost, email, password);

    const signedIn = await call(auth, tenantHost, '/sign-in/email', { body: { email, password } });

    expect(signedIn.status).toBe(200);
    expect(sessionCookie(signedIn)).toContain(`Domain=.${baseDomain}`);
  });

  it('scopes a password sign-in to the verified custom host only', async () => {
    const { auth } = buildHostAuth();
    const email = `custom-scope-${Date.now()}@together.dev`;
    const password = passwordFixture('custom-scope');
    await register(auth, customHost, email, password);

    const signedIn = await call(auth, customHost, '/sign-in/email', { body: { email, password } });

    expect(signedIn.status).toBe(200);
    expect(sessionCookie(signedIn)).not.toBe('');
    expect(sessionCookie(signedIn)).not.toContain('Domain=');
  });

  it('scopes a magic-link sign-in to the verified custom host only', async () => {
    const { auth } = buildHostAuth();
    const email = `custom-magic-${Date.now()}@together.dev`;
    auth.setMagicLinkDeliveryContext(email, {
      language: 'en',
      mode: 'capture',
      baseUrl: browserOrigin(customHost),
    });
    await call(auth, customHost, '/sign-in/magic-link', {
      body: { email, callbackURL: `${browserOrigin(customHost)}/my` },
    });
    const captured = auth.consumeCapturedMagicLink(email);
    expect(captured?.url).toContain(customHost);

    const verified = await auth.handler(new Request(captured?.url ?? '', { redirect: 'manual' }));

    expect(verified.status).toBe(302);
    expect(sessionCookie(verified)).not.toBe('');
    expect(sessionCookie(verified)).not.toContain('Domain=');
  });

  it('scopes the two-factor challenge and its session to the verified custom host', async () => {
    const { auth } = buildHostAuth();
    const email = `custom-two-factor-${Date.now()}@together.dev`;
    const password = passwordFixture('custom-two-factor');
    const token = await register(auth, customHost, email, password);
    const enabled = await call(auth, customHost, '/two-factor/enable', {
      body: { password },
      authorization: `Bearer ${token}`,
    });
    const secret = new URL(
      z.object({ totpURI: z.string() }).parse(await enabled.json()).totpURI,
    ).searchParams.get('secret') ?? '';
    await call(auth, customHost, '/two-factor/verify-totp', {
      body: { code: totpCode(secret) },
      authorization: `Bearer ${token}`,
    });

    const challenged = await call(auth, customHost, '/sign-in/email', { body: { email, password } });
    const challengeCookie = challenged.headers.getSetCookie()
      .find((entry) => entry.startsWith('better-auth.two_factor=')) ?? '';
    expect(challengeCookie).not.toBe('');
    expect(challengeCookie).not.toContain('Domain=');

    const completed = await call(auth, customHost, '/two-factor/verify-totp', {
      body: { code: totpCode(secret) },
      cookie: challengeCookie.split(';')[0] ?? '',
    });

    expect(completed.status).toBe(200);
    expect(sessionCookie(completed)).not.toContain('Domain=');
  });

  it('rejects an expired two-factor challenge before spending a TOTP attempt', async () => {
    const { auth, db } = buildHostAuth();
    const email = `expired-two-factor-${crypto.randomUUID()}@example.test`;
    const password = passwordFixture('expired-two-factor');
    const token = await register(auth, tenantHost, email, password);
    const authorization = `Bearer ${token}`;
    const enabled = await call(auth, tenantHost, '/two-factor/enable', { body: { password }, authorization });
    expect(enabled.status).toBe(200);
    const { totpURI } = z.object({ totpURI: z.string() }).parse(await enabled.json());
    const secret = new URL(totpURI).searchParams.get('secret') ?? '';
    const enrolled = await call(auth, tenantHost, '/two-factor/verify-totp', {
      body: { code: totpCode(secret) }, authorization,
    });
    expect(enrolled.status).toBe(200);
    const challenged = await call(auth, tenantHost, '/sign-in/email', { body: { email, password } });
    expect(await challenged.json()).toMatchObject({ twoFactorRedirect: true });
    const challengeCookie = challenged.headers.getSetCookie()
      .find((header) => header.startsWith('better-auth.two_factor='))?.split(';', 1)[0] ?? '';
    expect(challengeCookie).not.toBe('');
    const { internalAdapter } = await auth.$context;
    const account = await internalAdapter.findUserByEmail(email);
    const userId = account?.user.id ?? '';
    const challenges = await db.select().from(verification).where(eq(verification.value, userId));
    const [challenge] = challenges.filter((row) => row.identifier.startsWith('2fa-'));
    expect(challenge).toBeDefined();
    await db.update(verification).set({ expiresAt: new Date(0) }).where(eq(verification.id, challenge?.id ?? ''));

    const rejected = await call(auth, tenantHost, '/two-factor/verify-totp', {
      body: { code: '000000' }, cookie: challengeCookie,
    });

    expect(rejected.status).toBe(401);
    expect(await rejected.json()).toMatchObject({ code: 'INVALID_TWO_FACTOR_COOKIE' });
    expect(rejected.headers.get('set-auth-token')).toBeNull();
    const [enrollment] = await db.select().from(twoFactor).where(eq(twoFactor.userId, userId));
    expect(enrollment?.failedVerificationCount).toBe(0);
  });

  it.each([
    { host: customHost, callbackURL: '/', redirectHost: customHost },
    { host: customHost, callbackURL: '/my', redirectHost: customHost },
    { host: customHost, callbackURL: null, redirectHost: customHost },
    { host: customHost, callbackURL: `https://${customHost}/my`, redirectHost: customHost },
    { host: customHost, callbackURL: `https://${tenantHost}/my`, redirectHost: customHost },
    {
      host: customHost,
      callbackURL: `https://${tenantHost}/login?verification=verified&returnTo=%2Fmy%2Fcourse%3Ftab%3D1`,
      redirectHost: customHost,
      challenge: '?twoFactor=required&verification=verified&returnTo=%2Fmy%2Fcourse%3Ftab%3D1',
    },
    { host: tenantHost, callbackURL: '/my', redirectHost: tenantHost },
    {
      host: tenantHost,
      callbackURL: '/login?verification=verified&returnTo=%2Fmy',
      redirectHost: tenantHost,
      challenge: '?twoFactor=required&verification=verified&returnTo=%2Fmy',
    },
    {
      host: tenantHost,
      callbackURL: '/login?verification=verified&returnTo=%2F%2Fevil.example%2Fmy',
      redirectHost: tenantHost,
      challenge: '?twoFactor=required&verification=verified',
    },
    { host: 'localhost:48730', callbackURL: '/my', redirectHost: 'localhost:48730' },
    { host: 'untrusted.example', callbackURL: '/my', redirectHost: baseDomain },
    { host: 'untrusted.example', callbackURL: null, redirectHost: baseDomain },
  ])('keeps email-verification challenges on the trusted request or callback host behind a TLS proxy ($host, $callbackURL)', async ({ host, callbackURL, redirectHost, challenge = '?twoFactor=required' }) => {
    const { auth, authPort, emails, flushEmails } = host === 'localhost:48730' ? buildAuth() : buildHostAuth();
    const signUpHost = host === 'localhost:48730' ? host : customHost;
    const email = `verification-host-${crypto.randomUUID()}@together.dev`;
    const password = passwordFixture('verification-host');
    auth.setEmailVerificationDeliveryContext(email, { language: 'en', baseUrl: browserOrigin(host) });
    const token = await register(auth, signUpHost, email, password);
    const enabled = await call(auth, signUpHost, '/two-factor/enable', {
      body: { password }, authorization: `Bearer ${token}`,
    });
    expect(enabled.status).toBe(200);
    const secret = new URL(
      z.object({ totpURI: z.string() }).parse(await enabled.json()).totpURI,
    ).searchParams.get('secret') ?? '';
    const enrolled = await call(auth, signUpHost, '/two-factor/verify-totp', {
      body: { code: totpCode(secret) }, authorization: `Bearer ${token}`,
    });
    expect(enrolled.status).toBe(200);
    expect((await call(auth, signUpHost, '/sign-out', {
      body: {}, cookie: sessionCookie(enrolled).split(';')[0] ?? '',
    })).status).toBe(200);
    const { internalAdapter } = await auth.$context;
    expect((await internalAdapter.findUserByEmail(email))?.user).toMatchObject({
      emailVerified: false, twoFactorEnabled: true,
    });
    await flushEmails();
    const message = await emails.findByRecipient(normalizeEmail(email));
    const verificationUrl = new URL(message?.text.match(/https?:\/\/\S+/)?.[0] ?? '');
    expect(verificationUrl.origin).toBe(browserOrigin(host));
    const redirectUrl = new URL(`/login${challenge}`, browserOrigin(redirectHost));
    if (callbackURL === null) verificationUrl.searchParams.delete('callbackURL');
    else verificationUrl.searchParams.set('callbackURL', callbackURL);
    verificationUrl.protocol = 'http:';

    const challenged = await auth.handler(new Request(verificationUrl, { redirect: 'manual' }));

    expect(challenged.status).toBe(302);
    expect(challenged.headers.get('location')).toBe(redirectUrl.toString());
    const challengeCookie = challenged.headers.getSetCookie()
      .find((entry) => entry.startsWith('better-auth.two_factor=')) ?? '';
    expect(challengeCookie).not.toBe('');
    expect(await authPort.getAuthenticatedUser(new Headers({
      authorization: `Bearer ${challenged.headers.get('set-auth-token') ?? ''}`,
    }))).toBeNull();
    if (host === customHost) expect(challengeCookie).not.toContain('Domain=');
    if (host !== redirectHost) return;
    const browserCookies = challenged.headers.getSetCookie()
      .filter((entry) => !/;\s*Max-Age=0/iu.test(entry))
      .filter((entry) => {
        const domain = /;\s*Domain=\.?([^;]+)/iu.exec(entry)?.[1]?.toLowerCase();
        const target = redirectUrl.hostname;
        return domain === undefined
          ? redirectUrl.host === verificationUrl.host
          : target === domain || target.endsWith(`.${domain}`);
      })
      .map((entry) => entry.split(';')[0] ?? '');
    expect(browserCookies).toContain(challengeCookie.split(';')[0]);
    const completed = await call(auth, redirectUrl.host, '/two-factor/verify-totp', {
      body: { code: totpCode(secret) }, cookie: browserCookies.join('; '),
    });
    expect(completed.status).toBe(200);
    expect(sessionCookie(completed)).not.toBe('');
    if (host === customHost) expect(sessionCookie(completed)).not.toContain('Domain=');
    expect(await authPort.getAuthenticatedUser(new Headers({
      cookie: sessionCookie(completed).split(';')[0] ?? '',
    }))).toMatchObject({ email, emailVerified: true });
  });

  it('answers passkey ceremonies for the base domain and for the verified custom host', async () => {
    const { auth } = buildHostAuth();
    const relyingParty = async (host: string): Promise<string> => {
      const response = await call(auth, host, '/passkey/generate-authenticate-options');
      expect(response.status).toBe(200);
      return z.object({ rpId: z.string() }).parse(await response.json()).rpId;
    };

    expect(await relyingParty(tenantHost)).toBe(baseDomain);
    expect(await relyingParty(customHost)).toBe(customHost);
  });

  it('keeps the passkey challenge cookie inside the custom host cookie world', async () => {
    const { auth } = buildHostAuth();
    const challenge = await call(auth, customHost, '/passkey/generate-authenticate-options');
    const challengeCookie = challenge.headers.getSetCookie()
      .find((entry) => entry.startsWith('better-auth.better-auth-passkey=')) ?? '';

    expect(challengeCookie).not.toBe('');
    expect(challengeCookie).not.toContain('Domain=');
  });

  describe('passkey ceremonies with a workspace wildcard', () => {
    const platformHost = `start.${baseDomain}`;
    const otherWorkspaceHost = `studio.${baseDomain}`;
    const wildcard = `https://*.${baseDomain}`;
    const exactHost = `preview.${baseDomain}`;
    const origins = [browserOrigin(platformHost), wildcard, browserOrigin(customHost), browserOrigin(exactHost)];
    const buildCeremonyAuth = (overrides: Parameters<typeof buildAuth>[0] = {}) => buildAuth({
      baseUrl: browserOrigin(platformHost), baseDomain, secureCookies: true,
      verifiedCustomHosts: [customHost], customAccountHosts: [customHost], trustedOrigins: origins,
      ...overrides,
    });

    const requireCookie = (response: Response, name: string) => {
      const cookie = response.headers.getSetCookie()
        .find((value) => value.startsWith(`__Secure-better-auth.${name}=`));
      expect(cookie).toBeDefined();
      return cookie?.split(';', 1)[0] ?? '';
    };

    const expectOk = async (response: Response) => {
      expect(response.status, await response.clone().text()).toBe(200);
    };

    const sensitiveSession = async (
      auth: ReturnType<typeof buildAuth>['auth'], host: string, email: string, password: string,
      entry: '/sign-up/email' | '/sign-in/email',
    ) => {
      const body = entry === '/sign-up/email' ? { name: 'Ada', email, password } : { email, password };
      const signedIn = await call(auth, host, entry, { body });
      await expectOk(signedIn);
      const session = requireCookie(signedIn, 'session_token');
      const proof = await call(auth, host, '/verify-password', { body: { password }, cookie: session });
      await expectOk(proof);
      return `${session}; ${requireCookie(proof, 'passkey_sensitive')}`;
    };

    const credentialIds = z.array(z.object({ id: z.string() })).optional()
      .transform((credentials) => (credentials ?? []).map(({ id }) => id));

    const submitRegistration = async (
      auth: ReturnType<typeof buildAuth>['auth'], host: string, authenticated: string, expectedRpId: string,
      extraBody: { createSession?: boolean } = {},
    ) => {
      const options = await call(auth, host, '/passkey/generate-register-options', { cookie: authenticated });
      await expectOk(options);
      const { challenge, rp, authenticatorSelection, excludeCredentials } = z.object({
        challenge: z.string(), rp: z.object({ id: z.string() }),
        authenticatorSelection: z.object({ userVerification: z.string() }),
        excludeCredentials: credentialIds,
      }).parse(await options.json());
      expect(rp.id).toBe(expectedRpId);
      expect(authenticatorSelection.userVerification).toBe('preferred');
      const credential = createTestPasskey(rp.id);
      const response = await call(auth, host, '/passkey/verify-registration', {
        body: { response: credential.register({ challenge, origin: browserOrigin(host) }), ...extraBody },
        cookie: `${authenticated}; ${requireCookie(options, 'better-auth-passkey')}`,
      });
      return { credential, excluded: excludeCredentials, response };
    };

    const addPasskey = async (
      auth: ReturnType<typeof buildAuth>['auth'], host: string, authenticated: string, expectedRpId: string,
    ) => {
      const { credential, excluded, response } = await submitRegistration(auth, host, authenticated, expectedRpId);
      await expectOk(response);
      return { credential, excluded };
    };

    const registerPasskey = async (auth: ReturnType<typeof buildAuth>['auth'], host: string, expectedRpId: string) => {
      const email = `passkey-${crypto.randomUUID()}@example.test`;
      const password = passwordFixture('passkey-ceremony');
      const authenticated = await sensitiveSession(auth, host, email, password, '/sign-up/email');
      const { credential } = await addPasskey(auth, host, authenticated, expectedRpId);
      return { email, password, authenticated, credential };
    };

    const recordedRelyingParty = async (credentialId: string) => {
      const [row] = await database.db.select({ rpId: passkey.rpId }).from(passkey)
        .where(eq(passkey.credentialID, credentialId));
      return row?.rpId;
    };

    const passkeysOf = async (email: string) => database.db.select({ id: passkey.id }).from(passkey)
      .innerJoin(user, eq(user.id, passkey.userId))
      .where(eq(user.email, email));

    const forgetRelyingParty = async (credentialId: string) => {
      await database.db.update(passkey).set({ rpId: null }).where(eq(passkey.credentialID, credentialId));
    };

    const passkeyAssertion = async (
      auth: ReturnType<typeof buildAuth>['auth'], host: string, expectedRpId: string,
      credential: ReturnType<typeof createTestPasskey>, origin: string,
    ) => {
      const options = await call(auth, host, '/passkey/generate-authenticate-options');
      await expectOk(options);
      const { challenge, rpId, userVerification } = z.object({
        challenge: z.string(), rpId: z.string(), userVerification: z.string(),
      }).parse(await options.json());
      expect(rpId).toBe(expectedRpId);
      expect(userVerification).toBe('preferred');
      return {
        body: { response: credential.authenticate({ challenge, origin }) },
        cookie: requireCookie(options, 'better-auth-passkey'),
      };
    };

    const authenticatePasskey = async (
      auth: ReturnType<typeof buildAuth>['auth'], host: string, expectedRpId: string,
      credential: ReturnType<typeof createTestPasskey>, origin = browserOrigin(host),
      transportOrigin?: string,
    ) => call(auth, host, '/passkey/verify-authentication', {
      ...await passkeyAssertion(auth, host, expectedRpId, credential, origin),
      ...(transportOrigin === undefined ? {} : { transportOrigin }),
    });

    const expectPasskeyRefused = async (response: Response) => {
      expect(response.status, await response.clone().text()).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'AUTHENTICATION_FAILED' });
      expect(response.headers.get('set-auth-token')).toBeNull();
    };

    const expectPasskeyNotOffered = async (response: Response) => {
      expect(response.status, await response.clone().text()).toBe(401);
      expect(await response.json()).toMatchObject({ code: 'PASSKEY_NOT_FOUND' });
      expect(response.headers.get('set-auth-token')).toBeNull();
    };

    it.each([
      [platformHost, baseDomain, [platformHost]],
      [tenantHost, baseDomain, [tenantHost, otherWorkspaceHost, platformHost]],
      [customHost, customHost, [customHost]],
    ] as const)('registers on %s and authenticates within relying party %s', async (host, rpId, signInHosts) => {
      const { auth, authPort } = buildCeremonyAuth();
      const { email, credential } = await registerPasskey(auth, host, rpId);
      for (const signInHost of signInHosts) {
        const response = await authenticatePasskey(auth, signInHost, rpId, credential);
        await expectOk(response);
        const headers = new Headers({ cookie: requireCookie(response, 'session_token') });
        expect(await authPort.getAuthenticatedUser(headers)).toMatchObject({ email });
      }
    });

    it('does not sign in when a credential belongs to the other relying party', async () => {
      const { auth } = buildCeremonyAuth();
      const platform = await registerPasskey(auth, platformHost, baseDomain);
      const custom = await registerPasskey(auth, customHost, customHost);

      for (const [host, rpId, credential] of [
        [customHost, customHost, platform.credential],
        [platformHost, baseDomain, custom.credential],
      ] as const) {
        await expectPasskeyNotOffered(await authenticatePasskey(auth, host, rpId, credential));
        await forgetRelyingParty(credential.id);
        await expectPasskeyRefused(await authenticatePasskey(auth, host, rpId, credential));
        expect(await recordedRelyingParty(credential.id)).toBeNull();
      }
    });

    it('records the relying party each credential was registered under', async () => {
      const { auth } = buildCeremonyAuth();
      const workspace = await registerPasskey(auth, tenantHost, baseDomain);
      const custom = await registerPasskey(auth, customHost, customHost);

      expect(await recordedRelyingParty(workspace.credential.id)).toBe(baseDomain);
      expect(await recordedRelyingParty(custom.credential.id)).toBe(customHost);
    });

    it('writes the relying party in the insert that creates the credential', async () => {
      const { auth } = buildCeremonyAuth();
      const context = await auth.$context;
      const update = vi.spyOn(context.adapter, 'update');

      const { credential } = await registerPasskey(auth, customHost, customHost);

      expect(await recordedRelyingParty(credential.id)).toBe(customHost);
      expect(update.mock.calls.filter(([input]) => input.model === 'passkey')).toEqual([]);
    });

    it('records the relying party when the registration also starts a session', async () => {
      const { auth } = buildCeremonyAuth();
      const email = `passkey-session-${crypto.randomUUID()}@example.test`;
      const authenticated = await sensitiveSession(auth, customHost, email, passwordFixture('passkey-session'), '/sign-up/email');
      const context = await auth.$context;
      const transaction = vi.spyOn(context.adapter, 'transaction');

      const { credential, response } = await submitRegistration(
        auth, customHost, authenticated, customHost, { createSession: true },
      );

      await expectOk(response);
      expect(transaction).toHaveBeenCalled();
      expect(await recordedRelyingParty(credential.id)).toBe(customHost);
    });

    it('leaves no credential behind when the insert carrying the relying party fails', async () => {
      const { auth } = buildCeremonyAuth();
      const email = `passkey-rp-write-rejected-${crypto.randomUUID()}@example.test`;
      const authenticated = await sensitiveSession(auth, customHost, email, passwordFixture('passkey-insert'), '/sign-up/email');
      await database.db.execute(sql`CREATE FUNCTION reject_passkey_rp_write() RETURNS trigger AS $$ BEGIN IF NEW.rp_id IS NOT NULL AND EXISTS (SELECT 1 FROM "user" WHERE id = NEW.user_id AND email LIKE 'passkey-rp-write-rejected-%') THEN RAISE EXCEPTION 'Test relying party write failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
      await database.db.execute(sql`CREATE TRIGGER reject_passkey_rp_write BEFORE INSERT OR UPDATE ON passkey FOR EACH ROW EXECUTE FUNCTION reject_passkey_rp_write()`);
      try {
        const { response } = await submitRegistration(auth, customHost, authenticated, customHost);

        expect(response.status, await response.clone().text()).toBe(500);
        expect(await response.json()).toMatchObject({ code: 'FAILED_TO_VERIFY_REGISTRATION' });
      } finally {
        await database.db.execute(sql`DROP TRIGGER reject_passkey_rp_write ON passkey`);
        await database.db.execute(sql`DROP FUNCTION reject_passkey_rp_write()`);
      }
      expect(await passkeysOf(email)).toEqual([]);
    });

    it('refuses to store a credential outside a request bound to a relying party', async () => {
      const { auth } = buildCeremonyAuth();
      const email = `passkey-unbound-${crypto.randomUUID()}@example.test`;
      const authenticated = await sensitiveSession(auth, platformHost, email, passwordFixture('passkey-unbound'), '/sign-up/email');
      const options = await call(auth, platformHost, '/passkey/generate-register-options', { cookie: authenticated });
      await expectOk(options);
      const { challenge } = z.object({ challenge: z.string() }).parse(await options.json());
      const origin = browserOrigin(platformHost);
      const headers = new Headers({ origin, cookie: `${authenticated}; ${requireCookie(options, 'better-auth-passkey')}` });
      const request = new Request(`${origin}/api/auth/passkey/verify-registration`, { method: 'POST', headers });

      const refused = await auth.api.verifyPasskeyRegistration({
        request, headers, asResponse: true, body: { response: createTestPasskey(baseDomain).register({ challenge, origin }) },
      });

      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: 'PASSKEY_UNAVAILABLE_ON_HOST' });

      expect(await passkeysOf(email)).toEqual([]);
    });

    it('stores no credential when the custom domain stops being an account host during the ceremony', async () => {
      const accountHosts = [customHost];
      const { auth } = buildCeremonyAuth({ customAccountHosts: accountHosts });
      const email = `passkey-domain-change-${crypto.randomUUID()}@example.test`;
      const authenticated = await sensitiveSession(auth, customHost, email, passwordFixture('passkey-domain-change'), '/sign-up/email');
      const options = await call(auth, customHost, '/passkey/generate-register-options', { cookie: authenticated });
      await expectOk(options);
      const { challenge } = z.object({ challenge: z.string() }).parse(await options.json());
      accountHosts.length = 0;

      const response = await call(auth, customHost, '/passkey/verify-registration', {
        body: { response: createTestPasskey(customHost).register({ challenge, origin: browserOrigin(customHost) }) },
        cookie: `${authenticated}; ${requireCookie(options, 'better-auth-passkey')}`,
      });

      expect(response.status, await response.clone().text()).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'PASSKEY_UNAVAILABLE_ON_HOST' });
      expect(await passkeysOf(email)).toEqual([]);
    });

    it('answers 500 and grants nothing when the account-host lookup fails during a ceremony on the custom host', async () => {
      let lookupFails = false;
      const { auth } = buildCeremonyAuth({
        customAccountDomainAddedAt: async (host) => {
          if (lookupFails) throw new Error('account host lookup failed');
          return host === customHost ? longStandingDomainAddedAt : null;
        },
      });
      const { email, authenticated, credential } = await registerPasskey(auth, customHost, customHost);
      const registerOptions = await call(auth, customHost, '/passkey/generate-register-options', { cookie: authenticated });
      await expectOk(registerOptions);
      const { challenge } = z.object({ challenge: z.string() }).parse(await registerOptions.json());
      const assertion = await passkeyAssertion(auth, customHost, customHost, credential, browserOrigin(customHost));
      lookupFails = true;

      const refusals = [
        await call(auth, customHost, '/passkey/generate-register-options', { cookie: authenticated }),
        await call(auth, customHost, '/passkey/generate-authenticate-options'),
        await call(auth, customHost, '/passkey/verify-registration', {
          body: { response: createTestPasskey(customHost).register({ challenge, origin: browserOrigin(customHost) }) },
          cookie: `${authenticated}; ${requireCookie(registerOptions, 'better-auth-passkey')}`,
        }),
        await call(auth, customHost, '/passkey/verify-authentication', assertion),
      ];

      for (const response of refusals) {
        expect(response.status, await response.clone().text()).toBe(500);
        expect(await response.text()).not.toContain('challenge');
        expect(response.headers.getSetCookie()).toEqual([]);
        expect(response.headers.get('set-auth-token')).toBeNull();
      }
      expect(await passkeysOf(email)).toHaveLength(1);
      lookupFails = false;
      await expectOk(await call(auth, customHost, '/passkey/verify-authentication', assertion));
    });

    it.each([
      [tenantHost, baseDomain],
      [customHost, customHost],
    ] as const)('registers and signs in on %s with sign-in binding capture enabled', async (host, rpId) => {
      const { auth, authPort } = buildCeremonyAuth({ captureSignInBinding: async () => null });
      const { email, credential } = await registerPasskey(auth, host, rpId);

      expect(await recordedRelyingParty(credential.id)).toBe(rpId);
      const response = await authenticatePasskey(auth, host, rpId, credential);
      await expectOk(response);
      const headers = new Headers({ cookie: requireCookie(response, 'session_token') });
      expect(await authPort.getAuthenticatedUser(headers)).toMatchObject({ email });
    });

    it('records the relying party of an earlier credential at its first sign-in', async () => {
      const { auth } = buildCeremonyAuth();
      const { credential } = await registerPasskey(auth, tenantHost, baseDomain);
      await forgetRelyingParty(credential.id);

      await expectOk(await authenticatePasskey(auth, platformHost, baseDomain, credential));

      expect(await recordedRelyingParty(credential.id)).toBe(baseDomain);
    });

    it('keeps one passkey per relying party and offers and lists each only on its own hosts', async () => {
      const { auth } = buildCeremonyAuth();
      const platform = await registerPasskey(auth, platformHost, baseDomain);
      const customSession = await sensitiveSession(auth, customHost, platform.email, platform.password, '/sign-in/email');
      const custom = await addPasskey(auth, customHost, customSession, customHost);
      const offered = async (host: string, cookie: string) => {
        const options = await call(auth, host, '/passkey/generate-authenticate-options', { cookie });
        await expectOk(options);
        return z.object({ allowCredentials: credentialIds }).parse(await options.json()).allowCredentials;
      };
      const listed = async (host: string, cookie: string) => {
        const response = await call(auth, host, '/passkey/list-user-passkeys', { cookie });
        await expectOk(response);
        return z.array(z.object({ credentialID: z.string() })).parse(await response.json())
          .map(({ credentialID }) => credentialID);
      };

      expect(custom.excluded).toEqual([]);
      for (const [host, cookie, credential] of [
        [platformHost, platform.authenticated, platform.credential],
        [tenantHost, platform.authenticated, platform.credential],
        [customHost, customSession, custom.credential],
      ] as const) {
        expect(await offered(host, cookie)).toEqual([credential.id]);
        expect(await listed(host, cookie)).toEqual([credential.id]);
      }
      await expectOk(await authenticatePasskey(auth, customHost, customHost, custom.credential));
      await expectOk(await authenticatePasskey(auth, tenantHost, baseDomain, platform.credential));
    });

    describe('when the custom domain stops serving accounts', () => {
      const laterDomainHost = 'shop.studio.example';
      const earlierDomainHost = 'learn.studio.example';
      const buildDomainAuth = () => {
        const verifiedHosts = [customHost];
        const accountDomains = new Map([[customHost, longStandingDomainAddedAt]]);
        const built = buildCeremonyAuth({
          verifiedCustomHosts: verifiedHosts, customAccountDomains: accountDomains,
          trustedOrigins: [...origins, browserOrigin(laterDomainHost), browserOrigin(earlierDomainHost)],
        });
        return { ...built, verifiedHosts, accountDomains };
      };
      type DomainAuth = ReturnType<typeof buildDomainAuth>;

      const withdrawDomain = ({ verifiedHosts, accountDomains }: DomainAuth) => {
        verifiedHosts.length = 0;
        accountDomains.delete(customHost);
      };

      const domainChanges: [string, (built: DomainAuth) => void][] = [
        ['the domain is removed', withdrawDomain],
        ['the domain is no longer verified', withdrawDomain],
        ['the workspace becomes inactive', ({ accountDomains }) => accountDomains.delete(customHost)],
      ];

      const listedPasskeys = async (auth: DomainAuth['auth'], host: string, cookie: string) => {
        const response = await call(auth, host, '/passkey/list-user-passkeys', { cookie });
        await expectOk(response);
        return z.array(z.object({ id: z.string(), credentialID: z.string(), usable: z.boolean() }))
          .parse(await response.json());
      };

      const deletePasskey = (auth: DomainAuth['auth'], host: string, cookie: string, id: string) =>
        call(auth, host, '/passkey/delete-passkey', { body: { id }, cookie });

      const expectNoRelyingParty = async (response: Response) => {
        expect(response.status, await response.clone().text()).toBe(403);
        expect(await response.json()).toMatchObject({ code: 'PASSKEY_UNAVAILABLE_ON_HOST' });
      };

      const registeredAt = async (credentialId: string) => {
        const [row] = await database.db.select({ createdAt: passkey.createdAt }).from(passkey)
          .where(eq(passkey.credentialID, credentialId));
        expect(row?.createdAt).toBeInstanceOf(Date);
        return row?.createdAt?.getTime() ?? 0;
      };

      it.each(domainChanges)('signs in nowhere once %s', async (_case, change) => {
        const built = buildDomainAuth();
        const { auth } = built;
        const { credential } = await registerPasskey(auth, customHost, customHost);
        change(built);

        await expectNoRelyingParty(await call(auth, customHost, '/passkey/generate-authenticate-options'));
        await expectNoRelyingParty(await call(auth, customHost, '/passkey/verify-authentication', { body: { response: {} } }));
        for (const host of [platformHost, tenantHost]) {
          await expectPasskeyNotOffered(await authenticatePasskey(auth, host, baseDomain, credential));
        }
      });

      it.each(domainChanges)('lists the passkey as unusable on other hosts and deletes it after a fresh proof once %s', async (_case, change) => {
        const built = buildDomainAuth();
        const { auth } = built;
        const { email, password, credential } = await registerPasskey(auth, customHost, customHost);
        change(built);
        const proven = await sensitiveSession(auth, platformHost, email, password, '/sign-in/email');
        const unproven = proven.split('; ')[0] ?? '';

        for (const host of [platformHost, tenantHost]) {
          expect(await listedPasskeys(auth, host, proven))
            .toEqual([expect.objectContaining({ credentialID: credential.id, usable: false })]);
        }
        const [listed] = await listedPasskeys(auth, platformHost, proven);
        const refused = await deletePasskey(auth, platformHost, unproven, listed?.id ?? '');
        expect(refused.status, await refused.clone().text()).toBe(403);
        expect(await passkeysOf(email)).toHaveLength(1);

        await expectOk(await deletePasskey(auth, platformHost, proven, listed?.id ?? ''));
        expect(await passkeysOf(email)).toEqual([]);
        expect(await listedPasskeys(auth, platformHost, proven)).toEqual([]);
      });

      it('signs in again when the same domain record serves accounts again', async () => {
        const built = buildDomainAuth();
        const { auth, verifiedHosts, accountDomains } = built;
        const { credential } = await registerPasskey(auth, customHost, customHost);
        withdrawDomain(built);

        verifiedHosts.push(customHost);
        accountDomains.set(customHost, longStandingDomainAddedAt);

        await expectOk(await authenticatePasskey(auth, customHost, customHost, credential));
      });

      it('signs in with a passkey registered at the creation time of the domain record', async () => {
        const { auth, accountDomains } = buildDomainAuth();
        const { credential } = await registerPasskey(auth, customHost, customHost);
        accountDomains.set(customHost, new Date(await registeredAt(credential.id)).toISOString());

        await expectOk(await authenticatePasskey(auth, customHost, customHost, credential));
      });

      it('refuses a passkey without a stored creation time on the current domain record', async () => {
        const { auth } = buildDomainAuth();
        const { credential } = await registerPasskey(auth, customHost, customHost);
        await database.db.update(passkey).set({ createdAt: null }).where(eq(passkey.credentialID, credential.id));

        await expectPasskeyNotOffered(await authenticatePasskey(auth, customHost, customHost, credential));
      });

      it('keeps a passkey unusable once the domain record serving its host was created after it, and accepts a new one there', async () => {
        const built = buildDomainAuth();
        const { auth, accountDomains } = built;
        const earlier = await registerPasskey(auth, customHost, customHost);
        accountDomains.set(customHost, new Date(await registeredAt(earlier.credential.id) + 1).toISOString());

        await expectPasskeyNotOffered(await authenticatePasskey(auth, customHost, customHost, earlier.credential));
        await forgetRelyingParty(earlier.credential.id);
        await expectPasskeyNotOffered(await authenticatePasskey(auth, customHost, customHost, earlier.credential));

        const session = await sensitiveSession(auth, customHost, earlier.email, earlier.password, '/sign-in/email');
        const current = await addPasskey(auth, customHost, session, customHost);
        expect(current.excluded).toEqual([]);
        await expectOk(await authenticatePasskey(auth, customHost, customHost, current.credential));
        expect(await listedPasskeys(auth, customHost, session)).toEqual(expect.arrayContaining([
          expect.objectContaining({ credentialID: current.credential.id, usable: true }),
        ]));
      });

      it('lists a passkey without a recorded relying party as working on the shared hosts and deletes it there once its domain is removed', async () => {
        const built = buildDomainAuth();
        const { auth, verifiedHosts, accountDomains } = built;
        const { email, password, credential } = await registerPasskey(auth, customHost, customHost);
        await forgetRelyingParty(credential.id);
        withdrawDomain(built);
        verifiedHosts.push(laterDomainHost, earlierDomainHost);
        accountDomains.set(laterDomainHost, new Date(await registeredAt(credential.id) + 1).toISOString());
        accountDomains.set(earlierDomainHost, longStandingDomainAddedAt);
        const proven = await sensitiveSession(auth, platformHost, email, password, '/sign-in/email');

        for (const host of [platformHost, tenantHost, earlierDomainHost]) {
          expect(await listedPasskeys(auth, host, proven))
            .toEqual([expect.objectContaining({ credentialID: credential.id, usable: true })]);
        }
        expect(await listedPasskeys(auth, laterDomainHost, proven)).toEqual([]);
        await expectNoRelyingParty(await call(auth, customHost, '/passkey/list-user-passkeys', { cookie: proven }));

        const [listed] = await listedPasskeys(auth, platformHost, proven);
        await expectOk(await deletePasskey(auth, platformHost, proven, listed?.id ?? ''));
        expect(await passkeysOf(email)).toEqual([]);
      });

      it('neither lists nor deletes the orphaned passkey of another account', async () => {
        const built = buildDomainAuth();
        const { auth } = built;
        const owner = await registerPasskey(auth, customHost, customHost);
        withdrawDomain(built);
        const [orphan] = await passkeysOf(owner.email);
        const other = await sensitiveSession(
          auth, platformHost, `passkey-other-${crypto.randomUUID()}@example.test`, passwordFixture('passkey-other'), '/sign-up/email',
        );

        expect(await listedPasskeys(auth, platformHost, other)).toEqual([]);
        const refused = await deletePasskey(auth, platformHost, other, orphan?.id ?? '');
        expect(refused.status, await refused.clone().text()).toBe(401);
        expect(await passkeysOf(owner.email)).toHaveLength(1);
      });
    });

    it.each([
      ['the platform host', platformHost, baseDomain, browserOrigin(customHost)],
      ['the custom host', customHost, customHost, browserOrigin(platformHost)],
    ] as const)('refuses an assertion on %s that reports another trusted origin', async (_case, host, rpId, spoofedOrigin) => {
      const { auth } = buildCeremonyAuth();
      const { credential } = await registerPasskey(auth, host, rpId);

      await expectPasskeyRefused(await authenticatePasskey(auth, host, rpId, credential, spoofedOrigin));
    });

    it.each([
      ['a host two labels under the base domain', `deep.${tenantHost}`],
      ['a foreign domain', 'unverified.example'],
      ['a pending custom domain', 'pending.acme.example'],
      ['a verified domain that is not an account host', 'dormant.acme.example'],
    ])('gives %s no relying party', async (_case, host) => {
      const { auth } = buildCeremonyAuth({
        verifiedCustomHosts: [customHost, 'dormant.acme.example'],
        customAccountHosts: [customHost],
        trustedOrigins: [...origins, ...['pending.acme.example', 'dormant.acme.example', 'unverified.example'].map(browserOrigin)],
      });

      for (const path of [
        '/passkey/generate-authenticate-options', '/passkey/verify-authentication',
        '/passkey/generate-register-options', '/passkey/list-user-passkeys',
      ]) {
        const response = await call(auth, host, path, {
          ...(path === '/passkey/verify-authentication' ? { body: { response: {} } } : {}),
          transportOrigin: browserOrigin(platformHost),
        });
        expect(response.status, await response.clone().text()).toBe(403);
        expect(await response.json()).toMatchObject({ code: 'PASSKEY_UNAVAILABLE_ON_HOST' });
      }
    });

    it('gives a verified custom domain no relying party when the account-host check is missing', async () => {
      const { auth } = buildAuth({
        baseUrl: browserOrigin(platformHost), baseDomain, secureCookies: true,
        verifiedCustomHosts: [customHost], trustedOrigins: origins,
      });

      const response = await call(auth, customHost, '/passkey/generate-authenticate-options');

      expect(response.status, await response.clone().text()).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'PASSKEY_UNAVAILABLE_ON_HOST' });
    });

    it.each([platformHost, exactHost])('accepts the independently trusted origin %s on a workspace host', async (originHost) => {
      const { auth } = buildCeremonyAuth();
      const { credential } = await registerPasskey(auth, platformHost, baseDomain);

      await expectOk(await authenticatePasskey(auth, tenantHost, baseDomain, credential, browserOrigin(originHost)));
    });

    it.each([
      [tenantHost, browserOrigin(otherWorkspaceHost)],
      [tenantHost, `http://${tenantHost}`],
      [tenantHost, `https://${tenantHost}:8443`],
      [baseDomain, browserOrigin(baseDomain)],
      [`caf\u00e9.${baseDomain}`, `https://xn--caf-dma.${baseDomain}`],
    ] as const)('does not authenticate on %s with unlisted exact origin %s', async (host, origin) => {
      const { auth } = buildCeremonyAuth();
      const { credential } = await registerPasskey(auth, platformHost, baseDomain);
      const context = await auth.$context;
      context.skipOriginCheck = false;
      await expectPasskeyRefused(await authenticatePasskey(
        auth, host, baseDomain, credential, origin, browserOrigin(platformHost),
      ));
    });

    it('rejects an untrusted passkey transport origin before verification', async () => {
      const { auth } = buildCeremonyAuth();
      const { credential } = await registerPasskey(auth, platformHost, baseDomain);
      const context = await auth.$context;
      context.skipOriginCheck = false;
      const response = await authenticatePasskey(
        auth, tenantHost, baseDomain, credential, browserOrigin(tenantHost), 'https://unverified.example',
      );

      expect(response.status, await response.clone().text()).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'INVALID_ORIGIN' });
      expect(response.headers.get('set-auth-token')).toBeNull();
    });

    it('adds only the serving workspace origin already allowed by the matching wildcard', async () => {
      const port = ':8443';
      const platform = `${platformHost}${port}`;
      const workspace = `${tenantHost}${port}`;
      const portWildcard = `${wildcard}${port}`;
      const { auth } = buildCeremonyAuth({
        baseUrl: browserOrigin(platform), trustedOrigins: [browserOrigin(platform), portWildcard],
      });
      const { credential } = await registerPasskey(auth, workspace, baseDomain);
      const context = await auth.$context;
      expect(context.trustedOrigins).toContain(portWildcard);
      expect(context.isTrustedOrigin(browserOrigin(workspace))).toBe(true);
      expect(context.isTrustedOrigin(browserOrigin(tenantHost))).toBe(false);
      await expectOk(await authenticatePasskey(auth, workspace, baseDomain, credential));
      await expectPasskeyRefused(await authenticatePasskey(auth, workspace, baseDomain, credential, browserOrigin(tenantHost)));
    });

    it('keeps shared trusted origins unchanged after a server-side passkey verification', async () => {
      const { auth } = buildCeremonyAuth();
      const { email, credential } = await registerPasskey(auth, platformHost, baseDomain);
      const workspaceOrigin = browserOrigin(tenantHost);
      const { body, cookie } = await passkeyAssertion(auth, tenantHost, baseDomain, credential, workspaceOrigin);
      const context = await auth.$context;
      const initialOrigins = [...context.trustedOrigins];
      expect(initialOrigins).not.toContain(workspaceOrigin);
      const headers = new Headers({ origin: workspaceOrigin, cookie });
      const request = new Request(`${workspaceOrigin}/api/auth/passkey/verify-authentication`, { method: 'POST', headers });

      const verified = await auth.api.verifyPasskeyAuthentication({ request, headers, body, asResponse: false });

      expect(verified).toMatchObject({ user: { email } });
      expect(context.trustedOrigins).toEqual(initialOrigins);
    });

    it('keeps exact workspace origins isolated when two passkey requests overlap', async () => {
      let releaseRequests: () => void = () => undefined;
      const bothEntered = new Promise<void>((resolve) => { releaseRequests = resolve; });
      let pending = 0;
      const { auth } = buildCeremonyAuth({
        trustedOrigins: async (request) => {
          if (request && new URL(request.url).pathname.endsWith('/passkey/verify-authentication')) {
            if (++pending === 2) releaseRequests();
            await bothEntered;
          }
          return origins;
        },
      });
      const first = await registerPasskey(auth, platformHost, baseDomain);
      const second = await registerPasskey(auth, platformHost, baseDomain);
      const otherOrigin = browserOrigin(otherWorkspaceHost);
      const [notServing, serving] = await Promise.all([
        authenticatePasskey(auth, tenantHost, baseDomain, first.credential, otherOrigin),
        authenticatePasskey(auth, otherWorkspaceHost, baseDomain, second.credential, otherOrigin),
      ]);

      await expectPasskeyRefused(notServing);
      await expectOk(serving);
      await expectPasskeyRefused(await authenticatePasskey(auth, tenantHost, baseDomain, first.credential, otherOrigin));
    });

    it('retains the regression guard against using a revoked browser session for passkey registration', async () => {
      const { auth } = buildCeremonyAuth();
      const email = `stale-passkey-session-${crypto.randomUUID()}@example.test`;
      const password = passwordFixture('stale-passkey-session');
      const signedUp = await call(auth, tenantHost, '/sign-up/email', { body: { name: 'Ada', email, password } });
      await expectOk(signedUp);
      const sessionCookie = requireCookie(signedUp, 'session_token');
      const proof = await call(auth, tenantHost, '/verify-password', { body: { password }, cookie: sessionCookie });
      await expectOk(proof);
      const proved = `${sessionCookie}; ${requireCookie(proof, 'passkey_sensitive')}`;
      await expectOk(await call(auth, tenantHost, '/passkey/generate-register-options', { cookie: proved }));
      await expectOk(await call(auth, tenantHost, '/revoke-sessions', { body: {}, cookie: sessionCookie }));

      const stale = await call(auth, tenantHost, '/passkey/generate-register-options', { cookie: proved });

      expect(stale.status).toBe(401);
    });

    it.each([tenantHost, customHost])('expires cookies in their original scope on %s', async (host) => {
      const { auth } = buildCeremonyAuth();
      const email = `cookie-scope-${crypto.randomUUID()}@example.test`;
      const password = passwordFixture('cookie-scope');
      const setCookie = (response: Response, name: string, expires: boolean) => {
        const cookie = response.headers.getSetCookie().find((header) =>
          header.startsWith(`__Secure-better-auth.${name}=`) && /; Max-Age=0(?:;|$)/u.test(header) === expires);
        expect(cookie).toBeDefined();
        return cookie ?? '';
      };
      const attributes = (cookie: string) => cookie.split('; ').slice(1)
        .filter((value) => !value.startsWith('Max-Age=')).sort();
      const expectedScope = ['Path=/', 'HttpOnly', 'SameSite=Lax', 'Secure',
        ...(host === tenantHost ? [`Domain=.${baseDomain}`] : [])].sort();

      const signedUp = await call(auth, host, '/sign-up/email', { body: { name: 'Ada', email, password } });
      await expectOk(signedUp);
      const temporary = await call(auth, host, '/sign-in/email', { body: { email, password, rememberMe: false } });
      await expectOk(temporary);
      const marker = setCookie(temporary, 'dont_remember', false);
      expect(attributes(marker)).toEqual(expectedScope);
      const remembered = await call(auth, host, '/sign-in/email', {
        body: { email, password, rememberMe: true }, cookie: requireCookie(temporary, 'dont_remember'),
      });
      await expectOk(remembered);
      expect(attributes(setCookie(remembered, 'dont_remember', true))).toEqual(attributes(marker));
      const liveSession = setCookie(remembered, 'session_token', false);
      const liveSessionCookie = requireCookie(remembered, 'session_token');
      expect(attributes(liveSession)).toEqual(expectedScope);

      const { internalAdapter } = await auth.$context;
      const account = await internalAdapter.findUserByEmail(email);
      expect(account).not.toBeNull();
      const active = await internalAdapter.listSessions(account?.user.id ?? '');
      const value = decodeURIComponent(liveSessionCookie.split('=')[1] ?? '');
      const token = active.find((candidate) => value.startsWith(`${candidate.token}.`))?.token;
      expect(token).toBeDefined();
      const revoked = await call(auth, host, '/revoke-session', { body: { token }, cookie: liveSessionCookie });
      await expectOk(revoked);
      expect(attributes(setCookie(revoked, 'session_token', true))).toEqual(attributes(liveSession));
      expect(await internalAdapter.findSession(token ?? '')).toBeNull();

      const all = await call(auth, host, '/revoke-sessions', { body: {}, cookie: requireCookie(signedUp, 'session_token') });
      await expectOk(all);
      expect(attributes(setCookie(all, 'session_token', true))).toEqual(attributes(liveSession));
      expect(await internalAdapter.listSessions(account?.user.id ?? '')).toEqual([]);
    });

    it('keeps a password sign-in on a wildcard workspace host unchanged', async () => {
      const { auth } = buildCeremonyAuth();
      const email = `workspace-sign-in-${crypto.randomUUID()}@example.test`;
      const password = passwordFixture('workspace-sign-in');
      await register(auth, tenantHost, email, password);
      const response = await call(auth, tenantHost, '/sign-in/email', { body: { email, password } });
      await expectOk(response);
      expect(response.headers.getSetCookie()).toContainEqual(
        expect.stringMatching(/; Domain=\.together\.example(?:;|$)/u),
      );
    });
  });

  const twoFactorChallengeLocation = async (
    auth: ReturnType<typeof buildAuth>['auth'],
    { path, host, location }: { path: string; host: string; location: string },
  ): Promise<string | null> => {
    const context = await auth.$context;
    const plugin: unknown = context.options.plugins?.find((candidate) => candidate.id === 'two-factor-navigation');
    const hooks = typeof plugin === 'object' && plugin !== null ? Reflect.get(plugin, 'hooks') : undefined;
    const after = typeof hooks === 'object' && hooks !== null ? Reflect.get(hooks, 'after') : undefined;
    const hook = z.object({
      matcher: z.function().args(z.object({ path: z.string().optional() })).returns(z.boolean()),
      handler: z.function().args(z.unknown()).returns(z.promise(z.unknown())),
    }).parse(Array.isArray(after) ? after[0] : undefined);
    expect(hook.matcher({ path })).toBe(true);
    try {
      await hook.handler({
        path,
        request: new Request(`http://${host}/api/auth${path}`, { headers: { host } }),
        headers: new Headers({ host }),
        context: { ...context, returned: { twoFactorRedirect: true }, responseHeaders: new Headers({ location }) },
      });
    } catch (error) {
      return z.object({ headers: z.instanceof(Headers) }).parse(error).headers.get('location');
    }
    return null;
  };

  it.each([
    {
      name: 'a page on the tenant host',
      host: tenantHost,
      location: `https://${tenantHost}/account?tab=security`,
      challenge: `https://${tenantHost}/login?twoFactor=required&returnTo=%2Faccount%3Ftab%3Dsecurity`,
    },
    {
      name: 'a page on the verified custom host',
      host: customHost,
      location: `https://${customHost}/my/course?lesson=2`,
      challenge: `https://${customHost}/login?twoFactor=required&returnTo=%2Fmy%2Fcourse%3Flesson%3D2`,
    },
    {
      name: 'the root page',
      host: tenantHost,
      location: `https://${tenantHost}/`,
      challenge: `https://${tenantHost}/login?twoFactor=required&returnTo=%2F`,
    },
  ])('carries the OAuth callback target as the challenge return target for $name', async ({ host, location, challenge }) => {
    const { auth } = buildHostAuth();

    expect(await twoFactorChallengeLocation(auth, { path: '/callback/google', host, location })).toBe(challenge);
  });

  it.each([
    {
      name: 'a page on another origin than the challenge',
      host: customHost,
      location: `https://${tenantHost}/my`,
      challenge: `https://${customHost}/login?twoFactor=required`,
    },
    {
      name: 'a path that is not a safe return path',
      host: tenantHost,
      location: `https://${tenantHost}//evil.example/my`,
      challenge: `https://${tenantHost}/login?twoFactor=required`,
    },
    {
      name: 'a login page with its own continuation',
      host: tenantHost,
      location: `https://${tenantHost}/login?verification=verified&returnTo=%2Fmy`,
      challenge: `https://${tenantHost}/login?twoFactor=required&verification=verified&returnTo=%2Fmy`,
    },
    {
      name: 'a login page without a continuation',
      host: tenantHost,
      location: `https://${tenantHost}/login`,
      challenge: `https://${tenantHost}/login?twoFactor=required`,
    },
  ])('keeps the OAuth callback challenge without the page as return target for $name', async ({ host, location, challenge }) => {
    const { auth } = buildHostAuth();

    expect(await twoFactorChallengeLocation(auth, { path: '/callback/google', host, location })).toBe(challenge);
  });

  it.each(['/magic-link/verify', '/verify-email'])(
    'keeps the %s challenge continuation limited to the login parameters',
    async (path) => {
      const { auth } = buildHostAuth();

      expect(await twoFactorChallengeLocation(auth, {
        path, host: tenantHost, location: `https://${tenantHost}/account?tab=security`,
      })).toBe(`https://${tenantHost}/login?twoFactor=required`);
    },
  );
});

const signUp = (
  auth: ReturnType<typeof buildAuth>['auth'],
  email: string,
  options: {
    termsAccepted?: unknown;
    password?: string;
    callbackURL?: string;
    image?: string;
  } = {},
) =>
  auth.handler(
    new Request('http://studio.localhost:48730/api/auth/sign-up/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: 'studio.localhost:48730',
        origin: 'http://studio.localhost:48730',
        'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
      },
      body: JSON.stringify({
        name: 'Ada',
        email,
        password: options.password ?? SIGN_UP_PASSWORD,
        callbackURL: options.callbackURL ?? 'http://studio.localhost:48730/login?verification=verified',
        ...(options.termsAccepted === undefined ? {} : { termsAccepted: options.termsAccepted }),
        ...(options.image === undefined ? {} : { image: options.image }),
      }),
    }),
  );

describe('soft email verification', () => {
  it('keeps redirect error outcomes aligned with Better Auth', () => {
    expect(BASE_ERROR_CODES.TOKEN_EXPIRED.code).toBe('TOKEN_EXPIRED');
    expect(BASE_ERROR_CODES.INVALID_TOKEN.code).toBe('INVALID_TOKEN');
  });

  it('queues a bilingual tenant-host link on signup while leaving sign-in available', async () => {
    const { auth, authPort, emails, flushEmails } = buildAuth();
    const email = `verification-signup-${Date.now()}@together.dev`;
    auth.setEmailVerificationDeliveryContext(email, {
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });

    const signedUp = await signUp(auth, email);
    await flushEmails();

    expect(signedUp.status).toBe(200);
    const signedIn = await auth.handler(new Request('http://studio.localhost:48730/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: 'studio.localhost:48730',
        origin: 'http://studio.localhost:48730',
        'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
      },
      body: JSON.stringify({ email, password: SIGN_UP_PASSWORD }),
    }));
    expect(signedIn.status).toBe(200);

    const session = await authPort.getAuthenticatedUser(new Headers({
      authorization: `Bearer ${signedIn.headers.get('set-auth-token') ?? ''}`,
    }));
    expect(session).toMatchObject({ email, emailVerified: false });

    const message = await emails.findByRecipient(normalizeEmail(email));
    expect(message?.subject).toBe('Verify your email address');
    const actionUrl = message?.text.match(/https?:\/\/\S+/)?.[0] ?? '';
    expect(new URL(actionUrl).host).toBe('studio.localhost:48730');

    const verified = await auth.handler(new Request(actionUrl));
    expect(verified.status).toBe(302);
    const { internalAdapter } = await auth.$context;
    expect((await internalAdapter.findUserByEmail(email))?.user.emailVerified).toBe(true);
  });

  it('resends an English verification link and records redacted tenant metadata', async () => {
    const { auth, db, emails, flushEmails } = buildAuth();
    const email = `verification-resend-${Date.now()}@together.dev`;
    await signUp(auth, email);
    await flushEmails();
    const tenantId = `tenant-verification-${crypto.randomUUID()}`;
    await db.insert(tenants).values({
      id: tenantId,
      slug: `verification-${Date.now()}`,
      name: 'Verification',
      createdAt: new Date().toISOString(),
    });
    await db.insert(members).values({
      id: `member-verification-${crypto.randomUUID()}`,
      tenantId,
      userId: `user-verification-${crypto.randomUUID()}`,
      email,
      createdAt: new Date().toISOString(),
    });
    auth.setEmailVerificationDeliveryContext(email, {
      tenantId,
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });

    const response = await auth.api.sendVerificationEmail({
      body: { email, callbackURL: 'http://studio.localhost:48730/login?verification=verified' },
      headers: new Headers({ 'x-forwarded-for': `198.51.100.${signUpIpSuffix++}` }),
    });
    await flushEmails();
    await auth.flushAuthEmails();

    expect(response.status).toBe(true);
    const message = await emails.findByRecipient(normalizeEmail(email));
    expect(message?.subject).toBe('Verify your email address');
    expect(message?.text).toContain('studio.localhost:48730');
    expect((await createEmailSendRepository(db, { compute: (tenantId, email) => tenantId + ':' + email }).listPage(tenantId, { limit: 10 })).sends)
      .toContainEqual(expect.objectContaining({
        sourceKind: 'auth-email-verification',
        subject: 'auth-email-verification',
        transport: 'platform',
      }));
  });

  it('returns indistinguishable resend responses for known and unknown addresses', async () => {
    const { auth, emails, flushEmails } = buildAuth();
    const knownEmail = `verification-known-${Date.now()}@together.dev`;
    const unknownEmail = `verification-unknown-${Date.now()}@together.dev`;
    await signUp(auth, knownEmail);
    const request = (email: string, ip: string) => auth.handler(
      new Request('http://studio.localhost:48730/api/auth/send-verification-email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': ip,
        },
        body: JSON.stringify({
          email,
          callbackURL: 'http://studio.localhost:48730/login?verification=verified',
        }),
      }),
    );

    const knownResponse = await request(knownEmail, '198.51.100.224');
    const unknownResponse = await request(unknownEmail, '198.51.100.225');
    const knownBody = await knownResponse.json();
    const unknownBody = await unknownResponse.json();
    await flushEmails();

    expect(knownResponse.status).toBe(200);
    expect(unknownResponse.status).toBe(knownResponse.status);
    expect(unknownBody).toEqual(knownBody);
    expect(await emails.findByRecipient(normalizeEmail(knownEmail))).not.toBeNull();
    expect(await emails.findByRecipient(normalizeEmail(unknownEmail))).toBeNull();
  });

  it('caps pending verification delivery contexts created by address enumeration', async () => {
    const { auth, emails, flushEmails } = buildAuth();
    const email = `verification-context-cap-${Date.now()}@together.dev`;
    await signUp(auth, email);
    await flushEmails();
    auth.setEmailVerificationDeliveryContext(email, {
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });
    for (let index = 0; index < EMAIL_VERIFICATION_CONTEXT_MAX_ENTRIES; index += 1) {
      auth.setEmailVerificationDeliveryContext(`enumerated-verification-${index}@together.dev`, {
        language: 'en',
        baseUrl: 'http://studio.localhost:48730',
      });
    }

    await auth.api.sendVerificationEmail({
      body: { email, callbackURL: 'http://studio.localhost:48730/login?verification=verified' },
      headers: new Headers({ 'x-forwarded-for': `198.51.100.${signUpIpSuffix++}` }),
    });
    await flushEmails();

    const message = await emails.findByRecipient(normalizeEmail(email));
    expect(message?.subject).toBe('Verify your email address');
    const actionUrl = message?.text.match(/https?:\/\/\S+/)?.[0] ?? '';
    expect(new URL(actionUrl).host).toBe('localhost:48730');
  });
});

describe('legacy email verification links', () => {
  it.each(['direct', 'from the outbox'] as const)('verifies a link issued without a user ID %s', async (delivery) => {
    const { auth, authPort, emailOutbox, emails, flushEmails } = buildAuth();
    const email = `legacy-verification-${crypto.randomUUID()}@example.test`;
    expect((await authPort.ensureUser(email)).created).toBe(true);
    const { secret, internalAdapter } = await auth.$context;
    const token = await signJWT({ email: email.toLowerCase(), updateTo: undefined }, secret, 3600);
    const link = new URL('/api/auth/verify-email', authBaseUrl);
    link.searchParams.set('token', token);
    const callback = `${authBaseUrl}/my`;
    link.searchParams.set('callbackURL', callback);
    let actionUrl = link.href;
    if (delivery === 'from the outbox') {
      const queued = await emailOutbox.enqueue({
        id: crypto.randomUUID(), tenantId: null, to: email, now: new Date().toISOString(),
        owner: { memberId: null, contactId: null },
        payload: { kind: 'verify-email', language: 'en', actionUrl },
      });
      expect(queued.ok).toBe(true);
      expect(await emails.findByRecipient(email)).toBeNull();
      await flushEmails();
      const delivered = await emails.findByRecipient(email);
      actionUrl = delivered?.text.match(/https?:\/\/\S+/)?.[0] ?? '';
      expect(actionUrl).toBe(link.href);
    }

    const verified = await auth.handler(new Request(actionUrl));

    expect(verified.status).toBe(302);
    expect(verified.headers.get('location')).toBe(callback);
    expect((await internalAdapter.findUserByEmail(email))?.user.emailVerified).toBe(true);
  });
});

describe('current email verification links', () => {
  it('keeps platform signup successful when verification enqueue fails and queues a later resend', async () => {
    const { auth, emailOutbox, emails, flushEmails } = buildAuth();
    const email = `verification-retry-${crypto.randomUUID()}@example.test`;
    const { internalAdapter } = await auth.$context;
    let sessionExistsAtEnqueue = false;
    const enqueue = vi.spyOn(emailOutbox, 'enqueue').mockImplementationOnce(async () => {
      const account = await internalAdapter.findUserByEmail(email);
      sessionExistsAtEnqueue = account !== null && (await internalAdapter.listSessions(account.user.id)).length > 0;
      return err(unavailable('Verification outbox unavailable'));
    });
    const stderr = vi.spyOn(process.stderr, 'write');
    const post = (path: string, body: object) => auth.handler(new Request(`${authBaseUrl}/api/auth${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: authBaseUrl,
        'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
      },
      body: JSON.stringify(body),
    }));

    try {
      const signedUp = await post('/sign-up/email', { name: 'Ada', email, password: SIGN_UP_PASSWORD });

      expect(signedUp.status, await signedUp.clone().text()).toBe(200);
      expect((await internalAdapter.findUserByEmail(email))?.user).toMatchObject({ email, emailVerified: false });
      expect(stderr).toHaveBeenCalledWith('[Better Auth] error: Failed to run background task:\n');
      expect(sessionExistsAtEnqueue).toBe(true);
      expect(enqueue).toHaveBeenCalledTimes(1);
      await flushEmails();
      expect(await emails.findByRecipient(email)).toBeNull();

      const resend = await post('/send-verification-email', { email });

      expect(resend.status, await resend.clone().text()).toBe(200);
      expect(enqueue).toHaveBeenCalledTimes(2);
      expect(enqueue).toHaveBeenLastCalledWith(expect.objectContaining({
        tenantId: null, to: email, payload: expect.objectContaining({ kind: 'verify-email' }),
      }));
      await flushEmails();
      expect(await emails.findByRecipient(email)).toMatchObject({ subject: 'Verify your email address' });
    } finally {
      stderr.mockRestore();
      enqueue.mockRestore();
    }
  });

  const issueLink = async (fixture: ReturnType<typeof buildAuth>, email: string) => {
    const signup = await signUp(fixture.auth, email);
    expect(signup.status).toBe(200);
    await fixture.flushEmails();
    const delivered = await fixture.emails.findByRecipient(email);
    return new URL(delivered?.text.match(/https?:\/\/\S+/)?.[0] ?? '');
  };

  it('verifies the account that requested the new link', async () => {
    const fixture = buildAuth();
    const email = `verification-current-${crypto.randomUUID()}@example.test`;
    const link = await issueLink(fixture, email);
    const { internalAdapter } = await fixture.auth.$context;
    expect((await internalAdapter.findUserByEmail(email))?.user.emailVerified).toBe(false);

    const response = await fixture.auth.handler(new Request(link));

    expect(response.status).toBe(302);
    expect((await internalAdapter.findUserByEmail(email))?.user.emailVerified).toBe(true);
  });

  it('refuses to verify the address for a different account', async () => {
    const fixture = buildAuth();
    const email = `verification-reassigned-${crypto.randomUUID()}@example.test`;
    const link = await issueLink(fixture, email);
    const { internalAdapter } = await fixture.auth.$context;
    const previousOwner = await internalAdapter.findUserByEmail(email);
    expect(previousOwner).not.toBeNull();
    await fixture.db.update(user).set({ email: `previous-${email}` }).where(eq(user.email, email));
    const nextOwner = await fixture.authPort.ensureUser(email);
    expect(nextOwner.userId).not.toBe(previousOwner?.user.id);

    link.searchParams.delete('callbackURL');
    const response = await fixture.auth.handler(new Request(link));

    expect(response.status).toBe(401);
    expect(response.headers.get('set-auth-token')).toBeNull();
    expect((await internalAdapter.findUserByEmail(email))?.user.emailVerified).toBe(false);
  });

  it('does not let a signed-in user start the disabled change-email flow', async () => {
    const { auth } = buildAuth();
    const email = `disabled-email-change-${crypto.randomUUID()}@example.test`;
    const signup = await signUp(auth, email);
    expect(signup.status).toBe(200);
    const changed = await auth.handler(new Request(`${authBaseUrl}/api/auth/change-email`, {
      method: 'POST', headers: {
        authorization: `Bearer ${signup.headers.get('set-auth-token') ?? ''}`,
        origin: authBaseUrl, 'content-type': 'application/json',
      }, body: JSON.stringify({ newEmail: `changed-${email}` }),
    }));

    expect(changed.status).toBe(400);
    expect(await changed.json()).toMatchObject({ code: 'CHANGE_EMAIL_DISABLED' });
  });
});

describe('lookup and session outcomes', () => {
  it('retains the regression guard for distinct PostgreSQL account lookups', async () => {
    const { authPort } = buildAuth();
    const tag = crypto.randomUUID();
    const email = `account-${tag}@example.test`;
    const related = `account-${tag}-extra@example.test`;
    const first = await authPort.ensureUser(email);
    const second = await authPort.ensureUser(related);

    expect(await authPort.findUserByEmail(email.toUpperCase())).toMatchObject({ userId: first.userId });
    expect(await authPort.findUserByEmail(related)).toMatchObject({ userId: second.userId });
    expect(await authPort.findUserByEmail(`account-${tag.slice(0, 8)}@example.test`)).toBeNull();
  });

  it('retains the regression guard for expired-value cleanup at lookup', async () => {
    const { auth, db } = buildAuth();
    const { internalAdapter } = await auth.$context;
    const identifier = `expired-lookup-${crypto.randomUUID()}`;
    const value = await internalAdapter.createVerificationValue({
      identifier, value: 'test-value', expiresAt: new Date(Date.now() + 60_000),
    });
    expect(await internalAdapter.findVerificationValue(identifier)).toMatchObject({ id: value.id });
    await db.update(verification).set({ expiresAt: new Date(0) }).where(eq(verification.id, value.id));

    await internalAdapter.findVerificationValue(identifier);

    expect(await db.select().from(verification).where(eq(verification.id, value.id))).toEqual([]);
  });

  it('leaves the library account-deletion route disabled', async () => {
    const { auth } = buildAuth();
    const email = `disabled-delete-user-${crypto.randomUUID()}@example.test`;
    const signup = await signUp(auth, email);
    expect(signup.status).toBe(200);
    const response = await auth.handler(new Request(`${authBaseUrl}/api/auth/delete-user`, {
      method: 'POST', headers: {
        authorization: `Bearer ${signup.headers.get('set-auth-token') ?? ''}`,
        origin: authBaseUrl, 'content-type': 'application/json',
      }, body: '{}',
    }));

    expect(response.status).toBe(404);
    const { internalAdapter } = await auth.$context;
    expect(await internalAdapter.findUserByEmail(email)).not.toBeNull();
  });

  it('reports when a requested revocation leaves the session in the store', async () => {
    const { auth } = buildAuth();
    const email = `revocation-outcome-${crypto.randomUUID()}@example.test`;
    const signup = await signUp(auth, email);
    expect(signup.status).toBe(200);
    const { internalAdapter } = await auth.$context;
    const account = await internalAdapter.findUserByEmail(email);
    const [target] = await internalAdapter.listSessions(account?.user.id ?? '');
    expect(target).toBeDefined();
    const retained = vi.spyOn(internalAdapter, 'deleteSession').mockResolvedValue(undefined);
    try {
      const revoked = await auth.handler(new Request(`${authBaseUrl}/api/auth/revoke-session`, {
        method: 'POST', headers: {
          authorization: `Bearer ${signup.headers.get('set-auth-token') ?? ''}`,
          origin: authBaseUrl, 'content-type': 'application/json',
        }, body: JSON.stringify({ token: target?.token }),
      }));
      expect(revoked.status).toBe(200);
      expect(await revoked.json()).toEqual({ status: false });
      expect(await internalAdapter.findSession(target?.token ?? '')).not.toBeNull();
    } finally {
      retained.mockRestore();
    }
  });
});

describe('email sign-up consent', () => {
  it('rejects signup before account creation when configured legal terms are not accepted', async () => {
    const recordedEmails: string[] = [];
    const { auth } = buildAuth({ consentRequired: true, recordedEmails });
    const email = `signup-no-consent-${Date.now()}@together.dev`;

    const response = await signUp(auth, email);
    const { internalAdapter } = await auth.$context;

    expect(response.status).toBe(400);
    expect(await internalAdapter.findUserByEmail(email)).toBeNull();
    expect(recordedEmails).toEqual([]);
  });

  it.each([999, 'yes', null])('rejects malformed consent %j before account creation', async (termsAccepted) => {
    const recordedEmails: string[] = [];
    const { auth } = buildAuth({ consentRequired: true, recordedEmails });
    const email = `signup-malformed-consent-${String(termsAccepted)}-${Date.now()}@together.dev`;

    const response = await signUp(auth, email, { termsAccepted });
    const { internalAdapter } = await auth.$context;

    expect(response.status).toBe(400);
    expect(await internalAdapter.findUserByEmail(email)).toBeNull();
    expect(recordedEmails).toEqual([]);
  });

  it('does not record consent when account validation fails downstream', async () => {
    const recordedEmails: string[] = [];
    const { auth } = buildAuth({ consentRequired: true, recordedEmails });
    const email = `signup-short-password-${Date.now()}@together.dev`;

    const response = await signUp(auth, email, { termsAccepted: true, password: 'x' });
    const { internalAdapter } = await auth.$context;

    expect(response.status).toBe(400);
    expect(await internalAdapter.findUserByEmail(email)).toBeNull();
    expect(recordedEmails).toEqual([]);
  });

  it('records accepted consent once after creating the account on a configured tenant', async () => {
    const recordedEmails: string[] = [];
    const { auth } = buildAuth({ consentRequired: true, recordedEmails });
    const email = `signup-consent-${Date.now()}@together.dev`;

    const response = await signUp(auth, email, { termsAccepted: true });
    const { internalAdapter } = await auth.$context;

    expect(response.status).toBe(200);
    expect(recordedEmails).toEqual([email]);
    expect(await internalAdapter.findUserByEmail(email)).not.toBeNull();
  });

  it('keeps signup unchanged when the tenant has no configured legal URLs', async () => {
    const { auth } = buildAuth();
    const email = `signup-no-legal-${Date.now()}@together.dev`;

    const response = await signUp(auth, email);
    const { internalAdapter } = await auth.$context;

    expect(response.status).toBe(200);
    expect(await internalAdapter.findUserByEmail(email)).not.toBeNull();
  });
});

describe('createAuthPort.ensureUser', () => {
  it('creates a passwordless account once and is idempotent on the same email', async () => {
    const { auth, authPort } = buildAuth();
    const email = `ensure-${Date.now()}@together.dev`;

    const first = await authPort.ensureUser(email);
    expect(first.created).toBe(true);
    expect(first.userId.length).toBeGreaterThan(0);
    const { internalAdapter } = await auth.$context;
    expect((await internalAdapter.findUserByEmail(email))?.user.emailVerified).toBe(false);

    const second = await authPort.ensureUser(email.toUpperCase());
    expect(second.created).toBe(false);
    expect(second.userId).toBe(first.userId);
  });
});

describe('createAuthPort.requestMagicLink', () => {
  it('accepts a same-origin post-verification callback with returnTo and rejects a foreign one', async () => {
    const { auth } = buildAuth();
    const request = (email: string, callbackURL: string) => auth.handler(
      new Request('http://studio.localhost:48730/api/auth/sign-in/magic-link', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
        },
        body: JSON.stringify({ email, callbackURL }),
      }),
    );
    const invalid = (email: string) => auth.handler(
      new Request('http://studio.localhost:48730/api/auth/sign-in/magic-link', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
        },
        body: JSON.stringify({ email, callbackURL: '' }),
      }),
    );

    const accepted = await request(
      `magic-return-ok-${Date.now()}@together.dev`,
      'http://studio.localhost:48730/login?verification=verified&returnTo=%2Fmy%2Fcourses%2Fc1',
    );
    const relative = await request(
      `magic-return-relative-${Date.now()}@together.dev`,
      '/login?verification=verified&returnTo=%2Fmy%2Fcourses%2Fc1',
    );
    const rejected = await request(
      `magic-return-bad-${Date.now()}@together.dev`,
      'http://evil.localhost:48730/login?verification=verified&returnTo=%2Fmy%2Fcourses%2Fc1',
    );
    const malformed = await invalid(`magic-return-invalid-${Date.now()}@together.dev`);

    expect(accepted.status).toBe(200);
    expect(relative.status).toBe(200);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ code: 'INVALID_MAGIC_LINK_CALLBACK_ORIGIN' });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ code: 'INVALID_MAGIC_LINK_CALLBACK_URL' });
  });

  it('rebases the verify link onto the requesting tenant host and sends an English email', async () => {
    const { authPort, magicLinks, emails, flushEmails } = buildAuth();
    const email = `magic-en-${Date.now()}@together.dev`;

    await authPort.requestMagicLink({
      email,
      callbackURL: 'http://studio.localhost:48730/my',
      tenantName: 'Studio',
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });
    await flushEmails();

    const link = await magicLinks.findByEmail(normalizeEmail(email));
    expect(link).not.toBeNull();
    expect(new URL(link?.url ?? '').host).toBe('studio.localhost:48730');
    expect(link?.url).toContain('/api/auth/magic-link/verify');
    expect(new URL(link?.url ?? '').searchParams.get('callbackURL'))
      .toBe('http://studio.localhost:48730/my');

    const message = await emails.findByRecipient(normalizeEmail(email));
    expect(message?.subject).toBe('Sign in to Studio');
    expect(message?.html).toContain('studio.localhost:48730');
  });

  it('records a tenant magic-link send as redacted platform metadata', async () => {
    const { auth, authPort, db, magicLinks } = buildAuth();
    const tenantId = `tenant-auth-send-${crypto.randomUUID()}`;
    const email = `magic-log-${Date.now()}@together.dev`;
    await db.insert(tenants).values({
      id: tenantId,
      slug: `auth-send-${Date.now()}`,
      name: 'Auth send',
      createdAt: new Date().toISOString(),
    });
    await db.insert(members).values({
      id: `member-auth-send-${crypto.randomUUID()}`,
      tenantId,
      userId: `user-auth-send-${crypto.randomUUID()}`,
      email,
      createdAt: new Date().toISOString(),
    });

    await authPort.requestMagicLink({
      email,
      callbackURL: 'http://studio.localhost:48730/my',
      tenantId,
      tenantName: 'Studio',
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });
    const link = await magicLinks.findByEmail(normalizeEmail(email));
    await auth.flushAuthEmails();

    const projection = await createEmailSendRepository(db, { compute: (tenantId, email) => tenantId + ':' + email }).listPage(tenantId, { limit: 10 });
    expect(projection.sends).toHaveLength(1);
    expect(projection.sends[0]).toMatchObject({
      kind: 'transactional',
      source: 'auth-magic-link',
      sourceKind: 'auth-magic-link',
      subject: 'auth-magic-link',
      recipient: normalizeEmail(email),
      status: 'sent',
      transport: 'platform',
    });
    const serializedSend = JSON.stringify(projection.sends[0]);
    expect(serializedSend).not.toContain('http');
    expect(serializedSend).not.toContain('Studio');
    expect(serializedSend).not.toContain(link?.token ?? 'missing-token');

    const events = await db.select().from(emailEvents).where(eq(emailEvents.tenantId, tenantId)).orderBy(asc(emailEvents.sequence));
    expect(events.map((event) => event.type)).toEqual(['queued', 'accepted']);
    for (const event of events) {
      const serializedMeta = JSON.stringify(event.meta);
      expect(serializedMeta).not.toContain('http');
      expect(serializedMeta).not.toContain('Studio');
      expect(serializedMeta).not.toContain(link?.token ?? 'missing-token');
    }
  });

  it('records the member behind a requested sign-in mail, and no owner for an account without a member row', async () => {
    const { auth, authPort, db } = buildAuth();
    const tenantId = `tenant-sign-in-owner-${crypto.randomUUID()}`;
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Sign-in owner', createdAt: new Date().toISOString() });
    const memberEmail = `sign-in-owner-${crypto.randomUUID()}@example.test`;
    const staffEmail = `sign-in-staff-${crypto.randomUUID()}@example.test`;
    const { userId } = await authPort.ensureUser(memberEmail);
    await authPort.ensureUser(staffEmail);
    const memberId = `member-${userId}`;
    await db.insert(members).values({ id: memberId, tenantId, userId, email: memberEmail, createdAt: new Date().toISOString() });

    for (const email of [memberEmail, staffEmail]) {
      auth.setMagicLinkDeliveryContext(email, { tenantId, language: 'en', mode: 'email', baseUrl: authBaseUrl });
      const response = await auth.handler(new Request(`${authBaseUrl}/api/auth/sign-in/magic-link`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: authBaseUrl,
          'x-forwarded-for': `198.51.100.${signUpIpSuffix++}`,
        },
        body: JSON.stringify({ email, callbackURL: `${authBaseUrl}/login?verification=verified` }),
      }));
      expect(response.status, await response.clone().text()).toBe(200);
    }
    await auth.flushAuthEmails();

    const rows = await db.select({
      to: emailOutboxTable.to,
      status: emailOutboxTable.status,
      ownerMemberId: emailOutboxTable.ownerMemberId,
      ownerRecordedAt: emailOutboxTable.ownerRecordedAt,
    }).from(emailOutboxTable).where(eq(emailOutboxTable.tenantId, tenantId)).orderBy(asc(emailOutboxTable.to));
    expect(rows).toEqual([
      { to: memberEmail, status: 'sent', ownerMemberId: memberId, ownerRecordedAt: expect.any(String) },
      { to: staffEmail, status: 'sent', ownerMemberId: null, ownerRecordedAt: expect.any(String) },
    ]);
  });

  it('registers only tenant-bound auth sends for background lifetime extension', async () => {
    const keepAlive = vi.fn<(task: Promise<unknown>) => void>();
    let releaseTransport: () => void = () => undefined;
    const transportSettled = new Promise<void>((resolve) => {
      releaseTransport = resolve;
    });
    const { auth, authPort, db } = buildAuth({ keepAlive, platformSendBlocker: transportSettled });
    const tenantId = `tenant-auth-keepalive-${crypto.randomUUID()}`;
    const memberEmail = `magic-keepalive-member-${Date.now()}@together.dev`;
    const strangerEmail = `magic-keepalive-stranger-${Date.now()}@together.dev`;
    await db.insert(tenants).values({
      id: tenantId,
      slug: `auth-keepalive-${Date.now()}`,
      name: 'Auth keepalive',
      createdAt: new Date().toISOString(),
    });
    await db.insert(members).values({
      id: `member-auth-keepalive-${crypto.randomUUID()}`,
      tenantId,
      userId: `user-auth-keepalive-${crypto.randomUUID()}`,
      email: memberEmail,
      createdAt: new Date().toISOString(),
    });

    await authPort.requestMagicLink({
      email: memberEmail,
      callbackURL: 'http://studio.localhost:48730/my',
      tenantId,
      tenantName: 'Auth keepalive',
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });
    await authPort.requestMagicLink({
      email: strangerEmail,
      callbackURL: 'http://studio.localhost:48730/my',
      tenantName: 'Auth keepalive',
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });

    expect(keepAlive).toHaveBeenCalledOnce();
    const registered = keepAlive.mock.calls[0]?.[0];
    if (registered === undefined) throw new Error('keepAlive was not called');
    expect(registered).toBeInstanceOf(Promise);
    let settled = false;
    void registered.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    releaseTransport();
    await expect(registered).resolves.toBeUndefined();
    await auth.flushAuthEmails();
    expect(settled).toBe(true);
  });

  it('retries a failing platform transport and answers the member as it answers a stranger', async () => {
    const { auth, authPort, db, platformSendAttempts } = buildAuth({ platformTransportFails: true });
    const tenantId = `tenant-auth-retry-${crypto.randomUUID()}`;
    const memberEmail = `magic-retry-member-${Date.now()}@together.dev`;
    const strangerEmail = `magic-retry-stranger-${Date.now()}@together.dev`;
    await db.insert(tenants).values({
      id: tenantId,
      slug: `auth-retry-${Date.now()}`,
      name: 'Auth retry',
      createdAt: new Date().toISOString(),
    });
    await db.insert(members).values({
      id: `member-auth-retry-${crypto.randomUUID()}`,
      tenantId,
      userId: `user-auth-retry-${crypto.randomUUID()}`,
      email: memberEmail,
      createdAt: new Date().toISOString(),
    });
    const requestLink = (email: string, forTenant: boolean) => authPort.requestMagicLink({
      email,
      callbackURL: 'http://studio.localhost:48730/my',
      ...(forTenant ? { tenantId } : {}),
      tenantName: 'Auth retry',
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });

    await expect(requestLink(memberEmail, true)).resolves.toBeUndefined();
    await expect(requestLink(strangerEmail, false)).resolves.toBeUndefined();
    await auth.flushAuthEmails();

    expect(platformSendAttempts()).toBe(3);
    const sends = await createEmailSendRepository(db, { compute: (tenantId, email) => tenantId + ':' + email }).listPage(tenantId, { limit: 10 });
    expect(sends.sends).toEqual([expect.objectContaining({
      sourceKind: 'auth-magic-link',
      status: 'failed',
      failureCode: 'unavailable',
      failureMessage: null,
    })]);
  });

  it('rebases a platform request onto the platform host and returns to its picker', async () => {
    const { authPort, magicLinks } = buildAuth();
    const email = `magic-platform-${Date.now()}@together.dev`;

    await authPort.requestMagicLink({
      email,
      callbackURL: 'http://start.localhost:48730/',
      language: 'en',
      baseUrl: 'http://start.localhost:48730',
    });

    const link = await magicLinks.findByEmail(normalizeEmail(email));
    const parsed = new URL(link?.url ?? '');
    expect(parsed.host).toBe('start.localhost:48730');
    expect(parsed.pathname).toBe('/api/auth/magic-link/verify');
    expect(parsed.searchParams.get('callbackURL')).toBe('http://start.localhost:48730/');
  });

  it('sends an English email when the requested language is en', async () => {
    const { authPort, emails, flushEmails } = buildAuth();
    const email = `magic-en-${Date.now()}@together.dev`;

    await authPort.requestMagicLink({
      email,
      callbackURL: 'http://studio.localhost:48730/my',
      tenantName: 'Studio',
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });
    await flushEmails();

    const message = await emails.findByRecipient(normalizeEmail(email));
    expect(message?.subject).toBe('Sign in to Studio');
  });

  it('keeps the base host when no tenant base URL is supplied', async () => {
    const { authPort, magicLinks } = buildAuth();
    const email = `magic-base-${Date.now()}@together.dev`;

    await authPort.requestMagicLink({ email, callbackURL: 'http://localhost:48730/my' });

    const link = await magicLinks.findByEmail(normalizeEmail(email));
    expect(new URL(link?.url ?? '').host).toBe('localhost:48730');
  });

  it('marks a magic-link-created account verified when the link is consumed', async () => {
    const { auth, authPort, magicLinks } = buildAuth();
    const email = `magic-verified-${Date.now()}@together.dev`;

    await authPort.requestMagicLink({ email, callbackURL: 'http://localhost:48730/my' });
    const { internalAdapter } = await auth.$context;
    expect(await internalAdapter.findUserByEmail(email)).toBeNull();

    const link = await magicLinks.findByEmail(normalizeEmail(email));
    const response = await auth.handler(new Request(link?.url ?? ''));

    expect(response.status).toBe(302);
    expect((await internalAdapter.findUserByEmail(email))?.user.emailVerified).toBe(true);
  });
});

describe('magic-link delivery contexts', () => {
  it('caps pending magic-link delivery contexts created by address enumeration', async () => {
    const { auth, authPort, magicLinks } = buildAuth();
    const email = `magic-context-cap-${Date.now()}@together.dev`;
    auth.setMagicLinkDeliveryContext(email, {
      language: 'en',
      mode: 'email',
      baseUrl: 'http://studio.localhost:48730',
    });
    for (let index = 0; index < MAGIC_LINK_CONTEXT_MAX_ENTRIES; index += 1) {
      auth.setMagicLinkDeliveryContext(`enumerated-magic-${index}@together.dev`, {
        language: 'en',
        mode: 'email',
        baseUrl: 'http://studio.localhost:48730',
      });
    }

    await authPort.requestMagicLink({ email, callbackURL: 'http://localhost:48730/my' });

    const link = await magicLinks.findByEmail(normalizeEmail(email));
    expect(new URL(link?.url ?? '').host).toBe('localhost:48730');
  });

  it('clears a delivery context that the send callback never consumed', async () => {
    const { auth, authPort, magicLinks } = buildAuth();
    const email = `magic-context-clear-${Date.now()}@together.dev`;
    auth.setMagicLinkDeliveryContext(email, {
      language: 'en',
      mode: 'email',
      baseUrl: 'http://studio.localhost:48730',
    });
    auth.clearMagicLinkDeliveryContext(email);

    await authPort.requestMagicLink({ email, callbackURL: 'http://localhost:48730/my' });

    const link = await magicLinks.findByEmail(normalizeEmail(email));
    expect(new URL(link?.url ?? '').host).toBe('localhost:48730');
  });

  it('keeps email send callbacks awaited so request-scoped contexts outlive them', async () => {
    const { auth } = buildAuth();

    expect(Object.keys((await auth.$context).options.advanced ?? {})).not.toContain('backgroundTasks');
  });
});

describe('provider-managed avatars', () => {
  const updateUser = async (body: Record<string, unknown>) => {
    const { auth } = buildAuth();
    const email = `update-user-${Date.now()}-${Math.random()}@together.dev`;
    const signedUp = await signUp(auth, email);
    const token = signedUp.headers.get('set-auth-token') ?? '';
    return auth.handler(new Request('http://studio.localhost:48730/api/auth/update-user', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://studio.localhost:48730',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    }));
  };

  it('rejects an update that carries an image', async () => {
    expect((await updateUser({ name: 'Ada', image: 'https://attacker.example/beacon.png' })).status)
      .toBe(400);
  });

  it('accepts a name-only update', async () => {
    expect((await updateUser({ name: 'Ada Lovelace' })).status).toBe(200);
  });

  const signUpEmail = () => `sign-up-image-${Date.now()}-${Math.random()}@together.dev`;

  it('rejects a sign-up that carries an image', async () => {
    const { auth } = buildAuth();
    const response = await signUp(auth, signUpEmail(), {
      image: 'https://attacker.example/beacon.png',
    });
    expect(response.status).toBe(400);
  });

  it('accepts a sign-up without an image', async () => {
    const { auth } = buildAuth();
    expect((await signUp(auth, signUpEmail())).status).toBe(200);
  });
});

describe('createAuthPort.createEnrollmentMagicLink', () => {
  it.each(['https://courses.example.test', 'https://courses.example.test:8443'])(
    'uses the exact target origin without inheriting the auth server port: %s', async (baseUrl) => {
      const { authPort } = buildAuth({ trustedOrigins: ['http://localhost:48730', baseUrl] });
      const callbackURL = `${baseUrl}/start`;
      const created = await authPort.createEnrollmentMagicLink({
        email: `enrollment-port-${crypto.randomUUID()}@together.dev`,
        callbackURL, baseUrl, tenantName: 'Studio', language: 'en',
      });
      const url = new URL(created.url);
      expect(url.origin).toBe(baseUrl);
      expect(url.pathname).toBe('/api/auth/magic-link/verify');
      expect(url.searchParams.get('callbackURL')).toBe(callbackURL);
      expect(url.searchParams.get('token')).toBeTruthy();
    },
  );

  it('rebases the captured enrollment link onto the tenant host', async () => {
    const { authPort } = buildAuth();
    const email = `enrollment-${Date.now()}@together.dev`;

    const created = await authPort.createEnrollmentMagicLink({
      email,
      callbackURL: 'http://studio.localhost:48730/',
      baseUrl: 'http://studio.localhost:48730',
      tenantName: 'Studio',
      language: 'en',
    });

    expect(new URL(created.url).host).toBe('studio.localhost:48730');
    expect(new URL(created.url).host).not.toBe('localhost:48730');
  });

  it('expires enrollment links after one hour and redirects reused tokens to login', async () => {
    const { auth, authPort } = buildAuth();
    const db = database.db;
    const email = `enrollment-expiry-${Date.now()}@together.dev`;
    const requestedAt = Date.now();

    const created = await authPort.createEnrollmentMagicLink({
      email,
      callbackURL: 'http://studio.localhost:48730/',
      baseUrl: 'http://studio.localhost:48730',
      tenantName: 'Studio',
      language: 'en',
    });
    const token = new URL(created.url).searchParams.get('token') ?? '';
    const tokens = await db
      .select({ expiresAt: verification.expiresAt })
      .from(verification)
      .where(eq(verification.identifier, `magic-link:${token}`));
    const expiresIn = (tokens[0]?.expiresAt.getTime() ?? 0) - requestedAt;

    expect(expiresIn).toBeGreaterThanOrEqual(
      MAGIC_LINK_TOKEN_EXPIRES_IN_SECONDS * 1000 - 2000,
    );
    expect(expiresIn).toBeLessThanOrEqual(
      MAGIC_LINK_TOKEN_EXPIRES_IN_SECONDS * 1000 + 2000,
    );
    expect((await auth.handler(new Request(created.url))).status).toBe(302);

    const reused = await auth.handler(new Request(created.url));

    expect(reused.status).toBe(302);
    expect(reused.headers.get('location')).toBe(
      'http://studio.localhost:48730/login?error=INVALID_TOKEN',
    );
  });
});

describe('reset password email', () => {
  it.each([
    [{ origin: 'http://studio.localhost:48730' }, 'http://other.localhost:48730/reset-password'],
    [{}, 'http://studio.localhost:48730/reset-password'],
    [{ origin: 'http://studio.localhost:48730' }, 'not-a-url'],
  ])('rejects a redirect outside the requesting origin', async (headers, redirectTo) => {
    const { auth } = buildAuth();
    const response = await auth.handler(new Request(
      'http://studio.localhost:48730/api/auth/request-password-reset',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ email: 'reset-origin@together.dev', redirectTo }),
      },
    ));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'INVALID_PASSWORD_RESET_ORIGIN' });
  });

  it('rebases the reset link and records redacted tenant metadata', async () => {
    const { auth, authPort, db, emails, flushEmails } = buildAuth();
    const email = `reset-en-${Date.now()}@together.dev`;
    await authPort.ensureUser(email);
    const tenantId = `tenant-reset-${crypto.randomUUID()}`;
    await db.insert(tenants).values({
      id: tenantId,
      slug: `reset-${Date.now()}`,
      name: 'Reset',
      createdAt: new Date().toISOString(),
    });
    await db.insert(members).values({
      id: `member-reset-${crypto.randomUUID()}`,
      tenantId,
      userId: `user-reset-${crypto.randomUUID()}`,
      email,
      createdAt: new Date().toISOString(),
    });

    auth.setResetPasswordDeliveryContext(email, {
      tenantId,
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });
    await auth.api.requestPasswordReset({
      body: { email, redirectTo: 'http://studio.localhost:48730/reset-password' },
      headers: new Headers({
        origin: 'http://studio.localhost:48730',
        'x-forwarded-for': '198.51.100.224',
      }),
    });
    await flushEmails();
    await auth.flushAuthEmails();

    const message = await emails.findByRecipient(normalizeEmail(email));
    expect(message?.subject).toBe('Reset your password');
    const actionUrl = message?.text.match(/https?:\/\/\S+/)?.[0] ?? '';
    const parsedActionUrl = new URL(actionUrl);
    expect(parsedActionUrl.host).toBe('studio.localhost:48730');
    expect(parsedActionUrl.pathname).toMatch(/^\/api\/auth\/reset-password\/[^/]+$/);
    expect(parsedActionUrl.searchParams.get('callbackURL')).toBe(
      'http://studio.localhost:48730/reset-password',
    );
    expect((await createEmailSendRepository(db, { compute: (tenantId, email) => tenantId + ':' + email }).listPage(tenantId, { limit: 10 })).sends)
      .toContainEqual(expect.objectContaining({
        sourceKind: 'auth-password-reset',
        subject: 'auth-password-reset',
        transport: 'platform',
      }));
  });

  it('sends an English email when the requested language is en', async () => {
    const { auth, authPort, emails, flushEmails } = buildAuth();
    const email = `reset-en-selected-${Date.now()}@together.dev`;
    await authPort.ensureUser(email);

    auth.setResetPasswordDeliveryContext(email, {
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });
    await auth.api.requestPasswordReset({
      body: { email, redirectTo: 'http://studio.localhost:48730/reset-password' },
      headers: new Headers({ origin: 'http://studio.localhost:48730' }),
    });
    await flushEmails();

    const message = await emails.findByRecipient(normalizeEmail(email));
    expect(message?.subject).toBe('Reset your password');
    expect(message?.html).toContain('/api/auth/reset-password/');
  });

  it('returns indistinguishable responses for known and unknown addresses and emails only the known one', async () => {
    const { auth, authPort, emails, flushEmails } = buildAuth();
    const knownEmail = `reset-known-${Date.now()}@together.dev`;
    const unknownEmail = `reset-unknown-${Date.now()}@together.dev`;
    await authPort.ensureUser(knownEmail);
    const request = (email: string, ip: string) => auth.handler(
      new Request('http://studio.localhost:48730/api/auth/request-password-reset', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': ip,
        },
        body: JSON.stringify({
          email,
          redirectTo: 'http://studio.localhost:48730/reset-password',
        }),
      }),
    );

    const knownResponse = await request(knownEmail, '198.51.100.220');
    const unknownResponse = await request(unknownEmail, '198.51.100.221');
    const knownBody = await knownResponse.json();
    const unknownBody = await unknownResponse.json();
    await flushEmails();

    expect(knownResponse.status).toBe(200);
    expect(unknownResponse.status).toBe(knownResponse.status);
    expect(unknownBody).toEqual(knownBody);
    expect(await emails.findByRecipient(normalizeEmail(knownEmail))).not.toBeNull();
    expect(await emails.findByRecipient(normalizeEmail(unknownEmail))).toBeNull();
  });

  it('caps pending delivery contexts created by address enumeration', async () => {
    const { auth, authPort, emails, flushEmails } = buildAuth();
    const email = `reset-context-cap-${Date.now()}@together.dev`;
    await authPort.ensureUser(email);
    auth.setResetPasswordDeliveryContext(email, {
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });
    for (let index = 0; index < RESET_PASSWORD_CONTEXT_MAX_ENTRIES; index += 1) {
      auth.setResetPasswordDeliveryContext(`enumerated-${index}@together.dev`, {
        language: 'en',
        baseUrl: 'http://studio.localhost:48730',
      });
    }

    await auth.api.requestPasswordReset({
      body: { email, redirectTo: 'http://studio.localhost:48730/reset-password' },
      headers: new Headers({ origin: 'http://studio.localhost:48730' }),
    });
    await flushEmails();

    const message = await emails.findByRecipient(normalizeEmail(email));
    expect(message?.subject).toBe('Reset your password');
    const actionUrl = message?.text.match(/https?:\/\/\S+/)?.[0] ?? '';
    expect(new URL(actionUrl).host).toBe('localhost:48730');
  });

  it('expires reset tokens after one hour and revokes existing sessions on one-time completion', async () => {
    const { auth } = buildAuth();
    const db = database.db;
    const passwordOptions = (await auth.$context).options.emailAndPassword;
    expect(passwordOptions?.resetPasswordTokenExpiresIn).toBe(PASSWORD_RESET_TOKEN_EXPIRES_IN_SECONDS);
    expect(passwordOptions?.revokeSessionsOnPasswordReset).toBe(true);
    const email = `reset-session-${Date.now()}@together.dev`;
    const signedUp = await signUp(auth, email, { password: OLD_PASSWORD });
    const sessionToken = signedUp.headers.get('set-auth-token');
    const requestedAt = Date.now();
    await auth.api.requestPasswordReset({
      body: { email, redirectTo: 'http://studio.localhost:48730/reset-password' },
      headers: new Headers({ origin: 'http://studio.localhost:48730' }),
    });
    const users = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
    const tokens = await db
      .select({ identifier: verification.identifier, expiresAt: verification.expiresAt })
      .from(verification)
      .where(eq(verification.value, users[0]?.id ?? ''));
    const resetToken = tokens.find((row) => row.identifier.startsWith('reset-password:'));
    const expiresIn = (resetToken?.expiresAt.getTime() ?? 0) - requestedAt;

    expect(expiresIn).toBeGreaterThanOrEqual(
      PASSWORD_RESET_TOKEN_EXPIRES_IN_SECONDS * 1000 - 2000,
    );
    expect(expiresIn).toBeLessThanOrEqual(
      PASSWORD_RESET_TOKEN_EXPIRES_IN_SECONDS * 1000 + 2000,
    );
    const token = resetToken?.identifier.slice('reset-password:'.length) ?? '';
    const reset = await auth.handler(
      new Request('http://studio.localhost:48730/api/auth/reset-password', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': '198.51.100.222',
        },
        body: JSON.stringify({ token, newPassword: NEW_PASSWORD }),
      }),
    );
    const consumed = await auth.handler(
      new Request('http://studio.localhost:48730/api/auth/reset-password', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': '198.51.100.223',
        },
        body: JSON.stringify({ token, newPassword: passwordFixture('another-password') }),
      }),
    );

    expect(reset.status).toBe(200);
    expect(await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${sessionToken ?? ''}` }),
    })).toBeNull();
    expect(consumed.status).toBe(400);
  });

  it('proves the address, so a later magic-link sign-in keeps the credential and the session', async () => {
    const { auth, authPort, magicLinks } = buildAuth();
    const db = database.db;
    const email = `reset-verifies-${Date.now()}@together.dev`;
    const { userId } = await authPort.ensureUser(email);
    const { internalAdapter } = await auth.$context;

    await auth.api.requestPasswordReset({
      body: { email, redirectTo: 'http://studio.localhost:48730/reset-password' },
      headers: new Headers({ origin: 'http://studio.localhost:48730' }),
    });
    const tokens = await db
      .select({ identifier: verification.identifier })
      .from(verification)
      .where(eq(verification.value, userId));
    const token = tokens
      .find((row) => row.identifier.startsWith('reset-password:'))
      ?.identifier.slice('reset-password:'.length) ?? '';
    const reset = await auth.handler(
      new Request('http://studio.localhost:48730/api/auth/reset-password', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': '198.51.100.231',
        },
        body: JSON.stringify({ token, newPassword: NEW_PASSWORD }),
      }),
    );

    expect(reset.status).toBe(200);
    expect((await internalAdapter.findUserById(userId))?.emailVerified).toBe(true);

    const signedIn = await auth.handler(
      new Request('http://studio.localhost:48730/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          host: 'studio.localhost:48730',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': '198.51.100.232',
        },
        body: JSON.stringify({ email, password: NEW_PASSWORD }),
      }),
    );
    const sessionToken = signedIn.headers.get('set-auth-token');
    await authPort.requestMagicLink({ email, callbackURL: 'http://localhost:48730/my' });
    const link = await magicLinks.findByEmail(normalizeEmail(email));
    const consumedLink = await auth.handler(new Request(link?.url ?? ''));

    expect(signedIn.status).toBe(200);
    expect(consumedLink.status).toBe(302);
    expect((await internalAdapter.findAccounts(userId)).map((row) => row.providerId))
      .toContain('credential');
    expect(await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${sessionToken ?? ''}` }),
    })).not.toBeNull();
  });
});

describe('change password', () => {
  it('rotates the caller token, revokes the other session, and replaces the accepted password', async () => {
    const { auth } = buildAuth();
    const email = `change-password-${Date.now()}@together.dev`;
    const first = await signUp(auth, email, { password: OLD_PASSWORD });
    const firstToken = first.headers.get('set-auth-token');
    const second = await auth.handler(
      new Request('http://studio.localhost:48730/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': '198.51.100.210',
        },
        body: JSON.stringify({ email, password: OLD_PASSWORD }),
      }),
    );
    const secondToken = second.headers.get('set-auth-token');

    expect(firstToken).not.toBeNull();
    expect(secondToken).not.toBeNull();
    const changed = await auth.handler(
      new Request('http://studio.localhost:48730/api/auth/change-password', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${firstToken ?? ''}`,
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': '198.51.100.211',
        },
        body: JSON.stringify({
          currentPassword: OLD_PASSWORD,
          newPassword: NEW_PASSWORD,
          revokeOtherSessions: true,
        }),
      }),
    );
    const replacementToken = changed.headers.get('set-auth-token');

    expect(changed.status).toBe(200);
    expect(replacementToken).not.toBeNull();
    expect(replacementToken).not.toBe(firstToken);
    expect(await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${replacementToken ?? ''}` }),
    })).not.toBeNull();
    expect(await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${secondToken ?? ''}` }),
    })).toBeNull();

    const oldPassword = await auth.handler(
      new Request('http://studio.localhost:48730/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': '198.51.100.212',
        },
        body: JSON.stringify({ email, password: OLD_PASSWORD }),
      }),
    );
    const newPassword = await auth.handler(
      new Request('http://studio.localhost:48730/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://studio.localhost:48730',
          'x-forwarded-for': '198.51.100.213',
        },
        body: JSON.stringify({ email, password: NEW_PASSWORD }),
      }),
    );

    expect(oldPassword.status).toBe(401);
    expect(newPassword.status).toBe(200);
  }, 30000);

  it('shares the endpoint limit across auth instances', async () => {
    const { auth: firstAuth } = buildAuth();
    const email = `change-rate-limit-${Date.now()}@together.dev`;
    const signedUp = await signUp(firstAuth, email, { password: CURRENT_PASSWORD });
    const token = signedUp.headers.get('set-auth-token');
    const random = crypto.randomUUID().replaceAll('-', '');
    const ip = `2001:db8:${random.slice(0, 4)}:${random.slice(4, 8)}:${random.slice(8, 12)}:${random.slice(12, 16)}:${random.slice(16, 20)}:1`;
    const attempt = (auth: ReturnType<typeof buildAuth>['auth']) =>
      auth.handler(
        new Request('http://studio.localhost:48730/api/auth/change-password', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token ?? ''}`,
            'content-type': 'application/json',
            origin: 'http://studio.localhost:48730',
            'x-forwarded-for': ip,
          },
          body: JSON.stringify({
            currentPassword: 'wrong-password',
            newPassword: NEW_PASSWORD,
            revokeOtherSessions: false,
          }),
        }),
      );

    const statuses: number[] = [];
    for (let count = 0; count < 10; count += 1) {
      statuses.push((await attempt(firstAuth)).status);
    }
    const { auth: secondAuth } = buildAuth();
    for (let count = 10; count < 21; count += 1) {
      statuses.push((await attempt(secondAuth)).status);
    }

    expect(statuses.slice(0, 20)).not.toContain(429);
    expect(statuses[20]).toBe(429);
  }, 30000);
});

describe('email-endpoint rate limiting', () => {
  it('returns 429 once the magic-link window limit is exceeded and stays available below it', async () => {
    const { auth } = buildAuth();
    const email = `rate-limit-${Date.now()}@together.dev`;
    const random = crypto.randomUUID().replaceAll('-', '');
    const ip = `2001:db8:${random.slice(0, 4)}:${random.slice(4, 8)}:${random.slice(8, 12)}:${random.slice(12, 16)}:${random.slice(16, 20)}:1`;
    const hammer = () =>
      auth.handler(
        new Request('http://localhost:48730/api/auth/sign-in/magic-link', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'http://localhost:48730',
            'x-forwarded-for': ip,
          },
          body: JSON.stringify({ email, callbackURL: '/my' }),
        }),
      );

    const statuses: number[] = [];
    for (let attempt = 0; attempt < 25; attempt += 1) statuses.push((await hammer()).status);

    expect(statuses[0]).not.toBe(429);
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThan(0);
  });
});


describe('operator owner lookup', () => {
  it('normalizes email and reads verification without creating an account', async () => {
    const { auth, authPort } = buildAuth();
    const email = `operator-owner-${crypto.randomUUID()}@example.test`;
    expect(await authPort.findUserByEmail(email)).toBeNull();
    const { internalAdapter } = await auth.$context;
    expect(await internalAdapter.findUserByEmail(email)).toBeNull();
    const owner = await internalAdapter.createUser({ email, name: 'Owner', emailVerified: false }, { method: 'admin' });
    expect(await authPort.findUserByEmail(` ${email.toUpperCase()} `)).toEqual({ userId: owner.id, emailVerified: false });
    await internalAdapter.updateUser(owner.id, { emailVerified: true });
    expect(await authPort.findUserByEmail(email)).toEqual({ userId: owner.id, emailVerified: true });
  });
});

describe('auth email ownership', () => {
  const createTenant = async (db: ReturnType<typeof buildAuth>['db'], label: string) => {
    const tenantId = `tenant-${label}-${crypto.randomUUID()}`;
    await db.insert(tenants).values({
      id: tenantId,
      slug: `${label}-${crypto.randomUUID()}`,
      name: 'Owner',
      createdAt: new Date().toISOString(),
    });
    return tenantId;
  };

  const addMember = async (db: ReturnType<typeof buildAuth>['db'], tenantId: string, userId: string, email: string) => {
    const memberId = `member-owner-${crypto.randomUUID()}`;
    await db.insert(members).values({ id: memberId, tenantId, userId, email, createdAt: new Date().toISOString() });
    return memberId;
  };

  const authRows = async (db: ReturnType<typeof buildAuth>['db'], tenantId: string, to: string) =>
    db.select({
      kind: emailOutboxTable.kind,
      ownerMemberId: emailOutboxTable.ownerMemberId,
      ownerContactId: emailOutboxTable.ownerContactId,
      ownerRecordedAt: emailOutboxTable.ownerRecordedAt,
    }).from(emailOutboxTable)
      .where(sql`${emailOutboxTable.tenantId} = ${tenantId} and ${emailOutboxTable.to} = ${to}`)
      .orderBy(asc(emailOutboxTable.kind));

  const requestAll = async (fixture: ReturnType<typeof buildAuth>, tenantId: string, email: string) => {
    const { auth, authPort } = fixture;
    await authPort.requestMagicLink({
      email,
      callbackURL: 'http://studio.localhost:48730/my',
      tenantId,
      tenantName: 'Studio',
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });
    auth.setResetPasswordDeliveryContext(email, { tenantId, language: 'en', baseUrl: 'http://studio.localhost:48730' });
    await auth.api.requestPasswordReset({
      body: { email, redirectTo: 'http://studio.localhost:48730/reset-password' },
      headers: new Headers({ origin: 'http://studio.localhost:48730', 'x-forwarded-for': `198.51.100.${signUpIpSuffix++}` }),
    });
    auth.setEmailVerificationDeliveryContext(email, { tenantId, language: 'en', baseUrl: 'http://studio.localhost:48730' });
    await auth.api.sendVerificationEmail({
      body: { email, callbackURL: 'http://studio.localhost:48730/login?verification=verified' },
      headers: new Headers({ 'x-forwarded-for': `198.51.100.${signUpIpSuffix++}` }),
    });
    await auth.flushAuthEmails();
  };

  const signedUpUserId = async (fixture: ReturnType<typeof buildAuth>, email: string) => {
    expect((await signUp(fixture.auth, email)).status).toBe(200);
    await fixture.flushEmails();
    const { internalAdapter } = await fixture.auth.$context;
    const found = await internalAdapter.findUserByEmail(email);
    if (found === null) throw new Error('signed-up user not found');
    return found.user.id;
  };

  it('records the workspace member as owner of its magic-link, password-reset and verification emails', async () => {
    const fixture = buildAuth();
    const email = `owner-auth-${crypto.randomUUID()}@together.dev`;
    const userId = await signedUpUserId(fixture, email);
    const tenantId = await createTenant(fixture.db, 'owner-auth');
    const memberId = await addMember(fixture.db, tenantId, userId, `owner-auth-other-${crypto.randomUUID()}@together.dev`);

    await requestAll(fixture, tenantId, email);

    const rows = await authRows(fixture.db, tenantId, normalizeEmail(email));
    expect(rows.map((row) => row.kind)).toEqual(['auth-email-verification', 'auth-magic-link', 'auth-password-reset']);
    for (const row of rows) {
      expect(row).toMatchObject({ ownerMemberId: memberId, ownerContactId: null });
      expect(row.ownerRecordedAt).not.toBeNull();
    }
  });

  it('leaves a magic-link email to an address without an account without an owner', async () => {
    const fixture = buildAuth();
    const email = `owner-none-${crypto.randomUUID()}@together.dev`;
    const tenantId = await createTenant(fixture.db, 'owner-none');

    await fixture.authPort.requestMagicLink({
      email,
      callbackURL: 'http://studio.localhost:48730/my',
      tenantId,
      tenantName: 'Studio',
      language: 'en',
      baseUrl: 'http://studio.localhost:48730',
    });
    await fixture.auth.flushAuthEmails();

    const rows = await authRows(fixture.db, tenantId, normalizeEmail(email));
    expect(rows).toEqual([
      expect.objectContaining({ kind: 'auth-magic-link', ownerMemberId: null, ownerContactId: null }),
    ]);
    expect(rows[0]?.ownerRecordedAt).not.toBeNull();
  });

  it('records and delivers a magic-link email without an owner when the owner lookup fails', async () => {
    const fixture = buildAuth();
    const email = `owner-lookup-failed-${crypto.randomUUID()}@together.dev`;
    const tenantId = await createTenant(fixture.db, 'owner-lookup-failed');
    await fixture.db.execute(sql`ALTER TABLE "user" RENAME TO user_lookup_failed`);
    try {
      await fixture.authPort.requestMagicLink({
        email,
        callbackURL: 'http://studio.localhost:48730/my',
        tenantId,
        tenantName: 'Studio',
        language: 'en',
        baseUrl: 'http://studio.localhost:48730',
      });
      await fixture.auth.flushAuthEmails();
    } finally {
      await fixture.db.execute(sql`ALTER TABLE user_lookup_failed RENAME TO "user"`);
    }

    expect(await authRows(fixture.db, tenantId, normalizeEmail(email))).toEqual([
      expect.objectContaining({ kind: 'auth-magic-link', ownerMemberId: null, ownerContactId: null }),
    ]);
    expect(await fixture.magicLinks.findByEmail(normalizeEmail(email))).not.toBeNull();
  });

  it('records no owner for a user who is a member only of another workspace', async () => {
    const fixture = buildAuth();
    const email = `owner-other-${crypto.randomUUID()}@together.dev`;
    const userId = await signedUpUserId(fixture, email);
    const otherTenantId = await createTenant(fixture.db, 'owner-other');
    await addMember(fixture.db, otherTenantId, userId, email);
    const tenantId = await createTenant(fixture.db, 'owner-requesting');

    await requestAll(fixture, tenantId, email);

    const rows = await authRows(fixture.db, tenantId, normalizeEmail(email));
    expect(rows.map((row) => row.kind)).toEqual(['auth-email-verification', 'auth-magic-link', 'auth-password-reset']);
    for (const row of rows) {
      expect(row).toMatchObject({ ownerMemberId: null, ownerContactId: null });
      expect(row.ownerRecordedAt).not.toBeNull();
    }
    expect(await authRows(fixture.db, otherTenantId, normalizeEmail(email))).toEqual([]);
  });
});
