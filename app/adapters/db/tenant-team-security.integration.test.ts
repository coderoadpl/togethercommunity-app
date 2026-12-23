import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { ok } from '#core/domain/index.js';

import { createAuth, createAuthPort } from '#adapters/auth/create-auth.js';
import { totpCode } from '#adapters/auth/totp-test-helper.js';
import { AUTH_EMAIL_VERIFICATION_PATH, createAuthE2eClient } from '#adapters/auth/e2e-http.js';
import { authorizeTenant } from '#core/server/authorize.js';
import { resolveIdentity } from '#core/server/usecases/resolve-identity.js';
import { addTenantAdmin } from '#core/server/usecases/tenant-team.js';
import { createDevEmailPort } from '#adapters/email/dev.js';

import { createEmailOutboxRepository, createPlatformAuthSendLog } from './email-outbox.js';
import {
  createDevEmailReader,
  createDevMagicLinkReader,
  createMemberRepository,
  createTenantAccessReader,
  createTenantDomainRepository,
  createTenantRepository,
  createTenantTeamRepository,
} from './repositories.js';
import { createSurfaceAssignmentRepository } from './surface-assignment-repository.js';
import { account, passkey, session, tenantAdmins, tenantAuditEvents, tenants, twoFactor, user, verification } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const localSurfaceRouting = { appBaseUrl: 'http://localhost:48730', baseDomain: 'localhost', singleTenantMode: false };

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase(
    'together_team_security_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together',
  );
});

afterAll(async () => { await database?.close(); });

it('activates invitations only after invalidating pre-proof passwords, passkeys, sessions and held two-factor challenges', async () => {
  const clock = { nowIso: () => new Date().toISOString() };
  const ids = { nextId: () => crypto.randomUUID() };
  await database.db.insert(tenants).values([
    { id: 'acme', slug: 'acme', name: 'Acme', createdAt: clock.nowIso() },
    { id: 'studio', slug: 'studio', name: 'Studio', createdAt: clock.nowIso() },
  ]);
  await database.db.insert(user).values([
    { id: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true },
    { id: 'invitee', email: 'invitee@example.test', name: 'Invitee', emailVerified: false },
    { id: 'invitee-other', email: 'other-invitee@example.test', name: 'Other invitee', emailVerified: false },
  ]);
  await database.db.insert(tenantAdmins).values({
    id: 'owner-grant', tenantId: 'acme', userId: 'owner', role: 'owner',
  });
  const team = createTenantTeamRepository(database.db);
  const auth = createAuth(database.db, {
    secret: 'team-security-test-secret-at-least-32-characters',
    baseUrl: 'http://localhost:48730',
    baseDomain: 'localhost',
    singleTenantMode: false,
    trustedOrigins: ['http://localhost:48730', 'http://acme.localhost:48730'],
    secureCookies: false,
    exposeMagicLinks: true,
    emailOutbox: createEmailOutboxRepository(database.db),
    emailSender: { send: async () => ok({ messageId: 'test-message', transport: 'platform' }) },
    authSendLog: createPlatformAuthSendLog(database.db),
    ids,
    clock,
    dispatchEmail: () => undefined,
    defaultTenantName: 'Together',
    google: null,
    activateTeamInvitation: async ({ request, userId, email, occurredAt }) => {
      if (new URL(request.url).hostname !== 'acme.localhost') return;
      await team.activateInvitation('acme', userId, ids.nextId(), {
        id: ids.nextId(), tenantId: 'acme', kind: 'team.admin_activated',
        actorUserId: userId, actorEmail: email, subjectMemberId: null, reason: userId, at: occurredAt,
      });
    },
  });
  const authPort = createAuthPort(auth);
  const authContext = await auth.$context;
  const password = await authContext.password.hash('attacker-password-15');
  await database.db.insert(account).values({
    id: 'invitee-credential', accountId: 'invitee', providerId: 'credential', userId: 'invitee',
    password, updatedAt: new Date(),
  });
  await database.db.insert(session).values({
    id: 'invitee-session', token: 'pre-existing-session-token', userId: 'invitee',
    expiresAt: new Date(Date.now() + 60_000), updatedAt: new Date(),
  });
  const challengeCookies: string[] = [];
  const authHttp = createAuthE2eClient({
    connectUrl: 'http://acme.localhost:48730',
    origin: 'http://acme.localhost:48730',
    request: async (input, init) => {
      const response = await auth.handler(new Request(input, init));
      const challengeCookie = response.headers.getSetCookie()
        .find((entry) => entry.startsWith('better-auth.two_factor='))?.split(';')[0];
      if (challengeCookie !== undefined) challengeCookies.push(challengeCookie);
      return response;
    },
  });
  const enrollment = await auth.api.enableTwoFactor({
    body: { password: 'attacker-password-15' },
    headers: new Headers({
      authorization: 'Bearer pre-existing-session-token',
      origin: 'http://acme.localhost:48730',
    }),
  });
  if (enrollment.method !== 'totp') throw new Error('Expected TOTP enrollment');
  const secret = new URL(enrollment.totpURI).searchParams.get('secret') ?? '';
  const enrolled = await authHttp.verifyTotp('pre-existing-session-token', totpCode(secret));
  expect(enrolled.status).toBe(200);
  expect(await database.db.select().from(twoFactor).where(eq(twoFactor.userId, 'invitee'))).toHaveLength(1);
  const attackerSessionToken = enrolled.token ?? '';
  expect(attackerSessionToken).not.toBe('');
  await database.db.insert(passkey).values({
    id: 'pre-proof-passkey', userId: 'invitee', name: 'Unverified passkey',
    publicKey: 'pre-proof-public-key', credentialID: 'pre-proof-credential',
    counter: 0, deviceType: 'singleDevice', backedUp: false,
  });
  await database.db.insert(verification).values({
    id: 'pending-passkey', identifier: 'pending-passkey',
    value: JSON.stringify({ challenge: 'pending-challenge', userData: { id: 'invitee', name: 'Invitee' } }),
    expiresAt: new Date(Date.now() + 60_000),
  });
  for (const proof of ['totp', 'backup-code']) {
    const challenged = await authHttp.signInEmail({ email: 'invitee@example.test', password: 'attacker-password-15' });
    expect(challenged.status, proof).toBe(200);
    expect(challenged.json, proof).toMatchObject({ twoFactorRedirect: true });
  }
  expect(challengeCookies).toHaveLength(2);
  const heldChallenges = await database.db.select().from(verification).where(eq(verification.value, 'invitee'));
  expect(heldChallenges.filter((entry) => entry.identifier.startsWith('2fa-'))).toHaveLength(2);
  const companionValues = heldChallenges.flatMap(({ identifier }) => [
    { identifier: `2fa-attempts-${identifier}`, value: '1' },
    { identifier: `2fa-otp-${identifier}`, value: 'encrypted-code' },
    { identifier: `magic-link-team:${identifier}`, value: JSON.stringify({ userId: 'invitee', origin: 'http://acme.localhost:48730' }) },
  ]).map((entry) => ({ ...entry, id: ids.nextId(), expiresAt: new Date(Date.now() + 60_000) }));
  await database.db.insert(verification).values([
    ...companionValues,
    { id: 'pre-proof-reset', identifier: 'reset-password:pre-proof', value: 'invitee', expiresAt: new Date(Date.now() + 60_000) },
  ]);
  const pendingIds = ['pending-passkey', 'pre-proof-reset', ...heldChallenges.map((entry) => entry.id), ...companionValues.map((entry) => entry.id)];
  await database.db.insert(passkey).values({
    id: 'unrelated-passkey', userId: 'invitee-other', name: 'Other passkey',
    publicKey: 'unrelated-public-key', credentialID: 'unrelated-credential',
    counter: 0, deviceType: 'singleDevice', backedUp: false,
  });
  await database.db.insert(twoFactor).values({
    id: 'unrelated-two-factor', userId: 'invitee-other', secret: 'unrelated-secret', backupCodes: 'unrelated-backup-codes',
  });
  const unrelatedValues = [
    { id: 'unrelated-challenge', identifier: '2fa-unrelated', value: 'invitee-other' },
    { id: 'unrelated-passkey-challenge', identifier: 'unrelated-passkey-challenge', value: JSON.stringify({ userData: { id: 'invitee-other' } }) },
    { id: 'unrelated-team-marker', identifier: 'magic-link-team:2fa-unrelated', value: JSON.stringify({ userId: 'invitee-other', origin: 'http://acme.localhost:48730' }) },
  ].map((entry) => ({ ...entry, expiresAt: new Date(Date.now() + 60_000) }));
  await database.db.insert(verification).values(unrelatedValues);
  const identityDeps = {
    authPort, ids, clock,
    members: createMemberRepository(database.db),
    tenantAccess: createTenantAccessReader(database.db),
    tenantDomains: createTenantDomainRepository(database.db),
    tenants: createTenantRepository(database.db),
    baseDomain: 'localhost', platformHost: null, singleTenantMode: false,
  };
  const request = { host: 'acme.localhost:48730', tenantHeader: null };
  const owner = await resolveIdentity({
    sessionId: 'owner-session', userId: 'owner', email: 'owner@example.test', name: 'Owner',
    emailVerified: true, image: null,
  }, request, identityDeps);
  if (!owner.ok) throw new Error('Owner identity could not be resolved');
  expect(await addTenantAdmin({ identity: owner.value }, { email: 'invitee@example.test' }, {
    ...identityDeps,
    team,
    surfaceOrigins: { ...localSurfaceRouting, tenantDomains: identityDeps.tenantDomains, surfaceAssignments: createSurfaceAssignmentRepository(database.db) },
  })).toEqual({ ok: true, value: { status: 'invitation_sent' } });
  expect(await team.list('acme')).toContainEqual(expect.objectContaining({
    userId: 'invitee', name: null, role: 'admin', status: 'invited',
  }));
  expect(await database.db.select().from(tenantAuditEvents)
    .where(eq(tenantAuditEvents.kind, 'team.admin_activated'))).toEqual([]);

  const authenticated = await authPort.getAuthenticatedUser(new Headers({
    authorization: `Bearer ${attackerSessionToken}`,
  }));
  expect(authenticated).toMatchObject({ userId: 'invitee', emailVerified: false });
  const identity = await resolveIdentity(authenticated, request, identityDeps);
  if (!identity.ok) throw new Error('Invitee identity could not be resolved');
  expect(identity.value).toMatchObject({ tenantAccess: 'none', staffRole: null });
  for (const capability of ['order:read', 'member:read', 'member:impersonate'] as const) {
    expect(authorizeTenant({ identity: identity.value }, capability))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
  }
  await team.inviteAdmin('studio', 'invitee', 'invitee@example.test', ids.nextId(), {
    id: ids.nextId(), tenantId: 'studio', kind: 'team.admin_invited', actorUserId: 'owner',
    actorEmail: 'owner@example.test', subjectMemberId: null, reason: 'invitee', at: clock.nowIso(),
  });
  const link = await createDevMagicLinkReader(database.db).findByEmail('invitee@example.test');
  expect(link).not.toBeNull();
  const signedIn = await auth.handler(new Request(link?.url ?? ''));
  expect(signedIn.status).toBe(302);
  expect(await team.list('acme')).toContainEqual(expect.objectContaining({
    userId: 'invitee', role: 'admin', status: 'active',
  }));
  expect(await database.db.select().from(tenantAuditEvents)
    .where(eq(tenantAuditEvents.kind, 'team.admin_activated'))).toHaveLength(1);
  expect(await authPort.getAuthenticatedUser(new Headers({
    authorization: 'Bearer pre-existing-session-token',
  }))).toBeNull();
  expect(await database.db.select().from(account).where(eq(account.userId, 'invitee'))).toEqual([]);
  expect(await authPort.getAuthenticatedUser(new Headers({
    authorization: `Bearer ${attackerSessionToken}`,
  }))).toBeNull();
  expect(await database.db.select().from(passkey).where(eq(passkey.userId, 'invitee'))).toEqual([]);
  expect(await database.db.select().from(twoFactor).where(eq(twoFactor.userId, 'invitee'))).toEqual([]);
  expect(await database.db.select().from(verification).where(inArray(verification.id, pendingIds))).toEqual([]);
  expect(await database.db.select().from(passkey).where(eq(passkey.userId, 'invitee-other')))
    .toEqual([expect.objectContaining({ id: 'unrelated-passkey', credentialID: 'unrelated-credential' })]);
  expect(await database.db.select().from(twoFactor).where(eq(twoFactor.userId, 'invitee-other')))
    .toEqual([expect.objectContaining({ id: 'unrelated-two-factor', secret: 'unrelated-secret', backupCodes: 'unrelated-backup-codes' })]);
  expect(await database.db.select().from(verification).where(inArray(verification.id, unrelatedValues.map((entry) => entry.id))))
    .toEqual(expect.arrayContaining(unrelatedValues.map((entry) => expect.objectContaining(entry))));
  expect(await database.db.select({ emailVerified: user.emailVerified }).from(user).where(eq(user.id, 'invitee-other')))
    .toEqual([{ emailVerified: false }]);
  expect(await database.db.select({ emailVerified: user.emailVerified, twoFactorEnabled: user.twoFactorEnabled })
    .from(user).where(eq(user.id, 'invitee'))).toEqual([{ emailVerified: true, twoFactorEnabled: false }]);
  const mailboxOwner = await authPort.getAuthenticatedUser(new Headers({
    authorization: `Bearer ${signedIn.headers.get('set-auth-token') ?? ''}`,
  }));
  const activatedIdentity = await resolveIdentity(mailboxOwner, request, identityDeps);
  if (!activatedIdentity.ok) throw new Error('Activated invitee identity could not be resolved');
  expect(activatedIdentity.value).toMatchObject({ tenantAccess: 'staff', staffRole: 'admin' });
  expect(authorizeTenant({ identity: activatedIdentity.value }, 'order:read')).toMatchObject({ ok: true });
  const heldTotp = await auth.api.verifyTOTP({
    body: { code: totpCode(secret) },
    headers: new Headers({ cookie: challengeCookies[0] ?? '', origin: 'http://acme.localhost:48730' }),
    asResponse: true,
  });
  const heldBackupCode = await auth.api.verifyBackupCode({
    body: { code: enrollment.backupCodes[0] ?? '' },
    headers: new Headers({ cookie: challengeCookies[1] ?? '', origin: 'http://acme.localhost:48730' }),
    asResponse: true,
  });
  for (const completed of [heldTotp, heldBackupCode]) {
    expect(completed.status).toBe(401);
    expect(completed.headers.get('set-auth-token')).toBeNull();
    expect(await authPort.getAuthenticatedUser(new Headers({
      authorization: `Bearer ${completed.headers.get('set-auth-token') ?? ''}`,
    }))).toBeNull();
  }
  expect(await team.list('studio')).toContainEqual(expect.objectContaining({
    userId: 'invitee', status: 'invited',
  }));
  await auth.flushAuthEmails();
});

it('preserves the password and sessions on email verification and activates invitations only on magic-link sign-in', async () => {
  const clock = { nowIso: () => new Date().toISOString() };
  const ids = { nextId: () => crypto.randomUUID() };
  const email = 'mailbox-owner@example.test';
  const origin = 'http://akademia.localhost:48730';
  await database.db.insert(tenants).values({
    id: 'akademia', slug: 'akademia', name: 'Academy', createdAt: clock.nowIso(),
  });
  await database.db.insert(user).values({
    id: 'verification-owner', email: 'verification-owner@example.test', name: 'Owner', emailVerified: true,
  });
  await database.db.insert(tenantAdmins).values({
    id: 'verification-owner-grant', tenantId: 'akademia', userId: 'verification-owner', role: 'owner',
  });
  const team = createTenantTeamRepository(database.db);
  const auth = createAuth(database.db, {
    secret: 'team-verification-test-secret-at-least-32-characters',
    baseUrl: 'http://localhost:48730',
    baseDomain: 'localhost',
    singleTenantMode: false,
    trustedOrigins: ['http://localhost:48730', origin],
    secureCookies: false,
    exposeMagicLinks: true,
    emailOutbox: createEmailOutboxRepository(database.db),
    emailSender: {
      send: async (message) => {
        const sent = await createDevEmailPort(database.db).send(message);
        return sent.ok ? ok({ ...sent.value, transport: 'platform' as const }) : sent;
      },
    },
    authSendLog: createPlatformAuthSendLog(database.db),
    ids,
    clock,
    dispatchEmail: () => undefined,
    defaultTenantName: 'Together',
    google: null,
    activateTeamInvitation: async ({ request, userId, email, occurredAt }) => {
      if (new URL(request.url).origin !== origin) return;
      await team.activateInvitation('akademia', userId, ids.nextId(), {
        id: ids.nextId(), tenantId: 'akademia', kind: 'team.admin_activated',
        actorUserId: userId, actorEmail: email, subjectMemberId: null, reason: userId, at: occurredAt,
      });
    },
  });
  const authPort = createAuthPort(auth);
  const authHttp = createAuthE2eClient({
    connectUrl: origin,
    origin,
    request: async (input, init) => auth.handler(new Request(input, init)),
  });
  auth.setEmailVerificationDeliveryContext(email, { tenantId: 'akademia', language: 'en', baseUrl: origin });
  const signedUp = await authHttp.signUpEmail({
    email, name: 'Mailbox owner', password: 'attacker-password-15',
  });
  expect(signedUp.status).toBe(200);
  const registrantHeaders = new Headers({
    authorization: `Bearer ${signedUp.token ?? ''}`,
  });
  const registrant = await authPort.getAuthenticatedUser(registrantHeaders);
  if (registrant === null) throw new Error('Registrant session was not created');
  expect(registrant).toMatchObject({ email, emailVerified: false });
  await auth.flushAuthEmails();
  const verificationEmail = await createDevEmailReader(database.db).findByRecipient(email);
  expect(verificationEmail?.subject).toBe('Verify your email address');
  const verificationLink = verificationEmail?.text.match(/https?:\/\/\S+/)?.[0] ?? '';
  expect(new URL(verificationLink).pathname).toBe(AUTH_EMAIL_VERIFICATION_PATH);
  const identityDeps = {
    authPort, ids, clock,
    members: createMemberRepository(database.db),
    tenantAccess: createTenantAccessReader(database.db),
    tenantDomains: createTenantDomainRepository(database.db),
    tenants: createTenantRepository(database.db),
    baseDomain: 'localhost', platformHost: null, singleTenantMode: false,
  };
  const tenantRequest = { host: new URL(origin).host, tenantHeader: null };
  const owner = await resolveIdentity({
    sessionId: 'verification-owner-session', userId: 'verification-owner',
    email: 'verification-owner@example.test', name: 'Owner', emailVerified: true, image: null,
  }, tenantRequest, identityDeps);
  if (!owner.ok) throw new Error('Owner identity could not be resolved');
  expect(await addTenantAdmin({ identity: owner.value }, { email }, {
    ...identityDeps, team,
    surfaceOrigins: { ...localSurfaceRouting, tenantDomains: identityDeps.tenantDomains, surfaceAssignments: createSurfaceAssignmentRepository(database.db) },
  })).toEqual({ ok: true, value: { status: 'invitation_sent' } });
  expect(await team.list('akademia')).toContainEqual(expect.objectContaining({
    userId: registrant.userId, role: 'admin', status: 'invited',
  }));
  const verified = await auth.handler(new Request(verificationLink));
  expect(verified.status).toBe(302);
  expect(await authPort.getAuthenticatedUser(registrantHeaders)).toMatchObject({ email, emailVerified: true });
  const passwordSignIn = await authHttp.signInEmail({ email, password: 'attacker-password-15' });
  expect(passwordSignIn.status).toBe(200);
  expect(passwordSignIn.token).not.toBeNull();
  expect(await database.db.select().from(account).where(eq(account.userId, registrant.userId)))
    .toContainEqual(expect.objectContaining({ providerId: 'credential' }));
  const passwordHeaders = new Headers({ authorization: `Bearer ${passwordSignIn.token ?? ''}` });
  const passwordUser = await authPort.getAuthenticatedUser(passwordHeaders);
  const pendingIdentity = await resolveIdentity(passwordUser, tenantRequest, identityDeps);
  if (!pendingIdentity.ok) throw new Error('Pending invitee identity could not be resolved');
  expect(pendingIdentity.value).toMatchObject({ tenantAccess: 'none', staffRole: null });
  expect(authorizeTenant({ identity: pendingIdentity.value }, 'order:read'))
    .toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(await team.list('akademia')).toContainEqual(expect.objectContaining({
    userId: registrant.userId, role: 'admin', status: 'invited',
  }));
  const beforeSignIn = await database.db.select().from(tenantAuditEvents)
    .where(eq(tenantAuditEvents.tenantId, 'akademia'));
  expect(beforeSignIn.filter((event) => event.kind === 'team.admin_activated')).toHaveLength(0);
  const invitationLink = await createDevMagicLinkReader(database.db).findByEmail(email);
  const signedIn = await auth.handler(new Request(invitationLink?.url ?? ''));
  expect(signedIn.status).toBe(302);
  const mailboxOwner = await authPort.getAuthenticatedUser(new Headers({
    authorization: `Bearer ${signedIn.headers.get('set-auth-token') ?? ''}`,
  }));
  expect(mailboxOwner).toMatchObject({ email, emailVerified: true });
  const identity = await resolveIdentity(mailboxOwner, tenantRequest, identityDeps);
  if (!identity.ok) throw new Error('Mailbox owner identity could not be resolved');
  expect(identity.value).toMatchObject({ tenantAccess: 'staff', staffRole: 'admin' });
  expect(authorizeTenant({ identity: identity.value }, 'order:read')).toMatchObject({ ok: true });
  expect(await team.list('akademia')).toContainEqual(expect.objectContaining({
    userId: registrant.userId, role: 'admin', status: 'active',
  }));
  const auditEvents = await database.db.select().from(tenantAuditEvents)
    .where(eq(tenantAuditEvents.tenantId, 'akademia'));
  expect(auditEvents.filter((event) => event.kind === 'team.admin_activated')).toHaveLength(1);
  expect(await authPort.getAuthenticatedUser(registrantHeaders)).toMatchObject({ email, emailVerified: true });
  expect(await authPort.getAuthenticatedUser(passwordHeaders)).toMatchObject({ email, emailVerified: true });
  expect(await database.db.select().from(account).where(eq(account.userId, registrant.userId)))
    .toContainEqual(expect.objectContaining({ providerId: 'credential' }));
  await auth.flushAuthEmails();
});
