# Single-subscription staff cancellation: small form first

Status: first-form implementation for [#890](https://github.com/coderoadpl/togethercommunity-app/issues/890).
Studio, the session API and CLI cancel one Stripe subscription without removing
the member. Removing a member is not an alternative: it also erases personal
data. No migration, dispatcher, background recovery or automatic retry is added.
This change authorizes neither deployment nor a call to a real provider account.

## Implementation safeguards

- Confirmation version 1 binds the workspace, local and provider subscription
  IDs, chosen timing, current local/access/provider state, both period ends,
  displayed earlier end, independent provider `cancel_at`, and effective source
  kind, reference and credential digest. A SHA-256 decision revision covers the
  ordered request IDs and canonical result payloads, including absent results.
  Admission rechecks that revision under the member/subscription row locks. A
  schedule-and-resume cycle or a late result invalidates an older preview even
  when the current local/provider fields return to their earlier values.
- Current authorization and workspace scope precede same-key lookup. Matching
  immutable input returns the recorded answer before credential resolution,
  provider reads or confirmation freshness checks. A second same-key lookup
  inside admission handles concurrent deliveries. The registry, not Stripe's
  DELETE idempotency behavior, prevents transport redelivery from writing again.
- A later confirmation after an uncertain result is an explicit new POST with
  a fresh preview and key. It appends its own request/result pair, links the
  previous request and records `already_ended` or `already_scheduled` with
  `providerWriteAttempted: false`. GET never reconciles or appends events. The
  older uncertain result remains unchanged. If the provider reaches the requested
  state after the preview, usable proof takes precedence over changed provider
  status; target, timing, source, local state and decision revision still match.
- A custom `cancel_at` is outside this action, unless it agrees with the
  period-end flag and the single unambiguous provider period end. Differing
  subscription-item periods produce no offer. A mutation response whose period
  or scheduled date differs from the accepted provider end is `state_changed`
  with `period_changed`, the actual observed dates, and a possible-renewal
  warning; it is not ordinary success and triggers no corrective write. The
  accepted provider billing end is checked separately from the earlier displayed
  access bound.
- Public history exposes SHA-256-based `sca-` references and pagination cursors,
  timing, mode, time, fixed outcomes and observed dates, not raw event IDs, keys,
  actors, credentials, source or complete confirmation payloads. It separately
  shows the current shared grant and strongest historical provider confirmation;
  a later refusal cannot hide a recorded immediate cancellation. Historical
  proof is not a current provider check. Typed cancellation events are excluded
  from the general member timeline and telemetry.
- Immediate cancellation warns that Stripe may stop automatic collection of
  other finalized invoices of the same customer. This does not cancel other
  subscriptions. Past-due/unpaid collection can still continue and requires a
  separate invoice review. Access changes only when the lifecycle applies a
  provider change, not merely when it consumes a stale message.
- The member lock is `FOR NO KEY UPDATE`, followed by subscription `FOR UPDATE`,
  in `READ COMMITTED`. Staff history transactions acquire no settlement or
  erasure advisory lock after those rows. This preserves compatibility with a
  webhook's member-event foreign-key `KEY SHARE` lock. PostgreSQL barrier tests
  exercise webhook and erasure ordering in both directions with independent
  connections, without sleeps or provider network calls.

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
its request and result events. A missing result is not success or a permanent
reservation. A request without a result that is **less than two minutes old**
refuses a new request with **Another attempt is in progress**. At two minutes
or later it blocks neither `now` nor `period_end`, and staff see **Not confirmed,
try again**. Use server-recorded request time, not a browser timestamp. An
explicit `unconfirmed` result also releases this admission guard. The two-minute
rule applies to both timings; priority for `now` does not bypass that guard.
The later operation table is an option for automatic retry and one queryable
state, not a prerequisite for this first form.

### Event contract and request identity

Registered event types are `subscription-cancellation-requested` and
`subscription-cancellation-result`.

- A request records the local subscription id, provider subscription id, mode,
  timing, request key, requesting account id, observation time, shown period-end
  date and local/provider/access state being confirmed. Include the resolved
  workspace or organization source reference and credential version used for
  the observation, not the credential itself.
- A result links to its request event and records an observed outcome, such as
  `confirmed`, `already_ended`, `already_scheduled`, `state_changed`, `refused`
  or `unconfirmed`, with an observation time and fixed diagnostic code. Record
  whether a provider write was attempted; observing an earlier cancellation
  must not attribute that cancellation to this command.
- Include `confirmedTiming: now | period_end | null` in a result. Only the
  provider's own usable read or mutation response can confirm this field:
  observed provider cancellation is `now`, an observed scheduled cancellation
  is `period_end`, and absence of such proof is `null`. A legacy local canceled
  status or the adapter's missing-object success is not confirmation.
- Follow the refund request-key convention: trim, require 1-200 ASCII characters,
  and allow only `[A-Za-z0-9._:-]` (`core/domain/order-staff-refund.ts:18`). Derive
  the event id as `subscription-cancel-request:` followed by the JSON encoding
  of `[tenantId, subscriptionId, requestKey]`. The existing primary key and
  subscription-row lock prevent duplicate requests. A result id is
  `<requestEventId>:result`.
- Compare immutable decision fields, including actor, timing and the submitted
  confirmation, before accepting a duplicate key; different input is a conflict.
  Reuse recorded server-generated observations/timestamps on re-delivery, rather
  than regenerating them and making an identical request conflict with itself.
  The generic append helper does not compare the whole payload for these types,
  so its conflict handling alone is insufficient.
- Re-delivery with the same key reads its result, reports in progress while the
  missing result is younger than two minutes, or reports not confirmed after
  that. It never makes a second provider call. A deliberate repeat after an
  unclear answer is a **new request event with a new request key**, linked to the
  earlier attempt, not a replay of that event.
- The provider idempotency key is `subscription-cancel-` followed by the lowercase
  SHA-256 hex digest of the request event id's UTF-8 bytes. It is stable for that
  event, distinct for a new event and short enough for the provider's key limit.
  It is derived from the event, not from mutable subscription state.

Do not put the buyer's e-mail, staff e-mail, secrets, arbitrary notes or raw
provider diagnostics into these events. A stable actor account id supplies
attribution without copying an address into every member's history. Add explicit
staff-readable history and deliberate timeline/telemetry handling; a newly
registered event must not accidentally export staff details to analytics or
another reader merely because the registry accepts it.

## Permission, presentation and entry points

Reuse **`order:refund`** for the provider preview and cancellation write, not a
new capability or role. It belongs to the existing owner/admin staff tier and
requires verified e-mail (`core/domain/authorization.ts:196-207,245-288,381-384`).
The shared tier also has the existing member/subscription management capabilities.
As with staff refunds, refuse machine actors and impersonation; use an
account-host, session-origin-checked write. Every subscription, member and event
query is scoped to the resolved workspace; a foreign id answers as missing.
Neither subscription API-key capability grants this action.

History is readable under **`member:commerce:read`**, the capability used by
`getMemberCommerceOverview` to read the member's subscriptions
(`core/server/usecases/member-commerce.ts:26-47`), not only by callers who can
refund. Put the action on the subscription in the member's Studio profile,
with the last attempt's reference, timing, time and state next to it; show older
attempts on expansion. Readers without write permission still see that history
but not the cancellation control. Preserve the existing live/test indicators.

The commerce overview retains locally canceled subscriptions for this history
and mismatch check;
otherwise a false local cancellation would hide the action needed to stop
billing. A local canceled status is not a reason to hide **Check current state**
or a newly confirmed cancellation when Stripe still shows an eligible status.
For a retained erased member, keep the pseudonymized record and permit only the
same narrowly authorized billing cancellation/history, without restoring the
member, grants or personal data.

Session routes, following the resource/preview conventions in
`core/contract/routes.ts` and `core/contract/staff-refunds.ts`, are:

- `GET /api/subscriptions/:subscriptionId/cancel-preview?timing=now|period_end`:
  provider preview under `order:refund`.
- `POST /api/subscriptions/:subscriptionId/cancellations`: cancellation under
  `order:refund`, with strict input `{ timing, requestKey, expected }`.
- `GET /api/subscriptions/:subscriptionId/cancellations`: local attempt history
  and last-attempt state under `member:commerce:read`, without a provider call.

`subscriptionId` is the local id, not a caller-selected Stripe object. `expected`
is the preview's strict versioned confirmation object described in Implementation
safeguards: it includes target IDs, timing and the request/result revision, not
just mutable provider/local fields. It is not authorization or proof of account ownership;
the use case independently reads and verifies the state. There is no M2M route.

Use the existing `subscriptions` CLI group (`apps/cli/src/main.ts:2679-2714`):

- `subscriptions cancel-preview <subscriptionId> --timing <now|period_end>`.
- `subscriptions cancel <subscriptionId> --timing <now|period_end> --request-key <key> --expected <json> --yes`.
- `subscriptions cancellations <subscriptionId>` for the readable history.

Use ordinary selected-workspace, session and JSON-envelope conventions. The
human CLI generates `cli-<UUID>` when no key is supplied, as refunds do; the web
form generates a UUID once per new explicit decision and keeps it for transport
re-delivery. `--json` requires the caller's own `--request-key`. Without explicit
confirmation, print the preview and a copyable command with the request key,
`--expected` containing that preview's confirmation JSON, and `--yes`, without
creating an event or provider mutation. Inline JSON options already exist in
the CLI. A state conflict returns a fresh preview and never silently confirms
or retries it. The CLI must distinguish same-key transport re-delivery from a
new decision after an unclear result; the latter needs a fresh preview and key.

Give cancellation **its own rate-limit namespaces**, not the refund buckets:
`subscription-cancel-preview:actor`, `subscription-cancel-preview:workspace`,
`subscription-cancel-write:actor` and `subscription-cancel-write:workspace`.
Use 60/300 previews and 10/60 writes per minute for actor/workspace respectively,
with workspace plus actor id as the actor key and the existing `Retry-After`
response pattern. These mirror the refund limits' shape
(`apps/server/src/staff-refund-routes.ts:19-40`) but never spend its allowance.

## Short transactions, no database lock during provider I/O

Payment transactions take a workspace-wide settlement lock before touching
subscription rows (`adapters/db/payment-transaction.ts:44-56`). A staff command
holding a subscription-row lock over Stripe I/O could make a webhook wait while
holding that workspace lock and stall unrelated payment processing. Do not use
that ordering, keep any database transaction open over provider I/O or call
Stripe from a payment-transaction callback.

1. Read the local record and provider state for the confirmation, including the
   exact earlier period end and current access state. Provider reads, like
   mutations, have a **10-second timeout and no SDK retries**. Missing or foreign
   objects and unusable observations do not produce a cancellation offer.
2. In a short `READ COMMITTED` transaction, lock **member `FOR NO KEY UPDATE`, then subscription `FOR UPDATE`**,
   recheck authorization, workspace ownership, local confirmation and request
   identity. This is the member/subscription ordering in erasure
   (`adapters/db/repositories.ts:2912-2916,3087-3102`). Check same-key re-delivery
   before the admission guard. Refuse a different new request if any matching
   request without a result is less than two minutes old; otherwise append the
   typed request and commit **before the provider mutation**. No acknowledged
   request commit means no provider mutation.
3. Outside every database transaction and without any database lock, re-read
   current provider state and recorded confirmations. Verify the same resolved
   credential/source, the confirmation and the priority rules below. A handler
   whose own request is already two minutes old must not start a new provider
   mutation. Otherwise make at most one shared-port write with a **10-second
   timeout and `maxNetworkRetries: 0`**, using the event-derived provider key.
   No framework may automatically replay the handler or transaction as a whole.
4. In a second short transaction, again lock **member `FOR NO KEY UPDATE`, then subscription `FOR UPDATE`**, and
   append the result for that request. A webhook or erasure may have changed the
   rows meanwhile: retain the observation as history without replacing newer
   state, reviving the member or changing access. Do not perform provider I/O
   under these locks or change the subscription's `updatedAt` to record an
   attempt. A failed result commit leaves the original request unconfirmed.

A timeout, process loss or lost provider response is not a refusal or proof that
billing stopped. If possible append `unconfirmed`; otherwise the missing result
ages out of the admission guard after two minutes. There is no automatic
recovery driver in this form. Short transaction locks can still briefly contend
with payment processing; the design removes the network-length wait, not every
possible database wait.

### Concurrent attempts and priority

Order requests by their server event sequence, not by result arrival time. A
request is superseded **only by a later request with a provider-confirmed result
of equal or stronger timing**: `now` is stronger than `period_end`. An observed
`confirmedTiming` above supplies that proof, including an independently verified
already-ended/scheduled result. A merely later request, missing result, refusal
or `unconfirmed` result never supersedes anything. A confirmed `period_end`
never downgrades or suppresses `now`; **now always beats period_end**.

Two staff requests admitted normally are separated by the two-minute guard or
by the first result. They can still overlap after an uncertain result, an
expired guard or a pause between the final check and provider I/O; a provider
can also complete a request whose client timed out. Cancellation-only writes
make that staff/staff overlap harmless to the chosen priority: repeated `now`
cannot resume a canceled subscription, repeated `period_end` only sets the same
flag, and a late schedule cannot undo an immediate cancellation. Neither write
clears the flag, creates another subscription nor asks for a refund. `now` may
end access earlier than a scheduled choice, as the priority explicitly permits.
A late result remains attached to its own request and cannot overwrite the
current state or turn a weaker choice into the effective decision.

This is not a global exactly-once promise. The checks cannot exclude a member
or operator resuming between the provider read and write, because the current
port exposes no provider compare-and-set. Do not describe that external race as
harmless to the member's intent or claim a local admission guard locks Stripe.

### Deliberate retry and a local/provider mismatch

**Try again** first reads, not cancels. Only the provider's own usable answer can
prove the subscription ended or is scheduled; local `status: canceled` alone
cannot. If Stripe confirms it already ended, record `already_ended` without a
write. If it confirms a schedule, `period_end` needs no write, while `now` remains
a distinct explicit choice. If only our record says ended and Stripe shows a
cancellable status, show **The local record says ended, but Stripe still shows
this subscription running** and allow a fresh confirmed cancellation with a new
request event. Do not erase the discrepancy or silently repair access first.
A 404 or inaccessible object remains unconfirmed, not provider proof of ending.

If the member resumed after an observed schedule, return `state_changed`, show
the current state and invalidate the old confirmation. After a lost result,
`active` with `cancel_at_period_end: false` cannot distinguish a write that never
arrived from one the member later undid. In either case leave the old attempt
unconfirmed and require a new explicit decision/key if staff still intend to
cancel. There is no automatic replay of the earlier cancellation.

## Shared provider boundary and eligible states

Extend the existing `cancelSubscription` mechanism used by member removal and
full-refund handling, rather than adding a second cancellation adapter. Add
`now` and `period_end`, retaining existing callers' immediate semantics. Use
cancellation for `now` and an update setting `cancel_at_period_end: true` for
`period_end`; neither path clears the flag or resumes a subscription.

Eligibility comes from the current provider read, not the three-state local
projection. Offer cancellation for **`active`, `trialing`, `past_due`, `unpaid`
and `paused`**. Do not offer `incomplete`: say **Initial payment is incomplete.
Cancellation is not offered here. Stripe expires an unpaid incomplete
subscription automatically; check its current state in Stripe.** A completed
initial payment can change that status, so do not promise every incomplete
subscription will expire. Provider-confirmed `canceled` or `incomplete_expired`
is already ended; other unsupported/unknown statuses produce no write. The
provider status vocabulary exists in `core/domain/stripe-subscription.ts:51-55`;
this is a cancellation policy, not the narrower existing adoption policy.

A timing parameter alone is not enough. Today `stripeCancelAlreadySettled`
accepts `resource_missing` or HTTP 404 and `cancelSubscription` returns
`{ canceled: true, alreadySettled: true }` for them; other thrown errors collapse
into a diagnostic (`adapters/payment/stripe.ts:69-76,1162-1176`). The staff
contract needs typed distinctions between observed canceled/scheduled state,
definite refusal, missing/inaccessible object and unknown outcome after timeout,
connection loss or provider server error. Extend the shared response to carry
usable provider state; staff must not infer confirmation from the legacy
`alreadySettled` boolean. Preserve existing callers' supported behavior
explicitly while extending and testing the same adapter.

Reconciliation needs a mode- and source-aware provider read with an explicitly
resolved credential. The current `retrieveStripeSubscription` is for adoption:
it uses live mode and the workspace-only resolver
(`adapters/payment/stripe.ts:936-965`). It cannot simply be reused for test mode,
inherited organization accounts or all the cancellation statuses above. Extend
the shared provider boundary; do not make a direct SDK call from the route.

The local subscription stores mode and provider subscription id, **not a Stripe
account id** (`adapters/db/app-schema.ts:1074-1117`). Resolve the current effective
source for that mode and prove its credential can read the expected subscription
with matching mode and ownership evidence. Use that resolved credential for
both read and write, without a database lock during either. A source reference
or key version is an observation, not historical account proof. A changed
source, unreadable key or missing/foreign object stops this attempt and requires
a fresh check; never silently try a workspace key after an organization failure.

A new confirmed decision after a definite refusal may use a new event-derived
provider key: Stripe can replay a stored error under the old one. The refund
worker distinguishes known and unknown outcomes
(`dispatch-order-refund-jobs.ts:316-325`). An unclear answer also requires a new
request event for any deliberate repeat, but that is not permission for an
automatic key rotation or replay: first read current state and obtain a fresh
staff confirmation. Same-key transport re-delivery never writes again.

### When another path cancels first

- A webhook may update the row before preparation or during the call. Re-read
  provider state; record an independently confirmed already-ended/scheduled
  result without attributing that earlier change to staff. Local status alone
  does not prove it, and a late result cannot undo webhook state.
- `removeMember` calls the same port with `member-removal-<subscriptionId>` and
  then pseudonymizes the member, also discovering further subscriptions during
  erasure (`core/server/usecases/members.ts:124-186`). Erasure marks local
  subscriptions canceled even if the provider call failed. Show that mismatch
  if Stripe is still running and allow the narrow fresh billing cancellation;
  do not restore the erased member, access or personal data.
- A qualifying full-refund webhook can request cancellation for the latest
  matching recurring order with invoice/subscription references, then settle
  under its existing checks (`stripe-webhook.ts:1136-1163,1661-1679`). Only a
  provider-confirmed end suppresses another write. Do not change partial-refund
  or access rules, clear a schedule, or request another refund to finish a
  staff attempt.

## Access behavior, date and understandable staff text

Access remains governed by `applySubscriptionEvent`,
`updateSubscriptionFromProvider` and `syncGrantToSubscription`, not the command's
result event. Show **the earlier of stored and provider period end**, using
`paidPeriodEnd` (`subscription-lifecycle.ts:265-266`), not the provider date alone
or the grant's later expiry. A usable preview must establish those dates before
claiming the displayed earlier end. Keep the instants in the confirmation data;
format the displayed date/time in **Europe/Warsaw**, naming **Europe/Warsaw** and
the UTC offset on screen and in the CLI. This matches the explicit customer-mail
zone (`core/domain/transactional-email.ts:112-113`); no configurable workspace
time zone is introduced or assumed.

The current lifecycle behavior is:

- Scheduling sets an unexpired grant with an end date to the recorded paid-period
  end after applying the earlier-provider bound. For a past-due subscription
  still in its extra access days, that date may already be past: scheduling can
  end access when the lifecycle applies the provider change. **End of paid period** is not
  a promise of future access.
- Cancellation/deletion uses the earlier stored/provider period end and earlier
  `ended_at` when supplied (`stripe-webhook.ts:1226-1243`). If no earlier end is
  supplied, access can remain until the stored period end. Lifetime grants stay
  unchanged; missing grants are not created and expired grants are not revived.
  Because the grant row is shared, cancellation can **shorten or lengthen** other
  access with an end date: `subscription-lifecycle.ts:310-311` applies the
  computed cancellation expiry even when the existing expiry is earlier.
- Provider acceptance alone does not apply access. Missing or failed webhook
  processing can delay it. A non-deletion update older than stored `updatedAt`
  is consumed without effect (`stripe-webhook.ts:1220-1224`); deletion is excluded
  from that guard. Never advance `updatedAt` just to record a staff attempt.

Studio and the CLI show the chosen subscription, current provider/local state,
timing, the earlier date in Europe/Warsaw and the applicable access message
before confirmation. Refresh the confirmation if these observations change.
English and Polish product copy lives in the cancellation dictionaries shared
by the presentation layer; the CLI uses English.

Always show **Recorded period end: <date and time> (Europe/Warsaw, UTC offset)**.
For access that is still active and has an end date, use:

- **Now:** "Stop this subscription now. Access normally ends within minutes.
  Lifetime access stays. Nothing is refunded."
- Show this qualification with Now: "The provider change must first be applied to access.
  If it does not include an earlier end date, access can last until <date and
  time> (Europe/Warsaw, UTC offset). Other access with an end date to this product
  may end earlier or later. Check any unpaid invoices separately."
- **End of paid period:** "Stop renewal. Access end: <date and time>
  (Europe/Warsaw, UTC offset). If that date has passed, access may end when the provider change is
  applied; processing a stale message alone does not confirm an access change. Lifetime access stays. Nothing is refunded.
  Other access with an end date to this product may end earlier or later.
  Check any unpaid invoices separately."

Use the matching access text instead of promising an access change for these
other states, with either timing and the same recorded period-end display:

- **Lifetime:** "Lifetime access stays. This action only stops subscription
  billing. Nothing is refunded. Check any unpaid invoices separately."
- **Already expired:** "Access has already ended. This action will not restore
  it. Nothing is refunded. Check any unpaid invoices separately."
- **No grant:** "No access is recorded for this subscription. This action will
  not create access. Nothing is refunded. Check any unpaid invoices separately."

**Unconfirmed:** "Not confirmed, try again. We could not confirm whether Stripe
changed this subscription. Nothing will be retried automatically. Check the
current state before deciding again." While a missing result is younger than
two minutes, show **Another attempt is in progress** instead of admitting a new
request. The retry action opens the read-and-confirm flow, not a silent repeat.
Show the attempt reference. Noninteractive CLI output separates provider outcome
from whether access has actually changed.

## What the record retains after member erasure

Member erasure pseudonymizes the existing member row and closes subscriptions;
it does not delete the member or general `member_events` rows
(`adapters/db/repositories.ts:2908-3290`). Email-subject redaction changes sends
and timeline presentation, not arbitrary event JSON. The member-event foreign
key restricts physical member deletion; workspace deletion cascades events.
Request/result payloads, including actor id, timing and key, therefore survive
this member-erasure path. They must not copy the erased buyer's identity or
require the actor account to continue existing. An erased actor's id can remain
in JSON too; no new automatic actor redaction or retention purge is implied.
The small form inherits this member-history retention and read authorization;
its implementation must document that retention and enforce the scoped output
above. It is not an independent permanent compliance archive.

## Later option: an operation table and a bounded dispatcher

A separately reviewed additive migration could introduce an operation projection
plus append-only events for one queryable state, due-work indexes, fenced leases
and automatic recovery. It is not needed to save the first form's typed request.
Carry forward its actor, timing, identity, provider-proof, priority and account
checks. Do not treat legacy subscriptions as holding a historical account id.

The proposed driver is `dispatchSubscriptionCancellationJobs`, connected through
composition to the authenticated dispatch-email tick and Node maintenance ticker
alongside `dispatchOrderRefundJobs`. It does not exist yet. Claim and settle in
short transactions, with provider I/O outside every database lock. Supersession
still requires a later provider-confirmed result; do not retire an older request
merely because a new one was queued. An explicit `now` can proceed past an
uncertain `period_end` after the first form's bounded admission guard, and a
confirmed `now` wins. A late worker cannot overwrite that choice.

For this later form, propose hourly recovery with **at most 72 automatic attempts
and an absolute 72-hour deadline from the initial request**, including permission
failures. At the limit an ambiguous result becomes terminal `unconfirmed`, with
`nextAttemptAt: null` and an outbox-backed staff alert; a definite refusal is
terminal `failed` with its alert. Free the unfinished slot for both timings
atomically with the terminal event and alert. Never reopen a terminal row
automatically. End unconfirmed earlier if safe replay cannot be established,
particularly after a possible resumption, rather than retrying stale intent.

This borrows the refund worker's unconfirmed/alert pattern
(`dispatch-order-refund-jobs.ts:92-93,429-450`) and its 72-hour **permission** limit
(`core/domain/order-refund-job.ts:70-83`). Refund transient retries currently use
seven days and status checks have other bounds; not every refund retry is capped
at 72 hours. The overall bound above remains a proposed cancellation policy.
No subscription dispatcher, alerts or operation table are added here.

## Verification requirements

Existing member-event, lifecycle, webhook, member-removal and refund tests
remain regression requirements. The implementation starts with
failing barrier-controlled tests for member-before-subscription lock order,
request commit before provider mutation, no provider call under a database lock,
10-second/no-retry provider options, same-key re-delivery and payload conflicts,
and the missing-result guard just before and exactly at two minutes.

Cover overlapping and late attempts in both timing orders, only-confirmed
supersession, now priority, lost results, resumption before and after the read,
provider proof versus local canceled/404, all eligible and excluded provider
statuses, new event-derived keys for deliberate repeats, own rate-limit buckets,
write/read capability separation, local ended rows remaining visible, workspace
isolation, live/test and organization source changes, webhook/removal/refund
winning first, and minimal retained erasure evidence. Check the exact earlier
date, Europe/Warsaw/offset display, past-due and all access-state copy in both
languages without changing access computation.

The optional worker additionally needs deadline/attempt-limit, alert commit,
slot release and stale-lease tests. New PostgreSQL files must be listed in
`postgres-test-files.json`; use-case edits require `pnpm run permissions:check`.
The optional dispatcher remains future work; the event-backed first form has
no automatic recovery path.
