import type { ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { en } from '../apps/web/src/i18n/en.js';
import { oauthEn } from '../apps/web/src/i18n/oauth.en.js';

import { generate } from 'otplib';
import pg from 'pg';
import { chromium, type Browser, type BrowserContext, type Page, type Request, type Response, type Route } from 'playwright-core';
import { z } from 'zod';

import { AUTH_POLICY, BETTER_AUTH_SIGN_OUT_PATH, BETTER_AUTH_SIGN_UP_PATH } from '#adapters/auth/create-auth.js';
import {
  AUTH_EMAIL_SIGN_IN_PATH,
  AUTH_EMAIL_VERIFICATION_PATH,
  AUTH_GOOGLE_CALLBACK_PATH,
  AUTH_MAGIC_LINK_VERIFICATION_PATH,
  AUTH_ONE_TAP_CALLBACK_PATH,
  AUTH_PASSKEY_AUTHENTICATION_PATH,
  AUTH_SOCIAL_SIGN_IN_PATH,
  AUTH_TOTP_ENROLLMENT_PATH,
  AUTH_TOTP_VERIFICATION_PATH,
  createAuthE2eClient,
  emptySecureSessionCookieHeader,
  sessionCookieOf,
  type AuthE2eTransport,
} from '#adapters/auth/e2e-http.js';
import { uniqueTestDatabaseName } from '#adapters/db/test-database-name.js';
import { generateOidcSigningKey } from '#adapters/auth/oauth2-signing.js';
import { createSignInClientCrypto } from '#adapters/auth/sign-in-client-crypto.js';
import { closeDb, createDb } from '#adapters/db/client.js';
import { activateOAuthFixtureClient } from '#adapters/db/oidc-activation-test-fixtures.js';
import { createSignInClientRepository } from '#adapters/db/sign-in-clients.js';
import { API_KEY_HEADER, API_PATHS, TENANT_HEADER, apiKeysApplicationCreateOutputSchema, entitlementContracts } from '#core/contract/index.js';
import { DEMO_SEED_PASSWORD, SMOKE_TENANT_COURSE_PRODUCT_ID, SMOKE_TENANT_CREATOR_EMAIL, SMOKE_TENANT_ID, SMOKE_TENANT_MEMBER_EMAIL, SMOKE_TENANT_SLUG } from '#core/domain/index.js';

import {
  bootServer,
  delay,
  ephemeralPort,
  readServerOutput,
  killServer,
  rootDir,
  run,
  tsxBin,
} from './server-harness.js';
import { assertSafeE2eDatabaseReset, resolveE2eDatabaseUrl } from './e2e-config.js';
import { continueWithIdentifier, requestMagicLink, signInWithPassword } from './login-flow.js';
import { passwordFixture } from './password-fixture.js';
import { createAuthE2eTransport } from './auth-e2e-transport.js';
import { prepareAttributionPurchase, prepareWelcomePurchases, restrictBrowserToLocalRequests, runAttributionPurchase, runSignedOutDownloadReturn, runWelcomePurchases } from './purchase-welcome-e2e.js';
import { prepareCheckoutAnalytics, runCheckoutAnalyticsNavigation } from './checkout-analytics-e2e.js';
import { runFurgonetkaCheckoutNavigation } from './furgonetka-e2e.js';
import { runEmailChangePath } from './email-change-e2e.js';
import { createGoogleSigner, GOOGLE_FAKE_FAILURE_MARKER, GOOGLE_FAKE_SERVER_ENTRY, googleFakeEnv, installGoogleBrowserFake } from './google-fake.js';

const viteBin = join(rootDir, 'node_modules/.bin/vite');
const chromeExecutablePath = process.env['PLAYWRIGHT_CHROME_EXECUTABLE_PATH'];
const launchBrowser = () => chromium.launch(chromeExecutablePath ? { executablePath: chromeExecutablePath, headless: true } : { headless: true });
const entitlementProofOnly = process.argv.includes('--entitlement-proof');
const loopbackProof = entitlementProofOnly && process.argv.length === 3 && process.argv[2] === '--entitlement-proof';
const loopbackReadyLine = 'auth-e2e: verified loopback listener';
const E2E_CLIENT_ADDRESS_HEADER = 'x-auth-e2e-client';
let openedClients = 0;
const nextClientHeaders = (): Record<string, string> => {
  openedClients += 1;
  return { [E2E_CLIENT_ADDRESS_HEADER]: `192.0.2.${openedClients}` };
};
const E2E_DB = uniqueTestDatabaseName('together_auth_e2e');
const webDistPath = `dist/${E2E_DB}`;
const webDistDir = join(rootDir, webDistPath);
const baseDatabaseUrl = resolveE2eDatabaseUrl(process.env);
assertSafeE2eDatabaseReset(baseDatabaseUrl, E2E_DB, process.env);
const e2eUrlObject = new URL(baseDatabaseUrl);
if (loopbackProof && (
  baseDatabaseUrl !== process.env['DATABASE_URL'] || process.env['E2E_DATABASE_URL'] !== undefined
  || process.env['E2E_ALLOW_REMOTE_DATABASE_RESET'] !== undefined
  || e2eUrlObject.protocol !== 'postgres:' || e2eUrlObject.hostname !== '127.0.0.1' || e2eUrlObject.port === ''
  || e2eUrlObject.search !== '' || e2eUrlObject.hash !== ''
)) {
  throw new Error('Loopback entitlement proof requires an explicit local database');
}
e2eUrlObject.pathname = `/${E2E_DB}`;
const e2eDatabaseUrl = e2eUrlObject.toString();
class E2eFailure extends Error {}
function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new E2eFailure(message);
}
const assertNoSessionToken = (
  response: { status: number; header: (name: string) => string | undefined; json: unknown },
  label: string,
): void => {
  assert(response.status === 200, `${label} answered ${response.status}`);
  assert(response.header('set-auth-token') === undefined, `${label} response carried a set-auth-token header`);
  assert(
    !(response.header('access-control-expose-headers') ?? '').toLowerCase().includes('set-auth-token'),
    `${label} response exposed set-auth-token`,
  );
  const body = z.object({
    token: z.unknown().optional(),
    session: z.object({ token: z.unknown().optional() }).optional(),
  }).parse(response.json);
  assert(body.token === undefined && body.session?.token === undefined, `${label} response body carried the session token`);
};
const assertNoBrowserSessionToken = async (response: Response, label: string): Promise<void> => {
  const headers = await response.allHeaders();
  assertNoSessionToken(
    { status: response.status(), header: (name) => headers[name], json: await response.json() },
    label,
  );
};
const authResponse = (page: Page, path: string): Promise<Response> => page.waitForResponse(
  (response) => new URL(response.url()).pathname.endsWith(path) && response.request().method() === 'POST',
  { timeout: 15000 },
);
const setupDatabase = async (adminUrl: string): Promise<void> => {
  const client = new pg.Client({ connectionString: adminUrl });
  try {
    await client.connect();
    await client.query(`CREATE DATABASE ${E2E_DB}`);
  } catch (cause) {
    throw new E2eFailure(
      `Could not prepare the auth-e2e database "${E2E_DB}". Is the dev Postgres up (pnpm run db:up)?\n${String(cause)}`,
    );
  } finally {
    await client.end();
  }
};

const dropDatabase = async (adminUrl: string): Promise<void> => {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${E2E_DB} WITH (FORCE)`);
  } finally {
    await client.end();
  }
};

const migrateAndSeed = async (databaseUrl: string): Promise<void> => {
  const migrate = await run(tsxBin, ['adapters/db/migrate.ts'], { DATABASE_URL: databaseUrl });
  assert(migrate.code === 0, `Migration failed:\n${migrate.stdout}${migrate.stderr}`);
  const seed = await run(tsxBin, ['adapters/db/seed.ts'], { DATABASE_URL: databaseUrl });
  assert(seed.code === 0, `Seed failed:\n${seed.stdout}${seed.stderr}`);
};

const removeRedundantSeededSubdomain = async (databaseUrl: string): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  try {
    await client.connect();
    const database = await client.query(`SELECT 1 FROM pg_database
      WHERE datname = $1 AND datname = current_database() AND pg_get_userbyid(datdba) = current_user`, [E2E_DB]);
    assert(database.rowCount === 1, 'Expected the new auth E2E database');
    const removed = await client.query(`DELETE FROM tenant_domains
      WHERE id = $1 AND tenant_id = $2 AND domain = $3 AND kind = 'subdomain' AND verified = true
        AND EXISTS (SELECT 1 FROM tenants WHERE id = $2 AND slug = $4)
        AND (SELECT count(*) FROM tenant_domains WHERE domain = $3) = 1`,
    [`domain-${SMOKE_TENANT_SLUG}`, SMOKE_TENANT_ID, `${SMOKE_TENANT_SLUG}.localhost`, SMOKE_TENANT_SLUG]);
    assert(removed.rowCount === 1, 'Expected exactly one redundant seeded auth E2E subdomain');
  } finally {
    await client.end();
  }
};

const buildWeb = async (): Promise<void> => {
  const build = await run(viteBin, [
    'build', '--config', 'apps/web/vite.config.ts', '--outDir', webDistDir,
  ], {});
  assert(build.code === 0, `Web build failed:\n${build.stdout}${build.stderr}`);
};

const enrollmentSchema = z.object({
  totpURI: z.string(),
  backupCodes: z.array(z.string()),
});
const sessionSchema = z.object({
  user: z.object({ email: z.string(), twoFactorEnabled: z.boolean().nullish() }),
});
const devEmailSchema = z.object({
  ok: z.literal(true),
  data: z.object({ email: z.object({ text: z.string() }).nullable() }),
});

const searchKeys = (url: URL): string => [...url.searchParams.keys()].sort().join(',');

const runPasswordResetPath = async (
  transport: AuthE2eTransport,
  webBaseUrl: string,
): Promise<void> => {
  const email = 'password-reset-e2e@together.dev';
  const oldPassword = passwordFixture('old-password');
  const newPassword = passwordFixture('new-password');
  const returnTo = '/my/courses/course-acme/lessons/lesson-acme-intro?tab=notes&page=2';
  const auth = createAuthE2eClient(transport);
  const signUp = await auth.signUpEmail({ name: 'Password Reset E2E', email, password: oldPassword });
  assert(signUp.status < 400, `reset sign-up failed (HTTP ${signUp.status}): ${JSON.stringify(signUp.json)}`);
  const priorSession = signUp.token;
  assert(priorSession !== null, 'reset sign-up did not return a session token');

  let browser: Browser | null = null;
  try {
    browser = await launchBrowser();
    const context = await browser.newContext({ extraHTTPHeaders: nextClientHeaders() });
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    await page.goto(`${webBaseUrl}/forgot-password?${new URLSearchParams({ returnTo }).toString()}`, { waitUntil: 'networkidle' });
    await page.getByTestId('forgot-password-email').fill(email);
    await page.getByTestId('forgot-password-submit').click();
    await page.getByTestId('forgot-password-success').waitFor({ state: 'visible', timeout: 15000 });

    let actionUrl = '';
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && actionUrl === '') {
      const response = await fetch(
        new URL(`${API_PATHS.devEmail}?to=${encodeURIComponent(email)}`, transport.connectUrl),
      );
      const parsed = devEmailSchema.parse(await response.json());
      const candidateUrl = parsed.data.email?.text.match(/https?:\/\/\S+/)?.[0] ?? '';
      if (
        candidateUrl !== '' &&
        /^\/api\/auth\/reset-password\/[^/]+$/.test(new URL(candidateUrl).pathname)
      ) {
        actionUrl = candidateUrl;
      }
      if (actionUrl === '') await delay(100);
    }
    assert(actionUrl !== '', 'reset email did not reach the dev sink');
    assert(new URL(actionUrl).host === new URL(webBaseUrl).host, 'reset provider callback used the wrong host');
    const emailedToken = new URL(actionUrl).pathname.split('/').at(-1) ?? '';
    const emailedCallback = new URL(actionUrl).searchParams.get('callbackURL');
    assert(emailedCallback !== null, 'reset email link carried no callbackURL');
    const callbackTarget = new URL(emailedCallback, webBaseUrl);
    assert(
      callbackTarget.origin === new URL(webBaseUrl).origin && callbackTarget.pathname === '/reset-password',
      `reset callback pointed at ${callbackTarget.origin}${callbackTarget.pathname}`,
    );
    assert(
      searchKeys(callbackTarget) === 'returnTo' && callbackTarget.searchParams.get('returnTo') === returnTo,
      `reset callback returnTo was ${callbackTarget.searchParams.getAll('returnTo').join(' | ')} (params: ${searchKeys(callbackTarget)})`,
    );

    await page.goto(actionUrl, { waitUntil: 'networkidle' });
    const landing = new URL(page.url());
    assert(landing.pathname === '/reset-password', `reset link landed on ${landing.pathname}`);
    assert(searchKeys(landing) === 'returnTo,token', `reset landing carried params ${searchKeys(landing)}`);
    assert(
      landing.searchParams.getAll('token').length === 1 && landing.searchParams.get('token') === emailedToken,
      'reset landing token differs from the emailed token',
    );
    assert(
      landing.searchParams.get('returnTo') === returnTo,
      `reset landing returnTo was ${landing.searchParams.getAll('returnTo').join(' | ')}`,
    );
    await page.getByTestId('reset-password').fill(newPassword);
    await page.getByTestId('reset-password-confirm').fill(newPassword);
    await page.getByTestId('reset-submit').click();
    await page.getByTestId('reset-success').waitFor({ state: 'visible', timeout: 15000 });
    const signInLink = page.getByTestId('reset-success').getByRole('link');
    const signInHref = await signInLink.getAttribute('href');
    assert(signInHref !== null, 'reset success state had no sign-in link');
    const signInTarget = new URL(signInHref, webBaseUrl);
    assert(
      signInTarget.pathname === '/login' && searchKeys(signInTarget) === 'returnTo' && signInTarget.searchParams.get('returnTo') === returnTo,
      `reset success sign-in link was ${signInTarget.pathname} with params ${searchKeys(signInTarget)}`,
    );
    await signInLink.click();
    await page.waitForURL(
      (url) => url.pathname === '/login' && url.searchParams.get('returnTo') === returnTo,
      { timeout: 15000 },
    );
    await context.close();
  } finally {
    if (browser) await browser.close();
  }

  const oldSignIn = await auth.signInEmail({ email, password: oldPassword });
  const newSignIn = await auth.signInEmail({ email, password: newPassword });
  const priorSessionResponse = await fetch(new URL(API_PATHS.me, transport.connectUrl), {
    headers: {
      authorization: `Bearer ${priorSession}`,
      origin: transport.origin,
    },
  });
  assert(oldSignIn.status === 401, `old password remained valid after reset (HTTP ${oldSignIn.status})`);
  assert(newSignIn.status < 400, `new password was rejected after reset (HTTP ${newSignIn.status})`);
  assert(
    priorSessionResponse.status === 401,
    `prior session was not unauthorized after reset (HTTP ${priorSessionResponse.status})`,
  );
  console.log('auth-e2e: password reset path OK');
};

const runTotpPath = async (transport: AuthE2eTransport): Promise<void> => {
  const email = 'totp-e2e@together.dev';
  const password = passwordFixture('lowercaseonly');
  const auth = createAuthE2eClient(transport);

  const signUp = await auth.signUpEmail({ name: 'TOTP E2E', email, password });
  assert(signUp.status < 400, `sign-up failed (HTTP ${signUp.status}): ${JSON.stringify(signUp.json)}`);
  const token = signUp.token;
  assert(token !== null, 'sign-up did not return a session token');

  const enable = await auth.enableTwoFactor(token, password);
  assert(enable.status < 400, `two-factor enable failed (HTTP ${enable.status}): ${JSON.stringify(enable.json)}`);
  const enrollment = enrollmentSchema.parse(enable.json);

  const totpParams = new URL(enrollment.totpURI).searchParams;
  const secret = totpParams.get('secret');
  assert(secret !== null && secret.length > 0, 'totpURI did not contain a secret');
  assert(
    enrollment.backupCodes.length === AUTH_POLICY.twoFactorBackupCodeCount,
    `two-factor enable returned ${enrollment.backupCodes.length} backup codes instead of ${AUTH_POLICY.twoFactorBackupCodeCount}`,
  );
  const digits = totpParams.get('digits');
  const period = totpParams.get('period');
  assert(digits === String(AUTH_POLICY.totpDigits), `totpURI digits was ${String(digits)}`);
  assert(period === String(AUTH_POLICY.totpPeriodSeconds), `totpURI period was ${String(period)}`);

  const code = await generate({
    secret,
    digits: Number(digits),
    period: Number(period),
  });
  const verify = await auth.verifyTotp(token, code);
  assert(verify.status < 400, `verify-totp failed (HTTP ${verify.status}): ${JSON.stringify(verify.json)}`);

  const sessionToken = verify.token ?? token;
  const session = await auth.getSession(sessionToken);
  assert(session.status < 400, `get-session failed (HTTP ${session.status}): ${JSON.stringify(session.json)}`);
  const parsed = sessionSchema.parse(session.json);
  assert(parsed.user.email === email, `session resolved the wrong user: ${parsed.user.email}`);
  console.log('auth-e2e: TOTP path OK');
};

const runEmptySecureSessionCookiePath = async (transport: AuthE2eTransport): Promise<void> => {
  const credentials = { email: SMOKE_TENANT_CREATOR_EMAIL, password: 'demo-password-15' };
  const first = await createAuthE2eClient(transport).signInEmailResponse(credentials);
  assert(first.status === 200, `non-browser sign-in answered ${first.status}`);
  const sessionCookie = sessionCookieOf(first);
  assert(sessionCookie !== null, 'non-browser sign-in did not set a session cookie matching its set-auth-token');
  const masked = await createAuthE2eClient({
    ...transport,
    headers: { ...transport.headers, cookie: emptySecureSessionCookieHeader(sessionCookie) },
  }).signInEmailResponse(credentials);
  const label = 'sign-in with an empty secure-prefixed session cookie before the valid one';
  assertNoSessionToken(
    { status: masked.status, header: (name) => masked.headers.get(name) ?? undefined, json: masked.json },
    label,
  );
  assert(
    masked.headers.getSetCookie().some((entry) => entry.startsWith(`${sessionCookie.name}=`) && !/Max-Age=0/iu.test(entry)),
    `${label} did not set the session cookie`,
  );
  console.log('auth-e2e: empty secure-prefixed session cookie path OK');
};

const runIdentifierFirstPath = async (webBaseUrl: string): Promise<void> => {
  let browser: Browser | null = null;
  try {
    browser = await launchBrowser();
    const context = await browser.newContext({ extraHTTPHeaders: nextClientHeaders() });
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    const step = async (email: string): Promise<'uniform' | 'differs'> => {
      await page.goto(`${webBaseUrl}/login`, { waitUntil: 'domcontentloaded' });
      await continueWithIdentifier(page, email);
      await page.getByTestId('send-magic-link').waitFor({ state: 'visible', timeout: 15000 });
      await page.getByTestId('use-password').waitFor({ state: 'visible', timeout: 15000 });
      return (await page.getByTestId('login-password').isVisible()) ? 'differs' : 'uniform';
    };

    assert(await step(SMOKE_TENANT_CREATOR_EMAIL) === 'uniform', 'the acme owner did not receive the uniform options');
    assert(await step('student2@together.dev') === 'uniform', 'a passwordless member did not receive the uniform options');
    assert(await step('nobody@together.dev') === 'uniform', 'an unknown address did not receive the uniform options');
    assert(
      await step('creator@together.dev') === 'uniform',
      'a different tenant account did not receive the uniform options',
    );

    await page.getByTestId('login-change-email').click();
    const identifier = page.getByTestId('login-email');
    await identifier.waitFor({ state: 'visible', timeout: 15000 });
    assert(
      await identifier.inputValue() === 'creator@together.dev',
      'changing the e-mail did not keep the typed address',
    );
    console.log('auth-e2e: identifier-first path OK');

    let limitedSignIns = 0;
    const isPasswordSignIn = (url: URL): boolean => url.pathname.endsWith('/sign-in/email');
    const answerRateLimited = async (route: Route): Promise<void> => {
      limitedSignIns += 1;
      await route.fulfill({
        status: 429,
        contentType: 'application/json',
        headers: { 'X-Retry-After': '583' },
        body: JSON.stringify({ message: 'Too many requests. Please try again later.' }),
      });
    };
    await page.clock.setFixedTime(Date.now());
    await page.route(isPasswordSignIn, answerRateLimited);
    await page.goto(`${webBaseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await signInWithPassword(page, SMOKE_TENANT_CREATOR_EMAIL, 'demo-password-15');
    const countdown = page.getByTestId('rate-limit-countdown');
    await countdown.waitFor({ state: 'visible', timeout: 15000 });
    assert(limitedSignIns === 1, `the password sign-in reached the rate-limit route ${limitedSignIns} times`);
    const countdownText = await countdown.textContent();
    assert(
      countdownText === en.auth.signInRateLimitedRetryIn({ delay: '9 min 43 s' }),
      `the rate-limited sign-in showed "${String(countdownText)}" instead of the header countdown`,
    );
    assert(await page.getByTestId('signin-submit').isDisabled(), 'the rate-limited sign-in left the submit enabled');
    const limitedAlert = await page.getByTestId('signin-error').textContent();
    assert(
      limitedAlert !== null && !limitedAlert.includes(en.errors.messageRateLimited),
      'the rate-limited sign-in fell back to the generic rate-limit text',
    );
    await page.unroute(isPasswordSignIn, answerRateLimited);
    console.log('auth-e2e: password rate-limit countdown path OK');
  } finally {
    if (browser) await browser.close();
  }
};

const runStudioSettingsReturnTo = async (webBaseUrl: string): Promise<void> => {
  const returnTo = '/panel/settings?source=domains#domains';
  const loginUrl = `${webBaseUrl}/login?${new URLSearchParams({ returnTo })}`;
  const settingsUrl = webBaseUrl + returnTo;
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext({ extraHTTPHeaders: nextClientHeaders() });
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    await page.goto(settingsUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForURL(loginUrl, { timeout: 15000 });
    await signInWithPassword(page, 'creator@together.dev', DEMO_SEED_PASSWORD);
    await page.waitForURL(settingsUrl, { timeout: 15000 });
    await page.locator('#domains').getByTestId('tenant-canonical-address').waitFor({ state: 'visible', timeout: 15000 });
    console.log('auth-e2e: password sign-in returns the Studio owner to domain settings OK');
  } finally {
    await browser.close();
  }
};

const assertMagicLinkSignsInOnce = async (browser: Browser, webBaseUrl: string, link: string, signedInPath: string): Promise<void> => {
  const context = await browser.newContext({ extraHTTPHeaders: nextClientHeaders() });
  try {
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    await page.goto(link, { waitUntil: 'networkidle' });
    assert(new URL(page.url()).pathname !== signedInPath, `a reused magic link opened ${page.url()}`);
    const me = await context.request.get(`${webBaseUrl}${API_PATHS.me}`);
    assert(me.status() === 401, `a reused magic link created a session (HTTP ${me.status()})`);
  } finally {
    await context.close();
  }
};

const runMagicLinkReturnToPath = async (webBaseUrl: string): Promise<void> => {
  const protectedLessonPath = '/my/courses/course-acme/lessons/lesson-acme-intro';
  const protectedLessonUrl = `${protectedLessonPath}#installation-notes`;
  let browser: Browser | null = null;
  try {
    browser = await launchBrowser();
    for (const language of ['en', 'pl'] as const) {
      const context = await browser.newContext({ extraHTTPHeaders: nextClientHeaders() });
      await restrictBrowserToLocalRequests(context);
      await context.addInitScript((value) => window.localStorage.setItem('together-language', value), language);
      const page = await context.newPage();
      await page.goto(`${webBaseUrl}${protectedLessonUrl}`, { waitUntil: 'networkidle' });
      await page.waitForURL(
        (url) => url.pathname === '/login' && url.searchParams.get('returnTo') === protectedLessonUrl,
        { timeout: 15000 },
      );
      await requestMagicLink(page, SMOKE_TENANT_MEMBER_EMAIL);
      const devLink = page.getByTestId('open-magic-link');
      await devLink.waitFor({ state: 'visible', timeout: 15000 });
      const href = await devLink.getAttribute('href');
      assert(href !== null, `dev magic link was missing for ${language}`);
      await page.goto(href, { waitUntil: 'networkidle' });
      await page.waitForURL(
        (url) => url.pathname === protectedLessonPath && url.hash === '#installation-notes',
        { timeout: 15000 },
      );
      assert(page.url() === `${webBaseUrl}${protectedLessonUrl}`, `magic-link returnTo ended at ${page.url()} for ${language}`);
      await context.close();
      await assertMagicLinkSignsInOnce(browser, webBaseUrl, href, protectedLessonPath);
    }
    console.log('auth-e2e: magic-link returnTo path and single use OK');
  } finally {
    if (browser) await browser.close();
  }
};

const installVirtualAuthenticator = async (page: Page): Promise<void> => {
  await page.addInitScript(
    "Object.defineProperty(PublicKeyCredential, 'isConditionalMediationAvailable', { configurable: true, value: () => Promise.resolve(false) })",
  );
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
};

const oidcCallback = 'https://client.example/callback';
const prepareOidcClient = async (databaseUrl: string): Promise<string> => {
  const db = createDb('node-postgres', databaseUrl);
  try {
    const crypto = createSignInClientCrypto();
    const id = crypto.generateId();
    const at = new Date().toISOString();
    const created = await createSignInClientRepository(db, 'localhost').create(SMOKE_TENANT_ID, {
      id, name: 'Example client', redirectHost: 'client.example', redirectUris: [oidcCallback],
      secretHash: crypto.hash(crypto.generateSecret()), secretExpiresAt: new Date(Date.now() + 3600000).toISOString(),
      at, eventId: globalThis.crypto.randomUUID(),
    });
    assert(created.ok, 'Could not register the example OIDC client');
    await activateOAuthFixtureClient(db, SMOKE_TENANT_ID, id, at);
    return id;
  } finally { await closeDb(db); }
};
const oidcAuthorizationUrl = async (baseUrl: string, clientId: string): Promise<string> => {
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
  return `${baseUrl}/api/oauth2/authorize?${new URLSearchParams({
    client_id: clientId, redirect_uri: oidcCallback, response_type: 'code', scope: 'openid profile email',
    state: crypto.randomUUID(), nonce: crypto.randomUUID(), code_challenge_method: 'S256', code_challenge: challenge, prompt: 'consent',
  })}`;
};
const expectRecentAuthentication = async (context: BrowserContext, origin: string): Promise<void> => {
  const cookie = (await context.cookies(origin)).find((entry) => entry.name.endsWith('.recent_authentication'));
  assert(cookie !== undefined, 'Recent authentication cookie was not issued');
  assert(cookie.httpOnly && cookie.sameSite === 'Lax' && cookie.path === '/' && !cookie.secure,
    'Recent authentication cookie attributes did not match the local HTTP policy');
  assert(cookie.expires > Date.now() / 1000 && cookie.expires <= Date.now() / 1000 + 901,
    'Recent authentication cookie lifetime exceeded 15 minutes');
};
const NO_AUTOMATIC_DECISION_WINDOW_MS = 1500;
const isConsentDecision = (request: Request, decisionPath: string): boolean =>
  new URL(request.url()).pathname === decisionPath && request.method() === 'POST';
const completePasswordStepUp = async (page: Page, decision: Promise<Response>, decisionPath: string, password: string): Promise<void> => {
  const refused = await decision;
  assert(refused.status() === 409 && z.object({ error: z.literal('reauthentication_required') }).safeParse(await refused.json()).success,
    'Consent without recent authentication was not refused with reauthentication_required');
  const dialog = page.getByRole('dialog', { name: oauthEn.reauthTitle });
  await dialog.waitFor({ state: 'visible', timeout: 15000 });
  await dialog.getByLabel(oauthEn.password).fill(password);
  const decisionsAfterProof: Request[] = [];
  const recordDecision = (request: Request): void => {
    if (isConsentDecision(request, decisionPath)) decisionsAfterProof.push(request);
  };
  page.on('request', recordDecision);
  try {
    const verified = authResponse(page, '/verify-password');
    await dialog.getByRole('button', { name: oauthEn.verify, exact: true }).click();
    assert((await verified).status() === 200, 'Password step-up was not accepted');
    await expectRecentAuthentication(page.context(), new URL(page.url()).origin);
    await page.waitForTimeout(NO_AUTOMATIC_DECISION_WINDOW_MS);
  } finally {
    page.off('request', recordDecision);
  }
  assert(new URL(page.url()).pathname === '/oauth/consent' && decisionsAfterProof.length === 0,
    'Consent was sent after password proof without a new click');
  await page.getByRole('button', { name: oauthEn.allow, exact: true }).click();
};
const completeOidcConsent = async (page: Page, authorizationUrl: string, stepUpPassword?: string): Promise<void> => {
  await page.context().route('https://client.example/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Example client</title>' }));
  await page.getByTestId('oauth-consent').waitFor({ state: 'visible', timeout: 15000 });
  const returnTarget = new URL(page.url());
  assert(returnTarget.pathname === '/oauth/consent' && returnTarget.searchParams.has('request'), 'Sign-in lost the consent return target');
  const stateResponse = await page.context().request.get(`${returnTarget.origin}/api/oauth2/consent-requests/${returnTarget.searchParams.get('request')}`);
  assert(stateResponse.ok(), 'Browser consent request was not readable');
  const decisionPath = `/api/oauth2/consent-requests/${returnTarget.searchParams.get('request')}/decision`;
  const decision = page.waitForResponse((response) => isConsentDecision(response.request(), decisionPath), { timeout: 15000 });
  await page.getByRole('button', { name: oauthEn.allow, exact: true }).click();
  if (stepUpPassword !== undefined) await completePasswordStepUp(page, decision, decisionPath, stepUpPassword);
  await page.waitForURL((url) => url.origin === 'https://client.example', { timeout: 15000 });
  const callback = new URL(page.url());
  assert(callback.pathname === '/callback' && /^tc_ac_[A-Za-z0-9_-]{43}$/u.test(callback.searchParams.get('code') ?? '')
    && callback.searchParams.get('state') === new URL(authorizationUrl).searchParams.get('state')
    && callback.searchParams.get('iss') === `${returnTarget.origin}/api/oauth2` && !callback.searchParams.has('error'),
  'Consent did not redirect to the registered callback with an authorization code');
};
const runOidcPasswordAndDeniedPaths = async (webBaseUrl: string, databaseUrl: string, clientId: string): Promise<void> => {
  const browser = await launchBrowser();
  const fixture = new pg.Client({ connectionString: databaseUrl });
  try {
    await fixture.connect();
    for (const [label, verified] of [['unverified', false], ['tenantless', true]] as const) {
      const id = crypto.randomUUID();
      await fixture.query('INSERT INTO "user" (id, name, email, email_verified) VALUES ($1, $2, $3, $4)',
        [id, 'Example account', `${label}@example.test`, verified]);
      await fixture.query(`INSERT INTO account (id, account_id, provider_id, user_id, password, updated_at)
        SELECT $1, $2, 'credential', $2, account.password, now() FROM account JOIN "user" ON "user".id = account.user_id
        WHERE "user".email = $3 AND account.provider_id = 'credential'`, [crypto.randomUUID(), id, SMOKE_TENANT_CREATOR_EMAIL]);
      if (!verified) await fixture.query(`INSERT INTO tenant_admins (tenant_id, id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [SMOKE_TENANT_ID, crypto.randomUUID(), id]);
    }
    for (const mode of ['password', 'unverified', 'tenantless', 'impersonated'] as const) {
      const context = await browser.newContext({ extraHTTPHeaders: nextClientHeaders() });
      await restrictBrowserToLocalRequests(context);
      await context.addInitScript(() => window.localStorage.setItem('together-language', 'en'));
      try {
        const page = await context.newPage();
        const authorizationUrl = await oidcAuthorizationUrl(webBaseUrl, clientId);
        await page.goto(authorizationUrl, { waitUntil: 'networkidle' });
        await page.waitForURL((url) => url.pathname === '/login' && (url.searchParams.get('returnTo') ?? '').startsWith('/oauth/consent?'));
        const returnTo = new URL(page.url()).searchParams.get('returnTo');
        assert(returnTo !== null, 'Authorization did not preserve the consent return target');
        await signInWithPassword(page, mode === 'unverified' || mode === 'tenantless' ? `${mode}@example.test` : SMOKE_TENANT_CREATOR_EMAIL, DEMO_SEED_PASSWORD);
        if (mode === 'password') {
          await completeOidcConsent(page, authorizationUrl);
        } else if (mode === 'impersonated') {
          await page.getByTestId('oauth-consent').waitFor({ state: 'visible', timeout: 15000 });
          const member = await fixture.query('SELECT id FROM members WHERE tenant_id = $1 AND email = $2', [SMOKE_TENANT_ID, SMOKE_TENANT_MEMBER_EMAIL]);
          const memberId = z.object({ id: z.string() }).parse(member.rows[0]).id;
          const impersonation = await context.request.post(`${webBaseUrl}${API_PATHS.impersonationStart}`, {
            headers: { origin: webBaseUrl, [TENANT_HEADER]: SMOKE_TENANT_SLUG }, data: { memberId, reason: 'Example consent denial test' },
          });
          assert(impersonation.ok(), 'Could not start the example impersonated session');
          const consentUrl = new URL(page.url());
          const consentPath = `/api/oauth2/consent-requests/${consentUrl.searchParams.get('request')}`;
          const response = await context.request.post(`${webBaseUrl}${consentPath}/decision`, {
            headers: { origin: webBaseUrl }, data: { decision: 'allow' },
          });
          assert(response.status() === 401, 'Impersonated session was accepted for consent');
          // The tenantless workspace-offer boot request clears the tenant-scoped impersonation cookie on this host; hold it until the consent read has been answered.
          let releaseOffer = (): void => undefined;
          const consentAnswered = new Promise<void>((resolve) => { releaseOffer = resolve; });
          await page.route((url) => url.pathname === API_PATHS.publicOffer, async (route) => {
            await consentAnswered;
            await route.fallback();
          });
          const consentRead = page.waitForResponse(
            (candidate) => new URL(candidate.url()).pathname === consentPath && candidate.request().method() === 'GET',
            { timeout: 15000 },
          );
          await page.reload({ waitUntil: 'domcontentloaded' });
          const consentStatus = (await consentRead).status();
          releaseOffer();
          assert(consentStatus === 401, 'Impersonated session could read consent');
          const signInAgain = page.getByRole('link', { name: oauthEn.signInAgain, exact: true });
          await signInAgain.waitFor({ state: 'visible', timeout: 15000 });
          const href = await signInAgain.getAttribute('href');
          assert(href !== null, 'Impersonated consent denial did not offer sign-in');
          const signInTarget = new URL(href, page.url());
          assert(signInTarget.origin === webBaseUrl && signInTarget.pathname === '/login'
            && signInTarget.searchParams.get('returnTo') === returnTo, 'Impersonated consent denial lost the original return target');
          assert(await page.getByTestId('oauth-consent').count() === 0, 'Impersonated session still displayed consent');
        } else {
          await page.getByTestId('oauth-error').waitFor({ state: 'visible', timeout: 15000 });
          assert(await page.getByTestId('oauth-consent').count() === 0, `${mode} account reached consent`);
          assert((await page.getByRole('alert').textContent()) === 'access_denied', `${mode} account was not denied`);
          if (mode === 'tenantless') {
            assert(new URL(page.url()).pathname === '/oauth/consent', 'Tenantless sign-in did not follow its explicit return target');
            const signedOut = await context.request.post(`${webBaseUrl}${BETTER_AUTH_SIGN_OUT_PATH}`, { headers: { origin: webBaseUrl }, data: {} });
            assert(signedOut.ok(), 'Could not sign out the tenantless password session');
            const beforeMagicLink = await context.request.get(`${webBaseUrl}${API_PATHS.me}`);
            assert(beforeMagicLink.status() === 401, 'Tenantless password session remained authenticated before the magic link');
            await page.goto(`${webBaseUrl}/login?${new URLSearchParams({ returnTo: '/platform/sign-in-clients' })}`, { waitUntil: 'networkidle' });
            await requestMagicLink(page, 'tenantless@example.test');
            const link = page.getByTestId('open-magic-link');
            await link.waitFor({ state: 'visible', timeout: 15000 });
            const href = await link.getAttribute('href');
            assert(href !== null, 'Tenantless magic link did not reach the dev email sink');
            await page.goto(href, { waitUntil: 'networkidle' });
            await page.waitForURL((url) => url.pathname === '/platform/sign-in-clients', { timeout: 15000 });
            const afterMagicLink = await context.request.get(`${webBaseUrl}${API_PATHS.me}`);
            assert(afterMagicLink.status() === 200, 'Tenantless magic link did not create an authenticated session');
            const me = z.object({ ok: z.literal(true), data: z.object({ email: z.string() }) }).parse(await afterMagicLink.json());
            assert(me.data.email === 'tenantless@example.test', 'Tenantless magic link signed in the wrong account');
            assert(await page.getByTestId('oauth-consent').count() === 0, 'Tenantless verification displayed consent');
            console.log('auth-e2e: tenantless verified magic link follows platform sign-in-clients return target OK');
          }
        }
        console.log(`auth-e2e: OIDC ${mode} consent path OK`);
      } finally { await context.close(); }
    }
  } finally {
    try { await fixture.end(); }
    finally { await browser.close(); }
  }
};

const prepareOidcRecentAuthenticationAccount = async (databaseUrl: string): Promise<void> => {
  const fixture = new pg.Client({ connectionString: databaseUrl });
  await fixture.connect();
  try {
    const id = crypto.randomUUID();
    await fixture.query('INSERT INTO "user" (id, name, email, email_verified) VALUES ($1, $2, $3, true)',
      [id, oidcRecentAuthenticationIdentity.name, oidcRecentAuthenticationIdentity.email]);
    await fixture.query(`INSERT INTO account (id, account_id, provider_id, user_id, password, updated_at)
      SELECT $1, $2, 'credential', $2, account.password, now() FROM account JOIN "user" ON "user".id = account.user_id
      WHERE "user".email = $3 AND account.provider_id = 'credential'`, [crypto.randomUUID(), id, SMOKE_TENANT_CREATOR_EMAIL]);
    await fixture.query(`INSERT INTO account (id, account_id, provider_id, user_id, created_at, updated_at)
      VALUES ($1, $2, 'google', $3, now(), now())`, [crypto.randomUUID(), oidcRecentAuthenticationIdentity.subject, id]);
    await fixture.query(`INSERT INTO tenant_admins (tenant_id, id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [SMOKE_TENANT_ID, crypto.randomUUID(), id]);
  } finally { await fixture.end(); }
};
const runOidcRecentAuthenticationPaths = async (baseUrl: string, clientId: string, oneTapCredential: string): Promise<void> => {
  const browser = await launchBrowser();
  try {
    for (const mode of ['magic link', 'Google OAuth', 'One Tap', 'password step-up'] as const) {
      const context = await browser.newContext({ extraHTTPHeaders: nextClientHeaders() });
      await restrictBrowserToLocalRequests(context);
      await context.addInitScript(() => window.localStorage.setItem('together-language', 'en'));
      try {
        const fake = await installGoogleBrowserFake(context, {
          clientId: googleClientId, redirectUri: `${baseUrl}${AUTH_GOOGLE_CALLBACK_PATH}`, authorizationCode: oidcRecentAuthenticationGoogleCode,
        });
        const page = await context.newPage();
        const authorizationUrl = await oidcAuthorizationUrl(baseUrl, clientId);
        await page.goto(authorizationUrl, { waitUntil: 'networkidle' });
        await page.waitForURL((url) => url.pathname === '/login' && (url.searchParams.get('returnTo') ?? '').startsWith('/oauth/consent?'));
        const returnTo = new URL(page.url()).searchParams.get('returnTo');
        assert(returnTo !== null, `${mode}: authorization did not preserve the consent return target`);
        if (mode === 'magic link') {
          await requestMagicLink(page, oidcRecentAuthenticationIdentity.email);
          const link = page.getByTestId('open-magic-link');
          await link.waitFor({ state: 'visible', timeout: 15000 });
          const href = await link.getAttribute('href');
          assert(href !== null, 'OIDC magic link did not reach the dev email sink');
          await page.goto(href, { waitUntil: 'networkidle' });
        } else if (mode === 'Google OAuth') {
          const callback = page.waitForResponse((response) => new URL(response.url()).pathname === AUTH_GOOGLE_CALLBACK_PATH);
          await page.getByTestId('continue-google').click();
          assert((await callback).status() === 302, 'OIDC Google OAuth callback did not redirect');
          assert(fake.served().authorizations === 1 && fake.failures().length === 0, 'OIDC Google OAuth did not complete through the local fake');
        } else if (mode === 'One Tap') {
          const oneTap = await context.request.post(`${baseUrl}${AUTH_ONE_TAP_CALLBACK_PATH}`, {
            headers: { origin: baseUrl }, data: { idToken: oneTapCredential, callbackURL: `${baseUrl}${returnTo}` },
          });
          assert(oneTap.ok(), `OIDC One Tap returned HTTP ${String(oneTap.status())}`);
          assert(!z.object({ twoFactorRedirect: z.literal(true) }).safeParse(await oneTap.json()).success, 'One Tap without two-factor authentication asked for a second factor');
          await page.goto(`${baseUrl}${returnTo}`, { waitUntil: 'networkidle' });
        } else {
          await signInWithPassword(page, oidcRecentAuthenticationIdentity.email, DEMO_SEED_PASSWORD);
          await page.getByTestId('oauth-consent').waitFor({ state: 'visible', timeout: 15000 });
          await context.clearCookies({ name: /\.recent_authentication$/u });
        }
        if (mode !== 'password step-up') {
          await page.getByTestId('oauth-consent').waitFor({ state: 'visible', timeout: 15000 });
          await expectRecentAuthentication(context, baseUrl);
        }
        await completeOidcConsent(page, authorizationUrl, mode === 'password step-up' ? DEMO_SEED_PASSWORD : undefined);
        console.log(`auth-e2e: OIDC ${mode} recent authentication and consent completion OK`);
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
};

const runPasskeyPath = async (webBaseUrl: string, oidcBaseUrl: string, oidcClientId: string): Promise<void> => {
  let browser: Browser | null = null;
  try {
    browser = await launchBrowser();
    const context = await browser.newContext({ extraHTTPHeaders: nextClientHeaders() });
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    page.on('pageerror', (error) => console.log(`  [browser:pageerror] ${error.message}`));
    await installVirtualAuthenticator(page);

    await page.goto(`${webBaseUrl}/login`, { waitUntil: 'networkidle' });
    const signInResponse = authResponse(page, '/sign-in/email');
    await signInWithPassword(page, SMOKE_TENANT_CREATOR_EMAIL, 'demo-password-15');
    await assertNoBrowserSessionToken(await signInResponse, 'browser password sign-in');
    await page.waitForURL('**/start', { timeout: 15000 });
    await page.goto(`${webBaseUrl}/panel`, { waitUntil: 'networkidle' });
    await page.getByTestId('tenant-name').waitFor({ state: 'visible', timeout: 15000 });
    assert(
      (await page.getByTestId('tenant-name').textContent()) === 'Acme Courses',
      'password sign-in did not open the Acme workspace',
    );

    await page.getByTestId('section-settings').click();
    await page.getByRole('tab', { name: en.settingsNavigation.security }).click();
    await page.getByRole('tab', { name: en.settingsNavigation.teamAccount }).click();
    await page.waitForURL(/#security$/);
    await page.getByTestId('passkey-name').fill('E2E Passkey');
    await page.getByTestId('passkey-proof-password').fill('demo-password-15');
    await page.getByTestId('add-passkey').click();
    try {
      await page.locator('[data-testid^="toast-success-"]').first().waitFor({ state: 'visible', timeout: 15000 });
    } catch (cause) {
      const alert = await page.getByRole('alert').first().textContent().catch(() => null);
      throw new E2eFailure(`passkey registration did not confirm. alert=${String(alert)}\n${String(cause)}`);
    }

    await page.getByTestId('user-menu').click();
    await page.getByTestId('sign-out').click();
    await continueWithIdentifier(page, SMOKE_TENANT_CREATOR_EMAIL);
    await page.getByTestId('use-password').waitFor({ state: 'visible', timeout: 15000 });
    const passkeyResponse = authResponse(page, '/passkey/verify-authentication');
    await page.getByTestId('signin-passkey').click();
    await assertNoBrowserSessionToken(await passkeyResponse, 'browser passkey sign-in');
    await page.waitForURL('**/start', { timeout: 15000 });
    await page.goto(`${webBaseUrl}/panel`, { waitUntil: 'networkidle' });
    await page.getByTestId('tenant-name').waitFor({ state: 'visible', timeout: 15000 });
    assert(
      (await page.getByTestId('tenant-name').textContent()) === 'Acme Courses',
      'passkey sign-in did not open the Acme workspace',
    );
    await page.getByTestId('user-menu').click();
    await page.getByTestId('sign-out').click();
    const discoverablePasskeyResponse = authResponse(page, '/passkey/verify-authentication');
    await page.getByTestId('signin-passkey').click();
    await assertNoBrowserSessionToken(await discoverablePasskeyResponse, 'browser discoverable passkey sign-in');
    await page.waitForURL('**/start', { timeout: 15000 });
    console.log('auth-e2e: identifier and discoverable passkey paths OK');
    const signedOut = await context.request.post(`${webBaseUrl}${BETTER_AUTH_SIGN_OUT_PATH}`, { headers: { origin: webBaseUrl }, data: {} });
    assert(signedOut.ok(), 'Could not sign out before OIDC passkey authentication');
    await page.goto(`${oidcBaseUrl}/login?${new URLSearchParams({ returnTo: '/account' })}`, { waitUntil: 'networkidle' });
    await signInWithPassword(page, SMOKE_TENANT_CREATOR_EMAIL, DEMO_SEED_PASSWORD);
    await page.waitForURL((url) => url.pathname === '/account', { timeout: 15000 });
    await page.getByRole('tab', { name: en.account.tabs.security }).click();
    await page.getByTestId('add-passkey-open').click();
    await page.getByTestId('passkey-name').fill('OIDC example passkey');
    await page.getByTestId('passkey-proof-password').fill(DEMO_SEED_PASSWORD);
    await page.getByTestId('add-passkey').click();
    await page.getByText('OIDC example passkey', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    const oidcSignedOut = await context.request.post(`${oidcBaseUrl}${BETTER_AUTH_SIGN_OUT_PATH}`, { headers: { origin: oidcBaseUrl }, data: {} });
    assert(oidcSignedOut.ok(), 'Could not sign out the OIDC passkey enrollment session');
    await context.clearCookies({ name: /\.recent_authentication$/u });
    const authorizationUrl = await oidcAuthorizationUrl(oidcBaseUrl, oidcClientId);
    await page.goto(authorizationUrl, { waitUntil: 'networkidle' });
    const oidcPasskey = authResponse(page, AUTH_PASSKEY_AUTHENTICATION_PATH);
    await page.getByTestId('signin-passkey').click();
    await assertNoBrowserSessionToken(await oidcPasskey, 'OIDC passkey sign-in');
    await page.getByTestId('oauth-consent').waitFor({ state: 'visible', timeout: 15000 });
    await expectRecentAuthentication(context, oidcBaseUrl);
    await completeOidcConsent(page, authorizationUrl);
    console.log('auth-e2e: OIDC passkey sign-in cookie and consent completion OK');
  } finally {
    if (browser) await browser.close();
  }
};

const runPasswordChangeSessionsPath = async (webBaseUrl: string): Promise<void> => {
  const password = 'demo-password-15';
  const newPassword = passwordFixture('changed-password');
  const protectedLessonPath = '/my/courses/course-acme/lessons/lesson-acme-intro';
  let browser: Browser | null = null;
  try {
    const launched = await launchBrowser();
    browser = launched;
    const openSecurityTab = async (page: Page): Promise<void> => {
      await page.goto(`${webBaseUrl}/account`, { waitUntil: 'networkidle' });
      await page.getByRole('tab', { name: en.account.tabs.security }).click();
      await page.getByTestId('active-sessions').waitFor({ state: 'attached', timeout: 15000 });
    };
    const signIn = async (): Promise<{ context: BrowserContext; page: Page }> => {
      const context = await launched.newContext();
      await restrictBrowserToLocalRequests(context);
      await context.addInitScript(() => window.localStorage.setItem('together-language', 'en'));
      const page = await context.newPage();
      await page.goto(`${webBaseUrl}/login`, { waitUntil: 'networkidle' });
      await signInWithPassword(page, SMOKE_TENANT_MEMBER_EMAIL, password);
      await page.waitForURL((url) => url.pathname !== '/login', { timeout: 15000 });
      return { context, page };
    };
    const first = await signIn();
    const second = await signIn();

    await openSecurityTab(second.page);
    const secondSessionRow = second.page.locator('[data-testid^="session-"][data-current="true"]');
    await secondSessionRow.waitFor({ state: 'visible', timeout: 15000 });
    const secondSessionTestId = await secondSessionRow.getAttribute('data-testid');
    assert(secondSessionTestId !== null, 'the second context did not show its own session');

    await openSecurityTab(first.page);
    const secondSessionInFirst = first.page.getByTestId(secondSessionTestId);
    await secondSessionInFirst.waitFor({ state: 'visible', timeout: 15000 });
    await first.page.getByTestId('change-password-open').click();
    const revokeOthers = first.page.getByTestId('change-revoke-sessions');
    await revokeOthers.waitFor({ state: 'visible', timeout: 15000 });
    assert(await revokeOthers.isChecked(), 'signing out other sessions was not ticked by default');
    await first.page.getByTestId('change-current-password').fill(password);
    await first.page.getByTestId('change-new-password').fill(newPassword);
    await first.page.getByTestId('change-confirm-password').fill(newPassword);
    await first.page.getByTestId('change-password-submit').click();
    await first.page.locator('[data-testid^="toast-success-"]').first().waitFor({ state: 'visible', timeout: 15000 });
    await secondSessionInFirst.waitFor({ state: 'detached', timeout: 15000 });
    const disclosure = first.page.getByTestId('active-sessions-disclosure');
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
    const remainingRows = first.page.locator('[data-testid^="session-"]');
    await remainingRows.first().waitFor({ state: 'visible', timeout: 15000 });
    assert(await remainingRows.count() === 1, `the first context still listed ${await remainingRows.count()} sessions after the change`);
    assert(await remainingRows.first().getAttribute('data-current') === 'true', 'the remaining session was not the current one');

    await first.page.goto(`${webBaseUrl}${protectedLessonPath}`, { waitUntil: 'networkidle' });
    assert(new URL(first.page.url()).pathname === protectedLessonPath, `the first context lost its session (${first.page.url()})`);
    await openSecurityTab(first.page);
    assert(new URL(first.page.url()).pathname === '/account', 'the first context could not reopen the account page');

    const secondMe = await second.context.request.get(`${webBaseUrl}${API_PATHS.me}`);
    assert(secondMe.status() === 401, `the second context was not denied (HTTP ${secondMe.status()})`);
    await second.page.goto(`${webBaseUrl}${protectedLessonPath}`, { waitUntil: 'networkidle' });
    await second.page.waitForURL((url) => url.pathname === '/login', { timeout: 15000 });

    await first.context.close();
    await second.context.close();
    console.log('auth-e2e: password change signs out other sessions OK');
  } finally {
    if (browser) await browser.close();
  }
};

const googleClientId = 'auth-e2e-client.apps.googleusercontent.com';
const googleClientSecret = passwordFixture('google-client');
const googleAuthorizationCode = 'auth-e2e-authorization';
const callbackAddressGoogleCode = 'auth-e2e-callback-address-authorization';
const callbackAddressGoogleIdentity = { subject: 'callback-address', email: 'callback-address-google@example.test', name: 'Example account' };
const oauthIdentity = { subject: 'entitlement-oauth', email: 'entitlement-oauth@together.dev', name: 'OAuth Test Member' };
const oneTapIdentity = { subject: 'entitlement-one-tap', email: 'entitlement-one-tap@together.dev', name: 'One Tap Test Member' };
const oidcRecentAuthenticationGoogleCode = 'auth-e2e-oidc-authorization';
const oidcRecentAuthenticationIdentity = { subject: 'oidc-recent-authentication', email: 'oidc-recent@example.test', name: 'Example account' };

const magicLinkWorkspace = 'entitlement-buyer';
const magicLinkOwnerEmail = 'entitlement-buyer-owner@together.dev';
const magicLinkBuyerEmail = 'entitlement-buyer@together.dev';
const magicLinkProductId = 'entitlement-buyer-product';

const prepareMagicLinkBuyer = async (databaseUrl: string): Promise<string> => {
  const db = new pg.Client({ connectionString: databaseUrl });
  const ownerId = crypto.randomUUID();
  const buyerId = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.connect();
  try {
    await db.query(`INSERT INTO tenants (id, slug, name, created_at)
      VALUES ($1, $1, 'Entitlement Buyer Workspace', $2)`, [magicLinkWorkspace, now]);
    await db.query(`INSERT INTO "user" (id, name, email, email_verified)
      VALUES ($1, 'Entitlement Buyer Owner', $2, true), ($3, 'Entitlement Buyer', $4, true)`,
    [ownerId, magicLinkOwnerEmail, buyerId, magicLinkBuyerEmail]);
    const credential = await db.query(`INSERT INTO account (id, account_id, provider_id, user_id, password, updated_at)
      SELECT $1, $2, 'credential', $2, account.password, now()
        FROM account JOIN "user" ON "user".id = account.user_id
        WHERE "user".email = $3 AND account.provider_id = 'credential' AND account.password IS NOT NULL`,
    [crypto.randomUUID(), ownerId, SMOKE_TENANT_CREATOR_EMAIL]);
    assert(credential.rowCount === 1, 'Expected one seeded demo credential for the entitlement fixture owner');
    await db.query(`INSERT INTO tenant_admins (tenant_id, id, user_id, role)
      VALUES ($1, $2, $3, 'owner')`, [magicLinkWorkspace, crypto.randomUUID(), ownerId]);
    await db.query(`INSERT INTO products (tenant_id, id, slug, title, description, type, price_cents, currency, published, created_at)
      VALUES ($1, $2, $2, 'Entitlement Buyer Product', '', 'digital_download', 0, 'PLN', true, $3)`,
    [magicLinkWorkspace, magicLinkProductId, now]);
    return buyerId;
  } finally {
    await db.end();
  }
};

const emailVerificationLink = async (context: BrowserContext, webBaseUrl: string, email: string): Promise<URL> => {
  const deadline = Date.now() + 10000;
  do {
    const response = await context.request.get(`${webBaseUrl}${API_PATHS.devEmail}?to=${encodeURIComponent(email)}`, { maxRedirects: 0 });
    assert(response.ok(), `dev email answered HTTP ${response.status()}`);
    const link = devEmailSchema.parse(await response.json()).data.email?.text.match(/https?:\/\/\S+/u)?.[0];
    if (link !== undefined) {
      const parsed = new URL(link);
      assert(parsed.origin === webBaseUrl && parsed.pathname === AUTH_EMAIL_VERIFICATION_PATH, 'unexpected verification link destination');
      return parsed;
    }
    await delay(200);
  } while (Date.now() < deadline);
  throw new E2eFailure('no verification message in the local dev sink');
};

const runEntitlementProofPath = async (webBaseUrl: string, databaseUrl: string, oneTapCredential: string): Promise<void> => {
  const productId = SMOKE_TENANT_COURSE_PRODUCT_ID;
  const password = passwordFixture('entitlement-fixture');
  const post = async (context: BrowserContext, path: string, data: object, origin = webBaseUrl): Promise<unknown> => {
    const send = () => context.request.post(`${origin}${path}`, { headers: { origin }, data, maxRedirects: 0 });
    let response = await send();
    if (path === BETTER_AUTH_SIGN_UP_PATH && response.status() === 429) {
      const retryAfter = Number(response.headers()['retry-after'] ?? response.headers()['x-retry-after']);
      if (Number.isInteger(retryAfter) && retryAfter >= 0 && retryAfter <= 10) {
        await delay((retryAfter + 1) * 1000);
        response = await send();
      }
    }
    assert(response.ok(), `${path} answered HTTP ${response.status()}`);
    if (response.status() === 204) return null;
    return response.json();
  };
  const attachMemberGrant = async (
    userId: string, email: string, grant = { tenantId: SMOKE_TENANT_ID, productId },
  ): Promise<string> => {
    const db = new pg.Client({ connectionString: databaseUrl });
    const memberId = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.connect();
    try {
      await db.query(`INSERT INTO members (tenant_id, id, user_id, email, created_at)
        VALUES ($1, $2, $3, $4, $5)`, [grant.tenantId, memberId, userId, email, now]);
      await db.query(`INSERT INTO product_grants (tenant_id, id, member_id, product_id, source, starts_at, created_at)
        VALUES ($1, $2, $3, $4, 'manual', $5, $5)`, [grant.tenantId, crypto.randomUUID(), memberId, grant.productId, now]);
      return memberId;
    } finally {
      await db.end();
    }
  };
  const linkGoogleFixture = async (userId: string, subject: string): Promise<void> => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    try {
      await db.query(`INSERT INTO account (id, account_id, provider_id, user_id, created_at, updated_at)
        VALUES ($1, $2, 'google', $3, now(), now())`, [crypto.randomUUID(), subject, userId]);
    } finally {
      await db.end();
    }
  };
  const browser = await launchBrowser();
  const open = async (): Promise<BrowserContext> => {
    const context = await browser.newContext({ serviceWorkers: 'block', extraHTTPHeaders: nextClientHeaders() });
    await restrictBrowserToLocalRequests(context);
    return context;
  };
  const openEntitlementFixture = async (origin: string, ownerEmail: string, scopedProductId: string) => {
    const owner = await open();
    await post(owner, AUTH_EMAIL_SIGN_IN_PATH, { email: ownerEmail, password: DEMO_SEED_PASSWORD }, origin);
    const key = z.object({ ok: z.literal(true), data: apiKeysApplicationCreateOutputSchema }).parse(
      await post(owner, API_PATHS.apiKeysApplication, {
        name: 'Entitlement browser fixture', scopes: ['entitlements:check', 'entitlements:members:read'],
        expiresAt: new Date(Date.now() + 3600000).toISOString(), productIds: [scopedProductId],
      }, origin),
    ).data.secret;
    await owner.close();
    const scoped = await open();
    const check = async (email: string, expectedMemberId: string | null, label: string): Promise<void> => {
      const deadline = Date.now() + 5000;
      do {
        const response = await scoped.request.post(`${origin}${API_PATHS.m2mEntitlementCheck}`, {
          headers: { [API_KEY_HEADER]: key }, data: { subjects: [{ email }], productIds: [scopedProductId] }, maxRedirects: 0,
        });
        assert(response.ok(), `Scoped entitlement check answered HTTP ${response.status()}`);
        const [row] = z.object({ ok: z.literal(true), data: entitlementContracts.checkEntitlements.output })
          .parse(await response.json()).data.results;
        const [product] = row?.products ?? [];
        const qualifies = expectedMemberId !== null;
        if (row?.identity === (qualifies ? 'verified' : null) && (row.member?.id ?? null) === expectedMemberId
          && product?.productId === scopedProductId && product.access === qualifies) {
          console.log(`auth-e2e entitlement: ${label} OK`);
          return;
        }
        if (!qualifies) break;
        await delay(250);
      } while (Date.now() < deadline);
      throw new E2eFailure(`Scoped entitlement outcome did not match: ${label}`);
    };
    return { check, close: () => scoped.close() };
  };
  try {
    const fixture = await openEntitlementFixture(webBaseUrl, SMOKE_TENANT_CREATOR_EMAIL, productId);
    const { check } = fixture;
    const signup = async (context: BrowserContext, email: string) => {
      const signedUp = z.object({ user: z.object({ id: z.string() }) }).parse(await post(context, BETTER_AUTH_SIGN_UP_PATH, {
        name: 'Entitlement Test Member', email, password, termsAccepted: true,
        callbackURL: `${webBaseUrl}/login?verification=verified`,
      }));
      const memberId = await attachMemberGrant(signedUp.user.id, email);
      const link = await emailVerificationLink(context, webBaseUrl, email);
      return { userId: signedUp.user.id, memberId, link: link.href };
    };
    const expectSession = async (context: BrowserContext, email: string, origin = webBaseUrl): Promise<void> => {
      const response = await context.request.get(`${origin}${API_PATHS.me}`, { maxRedirects: 0 });
      assert(response.ok(), `Fixture session answered HTTP ${response.status()}`);
      const me = z.object({ ok: z.literal(true), data: z.object({ email: z.string() }) }).parse(await response.json());
      assert(me.data.email === email, 'Browser session did not resolve the fixture account');
    };
    const verify = async (context: BrowserContext, link: string, email: string): Promise<Page> => {
      const page = await context.newPage();
      try {
        await page.goto(link, { waitUntil: 'domcontentloaded' });
      } catch {
        throw new E2eFailure('Browser email verification navigation failed');
      }
      assert(new URL(page.url()).origin === webBaseUrl, 'Verification did not stay on the workspace host');
      await expectSession(context, email);
      return page;
    };
    const freshEmail = 'entitlement-verification@together.dev';
    const registration = await open();
    const fresh = await signup(registration, freshEmail);
    await registration.close();
    await check(freshEmail, null, 'registration alone did not qualify');
    const freshLogin = await open();
    await verify(freshLogin, fresh.link, freshEmail);
    await check(freshEmail, fresh.memberId, 'fresh email verification sign-in qualified');
    await freshLogin.close();

    const passwordEmail = 'entitlement-password@together.dev';
    const passwordSetup = await open();
    const passwordMember = await signup(passwordSetup, passwordEmail);
    await verify(passwordSetup, passwordMember.link, passwordEmail);
    await passwordSetup.close();
    await check(passwordEmail, null, 'password fixture did not qualify before sign-in');
    const passwordLogin = await open();
    const passwordPage = await passwordLogin.newPage();
    await passwordPage.goto(`${webBaseUrl}/login`, { waitUntil: 'domcontentloaded' });
    const passwordResponse = authResponse(passwordPage, AUTH_EMAIL_SIGN_IN_PATH);
    await signInWithPassword(passwordPage, passwordEmail, password);
    await assertNoBrowserSessionToken(await passwordResponse, 'Entitlement fixture password sign-in');
    await expectSession(passwordLogin, passwordEmail);
    await check(passwordEmail, passwordMember.memberId, 'completed password sign-in qualified');
    await passwordLogin.close();

    const enrollTotp = async (context: BrowserContext): Promise<() => Promise<string>> => {
      const enrollment = enrollmentSchema.parse(await post(context, AUTH_TOTP_ENROLLMENT_PATH, { password }));
      const secret = new URL(enrollment.totpURI).searchParams.get('secret');
      assert(secret !== null, 'Enrollment did not return a TOTP fixture');
      const totp = async (): Promise<string> => {
        const periodMs = AUTH_POLICY.totpPeriodSeconds * 1000;
        const remaining = periodMs - Date.now() % periodMs;
        if (remaining < 5000) await delay(remaining + 100);
        return generate({ secret, digits: AUTH_POLICY.totpDigits, period: AUTH_POLICY.totpPeriodSeconds });
      };
      await post(context, AUTH_TOTP_VERIFICATION_PATH, { code: await totp() });
      return totp;
    };
    const completeTotp = async (page: Page, totp: () => Promise<string>): Promise<void> => {
      const completed = authResponse(page, AUTH_TOTP_VERIFICATION_PATH);
      await page.getByTestId('two-factor-code').fill(await totp());
      await page.getByTestId('verify-login-totp').click();
      await assertNoBrowserSessionToken(await completed, 'Completed TOTP');
    };
    const factorEmail = 'entitlement-factor@together.dev';
    const factor = await open();
    const enrolled = await signup(factor, factorEmail);
    const page = await verify(factor, enrolled.link, factorEmail);
    await check(factorEmail, null, 'same-session verification did not qualify');
    const totp = await enrollTotp(factor);
    await check(factorEmail, null, 'enrollment session rotation did not qualify');
    await post(factor, BETTER_AUTH_SIGN_OUT_PATH, {});
    await page.goto(`${webBaseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await signInWithPassword(page, factorEmail, password);
    await page.getByTestId('two-factor-challenge').waitFor({ state: 'visible', timeout: 15000 });
    await check(factorEmail, null, 'pending second factor did not qualify');
    await completeTotp(page, totp);
    await check(factorEmail, enrolled.memberId, 'completed TOTP sign-in qualified');
    await factor.close();

    const oauthSetup = await open();
    const oauth = await signup(oauthSetup, oauthIdentity.email);
    await linkGoogleFixture(oauth.userId, oauthIdentity.subject);
    await oauthSetup.close();
    await check(oauthIdentity.email, null, 'unverified OAuth fixture did not qualify before callback');
    const oneTapSetup = await open();
    const oneTap = await signup(oneTapSetup, oneTapIdentity.email);
    await verify(oneTapSetup, oneTap.link, oneTapIdentity.email);
    const oneTapTotp = await enrollTotp(oneTapSetup);
    await linkGoogleFixture(oneTap.userId, oneTapIdentity.subject);
    await oneTapSetup.close();

    const oauthLogin = await open();
    const oneTapLogin = await open();
    const fake = await installGoogleBrowserFake(oauthLogin, {
      clientId: googleClientId, redirectUri: `${webBaseUrl}${AUTH_GOOGLE_CALLBACK_PATH}`, authorizationCode: googleAuthorizationCode,
    });
    const oauthPage = await oauthLogin.newPage();
    await oauthPage.goto(`${webBaseUrl}/login`, { waitUntil: 'domcontentloaded' });
    const callback = oauthPage.waitForResponse((response) => new URL(response.url()).pathname === AUTH_GOOGLE_CALLBACK_PATH);
    const [, oneTapResponse] = await Promise.all([
      oauthPage.getByTestId('continue-google').click(),
      post(oneTapLogin, AUTH_ONE_TAP_CALLBACK_PATH, { idToken: oneTapCredential, callbackURL: `${webBaseUrl}/start` }),
    ]);
    assert((await callback).status() === 302, 'Google OAuth callback did not redirect');
    assert(fake.served().authorizations === 1 && fake.failures().length === 0, 'Google OAuth did not complete through the local fake');
    await oauthPage.waitForURL((url) => url.origin === webBaseUrl && url.pathname === '/start', { timeout: 15000 });
    await expectSession(oauthLogin, oauthIdentity.email);
    await check(oauthIdentity.email, oauth.memberId, 'completed Google OAuth callback with provider email verification qualified');
    await oauthLogin.close();

    const challenged = z.object({ twoFactorRedirect: z.literal(true) }).safeParse(oneTapResponse);
    assert(challenged.success, 'One Tap did not hand off to the enrolled second factor');
    const oneTapPage = await oneTapLogin.newPage();
    await oneTapPage.goto(`${webBaseUrl}/login?twoFactor=required`, { waitUntil: 'domcontentloaded' });
    await oneTapPage.getByTestId('two-factor-challenge').waitFor({ state: 'visible', timeout: 15000 });
    await check(oneTapIdentity.email, null, 'One Tap with a pending second factor did not qualify');
    await completeTotp(oneTapPage, oneTapTotp);
    await expectSession(oneTapLogin, oneTapIdentity.email);
    await check(oneTapIdentity.email, oneTap.memberId, 'One Tap with a completed second factor qualified');
    await oneTapLogin.close();

    const passkeyEmail = 'entitlement-passkey@together.dev';
    const passkey = await open();
    await passkey.addInitScript(() => window.localStorage.setItem('together-language', 'en'));
    const credential = await signup(passkey, passkeyEmail);
    const passkeyPage = await verify(passkey, credential.link, passkeyEmail);
    await installVirtualAuthenticator(passkeyPage);
    await passkeyPage.goto(`${webBaseUrl}/account`, { waitUntil: 'domcontentloaded' });
    await passkeyPage.getByRole('tab', { name: en.account.tabs.security }).click();
    await passkeyPage.getByTestId('add-passkey-open').click();
    await passkeyPage.getByTestId('passkey-name').fill('Entitlement fixture passkey');
    await passkeyPage.getByTestId('passkey-proof-password').fill(password);
    await passkeyPage.getByTestId('add-passkey').click();
    await passkeyPage.getByText('Entitlement fixture passkey', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await post(passkey, BETTER_AUTH_SIGN_OUT_PATH, {});
    await check(passkeyEmail, null, 'passkey registration did not qualify');
    await passkeyPage.goto(`${webBaseUrl}/login`, { waitUntil: 'domcontentloaded' });
    const authenticated = authResponse(passkeyPage, AUTH_PASSKEY_AUTHENTICATION_PATH);
    await passkeyPage.getByTestId('signin-passkey').click();
    await assertNoBrowserSessionToken(await authenticated, 'Entitlement fixture passkey sign-in');
    await expectSession(passkey, passkeyEmail);
    await check(passkeyEmail, credential.memberId, 'completed passkey sign-in qualified');
    await passkey.close();
    await fixture.close();

    const buyerWorkspace = new URL(webBaseUrl);
    buyerWorkspace.hostname = `${magicLinkWorkspace}.localhost`;
    const buyerOrigin = buyerWorkspace.origin;
    const buyerId = await prepareMagicLinkBuyer(databaseUrl);
    const buyerMemberId = await attachMemberGrant(buyerId, magicLinkBuyerEmail, {
      tenantId: magicLinkWorkspace, productId: magicLinkProductId,
    });
    const buyerFixture = await openEntitlementFixture(buyerOrigin, magicLinkOwnerEmail, magicLinkProductId);
    const buyer = await open();
    const buyerPage = await buyer.newPage();
    const returnTo = '/account';
    await buyerPage.goto(`${buyerOrigin}/login?${new URLSearchParams({ returnTo }).toString()}`, { waitUntil: 'domcontentloaded' });
    await requestMagicLink(buyerPage, magicLinkBuyerEmail);
    const devLink = buyerPage.getByTestId('open-magic-link');
    await devLink.waitFor({ state: 'visible', timeout: 15000 });
    const href = await devLink.getAttribute('href');
    assert(href !== null, 'Buyer magic link was missing from the local dev sink');
    const link = new URL(href);
    assert(link.origin === buyerOrigin && link.pathname === AUTH_MAGIC_LINK_VERIFICATION_PATH, 'Unexpected buyer magic-link destination');
    await buyerFixture.check(magicLinkBuyerEmail, null, 'verified buyer did not qualify before following the magic link');
    try {
      await buyerPage.goto(link.toString(), { waitUntil: 'domcontentloaded' });
      await buyerPage.waitForURL((url) => url.origin === buyerOrigin && url.pathname === returnTo, { timeout: 15000 });
    } catch {
      throw new E2eFailure('Buyer magic link did not return to the workspace account page');
    }
    await expectSession(buyer, magicLinkBuyerEmail, buyerOrigin);
    await buyerFixture.check(magicLinkBuyerEmail, buyerMemberId, 'completed buyer magic-link sign-in qualified');
    await buyer.close();
    await buyerFixture.close();
  } finally {
    await browser.close();
  }
};

const callbackAddresses = [
  { label: 'a letter outside Latin-1 and a quote', sent: '/account?note=\u017c"', answered: '/account?note=%C5%BC%22' },
  { label: 'plain ASCII', sent: '/account?note=plain', answered: '/account?note=plain' },
] as const;

const runCallbackAddressPaths = async (webBaseUrl: string): Promise<void> => {
  const browser = await launchBrowser();
  const open = async (): Promise<{ context: BrowserContext; page: Page }> => {
    const context = await browser.newContext({ serviceWorkers: 'block', extraHTTPHeaders: nextClientHeaders() });
    await restrictBrowserToLocalRequests(context);
    return { context, page: await context.newPage() };
  };
  const openLoginSending = async (path: string, callbackURL: string): Promise<{ context: BrowserContext; page: Page }> => {
    const opened = await open();
    await opened.page.route((url) => url.pathname === path, async (route) => {
      const body = z.record(z.string(), z.unknown()).parse(route.request().postDataJSON());
      await route.continue({ postData: JSON.stringify({ ...body, callbackURL }) });
    });
    await opened.page.goto(`${webBaseUrl}/login`, { waitUntil: 'domcontentloaded' });
    return opened;
  };
  const answerOf = (page: Page, path: string): Promise<Response> =>
    page.waitForResponse((response) => new URL(response.url()).pathname === path, { timeout: 15000 });
  const expectReturn = async (page: Page, response: Response, status: number, address: string, label: string): Promise<void> => {
    assert(response.status() === status, `${label} answered HTTP ${response.status()}`);
    const location = await response.headerValue('location');
    assert(location === address, `${label} answered the address ${String(location)}`);
    await page.waitForURL((url) => url.href === address, { timeout: 15000 });
    console.log(`auth-e2e: ${label} OK`);
  };
  try {
    for (const { label, sent, answered } of callbackAddresses) {
      const { context, page } = await openLoginSending(AUTH_EMAIL_SIGN_IN_PATH, webBaseUrl + sent);
      const answer = answerOf(page, AUTH_EMAIL_SIGN_IN_PATH);
      await signInWithPassword(page, SMOKE_TENANT_MEMBER_EMAIL, DEMO_SEED_PASSWORD);
      await expectReturn(page, await answer, 200, webBaseUrl + answered, `password sign-in returning to ${label}`);
      await context.close();
    }

    const registration = await open();
    const email = 'callback-address@example.test';
    const signedUp = await registration.context.request.post(`${webBaseUrl}${BETTER_AUTH_SIGN_UP_PATH}`, {
      headers: { origin: webBaseUrl },
      data: { name: 'Example account', email, password: passwordFixture('callback-address'), termsAccepted: true, callbackURL: `${webBaseUrl}/login` },
      maxRedirects: 0,
    });
    assert(signedUp.ok(), `callback address registration answered HTTP ${signedUp.status()}`);
    const link = await emailVerificationLink(registration.context, webBaseUrl, email);
    for (const { label, sent, answered } of callbackAddresses) {
      link.searchParams.set('callbackURL', webBaseUrl + sent);
      const answer = answerOf(registration.page, AUTH_EMAIL_VERIFICATION_PATH);
      await registration.page.goto(link.href, { waitUntil: 'domcontentloaded' });
      await expectReturn(registration.page, await answer, 302, webBaseUrl + answered, `e-mail verification returning to ${label}`);
    }
    await registration.context.close();

    for (const { label, sent, answered } of callbackAddresses) {
      const { context, page } = await openLoginSending(AUTH_SOCIAL_SIGN_IN_PATH, webBaseUrl + sent);
      const fake = await installGoogleBrowserFake(context, {
        clientId: googleClientId, redirectUri: `${webBaseUrl}${AUTH_GOOGLE_CALLBACK_PATH}`, authorizationCode: callbackAddressGoogleCode,
      });
      const answer = answerOf(page, AUTH_GOOGLE_CALLBACK_PATH);
      await page.getByTestId('continue-google').click();
      await expectReturn(page, await answer, 302, webBaseUrl + answered, `Google sign-in returning to ${label}`);
      assert(fake.served().authorizations === 1 && fake.failures().length === 0, 'Google sign-in did not complete through the local fake');
      await context.close();
    }
  } finally {
    await browser.close();
  }
};

const startedAt = Date.now();
let server: ChildProcess | null = null;
let oidcServer: ChildProcess | null = null;
let databaseCreated = false;
let webDirCreated = false;
try {
  console.log('auth-e2e: preparing isolated database...');
  await setupDatabase(baseDatabaseUrl);
  databaseCreated = true;
  await migrateAndSeed(e2eDatabaseUrl);
  await removeRedundantSeededSubdomain(e2eDatabaseUrl);
  const oidcClientId = await prepareOidcClient(e2eDatabaseUrl);
  if (!entitlementProofOnly) {
    await prepareWelcomePurchases(e2eDatabaseUrl);
    await prepareAttributionPurchase(e2eDatabaseUrl);
    await prepareCheckoutAnalytics(e2eDatabaseUrl);
  }
  console.log('auth-e2e: building the web SPA...');
  mkdirSync(dirname(webDistDir), { recursive: true });
  mkdirSync(webDistDir);
  webDirCreated = true;
  await buildWeb();
  const port = await ephemeralPort(loopbackProof);
  const connectUrl = `http://127.0.0.1:${port}`;
  const webBaseUrl = `http://acme.localhost:${port}`;
  const signer = createGoogleSigner(googleClientId);
  console.log(`auth-e2e: booting server on port ${port}...`);
  server = await bootServer({
    port,
    healthUrl: `${connectUrl}/api/health`,
    entry: GOOGLE_FAKE_SERVER_ENTRY,
    ...(loopbackProof ? { loopback: { entryArgs: ['--entitlement-proof'], readyLine: loopbackReadyLine } } : {}),
    env: {
      ...(loopbackProof ? {
        NODE_ENV: 'test',
        NODE_OPTIONS: '--max-old-space-size=4096',
        PATH: process.env['PATH'],
        HOME: process.env['HOME'],
        TMPDIR: process.env['TMPDIR'],
      } : {}),
      DATABASE_URL: e2eDatabaseUrl,
      APP_BASE_URL: webBaseUrl,
      APP_BASE_DOMAIN: 'localhost',
      WEB_DIST_DIR: webDistPath,
      AUTH_DEV_EXPOSE_MAGIC_LINKS: 'true',
      AUTH_TRUSTED_PROXY_HEADER: E2E_CLIENT_ADDRESS_HEADER,
      EMAIL_PROVIDER: 'dev',
      SIMULATED_PAYMENTS: 'true',
      GOOGLE_CLIENT_ID: googleClientId,
      GOOGLE_CLIENT_SECRET: googleClientSecret,
      ...googleFakeEnv({
        clientId: googleClientId, clientSecret: googleClientSecret, redirectUri: `${webBaseUrl}${AUTH_GOOGLE_CALLBACK_PATH}`,
        jwk: signer.jwk, idTokensByCode: {
          [googleAuthorizationCode]: signer.idToken(oauthIdentity),
          [callbackAddressGoogleCode]: signer.idToken(callbackAddressGoogleIdentity),
        },
      }),
    },
  });
  if (loopbackProof) console.log(loopbackReadyLine);
  if (!entitlementProofOnly) {
    const studioBaseUrl = `http://studio.localhost:${port}`;
    await runStudioSettingsReturnTo(studioBaseUrl);
    await runPasswordResetPath(createAuthE2eTransport(connectUrl, webBaseUrl), webBaseUrl);
    await runTotpPath(createAuthE2eTransport(connectUrl, webBaseUrl));
    await runEmptySecureSessionCookiePath(createAuthE2eTransport(connectUrl, webBaseUrl));
    await runIdentifierFirstPath(webBaseUrl);
    await runMagicLinkReturnToPath(webBaseUrl);
    await runCallbackAddressPaths(webBaseUrl);
    await runWelcomePurchases({ connectUrl, webBaseUrl: studioBaseUrl, canonicalOrigin: studioBaseUrl, launchBrowser });
    await runAttributionPurchase(studioBaseUrl, launchBrowser);
    await runSignedOutDownloadReturn(studioBaseUrl, launchBrowser);
    await runCheckoutAnalyticsNavigation(studioBaseUrl, launchBrowser);
    await runFurgonetkaCheckoutNavigation(webBaseUrl, launchBrowser);
    const oidcPort = await ephemeralPort();
    const oidcBaseUrl = `http://localhost:${oidcPort}`;
    await prepareOidcRecentAuthenticationAccount(e2eDatabaseUrl);
    oidcServer = await bootServer({
      port: oidcPort, healthUrl: `${oidcBaseUrl}/api/health`, entry: GOOGLE_FAKE_SERVER_ENTRY,
      env: {
        DATABASE_URL: e2eDatabaseUrl, APP_BASE_URL: oidcBaseUrl, APP_BASE_DOMAIN: undefined,
        WEB_DIST_DIR: webDistPath, AUTH_DEV_EXPOSE_MAGIC_LINKS: 'true', EMAIL_PROVIDER: 'dev', SIMULATED_PAYMENTS: 'true',
        AUTH_TRUSTED_PROXY_HEADER: E2E_CLIENT_ADDRESS_HEADER, OIDC_PROVIDER: 'enabled',
        OIDC_SIGNING_KEYS: JSON.stringify([await generateOidcSigningKey()]), SIGN_IN_CLIENT_HOSTS: `${SMOKE_TENANT_ID}=client.example`,
        GOOGLE_CLIENT_ID: googleClientId, GOOGLE_CLIENT_SECRET: googleClientSecret,
        ...googleFakeEnv({
          clientId: googleClientId, clientSecret: googleClientSecret, redirectUri: `${oidcBaseUrl}${AUTH_GOOGLE_CALLBACK_PATH}`,
          jwk: signer.jwk, idTokensByCode: { [oidcRecentAuthenticationGoogleCode]: signer.idToken(oidcRecentAuthenticationIdentity) },
        }),
      },
    });
    await runOidcPasswordAndDeniedPaths(oidcBaseUrl, e2eDatabaseUrl, oidcClientId);
    await runOidcRecentAuthenticationPaths(oidcBaseUrl, oidcClientId, signer.idToken(oidcRecentAuthenticationIdentity));
    assert(!readServerOutput(oidcServer).includes(GOOGLE_FAKE_FAILURE_MARKER), 'The local Google adapter rejected an unexpected OIDC server request');
    await runPasskeyPath(webBaseUrl, oidcBaseUrl, oidcClientId);
    await runPasswordChangeSessionsPath(webBaseUrl);
    await runEmailChangePath({
      webBaseUrl, foreignBaseUrl: studioBaseUrl, databaseUrl: e2eDatabaseUrl, launchBrowser, clientHeaders: nextClientHeaders,
    });
  }
  await runEntitlementProofPath(webBaseUrl, e2eDatabaseUrl, signer.idToken(oneTapIdentity));
  assert(!readServerOutput(server).includes(GOOGLE_FAKE_FAILURE_MARKER), 'The local Google adapter rejected an unexpected request');
  console.log(`\nauth-e2e: PASS (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`);
} catch (error) {
  const message = error instanceof E2eFailure ? error.message : String(error);
  console.error(`\nauth-e2e: FAIL\n${message}`);
  process.exitCode = 1;
} finally {
  if (oidcServer) await killServer(oidcServer);
  if (server) await killServer(server);
  if (webDirCreated) rmSync(webDistDir, { recursive: true, force: true });
  if (databaseCreated) await dropDatabase(baseDatabaseUrl);
}
