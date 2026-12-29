# CLI

Run commands from `app` with `pnpm --silent run cli`. Use `--help` at any command
level to list its options.

## Shipping destinations

A manual address rate (`carrier: other`, `pickupPoint: none`) may carry
`shipsTo: "all"` or an explicit distinct list of supported ISO alpha-2 codes.
Omitting it keeps Poland-only behavior. Integrated carriers remain Poland-only.
`tenant settings` prints the field and `tenant settings-set --shipping-rates`
preserves it when the full list is read and written back. The flag replaces the
whole list, so omitting `shipsTo` on a rate intentionally returns that rate to
Poland only. One rate has one price in every country, and the existing maximum
of five rates is enforced by the settings schema.

## Coupon-gated shipping settings

`tenant settings` in JSON mode returns each stored rate's optional
`unlockedByCouponIds`. Pass that field unchanged in the JSON supplied to
`tenant settings-set --shipping-rates` to preserve it. It is a list of 1–20
unique nonempty ids of coupons in the selected workspace; the server rejects
foreign or missing ids, even if the JSON is otherwise valid. Archived owned
coupons may stay configured but cannot unlock delivery. The same applies to
shop-key settings and manifest apply.

A full `--shipping-rates` list replaces the old list: omitting
`unlockedByCouponIds` from a rate makes it public. Omit the flag entirely on
unrelated writes to preserve all stored rates. Anonymous public reads omit gated
rates; a successful public coupon check returns `unlockedShippingRates` only
for a selection with a shipped product and at least one matching active rate,
and a checkout must send that same code again to apply its discount.

Codes must have a positive discount (minimum fixed amount: one minor currency
unit; minimum percentage: integer 1%, nonzero only from a 50-minor-unit subtotal).
Stripe test mode cannot use coupons or gated rates; the development simulated
route can use validated, applied coupons, not coupon-less simulation. Existing
free-order restrictions and payment-time attribution behavior are unchanged.
**Rollback limit:** the preceding release drops the new key on read, offers the
rate publicly and erases its gate on a full shipping-settings write. Use a
coordinated window and disable gated rates before rollback. Paid orders retain
their snapshotted delivery even when coupon attribution later fails; see
[delivery limits](shop.md#coupon-unlocked-delivery).

## Connection and authentication

API origin selection resolves `--api-url`, then `TOGETHER_CLI_API_URL`, the
repository-local default (`http://localhost:48730`), and the stored current origin.
Sessions and selected tenants are stored separately for each canonical API origin.
Tenant selection resolves `--tenant`, then `TOGETHER_CLI_TENANT`, and the selected
profile. Staff commands use the profile's bearer session; `m2m enroll` has its own
`--api-key` option for API-key authentication.

```bash
pnpm --silent run cli login --email creator@together.dev --password demo-password-15
pnpm --silent run cli tenant switch studio
pnpm --silent run cli --tenant studio course list
pnpm --silent run cli --tenant studio module list
pnpm --silent run cli --tenant studio lesson list
```

`--json` emits exactly one JSON envelope on stdout: `{ "ok": true, "data": ... }`
or `{ "ok": false, "error": ... }`. Errors use the shared taxonomy and exit-code
mapping, including validation = 2, unauthorized = 3, forbidden = 4, not found = 5,
conflict = 6, and internal = 10. Human output goes to stdout; errors go to stderr.
One serializer writes the envelope, and also each page of `orders changes
--follow --json`, there as one compact JSON document per line. The control
characters U+0000–U+001F keep the escapes `JSON.stringify` gives them, a
short form where JSON has one: a line feed is `\n`, a tab `\t` and the
escape character `\u001b`. The terminal-safety ranges are those control
characters, U+007F with the C1 controls U+0080–U+009F, U+061C, the direction
marks U+200E and U+200F, U+2028–U+202E, U+2066–U+2069 and the tag
characters U+E0000–U+E007F. The serializer writes as lowercase four-digit
escapes every other character of these ranges, and every character the owner
review labels at its
position in the document (the list in
[Lesson and module renames](change-proposals.md#lesson-and-module-renames)),
such as U+00AD, U+200B or U+FEFF, a zero width joiner that does not join
two pictographs, and the `[` that opens text written like a label. U+202E is
written `\u202e`, the `[` of `[U+200B]` is written `\u005b`, and a character
above U+FFFF is written as its two surrogate escapes, U+E0001 as
`\udb40\udc01`. None of them reaches the terminal raw, and a JSON parser
reads back the same values. Other text is written as it is: Polish letters,
an emoji with a variation selector and a family emoji whose zero width
joiners join pictographs.

In text output, the stored values that the proposal, group and key commands
print as stored (listed with the `proposals` commands below) show the same
terminal-safety ranges and a backslash as escapes: `\u001b`, `\u202e`, `\\`,
and `\u{e0041}` for a character above U+FFFF. Proposal text that the review
shows, such as a proposed name or lesson content, labels the characters of
the list linked above instead, as `[U+202E]` or `[U+E0041]`. The ShipX sender lines escape the
same characters, a backslash as `\\` and every other one with its code point
in braces, as `\u{1b}`. The change
lines of `orders changes` and its retry and resync lines on stderr, and the
warning, unmapped column and import status lines that `marketing contacts
import` and `marketing suppressions import` write to stderr, use the
same escapes as those stored values. Other text output, such as an
error line, is written as received.

## Lesson previews

`lesson update` accepts a JSON payload containing the lesson ID through `--data`
or `--json-file`. `--preview` and `--no-preview` override the payload's `isPreview`.
Omitting both flags preserves the payload's value; omitting the field as well
leaves the stored preview setting unchanged.

```bash
pnpm --silent run cli --tenant studio lesson update --data '{"id":"lesson-id"}' --preview
pnpm --silent run cli --tenant studio lesson update --json-file lesson.json --no-preview
```

Replace a course's preview selection with exactly one of these selectors:

| Selector | Result |
| --- | --- |
| `--lessons <id,id,...>` | Enable the listed lessons and disable all other lessons in the course. IDs are trimmed and deduplicated; empty IDs and IDs outside the course are rejected before writing. |
| `--first-per-module` | Enable the first lesson in chapter/content order in each nonempty attached module; disable the rest. Empty chapters are skipped. |
| `--all` | Enable every lesson in the course. |
| `--none` | Disable every lesson in the course. |

```bash
pnpm --silent run cli --tenant studio lesson preview set --course course-id --first-per-module --dry-run
pnpm --silent run cli --tenant studio lesson preview set --course course-id --first-per-module
pnpm --silent run cli --tenant studio --json lesson preview set --course course-id --lessons lesson-one,lesson-two
pnpm --silent run cli --tenant studio lesson preview set --course course-id --all
pnpm --silent run cli --tenant studio lesson preview set --course course-id --none
```

The command reads staff course, module, and lesson data through `core/client`.
The human table shows each module and lesson with IDs and `current -> new`
preview values before writes begin. Modules follow the course's module order,
then creation time and ID for attached modules without an explicit rank.
`--dry-run` prints the plan and makes no updates.

JSON success data contains `courseId`, `dryRun`, `lessons` (table rows with
`moduleId`, `module`, `lessonId`, `lesson`, `currentIsPreview`, and `isPreview`),
`changedLessonCount` (unique lessons), and `updatedLessonIds`. Repeating a
successful command makes no writes when the selection already matches.

Preview state belongs to the lesson. Shared lessons change in every course that
uses them; a lesson selected as first in any module stays enabled everywhere.
Each changed lesson is updated once, even when it appears in multiple modules.
Updates are sequential and are not transactional across lessons. On an API
update error, processing stops and the error reports `failedLessonId` and
`updatedLessonIds` in its details. Earlier updates remain applied; rerunning
computes a fresh plan and only applies remaining differences.

## Staff coupons

`coupons create` accepts `--currency PLN|EUR|USD` for a fixed amount and
`--mode whole_order|per_unit`. The value is in minor units. Omitting the mode
keeps the existing whole-order behavior and omits the key from the stored scope.
A percentage coupon refuses either mode. A per-unit coupon defaults to
`--applies-to one_time`; other purchase kinds are refused.

```bash
pnpm --silent run cli --tenant studio --json coupons create --code EACH10 --kind amount --value 1000 --currency PLN --mode per_unit
pnpm --silent run cli --tenant studio --json coupons list
```

This example takes 1000 minor units off each eligible unit, capped at its gross
price. Human staff lists name the fixed-amount mode; JSON retains it in
`scope.mode`. Use the shop commands below for a management key's proposal flow.

## Public reads

`public offer`, `public auth-config`, `public payment-config` and
`public surfaces` read the anonymous public routes of the selected host.
`public surfaces` prints the surfaces the host serves and the origin of each
surface; see [the surface map](custom-domains.md#surface-map-of-a-host).

```bash
pnpm --silent run cli --tenant acme public surfaces
pnpm --silent run cli --json --tenant acme public surfaces
```

## Surface assignments

`tenant surfaces show`, `tenant surfaces set <role> <domain>` and
`tenant surfaces clear <role>` read and change the
[surface assignments](custom-domains.md#surface-assignments) of the selected
workspace through the `/api/tenant/surfaces` routes. They send the profile's
bearer session and the selected tenant, so the server applies the same
capability checks, domain rules, events and cache clearing as every other
caller. A role is one of `main`, `studio`, `member`, `storefront` and
`checkout`.

| Command | Capability |
| --- | --- |
| `tenant surfaces show` | `tenant:domain:read`: the owner and administrators |
| `tenant surfaces set <role> <domain>` | `tenant:settings:write`: the owner |
| `tenant surfaces clear <role>` | `tenant:settings:write`: the owner |

```bash
pnpm --silent run cli --tenant acme tenant surfaces show
pnpm --silent run cli --tenant acme --json tenant surfaces set checkout shop.example.net
pnpm --silent run cli --tenant acme --json tenant surfaces clear checkout
```

Each command prints the whole map: every role with its domain or `null`, and
every surface with its resolved origin. Text output prints one tab-separated
line per role (`-` without a domain), then one per surface. An unknown role,
a domain that is not a verified custom domain of the workspace, and a new or
different domain for `storefront` while the
[storefront mode](settings.md#storefront) is `external` exit 2. Setting a role
to the domain it already has exits 0 and prints the unchanged map, also for
`storefront` in that mode.
A caller without the capability exits 4 and a missing session exits 3.
Clearing a role without an assignment exits 0 and prints the unchanged map.
`tenant surfaces clear studio` is also the operator's way back into Studio when
its address stops answering; see
[Recover Studio when its address breaks](custom-domains.md#recover-studio-when-its-address-breaks).

## Checkout and simulated purchases

`checkout session` starts the same anonymous checkout as the storefront and
prints the hosted checkout URL; `simulate-purchase` calls the dev purchase
endpoint for the selected tenant. A workspace with a terms or privacy URL
refuses either request until the buyer accepts the terms: pass
`--accept-terms` to send `termsAccepted: true`. Without the flag the request
carries no terms field. For single-product, sales-link, cart and simulated
checkout, pass `--currency PLN`, `--currency EUR` or `--currency USD` to request
an explicit fixed-price currency. Omit it to preserve the server's default
selection rule. Pass `--shipping-rate` for products that ship and
`--shipping-phone` for every InPost rate, including courier. The phone must be a
Polish mobile number; `locker_phone_invalid` exits with code 33 (HTTP 400). A
locker rate also needs `--pickup-point`.

```bash
pnpm --silent run cli --tenant studio checkout session --product product-id \
  --email buyer@example.test --shipping-rate courier --shipping-phone "+48 500 000 000" --accept-terms
pnpm --silent run cli --tenant studio simulate-purchase --product product-id \
  --email buyer@example.test --accept-terms
```

## Product gallery

A product has a cover and an ordered gallery of at most 12 images, each with a
URL and alternative text (see [Products: Gallery](products.md#gallery)).
`product image-upload <file>` uploads a PNG, JPEG, WebP or SVG file of up to
5 MiB to the workspace storage and prints its URL; the upload alone does not
change any product. `product create|update --images-file <path>` then sets the
whole gallery, in order, from a JSON array (`-` reads it from stdin). An update
without the flag keeps the stored gallery and `[]` removes every image.
Unknown fields, more than 12 entries, a URL listed twice or an alternative text
longer than 250 characters fail before the request.

```bash
pnpm --silent run cli --tenant acme product image-upload ./front.png
pnpm --silent run cli --tenant acme product image-upload ./back.webp
pnpm --silent run cli --tenant acme product update <product-id> --images-file images.json
```

with `images.json`:

```json
[
  { "url": "/api/public/assets/product-image/<front-file>.png", "alt": "Printed holder, front" },
  { "url": "/api/public/assets/product-image/<back-file>.webp", "alt": "" }
]
```

With a [shop management key](shop-management-keys.md#product-covers-gallery-images-and-sales-links)
the same steps are `shop images upload <file>` and
`shop products create|update --images-file <path>`.

## Correct order delivery details

`order delivery <orderId>` (also `orders delivery <orderId>`) needs an owner
or admin session. Use `--phone`, `--recipient-name`, `--locker` or address
flags. Give `--line1`, `--postal-code` and `--city` together. Omitting
`--line2` leaves it unchanged; `--line2 ''` clears it. The command reads the
order first and sends the previous values it expects to replace. If the order
changes before the correction is saved, it exits with code 38
(`delivery_correction_conflict`). See
[Correct delivery details](shop.md#correct-delivery-details) for other refusals.

## InPost labels and dispatch

`order shipx create <orderId>` creates and pays for the label, stores the
tracking number and leaves the order **to pack** without e-mailing the buyer.
`order shipx create <orderId> --mark-shipped` buys the label and marks the
order as shipped in one step (a test-mode order is marked shipped without an
e-mail).
The shop management key command has the same opt-in:
`shop orders shipx create <orderId> --mark-shipped`.

Every new shipment explicitly sends `custom_attributes.sending_method` to
ShipX; it never uses the carrier account default. Workspace defaults apply to
both the sandbox and production connections:

- `--locker-sending-method <parcel_locker|pop|dispatch_order>` sets the
  method for locker shipments.
- `--courier-sending-method <pop|dispatch_order>` sets the method for
  courier shipments.

Omitting either flag leaves that stored setting unchanged. A workspace that
has never set these methods uses `parcel_locker` (locker drop-off) for lockers
and `pop` (InPost point drop-off) for couriers. Courier pickup (`dispatch_order`)
has to be selected. Neither flag needs `--slot`. Use them with
`tenant shipx-set` or `shop integrations shipx configure` (scope
`shop:integrations:write` on a direct-mode key). While a workspace inherits
`shipping_carrier` from its organization, updating only sending methods still
works, whereas changing credentials or the sender through `tenant shipx-set`,
`shop integrations shipx configure`, or `shop integrations shipx sender set`
returns `conflict` (`reason: config_inherited`; see
[Organization connection](shop.md#organization-connection)).
For a single new shipment, pass `--sending-method` to either create
command. The allowed values depend on the order's service, as above. A retry
that finishes or reconciles an existing attempt rejects `--sending-method`
with `409 conflict`. Omit the flag to continue the existing shipment, or
choose a method for a new shipment after a successful discard.

On rollback to a release that predates migration `0175_shipx_sending_method`,
new shipments are again created without `sending_method` until a release with
it is restored; a rollback to `6befddc8` or a later release keeps it. The
InPost account default applies in the meantime and may be courier pickup.
Stored settings stay in the database and apply again after rolling forward.
The CLI and typed shop-management client from that migration on need a server
that has it for the ShipX settings and order shipment views because those
responses gained required fields. See
[InPost ShipX setup](shop.md#inpost-shipx) for the API settings.

In plain mode both create commands print one line on success, based on the
returned order:

- `shipped: <orderId> (<dispatch carrier> <dispatch tracking>)`
- `label ready; order still to pack: <orderId> (inpost <label tracking>)`
- `label bought, but its tracking number cannot be used for dispatch; check Manager Paczek: <orderId> (inpost <shipment tracking>)` when the order explicitly returns `label: null`.

If an older server omits `label`, the CLI derives it from the returned ShipX
shipment. If no usable label can be derived, it reports
`label bought; order still to pack: <orderId> (inpost <shipment tracking>)`.

If another request dispatched the order with the same InPost label, the
command reports `shipped` and does not send another e-mail. If the order was
shipped meanwhile with a different carrier or tracking number, the command
fails with `fulfilment_conflict` (`details.state: 'manual_shipped'`, exit 27).
If the order left the packing list while the label was being bought, the
command fails with `conflict` (exit 6). In plain mode both errors go to stderr;
with `--json` they are returned in the error envelope on stdout.

The plain session `orders list` output has a fulfilment column immediately
after the status column. Scripts that read columns by position must adjust.
Plain `shop orders list` keeps its existing fulfilment column. Both show
`label_ready` in that column for a to-pack order with a bought label. Use
`--fulfilment to_pack` to include these orders; the stored status is still
`to_pack`.

`orders vat-decision <orderId>` prints the cross-border VAT decision stored
for a paid order (status `decided`, `manual` or `pending`, decision rows,
manual-handling reasons, VIES result, location evidence and flags), or `null`
when none was taken; the session needs `order:read`.
`orders oss-threshold` prints the workspace's live EU distance-sales totals for
the current and previous year against the 42 000 PLN threshold, the number of
pending and manual orders, the end of the destination-choice binding period
and whether a sale dated 2027-01-01 or later that counts or may count toward the
threshold was stored with the Union OSS registration recorded
(`soldUnderOssRegistration`), and needs `tenant:settings:read`. When that is
`true` and no registration is recorded for the sale, EU consumer sales dated
2027-01-01 or later that would get Polish VAT below the threshold go to manual
handling with no end date; see
[OSS threshold](cross-border-vat.md#oss-threshold). `destinationTaxationChosen`,
here and in `tenant settings`, is the explicit destination choice, not the
effective one: it stays `false` when only the registration or an exceeded
threshold causes taxation at destination.
`tenant settings-set --cross-border-vat '<json>'` changes the cross-border VAT
fields given in the JSON, for example `'{"ossRegistered":true}'`, and an empty
value removes the setting. A field left out keeps its stored value, or its
switched-off value when nothing is stored; a JSON object with all five fields
replaces them all. The checks below apply to the result. `ossRegistered` means the Union OSS
scheme only, not non-Union OSS or IOSS; for sales dated 1 January 2027 or later
it also counts as the choice of taxation at destination. The command is refused
with `validation` when the result would have cross-border VAT enabled for a
VAT-exempt workspace, and with `conflict` when, within the binding period of
the destination choice, it would withdraw the choice, switch the handling off
or remove the setting; see
[Cross-border VAT rules](cross-border-vat.md#how-together-applies-the-rules).

`orders tracking <orderId>` shows the chronological InPost ShipX or Furgonetka
history, including the source, raw and normalized status, tracking number and
which observation marked the order shipped or queued its e-mail. Use `--json`
for the typed event list. The session needs `order:read`.

Without `--mark-shipped`, a carrier refresh that confirms physical dispatch
can mark the order shipped automatically, except a refunded order; see
[Automatic dispatch](shop.md#automatic-dispatch). To do it manually before that, use
`order ship <orderId> --carrier inpost --tracking <storedTrackingNumber>`
(or `shop orders ship` with a key). Only dispatch writes the fulfilment event
and can queue the buyer's shipment e-mail; an automatic dispatch of a parcel
first seen `delivered` queues none, and test orders never send it. Repeating
label creation on an already bought label makes no second carrier call or
purchase, and `--mark-shipped` can dispatch that label once. Both actions
require `order:write`, or `shop:fulfilment:write` for a shop key. See
[Creating the shipment](shop.md#creating-the-shipment) for retries and leases.

## Cancel one subscription

```sh
together --tenant acme subscriptions cancel-preview subscription-example --timing period_end
together --tenant acme subscriptions cancel subscription-example --timing period_end
together --tenant acme subscriptions cancellations subscription-example
```

The first command reads the provider; the second without `--yes` also only
reads and prints the complete confirmation command. Copy that full command,
including its `--request-key`, versioned `--expected` JSON and `--yes`, to confirm
the exact target, timing, dates, source, access and request/result revision.
`now` is a separate choice. This action never removes a member or refunds money.
Only a verified owner/admin staff session can preview or cancel; commerce readers
can read history. There is no API-key cancellation command.

Human mode generates `cli-<UUID>` when no key is supplied. JSON mode requires
an explicit `--request-key`. A transport redelivery keeps the exact same key and
confirmation and returns the saved local answer without another provider call,
even if the provider is unavailable. A deliberate new decision needs a fresh
preview and new key. Conflicts never refresh or resubmit silently. After an
uncertain result, use `subscriptions cancel-preview <subscriptionId> --kind observe
--prior-attempt <reference>` (without timing). Only a valid earlier attempt of
that same subscription permits observation. Confirm its separate command:
`subscriptions cancellation-observe <subscriptionId> --prior-attempt <reference>
--request-key <key> --expected <json> --yes`. The new observation pair can record
current terminal or ordinary-schedule proof without a provider mutation, even
when the actual date differs after a prior mismatch. An ended target without a
prior attempt prints information only, without a write command. A linked
cancellation uses `--prior-attempt <reference>` on both preview and confirmed
cancel commands. Observation never changes into cancellation. GET history never reconciles. `cancellations --before <cursor>` reads older attempts
using the opaque cursor; it also prints current shared access and strongest
historical proof separately from the latest attempt. Dates name Europe/Warsaw
and the actual UTC offset. See [the full contract](staff-subscription-cancellation.md).

## Staff refunds

`order refund-preview <orderId>` prints the paid amount, the amount refunded
as far as the platform sees it and the remainder that can still be refunded,
whether they were read from Stripe, the stock a full refund can return and the
packing, shipment, invoice and subscription consequences; for an order marked
refunded whose observed refunds do not cover the payment (refunded outside the
platform or disputed) it prints "not known here" instead of the refunded
amount, and for an order with access or a subscription that a full refund
cancels it says that a partial refund may still end them once the payment ends
fully refunded. When a full refund leaves the subscription running, it warns
that Stripe may still collect subscription payments, including an unpaid invoice,
and says: "To stop future renewals, cancel the subscription in the Stripe
Dashboard. Check unpaid invoices too." This includes `past_due` subscriptions set to cancel at period end:
they will not renew, but the open invoice may still be collected. When the
subscription could not be checked from local records (`subscriptionUnverified`),
it says so and warns that it may keep running. A verified running subscription
and an order granting access get "After a full refund, access may end or
continue, depending on the subscription's latest payment." When either
`subscriptionUnverified` or `orderStatusUnverified` is true, the CLI instead
says "Check access after the refund" for an order granting access, together
with "Check the order status after the refund." It does not give a latest-payment
reason for a webhook that may ignore a mode mismatch. An unchecked-subscription
warning takes precedence even when the legacy `leavesSubscriptionRunning`
flag is also true, so there is only one subscription warning. A known canceled
subscription with a latest order in the other mode gets the access and status
instructions without suggesting it may keep running. An
order marked refunded cannot be refunded here. `order refund <orderId>`
refunds the whole remainder; `--amount <decimal>` refunds part of it in the
order's currency (whole numbers for zero-decimal currencies) and always keeps
stock and the packing list as they are. Every confirmed refund, partial and
full, needs `--remainder <decimal>`, the remainder you confirm: without it, or
without `--yes`, the command refuses, prints the preview and the exact command
to confirm with, and never confirms a remainder it just read. The amount it
warns about and the remainder in that command both come from the remainder it
just read; when a given `--remainder` differs from it, the refusal starts with
"The remainder changed from X to Y". The request
carries that remainder, and when it changed in the meantime the server refuses
with `conflict` naming the current remainder and nothing is refunded; the
command then reads the preview again and prints it (with `--json`, under
`error.details.preview`). It also carries the packing-list and label state of
the preview the command read, and the server refuses with `conflict` when a
label was bought or the order was packed since. `--reason <text>`
keeps a staff-only note, `--no-restock` turns off the stock return of a full
refund, and `--keep-on-packing-list` keeps the order on the packing list; it
needs `--no-restock`, because returned goods cannot stay on the list.
`--request-key <key>` makes a retry safe: the same key never refunds twice.
With `--json` the command requires `--request-key` and refuses before any
request without it, so automation keeps the key before it sends a refund.
Without `--json` and without a key the CLI generates one and prints it on
stderr before it sends the request; after a network error or a lost answer,
re-run the command with `--request-key <key>` and it returns the refund the
first run created instead of a second one. The refund cannot be undone, so the
command refuses without `--yes`. `order ship-anyway <orderId>` puts a refunded
order that was taken off the packing list back on it. Each command prints one
envelope with `--json`; exit codes follow `EXIT_CODE_BY_ERROR_CODE`. The rules
are in [the shop guide](shop.md#staff-refunds).

```bash
pnpm --silent run cli --tenant acme order refund-preview order-id
pnpm --silent run cli --tenant acme order refund order-id --amount 12.50 --remainder 40.99 --reason 'Damaged cover' --yes
pnpm --silent run cli --tenant acme --json order refund order-id --remainder 40.99 --request-key refund-2026-11-23-1 --yes
```

## Sign-in clients

Select the workspace and sign in as a verified direct owner. The deployment
must allow that workspace and return host before creation or rotation.

```bash
pnpm --silent run cli --tenant acme sign-in-clients create 'External application' --redirect-uri https://callback.example.test/return --redirect-uri https://callback.example.test/alternate
pnpm --silent run cli --tenant acme sign-in-clients list --limit 20
pnpm --silent run cli --tenant acme sign-in-clients rotate-secret <id> --if-version <number>
pnpm --silent run cli --tenant acme sign-in-clients disable <id>
```

Create and rotate print the new secret once. With `--json` it is in `data.secret`
in the single output envelope. Keep that output out of logs and shell recordings.
List includes the current version and prints a cursor when there is another page;
pass it back with `list --cursor <id>`. Disable cannot be undone and the host
cannot be registered again. None of these commands activates a client; use the
[workspace and operator flow](sign-in-clients.md#activate-a-client) for approval.

## CLI parity inventory

Run `pnpm run cli-parity` to list every method in the `core/client` API client
method table and whether CLI code calls it, followed by missing methods grouped
by API area. The report prints the current counts and exits 0 when gaps exist. See the
inventory scope in [Architecture](architecture.md#cli-first-verification).

## Activity reports

Create a read-only key with your owner session:

```bash
pnpm --silent run cli --tenant studio api-keys create Reporting --scope report:read
```

`api-key` / `--scope` remain supported aliases. Report keys cannot include write
scopes. Expiry is optional with `--expires-at <ISO>`; revoke with
`api-keys revoke <id>`. Studio integrations also supports report keys.

`api-keys shop-management create <name> --scope <shop:*...> --expires-at <ISO> [--mode direct|propose]`
or `api-keys shop-management create <name> --purpose purchase-smoke --expires-at <ISO>`
creates a [shop management key](shop-management-keys.md). `--scope` with `shop:*`
scopes is required unless `--purpose purchase-smoke` is set; that purpose takes
neither `--scope` nor `--mode`. `--expires-at` is always required and must be at
most 30 days ahead. `--mode propose` creates a key whose
writes become [change proposals](change-proposals.md) instead of live changes;
each catalogue, settings or course write scope of such a key needs its read
scope (`shop:catalog:write` with `shop:catalog:read`, `shop:settings:write` with
`shop:settings:read`, `shop:courses:write` with `shop:courses:read`,
`shop:coupons:write` with `shop:coupons:read` and `shop:catalog:read`),
`shop:integrations:write` needs none and cannot be combined with
`shop:integrations:read`, and `shop:fulfilment:write` is refused;
`direct` is the default, and a direct-mode key cannot hold
`shop:courses:write` or `shop:coupons:write`. With `shop:courses:read` among the scopes the command prints,
after the secret, a note on what that scope shows: the names and structure of
every course, module and lesson of the workspace, including unpublished,
unattached and archived ones and those of paid courses, the block types of each
lesson and its ready attachment count; names and titles are shown exactly as
written, and the scope has no field for lesson content, course descriptions or
addresses and none about members or buyers; the `--scope` help says the same.
With `shop:courses:write` among the scopes it prints, after that note, a second
note on what such a key can propose: a key that also holds
`shop:courses:read` proposes a new course by its name and a new name for an
existing course of the workspace, archived ones included; a new course is
created private, not archived, without modules or lessons and off the public
course list, staff see it in the panel at once, and a signed-in member of the
workspace who has its id can read its name; the key can also propose making a
course public or private, a new sales address for a course or its removal, and
archiving or restoring a course, new lessons by name and without content, and,
in a group, new modules that place lessons proposed earlier in the group in a
course proposed earlier in the group, new names for lessons and new titles or
prefixes for modules, and the whole content of a lesson, which the key cannot
read. The content submission receipt does not state whether the recorded
change can be applied. Keys issued with the scope earlier can propose all of these too;
nothing changes until the owner approves; the
`--scope` help says the same. With `shop:coupons:read` among the scopes it
prints a note that the key reads every coupon of the workspace, archived ones
included, with its id, code, discount, products, subscription rule, validity
window, limits, status and creation time, that anyone who learns an active code
can enter it at checkout, and that the scope returns no partner labels,
payment-provider identifiers, redemption records or counts and nothing about
members or buyers; with `shop:coupons:write` a note that the key proposes new
coupons, that a proposal is refused when a coupon of the workspace already uses
its code, so the answer tells the key whether such a code exists, when a
product it names does not exist or when the key already has 50 pending coupon
proposals, that it also counts against the limits every proposal shares, the
workspace limit of 1,000 pending proposals telling it only that the workspace
queue is full, that a coupon proposal cannot be part of a group, that the key
can also propose archiving an active coupon of the workspace by its id, which
is refused when no coupon of the workspace has that id or the coupon is no
longer active and counts toward the same 50 pending coupon proposals, and that
nothing changes until the owner approves; the `--scope` help says the same.
With `--json` these notes go to standard error and standard output keeps its
one JSON envelope.
`api-keys shop-management list` (the mode is its last column) and
`api-keys shop-management revoke <id>` list and revoke them; `api-keys list`,
`create` and `revoke` handle only the other keys.
`api-keys shop-management purge --yes` deletes every shop management key and
every application key of the workspace, revoked or not, and prints the count of
both; it refuses without `--yes`.
`api-keys shop-management events [--key <id>] [--cursor <event-id>] [--limit <n>]`
lists the workspace's shop management key history (creation, revocation, purge
and keyed mutating requests handed to a shop route handler), newest first.
`api-keys application create <name> --expires-at <ISO> [--scope <scope...>] [--product <id...>]`
creates an [application key](entitlement-check.md) for another application to
check who has access; the scope defaults to `entitlements:check`, adding
`entitlements:members:read` returns member ids and allows member id lookups,
`--product` limits the key to those products, and the expiry is at most 90 days
ahead. `api-keys application list [--limit <n>] [--cursor <cursor>]` and `api-keys application revoke <id>` list
and revoke them; the list shows each key as `revoked`, `expired` or `active`,
and the shop management purge also deletes them.
`entitlement check [--subjects-file <path|->] [--email <address...>] [--member-id <id...>] [--product <id...>]`
asks with such a key from the environment variable named by `--api-key-env`
(default `TOGETHER_APPLICATION_KEY`); the subjects file holds one e-mail
address or `member:<id>` per line and keeps addresses out of shell history.

The `shop products|prices|stock|orders|settings|branding|cover|images|files|sales-links|integrations|proposals|courses|modules|lessons` commands use a shop management key from the environment
variable named by `--api-key-env` (default `TOGETHER_SHOP_KEY`) and never send
the stored session; see the guide for the full command list. With a
propose-mode key the catalogue, `shop settings set` and
`shop sales-links create|update|delete` commands print the proposal receipt and
exit `0` when the server answers `202`, and `shop proposals list|show|withdraw`
reach that key's own proposals; the receipt of an applied proposal shows the
resource it created or changed, to name in a follow-up proposal.
With such a key `shop cover upload <productId> <file>` uploads the cover into
the key's private quarantine and proposes attaching it, printing the receipt
and the address the image takes once approved; `shop branding upload <kind>
<file>` prints that address and the `shop settings set` command that proposes
it, or proposes the settings change itself with `--attach`. Both accept
`--group <id>`, and the image stays private until the owner approves.
With a direct-mode key `shop files upload <productId> <file> [--replaces <assetId>] [--note <text>]`
checks the product, uploads the file (streamed from disk, at most 256 MiB, the
type taken from its extension), completes it and attaches it as a new file or
the next version of `--replaces`, refusing before the upload a `--note` over
500 characters or a `--replaces` that is not a ready file of the product; `shop files copy <fromProductId> <assetId> <toProductId>`
copies a ready file on the server and attaches the copy to the other product;
`shop files list <productId>`, `shop files remove <productId> <assetId>`,
`shop files staged` and `shop files discard <id>` list a product's files, remove
a version, and list or discard the key's staged files. With a propose-mode key
`shop files upload` and `shop files copy` stage the file the same way and
propose attaching it, printing the receipt, the staged file (with `kept while
the proposal is pending` in place of its 7-day staging expiry) and that it stays
private until the owner approves, and `shop files remove` proposes the
removal of a ready file; all three accept `--group <id>`, and with it `upload` and `copy` do
not check a `'$proposal:<id>'` product first; see
[Download files](shop-management-keys.md#download-files).
`shop products access <productId>` states the whole new list of what a product
grants in one command: `--course <id>` alone, repeatable, grants whole courses;
with exactly one `--course`, `--module <id>` and `--lesson <id>` (each
repeatable) grant those modules and lessons instead of the whole course, each
wherever it is used, and `--exclude-module <id>` grants the whole course without
those modules; `--access-items <json>` states a list of any other shape, and
`--clear` a list with nothing in it. A combination that states no list or
mixes these forms is refused before any request. With a propose-mode key it
prints the proposal receipt and accepts `--group <id>`, and the product may be
a `'$proposal:<id>'`; a direct-mode key gets `forbidden` from the server and
changes nothing ([What a product grants](shop-management-keys.md#what-a-product-grants)).
`shop integrations shipx sender show` prints the narrow read a propose-mode key
with `shop:integrations:write` holds: one line per carrier connection
(`sandbox: configured` or `sandbox: not configured`, then the same for
`production`) and the line
`sender: <name>, <street> <building number>, <post code> <city>`, or
`sender: (no sender to show)`; the company, e-mail and phone are not printed. `tenant shipx` and `shop integrations shipx show` print `source: organization` when inheriting the organization's ShipX connection, and print the same
sender line after the sending methods, or `sender: (not set; InPost uses the
organization data)` (referring to the InPost account's own details). In each of these lines a control character, a
bidirectional formatting character, either Unicode line separator and a
backslash in a sender value are printed as visible escapes (`\u{1b}`, `\\`);
`--json` keeps the values, with those characters written as JSON escapes.
`shop integrations shipx sender set
--json-file <path>` (or `-` for stdin) replaces the whole sender and `--clear`
removes it. A direct-mode key saves the sender alone, live; a propose-mode key
prints the proposal receipt and accepts `--group <id>`
([Integration data](change-proposals.md#integration-data)). `proposals show`
and `proposals group show` print a sender proposal as its review: all eight
sender fields, each with the value now and after approval and its state
(unchanged, set, changed, removed, or replaced when the stored sender could not
be read), in place of the sender fields of its raw effect
([InPost sender review](change-proposals.md#inpost-sender-review)). They print
a new course as `new course: "<name>"` and a new course name as
`course name (now -> after approval): "<before>" -> "<after>"`, and, while the
proposal is pending, a line that the course is private, not archived, without
modules or lessons and off the public course list and who can see it, or a line
about the public page of a course that is public and not archived, or, when the
course's public flag or archive state differs from the one the rename recorded,
a line that approving changes nothing, or, in `proposals group show`, when a
later item of the group opens or closes the course's public page, a line that
a later item of the group changes who can see the course, or, in `proposals
show` of an item of a group, a line that who can see the course can depend on
later items of its group, with the `proposals group show` command that prints
them, as
[Course review](change-proposals.md#course-review) describes, in place of the
fields of its raw effect that the review accounts for. A new course name, the
earlier and the new name of a course rename, and the module and lesson titles
a sentence names show the characters that
[Lesson and module renames](change-proposals.md#lesson-and-module-renames)
lists as `[U+XXXX]` labels, then backslashes as escapes and a double quote as
`\"`. They print a proposal that changes who
can see a course as `course (now -> after approval):` with each changed entry,
then, under `once you approve:` (`what the review stated:` once decided), one
line per sentence of its review, in the English wording of the owner panel, and
no kept entry as a change; in `proposals group show` each such item prints its
own sentences ([Course reach](change-proposals.md#course-reach)).
They print a new lesson or module as `lesson (now -> after approval):` or
`module (now -> after approval):` with its name, title and prefix, then, under
`once you approve:` (`what the review stated:` once decided), what is
created, in the English wording of the owner panel: the lesson's name, that
it has no content and is not a preview lesson and that this step places it in
no module, and, where the whole group is printed, when a later item places
it, that a later step places it in a module; for a module, its name, the
course it is added to, each chapter with its lessons in order, and where it
comes among the modules of the course (`It is the first module of the
course.` or which module it comes after); both end with
`No member's grants change; staff can open the new lessons.` Step numbers
need the group's items, so only the outputs that print the whole group
(`proposals group show`, `proposals group approve` and `proposals group
reject`) print them (`the course created in step <n>`, each lesson as
`"<name>" (step <n>)`, `It comes after the module that step <n> adds.`);
there a module is printed this way only when its course and its lessons are
created by earlier items of the group, each lesson under the name the module
stores, and its stored module order before it is, in order, the modules that
earlier items add to that course; otherwise it is printed as an item that
cannot be read. `proposals show` of a single item prints `the course this
group creates`, each lesson by its name alone and that it comes after the
module, or the modules, that earlier steps of this group add, without their
numbers, and,
for a pending item of a group, a line that points to `proposals group show`.
An item whose stored change cannot be read as a new lesson or module prints
`this item could not be read as a new lesson or module; its stored changes
follow as they are`, the same pointer for a pending item of a group shown on
its own, and then each stored field on its own line, its name and its JSON
values escaped; a single item puts `effect:` above the fields when there is
at least one, and the whole-group outputs list them under the item without
that heading. Group titles are printed with the
terminal-safe escapes of stored names (control and bidirectional characters
and the backslash); a quoted name additionally escapes a double quote. Where
the whole group is printed, a pending new course whose modules a later item
adds prints that it is private, not archived and not on the public course list
and that a later item adds modules to it, in place of the line that it has no
modules or lessons
([Lessons and modules](change-proposals.md#lessons-and-modules)).
With a key holding `shop:courses:read`, in either mode,
`shop courses list [--cursor <cursor>] [--limit <n>]`, `shop courses show <id>`,
`shop modules list [--cursor <cursor>] [--limit <n>]`,
`shop lessons list [--cursor <cursor>] [--limit <n>]` and `shop lessons show <id>`
print the [course structure](shop-management-keys.md#course-structure-routes)
of the workspace: courses with their visibility, archived state and module
count in the list, and with the ids of their modules in display order in
`show`; modules with their courses and the lesson ids of each chapter; and
lessons with their preview flag, duration, block types and ready attachment
count. In text output a list prints `next: --cursor <cursor>` when another page
follows, and stored names and ids are printed with control, direction and line
separator characters shown as escapes; with `--json` each prints one envelope
whose field values, `nextCursor` included, are those of the answer, unchanged.
With a key holding `shop:coupons:read`, in either mode,
`shop coupons list [--status active|archived] [--cursor <cursor>] [--limit <n>]`
and `shop coupons show <id>` read the coupons of the workspace in creation
order. In text output `list` prints one line per coupon with its code, status
in brackets, discount (a percent, or an amount in minor units of its
currency), purchase kinds with the subscription rule, and id; `show` prints
one line per field: code with id, status, discount, products, applies to,
starts, ends, total limit, per-buyer limit and creation time. With `--json`
each prints one envelope whose field values are those of the answer,
unchanged. A cursor continues only the list with the same `--status`, and the
ids `.` and `..` are refused before any request. With a propose-mode key
holding `shop:coupons:write`, `shop coupons create --code <code> --kind
percent|amount --value <integer> [--currency <code>] (--all-products |
--products <ids...>) --applies-to one_time|recurring|both [--mode whole_order|per_unit]
[--recurring-duration first_invoice|forever] [--starts-at <iso>] [--ends-at
<iso>] [--max-redemptions <n>] [--max-per-member <n>]` checks the input with
the server's coupon rule and proposes the coupon. `--mode` is accepted for
fixed amounts only; `per_unit` requires `--applies-to one_time`, discounts every
eligible unit with a cap at that unit's gross price, and permits mixed carts
when at least one eligible unit has a price above zero. Omitted mode means
`whole_order`. The
amount is in minor units, delivery is never discounted, and exactly one of
`--all-products` and `--products` is required, `--products` does not accept
a value starting with `-`, `--applies-to` has no default, a coupon proposal
takes no `--group`, and the command prints the receipt.
`shop coupons archive <id>` proposes archiving an active coupon of the
workspace ([Coupon archive](change-proposals.md#coupon-archive)); it refuses
the ids `.` and `..`, an id with a NUL character or more than 200 characters,
a `$proposal:` reference and a `--group` before any request, and prints the
receipt. For such a proposal the owner's `proposals list` names the target as
`coupon:<id>`, and `proposals show` names it as `coupon "<code>", id <id>`
and prints the sentences of its review under `once you approve:` (`what the
review stated:` once decided).
With a propose-mode key holding `shop:courses:write`,
`shop courses create --name <name>` proposes a new course and
`shop courses rename <id> --name <name>` proposes a new name for a course of the
workspace; both check the name with the server's name rule and the id with
the id rule of the course reads before sending anything, print the proposal
receipt, accept `--group <id>`, and in a
group the course of `rename` may be a `'$proposal:<id>'` of an earlier
`shop courses create` item ([Course write routes](shop-management-keys.md#course-write-routes)).
`shop courses update <id> [--name <name>] [--public | --private] [--sales-url <url> | --clear-sales-url]`
proposes making a course public or private, a new sales address or its
removal, with or without a new name, and `shop courses archive <id>` and
`shop courses restore <id>` propose archiving and restoring it; before sending
anything they refuse both flags of a pair, an update that names nothing, a name
or a sales address that breaks the rule of the update body, and an id that
breaks the id rule of the course reads. The server checks that the course
exists and the reference rules: only `update` takes a `'$proposal:<id>'` of an
earlier `shop courses create` item of its group. It also refuses an update
that makes a course that is not archived public, or a restore of a public
course, while the course holds a stored sales address that fails the rule for a
proposed one, unless the update itself passes `--sales-url` with a valid
address or `--clear-sales-url`. They print the receipt and
accept `--group <id>` ([Course reach](change-proposals.md#course-reach)).
`shop lessons create --name <name>` proposes a new lesson, created without
content, not a preview and placed in no module. `shop modules create --course
'$proposal:<id>' --title <title> [--prefix <prefix>] --chapters-file <path>`
proposes, only with `--group <id>`, a new module in the course an earlier
`shop courses create` item of the group creates; the chapters file is a JSON
array of `{ "name": "…", "lessons": ["$proposal:<id>", …] }` in order, each
lesson an earlier `shop lessons create` item of the group, or `-` for standard
input. At most 1 MiB is accepted, a named path is checked to be a regular
file before it is opened, and the content must be strict UTF-8 and valid
JSON: a path that is not a regular file when it is checked, a file that
cannot be read, a larger payload, invalid UTF-8 and invalid
JSON are each refused before any request with a fixed message that names the
path (or standard input) and quotes none of its content, and an array that
does not match the module input is refused with validation details, which can
name a key of the file. Without `--group` it is refused before any
request; the server makes the module, chapter and entry ids and adds the
module after the modules earlier items of the group add. Both print the
receipt; in text output a grouped lesson's receipt adds the `$proposal:` form
a later module of the group uses for it, which the `--json` receipt does not
carry, and a standalone lesson's and a module's receipt add none, as no item
can refer to a proposed module
([Lessons and modules](change-proposals.md#lessons-and-modules)).
`shop lessons rename <id> --name <name>` proposes a new name for a lesson,
and `shop modules rename <id> [--title <title>] [--prefix <prefix> | --no-prefix]`
a new title, a new prefix or, with `--no-prefix`, the removal of the prefix of
a module; both take the id of a live lesson or module, print the receipt and
accept `--group <id>`. Before sending anything they refuse a name, title or
prefix that breaks the rule of the rename body, an id that breaks the id rule
of the course reads or that is `.` or `..`, a module rename that names
nothing, and `--prefix` together with `--no-prefix` ("Pass either --prefix
<prefix> or --no-prefix, not both"). The server refuses a `'$proposal:<id>'`
id, an id that names no lesson or module of the workspace, a rename that
would change nothing, and a rename whose stored effect is over the size cap;
that effect records the earlier and the new values and, for a module, also the
title or prefix the rename keeps. The receipt carries the key's own input,
the status, a generic failure code and the note the owner writes when
rejecting it; from these outcomes the key learns that an id exists in its
workspace, whether a proposed value equals the stored one and that the stored
effect of the rename is over the size cap. A key that also proposes product
changes can learn from the refusal of a group that a product access list
names the lesson or module, one recorded in an earlier product item of that
group or one the refused product item would set, replace or delete, while its
`shop:catalog:read` scope already returns each product's current access list
([Lesson and module renames](change-proposals.md#lesson-and-module-renames)).
The owner's `proposals show` and group outputs state a rename in English,
with the characters that section lists shown as `[U+XXXX]` labels in the
earlier and the proposed value.
`shop lessons set-content <id> --file <path>` proposes the whole content of a
live lesson; it takes `--group <id>` and prints the receipt. Its help says
that the lesson id of a grouped content change is the id of a live lesson,
never a reference to what an earlier item of the group creates. The file holds
the JSON array of the new entries in order: new `html`, `link` and `embed`
blocks and `{"kept": <position>}` entries that keep a block of the current
content, counted from 0, unchanged; a block the file leaves out is removed,
and a new video or PDF block is added in the panel. `--file -` reads standard
input. The command reads at most 1 MiB and refuses, before any request, a
path that is not a regular file, a payload larger than 1 MiB, one that is
not valid UTF-8 or not valid JSON, each with a message that names the path or
`stdin`, and entries that break the entry rules ("Invalid lesson content");
the server accepts a request body of at most 100 KiB and applies the
content rules of
[Lesson content](change-proposals.md#lesson-content). When the server
refuses an HTML element or attribute (`html_element_not_allowed` or
`html_attribute_not_allowed`), the error line ends with the refused name, as
`(<span>)` or `(attribute target on <a>)`, cut at 64 code points and written
through its terminal-safe text; no other error adds it. The receipt carries
the key's own input with its kept positions, never the blocks they name; a
proposal equal to the current content is accepted and its approval leaves
the lesson as it is. Refusals tell the key that the id exists in its workspace
and that a kept position is past the block count the lesson list already shows.
The receipt does not state whether the recorded change can be applied. The owner's `proposals
show` and group outputs print a content change as `once you approve:` or
`what the review stated:`, its sentences, then each block numbered from 1
(`1. New: text (HTML)` with its text view, its source lines after `|` and the
addresses its links lead to, or `2. Kept: block 3 of the current content
(link): "<address>"`), and last the blocks of the current content it removes.
The server computes the text view of each new HTML block and sends it in
`lessonHtmlTexts`; the CLI does not compute it and prints what it receives,
after comparing its numbered addresses, in order, with the values the literal
pattern `<a href="...">` captures in the source, with `&quot;`, `&amp;` and
`&nbsp;` decoded. The views of one answer share a budget, counted in order:
512 KiB per proposal; per group, 1 MiB or the room the group's items leave
under 4 MiB when that is less, so a group whose items alone take 4 MiB gets
none, a group answer the views would take above 4 MiB shows every view as not
available, and an item can show a different number of views, more or fewer,
in its group than in its own detail. A block past the budget prints as not
available. The text view starts with `Text of this block without its
markup. What is saved is the source below.` and prints the text of the block
without its tags, each line after `:` and through the same labels and
terminal-safe escapes as the source lines: a line per paragraph, heading,
list item, preformatted line and line break, `- ` or `1. ` before a list item
with two spaces per nested level, `> ` before a quoted line, `[horizontal
line]` for an `hr`, and `[n]` after the text of a link, where `n` numbers its
address in `addresses its links lead to:`, which then lists each address
after its `[n]`. The source lines that follow are what is saved. A block whose
answer carries no available view, or a view whose addresses differ from
those decoded values, prints `The text view is not available for this
block. Read the source below.` instead, and those decoded values without
numbers; for a source stored by an older release that list can miss a link
written another way and can hold text that is not a link, so the source
lines are what counts;
`--json` prints the answer as received, `lessonHtmlTexts` included. The rules are in
[Text view of a new HTML block](change-proposals.md#text-view-of-a-new-html-block).
`shop lessons set-duration <id> --minutes <minutes>` proposes the duration of
a live lesson in whole minutes, from 1 to 1,440, and `--none` instead of
`--minutes` its removal; `shop lessons set-preview <id> --preview on|off`
proposes whether the lesson is a free preview lesson. Both take `--group <id>`
and print the receipt. Before sending anything they refuse an id that breaks
the id rule of the course reads or that is `.` or `..`, a duration that is not
a whole number from 1 to 1,440 ("Invalid lesson duration"), both `--minutes`
and `--none` or neither ("Pass either --minutes <minutes> or --none"), and a
`--preview` value other than `on` or `off`. The server refuses a
`'$proposal:<id>'` id, an id that names no lesson of the workspace, a change
that would change nothing, and turning the flag on when no publicly visible
course contains the lesson ("Preview requires a publicly visible course")
([Lesson duration and preview flag](change-proposals.md#lesson-duration-and-preview-flag)).
The receipt carries the key's own input, the status, a generic failure code
and the note the owner writes when rejecting it. The owner's `proposals show`
and group outputs print either change as `once you approve:` or `what the
review stated:` and its sentences: the duration before and after in minutes,
or the free preview lesson turned on or off, who reads the result (course
outlines for members and staff and the outline of a public course that is
not archived, which a browser that already loaded it can keep showing with
the earlier duration unless the lesson is a free preview lesson; for a
preview turned on, its content, video and editions marked for readers open
to anyone on the internet while a public course that is not archived contains
the lesson, without the list of its attachments or links to download them,
though a download link already handed out works for anyone holding it until
it expires; for a preview turned off, that a signed link handed out before
can keep working until it expires and that a media address that is public on
its own, such as an external video or document, is not revoked and stays
usable by anyone who kept it), the
public courses that are not archived and contain the lesson (or, when there
is none, the archived public ones) by their titles, and when approving
applies nothing; a change whose review this version cannot read prints `this
item could not be read as a lesson duration or free preview lesson change;
its stored changes follow as they are` and its stored fields.
`shop courses describe <id> --description-file <path>` proposes a new
description for a live course of the workspace, archived ones included, and
`--clear` instead of `--description-file` its removal; it takes `--group <id>`,
whose help says that the course id names a live course, never a reference to
what an earlier item of the group creates, and prints the receipt. The file is read as written, without trimming, `-`
reads standard input, and the description is sent alone, never beside a new
name, visibility or sales address. The command reads at most 1 MiB and
refuses, before any request, a path that is not a regular file, a larger
payload and one that is not valid UTF-8, each with a message that names the
path or `stdin` and quotes none of the content, both `--description-file` and
`--clear` or neither ("Pass exactly one of --description-file and --clear"),
an id that breaks the id rule of the course reads, and a text longer than
5,000 characters or holding a tab, a carriage return or another character the
review would show as a label ("Invalid course description"). The server
refuses a `'$proposal:<id>'` id, an id that names no course of the workspace,
a description equal to the stored one, and, in a group, a second description
item for the same course and a description item beside a visibility, sales
address, archive or restore item of the same course
([Course description](change-proposals.md#course-description)). The receipt
carries the key's own input, the status, a generic failure code and the note
the owner writes when rejecting it; the key cannot read course descriptions,
and the refusal of a description equal to the stored one tells it that the
stored description is the one it proposed. The owner's `proposals show` and
group outputs name the course and its id, `course "<name>", id <id>`, and print the change as `once you approve:` or `what the review
stated:`, its sentences (the new text or the removal, who reads it from the
visibility and archive state recorded at submission, that nothing is applied
when the description, the visibility or the archive state differs at
approval, and that no member's grants change), then `description at submission:` and
`description after approval:` (`description proposed:` once decided), each
line after `|` through its terminal-safe text, or `(empty)`; a change whose
review this version cannot read prints `this item could not be read as a
course description change; its stored changes follow as they are` and its
stored fields, the stored texts with hidden characters as visible labels, and
`proposals list` marks it `(cannot be read by this version)`.
`proposals list [--status <status>] [--group <id>] [--cursor <id>] [--limit <n>]`,
`proposals show <id>`, `proposals approve <id>` and
`proposals reject <id> [--note <text>]` let the owner,
in their own session, read every change proposal of the workspace with its
review or its before/after effect, approve it or reject it; `--json` prints the
full stored effect. `proposals show` and
`proposals group show` print, under `names:`, the title of every course, module
and lesson of a `product.set-access` proposal and `no longer exists` for an id
that names nothing; `proposals group show` prints the last name the group gives
a course that a `course.create` item earlier in the shown group creates,
followed by `(created by an earlier item of this group)`, and the last name the
group gives a live course it renames, followed by `(renamed in this group)`,
also under `names:` for a `product.create` item that grants such a course; any
other `$proposal:` course id of a grouped proposal reads `a reference to an
item of its group`. `proposals show` also lists the
staged file a download file proposal attaches, where a copy comes from and,
while the proposal is pending, whether it still holds the file and the command
that downloads it: `proposals file <id> <file id> --out <path> [--force]` asks the
server for a 60-second link and streams the file from the storage, without
printing the link, through `fetchProposedFile` of `core/client` (no
credentials, no redirect followed, and no failure message that repeats the
link), into a new temporary file next to `--out`
(`.<name>.partial-<random>`, opened exclusively with mode `0600`, so only the
account that runs the command can read it, whatever the umask, and so can the
file moved onto `--out`, also one that replaces a file of another mode with
`--force`), writing every byte of each
chunk and counting the bytes written; a chunk that would take the count past
the announced size is not written, and the download stops there, so the
temporary file never holds more than the announced size. Only when that count
is the announced size does it move the file onto `--out`: without `--force` an `--out` that
exists, also one that appeared during the download, is refused and left as it
is; with `--force` it is replaced in one rename. A download that breaks off, a
write that makes no progress and a size that is not the announced one remove
only the temporary file, so an existing `--out` is never truncated or removed.
`proposals approve` prints the
outcome first: `applied` exits `0` and names the resource by the operation
(`applied: price <id>` for a new price, `applied: sales link <id>`,
`applied: file <id>` for an attached file, `applied: settings`); `stale` (the live state changed since the
proposal was made, or an image or file it attaches is no longer available, in
which case it prints that reason from the proposal's history without its code,
`stale: The proposed file <id> is no longer available, …`, or this version
cannot apply the proposal, in which case it prints why, `stale: This release
does not know the operation …`, and that the change needs a new proposal) and `failed` (the live use-case refused the stored change,
with its error code and message) apply nothing and exit `6`, the conflict exit
code, as does approving a proposal that is no longer pending.
Proposals that depend on each other go into a
[group](change-proposals.md#groups) the owner decides as one unit. The key runs
`shop proposals group create --title <title>`, then any proposing command
except `shop coupons create` and `shop coupons archive` with `--group <id>`, and reads or withdraws the group with
`shop proposals group show|withdraw <id>`. An id argument or JSON field of a
later item names what an earlier item of the same group creates as
`$proposal:<proposal id>` (the text receipt of a grouped item, and the item
lines of `shop proposals group show`, print that form only for an item that
creates something a later item can name: a product, a price, a sales link, a
course or a lesson, never a module; the `--json` receipt does not carry it),
quoted so the shell
leaves the `$` alone, for
example `shop prices add --product '$proposal:<id>' --kind one_time --price 49 --group <group id>`.
The owner runs `proposals group show <id>` (the items in order with their
effects and, for an item that attaches a staged file, the same file lines as
`proposals show`: the file, whether it is a copy of a version of another
product, whether the item still holds it and the `proposals file` command; then
the items digest and the exact approve command; `itemsDigest` and
`approveCommand` with `--json`; for a group that holds an item this version
cannot apply, that item instead of the approve command and, while the group is
open, the command that rejects it, otherwise the group's status,
`notApplicableItem` and, for an open group, `rejectCommand` with `--json`),
`proposals group approve <id> --items-digest <digest>` (the digest that `show`
printed is required; the command reads the group again and, when it holds an
item this version cannot apply, sends nothing and exits `6`: in text output it
prints the group, and with `--json` it answers a `conflict` error with the item
(`changeProposalGroupItem`) and, for an open group, the reject command
(`rejectCommand`), otherwise the group's status (`changeProposalGroupStatus`);
when its items
changed since, it prints the current items with their new digest and exits `6`
without sending anything; otherwise it prints those items with the same file
lines and approves exactly them: `0` when every item was applied, `6` when the
group ends `stale` or `failed`, as for a single approval, with
`stale: item <n>: <reason>` when an item's file or image is gone) and
`proposals group reject <id> [--note <text>]`; `proposals list --group <id>`
lists one group and `proposals list` shows the group and position of each
grouped item. A grouped item cannot be approved, rejected or withdrawn alone.
`proposals list`, `proposals show` and `proposals group show` choose the
marker after a proposal's operation in this order. An operation this version
does not know gets `(unknown to this version, cannot be applied)`. A known
operation stored with a target kind other than the one it changes, such as a
`lesson.update-content` stored for a module, gets `(cannot be applied by this
version)`. Approving either changes nothing and ends the proposal `stale`
with the reason (`stale: This release does not know the operation …` or
`stale: This release applies the operation … only to a lesson target …`),
and `proposals group approve` sends nothing for a group that holds one.
Only then, and only in `proposals list`, a `lesson.update-content`,
`lesson.set-duration` or `lesson.set-preview` proposal whose review this
version cannot read gets `(cannot be read by this version)`: when its target
id differs from its input id, approving it ends `stale` and leaves the lesson
as it is; when its stored effect has another shape, approving it applies the
change only if this version computes exactly the stored effect from the
current lesson, and otherwise ends `stale`. No other operation, a course
rename included, gets that third marker. In their text output, and in the
scopes of `api-keys shop-management list`, a stored operation, target kind,
target id, event note, decision note or key scope shows any character of the
terminal-safety ranges above and any backslash as an escape (`\u001b`, `\\`,
`\u{e0041}`);
so do the stored operation, target kind and target id in the key's proposal
lists, receipts and group receipts. The target id of a lesson or module
rename in the owner's `proposals list` and target line and on every `applied:`
line, and the target kind on the owner's target line, first show the
characters that
[Lesson and module renames](change-proposals.md#lesson-and-module-renames)
lists as `[U+XXXX]` labels. `--json` prints the stored values.

Supply the secret through an environment variable, using the same
`--api-key-env <name>` mechanism as marketing commands. Reports default to
`TOGETHER_API_KEY`. The selected tenant and API origin follow the usual CLI
configuration. A stored bearer session does not grant report access.

```bash
pnpm --silent run cli --tenant studio reports activity-summary \
  --from 2026-08-01T00:00:00Z --to 2026-09-01T00:00:00Z --json
pnpm --silent run cli --tenant studio reports member-activity \
  --from 2026-08-01T00:00:00Z --to 2026-09-01T00:00:00Z \
  --pivot 2026-08-15T00:00:00Z --exclude '%@example.test' --exclude 'test_%' --csv
```

Member activity automatically follows all pages. `--json` produces one standard
envelope; `--csv` writes a header and quoted CSV fields with CRLF row separators,
escaping embedded quotes and preserving commas and newlines. These output flags
are mutually exclusive. Null values become empty CSV fields. Formula-looking
string cells are neutralised with a leading apostrophe, like the member export;
numeric values are unchanged. Errors retain the normal CLI taxonomy and produce
no partial CSV.
See [report definitions and limitations](reports-api.md).

## Operator erasure

Preview or apply the [erased-address backfill](member-erasure.md#operator-erased-address-backfill)
with the instance secret in `OPERATOR_SECRET`. From `app/` in the release
checkout, set the API URL and run:

```bash
TOGETHER_CLI_API_URL=... OPERATOR_SECRET=... pnpm --silent run cli --json operator erasure backfill-erased-addresses [--tenant-id <id>] [--apply]
```

The default is a dry run across every workspace. Only `--tenant-id` selects a
workspace; pass an ID matching `[A-Za-z0-9][A-Za-z0-9_-]{0,63}`, not a slug.
The global `--tenant`, `TOGETHER_CLI_TENANT`, and profile workspace are ignored.
Without `--tenant-id`, `--apply` writes redactions across all workspaces. The CLI
follows all chunks and prints one JSON summary line without `--json`.
`receiptsDeferred` counts stored feedback the backfill does not redact because
it cannot match the send. Deferred receipts count toward neither
`receiptsToScrub` nor `written`. Process the stored feedback or replay receipts
in `retry` or `dead_letter`. Otherwise, run the command again after the send is
assigned or retention clears the receipt body.
With `--json`, stdout contains exactly one line: the standard success envelope
or an error envelope with only `code` and `message`. A failed run prints no
partial summary. `--help` works without API or credential configuration.

Exit codes: `0` success, `2` validation (including a missing secret, an invalid
or expired cursor, or more than 250 workspaces in one run), `3` unauthorized,
`6` conflict, `7` workspace not found, `10` internal, `20` unavailable, and
`41` erasure key mismatch (no scrub writes). To stay within the workspace limit,
run separately for each `--tenant-id`.

Exit `10` includes `Backfill did not finish` when the command reaches its chunk
limit or receives the same cursor twice in a row. A rerun is safe. A redirect
also exits `10`; the operator secret is not forwarded.

## Organizations

An organization sits above workspaces. Only the instance operator creates one,
for an existing account with a verified e-mail address, and sets how many
workspaces it may hold. Both commands read the secret from `OPERATOR_SECRET`:

```bash
OPERATOR_SECRET=... pnpm --silent run cli --json operator org create \
  --slug holding --name 'Holding' --owner-email owner@example.test --max-workspaces 3
OPERATOR_SECRET=... pnpm --silent run cli --json operator org limits <organization-id> --max-workspaces 5
```

Creation is idempotent by slug for the same owner (`created: false` on replay);
the same slug for another owner is a `conflict`. An unknown and an unverified
owner produce the same validation error.

An organization holds at most `max_workspaces` workspaces, whether they are
linked now or created in it later. The limit defaults to 0 until the operator
raises it with `operator org limits`. Linking a workspace that would exceed it
is refused with `workspace_quota_exceeded` (HTTP 409, CLI exit 31) and changes
nothing; linking a workspace that is already in the organization does not count
it twice.

Members read their organizations with their usual session. `--org` accepts the
organization ID or slug and falls back to `TOGETHER_CLI_ORG`:

```bash
pnpm --silent run cli org list
pnpm --silent run cli org show --org holding
pnpm --silent run cli org member list --org holding
pnpm --silent run cli org audit --org holding --limit 50
```

Organization owners and admins can read; an organization that the caller does
not belong to answers `not_found`, whether or not it exists.

Organization owners manage members. Only an existing account with a verified
e-mail address can be added; no invitation is sent, so create the account
first. Members are named by e-mail address and hold the role `owner` or
`admin`:

```bash
pnpm --silent run cli org member add admin@example.test --role admin --org holding
pnpm --silent run cli org member role admin@example.test --role owner --org holding
pnpm --silent run cli org member remove admin@example.test --org holding
```

Adding a member who already holds the requested role, or setting the role a
member already has, reports `changed: false`; adding a member with another role
is a `conflict` (change the role instead). An unknown and an unverified account
produce the same validation error. The last owner can be neither demoted nor
removed (`conflict`), including by themselves. An organization admin is
`forbidden`. A removed member loses organization access on the next request.
Each change is recorded in the organization audit as `member.added`,
`member.role_changed` or `member.removed`.

Members also hold a role in every workspace linked to the organization, without
a workspace grant: an organization `owner` acts as a workspace `owner` and an
organization `admin` as a workspace `admin`. A member who also holds a direct
grant in the workspace gets the higher of the two roles; on a tie the direct
grant counts. The role is read on every request, so removing a member, changing
their role, unlinking the workspace or suspending the organization takes effect
on the next request. A suspended organization gives no workspace role; its own
routes keep their reads and refuse every write with `forbidden`, while the
`operator org` commands, `tenant organization unlink`, `tenant config-source
set`, `tenant config-source invoicing-set` and `tenant email-source set` keep working. No command changes an organization's status.

Adding a member needs no invitation because a member reaches only the
workspaces that were linked with a direct owner's consent (below), and any
direct owner of such a workspace can take it out of the organization again.

An owner whose workspace role comes from the organization can use the
workspace like a direct owner, with six exceptions that need a direct owner
grant in the workspace: `api-key create` (tenant API keys), `team add` and
`team remove`, `tenant organization unlink`, `tenant config-source set`,
`tenant config-source invoicing-set` and `tenant email-source set`; each
is `forbidden` otherwise.
Shop management keys stay open to such an owner because every request with the
key checks the issuer's role again. `team list` shows the direct team and, for a
workspace of an active organization, a read-only `organization` section with
each member's derived role and `source: "organization"`. `team remove` for a
user whose only access comes from the organization answers
`organization_managed` (HTTP 409, CLI exit 32): change it with
`org member role` or `org member remove` instead. Staff notifications go to the
direct team only.

An organization owner links a workspace in which they also hold a direct owner
grant. The workspace is named by its slug and resolved from the caller's staff
workspaces:

```bash
pnpm --silent run cli org workspace list --org holding
pnpm --silent run cli org workspace link acme --org holding
pnpm --silent run cli org workspace unlink acme --org holding
```

Linking gives every current and future owner of the organization owner-level
access to the workspace, and every current and future organization admin
admin-level access, for as long as the workspace stays linked. Organization
owners add and promote members without asking the workspace, so link only a
workspace whose access you want the organization's owners to control.

Linking changes nothing in the workspace's settings, secrets, payments or
checkout. Linking a workspace that is already in the organization reports
`changed: false`. A workspace that belongs to another organization is a
`conflict`; an organization admin, or an owner who is only a workspace admin, is
`forbidden` to link. Both changes are recorded in the organization audit and in
the workspace audit.

Unlinking needs either side. Any organization owner can unlink a linked
workspace with `org workspace unlink`, without a grant in it; to an owner
without a direct owner grant, a workspace outside the organization is
`not_found`. A direct owner of the
workspace can take the active workspace out of its organization, whether or not
they belong to the organization:

```bash
pnpm --silent run cli tenant organization unlink
```

An owner whose role comes only from the organization is `forbidden` there.
Unlinking ends every organization-derived role in the workspace on the next
request; derived staff cannot be removed one by one (`organization_managed`).

Unlinking is a `conflict` on both routes while the workspace takes any
configuration group from the organization. `org workspace sources` lists the eight groups of a linked
workspace (`payments_live`, `payments_test`, `invoicing`, `email_transport`,
`telemetry`, `shipping_carrier`, `shipping_furgonetka`, `storage`) and whether each comes from the `workspace`
(the default) or the `organization`; the `storage` row also prints the workspace's
subfolder when it has one. Owners and admins can read it:

```bash
pnpm --silent run cli org workspace sources acme --org holding
```

Organization owners keep the company identity and the settings that inheriting
workspaces will use. An empty `--legal-name` or `--legal-address`, and
`--invoicing-provider none` or `--shipx-sender none`, clear the value; an update
that changes nothing reports `changed: false`. Each change is recorded as
`organization.updated` with the names of the changed fields only:

```bash
pnpm --silent run cli org update --org holding --legal-name "Holding Ltd" \
  --legal-address "1 Main Street, Warsaw" --invoicing-provider ksef --ksef-submission-mode manual
pnpm --silent run cli org update --org holding --shipx-environment production \
  --shipx-sender '{"name":"Warehouse","email":"warehouse@example.test","phone":"500600700","street":"Main","buildingNumber":"1","city":"Warsaw","postCode":"00-001"}'
```

Organization secrets are encrypted like workspace secrets. Owners and admins
list them with masked previews only; owners set and delete them. A value is
read from the environment variable named by `--value-env` or, without it, from
stdin, and never from a command-line argument:

```bash
pnpm --silent run cli org secret list --org holding
pnpm --silent run cli org secret set ifirma.invoiceApiKey --value-env IFIRMA_INVOICE_KEY --org holding
pnpm --silent run cli org secret set smtp.password --org holding < smtp-password.txt
pnpm --silent run cli org secret delete smtp.password --org holding
```

The generic setter accepts the iFirma, KSeF, SES, SMTP and Resend keys and the
ShipX keys of each environment (`shipx.sandbox.organizationId`,
`shipx.sandbox.token`, `shipx.production.organizationId`,
`shipx.production.token`). It refuses the Stripe keys, the Furgonetka OAuth
app credentials (`furgonetka.<slot>.clientId` and
`furgonetka.<slot>.clientSecret`), the telemetry connection
and the single-connection `shipx.organizationId` and `shipx.token`, which can
only be deleted. It also refuses the organization storage connection
(`s3.configuration`), which can only be deleted. Stripe keys, Furgonetka
credentials and the storage connection use their dedicated organization flows
below; workspace webhook secrets and endpoint ids, the workspace storage access
keys, video and Meta conversions credentials stay per workspace. Each
generic-setter refusal is a `validation` error.
Deleting a secret is a `conflict` while a workspace inherits that key's group
from the organization. A Stripe key also requires `org stripe remove` while
its mode has a stored organization endpoint. Each change is recorded as
`secret.set` or `secret.deleted` with the key name and its configuration group,
never any character of the value. A masked preview shows the last four characters only
for a value of at least twelve characters; a shorter value shows only the mask.

### Organization Stripe configuration

```bash
pnpm --silent run cli --json org stripe configure --org holding --mode live --value-env ORG_STRIPE_KEY
pnpm --silent run cli --json org stripe configure --org holding --mode test < stripe-test-key.txt
pnpm --silent run cli --json org stripe status --org holding
pnpm --silent run cli --json org stripe remove --org holding --mode test
```

These commands require a session, never an API key. Only an organization owner
can configure or remove a mode; owners and admins can read status. Suspension
refuses writes but keeps status readable. Both write commands require an
explicit `--mode live|test`; configuration reads the restricted key from the
named environment variable or stdin, never from an argument. Status returns
`modes`, each with `mode`, `maskedKeyPreview`, `endpointConfigured`, `apiVersion`
and `updatedAt`; configuration returns that view for the selected mode.
Neither response includes the key, signing secret or endpoint id.

Configuration probes the submitted key before registration. For a completed
probe, the CLI shows `stripe_permissions_missing` when the list of checks is
empty or any check reports a missing permission. If the list contains an error
but no missing permission, the CLI shows `integration_unavailable`. If the
probe itself fails without returning a list, the CLI also shows
`integration_unavailable`.
Configuration reports `configuration_changed` when the endpoint snapshot
changes or the slot lock wait expires (5 seconds by default), and
`provider_account_mismatch` when an inherited mode has no stored endpoint or
the check reports that the key cannot access it. Removal reports
`config_inherited` when a workspace still inherits the mode. An unavailable
proof returns `integration_unavailable`, not an account mismatch. The CLI
prints reason tokens on stderr in human mode and in `error.details.reason`
in JSON mode. After a timeout or a lost response from configuration or removal,
run `org stripe status` before repeating the command.
Configuration never selects a payment source for a workspace. See
[organization payment configuration](payments.md#organization-stripe-configuration)
for storage, rotation and the current delivery boundary.

### Payment source of a linked workspace

```bash
pnpm --silent run cli --json org workspace source set acme --org holding --group payments_live --source organization
pnpm --silent run cli --json org workspace source set acme --org holding --group payments_live --source workspace
pnpm --silent run cli --json tenant config-source set --group payments_live --source workspace
pnpm --silent run cli --json tenant config-source list
```

`org workspace source set` switches one payment mode (`payments_live` or
`payments_test`) of a workspace linked to the organization; only organization
owners with a verified e-mail address may, and not while the organization is
suspended. The workspace is named
by its slug among the organization's workspaces. `tenant config-source set`
switches a mode of the active workspace back to its own configuration; only a
direct owner with a verified e-mail address may, also while the organization is suspended,
and `--source` accepts only `workspace`. With `--json`, both return
`{ "changed": true }` in `data` after a switch and `{ "changed": false }` when
the source was already in force. In human output they print
`payment source switched` or `payment source already in force`.
Both require a session, never a key, and take no credential. Returning to the
workspace needs no same-account proof when the fresh-switch check finds no
provider objects of that mode and no recent session-less checkout. When only a
recent session-less checkout exists, wait for it to finish or expire. Provider
objects take precedence over a pending checkout in refusal answers: configure
the workspace's own enabled endpoint on the same account and use the
same-account proof, even if a checkout is also pending.

A switch is refused with `conflict` and one of these reasons, printed on stderr
in human mode and in `error.details.reason` in JSON mode:
`organization_payments_unconfigured`, `workspace_payments_unconfigured`,
`provider_objects_present` (the workspace already has payment objects of that
mode and no same-account proof), `checkout_in_progress` (a recent checkout may
still be creating a payment session; wait for it to finish or expire before retrying), `provider_account_mismatch`
(the same-account proof failed) and `configuration_changed` (a concurrent
change; retry). An unreachable payment provider, including a failed target
endpoint read, is `integration_unavailable`; a completed read that finds an
inaccessible organization endpoint is `organization_payments_unconfigured`.
Neither changes the source or writes a switch audit.

For ordinary checkout, starting markers serialize with a switch for the same
workspace and mode; the marker commits before resolving the effective provider
key. A lock timeout makes no provider call. Purchase smoke is the exception:
its outer transaction holds the fixture lock across the provider call. The
workspace webhook never fulfills while the mode inherits. Only the previous organization route can have less-than-one-hour
grace after a same-account-proven return, with matching credentials and link.
An unambiguous handled source refusal is saved before acknowledging delivery
(or returns 500 if saving fails), without staff e-mail. On the organization
route, only the previous source after a valid return to the workspace can create
this row; if the workspace never returned from the organization source, that
route writes nothing. A checkout session needs the workspace id in signed
metadata, and a signed object naming another workspace is never recorded.
Owners and admins can read open rows with `orders rejected-payments` or in the
existing Studio Sales alert. The command lists payment events, not only paid
checkouts; source refusals show the delivery mode through the same parser as the
panel. Signed metadata naming exactly the workspace or one of its stored
non-customer object references in this mode must positively identify it, with no
foreign owner. A proper copy that processes or terminally consumes the event
closes its row; a proper duplicate retries a failed resolution. The list omits
rows whose checkout session already has a live order. Compare a refusal with
the provider dashboard and resend it to the active source address if this was
the only copy: the acknowledged delivery does not retry by itself, while a
proper copy is the repair path that closes the row when processed. There is no
manual dismiss or resolve command for an event that will never be processed.
All refusal rows, even resolved or test-mode source refusals, conservatively
count as live provider objects when switching. Returning live after a test
refusal therefore needs an enabled workspace endpoint on the same account and
the existing same-account proof; closing the row does not bypass this. See
[Switching the payment source](payments.md#switching-the-payment-source) for
the rules and resend guidance.

`tenant config-source list` shows the linked organization and, for each mode,
the source in force, whether the workspace's own configuration is usable and
whether the configuration in force is usable; owners and admins can read it. In
human output, `stripe configure` and `stripe test-mode configure` add the line
`saved; the organization's configuration stays in force` when the configured
mode is inherited; their JSON output is unchanged.

### E-mail source of a linked workspace

```bash
pnpm --silent run cli --json org workspace email-source set acme --org holding --source organization
pnpm --silent run cli --json org workspace email-source set acme --org holding --source workspace
pnpm --silent run cli --json tenant email-source set --source workspace
pnpm --silent run cli --json tenant email-source show
```

`org workspace email-source set` switches the `email_transport` group of a
workspace linked to the organization between the workspace's own credentials and
the organization's AWS SES credentials (shared organization SMTP and Resend
remain unactivated); only an organization owner with a verified e-mail address
may, and not while the organization is suspended. `tenant email-source set`
takes the transport back to the workspace; only a direct owner with a verified
e-mail address may, also while the organization is suspended, and `--source`
accepts only `workspace`. Both require a session, never a key, and take no
credential. With `--json`, both return `{ "changed": true|false, "transport": { ... } }`
in `data`, where `transport` is the status in force after the call; human output
prints `e-mail source switched` or `e-mail source already in force` followed by
that status.

Switching is refused with `conflict` and a reason in `error.details.reason`
(printed on stderr in human mode): `sender_settings_required` (save a valid
workspace sender display name and address first),
`organization_email_unconfigured` (the organization has no complete AWS SES
configuration this workspace can use, including when the sender identity does
not cover the sender address, the sender domain is not a verified custom domain
of this workspace in `tenant_domains`, or the sender domain overlaps another
inheriting workspace's claimed identity or sender domain),
`email_delivery_in_progress` (a marketing campaign is running or a marketing
outbox row is pending, dispatching or retrying; wait for delivery to finish
before switching in either direction) and `configuration_changed` (a concurrent
change of the organization credentials, the sender, domain ownership or the
source; retry). A suspended organization answers `forbidden`. Every switch
resets the workspace's SES identity verification, configuration set,
notification topic, webhook verification, quota and tracking state because they
belong to the previous AWS account, then re-checks the sender identity with the
credentials now in force; run [SES onboarding](ses-onboarding.md) again to
restore broadcasts. See
[Organization e-mail source](deliverability.md#organization-e-mail-source).

`tenant email-source show` prints the linked organization and the transport in
force: the source, whether complete organization SES credentials exist, whether
SES credentials are usable by this workspace, whether SMTP and Resend are
configured, and whether any sending transport is ready. Owners and admins can
read it.

### Invoicing source of a linked workspace

```bash
pnpm --silent run cli --json org workspace source invoicing acme --org holding --source organization --series ACME
pnpm --silent run cli --json org workspace source invoicing acme --org holding --source workspace
pnpm --silent run cli --json tenant config-source invoicing-set --source workspace
pnpm --silent run cli --json tenant config-source invoicing
```

`org workspace source invoicing` switches the `invoicing` configuration group
(provider, legal seller details, KSeF and iFirma credentials, and KSeF invoice
numbering) of a linked workspace between `organization` and `workspace`; only
organization owners with a verified e-mail address may, and not while the
organization is suspended. On the
workspace's first switch to `organization`, `--series` optionally selects the
fixed 1–12 character uppercase alphanumeric KSeF series (defaulting to the
workspace slug). `tenant config-source invoicing-set` switches the active
workspace back to `workspace` invoicing while keeping any reserved KSeF series
(`FV/<series>/<year>/<number>`) permanently in force; only a direct owner with
a verified e-mail address may, also while the organization is suspended, and
`--source` accepts only `workspace`.
`tenant config-source invoicing` shows the linked organization, active source,
workspace and effective readiness, and active KSeF numbering format for owners
and admins. All three commands require a session, never a key, and print
allow-listed `conflict` reasons (`organization_invoicing_unconfigured`,
`ksef_submission_in_progress`, `ifirma_invoices_present`,
`invoice_series_taken`, `invoice_series_fixed`, `configuration_changed`) on
stderr in human mode and in `error.details.reason` in JSON mode. See
[Organization invoicing and collision-free KSeF numbering](invoicing.md#organization-invoicing-and-collision-free-ksef-numbering).

### Shipping source of a linked workspace

```bash
pnpm --silent run cli --json org workspace source set acme --org holding --group shipping_carrier --source organization
pnpm --silent run cli --json org workspace source set acme --org holding --group shipping_carrier --source workspace
pnpm --silent run cli --json tenant config-source set --group shipping_carrier --source workspace
```

The same commands switch the `shipping_carrier` group, the InPost ShipX
connection and sender of a linked workspace (see
[Organization connection](shop.md#organization-connection)). Only organization
owners with a verified e-mail address switch with `org workspace source set`,
and not while the organization is suspended; a direct owner with a verified
e-mail address switches the
active workspace back with `tenant config-source set --source workspace`, also
while the organization is suspended. With `--json`, both return
`{ "changed": true }` after a switch and `{ "changed": false }` when the source
was already in force; human output prints `shipping source switched` or
`shipping source already in force`. Both require a session, never a key, and
each switch adds `config_source.changed` to the organization audit (group,
from, to) and to the workspace audit.

Switching to the organization is refused with `conflict` and the reason
`organization_shipping_unconfigured` unless the organization is active, has a
sender and has both `shipx.<environment>.organizationId` and
`shipx.<environment>.token` for its `shipxEnvironment`. `configuration_changed`
means the workspace moved to another organization meanwhile; retry. The reason
is printed on stderr in human mode and in `error.details.reason` in JSON mode.
Switching back needs nothing from the workspace: without its own connection,
label creation then answers `credentials_missing`. `org workspace sources`
shows the group with the other seven.

### Organization Furgonetka configuration and source

```bash
pnpm --silent run cli org furgonetka settings --org holding
pnpm --silent run cli org furgonetka configure --org holding --slot production --client-id <id> --client-secret-env FURGONETKA_SECRET --defaults-file defaults.json
pnpm --silent run cli org furgonetka services --org holding --slot production
pnpm --silent run cli --json org workspace source set acme --org holding --group shipping_furgonetka --source organization
pnpm --silent run cli --json org workspace source set acme --org holding --group shipping_furgonetka --source workspace
pnpm --silent run cli --json tenant config-source set --group shipping_furgonetka --source workspace
```

`org furgonetka settings`, `configure`, and `services` manage the
organization's Furgonetka slots (`sandbox` and `production`). OAuth connection,
disconnect, and tracking webhook read or rotation (`GET`/`POST /api/organizations/:organizationId/furgonetka/webhook`)
require a verified organization owner browser cookie session on the canonical
application origin (`/api/organizations/:organizationId/furgonetka/oauth/callback`),
so Bearer CLI commands do not call them.

Switching `shipping_furgonetka` to `organization` is refused with `conflict`
and the reason `organization_furgonetka_unconfigured` unless the organization
is active and has at least one connected slot with valid app credentials, OAuth
grant, company ID, and sender/parcel defaults. While inherited,
`tenant furgonetka` prints `source: organization` (plus `(suspended)` when
suspended) and workspace credential or defaults writes return `409` with
`config_inherited`. See
[Organization Furgonetka connection](shop.md#organization-furgonetka-connection).

### Organization storage and source

```bash
pnpm --silent run cli org storage show --org holding
pnpm --silent run cli org storage probe --org holding --provider cloudflare_r2 --endpoint https://account.r2.example.test \
  --region auto --bucket holding-files --access-key-id <id> --root-prefix shops --value-env STORAGE_SECRET_KEY
pnpm --silent run cli org storage configure --org holding --provider cloudflare_r2 --endpoint https://account.r2.example.test \
  --region auto --bucket holding-files --access-key-id <id> --root-prefix shops --value-env STORAGE_SECRET_KEY
pnpm --silent run cli --json org workspace source storage acme --org holding --source organization --subfolder acme-shop
pnpm --silent run cli --json org workspace source storage acme --org holding --source workspace
pnpm --silent run cli tenant config-source storage
pnpm --silent run cli --json tenant config-source storage-set --source workspace
```

`org storage show` (owners and admins) prints the provider, endpoint, region,
bucket and root prefix of the organization's S3-compatible storage, the folder
layout of its workspaces and how many workspaces take it; it never prints the
access key id or the secret access key. `org storage probe` and
`org storage configure` are for owners. Both run the write, read and delete
probe under the root prefix; `configure` then stores the connection encrypted
and records `storage.configured` with the provider, endpoint, region, bucket
and root prefix, never the access keys. The secret
access key is read from the environment variable named by `--value-env` or,
without it, from stdin, and never from a command-line argument.
`--root-prefix` is optional and names a folder of the bucket that holds every
workspace of the organization.

While a workspace takes the storage, `configure` refuses a change of provider,
endpoint, bucket or root prefix with `conflict` and the reason
`inheriting_workspaces_present`: copy the objects of those workspaces to the
new location and repeat the command with `--objects-copied`. Replacing only the
access keys needs no confirmation. `org secret delete s3.configuration` removes
the connection and is a `conflict` while a workspace takes it.

`org workspace source storage` (organization owners) switches a linked
workspace. `--subfolder` is optional and allowed only with
`--source organization`. A root prefix or subfolder has at most four segments
separated by `/`, each starting with a letter or digit and holding only
letters, digits, `.`, `_` and `-`; `..`, the reserved segment `workspaces` and
a total length above 128 characters are a `validation` error. Leading and
trailing `/` are dropped. A direct workspace owner returns the workspace to its
own storage with `tenant config-source storage-set --source workspace`;
`tenant config-source storage` (staff with secret access) shows the source, the
subfolder and whether the storage in force is usable.

A switch is refused with `conflict` and one of these reasons:

- `organization_storage_unconfigured`: the organization has no usable storage
  connection.
- `stored_objects_present`: the storage the workspace uses now already holds
  files of this workspace. Copy them to the new location and repeat the command
  with `--objects-copied`.
- `stored_objects_unverified`: the current storage could not be listed. Retry,
  or repeat with `--objects-copied`.
- `configuration_changed`: the source changed meanwhile; retry.

A suspended organization answers `organization_suspended`; a workspace that is
not linked to the organization answers `not_found`. The reason is printed on
stderr in human mode and in `error.details.reason` in JSON mode. While the
storage is inherited, `storage configure` and the Studio storage wizard answer
`409` with `config_inherited`, and the workspace's own saved connection stays
stored and unused. See [Organization storage](storage.md#organization-storage)
for the object key layout and the copy command.

## Buyer timeline

Staff can use `order timeline <orderId>` (`order:read`) or
`contact timeline <contactId>` (`order:read` and `marketing:contact:read`) to
list entries newest first. Both accept `--limit <n>` (1–100, default 50). Pass
a previous page’s `next cursor` (JSON: `nextCursor`) as `--before <cursor>`.
If the cursor is stale, rerun without `--before` to start again.
`marketing contacts get --input '{"contactId":"<contactId>"}'` also returns
`ownerRevision` for the contact detail. Review the timeline itself before
using a revision to add a note.

Use `order note add <orderId> --revision <ownerRevision> --body <text>` or
`contact note add <contactId> --revision <ownerRevision> --body <text>` to
create an internal staff note. The workflow needs the corresponding read access and
`order:write`. Use the owner revision printed by the timeline you reviewed
(JSON: `ownerRevision`). The body must have 1–10,000 characters after trimming,
with no NUL character. No message is sent to the buyer.

`owner_revision_stale` (exit 39) means you must reload and review the
timeline before deliberately resubmitting. `buyer_owner_erased` (exit 40)
means the note cannot be added. `conflict` (exit 6) means the timeline is busy:
retry with the same revision. The CLI never retries a write automatically.

## Secret fingerprints

The instance operator compares the secrets a deployment runs with against a
trusted copy without reading any value back. The command reads its own
credential from `SECRET_FINGERPRINT_READ_SECRET`, never `OPERATOR_SECRET`, and
requires the selected API URL to match `SECRET_FINGERPRINT_BASE_URL` from the
same trusted item. It does not use a saved session or tenant header, and
refuses an API URL that is not https, apart from http on a local host:

```bash
pnpm --silent run cli --json --api-url https://platform.example operator secrets fingerprints
```

It prints one line per secret name with its fingerprint or `not-set`. See
[Secret fingerprints](security.md#secret-fingerprints) for the fingerprint
definition, the read credential and `secrets:verify`, which does the comparison.
