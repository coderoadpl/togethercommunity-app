# Transactional erasure boundary

## Rule

Checked enqueue and dispatch use the same workspace and normalized-recipient
rule. An active complaint or hard bounce blocks either checkpoint. Otherwise,
use the latest matching timestamp from `erased_member_imports.erased_at` and
`suppressions.created_at` for `reason = 'erasure'`. Lifted erasure suppressions
count; no other suppression timestamp does. The generic suppression writer
cannot record `erasure`.

With no recorded erasure, this rule does not require a member. With a recorded
erasure, reject mail queued at or before it. Newer mail requires a member in
that workspace with `deleted_at IS NULL` and `lower(btrim(email))` equal to
the normalized recipient. Do not use the member's creation date. For an
existing outbox row, use its original creation time, not its retry time.

The erasure transaction records an erasure suppression with its own timestamp
for each member or linked contact address it erases. It keeps any active
complaint and records the erasure entry as lifted in that case. Otherwise it
lifts the prior suppression and activates the new erasure entry. Recording an
erasure never rewrites an earlier erasure timestamp. A terminal dispatch skip
updates the outbox row and appends the corresponding event atomically. The
Studio send view classifies only terminal suppression skips as skipped.

Verified hard bounces from transactional and campaign sends can bind a
previously erased address when the correlated send was queued after the
cutoff and the address has a live owner. Store the block by HMAC with no
plaintext address, source reference or provider metadata. Keep feedback
redacted and preserve the original erasure entry, including its timestamp,
when lifting it to record the bounce. Complaints remain permanent. A verified
complaint without a recipient list uses the correlated send's address, not an
erasure placeholder, to record a redacted block.

## Decision table

| Situation | Checked enqueue | Dispatch |
|---|---|---|
| No recorded erasure or active complaint or hard bounce | Accept | Send |
| At or before the latest erasure, including a tie and a retried row | Refuse | Terminal skip |
| After erasure with no live owner, even after a staff lift | Refuse | Terminal skip |
| After erasure and the same person rejoins or someone else registers | Accept | Send |
| After erasure and an older member or a backdated imported member now owns the address | Accept | Send |
| Active complaint or hard bounce, including a verified SES hard bounce for the live owner | Refuse | Terminal skip |
| Erasure evidence or ownership belongs to a different workspace | Ignore it | Ignore it |

`transactional-erasure-boundary.integration.test.ts` checks both checkpoints,
including pre-release member evidence, a lifted erasure suppression, multiple
erasures, re-enqueue and reclaim. `email-event-erasure.integration.test.ts`
uses signed SES receipts to check hard bounces and complaints with redaction.
`erasure-suppression-rollback.integration.test.ts` exercises the 0.50.0
(`def74c6b0`) read schemas and queue claims for terminal skips. The release
uses the same outbox and suppression data shapes: rollbacks do not require
removing the index.

## Dispatch and rollback limits

A send decision taken before erasure commits may still result in a handoff to
the provider. The decision and the provider call are not one transaction.

During rollback to 0.50.0 (`def74c6b0`), a late write from that release can
make a skipped row retryable for its dispatcher. Pause dispatch and let
in-flight claims expire before the 0.50.0 dispatcher runs, then resume.

## Lookup measurements

Local PostgreSQL 16.15, one workspace with 100,000 suppressions (50,000 lifted,
25,000 with reason `erasure`), 100,000 members (80,000 live), and 10,000 member
erasure records. After `ANALYZE`, each scenario ran the dispatch decision SQL
under `EXPLAIN (ANALYZE, BUFFERS)`. Median database execution times in ms,
20 samples after three warm-ups:

| Scenario | Staging indexes | Erasure suppression index only | Live member index only |
|---|---:|---:|---:|
| No erasure evidence | 22.230 | 0.078 | 20.984 |
| Post-erasure, live owner found | 142.876 | 79.099 | 21.402 |
| Post-erasure, no live owner | 145.866 | 84.471 | 29.350 |
| Queued at the erasure time | 30.549 | 0.068 | 23.411 |

With the chosen index, matching suppression evidence took at most 0.008 ms
across the scenario medians, and the existing member-erasure index took at most
0.016 ms. The live member lookup runs only for mail queued after a recorded
erasure and holds the tenant erasure lock while it runs. This serializes the
lookup with other operations on the same tenant that need the lock, including
checked enqueues, send preparation and member creation. Its scan took 78.950 ms
with an owner and 84.388 ms without one in this single-workspace fixture. These measurements exclude dispatcher overhead,
provider calls and lock waits and are not production latency estimates.

**Decision:** add only the partial erasure suppression index. Without it, a scan
of the suppression table affects the ordinary no-erasure path. The member
index would improve only the conditional path, so it is deferred. For larger
workspaces, use a partial index on
`members (tenant_id, lower(btrim(email))) WHERE deleted_at IS NULL` to reduce
that lookup cost. The chosen index took 203.097 ms to build and held a `SHARE`
lock on `suppressions` until commit. To revert, drop
`suppressions_erasure_tenant_email_hmac_idx` in a later migration.

## Follow-up

The cutoff does not cover erasure of contact-only addresses without either of
the two evidence sources. Erasures handled by an older release during a
deployment window are covered only to the extent that release writes those
records. Further coverage for both cases is separate work.
