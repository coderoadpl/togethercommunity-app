# Release composition for migrations 0206–0209

**Status: proposal, not approved.** This proposes one quiet-window release of
0206–0209, departing from the reviewed `alone` class of 0207. Only the repository
owner's personal approving review on the promotion pull request (`staging` to
`main`), for the exact head containing this record, can approve that departure.
The same head must pass the applicable merge gates. Merging this document,
passing checks or an AI PASS is not approval; a different head needs a new review.
Until then the [class rules](migration-release-classes.md#classes) stand.
The [grouping proposal](https://github.com/coderoadpl/togethercommunity-app/pull/875)
also separates permission to group these migrations from permission to ship inline
Stripe code switched off. Neither permission is asserted here. Follow
[promotion](promotion.md#runbook) and the
[production approval boundary](deployment-risk-classes.md#together-controls).

## Versions and scope

- **OLD:** `56dc1bdeddd4346a960a0b8016d9810679ce3866`, through 0205. Its tree equals
  `5b170ef70566dc8618cceeb9cb337d350518cd16` (tree
  `2d11aca0a3304d17ed70b6e1cda062924707f62d`).
- **NEW:** the composition at `41142196208ed075069c9349c0dd1bde843d7252`, together
  with the mixed-version repair at `e764b32bbbb49e7d3e2eeff2cdd21cd23f27f33b` and
  the Stripe-origin change at `3560210fe0ca7793ea4ff1899c5e49c7a0ff08bd`.
  The overlap descriptions below require both changes; they do not describe the
  unpatched composition. The release operator must check the final candidate
  contains them before using this record.

This covers only the four SQL files hashed below and application rollback to
OLD, not another predecessor or migrations after 0209. It records source review
and isolated checks, not the state of an installation, a restore point, an owner
approval, or permission to send messages.

### Declared and reviewed classes

Declarations remain those in `drizzle/release-classes.json`. Reviewed classes
resolve the SQL against [the class definitions](migration-release-classes.md#classes),
without lowering a declaration to hide an unknown detector result.

| Migration | Declared | Reviewed | Work |
|---|---|---|---|
| `0206_surface_assignments` | `unknown-needs-review` | `window` | Creates `surface_assignments`, `surface_assignment_events`, their indexes and event sequence. Scans verified custom domains, sorts by workspace, millisecond-truncated verification time (creation time when absent), then UTF-8 domain bytes. Inserts the first domain as `main`, plus one history event, only for newly inserted assignments. |
| `0207_checkout_inline_attempts` | `unknown-needs-review` | `alone` | Creates one table with a workspace foreign key, composite primary key and session-consistency check. No existing-row backfill. |
| `0208_passkey_rp_id` | `additive-safe` | `additive-safe` | Adds nullable `passkey.rp_id` without a default or backfill. No existing-row rewrite, but an exclusive table lock is still required. |
| `0209_surface_main_first_verified` | `unknown-needs-review` | `window` | Scans and sorts verified custom domains again; inserts `main` and an event only for workspaces with no assignment of any role and no matching first-verified backfill event. Changes no existing assignment. |

The approving promotion review must name the accepted class for each unknown
file. 0207 remains reviewed `alone`; this proposal is a release-specific departure,
not a reclassification. The [runner](../adapters/db/migration-runner.ts) does not
consume the declarations.

**Why combine them:** one restore/copy sequence, quiet window and rollout; 0207
locks `tenants`, already locked by 0206. With clean new tables and no concurrent
domain changes, 0206 already assigns every eligible workspace, so 0209 adds no
assignments in this run. The cost is a longer shared lock lifetime and a failure
in any file undoing all four. The alternative is separate releases ending at the
earlier cuts, each with its own promotion, restore point and rollout; keeping all
four files in an image does not split their execution.

## Before the migration job

The release operator does the following before allowing the job to start:

1. Obtain the owner-recorded restore point **before promotion**, required because
   0206 and 0207 add constraints
   ([deployment rule](deployment-environments.md#runtime-and-build-configuration)).
   Take a separate database copy **immediately before migration execution**; a
   Kubernetes promotion merge does not itself run migrations and intervening
   writes are not in the earlier restore point. Retain recovery instructions and
   verify the copy is restorable. This record supplies neither backup evidence.
2. Compare the journal with NEW's migration manifest and require exactly
   0206–0209 pending, with the hashes below. Use `MIGRATION_EXPECT_PENDING` and
   tested `MIGRATION_LOCK_TIMEOUT_MS` and `MIGRATION_STATEMENT_TIMEOUT_MS` under
   [migration preflight](deployment-environments.md#optional-migration-preflight).
   The statement timeout is per statement, not a whole-job deadline. Check the
   database fingerprint and migration role as that procedure specifies.
3. With a read-only database session, run this precondition query. All four
   values must be null; otherwise investigate rather than relying on
   `IF NOT EXISTS`, which does not check an existing table's shape.

   ```sql
   SELECT to_regclass('public.surface_assignments') AS assignments,
          to_regclass('public.surface_assignment_events') AS assignment_events,
          to_regclass('public.checkout_inline_attempts') AS inline_attempts,
          (SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'passkey'
             AND column_name = 'rp_id') AS passkey_column;
   ```

4. Establish the holds below with workspace owners, staff, API callers and
   automation. Let already admitted configuration changes finish. Confirm inline
   payments are off on every NEW replica before it serves. Do not start a new
   inline experiment while OLD can receive traffic.

### One transaction and locks

After journal preparation, the runner applies **all pending files**, including
journal inserts, in one `READ COMMITTED` transaction. A failure rolls back that
transaction; it does not retry automatically. Journal preparation is a separate
transaction, so its legacy-journal fence can remain after an application-migration
failure. Neither this proposal nor preflight changes that behavior.

| Existing table | Strongest lock, held from | Work and effect until final commit |
|---|---|---|
| `tenants` | `SHARE ROW EXCLUSIVE`, 0206 | Foreign keys from the new tables; 0207 uses the same referenced table. Writes wait; ordinary reads and foreign-key checks continue. |
| `tenant_domains` | `SHARE ROW EXCLUSIVE`, 0206 | Referenced by assignments; read for both domain backfills. Writes wait; ordinary reads continue. |
| `passkey` | `ACCESS EXCLUSIVE`, 0208 | Nullable-column addition. Reads and writes wait, including passkey sign-in. |

The new tables are locked too, and journal inserts hold `ROW EXCLUSIVE` on
`public.__drizzle_migrations`. New indexes are on new tables only. No migration
drops a table/column, changes a type or updates existing application rows. The
domain scans/sorts and per-workspace inserts depend on data volume. Every lock
lasts to the end of 0209, not to the end of its statement. Existing transactions
can delay acquisition; conflicting requests queue, and transactions acquiring
these tables in another order can deadlock. Budget a quiet window rather than
calling this a zero-interruption migration.

## Holds while OLD and NEW can both serve

Start these **before the migration job** and keep them until the operator has
confirmed the last OLD pod and its in-flight requests have finished. These are
operator instructions, not application-enforced switches.

- **Domains and assignments:** owners and automation must not add, manually
  verify, move or remove custom domains, or set/clear any surface assignment.
  OLD does not maintain assignment history; deleting a domain can cascade-delete
  its assignments without replacement or a history event. A first domain verified
  or moved into a workspace by OLD can have no `main`; NEW then builds message
  links on the platform subdomain, while OLD chooses the custom domain. A reload
  cannot repair missing assignment data. Sources: [domain repository](../adapters/db/repositories.ts),
  [assignment lifecycle](../core/domain/surface-domain.ts),
  [origin fallback](../core/server/surface-origin.ts).
- **Furgonetka:** do not create, renew, disconnect or change workspace or
  organization connections, credentials, configuration sources or map clients;
  drain OAuth attempts before starting. NEW checks the Studio origin for owner
  callbacks and the checkout origin for maps, whereas OLD uses its canonical
  domain. Mixed initiation/callback can fail, and an OLD write can discard NEW's
  stored redirect registration. Existing shipping is not globally paused by this
  instruction. Sources: [connection flow](../core/server/usecases/furgonetka-settings.ts),
  [owner origin check](../core/server/furgonetka-browser.ts),
  [stored connection](../adapters/db/furgonetka-settings.ts).
- **Inline checkout:** keep `STRIPE_ELEMENTS_ENABLED=false` and do not save key
  pairs for inline use. Hosted checkout pages that never went inline omit the new
  attempt fields and need no purchase hold. A previously inline page or a direct
  caller can still name an attempt with the flag off: NEW maintains it, but OLD
  neither understands the attempt nor retires its session. Such callers must stop
  submitting and start a fresh hosted page only after their provider sessions are
  closed or expired. OLD strips unknown fields from single-product input and can
  create an uncoordinated hosted session; its strict cart input rejects them.
  Sources: [checkout](../core/server/usecases/checkout.ts),
  [attempt lifecycle](../core/server/usecases/checkout-inline-attempt.ts).
- **Consumer-sales reports:** staff must not use a report or CSV from OLD for
  bookkeeping during overlap. OLD lacks the new refund and exclusion treatment;
  its old clients still read its output. NEW clients deliberately refuse OLD's
  missing version header instead of presenting incomplete financial totals.
  Resume exports after NEW-only serving and a reload/update of the client.
  Sources: [report projection](../core/server/usecases/consumer-sales.ts),
  [version negotiation](../core/contract/consumer-sales.ts).

**Scheduled domain verification is not covered by the manual hold.** OLD's domain
job can verify a pending domain after 0209 commits without creating `main`. NEW
will not revisit it merely because it is already verified. Keep the final
reconciliation below even when nobody changed a domain by hand. No global stop
of webhooks or scheduled jobs is required by these four SQL files: OLD ignores
the new tables and nullable column. However OLD's webhook fulfilment, refund,
mail and scheduled paths build canonical-domain links without surface overrides;
previously queued payloads keep their saved links. Do not introduce overrides
while OLD serves. This does not certify external delivery or authorize mail.
Sources: [domain checks](../core/server/usecases/tenant-domains.ts),
[webhook fulfilment](../core/server/usecases/stripe-webhook.ts),
[runtime jobs](../apps/server/src/composition.ts).

### What people can see after the mixed-version repair

| Person/path | During overlap | Does reloading repair it? |
|---|---|---|
| Visitor or member opening a course | NEW accepts OLD structures without new lesson totals. Guest totals/preview badges can be omitted rather than invented; member progress uses available lessons. | No reload is needed for compatibility. A later NEW response supplies the missing guest facts. |
| Buyer returning from hosted paid checkout | NEW omits `mode` and `purchaseKind` unless a supported `statusVersion` is requested (NEW sends `2`), preserving OLD's strict client. A NEW page talking to OLD gets confirmation without the new mode/subscription detail. | Not needed for paid-status compatibility; a NEW response supplies the extra detail. |
| Buyer returning from a NEW free order | OLD rejects `free_` status IDs. NEW's page recognizes that specific legacy rejection and shows a neutral, unconfirmed-order page with check-again/support guidance, not a payment failure or proof of fulfilment. The order may already be fulfilled. | Reload is not proof of success and can hit OLD again. Check again against NEW can confirm the stored order. Never submit another purchase just to repair this page. |
| Studio user opening consumer sales | NEW clients refuse JSON and CSV without report version 2 or later. OLD clients reaching NEW are refused if refunds, foreign/excluded rows, manual handling or negative amounts cannot be represented safely. Plain-sales legacy-compatible responses remain readable. | A reload may replace an old bundle but cannot remove OLD replicas. Wait for NEW-only serving, then reload/update the CLI and request the report again. Direct callers must send `reportVersion=2`. |
| User signing in with a passkey | 0208 can temporarily block requests. OLD-created keys have null `rp_id`; NEW accepts those and records the relying party on successful authentication. NEW-created keys record it immediately. Same-host ceremonies need no registration freeze. | Retry after the lock is released; reload cannot move a credential between relying parties. Keep password/magic-link fallback available. |
| Owner or automation using the NEW surfaces API/CLI | A request routed to OLD can find no matching route. Persisted assignments are not lost. | Retry after NEW-only serving; reloading alone does not choose the server. |

Sources: [course parser](../core/domain/course.ts),
[guest facts](../apps/web/src/features/member/GuestCourseOffer.tsx),
[status route](../apps/server/src/public-app.ts),
[return page](../apps/web/src/features/checkout/CheckoutPage.tsx),
[report client](../core/client/http.ts),
[report route](../apps/server/src/consumer-sales-routes.ts),
[passkey scoping](../adapters/auth/create-auth.ts).

## After the last OLD pod is gone

The operator keeps the domain/assignment hold, drains any OLD domain-check request,
then runs this read-only query on the migrated database. It emits identifiers and
times, not credentials. It intentionally finds a missing **main**, even if another
role is assigned; 0209's narrower no-assignment-of-any-role check is not sufficient.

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

- No latest event means no recorded `main` assignment: investigate a missed OLD
  verification or domain move, not an intentional clear inferred from absence.
- A latest event with `previous_domain_id` non-null and `new_domain_id` null
  records a clear/removal. Confirm the intended fallback with the workspace owner;
  do not undo it automatically. History shows the transition, not human intent.
- A latest non-null `new_domain_id` without a projection needs investigation
  (for example an OLD deletion cascading the projection). Do not bulk backfill.
  Multiple verified domains produce multiple rows per workspace; choose one
  intended domain, not one assignment for each returned row.

For one confirmed missing assignment, the workspace owner uses a NEW CLI from
`app/`, with an owner session for the explicitly verified API origin:

```bash
pnpm --silent run cli --api-url <api-url> --tenant <workspace> --json tenant surfaces set main <domain>
pnpm --silent run cli --api-url <api-url> --tenant <workspace> --json tenant surfaces show
```

Resolve `<domain>` from the returned domain ID and confirm it is a verified custom
domain of that workspace. Expected: success, `main` shows that domain, inherited
surface origins show its origin, and the query no longer returns that workspace.
The matching owner route is `POST /api/tenant/surfaces` with
`{"role":"main","domain":"example.net"}`. It validates ownership/verification and
writes the projection and history together; do not repair by raw SQL. The handling
replica invalidates its cache immediately. Other replicas can build links from
cached state for up to 60 seconds from their cache fill; wait that interval and
check links again. Already queued/sent messages and saved return URLs do not
change. Sources: [CLI](../apps/cli/src/surface-commands.ts),
[use case](../core/server/usecases/surface-assignments.ts),
[transactional writer](../adapters/db/surface-assignment-repository.ts),
[cache](../core/server/surface-origin.ts).

The operator releases the domain and Furgonetka holds only after reconciliation
and NEW-only origin/callback checks; releases report exports after NEW-only
versioned reads. Keep inline payments off after these holds end.

## Rolling the application back to OLD on the NEW schema

**Do not drop tables/columns or edit the migration journal.** OLD ignores the
assignment tables, inline-attempt table and `rp_id`; its inserts leave `rp_id`
null. It does not read NEW's explicit surface roles and instead chooses the first
verified canonical custom domain. A cleared `main`, or a Studio/member/checkout
override, therefore does not preserve NEW's routing/link meaning on OLD.
OLD still scopes passkey ceremonies to the served host, but does not filter stored
keys by `rp_id`; a credential for another relying party does not become portable.
Its list may offer an unusable key. Use the same host or another sign-in method,
not deletion/re-registration as a database repair.

**Before switching traffic, while NEW still serves, the operator:**

1. Record assignments, deliberately cleared roles, Furgonetka callback/map origins
   and affected workspace IDs. While NEW alone serves, have the workspace owner
   prepare any differing Studio/checkout assignment and provider registration on
   OLD's canonical origin through NEW, then verify the owner callback and map
   origin. If that change is unwanted or cannot be verified, repair forward;
   image rollback is not transparent. Re-establish the overlap holds, including
   report exports, and drain affected configuration requests before OLD starts.
2. Keep inline payments off. If it was ever enabled, stop attempt-bearing callers,
   close/expire their open provider sessions and reconcile completed payments
   before admitting fresh hosted purchases. Disabling the flag or rolling the
   image back does not retire sessions. OLD cannot enforce NEW's attempt-generation
   coordination; do not rely on its handling of the new optional input fields.
3. Run this read-only query. **It must return no rows across the installation.**

   ```sql
   SELECT tenant_id, key
   FROM tenant_secrets
   WHERE key IN ('stripe.publishableKey', 'stripe.testPublishableKey')
   ORDER BY tenant_id, key;
   ```

   OLD's [secret-key enum](https://github.com/coderoadpl/togethercommunity-app/blob/56dc1bdeddd4346a960a0b8016d9810679ce3866/app/core/domain/tenant-secret.ts)
   rejects both keys, and its repository parses every row in a secret listing;
   a single such row breaks that workspace's listing. The flag prevents NEW's
   supported key-pair save, but **does not delete previously saved keys**. If rows
   exist, retain restorable key-pair material in the operator's secret store and
   have the workspace owner remove only those publishable keys through NEW's
   `DELETE /api/tenant-secrets/:key`, then repeat the query. If preservation or
   cleanup cannot be verified, do not roll back. Never log the values or remove
   the restricted/webhook keys merely to satisfy this check. Sources:
   [key-pair gate](../core/server/usecases/configure-stripe-slot.ts),
   [secret deletion](../core/server/usecases/tenant-secrets.ts).
4. Check OLD's startup path. Any set `MIGRATION_*` option enables preflight, which
   rejects NEW's unknown journal rows. Do not run OLD's migrator with NEW's
   expectations; remove those options from an OLD migration invocation if one is
   unavoidable, without removing journal rows. The Kubernetes `schema-gate` is a
   read-only wait for the image's final migration hash, not a down-migration
   ([deployment](../../deploy/k8s/base/together/app/deployment.yaml)).

**During OLD-only serving**, owners and callers keep domains/assignments and
Furgonetka configuration held, keep inline attempts off, and use hosted checkout
only. Staff do not use OLD consumer-sales reports for bookkeeping. OLD cannot
confirm NEW `free_` references: a cached NEW page gives the neutral result above,
while an OLD page can show a status error. Reloading to OLD does not fix that
endpoint. Check the existing order/access rather than buying again. Webhooks and
jobs still operate, but use OLD canonical links and can verify domains without
`main`. Existing NEW-built payloads retain their original links. Do not assume a
reload rewrites either kind of stored payload.

**After returning to NEW**, the operator keeps these holds until all OLD requests
and domain jobs have drained, reruns the missing-`main` query, reviews each row and
repairs only confirmed omissions. Owners check their recorded surface assignments,
Furgonetka registration/map origins and same-host sign-in; wait out the 60-second
origin caches and verify newly built links. Staff reload/update clients and obtain
versioned reports before resuming exports. Restore any removed key pair only
through the supported verified-pair flow in an environment where inline use is
separately permitted; it is not part of this release's off-by-default recovery.
Then release the domain/Furgonetka holds. Inline stays off.

An image rollback does not undo migrations, backfill events, orders, provider
sessions, refunds, invoices, mail or other external effects. It cannot retract
links already delivered or restore NEW report semantics on OLD. A database restore
also loses writes after its recovery point and does not undo external effects;
reconcile them separately and rotate the
[order change-feed epoch](deployment-environments.md#order-change-feed-after-a-move-or-restore)
before serving the restored database.

## Features that remain off

- **Inline Stripe payments:** `STRIPE_ELEMENTS_ENABLED=false` on every replica.
  Production environment validation refuses `true`. Hosted Checkout remains the
  default. Static/edge policies contain no default Stripe allowance; the server's
  conditional allowance is not permission to enable it. See
  [inline payment conditions](payments.md#inline-payment-form).
- **Furgonetka buyer map:** runtime composition calls
  `createFurgonetkaCheckoutDirectory` without `mapEnabled`, whose default is
  `false`. A stored map client or `FURGONETKA_HTTP=enabled` does not enable the map.
  This is a code-wiring constraint, not a deployment toggle.
- **Separately built storefront:** assignments do not deploy it or switch a
  storefront mode. This range has no `storefront_mode` column or activation switch;
  follow the separate [surface-domain decision](decisions/2026-12-22-surface-domains-and-storefront.md).
  Surface assignment itself has no global off switch, which is why the overlap
  hold must be communicated.

## Evidence and limits

The isolated checks used a UTC PostgreSQL instance, NEW migrations, synthetic
reserved-domain rows for never-assigned, explicitly cleared, assigned, pending,
other-role-only and missing-projection cases, plus an owner repair and readback.
The read-only query distinguishes their recorded history; it does not establish
intent. Targeted migration, route and client/UI tests supplement source review.

No production data, live deployment, production-sized lock duration, real browser
or hardware passkey ceremony, real payment/carrier/mail service, or end-to-end
OLD/NEW load-balancer rollout was measured here. No full application gate or
backup restore rehearsal was run for this documentation change. Passing selected
tests is not proof that every response or job is mixed-version compatible. The
overlap/rollback descriptions must be rechecked if the two repair commits or the
final composed application change.

### Reviewed SQL files

SHA-256 of each complete file in `drizzle/`:

```text
01c4d3eee27d04b2347923e7f79c0e5d66a876f7488496fc5835b396d8023313  0206_surface_assignments.sql
7e70dc260e075129a06f499b19eaa47f063cbce4fc1722655e71bfa0506ae6b8  0207_checkout_inline_attempts.sql
a78bcd7077d52218ffed1710d4b1fa9ba8b6162baf3d8ae5038573d95102de19  0208_passkey_rp_id.sql
b93ff5285d5a6a7e6f97ce7aef117f999d7d009fbc40d73e13405ef14ad3d1db  0209_surface_main_first_verified.sql
```
