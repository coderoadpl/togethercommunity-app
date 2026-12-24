# Inline checkout attempts migration review

## Reviewed artifact

The reviewed SQL is `0207_checkout_inline_attempts.sql`, SHA-256
`7e70dc260e075129a06f499b19eaa47f063cbce4fc1722655e71bfa0506ae6b8`.
A renumber in the merge queue may change the filename and journal position,
never the SQL bytes. "Previous release" means the code at `5d6d32b9c`, whose
last migration is `0205`; compatibility with an older release is not determined.

The declared class stays `unknown-needs-review`. The only cause is
`IF NOT EXISTS`: the detector returns `alone` for the same statement without it.

**Proposed class: `alone`.** The migration creates one empty table and takes the
same short lock on `tenants` as `0213` and `0216`, which are declared `alone`. The
proposal is not a decision and does not authorize execution.

## Scheduling conditions

The runner applies every pending file in one transaction. If other migrations
are pending with this one, its lock lasts until the last of them commits. See
[release preparation](release-preparation-0212-0216.md#one-run-one-transaction).

Before execution, record the result of this query. It returns a count only.

```sql
SELECT count(*) AS existing_tables
FROM (VALUES ('checkout_inline_attempts')) AS t(name)
WHERE to_regclass('public.' || t.name) IS NOT NULL;
```

The result must be 0. With an existing table of another shape the migration
succeeds, records itself in the journal and leaves that shape in place, so the
error appears only when a checkout uses the table.

Set tested lock and statement timeouts, with the lock timeout shorter. On failure
verify the rollback and the journal; the runner does not retry automatically.

## Lock and work analysis

Line numbers refer to the unchanged SQL. Locks persist until transaction end.

| Lines | Target | Strongest effective locks and work |
| --- | --- | --- |
| 1–18 | `checkout_inline_attempts` | AccessExclusive on the empty new table with its primary key; ShareRowExclusive on `tenants` for the foreign key. No scan of `tenants`. |

While ShareRowExclusive is held on `tenants`, plain reads, row locks and inserts
into tables that reference a workspace continue. Every insert, update and delete
on `tenants` waits: workspace creation, settings and branding saves, organization
changes and sender settings.

No existing table is scanned or rewritten, so the duration does not depend on row
counts. It depends on the wait for open write transactions on `tenants` and on
later files in the same run.

## Data changes

None. There is no backfill and no existing row is touched.

## Compatibility and rollback

**Previous release after the migration: works.** It has no inline checkout and
neither reads nor writes the table.

**New release before the migration: works in part.** The table is used only when a
checkout request names an attempt id, or when an inline session is retired. Such
a request fails while the table is missing; other checkouts do not reach it. The
public checkout route accepts an attempt id even with `STRIPE_ELEMENTS_ENABLED`
off, so the flag does not remove the dependency; see [payments](payments.md). The
new release also needs later migrations, so migrate before serving it.

**Rollback to the previous release** leaves the table, its rows and the journal in
place, and needs no SQL. The rows hold attempt ids, provider session ids and
timestamps, no buyer name or address. The previous release cannot retire an open
inline session; the session closes when the provider expires it, at most 60
minutes after its claim. Whether the previous release fulfils a payment completed
in such a session is not determined: no test in the repository covers it. The
server refuses the inline flag in production.

This table has no scheduled purge in the reviewed code. A row goes away with its
workspace or with a fixture reseed.

## Evidence boundaries

A rehearsal on PostgreSQL 16.15 with 5,000 synthetic workspaces confirmed the lock,
the operations that wait and continue, and unchanged heap identifiers; the
migration took 8 ms. A separate run confirmed that an existing table of another
shape is accepted without an error. These are rehearsal measurements, not
forecasts.

The behavior of the two releases was read from their code, not run side by side.
Traffic and open transactions of any deployment are not determined.
