import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { databaseIdentityFingerprint } from '#adapters/crypto/database-fingerprint.js';

import { MigrationRefusal, migrationPreflightFromEnv, runMigrations } from './migration-runner.js';
import type { MigrationPreflightOptions } from './migration-runner.js';
import { uniqueTestDatabaseName } from './test-database-name.js';

const { createHash } = process.getBuiltinModule('node:crypto');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } = process.getBuiltinModule('node:fs');
const { tmpdir } = process.getBuiltinModule('node:os');
const { join } = process.getBuiltinModule('node:path');
const { spawnSync } = process.getBuiltinModule('node:child_process');
const adminUrl = process.env['DATABASE_URL'];
if (adminUrl === undefined) throw new Error('DATABASE_URL must name a disposable test database');
const folders: string[] = [];
const reader = uniqueTestDatabaseName('together_day2_p1_reader');
const readerPassword = crypto.randomUUID();
const first = { tag: '0000_probe', sql: 'CREATE TABLE runner_probe (id integer);' };
const second = { tag: '0001_row', sql: 'INSERT INTO runner_probe VALUES (1);' };
type Source = { tag: string; sql: string };
const hashOf = (sql: string): string => createHash('sha256').update(sql).digest('hex');
const expectation = (sources: readonly Source[]): { tag: string; hash: string }[] =>
  sources.map(({ tag, sql }) => ({ tag, hash: hashOf(sql) }));

const folderOf = (sources: readonly Source[]): string => {
  const folder = mkdtempSync(join(tmpdir(), 'migration-preflight-'));
  folders.push(folder);
  mkdirSync(join(folder, 'meta'));
  sources.forEach(({ tag, sql }) => { writeFileSync(join(folder, `${tag}.sql`), sql); });
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify({
    version: '7', dialect: 'postgresql',
    entries: sources.map(({ tag }, idx) => ({ idx, tag, when: idx + 1, version: '7', breakpoints: true })),
  }));
  return folder;
};

const withClient = async <T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { return await work(client); } finally { await client.end(); }
};

const withDatabase = async (work: (url: string) => Promise<void>): Promise<void> => {
  const name = uniqueTestDatabaseName('together_day2_p1_preflight');
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  await withClient(adminUrl, async (client) => { await client.query(`CREATE DATABASE ${pg.escapeIdentifier(name)}`); });
  try { await work(url.toString()); } finally {
    await withClient(adminUrl, async (client) => { await client.query(`DROP DATABASE ${pg.escapeIdentifier(name)} WITH (FORCE)`); });
  }
};

const snapshot = (url: string): Promise<unknown> => withClient(url, async (client) => {
  const schemas = (await client.query(`select nspname, nspowner::text, nspacl::text from pg_namespace
    where nspname not like 'pg_%' and nspname <> 'information_schema' order by nspname`)).rows;
  const relations = (await client.query(`select n.nspname, c.relname, c.relkind, c.relowner::text, c.relacl::text,
    a.attname, a.atttypid::text, a.attnotnull, pg_get_expr(d.adbin, d.adrelid) as default_value
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    left join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
    where n.nspname in ('public', 'drizzle') order by n.nspname, c.relname, a.attnum`)).rows;
  const constraints = (await client.query(`select n.nspname, c.relname, con.conname, pg_get_constraintdef(con.oid) as definition
    from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'drizzle') order by n.nspname, c.relname, con.conname`)).rows;
  const journals: Record<string, unknown> = {};
  for (const schema of ['public', 'drizzle']) {
    const table = `${schema}.__drizzle_migrations`;
    if ((await client.query('select to_regclass($1) as name', [table])).rows[0]?.['name'] != null) {
      journals[schema] = (await client.query(`select * from ${table} order by id`)).rows;
      journals[`${schema}_sequence`] = (await client.query(`select last_value, is_called from ${schema}.__drizzle_migrations_id_seq`)).rows;
    }
  }
  const data = (await client.query("select to_regclass('public.runner_probe') as name")).rows[0]?.['name'] == null
    ? [] : (await client.query('select * from runner_probe order by id')).rows;
  return { schemas, relations, constraints, journals, data };
});

const unchangedRefusal = async (url: string, work: () => Promise<unknown>, message: string): Promise<void> => {
  const before = await snapshot(url);
  await expect(work()).rejects.toThrow(message);
  expect(await snapshot(url)).toEqual(before);
};

beforeAll(async () => {
  await withClient(adminUrl, async (client) => {
    await client.query(`CREATE ROLE ${pg.escapeIdentifier(reader)} LOGIN PASSWORD ${pg.escapeLiteral(readerPassword)}`);
  });
});
afterAll(async () => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  await withClient(adminUrl, async (client) => { await client.query(`DROP ROLE ${pg.escapeIdentifier(reader)}`); });
});

describe('migration preflight', () => {
  it('distinguishes two databases on one server with the same user before any journal write', async () => {
    await withDatabase(async (left) => {
      await withDatabase(async (right) => {
        expect(new URL(left).username).toBe(new URL(right).username);
        expect(new URL(left).host).toBe(new URL(right).host);
        expect(databaseIdentityFingerprint(left)).not.toBe(databaseIdentityFingerprint(right));
        await unchangedRefusal(right, () => runMigrations({ connectionString: right, migrationsFolder: folderOf([first]),
          expectedDatabaseFingerprint: databaseIdentityFingerprint(left) ?? '' }), 'database fingerprint differs');
        await expect(runMigrations({ connectionString: left, migrationsFolder: folderOf([first]),
          expectedDatabaseFingerprint: databaseIdentityFingerprint(left) ?? '' })).resolves.toMatchObject({ applied: 1 });
      });
    });
  });

  it('checks the actual session role, not the login expectation', async () => {
    await withDatabase(async (url) => {
      await unchangedRefusal(url, () => runMigrations({ connectionString: url, migrationsFolder: folderOf([first]),
        expectedRole: 'another_role' }), 'session role differs');
    });
  });

  it('refuses insufficient role privileges before creating the journal', async () => {
    await withDatabase(async (url) => {
      const restricted = new URL(url);
      restricted.username = reader;
      restricted.password = readerPassword;
      await unchangedRefusal(url, () => runMigrations({ connectionString: restricted.toString(), migrationsFolder: folderOf([first]),
        expectedRole: reader }), 'lacks migration ownership or CREATE privileges');
    });
  });

  it('accepts a read-only role when a prepared journal has exactly zero pending migrations', async () => {
    await withDatabase(async (url) => {
      const migrationsFolder = folderOf([first]);
      await runMigrations({ connectionString: url, migrationsFolder });
      await withClient(url, async (client) => {
        await client.query(`GRANT USAGE ON SCHEMA public TO ${pg.escapeIdentifier(reader)}`);
        await client.query(`GRANT SELECT ON public.__drizzle_migrations TO ${pg.escapeIdentifier(reader)}`);
      });
      const restricted = new URL(url);
      restricted.username = reader;
      restricted.password = readerPassword;
      const before = await snapshot(url);
      await expect(runMigrations({ connectionString: restricted.toString(), migrationsFolder, expectedRole: reader, expectedPending: [] }))
        .resolves.toMatchObject({ applied: 0 });
      expect(await snapshot(url)).toEqual(before);
    });
  });

  it('refuses missing legacy journal ownership before attempting its fence', async () => {
    await withDatabase(async (url) => {
      await withClient(url, async (client) => {
        await client.query('CREATE SCHEMA drizzle');
        await client.query('CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)');
        await client.query(`GRANT USAGE ON SCHEMA drizzle TO ${pg.escapeIdentifier(reader)}`);
        await client.query(`GRANT SELECT ON drizzle.__drizzle_migrations TO ${pg.escapeIdentifier(reader)}`);
      });
      const restricted = new URL(url);
      restricted.username = reader;
      restricted.password = readerPassword;
      await unchangedRefusal(url, () => runMigrations({ connectionString: restricted.toString(), migrationsFolder: folderOf([]), expectedPending: [] }),
        'lacks legacy journal ownership');
    });
  });

  it.each([
    ['missing', expectation([first])],
    ['extra', expectation([first, second, { tag: '0002_extra', sql: 'SELECT 1;' }])],
    ['reordered', expectation([second, first])],
    ['different hash', [{ tag: first.tag, hash: '0'.repeat(64) }, ...expectation([second])]],
    ['explicitly empty', []],
  ] as const)('refuses a %s pending expectation without changing schema or journal', async (_reason, expectedPending) => {
    await withDatabase(async (url) => {
      await unchangedRefusal(url, () => runMigrations({ connectionString: url, migrationsFolder: folderOf([first, second]), expectedPending }),
        'ordered pending migration tags or hashes differ');
    });
  });

  it('accepts an exact ordered tag and content hash expectation', async () => {
    await withDatabase(async (url) => {
      await expect(runMigrations({ connectionString: url, migrationsFolder: folderOf([first, second]), expectedPending: expectation([first, second]) }))
        .resolves.toMatchObject({ applied: 2 });
    });
  });

  it('distinguishes absent expectations from zero pending on fresh and migrated databases', async () => {
    expect(migrationPreflightFromEnv({}).expectedPending).toBeUndefined();
    expect(migrationPreflightFromEnv({ MIGRATION_EXPECT_PENDING: '[]' }).expectedPending).toEqual([]);
    await withDatabase(async (url) => {
      const migrationsFolder = folderOf([first]);
      await expect(runMigrations({ connectionString: url, migrationsFolder })).resolves.toMatchObject({ applied: 1 });
      const before = await snapshot(url);
      await expect(runMigrations({ connectionString: url, migrationsFolder, expectedPending: [] })).resolves.toMatchObject({ applied: 0 });
      expect(await snapshot(url)).toEqual(before);
    });
    await withDatabase(async (url) => {
      await expect(runMigrations({ connectionString: url, migrationsFolder: folderOf([]), expectedPending: [] }))
        .resolves.toMatchObject({ applied: 0 });
    });
  });

  it.each(['MIGRATION_EXPECT_DATABASE_FINGERPRINT', 'MIGRATION_EXPECT_ROLE', 'MIGRATION_EXPECT_PENDING',
    'MIGRATION_LOCK_TIMEOUT_MS', 'MIGRATION_STATEMENT_TIMEOUT_MS'])('refuses an empty %s rather than disabling it', async (name) => {
    await withDatabase(async (url) => {
      const before = await snapshot(url);
      expect(() => migrationPreflightFromEnv({ [name]: '' })).toThrow(MigrationRefusal);
      expect(await snapshot(url)).toEqual(before);
    });
  });

  it.each([
    { lockTimeoutMs: 0 }, { statementTimeoutMs: 0 }, { lockTimeoutMs: -1 }, { statementTimeoutMs: 1.5 },
    { expectedRole: '' }, { expectedDatabaseFingerprint: '' },
  ])('refuses invalid direct options %j before connecting', async (options) => {
    await withDatabase(async (url) => {
      await unchangedRefusal(url, () => runMigrations({ connectionString: url, migrationsFolder: folderOf([first]), ...options }),
        options.expectedRole !== undefined || options.expectedDatabaseFingerprint !== undefined ? 'must not be empty' : 'positive whole number');
    });
  });

  it('reads a historical journal and refuses before copying rows or adding its fence', async () => {
    await withDatabase(async (url) => {
      await withClient(url, async (client) => {
        await client.query('CREATE SCHEMA drizzle');
        await client.query('CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)');
        await client.query('CREATE TABLE runner_probe (id integer)');
        await client.query('INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, 1)', [hashOf(first.sql)]);
      });
      await unchangedRefusal(url, () => runMigrations({ connectionString: url, migrationsFolder: folderOf([first, second]), expectedPending: [] }),
        'ordered pending migration tags or hashes differ');
      await expect(runMigrations({ connectionString: url, migrationsFolder: folderOf([first, second]), expectedPending: expectation([second]) }))
        .resolves.toEqual({ applied: 1, copiedJournalRows: 1, fencedLegacyJournal: true });
    });
  });

  it.each(['public', 'drizzle'])('refuses an unknown earlier row anywhere in the %s journal', async (schema) => {
    await withDatabase(async (url) => {
      await withClient(url, async (client) => {
        if (schema === 'drizzle') await client.query('CREATE SCHEMA drizzle');
        await client.query(`CREATE TABLE ${schema}.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`);
        await client.query(`INSERT INTO ${schema}.__drizzle_migrations (hash, created_at) VALUES ('unknown-earlier-row', 0), ($1, 1)`, [hashOf(first.sql)]);
      });
      await unchangedRefusal(url, () => runMigrations({ connectionString: url, migrationsFolder: folderOf([first]), expectedPending: [] }),
        'journal row unknown to this release');
    });
  });

  it('refuses divergent current and historical journals before adding a fence', async () => {
    await withDatabase(async (url) => {
      await withClient(url, async (client) => {
        await client.query('CREATE SCHEMA drizzle');
        for (const schema of ['public', 'drizzle']) {
          await client.query(`CREATE TABLE ${schema}.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`);
        }
        await client.query('INSERT INTO public.__drizzle_migrations (hash, created_at) VALUES ($1, 1)', [hashOf(first.sql)]);
        await client.query('INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, 2)', [hashOf(second.sql)]);
      });
      await unchangedRefusal(url, () => runMigrations({ connectionString: url, migrationsFolder: folderOf([first, second]), expectedPending: expectation([second]) }),
        'migration journals diverge');
    });
  });

  it('refuses an untracked schema without creating its missing journal', async () => {
    await withDatabase(async (url) => {
      await withClient(url, async (client) => { await client.query(first.sql); });
      await unchangedRefusal(url, () => runMigrations({ connectionString: url, migrationsFolder: folderOf([first]), statementTimeoutMs: 1000 }),
        'application tables exist without a migration journal');
    });
  });

  it('restores operator budgets after migration-local timeout assignments', async () => {
    await withDatabase(async (url) => {
      await runMigrations({ connectionString: url, migrationsFolder: folderOf([first]) });
      const changed = { tag: second.tag, sql: "SET LOCAL statement_timeout = '0';\n--> statement-breakpoint\nSELECT pg_sleep(5);" };
      await unchangedRefusal(url, () => runMigrations({ connectionString: url, migrationsFolder: folderOf([first, changed]), statementTimeoutMs: 300 }),
        'timeout budget exceeded');
    });
  });

  it.each(['unknown row', 'pending set'])('rechecks the %s before the second transaction writes or takes its advisory lock', async (change) => {
    await withDatabase(async (url) => {
      const migrationsFolder = folderOf([first, second]);
      await runMigrations({ connectionString: url, migrationsFolder: folderOf([first]) });
      const original = pg.Client.prototype.query;
      let begins = 0;
      let before: unknown;
      const query: unknown = original;
      if (typeof query !== 'function') throw new Error('Missing pg query');
      Reflect.set(pg.Client.prototype, 'query', function intercepted(this: pg.Client, ...args: unknown[]): unknown {
        if (args[0] === 'BEGIN ISOLATION LEVEL READ COMMITTED' && ++begins === 2) {
          return withClient(url, async (client) => {
            await client.query('INSERT INTO public.__drizzle_migrations (hash, created_at) VALUES ($1, $2)',
              change === 'unknown row' ? ['foreign-between-transactions', 0] : [hashOf(second.sql), 2]);
            before = await snapshot(url);
          }).then(() => Reflect.apply(query, this, args));
        }
        return Reflect.apply(query, this, args);
      });
      try {
        await expect(runMigrations({ connectionString: url, migrationsFolder, expectedPending: expectation([second]) }))
          .rejects.toThrow(change === 'unknown row' ? 'journal row unknown to this release' : 'ordered pending migration tags or hashes differ');
      } finally { Reflect.set(pg.Client.prototype, 'query', original); }
      expect(begins).toBe(2);
      expect(await snapshot(url)).toEqual(before);
    });
  });

  it.each(['lock', 'statement'])('rolls back the migration transaction when its %s budget expires', async (kind) => {
    await withDatabase(async (url) => {
      await runMigrations({ connectionString: url, migrationsFolder: folderOf([first]) });
      const pending = kind === 'lock' ? second : { tag: second.tag, sql: 'INSERT INTO runner_probe VALUES (1);\n--> statement-breakpoint\nSELECT pg_sleep(5);' };
      await withClient(url, async (holder) => {
        await holder.query('BEGIN');
        if (kind === 'lock') await holder.query('LOCK TABLE runner_probe IN SHARE MODE');
        try {
          const budget: MigrationPreflightOptions = kind === 'lock' ? { lockTimeoutMs: 300 } : { statementTimeoutMs: 300 };
          await unchangedRefusal(url, () => runMigrations({ connectionString: url, migrationsFolder: folderOf([first, pending]), ...budget }),
            'timeout budget exceeded');
        } finally { await holder.query('ROLLBACK'); }
      });
    });
  });

  it('applies the lock budget to the journal preparation transaction too', async () => {
    await withDatabase(async (url) => {
      await withClient(url, async (client) => {
        await client.query('CREATE SCHEMA drizzle');
        await client.query('CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)');
      });
      await withClient(url, async (holder) => {
        await holder.query('BEGIN');
        await holder.query('SELECT * FROM drizzle.__drizzle_migrations');
        try {
          await unchangedRefusal(url, () => runMigrations({ connectionString: url, migrationsFolder: folderOf([first]), lockTimeoutMs: 300 }),
            'timeout budget exceeded');
        } finally { await holder.query('ROLLBACK'); }
      });
    });
  });

  it('applies the statement budget while the first transaction waits for the run lock', async () => {
    await withDatabase(async (url) => {
      await withClient(url, async (holder) => {
        await holder.query('BEGIN');
        await holder.query("select pg_advisory_xact_lock(hashtextextended('together:migrations', 0))");
        try {
          await unchangedRefusal(url, () => runMigrations({ connectionString: url, migrationsFolder: folderOf([first]), statementTimeoutMs: 300 }),
            'timeout budget exceeded');
        } finally { await holder.query('ROLLBACK'); }
      });
    });
  });

  it('refuses mismatches before issuing any journal write, fence or explicit lock', async () => {
    await withDatabase(async (url) => {
      const statements: string[] = [];
      const original: unknown = pg.Client.prototype.query;
      if (typeof original !== 'function') throw new Error('Missing pg query');
      Reflect.set(pg.Client.prototype, 'query', function recorded(this: pg.Client, ...args: unknown[]): unknown {
        statements.push(String(args[0]));
        return Reflect.apply(original, this, args);
      });
      try {
        await expect(runMigrations({ connectionString: url, migrationsFolder: folderOf([first]), expectedPending: [] }))
          .rejects.toThrow('ordered pending migration tags or hashes differ');
      } finally { Reflect.set(pg.Client.prototype, 'query', original); }
      expect(statements.every((statement) => /^(?:select|BEGIN|ROLLBACK)/iu.test(statement.trim()))).toBe(true);
      expect(statements.join('\n')).not.toMatch(/pg_advisory|for update|lock table/iu);
    });
  });

  it('passes environment options through the actual migration CLI and prints only a clean refusal', async () => {
    await withDatabase(async (url) => {
      const before = await snapshot(url);
      const result = spawnSync(join(process.cwd(), 'node_modules/.bin/tsx'), ['adapters/db/migrate.ts'], {
        env: { ...process.env, DATABASE_URL: url, MIGRATION_EXPECT_PENDING: '[]' }, encoding: 'utf8',
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toBe('Migration preflight: ordered pending migration tags or hashes differ from expectation\n');
      expect(await snapshot(url)).toEqual(before);
    });
  });

  it('preserves the byte-identical default SQL sequence recorded from the previous runner', async () => {
    await withDatabase(async (url) => {
      const statements: unknown[][] = [];
      const original: unknown = pg.Client.prototype.query;
      if (typeof original !== 'function') throw new Error('Missing pg query');
      Reflect.set(pg.Client.prototype, 'query', function recorded(this: pg.Client, ...args: unknown[]): unknown {
        statements.push(args);
        return Reflect.apply(original, this, args);
      });
      try { await runMigrations({ connectionString: url, migrationsFolder: folderOf([first, second]) }); } finally { Reflect.set(pg.Client.prototype, 'query', original); }
      const baseline: unknown = JSON.parse(readFileSync('adapters/db/migration-default-statements.json', 'utf8'));
      expect(statements).toEqual(baseline);
    });
  });
});
