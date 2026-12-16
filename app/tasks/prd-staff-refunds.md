# PRD: Staff-initiated refunds

## Introduction

Workspace staff can already see refunds the platform issues on its own: an order whose goods sold
out before the payment arrived is cancelled and refunded by a queued job (`order_refund_jobs`,
see [Shop](../docs/shop.md), "Automatic refund of a cancelled order"). Staff cannot refund any
other order from the platform; they have to open the payment provider's dashboard, and the
platform learns about it only from the `charge.refunded` webhook.

This feature lets an owner or admin refund a paid order from the Studio order detail and from the
CLI, in full or in part, through the workspace's own payment credentials and the order's mode.
The refund runs through the same queue, dispatcher, idempotency rules, retries, permission
handling, staff alerts and Studio badge as the sold-out refund. There is no second refund path.

## Goals

- A paid order can be refunded in full or in part from Studio and the CLI in under a minute.
- No path can refund an order twice or more than was paid: double clicks, retried requests, two
  staff members at once and a lost provider response all end with at most the requested amount
  refunded.
- A full refund of an unshipped order returns the goods to stock and keeps the order off the
  packing list unless staff decide otherwise.
- The buyer is told once, in their language, when the provider accepted the refund.
- The supported rollback baseline keeps working with every row this feature writes.

## User stories

### US-001: Refund a paid order in full

**Description:** As a workspace owner or admin, I want to refund a paid order in full from its
detail page so that I do not need the payment provider's dashboard.

**Acceptance criteria:**

- [ ] The order detail shows a "Refund" action to owners and admins when the order is refundable
  (FR-3); other viewers never see it.
- [ ] The dialog pre-fills the whole refundable remainder, shows the order's mode, the stock and
  packing consequences, the access consequence and an optional staff-only reason.
- [ ] When the remainder changed after the dialog loaded it, confirming refunds nothing and the
  dialog names the new remainder for staff to confirm again.
- [ ] Confirming queues one refund and shows it in the order's refund history at once.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-002: Refund part of an order

**Description:** As staff, I want to refund part of an order so that I can compensate for a
damaged item or a late delivery.

**Acceptance criteria:**

- [ ] A "Partial amount" switch reveals an amount field in the order's currency.
- [ ] An amount above the refundable remainder, zero, negative or with more decimals than the
  currency allows is refused with a message naming the remainder.
- [ ] Several partial refunds can follow each other; each is listed with its own state.
- [ ] A partial refund changes no stock, packing or access automatically; for an order with
  access or a running subscription the dialog and the CLI preview say that access may end and
  the subscription stop once the payment ends fully refunded (for example through another
  refund, also one made in the provider's dashboard).
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-003: Keep a refunded order off the packing list

**Description:** As staff packing orders, I do not want to pack an order that was refunded before
it shipped.

**Acceptance criteria:**

- [ ] A full refund of an order that is `to_pack` without a shipment removes it from the packing
  list by default and returns its tracked products to stock by default.
- [ ] Staff can untick either option in the dialog.
- [ ] A removed order can be put back on the packing list with "Ship anyway".
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-004: Refund from the CLI

**Description:** As staff using the CLI, I want `order refund <orderId>` with the same rules as
Studio.

**Acceptance criteria:**

- [ ] `order refund <orderId>` refunds the remainder it printed (`--yes --remainder <decimal>`)
  and is refused when the remainder changed since; any refund, partial or full, without
  `--remainder` is refused with the preview and the exact command to confirm with, never
  confirmed from a fresh preview; `--amount <decimal>` refunds part and always keeps stock and
  the packing list (D19'); `--reason <text>`, `--no-restock`, `--keep-on-packing-list`
  (only with `--no-restock`) and `--request-key <key>` mirror the dialog; `--json` requires
  `--request-key`; `--yes` is required to confirm (as other irreversible commands).
- [ ] `order refund-preview <orderId>` prints what is refundable and the consequences.
- [ ] `--json` prints one envelope; exit codes follow `EXIT_CODE_BY_ERROR_CODE`.
- [ ] The project's own checks pass.

### US-005: Buyer is told the refund was issued

**Description:** As a buyer, I want an e-mail when my money is on its way back.

**Acceptance criteria:**

- [ ] One refund notice per staff refund, queued in the same transaction that records that the
  provider holds the refund as `pending` or `succeeded` (a refund that `requires_action` waits
  for a later status read); none for a refund that never reached the provider or failed.
- [ ] It names the amount, the order's short reference and the arrival time as the provider words
  it, phrased as "usually", never as a promised date; no provider id and no staff reason.
- [ ] The project's own checks pass.

### US-006: Blocked permission

**Description:** As staff, I want to see that a refund waits for the refund permission on the
workspace's restricted key and what to do about it.

**Acceptance criteria:**

- [ ] The refund shows the existing `blocked_permission` state with the existing instructions;
  the existing staff alert e-mail is sent; the hourly retry for 72 hours applies.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

## Functional requirements

- FR-1: New capability `order:refund`, held by the `owner` and `admin` principals only, listed in
  the verified-e-mail capabilities, absent from impersonation read capabilities, from every API
  key principal and from every shop management key scope.
- FR-2: Routes (session only, tenant-scoped, same origin policy and CSRF checks as other mutating
  Studio routes, rate-limited per actor and per workspace):
  - `GET /api/orders/:orderId/refund-preview` → paid amount, refunded so far, refundable
    remainder, currency, mode, whether stock can be returned (units per product), whether the
    order is on the packing list, whether it has a shipment or label, whether it has an invoice,
    whether a full refund also cancels a subscription (the order is the latest invoice of a
    running subscription, which the `charge.refunded` handler cancels), and whether the remainder
    was read from the provider or from the platform's records only.
  - `POST /api/orders/:orderId/refunds` with `{ requestKey, amountCents?, expectedAmountCents?,
    reason?, restock?, removeFromPackingList?, expectedShipmentState? }` → the created (or, for a
    repeated `requestKey`, the existing) refund. `expectedShipmentState`
    (`{ onPackingList, hasShipmentOrLabel }`) is the state the preview showed; when the state
    read under the order lock differs, the request is refused with `conflict` and
    `details.shipmentState` (D15).
  - `POST /api/orders/:orderId/packing-list` → puts a refunded order without fulfilment status
    back to `to_pack` ("Ship anyway") and takes back out of stock, once and in the same
    transaction, the units a staff refund returned (`adjusted` stock event with
    `reference = { orderId, reason: "staff_refund_ship_anyway" }`); `conflict` naming the products
    when fewer units are on hand.
  - The order detail response carries the order's staff refunds (newest first) and the totals.
- FR-3: An order is refundable by staff when: `status` is `paid` or `partially_refunded`;
  `provider` is `stripe`; it has a payment intent id; `amountCents > 0`; `cancelReason` is null
  (a sold-out order is refunded by its own job); and the refundable remainder is above zero. An
  order marked `refunded` is never refundable here, whether it was refunded in full, outside the
  platform or disputed (D-Q4'); the refusal says so. Access the webhook revoked is not restored
  automatically; the staff alert and the Studio help of a refund that failed after submission
  say to check the member's access and restore it only if it was revoked and should be restored
  (D34) and, for an order already marked refunded, to refund the payment in the provider's
  dashboard.
  Anything else is refused with `conflict` or `validation` and a sentence naming the reason.
- FR-4: Refundable remainder = paid amount − max(committed refunds listed by the provider at
  request time, committed refunds the platform recorded). Committed = not `failed` and not
  `canceled`. When the provider list cannot be read (missing permission, timeout), the platform's
  records decide and the response says so; the provider refuses anything above the charge.
- FR-5: Creating a refund happens in one database transaction that locks the order row
  (`SELECT … FOR UPDATE`), re-reads the platform's committed sum, checks the amount, inserts the
  staff refund row and applies the stock and packing choices. A full refund names the remainder
  staff confirmed in `expectedAmountCents` (required without `amountCents`); when it differs from
  the remainder computed under the lock the request is refused with `conflict`, a message naming
  the current remainder and `details.remainderCents`. A partial refund may leave
  `expectedAmountCents` out or must set it to `amountCents`, and names the remainder staff saw
  in `expectedRemainderCents`, checked the same way (D19); only a replay by request key may leave
  it out. A repeated `requestKey` for the
  same order returns the existing refund when the amount, restock and packing choices match and
  `conflict` otherwise. At most one staff refund per order may be waiting to reach the provider
  (`pending`, `running`, `blocked_permission`); a second one is refused with `conflict` until the
  first is accepted or failed.
- FR-6: Every staff refund issues exactly its stored `amountCents`, once (D2'). A full refund (no
  amount) stores the remainder computed at request time as a remainder refund; a refund with a
  typed amount, also one equal to the remainder, is stored as an amount refund. The dispatcher
  matches a staff refund's own provider refund by metadata `refundJobId` or the stored provider
  refund id; it never derives the amount from other refunds, never pays another refund's
  shortfall and never reopens because another refund failed. A dashboard refund that leaves less
  on the charge than the stored amount makes the provider refuse the refund, which ends `failed`
  with the staff alert and no buyer e-mail. When the provider answers that the charge is already
  refunded, the staff refund keeps watching: it ends `skipped_refunded` only when succeeded
  provider refunds cover the paid amount, keeps watching while a pending one covers it, and issues
  its own amount when that one fails. A typed amount that covers the
  whole remainder at request time gets the full refund's stock and packing choices (FR-9). Both use the existing idempotency-key
  generations (`staff-refund-<id>`, `staff-refund-<id>-<n>`), lease, retry delays,
  `blocked_permission`, status checks, `unconfirmed` and staff alert rules. Before every create
  call the dispatcher saves `create_outcome_unknown` and the key generation it uses with a
  lease-checked update, and sends no request when the lease is gone; the record is cleared only
  when its own provider refund is seen or a list showing none was followed by a create call the
  provider refused. While it is set, no failed refund list counts as a refusal: the read is
  retried and the refund ends `unconfirmed`, never `failed`, when the retries end (D16).
- FR-7: The dispatcher claims due jobs from both tables in one run under the existing cap and
  deadline (sold-out jobs first when both are due at the same instant); the kick after a webhook
  and the minute tick are shared. A job's deadline is the run's deadline and, on the cron tick,
  at most 21 seconds after its claim; the refund list reads its first page at once and starts no
  further page that could not end by that deadline less one create call, and a list cut short
  or longer than the page cap counts as unread (a temporary failure) for staff and sold-out
  refunds alike (D-Q3'): nothing is created, reopened or settled from it. A charge with more
  refunds than one run can read is refunded by the kick after the request or the webhook (the
  full dispatch budget) or ends with a staff alert when its retries end (`unconfirmed` when a
  create may have happened, `failed` otherwise); it never pays twice.
- FR-8: Provider refund metadata: `tenantId`, `orderId`, `reason: staff`, `refundJobId`. No
  personal data and no staff reason.
- FR-9: Full refund before shipping (`fulfilmentStatus = to_pack`, no shipment): `restock`
  (default true) writes a `returned` stock event per tracked product line with
  `reference = { orderId, reason: "staff_refund" }` and raises `on_hand`; `removeFromPackingList`
  (default true) sets `fulfilmentStatus` to null as the sold-out flow does. Both happen at request
  time; a refund that later fails leaves them as chosen and the staff alert says so.
- FR-10: An order with a shipment or a bought label can be refunded; `restock` defaults to false
  and the dialog warns that the label is not cancelled; `removeFromPackingList` is offered only
  while the order is `to_pack` and defaults to false. A `shipped` order is never moved.
- FR-11: Access: a full refund leaves access to the existing `charge.refunded` handler, which
  marks the order `refunded` and revokes the grants of the order's products unless another
  purchase keeps them (unchanged behaviour). A partial refund changes no grant; staff revoke one
  on the member page if they want.
- FR-12: The `charge.refunded` handler additionally makes the order's waiting staff refunds due
  now (as it does for the sold-out job), so Studio shows the outcome within a minute.
- FR-13: Studio order detail: "Refund" action, dialog (full / partial), refund history (amount,
  staff member, time, reason, state badge reusing `OrderRefundJob`), totals Paid / Refunded /
  Remaining (from the preview whenever it loaded, read from the provider's list or from the
  platform's records with a note saying so, and from the order detail only when the preview
  failed; refunded counts observed refunds only and a refund only requested is listed apart,
  one line per state (D35), matched to the provider's list by refund id or `refundJobId` (D27);
  the refunded total names the part the provider has not finished (D33); an order marked refunded is
  previewed read-only (D28); an order marked refunded whose observed refunds do not cover the
  payment shows "not known here" instead of an amount, D22'; with neither preview nor detail
  totals the card shows the paid amount and says the totals are not available, D31), "Ship
  anyway" when the order was taken off the packing list. The dialog
  says access ends unless another purchase keeps it and names a subscription a full refund
  cancels; after a packing or label conflict it reloads the preview and resets the stock and
  packing choices to the new defaults. A partial request from
  the dialog always sends `restock: false` and `removeFromPackingList: false`, so a remainder that
  shrank after the preview loaded never turns it into the full refund's choices; every field is
  locked while the request is in flight, and a refusal stays pinned above the buttons. The Studio orders list
  carries a separate optional `staffRefundStatus` and `staffRefundAmountCents` (the latest staff
  refund while unsettled) for its badge; `refundJobStatus` keeps meaning only the sold-out refund job, and the shop key list and
  the order feed stay unchanged.
- FR-14: Exports: the orders CSV gains a trailing `refunded_amount` column and the JSON export a
  `refundedCents` field: the staff and sold-out refunds the platform saw reach the provider
  (`submitted`, `succeeded`, `unconfirmed` with a provider refund of their own, D22''), never
  inferred from a `refunded` status (D22'); a sold-out job counts with its target amount (D36). The packing list excludes orders without fulfilment status (unchanged query).
  The shop integration order feed is unchanged in this PR (it already carries the status).
- FR-15: Buyer refund notice (see US-005), outbox id `order-refund-issued:<refundId>`, rendered
  at enqueue time from the `order-refund-issued` template (language as the sold-out refund
  e-mail, branding as other buyer e-mails, amount in the currency's own minor units and short
  reference) and stored pre-rendered as an `m2m-transactional` payload (`subject`, `html`,
  `text`) with `sourceApp: 'staff-refunds'` and `tenantTransportRequired: false` (D10'); queued
  only for staff refunds, once, also at the last scheduled status check that first sees the own
  refund `pending` or `succeeded` while the refund ends `unconfirmed` for staff.
- FR-15a: Staff refund alerts keep the sold-out alert values, outbox id scheme and attempt rules
  but are rendered per recipient language from staff refund alert templates (what staff asked
  for, the state, whether anything was refunded, the stock and packing changes that stay, the
  access guidance after a failure that followed the refund, the last error) and stored
  pre-rendered like the buyer notice (D17). Refund failure messages lose provider API keys and
  webhook secrets before they are stored, shown or e-mailed; provider object ids stay.
- FR-16: Audit: each staff refund row keeps immutable `requested_by_user_id`,
  `requested_by_email`, `amount_cents`, `note` and `created_at`; the server logs one line per
  request with tenant, order, refund id, actor id and amount (no provider id, no e-mail address).
- FR-17: Docs: `shop.md` (staff refunds section), `payments.md`, `cli.md`, `route-table.md`,
  `permission-table.md`, `security.md`, `shop-management-keys.md` ("a shop key never refunds; a
  propose-mode key never refunds"), `terminology-glossary.md`.

## Non-goals

- No refund through shop management keys, API keys or change proposals.
- No automatic correcting invoice; the dialog tells staff when the order has an invoice.
- No carrier label cancellation.
- No refund of orders paid outside the payment provider (simulated or free orders).
- No change to the sold-out flow's behaviour, its states or its e-mails.
- No new `tenant_audit_events` kind, order status, cancel reason, refund job status, refund alert
  value or `order_changes` shape.

## Design considerations

Mockups were reviewed outside the repository (order detail, full and partial dialog, after a refund, blocked permission, packing list; widths
375, 1280 and 1920). Reuse `OrderRefundJob` for the state badge and the existing dialog and form
components of the order detail page. The refund button uses the primary style with the amount in
its label; it is deliberate, not destructive.

## Technical considerations

### Storage and rollback compatibility

The rollback compatibility build `8141fd15` parses every `order_refund_jobs` row with
`reason: z.enum(['out_of_stock'])` and claims the oldest due row first, so a row with another
reason would make each of its minute ticks throw on the same row and stop every sold-out refund,
and its order detail would fail for that order. Staff refunds are therefore stored in a new table
`order_staff_refunds` that the previous release never reads. It has the lifecycle columns of
`order_refund_jobs` (status with the same CHECK list, attempts, next attempt, lock, last error,
provider refund id and status, submitted at, status checks, key generation, permission blocked
at, transient failure streak) plus `kind` (`remainder` | `amount`), `request_key` (unique per
workspace), `requested_by_user_id`, `requested_by_email`, `note`, `restocked`,
`removed_from_packing_list`, `buyer_notified_at` and `create_outcome_unknown` (a create call
whose outcome is unknown was made and its own provider refund has not been seen since; such a
refund keeps its key generation and ends `unconfirmed`, never `failed`, when its refunds cannot be
read until its retries end). It reuses the trigger function
`record_refund_job_order_change()` on insert and status change, so the order feed sees each
change. Partial unique index `(tenant_id, order_id) WHERE status IN ('pending', 'running',
'blocked_permission')` enforces FR-5.

What the previous release does with rows written by this one:

- `order_staff_refunds`: never read; staff refunds waiting to reach the provider wait until the
  release is back (Studio on the previous release does not show them).
- Deletes of orders: the previous release's demo and smoke reseed deletes each listed table by
  workspace and then `orders`, and its list has no `order_staff_refunds`. The table's foreign key
  to `orders` is `ON DELETE CASCADE`, so deleting an order also deletes its staff refunds and the
  reseed keeps working after a rollback.
- `orders.fulfilment_status = NULL` on a paid order with shipping: already written by the sold-out
  flow and read as "not on the packing list".
- `orders.status` `refunded` / `partially_refunded`: existing values, written by the existing
  webhook.
- `stock_events` types `returned` and `adjusted` (ship anyway): existing types; the `reference`
  JSON is not parsed strictly.
- `order_changes`: same columns, written by the same trigger function.
- `email_outbox` buyer notices and staff refund alerts: stored as `m2m-transactional` rows with a
  pre-rendered subject, HTML and text (D10', D17), the strict shape the previous release already parses, renders, sends
  and lists in Sent e-mails. A kind of its own would fail to render there and, because the
  previous Sent e-mails reader drops unrenderable rows after fetching a page of `limit + 1`,
  would cut the paging of older e-mails after a rollback.
- `order_staff_refunds.create_outcome_unknown`: a column of the new table, never read by the
  previous release.
- Provider refunds with metadata `reason: staff`: the previous release's sold-out jobs count them
  as committed money (correct) and never take them over (metadata reason differs).

A test holds a literal copy of the previous release's schemas (`orderRefundJobSchema` reason and
status lists, `orderSchema` status/cancel reason/fulfilment status, the e-mail payload kinds, the
refund alert payload and the `m2m-transactional` payload with its render branch) and proves each
stored shape above either is never read by it or parses; a literal copy of the previous Sent
e-mails paging pages past the stored notices to every older e-mail, and the refund path writes
no `tenant_audit_events` and no `notifications` rows. The same test deletes the
workspace's orders in the previous release's wipe order and proves their staff refunds go with
them.

### Migration

One migration, number `0168` (`0168_order_staff_refunds.sql`), the next after `0167` on `staging`. It creates the new table, its indexes and two triggers. Locks:
`CREATE TABLE` with foreign keys takes `SHARE ROW EXCLUSIVE` on `tenants` and `orders` for the
duration of the statement (milliseconds; the new table is empty), the indexes and triggers lock
only the new table. No backfill, no rewrite of an existing table.

### Provider payload tolerance

Fields read from the refund API response and `refund.*` objects: `id`, `amount`, `status`,
`failure_reason`, `payment_intent` (string or expanded object), `metadata`. From `charge.refunded`:
`id`, `amount`, `amount_refunded`, `refunded`, `payment_intent`, `invoice`. None of them depends on
the charge's `refunds` list, which newer API versions no longer include by default. The PR body
lists the provider changelog entries checked for each field.

### Money rules

Amounts are integers in the currency's minor units; the CLI and Studio convert decimals with the
existing currency helpers (zero-decimal currencies take whole numbers). The provider is the last
guard against refunding more than the charge.

## Success metrics

- Refund two synthetic paid, unshipped provider-test orders from Studio: prove the
  provider refund call and state transitions; both end `succeeded`, read `refunded`
  and leave the packing list, with no stock change and no buyer message. Controlled
  application-level fixtures separately cover stock return and the buyer e-mail.
- No duplicate refund in the provider's dashboard for any test of FR-5.

## Decisions taken for the owner

- D1. Storage: a new table `order_staff_refunds` driven by the existing dispatcher (alternatives:
  A a new reason in `order_refund_jobs`, B a two-release rollout). Why: the rollback baseline
  would throw on a foreign reason and stop all sold-out refunds after a rollback. Revert: "undo
  D1 → single table".
- D2'. Every staff refund issues exactly its stored amount once; a full refund is an amount
  refund of the remainder computed at request time and confirmed by `expectedAmountCents`
  (replaces D2, under which a full refund re-derived its amount from the provider's refund list
  and interacted with the failures of other refunds of the order). Why: four review rounds found
  money defects in the re-derivation; with exact amounts a refund never pays another refund's
  shortfall or anything twice, and a changed remainder is refused instead of paid. The sold-out
  job keeps its own remainder rule. Revert: "undo D2' → remainder coverage".
- D3. One staff refund per order waiting to reach the provider; a repeated request key returns the
  same refund. Revert: "undo D3 → parallel refunds".
- D4. Stock and packing changes apply when the refund is requested, not when it succeeds. Why: the
  packing list must drop the order at once. Revert: "undo D4 → after confirmation".
- D5. Restock and packing removal default on only for a full refund of a `to_pack` order without a
  shipment; off and warned with a shipment or label; never for a partial refund. Revert: "undo
  D5 → always ask".
- D6. Access: full refund follows the existing webhook (grants revoked unless another purchase
  keeps them); partial changes nothing. Revert: "undo D6 → partial also revokes access".
- D7. `order:refund` for owner and admin (the only staff roles), verified e-mail required, not under
  impersonation. Revert: "undo D7 → owner only".
- D8. No machine key refunds in this PR; propose-mode keys never. Revert: "undo D8 → key with a
  refund scope".
- D9. Audit = the immutable columns of the staff refund row plus a log line; no new
  `tenant_audit_events` kind (closed enum in the previous release). Revert: "undo D9 → audit log
  entry".
- D10'. Buyer e-mail stored pre-rendered as an `m2m-transactional` outbox payload with source
  `staff-refunds`, rendered at enqueue time from the `order-refund-issued` template, same outbox id
  and once-only rule (replaces D10, a dedicated outbox kind). Why: the previous release's Sent
  e-mails reader drops rows it cannot render after fetching `limit + 1`, so one stored row of a
  new kind would cut the paging of older e-mails after a rollback; the owner prefers shapes the
  previous release tolerates. Revert: "undo D10' → dedicated kind".
- D11. Exports gain `refunded_amount`; the shop integration feed stays unchanged. Revert: "undo
  D11 → amount in the feed".
- D12. Orders without a payment intent, simulated orders and sold-out orders are not refundable
  from Studio. Revert: "undo D12 → refund by charge".
- D14. A test-mode order is refunded in test mode without a buyer e-mail; restock returns
  nothing because a test checkout never commits stock. Revert: "undo D14 → e-mail in test mode".
- D13. Migration number `0168`, the next after `0167` on `staging`.
- D15. A refund request carries the packing-list and label state its preview showed and is
  refused when it changed under the order lock; a request without it (an older CLI) is not
  checked. Why: goods must not return to stock behind a label bought after the preview. Revert:
  "undo D15 → server defaults only".
- D16. A staff refund records a create attempt and its key generation before every create call
  and never ends `failed` after a failed refund list while that record is set. Why: a worker lost
  after the provider accepted, or a list answer such as not found, must not invite staff to
  refund the money again. Revert: "undo D16 → record unknown outcomes after the call".
- D17. Staff refund alerts have their own templates and are stored pre-rendered per recipient
  language as `m2m-transactional` rows with source `staff-refunds`; sold-out alerts are
  unchanged. Why: the sold-out wording says the order was cancelled and was English-only for the
  staff-specific notes. Revert: "undo D17 → sold-out alert payload".
- D18. The carrier claim and a staff refund serialise on the order row: the InPost create
  use-case re-reads the order under `SELECT … FOR UPDATE` while it takes its claim and refuses
  with `conflict` before any carrier call once the order is no longer `to_pack`; a refund counts
  any carrier shipment row, a fresh claim included, as a possible label. Why: a claim taken before
  the refund could otherwise buy a label for an order whose goods went back to stock. Revert:
  "undo D18 → label only after the create attempt".
- D19'. The CLI sends a partial refund with explicit `restock: false` and
  `removeFromPackingList: false`, as Studio does, and every confirmed CLI refund, partial or full,
  needs `--remainder`, sent as `expectedRemainderCents` (and `expectedAmountCents` for a full
  refund) and never filled from a preview the command read itself; the dry run prints the exact
  command to confirm with. Why: a partial `--yes` confirmed the remainder of a preview read
  milliseconds earlier, so a dashboard refund made since the operator looked could turn it into
  a full refund with the full refund's defaults. Revert: "undo D19' → partial CLI refunds
  confirm the fresh remainder".
- D19. Every new refund request, partial as well as full, names the remainder staff saw
  (`expectedRemainderCents`; a full refund may name it in `expectedAmountCents`) and is refused
  with `conflict` when it changed; only a replay by request key may leave it out. Why: a typed
  amount that a dashboard refund turned into the whole remainder would end access and cancel a
  subscription without the warning. Revert: "undo D19 → partial refunds without the remainder".
- D20 (replaced by D-Q3'). A staff refund settles on the newest pages of the provider's refund list that a run could
  read in time, and the "covered by refunds made outside the platform" end applies only to a
  complete list; sold-out jobs keep needing the whole list. Why: on cron ticks alone a payment
  with more than 100 refunds could never be read in full, and the staff refund's own refund is
  always among the newest. Revert: "undo D20 → staff refunds need the whole list".
- D21 (replaced by D-Q4'). An order marked `refunded` is refunded again only when its latest staff refund is a full
  refund that failed or was canceled at the provider after it was issued; the offer is that
  refund's amount, capped by the provider's failed and canceled refunds when the list can be
  read. Why: a failed refund in the provider's list alone cannot tell a failed full refund from
  a dispute that marked the order refunded after an unrelated failed partial refund. Revert:
  "undo D21 → any failed provider refund reopens".
- D22 (replaced by D22'). The preview's `refundedCents` is the amount actually refunded (Stripe's list when read,
  else the platform's committed refunds), apart from the policy-limited `remainderCents`;
  `remainderWithheld` marks an order marked refunded whose refunds do not cover the payment, and
  Studio and the CLI say that nothing more can be refunded there instead of calling it refunded.
  Why: a dispute is not a refund, and the card claimed the whole payment was refunded. Revert:
  "undo D22 → refunded as paid minus remainder".
- D23 (guidance replaced by D23'). Staff alerts branch on whether the refund request may have reached the provider: a retry
  after an unknown outcome has its own subject and never says the refund has not reached it, and an
  `unconfirmed` alert names why and points to the provider's dashboard (nothing to do when the
  refund is listed there, refund it there when it is not). Why: the old wording contradicted
  itself and sent staff to a Refund action the reserved remainder hides. Revert: "undo D23 → one
  retry and unconfirmed wording".
- D24 (sharpened by D24'). A staff refund's `last_error` keeps only the provider's sanitized diagnostic or a short
  neutral token; Studio and the staff alerts derive the explanation in the reader's language from
  the refund's status and flags. Why: application-authored English in `last_error` reached Polish
  recipients. Revert: "undo D24 → explanations in last_error".
- D25. The credential redaction of refund failure messages also covers the `failure_reason` of
  refund objects the provider returns, in the adapter and again before a failed refund stores it.
  Why: a successful response carrying a failed refund took a path the redaction did not cover.
  Revert: "undo D25 → failure reasons as the provider sent them".
- D-Q3'. For staff refunds an incomplete refund list (more pages than the run can read, or cut
  by the deadline) is treated exactly as a refund list that could not be read: no create, no
  reopen and no settlement change except the retry schedule; when the retry window ends the
  existing rules apply (`unconfirmed` when a create may have happened, `failed` otherwise, since
  nothing was paid then). The newest-pages reader is removed. A charge with more refunds than
  one run can read is refunded by the kick after the request (the full dispatch budget) or ends
  with a staff alert; it never pays twice. Replaces D20. Why: after a lost create response a
  newer page could hide the job's own refund, and a second create could pay twice once the
  provider forgot the idempotency key; a watching refund on such a charge reopened forever.
  Revert: "undo D-Q3' → settle on newest pages".
- D-Q4'. An order whose status is `refunded` is never refundable from Studio or the CLI; the
  refusal explains that it was refunded in full, outside the platform or disputed. The staff
  alert for a refund that fails after the order was marked refunded tells staff to refund the
  payment in the provider's dashboard, in the reader's language. Replaces D21. Why: a failed
  staff refund cannot prove why the order became refunded (a later dispute can mark it), so
  re-refunding could move stock and packing for an order the provider then refuses. Revert:
  "undo D-Q4' → re-refund after a failed full refund".
- D22'. Refunded amounts in the preview, the Payment card, the CLI and the exports are observed
  refunds only: the provider's committed refunds when its list was read, otherwise the
  platform's staff and sold-out refunds that reached the provider (`submitted`, `succeeded`,
  `unconfirmed`); never inferred from a `refunded` status, and a refund only requested
  (`pending`, `running`, `blocked_permission`) is shown as requested. An order marked refunded
  whose observed refunds are below the paid amount shows "refunded outside the platform or
  disputed; amount not known here" (`refundedAmountUnknown`). The card uses the preview whenever
  it loaded and the order detail totals only when it failed. Replaces D22. Why: a dispute or a
  permission-blocked request was shown or exported as money refunded. Revert: "undo D22' →
  refunded from platform commitments and the order status".
- D23'. The unconfirmed and failed-after-submission guidance in the staff e-mails and in Studio
  depends on the status the provider's dashboard shows: `Succeeded` or `Pending` needs nothing,
  `Requires action` is completed there, `Failed`, `Canceled` or not listed means refunding the
  remaining amount there. Why: a refund still pending at the last check can later fail, and
  "listed there, nothing more" left the buyer unpaid. Revert: "undo D23' → listed means done".
- D24'. The payment adapter keeps the provider's sanitized reason apart from its own English
  description of the call (`providerMessage` in the failure details), and messages it writes
  itself carry a neutral token (for example `refund_list_incomplete`); a staff refund's
  `last_error`, the alerts and Studio see only the provider's words or the token. Why: the
  adapter's English prefix and its own transient messages reached Polish recipients. Revert:
  "undo D24' → full adapter message in last_error".
- D26. The CLI preview and the dialog name, for a partial refund on an order with access or a
  running subscription, that access may end and the subscription stop once the payment ends
  fully refunded, also through another refund made in the provider's dashboard; the preview
  carries `grantsAccess`. Why: the webhook ends access and cancels the subscription for any
  charge that ends fully refunded, which no lock can prevent. Revert: "undo D26 → partial says
  access stays".
- D22''. A platform refund counts as refunded (preview fallback, detail totals, CSV and JSON
  export) only with a provider refund id of its own in `submitted`, `succeeded` or
  `unconfirmed`, for staff and sold-out refunds alike; one without it (a worker lost before the
  provider call, a refund watching an `already_refunded` refusal, a sold-out job covered by
  refunds made outside the platform) stays reserved against a second refund but is not reported
  as refunded. Sharpens D22'. Why: a worker lost before the call ends `unconfirmed` with no
  payout, and its whole amount was exported as refunded. Revert: "undo D22'' → refunded by
  status alone".
- D23''. The staff guidance names the amount the refund requested: `Succeeded` needs nothing,
  `Pending` is not refunded again and is followed in the dashboard to a final status because
  automatic checks stopped, `Requires action` is completed there, and `Failed`, `Canceled` or not
  listed means refunding there only the unpaid part of that amount, never more than the provider
  shows as left on the payment. A refund that failed after submission on an order not marked
  refunded is refunded again from the order page as a partial refund of that amount, not the
  whole remainder. E-mails and Studio, both languages. Sharpens D23'. Why: "refund the remaining
  amount" on a 10.00 request against a 100.00 payment could pay out 100.00. Revert: "undo D23''
  → refund the remaining amount".
- D27. The preview returns which staff refunds the provider's list shows
  (`providerListedRefundIds`, matched by provider refund id or the `refundJobId` metadata). With
  the provider's totals the Payment card lists as requested only staff refunds the list does not
  show, and one whose request may have reached the provider is labelled "may already be at
  Stripe", never "not sent". Why: after a lost create response the card counted the same refund
  as refunded and as not sent. Revert: "undo D27 → requested by status alone".
- D28. Studio loads the preview read-only for owners and admins on any provider-paid order,
  `refunded` included, to show the amount the provider lists; the Refund action stays hidden
  while the order is blocked. Why: a full dashboard refund was shown as an unknown amount while
  the provider's list could tell it. Revert: "undo D28 → no preview for refunded orders".
- D29. The CLI dry run warns about and offers to confirm the same remainder, the one it just
  read; when a given `--remainder` differs, it says "the remainder changed from X to Y", and a
  `--yes` run with the old value is still refused by the server. Why: the warning took the stale
  flag while the printed command confirmed the fresh remainder. Revert: "undo D29 → warning from
  the given remainder".
- D30. The alert of a staff refund that failed after submission reads the order status at
  settlement, after the provider call, to decide whether the order is already marked refunded.
  Why: a `charge.refunded` landing during the call made the e-mail send staff to the order page,
  which then refused the refund. Revert: "undo D30 → order status at claim time".
- D31. With neither the preview nor the order detail totals, the Payment card shows the paid
  amount and "refund totals are not available" instead of a remaining 0. Why: a remaining 0
  read as nothing left to refund. Revert: "undo D31 → remaining 0 without totals".
- D32. The `failed` and still-blocked-after-72-hours staff alerts and the Studio help for a
  refund that was never issued name the requested amount: refund that amount again from the
  order page as a partial refund, not the whole remainder, or at most that amount by hand in the
  provider's dashboard. E-mails and Studio, both languages. Completes D23''. Why: "refund the
  order again" opened a dialog that defaults to the whole remainder, so a failed 10.00 request
  on a 100.00 payment could be re-issued as 100.00. Revert: "undo D32 → refund the order again".
- D33. The preview returns the provider-listed refunded amount that is not final yet
  (`providerNotFinalCents`: refunds the provider lists as `pending` or `requires_action`,
  dashboard refunds without a staff row included). With the provider's totals the Payment card
  qualifies the refunded total with it ("of which X not final at Stripe") and never says the
  whole amount was refunded while any of it is not final; with the platform's records it keeps
  naming the staff refunds not yet confirmed. Why: a full dashboard refund still pending was
  shown as completed. Revert: "undo D33 → qualifier from staff rows only".
- D34. After a staff refund that failed after submission, the alert and the Studio help say to
  check the member's access and restore it only if it was revoked and should be restored: a
  partial refund never ends access, and another purchase may have kept it. Why: the alert told
  staff to grant access again after a partial refund that never revoked it. Revert: "undo D34 →
  grant access again".
- D35. The Payment card lists requested refunds one line per state: may already be at Stripe
  (create outcome unknown), being sent to Stripe now (`running`), not sent to Stripe yet
  (`pending`), waiting for the permission, and held until other refunds at Stripe settle (a
  `submitted` refund with no provider refund of its own, watching an `already_refunded`
  refusal). Why: one note for the whole sum mislabelled mixed rows, and the watching refund was
  on no line, so paid − refunded − remaining left a gap. Revert: "undo D35 → one requested line".
- D36. The exported `refunded_amount` of an order cancelled because its goods sold out counts
  the sold-out job's target, the whole payment it refunds, also when refunds made outside the
  platform already paid part of it and the job's own provider refund paid only the shortfall.
  Documented in `shop.md`. Why: the job refunds the payment in full together with those
  refunds, and the export answers how much of the order was refunded. Revert: "undo D36 → store
  the job's own refunded amount".
- D37. A committed provider refund with no status, like `pending` and `requires_action`, counts
  in `providerNotFinalCents`: only `succeeded` is final. Why: a full refund the provider listed
  without a status was shown as the whole amount refunded, while the dispatcher waits for proof
  of success in the same case. Revert: "undo D37 → only pending and requires_action not final".
- D38. The Payment card takes the order's sold-out refund job: while the job has not succeeded
  the card never says the whole amount was refunded and names the job's observed amount as not
  yet confirmed. The exported amount (D36) is unchanged. Why: a full sold-out refund still
  `submitted` got the completion check, as sold-out orders load no preview. Revert: "undo D38 →
  completion from staff refunds only".
- D39. With the provider's totals, a staff refund watching an `already_refunded` refusal is a
  note below the balance, not a requested line: the refunds the provider lists already cover
  it. With the platform's records it stays a requested line (D35), as it is reserved there.
  Why: paid 100.00, refunded −100.00, requested −10.00, left 0.00 read as a second deduction.
  Revert: "undo D39 → watching refund as a requested line".
