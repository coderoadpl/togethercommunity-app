# E-mail deliverability

Together records transport acceptance for every successful transactional send. Later provider
feedback depends on the selected transport.

## Redacted platform auth sends

Magic links, password-reset links and verification links always use the platform transport. When
the recipient is already a member of the tenant that initiated the request, the tenant send log
stores a projection before sending and settles it after the transport responds. The durable row
contains only the normalized recipient, auth-message kind, lifecycle timestamps and status,
platform transport marker, and returned provider message id. It never contains the rendered
subject, template variables, body, URL or bearer value. Its lifecycle events follow the same
redaction rule, and member and contact histories resolve the localized kind label at read time.

The platform transport currently has no tenant-bound feedback configuration set, so these rows
normally remain at `sent`. If verified feedback for the provider message id enters a tenant's
existing inbox, the normal transactional correlation path can advance the row to delivered,
bounced or complained. Two-factor authentication currently uses authenticator and backup codes,
not mailed codes; a future mailed-code flow must add its own redacted auth-message kind before it
can send.

Redaction rules out storing the rendered message, so the outbox worker can never re-render a
redacted row and never claims one. Delivery runs in the API process instead, with a bounded retry
of three attempts, rather than the outbox's five attempts with backoff — a row left `queued` by a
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
recipient address. This protects later marketing sends but does not silently block transactional
messages such as password resets or invoices.

Reputation dashboards and automatic campaign pausing are meaningful only for tenant SES traffic with
a working configuration-set event destination. SMTP and Resend operators must monitor reputation and
failed delivery through their provider.

Transactional sends pick the first configured transport in the order tenant SES, tenant SMTP, tenant
Resend, platform pool. The panel tests each transport with the same diagnostic and delivers a test
message to the signed-in creator's address.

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

M2M HTTP 202 means the send receipt, unsubscribe token and final payload have committed to the
marketing outbox. A scheduled campaign advances its member cursor in that same transaction.
The dispatcher claims one row at a time, paces it, then checks campaign state, current consent,
suppression, SES readiness and shared tenant quota before submitting to SES. Suppressions committed
before that final check prevent marketing delivery; an already submitted message cannot be recalled.
Transactional password resets, invoices and other service messages retain their existing policy.

Pending and explicitly throttled requests can be retried under a fenced lease. The worker persists
`dispatching` before calling SES and disables opaque SDK retries. An expired dispatch lease or an
ambiguous transport failure becomes `uncertain`; it is never automatically resent. Signed provider
feedback can reconcile that state through the stable `together-send-id` SES tag. Unresolved acceptance
keeps a broadcast unfinished. API campaign keys remain reusable across separate automation steps.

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

`vercel.json` schedules `GET /api/internal/marketing/tick` every minute and allows 60 seconds of
function runtime. Configure the deployed scheduler to provide that cadence; hosting plans that
cannot run every minute need an external scheduler or a standalone worker. The endpoint uses
`CRON_SECRET` for cron bearer authentication or `MARKETING_TICK_SECRET` for operator dispatch.

| Setting | Default | Purpose |
|---|---:|---|
| `MARKETING_WORKER_SECONDS` | 55 | Global tick deadline, maximum 55 seconds |
| `MARKETING_SEND_SECONDS` | 50 | Campaign enumeration and sending window, maximum 50 seconds |
| `MARKETING_BATCH_CAP` | 1000 | Maximum recipients allocated to a batch |
| `MARKETING_WORKER_INTERVAL_MS` | 60000 | Standalone worker interval; hosted cadence is set in `vercel.json` |
| `MARKETING_RETENTION_RAW_SNS_INBOX_DAYS` | 7 | Raw SNS payload retention after processing or ignoring |
| `MARKETING_RETENTION_ENGAGEMENT_EVENTS_DAYS` | unset | unset: engagement events are kept indefinitely — operator decision; set N: purged after N days |
| Open and click provider payloads | — | Not stored on engagement events; the retention job removes payloads from existing rows while keeping the rows |
| `MARKETING_RETENTION_RENDERED_BODIES_DAYS` | 14 | Rendered campaign body and marketing outbox payload retention |
| `MARKETING_RETENTION_PENDING_CONSENTS_DAYS` | 30 | Unconfirmed double opt-in consent retention |
| `MARKETING_RETENTION_SCHEDULER_RUNS_DAYS` | 14 | Non-idle scheduler run retention |
| `MARKETING_RETENTION_SCHEDULER_IDLE_RUNS_DAYS` | 2 | Idle scheduler run retention |

SNS processing gets at most the first five seconds; bulk work shares the remaining global deadline
across campaigns and tenants. Retention and identity/reputation maintenance use the last completed
`marketing_maintenance` scheduler run to keep their 30-minute schedule. Overdue maintenance runs
before campaigns so bulk sending cannot consume its entire budget. The batch budget is `min(floor(0.9 × SES rate × send seconds), daily remaining, batch cap)`.
Delayed cron invocations still run overdue maintenance; failed or incomplete passes retry on the next tick.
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
(about 14 minutes). At 14/second, the budget is 630 and requires five ticks. The fake-clock dispatcher
regression sends all 3,000 at 5/second, including a full minute of initial cron delay, five seconds
of overhead per tick, 100 ms provider latency per send and the 90% safety margin, within one hour.

At 1/second, minute cron budgets only 45 recipients per tick (67 ticks), so it does not meet the
one-hour target. Use a continuously polling standalone worker for that rate:

```sh
NODE_ENV=production MARKETING_WORKER_INTERVAL_MS=1000 pnpm run worker:marketing
```

This reuses server composition without starting an HTTP server. It waits only for the unused portion
of the configured interval; a busy tick can start the next tick immediately. At 90% of 1/second,
3,000 sends take about 56 minutes of send time. Lower SES quotas, sustained transactional load,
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
record the intended member or contact when they are queued. A contact-owned
send stays on the contact card after relinking, but if the recorded member no
longer matches, the row shows a campaign name or neutral message label, an
empty recipient and no detail link. Studio member history follows the recorded
member even when the member changes address. Recorded address-only sends stay
out of person views.

Owner-unknown rows appear on a person view only at the person's current address
and only if the campaign member or order buyer is unassigned or matches that
person. Both views keep delivery metadata and use a neutral label with
`subjectRedacted` and no detail link or failure text. The contact list also
returns an empty recipient for masked rows. Contact-scoped detail returns
`not_found` for any masked row. Member-scoped detail can return a masked row;
workspace detail applies workspace erasure rules, not person-scoped masking.
The member timeline masks legacy copied subjects and excludes events for
recorded sends that do not name the requested member as owner.

The workspace delivery log and CSV export are records by delivery address.
They use the same rule as machine reads: mask a send when its redaction marker
is set, its recorded owner is erased, or it has no recorded owner and durable
erasure evidence. Owner-less sends include owner-unknown and recorded
address-only rows. Evidence can be a tombstone delivery address, an erased
legacy order buyer, campaign member or campaign contact, a marketing consent
linked to an erased member, or the address HMAC in `erased_member_imports` or an
erasure suppression. The HMAC can also mask owner-less operational mail or
mail to a reused address; it never assigns ownership or overrides a live
recorded owner. Machine marketing address filters exclude masked rows before
pagination.

A redacted entry uses the campaign name or a neutral message label. Detail
events omit personal fields such as headers and recipient addresses while
retaining event types, timestamps and provider IDs. The workspace log retains
the delivery address, which can be a tombstone address. The CSV leaves redacted
auth subjects empty. A masked machine marketing response sets
`subjectRedacted`, uses a neutral subject and the placeholder address
`redacted@anonymized.invalid`, and sets `memberId`, `contactId`,
`audienceSnapshotId`, `consentRowId`, `unsubscribeTokenId` and
`idempotencySource` to null. Masked machine transactional responses use the
same placeholder as the recipient and set `failureMessage` to null.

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
Marketing rows use existing campaign member or contact IDs. An erased owner,
an address HMAC, or an owner-less marketing send's link to an erased member's
consent can set a marker; erasure evidence alone never assigns ownership.
`--apply` takes the tenant erasure lock before reading each batch; a dry run
does not. An unknown tenant ID fails without writing or
printing a result. The command changes only the ownership and redaction
columns, not payloads, statuses or member events.

The synthetic end-to-end regression is
`scripts/marketing-contacts.e2e.test.ts`; it runs the real HTTP app, typed client,
CLI and PostgreSQL repositories with fake SES/clock boundaries and signed feedback.
