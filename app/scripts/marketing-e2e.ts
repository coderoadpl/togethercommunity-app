import { createSign } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';
import { chromium, type Browser } from 'playwright-core';
import { z } from 'zod';

import { createAuthE2eClient } from '#adapters/auth/e2e-http.js';
import { TENANT_HEADER } from '#core/contract/index.js';

import { verifyMarketingSignupBrowser } from './marketing-signup-e2e.js';
import { pullImages } from './docker-pull.js';
import {
  bootServer,
  delay,
  ephemeralPort,
  killServer,
  rootDir,
  run,
  tsxBin,
} from './server-harness.js';
import { signInWithPassword } from './login-flow.js';
import { passwordFixture } from './password-fixture.js';

const verifyContainer = 'together-marketing-verify-pg';
const verifyPort = 49219;
const managedDatabaseUrl = `postgres://together:together@localhost:${verifyPort}/together`;
const verifyDatabaseUrl = process.env['E2E_DATABASE_URL'] ?? managedDatabaseUrl;
const managesPostgres = process.env['E2E_DATABASE_URL'] === undefined;
const tenantSlug = 'marketing-verify';
const tickSecret = 'marketing-e2e-tick-secret';
const topicArn = 'arn:aws:sns:eu-central-1:123456789012:marketing-e2e';
const legalName = 'Marketing Verify LLC';
const legalAddress = '1 Test Street, 00-001 Warsaw';
const consentLabel = 'I want to receive updates about new materials';
const viteBin = join(rootDir, 'node_modules/.bin/vite');
const chromeExecutablePath = process.env['PLAYWRIGHT_CHROME_EXECUTABLE_PATH'];
const emails = {
  confirmedA: 'confirmed-a@marketing.test',
  confirmedB: 'confirmed-b@marketing.test',
  suppressed: 'suppressed@marketing.test',
  pending: 'pending@marketing.test',
  unsubscribe: 'unsubscribe@marketing.test',
  confirmation: 'confirmation@marketing.test',
};

class MarketingE2eFailure extends Error {}

const assert: (condition: boolean, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw new MarketingE2eFailure(message);
};

const startPostgres = async (): Promise<void> => {
  if (!managesPostgres) return;
  await run('docker', ['rm', '-f', verifyContainer]);
  await pullImages(['public.ecr.aws/docker/library/postgres:16']);
  const result = await run('docker', [
    'run', '--rm', '-d', '--name', verifyContainer,
    '-e', 'POSTGRES_USER=together', '-e', 'POSTGRES_PASSWORD=together', '-e', 'POSTGRES_DB=together',
    '-p', `${verifyPort}:5432`, 'public.ecr.aws/docker/library/postgres:16',
  ]);
  assert(result.code === 0, `Could not start verification Postgres.\n${result.stdout}${result.stderr}`);
};

const stopPostgres = async (): Promise<void> => {
  if (!managesPostgres) return;
  await run('docker', ['rm', '-f', verifyContainer]);
};

const waitForPostgres = async (): Promise<void> => {
  const deadline = Date.now() + 30_000;
  let lastError = '';
  while (Date.now() < deadline) {
    const client = new pg.Client({ connectionString: verifyDatabaseUrl });
    try {
      await client.connect();
      await client.query('select 1');
      await client.end();
      return;
    } catch (cause) {
      lastError = String(cause);
      await client.end().catch(() => undefined);
    }
    await delay(250);
  }
  throw new MarketingE2eFailure(
    `Verification Postgres did not become ready at ${verifyDatabaseUrl}.\n${lastError}`,
  );
};

const migrate = async (): Promise<void> => {
  const result = await run(tsxBin, ['adapters/db/migrate.ts'], { DATABASE_URL: verifyDatabaseUrl });
  assert(result.code === 0, `Migration failed:\n${result.stdout}${result.stderr}`);
};

const buildWeb = async (outputDirectory: string): Promise<void> => {
  const result = await run(viteBin, ['build', '--config', 'apps/web/vite.config.ts', '--outDir', outputDirectory], {});
  assert(result.code === 0, `Web build failed:\n${result.stdout}${result.stderr}`);
};

const generateCertificate = async (directory: string): Promise<{ certificate: string; privateKey: string }> => {
  const certificatePath = join(directory, 'sns-cert.pem');
  const privateKeyPath = join(directory, 'sns-key.pem');
  const result = await run('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=sns.eu-central-1.amazonaws.com', '-keyout', privateKeyPath, '-out', certificatePath,
  ]);
  assert(result.code === 0, `Could not generate the local SNS certificate.\n${result.stderr}`);
  return {
    certificate: readFileSync(certificatePath, 'utf8'),
    privateKey: readFileSync(privateKeyPath, 'utf8'),
  };
};

const envelopeSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), data: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }) }),
]);

const request = async (
  baseUrl: string,
  path: string,
  init: RequestInit,
  expectedStatus: number,
): Promise<{ response: Response; data: unknown }> => {
  const response = await fetch(`${baseUrl}${path}`, init);
  const raw = await response.text();
  assert(response.status === expectedStatus, `${init.method ?? 'GET'} ${path}: expected ${expectedStatus}, got ${response.status}.\n${raw}`);
  if (raw === '') return { response, data: null };
  const envelope = envelopeSchema.parse(JSON.parse(raw));
  if (!envelope.ok) throw new MarketingE2eFailure(`${init.method ?? 'GET'} ${path}: ${envelope.error.code}: ${envelope.error.message}`);
  return { response, data: envelope.data };
};

const staffHeaders = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  [TENANT_HEADER]: tenantSlug,
  'content-type': 'application/json',
});

const apiHeaders = (apiKey: string): Record<string, string> => ({
  'x-api-key': apiKey,
  [TENANT_HEADER]: tenantSlug,
  'content-type': 'application/json',
});

const jsonPost = (headers: Record<string, string>, body: unknown): RequestInit => ({
  method: 'POST', headers, body: JSON.stringify(body),
});

const waitUntil = async (label: string, condition: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await delay(100);
  }
  throw new MarketingE2eFailure(`${label}: timed out`);
};

const countSchema = z.object({ count: z.coerce.number().int() });
const idSchema = z.object({ id: z.string() });
const consentRowsSchema = z.array(z.object({ id: z.string(), email: z.string(), status: z.string(), previous_id: z.string().nullable() }));
const sendRowsSchema = z.array(z.object({
  id: z.string(), email: z.string(), status: z.string(), skip_reason: z.string().nullable(),
  consent_row_id: z.string().nullable(), ses_message_id: z.string().nullable(), delivery_status: z.string().nullable(),
}));
const campaignRowSchema = z.object({ status: z.string(), to_send: z.number().int(), sent: z.number().int(), failed: z.number().int() });
const schedulerRunRowSchema = z.object({
  id: z.string(),
  trigger: z.string(),
  status: z.string(),
  campaigns_touched: z.number().int(),
  batch_size: z.number().int(),
  budget_computed: z.number().int(),
  budget_used: z.number().int(),
});
const capturedEmailSchema = z.object({
  to: z.string(), subject: z.string(), html: z.string(), text: z.string(),
  headers: z.record(z.string()), message_id: z.string().nullable(), created_at: z.string(),
});

const queryCount = async (db: pg.Client, sql: string, values: unknown[] = []): Promise<number> =>
  countSchema.parse((await db.query(sql, values)).rows[0]).count;

const currentConsents = async (db: pg.Client, tenantId: string, email?: string) => consentRowsSchema.parse((await db.query(
  `select id, email, status, previous_id from marketing_consents where tenant_id = $1${email === undefined ? '' : ' and email = $2'} order by occurred_at, id`,
  email === undefined ? [tenantId] : [tenantId, email],
)).rows);

const campaignSends = async (db: pg.Client, tenantId: string, campaignId: string) => sendRowsSchema.parse((await db.query(
  'select id, email, status, skip_reason, consent_row_id, ses_message_id, delivery_status from campaign_sends where tenant_id = $1 and campaign_id = $2 order by created_at, id',
  [tenantId, campaignId],
)).rows);

const scheduleAndTick = async (
  baseUrl: string,
  staffToken: string,
  tenantId: string,
  campaignId: string,
  db: pg.Client,
): Promise<void> => {
  await request(baseUrl, '/api/marketing/campaigns/schedule', jsonPost(staffHeaders(staffToken), {
    campaignId,
    sendAt: new Date(Date.now() + 60_000).toISOString(),
  }), 200);
  await db.query('update campaigns set send_at = $1 where tenant_id = $2 and id = $3', [new Date(Date.now() - 1000).toISOString(), tenantId, campaignId]);
  await request(baseUrl, '/api/internal/marketing/tick', jsonPost({
    'content-type': 'application/json',
    'x-marketing-tick-secret': tickSecret,
  }, { tenantId, campaignId }), 200);
  await waitUntil(`campaign ${campaignId}`, async () => {
    const row = campaignRowSchema.parse((await db.query(
      'select status, to_send, sent, failed from campaigns where tenant_id = $1 and id = $2',
      [tenantId, campaignId],
    )).rows[0]);
    return row.status === 'finished';
  });
  const run = schedulerRunRowSchema.parse((await db.query(
    `select r.id, r.trigger, r.status, t.campaigns_touched, t.batch_size, t.budget_computed, t.budget_used
     from scheduler_runs r
     join scheduler_run_tenants t on t.run_id = r.id
     where r.kind = 'marketing_tick' and t.tenant_id = $1
       and exists (
         select 1 from campaign_sends s
         where s.tenant_id = $1 and s.campaign_id = $2 and s.run_id = r.id
       )
     order by r.started_at, r.id
     limit 1`,
    [tenantId, campaignId],
  )).rows[0]);
  assert(run.trigger === 'manual' && run.status === 'completed', `campaign ${campaignId}: scheduler run was not completed`);
  assert(run.campaigns_touched === 1, `campaign ${campaignId}: scheduler run did not record the campaign`);
  assert(run.batch_size === run.budget_used && run.budget_used <= run.budget_computed, `campaign ${campaignId}: scheduler run budget metrics mismatch`);
  const linkedSends = await queryCount(db,
    'select count(*) from campaign_sends where tenant_id = $1 and campaign_id = $2 and run_id = $3',
    [tenantId, campaignId, run.id],
  );
  const allSends = await queryCount(db,
    'select count(*) from campaign_sends where tenant_id = $1 and campaign_id = $2',
    [tenantId, campaignId],
  );
  const allLinkedSends = await queryCount(db,
    'select count(*) from campaign_sends where tenant_id = $1 and campaign_id = $2 and run_id is not null',
    [tenantId, campaignId],
  );
  assert(linkedSends > 0 && allLinkedSends === allSends, `campaign ${campaignId}: campaign sends are not linked to scheduler runs`);
  const linkedTerminalEvents = await queryCount(db,
    `select count(*) from email_events e
     join campaign_sends s on s.id = e.ref_id and s.tenant_id = e.tenant_id
     where s.tenant_id = $1 and s.campaign_id = $2
       and e.type in ('accepted', 'failed', 'skipped')
       and e.meta ->> 'runId' = s.run_id`,
    [tenantId, campaignId],
  );
  assert(linkedTerminalEvents === allSends, `campaign ${campaignId}: terminal events are not linked to scheduler runs`);
};

const createCampaign = async (
  baseUrl: string,
  staffToken: string,
  definitionId: string,
  name: string,
): Promise<string> => {
  const created = await request(baseUrl, '/api/marketing/campaigns', jsonPost(staffHeaders(staffToken), {
    name,
    subject: `${name} subject`,
    bodyHtml: `<h1>${name}</h1><p>Hello {{member.name ?? reader}}</p>`,
    consentDefinitionId: definitionId,
    productIds: [],
    layoutId: null,
  }), 200);
  return z.object({ campaign: idSchema }).parse(created.data).campaign.id;
};

const verifyMarkdownCampaignEditor = async (
  baseUrl: string,
  tenantId: string,
  db: pg.Client,
): Promise<void> => {
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch(
      chromeExecutablePath
        ? { executablePath: chromeExecutablePath, headless: true }
        : { channel: 'chrome', headless: true },
    );
    const context = await browser.newContext();
    await context.addInitScript(() => {
      window.localStorage.setItem('together-language', 'en');
    });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' });
    await signInWithPassword(page, 'owner@marketing.test', passwordFixture('Demo1234!'));
    await page.waitForURL((url) => url.pathname !== '/login', { timeout: 15_000 });
    await page.goto(`${baseUrl}/panel/marketing/campaigns/new`, { waitUntil: 'networkidle' });

    await page.locator('#marketing-campaign-name').fill('Markdown editor browser check');
    await page.locator('#marketing-campaign-subject').fill('Canonical Markdown check');
    const editor = page.getByTestId('marketing-campaign-body-wysiwyg');
    await editor.waitFor({ state: 'visible', timeout: 15_000 });
    await editor.click();
    await page.getByRole('button', { name: 'Heading 2' }).click();
    await editor.pressSequentially('Browser-authored update');
    await editor.press('Enter');
    await page.getByRole('button', { name: 'Bold' }).click();
    await editor.pressSequentially('Markdown');
    await page.getByRole('button', { name: 'Bold' }).click();
    await editor.pressSequentially(' remains canonical.');

    const preview = page.getByTestId('campaign-body-preview');
    await preview.getByRole('heading', { level: 2, name: 'Browser-authored update' }).waitFor();
    await preview.locator('strong').getByText('Markdown', { exact: true }).waitFor();
    const create = page.getByRole('button', { name: 'Create' });
    await create.waitFor({ state: 'visible' });
    const [createResponse] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === '/api/marketing/campaigns' && response.request().method() === 'POST'),
      create.click(),
    ]);
    assert(createResponse.ok(), `Editor campaign creation failed with HTTP ${createResponse.status()}: ${await createResponse.text()}`);
    await page.waitForURL((url) => /^\/panel\/marketing\/campaigns\/[^/]+$/u.test(url.pathname) && !url.pathname.endsWith('/new'), { timeout: 15_000 });

    const row = z.object({ body_source: z.string(), body_html: z.string() }).parse((await db.query(
      'select body_source, body_html from campaigns where tenant_id = $1 and name = $2',
      [tenantId, 'Markdown editor browser check'],
    )).rows[0]);
    assert(row.body_source === '## Browser-authored update\n\n**Markdown** remains canonical.', `Editor saved unexpected Markdown source: ${row.body_source}`);
    assert(row.body_html.includes('<h2>Browser-authored update</h2>') && row.body_html.includes('<strong>Markdown</strong> remains canonical.'), 'Editor preview and saved HTML did not match the Markdown source');
    await context.close();
  } finally {
    if (browser !== null) await browser.close();
  }
};

const canonicalSnsInput = (envelope: {
  Message: string;
  MessageId: string;
  Timestamp: string;
  TopicArn: string;
  Type: 'Notification';
}): string => [
  `Message\n${envelope.Message}\n`,
  `MessageId\n${envelope.MessageId}\n`,
  `Timestamp\n${envelope.Timestamp}\n`,
  `TopicArn\n${envelope.TopicArn}\n`,
  `Type\n${envelope.Type}\n`,
].join('');

const signedSnsEnvelope = (privateKey: string, arn: string, message: unknown): string => {
  const envelope = {
    Type: 'Notification' as const,
    MessageId: `sns-${crypto.randomUUID()}`,
    TopicArn: arn,
    Message: JSON.stringify(message),
    Timestamp: new Date().toISOString(),
  };
  const signer = createSign('RSA-SHA256');
  signer.update(canonicalSnsInput(envelope));
  signer.end();
  return JSON.stringify({
    ...envelope,
    SignatureVersion: '2',
    Signature: signer.sign(privateKey, 'base64'),
    SigningCertURL: 'https://sns.eu-central-1.amazonaws.com/SimpleNotificationService-test.pem',
  });
};

const sesMessage = (kind: 'hard' | 'soft' | 'complaint', messageId: string, emailAddress: string): unknown => {
  const timestamp = new Date().toISOString();
  const mail = { messageId, timestamp, destination: [emailAddress] };
  const feedbackId = crypto.randomUUID();
  if (kind === 'complaint') {
    return { notificationType: 'Complaint', mail, complaint: { timestamp, feedbackId, complainedRecipients: [{ emailAddress }] } };
  }
  return {
    notificationType: 'Bounce',
    mail,
    bounce: {
      bounceType: kind === 'hard' ? 'Permanent' : 'Transient',
      bounceSubType: kind === 'hard' ? 'General' : 'MailboxFull',
      timestamp,
      feedbackId,
      bouncedRecipients: [{ emailAddress, status: kind === 'hard' ? '5.1.1' : '4.2.2' }],
    },
  };
};

const postSns = async (baseUrl: string, webhookToken: string, body: string): Promise<void> => {
  await request(baseUrl, `/api/webhooks/ses/${webhookToken}`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain', 'x-amz-sns-message-type': 'Notification' },
    body,
  }, 200);
};

const dispatchWorker = async (baseUrl: string): Promise<void> => {
  const result = await run(tsxBin, ['apps/cli/src/main.ts', '--api-url', baseUrl, '--json', 'campaign', 'dispatch', '--secret', tickSecret]);
  assert(result.code === 0, `Marketing CLI dispatch failed: ${result.stdout}${result.stderr}`);
};

const driveScenario = async (port: number, privateKey: string): Promise<number> => {
  const platformBaseUrl = `http://localhost:${port}`;
  const baseUrl = `http://${tenantSlug}.localhost:${port}`;
  const db = new pg.Client({ connectionString: verifyDatabaseUrl });
  await db.connect();
  let steps = 0;
  try {
    const auth = createAuthE2eClient({ connectUrl: platformBaseUrl, origin: platformBaseUrl });
    const signUp = await auth.signUpEmail({
      name: 'Marketing Owner',
      email: 'owner@marketing.test',
      password: passwordFixture('Demo1234!'),
    });
    assert(signUp.status < 400 && signUp.token !== null, `Owner registration failed: ${JSON.stringify(signUp.json)}`);
    const staffToken = signUp.token;
    const tenantResponse = await request(platformBaseUrl, '/api/tenants', jsonPost({
      authorization: `Bearer ${staffToken}`,
      'content-type': 'application/json',
    }, { slug: tenantSlug, name: 'Marketing Verify' }), 200);
    const tenant = z.object({ tenant: z.object({ id: z.string() }) }).parse(tenantResponse.data).tenant;
    const apiKeyResponse = await request(baseUrl, '/api/api-keys', jsonPost(staffHeaders(staffToken), { name: 'Marketing E2E' }), 200);
    const apiKey = z.object({ secret: z.string() }).parse(apiKeyResponse.data).secret;
    steps += 1;
    console.log('  1. tenant and API key created');

    const definitionResponse = await request(baseUrl, '/api/marketing/consent-definitions', jsonPost(staffHeaders(staffToken), {
      key: 'newsletter',
      label: consentLabel,
      doubleOptIn: true,
      documentRef: { mode: 'url', url: 'https://marketing.test/privacy' },
    }), 200);
    const definitionId = z.object({ definition: idSchema }).parse(definitionResponse.data).definition.id;
    for (const [key, value] of Object.entries({
      'ses.accessKeyId': 'test-access',
      'ses.secretAccessKey': 'test-secret',
      'ses.region': 'eu-central-1',
    })) {
      await request(baseUrl, '/api/tenant-secrets', jsonPost(staffHeaders(staffToken), { key, value }), 200);
    }
    const settingsResponse = await request(baseUrl, '/api/marketing/ses-settings', jsonPost(staffHeaders(staffToken), {
      fromAddress: 'newsletter@marketing.test',
      fromName: 'Marketing Verify',
      replyTo: 'reply@marketing.test',
      identity: 'marketing.test',
      configurationSet: 'marketing-e2e',
      snsTopicArn: topicArn,
      trackingEnabled: false,
      autoPauseOnCritical: false,
      footerLegalName: legalName,
      footerAddress: legalAddress,
    }), 200);
    const settings = z.object({ settings: z.object({ webhookToken: z.string() }) }).parse(settingsResponse.data).settings;
    await db.query(
      'update tenant_ses_settings set identity_verified_at = now(), identity_checked_at = now(), webhook_verified_at = now(), quota_rate_per_sec = 50, quota_daily = 1000, quota_sent_last_24_hours = 0, quota_refreshed_at = now(), in_sandbox = false where tenant_id = $1',
      [tenant.id],
    );
    const memberEntries = Object.entries(emails);
    for (let index = 0; index < memberEntries.length; index += 1) {
      const entry = memberEntries[index];
      assert(entry !== undefined, 'Member fixture entry is missing');
      await db.query(
        'insert into members (id, tenant_id, user_id, email, display_name, created_at) values ($1, $2, $3, $4, $5, $6)',
        [`member-${String(index + 1).padStart(2, '0')}`, tenant.id, `marketing-user-${index + 1}`, entry[1], entry[0], new Date().toISOString()],
      );
    }
    steps += 1;
    console.log('  2. DOI definition, SES readiness, and member fixtures created');

    const memberIdByEmail = new Map<string, string>();
    const memberRows = z.array(z.object({ id: z.string(), email: z.string() })).parse((await db.query(
      'select id, email from members where tenant_id = $1', [tenant.id],
    )).rows);
    for (const member of memberRows) memberIdByEmail.set(member.email, member.id);
    const grant = async (email: string, proofRef: string): Promise<string> => {
      const memberId = memberIdByEmail.get(email);
      assert(memberId !== undefined, `Missing member fixture for ${email}`);
      const recorded = await request(baseUrl, '/api/m2m/marketing/consents', jsonPost(apiHeaders(apiKey), {
        email,
        memberId,
        definitionId,
        collectedAt: new Date().toISOString(),
        source: 'api',
        proofRef,
      }), 201);
      z.object({ consent: idSchema, state: z.literal('pending_confirmation') }).parse(recorded.data);
      await waitUntil(`confirmation mail for ${email}`, async () => queryCount(db, 'select count(*) from dev_emails where "to" = $1', [email]).then((count) => count === 1));
      const captured = capturedEmailSchema.parse((await db.query('select * from dev_emails where "to" = $1', [email])).rows[0]);
      assert(Object.keys(captured.headers).length === 0, `DOI mail for ${email} must not contain marketing headers`);
      const match = captured.html.match(/href="([^"]*\/marketing\/confirm\/[^\"]+)"/);
      assert(match?.[1] !== undefined, `DOI mail for ${email} has no confirmation link`);
      return match[1];
    };
    const confirmationA = await grant(emails.confirmedA, 'signup-a');
    const confirmationB = await grant(emails.confirmedB, 'signup-b');
    await grant(emails.suppressed, 'signup-suppressed');
    await grant(emails.pending, 'signup-pending');
    for (const link of [confirmationA, confirmationB]) {
      const confirmation = new URL(link);
      const response = await fetch(`${baseUrl}${confirmation.pathname}`, {
        method: 'POST',
        headers: { [TENANT_HEADER]: tenantSlug },
      });
      assert(response.status === 200, `DOI confirmation failed with HTTP ${response.status}`);
    }
    await request(baseUrl, '/api/m2m/marketing/suppressions', jsonPost(apiHeaders(apiKey), {
      email: emails.suppressed,
      reason: 'manual',
      sourceRef: 'e1-fixture',
    }), 201);
    steps += 1;
    console.log('  3. four DOI states prepared and confirmation mail verified');

    const broadcastId = await createCampaign(baseUrl, staffToken, definitionId, 'E1 broadcast');
    await scheduleAndTick(baseUrl, staffToken, tenant.id, broadcastId, db);
    const broadcast = campaignRowSchema.parse((await db.query(
      'select status, to_send, sent, failed from campaigns where id = $1', [broadcastId],
    )).rows[0]);
    assert(broadcast.status === 'finished' && broadcast.to_send === 4 && broadcast.sent === 2 && broadcast.failed === 0,
      `E1 counters mismatch: ${JSON.stringify(broadcast)}`);
    const broadcastRows = await campaignSends(db, tenant.id, broadcastId);
    assert(broadcastRows.length === 4, `E1 expected 4 send-log rows, got ${broadcastRows.length}`);
    assert(broadcastRows.filter((row) => row.status === 'sent').length === 2, 'E1 must send exactly two messages');
    assert(await queryCount(db, 'select count(*) from dev_emails where subject = $1', ['E1 broadcast subject']) === 2, 'E1 sink must capture exactly two broadcast messages');
    assert(broadcastRows.find((row) => row.email === emails.suppressed)?.skip_reason === 'suppressed', 'E1 suppressed reason missing');
    assert(broadcastRows.find((row) => row.email === emails.pending)?.skip_reason === 'pending_confirmation', 'E1 pending reason missing');
    for (const email of [emails.confirmedA, emails.confirmedB]) {
      const captured = capturedEmailSchema.parse((await db.query('select * from dev_emails where "to" = $1', [email])).rows[0]);
      assert(captured.headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click', `${email}: RFC 8058 POST header missing`);
      assert(new RegExp(`^<http://${tenantSlug}\\.localhost:\\d+/u/[A-Za-z0-9_-]+>$`).test(captured.headers['List-Unsubscribe'] ?? ''), `${email}: unsubscribe header invalid`);
      assert(captured.headers['Reply-To'] === 'reply@marketing.test', `${email}: Reply-To missing`);
      assert(captured.text.includes('Unsubscribe: http://') && captured.text.includes(consentLabel), `${email}: plaintext footer missing`);
      assert(captured.headers['Precedence'] === 'bulk', `${email}: Precedence header missing`);
      assert(captured.headers['Auto-Submitted'] === 'auto-generated', `${email}: Auto-Submitted header missing`);
      assert(captured.headers['X-Auto-Response-Suppress'] === 'All', `${email}: auto-response header missing`);
      assert(captured.html.includes(legalName) && captured.html.includes(legalAddress) && captured.html.includes(consentLabel), `${email}: mandatory footer missing`);
      const unsubscribeUrl = captured.headers['List-Unsubscribe']?.slice(1, -1);
      assert(unsubscribeUrl !== undefined, `${email}: unsubscribe URL missing`);
      const page = await fetch(unsubscribeUrl);
      const pageHtml = await page.text();
      assert(page.status === 200 && pageHtml.includes('marketing-preferences'), `${email}: unsubscribe URL does not render: ${pageHtml.slice(0, 500)}`);
      const row = broadcastRows.find((candidate) => candidate.email === email);
      const latest = (await currentConsents(db, tenant.id, email)).at(-1);
      assert(row !== undefined && latest !== undefined, `${email}: send log or confirming consent missing`);
      assert(row.consent_row_id === latest.id && latest.status === 'confirmed', `${email}: send log does not reference confirming consent`);
      assert(row.ses_message_id === captured.message_id, `${email}: sink/provider MessageId mismatch`);
    }
    steps += 1;
    console.log('  4. E1 broadcast recipients, headers, footer, tokens, counters, and evidence verified');

    const eligibilitySchema = z.object({ eligible: z.boolean(), reasons: z.array(z.string()) });
    const eligible = eligibilitySchema.parse((await request(baseUrl,
      `/api/m2m/marketing/eligibility?email=${encodeURIComponent(emails.confirmedA)}&definitionId=${definitionId}`,
      { headers: apiHeaders(apiKey) }, 200)).data);
    const pending = eligibilitySchema.parse((await request(baseUrl,
      `/api/m2m/marketing/eligibility?email=${encodeURIComponent(emails.pending)}&definitionId=${definitionId}`,
      { headers: apiHeaders(apiKey) }, 200)).data);
    assert(eligible.eligible && eligible.reasons.length === 0, 'E2 confirmed member must be eligible');
    assert(!pending.eligible && pending.reasons[0] === 'pending_confirmation', 'E2 pending member reason mismatch');
    const dripBody = {
      to: emails.confirmedA,
      consentDefinitionId: definitionId,
      subject: 'Drip day 0',
      bodyHtml: '<p>Welcome {{member.email}}</p>',
      data: {},
      campaignKey: 'e2-drip',
    };
    const dayZeroHeaders = { ...apiHeaders(apiKey), 'Idempotency-Key': 'e2-day-0' };
    const dayZero = z.object({ results: z.array(z.object({ sendId: z.string(), status: z.string() })) }).parse(
      (await request(baseUrl, '/api/m2m/marketing/messages', jsonPost(dayZeroHeaders, dripBody), 202)).data,
    );
    const conflictResponse = await fetch(`${baseUrl}/api/m2m/marketing/messages`, jsonPost(dayZeroHeaders, dripBody));
    const conflictRaw: unknown = await conflictResponse.json();
    const conflict = envelopeSchema.parse(conflictRaw);
    assert(conflictResponse.status === 409 && !conflict.ok && conflict.error.code === 'conflict', 'E2 identical retry must return conflict');
    const conflictDetails = z.object({ requestMethod: z.literal('POST'), requestPath: z.literal('/api/m2m/marketing/messages'), requestHash: z.string(), claimedAt: z.string() }).parse(conflict.error.details);
    assert(conflictDetails.requestHash.length === 64, 'E2 conflict must return original request metadata');
    const dayThree = z.object({ results: z.array(z.object({ sendId: z.string(), status: z.string() })) }).parse((await request(
      baseUrl,
      '/api/m2m/marketing/messages',
      jsonPost({ ...apiHeaders(apiKey), 'Idempotency-Key': 'e2-day-3' }, { ...dripBody, subject: 'Drip day 3' }),
      202,
    )).data);
    const batch = z.object({ results: z.array(z.object({
      to: z.string(), sendId: z.string().nullable(), status: z.string(), reason: z.string().optional(),
    })) }).parse((await request(baseUrl, '/api/m2m/marketing/messages', jsonPost(apiHeaders(apiKey), { messages: [
      { ...dripBody, to: emails.confirmedB, campaignKey: 'e2-batch', subject: 'Batch eligible' },
      { ...dripBody, to: emails.suppressed, campaignKey: 'e2-batch', subject: 'Batch suppressed' },
    ] }), 202)).data);
    assert(batch.results.find((item) => item.to === emails.confirmedB)?.status === 'queued', 'E2 eligible batch item must queue');
    assert(batch.results.find((item) => item.to === emails.suppressed)?.reason === 'suppressed', 'E2 suppressed batch reason mismatch');
    assert(await queryCount(db, "select count(*) from marketing_outbox where tenant_id = $1 and status = 'pending'", [tenant.id]) === 3, 'E2 messages must remain durable and pending before dispatch');
    await dispatchWorker(baseUrl);
    const listed = z.object({ sends: z.array(z.object({ id: z.string(), status: z.string() })) }).parse((await request(
      baseUrl, '/api/m2m/marketing/messages?campaignKey=e2-drip', { headers: apiHeaders(apiKey) }, 200,
    )).data);
    assert(listed.sends.length === 2 && listed.sends.every((item) => item.status === 'sent'), 'E2 drip list must expose both sent steps');
    const shown = z.object({ id: z.string(), status: z.literal('sent') }).parse((await request(
      baseUrl, `/api/m2m/marketing/messages/${dayZero.results[0]?.sendId ?? ''}`, { headers: apiHeaders(apiKey) }, 200,
    )).data);
    assert(shown.id === dayZero.results[0]?.sendId && dayThree.results[0]?.status === 'queued', 'E2 message show or day-3 send failed');
    steps += 1;
    console.log('  5. E2 eligibility, idempotency, multi-step drip, list/show, and mixed batch verified');

    const hardSendId = dayZero.results[0]?.sendId;
    const softSendId = dayThree.results[0]?.sendId;
    const complaintSendId = batch.results.find((item) => item.to === emails.confirmedB)?.sendId;
    assert(hardSendId !== undefined && softSendId !== undefined && complaintSendId !== undefined && complaintSendId !== null, 'E3 send fixtures missing');
    const providerRows = sendRowsSchema.parse((await db.query(
      'select id, email, status, skip_reason, consent_row_id, ses_message_id, delivery_status from campaign_sends where id = any($1::text[])',
      [[hardSendId, softSendId, complaintSendId]],
    )).rows);
    const messageIdFor = (sendId: string): string => {
      const messageId = providerRows.find((row) => row.id === sendId)?.ses_message_id;
      assert(messageId !== null && messageId !== undefined, `Missing provider MessageId for ${sendId}`);
      return messageId;
    };
    const transactionalOutboxId = `outbox-${crypto.randomUUID()}`;
    const transactionalMessageId = `transactional-${crypto.randomUUID()}`;
    const transactionalRecipient = 'transactional-bounce@marketing.test';
    await db.query(
      "insert into email_outbox (id, tenant_id, kind, \"to\", payload, status, attempts, next_attempt_at, created_at, sent_at, ses_message_id, transport) values ($1, $2, 'magic-link', $3, $4, 'sent', 1, now(), now(), now(), $5, 'tenant-ses')",
      [
        transactionalOutboxId,
        tenant.id,
        transactionalRecipient,
        {
          kind: 'magic-link',
          language: 'en',
          tenantName: 'Marketing Verify',
          url: 'https://marketing.test/sign-in',
        },
        transactionalMessageId,
      ],
    );
    await postSns(baseUrl, settings.webhookToken, signedSnsEnvelope(privateKey, topicArn, sesMessage('hard', messageIdFor(hardSendId), emails.confirmedA)));
    await postSns(baseUrl, settings.webhookToken, signedSnsEnvelope(privateKey, topicArn, sesMessage('complaint', messageIdFor(complaintSendId), emails.confirmedB)));
    await postSns(baseUrl, settings.webhookToken, signedSnsEnvelope(privateKey, topicArn, sesMessage('soft', messageIdFor(softSendId), emails.confirmedA)));
    await postSns(baseUrl, settings.webhookToken, signedSnsEnvelope(privateKey, topicArn, sesMessage('hard', transactionalMessageId, transactionalRecipient)));
    assert(await queryCount(db, "select count(*) from marketing_sns_inbox where tenant_id = $1 and status = 'pending'", [tenant.id]) === 4, 'E3 SNS receipts must be committed before worker application');
    await dispatchWorker(baseUrl);
    const updatedDelivery = sendRowsSchema.parse((await db.query(
      'select id, email, status, skip_reason, consent_row_id, ses_message_id, delivery_status from campaign_sends where id = any($1::text[])',
      [[hardSendId, softSendId, complaintSendId]],
    )).rows);
    assert(updatedDelivery.find((row) => row.id === hardSendId)?.delivery_status === 'bounced', 'E3 hard bounce status missing');
    assert(updatedDelivery.find((row) => row.id === complaintSendId)?.delivery_status === 'complained', 'E3 complaint status missing');
    assert(updatedDelivery.find((row) => row.id === softSendId)?.delivery_status === 'bounced', 'E3 soft bounce status missing');
    assert(await queryCount(db, "select count(*) from suppressions where tenant_id = $1 and reason = 'hard_bounce' and source_ref = $2 and email = $3 and lifted_at is null", [tenant.id, hardSendId, emails.confirmedA]) === 1, 'E3 hard-bounce suppression missing');
    assert(await queryCount(db, "select count(*) from suppressions where tenant_id = $1 and reason = 'complaint' and source_ref = $2 and email = $3 and lifted_at is null", [tenant.id, complaintSendId, emails.confirmedB]) === 1, 'E3 complaint suppression missing');
    assert(await queryCount(db, 'select count(*) from suppressions where tenant_id = $1 and source_ref = $2', [tenant.id, softSendId]) === 0, 'E3 soft bounce must not suppress');
    assert(await queryCount(db, "select count(*) from email_outbox where id = $1 and delivery_status = 'bounced'", [transactionalOutboxId]) === 1, 'E3 transactional bounce status missing');
    assert(await queryCount(db, "select count(*) from suppressions where tenant_id = $1 and reason = 'hard_bounce' and source_ref = $2 and email = $3", [tenant.id, transactionalOutboxId, transactionalRecipient]) === 1, 'E3 transactional bounce suppression missing');
    assert(await queryCount(db, "select count(*) from email_events where tenant_id = $1 and mail_kind = 'transactional' and ref_id = $2 and type = 'suppressed_written'", [tenant.id, transactionalOutboxId]) === 1, 'E3 transactional suppression event missing');
    const beforeMismatch = await queryCount(db, 'select count(*) from suppressions where tenant_id = $1', [tenant.id]);
    await postSns(baseUrl, settings.webhookToken, signedSnsEnvelope(privateKey, `${topicArn}-wrong`, sesMessage('hard', messageIdFor(softSendId), emails.confirmedA)));
    assert(await queryCount(db, 'select count(*) from suppressions where tenant_id = $1', [tenant.id]) === beforeMismatch, 'E3 TopicArn mismatch changed state');
    const followUpId = await createCampaign(baseUrl, staffToken, definitionId, 'E3 follow-up');
    await scheduleAndTick(baseUrl, staffToken, tenant.id, followUpId, db);
    const followUpRows = await campaignSends(db, tenant.id, followUpId);
    const followUpSuppressed = followUpRows.filter((row) => row.skip_reason === 'suppressed').map((row) => row.email).sort();
    const expectedSuppressed = [emails.confirmedA, emails.confirmedB, emails.suppressed].sort();
    assert(JSON.stringify(followUpSuppressed) === JSON.stringify(expectedSuppressed), 'E3 follow-up must log the exact suppressed recipients');
    steps += 1;
    console.log('  6. E3 locally signed SNS events, correlation, suppression, mismatch isolation, and follow-up skips verified');

    const unsubscribeConfirmation = await grant(emails.unsubscribe, 'unsubscribe-journey');
    const unsubscribeConfirmPath = new URL(unsubscribeConfirmation).pathname;
    assert((await fetch(`${baseUrl}${unsubscribeConfirmPath}`, { method: 'POST', headers: { [TENANT_HEADER]: tenantSlug } })).status === 200, 'E4 unsubscribe fixture confirmation failed');
    const unsubscribeSend = z.object({ results: z.array(z.object({ sendId: z.string() })) }).parse((await request(
      baseUrl, '/api/m2m/marketing/messages', jsonPost(apiHeaders(apiKey), {
        to: emails.unsubscribe,
        consentDefinitionId: definitionId,
        subject: 'Preference journey',
        bodyHtml: '<p>Preferences</p>',
        data: {},
        campaignKey: 'e4-preferences',
      }), 202,
    )).data);
    const tokenRow = z.object({ token: z.string(), id: z.string() }).parse((await db.query(
      'select token, id from unsubscribe_tokens where campaign_send_id = $1', [unsubscribeSend.results[0]?.sendId],
    )).rows[0]);
    const stateBeforeGet = {
      consents: await queryCount(db, 'select count(*) from marketing_consents where tenant_id = $1 and email = $2', [tenant.id, emails.unsubscribe]),
      suppressions: await queryCount(db, 'select count(*) from suppressions where tenant_id = $1 and email = $2', [tenant.id, emails.unsubscribe]),
      used: await queryCount(db, 'select count(*) from unsubscribe_tokens where id = $1 and used_at is not null', [tokenRow.id]),
    };
    const preferences = await fetch(`${baseUrl}/u/${tokenRow.token}`, { headers: { [TENANT_HEADER]: tenantSlug } });
    assert(preferences.status === 200 && (await preferences.text()).includes('marketing-preferences'), 'E4 GET preference page failed');
    const stateAfterGet = {
      consents: await queryCount(db, 'select count(*) from marketing_consents where tenant_id = $1 and email = $2', [tenant.id, emails.unsubscribe]),
      suppressions: await queryCount(db, 'select count(*) from suppressions where tenant_id = $1 and email = $2', [tenant.id, emails.unsubscribe]),
      used: await queryCount(db, 'select count(*) from unsubscribe_tokens where id = $1 and used_at is not null', [tokenRow.id]),
    };
    assert(JSON.stringify(stateBeforeGet) === JSON.stringify(stateAfterGet), 'E4 GET mutated preference state');
    const oneClick = (): Promise<Response> => fetch(`${baseUrl}/u/${tokenRow.token}`, {
      method: 'POST',
      headers: { [TENANT_HEADER]: tenantSlug, 'content-type': 'application/x-www-form-urlencoded' },
    });
    assert((await oneClick()).status === 200 && (await oneClick()).status === 200, 'E4 one-click POST must be idempotent');
    assert((await currentConsents(db, tenant.id, emails.unsubscribe)).at(-1)?.status === 'withdrawn', 'E4 withdrawal row missing');
    const unsubscribedCampaignId = await createCampaign(baseUrl, staffToken, definitionId, 'E4 unsubscribed');
    await scheduleAndTick(baseUrl, staffToken, tenant.id, unsubscribedCampaignId, db);
    assert((await campaignSends(db, tenant.id, unsubscribedCampaignId)).find((row) => row.email === emails.unsubscribe)?.skip_reason === 'unsubscribed', 'E4 campaign unsubscribe reason missing');
    const refused = z.object({ results: z.array(z.object({ status: z.string(), reason: z.string() })) }).parse((await request(
      baseUrl, '/api/m2m/marketing/messages', jsonPost(apiHeaders(apiKey), {
        to: emails.unsubscribe,
        consentDefinitionId: definitionId,
        subject: 'Must skip',
        bodyHtml: '<p>Skip</p>',
        data: {},
      }), 202,
    )).data);
    assert(refused.results[0]?.status === 'skipped' && refused.results[0]?.reason === 'unsubscribed', 'E4 API unsubscribe reason mismatch');
    const allToken = `all-${crypto.randomUUID().replaceAll('-', '')}`;
    await db.query(
      "insert into unsubscribe_tokens (id, tenant_id, token, email, member_id, campaign_send_id, scope, created_at) values ($1, $2, $3, $4, $5, null, 'all_marketing', now())",
      [`all-id-${crypto.randomUUID()}`, tenant.id, allToken, emails.unsubscribe, memberIdByEmail.get(emails.unsubscribe)],
    );
    const globalPost = (): Promise<Response> => fetch(`${baseUrl}/u/${allToken}`, {
      method: 'POST', headers: { [TENANT_HEADER]: tenantSlug, 'content-type': 'application/x-www-form-urlencoded' },
    });
    assert((await globalPost()).status === 200 && (await globalPost()).status === 200, 'E4 global one-click must be idempotent');
    assert(await queryCount(db, "select count(*) from suppressions where tenant_id = $1 and email = $2 and reason = 'unsubscribe_global'", [tenant.id, emails.unsubscribe]) === 1, 'E4 global suppression missing');
    steps += 1;
    console.log('  7. E4 GET safety, one-click idempotency, withdrawal/global suppression, and send refusal verified');

    const freshConfirmation = await grant(emails.confirmation, 'confirmation-regression');
    const freshPath = new URL(freshConfirmation).pathname;
    const beforeInterstitial = (await currentConsents(db, tenant.id, emails.confirmation)).length;
    const interstitial = await fetch(`${baseUrl}${freshPath}`, { headers: { [TENANT_HEADER]: tenantSlug } });
    assert(interstitial.status === 200 && (await interstitial.text()).includes('marketing-confirmation-prompt'), 'E4 confirmation GET must render interstitial');
    assert((await currentConsents(db, tenant.id, emails.confirmation)).length === beforeInterstitial, 'E4 confirmation GET mutated consent');
    const confirmed = await fetch(`${baseUrl}${freshPath}`, { method: 'POST', headers: { [TENANT_HEADER]: tenantSlug } });
    assert(confirmed.status === 200 && (await confirmed.text()).includes('marketing-confirmation-success'), 'E4 confirmation POST failed');
    assert((await currentConsents(db, tenant.id, emails.confirmation)).at(-1)?.status === 'confirmed', 'E4 confirmation POST did not append confirmed consent');
    steps += 1;
    console.log('  8. E4 DOI GET interstitial and POST confirmation regression verified');

    await verifyMarketingSignupBrowser(baseUrl, staffToken, definitionId);
    steps += 1;
    console.log('  9. Hosted signup and Studio consent visibility verified');

    await verifyMarkdownCampaignEditor(baseUrl, tenant.id, db);
    steps += 1;
    console.log('  10. campaign Markdown editor source and preview verified in the browser');

    return steps;
  } finally {
    await db.end().catch(() => undefined);
  }
};

const startedAt = Date.now();
const temporaryDirectories: string[] = [];
let server: ChildProcess | null = null;
let postgresStarted = false;

try {
  console.log('marketing-e2e: starting fresh verification Postgres...');
  await startPostgres();
  postgresStarted = true;
  await waitForPostgres();
  console.log('marketing-e2e: running migrations...');
  await migrate();
  const runtimeDir = mkdtempSync(join(tmpdir(), 'marketing-e2e-'));
  temporaryDirectories.push(runtimeDir);
  const webDistDir = join(runtimeDir, 'web');
  console.log('marketing-e2e: building the web SPA...');
  await buildWeb(webDistDir);
  const certificate = await generateCertificate(runtimeDir);
  const port = await ephemeralPort();
  console.log(`marketing-e2e: booting server on port ${port}...`);
  server = await bootServer({
    port,
    healthUrl: `http://localhost:${String(port)}/api/health`,
    env: {
      DATABASE_URL: verifyDatabaseUrl,
      APP_BASE_URL: `http://localhost:${String(port)}`,
      APP_BASE_DOMAIN: 'localhost',
      WEB_DIST_DIR: webDistDir,
      SIMULATED_PAYMENTS: 'true',
      AUTH_DEV_EXPOSE_MAGIC_LINKS: 'true',
      EMAIL_DISPATCH_INTERVAL_MS: '100',
      EMAIL_DISPATCH_RATE_PER_SECOND: '50',
      MARKETING_TICK_SECRET: tickSecret,
      SNS_TEST_CERT_PEM_BASE64: Buffer.from(certificate.certificate).toString('base64'),
    },
  });
  console.log('marketing-e2e: driving E1-E4...');
  const steps = await driveScenario(port, certificate.privateKey);
  console.log(`\nmarketing-e2e: PASS (${steps} steps, ${((Date.now() - startedAt) / 1000).toFixed(1)}s)`);
} catch (error) {
  const message = error instanceof MarketingE2eFailure ? error.message : error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(`\nmarketing-e2e: FAIL\n${message}`);
  process.exitCode = 1;
} finally {
  if (server !== null) await killServer(server);
  for (const directory of temporaryDirectories) rmSync(directory, { recursive: true, force: true });
  if (postgresStarted) await stopPostgres();
}
