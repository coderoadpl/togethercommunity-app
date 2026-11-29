# PRD: DPD shipping through a multi-carrier broker (Furgonetka)

Status: draft, 2026-11-28. Research read on 2026-11-28 from the providers' own
documentation (sources in [Appendix A](#appendix-a-sources)).

## 1. Introduction

The shop ships physical products with InPost (lockers and courier) through the
InPost ShipX integration, and with any other carrier by hand (`carrier: 'other'`,
typed tracking number, no link). Workspace owners want DPD (courier to an address
and DPD Pickup points), created from the order page like an InPost label, without
signing a contract with DPD.

Two routes exist:

| | Furgonetka (broker) | DPD Polska direct |
|---|---|---|
| Account | self-service, private or business (NIP) | through a DPD commercial adviser, company data required |
| Multi-tenant model | terms §13 (13)–(17) allow an OAuth application run by an integrator for many users, each user consenting | one login, password and MasterFID per customer; no delegated consent |
| Auth | OAuth2 `authorization_code` + one-time `refresh_token` (access 30 days, authorisation up to 3 months) | HTTP Basic + `x-dpd-fid` header |
| Sandbox | `api.sandbox.furgonetka.pl`, own sandbox accounts and OAuth apps | `dpdservicesdemo.dpd.com.pl`, shared public demo credentials |
| Carriers | DPD, InPost lockers and courier, DHL, UPS, GLS, FedEx, Poczta Polska, ORLEN Paczka, more | DPD only |
| Courier pickup | separate call (`/pickup-commands/{uuid}`); drop-off through `pickup.point` | separate call (`packagesPickupCall`) |
| Tracking | `GET /packages/{id}/tracking`, optional webhooks (no signature contract) | SOAP InfoServices, polling only |
| Price | published retail list, e.g. DPD Pickup automat→automat up to 2 kg 8.99 PLN net / 11.06 gross (read 2026-11-28) | individual contract |
| Payment | prepaid balance; monthly invoice only for business accounts | contract invoice |
| SDK | none for Node; hand-written adapter | none official; hand-written adapter |

**Recommendation: Furgonetka first, DPD direct not planned.** Furgonetka is the
only route a small shop can use without a DPD contract, its terms explicitly
allow a platform to act for many independently consenting accounts, one
connection also covers InPost and other carriers, and it accepts a workspace's
own carrier contract (own carrier contract, 0.19 PLN net system fee per parcel), so a
workspace that later signs with DPD keeps the same integration. DPD direct is
revisited only when a workspace with its own DPD contract asks for it and the
broker fee matters; the provider port below keeps that door open.

## 2. Goals

- A workspace owner connects their own Furgonetka account (sandbox and production
  separately) in Studio, without pasting passwords.
- A delivery option can be DPD courier (to an address) or DPD Pickup (to a point);
  the buyer picks a DPD Pickup point at checkout and the phone and point are
  validated before payment.
- Staff create the DPD shipment from the order page with an explicit sending method
  and a "what will happen" list (price, sending method, receiver, point, label
  format), print the label, and mark the order as shipped as a separate step.
- Nothing is booked with a carrier that staff did not choose on that screen: no
  implicit courier pickup, no silent purchase, no automatic "shipped".
- The buyer sees a DPD tracking link in the order and in the shipment e-mail.
- The existing InPost ShipX flow and its tests stay unchanged.

## 3. User stories

### US-001: DPD as a carrier for manual shipping (slice 1–2)
**Description:** As staff, I want to mark an order as shipped with DPD and a tracking
number so the buyer gets a working DPD tracking link, even before the broker
connection exists.

**Acceptance criteria:**
- [ ] `carrier` accepts `dpd` on delivery options and on "Mark as shipped" (Studio, CLI, API).
- [ ] The tracking link for `dpd` is `https://tracktrace.dpd.com.pl/parcelDetails?p1=<number>`.
- [ ] The release before the writer change can still parse every order and snapshot
      that the new release writes (`core/domain/shipping-rollback.test.ts`).
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-002: Connect a Furgonetka account
**Description:** As a workspace owner, I want to connect my Furgonetka sandbox and
production accounts so the shop can create shipments in my name.

**Acceptance criteria:**
- [ ] Studio → Settings → Shipping → Furgonetka shows two connections (Sandbox, Production), each with **Connect**, **Connected as <account e-mail, masked>** and **Disconnect**.
- [ ] **Connect** sends the owner to Furgonetka's consent page and back; the callback verifies a single-use `state` bound to the workspace, the environment and the owner's session.
- [ ] Tokens are stored only as encrypted tenant secrets; no token or code appears in logs, responses, telemetry or error messages.
- [ ] A refresh that fails leaves the connection in **Reconnect needed**, shown in Studio and on the order page; nothing silently falls back to the other environment.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-003: Choose a DPD service per delivery option
**Description:** As a workspace owner, I want a delivery option to say "DPD courier"
or "DPD Pickup" so checkout and labels know what to do.

**Acceptance criteria:**
- [ ] A delivery option with carrier `dpd` has `pickupPoint` `none` (DPD Classic to an address) or `dpd_pickup`.
- [ ] Options store the service kind, never a Furgonetka `service_id` (those are per account and per environment and are resolved at label time from `GET /account/services`).
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-004: Pick and validate a DPD Pickup point before payment
**Description:** As a buyer, I want to choose a DPD Pickup point and have my phone
checked before I pay, so the parcel can reach me.

**Acceptance criteria:**
- [ ] The checkout lists nearby DPD Pickup points for a typed post code or city through a server endpoint backed by `POST /points/map` (no third-party script on the page); a typed point id (`PL12345`) also works.
- [ ] The server re-checks the chosen point exists, is a DPD point and accepts parcels before the payment session is created; a rejected point blocks payment with a clear message.
- [ ] DPD Pickup and DPD courier options require a canonical Polish mobile number, like InPost options today.
- [ ] Courier options require a Polish post code `00-000`.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-005: Create the DPD shipment with a "what will happen" list
**Description:** As staff, I want to see the price and exactly what will be booked
before I pay for a label.

**Acceptance criteria:**
- [ ] The order page shows **Create DPD shipment** for a `to_pack` order whose option has carrier `dpd`, when the environment's connection is connected.
- [ ] Before the paid step, a dialog lists: sending method (drop-off at a DPD Pickup point or automat — the default — or courier pickup, never preselected), the price from `POST /packages/calculate-price`, receiver name, phone, address or point, parcel size and weight, label format (PDF A6), and the sentence "The order stays To pack; mark it as shipped when the parcel leaves".
- [ ] Confirming creates the package (`POST /packages`), then orders it (`PUT /order-commands/{uuid}` with a stored client UUID, then `GET` until a final status); a courier pickup is ordered only when staff chose it, through its own confirmed call.
- [ ] A lost order response is reconciled with the stored UUID (`GET /order-commands/{uuid}`), never by ordering again without that read.
- [ ] A lost create response (`POST /packages` answered but the answer never arrived) is reconciled by searching the account's packages for the order reference (`GET /packages?query=<reference>`; the match on `user_reference_number` is confirmed in the sandbox run); without a single match the shipment stays **Unconfirmed** with a manual check in Furgonetka, and no second package is created automatically.
- [ ] Creating the label never changes `fulfilment_status`; the order shows **Label ready**.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-006: Print the label and mark as shipped
**Description:** As staff, I want to print the DPD label and then mark the order as
shipped with the DPD tracking number already filled in.

**Acceptance criteria:**
- [ ] **Download label** returns the PDF from `GET /packages/{id}/label` (204 means "not ready yet", shown as such).
- [ ] **Mark as shipped** prefills carrier `dpd` and the waybill number; it is the existing ship route.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-007: Tracking state on the order
**Description:** As staff, I want to see where the parcel is without opening Furgonetka.

**Acceptance criteria:**
- [ ] The order page refresh reads `GET /packages/{id}/tracking` and shows the latest state (`collected`, `transit`, `delivered`, problem states); the read is rate-limited per workspace.
- [ ] A carrier event never changes `fulfilment_status` by itself in this version.
- [ ] The project's own checks pass.

## 4. Functional requirements

- FR-1: `shippingCarrierSchema` gains `dpd`. Readers accept it one release before
  writers (two-step rollout, see §7.4).
- FR-2: `pickupPoint` gains `dpd_pickup`; the stored pickup point gains
  `provider: 'dpd'` with the DPD point id (`PL` + digits).
- FR-3: `TRACKING_URL_BY_CARRIER.dpd` returns the DPD tracking URL.
- FR-4: A new tenant secret family `furgonetka.<environment>.refreshToken`,
  `furgonetka.<environment>.accessToken` (with its expiry) and a non-secret
  workspace field with the connected account's masked e-mail and `connectedAt`.
- FR-5: Platform configuration `FURGONETKA_SANDBOX_CLIENT_ID`,
  `FURGONETKA_SANDBOX_CLIENT_SECRET`, `FURGONETKA_PRODUCTION_CLIENT_ID`,
  `FURGONETKA_PRODUCTION_CLIENT_SECRET` (server environment, optional; a missing
  pair hides that connection).
- FR-6: A refresh-token rotation writes the new access and refresh tokens in one
  transaction guarded by the old token's version; a lost race re-reads instead of
  refreshing again (Furgonetka refresh tokens are single-use).
- FR-7: A daily scheduler job refreshes connections whose authorisation is older
  than 60 days and marks failures **Reconnect needed** (observe-only alerting per
  the alerting rule).
- FR-8: A `carrier_shipments` projection (one row per order and provider) and an
  append-only `carrier_shipment_events` table hold the provider, environment,
  connected account id, package id, order-command UUID, pickup-command UUID,
  sending method, waybill, price quoted and charged, statuses and timestamps.
- FR-9: The order endpoint for DPD returns the same "label ready" derivation as
  InPost (`orderLabel` gets a provider-neutral input).
- FR-10: The buyer data sent to Furgonetka is limited to receiver name, phone,
  e-mail, address or point id, parcel dimensions and weight, and the order
  reference; never product names, prices beyond the declared parcel value, or
  member ids.
- FR-11: Every Furgonetka call goes through one adapter
  (`adapters/furgonetka/http.ts`) that knows the base URLs, sets
  `Accept: application/vnd.furgonetka.v2+json` where v2 is used, honours
  `X-RateLimit-Retry-After` and maps 400 `errors[]`, 401, 409 (terms not accepted)
  and 429 to typed `AppError`s.
- FR-12: A fake adapter answers for test-mode orders when no sandbox connection
  exists, like `ShipxClients.fake`.

## 5. Non-goals

- DPD Polska direct integration (DPDServices, InfoServices).
- Routing InPost through Furgonetka (InPost stays on ShipX).
- Cash on delivery; international shipping; multi-parcel orders; returns.
- The Furgonetka map widget at checkout (needs a new content-security-policy owner decision).
- Webhooks from Furgonetka (no documented signature or delivery contract); a later slice may add them as a hint that triggers a re-read.
- Shop management keys creating Furgonetka shipments or connecting accounts.
- Automatic "shipped" from carrier events.
- Code generated from Furgonetka's OpenAPI file (licence of the file is not stated).

## 6. Design considerations

- Reuse the ShipX order panel patterns: connection badge, explicit confirmation,
  **Label ready**, separate **Mark as shipped**; the confirmation reuses the
  "what will happen" consequences list used by staff refunds.
- The sending method is a required radio group with no default selection when the
  workspace has never shipped with DPD; afterwards the last used drop-off option is
  preselected, courier pickup never is.
- Studio copy in English and Polish dictionaries only.

## 7. Technical considerations

### 7.1 What stays ShipX-specific and how the code generalises

ShipX has its own lease, reconciliation by reference, buy-offer polling, tables
(`order_shipments` and `order_shipment_events`) and settings, and open pull request #503
changes almost every ShipX file. This PRD therefore does **not** refactor ShipX
now. It adds a provider-neutral port next to it:

```ts
interface CarrierProvider {
  quote(account, request): Promise<Result<CarrierQuote, AppError>>;
  createParcel(account, request): Promise<Result<CarrierParcel, AppError>>;
  order(account, parcelId, commandId): Promise<Result<CarrierOrderState, AppError>>;
  orderState(account, commandId): Promise<Result<CarrierOrderState, AppError>>;
  label(account, parcelId): Promise<Result<CarrierLabel | 'not_ready', AppError>>;
  tracking(account, parcelId): Promise<Result<CarrierTracking, AppError>>;
}
```

Furgonetka is its first implementation. After #503 merges, a later slice may move
ShipX behind the same port; the ShipX tables, routes and docs stay as they are
until then. Shared today: `orderShipmentAllowed`, the ship route, the fulfilment
events, parcel templates, the phone rule, the delivery corrections.

### 7.2 Sending method and pickups

Furgonetka orders a package (`/order-commands`) and books a courier pickup
(`/pickup-commands`) in separate calls; drop-off is expressed with
`pickup.point` (a point id, `any_apm` or `any_parcel_shop`). The order-command
schema lists an undocumented `request_collection` field as required: the adapter
never sends it as `true`, and the sandbox run (§7.6) must prove an order with
drop-off returns no `pickup_number` before production is enabled. What a second `PUT /order-commands/{uuid}` with the
same UUID does is not documented either: after a lost response the adapter reads
`GET /order-commands/{uuid}` first and never repeats the `PUT` without that read;
the sandbox run records the actual behaviour.

### 7.3 Security and tenant isolation

- Tokens are tenant secrets, encrypted like the ShipX tokens; the platform OAuth
  client secret is server configuration, never in a tenant row.
- The OAuth `state` is single-use, expires in 10 minutes and binds tenant,
  environment and user; the callback runs only for a verified owner session of
  that tenant (`tenant:secret:write`).
- The redirect URI is one platform URL per environment; the workspace comes from
  `state`, never from the query string.
- Every repository method takes `tenantId`; a stored shipment remembers the
  connected account and refuses to continue on a different account (as ShipX does
  with the organization id).
- Errors returned to staff carry Furgonetka's validation messages but never tokens,
  headers or raw bodies; logs record status codes and command UUIDs only.

### 7.4 Rollback (SIL-3 production)

- Enum values (`dpd`, `dpd_pickup`, `provider: 'dpd'`) reach readers one promotion
  before any writer can store them, so the previous release parses everything the
  new one writes; the rollback test keeps a literal copy of the previous schemas.
- New tables are read only by new code; a rollback leaves DPD shipments
  unreachable from Studio until the release returns, and the PR body says so.
- New secret keys: the previous release parses tenant secret keys against a fixed
  list; the reader expansion ships in slice 3, one promotion before slice 4 lets
  a connection be saved, exactly as the ShipX slot keys did.
- Slice 1 never originates a DPD record: stored DPD options (which exist only
  after slice 2 stored them and was rolled back) are neither offered nor
  accepted at checkout. Rolling back from slice 2 to slice 1 is therefore always
  safe. Once slice 2 has stored DPD values, slice 1 may still carry them forward
  unchanged (a checkout started under slice 2 completes into an order), so rolling
  back further, past slice 1, needs a check that no DPD value is stored.

### 7.5 GDPR

The workspace is the controller of buyer data; accepting Furgonetka's terms makes
Furgonetka its processor (terms, Appendix 2, Art. 28(3) GDPR) and the carrier an
independent controller after hand-over. The platform transmits the minimum in
FR-10 on the workspace's instruction. The workspace's privacy notice template
gains "carriers and shipping brokers chosen by the shop" as recipients. Erasure:
`carrier_shipments` keeps the waybill and the account id, never the receiver data,
which stays on the order and follows the existing order erasure.

### 7.6 Sandbox verification before production

A recorded sandbox run (owner's sandbox account) must show: connect, quote,
create, order with drop-off and no pickup, label PDF, tracking simulation
(`PUT /packages/tracking/simulate`), token refresh, disconnect. Fixtures are
recorded from that run with personal data replaced.

## 8. Success metrics

- A DPD label is created in under one minute from the order page with no visit to
  Furgonetka.
- Zero courier pickups booked without the staff's explicit choice.
- Zero orders paid with a DPD option whose point or phone Furgonetka later rejects.

## 9. Decisions taken for the owner

- D1. Route: Furgonetka as a broker; DPD direct not planned. Why: no DPD contract needed, multi-tenant OAuth allowed by the terms, one connection covers DPD and InPost. Revert: "undo D1 → DPD direct first".
- D2. One platform OAuth application per environment, every workspace consents with its own Furgonetka account (alternatives: each workspace registers its own app and pastes its client id and secret; password grant). Why: no passwords stored, one click for the owner. Revert: "undo D2 → an OAuth app per workspace".
- D3. Two connections, sandbox for test-mode orders and production for paid ones, like ShipX. Revert: "undo D3 → production only".
- D4. Drop-off is the default sending method; a courier pickup is a separate, never-preselected choice with its own confirmation. Revert: "undo D4 → courier pickup by default".
- D5. The paid step shows the quoted price and a "what will happen" list; creating a label never marks the order as shipped. Revert: "undo D5 → order without a price preview".
- D6. Checkout points come from a server-side search of Furgonetka's points API in our own UI; the Furgonetka map script is not loaded (no CSP change). Revert: "undo D6 → broker map script at checkout (new CSP decision)".
- D7. InPost stays on ShipX; Furgonetka carries DPD only in this PRD. Revert: "undo D7 → InPost through the broker too".
- D8. A new provider port next to ShipX; ShipX is moved behind it only after #503 merges. Revert: "undo D8 → shared port with ShipX now".
- D9. New `carrier_shipments` and `carrier_shipment_events` tables instead of widening the ShipX tables. Revert: "undo D9 → widen the ShipX tables".
- D10. Before payment: local phone and post-code rules plus a server-side point lookup; Furgonetka `packages/validate` runs only at label time, because the 5,000 requests per hour limit belongs to the platform's OAuth app and is shared by all workspaces. Revert: "undo D10 → broker validation at checkout".
- D11. Tracking is read on demand; webhooks later. Revert: "undo D11 → webhooks now".
- D12. Shop management keys cannot connect Furgonetka or create Furgonetka shipments (that would need a new dated owner decision). Revert: "undo D12 → keys may create broker shipments".
- D13. A hand-written adapter; no SDK, no client generated from the OpenAPI file. Revert: "undo D13 → generate the client from OpenAPI".
- D14. No cash on delivery. Revert: "undo D14 → add cash on delivery".
- D15. Labels as PDF A6. Revert: "undo D15 → A4 labels".
- D16. Slice 1 is the DPD carrier for manual shipping (readers first), not the port extraction, because #503 is open on the ShipX files. Revert: "undo D16 → slice 1 is the provider port".
- D17. Single-use refresh tokens rotate in one guarded transaction; a daily job renews authorisations older than 60 days; failures show **Reconnect needed**. Revert: "undo D17 → refresh on use only".

No Explicit-OK question is open for this PRD. Later explicit steps, each in its
own pull request: creating Furgonetka accounts and OAuth applications (owner),
setting the platform client secrets in the hosting environment (owner), the first
production shipment (owner).

## 10. PR plan

| # | Slice | Needs an account? |
|---|---|---|
| 1 | Readers accept carrier `dpd`, `dpd_pickup` and the DPD point; DPD tracking link; rollback test | no |
| 2 | Writers: Studio, CLI and API accept `dpd` for delivery options and **Mark as shipped** | no |
| 3 | `CarrierProvider` port, Furgonetka HTTP adapter and fake, wire fixtures from the documented contract; the new tenant secret keys accepted by every reader (no writer yet) | no |
| 4 | OAuth connect and disconnect (the first writer of the new keys, promoted only after slice 3 is in production), token rotation, platform configuration | sandbox OAuth app to verify |
| 5 | Checkout DPD Pickup point search and pre-payment checks | sandbox account to verify |
| 6 | `carrier_shipments` tables, create shipment with the consequences dialog, label, mark as shipped | sandbox account |
| 7 | Tracking read, daily token renewal job | sandbox account |
| 8 | Sandbox recording, production enablement (owner) | production account |

## Appendix A: sources

Read on 2026-11-28.

- Furgonetka OAuth: https://furgonetka.pl/api/oauth?lang=en_GB
- Furgonetka OAuth apps: https://furgonetka.pl/api/aplikacje-oauth (sandbox: https://sandbox.furgonetka.pl/api/aplikacje-oauth)
- Furgonetka REST reference and OpenAPI: https://furgonetka.pl/api/rest, https://furgonetka.pl/js/swagger/api-rest-documentation.11a1e3bd2c.yaml (rate limits, `/order-commands/{uuid}`, `/pickup-commands/{uuid}`, `only_order_pickup`, `any_apm`)
- Furgonetka package flow: https://furgonetka.pl/api/rest/packages-instruction
- Furgonetka map: https://furgonetka.pl/api/mapa
- Furgonetka terms (§13 API and OAuth, Appendix 2 data processing): https://furgonetka.pl/regulamin/
- Furgonetka DPD prices: https://shop.furgonetka.pl/cennik/dpd
- DPD Polska API access: https://www.dpd.com/pl/pl/oferta-dla-firm/rozwiazania-it-dpd-polska/implementacja-wtyczek-web-service-dpd-polska/
- DPD Polska DPDServices: https://dpdservices.dpd.com.pl/api-docs, demo https://dpdservicesdemo.dpd.com.pl/api-docs
- DPD tracking page: https://tracktrace.dpd.com.pl/parcelDetails?p1= (answers 200)
