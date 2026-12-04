# Buyer timeline: durable owners only (design note)

Scope: PRD `app/tasks/prd-buyer-support.md` (branch `run-buyer-support`), US-010, US-011, US-016, US-017 and the
storage that US-012, US-013 and US-014 write into. Base: `staging`. Paths are relative to `app/`.

This implementation includes the conversation schema, read timelines, automatic order mail, internal notes,
live erasure and a manual rollback repair. Manual e-mail, inbound handling and Unmatched, attachment upload
and download, SMS, and scheduled retention are follow-ups.

## 1. Invariant

An entry is shown only in the timeline of its durable owner, and that owner is recorded when the entry is written,
never derived later from an address, the current contact link or a clock.

## 2. Entry kinds and their owner

| kind | stored in | owner |
|---|---|---|
| Order-linked automatic mail (read-only reference, never copied) | `email_outbox`, matched to an order by `buyerOrderReference` or the stored refund and its exact outbox key | `orders.member_id` of that order (not null, never updated); the recipient address plays no part |
| Staff note (`note`, staff-only, marked internal) | `buyer_conversation_entries` | the conversation's recorded owner (section 4) |
| Manual e-mail (`email_out`), inbound reply (`email_in`) | `buyer_conversation_entries` | the conversation's recorded owner |
| Attachment | `buyer_conversation_attachments`, keyed by entry | the entry's conversation |

The timeline reads `order-shipped`, `welcome-sign-in` with a purchase, and `order-sold-out-refund` through
`buyerOrderReference` (`adapters/db/buyer-order-reference.ts`). It includes the buyer’s `m2m-transactional`
notice from `staff-refunds` via the stored refund’s order and the exact `order-refund-issued:<refundId>`
outbox key; staff alerts are excluded. Any new kind needs an explicit order link, never an address match.

## 3. Deliberately out

- Campaign and marketing mail (`campaign_sends`, `marketing_outbox`), consent mail and every outbox row with no
  order reference (welcome without a purchase, auth, subscription and community notices). They stay in the
  workspace delivery log (`/panel/marketing/sends`).
- Any entry whose owner cannot be recorded at write time. Nothing backfills or rebinds an owner later: no trigger,
  no job, no staff "same person" action.
- SMS (`sms_out`, `sms_in`): later slices per the PRD. The entry kind CHECK already admits them so no CHECK changes
  then; no SMS code, columns or indexes ship now.
- This slice does not write send-ownership columns on `email_outbox`. The automatic-mail read uses
  `owner_member_id`, `owner_contact_id`, `owner_recorded_at` and `redacted_at` for filtering and masking.
  Rows without recorded ownership are masked; rows with recorded ownership must match the order's member
  and, in contact scope, the recorded contact when present. Campaign sends remain out of the timeline.
- Buyer-facing pages and the shop machine API (FR-12): these are staff session routes only, never offered with a
  shop management key, even though `shop:orders:read` maps to `order:read`.

## 4. Conversations, owners and the ownership epoch

A conversation belongs to exactly one scope and one ownership epoch. Its owner columns are written once at insert
and never updated. An entry belongs to exactly one conversation, so an entry never moves to another person.

- **Order scope**: `order_id` set; `owner_member_id = orders.member_id` read in the creating transaction;
  `owner_contact_id` null; `owner_epoch = 0` (the order's buyer cannot change).
- **Contact scope** (messages without an order): `owner_contact_id` set; `owner_member_id` = the contact's
  `member_id` at insert (null for a contact without a member); `owner_epoch` = the contact's current epoch.
- **Current epoch of contact C**: the highest `sequence` in `marketing_directory_events` for
  `subject_kind = 'contact'`, `subject_id = C` and `type in ('contact_created', 'member_linked', 'member_unlinked',
  'contact_erased')`. Use epoch 0 when there is no matching event. Every change of a contact's member link already appends one of these: the repository upsert
  (`adapters/db/marketing-contact-repositories.ts`), the members trigger `marketing_member_directory_changed` (link
  and unlink on member e-mail change or deletion) and `eraseMarketingMemberContact` (`contact_erased`). Contact
  e-mail is not editable (`marketingContactFieldsSchema`). A re-link or an erasure therefore starts a new epoch.
  Any future path that changes ownership must append one of these event types. An adapter test pins the
  accepted set; integration tests exercise links and unlinks through member changes.
- At most one open conversation (`redacted_at is null`) per order, and per contact and epoch.

Implemented for note writes; planned for manual e-mail, inbound replies and attachments. One transaction:

1. `pg_advisory_xact_lock_shared` on the key `lockEmailEventErasure` uses (`adapters/db/email-event-erasure.ts`);
   erasure holds it exclusively, so a write and an erasure never interleave. Feedback also takes the exclusive
   lock. A per-tenant try-lock admits just one timeline writer after the shared lock; row locks do not wait. An
   overlapping staff action returns a retryable conflict rather than holding up feedback or a member relink.
2. Order scope: the order row `FOR SHARE`. Contact scope: the contact row `FOR SHARE` (conflicts with the link
   trigger's and the upsert's `FOR UPDATE`), then read the current epoch E.
3. The owner member row `FOR SHARE` when the owner member is not null.
4. Refuse with `buyer_owner_erased` when the member has `deleted_at` or the contact has a tenant-scoped
   `contact_erased` directory event. Refuse with `owner_revision_stale` when the request's revision differs
   from the current one (section 6).
5. Take the open conversation of the current epoch `FOR UPDATE`, or insert one (`on conflict do nothing`, then
   re-select). A staff write to a contact whose epoch moved opens a new conversation; the older one stays with its
   recorded owner.
6. Insert the entry and set `last_entry_at`.

When inbound mail ships, mail matched by reply token to a conversation that is redacted, or a contact conversation whose epoch is no
longer current, goes to the Unmatched list; it is never appended there and never to another conversation.

## 5. Data model and migration

The tables migration, `drizzle/0189_buyer_conversations.sql`, ships only after the outbox index deploy has
committed. It creates three tables with checks and indexes, composite ownership and entry FKs,
and a single-column FK to `tenants(id)`. No existing columns, constraints or rows change.

`buyer_conversations`
- `id` text PK; `tenant_id` not null → `tenants` cascade; unique `(tenant_id, id)`.
- `scope` text not null, CHECK `in ('order', 'contact')`.
- `order_id` text null, FK `(tenant_id, order_id)` → `orders (tenant_id, id)` cascade.
- `owner_member_id` text null, FK `(tenant_id, owner_member_id)` → `members (tenant_id, id)` cascade.
- `owner_contact_id` text null, FK `(tenant_id, owner_contact_id)` → `marketing_contacts (tenant_id, id)` cascade.
- `owner_epoch` integer not null, CHECK `>= 0`.
- CHECK shape: `(scope = 'order' and order_id is not null and owner_member_id is not null and owner_contact_id is
  null and owner_epoch = 0) or (scope = 'contact' and order_id is null and owner_contact_id is not null)`.
- `reply_token` text not null, unique globally (inbound mail is matched before the tenant is known); 32 random
  bytes, base32; never derived from the order id.
- `created_at`, `last_entry_at` timestamptz not null.
- `redacted_at` timestamptz null, `redaction_reason` text null, CHECK `in ('erasure', 'retention')` and both null or
  both set.
- Indexes: unique `(tenant_id, order_id) where scope = 'order' and redacted_at is null`; unique `(tenant_id,
  owner_contact_id, owner_epoch) where scope = 'contact' and redacted_at is null`; `(tenant_id, order_id)` where
  `order_id` is not null; `(tenant_id, owner_member_id)
  where owner_member_id is not null`; `(tenant_id, owner_contact_id) where owner_contact_id is not null`;
  `(last_entry_at) where redacted_at is null` for retention.

`buyer_conversation_entries`
- `id` text PK; `tenant_id`; `conversation_id`, FK `(tenant_id, conversation_id)` → conversations cascade; unique
  `(tenant_id, id)`.
- `kind` CHECK `in ('email_out', 'email_in', 'sms_out', 'sms_in', 'note')`; `direction` CHECK paired with kind
  (`outbound` / `inbound` / `internal`).
- `author_user_id`, `author_email` (staff only); `address`; `subject`; `body_text`; `provider_message_id`;
  `message_id_header`; `delivery_status` CHECK `in ('queued', 'sending', 'sent', 'failed', 'delivered', 'bounced',
  'complained')`; `failure_reason`; `created_at`.
- Indexes: `(tenant_id, conversation_id, created_at, id)`; unique `(tenant_id, provider_message_id) where not null`
  (webhook redelivery inserts once); `(tenant_id, message_id_header) where not null`.

`buyer_conversation_attachments`
- `id`, `tenant_id`, `entry_id` FK `(tenant_id, entry_id)` → entries cascade, `storage_key` (tenant prefix),
  `content_type`, `size_bytes` CHECK `between 0 and 10485760`, `file_name`, `created_at`; index `(tenant_id, entry_id)`.

Drizzle definitions go in a new `adapters/db/buyer-conversation-schema.ts` re-exported from `schema.ts`; the schema
fingerprint and `reseed-wipe-tables.ts` are updated with the migration.

The staging migration `drizzle/0177_buyer_order_mail_index.sql` adds
`email_outbox_buyer_order_timeline_idx` on `(tenant_id, extracted_order_id, created_at, id)`, where the payload
expression resolves to a non-null order reference. It changes no table definition or data. The plain
`CREATE INDEX` permits reads and blocks writes to the outbox until the migration commits. On the local 1M-row
benchmark (all rows qualify) the build took 2.40 s and occupied 64.6 MiB; deployment duration depends on row count,
load and storage. Ship the index in a separate deploy so its outbox lock is released before the tables migration
takes its foreign-key locks. See the [deployment runbook](../docs/deployment-environments.md#buyer-timeline-index-build).

## 6. Reads, revision and pagination

Both timelines page newest first by keyset `(at desc, source rank, id desc)` over `UNION ALL` of entries and
automatic mail. Page size 50, maximum 100. Every read runs in one read-only repeatable-read transaction.

- **Order page (order O, buyer M = `orders.member_id`)**: entries of the conversations with `order_id = O`; outbox
  rows with a recorded reference to O and `created_at >= O.created_at`.
- **Contact C, current member L and epoch E**: show C’s current-epoch conversations whose recorded owner
  member equals L (including null). If L exists, add L’s order conversations, L’s conversations owned by other
  contact IDs, and automatic mail from L’s orders. Always exclude C’s older epochs, even if C links back to L.
  `hasHiddenContactHistory: true` signals older epochs exist. An erased C returns an empty page.
- **Masking**: for automatic mail of an erased buyer, replace the subject with the message kind and retain the
  automatic author label, timestamp, channel, direction and send/delivery state. A redacted conversation entry
  retains its opaque ID, timestamp, channel, direction and status but returns no author or content.
- **Owner revision**: an opaque hash computed in the read transaction. Order: `v1|order|O|M|M erased`. Contact:
  `v1|contact|C|C erased|E|L|L erased`. A new entry is not an ownership change. The cursor carries the revision.
  Contact detail reads the header and its `ownerRevision` in one snapshot, using the same ownership calculation
  as the contact timeline.
- **Stale owner**: every cursor page and every mutation sends the revision it was built on; a different current
  revision returns `409 owner_revision_stale` with the new revision. Studio keys the query as `['buyer-timeline',
  scope, tenantId, scopeId, ownerRevision]`, drops every page under the old key and reloads page one. A mutation
  returns its entry and the current revision. When the contact header and timeline disagree, Studio hides entries
  and the composer and refreshes the side still showing the last agreed revision. If neither side shows that
  revision, it refreshes both. A new write requires agreement. A note refused with `buyer_owner_erased` clears
  the draft and invalidates the submitted confirmation. A fresh read can still display masked entries, but
  the refreshed owner revision cannot be used to author notes in that view.

Payload mail uses the partial expression index, capped at page size plus one per owned order. A separate branch
starts with the order's staff refund records and looks up each notice by its exact outbox key, not by recipient
or by scanning transactional mail. Contact reads merge the bounded candidates from the member's orders; work
scales with owned orders, not the tenant's outbox size. On the same local seed (1M outbox rows, 100,000 tenant
orders, 1,000 owned by the buyer), `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)` returned the order query in 0.150 ms
and the contact query in 12.461 ms (previously about 1,593 ms and 331 ms). A smaller integration fixture asserts
that both plans use the expression index and limit each seek to at most 51 rows.

## 7. Erasure and retention

New `eraseBuyerConversations(tx, tenantId, { memberId, contactIds, erasedAt })` in a new adapter file, called inside
`pseudonymize` (`adapters/db/repositories.ts`) directly after `eraseMarketingMemberContact`, so it runs under the
tenant erasure lock that `pseudonymize` takes first (`lockEmailEventErasure`) and after the member row `FOR UPDATE`.
`eraseMarketingMemberContact` returns the ids of the contacts it erased (it already selects them by member id and
address HMAC); that is its only change. `erasedAt` is `input.deletedAt`, the time every other erasure step records.

- Targets: unredacted conversations in the tenant owned by the erased member, or member-less conversations of
  contacts erased with that member, across all epochs. Conversations owned by other members stay intact.
- Sets `redacted_at` and `redaction_reason = 'erasure'`. Clears `author_user_id`, `author_email`, `address`,
  `subject`, `body_text`, `failure_reason`, `message_id_header` and `provider_message_id`. Deletes attachment
  rows and returns the private keys. After commit, `removeMember` attempts only validated
  `<tenantId>/buyer-attachments/` keys; failures are logged and do not roll back or automatically retry the scrub.
- After an erasure on an older release, order reads mask entries owned by erased buyers and erased contacts
  return an empty timeline. The deployment owner runs the idempotent, tenant-scoped
  [rollback repair](../docs/member-erasure.md#after-a-rollback-to-a-release-without-buyer-conversation-erasure).

Planned retention (US-017): in bounded tenant batches, scrub eligible open conversations with
`redaction_reason = 'retention'` when `now() >= date_trunc('year', last_entry_at) + interval '4 years'`.
A subsequent write for a non-erased owner opens a new conversation.

## 8. API, contract, Studio and CLI

Order of work per `app/CLAUDE.md`: domain → contract → port and use-case → adapter → server → client → CLI → web.

- **Domain** `core/domain/buyer-timeline.ts`: entry, page, cursor and revision schemas; error codes
  `owner_revision_stale` (409) and `buyer_owner_erased` (409) in `core/domain/errors.ts`,
  `core/contract/http-status.ts` and the CLI exit code map.
- **Contract** `core/contract/buyer-timeline.ts`: see the [staff API](../docs/buyer-timeline.md#staff-api) for
  permissions, pagination and exact response envelopes. GET returns 200 with `{ entries, nextCursor,
  ownerRevision, hasHiddenContactHistory? }` in `data`; POST returns 201 with `{ entry, ownerRevision }`. POST
  takes `{ ownerRevision, body }` with a 1–10,000 character trimmed body and no NUL. Owner changes return
  `owner_revision_stale` with `error.details.ownerRevision`; `buyer_owner_erased` takes precedence on a write.
  The marketing contact detail response is `{ contact, events, ownerRevision }` for session and M2M clients.
- **Ports and use-cases** `core/server/buyer-timeline-ports.ts`, `core/server/usecases/buyer-timeline.ts`.
- **Adapter** `adapters/db/buyer-timeline.ts` (reads), `adapters/db/buyer-conversations.ts` (writes),
  `adapters/db/buyer-conversation-erasure.ts`.
- **Server** `apps/server/src/buyer-timeline-routes.ts`, staff session only; `docs/route-table.md` and
  `docs/permission-table.md` updated.
- **Client** `core/client/buyer-timeline.ts`.
- **CLI** `order timeline <orderId>` and `contact timeline <contactId>` print the owner revision. Both note
  commands require `--revision` from the reviewed timeline and `--body`. Stale operations exit 39 (`owner_revision_stale`); notes for an erased owner exit 40 (`buyer_owner_erased`). For a stale
  cursor rerun without `--before`; for a stale write review the refreshed timeline before resubmitting.
  `marketing contacts get` also prints the contact detail revision.
  See the [CLI guide](../docs/cli.md#buyer-timeline).
- **Web**: a `BuyerTimeline` section card on the order detail page (`apps/web/src/features/home/sales/
  OrderDetailPage.tsx`, route `/panel/sales/$orderId`) and on the contact card (`apps/web/src/features/home/
  marketing/ContactDetailPanel.tsx`, route `/panel/marketing/contacts/$contactId`) next to `ContactSendsSection`.
  Entries show channel, direction, author (staff e-mail, "buyer" or "automatic"), time and delivery state; notes
  carry an "internal" chip. Story fixtures and the visual screen inventory are extended.

## 9. Tests

Table-driven owner and epoch cases (adapter integration, one row per case):

| case | expected |
|---|---|
| Order conversation; the buyer's contact relinks to another member | order page and revision unchanged |
| Order mail to an address the buyer no longer has | still listed on the order page and the buyer's contact card |
| Order mail for another member's order | never on this order or contact |
| Contact without a member, conversation at epoch E; contact links to member B | hidden from C and from B; next staff write opens a new conversation at the new epoch |
| Contact linked to A; A changes e-mail, B takes the address | C hides the old conversation; A's new contact shows it through `owner_member_id` |
| Campaign, consent, no-order outbox rows | never listed |
| Event type list | the query’s four accepted event types are pinned; member changes exercise link and unlink |

Further tests:
- Erasure: content, addresses and attachment rows gone, minimal record kept, `redaction_reason = 'erasure'`,
  storage keys returned; a write waiting on the shared erasure lock refuses with `buyer_owner_erased` after the
  erasure commits (two connections); a member erased without the step is masked on read and redacted by the
  manual rollback repair.
- Planned retention: a conversation is scrubbed only after the year boundary; the job is idempotent; a new write opens a new
  conversation.
- Revision: relink, unlink and erasure change it; a stale cursor page and a stale note get 409 with the new revision.
- Cross-tenant: composite owner and entry FKs reject cross-tenant references; routes scope reads and notes to
  the current tenant. Inbound token resolution and provider redelivery handling are planned.
- Permissions: `order:read` without `marketing:contact:read` cannot read the contact timeline; a shop management key
  gets no route.
- Rollback: literal copies of release 0.49.0 (`883a763a1`) table definitions read and write orders, members,
  contacts, outbox and erasure against a database migrated with the new migration, and ignore the new tables.
- Web: the timeline renders, paginates and reloads page one after a 409; core use-case tests per CLAUDE.md.

## 10. Reuse from the parked branch `run-buyer-support-timeline`

Reusable as a starting point (rewritten against this note, not cherry-picked):
- Keyset paging and timestamp helpers (`adapters/db/buyer-timeline-page.ts`).
- Entry and cursor schemas (`core/domain/buyer-timeline.ts`), contract routes, client methods, CLI command shape and
  `docs/cli.md` text, server route wiring and its route test structure.
- Web components `BuyerTimeline.tsx`, `OrderTimeline.tsx`, `ContactTimeline.tsx`, their tests, i18n keys and story
  fixtures.
- The integration test harness and the rollback fixture approach (regenerated for `883a763a1`).
- Entry table columns, kind and direction CHECKs, provider message unique index.

Not reusable: the `member_id` / `contact_id` columns and parent CHECKs, the `bind_guest_buyer_conversation_owner`
trigger, owner derivation from the current contact link, every change to `adapters/db/email-sends.ts`, the campaign
send hiding commits, and the changes to `marketing-contact-erasure.ts` beyond returning erased contact ids.

## 11. PR slices and stop points

Each slice is one PR against `staging`, with the project's checks and a local review before push.

1. **Storage and read-only timeline**: add three tables and one partial expression index on the outbox, then
   reads, revision, pagination, erasure, rollback test, CLI reads and web cards. Stop if the migration would
   rewrite existing rows, change existing columns or constraints, or exceed the outbox page budget (section 6).
2. **Staff notes**: write path with the lock order of section 4, note routes, CLI `note add`, composer and manual rollback repair. Stop if a
   write cannot take the shared erasure lock without blocking feedback ingest beyond one staff write.
3. **Attachments**: upload via the existing object storage under a tenant prefix, type sniffing, size limits,
   short-lived signed links, deletion after erasure commit. Stop before any public object URL.
4. **Manual e-mail**: send through the workspace transport with the conversation's reply address and threading
   headers; delivery state from the existing events. Stop if the send needs a new `email_outbox` kind that the
   0.49.0 dispatcher would reject.
5. **Inbound e-mail**: endpoint, token and header matching, Unmatched list, sanitising, notifications. Stop before
   the production MX record and receipt rule; they need the owner's explicit OK.
6. **Retention job**. Stop if a batch cannot be bounded per tenant.

SMS slices follow the PRD and are designed separately.
