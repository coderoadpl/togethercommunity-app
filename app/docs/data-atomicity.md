# Data atomicity

Together currently requires `DB_DRIVER=node-postgres` in every environment. This
is a boot-time invariant, not a deployment recommendation. The repository uses
interactive Drizzle transactions in runtime adapters, including invoice,
coupon, KSeF, purchase, enrollment, and e-mail outbox paths. The stateless Neon
HTTP driver cannot provide the same interactive transaction guarantee.

The PostgreSQL runtime used on Kubernetes and in local environments — as well
as the legacy Vercel entry point (`entry.vercel.ts`) — therefore connects with
`node-postgres`. Before `neon-http` could be enabled, every operation below
would have to be rewritten as a single SQL statement or a driver-supported
atomic batch, then the environment regression test and this inventory would
change in the same review.

## MUST-ATOMIC operations

Each named operation is one port method. Its writes must commit together or not
at all. An isolation level named below applies to a top-level transaction: a
call nested in another transaction runs as a savepoint and keeps the outer
transaction's level.

<!-- MUST-ATOMIC:begin -->

- Meta conversions: `MetaCapiRepository.decide` records the consent projection,
  evidence and outbox enqueue/delete atomically under the tenant-scoped order
  lock. `MetaCapiRepository.processNext` holds that order lock across the Meta
  HTTP call (bounded by the gateway’s 5 s timeout) and the receipt/retry write.
  Withdrawal and member erasure take the same order lock, so they cannot
  interleave with a send. This is not a lease or an exactly-once HTTP guarantee:
  a crash after Meta accepts can retry the same event ID. A savepoint isolates
  poisoned job processing; rollback preserves the outer lock and permits the
  bounded failure/backoff write. Failure of that write propagates to the
  tenant dispatch boundary, without stalling other tenants or email dispatch.

- Content history: `ProductMetadataRepository.update`,
  `ProductRepository.updateAccessItems`, and
  `CourseArchiveRepository.setArchived` write the previous version with the
  mutation.
- Course structure: `CourseWriteTransaction.run` groups the live writes of a
  course editor save, a course or lesson history restore, a module attach or
  detach, a module edit, a lesson edit, the removal of a deleted lesson from a
  module, and a course archive or restore with the previous version each write
  records in one transaction. For a history restore that is the course or
  lesson write only: the version lookup before it and the audit event after it
  run outside the transaction. Attach and detach commit or roll back the changes
  they need to the module's course list and the course's module order as a
  unit.
- Product-draft deletion: `ProductDraftRepository.deleteDraft` holds the
  tenant-scoped product row lock with `FOR UPDATE` while checking eligibility
  and deleting download assets, prices, and the product with its embedded access
  items in one transaction. Coupon checkout sessions and subscriptions prevent
  deletion. The existing tenant/product foreign key cascades deletion to the
  draft's price history in the same transaction, as detailed in
  [Product drafts](products.md); stored-object cleanup follows commit.
- Privacy and identity: `MemberErasurePort.pseudonymize` commits member
  pseudonymization, buyer conversation scrubbing and attachment-row deletion
  as one unit. Private attachment object deletion is attempted after commit, as
  is the provider cancellation of a subscription recorded after the removal
  listed the member's subscriptions.
  `MemberErasureRequestRepository.create` and
  `MemberErasureRequestRepository.resolve` keep request projections and events
  together.
- Buyer notes: `BuyerConversationRepository.addNote` validates the owner
  revision, locks or opens the conversation, inserts the note and updates
  `lastEntryAt` in one transaction. A shared tenant advisory lock serializes
  it with exclusive member erasure.
- Enrollment and tenant creation: `PurchaseRepository.createMemberGrant`,
  `EnrollmentTransactionPort.run`, and
  `TenantRepository.createTenantWithOwnerGrant` prevent partial grants,
  members, outbox messages, or ownerless tenants.
- Host attachment operations: `TenantDomainRepository.withHostLock` takes a
  transaction-scoped advisory lock for one normalized hostname and supplies its
  transaction-bound domain and audit repositories at `READ COMMITTED`, using a
  dedicated connection rather than occupying the application pool. At most two
  such sessions per pool are active; capacity waiters hold no connection.
  Rate-limit claims precede it and response reads follow commit. Add,
  reclamation and manual detach share it. A manual detach rechecks the expected
  attachment id and workspace under the lock before its provider call. Verification
  and partial proof writes still serialize against deletion through the domain
  row lock. Older writers do not take the host lock; the upgrade order is in
  [Pending reservations expire](custom-domains.md#pending-reservations-expire).
- Pending domain expiry: `TenantDomainRepository.insert` with an expiry input
  locks the existing holder's workspace and domain row before rechecking the
  deadline and all ownership evidence. Expiry deletion, assignment reconciliation,
  append-only removal events and the replacement insert are one `READ COMMITTED`
  transaction. `TenantDomainRepository.expirePending` uses the same protocol
  without an insert. Standalone Vercel expiry stages deletion while holding those
  locks, then retires the external attachment; an expected retirement failure
  rolls back database state through the host operation's commit predicate.
  External deletion cannot be rolled back if the later database commit fails.
  A successful ownership observation ends the expiry path before deletion locks
  are requested. `TenantDomainRepository.patch` records a successful partial
  ownership proof with its append-only evidence in one `READ COMMITTED`
  transaction, so expiry waits for the proof or removes the row first; the proof
  cannot be written onto a replacement. Evidence is re-read after the row lock,
  including when an older server cleared the last DNS observation.
- Domain verification: `TenantDomainRepository.markVerified` takes the
  workspace surface lock, then commits the compare-and-set verification
  update, the winner's `domain_verified` event and, when the domain is the
  workspace's first verified custom domain and no `main` assignment exists,
  the `main` assignment with its event in one transaction.
- Surface assignments: `SurfaceAssignmentRepository.replace` and
  `SurfaceAssignmentRepository.assign` read the current assignments, validate
  the result and commit its projection changes and append-only events under
  the workspace row's `FOR NO KEY UPDATE` lock. `TenantDomainRepository.remove`
  takes the same lock and commits domain deletion, assignment removal, the
  move of `main` to the next canonical alias and the assignment events
  together. The lock serializes these methods with verification while allowing
  concurrent foreign-key checks to take `FOR KEY SHARE` on the workspace row.
  Called outside another transaction, these methods,
  `TenantDomainRepository.markVerified` and `StudioReachabilityRepository.record`
  run at an explicit `READ COMMITTED`, so what they read after waiting for the
  lock includes the change they waited for, whatever the session default is.
- Staff member creation: `MemberCreationTransaction.run` commits the sign-in
  identity, tenant member, any initial manual grants, and the audit event in
  one transaction. It takes the same tenant advisory lock as enrollment and
  erasure, and rolls back every write on a refused grant.
- Refund fulfilment: `OrderStaffRefundRepository.create` locks the order and
  saves the staff request and its packing-choice eligibility together with
  any stock return and packing-list removal. Under the same tenant-scoped
  order lock, `OrderStaffRefundRepository.applyExternalRefundFulfilment`
  checks pickup quantities, staff choices and carrier state, and commits any
  stock returns together with packing-list removal and the event marker.
  The outer payment transaction also commits the staff review email, when
  needed, together with the webhook's other writes.
  `OrderStaffRefundRepository.shipAnyway` puts the order back on the packing
  list and takes back outstanding stock returns in one transaction.
- Payments and webhooks: `PaymentTransactionPort.run` keeps every payment
  projection write, automatic invoice job enqueue, and webhook finalization in
  one commit. `SubscriptionAdoptionTransaction.run` keeps the imported price,
  subscription projection, product grant, and append-only member event writes in
  one commit. On every full refund or chargeback of a product,
  `PaymentRefundRepository.revokeTransferredAccess` runs inside the same
  payment transaction: it locks, in grant id order, every unexpired grant of
  that product and mode that another member holds and that records the buyer's
  member as the member it was first moved away from, revokes those beyond the
  number the buyer's remaining payments still fund, and re-reads until no more remain, failing
  instead of retrying when a revoked grant is still found, so the revocation
  commits or rolls back with the refund.
- Source refusals and their resolution take the same transaction-scoped advisory
  lock keyed by workspace and exact event id before reading or writing rejection
  state. The single lock order is mode lock, workspace claim row, event lock,
  then rejection row. Refusal reads the mode-prefixed processed-event row without
  locking it; a terminal processed event creates no refusal. Claim and finalization
  transactions finish before the separate outcome-resolution transaction takes the
  event lock. Ordinary rejection recording takes that event lock in its own
  transaction before its upsert; nested recording from a refusal re-enters the
  same transaction-scoped advisory lock on the same connection, which PostgreSQL
  permits without a second conflicting wait. No path holds the event lock while
  waiting for a claim-row lock or takes a mode lock after the event lock, so no
  cycle exists. Resolution also runs for consumed and duplicate deliveries, not
  every ignored event.
- Purchase smoke checkouts are the explicit lock-across-provider exception:
  `PurchaseSmokeTransaction.run` takes the smoke fixture advisory lock, re-reads
  the calling key, and writes the consent
  capture, the pending order and the key's checkout binding in one commit, so
  the daily cap and the one-checkout-per-run rule hold across overlapping
  instances. A provider refusal rolls all of it back. The provider checkout call
  runs inside the fixture lock; its key was read earlier. A nested snapshot
  marker transaction is a savepoint, so its shared mode lock remains until the
  outer commit and its lock-timeout reset affects the outer transaction too.
  Ordinary checkout instead commits its pending marker before resolving the
  effective key and calling the provider, outside the mode lock. On the legacy
  Vercel entry point, the 60-second serverless function cap (`vercel.json`)
  bounds it before the payment client's 80-second per-attempt request timeout;
  on Kubernetes, the payment client's 80-second per-attempt timeout (configured
  explicitly with `maxNetworkRetries: 2` in `stripe-checkout-billing.ts`) is
  bounded overall by Caddy's `response_header_timeout 310s`. Only the
  synthetic smoke workspace waits behind it. Key issue, revoke
  and purge, key event writes, and the key rate-limit claim and release take the
  same lock for that workspace only.
- Physical collection: `OrderVerificationRepository.issueLine` serializes on the
  order row and writes the physical line counter and append-only issue event in
  one commit.
- Fulfilment: `OrderFulfilmentRepository.ship` locks the order `FOR UPDATE`
  and rechecks eligibility, so only one manual or automatic dispatch can win.
  For automatic dispatch it also locks the bought shipment and a matching
  `poll` or `manual_refresh` observation `FOR SHARE`. The tenant, order,
  provider, environment, shipment id and status must match, and the label must
  still carry the requested tracking number. A notification alone cannot
  authorize dispatch, and a refunded order is refused for automatic dispatch
  only. The `shipped` status, shipment projection, append-only
  `order_fulfilment_events` row and any buyer e-mail outbox entry commit
  together. The automatic event includes `trackingEventId` and `emailQueued`;
  a failed enqueue rolls back the whole transition. The buyer e-mail of a member
  that is not deleted goes to the member address, read `FOR SHARE` after the
  tenant erasure lock and before the order lock, so the read waits for an open
  change of the address, also one confirmed in another workspace. The row of a
  deleted member is not locked by this read, and the e-mail is queued to the
  address passed in. Its outbox row is marked redacted as it is queued, and the
  claim that picks it up cancels it without sending, unless the address is the
  workspace support address.
- InPost shipments: `ShipxShipmentRepository.acquire` takes the claim on the
  one `order_shipments` row per order with a single `INSERT … ON CONFLICT DO
  NOTHING` or a single conditional `UPDATE` that sets a random
  `operation_token` and `operation_started_at` (free, or older than the
  90-second lease), so two concurrent clicks cannot both create or pay a ShipX
  shipment. `update`, `release` and `finishOperation` are conditional on the
  request's `operation_token` and report `lost_lock` without changing anything
  when another request holds the row, so a finished request never clears the
  next one's claim. Each purchase lifecycle change to `order_shipments` and
  its append-only `order_shipment_events` rows (step, actor and operation token
  where applicable) commit in one transaction: `acquire`, `update`, `finishOperation`,
  `release`, `refreshUnclaimed`, `markLabelFetched` and `discardUnconfirmed`
  each write the projection change and its events together, and `update` and
  `refreshUnclaimed` skip that write when ShipX reports nothing new.
  `acquire`, `update` and `refreshUnclaimed` lock the existing row with
  `FOR UPDATE` before changing it, so a lease takeover, a status change and the
  first purchase time are recorded exactly once. `refreshUnclaimed` writes
  only when the locked row still matches the version read before the ShipX
  call, never clears a tracking number and never changes a bought row. A
  failed event insert rolls the projection change back.
- InPost tracking: `ShipxShipmentRepository.refreshTracked` locks the bought
  shipment `FOR UPDATE`, checks the version read before the carrier call and
  rejects older observations or a cleared tracking number. A status or tracking
  number change commits with its `status_refreshed` event. Advancing only the
  observation timestamp creates no purchase lifecycle event. `refreshTracked`
  and `refreshUnclaimed` append the observation they accept to
  `order_shipment_tracking_events` in the same transaction, also when the row
  itself does not change, and append nothing for a refused one. A later
  reading of the same shipment therefore always finds it. Fulfilment is a
  separate write.
- Tracking observation order: the observations that can decide the shipment
  e-mail are numbered and committed under the `order_shipments` row lock, by
  the two ShipX methods above and by `ShipmentTrackingRepository.record`. For
  one shipment the `sequence` order is therefore the commit order, also when a
  Furgonetka refresh that lost its lease stores its observation late.
  `listInStoredOrder` reads that order, and the first dispatch-relevant
  observation it returns can no longer change, so the
  [e-mail rule](shop.md#automatic-dispatch) gives the same answer whenever the
  history is read.
- InPost tracking schedule: `ShipmentTrackingRepository.scheduleShipx` and
  `ShipmentTrackingRepository.settleShipx` each update scheduling metadata in
  one statement without a purchase event. Settlement requires the original
  due time so it cannot overwrite a newer webhook reschedule.
- Furgonetka tracking: `FurgonetkaTrackingRepository.enqueue` rechecks the
  workspace or inherited organization binding under a shared lock. For a
  matched package it commits the refresh schedule and any new notification
  history row together. Duplicate notifications do not duplicate history;
  a callback without a package id can only schedule a bounded batch.
  `FurgonetkaTrackingRepository.readWebhook` and
  `FurgonetkaTrackingRepository.rotateWebhook` lock the workspace row with
  `FOR NO KEY UPDATE` at an explicit `READ COMMITTED`, so a switch of the
  Furgonetka configuration source they waited for is visible to them.
  `FurgonetkaTrackingRepository.rotateWebhook` and
  `FurgonetkaTrackingRepository.rotateOrganizationWebhook` store a new webhook
  link only while the slot still holds the connection and the link, or the
  absence of a link, that the caller read before. Of two overlapping rotations
  that read the same link, at most one is stored. The other changes no row,
  writes no organization audit event and is answered with a conflict: both
  methods set `READ COMMITTED` themselves, so this also holds when the session
  default is `REPEATABLE READ`. The read and the write are separate
  transactions, so a rotation that reads the link after another one has
  committed replaces it.
- Furgonetka connection settings: `FurgonetkaSettingsStore.change` and
  `FurgonetkaSettingsStore.changeMap` lock the workspace row with
  `FOR NO KEY UPDATE` at an explicit `READ COMMITTED` before they read the
  configuration source, so a switch of the source they waited for is visible to
  them. `change` commits the connection, its credentials and its authorization
  state together and is refused while the workspace inherits the organization
  connection. `changeMap` locks the organization row of a linked workspace
  first, inserts the row of the workspace slot when it is missing, hands the
  connection in effect to the caller's check and then changes only the map of
  that row. An inserted row stays when the check refuses the change.
  `OrganizationFurgonetkaSettingsStore.change` locks the organization row with
  `FOR NO KEY UPDATE`, also at an explicit `READ COMMITTED`, before it reads
  whether a workspace inherits the connection, so a source switch it waited for
  is visible to it. It commits the organization connection, its credentials,
  its authorization state and the organization audit event together.
- Organization members: `OrganizationMemberRepository.addAccount`,
  `OrganizationMemberRepository.changeRole` and
  `OrganizationMemberRepository.remove` lock the organization row with
  `FOR NO KEY UPDATE` and then read the list of owners. The caller must be on
  that list, and the last owner can be neither removed nor given another role.
  They run at an explicit `READ COMMITTED`, so when the only two owners remove
  themselves at the same time, the second one reads a list with one owner and
  is refused. Each commits the member row and the organization audit event
  together.
- Organization settings and secrets: `OrganizationRepository.updateSettings`,
  `OrganizationSecretRepository.set` and
  `OrganizationSecretRepository.delete` lock the organization row with
  `FOR NO KEY UPDATE` at an explicit `READ COMMITTED` before they read which
  workspaces inherit the organization's configuration, so a source switch they
  waited for is visible to them. Clearing the shipping sender and deleting a
  secret are refused while a workspace inherits that configuration. Setting an
  Amazon SES key clears the sender verification and turns off broadcasts in the
  workspaces that inherit the e-mail configuration. Deleting one is refused
  while a workspace inherits that configuration, and otherwise leaves the sender
  verification and broadcasts of every workspace as they are. Each commits its
  change and the organization audit event together.
- Stock: `StockRepository.reserve`, `StockRepository.release`,
  `StockRepository.commit`, `StockRepository.enableTracking`,
  `StockRepository.adjust`, and `StockRepository.setThreshold` each write the
  `product_stock` projection, the reservation rows, and the append-only
  `stock_events` rows of one operation in one transaction (a savepoint when the
  payment transaction calls `commit`). `StockRepository.releaseExpired` releases
  each expired reservation in its own transaction. See
  [Stock reservations](#stock-reservations).
- Invoicing and KSeF: `InvoiceRepository.create`,
  `InvoiceRepository.claimRetry`, `InvoiceRepository.update`,
  `InvoiceRepository.createFrozenKsef`, `InvoiceRepository.checkpointKsef`,
  `InvoiceRepository.withInvoiceOrderLock`, `KsefNumberRepository.allocate`, and
  `KsefSubmissionJobRepository.claimDue` keep projections, events, immutable
  artifacts, sequence allocation, and jobs consistent. `withInvoiceOrderLock`
  serializes on the tenant-scoped order row with `FOR UPDATE`. The billing
  correction and its audit event commit together, before or after an invoice
  claim, never during it. KSeF number allocation, held-row update, frozen
  artifact, lifecycle event, and dispatcher job commit together. The locked
  context also supplies transaction-bound VAT-decision and workspace-settings
  repositories. KSeF issuing and sending use those bindings for their final
  exposure check and `OrderVatDecisionRepository.withOssThresholdLock`.
  The order row is locked before the workspace/mode advisory lock, matching
  `decide`. The exposure read, number allocation and `createFrozenKsef` write
  use the same physical connection and outer `READ COMMITTED` transaction;
  nested transaction calls are savepoints, not additional pool checkouts.
  The advisory lock stays held through the outer commit or rollback. The
  final check re-reads the stored decision, current settings, destination-choice
  coverage and OSS exposure; any changed eligibility refuses the freeze and
  requires a retry. Disabled-handling VIES consultation happens before
  `withInvoiceOrderLock`; no VIES call runs while the order or workspace/mode lock
  is held. VIES remains an external read, not a transactional
  write, and the lock does not serialize changes to the workspace settings. The
  iFirma claim commits before the provider call.
- Coupons: `CouponManagementRepository.create`,
  `CouponManagementRepository.archive`, and
  `CouponRedemptionRepository.createOrderAndClaim` keep coupon projections,
  events, orders, and redemption limits consistent. An approved coupon
  proposal runs inside the change proposal transaction
  (`adapters/db/change-proposal-transaction.ts`), which also records the
  decision: a creation writes its coupon and creation event through
  `CouponProposalRepository.insert`, and an archive writes the status change
  and its archived event through the archive of the same port, which is the
  staff `CouponManagementRepository.archive` bound to that transaction, whose
  own transaction becomes a savepoint of it. Either way the coupon write, its
  coupon event and the proposal decision commit together.
  `createOrderAndClaim` locks the coupon row with `FOR UPDATE` before it counts
  the redemptions. When the workspace has no coupon with that id, it stores
  nothing and answers `false`, as it does for a reached limit. Called outside
  another transaction, it runs at an explicit `READ COMMITTED`, so the count
  includes the claim it waited for. The Stripe webhook handler calls it inside
  the payment transaction, where it is a savepoint and keeps the level of that
  transaction.
- One-stop-shop threshold: `OrderVatDecisionRepository.decide` locks the order
  row with `FOR UPDATE`, takes the advisory lock of the workspace and payment
  mode (`oss-threshold:<tenantId>:<mode>`), and only then reads the stored
  decision and, for an outcome, the threshold totals. The election-reservation
  path passes `readThresholdTotals: false` and skips the totals read; it returns
  independent empty totals to the callback. It runs at an explicit
  `READ COMMITTED`, so an outcome's totals include the sale of a decision it
  waited for. The decision row commits in the same transaction.
  `OrderVatDecisionRepository.withOssThresholdLock` states `READ COMMITTED`
  and takes that same advisory lock while it awaits caller-supplied work. It
  does not take an order lock itself. In KSeF issuing it is called through the
  repository bound to `withInvoiceOrderLock`, after the order lock; its
  transaction is a savepoint of that invoice transaction. The final exposure
  read and frozen-invoice write therefore use the existing invoice connection,
  rather than separate pool connections. Standalone use opens its own
  transaction and does not automatically rebind a caller's other repositories;
  it cannot make writes through those other connections part of its commit.
  Its serialization covers `decide` reservations and outcomes in the same
  workspace and mode, not other modes, workspaces, settings writers or external
  VIES responses.
- Moderation: `PostReportRepository.open`, `PostReportRepository.resolve`,
  `PostReportRepository.resolveAllForPost`, and `MemberRepository.setBanned`
  keep moderation projections and events consistent.
  `PostReportRepository.resolveAllForPost` changes the open reports of a post
  in one conditional `UPDATE` and writes a `post_removed` event only for the
  reports that update changed, in the same transaction. When it waits for
  another resolution of the same reports, it writes nothing for the reports
  that resolution closed. Its caller, the use case that removes a reported
  post, does not check how many reports were resolved, so the second of two
  overlapping removals can answer success although it resolved nothing. The
  post is deleted before, in a separate write: when the resolution then fails,
  the post stays deleted and its reports stay open. A report opened while the
  update runs, or later by a request that read the post before its deletion,
  can stay open.
- Marketing: `ConsentDefinitionRepository.create`,
  `TenantDocumentRepository.create`, `TenantDocumentRepository.saveDraft`,
  `TenantDocumentRepository.publishDraft`,
  `CampaignSendRepository.claimRecipient`, `CampaignSendRepository.update`,
  `SuppressionRepository.record`, and `UnsubscribeTokenRepository.consume`
  keep projections and audit events consistent.
- Marketing sender settings: `TenantSesSettingsRepository.upsertIfSesStateMatches`
  locks the workspace row with `FOR NO KEY UPDATE` at an explicit
  `READ COMMITTED`, compares the stored sender and credentials state with the
  expected one and writes the settings in the same transaction. It writes the
  whole record, including fields it does not compare, such as the sender name.
  A write that requires an organization owner locks the organization row first
  and also checks the ownership, the verified custom domains and the senders of
  sibling workspaces. `TenantSesSettingsRepository.updateQuotaIfSesStateMatches`
  takes the same workspace lock and makes the same comparison, then writes only
  the rate, the daily quota, the number sent in the last 24 hours, the refresh
  time and the sandbox flag. It writes nothing when, at the comparison, the
  state differs or no settings are stored, and the compared state then stays as
  compared until the quota write commits. The sender identity is held by the
  row lock on the settings, the configuration source by the workspace row lock.
  Every write and deletion of a workspace `ses.accessKeyId`,
  `ses.secretAccessKey` or `ses.region` row takes the workspace row
  `FOR SHARE`, which conflicts with that lock, including the first insertion of
  a key. When the workspace inherits the organization's e-mail configuration,
  the quota write also takes the organization row `FOR SHARE` before the
  workspace row; organization credential writes and a change of the
  organization's status lock or update that row. A credential change that
  commits after the quota write is not covered by this comparison.
  `upsertIfSesStateMatches` takes the organization row only when it requires an
  organization owner, so without that requirement a change of the
  organization's status can still commit after its comparison.
- Marketing delivery: `MarketingDeliveryTransaction.run` locks the workspace row
  with `FOR NO KEY UPDATE` at an explicit `READ COMMITTED`, then takes the
  tenant erasure lock and hands the operation repositories bound to that
  transaction: the effective e-mail configuration, both outboxes, the
  notification inbox, sends, campaigns, e-mail events, suppressions,
  unsubscribe tokens and sender settings. What the operation reads through them
  includes the changes of the transactions it waited for, and a failed result
  rolls back what it wrote through them. Queueing a message also reads the
  workspace settings, the consent definition, the consents and the layout, and
  in some callers the link address, through repositories outside the
  transaction. Those reads use another connection, so neither the locks, the
  isolation level nor the rollback covers them, and on a pool of one connection
  they cannot get a connection.
  A change that takes neither lock, such as cancelling a campaign, can commit
  while the operation runs, so `CampaignSendRepository.update` does not write
  the time a rendered body was purged, and the automatic pause after a dispatch
  completion is conditional, as described in the next entry.
- Campaign runs and leases: `campaigns.run_number`, where null counts as zero,
  grows by one when an existing campaign that is not running becomes `running`:
  in `CampaignRepository.transition`, and in
  `MarketingOutboxRepository.retryUncertain` when it reopens a finished
  campaign. A campaign created as running keeps null. A dispatch reads the
  number before it calls the provider, and `CampaignRepository.pauseRunning`
  then pauses only while the campaign is running under that number, so an
  answer to a send of an earlier run does not pause a campaign that staff
  resumed. The pause that a campaign tick makes for a critical reputation runs
  outside a delivery transaction; the same method then pauses only a running
  campaign whose lease the tick still holds, and clears that lease in the same
  statement. `CampaignRepository.finish` and `CampaignRepository.releaseLease`,
  which end a tick, write only the status, the end time and the lease, and only
  while the campaign is running and leased to that worker. After every tick,
  `CampaignRepository.releaseStoppedLease` clears the lease the worker still
  holds on a campaign that is no longer running. `acquireLease`, `pauseRunning`,
  `finish`, `releaseLease`, `releaseStoppedLease` and `retryUncertain` state
  `READ COMMITTED`, and so does `transition` when it starts or resumes a
  campaign; inside another transaction each keeps the level of that transaction.
  For the pause inside a delivery transaction that level is the same;
  `transition` called by the contact campaign schedule runs at `REPEATABLE READ`.
  The dispatch send lookup (`CampaignSendRepository.findById`), the throttle
  reservation (`MarketingThrottleRepository.claim`) and a standalone outbox
  deferral (`MarketingOutboxRepository.save`) also state `READ COMMITTED`.
  These tick operations can wait for another writer; at a `REPEATABLE READ`
  session default an unwrapped operation could then fail with `40001` and end
  the tick before it schedules its continuation. The development scheduler has
  no periodic scan to replace that lost timer. Per-recipient enqueue and cursor writes,
  and delivery-count writes, already run inside `MarketingDeliveryTransaction.run`
  at `READ COMMITTED`; the page of recipients is read before that transaction.
  An empty campaign whose snapshot upper bound is null and whose `toSend` is
  zero finishes and clears its lease first, even when its computed budget is
  zero. Otherwise a tick whose computed send budget is zero requests a
  continuation but keeps its lease until it expires.
- Campaign start and staff changes: `CampaignRepository.transition`, which
  starts, schedules, pauses, resumes and cancels a campaign and returns it to
  draft, writes only the columns it changes, and only while the status, the
  send time, the audience version and the run number are the ones that the
  server read while handling the same request or tick. A resume whose request
  read a pause of an earlier run therefore does not lift the automatic pause of
  the next one. What a page showed before the request is not compared: a
  request from a page that is out of date acts on the run that is current when
  the server reads it. Scheduling also needs the product filter
  and the consent definition that were read, because the recipient snapshot was
  taken for them; other changes ignore an edit of these two.
  `updateContent` needs a status that allows the edit, and `deleteDraft` a
  draft. No method of `CampaignRepository` stores a whole campaign record after
  its creation. A staff change that loses such a race answers `conflict`, and a
  tick that loses the start sends nothing. Resume is accepted only from `paused`,
  never from `scheduled`, even when the scheduled send time is in the future.
  A `transition` to `running` locks the workspace row first and states
  `READ COMMITTED`. Every other `transition`, `updateContent` and
  `deleteDraft` are single statements at the session default: with
  `REPEATABLE READ` there, one that waited for another change of the campaign
  fails with a serialization error instead and writes nothing.
  Contact scheduling shares the first use-case campaign read between audience
  routing and draft validation. A state already invalid on that read answers
  `validation`; a later return to draft does not make that request schedulable.
  Scheduling then locks the campaign row and reads it again under that retained
  lock in its own `REPEATABLE READ` transaction, takes the recipient snapshot
  and calls `transition`. An edit committed before the lock is therefore
  scheduled with its new audience and consent definition. A cancellation or
  other invalid state committed before the locked read answers `conflict`, and
  a deletion `not_found`. A change still uncommitted when the schedule waits
  for the lock gives a serialization error once it commits, answered with
  `conflict` without retrying. A refused `transition` also answers `conflict`
  and rolls back the snapshot with its recipient copies.
  Known limits include edits to a scheduled campaign that does not use a
  contact audience. `updateContent` can store a new product filter or consent
  definition without taking a new snapshot: the tick reads recipients with the
  new values, but only up to the last member of the old snapshot, and a campaign
  whose old snapshot was empty finishes without sending. Rewinding a cursor can
  revisit recipients and distort counters. Broadcast send uniqueness is per
  campaign and address, with an additional contact-ID constraint; both apply
  only to `source = 'broadcast'`. Neither is per person or member ID. After a
  legacy member's address changes and the new address receives consent, an
  explicit cursor rewind can create another
  send record, outbox entry and delivery for that member. Staff pause, resume
  and cancellation do not copy cursor fields; intentional draft and scheduling
  resets still clear their pre-run cursor fields.
  `CampaignRepository.acquireLease` leases only a running campaign on which no
  lease is in force. A campaign that is still paused or cancelled when that
  statement runs is not leased. A standalone lease acquisition that waited for
  a campaign write rechecks the row at `READ COMMITTED`, rather than failing
  merely because the session default is `REPEATABLE READ`. If a pause and resume
  both finish before lease acquisition, the earlier tick may lease the current
  running campaign and send.
  While a campaign remains stopped after a lease, `advanceCursor` refuses the
  next recipient, whose delivery transaction rolls back, and that worker's
  stopped lease is cleared at the end of the tick. This does not recall a
  message from a dispatcher that already passed its campaign status check: each
  such dispatcher can still deliver its current message after the stop, so
  multiple dispatchers can each deliver one.
  A successful resume queues a new tick through `enqueueCampaignTick`; the
  development scheduler runs it as a microtask, and the production cron
  scheduler treats that call as a no-op because it scans running campaigns.
  As with scheduling a campaign, a scheduling failure is returned after the
  successful state transition, without rolling the transition back.
- Marketing quota reservations: `MarketingThrottleRepository.claim` accepts only
  a quota snapshot at least as recent as the bucket's stored snapshot. An older
  snapshot returns `false` without changing the bucket, including its reservation
  count and snapshot time. The bucket does not store the provider's sent count,
  so it cannot safely combine the older caller's `sentLast24Hours` with the newer
  reservation count. Equal snapshot instants share the count; a newer snapshot
  resets it. The comparison and reservation are one conditional update, including
  after waiting for another claim. The in-memory repository follows the same rule.
  A refused dispatch claim follows the existing capacity retry: no provider call,
  the message stays pending in its send record, and the outbox becomes `retry`
  with a future attempt time. The dispatcher ends that pass rather than retrying
  in a loop. A running campaign with pending sends releases its lease and
  requests its next tick at the tick interval. The development scheduler honors
  that time; the production scheduler ignores it and scans running campaigns.
  Each dispatch reads sender settings again. Production attempts to refresh
  provider statistics before campaign and standalone outbox dispatch when the
  stored refresh time is missing or at least 15 minutes old; API enqueue uses
  the same threshold when its quota reader is configured. The development
  campaign timer does not refresh provider statistics itself. A separate worker
  can run sender identity checks, but that maintenance path does not read quota
  statistics; onboarding polling does. Fifteen minutes is the threshold for
  attempting a refresh, not a guarantee, so restored older settings or failing
  refreshes can defer sending without a time limit.
  Reservations are best-effort admission control, not a strict account-level
  daily-quota guarantee. With a quota of 100 and a provider count of 99 in two
  readings, one reservation under each of two increasing snapshot times permits
  101 local authorisations in total, not 101 accepted messages. A reservation
  can precede its provider call, and a newer snapshot resets that reservation
  count. Other senders, including service mail and other workspaces using the
  same AWS account and Region, also consume the SES account quota outside this
  workspace's bucket.
  [SES enforces its rolling 24-hour account quota](https://docs.aws.amazon.com/ses/latest/dg/manage-sending-quotas.html)
  by rejecting a send that would exceed it. The
  [`GetSendQuota` reference](https://docs.aws.amazon.com/ses/latest/APIReference/API_GetSendQuota.html)
  documents neither a delay nor a freshness bound for an accepted message to
  appear in its count; no such timing guarantee is assumed here. Tracking
  reservations across refreshes would require separate accounting and would not by itself account for other
  senders. The limiter intentionally keeps its existing reservation rule.
  A provider daily-quota refusal is classified as `throttled:daily_quota`. The
  marketing send returns to `pending`, its outbox becomes `retry` with the next
  attempt one hour later, and that dispatch pass stops. Campaign counters and
  its `running` status do not change. These refusals do not consume the transient
  failure limit, even after more than eight consecutive refusals. The one-hour
  wait is the application's policy, not an AWS-documented quota reset time;
  [AWS documents refusal and retry behaviour](https://docs.aws.amazon.com/ses/latest/dg/manage-sending-quotas-errors.html),
  and the rolling quota may still refuse the next attempt.
- Marketing outbox expiry: `MarketingOutboxRepository.expireUncertain` takes
  the tenant erasure lock first, at an explicit `READ COMMITTED`, and then
  closes the outbox rows, their sends and the campaign counters. Feedback takes
  the same lock before it locks the send row and the outbox row, so the two
  cannot wait on each other for these rows.
- Transactional e-mail: `EmailOutboxRepository.enqueue`,
  `EmailOutboxRepository.claimBatch`, `EmailOutboxRepository.markSent`,
  `EmailOutboxRepository.markFailed`, and
  `EmailOutboxRepository.markDelivery` keep delivery state, attempts,
  reservations, and events consistent. `markFailed` writes only a row that is
  still `sending` at the attempt count of its claim; a late failure from a
  worker whose lease was recovered writes no state and no event. Its explicit
  `applied = false` also suppresses failure statistics, failure logs and group
  deferral. The attempted send still counts in run/workspace totals even when
  settlement returns an error, throws or arrives late; validation/expiry attempts
  retain their existing accounting without a provider call.
  Memory rechecks that fence after awaiting history; PostgreSQL keeps the row
  locked through settlement. Recovery selects at most the claim limit with
  `FOR UPDATE SKIP LOCKED` and increments each selected lease once. Every
  recovered row already at the calling cap is prioritized and finalized as
  `failed` in the same transaction, before unrelated cap work. Workspace rows
  also receive a failure event in that transaction. Platform rows without a
  workspace have no workspace failure event; their failed outbox projection,
  aggregate scheduler-run totals and address-free terminal row-ID/code log
  retain visibility without changing platform-log privacy. Unselected stale leases stay `sending`. A recovered row of an erased owner that can
  still be cancelled is cancelled in the same transaction instead and is not
  claimed again. Two claims of one row therefore never share an attempt count,
  even when processes run with different limits. Waiting provider refusals use
  `queued`; definite rejection, age expiry and exhausted ambiguous attempts use
  `failed`. The nullable integer `clean_through_attempt` settles with the fenced failure
  write. A prior attempt is clean only when this proof equals `attempts`; claims
  clear it and expired leases leave it NULL. An old worker that increments
  `attempts` cannot leave a matching proof behind. Zero attempts remain clean.
  Clean refusals may exceed the cap only while no ambiguity is known. A terminal
  failure keeps its real attempt number and a far-future due time, preventing
  older workers from reviving it below their cap. `deferTenant` moves only due,
  unclaimed ordinary waiting rows sharing that workspace route after an
  applied account-scoped refusal, even on the refusing message's final attempt.
  Route waiting is separate from that message's retry eligibility. Each sibling
  keeps its own deadline from stored kind and creation time, sharing an exhaustive
  domain age registry with `emailDeadline`; expired rows stay due for termination.
  Invalid payloads with known ordinary stored kinds may be deferred several times,
  but never beyond their useful-age deadline. They become non-deferrable by that
  deadline at the latest; their next claim rejects them without sending.
  Deferral is one set-based `UPDATE` using `id = ANY(ARRAY(<subquery>))` and a
  `FOR UPDATE SKIP LOCKED` ID subquery, without loading payloads or waiting on
  another workspace's locked sibling. The locking subquery is materialized once,
  including with stale statistics (tested with 300,000 older foreign rows and
  10,000 new due rows), not rerun per waiting row. Statement count is one;
  database cost depends on scanned/updated rows, indexes and plan choice, with
  array memory proportional to selected IDs, not constant work. Skipped
  rows keep their due time and remain eligible after release; a later refused
  claim persists their own wait, so they cannot lose eligibility permanently.
  Missing required integration matches only required
  rows; exhausted lifetime starter-pool admission matches only pool-eligible
  rows; workspace-provider refusal matches both ordinary kinds. Message-scoped
  refusals never group siblings. SMTP 4xx at `MAIL FROM` and authentication
  commands, including `AUTH PLAIN`, and `STARTTLS` are account-scoped; `RCPT TO` remains
  message-scoped. A documented daily customer relay limit is account quota even
  with a 550/5.7.1 response. Unknown SES 403 client faults wait as message-scoped
  `blocked`: a repairable permission denial is not a permanent content rejection
  or proof that every send is affected. SES `RequestExpired` clock skew at HTTP
  400 waits as account-scoped `blocked` for clock repair; marketing is unchanged.
  Unreachable SMTP hosts/networks are clean
  only with `syscall = connect`; nodemailer's `CONN` label also occurs after DATA
  and is not sufficient. Deferral does not increment attempts or restore erased
  rows. Both this update and the
  same-pass claim exclusion exempt auth-bearing kinds from the shared routing
  classification: those messages always use the platform transport and bypass
  pool admission. Pool refusal is a clean `blocked` result without provider
  submission; pool limits and accounting stay unchanged. Pending lookups exclude
  terminal failures identified by the far-future due time, including those
  below the cap; lists retain their `failed` status. Erasure still cancels and
  scrubs failed owned sends, including legacy failures, so raising a cap cannot
  restore an erased message. Claims end uncertain queued rows already at or
  above a lowered cap without another send or attempt increment. Blocked-history
  metadata retains only a validated non-personal failure kind and retryable
  flag after erasure, allowing first-block logging without retaining an address.
  Failure logs contain only row IDs and codes for all rows, not just redacted
  ones; scheduler errors retain codes rather than personal provider text. Before
  rethrowing infrastructure failures, the dispatcher logs the operation and only
  an allow-listed diagnostic found through `serializeErrorChain`, including nested
  database causes (generic for unknown text), so opportunistic coalesced runs leave
  evidence without personal data. Scheduler start/finalize failures have their own
  `run-start`/`run-finalize` operation names; initial rendering is labeled `render`. The
  layered sender rechecks the worker deadline after transport selection or
  pool reservation, directly before provider submission; expiry makes no send
  and releases any acquired reservation through unsuccessful settlement.
  See [Provider-aware dispatch](deliverability.md#transactional-provider-failures).
- Hosted document drafts: `TenantDocumentRepository.saveDraft` and
  `TenantDocumentRepository.publishDraft` lock the document row before they
  read or change its versions, so a save and a publication of one document
  take turns. A save writes only the title and the update time of the
  document, never its status. Under the lock it replaces the content of the
  unpublished version or, when the latest version is published, adds the next
  number. A save that waited for a publication therefore becomes the next
  draft and leaves the published version as it is.
- Consent definition updates: `ConsentDefinitionRepository.update` locks the
  definition row before it reads the wording versions, so updates of one
  definition take turns. Under the lock it compares the submitted wording and
  the document version it refers to with the latest wording version and, when
  either differs, adds the next number in the same transaction as the
  definition change. An update that waited for another one therefore compares
  with the wording that one stored. The submitted definition fields replace
  the stored ones, so the later update decides them. The method states
  `READ COMMITTED`, so what it reads under the lock includes what the update it
  waited for has committed. The published version of
  a hosted document is read under the definition lock but without a lock on
  the document: a publication that commits after that read is picked up by
  the next update of the definition.
- Operator retry of uncertain campaign messages:
  `MarketingOutboxRepository.retryUncertain` locks the workspace row with
  `FOR NO KEY UPDATE`, takes the tenant erasure lock and then re-reads the SNS
  confirmation, so it runs before or after an e-mail source switch, never
  beside it. It states `READ COMMITTED`, where the re-read sees what a switch it
  waited for has committed. At `REPEATABLE READ` the re-read would keep the
  snapshot from before the wait and could still see the old confirmation.
- Operator close of uncertain campaign messages:
  `MarketingOutboxRepository.markNotSent` takes the tenant erasure lock, at an
  explicit `READ COMMITTED`, and then, in one statement, selects and locks every
  `uncertain` outbox row of the campaign with `FOR UPDATE`. The number of rows
  that statement returned is the number compared with the count the operator
  confirmed, and only those rows are closed, in the same transaction as their
  sends, the campaign counter and the events. A different number closes nothing.
  The statement waits for locked rows instead of skipping them, because a
  skipped row would be missing from the compared number. A row that leaves
  `uncertain` during that wait is not counted and not closed. The explicit
  isolation level makes the statement see what was committed while the action
  waited for the erasure lock, whatever the session default is.
  The worker's lease recovery (`recoverExpired`) makes rows `uncertain` without
  the erasure lock. It states `READ COMMITTED` and selects the expired rows with
  `FOR UPDATE SKIP LOCKED`, so it never waits for an outbox row while it holds
  others, and the action can wait for it but not the other way round. A locked
  row it skipped stays `dispatching` until a later recovery.
  These limits remain. A row that becomes `uncertain` after the locking
  statement has started stays open; it is counted in `remaining` when it commits
  before that final count. The comparison is by number, not by message: if one
  message left the set and another joined it after the operator read the count,
  the action closes the current set. Above 10,000 open messages the full number
  is compared, the 10,000 with the oldest uncertain time are closed and the rest
  is reported in `remaining`. The action holds the erasure lock while it waits
  for locked rows, and the method sets no limit on that wait. The payload purge
  (`purge`) updates many closed rows without the erasure lock and does wait for
  locked rows. It could meet the action in the opposite order only if at least
  two of the rows it selected were retried, dispatched and became `uncertain`
  again while its one statement was still running.
  The retention update of rendered bodies (`ageOutRenderedBodies`) also updates
  many send rows without the erasure lock. It can meet the action's update of
  the sends in the opposite order when at least two of the sends being closed
  are older than the retention cutoff. In either case PostgreSQL can end the
  action as the victim of a deadlock; it then writes nothing and answers `503
  unavailable` (see [Answers to lock errors](#answers-to-lock-errors)).
- Account e-mail change: `AccountEmailChangeRepository.apply` takes the
  tenant erasure lock of the confirming workspace first, then consumes the
  request, locks the account's member rows in every workspace in
  `tenant_id, id` order and then the account row, writes the new address, rotates the sign-in incarnation, updates
  live memberships, deletes sessions, sign-in tokens and other pending
  requests, and queues the notice to the old address in one transaction. A
  failed enqueue rolls everything back, including the consumed request, so the
  link stays usable until it expires.
- Staff e-mail change and access transfer:
  `MemberEmailReassignmentTransaction.run` takes the tenant erasure lock of
  the workspace first, then locks the member rows it changes (the member, or
  the source and then the receiving member) and only after them share-locks
  an account it found by address. It commits the found or created account,
  the re-pointed or created membership, the moved and revoked grants with
  their provenance and member events, the team activity entry, and the queued
  notices to the old and the new address in one transaction. A refused step or
  a failed enqueue of either notice rolls back every write. Delivery starts
  only after the commit and is not part of it.
- Scheduler telemetry: `SchedulerRunRepository.finalize` writes the terminal
  run and per-tenant results together.
- Surveys: `SurveyRepository.save` writes the current survey and its append-only
  lifecycle event together. `SurveyRepository.submit` validates the locked
  survey and upserts a member's current response in one transaction.
- Tenant settings: `TenantRepository.changeSettings` locks the tenant row with
  `FOR NO KEY UPDATE` at an explicit `READ COMMITTED`, re-reads the settings for
  the update to validate its patch against, and writes only the patched columns
  and the VAT fields the coherence rule clears, so an owner session and a shop
  management key never write back stale values of each other's fields. The
  Storefront assignment, the home space and the first sale that binds taxation
  at destination are read on the connection that holds the lock. An approved
  `settings.update` proposal runs inside the approval transaction and keeps that
  transaction's isolation level; its input does not accept `storefront`.
- Download copies: `DownloadCopyRepository.create` locks the member row with
  `FOR UPDATE`, checks that the member is not erased, and inserts the registry
  row in one transaction to serialize issuance with member erasure.
- Course progress: `MemberCourseProgressRepository.addCompletedLesson` writes
  the progress projection and its `lesson-completion` member event in one
  commit. It locks the member's progress row for the course with `FOR UPDATE`,
  so completions of one member and course are serialized, and writes the event
  only when the locked row did not already contain the lesson.
  `MemberCourseProgressRepository.removeCompletedLesson` removes a lesson from
  the member's rows of one or two courses in one transaction: it locks the
  existing rows with `FOR UPDATE` in course-id order and removes the lesson
  from what each locked row holds, so a failure leaves every row unchanged and
  an overlapping completion is not lost; it creates no row.
  `MemberCourseProgressRepository.setLastViewed` upserts only the pointers it
  is given and never writes the completed lessons.
- Telemetry outbox: `EmailEventRepository.append` and
  `MemberEventRepository.append` write the event, the per-tenant telemetry
  accounting row and the outbox row in one commit, so the outbox sequence
  follows commit order and an event is never stored without its accounting.
- Staged download files of shop management keys:
  `KeyDownloadFileRepository.reserve` checks the staging limits under the
  workspace's and the key's staging locks and inserts the upload or copy record
  with its `started` event in one commit. `KeyDownloadFileRepository.claimCompletion`,
  `KeyDownloadFileRepository.finishCompletion`,
  `KeyDownloadFileRepository.interruptAttempt` and
  `KeyDownloadFileRepository.releaseRecord` lock the record row and write its
  state, attempt, staged file row and append-only
  `change_proposal_download_upload_events` row together.
  `releaseRecord` holds the record row until the storage answers the delete of
  what the record still owns and keeps the record: an attempt clears its
  destination and marks a completing record `failed` with its event; a sweep
  inserts the owed second delete of the upload object, when the record has one,
  and settles the record with its `settled` event in the same commit; a failed
  delete keeps the keys. The retention purge deletes settled records later.
  `KeyDownloadFileRepository.finishDeletion` holds an owed deletion's row until
  the storage answers and deletes that row only when the storage confirms.
  `KeyDownloadFileRepository.discard` and `KeyDownloadFileRepository.sweepStaged`
  move a staged file to the owed deletions in the commit that deletes its row,
  before any storage delete; `KeyDownloadFileRepository.release` does the same
  for the files it releases and only clears the hold of a decided proposal
  whose decision keeps its files proposable.
  `KeyDownloadAttachRepository.attach` turns a staged row into a product file
  version and `KeyDownloadAttachRepository.remove` deletes a file version, each
  in one commit; removal owes the deletion of the object only for a file a key
  staged, never for an owner-uploaded file. The protocol is in
  [Download file prefixes](storage.md#download-file-prefixes) and
  [Download files](shop-management-keys.md#download-files).

- Dormant sign-in clients: `SignInClientRepository.create` checks the active
  workspace under a shared row lock and relies on the hostname primary key to
  reserve it once. The reservation, client record, and `created` event commit
  together. `SignInClientRepository.rotate` checks the expected version under
  a workspace-scoped `FOR UPDATE` row lock; the replacement digest, expiry,
  and version commit with the `secret_rotated` event.
  `SignInClientRepository.disable` takes the same row lock; the retirement,
  cleared fields, and version commit with the `retired` event. Repeating
  disable writes nothing. All three transactions explicitly use `READ COMMITTED`.

<!-- MUST-ATOMIC:end -->

The legacy importer also uses interactive transactions for each import unit and
for each repair batch. It is a maintenance boundary rather than a core port, but
it is subject to the same `node-postgres` constraint.

The importer (`adapters/db/importer.ts`) writes courses, modules and lessons in
three separate transactions, in that order, each at an explicit
`READ COMMITTED`. Each one takes the workspace's change proposal transaction
lock in shared mode, then locks the workspace's existing rows of that one table
that the bundle names, with `FOR UPDATE` ordered by id, and only then compares
the rows it locked with the bundle and writes. An edit that commits while the
import waits for its row is therefore part of the comparison: a row that matched
the bundle only before the edit is updated instead of skipped, and a row that was
deleted is created again under the id the import had planned for it. The report
counts every updated row, but shows replaced values only for the first five
updated rows of each kind, in bundle order: each changed column with its old and
new value, cut to 120 characters. Another workspace's rows are neither read nor
locked, also when they carry the same ids.

A bundle entry is matched to a locked row by the id planned for it, not by the
legacy id the row carries by then. When another writer clears or changes the
legacy id of an existing row while the import waits, as a machine content import
can, the import still updates that row and leaves its legacy id as it found it.
The report counts the row as updated, or as skipped when nothing else differs,
under the bundle's legacy id, and does not mention the change. The verification
after the import then finds one record of that kind too few and fails, unless
another row carries the legacy id.

A row the import creates takes its legacy id as its row id. When a row of the
same workspace already holds that id, or the same run has already planned it for
that workspace, the new row takes the legacy id prefixed with the workspace
slug. When that is taken as well, the import fails before it writes any row of
that bundle; accounts it created for the users and earlier bundles of the same
run stay. This holds for courses, modules, lessons, products, members, grants
and progress, whose primary keys all consist of the workspace id and the row id.
Ids that other workspaces hold, or get in the same run, are neither read nor
counted, so several workspaces can hold rows with the same legacy id and the
same row id. A row that is already stored keeps its id, also when that id
carries the prefix.

None of these transactions locks rows of a second table, so none can cross the
course, module, lesson order of the other writers. Those that lock several
courses at once do so ordered by id as well. A proposal approval or dry run
locks modules and lessons one at a time in an order of its own; the change
proposal transaction lock, which both sides take before any row, keeps the two
apart.

These limits remain:

- The bundle still decides every column it carries. The import replaces an edit
  to such a column whether it was committed before the import or while it waited;
  the lock makes the report and the decision current, it does not keep the edit.
- The waits have no bound of their own. An approval or dry run that waits longer
  than its bound for an import answers busy.
- The three transactions are separate, and so are the later ones for products,
  members, grants and progress. A failure leaves the earlier ones committed, and
  an edit can commit between two of them.
- The ids that references between records use are planned before the first
  transaction. If another writer after that gives a different row the legacy id
  of an entry the import is about to create, or creates a row under the id
  planned for such an entry without its legacy id, the insert fails on a unique
  constraint and that transaction rolls back. Two imports that create the same
  records in one workspace can also deadlock on such a constraint, and
  PostgreSQL then aborts one of them.
- A dry run reads without locks and reports what it saw.
- Products, members, grants and progress are still compared with rows read
  before the first transaction and without locks.
- Two reseeds delete the content of their workspaces without the shared lock and
  in no stated row order, so each can deadlock with an import into one of them:
  the demo reseed (`adapters/db/reseed-run.ts`) for the demo workspaces, and the
  smoke workspace reseed (`adapters/db/smoke-tenant-reseed.ts`), which
  `reseed:acme` and `POST /api/internal/reseed-acme` run. PostgreSQL then aborts
  one of the two.

Automatic invoice requests use a dedicated `auto_invoice_jobs` table. Extending
`ksef_submission_jobs` would require nullable invoice references and a second
job lifecycle before an invoice or its frozen KSeF artifact exists. The separate
queue preserves the existing KSeF invariants with fewer schema and dispatcher
changes. Its webhook event uniqueness constraint prevents duplicate enqueue,
and its order foreign key keeps each job attached to the transactionally created
order. Workers claim rows with `FOR UPDATE SKIP LOCKED`; abandoned running rows
return to the queue after their lease expires. Invoice issuance remains
idempotent by order, so a worker crash after issuance but before job completion
is safe to retry.

Every claim of an `auto_invoice_jobs` row adds one to its `attempts`, and no
other write changes that column, so the count identifies the claim.
`AutoInvoiceJobRepository.reschedule` and `AutoInvoiceJobRepository.complete`
are single `UPDATE` statements that match the row only while it is `running`
with the `attempts` value of the caller's claim. They return `false` and change
nothing after the claim has ended: when its first `reschedule` or `complete`
succeeded, when a later `claimDue` returned the row to the queue because
`locked_at` was more than 15 minutes old, or when the row was deleted. This
holds at `READ COMMITTED`: a late write that waits for the row lock of a later
claim checks the condition again on the committed row. The dispatcher does not
count a refused job as processed, does not return its error and goes on to the
next due job. One run claims at most 25 jobs, refused ones included.

The condition protects the job row only. A worker whose claim has ended can
still issue the invoice and append invoice events until the `reschedule` or
`complete` that ends its work on the job is refused. The order lock and the
current invoice of the order keep two workers from requesting two invoices, but
an iFirma invoice is committed as `requested` before the provider call. When a
worker stalls or stops between that commit and the provider call, the next
claim finds the `requested` invoice, returns it without calling iFirma and
completes the job. If the first worker never resumes, the invoice stays
`requested` without a provider document, and no automatic invoice job issues it
again.

Every claim of a `ksef_submission_jobs` row adds one to its `attempts`, and no
other write changes that column, so the count identifies the claim.
`KsefSubmissionJobRepository.reschedule` and
`KsefSubmissionJobRepository.complete` are single `UPDATE` statements that match
the row only while it is `running` with the `attempts` value of the caller's
claim. They return `false` and change nothing after the claim has ended: when
its first `reschedule` or `complete` succeeded, when a later `claimDue`
returned the row to the queue because `locked_at` was more than 15 minutes old,
or when the row was deleted. The dispatcher does not count a refused job as
processed, does not return its error and goes on to the next due job. When the
refused job ended with an error, the dispatcher logs one warning with the job
id, tenant id, claim number and error message, without invoice content.

The condition protects the job row only. The invoice is guarded separately:
`KsefSubmissionRepository.checkpointKsef` updates it only while the stored KSeF
`version` is the one the checkpoint was built on, and otherwise returns `null`
and changes nothing. `runKsefSubmission` then stops without another KSeF call
and returns an error that marks the refused checkpoint. The dispatcher treats it
like a refused job: not counted, not returned, one warning, next due job. If the
worker still holds its claim, the job is also rescheduled with the longest retry
delay and stores that error.

Each submission call follows an accepted checkpoint that moves the invoice to
`submitting`, and only one worker can have a given version accepted, so two
workers never submit on the strength of the same checkpoint. Neither condition
stops a call that is already due: a worker whose claim has ended can still make
the KSeF calls that come before its next checkpoint. If it stalls between its
accepted `submitting` checkpoint and the submission call, later claims look for
the invoice in the KSeF session and can close that session, queue the invoice
again and submit it in a new session; the stalled worker's submission call can
still go out after that.

Each claim checks the session at most once. `correlationChecks` counts the
checks of the current submission that did not find the invoice; a session
listing that fails and a check that finds the invoice are not counted. A check
without a match adds one, and if the count is then three or more, it closes the
session and queues the invoice again. If closing fails, the next check without a
match tries again. The count is kept when `poll` returns the invoice to
`submitting` on a retryable status, because that is still the same submission:
having been found once brings the limit no closer.

The `submitting` checkpoint that starts a submission adds one to `attempt` and
sets `correlationChecks` to zero in the same version-conditional write. Every
submission therefore needs three checks without a match before the invoice is
queued again on that ground, and a refused checkpoint changes neither value. A
check that finds the invoice with a retryable status queues it again without
waiting for that limit.

The delay after a check without a match doubles with each such check and also
with each earlier submission, up to the longest retry delay, so a new submission
does not restart the delays from the shortest one. The exception is a check that
reaches the limit but fails to close the session: that delay does not depend on
the count, only on `attempt`, doubling with each earlier submission up to the
same longest delay, and it is longer if KSeF asks for a longer wait.

A submission that was started or checked by a worker version without these rules
keeps the count stored then. That count can include checks of earlier
submissions and checks that found the invoice, so the invoice can be queued again
after fewer than three checks without a match, and the delays can be longer. The
next submission that a current worker starts begins at zero.

### Isolation level of lock takers

A transaction that takes a lock and then reads relies on seeing what others
committed while it waited. `READ COMMITTED` gives it that. At
`REPEATABLE READ` its snapshot can be older than the wait: it then decides on
old rows, or fails with a serialization error when it reaches a row that has
changed. Lock takers therefore state `READ COMMITTED` where they open their
transaction and do not depend on the session default.

These transactions set `READ COMMITTED` themselves. The list comes from reading
the code and is not complete:

- payments and refunds: `PaymentTransactionPort.run`,
  `ProcessedPaymentEventRepository.finalize`, the `claim` and `retire` methods
  of `CheckoutInlineAttemptRepository`, the `open`, `claimDue` and `close`
  methods of `FreeCheckoutFulfilmentRepository`, the `claimDue` and `release`
  methods of `OrderRefundJobRepository` and `RefundJobQueue`, and the `create`,
  `applyExternalRefundFulfilment` and `shipAnyway` methods of
  `OrderStaffRefundRepository`;
- orders, stock and shipping: `OrderRepository.create`,
  `OrderDeliveryRepository.correctDelivery`, `OrderFulfilmentRepository.ship`,
  `OrderPersonalizationRepository.correctPersonalization`,
  `OrderVerificationRepository.issueLine`, the `adjust`, `setThreshold`,
  `reserve`, `release`, `releaseExpired`, `lockForCommit` and `commit` methods
  of `StockRepository`, `FurgonetkaShipmentRepository` in `acquire`, `discard`
  and the steps that record an attempt or an intended charge, the `acquire`,
  `update`, `refreshUnclaimed` and `refreshTracked` methods of
  `ShipxShipmentRepository`, `FurgonetkaTrackingRepository.enqueue`, and the
  apply and restore runs of the order billing repair;
- catalogue and content: `ProductRepository.create` and `updateAccessItems`,
  `ProductMetadataRepository.update`, `ProductPublicationRepository.publish`,
  `CourseArchiveRepository.setArchived`,
  `CourseWriteTransaction.run`, the `markReady` and `delete` methods of
  `ProductDownloadAssetRepository`, `ProductDraftRepository.deleteDraft`,
  `LessonEditionTransaction.run`,
  `ImportContentRepository.commit`, the product step of the legacy importer,
  the `save` and `submit` methods of `SurveyRepository`, and the `save` and
  `delete` methods of `SalesLinkRepository`;
- members, access and community: the `addCompletedLesson`, `update` and
  `removeCompletedLesson` methods of `MemberCourseProgressRepository`, the
  `setGrantWindow` and `revokeGrant` methods of `ProductGrantRepository`,
  `PurchaseRepository.createMemberGrant`, `DownloadCopyRepository.create`,
  `PostRepository.purge`, `PushDeviceRepository.register` and
  `NotificationFanoutJobRepository.claimDue`;
- space events: `SpaceEventRepository.update`;
- change proposals: `ChangeProposalTransaction` for approvals and dry runs, the
  `create`, `lockPending`, `transition`, `decide` and `recordExpiry` methods of
  `ChangeProposalRepository`, the `create`, `addItem`, `decide`, `transition`,
  `recordExpiry` and `deleteEmpty` methods of `ChangeProposalGroupRepository`,
  and the `insert`, `release`, `finishRelease` and `recordUpload` methods of
  `QuarantinedImageRepository`;
- shop management keys: the `create`, `revoke` and `purge` methods of
  `ShopManagementKeyRepository`, the `attach` and `remove` methods of
  `KeyDownloadAttachRepository`, and the `reserve`, `claimCompletion`,
  `finishCompletion`, `interruptAttempt`, `releaseRecord`, `finishDeletion`,
  `discard`, `sweepStaged`, `release` and `purgeSettled` methods of
  `KeyDownloadFileRepository`;
- workspaces and organizations: `TenantRepository.createTenantWithOwnerGrant`,
  the `inviteAdmin` and `activateInvitation` methods of `TenantTeamRepository`,
  `OrganizationRepository.createWithOwner`, and
  `EffectiveTenantConfigReader.findStorageInEffect`, which tries the storage lock
  without waiting and answers `switching` when a switch holds it;
- legacy bundle import: the course, module and lesson transactions of
  `adapters/db/importer.ts`;
- Furgonetka connections: `FurgonetkaSettingsStore.read` and `readEffective`,
  `OrganizationFurgonetkaSettingsStore.read`, `rotateOrganizationWebhook` and
  `sanitizeFurgonetkaConnections`;
- invoices: `InvoiceRepository.withInvoiceOrderLock`,
  `OrderVatDecisionRepository.decide`,
  `OrderVatDecisionRepository.withOssThresholdLock`,
  `KsefNumberRepository.allocate`, and the `claimDue` methods of
  `KsefSubmissionJobRepository` and `AutoInvoiceJobRepository`;
- accounts: `ImpersonationSessionRepository.open`,
  `AccountEmailChangeRepository.apply`, `MemberCreationTransaction.run`,
  `MemberEmailReassignmentTransaction.run`, `recordMemberSignIn`, and the
  account checks of a magic-link sign-in and of a password sign-in or sign-up in
  `adapters/auth/create-auth.ts`;
- transactional e-mail: `EnrollmentTransactionPort.run`,
  `PlatformAuthSendLog.settle`, and the `enqueue`, `claimBatch`, `markSent` and
  `markFailed` methods of `EmailOutboxRepository`;
- marketing: the `enqueue`, `claim`, `save`, `recoverExpired`, `reconcile`,
  `markNotSent`, `expireUncertain` and `retryUncertain` methods of
  `MarketingOutboxRepository`, the `record` and `claim` methods of
  `MarketingSnsInboxRepository`, the creation of a campaign that is already
  running in `CampaignRepository.create`, the start or resumption of a campaign
  in `CampaignRepository.transition`, the `acquireLease`, `pauseRunning`,
  `finish`, `releaseLease` and `releaseStoppedLease` methods of
  `CampaignRepository`, the `findById`, `claimRecipient`, `recordPreparation`
  and `update` methods of `CampaignSendRepository`,
  `MarketingThrottleRepository.claim`, `SuppressionRepository.record`,
  `MarketingConsentRepository.purgeStalePending`,
  `ConsentDefinitionRepository.update`, and the `saveDraft` and `publishDraft`
  methods of `TenantDocumentRepository`;
- contacts: the `upsertByEmail`, `update` and `archive` methods of
  `MarketingContactRepository`, the `save`, `addMembers` and `removeMembers`
  methods of `MarketingListRepository`,
  `MarketingContactImportRepository.purgeStaging`,
  `MarketingImportTransaction.run` and `MarketingSignupTransaction.run`;
- privacy: `MemberErasurePort.pseudonymize`, including the contact events it
  appends, `BuyerConversationRepository.addNote`,
  `scrubErasedBuyerConversations`, `repairErasedEmailEvents`,
  `MarketingConsentRepository.purgeStalePending`, the marketing-consent batches
  of `ConsentEvidenceRetentionRepository.purgeExpired`,
  the write pages of `ErasedAddressBackfillRepository`, the send ownership
  backfill, and the `decide` and `processNext` methods of `MetaCapiRepository`;
- demo and smoke fixtures: `PurchaseSmokeTransaction.run`, the writes to the
  keys, key events and key rate limits of the smoke workspace under its fixture
  lock, and both reseed runs.

`TenantSecretRepository.upsertMany` states `READ COMMITTED` exactly when it
takes the workspace row lock. Two lock takers use `REPEATABLE READ` on purpose,
because all their reads must come from one snapshot: the audience snapshot of a
campaign (`MarketingContactAudienceRepository.createSnapshot`) and the contact
campaign schedule. A change of the campaign row that commits while they wait
for it fails them with a serialization error.

An option on a `transaction()` call has an effect only on the outermost one. A
call inside another transaction opens a savepoint and runs at the level of the
outer transaction. When a method above is called inside
`PaymentTransactionPort.run`, an approval or `PurchaseSmokeTransaction.run`,
that level is `READ COMMITTED` when they open the outermost transaction. These
calls are always savepoints and state no level: the address write in
`AccountEmailChangeRepository.apply`, `repointMember` and the account creation
in `MemberEmailReassignmentTransaction.run`, the account creation in
`MemberCreationTransaction.run`, the enrollment inside
`PaymentTransactionPort.run`, and the event assembly in
`MetaCapiRepository.processNext`. The transaction around each of them states
`READ COMMITTED`.

Other transactions that take no lock before their first write are left at the
session default, for example `ImpersonationSessionRepository.end` and `endLapsed`,
`AccountEmailChangeRepository.replacePending`, and the `create`, `claimRetry`,
`update`, `createFrozenKsef` and `checkpointKsef` methods of
`InvoiceRepository`. With `REPEATABLE READ` there, a write that waited for
another change of its row fails with a serialization error.

`scripts/lock-isolation.ts`, run by `config-regression/lock-isolation.test.ts`
as part of `pnpm run test`, reads the `.ts` files of `adapters`,
`apps/server/src` and `scripts`, except those ending in `.test.ts`,
`.fixture.ts` or `.d.ts`. It fails when it finds a transaction there that takes
a row, table or advisory lock without stating `READ COMMITTED`. It finds
`.for(…)` and locks written as SQL, within the limits below, and follows helpers
and repository methods by name through the imports between those files. It asks
for the level as well when the transaction runs work that is not written in
place, or calls a function of the caller with the transaction or a savepoint of
it. It accepts a level that is a literal `isolationLevel` after every spread,
computed or repeated member, written in place or in a `const` declared
`as const` without a type annotation. Exceptions are named in the script with
their reason, and one that is no longer needed fails the test. An exception
covers every transaction of the method it names.

The check reads names in the source and proves nothing about a run. Among the
locks it does not see are:

- a lock that only an `INSERT`, `UPDATE` or `DELETE` takes;
- a lock inside a database function or trigger, and SQL whose lock words come
  from an interpolated value or from joined strings, or have a comment between
  them that is nested more than one level deep;
- a `LOCK` with neither `TABLE` nor a lock mode, except in the form described
  below;
- a lock in a function or SQL text that is assigned to a variable after its
  declaration and outside the transaction;
- a lock taken by a caller's function that is passed on as an argument, called
  by a helper that was given the transaction, or assigned to a variable after
  its declaration;
- a lock taken through a class, `this`, a default or dynamic import, or code
  outside the files named above, such as `core`;
- any lock in a transaction that is not opened by a direct `.transaction()`
  call, for example with a raw `BEGIN`.

A `LOCK` with neither `TABLE` nor a lock mode, such as `LOCK examples`, reads
like an ordinary message. It counts only when it is a whole statement, at the
start of a text or after a semicolon, and that text is written in one of these
places, also in parentheses or with `as` or `satisfies`:

- in a tagged template;
- as the initial value of a variable;
- as the `text` member of an object;
- as an argument of a method named `execute`, `query` or `raw`.

Anywhere else it is not seen, for example in a branch of a conditional
expression, another member of an object, an element of an array, or a string
that a function returns. A name with a `UESCAPE` clause is not seen either.

The check also does not look for a later write to an options constant, for
example through `Object.assign` or another name with a writable type. In the
other direction, a message that contains words such as `for update` counts as a
lock, and so does a message such as `Lock timeout` in one of the four places.

`StockRepository.reserve`, `TenantDocumentRepository.saveDraft`,
`MarketingSnsInboxRepository.record`, `PurchaseRepository.createMemberGrant` and
`PushDeviceRepository.register` wait on a write and then read; tests that run
them with `REPEATABLE READ` as the session default cover them instead.

`READ COMMITTED` gives each statement its own snapshot, not one snapshot for the
whole transaction. `FurgonetkaSettingsStore.readEffective` reads the
configuration source and the organization status without a lock, then the
connection rows under share locks, then the credentials, in separate statements.
A change of the source or of the organization status that commits in between is
not seen, so the result can combine an earlier source with a later connection.

A magic-link sign-in to an existing account compares the account address under
the account lock twice: before the session is created and again after it. For an
account that the link itself creates, only the comparison after the session
runs. When the account moved to another address or no longer exists, either
comparison refuses the sign-in: it redirects with `error=INVALID_TOKEN` and the
link stays consumed. The comparison after the session also deletes that
session. A second-factor challenge is stored after both comparisons, so an
address change that commits just before it leaves the challenge in place; it
still needs the account's second factor.

### Answers to lock errors

PostgreSQL ends a statement with `40P01` (deadlock victim), `40001`
(serialization failure) or `55P03` (lock timeout) because of what another
session does at the same time, and the transaction rolls back. When such an
error leaves a use case, the server error handler
(`apps/server/src/lock-error-answer.ts`) finds the code anywhere in the cause
chain and answers `503 unavailable` with the message `The service is busy; retry
the request`, `retry-after: 5` and `details.retryAfterSeconds: 5`. The answer
holds no database text, and the exception is still recorded on the trace span of
the request. This applies to two groups of routes:

- `GET` and `HEAD` requests under `/api/`, except the paths named below;
- the writes in `ALL_OR_NOTHING_WRITES`, whose business change is one
  transaction or statement. Some of them read again after the commit to build
  the answer. If that read fails, the change is stored and the answer is the
  same `503`, and repeating the request does not add the change twice.

Every other route keeps `500 internal` for these errors:

- webhook, payment, carrier, sign-in and internal routes, so that no provider,
  worker or monitor meets a new answer;
- `GET /api/my/products/:productId/downloads/:assetId`, which can record a
  download before it fails, and documents outside `/api/`;
- every write not in the list. Many of them commit in more than one step or call
  a provider between two commits, for example product, course and lesson changes
  with a content version, posts and messages, imports, member enrollment and
  refunds. There a repeated request could repeat a stored step. The others have
  not been reviewed.

A new write route therefore answers `500` until it is reviewed and added to the
list. Rate-limit counters, the last-used time of a key or a session and key
history rows are stored separately and are not part of the business change.

A use case that translates these errors itself keeps its own answer. Change
proposals, staged download files and the product access list answer `503
unavailable` with their own message and wait time, a buyer conversation answers
a lock timeout with `conflict`, and scheduling a contact campaign answers a
serialization failure with `conflict`.

## Data conventions

Lifecycle records use a current projection plus append-only events. Projection
and event writes belong to the same atomic operation. Scheduler runs are
finalized once. New aggregate identifiers use UUIDs, and new timestamps use
Postgres timezone-aware timestamps unless an existing contract requires a
legacy representation.

Database constraints own row-local and referential invariants. Application code
owns invariants that depend on external systems or a decision spanning
independent aggregates. New list surfaces require explicit stable ordering and
pagination. Concurrency-sensitive aggregates must state whether they use a
unique constraint, conditional write, row lock, or serializable transaction.
Redirect hit counts use one tenant-and-id-scoped SQL `UPDATE` that increments
`hit_count` and sets `last_hit_at`, so concurrent hits remain atomic without an
interactive transaction.

Capturing a lesson edition locks the tenant-scoped `course_lessons` row with
`FOR UPDATE`, shared with content imports, before reading current content and
the latest version and deciding whether to reuse or insert a snapshot in the
same transaction. Marking a version conditionally updates only an unnumbered
row or one with the edition number observed by the caller. Concurrent captures
of different numbers preserve both editions in distinct version rows; a stale
mark or duplicate number returns the existing `conflict` error.

Course structure writes (`CourseWriteTransaction.run`) are one `READ COMMITTED`
transaction that locks with `FOR UPDATE` the tenant-scoped rows the writer
names: the `courses` row before the `course_modules` row when it names both,
and no module row when the named course does not exist. Decisions about the
live state are made under those locks; whatever else a writer reads, such as
the workspace's modules for a module order, it reads after them. Each writer
updates only the columns it needs: a course save the fields it was sent (the
details form of the Studio course editor sends only the fields whose value
differs from the one the form was loaded with or the value a successful save
last sent for that field), attach and
detach the course's module order and the module's course list, and a module
edit the title, prefix and chapters it was sent. Lesson deletion lists the
modules after it deletes the lesson and runs one such transaction for each
listed module that names it: it locks that module row and, when the locked
chapters still name the lesson, writes them without it. The deletion is
committed by then. A transaction that the database ends with a lock timeout, a
deadlock or a cancelled query (`CourseWriteTransaction.runUnlessBusy`) is
logged with the module's id, the other modules and the products are still
cleaned, and the request answers success. A module that is gone, or no longer
names the lesson, when its row is locked needs no cleanup: nothing is written or
logged for it and the request goes on. Any other error, thrown by the database or
returned because the previous version of the module cannot be recorded, stops the
cleanup and answers `500`: the lesson is deleted, modules cleaned before the
error stay cleaned, and the module that failed, the later modules and all
products are left as they were. In every case deleting the lesson again
answers `404`, and a module that was not cleaned keeps the entry of the deleted
lesson, with no version recorded, until a chapter edit without it is saved.
While the entry is there, a chapter save that still contains it is refused with
`400`, and `/api/health/deep` can answer `500` because its `course-content`
check fails when the lesson it loads for a course is missing.
When the deleted lesson was a preview, the content version bump runs before
the modules, in a transaction of its own under the same rule, so an error there
leaves every module and product as it was. The application
sets no lock timeout for these transactions, so on a database without one a
held row makes the request wait instead. Attach and detach
commit or roll back the list changes they need as a unit. A write that waited
for a lock therefore keeps a change another writer committed meanwhile to a
column it does not write. Two requests that both send a value for the same field end
with the later one, so a form opened before another person saved that field
overwrites it when it sends that field. Archive and restore decide whether anything
changes, and build the previous version, from the locked row, and a history
restore of a course keeps the stored module order only for modules attached
when it holds the lock. The content version bump runs after the commit.

A lesson edit is one such transaction that names only the lesson: it locks the
`course_lessons` row and no course or module row. From the locked row it
decides whether the lesson exists and whether the request turns the free
preview on, and it builds the previous version it records. It writes only the
fields the request sent, so an edit that waited for another edit or for a
proposal approval keeps the name, contents, duration or preview flag saved
meanwhile when it does not send that field. A lesson history restore uses the
same write and sends all four fields. When the request turns the preview on,
the courses and modules that decide whether it may are read after the lesson
lock and are not locked, so a course made private or a module moved after that
read is not noticed. The edit does not compare what it sends with what the
sender had loaded: an open lesson form that sends every field still overwrites
newer text saved by someone else. Refusing that needs an expected-version
check, which does not exist.

Lesson attachment deletion (`deleteLessonAttachment`) has no transaction around
its steps: it reads the row, resolves the storage configuration, deletes the
row in one statement and then asks the storage to delete the file. An error
before the row deletion, or a row deletion that the database refuses, a held
row that runs into a lock timeout included, is the answer and leaves both the
row and the file. When another request has already removed the row, the answer
is `404` and this request does not call the storage. When the database
connection breaks after the row deletion is applied but before it is confirmed,
the answer is an error although the row is gone, and the storage is not called,
so the file stays. After a confirmed row deletion there are three outcomes.
When the storage does not confirm the file deletion (no answer in time, a
connection error, an endpoint that cannot be resolved or is not allowed, a
`404` that does not confirm the file is missing, or any other answer that is
neither success nor a `4xx`), the request answers success and the server log
names the workspace, the lesson and the attachment, not the file name. When the
storage refuses with another `4xx`, or returns an error of another kind, that
error is the answer although the row is deleted. An unexpected thrown error
answers `500`, also with the row deleted. In every case where the row is gone,
the same request again answers `404` and nothing retries the file deletion, so
the file can stay in the bucket: members get no new link to it, and a download
link signed before the deletion works until it expires, at most an hour. A
process that stops between the two steps leaves the file too, with no log line.
The storage orphan report lists a file under `<workspace>/lesson-attachments/`
that has no row; a file under the older `lesson-attachments/<lesson>/` prefix
is listed only while its lesson or a recorded version of it exists. The
application sets no lock timeout for the row deletion, so on a database without
one a held row makes the request wait.

Product edits (`ProductMetadataRepository.update` and
`ProductRepository.updateAccessItems`) lock the tenant-scoped product row with
`FOR NO KEY UPDATE` and build any previous version they record from it. A
details edit takes the fields it was not sent from that row, except that it
clears the VAT exemption basis when the rate is not exempt, and checks the VAT,
delivery, sales channel and personalization rules against that row; the
workspace's default VAT exemption basis comes from the settings read before the
lock. Lesson deletion removes the lesson from the access list stored in that row
and locks no course; a product that stays busy keeps the lesson in its list and
the deletion still answers success, while any other error there answers `500`
([Product access](change-proposals.md#product-access)). An
access list save compares the submitted list with the one it read before the
lock. When they differ, it locks the courses the submitted list names, ordered
by id, with `FOR UPDATE`, then the product, and replaces the whole list: of two
such saves that both commit, the list of the one that locked the product last
stays. An equal list is not written, so a different list saved after that read
stays.

Publishing a product (`ProductPublicationRepository.publish`) is one
transaction at an explicit `READ COMMITTED`. It locks the product with
`FOR NO KEY UPDATE`, then its active prices and then the unarchived
product-only spaces that name it, both ordered by id with `FOR SHARE`, reads
its ready files without a lock, and decides from those rows whether the product
has a delivery mechanism and the price it needs. A refusal writes nothing. These
changes meet the same locks, so a publication that finds one of them uncommitted
waits for it, inside an approval within the bounds of
[Lock waits](change-proposals.md#lock-waits), and, when its transaction runs at
`READ COMMITTED`, decides on its result. One that starts while a publication is
open waits for that publication:

- on the product row: an access list save, and the deletion of a file by staff
  or by a key;
- on the price row: a deactivation outside a change proposal, which does not
  lock the product;
- on the space row: archiving or deleting a space, opening it to all members or
  taking the product off its list, none of which locks the product.

A change proposal that deactivates a price locks the price's product and then
the price. The other proposals that change a product, its prices, stock or
files lock that product before those rows, and a group approval locks every
product its items name, in id order, before any item runs, so once it holds any of
them a direct publication of that product waits at the product row, holding no
price or space, whichever item of the group comes next.

Inside a change proposal approval the publication is a savepoint and runs at the
level of the outer transaction. That level is `READ COMMITTED`, whatever the
session default, when the approval opens the outermost transaction.

These windows stay open:

- each of those changes is accepted once the publication has committed, and an
  import can replace the access list of a published product, so a published
  product can end up without an active price or a delivery mechanism;
- in one proposal group, an item that runs after the publication can deactivate
  the product's last active price. The group is applied and answers `200`, and
  the product is published without an active price;
- when an approval runs inside an outer `REPEATABLE READ` transaction, the
  publication reads the ready files from that transaction's snapshot, so a file
  deleted after the snapshot still counts. No production caller runs an approval
  inside another transaction;
- a price or space added or activated in another transaction that is still open
  is not waited for, so a publication that needs it is refused;
- the check counts access list entries and does not lock or read the courses
  they name;
- the content version bump of a direct publication runs after the commit;
- `ProductRepository.setPublished` writes the flag without this check. The only
  use case that calls it unpublishes;
- seeds write published products directly.

Space event edits (`SpaceEventRepository.update`) are one `READ COMMITTED`
transaction that locks the tenant-scoped `space_events` row with
`FOR NO KEY UPDATE`, refuses a deleted event, applies the fields the edit was
sent to that row and checks the event against it, including that it ends after
it starts. An edit does not write the discussion link, so a discussion purged
meanwhile stays unlinked. Deletion is one `UPDATE` that sets only the deletion
time of an event that is not deleted yet, so the first of two overlapping
deletions keeps its time and the later one does not find the event. It states no
isolation level, and neither does a space deletion (`SpaceRepository.delete`),
which removes the event row by cascade. A discussion purge
(`PostRepository.purge`), which clears the discussion link of the event row,
states `READ COMMITTED`: one that waited for an edit clears the link and keeps
what the edit stored, also when the session default is `REPEATABLE READ`. Under
that session default, an event deletion or a space deletion that waited for an
edit, for a deletion of the event or for a purge that clears its link fails with
a serialization error once that change commits.

Two edits of a space event that send the same field end with the one that locked
the row last, and the event form of the Studio sends every field, so a form
opened before another person saved overwrites their text. Refusing that needs an
expected-version check, which does not exist. The edit time is taken before the
lock, so an edit that waited can store an earlier time than the one it replaces.
An RSVP reads the event without locking it, so it can be stored for an event
deleted or moved meanwhile.

Creating a space event checks without a lock that its space exists and is not
archived, so an event can be stored in a space archived after that check. It
commits the discussion post before the event, so a failure between the two
leaves the post without an event. A space deleted between the check and the
event insert is such a failure: the insert is refused by the foreign key and the
post stays. A discussion deleted and purged between the two writes leaves the
event with a link to a post that no longer exists.

A content import (`ImportContentRepository.commit`) writes each record in its own
`READ COMMITTED` transaction. It plans the record on unlocked reads; the
transaction then locks, reads again and decides, and it writes only what it
decided on the locked rows. For every record, also one that needs no content write
(`unchanged`), it takes, in this order:

1. the workspace's change proposal transaction lock in shared mode, so it never
   overlaps a proposal dry run or approval;
2. for a product, the courses its access items name, with `FOR UPDATE`, ordered
   by id;
3. the target's row, when it exists: a course, module or lesson with
   `FOR UPDATE`, a product with `FOR NO KEY UPDATE`;
4. before it creates or updates a course, module or lesson, every product row of
   the workspace with `FOR SHARE`, ordered by id.

It then reads the latest import event of the record's key. When the key and the
target no longer give the planned result (`created`, `updated` or `unchanged`),
because another import wrote the key or the row was created or deleted, the
record is refused with the import's `conflict`. Two imports that create the same
key at once end the same way: the second one refuses its record and its batch
goes on. A refusal writes nothing. The event of a write is dated after the latest
event of its key, so the next import compares its payload with the import that
committed last, not with the one that started last.

When a record omits `createdAt`, the import keeps the one of the locked row, for
all four kinds. For a product, an omitted `salesChannel`, `images` or
`personalization` also keeps the value of the locked row, so one saved in Studio
after the planning read stays, and the two rules for a `membership` are checked
against that row. The other optional product fields are not kept: an omitted
`vatRate`, `compliance`, `variantGroup`, `variantLabel`, `variantPosition` or
`legacyId` is stored as null, also over a stored value. A course version records
the `archivedAt` of the locked course. For a course, module or lesson that it
writes, the import reads the published products and, when there is one, the
modules again, and refuses the record with `conflict` when the target is
reachable through a published product or the module would attach to a course
that is. Publishing a product updates its row, so it waits for an import that
holds these locks, and an import that waited for a publication decides on the
published product. The waits of the import have no bound of their own; an
approval or dry run that waits longer than its bound for an import answers busy.
The import's own dry run (`validateM2mImport`) only reads, takes none of these
locks and writes nothing, so its plan can differ from a later import.

What stays open:

- A field that the record carries replaces a Studio save made after the planning
  read, as it replaces one made before the import. The import does not report it.
- A version stored by an import can differ from the row it describes. A course
  version always says `publiclyVisible: false`. A product version always says
  visibility `listed`, delivery method `pickup` and no checkout consents, and it
  carries no personalization, which no product version stores. The import leaves
  those values of an existing row as they are, apart from a personalization that
  the record carries.
- The courses, modules and lessons a record refers to are resolved, and the
  workspace's VAT settings read, before the locks. Only the courses of a product
  are locked and checked again, and only for being archived.
- The locks do not cover a product that is both created and published while the
  import holds them, nor a change to a module's courses or chapters, or to a
  course's modules, that makes the target reachable through an already published
  product after the import read the modules.
- The demo reseed (`adapters/db/reseed-run.ts`), which deletes all products of
  the demo workspaces in one statement, and the smoke workspace reseed
  (`adapters/db/smoke-tenant-reseed.ts`), which deletes all products of the smoke
  workspace in one statement, neither take the shared lock nor lock product rows
  in id order, so they can deadlock with an import into the same workspace, and
  PostgreSQL then aborts one of the two. The product step of the operator script
  `scripts/import.ts` does not take the shared lock either, but it locks the
  courses its products name and then the products it updates, each in id order.

Survey submissions take a `FOR UPDATE` lock on the member row, when present,
before a `FOR SHARE` lock on the survey row. The survey lock allows concurrent
submissions while excluding edits, deactivation and deletion. Member erasure
locks the same member row and removes their survey responses in its transaction,
so a concurrent submit cannot recreate an erased member's response. The locked
survey is checked for activation, revision and form token before insertion.
A unique `(tenant_id, survey_id, member_id)` index and `ON CONFLICT DO UPDATE`
replace the current member response safely under concurrent submissions. A null
member ID leaves anonymous responses independent. Counts, distributions, NPS
and averages are derived from current responses rather than mutable counters.
Survey updates use optimistic revisions and write append-only lifecycle events;
the scale type cannot change after responses exist. Foreign-key cascades remove
responses and survey events when their survey or workspace is deleted.

Survey CSV exports read the complete tenant-scoped response set and member names
in one SQL statement. PostgreSQL supplies one statement snapshot, so concurrent
submissions cannot shift page boundaries and duplicate or omit exported rows.

## Tenant erasure lock

`lockEmailEventErasure` in `adapters/db/email-event-erasure.ts` takes the
transaction-scoped exclusive advisory lock
`pg_advisory_xact_lock(hashtextextended(tenantId, 814))`, where `814` is the
hash seed that keeps this key apart from other tenant-keyed locks. One key
covers the whole tenant, and Postgres releases it at commit or rollback.

These transactions take it:

- Member erasure: `MemberErasurePort.pseudonymize`, `repairErasedEmailEvents`,
  and the erased-address backfill pages and suppression-key scrubs.
- Account e-mail change: `AccountEmailChangeRepository.apply`, before it
  deletes the request row. It then locks the account's member rows in every
  workspace in `tenant_id, id` order and only then the account row. The
  workspace lock serializes it with erasure in that workspace. Member rows of
  other workspaces are written under their row locks, not under those
  workspaces' erasure locks; erasure there locks its member row before the
  account row, and this matching member-then-account order is what prevents a
  deadlock between the two.
- Staff e-mail change and access transfer:
  `MemberEmailReassignmentTransaction.run`, before it reads or locks a
  member. It locks member rows before any account row it share-locks, the
  same member-then-account order, so it serializes with erasure and the
  account e-mail change in this workspace and cannot deadlock with a
  confirmation from another workspace.
- Staff member creation: `MemberCreationTransaction.run`.
- E-mail outbox: tenant `enqueue`, `markSent` and `markFailed` for a tenant row, the platform
  auth e-mail `settle` for a tenant, and `EnrollmentTransactionPort.run` when
  the caller passes a tenant.
- Payments and orders: `PaymentTransactionPort.run` when the caller passes a
  tenant, order shipment with a buyer address, refund job writes that queue a
  buyer notice or staff alerts, and `FreeCheckoutFulfilmentRepository.open`.
- Buyer conversations: `scrubErasedBuyerConversations`, in a dry run and in
  apply mode.
- Campaign sends: `claimRecipient`, `recordPreparation` and `update`.
- Marketing: delivery transactions, signup form transactions, imports that
  write suppressions, suppression `record`, `purgeStalePending`, the expiry of
  uncertain outbox rows (`expireUncertain`), the operator actions `markNotSent`
  and `retryUncertain`, the marketing-consent batches of the consent evidence
  purge, and the send ownership backfill in apply mode.

Each of these transactions takes the lock before any other lock it takes
itself, with three exceptions: `PaymentTransactionPort.run` takes the workspace
payment settlement lock first, and `MarketingDeliveryTransaction.run` and
`MarketingOutboxRepository.retryUncertain` lock the workspace row with
`FOR NO KEY UPDATE` first. `markSent` and `markFailed` read
the outbox row's tenant with a plain `SELECT` first, which takes no row lock.

Staff single-subscription cancellation is a separate short `READ COMMITTED`
history transaction: member `FOR NO KEY UPDATE`, then subscription `FOR UPDATE`,
then typed request or result append. It takes neither the settlement nor erasure
advisory lock after those rows. The weaker member lock allows a webhook holding
the subscription row to insert its member-event foreign key (`KEY SHARE`) and
commit instead of deadlocking. Request admission rechecks current authorization,
local confirmation, immutable same-key identity, ordered request/result revision
and the less-than-two-minute missing-result guard. Provider reads/writes happen
outside every transaction and row lock, only after acknowledged request commit.
Result append changes no subscription, grant or member projection. PostgreSQL
barrier tests exercise both webhook and erasure lock orders. See
[staff cancellation](staff-subscription-cancellation.md).

The narrower locks that follow have no common order. `pseudonymize` locks the
member row and then the account row with `SELECT ... FOR UPDATE`, and only
later the advisory locks of the import batches that hold the address (seed `3`,
in sorted order of the batch ids), of the marketing address (seed `0`) and of
the address HMACs (seed `815`, in sorted order), one after the other. A signup
form transaction likewise locks the form row before the marketing address, and
a backfill page of e-mail events locks the send or outbox rows before the
address HMACs. An import that writes suppressions takes its batch lock before
any row lock.

Within one tenant every holder other than `PaymentTransactionPort.run`,
`MarketingDeliveryTransaction.run` and
`MarketingOutboxRepository.retryUncertain` starts with the same tenant key,
unless it runs inside the Stripe webhook delivery described below, so two of
these other transactions of that tenant run one after the other and cannot wait
on each other in opposite orders.

One transaction takes the same key in shared mode, through
`shareEmailEventErasureLock`: `BuyerConversationRepository.addNote`, before any
other lock. It waits for every transaction in the list and they wait for it,
while two notes do not wait for each other on this key.

`PaymentTransactionPort.run` in `adapters/db/payment-transaction.ts`, when the
caller passes a tenant, first takes the workspace payment settlement lock,
`pg_advisory_xact_lock(hashtextextended('payment-settlement:' || tenantId, 0))`,
and only then this tenant lock. A Stripe webhook delivery runs it inside an outer
transaction that has already taken the shared workspace payment-mode lock and,
for an organization endpoint, a share lock on the workspace row. Inside the
payment transaction, recording an order of a subscription
(`subscriptionOrderCreatedAt` in `adapters/db/order-dates.ts`, called by
`orders.create` and `createOrderAndClaim`) takes the per-subscription lock
`pg_advisory_xact_lock(hashtextextended('subscription-orders:' || tenantId || ':' || subscriptionId, 0))`,
after the `sales-links:` workspace lock of an order from a sales link and the
coupon row lock of a coupon order. A live checkout payment locks the stock
reservations and `product_stock` rows of its purchase before any of these three
([Stock reservations](#stock-reservations)). The order is therefore settlement
lock, tenant lock, stock rows, sales-link lock, coupon row, subscription lock,
each taken only when it applies. `SubscriptionAdoptionTransaction.run` also takes the settlement
lock, before its own workspace, subscription and customer locks, and never takes
the tenant lock. Nothing else takes the settlement lock, and no transaction takes
it after the tenant lock. At runtime,
only orders recorded by Stripe invoice and checkout events carry a subscription ID, and
those events run in the payment transaction, so every holder of a
`subscription-orders:` lock already holds the settlement and tenant locks of that
workspace. Orders recorded elsewhere, such as test checkouts, simulated purchases
and enrollments, carry no subscription ID and take no `subscription-orders:` lock.

Adoption calls Stripe before that transaction, so no lock is held during the
call. It reads the stored subscription before the call and again under the locks.
Under the locks the checks of the owning workspace, the member and the product
come first, so an adoption for an erased member, for example, is refused without
another call. If they pass and the stored status, period end, cancellation flag or
update time differs, or the subscription was stored in between, the transaction
ends without writing and the adoption starts again with a new call. If that
happens after the third call too, it stops with a `conflict` and nothing saved.
The other checks come after that comparison. One of them refuses a subscription
stored for another member, product or price, so an adoption that finds such a
subscription stored during its call asks Stripe again before it is refused.

When the stored subscription is unchanged and the adoption is not refused,
Stripe's `active` or `past_due` state replaces the stored one, even with an
earlier period end. Any other Stripe state leaves the stored status, period end
and cancellation flag as they are.

When an adoption writes the subscription row, the update time is the server time
at which Stripe's answer arrived, or the stored update time if that is later. A
webhook ignores a `customer.subscription.updated` event created before the stored
update time. Because the adoption takes the time of the answer and not the time of
the write, its own wait for the locks does not make a webhook ignore the event of a
change made during that wait. The event can still be ignored for the reasons listed
below.

Every such write also adds its own `subscription-change` entry to the member
history. An adoption that updates a stored row passes a new change ID that becomes
part of the entry ID, so the entry is added even when the stored update time is
kept and only the cancellation flag changes. A first adoption passes none; its
entry ID is unique because the row ID is new. Other writers pass none either, so
for them a repeated write to a stored row with the same update time, status and
period end still adds no second entry.

Known windows that remain:

- Event times are whole seconds and come from Stripe's clock. The event of a
  change made after Stripe read the state, but before its answer arrived or later
  in the same second, can be ignored. A difference between the two clocks moves
  this boundary either way: it can widen the window, or let an event older than
  the answer be applied. A later event can correct the row; a repeated adoption
  copies the current state while Stripe reports `active` or `past_due`.
- Subscription and invoice events for a subscription that is not stored yet are
  ignored and not replayed after the first adoption saves it. A deletion handled
  between Stripe's answer and that save leaves the subscription stored as
  `active` or `past_due`, and repeating the adoption does not correct it, because
  Stripe then reports a state the adoption does not copy.
- Other handlers do not always store the time of the change they handle, so with or
  without an adoption the event of a change that arrives late can be ignored, or
  applied after something newer:
  - A subscription event stores its own time only when that is later than the stored
    update time. Otherwise it stores the server time of the write, for example for
    a second `customer.subscription.updated` event with the same time as the first.
    The event of a change made between those two times is then ignored when it
    arrives later. No invoice or clock difference is needed.
  - A paid invoice that renews the subscription, a failed invoice that marks it
    `past_due`, and a paid invoice that makes it `active` again after its last
    failed invoice store the server time of the write. The event of a change made
    before that write is ignored when it arrives after it.
  - A paid invoice that does neither, for example for a proration, leaves the update
    time as it is. The event of a change made before that invoice is therefore still
    applied when it arrives after it, unless the stored update time is later than
    the event for another reason.

  A later event can correct the row; a repeated adoption copies the current state
  while Stripe reports `active` or `past_due`.

Purchases, paid renewals and manual grants write an access window through
`createOrRenewGrant` in `core/server/usecases/grant-window.ts`. When two of them
create the first grant of a member and product at the same time, one insert wins
and the other call then finds that grant. It leaves the grant as it is when the
grant has no end date or ends no earlier than the window the call would write;
otherwise it writes its own window. A paid renewal that loses its insert to a
lifetime grant therefore leaves it lifetime.

The write compares the grant's member, start and end with the decision's read
under the row lock. If another call changed one of them in between, the call that
lost its insert reads the grant again and applies the same rule. A shorter grant
that a third call makes lifetime before that write therefore stays lifetime.

A grant that the call finds on its first read, before any insert, is treated
differently: the call writes its own end date, even over lifetime access or a
later end. A paid renewal therefore still puts an end date on a lifetime grant
committed before the renewal read it, and on a stored grant that was changed to
lifetime while the renewal waited for its row.

Known grant windows that remain:

- If a call loses its insert and the grant that won is then revoked or shortened
  to end before the window the call would write, the call's window replaces that
  revocation or shortening. This holds for a change committed before the read the
  call decides on, or between that read and the call's write. The same call
  handled after the change replaces it too. Before this rule the change stayed. A
  shortened grant that still ends no earlier than the call's window is kept, and a
  change made after the call decided to keep the grant stays.
- A staff grant that loses its insert to a longer grant gets a success answer
  while the longer grant stays, and the answer does not show the kept end date;
  the answer had no end date before this rule either.
- When an insert stores nothing and no grant is found afterwards, for example
  because a live grant blocks a test-mode insert, `createOrRenewGrant` returns the
  ID of a grant that was never stored, as it did before this rule.

The key is per tenant, so it does not order transactions of different tenants.
They can still wait on the same row lock: the account e-mail change
confirmation writes the account's member rows in every workspace and the
account row, and member erasure in another workspace locks its member row and
then the account row. The confirmation locks all of those member rows in
`tenant_id, id` order before the account row, the same member-row-then-account-row
order erasure uses, so the two can wait on a row lock but never in opposite
orders.

An order shipment with a buyer e-mail, for a member that is not deleted, takes
the tenant lock, then the member row `FOR SHARE`, then the order row
`FOR UPDATE`. For a deleted member it takes the tenant lock and then the order
row, with no lock on the member row in between; the foreign key check of the
outbox row takes `FOR KEY SHARE` on it later. A shipment without a buyer e-mail
takes neither the tenant lock nor a member row lock before the order row.

With a buyer e-mail, the shipment reads the order's member without a lock first
and refuses with `fulfilment_conflict` if the locked order names another member.
The member row comes before the order row because a delivery correction
(`OrderDeliveryRepository.correctDelivery`) locks the member row and then the
order row and does not take the tenant lock. For a deleted member the
correction refuses before it locks the order. The account
e-mail change locks member rows and the account row but no order row. The staff
e-mail change and member erasure hold the tenant lock of the same workspace, so
they never run beside a shipment with a buyer e-mail. None of these can wait on
such a shipment in the opposite order.

The trade-off is serialization: within one tenant, these transactions run one
at a time, so a long campaign batch, payment or erasure delays the others for
that tenant. Different tenants hash to different keys, so the tenant lock never
makes one tenant wait for another, apart from hash collisions; row locks on
shared rows, such as an account's member rows and account row, still can. In
exchange, a send, a payment notice or a feedback event that starts before an
erasure either commits first and is then scrubbed, or starts after the erasure
commits and observes the erased state.

## Stock reservations

`StockRepository.reserve` takes the row lock through its conditional update
`reserved = reserved + 1 WHERE on_hand - reserved >= 1` on each tracked product,
in product-id order, so concurrent checkouts for the last piece serialize on the
`product_stock` row and exactly one succeeds; a sold-out product rolls back the
reservations already taken in the same call. Release and commit lock the
reservation row first (`UPDATE ... WHERE status = 'active'` or
`SELECT ... FOR UPDATE`) and the `product_stock` row second, so the expiry sweep
and a late payment webhook never deadlock and end in exactly one terminal state:
whichever runs second sees the other's status. Commit locks every
`product_stock` row it touches, reserved or not, in one pass in product-id order
before any update, the same order `reserve` uses. A release by checkout, the
return of a staff refund, shipping a refunded order anyway and a
[group of change proposals](change-proposals.md#approval-as-one-unit) take their
rows in that order too. Product-id order here compares the UTF-8 bytes of the
ids, both in the queries (`COLLATE "C"`) and in the code, and does not depend on
the collation of the database. A committed reservation makes
a retried commit a no-op; a released one is committed late. A commit for a
tracked product without a reservation row inserts a committed row under the
unique `(tenant_id, checkout_snapshot_id, product_id)` index with `ON CONFLICT
DO NOTHING`, so concurrent retries decrement `on_hand` once. A commit without a
checkout snapshot checks, under the `product_stock` row lock, for an earlier
`committed` or `committed_late` event carrying the same `orderId` and does
nothing when it finds one, so webhook retries of such an order decrement once;
the partial index `stock_events_tenant_product_order_commit_idx` on
`(tenant_id, product_id, reference->>'orderId')` for those two event types keeps
that lookup off the product's full event history.
The payment webhook locks the `product_stock` rows of a live checkout through
`lockForCommit` before it records the order, which takes the sales-link lock
when the order came from a sales link.
A simulated purchase that has a sales link, a physical product, or a tracked
product at a price that is not recurring therefore attempts the reservation
before it records its order. It commits stock only if it obtained at least one
reservation; otherwise it takes no stock row at commit, even for a product
tracked in the meantime. Both purchase paths thus take the stock rows first and
the sales-link lock second and do not deadlock on each other over stock rows
visible to both at their initial lookups for each product. When tracking becomes
visible after a payment, or a simulated purchase that commits stock, has checked
that product, its row can be locked only in the commit, after the sales-link
lock, so a deadlock over that row remains possible. `on_hand` and
`reserved` carry `CHECK (>= 0)`; the commit clamps `on_hand` at zero and records
the shortfall as an `oversold` event. The payment webhook first calls
`lockForCommit` in the payment transaction, which takes the same locks in the
same order and keeps them until that transaction ends. It does so for one-time
and recurring prices alike, before the grant and the order take their foreign-key
locks on the product, so a payment that waits here for the stock row held by a
file change of the same product does not yet hold a lock that the file change
needs. A product whose tracking becomes visible after
`lockForCommit` has looked that product up is not covered, even when
`lockForCommit` has not yet looked up the other products: the payment locks that
row only in its commit.
For a one-time price, a late line that no longer fits cancels the whole
order instead of committing; a payment for a recurring price is never cancelled
for a shortage and commits as described above. The `order_refund_jobs` row of a
cancelled order is inserted in the same transaction. Its unique
`(tenant_id, order_id)` and `idempotency_key` indexes keep one refund job per
order. The refund dispatcher saves a job's new state and the staff alert rows
for that state in the e-mail outbox in one transaction, so a failed alert write
leaves the job unsettled and it is retried. Stock events are never updated or
deleted except through the product foreign-key cascade when a draft product is
deleted.

A zero-value checkout inserts its `free_checkout_fulfilments` row, already
leased (`attempts = 1`, `locked_at` set), before it records the order. The
insert takes the tenant erasure lock in its own transaction first. The order
itself is recorded through the ordinary payment-event claim. The dispatcher
claims one due pending row at a time with `FOR UPDATE SKIP LOCKED`, so
concurrent dispatchers never take the same row, and a settle succeeds only while
`locked_at` still matches the lease it claimed. A lease that runs out makes the
row due again with the same event id; a row that has used its 8 attempts is
leased only to be closed. Closing a row locks it `FOR UPDATE` before it reads
the payment event, so it waits for a payment transaction that holds the row and
ends completed when that event was recorded, failed otherwise. Member erasure
fails the member's pending rows inside its own transaction; a settle that still
holds an old lease then finds no pending row and changes nothing. Every
fulfilment attempt reads its row `FOR UPDATE` inside
`PaymentTransactionPort.run`, after the tenant erasure lock, and refuses a
failed row before it writes. An attempt that took the lock before the erasure
commits its member, grant and order first, and the erasure then processes them
with the rest of the member's data. An attempt that takes the lock after the
erasure committed records no member, grant or order for a row that the erasure
closed, even when it was claimed earlier. A row stored after the erasure is a
new purchase and is fulfilled normally.

## Checkout continuations and repeated free requests

The checkout Pay button and the continuation after a parcel-locker lookup use
one readiness predicate on each page. Readiness requires successful payment
configuration and product data. Each present cart line uses its initial
per-product offer query, or the catalogue query for a suggestion added later.
Adding a line whose source is absent from the current cart refetches every
distinct source of the next cart. Pay waits for those requests to settle, and
also waits during a background refresh of any present source. An offer refresh
is shown as loading, not as a payment redirect. Present sources must all have
the highest successful `contentVersion` observed by this mounted cart, including
its catalogue and removed-line queries. The page retains that revision and its
tenant/legal data even if the source is removed or later returns an older
revision. Unequal or older present revisions disable Pay and offer Retry for
all distinct present sources. Removed-line failures do not themselves block the
cart or enter Retry; a higher successful revision they disclosed still sets
the minimum revision for payment. Product, price, currency, shipping and
marketing-consent eligibility come only from present lines.

The cart compares the current query-cache states and the represented offer
snapshot immediately before a submit or held continuation starts a session.
Both continuation keys include that offer snapshot, so a revision or legal-data
change invalidates a hold even when prices and submitted fields are unchanged.
Matching content revisions are a browser consistency check, not a transactional
server snapshot or a quote locked until payment. A change not yet observed by
the browser can still happen after its last read; the server prepares checkout
from its own current data. Once a cart session starts, the cart retains the
submitted lines' stock and quantity caps while identifying that pending session
or displaying its inline card form. A stock refresh caused by that checkout's
own reservation therefore does not reduce its submitted quantity, show it as
sold out or discard its provider response. Prices and the highest observed offer
revision remain live. A buyer edit, a changed price or a changed revision still
invalidates the session; a failed session or return from hosted payment releases
the retained stock view.

The API client has no global application-level request timeout. Cart activation
refreshes and explicit Retry batches, including Retry in the revision warning,
have a 10-second deadline. At that deadline the cart cancels the exact affected
queries, leaves the form and shows the existing error/Retry view. Editing and
Pay return only after a successful Retry; a late response from a cancelled
batch cannot replace the retry's data.

Automatic background refreshes, including focus refresh and a stock-refusal
refresh, do not use that batch deadline. While one is pending, the cached cart
remains visible and Pay is disabled with the loading label. If no session or
locker/confirmation hold is pending, the other form controls and Remove remain
available; a revision-warning Retry is disabled while fetching. A request that
never settles produces no timeout error or active Retry by itself. Removing
the affected source, where another cart line remains, or reloading the document
can leave that state. Other API calls retain their existing cancellation and
timeout behavior.

The page's other visible-form loading, price, delivery and payment conditions
still apply. A failed refresh with cached data is not ready. The held
continuation is invalidated in a layout effect when the page's committed request
key or selected pickup-point code changes, readiness becomes false, or the
component unmounts, before passive effects run. The single
checkout uses its full purchase key, including the resolved return URL; the cart
key includes its submitted request and return URL. Request keys compare their
represented values, including the single checkout's normalized buyer address,
not every raw input spelling. `pagehide` also ends the hold when the component
survives in the back-forward cache. A new press after return may start checkout;
the old lookup alone cannot. These are browser continuation guards, not
server-side request deduplication or cancellation of a session already started.

A persisted browser return releases the paid hosted checkout submission guard.
A free checkout accepted with `free: true` instead keeps its original status
address for the page's lifetime and shows a submitted notice without a payable
form, including after a persisted return. Stopped hosted navigation offers the
same returned URL without a second checkout request. These are browser guards,
not durable request bindings; they do not deduplicate reloads, tabs or API calls.

Identical repeated free single-product and cart requests, even with the same
`inlineAttemptId`, currently create distinct consent captures, checkout
snapshots, free fulfilment event IDs and orders. Free fulfilment is idempotent
for a stored event ID, not for the browser attempt. The paid attempt repository
advances its generation on each claim and fences provider sessions; its
provider-only fields do not persist a free request's original result. No
migration or free-attempt result binding is added, so that limitation remains.
Giving only the event a deterministic ID would not make the earlier consent,
coupon and stock-reservation preparation idempotent. Ordinary hosted requests
without an attempt can also leave two payable sessions. The
[server-owned hosted attempt protocol](hosted-checkout-attempts.md) is a
schema-dependent proposal, not an implemented duplicate-charge safeguard.

## Sales links and order lines

Sales links use a current projection with an ordered JSON product list and
append-only revision events. Save and delete serialize per workspace with a
transaction-scoped advisory lock; revision checks reject stale edits. Product
rows are share-locked in id order, after that advisory lock, during activation to
validate workspace ownership and publication. A
[group of change proposals](change-proposals.md#approval-as-one-unit) follows the
same order before any item runs: the workspace settings row when an item changes
settings or can move the content version, the advisory lock when an item writes a
sales link, the products in id order, the stock rows of the changed products in
the order of [Stock reservations](#stock-reservations), and then, exclusively,
the products of file changes and draft deletions. A payment can hold the shared settings row, stock rows and key-share
locks on the products it newly grants when it takes the advisory lock, so a
group that holds that lock never waits for a product or stock row in that step;
when another transaction holds a conflicting lock on one of them, it answers busy
instead. The remaining windows are listed in the same section.
The operator script `scripts/import.ts` locks the products it updates in one
id-ordered statement.
Deletion marks the projection deleted and preserves its events.
Paid-order creation takes the same workspace lock before insertion; deletion
refuses a link referenced by a paid, partially refunded or refunded order.
An already-started checkout may still finish after deactivation or deletion,
using its immutable checkout snapshot.

Order lines are stored as ordered JSON in the order row, so the ledger and its
lines are inserted atomically. The payment transaction includes enrollment and
coupon redemption as before. Legacy insert callers receive a single-product
snapshot through an additive database trigger; new checkout callers supply the
frozen snapshot. The verification token is randomly generated by the database
and protected by a unique index. Existing orders receive a one-line backfill
and an independent token.

Physical collection locks the tenant-scoped order row with `FOR UPDATE` before
checking its payment status, physical line and unissued counter. An already
issued line returns a conflict without changing the projection or event history.
The same transaction increments
the line's `issuedCount`, preserves its first issue timestamp and staff user,
and appends an immutable `order_issue_events` row containing the staff user,
timestamp and resulting count. Concurrent issue requests serialize on that
order row: exactly one request can change the count from zero to one, and the
others return a conflict. The quantity-one cap keeps events consistent with the
projection and prevents duplicate collection. Reading or scanning a verification token does not write an event.

Marking an order as shipped follows the same pattern. The repository locks the
tenant-scoped order row with `FOR UPDATE`, re-checks the payment status and the
`to_pack` fulfilment status, then sets `fulfilment_status = 'shipped'` and
`orders.shipment` and appends an `order_fulfilment_events` row. When the
shipment carries a buyer e-mail and the locked order has delivery details, it
also inserts the `order-shipped` outbox row with its queued e-mail event. A
shipment without a buyer e-mail inserts neither, and one with a buyer e-mail for
an order without delivery details is refused before any write. If the outbox
insert fails, the transaction rolls back and the order stays `to_pack`. A unique
index on the tenant, order and event type backs the row lock. A queued e-mail is
dispatched only after commit, so a refused shipment never sends a message.

## Order change log

Every insert into `orders`, and every update that changes at least one column,
appends a row to `order_changes` with the workspace, the order ID, the writing
transaction's ID (`xact_id`, `xid8`) and `changed_at`. Two `AFTER ... FOR EACH
ROW` triggers on `orders` share the `record_order_change()` function, so the row
commits or rolls back with the order write and no repository method has to
remember it: payment, test checkout completion, refunds, collection, shipping and
member erasure are all captured. An update that leaves the order row identical
is not logged.

`invoices` has the same pair of triggers through `record_invoice_order_change()`,
which logs the invoice's order in the invoice's workspace, so issuing an invoice
or changing it produces an entry. It logs only an order of that same workspace,
so an invoice row whose workspace disagrees with its order's is still written
and appears in no feed. `order_refund_jobs` logs its order through
`record_refund_job_order_change()` when a job is created and whenever its
`status` changes (migration `0167_order_refund_job_changes`), because the feed
entry of an order cancelled out of stock carries `refundJobStatus`; a job write
that leaves the status unchanged, such as a scheduled status read, is not
logged. The feed entry (the order list entry) also
carries values from `members` (the buyer's e-mail address and name), `products`
(the title) and `sales_links` (the title); they are read at fetch time, and a
write to those tables alone is not logged. `coupons` adds the coupon code,
which no write path changes. Triggers on `members` and `products` would have to
log one row per order that references the changed row, and both tables are
written in bulk by the import, which updates every changed member and product in
one transaction.

The read is scoped to one workspace, ordered by `(xact_id, id)` and returns only
rows whose `xact_id` is below the `xmin` of the reader's snapshot, so every
transaction that could still add a row before the cursor has already finished.
The cursor is `<epoch>.<xact_id>.<id>`; clients treat it as opaque. Ordering by `id`
alone would skip changes: a transaction can take a lower `id` and commit after a
reader has passed a higher one. The price is that the feed lags behind the
oldest transaction still open on the database server.

Transaction IDs and `id` values are meaningful only on the database that issued
them, so a move or a restore would leave clients holding positions of another
timeline. The single-row table `order_feed_epoch` holds a random epoch (32
hexadecimal characters, created by the migration with `gen_random_uuid()`), and
every cursor carries it. A cursor with another epoch is answered with
`feed_cursor_reset` and a fresh cursor at the current end of the workspace's
log: the largest settled `(xact_id, id)` of that workspace, or position `0.0`
when it has none, so it never points into another workspace's rows. A cursor
of the current epoch whose `xact_id` is at or beyond `pg_snapshot_xmax` of the
current snapshot cannot come from this database, so it is answered the same way
with a fresh cursor of the caller's workspace. The epoch stays as it is: the read
runs in a `READ ONLY` transaction, so a forged cursor cannot change what any
other workspace's cursors mean. The guard uses only the snapshot functions, no
control functions that a hosted database may refuse. A restore to an earlier
state can leave cursors behind the current position that the guard cannot tell
apart, so only `pnpm run orders:rotate-feed-epoch` changes the epoch: the
[move and restore runbook](deployment-environments.md#order-change-feed-after-a-move-or-restore)
runs it explicitly. Only `app/scripts/vercel-build.ts` runs it automatically
after migrating legacy Vercel preview and staging databases; Kubernetes
migrations run `node adapters/db/migrate.js` only, so epoch rotation after a
restore must be run explicitly with `pnpm run orders:rotate-feed-epoch`.

The rows are kept without a retention purge for now. Deleting an order, for
example through a product deletion, deletes its change rows.

Creating the triggers takes a `SHARE ROW EXCLUSIVE` lock on `orders` and
`invoices`, which blocks order and invoice writes until the migration
transaction commits. Deploy migration
`0157_order_changes` in a quiet window. The column type and the snapshot
functions need PostgreSQL 13 or later.
