import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { databaseHostFingerprint, databaseIdentityFingerprint } from '#adapters/crypto/database-fingerprint.js';

import { createContentHash } from '../crypto/content-hash.js';

import { MigrationRefusal, migrationFailureDetails, migrationPreflightFromEnv, runMigrations } from './migration-runner.js';
import type { MigrationPreflightOptions } from './migration-runner.js';
import { uniqueTestDatabaseName } from './test-database-name.js';

const { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, symlinkSync } = process.getBuiltinModule('node:fs');
const { tmpdir } = process.getBuiltinModule('node:os');
const { join } = process.getBuiltinModule('node:path');
const { spawnSync } = process.getBuiltinModule('node:child_process');
const adminUrl = process.env['DATABASE_URL'];
if (adminUrl === undefined) throw new Error('DATABASE_URL must name a disposable test database');
const folders: string[] = [];
const reader = uniqueTestDatabaseName('together_migration_preflight_reader');
const readerPassword = crypto.randomUUID();
const first = { tag: '0000_probe', sql: 'CREATE TABLE runner_probe (id integer);' };
const second = { tag: '0001_row', sql: 'INSERT INTO runner_probe VALUES (1);' };
type Source = { tag: string; sql: string };
const hashOf = (sql: string): string => createContentHash().sha256(sql);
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
  const name = uniqueTestDatabaseName('together_migration_preflight_preflight');
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  await withClient(adminUrl, async (client) => { await client.query(`CREATE DATABASE ${pg.escapeIdentifier(name)}`); });
  try { await work(url.toString()); } finally {
    await withClient(adminUrl, async (client) => { await client.query(`DROP DATABASE ${pg.escapeIdentifier(name)} WITH (FORCE)`); });
  }
};

const snapshot = (url: string) => withClient(url, async (client) => {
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
  it.each(['lock_timeout', 'statement_timeout'])('keeps %s below the operator ceiling at chunk and journal boundaries', async (setting) => {
    for (const assigned of ['40ms', '800ms', '0', 'DEFAULT']) {
      await withDatabase(async (url) => {
        const expected = assigned === '40ms' ? '40ms' : '500ms';
        const check = `DO $$ BEGIN IF current_setting('${setting}') <> '${expected}' THEN RAISE EXCEPTION 'timeout ceiling changed'; END IF; END $$;`;
        const source = { tag: first.tag, sql: `SET LOCAL ${setting} = ${assigned === 'DEFAULT' ? 'DEFAULT' : `'${assigned}'`};\n--> statement-breakpoint\n${check}` };
        const original: unknown = pg.Client.prototype.query;
        if (typeof original !== 'function') throw new Error('Missing pg query');
        let journalChecked = false;
        Reflect.set(pg.Client.prototype, 'query', async function checked(this: pg.Client, ...args: unknown[]): Promise<unknown> {
          if (String(args[0]).startsWith('insert into public.__drizzle_migrations ("hash"')) {
            await Reflect.apply(original, this, [check]);
            journalChecked = true;
          }
          return Reflect.apply(original, this, args);
        });
        try {
          await expect(runMigrations({ connectionString: url, migrationsFolder: folderOf([source]),
            lockTimeoutMs: 500, statementTimeoutMs: 500 })).resolves.toMatchObject({ applied: 1 });
          expect(journalChecked).toBe(true);
        } finally { Reflect.set(pg.Client.prototype, 'query', original); }
      });
    }
  });

  it('refuses an unresolvable connection target without retaining its input or cause', async () => {
    const marker = 'unparseable-password-marker';
    const failure: unknown = await runMigrations({ connectionString: `postgres://user:${marker}@[invalid`,
      migrationsFolder: folderOf([]), expectedDatabaseFingerprint: 'expected' }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MigrationRefusal);
    expect(failure).toMatchObject({ message: 'Migration preflight: connection target cannot be resolved' });
    expect(failure).not.toHaveProperty('cause');
    expect(failure).not.toHaveProperty('input');
    expect(JSON.stringify(failure)).not.toContain(marker);
    expect(String(failure)).not.toContain(marker);
  });

  it('allows a role-only option to reach the driver with an unresolvable target', async () => {
    const original = pg.Client.prototype.connect;
    const failure = new Error('driver connection reached');
    Reflect.set(pg.Client.prototype, 'connect', async () => { throw failure; });
    try {
      await expect(runMigrations({ connectionString: 'postgres://operator@/example',
        migrationsFolder: folderOf([]), expectedRole: 'operator' })).rejects.toBe(failure);
    } finally { Reflect.set(pg.Client.prototype, 'connect', original); }
  });

  it('accepts host-in-query CLI targets without exposing passwords on success or refusal', async () => {
    await withDatabase(async (url) => {
      const marker = 'host-query-password-marker';
      await withClient(url, async (client) => {
        await client.query(`ALTER ROLE ${pg.escapeIdentifier(reader)} PASSWORD ${pg.escapeLiteral(marker)}`);
        await client.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${pg.escapeIdentifier(reader)}`);
      });
      const target = new URL(url);
      const queryUrl = `postgres://${reader}:${marker}@/${target.pathname.slice(1)}?host=${target.hostname}&port=${target.port}`;
      const root = mkdtempSync(join(tmpdir(), 'migration-cli-'));
      folders.push(root);
      symlinkSync(folderOf([]), join(root, 'drizzle'), 'dir');
      const invoke = (role: string) => spawnSync(join(process.cwd(), 'node_modules/.bin/tsx'),
        ['--tsconfig', join(process.cwd(), 'tsconfig.json'), join(process.cwd(), 'adapters/db/migrate.ts')], {
          cwd: root, env: { ...process.env, DATABASE_URL: queryUrl,
            MIGRATION_EXPECT_DATABASE_FINGERPRINT: databaseIdentityFingerprint(queryUrl) ?? '', MIGRATION_EXPECT_ROLE: role }, encoding: 'utf8',
        });
      try {
        const success = invoke(reader);
        expect(success.stdout + success.stderr).not.toContain(marker);
        expect(success.stderr).toBe('');
        expect(success.status).toBe(0);
        const refused = invoke('different_role');
        expect(refused.stdout + refused.stderr).not.toContain(marker);
        expect(refused.stderr).toBe('Migration preflight: session role differs from expectation\n');
        expect(refused.status).toBe(1);
      } finally {
        await withClient(url, async (client) => { await client.query(`ALTER ROLE ${pg.escapeIdentifier(reader)} PASSWORD ${pg.escapeLiteral(readerPassword)}`); });
      }
    });
  });

  it('keeps identity-only lock-wait statements and refusal identical to the default path', async () => {
    await withDatabase(async (url) => {
      await withClient(url, async (holder) => {
        await holder.query('BEGIN');
        await holder.query("select pg_advisory_xact_lock(hashtextextended('together:migrations', 0))");
        const observations: unknown[][][] = [];
        const messages: string[] = [];
        try {
          for (const options of [{}, { expectedDatabaseFingerprint: databaseIdentityFingerprint(url) ?? '' },
            { expectedRole: new URL(url).username }, { expectedPending: [] }]) {
            const statements: unknown[][] = [];
            const original: unknown = pg.Client.prototype.query;
            if (typeof original !== 'function') throw new Error('Missing pg query');
            Reflect.set(pg.Client.prototype, 'query', function recorded(this: pg.Client, ...args: unknown[]): unknown {
              if (String(args[0]).includes("set_config('lock_timeout'")) statements.push(args);
              return Reflect.apply(original, this, args);
            });
            try {
              await runMigrations({ connectionString: url, migrationsFolder: folderOf([]), lockWaitMs: 100, ...options });
              throw new Error('Expected lock refusal');
            } catch (error) {
              if (!(error instanceof MigrationRefusal)) throw error;
              messages.push(error.message);
            } finally { Reflect.set(pg.Client.prototype, 'query', original); }
            observations.push(statements);
          }
        } finally { await holder.query('ROLLBACK'); }
        for (const observed of observations.slice(1)) expect(observed).toEqual(observations[0]);
        for (const message of messages.slice(1)) expect(message).toBe(messages[0]);
        expect(messages[0]).toContain('Another migration run held the migration lock');
      });
    });
  });

  it.each([50, 100, 200])('maps a lock budget of %i ms only when it is below the run-lock wait', async (lockTimeoutMs) => {
    await withDatabase(async (url) => {
      await withClient(url, async (holder) => {
        await holder.query('BEGIN');
        await holder.query("select pg_advisory_xact_lock(hashtextextended('together:migrations', 0))");
        const target = new URL(url);
        target.searchParams.set('options', '-c statement_timeout=80ms');
        try {
          await expect(runMigrations({ connectionString: target.toString(), migrationsFolder: folderOf([]), lockWaitMs: 100, lockTimeoutMs }))
            .rejects.toThrow(lockTimeoutMs < 100 ? 'timeout budget exceeded' : 'Another migration run held the migration lock');
        } finally { await holder.query('ROLLBACK'); }
      });
    });
  });

  it('lets the run-lock holder fence after another session completed its initial preflight reads', async () => {
    await withDatabase(async (url) => {
      await withClient(url, async (holder) => {
        await holder.query('CREATE SCHEMA drizzle');
        await holder.query('CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)');
        await holder.query('BEGIN');
        await holder.query("SET LOCAL lock_timeout = '300ms'");
        await holder.query("select pg_advisory_xact_lock(hashtextextended('together:migrations', 0))");
        const original: unknown = pg.Client.prototype.query;
        if (typeof original !== 'function') throw new Error('Missing pg query');
        let fenced = false;
        Reflect.set(pg.Client.prototype, 'query', async function coordinated(this: pg.Client, ...args: unknown[]): Promise<unknown> {
          if (!fenced && String(args[0]).startsWith('select pg_advisory_xact_lock')) {
            fenced = true;
            await holder.query('ALTER TABLE drizzle.__drizzle_migrations ADD CONSTRAINT migration_journal_moved_to_public CHECK (false) NOT VALID');
            await holder.query('COMMIT');
          }
          return Reflect.apply(original, this, args);
        });
        try {
          await expect(runMigrations({ connectionString: url, migrationsFolder: folderOf([]), expectedPending: [], lockWaitMs: 1000 }))
            .resolves.toMatchObject({ applied: 0 });
          expect(fenced).toBe(true);
        } finally {
          Reflect.set(pg.Client.prototype, 'query', original);
          await holder.query('ROLLBACK');
        }
      });
    });
  });

  it('refuses an older writer committed during the fence wait without preparing the journal', async () => {
    await withDatabase(async (url) => {
      await withClient(url, async (writer) => {
        await writer.query('CREATE SCHEMA drizzle');
        await writer.query('CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)');
        await writer.query('CREATE TABLE runner_probe (id integer)');
        await writer.query('INSERT INTO drizzle.__drizzle_migrations (id, hash, created_at) VALUES (1, $1, 1)', [hashOf(first.sql)]);
        const before = await snapshot(url);
        await writer.query('BEGIN');
        await writer.query('LOCK TABLE drizzle.__drizzle_migrations IN ROW EXCLUSIVE MODE');
        const original: unknown = pg.Client.prototype.query;
        if (typeof original !== 'function') throw new Error('Missing pg query');
        let released = false;
        Reflect.set(pg.Client.prototype, 'query', async function coordinated(this: pg.Client, ...args: unknown[]): Promise<unknown> {
          if (!released && /^(?:ALTER TABLE|LOCK TABLE) drizzle\.__drizzle_migrations/u.test(String(args[0]))) {
            released = true;
            const waiting: unknown = Reflect.apply(original, this, args);
            await writer.query('INSERT INTO drizzle.__drizzle_migrations (id, hash, created_at) VALUES (2, $1, 2)', [hashOf(second.sql)]);
            before.journals['drizzle'] = (await writer.query('select * from drizzle.__drizzle_migrations order by id')).rows;
            await writer.query('COMMIT');
            return waiting;
          }
          return Reflect.apply(original, this, args);
        });
        try {
          await expect(runMigrations({ connectionString: url, migrationsFolder: folderOf([first, second]), expectedPending: expectation([second]) }))
            .rejects.toThrow('legacy journal changed after preflight');
        } finally {
          Reflect.set(pg.Client.prototype, 'query', original);
          await writer.query('ROLLBACK');
        }
        expect(released).toBe(true);
        expect(await snapshot(url)).toEqual(before);
      });
    });
  });

  it.each(['INSERT', 'sequence USAGE or UPDATE'])('refuses an owner with revoked journal %s before any write', async (privilege) => {
    await withDatabase(async (url) => {
      await runMigrations({ connectionString: url, migrationsFolder: folderOf([first]) });
      await withClient(url, async (client) => {
        for (const table of ['runner_probe', '__drizzle_migrations']) await client.query(`ALTER TABLE public.${table} OWNER TO ${pg.escapeIdentifier(reader)}`);
        await client.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${pg.escapeIdentifier(reader)}`);
        await client.query(`GRANT CREATE ON DATABASE ${pg.escapeIdentifier(new URL(url).pathname.slice(1))} TO ${pg.escapeIdentifier(reader)}`);
        await client.query(privilege === 'INSERT'
          ? `REVOKE INSERT ON public.__drizzle_migrations FROM ${pg.escapeIdentifier(reader)}`
          : `REVOKE USAGE, UPDATE ON SEQUENCE public.__drizzle_migrations_id_seq FROM ${pg.escapeIdentifier(reader)}`);
      });
      const restricted = new URL(url);
      restricted.username = reader;
      restricted.password = readerPassword;
      await unchangedRefusal(url, () => runMigrations({ connectionString: restricted.toString(), migrationsFolder: folderOf([first, second]), expectedPending: expectation([second]) }),
        privilege === 'INSERT' ? 'journal INSERT' : 'sequence');
    });
  });

  it('accepts journal sequence UPDATE without USAGE for pending migrations', async () => {
    await withDatabase(async (url) => {
      await runMigrations({ connectionString: url, migrationsFolder: folderOf([first]) });
      await withClient(url, async (client) => {
        for (const table of ['runner_probe', '__drizzle_migrations']) await client.query(`ALTER TABLE public.${table} OWNER TO ${pg.escapeIdentifier(reader)}`);
        await client.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${pg.escapeIdentifier(reader)}`);
        await client.query(`GRANT CREATE ON DATABASE ${pg.escapeIdentifier(new URL(url).pathname.slice(1))} TO ${pg.escapeIdentifier(reader)}`);
        await client.query(`REVOKE USAGE ON SEQUENCE public.__drizzle_migrations_id_seq FROM ${pg.escapeIdentifier(reader)}`);
      });
      const restricted = new URL(url);
      restricted.username = reader;
      restricted.password = readerPassword;
      await withClient(restricted.toString(), async (client) => {
        expect((await client.query("select has_sequence_privilege('public.__drizzle_migrations_id_seq', 'USAGE') as usage, has_sequence_privilege('public.__drizzle_migrations_id_seq', 'UPDATE') as update")).rows)
          .toEqual([{ usage: false, update: true }]);
      });
      await expect(runMigrations({ connectionString: restricted.toString(), migrationsFolder: folderOf([first, second]), expectedPending: expectation([second]) }))
        .resolves.toMatchObject({ applied: 1 });
      await withClient(url, async (client) => {
        expect((await client.query('select id from public.__drizzle_migrations order by id')).rows).toEqual([{ id: 1 }, { id: 2 }]);
      });
    });
  });

  it('checks ownership and schema privileges in a role-owned pgX schema', async () => {
    await withDatabase(async (url) => {
      await withClient(url, async (client) => {
        await client.query(`CREATE SCHEMA "pgX" AUTHORIZATION ${pg.escapeIdentifier(reader)}`);
        await client.query('CREATE TABLE "pgX".foreign_probe (id integer)');
        await client.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${pg.escapeIdentifier(reader)}`);
        await client.query(`GRANT CREATE ON DATABASE ${pg.escapeIdentifier(new URL(url).pathname.slice(1))} TO ${pg.escapeIdentifier(reader)}`);
      });
      const restricted = new URL(url);
      restricted.username = reader;
      restricted.password = readerPassword;
      const run = () => runMigrations({ connectionString: restricted.toString(), migrationsFolder: folderOf([first]), expectedRole: reader });
      await unchangedRefusal(url, run, 'lacks migration ownership');
      await withClient(url, async (client) => {
        await client.query(`ALTER TABLE "pgX".foreign_probe OWNER TO ${pg.escapeIdentifier(reader)}`);
        await client.query(`REVOKE CREATE ON SCHEMA "pgX" FROM ${pg.escapeIdentifier(reader)}`);
      });
      await unchangedRefusal(url, run, 'schema USAGE');
      await withClient(url, async (client) => {
        await client.query(`GRANT CREATE ON SCHEMA "pgX" TO ${pg.escapeIdentifier(reader)}`);
      });
      await expect(run()).resolves.toMatchObject({ applied: 1 });
    });
  });

  it('preserves the original migration cancellation with identity-only options', async () => {
    await withDatabase(async (url) => {
      const failure: unknown = await runMigrations({ connectionString: url,
        migrationsFolder: folderOf([{ tag: first.tag, sql: "DO $$ BEGIN RAISE EXCEPTION USING ERRCODE = '57014', MESSAGE = 'migration cancellation probe'; END $$;" }]),
        expectedDatabaseFingerprint: databaseIdentityFingerprint(url) ?? '' }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(pg.DatabaseError);
      expect(failure).not.toBeInstanceOf(MigrationRefusal);
      expect(failure).toMatchObject({ code: '57014', message: 'migration cancellation probe' });
    });
  });

  it('preserves safe PostgreSQL diagnostics and the original budget cause', async () => {
    await withDatabase(async (url) => {
      const failure: unknown = await runMigrations({ connectionString: url,
        migrationsFolder: folderOf([{ tag: first.tag, sql: 'SELECT pg_sleep(1);' }]), statementTimeoutMs: 50 }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(MigrationRefusal);
      expect(failure).toMatchObject({ cause: { code: '57014' } });
      expect(failure).toMatchObject({ message: 'Migration preflight: timeout budget exceeded; this transaction was rolled back '
        + '(migration=0000_probe statement=1 class=DatabaseError sqlstate=57014)' });
    });
  });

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
      expect(statements.every((statement) => /^(?:select|BEGIN|ROLLBACK|SAVEPOINT|RELEASE)/iu.test(statement.trim()))).toBe(true);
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

  it('uses the recorded default SQL sequence', async () => {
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

describe('migration lock waits', () => {
  const invoke = (url: string, sources: readonly Source[], additions: NodeJS.ProcessEnv = {}) => {
    const root = mkdtempSync(join(tmpdir(), 'migration-lock-cli-'));
    folders.push(root);
    symlinkSync(folderOf(sources), join(root, 'drizzle'), 'dir');
    return spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), join(process.cwd(), 'adapters/db/migrate.ts')], {
      cwd: root, encoding: 'utf8', timeout: 30_000,
      env: { PATH: process.env['PATH'], DATABASE_URL: url, APP_ENV: 'test', ...additions },
    });
  };

  it('lets the advisory lock wait longer than the instruction limit', async () => {
    await withDatabase(async (url) => {
      await runMigrations({ connectionString: url, migrationsFolder: folderOf([first]) });
      await withClient(url, async (holder) => {
        await holder.query('BEGIN');
        await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('together:migrations', 0))");
        const result = runMigrations({ connectionString: url, migrationsFolder: folderOf([first, second]) })
          .catch((error: unknown) => error);
        try { await holder.query('SELECT pg_sleep(12)'); }
        finally { await holder.query('ROLLBACK'); }
        expect(await result).toMatchObject({ applied: 1 });
      });
    });
  });

  it('preserves a frozen failure and its migration context', async () => {
    await withDatabase(async (url) => {
      const failure = Object.freeze(new Error('MARKER-1'));
      const original: unknown = pg.Client.prototype.query;
      if (typeof original !== 'function') throw new Error('Missing pg query');
      Reflect.set(pg.Client.prototype, 'query', async function checked(this: pg.Client, ...args: unknown[]): Promise<unknown> {
        if (args[0] === 'SELECT 99;') throw failure;
        return Reflect.apply(original, this, args);
      });
      try {
        await expect(runMigrations({ connectionString: url,
          migrationsFolder: folderOf([first, { tag: '0001_failure', sql: 'SELECT 99;' }]),
        })).rejects.toBe(failure);
        expect(migrationFailureDetails(failure)).toEqual({ cause: failure, context: { migrationTag: '0001_failure', statement: 1 } });
      } finally { Reflect.set(pg.Client.prototype, 'query', original); }
    });
  });

  it('keeps the advisory refusal at the configured wait', async () => {
    await withDatabase(async (url) => {
      await withClient(url, async (holder) => {
        await holder.query('BEGIN');
        await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('together:migrations', 0))");
        try {
          await expect(runMigrations({ connectionString: url, migrationsFolder: folderOf([first]), lockWaitMs: 150 }))
            .rejects.toThrow('Another migration run held the migration lock for more than 150 ms; nothing was applied. Run one migrator at a time.');
        } finally { await holder.query('ROLLBACK'); }
      });
    });
  });

  it.each([
    { name: 'unique constraint', sql: "INSERT INTO failure_probe VALUES (2, 'MARKER-2', '1');", deferred: false,
      fields: 'statement=1 class=DatabaseError sqlstate=23505 schema=public table=failure_probe constraint=failure_probe_email_key' },
    { name: 'not-null constraint', sql: "INSERT INTO failure_probe VALUES (2, NULL, '1');", deferred: false,
      fields: 'statement=1 class=DatabaseError sqlstate=23502 schema=public table=failure_probe column=email' },
    { name: 'conversion', sql: 'SELECT input::integer FROM failure_probe;', deferred: false,
      fields: 'statement=1 class=DatabaseError sqlstate=22P02' },
    { name: 'syntax', sql: "INSERT INTO failure_probe VALUES (2, 'second', '1');--> statement-breakpointSELEC 2;", deferred: false,
      fields: 'statement=2 class=DatabaseError sqlstate=42601 position=1' },
    { name: 'deferred constraint', sql: "INSERT INTO failure_probe VALUES (2, 'MARKER-2', '1');", deferred: true,
      fields: 'phase=commit class=DatabaseError sqlstate=23505 schema=public table=failure_probe constraint=failure_probe_email_key' },
  ])('prints only the fixed fields for a real $name failure', async ({ sql, fields, deferred }) => {
    await withDatabase(async (url) => {
      const setup = { tag: '0000_probe', sql: 'CREATE TABLE failure_probe (id integer PRIMARY KEY, '
        + `email text NOT NULL CONSTRAINT failure_probe_email_key UNIQUE${deferred ? ' DEFERRABLE INITIALLY DEFERRED' : ''}, input text);`
        + "--> statement-breakpointINSERT INTO failure_probe VALUES (1, 'MARKER-2', 'MARKER-1');" };
      await runMigrations({ connectionString: url, migrationsFolder: folderOf([setup]) });
      const result = invoke(url, [setup, { tag: '0001_failure', sql }]);
      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      expect(result.status).toBe(1);
      expect(result.stdout).toBe(`Migrating database ${databaseHostFingerprint(url)} (environment test)\n`);
      expect(result.stderr).toBe(`migration=0001_failure ${fields}\n`);
      expect(result.stdout + result.stderr).not.toContain('MARKER-');
      await withClient(url, async (client) => {
        expect((await client.query('SELECT id FROM failure_probe ORDER BY id')).rows).toEqual([{ id: 1 }]);
        expect((await client.query('SELECT * FROM public.__drizzle_migrations')).rows).toHaveLength(1);
      });
    });
  });

  it.each([
    { earlierStatement: false, explicitBudget: false }, { earlierStatement: true, explicitBudget: false },
    { earlierStatement: false, explicitBudget: true }, { earlierStatement: true, explicitBudget: true },
  ])('prints only the fixed fields and keeps the transaction unchanged (earlier statement: $earlierStatement, explicit budget: $explicitBudget)', async ({ earlierStatement, explicitBudget }) => {
    await withDatabase(async (url) => {
      await runMigrations({ connectionString: url, migrationsFolder: folderOf([first]) });
      const before = await snapshot(url);
      const alter = {
        tag: '0001_alter',
        sql: (earlierStatement ? 'INSERT INTO runner_probe VALUES (42);\n--> statement-breakpoint\n' : '')
          + 'ALTER TABLE runner_probe ADD COLUMN marker_column integer;',
      };
      await withClient(url, async (holder) => {
        await holder.query('BEGIN');
        await holder.query('LOCK TABLE runner_probe IN ACCESS SHARE MODE');
        try {
          const result = invoke(url, [first, alter], explicitBudget ? { MIGRATION_LOCK_TIMEOUT_MS: '150' } : {});
          expect(result.error).toBeUndefined();
          expect(result.status).toBe(1);
          const fields = `migration=0001_alter statement=${earlierStatement ? '2' : '1'} class=DatabaseError sqlstate=55P03`;
          expect(result.stderr).toBe(explicitBudget
            ? `Migration preflight: timeout budget exceeded; this transaction was rolled back (${fields})\n`
            : `${fields}\n`);
          expect(result.stdout + result.stderr).not.toContain('ALTER TABLE');
          expect(result.stdout + result.stderr).not.toContain('marker_column');
          expect(result.stdout).not.toContain('Migrations applied');
          expect(await snapshot(url)).toEqual(before);
        } finally { await holder.query('ROLLBACK'); }
      });
      const result = invoke(url, [first, alter]);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      expect(result.stdout).toContain('Migrations applied (1 new)\n');
      await withClient(url, async (client) => {
        expect((await client.query('SELECT marker_column FROM runner_probe')).rows).toHaveLength(earlierStatement ? 1 : 0);
        expect((await client.query('SELECT * FROM public.__drizzle_migrations')).rows).toHaveLength(2);
      });
    });
  });

  it('prints only the fixed fields when an explicit budget expires at commit', async () => {
    await withDatabase(async (url) => {
      const setup = { tag: first.tag, sql: first.sql
        + '--> statement-breakpointCREATE TABLE commit_probe (id integer PRIMARY KEY);'
        + '--> statement-breakpointINSERT INTO commit_probe VALUES (1);'
        + '--> statement-breakpointCREATE FUNCTION delay_probe() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM id FROM commit_probe WHERE id = 1 FOR UPDATE; RETURN NEW; END $$;'
        + '--> statement-breakpointCREATE CONSTRAINT TRIGGER delay_probe AFTER INSERT ON runner_probe DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION delay_probe();' };
      await runMigrations({ connectionString: url, migrationsFolder: folderOf([setup]) });
      const before = await snapshot(url);
      await withClient(url, async (holder) => {
        await holder.query('BEGIN');
        await holder.query('SELECT id FROM commit_probe WHERE id = 1 FOR UPDATE');
        try {
          const result = invoke(url, [setup, second], { MIGRATION_LOCK_TIMEOUT_MS: '150' });
          expect(result.error).toBeUndefined();
          expect(result.signal).toBeNull();
          expect(result.status).toBe(1);
          expect(result.stdout).toBe(`Migrating database ${databaseHostFingerprint(url)} (environment test)\n`);
          expect(result.stderr).toBe('Migration preflight: timeout budget exceeded; this transaction was rolled back '
            + '(migration=0001_row phase=commit class=DatabaseError sqlstate=55P03)\n');
          expect(await snapshot(url)).toEqual({ ...before,
            journals: { ...before.journals, public_sequence: [{ last_value: '2', is_called: true }] } });
        } finally { await holder.query('ROLLBACK'); }
      });
    });
  });

  it('accepts a newer journal when no migration options are supplied', async () => {
    await withDatabase(async (url) => {
      await runMigrations({ connectionString: url, migrationsFolder: folderOf([first, second]) });
      const before = await snapshot(url);
      const result = invoke(url, [first]);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      expect(result.stdout).toContain('Migrations applied (0 new)\n');
      await expect(runMigrations({ connectionString: url, migrationsFolder: folderOf([first]), expectedPending: [] }))
        .rejects.toThrow('journal row unknown to this release');
      expect(await snapshot(url)).toEqual(before);
    });
  });

  it.each([
    { name: 'journal', lock: 'LOCK TABLE public.__drizzle_migrations IN ACCESS EXCLUSIVE MODE' },
    { name: 'schema', lock: 'LOCK TABLE runner_probe IN ACCESS SHARE MODE' },
  ])('bounds the default $name wait', async ({ lock }) => {
    await withDatabase(async (url) => {
      await runMigrations({ connectionString: url, migrationsFolder: folderOf([first]) });
      const before = await snapshot(url);
      await withClient(url, async (holder) => {
        await holder.query('BEGIN');
        await holder.query(lock);
        try {
          const started = performance.now();
          const failure: unknown = await runMigrations({ connectionString: url,
            migrationsFolder: folderOf([first, { tag: '0001_alter', sql: 'ALTER TABLE runner_probe ADD COLUMN extra integer;' }]),
          }).catch((error: unknown) => error);
          expect(performance.now() - started).toBeGreaterThanOrEqual(4500);
          expect(performance.now() - started).toBeLessThan(15_000);
          expect(failure).toBeInstanceOf(pg.DatabaseError);
          expect(failure).toMatchObject({ code: '55P03' });
        } finally { await holder.query('ROLLBACK'); }
      });
      expect(await snapshot(url)).toEqual(before);
    });
  });

  it.each([
    { name: 'default', lockTimeoutMs: undefined, sessionTimeout: '0', expected: 5000 },
    { name: 'explicit shorter', lockTimeoutMs: 200, sessionTimeout: '0', expected: 200 },
    { name: 'explicit longer', lockTimeoutMs: 6000, sessionTimeout: '0', expected: 6000 },
    { name: 'shorter session default', lockTimeoutMs: undefined, sessionTimeout: '100ms', expected: 100 },
    { name: 'shorter session explicit', lockTimeoutMs: 6000, sessionTimeout: '100ms', expected: 100 },
  ])('uses the $name limit without changing another session', async ({ lockTimeoutMs, sessionTimeout, expected }) => {
    await withDatabase(async (url) => {
      const target = new URL(url);
      target.searchParams.set('options', `-c lock_timeout=${sessionTimeout}`);
      const sources = [first, {
        tag: '0001_setting',
        sql: "INSERT INTO runner_probe VALUES ((extract(epoch from current_setting('lock_timeout')::interval) * 1000)::int);",
      }];
      const additions: NodeJS.ProcessEnv = lockTimeoutMs === undefined ? {} : { MIGRATION_LOCK_TIMEOUT_MS: String(lockTimeoutMs) };
      const result = invoke(target.toString(), sources, additions);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      await withClient(target.toString(), async (client) => {
        expect((await client.query('SELECT id FROM runner_probe')).rows).toEqual([{ id: expected }]);
        expect((await client.query('SHOW lock_timeout')).rows).toEqual([{ lock_timeout: sessionTimeout }]);
      });
    });
  });

  it('reapplies the default at statement and journal boundaries', async () => {
    await withDatabase(async (url) => {
      const source = {
        tag: first.tag,
        sql: [first.sql, "SET LOCAL lock_timeout = '0';",
          "INSERT INTO runner_probe VALUES ((extract(epoch from current_setting('lock_timeout')::interval) * 1000)::int);",
          "SET LOCAL lock_timeout = '0';"].join('\n--> statement-breakpoint\n'),
      };
      const original: unknown = pg.Client.prototype.query;
      if (typeof original !== 'function') throw new Error('Missing pg query');
      let journalChecked = false;
      Reflect.set(pg.Client.prototype, 'query', async function checked(this: pg.Client, ...args: unknown[]): Promise<unknown> {
        if (String(args[0]).startsWith('insert into public.__drizzle_migrations ("hash"')) {
          await Reflect.apply(original, this, ["DO $$ BEGIN IF current_setting('lock_timeout') <> '5s' THEN RAISE EXCEPTION 'lock limit changed'; END IF; END $$;"]);
          journalChecked = true;
        }
        return Reflect.apply(original, this, args);
      });
      try {
        await runMigrations({ connectionString: url, migrationsFolder: folderOf([source]) });
      } finally { Reflect.set(pg.Client.prototype, 'query', original); }
      expect(journalChecked).toBe(true);
      await withClient(url, async (client) => {
        expect((await client.query('SELECT id FROM runner_probe')).rows).toEqual([{ id: 5000 }]);
        expect((await client.query('SHOW lock_timeout')).rows).toEqual([{ lock_timeout: '0' }]);
      });
    });
  });

  it('refuses an explicit zero before opening a connection', () => {
    expect(() => migrationPreflightFromEnv({ MIGRATION_LOCK_TIMEOUT_MS: '0' }))
      .toThrow('The lock timeout must be a positive whole number of milliseconds, at most 2147483647');
  });
});
