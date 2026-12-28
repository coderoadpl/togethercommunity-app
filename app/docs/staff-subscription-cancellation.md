# Single-subscription staff cancellation: small form first

Status: revised design only for [#890](https://github.com/coderoadpl/togethercommunity-app/issues/890).
The first form needs no database migration. No cancellation action, route, CLI
command, permission, dispatcher or migration is implemented by this document.
Staff still cancel one subscription in the Stripe Dashboard. Removing a member
is not an alternative: it also erases personal data. This proposal authorizes
neither deployment nor a call to a real provider account.

## First form: typed member events, no automatic retry

Use the existing `member_events` table for append-only cancellation requests and
results. Its `type` is free text and its `payload` is JSON, with a primary key on
workspace and event id (`adapters/db/app-schema.ts:359-380`). No SQL enum or new
column is needed. The domain registry and its consumers must gain typed,
validated events when the feature is built; arbitrary JSON is not the application
contract. `core/domain/member-event.ts` rejects unregistered types, and
`adapters/db/member-events.ts` skips unsupported rows on read. The open-type
PostgreSQL test in `adapters/db/repositories.test.ts` demonstrates this storage
boundary, not an already implemented cancellation workflow.

The cost is explicit: **no automatic retry, no background recovery and no single
stored operation-state row**. Staff history derives each attempt's outcome from
its request and result events. A missing result means **Not confirmed, try
again**, never success, failure or a permanent reservation of the subscription.
An unconfirmed attempt blocks neither `now` nor `period_end`. There is no
unfinished-operation slot to wait for; a live row lock is bounded and disappears
when its transaction ends. The later operation table is an option for automatic
retry and one queryable state, not a prerequisite for this first form.

### Event contract and request identity

Proposed event types are `subscription-cancellation-requested` and
`subscription-cancellation-result`; these names are not registered yet.

- A request records the local subscription id, provider subscription id, mode,
  timing, request key, requesting account id, observation time, shown access-end
  date and the local/provider state on which the confirmation was based. Include
  the resolved workspace or organization source reference and credential version
  used for the observation, not the credential itself.
- A result links to its request event and records an observed outcome, such as
  `confirmed`, `already_ended`, `already_scheduled`, `state_changed`, `refused`
  or `unconfirmed`, with an observation time and a fixed diagnostic code. It
  records whether a provider write was attempted; observing an earlier
  cancellation must not attribute that cancellation to this staff command.
- Derive the request event id from the local subscription and bounded request
  key in a dedicated namespace. The existing workspace/event-id primary key,
  plus the subscription-row lock, prevents two inserts for the same request.
  Compare the complete immutable request payload, including actor and timing,
  before accepting a duplicate; different input under that key is a conflict.
  The generic append helper does not compare the whole payload for these new
  types, so its conflict handling alone is insufficient.
- Re-delivery of an HTTP/CLI request with the same key reads its recorded result
  or returns not confirmed. It never makes a second provider call. A deliberate
  new staff decision has a new request key and can link to the earlier attempt.
  A deterministic result id makes writing the same result idempotent too.

Do not put the buyer's e-mail, staff e-mail, secrets, arbitrary notes or raw
provider diagnostics into these events. A stable actor account id supplies
attribution without copying an address into every member's history. Add explicit
staff-readable history and deliberate timeline/telemetry handling; a newly
registered event must not accidentally export staff details to analytics or
another reader merely because the registry accepts it.

### Commit before Stripe, then record the result

The API, CLI and Studio use one use case with a local subscription id, timing,
request key and the observation being confirmed. All subscription, member and
event queries are workspace-scoped; another workspace's id answers as missing.
Use a new session capability at the verified owner/admin tier of `order:refund`,
with its staff/workspace rate-limit pattern, no machine actor or impersonation,
and an account-host, session-origin-checked write. No permission is added here.

1. Read the local subscription and current provider state for the confirmation.
   Refuse an erased member or unsupported provider, and require a fresh
   confirmation if the state, access-end date, mode or source has changed.
2. In a short `READ COMMITTED` transaction, lock the workspace's subscription
   row with `FOR UPDATE`, recheck membership/authorization, local state and
   request-key identity, and append the typed request event. Commit it **before
   any provider mutation**. If the commit is not acknowledged, do not call Stripe;
   a later request can find the event and will not replay its mutation.
3. In a second, bounded transaction, take that row lock again. Re-read the local
   state, intervening request/result evidence and current provider state using
   the same resolved credential that will perform the write. Reject stale
   confirmation, a superseded request or observed resumption. Otherwise perform
   one bounded shared-port mutation, append its result and commit. This second
   lock serializes new staff writes to this local subscription; it is not a
   distributed lock on Stripe. Use the existing erasure/payment lock order when
   related rows are required, not the reverse order. Database and provider
   deadlines must bound the lock, and neither the transaction nor the provider
   write may be automatically replayed by a framework or SDK retry policy.
4. A timeout, process loss, lost provider response or failed result commit leaves
   an unconfirmed attempt. If possible append an `unconfirmed` result; otherwise
   the request without a result has that meaning. Do not mark the provider
   projection canceled, advance its `updatedAt`, change access or claim success
   to fill that gap. Staff can choose either timing again after the fresh-read
   and confirmation steps; there is no automatic dispatcher in this form.

Holding the second row lock during bounded provider I/O is a deliberate cost of
this small form: other local subscription writes can wait or time out. The first
committed event survives even if that transaction rolls back. Append-only
results describe observations of their own attempt, not a replacement for the
latest subscription state; a late result must not overwrite a later resumption.
The lock does not serialize the existing member-removal/refund provider calls or
changes made directly in Stripe, so re-reading and the outcomes below remain
necessary. No global exactly-once cancellation guarantee is claimed.

### Deliberate retry and a member who resumed

**Try again** first performs a read, not a cancellation. If Stripe already shows
the requested cancellation, record that observation without another write. If
Stripe or local state shows the subscription ended, do not send another
cancellation. If the member resumed after an observed scheduled cancellation,
return `state_changed`, show the current state and invalidate the old request.
Canceling it again requires a new, explicit staff confirmation and request key.
The old request is never resumed in the background or replayed under its key.

There is an important limit to the proposed read: after a result was lost,
`active` with `cancel_at_period_end: false` alone cannot distinguish a request
that never reached Stripe from one that succeeded and was then undone by the
member. Do not infer either history or reissue the old command from that read.
Leave the old attempt unconfirmed; show the current active state and require a
new cancellation decision if staff still intend it. A member can also resume
between a provider read and write: a local row lock cannot exclude that external
race, and the current port exposes no provider compare-and-set. The form must
not promise that a read alone prevents every concurrent Stripe-side change.

## Shared provider boundary and account checks

Extend the existing `cancelSubscription` mechanism used by member removal and
full-refund handling, rather than adding a second cancellation adapter. Add
`now` and `period_end` timing, with existing callers retaining their immediate
semantics. The provider implementation uses cancellation for `now` and an update
setting `cancel_at_period_end: true` for `period_end`; neither path clears the
flag or resumes a subscription.

A timing parameter alone is not enough. Today `stripeCancelAlreadySettled`
accepts `resource_missing` or HTTP 404 and `cancelSubscription` returns
`{ canceled: true, alreadySettled: true }` for them; other thrown errors collapse
into a diagnostic (`adapters/payment/stripe.ts:69-76,1162-1176`). The staff
contract needs typed distinctions between observed canceled/scheduled state,
definite refusal, missing/inaccessible object and unknown outcome after timeout,
connection loss or provider server error. A missing object is not proof of
cancellation in the intended account. Preserve existing callers' supported
behavior explicitly while extending and testing the shared mechanism; staff
must not interpret its legacy `alreadySettled` boolean as authoritative proof.

Reconciliation needs a mode- and source-aware provider read with an explicitly
resolved credential and cancellation state. The existing
`retrieveStripeSubscription` is for adoption: it uses live mode and the
workspace-only resolver (`adapters/payment/stripe.ts:936-965`). It cannot simply
be reused for test mode or an inherited organization account. Extend the shared
provider boundary for this read; do not make a direct SDK call from the route.

The local subscription stores mode and provider subscription id, **not a Stripe
account id** (`adapters/db/app-schema.ts:1074-1117`). Resolve the current effective
source for that mode, whether workspace or organization, and prove that its
credential can read the expected subscription with matching mode and ownership
evidence. Use that resolved credential for both the read and write. The source
reference and key version recorded in the request are observation evidence,
not a previously stored account binding or proof that a replacement key owns
an older subscription. A changed source, unreadable key or missing/foreign
object stops this attempt and requires a fresh check; never silently try the
workspace key when an organization read fails.

Keep the provider idempotency key with its attempt and timing. After a definite
refusal and a fresh read/confirmation, a new attempt may use a new provider key:
Stripe can replay a stored error under the old one. This follows the refund
worker's distinction between known and unknown outcomes
(`dispatch-order-refund-jobs.ts:316-325`). An unknown outcome is not permission
to rotate a key and replay the old cancellation. The small form reconciles it
by reading and leaves a new write to a new explicit staff decision.

### When another path cancels first

- A cancellation webhook can update the row before preparation or during the
  provider call. On re-read, an ended provider subscription needs no write;
  an already scheduled subscription satisfies `period_end`, while `now` remains
  a separate explicit choice. Record the observed result, not a second claimed
  staff cancellation. A late result cannot undo webhook state.
- `removeMember` already calls the shared provider port with
  `member-removal-<subscriptionId>` and then pseudonymizes the member; it can
  discover and close further subscriptions during erasure
  (`core/server/usecases/members.ts:124-186`). Refuse a new staff command for an
  erased member. Local erasure also marks subscriptions canceled even if a
  provider call failed, so that local status alone is not proof billing stopped.
- The full-refund webhook can request cancellation for the latest matching
  recurring order with invoice/subscription references, then settle the refund
  under its existing checks (`stripe-webhook.ts:1136-1163,1661-1679`). If it
  wins first, re-read and record already ended, without another write or refund.
  Do not change partial-refund or access rules, revive a member or clear a
  cancellation merely to finish a staff attempt.

## Access behavior and understandable staff text

Access remains governed by `applySubscriptionEvent`,
`updateSubscriptionFromProvider` and `syncGrantToSubscription`, not the command's
result event. The existing code does the following:

- Scheduling uses the earlier stored/provider paid-period end and sets an
  unexpired grant with an end date to that date. For a past-due subscription
  still in its extra access days, that date can already be past: scheduling can
  therefore end access as soon as the webhook is processed
  (`subscription-lifecycle.ts:265-318`). Showing that exact date is required;
  the label **End of paid period** is not a promise of future access.
- Cancellation/deletion uses the earlier stored/provider period end and earlier
  `ended_at` when supplied (`stripe-webhook.ts:1226-1243`). If no earlier end is
  supplied, access can remain until the stored period end. Lifetime grants stay
  unchanged; missing grants are not created and expired grants are not revived.
  The shared grant row means other access with an end date can be shortened too.
- Provider acceptance alone does not apply access. Missing or failed webhook
  processing can delay it. A non-deletion update whose provider timestamp is
  older than the subscription's stored `updatedAt` is consumed without effect
  (`stripe-webhook.ts:1220-1224`); deletion is excluded from that timestamp guard.
  Do not advance `updatedAt` on a staff request and accidentally suppress its
  later update, or claim every received message changed access.

Studio and interactive CLI show the chosen subscription, current state, timing
and exact effective access-end date/time in the workspace timezone before
confirmation. Refresh the confirmation if that date changes. Proposed English
meaning follows; active English and Polish copy belongs in dictionaries when
the feature is implemented, not in this docs-only change.

**Now:** "Stop this subscription now. Access normally ends within minutes.
Lifetime access stays. Nothing is refunded."

Show a plain-language qualification with it: "Stripe's message must be
processed first. If it does not include an earlier end date, access can last
until <date and time>. This can also shorten other access with an end date to
this product. Check any unpaid invoices separately."

**End of paid period:** "Stop renewal. Access end: <date and time, timezone>.
If that date has passed, access ends as soon as Stripe's message is processed.
Lifetime access stays. Nothing is refunded. Check any unpaid invoices
separately." Also show the warning about other access with an end date.

**Unconfirmed:** "Not confirmed, try again. We could not confirm whether Stripe
changed this subscription. Nothing will be retried automatically. Check the
current state before deciding again." The action opens the read-and-confirm
flow above, not a silent repeat. Show the attempt reference. Noninteractive CLI
requires a request key and explicit confirmation of the displayed observation;
it reports provider outcome separately from whether access has changed.

## What the record retains after member erasure

Member erasure pseudonymizes the existing member row and closes subscriptions;
it does not delete the member or the general `member_events` rows
(`adapters/db/repositories.ts:2908-3290`). Email-subject redaction changes sends
and timeline presentation, not arbitrary event JSON. The member-event foreign
key restricts physical member deletion; workspace deletion cascades events.
Thus these proposed request/result payloads, including actor id, timing and
request key, survive this member-erasure path. They must not copy the erased
buyer's identity or depend on an actor account continuing to exist. An erased
actor's account id can remain in JSON too; do not claim a new automatic actor
redaction or retention purge exists. The small form inherits this member-history
retention, using identifiers rather than copied addresses; its implementation
must document that retention and enforce staff-only read/export handling. It is
an application audit record with these lifecycle limits, not an independent
permanent compliance archive.

## Later option: an operation table and a bounded dispatcher

A separately reviewed additive migration could introduce a cancellation
operation projection plus append-only events. It adds one queryable current
state, due-work indexes, fenced leases and automatic recovery; it is not needed
to save the first form's typed request before calling Stripe. Carry forward its
actor, timing, request identity, observed source and account-check requirements.
Do not treat legacy subscriptions as already holding a historical account id.

The proposed driver is `dispatchSubscriptionCancellationJobs`, wired through
composition to the existing authenticated dispatch-email tick and the Node
maintenance ticker alongside `dispatchOrderRefundJobs`. It does not exist yet.
Use bounded claims and provider calls, fenced settlement, re-read before every
write and the same no-replay rule after observed resumption. A new explicit
`now` decision can supersede an unfinished `period_end`: retire the older
claim/generation and record that decision rather than leaving immediate
cancellation blocked while billing continues. A late worker cannot restore
that slot or overwrite the new choice.

For this later form, propose hourly recovery with **at most 72 automatic
attempts and an absolute 72-hour deadline from the initial request**, including
permission failures. At the limit an ambiguous result becomes terminal
`unconfirmed`, with `nextAttemptAt: null` and an outbox-backed staff alert;
a definite refusal is terminal `failed` with its alert. Free the unfinished
slot for both timings atomically with the terminal event and alert. Never
reopen a terminal row automatically. A staff action reads current state and
starts a separately confirmed request. If safe replay cannot be established
earlier, end unconfirmed earlier rather than keep trying a stale instruction.

This borrows the refund worker's `unconfirmed` settlement and staff-alert
pattern (`dispatch-order-refund-jobs.ts:92-93,429-450`) and the 72-hour
**permission** limit (`core/domain/order-refund-job.ts:70-83`). Refund transient
retries currently have a seven-day window and submitted-status checks have
other limits; they are not all capped at 72 hours. The 72-hour overall bound
above is a proposed cancellation policy, not a claim about existing refunds.
No subscription dispatcher, alerts or operation table are added here.

## Evidence required before product implementation

Existing tests support the design's premises, not completion of #890:
`core/domain/member-event.test.ts` and `adapters/db/repositories.test.ts` cover
the typed/open-storage distinction; subscription lifecycle and webhook tests
cover access and timestamp ordering; member-removal, staff-refund and provider
tests cover the shared cancellation and retry patterns.

Start any product repair with failing barrier-controlled tests for request
commit before provider mutation, request-key payload collisions, same-key
redelivery without another call, concurrent timings, lost result after success,
new decisions with either timing after uncertainty, and resumption before and
after the fresh read. Prove a missing result cannot occupy a permanent slot.
Cover explicit unknown-vs-refused outcomes, 404 without false success, fresh
keys only after definite failure, current-account reads in live/test and
organization inheritance, source changes, webhook/removal/refund winning first,
member erasure retaining minimal event evidence, old-registry reads, and
staff-only output. Assert the exact past-due end date and plain-language
confirmation in both languages, without changing access computation.

The optional later worker additionally needs deadline/attempt-limit, alert
commit, slot release, immediate supersession and stale-lease tests. New
PostgreSQL files must be listed in `postgres-test-files.json`; use-case edits
require `pnpm run permissions:check`. This revision changes documentation only.
