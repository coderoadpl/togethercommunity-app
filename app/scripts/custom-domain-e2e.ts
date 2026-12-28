import type { ChildProcess } from 'node:child_process';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { en } from '../apps/web/src/i18n/en.js';

import { generate } from 'otplib';
import pg from 'pg';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { z } from 'zod';

import {
  AUTH_POLICY,
  BETTER_AUTH_MAGIC_LINK_PATH,
  BETTER_AUTH_SESSION_PATH,
  BETTER_AUTH_SIGN_OUT_PATH,
  BETTER_AUTH_TWO_FACTOR_TOTP_PATH,
} from '#adapters/auth/create-auth.js';
import {
  AUTH_EMAIL_SIGN_IN_PATH,
  AUTH_EMAIL_VERIFICATION_PATH,
  AUTH_GOOGLE_CALLBACK_PATH,
  AUTH_LINK_SOCIAL_PATH,
  AUTH_PASSKEY_AUTHENTICATION_PATH,
  AUTH_PASSKEY_REGISTRATION_PATH,
} from '#adapters/auth/e2e-http.js';
import { uniqueTestDatabaseName } from '#adapters/db/test-database-name.js';
import { API_PATHS, API_ROUTES } from '#core/contract/index.js';
import { CART_MAX_LINES, CART_MAX_UNITS, DEMO_SEED_PASSWORD, SMOKE_TENANT_COURSE_PRODUCT_ID, SMOKE_TENANT_COURSE_TITLE, SMOKE_TENANT_CREATOR_EMAIL, SMOKE_TENANT_MEMBER_EMAIL } from '#core/domain/index.js';
import { storedStorefrontCart, STOREFRONT_CART_HANDOFF_STORAGE_KEY, STOREFRONT_CART_STORAGE_KEY } from '#core/domain/storefront-cart-lines.js';

import {
  bootServer,
  delay,
  ephemeralPort,
  killServer,
  rootDir,
  run,
  tsxBin,
} from './server-harness.js';
import { openFakeCheckout, runBuyerJourney } from './buyer-journey-e2e.js';
import { withCheckoutPage } from './checkout-e2e-helpers.js';
import { assertSafeE2eDatabaseReset, resolveE2eDatabaseUrl } from './e2e-config.js';
import { GOOGLE_FAKE_SERVER_ENTRY, createGoogleSigner, googleFakeEnv } from './google-fake.js';
import { requestMagicLink, signInWithPassword } from './login-flow.js';
import { webhookSignatureHeader } from './purchase-e2e-provider.js';
import { prepareWelcomePurchases, restrictBrowserToLocalRequests, runWelcomePurchases } from './purchase-welcome-e2e.js';

const viteBin = join(rootDir, 'node_modules/.bin/vite');
const webDistDir = join(rootDir, 'dist/web');
const chromeExecutablePath = process.env['PLAYWRIGHT_CHROME_EXECUTABLE_PATH'];

const PLATFORM_BASE_DOMAIN = 'platform.localhost';
const CUSTOM_HOST = `course.acme.${PLATFORM_BASE_DOMAIN}`;
const CUSTOM_ORIGIN = `https://${CUSTOM_HOST}`;
const STUDIO_CUSTOM_HOST = `files.studio.${PLATFORM_BASE_DOMAIN}`;
const TENANT_HOST = `acme.${PLATFORM_BASE_DOMAIN}`;
const CREATOR_PASSWORD = 'demo-password-15';
const PROTECTED_LESSON_PATH = '/my/courses/course-acme/lessons/lesson-acme-intro';

const E2E_DB = uniqueTestDatabaseName('together_custom_domain_e2e');
const baseDatabaseUrl = resolveE2eDatabaseUrl(process.env);
assertSafeE2eDatabaseReset(baseDatabaseUrl, E2E_DB, process.env);
const e2eUrlObject = new URL(baseDatabaseUrl);
e2eUrlObject.pathname = `/${E2E_DB}`;
const e2eDatabaseUrl = e2eUrlObject.toString();

class E2eFailure extends Error {}
function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new E2eFailure(message);
}

interface HostResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

const devMagicLinkSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    magicLink: z.object({
      email: z.string(),
      url: z.string().url(),
      token: z.string(),
    }).nullable(),
  }),
});

const authErrorSchema = z.object({ code: z.string() });

const originRefusalSchema = z.object({
  ok: z.literal(false),
  error: z.object({ code: z.literal('forbidden'), message: z.literal('Request origin is not allowed') }),
});

const devEmailSchema = z.object({
  ok: z.literal(true),
  data: z.object({ email: z.object({ text: z.string() }).nullable() }),
});

const verifiedMeSchema = z.object({
  ok: z.literal(true),
  data: z.object({ email: z.string(), emailVerified: z.boolean() }),
});

const meSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    email: z.string(),
    tenant: z.object({
      name: z.string(),
      memberId: z.string().nullable(),
    }).nullable(),
  }),
});

const parseJson = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
};

const setupDatabase = async (adminUrl: string): Promise<void> => {
  const client = new pg.Client({ connectionString: adminUrl });
  try {
    await client.connect();
    await client.query(`DROP DATABASE IF EXISTS ${E2E_DB} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${E2E_DB}`);
  } catch (cause) {
    throw new E2eFailure(
      `Could not prepare the custom-domain-e2e database "${E2E_DB}". Is the dev Postgres up (pnpm run db:up)?\n${String(cause)}`,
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

const approveManualDomain = async (client: pg.Client, domain: string): Promise<void> => {
  await client.query(
    `WITH approved AS (
       UPDATE tenant_domains SET verified = true, verified_at = date_trunc('milliseconds', now())
       WHERE domain = $1 AND kind = 'custom' AND provider = 'manual' AND verified = false
       RETURNING id, tenant_id, verified_at
     ), assigned AS (
       INSERT INTO surface_assignments (tenant_id, role, domain_id, updated_at)
       SELECT tenant_id, 'main', id, verified_at FROM approved
       WHERE NOT EXISTS (
         SELECT 1 FROM tenant_domains other
         WHERE other.tenant_id = approved.tenant_id AND other.kind = 'custom' AND other.verified AND other.id <> approved.id
       )
       ON CONFLICT (tenant_id, role) DO NOTHING
       RETURNING tenant_id, domain_id, updated_at
     )
     INSERT INTO surface_assignment_events (id, tenant_id, role, previous_domain_id, new_domain_id, actor_user_id, at)
     SELECT 'manual-approval:' || domain_id || ':main', tenant_id, 'main', NULL, domain_id, NULL, updated_at FROM assigned`,
    [domain],
  );
};

const attachCustomDomain = async (databaseUrl: string): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const [id, tenantId, domain] of [
      ['domain-acme-custom', 'tenant-acme', CUSTOM_HOST],
      ['domain-studio-custom', 'tenant-studio', STUDIO_CUSTOM_HOST],
    ] as const) {
      await client.query(
        `INSERT INTO tenant_domains (id, tenant_id, domain, kind) VALUES ($1, $2, $3, 'custom') ON CONFLICT (domain) DO NOTHING`,
        [id, tenantId, domain],
      );
      await approveManualDomain(client, domain);
    }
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
  const build = await run(viteBin, ['build', '--config', 'apps/web/vite.config.ts'], { APP_BASE_DOMAIN: PLATFORM_BASE_DOMAIN });
  assert(build.code === 0, `Web build failed:\n${build.stdout}${build.stderr}`);
};

const launchBrowser = (): Promise<Browser> => chromium.launch(
  chromeExecutablePath
    ? { executablePath: chromeExecutablePath, headless: true }
    : { headless: true },
);

const sessionCookies = async (context: BrowserContext) =>
  (await context.cookies()).filter((cookie) => cookie.name.endsWith('session_token'));

const requestWithHost = (
  connectUrl: string,
  path: string,
  host: string,
  init: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<HostResponse> =>
  new Promise((resolve, reject) => {
    const target = new URL(path, connectUrl);
    const headers: Record<string, string> = { host, ...(init.headers ?? {}) };
    if (init.body !== undefined) headers['content-length'] = String(Buffer.byteLength(init.body));
    const request = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        method: init.method ?? 'GET',
        path: `${target.pathname}${target.search}`,
        headers,
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
        });
        response.on('end', () => resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body,
        }));
      },
    );
    request.on('error', reject);
    if (init.body !== undefined) request.write(init.body);
    request.end();
  });

const postMagicLink = async (
  connectUrl: string,
  input: { host: string; origin: string; email: string; callbackURL: string },
): Promise<HostResponse> =>
  requestWithHost(connectUrl, BETTER_AUTH_MAGIC_LINK_PATH, input.host, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: input.origin,
    },
    body: JSON.stringify({ email: input.email, callbackURL: input.callbackURL }),
  });

const readMagicLink = async (connectUrl: string, host: string, email: string): Promise<string> => {
  const response = await requestWithHost(
    connectUrl,
    `${API_PATHS.devMagicLink}?email=${encodeURIComponent(email)}`,
    host,
  );
  assert(response.status === 200, `dev magic-link read failed (HTTP ${response.status}): ${response.body}`);
  const parsed = devMagicLinkSchema.parse(parseJson(response.body));
  const magicLink = parsed.data.magicLink;
  assert(magicLink !== null, `no dev magic link was stored for ${email}`);
  return magicLink.url;
};

const setCookieValues = (headers: IncomingHttpHeaders): string[] => {
  const value = headers['set-cookie'];
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
};

const sessionCookiePair = (headers: IncomingHttpHeaders): string => {
  const cookie = setCookieValues(headers).find((entry) =>
    entry.includes('better-auth.session_token=') && !entry.includes('Max-Age=0'));
  assert(cookie !== undefined, `magic-link callback did not set a session cookie: ${JSON.stringify(headers)}`);
  const pair = cookie.split(';')[0] ?? '';
  assert(pair.includes('='), `session cookie was malformed: ${cookie}`);
  return pair;
};

const addSessionCookie = async (
  context: BrowserContext,
  customBaseUrl: string,
  cookiePair: string,
): Promise<void> => {
  const separator = cookiePair.indexOf('=');
  assert(separator > 0, `session cookie pair was malformed: ${cookiePair}`);
  await context.addCookies([{
    name: cookiePair.slice(0, separator),
    value: cookiePair.slice(separator + 1),
    url: customBaseUrl,
    httpOnly: true,
    secure: false,
  }]);
};

const followMagicLinkWithHost = async (
  connectUrl: string,
  link: string,
): Promise<HostResponse> => {
  const url = new URL(link);
  return requestWithHost(connectUrl, `${url.pathname}${url.search}`, CUSTOM_HOST);
};

const runCustomHostSignIn = async (customBaseUrl: string, tenantBaseUrl: string): Promise<void> => {
  let browser: Browser | null = null;
  try {
    browser = await launchBrowser();
    const context = await browser.newContext();
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();

    await page.goto(`${customBaseUrl}/login`, { waitUntil: 'networkidle' });
    await signInWithPassword(page, SMOKE_TENANT_CREATOR_EMAIL, CREATOR_PASSWORD);
    await page.waitForURL('**/start', { timeout: 20000 });
    await page.goto(`${customBaseUrl}/panel`, { waitUntil: 'networkidle' });
    await page.getByTestId('tenant-name').waitFor({ state: 'visible', timeout: 20000 });
    assert(
      (await page.getByTestId('tenant-name').textContent()) === 'Acme Courses',
      'the custom domain did not open the Acme workspace',
    );

    const cookies = await sessionCookies(context);
    assert(cookies.length === 1, `expected one session cookie, saw ${cookies.length}`);
    assert(
      cookies[0]?.domain === CUSTOM_HOST,
      `session cookie escaped the custom host: ${String(cookies[0]?.domain)}`,
    );

    await page.goto(`${tenantBaseUrl}/panel`, { waitUntil: 'networkidle' });
    await page.getByTestId('login-email').waitFor({ state: 'visible', timeout: 20000 });
    console.log('custom-domain-e2e: password sign-in scoped to the custom host OK');
    await context.close();
  } finally {
    if (browser) await browser.close();
  }
};

const runMemberLessonVisit = async (browser: Browser, tenantBaseUrl: string, foreignOrigin: URL): Promise<void> => {
  const context = await browser.newContext();
  await restrictBrowserToLocalRequests(context);
  const page = await context.newPage();
  await page.goto(`${tenantBaseUrl}/login`, { waitUntil: 'networkidle' });
  await signInWithPassword(page, SMOKE_TENANT_MEMBER_EMAIL, DEMO_SEED_PASSWORD);
  await page.waitForURL(`${tenantBaseUrl}/start`);
  const home = meSchema.parse(parseJson((await fetchInPage(page, API_PATHS.me)).body)).data;
  assert(home.email === SMOKE_TENANT_MEMBER_EMAIL && home.tenant?.memberId === 'member-acme-smoke', 'Expected the enrolled Acme member');
  const lesson = (id: string) => fetchInPage(page, API_PATHS.studentLesson.replace(':lessonId', id));
  const own = await lesson('lesson-acme-intro');
  assert(own.status === 200, 'The enrolled member could not open the Acme lesson');
  z.object({ data: z.object({ authenticated: z.literal(true), lesson: z.object({ id: z.literal('lesson-acme-intro') }) }) }).parse(parseJson(own.body));

  await page.goto(foreignOrigin.href, { waitUntil: 'networkidle' });
  await page.getByTestId('foreign-tenant-notice').waitFor({ state: 'visible' });
  assert(new URL(page.url()).origin === foreignOrigin.origin, 'Expected the Studio community host');
  const foreign = await lesson('lesson-js-functions-1');
  const visitor = await fetchInPage(page, API_PATHS.me);
  assert(visitor.status === 200, 'The visiting member was signed out during the lesson request');
  z.object({ data: z.object({ email: z.literal(home.email), tenantAccess: z.literal('none'), tenant: z.null() }) }).parse(parseJson(visitor.body));
  assert(foreign.status === 401, `Expected a locked Studio lesson for the signed-in Acme member, got HTTP ${foreign.status}`);
  console.log('custom-domain-e2e: signed-in Acme member reads the Acme lesson but not the Studio lesson OK');
  await context.close();
};

const runCrossTenantVisitor = async (tenantBaseUrl: string): Promise<void> => {
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext();
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    await page.goto(`${tenantBaseUrl}/login`, { waitUntil: 'networkidle' });
    await signInWithPassword(page, SMOKE_TENANT_CREATOR_EMAIL, CREATOR_PASSWORD);
    await page.waitForURL('**/start', { timeout: 20000 });
    const cookies = await sessionCookies(context);
    assert(cookies.some((cookie) => cookie.domain === `.${PLATFORM_BASE_DOMAIN}`), 'platform sign-in did not share its session cookie');
    const foreignOrigin = new URL(tenantBaseUrl);
    foreignOrigin.hostname = `studio.${PLATFORM_BASE_DOMAIN}`;
    for (const path of ['/', '/panel']) {
      await page.goto(new URL(path, foreignOrigin).href, { waitUntil: 'networkidle' });
      await page.getByTestId('foreign-tenant-notice').waitFor({ state: 'visible', timeout: 20000 });
      assert(new URL(page.url()).pathname === '/', 'foreign studio entry did not redirect home');
      await page.getByText(en.anon.eyebrow, { exact: true }).waitFor({ state: 'visible' });
      assert(await page.getByText(en.errors.messageForbidden, { exact: true }).count() === 0, 'visitor entry showed a permission error');
      assert(await page.getByTestId('foreign-tenant-notice').textContent().then((text) => text?.includes(SMOKE_TENANT_CREATOR_EMAIL) === true), 'visitor notice omitted the signed-in account');
      await page.getByRole('banner').getByRole('button', { name: en.tenant.signOut, exact: true }).waitFor({ state: 'visible' });
      const me = await page.request.get(new URL(API_PATHS.me, foreignOrigin).href);
      assert(me.status() === 200, 'foreign-host /api/me did not return 200');
      const identity = z.object({ data: z.object({ tenantAccess: z.literal('none'), tenant: z.null() }) }).safeParse(await me.json());
      assert(identity.success, 'foreign-host identity did not resolve as a visitor');
    }
    await page.getByRole('link', { name: en.tenant.visitorOwnCommunity }).click();
    await page.getByRole('link', { name: /Acme Courses/u }).waitFor({ state: 'visible', timeout: 20000 });
    await page.goto(foreignOrigin.href, { waitUntil: 'networkidle' });
    await page.getByRole('banner').getByTestId('anon-sign-out').click();
    try {
      await page.getByTestId('login-email').waitFor({ state: 'visible', timeout: 20000 });
    } catch (cause) {
      throw new E2eFailure(`Header sign-out failed at ${page.url()}: ${await page.locator('body').innerText()}\n${String(cause)}`);
    }
    assert((await sessionCookies(context)).length === 0, 'header sign-out retained the shared session');
    const signedOutMe = await page.request.get(new URL(API_PATHS.me, foreignOrigin).href);
    assert(signedOutMe.status() === 401, `header sign-out left foreign-host /api/me answering HTTP ${signedOutMe.status()}`);
    console.log('custom-domain-e2e: shared session falls back to a foreign-tenant visitor OK');
    await context.close();
    await runMemberLessonVisit(browser, tenantBaseUrl, foreignOrigin);
  } finally {
    await browser.close();
  }
};

const addVirtualPasskeyAuthenticator = async (context: BrowserContext, page: Page) => {
  page.on('pageerror', (error) => console.log(`  [browser:pageerror] ${error.message}`));
  await page.addInitScript(
    "Object.defineProperty(PublicKeyCredential, 'isConditionalMediationAvailable', { configurable: true, value: () => Promise.resolve(false) })",
  );
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { cdp, authenticatorId };
};

const runCustomHostPasskey = async (customBaseUrl: string): Promise<void> => {
  let browser: Browser | null = null;
  try {
    browser = await launchBrowser();
    const context = await browser.newContext();
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    await addVirtualPasskeyAuthenticator(context, page);

    await page.goto(`${customBaseUrl}/login`, { waitUntil: 'networkidle' });
    await signInWithPassword(page, SMOKE_TENANT_CREATOR_EMAIL, CREATOR_PASSWORD);
    await page.waitForURL('**/start', { timeout: 20000 });
    await page.goto(`${customBaseUrl}/panel`, { waitUntil: 'networkidle' });
    await page.getByTestId('tenant-name').waitFor({ state: 'visible', timeout: 20000 });

    await page.getByTestId('section-settings').click();
    await page.getByRole('tab', { name: en.settingsNavigation.security }).click();
    await page.getByRole('tab', { name: en.settingsNavigation.teamAccount }).click();
    await page.waitForURL(/#security$/);
    await page.getByTestId('passkey-name').fill('Custom Domain Passkey');
    await page.getByTestId('passkey-proof-password').fill(CREATOR_PASSWORD);
    await page.getByTestId('add-passkey').click();
    try {
      await page.locator('[data-testid^="toast-success-"]').first().waitFor({ state: 'visible', timeout: 20000 });
    } catch (cause) {
      const alert = await page.getByRole('alert').first().textContent().catch(() => null);
      throw new E2eFailure(
        `passkey registration on the custom host did not confirm. alert=${String(alert)}\n${String(cause)}`,
      );
    }

    await page.getByTestId('user-menu').click();
    await page.getByTestId('sign-out').click();
    await page.getByTestId('signin-passkey').waitFor({ state: 'visible', timeout: 20000 });
    await page.getByTestId('signin-passkey').click();
    await page.waitForURL('**/start', { timeout: 20000 });
    await page.goto(`${customBaseUrl}/panel`, { waitUntil: 'networkidle' });
    await page.getByTestId('tenant-name').waitFor({ state: 'visible', timeout: 20000 });
    assert(
      (await page.getByTestId('tenant-name').textContent()) === 'Acme Courses',
      'passkey sign-in on the custom host did not open the Acme workspace',
    );
    console.log('custom-domain-e2e: passkey ceremony on the custom host OK');
    await context.close();
  } finally {
    if (browser) await browser.close();
  }
};

const submitPasskeyCeremony = async (page: Page, ceremony: 'registration' | 'authentication', testId: string) => {
  const origin = new URL(page.url()).origin;
  const path = ceremony === 'registration' ? AUTH_PASSKEY_REGISTRATION_PATH : AUTH_PASSKEY_AUTHENTICATION_PATH;
  const verificationUrl = `${origin}${path}`;
  const [response] = await Promise.all([
    page.waitForResponse((candidate) => candidate.url() === verificationUrl && candidate.request().method() === 'POST', { timeout: 20000 }),
    page.getByTestId(testId).click(),
  ]);
  assert(response.ok(), `passkey ${ceremony} at ${origin} returned HTTP ${response.status()}: ${await response.text()}`);
};

const runSharedWorkspacePasskey = async (workspaceBaseUrl: string, configuredBaseUrl: string): Promise<void> => {
  const email = 'creator@together.dev';
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext();
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    const { cdp, authenticatorId } = await addVirtualPasskeyAuthenticator(context, page);

    await page.goto(`${workspaceBaseUrl}/login`, { waitUntil: 'networkidle' });
    await signInWithPassword(page, email, CREATOR_PASSWORD);
    await page.waitForURL('**/start', { timeout: 20000 });
    await page.goto(`${workspaceBaseUrl}/panel/settings#security`, { waitUntil: 'networkidle' });
    await page.getByTestId('passkey-name').fill('Shared Workspace Passkey');
    await page.getByTestId('passkey-proof-password').fill(CREATOR_PASSWORD);
    await submitPasskeyCeremony(page, 'registration', 'add-passkey');
    await page.locator('[data-testid^="toast-success-"]').first().waitFor({ state: 'visible', timeout: 20000 });
    const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
    assert(credentials.length === 1 && credentials[0]?.rpId === PLATFORM_BASE_DOMAIN, 'the virtual authenticator did not register one shared-RP passkey');

    for (const baseUrl of [workspaceBaseUrl, configuredBaseUrl]) {
      await page.getByTestId('user-menu').click();
      await page.getByTestId('sign-out').click();
      await page.getByTestId('signin-passkey').waitFor({ state: 'visible', timeout: 20000 });
      await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' });
      const meUrl = `${baseUrl}${API_PATHS.me}`;
      assert((await page.request.get(meUrl)).status() === 401, `a session remained before passkey sign-in at ${baseUrl}`);
      await submitPasskeyCeremony(page, 'authentication', 'signin-passkey');
      const me = await page.request.get(meUrl);
      assert(me.ok(), `passkey sign-in at ${baseUrl} did not create a session (HTTP ${me.status()})`);
      assert(verifiedMeSchema.parse(await me.json()).data.email === email, `passkey sign-in at ${baseUrl} resolved the wrong account`);
      if (baseUrl === workspaceBaseUrl) {
        await page.waitForURL('**/start', { timeout: 20000 });
        await page.goto(`${workspaceBaseUrl}/panel`, { waitUntil: 'networkidle' });
      }
    }

    console.log('custom-domain-e2e: one passkey registers and signs in on the second workspace and signs in on the configured host OK');
    await context.close();
  } finally {
    await browser.close();
  }
};

const runCustomDomainMagicLink = async (
  connectUrl: string,
  tenantBaseUrl: string,
): Promise<void> => {
  const customOrigin = CUSTOM_ORIGIN;
  const callbackURL = `${customOrigin}/login?verification=verified`;
  const request = await postMagicLink(connectUrl, {
    host: CUSTOM_HOST,
    origin: customOrigin,
    email: SMOKE_TENANT_MEMBER_EMAIL,
    callbackURL,
  });
  assert(request.status === 200, `custom-domain magic-link request failed (HTTP ${request.status}): ${request.body}`);

  const link = await readMagicLink(connectUrl, CUSTOM_HOST, SMOKE_TENANT_MEMBER_EMAIL);
  const linkUrl = new URL(link);
  assert(linkUrl.origin === customOrigin, `magic-link origin was ${linkUrl.origin}, expected ${customOrigin}`);
  assert(
    linkUrl.origin !== new URL(tenantBaseUrl).origin,
    `magic-link origin fell back to the tenant subdomain: ${link}`,
  );

  const verified = await followMagicLinkWithHost(connectUrl, link);
  assert(verified.status === 302, `custom-domain magic-link callback returned HTTP ${verified.status}: ${verified.body}`);
  const location = verified.headers.location;
  assert(location !== undefined, 'custom-domain magic-link callback did not redirect');
  assert(
    new URL(location, customOrigin).origin === customOrigin,
    `custom-domain magic-link callback redirected outside the custom origin: ${location}`,
  );

  const cookie = sessionCookiePair(verified.headers);
  const me = await requestWithHost(connectUrl, API_PATHS.me, CUSTOM_HOST, {
    headers: { cookie },
  });
  assert(me.status === 200, `custom-domain session did not authorize /api/me (HTTP ${me.status}): ${me.body}`);
  const parsed = meSchema.parse(parseJson(me.body));
  assert(parsed.data.email === SMOKE_TENANT_MEMBER_EMAIL, `custom-domain session resolved ${parsed.data.email}`);
  assert(parsed.data.tenant?.name === 'Acme Courses', 'custom-domain session did not resolve the Acme tenant');
  assert(parsed.data.tenant.memberId !== null, 'custom-domain session did not resolve a member identity');
  console.log('custom-domain-e2e: custom-domain-magic-link OK');
};

const runCustomDomainMagicLinkCrossOriginRejected = async (
  connectUrl: string,
  tenantBaseUrl: string,
): Promise<void> => {
  const response = await postMagicLink(connectUrl, {
    host: CUSTOM_HOST,
    origin: CUSTOM_ORIGIN,
    email: SMOKE_TENANT_MEMBER_EMAIL,
    callbackURL: `${tenantBaseUrl}/login?verification=verified`,
  });
  assert(response.status === 400, `cross-origin magic-link request returned HTTP ${response.status}: ${response.body}`);
  const parsed = authErrorSchema.parse(parseJson(response.body));
  assert(
    parsed.code === 'INVALID_MAGIC_LINK_CALLBACK_ORIGIN',
    `cross-origin magic-link request returned ${parsed.code}`,
  );
  console.log('custom-domain-e2e: custom-domain-magic-link-cross-origin-rejected OK');
};

const runCustomDomainReturnTo = async (
  connectUrl: string,
  customBaseUrl: string,
): Promise<void> => {
  let browser: Browser | null = null;
  try {
    browser = await launchBrowser();
    const context = await browser.newContext();
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    await page.goto(`${customBaseUrl}${PROTECTED_LESSON_PATH}`, { waitUntil: 'networkidle' });
    await page.waitForURL(
      (url) =>
        url.origin === new URL(customBaseUrl).origin &&
        url.pathname === '/login' &&
        url.searchParams.get('returnTo') === PROTECTED_LESSON_PATH,
      { timeout: 20000 },
    );
    await requestMagicLink(page, SMOKE_TENANT_MEMBER_EMAIL);
    const devLink = page.getByTestId('open-magic-link');
    await devLink.waitFor({ state: 'visible', timeout: 20000 });
    const href = await devLink.getAttribute('href');
    assert(href !== null, 'returnTo dev magic link was missing');

    const verified = await followMagicLinkWithHost(connectUrl, href);
    assert(verified.status === 302, `returnTo magic-link callback returned HTTP ${verified.status}: ${verified.body}`);
    const location = verified.headers.location;
    assert(location !== undefined, 'returnTo magic-link callback did not redirect');
    const callback = new URL(location, customBaseUrl);
    assert(
      callback.origin === new URL(customBaseUrl).origin,
      `returnTo magic-link callback left the custom host: ${location}`,
    );
    await addSessionCookie(context, customBaseUrl, sessionCookiePair(verified.headers));
    await page.goto(callback.toString(), { waitUntil: 'networkidle' });
    await page.waitForURL(
      (url) => url.origin === new URL(customBaseUrl).origin && url.pathname === PROTECTED_LESSON_PATH,
      { timeout: 20000 },
    );
    assert(
      page.url() === `${customBaseUrl}${PROTECTED_LESSON_PATH}`,
      `custom-domain returnTo landed at ${page.url()}`,
    );
    console.log('custom-domain-e2e: custom-domain-return-to OK');
    await context.close();
  } finally {
    if (browser) await browser.close();
  }
};

const readVerificationLink = async (connectUrl: string, email: string): Promise<URL> => {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const response = await fetch(new URL(`${API_PATHS.devEmail}?to=${encodeURIComponent(email)}`, connectUrl));
    assert(response.ok, `dev email read failed (HTTP ${response.status})`);
    const parsed = devEmailSchema.parse(await response.json());
    const candidate = parsed.data.email?.text.match(/https?:\/\/\S+/gu)
      ?.map((match) => new URL(match))
      .find((url) => url.pathname === AUTH_EMAIL_VERIFICATION_PATH);
    if (candidate !== undefined) return candidate;
    await delay(100);
  }
  throw new E2eFailure(`no verification email arrived for ${email}`);
};

const currentTotp = async (secret: string): Promise<string> => {
  const periodMilliseconds = AUTH_POLICY.totpPeriodSeconds * 1000;
  const remainingMilliseconds = periodMilliseconds - (Date.now() % periodMilliseconds);
  if (remainingMilliseconds < 5000) await delay(remainingMilliseconds + 100);
  return generate({ secret, digits: AUTH_POLICY.totpDigits, period: AUTH_POLICY.totpPeriodSeconds });
};

const readIdentity = async (context: BrowserContext, customBaseUrl: string) => {
  const response = await context.request.get(`${customBaseUrl}${API_PATHS.me}`);
  if (response.status() === 401) return null;
  assert(response.status() === 200, `custom-host /api/me returned HTTP ${response.status()}`);
  return verifiedMeSchema.parse(await response.json()).data;
};

const markEmailUnverified = async (databaseUrl: string, email: string): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const result = await client.query('UPDATE "user" SET email_verified = false WHERE email = $1', [email]);
    assert(result.rowCount === 1, `could not reset email verification for ${email}`);
  } finally {
    await client.end();
  }
};

const runCustomDomainVerificationTwoFactor = async (
  connectUrl: string,
  customBaseUrl: string,
  tenantBaseUrl: string,
): Promise<void> => {
  const email = 'verification-two-factor-e2e@together.dev';
  const password = 'verification-password-15';
  const returnTo = '/account?tab=security';
  const customHostOrigin = new URL(customBaseUrl).origin;
  const challengeUrl = new URL(
    `/login?${new URLSearchParams({ twoFactor: 'required', verification: 'verified', returnTo }).toString()}`,
    customBaseUrl,
  ).toString();
  let browser: Browser | null = null;
  try {
    browser = await launchBrowser();
    const context = await browser.newContext();
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();

    await page.goto(`${customBaseUrl}/register?${new URLSearchParams({ returnTo }).toString()}`, { waitUntil: 'networkidle' });
    await page.getByLabel(en.auth.nameLabel, { exact: true }).fill('Verification Two-Factor');
    await page.getByLabel(en.auth.emailLabel, { exact: true }).fill(email);
    await page.getByLabel(en.auth.passwordLabel, { exact: true }).fill(password);
    await page.getByRole('button', { name: en.auth.createAccount, exact: true }).click();
    await page.getByRole('heading', { name: en.auth.registeredTitle, exact: true }).waitFor({
      state: 'visible', timeout: 20000,
    });
    const registered = await readIdentity(context, customBaseUrl);
    assert(registered?.email === email, 'custom-host sign-up did not create a session');
    assert(!registered.emailVerified, 'custom-host sign-up was verified before the link was opened');
    const link = await readVerificationLink(connectUrl, email);
    assert(link.origin === CUSTOM_ORIGIN, `verification link origin was ${link.origin}, expected ${CUSTOM_ORIGIN}`);
    const callback = link.searchParams.get('callbackURL');
    assert(
      callback !== null && new URL(callback).origin === customHostOrigin,
      `verification callback left the custom host: ${String(callback)}`,
    );
    const callbackUrl = new URL(callback);
    assert(
      callbackUrl.pathname === '/login'
        && callbackUrl.searchParams.get('verification') === 'verified'
        && callbackUrl.searchParams.get('returnTo') === returnTo,
      `verification callback did not carry the sign-up returnTo: ${callback}`,
    );

    await page.goto(`${customBaseUrl}${returnTo}`, { waitUntil: 'networkidle' });
    await page.getByTestId('enable-2fa-open').click();
    await page.getByTestId('enable-2fa-password').fill(password);
    await page.getByTestId('enable-2fa').click();
    await page.getByTestId('two-factor-manual-setup').click();
    const totpUri = await page.getByTestId('totp-uri').textContent();
    assert(totpUri !== null, 'two-factor enrollment did not return an authenticator URI');
    const secret = new URL(totpUri).searchParams.get('secret');
    assert(secret !== null, 'two-factor enrollment did not return an authenticator secret');
    await page.getByTestId('two-factor-next').click();
    await page.getByTestId('verify-totp-code').fill(await currentTotp(secret));
    await page.getByTestId('backup-codes').waitFor({ state: 'visible', timeout: 20000 });
    await page.getByRole('checkbox', { name: en.security.backupCodesSaved }).check();
    await page.getByTestId('two-factor-finish').click();
    await page.getByTestId('two-factor-done-close').click();
    await page.getByTestId('two-factor-manage').waitFor({ state: 'visible', timeout: 20000 });

    const signOut = async (): Promise<void> => {
      const signedOut = await context.request.post(`${customBaseUrl}${BETTER_AUTH_SIGN_OUT_PATH}`, {
        headers: { origin: customHostOrigin },
        data: {},
      });
      assert(signedOut.ok(), `custom-host sign-out failed (HTTP ${signedOut.status()})`);
      assert((await sessionCookies(context)).length === 0, 'sign-out left a session cookie behind');
      assert(await readIdentity(context, customBaseUrl) === null, 'sign-out left the session usable');
    };

    const openLinkToChallenge = async (callbackURL: string): Promise<void> => {
      const browserLink = new URL(`${link.pathname}${link.search}`, customBaseUrl);
      browserLink.searchParams.set('callbackURL', callbackURL);
      const verificationResponse = page.waitForResponse((response) =>
        new URL(response.url()).pathname === AUTH_EMAIL_VERIFICATION_PATH);
      await page.goto(browserLink.toString(), { waitUntil: 'networkidle' });
      const verified = await verificationResponse;
      assert(verified.status() === 302, `verification link with callback ${callbackURL} returned HTTP ${verified.status()}`);
      assert(
        verified.headers()['location'] === challengeUrl,
        `verification link with callback ${callbackURL} redirected to ${String(verified.headers()['location'])} instead of ${challengeUrl}`,
      );
      await page.waitForURL(
        (url) =>
          url.origin === customHostOrigin
          && url.pathname === '/login'
          && url.searchParams.get('twoFactor') === 'required'
          && url.searchParams.get('verification') === 'verified'
          && url.searchParams.get('returnTo') === returnTo,
        { timeout: 20000 },
      );
      await page.getByTestId('two-factor-challenge').waitFor({ state: 'visible', timeout: 20000 });

      assert((await sessionCookies(context)).length === 0, 'verification set a session cookie before the TOTP step');
      assert(await readIdentity(context, customBaseUrl) === null, 'verification signed in before the TOTP step');
      const challengeCookies = (await context.cookies()).filter((cookie) => cookie.name.endsWith('two_factor'));
      assert(
        challengeCookies.length === 1 && challengeCookies[0]?.domain === CUSTOM_HOST,
        `the two-factor challenge cookie was not host-only on the custom host: ${JSON.stringify(challengeCookies)}`,
      );
    };

    const completeChallenge = async (): Promise<void> => {
      await page.getByTestId('two-factor-code').fill(await currentTotp(secret));
      const completion = page.waitForResponse((response) =>
        new URL(response.url()).pathname === BETTER_AUTH_TWO_FACTOR_TOTP_PATH);
      await page.getByTestId('verify-login-totp').click();
      const completed = await completion;
      assert(completed.status() === 200, `TOTP completion returned HTTP ${completed.status()}`);
      try {
        await page.waitForURL(
          (url) =>
            url.origin === customHostOrigin
            && url.pathname === '/account'
            && url.searchParams.get('tab') === 'security',
          { timeout: 20000 },
        );
      } catch (cause) {
        throw new E2eFailure(`TOTP completion did not continue to ${returnTo}: landed at ${page.url()}\n${String(cause)}`);
      }
      const identity = await readIdentity(context, customBaseUrl);
      assert(identity?.email === email, 'TOTP completion did not sign the verified account in');
      assert(identity.emailVerified, 'the session after TOTP completion is not verified');
      const cookies = await sessionCookies(context);
      assert(
        cookies.length === 1 && cookies[0]?.domain === CUSTOM_HOST,
        `the session cookie after TOTP completion escaped the custom host: ${JSON.stringify(cookies.map((cookie) => cookie.domain))}`,
      );
    };

    await signOut();
    await openLinkToChallenge(callback);
    await completeChallenge();
    console.log('custom-domain-e2e: email verification with two-factor challenged on the custom host OK');

    await signOut();
    // A verification link signs in, and so challenges, only while the account is still unverified.
    await markEmailUnverified(e2eDatabaseUrl, email);
    const tenantCallback = new URL(`/login?${new URLSearchParams({ verification: 'verified', returnTo }).toString()}`, tenantBaseUrl);
    await openLinkToChallenge(tenantCallback.toString());
    await completeChallenge();
    console.log('custom-domain-e2e: a workspace-subdomain verification callback stays challenged on the custom host OK');
    await context.close();
  } finally {
    if (browser) await browser.close();
  }
};

const SELF_SERVE_HOST = 'shop.acme.example';

const readDomainRow = async (
  databaseUrl: string,
  domain: string,
): Promise<{ verified: boolean; provider: string; kind: string } | null> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const result = await client.query<{ verified: boolean; provider: string; kind: string }>(
      'SELECT verified, provider, kind FROM tenant_domains WHERE domain = $1',
      [domain],
    );
    return result.rows[0] ?? null;
  } finally {
    await client.end();
  }
};

const verifyDomainRow = async (databaseUrl: string, domain: string): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await approveManualDomain(client, domain);
  } finally {
    await client.end();
  }
};

/** Node's fetch drops a custom Host header, and the domain has no DNS record. */
const getWithHost = (connectUrl: string, path: string, host: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const target = new URL(path, connectUrl);
    const request = httpRequest(
      { hostname: target.hostname, port: target.port, path: target.pathname, headers: { host } },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
        });
        response.on('end', () => resolve(body));
      },
    );
    request.on('error', reject);
    request.end();
  });

const resolveTenantThroughHost = async (
  connectUrl: string,
  host: string,
): Promise<string | null> => {
  const body = await getWithHost(connectUrl, '/api/public/offer', host);
  const parsed = z
    .object({ ok: z.literal(true), data: z.object({ tenant: z.object({ name: z.string() }) }) })
    .safeParse(JSON.parse(body));
  return parsed.success ? parsed.data.data.tenant.name : null;
};

const runSelfServeAdd = async (input: {
  tenantBaseUrl: string;
  connectUrl: string;
  databaseUrl: string;
}): Promise<void> => {
  let browser: Browser | null = null;
  try {
    browser = await launchBrowser();
    const context = await browser.newContext();
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    await page.goto(`${input.tenantBaseUrl}/login`, { waitUntil: 'networkidle' });
    await signInWithPassword(page, SMOKE_TENANT_CREATOR_EMAIL, CREATOR_PASSWORD);
    await page.waitForURL('**/start', { timeout: 20000 });
    await page.goto(`${input.tenantBaseUrl}/panel`, { waitUntil: 'networkidle' });
    await page.getByTestId('tenant-name').waitFor({ state: 'visible', timeout: 20000 });
    await page.goto(`${input.tenantBaseUrl}/panel/settings#addresses`, { waitUntil: 'networkidle' });

    await page.getByTestId('tenant-domain-input').fill(`shop.acme.${PLATFORM_BASE_DOMAIN}`);
    await page.getByTestId('tenant-domain-add').click();
    await page.locator('[data-testid^="toast-error-"]').first().waitFor({ state: 'visible', timeout: 20000 });
    assert(
      await readDomainRow(input.databaseUrl, `shop.acme.${PLATFORM_BASE_DOMAIN}`) === null,
      'the platform base domain was accepted as a custom domain',
    );
    console.log('custom-domain-e2e: self-serve add refused a platform subdomain OK');

    await page.getByTestId('tenant-domain-input').fill(SELF_SERVE_HOST);
    await page.getByTestId('tenant-domain-add').click();
    const row = page.getByTestId(`tenant-domain-${SELF_SERVE_HOST}`);
    await row.waitFor({ state: 'visible', timeout: 20000 });
    assert(
      (await row.textContent())?.includes('Waiting for DNS') === true,
      'a self-serve domain did not land in the pending state',
    );

    const pending = await readDomainRow(input.databaseUrl, SELF_SERVE_HOST);
    assert(
      pending?.verified === false && pending.provider === 'manual' && pending.kind === 'custom',
      `manual mode stored an unexpected row: ${JSON.stringify(pending)}`,
    );
    console.log('custom-domain-e2e: self-serve add stored a pending manual row OK');

    await verifyDomainRow(input.databaseUrl, SELF_SERVE_HOST);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId(`tenant-domain-status-${SELF_SERVE_HOST}`).waitFor({
      state: 'visible',
      timeout: 20000,
    });
    assert(
      (await page.getByTestId(`tenant-domain-status-${SELF_SERVE_HOST}`).textContent()) === en.tenantDomains.statusActive,
      'the Studio did not show the operator-verified domain as active',
    );

    const resolved = await resolveTenantThroughHost(input.connectUrl, SELF_SERVE_HOST);
    assert(
      resolved === 'Acme Courses',
      `the self-serve host did not resolve the Acme workspace: ${String(resolved)}`,
    );
    console.log('custom-domain-e2e: operator flip made the self-serve host resolve OK');

    await page.goto(`${input.tenantBaseUrl}/panel/settings#addresses`, { waitUntil: 'networkidle' });
    await page.getByTestId(`tenant-domain-remove-${SELF_SERVE_HOST}`).click();
    await page.getByTestId('tenant-domain-remove-confirm').click();
    await row.waitFor({ state: 'detached', timeout: 20000 });
    assert(
      await readDomainRow(input.databaseUrl, SELF_SERVE_HOST) === null,
      'removing the domain left its row behind',
    );
    console.log('custom-domain-e2e: self-serve removal deleted the row OK');
    await context.close();
  } finally {
    if (browser) await browser.close();
  }
};

const runStudioDomainStatus = async (tenantBaseUrl: string): Promise<void> => {
  let browser: Browser | null = null;
  try {
    browser = await launchBrowser();
    const context = await browser.newContext();
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    await page.goto(`${tenantBaseUrl}/login`, { waitUntil: 'networkidle' });
    await signInWithPassword(page, SMOKE_TENANT_CREATOR_EMAIL, CREATOR_PASSWORD);
    await page.waitForURL('**/start', { timeout: 20000 });
    await page.goto(`${tenantBaseUrl}/panel`, { waitUntil: 'networkidle' });
    await page.getByTestId('tenant-name').waitFor({ state: 'visible', timeout: 20000 });
    await page.goto(`${tenantBaseUrl}/panel/settings#addresses`, { waitUntil: 'networkidle' });
    const row = page.getByTestId(`tenant-domain-${CUSTOM_HOST}`);
    await row.waitFor({ state: 'visible', timeout: 20000 });
    assert(
      (await row.textContent())?.includes(CUSTOM_HOST) === true,
      'the settings page did not list the custom domain',
    );
    console.log('custom-domain-e2e: studio domain status OK');
    await context.close();
  } finally {
    if (browser) await browser.close();
  }
};

const runActiveDomainRemoval = async (customBaseUrl: string, tenantBaseUrl: string): Promise<void> => {
  const settingsPath = '/panel/settings?source=domains#domains';
  const canonicalSettingsUrl = tenantBaseUrl + settingsPath;
  const canonicalLoginUrl = `${tenantBaseUrl}/login?${new URLSearchParams({ returnTo: settingsPath })}`;
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext();
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    await page.goto(`${customBaseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await signInWithPassword(page, SMOKE_TENANT_CREATOR_EMAIL, CREATOR_PASSWORD);
    await page.waitForURL('**/start', { timeout: 20000 });
    await page.goto(customBaseUrl + settingsPath, { waitUntil: 'domcontentloaded' });
    await page.getByTestId(`tenant-domain-remove-${CUSTOM_HOST}`).click();
    await Promise.all([
      page.waitForURL(canonicalSettingsUrl, { waitUntil: 'commit', timeout: 20000 }),
      page.getByTestId('tenant-domain-remove-confirm').click(),
    ]);
    await page.waitForURL(canonicalLoginUrl, { timeout: 20000 });
    await signInWithPassword(page, SMOKE_TENANT_CREATOR_EMAIL, CREATOR_PASSWORD);
    await page.waitForURL(canonicalSettingsUrl, { timeout: 20000 });
    await page.locator('#domains').getByTestId('tenant-canonical-address').waitFor({ state: 'visible', timeout: 20000 });
    console.log('custom-domain-e2e: active domain removal returns to the same settings on the canonical origin OK');
  } finally {
    await browser.close();
  }
};

const SURFACE_HOSTS = {
  studio: `team.acme.${PLATFORM_BASE_DOMAIN}`,
  storefront: `store.acme.${PLATFORM_BASE_DOMAIN}`,
  checkout: `pay.acme.${PLATFORM_BASE_DOMAIN}`,
} as const;

const RECOVERY_HOSTS = {
  studio: `team.acme.${PLATFORM_BASE_DOMAIN}`,
  member: 'learn.acme-academy.localhost',
} as const;

const writeSurfaceDomains = async (databaseUrl: string, hosts: Readonly<Record<string, string>>, present: boolean): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const [surface, domain] of Object.entries(hosts)) {
      await client.query(
        present
          ? `INSERT INTO tenant_domains (id, tenant_id, domain, kind, verified, verified_at)
             VALUES ($1, 'tenant-acme', $2, 'custom', true, now())`
          : 'DELETE FROM tenant_domains WHERE id = $1 AND domain = $2',
        [`domain-acme-surface-${surface}`, domain],
      );
    }
  } finally {
    await client.end();
  }
};

const fetchInPage = (page: Page, path: string, body?: unknown) =>
  page.evaluate(async ({ path: target, body: payload }) => {
    const response = await fetch(target, payload === undefined
      ? { credentials: 'same-origin' }
      : {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
    return { status: response.status, body: await response.text() };
  }, { path, body });

const assertAnonymousOnPublicHost = async (
  connectUrl: string,
  host: string,
  cookiePair: string,
): Promise<void> => {
  const unknownGet = await requestWithHost(connectUrl, '/api/zz-unregistered', host);
  const unknownPost = await requestWithHost(connectUrl, '/api/zz-unregistered', host, { method: 'POST' });
  assert(unknownGet.status === 404 && unknownPost.status === 404, `an unknown API path did not answer 404 on ${host}`);
  const origin = `http://${host}`;
  const probes = [
    { path: BETTER_AUTH_SESSION_PATH, method: 'GET', unknown: unknownGet },
    { path: API_PATHS.me, method: 'GET', unknown: unknownGet },
    { path: AUTH_EMAIL_SIGN_IN_PATH, method: 'POST', unknown: unknownPost },
  ] as const;
  for (const probe of probes) {
    const response = await requestWithHost(connectUrl, probe.path, host, {
      method: probe.method,
      headers: probe.method === 'POST'
        ? { cookie: cookiePair, origin, 'content-type': 'application/json' }
        : { cookie: cookiePair },
      ...(probe.method === 'POST'
        ? { body: JSON.stringify({ email: SMOKE_TENANT_CREATOR_EMAIL, password: CREATOR_PASSWORD }) }
        : {}),
    });
    assert(
      response.status === 404 && response.body === probe.unknown.body,
      `${probe.method} ${probe.path} on ${host} did not answer like an unknown route: HTTP ${response.status} ${response.body}`,
    );
    assert(setCookieValues(response.headers).length === 0, `${probe.path} on ${host} set a cookie`);
  }
  const withSession = await requestWithHost(connectUrl, API_PATHS.publicSurfaces, host, { headers: { cookie: cookiePair } });
  const anonymous = await requestWithHost(connectUrl, API_PATHS.publicSurfaces, host);
  assert(
    withSession.status === 200 && withSession.body === anonymous.body,
    `the public surface map on ${host} changed with a Studio session: HTTP ${withSession.status} ${withSession.body}`,
  );
  assert(setCookieValues(withSession.headers).length === 0, `the public surface map on ${host} set a cookie`);
};

const assertStorefrontShell = async (
  connectUrl: string,
  input: { host: string; storefrontOrigin: string; checkoutOrigin: string; cookiePair: string },
): Promise<void> => {
  const origin = `http://${input.host}`;
  const shell = await requestWithHost(connectUrl, '/', input.host, { headers: { cookie: input.cookiePair } });
  assert(shell.status === 200, `the Storefront host did not serve the shop shell at / (HTTP ${shell.status}): ${shell.body}`);
  assert(String(shell.headers['content-type']).startsWith('text/html'), `the shop shell was not HTML: ${String(shell.headers['content-type'])}`);
  assert(shell.body.includes('data-testid="storefront-catalogue-list"'), `the shop shell did not render the catalogue page: ${shell.body}`);
  assert(shell.body.includes(`">${SMOKE_TENANT_COURSE_TITLE}</a></h2>`), `the catalogue did not list the fixture product: ${shell.body}`);
  const shopPath = await requestWithHost(connectUrl, '/shop?utm_source=e2e', input.host);
  assert(shopPath.status === 302 && shopPath.headers.location === `${input.storefrontOrigin}/?utm_source=e2e`, `/shop did not redirect to the catalogue at / (HTTP ${shopPath.status}, ${String(shopPath.headers.location)})`);
  assert(!/<script/i.test(shell.body), 'the shop shell contained a script');
  assert(setCookieValues(shell.headers).length === 0, 'the shop shell set a cookie');
  const policy = String(shell.headers['content-security-policy']).replace(/'nonce-[^']+'/g, "'nonce'");
  const expectedPolicy = [
    "default-src 'self'",
    "script-src 'self' 'nonce'",
    "style-src 'self' 'nonce'",
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    `form-action 'self' ${input.checkoutOrigin}`,
    "frame-ancestors 'none'",
  ].join('; ');
  assert(policy === expectedPolicy, `the shop shell policy was not the storefront policy: ${policy}`);
  const canonicalLink = `<link rel="canonical" href="${input.storefrontOrigin}/">`;
  assert(shell.body.includes(canonicalLink), `the shop shell did not name its canonical address: ${shell.body}`);
  const loadedAddresses = [...shell.body.replace(canonicalLink, '').matchAll(/<(?!a\s)[a-z]+\s[^>]*?\b(?:src|srcset|href|action)="([^"]*)"/g)]
    .map((match) => match[1] ?? '');
  assert(loadedAddresses.includes('/brand.css'), 'the shop shell did not link its stylesheet');
  for (const address of loadedAddresses) {
    assert(new URL(address, origin).origin === origin, `the shop shell loads ${address} from outside ${origin}`);
  }
  const stylesheet = await requestWithHost(connectUrl, '/brand.css', input.host);
  assert(stylesheet.status === 200 && String(stylesheet.headers['content-type']).startsWith('text/css'), `/brand.css did not answer with a stylesheet (HTTP ${stylesheet.status})`);
  assert(stylesheet.body.includes('--brand-accent'), `/brand.css had no accent: ${stylesheet.body}`);
  assert(setCookieValues(stylesheet.headers).length === 0, '/brand.css set a cookie');
  const sitemap = await requestWithHost(connectUrl, '/sitemap.xml', input.host);
  assert(sitemap.status === 200 && sitemap.body.includes(`<loc>${input.storefrontOrigin}/</loc>`), `the sitemap did not list the catalogue (HTTP ${sitemap.status}): ${sitemap.body}`);
  assert(sitemap.body.includes(`<loc>${input.storefrontOrigin}/p/`), `the sitemap listed no product page: ${sitemap.body}`);
  const robots = await requestWithHost(connectUrl, '/robots.txt', input.host);
  assert(robots.body.includes(`Sitemap: ${input.storefrontOrigin}/sitemap.xml\n`), `the Storefront host did not point crawlers at its sitemap: ${robots.body}`);
  const missing = await requestWithHost(connectUrl, '/p/zz-unknown', input.host);
  assert(missing.status === 404 && missing.body.includes('data-testid="storefront-not-found"'), `an unknown shop path did not answer with the shop not-found page (HTTP ${missing.status})`);
  assert(setCookieValues(missing.headers).length === 0, 'the shop not-found page set a cookie');
};

const VARIANT_PRODUCTS = [
  { id: '5d8f1c52-7a34-4c0e-9b61-2f4a6d3e8c10', slug: 'e2e-print', title: 'E2E print A3', label: 'A3', amountCents: 4900, onHand: 5 },
  { id: '6e9a2d63-8b45-4d1f-8c72-3a5b7e4f9d21', slug: 'e2e-print-large', title: 'E2E print A2', label: 'A2', amountCents: 5900, onHand: 4 },
  { id: '7fab3e74-9c56-4e2a-9d83-4b6c8f5aae32', slug: 'e2e-print-framed', title: 'E2E print framed', label: 'Framed', amountCents: 9900, onHand: 0 },
] as const;

const writeVariantProducts = async (databaseUrl: string, present: boolean): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const { id, slug, title, label, amountCents, onHand } of VARIANT_PRODUCTS) {
      await client.query(`DELETE FROM products WHERE tenant_id = 'tenant-acme' AND id = $1`, [id]);
      if (!present) continue;
      await client.query(
        `INSERT INTO products (id, tenant_id, type, slug, title, description, price_cents, currency, published, variant_group, variant_label, vat_rate, created_at)
         VALUES ($1, 'tenant-acme', 'physical', $2, $3, '', $4, 'PLN', true, 'e2e-print', $5, '23', '2026-01-01T00:00:00.000Z')`,
        [id, slug, title, amountCents, label],
      );
      await client.query(
        `INSERT INTO product_prices (id, tenant_id, product_id, kind, amount_cents, currency, active, created_at)
         VALUES ($1, 'tenant-acme', $2, 'one_time', $3, 'PLN', true, '2026-01-01T00:00:00.000Z')`,
        [`price-${id}`, id, amountCents],
      );
      await client.query(`INSERT INTO product_stock (tenant_id, product_id, on_hand, updated_at) VALUES ('tenant-acme', $1, $2, now())`, [id, onHand]);
    }
  } finally {
    await client.end();
  }
};

const assertShownVariant = async (page: Page, expected: { slug: string; label: string; price: string; quantity: string | null }): Promise<void> => {
  const { slug, label, price, quantity } = expected;
  await page.locator('a[data-variant][aria-current="page"]').filter({ hasText: label }).waitFor({ state: 'visible', timeout: 20000 });
  assert(new URL(page.url()).pathname === `/p/${slug}`, `the ${label} variant is shown at ${page.url()}`);
  const shownPrice = (await page.getByTestId('storefront-product-price').innerText()).replace(/\s/gu, ' ');
  assert(shownPrice === price, `the ${label} variant shows the price ${shownPrice}`);
  const soldOut = await page.getByTestId('storefront-product-sold-out').isVisible();
  const controls = await page.locator('main :is(form, input, button)').count();
  assert(soldOut === (quantity === null) && (controls > 0) === (quantity !== null), `the ${label} variant shows the wrong purchase state`);
  if (quantity === null) return;
  const shownQuantity = await page.locator('input[name="quantity"]').inputValue();
  assert(shownQuantity === quantity, `the ${label} variant shows the quantity ${shownQuantity}`);
};

const failOlderVariantRequest = async (page: Page, input: { olderPath: string; chooseOlder: () => Promise<void>; chooseNewer: () => Promise<void> }): Promise<void> => {
  const isOlder = (url: URL) => url.pathname === input.olderPath;
  let fail: () => void = () => undefined;
  const newerShown = new Promise<void>((resolve) => { fail = resolve; });
  let olderFailed = false;
  await page.route(isOlder, async (route) => {
    if (olderFailed) {
      await route.fallback();
      return;
    }
    await newerShown;
    olderFailed = true;
    await route.abort('aborted');
  });
  const [older] = await Promise.all([page.waitForRequest((request) => isOlder(new URL(request.url()))), input.chooseOlder()]);
  await input.chooseNewer();
  const failed = page.waitForEvent('requestfailed', (request) => request === older);
  fail();
  await failed;
  await page.waitForLoadState('networkidle');
};

const STOREFRONT_ORIGIN = `https://${SURFACE_HOSTS.storefront}`;

// The shop's pages belong to https on the default port, while this server listens over http on its own port.
// Never call page.unroute() in such a context: Playwright then sends the page's requests in flight to the network and rejects the answer given here.
const serveStorefrontOverHttps = async (context: BrowserContext, port: number): Promise<void> => {
  await context.route(`${STOREFRONT_ORIGIN}/**`, async (route) => {
    const { pathname, search } = new URL(route.request().url());
    const response = await route.fetch({
      url: `http://127.0.0.1:${port}${pathname}${search}`,
      headers: { ...route.request().headers(), host: SURFACE_HOSTS.storefront },
      maxRedirects: 0,
    });
    await route.fulfill({ response });
  });
};

const runStorefrontVariantChoice = async (browser: Browser, input: { port: number; javaScriptEnabled: boolean }): Promise<void> => {
  const { port, javaScriptEnabled } = input;
  const context = await browser.newContext({ javaScriptEnabled });
  await restrictBrowserToLocalRequests(context);
  await serveStorefrontOverHttps(context, port);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(error.message));
  let documentLoads = 0;
  page.on('request', (request) => { if (request.isNavigationRequest()) documentLoads += 1; });
  const variant = (label: string) => page.locator('a[data-variant]').filter({ hasText: label });

  await page.goto(`${STOREFRONT_ORIGIN}/`, { waitUntil: 'networkidle' });
  await page.getByRole('link', { name: 'E2E print A3' }).click();
  await assertShownVariant(page, { slug: 'e2e-print', label: 'A3', price: 'PLN 49', quantity: '1' });
  const loadsBefore = documentLoads;
  if (javaScriptEnabled) await page.locator('input[name="quantity"]').fill('2');
  else await page.goto(`${STOREFRONT_ORIGIN}/p/e2e-print?quantity=2`, { waitUntil: 'networkidle' });
  const chooseLarge = async () => {
    await variant('A2').click();
    await assertShownVariant(page, { slug: 'e2e-print-large', label: 'A2', price: 'PLN 59', quantity: '2' });
  };
  if (javaScriptEnabled) {
    await failOlderVariantRequest(page, { olderPath: '/p/e2e-print-framed', chooseOlder: () => variant('Framed').click(), chooseNewer: chooseLarge });
    await assertShownVariant(page, { slug: 'e2e-print-large', label: 'A2', price: 'PLN 59', quantity: '2' });
    assert(documentLoads === loadsBefore, 'a failed request for an earlier variant opened its page');
  } else await chooseLarge();
  assert(await page.title() === 'E2E print A2 · Acme Courses', `the variant left the title ${await page.title()}`);
  await variant('Framed').click();
  await assertShownVariant(page, { slug: 'e2e-print-framed', label: 'Framed', price: 'PLN 99', quantity: null });
  await page.goBack();
  await assertShownVariant(page, { slug: 'e2e-print-large', label: 'A2', price: 'PLN 59', quantity: '2' });
  assert((documentLoads === loadsBefore) === javaScriptEnabled, `choosing variants loaded ${String(documentLoads - loadsBefore)} documents with scripts ${javaScriptEnabled ? 'on' : 'off'}`);
  assert(problems.length === 0, `the product page reported: ${problems.join('; ')}`);

  const handoff = page.waitForRequest((request) => new URL(request.url()).hostname === SURFACE_HOSTS.checkout, { timeout: 20000 });
  await page.getByRole('button', { name: 'Buy now' }).click();
  const checkout = new URL((await handoff).url());
  assert(checkout.origin === `https://${SURFACE_HOSTS.checkout}`, `Buy now opened ${checkout.origin}`);
  if (javaScriptEnabled) {
    // The handoff names https on the default port; this server listens over http on its own port.
    const checkoutPage = await context.newPage();
    await checkoutPage.goto(`http://${SURFACE_HOSTS.checkout}:${port}${checkout.pathname}${checkout.search}`, { waitUntil: 'networkidle' });
    const line = checkoutPage.getByTestId(`cart-line-${VARIANT_PRODUCTS[1].id}`);
    await line.waitFor({ state: 'visible', timeout: 20000 });
    const lineText = (await line.innerText()).replace(/\s+/gu, ' ');
    assert(lineText.includes('E2E print A2'), `the checkout opened another product: ${lineText}`);
    const total = (await checkoutPage.getByTestId('cart-summary-products').innerText()).replace(/\s+/gu, ' ');
    assert(total.includes('118'), `the checkout did not take two pieces: ${total}`);
    const back = await checkoutPage.getByRole('link', { name: en.checkout.backToShop }).first().getAttribute('href');
    assert(back === `https://${SURFACE_HOSTS.storefront}/p/e2e-print-large`, `the checkout returns to ${String(back)}`);
  }
  await context.close();
  console.log(`custom-domain-e2e: a variant is chosen and handed to the checkout with scripts ${javaScriptEnabled ? 'on' : 'off'} OK`);
};

const storedCartLines = (page: Page) => page.evaluate((key) => localStorage.getItem(key), STOREFRONT_CART_STORAGE_KEY);

const runStorefrontCart = async (browser: Browser, port: number): Promise<void> => {
  const shop = STOREFRONT_ORIGIN;
  const [small, large] = VARIANT_PRODUCTS;
  const context = await browser.newContext();
  await restrictBrowserToLocalRequests(context);
  await serveStorefrontOverHttps(context, port);
  const page = await context.newPage();
  const problems: string[] = [];
  const elsewhere: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('dialog', (dialog) => { problems.push(dialog.message()); void dialog.dismiss(); });
  page.on('request', (request) => { if (new URL(request.url()).origin !== shop) elsewhere.push(request.url()); });
  const notice = page.getByTestId('storefront-cart-notice');
  const lines = page.getByTestId('storefront-cart-line');
  const line = (title: string) => lines.filter({ hasText: title });
  const checkout = page.getByTestId('storefront-cart-checkout');
  const openCart = async (query = '') => {
    await page.goto(`${shop}/cart${query}`, { waitUntil: 'networkidle' });
    await page.getByTestId('storefront-cart').waitFor({ state: 'visible', timeout: 20000 });
  };
  const storedMarker = () => page.evaluate((key) => localStorage.getItem(key), STOREFRONT_CART_HANDOFF_STORAGE_KEY);
  const storeMarker = (value: string) => page.evaluate(([key, stored]) => localStorage.setItem(key, stored), [STOREFRONT_CART_HANDOFF_STORAGE_KEY, value] as const);
  const checkoutAddress = `https://${SURFACE_HOSTS.checkout}/**`;
  await page.route(checkoutAddress, (route) => route.fulfill({ contentType: 'text/html', body: '<title>Checkout handoff</title>' }));
  const goToCheckout = async (): Promise<URL> => {
    await Promise.all([page.waitForURL(checkoutAddress, { timeout: 20000 }), checkout.click()]);
    return new URL(page.url());
  };
  const assertCartKept = async (after: string) => {
    await line(large.title).waitFor({ state: 'visible', timeout: 20000 });
    assert(await lines.count() === 2, `${after} changed the cart`);
    assert(await storedMarker() === null, `${after} left the checkout marker`);
  };
  const storeCart = (value: string) => page.evaluate(([key, stored]) => localStorage.setItem(key, stored), [STOREFRONT_CART_STORAGE_KEY, value] as const);
  const addToCart = async (slug: string, quantity: number, answer: string) => {
    await page.goto(`${shop}/p/${slug}`, { waitUntil: 'networkidle' });
    await page.locator('input[name="quantity"]').fill(String(quantity));
    await page.getByTestId('storefront-add-to-cart').click();
    await notice.filter({ hasText: answer }).waitFor({ state: 'visible', timeout: 20000 });
  };

  await openCart();
  await page.getByTestId('storefront-cart-empty').waitFor({ state: 'visible', timeout: 20000 });
  await addToCart(small.slug, 2, 'Added to the cart.');
  await addToCart(large.slug, 1, 'Added to the cart.');
  await addToCart(small.slug, 4, 'You can have at most 5 of this product in the cart.');
  await page.getByRole('link', { name: 'View cart' }).click();
  await line(small.title).waitFor({ state: 'visible', timeout: 20000 });
  assert(await lines.count() === 2, `the cart shows ${String(await lines.count())} products instead of 2`);
  await line(small.title).locator('input').fill('3');
  await line(small.title).locator('input').press('Enter');
  await page.getByTestId('storefront-cart-total').filter({ hasText: /206/u }).waitFor({ state: 'visible', timeout: 20000 });
  await page.reload({ waitUntil: 'networkidle' });
  assert(await line(small.title).locator('input').inputValue() === '3', 'the changed quantity was not kept');

  let answerRefresh = (): void => undefined;
  const answerAllowed = new Promise<void>((resolve) => { answerRefresh = resolve; });
  const isCartRefresh = (url: URL) => url.pathname === '/cart' && url.searchParams.has('lines');
  await page.route(isCartRefresh, async (route) => {
    await answerAllowed;
    await route.fallback();
  });
  const quantityOf = (title: string) => line(title).locator('input');
  await quantityOf(small.title).fill('2');
  await quantityOf(large.title).click();
  await quantityOf(large.title).press('ControlOrMeta+a');
  await quantityOf(large.title).pressSequentially('2');
  const refreshed = page.waitForResponse((response) => isCartRefresh(new URL(response.url())), { timeout: 20000 });
  answerRefresh();
  await (await refreshed).finished();
  await page.waitForTimeout(300);
  assert(await quantityOf(large.title).inputValue() === '2', 'the refreshed cart replaced a quantity the buyer was still typing');
  await quantityOf(large.title).press('Tab');
  await page.getByTestId('storefront-cart-total').filter({ hasText: /216/u }).waitFor({ state: 'visible', timeout: 20000 });
  assert(await storedCartLines(page) === storedStorefrontCart([{ productId: small.id, quantity: 2 }, { productId: large.id, quantity: 2 }]), 'the cart lost one of two quick quantity changes');
  await quantityOf(small.title).fill('3');
  await quantityOf(small.title).press('Enter');
  await quantityOf(large.title).fill('1');
  await quantityOf(large.title).press('Enter');
  await page.getByTestId('storefront-cart-total').filter({ hasText: /206/u }).waitFor({ state: 'visible', timeout: 20000 });
  assert(problems.length === 0 && elsewhere.length === 0, `the cart reported: ${[...problems, ...elsewhere].join('; ')}`);

  const opened = await goToCheckout();
  const handoffIdOf = (address: URL) => new URL(address.searchParams.get('return') ?? '').searchParams.get('handoff') ?? '';
  const returnAddress = `${shop}/cart?handoff=${handoffIdOf(opened)}`;
  const expected = `https://${SURFACE_HOSTS.checkout}/checkout/cart/pay?${new URLSearchParams({ lines: `${small.id}.3~${large.id}.1`, return: returnAddress }).toString()}`;
  assert(opened.toString() === expected, `the cart opened ${opened.toString()} instead of ${expected}`);
  // The handoff names https on the default port; this server listens over http on its own port.
  const checkoutPage = await context.newPage();
  await checkoutPage.goto(`http://${SURFACE_HOSTS.checkout}:${port}${opened.pathname}${opened.search}`, { waitUntil: 'networkidle' });
  for (const { id } of [small, large]) await checkoutPage.getByTestId(`cart-line-${id}`).waitFor({ state: 'visible', timeout: 20000 });
  const back = await checkoutPage.getByRole('link', { name: en.checkout.backToShop }).first().getAttribute('href');
  assert(back === returnAddress, `the checkout returns to ${String(back)}`);
  await checkoutPage.close();
  console.log('custom-domain-e2e: a cart of two products is changed, kept and handed to the checkout OK');

  for (const query of ['', '?status=cancelled', '?status=pending']) {
    await openCart(query);
    await assertCartKept(`returning with "${query}"`);
    await goToCheckout();
  }
  await openCart();
  await checkout.dispatchEvent('auxclick', { button: 1 });
  assert(await storedMarker() === await checkout.getAttribute('data-cart-handoff'), 'opening the checkout in a new tab stored no marker of it');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await assertCartKept('returning through the browser history');
  const earlierHandoffId = handoffIdOf(opened);
  const laterHandoffId = handoffIdOf(await goToCheckout());
  await openCart();
  for (const marker of [null, 'true', JSON.stringify(earlierHandoffId), laterHandoffId]) {
    if (marker !== null) await storeMarker(marker);
    await openCart(`?handoff=${earlierHandoffId}&checkout_ref=e2e&status=paid`);
    await assertCartKept(`a paid link with the stored marker ${String(marker)}`);
    assert((await notice.innerText()).startsWith('If you have already paid'), `a paid link without a checkout says: ${await notice.innerText()}`);
  }
  await openCart(`?handoff=${handoffIdOf(await goToCheckout())}&checkout_ref=e2e&status=paid`);
  await page.getByTestId('storefront-cart-empty').waitFor({ state: 'visible', timeout: 20000 });
  assert((await notice.innerText()).startsWith('Thank you.'), `the paid return says: ${await notice.innerText()}`);
  assert(page.url() === `${shop}/cart`, `the paid return left the address ${page.url()}`);
  assert(await storedCartLines(page) === null, 'the paid cart was kept');
  assert(await storedMarker() === null, 'the paid return left the checkout marker');
  console.log('custom-domain-e2e: a paid return from the checkout empties the cart; a paid link alone and any other return keep it OK');

  const otherOrigin = `http://${SURFACE_HOSTS.storefront}:${port}`;
  await page.goto(`${otherOrigin}/p/${small.slug}?quantity=2`);
  await page.waitForURL(`${shop}/p/${small.slug}?quantity=2`, { timeout: 20000 });
  await page.getByTestId('storefront-add-to-cart').click();
  await notice.filter({ hasText: 'Added to the cart.' }).waitFor({ state: 'visible', timeout: 20000 });
  const { origins } = await context.storageState();
  assert(origins.every(({ origin }) => origin === shop), `the shop stored a cart on ${origins.map(({ origin }) => origin).join(', ')}`);
  console.log('custom-domain-e2e: a buyer at another address of the shop is moved to its stored address before a cart is kept OK');

  const unknownLines = Array.from({ length: CART_MAX_LINES }, (_, index) => ({ productId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, quantity: 1 }));
  await storeCart(storedStorefrontCart(unknownLines));
  await addToCart(small.slug, 1, `A cart holds at most ${String(CART_MAX_LINES)} different products.`);
  await storeCart(storedStorefrontCart([unknownLines[0], unknownLines[1]].flatMap((stored) => stored === undefined ? [] : [{ ...stored, quantity: 99 }])));
  await addToCart(small.slug, 3, `A cart holds at most ${String(CART_MAX_UNITS)} items in total.`);
  await storeCart(storedStorefrontCart([{ productId: small.id, quantity: 1 }, { productId: VARIANT_PRODUCTS[2].id, quantity: 1 }]));
  await openCart();
  await page.getByTestId('storefront-cart-blocked').waitFor({ state: 'visible', timeout: 20000 });
  assert(await checkout.count() === 0, 'a cart with a sold-out product can be handed to the checkout');
  await line(VARIANT_PRODUCTS[2].title).getByRole('button').click();
  await checkout.waitFor({ state: 'visible', timeout: 20000 });
  console.log('custom-domain-e2e: the cart limits hold and an unavailable product blocks the checkout until it is removed OK');

  const markup = '"><img src=x onerror=alert(1)><script>alert(1)</script>';
  await storeCart(JSON.stringify({ version: 1, return: 'https://example.com/', checkoutOrigin: 'https://example.com', lines: [
    { productId: markup, quantity: 1 }, { productId: 'https://example.com/', quantity: 1 },
    { productId: small.id, quantity: 1, title: markup, slug: '//example.com' },
  ] }));
  await openCart('?return=https://example.com/&lines=javascript:alert(1)');
  await line(small.title).waitFor({ state: 'visible', timeout: 20000 });
  assert(await lines.count() === 1, 'a hostile stored value reached the cart');
  const addresses = await page.locator('main a').evaluateAll((links) => links.map((link) => link instanceof HTMLAnchorElement ? link.origin : ''));
  assert(addresses.every((origin) => origin === shop || origin === `https://${SURFACE_HOSTS.checkout}`), `the cart links ${addresses.join(', ')}`);
  assert(await page.locator('main :is(img, script)').count() === 0, 'a hostile stored value became markup');
  await storeCart('{"version":1,"lines":[{"prod');
  await openCart();
  await page.getByTestId('storefront-cart-empty').waitFor({ state: 'visible', timeout: 20000 });
  assert(problems.length === 0, `the cart reported: ${problems.join('; ')}`);
  assert((await context.cookies()).length === 0, 'the cart set a cookie');
  await context.close();

  const withoutScripts = await browser.newContext({ javaScriptEnabled: false });
  await restrictBrowserToLocalRequests(withoutScripts);
  await serveStorefrontOverHttps(withoutScripts, port);
  const plainPage = await withoutScripts.newPage();
  await plainPage.goto(`${shop}/cart`, { waitUntil: 'networkidle' });
  await plainPage.getByTestId('storefront-cart-needs-scripts').waitFor({ state: 'visible', timeout: 20000 });
  assert(!await plainPage.getByTestId('storefront-cart').isVisible(), 'the cart shows a state it cannot know without scripts');
  await plainPage.goto(`${shop}/p/${small.slug}`, { waitUntil: 'networkidle' });
  assert(!await plainPage.getByTestId('storefront-add-to-cart').isVisible(), 'the product page offers a cart that needs scripts');
  assert(await plainPage.getByRole('button', { name: 'Buy now' }).isVisible(), 'the product page has no purchase without scripts');
  await withoutScripts.close();
  console.log('custom-domain-e2e: hostile stored carts stay text and the cart says that it needs scripts OK');
};

const TEST_PURCHASE_WEBHOOK_SECRET = 'whsec_custom_domain_e2e_test_purchase';
const CHECKOUT_TEST_MARKER = 'together_checkout_test';
const testPurchaseMintSchema = z.object({ ok: z.literal(true), data: z.object({ url: z.string().url(), expiresAt: z.string() }) });
const paymentConfigSchema = z.object({ ok: z.literal(true), data: z.object({ testEnabled: z.boolean(), testBuyerEmail: z.string().nullable() }) });
const testOrdersSchema = z.object({ ok: z.literal(true), data: z.object({ orders: z.array(z.object({ mode: z.string(), status: z.string(), memberEmail: z.string(), providerObjectIds: z.record(z.string()) })) }) });
const webhookResultSchema = z.object({ ok: z.literal(true), data: z.object({ processed: z.boolean() }) });

const markerCookies = async (context: BrowserContext, baseUrl: string) =>
  (await context.cookies(baseUrl)).filter((cookie) => cookie.name === CHECKOUT_TEST_MARKER);

const deliverTestCheckoutCompleted = async (connectUrl: string, sessionId: string): Promise<void> => {
  const payload = JSON.stringify({
    id: `evt_${sessionId}`,
    livemode: false,
    type: 'checkout.session.completed',
    data: { object: {
      id: sessionId, payment_intent: `pi_${sessionId}`, payment_status: 'paid', amount_total: 9900,
      customer_email: SMOKE_TENANT_CREATOR_EMAIL, currency: 'pln',
      metadata: { tenantId: 'tenant-acme', productId: SMOKE_TENANT_COURSE_PRODUCT_ID, priceId: `price-${SMOKE_TENANT_COURSE_PRODUCT_ID}`, language: 'en' },
    } },
  });
  const path = API_PATHS.stripeWebhook.replace(':tenantId', 'tenant-acme');
  const response = await requestWithHost(connectUrl, `${path}?mode=test`, TENANT_HOST, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': webhookSignatureHeader(payload, TEST_PURCHASE_WEBHOOK_SECRET, Math.floor(Date.now() / 1000)) },
    body: payload,
  });
  assert(response.status === 200, `the sandbox webhook answered HTTP ${response.status}: ${response.body}`);
  assert(webhookResultSchema.parse(parseJson(response.body)).data.processed, `the sandbox webhook did not fulfil the test purchase: ${response.body}`);
};

const runSeparateHostTestPurchase = async (input: { context: BrowserContext; page: Page; connectUrl: string; port: number }): Promise<void> => {
  const { context, page, connectUrl, port } = input;
  const studioBaseUrl = `http://${SURFACE_HOSTS.studio}:${port}`;
  const checkoutBaseUrl = `http://${SURFACE_HOSTS.checkout}:${port}`;
  const storefrontBaseUrl = `http://${SURFACE_HOSTS.storefront}:${port}`;
  for (const [key, value] of [['stripe.testRestrictedKey', 'rk_test_custom_domain_e2e'], ['stripe.testWebhookSecret', TEST_PURCHASE_WEBHOOK_SECRET]] as const) {
    const saved = await fetchInPage(page, API_ROUTES.tenantSecretSet.path, { key, value });
    assert(saved.status === 200, `saving ${key} failed (HTTP ${saved.status}): ${saved.body}`);
  }
  // Studio mints an https link on the default port; this server listens over http on its own port, and the redirect keeps the fragment.
  await context.route(`https://${SURFACE_HOSTS.checkout}/**`, async (route) => {
    const target = new URL(route.request().url());
    await route.fulfill({ status: 302, headers: { location: `${checkoutBaseUrl}${target.pathname}${target.search}` } });
  });

  await page.goto(`${studioBaseUrl}/panel/products/${SMOKE_TENANT_COURSE_PRODUCT_ID}`, { waitUntil: 'networkidle' });
  const mintedInStudio = page.waitForResponse((response) => new URL(response.url()).pathname === API_PATHS.checkoutTestTokenMint);
  const [tab] = await Promise.all([context.waitForEvent('page'), page.getByTestId('studio-test-purchase').click()]);
  const studioMint = await mintedInStudio;
  assert(studioMint.status() === 200, `Studio could not mint a test purchase link (HTTP ${studioMint.status()}): ${await studioMint.text()}`);
  const exchanged = tab.waitForResponse((response) => new URL(response.url()).pathname === API_PATHS.checkoutTestTokenRedeem);
  await tab.waitForURL(`${checkoutBaseUrl}/checkout/**`, { timeout: 20000 });
  const exchange = await exchanged;
  assert(exchange.status() === 200, `the Checkout host refused the Studio test purchase link (HTTP ${exchange.status()})`);
  await tab.getByTestId('checkout-test-purchase-link').waitFor({ state: 'visible', timeout: 20000 });
  assert(!tab.url().includes('test_purchase_token'), 'the test purchase token stayed in the Checkout address');
  const [marker, ...extraMarkers] = await markerCookies(context, checkoutBaseUrl);
  assert(
    marker !== undefined && extraMarkers.length === 0 && marker.domain === SURFACE_HOSTS.checkout && marker.httpOnly && marker.sameSite === 'Strict' && marker.path === '/',
    `the test-mode marker was not a host-only, HttpOnly, SameSite=Strict cookie: ${JSON.stringify(marker)}`,
  );
  assert((await markerCookies(context, storefrontBaseUrl)).length === 0, 'the test-mode marker reached the Storefront host');
  await tab.getByText(SMOKE_TENANT_CREATOR_EMAIL).first().waitFor({ state: 'visible', timeout: 10000 });
  console.log('custom-domain-e2e: a Studio test purchase link becomes a host-only test-mode marker on the Checkout host OK');

  const terms = tab.getByTestId('terms-consent');
  if (await terms.count() > 0) await terms.click();
  const sessionId = await openFakeCheckout(tab);
  assert((await markerCookies(context, checkoutBaseUrl)).length === 0, 'the test-mode marker outlived the test checkout session');
  await deliverTestCheckoutCompleted(connectUrl, sessionId);
  const orders = await fetchInPage(page, `${API_PATHS.orders}?mode=test&productId=${encodeURIComponent(SMOKE_TENANT_COURSE_PRODUCT_ID)}`);
  assert(orders.status === 200, `the Studio sales ledger failed (HTTP ${orders.status}): ${orders.body}`);
  const order = testOrdersSchema.parse(parseJson(orders.body)).data.orders.find((candidate) => Object.values(candidate.providerObjectIds).includes(sessionId));
  assert(order?.mode === 'test' && order.status === 'paid' && order.memberEmail === SMOKE_TENANT_CREATOR_EMAIL, `the Studio test purchase was not recorded as a paid test order: ${JSON.stringify(order)}`);
  console.log('custom-domain-e2e: the test purchase started in Studio completes in test mode on the Checkout host OK');

  const minted = await fetchInPage(page, API_PATHS.checkoutTestTokenMint, { productId: SMOKE_TENANT_COURSE_PRODUCT_ID });
  assert(minted.status === 200, `minting a second test purchase link failed (HTTP ${minted.status}): ${minted.body}`);
  const link = new URL(testPurchaseMintSchema.parse(parseJson(minted.body)).data.url);
  assert(link.origin === `https://${SURFACE_HOSTS.checkout}` && link.search === '', `the test purchase link did not target the Checkout origin: ${link.origin}${link.search}`);
  const token = new URLSearchParams(link.hash.slice(1)).get('test_purchase_token') ?? '';
  const redeem = (host: string, origin: string) => requestWithHost(connectUrl, API_PATHS.checkoutTestTokenRedeem, host, {
    method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ token }),
  });
  const onStorefront = await redeem(`${SURFACE_HOSTS.storefront}:${port}`, storefrontBaseUrl);
  const first = await redeem(`${SURFACE_HOSTS.checkout}:${port}`, checkoutBaseUrl);
  const second = await redeem(`${SURFACE_HOSTS.checkout}:${port}`, checkoutBaseUrl);
  const unknown = await requestWithHost(connectUrl, API_PATHS.checkoutTestTokenRedeem, `${SURFACE_HOSTS.checkout}:${port}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: checkoutBaseUrl }, body: JSON.stringify({ token: `ctt_${'A'.repeat(43)}` }),
  });
  assert(onStorefront.status === 404, `the Storefront host accepted a test purchase link (HTTP ${onStorefront.status})`);
  assert(first.status === 200 && setCookieValues(first.headers).some((cookie) => cookie.startsWith(`${CHECKOUT_TEST_MARKER}=`)), `the Checkout host refused a fresh link (HTTP ${first.status}): ${first.body}`);
  assert(second.status === 404 && second.body === unknown.body, `a second redemption was not refused like an unknown link (HTTP ${second.status}): ${second.body}`);
  assert(!first.body.includes(token) && !second.body.includes(token), 'a redemption answer echoed the token');
  console.log('custom-domain-e2e: a test purchase link is redeemed once, only on the Checkout host OK');

  const live = await requestWithHost(connectUrl, API_PATHS.publicPaymentConfig, `${SURFACE_HOSTS.checkout}:${port}`);
  const liveConfig = paymentConfigSchema.parse(parseJson(live.body)).data;
  assert(!liveConfig.testEnabled && liveConfig.testBuyerEmail === null, `the Checkout host ran test mode without a marker: ${live.body}`);
  console.log('custom-domain-e2e: the Checkout host runs live mode without a marker OK');
  await tab.close();
};

const signedInPage = async (
  browser: Browser,
  baseUrl: string,
  landing: '**/start' | '**/panel',
): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await browser.newContext();
  await restrictBrowserToLocalRequests(context);
  const page = await context.newPage();
  await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' });
  await signInWithPassword(page, SMOKE_TENANT_CREATOR_EMAIL, CREATOR_PASSWORD);
  await page.waitForURL(landing, { timeout: 20000 });
  return { context, page };
};

const assignSurfaceHosts = async (browser: Browser, tenantBaseUrl: string): Promise<void> => {
  const { context, page } = await signedInPage(browser, tenantBaseUrl, '**/start');
  for (const [role, domain] of Object.entries(SURFACE_HOSTS)) {
    const assigned = await fetchInPage(page, API_PATHS.surfaceAssignmentSet, { role, domain });
    assert(assigned.status === 200, `assigning ${role} failed (HTTP ${assigned.status}): ${assigned.body}`);
  }
  await context.close();
};

const adjustStock = async (studioPage: Page, change: { productId: string; delta: number; reason: string }): Promise<void> => {
  const adjusted = await fetchInPage(studioPage, API_ROUTES.productStockAdjust.path, change);
  assert(adjusted.status === 200, `the stock change was refused (HTTP ${adjusted.status}): ${adjusted.body}`);
};

const runStorefrontLiveStock = async (browser: Browser, input: { port: number; connectUrl: string; studioPage: Page }): Promise<void> => {
  const { port, connectUrl, studioPage } = input;
  const [{ id: productId, slug, onHand }] = VARIANT_PRODUCTS;
  const host = `${SURFACE_HOSTS.storefront}:${port}`;
  const path = `/p/${slug}`;
  const held = await requestWithHost(connectUrl, path, host);
  const etag = held.headers.etag ?? '';
  const whileHeld = () => requestWithHost(connectUrl, path, host, { headers: { 'if-none-match': etag } });
  assert((await whileHeld()).status === 304, 'the unchanged product page was not confirmed by its entity tag');

  const context = await browser.newContext();
  await restrictBrowserToLocalRequests(context);
  await serveStorefrontOverHttps(context, port);
  const page = await context.newPage();
  const problems: string[] = [];
  const checkoutRequests: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('request', (request) => { if (new URL(request.url()).hostname === SURFACE_HOSTS.checkout) checkoutRequests.push(request.url()); });
  await page.goto(`${STOREFRONT_ORIGIN}${path}`, { waitUntil: 'networkidle' });
  await assertShownVariant(page, { slug, label: 'A3', price: 'PLN 49', quantity: '1' });

  await adjustStock(studioPage, { productId, delta: -onHand, reason: 'damaged' });
  const soldOut = page.getByTestId('storefront-product-sold-out');
  assert(!await soldOut.isVisible(), 'the open product page changed before it read the stock again');
  await page.getByRole('button', { name: 'Buy now' }).click();
  await soldOut.waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForLoadState('networkidle');
  await assertShownVariant(page, { slug, label: 'A3', price: 'PLN 49', quantity: null });
  assert(checkoutRequests.length === 0, `a sold-out product was handed to ${checkoutRequests.join(', ')}`);

  const changed = await whileHeld();
  assert(changed.status === 200 && changed.body.includes('data-testid="storefront-product-sold-out"'), `the server confirmed the page from before the stock change (HTTP ${changed.status})`);
  const reloaded = await page.reload({ waitUntil: 'networkidle' });
  assert((await reloaded?.text())?.includes('data-testid="storefront-product-sold-out"') === true, 'the reloaded product page did not come sold out from the server');
  await assertShownVariant(page, { slug, label: 'A3', price: 'PLN 49', quantity: null });

  await adjustStock(studioPage, { productId, delta: onHand, reason: 'returned' });
  assert(problems.length === 0, `the product page reported: ${problems.join('; ')}`);
  await context.close();
  console.log('custom-domain-e2e: a stock change blocks the handoff of an open product page and shows after a reload OK');
};

const runStorefrontCartLiveStock = async (browser: Browser, input: { port: number; studioPage: Page }): Promise<void> => {
  const { port, studioPage } = input;
  const [soldOutLater, other] = VARIANT_PRODUCTS;
  const context = await browser.newContext();
  await restrictBrowserToLocalRequests(context);
  await serveStorefrontOverHttps(context, port);
  const page = await context.newPage();
  const problems: string[] = [];
  const requested: URL[] = [];
  page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('request', (request) => { requested.push(new URL(request.url())); });
  const checkout = page.getByTestId('storefront-cart-checkout');
  const blocked = page.getByTestId('storefront-cart-blocked');
  const openCart = async (query = '') => {
    await page.goto(`${STOREFRONT_ORIGIN}/cart${query}`, { waitUntil: 'networkidle' });
    await page.getByTestId('storefront-cart').waitFor({ state: 'visible', timeout: 20000 });
  };
  await openCart();
  await page.evaluate(([key, stored]) => localStorage.setItem(key, stored), [
    STOREFRONT_CART_STORAGE_KEY,
    storedStorefrontCart([soldOutLater, other].map(({ id }) => ({ productId: id, quantity: 1 }))),
  ] as const);

  requested.length = 0;
  await openCart();
  await checkout.waitFor({ state: 'visible', timeout: 20000 });
  const sections = requested.filter(({ pathname, search }) => pathname === '/cart' && search !== '');
  const offers = requested.filter(({ pathname }) => pathname === '/api/public/offer');
  assert(sections.length === 1 && offers.length === 2, `an unchanged cart of two products asked for ${String(sections.length)} sections and ${String(offers.length)} offers`);

  await adjustStock(studioPage, { productId: soldOutLater.id, delta: -soldOutLater.onHand, reason: 'damaged' });
  assert(await checkout.isVisible(), 'the open cart changed before it read the stock again');
  await checkout.click();
  await blocked.waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForLoadState('networkidle');
  assert(await checkout.count() === 0, 'a cart with a product that sold out still links to the checkout');
  assert(!requested.some(({ hostname }) => hostname === SURFACE_HOSTS.checkout), 'a cart with a product that sold out was handed to the checkout');

  await openCart(`?status=sold_out&product=${soldOutLater.id}`);
  const told = await page.getByTestId('storefront-cart-notice').innerText();
  assert(told === `Not enough of “${soldOutLater.title}” is left for this order. The cart now shows the current stock.`, `the return after a stock refusal says: ${told}`);
  assert(page.url() === `${STOREFRONT_ORIGIN}/cart`, `the return after a stock refusal left the address ${page.url()}`);
  assert(await page.getByTestId('storefront-cart-line').count() === 2, 'the return after a stock refusal changed the cart');

  await adjustStock(studioPage, { productId: soldOutLater.id, delta: soldOutLater.onHand, reason: 'returned' });
  await openCart();
  await checkout.waitFor({ state: 'visible', timeout: 20000 });
  assert(problems.length === 0, `the cart reported: ${problems.join('; ')}`);
  await context.close();
  console.log('custom-domain-e2e: a stock change blocks the handoff of an open cart and a stock refusal names the product in the kept cart OK');
};

const runSurfaceHostClasses = async (input: { connectUrl: string; port: number; databaseUrl: string; tenantBaseUrl: string }): Promise<void> => {
  await writeSurfaceDomains(input.databaseUrl, SURFACE_HOSTS, true);
  const studioBaseUrl = `http://${SURFACE_HOSTS.studio}:${input.port}`;
  const browser = await launchBrowser();
  try {
    await assignSurfaceHosts(browser, input.tenantBaseUrl);
    const { context, page } = await signedInPage(browser, studioBaseUrl, '**/panel');

    const me = await fetchInPage(page, API_PATHS.me);
    assert(me.status === 200, `the Studio host refused an account request (HTTP ${me.status}): ${me.body}`);
    assert(meSchema.parse(parseJson(me.body)).data.email === SMOKE_TENANT_CREATOR_EMAIL, 'the Studio host returned another account');
    console.log('custom-domain-e2e: sign-in and an account request on the Studio host OK');

    const reassign = (origin: string) => page.request.post(`${studioBaseUrl}${API_PATHS.surfaceAssignmentSet}`, {
      headers: { origin },
      data: { role: 'studio', domain: SURFACE_HOSTS.studio },
    });
    const accepted = await reassign(studioBaseUrl);
    assert(accepted.status() === 200, `the Studio host refused its own origin (HTTP ${accepted.status()}): ${await accepted.text()}`);
    const rejected = await reassign(`http://${SURFACE_HOSTS.storefront}:${input.port}`);
    const rejectedBody = await rejected.text();
    assert(rejected.status() === 403, `the Studio host accepted the Storefront origin (HTTP ${rejected.status()}): ${rejectedBody}`);
    assert(originRefusalSchema.safeParse(parseJson(rejectedBody)).success, `the Storefront origin was refused by something other than the request-origin check: ${rejectedBody}`);
    console.log('custom-domain-e2e: a signed-in account request accepts the Studio origin and refuses the Storefront origin OK');

    const [cookie, ...others] = await sessionCookies(context);
    assert(cookie !== undefined && others.length === 0 && cookie.domain === SURFACE_HOSTS.studio, 'the Studio host session cookie was not host-only');
    const cookiePair = `${cookie.name}=${cookie.value}`;
    for (const host of [SURFACE_HOSTS.storefront, SURFACE_HOSTS.checkout]) {
      await assertAnonymousOnPublicHost(input.connectUrl, `${host}:${input.port}`, cookiePair);
    }
    console.log('custom-domain-e2e: a Studio session is anonymous and account routes answer 404 on the Storefront and Checkout hosts OK');
    await assertStorefrontShell(input.connectUrl, {
      host: `${SURFACE_HOSTS.storefront}:${input.port}`,
      storefrontOrigin: `https://${SURFACE_HOSTS.storefront}`,
      checkoutOrigin: `https://${SURFACE_HOSTS.checkout}`,
      cookiePair,
    });
    console.log('custom-domain-e2e: the Storefront host serves the shop shell, its stylesheet and its not-found page without scripts or cookies OK');
    await writeVariantProducts(input.databaseUrl, true);
    for (const javaScriptEnabled of [true, false]) await runStorefrontVariantChoice(browser, { port: input.port, javaScriptEnabled });
    await runStorefrontLiveStock(browser, { port: input.port, connectUrl: input.connectUrl, studioPage: page });
    await runStorefrontCartLiveStock(browser, { port: input.port, studioPage: page });
    await runStorefrontCart(browser, input.port);
    await writeVariantProducts(input.databaseUrl, false);

    const studioRobots = await requestWithHost(input.connectUrl, '/robots.txt', `${SURFACE_HOSTS.studio}:${input.port}`);
    assert(studioRobots.body === 'User-agent: *\nDisallow: /\n', `the Studio host did not close itself to crawlers: ${studioRobots.body}`);
    console.log('custom-domain-e2e: the sitemap and robots answers of the Storefront and Studio hosts OK');

    await runSeparateHostTestPurchase({ context, page, connectUrl: input.connectUrl, port: input.port });
    const secret = `whsec_${crypto.randomUUID()}`;
    for (const [key, value] of [['stripe.restrictedKey', 'rk_live_smoke_restricted'], ['stripe.webhookSecret', secret]] as const) {
      const saved = await fetchInPage(page, API_ROUTES.tenantSecretSet.path, { key, value });
      assert(saved.status === 200, `Could not configure fake ${key} (HTTP ${saved.status})`);
    }
    await withCheckoutPage(browser, async (buyer) => {
      const checkout = `http://${SURFACE_HOSTS.checkout}:${input.port}`;
      await serveStorefrontOverHttps(buyer.context(), input.port);
      const link = await runBuyerJourney(buyer, { ...input, storefront: STOREFRONT_ORIGIN, checkout, secret });
      assert(link.origin === CUSTOM_ORIGIN, `Receipt does not point to the custom member host: ${link.origin}`);
      assert(link.searchParams.get('callbackURL') === `${CUSTOM_ORIGIN}/start`, 'Receipt does not return to Start');
      const verified = await followMagicLinkWithHost(input.connectUrl, link.href);
      assert(verified.status === 302 && verified.headers.location === link.searchParams.get('callbackURL'), 'Receipt sign-in failed');
      const member = `http://${CUSTOM_HOST}:${input.port}`;
      await addSessionCookie(buyer.context(), member, sessionCookiePair(verified.headers));
      await buyer.goto(`${member}${PROTECTED_LESSON_PATH}`);
      await buyer.getByTestId('lesson-html').getByText('A sample lesson from the Acme course.').waitFor({ state: 'visible' });
      console.log('buyer-journey-e2e: receipt sign-in opens the purchased lesson OK');
    });

    for (const role of Object.keys(SURFACE_HOSTS)) {
      const cleared = await fetchInPage(page, API_PATHS.surfaceAssignmentClear, { role });
      assert(cleared.status === 200, `clearing ${role} failed (HTTP ${cleared.status}): ${cleared.body}`);
    }
    const restored = await requestWithHost(input.connectUrl, BETTER_AUTH_SESSION_PATH, `${SURFACE_HOSTS.storefront}:${input.port}`);
    assert(restored.status === 200, `a cleared Storefront host did not answer like an account host (HTTP ${restored.status}): ${restored.body}`);
    console.log('custom-domain-e2e: clearing the assignments makes the hosts account hosts again OK');
    await context.close();
  } finally {
    await browser.close();
    await writeSurfaceDomains(input.databaseUrl, SURFACE_HOSTS, false);
  }
};

const storeFailingStudioResult = async (databaseUrl: string): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const stored = await client.query(
      `UPDATE surface_assignments SET reachable = false, reachability_checked_at = now()
       WHERE tenant_id = 'tenant-acme' AND role = 'studio'`,
    );
    assert(stored.rowCount === 1, 'the Studio assignment that should hold the failing result is missing');
  } finally {
    await client.end();
  }
};

const runMemberMagicLinkDuringRecovery = async (browser: Browser, input: { connectUrl: string; tenantBaseUrl: string }): Promise<void> => {
  const { host: platformHost, port } = new URL(input.tenantBaseUrl);
  const context = await browser.newContext();
  await restrictBrowserToLocalRequests(context);
  const page = await context.newPage();
  await page.goto(`${input.tenantBaseUrl}/login`, { waitUntil: 'networkidle' });
  await requestMagicLink(page, SMOKE_TENANT_MEMBER_EMAIL);
  await page.getByTestId('open-magic-link').waitFor({ state: 'visible', timeout: 20000 });
  const link = await readMagicLink(input.connectUrl, platformHost, SMOKE_TENANT_MEMBER_EMAIL);
  assert(new URL(link).origin === input.tenantBaseUrl, `the magic link left the platform subdomain during the recovery: ${new URL(link).origin}`);
  await page.goto(link, { waitUntil: 'networkidle' });
  const signedIn = await fetchInPage(page, API_PATHS.me);
  assert(signedIn.status === 200, `the magic link did not sign the member in on the platform subdomain (HTTP ${signedIn.status}): ${signedIn.body}`);

  const memberArea = await requestWithHost(input.connectUrl, '/start', platformHost);
  assert(
    memberArea.headers.location === `https://${RECOVERY_HOSTS.member}/start`,
    `the platform subdomain did not send the Member area to its own domain: HTTP ${memberArea.status} ${String(memberArea.headers.location)}`,
  );
  await page.goto(`http://${RECOVERY_HOSTS.member}:${port}/start`, { waitUntil: 'networkidle' });
  const onMemberHost = await fetchInPage(page, API_PATHS.me);
  assert(onMemberHost.status === 401, `the platform session reached the Member host (HTTP ${onMemberHost.status}): ${onMemberHost.body}`);
  await context.close();
  console.log('custom-domain-e2e: a magic link requested during the Studio recovery signs in on the platform subdomain only OK');
};

const runStudioRecoverySignIn = async (input: { connectUrl: string; databaseUrl: string; tenantBaseUrl: string }): Promise<void> => {
  await writeSurfaceDomains(input.databaseUrl, RECOVERY_HOSTS, true);
  const browser = await launchBrowser();
  try {
    const setup = await signedInPage(browser, input.tenantBaseUrl, '**/start');
    const assign = async (role: keyof typeof RECOVERY_HOSTS) => {
      const assigned = await fetchInPage(setup.page, API_PATHS.surfaceAssignmentSet, { role, domain: RECOVERY_HOSTS[role] });
      assert(assigned.status === 200, `assigning ${role} failed (HTTP ${assigned.status}): ${assigned.body}`);
    };
    await assign('studio');
    await storeFailingStudioResult(input.databaseUrl);
    // The server caches assignments, so the result written past it takes effect with the next assignment.
    await assign('member');
    await setup.context.close();

    const context = await browser.newContext();
    await restrictBrowserToLocalRequests(context);
    const page = await context.newPage();
    await page.goto(`${input.tenantBaseUrl}/login`, { waitUntil: 'networkidle' });
    assert(page.url() === `${input.tenantBaseUrl}/login`, `sign-in left the platform subdomain during the recovery: ${page.url()}`);
    await signInWithPassword(page, SMOKE_TENANT_CREATOR_EMAIL, CREATOR_PASSWORD);
    await page.waitForURL((url) => url.origin === input.tenantBaseUrl && url.pathname !== '/login', { timeout: 20000 });
    await page.goto(`${input.tenantBaseUrl}/panel`, { waitUntil: 'networkidle' });
    const banner = page.getByTestId('studio-recovery-banner');
    await banner.waitFor({ state: 'visible', timeout: 20000 });
    assert(page.url() === `${input.tenantBaseUrl}/panel`, `the panel left the platform subdomain during the recovery: ${page.url()}`);
    const explanation = await banner.innerText();
    assert(explanation.includes(`https://${RECOVERY_HOSTS.studio}`), `the recovery banner does not name the failing address: ${explanation}`);
    console.log('custom-domain-e2e: the owner signs in on the platform subdomain and sees the Studio recovery banner OK');

    await runMemberMagicLinkDuringRecovery(browser, input);

    for (const role of ['member', 'studio']) {
      const cleared = await fetchInPage(page, API_PATHS.surfaceAssignmentClear, { role });
      assert(cleared.status === 200, `clearing ${role} failed (HTTP ${cleared.status}): ${cleared.body}`);
    }
    await context.close();
  } finally {
    await browser.close();
    await writeSurfaceDomains(input.databaseUrl, RECOVERY_HOSTS, false);
  }
};

const runGoogleAccountLinking = async (databaseUrl: string): Promise<void> => {
  const port = await ephemeralPort();
  const connectUrl = `http://127.0.0.1:${port}`;
  const host = `${TENANT_HOST}:${port}`;
  const origin = `http://${host}`;
  const callbackURL = `${origin}/login`;
  const redirectUri = `${origin}${AUTH_GOOGLE_CALLBACK_PATH}`;
  const clientId = 'account-link-e2e.apps.googleusercontent.com';
  const clientSecret = 'account-link-e2e-fake-secret';
  const code = 'account-link-e2e-code';
  const identity = { subject: 'account-link-e2e-user', email: SMOKE_TENANT_CREATOR_EMAIL, name: 'Account Linking Fixture' };
  const signer = createGoogleSigner(clientId);
  const server = await bootServer({
    port,
    healthUrl: `${connectUrl}/api/health`,
    entry: GOOGLE_FAKE_SERVER_ENTRY,
    env: {
      DATABASE_URL: databaseUrl,
      APP_BASE_URL: origin,
      APP_BASE_DOMAIN: PLATFORM_BASE_DOMAIN,
      EMAIL_PROVIDER: 'dev',
      SIMULATED_PAYMENTS: 'true',
      GOOGLE_CLIENT_ID: clientId,
      GOOGLE_CLIENT_SECRET: clientSecret,
      ...googleFakeEnv({ clientId, clientSecret, redirectUri, jwk: signer.jwk, idTokensByCode: { [code]: signer.idToken(identity) } }),
    },
  });
  const db = new pg.Client({ connectionString: databaseUrl });
  try {
    await db.connect();
    const post = (path: string, body: object, cookie?: string) => requestWithHost(connectUrl, path, host, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', ...(cookie === undefined ? {} : { cookie }) },
      body: JSON.stringify(body),
    });
    const legacyLinkSchema = z.object({ email: z.string(), userId: z.string() });
    const currentStateSchema = z.object({
      link: legacyLinkSchema.extend({ encryptedSessionToken: z.string().min(1) }),
    }).passthrough();
    const hasLinkedAccount = async () => {
      const linked = await db.query(
        `SELECT 1 FROM account JOIN "user" ON "user".id = account.user_id
         WHERE account.provider_id = 'google' AND account.account_id = $1 AND "user".email = $2`,
        [identity.subject, identity.email],
      );
      return linked.rowCount === 1;
    };

    for (const flow of ['revoked-session', 'legacy-state'] as const) {
      const signIn = await post(AUTH_EMAIL_SIGN_IN_PATH, { email: identity.email, password: CREATOR_PASSWORD });
      assert(signIn.status === 200, `account-link sign-in returned HTTP ${signIn.status}`);
      const session = sessionCookiePair(signIn.headers);
      const started = await post(AUTH_LINK_SOCIAL_PATH, { provider: 'google', callbackURL, disableRedirect: true }, session);
      assert(started.status === 200, `account-link start returned HTTP ${started.status}`);
      const { url } = z.object({ url: z.string().url() }).parse(parseJson(started.body));
      const state = new URL(url).searchParams.get('state');
      assert(state !== null, 'account-link start omitted its state');
      const stateCookie = setCookieValues(started.headers).find((entry) => entry.startsWith('better-auth.state='))?.split(';', 1)[0];
      assert(stateCookie !== undefined, 'account-link start omitted its state cookie');
      const stored = await db.query(
        `SELECT id, value, extract(epoch FROM expires_at - created_at)::float AS lifetime
         FROM verification WHERE identifier = $1`,
        [`auth-state:${state}`],
      );
      assert(stored.rowCount === 1, 'account-link start did not store one verification row');
      const row = z.object({ id: z.string(), value: z.string(), lifetime: z.number() }).parse(stored.rows[0]);
      assert(row.lifetime >= 590 && row.lifetime <= 610, 'stored account-link state does not last ten minutes');
      const parsed = currentStateSchema.safeParse(parseJson(row.value));
      assert(parsed.success, 'stored account-link state has no encrypted initiating-session reference');
      assert(parsed.data.link.email === identity.email, 'stored account-link state names the wrong account');

      if (flow === 'revoked-session') {
        const signedOut = await post(BETTER_AUTH_SIGN_OUT_PATH, {}, session);
        assert(signedOut.status === 200, `account-link session revocation returned HTTP ${signedOut.status}`);
      } else {
        const legacyState = { ...parsed.data, link: legacyLinkSchema.parse(parsed.data.link) };
        await db.query('UPDATE verification SET value = $1 WHERE id = $2', [JSON.stringify(legacyState), row.id]);
      }

      const query = new URLSearchParams({ code, state });
      const returned = await requestWithHost(connectUrl, `${AUTH_GOOGLE_CALLBACK_PATH}?${query}`, host, {
        headers: { cookie: flow === 'revoked-session' ? stateCookie : `${stateCookie}; ${session}` },
      });
      assert(returned.status === 302 && returned.headers.location !== undefined, `account-link callback did not redirect (HTTP ${returned.status})`);
      if (flow === 'revoked-session') {
        assert(new URL(returned.headers.location, origin).searchParams.get('error') === 'unable_to_link_account', 'account link did not refuse a revoked initiating session');
        assert(!await hasLinkedAccount(), 'account link persisted after its initiating session was revoked');
      } else {
        assert(returned.headers.location === callbackURL, 'legacy account-link state did not complete');
        assert(await hasLinkedAccount(), 'legacy account-link state did not persist the link');
      }
    }
    console.log('custom-domain-e2e: stored account linking requires a live initiating session and accepts legacy state OK');
  } finally {
    await db.end();
    await killServer(server);
  }
};

const startedAt = Date.now();
let server: ChildProcess | null = null;
try {
  console.log('custom-domain-e2e: preparing isolated database...');
  await setupDatabase(baseDatabaseUrl);
  await migrateAndSeed(e2eDatabaseUrl);
  await prepareWelcomePurchases(e2eDatabaseUrl);
  await attachCustomDomain(e2eDatabaseUrl);
  console.log('custom-domain-e2e: building the web SPA...');
  await buildWeb();
  const port = await ephemeralPort();
  const connectUrl = `http://127.0.0.1:${port}`;
  const tenantBaseUrl = `http://${TENANT_HOST}:${port}`;
  const customBaseUrl = `http://${CUSTOM_HOST}:${port}`;
  console.log(`custom-domain-e2e: booting server on port ${port}...`);
  server = await bootServer({
    port,
    healthUrl: `${connectUrl}/api/health`,
    env: {
      DATABASE_URL: e2eDatabaseUrl,
      APP_BASE_URL: tenantBaseUrl,
      APP_BASE_DOMAIN: PLATFORM_BASE_DOMAIN,
      WEB_DIST_DIR: 'dist/web',
      AUTH_DEV_EXPOSE_MAGIC_LINKS: 'true',
      EMAIL_PROVIDER: 'dev',
      SIMULATED_PAYMENTS: 'true',
      PAYMENT_PROVIDER: 'fake',
      BUILTIN_STOREFRONT: 'enabled',
    },
  });
  await runSurfaceHostClasses({ connectUrl, port, databaseUrl: e2eDatabaseUrl, tenantBaseUrl });
  await runStudioRecoverySignIn({ connectUrl, databaseUrl: e2eDatabaseUrl, tenantBaseUrl });
  await runCrossTenantVisitor(tenantBaseUrl);
  await runCustomHostSignIn(customBaseUrl, tenantBaseUrl);
  await runCustomHostPasskey(customBaseUrl);
  await runSharedWorkspacePasskey(`http://studio.${PLATFORM_BASE_DOMAIN}:${port}`, tenantBaseUrl);
  await runCustomDomainMagicLink(connectUrl, tenantBaseUrl);
  await runCustomDomainMagicLinkCrossOriginRejected(connectUrl, tenantBaseUrl);
  await runCustomDomainReturnTo(connectUrl, customBaseUrl);
  await runCustomDomainVerificationTwoFactor(connectUrl, customBaseUrl, tenantBaseUrl);
  const studioBaseUrl = `http://${STUDIO_CUSTOM_HOST}:${port}`;
  const studioOrigin = `https://${STUDIO_CUSTOM_HOST}`;
  await runWelcomePurchases({
    connectUrl,
    webBaseUrl: studioBaseUrl,
    canonicalOrigin: studioOrigin,
    launchBrowser,
    verify: async (context, link) => {
      const url = new URL(link);
      const verified = await requestWithHost(connectUrl, `${url.pathname}${url.search}`, STUDIO_CUSTOM_HOST);
      assert(verified.status === 302, `welcome verification returned HTTP ${verified.status}: ${verified.body}`);
      const location = verified.headers.location;
      assert(location === url.searchParams.get('callbackURL'), `welcome verification changed its callback: ${String(location)}`);
      assert(location !== undefined, 'welcome verification did not redirect');
      await addSessionCookie(context, studioBaseUrl, sessionCookiePair(verified.headers));
      return new URL(new URL(location).pathname, studioBaseUrl).toString();
    },
  });
  await runStudioDomainStatus(tenantBaseUrl);
  await runSelfServeAdd({ tenantBaseUrl, connectUrl, databaseUrl: e2eDatabaseUrl });
  await runActiveDomainRemoval(customBaseUrl, tenantBaseUrl);
  await killServer(server);
  server = null;
  await runGoogleAccountLinking(e2eDatabaseUrl);
  console.log(`\ncustom-domain-e2e: PASS (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`);
} catch (error) {
  const message = error instanceof E2eFailure ? error.message : String(error);
  console.error(`\ncustom-domain-e2e: FAIL\n${message}`);
  process.exitCode = 1;
} finally {
  if (server) await killServer(server);
  rmSync(webDistDir, { recursive: true, force: true });
  await dropDatabase(baseDatabaseUrl);
}
