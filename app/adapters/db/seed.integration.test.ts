import pg from 'pg';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  ok,
  SMOKE_TENANT_COURSE_PRODUCT_ID,
  SMOKE_TENANT_CREATOR_EMAIL,
  SMOKE_TENANT_ID,
  SMOKE_TENANT_MEMBER_EMAIL,
} from '#core/domain/index.js';
import { verifyCheckoutPriceEvidence } from '#core/server/usecases/checkout-price-evidence.js';

import type { Db } from './client.js';
import { createProductPriceRepository } from './repositories.js';
import { seedMarkersPresent } from './seed-markers.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl =
  process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const { spawnSync } = process.getBuiltinModule('node:child_process');
const { join } = process.getBuiltinModule('node:path');
const tsxBin = join(process.cwd(), 'node_modules/.bin/tsx');
const DEMO_PASSWORD = 'demo-password-15';
const PREVIOUS_DEMO_PASSWORD = 'demo1234';
const passwordedCreators = (column: string): string =>
  `(${column} LIKE 'creator%@together.dev' OR ${column} = '${SMOKE_TENANT_CREATOR_EMAIL}')`;
let testDatabaseUrl: string;
let testDb: Db;
let closeTestDatabase: () => Promise<void>;

const runDatabaseScript = (script: 'seed.ts' | 'reseed.ts', useFixedBaseTime = true): void => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: testDatabaseUrl,
    BETTER_AUTH_SECRET: 'seed-integration-secret-at-least-32-characters',
  };
  if (useFixedBaseTime) {
    env['SEED_BASE_TIME'] = '2026-07-15T08:00:00.000Z';
  } else {
    delete env['SEED_BASE_TIME'];
  }
  const result = spawnSync(tsxBin, [`adapters/db/${script}`], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env,
  });
  expect(result.status, result.stderr || result.stdout).toBe(0);
};

const rowCounts = async (client: pg.Client): Promise<Record<string, number>> => {
  const tables = await client.query<{ table_name: string }>(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name`,
  );
  const counts: Record<string, number> = {};
  for (const { table_name: table } of tables.rows) {
    const result = await client.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM "${table.replaceAll('"', '""')}"`,
    );
    counts[table] = Number(result.rows[0]?.count ?? 0);
  }
  return counts;
};

let client: pg.Client;

const connectTestDatabase = async (templateName?: string): Promise<void> => {
  const testDatabase = await createTestDatabase('together_seed_integration_test', baseDatabaseUrl, templateName);
  testDatabaseUrl = testDatabase.url;
  testDb = testDatabase.db;
  closeTestDatabase = testDatabase.close;
  client = new pg.Client({ connectionString: testDatabaseUrl });
  await client.connect();
};

afterEach(async () => {
  await client.end();
  await closeTestDatabase();
}, 180_000);

describe('demo seed lifecycle', () => {
  beforeEach(async () => {
    await connectTestDatabase();
  }, 60_000);

  it('reports no seed markers on an empty migrated database', async () => {
    await expect(seedMarkersPresent(testDatabaseUrl)).resolves.toBe(false);
  }, 180_000);

  it('detects the smoke tenant marker', async () => {
    await client.query(
      `INSERT INTO tenants (id, slug, name, created_at)
       VALUES ($1, 'acme', 'Acme Courses', '2026-01-01T00:00:00.000Z')`,
      [SMOKE_TENANT_ID],
    );

    await expect(seedMarkersPresent(testDatabaseUrl)).resolves.toBe(true);
  }, 180_000);

  it('detects smoke user markers', async () => {
    await client.query(
      `INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
       VALUES ($1, 'Smoke Member', $2, true, NOW(), NOW())`,
      ['seed-marker-smoke-member', SMOKE_TENANT_MEMBER_EMAIL],
    );

    await expect(seedMarkersPresent(testDatabaseUrl)).resolves.toBe(true);
  }, 180_000);

  it('detects seed markers after the demo seed is applied', async () => {
    runDatabaseScript('seed.ts');

    await expect(seedMarkersPresent(testDatabaseUrl)).resolves.toBe(true);
  }, 180_000);

  it('seeds a fresh migrated database', async () => {
    runDatabaseScript('seed.ts');

    const tenants = await client.query<{ id: string; default_language: string }>(
      'SELECT id, default_language FROM tenants ORDER BY id',
    );
    const creators = await client.query<{ email: string }>(
      `SELECT email FROM "user" WHERE email LIKE 'creator%@together.dev' ORDER BY email`,
    );
    const creatorTimestamp = await client.query<{ created_at: string }>(
      `SELECT created_at::text FROM "user" WHERE email = 'creator@together.dev'`,
    );
    const accountTimestamp = await client.query<{ created_at: string }>(
      `SELECT a.created_at::text
       FROM account a
       JOIN "user" u ON u.id = a.user_id
       WHERE u.email = 'creator@together.dev'`,
    );

    expect(tenants.rows.map(({ id }) => id)).toEqual([
      'tenant-acme',
      'tenant-akademia',
      'tenant-studio',
    ]);
    expect(tenants.rows.map(({ default_language: language }) => language)).toEqual(['en', 'en', 'en']);
    const outbox = await client.query<{ language: string }>(
      `SELECT payload->>'language' AS language FROM email_outbox WHERE id = 'send-studio-transactional'`,
    );
    expect(outbox.rows).toEqual([{ language: 'en' }]);
    expect(creators.rows.map(({ email }) => email)).toEqual([
      'creator3@together.dev',
      'creator@together.dev',
    ]);
    expect(creatorTimestamp.rows[0]?.created_at).toBe('2026-07-15 08:00:00');
    expect(accountTimestamp.rows[0]?.created_at).toBe('2026-07-15 08:00:00');
  }, 180_000);

  it('seeds a public course, a publicly readable space and the tenant home space', async () => {
    runDatabaseScript('seed.ts');

    const publicCourses = await client.query<{ id: string }>(
      `SELECT id FROM courses WHERE publicly_visible ORDER BY id`,
    );
    const publicSpaces = await client.query<{ id: string }>(
      `SELECT id FROM spaces WHERE public_read_only ORDER BY id`,
    );
    const homeSpace = await client.query<{ default_home_space_id: string | null }>(
      `SELECT default_home_space_id FROM tenants WHERE id = 'tenant-studio'`,
    );

    expect(publicCourses.rows.map(({ id }) => id)).toEqual(['course-js']);
    expect(publicSpaces.rows.map(({ id }) => id)).toEqual(['space-studio-community']);
    expect(homeSpace.rows).toEqual([{ default_home_space_id: 'space-studio-community' }]);
  }, 180_000);

  it('dates seeded product prices no later than seed time so immediate checkouts pass price evidence', async () => {
    runDatabaseScript('seed.ts', false);
    const capturedAt = new Date().toISOString();

    const seededPrices = await client.query<{ id: string; created_at: string }>(
      'SELECT id, created_at FROM product_prices',
    );
    expect(seededPrices.rows.length).toBeGreaterThan(0);
    for (const row of seededPrices.rows) {
      expect(Date.parse(row.created_at), `${row.id} created_at=${row.created_at} > capturedAt=${capturedAt}`)
        .toBeLessThanOrEqual(Date.parse(capturedAt));
    }

    const prices = createProductPriceRepository(testDb);
    const evidence = await verifyCheckoutPriceEvidence(
      SMOKE_TENANT_ID,
      [{ productId: SMOKE_TENANT_COURSE_PRODUCT_ID, priceId: `price-${SMOKE_TENANT_COURSE_PRODUCT_ID}`, grossCents: 9900, quantity: 1 }],
      'PLN',
      prices,
      { acceptReplacedPrice: false, capturedAt },
    );
    expect(evidence).toEqual(ok(null));
  }, 180_000);
});

describe('demo seed rerun on a seeded database', () => {
  let seededTemplateName: string;
  let closeSeededTemplate: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    const template = await createTestDatabase('together_seed_fixture', baseDatabaseUrl);
    closeSeededTemplate = template.close;
    testDatabaseUrl = template.url;
    runDatabaseScript('seed.ts');
    seededTemplateName = await template.makeTemplate();
  }, 180_000);

  afterAll(async () => {
    await closeSeededTemplate?.();
  }, 180_000);

  beforeEach(async () => {
    await connectTestDatabase(seededTemplateName);
  }, 60_000);

  it('converges existing creator credentials without adding rows when repeated', async () => {
    const firstCounts = await rowCounts(client);
    const previousHash = await hashPassword(PREVIOUS_DEMO_PASSWORD);
    await client.query(
      `UPDATE account
       SET password = $1
       WHERE provider_id = 'credential'
         AND user_id IN (SELECT id FROM "user" WHERE ${passwordedCreators('email')})`,
      [previousHash],
    );

    runDatabaseScript('seed.ts');

    expect(await rowCounts(client)).toEqual(firstCounts);
    const credentials = await client.query<{ password: string }>(
      `SELECT a.password
       FROM account a
       JOIN "user" u ON u.id = a.user_id
       WHERE a.provider_id = 'credential' AND ${passwordedCreators('u.email')}
       ORDER BY u.email`,
    );
    expect(credentials.rows).toHaveLength(3);
    for (const { password } of credentials.rows) {
      await expect(
        verifyPassword({ hash: password, password: DEMO_PASSWORD }),
      ).resolves.toBe(true);
      await expect(
        verifyPassword({ hash: password, password: PREVIOUS_DEMO_PASSWORD }),
      ).resolves.toBe(false);
    }
  }, 180_000);

  it('keeps seeding idempotent when an existing creator has only a social account', async () => {
    const firstCounts = await rowCounts(client);
    await client.query(
      `UPDATE account
       SET account_id = 'google-creator', provider_id = 'google', password = NULL
       WHERE user_id = (SELECT id FROM "user" WHERE email = 'creator@together.dev')
         AND provider_id = 'credential'`,
    );

    runDatabaseScript('seed.ts');

    expect(await rowCounts(client)).toEqual(firstCounts);
    const socialAccount = await client.query<{ password: string | null; provider_id: string }>(
      `SELECT password, provider_id
       FROM account
       WHERE user_id = (SELECT id FROM "user" WHERE email = 'creator@together.dev')`,
    );
    expect(socialAccount.rows).toEqual([{ password: null, provider_id: 'google' }]);
  }, 180_000);

  it('restores the canonical demo state through reseed', async () => {
    await client.query(
      `INSERT INTO courses (id, tenant_id, name, description, created_at)
       VALUES ('AUDIT-course', 'tenant-studio', 'AUDIT course', '', NOW())`,
    );
    await client.query(
      `UPDATE courses
       SET module_order = '["module-js-projects","module-js-basics","module-js-dom"]'::jsonb
       WHERE id = 'course-js'`,
    );
    await client.query(
      `UPDATE member_course_progress
       SET completed_lesson_ids = '["lesson-js-project-1"]'::jsonb,
           last_viewed_lesson_id = 'lesson-js-project-1'
       WHERE id = 'progress-member-studio-active'`,
    );
    await client.query(
      `INSERT INTO tenants (id, slug, name, created_at)
       VALUES ('AUDIT-tenant', 'audit-tenant', 'AUDIT tenant', NOW()::text)`,
    );
    await client.query(
      `INSERT INTO scheduler_runs (
         id, kind, trigger, started_at, status, totals, created_at
       ) VALUES
         (
           'AUDIT-scheduler-run', 'marketing_tick', 'manual', NOW(), 'completed', '{}'::jsonb, NOW()
         ),
         (
           'AUDIT-shared-scheduler-run', 'marketing_tick', 'manual', NOW(), 'completed',
           '{}'::jsonb, NOW()
         ),
         (
           'AUDIT-tenantless-scheduler-run', 'outbox_dispatch', 'scheduled', NOW(), 'running',
           '{}'::jsonb, NOW()
         )`,
    );
    await client.query(
      `INSERT INTO scheduler_run_tenants (
         id, run_id, tenant_id, campaigns_touched, batch_size, sent, failed, skipped,
         budget_computed, budget_used, errors, created_at
       ) VALUES
         (
           'AUDIT-scheduler-run-tenant', 'AUDIT-scheduler-run', 'tenant-studio', 0, 0, 0, 0, 0,
           0, 0, '[]'::jsonb, NOW()
         ),
         (
           'AUDIT-shared-scheduler-run-demo-tenant', 'AUDIT-shared-scheduler-run',
           'tenant-studio', 0, 0, 0, 0, 0, 0, 0, '[]'::jsonb, NOW()
         ),
         (
           'AUDIT-shared-scheduler-run-non-demo-tenant', 'AUDIT-shared-scheduler-run',
           'AUDIT-tenant', 0, 0, 0, 0, 0, 0, 0, '[]'::jsonb, NOW()
         )`,
    );
    await client.query(
      `INSERT INTO email_events (
         id, tenant_id, mail_kind, ref_id, type, occurred_at, created_at
       ) VALUES (
         'AUDIT-email-event', 'tenant-studio', 'transactional', 'AUDIT-email', 'sent', NOW(), NOW()
       )`,
    );

    runDatabaseScript('reseed.ts');

    const auditCourse = await client.query(
      `SELECT id FROM courses WHERE id = 'AUDIT-course'`,
    );
    const course = await client.query<{ module_order: string[] }>(
      `SELECT module_order FROM courses WHERE id = 'course-js'`,
    );
    const progress = await client.query<{
      completed_lesson_ids: string[];
      last_viewed_lesson_id: string;
    }>(
      `SELECT completed_lesson_ids, last_viewed_lesson_id
       FROM member_course_progress
       WHERE id = 'progress-member-studio-active'`,
    );
    const staleSchedulerRun = await client.query(
      `SELECT id FROM scheduler_runs WHERE id = 'AUDIT-scheduler-run'`,
    );
    const tenantlessSchedulerRun = await client.query(
      `SELECT id FROM scheduler_runs WHERE id = 'AUDIT-tenantless-scheduler-run'`,
    );
    const sharedSchedulerRun = await client.query(
      `SELECT id FROM scheduler_runs WHERE id = 'AUDIT-shared-scheduler-run'`,
    );
    const sharedSchedulerRunTenants = await client.query<{ tenant_id: string }>(
      `SELECT tenant_id
       FROM scheduler_run_tenants
       WHERE run_id = 'AUDIT-shared-scheduler-run'
       ORDER BY tenant_id`,
    );
    const staleEmailEvent = await client.query(
      `SELECT id FROM email_events WHERE id = 'AUDIT-email-event'`,
    );

    expect(auditCourse.rowCount).toBe(0);
    expect(course.rows).toEqual([{ module_order: [] }]);
    expect(progress.rows).toEqual([
      {
        completed_lesson_ids: ['lesson-js-variables-1', 'lesson-js-variables-2'],
        last_viewed_lesson_id: 'lesson-js-functions-1',
      },
    ]);
    expect(staleSchedulerRun.rowCount).toBe(0);
    expect(tenantlessSchedulerRun.rowCount).toBe(0);
    expect(sharedSchedulerRun.rows).toEqual([{ id: 'AUDIT-shared-scheduler-run' }]);
    expect(sharedSchedulerRunTenants.rows).toEqual([{ tenant_id: 'AUDIT-tenant' }]);
    expect(staleEmailEvent.rowCount).toBe(0);
  }, 180_000);
});
