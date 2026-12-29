# E-mail deliverability

Together records transport acceptance for every successful transactional send. Later provider
feedback depends on the selected transport.

## Redacted platform auth sends

Magic links, password-reset links and verification links always use the platform transport. When
the recipient is already a member of the tenant that initiated the request, the tenant send log
stores a projection before sending and settles it after the transport responds. The durable row
stores the normalized recipient, auth-message kind and delivery metadata, plus the ownership
timestamp and tenant member resolved from the auth user, if available. It never assigns a
contact owner. Erasure can set `redacted_at`. The row never contains the rendered subject, template variables, body, URL or bearer value. Its lifecycle events follow the same
redaction rule, and member and contact histories resolve the localized kind label at read time.

The platform transport has no tenant-bound feedback configuration set, so these rows
normally remain at `sent`. If verified feedback for the provider message id enters a tenant's
existing inbox, the normal transactional correlation path can advance the row to delivered,
bounced or complained. Two-factor authentication uses authenticator and backup codes,
not mailed codes; a future mailed-code flow must add its own redacted auth-message kind before it
can send.

Redaction rules out storing the rendered message, so the outbox worker can never re-render a
redacted row and never claims one. Delivery runs in the API process instead, with a bounded retry
of three attempts, rather than the durable outbox's provider-aware retry policy — a row left `queued` by a
process restart is not resent, and the member has to request a new link. A failed attempt stores
the transport error code, never its message, so the log stays diagnosable without leaking message
content. These sends are also never charged to the tenant's lifetime platform starter pool:
capping them would lock a space out of sign-in once the pool ran out.

Delivery is started after the request is answered, so the response time and status of a
magic-link, reset or verification request are the same whether or not the address belongs to a
member of the requesting space.

Only a request whose host resolves to a tenant *and* whose recipient is already a member of that
tenant produces a send-log row. Sign-in mail requested through the platform host, or through a
host that does not resolve to a tenant, keeps the earlier behaviour: it travels through the shared
outbox with no tenant attached and appears in no tenant send log. Addresses that are not members
are handled the same way on purpose — recording them would turn the send log into a membership
oracle.

| Transport | Feedback available to Together | Operational meaning |
|---|---|---|
| Tenant SES | Delivery, permanent and transient bounce, and complaint events through the non-engagement transactional configuration set and signed SNS webhook | Reputation reports and automated reactions reflect the SES event stream without open pixels or click redirects. |
| Tenant SMTP | Relay acceptance only | SMTP supplies no asynchronous delivery, bounce, or complaint feed. Reputation numbers under-report failures. |
| Tenant Resend | API acceptance and the returned message id only | Together does not consume Resend webhooks, so bounce and complaint handling stays in the Resend dashboard. |
| Platform pool | Pool-level acceptance and only the feedback exposed by the platform transport | Results describe the shared fallback pool rather than a tenant-owned sender identity. |

Permanent bounces and complaints received from tenant SES create a tenant suppression keyed by the
feedback recipient’s address HMAC. This protects later marketing sends but does not silently block
transactional messages such as password resets or invoices. When feedback does not name a bounced
or complaining recipient and the destination list does not contain exactly one address, Together
creates no suppression for it.

### Suppression lists

Studio and `GET /api/m2m/marketing/suppressions` list active and lifted
suppressions. For addresses processed by member erasure, they return `null` for
both `email` and `meta`. The reason, dates and workspace-scoped HMAC remain.
References on manual blocks are cleared because the stored reason does not
identify whether staff supplied the reference. Active rows continue to block by HMAC.

Global unsubscribe links issued before erasure still work; any new suppression
for the erased address is stored by HMAC, without an email address or metadata.
If a suppression was stored without those details, later writes for the same
workspace and HMAC do not restore them, even if the earlier block was lifted.
SES complaints and permanent bounces can block an erased address, including
when a later recipient uses it. They use the feedback recipient's HMAC and store
neither the address nor raw metadata in the suppression. If an erasure block
is active, the feedback block replaces it and the old row remains as lifted
erasure evidence. Staff can lift a permanent bounce block; complaint blocks
remain permanent. Lifting a replacement bounce block unblocks the address and does
not reactivate the lifted erasure block; transactional M2M mail to an address with a
recorded member erasure follows
[the relationship rule](member-erasure.md#transactional-m2m-after-erasure). The cleanup runs as part of a member erasure; see
[Member erasure](member-erasure.md), which also describes the operator backfill for completed erasures.

Reputation dashboards and automatic campaign pausing are meaningful only for tenant SES traffic with
a working configuration-set event destination. SMTP and Resend operators must monitor reputation and
failed delivery through their provider.

Transactional sends pick the first configured transport in the order tenant SES, tenant SMTP, tenant
Resend, platform pool. The panel tests each transport with the same diagnostic and delivers a test
message to the signed-in creator's address.

Transport selection reads the `email_transport` source, all nine credential keys and
workspace sender settings in one database statement. Without a source row it reads
only workspace credentials, preserving local readiness and secret-listing behaviour.
An organization source reads only that organization's credentials, including its SES
access key, secret key and region: missing or unreadable values never fall back to
dormant workspace rows, and a suspended organization yields no credentials at all. An
organization source with no usable transport fails with `integration_not_configured`,
never using the ordinary platform pool. Forced platform authentication mail and smoke
sinks retain their priority. The masked secret list remains a private workspace
inventory, not shared credentials.

### Organization e-mail source

`email_transport` inheritance currently activates organization AWS SES only;
shared organization SMTP and Resend activation remains disabled pending its own
rollout and is withheld whenever a workspace inherits `email_transport`. An
organization owner with a verified e-mail address switches a linked workspace
with `org workspace email-source set`, and a direct workspace owner takes it
back with `tenant email-source set` (see
[CLI](cli.md#e-mail-source-of-a-linked-workspace)). Each switch writes a
`config_source.changed` audit event, with group `email_transport`, to both the
organization and the workspace log, and is refused with
`email_delivery_in_progress` while a marketing campaign is running or a
marketing outbox row is pending, dispatching or retrying.

The sender stays per workspace. Each workspace keeps its own `fromName`
(trimmed, 1 to 120 characters, no CR/LF, control characters, `<`, `>` or `@`),
`fromAddress`, reply-to address and SES identity in its sender settings, and a
switch to the organization is refused until the sender settings are valid and
the organization has complete AWS SES credentials (`ses.accessKeyId`,
`ses.secretAccessKey`, `ses.region`) this workspace can use. Inherited SES
enforces four checks on every switch, sender write and runtime read, so a
workspace cannot send as a sender it does not own through the shared AWS
account:

- the sender address must be the SES identity itself (an e-mail identity) or lie in
  the identity domain or one of its subdomains;
- both the SES identity domain and the sender address domain must match or be a
  subdomain of a verified custom domain owned by this workspace in
  `tenant_domains`;
- neither the SES identity nor the sender address domain may overlap the claimed
  SES identity or sender address domain of any sibling workspace in the same
  organization that inherits `email_transport` (whether already verified or
  still pending);
- the SES path sends only after the identity is verified, with DKIM, through the
  credentials in force.

When a check fails or the organization is suspended, the organization SES
credentials are reported as unusable for that workspace (`ses_not_configured`),
organization SMTP and Resend stay disabled, and transactional mail fails closed
without falling back to dormant workspace credentials or the platform pool.
Workspace sources keep the earlier transport-selection behaviour; in every
workspace, marketing outbox dispatch compares each queued row's enqueued sender
address (`payload.from.address`) against the workspace's current SES
`fromAddress` (ignoring case and surrounding whitespace) and marks drifted rows
`failed` (`Sender address changed after enqueue`) rather than sending them.

SES state that belongs to an AWS account (identity verification, configuration set,
notification topic and subscription, webhook verification, sending quota, sandbox
state, tracking and broadcasts) is reset on every switch in the same transaction that
changes the source. The platform then re-checks the identity with the new credentials,
so a sender already verified in the organization account keeps transactional sending,
and SES onboarding recreates the per-workspace configuration set and topic, whose
names are derived from the workspace id and never shared. While a workspace inherits
the transport, changing protected sender or resource fields (`fromAddress`,
`identity`, `configurationSet`, `snsTopicArn`) and running AWS control-plane
mutating or simulator operations require `organization:config-source:write`
through `authorizeOrganization` (active organization, verified organization
owner, no impersonation, no machine key). Every production write that persists
inherited sender or verification state guards the update in the transaction with
the CAS SES state fingerprint (`upsertIfSesStateMatches`), and protected-field
updates in `POST /api/marketing/ses-settings` also re-check active organization
status and organization ownership under the organization-then-workspace row lock.
Sender settings accept only
workspace-owned resource names, the SES identity list shows only identities
overlapping the workspace's own, stored provider check and repair errors are
sanitized before persistence, deleting any organization `ses.*` secret is refused
while a linked workspace inherits `email_transport`, and rotating an organization
SES secret clears inherited verification until the scheduled or manual re-check
completes.

## Marketing message bodies and replies

Campaigns have an optional plaintext editor field (`bodyText`). Leaving it unset generates text
from parsed HTML, preserving paragraph and list boundaries, decoded entities, and link
URLs. Both authored and generated text receive the legal name, postal address, consent wording,
and absolute unsubscribe URL. The same renderer serves broadcasts, M2M sends and test-to-self.
SES receives a UTF-8 `multipart/alternative` message with plaintext and HTML parts.

Reply-To resolves from the message/campaign override, then tenant SES settings, then the sender
address. It is a single validated mailbox; CR/LF and caller attempts to replace mandatory marketing
headers are rejected or excluded. The tenant setting also reaches every transactional SES message,
including consent confirmations. A transactional message may explicitly override Reply-To.

## Durable dispatch and feedback

### Transactional provider failures

Transactional adapters return typed send evidence through the ports. A safe
refusal waits in `queued` while the message remains eligible; a final age or
ambiguous-attempt limit still ends it. Studio can show waiting without new
product text. Each applied failed attempt of a workspace row has its history
event. A platform row without a workspace has no workspace event: an ended send
is visible in its failed `email_outbox` projection, aggregate scheduler-run totals
and the terminal log containing only row ID and error code, not recipient text.
Daily quota waits one hour. Other safe refusals and blocked configuration
use exponential waits from one minute to 15 minutes; configuration is resolved
again on each send. Only the first block of a workspace row and its terminal
failure are logged, not every blocked attempt. All failure logs contain only
the row ID and error code, never `to=` or raw provider text, even before a row
is redacted. Scheduler error lists and failed-run telemetry also retain codes
only; returned errors and infrastructure rejections still reach their existing
caller seam. Before rethrowing, the dispatcher logs the failed operation and an
allow-listed infrastructure diagnostic found through the `serializeErrorChain`
cause-chain helper; unknown messages become a generic diagnostic, never raw
personal/provider text. Scheduler start/finalize failures use `run-start` and
`run-finalize`; initial render failures use `render`, not `claim`. This also
leaves evidence when an opportunistic coalesced run swallows the rejection.
Missing SES configuration
still requests the existing repair. Refusal by the lifetime platform starter
pool is also a clean `blocked` admission result: no provider was called. It
waits by message age while an operator configures a workspace-owned transport;
the pool allowance and its accounting do not reset or change.

| Transport | Safe refusal (`retry_later`) | Repairable (`blocked`) | Definite rejection | Ambiguous result |
|---|---|---|---|---|
| Tenant and platform SES | Throttling, daily quota, proven pre-send connection failure | Credentials, `RequestExpired` clock skew, paused account, missing configuration or MAIL FROM identity | `MessageRejected`, invalid message | Every HTTP 5xx, timeout, lost connection, missing message ID |
| SMTP | Explicit SMTP 4xx; documented daily quota (including Gmail 550 5.4.5 and customer relay 550 5.7.1); proven pre-send connection failure | Authentication required (530), invalid credentials including 535 | Other permanent SMTP message rejection | Timeout or disconnect without an explicit rejection |
| Resend | HTTP 429, named quota or concurrency refusal, proven pre-send connection failure | Missing, invalid or restricted credentials | Other definite client refusal | HTTP 408 and every HTTP 5xx, lost connection, timeout, invalid success response |
| Sink | None | None | None | A thrown infrastructure failure follows normal lease recovery |

SES HTTP 408, including an empty error body, and named `TimeoutError`,
`RequestTimeout`, `RequestTimeoutException` or `AbortError` remain ambiguous even
when a 4xx response is labeled a client fault. Installed SDK throttling names and
its explicit throttling trait are clean account refusals, while `RequestInTheFuture`
and `RequestTimeTooSkewed` are repairable account clock failures. A generic retryable
trait or clock-correction marker alone does not prove non-acceptance and remains
ambiguous unless stronger named rejection/block evidence applies. The table-driven
adapter test covers the installed SES model, retry lists, signing/network failures
and status fallbacks. Marketing's classifier remains unchanged.

SMTP 5xx replies are protocol rejections, not HTTP server errors. Only worker
SES sends disable SDK retries; API-process redacted auth mail keeps its current
behaviour. SMTP 454 at `STARTTLS` is account-scoped, not recipient-scoped. SES
HTTP 429 daily-quota evidence keeps its one-hour wait instead of being replaced
by generic rate backoff. Marketing keeps its separate classification and retry
policy below.

Before every send, including the first, the worker enforces a useful age limit:
24 hours from creation in general, 23 hours for consent confirmations, and
55 minutes from token issue for link-only sign-in/reset/verification mail.
Enrollment records the token-issue timestamp before requesting the token;
older payloads use the outbox creation time. A purchase confirmation carrying a
sign-in link remains useful for 24 hours: after 55 minutes it omits the expired
button and validity promise and reuses the existing localized sign-in-page text.
It remains one message, with no regenerated token or additional delivery. The
layered sender checks the worker's deadline again synchronously immediately
before the provider call, after awaited transport selection and pool admission.
If selection or reservation crossed the deadline, it returns a clean expiry
rejection without provider submission; an acquired pool reservation is settled
as unsuccessful and released.

`attempts` is never reset or reused: applied failed attempts and recovered
leases increment it, while finalizing an already-exhausted queued row retains
its current count. This preserves lifecycle IDs and late-failure fencing.
Migration `0218_email_outbox_clean_attempt` adds one nullable integer,
`clean_through_attempt`, without a default, backfill, index or status change.
A row with previous attempts is clean only when that value equals `attempts`;
NULL, a lower value or any other mismatch is ambiguous. Zero attempts retain
the existing clean initial state. A claim clears the proof before submission;
only its matching settlement can record the new proven-clean attempt number.
An ambiguous outcome or expired lease never gains a clean proof. If an old
worker claims a clean row, accepts the message and dies, its lease recovery
increments `attempts` without changing the new column: the mismatch prevents
new workers from mistaking that acceptance for another clean refusal.

From the first ambiguity, `EMAIL_DISPATCH_ATTEMPTS_CAP` (default five) limits
**total** attempts, including later safe refusals. Ambiguous waits retain the
configured `EMAIL_DISPATCH_BACKOFF_BASE_MS` and `EMAIL_DISPATCH_BACKOFF_CAP_MS`.
Without ambiguity, safe refusals and blocked configuration are limited by age
only. Definite rejection and age expiry fail immediately; terminal rows use a
far-future due time so an old worker cannot revive an early terminal failure.
Pending lookups exclude those ended rows even below the attempt cap; they do
not reduce a workspace's marketing campaign budget. Claims also finalize
uncertain queued rows already at or above the current cap, even before their
next due time, with a normal `failed` history entry for workspace rows and no
provider call or attempt increment. This sweep is bounded by the claim limit and uses row locks
with `SKIP LOCKED`. Lease recovery also selects at most the claim limit with
`SKIP LOCKED`; every recovered row already at the cap is finalized in that same
transaction, ahead of unrelated queued cap work. Unselected stale leases stay
`sending` until a later recovery, not spuriously `queued` under the lower cap.
The dispatcher continues within its remaining batch after cap-only progress.
The member-erasure attempt marker is never dispatchable.

The worker claims one row at a time. Typed clean-refusal evidence distinguishes
`account` from `message` scope. Only an account-scoped refusal can group other
waiting work. SMTP `MAIL FROM` and authentication-stage 4xx responses are
account-scoped, including nodemailer commands such as `AUTH PLAIN`, `AUTH LOGIN`
and `AUTH XOAUTH2`, as well as `STARTTLS`. SMTP `RCPT TO` and `DATA` refusals are message-scoped unless a
documented account quota is present; a bad recipient cannot defer another
buyer or consent confirmation. SES account throttles and credential failures
are account-scoped, but potentially recipient-constrained access denials are
message-scoped. An unlisted SES 403 remains repairable `blocked`, even when the
SDK labels it a client fault: permission may be repaired and a client fault alone
is not proof of permanently invalid message content. Its conservative message
scope avoids deferring unrelated sends. Known message rejections and other
client-validation responses retain their existing final classification. SES
`RequestExpired` (HTTP 400 clock skew) instead waits as account-scoped `blocked`
for clock repair; the marketing classifier is unchanged.
Resend account quotas/rates are account-scoped; request or
resource locks are message-scoped. Unknown permission denials are not assumed
to affect an entire account.

Grouping also matches the refused route: a workspace-owned transport groups
ordinary rows using it; missing required integration groups only rows with
`tenantTransportRequired`; exhausted starter-pool admission groups only ordinary
rows permitted to use the pool. Required-transport rows and pool-eligible rows
therefore do not postpone one another when no workspace transport is available.
Both bulk deferral and same-pass claim exclusion exempt auth-bearing kinds:
link-only sign-in/reset/verification mail and purchase confirmations always use
the platform transport and bypass pool admission. Routing and both repositories
use one shared exhaustive kind classification.

An applied account refusal defers its route even when the refusing message
has reached its own attempt or age limit. The route wait is computed separately
from that message's retry eligibility. Each sibling's wait is clamped to its
own useful-age deadline from stored kind and creation time, using the same
exhaustive domain age registry as `emailDeadline`. Already-expired rows stay due
for a claim to end them. An invalid payload with a known ordinary stored kind may
be deferred several times before it is claimed, but never beyond its useful-age
deadline. At that deadline it is no longer deferrable; the next claim rejects it
without provider submission, as it would on any earlier claim.
`deferTenant` uses one set-based `UPDATE` with `id = ANY(ARRAY(<subquery>))`.
The ID subquery selects eligible rows with `FOR UPDATE SKIP LOCKED`, without
loading payloads, and is materialized once rather than rerun for each waiting row.
A group deferral costs one database statement, but database scan/update cost still
depends on scanned rows, indexes and the chosen plan; the ID array also uses
memory proportional to selected rows. It is not constant-time or limited to
matching-row scan cost. An EXPLAIN ANALYZE regression with 300,000 older foreign
rows and 10,000 newly due rows asserts exactly one locking-subquery execution
even with stale statistics. There is no network round trip per row. A skipped row keeps its original due time and attempt
count. After release it is eligible for a later claim; if the provider still
refuses, that claim persists the row's own wait. It is not discarded or excluded
from future passes. Both queued and expired-lease lock cases are tested while
another workspace is delivered.

For an applied, grouped account refusal, unlocked, unexpired and retry-eligible
matching waiting rows actually deferred together cannot hold back another route beyond
the next pass, including batch size one. This includes a refusing row's final
allowed attempt. **Platform-provider refusals are not grouped**; skipped locks,
message-scoped refusals, successful/rejecting/ambiguous providers, cap-finalization
work and expired or invalid backlogs have no general next-pass fairness guarantee. If N initially
due rows precede a healthy row and batch size is B, that row can wait floor(N/B)
additional passes (200 preceding rows with B = 5 can consume 40 passes). With
interval T this contributes floor(N/B) × T plus processing time; continuous
earlier arrivals have no fixed bound. No never-tried-first priority was added:
without a persistent fair cursor, that could starve waiting rows.

`markFailed` reports whether its claim-fenced settlement was applied. A stale
failure after a newer claim's acceptance changes no queue state, failure
statistics, failure history, failure log or sibling wait. The send attempt already
made still counts in run and workspace totals, including when settlement returns
an error or throws; a late refusal is not counted as an applied failure. Existing
outbox validation/expiry attempts also remain counted without a provider call.
The in-memory implementation
also rechecks its fence after awaiting history; PostgreSQL holds the settling
row lock through that history write.

The clean wait schedule remains 1, 2, 4, 8, then 15 minutes between attempts;
daily quota waits one hour. Retaining those opportunities matters for short-lived
auth links after operator repair. With immediate first dispatch and punctual
workers, a non-quota refusal lasting the full 24 hours makes at most **99 provider
calls**, followed by a 100th attempt that closes expiry without calling the
provider. This produces at most **400 dispatch history entries**, counting the
initial `queued` event, each `claimed`/`rendered`/`failed` and 99 `retried` events;
provider feedback adds separate events. Delayed workers and shorter useful ages
reduce those counts. A full-day daily-quota wait instead makes at most 24
provider calls, one expiry attempt and 100 dispatch history entries. No attempts
or history entries are reset or reused to hide that operational cost.

SMTP connection evidence reads nodemailer's `originalCode`. Unreachable-network
or host errors count as pre-send only when `syscall` is `connect` (directly or
on the nested cause). Nodemailer also labels socket errors after DATA as `CONN`,
so that command alone proves no phase. A `read EHOSTUNREACH` or `read ENETUNREACH`
with `CONN`, and a drop after DATA, remain ambiguous. The local-socket tests exercise the real
installed nodemailer, a closed port, a reserved `.invalid` name and a server
that drops after receiving DATA. Gmail's quota and authentication classifications
follow [Google's SMTP error reference](https://knowledge.workspace.google.com/admin/support/troubleshooting/gmail-smtp-errors-and-codes):
`550 5.4.5 Daily user sending limit exceeded` (including the SMTP-relay variant)
and `550 5.7.1 Daily SMTP relay sending limit exceeded for this customer` are
daily account quotas. Other `550 5.7.1` refusals remain final message rejections.
`530 5.7.0 Authentication required` is blocked, not final rejection.
Resend scopes follow its [API error reference](https://resend.com/docs/api-reference/errors).

Old binaries can still parse all rows and claim a waiting row below their own
cap under the old rules. Above-cap waiting rows remain untouched by old binaries;
rollback therefore leaves that backlog waiting for the new worker. Operators
should inspect `queued` rows with `attempts >=` the rollback worker's cap,
`clean_through_attempt` compared with `attempts`, `created_at`, `next_attempt_at`, and blocked-send logs,
then restore a compatible worker before the message-age deadline. Do not reset
attempts or manually requeue terminal or erased rows. `FOR UPDATE SKIP LOCKED`
prevents simultaneous claims by old and new SQL. Old workers can still exhaust
messages within minutes during rollout; no activation flag or stronger legacy
acceptance guarantee is claimed. A late `markSent` remains unfenced, as before;
this change neither extends the lease nor adds retries after a known ambiguity.

### Marketing outbox

M2M HTTP 202 means the send receipt, unsubscribe token and final payload have committed to the
marketing outbox. A scheduled campaign advances its member cursor in that same transaction.
The dispatcher claims one row at a time, paces it, then checks campaign state, current consent,
suppression, SES readiness and shared tenant quota before submitting to SES. The dispatcher also
refuses, without contacting SES, a send whose recorded owner is erased. Suppressions committed
before that final check prevent marketing delivery; an already submitted message cannot be recalled.
Transactional password resets, invoices and other service messages use separate
dispatch rules. The supported range for `EMAIL_DISPATCH_ATTEMPTS_CAP` is 1 to
2147483646. The attempt count 2147483647 marks transactional outbox rows cancelled
by [member erasure](member-erasure.md).

Pending and explicitly throttled requests can be retried under a fenced lease. The worker persists
`dispatching` before calling SES and disables opaque SDK retries. An expired dispatch lease or an
ambiguous transport failure becomes `uncertain`; it is never automatically resent. Signed provider
feedback, including the SES `Send` event, can reconcile that state through the stable
`together-send-id` SES tag, also after the message was closed as failed. API campaign keys remain
reusable across separate automation steps. Before starting or reusing an API campaign,
Together checks that every requested consent definition belongs to the workspace.
An unknown definition returns `404 Consent definition was not found` without creating
any campaign; archived definitions retain their per-recipient result.

The dispatcher and API sends refresh account quotas when the stored snapshot is
at least 15 minutes old or has never been refreshed. This is a freshness threshold,
not a provider-call lock: simultaneous stale reads can both call the provider.
A refresh updates only the four quota fields and sandbox flag while the effective
transport source, SES state fingerprint and sender identity still match the
snapshot. Concurrent sender-name, reply-address and footer edits are preserved.
A changed configuration skips persistence without stopping scheduled dispatch;
an API send returns a configuration conflict so its caller can retry.

SES send errors are classified before the worker decides what to do:

| Class | Examples | Outcome |
|---|---|---|
| throttled | `Throttling`, daily quota exceeded | Retried later; the tick stops |
| transient | SES 5xx with a known error name, connection refused before sending | Retried with backoff; after `MARKETING_OUTBOX_MAX_TRANSIENT_FAILURES` the message fails as `retry_exhausted` |
| rejected | `MessageRejected`, other client errors, invalid message | Failed |
| blocked | invalid credentials, account or configuration set paused, unverified MAIL FROM domain, missing configuration set | The message waits; the campaign pauses as `ses_blocked:<cause>` |
| ambiguous | timeout, lost connection, gateway 5xx, missing message id | `uncertain`; counts toward the consecutive-error pause, which then reads `ses_acceptance_uncertain` |

A broadcast stays unfinished while it has an `uncertain` message younger than
`MARKETING_UNCERTAIN_EXPIRY_MINUTES`. After that window the worker closes the message as failed
with `acceptance_unconfirmed` and the campaign can finish. Studio shows open and closed unconfirmed
messages on the campaign (`GET /api/marketing/campaigns/:id/uncertain`) and offers two actions:
mark as not sent (`POST /api/marketing/campaigns/:id/uncertain`) and retry
(`POST /api/marketing/campaigns/:id/uncertain/retry`). Each operator action processes at most
10,000 rows per request and requires the exact count shown in Studio. Mark as not sent closes the
selected open messages. Retry safely queues each unconfirmed message for one more attempt, at most
once per message, only when the message has no SES message id or delivery feedback, has waited
`MARKETING_UNCERTAIN_RETRY_QUARANTINE_MINUTES`, the SNS subscription is confirmed, the SNS inbox
has no unprocessed receipts and no dead letter since the oldest such message, and the campaign is
running, paused or finished. A retry can deliver a second copy of a message SES did accept; the
operator confirms that risk and the exact count.

The SNS webhook verifies the signature and topic binding, stores only the canonical signed fields
(`Type`, `MessageId`, `TopicArn`, `Timestamp`, `Message`, and `SubscribeURL` when present for subscription
confirmation), and hashes that canonical JSON with SHA-256 before returning 200. Feedback for an
erased recipient is scrubbed before storage while retaining the canonical hash. Receipt identity is
`(tenant, topic ARN, verified SNS MessageId)`. Duplicates retain the original receipt; duplicate checks
also canonicalize existing envelopes stored before this format change. A receipt whose raw body was
already purged by retention or erasure cannot be compared and is accepted as a duplicate of the same topic and
MessageId. Conflicting signed content returns 409. Storage failures return 5xx, allowing SNS redelivery. Unsupported verified payloads are
durably ignored with a reason.

The SNS subscription always points at the platform host for the tenant webhook path. Custom domains
never change the subscription endpoint; user-facing unsubscribe and preference links may use the
tenant origin separately.

Workers process receipts before bulk sends. Feedback projection changes, suppression creation and
receipt completion commit together. Callback-before-send correlation retries with exponential
backoff capped at 15 minutes; unresolved receipts become dead letters after 24 hours. Replayed
receipts are audited, and duplicate delivery cannot apply the same receipt twice. Late delivery
feedback cannot overwrite a complaint or bounce. Only applied feedback (including the signed SES
bounce simulator probe) establishes webhook readiness.

Operator commands use the existing SES read/write permissions:

```sh
pnpm --silent run cli --tenant acme sns-inbox list
pnpm --silent run cli --tenant acme sns-inbox retry RECEIPT_ID
pnpm --silent run cli --json campaign dispatch --secret "$MARKETING_TICK_SECRET"
```

The last command runs one bounded global worker tick. Receipt listings omit raw message bodies.
Inspect unresolved acceptance and pre-outbox legacy recovery cases with tenant-scoped SQL:

```sql
SELECT s.id, s.status, o.status AS delivery_attempt_status
FROM campaign_sends s
LEFT JOIN marketing_outbox o ON o.tenant_id = s.tenant_id AND o.campaign_send_id = s.id
WHERE s.tenant_id = $1
  AND (o.status = 'uncertain' OR (o.id IS NULL AND s.status IN ('pending', 'sending')));
```

Legacy rows without payloads require operator investigation; the worker does not reconstruct or
resend them. The retention pass purges completed outbox bodies after
`MARKETING_RETENTION_RENDERED_BODIES_DAYS` and processed or ignored SNS raw envelopes after
`MARKETING_RETENTION_RAW_SNS_INBOX_DAYS`; both windows are configurable and default below.
Pending and uncertain payloads remain available for recovery.
Member erasure removes matching marketing outbox payloads immediately and fences their active claims.
It scrubs related e-mail event metadata and rewrites matching SNS notification receipts in place to the
`together-scrubbed:v1:` form, retaining correlation identifiers, recipient HMACs and scrubbed feedback
without plaintext recipients. Receipt identities, hashes, statuses and audit events are preserved, so
pending receipts remain processable in scrubbed form; the subsequent delivery-payload erasure pass
skips these scrubbed receipts. Late feedback for erased recipients is also scrubbed before persistence.

## Cadence, budgets and throughput

Kubernetes `CronJob` (`together-marketing-tick`, see
[Scheduled endpoints](kubernetes.md#scheduled-endpoints)) and legacy `vercel.json`
schedule `GET /api/internal/marketing/tick` every minute, budgeted by
`MARKETING_WORKER_SECONDS` (up to 55 seconds; legacy Vercel allows 60 seconds of
function runtime). Configure the deployed scheduler to provide that cadence;
hosting plans that cannot run every minute need an external scheduler or a
standalone worker. The endpoint uses `CRON_SECRET` for cron bearer
authentication or `MARKETING_TICK_SECRET` for operator dispatch.

| Setting | Default | Purpose |
|---|---:|---|
| `MARKETING_WORKER_SECONDS` | 55 | Global tick deadline, maximum 55 seconds |
| `MARKETING_SEND_SECONDS` | 50 | Campaign enumeration and sending window, maximum 50 seconds |
| `MARKETING_BATCH_CAP` | 1000 | Maximum recipients allocated to a batch |
| `MARKETING_WORKER_INTERVAL_MS` | 60000 | Standalone worker interval; hosted cadence is set in Kubernetes `CronJob` `together-marketing-tick` or legacy `vercel.json` |
| `MARKETING_SES_SEND_TIMEOUT_MS` | 10000 | Timeout of one SES send call, 3000 to 30000; the dispatcher claims a message only while this much time plus one second remains |
| `MARKETING_UNCERTAIN_EXPIRY_MINUTES` | 60 | Minutes after which a message whose SES acceptance was never confirmed is closed as failed (`acceptance_unconfirmed`), 5 to 1440 |
| `MARKETING_UNCERTAIN_RETRY_QUARANTINE_MINUTES` | 30 | Minutes a message must stay unconfirmed before an operator may retry it, 15 to 1440 |
| `MARKETING_OUTBOX_MAX_TRANSIENT_FAILURES` | 8 | Transient SES failures of one message before it fails as `retry_exhausted`, 1 to 20 |
| `MARKETING_RETENTION_RAW_SNS_INBOX_DAYS` | 7 | Raw SNS payload retention after processing or ignoring |
| `MARKETING_RETENTION_ENGAGEMENT_EVENTS_DAYS` | unset | unset: engagement events are kept indefinitely — operator decision; set N: purged after N days |
| Open and click provider payloads | — | Not stored on engagement events; the retention job removes payloads from existing rows while keeping the rows |
| `MARKETING_RETENTION_RENDERED_BODIES_DAYS` | 14 | Rendered campaign body and marketing outbox payload retention |
| `MARKETING_RETENTION_PENDING_CONSENTS_DAYS` | 30 | Unconfirmed double opt-in consent retention, counted from when the server issued the confirmation link, not from the caller's `collectedAt`; a clean-up running at the same time keeps a consent whose link is stored before the clean-up locks that consent; a later link waits for the row lock and is refused if the clean-up deletes the consent; a pending consent that has no link, such as one recorded before its definition required confirmation, counts from its `occurredAt` |
| `MARKETING_RETENTION_SCHEDULER_RUNS_DAYS` | 14 | Non-idle scheduler run retention |
| `MARKETING_RETENTION_SCHEDULER_IDLE_RUNS_DAYS` | 2 | Idle scheduler run retention |

SNS processing gets at most the first five seconds; bulk work shares the remaining global deadline
across campaigns and tenants. Retention and identity/reputation maintenance use the last completed
`marketing_maintenance` scheduler run to keep their 30-minute schedule. Overdue maintenance runs
before campaigns so bulk sending cannot consume its entire budget. The batch budget is `min(floor(0.9 × SES rate × send seconds), daily remaining, batch cap)`.
Delayed cron invocations run overdue maintenance; failed or incomplete passes retry on the next tick.
The internal marketing tick runs SES identity refreshes, reputation alerts, outbox dispatch, retention
and campaign dispatch through one scheduler worker context: the tenant worker identity plus the
`operator-secret` capability set, which is the narrowest principal holding `scheduler:dispatch`. A failed
identity refresh or reputation check is recorded on the maintenance run, logged, and the tenant's next
attempt is pushed out with exponential backoff starting at one minute and capped at one hour. That
next-attempt time lives on the tenant's SES settings row, so it survives restarts, deploys and serverless
cold starts, and both maintenance list queries skip the tenant until it passes. A successful pass clears
it. Campaign dispatch and retention keep running while a tenant is backing off.
Every transport attempt consumes the shared tenant limiter; transactional traffic reserves half the
marketing allocation when pending. Cached provider daily usage and local reservations constrain it
further. Database work and provider latency consume the window, so these are capacity estimates.

At 5 recipients/second, a 50-second window budgets 225 recipients: 3,000 recipients require 14 ticks
(about 14 minutes). At 14/second, the budget is 630 and requires five ticks. The dispatcher stops
claiming when less than the SES send timeout plus one second remains, so with the default 10-second
timeout a tick sends for about 39 of its 50 seconds and the remainder waits for the next tick. The
fake-clock dispatcher regression sends all 3,000 at 5/second in 18 ticks, including a full minute of
initial cron delay, five seconds of overhead per tick, 100 ms provider latency per send and the 90%
safety margin, within one hour.

At 1/second, minute cron budgets only 45 recipients per tick (67 ticks), so it does not meet the
one-hour target. Use a continuously polling standalone worker for that rate (the
packaged Kubernetes manifests do not include a `worker:marketing` workload; run
it separately if needed):

```sh
NODE_ENV=production MARKETING_WORKER_INTERVAL_MS=1000 pnpm run worker:marketing
```

This reuses server composition without starting an HTTP server. After a tick that returns, it waits
only for the unused portion of the configured interval; a busy tick can start the next tick
immediately. After a tick that throws, such as on a database deadlock, it logs the error once and waits
the whole interval before the next tick. `SIGTERM` or `SIGINT` ends the worker during that wait, or once
the running tick settles. At 90% of 1/second, 3,000 sends take about 56 minutes of send time. Lower SES quotas, sustained transactional load,
provider throttling or prolonged storage/network latency can extend completion. Configure SES daily
quota above the whole campaign plus expected transactional volume; sandbox limits cannot deliver
3,000 recipients in an hour.

### Contact campaign snapshots

List campaigns freeze selected contact membership and personalization when
scheduled. Each candidate receives a send projection, including skipped contacts
without consent. A durable payload, unsubscribe token and contact cursor commit
with each eligible send. The legacy member cursor remains available for version 1
campaigns. Version 2 dispatch additionally checks contact archival, erasure and
address consistency; later consent or suppression changes can remove eligibility
but cannot add a recipient to a frozen snapshot.

Campaign reports use the frozen snapshot count as the audience total and group
the send projection into waiting, sent, failed, skipped, delivered, bounced,
complained and unresolved-delivery counts. Waiting excludes sends whose provider
acceptance is uncertain.
The separate queued and unresolved acceptance counters come from indexed
send/outbox aggregates.

The contact card uses `GET /api/marketing/sends` with `contactId`. Send rows
record the intended member or contact when queued. A send stays visible to its
recorded contact after relinking, but is masked if its recorded member no longer
matches. Studio member history follows the recorded member even after an address
change. Recorded address-only sends stay out of person views.

An owner-unknown row can appear on a person view only at the person's current
address, and only if its campaign member or order buyer is unassigned or matches
that person. It is always masked, even without erasure evidence. Masked list
and member detail responses replace the recipient with `redacted@anonymized.invalid`.
Contact-scoped detail returns `not_found` for any masked row. The member timeline
never carries a recipient; it masks legacy copied subjects and excludes events
for recorded sends that do not name the requested member as owner.

The separate [Buyer timeline](buyer-timeline.md) shows internal notes and
eligible automatic order mail by recorded order buyer or contact owner and
epoch, not by recipient address. It can show order mail sent to a former
address but excludes campaign, consent and other non-order mail. Neither view
changes how e-mails are sent.

A redaction marker or an erased recorded owner masks a send. For owner-less
sends, including rows with unknown ownership and recorded address-only rows,
evidence includes a tombstone delivery address or a tenant address HMAC in
`erased_member_imports` or an erasure suppression. Transactional sends also
check for an erased order buyer. Marketing sends also check for an erased
legacy campaign member, a `contact_erased` directory event for the send's
contact, a legacy contact's tombstone address, or consent linked to an erased
member. Editing a contact's source or archive state is not proof of erasure.
For marketing sends, neither consent nor HMAC evidence masks a send with a
live send-time campaign member or a recorded member owner. A contact-only
assignment or the contact's current member link does not count.
HMAC evidence can mask owner-less operational mail or mail to a reused address.
It never assigns ownership and never overrides a live recorded member owner
(or, for marketing, a live send-time campaign member); a marker takes
precedence.

Masked Studio JSON sends set `subjectRedacted` and return `failureMessage: null`.
They show a fixed message-kind label and omit the campaign name: API marketing
sends use `api-campaign` (shown as “API campaign” in English Studio). The workspace
delivery log, its unscoped detail, and workspace CSV are records by delivery
address: they retain the stored recipient, which may be a tombstone. Contact CSV
uses the placeholder instead. CSV leaves redacted auth subjects empty and omits
redaction flags and failure text columns. Detail events omit personal fields like
headers and recipients while retaining types, timestamps and provider IDs.

`GET /api/m2m/marketing/messages/:id` and `GET /api/m2m/marketing/messages`
without `email` return a masked DTO with `subjectRedacted`, the fixed kind as its
subject, `redacted@anonymized.invalid` as its email and null `memberId`,
`contactId`, `audienceSnapshotId`, `consentRowId`, `unsubscribeTokenId` and
`idempotencySource`. Only detail includes scrubbed events. The list with `email`
excludes masked sends before pagination. Masked M2M transactional detail uses
the same recipient placeholder and null `failureMessage`.

Late provider feedback for a masked send omits personal fields in the receipt
and events. The SNS inbox also scrubs receipts that contain a feedback address
with erasure evidence, even when the correlated send remains visible. A
complaint or permanent bounce can block delivery by address HMAC. If the
feedback address has erasure evidence, the suppression omits plaintext email
and raw metadata. A contact's retained HMAC is evidence when its directory
records a `contact_erased` event, or when the contact has a legacy tombstone
address; the contact's source field is not evidence.

### Backfill older send ownership

After applying the database migration, run from `app/` with the target database
and the existing address HMAC key configured through `DATABASE_URL` and
`SECRETS_MASTER_KEY`. Start with a tenant-scoped dry run. The command prints
one JSON object: `{tenantId, mode, transactional:{linked,redacted}, marketing:{linked,redacted}}`.

```bash
pnpm exec tsx scripts/backfill-send-ownership.ts --tenant <tenant-id>
```

Check the counts and take a restorable database backup before adding `--apply`.
Repeat per tenant. The operation is idempotent and uses bounded batches ordered
by send ID. Transactional rows record only the order buyer or the notification's
member, never a contact. A notification links only when the outbox kind
matches the rendered email kind and the member already existed when the
notification was created. The mapping is `dm-message` → `direct-message`,
`dm-report` → `thread-reply`; the other supported kinds keep their names.
Only rows with `owner_recorded_at IS NULL` can receive owner IDs; marketing
links use existing campaign member or contact IDs. An unmarked legacy row can
receive a marker from a linked erased owner, address HMAC, or (for marketing)
consent linked to an erased member. A live send-time member prevents either
consent or HMAC evidence from marking a marketing send. Contact-mode sends
use the member copied from the audience snapshot, not the contact's current
member link. A live order buyer or notification member proven by the backfill
also prevents HMAC masking of the transactional send. A legacy row can be
linked and marked in the same run. With ownership already recorded, the
command can add a marker to marketing rows without a recorded member owner or
live send-time campaign member when erased-member consent or address HMAC
evidence applies. It also repairs already-marked rows that retain the
original subject. The `redacted` count includes new markers and these repairs.

To keep subjects neutral even for readers that ignore the marker, backfill
replaces the stored campaign subject and the stored subject of marked sent
transactional mail. Transactional mail eligible for dispatch retains
its subject; if it is marked when it completes, the outbox replaces the stored
subject at that point. Backfill does not change send statuses or member events.
`--apply` takes the tenant erasure lock before reading each batch; a dry run
does not. An unknown tenant ID fails without writing or printing a result.

The synthetic end-to-end regression is
`scripts/marketing-contacts.e2e.test.ts`; it runs the real HTTP app, typed client,
CLI and PostgreSQL repositories with fake SES/clock boundaries and signed feedback.
