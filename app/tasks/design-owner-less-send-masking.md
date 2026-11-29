# Masking sends without a recorded owner (design note, follow-up to design-durable-send-ownership.md)

Paths are relative to `app/`. Goal: every reader (Studio log, detail, CSV export and the machine API) applies the same
masking to sends without a recorded owner, including a contact-less send whose address changed before erasure; the
documentation states the same rule.

## 1. Rule (one sentence)

A send is **owner-less** when `owner_recorded_at is null` or both `owner_member_id` and `owner_contact_id` are null, and an
owner-less send is masked when durable evidence ties the row itself to an erasure (its `redacted_at` is set; its
`consent_row_id` points at a `marketing_consents` row whose `member_id` is a member with `deleted_at`; its stored address
is a `deleted-…@anonymized.invalid` tombstone; its legacy `campaign_sends.member_id`/`contact_id` or order buyer is
erased; or the HMAC of its stored address is in `erased_member_imports.email_hmac` / `suppressions` reason `erasure`),
and that evidence only masks: it never writes owner ids and never puts the row on any person-scoped list.

Over-masking accepted (decided): HMAC proof also masks owner-less operational mail (for example staff alerts) to an
erased address, and both tables follow the same rule. Staff keep status, delivery data and message type.

## 2. One masking function

Module `adapters/db/email-send-ownership.ts`, replacing `emailSendOwnerRedacted`, `legacyMarketingSendErasure`,
`legacySendRedactionFor` and, in `marketing-repositories.ts`, `marketingMessageRedacted` / `marketingAddressProofApplies`:

- `sendRedaction(db: Db, send: typeof emailOutbox | typeof campaignSends, options?: { recipientHmac?: string })`
  returns `{ redacted: SQL<boolean>; addressProofPending: SQL<boolean> }`.
  Inputs: the table only, plus the HMAC of the filter address when the caller filters by one.
  Shape: `redacted_at is not null`
  `or (owner_recorded_at is not null and (exists erased owner member or exists erasure-source owner contact))`
  `or (ownerless and (tombstone(address) or exists erased legacy member/contact/order buyer`
  `or [campaign_sends only] exists (marketing_consents c join members m on tenant+id = c.member_id where c.id = consent_row_id and m.deleted_at is not null)`
  `or [recipientHmac given] exists erasedAddressHmacProofs(recipientHmac)))`.
  Every proof is a correlated `EXISTS` on tenant + id, so the function needs no caller joins and fits list, detail,
  export, M2M and timeline queries. The `buyerNoticeOrderId` join moves inside the order-buyer subquery.
  `addressProofPending = ownerless and not redacted and recipientHmac is absent`.
- `finishSendRedaction(db, hmac, tenantId, rows, recipient)` is `sendAddressRedactionFor` renamed. It hashes only rows whose
  `addressProofPending` is true (one batch query) and returns `(row) => boolean`. Final masked =
  `redacted || finished(row)`. The two always go together, and no reader computes masking any other way.

Readers and how each one switches:

| reader | file / function | change |
|---|---|---|
| Studio delivery log list, CSV export (`email-send-observability.ts` → `listPage`), log by address (`listByEmailAcrossKinds`) | `adapters/db/email-sends.ts` `transactionalRows`, `marketingRows` | `subjectRedaction` = `sendRedaction().redacted` OR person rules (owner-unknown on a person scope, contact mismatch); select `addressProofPending`; replace `legacySendRedactionFor` with `finishSendRedaction`; pass `recipientHmac` when `query.recipient` is set. Drop the `members`/`marketingContacts` legacy joins |
| send detail (`findById`, also feeds M2M transactional `getM2mTransactionalMessage`) | same `detail()` | none beyond the rows above; contact-scoped masked detail stays `not_found` |
| contact card, member history (`listForMember`) | same, with `person` | same code; recorded owner-less rows stay excluded by `personSendFilter` |
| member timeline / overview | `adapters/db/member-events.ts` `timelineSend` | `redacted: sendRedaction(db, send).redacted` (owned rows never need address proofs) |
| M2M marketing detail + unfiltered list | `adapters/db/marketing-repositories.ts` `marketingMessageRows`, `projectMarketingMessages` | select both columns; `finishSendRedaction` instead of `sendAddressRedactionFor` |
| M2M marketing list filtered by email | same `listPage` | `sendRedaction(db, campaignSends, { recipientHmac })` and `not redacted` before the limit; no app-side step |
| writers that skip redacted rows | `recordPreparation`, campaign `update` (`marketing-repositories.ts`), `markSent` (`email-outbox.ts:323`) | use `.redacted`, so an owner-less erased row never gets a new subject or an event with a real subject |

## 3. What erasure writes

New `markOwnerlessSendsRedacted(tx, tenantId, { memberId, email, at })` in `adapters/db/email-send-erasure.ts`, called by
`pseudonymize` (`adapters/db/repositories.ts`) directly after `markOwnerSendsRedacted` and before
`eraseMemberSendSubjects` tombstones addresses, under the tenant erasure lock that is already held. It sets `redacted_at = at`
on owner-less rows of both tables where `redacted_at is null` and (`lower(btrim(address)) = normalized current email`
or, for `campaign_sends`, `consent_row_id in (select id from marketing_consents where tenant_id = ? and member_id = ?)`).
The consent link must be written at erasure because consent-evidence retention later deletes `marketing_consents`
rows and the FK then nulls `consent_row_id`. After that, reads check only null / not null and existence, never a clock.
The read-side consent and HMAC proofs stay for erasures done before this change or by 0.49.0 during a rollback window.

## 4. Table-driven test

New `adapters/db/send-redaction-matrix.integration.test.ts`: one fixture set × every reader, each reader wrapped to
return `masked | unmasked | absent`. Masked projections use a neutral subject and `subjectRedacted`. Studio and
transactional API projections set `failureMessage` to null. Machine projections use the placeholder address;
marketing also sets the six fields listed below to null. Detail events omit personal fields. Run the matrix twice:
after `pseudonymize` calls `markOwnerlessSendsRedacted`, then with each `redacted_at` set to null to check the
`sendRedaction` and `finishSendRedaction` fallbacks. CSV is checked through the export use case.

Fixtures: **F1** recorded owner-less API marketing send, consent → A, A sole holder without a contact, A erased.
**F2** same, but A changes address before erasure. **F3** recorded owner A (one outbox row, one campaign row), A erased.
**F4** live recorded owner B at an address whose earlier holder was erased (HMAC proof present). **F5** legacy
outbox + campaign rows (`owner_recorded_at` null), the only proof is the HMAC. **F6** control: address-only, no proof.

| fixture | Studio list / detail / CSV / by-address | contact card (list / detail) | member history | timeline | M2M detail / list | M2M list `email=` original |
|---|---|---|---|---|---|---|
| F1 | masked | absent | absent | absent (no event) | masked | absent |
| F2 | masked | absent | absent | absent | masked | absent |
| F3 | masked | masked, recipient '' / not_found | masked | masked label | masked | absent |
| F4 | unmasked | unmasked (B) | unmasked (B) | unmasked | unmasked | unmasked |
| F5 | masked | current holder: masked / not_found | current holder: masked | label | masked | absent |
| F6 | unmasked | absent | absent | absent | unmasked | unmasked |

F1 in the Studio list, detail and CSV must equal the machine API result.

## 5. Documentation items (re-check each against the code during implementation)

1. `docs/member-erasure.md:85`: the stored subject rewrite and current-address tombstone apply only to rows with
   `campaign_sends.member_id` = the member. Owner-attributed and owner-less rows get `redacted_at` (section 3), and reads show the label.
2. `docs/marketing-contacts.md:235`: replace "unless an existing record identifies another owner" with the
   current-address + unassigned-or-linked campaign member / order buyer condition. A legacy `contact_id` for someone else does not exclude the row.
3. `docs/marketing-contacts.md:236`: a masked journal row has `subjectRedacted`, recipient `''`, null failure text,
   and contact-scoped detail returns `not_found`.
4. `docs/deliverability.md:265` and 5. `tasks/design-durable-send-ownership.md:113`: the outbox kind must equal the rendered
   email kind (`dm-message` → `direct-message`, `dm-report` → `thread-reply`, the others are themselves).
6. `docs/deliverability.md:248` and 7. [durable send ownership design](design-durable-send-ownership.md#5-existing-rows-no-guessing): masked
   marketing body = placeholder email, neutral subject, `subjectRedacted`, and null `memberId`, `contactId`,
   `audienceSnapshotId`, `consentRowId`, `unsubscribeTokenId` and `idempotencySource`;
   masked transactional = placeholder recipient and `failureMessage` null; personal event fields omitted.
8. `docs/transactional-m2m-email.md:48`: add that the redacted projection sets `failureMessage` null.
   The durable-ownership design also records `sendRedaction`, `finishSendRedaction` and the marker written by
   `markOwnerlessSendsRedacted` before tombstoning.

## 6. Migration

None. The columns exist, and the erasure marker reuses `redacted_at`. No index is added: erasure is rare, and the address
match costs the same scan the existing payload scrub in `pseudonymize` already runs; `consent_row_id` is matched
through the member's few consent ids. Existing data is covered by the read fallbacks. As an optimisation only, extend
`adapters/db/send-ownership-backfill.ts` (run by `scripts/backfill-send-ownership.ts`) so owner-less rows with the
consent proof also get `redacted_at`. It is idempotent and needs no new command.

## 7. Out of scope

Suppression semantics: an erasure hidden by an existing manual/unsubscribe suppression, and ordering enqueue with the
complaint/bounce import (a separate item); further test cases beyond those above;
the M2M target field; rewriting existing `member_events`; retention purge itself.
