# Release composition for migration 0210

**Status: proposal, not approved.** This is an operator record, not permission to
merge, migrate, deploy, enable the provider or issue credentials.

## Versions and requested decision

**OLD:** release 2, `dc26ae2221b9d6cd49c20142ae0dee89695de94f`, through 0209.
**NEW:** `release/3-composition`, merging integration cut
`400f53c671eca21ea80b9ddcf67d61d2af06e09a` onto OLD, with its scoped repairs.
Only `0210_oidc_provider` is pending; no migration numbered 0211 or later belongs here.

For the later `staging` to `main` promotion, request the owner's personal approval
of the exact promotion head and **production execution of 0210 alone in a planned
quiet window, provider unset, with the controls below**. Approval is not granted.
The [recorded dormant-scope decision](oidc-migration-review.md#scheduling-conditions),
with its conditional staging clause, is not production clearance. Preserve `unknown-needs-review`, without `historical`;
the [review](oidc-migration-review.md) resolves scheduling conditionally, not by
lowering the declared class. Follow [promotion](promotion.md#runbook), including
the restore point and the hosting-account boundary before merge.

## Work, locks and bounded waiting

The unchanged SQL SHA-256 is
`c4bb188292dd85a324068a9736881258ceb70790a23442959bf884ff31cdc4f7`.
It extends client proof/activation and event metadata and replaces their checks;
creates `oauth_subjects`, `oauth_grants`, `oauth_authorization_requests`,
`oauth_authorization_codes`, `oauth_access_tokens` and their indexes. There is no
heap rewrite or backfill; four validation passes scan the two client registries.

| Existing table | Strongest lock, retained until commit | Effect |
|---|---|---|
| `sign_in_clients`, `sign_in_client_events` | `ACCESS EXCLUSIVE` | Reads and writes wait during constraint validation. |
| `user`, `session`, `tenants` | `SHARE ROW EXCLUSIVE` from new foreign keys | Ordinary writes wait; plain reads continue. |

New tables retain exclusive locks too. The domain registries `tenant_domains`
and `sign_in_client_host_reservations` are not altered or backfilled by 0210;
there is no new exclusive lock on either. Do not confuse those with the two
client registry tables above. The journal receives ordinary row-exclusive writes.
All pending statements and journal inserts share one `READ COMMITTED` transaction;
statement breakpoints do not commit. A wait late in the file prolongs earlier locks.

Before the job, drain conflicting traffic and let long transactions touching these
tables finish, including idle-in-transaction readers of either client registry and
writers of accounts, sessions or workspaces. A queued exclusive lock can queue new
readers too. Check blockers below; never terminate an unknown transaction blindly.
Use tested positive `MIGRATION_LOCK_TIMEOUT_MS` and `MIGRATION_STATEMENT_TIMEOUT_MS`
(lock shorter), plus an operator-agreed total pause budget. A 600 ms contention refusal and
5 s normal lock limit, both with 30 s statements, are rehearsal settings, not
production timing promises.
Pin `MIGRATION_EXPECT_PENDING` to the single tag/hash above; if delivery cannot set
it, manually compare every journal row/hash against NEW and enforce tested role
timeouts. The runner's advisory-lock budget does not bound DDL waits; statement
limits do not bound the whole transaction. Failure rolls back without automatic retry.

## Read-only checks before and after

Use a monitoring role with `pg_read_all_stats`, `USAGE` on `public` and `SELECT` on
`public.__drizzle_migrations`, `public.sign_in_clients`, `public.sign_in_client_events`
and `public.tenant_domains`. Run the default-privilege preflight and the
post-migration privilege checks as the actual runtime role. Retain identifiers
privately. Query errors fail.
Compare the journal with NEW: before, only 0210 is absent; after, its hash is exact.

```sql
SELECT current_database(), current_user, current_setting('server_version');
SELECT id, created_at, hash FROM public.__drizzle_migrations ORDER BY created_at, id;
SELECT state, count(*) FROM sign_in_clients GROUP BY state ORDER BY state;
SELECT tenant_id, count(*) AS custom_domains FROM tenant_domains
WHERE kind = 'custom' GROUP BY tenant_id HAVING count(*) > 3 ORDER BY tenant_id;
SELECT 'sign_in_clients' AS relation, count(*) AS rows, pg_relation_size('sign_in_clients') AS heap_bytes,
 pg_total_relation_size('sign_in_clients') AS total_bytes FROM sign_in_clients
UNION ALL SELECT 'sign_in_client_events', count(*), pg_relation_size('sign_in_client_events'),
 pg_total_relation_size('sign_in_client_events') FROM sign_in_client_events;
SELECT relname, pg_total_relation_size(reltoastrelid) AS toast_bytes FROM pg_class
WHERE oid IN ('sign_in_clients'::regclass, 'sign_in_client_events'::regclass);
```

```sql
SELECT pid, state, clock_timestamp() - xact_start AS transaction_age,
       wait_event_type, wait_event, pg_blocking_pids(pid) AS blockers
FROM pg_stat_activity WHERE datname = current_database()
AND pid <> pg_backend_pid() AND xact_start IS NOT NULL ORDER BY xact_start;
SELECT l.pid, c.relname, l.mode, l.granted FROM pg_locks AS l
JOIN pg_class AS c ON c.oid = l.relation
WHERE l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
AND c.relnamespace = 'public'::regnamespace AND c.relname IN ('user','session','tenants','sign_in_clients',
 'sign_in_client_events','tenant_domains','sign_in_client_host_reservations')
ORDER BY l.pid, c.relname, l.mode;
```

Before rollout, verify future runtime access using the migrator/default-privilege
[preflight from release 2](release-composition-0206-0209.md#before-the-migration-job).
After commit run the following as the runtime role; every `allowed` must be true.
Startup schema gates check timestamps/counts, not these hashes, privileges or holds.

```sql
WITH required(relation) AS (VALUES ('sign_in_clients'), ('sign_in_client_events'),
 ('oauth_subjects'), ('oauth_grants'), ('oauth_authorization_requests'),
 ('oauth_authorization_codes'), ('oauth_access_tokens'))
SELECT relation, has_schema_privilege('public', 'USAGE') AND
 has_table_privilege('public.' || relation, 'SELECT') AND
 has_table_privilege('public.' || relation, 'INSERT') AND
 has_table_privilege('public.' || relation, 'UPDATE') AND
 has_table_privilege('public.' || relation, 'DELETE') AS allowed FROM required;
SELECT (SELECT count(*) FROM oauth_subjects) AS subjects,
 (SELECT count(*) FROM oauth_grants) AS grants,
 (SELECT count(*) FROM oauth_authorization_requests) AS requests,
 (SELECT count(*) FROM oauth_authorization_codes) AS codes,
 (SELECT count(*) FROM oauth_access_tokens) AS tokens;
```

## Rollout

1. Release 2 must already be in production through 0209. Establish a quiet window,
   the agreed pause budget, tested timeouts, access/preflight checks and an immediate
   restorable copy. Keep `OIDC_PROVIDER` **unset on every process**, including workers.
2. Rolling is allowed only with zero active clients, no workspace above three custom
   domains and enforceable holds: nobody creates a sign-in client, requests/approves
   activation or adds a custom domain until the last OLD server, request, worker
   and job is gone: OLD and NEW enforce different domain limits. Pause corresponding
   automation too.
   Until 0210 commits, also enforce the migration-only write holds from
   [release 2](release-composition-0206-0209.md#rolling), including published product
   and price changes and their automation. A separate content-version update can
   time out after the underlying change commits.
   If those holds or the bounded write pause cannot be maintained, stop/drain the
   application and jobs for migration and rollout; use the [stopped procedure](release-composition-0206-0209.md#application-stopped).
3. Migrate **before NEW serves**: even disabled-provider registry reads need the new
   columns. OLD can remain serving under the holds but writes may wait until commit.
   A failed migration means no NEW startup: inspect rollback/journal and reschedule.
4. Automatic rollout has no manual pause after commit. Complete all preflight checks
   before starting it; verify journal hashes and runtime privileges immediately after
   commit while NEW rolls out. If acceptance must precede any NEW traffic, use the
   stopped procedure. Confirm NEW's health identity on every replica. Exercise sign-in/out, a course, a free order,
   domain lists and 404 on every OIDC route with the provider unset. Drain OLD fully
   before lifting domain/client-creation holds; activation stays prohibited below.

## Rollback

Keep NEW with the provider unset and repair forward whenever rollback checks fail.
Before an application rollback, freeze/drain domain and client changes, retain domain
and client inventories, stop/drain NEW and recheck immediately before OLD serves:
**zero active clients and no workspace above three custom domains**. OLD cannot
parse active clients; it lists domains but enforces the old three-domain add limit.
Do not delete domains or retire clients with ad hoc SQL to make a check pass;
that loses intent or OAuth cleanup.
Pending/retired clients and pre-existing domain lists remain compatible. OLD serves
alone, provider unset; repeat sign-in/out, course, free-order, domain and 404 probes.
Keep the committed 0210 schema and journal intact. Do not run OLD's migrator with any
migration preflight option enabled: even a timeout alone rejects the unknown 0210
journal row. OLD remains ready but reports `schemaFingerprintMatch=false`; expect the
production health alert and independently verify the exact schema. Image rollback revokes no session, token, credential or external effect.
A database restore loses later writes and requires reconciliation and the
[order-feed epoch procedure](deployment-environments.md#order-change-feed-after-a-move-or-restore).

## Limits

`OIDC_PROVIDER` stays unset. [Open issue #903](https://github.com/coderoadpl/togethercommunity-app/issues/903)
must be resolved under its checks and decisions before anyone enables it; this
record authorizes neither activation nor live credentials. Inline Stripe remains
local/test-only; release 2's stronger environment guard is retained. Local rehearsal
is not production-volume timing, a production restore test or provider enablement evidence.
