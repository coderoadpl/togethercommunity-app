# Release preparation for migrations 0212, 0213, 0214 and 0216

## Reviewed artifacts

| SQL file | Declared class | SHA-256 |
| --- | --- | --- |
| `0212_tenant_storefront_mode.sql` | `window` | `29339b1ee0cbaa941dd561cdc379865a0c36c0351addcffe9b160ca05f5b6f81` |
| `0213_checkout_test_tokens.sql` | `alone` | `8d6b9b9461e3fb4054db673453f7a4f4a3c7cd2080d8fe7946f43ac3b4872cc8` |
| `0214_cross_border_vat.sql` | `alone` | `7a30f6d81e86cff553afe8f3ff2efe255c115fe4f7666ddcd0ab331c34848d4e` |
| `0216_free_checkout_fulfilments.sql` | `alone` | `d696de46735483a4662e674afbcc7294d74c44fe23639a47cebc3a938befd636` |

The evidence supports all four declared classes. This document prepares the
operator; it does not decide a schedule or authorize execution. "Previous
release" means the code at `5d6d32b9c`, whose last migration is `0205`.
Compatibility with an older release is not determined.

These four files are part of twelve that `staging-next` has and `staging` lacks.
The [promotion preparation](promotion-preparation-staging-next.md) covers all of
them: the release cuts with their commits, the configuration, the order of steps
and the open decisions.

## One run, one transaction

The runner applies every pending file in one transaction and cannot select a
subset. `MIGRATION_EXPECT_PENDING` only refuses a run whose pending list differs.
This has three consequences.

**The `alone` files cannot be alone while they are pending together.** The same
holds for `0210`, whose [review](oidc-migration-review.md#scheduling-conditions)
requires exactly one pending migration. The choice needs a recorded decision:

- separate releases in journal order, each from a build whose migration folder
  ends at the intended file; this keeps the declarations, and the
  [release cuts](promotion-preparation-staging-next.md#release-cuts) name the
  commits; or
- one planned window for the combined run; this departs from the `alone`
  declarations and from the `0210` conditions, and must say so.

**Locks accumulate until the last file commits.** In a run of `0206`–`0217`,
writes to `tenants` wait from `0206` and everything that touches `tenants` waits
from `0212`. The run also holds locks on `tenant_domains`, `user`, `session`,
`passkey`, `sign_in_clients`, `sign_in_client_events`, `tenant_audit_events`,
`product_grants`, `orders` and `campaigns`. Treat it as an interruption of the
whole application.

**One failure rolls back every file**, and the journal stays unchanged. An
application transaction that has read `tenants` and then writes it can deadlock
with a run that strengthens its lock at `0212`: either the run rolls back or the
application transaction fails.

## Before the run

1. Verify the target, the hashes and the pending list in the journal. Files
   before `0206` that are still pending are not covered here.
2. Stop or drain application traffic for a combined run and for `0212`. Record a
   restore point.
3. Set tested lock and statement timeouts, with the lock timeout shorter. They
   apply to each statement, not to the whole run. Without a lock timeout the
   runner does not limit the wait.
4. Record the results of the queries below. They return counts only.

```sql
SELECT count(*) AS long_transactions FROM pg_stat_activity
WHERE datname = current_database() AND pid <> pg_backend_pid()
  AND xact_start < now() - interval '5 seconds';

SELECT count(*) AS existing_tables
FROM (VALUES ('checkout_test_tokens'), ('order_vat_decisions'),
  ('free_checkout_fulfilments')) AS t(name)
WHERE to_regclass('public.' || t.name) IS NOT NULL;

SELECT count(*) AS workspaces FROM tenants;

SELECT count(*) AS origins_not_an_array FROM tenants
WHERE jsonb_typeof(checkout_return_origins) <> 'array';

SELECT count(*) AS workspaces_to_external FROM tenants
WHERE CASE WHEN jsonb_typeof(checkout_return_origins) = 'array'
  THEN jsonb_array_length(checkout_return_origins) > 0 ELSE false END;
```

- `long_transactions` should be 0: the run waits behind any that hold a
  conflicting lock. A role without monitoring rights does not see the
  transactions of other roles, so its count can be too low.
- `existing_tables` must be 0; otherwise a plain `CREATE TABLE` fails. With
  separate releases this holds only before `0213`. After it, use the
  [objects query](promotion-preparation-staging-next.md#before-every-cut).
- **`origins_not_an_array` must be 0**; otherwise `0212` fails and the whole run
  rolls back. Correcting such a value is a separate, reviewed data change.
- `workspaces_to_external` is the number of rows `0212` updates.

On failure verify the rollback and the journal, remove the cause and reschedule.
The runner does not retry automatically.

## 0212: storefront mode

**Locks and work.** Line numbers refer to the unchanged SQL.

| Lines | Strongest effective locks and work |
| --- | --- |
| 1–3 | AccessExclusive on `tenants`; one column with a constant default and one nullable column, no rewrite. |
| 5–7 | Same lock; replaces the mode check and validates it with a full scan. |
| 9–11 | Same lock; replaces the external-origin check and validates it with a full scan. |
| 13 | Same lock retained; full scan, and a new row version for each matching workspace. |

AccessExclusive blocks reads, writes, row locks and inserts into every table that
references a workspace. The duration depends on the size of `tenants`, the number
of matching rows and the wait for every open transaction that has used the table.

**Data change.** Each workspace with at least one listed checkout return origin
gets `storefront_mode = 'external'`; all others get `builtin`. The external origin
stays empty. In `external` mode a new Storefront domain cannot be assigned. The
mode decides pages only while the built-in storefront is switched on.

**Previous release after it: works.** It names its columns and new workspaces get
the defaults. Origins it changes later do not change the mode. After its last
process has stopped, this count shows workspaces to check; it can include a
deliberate choice of `builtin`:

```sql
SELECT count(*) AS builtin_with_origins FROM tenants
WHERE storefront_mode = 'builtin'
  AND CASE WHEN jsonb_typeof(checkout_return_origins) = 'array'
    THEN jsonb_array_length(checkout_return_origins) > 0 ELSE false END;
```

**New release before it: does not work.** Reading workspace settings names both
columns. **Rollback** leaves the columns and modes in place, ignored by the
previous release. The update does not run a second time.

**Class: `window`, confirmed** by the full block of `tenants`, the scans and the
`UPDATE`.

## 0213: checkout test tokens

**Locks and work.** Lines 1–12 create an empty table and take ShareRowExclusive on
`tenants` for the foreign key: writes to `tenants` wait, reads continue. Lines
14–18 index the empty table. No existing table is scanned or rewritten. The
duration depends on open write transactions on `tenants`.

**Data change.** None.

**Previous release after it: works**; it does not use the table. **New release
before it: works in part.** Test purchases on a separate Checkout host fail. The
scheduled token purge logs an error, and the job continues.

**Rollback** leaves the table. Its rows hold a user id and an e-mail address, and
the previous release has no purge for them. Count the rows past their retention,
one day after expiry, and decide on their removal separately:

```sql
SELECT count(*) AS tokens_past_retention FROM checkout_test_tokens
WHERE expires_at < now() - interval '1 day';
```

**Class: `alone`, confirmed**: one new table and a short lock.

## 0214: cross-border VAT

**Locks and work.** Line 1 adds a nullable column and takes AccessExclusive on
`tenants`, with the same blocking as `0212`. Lines 3–22 create an empty table and
take ShareRowExclusive on `orders`: order writes wait, order reads continue. Line
24 indexes the empty table. Nothing existing is scanned or rewritten. The duration
depends on open transactions on `tenants` and open write transactions on `orders`.

**Data change.** None. The setting stays empty, which means switched off.

**Previous release after it: works**; it does not read the column or the table.
**New release before it: does not work.** Reading workspace settings names the
column, and the consumer sales report reads the table.

**Rollback** leaves the setting and the stored decisions. The previous release
takes no VAT decision for new orders, and its consumer sales report does not
exclude orders with a cross-border decision, so the accountant must be told which
periods are affected. An order with a stored decision cannot be deleted by
itself; deleting its workspace still works. The demo reseed and the platform data
reset of the previous release delete orders first, so they fail while an order of a
demo workspace has a decision (the reseed was run with the code before this file, the
data reset was read). The new release deletes those decisions in its own reseed.

The previous release keeps an EU VAT id that is already stored in an order. It does not
store one for a sales-link order that it processes itself, and nothing adds the id after
the roll forward. Such orders need manual work; see
[VAT ids across a rollback](promotion-preparation-staging-next.md#payments-and-vat-ids-across-a-rollback).

Before a rollback, record:

```sql
SELECT count(*) AS enabled_workspaces FROM tenants
WHERE cross_border_vat ->> 'enabled' = 'true';

SELECT status, count(*) AS decisions FROM order_vat_decisions GROUP BY status;
```

**Class: `alone`, confirmed.** The lock on `tenants` blocks reads too, but no work
under it depends on row counts. Avoid long transactions during the run.

## 0216: free checkout fulfilments

**Locks and work.** Lines 1–14 create an empty table and take ShareRowExclusive on
`tenants`: writes wait, reads continue. Lines 16–18 index the empty table. No
existing table is scanned or rewritten. The duration depends on open write
transactions on `tenants`.

**Data change.** None. Earlier free checkouts are not added.

**Previous release after it: works.** It fulfils a free checkout directly.
**New release before it: works in part.** Free checkouts and their scheduled
dispatch fail.

**Rollback** leaves the table. The previous release never reads it, so a `pending`
row is not fulfilled and the buyer does not receive the purchase. If the buyer is
erased meanwhile, the e-mail address stays in the stored event. Stop new free
checkouts, let the new release finish the pending rows, and check before the
rollback that `pending` is 0:

```sql
SELECT status, count(*) AS fulfilments
FROM free_checkout_fulfilments GROUP BY status;
```

**Class: `alone`, confirmed**: one new table and a short lock.

## Evidence boundaries

A rehearsal on PostgreSQL 16.15 with 5,000 synthetic workspaces confirmed the
locks, unchanged heap identifiers, the rollback of a whole run for a non-array
value, and both outcomes of the deadlock. The files took 22, 14, 14 and 17 ms.
These are rehearsal measurements, not forecasts.

The behavior of the two releases was read from their code, not run side by side.
Row counts, traffic, open transactions and the journal of any deployment are not
determined.
