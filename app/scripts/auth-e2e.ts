import type { ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { en } from '../apps/web/src/i18n/en.js';

import { generate } from 'otplib';
import pg from 'pg';
import { chromium, type Browser, type BrowserContext, type Page, type Response, type Route } from 'playwright-core';
import { z } from 'zod';

import { AUTH_POLICY } from '#adapters/auth/create-auth.js';
import {
  createAuthE2eClient,
  emptySecureSessionCookieHeader,
  sessionCookieOf,
  type AuthE2eTransport,
} from '#adapters/auth/e2e-http.js';
import { uniqueTestDatabaseName } from '#adapters/db/test-database-name.js';
import { API_PATHS } from '#core/contract/index.js';
import { SMOKE_TENANT_CREATOR_EMAIL, SMOKE_TENANT_MEMBER_EMAIL } from '#core/domain/index.js';

import {
  bootServer,
  delay,
  ephemeralPort,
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

const viteBin = join(rootDir, 'node_modules/.bin/vite');
const webDistDir = join(rootDir, 'dist/web');
const chromeExecutablePath = process.env['PLAYWRIGHT_CHROME_EXECUTABLE_PATH'];

const E2E_DB = uniqueTestDatabaseName('together_auth_e2e');
const baseDatabaseUrl = resolveE2eDatabaseUrl(process.env);
assertSafeE2eDatabaseReset(baseDatabaseUrl, E2E_DB, process.env);
const e2eUrlObject = new URL(baseDatabaseUrl);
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
    await client.query(`DROP DATABASE IF EXISTS ${E2E_DB} WITH (FORCE)`);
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

const buildWeb = async (): Promise<void> => {
  const build = await run(viteBin, ['build', '--config', 'apps/web/vite.config.ts'], {});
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
    browser = await chromium.launch(
      chromeExecutablePath
        ? { executablePath: chromeExecutablePath, headless: true }
        : { channel: 'chrome', headless: true },
    );
    const context = await browser.newContext();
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
  assert(secret !== null && secret.length > 0, `totpURI did not contain a secret: ${enrollment.totpURI}`);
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
    browser = await chromium.launch(
      chromeExecutablePath
        ? { executablePath: chromeExecutablePath, headless: true }
        : { channel: 'chrome', headless: true },
    );
    const context = await browser.newContext();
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

const runMagicLinkReturnToPath = async (webBaseUrl: string): Promise<void> => {
  const protectedLessonPath = '/my/courses/course-acme/lessons/lesson-acme-intro';
  const protectedLessonUrl = `${protectedLessonPath}#installation-notes`;
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch(
      chromeExecutablePath
        ? { executablePath: chromeExecutablePath, headless: true }
        : { channel: 'chrome', headless: true },
    );
    for (const language of ['en', 'pl'] as const) {
      const context = await browser.newContext();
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
    }
    console.log('auth-e2e: magic-link returnTo path OK');
  } finally {
    if (browser) await browser.close();
  }
};

const runPasskeyPath = async (webBaseUrl: string): Promise<void> => {
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch(
      chromeExecutablePath
        ? { executablePath: chromeExecutablePath, headless: true }
        : { channel: 'chrome', headless: true },
    );
    const context = await browser.newContext();
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    page.on('pageerror', (error) => console.log(`  [browser:pageerror] ${error.message}`));
    await page.addInitScript(
      "Object.defineProperty(PublicKeyCredential, 'isConditionalMediationAvailable', { configurable: true, value: () => Promise.resolve(false) })",
    );
    const cdp = await context.newCDPSession(page);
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
    const launched = await chromium.launch(
      chromeExecutablePath
        ? { executablePath: chromeExecutablePath, headless: true }
        : { channel: 'chrome', headless: true },
    );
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

const startedAt = Date.now();
let server: ChildProcess | null = null;
try {
  console.log('auth-e2e: preparing isolated database...');
  await setupDatabase(baseDatabaseUrl);
  await migrateAndSeed(e2eDatabaseUrl);
  await prepareWelcomePurchases(e2eDatabaseUrl);
  await prepareAttributionPurchase(e2eDatabaseUrl);
  await prepareCheckoutAnalytics(e2eDatabaseUrl);
  console.log('auth-e2e: building the web SPA...');
  await buildWeb();
  const port = await ephemeralPort();
  const connectUrl = `http://127.0.0.1:${port}`;
  const webBaseUrl = `http://acme.localhost:${port}`;
  console.log(`auth-e2e: booting server on port ${port}...`);
  server = await bootServer({
    port,
    healthUrl: `${connectUrl}/api/health`,
    env: {
      DATABASE_URL: e2eDatabaseUrl,
      APP_BASE_URL: webBaseUrl,
      APP_BASE_DOMAIN: 'localhost',
      WEB_DIST_DIR: 'dist/web',
      AUTH_DEV_EXPOSE_MAGIC_LINKS: 'true',
      EMAIL_PROVIDER: 'dev',
      SIMULATED_PAYMENTS: 'true',
    },
  });
  await runPasswordResetPath(createAuthE2eTransport(connectUrl, webBaseUrl), webBaseUrl);
  await runTotpPath(createAuthE2eTransport(connectUrl, webBaseUrl));
  await runEmptySecureSessionCookiePath(createAuthE2eTransport(connectUrl, webBaseUrl));
  await runIdentifierFirstPath(webBaseUrl);
  await runMagicLinkReturnToPath(webBaseUrl);
  const studioBaseUrl = `http://studio.localhost:${port}`;
  await runWelcomePurchases({ connectUrl, webBaseUrl: studioBaseUrl, canonicalOrigin: studioBaseUrl });
  await runAttributionPurchase(studioBaseUrl);
  await runSignedOutDownloadReturn(studioBaseUrl);
  await runCheckoutAnalyticsNavigation(studioBaseUrl);
  await runFurgonetkaCheckoutNavigation(webBaseUrl);
  await runPasskeyPath(webBaseUrl);
  await runPasswordChangeSessionsPath(webBaseUrl);
  console.log(`\nauth-e2e: PASS (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`);
} catch (error) {
  const message = error instanceof E2eFailure ? error.message : String(error);
  console.error(`\nauth-e2e: FAIL\n${message}`);
  process.exitCode = 1;
} finally {
  if (server) await killServer(server);
  rmSync(webDistDir, { recursive: true, force: true });
  await dropDatabase(baseDatabaseUrl);
}
