# Inline checkout attempts migration review

## Reviewed artifact

The reviewed SQL is `0207_checkout_inline_attempts.sql`, SHA-256
`7e70dc260e075129a06f499b19eaa47f063cbce4fc1722655e71bfa0506ae6b8`.
The file has landed on `staging-next` under this name. "Previous release" means the
code at `5d6d32b9c`, whose last migration is `0205`; compatibility with an older
release is not determined.

The declared class stays `unknown-needs-review`. The only cause is
`IF NOT EXISTS`: the detector returns `alone` for the same statement without it.

**Proposed class: `alone`.** The migration creates one empty table and takes the
same short lock on `tenants` as `0213` and `0216`, which are declared `alone`. The
detector minimum is stronger, so declaring this class would first need a tested
detector rule. The proposal is not a decision and does not authorize execution.

## Scheduling conditions

The runner applies every pending file in one transaction. If other migrations
are pending with this one, its lock lasts until the last of them commits. See
[release preparation](release-preparation-0212-0216.md#one-run-one-transaction).

Before execution, record the result of this query. It returns a count only.

```sql
SELECT count(*) AS existing_tables
FROM (VALUES ('checkout_inline_attempts')) AS t(name)
WHERE to_regclass('public.' || t.name) IS NOT NULL;
```

The result must be 0. With an existing table of another shape the migration
succeeds, records itself in the journal and leaves that shape in place, so the
error appears only when a checkout uses the table.

Set tested lock and statement timeouts, with the lock timeout shorter. On failure
verify the rollback and the journal; the runner does not retry automatically.

## Lock and work analysis

Line numbers refer to the unchanged SQL. Locks persist until transaction end.

| Lines | Target | Strongest effective locks and work |
| --- | --- | --- |
| 1–18 | `checkout_inline_attempts` | AccessExclusive on the empty new table with its primary key; ShareRowExclusive on `tenants` for the foreign key. No scan of `tenants`. |

While ShareRowExclusive is held on `tenants`, plain reads, row locks and inserts
into tables that reference a workspace continue. Every insert, update and delete
on `tenants` waits. This includes workspace creation, settings and branding saves,
organization changes, sender settings and saves of public content.

In the previous release a direct staff save of public content raises the content
version in `tenants` in a separate write after the content. If that write times
out, the request fails although the content is saved, and the version stays old.
The [`0206` review](surface-assignments-migration-review.md#lock-and-work-analysis)
lists the saves concerned and the effect. This was read from the code; the
application was not run. Avoid such saves until the run has committed.

No existing table is scanned or rewritten, so the duration does not depend on row
counts. It depends on the wait for open write transactions on `tenants` and on
later files in the same run.

## Data changes

None. There is no backfill and no existing row is touched.

## Compatibility and rollback

**Previous release after the migration: works.** It has no inline checkout and
neither reads nor writes the table. This holds while no workspace has stored a Stripe
publishable key, a secret that this release introduces and the migration does not.

**New release before the migration: works in part.** The table is used only when a
checkout request names an attempt id, or when an inline session is retired. Such
a request fails while the table is missing; other checkouts do not reach it. The
public checkout route accepts an attempt id even with `STRIPE_ELEMENTS_ENABLED`
off, so the flag does not remove the dependency; see [payments](payments.md). The
new release also needs later migrations, so migrate before serving it.

**Rollback to the previous release** leaves the table, its rows and the journal in
place, and needs no SQL for them. A stored publishable key is a condition: the
previous release does not know the secrets `stripe.publishableKey` and
`stripe.testPublishableKey`, and listing the secrets of a workspace that has one
fails. This breaks its secret list, the setup and operator readiness checks and the
deep health check. Before the rollback, delete both secrets with the new release. It
refuses to save them while `STRIPE_ELEMENTS_ENABLED` is off. The failing list was run
with the code of [cut 1](promotion-preparation-staging-next.md#neighbouring-cuts-rollout-overlap-and-rollback)
on the migrated schema; the callers and the flag were read.

The table rows hold attempt ids, provider session ids and timestamps, no buyer name
or address. The previous release cannot retire an open inline session; the session
closes when the provider expires it, at most 60 minutes after its claim. A payment
completed in such a session is fulfilled by the previous release: the order is paid,
access is granted and the attempt row stays unchanged. See
[payments across a rollback](promotion-preparation-staging-next.md#payments-and-vat-ids-across-a-rollback)
for the evidence and the operator steps. Server environment validation refuses
`STRIPE_ELEMENTS_ENABLED=true` unless `NODE_ENV` is not `production` and `APP_ENV`
is unset, empty or `development`. Staging, preview and production therefore all refuse
the flag; only local development and automated tests can enable it.

This table has no scheduled purge in the reviewed code. A row goes away with its
workspace or with a fixture reseed.

## Evidence boundaries

A rehearsal on PostgreSQL 16.15 with 5,000 synthetic workspaces confirmed the lock,
the operations that wait and continue, and unchanged heap identifiers; the
migration took 8 ms. A separate run confirmed that an existing table of another
shape is accepted without an error. These are rehearsal measurements, not
forecasts. A third run, with 20 synthetic workspaces and hand-written statements,
confirmed that a content version update waits and that row locks, including
`FOR UPDATE`, continue.

The behavior of the two releases was read from their code, not run side by side. The
exceptions are the secret list and the fulfilment of an inline payment, which ran with
older code on the migrated schema.
Traffic and open transactions of any deployment are not determined.
