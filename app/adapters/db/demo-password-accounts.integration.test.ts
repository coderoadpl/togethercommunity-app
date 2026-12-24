import { hashPassword } from 'better-auth/crypto';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SMOKE_TENANT_CREATOR_EMAIL } from '#core/domain/index.js';

import { countDemoPasswordAccountsOfProcess } from './demo-password-accounts.js';
import { createTestDatabase } from './test-database-name.js';

const { spawnSync } = process.getBuiltinModule('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = process.getBuiltinModule('node:fs');
const { tmpdir } = process.getBuiltinModule('node:os');
const { join } = process.getBuiltinModule('node:path');

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const tsxBin = join(process.cwd(), 'node_modules/.bin/tsx');
const APP_COMMAND = ['node', 'apps/server/src/entry.node.js'];
const FULL_SEED_DEMO_PASSWORD_ACCOUNTS = 4;

let databaseUrl: string;
let closeDatabase: () => Promise<void>;
let processDirectory: string;

const appProcess = (environment: readonly string[]): string => {
  writeFileSync(join(processDirectory, 'cmdline'), `${APP_COMMAND.join('\0')}\0`);
  writeFileSync(join(processDirectory, 'environ'), `${environment.join('\0')}\0`);
  return processDirectory;
};

const runSucceeds = (script: 'seed.ts' | 'reseed-acme.ts', overrides: Record<string, string> = {}): void => {
  const result = spawnSync(tsxBin, [`adapters/db/${script}`], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      BETTER_AUTH_SECRET: 'seed-integration-secret-at-least-32-characters',
      SEED_BASE_TIME: '2026-07-15T08:00:00.000Z',
      ...overrides,
    },
  });
  expect(result.status, result.stderr || result.stdout).toBe(0);
};

const rowsOf = async (table: 'account' | 'session'): Promise<number> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const result = await client.query<{ count: string }>(`SELECT COUNT(*) AS count FROM ${table}`);
    return Number(result.rows[0]?.count ?? 0);
  } finally {
    await client.end();
  }
};

const addSession = async (): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO session (id, expires_at, token, created_at, updated_at, user_id)
       SELECT 'session-smoke', NOW() + INTERVAL '1 day', 'session-smoke', NOW(), NOW(), u.id FROM "user" u WHERE u.email = $1`,
      [SMOKE_TENANT_CREATOR_EMAIL],
    );
  } finally {
    await client.end();
  }
};

const leaveDemoPasswordOnlyTo = async (email: string): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(
      `UPDATE account SET password = $1
       FROM "user" u WHERE u.id = account.user_id AND account.password IS NOT NULL AND u.email <> $2`,
      [await hashPassword('another-example-password'), email],
    );
  } finally {
    await client.end();
  }
};

beforeEach(async () => {
  const database = await createTestDatabase('together_demo_password_check', baseDatabaseUrl);
  databaseUrl = database.url;
  closeDatabase = database.close;
  processDirectory = mkdtempSync(join(tmpdir(), 'demo-password-check-'));
}, 180_000);

afterEach(async () => {
  rmSync(processDirectory, { recursive: true, force: true });
  await closeDatabase();
}, 180_000);

describe('the in-pod demo password check', () => {
  it('counts the seeded accounts on the demo password without removing a credential or a session', async () => {
    runSucceeds('seed.ts');
    await addSession();
    const before = { account: await rowsOf('account'), session: await rowsOf('session') };

    const answer = await countDemoPasswordAccountsOfProcess(appProcess(['NODE_ENV=production', `DATABASE_URL=${databaseUrl}`]));

    expect(answer.command).toEqual(APP_COMMAND);
    expect(answer.count).toBe(FULL_SEED_DEMO_PASSWORD_ACCOUNTS);
    expect({ account: await rowsOf('account'), session: await rowsOf('session') }).toEqual(before);
  }, 180_000);

  it('counts one when a single seeded account is left on the demo password', async () => {
    runSucceeds('seed.ts');
    await leaveDemoPasswordOnlyTo(SMOKE_TENANT_CREATOR_EMAIL);

    const answer = await countDemoPasswordAccountsOfProcess(appProcess([`DATABASE_URL=${databaseUrl}`]));

    expect(answer).toEqual({ command: APP_COMMAND, count: 1 });
  }, 180_000);

  it('counts zero after a smoke-tenant reseed on a publicly reachable deployment', async () => {
    runSucceeds('seed.ts');
    runSucceeds('reseed-acme.ts', {
      DEPLOYMENT_EXPOSURE: 'public',
      SMOKE_MEMBER_PASSWORD: 'configured-member-password',
      SMOKE_CREATOR_PASSWORD: 'configured-creator-password',
    });

    const answer = await countDemoPasswordAccountsOfProcess(appProcess([`DATABASE_URL=${databaseUrl}`]));

    expect(answer).toEqual({ command: APP_COMMAND, count: 0 });
  }, 180_000);

  it('reports a missing database setting of the app process without a count', async () => {
    expect(await countDemoPasswordAccountsOfProcess(appProcess(['NODE_ENV=production']))).toEqual({ command: APP_COMMAND, count: null });
  });
});
