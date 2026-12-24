# First verified main domain migration review

## Reviewed artifact

The reviewed SQL is `0209_surface_main_first_verified.sql`, SHA-256
`b93ff5285d5a6a7e6f97ce7aef117f999d7d009fbc40d73e13405ef14ad3d1db`.
A renumber in the merge queue may change the filename and journal position,
never the SQL bytes. "Previous release" means the code at `5d6d32b9c`, whose
last migration is `0205`; compatibility with an older release is not determined.

The declared class stays `unknown-needs-review`. The detector cannot classify a
top-level `WITH ... INSERT`.

**Proposed class: `additive-safe`.** The migration changes no schema, blocks no
ordinary read or write except the removal of a workspace or domain it has just
assigned and organization changes of such a workspace, and writes at most one row
and one event per workspace, into tables the previous release does not use. This
holds only when `0206` is already applied or runs before it in the same
transaction. The detector minimum is stronger, so declaring this class would first
need a tested detector rule. The proposal is not a decision and does not authorize
execution.

## Scheduling conditions

`0206` must come first; without its tables the statement fails. When both run in
one transaction, this migration inserts nothing: `0206` has assigned every
eligible workspace, and its lock keeps out new domain writes until the commit. It
has an effect only on a database where `0206` was committed earlier.

On such a database, record the result of this query before execution. It returns
counts only and fails if `0206` has not been applied.

```sql
SELECT count(*) AS workspaces_to_assign,
  count(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM surface_assignment_events e WHERE e.tenant_id = w.tenant_id
  )) AS assigned_before
FROM (
  SELECT DISTINCT d.tenant_id FROM tenant_domains d
  WHERE d.kind = 'custom' AND d.verified = true AND NOT EXISTS (
    SELECT 1 FROM surface_assignments a WHERE a.tenant_id = d.tenant_id
  )
) w;
```

- `workspaces_to_assign` is the number of `main` rows and events to be written.
- `assigned_before` counts those that already had an assignment and have none now.
  The statement cannot tell a domain removed by the previous release from a `main`
  cleared on purpose, and **assigns `main` again in both cases**. If the count is
  not 0, review those workspaces first and clear `main` again afterwards where it
  was intended.

## Lock and work analysis

Line numbers refer to the unchanged SQL. Locks persist until transaction end.

| Lines | Target | Strongest effective locks and work |
| --- | --- | --- |
| 1–11 | `tenant_domains`, `surface_assignments` | AccessShare; reads and sorts the verified custom domains of workspaces without an assignment row. |
| 12–20 | `surface_assignments` | RowExclusive; inserts, with key-share row locks on the assigned workspaces and domains. |
| 21–25 | `surface_assignment_events` | RowExclusive; inserts, with a key-share row lock on the workspace. |

Reads and ordinary writes on all four tables continue, with exceptions for a
workspace or domain that has just been assigned. Deleting either waits until the
commit. So does a `FOR UPDATE` lock on such a workspace, which the previous release
takes when it links a workspace to an organization or unlinks it. The job that
claims KSeF submissions takes the same lock but skips such a workspace until the
commit. If another transaction holds that lock, is deleting such a domain or is
inserting the same assignment, the migration waits for it.

Nothing is rewritten. The duration depends on the number of rows in
`tenant_domains` and of workspaces without an assignment, and on such waits.

## Data changes

No existing row is updated or deleted. For each workspace that has a verified
custom domain and no assignment row for any role, the statement inserts one
`main` assignment with the ordering of `0206`, and one event with the id
`surface-main-first-verified:<workspace id>` and no actor. A workspace with an
assignment for another role but no `main` is not touched.

## Compatibility and rollback

**Previous release after the migration: works.** It does not read the assignments.
A domain it verifies or removes afterwards opens the gap described in the
[`0206` review](surface-assignments-migration-review.md#compatibility-and-rollback),
and this migration does not run a second time.

**New release before the migration: works for this file**, provided the other
migrations of the release are applied: no object is created here. A workspace
that the migration would have assigned answers with the platform address instead of
its own domain until `main` is set.

**Rollback to the previous release** leaves the inserted rows, the events and the
journal in place, and needs no SQL. The previous release ignores them and uses the
earliest verified domain. The rows can be recognized by the event id; deleting them
would leave the new release without a `main` for those workspaces.

## Evidence boundaries

Rehearsals on PostgreSQL 16.15 with synthetic rows confirmed the table locks, no
insert when `0206` ran in the same transaction, and, after an earlier `0206`, one
insert each for a newly verified domain, a removed `main` domain and a cleared
`main`. With 5,000 workspaces, 12,000 domains and nothing to assign, the statement
took 9 ms. While the migration was open, deleting an assigned domain or its
workspace waited; updating them and deleting another domain did not. These are
rehearsal measurements, not forecasts.

A further rehearsal on the same version, with 20 synthetic workspaces and
hand-written statements, confirmed the `FOR UPDATE` wait in both directions and the
skipped workspace. That organization changes and the KSeF job take this lock was
read from the code; the application was not run.

Which deployments applied `0206` before this file is not determined here; read it
from the journal of the target database.
