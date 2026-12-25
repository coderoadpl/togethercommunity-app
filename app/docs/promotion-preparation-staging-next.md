# Promotion preparation: `staging-next` into `staging`

This plan prepares the operator. It decides nothing, sets no date and authorizes
no execution. Every statement describes these commits:

| Branch | Commit | Last migration |
| --- | --- | --- |
| `staging-next` | `cf1685d83c8a20626711a56f2c65b25b0aab5608` | `0217_campaign_run_number` |
| `staging` | `5d6d32b9cbf805ab8182e467f650545e9eb4a18d` | `0205_account_email_change_requests` |

`staging` is an ancestor of `staging-next`. If either branch has moved,
[check the plan again](#when-a-branch-has-moved).

Three groups of documents belong together:

- this plan: release cuts, configuration, order of steps, open decisions, gates;
- [migration release classes](migration-release-classes.md): the declared classes
  and their reasons;
- the migration reviews: [`0206`](surface-assignments-migration-review.md),
  [`0207`](checkout-inline-attempts-migration-review.md),
  [`0209`](surface-main-first-verified-migration-review.md),
  [`0210`](oidc-migration-review.md), and the
  [release preparation](release-preparation-0212-0216.md) for `0212`, `0213`,
  `0214` and `0216`.

## Pending migrations

Twelve files are pending, `0206`–`0217`. Each file has the same bytes at the commit
where it landed and at the head of `staging-next`. A **proposed** class is a
proposal by the author of the linked review or of this plan. The declared class in
`drizzle/release-classes.json` is unchanged, except that `0211` was corrected from
`additive-safe` to `window` after these commits. [Open decisions](#open-decisions) says
who decides.

| File | What it does | Existing rows | Declared | Proposed | Landed at |
| --- | --- | --- | --- | --- | --- |
| `0206_surface_assignments` | Two tables, backfill of `main` assignments | Reads `tenant_domains`; changes none | `unknown-needs-review` | `window` | `b0424ce70` (#728) |
| `0207_checkout_inline_attempts` | One table | Untouched | `unknown-needs-review` | `alone` | `dc70e28a5` (#735) |
| `0208_passkey_rp_id` | Nullable column on `passkey` | Untouched | `additive-safe` | `additive-safe` | `f0889f1b5` (#723) |
| `0209_surface_main_first_verified` | Second backfill of `main` assignments, no schema change | Reads `tenant_domains`; changes none | `unknown-needs-review` | `additive-safe`, only after `0206` | `d5dafb5c3` (#744) |
| `0210_oidc_provider` | Nullable columns and new checks on two registry tables, five tables | Four validation scans; changes none | `unknown-needs-review` | Keep; run alone in a quiet window | `db0e25718` (#736) |
| `0211_tenant_audit_related_member` | Nullable columns on `tenant_audit_events` and `product_grants` | Untouched | `window` | `window` | `d2d95fb69` (#741) |
| `0212_tenant_storefront_mode` | Two columns and two checks on `tenants`, one `UPDATE` | **Updates** workspaces with a listed return origin; three scans | `window` | `window` | `1d5024a7d` (#747) |
| `0213_checkout_test_tokens` | One table | Untouched | `alone` | `alone` | `7878d15f1` (#754) |
| `0214_cross_border_vat` | Nullable column on `tenants`, one table | Untouched | `alone` | `alone` | `9454c65a4` (#734) |
| `0215_studio_reachability` | Two nullable columns on `surface_assignments` | Untouched | `additive-safe` | `additive-safe` | `4772b876a` (#764) |
| `0216_free_checkout_fulfilments` | One table | Untouched | `alone` | `alone` | `30d1b7dd6` (#710) |
| `0217_campaign_run_number` | Nullable column on `campaigns` | Untouched | `additive-safe` | `additive-safe` | `e57febd2d` (#779) |

No file rewrites a table. `0212` is the only one that updates existing rows. The
reviews describe the locks of the files they cover. The other four, `0208`, `0211`,
`0215` and `0217`, have no review document. Each adds only nullable columns without
a default and takes AccessExclusive on the table it changes. This blocks reads and
writes of that table until the run commits. PostgreSQL does not scan or rewrite the
table for such a column, so the duration depends on open transactions that use it.

## Release cuts

The runner applies **all** pending files in one transaction, and no option selects a
subset; see [One run, one transaction](release-preparation-0212-0216.md#one-run-one-transaction).
A file runs alone only in a release whose migration folder ends at that file. So a
cut is a commit of `staging-next`, not a setting.

In journal order, five files that must run alone (`0207`, `0210`, `0213`, `0214`,
`0216`) split the rest into groups. That gives ten releases with migrations and keeps
every proposed class. Three more releases without a migration bring the code up to the
head of `staging-next`.

Size decides where a cut ends. The hygiene plan accepts at most eight parts of 150,000
bytes for one pull request. Each commit below is a merge on the first-parent history of
`staging-next`, its folder ends at the last file named, and the plan accepts the range
from the previous cut. Cuts 4, 7, 9 and 10 end before the last commit with their folder,
because the range up to that commit needs more than eight parts.

| Cut | Migrations | Commit | Kind of run | Parts |
| --- | --- | --- | --- | --- |
| 1 | `0206` | `2b2f3f0ca1572d4b9c80613a969c03f9ff413fe7` | Planned window | 6 |
| 2 | `0207` | `dc70e28a5f58511a512e4729933d7b1a41df66bf` | Alone | 4 |
| 3 | `0208`, `0209` | `ba52642cb448dab4ca62af3cd1c563ce3d40de6f` | Additive | 5 |
| 4 | `0210` | `400f53c671eca21ea80b9ddcf67d61d2af06e09a` | Alone, quiet window, provider disabled | 7 |
| 5 | `0211`, `0212` | `1d5024a7dba04d1b1d4b1ab84db1b7d1a2a55361` | Planned window | 8 |
| 6 | `0213` | `930caa4509078b1e6fad17923c72387eaac2565a` | Alone | 2 |
| 7 | `0214` | `682f6a3edf15c25de586ae97eaba23e353d6288d` | Alone | 7 |
| 8 | `0215` | `4772b876ae605d325cb423c56cd46bd8c52d5736` | Additive | 8 |
| 9 | `0216` | `a207467f088456a783f9f9ca7883eae965ea075f` | Alone | 8 |
| 10 | `0217` | `9081c587e438246594a7bdeb8b0adc4a8aa4bad5` | Additive | 8 |
| 11 | None | `baa9a4d65da2f37a1bcfef19ccbbf4dfcfbcf90c` | Code only | 6 |
| 12 | None | `483502926c67c93fa6a54132092fed8b4f810a8c` | Code only | 7 |
| 13 | None | The `staging-next` commit at the top of this page | Code only | 2 |

Commits after cut 13 are not in this table. They include the rule for older renewal
invoices paid late, which has no migration but is not a rolling update either: stop
every server of the previous release before the new one serves. See
[Application-only JSON compatibility](migration-release-classes.md#application-only-json-compatibility)
for this condition and the steps around a rollback. Cuts 11 to 13 do not contain the
rule.

"Kind of run" follows the declared and proposed classes in
[Pending migrations](#pending-migrations). [Measure a cut](#measure-a-cut) shows how
"Parts" was counted.

`0211` can share the window of `0212` because both are declared `window`, but the
[old pods must stop before the new code serves](migration-release-classes.md#declared-classes-and-reasons).
Keeping it separate adds one release. The whole change can also go out as one planned
window. That departs from the `alone` classes and from the conditions of `0210`, needs
a recorded decision, and has the effects described under
[One run, one transaction](release-preparation-0212-0216.md#one-run-one-transaction).

What the split costs:

- **Each cut deploys the application code of that commit**, without fixes merged
  later. The reviews compare the release at `5d6d32b9c` with the new release. For one
  cut next to another, see
  [Neighbouring cuts](#neighbouring-cuts-rollout-overlap-and-rollback).
- **Between cuts 1 and 3 a workspace can lack its `main` domain.** The code of cuts 1
  and 2 does not assign `main` when a workspace verifies its first custom domain.
  Such a workspace answers with its platform address. `0209` in cut 3 repairs only
  the domains verified before it runs; see [domains without `main`](#domains-without-main).
  Keep these cuts close together, and avoid domain changes between them.
- **Cuts 10 and 11 belong close together.** The run numbers of `0217` arrive in cut 10
  (#779). The conditional campaign writes that replace whole-record saves arrive in
  cut 11 (#787).
- **`staging-next` has no `ci` push runs**: `ci.yml` starts on a push only for
  `main` and `staging`. The first full run for a cut is the one on its own
  promotion pull request.

### Measure a cut

This runs the planner that the `oss-hygiene-plan` job runs. That job takes the scripts
and the policy from the base of the pull request, so use a separate clean checkout at
the end of the previous cut (for cut 1, the head of `staging`), with Bun 1.3.6. Run it
from the root of that checkout:

```bash
echo '{}' > /tmp/event.json; : > /tmp/plan.txt
GITHUB_EVENT_NAME=push GITHUB_EVENT_PATH=/tmp/event.json \
  GITHUB_REPOSITORY=coderoadpl/togethercommunity-app GITHUB_OUTPUT=/tmp/plan.txt \
  SCAN_BASE=$(git rev-parse HEAD) HEAD_SHA=$(git rev-parse <cut commit>) \
  bun app/scripts/oss-hygiene-review.ts plan
```

`count` in `/tmp/plan.txt` is the number of parts. Above eight the command fails and
asks for a maintainer review. Every number in the table was counted this way, each cut
against the end of the one before it. A local simulation of the merges described in the
next section gave the same numbers.

The title and description of the pull request also count, and this command leaves them
out. Cut 8 has the least room: a description of 12,000 characters still gave eight parts
and one of 20,000 was refused. Keep descriptions short.

### Offer a cut as a pull request

First merge the [preparation pull request](https://github.com/coderoadpl/togethercommunity-app/pull/850)
into `staging`. Later cuts need two things from it:

- **Hygiene exceptions for cuts 5 and 8.** The scanner reads them from the base, so they
  must be in `staging` before those cuts are offered.
- **A larger heap for the type check.** The compiler's live heap was 5,753 MiB at the
  head of `staging`, 6,164 MiB at cut 9 and 6,214 MiB at cut 10; the `check` job allows
  6,144 MiB. Cut 11 already has the larger heap, and cut 12 checks types in several
  smaller programs instead.

After that merge, and after the merge of every cut, `staging` holds a commit that the
next cut does not contain. Its ruleset requires an up-to-date branch and merge commits
([AI review](ai-review.md)). So for every cut, create a branch at the cut commit and
merge `staging` into it. Then list what differs from the cut commit:

```bash
git diff --name-only <cut commit> HEAD
```

If `staging` received only the preparation and the earlier cuts, this lists
`.github/oss-hygiene/policy.json` and `app/package.json` for cuts 1–10, and only the
policy for cuts 11–13. The simulation of all thirteen merges gave this result without a
conflict. Anything else in the list is a change that the cut was not measured with.

### Production keeps the split only if it follows each cut

A production promotion must have the current `staging` head
([Promotion Guard](promotion.md#promotion-guard)), and the release workflow builds
`main`. If `staging` moves through several cuts before a promotion to `main`, the
next production run has all of their migrations pending at once. To keep the split,
promote, release and migrate production after each cut. Production can also have
files before `0206` pending: read its journal.

## Pre-checks

Run them against the target database before each cut, as the migration role. They
return counts, sizes and one migration hash, and no personal data.

### Before every cut

**1. Journal.** The hash must be the SHA-256 of the last file of the previous cut.
Before cut 1 it must be that of `0205_account_email_change_requests.sql`,
`5984b44236e1cf7f012c8062bf4f9b68366983ed3942fa589ba866882b912af2`:

```sql
SELECT hash FROM public.__drizzle_migrations ORDER BY created_at DESC LIMIT 1;
```

**2. Objects.** `present` must equal `objects` for every applied file and be 0 for
every pending file. `0209` creates no object and is not listed.

```sql
SELECT o.file, count(*) AS objects,
  count(*) FILTER (WHERE CASE WHEN o.column_name IS NULL
    THEN to_regclass('public.' || o.table_name) IS NOT NULL
    ELSE EXISTS (SELECT 1 FROM pg_attribute a
      WHERE a.attrelid = to_regclass('public.' || o.table_name)
        AND a.attname = o.column_name AND NOT a.attisdropped) END) AS present
FROM (VALUES
  ('0206', 'surface_assignments', NULL), ('0206', 'surface_assignment_events', NULL),
  ('0207', 'checkout_inline_attempts', NULL),
  ('0208', 'passkey', 'rp_id'),
  ('0210', 'sign_in_clients', 'host_challenge_hash'),
  ('0210', 'sign_in_clients', 'host_challenge_expires_at'),
  ('0210', 'sign_in_clients', 'pending_host_verified_at'),
  ('0210', 'sign_in_clients', 'host_proof_method'),
  ('0210', 'sign_in_clients', 'activated_by_user_id'),
  ('0210', 'sign_in_client_events', 'actor_user_id'),
  ('0210', 'sign_in_client_events', 'detail'),
  ('0210', 'oauth_subjects', NULL), ('0210', 'oauth_grants', NULL),
  ('0210', 'oauth_authorization_requests', NULL),
  ('0210', 'oauth_authorization_codes', NULL), ('0210', 'oauth_access_tokens', NULL),
  ('0211', 'tenant_audit_events', 'related_member_id'),
  ('0211', 'product_grants', 'transferred_from_member_id'),
  ('0212', 'tenants', 'storefront_mode'), ('0212', 'tenants', 'storefront_external_origin'),
  ('0213', 'checkout_test_tokens', NULL),
  ('0214', 'tenants', 'cross_border_vat'), ('0214', 'order_vat_decisions', NULL),
  ('0215', 'surface_assignments', 'reachable'),
  ('0215', 'surface_assignments', 'reachability_checked_at'),
  ('0216', 'free_checkout_fulfilments', NULL),
  ('0217', 'campaigns', 'run_number')
) AS o(file, table_name, column_name)
GROUP BY o.file ORDER BY o.file;
```

**3. Open transactions.** `long_transactions` should be 0. The query and its limits
are in the [release preparation](release-preparation-0212-0216.md#before-the-run).

**4. Pending list.** Give the migration process the value for the cut. The runner then
refuses any other pending list, order or file content. Set tested values for
`MIGRATION_LOCK_TIMEOUT_MS` and the longer `MIGRATION_STATEMENT_TIMEOUT_MS` too. The
[migration preflight](deployment-environments.md#optional-migration-preflight)
explains these and the database and role checks. No manifest or script in the
repository sets any of them. Cuts 11–13 have no pending file and need no value.

| Cut | `MIGRATION_EXPECT_PENDING` |
| --- | --- |
| 1 | `[{"tag":"0206_surface_assignments","hash":"01c4d3eee27d04b2347923e7f79c0e5d66a876f7488496fc5835b396d8023313"}]` |
| 2 | `[{"tag":"0207_checkout_inline_attempts","hash":"7e70dc260e075129a06f499b19eaa47f063cbce4fc1722655e71bfa0506ae6b8"}]` |
| 3 | `[{"tag":"0208_passkey_rp_id","hash":"a78bcd7077d52218ffed1710d4b1fa9ba8b6162baf3d8ae5038573d95102de19"},{"tag":"0209_surface_main_first_verified","hash":"b93ff5285d5a6a7e6f97ce7aef117f999d7d009fbc40d73e13405ef14ad3d1db"}]` |
| 4 | `[{"tag":"0210_oidc_provider","hash":"c4bb188292dd85a324068a9736881258ceb70790a23442959bf884ff31cdc4f7"}]` |
| 5 | `[{"tag":"0211_tenant_audit_related_member","hash":"16aa8b1f3a9968fc0387baae2f9e9f29f1146730c9048c57c76b0fa83a539312"},{"tag":"0212_tenant_storefront_mode","hash":"29339b1ee0cbaa941dd561cdc379865a0c36c0351addcffe9b160ca05f5b6f81"}]` |
| 6 | `[{"tag":"0213_checkout_test_tokens","hash":"8d6b9b9461e3fb4054db673453f7a4f4a3c7cd2080d8fe7946f43ac3b4872cc8"}]` |
| 7 | `[{"tag":"0214_cross_border_vat","hash":"7a30f6d81e86cff553afe8f3ff2efe255c115fe4f7666ddcd0ab331c34848d4e"}]` |
| 8 | `[{"tag":"0215_studio_reachability","hash":"ae9f3e19e3b2f5ad6c29bf8e23a1be3947c56450934fd3925f5ba264a8438cad"}]` |
| 9 | `[{"tag":"0216_free_checkout_fulfilments","hash":"d696de46735483a4662e674afbcc7294d74c44fe23639a47cebc3a938befd636"}]` |
| 10 | `[{"tag":"0217_campaign_run_number","hash":"ef21c2745a547f2e306924baccc4c4299eab66f9f51cc11e7de4e71572b44e75"}]` |

### Before one cut

The linked section holds the exact query.

| Cut | Check | Expected result |
| --- | --- | --- |
| 1 | [`0206` queries](surface-assignments-migration-review.md#scheduling-conditions) | `existing_tables` 0. Record `domain_rows` and `workspaces_to_assign`. Compare the domain choice for each workspace in `workspaces_with_a_tie`. |
| 2 | [`0207` query](checkout-inline-attempts-migration-review.md#scheduling-conditions) | `existing_tables` 0. |
| 3 | [`0209` query](surface-main-first-verified-migration-review.md#scheduling-conditions) | Record `workspaces_to_assign`. If `assigned_before` is not 0, review those workspaces first. |
| 4 | Registry queries below and the [`0210` conditions](oidc-migration-review.md#scheduling-conditions) | No row with a `state` other than `pending_activation` or `retired`. Record the counts and sizes; the review sets no limit for them. |
| 5 | [`0212` queries](release-preparation-0212-0216.md#before-the-run) | `origins_not_an_array` 0. Record `workspaces` and `workspaces_to_external`. |
| 6–10 | Objects query above | As stated there. |
| 11–13 | Journal query above | The hash of `0217`; nothing is pending. |

The `existing_tables` query of the release preparation covers `0213`, `0214` and
`0216` together. Its 0 holds only before cut 6; use the objects query from then on.

```sql
SELECT state, count(*) AS clients FROM sign_in_clients GROUP BY state;

SELECT count(*) AS client_events FROM sign_in_client_events;

SELECT pg_total_relation_size('public.sign_in_clients') AS clients_bytes,
  pg_total_relation_size('public.sign_in_client_events') AS client_events_bytes;
```

The review of `0210` also asks for lock queues and write rates on five tables, but
gives no query.

## Configuration before rollout

`apps/server/src/env.ts` reads eight variables that it did not read on `staging`. All
of them have a default or are optional, so no missing value stops the start by itself.
"From cut" is the first cut whose code reads the variable.

| Variable | From cut | Value at rollout |
| --- | --- | --- |
| `STRIPE_ELEMENTS_ENABLED` | 2 | `false` (default). A production server refuses `true`. |
| `OIDC_PROVIDER` | 4 | `disabled` (default). Enabling needs a [dated decision per environment](oidc-provider.md#enable-an-environment). |
| `OIDC_SIGNING_KEYS` (secret) | 4 | Unset. Needed only with the provider enabled. |
| `OIDC_HOST_ATTESTATION` | 4 | `disabled` (default). A production server refuses `enabled`. |
| `OIDC_SELF_APPROVAL_CLIENT_IDS` | 4 | Empty (default). |
| `BUILTIN_STOREFRONT` | 8 | `disabled` (default). `enabled` opens shop pages for every workspace in mode `builtin`, and is refused when `VERCEL_URL` is set. |
| `DEPLOYMENT_EXPOSURE` | 9 | `public` on every non-production deployment reachable without an access wall; otherwise `private` (default). See [security](security.md). |
| `INTERNAL_ROUTES` | 9 | `any-source` (default). `unproxied-only` also needs `AUTH_TRUSTED_PROXY_HEADER` to name a header that the proxy sets. |

Other configuration:

- **Smoke passwords.** With `DEPLOYMENT_EXPOSURE=public`, `SMOKE_MEMBER_PASSWORD` and
  `SMOKE_CREATOR_PASSWORD` must both be set and differ from the demo password.
  Otherwise the smoke-tenant reseed is refused.
- **Staging cluster overlay, from cut 9.** The app reads `OPERATOR_SECRET` from the
  Secret `together-staging-app-env`. The key must exist before the overlay is applied.
  The overlay sets `DEPLOYMENT_EXPOSURE=public` and `INTERNAL_ROUTES=unproxied-only`.
  Its [README](../../deploy/k8s/overlays/staging/README.md) lists the other Secrets
  and the conditions for first publication, including one reseed.
- **Stripe restricted keys.** From cut 2 a workspace that saves a publishable key for
  inline checkout also needs `setup_intent_write`. From cut 8 the
  [checklist](go-live-checklist.md#5-stripe-payment-provider) also asks for
  `invoice_read`. These are workspace settings, not deployment variables.
- **Database connections on Kubernetes.** Recalculate the
  [connection budget](kubernetes.md#connection-budget) for the new release.
- **`PROD_SMOKE_DELIVERY`** (repository variable). Leave it as it is until its
  [prerequisites](observability.md#prod_smoke_delivery) are met.

**Jobs.** The documents name no new one-off job that must run before a rollout, other
than the migration. The reseed above belongs to the first publication of the staging
cluster. [Moving a shop](storefront-switch-runbook.md) is a later, separate step for
each workspace.

**Members with passkeys, from cut 7.** A passkey on a custom domain stops working if it
is older than the domain's current record; see [security](security.md). Its holder
signs in another way and registers a new one. From cut 3 the code stores `rp_id` for
every new passkey and fills it at the first successful sign-in with an older one (read
from the code, not run). It stays empty for a passkey registered by an older release
and not used to sign in since, so the database cannot show in advance everyone who is
affected. Prepare the support answer before this cut.

## Order of operator steps

Once, before cut 1:

1. Record the [open decisions](#open-decisions) that the first cut needs.
2. Confirm that the running production promotion is finished and that the repository
   variable `STAGING_FREEZE` is not `true`.
3. Check that both branches still match this plan.
4. Merge the [preparation pull request](#offer-a-cut-as-a-pull-request).

For each cut:

1. Open the promotion pull request and wait for `dispatch-ci`, `ai-review` and
   `staging-freeze`. Do not merge yet. A merge builds the staging image but neither
   migrates nor deploys it ([how a commit gets there](staging.md#how-a-commit-gets-there)),
   and the `staging-smoke` push run that it starts waits only about 15 minutes for the
   rollout.
2. Set the configuration for the cut, including the `MIGRATION_*` values in the
   environment of the process that migrates. On staging that is the `together-migrate` Job.
3. Record a restore point, run the pre-checks and store their results.
4. Quiet or drain the traffic that the review of the file names. The repository
   contains no switch that stops traffic on staging.
5. Merge and wait for the image. Then run the staging
   [migration Job](staging.md#migrations) once with the new digest and let it finish
   before the Deployment rolls out. Expect `Migrations applied (<n> new)` with the
   number of files in the cut; for cuts 11–13 that is 0. On a refusal or failure, stop,
   check the journal and remove the cause; the runner does not retry.
6. Repeat the journal and objects queries. After cut 1, run `workspaces_without_main`
   from the [`0206` review](surface-assignments-migration-review.md#compatibility-and-rollback),
   and again after cut 3, once every process of cut 2 has stopped. After cut 5, run
   `builtin_with_origins` from the
   [release preparation](release-preparation-0212-0216.md#0212-storefront-mode).
7. Remove `MIGRATION_EXPECT_PENDING`. With the old value the next migration refuses,
   because nothing is pending any more.
8. Confirm that `/api/health` reports the merged commit and `schemaCurrent`, and that
   the `ci` and `staging-smoke` push runs are green. Re-run a smoke push run that ended
   before the rollout. From cut 9 the smoke's mail check passes only in a release that
   has `GET /api/me/sign-in-mail/latest`, which releasing commit `f3168fe4e` brings and no
   cut listed here contains; read
   [Operator routes and the smoke](staging.md#operator-routes-and-the-smoke) first.
9. To keep the split in production, follow the [production promotion](promotion.md)
   now, with the same pre-checks on the production database, before the next cut.

## Neighbouring cuts: rollout overlap and rollback

No migration was found to break a statement of the cut before it. Problems start when
the newer code has stored certain rows and the older code runs again.

**When old and new code meet.** The base manifest replaces the app with
`RollingUpdate`, so old and new pods run together. The staging overlay uses
`Recreate`: there, old code meets the new schema only between the migration Job and
the rollout, and after a rollback. New code never meets an old schema if step 5 of the
[operator steps](#order-of-operator-steps) is followed.

"Run" means that the code of the older cut ran on PostgreSQL 16 with the schema of the
newer cut and a synthetic row of the kind described. "Read" means that only the code at
the two commits was read. A rollback is one step back, to the cut before.

The evidence below was collected when four cuts ended later: cut 4 at `b485e78ea`, cut 7
at `ab61abdb6`, cut 9 at `aa5e75dce` and cut 10 at `45b34a0d5`. The migration
folder and the runner are the same at the old and the new end, so the schema is too. The
application code differs, and the runs were not repeated with the new ends. The
exception is 4 → 5: its runs with the code of `400f53c67` used the new end of cut 4, on
the schema of cut 10.

| Cuts | Older code on the newer schema | Before a rollback | Evidence |
| --- | --- | --- | --- |
| `staging` → 1 | Works. A domain it verifies after the backfill gets no `main`. | Nothing. Before going forward again, see [domains without `main`](#domains-without-main). | Read |
| 1 → 2 | Works until a workspace stores a Stripe publishable key. Then listing that workspace's secrets fails, and with it the secret list, the setup and operator readiness checks and the deep health check. Reading one key by name still works. | `publishable_keys` must be 0. Cut 2 refuses to save such a key while `STRIPE_ELEMENTS_ENABLED` is `false`. Otherwise delete both secrets with the code of cut 2. For open inline sessions see [payments](#payments-and-vat-ids-across-a-rollback). | Run: the list with each of the two keys, and again after deletion; an inline payment. Read: the callers and the flag |
| 2 → 3 | Works. A domain it verifies gets no `main`, also after `0209`. | Nothing. Before going forward again, see [domains without `main`](#domains-without-main). | Run |
| 3 → 4 | Works until a sign-in client is active. One active client makes the client list of its workspace fail; rotating or retiring that client fails too. A pending client with a stored host proof causes no failure. | `active_clients` must be 0. Otherwise do not roll back; follow the [`0210` review](oidc-migration-review.md#compatibility-and-rollback). With the provider disabled no client can be activated. | Run: list, rotate and retire. Read: the flag |
| 4 → 5 | Works until staff change a member's e-mail address or transfer access. Then every page of that workspace's audit list that contains such an event fails. Later events move it to an older page, but it stays. It also keeps the transfer origin on a grant when the holder buys the product, is granted it by staff or gets it from an import, so a later refund that cut 5 processes ends that access. | Stop the pods of cut 4 before cut 5 serves. Before a rollback, record `new_audit_events` and `transferred_grants`. No setting prevents these events, and the audit history must not be deleted for a rollback. Before cut 5 processes refunds again, repair the grants as described for [`0211`](migration-release-classes.md#declared-classes-and-reasons). | Run: each of the two event kinds; a purchase, a staff grant and an import with the code of `400f53c67`, each followed by the refund step of `0b8a8c91a`. Read: which actions store them |
| 5 → 6 | Works. It never purges test-purchase tokens. | Count the [tokens past retention](release-preparation-0212-0216.md#0213-checkout-test-tokens). | Read |
| 6 → 7 | Works until a VAT decision is stored for an order of a demo workspace. Then the demo reseed and the platform data reset fail on a foreign key. Other workspaces are not reseeded. A sales-link order that cut 6 processes is stored without the buyer's EU VAT id. | If a reseed is needed after the rollback, `demo_decisions` must be 0; the reseed of cut 7 deletes them. Pause sales-link checkouts for foreign companies; see [VAT ids](#payments-and-vat-ids-across-a-rollback). For the other effects see [`0214`](release-preparation-0212-0216.md#0214-cross-border-vat). | Run: the reseed with and without a decision; a sales-link order. Read: the data reset and the reseed of cut 7 |
| 7 → 8 | Works with stale data. Moving Studio to another domain keeps the reachability result of the old one; see [`0215`](migration-release-classes.md#declared-classes-and-reasons). | Avoid moving Studio. If it was moved, clear the role and set it again with cut 8. | Run: the move. Read: the repair |
| 8 → 9 | Works. It does not process a pending free-checkout fulfilment. | Stop free checkouts and let cut 9 finish; [`pending` must be 0](release-preparation-0212-0216.md#0216-free-checkout-fulfilments). | Read |
| 9 → 10 | Works on the schema. It saves a campaign as the whole record it read, and deletes it by id only, so it can overwrite or remove a newer change; see [`0217`](migration-release-classes.md#declared-classes-and-reasons). | Pause campaigns, then stop all servers and workers of the other cut before starting this one. Do the same for the rollout. | Run: a stale save and a deletion |
| 10 → 11 | Same schema. Cut 10 still starts a campaign and stores a staff change as the whole record it read, and deletes by id only. | As for 9 → 10, also for the rollout. | Read, for campaigns only |
| 11 → 12, 12 → 13 | Same schema. | Not established. | None |

A rollback over several cuts meets the conditions of every pair it crosses. That case
was not run.

The counts named above, with no personal data. Each query needs the table of its cut;
`transferred_grants` ran on the schema of cut 10, the others on that of cut 7:

```sql
SELECT count(*) AS publishable_keys FROM tenant_secrets
WHERE key IN ('stripe.publishableKey', 'stripe.testPublishableKey');

SELECT count(*) AS active_clients FROM sign_in_clients WHERE state = 'active';

SELECT kind, count(*) AS new_audit_events FROM tenant_audit_events
WHERE kind IN ('member.email_changed', 'member.access_transferred') GROUP BY kind;

SELECT count(*) AS transferred_grants FROM product_grants
WHERE transferred_from_member_id IS NOT NULL;

SELECT count(*) AS demo_decisions FROM order_vat_decisions
WHERE tenant_id IN ('tenant-studio', 'tenant-acme', 'tenant-akademia');
```

**Existing tests.** A separate study ran selected tests of each older cut against the
schema of the newer one. Its result files were read here; the run
was not repeated. Seven tests failed, and none shows a further incompatibility:

- three in 3 → 4 expect the old checks to refuse rows that `0210` allows;
- two in 4 → 5 and the same two in 6 → 7 use the base database, which that run had not
  migrated. Run again at cuts 4 and 6 on a migrated database, they pass;
- two in 6 → 7 test a CI action and use no database. Their cause was not established.

### Payments and VAT ids across a rollback

"Run" and "Read" have the meaning given above. "Study" marks a result of a separate
study that was not repeated here.

**A payment completed in an inline session after a rollback from cut 2.** Both cut 1 and
the code of `staging` fulfil it. The order is paid, access is granted, the row in
`checkout_inline_attempts` stays unchanged, and a redelivery creates no second order.

- Run: signed `checkout.session.completed` events for a one-time and a monthly order,
  each delivered twice to the older code and once more to cut 2.
- Read: the webhook code does not use `checkout_inline_attempts`. Between `staging` and
  cuts 1 and 2, `stripe-webhook.ts` differs by one line, which concerns test-mode members.
- Study: company-invoice and test-mode orders. A forced failure in the older code left an
  unresolved row in `payment_event_rejections`; cut 2 completed the order on redelivery.

Before the rollback, with the code of cut 2: set `STRIPE_ELEMENTS_ENABLED` to `false` and
delete both publishable-key secrets, but keep the webhook secret. While a publishable key
is stored, the older code cannot list the workspace's secrets; fulfilment still works.
After the rollback, check `together orders rejected-payments` for each affected workspace
and resend the failed events from the provider's dashboard; see
[payments that could not be recorded](payments.md#payments-that-could-not-be-recorded).

**The EU VAT id after a rollback from cut 7.** Cut 7 stores `euVatId` in `orders.billing`
only for a direct sales-link checkout. That checkout is always a one-time payment, so
subscription renewals are not affected.

- An id that is already stored stays. Cut 6 does not see it when it reads the order, and
  its billing repair skips the row as unreadable. Run: a redelivery to cut 6. Read: the
  repair. Study: refunds, a billing correction, the repair and member erasure.
- **A sales-link order that cut 6 processes first is paid and gives access, but has no
  id.** A redelivery to cut 7 does not add it (run), and neither does the billing repair
  (read). A database trigger refuses a manual change while the order is `paid` (run). The
  trigger does not protect a refunded or partly refunded order (run); do not use that to
  edit the billing data.

Before the rollback, pause sales-link checkouts for foreign companies and hold their
invoices until the roll forward. Pausing a link does not close a checkout session that is
already open, so a payment can still arrive.

After the roll forward, list the orders paid while cut 6 was running (run on the schema
of cut 7):

```sql
SELECT id FROM orders
WHERE sales_link_id IS NOT NULL
  AND billing ->> 'country' IS DISTINCT FROM 'PL'
  AND billing ->> 'nip' IS NULL
  AND NOT billing ? 'euVatId'
  AND paid_at >= '<start of the rollback>'
  AND paid_at < '<end of the roll forward>';
```

The list also contains foreign buyers who gave no VAT id. It omits a buyer with a Polish
billing address and a foreign VAT id. For each order, read the id from the checkout
session in the provider's dashboard, then handle the VAT and the invoice by hand.

### Domains without `main`

The code of `staging` and of cuts 1 and 2 does not assign `main` when a workspace
verifies its first custom domain. From cut 1 on, such a workspace answers with its
platform address. `0209` repairs only domains verified before it runs, and it runs
once. Cut 3 assigns `main` to a first verified domain itself, but it does not repair a
workspace that an older process left without one, even when a second domain is verified
later (run).

So count `workspaces_without_main` from the
[`0206` review](surface-assignments-migration-review.md#compatibility-and-rollback)
again after cut 3, once every process of cut 2 has stopped, and repair the workspaces
with `tenant surfaces set main <domain>`. Do the same after returning from a rollback
to an older cut.

## Open decisions

None of these is recorded as made in the repository, except where the text says so.

| Decision | Who decides |
| --- | --- |
| Separate releases as in the [release cuts](#release-cuts), with or without a separate release for `0211`, or one combined window that departs from the declarations | Operator proposes; installation owner decides for its own database |
| Whether production follows every cut | Installation owner |
| Date, length and traffic drain of each window; timeouts; pause limit | Operator |
| The proposed classes for `0206`, `0207` and `0209`. Declaring them needs a tested detector rule first | Repository owner, through a reviewed change |
| `0210` on staging: execution of the reviewed SQL was approved on 2026-12-17, under the conditions in its [review](oidc-migration-review.md#scheduling-conditions). The [approval](https://github.com/coderoadpl/togethercommunity-app/pull/633#issuecomment-7812455628) calls the file `0197_oidc_provider.sql`, its number at that time | Decided |
| `0210` on production, and enabling the provider anywhere | Repository owner, each with a separate dated decision |
| Forwarded storefront paths and the accepted checkout return origins (`CLAUDE.md`), and the [surface domains record](decisions/2026-12-22-surface-domains-and-storefront.md) | Repository owner, by an approving review of the promotion to `main` |
| The [storefront analytics proposal](decisions/2026-12-24-storefront-analytics-proposal.md) | Repository owner |
| `BUILTIN_STOREFRONT=enabled`, and moving a workspace's shop | Installation owner, after the rollout |
| Whether a shared cache may keep storefront pages for 30 seconds, although each answer carries its own nonce. The code uses only the browser's cache; the [open question](https://github.com/coderoadpl/togethercommunity-app/pull/777) arrives with cut 12 | Repository owner |
| Inline Stripe payments: the decision of 2026-12-22 excludes a merge to `main`, a production deployment and live payments, and the code is part of cut 2 | Repository owner, before the promotion to `main` that contains it |

## What a promotion pull request meets today

This section was read from the workflow files; only the deterministic hygiene scan was
also run. For a pull request, `ci`, `ai-review` and `staging-freeze` use the workflow
file of the merge result. `oss-hygiene` and the scripts of `ai-review` come from the
base, `staging`.

| Check | Required on `staging` | Result for the whole of `staging-next` |
| --- | --- | --- |
| `staging-freeze` | Yes | **Fails** while `STAGING_FREEZE` is `true`. After the variable is cleared, re-run the check; clearing it does not re-run anything. |
| `ai-review` | Yes | Not determined. The reviewer must answer `FAIL` when it cannot finish the review, and this change has 1,222 files. Its rules allow only additive, compatible migrations; the `UPDATE` in `0212` and the replaced checks in `0210` and `0212` are the likely questions. |
| `dispatch-ci` | Yes | Not determined. Every required job must pass: `check`, `visual`, `smoke`, `backup-image` and 14 `e2e` suites. `package.json` and the lockfile change, so the production dependency audit blocks here, and a new advisory can fail it on any day. |
| `oss-hygiene-plan` | No | **Expected to fail.** The script on `staging` accepts at most eight parts of 150,000 bytes; the plain diff is about 7.8 MB. It then asks for a maintainer review. |
| `oss-hygiene-deterministic` | No | **Expected to fail.** The scanner and policy of `staging`, run locally over each cut without the private terms, report two findings: one in cut 5 and one in cut 8. In cut 5 it is an IPv4 test value that a commit of #747 added and a later commit replaced; the policy on `staging-next` has no exception for it either. In cut 8 it is a byte sequence in a screenshot of #760; the policy on `staging-next` has the exception. The [preparation pull request](#offer-a-cut-as-a-pull-request) adds both to `staging`. The job also has a limit of 10 minutes; an earlier local run over the whole range up to `45b34a0d5` took over 7. |
| `cla`, `codeql`, `visual-golden-gallery` | No | No reason to fail was found in the files. The gallery only comments. |

"Required" is the list in `ci/dispatch-ci.manifest.json`; read the live ruleset
before relying on it. `promotion-guard` runs only for pull requests to `main`.

The [release cuts](#release-cuts) change two of these results. The hygiene plan accepts
each cut. With the preparation pull request in `staging`, the deterministic scan reports
nothing for any cut in the simulated merges, again without the private terms. A smaller
change also helps `ai-review`, but its result for a cut is not determined.

## What was not established

- The state of any deployment: applied migrations, row counts, traffic, open
  transactions, variables and secrets.
- Two versions running at the same time. The [pairs of cuts](#neighbouring-cuts-rollout-overlap-and-rollback)
  were checked with older code on the newer schema, without a started application. Only
  the audit list in 4 → 5 was also requested from a started server of cut 4.
- Fulfilment after a rollback with real provider events, and when the provider redelivers
  them. The runs used events signed locally.
- The buyer's page in a browser after a rollback.
- An inline checkout with a coupon, completed after a rollback.
- An invoice that cut 6 issues for a sales-link order without its EU VAT id.
- Whether the code of an intermediate cut passes all gates today.
- The outcome of the checks marked "not determined" above.
- How many members the passkey rule affects.

The ten cuts with migrations were run in order on PostgreSQL 16.16 with the
repository's runner, the migration folder of each cut, the `MIGRATION_EXPECT_PENDING`
value above and five synthetic workspaces. It used the later ends of cuts 4, 7, 9 and 10
that [Neighbouring cuts](#neighbouring-cuts-rollout-overlap-and-rollback) names; their
migration folder is the same. Each run applied exactly the listed files. The queries on
this page, except `transferred_grants`, and the pre-checks of the reviews ran at their cut
with the expected results, including one `main` domain that was verified after cut 1
and assigned by `0209`. No application was started. This shows that the order works,
not how long it takes or what it blocks on real data.

## When a branch has moved

1. List the files that `staging-next` has and `staging` lacks:

   ```bash
   git diff --name-status origin/staging origin/staging-next -- app/drizzle
   ```

2. A new migration needs a class, a row in the tables above and a cut. A change without
   a migration can also need a stop of the previous release; check
   [Application-only JSON compatibility](migration-release-classes.md#application-only-json-compatibility).
3. Compare `app/.env.example` and `app/apps/server/src/env.ts` between the branches for
   new variables.
4. [Measure](#measure-a-cut) the last cut again up to the new head. If the plan refuses
   it, end that cut at an earlier merge and add another. If `staging` received anything
   other than the preparation and a cut, measure every remaining cut again.
5. Replace the commits at the top only after these checks.
