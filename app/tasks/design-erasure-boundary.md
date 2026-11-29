# Design: erasure boundary for transactional mail

## 1. Rule

A transactional message to an address in a workspace is never sent when it was queued at or before
the latest recorded erasure of that address. A message queued after that erasure is sent only while
a live member of the same workspace owns the address. Active `complaint` and `hard_bounce`
suppressions still block every message.

Notation: `E` is the latest erasure time for `(tenant_id, email_hmac)`, `C` is
`email_outbox.created_at` (written once at insert; idempotent re-enqueue keeps the first row).

## 2. Evidence the rule reads

`E` is the greatest of the three values below. Each is written in the erasure transaction (or copied
once by migration 0176) and no later write changes it.

| Source | Columns | Why a later write cannot move it |
| --- | --- | --- |
| `erased_member_imports` | `tenant_id`, `email_hmac`, `erased_at` | Inserted only by member erasure (`repositories.ts`, `onConflictDoNothing` on `(tenant_id, member_id)`). No code path updates or deletes it; only tenant deletion and the demo reseed wipe remove rows. One row per erased member, so repeated erasures add rows. |
| `erased_contact_addresses` (new) | `tenant_id`, `contact_id`, `email_hmac`, `erased_at` | Insert-only. Both `eraseMarketingMemberContact` and the database trigger following `contact_erased` write under the same key; no subsequent update path. |
| `suppressions` | `tenant_id`, `email_hmac`, `reason = 'erasure'`, `created_at` | See below. |

**Contact addresses.** The `contact_erased` event (`marketing_directory_events`, `subject_kind =
'contact'`, `occurred_at`) carries an empty payload, and `marketing_contacts.email_hmac` is not
stable after erasure: `upsertByEmail` called with the tombstone address matches the row by `email`
and writes the HMAC of the tombstone. Event rows are never updated, so the original HMAC goes into a
new insert-only table:

- `erased_contact_addresses (tenant_id, contact_id, email_hmac, erased_at)`, primary key
  `(tenant_id, contact_id, erased_at)`, index `(tenant_id, email_hmac)`;
- erasure inserts one row per erased contact with the `email_hmac` read under `FOR UPDATE` before
  the tombstone and `erased_at = deletedAt`;
- migration 0176 installs an `AFTER INSERT` trigger on contact erasure events. Release 0.49.0
  updates the contact before appending the event but does not change `email_hmac`; the trigger
  reads that original HMAC and takes the timestamp from `occurred_at`. Both writers use the
  same conflict key, so the current release still writes exactly one row;
- migration 0176 backfills one row per `contact_erased` event written before trigger installation, taking
  the contact row's `email_hmac` only where `marketing_contacts.updated_at =
  marketing_directory_events.occurred_at` for that contact. Every contact writer (`upsertByEmail`,
  `update`, `archive`, erasure) sets `updated_at`, so equality proves the row was not written after
  erasure. Events that fail the check get no row (gap, section 9).

**Erasure suppressions.** `reason = 'erasure'` is inserted only by `preserveErasureSuppressions`
during member erasure, with `source_ref = <member id>` and `created_at = <erasure time>`. Writes that
touch existing rows never set `created_at` on an erasure row: lifts (staff, `rejoin`) set
`lifted_at`/`lifted_by`; erasure and supersession by a complaint or a verified hard bounce set
`email`, `meta`, `lifted_at`; the upgrade in `record` matches only `manual`, `unsubscribe_global`
and `hard_bounce`. Lifted rows still count. To keep the writer set closed, `SuppressionRepository.record` rejects `reason = 'erasure'`;
no caller passes it today (imports map to `manual`, `unsubscribe_global`, `hard_bounce`,
`complaint`).

## 3. Fields the rule must not read

At send time the rule reads none of these. Only the one-time backfill in 0176 compares
`marketing_contacts.updated_at`, as a freshness proof, never as a time.

- `marketing_contacts.source`, `archived_at`, `updated_at` and the current `email_hmac`: staff edits,
  imports, archive and restore change them.
- `suppressions.created_at` of any reason other than `erasure`: imports write the CSV `at` value,
  staff and unsubscribe write the clock, and the `record` upgrade rewrites it.
- `suppressions.lifted_at` and whether an erasure row is active.
- `members.created_at`: imports set it to historic values and it says nothing about when the member
  took the address.

## 4. "A live member owns it now"

A row in `members` with the same `tenant_id`, `deleted_at IS NULL` and
`lower(btrim(email)) = normalizeEmail(recipient)`. It is evaluated at the recipient-checked enqueue
and again in `prepareSend`, under the existing suppression lock.

The lookup is on the hot path: `prepareSend` runs it for every message to an address with any
erasure evidence, under lock 814. Migration 0176 therefore holds:

- `suppressions_tenant_email_hmac_idx` on `suppressions (tenant_id, email_hmac)`;
- `members_tenant_live_email_idx` on `members (tenant_id, lower(btrim(email))) WHERE deleted_at IS NULL`;
- `erased_contact_addresses` with its `(tenant_id, email_hmac)` index and the backfill (section 2);
  `erased_member_imports_tenant_email_hmac_idx` already exists.

A verified transactional hard bounce for an erased address can write an active suppression by
HMAC only if the correlated sent row has `C > E` and a live owner still exists. It uses the same
cutoff and suppression lock; the receipt, feedback event and suppression remain redacted. A
superseded active `erasure` row keeps its original `created_at`. For complaint imports, the contact
trace is evidence for redaction even if the contact's HMAC has changed.

## 5. Decision table

Order at both checkpoints: active `complaint`/`hard_bounce` → refuse with that reason; no `E` → send;
`C <= E` → refuse/skip as `erasure`; otherwise send only with a live owner. At enqueue `C` is the
current time.

| Sequence | Enqueue check | Dispatch (`prepareSend`) |
| --- | --- | --- |
| Erase, then the same person rejoins | Mail after rejoin: accepted | Old mail (`C <= E`): skipped. New mail: sent |
| Erase, then another person registers the address | Accepted after registration | Old mail skipped; new mail sent |
| An older member changes their address to the erased one | Accepted after the change | Erased person's mail skipped; mail queued after the change sent; `members.created_at` ignored |
| Mail queued between erasure and a new owner (unchecked enqueue) | n/a | Sent once a live owner exists, since it postdates `E` |
| Import with a backdated `created_at` (suppressions or members) | No effect on `E` | No effect on `E` |
| Mail queued before erasure: `queued` or claimable `failed` | n/a | Made terminal by the erasure sweep; never claimed |
| Mail queued before erasure: `sending` reclaimed after a stale lease | n/a | Skipped (`C <= E`) |
| Mail queued before erasure: re-enqueued with the same id | Passes only with a live owner; insert is a no-op | Existing row keeps its `C`: skipped |
| Contact-only erasure (alias address, no `erased_member_imports` row) | As above, `E` from `erased_contact_addresses` | As above |
| Pre-release erasure, only `manual`/`unsubscribe_global` or nothing left | `E` from `erased_member_imports` | Old mail skipped; new mail only with a live owner |
| Pre-release erasure, only `erased_member_imports` | Same | Same |
| The address erased several times | `E` = latest erasure | Mail between two erasures skipped |
| Active `complaint` or `hard_bounce`, live owner present | Refused with that reason | Skipped with that reason |
| Same address in another workspace | Independent: keys and owner lookup are per `tenant_id` | Independent |
| Tie: `C = E` | Refused | Skipped |
| Staff lifts an erasure suppression, no live owner | Refused | Skipped |

## 6. Outcomes

- `C <= E`: never sent. The row ends as today: `status = 'failed'`,
  `attempts = TERMINAL_OUTBOX_ATTEMPTS`, `last_error = last_error_code = 'suppressed'`, and a
  `skipped` event `<id>:skipped:outbox` with `meta.reason = 'suppressed:erasure'`.
- `C > E`: sent while a live owner exists. Without one, enqueue returns the `suppressed` error with
  a `skipped` event `<id>:skipped`, and dispatch skips the row as above.
- A row that passed `prepareSend` before the erasure committed is already with the provider and is
  not recalled.

## 7. Removed and kept

Removed: `adapters/db/reconcile-erasure-suppressions.ts`, `scripts/reconcile-erasure-suppressions.ts`,
`scripts/reconcile-erasure-suppressions.test.ts`, their `tsconfig.json` entries, the "Reconcile
historical suppressions" section and owner steps in `docs/member-erasure.md`, and the
`SECRETS_MASTER_KEY` requirement for those steps. `queuedAtOrBeforeErasure` stops reading
`marketing_contacts`.

Kept: migration 0176, extended with the members index, `erased_contact_addresses`, the capture
trigger and the backfill; the erasure-time suppression writes (`preserveErasureSuppressions`,
`withMemberRejoin`); the erasure outbox sweep; the live-member rule. The new table joins the demo
reseed wipe list. `docs/deployment-environments.md` records migration locks and trigger timings.

## 8. Test plan

- One table-driven integration test over every row of section 5, asserting the enqueue result and
  the `prepareSend` result (`send` / `skipped` with reason) for each sequence.
- Contact writes after erasure (`upsertByEmail` with the tombstone, `update` of `source`, `archive`
  and restore) leave `E` unchanged.
- Migration backfill: an event whose contact was not written after erasure yields an
  `erased_contact_addresses` row; one whose contact was written does not.
- Run the frozen 0.49.0 contact erasure path against migration 0176: an original alias trace
  survives contact rewrites and the current release refuses enqueue and skips old queued mail.
  The current writer and trigger produce exactly one row, and replaying the backfill does not
  duplicate a row the trigger already wrote.
- Import a complaint for a traced alias after its contact HMAC changes; verify the suppression,
  staged row and CSV contain no address or import metadata linking the suppression to the file.
- Drive signed SES hard-bounce feedback after the address gains a new owner; verify the HMAC-only
  suppression and that subsequent enqueue and dispatch are blocked. Late feedback for old mail
  does not create a hard-bounce suppression.
- Plan test: `EXPLAIN` of the owner lookup and of the three evidence lookups uses
  `members_tenant_live_email_idx`, the `erased_contact_addresses` index,
  `erased_member_imports_tenant_email_hmac_idx` and `suppressions_tenant_email_hmac_idx`.

## 9. Gaps immutable evidence cannot close

From migration 0176 onward, erasures by 0.49.0 during deployment or an application rollback leave the
same trace for later use. The 0.49.0 dispatcher itself does not read the trace; the current release
applies the boundary once it resumes.

- An alias address erased before trigger installation whose contact row was written after erasure has no
  `erased_contact_addresses` row. Unless an erasure suppression or `erased_member_imports` row
  exists for that HMAC, no `E` is known and pre-erasure mail to it is not blocked by this rule.
- A member erased before `erased_member_imports` existed, whose erasure suppression was not inserted
  because another suppression was active, has no evidence.
