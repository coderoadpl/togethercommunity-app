# Release composition for migration 0210

**Status: proposal, not approved.** This is an operator record, not permission to
merge, migrate, deploy, enable the provider or issue credentials.

## Versions and requested decision

**OLD:** finished release 2, `4d972e26d7b4cae23e4a7e369a79abae87908b9c`, through 0209.
**NEW:** `release/3-composition`, containing integration cut
`400f53c671eca21ea80b9ddcf67d61d2af06e09a`, the ordinary merge of finished OLD,
and the scoped repairs recorded in [the repair inventory](release-3-repair-inventory.md).
Only `0210_oidc_provider` is pending; no migration numbered 0211 or later belongs here.

For the later `staging` to `main` promotion, request the owner's personal approval
of the exact promotion head and **production execution of 0210 alone in a planned
quiet window, provider unset, with the controls below**. Approval is not granted.
The [recorded dormant-scope decision](oidc-migration-review.md#scheduling-conditions),
with its conditional staging clause, is not production clearance. Preserve
`unknown-needs-review`, without `historical`; the [review](oidc-migration-review.md)
resolves scheduling conditionally, not by lowering the declared class.
Follow [promotion](promotion.md#runbook), including the restore point and the
hosting-account boundary before merge.

## Work and transaction boundary

The unchanged SQL SHA-256 is
`c4bb188292dd85a324068a9736881258ceb70790a23442959bf884ff31cdc4f7`.
It extends client proof/activation and event metadata and replaces their checks;
creates `oauth_subjects`, `oauth_grants`, `oauth_authorization_requests`,
`oauth_authorization_codes`, `oauth_access_tokens` and their indexes. There is no
heap rewrite or backfill; four validation passes scan the two client registries.

All pending statements and the journal insert share one `READ COMMITTED`
transaction; statement breakpoints do not commit. The runner prepares/fences the
journal in a separate earlier transaction. A wait late in 0210 prolongs its earlier
locks. The runner's advisory-lock budget is not a DDL timeout or a transaction deadline.

## Measured locks

An isolated **PostgreSQL 17.12**, UTC instance on a development worker was used on
2026-12-28. It was initialized for this rehearsal, not an already running database.
All identities and addresses were invented reserved examples. Two populated OLD
schemas contained respectively:

| Dataset | People | Sessions | Workspaces | Pending clients | Client events |
|---|---:|---:|---:|---:|---:|
| Base | 2,000 | 10,000 | 10 | 2,000 | 10,000 |
| Tenfold | 20,000 | 100,000 | 100 | 20,000 | 100,000 |

The client/event counts deliberately exceed an expected dormant registry; production
counts, row widths, storage latency, cache state and contention remain unmeasured.
Three uninstrumented `BEGIN` → unchanged SQL → exact journal insert → `COMMIT`
runs took **36.76–73.54 ms** at base size and **128.04–169.53 ms** at tenfold size.
Other work shared the worker. These are observations, not production promises.

A separate run observed `pg_locks` after each statement. The following are
**conservative upper bounds from the start of the acquiring statement to commit**,
including observation round trips and scheduling delay, not exact acquisition timestamps.
Consequently the smaller instrumented run can be slower than the larger one.
All locks listed below were still granted immediately before commit.

| Existing table | Strongest observed lock | First statement | Base hold upper bound | Tenfold hold upper bound | Effect while held |
|---|---|---:|---:|---:|---|
| `sign_in_clients` | `ACCESS EXCLUSIVE` | 1 | 275.84 ms | 224.88 ms | Every registry read/write waits. |
| `sign_in_client_events` | `ACCESS EXCLUSIVE` | 3 | 217.89 ms | 73.23 ms | Every event read/write waits. |
| `user` | `SHARE ROW EXCLUSIVE` | 1 | 275.84 ms | 224.88 ms | Account inserts/updates/deletes wait; plain reads continue. |
| `tenants` | `SHARE ROW EXCLUSIVE` | 5 | 166.63 ms | 29.27 ms | Workspace writes wait; plain reads and foreign-key checks continue. |
| `session` | `SHARE ROW EXCLUSIVE` | 7 | 161.84 ms | 21.98 ms | Sign-in, sign-out and session refresh writes wait. |
| `public.__drizzle_migrations` | `ROW EXCLUSIVE` | Journal insert | 7.11 ms | 0.24 ms | Ordinary journal insertion; no application table scan. |

The new tables were observed from the migration connection itself, because another
connection cannot resolve their uncommitted catalog rows. This separate instrumented
run measured the following start-to-commit upper bounds, including observation work:

| New table | Strongest lock | Base hold upper bound | Tenfold hold upper bound |
|---|---|---:|---:|
| `oauth_subjects` | `ACCESS EXCLUSIVE` | 19.31 ms | 18.33 ms |
| `oauth_grants` | `ACCESS EXCLUSIVE` | 16.08 ms | 15.25 ms |
| `oauth_authorization_requests` | `ACCESS EXCLUSIVE` | 14.16 ms | 13.93 ms |
| `oauth_authorization_codes` | `ACCESS EXCLUSIVE` | 12.59 ms | 11.74 ms |
| `oauth_access_tokens` | `ACCESS EXCLUSIVE` | 11.04 ms | 9.22 ms |

Their non-concurrent indexes concern only those new empty tables. The domain registries
`tenant_domains` and `sign_in_client_host_reservations` are not altered or backfilled
by 0210. No new exclusive lock on either was observed.

### Work behind the locks

After acquiring all 0210 locks, a separate transaction was deliberately held open
for a 250 ms observation interval. That artificial pause is excluded from the
natural durations above. SQL probes exercised the actual session/account/order
relations and constraints, not just PostgreSQL's conflict matrix.

| Work | Base / tenfold result during the artificial hold |
|---|---|
| Sign-in, inserting a session | Waited for `ROW EXCLUSIVE` on `session`. |
| Sign-out, deleting a session | Waited for `ROW EXCLUSIVE` on `session`. |
| Signed-in read, joining `session`, `user` and `tenants` | Completed in 3.95 / 1.89 ms. A read that also refreshes its session can wait. |
| Existing buyer purchase, inserting a real zero-price order with its foreign keys and triggers | Completed in 4.23 / 6.26 ms. This does not certify external payment-provider latency. |
| New guest account | Waited for `ROW EXCLUSIVE` on `user`; a purchase that needs account creation can therefore wait. |
| Client registry read | Waited for `ACCESS SHARE` on `sign_in_clients`. |

A long transaction holding only an ordinary `SELECT` on `session` or `user` did
**not** block 0210: complete runner executions took 101.52 / 111.68 ms at base size.
A long **writer**, tested separately on both tables at both sizes, did block it.
A `session` writer delayed statement 7 while the two registry locks and the
`user`/`tenants` locks were already held. A `user` writer delayed statement 1 while
`sign_in_clients` was already exclusively locked. Requests can queue behind a
waiting incompatible lock even before the migration obtains it.

## Concrete lock plan

1. Retain release 1's **15 s `lock_timeout`** for the migration role only and use
   **30 s `statement_timeout`**. The longest natural run was 169.53 ms, and the
   observed instrumented hold was below 276 ms; 15 s is ample uncontended headroom,
   not a reason to run amid account/session/workspace writers. A quiet window and
   preflight remain mandatory. If a 15 s sign-in/write pause is unacceptable, stop
   and drain the application and jobs instead of attempting rolling migration.
2. The owner applies the following **one-line SQL statements**, replacing the
   reserved role/database examples with the installation's privately verified
   migration role and database. Each changes defaults for **new connections of
   that role in that database only**. Do not use the runtime role, `ALTER SYSTEM`,
   a database-wide default, or a connection shared with application traffic.
   Reconnect the migration job after setting them. Rehearsal verified 15 s / 30 s
   for the migrator while a separate runtime login retained 0 / 0.

   ```sql
   ALTER ROLE example_migrator IN DATABASE example_app SET lock_timeout = '15s';
   ```

   ```sql
   ALTER ROLE example_migrator IN DATABASE example_app SET statement_timeout = '30s';
   ```

   The owner verifies the next migration connection read-only:

   ```sql
   SELECT current_database(), current_user, current_setting('lock_timeout'), current_setting('statement_timeout');
   ```

3. Configure the migration job, **not application processes**, with
   `MIGRATION_LOCK_TIMEOUT_MS=15000`, `MIGRATION_STATEMENT_TIMEOUT_MS=30000`, the
   verified expected role/database fingerprint and this exact pending-file pin:

   ```text
   MIGRATION_EXPECT_PENDING=[{"tag":"0210_oidc_provider","hash":"c4bb188292dd85a324068a9736881258ceb70790a23442959bf884ff31cdc4f7"}]
   ```

   This is a delivery prerequisite for the owner, not a settings change performed
   by this release composition. Role defaults remain a second fence. Per-statement
   timeouts do not bound total transaction time. The existing job has
   `backoffLimit: 0`, `restartPolicy: Never`, and a 900 s deadline; that deadline is
   **too long to be this release's stop budget**.
4. On a lock timeout PostgreSQL reports SQLSTATE **`55P03`**, message
   **`canceling statement due to lock timeout`**. With the job options above, the
   runner exits unsuccessfully with exactly
   **`Migration preflight: timeout budget exceeded; this transaction was rolled back (database error 55P03)`**.
   The four writer-blocker runs failed after 15.04–15.74 s including connection,
   preflight and statement work. Every run left **no new column, OAuth table or
   0210 journal row**. Earlier journal preparation/fencing can remain; do not
   remove it. The job does not retry automatically. After confirming rollback,
   releasing the blocker and repeating preflight, the same migration job command
   successfully applied exactly one migration. With the single-file pin retained,
   a later redundant invocation refuses because no file is pending; it does not
   apply 0210 twice.
5. Allow **one initial attempt and at most one owner-triggered retry**, with a
   **30 s pause** after the failed job has ended. Retry only after identifying and
   clearing the blocker through its owner and repeating all read-only checks;
   elapsed time alone is not clearance. **Call the release off** on the second
   timeout, any non-timeout failure, any failed preflight/acceptance check, loss of
   a required hold, or **120 s after the initial job starts without a confirmed
   commit**, whichever comes first. The operator must stop the still-running
   migration job at that deadline, wait for its connection to close and verify
   rollback before releasing holds. Do not terminate an unknown application
   transaction or let the packaged 900 s deadline silently replace this budget.
   If that stop cannot be enforced, do not start a rolling run. If commit already
   happened, keep NEW off until acceptance and follow repair-forward/application
   rollback below; do not attempt a SQL down migration.

## Read-only checks before and after

Use a monitoring role with `pg_read_all_stats`, `USAGE` on `public` and `SELECT` on
`public.__drizzle_migrations`, `public.sign_in_clients`, `public.sign_in_client_events`
and `public.tenant_domains`. Run the default-privilege preflight and the
post-migration privilege checks as the actual runtime role. Retain identifiers
privately. Query errors fail. Compare the journal with NEW: before, only 0210 is
absent; after, its hash is exact.

Every production command below is read-only and occupies one line. The first
shows **all open transactions**, including idle ones, their age and blockers;
inspect their actual relations using the second query. Drain conflicting writers
and registry readers before starting. An unresolved transaction aged **15 s or
more**, an existing lock waiter on these relations, missing monitoring visibility
or an unclassified transaction blocks the start. Do not use a query-text filter
as proof that a transaction never touched a table.

```sql
SELECT pid, usename, application_name, state, clock_timestamp() - xact_start AS transaction_age, wait_event_type, wait_event, pg_blocking_pids(pid) AS blockers FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND xact_start IS NOT NULL ORDER BY xact_start;
```

```sql
SELECT l.pid, c.relname, l.mode, l.granted FROM pg_locks AS l JOIN pg_class AS c ON c.oid = l.relation WHERE l.database = (SELECT oid FROM pg_database WHERE datname = current_database()) AND c.relnamespace = 'public'::regnamespace AND c.relname IN ('user','session','tenants','sign_in_clients','sign_in_client_events','tenant_domains','sign_in_client_host_reservations') ORDER BY l.pid, c.relname, l.mode;
```

```sql
SELECT current_database(), current_user, current_setting('server_version');
```

```sql
SELECT id, created_at, hash FROM public.__drizzle_migrations ORDER BY created_at, id;
```

```sql
SELECT state, count(*) FROM sign_in_clients GROUP BY state ORDER BY state;
```

```sql
SELECT kind, actor_kind, count(*) FROM sign_in_client_events GROUP BY kind, actor_kind ORDER BY kind, actor_kind;
```

```sql
SELECT tenant_id, count(*) AS custom_domains FROM tenant_domains WHERE kind = 'custom' GROUP BY tenant_id HAVING count(*) > 3 ORDER BY tenant_id;
```

```sql
SELECT 'sign_in_clients' AS relation, count(*) AS rows, pg_relation_size('sign_in_clients') AS heap_bytes, pg_total_relation_size('sign_in_clients') AS total_bytes FROM sign_in_clients UNION ALL SELECT 'sign_in_client_events', count(*), pg_relation_size('sign_in_client_events'), pg_total_relation_size('sign_in_client_events') FROM sign_in_client_events;
```

```sql
SELECT relname, pg_total_relation_size(reltoastrelid) AS toast_bytes FROM pg_class WHERE oid IN ('sign_in_clients'::regclass, 'sign_in_client_events'::regclass);
```

Before rollout, verify future runtime access using the migrator/default-privilege
[preflight from release 2](release-composition-0206-0209.md#before-the-migration-job).
After commit run the following as the runtime role; every `allowed` must be true.
Startup schema gates check timestamps/counts, not these hashes, privileges or holds.

```sql
WITH required(relation) AS (VALUES ('sign_in_clients'), ('sign_in_client_events'), ('oauth_subjects'), ('oauth_grants'), ('oauth_authorization_requests'), ('oauth_authorization_codes'), ('oauth_access_tokens')) SELECT relation, has_schema_privilege('public', 'USAGE') AND has_table_privilege('public.' || relation, 'SELECT') AND has_table_privilege('public.' || relation, 'INSERT') AND has_table_privilege('public.' || relation, 'UPDATE') AND has_table_privilege('public.' || relation, 'DELETE') AS allowed FROM required;
```

```sql
SELECT (SELECT count(*) FROM oauth_subjects) AS subjects, (SELECT count(*) FROM oauth_grants) AS grants, (SELECT count(*) FROM oauth_authorization_requests) AS requests, (SELECT count(*) FROM oauth_authorization_codes) AS codes, (SELECT count(*) FROM oauth_access_tokens) AS tokens;
```

## Rollout

1. Finished release 2 must already serve through 0209. Establish the quiet window,
   the 120 s stop budget, tested timeouts, access/preflight checks and an immediate
   restorable copy. Keep `OIDC_PROVIDER` **unset on every process**, including workers.
   Unset resolves to `disabled`; writing the literal `disabled` is not required.
2. Rolling is allowed only with zero active clients, no workspace above three custom
   domains and enforceable holds: nobody creates a sign-in client, requests/approves
   activation or adds a custom domain until the last OLD server, request, worker
   and job is gone. OLD and NEW enforce different domain limits. Pause corresponding
   automation too. Also hold staff, keyed and automated workspace-settings writes
   for the entire mixed-version interval: NEW's partial settings forms and stale-copy
   checks are not a compatible write contract for OLD. Keep those forms closed until
   OLD is fully drained; do not infer NEW refusal semantics from a request that can
   reach OLD. Until 0210 commits, also enforce the migration-only write holds
   from [release 2](release-composition-0206-0209.md#rolling), including published
   product/price/content changes and organization-link changes. A separate content
   version write can wait after an underlying change has committed on OLD.
   If the holds, bounded write pause or stop budget cannot be enforced, stop/drain
   the application and jobs; use the [stopped procedure](release-composition-0206-0209.md#application-stopped).
3. Migrate **before NEW serves**: disabled-provider registry reads still need the
   new columns. OLD can remain serving under the holds, but its writes may wait.
   Failure means no NEW startup: inspect rollback/journal and reschedule under the
   bounded retry rule, not an unbounded job restart.
4. Automatic rollout has no manual pause after commit. Complete all preflight
   checks before starting it; verify journal hashes and runtime privileges directly
   after commit while NEW rolls out. If acceptance must precede any NEW traffic,
   use the stopped procedure. Confirm NEW's health identity on every replica.
   Exercise sign-in/out, a course, a free order, domain/client lists and 404 on
   every OIDC route with the provider unset. Drain OLD fully before lifting domain
   and client-creation holds; activation stays prohibited below.

## Rollback

Keep NEW with the provider unset and repair forward whenever rollback checks fail.
Before an application rollback, freeze/drain domain and client changes, retain their
inventories, stop/drain NEW and recheck immediately before OLD serves:
**zero active clients and no workspace above three custom domains**. Keep the
settings-write hold until NEW browser forms and API clients have been closed/drained
and replaced with the OLD request contract; reloading the application is required
before staff resumes editing. If that cannot be enforced, do not roll back the
application while those clients can write. OLD cannot
parse active clients; it lists domains but enforces its three-domain add limit.
Do not delete domains, activation evidence or client history with ad hoc SQL to
make a check pass; that loses intent or OAuth cleanup.

Pending/retired clients remain compatible. OLD only parses the event it writes;
new activation event kinds are not an OLD event-listing API. Nevertheless retain
and inspect any unexpected activation history: it is evidence that the dormant
rollout assumption may have been violated, not permission to erase that evidence.
OLD serves alone, provider unset; repeat sign-in/out, course, free-order, domain,
client-list and 404 probes. Keep the committed 0210 schema and journal intact.

Do not run OLD's migrator with any migration preflight option enabled: even a
timeout alone rejects the unknown 0210 journal row. A freshly started OLD remains ready but reports
`schemaFingerprintMatch=false`; expect the production health alert and independently
verify the exact schema. Image rollback revokes no session, token, credential or
external effect. A database restore loses later writes and requires reconciliation
and the [order-feed epoch procedure](deployment-environments.md#order-change-feed-after-a-move-or-restore).

## Real-server rolling rehearsal

The exact finished OLD source and the composed NEW source were started as separate
Node processes against one isolated 0209 database. `APP_COMMIT_SHA` identified OLD
as `4d972e26d7b4cae23e4a7e369a79abae87908b9c`; NEW was the local composed tree.
Synthetic `example.test` accounts, a workspace, a public course and a zero-price
product were used. The provider was unset in both processes.

| Phase | Observed real HTTP result |
|---|---|
| OLD before 0210 | Health, sign-in, session, course structure, course list, routing/domain list, client list, free checkout and sign-out passed. All eight OIDC method/path combinations returned 404. |
| NEW before 0210 | Its disabled-provider client list returned 500 on the missing columns; readiness alone does not make pre-migration traffic safe. NEW was exposed only to this local diagnostic. |
| Artificial open 0210 transaction | OLD/NEW signed-in reads completed in 8.42/20.19 ms. Both versions' client lists, sign-ins, sign-outs and new-buyer free checkouts were still pending after the 600 ms hold. All ten probes returned 200 after commit; the queued requests took 605.68–643.60 ms including the deliberate hold. |
| OLD and NEW after commit | The same complete functional matrix passed on both versions, including free orders and every dormant OIDC route. |
| Application rollback | NEW was stopped; OLD alone passed the same functional matrix with the 0210 schema and journal retained. Active clients and workspaces over three custom domains were both zero; the exact migration hash occurred once. |
| Fresh processes on retained 0210 | Both were ready. OLD reported expected/applied 210/211 and fingerprint mismatch; NEW reported 211/211 and fingerprint match. |
| Settings contract on exact OLD/NEW | OLD accepted a whole-value write while ignoring its new `startedFrom` field, and rejected a partial sign-in-notice write with 400. NEW accepted the supported partial form and refused an outdated starting point with 409. This is why settings writes are held during overlap and NEW forms must be drained before application rollback. |

The first sequence recorded 65 HTTP checks plus ten during-lock probes; the fresh
process sequence recorded another 39 checks, including settings-contract probes. This is local HTTP/CLI-compatible
application behavior, not a browser/rendering or external payment-provider test.
The schema fingerprint is cached per process: an OLD process started before the
DDL continued reporting its earlier matching fingerprint, while NEW started too
early retained its earlier mismatch. Restarted processes reported the actual
post-DDL fingerprint. Do not use a cached match as the migration acceptance check;
query the journal and schema directly. The final gate additionally runs the normal
CLI smoke against a newly migrated disposable database.

## Independent analysis comparison

A separate code-only analysis at integration head `21ebc0105` was read only **after**
the independent PostgreSQL 17 measurements above. It made no measurements of its
own. Where it and the rehearsal differ, measured behavior decides this release
record; production-specific outcomes remain unmeasured.

| Claim | Measured result and evidence | Verdict |
|---|---|---|
| `ACCESS EXCLUSIVE` on both registries | `pg_locks` snapshots after statements 1 and 3, retained through commit. | Confirmed. |
| `SHARE ROW EXCLUSIVE` on `user`, `tenants`, `session` | `pg_locks` snapshots first show these at statements 1, 5 and 7. | Confirmed. |
| Outcome at 15 s is unsure; quiet window needed | Uncontended commits completed within 170 ms; four writer-blocked runs deterministically rolled back with `55P03`, unchanged journal and no DDL residue. Quiet-window requirement remains. Live production contention was not measured. | Local outcome resolved; production guarantee not measurable here. |
| Requires literal `OIDC_PROVIDER=disabled` and zero active clients | Unset is parsed as `disabled`; dormant routes answer 404. Zero active clients remains a compatibility gate. The literal environment assignment is unnecessary. | Off/zero-active conditions confirmed; literal assignment refuted. |
| New activation events necessarily break an OLD event-listing API | OLD has no such event-listing API; its event schema validates newly written events, not historical rows. Retain unexpected history and stop to investigate. | Refuted for this exact OLD server. |

The lock observation query is the `pg_locks` query above. Timeout evidence uses
`runMigrations` with the exact pending hash, `lockTimeoutMs: 15000` and
`statementTimeoutMs: 30000`, behind an uncommitted `UPDATE` on `session` or `user`.
Rollback evidence reads `to_regclass('public.oauth_subjects')`, the added-column
catalog entry and the exact 0210 journal hash; all were absent before the successful
rerun. No claim about migrations 0211–0217 was measured or adopted by this release.

## Limits

`OIDC_PROVIDER` stays unset. [Open issue #903](https://github.com/coderoadpl/togethercommunity-app/issues/903)
must be resolved under its checks and decisions before anyone enables it; this
record authorizes neither activation nor live credentials. Inline Stripe remains
local/test-only; release 2's stronger environment guard is retained.
No production command, deployment, cluster mutation, setting or secret change was
performed for this composition. Local rehearsal is not production-volume timing,
a production restore test, external-provider reconciliation or provider-enablement evidence.
