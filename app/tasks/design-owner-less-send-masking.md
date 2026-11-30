# Masking sends without a recorded owner

The [durable ownership rule](design-durable-send-ownership.md) separates delivery history, person attribution and erasure. Paths below are relative to `app/`.

## Proof and attribution

A send is **owner-less** when `owner_recorded_at` is null or both owner IDs are null. A marker or an erased recorded owner masks either send kind. Recorded contact owners use their `contact_erased` directory event. For an owner-less send, proof can also come from a stored tombstone recipient or the tenant address HMAC in `erased_member_imports` or an erasure suppression. An erased order buyer is transactional proof. An erased legacy campaign member, a legacy campaign contact with a `contact_erased` event or a tombstone address, or a same-tenant consent linked to an erased member are marketing proofs. A live marketing recipient recorded in `campaign_sends.member_id` rules out consent and HMAC evidence. Contact mode copies the member ID from the audience snapshot; a later contact link cannot change an earlier send's masking. The staff-editable `source` and archive fields do not establish contact erasure for send reads, owner resolution or backfill. The retained HMAC of an erased contact matched by address is proof for SES feedback correlation only. Studio, M2M and CSV reads and the send-ownership backfill do not use it.

Erasure evidence only masks; it does not assign an owner or control person-list inclusion. A legacy row may appear there, masked, under the separate current-address and legacy-member/order-buyer rules. A recorded address-only row is excluded. Address proof may mask owner-less operational mail or mail to a reused address; it never overrides a recorded owner. A durable marker still takes precedence.

## Shared masking decision

`sendRedaction(db, send, { recipientHmac })` in `adapters/db/email-send-ownership.ts` returns a SQL boolean. The marker and recipient tombstone checks are row-local. Related evidence is correlated by tenant and reference; address evidence is keyed by tenant and HMAC. The transactional buyer lookup resolves the order ID from the notice, including a scalar lookup for a staff refund, before probing the order by tenant and ID. The person-scope buyer exclusion uses the same lookup.

General send projections select both the redaction decision and eligibility for address evidence. `finishSendRedaction` hashes the still-unmasked recipients eligible for address evidence and completes HMAC checks in at most one batch query per selection. Person projections separately mask missing or mismatched attribution. The M2M marketing list filtered by email instead evaluates the supplied HMAC in SQL and excludes masked rows before applying the limit. The member timeline and transactional settlement use the owned-only predicate (`redacted_at` or erased recorded owner); the timeline masks legacy events separately.

`recordPreparation` skips subject and token writes when the SQL redaction predicate matches. Campaign `update` and outbox `markSent` still settle delivery; member events use the fixed kind label when masked and are only appended for recorded member owners. These settlement paths do not run batched HMAC completion. SES correlation checks the matched send, including the feedback-only address proof for owner-less sends. Correlated redacted feedback is scrubbed before persistence; complaints and hard bounces can still suppress by HMAC without a plaintext address or raw metadata.

## Durable markers

Erasure marks attributed rows and owner-less current-address rows, and marks owner-less marketing rows by same-tenant consent ID. Neither match marks a campaign send addressed to another live send-time member. It does not replace existing markers or assign ownership. Marketing address and consent matches use separate updates with their respective indexes. New tenant outbox rows and campaign claims persist a marker under the erasure lock when their available proof already calls for masking. Consent evidence retention and stale-pending cleanup do the same for unmarked owner-less sends linked to an erased member before deleting the consent row. The marker survives the foreign key clearing the consent link.

Marker writes at erasure replace the stored campaign subject and, for sent transactional rows that store a subject, its value with a fixed kind. Queued, sending and failed transactional subjects stay intact. The workspace delivery log, unscoped detail and CSV still record the stored delivery address. Person histories and their scoped CSV use a placeholder on masked rows; contact-scoped detail returns `not_found` and timeline events do not carry recipients. Machine projections use a placeholder and scrub related fields. See [Deliverability](../docs/deliverability.md#contact-campaign-snapshots) for the field contract.

## Reader matrix

`adapters/db/send-redaction-matrix.integration.test.ts` checks `masked`, `unmasked` and `absent` with persisted markers and again with read-time proof only. The two phases agree on masking, not on field equality across surfaces. The same test file exercises send-time recipient proof at read, claim, erasure, backfill and consent retention, and contact proof independently of editable source.

| Fixture | Workspace log, detail and CSV | Contact | Member history and timeline | Machine reads |
|---|---|---|---|---|
| F1: recorded address-only send with erased consent member | Masked | Absent | Absent | Marketing detail and unfiltered list masked; email filter excludes it |
| F2: F1 with address changed before erasure | Masked | Absent | Absent | Same as F1 |
| F3: erased recorded owner | Masked | List masked; detail absent | Masked | Detail masked; marketing email filter excludes it |
| F4: live recorded owner at address of erased prior holder | Unmasked | Unmasked | Unmasked | Unmasked |
| F5: legacy sends, with erasure markers or HMAC fallback after clearing them | Masked | List masked; detail absent | Masked | Detail masked; marketing email filter excludes it |
| F6: recorded address-only without proof | Unmasked | Absent | Absent | Unmasked |

No additional schema is needed. The idempotent send-ownership backfill can persist eligible legacy markers while proof exists, including on recorded address-only marketing rows with an erased-member consent link. It cannot recover consent proof after that link has been cleared.
