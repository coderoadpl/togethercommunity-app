import pg from 'pg';
import type { APIResponse, Browser, BrowserContext, Page } from 'playwright-core';
import { z } from 'zod';

import { AUTH_EMAIL_SIGN_IN_PATH } from '#adapters/auth/e2e-http.js';
import { waitForTestCondition } from '#adapters/db/test-condition.js';
import { API_PATHS } from '#core/contract/index.js';
import { DEMO_SEED_PASSWORD, maskEmailAddress, SMOKE_TENANT_CREATOR_EMAIL, SMOKE_TENANT_ID } from '#core/domain/index.js';

import { en } from '../apps/web/src/i18n/en.js';
import { requestMagicLink, signInWithPassword } from './login-flow.js';
import { restrictBrowserToLocalRequests } from './purchase-welcome-e2e.js';
import { delay } from './server-harness.js';

export interface EmailChangePathInput {
  webBaseUrl: string;
  foreignBaseUrl: string;
  databaseUrl: string;
  launchBrowser: () => Promise<Browser>;
  clientHeaders: () => Record<string, string>;
}

const oldEmail = 'email-change-old@example.test';
const newEmail = 'email-change-new@example.test';
const foreignTarget = 'email-change-foreign@example.test';
const expiredTarget = 'email-change-expired@example.test';
const concurrentEmail = 'email-change-concurrent@example.test';
const visible = { state: 'visible' as const, timeout: 15000 };
const outcomeIds = ['email-change-success', 'email-change-expired', 'email-change-taken', 'email-change-invalid'] as const;

const devEmailSchema = z.object({
  ok: z.literal(true),
  data: z.object({ email: z.object({ text: z.string() }).nullable() }),
});
const meSchema = z.object({ ok: z.literal(true), data: z.object({ userId: z.string(), email: z.string() }) });

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const withDatabase = async <T>(databaseUrl: string, work: (db: pg.Client) => Promise<T>): Promise<T> => {
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    return await work(db);
  } finally {
    await db.end();
  }
};

const seedAccount = (databaseUrl: string): Promise<string> => withDatabase(databaseUrl, async (db) => {
  const userId = crypto.randomUUID();
  await db.query(`INSERT INTO "user" (id, name, email, email_verified) VALUES ($1, 'Email Change Member', $2, true)`, [userId, oldEmail]);
  const credential = await db.query(`INSERT INTO account (id, account_id, provider_id, user_id, password, updated_at)
    SELECT $1, $2, 'credential', $2, account.password, now()
      FROM account JOIN "user" ON "user".id = account.user_id
      WHERE "user".email = $3 AND account.provider_id = 'credential' AND account.password IS NOT NULL`,
  [crypto.randomUUID(), userId, SMOKE_TENANT_CREATOR_EMAIL]);
  assert(credential.rowCount === 1, 'expected one seeded demo credential for the email change account');
  await db.query(`INSERT INTO members (tenant_id, id, user_id, email, created_at) VALUES ($1, $2, $3, $4, $5)`,
    [SMOKE_TENANT_ID, crypto.randomUUID(), userId, oldEmail, new Date().toISOString()]);
  return userId;
});

const storedEmail = (databaseUrl: string, userId: string): Promise<string | undefined> => withDatabase(databaseUrl, async (db) => {
  const result = await db.query<{ email: string }>('SELECT email FROM "user" WHERE id = $1', [userId]);
  return result.rows[0]?.email;
});

const pendingRequests = (databaseUrl: string, userId: string): Promise<number> => withDatabase(databaseUrl, async (db) => {
  const result = await db.query('SELECT 1 FROM account_email_change_requests WHERE user_id = $1', [userId]);
  return result.rowCount ?? 0;
});

const expirePendingRequest = (databaseUrl: string, userId: string): Promise<void> => withDatabase(databaseUrl, async (db) => {
  const expired = await db.query(
    `UPDATE account_email_change_requests SET expires_at = now() - interval '1 minute' WHERE user_id = $1`,
    [userId],
  );
  assert(expired.rowCount === 1, `expected one pending email change request, found ${String(expired.rowCount)}`);
});

const moveAddressWhileRequestWaits = <T>(
  databaseUrl: string,
  userId: string,
  target: string,
  request: () => Promise<T>,
): Promise<T> => withDatabase(databaseUrl, async (holder) => withDatabase(databaseUrl, async (observer) => {
  const backend = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  await holder.query('BEGIN');
  const moved = await holder.query('UPDATE "user" SET email = $2 WHERE id = $1', [userId, target]);
  assert(moved.rowCount === 1, 'expected one account to move to another address');
  const answer = request();
  await Promise.race([
    waitForTestCondition(AbortSignal.timeout(15000), async () => {
      const waiting = await observer.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [backend.rows[0]?.pid]);
      return waiting.rowCount !== 0;
    }),
    answer.then(() => { throw new Error('the request finished without waiting for the account lock'); }),
  ]);
  await holder.query('COMMIT');
  return answer;
}));

export const runEmailChangePath = async (input: EmailChangePathInput): Promise<void> => {
  const { webBaseUrl, foreignBaseUrl, databaseUrl } = input;
  const userId = await seedAccount(databaseUrl);
  const browser = await input.launchBrowser();
  try {
    const open = async (): Promise<{ context: BrowserContext; page: Page }> => {
      const context = await browser.newContext({ extraHTTPHeaders: input.clientHeaders() });
      await restrictBrowserToLocalRequests(context);
      await context.addInitScript(() => window.localStorage.setItem('together-language', 'en'));
      return { context, page: await context.newPage() };
    };
    const signIn = async (email: string): Promise<{ context: BrowserContext; page: Page }> => {
      const opened = await open();
      await opened.page.goto(`${webBaseUrl}/login`, { waitUntil: 'networkidle' });
      await signInWithPassword(opened.page, email, DEMO_SEED_PASSWORD);
      await opened.page.waitForURL((url) => url.pathname !== '/login', { timeout: 15000 });
      return opened;
    };
    const meStatus = async (context: BrowserContext): Promise<number> =>
      (await context.request.get(`${webBaseUrl}${API_PATHS.me}`, { maxRedirects: 0 })).status();
    const latestMail = async (context: BrowserContext, to: string, matches: (text: string) => boolean): Promise<string> => {
      const deadline = Date.now() + 10000;
      do {
        const response = await context.request.get(`${webBaseUrl}${API_PATHS.devEmail}?to=${encodeURIComponent(to)}`, { maxRedirects: 0 });
        assert(response.ok(), `dev email answered HTTP ${response.status()}`);
        const text = devEmailSchema.parse(await response.json()).data.email?.text;
        if (text !== undefined && matches(text)) return text;
        await delay(200);
      } while (Date.now() < deadline);
      throw new Error(`the expected message to ${to} did not reach the dev sink`);
    };
    const requestChange = async (opened: { context: BrowserContext; page: Page }, target: string): Promise<URL> => {
      const { page } = opened;
      await page.goto(`${webBaseUrl}/account`, { waitUntil: 'networkidle' });
      await page.getByRole('tab', { name: en.account.tabs.security }).click();
      await page.getByTestId('change-email-open').click();
      await page.getByTestId('change-email-new').fill(target);
      await page.getByTestId('change-email-password').fill(DEMO_SEED_PASSWORD);
      await page.getByTestId('change-email-submit').click();
      await page.getByTestId('change-email-sent').waitFor(visible);
      const mail = await latestMail(opened.context, target, (text) => /confirm-email-change#token=/u.test(text));
      const link = mail.match(/https?:\/\/\S+confirm-email-change\S*/u)?.[0];
      assert(link !== undefined, `the message to ${target} carried no confirmation link`);
      const parsed = new URL(link);
      assert(parsed.origin === webBaseUrl, `the confirmation link pointed at ${parsed.origin}`);
      return parsed;
    };
    const confirmOn = async (link: URL, origin = webBaseUrl): Promise<string> => {
      const opened = await open();
      try {
        await opened.page.goto(new URL(`${link.pathname}${link.hash}`, origin).toString(), { waitUntil: 'networkidle' });
        await opened.page.getByTestId('email-change-confirm').click();
        const outcome = opened.page.locator(outcomeIds.map((id) => `[data-testid="${id}"]`).join(', '));
        await outcome.waitFor(visible);
        return await outcome.getAttribute('data-testid') ?? '';
      } finally {
        await opened.context.close();
      }
    };
    const magicLinkFor = async (page: Page, email: string): Promise<string> => {
      await page.goto(`${webBaseUrl}/login`, { waitUntil: 'networkidle' });
      await requestMagicLink(page, email);
      const magicLink = page.getByTestId('open-magic-link');
      await magicLink.waitFor(visible);
      const href = await magicLink.getAttribute('href');
      assert(href !== null, `the dev magic link for ${email} was missing`);
      return href;
    };
    const assertUnchanged = async (sessions: readonly BrowserContext[], label: string): Promise<void> => {
      assert(await storedEmail(databaseUrl, userId) === oldEmail, `${label} changed the address`);
      for (const context of sessions) assert(await meStatus(context) === 200, `${label} signed a session out`);
    };

    const first = await signIn(oldEmail);
    const second = await signIn(oldEmail);

    const foreignLink = await requestChange(first, foreignTarget);
    const foreignOutcome = await confirmOn(foreignLink, foreignBaseUrl);
    assert(foreignOutcome === 'email-change-invalid', `a link opened on another workspace showed ${foreignOutcome}`);
    await assertUnchanged([first.context, second.context], 'a link opened on another workspace');
    assert(await pendingRequests(databaseUrl, userId) === 1, 'a link opened on another workspace dropped the pending request');
    console.log('auth-e2e: email change link on another workspace refused OK');

    const expiredLink = await requestChange(first, expiredTarget);
    await expirePendingRequest(databaseUrl, userId);
    const expiredOutcome = await confirmOn(expiredLink);
    assert(expiredOutcome === 'email-change-expired', `an expired link showed ${expiredOutcome}`);
    await assertUnchanged([first.context, second.context], 'an expired link');
    console.log('auth-e2e: expired email change link refused OK');

    const link = await requestChange(first, newEmail);
    const confirmed = await confirmOn(link);
    assert(confirmed === 'email-change-success', `the confirmation showed ${confirmed}`);
    assert(await storedEmail(databaseUrl, userId) === newEmail, 'the confirmation did not store the new address');
    assert(await meStatus(first.context) === 401, 'the session that requested the change stayed signed in');
    assert(await meStatus(second.context) === 401, 'another session of the account stayed signed in');
    const masked = maskEmailAddress(newEmail);
    const notice = await latestMail(first.context, oldEmail, (text) => text.includes(masked));
    assert(!notice.includes(newEmail), 'the notice to the old address showed the new address unmasked');
    await first.context.close();
    await second.context.close();

    const reused = await confirmOn(link);
    assert(reused === 'email-change-invalid', `a reused link showed ${reused}`);
    assert(await storedEmail(databaseUrl, userId) === newEmail, 'a reused link changed the address');

    const passwordProbe = await open();
    const oldPassword = await passwordProbe.context.request.post(`${webBaseUrl}${AUTH_EMAIL_SIGN_IN_PATH}`, {
      headers: { origin: webBaseUrl }, data: { email: oldEmail, password: DEMO_SEED_PASSWORD }, maxRedirects: 0,
    });
    assert(oldPassword.status() === 401, `the old address signed in with the password (HTTP ${oldPassword.status()})`);
    await passwordProbe.context.close();

    const magicProbe = await open();
    const magicHref = await magicLinkFor(magicProbe.page, oldEmail);
    await magicProbe.page.goto(magicHref, { waitUntil: 'networkidle' });
    const magicSession = await magicProbe.context.request.get(`${webBaseUrl}${API_PATHS.me}`, { maxRedirects: 0 });
    const reachedUserId = magicSession.status() === 401 ? null : meSchema.parse(await magicSession.json()).data.userId;
    assert(reachedUserId !== userId, 'a magic link to the old address signed in the changed account');
    await magicProbe.context.close();

    const renamed = await signIn(newEmail);
    const meResponse = await renamed.context.request.get(`${webBaseUrl}${API_PATHS.me}`, { maxRedirects: 0 });
    assert(meResponse.ok(), `the new address session answered HTTP ${meResponse.status()}`);
    const me = meSchema.parse(await meResponse.json()).data;
    assert(me.userId === userId && me.email === newEmail, 'the new address did not sign in to the changed account');
    await renamed.context.close();
    console.log('auth-e2e: email change moves sign-in to the new address OK');

    const overtaken = await open();
    const overtakenHref = await magicLinkFor(overtaken.page, newEmail);
    const openOvertakenLink = () => overtaken.context.request.get(overtakenHref, { maxRedirects: 0 });
    const assertRefused = async (answer: APIResponse, label: string): Promise<void> => {
      assert(answer.status() === 302, `${label} answered HTTP ${answer.status()}`);
      const error = new URL(answer.headers()['location'] ?? '', webBaseUrl).searchParams.get('error');
      assert(error === 'INVALID_TOKEN', `${label} redirected with error ${String(error)}`);
      assert(await meStatus(overtaken.context) === 401, `${label} created a session`);
    };
    await assertRefused(
      await moveAddressWhileRequestWaits(databaseUrl, userId, concurrentEmail, openOvertakenLink),
      'a magic link overtaken by an address change',
    );
    await assertRefused(await openOvertakenLink(), 'a refused magic link opened again');
    await overtaken.context.close();
    console.log('auth-e2e: magic link overtaken by an address change refused and consumed OK');
  } finally {
    await browser.close();
  }
};
