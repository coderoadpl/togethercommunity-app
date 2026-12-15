# Member erasure

Member removal is a policy-aware pseudonymization flow. It is not a blind
database cascade and does not promise that every record associated with a
member is physically deleted.

## What removal does

`removeMember` in `core/server/usecases/members.ts` authorizes
`member:remove`, builds opaque tombstone identifiers with `memberTombstone`
from `core/domain/tenant.ts`, and lists the member's subscriptions. Stripe
subscriptions with provider identifiers are canceled immediately before
pseudonymization. Simulated subscriptions and rows without provider identifiers
are skipped.

Provider cancellation failure does not block erasure. The response reports the
outcome for every subscription, the server writes a `[member-removal]` runtime
error, and staff sees a transient warning naming subscriptions whose
cancellation returned `failed`. Re-running member removal retries every Stripe
row regardless of its local status.

If cancellation fails and a late `invoice.paid` arrives, the erased member is
charged again, the local subscription flips from `canceled` back to `active`, a
product grant is restored for the tombstoned member, and a new paid order is
created after erasure with the retained company name, address, postal code,
city, and NIP copied from the previous order. The member row and severed auth
identity remain tombstoned, so nobody can log in with that restored grant and
the paid-without-grant reconciliation report remains empty. Provider
reconciliation must therefore finish before the next billing cycle.

Direct checkout uses Stripe customer details to populate the member's email
and display name and the order's validated billing fields. Raw customer details
are not retained on the order. Staff test orders also belong to a member and
follow the same member-erasure selection as live orders. The dry run, the apply
and the restore of the operator-run
[checkout billing repair](invoicing.md#repair-older-checkout-billing) skip
every order of an erased member, so none of them writes buyer data to such an
order after erasure.

`MemberErasurePort.pseudonymize` then runs. The implementation in
`adapters/db/repositories.ts` performs one transaction that:

- records the erasure in `erasedMemberImports`;
- clears the stored email address and metadata in every active or lifted
  suppression in the workspace whose address key matches the member or a linked
  contact. The key, reason and timestamps remain, so active suppressions still
  block by key. References on manual blocks are cleared;
- withdraws Meta purchase-sharing consent on the member's tenant-scoped orders,
  preserving an earlier withdrawal timestamp, and deletes their pending
  `meta_capi_outbox` rows (IP, user agent and browser identifier). Clearing the
  orders' attribution also removes the click identifier from which fbc is built.
  The order locks serialize erasure with dispatch; after erasure commits no
  queued conversion can send. New grants and dispatch also reject deleted members;
- deletes all tenant-scoped `download_copies` for the member;
- deletes all tenant-scoped `survey_responses` linked to the member;
- deletes pending `tenant_admin_invitations` for the member's auth user in the
  tenant, including their plaintext e-mail;
- end-dates product grants and marks member subscriptions canceled locally;
- replaces post author labels with `deletedMemberDisplay()`;
- relabels the erased side of every `dm_reports` row — `reporter_display`,
  `reported_display`, and the matching `snapshot[].senderDisplay` entries — with
  `deletedMemberDisplay()`;
- deletes the `member_blocks` rows on either side of the severed `userId`;
- clears campaign attribution (UTM fields, `fbclid`, `gclid`) from the member's
  orders and from checkout snapshots bound to those orders' checkout sessions;
  copies in Stripe Checkout Session and PaymentIntent metadata are not erased;
- replaces the delivery name and street lines (`line1`, `line2`) in the
  member's `orders.shipping` with `deletedMemberDisplay()` and removes the
  delivery phone and staff delivery-correction audit; the delivery option,
  amounts, parcel locker, postal code, city and country stay with the order,
  like the billing fields (`orders.billing` and `orders.billing_correction`),
  and the copy collected by Stripe on the Checkout
  Session is not erased; a stored address that is not an object is replaced by
  the erased name and street lines, and a missing or null address is left as
  it is;
- removes the delivery phone from checkout snapshots bound to the member's
  orders. For a checkout without an order, it removes the phone if a coupon
  checkout record links the session to the member's e-mail in the same
  workspace. Without such a link, the abandoned snapshot is left unchanged;
- applies the same replacement to the delivery address in the purchase
  confirmation payload (`payload.purchase.delivery.address`) of every
  tenant-scoped `email_outbox` row addressed to the member's e-mail; that
  payload carries no phone number, and a parcel locker delivery stores no
  postal address there; the shipment e-mail payload
  (`payload.shipment.delivery.address`) receives the same replacement;
- replaces the personalisation `text` and `originalText` with
  `deletedMemberDisplay()` on the member's order lines, on the lines of checkout
  snapshots bound to those orders' checkout sessions, and in the purchase
  confirmation payload (`payload.purchase.personalizations`) of every
  tenant-scoped `email_outbox` row addressed to the member's e-mail; the seller
  wording, the condition and its acceptance time stay (see
  [Personalisation](shop.md#personalisation)); an abandoned checkout snapshot
  is bound to no order and keeps its text;
- replaces the stored subject with a neutral value on marked campaign sends
  and on campaign sends whose `member_id` is the erased member. Only the
  latter rows at the member's current address are tombstoned and have their
  campaign member link cleared; prior delivery addresses remain available
  in the workspace delivery journal. The member's rendered marketing outbox
  payloads are purged;
- replaces stored subjects of marked, sent transactional rows with their
  message type when the payload stores a subject, and does likewise for sent
  buyer refund notices linked to the member.
  Refund notices eligible for dispatch keep their delivery subject;
- scrubs related marketing and transactional e-mail event metadata and rewrites
  matching SNS notification receipts to `together-scrubbed:v1:` without changing
  their status, so pending feedback remains processable; late feedback for erased
  recipients is scrubbed before persistence as well;
- deletes the current tenant's `provider_customer_owners` rows written for the
  member (`member_id`) or holding the member's Stripe customer identifier from
  `external_customer_ids`, so that Stripe customer is unowned again and a later
  subscription adoption follows the normal ownership rules; rows of other
  tenants stay;
- deletes the member's auth user's `staff_list_layouts` rows in the current
  tenant before severing the user id;
- replaces the member `userId` and e-mail with tombstone values;
- clears the display name, tags, marketing-consent projection, external
  customer identifiers, legacy identifier, avatar URL, and ban state
  (`bannedAt`, `bannedReason`, and `bannedByUserId`); and
- records `deletedAt`.

The erasure response reports `deletedTeamInvitations`, the number of pending
invitations deleted in the current tenant only. Invitations in other tenants
remain unchanged and are never included in that count. Other memberships,
staff grants, pending administrator invitations, or organization memberships
(`organization_members`, owner or admin) retain the auth user; the transaction
deletes the auth user only when none of these links remain. An organization
owner or admin who was also a buyer in a workspace therefore keeps the account
and the organization membership, and keeps the workspace roles derived from the
organization.
Erasing a member therefore cannot silently revoke another tenant's pending
administrator invitation. Migration
`0147_tenant_admin_invitations.sql` creates the invitation table with an `ON DELETE CASCADE` foreign
key as a safeguard for auth-user deletion through any other path. Invitation
rows store pending state only; activation and revocation already remove them.
Staff list layouts in other workspaces stay until their auth user is deleted,
which cascades through the `user_id` foreign key in
`0173_staff_list_layouts.sql`.

The same transaction redacts conversations owned by the erased member and any
member-less conversation from every ownership epoch of an associated contact
that is erased. Conversations owned by other members are unaffected.
It clears staff author identifiers, addresses, subjects, bodies (including
internal notes), failure details and message identifiers, and removes
attachment rows. Ownership, kind, direction, timestamps and delivery metadata
remain. After commit, the removal use case attempts to delete only validated
`<tenantId>/buyer-attachments/` objects. Failures are logged as
`[buyer-attachments]`; they do not undo erasure and may require manual cleanup.

The transaction returns the avatar URL it cleared, and `removeMember` then
deletes the stored `image-assets/<tenantId>/avatar/<id>.webp` object through the
tenant's storage provider. The object lives outside the database, so a storage
failure cannot roll the transaction back: the erasure stands and the failed
delete is logged with its tenant, member, and avatar URL for manual cleanup.
Leaving the object would keep the member's photograph reachable through the
unauthenticated `GET /api/public/assets/avatar/<id>.webp` redirect.

Marking member subscriptions canceled locally remains true only until a late
`invoice.paid` flips a surviving provider subscription back to `active`.

The transaction does not rewrite free text retained for moderation and audit:
the `reason` inside a `member_events.payload` and `post_reports.note` keep
their original values.
Pseudonymization changes the member projection and reporter display, but it
does not minimize these event and report fields.

Within the tenant, erasure sets `redacted_at` only where it is null. It
marks sends attributed to the erased member or a contact erased in that
transaction. Send reads recognize a contact's `contact_erased` directory event
and accept a tombstone address as legacy contact evidence. Changing a contact's
source or archive state does not change its erasure status for send history.
For transactional mail, erasure also marks owner-less sends
(`owner_recorded_at` is null or both owner IDs are null) matching the normalized
current address. For marketing mail, it marks sends matching that address or
referencing a consent row linked to the erased member, but only if the send
has no recorded member owner and no other live send-time campaign member.
Owner-less and contact-only sends can qualify; a contact's current member link
does not count. The marker assigns no owner and survives deletion of the consent
row. Erasure scrubs delivery event metadata and linked SNS receipts for
marketing sends newly marked by address or consent.

Erasure cancels queued and failed transactional mail whose recorded member
owner is the erased member. If no member owner is recorded, erasure cancels
mail whose recorded contact owner is one of the contacts erased with the member.
This includes failed sends that have exhausted their attempts. Each cancelled
row ends as failed with code `suppressed` and a skipped event with reason
`erasure`. Cancelled M2M and support messages replace their stored subject
with the message-kind label. Erasure does not cancel mail without a recorded
owner, mail of the platform auth kinds (`auth-magic-link`,
`auth-password-reset`, `auth-email-verification`) or mail to the workspace
support address. Other sign-in mail, such as `welcome-sign-in`, is cancelled
like any other owned send.

The dispatcher also cancels mail with a recorded owner when it claims it,
including mail returned to the queue after an interrupted dispatch, and when
it records a failed attempt. It cancels a row whose recorded member owner is
erased, or, if no member owner is recorded, whose recorded contact owner is
erased, by this or any other erasure. The same exclusions apply: mail of the
platform auth kinds and mail to the workspace support address are never
cancelled. A cancelled row
ends with the same code, event and subject label instead of being sent or
retried, and a failure reported for it later does not change that state. A
failed attempt of a send marked by erasure keeps no provider error text in the
row, the failed event, the dispatch run errors or the log, and only the error
code is reported. An attempt the dispatcher claimed before erasure committed
can be submitted to the provider, and a dispatch that completes after erasure
records the mail as sent.

During a rollback to 0.50.0, a transactional send that erasure marked before
it completed (queued, sending or failed) may retain its original stored subject
if 0.50.0 sends it. After rolling forward, rerun
`scripts/backfill-send-ownership.ts --apply` for each workspace. It replaces
the stored subject of marked sent rows with the message-kind label.

Studio, export and machine reads substitute a fixed message-kind label when a
marker is set, a recorded owner is erased, or durable erasure evidence applies
to a send without a qualifying owner. Person-scoped send responses replace the
recipient with a placeholder. The member timeline carries no recipient and
masks the subject without changing the stored member event. Workspace delivery
log, detail and
CSV keep the stored delivery address for auditing. Masked detail events omit
personal fields such as headers and recipients.
See [Deliverability](deliverability.md#contact-campaign-snapshots).

An SES complaint or permanent bounce can replace the active erasure block by
address HMAC. The original erasure suppression stays on record as lifted, so
lifting a later block does not remove the evidence that keeps the address and
metadata out of future suppressions.

This suppression cleanup runs as part of a member erasure and applies to writes
made after it. Retrying an already completed member erasure does not revisit its
suppression rows.

### Operator: erased-address backfill

The erased-address backfill brings rows written before this cleanup rule to the
state the rule produces. The command uses the instance operator secret; the
work runs on the server with the server's own key.

```bash
OPERATOR_SECRET=... together operator erasure backfill-erased-addresses --tenant-id <id>
```

Before scanning, the server samples contacts that have not been erased, including
archived contacts, in each selected workspace. If a sample is available but none
of its address keys match, the command stops with `erasure_key_mismatch` (exit
41) before any scrub writes. Workspaces without a usable sample appear in
`unverifiedTenantIds`. The backfill leaves their SNS receipts untouched until a
later run confirms the key. It uses only independent evidence for other rows:
`contact_erased` events, erased-member import records, and erasure suppressions.
An address key mismatch on its own does not prove that
a placeholder-shaped address was substituted. To skip an unverified workspace,
run with `--tenant-id` for each workspace you want to include.

The command defaults to a dry run and prints one JSON summary. Omit `--tenant-id`
to check all workspaces. The global `--tenant` and configured workspace defaults
do not narrow the run. A run must finish within six hours, the lifetime of its
sealed cursor. On large instances run the command with `--tenant-id` for each
workspace: a single run can check at most 250 workspaces and must fit their IDs
in the cursor before any scrubbing starts. Errors identify the workspace when
applicable, without printing addresses or database error details.

Reading the dry-run line: `mode` is `dry-run`; `tenants` is the number of
workspaces checked; `addressKeys` is the number of address keys with erasure
evidence; `suppressionsToScrub`, `receiptsToScrub` and `eventsToScrub` are the
rows `--apply` would change; `written` is always `0` in a dry run. With
`--apply`, `mode` is `apply` and `written` is the sum of the three counts.
`receiptsDeferred` counts stored feedback the backfill does not redact because
it cannot match the send. Deferred receipts count toward neither
`receiptsToScrub` nor `written`. Process the stored feedback or replay receipts
in `retry` or `dead_letter`. Otherwise, run the command again after the send is
assigned or retention clears the receipt body.
Do not add `--apply` while every selected workspace appears in
`unverifiedTenantIds` and the key has not been confirmed independently, or
when the command stopped on a key mismatch.

Review the dry run before adding `--apply`. The backfill clears addresses and
metadata from matching suppressions, clears manual suppression references, and
scrubs matching SNS receipts and delivery-event metadata. It also canonicalizes
legacy SNS envelopes without changing unrelated signed messages. The backfill
redacts the whole receipt when delivery feedback matches an erased send by SES
message ID, lists multiple destinations, and names no recipient. A confirmed
address substitution can identify sends linked to the erased recipient or
addressed to the exact placeholder; matching an otherwise unlinked send by the
original address requires a recorded erasure time.
A send with a recorded owner takes its owner from that record: the member
owner first, the contact owner only when no member is recorded. Older sends
without a recorded owner fall back to the order buyer or the campaign member
and contact links. A send that carries the erasure marker or whose recorded
owner is erased counts as erased whatever its address history. The backfill
scrubs its delivery events and SNS receipts, and clears the address and
metadata of complaint and bounce blocks recorded for that send at the same
address key. Those blocks keep their address HMAC, reason, reference and lift
state, so they go on blocking the address. A block without a stored address
at a key keeps later records at that key without the address. A block at an
erased address key is cleared and counted once, by the suppression-key phase.
It does not lift blocks or redact delivery events or SNS feedback attributed to
a live owner, including a live recorded owner who shares an address with an
erased member. For campaign sends only a live member owner or a live campaign
member counts as a live owner; a live recorded contact owner shields only
transactional outbox rows, as during erasure.
Each request handles one bounded chunk and the command repeats requests until
it finishes. Chunk phases handle receipts, marketing delivery events,
transactional delivery events, or suppression keys. Each page within a chunk
briefly blocks feedback processing for that workspace. Receipt and delivery
event pages also briefly lock the send, contact, and outbox rows they check,
even in a dry run. If one of those rows is busy, the page rolls back and the
command retries from the same page. If the retry finds a busy row again, the command
stops with `unavailable` (exit 20). Each apply page that changes rows records its
changed-row count, not recipient data, in the same transaction as its writes;
delivery-event pages record changed events and changed suppressions as
separate counts.
The platform audit log keeps those counts even if a later page fails.

A rerun is safe and can include new sends or erasure evidence. If an apply
response is lost, its retry counts only rows it changes, so `written` can be
lower than the number changed by the original request. After an interrupted
apply, rerun the dry run first to see what remains. A repeat run still counts
the address keys it checked but reports zero changes if nothing is left to
scrub. A workspace with a snapshot too large to finish in the request time
limit can still time out (exit 10).

### Other retained records

Staff notifications queued in `email_outbox` keep the member's e-mail address
in their payload after erasure. The scrub above matches rows addressed to the
member, and these rows are addressed to staff: the support message
(`payload.memberEmail`) and the staff e-mail about an order cancelled out of
stock (`payload.buyerEmail`).

Staff refunds (`order_staff_refunds`) are staff records and stay with the order
after its buyer is erased: the requester's user id and e-mail address belong
to the staff member, not the buyer, and the reason note is staff-only free text
that is never sent to the buyer or the payment provider. Like
`post_reports.note`, the transaction does not rewrite that note, so a note in
which staff named the buyer keeps that text; the rows go only with the order
or the workspace (both foreign keys cascade). The pre-rendered buyer refund
notice and staff refund alerts (`m2m-transactional`, source `staff-refunds`)
carry the workspace name, the order reference and the amount, and no buyer
name, address or staff note.

The staff member-detail surface preserves learning, grant, and e-mail history.
It hides granting and renewal controls for a tombstoned member, while keeping
Revoke as a reducing corrective action. This is deliberately a UI-only guard:
the server mutations are unchanged, and a tombstoned identity cannot
authenticate because its user identifier has been severed.

### Transactional M2M after erasure

A recorded member erasure for an address blocks
[transactional M2M mail](transactional-m2m-email.md) until a live member with
that address has a live paid order or a sign-in after the latest erasure. An
erased-member record or an erasure suppression for the address counts, whether
or not the suppression has been lifted. The workspace support address is exempt
from the relationship check. Active transactional suppressions apply separately.

## Consent-evidence retention policy

Consent evidence rows retain their original `userId` and plaintext
e-mail after member erasure. This implementation behavior is pinned in
`adapters/db/repositories.test.ts`. It supports the controller's obligation
under GDPR Article 7(1) to demonstrate that consent was given, read with
Article 17(3)(b), which permits processing necessary for compliance with a
legal obligation.

Retention period (owner decision 2026-07-29): consent evidence is retained
for **six years from consent withdrawal or member erasure, counted to the end
of the calendar year** in which that six-year period elapses. This mirrors the
general limitation period for property claims under art. 118 of the Polish
Civil Code, so the proof of consent exists exactly as long as a claim about
the underlying communication could be raised. The scheduled
`consent_evidence_purge` job in
`core/server/usecases/purge-consent-evidence.ts` enforces this horizon against
the `retention_started_at` stamp written by member erasure and consent
withdrawal. Deletion is disabled by default and requires the operator to set
`CONSENT_EVIDENCE_PURGE_ENABLED=true`.

Migration `0066_consent_evidence_retention.sql` cannot reconstruct the terms
consent stamps for members erased before its deployment. Their surviving
identity link is an e-mail HMAC, so those rows retain a null stamp and remain
outside the scheduled purge until a secret-aware application backfill is run.
The migration does backfill marketing evidence where a withdrawal or retained
member tombstone supplies the start date.

Campaign send rows survive evidence expiry for delivery auditing. Purging the
referenced marketing-consent row sets `campaign_sends.consent_row_id` to null;
the stale-pending cleanup does the same when removing never-confirmed evidence.
Both jobs first persist `redacted_at` on unmarked marketing sends whose linked
consent identifies an erased member and which have neither a recorded member
owner nor a live send-time campaign member. Owner-less and contact-only sends
can qualify; the contact's current member link does not count. Both jobs hold
the tenant erasure lock. A marker survives the cleared link. The
[send-ownership backfill](deliverability.md#backfill-older-send-ownership) can
persist the same proof while the link exists; it cannot recover a proof
from a link that has already been cleared.

The marketing suppression path degrades the address to an HMAC, as pinned in
`adapters/db/repositories.test.ts`; retained plaintext is confined to the
consent-evidence rows. The long-term backlog direction is to key consent
evidence to a non-email subject reference.

### Meta purchase-sharing evidence

Erasure retains `meta_capi_consent_evidence` and terminal `meta_capi_events`
receipts, linked only to the retained order and tenant. Evidence contains the
copy, version, decision, time and source; receipts contain delivery status,
field names and bounded gateway labels, not IP, user agent, fbp, fbc or email.
Erasure appends a withdrawal proof for an existing grant using its original
copy and version in the same transaction that removes the pending identifiers.
The tenant/order/decision key preserves the grant and any earlier withdrawal
when erasure is repeated.
These are proof of consent and prior disclosure, not permission for future sends.
No automatic retention period applies to these CAPI tables: the six-year policy
above and its scheduled `consent_evidence_purge` job cover terms and marketing
consent evidence, not `meta_capi_consent_evidence` or `meta_capi_events`. Their
rows remain until the order or workspace row is deleted (both foreign keys
cascade) or an operator purge removes them. The order's
`meta_capi_consent_withdrawn_at`, set on withdrawal or member erasure, records
when the withdrawal took effect. The controller documents a retention period for
this evidence before enabling the feature, as
[the Meta Conversions API guide](integrations/meta-capi.md#evidence-and-concurrency)
requires. Erasure does not rewrite or delete the historical evidence and cannot
retract data already sent to Meta.

## Authored content keeps member-typed personal data

Erasure changes a post's `authorDisplay` to the deleted-member label but does
not alter the post body. Free text may contain the author's or a third party's
personal data, and mechanically deciding what to redact is not reliable.

Staff can use `deletePost` in `core/server/usecases/community.ts`, which calls
`posts.softDelete`. Readers then receive `DELETED_POST_PLACEHOLDER` from
`core/domain/community.ts`, and repository search excludes rows whose
`deletedAt` is set. This is display redaction, not database erasure: the body
column retains the original text. There is no product surface for true
Article 17 erasure of a post body. It requires an owner-executed database
intervention.

Requests are handled case by case:

- A request naming a specific post requires staff deletion followed by an
  owner-executed body scrub.
- A blanket account-deletion request uses the tombstone flow. Post bodies
  remain under the freedom-of-expression and legitimate-interest balance.
- Third-party personal data inside another member's post follows the
  `community:moderate` moderation path, not member erasure.

## Bans are not erasure

A ban (`members.banned_at`) is reversible moderation state. The person keeps
their account, sign-in, grants, orders, authored posts, and full read access.
Only community writes are refused with the `banned` error code. Every
transition is recorded in `member_events`, and staff can lift the ban.

Erasure (`memberTombstone`) is irreversible pseudonymization for a
data-subject request. It severs the user id, tombstones the e-mail, ends
grants, cancels subscriptions, lifts the tenant-visible ban, and relabels
authored content. A tombstoned identity cannot authenticate.

Never implement a ban in terms of erasure or ban a member as a step of
erasure. The UI hides ban controls for members whose `deletedAt` is set, and
`setMemberBanned` returns `not_found` for those members.

## Out of scope

An older release may tombstone a member without scrubbing conversation rows.
The current timeline masks affected order entries and returns no entries for
an erased contact, but rerunning member removal will not scrub those rows.
Use the [rollback repair](#after-a-rollback-to-a-release-without-buyer-conversation-erasure).
There is no automatic buyer conversation retention job yet.

Report rows retain `post_reports.reporter_user_id` and the
`dm_reports.reporter_user_id` / `dm_reports.reported_user_id` pair after
erasure, matching the existing retention of `posts.author_user_id`. The
pseudonymization transaction relabels every display column those rows carry to
`deletedMemberDisplay()`. A full redesign around non-identifying subject
references remains backlog item B1.

The `dm_reports.snapshot` message bodies are moderation evidence and keep their
original text; only the `senderDisplay` labels on the erased side are rewritten.

Self-service data-subject export and deletion remain backlog item B1.
Provider-side customer deletion and durable cancellation retry scheduling are
not part of this flow. See [Provider cancellation reconciliation](#provider-cancellation-reconciliation)
for retry behavior and known limits.

## Download copy registry

| Record | Erasure action | Retained data |
|---|---|---|
| `download_copies` | Delete rows for the tenant and member in the pseudonymization transaction. | None in the registry; downloaded files held by buyers cannot be recalled. |

Issuance and erasure serialize on the member row. A download finishing after
erasure cannot insert another copy record. Shared source assets are unchanged.

## Survey responses

| Record | Erasure action | Retained data |
|---|---|---|
| `survey_responses` linked to the member | Delete rows for the tenant and member in the pseudonymization transaction, including the score and the free-text comment. | None for the member. |
| `survey_responses` submitted anonymously | Not selected: they carry no member id and no visitor identifier, so erasure cannot attribute them to anyone. | The score and comment stay until the survey or the workspace is deleted. |

Submission and erasure serialize on the member row. A member-linked submission
that reaches its transaction after erasure is rejected and writes nothing; later
requests from that visitor are handled as anonymous and are never linked to the
erased member.
See [Surveys](surveys.md#privacy-and-erasure).

## After a rollback to a release without buyer conversation erasure

After redeploying a release with buyer conversation erasure, the deployment
owner runs the scrub for each affected tenant. From the `app/` directory, with
`DATABASE_URL` set to the target database, preview the counts first:

```sh
pnpm exec tsx scripts/scrub-erased-buyer-conversations.ts --tenant <tenant-id>
```

Then repeat with `--apply` under the deployment's erasure approval process.
Both modes take the same tenant erasure lock as member removal. A
`contact_erased` directory event for a contact in that tenant qualifies its
guest conversations across all ownership epochs. The editable contact source
does not qualify a conversation. Apply processes
batches inside that transaction. The command reports counts on success and a
fixed error with a nonzero exit code on failure; it does not print note contents,
identities or object keys. After a successful apply, a second preview should
report zero affected rows. This repair does not call object storage. If the
preview reports any attachment rows, arrange a private inventory of the affected
object keys before applying the repair, then remove those objects separately. This release
does not yet upload buyer attachments.

## Provider cancellation reconciliation

Member removal cancels Stripe subscriptions before pseudonymization in
[`core/server/usecases/members.ts`](../core/server/usecases/members.ts). The
Stripe adapter performs immediate provider cancellation and treats missing or
already canceled subscriptions as settled
([`adapters/payment/stripe.ts`](../adapters/payment/stripe.ts)). The retention
and retry behavior is documented in
[`docs/member-erasure.md`](member-erasure.md).

Cancellation failures do not block erasure. The response includes
`subscriptionCancellations`, the server logs failures with the
`[member-removal]` prefix, and the staff panel names provider subscription IDs
that returned `failed`. These records are not durable by themselves: the server
uses `process.stderr.write` for a short-retention runtime log, the response is
seen once, and the panel warning is transient component state overwritten by
the next successful removal (`apps/server/src/composition.ts:472`,
`apps/web/src/features/home/members/MembersPanel.tsx:56-76`). Configure a log drain and alert for `[member-removal]`, and capture failures from
the response array or panel warning when they occur.

Also alert on `[stripe-webhook] ignored ... reason=ownership conflict`
and on `[payment-webhook-rejected]` (a paid checkout that could not be recorded),
and follow the recovery steps in [`docs/payments.md`](payments.md).

The `already_canceled` outcome is also an operational risk. The Stripe adapter
maps `resource_missing` and every 404 to that outcome, although either can mean
a stale subscription ID or credentials for the wrong Stripe account, and the
staff panel warns only for `failed`
(`adapters/payment/stripe.ts:26-33`,
`apps/web/src/features/home/members/MembersPanel.tsx:69-76`). Surface
`already_canceled` provider IDs in the staff panel too and check them directly
in the intended Stripe account.

Re-running the same removal is the retry. The flow ignores local subscription
status, so tombstoned members and locally canceled rows are retried. The fake-adapter smoke does not exercise provider cancellation; verify this path with controlled provider test fixtures.

Run this periodic safety-net query:

```sql
select s.id, s.provider_subscription_id, s.member_id
from member_subscriptions s
join members m on m.id = s.member_id and m.tenant_id = s.tenant_id
where m.deleted_at is not null
  and s.provider = 'stripe'
  and s.provider_subscription_id is not null;
```

The query has no provider-cancellation completion discriminator and grows with
every erased member, because local erasure marks every subscription canceled
regardless of the provider result. It is not a worklist. Use the response array,
panel warning, and `[member-removal]` alert as the primary failure signals; use
this SQL periodically to catch missed signals. For every row, check whether the
subscription is still active in Stripe. If it is, re-run member removal. This
reconcile pass must complete before the next billing cycle.

If provider cancellation fails and a late `invoice.paid` arrives:

- the erased member continues to be charged;
- the webhook flips the local subscription from `canceled` back to `active`,
  undoing the erasure transaction's local cancel;
- it creates or renews the product grant for the tombstoned member; and
- it appends a new paid order after the erasure date with the retained company
  name, address, postal code, city, and NIP copied from the previous order.

The webhook finds the unchanged `provider_subscription_id`, sources billing
from `previousOrder?.billing`, and calls `renewSubscriptionPeriod`
(`core/server/usecases/stripe-webhook.ts:399-442`,
`core/server/usecases/subscription-lifecycle.ts:140-196`,
`core/domain/commerce.ts:83-95`). The member row remains tombstoned and its auth
user remains severed, so nobody can log in with the restored grant. Because the
grant is restored, `listPaidOrdersWithoutGrant` remains empty and does not
surface the incident.
