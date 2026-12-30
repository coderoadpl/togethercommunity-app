import { createHash, createHmac } from 'node:crypto';

import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  BETTER_AUTH_PASSWORD_VERIFY_PATH, BETTER_AUTH_SIGN_UP_PATH, BETTER_AUTH_TWO_FACTOR_ENABLE_PATH, BETTER_AUTH_TWO_FACTOR_TOTP_PATH,
} from '#adapters/auth/create-auth.js';
import { generateOidcSigningKey, loadOidcSigningKeys } from '#adapters/auth/oauth2-signing.js';
import { encodeSessionAuthentication } from '#adapters/auth/session-authentication.js';
import { totpCode } from '#adapters/auth/totp-test-helper.js';
import { closeDb, createDb, type Db } from '#adapters/db/client.js';
import { session, tenantAdmins, tenantDomains, tenants, user } from '#adapters/db/schema.js';
import { deleteFixtureDomain, verifyFixtureEmail } from '#adapters/db/oidc-activation-test-fixtures.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import {
  PLATFORM_SIGN_IN_CLIENT_ROUTES, SIGN_IN_CLIENT_ACTIVATION_ROUTES, SIGN_IN_CLIENT_ROUTES, signInClientCredentialSchema,
} from '#core/contract/index.js';
import { platformSignInClientsPendingOutputSchema, signInClientActivationRequestOutputSchema } from '#core/contract/sign-in-client-activation.js';
import { OAUTH2_ROUTES } from '#core/contract/oauth2.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema, type Env } from './env.js';

const base = 'http://start.localhost';
const authSecret = 'test-activation-auth-secret-at-least-32-characters';
const signedSession = (token: string) => {
  const signature = createHmac('sha256', authSecret).update(token).digest('base64');
  return `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
};
const nextId = () => crypto.randomUUID();
let db: Db;
let close: (() => Promise<void>) | undefined;
let databaseUrl: string;

beforeAll(async () => {
  databaseUrl = z.string().url().parse(process.env['DATABASE_URL']);
  if (process.env['TOGETHER_TEST_DATABASE_TEMPLATE'] === undefined) {
    db = createDb('node-postgres', databaseUrl);
    close = () => closeDb(db);
  } else {
    const testDatabase = await createTestDatabase('together_sign_in_activation', databaseUrl);
    db = testDatabase.db;
    close = testDatabase.close;
    databaseUrl = testDatabase.url;
  }
});
afterAll(async () => { await close?.(); });

let signingKeys: ReturnType<typeof loadOidcSigningKeys> | undefined;
const lifecycleSigning = () => signingKeys ??= generateOidcSigningKey().then((key) => loadOidcSigningKeys(JSON.stringify([key])));

const scenario = async (test: (tx: Db) => Promise<void>) => {
  const rollback = new Error('Discard sign-in activation test data');
  try {
    await db.transaction(async (tx) => {
      await test(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
};

const fixture = async (tx: Db) => {
  const oidcSigning = await lifecycleSigning();
  const initialTime = Date.now();
  let time = initialTime;
  const clock = { nowIso: () => new Date(time).toISOString() };
  const tenantId = nextId();
  const slug = `activation-${nextId()}`;
  const host = `${nextId()}.example.test`;
  const redirectUri = `https://${host}/Return%2Fvalue`;
  const workspaceOrigin = `http://${slug}.localhost`;
  await tx.insert(tenants).values({ id: tenantId, slug, name: 'Activation workspace', createdAt: clock.nowIso() });
  const signInProofs = new Map<string, string>();
  const startSession = async (userId: string, created = time) => {
    const token = nextId();
    const sessionId = nextId();
    await tx.insert(session).values({
      id: sessionId, token, userId, createdAt: new Date(created), updatedAt: new Date(created),
      expiresAt: new Date(created + 86_400_000),
    });
    signInProofs.set(token, `better-auth.recent_authentication=${encodeSessionAuthentication({
      sessionId, at: new Date(created).toISOString(), factor: 'password',
    }, authSecret)}`);
    return token;
  };
  const actor = async (created = initialTime, emailVerified = true) => {
    const id = nextId();
    const email = `${id}@example.test`;
    await tx.insert(user).values({ id, name: 'Activation user', email, emailVerified });
    return { id, email, token: await startSession(id, created) };
  };
  const owner = await actor();
  const operator = await actor();
  const stale = await actor(initialTime - 900_001);
  const unverified = await actor(initialTime, false);
  await tx.insert(tenantAdmins).values({ id: nextId(), tenantId, userId: owner.id, role: 'owner' });
  const resolveTxt = vi.fn<(name: string) => Promise<readonly string[]>>().mockResolvedValue([]);
  const env = {
    NODE_ENV: 'test', DATABASE_URL: databaseUrl, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: base,
    APP_BASE_DOMAIN: 'localhost', BETTER_AUTH_SECRET: authSecret,
    SIGN_IN_CLIENT_HOSTS: `${tenantId}=${host}`, OIDC_PROVIDER: 'enabled', OIDC_SIGNING_KEYS: 'lifecycle-only-fixture',
    PLATFORM_OWNER_EMAILS: [operator.email, owner.email, stale.email, unverified.email].join(','),
  };
  const setup = (overrides: Partial<Pick<Env, 'OIDC_PROVIDER' | 'OIDC_HOST_ATTESTATION' | 'PLATFORM_OWNER_EMAILS'>> & {
    SIGN_IN_CLIENT_HOSTS?: string; OIDC_SELF_APPROVAL_CLIENT_IDS?: string;
  } = {}) => {
    const deps = createDeps({ ...envSchema.parse({ ...env, ...overrides }), oidcSigning }, { db: tx, clock });
    deps.signInClientActivation.hostControlResolver = { resolveTxt };
    return deps;
  };
  const deps = setup();
  const app = buildApp(deps);
  const callPath = (path: string, token: string, options: { app?: typeof app; body?: unknown; origin?: string; cookie?: string; bearer?: boolean } = {}) => {
    const platformPath = path.startsWith('/api/platform/');
    const target = platformPath ? new URL(deps.oauth2?.issuer ?? base).origin : workspaceOrigin;
    return (options.app ?? app).request(`${target}${path}`, {
      method: path === PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientsPending.path ? 'GET' : 'POST',
      headers: { host: new URL(target).host, origin: options.origin ?? (platformPath ? base : target),
        ...(options.cookie !== undefined ? { cookie: options.cookie } : options.bearer === true || (options.origin === undefined && !platformPath)
          ? { authorization: `Bearer ${token}` }
          : { cookie: `${signedSession(token)}; ${signInProofs.get(token) ?? ''}` }),
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
  };
  const registered = await callPath(SIGN_IN_CLIENT_ROUTES.signInClientCreate.path, owner.token, {
    body: { name: 'External application', redirectUris: [redirectUri] },
    origin: workspaceOrigin,
  });
  expect(registered.status).toBe(201);
  const { client: { id } } = await output(registered, signInClientCredentialSchema);
  const call = (path: string, token: string, options?: Parameters<typeof callPath>[2]) => callPath(path.replace(':id', id), token, options);
  const advance = (ms: number) => { time += ms; };
  const readClient = () => tx.query.signInClients.findFirst({ where: (table, { eq }) => eq(table.clientId, id) });
  const readEvents = () => tx.query.signInClientEvents.findMany({ where: (table, { eq }) => eq(table.clientId, id) });
  const readAudits = () => tx.query.platformAuditEvents.findMany({ where: (table, { eq }) => eq(table.actorUserId, owner.id) });
  return { id, tenantId, slug, host, app, issuer: deps.oauth2?.issuer, redirectUri, owner, operator, stale, unverified, setup, resolveTxt, call, advance, startSession, clock, readClient, readEvents, readAudits };
};

const activationRequest = SIGN_IN_CLIENT_ACTIVATION_ROUTES.signInClientActivationRequest.path;
const activationCheck = SIGN_IN_CLIENT_ACTIVATION_ROUTES.signInClientActivationCheck.path;
const pending = PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientsPending.path;
const approve = PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientApprove.path;
const reject = PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientReject.path;
const attest = PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientAttestHost.path;

const output = async <T>(response: Response, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T> =>
  schema.parse(z.object({ ok: z.literal(true), data: z.unknown() }).parse(await response.json()).data);

const reasonIs = async (response: Response, status: number, reason: string): Promise<void> => {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ ok: false, error: { details: { reason } } });
};

it('uses one immutable workspace ID pair to register, activate, authorize and suspend', () => scenario(async (tx) => {
  const f = await fixture(tx);
  expect(f.tenantId).not.toBe(f.slug);
  const issued = await f.call(activationRequest, f.owner.token);
  expect(issued.status).toBe(200);
  const challenge = await output(issued, signInClientActivationRequestOutputSchema);
  f.resolveTxt.mockResolvedValue([challenge.txtValue]);
  expect((await f.call(activationCheck, f.owner.token)).status).toBe(200);
  await reasonIs(await f.call(approve, f.operator.token, { bearer: true }), 409, 'reauthentication_required');
  expect((await f.call(approve, f.operator.token)).status).toBe(200);

  const origin = new URL(z.string().parse(f.issuer)).origin;
  const url = new URL(OAUTH2_ROUTES.authorize.path, origin);
  url.search = new URLSearchParams({ client_id: f.id, redirect_uri: f.redirectUri, response_type: 'code', scope: 'openid',
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update('a'.repeat(43)).digest('base64url'),
    nonce: 'one-time nonce', state: 'test state' }).toString();
  const sessionHeaders = { headers: { cookie: signedSession(f.owner.token) } };
  const authorized = await f.app.request(url, sessionHeaders);
  expect(authorized.status).toBe(302);
  expect(new URL(z.string().parse(authorized.headers.get('location')), origin).pathname).toBe('/oauth/consent');
  const suspended = await buildApp(f.setup({ SIGN_IN_CLIENT_HOSTS: '' })).request(url, sessionHeaders);
  expect(suspended.status).toBe(302);
  expect(suspended.headers.get('location')).toBe('/oauth/error?code=invalid_client');
  expect(await f.readClient()).toMatchObject({ state: 'active' });
}));

it('returns a one-time challenge, re-resolves TXT at approval and audits an exact-client waiver', () => scenario(async (tx) => {
  const f = await fixture(tx);
  expect((await f.call(activationRequest, f.owner.token, { origin: 'https://other.example.test' })).status).toBe(403);
  expect((await f.call(activationRequest, f.operator.token)).status).toBe(403);
  const issued = await f.call(activationRequest, f.owner.token);
  expect(issued.status).toBe(200);
  expect(issued.headers.get('cache-control')).toBe('no-store');
  const challenge = await output(issued, signInClientActivationRequestOutputSchema);
  expect(challenge.txtName).toBe(`_together-sign-in.${f.host}`);
  const row = await f.readClient();
  expect(row?.hostChallengeHash).toBeTruthy();
  expect(Date.parse(row?.hostChallengeExpiresAt ?? '')).toBe(Date.parse(challenge.expiresAt));
  expect(JSON.stringify(row)).not.toContain(challenge.txtValue);
  f.resolveTxt.mockResolvedValue([` ${challenge.txtValue}`]);
  await reasonIs(await f.call(activationCheck, f.owner.token), 409, 'host_control_lost');
  f.resolveTxt.mockResolvedValue([challenge.txtValue]);
  const checked = await f.call(activationCheck, f.owner.token);
  expect(checked.status).toBe(200);
  expect(await checked.text()).not.toContain(challenge.txtValue);
  const queued = await output(await f.call(pending, f.operator.token), platformSignInClientsPendingOutputSchema);
  expect(queued.clients).toContainEqual({
    id: f.id, workspaceSlug: f.slug, redirectHost: f.host, name: 'External application', redirectUris: [f.redirectUri], hostProofMethod: 'dns_txt',
  });
  await reasonIs(await f.call(approve, f.stale.token), 409, 'reauthentication_required');
  expect((await f.call(approve, f.unverified.token)).status).toBe(403);
  await reasonIs(await f.call(approve, f.owner.token, {
    app: buildApp(f.setup({ OIDC_SELF_APPROVAL_CLIENT_IDS: `sc_${'A'.repeat(22)}` })),
  }), 403, 'self_approval_forbidden');
  await reasonIs(await f.call(approve, f.operator.token, { app: buildApp(f.setup({ SIGN_IN_CLIENT_HOSTS: '' })) }), 409, 'host_unavailable');
  f.resolveTxt.mockResolvedValue([]);
  await reasonIs(await f.call(approve, f.operator.token), 409, 'host_control_lost');
  f.resolveTxt.mockResolvedValue([challenge.txtValue]);
  const activated = await f.call(approve, f.owner.token, { app: buildApp(f.setup({ OIDC_SELF_APPROVAL_CLIENT_IDS: f.id })) });
  expect(activated.status).toBe(200);
  expect(await activated.json()).toMatchObject({ data: { client: { state: 'active', redirectUris: [f.redirectUri] } } });
  expect(f.resolveTxt.mock.calls).toEqual(Array.from({ length: 4 }, () => [challenge.txtName]));
  expect(await f.readAudits()).toEqual([expect.objectContaining({ action: 'sign-in-client:activate', detail: expect.stringContaining('"selfApprovalWaived":true') })]);
  expect(JSON.stringify(await f.readEvents())).not.toContain(challenge.txtValue);
}));

it('keeps the mounted lifecycle dormant and gates attestation, rejection and fresh re-approval independently', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const disabled = buildApp(f.setup({ OIDC_PROVIDER: 'disabled', OIDC_HOST_ATTESTATION: 'enabled' }));
  const discovery = await disabled.request(`${base}/api/oauth2/.well-known/openid-configuration`);
  expect(discovery.status).toBe(404);
  const notFound = await discovery.json();
  for (const path of [activationRequest, activationCheck, pending, approve, reject, attest]) {
    const body = path === attest ? { reason: 'The DNS provider cannot publish TXT records' } : undefined;
    const response = await f.call(path, f.owner.token, { app: disabled, body });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(notFound);
  }
  expect(f.resolveTxt).not.toHaveBeenCalled();
  const body = { reason: 'The DNS provider cannot publish TXT records' };
  await reasonIs(await f.call(attest, f.operator.token, { body }), 403, 'attestation_disabled');
  const attestationApp = buildApp(f.setup({ OIDC_HOST_ATTESTATION: 'enabled' }));
  expect((await f.call(attest, f.operator.token, { app: attestationApp, body, origin: 'https://other.example.test' })).status).toBe(403);
  expect((await f.call(attest, f.operator.token, { app: attestationApp, body: { reason: 'too short' } })).status).toBe(400);
  expect((await f.call(attest, f.operator.token, { app: attestationApp, body })).status).toBe(200);
  expect(await f.readEvents()).toContainEqual(expect.objectContaining({ kind: 'host_attested', detail: body.reason, actorUserId: f.operator.id }));
  await reasonIs(await f.call(approve, f.operator.token), 403, 'attestation_disabled');
  await reasonIs(await f.call(approve, f.operator.token, { app: attestationApp }), 409, 'attestation_session_reused');
  expect((await f.call(reject, f.operator.token, { app: attestationApp })).status).toBe(200);
  expect(await f.readClient()).toMatchObject({ hostVerifiedAt: null, hostProofMethod: null, hostChallengeHash: null });
  await reasonIs(await f.call(approve, f.operator.token, { app: attestationApp }), 409, 'host_not_verified');
  f.advance(1);
  expect((await f.call(attest, f.operator.token, { app: attestationApp, body })).status).toBe(200);
  f.advance(1);
  const freshToken = await f.startSession(f.operator.id);
  expect((await f.call(approve, freshToken, { app: attestationApp })).status).toBe(200);
  expect(await f.readClient()).toMatchObject({ state: 'active', hostProofMethod: 'operator_attested' });
  expect(f.resolveTxt).not.toHaveBeenCalled();
}));

it('preserves operator attestation and its queue entry when an owner requests a replacement challenge', () => scenario(async (tx) => {
  const f = await fixture(tx);
  expect((await f.call(activationRequest, f.owner.token)).status).toBe(200);
  const app = buildApp(f.setup({ OIDC_HOST_ATTESTATION: 'enabled' }));
  const body = { reason: 'The DNS provider cannot publish TXT records' };
  expect((await f.call(attest, f.operator.token, { app, body })).status).toBe(200);
  const attested = await f.readClient();
  const events = await f.readEvents();
  expect(attested).toMatchObject({ state: 'pending_activation', hostProofMethod: 'operator_attested', pendingHostVerifiedAt: expect.any(String) });

  await reasonIs(await f.call(activationRequest, f.owner.token, { app }), 409, 'client_not_pending');
  expect(await f.readClient()).toEqual(attested);
  expect(await f.readEvents()).toEqual(events);
  const queued = await output(await f.call(pending, f.operator.token, { app }), platformSignInClientsPendingOutputSchema);
  expect(queued.clients).toContainEqual({
    id: f.id, workspaceSlug: f.slug, redirectHost: f.host, name: 'External application', redirectUris: [f.redirectUri], hostProofMethod: 'operator_attested',
  });
}));

it('rechecks the host exclusion at request and approval and never resolves expired challenges', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const domain = { id: nextId(), tenantId: f.tenantId, domain: f.host, kind: 'custom' as const, verified: true, createdAt: new Date().toISOString() };
  await tx.insert(tenantDomains).values(domain);
  await reasonIs(await f.call(activationRequest, f.owner.token), 409, 'host_unavailable');
  await deleteFixtureDomain(tx, f.tenantId, domain.id);
  const challenge = await output(await f.call(activationRequest, f.owner.token), signInClientActivationRequestOutputSchema);
  f.resolveTxt.mockResolvedValue([challenge.txtValue]);
  expect((await f.call(activationCheck, f.owner.token)).status).toBe(200);
  await tx.insert(tenantDomains).values(domain);
  await reasonIs(await f.call(approve, f.operator.token), 409, 'host_unavailable');
  await reasonIs(await f.call(activationCheck, f.owner.token), 409, 'host_unavailable');
  await deleteFixtureDomain(tx, f.tenantId, domain.id);
  f.advance(72 * 60 * 60 * 1000);
  await reasonIs(await f.call(activationCheck, f.owner.token), 409, 'challenge_expired');
  expect(f.resolveTxt).toHaveBeenCalledTimes(1);
  expect(await f.readClient()).toMatchObject({ state: 'pending_activation', hostProofMethod: 'dns_txt' });
  const replacement = await output(await f.call(activationRequest, f.owner.token), signInClientActivationRequestOutputSchema);
  expect(replacement.txtValue).not.toBe(challenge.txtValue);
  expect(await f.readClient()).toMatchObject({ state: 'pending_activation', pendingHostVerifiedAt: null, hostVerifiedAt: null, hostProofMethod: null });
  await reasonIs(await f.call(activationCheck, f.owner.token), 409, 'host_control_lost');
  f.resolveTxt.mockResolvedValue([replacement.txtValue]);
  expect((await f.call(activationCheck, f.owner.token)).status).toBe(200);
}));

it('accepts fresh password evidence for its own session only and requires TOTP once MFA is enabled', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const email = `${nextId()}@example.test`;
  const password = 'fixture-password-for-platform-approval';
  const deps = f.setup({ PLATFORM_OWNER_EMAILS: email });
  const app = buildApp(deps);
  const auth = (path: string, body: unknown, cookie?: string) => app.request(`${base}${path}`, {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json', ...(cookie === undefined ? {} : { cookie }) },
    body: JSON.stringify(body),
  });
  const cookies = (response: Response, field: string) => z.string().parse(response.headers.getSetCookie()
    .find((line) => line.includes(`.${field}=`))?.split(';')[0]);
  const signup = await auth(BETTER_AUTH_SIGN_UP_PATH, { email, password, name: 'Platform operator' });
  expect(signup.status).toBe(200);
  const { token: initialToken, user: { id: userId } } = z.object({ token: z.string(), user: z.object({ id: z.string() }) }).parse(await signup.json());
  await verifyFixtureEmail(tx, userId);
  const initialCookie = cookies(signup, 'session_token');
  const list = (cookie: string) => f.call(pending, '', { app, cookie });
  await reasonIs(await list(initialCookie), 409, 'reauthentication_required');
  f.advance(16 * 60 * 1000);
  await reasonIs(await list(initialCookie), 409, 'reauthentication_required');
  const verified = await auth(BETTER_AUTH_PASSWORD_VERIFY_PATH, { password }, initialCookie);
  expect(verified.status).toBe(200);
  const passwordProof = cookies(verified, 'recent_authentication');
  expect((await list(`${initialCookie}; ${passwordProof}`)).status).toBe(200);
  const anotherToken = await f.startSession(userId, Date.parse(f.clock.nowIso()) - 16 * 60 * 1000);
  const anotherSession = signedSession(anotherToken);
  await reasonIs(await list(`${anotherSession}; ${passwordProof}`), 409, 'reauthentication_required');
  const sessionIdOf = async (token: string) => z.string().parse((await tx.query.session.findFirst({ where: (table, { eq }) => eq(table.token, token) }))?.id);
  const evidence = new Headers({ cookie: `${initialCookie}; ${passwordProof}` });
  expect(await deps.sessionAuthentication.read(evidence, await sessionIdOf(initialToken))).toBe(f.clock.nowIso());
  expect(await deps.sessionAuthentication.read(evidence, await sessionIdOf(anotherToken))).toBeNull();

  const enabled = await auth(BETTER_AUTH_TWO_FACTOR_ENABLE_PATH, { password }, initialCookie);
  expect(enabled.status).toBe(200);
  const { totpURI } = z.object({ totpURI: z.string().url() }).parse(await enabled.json());
  const secret = z.string().min(1).parse(new URL(totpURI).searchParams.get('secret'));
  const enrolled = await auth(BETTER_AUTH_TWO_FACTOR_TOTP_PATH, { code: totpCode(secret) }, initialCookie);
  expect(enrolled.status).toBe(200);
  const mfaCookie = cookies(enrolled, 'session_token');
  await reasonIs(await list(`${mfaCookie}; ${passwordProof}`), 409, 'reauthentication_required');
  const passwordOnly = await auth(BETTER_AUTH_PASSWORD_VERIFY_PATH, { password }, mfaCookie);
  expect(passwordOnly.status).toBe(200);
  expect(passwordOnly.headers.getSetCookie().some((line) => line.includes('.recent_authentication='))).toBe(false);
  const steppedUp = await auth(BETTER_AUTH_TWO_FACTOR_TOTP_PATH, { code: totpCode(secret) }, mfaCookie);
  expect(steppedUp.status).toBe(200);
  expect((await list(`${mfaCookie}; ${cookies(steppedUp, 'recent_authentication')}`)).status).toBe(200);
}));
