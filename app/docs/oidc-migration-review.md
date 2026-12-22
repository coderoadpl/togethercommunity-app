# OIDC migration review

## Reviewed artifact and provenance

`0204_oidc_provider.sql` is the unchanged SQL previously reviewed as
`0197_oidc_provider.sql`. SHA-256:
`c4bb188292dd85a324068a9736881258ceb70790a23442959bf884ff31cdc4f7`.
The filename and journal position changed; the SQL bytes did not.

This record carries forward the independent read-only review on commit
`02c2902299f55a05dc9637fc5e297872ed1826da`, posted on 2026-12-17 in
[PR #633](https://github.com/coderoadpl/togethercommunity-app/pull/633#issuecomment-7809195393).
That record states that its reviewer wrote neither the migration nor the
provider. It resolves the uncertainty with conditions, not unconditional
execution clearance. The reviewer identity and served model are not recorded
there. This document is not a new independent review of the refreshed branch.

Keep `unknown-needs-review`, without `historical`, in the release-class registry
and snapshot. The detector cannot classify the standalone added checks; dropping
constraints alone already requires a window. Do not weaken the detector or class.

## Scheduling conditions

Run this migration alone in a planned quiet window on any serving database,
with the provider disabled. Commit all predecessor migrations first. Number
`0204` follows the current integration base through `0203` and is provisional;
assign the final contiguous number in the serialized merge queue. Keep the
filename, journal index and tag, release-class snapshot and schema fingerprint
consistent after a renumber. Do not add placeholders or bypass migration lint.

Before execution, verify the target, privileges, committed predecessor journal,
and exactly one pending tag with the reviewed hash. Measure registry row counts
and heap/TOAST sizes; rehearse with representative data and latency. Inspect open
transactions, lock queues and write rates on the five existing tables below.
Drain conflicting traffic, budget commit and catch-up time, and record a restore
point. Set tested positive lock and statement timeouts, with the lock timeout
shorter, and monitor blockers against an agreed total pause limit. Per-statement
limits do not bound the whole transaction. On failure verify rollback and journal
state, remove contention and reschedule; the runner does not retry automatically.

The owner's [2026-12-17 decision](https://github.com/coderoadpl/togethercommunity-app/pull/633#issuecomment-7812455628)
approves the dormant scope and staging execution of the reviewed SQL. It does
not authorize provider enablement, live credential issuance, client activation
or production execution. The changed sequence and refreshed head still require
the repository's review and merge gates. Production promotion needs its own
approval and the conditions above in its pre-promotion check.

## Lock and work analysis

Line numbers refer to the unchanged SQL. Locks persist until transaction end.

| Lines | Target | Strongest effective locks and work |
| --- | --- | --- |
| 1–9 | `sign_in_clients` | AccessExclusive on registry, ShareRowExclusive on `user`; five nullable columns, dropped checks, proof check validation. |
| 11–28 | `sign_in_clients` | AccessExclusive; second scan validates lifecycle, arrays and regular expressions. |
| 30–35 | `sign_in_client_events` | AccessExclusive on events, ShareRowExclusive on `user`; two nullable columns, dropped checks, detail check validation. |
| 37–39 | `sign_in_client_events` | AccessExclusive; second scan validates kind and actor together. |
| 41–47 | `oauth_subjects` | AccessExclusive on empty new table, ShareRowExclusive on `tenants` and `user`; empty primary and unique indexes. |
| 49–58 | `oauth_grants` | AccessExclusive on empty new table; ShareRowExclusive on `tenants`, `user` and the already locked registry. |
| 60–76 | `oauth_authorization_requests` | Same, with ShareRowExclusive on `session`. |
| 78–93 | `oauth_authorization_codes` | Same parent locks as authorization requests. |
| 95–106 | `oauth_access_tokens` | AccessExclusive on empty new table; ShareRowExclusive on `tenants`, `user` and registry. |
| 108–124 | Nine indexes | Empty index scans under the new tables' retained AccessExclusive locks. |

There is no heap rewrite. There are four validation passes across the two
registry tables. New foreign keys start from null references or empty tables,
so they do not scan existing parents. AccessExclusive blocks plain reads;
ShareRowExclusive permits plain reads but conflicts with ordinary writes. A
waiting lock can queue later conflicting traffic. Account, workspace and session
writes can therefore pause until commit; the separate `account` table is not a
foreign-key target.

The runner prepares its journal separately, then applies every pending file
above the timestamp watermark in one advisory-locked READ COMMITTED transaction.
Breakpoints do not commit. A later wait or pending migration extends earlier
lock holds. The advisory wait and legacy-journal fence do not bound DDL waits.

## Compatibility and rollback

Existing pending and retired rows satisfy the new checks: new proof/actor/detail
columns start null, old event kinds and `direct_owner` remain allowed, and no
backfill is needed. The previous registry adapter names its projection columns;
pending creation, reads, versioned rotation, retirement and scoped deletes remain
compatible. Workspace and client deletes cascade to OAuth rows.

The frozen `4850db01e` application cannot parse active client rows. Reads fail and
retirement rolls back when its response parser sees active metadata. Applying
SQL alone does not create active rows. Do not activate until older processes
have drained and the old binary is no longer a rollback target. After activation,
keep the current binary with `OIDC_PROVIDER=disabled` and fix forward, or obtain
an explicit active-client rollback plan. The flag does not change stored states
or revoke relying-party sessions.

Migrate before serving the new version. Even the provider-disabled registry
reads new proof columns; skipped migration or stale restore is incompatible.
After commit leave schema and journal in place. Reversing SQL would lose proof,
audit, subject, grant, request, code and token data. A restore loses later writes
and needs the documented order-feed epoch procedure.

## Evidence boundaries

The linked historical review reports PostgreSQL 16.15 experiments, including a
600 ms contention timeout with rollback, unchanged heap identifiers, old-adapter
operations, active-row refusals and stale-schema failures. Its successful run
was 84.42 ms overall and 50.40 ms from first ALTER through commit. These are
historical measurements, not measurements of this refresh or production forecasts.

The refresh independently preserves the SQL hash and runs database integration
and frozen-adapter rollback tests on isolated PostgreSQL 16.16. Current test and
CI results are recorded in the pull request; they do not replace the required
independent cross-family security review of its final head.
