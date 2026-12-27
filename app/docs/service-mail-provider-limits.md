# Service-mail provider limits: verified failure and implementation boundary

Status: investigation and proposed design for [#925](https://github.com/coderoadpl/togethercommunity-app/issues/925).
No service-mail retry policy is changed here. The implementation is stopped at
its requested schema-design boundary; the issue remains open. Marketing's
best-effort quota decision in [Data atomicity](data-atomicity.md) is independent.

## Reproduction on the base

Base commit: `a84880c0bcabe99596e4d2ea8284e4bda135251e`.
`adapters/db/email-provider-quota.integration.test.ts` uses the real transactional
SES adapter and layered sender with an injected provider that refuses every
request with `Throttling: Daily message quota exceeded.` for one hour, then
accepts. It advances a fake clock in one-minute steps through minute 61. The same
test runs with PostgreSQL and the in-memory outbox, using the default five-attempt
limit and 1-second backoff base. No external message is sent.

The delivery expectation fails on both repositories: only five provider calls
occur and no message is accepted after the provider recovers. The committed test
records this existing limitation, rather than claiming the issue has been fixed.
The scheduled worker is run once per minute, so the 1, 2, 4 and 8-second waits
become approximately one-minute waits in that scenario.

`claimBatch` also claims `failed` rows, but only below the calling worker's
attempt limit and when `nextAttemptAt` is due. There is no separate runtime or
operator operation that restores a terminal transactional row. Stale-lease
recovery increments the attempt number and chooses `queued` or `failed` using
the cap; it does not restore a terminal failure. A duplicate enqueue preserves
the existing row rather than resetting it. The in-memory implementation does
not implement the database's due-time filtering or lease recovery; the shared
reproduction deliberately exercises only their common once-per-minute path.

## Information at each transport boundary today

`EmailPort.send` returns `AppError`; `TransactionalEmailSender.send` returns
`AppError` too. The layered sender adds the selected transport to error details
and nests the adapter details under `cause`. `dispatchEmailBatch` reads only the
transport from those details and sends the error's text and application code to
`markFailed`. No typed send outcome reaches that method.

| Transport | Information lost before dispatch | Current treatment |
|---|---|---|
| Tenant SES | The exception name, HTTP status, fault, socket code and daily/rate distinction become an `internal` error string. Missing configuration is repaired, then returned as `integration_unavailable`; a missing response message ID becomes `internal`. | All failures consume the same attempt limit. |
| Platform SES | The same SES adapter is used, without tenant configuration recovery. | The same bounded retry, including auth-bearing rows in the durable outbox. |
| Tenant SMTP | Nodemailer's `responseCode`, command and socket code become an `integration_unavailable` error string. | A temporary 4xx rejection is indistinguishable from a timeout after DATA. |
| Tenant Resend | HTTP status and parsed response fields become `integration_unavailable` text. Fetch exception codes and their nested causes are also reduced to text. | A rate limit is indistinguishable from a transport result that might have been accepted. |
| Sink | Successful sends return a generated message ID; there is no provider refusal. A thrown logging callback is an infrastructure exception. | Success is settled normally; thrown infrastructure failures reach the dispatcher error seam. |

Health checks use their existing diagnostic classification, which is not the
classification of a send. The SES SDK's transactional client also keeps its
current default SDK retries. A future dispatch policy must disable opaque
send retries before claiming a tighter bound on duplicate submissions.

## Why the existing fields are not a safe independent retry budget

`attempts` currently serves three purposes: the bounded retry counter, the
identity component of claim/render/failure events, and the compare-and-set fence
for a late `markFailed`. Recovery raises it even when processes have different
caps. `2147483647` is reserved for member-erasure cancellation; the largest
supported configured cap is `2147483646`.

Resetting or retaining the number after a safe refusal would reuse event IDs
and allow a late worker's failure to match a later claim. Counting every safe
refusal preserves that fence, but consumes the only bounded counter available
for later ambiguous failures. Simply increasing the global cap extends the
ambiguous retry path as well, increasing duplicate risk. Ignoring the cap for
all `queued` or `failed` rows can revive terminal or erased work, and changing
only the claim query disagrees with stale recovery and `hasPendingForTenant`.

Reusing `lastError` as serialized policy state would turn diagnostic text into
a versioned state machine that older adapters overwrite. Reusing an application
error code as that state would mix transport acceptance evidence with the HTTP
and CLI error taxonomy. Deriving policy from all past lifecycle events is
possible in principle, but would add historical-query coupling to the claim
hot path and still would not hide deferred work from an old worker. These are
not selected as substitutes for explicit state.

Most importantly, an old process unconditionally applies its old cap to every
`queued` or `failed` row. A new process's deferral at a lower attempt count can
therefore be claimed by an old process when due and become terminal after its
remaining few attempts. Raising the count above that cap hides it from old
workers, but jumps over real attempt identities, may disagree with a different
configured cap, and cannot increment indefinitely below the erasure sentinel.
The implementation therefore needs explicit policy state and a compatibility
protocol, not a reset or sentinel trick. No migration or runtime change is
included without the separate schema decision requested by the task.

## Proposed follow-up design, not implemented

Preserve `attempts` as the monotonic attempt identity. Add a separate persisted
bounded-failure count and an explicit provider-deferral state, including its
next due time. A `deferred` status requires updating the existing database
status constraint. A typed `EmailSendFailure` through the two send ports should
carry `retry_later` with a reason, `rejected`, or `ambiguous`, alongside the
existing application error and transport. Health checks and API-process redacted
auth delivery retain their existing contract and policy.

Reuse `classifySesSendError` at the SES send boundary, mapping its throttled and
known transient outcomes to safe deferral. Keep provider-specific parsing in
adapters, never message-text matching in the dispatch use case. SMTP should
classify explicit 4xx responses and proven pre-send connection failures as safe;
a timeout or disconnect after submission stays ambiguous. Resend should treat
429 as safe deferral, documented named rejection-before-acceptance 5xx as safe
only with that evidence, other 4xx as definite rejection, and unknown/gateway
5xx or missing message IDs as ambiguous. A 5xx alone does not prove that the
provider did not accept a message.

The proposed policy is:

| Transport and evidence | Proposed wait | Proposed terminal limit |
|---|---|---|
| Tenant or platform SES daily quota | One hour | Message age deadline, not the attempt cap |
| Tenant or platform SES rate limit, known SES service 5xx, proven pre-send connection failure | At least one minute, exponential backoff capped at 15 minutes by default | Message age deadline |
| SMTP explicit temporary 4xx or proven pre-send connection refusal | At least one minute, exponential backoff capped at 15 minutes by default | Message age deadline |
| Resend 429 or proven pre-send connection refusal | At least one minute, exponential backoff capped at 15 minutes by default | Message age deadline |
| Any definite provider rejection, invalid message or invalid credentials | None | First definite rejection |
| Any timeout after submission, lost connection, unknown/gateway 5xx or missing message ID | Existing bounded backoff only, never the extended deferral schedule | No more submissions than the configured old attempt cap; safe deferrals do not enlarge this budget |
| Sink | None | No provider retry policy |

A proposed general service-mail age deadline is 24 hours from creation: a
short provider outage should not discard an order notice, but sending it days
later is not selected. Auth-bearing durable rows need a shorter deadline with
usable link lifetime remaining: magic-link tokens and password-reset tokens
expire after one hour (`core/domain/identity.ts`,
`adapters/auth/create-auth.ts`), so stop at 55 minutes rather than delivering an
expired link. The mixed purchase-and-sign-in message needs that same treatment
unless a separate product decision permits removing or renewing its link.
Marketing consent confirmation tokens live for 24 hours
(`core/server/usecases/marketing-email.ts`,
`core/server/usecases/marketing-signup-forms.ts`); a 23-hour deadline leaves one
hour to act. Verification expiry must be made explicit before choosing its
retry deadline; the auth composition does not configure it. Caller-supplied
M2M links have no known lifetime; the system must not invent one by inspecting
rendered HTML. Account e-mail-change links have a 30-minute lifetime but are
sent by the API auth path, not this worker; their delivery remains out of scope.

Keep `EMAIL_DISPATCH_ATTEMPTS_CAP` as the bounded ambiguous-failure limit.
Keep `EMAIL_DISPATCH_BACKOFF_BASE_MS` and `EMAIL_DISPATCH_BACKOFF_CAP_MS` as
working controls for bounded backoff and for the non-quota deferral backoff,
subject to the documented minimum safe wait. Daily-quota deferral remains one
hour. Document this only when implemented; `.env.example` retains its existing
meaning in this investigation.

Claim due work fairly across workspace IDs before filling the global batch,
including the platform/null scope. Within each scope order by due time,
creation time and ID. Deferring a refusal must not sleep within the batch or
stop work for other scopes. Tests must include a refusing workspace with more
due rows than the entire batch and a healthy workspace, including a batch size
of one. The present global due-time ordering alone does not provide that
fairness guarantee.

## Mixed-version rollout requirement

An old binary does not recognize a new `deferred` status in its claim predicate,
so it must skip a deferred row, even when due. It cannot reset or send that row.
New workers alone claim it under `FOR UPDATE SKIP LOCKED`, atomically changing
it to `sending`. Monotonic attempt identities continue to fence late failure
writes. Do not retry an abandoned submission with an unconfirmed acceptance
more often than the old bounded policy; the stronger conservative option is
to fail it without a resend. This protocol requires the schema/status change
before new writers, along with compatibility tests using the old SQL against
newly deferred rows. An old binary may still claim ordinary queued rows during
the rollout and apply its old retry policy; avoiding that residual loss needs
draining old dispatch workers before activating the policy, or a separately
reviewed compatibility writer. This investigation changes neither the rollout
nor running processes, so it adds no duplicate sends.

The schema follow-up must cover all these transitions with the same PostgreSQL
and in-memory tests, including member erasure, final expiry before a provider
call, stable event identities, stale leases, configured caps, fair batches and
old/new workers. That follow-up, not this document, would fix #925.
