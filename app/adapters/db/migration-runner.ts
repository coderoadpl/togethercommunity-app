import { readMigrationFiles } from 'drizzle-orm/migrator';
import pg from 'pg';

import { databaseIdentityFingerprint } from '#adapters/crypto/database-fingerprint.js';

import { databaseConnectionTarget } from './connection-target.js';
import { lockNotAvailable, queryCanceled, safePgFailure } from './pg-errors.js';
import type { PgFailureContext } from './pg-errors.js';

const { accessSync, constants, readFileSync } = process.getBuiltinModule('node:fs');
const { join } = process.getBuiltinModule('node:path');

const JOURNAL = 'public.__drizzle_migrations';
const LEGACY_JOURNAL = 'drizzle.__drizzle_migrations';
const LEGACY_JOURNAL_WRITER_TAG = '0105_record_skipped_0080';
const LOCK_NAME = 'together:migrations';
const DEFAULT_LOCK_WAIT_MS = 300_000;
const DEFAULT_SCHEMA_LOCK_WAIT_MS = 5_000;
const DEFAULT_FENCE_LOCK_WAIT_MS = 3_000;
const RECOVERY_DOC = 'docs/deployment-environments.md#migration-journal';
const DIVERGED_JOURNALS_DOC = 'docs/deployment-environments.md#diverged-journals';
const JOURNAL_FENCE_DOC = 'docs/deployment-environments.md#journal-fence';
const LEGACY_JOURNAL_FENCE = 'migration_journal_moved_to_public';
// NOT VALID keeps the copied rows; every row inserted afterwards fails, so an earlier release's
// migrator rolls back the migrations it ran in the same transaction.
const FENCE_STATEMENT = `ALTER TABLE ${LEGACY_JOURNAL} ADD CONSTRAINT ${LEGACY_JOURNAL_FENCE} CHECK (false) NOT VALID`;
const NAMED_ROWS_LIMIT = 10;
const BUDGET_REFUSAL = 'Migration preflight: timeout budget exceeded; this transaction was rolled back';

export interface MigrationPreflightOptions {
  expectedDatabaseFingerprint?: string | undefined;
  expectedRole?: string | undefined;
  expectedPending?: readonly { tag: string; hash: string }[] | undefined;
  lockTimeoutMs?: number | undefined;
  statementTimeoutMs?: number | undefined;
}

export interface MigrationRunOptions extends MigrationPreflightOptions {
  connectionString: string;
  migrationsFolder: string;
  lockWaitMs?: number;
  fenceLockWaitMs?: number;
}

export interface MigrationRunResult {
  applied: number;
  copiedJournalRows: number | null;
  fencedLegacyJournal: boolean;
}

interface JournalStepResult {
  copiedJournalRows: number | null;
  fencedLegacyJournal: boolean;
}

interface Migration {
  tag: string;
  sql: readonly string[];
  hash: string;
  folderMillis: number;
}

interface JournalTablesRow {
  current: boolean;
  legacy: boolean;
}

interface CountRow {
  count: number;
}

interface CreatedAtRow {
  created_at: string | null;
}

interface TimeoutsRow {
  lock_timeout: string;
  statement_timeout: string;
}

interface LegacyFenceRow {
  fenced: boolean;
  owned: boolean;
  owner: string;
  runner: string;
}

interface LegacyRow {
  id: number;
  hash: string;
  created_at: string | null;
}

export class MigrationRefusal extends Error {
  override readonly name = 'MigrationRefusal';
}

const counted = (count: number, one: string, other: string): string =>
  `${String(count)} ${count === 1 ? one : other}`;

const firstRow = <T extends pg.QueryResultRow>(result: pg.QueryResult<T>, query: string): T => {
  const row = result.rows[0];
  if (row === undefined) throw new Error(`Migration query returned no row: ${query}`);
  return row;
};

const journalTags = (migrationsFolder: string): string[] => {
  const value: unknown = JSON.parse(readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'));
  const entries: unknown = typeof value === 'object' && value !== null && 'entries' in value ? value.entries : null;
  if (!Array.isArray(entries)) throw new Error(`The migration journal in ${migrationsFolder} lists no entries`);
  return entries.map((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null || !('tag' in entry) || typeof entry.tag !== 'string') {
      throw new Error(`The migration journal in ${migrationsFolder} has an entry without a tag`);
    }
    return entry.tag;
  });
};

const readMigrations = (migrationsFolder: string): Migration[] => {
  const tags = journalTags(migrationsFolder);
  const files = (() => {
    try { return readMigrationFiles({ migrationsFolder }); }
    catch (error) {
      for (const tag of tags) accessSync(join(migrationsFolder, `${tag}.sql`), constants.R_OK);
      throw error;
    }
  })();
  return files.map((migration, index) => {
    const tag = tags[index];
    if (tag === undefined) throw new Error(`The migration journal in ${migrationsFolder} changed while it was read`);
    return { tag, sql: migration.sql, hash: migration.hash, folderMillis: migration.folderMillis };
  });
};

const timeoutBudget = (options?: MigrationPreflightOptions): MigrationPreflightOptions | undefined =>
  options?.lockTimeoutMs !== undefined || options?.statementTimeoutMs !== undefined ? options : undefined;

const waitingAtMost = async (
  client: pg.Client,
  waitMs: number,
  query: { text: string; values?: unknown[] },
  refusal: string,
  budget?: MigrationPreflightOptions,
): Promise<void> => {
  const previous = firstRow(
    await client.query<TimeoutsRow>(
      "select current_setting('lock_timeout') as lock_timeout, current_setting('statement_timeout') as statement_timeout",
    ),
    'timeouts',
  );
  await client.query(
    budget === undefined
      ? "select set_config('lock_timeout', $1, true), set_config('statement_timeout', '0', true)"
      : "select set_config('lock_timeout', $1, true), set_config('statement_timeout', $2, true)",
    budget === undefined
      ? [`${String(waitMs)}ms`]
      : [`${String(Math.min(waitMs, budget.lockTimeoutMs ?? waitMs))}ms`, budget.statementTimeoutMs === undefined ? '0' : previous.statement_timeout],
  );
  try {
    await client.query(query.text, query.values);
  } catch (error) {
    if ((lockNotAvailable(error) && budget?.lockTimeoutMs !== undefined && budget.lockTimeoutMs < waitMs)
      || (queryCanceled(error) && budget?.statementTimeoutMs !== undefined)) {
      throw new MigrationRefusal(`${BUDGET_REFUSAL} (${safePgFailure(error)})`, { cause: error });
    }
    if (lockNotAvailable(error)) throw new MigrationRefusal(refusal, { cause: error });
    throw error;
  }
  await client.query(
    "select set_config('lock_timeout', $1, true), set_config('statement_timeout', $2, true)",
    [previous.lock_timeout, previous.statement_timeout],
  );
};

const acquireRunLock = async (client: pg.Client, lockWaitMs: number, budget?: MigrationPreflightOptions): Promise<void> => {
  await waitingAtMost(
    client,
    lockWaitMs,
    { text: 'select pg_advisory_xact_lock(hashtextextended($1, 0))', values: [LOCK_NAME] },
    `Another migration run held the migration lock for more than ${String(lockWaitMs)} ms; nothing was applied. Run one migrator at a time.`,
    budget,
  );
};

const journalTables = async (client: pg.Client): Promise<JournalTablesRow> =>
  firstRow(
    await client.query<JournalTablesRow>(`
      select
        exists (
          select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relname = '__drizzle_migrations' and c.relkind in ('r', 'p')
        ) as current,
        exists (
          select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'drizzle' and c.relname = '__drizzle_migrations' and c.relkind in ('r', 'p')
        ) as legacy
    `),
    'journal tables',
  );

const ensureJournal = async (client: pg.Client, tables: JournalTablesRow): Promise<number | null> => {
  if (tables.current) return null;
  await client.query(
    `CREATE TABLE ${JOURNAL} (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`,
  );
  if (!tables.legacy) return null;
  const copied = await client.query(
    `insert into ${JOURNAL} (id, hash, created_at)
     select id, hash, created_at from ${LEGACY_JOURNAL} order by id`,
  );
  await client.query(
    `select setval(pg_get_serial_sequence('${JOURNAL}', 'id'), max(id))
     from ${JOURNAL} having max(id) is not null`,
  );
  return copied.rowCount ?? 0;
};

const legacyFence = async (client: pg.Client): Promise<LegacyFenceRow> =>
  firstRow(
    await client.query<LegacyFenceRow>(
      `select
         exists (select 1 from pg_constraint where conrelid = c.oid and conname = $1) as fenced,
         pg_has_role(c.relowner, 'USAGE') as owned,
         pg_get_userbyid(c.relowner) as owner,
         current_user as runner
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'drizzle' and c.relname = '__drizzle_migrations'`,
      [LEGACY_JOURNAL_FENCE],
    ),
    'legacy journal fence',
  );

const fenceLegacyJournal = async (client: pg.Client, fenceLockWaitMs: number, budget?: MigrationPreflightOptions): Promise<boolean> => {
  const state = await legacyFence(client);
  if (state.fenced) return false;
  if (!state.owned) {
    throw new MigrationRefusal(
      `${LEGACY_JOURNAL} belongs to ${state.owner}, not to ${state.runner}, so this run cannot stop an earlier release's migrator from writing to it. Nothing was applied. Run the migration as ${state.owner}, or have ${state.owner} run "${FENCE_STATEMENT}" and then run it again; see ${JOURNAL_FENCE_DOC}.`,
    );
  }
  await waitingAtMost(
    client,
    fenceLockWaitMs,
    { text: FENCE_STATEMENT },
    `Another session kept ${LEGACY_JOURNAL} in use for more than ${String(fenceLockWaitMs)} ms, so this run could not fence it. Nothing was changed. Run the migration again; see ${JOURNAL_FENCE_DOC}.`,
    budget,
  );
  return true;
};

const describeLegacyRow = (row: LegacyRow, migrations: readonly Migration[]): string => {
  const source = migrations.find((migration) => migration.hash === row.hash);
  const origin = source === undefined ? 'matches no migration of this release' : `is migration ${source.tag} of this release`;
  return `id ${String(row.id)} (created_at ${row.created_at ?? 'null'}, hash ${row.hash.slice(0, 12)}, ${origin})`;
};

const refuseDivergedLegacyJournal = async (
  client: pg.Client,
  migrations: readonly Migration[],
): Promise<void> => {
  const rows = (
    await client.query<LegacyRow>(`
      select legacy.id, legacy.hash, legacy.created_at::text as created_at
      from ${LEGACY_JOURNAL} legacy
      where legacy.created_at > (select coalesce(max(created_at), 0) from ${JOURNAL})
         or not exists (select 1 from ${JOURNAL} moved where moved.hash = legacy.hash)
      order by legacy.id
    `)
  ).rows;
  if (rows.length === 0) return;
  const named = rows.slice(0, NAMED_ROWS_LIMIT).map((row) => describeLegacyRow(row, migrations));
  const more = rows.length > NAMED_ROWS_LIMIT ? `, and ${String(rows.length - NAMED_ROWS_LIMIT)} more` : '';
  throw new MigrationRefusal(
    `${LEGACY_JOURNAL} holds ${counted(rows.length, 'row', 'rows')} that ${JOURNAL} lacks, so an earlier release's migrator ran after the journal moved: ${named.join('; ')}${more}. Nothing was applied, because this run could repeat those migrations. Reconcile the two journals as described in ${DIVERGED_JOURNALS_DOC}.`,
  );
};

const refuseUntrackedSchema = async (client: pg.Client): Promise<void> => {
  const journalRows = firstRow(
    await client.query<CountRow>(`select count(*)::int as count from ${JOURNAL}`),
    'journal rows',
  ).count;
  if (journalRows > 0) return;
  const tables = firstRow(
    await client.query<CountRow>(`
      select count(*)::int as count
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relname <> '__drizzle_migrations'
    `),
    'application tables',
  ).count;
  if (tables === 0) return;
  throw new MigrationRefusal(
    `The database has ${counted(tables, 'application table', 'application tables')} but no migration journal, so migration 0000 would run against existing tables. Restore the database together with ${JOURNAL} or start from an empty database; see ${RECOVERY_DOC}.`,
  );
};

const statementsOf = (migration: Migration): readonly string[] =>
  migration.tag === LEGACY_JOURNAL_WRITER_TAG
    ? migration.sql.map((statement) => statement.replaceAll(LEGACY_JOURNAL, JOURNAL))
    : migration.sql;

const applyBudget = async (client: pg.Client, options?: MigrationPreflightOptions): Promise<void> => {
  await client.query("select set_config('lock_timeout', least(nullif(extract(epoch from current_setting('lock_timeout')::interval) * 1000, 0), $1::numeric)::text || 'ms', true)", [options?.lockTimeoutMs ?? DEFAULT_SCHEMA_LOCK_WAIT_MS]);
  if (options?.statementTimeoutMs !== undefined) {
    await client.query("select set_config('statement_timeout', least(nullif(extract(epoch from current_setting('statement_timeout')::interval) * 1000, 0), $1::numeric)::text || 'ms', true)", [options.statementTimeoutMs]);
  }
};

const applyPending = async (
  client: pg.Client,
  migrations: readonly Migration[],
  progress: PgFailureContext,
  budget?: MigrationPreflightOptions,
): Promise<number> => {
  const last = (
    await client.query<CreatedAtRow>(
      `select created_at from ${JOURNAL} order by created_at desc limit 1`,
    )
  ).rows[0];
  let applied = 0;
  for (const migration of migrations) {
    if (last !== undefined && Number(last.created_at) >= migration.folderMillis) continue;
    progress.migrationTag = migration.tag;
    for (const [index, statement] of statementsOf(migration).entries()) {
      progress.statement = index + 1;
      await applyBudget(client, budget);
      await client.query(statement);
    }
    delete progress.statement;
    await applyBudget(client, budget);
    await client.query(`insert into ${JOURNAL} ("hash", "created_at") values ($1, $2)`, [
      migration.hash,
      migration.folderMillis,
    ]);
    applied += 1;
  }
  return applied;
};

const positiveWait = (value: number, what: string): number => {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`The ${what} must be a positive whole number of milliseconds`);
  }
  return value;
};

const preflightEnabled = (options: MigrationPreflightOptions): boolean =>
  Object.values(options).some((value) => value !== undefined);

const requiredValue = (value: string, name: string): string => {
  if (value.trim() === '') throw new MigrationRefusal(`${name} must not be empty`);
  return value;
};

const isPendingExpectation = (value: unknown): value is { tag: string; hash: string } =>
  typeof value === 'object' && value !== null
  && 'tag' in value && typeof value.tag === 'string' && value.tag.trim() !== ''
  && 'hash' in value && typeof value.hash === 'string' && /^[a-f0-9]{64}$/u.test(value.hash);

const validatePreflight = (options: MigrationPreflightOptions): void => {
  if (options.expectedDatabaseFingerprint !== undefined) requiredValue(options.expectedDatabaseFingerprint, 'Expected database fingerprint');
  if (options.expectedRole !== undefined) requiredValue(options.expectedRole, 'Expected role');
  if (options.expectedPending !== undefined && (!Array.isArray(options.expectedPending) || !options.expectedPending.every(isPendingExpectation))) {
    throw new MigrationRefusal('Expected pending migrations must be an array of nonempty tags and SHA-256 hashes');
  }
  for (const [name, value] of [['lock timeout', options.lockTimeoutMs], ['statement timeout', options.statementTimeoutMs]] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 1 || value > 2_147_483_647)) {
      throw new MigrationRefusal(`The ${name} must be a positive whole number of milliseconds, at most 2147483647`);
    }
  }
};

export const migrationPreflightFromEnv = (env: NodeJS.ProcessEnv): MigrationPreflightOptions => {
  const pending = env['MIGRATION_EXPECT_PENDING'];
  let expectedPending: MigrationPreflightOptions['expectedPending'];
  if (pending !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(pending);
    } catch {
      throw new MigrationRefusal('MIGRATION_EXPECT_PENDING must be a JSON array of tags and SHA-256 hashes');
    }
    if (!Array.isArray(parsed) || !parsed.every(isPendingExpectation)) {
      throw new MigrationRefusal('MIGRATION_EXPECT_PENDING must be a JSON array of tags and SHA-256 hashes');
    }
    expectedPending = parsed;
  }
  const milliseconds = (name: string): number | undefined => {
    const value = env[name];
    if (value === undefined) return undefined;
    if (!/^\d+$/u.test(value)) throw new MigrationRefusal(`${name} must be a positive whole number of milliseconds`);
    return Number(value);
  };
  const options: MigrationPreflightOptions = {
    expectedDatabaseFingerprint: env['MIGRATION_EXPECT_DATABASE_FINGERPRINT'],
    expectedRole: env['MIGRATION_EXPECT_ROLE'],
    expectedPending,
    lockTimeoutMs: milliseconds('MIGRATION_LOCK_TIMEOUT_MS'),
    statementTimeoutMs: milliseconds('MIGRATION_STATEMENT_TIMEOUT_MS'),
  };
  validatePreflight(options);
  return options;
};

const preflightRows = async (client: pg.Client, table: string, migrations: readonly Migration[]): Promise<LegacyRow[]> => {
  const rows = (await client.query<LegacyRow>(`select id, hash, created_at::text as created_at from ${table} order by id`)).rows;
  for (const row of rows) {
    if (!migrations.some((migration) => migration.hash === row.hash)) {
      throw new MigrationRefusal(`Migration preflight: ${table} contains a journal row unknown to this release (id ${String(row.id)})`);
    }
  }
  return rows;
};

const preflightPrivileges = async (client: pg.Client, needsMigrations: boolean, tables: JournalTablesRow): Promise<void> => {
  if (tables.legacy) {
    const fence = await legacyFence(client);
    if (!fence.fenced && !fence.owned) throw new MigrationRefusal('Migration preflight: session role lacks legacy journal ownership');
  }
  const { allowed } = firstRow(await client.query<{ allowed: boolean }>(`
    select r.rolsuper or (
      has_schema_privilege('public', 'USAGE')
      and ($2::boolean or has_schema_privilege('public', 'CREATE'))
      and (not $1::boolean or (
        has_schema_privilege('public', 'CREATE')
        and case when $2::boolean then (
          has_table_privilege('public.__drizzle_migrations', 'INSERT')
          and coalesce(has_sequence_privilege(pg_get_serial_sequence('public.__drizzle_migrations', 'id'), 'USAGE, UPDATE'), true)
        ) else true end
        and not exists (
          select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where not starts_with(n.nspname, 'pg_') and n.nspname <> 'information_schema'
            and c.relkind in ('r', 'p', 'S', 'v', 'm', 'f') and not pg_has_role(c.relowner, 'USAGE')
        )
        and has_database_privilege(current_database(), 'CREATE')
        and not exists (
          select 1 from pg_namespace n
          where not starts_with(n.nspname, 'pg_') and n.nspname <> 'information_schema'
            and (not has_schema_privilege(n.oid, 'USAGE') or not has_schema_privilege(n.oid, 'CREATE'))
        )
      ))
    ) as allowed from pg_roles r where r.rolname = current_user
  `, [needsMigrations, tables.current]), 'preflight privileges');
  if (!allowed) throw new MigrationRefusal('Migration preflight: session role lacks migration ownership or CREATE privileges, schema USAGE, journal INSERT or sequence USAGE or UPDATE');
};

const checkPreflight = async (
  client: pg.Client,
  migrations: readonly Migration[],
  options: MigrationRunOptions,
): Promise<LegacyRow[]> => {
  const identity = firstRow(await client.query<{ database: string; role: string }>(
    'select current_database() as database, current_user as role',
  ), 'preflight identity');
  if (options.expectedDatabaseFingerprint !== undefined) {
    const target = databaseConnectionTarget(options.connectionString);
    if (target === null) throw new MigrationRefusal('Migration preflight: connection target cannot be resolved');
    const fingerprint = target.database === identity.database ? databaseIdentityFingerprint(options.connectionString) : null;
    if (fingerprint === null || fingerprint !== options.expectedDatabaseFingerprint) {
      throw new MigrationRefusal('Migration preflight: database fingerprint differs from expectation');
    }
  }
  if (options.expectedRole !== undefined && identity.role !== options.expectedRole) {
    throw new MigrationRefusal('Migration preflight: session role differs from expectation');
  }
  const tables = await journalTables(client);
  const current = tables.current ? await preflightRows(client, JOURNAL, migrations) : [];
  const legacy = tables.legacy ? await preflightRows(client, LEGACY_JOURNAL, migrations) : [];
  const currentTimes = current.flatMap((row) => row.created_at === null ? [] : [Number(row.created_at)]);
  const currentLatest = currentTimes.length === 0 ? 0 : Math.max(...currentTimes);
  if (tables.current && legacy.some((row) => Number(row.created_at) > currentLatest || !current.some((moved) => moved.hash === row.hash))) {
    throw new MigrationRefusal('Migration preflight: migration journals diverge');
  }
  const rows = tables.current ? current : legacy;
  if (rows.length === 0) {
    const { count } = firstRow(await client.query<CountRow>(`
      select count(*)::int as count from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relname <> '__drizzle_migrations'
    `), 'preflight untracked tables');
    if (count > 0) throw new MigrationRefusal('Migration preflight: application tables exist without a migration journal');
  }
  const latest = rows.length === 0 ? undefined
    : rows.some((row) => row.created_at === null) ? 0 : Math.max(...rows.map((row) => Number(row.created_at)));
  const pending = migrations.filter((migration) => latest === undefined || migration.folderMillis > latest);
  if (options.expectedPending !== undefined && (
    options.expectedPending.length !== pending.length
    || options.expectedPending.some((expected, index) => expected.tag !== pending[index]?.tag || expected.hash !== pending[index]?.hash)
  )) {
    throw new MigrationRefusal('Migration preflight: ordered pending migration tags or hashes differ from expectation');
  }
  await preflightPrivileges(client, pending.length > 0, tables);
  return legacy;
};

const serialized = async <T>(
  client: pg.Client,
  lockWaitMs: number,
  work: (acceptedLegacyRows?: readonly LegacyRow[]) => Promise<T>,
  preflight?: { options: MigrationRunOptions; migrations: readonly Migration[] },
  progress?: PgFailureContext,
): Promise<T> => {
  // Under a repeatable read or serializable default the snapshot would predate the lock, and a
  // session-level lock taken before BEGIN would not survive a transaction-mode pooler.
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    if (preflight !== undefined) {
      const { options, migrations } = preflight;
      if (timeoutBudget(options) !== undefined) await applyBudget(client, options);
      await client.query('SAVEPOINT migration_preflight_reads');
      await checkPreflight(client, migrations, options);
      await client.query('ROLLBACK TO SAVEPOINT migration_preflight_reads');
      await client.query('RELEASE SAVEPOINT migration_preflight_reads');
    }
    await acquireRunLock(client, lockWaitMs, timeoutBudget(preflight?.options));
    await applyBudget(client, preflight?.options);
    const acceptedLegacyRows = preflight === undefined ? undefined
      : await checkPreflight(client, preflight.migrations, preflight.options);
    const result = await work(acceptedLegacyRows);
    if (progress?.migrationTag !== undefined) progress.phase = 'commit';
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (error instanceof MigrationRefusal) throw error;
    if (timeoutBudget(preflight?.options) !== undefined && (lockNotAvailable(error) || queryCanceled(error))) {
      const failure = progress?.migrationTag === undefined ? safePgFailure(error)
        : safePgFailure(error, { fixedFields: true, ...progress });
      throw new MigrationRefusal(`${BUDGET_REFUSAL} (${failure})`, { cause: error });
    }
    if (preflight !== undefined && error instanceof pg.DatabaseError && error.code === '42501') {
      throw new MigrationRefusal(`Migration preflight: session role lacks required privileges; this transaction was rolled back (${safePgFailure(error)})`, { cause: error });
    }
    throw error;
  }
};

const prepareJournal = async (
  client: pg.Client,
  migrations: readonly Migration[],
  fenceLockWaitMs: number,
  budget?: MigrationPreflightOptions,
  acceptedLegacyRows?: readonly LegacyRow[],
): Promise<JournalStepResult> => {
  const tables = await journalTables(client);
  if (acceptedLegacyRows !== undefined && tables.legacy && !(await legacyFence(client)).fenced) {
    await waitingAtMost(
      client,
      fenceLockWaitMs,
      { text: `LOCK TABLE ${LEGACY_JOURNAL} IN ACCESS EXCLUSIVE MODE` },
      `Another session kept ${LEGACY_JOURNAL} in use for more than ${String(fenceLockWaitMs)} ms, so this run could not fence it. Nothing was changed. Run the migration again; see ${JOURNAL_FENCE_DOC}.`,
      timeoutBudget(budget),
    );
    const lockedRows = await preflightRows(client, LEGACY_JOURNAL, migrations);
    if (JSON.stringify(lockedRows) !== JSON.stringify(acceptedLegacyRows)) {
      throw new MigrationRefusal('Migration preflight: legacy journal changed after preflight; this transaction was rolled back');
    }
  }
  const fencedLegacyJournal = tables.legacy && await fenceLegacyJournal(client, fenceLockWaitMs, timeoutBudget(budget));
  const copiedJournalRows = await ensureJournal(client, tables);
  if (tables.legacy) await refuseDivergedLegacyJournal(client, migrations);
  await refuseUntrackedSchema(client);
  return { copiedJournalRows, fencedLegacyJournal };
};

const migratePrepared = async (client: pg.Client, migrations: readonly Migration[], progress: PgFailureContext, budget?: MigrationPreflightOptions): Promise<number> => {
  const tables = await journalTables(client);
  if (!tables.current || (tables.legacy && !(await legacyFence(client)).fenced)) {
    throw new MigrationRefusal(
      `${JOURNAL} or the fence on ${LEGACY_JOURNAL} changed after this run prepared the journal; no migration was applied. Run the migration again.`,
    );
  }
  if (tables.legacy) await refuseDivergedLegacyJournal(client, migrations);
  await refuseUntrackedSchema(client);
  return applyPending(client, migrations, progress, budget);
};

interface MigrationFailureDetails {
  cause: unknown;
  context: PgFailureContext;
}

const failureDetails = new WeakMap<object, MigrationFailureDetails>();

export const migrationFailureDetails = (error: unknown): MigrationFailureDetails =>
  (typeof error === 'object' && error !== null ? failureDetails.get(error) : undefined)
  ?? { cause: error, context: {} };

export const runMigrations = async (options: MigrationRunOptions): Promise<MigrationRunResult> => {
  const lockWaitMs = positiveWait(options.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS, 'migration lock wait');
  const fenceLockWaitMs = positiveWait(options.fenceLockWaitMs ?? DEFAULT_FENCE_LOCK_WAIT_MS, 'journal fence lock wait');
  validatePreflight(options);
  const migrations = readMigrations(options.migrationsFolder);
  const { expectedDatabaseFingerprint, expectedRole, expectedPending, lockTimeoutMs, statementTimeoutMs } = options;
  const preflight = preflightEnabled({ expectedDatabaseFingerprint, expectedRole, expectedPending, lockTimeoutMs, statementTimeoutMs })
    ? { options, migrations } : undefined;
  if (preflight !== undefined && options.expectedDatabaseFingerprint !== undefined && databaseConnectionTarget(options.connectionString) === null) {
    throw new MigrationRefusal('Migration preflight: connection target cannot be resolved');
  }
  const client = new pg.Client({ connectionString: options.connectionString });
  // A dropped connection also rejects the pending query, which is what reports the failure.
  client.on('error', () => undefined);
  const progress: PgFailureContext = {};
  try {
    try {
      await client.connect();
      // The fence commits before any migration runs, so neither a deadlock with an earlier release's
      // migrator nor a failed migration can roll it back, and its exclusive lock is held only briefly.
      const journal = await serialized(client, lockWaitMs, (acceptedLegacyRows) => prepareJournal(client, migrations, fenceLockWaitMs, preflight?.options, acceptedLegacyRows), preflight);
      const applied = await serialized(client, lockWaitMs, () => migratePrepared(client, migrations, progress, preflight?.options), preflight, progress);
      delete progress.migrationTag;
      delete progress.phase;
      return { applied, ...journal };
    } finally {
      await client.end().catch(() => undefined);
    }
  } catch (error) {
    const annotated = typeof error === 'object' && error !== null ? error : { cause: error };
    failureDetails.set(annotated, { cause: error, context: { ...progress } });
    throw annotated;
  }
};
