# Durable send ownership (design note)

All paths are relative to `app/`.

## 1. Invariant

New tenant send rows record ownership at insert, including a recorded address-only send with both owner IDs null.
Null-tenant outbox mail leaves the ownership columns null. Person-scoped lists match recorded IDs, exclude recorded
address-only rows and may include a masked legacy current-address match. Erasure marks attributed sends and
sends with qualifying address or consent evidence. Reads also mask erased recorded owners and sends with applicable
durable evidence, without comparing clocks.

## 2. Columns (additive, nullable, no new enum)

On `email_outbox` and on `campaign_sends`:

| column | type | meaning |
|---|---|---|
| `owner_member_id` | text null | member the mail was for; composite FK `(tenant_id, owner_member_id)` → `members(tenant_id, id)` |
| `owner_contact_id` | text null | marketing contact the mail was for; composite FK `(tenant_id, owner_contact_id)` → `marketing_contacts(tenant_id, id)` |
| `owner_recorded_at` | timestamptz null | read only as null / not null: not null = ownership was recorded (both owner ids may be null = address-only mail); null = owner unknown |
| `redacted_at` | timestamptz null | read only as null / not null: erasure marker |

- No ownership epoch: the owner is fixed at queue time and never re-derived, so no epoch is needed.
- Erasure clears `campaign_sends.member_id` and tombstones the address only for sends to the member's current address.
  The member is pseudonymized rather than deleted, so the `ON DELETE SET NULL` action does not run.
  The owner columns are separate because they are written once at `claimRecipient` and never cleared; pseudonymous ids
  survive pseudonymization and are independent of the legacy member and contact links.
- Owner data never goes into `email_outbox.payload`: 0.49.0 parses payloads with strict schemas (`m2m-transactional` is
  `.strict()`), so a new payload key would make its dispatcher fail the row.
- `member_events` gets no column and no payload change: the `email-sent` payload stays the strict five-key shape
  (`core/domain/member-event.ts`); the row's `member_id` already is the owner once attribution is fixed (section 3).
- Indexes, per table: `(tenant_id, owner_member_id, created_at, id) where owner_member_id is not null` and
  `(tenant_id, owner_contact_id, created_at, id) where owner_contact_id is not null` (person-scoped reads, erasure
  update). No index on the markers. Plain `CREATE INDEX` (migration-lint forbids `CONCURRENTLY`); the columns are all
  null at migration time, so the build is one table scan.

## 3. How each write path gets its owner

`EmailOutboxEnqueueInput` accepts explicit nullable owner IDs or an address HMAC. Tenant enqueue is serialized with
erasure. Address-based enqueue repeats the active hard-bounce, complaint and erasure suppression check and applies
[the relationship check after a recorded member erasure](../docs/member-erasure.md#transactional-m2m-after-erasure).
`resolveAddressOwner` records one normalized live member match, or the address
contact's linked member if no live member matches. Multiple live matches produce no member owner. The address
contact must have neither a `contact_erased` directory event nor a legacy tombstone address and must be unlinked
or linked to the resolved member. The contact's source and archive state are not consulted. For other explicit
member sends, the outbox can resolve the member's contact; consent confirmation follows the narrower rule below.

| path | owner |
|---|---|
| order notices: `order-shipped` (adapters/db/order-fulfilment.ts), `order-sold-out-refund` (stripe-webhook.ts `enqueueSoldOutRefundEmail`), staff refund buyer notice (adapters/db/refund-job-queue.ts) | `orders.member_id` of the locked order; contact = the member's contact |
| welcome/sign-in: `welcome-sign-in` via `queueEnrollmentWelcome` (fulfill-enrollment.ts) | the enrolled member; contact resolved at enqueue |
| subscription notices: `subscription-payment-failed` and `subscription-ended` (stripe-webhook.ts) | the subscriber; contact resolved at enqueue |
| platform auth mail (`createPlatformAuthSendLog.queue`, adapters/auth/create-auth.ts `send`) | the tenant member of the auth user when known, else `{null, null}`; null-tenant rows: no owner columns |
| community notifications (adapters/notifications/email.ts) | new `NotificationDeliveryContext.recipientMemberId`, set where `recipientEmail` is set (notification-fanout.ts, direct-messages.ts) |
| M2M transactional (m2m-transactional-email.ts `sendM2mTransactionalMessage`) | resolve by address at enqueue; both IDs null means address-only |
| staff/operator mail (stock-low, reputation-alert, order-out-of-stock, payment-event rejections, erasure-request alert, support) | `{null, null}` with `owner_recorded_at` set: address-only, never person-scoped |
| marketing consent confirmation (marketing-email.ts, marketing-signup-forms.ts) | verify an explicitly supplied member is live and its normalized address matches; a mismatch records an address-only confirmation without rejecting the consent. Otherwise record an unlinked address contact or one linked to the verified member |
| campaign broadcast sends (`campaignTickExecution` → `enqueueMarketingMessagesExecution`) | contact mode: snapshot `contactId` + `memberIdSnapshot`; member mode: the audience member + its contact |
| API marketing sends (`sendMarketingMessages`) | address-only requests, including skipped sends, record the consent member and contact only when that member is the sole live holder of the send address and its non-erasure contact is linked to them. Otherwise both owner IDs stay null. |

`CampaignSend` (core/domain/marketing-email.ts) gains `ownerMemberId`, `ownerContactId` (nullable, optional);
`claimRecipient` writes them and `owner_recorded_at`; `update` writes delivery fields only. Campaign claims and tenant
outbox enqueue persist `redacted_at` under the tenant erasure lock when the shared decision already masks the row.
Signup takes that lock before its address and contact locks. Enrollment and payment operations that can enqueue mail take the same lock before changes to member or order rows.

Member events: `appendEmailSentMemberEvents` appends `email-sent:<kind>:<sendId>:<memberId>` only for a recorded
member. Settlement reads the owner from the updated row. Transactional settlement uses the owned-only predicate;
campaign settlement uses the shared SQL predicate. A marker or erased recorded owner gives the event a fixed kind
subject. Platform-auth settlement always uses its auth kind. The timeline carries no recipient.

## 4. Erasure

`markOwnerSendsRedacted` and `markSendsByAddressOrConsent` run with the tenant erasure lock in `pseudonymize`,
before the legacy campaign recipient changes. They set `redacted_at` only where it is null. The owned match uses
`owner_member_id` or a contact erased in that transaction. The indirect match marks owner-less transactional sends
at the normalized current address. Marketing sends match that address or a same-tenant consent linked to the erased
member if they have neither a recorded member owner nor another live send-time campaign member. That includes
owner-less and contact-only sends. Marketing sends newly marked by this match contribute send and provider IDs to
the delivery-event and SNS receipt scrub. Markers preserve attribution and survive consent deletion; retention
persists eligible missing markers before deleting referenced consent rows.

Marked campaign subjects and marked sent transactional subjects stored in the payload are replaced with fixed
kind values. Sending transactional subjects remain dispatchable; completion of a marked send neutralises its
stored subject as it moves to sent. Erasure cancels queued and failed transactional rows owned by the erased
member, or by an erased contact when no member owner is recorded, other than authentication mail and mail to the
workspace support address (see [member erasure](../docs/member-erasure.md));
cancelled `m2m-transactional` and `support-message` rows get the kind
label in the same transaction. The dispatcher cancels such a row the same way when it claims it again or
records a failed attempt. Erasure also strips delivery
address fields and personalisation text from applicable purchase payloads, drops pending marketing mail, and
replaces the stored subject of a sent linked buyer refund notice. The legacy campaign member match alone may change
the stored recipient: only a send to that member's current address is tombstoned and loses its campaign member link.

`sendRedaction` and `finishSendRedaction` give the workspace log, detail, CSV, person projections and machine reads
the same erasure decision. Address-based redaction hashes eligible recipients in one batch; the M2M filtered marketing
query uses the filter HMAC in SQL before pagination instead. Late SES feedback also uses the suppression
repository's address proof. This includes the retained HMAC of a contact with a `contact_erased` event or a legacy
tombstone address. Studio, M2M and CSV send reads and the backfill do not use this contact HMAC as address proof.
A live recorded member owner or live send-time campaign member takes precedence over indirect address proof for
send visibility. Blocking suppressions omit the plaintext email and raw metadata whenever the feedback address has
erasure evidence, even if the correlated send remains visible.

## 5. Existing rows (no guessing)

- Member send lists show recorded sends for the member. Contact lists include recorded sends for the contact, or
  for its linked member when no contact owner was recorded. The subject is masked when the contact's member no
  longer matches the recorded member, or when erasure applies. A masked contact entry has `subjectRedacted`, an
  placeholder recipient, null failure text and no detail link. Contact detail does not return it. Masked member
  list and detail also replace the recipient. Legacy rows appear only at the person's current address, and only if
  the campaign member or order buyer is unassigned or matches the person; admitted rows are always masked.
  Person-scoped list queries separate recorded-ID and legacy-recipient predicates. Workspace delivery detail and
  CSV keep the stored recipient.
- The member timeline retains legacy email events with a neutral kind label and `subjectRedacted`, even when the
  send address differs. It hides an event when the send records a different member or records no member owner.
  It masks an erased recorded owner.
- Workspace delivery log by address (`listPage`, `listByEmailAcrossKinds`): owner-less rows (ownership unknown or
  both owner IDs null) keep their content unless an erasure proof applies. Transactional proofs are a tombstone
  delivery address, an erased order buyer, or an address HMAC in `erased_member_imports.email_hmac` or
  `suppressions` (reason `erasure`). Marketing proofs are a tombstone send or legacy contact address, an erased
  campaign member, a `contact_erased` event for the send contact, a consent linked to an erased member, or the
  same HMAC proof. A recorded contact owner uses the directory event, not the legacy tombstone fallback.
  Consent and HMAC evidence do not mask a campaign send with a live send-time `member_id` or a recorded
  member owner. A contact-only assignment or a current contact-to-member link does not count. The HMAC can
  mask mail to a later holder of the address when the send has no member proof. Staff retain status, delivery
  and message type.
- Machine marketing lists exclude masked rows before applying the page limit when filtering by email. A masked
  marketing response has a neutral subject, `subjectRedacted`, the placeholder `redacted@anonymized.invalid`,
  and null `memberId`, `contactId`, `audienceSnapshotId`, `consentRowId`, `unsubscribeTokenId` and `idempotencySource`.
  A masked transactional response has the same placeholder recipient and null `failureMessage`; delivery events
  on both surfaces omit personal fields.
- Backfill `scripts/backfill-send-ownership.ts` (TypeScript, idempotent, batched by tenant and id, run after
  `db:migrate`; needs the HMAC key, so not SQL): sets owners only where provable: order notices via `buyerNoticeOrderId`
  → `orders.member_id` (including `welcome-sign-in` via `purchase.orderNumber`); `notification:<id>` rows whose outbox
  kind matches the rendered email kind and whose recipient member already existed when the notification was created;
  `campaign_sends` with non-null `member_id` / `contact_id`. The rendered kind is `direct-message` for `dm-message`,
  `thread-reply` for `dm-report`, and unchanged for the other supported kinds. Transactional backfill never records
  a contact. Only rows without a recorded timestamp can be linked. An unmarked legacy row can receive a marker
  from a linked erased owner, address HMAC or erased-member marketing consent. Only the send-time campaign
  `member_id` can override consent or address evidence for a legacy campaign send; contact-mode sends already
  copy that value from the audience snapshot. Live transactional buyers and notification recipients also
  override address evidence in the backfill. Backfill uses the contact's erasure event or legacy tombstone,
  never its staff-editable fields. Marketing rows without a recorded member owner or live send-time campaign
  member can be marked from erased-member consent or address HMAC evidence without changing ownership.
  Backfill neutralises stored subjects when adding a marker and repairs already-marked rows with an original subject
  without overwriting their marker. The `redacted` count includes both operations. `--apply` holds the tenant erasure
  lock for each batch; a dry run does not.

## 6. Migration and rollback

- `drizzle/0181_send_ownership.sql` adds nullable columns without defaults, four foreign keys and four partial indexes.
  It does not backfill data.
- A marker-unaware reader can parse the existing column and payload shapes and sees the neutral stored subject
  after erasure on marked campaign and sent transactional rows that store their subject. It does not implement
  person masking, marker attribution or read-time erasure evidence. Schema compatibility is not masking parity.
  Subject regressions use the 0.50.0 workspace subject projections after backfill and after send completion.
- Test against literal copies of the 0.49.0 shapes (pattern: adapters/db/staff-refunds-rollback.integration.test.ts):
  the `email_outbox`, `campaign_sends`, `member_events` column lists; the strict `email-sent` payload schema; the
  `emailOutboxPayload` kinds and the `m2m-transactional` strict payload; `campaignSendSchema`. Readers to cover:
  `claimBatch`/`markSent`/`correlateBySesMessageId`, campaign `findById`/`update`/`listByCampaign`/`listAll`,
  `createMemberEventRepository.listForMember`, `email-sends.ts` list/detail, scripts/marketing-e2e.ts raw SQL.

## 7. Tests

1. refund notice for buyer A queued; A changes address; B takes it; dispatch → event on A only; B's timeline
   and email tab show nothing; A's show it (redacted once A is erased).
2. M2M to a member's address → erase without address change → list, detail and CSV redacted; legacy M2M row
   with only the HMAC proof is already masked on read; applying backfill persists the marker on the eligible legacy row.
3. Address-only API marketing sends record A from a consent row only when A is the sole live holder and the
   address contact is linked to A. Erasing A masks its machine list/detail and event metadata.
4. Owned queued/sending/failed rows get `redacted_at`; a payload differs from before erasure only in the delivery
   address fields and personalisation text erasure strips where present, and for cancelled `m2m-transactional` and
   `support-message` rows in the subject, which carries the kind label at once. A sending row keeps its subject until
   completion; the stored subject and resulting event then carry the kind label. Queued and failed rows owned by the
   erased member, or by an erased contact when no member owner is recorded, are cancelled unless they are
   authentication mail or mail to the workspace support address.
5. Cross-tenant: same member id in two tenants; erasure marks only its tenant; owner FK rejects a cross-tenant owner.
6. Ambiguous address (two live members) → no member owner; a qualifying unlinked contact can be recorded.
   A contact-only owner is redacted via `owner_contact_id`.
7. Legacy: owner-unknown rows redacted or hidden per section 5; workspace log unchanged without proof; backfill
   idempotent and never assigns an owner without a provable link.
8. Rollback: 0.49.0-shaped inserts read as owner-unknown; new rows read and parse with the 0.49.0 copies; 0.49.0
   erasure, then roll-forward → redacted via the owner join.

## 8. Buyer timeline

The timeline reads member events. For an event linked to a send with a recorded owner, the recorded member must
match the requested member. Legacy events and erased recorded owners show a fixed kind label. The timeline carries
no recipient or rendered body.

## 9. Out of scope

Explicit member/contact targets for M2M requests, changing dispatch after address reassignment, a contact-only
erasure action, rewriting stored member events, and assigning person ownership to staff/operator mail.
