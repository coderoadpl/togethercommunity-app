import { databaseHostFingerprint } from '#adapters/crypto/database-fingerprint.js';

import { normalizeDatabaseConnectionString } from './client.js';
import { MigrationRefusal, migrationPreflightFromEnv, runMigrations } from './migration-runner.js';
import { safePgFailure } from './pg-errors.js';

let migrationTag: string | undefined;

try {
  const connectionString =
    process.env['DATABASE_URL'] ??
    'postgres://together:together@localhost:48912/together';

  const fingerprint = databaseHostFingerprint(connectionString) ?? 'unknown';
  const environment = process.env['VERCEL_ENV'] ?? process.env['APP_ENV'] ?? 'unset';
  console.log(`Migrating database ${fingerprint} (environment ${environment})`);

  const result = await runMigrations({
    connectionString: normalizeDatabaseConnectionString(connectionString),
    migrationsFolder: 'drizzle',
    onMigration: (tag) => { migrationTag = tag; },
    ...migrationPreflightFromEnv(process.env),
  });
  if (result.copiedJournalRows !== null) {
    console.log(
      `Migration journal moved to public.__drizzle_migrations (${String(result.copiedJournalRows)} ${result.copiedJournalRows === 1 ? 'row' : 'rows'} copied from drizzle.__drizzle_migrations)`,
    );
  }
  if (result.fencedLegacyJournal) {
    console.log(
      'Fenced drizzle.__drizzle_migrations with check constraint migration_journal_moved_to_public; an earlier release\'s migrator can no longer record a migration there',
    );
  }
  console.log(`Migrations applied (${String(result.applied)} new)`);
} catch (error) {
  console.error(error instanceof MigrationRefusal ? error.message : safePgFailure(error, { fixedFields: true, migrationTag }));
  process.exitCode = 1;
}
