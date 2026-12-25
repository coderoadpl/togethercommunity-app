# Surface assignments migration review

## Reviewed artifact

The reviewed SQL is `0206_surface_assignments.sql`, SHA-256
`01c4d3eee27d04b2347923e7f79c0e5d66a876f7488496fc5835b396d8023313`.
A renumber in the merge queue may change the filename and journal position,
never the SQL bytes. "Previous release" means the code at `5d6d32b9c`, whose
last migration is `0205`; compatibility with an older release is not determined.

The declared class stays `unknown-needs-review`. The detector cannot classify
`CREATE TABLE IF NOT EXISTS` or a top-level `WITH ... INSERT`.

**Proposed class: `window`.** The migration holds a lock that stops every write
to `tenants` and `tenant_domains` while a backfill of data-dependent length
runs, and a domain verified by the previous release after the backfill gets no
assignment (see "Compatibility and rollback"). The detector minimum is stronger,
so declaring this class would first need a tested detector rule. The proposal is
not a decision and does not authorize execution.

## Scheduling conditions

The runner applies every pending file in one transaction. If other migrations
are pending with this one, its locks last until the last of them commits. See
[release preparation](release-preparation-0212-0216.md#one-run-one-transaction).

Before execution, record the results of these queries. They return counts only.

```sql
SELECT count(*) AS existing_tables
FROM (VALUES ('surface_assignments'), ('surface_assignment_events')) AS t(name)
WHERE to_regclass('public.' || t.name) IS NOT NULL;

SELECT count(*) AS domain_rows FROM tenant_domains;

SELECT count(DISTINCT tenant_id) AS workspaces_to_assign
FROM tenant_domains WHERE kind = 'custom' AND verified = true;

SELECT count(*) AS workspaces_with_a_tie FROM (
  SELECT tenant_id FROM (
    SELECT tenant_id, rank() OVER (
      PARTITION BY tenant_id
      ORDER BY date_trunc('milliseconds', COALESCE(verified_at, created_at))
    ) AS place
    FROM tenant_domains WHERE kind = 'custom' AND verified = true
  ) ranked WHERE place = 1 GROUP BY tenant_id HAVING count(*) > 1
) ties;
```

- `existing_tables` must be 0. `IF NOT EXISTS` accepts an existing table of any
  shape: the run then either fails at a later statement or keeps that shape.
- `workspaces_to_assign` is the number of `main` rows and of events the backfill
  writes on empty tables.
- `workspaces_with_a_tie` counts workspaces whose earliest verified domains share
  one millisecond. There the backfill orders the names by UTF-8 bytes, while the
  previous release uses `localeCompare`, so the canonical domain can change.
  Compare the two for each such workspace before the run.

Avoid domain verification, domain removal and workspace changes from the start
of the run until all processes of the previous release have stopped. Avoid saves
of public content until the run has committed; the lock section says why. Set
tested lock and statement timeouts, with the lock timeout shorter. On failure
verify the rollback and the journal; the runner does not retry automatically.

## Lock and work analysis

Line numbers refer to the unchanged SQL. Locks persist until transaction end.

| Lines | Target | Strongest effective locks and work |
| --- | --- | --- |
| 1–8 | `surface_assignments` | AccessExclusive on the empty new table; ShareRowExclusive on `tenants` and `tenant_domains` for the foreign keys. No scan of either parent. |
| 10 | `surface_assignments` | Index on the empty new table. |
| 12–23 | `surface_assignment_events` | AccessExclusive on the empty new table; ShareRowExclusive on `tenants`, already held. |
| 25 | `surface_assignment_events` | Index on the empty new table. |
| 27–47 | Backfill | Reads and sorts the verified custom rows of `tenant_domains`; inserts into the two new tables; key-share row locks on the referenced workspaces and domains. |

While ShareRowExclusive is held on `tenants` and `tenant_domains`:

- plain reads, inserts into other tables that reference a workspace, and row
  locks continue, with one exception: a `FOR UPDATE` lock on a workspace that the
  backfill has assigned waits until the commit;
- every insert, update and delete on the two tables waits. This includes workspace
  creation, settings and branding saves, organization changes, sender settings,
  saves of public content, and adding, verifying, checking or removing a domain.

In the previous release, linking a workspace to an organization or unlinking it
takes that `FOR UPDATE` lock and then updates the workspace. If it takes the lock
before the backfill reaches the workspace, the two can deadlock: either the run
rolls back or the organization change fails. The job that claims KSeF submissions
takes the same lock but skips an assigned workspace until the commit.

**Saves of public content can fail halfway.** In the previous release they also
raise the content version in `tenants`. This concerns published products and their
prices, the checkout consents of any product, publicly visible courses, archiving
or restoring any course, preview lessons and publicly readable spaces. A direct
staff save raises the version in a separate write after the content. If that write
times out, the request fails although the content is saved, and the version stays
old. Public offer, navigation and course responses build their cache tag from it,
so a client can keep an earlier copy until a later write, such as a settings save,
raises the version. An approved change proposal writes both in one transaction and
rolls back as a whole. This paragraph was read from the code; the application was
not run.

No existing table is rewritten. The duration depends on the number of rows in
`tenant_domains` and of workspaces with a verified custom domain, on the wait for
open write transactions on the two tables, and on later files in the same run.

## Data changes

No existing row is updated or deleted. For each workspace with a verified custom
domain, the backfill inserts one `main` assignment for the earliest one, by
verification time (creation time when that is empty) cut to the millisecond, then
by the UTF-8 bytes of the name. It also inserts one event with the id
`surface-main-backfill:<workspace id>` and no actor. A workspace with that event
or with a `main` row is skipped. Other roles are never assigned.

## Compatibility and rollback

**Previous release after the migration: works, with a gap.** It neither reads nor
writes the new tables and still computes the canonical domain itself.
- A domain it verifies after the backfill gets no assignment. The new release
  then answers with the platform address for that workspace, because it no longer
  falls back to the earliest verified domain.
- A `main` domain it removes takes the assignment with it through the foreign
  key, without an event and without a successor.

`0209` repairs both cases only if it runs after they happen; see
[its review](surface-main-first-verified-migration-review.md). After all processes
of the previous release have stopped, count the workspaces left without `main`:

```sql
SELECT count(DISTINCT d.tenant_id) AS workspaces_without_main
FROM tenant_domains d
WHERE d.kind = 'custom' AND d.verified = true AND NOT EXISTS (
  SELECT 1 FROM surface_assignments a
  WHERE a.tenant_id = d.tenant_id AND a.role = 'main'
);
```

A workspace that cleared `main` on purpose is counted too. Repair the others with
`tenant surfaces set main <domain>`; see [custom domains](custom-domains.md).

**New release before the migration: does not work.** Resolving a workspace's
address reads `surface_assignments`, including the columns added by `0215`. The
`schema-gate` container in `deploy/k8s/base` holds a new pod until the journal
has the release's last migration. Whether other hosting has such a gate is not
determined here.

**Rollback to the previous release** leaves both tables, their rows and the
journal in place, and needs no SQL. The previous release ignores the assignments:
a workspace that chose another `main`, or gave a surface its own domain, returns
to its earliest verified domain in links and e-mail. The gap above opens again,
and `0209` does not run a second time. Dropping the tables would lose the choices
and their history.

## Evidence boundaries

A rehearsal on PostgreSQL 16.15 with synthetic rows (5,000 workspaces and 12,000
domains, 8,000 of them verified) confirmed the locks, the operations that wait
and continue, and unchanged heap identifiers. The migration took 205 ms, 176 ms of
it in the backfill. An existing `surface_assignments` table of another shape made
the run fail and roll back. These are rehearsal measurements, not forecasts.

A second rehearsal on the same version, with 20 synthetic workspaces and
hand-written statements instead of the application, confirmed the `FOR UPDATE`
wait, the skipped workspace, a timed-out version update that left an earlier
committed row in place, and one deadlock, in which the organization change failed.

The behavior of the two releases was read from their code, not run side by side.
Row counts, traffic and open transactions of any deployment are not determined.
