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
follow the same member-erasure selection as live orders.

`MemberErasurePort.pseudonymize` then runs. The implementation in
`adapters/db/repositories.ts` performs one transaction that:

- records the erasure in `erasedMemberImports`;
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
  like the billing fields, and the copy collected by Stripe on the Checkout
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
- replaces rendered subjects of the member's campaign sends with the campaign
  name or a neutral campaign label. Sends to the member's current address use
  the tombstone address. Sends to prior addresses keep their delivery
  correlation. The member's rendered marketing outbox payloads are purged;
- permanently skips queued and failed transactional rows below the dispatch
  attempts cap for the member's address and linked contact addresses
  in the same workspace. The worker and erasure compare normalized recipients.
  The database records `status = failed`, `attempts = 2147483647`,
  `last_error = suppressed`, `last_error_code = suppressed` and a `skipped`
  event with reason `suppressed:erasure`. Claimed `sending` rows, sent rows,
  exhausted failures and direct platform auth logs are not swept. Suppression
  is checked during send preparation and before any later retry; a message can
  still be delivered if the final suppression check finished before erasure
  committed. A provider submission cannot be recalled. The subject of a sent
  refund notice is replaced with its message type;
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

Delivery views apply redaction when they read sends owned by an erased member,
linked to an erased contact, or addressed to an erasure placeholder. Lists and
send details use the campaign name or a neutral message label. Detail events
omit personal fields such as headers and recipient addresses. The member
overview timeline also substitutes message types for copied email subjects.
See [Deliverability](deliverability.md#contact-campaign-snapshots).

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

## Consent-evidence retention policy

Consent evidence rows currently retain their original `userId` and plaintext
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

Erasure keeps one active suppression per original member or linked contact
address, keyed by a tenant-scoped HMAC without plaintext address or provider
metadata. Each erased contact keeps its original HMAC and receives its own
`deleted-…@anonymized.invalid` placeholder. An active complaint remains
permanent; otherwise the active reason at erasure is `erasure`. A complaint
from an attested import or verified SES feedback supersedes an active `erasure`
entry without restoring the address or provider metadata.

Staff can lift an `erasure` suppression explicitly. Creating a new live member
for the same address also closes an active `erasure` entry with `lifted_by = rejoin`
in the member-creation transaction. Creation does not lift an active complaint
or hard-bounce suppression; marketing signup and consent do not lift any
suppression. A lift restores neither the erased identity nor withdrawn consent.
Permanently skipped messages are not requeued.

Before dispatching a transactional message, the outbox finds the latest erasure
of the workspace's normalized recipient address. It uses the latest of
`erased_member_imports.erased_at`, an erased marketing contact's `archived_at`
(or `updated_at` if it was not archived), and the creation time of an `erasure`
suppression, including lifted entries. A message queued at or before that time
is permanently skipped with `suppressed:erasure`, even if the suppression was
lifted or the address now belongs to another member. The historical suppression
lookup uses an index on `(tenant_id, email_hmac)` that includes lifted entries.

For new transactional API requests and outbox messages queued after the erasure,
an active `erasure` suppression does not block mail if a live member in the same
workspace currently has the same normalized address. Member creation dates do
not affect this exception. It does not apply to complaints, hard bounces, or
marketing sends.

### Reconcile historical suppressions

Run from `app/` with `DATABASE_URL` set for the intended database. Both modes
report counts in one JSON line with a `mode` field and never print the key or
addresses. The default is a dry run across workspaces; append
`--tenant <tenant-id>` to scope either command to one workspace. Only `--apply`
writes changes. Do not run `--apply` alongside a bulk workspace import.

Both modes use recorded HMACs from `erased_member_imports` and marketing contacts
with source `erasure`. They leave active complaints, hard bounces and erasure
suppressions in place and honor explicit staff and rejoin lifts at or after the
latest recorded erasure. They count identified live members as `liveMember` and
leave those candidates untouched. Repeated application does not duplicate
protections.

**Reduced mode (`mode: reduced`).** Dry run without `SECRETS_MASTER_KEY`:

```bash
env -u SECRETS_MASTER_KEY pnpm exec tsx scripts/reconcile-erasure-suppressions.ts
```

Apply after reviewing the dry-run counts:

```bash
env -u SECRETS_MASTER_KEY pnpm exec tsx scripts/reconcile-erasure-suppressions.ts --apply
```

Reduced mode identifies live members only through a marketing contact's stored
`email_hmac` and `member_id` linking to a non-deleted member in the same
workspace. For other eligible candidates it replaces an active `manual` or
`unsubscribe_global` suppression with `erasure`. It does not add a suppression
where none is active: it counts otherwise eligible candidates without an active
suppression as `needsKey` and leaves them untouched. The dispatch-time erasure cutoff still
skips mail queued at or before the recorded erasure. Without an active
suppression, the erasure does not block new transactional mail until a full-mode
run creates one.

**Full mode (`mode: full`).** Use an environment that already holds the running
application's `SECRETS_MASTER_KEY`, such as a self-hosted server shell with the
application environment loaded. Both variables must already be exported. Dry run:

```bash
printenv SECRETS_MASTER_KEY >/dev/null && pnpm exec tsx scripts/reconcile-erasure-suppressions.ts
```

Apply after reviewing the dry-run counts:

```bash
printenv SECRETS_MASTER_KEY >/dev/null && pnpm exec tsx scripts/reconcile-erasure-suppressions.ts --apply
```

Full mode hashes a snapshot of live member addresses once per workspace. For
other eligible candidates, it creates missing erasure suppressions and replaces
active `manual` or `unsubscribe_global` suppressions. Before any writes, `--apply`
samples up to 20 contacts with a stored address and HMAC per selected workspace,
excluding erased contacts. If a nonempty sample has no HMAC matching the supplied
key, the command exits with code 1 and `hmac-key-mismatch` without writing
changes. A workspace with no eligible contacts cannot be checked this way.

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
column still contains the original text. There is no product surface for true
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

## Out of scope and known gaps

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
not part of this flow. The operational retry and reconciliation procedure is in
the [go-live checklist](go-live-checklist.md#15-provider-side-subscription-cancel-on-member-removal).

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
