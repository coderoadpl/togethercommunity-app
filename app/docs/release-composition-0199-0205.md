# Release composition for migrations 0199–0205

**Status: proposal, not approved. It proposes that migrations 0199–0205 ship in
one release. That departs from the `alone` rule for 0204 and 0205. Only the
repository owner's personal approving review on the release pull request, for the
exact head commit that contains this record, can approve it. That same head must
pass the applicable repository merge gates.**

The release pull request is the [promotion](promotion.md#promotion-guard) from
`staging` to `main` that carries these migrations. Until such a review exists,
the [`alone` rule](migration-release-classes.md#classes) stands without
exception, and nobody may cite this file as a waiver of it.

- Merging this file into `staging` approves nothing. Passing checks, an AI PASS
  or a merge of the release pull request without that review is not approval
  either.
- Approval does not carry over to another head: a new head on the release pull
  request needs a new review. A review of a head that does not contain this
  record does not approve this proposal.
- If the release pull request merges without that review, the proposal lapses and
  has to be proposed again in a new pull request.
- The approving review is itself the evidence of approval. Recording it in this
  file is not a condition of running the migrations, and a commit that does so on
  `staging` before the release pull request merges gives that pull request a new
  head.

The proposal covers only the seven files listed below with their SHA-256 hashes.
It covers no changed file and no further migration in the same release. The class
review, the lock analysis and the rollback notes are repository review, not words
of the owner. This record is not approval of any commit, merge or deployment, and
it does not state that a restore point or a copy exists.

## Limits of this record

Neither this file nor the description of the release pull request proves an owner
decision. Nothing in this record permits an e-mail effect.

## Why one release is proposed

- The migration runner applies all pending migrations in one transaction, so one
  release run applies all seven or none of them
  ([what one transaction means](#what-one-transaction-means)).
- 0204 and 0205 only create new tables with their indexes. They change no
  existing row and scan no existing table.
- 0199–0203 already need a planned quiet window. One release needs one such
  window for all seven.

The cost is lock time. 0204 and 0205 add a lock on `user`, and they extend the
locks that 0199–0203 already hold until the commit. A failure in 0204 or 0205
also rolls back 0199–0203.

### The alternative: separate releases

Following the `alone` rule means 0199–0203 first, then 0204, then 0205, each in
its own release with its own restore point and rollout. Each transaction then
holds fewer locks, and a failure affects only its own release.

Because a run applies every pending migration, each earlier release has to be
built from a commit that does not yet contain the later migrations. `staging`
already contains all seven and is the only source of a
[promotion](promotion.md#promotion-guard), so the split takes further changes
on `staging` and a separate promotion for each release. If this proposal is not
approved, this alternative applies.

## Restore point before promotion, copy before release

These are two different things, and a single release of these seven migrations
requires both:

- **Before promotion:** the rule in
  [deployment environments](deployment-environments.md#runtime-and-build-configuration)
  requires an owner-recorded database restore point before the promotion of a
  release containing a constraint or destructive migration. 0201 and 0203 add
  constraints, so it applies, whether or not this proposal is approved.
  Promotion is the pull request from `staging` to `main`, so this restore point
  comes before that merge.
- **Right before the release:** a database copy, which this proposal adds as a
  condition of the single release. On Kubernetes a merge to `main` does not start
  the migrations, so the release can come later and the data can change in
  between. This copy is taken immediately before the migrations run.

Approval of this proposal would not waive or change the restore point before
promotion, and neither one replaces the other. This record is not the
restore-point record, and it does not claim that either has been taken.

## Declared and reviewed classes

Declared classes are those in `drizzle/release-classes.json`. Reviewed classes
come from reading each SQL file against
[migration release classes](migration-release-classes.md#classes).

| Migration | Declared | Reviewed | Reason |
|---|---|---|---|
| `0199_shipment_tracking_history` | `unknown-needs-review` | `window` | Two new tables with foreign keys to `tenants`, and a non-concurrent partial index on the existing `order_shipments`. The index build blocks writes to that table. Additive. |
| `0200_shipment_tracking_event_scope` | `unknown-needs-review` | `window` | Adds and constrains `environment` and replaces a unique index on the events table that 0199 creates, which is empty in this release. Then one `UPDATE` sets `tracking_refresh_due_at` on existing `order_shipments` rows: bought InPost ShipX shipments with a provider id, no due time and a stored status other than the five literal values `delivered`, `returned`, `returned_to_sender`, `canceled` and `cancelled`. Every `UPDATE` is `window`. |
| `0201_organization_storage` | `window` | `window` | Adds nullable `tenant_config_sources.subfolder`, replaces the `config_group` check with the same list plus `storage`, and adds a `subfolder` check. Both checks are validated by a table scan. Existing rows pass: the new list contains the old one and `subfolder` is null. |
| `0202_marketing_outbox_uncertain_resolution` | `window` | `window` | Adds seven columns to `marketing_outbox` (two `NOT NULL` with a constant default, no table rewrite), updates the rows with status `uncertain` (`uncertain_at` and `uncertain_cause`, both new), and builds two non-concurrent partial indexes. |
| `0203_product_variant_position` | `unknown-needs-review` | `window` | Adds nullable `products.variant_position` and a check without `NOT VALID`, so `products` is scanned under an exclusive lock. Existing rows pass because the column is null. Additive in effect. |
| `0204_push_devices` | `alone` | `alone` | One new table with foreign keys to `user` and `tenants`, and indexes on that table only. Additive. |
| `0205_account_email_change_requests` | `alone` | `alone` | One new table with foreign keys to `user` and `tenants`, two checks, and indexes on that table only. Additive. |

No file drops a table or a column or changes a column type. 0200 and 0202 do
write to existing rows, only to the columns named above.

For 0204 and 0205 the class stays `alone`; the proposed single release would
depart from it for this release only. Review found no statement in them that
depends on, or conflicts with, 0199–0203. What a shared release would add is lock
time, described below.

### Why `release-classes.json` is unchanged

The doctrine asks a reviewer to resolve an `unknown-needs-review` class before
execution is scheduled, but not by lowering the declaration. A declaration
weaker than the detected minimum fails `migration-release-lint`, and "a `window`
label cannot replace an unknown minimum"
([add a migration](migration-release-classes.md#add-a-migration)).
Changing the minimum would take a new tested detector rule. The declared values
of 0199, 0200 and 0203 therefore stay, and the table above is the resolution.

## What one transaction means

The migration runner applies all pending migrations in one `READ COMMITTED`
transaction ([migration journal](deployment-environments.md#migration-journal)).
If exactly these seven migrations are pending, they apply atomically; confirm
that list before the release with a read-only query of the migration journal.
Every lock is kept until the final commit, so each wait below lasts from the
named migration to the end of 0205, not for one statement.

### Existing application tables

| Table | Strongest lock, held from | What waits until the commit |
|---|---|---|
| `tenants` | `SHARE ROW EXCLUSIVE`, 0199 | Writes. Reads and foreign-key checks from other tables continue. |
| `order_shipments` | `SHARE`, 0199; also `ROW EXCLUSIVE`, 0200 | Writes. Reads continue. |
| `tenant_config_sources` | `ACCESS EXCLUSIVE`, 0201 | Reads and writes, so also any request that resolves inherited configuration. |
| `marketing_outbox` | `ACCESS EXCLUSIVE`, 0202 | Reads and writes: marketing dispatch and its feedback. |
| `products` | `ACCESS EXCLUSIVE`, 0203 | Reads and writes, including foreign-key checks against `products`: catalogue, checkout and Studio. |
| `user` | `SHARE ROW EXCLUSIVE`, 0204 | Writes. Reads and foreign-key checks from other tables continue. |

From 0204 to the commit all six are held together. The duration depends on the
row counts of `order_shipments`, `tenant_config_sources`, `marketing_outbox` and
`products`, which are scanned or indexed in turn. It depends on the installation
and was not measured.

Outside this table, the four new tables (`order_shipment_tracking_events`,
`shipx_tracking_webhooks`, `push_devices` and
`account_email_change_requests`) are held under `ACCESS EXCLUSIVE`, and the
journal `public.__drizzle_migrations` under `ROW EXCLUSIVE`.

Each lock request also waits for transactions that already hold a conflicting
lock on the table. While it waits, new requests that conflict with it queue
behind it; requests that do not conflict continue. The release therefore needs a
planned quiet window and `lock_timeout` set as the default of the migration
role, so that a blocked request ends in a full rollback instead of an unbounded
wait.

## Keep organization storage unconfigured after the release

0201 lets an organization configure a storage connection and lets its workspaces
inherit it. The [application rollback](#rolling-the-application-back) below does
not cover either. An installation that wants to keep that rollback must not
configure an organization storage connection or switch a workspace to inherited
storage.

This rule ends only when the installation's production smoke test (`prod-smoke`
or its equivalent) has passed against the exact deployed commit and the owner
responsible for the release has decided that rollback to the previous release is
no longer needed.

The application does not enforce the rule. Any organization owner can configure
storage as soon as the new release serves, so an operator has to tell
organization owners before the upgrade. A workspace that uses its own storage
connection is not affected ([storage](#organization-storage-0201)).

## Rolling the application back

This section applies to any installation that upgrades from the last release
whose newest migration is `0198`, called the previous release below. The
migrations stay in place after an application rollback. Any `MIGRATION_*` option
that is set must be removed before the previous release is started, because it
turns on the
[migration preflight](deployment-environments.md#optional-migration-preflight),
which refuses journal rows that the previous release does not know. This section
describes the incompatibilities found by reading that release's code against the
new schema and the new release's code. No rollback was rehearsed, and the list
is not a guarantee that no other incompatibility exists.

**Before the rollback**, while the new release still serves:

1. Confirm that every secret to be deleted or overwritten, including retained
   workspace credentials, can be restored from the operator's own store. Record
   each original source and which workspace keys were absent. Do not proceed
   otherwise ([secret keys](#secret-keys-the-previous-release-rejects)).
2. Confirm that no organization has a storage connection and no workspace has a
   `storage` configuration source ([how to
   check](#organization-storage-0201)). If either exists, or an organization
   cannot be checked, this procedure does not cover the case: do not start the
   application rollback, repair forward on the new release instead.
3. Use workspace credentials for the same ShipX organization id in each
   environment. Otherwise suspend label purchases before switching sources and
   reconcile outstanding shipments in Manager Paczek; a different organization
   id prevents continuing those shipments through the restored connection. Then
   suspend ShipX webhook ingress, let already admitted webhook requests finish,
   switch inheriting workspaces to their own working credentials and delete the
   signing secrets, in this order ([secret
   keys](#secret-keys-the-previous-release-rejects)).
4. Stop operator resolution of `uncertain` messages, let the marketing tick finish
   waiting receipts and queued retries, then hold the scheduled jobs and every
   other marketing dispatch ([marketing](#marketing-outbox-0202)).
5. Decide open product proposals that set a variant position, and accept no new
   ones until the previous release serves
   ([products](#product-variant-position-0203)).
6. Stop ShipX label purchases, or, if step 3 allows them, plan the reconciliation
   in step 11 ([tracking](#shipment-tracking-0199-0200)).
7. Suspend member erasure, or prepare the targeted clean-up
   ([member data](#push-devices-and-e-mail-changes-0204-0205)).

**During the rollback:**

8. Keep the holds of steps 3 and 6 until step 11, of step 4 until step 12 and of
   step 7 until step 13, and keep the stored SNS receipts
   ([marketing](#marketing-outbox-0202)). Before the new release serves again,
   stop manual shipment refreshes, Furgonetka purchases and purchase retries
   through Studio and the API. Have staff with shipping permission close all
   open InPost order details in every tab and window, including the order side
   panel in the sales list, and keep them closed: an existing page can refresh
   automatically on focus or reconnection. If closure cannot be confirmed, block
   and verify the Studio refresh route
   `POST /api/orders/:orderId/shipx/refresh` at the proxy or edge. Drain
   outstanding requests and keep these holds through the checks and `UPDATE` in
   step 11 ([tracking](#shipment-tracking-0199-0200)).

**After returning to the new release:**

9. Keep every hold until the step below that releases it. Restore the ShipX
   configuration source and signing secrets. After restoring ShipX inheritance,
   restore replaced workspace ShipX credentials and remove temporary ShipX keys
   that were originally absent
   ([secret keys](#secret-keys-the-previous-release-rejects)).
10. Keep organization storage unconfigured. It may be configured again only once
    the new release serves and the [rule for the
    release](#keep-organization-storage-unconfigured-after-the-release) has
    ended.
11. Check final statuses and the e-mail effect; then, if ShipX labels were
    bought during the rollback, run the `UPDATE` of 0200 again. After that,
    reopen webhook ingress, remove any temporary Studio refresh block and permit
    manual refreshes, opening InPost order details and label purchases. Then
    permit Furgonetka purchases and purchase retries again
    ([tracking](#shipment-tracking-0199-0200)).
12. Repair the `uncertain` rows, then reconcile the ignored `Send`
    confirmations, then release the scheduled jobs, which also resumes tracking
    dispatch, and any other marketing dispatch. Permit operator resolution last,
    without retries for the campaigns withheld
    ([marketing](#marketing-outbox-0202)).
13. Resume member erasure after any targeted clean-up
    ([member data](#push-devices-and-e-mail-changes-0204-0205)).

### Shipment tracking (0199, 0200)

The previous release does not read the two new tables. It records no tracking
events and does not mark orders shipped from carrier observations, so the history
has a gap and staff mark those orders by hand. It reads
`tracking_refresh_due_at` for Furgonetka shipments only, so the values set on
ShipX rows have no effect there.

An InPost ShipX label bought on that release gets no `tracking_refresh_due_at`,
and the tracking queue of the new release skips rows without one. Running the
`UPDATE` of 0200 again gives such rows a due time. The `UPDATE` selects bought
ShipX rows with a provider id, no due time and none of the five literal excluded
statuses (`delivered`, `returned`, `returned_to_sender`, `canceled`,
`cancelled`). The stored status is the carrier's own text, so check final
statuses in another spelling before running it again.

The first refresh of such a row can mark a paid or partially refunded order that
still waits for packing as shipped
([tracking](shop.md#tracking-webhooks-and-history)). For automatic dispatch,
the first stored poll or manual refresh of the same provider shipment that
reports `dispatched`, `in_transit`, `out_for_delivery` or `delivered` decides.
The first three permit a shipment e-mail; `delivered` marks the order shipped
without one. Webhook observations and other statuses do not count. Test orders
and simulated Furgonetka shipments send no e-mail. ShipX and Furgonetka
shipments that were due before the rollback are refreshed on return as well and
can have the same effect. Nothing in this record permits that e-mail effect, so
settle it before any refresh runs.

Tracking dispatch runs inside the scheduled `GET /api/internal/dispatch-email`,
so the [hold of the scheduled jobs](#marketing-outbox-0202) covers it and nobody
may call that endpoint by hand. Carrier webhooks only schedule a refresh for
that dispatch. A confirmed Furgonetka purchase, also one confirmed by a retry,
refreshes its shipment at once, and so does opening an InPost order in Studio
with permission to ship. A page already open can refresh again on focus or
reconnection. No switch that suspends manual refreshes or Furgonetka purchases
is documented, so tell staff and API callers to stop all of these, and staff to
close open InPost order details as in step 8.

### Organization storage (0201)

Three listings are the reason for the [rule for the
release](#keep-organization-storage-unconfigured-after-the-release). The first
two problems start before any workspace inherits storage:

- Configuring organization storage stores the organization secret
  `s3.configuration`. The previous release rejects the key, so the organization's
  secret listing fails while the secret exists.
- The same step records the audit event `storage.configured`. That release rejects
  the kind, so the organization's audit listing fails whenever the requested page
  of newest events contains one. The event stays when the connection is removed,
  so a connection configured and removed before the rollback still causes this
  failure.
- A workspace that inherits storage has a `storage` configuration source. That
  release rejects the value, so the workspace's configuration-source listing
  fails while the source exists.

**Check for step 2.** While the new release serves, verify the API origin of the
installation and use an owner or admin session for that origin. Run both commands
for every organization of the installation
([CLI](cli.md#organization-storage-and-source)). Replace `<api-url>` with the
verified origin and `<organization>` with the organization ID. Before running the
checks, run `pnpm --silent run cli --api-url <api-url> org list` with the same
session. Confirm that the intended ID is present and does not equal another
listed organization's slug. If either condition fails, count the check as not
done. Do not rely on the repository-local CLI default. A check that ends in an
error, for example because there is no session for that origin, counts as not
done, never as clean.

```bash
pnpm --silent run cli --api-url <api-url> org secret list --org <organization>
pnpm --silent run cli --api-url <api-url> --json org storage show --org <organization>
```

The first must not list `s3.configuration`; the second must report
`inheritingWorkspaces` as 0. Only a workspace linked to an organization can have
a `storage` source, so the second result covers all workspaces. Both commands
only read, and each needs an owner or admin of that organization. No single
listing covers all organizations: `org list` shows only the caller's own. The
operator of the installation, who creates every organization, has to take the full
list from their own records and get the result from an owner or admin of each one.

### Secret keys the previous release rejects

The new release accepts three secret keys that the previous release rejects:
`s3.configuration` for an organization, and `shipx.sandbox.webhookSecret` and
`shipx.production.webhookSecret` for a workspace or an organization. The two
ShipX keys come from the new release's code, not from a migration. While a
workspace or an organization has one of these keys, its secret listing fails on
that release. Listing recovers only after all unsupported keys have been removed.

Before deleting organization webhook secrets, provision working workspace
credentials, with the ShipX organization id that step 3 requires, and switch
every inheriting workspace off organization ShipX. While a workspace still
inherits, the ShipX configuration refuses its credentials; store them through
the generic workspace secret route, `POST /api/tenant-secrets` ([shared
connection](shop.md#organization-connection)). That route replaces
credentials the workspace retained from before it inherited. A workspace without
its own ShipX sender cannot save one in the ShipX configuration while it
inherits; save it after the switch and before the next label purchase. Verify
that the organization permits deletion: it is refused while a workspace inherits
the configuration group of the key and while the organization is suspended.

Deleted and replaced values cannot be read back from the application, so step 1
comes before any of these changes. Do not configure
`shipx.sandbox.webhookSecret` or `shipx.production.webhookSecret` again until
step 9, or `s3.configuration` until step 10 permits it.

A ShipX webhook URL without a signing secret accepts unsigned notifications from
whoever holds the URL
([ShipX tracking webhook](security.md#shipx-tracking-webhook)). Suspend webhook
ingress before removing signing secrets; restore the configured source and
signing secrets before reopening ingress in step 11. No switch in the application
that suspends this ingress is documented. The operator has to block `GET` and `POST`
under `/api/webhooks/shipx/` at their own proxy or edge and verify the block;
stopping only the signing relay leaves the URL open. The previous release has no
such route, so the exposure exists while the new release serves without the
secret.

### Marketing outbox (0202)

**Holding dispatch.** Keep marketing dispatch and operator resolution of
`uncertain` rows paused across the version change until the repair below is
complete. One endpoint, `/api/internal/marketing/tick`, processes receipts,
dispatches and applies retention. On Kubernetes the documented hold is the
`suspend-app-crons` component
([scheduled endpoints](kubernetes.md#scheduled-endpoints)); with another
scheduler, stop the same scheduled calls there. The component suspends all
application CronJobs, including scheduled automatic invoicing, KSeF dispatch,
transactional e-mail, tracking, imports and domain checks. Request-triggered work
can still run, including transactional e-mail retries. Budget the interruption,
monitor invoice and delivery backlogs, and verify recovery after step 12.

Suspension does not cancel already running Jobs or direct calls; wait for
outstanding dispatch requests to finish. It does not stop a separately run
`worker:marketing` process either ([marketing
worker](deliverability.md#cadence-budgets-and-throughput)); stop that
process, and let nobody call the tick by hand. No switch is documented for
marketing alone or for the two operator actions, mark as not sent and retry;
tell staff not to use these actions.

**Rows.** The previous release's inserts omit the new columns and get null or the
default 0. Rows the new release has already closed as `failed` stay closed there,
also when delivery feedback arrives. A retry that an operator queued on the new
release can be sent by the previous release. If it becomes `uncertain` again, it
keeps its earlier `uncertain_at` and is not offered for another retry.

**Repair.** Dispatch on that release can mark a row `uncertain`, after an expired
lease or an unconfirmed send, without setting `uncertain_at`. The new release
never offers such a row for retry, and its dispatch closes the row as `failed`
once `updated_at` is older than the expiry time, still without `uncertain_at`.
After returning to the new release, and before its marketing dispatch runs, apply
the `UPDATE` of 0202 again, limited to rows with status `uncertain` whose
`uncertain_at` is null: `uncertain_at` takes `updated_at` and `uncertain_cause`
takes `legacy`.

**`Send` confirmations.** The new release uses the SES `Send` event as evidence
that SES accepted a message. The previous release stores a `Send` notification as
`ignored` when it arrives, also while the tick is held, and its tick sets a
waiting one to `ignored`. The new release does not process ignored receipts
again, and its check before a retry does not count them. Preserve SES `Send`
feedback across the rollback and reconcile ignored confirmations before
permitting operator retries; the timestamp repair alone cannot recover acceptance
evidence. A retry permitted without that evidence can send a message a second
time ([dispatch and feedback](deliverability.md#durable-dispatch-and-feedback)).

No command that processes ignored receipts again is documented. After stopping
scheduled and direct dispatch and draining in-flight ticks, match ignored
confirmations against all retry candidates, including failed rows closed as
`expired` or `operator_not_sent`, and all remaining `dispatching` rows that may
become uncertain on lease recovery. Withhold the entire affected campaign until
acceptance is ruled out, including for candidates still in quarantine; the retry
action cannot exclude individual messages. The tick deletes the raw body of
processed and ignored receipts after `MARKETING_RETENTION_RAW_SNS_INBOX_DAYS`, so
finish the matching before it runs again.

### Product variant position (0203)

The previous release omits the nullable column, keeps a stored value on update and
does not order variants by it. Product history entries written by the new release
have snapshot version 13, and that release reads up to version 12, so it can
neither open nor restore those entries. They stay stored and are readable again
on the new release. A product change proposal whose input contains
`variantPosition` fails that release's strict input check when it is approved.

### Push devices and e-mail changes (0204, 0205)

The previous release does not use the tables. It has no route that confirms an
e-mail change, so links already sent do not work during the rollback.

Its member erasure does not delete from the two tables, which the current
[member erasure](member-erasure.md) does. Deleting the auth user cascades to
both tables. If the auth user survives, tenant-scoped rows remain; suspend member
erasure during rollback or arrange targeted reconciliation before severing the
identifier. After the erasure the member row no longer holds the auth user id, so
the remaining rows cannot be found from it: record the workspace id and the auth
user id first, and delete that pair's rows from `push_devices` and
`account_email_change_requests`.

### What a rollback does not undo

A rollback of the application does not undo the row updates of 0200 and 0202.
Returning the data to its earlier state takes a database restore, which also
discards everything written after the restored copy was taken. After a restore,
and before the application serves from that database, rotate the
[order change feed epoch](deployment-environments.md#order-change-feed-after-a-move-or-restore).

## Reviewed files

SHA-256 of each complete file in `drizzle/`:

```text
a1892850ac2f7f2afbd30888a6c58a57cf37e7a8aa2f9e139ba8a410c14051d8  0199_shipment_tracking_history.sql
1909e3dfc5add74f513a594f47e0d38f9592289f69cbf75f410640e43b692297  0200_shipment_tracking_event_scope.sql
6736ad750a9a4d7e9ac3cd623ca84775d50955a6cf9bd976a1153801809b22b1  0201_organization_storage.sql
481bb219df788ce7951172665b3559bbacbc3cfc2096b8c121ec9e3c7d0895d1  0202_marketing_outbox_uncertain_resolution.sql
6b488148284615eedfdf41d110dfc8d1cd720c949de201ac0f38d454154a3fb1  0203_product_variant_position.sql
4c5e5261fe93ed542a54e2a8e99af6b369a46f8bdd8d497f45de02dd96877caf  0204_push_devices.sql
5984b44236e1cf7f012c8062bf4f9b68366983ed3942fa589ba866882b912af2  0205_account_email_change_requests.sql
```
