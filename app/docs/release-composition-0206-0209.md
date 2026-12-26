# Release composition for migrations 0206–0209

**Status: proposal, not approved.** This is an operator record and a request for
the two decisions below, not evidence of approval, deployment or a restore point.

## Operator summary

- **Before the merge:** the owner records the restore point and go-live item 17, and approves both named decisions on the exact promotion head; otherwise the operator does not merge ([requirements](#before-the-promotion-merge)).
- **Before the job:** the operator establishes the migration and overlap holds, checks pending files/hashes and timeouts, then takes the immediate copy; only 0206–0209 may run ([preparation](#before-the-migration-job)).
- **While both versions run:** owners/staff obey the scoped configuration and iFirma controls; ordinary purchases, sign-in and delivery continue subject to the stated exceptions ([holds](#overlap-holds)).
- **After migration, before NEW traffic:** the operator checks journal rows/hashes and runtime privileges; every required privilege must pass ([acceptance](#after-commit-before-new-takes-traffic)).
- **After the last OLD pod:** the operator drains OLD work and reconciles missing `main` and recorded carrier/invoice exceptions; only confirmed omissions are repaired ([reconciliation](#after-the-last-old-pod-is-gone)).
- **Before a rollback:** the operator checks origins, payable attempts, iFirma controls and zero unsupported Stripe keys; an unsafe case means repair forward ([rollback](#rolling-the-application-back)).

## Decisions this release asks for

Only the repository owner's personal approving review on the `staging` to `main`
promotion, **naming both G1-R2 and G2 and approving the exact head containing this
record**, approves these decisions. That head must also pass the applicable merge
gates. Checks, an AI PASS, merging this document or a review of another head do
not approve them; a changed head needs a new review. A promotion without both
named approvals does not proceed. Follow [promotion](promotion.md#runbook) and
[the production boundary](deployment-risk-classes.md#together-controls).

| Decision | Requested permission | If refused |
|---|---|---|
| G1-R2 | 0207 shares a release with 0206, 0208 and 0209, departing from its reviewed `alone` class. | Split the release into earlier cuts with separate promotions, copies and rollouts; an image retaining all pending files cannot split their execution. |
| G2 | Inline Stripe payment code reaches `main` and production **switched off**. This requests neither live inline payments nor Stripe origins in production, for which no approval is recorded. | Remove/defer that application code and compose/review a different candidate; switching the flag off is not a substitute for this decision. |

[Pull request #875](https://github.com/coderoadpl/togethercommunity-app/pull/875)
is the proposal for the later releases; this release needs no second decision record.

## Versions and scope

- **OLD:** `56dc1bdeddd4346a960a0b8016d9810679ce3866`, through 0205. Its tree equals
  `5b170ef70566dc8618cceeb9cb337d350518cd16`: `2d11aca0a3304d17ed70b6e1cda062924707f62d`.
- **NEW:** composed candidate `23cb94914e451e78c4e890b3d09def2340f3c4c7`, including
  the mixed-version repair and Stripe-origin restriction. The behavior below
  requires that candidate, not its unpatched predecessor.

The scope is the four SQL files hashed below and application rollback to OLD,
not another predecessor or migrations after 0209. Nothing here authorizes mail.

### Declared and reviewed classes

Declarations stay in `drizzle/release-classes.json`; review follows
[the class definitions](migration-release-classes.md#classes), not a lowered declaration.

| Migration | Declared | Reviewed | Work |
|---|---|---|---|
| `0206_surface_assignments` | `unknown-needs-review` | `window` | Creates assignments, their append-only events, indexes and event sequence. Scans verified custom domains, sorts by workspace, millisecond-truncated verification time (creation time when absent), then UTF-8 domain bytes. Inserts the first domain as `main` and an event only for a newly inserted assignment. |
| `0207_checkout_inline_attempts` | `unknown-needs-review` | `alone` | Creates one table with a workspace foreign key, composite primary key and session-consistency check. No existing-row backfill. |
| `0208_passkey_rp_id` | `additive-safe` | `additive-safe` | Adds nullable `passkey.rp_id` without a default, backfill or row rewrite; still requires an exclusive table lock. |
| `0209_surface_main_first_verified` | `unknown-needs-review` | `additive-safe` after 0206 | Repeats the verified-domain scan/sort and inserts `main` plus an event only where no role is assigned and no matching first-verified event exists. With clean new tables, 0206 has already assigned all eligible workspaces. The combined release still needs a quiet window because 0206's locks persist. |

The approving review names the accepted class for each unknown file. 0207 stays
reviewed `alone`; G1-R2 is a release-specific departure. The
[runner](../adapters/db/migration-runner.ts) does not consume these declarations.
One group saves a copy/window/rollout sequence, and 0207 locks no further existing
table. The cost is longer shared locks and all four failing together.

## Before the promotion merge

**Repository requirements:** the owner records a restorable database restore point
before promotion because 0206/0207 add constraints
([deployment rule](deployment-environments.md#runtime-and-build-configuration)).
The owner also confirms and records [go-live item 17](go-live-checklist.md#17-production-hosting-account-boundary):
no linked hosting project can migrate the production database from a build of
`main`. Otherwise **do not merge**: `vercel-build` still runs migrations. This
boundary must hold before the merge, not only before the Kubernetes job.

## Before the migration job

**Additional conditions of this grouping:** the operator first establishes the
[commit-only holds](#migration-only-holds) and [overlap holds](#overlap-holds),
drains admitted writes, then takes a separate restorable database copy immediately
before the job. Data can change after the pre-promotion restore point.

Pin exactly 0206–0209 with the hashes below using `MIGRATION_EXPECT_PENDING`, and
use tested `MIGRATION_LOCK_TIMEOUT_MS` and `MIGRATION_STATEMENT_TIMEOUT_MS` under
[migration preflight](deployment-environments.md#optional-migration-preflight),
including its database fingerprint/role checks. The statement budget is per
statement, not a whole-job deadline. If setting these variables would require a
change to an installation's deployment repository, a read-only comparison is the
alternative to the pending-list pin: immediately before the job, compare every
returned row with NEW's manifest and complete SQL-file hashes; require no unknown,
duplicate or changed rows and only 0206–0209 absent. Tested nonzero timeout budgets
must still be in effect, for example through existing migration-role defaults.
This comparison is an operator check; the default runner does not enforce hashes.

```sql
SELECT id, created_at, hash
FROM public.__drizzle_migrations
ORDER BY created_at, id;
```

**Optional drift check:** the following must return four nulls on OLD. If not,
investigate: `IF NOT EXISTS` does not validate an existing table's shape.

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
transaction without an automatic retry; the legacy-journal fence prepared earlier
can remain. No file drops a table/column, changes a type or updates existing
application rows. New indexes are on new tables only.

| Existing table | Strongest lock, held from | Work and effect until final commit |
|---|---|---|
| `tenants` | `SHARE ROW EXCLUSIVE`, 0206 | Foreign keys from the new tables; 0207 uses the same referenced table. Writes wait; ordinary reads and foreign-key checks continue. |
| `tenant_domains` | `SHARE ROW EXCLUSIVE`, 0206 | Referenced by assignments; read for both domain backfills. Writes wait; ordinary reads continue. |
| `passkey` | `ACCESS EXCLUSIVE`, 0208 | Nullable-column addition. Reads and writes wait, including passkey sign-in. |

The new tables are locked too; journal inserts hold `ROW EXCLUSIVE` on
`public.__drizzle_migrations`. Domain scans/sorts and per-workspace inserts depend
on data volume. Locks last through 0209's commit. Conflicting requests queue;
existing transactions can delay acquisition or deadlock. This is not a
zero-interruption migration.

### Migration-only holds

From before the job until its successful commit, the operator tells owners,
editors and API/key holders: **nobody saves published products or their prices,
checkout consents, public courses/previews, archives/restores courses, changes
public spaces, or links/unlinks workspaces and organizations**. Pause automation
that performs those direct writes; do not press their Save, Publish, Archive,
Restore or workspace-link actions in Studio. OLD has no switch for this group.
Drain already admitted requests before the copy/job. OLD writes a price before
its separate `tenants.content_version` update: the latter can time out behind the
migration after the price committed, leaving a changed price behind a stale cache
tag. Release this hold at commit, not at the last OLD pod. Sources: [prices](../core/server/usecases/product-prices.ts), [products](../core/server/usecases/products.ts), [consents/settings](../core/server/usecases/tenant-settings.ts), [courses](../core/server/usecases/course-management.ts), [spaces](../core/server/usecases/spaces.ts), [organization links](../adapters/db/organizations.ts).

## After commit, before NEW takes traffic

The operator reruns the journal query and checks every row/hash against NEW,
including the four new entries. The Kubernetes
[schema gate](../../deploy/k8s/base/together/app/deployment.yaml) compares the
newest journal timestamp; [readiness](../adapters/db/repositories.ts) also checks
the row total. **Neither verifies migration hashes.** Passing them does not replace
this comparison or the following access check.

Run this read-only query **as the runtime role**, not as the migration owner.
Every `allowed` must be true. Existing default privileges may already suffice;
otherwise the database owner grants the missing access before NEW serves.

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
         pg_get_serial_sequence('public.surface_assignment_events', 'sequence'), 'USAGE');
```

The required operations follow the [assignment writer](../adapters/db/surface-assignment-repository.ts)
and [attempt writer](../adapters/db/checkout-inline-attempts.ts).

## Overlap holds

These start before the job and end only after OLD pods **and admitted requests**
have drained and the checks below pass. Operators communicate them; they are not
automatic feature gates.

- **Domains/assignments:** owners and automation do not manually verify, move or
  remove custom domains, or set/clear roles. Adding an **unverified** domain is
  harmless. OLD verification can miss `main`; deletion can cascade-delete the
  current assignment without history/replacement. NEW then uses a platform link
  where OLD uses its canonical custom domain; reload does not repair the data.
- **Workspace Furgonetka configuration:** owners do not sign in/reconnect to the
  carrier, write workspace connections or change maps; drain pending OAuth flows.
  This does not hold organization-only credentials or shipping as a whole. NEW
  uses Studio for owner callbacks and checkout for maps; OLD uses its canonical
  origin. Also apply the recorded-callback exception below.
- **Inline/attempt callers:** keep `STRIPE_ELEMENTS_ENABLED=false` and save no
  inline key pairs. Independently of whether inline was ever enabled, NEW can
  bind a **hosted** request carrying an attempt ID while the flag is off. Stop
  such callers, close/expire their open provider sessions and reconcile completed
  payments before fresh hosted purchases. OLD strips unknown single-product
  fields and can create an uncoordinated session; its strict cart rejects them.
- **Reports:** staff never use OLD totals/CSV for bookkeeping. No reporting freeze
  applies to clients enforcing report version 2: they fail safely on OLD and can
  retry against NEW. Direct callers send `reportVersion=2` and verify the response
  header, rather than trusting that OLD honored the parameter.

Sources: [domain lifecycle](../adapters/db/repositories.ts), [origins](../core/server/surface-origin.ts), [checkout](../core/server/usecases/checkout.ts), [attempt protection](../core/server/usecases/checkout-inline-attempt.ts), [report negotiation](../core/contract/consumer-sales.ts).

### iFirma issuance on OLD

OLD retries a failed `integration_unavailable` creation without a provider ID;
NEW refuses it as uncertain. A manual or automatic OLD retry can therefore create
a second document. Before the job and again after OLD drains, the operator runs:

```sql
SELECT t.id AS tenant_id, 'configured' AS reason, NULL::text AS invoice_id
FROM tenants AS t
LEFT JOIN tenant_config_sources AS s
  ON s.tenant_id = t.id AND s.config_group = 'invoicing'
LEFT JOIN organizations AS o ON o.id = t.organization_id
WHERE (CASE WHEN s.source = 'organization'
            THEN o.invoicing_provider ELSE t.invoicing_provider END) = 'ifirma'
UNION ALL
SELECT tenant_id, 'check_failed_creation', id
FROM invoices
WHERE provider = 'ifirma' AND status = 'failed' AND provider_invoice_id IS NULL
  AND error IN ('integration_unavailable', 'provider_create_uncertain')
ORDER BY tenant_id, reason, invoice_id;
```

If there are no rows and iFirma configuration remains unchanged, the iFirma-specific
hold can be skipped. Otherwise staff/API callers issue or retry iFirma invoices
**only on NEW**; nobody presses Issue invoice/Retry on OLD. The operator keeps
queued automatic jobs for NEW: suspend `together-dispatch-auto-invoices` while it
could reach OLD and route/block both methods of `/api/internal/dispatch-auto-invoices`
so OLD receives none; drain running dispatches. OLD has **no invoice-only ticker
switch**: set `NODE_BACKGROUND_TICKERS_ENABLED=false` on OLD if its tickers run,
while preserving other periodic work through its existing scheduled endpoints or
NEW. If this isolation cannot be arranged, do not use mixed serving/rollback for
these workspaces. Merely unchecking automatic invoicing is not a queue hold: a
claimed job can finish without issuing. Payment webhooks keep running and enqueue
work; do not suspend all CronJobs. Before any retry, check every returned failed
creation in iFirma, including one whose identifier was never saved; NEW does not
recover that identifier automatically. Sources: [issuance](../core/server/usecases/invoices.ts), [job dispatcher](../core/server/usecases/dispatch-auto-invoice-jobs.ts), [tickers](../apps/server/src/entry.node.ts), [scheduled endpoints](kubernetes.md#scheduled-endpoints).

### Workspace carrier callback registrations

Even an ordinary OLD carrier operation enters the connection writer and can strip
NEW's stored callback registration. There is no per-workspace switch to stop that
automatic write. Before overlap/rollback and after OLD drains, run this candidate
query; it reads no token or encrypted value:

```sql
SELECT tenant_id, slot, "grant"->>'redirectUri' AS registered_callback
FROM furgonetka_slots
WHERE "grant"->>'redirectUri' IS NOT NULL
ORDER BY tenant_id, slot;
```

Compare each callback with NEW's `main` origin plus
`/api/integrations/furgonetka/oauth/callback` (before migration, use the canonical
domain 0206 will assign); retain differing callbacks privately. If none differ,
this **additional carrier-operation hold** is unnecessary; configuration stays held.
For differing callbacks, while NEW alone serves, the owner temporarily assigns
Studio to main and renews there, recording the intended restoration, or the
operator keeps those carrier operations on NEW. `FURGONETKA_HTTP=disabled` on OLD
removes its real carrier adapter if needed; it is not a per-workspace setting.
If neither works, do not run OLD for that carrier work. Do not pause all shipping
or mail dispatch. After OLD drains, a retained callback missing from the new result
is lost metadata, not success: the owner checks the provider registration and
renews through NEW on the intended Studio origin before configuration is reopened.
Sources: [connection flow](../core/server/usecases/furgonetka-settings.ts), [stored callbacks](../adapters/db/furgonetka-settings.ts), [adapter wiring](../apps/server/src/composition.ts).

**No hold is needed for passkeys, ordinary hosted/free purchases without an attempt
ID, payment webhooks, mail dispatch or other scheduled jobs.** The previous
release's ShipX and campaign holds do not apply to this OLD/NEW pair. OLD jobs and
webhooks still build canonical-domain links rather than surface overrides; saved
payloads keep their links. OLD's scheduled domain check can verify a pending domain
after 0209 without `main`, and NEW will not revisit an already verified row.
Therefore the final domain reconciliation is mandatory even with no manual changes.

### What people can see

| Person/path | During overlap | Does reloading repair it? |
|---|---|---|
| Visitor/member course page | NEW accepts OLD structures without new totals; unavailable guest facts are omitted rather than invented. Member progress uses available lessons. | No compatibility reload needed; a NEW response supplies guest facts. |
| Hosted paid return | NEW adds mode/purchase kind only for a supported `statusVersion` (NEW sends `2`), preserving OLD's strict client. A NEW page on OLD lacks that extra detail. | Not needed for paid-status compatibility. |
| Free-order return | OLD rejects NEW `free_` IDs: an OLD page can show a status error **during overlap too**. NEW recognizes the specific legacy rejection and shows an unconfirmed-order page, not proof of failure/fulfilment. OLD free returns without an ID cannot be confirmed by reloading NEW. | Check again against NEW can confirm a stored `free_` order, but cannot recover an absent ID. Check mail/existing access; never purchase again to repair the page. |
| Studio consumer sales | NEW clients refuse JSON/CSV without version 2 or later; NEW refuses OLD clients when they cannot represent refunds/exclusions safely. Legacy-compatible plain sales remain readable. | Reload may update a bundle, not remove OLD replicas. Retry with a version-enforcing client; OLD totals are not bookkeeping evidence. |
| Passkey sign-in | 0208 can block requests briefly. OLD inserts null `rp_id`; NEW accepts it and records the relying party on successful authentication. NEW registrations record it immediately. | Retry after the lock; reload cannot move a key between relying parties. Keep another sign-in method available. |
| NEW surfaces API/CLI | OLD has no matching route; saved assignments remain. | Retry against NEW; reload does not select the backend. |

Sources: [course parser](../core/domain/course.ts), [status route](../apps/server/src/public-app.ts), [return page](../apps/web/src/features/checkout/CheckoutPage.tsx), [report client](../core/client/http.ts), [passkey scoping](../adapters/auth/create-auth.ts).

## After the last OLD pod is gone

Keep domain/assignment holds and drain OLD domain checks. The operator runs this
read-only query on NEW's schema; it finds missing **main**, including workspaces
with another role, which 0209's no-role-at-all check would skip:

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

No latest event means never recorded as assigned; investigate OLD verification or
a move. A latest non-null previous domain followed by null records a clear/removal:
confirm intent with the owner, never bulk-assign it. A latest non-null new domain
without a current assignment needs investigation, for example an OLD cascade
delete. History shows a transition, not human intent. Multiple domains give
multiple rows: choose one intended domain per workspace.

For one confirmed omission, the workspace owner runs NEW's CLI from `app/`, with
an owner session for the explicitly verified API origin:

```bash
pnpm --silent run cli --api-url <api-url> --tenant <workspace> --json tenant surfaces set main <domain>
pnpm --silent run cli --api-url <api-url> --tenant <workspace> --json tenant surfaces show
```

Resolve `<domain>` from its returned ID; it must be a verified custom domain of
that workspace. Expected: success, main/inherited origins show it, and that
workspace disappears from the query. The matching owner route is
`POST /api/tenant/surfaces` with `{"role":"main","domain":"example.net"}`; it
writes the current assignment and history together. Do not repair with raw SQL.
The handling replica invalidates its cache immediately; others can retain prior
links for up to 60 seconds from cache fill. Wait and check newly built links;
saved return URLs and queued/sent messages do not change. Sources:
[CLI](../apps/cli/src/surface-commands.ts), [writer](../core/server/usecases/surface-assignments.ts),
[cache](../core/server/surface-origin.ts).

The operator reruns the invoice/carrier checks, reconciles retained exceptions,
verifies NEW-only callback/origin behavior, then releases overlap holds. Resume
automatic invoice jobs only on NEW, after uncertain creations are checked. Inline
stays off; version-enforcing reports need no separate release of a freeze.

## Rolling the application back

**Keep all new tables/columns and the journal.** OLD ignores assignments, attempts
and `rp_id`, chooses its canonical domain instead of explicit/cleared roles, and
does not filter stored passkeys by relying party. A key cannot become portable;
use the same host or another sign-in method, not destructive re-registration.

**Before OLD takes traffic, while NEW alone serves, the operator:**

1. Records assignments, intentional clears and carrier callback/map origins;
   owners prepare differing Studio/checkout origins and provider registration
   for OLD's canonical origin through NEW, or choose repair forward. Apply the
   overlap configuration and iFirma controls; drain affected requests/jobs.
2. Stops **all attempt-bearing callers**, even if inline was never enabled;
   closes/expires their open provider sessions and reconciles payments before
   fresh hosted purchases. OLD lacks protection against two payable sessions for
   the same attempt. An image rollback/flag change does not close sessions.
3. Requires this read-only query to return **no rows across the installation**:

   ```sql
   SELECT tenant_id, key FROM tenant_secrets
   WHERE key IN ('stripe.publishableKey', 'stripe.testPublishableKey')
   ORDER BY tenant_id, key;
   ```

   OLD's [key enum](https://github.com/coderoadpl/togethercommunity-app/blob/56dc1bdeddd4346a960a0b8016d9810679ce3866/app/core/domain/tenant-secret.ts)
   rejects both, breaking the workspace's parsed secret listing. Flag-off blocks
   NEW's supported pair save but does not purge existing keys. Preserve restorable
   pair material privately; the owner deletes only those publishable keys using
   NEW's `DELETE /api/tenant-secrets/:key`, then repeats the query. If preservation
   or cleanup cannot be verified, do not roll back. Never remove restricted or
   webhook keys merely to pass this check ([pair gate](../core/server/usecases/configure-stripe-slot.ts),
   [deletion](../core/server/usecases/tenant-secrets.ts)).
4. Checks OLD's startup path: set `MIGRATION_*` options enable preflight that
   rejects NEW's unknown rows. Do not run OLD's migrator with NEW expectations;
   remove those options from an unavoidable OLD invocation, not journal rows.
   Check rows/hashes separately from the timestamp/count-only schema gates.

**During OLD serving:** preserve configuration/iFirma controls, keep inline off,
use ordinary hosted/free purchases only, and never use OLD reports for bookkeeping.
OLD cannot confirm `free_` status, nor can a reload recover an absent free-return
ID. Webhooks/jobs keep operating with OLD links; recorded payloads stay unchanged.
Before asking anyone to pay again, staff check **Rejected payments** in Studio
Sales and failed deliveries in Stripe against the existing order/access; a failed
return page is not evidence that no payment occurred ([reconciliation](payments.md#webhook-delivery-during-a-switch)).

**After returning to NEW:** drain OLD requests/jobs, rerun missing-main and retained
carrier/invoice checks, repair only confirmed omissions, restore intended origins
and verify new links after 60 seconds. Resume queued invoice jobs after provider
checks. Restore removed key pairs only through the verified-pair flow where inline
use is separately permitted, not as this off-by-default recovery. Release scoped
holds after these checks; keep inline off.

Image rollback does not undo migrations, events, orders, sessions, invoices,
refunds, messages or external effects. A database restore also loses later writes
and needs separate provider reconciliation and
[change-feed epoch rotation](deployment-environments.md#order-change-feed-after-a-move-or-restore)
before serving the restored database.

## Features that remain off

- Inline Stripe: `STRIPE_ELEMENTS_ENABLED=false` everywhere; production validation
  rejects `true`. Conditional server origins are not permission to enable it;
  [static/edge defaults](payments.md#inline-payment-form) contain no Stripe allowance.
- Furgonetka buyer map: composition omits `mapEnabled`, whose default is false;
  neither a stored map client nor `FURGONETKA_HTTP=enabled` activates it.
- Separate storefront: this range has no `storefront_mode` column/activation
  switch. Assignments do not deploy it; see the
  [surface decision](decisions/2026-12-22-surface-domains-and-storefront.md).
  Assignment itself has no global off switch, hence the communicated hold.

## Evidence and limits

Isolated UTC PostgreSQL checks cover OLD-to-NEW migration, the SQL's synthetic
reserved-domain/history cases, runtime-role grants/denials, invoice/carrier
candidates, and owner CLI repair/readback. Source review and targeted tests are
not a production-volume lock rehearsal or proof of every mixed-version path.
No production state, real browser/hardware WebAuthn, external provider/mail effect,
full application gate or backup restore was verified. Recheck this record if the
composed code changes. No approval or restorable copy is asserted.

### Reviewed SQL files

SHA-256 of each complete file in `drizzle/`:

```text
01c4d3eee27d04b2347923e7f79c0e5d66a876f7488496fc5835b396d8023313  0206_surface_assignments.sql
7e70dc260e075129a06f499b19eaa47f063cbce4fc1722655e71bfa0506ae6b8  0207_checkout_inline_attempts.sql
a78bcd7077d52218ffed1710d4b1fa9ba8b6162baf3d8ae5038573d95102de19  0208_passkey_rp_id.sql
b93ff5285d5a6a7e6f97ce7aef117f999d7d009fbc40d73e13405ef14ad3d1db  0209_surface_main_first_verified.sql
```
