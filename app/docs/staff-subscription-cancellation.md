# Single-subscription staff cancellation: small form first

Public source repository: <https://github.com/coderoadpl/togethercommunity-app>.
Public tracking issue: <https://github.com/coderoadpl/togethercommunity-app/issues/890>.
Status: event-backed first-form implementation aligned to the reviewed design.
Studio, the session API and CLI implement cancellation and linked observation.
No migration, dispatcher, background recovery or automatic retry is added.
Removing a member remains a different operation that erases personal data.
This change authorizes neither deployment nor a real provider account call.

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
refuses a new request with **Another attempt is in progress**. At exactly two
minutes or later it blocks neither `now` nor `period_end`, and staff see **Not
confirmed, try again**. An explicit `unconfirmed` result also releases this
admission guard. Apply the guard to new cancellation and observation requests
for that subscription, not to all subscriptions of its member. Priority for
`now` does not bypass the guard; a read-only preview remains possible.

Measure age against a server/database admission timestamp, obtained **after the
short transaction acquires its locks**, not preview start, transaction start or
a client timestamp. The existing `paymentDatabaseTime` uses `clock_timestamp()`
(`adapters/db/payment-source-evidence.ts:38-45`). Use that database clock for both
admission and guard comparisons. The later operation table is an option for
automatic retry and one queryable state, not a prerequisite for this first form.

### Event contract, request identity and safe references

Registered event types are `subscription-cancellation-requested` and
`subscription-cancellation-result`.

- A request records workspace, member, local and provider subscription ids, mode,
  `kind: cancel | observe`, timing, request key, requesting account id, the full
  typed confirmation, admission time and a server-generated random UUID
  `attemptReference`. An observation has `timing: null` and an earlier
  `priorAttemptReference`; a cancellation has `timing: now | period_end` and may
  link an earlier attempt. Validate each link against the same workspace and
  subscription. Server observations are distinct from submitted expectations.
- A result links to its request and repeats the scoped target identity. Record
  the observed outcome (`confirmed`, `already_ended`, `already_scheduled`,
  `state_changed`, `refused`, `provider_state_mismatch` or `unconfirmed`),
  observation time, fixed diagnostic code, `writeAttempted`, actual provider
  status/period/scheduling dates and any discrepancy. Never attribute an
  independently observed termination to this command.
- Include `confirmedTiming: now | period_end | null`. Only a usable provider
  answer can supply proof: a terminal provider state proves `now`; a supported
  schedule with a known effective date matching this attempt's acknowledged
  provider date proves `period_end` only for `observe` or `cancel/period_end`.
  For `cancel/now`, an existing schedule alone never completes the requested
  decision. An unsupported or different schedule is not confirmation of the
  requested date. Store requested and observed dates
  separately, including `requestedDecisionMatched` and `possibleRenewal`.
  A local canceled status or missing-object adapter success proves neither.
- Follow the refund request-key convention: trim, require 1-200 ASCII characters,
  and allow only `[A-Za-z0-9._:-]` (`core/domain/order-staff-refund.ts:18`). Derive
  the internal event id as `subscription-cancel-request:` followed by the JSON
  encoding of `[tenantId, subscriptionId, requestKey]`. A result id is
  `<requestEventId>:result`. The existing primary key and subscription-row lock
  prevent duplicate requests; there is at most one immutable result per request.
- Compare **all immutable caller input** for a duplicate: actor, target, kind,
  timing, prior-attempt link and canonical typed `expected`. Different input is
  a conflict. Reuse the original server-generated reference, observations and
  timestamps; do not regenerate them and make identical input conflict with
  itself. The generic append helper does not compare the whole payload for these
  types (`adapters/db/member-events.ts:18-41`), so it is insufficient on its own.
- Same-key transport re-delivery returns its recorded result, reports in progress
  while a missing result is younger than two minutes, or reports aged-out
  uncertainty. It performs **zero provider reads and zero provider writes**, and
  never appends a replacement result. A deliberate repeat after uncertainty is
  a new request/key, with a fresh preview and explicit confirmation.
- For a provider **POST** update, use `subscription-cancel-` followed by lowercase
  SHA-256 hex of the internal request event id's UTF-8 bytes as its idempotency
  key. It is stable per event and distinct for a new event. Immediate cancellation
  is **DELETE**: Stripe says idempotency keys have no effect on GET or DELETE.
  Do not rely on a cached DELETE response. Local duplicate handling, not that
  header, prevents a repeated staff handler from making another mutation.

Expose only the opaque `attemptReference` in staff responses, history, links and
ordinary diagnostics. The internal event id contains the caller's key: do not
use it as the displayed reference or expose it through a generic event response.
Neither the opaque reference nor the confirmation is an authorization token.
Never put buyer/staff e-mail, secrets, arbitrary notes or raw provider diagnostics
into these events. A stable actor account id supplies attribution without
copying an address into every member's history.

Explicitly **exclude both new audit types from general member timeline and
member-data export output**, and map both to `null` in member telemetry. Only the
dedicated authorized cancellation history returns a sanitized view: reference,
timing/kind, times, outcome, relevant dates and fixed diagnostics, not raw event
ids, request keys, full confirmations or credential/source evidence. The current
timeline returns non-email events raw and telemetry derives ids from event ids
(`adapters/db/member-events.ts:23-26,164-205`; `core/domain/telemetry.ts:36-39,65-76`).
Registry acceptance must not accidentally widen those outputs.

### Target-bound confirmation and decision revision

`expected` is a strict, versioned confirmation object returned by preview, not
an arbitrary snapshot or authorization proof. Bind all of the following:

- Workspace id, member id, local subscription id, provider subscription id, mode,
  `kind`, chosen timing (null for observation) and prior-attempt link.
- Local `updatedAt`, status, cancellation flag and period end; provider status,
  period end, `cancel_at_period_end`, `cancel_at`, effective cancellation date
  and subscription-schedule reference/state, including explicit known nulls.
- The displayed earlier local/provider access-bound date and the actual product
  grant's identity, status, start and expiry, including absent/lifetime states.
- Source kind, source owner id and credential/configuration revision as defined
  below, not a credential digest alone.
- `decisionRevision`: the greatest request sequence and greatest result sequence
  for **all cancellation/observation events of this workspace/local subscription**,
  with zero for an empty side. Include failed, uncertain and delayed results;
  do not restrict the revision to confirmed decisions or the current provider id.

Read database `sequence` directly with dedicated tenant/subscription-scoped
queries. Use exact bigint comparisons and canonical decimal-string wire values;
do not lose precision through a JavaScript number. Ordinary event history sorts
by `occurredAt` before sequence and its domain event omits sequence
(`adapters/db/member-events.ts:164-205`); neither its first row nor a timestamp is
an adequate revision or priority cursor. The same dedicated reads supply request
ordering for priority.

After current authorization, tenant-scoped target validation and strict input
validation, apply this admission precedence under the locks: **request identity,
then the active missing-result guard for a different key, then confirmation
freshness**. An identical key returns its recorded state; changed immutable input
is a conflict. For a different key, a request without a result younger than two
minutes returns **Another attempt is in progress**, even if its insertion also
made the submitted revision stale. Do not return `state_changed` instead while
that guard applies. At exactly 120 seconds the guard no longer applies, but a
stale confirmation still requires a fresh preview.

Once identity and the guard permit a new request, compare the submitted
workspace/target/kind/timing, source, local/access snapshot and decision revision
**before appending it**. Any difference returns `state_changed`, without admitting
a write, and requires fresh confirmation. A period-end preview cannot confirm
`now`, and an identical-looking subscription cannot substitute for the previewed
target. A request/result followed by a member resumption advances the revision
even when provider flags, local `updatedAt` and the grant return to the same
values. This closes that observed ABA case. It cannot detect an external
change-and-resumption with no local observation; the final provider race remains.

Revision freshness governs **new admission**, not retrospective supersession of
an already admitted attempt. Once admitted, the priority rules below determine
whether other recorded attempts supersede it. A later unconfirmed result does
not become a confirmed decision just because it advanced the preview revision.

## Permission, presentation and entry points

Reuse **`order:refund`** for provider preview and cancellation/observation POST,
not a new capability or role. It belongs to the existing owner/admin staff tier
and requires verified e-mail (`core/domain/authorization.ts:196-207,245-288,381-384`).
As with refunds, refuse machine actors and impersonation; use an account-host,
session-origin-checked write. Scope every subscription, member and event query
to the resolved workspace; a foreign id answers as missing. Neither subscription
API-key capability grants this action. Observation is not a read permission
bypass: it writes audit evidence even though it never mutates the provider.

History is readable under **`member:commerce:read`**, used by
`getMemberCommerceOverview` (`core/server/usecases/member-commerce.ts:26-47`).
Put the action and expandable history on the subscription in the member's Studio
profile, preserving live/test indicators. Show separately **latest attempt**,
**effective provider-confirmed decision** (with its observation time/date), and
**actual current product grant**. A failed latest attempt must not hide an older
confirmed decision; neither is proof that current access has changed. Readers
without write permission see local history and grants, not provider preview or
the cancellation control.

The commerce overview retains locally canceled subscriptions for history and
mismatch checks: local cancellation must not hide
**Check current state** or fresh cancellation if Stripe still shows an eligible
status. For a retained erased member, permit only the same narrowly authorized
billing cancellation/history without restoring the member, grants or personal
data. Retained subscription ownership evidence, not an erased e-mail, is used.

Session routes are:

- `GET /api/subscriptions/:subscriptionId/cancel-preview`: read-only provider
  preview under `order:refund`, with strict discriminated query parameters:
  - `kind=cancel` (the default when omitted), required `timing=now|period_end`
    and optional `priorAttemptReference`;
  - `kind=observe`, required `priorAttemptReference` and **no timing parameter**.
  Validate a supplied prior reference against this workspace/subscription before
  the provider read. GET never appends events. An observation preview is not a
  cancellation preview with its `kind` edited by the caller.
- `POST /api/subscriptions/:subscriptionId/cancellations`: strict discriminated
  input, either `{ kind: 'cancel', timing, requestKey, expected,
  priorAttemptReference? }` or `{ kind: 'observe', requestKey, expected,
  priorAttemptReference }`. Observation has no timing input and never writes to
  Stripe; its confirmation has kind `observe` and timing null. A prior attempt
  is required for observation in this first form; standalone observation is not
  offered.
- `GET /api/subscriptions/:subscriptionId/cancellations`: sanitized local history
  under `member:commerce:read`, without a provider call.

`subscriptionId` is the local id, never a caller-selected Stripe object. Preview
selection determines the returned confirmation:

| Preview selection and provider state | Offered confirmation/action |
| --- | --- |
| `cancel/now`, eligible running state, with or without an ordinary period-end schedule | `expected.kind: cancel`, timing `now`; the existing schedule does not replace immediate cancellation. A prior attempt is optional. |
| `cancel/period_end`, eligible running state, with or without an ordinary period-end schedule | `expected.kind: cancel`, timing `period_end`; an already matching schedule can finish without a provider write. A prior attempt is optional. |
| Either cancellation timing, already ended, no prior attempt | Informational state only; no confirmation, observation POST or copyable write command. |
| Either cancellation timing, already ended, valid prior attempt | Informational state and an option to select the observation preview; no cancellation confirmation. |
| `observe` with a valid prior attempt, already ended | `expected.kind: observe`, timing null, bound to that prior reference; offer **Record current state**. |
| `observe` with a valid prior attempt, supported ordinary schedule with known date | `expected.kind: observe`, timing null, bound to that prior reference and the currently observed effective date; offer **Record current state**. This includes a date changed after `provider_state_mismatch`. |
| `observe` without a prior reference, or with a missing/foreign/mismatched reference | Invalid/missing target; no observation confirmation or provider mutation. |
| `observe` with a valid prior attempt, running without a supported schedule | Informational running state only; no observation confirmation. Cancellation needs a separate cancellation preview and explicit decision. |

Unsupported or ambiguous provider/scheduling state never produces a write offer.
Obtaining `expected.kind: observe` requires an explicitly selected observation
GET, including for a still-active scheduled subscription; never rewrite a
cancellation confirmation. The observation acknowledges the date in this **new**
preview, not the earlier attempt's requested date. It cannot retroactively make
a mismatched old request successful or switch into a mutation. There is no M2M
route. A state conflict requires a new GET; POST must not hide an automatic
preview/read inside its error response.

Use the existing `subscriptions` CLI group (`apps/cli/src/main.ts:2679-2714`):

- `subscriptions cancel-preview <subscriptionId> --timing <now|period_end>`;
  add `--prior-attempt <reference>` when checking an earlier attempt.
- `subscriptions cancel-preview <subscriptionId> --kind observe --prior-attempt <reference>`
  to obtain observation confirmation, without `--timing`.
- `subscriptions cancel <subscriptionId> --timing <now|period_end> --request-key <key> --expected <json> --yes`;
  add `--prior-attempt <reference>` for a linked cancellation, matching the link
  in `expected` and the POST body.
- `subscriptions cancellation-observe <subscriptionId> --prior-attempt <reference> --request-key <key> --expected <json> --yes`.
- `subscriptions cancellations <subscriptionId>` for local history.

Use selected-workspace, session and JSON-envelope conventions. The human CLI
generates `cli-<UUID>` when no key is supplied, as refunds do; web generates one
UUID per new explicit decision and keeps it for transport re-delivery. `--json`
requires the caller's key. Without explicit confirmation, show the selected
read-only preview and, only when it offers a confirmation, a copyable command
with key, matching confirmation JSON and `--yes`, without creating an event or
provider mutation. For an ended target with no prior attempt, print only its
informational state. With a valid prior attempt, staff can select observation
preview for an ended or supported scheduled target. Never silently change action
kind, confirm, rotate a key or retry after a conflict.

Give cancellation **its own rate-limit namespaces**, not the refund buckets:
`subscription-cancel-preview:actor`, `subscription-cancel-preview:workspace`,
`subscription-cancel-write:actor` and `subscription-cancel-write:workspace`.
Use 60/300 previews and 10/60 POSTs per minute for actor/workspace respectively,
including observation in POST limits, with workspace plus actor id as actor key
and the existing `Retry-After` pattern (`apps/server/src/staff-refund-routes.ts:19-40`).

## Short transactions, no database lock during provider I/O

Payment transactions take a workspace-wide settlement lock before subscription
rows (`adapters/db/payment-transaction.ts:44-56`). A staff row lock over Stripe
I/O could stall unrelated payments behind a waiting webhook. Never keep a
transaction open over provider I/O or call Stripe from a payment transaction.

Both short staff transactions use **member `FOR NO KEY UPDATE`, then subscription
`FOR UPDATE`**, with workspace predicates. Do not copy erasure's stronger member
`FOR UPDATE`. A webhook can already hold the subscription row and then insert
`subscription-change` (`adapters/db/repositories.ts:4197-4228`). Its member foreign
key needs `FOR KEY SHARE` (`drizzle/0084_tenant_composite_ids.sql:28`): member
`FOR UPDATE` would block that check while staff wait for the subscription, making
a deadlock. `FOR NO KEY UPDATE` permits that foreign-key lock. This matches the
member-before-subscription order for staff/erasure coordination without copying
erasure's lock strength. Staff never change member key columns.

**Preview GET is separate from POST processing.** After authorization and local
target checks, GET reads the provider once, with a 10-second timeout and no SDK
retries. Validate ownership before exposing provider details. Capture and
recheck the local/source/decision snapshot around this unlocked read; a changed
snapshot produces `state_changed`, not a usable stale offer. GET appends nothing.

For **POST**, use this order:

1. Recheck current write authorization/session rules and tenant-scoped local
   target existence. **Resolve existing request identity and immutable input
   before any freshness comparison, source re-resolution or provider I/O.**
   Identical input returns the stored result/progress/aged-out uncertainty even
   if a webhook changed the row, the source changed or Stripe is unavailable.
   This is historical output for that attempt, not a claim about current state.
   Different input is a conflict. Missing/foreign targets or revoked permission
   still refuse; idempotency is not an authorization bypass.
2. For a new identity, begin a short `READ COMMITTED` transaction and take the
   compatible member/subscription locks above. Recheck authorization and target,
   then identity **again**, for concurrent arrivals. Next obtain database time
   after locking and enforce the per-subscription missing-result guard for a
   different key. Only if that guard permits admission, compare the complete
   target-bound confirmation and decision revision against the current database
   snapshot. Append the request with its opaque reference and admission time,
   and commit. This identity-before-guard-before-freshness order also governs
   two different keys submitted with the same preview. No acknowledged request
   commit means no provider read or mutation from POST. Do not update the
   subscription's `updatedAt` to record an attempt.
3. Outside every database transaction/lock, read the current provider once with
   the captured mode/source credential, 10-second timeout and no SDK retries.
   Verify id, mode, ownership, scheduling state and provider fields against the
   confirmation; recheck current local target/source and recorded confirmed
   priority before any mutation. A known mismatch stops the write. A handler
   whose own admission age is already 120 seconds must not start a mutation.
   An `observe` request always performs zero provider writes. A `cancel` request
   makes at most one shared-port write, only if still needed, with a 10-second
   timeout and `maxNetworkRetries: 0`. Never replay the whole handler/transaction.
4. In a second short transaction with the same compatible lock order, append
   the immutable result for that request. Keep provider observations as history
   even if webhook/erasure changed local rows meanwhile. Do not replace newer
   projection state, revive an erased member or change access. A failed result
   commit leaves the original request unconfirmed. Compare an already present
   result rather than silently accepting a different payload as a duplicate.

Provider-call counts are part of the contract: an authorized duplicate POST
uses **0 reads / 0 writes**, including a concurrent duplicate caught under lock.
A pre-admission conflict or young-guard refusal also uses **0 / 0**. An admitted
POST uses **1 read / at most 1 write**; observation or independently proved
already-ended completion uses **1 / 0**. A matching existing schedule uses
**1 / 0** only for `observe` or `cancel/period_end`, not `cancel/now`. A fresh
`cancel/now` on an eligible running, ordinarily scheduled subscription uses
**1 read / 1 DELETE**. A successful preview GET uses **1 / 0** and zero events.
Counts exclude separate caller-requested GETs; there are no hidden SDK retries
or verification GETs after the mutation response.

Timeout, process loss or lost provider response is not a definite refusal or
proof that billing stopped. Append `unconfirmed` when possible; otherwise the
missing result ages out. A terminal `unconfirmed` result is immutable: a late
network completion must not replace it or append a second result with the same
id. Later discovery uses a new explicit observation attempt. There is no
recovery driver. Short locks can still briefly contend with payment processing;
this removes network-length waits, not every possible database wait.

### Concurrent attempts and priority

Order requests by directly read database request sequence, not timestamp or
result arrival. A request is superseded **only by a later request with a
provider-confirmed result of equal or stronger timing**: `now` is stronger than
`period_end`. Independently confirmed already-ended/scheduled observations can
supply that proof without claiming they caused the change. A merely later
request, missing result, refusal, mismatch or `unconfirmed` result never
supersedes anything. A confirmed `period_end` never downgrades or suppresses
`now`; **now always beats period_end**.

Attempts can overlap after uncertainty, an expired guard or a pause between the
last check and provider I/O. A timed-out provider call can still complete.
Neither write resumes, clears a cancellation flag, creates a subscription or
requests a refund. A late schedule cannot undo a confirmed immediate end, and a
late result stays attached to its own request. However, **repeated period-end
updates are not guaranteed to preserve the same cancellation date across a
renewal**. Validate actual response dates and display discrepancies below; do
not call that race harmless or automatically correct it.

This is not global exactly-once execution. A member/operator can resume or
change configuration between the final check and provider write: the port has
no provider compare-and-set. Do not claim that a local admission guard locks
Stripe or protects every unobserved external intent change.

### Explicit observation after uncertainty

**Try again** first opens a read-only preview, not a cancellation POST. A usable
provider answer, never local `status: canceled` alone, proves termination or
scheduling. Staff with a valid prior attempt can explicitly select the
`kind=observe` GET for an ended target **or a supported existing schedule**. It
returns **Record current state** with `expected.kind: observe`, timing null and
the prior reference. Without any prior attempt an ended target is informational
only; do not print an observation command that cannot be submitted.

Staff explicitly POST the observation with a new key. This creates a new request
and its own result (`writeAttempted: false`), even when the earlier deterministic
result id already contains terminal `unconfirmed`. For reconciliation after
`provider_state_mismatch`, the new observation preview binds the currently
observed schedule/date, not the earlier requested date. GET writes nothing;
the earlier mismatch/uncertainty and uncertainty about who caused termination
remain intact. Observation never changes into cancellation.

After identity and the active admission guard have been resolved in that order,
target, mode, source, ownership or admission revision mismatches require
`state_changed`/refusal and a fresh preview. Independently observed termination
cannot override those binding checks. After valid admission, a usable provider
terminal state takes precedence over ordinary provider-status/flag or grant
drift and records `already_ended`, with no write and any drift retained. The end
is a new independent observation, not a rewrite of the earlier attempt or proof
that its mutation succeeded. The same rule can finish an admitted cancellation
request that discovers an intervening end.

After all binding, admission, eligibility and priority checks, use this decision
table for the final provider read. A prior attempt is optional for either
cancellation timing and required for `observe`:

| Admitted action | Usable provider state at final read | Result or provider mutation |
| --- | --- | --- |
| `cancel/now`, `cancel/period_end` or `observe` | Already ended | `already_ended`, `writeAttempted: false`; no mutation. |
| `cancel/period_end` | Supported ordinary schedule matching the acknowledged effective date | `already_scheduled`, `writeAttempted: false`; no mutation. |
| `observe` with its required prior attempt | Supported ordinary schedule matching this observation preview's effective date | `already_scheduled`, `writeAttempted: false`; no mutation. |
| `cancel/now` | Eligible running subscription with a supported ordinary schedule matching the fresh confirmation | Perform one immediate DELETE. Do not return `already_scheduled` in place of it; confirm `now` only from the usable response. |
| `cancel/now` | Eligible running subscription without a schedule, matching the fresh confirmation | Perform one immediate DELETE. |
| `cancel/period_end` | Eligible running subscription without a schedule, matching the fresh confirmation | Perform one POST setting `cancel_at_period_end: true`; validate response dates. |
| `observe` with its required prior attempt | Running/resumed state without the acknowledged supported schedule | `state_changed`, `writeAttempted: false`; no mutation or automatic conversion to `cancel`. |

**An existing period-end schedule is not an immediate cancellation.** Only a
matching `observe` or `cancel/period_end` can finish as `already_scheduled` without
a write. A freshly confirmed `cancel/now` remains a separate explicit choice
and must reach immediate cancellation when the running state still matches.
For observation drift, staff need a separate fresh cancellation preview/key if
they intend to stop the subscription. A missing/inaccessible object remains
unconfirmed, not ended. If only our record says ended and Stripe shows a
cancellable status, show **The local record says ended, but Stripe still shows
this subscription running** and allow fresh confirmed cancellation; do not
silently repair access first.

After a lost result, active with `cancel_at_period_end: false` cannot distinguish
a write that never arrived from one the member later undid. Keep the old result
uncertain. A previously observed decision also changes the revision, so an
older matching-looking confirmation cannot override a known later decision and
resumption. Neither case permits automatic replay.

## Shared provider boundary, source and ownership

Extend the existing `cancelSubscription` mechanism used by member removal and
full-refund handling, rather than adding a second adapter. Add `now` and
`period_end`, retaining existing callers' immediate semantics. Use cancellation
for `now` and an update setting `cancel_at_period_end: true` for `period_end`;
neither clears the flag or resumes a subscription.

Eligibility comes from provider state, not the three-state local projection.
Offer cancellation for **`active`, `trialing`, `past_due`, `unpaid` and `paused`**,
subject to target/source/schedule checks. Do not offer `incomplete`: say **Initial
payment is incomplete. Cancellation is not offered here. Stripe expires an
unpaid incomplete subscription automatically; check its current state in
Stripe.** Payment can change that status; do not promise every incomplete
subscription expires. Provider-confirmed `canceled` or `incomplete_expired` is
already ended; other unsupported/unknown statuses produce no write. This is a
cancellation policy, not the narrower adoption policy
(`core/domain/stripe-subscription.ts:51-55`).

Today `stripeCancelAlreadySettled` accepts three categories: code
`resource_missing`, HTTP 404, or a message matching
`already canceled|canceled subscription` case-insensitively. The adapter returns
`{ canceled: true, alreadySettled: true }` for them; other exceptions collapse
into a diagnostic (`adapters/payment/stripe.ts:69-76,1162-1176`). None of these
error categories, including message text, is usable provider-object proof of
termination. Extend the shared response to distinguish usable observed state,
definite refusal, inaccessible objects and unknown outcomes after timeout,
connection loss or server error. Staff cannot infer confirmation from legacy
`alreadySettled`. Preserve existing callers' supported behavior explicitly and
test it.

The read must accept mode and an explicitly resolved credential. Existing
`retrieveStripeSubscription` is adoption-specific: live mode, workspace-only
resolver and narrower object shape (`adapters/payment/stripe.ts:936-965`). Extend
the shared boundary, not direct SDK calls from routes. The local subscription
stores no historical Stripe account id (`adapters/db/app-schema.ts:1074-1117`);
a readable object or source revision is not historical account proof.

Bind source identity as **kind (`workspace` or `organization`), owner id (workspace
id or organization id), mode, credential revision, payment-source switch revision
and organization-link revision**. The revision can use existing stored-envelope
and audit evidence without a migration. `paymentCredentialDigest` alone hashes
envelopes, not selected source kind/id (`adapters/db/payment-source-evidence.ts:12-36`;
`adapters/db/workspace-payment-source.ts:59-102`). Switching workspace to organization
must invalidate confirmation even if the same account/key remains reachable.
Never expose keys/envelopes, fall back to another source after failure, or
silently resolve a different credential for the mutation. Check current source
identity before exposing preview data and again before mutation; a known change
requires a fresh check. Use the same captured credential for read and write.

Ownership checks before preview disclosure and again before mutation must:

- Require a tenant-scoped local **Stripe** row, nonempty provider subscription id
  and matching mode. Reject simulated/non-Stripe rows, missing ids, mismatched
  returned object id or provider `livemode`, and unreadable credentials.
- Reject contradictory tenant metadata, even on an otherwise readable object;
  platform creation writes `metadata.tenantId` (`adapters/payment/stripe.ts:252`).
  Reject malformed ownership metadata and foreign subscription/order evidence.
  Do not expose foreign details in the error.
- For an adopted subscription with absent tenant metadata, accept the retained
  tenant/member-scoped subscription binding to that exact provider id, provided
  the ownership reader finds no contradictory or ambiguous evidence. Adoption
  permits absent metadata with that ownership check and records the binding
  (`core/server/usecases/stripe-subscription-adoption.ts:27-37,219-246`). A readable
  object or shared customer id alone is insufficient to adopt a different id.
- Preserve the ownership reader's nuance: a customer may have subscriptions in
  several workspaces. When this workspace already stores this exact subscription,
  a foreign customer-owner row alone is not grounds to reject it; foreign
  subscription/order evidence still is
  (`adapters/db/stripe-webhook-ownership.ts:19-50`). Do not blanket-reject shared
  customers or weaken subscription ownership checks.
- Apply those same retained-binding checks to erased members. Erasure removes
  personal/customer evidence but retains subscription/history; do not require
  erased e-mail, recreate a customer, or infer ownership from missing metadata.
  If remaining evidence cannot establish the exact binding unambiguously, refuse
  without mutation and require a manual provider check.

### Effective cancellation date and response discrepancies

Extend the read/result contract beyond `cancel_at_period_end`: include provider
period end, `cancel_at`, terminal/end timestamps, effective cancellation date
and whether an attached subscription schedule controls it. Existing normalization
carries only status, flag, period end and `endedAt`
(`adapters/payment/stripe.ts:456-478`; `core/domain/payment.ts:370-381`). Missing or
inconsistent required scheduling evidence is not silently treated as no schedule.

The small form supports unscheduled subscriptions and ordinary end-of-current-
period cancellation. A non-null custom `cancel_at` not matching ordinary
period-end scheduling, an attached subscription schedule, inconsistent flags or
an unknown effective date produces **Cancellation schedule is not supported
here; check Stripe**, with no mutation. Do not replace a custom schedule blindly.
A terminal-state observation needs proof of termination, not a fictitious future
date. For an ordinary existing schedule, establish the effective date from the
provider flag/period and `cancel_at` when present; contradictory dates refuse.
A supported ordinary schedule is not a reason to refuse or skip a freshly
confirmed `cancel/now`: it is part of that choice's bound state, and immediate
cancellation still requires the DELETE in the decision table.

Keep **provider cancellation date** distinct from **displayed access-bound date**.
For `period_end`, staff acknowledge provider period end P and effective scheduled
end P, as well as access bound D = min(local period end, provider period end).
P and D can differ. The final provider read must still match P and the confirmed
scheduling state. Verify the mutation response's target id/mode before accepting
its proof; compare its actual period, flag, `cancel_at` and effective end with
the acknowledged values, not just its flag.

Renewal can occur after the last read but before Stripe processes the update.
If the response schedules a later/different date, record
`provider_state_mismatch`, `confirmedTiming: null`, `requestedDecisionMatched:
false`, both dates and `possibleRenewal: true` when the period advanced. Display
**Stripe scheduled a different date: <actual date>. Renewal may have occurred.
Check Stripe.** Do not silently call that the confirmed requested schedule,
repeat the update, switch timing, refund or repair access. If the response lacks
usable dates, use unconfirmed rather than inventing confirmation. An immediate
response proving termination can still confirm `now`, but a changed period is
retained/displayed as a discrepancy with possible renewal, not a promise that
no renewal happened. Later observation acknowledges the actual date separately;
it never retroactively changes the original confirmed date.

### Provider idempotency and invoice collection effects

Stripe's [idempotency documentation](https://docs.stripe.com/api/idempotent_requests)
states that API v1 POST can replay a saved response, including an error, and
that GET/DELETE idempotency keys have no effect. A new explicitly confirmed
POST decision after refusal/uncertainty uses a new event-derived provider key;
this never authorizes automatic key rotation or replay. Immediate DELETE relies
on the local request ledger for handler deduplication. No cached provider
response is promised for it, even though the legacy adapter passes a key today.

The [subscription cancellation reference](https://docs.stripe.com/api/subscriptions/cancel)
says cancellation stops automatic collection of **all finalized invoices for the
customer by default**, not just invoices for this subscription. Include this
warning in the preview/confirmation for either timing: **Cancellation can stop
automatic collection of other finalized invoices for this customer. Review
unpaid invoices separately in Stripe.** Do not retrieve, list or expose unrelated
invoices from other subscriptions/workspaces to illustrate it, resume collection
automatically, or imply invoices are forgiven. Pending invoice items/prorations
can still be billed under Stripe's rules. Nothing here issues a refund or asks
for a final invoice/proration; preserve the immediate port's default semantics.

For `period_end`, also show **Until that date Stripe may still collect an unpaid
invoice.** Place this warning next to provider cancellation date P, not the
earlier access bound D. Scheduling an end is not a request to pause collection
or forgive existing debt. Stripe's [cancellation guide](https://docs.stripe.com/billing/subscriptions/cancel)
distinguishes setting the period-end flag from the actual cancellation at that
period's end; its [automatic invoice advancement documentation](https://docs.stripe.com/invoicing/integration/automatic-advancement-collection)
describes collection/retries on open invoices, and its
[payment retry guide](https://docs.stripe.com/billing/revenue-recovery/smart-retries)
describes retries under the configured policy. The warning expresses a
possibility under existing invoice/retry settings, not a promise that a charge
will occur or that collection stops immediately. The command does not separately
update invoice `auto_advance` or retry settings; normal Stripe cancellation
effects still apply when the subscription actually ends. These provider
references were checked on 2026-12-28.

### When another path cancels first

- A webhook may update the row before preparation or during the call. A usable
  provider answer can independently confirm an end/schedule; local state alone
  cannot. A late staff result never overwrites webhook state.
- `removeMember` calls the same port with `member-removal-<subscriptionId>` and
  then pseudonymizes, also discovering subscriptions during erasure
  (`core/server/usecases/members.ts:124-186`). Erasure marks local subscriptions
  canceled even if the provider call failed. Show a still-running mismatch and
  permit narrowly authorized fresh billing cancellation, without restoring data.
- A qualifying full-refund webhook can request cancellation for the latest
  matching recurring order with invoice/subscription references
  (`stripe-webhook.ts:1136-1163,1661-1679`). Only provider proof suppresses another
  write. Do not alter partial-refund/access rules or request another refund.

## Access behavior, dates and understandable staff text

Access remains governed by `applySubscriptionEvent`,
`updateSubscriptionFromProvider` and `syncGrantToSubscription`, not result events.
Show **the earlier stored/provider period end**, using `paidPeriodEnd`
(`subscription-lifecycle.ts:265-266`), separately from the provider billing date
and actual grant expiry. Store exact instants in confirmation and format them in
**Europe/Warsaw**, naming the zone and UTC offset in Studio/CLI. This matches
customer mail (`core/domain/transactional-email.ts:112-113`); no configurable
workspace time zone is assumed or introduced.

The existing lifecycle behavior stays unchanged:

- Scheduling applies the earlier paid-period bound to an unexpired dated grant.
  For past-due grace access that date may be past, so access **may end immediately
  when the update is applied**. Receipt/consumption alone is not application.
- Cancellation/deletion uses the earlier stored/provider end and earlier
  `ended_at` when supplied (`stripe-webhook.ts:1226-1243`). Without an earlier end,
  access can remain until the stored period end. Lifetime grants stay unchanged,
  missing grants are not created and expired grants are not revived.
- A grant is shared by member/product/mode, not owned by this subscription.
  Cancellation can shorten **or lengthen** other dated access to the same
  product. `syncGrantToSubscription` does not exclude future `startsAt`: an
  **upcoming** unexpired grant can also have its expiry moved, possibly to before
  it starts (`subscription-lifecycle.ts:280-318`; `core/domain/grant.ts:11-40`).
  Do not label upcoming access as currently active or already removed.
- Provider acceptance alone does not apply access. Missing/failed webhook
  handling can delay it, and an older non-deletion update is consumed without
  changing the grant (`stripe-webhook.ts:1220-1224`). Deletion is excluded from
  that guard. Never advance `updatedAt` just to record a staff attempt.

Show three separate facts after an attempt: its latest outcome/reference/time;
the effective confirmed billing decision/date and observation time; and the
actual grant's status, startsAt and expiresAt (or lifetime/absent). Label the
last as **Product access shared with other purchases**, not subscription-owned
access. Show the latest observed provider schedule/discrepancy too; historical
confirmation is not a guarantee of current provider or access state. Refresh
all applicable bound observations before a new confirmation. English and Polish
product copy belongs in dictionaries when implemented; these are English
meaning requirements, not implemented strings.

Always show **Recorded access bound: <D> (Europe/Warsaw, UTC offset)** and the
separate provider cancellation date P where applicable. Use these meanings:

- **Now, active dated access:** "Stop this subscription now. Access may end within
  minutes when Stripe's update is applied. If no earlier end is supplied, it can
  last until <D>. Lifetime access stays. Nothing is refunded."
- **End of paid period, active dated access:** "Stop renewal at <P>. Recorded
  access bound: <D>. If that access date has passed, access may end immediately
  when the update is applied. Lifetime access stays. Nothing is refunded."
- With either dated-access choice: "Other access with an end date to this product
  may end earlier or later. A Stripe message may be received without changing
  access; check the current product access separately."
- **Upcoming:** "Product access has not started yet. Its recorded start is
  <startsAt> and end is <expiresAt>. Applying cancellation can change that end,
  including to before the start. Nothing is refunded." Never promise existing
  access will be removed; show lifetime instead if the upcoming grant has no end.
- **Lifetime:** "Lifetime access stays. This action stops subscription billing,
  not lifetime access. Nothing is refunded."
- **Already expired:** "Access has already ended. This action will not restore
  it. Nothing is refunded."
- **No grant:** "No product access is recorded. This action will not create
  access. Nothing is refunded."

Show the cross-subscription invoice-collection warning above for **every**
access state, not only active access. For `period_end`, also show the warning
that Stripe may still collect an unpaid invoice until provider date P, for every
access state. Format every placeholder date/time with Europe/Warsaw and its
offset. Do not present D or a confirmed schedule as proof of the actual current
grant expiry.

**Unconfirmed:** "Not confirmed, try again. We could not confirm whether Stripe
changed this subscription. Nothing will be retried automatically. Check the
current state before deciding again." While a missing result is younger than
two minutes, show **Another attempt is in progress** instead of admitting a new
request. Retry opens preview; recording an observed end is an explicit no-write
POST with its own opaque reference. Noninteractive CLI output separates billing
proof, scheduling discrepancies and actual access.

## What the record retains after member erasure

Member erasure pseudonymizes the existing row and closes subscriptions; it does
not delete general `member_events` (`adapters/db/repositories.ts:2908-3290`).
Email-subject redaction is not arbitrary JSON redaction. The member-event foreign
key restricts physical member deletion; workspace deletion cascades events.
Request/result payloads, actor id, timing and key survive this erasure path.
They must not copy erased buyer identity or depend on the actor still existing.
No automatic actor redaction or retention purge is implied. Document this
retention, enforce the narrow sanitized history and general-export/telemetry
exclusions above, and do not call it an independent permanent compliance archive.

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

## Evidence required before product implementation

Existing tests support the premises, not completion of #890. Implementation
starts with failing tests and barrier-controlled concurrency, without sleeps:

- A real PostgreSQL webhook transaction holds the subscription, staff acquire
  member `FOR NO KEY UPDATE` and wait for it, then the webhook inserts its actual
  `subscription-change` event. Both transactions, including staff result append,
  complete without the member-FK deadlock. Also cover erasure ordering and two
  subscriptions of one member; the guard/revision must not bleed across them.
- Request commits before provider work; no provider call occurs under any lock;
  timeout/no-SDK-retry options are enforced. Test missing-result age **119.999 s**
  and **exactly 120 s**, explicit uncertainty, delayed results, admission after a
  slow preview/lock wait, and an aged handler not starting another mutation.
- Assert provider **read and write counts separately**: duplicate success with
  provider unavailable, duplicate after webhook/source changes, pending/aged
  duplicate, changed immutable input, concurrent same-key arrivals, stale
  confirmation, valid mutation, already-settled observation and preview GET.
- Bind target/workspace/mode/kind/timing/source and exact decision revision;
  reject a period-end preview used for now or another subscription. Test
  schedule-confirm-resume ABA with unchanged local row/grant/provider fields,
  and late older results advancing revision despite timestamp-first history.
- Two different keys use the same preview: once the first request commits without
  a result, the second is both stale and within the guard. Assert **in progress**
  before 120 seconds, then `state_changed` for that stale preview at 120 seconds;
  a fresh preview at that boundary can proceed. Same-key resolution still wins
  before either guard or freshness, with zero provider reads/writes.
- Existing ordinary end-of-period schedule, freshly confirmed explicit
  `cancel/now`: assert **one provider read and one immediate DELETE**, never
  `already_scheduled` instead. For the same scheduled state, `cancel/period_end`
  and linked `observe` each use one read and zero mutations. Cover both presence
  and absence of a prior attempt for cancellation.
- Terminal unconfirmed followed by read-only preview and explicit observation
  POST creates a new linked pair, never replaces the old result, never writes
  to Stripe and never attributes the old cancellation to staff. Test precedence
  of binding/revision conflicts versus independently observed termination.
- Ended with no prior attempt is informational and prints no write command;
  `observe` without a valid prior link refuses. With a valid prior attempt,
  explicit observation GET returns `expected.kind: observe` and timing null
  for both ended and still-active ordinarily scheduled objects. Reconcile a
  changed date after `provider_state_mismatch` by binding the new preview date,
  preserving the old mismatch and performing zero provider mutations. If the
  subscription resumes before observation POST, return `state_changed`, never
  automatically switch to cancellation.
- Check ownership before disclosure/mutation: non-Stripe/missing ids, wrong
  object/mode/metadata, adopted no-metadata bindings, erased members, shared
  customers, foreign subscription/order evidence, ambiguous ownership, source
  kind/id changes with equal digest, key rotation and organization-link changes.
- Cover all eligible/excluded statuses, custom/attached/unknown schedules, exact
  actual cancellation date, renewal between final read and write, mismatched or
  incomplete response, and possible-renewal display without automatic repair.
- Cover only-confirmed supersession and both timing orders, local canceled and
  all three legacy settled-error categories (including matching message text)
  versus usable provider-object proof, member resume, webhook/removal/refund
  winning first, legacy shared-port callers, POST key changes versus DELETE
  ledger behavior, own rate limits, capability separation and workspace isolation.
- Check opaque reference/no key leakage, explicit timeline/export exclusions and
  null telemetry, exact bigint sequence priority, retained erasure evidence,
  earlier access bound versus provider date, Europe/Warsaw/offset, separate
  attempt/decision/grant display, past-due consumed-but-not-applied update,
  shared-product access, upcoming/lifetime/expired/absent grant copy and invoice
  warnings for every state, including possible unpaid-invoice collection until
  provider date P for `period_end`, in both languages without changing access
  computation.

The optional worker additionally needs deadline/attempt-limit, alert commit,
slot release and stale-lease tests. New PostgreSQL files must be listed in
`postgres-test-files.json`; use-case edits require `pnpm run permissions:check`.
The event-backed first form is implemented; the optional dispatcher remains future work.

## Implementation alignment and guard evidence

The reviewed design now specifies target-bound confirmations, explicit linked
observation, scheduling/period guards and sanitized history. These are no longer
implementation deviations. Earlier implementation-specific alternatives were
removed: the full-history hash is replaced by exact request/result sequence
revisions; deterministic public hashes by stored random UUID references; implicit
observation by the discriminated `observe` action; two pre/post-admission reads
by one admitted POST read; and mutation-404 verification reads by an unconfirmed
result followed only by a new explicit observation. The common Stripe port's
legacy no-timing branch is unchanged.

One ambiguous case is deliberately fail-closed: a `cancel/period_end` preview
without a schedule followed by a matching-date external schedule returns
`state_changed`, zero writes, rather than `already_scheduled`. This applies the
final-read scheduling-state binding consistently. A fresh explicit observation
can then record the schedule; no hidden refresh or mutation is performed.

The guard/test index below is the single record of these alignment decisions.
The named regressions exercise the observable behavior, including admission and
execution races. This is a behavior index, not a claim that removing every
individual check fails a test: some checks overlap as defense in depth.

| Guard or changed behavior | Reason | Regression test |
| --- | --- | --- |
| Scheduled `cancel/now` still performs one read and one DELETE, with or without a prior link | A schedule is not an immediate end | `core/server/usecases/subscription-cancellation.test.ts:308` (executes explicit now on an ordinary schedule) |
| Identity, young guard, then revision freshness; no provider work before admission | Preserve local replay and deterministic in-progress precedence | `core/server/usecases/subscription-cancellation.test.ts:320` (gives identity, active guard); `core/server/usecases/subscription-cancellation.test.ts:367` (resolves a concurrent same-key) |
| Explicit linked observation, no timing and no mutation conversion | Observation must not express cancellation intent | `core/server/usecases/subscription-cancellation.test.ts:333` (only offers linked observation) |
| Informational ended targets have no write command | Avoid an unsubmitable standalone observation | `apps/cli/src/subscription-cancellation-commands.test.ts:27` (prints only information for an ended target) |
| New observation acknowledges an actual changed schedule after mismatch | Never rewrite the old requested-date result | `core/server/usecases/subscription-cancellation.test.ts:346` (records a changed actual schedule) |
| Unexpected same-date external schedule stops | Resolve the design table ambiguity without a write | `core/server/usecases/subscription-cancellation.test.ts:119` (provider-confirmed ending or schedule after preview) |
| Admission clock after locks; exact bigint revision | Preview/lock wait is not operation age; revisions cannot round | `adapters/db/subscription-cancellations.integration.test.ts:227` (records requestedAt only after a real PostgreSQL); `adapters/db/subscription-cancellations.integration.test.ts:219` (reads exact request and result sequences) |
| `--prior-attempt` matches preview and POST | Keep CLI and API decision identity identical | `apps/cli/src/subscription-cancellation-commands.test.ts:33` (carries --prior-attempt through observation preview) |
| Invoice warning uses provider P for every access state; statuses/flags/modes localized | Access bound D is not the billing date; known codes are translated | `core/contract/subscription-cancellation-presentation.test.ts:17` (warns about collection until provider date); `core/contract/subscription-cancellation-presentation.test.ts:8` (localizes known provider/local statuses) |
| Source switch revision survives an equal credential digest | Reusing a key does not erase an observed source switch | `adapters/crypto/subscription-cancellation-credentials.test.ts:38` (changes the source revision on a switch) |
| Missing mutation response remains unconfirmed with no verification GET | Respect the one-read contract; error text is not provider proof | `core/server/usecases/subscription-cancellation.test.ts:127` (keeps 404, already-canceled adapter claims); `core/server/usecases/subscription-cancellation.test.ts:132` (does not verify a mutation 404) |
| Existing removal/refund semantics remain immediate | Staff proof rules must not reinterpret legacy callers | `core/server/usecases/members.test.ts:577` (cancels Stripe subscriptions before pseudonymization); `core/server/usecases/stripe-webhook.test.ts:2933` (cancels Stripe before locally canceling a refunded); `adapters/payment/stripe-cancellation.test.ts:65` (preserves legacy immediate DELETE); `adapters/payment/stripe-cancellation.test.ts:73` (keeps the legacy client retry policy) |
| Observation retry stays observation in Studio | A resumed observation must not silently select cancellation | `apps/web/src/features/home/members/SubscriptionCancellation.test.tsx:85` (retains observation kind on retry) |
| Member exports do not query or disclose cancellation audit payloads | The dedicated staff history must not widen member disclosure | `core/server/usecases/member-data-export.test.ts:186` (does not query or disclose staff cancellation) |
| Revision covers retained earlier member/provider bindings | Scope is the local subscription, not its current binding | `adapters/db/subscription-cancellations.integration.test.ts:207` (includes retained events from an earlier member/provider binding) |
| Final-read period and custom-schedule binding | Stop a provider write after a changed billing decision | `core/server/usecases/subscription-cancellation.test.ts:385` (rejects period and custom schedule changes) |
| Local state observed during provider read | A later matching snapshot must not erase a known change | `core/server/usecases/subscription-cancellation.test.ts:392` (stops on a local change observed) |
| Fresh authorization under locks and immediately before write; full session context | Capability overrides cannot restore a revoked role or discard impersonation | `core/server/usecases/subscription-cancellation.test.ts:162` (rechecks authorization under the row locks); `core/server/usecases/subscription-cancellation.test.ts:402` (rechecks authorization at); `core/server/usecases/subscription-cancellation.test.ts:411` (preserves the full context under admission) |
| Immutable same-key content and prior-link validity under locks | Concurrent insertion or an invented prior reference must not admit another action | `core/server/usecases/subscription-cancellation.test.ts:458` (compares immutable concurrent); `core/server/usecases/subscription-cancellation.test.ts:469` (validates the prior attempt inside admission) |
| Supersession before provider I/O | A later stronger proof stops an earlier request | `core/server/usecases/subscription-cancellation.test.ts:475` (a later confirmed attempt supersedes) |
| Database time for preview, replay, history and attempt age | Process clock skew must not disagree with admission | `core/server/usecases/subscription-cancellation.test.ts:438` (uses database time despite process time) |
| Accepted period and actual dates have distinct labels | A billing period end is not cancellation or local access evidence | `core/contract/subscription-cancellation-presentation.test.ts:29` (keeps actual cancellation, provider period and accepted period distinct) |
| Period-end mutation returning ended state is observation only | Do not attribute independent termination to a scheduling decision | `core/server/usecases/subscription-cancellation.test.ts:433` (does not attribute an independently ended) |
| Reject unsupported submitted states before events or provider reads | A forged preview cannot become an admitted request | `core/server/usecases/subscription-cancellation.test.ts:453` (rejects forged confirmation at admission) |
| Studio distinguishes in-progress and known denials from transport uncertainty | A non-admitted request is not a lost provider result | `apps/web/src/features/home/members/SubscriptionCancellation.test.tsx:135` (distinguishes known admission denial) |
