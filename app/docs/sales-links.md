# Sales links

A product remains one sellable item. A sales link combines an ordered set of
products into one offer at `/offer/<slug>` on the workspace host. The buyer cannot
remove a line or change its quantity. Each product appears once in Stripe Checkout, with quantity one. The total is
the sum of the gross amounts. The Together fallback page also shows each VAT
rate and the net, VAT and gross amounts, with sanitized Markdown descriptions.

Create and manage links in **Products → Sales links**. The internal title helps
staff distinguish offers; the heading and description address buyers. Copy the
public URL from the shared copy field. Links are unlisted by default. Listed,
active offers are discoverable from the public offer; unlisted offers require
the direct URL. Inactive, unknown, deleted, future and expired links return the
same not-found result. Validity starts inclusively and ends exclusively. Studio
uses Europe/Warsaw wall-clock time and stores UTC instants.

A common two-link pattern combines a digital item with an in-person physical
item in one offer, and sells only the digital item through another offer. Both
links use the same underlying products. Orders retain the originating sales-link
identifier, allowing staff to distinguish the two purchase paths.

Activation requires published products with active non-imported one-time prices
and resolved VAT rates. Keep at most one active one-time price per currency:
selection refuses duplicates in the selected currency, not duplicates in other
currencies. A link can expose PLN, EUR and USD prices independently; a buyer
selects a currency with `?currency=EUR`, and every selected line must have exactly
one matching price. Without a requested currency, one-price products keep their
existing default and several prices prefer the product base currency only when it
is unambiguous. The link still requires one common currency for the selected
lines. Recurring membership purchases remain on their existing checkout path.
Publication changes are checked again when an offer is read or checkout begins.
Delete is available only before the first paid order; after payment, deactivate
instead. Refunded orders still preserve that history. Edits use a revision check
so one editor cannot silently overwrite another.

## Catalogue variants

In the sales-link editor, set a **Variant group** and **Variant name** together
or leave both blank. For example, links for Volume 1, Volume 2 and Gift set can
share `variantGroup: "volumes"` and have distinct `variantLabel` values. The group
is a lowercase, hyphen-separated slug. The label is the buyer-facing name. Each
link can also have its own `coverUrl`, with the same URL rules as a product cover
(e.g. `/api/public/assets/product-cover/<file>` or an absolute HTTPS URL).

`GET /api/public/offer` returns these fields on each `salesLinks[]` entry.
`GET /api/public/sales-links/<slug>` returns them in the `salesLink` object, not
in the product lines. Unset values are `null` in both responses. A custom
storefront can group listed links by the non-null `variantGroup` and render one
entry per group. Make a chip for each `variantLabel` and link it to that link's
hosted `/offer/<slug>`; use that link's cover and total when selected. Render
links without a group as standalone entries. The API still lists each eligible
link separately. Grouping does not affect visibility, the bundle's contents,
variant choices within a bundle line or checkout.

## Products sold only through sales links

A product's sales channel is `any` (the default) or `sales_links_only`. Visibility
`unlisted` only keeps a product out of the listed catalogue, and every sales-link
read publishes its product IDs, so an unlisted product can still be bought on its
own. A `sales_links_only` product can be bought only as a line, or a chosen
variant, of an active sales link. A variant group makes the product available in
every link that contains one of its siblings, at its own price; leave it out of
the group to keep it out of those links.

Set it in the Studio product editor (**Where it can be bought**, next to
**Visibility**), with `product create|update --sales-channel any|sales_links_only`,
with `salesChannel` in `POST /api/products` and `POST /api/products/update`, in an
[import](import-api.md#product) product record, or in a
[shop manifest](shop-manifest.md#products) product. A product without the field is
`any`; an update without it keeps the stored channel.

Every standalone purchase answers exactly as for an unknown product, at the same
point in the checks, so the answer does not reveal that the product exists:

- `GET /api/public/offer?productRef=<id|slug>` returns an empty `products` list;
- `/checkout/<ref>` shows the unavailable state;
- `POST /api/public/checkout/session` without `salesLinkId` or `salesLinkSlug`,
  a cart (`lines`) containing such a product, coupon validation, the staff test
  checkout, `simulate-purchase` and `checkout session` return `not_found` (404);
  a cart is refused as a whole.

Such a product never appears in the listed catalogue, the navigation offers or
the course and locked-lesson upsells, whatever its visibility; the two fields
stay independent. The Studio product list marks it **Sales links only** and
offers no **Copy checkout link** for it.

Still allowed: checkout through a sales link (`/offer/<slug>`, the direct handoff
and `?checkout=together`), variant choices inside a link, and the public
sales-link read with the product's checkout consents. Nothing that is not a
purchase changes: owners keep My products, downloads and course content; staff
grants, M2M enrolment, order history, invoices and refunds work as before.

A membership cannot be `sales_links_only`, because sales links cannot sell
memberships. Every editing surface refuses it with a `validation` error,
including an import update that would turn a `sales_links_only` product into a
membership.

Known limit: My products offers no **Renew access** for an expired grant of a
`sales_links_only` product and shows that renewal is unavailable; access itself
does not change. Renewal through a sales link is a later item.

## Variant choices

Each line can offer chips for published siblings in its variant group, including
on one-line sales links. Choices stay on `/offer/<slug>` as repeatable
`variant=<baseProductId>.<chosenProductId>` query parameters. Eligible siblings
belong to the same workspace, have the same type and delivery method, are not
memberships, have exactly one active non-imported one-time price in the link
currency, and have resolvable VAT. The total is the sum of the chosen prices;
each product may occur only once in the final bundle. A chip already chosen on
another line is disabled; a simultaneous exchange remains valid when the final
product IDs are unique. The sales channel does not narrow the choices: a variant
group makes the product available in every link that contains one of its
siblings, including a `sales_links_only` product.

The public GET ignores stale or invalid pairs and discards all pairs if they
would duplicate a product. Checkout session, coupon validation and simulation
accept `variantSelections: [{ productId, variantProductId }]`, with `productId`
in each pair identifying the saved line. The request's top-level `productId`
remains the first saved product. These writes reject invalid selections before
stock holds or snapshots and resolve prices and VAT on the server. Order lines,
the order's first-product identity, stock, purchase consents, safety information,
coupon scope and analytics follow the chosen products, not the saved bases.

An offer with a line that has at least two eligible variants always routes to
`?checkout=together`, even when the saved product is sold out. Clicking a
variant chip replaces the URL in place, keeping attribution, the coupon code
from the link, the Together marker, requested currency, staff test-purchase
flag and choices on other lines. Changing currency keeps the selected variants.
Both changes preserve email and invoice details but reset price selection,
terms acceptance and marketing choices. Together checks a remembered code
against the new selection before applying its discount or unlocking delivery.
Cancellation and Retry retain variant parameters.

The direct handoff POST does not accept selections and sells only the saved
products. Public listing cards also retain saved-product totals. See [Product variants](shop.md#product-variants).

## Public offer

`GET /api/public/sales-links/<slug>` answers anonymously and without caching
(`cache-control: no-store`, no ETag), so its counts are current on every read.
Besides the lines, the total and the workspace context it carries:

- `salesLink.variantGroup`, `salesLink.variantLabel`, and `salesLink.coverUrl`:
  the [catalogue variant and link cover](#catalogue-variants), or `null` when unset.

- `soldOut`: `true` when any selected product is tracked and has no piece left.
- `available`: how many whole sets a buyer can take now, the smallest available
  count over the tracked selected products; `null` when no selected product is
  tracked. It is `0` exactly when `soldOut` is `true`.
- `lines[].maxQuantity`: the quantity of that product one checkout accepts, `1`,
  or `0` when the product is sold out.
- `lines[].coverUrl`: the product cover, or `null`; the checkout page shows it
  as a small picture beside the product's safety information.
- `lines[].images`: the product's ordered gallery, or `[]` when empty. On the
  Together offer page (`/offer/<slug>?checkout=together`), **Details and VAT**
  shows a thumbnail that opens the [photo viewer](shop.md#product-photos) for
  each line with gallery images. The direct Stripe handoff shows no viewer.
- `lines[].variants[].available`: the available count of each eligible variant,
  `null` for an untracked one, next to its `soldOut` flag.

A checkout buys exactly one set, so a storefront shows `available` as a "sets
left" line rather than a quantity picker; buying several sets means several
checkouts. Counts follow the selected variants when the request carries
`variant` parameters. See [Public offer](shop.md#public-offer) for the
catalogue counterpart.

## Product VAT and physical items

Products support 5%, 8%, 23%, or VAT exemption with a legal basis. New products
and imported products inherit the workspace's configured invoicing treatment
unless an explicit product rate is supplied. Products without an explicit rate continue following the current workspace
invoicing treatment. A workspace without an invoicing treatment can keep
drafts with unresolved VAT, but must configure VAT before activating a link.
Gross prices use integer cents. For a taxable line, net is
`round(gross × 100 / (100 + rate))`; VAT is the difference. Exempt lines have
zero VAT and net equal to gross.

Physical products use one-time prices and grant no course access, download or
access grant. Each has a delivery method. Collected in person (`pickup`, the
default and the behaviour of every product created before delivery methods)
keeps the purchased record in My products with the collection note, and each
such order line starts with `issuedCount = 0` for the **issued N of Q** count, where
Q is the line quantity (1 for every line without a stored quantity).
Shipped by parcel (`shipping`) adds a delivery step to the Together checkout
page: the buyer picks a workspace delivery option, and a parcel locker when the
option needs one. Every InPost option also requires a Polish mobile number
before the handoff. Stripe collects the shipping address and still asks for a
phone during the rollback window; the InPost order uses the phone entered on
the Together page. A link with a shipped product, with any product that
carries product safety information, or with any product that offers a
personalisation, never hands off
to Stripe automatically; it keeps the Together page at `?checkout=together`,
like a link with purchase consent checkboxes, and
`POST /api/public/sales-links/<slug>/checkout` refuses it. The
delivery fee is a separate shipping line after the product lines. See
[Shop](shop.md) for delivery options, the order data and the CLI.

A product of the link may offer a personalisation: an optional request with
text the buyer types, such as a dedication in a printed book, with an optional
condition the buyer must accept. Each offer line carries
`personalization: { label, description, inputLabel, maxLength, condition } | null`
and the Together page shows the option under the line. The checkout request's
`personalizations` entry names the chosen product when the line has variant
choices. The text and the wording the buyer saw are stored on the checkout
snapshot line and copied onto the order line. See
[Personalisation](shop.md#personalisation) for validation, the order data,
staff correction and erasure.

## Checkout and accounting

One Stripe Checkout session contains one line item per product, quantity one.
The session identifies the sales link and product list and references a stored
checkout snapshot. The snapshot preserves the names, gross prices and VAT
breakdown even if staff later edit a product. Line gross amounts are list prices
before coupons; `amountCents` is the paid total after discounts. Legacy single-line
backfills and inserts from an older release reconstruct the list price as the
stored paid amount plus the stored discount, without consulting today's price. Fulfillment stores the snapshot
with one paid order and grants every nonphysical product through the existing
enrollment behavior. Refunds and reconciliation continue to count one payment.

What `/offer/<slug>` answers depends on the host. A host that serves Checkout,
which includes every workspace without separate surface addresses, serves the
handoff described below. While the [built-in
storefront](shop.md#built-in-storefront) is on, a Storefront host without
Checkout shows the [sales-link page](shop.md#sales-link-page) with the same
variant choices applied, and its "Buy" link
opens the handoff on the Checkout origin with `return` set to that page. Other
hosts redirect as the [surface
table](custom-domains.md#surfaces-a-host-serves) lists.

On a host that serves Checkout, opening `/offer/<slug>` serves a live-only server-rendered handoff with the
sales-link heading and description in its title and Open Graph tags, plus the
tenant favicon. A centred card shows the tenant's checkout display name, HTTPS
logo when configured, accent colour, optional background colour and a CSS spinner.
It follows the system light or dark preference and uses system fonts.
Its script immediately posts to
`/api/public/sales-links/<slug>/checkout` and replaces the page with the Stripe
Checkout URL. The endpoint always creates live sessions and rejects a `mode`
field, including `mode: "test"` or `mode: "live"`, with a 400 validation error.
Without JavaScript, the page offers a POST form. The POST uses the
existing per-IP and per-tenant public-write limiter. A `/link/<key>` redirect to
an offer follows the same flow. GET requests never create a payment session.

The optional `cancelReturnUrl` sales-link field sets the return address for the
back arrow in direct Stripe Checkout. Studio shows it after the validity dates
as **Return address after cancelling**. The address must be an absolute HTTPS
URL of at most 2000 characters; surrounding whitespace is trimmed, and an empty
value clears it. Without a configured address, cancellation returns to the
platform offer page at `/offer/<slug>?status=cancelled`. Success still returns
to the platform offer page.

A sales page can send `/offer/<slug>?return=<encoded-https-url>` to return to a
specific section. The handoff forwards this value as `returnUrl` in the checkout
POST body, including in the form used without JavaScript. It is accepted only
when it is an absolute HTTPS URL of at most 2000 characters with no user name
or password and its parsed origin, including the scheme, host and port, matches
`cancelReturnUrl` or one of the workspace's own storefront addresses: its
Storefront or Checkout address and its external storefront address (see
[Storefront](settings.md#storefront)). Origins listed only in
`checkoutReturnOrigins` and addresses of another workspace are not accepted
here. An absent
or rejected request uses the configured address, or the platform offer page
when none is configured. A `/link/<key>` redirect preserves this query parameter.
The Together checkout page at `?checkout=together` keeps its existing cancellation
behaviour, regardless of the configured address or query parameter.

User agents matching the edge crawler list receive the same metadata without
scripts or forms: facebookexternalhit, Twitterbot, LinkedInBot, Slackbot,
Discordbot, WhatsApp, TelegramBot, Googlebot, redditbot and Applebot. The checkout
POST also refuses these crawlers. The hosted edge forwards crawler requests before
browser fallbacks, including `?checkout=together` and `status=success|cancelled`;
the Kubernetes edge forwards every request.

Staff test purchases use the Together checkout page at `/checkout/<productRef>`
or `/offer/<slug>?checkout=together` and its **Stripe test mode** switch.
These pages never hand off automatically. The switch uses the configured Stripe
test key and the existing server-side test session bound to the signed-in account
and tenant, with tenant staff membership checked again at checkout. An unreadable
stored test key or a live key in the test slot returns an error for an authorized
test checkout instead of switching to live credentials.
Cancelled staff test checkout returns to `?checkout=together`. Retry stays on the
Together page and requires a manual checkout action. The switch reflects the
staff test session; enable it again before starting another test purchase.

Staff test checkout stores a pending order before returning the Stripe URL.
Fulfillment keeps the member and test grants while suppressing purchase
confirmation email and magic links. Test payments keep the TEST indicator,
do not unlock real access and are excluded from revenue. A return query alone
does not enable the TEST indicator for anonymous visitors. A test event for
one tenant cannot fulfill a checkout for another tenant.

Stripe collects the buyer email, name, a required billing address and an optional
tax ID. The order's billing name uses the non-blank business name if it fits
storage limits, otherwise the customer name if it fits. Together accepts `pl_nip`
or an `eu_vat` ID starting with `PL`, regardless of prefix casing. It strips one
leading `PL` prefix, whitespace and hyphens, then validates and stores the
digits-only NIP. A foreign tax ID is not stored and does not appear on the invoice.
A name or address field that exceeds storage limits is left empty if there is no
valid fallback; a valid Polish NIP is still stored. An invalid or missing country
falls back to `PL` only with a valid Polish NIP. Otherwise, billing requires a
valid country and at least one non-empty street address, city or postcode after
validation. Country and state alone do not count as an address. The All-orders
invoice scope accepts consumer country-and-postcode-only billing. A NIP is optional; the B2B-only scope
continues to skip orders without one. iFirma supports domestic addresses only.
Stripe requires terms acceptance; Together records that acceptance with the
exact terms and privacy URLs stored in session metadata. Set a valid account
terms URL once in the Stripe Dashboard (**Settings → Business → Public details →
Terms of service**, in live and in test mode). Until it is set Stripe refuses the
handoff, and the buyer lands on the Together page of the link with
`?checkout=together&terms=page`, which collects the terms itself (see
[Payments](payments.md#stripe-accounts-without-a-dashboard-terms-url)). Together supplies a per-session agreement
linking the tenant's terms and privacy URLs. A tenant missing either legal URL
gets no checkout session, including on the Together fallback; buyers see the
neutral "not available right now" state described below, the configuration
cause is logged, and the checkout endpoint also enforces both URLs.

The offer page names the offer and its total under the workspace name while it
hands off. It answers with buyer-facing states instead of a bare sentence: an
unknown, inactive or expired link (and a workspace without legal URLs) says the
offer has ended or is not available right now; a sold-out bundle without a
variant choice says it is sold out; both show a link to the workspace home page.
When the payment handoff fails in the browser, the page says a temporary problem
stopped the payment and offers "Try again", which repeats the handoff, and the
link to the home page; a refusal because the bundle sold out or the link ended
meanwhile shows that state instead, without "Try again". The ended and sold-out
states still name the offer when it is known.

On the Together page of a sales link (`?checkout=together`), a sold-out bundle
shows a notice above the summary: when another variant of each sold-out line is
still available it asks the buyer to choose another variant, otherwise it names
the lines that ran out. An offer that is not available, or a workspace without
legal URLs, shows "Offer not available" with a link to the workspace home
instead of the form. In the details panel each line leads with its gross price
on the name row, followed by a caption with the product type and, for physical
items, how they are delivered, and a caption with net, VAT rate and VAT amount.

A coupon code given in the offer URL as `?code=<code>` is validated server-side,
previewed on the offer page as the discount, the amount to pay and the lowest
price of the preceding 30 days, and applied on the Stripe session as a promotion
code for the legacy whole-order and percentage paths. A fixed coupon with
`scope.mode: "per_unit"` is one-time only: the preview uses the actual selected
product quantities, caps the discount at each eligible unit's gross price, and
allows a mixed selection when at least one eligible unit has a price above
zero. Delivery remains at
its configured price. The direct Stripe handoff creates the checkout-specific
one-off Stripe coupon described in [Payments](payments.md), while a per-unit
coupon that needs the Together page is calculated there with the same rules. Buyers cannot type a code on the Stripe page (`allow_promotion_codes`
stays off; Stripe rejects it together with an applied promotion). An unknown,
archived, expired, exhausted or out-of-scope code, or one longer than the
100-character coupon code limit, shows "Coupon cannot be applied." and checkout
continues at full price. A valid code always gets its discount: if Stripe
promotion preparation or the coupon checkout capture fails, the checkout POST
returns an error instead of opening a full-price session. A valid coupon with a
per-member redemption limit, and a valid coupon that discounts the order to
zero, redirect to the Together checkout (`?checkout=together&code=<code>`): the
direct flow has no buyer e-mail before Stripe, and a zero-total Stripe session
cannot enforce the redemption limit, while the Together checkout records free
orders locally. Validity is checked first, so an invalid per-member code shows
the same message as an unknown one. The coupon checkout session is stored
without an e-mail; the webhook records the redemption with the e-mail Stripe
collected. When a coupon is applied, the Stripe page also shows the lowest price
of the preceding 30 days next to the payment button (Checkout `custom_text.submit`,
in the tenant language), because the offer page redirects to Stripe immediately
and its preview can be hidden. The preview spends the `coupon-preview:ip` (30 per
minute per client address) and `coupon-preview:tenant` (300 per minute per
tenant) limiter windows; codes over the length limit do not spend them. When the
windows are exhausted the page renders without a coupon line, and the checkout
POST still applies the code together with the Stripe-page disclosure.

If any included product has purchase consent checkboxes configured, the offer
uses the existing Together checkout at `?checkout=together`. Attached marketing
consents are combined across all products. Its existing billing fields and
coupons remain available; a product-scoped whole-order or percentage coupon
must cover every included product. A fixed per-unit coupon may instead cover
only the eligible units in a mixed selection. Success and cancellation return
to the Together page without restarting
the automatic handoff.

The Together page shares the [checkout layout](shop.md#layout-of-the-together-checkout-page)
with products and carts. The order summary includes line items, variant
choices, the code and totals. **Details and VAT** shows per-line amounts;
the products VAT total is omitted for discounts or missing rates. Delivery
shows **Not chosen yet** until ready. The form provides delivery and locker
choices, the InPost mobile number, purchase consents, invoice details and
product safety information. There is no step indicator or sticky pay button.

For a paid hosted session the anonymous buyer may prefill Stripe's email
without accepting terms on this page. A per-member coupon can require email;
free orders and the terms fallback require page acceptance. The webhook
fulfils a Stripe-terms session only with Stripe's terms evidence; marketing
choices and invoice details come from the page capture. See
[Payments](payments.md#terms-acceptance-on-the-together-checkout-page).

Owners configure **Integrations → Payments → Checkout appearance**: display name,
HTTPS logo and icon URLs, background and button hex colours, font and corners.
Empty overrides use the tenant branding in Settings (name, logo, accent colour
and favicon). Sales links, single-product checkout and subscriptions send these
resolved `branding_settings` to Stripe in both live and test mode. If all
overrides and branding defaults are empty, Stripe uses its account appearance.
See [Payments](payments.md).

Invoices contain one position per order line with its own treatment. Coupon
discounts are allocated deterministically across invoice positions so their
sum equals the amount paid. Every position is treated as delivered at the time
of sale. See [Invoicing](invoicing.md).

## Purchase confirmation and collection

The `welcome-sign-in` outbox kind also carries the purchase confirmation; its
timing and number of messages do not change. With a purchase block it renders
its own template instead of the account-ready welcome: the subject is
"Purchase confirmation — <workspace name> (#<reference>)" in English or the
equivalent in Polish, where the reference is the first eight characters of the
order id, upper-cased. The body opens with the heading "Thank you for your
purchase" and one sentence that the payment for order #<reference> on the
workspace was received, followed by the next step for each product type in the
order (a course or files in the account, an active membership, an e-mail when a
parcel is on its way, or, for a physical order without delivery, collection in
person with the QR code). It then shows the full order id on the order-number line, a full-width table of purchased item names (a line above
one unit is named "<units> × <name>"),
gross amounts formatted in the order currency, and VAT rates (5, 8 or 23 percent,
or a localized exemption label). The amounts use the same discount allocation
as invoice positions and sum to the paid total. VAT treatment uses explicit
line rates or exemptions. A line without a rate takes the first line's explicit
treatment when present, otherwise the tenant default, matching invoice positions.
An unresolved rate shows a dash in the VAT cell and no VAT parentheses
in the text version. A final bold total row, with a top border, shows the paid amount; amounts are
right-aligned under the header "Amount (gross)". The text
version lists each item with its amount and resolved VAT, followed by the total.
Legacy outbox rows with string lines or without currency and total retain the
item-name list. Personalisations and the delivery block follow (a parcel-locker
name that repeats the locker code is printed once; the country is printed by
name). Then come the sign-in action, the sentence that the link is valid for one
hour and a permanent link to the workspace sign-in page. Both versions then say
"This confirmation is not an invoice." and, when the workspace has a contact,
"If you need one, contact the shop." with a link: the account page with its
support form opened (`/account?support=open`) when the workspace has a support
e-mail, otherwise the workspace support page; without either, no contact is
promised. The localized instruction "QR code for the seller: show it if the
seller asks you to confirm the order." stands above the QR image; the text
version says where to find the code instead. The image has the
localized alt text "Order QR code", is unlinked and still encodes the staff
verification URL, `https://<workspace host>/panel/orders/verify/<token>`, for scanning. Neither
email version displays that URL. Social links remain after the verification block.
The stored token contains 244 random bits and is independent of the order number.
The mailer transports do not support inline attachments, so the image uses the public token-based PNG
endpoint `/api/public/orders/qr/<token>`. The URL uses the workspace's canonical
verified custom domain when present, otherwise its platform host. Opening the
verification link requires staff authentication; the QR image does not expose
the buyer or order details and is served without caching.

Staff with `order:read` can scan the QR, open verification from the order detail,
or enter an order number or token manually. Studio shows the payment status,
placed and paid dates, buyer name and email, and the purchased lines. Both dates
use the fixed commerce time zone, Europe/Warsaw, in verification and the order
detail header, matching the Studio orders list. The paid date falls back to the
placed date for existing paid orders without a stored payment timestamp. Unpaid
orders show no paid date.
Unknown tokens and tokens from another workspace return not found.

Each physical line shows **issued N of Q**, where Q is the line quantity, and a
line above one unit is named "Q × name". Staff with `order:write` can select
**Mark as issued** on a paid order while the count is below the quantity; each
selection issues one unit. Collection adds the issued units to the count, records
the staff user and timestamp of the first issue and appends one issue event per
request. Later scans show that count and the first issue time, and offer another
issue action only while units remain. An issue request takes an optional `count`
of units (a positive integer, default 1). A request returns a conflict, without
changing the counter or appending an event, when the line is fully issued or when
the count would exceed the units left; concurrent requests are serialised on the
order row, so together they never issue more than the quantity. Scanning alone never changes
the count. Unpaid, refunded and partially refunded orders cannot be marked as issued. Physical collection changes neither
the order's financial amounts nor the invoice's sale-time tax point.

## CLI

The `sales-link` commands mirror Studio: `list`, `show`, `create`, `update`,
`activate`, `deactivate`, `delete --confirm`, and `offer <slug>`.
`sales-link checkout <slug>` starts the live-only direct Stripe handoff
and returns its URL using the same public endpoint as the server-rendered page.
`--mode live` remains supported; `--mode test` returns a validation error without
starting checkout. Staff test purchases use the Together checkout page switch.
Create and update accept `--input` JSON; update includes `id` and
`expectedRevision`. On update, omitting `variantGroup`, `variantLabel`, or
`coverUrl` keeps that field; `null` clears it. Set both variant fields to `null`
to remove an existing group and label. This also applies to updates submitted
as change proposals. The JSON can include `cancelReturnUrl` as an HTTPS address
or `null` to clear it. Activate and deactivate preserve the configured address.
`checkout session` and the local `simulate-purchase` command
accept `--sales-link <id>` with `--product <first-product-id>`. If the selected
shipping rate uses InPost, pass `--shipping-phone` with the buyer's Polish
mobile number. Product commands and import records accept product VAT and the
sales channel.
See [Import API](import-api.md).

The `orders verify <reference>` command accepts the same token or order number
as Studio. `orders issue <orderId> <productId> [--count <n>]` records a physical collection
with the same workspace scope, capabilities and payment checks.

## Rollout

This feature adds no SQL migration: `scope` is existing JSONB. The release-class
rules classify SQL migrations and do not prove compatibility for a JSON shape
extension. During a rollback, the baseline coupon reader's non-strict scope
schema strips the unknown `mode` key and therefore reads a stored per-unit
coupon as a legacy whole-order coupon; that is a semantic downgrade, not
behavior-preserving compatibility. Baseline strict proposal/review readers do
not describe the new mode, and a proposal carrying it must be stopped rather
than treated as an ordinary whole-order proposal. Before rollback, stop new
per-unit checkouts, keep the current webhook version until all affected sessions
have completed or expired, and archive the affected coupons before restoring
older servers. A per-unit Checkout Session expires no later than its coupon's
one-hour redemption deadline; the provider coupon object is not deleted. Do not mix old and new servers
while active per-unit coupons exist. Already paid orders keep their stored
aggregate amounts and coupon uses. No provider coupon deletion is part of
rollback.

Keep sales links inactive until every server and webhook worker has finished
rolling out the bundle-aware release. An older release ignores the checkout
snapshot metadata and can grant only the first product, recording one line for
the full payment; reconciliation cannot recover the omitted product list from
that order. Activate sales links only after the rollout is complete.

Migration 0158 adds `products.sales_channel` with the default `any`. A release
older than this one ignores the column, so after a rollback past 0158 a
`sales_links_only` product can be bought on its own again. Prefer rolling
forward. Before an unavoidable rollback, find such products (`product list`
marks them `[sales links only]`) and decide for each whether to unpublish it,
which also stops the sales links that contain it.

Migration 0149 makes `coupon_checkout_sessions.member_email` nullable for
direct-checkout coupon sessions. The migration relaxes a NOT NULL constraint
(expand); record a database backup or restore point before promotion, as
[`deployment-environments.md`](deployment-environments.md) requires for any
constraint migration. A release older than this one parses that column as a required
e-mail, so after a rollback the Stripe webhook would throw on rows with a NULL
`member_email` and retry. Prefer rolling forward. If a rollback past 0149 is
unavoidable, prepare the data first:

1. Stop new direct coupon checkouts on the server: deactivate the affected
   sales links, or deactivate the coupons used with them. Removing `?code=`
   from published links is not enough, because anyone can still open a link
   with a code. Keep them inactive until the rollback has finished. Then wait
   until every open Stripe Checkout Session referenced by a row with a NULL
   `member_email` has completed or expired (Stripe expires sessions after 24
   hours), or expire those sessions through the Stripe API. Run steps 2-3 only
   after these in-flight checkouts have completed or expired.
2. For every row with a NULL `member_email` whose `provider_session_id` points
   to a completed Stripe Checkout Session, fill `member_email` with that
   session's customer e-mail.
3. Delete the remaining rows with a NULL `member_email`: rows without a
   `provider_session_id` and rows whose Stripe session expired without
   completing payment.
4. Never delete rows tied to paid orders.
5. Only then roll back the release.
