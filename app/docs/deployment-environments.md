# Deployment environments

Together serves the web app and Hono API on Kubernetes through the
[signed release workflow](promotion.md#runbook). [Staging](staging.md) also runs
on Kubernetes, from its own
[overlay](../../deploy/k8s/overlays/staging/README.md) and the image built by
`.github/workflows/build-staging-image.yml`. The repository still supports
serverless deployments on Vercel (`entry.vercel.ts` and `app/vercel.json`).
Runtime adapters require
interactive transactions, so every environment uses
`DB_DRIVER=node-postgres`; see [Data atomicity](data-atomicity.md).

## Branches and databases

| Environment | Source | Runtime / delivery | Database |
|---|---|---|---|
| Development | local worktree | local Node entry | local Docker Postgres |
| Preview | pull request to `staging` | serverless Preview deployment, only where a Vercel project is linked | disposable preview database branch |
| Staging | `staging` | image built on each push, rolled out to Kubernetes by an operator | PostgreSQL in the staging cluster |
| Production | `main` | signed container release for Kubernetes | operator-managed production PostgreSQL |


`main` is the default and production branch. Feature pull requests merge into
`staging`; production promotion is an owner-approved pull request from `staging`
to `main`. Follow the [production promotion guide](promotion.md). Preserve
merge commits and their GitHub-generated subjects: the [version
derivation](versioning.md) counts those events.

A merge to `main` does not deploy a Kubernetes production cluster on its own:
the operator publishes the signed container release and updates their cluster
manifest digest. Because this repository still ships `app/vercel.json` and
`vercel-build` (which handles `VERCEL_ENV=production` and runs `db:migrate` on
every full build), confirm and record under
[go-live item 17](go-live-checklist.md#17-production-hosting-account-boundary)
that any linked Vercel project's Production environment and Production Branch
Tracking either cannot deploy or migrate `main`, or hold no production
`DATABASE_URL` or production secrets. A merge to `staging` does not deploy
staging either: it starts `.github/workflows/build-staging-image.yml`, and an
operator [rolls the image out](staging.md#how-a-commit-gets-there).
The legacy `production` branch is not a deployment target. Environment data and
credentials remain isolated.

Repository configuration describes the required topology but does not prove
that live branch protection, hosting accounts, or databases match it. Verify
those boundaries and record deployment SHA attestation using the
[go-live checklist](go-live-checklist.md#16-production-branch-and-approval-wall)
and [deployment controls](deployment-risk-classes.md#together-controls).

## Runtime and build configuration

Kubernetes deployments use the Node image, separate migration Job and scheduled
endpoints defined in the [Kubernetes contract](kubernetes.md); cluster rollout
and runtime configuration remain operator actions outside this repository.

For serverless deployments on Vercel, the project root is `app`.
`api/index.ts` delegates to
`apps/server/src/entry.vercel.ts`, while local, Kubernetes, and smoke processes
use `entry.node.ts`. `NODEJS_HELPERS=0` is mandatory on Vercel because the Hono
node-style handler owns request-body consumption. Vercel provisions this as a
project-level environment setting through the dashboard or CLI; its per-function
`vercel.json` schema cannot express environment variables. The Vercel entry
maps `VERCEL_GIT_COMMIT_SHA` to the neutral `APP_COMMIT_SHA` used by health
attestation. Auth e-mail delivery for members is registered with Vercel's
`waitUntil` and drained before the function returns. The KSeF dispatch that an
invoice issue or send request starts is registered with `waitUntil` as well.

A serverless function does not survive between requests, and the packaged
Kubernetes app disables in-process tickers (`NODE_BACKGROUND_TICKERS_ENABLED=false`),
so every queue that a long-running Node deployment drains on an interval needs a
scheduled entry in `app/vercel.json` (serverless) or
`deploy/k8s/base/together/app/cron-jobs.yaml` (Kubernetes `CronJob`s):
marketing scheduling (`GET /api/internal/marketing/tick`), KSeF submission
(`GET /api/internal/dispatch-ksef`), custom-domain verification
and the Studio override check (`GET /api/internal/domain-check`), transactional e-mail outbox
(`GET /api/internal/dispatch-email`), automatic invoicing
(`GET /api/internal/dispatch-auto-invoices`), and marketing contact imports
(`GET /api/internal/marketing/imports/tick`). The scheduler GET variants
authenticate with `Authorization: Bearer $CRON_SECRET`, the header attached by
both Kubernetes `CronJob` invocations and Vercel cron invocations.

On serverless Vercel deployments, `vercel-build` runs append-only `db:migrate`
before building the web bundle on every full build (including
`VERCEL_ENV=production` when Vercel deploys `main`); Kubernetes production
releases run migrations in a separate migration Job outside the image build. Preview databases are disposable. Staging and
production migrations are forward-only and use expand then contract across
separate releases. A production release containing a constraint or destructive
migration requires an owner-recorded database restore point before promotion.
Restoring one is followed by an
[order change feed epoch rotation](#order-change-feed-after-a-move-or-restore).

The `product_download_assets_default_lineage` insert trigger is the expand step for the
NOT NULL `lineage_id` column, so a release that omits it keeps inserting; the contract
step is to drop the trigger once no running release omits `lineage_id`.

Before it migrates or reseeds, the build compares the `DATABASE_URL` host
fingerprint with `PRODUCTION_DATABASE_FINGERPRINT`. A deployment that is not
production — `VERCEL_ENV` other than `production`, or an `APP_ENV` naming a
disposable environment — and whose database fingerprint equals the production
one fails the build instead of migrating. An absent `VERCEL_ENV` names no slot:
on Vercel (`VERCEL` or `VERCEL_URL` set) the build is treated as
non-production, off Vercel the posture falls back to `APP_ENV` and `NODE_ENV`,
and either way the build log carries a warning line that the slot was unnamed.
A non-production build with the fingerprint variable unset only prints a
warning, so an environment that has not been configured yet still deploys; so
does a build with no `DATABASE_URL`, which leaves the guard nothing to compare.
Set `PRODUCTION_DATABASE_FINGERPRINT` in the Preview scope of a linked project to the
`databaseFingerprint` that production's `/api/health` reports; production
itself does not need it. `db:migrate` logs
`Migrating database <fingerprint> (environment <VERCEL_ENV|APP_ENV>)`, so every
build log names the database it touched.

Staging and preview data is seeded from the deployed code rather than copied
from production. On Kubernetes staging an operator runs the migration Job and the
`acme` [reseed](staging.md#seeding) by hand. A serverless build of the `staging`
branch, which no longer serves staging, migrates its database, checks for the
smoke seed markers, and runs `pnpm run db:seed` only when those markers are
absent. The data reset described next is not available on Kubernetes staging
from the first release that reads `DEPLOYMENT_EXPOSURE`, because the overlay
sets it to `public`. A platform owner listed in
`PLATFORM_OWNER_EMAILS` gets a "Reset data" action on the platform host that
wipes the demo tenants and re-seeds them inside the request;
`POST /api/platform/data-reset` is registered only when `APP_ENV` is `staging` or
`preview`, so every other deployment answers 404 for every caller and role. The
route has its own Vercel function, `api/platform-reset.ts`, whose exported
`maxDuration` of 300 s covers the reseed without raising the 60 s ceiling of the
shared `api/index.ts` function. The action is offered and the capability granted
only to a platform owner whose e-mail address is verified. Every attempt that
reaches the reseed is recorded in `platform_audit_events`, a platform-scoped
table the wipe never touches.

The reseed itself refuses to run when the deployment identity reports production
or when the fingerprint of the `DATABASE_URL` host equals
`PRODUCTION_DATABASE_FINGERPRINT`. That refusal lives in the reseed entry point,
so it covers the in-request use-case and `pnpm run db:reseed`. The wipe and the
seed share one transaction and an advisory lock, so overlapping resets queue
instead of interleaving.

A successful reset reports through a snackbar. A failure keeps the confirmation
dialog open and shows the refusal inline rather than as a toast, so the owner can
correct the confirmation and retry without reopening the dialog.

`SIGN_IN_CLIENT_HOSTS` is a comma-separated list of exact `workspace-id=host`
pairs used for registration, secret rotation, activation and OIDC. If the ID
is `tenant-example` and the slug is `example`, configure only
`tenant-example=callback.example.test`. Use lowercase ASCII DNS hosts without
schemes, ports, or paths. Malformed entries prevent startup. Removing the pair
blocks rotation and suspends OIDC use without a database change. Verified direct
owners can still list and retire clients. Adding a pair does not verify control,
approve a client, or enable the [OIDC provider](oidc-provider.md), which is
disabled by default. Approve pairs before adding them: a successful creation
reserves its host permanently, even after retirement or workspace deletion.

## Migration journal

`db:migrate` (`adapters/db/migrate.ts`) applies the files in `app/drizzle`
with the application's own runner, `adapters/db/migration-runner.ts`. It parses
them with drizzle-orm's `readMigrationFiles`, so each migration's hash and
timestamp are the values drizzle-orm's migrator recorded, and it keeps the same
pending rule: a migration runs when its journal timestamp is later than the
newest `created_at` in the journal. The journal is `public.__drizzle_migrations`
with drizzle-orm's columns (`id`, `hash`, `created_at`). The runner never
creates a schema, so a role that owns schema `public` without `CREATE` on the
database can migrate.

On the default path, a run is two `READ COMMITTED` transactions, whatever
`default_transaction_isolation` the database or role sets. Each takes a
transaction-scoped advisory lock and reads the journal only after the lock is
granted; at that isolation level every statement sees what was committed before
it started, so a runner that waited for the lock sees everything the previous
transaction committed. The first, the journal step, adds the
[journal fence](#journal-fence) when it is missing, creates and fills
`public.__drizzle_migrations` when it is missing, and makes the checks below;
it commits before any migration runs. The second reads the journal again and
applies every pending migration before it commits, so a failed migration leaves
the database and its journal as the journal step left them. Another runner can
take the lock between the two; the second transaction then applies only what
that runner left pending. The lock works through a transaction-mode connection
pooler, because it never outlives a transaction. A second runner waits up to
five minutes for the lock and then fails with `Another migration run held the
migration lock for more than 300000 ms; nothing was applied.` A
`statement_timeout` set on the database or the role does not shorten that wait;
it still applies to the migrations themselves. The previous release's migrator
does not take this lock; what keeps it from applying a migration next to this
runner is the [journal fence](#journal-fence).

Migration `0105_record_skipped_0080` names `drizzle.__drizzle_migrations`. The
runner executes that one migration, identified by its tag, against
`public.__drizzle_migrations`; the file itself is unchanged, so the hash
recorded for it is the same in every database. Every other migration runs
exactly as written, so a later migration that cleans up or drops the old table
acts on the old table.

The default path refuses in six cases, each with no migration applied. `db:migrate`
prints the refusal as one line on stderr, without a stack trace, and exits 1;
other failures also exit 1 and use the fixed fields described below.

| Message begins with | Cause | Recovery |
|---|---|---|
| `Another migration run held the migration lock` | Another runner held the lock longer than the wait. | Let the other run finish, then run again. |
| `drizzle.__drizzle_migrations belongs to <owner>, not to <role>` | The old journal is owned by a role the migration role is not a member of, so the runner cannot fence it. | [Journal fence](#journal-fence). |
| `Another session kept drizzle.__drizzle_migrations in use for more than 3000 ms` | An open transaction that read or wrote the old journal kept the fence from being added; the journal step changed nothing. | Run again; [journal fence](#journal-fence). |
| `public.__drizzle_migrations or the fence on drizzle.__drizzle_migrations changed after this run prepared the journal` | Between the journal step and the migrations, a session dropped the fence or one of the journal tables appeared or disappeared. | Run again; the next journal step restores the fence. |
| `drizzle.__drizzle_migrations holds <n> row(s) that public.__drizzle_migrations lacks` | An earlier release's migrator wrote the old journal while it had no fence. | [Diverged journals](#diverged-journals). |
| `The database has <n> application table(s) but no migration journal` | The database was restored or copied without its journal. | See the last paragraph of [upgrade from the drizzle schema](#upgrade-from-the-drizzle-schema). |

### Migration statement limits and failure fields

After acquiring the advisory migration lock, the runner sets a transaction-local
`lock_timeout` of at most 5000 ms before migration SQL and journal operations.
A smaller positive current session or role setting takes precedence. An explicit
`MIGRATION_LOCK_TIMEOUT_MS` replaces the 5000 ms default, including when it is
larger; zero is rejected. The default does not enable preflight. The advisory
lock retains its separate five-minute wait (`lockWaitMs` for programmatic
callers), and the legacy journal fence retains its three-second wait. Explicit
preflight timeout budgets can shorten these waits.

The instruction limit applies to both schema locks and row-lock waits in data
migrations, including `UPDATE` and `DELETE`. It is a limit per lock acquisition,
not a total migration duration or a limit on how long an acquired lock is held.
A lock timeout reports PostgreSQL SQLSTATE `55P03` (`lock_not_available`), rolls
back the current transaction, and exits non-zero without an automatic retry.
The separately committed journal preparation remains in place. Settings are
local to the dedicated migration connection's transactions. The runner reapplies
the limit before every SQL chunk and journal insert; SQL inside a chunk can
change it until the next boundary.

Apart from the controlled refusal messages above, stderr uses space-separated
fields: `migration` when known, `statement` during migration SQL, `phase=commit`
at commit, and `class`. A PostgreSQL driver error may add `sqlstate` and a
positive numeric `position`; class `23` constraint errors may also add `schema`,
`table`, `column`, and `constraint` when supplied by the driver. `statement` is
the one-based ordinal of a SQL chunk separated by `--> statement-breakpoint`,
and `position` is PostgreSQL's one-based character position within that chunk.
At commit, the tag identifies the last migration executed, which need not be
the migration that introduced a deferred constraint violation. For example:

```text
migration=0001_example statement=2 class=DatabaseError sqlstate=42601 position=1
migration=0001_example phase=commit class=DatabaseError sqlstate=23505 schema=public table=example constraint=example_key
```

Non-database failures may add `code` from the closed allowlist in
[`pg-errors.ts`](../adapters/db/pg-errors.ts): the system codes `ECONNREFUSED`,
`ENOTFOUND`, `EAI_AGAIN`, `EHOSTUNREACH`, `ENETUNREACH`, `ETIMEDOUT`, `ECONNRESET`,
`EPIPE`, `ENOENT`, `EACCES`, and the listed
TLS and certificate-validation codes. The list follows Node 24's
[common system errors](https://nodejs.org/docs/latest-v24.x/api/errors.html#common-system-errors),
[Node error codes](https://nodejs.org/docs/latest-v24.x/api/errors.html#nodejs-error-codes),
and [OpenSSL error codes](https://nodejs.org/docs/latest-v24.x/api/errors.html#openssl-error-codes).
For example, a refused connection prints `class=Error code=ECONNREFUSED`, an
unknown host prints `class=Error code=ENOTFOUND`, and a missing migration file
prints `class=Error code=ENOENT`. A non-driver `EPIPE` is `code=EPIPE`, never a
SQLSTATE. Unlisted codes are omitted. Nested causes and aggregate members use
the same fields; messages and stack traces are not part of this format.

### Optional migration preflight

With all options unset, the runner skips the optional preflight checks and keeps
its existing permission requirements, while applying the default instruction
lock limit above. A newer journal is still accepted by that default path.
Operators may opt in through these environment variables:

| Variable | Expectation or budget |
|---|---|
| `MIGRATION_EXPECT_DATABASE_FINGERPRINT` | The 16-character `databaseIdentityFingerprint(DATABASE_URL)` from `adapters/crypto/database-fingerprint.ts`: SHA-256 of the JSON array `[host, port, database]`, truncated to 16 hexadecimal characters. Unlike the health host fingerprint, it distinguishes databases on the same server. The runner verifies the connected database name. |
| `MIGRATION_EXPECT_ROLE` | Exact `current_user` session role, not just the URL login. |
| `MIGRATION_EXPECT_PENDING` | JSON array of `{ "tag": "0000_example", "hash": "<64 lowercase hexadecimal characters>" }`, in migration order. Hashes are SHA-256 of each complete SQL file, as read by drizzle-orm. `[]` means exactly zero pending migrations, not a disabled check. |
| `MIGRATION_LOCK_TIMEOUT_MS` | Positive integer PostgreSQL `lock_timeout`, in milliseconds. |
| `MIGRATION_STATEMENT_TIMEOUT_MS` | Positive integer PostgreSQL `statement_timeout`, in milliseconds, per statement, not a total run deadline. |

An unset option is unchecked; an explicitly empty string or invalid value is an
error. Any supplied option activates the read-only preflight in **both**
transactions, before the advisory lock and again after acquiring it. Initial
reads use a savepoint that is rolled back and released before the lock wait, so
they do not retain journal read locks while another runner prepares the journal.
Every historical journal row is checked, including earlier rows; a hash absent
from the release refuses. Only `MIGRATION_EXPECT_PENDING` pins the ordered pending
list: missing, extra, reordered and changed tag/hash entries then all refuse,
including a changed list between the two transactions. Other options do not pin
that list. Before fencing an unfenced legacy journal, the runner takes its
exclusive table lock within the fence wait limit and compares its rows with the
post-advisory-lock preflight snapshot. A change refuses before fencing or copying.

The identity uses the configured connection target and the database name verified
by `current_database()`. A different server-reported database name refuses. The
host and port are not verified server-side. A pooler alias in front of the same
database gives a different configured target and therefore a different fingerprint.

The opt-in permission policy is deliberately conservative: journal preparation
needs `USAGE` on `public`, `CREATE` there when creating the journal, and ownership
(including inherited membership) of an unfenced legacy journal. Pending
migrations additionally require ownership of relations in non-system schemas,
`CREATE` on the database, `USAGE`/`CREATE` on those schemas, `INSERT` on an existing
current journal and `USAGE` or `UPDATE` on its serial sequence when present. A read-only role
can pass when the prepared journal has nothing pending. A superuser passes
these catalog checks. This is not a SQL privilege simulator: migrations
that access foreign objects or privileged extensions can still fail during
execution. The preflight does not grant anything or change deployment settings.

Timeout budgets are transaction-local in both transactions. They are ceilings
re-applied at chunk boundaries and before the journal insert. At those points,
a shorter positive session timeout, including one set by a migration with
`SET LOCAL`, stays shorter; zero (unlimited), a looser value or a reset to a
looser default is capped. A migration that raises a timeout inside one chunk
keeps its own value until the next boundary; the runner does not scan or reject
migration SQL. During advisory and fence waits, `lock_timeout` temporarily
replaces the session value with the smaller of the runner wait limit and the
configured lock budget, if any. Without a statement budget, `statement_timeout`
is zero during those waits, as on the default path.

A refusal prints one line and exits 1. Identity, role, pending-list, journal and
privilege refusals in the first transaction, including the locked legacy-row
comparison, leave the legacy journal untouched by this run. A timeout or another
failure in that transaction also rolls back its journal preparation. The same
checks can refuse in the second transaction, after the journal step has committed;
lock-wait refusals, timeouts, privilege failures and migration failures there do
not undo the earlier fence, journal creation or row copy. PostgreSQL sequence
increments are not transactional. Run one operator-controlled migration at a
time; the checks do not exclude arbitrary concurrent DDL by other sessions.

### Buyer timeline index build

Deploy `0177_buyer_order_mail_index.sql` on its own before deploying
`0189_buyer_conversations.sql`. Confirm the index deploy has committed on the
target database before starting the conversation-table deploy. Do not release
the two migrations together on a database serving the application: the
migrator runs all pending migrations in one transaction.

Schedule the index deploy during a quiet outbox window. The regular index
build blocks writes to `email_outbox` until the migration commits; reads can
continue. Order, member and contact rows are not locked by the build, but any
write that also enqueues an outbox row in the same transaction (for example,
checkout, shipping or refund notices) waits until the migration commits. The
local benchmark was about 2.4 seconds per million rows for the index build
alone. Allow time for lock acquisition, commit, and write traffic to catch up.
Both migrations are additive and remain after an application rollback.
See [Member erasure](member-erasure.md#after-a-rollback-to-a-release-without-buyer-conversation-erasure)
for the repair needed after erasures on an older release.

### Sales-link catalogue metadata

Migration `0180_sales_link_variants` adds nullable metadata columns. On an
application rollback, leave the columns and their pair constraint in place;
older releases omit them when writing sales links, so existing values survive.

### Upgrade from the drizzle schema

Earlier releases kept the journal in `drizzle.__drizzle_migrations`. On such a
database the first run's journal step fences the old table (see
[journal fence](#journal-fence)), creates `public.__drizzle_migrations` and
copies every row with its `id`, `hash` and `created_at`, in `id` order, and
commits all of it before it applies anything. The operator sees `Migration
journal moved to public.__drizzle_migrations (<n> row(s) copied from
drizzle.__drizzle_migrations)`, then `Fenced drizzle.__drizzle_migrations with
check constraint migration_journal_moved_to_public; an earlier release's
migrator can no longer record a migration there`, then `Migrations applied (<n>
new)`. A later run prints the `Fenced` line only when it adds a missing fence
(a database moved before the fence existed, or a fence dropped since), and
otherwise only the last line. A run that dies in the journal step leaves the
database as it was and the next run copies again; a run that dies in a
migration keeps the moved and fenced journal but nothing of its migrations, and
the next run applies them without copying again. The `drizzle` schema stays in
place; later runs only fence its journal when the fence is missing and compare
it with the public one, and dropping it is a separate decision that a later
migration can make as written.

When both tables exist, `public.__drizzle_migrations` is authoritative. The
public table only appears in the same commit as the complete copy and the
[journal fence](#journal-fence), and every later run of this runner records
migrations there alone, so the old table can only fall behind. A hotfix that
adds a migration is therefore cut from this release or a later one, never from
an older one: an older release's migrator can no longer record a migration.
Before it applies anything, the runner checks that the old table holds no row
newer than the newest public row and no hash the public table lacks; otherwise
it refuses, as described under [diverged journals](#diverged-journals).

When the database has application tables in `public` but neither journal — a
database restored or copied without its journal — or an empty public journal,
the runner refuses with `The database has <n> application table(s) but no
migration journal, so migration 0000 would run against existing tables.` and
changes nothing. Recover by restoring the database together with its journal,
or start again from an empty database. The `vercel-build` pre-check refuses the
same case earlier with a pointer to [staging](staging.md#troubleshooting).

### Journal fence

An earlier release's migrator takes no lock and records migrations only in
`drizzle.__drizzle_migrations`; started next to this runner, for example by a
hosted-platform build of an older branch, it could apply the same migration a
second time. Every run that finds the old table therefore makes sure it carries
the check constraint `migration_journal_moved_to_public`, in the same
transaction as the copy:

```sql
ALTER TABLE drizzle.__drizzle_migrations
  ADD CONSTRAINT migration_journal_moved_to_public CHECK (false) NOT VALID;
```

`NOT VALID` keeps the rows already there; every row inserted afterwards
violates the constraint. The earlier migrator applies all its pending
migrations and their journal rows in one transaction, so its first journal
insert fails and rolls back everything it applied in that run. On a database
moved before the constraint existed, the next run adds it. The constraint
commits in the journal step, before any migration runs, so a failed or
deadlocked migration cannot remove it, and the exclusive lock it needs on the
old table is held only for that short step; readers of the old table, such as
the previous release's health check, are not held up while migrations run.
The statement waits at most 3 seconds for that lock. When an open transaction
that read or wrote the old table, for example an earlier migrator part-way
through its run or an operator's `BEGIN` in `psql`, holds it longer, the run
refuses with `Another session kept drizzle.__drizzle_migrations in use for more
than 3000 ms, so this run could not fence it. Nothing was changed. Run the
migration again`; end that transaction or wait for it, then run the Job again.
Deleting rows from
the old table still works, so the reconciliation below and a later migration
that cleans the old table up are unaffected.

What the operator of an earlier release sees after the move:

- With nothing pending (its newest migration is already in the old journal),
  its migrator succeeds and applies nothing, as before.
- With a migration pending, its migrator fails and nothing it ran is kept. The
  error is either the failure of a migration statement whose effect is already
  in the database (for example `relation "…" already exists` or `column "…" of
  relation "…" already exists`) or, when the statements succeed, `new row for
  relation "__drizzle_migrations" violates check constraint
  "migration_journal_moved_to_public"`. On the hosted platform this fails the
  build of that deployment. Cut the change from this release or a later one
  instead.

Adding the constraint needs ownership of the old table: the migration role
must own it or be a member of the role that does, which holds when the same
role ran the earlier migrator. Otherwise the runner refuses with
`drizzle.__drizzle_migrations belongs to <owner>, not to <role>, so this run
cannot stop an earlier release's migrator from writing to it.` and changes
nothing. Run the migration Job once as the owner, or have the owner run the
statement above and run the Job again; with the constraint present the runner
needs only `USAGE` on schema `drizzle` and `SELECT` on the old table.

### Diverged journals

An earlier release's migrator that wrote the old journal while it had no fence,
for example a hotfix cut from an older commit or an older branch migrated
against a shared development database, recorded what it applied only in
`drizzle.__drizzle_migrations`. This runner would then see the same file as
pending and apply it a second time. It refuses instead; a refused run keeps
nothing, so the fence is added by the first run after the reconciliation:

```text
drizzle.__drizzle_migrations holds 1 row that public.__drizzle_migrations lacks, so an earlier release's migrator ran after the journal moved: id 155 (created_at 1790000000000, hash 1a2b3c4d5e6f, is migration 0154_example of this release). Nothing was applied, because this run could repeat those migrations. Reconcile the two journals as described in docs/deployment-environments.md#diverged-journals.
```

The message names up to ten rows by `id`, `created_at` and the first twelve
characters of the hash, and says for each whether its hash belongs to a
migration of the release being migrated. Reconcile as the migration role, with
the Job stopped:

1. A row that `is migration <tag> of this release` was applied from the same
   file. When every migration of this release that is older than that row is
   already in `public.__drizzle_migrations`, record it there and run the Job
   again:

   ```sql
   INSERT INTO public.__drizzle_migrations (hash, created_at)
   SELECT hash, created_at FROM drizzle.__drizzle_migrations WHERE id IN (<ids>);
   ```

   When an older migration of this release is still missing from the public
   journal, recording the row would make the runner skip it, because the
   pending rule compares timestamps; treat the row as in step 2 instead.
2. A row that `matches no migration of this release` records a change this
   release does not know. Either ship that migration file unchanged in the
   release and continue with step 1, or undo its changes by hand (or restore
   the backup taken before it ran), then delete the row:

   ```sql
   DELETE FROM drizzle.__drizzle_migrations WHERE id IN (<ids>);
   ```

Run the Job again after either step; it prints `Migrations applied (<n> new)`
once the journals agree.

### Rollback

The previous release reads and writes only `drizzle.__drizzle_migrations`,
which keeps the rows it held when this release moved the journal. Two previous
releases can exist, and they report the old journal differently:

- The release before the container changes, whose readiness does not count
  migrations: `/api/health/ready` only checks that the database answers, so it
  answers `200` whatever the journal holds; only
  `/api/health` reads the old journal, as `appliedMigrations` and
  `schemaCurrent`. Its migrator runs in the hosted-platform build, so a failing
  migrator fails that deployment's build.
- The release with the container changes, whose readiness counts migrations:
  `/api/health/ready` reads the old journal and answers `503` with `Database migrations are behind this
  release: <applied> of <expected> applied` while the old journal holds fewer
  rows than that release ships, `0` when the old journal is missing.

Redeploying either previous release is safe only when both of these hold:

- The old journal covers every migration the previous release ships: the
  previous release had migrated this database to its own last migration before
  this release moved the journal. Check it as the migration role; the result
  must be at least the `when` of the last entry in the previous release's
  `drizzle/meta/_journal.json`:

  ```sql
  SELECT created_at FROM drizzle.__drizzle_migrations
  ORDER BY created_at DESC LIMIT 1;
  ```

- The migration role has `CREATE` on the database, as on managed Preview
  databases. The previous release's migrator first issues
  `CREATE SCHEMA IF NOT EXISTS drizzle`, and PostgreSQL checks that privilege
  before it checks whether the schema exists, so without it the migrator fails
  on its first statement with `permission denied for database` even though the
  schema exists.

Then the previous release's migrator applies nothing, the
[journal fence](#journal-fence) is never reached, `/api/health` reports
`schemaCurrent: true`, and the readiness of the release with the container
changes answers `200`. Migrations this release applied after the move stay in
place, as with any forward-only rollback, and remain recorded only in the
public journal.

A previous release that predates migration `0163_change_proposals` refuses
every propose-mode shop management key with `401 Invalid API key`, because
such a key is stored under a hash in a separate propose-mode domain that the
previous release never computes; it never gains live write access. Direct-mode
keys keep working, and pending change proposals stay in their tables until the
roll forward, so the retreat needs no purge (see
[shop management keys](shop-management-keys.md#rollback)).

Every other database is fix-forward only; ship a fix from this release or a
later one instead of redeploying the previous release:

- A database this runner initialised from empty has no `drizzle` schema. The
  previous release's migrator, given `CREATE` on the database, creates the
  schema and an empty old journal, then fails on migration `0000` with
  `relation "…" already exists`; without `CREATE` it fails with `permission
  denied for database`. The release before the container changes then fails its
  build at the migrator; if it serves anyway, its readiness answers `200` and
  `/api/health` reports `schemaCurrent: false` with `appliedMigrations` `0`
  (`null` without `CREATE`, because the old journal does not exist). The
  readiness of the release with the container changes answers `503` with
  `Database migrations are behind this release: 0 of <expected> applied`. The
  empty old journal it leaves behind gets the fence on the next run of this
  runner.
- An older backup restored and then upgraded by this runner keeps the older
  watermark in the old journal; the migrations this runner applied are recorded
  only in the public journal. The previous release's migrator sees them as
  pending and fails, either on a statement whose effect is already there (for
  example `column "…" of relation "…" already exists`) or on the fence, and
  keeps nothing. The release before the container changes fails its build at the
  migrator, and its `/api/health` reports `schemaCurrent: false` while its
  readiness answers `200`; the readiness of the release with the container
  changes answers `503` with `<applied> of <expected> applied`, counting the
  rows of the older watermark.
- A database moved with the [cutover dump](#cutover-dump) below has no
  `drizzle` schema, which puts it in the first case.

### Cutover dump

Take the dump for a move to another PostgreSQL only after this release has
migrated the source, so the journal is in `public`, and leave the old schema
out:

```bash
pg_dump --format=custom --no-owner --no-acl --exclude-schema=drizzle
```

Restore it as the role that owns schema `public`; the next migration run
applies nothing. A dump taken before the upgrade carries the journal only in
the `drizzle` schema, which a role without `CREATE` on the database cannot
restore, and leaving that schema out of such a dump produces a database the
runner refuses.

After the restore, and before the application serves from the new database,
rotate the [order change feed epoch](#order-change-feed-after-a-move-or-restore).

### Order change feed after a move or restore

Order change feed cursors (`GET /api/orders/changes`) carry the epoch stored in
`order_feed_epoch` and positions that are valid only on the database that
issued them. A dump, a restore point or a backup copies the epoch, so after
moving to another PostgreSQL or restoring an earlier state, rotate it once with
the target database's `DATABASE_URL`:

```bash
DATABASE_URL='<target database URL>' pnpm run orders:rotate-feed-epoch
```

It prints `{"epoch":"<new epoch>"}`. Every cursor issued before then is
answered with `feed_cursor_reset` (HTTP 409) and a fresh cursor, and each shop
backend resyncs once from the order list. A cursor whose position the database
has not reached yet is answered with a reset for its own workspace without
changing the epoch, and a restore to an earlier state can leave older cursors
that look valid, so the command is part of every move and restore.

Creating a Neon branch from a parent and resetting a branch from its parent
both copy the parent's epoch together with its order changes. Every Vercel
build whose `APP_ENV` is exactly `preview`, `staging` or `development`, whose
deployment is not production and whose database guard allowed the database
therefore runs `pnpm run orders:rotate-feed-epoch` right after `db:migrate`, and
logs `vercel-build: rotating the order feed epoch of this non-production
database`. Any other `APP_ENV`, an absent or empty one, a misspelt one,
`production`, a `VERCEL_ENV` of `production`, or a database the guard only
warned about keeps the epoch and logs `vercel-build: order feed epoch kept
(<reason>)`. A branch created or reset from its parent outside a build, for
example from the Neon console before a manual test against it, is rotated by
hand before anything follows its feed:

```bash
DATABASE_URL='<branch database URL>' pnpm run orders:rotate-feed-epoch
```

Keep the serverless runtime region and the database region colocated; moving
either side requires moving both. Deployed tenant resolution uses `X-Tenant`
until a wildcard base domain is attached.

Every environment sets `DATABASE_URL`, `DB_DRIVER=node-postgres`,
`APP_BASE_URL`, `APP_BASE_DOMAIN`, production-grade secrets,
and the applicable payment, e-mail, and KSeF configuration. Serverless Vercel
deployments set `AUTH_TRUSTED_PROXY_HEADER=x-vercel-forwarded-for`; Kubernetes
deployments follow the [Kubernetes proxy contract](kubernetes.md#client-address).
Production additionally sets `APP_ENV=production`, `NODE_ENV=production`,
secure cookies, real payments, production KSeF, and cron secrets. Preview and
staging values must never reuse production credentials.

The database client rewrites `sslmode=require`, `sslmode=prefer` and
`sslmode=verify-ca` in `DATABASE_URL` to `sslmode=verify-full`, so a connection
string copied from a provider console still validates the server hostname. An
explicit `sslmode=disable` is left untouched for local development.

Vercel sets `NODE_ENV=production` on Preview deployments as well, so `NODE_ENV`
cannot decide the boot posture on its own. `APP_ENV` names the environment:
`preview` and `staging` are the only values that relax the production
validations, and any other value — including an absent one — keeps the strict
posture. Preview and staging must therefore set `APP_ENV` explicitly, or they
boot as production and are held to production KSeF and production secrets.

A preview deployment answers on a generated URL that no project-level
`APP_BASE_URL` can name, so browser requests to it carry an origin the auth
provider would reject. Outside production the platform-provided `VERCEL_URL`
and `VERCEL_BRANCH_URL` therefore join the trusted auth origins as HTTPS
origins. Production keeps the configured origins only.

## Verification and promotion

Run the remote attestation manually against an existing deployment. Supplying
`EXPECTED_SHA` is mandatory for promotion even though the script accepts an
omitted value:

```bash
BASE_URL=https://deployment.example \
SMOKE_TENANT=acme \
EXPECTED_SHA="$(git rev-parse HEAD)" \
pnpm run smoke:remote
```

The command checks the health/database/SHA attestation, the public offer API
using the tenant header, and the public web page. It does not mutate deployed
data. With `PROD_SMOKE_DELIVERY` unset or `hosting`, `prod-smoke` keeps successful
GitHub `Production` deployment statuses and manual `workflow_dispatch` as its
triggers; scheduled ticks skip both jobs before credentials. Hosting dispatch
still permits an empty expected SHA, which skips the match and is not promotion
evidence. With `PROD_SMOKE_DELIVERY=cluster`, provider events skip and ten-minute
polling measures verified served commits until a current pass marker exists.
Manual cluster dispatch requires the full lower-case `expected_sha`; use `main`
and the canonical tenant origin for a production measurement. Neither publishing
a release nor approving a rollback starts smoke or deploys anything. See
[trigger semantics and limits](observability.md#post-deploy-remote-smoke).
The workflow may
reseed the demo tenant before the probe when its operator-secret and host
checks pass, so the workflow as a whole is not read-only.

The `staging-smoke` workflow runs `smoke:staging` on pushes to `staging`, on a
daily schedule, and on manual dispatch. Push runs wait for the pushed SHA;
scheduled runs and manual dispatch without an expected SHA probe whatever the
host serves. The bypass secret of the retired serverless staging is still
required: without it a run that targets the staging host fails without measuring
it. These are automated post-deployment
monitors that do not block a deployment; they are not substitutes for the
owner-approved promotion or its retained manual SHA attestation.

A read-only GitHub API reading of the live repository rulesets on 2026-11-12
showed that `main-protection` (20889929) and `staging-gates` (20889930) are
active and require pull requests and status checks on `main` and `staging`. The
main rule requires one code-owner approval, dismisses stale approvals, requires
last-push approval and resolved review threads, and permits merge commits only.
Staging requires zero approvals and merge commits only. Both branches must
require up-to-date status checks and resolved review threads. Two live gaps
remain open: main has `strict_required_status_checks_policy=false`, so it does
not require branches to be up to date, and staging has
`required_review_thread_resolution=false`, so it does not require resolved
review threads; the requirements are not waived. The reading is not owner
evidence: the production-promotion wall stays procedural until the owner records
the live rules under
[go-live item 16](go-live-checklist.md#16-production-branch-and-approval-wall).

The staging smoke also requests a magic-link sign-in for the seeded tenant
member without reading or following the link, then polls that member's own
staging-only send evidence with the member's session for up to 90 seconds. The
`auth-mail-serverless` check passes only when the member's latest redacted
platform auth send log settles as `sent`. The log must have been created no
earlier than 30 seconds before the request; that allowance covers clock
differences, so a sign-in mail from just before the run can also satisfy the
check. `sent` means that the mail transport accepted the message, not that it
reached the mailbox; on staging the transport is the in-cluster mail sink. The
read needs no operator secret. On a deployment whose `APP_ENV` is not `staging`,
an authenticated and authorized request with a valid `since` gets 404.

Before a serverless deployment on Vercel, confirm
`NODEJS_HELPERS=0` is set for the target environment. Vercel project linkage,
environment provisioning, and deployment require the operator to authenticate
with that hosting provider. Kubernetes production releases follow the
[signed release guide](promotion.md#runbook) rather than the Vercel build path.
