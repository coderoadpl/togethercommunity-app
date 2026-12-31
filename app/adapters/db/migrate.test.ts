import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const { spawnSync } = process.getBuiltinModule('node:child_process');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = process.getBuiltinModule('node:fs');
const { tmpdir } = process.getBuiltinModule('node:os');
const { join } = process.getBuiltinModule('node:path');
const folder = mkdtempSync(join(tmpdir(), 'migration-output-'));
const preload = join(folder, 'preload.mjs');
const tag = '0000_probe';
const startLine = 'Migrating database 12ca17b49af2 (environment test)\n';

beforeAll(() => {
  mkdirSync(join(folder, 'drizzle', 'meta'), { recursive: true });
  writeFileSync(join(folder, 'drizzle', `${tag}.sql`), 'SELECT 42;');
  writeFileSync(join(folder, 'drizzle', 'meta', '_journal.json'), JSON.stringify({
    version: '7', dialect: 'postgresql',
    entries: [{ idx: 0, tag, when: 1, version: '7', breakpoints: true }],
  }));
  writeFileSync(preload, `
    import pg from ${JSON.stringify(import.meta.resolve('pg'))};
    import { MigrationRefusal } from ${JSON.stringify(new URL('./migration-runner.ts', import.meta.url).href)};
    const scenario = process.env.MIGRATION_TEST_SCENARIO;
    const driver = new pg.DatabaseError('invalid input syntax for type integer: "MARKER-1"', 0, 'error');
    Object.assign(driver, {
      code: scenario === 'constraint' ? '23505' : '22P02',
      detail: 'Key (email)=(MARKER-2) already exists.', where: 'MARKER-3',
      hint: 'MARKER-4', query: 'SELECT MARKER-5', parameters: ['MARKER-6'],
      schema: 'public', table: 'runner_probe', column: 'email', constraint: 'runner_probe_email_key',
    });
    const failures = {
      direct: driver, constraint: driver,
      nested: new Error('MARKER-7', { cause: new Error('MARKER-8', { cause: driver }) }),
      aggregate: new AggregateError([new Error('MARKER-9'), new Error('MARKER-10', { cause: driver })], 'MARKER-11'),
      ordinary: new TypeError('MARKER-12'), value: 'MARKER-13',
      nodeCode: Object.assign(new Error('MARKER-15'), { code: process.env.MIGRATION_TEST_CODE }),
      connection: driver, cleanupDuringMigration: driver,
      refusal: new MigrationRefusal('Migration preflight: session role differs from expectation', { cause: driver }),
    };
    pg.Client = class {
      on() {}
      async connect() { if (scenario === 'connection') throw failures[scenario]; }
      async end() {
        if (scenario === 'cleanup' || scenario === 'cleanupDuringMigration') {
          throw Object.assign(new Error('MARKER-16'), { code: 'ECONNRESET' });
        }
      }
      async query(text) {
        if (text === 'SELECT 42;' && scenario !== 'success' && scenario !== 'cleanup') throw failures[scenario];
        if (text.includes('current_setting')) return { rows: [{ lock_timeout: '0', statement_timeout: '0' }] };
        if (text.includes('as current')) return { rows: [{ current: true, legacy: false }] };
        if (text.includes('count(*)')) return { rows: [{ count: 1 }] };
        return { rows: [] };
      }
    };
  `);
});

afterAll(() => { rmSync(folder, { recursive: true, force: true }); });

const invoke = (scenario: string, additions: NodeJS.ProcessEnv = {}, cwd = folder) => spawnSync(process.execPath, [
  '--import', import.meta.resolve('tsx'), '--import', preload,
  join(import.meta.dirname, 'migrate.ts'),
], {
  cwd, encoding: 'utf8', timeout: 20_000,
  env: {
    PATH: process.env['PATH'], DATABASE_URL: 'postgres://example:example@127.0.0.1:48912/example',
    VERCEL_ENV: 'test', MIGRATION_TEST_SCENARIO: scenario, ...additions,
  },
});

const expectFailure = (scenario: string, expected: string): void => {
  const result = invoke(scenario);
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(1);
  expect(result.stdout).toBe(startLine);
  expect(result.stderr).toBe(expected + '\n');
  expect(result.stdout + result.stderr).not.toContain('MARKER-');
};

describe('migration entry point', () => {
  it.each(['direct', 'nested', 'aggregate'])('prints only the fixed fields for %s', (scenario) => {
    expectFailure(scenario, `migration=${tag} statement=1 class=DatabaseError sqlstate=22P02`);
  });

  it('prints only the fixed fields for a constraint error', () => {
    expectFailure('constraint', `migration=${tag} statement=1 class=DatabaseError sqlstate=23505 schema=public table=runner_probe column=email constraint=runner_probe_email_key`);
  });

  it('prints only the fixed fields for an ordinary error', () => {
    expectFailure('ordinary', `migration=${tag} statement=1 class=TypeError`);
  });

  it('prints only the fixed fields for a thrown value', () => {
    expectFailure('value', `migration=${tag} statement=1 class=UnknownError`);
  });

  it('prints only the fixed fields when cleanup fails during a migration', () => {
    expectFailure('cleanupDuringMigration', `migration=${tag} statement=1 class=DatabaseError sqlstate=22P02`);
  });

  it('preserves a refusal with a nested cause', () => {
    expectFailure('refusal', 'Migration preflight: session role differs from expectation');
  });

  it('prints only the fixed fields for a connection failure', () => {
    expectFailure('connection', 'class=DatabaseError sqlstate=22P02');
  });

  it('preserves the refusal output and exit status', () => {
    const result = invoke('success', { MIGRATION_EXPECT_PENDING: 'MARKER-14' });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe(startLine);
    expect(result.stderr).toBe('MIGRATION_EXPECT_PENDING must be a JSON array of tags and SHA-256 hashes\n');
    expect(result.stdout + result.stderr).not.toContain('MARKER-');
  });

  it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'ENOENT', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID'])('prints only the fixed fields for %s', (code) => {
    const result = invoke('nodeCode', { MIGRATION_TEST_CODE: code });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe(startLine);
    expect(result.stderr).toBe(`migration=${tag} statement=1 class=Error code=${code}\n`);
  });

  it('prints only the fixed fields for a missing migration file', () => {
    const root = join(folder, 'missing');
    mkdirSync(join(root, 'drizzle', 'meta'), { recursive: true });
    writeFileSync(join(root, 'drizzle', 'meta', '_journal.json'), JSON.stringify({ entries: [{ tag }] }));
    const result = invoke('success', {}, root);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe(startLine);
    expect(result.stderr).toBe('class=Error code=ENOENT\n');
  });

  it.each(['success', 'cleanup'])('preserves the release script output format for %s', (scenario) => {
    const result = invoke(scenario);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(startLine + 'Migrations applied (1 new)\n');
    expect(result.stderr).toBe('');
  });
});
