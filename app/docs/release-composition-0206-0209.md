# Release composition for migrations 0206–0209

**Status: proposal, not approved.** This operator record requests the decisions
below; it is not evidence of approval, deployment or a restorable copy.

## Operator summary

- **Before merge:** the owner records the restore point/go-live item 17 and approves [G1-R2](#decisions-this-release-asks-for), [G2](#decisions-this-release-asks-for) and the [reviewed classes of 0206, 0207 and 0209](#declared-and-reviewed-classes) on the exact promotion head; otherwise the operator does not merge.
- **Choose the way:** the operator runs both [candidate queries](#choose-rolling-or-application-stopped); rolling requires no carrier rows and, where iFirma rows need protection, a maintained issuance hold; otherwise stop the application.
- **Before automatic rollout:** the operator establishes holds or drains the stopped application, checks pending files/hashes/timeouts and future runtime access, then takes the immediate copy; a failed check blocks rollout ([preparation](#before-the-migration-job)).
- **Confirm migration:** directly after automatic rollout, check rows/hashes and actual runtime privileges; with the application stopped, confirm before restoring replicas ([confirmation](#confirm-the-migration)).
- **Overlap, rolling only:** owners/staff obey the domain/configuration/attempt/report rules until OLD requests drain, and any iFirma issuance hold through reconciliation ([rolling procedure](#rolling)).
- **After NEW-only serving:** the operator reconciles domains, payments, open shipments and queued work before ending release controls ([completion](#after-new-alone-serves)).
- **Before rollback:** the operator checks NEW-written keys, payable attempts, uncertain invoices and callback registrations; an unsafe case means repair forward ([rollback](#rolling-the-application-back)).

## Decisions this release asks for

Only the owner's personal approving review on the `staging` to `main` promotion,
**naming G1-R2, G2, the three unknown files' accepted classes and the exact head containing
this record**, approves these decisions. That head must pass merge gates. Checks, an AI PASS,
merging this document or reviewing another head do not approve it; a changed head needs a new review.
Follow [promotion](promotion.md#runbook) and [the production boundary](deployment-risk-classes.md#together-controls).

| Decision | Requested permission | If refused |
|---|---|---|
| G1-R2 | 0207 shares a release with 0206, 0208 and 0209, departing from its reviewed `alone` class, with the protective rollout choice below. | Split into earlier cuts with separate promotions, copies and rollouts; an image retaining all pending files cannot split execution. |
| G2 | Inline Stripe payment code reaches `main` and production **switched off**. This requests neither live inline payments nor Stripe origins in production, for which no approval is recorded. | Remove/defer that application code and compose/review another candidate; flag-off is not a substitute for this decision. |

[Pull request #875](https://github.com/coderoadpl/togethercommunity-app/pull/875)
is the proposal for later releases; this release needs no second decision record.

## Versions and scope

- **OLD:** `56dc1bdeddd4346a960a0b8016d9810679ce3866`, through 0205. Its tree equals
  `5b170ef70566dc8618cceeb9cb337d350518cd16`: `2d11aca0a3304d17ed70b6e1cda062924707f62d`.
- **NEW:** composed candidate `23cb94914e451e78c4e890b3d09def2340f3c4c7`, including
  the mixed-version repair and Stripe-origin restriction, not its unpatched predecessor, plus the
  later local-only guard for the inline form flag in `apps/server/src/env.ts`, conditional
  campaign worker and staff writes, and checkout submission/response guards. The staff
  repair adds no migration or run-number column; the checkout repair preserves the
  browser-Back payment redirect recovery and the local-only inline form restriction.

Scope: the four hashed SQL files and rollback to OLD, not another predecessor or later migrations. Nothing here authorizes mail.

### Declared and reviewed classes

Declarations stay in `drizzle/release-classes.json`; review follows
[the class definitions](migration-release-classes.md#classes), not a lowered declaration.

| Migration | Declared | Reviewed | Work |
|---|---|---|---|
| `0206_surface_assignments` | `unknown-needs-review` | `window` | Creates assignments, events, indexes and event sequence. Scans verified custom domains, sorts by workspace, millisecond-truncated verification time (creation time when absent), then UTF-8 domain bytes. Inserts the first domain as `main` and an event only for a newly inserted assignment. |
| `0207_checkout_inline_attempts` | `unknown-needs-review` | `alone` | Creates one table with a workspace foreign key, composite primary key and session-consistency check. No existing-row backfill. |
| `0208_passkey_rp_id` | `additive-safe` | `additive-safe` | Adds nullable `passkey.rp_id` without a default, backfill or row rewrite; still requires an exclusive table lock. |
| `0209_surface_main_first_verified` | `unknown-needs-review` | `additive-safe` after 0206 | Repeats the verified-domain scan/sort and inserts `main` plus an event only where no role is assigned and no matching first-verified event exists. With clean new tables, 0206 already assigned every eligible workspace. The combined release still needs a quiet window because 0206's locks persist. |

0207 stays reviewed `alone`; G1-R2 is a release-specific departure, not read by the
[runner](../adapters/db/migration-runner.ts). Grouping saves a copy/window/rollout sequence;
0207 locks no further existing table, but shared locks last longer and all four fail together.

## Before the promotion merge

**Repository requirements:** the owner records a restorable database restore point before
promotion because 0206/0207 add constraints ([deployment rule](deployment-environments.md#runtime-and-build-configuration)).
Also record [go-live item 17](go-live-checklist.md#17-production-hosting-account-boundary): no linked hosting
project can migrate production from a `main` build. Otherwise **do not merge**: `vercel-build` still migrates.

## Choose rolling or application stopped

The operator runs both queries read-only on OLD's schema and retains identifiers,
callbacks and invoice resolutions privately. A query error is failure, not emptiness.

**Rolling requires no carrier rows.** If any iFirma row has `needs_protection` true,
first drain issuance and hold all manual, API and automatic issuance through NEW-only
reconciliation. Verify the last dispatch finished and drain earlier requests. Start
after the hourly dispatch. If the hold may reach another dispatch, disable and verify
automatic issuance in every affected workspace **before migration**, including workspaces
inheriting iFirma, or prevent that dispatch: the migration's lock on `tenants` can block
a later switch while issuance proceeds. Retain the original flags, scopes and completed
job IDs. Before restoring the flags, reconcile newly completed jobs against orders and
invoices; arrange manual issuance where needed. Reconcile failed creations without IDs
before and after. If any required hold cannot be established or maintained, use
**application stopped**. Historical non-issuers need reconciliation, not a stop. There
are no per-endpoint routing exceptions.

### iFirma candidates

OLD can repeat a failed creation that NEW would refuse as uncertain. The error
label is not proof that no document exists: OLD stored an HTTP 408 as `validation`.
This query therefore returns **every** failed iFirma creation without a saved ID:

```sql
WITH configured AS (
  SELECT t.id
  FROM tenants AS t
  LEFT JOIN tenant_config_sources AS s
    ON s.tenant_id = t.id AND s.config_group = 'invoicing'
  LEFT JOIN organizations AS o ON o.id = t.organization_id
  WHERE CASE WHEN s.source = 'organization'
             THEN o.status = 'active' AND o.invoicing_provider = 'ifirma'
             ELSE t.invoicing_provider = 'ifirma' END
)
SELECT id AS tenant_id, 'issuance_possible' AS reason, NULL::text AS invoice_id,
       NULL::text AS error, true AS needs_protection
FROM configured
UNION ALL
SELECT i.tenant_id, 'check_failed_creation', i.id, i.error,
       EXISTS (SELECT 1 FROM configured AS c WHERE c.id = i.tenant_id)
FROM invoices AS i
WHERE i.provider = 'ifirma' AND i.status = 'failed' AND i.provider_invoice_id IS NULL
ORDER BY tenant_id, reason, invoice_id;
```

Before any retry or bookkeeping use of affected totals, check each creation in
iFirma, record its resolution and tell the accountant. **Never retry a creation
that exists or remains uncertain.** External confirmation does not block Together's
retry. Before resuming NEW automatic issuance, repair forward if it could retry
such legacy failures outside its guard; historical non-issuers need reconciliation, not a stop.
Sources: [issuer](../core/server/usecases/invoices.ts), [mapping](../adapters/invoicing/ifirma.ts), [dispatcher](../core/server/usecases/dispatch-auto-invoice-jobs.ts).

### Carrier callback candidates

OLD's ordinary workspace carrier operation can erase NEW's stored callback.
A matching callback without a verified custom domain also needs protection: the
scheduled check can verify the first domain during overlap and change the origin.
The query uses 0206's ordering, not OLD's `localeCompare`, and excludes organization-inherited slots.
Set `port_suffix` to the custom-origin port from
`APP_BASE_URL`: empty for default HTTPS or an HTTP base URL, `:8443` for an HTTPS
base URL with that non-default port ([origin rule](../core/server/tenant-url.ts)).

```sql
WITH routing(port_suffix) AS (VALUES (''::text))
SELECT f.tenant_id, f.slot, f."grant"->>'redirectUri' AS registered_callback,
       d.domain AS canonical_custom_domain
FROM furgonetka_slots AS f
LEFT JOIN LATERAL (
  SELECT domain FROM tenant_domains
  WHERE tenant_id = f.tenant_id AND kind = 'custom' AND verified = true
  ORDER BY date_trunc('milliseconds', COALESCE(verified_at, created_at)),
           convert_to(domain, 'UTF8')
  LIMIT 1
) AS d ON true
CROSS JOIN routing AS r
WHERE f."grant"->>'redirectUri' IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM tenant_config_sources AS s
                  WHERE s.tenant_id = f.tenant_id
                    AND s.config_group = 'shipping_furgonetka' AND s.source = 'organization')
  AND (d.domain IS NULL OR f."grant"->>'redirectUri' <>
       'https://' || d.domain || r.port_suffix || '/api/integrations/furgonetka/oauth/callback')
ORDER BY f.tenant_id, f.slot;
```

Do not reconnect as a workaround: it invalidates the tracking address even for the
same company. Retain registration/tracking configuration and check open shipments
after release ([connection writer](../adapters/db/furgonetka-settings.ts), [reconnection](../core/server/usecases/furgonetka-settings.ts), [tracking binding](../adapters/db/furgonetka-tracking.ts)).

## Before the migration job

Establish holds or stop/drain OLD, complete the checks below, then take an immediate restorable
copy: the earlier restore point omits intervening writes. The [release builder](../../deploy/build-release.mjs)
pins app and migration to one digest; automatic rollout has **no manual approval pause after commit**.
NEW starts when its schema gate passes. Before rollout, check pending migrations and future access
as the runtime role; psql's `migrator` variable names the actual object-creating role. Require
`allowed = true`; any failed check or query error blocks rollout. Creator, inherited membership,
schema/global defaults can suffice; missing access, non-inherited membership alone or table-only grants fail.

```sql
WITH migrator AS (SELECT :'migrator'::regrole::oid AS id), defaults AS (
  SELECT k, coalesce(defaclacl, acldefault(lower(k)::"char", id)) AS acl
  FROM migrator CROSS JOIN (VALUES ('r'), ('S')) AS kinds(k)
  LEFT JOIN pg_default_acl
    ON defaclrole = id AND defaclobjtype = k::"char" AND defaclnamespace = 0
  UNION ALL
  SELECT defaclobjtype::text, defaclacl
  FROM migrator, pg_default_acl
  WHERE defaclrole = id AND defaclnamespace = 'public'::regnamespace
)
SELECT has_schema_privilege('public', 'USAGE')
       AND count(DISTINCT privilege_type) FILTER (
         WHERE k = 'r' AND privilege_type IN ('SELECT','INSERT','UPDATE','DELETE')) = 4
       AND count(*) FILTER (
         WHERE k = 'S' AND privilege_type IN ('USAGE','UPDATE')) > 0 AS allowed
FROM defaults, aclexplode(acl)
WHERE grantee = 0 OR pg_has_role(nullif(grantee, 0::oid), 'USAGE');
```

Pin 0206–0209 using `MIGRATION_EXPECT_PENDING` and the hashes below, tested
`MIGRATION_LOCK_TIMEOUT_MS`/`MIGRATION_STATEMENT_TIMEOUT_MS` and fingerprint/role checks
([preflight](deployment-environments.md#optional-migration-preflight)); the statement budget is per statement.
If variables need deployment-repository changes, compare rows with NEW's manifest/file hashes instead:
no unknown, duplicate or changed rows, only 0206–0209 absent. Tested nonzero timeouts must still apply,
for example through migration-role defaults; the default runner does not enforce this manual comparison.

```sql
SELECT id, created_at, hash
FROM public.__drizzle_migrations
ORDER BY created_at, id;
```

**Optional drift check:** expect four nulls on OLD; otherwise investigate rather
than relying on `IF NOT EXISTS` to check a table's shape.

```sql
SELECT to_regclass('public.surface_assignments') AS assignments,
       to_regclass('public.surface_assignment_events') AS assignment_events,
       to_regclass('public.checkout_inline_attempts') AS inline_attempts,
       (SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'passkey'
          AND column_name = 'rp_id') AS passkey_column;
```

### One transaction and locks

After separate journal preparation, the runner applies **all pending files** and
journal inserts in one `READ COMMITTED` transaction. Failure rolls back that
transaction without automatic retry; the earlier legacy-journal fence can remain.
No file drops a table/column, changes a type or updates existing application rows.

| Existing table | Strongest lock, held from | Work and effect until final commit |
|---|---|---|
| `tenants` | `SHARE ROW EXCLUSIVE`, 0206 | Foreign keys from the new tables; 0207 uses the same table. Writes wait; ordinary reads and foreign-key checks continue. |
| `tenant_domains` | `SHARE ROW EXCLUSIVE`, 0206 | Referenced by assignments; read for both backfills. Writes wait; ordinary reads continue. |
| `passkey` | `ACCESS EXCLUSIVE`, 0208 | Nullable-column addition; reads and writes, including passkey sign-in, wait. |

New tables are locked too; their indexes touch no existing table. Journal inserts hold
`ROW EXCLUSIVE` on `public.__drizzle_migrations`. Domain scans/sorts and inserts depend on volume.
Locks last through commit; conflicting requests queue; existing transactions can delay acquisition or deadlock.

## Confirm the migration

Directly after automatic rollout (before replicas return if stopped), compare every
journal row/hash with NEW and run this query as the runtime role. Every `allowed`
must be true; errors fail confirmation. [Schema gate](../../deploy/k8s/base/together/app/deployment.yaml)
checks the newest timestamp; [readiness](../adapters/db/repositories.ts) also checks
the row total. **Neither checks hashes or grants, nor waits for operator confirmation.**

```sql
WITH required(relation, privileges) AS (VALUES
  ('public.surface_assignments', ARRAY['SELECT','INSERT','UPDATE','DELETE']),
  ('public.surface_assignment_events', ARRAY['SELECT','INSERT']),
  ('public.checkout_inline_attempts', ARRAY['SELECT','INSERT','UPDATE'])
)
SELECT relation,
       has_schema_privilege('public', 'USAGE')
       AND bool_and(has_table_privilege(relation, privilege)) AS allowed
FROM required CROSS JOIN LATERAL unnest(privileges) AS p(privilege)
GROUP BY relation
UNION ALL
SELECT pg_get_serial_sequence('public.surface_assignment_events', 'sequence'),
       has_sequence_privilege(
         pg_get_serial_sequence('public.surface_assignment_events', 'sequence'), 'USAGE, UPDATE');
```

Sequence `USAGE` **or** `UPDATE` suffices, as in the runner; table operations follow the [assignment](../adapters/db/surface-assignment-repository.ts) and [attempt](../adapters/db/checkout-inline-attempts.ts) writers.

## Rolling

1. Communicate holds, drain affected writes and rerun candidate queries. If eligible,
   complete pending/access/timeout preflight and copy **before** starting automatic
   rollout; otherwise use the stopped procedure.
2. At commit, release migration-only holds. NEW starts automatically; confirm
   journal/hashes/runtime access directly after rollout and confirm OLD has drained.
3. Complete [NEW-only reconciliation](#after-new-alone-serves), then release overlap
   controls. Release any iFirma hold only after OLD drains, reconciliation is complete
   and no existing or uncertain creation can be retried. Ordinary carrier operations
   need no hold.

**Migration-only:** until commit, owners/editors/API callers do not directly save
published products/prices, checkout consents, public courses/previews or spaces,
archive/restore courses, or link/unlink organizations. Pause that automation;
nobody presses those Save/Publish/Archive/Restore/link actions. OLD has no grouped
switch. It writes a price before its separate blocked `tenants.content_version`
update; a timeout can leave the price committed behind a stale cache tag.
Sources: [prices](../core/server/usecases/product-prices.ts), [settings](../core/server/usecases/tenant-settings.ts), [courses](../core/server/usecases/course-management.ts), [spaces](../core/server/usecases/spaces.ts), [links](../adapters/db/organizations.ts).

**Overlap, until OLD drains:** owners and automation do not manually verify, move
or remove custom domains or set/clear assignments; adding an unverified domain is
harmless. They leave workspace carrier connections/sources/maps and iFirma
credentials, provider and source unchanged; only the automatic-issuance flag may
change for the hold. They drain pending carrier OAuth flows.
Organization-only carrier credentials and ordinary shipping are not held.
Keep inline off; stop attempt-bearing callers, close/expire their provider sessions
and reconcile payments before fresh hosted purchases, even if inline was never on:
NEW can bind hosted attempts with the flag off, while OLD cannot protect them.
Staff never use OLD totals/CSV for bookkeeping; version-2-enforcing clients need
no reporting freeze, but still need the independent iFirma reconciliation above.

Passkeys, ordinary hosted/free purchases without attempt IDs, payment webhooks,
transactional mail and jobs other than marketing dispatch and automatic invoice
issuance need no hold. The previous ShipX hold does not apply.
Until all OLD servers, requests, Jobs and workers have drained, do not rely on
campaign pause or cancellation to stop delivery: OLD's whole-row worker or staff
write can overwrite either decision, rewind progress or restart a cancelled campaign.
NEW's conditional, column-scoped staff and worker writes do not fence a later OLD
write. If a stop must be effective during overlap, first suspend and drain
marketing dispatch, including scheduled and manual ticks and standalone workers;
apply and verify the stop before resuming dispatch on NEW alone. A message already
past its dispatch status check can still leave. OLD jobs/webhooks build canonical-domain links rather than overrides;
saved payloads keep their links. OLD's scheduled verification can miss `main`,
so domain reconciliation remains mandatory. Sources: [domains](../adapters/db/repositories.ts), [checkout](../core/server/usecases/checkout.ts), [reports](../core/contract/consumer-sales.ts).

### What people can see during overlap

| Path | Consequence and reload limit |
|---|---|
| Course page | NEW accepts OLD structures without new totals; unavailable guest facts are omitted. No compatibility reload is needed. |
| Hosted paid return | Negotiated `statusVersion` preserves OLD's client; a NEW page on OLD lacks mode/purchase-kind detail, not payment confirmation. |
| Free return | OLD can show a status error for NEW `free_` IDs during overlap. NEW shows the specific legacy rejection as unconfirmed, not failed. Check again against NEW can confirm a stored ID; reloading cannot recover an OLD free return with no ID. Check mail/access, never buy again just to repair the page. |
| Consumer sales | Version-enforcing clients refuse OLD's unversioned JSON/CSV; NEW refuses incompatible OLD clients. Reload updates a bundle, not the backend. OLD totals are not bookkeeping evidence. |
| Passkeys/surfaces | Passkeys can wait for 0208's lock; retry afterwards. A key does not move between relying parties. OLD has no NEW surfaces API/CLI route; retry against NEW. |

Sources: [course parser](../core/domain/course.ts), [status route](../apps/server/src/public-app.ts), [return page](../apps/web/src/features/checkout/CheckoutPage.tsx), [client](../core/client/http.ts), [passkeys](../adapters/auth/create-auth.ts).

## Application stopped

1. The owner records the stop window and intended replica/scheduler state. Using
   the documented `suspend-app-crons` component, suspend application CronJobs and
   drain existing Jobs, direct scheduler calls and separately run workers.
2. In the installation's desired configuration, set `together-app` Deployment
   replicas to zero and ensure its reconciler keeps that state. Wait for all OLD
   pods/requests/background work to finish; inspect shutdown logs and reconcile
   any forced drain or unknown provider outcome before proceeding.
3. With no application serving, complete journal/pending/timeout checks, take the
   immediate copy and run the standalone migration Job. If it fails, keep the app
   stopped and investigate; do not start NEW on a partial/unchecked schema.
4. Complete journal/hash/runtime-role acceptance, select only the NEW image and
   restore the recorded replica total. Wait for schema gate/readiness and exact
   NEW health identity; no OLD pod may start alongside it.
5. Reconcile on NEW, including legacy iFirma failures before automatic retries;
   repair forward if existing/uncertain creations remain reachable. Review overdue
   campaigns: they can start on the first resumed tick. Restore recorded scheduler/
   worker state, then verify successful calls and backlog recovery.

No overlap holds apply. Use the replica field and documented
[CronJob suspension and shutdown](kubernetes.md#shutdown); there is no separate
release-stop command. The [migration Job](../../deploy/k8s/base/together/migrate/job.yaml) and
schema gate query PostgreSQL directly and need no running app replicas. Packaged
K3s tickers are off; suspended CronJobs have no replacement scheduler
([scheduled endpoints](kubernetes.md#scheduled-endpoints)).

**Visitors, members and Studio users get an error or maintenance answer.**
Hosted Stripe payments can still complete while Together is unavailable.

| Arriving work | During the stop and recovery |
|---|---|
| Payment webhooks | No application receipt is stored. Return a failure, never a maintenance `2xx` that falsely acknowledges it. Stripe retries failed deliveries for about three days; after restart inspect failed deliveries and match orders/access, resending eligible original events when necessary. |
| Carrier webhooks | Unreceived observations are not stored. This repository establishes no provider retry guarantee, so assume individual notifications/history can be lost. ShipX active-shipment polling later obtains current status, not every missed transition. Furgonetka resumes already-due refreshes; a missed notification may leave no due job, so staff use **Refresh tracking** on open shipments and check existing notification receipt. |
| Scheduled work | Suspended CronJobs create no runs; missed invocations are not an application queue. Failed Jobs have no retry (`backoffLimit: 0`); the startup health wait has bounded retries, and short start deadlines can skip missed schedules. Resumed ticks process durable eligible mail, invoice/refund, tracking, import and domain work, not necessarily expired/time-sensitive work. Check scheduler results, queues, campaigns and invoice/delivery backlogs. |

Sources: [payment retries](payments.md#payments-that-could-not-be-recorded), [carrier notifications](shop.md#set-up-tracking-notifications), [ShipX polling](shop.md#tracking-webhooks-and-history), [Furgonetka refresh](../core/server/usecases/furgonetka-purchase.ts), [CronJobs](../../deploy/k8s/base/together/app/cron-jobs.yaml).

## After NEW alone serves

Drain any remaining OLD domain check, then run this read-only query on NEW's
schema. It finds missing **main**, including workspaces with another role:

```sql
SELECT d.tenant_id, d.id AS verified_domain_id, d.verified_at,
       e.id AS latest_main_event_id, e.at AS latest_main_event_at,
       e.previous_domain_id, e.new_domain_id
FROM tenant_domains AS d
LEFT JOIN LATERAL (
    SELECT id, at, previous_domain_id, new_domain_id
    FROM surface_assignment_events
    WHERE tenant_id = d.tenant_id AND role = 'main'
    ORDER BY sequence DESC
    LIMIT 1
) AS e ON true
WHERE d.kind = 'custom' AND d.verified = true
  AND NOT EXISTS (
      SELECT 1 FROM surface_assignments AS a
      WHERE a.tenant_id = d.tenant_id AND a.role = 'main'
  )
ORDER BY d.tenant_id, d.id;
```

No latest event means never recorded as assigned; investigate verification/moves.
A latest non-null previous domain followed by null records a clear/removal, not
permission to undo it: confirm intent. A latest non-null new domain without a
current assignment needs investigation. Multiple domains give multiple rows;
choose one intended domain per workspace, never bulk-backfill all results.

For one confirmed omission the owner uses NEW's CLI from `app/`, with an owner
session for the explicitly verified API origin:

```bash
pnpm --silent run cli --api-url <api-url> --tenant <workspace> --json tenant surfaces set main <domain>
pnpm --silent run cli --api-url <api-url> --tenant <workspace> --json tenant surfaces show
```

Resolve the returned domain ID to a verified domain of that workspace. Expect
main/inherited origins showing it and no query rows for the workspace. Matching
route: `POST /api/tenant/surfaces`, `{"role":"main","domain":"example.net"}`, writes
assignment/history together. The handling replica invalidates immediately; others
retain origins up to 60 seconds from cache fill. Check new links then; stored
URLs/messages do not change ([writer](../core/server/usecases/surface-assignments.ts), [cache](../core/server/surface-origin.ts)).

Rerun invoice/carrier checks, compare retained values and inspect accounting/provider outcomes,
open shipments and scheduled recovery. Stopping preserves callbacks without reconnecting. In Studio →
Sales inspect **Payments that could not be recorded**, or **Payment events that need attention** for
source refusals, and failed deliveries in Stripe. Unreceived requests have no local rejection row;
an empty Studio list does not prove receipt. Match payment/order/access before another payment ([reconciliation](payments.md#payments-that-could-not-be-recorded)).

## Rolling the application back

OLD serves **alone**; keep new tables/columns and journal. First freeze/drain affected
domain/carrier changes and check below while NEW serves; then stop/drain NEW and
repeat database checks **directly before OLD starts**. OLD's domain deletion cascades
to assignments without history ([deletion](../adapters/db/repositories.ts), [foreign key](../drizzle/0206_surface_assignments.sql)).

1. Retain assignments/intentional clears, callbacks and tracking/open-shipment state.
   For each active workspace callback use NEW's read-only `tenant surfaces show`
   above: derive the **actual main origin** from `main` or platform fallback, not a
   surface override or the earliest-domain query. If different or changeable, **repair
   forward**, not reconnect. While OLD serves, do not remove/move assigned domains
   or change carrier sources; OLD ignores explicit/cleared roles.
2. Check failed iFirma creations without IDs and tell the accountant. **Never retry
   a creation that exists or remains uncertain.** External confirmation does not
   block OLD's retry. If manual or queued automatic issuance could retry such an
   order on OLD, **repair forward**; image rollback establishes no absence.
3. Stop attempt-bearing callers; close/expire/reconcile sessions before fresh hosted
   purchases even if inline was never on. OLD ignores attempts and lacks protection
   against two payable sessions for the same attempt; image/flag changes close none.
4. Require **no rows** below: OLD rejects both keys, breaking the secret listing.
   Flag-off does not purge them. Preserve pair material privately and delete only these through NEW's
   `DELETE /api/tenant-secrets/:key`, then repeat. Unverified cleanup means repair
   forward; never remove restricted/webhook keys merely to pass.

   ```sql
   SELECT tenant_id, key FROM tenant_secrets
   WHERE key IN ('stripe.publishableKey', 'stripe.testPublishableKey')
   ORDER BY tenant_id, key;
   ```

5. OLD inserts null `rp_id` and ignores the new filter; use the same relying-party
   host or another sign-in method. It cannot confirm `free_` status or recover an
   absent return ID, and its reports omit NEW's financial treatment. Check payments/
   access and use reconciled NEW exports, not OLD totals for bookkeeping.
6. OLD migration preflight rejects NEW's unknown rows if any `MIGRATION_*` option
   is set. Do not invoke its migrator with NEW expectations or change journal rows;
   check hashes separately from timestamp/count-only startup gates.

After returning to NEW, rerun domain/invoice/carrier/payment checks, compare retained assignments
and registrations, and verify links after 60 seconds. Restore key pairs only through the verified-pair
flow where inline is separately permitted, not as this off-by-default recovery. Image rollback undoes
no migrations, events, orders, sessions, invoices, refunds, messages or external effects. A database
restore loses later writes and requires provider reconciliation and [change-feed epoch rotation](deployment-environments.md#order-change-feed-after-a-move-or-restore).

## Features and limits

Inline: local/test only; validation rejects it elsewhere. No deployed-origin approval is recorded.
A separate change must link owner approval and accept session-cookie risk ([details](payments.md#inline-payment-form)).
Furgonetka buyer maps stay off (`mapEnabled` omitted, default false). Assignments deploy no storefront;
there is no `storefront_mode` activation ([surface decision](decisions/2026-12-22-surface-domains-and-storefront.md)).

On NEW alone, campaign staff actions preserve worker-owned progress and refuse a
changed status, send time or audience version with `conflict`. Content and audience
writes use the same guard; contact scheduling retains its locked draft transaction.
Same-state edits of the same fields, legacy scheduling against a concurrently edited
audience source, draft deletion against scheduling, and a state changing away and
back remain limits: this repair adds no revision or run-number fence. A cursor
rewind revisits recipients and can distort counters. Send uniqueness protects the
same campaign/address and, for contact broadcasts, the same contact ID, not the
same person or member ID: a legacy member whose address changes and whose new
address has consent can receive another message after a rewind. The reproduced
progress rewind requires an OLD whole-row writer or an explicit data rewrite;
NEW staff pause/resume/cancel no longer copy cursor fields. Intentional draft and
scheduling resets still clear pre-run cursors. Resume accepts only paused, not a
campaign scheduled for the future. Contact scheduling returns `conflict` for a
lost lifecycle race or serialization failure without retrying; the first campaign
read is shared by routing and contact validation: an initially wrong state stays
`validation`, and a concurrent return to draft cannot make that request eligible.
An already admitted dispatch can still leave after a stop; all overlap holds
above remain.
See [the writer inventory and limits](data-atomicity.md#must-atomic-operations).

NEW checkout takes a synchronous hold before awaiting a parcel-locker lookup,
invalidates that hold when the submitted form changes, and ignores a detached or
superseded session's redirect. A thrown or rejected lookup releases the hold and
permits retry; a timeout retains the existing unavailable-point fallback. These
browser guards do not expire an already-created provider session, provide
cross-tab idempotency, or repair an OLD browser bundle. During overlap a reload
can still fetch the OLD page and its bundle because the serving process supplies
both; it selects neither a NEW bundle nor a NEW backend. Attempt-bearing caller
controls above remain unchanged.

Free-order returns retain a separate limit: after browser Back restores the form
from cache, Pay can look enabled while an identical press is ignored without a
message. The request key deliberately remains held: the server does not deduplicate
identical free requests even with the same attempt ID, so rearming it can create
a second order. The earlier hosted-payment Back repair explicitly left free-order
navigation unchanged; this repair preserves that boundary. Reloading or opening
another tab is not an idempotency guarantee. Hosted paid returns continue to
release the key through the existing Back recovery.

Isolated UTC PostgreSQL checks cover migrations, SQL cases, grants/denials and CLI repair. No
production/cluster stop, provider retry/receipt, hardware WebAuthn, production-volume timing, full app
gate or backup restore was verified. Not every delivery/expired job is recoverable; recheck changed code.

### Reviewed SQL files

SHA-256 of each complete file in `drizzle/`:

```text
01c4d3eee27d04b2347923e7f79c0e5d66a876f7488496fc5835b396d8023313  0206_surface_assignments.sql
7e70dc260e075129a06f499b19eaa47f063cbce4fc1722655e71bfa0506ae6b8  0207_checkout_inline_attempts.sql
a78bcd7077d52218ffed1710d4b1fa9ba8b6162baf3d8ae5038573d95102de19  0208_passkey_rp_id.sql
b93ff5285d5a6a7e6f97ce7aef117f999d7d009fbc40d73e13405ef14ad3d1db  0209_surface_main_first_verified.sql
```
