# Durable send ownership (design note)

Base: branch `run-contact-sends-owner` (staging + PR #512).
All paths are relative to `app/`.

## 1. Invariant

Every send row records, in the transaction that queues it, the member and/or contact it was meant for (or that it was
meant for an address only). Person-scoped send lists match recorded owners only by recorded IDs. Owner-unknown rows
are matched to the person's current address, subject to known ownership exclusions, and shown masked. Erasure sets a
redaction marker on the owner's rows inside the erasure transaction, and reads also mask an erased recorded owner
without comparing clocks.

## 2. Columns (additive, nullable, no new enum)

On `email_outbox` and on `campaign_sends`:

| column | type | meaning |
|---|---|---|
| `owner_member_id` | text null | member the mail was for; composite FK `(tenant_id, owner_member_id)` → `members(tenant_id, id)` |
| `owner_contact_id` | text null | marketing contact the mail was for; composite FK `(tenant_id, owner_contact_id)` → `marketing_contacts(tenant_id, id)` |
| `owner_recorded_at` | timestamptz null | read only as null / not null: not null = ownership was recorded (both owner ids may still be null = address-only mail); null = owner unknown (legacy row, or written by 0.49.0 during a rollback window) |
| `redacted_at` | timestamptz null | read only as null / not null: erasure marker |

- No ownership epoch: the owner is fixed at queue time and never re-derived, so no epoch is needed.
- Erasure clears `campaign_sends.member_id` and tombstones the address only for sends to the member's current address.
  The member is pseudonymized rather than deleted, so the `ON DELETE SET NULL` action does not run.
  The owner columns are separate because they are written once at `claimRecipient` and never cleared; pseudonymous ids
  are not personal data, and members/contacts are never hard-deleted (no `delete(members|marketingContacts)` in adapters).
- Owner data never goes into `email_outbox.payload`: 0.49.0 parses payloads with strict schemas (`m2m-transactional` is
  `.strict()`), so a new payload key would make its dispatcher fail the row.
- `member_events` gets no column and no payload change: the `email-sent` payload stays the strict five-key shape
  (`core/domain/member-event.ts`); the row's `member_id` already is the owner once attribution is fixed (section 3).
- Indexes, per table: `(tenant_id, owner_member_id, created_at, id) where owner_member_id is not null` and
  `(tenant_id, owner_contact_id, created_at, id) where owner_contact_id is not null` (person-scoped reads, erasure
  update). No index on the markers. Plain `CREATE INDEX` (migration-lint forbids `CONCURRENTLY`); the columns are all
  null at migration time, so the build is one table scan.

## 3. How each write path gets its owner

Port change: `EmailOutboxEnqueueInput` (core/server/ports.ts) gains `owner: { memberId: string | null; contactId: string | null } | { addressHmac: string }`
(a TypeScript union, not a DB enum). `createEmailOutboxRepository.enqueue` (adapters/db/email-outbox.ts) writes the
owner columns and `owner_recorded_at = now` in its insert. Address-based enqueue repeats the active hard-bounce,
complaint and erasure suppression check, resolves ownership and inserts under the tenant erasure lock. A lifted
suppression does not block the enqueue. `resolveAddressOwner(tx, tenantId, address)`
in adapters/db/email-send-ownership.ts checks for exactly one live member
(`deleted_at is null`, `lower(btrim(email))` match) → member; more than one → none (ambiguous, `members` has no unique
email); contact = the `marketing_contacts` row with that email and `source <> 'erasure'`, its id; if it has a
`member_id` and no member matched, that member. When an explicit member owner has no contact ID, the outbox
resolves the member's linked contact for any mail kind.

| path | owner |
|---|---|
| order notices: `order-shipped` (adapters/db/order-fulfilment.ts), `order-sold-out-refund` (stripe-webhook.ts `enqueueSoldOutRefundEmail`), staff refund buyer notice (adapters/db/refund-job-queue.ts) | `orders.member_id` of the locked order; contact = the member's contact |
| welcome/sign-in: `welcome-sign-in` via `queueEnrollmentWelcome` (fulfill-enrollment.ts) | the enrolled member; contact resolved at enqueue |
| subscription notices: `subscription-payment-failed` and `subscription-ended` (stripe-webhook.ts) | the subscriber; contact resolved at enqueue |
| platform auth mail (`createPlatformAuthSendLog.queue`, adapters/auth/create-auth.ts `send`) | the tenant member of the auth user when known, else `{null, null}`; null-tenant rows: no owner columns |
| community notifications (adapters/notifications/email.ts) | new `NotificationDeliveryContext.recipientMemberId`, set where `recipientEmail` is set (notification-fanout.ts, direct-messages.ts) |
| M2M transactional (m2m-transactional-email.ts `sendM2mTransactionalMessage`) | the API has no target field, so ownership is resolved by address at enqueue: the person holding the address when the integration asked; none → address-only |
| staff/operator mail (stock-low, reputation-alert, order-out-of-stock, payment-event rejections, erasure-request alert, support) | `{null, null}` with `owner_recorded_at` set: address-only, never person-scoped |
| marketing consent confirmation (marketing-email.ts, marketing-signup-forms.ts) | the consent row's `member_id` and its contact; if it has no member, contact by address |
| campaign broadcast sends (`campaignTickExecution` → `enqueueMarketingMessagesExecution`) | contact mode: snapshot `contactId` + `memberIdSnapshot`; member mode: the audience member + its contact |
| API marketing sends (`sendMarketingMessages`) | address-only requests, including skipped sends, record the consent member and contact only when that member is the sole live holder of the send address and its non-erasure contact is linked to them. Otherwise both owner IDs stay null. |

`CampaignSend` (core/domain/marketing-email.ts) gains `ownerMemberId`, `ownerContactId` (nullable, optional);
`claimRecipient` writes them and `owner_recorded_at`; `update` writes delivery fields only. Signup takes the tenant
erasure lock before its address and contact locks.

Member events: `appendEmailSentMemberEvents` (adapters/db/member-events.ts) takes `ownerMemberId: string | null` instead
of `recipient` and appends one event for that member (same id format `email-sent:<kind>:<sendId>:<memberId>`), or none
when the owner is null or unknown. Callers (`markSent`, `createPlatformAuthSendLog.settle`, campaign `update`) read the
owner from the row they just updated (`returning`). If the row has `redacted_at`, the event `subject` is the kind label
(`row.kind` / campaign name), so no erased subject enters a new append-only row.

## 4. Erasure

New `markOwnerSendsRedacted(tx, tenantId, { memberId, contactIds, at })` in adapters/db/email-send-erasure.ts sets
`redacted_at = at` on `email_outbox` and `campaign_sends` rows of that tenant where `redacted_at is null` and
(`owner_member_id = memberId` or `owner_contact_id = any(contactIds)`). Called from `pseudonymize`
(adapters/db/repositories.ts) in its transaction, after `eraseMarketingMemberContact`, which returns the ids of the
contacts it erased (it nulls `marketing_contacts.member_id`, so the ids are collected there). The marker update touches only
`redacted_at`. Erasure still strips the same delivery address fields and personalisation text from outbox payloads;
no other payload fields change except the stored subject of a sent buyer refund notice, which is replaced with its
message type. Subjects of queued, sending or failed transactional rows stay intact. The dispatcher can still use the
existing payload format. `eraseMemberSendSubjects` and pending marketing cancellation stay as they are.

Immediately after `markOwnerSendsRedacted`, `markOwnerlessSendsRedacted` marks owner-less sends to the member's
current address in both tables and owner-less campaign sends linked to the member's consent. This preserves the
decision if retention deletes the consent row. The marker changes neither attribution nor delivery data. The stored campaign subject is
rewritten only when the member matches `campaign_sends.member_id`; the current address is tombstoned only in that set.

`sendRedaction` and `finishSendRedaction` apply one rule across the workspace log, detail, CSV, person history and
machine reads. A marker or erased recorded owner masks the subject. Owner-less sends also mask on durable evidence,
listed in section 5. For an unfiltered read, `finishSendRedaction` hashes the pending addresses and batches their proof
lookup. The timeline masks erased owned sends and legacy copied subjects; recorded sends without the requested
member as owner stay excluded. An API marketing attempt skipped because of erasure stores the neutral subject label.

## 5. Existing rows (no guessing)

- Member send lists show recorded sends for the member. Contact lists include recorded sends for the contact, or
  for its linked member when no contact owner was recorded. The subject is masked when the contact's member no
  longer matches the recorded member, or when erasure applies. A masked contact entry has `subjectRedacted`, an
  empty recipient, null failure text and no detail link. Contact detail does not return it. Legacy rows appear only
  at the person's current address, and only if the campaign member or order buyer is unassigned or matches the
  person. Person-scoped list queries separate the recorded-ID and legacy-recipient predicates.
- The member timeline retains legacy email events with a neutral kind label and `subjectRedacted`, even when the
  send address differs. It hides an event when the send records a different member or records no member owner.
  It masks an erased recorded owner.
- Workspace delivery log by address (`listPage`, `listByEmailAcrossKinds`): owner-less rows (ownership unknown or
  both owner IDs null) keep their content unless an erasure proof applies. Transactional proofs are a tombstone
  delivery address, an erased order buyer, or an address HMAC in `erased_member_imports.email_hmac` or
  `suppressions` (reason `erasure`). Marketing proofs are a tombstone send or contact address, an erased campaign
  member or linked contact, a consent linked to an erased member, or the same HMAC proof. The HMAC can mask
  owner-less mail to a later holder of the address but never overrides a live recorded owner. Staff retain status,
  delivery and message type.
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
  a contact. The command marks redacted rows when it finds an erased backfilled owner, an HMAC proof, or consent
  evidence of an erased member on an owner-less marketing send. Erasure marking never infers an owner.
  `--apply` holds the tenant erasure lock for each batch; a dry run does not.

## 6. Migration and rollback

- Provisional `drizzle/0176_send_ownership.sql` (the next number after staging's last migration); renumber at rebase if
  staging takes it. `ALTER TABLE … ADD COLUMN` (nullable, no default), the four FKs, four partial indexes; no backfill
  in SQL, no data change.
- Rollback to 0.49.0: forward-only; its migrator applies nothing (journal fence). 0.49.0 selects explicit drizzle
  columns, so it ignores the new ones; its inserts leave them null (= owner unknown); its erasure sets no marker (owner-
  state join covers it); its dispatcher attributes `email-sent` by address again for the rollback window (known gap).
- Test against literal copies of the 0.49.0 shapes (pattern: adapters/db/staff-refunds-rollback.integration.test.ts):
  the `email_outbox`, `campaign_sends`, `member_events` column lists; the strict `email-sent` payload schema; the
  `emailOutboxPayload` kinds and the `m2m-transactional` strict payload; `campaignSendSchema`. Readers to cover:
  `claimBatch`/`markSent`/`correlateBySesMessageId`, campaign `findById`/`update`/`listByCampaign`/`listAll`,
  `createMemberEventRepository.listForMember`, `email-sends.ts` list/detail, scripts/marketing-e2e.ts raw SQL.

## 7. Tests

1. refund notice for buyer A queued; A changes address; B takes it; dispatch → event on A only; B's timeline
   and email tab show nothing; A's show it (redacted once A is erased).
2. M2M to a member's address → erase without address change → list, detail and CSV redacted; legacy M2M row
   with only the HMAC proof redacted after backfill.
3. Address-only API marketing sends record A from a consent row only when A is the sole live holder and the
   address contact is linked to A. Erasing A masks its machine list/detail and event metadata.
4. Owned queued/sending/failed rows get `redacted_at`; each payload differs from before erasure only in the delivery
   address fields and personalisation text erasure already strips. Subjects stay intact in outbox payloads; the
   resulting event carries the kind label.
5. Cross-tenant: same member id in two tenants; erasure marks only its tenant; owner FK rejects a cross-tenant owner.
6. Ambiguous address (two live members) → no owner; contact-only owner redacted via `owner_contact_id`.
7. Legacy: owner-unknown rows redacted or hidden per section 5; workspace log unchanged without proof; backfill
   idempotent and never assigns an owner without a provable link.
8. Rollback: 0.49.0-shaped inserts read as owner-unknown; new rows read and parse with the 0.49.0 copies; 0.49.0
   erasure, then roll-forward → redacted via the owner join.

## 8. Buyer timeline (slice 2, option 1)

Entries come only from `email_outbox` / `campaign_sends` rows with `owner_member_id` = buyer or `owner_contact_id` =
buyer's contact (two index ranges per table, no address match), plus provably backfilled rows; redacted rows show the
kind label. Owner-unknown history is not on the buyer timeline; staff find it in the workspace log by address.

## 9. Out of scope

Optional `memberId`/`contactId` target on the M2M API; queued mail still delivered to an address someone else now
holds (delivery, not attribution); a contact-only erasure path (none today; it must call `markOwnerSendsRedacted`);
rewriting existing `member_events` rows; ownership of staff/operator mail; retention purge; the stale visual goldens
.
