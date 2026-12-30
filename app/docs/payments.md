# Payments

## Currency conversion building block

The currency conversion module under `core/domain/currency-conversion.ts` is a
pure, bigint-only building block for future catalogue pricing. It supports
`PLN`, `EUR` and `USD`, exact directed rational rates (`numerator` and
`denominator`), basis-point markup from 0 through 10,000, and the rounding modes
`cent`, `whole`, `ending_90` and `ending_99`. A conversion never uses
floating-point arithmetic.

The conversion formula applies markup before rounding:

```text
(sourceAmountMinor × rateNumerator × (10,000 + markupBps))
÷ (rateDenominator × 10,000)
```

The `cent` mode rounds the exact result to the nearest minor unit, with an exact
half rounded up. `whole` then rounds that minor-unit result to the nearest 100
minor units, also half up. `ending_90` and `ending_99` choose the closest
positive minor-unit amount ending in 90 or 99; an equal-distance tie chooses the
higher amount. Typed refusals cover unsupported or equal currencies, zero or
negative source amounts, markup outside 0 through 10,000, non-positive rate
parts, mismatched rate directions, invalid effective dates, results below one
minor unit after cent or final rounding, and final results above the PostgreSQL
integer maximum of 2,147,483,647. Successful conversions include provenance with
the rate base and quote currencies. Amounts and rate parts must be positive in
stored provenance; markup may be zero. Bigint values are stored as decimal
strings so the provenance survives JSON round trips.

A valid publication has exactly the two legs its source publishes, with positive
parts, one shared ASCII provider reference, a real effective date, and rates within wide
unit-error guards: PLN per EUR and PLN per USD are between 1 and 10, while USD
per EUR is between 0.5 and 2. These bounds guard against a factor-of-100 unit
mistake; they are not a market view. Every directed pair is reduced and must fit
a signed 64-bit integer. Direct rates are reduced, inverse rates are exact
inversions, and missing pairs are exact reduced cross-rates through the third
currency. Cross-rates retain the shared table reference.

Freshness requires both source liveness and table age. The last successful fetch,
including a fetch that returns the same newest table, must be no more than 72
hours old and must not be in the future; the Warsaw calendar date must be on or
after the effective date and no more than seven calendar days after it. The
later scheduler slice records every successful fetch, so a repeated fetch can
renew liveness but never the effective-date age limit. Both fetch and current
instants require an explicit zone offset.

The NBP and ECB adapters accept an injected fetch for deterministic tests. Their
default transport refuses redirects and applies a 10-second timeout covering
both fetch and body consumption. An injected transport is responsible for its own
deadline, redirect policy and buffering limit; the reader checks the length of the
bytes it receives. Adapters cap responses at 65,536 bytes and rate
rows at 100, decode strict UTF-8 for parsing and hash the original response bytes. A 404 is an unexpected status for both latest-table
addresses; nothing new is recognised later by an unchanged effective date. The
port returns a publication or a typed transport, status, or malformed-publication
error.

The source conventions are different: NBP table A `mid` values mean PLN per one
unit of the quoted foreign currency, so the adapter publishes EUR→PLN and
USD→PLN. ECB daily reference rates mean foreign-currency units per one EUR, so
the adapter publishes EUR→PLN and EUR→USD. Each publication carries its source,
effective date, fetch timestamp, provider reference, and SHA-256 hash of the raw
body bytes.

This is not active application behavior. Nothing in the running application calls
this building block yet: it has no route, job, environment variable, database
wiring, or production rate fetch.

## Purchase confirmation and purchased files

The success return page polls `GET /api/public/checkout/session-status?session_id=<id>` every three seconds for at most three minutes when a non-empty session ID is present. The tenant-scoped, mode-aware endpoint returns `pending`, `paid` or `cancelled` in the API envelope with `Cache-Control: no-store`. The request accepts an optional `locale`. Paid sessions include the purchase analytics payload described below only when the tenant has configured a GA4 measurement ID or Meta Pixel ID. When the tenant has enabled Meta conversions and configured a Meta Pixel ID, paid sessions also include `metaCapi`: the order's consent state and withdrawal time, the consent copy resolved for the requested locale, the privacy-policy URL and the copy's text version, described in [the Meta Conversions API guide](integrations/meta-capi.md). Buyer identity (name, email or address) is never included. Unknown sessions and unpaid sessions have identical responses; refunded payments also count as paid for this confirmation. An order cancelled because its goods sold out before the payment arrived returns `cancelled` with `charged` (`false` when the order was paid with zero) and without analytics or `metaCapi`, and the page shows a sold-out message with the automatic refund, or that nothing was charged, instead of the confirmation (see [the shop guide](shop.md)). Polling stops after payment confirmation, a cancellation or the timeout. While it waits, the page claims no payment yet. After the timeout it shows its own timed-out card with a "Check again" action that restarts polling for another three minutes, and a contact link when the workspace has a support address; a status request that fails twice in a row shows an inline error with the same action instead of the waiting card, polling stops there, and after the three-minute window that card also shows the contact link when the workspace has a support address. The card's title and body sit in a polite live region so screen readers announce each state. Paid responses also carry the order's confirmed `mode` (`live` or `test`) and `purchaseKind` (`one_time` or `subscription`); the page takes the test-purchase notice and the subscription copy from these fields, never from the `test_purchase` or `purchase_kind` query parameters. Free and fully discounted checkouts are normally fulfilled before the checkout answers, and return with a `free_` session ID that the status endpoint confirms as soon as the zero-amount order exists. After a temporary failure the checkout is accepted with the same answer and a retry records the order, so the page keeps waiting until then, and no order appears if every retry fails; a return without a session ID or with an empty one, such as a legacy link, does not poll and shows a neutral page saying the order could not be confirmed, with guidance to check email, sign in to check access, or contact the seller. It claims neither payment nor that an order was sent. Welcome magic links target `/my/course/<productId>` for the first digital download product in the order lines (or the fulfilled download product when there are no order lines), and `/start` otherwise. The sidebar and mobile menu list granted products with download assets in a Downloads section directly below Spaces. Their product pages show the description and downloadable files, or courses followed by downloads when both are included. The avatar menu retains the full My products list.

The status endpoint returns `mode` and `purchaseKind` only when the request carries `statusVersion=2` or a later whole-number version up to `1000`. The return page sends `2`. Without the parameter the two fields are left out. A page without `statusVersion` support refuses a response with fields it does not know. A server without `statusVersion` support ignores the parameter, so the page also accepts a response without them. Servers and pages with `statusVersion` support share this contract in either direction, including when their consumer-sales report versions differ. When confirmed mode is missing, a paid `cs_test_` session accepted by the server supplies the test notice; editable address flags never establish confirmed mode. A server without `statusVersion` support also refuses a well-formed `free_` identifier with the validation message `Invalid checkout session id`; after two failed attempts the page stops polling and shows the neutral order-not-confirmed page, with email, sign-in and seller-contact guidance and a "Check again" action to start a new check. Other status errors retain the ordinary error card.

## Returning to the checkout form

After a free checkout returns `free: true`, the single-product, sales-link and
cart forms keep the original status address for that page's lifetime. If the
initial navigation is stopped or the browser restores the form from its
back-forward cache, the page shows **Order submitted** and **View order status**
instead of another payable form. Submitted does not mean confirmed: a durable
free fulfilment can still be waiting for its retry. The status link opens the
original return address, where the normal confirmation flow above decides the
outcome. The notice and link have English and Polish copy; the notice text sits
in a polite live region.

If navigation to a returned paid hosted session was stopped, **Continue to
payment** opens that same URL without creating another session. Changing the
checkout request invalidates the remembered URL. A persisted return from the
hosted payment page still releases the submission guard and permits another
request; it does not prove that the earlier session expired or was not paid.
A late successful session answer after the React page unmounts does not navigate;
the mutation observer already enforces this, and regression tests retain it.
Offer-price changes during a pending parcel-locker lookup invalidate the held
submission rather than starting payment with the old selection.

These are page-lifetime safeguards, not server deduplication. Reloads, another
tab and repeated API calls can still create distinct free orders or more than
one payable hosted session. The
[server-owned replacement protocol](hosted-checkout-attempts.md) is design only:
it needs an additive schema change for buyer ownership, payment-account binding
and a durable paid result. The current server is not a duplicate-charge
safeguard for ordinary hosted requests without an attempt.

## Checkout analytics

Owners configure **Studio → Settings → Analytics** through the existing
tenant settings update. Set a GA4 measurement ID (`G-` followed by 6–14 uppercase
letters or digits) and/or a Meta Pixel ID (8–20 digits). Google Tag Manager is
not supported. Clearing both IDs disables analytics. The consent cookie name
accepts 1–64 letters, digits,
underscores, dots or hyphens; the optional required value fragment accepts at
most 128 characters. The five settings are also available in `tenant settings`
and `tenant settings-set` through `--analytics-tag-id`, `--analytics-meta-pixel-id`,
`--analytics-consent-cookie-name`, `--analytics-consent-cookie-value` and
`--analytics-load-without-consent true|false`. An empty string clears a text field.
The public payment configuration exposes these settings under `analytics`, or
`null` when neither ID is configured. Its `cookieScope` is computed from the
request host: `parent` for a verified custom domain belonging to the tenant,
`host` on the platform base domain and every other host. GA4 and Meta work
independently.

The platform never loads tenant-authored scripts: checkout analytics is limited
to Google's GA4 `gtag.js` and Meta's `fbevents.js` libraries for tenant-configured
measurement and Pixel IDs, on the checkout success document only, after the
consent rule passes. The member session is not otherwise isolated from those
libraries, as on any site using GA4 or Meta Pixel.

Each configured library loads only when the live success card mounts on
`/offer/<slug>?status=success`, `/checkout/<reference>?status=success` or the hosted
cart page's return `/checkout/cart/pay?status=success`. It never
loads for `test_purchase=1`, a test checkout session, the server-rendered checkout
handoff, cancellation, Studio or member pages. Each library is injected once per
document. A SPA is a single document, so a loaded tag remains active until reload;
leaving the return page after loading a tag forces a full document navigation,
including the sign-in button, router links, programmatic navigation and browser
history, before member or Studio content renders.

The success card reads `document.cookie`. Loading requires at least one
configured ID and
either **Load without checking consent** or a configured consent cookie that is
present and contains the required value fragment, if one is configured. With no
fragment, cookie presence is sufficient. Cookie values are URL-decoded before
matching; malformed encoding falls back to the raw value. The consent cookie must
be readable on the checkout host. A creator's unrelated website cannot set a
cookie for a workspace on the platform's domain. On a custom checkout subdomain
of the creator's own domain, a consent cookie set for that shared parent domain
can be read by checkout. This consent cookie is separate from vendor identifiers.
Enabling the consent bypass makes the creator responsible for the applicable
consent rules.

After the loading rule passes, Consent Mode v2 defaults deny `analytics_storage`,
`ad_storage`, `ad_user_data` and `ad_personalization`, with `wait_for_update: 500`.
When the configured cookie rule matches, an immediate update grants all four
categories because the creator's banner collects a single all-or-nothing choice.
When the owner enables loading without a consent-cookie check, the update grants
only `analytics_storage`; all three advertising categories remain denied.
GA4 then initializes with
`send_page_view: true`, and the client injects
`https://www.googletagmanager.com/gtag/js?id=<measurement-id>`.

Meta injects `https://connect.facebook.net/en_US/fbevents.js` with the official
`fbq` queue stub. When the loading rule passes, it queues
`fbq('consent', 'grant')` once, initializes the configured Pixel ID and sends
`PageView`, including when the owner enables the cookie-check bypass. Meta's
consent API is binary, so the bypass loads Meta Pixel in full. When the rule does
not pass, it queues `fbq('consent', 'revoke')` without loading or initializing the
Pixel. Both libraries use the same consent-cookie rule.

When session status becomes `paid` and either ID is configured, its response adds:

```json
{
  "analytics": {
    "transactionId": "order-id",
    "value": 99,
    "currency": "PLN",
    "offerSlug": "workbook",
    "fbclid": "example-click-id",
    "attributionAt": "2026-10-15T10:00:00.000Z",
    "items": [
      { "itemId": "product-id", "itemName": "Digital workbook", "price": 99 }
    ]
  }
}
```

The transaction ID is the order ID; the value is the gross order total in major
currency units, and each item's price is the gross unit price in major units: the
gross order-line amount divided by the line quantity. A line above one unit also
carries `quantity`; a line of one unit omits it. `offerSlug` is the order's sales-link slug, or `null` when no link is
available. `fbclid` and `attributionAt` come from the order's captured attribution,
or are `null` when absent. Pending and unknown sessions retain identical responses without analytics.
Unconfigured tenants receive no analytics payload even when paid. Rate limits
and `Cache-Control: no-store` remain unchanged.

Once GA4 has loaded, the success card emits
`gtag('event', 'purchase', { transaction_id, value, currency, items, offer_slug })`.
Each item uses `item_id`, `item_name`, `price` (the unit price) and `quantity`
(the line quantity, 1 when absent). The creator can
register `offer_slug` as a custom dimension in GA4. The client writes
`together.analytics.purchase.<session_id>` to local storage before emission,
preventing another GA4 event for that session on reload.

Once Meta has loaded, the card emits
`fbq('track', 'Purchase', { value, currency, content_type: 'product', content_ids, contents, num_items }, { eventID: transactionId })`.
`content_ids` lists the product IDs; each `contents` entry has `id`, `quantity`
(the line quantity) and `item_price`, the gross unit price in major currency units.
`num_items` is the sum of the line quantities. The order ID is the event ID for future server-side deduplication. The
separate local-storage key `together.analytics.meta-purchase.<session_id>` is set
before emission, preventing another Meta event for that session on reload.
Free checkouts (a `free_` session ID) may load both libraries, and the Meta
Pixel sends its page view, but they never emit a purchase event: the status
endpoint returns no purchase analytics for a zero-value order. Returns without a
session ID emit no purchase event either.

For server-served HTML success returns under `/offer/` and `/checkout/`, the CSP
extends `script-src` only when `status=success`, permitting
`https://www.googletagmanager.com/gtag/` and `https://connect.facebook.net`
alongside the existing same-origin and nonce sources. The Google path prefix
permits its GA4 scripts. Meta needs its host because `fbevents.js` loads further
scripts under `/signals/config/<id>` and plugin paths. These success documents
use `connect-src 'self' https:`, including `/offer/` success returns whose other
server responses allow only same-origin and Sentry connections. The existing
`img-src 'self' data: https:` is unchanged; no vendor-specific connection sources
are added. Entry, cancellation, handoff
and other documents retain the baseline script policy, except that checkout form
documents allow the InPost parcel locker map origin as described below.

The hosted deployment serves these SPA returns statically. In `vercel.json`
(and the generated Kubernetes Caddy edge rules compiled from it; see
[Routing](kubernetes.md#routing)),
the `/offer/(.*)` and `/checkout/(.*)` success header entries both require
`status=success` and allow
`script-src 'self' https://www.googletagmanager.com/gtag/ https://connect.facebook.net`.
The content security policy entries are mutually exclusive, so the result does
not depend on which matching entry takes precedence: the catch-all excludes
`/checkout/` as well as the server-rendered prefixes, and every checkout form
entry below lists `status=success` under `missing`. All other header entries
retain the baseline policy, except the checkout form entries below.

On Kubernetes, Node answers these documents and its policy stands: the generated
edge rules add a content security policy only to an answer that has none.

Checkout form documents — `/checkout/<productRef>` and the hosted cart page
`/checkout/cart/pay` without `status=success`, `/offer/<slug>?checkout=together`
and `/offer/<slug>?status=cancelled` — add
`https://geowidget.inpost.pl` to `script-src` and `style-src` for the InPost
parcel locker map used by shipped products (owner decision 2026-11-05), in both
the server middleware and the static hosting headers. `connect-src` is not part
of that change: each document keeps its base value, `'self' https:` on
`/checkout/*` documents and in the static hosting headers, and
`'self' https://*.sentry.io` on `/offer/*` server responses. On a
server-rendered `/offer/*` form document the map may therefore fail to reach
InPost's API; the buyer then enters the locker code in the typed input, which
the delivery step always offers. On Kubernetes the same possibility covers the
form documents that the Checkout host serves for `checkout=together` and
`status=cancelled`: Node answers them, so they carry the server's `connect-src`
and not the static hosting value. Whether that value stops the map has not been
verified. Success, sign-in, member and Studio documents never
list that origin, and leaving a form document after the map script was injected
uses a full document navigation. See
[Shop](shop.md#content-security-policy-for-the-parcel-locker-map).
No other directive changes: `connect-src` and `img-src 'self' data: https:`
keep their base values. Routes and rewrites are unchanged.
Static headers cannot resolve tenant settings, test mode or cookie consent.
Their script allowance does not load either library: the client still requires a
configured ID, a live success return and the consent rule before loading.

On a tenant's verified custom domain, `cookieScope: parent` omits `cookie_domain`
and `cookie_prefix`, using GA4's default automatic domain selection and standard
`_ga` cookie. The creator's website and checkout share the parent-domain visitor
identifier without cross-domain configuration. On the platform base domain and
every other host, `cookieScope: host` sets `cookie_domain` to the current checkout
hostname and `cookie_prefix` to `together_<hostname>`. The distinct cookie name
prevents adopting an existing parent-domain `_ga` identifier, so workspace
subdomains do not share GA4 identifiers with each other or the platform host.
Meta Pixel still uses its vendor-default first-party cookie scope; its identifiers
(such as `_fbp`) are not yet isolated across platform workspace subdomains. The
platform scopes only the `_fbc` cookie it writes itself.
Before initializing Meta Pixel, the success page sets `_fbc` when the consent
rule passes, a Pixel ID and captured `fbclid` are present, and no `_fbc` cookie
already exists. Its value is `fb.1.<capture time in epoch milliseconds>.<fbclid>`.
It expires after 90 days and uses `Path=/`, `SameSite=Lax` and `Secure`.
With `cookieScope: parent`, the `_fbc` domain is the checkout host's registrable parent
domain; otherwise it is host-only. Existing `_fbc` values are never overwritten,
and the platform does not set it when the consent rule fails.

Creators should add a privacy-policy statement describing their actual setup,
for example: “After our configured consent-cookie check passes, our purchase
confirmation page loads Google's GA4 `gtag.js` library for our measurement ID and
Meta's `fbevents.js` library for our Pixel ID. Google receives an order identifier,
purchased product identifiers and names, currency, gross purchase amounts and the
sales-link slug. Meta receives page-view and purchase events with the order
identifier, product identifiers, quantities, currency and gross purchase amounts.
Our single consent choice
grants analytics storage, advertising storage, advertising user data and
advertising personalization. On our verified custom checkout domain, GA4 shares
the parent-domain cookie with our website to link visits and purchases. On a
platform checkout host, GA4 cookies are limited to that host. You can
manage consent through our
website's consent controls.” When cookie checking is disabled, explain that the
libraries load without checking that cookie, Google receives analytics consent
only while advertising remains denied, Meta Pixel loads in full, and how consent
is obtained. The statement must describe the creator's retention, recipients and
consent-withdrawal arrangements.

## Fixed checkout currencies

A one-time product may publish one independent fixed price in each supported
currency: PLN, EUR or USD. Hosted product and cart pages accept `?currency=EUR`,
and public sales links accept the same parameter. The server resolves the price
from the selected currency and sends its integer amount and lowercase currency to
Stripe; the browser never supplies an amount. Checkout uses the configured price.
Without `priceId`, all checkout entry points use a lone active, non-imported
one-time price, or the unique price in the product's base currency when several
active prices exist. Otherwise send `priceId`, or `currency` when it identifies
one one-time price. Missing, inactive-only and imported-only prices are refused;
`products.price_cents` is not a checkout fallback. An intentionally free product
needs an active one-time price with `amountCents: 0`. A cart must resolve every
line in one currency.
Recurring prices remain on their existing path and are not converted.

## Direct sales-link checkout

Eligible public `/offer/<slug>` URLs send buyers straight to live Stripe Checkout.
The server renders the sales-link title, description, Open Graph metadata and tenant favicon,
then posts to `/api/public/sales-links/<slug>/checkout` with an optional `returnUrl` and replaces the page
with the returned URL. Any Stripe sessions the endpoint creates are live. It
rejects a `mode` field, including `mode: "test"` or `mode: "live"`, with a 400
validation error and does not read the staff test session. A noscript POST
button supports browsers without JavaScript.
The existing public-write limiter limits the POST per IP and tenant. GET requests
do not create sessions. `/link/<key>` redirects into the same flow. Cancellation
can return to an external tenant-configured HTTPS address through `cancelReturnUrl`
and an accepted `return` query parameter; see [Sales links](sales-links.md).

The redirect page shows a centred card with the tenant's resolved checkout display
name, HTTPS logo when configured, button colour as its accent and background colour
when set. It includes a CSS spinner and status text, follows the system light or
dark preference and uses system fonts without external font requests.

The crawler user agents listed by the edge (facebookexternalhit, Twitterbot,
LinkedInBot, Slackbot, Discordbot, WhatsApp, TelegramBot, Googlebot, redditbot and
Applebot) receive metadata without a script or form. Checkout POSTs from those
agents are refused as well. This also applies to `?checkout=together` and
`status=success|cancelled` URLs: the hosted edge forwards crawlers before the
browser fallback rewrites, and the Kubernetes edge forwards every request.

The direct handoff requires configured live payments before it creates any
checkout record or calls Stripe. Before its first provider operation it records a snapshot marked
for live mode, and attaches the session before returning its URL. Stripe receives one line per product and the
tenant language. It requires a billing address and terms acceptance from every
direct checkout buyer and offers optional tax ID collection. An eligible
URL coupon (`?code=`) that leaves an amount to pay and does not require the
buyer's email is applied as a Stripe promotion code. This is the legacy path for
whole-order fixed coupons and percentage coupons. An eligible coupon that
covers the whole amount or needs the buyer's email uses the Together checkout
page instead.
A fixed coupon can optionally use `scope.mode: "per_unit"`; the other value is
`"whole_order"`, and an omitted mode retains the legacy whole-order behavior.
Per-unit mode is available only for one-time purchases. It applies the fixed
amount separately to every eligible product unit, caps each unit at its gross
price including tax, multiplies by quantity, and excludes ineligible products
and delivery. A restricted per-unit coupon can therefore be previewed and used
in a mixed cart; restricted whole-order and percentage coupons still require
all cart products to be eligible. The cart and hosted checkout preview compute
this amount from the actual selected products and quantities in English or
Polish, before adding delivery.

For a per-unit checkout attempt, Together keeps the original provider unit
prices and quantities and creates one Stripe coupon with the computed aggregate
`amount_off`, `duration: once`, `max_redemptions: 1`, a one-hour `redeem_by`,
the local code as its name (up to 40 characters), and tenant/coupon metadata.
The Checkout Session receives one coupon discount row. Only an attempt that
leaves an amount to pay reaches the provider. Both provider requests carry an
idempotency key derived from the id of the recorded coupon checkout, and a
per-unit request without that id is refused before any provider call. A repeat
of the same request with identical parameters on the same Stripe account
returns the first provider coupon and session for as long as Stripe retains
the key. A new checkout submission creates a new record and new provider
objects. Without a stock hold the Checkout Session expires at the coupon's
redemption deadline; with a stock hold it expires at the earlier of the stock
expiry and that deadline, normally the 31-minute stock expiry. The legacy promotion-code
path and its cached provider identifiers are unchanged. Stripe coupon objects
are not deleted by Together; an expired or abandoned one remains in the
provider account. Per-unit coupons cannot be combined with a recurring interval
or another promotion code.

The Stripe promotion-code field stays disabled. Stripe accepts
only letters, digits and dashes in a promotion code, so its customer-facing code
is the local code with every other character removed (`SUMMER 20%` becomes
`SUMMER20`, `SUMMER-20` stays unchanged). A code with no letters or digits, or one
whose mapped value is already an active Stripe promotion code in the account,
gets a Stripe-generated code. The Stripe coupon name shows at most the first 40
characters of the code. Local codes are stored and validated unchanged. See
[Sales links](sales-links.md) for the preview and limiter details.
Set a valid terms URL once in the Stripe account Dashboard (**Settings → Business
→ Public details → Terms of service**, in live mode and again in test mode);
Stripe requires this account-level setting even when Together overrides the
acceptance message with links to the tenant's terms and privacy policy. Without
it Stripe refuses to create the session. Together records accepted consent
against the exact URLs saved in session metadata. Missing tenant legal URLs show
an error page and prevent session creation. When Stripe refuses the handoff
because the Dashboard terms URL is missing, the buyer is sent to the Together page
of the same link (`?checkout=together&terms=page`, keeping the code, the
campaign fields and the return address), which asks for the terms itself; see
[Stripe accounts without a Dashboard terms URL](#stripe-accounts-without-a-dashboard-terms-url).
Other provider refusals return the handoff’s generic payment error without
provider diagnostics.

Webhook fulfillment uses the session customer details for email, name, billing
address and tax IDs. The billing name uses the non-blank business name if it fits
storage limits, otherwise the customer name if it fits. Together accepts `pl_nip`
or an `eu_vat` ID starting with `PL`, regardless of prefix casing. It strips one
leading `PL` prefix, whitespace and hyphens, then validates and stores the
digits-only NIP. A foreign tax ID is not stored and does not appear on the invoice.
A name or address field that exceeds storage limits is left empty if there is
no valid fallback; it does not discard a valid Polish NIP. An invalid or missing
country falls back to `PL` only with a valid Polish NIP. Without a NIP, billing
requires a valid country and at least one non-empty street address, city or
postcode after validation. Country and state alone do not count as an address.
Under the All-orders invoice scope, consumer invoices use the non-empty stored
name, country, postcode, city and street address, including
country-and-postcode-only billing; iFirma receives a placeholder for an empty
name, postcode or city, and a KSeF invoice uses the same placeholder for an
empty name. A NIP remains optional. The B2B-only scope
still skips orders without a NIP; orders with a NIP still require complete Polish
billing details. iFirma retains its domestic-address restriction. Live order
lines, grants and confirmation email continue through the existing fulfillment
flow. Staff can [complete billing details for eligible business orders](invoicing.md#complete-a-business-buyers-billing-details) without changing the checkout snapshot.

Purchase emails are dispatched immediately after the payment transaction commits.
The opportunistic dispatcher runs one bounded batch without delaying the webhook
response; on legacy Vercel deployments `waitUntil` keeps the function alive
until the dispatch loop finishes, while on Node/Kubernetes the server process
continues running. The `dispatch-email` cron (Vercel cron or Kubernetes
`CronJob`) runs every minute as a safety net behind immediate
post-commit dispatch: purchase emails must not wait if opportunistic dispatch
does not complete.

Staff test purchases use the Together checkout page at `/checkout/<productRef>`
or `/offer/<slug>?checkout=together` and its **Stripe test mode** switch.
These pages never hand off automatically. The switch uses the tenant's configured
test key and the existing server-side Stripe test session bound to the signed-in
account and tenant. Checkout rechecks tenant staff membership. An unreadable
stored test key or a live key in the test slot returns an error for an authorized
test checkout instead of switching to live credentials.
Cancelled staff test checkout returns to `?checkout=together`. Retry stays on the
Together page and requires a manual checkout action. The switch reflects the
staff test session; enable it again before starting another test purchase.

Staff test checkout stores a pending order for the signed-in staff account
before returning the Stripe URL. Fulfillment preserves the member and test
grants while suppressing purchase confirmation email and magic links. Test
purchases retain the TEST indicator, never unlock real access and remain
excluded from revenue. A return query alone does not enable the TEST indicator
for anonymous visitors.

A sales link with product purchase consent checkboxes keeps the Together page at
`?checkout=together`, because Stripe has no custom checkbox field. Its existing
billing and coupon flow remains available. Both tenant legal URLs are required
on this fallback page and its checkout endpoint too. Success and cancellation return to the
Together page and cannot restart the automatic redirect.

### Terms acceptance on the Together checkout page

When the workspace has both a terms URL and a privacy URL, a paid hosted
checkout (`/checkout/<productRef>` or `/offer/<slug>?checkout=together`)
normally leaves terms acceptance to Stripe. Anonymous buyers can enter an
optional email under **Contact** to prefill Stripe or leave it blank for
Stripe to collect. Prefill is not page consent and does not send
`termsAccepted`. Marketing choices and invoice details stay on the form;
the code and totals sit in the [order summary](shop.md#layout-of-the-together-checkout-page).
The session sets
`consent_collection.terms_of_service: 'required'`, the same
`custom_text.terms_of_service_acceptance` links as the direct handoff (in the
checkout language, falling back to the workspace default language), and
`customer_email` only when Together knows the email: typed on the page, required
by a coupon with a per-member limit, or the signed-in buyer's account email.
The session metadata carries `stripeTerms: 'true'` with the shown terms and
privacy URLs. Tax ID collection and the promotion-code field stay off: the page
keeps its own invoice data and coupon rows.

The page stores its consent capture before the session starts, with the
selected marketing consents, the attached consent definitions, the invoice data
and the request evidence. Regular checkout captures the selection first. For a
paid checkout, it records the payment mode immediately before its first
payment-provider method call: promotion setup for a paid whole-order or
percentage coupon checkout, or session creation after the stock hold otherwise.
A paid `per_unit` coupon checkout has no promotion setup, so its first
payment-provider method call is session creation; that call requests the
single-use provider coupon and then the session, both after the stock hold.
For a paid coupon checkout, the stock hold precedes session creation. If stock cannot be held after Stripe sets up
the promotion, the coupon keeps the provider coupon and promotion code IDs;
these count against a fresh payment source switch even without a session.
A shipped coupon checkout other than `per_unit` sets up the promotion inside
the stock hold and rechecks the delivery option afterwards; a refusal there
also keeps the provider coupon and promotion code IDs.
Direct sales-link checkout also records the mode before its first Stripe
operation. A refusal before the first Stripe operation
does not mark a pending provider snapshot. Free checkouts do not mark one.

The webhook refuses a paid session without
`consent.terms_of_service === 'accepted'` or without both URLs in its metadata,
exactly as it refuses such a direct checkout. On acceptance it stores a capture
`stripe:<session id>` that adds the accepted terms and the Stripe-shown URLs to the
page capture, records the terms consent against those URLs and the marketing
consents from the page, and takes the order billing from the page capture. A
consent job retried later reads that capture, so it needs nothing from the Stripe
event.

An order with nothing to pay (a zero price, or a coupon that covers a one-time
order without delivery) never reaches Stripe: it still needs the email and the
terms acceptance from the page. Before it records the order, the checkout stores
its synthetic completion event in `free_checkout_fulfilments`, keyed by the
workspace and the event id; if that write fails, the checkout answers with an
error and releases the hold. A failure that may pass (a server error, a thrown
error, or the same event still being processed) keeps the stock hold and the row
pending, and the buyer gets the normal success answer, unless erasure closed the
row during the attempt: then the answer is an error. The e-mail dispatch tick
and the node ticker redeliver due rows with the same event id, so the order is
recorded at most once. Retries wait 30 seconds, then double up to 5 minutes.
When the eighth attempt, about 22 minutes after the first, also fails, the row
is marked failed, the hold is released and the server logs
`[free-checkout] fulfilment failed for good`. A refusal keeps its own answer,
marks the row failed and releases the hold. When erasure closed the row during
an attempt that recorded no order, the hold is released too, whether the attempt
was refused or hit a failure that may pass. The write that marks the row failed
is tried up to three times; if none is acknowledged, the server logs
`[free-checkout] settlement failed` and reads the stored status. A row that is
already failed releases the hold. A row that is still pending keeps it and the
retry runs the fulfilment again, so an order can still be recorded for a refused
buyer when the cause of the refusal has gone by then. When the result of an
attempt cannot be written to the row, the server logs
`[free-checkout] settlement failed`, the buyer still gets the answer of the attempt, and the row
is due again when its 5-minute lease ends, so the attempts can then outlast the
36-minute stock hold. A row whose eighth attempt ended this way gets no ninth:
it becomes completed and keeps the hold when its payment event was already
recorded, and failed otherwise. The row keeps only the error code; the reason is
in the server log. Once the row is final, the buyer e-mail is removed from its
stored event. Member erasure marks the member's pending rows failed with
`member_erased` and removes the e-mail in the same transaction. The checkout
stores a row under the same tenant erasure lock, so a row is either closed by
the erasure or stored after it as a new purchase. Each attempt checks the row
under that lock inside the payment transaction. An attempt that takes the lock
first commits its order before the erasure, which then covers that order too. An
attempt that takes it after the erasure finds the row failed, records nothing,
logs `[free-checkout] fulfilment refused, intent closed` and releases the hold.

A failed row still keeps its hold until the hold expires in these cases:

- erasure closed the row while no attempt was in flight;
- erasure closed the row during an attempt that hit a failure that may pass, and
  writing the result of that attempt failed;
- erasure closed the row during a claimed attempt that was interrupted before its
  result was written, for example by an error while reading the workspace;
- the stored status could not be read when it was needed to decide about the hold;
- the release itself failed, or the server stopped before it.

A coupon without a per-member limit no longer needs an email before a
paid order. A workspace with only one legal URL, or none,
keeps the earlier behaviour: the page asks for the terms when one URL is set, and
a sales link still refuses to start without both. The cart checkout
(`/checkout/cart/pay`) keeps the terms and the email on its page. Both the cart
and standard single-product checkouts accept `?return=` for a shop address on an
allowed origin and retain it when Stripe sends the buyer back after cancellation.
See [Return and cancel addresses](shop-integration.md#return-and-cancel-addresses).

### Stripe accounts without a Dashboard terms URL

Stripe collects the terms only when the workspace's Stripe account has a terms
of service URL in **Settings → Business → Public details** of its Dashboard
(<https://dashboard.stripe.com/settings/public>), set separately in live mode and
in test mode. Stripe's reference for `consent_collection.terms_of_service` says
"There must be a valid terms of service URL set in your Dashboard settings", and
without it the session request fails with an `invalid_request_error` whose
message reads "You cannot collect consent to your terms of service unless a URL
is set in the Stripe Dashboard". The workspace owner sets that URL once, usually
to the same terms URL as in the workspace settings.

Until then no paid checkout is lost. The Stripe adapter recognises exactly this
refusal (an `invalid_request_error` on a session that asked for the terms, whose
message names the terms of service and the Dashboard or the public details, or
whose parameter is `consent_collection[terms_of_service]`) and returns
`integration_not_configured` with `details.paymentRefusal:
'stripe_terms_url_missing'`; other failures are answered as described below.
The stock reserved for the attempt is released like after any failed session
start, and the server logs a warning naming the workspace. The Together page
then switches to its own terms mode for this buyer: it shows the terms checkbox
and, when the email is unknown, the email field, keeps the chosen delivery,
locker, invoice data, discount code and personalisation, and shows one line
asking the buyer to accept the terms there. The next request carries
`termsOnPage: true`, which makes the server take the page-terms path for that
attempt: no `consent_collection`, no `stripeTerms` metadata, and a refusal
without `termsAccepted: true`, as for a workspace with one legal URL. The webhook
fulfils such a session from the page capture. A direct sales-link handoff refused
for the same reason redirects to the Together page with `terms=page`, so that page
starts in its terms mode. Together does not remember the refusal between buyers:
each new buyer first tries the Stripe terms, so setting the Dashboard URL takes
effect at once.

Buyer-facing checkout routes (the workspace checkout session and the direct
sales-link checkout) answer every other failure that the payment adapter returns
from a Stripe session start or coupon promotion with `integration_unavailable`,
the fixed message "The payment could not be started; try again later" and
`details.paymentRefusal: 'checkout_payment_unavailable'`. The provider reason of
such a failure goes only to the server log, with the workspace id, credentials
redacted and control characters replaced by spaces; the logged text is not
otherwise anonymised. An exception thrown on the way (for example while the
payment configuration is read) is not covered: it ends in the generic `internal`
answer (500) and the server's standard error telemetry, without that log line.
Staff and machine routes keep the provider reason in their answers.

Parcel-locker delivery keeps Stripe's shipping address collection: Stripe does
not document whether `shipping_options` works without
`shipping_address_collection`, so the buyer of a locker delivery still enters an
address in Stripe. Together collects the mobile number before handoff for all
InPost rates, including courier.

## Shipping in Stripe Checkout

A checkout with a shipped product that reaches Stripe passes the delivery fee as
exactly one shipping option instead of a line item. See the [Together checkout
page](shop.md#layout-of-the-together-checkout-page) for how delivery is priced or
refused when the products are free or fully discounted.
`shipping_options[0].shipping_rate_data`
is `{ type: 'fixed_amount', fixed_amount: { amount, currency }, display_name,
tax_behavior: 'inclusive' }`, with `delivery_estimate` in business days when the
option has one. The session also sets `shipping_address_collection.allowed_countries`
to the allowed shipping countries (`PL`) and `phone_number_collection.enabled`.
Stripe still collects a phone for one release so rolled-back code can fulfil
existing sessions. Other carriers continue to use the phone collected by
Stripe. Stripe coupons discount line items, never shipping rates.

The webhook reads the address from `collected_information.shipping_details`,
falling back to the top-level `shipping_details` of events in API versions
from `2022-08-01` to before `2025-03-31.basil` and to `shipping` of events in
versions before `2022-08-01`. For the order, it prefers the canonical InPost
phone from the checkout snapshot. Without a snapshot phone, it uses
`customer_details.phone`, falling back to the phone of that delivery hash. It
reads the fee from `shipping_cost.amount_total`, falling back to
`total_details.amount_shipping` (versions before `2022-08-01` carry only a
`shipping_rate` id). It rejects a session whose fee differs from the
snapshot's shipping line or whose address is missing or outside the allowed
countries. When the event carries no fee under any of these keys, it accepts
the session only if `amount_total` plus `total_details.amount_discount` equals
the sum of every snapshot line, the shipping line included; a session without
`amount_total` is rejected. See [Webhook API version](#webhook-api-version). A session whose coupon covered every product line but which charged
the delivery fee is recorded even when the coupon redemption claim loses a race
at the redemption limit: the order keeps the coupon and Stripe's discount, no
redemption row is written, so the coupon is over-redeemed by one shipped order,
and the webhook logs `reason=coupon_over_redeemed`. Staff see the order on the
Studio Orders page; nothing is refunded automatically. See [Shop](shop.md) for
the delivery options and the stored order data.

## Webhook API version

A webhook endpoint registered with an `api_version` receives events rendered
in that version; an endpoint registered without one receives events in the
account's default API version at the time the event was created, and a retry
delivers the same payload. The `api_version` of an endpoint cannot be changed
after it is created. Registration in the payment configuration pins every
endpoint it creates from this release on to the API version of the installed
Stripe library. An endpoint registered before that has no `api_version` and
keeps following the account default version, which on an older account can be
years old. The webhook therefore still reads every known location of the fields
it uses (delivery address, phone, shipping fee, invoice subscription and payment
references, subscription period end) instead of trusting one version.

To check an account, open Stripe Dashboard → Developers (Workbench) → Webhooks, select the
Together endpoint (`/api/webhooks/stripe/<tenantId>`, `?mode=test` for the test
slot) and read its API version. The account default version is shown in
Workbench → Overview.

Re-running the webhook registration of the payment configuration (saving the
restricted key again in Studio → Integrations → Payments, or the same call through
a shop management key) deletes every endpoint of that tenant and slot and the
endpoint at the same URL, creates a new endpoint with a new signing secret and
stores that secret. Stripe stops retrying an event when its endpoint has been
deleted at the time of the retry, and the new endpoint does not receive events
created before it existed. A paid event that is still failing and retrying
(Stripe retries a live event for up to three days) is therefore lost to
automatic retries by a re-registration. Do not re-register while a paid event
is still retrying; let the fixed handler record it first. An event lost this way
can still be resent from the Dashboard (**Resend**, up to 15 days after the
event) or with `stripe events resend <event_id> --webhook-endpoint=<endpoint_id>`
(with `--live` for a live-mode event; up to 30 days).

## Order campaign attribution

Checkout captures `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`,
`utm_term`, `fbclid` and `gclid` from sales-link and product-checkout URLs,
including campaign queries preserved by `/link/<key>` redirects. Both the direct
checkout handoff and the Together checkout form carry these values. Fields are
trimmed, limited to 200 characters, and dropped individually if they contain
unsupported characters. UTM values allow ASCII letters, digits, spaces and
`._~:/+=@-`; click IDs allow ASCII letters, digits and `._-`.

The server records the capture time. Valid fields and that timestamp are stored
in the checkout snapshot and the order, including test orders. Stripe Checkout
Session metadata also receives them; one-time payments copy them to
PaymentIntent metadata. Fulfillment reads the snapshot first and falls back to
Session metadata. Existing orders without attribution remain unchanged.

Studio order details show the captured fields under **Source**. The orders list
shows `utm_source / utm_medium` and filters by a workspace's distinct sources or
**None**. The CLI supports `orders list --source <utm_source|none>` and includes
`attribution` in JSON responses. Use `--source none --source-exact` to match the
literal campaign source `none` in lists and exports; without `--source-exact`,
`--source none` selects orders without attribution. API clients use
`source=none&sourceMatch=exact` for the literal value. CSV and JSON exports include seven additional
fields named after the captured URL parameters, with empty values when absent.

The orders list and its exports also filter by invoice record (`invoice=with|without`)
and by recorded billing data (`billing=requested|company|private|none`;
requested means any recorded billing data, company means data with a NIP, and private means
data without one), and sort by
`sortBy=createdAt|amountCents` with `sortDirection=asc|desc` (default: newest first).
The CLI flags are `--invoice`, `--billing`, `--invoice-requested`, `--sort-by` and `--sort-direction`. On rollback to a
server that predates these flags, session-authenticated routes ignore the new parameters.
Shop-key routes validate the query strictly and reject the unknown parameters; omit
these flags when using a shop key against the older server.

Click IDs are advertising identifiers stored with the order. Member erasure
clears attribution from that member's orders and their linked checkout snapshots.
Creators should disclose campaign
capture and storage in their privacy policies. The success page sets Meta's
`_fbc` only after the configured consent rule passes, as described above. GA4's
purchase event does not send UTM fields; GA4 uses its shared `_ga` session for
attribution.

## Invoice requested at checkout

The hosted checkout sends `invoiceRequested: true` when the buyer opens
**I need an invoice**, and `false` otherwise. API checkouts can send the same
flag. If the flag is omitted, a request with `billing` counts as yes and one
without it is unknown. Sending `false` with `billing` returns a `validation`
error.

Stripe-hosted direct sales-link checkouts record yes when the buyer supplies a
valid Polish NIP in Stripe Checkout, even if another billing field exceeds storage
limits, and unknown otherwise. Billing without a NIP on a direct checkout is not
proof of an invoice request. Orders from before
recording began stay unknown until the
[checkout billing repair](invoicing.md#repair-older-checkout-billing) backfills
them by the same rule; it sets no only when it is given the instant recording
began, and then only for orders without billing, or with a billing stub it
clears, that have the stored shape of the platform's own checkout form and were
created before that instant. API checkouts from that period store the same shape
and also become no, although the live rule leaves an API checkout without the
flag and without billing unknown. Orders that did not record a choice and lack
that shape, such as staff-created orders and orders without a checkout session,
get yes when they carry a NIP, or an address and did not come from a direct
checkout, and otherwise stay unknown. A paid or failed renewal inherits the value from the latest order of
the same Stripe subscription. The choice does not control invoice issuance.

Order lists, details and JSON exports, including the shop-key API, carry
`invoiceRequested` (`true`, `false` or `null`). Filter lists and exports with
`invoiceRequested=yes|no|unknown` or the CLI flag `--invoice-requested`.
Studio offers an optional **Invoice requested** column (hidden by default and
shown as a caption under the invoice state while hidden), an **Invoice
requested** order view, and the choice beside the invoice status on the order
page.

On rollback, older session-authenticated routes ignore the filter and older
shop-key routes reject it; omit the flag when using a shop key against an
older server. Orders written by the previous release keep the new column empty
(unknown).

## Checkout appearance

Owners can configure **Integrations → Payments → Checkout appearance**. Available
overrides are display name, logo URL, icon URL, background colour, button colour,
font and corners (`pill`, `rounded`, `rectangular`). Colours must be `#RRGGBB` and
image URLs must use HTTPS. The font selector contains Stripe's supported font
families and defaults to `default`.

Empty fields fall back to the tenant branding in Settings: name, logo, accent
colour for the button and favicon for the icon. Every sales-link, single-product
and subscription Checkout Session receives the resolved `branding_settings` in
both live and test mode, including permission probes and connection tests.
If neither overrides nor tenant branding supply a value,
Together omits the appearance settings and Stripe uses its account appearance.

The Stripe SDK is pinned to **19.0.0**, using API **2025-09-30.clover**, which
natively supports `branding_settings`. Both promotion-code creation paths use
`promotion: { type: 'coupon', coupon: <id> }`. Clover exposes a discount's
coupon through `source`; Together reads the Checkout Session's aggregate
`total_details.amount_discount` and its own coupon metadata, so it does not
need to inspect discount sources. Subscription checkout explicitly selects
`subscription_data.billing_mode.type = 'classic'` to preserve existing billing
behavior instead of adopting Clover's new flexible default. Subscription and
invoice webhook handling continues to use item billing periods and invoice
subscription references.

For `invoice.paid`, Clover payment correlation comes from `payments.data`, which
is not included by default. `invoice.payment_failed` uses any references already
included in the signed event, without a payment lookup, so a lookup failure cannot
block the subscription's past-due transition or the member's payment-failed notice.
For a paid invoice matched to a local subscription or order, when that list is
missing or empty, Together
retrieves the invoice with `expand: ['payments']` using the tenant's restricted
key for the webhook's live or test slot. The key needs read
access to Invoices. The original event supplies the invoice amounts and currency.
Payment-reference lookup alone preserves its signed billing period. The
embedded line list counts as complete only when it carries `has_more: false`.
Whether Together decides from the embedded list or from the complete list it
reads, it extends the period only from a line it identifies as a non-proration
subscription line: a line whose parent is a subscription item that is not a
proration or, for a line without a parent, a line of type `subscription` that is
not a proration. Known prorations, invoice items and other typed lines never
extend it. When the embedded list holds no such line and is either not known to
be complete or holds a line with neither a parent nor a type (both missing)
that is not marked as a proration (`proration` not true), Together also reads the complete paginated invoice line list, after the
ownership check, before deciding whether the payment renews the subscription.
A renewal line on a later page supplies the paid period; a
complete list containing only prorations, unrelated items or no lines does not
extend the subscription period or its access grant. The invoice's own
`period_end` is used only together with a non-proration subscription line.
A read list with no non-proration subscription line that holds a line with
neither a parent nor a type and not marked as a proration is not decided either way: the event stays
unconsumed for retry with the invoice-lookup-failure rejection.
A line lookup failure leaves the event unconsumed for retry and records the
invoice-lookup-failure rejection that staff see, rather than treating an
incomplete list as a non-renewal. An invoice event whose object does not match
the expected shape but names a subscription this workspace holds in the
event's payment mode also stays unconsumed for retry and records its own
invoice-parse-failure rejection. One that names no subscription or a
subscription no workspace holds is acknowledged without changes, and so is one
whose own mode differs from the endpoint's or that names a subscription this
workspace stores in the other payment mode.

A paid non-renewing invoice records a paid recurring order without extending
access. If the same invoice previously failed, its existing failed order becomes
paid with the settlement time and only the successful payment references;
failed-attempt payment references are removed and no second order is created.
In the same update the order takes what an immediately paid invoice would have
recorded: the amount and currency of the paid invoice, the order lines for that
amount, the billing snapshot and invoice request of the subscription's latest
other order, and, for a renewal, the forever coupon and its discount.
Its creation time is not changed: it stays the time of the earliest recorded
failure of that invoice, because the first failure event creates the order and
later failure events of the same invoice leave it as it is. That failure time is
stored in the `created_at` column of the invoice's row in `orders`, taken from
the application clock when the first failure event inserts the row. The order
change log also gets a row in `order_changes` at that insert, whose `changed_at`
is the database time of the insert, but it has no change kind and no rows for
orders created before the log existed; Together never reads the failure time
from it, so when that row is absent the order's `created_at` is still the
failure time. The latest order of a subscription is its most recently created
order, so settling an older failed invoice never makes it the latest order, and
refunds, access revocation and the billing snapshot copied to the next order
keep following the newer order. Order IDs are random, so creation times alone
order the orders of one subscription: when an order of a subscription is
recorded, its creation time is moved to one millisecond after the latest
existing order of that subscription if it would not otherwise be later, under a
lock held per subscription until the recording transaction ends. Every path
that records an order goes through that step: the checkout completion with and
without a coupon, the renewal with and without a forever coupon, the failed
invoice and the paid non-renewing invoice, as well as simulated purchases,
enrollments and test checkouts, because the database records every order in one
of two ways and both apply it.
A paid sale is dated by its payment time (`paid_at`), falling back to the
creation time for an order paid before payment times were recorded. The
uninvoiced consumer sales summary, the invoice sale date, the revenue total and
the order count of the 30-day sales summary, the paid-without-grant
reconciliation and the coupon statistics all use that sale time, so a payment
made in a later month than the failure is reported once, in the month of
payment. The date column of the general orders CSV export and the date on the
rows of the paid-without-grant reconciliation show the creation time, not the
sale time. A report exported before sale times were used can differ from the same
period computed now.
A past-due subscription becomes active only when no other failed invoice for
that subscription still requires past-due status. Paying a proration therefore
does not clear an independent unpaid renewal. Neither recovery nor redelivery
changes the paid period or the grant window. A failed renewal invoice that is
paid later settles its failed order the same way and extends the period once.

Stripe may deliver `invoice.paid` and `invoice.payment_failed` for one invoice
in either order. A payment failure for an invoice whose order is already paid,
partially refunded or refunded is acknowledged without changes: no status
change, no order and no payment-failed notice. All invoice events of one
workspace are applied under one transaction-scoped payment settlement lock, so
two failed invoices of one subscription paid at the same time each see the
other's settlement and the subscription ends active.

Payment-intent or charge IDs are stored on renewal orders so later refunds and
disputes can find them. A subscription Checkout Session carries no payment
intent in Clover, so for a paid subscription checkout Together retrieves the
session's first invoice the same way and stores its paid payment's references on
the first order. The first `invoice.paid`, matched to that order by invoice ID,
adds any payment-intent or charge ID the order still lacks and never replaces one
it holds, so a refund or dispute of the first payment finds the order in either
delivery order. Lookup failures fail webhook processing for retry instead
of acknowledging an event without its payment references. Existing pre-Clover
top-level payment references remain supported for older events, and every
Checkout Session delivery address location is read for the same reason (see
[Webhook API version](#webhook-api-version)). Signature
verification and the signed mode check happen before any lookup.

## Inline payment form

Hosted Stripe Checkout is the default. The inline payment form (Stripe's Payment
Element and Express Checkout Element) is available only in local development and
automated tests with `STRIPE_ELEMENTS_ENABLED=true`. Environment validation
refuses it everywhere else: `NODE_ENV` must not be `production` and `APP_ENV`
must be unset, empty or `development`. A workspace opts in by saving a publishable key
next to the restricted key in **Integrations → Payments**; saving it creates and
cancels one SetupIntent to prove that both keys belong to the same account and
mode, so the restricted key also needs write access to SetupIntents. Without a
publishable key, or for orders that need shipping, checkout uses the hosted page.

The buyer fills in the form and submits it once; only then does the server
create a custom-mode Checkout Session and the page load Stripe.js. Each page
holds one purchase attempt. A request for the inline form names the attempt; a
request for the hosted page names it only after the page has received an inline
session for it (for example when the inline form then failed to start). Every
checkout request of the web app, for a single product, a sales link or a cart,
names the mode the page shows (`expectedMode`). A server of a release before
this one, whose request schemas do not have that field, refuses a cart request
that names it, because its cart request schema refuses unknown fields. It
refuses before it opens any payment session, and the buyer sees "Please check
the details you entered and try again." in the page's language. Such a server
accepts the single-product and sales-link request, as this release does, but
ignores the field. While old and new servers overlap during a rollout, or after
a rollback while a browser still holds the new page, cart buyers can be refused
until a new server answers or the page is reloaded with the old version; nothing
is charged. The server touches no attempt storage for a request that names no
attempt. The attempt id is chosen by the page: a caller in the same workspace who
knows it can replace or retire that attempt, which exposes no secret, no session
URL and nothing in another workspace.

Per attempt the server stores a generation and at most one provider session:
when it was claimed, its payment mode, a key version (the id and last update
time of the stored restricted key, never the key) and, once stored, the session
id. A request claims the next generation and releases the held session first: a
recorded session is expired, and then, recorded or not, the open sessions tagged
with the attempt are listed and those of older generations expired. The listing
finds a session the server stopped before storing, and one that an overtaken
request created after a newer claim had already listed and then failed to
expire. Every session bound to an
attempt, inline or hosted, carries the attempt id and generation in its metadata
and expires at the provider at most 60 minutes after its claim. A request
returns its session only after storing it under its own generation; a request
overtaken by a newer claim tries to expire what it created and is refused.
Guaranteed: a request overtaken before its record succeeds never stores or
returns its session. One overtaken after its record succeeded can still return
it, but the newer claim expired that session before creating its own, so the
returned session is closed and cannot be paid. A newer request creates nothing
until the held session and every listed older session are expired. Best effort: the overtaken request's own expiry, and the
listing, which sees only the sessions the provider lists; a session either of
them misses stays open, unreturned, until a later claim or retire of the attempt
lists it or until it expires. A hosted
request naming an attempt binds to it whether or not the deployment flag is on,
so a page that went inline keeps working through a rollback. A retire and the
close before a free order keep the claim time, mode and key version of the
closed session without its id, so the next claim releases the attempt as for an
unrecorded session and lists it again, which expires a session that an
overtaken request created after the close.

Invariant: for one attempt, after any request has returned a session, at most
one returned session is open at the provider, for every interleaving of inline
and hosted requests and retires. This covers sessions returned to a buyer, not
every session open at the provider, and not charges:

- Sessions open at the provider: when the server stops before storing a
  session, when a creation request fails without a known outcome although the
  provider created the session, or when a request is overtaken before its
  provider session exists and then cannot expire that session, the session stays
  open next to the newer one until the next claim or retire of the attempt
  expires it, or until its own expiry at most 60 minutes after its claim. No
  caller receives its URL or client secret.
- Sessions returned to a buyer: the invariant above.
- Completed charges: paying needs a session's URL or client secret, so only a
  returned session can be paid. A held session that was already paid cannot be
  expired, so the next request for its attempt is refused as in progress until
  75 minutes after its claim; after that a request for the attempt starts a new
  purchase.

Every claim and retire raises the generation
before it releases anything, so an older request can no longer store its
session, and the held session is expired before anything newer is created. A
sweep expires only sessions of generations older than the sweeping request's own
claim (a session without a readable generation counts as older), so a late sweep
never expires a newer request's session. The deterministic interleaving tests in
`core/server/usecases/checkout.test.ts` cover inline and hosted requests in
sequence, a newer request overtaking one during creation, a newer claim before
an older sweep finishes, a late sweep, a lost record, a retire during creation,
an overtaken request whose record succeeded, a sweep window taken from the
replaced claim, and an overtaken request that creates its session after the
newer claim's listing, or minutes after a retire or free-order close, and cannot
expire it, followed by a later request or retire.

A request naming an attempt passes the checks of every checkout in this order.
A paid order without a coupon code runs the payment readiness check: without a
restricted key and webhook signing secret for the mode that the server can
read, it is refused with "Stripe is not configured for this tenant" and nothing
is claimed. A paid order with a coupon code first validates the coupon, then
runs the same readiness check, and reaches the coupon's provider step only after
it. A free order, with a zero total or a coupon that makes it free, runs no
readiness check: it closes the attempt and completes without a provider
session. A paid request that passes these checks and whose attempt still cannot
be bound is refused before anything is claimed: with a request to reload the
page when the workspace uses an organization payment account or the server
cannot use the workspace key for an attempt, and as a validation error saying
that the inline checkout is not configured when the server has no attempt
storage.

The release uses only a credential for the stored mode whose key version
matches the stored one. When that key was removed, cannot be decrypted or was
replaced, by another account's key or by saving the same key again (which
changes its last update time and so its version), or the workspace now checks
out in the other mode without such a key, the session stays held and the
attempt is refused as in progress. 75 minutes after the claim (the 60-minute
lifetime plus 15 minutes of clock margin) every session of that claim has
expired at the provider, so the held session is dropped without a provider call
and the attempt continues. Any other failure to expire also refuses the request;
a session that is already expired counts as released, and one session that
cannot be expired fails the whole sweep. A free order (a zero total or a free
coupon) closes the attempt first and is refused when the held session cannot be
released. A failure after the stock reservation and before a provider session
exists, including a failed claim, releases the reservation. Once a session
exists, a failure (a response without the session's URL or client secret, or a
failed record, snapshot link or coupon link) releases the reservation only after
the provider confirmed that the session is closed, where an already expired
session counts as closed; otherwise the reservation stays until its own expiry,
at least five minutes after the session's. The provider adapter returns every
session the provider created, with or without its URL or client secret, so this
check runs in the checkout itself, and a direct sales link checkout follows the
same rule. Not covered: a creation request that fails or times out without a
known outcome leaves the server without a session ID, so it releases the
reservation. A session the provider created anyway reaches no caller, so it
cannot be paid; it stays open until its own expiry, or for a session bound to an
attempt until the next claim or retire lists it.

Each response with an inline session carries its generation. When the buyer
changes the order, the page asks `POST /api/public/checkout/inline-retire` to
expire the session of that generation and, like a claim, the listed older ones;
a retire that names an older generation
changes nothing, so a late retire never expires a newer session. The route
refuses every request while the deployment flag is off.

Repeating an identical request that names an attempt does not return the
earlier provider session: the provider idempotency key covers only retries
inside one request, because each request carries fresh checkout and consent
record ids. A repeated request for that attempt replaces the earlier session
instead. An ordinary hosted request that names no attempt creates a separate
session and does not expire its predecessor. A session bound to an attempt whose
request never returned it (the server stopped after creating it, or the request
was overtaken and could not expire it) never reaches the buyer and expires after
at most 60 minutes unless a later request or retire expires it first.
While a payment is confirming, the order summary, the form and the test-mode
switch are locked, and only one confirmation can run per page.

If Stripe.js or the Elements form cannot start, the page retires the inline
session, says so, and the pay button asks for a hosted Checkout Session; the
limits of this fallback are described below.
The form follows the light or dark theme of the page, including the wallet
buttons. For staff test mode the test flag stays set while inline sessions are
replaced, and the return page clears it once the server confirms the test
payment as paid. The content security policy for this form is described in
[Security](security.md#account-and-delivery-boundaries). Only the server
middleware lists the Stripe origins, only on checkout form documents and only
when the validated deployment flag is on. Static hosting headers and the default
policies in the generated edge routes list none. The edge applies its default
only to a response without a policy, so a server document keeps the server's
policy, including the Stripe origins, when it passes through the edge.

When a policy blocks Stripe.js, its loader rejects, the page retires the held
inline session and offers hosted checkout. The next pay action creates a hosted
session after the earlier one is closed; if that session cannot be closed or
checked, the action ends in an error. A Stripe.js request that neither loads nor
fails takes the same fallback when its 20-second timer runs. This is a product
loading budget, not a Stripe deadline or a payment timeout. A throttled background
tab or a sleeping computer can delay the timer. A loader result that settles
before the timer runs is still used, even after 20 seconds of wall-clock time;
once the timer has run, later results are ignored. Keeping a form that has
successfully loaded avoids an unnecessary fallback. No payment is confirmed by
the loader. The existing unavailable-form sentence and pay action are used in
both languages; the action starts hosted checkout, not another payment
confirmation. Settling the loader once or unmounting it clears the timer. A
result delivered after the timer's fallback cannot mount Elements, undo that
fallback or change a newer attempt's state. The script request itself is not
cancelled. The page keeps its unavailable state and uses hosted checkout for
later submissions; inline loading can try again only after a reload or a fresh
page mount, which can reuse the library if it has since loaded.

### Buyer-facing inline errors

`InlineStripePayment` forwards the message of an error result from
`checkout.confirm()` to the page's error alert through `onError`, on both the
single-product/sales-link page and the cart page. For a wallet confirmation the
same sentence is also passed to `event.paymentFailed({ message })`. These are
all the places where this component forwards provider text; neither loader
rejections nor `useCheckoutElements()` initialization errors display their
provider message. They retire the inline attempt and use the product's hosted
fallback sentence. A thrown confirmation error uses the product's
`inlineFailure` sentence, as does a form that cannot confirm.

Decision: keep messages returned by this Checkout-specific confirmation API.
Stripe's [custom checkout guide](https://docs.stripe.com/checkout/custom/quickstart#handle-errors)
says: "Show that error message to your customer so they can try again."
The installed Stripe.js types model these as buyer errors (`code: null` or
`code: 'paymentFailed'`), not the general API error union. Do not apply a
`card_error` type filter to this API: its result has no such `type` field.
Stripe's [general API error reference](https://docs.stripe.com/api/errors#errors-message)
limits its broader promise: "For card errors, these messages can be shown to
your users." That is not permission to display arbitrary API, invalid-request,
authentication or integration diagnostics; thrown failures here keep the
product sentence instead.

Stripe's [initialization reference](https://docs.stripe.com/js/initializing#init_stripe_js-options-locale)
says: "Setting the locale here will localize error strings for all Stripe.js
methods." This loader leaves the locale at Stripe's documented default,
`auto`, which follows the browser, not necessarily the page's selected language.
Stripe owns its Elements field messages too. Product loading, fallback, mismatch
and exception messages continue to come from the English or Polish dictionary;
no provider diagnostic is added to those dictionaries.

An installation that never enables the flag sees these changes:

- no Stripe origins are added to any document policy, and Stripe.js is never
  requested;
- migration 0207 adds the `checkout_inline_attempts` table. With the flag off,
  a buyer page names an attempt only after it received an inline session while
  the flag was on (a rollback or a flag switched off), and any other caller of
  the public checkout route can add an attempt id by hand. Such a hosted request
  creates or updates one row for that attempt, and its session is bound to the
  attempt and expires at the earlier of its usual expiry and 60 minutes after its
  claim;
- `POST /api/public/checkout/inline-retire` exists and refuses every request,
  and saving a publishable key is refused;
- checkout requests accept the optional fields `inline`, `expectedMode`,
  `inlinePublishableKey` and `inlineAttemptId`; a buyer or staff page that never
  went inline sends only `expectedMode`, and a request whose expected mode no
  longer matches the workspace's mode is refused;
- the return page reads the confirmed mode and purchase kind from the status
  response and confirms free orders by their `free_` reference;
- the status route clears the test-mode cookie once a test session is paid;
- expiring a session that the provider refuses to expire now reads it back and
  counts an already expired session as expired;
- after a checkout step fails once the provider created a session, the stock
  reservation is released only when the provider confirmed that session closed;
  otherwise it stays until its own expiry, at least five minutes after the
  session's;
- saving or removing a restricted key also removes the stored publishable key
  of that slot, and a publishable key is never written on its own;
- a direct sales link checkout whose provider returns no hosted URL is refused,
  and the created session is expired before its stock reservation is released.

No owner approval of the [listed Stripe origins](security.md#account-and-delivery-boundaries)
for any deployment is recorded. Enabling the form on any deployment requires a
separate change that links the owner's recorded approval and accepts the residual
base-domain session-cookie risk described in `app/CLAUDE.md`. Staging and preview
refuse the flag just like production, regardless of hosting or edge policies.

To try it locally, serve checkout documents directly from the development server
and set both `PAYMENT_PROVIDER=stripe` and `STRIPE_ELEMENTS_ENABLED=true`; the
default `fake` provider cannot verify the key pair. Save the workspace's sandbox
`rk_test_` restricted key (with the SetupIntents permission) together with its `pk_test_` publishable key in the
**Test mode** card, sign in as an owner, enable **Stripe test mode** on a
digital product checkout and pay with a Stripe test card. Wallets, BLIK,
Przelewy24, 3-D Secure challenges and redirect-based methods have not been
verified against the real provider.

## Stripe webhook ownership

Checkout Sessions propagate `tenantId` to subscription metadata and, for one-time
payments, PaymentIntent metadata. Signature-verified webhook metadata explicitly
naming a different tenant is acknowledged with HTTP 200 and `processed: false`,
even if an object ID matches a local record. This includes tenantId metadata at
any depth of the event object, such as expanded customers, subscriptions, payment
intents and invoice subscription details.
Metadata-free events whose customer, subscription, invoice, payment or order ID
resolves to another tenant's stored records are foreign too, because shared and
BYO Stripe accounts routinely deliver other tenants' objects without metadata.
Each foreign event emits one warning log (`reason=foreign tenant`) and stops
before any Stripe API lookup or fulfillment. When the metadata explicitly names
this tenant but such an ID resolves to another tenant's stored records, the event
is an ownership conflict (for example one subscription adopted into two tenants):
it is also acknowledged with HTTP 200 and `processed: false`, but logs an error
(`reason=ownership conflict`) and stops before any Stripe API lookup or
fulfillment.
Signature verification failures still fail the request. Simulated events with
mismatched tenant metadata still return a validation error.

Because an ownership conflict is acknowledged with HTTP 200, Stripe does not
retry it, and the renewal or access change it carried is not applied until
someone recovers it:

1. Set a log-drain alert on
   `[stripe-webhook] ignored tenant=<id> event=<id> reason=ownership conflict`.
2. Find which other tenant holds the conflicting local record. Search by the
   Stripe IDs of the logged event: `provider_customer_owners.customer_id`
   (provider `stripe`), `member_subscriptions.provider_subscription_id`,
   `orders.provider_object_ids` and `members.external_customer_ids ->> 'stripe'`.
   `provider_customer_owners` holds one owning tenant per Stripe customer and
   the member it was written for (`member_id`). Only Stripe subscription
   adoption writes it, both when it adopts a subscription and when it
   reconciles one already adopted; it fills a missing `member_id` of its own
   tenant's row and never replaces another member's. The webhook ownership
   check reads it first, and so do adoption and the adoption listing. A
   workspace that stores a subscription keeps receiving its events, and can
   reconcile it, even when another workspace holds the customer row. Its rows
   go away with their tenant, and member erasure deletes the tenant's rows
   written for the erased member or holding that member's Stripe customer
   identifier; that customer is then unowned.
3. Remove or re-assign the wrong record so the Stripe ID belongs to one tenant
   only. For a customer recorded in `provider_customer_owners`, that means
   updating or deleting its row by hand; no route does it.
4. Resend the logged event from the Stripe Dashboard to the endpoint for the
   mode's current source: the organization endpoint while the workspace inherits
   that mode, or the workspace's own endpoint otherwise. Confirm the effect in
   the app by checking the renewal order, the subscription period and the
   member's access. A resend before step 3 is ignored again.

Uncorrelated invoices and subscriptions without evidence of foreign ownership are
acknowledged with HTTP 200 and `processed: false`. Invoice events without a local subscription
or order skip the Stripe lookup. This applies both to older objects without
metadata and objects with matching tenant metadata: Stripe can deliver invoice or
subscription events before `checkout.session.completed`, and abandoned or failed
initial subscriptions may never create a local record. Unrelated objects in a
BYO or shared Stripe account are ignored under the same policy. Ignored events do
not mark fulfillment complete; a later delivery can process after checkout has
created the subscription. Checkout completion remains responsible for the initial
order and enrollment.

## Organization Stripe configuration

An organization owner can configure one Stripe endpoint per organization and
mode through `org stripe configure` or
`POST /api/organizations/:organizationId/stripe`. The restricted key is checked
for the selected mode and probed before registration, including a read-only
invoice-list check for `invoice_read`. Missing invoice-read access returns the
same `validation` error and `stripe_permissions_missing` reason as other missing
permissions. The workspace permission probe includes the same Invoices (read)
row and requires it to be `ok`.
The destination uses the
origin of `APP_BASE_URL`, not a workspace host:
`/api/webhooks/stripe-organization/:organizationId`, with `?mode=test` for test.
Registration uses the workspace flow's event list and pinned API version.
It does not remove workspace endpoints. Stripe endpoints are recognized by
organization id and mode, excluding endpoints marked with a workspace id.
Restoring an installation in place from its own database does not create a
second installation. A database copied to run as a second installation
shares its organization ids with the source and contains the source
installation's organization Stripe keys and endpoint records. Before
starting such a copy, delete the organization Stripe rows from its database:
the rows of `organization_stripe_endpoints` and the `stripe.restrictedKey`
and `stripe.testRestrictedKey` rows of `organization_secrets`. Do not use the
API or the CLI to remove the configuration copied from the source
installation. Configure organization Stripe in the copy only with a Stripe
account or sandbox that no other installation uses. Never configure the same
organization id in two installations against the same Stripe account and
mode. After the rows are deleted, a mode that a workspace of the copy
inherits cannot be configured there: configuration needs the stored endpoint
while a workspace inherits the mode, and a key that passes the permission
probe is refused with `conflict` and `provider_account_mismatch`. Checkout
and the public payment configuration report that mode as not configured.

The organization key is encrypted in `organization_secrets` under
`stripe.restrictedKey` or `stripe.testRestrictedKey`. The endpoint id and
API version are stored in `organization_stripe_endpoints`, alongside the
encrypted signing secret. A rotation keeps the previous encrypted secret only
when same-account continuity was proven, with an expiry 24 hours after the new
configuration timestamp. Without that proof all four previous-secret fields are
cleared. There is one previous-secret slot: a second rotation within 24 hours
ends acceptance of the first generation. The audit records only the mode,
masked key preview and whether this is a rotation.

Each organization and mode is one slot with one transaction-scoped database
lock. Configuration, the reconciliation of a failed save, the orphan sweep and
removal each take that lock first, then, where they write, the organization
row lock, and each runs in one transaction on one connection. Each of these
transactions starts at the read committed isolation level whatever the database
or role default is, so every statement after the lock wait sees what the
previous holder of the lock committed. The wait for the
slot lock is bounded at 5 seconds. Configuration and removal that do
not obtain it in time return `conflict` with `configuration_changed`.

The permission probe and the same-account proof run before the transaction.
Inside it, configuration takes the slot lock, locks the organization and
rechecks ownership, suspension, the endpoint snapshot read before the
transaction and inheritance. Only after these checks pass does it register the
provider endpoint, and then it writes the key, the endpoint row and the
`stripe.credential_configured` audit row and answers the status of what it
wrote. A refused configuration therefore registers nothing. The organization
row lock is held during the registration call, as it is during a removal, so
other writes to that organization, including the other mode's configuration,
wait for that one provider call. A second configuration of the same slot waits
for the first and is then judged against its own snapshot: when its snapshot was
read before the first committed, it returns `conflict` with
`configuration_changed`; a configuration that reads its snapshot after the first
committed is not refused and can rotate the slot again.

If the save throws after the provider endpoint was registered, configuration
opens a new transaction, takes the slot lock, which waits for a transaction of
that slot whose commit is still outstanding, and reads the audit row with this
operation's id in this organization and the slot's current endpoint. The
configuration committed when that audit row exists and the current endpoint is
no longer the one it set out to replace (for a first configuration: an endpoint
exists). It then succeeds with the slot status read in that transaction, even
when a later operation has replaced it since. Otherwise the registered endpoint
is deleted through the guarded removal while the lock is held, and the request
fails with an internal error; a first configuration that a removal has already
undone is answered this way too. A failed deletion returns a fixed cleanup error and logs
`[organization-stripe] cleanup-incomplete`. If the lock is not obtained in time
or the database fails before the reconciliation decides, nothing is deleted;
configuration returns a fixed error and logs
`[organization-stripe] cleanup-state-unavailable`. Once its provider deletion has
started, a later failure of the reconciliation returns the same error and
marker, and the deletion's outcome may be unknown. After a confirmed commit the
answer comes from the confirmed write; no further database read can turn it
into an error.

After a configuration or a removal has committed, a sweep lists the account's
webhook endpoints with the key of that operation, outside any transaction. The
listing follows pages of 100 endpoints; when more pages remain after the 100th,
the listing fails as incomplete. Then, in one transaction, the sweep takes the
slot lock and reads the committed row. After a rotation it first deletes the
endpoint the rotation replaced, unless the committed row names that endpoint as
current. It then deletes, through the same guarded removal, each
listed endpoint that carries this organization id in its metadata, no
workspace id, and the mode's live or test flag, unless the committed row names
it as current or the provider reports it created less than 15 minutes ago.
Every provider deletion for a slot therefore runs on the connection that holds
its slot lock. When the slot lock is not obtained in time, the sweep is skipped
and deletes nothing; it writes no sweep marker, and it logs
`[organization-stripe] old-endpoint-cleanup-incomplete` when a replaced endpoint
was waiting to be deleted. An endpoint whose configuration can still commit exists only while that
configuration's transaction holds the slot lock, so the sweep never deletes
one; the 15-minute rule is a second guard. The sweep is best effort: a failed listing, read or
orphan deletion logs the fixed marker `[organization-stripe] sweep-incomplete` and
leaves the committed operation and its answer unchanged. A failed listing still
lets the locked step delete a replaced endpoint. An endpoint left by a
failed cleanup or a registration whose response was lost can stay until a
later sweep of that mode lists and deletes it. A sweep does not list endpoints
in a different Stripe account from the key it uses.

While a linked workspace inherits the mode, the submitted key must retrieve
the currently stored endpoint before rotation, and removal is refused. Definite
absence or an endpoint that does not match the organization and mode returns
`conflict` with `provider_account_mismatch`; other proof failures return
`integration_unavailable`. If the stored endpoint was deleted at the provider
or its account closed, the mode can be neither rotated nor removed until no
workspace inherits it. Switching an inheriting workspace back needs a usable
organization key of that mode; see
[Switching the payment source](#switching-the-payment-source). Without an
inheriting workspace, the same-account check is not required.

After commit, the locked sweep step attempts to remove the old endpoint with its
old key, or the replacement key when the old key is unavailable. Cleanup checks the
endpoint's organization and mode and refuses workspace endpoints. A missing
or unreadable old key does not prevent storing a replacement. If the first
attempt does not confirm deletion, the sweep can still delete the replaced
endpoint with the current key when it appears in the listing and meets the
grace rule. If the replaced endpoint is neither kept as current nor
confirmed deleted, configuration logs
`[organization-stripe] old-endpoint-cleanup-incomplete` once and leaves the
committed configuration and its answer unchanged. Without same-account proof,
an absence reported by a replacement key alone is not confirmation because
the endpoint may still exist in the other account.
Immediately before replacing the key, check the old endpoint's **Event
deliveries** tab in Stripe and record every event whose delivery there is
pending or failed; if the replacement does not follow at once, repeat the
check. The previous secret does not preserve the old endpoint, and Stripe
stops retrying events for a deleted endpoint, so a delivery that has not
succeeded when the replacement removes the old endpoint is not retried.
Immediately after a replacement with a key of the same Stripe account and
mode, list the events of the types the new endpoint is registered for (its
`enabled_events` in Stripe) that Stripe created in that account and mode
from four days before the last check until the end of the replacement.
Stripe retries a delivery automatically for up to three days, so no
automatic retry of an older event was still due at that check; Stripe's
event list goes back 30 days. For every recorded and every listed event,
confirm that the application reflects it: not only a payment, but also a
refund, a dispute or a subscription change. For each event that the
application does not reflect, resend from its originating Stripe account and
mode to a registered endpoint there that is eligible for the workspace. For
the replacement organization endpoint, use
`stripe events resend <event_id> --webhook-endpoint=<endpoint_id>` (with
`--live` for a live-mode event), which works up to 30 days after the event
was created, and confirm that the delivery succeeded. Resend the events of
one order or subscription in order: its checkout session events first, then
the others in the order in which Stripe created them, each only after the
one before it is reflected
or closed as described below. If a delivery failed, remove the cause when
that is appropriate and resend the event within the same 30 days; an event
answered `404 Not found` because its workspace is inactive is resent only
if that workspace becomes active again within those 30 days. `<endpoint_id>`
is the id in Stripe of the endpoint that the replacement registered for this
installation's `/api/webhooks/stripe-organization/:organizationId` address
(with `?mode=test` for test), not the id of the old endpoint; this
application's API and CLI do not return endpoint ids.
An event may be left out only when it belongs to no workspace that is linked
to this organization. An event of a
workspace that inherited this mode's payment group when Stripe created the
event but has since switched back is not left out: resend it to that
workspace's own endpoint on the same Stripe account instead. An event with a
workspace id in the metadata of its object or of any object nested in it
belongs to that workspace; an event without one, such as a dispute, belongs
to a workspace that stores its subscription, invoice, payment intent, charge
or checkout session in this mode. A customer id alone does not establish
ownership. A payment taken by another system on
the same Stripe account may be left out when neither applies to it. When it
is unclear whether an event that the application does not reflect may be
left out, resend it: an event that resolves to no linked workspace
receives `200` with `processed: false` and writes nothing for a workspace;
an event that resolves to a linked workspace is handled as that
workspace's event, and a refusal of it can leave a record and notify staff.
A successful delivery confirms receipt, not that the event was applied: an
invoice, refund, dispute or subscription event delivered before the event
that creates its order or subscription can also receive `200` with
`processed: false` without being applied. Close an unapplied event only after
confirming that it is permanently inapplicable under the [webhook ownership](#stripe-webhook-ownership)
and fulfillment rules. An ownership conflict or a missing prerequisite remains
outstanding; resolve it and resend. A successful delivery alone is not
sufficient. Keep the id of every other unapplied event, including one that
could not be delivered within its 30 days and one that was not resent because
an event before it is outstanding, for manual reconciliation. Do not count it
as applied. If Stripe canceled a subscription but the application did not
record the outcome, check the subscription and order in the originating
account and mode. Resend the event that triggered the cancellation if an
eligible endpoint is available, then verify the order, subscription and access
in the app. If redelivery cannot reconcile them, keep the event outstanding
for manual reconciliation; do not cancel the subscription again.
Once the key is replaced with one from another Stripe account, this guide
gives no way to deliver an event of the previous account to the
organization's endpoint; an event of a workspace that has switched back can
still be resent to that workspace's own endpoint as described above. Replace
the key with one from another account only when no further event of the
previous account needs to reach the organization's endpoint: make the check
above immediately before the replacement, then list in the previous account
the events of the types the old endpoint is registered for that Stripe
created in that mode since four days before that check, and replace the key
only when every recorded and every listed event that the rule above does not
leave out is reflected or closed as described above.

`GET /api/organizations/:organizationId/stripe` is readable by organization
owners and admins and returns masked status for both modes. Only owners may
call `DELETE /api/organizations/:organizationId/stripe/:mode`. Removal takes
the slot lock, locks the organization, refuses while any linked workspace inherits the selected
mode, removes the endpoint at the provider, then deletes that mode's stored
rows and writes `secret.deleted`. Removal holds the organization's row lock
while calling the provider, so other writes to that organization wait for those
calls. An already empty mode succeeds without an audit row. A definite provider `404` / `resource_missing` invalid-request answer
counts as already removed, so removal can be retried after a local transaction
failure; permission and network failures do not count as absence. After the
removal commits, the sweep above runs with the removed key when it decrypts as
a key of that mode. It deletes the aged endpoints of this organization and mode
that its listing found and that the committed row then read does not name as
current; another configuration may already have committed by then. No removal
intent is stored, and
readiness does not check provider-side endpoint existence.
Generic organization secret deletion refuses a Stripe key while its mode has an
endpoint row and directs the caller to this dedicated removal. Key-only slots
keep their earlier deletion behavior. The other mode and every workspace's own
credentials remain unchanged. Suspended organizations keep reads but refuse
both writes. All three routes require a session, never a key.

The organization webhook verifies the raw body with the current signing secret,
or the retained previous secret strictly before its expiry, unless a later
rotation has already replaced or cleared that slot. Live and test use
separate key and endpoint slots. A signed event must match the slot's mode.
Every workspace id found in signed metadata must name the same workspace.
The workspace must be linked to this organization. Whether its event is then
applied follows the same
[payment source rules as the workspace endpoint](#webhook-delivery-during-a-switch),
including grace after switching back. For a checkout session, signed metadata
must include this workspace id; without it the event is foreign before owner
lookup. For non-checkout events without workspace metadata, a stored subscription
takes precedence over customer ownership, as on the workspace route. The organization route selects
linked candidates before source admission; it looks for other stored references
only when no linked workspace stores the subscription. Selection does not filter
candidates by their payment source. Zero or multiple stored owners, or unlinked
or conflicting metadata, receive `200` with `processed: false` and write nothing
for a workspace. For multiple stored owners the route logs
`[organization-stripe-webhook] owner-conflict` once. A single linked workspace
whose payment source does not admit this route also receives `200` with
`processed: false`; on this route, a refusal is recorded only for the previous
source after a valid return to the workspace. If the workspace never returned
from the organization source, the organization route writes nothing. A failure
to record an eligible refusal is a server error, so Stripe retries. Source
refusal precedes the workspace status check. If source admission succeeds but
the workspace itself is inactive, the route returns the fixed `404 Not found`
without claiming or recording the event.

An event resolved to an active workspace passes through the existing fulfillment, ownership,
mode, duplicate and refusal-recording rules. Invoice enrichment uses the
organization's explicit key, never a workspace key. Pre-signature slot and
signature failures share one fixed public answer, including a stored slot row
that exists but cannot be parsed, which also logs
`[organization-stripe-webhook] slot-unreadable`. A database failure while
loading the slot or a rejected verification promise reaches the server's error
seam as an internal error, as on the workspace webhook route.
Configuration and removal do not treat an unparsable slot as empty; they fail.
Resolved refusals use a fixed response message per code, including in the
route's response telemetry. A failed source-refusal write returns a server
error so Stripe retries. A failed ordinary refusal, resolution or test-receipt
write after fulfillment is logged and does not change the answer. Signature and ownership inspection
performs no provider lookup. Confirming full refund coverage may read the provider's
refund list after signature verification, but only for an active workspace and
after the endpoint passes locked payment-source admission. The organization route records a test last-event
timestamp only on the resolved active workspace. Suspension of an
organization does not stop delivery. None of the commands in this section writes
a workspace source row.

A rollback target must contain the organization webhook route to preserve
organization webhook fulfillment. For example, `d07834db` contains that route
and is an ancestor of the main release line; it is an example, not a claim about
the currently deployed signed release. Check the code of the actual target,
not its age or release label.
The rollback test parses the organization secret and audit rows produced by
configuration and removal with literal copies of the schemas from a release
before the organization webhook route, including its workspace secret key enum
and the organization key subset it extracts from that enum. It also checks that
configuration did not create workspace payment credentials for the workspace
in the inheritance fixture. A target without the route leaves the additive
endpoint table unused, reports an inherited mode as not configured and cannot
fulfill organization webhooks. Coordinate any rollback before enabling
inherited payments.

Keep the additive table when rolling back the binary. The older release's
`/api/health` reports `schemaFingerprintMatch: false` against the new schema.
The hourly production health workflow fails its health check and sends an SMS
if the alert gate sees a new failing state, not on every run. Expect the
mismatch while the older release runs.

## Workspaces linked to an organization

A workspace linked to an organization takes the payment configuration of a mode
from the organization only while a configuration source row names the
organization for that mode's group (`payments_live` or `payments_test`); see
`org workspace sources` in the [CLI reference](cli.md). Only the payment source
switch below creates or deletes such a row. Without one every payment answer is
the workspace's own, exactly as for an unlinked workspace.

The server readers below first look up which source is in force for the
workspace and mode. That lookup reads the source row, joined to the workspace's
linked organization, and, for the organization source, the organization's key
and the mode's endpoint envelope; it never reads the workspace's own secrets.

- Checkout: public product and cart checkout, sales-link checkout, direct sales
  links and staff test checkout.
- The public payment configuration.
- The creator onboarding step, the setup checklist and the operator readiness
  answer.
- The Stripe mode of the masked secrets list, which Studio → Integrations and
  the shop management secrets view show.

**Workspace source** (no row): each reader applies its own rule to the
workspace's stored rows, as before, and the payment fields of the setup
checklist, the operator readiness answer and the masked list come from the one
list of rows that answer loaded. A payable checkout, with or without a coupon,
returns `Stripe is not configured for this tenant` before any call to the payment
provider if the restricted key or webhook signing secret for the checkout mode
is missing or cannot be read, or if the key belongs to the other mode. A one-time
order without delivery that charges nothing completes without configured payments.
See [Shipping in Stripe Checkout](#shipping-in-stripe-checkout) for free products
with delivery and [Direct sales-link checkout](#direct-sales-link-checkout) for
the direct handoff.

**Organization source**: the payment provider uses the organization's key for
that mode. `webhookReady` is true only when the key decrypts with a recognized
prefix for the requested mode and the current endpoint row for that organization
and mode passes its schema and decrypts. `keyPresent` describes stored row
presence, not usability. Checkout and the public payment configuration report
an inherited mode as not configured if either credential is missing or unreadable,
or if the key is for the wrong mode. They do not fall back to the workspace's
own key and signing secret. The onboarding step and the setup checklist read the
live group only: they use the same checks when the live group is inherited,
and they keep answering from the workspace's own live rows when only the test
group is inherited. Operator readiness counts each mode independently; an
unready inherited slot does not prevent readiness through the other slot. The
masked list answers a key
mode, not a configured flag: while the live group is inherited, its Stripe mode
is the mode of the organization's key. Local simulated payments mark the
onboarding step done only for the workspace source. A suspended organization
changes nothing in these answers.

The public checkout route looks the source up once the request's selection is
resolved and the mode is known, because the mode depends on a verified staff
test session. A checkout without a sales link resolves the signed-in buyer
first; a sales-link checkout checks only for a staff test session before the
lookup. An inherited mode that is not ready is then refused with
`Stripe is not configured for this tenant`, free orders and coupon checkouts
included. The refusal comes before every checkout record (the consent capture,
the staff test member that the route ensures, the checkout snapshot, a stock
hold and a coupon checkout session) and before any call to the payment
provider. What comes before it is unchanged and the same for every workspace:
request accounting (rate limits) and, for a parcel-locker selection, the
pickup-point lookup. For a checkout without a sales link the identity resolution
of a signed-in buyer, which can ensure that user's member row or refresh a
member's e-mail address, also comes before it; on a sales-link checkout that
resolution runs only after the source check has passed, and only when the
buyer's e-mail is needed for the provider's terms collection. An invalid selection or
a product out of stock is answered first, with its own error. A direct sales
link checks its link, products and legal settings first and refuses at its
readiness check, before any checkout record or provider call.
`startCheckoutSession` also refuses an unready inherited mode at its own start.

The changed payment answers gain no field: none of them carries the source, the
organization's key, its preview or an organization identifier. There is no
explicit source field, but staff and keys that can read the masked list can
still infer inheritance by comparing its Stripe mode with the stored key
previews.

Events delivered to `/api/webhooks/stripe/<tenantId>` are verified with the
workspace's own signing secret, including during inheritance. Each endpoint
checks whether it may apply the event for the mode before looking up invoice
payments at Stripe. An admitted invoice delivered to the workspace endpoint
uses the workspace's own restricted key for that lookup; an invoice delivered
to the organization endpoint uses the organization's key. The stored key and
signing secret for an endpoint must belong to the same Stripe account.

Known limitations of an inherited mode:

- The Studio Stripe card's configured chip, its webhook hint and whether its
  connection-test button is enabled, `stripe test-mode status` in the CLI and
  the shop manifest plan read the workspace's own stored rows. They describe
  the stored workspace credentials, not the configuration in force. The card's
  mode and its warning that the live slot holds a test key follow the masked
  list's Stripe mode, which for an inherited live group is the mode of the
  organization's key.
- The connection test, the permission check and Studio coupon promotions use
  the key in force, which for an inherited group is the organization's key.
  The connection test and permission check need no earlier payment of the
  workspace to reach the organization's account.
- Refunds and subscription cancellations (in webhook payment adjustments and in
  member removal) also use the key in force, and a subscription the provider
  does not know counts as already cancelled. For an existing payment or
  subscription, that key can belong to another Stripe account than the one
  that holds the object. Old-account objects are not migrated. The switch
  below compares the current keys' access to the workspace endpoint; it does
  not establish which account holds older payment objects.
- Subscription adoption looks subscriptions up with the workspace's own key
  and does not depend on earlier payments of the workspace. Listing and
  claiming are refused while the live mode is inherited, before the provider call and again
  after it (see below).
- Workspace registration's stale-list cleanup skips organization-tagged endpoints.
  Direct workspace endpoint deletion still sends one delete request and is not
  covered by the organization flow's ownership check.
- The source is read on each call, so a source that changes while a checkout
  is being started is not coordinated with that checkout.

## Switching the payment source

An organization owner with a verified e-mail address switches one payment mode
of a linked workspace with
`org workspace source set <workspace> --org <slug> --group <group> --source
<organization|workspace>` or
`POST /api/organizations/:organizationId/workspaces/:tenantId/sources` with the
strict body `{ "group": "payments_live" | "payments_test" | "shipping_carrier",
"source": "organization" | "workspace" }`. The capability is
`organization:config-source:write`, held by organization owners with a verified
e-mail address only. The route
needs the owner's own session; a key, an impersonated view and a suspended
organization are refused. A workspace that is not linked to that organization
is answered `not_found`; its link is checked first, in the same database
snapshot, so none of its credential rows is read.

A direct owner of the workspace switches a mode back with `tenant config-source
set --group <group> --source workspace` or `POST /api/tenant/config-sources`
with the strict body `{ "group": "payments_live" | "payments_test" |
"shipping_carrier", "source": "workspace" }`. The capability is
`tenant:config-source:write`. It needs the owner's own session with a verified
e-mail address and an owner grant made in the workspace itself; an owner role
derived from the organization, an admin, a key and an impersonated view are
refused, and the direct grant is checked again inside the transaction. This way
back stays open while the organization is suspended. The workspace side cannot
choose the organization.

Both answer `{ "changed": true }` when they insert or delete the source row and
`{ "changed": false }` when the requested source was already in force; a repeated
request writes nothing. Both routes accept `payments_live`, `payments_test`, and
`shipping_carrier` ([Organization connection](shop.md#organization-connection))
and refuse every other group with `validation`; `invoicing` and
`email_transport` switch through their own routes
([invoicing.md](invoicing.md#switching-the-invoicing-source),
[deliverability.md](deliverability.md#organization-e-mail-source)). No body carries a key, an id of the
payment provider or a workspace id other than the one in the path or the
session.

`GET /api/tenant/config-sources` (and `tenant config-source list`) answers
`{ "organization": { "slug", "name" } | null, "payments": [...] }` with one entry
per mode: `group`, `source`, `workspaceConfigured` (the workspace's own key
decrypts as a key of that mode and its own signing secret decrypts) and
`effectiveConfigured` (for the organization source, the organization's key and
endpoint pass the readiness rule above; for the workspace source, the same value
as `workspaceConfigured`). It needs `tenant:secret:read` (owners and admins) and
a session. It reads both modes in one database snapshot and calls no provider.
It carries no key, preview, endpoint id, member or other workspace. The
existing organization-side listing `GET
/api/organizations/:organizationId/workspaces/:tenantId/sources` (`org workspace
sources`) also shows the source of each group.

### Why a switch has preconditions

An event of a payment object is delivered to the endpoints of the Stripe account
that owns the object, and refunds and cancellations of that object need a key of
that account. To avoid leaving a payment object on an account the workspace no
longer uses, a fresh switch requires no recorded payment object of that mode
and no recent checkout awaiting a session. The alternative is to prove that
both configurations use the same account. Starting checkout markers and source
switches serialize for the same workspace and mode; checkouts started by an
older release still need to finish or expire before the first switch.

**To the organization** needs the organization's key of that mode to decrypt as
a key of that mode and its current endpoint row to parse and decrypt (the rule
of the payment source reader). Otherwise the answer is `conflict` with
`organization_payments_unconfigured`. Then one of:

- **Fresh workspace**: the workspace holds no own credential of that mode at
  all (no key, signing secret or endpoint id row) and no payment object of that
  mode. References that the count does not assign to a mode block both modes.
  A checkout snapshot with a provider session counts for its mode, or for both
  modes if its mode is unknown. A snapshot carrying only the local session id of
  a free order or of a simulated purchase does not count.
  Counted: Stripe orders and Stripe subscriptions of that mode in any status,
  prices with a provider price id, coupons with a provider coupon or promotion
  code, coupon checkout sessions with a provider session, claimed provider
  customers, members with a stored Stripe customer id, snapshots with a
  provider session, processed payment events of that mode (test events are
  stored with a `test:` prefix), consent captures of a provider checkout session,
  and for the live mode every recorded payment-event refusal (including resolved
  rows and source refusals originally seen in test mode) and adopted-subscription
  member events. This deliberately conservative refusal count is not split by mode.
  Any of them answers `conflict` with `provider_objects_present`. A paid
  coupon checkout declined for stock or for its delivery option after promotion
  setup retains its coupon and promotion code IDs, which count even if no
  checkout session was created.
  Local simulated history does not count: simulated orders and subscriptions,
  processed events whose id carries the simulator's
  `sim_evt_` prefix or whose object is the checkout session of a simulated order
  of the workspace, and coupon checkout sessions whose session id carries the
  simulator's `simulated_` prefix or is the checkout session of a simulated
  order of the workspace.
  If no provider object blocks the switch, the switch counts recent checkouts
  that recorded this payment mode before calling Stripe but have not yet
  recorded a session. The window is 60 minutes from snapshot creation,
  including its boundary. Marked snapshots newer than the switch's reference
  time also count. A session-less snapshot with no mode does not count. The
  switch answers `conflict` with `checkout_in_progress` and can be retried later.
- **Same account**: when the workspace holds any own credential row for the
  mode, the organization's key and the workspace's own key must both retrieve
  the workspace's stored webhook endpoint of that mode, and the endpoint each
  key retrieves must carry this workspace's id in its metadata, no organization
  id and the requested mode's live or test flag, be `enabled`, have as its
  address this workspace's webhook address for that mode (built on the server
  the way `stripe configure` builds the address it registers) and list every
  event type the platform registers among its enabled events. An endpoint that
  lists only the all-events wildcard is not accepted. The endpoint fields are
  `status` (`enabled` or `disabled`), `url` and `enabled_events` of the
  [webhook endpoint object](https://docs.stripe.com/api/webhook_endpoints/object).
  A definite failure of any of these answers `conflict` with
  `provider_account_mismatch`. A workspace whose own key does not decrypt as a
  key of that mode, or that has no readable endpoint id, cannot be proven and is
  answered `conflict` with `workspace_payments_unconfigured`. The workspace's own
  rows are neither changed nor deleted.

Before either a fresh or proven switch to the organization, its own key must
retrieve its stored endpoint at Stripe: it must be enabled, belong to that
organization and mode, point to this deployment's organization webhook URL, and
subscribe to every required event. A definite inaccessibility or an endpoint
that fails these conditions is `organization_payments_unconfigured`. An unavailable
read (including a malformed response or provider failure) is `integration_unavailable`.
The provider call is outside the transaction; neither refusal changes a source or audit row.

**Back to the workspace** needs no same-account proof when the same fresh-switch
check finds no provider objects of that mode and no recent session-less checkout.
This also permits returning to an unconfigured workspace. With provider objects,
it needs the workspace's own key and signing secret to decrypt, a readable
endpoint id, a usable organization key of that mode and the same-account proof
above. If needed, first run `stripe configure` on that account; it stays allowed
while the workspace inherits. Provider objects take precedence over a pending
checkout in refusal answers: proof is required when both exist; waiting for a
checkout applies when the pending checkout is the only blocker.

An unreachable provider, a provider error other than the classified missing
endpoint, or a malformed successful response to the proof yields
`integration_unavailable`. A well-formed response that fails a proof condition,
or a classified missing endpoint, yields `provider_account_mismatch`. A failure
that escapes the proof adapter reaches the server's error seam as an internal
error. None of these answers writes a source or an audit row.

### Protocol

Every provider call of the proof happens before the transaction. The
transaction then starts at the read committed isolation level whatever the
database or role default is. It takes an exclusive advisory lock for the
workspace and mode first, with the same bounded wait as the slot lock. It then
reads the workspace's organization link and takes that organization's slot
lock for the mode (the same lock and 5-second bounded wait as the organization Stripe configuration; a lock not obtained in time
answers `conflict` with `configuration_changed`), locks the organization row,
then the workspace row (the order link and unlink use), and checks that the link
is still the one read, the organization owner's role and the suspension (on the
organization side) or the direct owner grant (on the workspace side). When the
requested source is already in force it answers `{ "changed": false }` before
comparing the source or credentials against the snapshot. Otherwise it compares
the source in force with the source the request's snapshot showed, and the
stored encrypted envelopes of the organization key, the organization endpoint,
the workspace key, the workspace signing secret and the workspace endpoint id
with those the decision was made on; any difference
answers `conflict` with `configuration_changed`. A request whose snapshot showed
the requested source in force made no proof and no readiness check, so it never
reaches the decision. A decision without a proof that finds an own credential of
the mode when switching to the organization answers `configuration_changed`.
An unproven switch in either direction checks for payment objects and recent
session-less snapshots inside this transaction. If the switch can proceed, it samples the
database clock under the lock. The logical switch time starts at that sample;
if it would not be later than the previous switch for this workspace and mode,
it is set to one millisecond after that switch. Both audit entries use the
logical time. Switching to the organization inserts a source row with that
time; switching back deletes the source row. The switch records
`config_source.changed` on the organization side (group, from, to, same-account
proof, and internal evidence of the stored credentials and workspace link) and
on the workspace side (reason `<group>:<from>-><to>`). A refused request writes
nothing.

Because of this order, a switch either commits before an organization key
rotation, a removal of the mode, an unlink or another switch of the same slot,
or waits for it and then sees what it committed. Linking and both unlink
operations run at read committed whatever the database or role default is, so
an unlink that waited for a switch sees the source row the switch wrote and is
refused. Every transaction that creates, replaces or deletes a workspace Stripe
credential row (the workspace's `stripe configure`, the shop management
configuration, the generic secret write and deletion, the row deletion of
`stripe test-mode remove` and the staging secret sanitizer) takes the workspace
row for share at explicit read committed before changing a credential. The
credential statements, provider calls and answers are the same; the credential
operations now wait for a switch that holds the workspace row.

### Subscription adoption

Listing and claiming subscriptions for adoption, in Studio and through
`/api/m2m/subscriptions/*` keys, are refused with `conflict` and the reason
`config_inherited` while the workspace's live mode is inherited, before any
provider call. The check is repeated after the provider call, before either its
answer or its error is returned. The claim runs at read committed. It takes the
workspace, subscription and customer advisory locks in that order, then writes
its changes, taking any product lock (such as when importing a price) before
the final workspace row lock. It takes that row for share and rechecks the live
source before committing. If it finds inheritance, it rolls back the whole
claim and returns `config_inherited`; no customer claim, subscription, price or
grant commits. Every other workspace adopts as before.

### What is not built

- No workspace-wide gate around checkout, coupons and adoption. Starting checkout
  markers, webhook application and switching use a lock scoped to one workspace
  and mode. Ordinary checkout provider calls do not hold that lock; purchase
  smoke retains its outer fixture lock across its provider call.
- No move of provider objects between different accounts. A workspace without
  provider objects can return without configuring the same account.
- No Studio switch screen. Source refusals use translated text in the existing
  Sales alert.
- Adoption cursors are not redacted; adoption is refused instead.
- A workspace configuration that uses the organization's own key is not refused.
- Telemetry cannot be switched; invoicing, e-mail transport and shipping have their own switches ([invoicing.md](invoicing.md#switching-the-invoicing-source), [deliverability.md](deliverability.md#organization-e-mail-source), [shop.md](shop.md#organization-connection)).

### Webhook delivery during a switch

1. Before enriching an event with Stripe, the app checks its source under a
   shared lock for the workspace and payment mode. No lock is held during the
   provider call.
2. The first fulfillment transaction checks the source again under that lock
   before applying the event or retrying pending checkout consent. Either check
   refuses fulfillment with `processed: false`, without applying the event or
   canceling in Stripe. A handled event whose previous workspace owner is
   unambiguous must have its source refusal committed before a success answer;
   failure to commit returns a server error so Stripe retries. A refusal at the
   first check creates no claim; a refusal at the second can release a claim
   already created. No test receipt is created for a source refusal.
3. If Stripe completes a cancellation, the app records it under the shared
   lock using the fulfillment transaction's source decision. The claim must
   still be live when locked for finalization; if it was lost or expired, the
   app rolls back and returns a retryable error. A replacement worker uses the
   same provider idempotency key.

Both checks use the current source rule. The current source's endpoint is
eligible. The workspace endpoint never fulfills while the mode inherits the
organization's configuration, even after a same-account switch. Only the
previous organization endpoint can have grace after a return to the workspace:
the latest switch must record same-account proof for that return, less than
one hour of database time must have passed, and the stored credential
fingerprint must still match. An unproven return grants no grace. The
organization endpoint always requires the current link to that organization;
the fingerprint includes the link revision, so relinking also ends grace.
On the organization route, before a new claim, outcome or receipt, the transaction
holds the workspace row for share and verifies the captured link. The workspace
route does not depend on the organization link. Detachment refuses new work, without
preventing release of an existing claim or settlement of a provider cancellation
that already succeeded.

Both endpoints claim the same event for a workspace (with a `test:` prefix in
test mode). The shared lock also applies to workspaces that have never
switched, and the fulfillment check adds one read of the switch audit per
delivery that reaches it. An eligible delivery can only affect the workspace's
own records. Its provider writes are the cancellation of a subscription for
that workspace's own order and, when a paid order is canceled because its
product sold out, the refund of that order's payment, which the refund worker
makes later with the current payment configuration. The same-account proof
shows only that the keys used at the time of the proof could both access the
workspace endpoint; it does not establish where older objects were created or
the origin of the stored signing secret. An empty workspace may return without
that proof, and later credential changes are not covered by it. Workspace staff can use the current payment configuration to cancel
such a subscription by removing a member, and owners and admins can refund
such an order. Only a workspace owner can set the workspace signing secret.

For an inactive source that should record a refusal, a handled event with one
confirmed workspace owner is stored in `payment_event_rejections` before a
success status, in either mode, with a fixed `conflict` reason and no payload or
provider diagnostic. On the organization route this applies only to the previous
source after a valid return to the workspace; if the workspace never returned
from the organization source, that route writes nothing. A checkout session
needs signed metadata naming this workspace; an absent tenant id is foreign.
A repeated refusal increments the same row's attempt count. Already processed
events, unsupported types, foreign events, unknown owners and ambiguous owners
create no row. Positive ownership requires signed metadata naming exactly this
workspace or at least one of its stored subscription, invoice, payment intent,
charge or checkout-session references in the delivery mode. In either case no
other workspace may own any reference. A customer id alone is insufficient on
either route; metadata-free own refunds and subscription events remain
recordable. A signed object naming another workspace is never recorded. A
failed refusal write returns 500; it is not silently acknowledged. These refusals
send no staff e-mail. Owners and admins see unresolved rows in the existing
Studio Sales alert and through `orders rejected-payments`; a proper copy that
processes or terminally consumes the same event resolves the row, including a
stale subscription update. A successful provider invoice lookup can separately
resolve a rejection with the fixed invoice-lookup-failure cause, even when later
fulfillment has no subscription or fails. The adapter must confirm that the
lookup actually completed: unknown or conflicting ownership skips the lookup
and leaves the rejection open. Lookup-only recovery never closes an inactive-source
or business rejection. A proper duplicate retries resolution after a failed
resolution write; an inactive duplicate cannot reopen it. Resolution failure is
logged and does not undo fulfillment. The list excludes rows with an existing
live order. Every refusal row, including resolved and test-mode rows,
conservatively counts as a provider object for live switching. After even a test
refusal, an operator returning live to the workspace must configure its own
enabled endpoint on the same account and pass the existing same-account proof;
resolving the row does not remove this requirement. Without that account access,
the unproven return remains blocked. There is no staff action to dismiss or
manually resolve a row whose event will never be processed. Keep it outstanding
for manual reconciliation. Compare the event in the provider dashboard and, if
this was the only copy, resend it to the active source address. The acknowledged
inactive delivery is not automatically retried by Stripe; a proper copy of the
same event is the repair path and closes the row when processed.

Operators can also find `[stripe-webhook] inherited-source` or
`[organization-stripe-webhook] inactive-source` log lines ending in
`event=<id> type=<type>` and use the resend guidance below. Event identifiers
are bounded to 128 characters and a single-line provider-safe alphabet;
invalid identifiers are logged as `invalid`. These markers can feed an existing
log-drain alert; no new alert job or panel is added.

Starting an ordinary checkout takes the shared workspace-and-mode lock in a short
transaction to create or mark its pending snapshot. The marker commits before
the provider resolves the effective key or creates the session, outside the
lock. A source switch takes the exclusive lock and rechecks recent pending
checkouts and provider objects. A lock timeout creates no provider session;
retry after checking whether the checkout or switch completed. For ordinary
checkout this fence also applies to workspaces that never switch. Purchase smoke is the exception: its outer transaction holds the
fixture lock across the provider call.

Switching does not replay a failed delivery. Check outstanding deliveries in
Stripe before switching. To recover a delivery after grace, resend it from the
originating Stripe account and mode to an eligible endpoint registered there,
then verify the order, subscription and access in the app. If Stripe canceled a
subscription without a local settlement, reconcile the provider status and
local records before closing the event. Keep deliveries that cannot be replayed
or reconciled automatically outstanding for manual reconciliation.

### Rollback

The switch uses the source value `organization` and the existing audit kinds.
A switch record without a credential digest does not grant webhook grace.
An older release lists every stored field of organization audit events,
including the credential fingerprint, a digest of encrypted values that
carries no key material.

A release that contains the organization webhook route but not this switch
keeps delivering the events of inheriting workspaces.
It is not equivalent, though:
it has no adoption refusal, so it re-opens subscription listing and adoption on
the organization's account for inheriting workspaces, and it has no way to
switch a workspace back. Before such a retreat switch the inheriting workspaces
back, or do not retreat.

A release without the organization webhook route
answers the organization webhook with `404`. The events of a fresh
inheriting workspace then stay undelivered until Stripe stops retrying (for up
to three days in live mode and three times over a few hours in a sandbox,
according to Stripe's [webhook documentation](https://docs.stripe.com/webhooks)).
Before such a retreat every inheriting workspace is switched back, which needs
its own configuration on the same account when provider objects exist, or the
retreat is not made. Check
the provider's delivery log and reconcile outstanding deliveries before the
retreat, as for a key replacement.

### Known limitations

- Switching back with provider objects needs both keys to reach the workspace's own endpoint. If that
  endpoint was deleted at the provider, the workspace runs `stripe configure`
  again on the same account first.
- The proof shows that both keys reach the same account now. It does not show
  where payment objects older than the workspace's current key were created.
- The same-account proof covers both keys' access to the workspace endpoint,
  not the origin of its separately stored signing secret: Stripe returns that
  secret only when creating the endpoint. A stored secret that is not the
  endpoint's can let a switch back succeed while the workspace webhook refuses
  the endpoint's signatures. This does not grant workspace-route fulfillment
  while the mode inherits.
- A change made at the provider to the endpoint between the proof and the
  commit (disabling it, changing its address or events, deleting it) is not
  seen; the transaction compares only the stored rows.
- Before enabling the first switch after deploying the release that introduces
  switching, let checkouts started by the previous release finish or expire.
- Fresh-switch eligibility counts provider objects referenced in the app's
  records.
- Deleting the workspace's own endpoint after a switch back stops the delivery
  of events for objects created while the workspace inherited, as for any
  workspace that removes its payment configuration.
- A snapshot with a provider session but no known mode blocks both modes, even
  if the session was created in only one mode. Processed events are split by
  the `test:` prefix. All payment-event refusal rows, including resolved and
  test-mode source refusals, and adopted-subscription events block live only.
- In human output, `stripe configure` and `stripe test-mode configure` add the
  line `saved; the organization's configuration stays in force` when
  `GET /api/tenant/config-sources` reports that the configured mode is inherited.
  Their JSON output is unchanged.

## Payments that could not be recorded

A signature-verified live `checkout.session.completed` or
`checkout.session.async_payment_succeeded` event whose session Stripe reports
as paid (`payment_status` `paid`) can still be refused with a non-2xx answer,
for example when its metadata no longer matches the checkout snapshot, or end
in a 500 when its processing throws. Stripe then retries the delivery for about
three days and gives up. So that a refusal does not go unnoticed, the webhook
route records it after the answer is decided, in `payment_event_rejections`
(migration 0172):

- One row per workspace and Stripe event: event type, checkout session id, the
  `AppError` code, a reason, first and last sighting and the attempt count.
  Every later refusal of the same event bumps the count. No payload, buyer
  e-mail or address is stored. The reason is the error message only when it is
  one of the constant refusal messages of the checkout webhook path; any other
  message, which can quote checkout metadata or stored data, is replaced by a
  fixed text for its code (`internal`: `Payment processing failed
  unexpectedly`).
- A thrown error is recorded as `internal` and then rethrown, so Stripe still
  gets the same 500.
- For this ordinary paid-checkout failure path, nothing is recorded for a
  request whose signature fails, for test-mode, foreign-tenant events or
  sessions whose status is not `paid`, for an
  in-progress conflict (another worker holds the event) or when a live order
  already exists for the session. When a concurrent delivery commits the order
  while the refusal is being recorded, the row is resolved right away.
- A later delivery of the same event resolves the row (`resolved_at`) only when
  it processed the payment or a live order exists for the session; a 2xx that
  ignored the event (ownership conflict, mode mismatch) leaves it open.
- Recording this ordinary outcome never changes the answer: a failed write is
  only logged, so the refusal still makes Stripe retry and an acceptance stays
  an acceptance. Source refusals are different: their durable write is required
  before a success answer, as described above.

For ordinary paid-checkout failures, the workspace staff recipients get one
e-mail per event (source refusals send none): the workspace support
address when one is set, otherwise every staff member once per address (outbox
id `payment-event-rejected:<tenantId>:<eventId>:<recipient key>`, where the key
is the first 16 hex characters of the SHA-256 of the trimmed, lower-cased
address, kept on conflict). Every refusal while the row is open and no live order exists queues
the alert again, so a queue that failed after the row was written is filled on
the next retry, and the outbox id fixed per address keeps it to one e-mail per
recipient whatever order the staff list comes back in; a staff member added
during Stripe's retries gets the alert on the next retry. It says the payment succeeded at Stripe but no order was recorded,
that Stripe retries for up to three days, not to refund or ask the buyer to pay
again before support has checked it, and the reason.

Owners and admins see the unresolved rows that still have no live order for
their checkout session in Studio → Sales under **Payments that could not be
recorded** for ordinary-only lists, or **Payment events that need attention**
when a source refusal is present (`GET /api/orders/rejected-payments`, capability
`order:reconcile`). Mixed lists label each hint by its row kind. The CLI reads
the same list with `together orders rejected-payments [--limit <n>]`, and `--json`
prints one envelope.

Each ordinary paid-checkout refusal that is to be recorded first logs one error
line with a stable marker that operators can search for or attach a log-drain
alert to:
`[payment-webhook-rejected] tenant=<id> event=<id> type=<type> reason=<code>`.
After the row is written, an outbox that refuses the staff e-mail logs
`... staff e-mail not queued ...`; the next delivery of the event queues it
again. The rejection record or its resolution commits before the staff
notification is attempted; a recipient lookup or outbox failure cannot roll
that record back. A thrown notification failure logs
`[stripe-webhook] could not notify staff tenant=<id> event=<id>` without the
error, not a record-failure marker. The test receipt is written separately.
A record, resolution or receipt failure is logged by both webhook endpoints as
`[stripe-webhook] could not record outcome tenant=<id> event=<id>` without the
error. An ordinary refusal still makes Stripe retry, and the retry records the row again.
After an acceptance Stripe does not retry automatically. A proper copy of the
same event is the repair path after a failed resolution and closes the row when
processed; the list above leaves out rows whose checkout session has a live
order.

Rollback: the e-mail is rendered when it is queued and stored as an
`m2m-transactional` outbox message with source app `payment-event-rejections`
that, unlike an API-submitted message, needs no workspace mail transport. An
older release already renders and lists that shape, so after a rollback a
queued alert is still sent and shown in the sends list. An older release ignores the `payment_event_rejections` table; keep the
table and migration 0172 when rolling back the binary. While the older release
runs, its `/api/health` reports `schemaFingerprintMatch: false` because the live
schema keeps the new table, so the hourly production health monitor fails and
sends one alert on that change; expect it and do not treat it as a new
incident.

## Stripe refund lookup warnings

When the `charge.refunded` handler cannot read a complete, valid refund list to
confirm a full live-mode external refund, it logs one warning that operators can
search for in the log drain. This covers credential resolution failures, failed
list requests, invalid or incomplete lists, and unexpected errors:
`[stripe-refund-lookup] tenant=<id> event=<id> charge=<id> errorClass=<class> errorCode=<code> message=<fixed message>`.

The warning carries the workspace ID and Stripe event and charge IDs; only
provider-shaped IDs are logged, and other values appear as `invalid`. It
includes an error class and code, but never raw provider messages. The warning
is diagnostic only: the refund decision does not depend on it.

## Test mode for staff

A tenant owner can configure an independent Stripe sandbox in Studio → Integrations → Payments → Test mode. Create a restricted key in the tenant's Stripe sandbox and enter the `rk_test_` key in this card. Grant the same checkout, subscription, invoice-read and webhook permissions shown for the live integration. The live card accepts only `rk_live_` keys; the test card accepts only `rk_test_` keys, including when credentials are saved through the API.

An installation whose live card already holds an `rk_test_` key predates the two slots. The live card now refuses it, the checkout page reports the tenant as not configured, and Studio marks the live card as holding a sandbox key. The live webhook endpoint also now discards every delivery from that sandbox account (a signed `livemode:false` event on the live slot), so renewals stop renewing and cancellations stop revoking until the key is moved. Paste that key into the **Test mode** card, then remove it from the live card and save an `rk_live_` key there. Orders already recorded through the sandbox key stay `mode=live`; the payment-mode filter will not separate them.

Configuration registers a separate webhook endpoint at `/api/webhooks/stripe/<tenantId>?mode=test`. The restricted key, webhook signing secret and webhook endpoint ID are written atomically for each Stripe slot. The card shows whether its signing secret is configured and the time of the last recorded receipt of a signature-verified test event accepted by an endpoint allowed to apply it. A receipt that fails to write is only logged, and the card keeps the earlier time. Removing test mode unregisters that endpoint and removes the sandbox credentials and status. Live credentials and existing purchases remain intact.

Sign in as an owner or admin on the tenant's own domain, open a public product checkout, and enable **Stripe test mode**. The switch starts off, appears only once the sandbox key is saved, and is hidden from members and anonymous visitors. The server binds an encrypted, one-hour flag to the staff account and tenant and checks staff membership again when checkout starts. The flag is cleared after checkout creation. Impersonation cannot enable test checkout, and a `mode` field in the checkout body cannot select test mode.

When the workspace serves Checkout on a host separate from Studio, the switch does not reach that host, because its cookie belongs only to the host where it was turned on. The staff session reaches it only where it is valid there: a session signed in on a platform host of a multi-tenant installation belongs to the platform's base domain and also reaches a Checkout host that is the workspace's platform subdomain, a session signed in on a verified custom domain stays on that domain, and a custom domain that serves Checkout without Studio or the member area receives no session at all. Where the staff session does reach the Checkout host, the switch turned on there decides the mode as on a shared host, and otherwise a valid test-purchase marker does. Use **Test purchase** in the product editor instead; the button appears, and a link can be created, only where the Checkout host differs from the Studio host: it opens the product's checkout on the Checkout host with a single-use link valid for 10 minutes. The checkout page exchanges the link once for a host-only, one-hour test-mode marker for that workspace, and the purchase then runs in test mode for the staff account that opened it, under the same rules as the switch. A used, expired or foreign link is refused with one answer and does not itself enable test mode; a marker already valid on that host or the staff switch still decides the mode. Where Studio and Checkout share a host, turning the switch off or creating a redirect test checkout session clears both the switch and any marker, so choosing live always runs live. Every hosted single-product and sales-link checkout names the mode the page shows; if the server resolves another mode, it refuses with `Checkout mode changed` and creates no session, and the page reads the mode again and tells the buyer. The token is stored only as a hash and travels in the link's fragment, never in a query string; see [Test purchases on a separate Checkout host](security.md#test-purchases-on-a-separate-checkout-host).

Select a paid one-time or recurring price. The coupon field and the free-purchase action are disabled while the switch is on, and the server refuses a coupon or a zero price before it creates anything. The purchase is assigned to the signed-in staff account. Complete Stripe Checkout with a [Stripe test card](https://docs.stripe.com/testing), for example `4242 4242 4242 4242`, a future expiry date and a three-digit CVC. The return page identifies the purchase as a test for staff of the same tenant only. This banner confirms the checkout mode; webhook delivery completes fulfilment.

Test orders, subscriptions and grants carry `mode=test`. Studio sales and member details identify them with **TEST** and provide a payment-mode filter. Test grants do not unlock member access or change an existing live grant. Test rows are excluded from revenue, sales counts, active-subscription counts, reconciliation and exports. Single-product staff test checkout records no consent capture and does not redeem coupons or send Together transactional or marketing-consent email to members; diagnostic messages go to the platform log. Sales-link staff test checkout preserves the member and test grants while suppressing purchase confirmation email and magic links. Test orders can be invoiced only through KSeF with a configured test slot (KSeF TEST); iFirma and tenants without that test slot refuse invoice issuance. Coupons and free purchases use the ordinary checkout flow.

A pre-existing unique index still constrains `product_grants` to one row per tenant, member and product regardless of mode. A staff test purchase of a product the staff account already holds live is a no-op: it records the test order (and subscription, if any) but skips the test grant, so the existing live grant is untouched. The reverse direction is handled the other way around because it involves real money: a live purchase, manual grant or subscription renewal for a member+product that a prior staff test purchase already granted reclaims the row from the stray test grant and writes the live one. The bulk member-grant importer does not: it still fails that one row as a conflict, so clear a stray test grant first if an import reports one. Testing a product the staff account does not already own live, in either mode, is unaffected. Lifting the underlying index constraint requires a follow-up, owner-reviewed migration that drops the old index once no previous release still relies on it.

Each endpoint verifies its own signing secret and checks Stripe's signed `livemode` value. Every correlated order and subscription must match the endpoint mode. Test checkout events additionally require a recorded test checkout session; unknown test events and all cross-mode correlations are acknowledged with `processed:false` and a logged reason. Staff test checkout stores a pending order for the signed-in staff account before returning the URL. A test event for one tenant cannot fulfill a checkout for another tenant.

Test mode never creates a member except for the verified staff user who starts the test checkout, and never creates a sign-in account. Only a verified staff session of the same tenant, a test-purchase marker established from a staff member's link (for that staff member only), or the [purchase smoke key](shop-management-keys.md#purchase-smoke-purpose) for its seeded member can start a test checkout, and a `?test` query, a `mode` field, a return URL or a sandbox event cannot. Fulfilment of a test checkout grants only to a member that already exists and refuses to provision one, so an unknown buyer email in a test event leaves no member, account, grant or email behind.

### Audit members with test orders

An operator can list the members of one tenant who have test orders but no live order and no live grant. The query only reads:

```sql
BEGIN READ ONLY;
SELECT m.id AS member_id, m.email, m.created_at AS member_created_at,
       count(*) AS test_orders, min(o.created_at) AS first_test_order_at
FROM members m
JOIN orders o ON o.tenant_id = m.tenant_id AND o.member_id = m.id AND o.mode = 'test'
WHERE m.tenant_id = :'tenant_id'
  AND NOT EXISTS (SELECT 1 FROM orders l WHERE l.tenant_id = m.tenant_id AND l.member_id = m.id AND l.mode = 'live')
  AND NOT EXISTS (SELECT 1 FROM product_grants g WHERE g.tenant_id = m.tenant_id AND g.member_id = m.id AND g.mode = 'live')
GROUP BY m.id, m.email, m.created_at
ORDER BY m.created_at;
ROLLBACK;
```

Run it with `psql "$DATABASE_URL" -v tenant_id=<tenant id> -f <file>`. Staff accounts that ran test purchases appear in the result; compare it with Studio → Team. A staff member's row created shortly before that person's first test order is expected, because starting a test checkout creates the member row of the verified staff user when it is missing. A row that is not a staff account needs review, above all one created only minutes before its first test order. The query changes nothing; removing a member stays a separate, deliberate action.

The CLI offers the same configuration operations:

```sh
together stripe test-mode status
together stripe test-mode configure rk_test_example
together stripe test-mode remove
```

Keep credentials out of shared terminal history. Test records are retained as audit history; removal disconnects the integration and does not purge records. Stripe documents the separation between sandbox and live credentials in [API keys](https://docs.stripe.com/keys).

The staging run tests purchases and staff refunds. The production fixture uses
a dedicated machine key and verifies inbound provider refund reconciliation,
not the staff refund flow. See
[Purchase end-to-end on a deployed host](observability.md#purchase-end-to-end-on-a-deployed-host).

## Permission check

An owner can select **Check key permissions** in either Stripe card, or run
`together stripe probe-permissions --mode live` (or `--mode test`). The probe uses
that mode's stored restricted key and returns each resource's permission, status,
Stripe diagnostic, an `allOk` flag and the check timestamp. Results are not saved.

The checks run in order: Webhook Endpoints list (labelled write, following the
configuration requirement), Subscriptions list (read only), Invoices list (read
only), Coupons create,
Promotion Codes create and deactivate, then Checkout Sessions create and expire.
Subscription write access cannot be checked without a customer. The coupon is a
single-use 1% discount and is deleted in cleanup, including after a promotion-code
failure. If coupon creation fails, Promotion Codes reports `error` with
reason `coupon-probe-failed` and no detail; Studio translates the reason, and the
checkout probe still runs. The checkout is a PLN 10.00
payment session with return URLs on the tenant's canonical origin, a 30-minute
expiry and immediate expiration in cleanup. No purchase is completed. The
amount is fixed and independent of the workspace's product currencies; Stripe
refuses a session below its minimum charge (PLN 2.00, or the minimum of the
account's settlement currency after conversion, such as EUR 0.50), and PLN 10.00
stays above every published minimum.
The last check, Charges and Refunds (write), asks Stripe to update the metadata
of a refund that does not exist (`POST /v1/refunds/re_togetherprobe<24
alphanumeric characters>` with `togetherProbe=1` and `tenantId`); no refund is
created or changed. The answer is mapped as follows:

| Stripe answer | Row status |
| --- | --- |
| 403 `more_permissions_required`, or another permission refusal (see below) | `missing` |
| 404 `resource_missing` | `ok`: the permission is present and nothing was touched |
| anything else: another 4xx or 5xx, a network failure, or an unexpected success | `error`, with the detail |

An `error` row never guesses either way; run the check again or confirm the
permission in the Stripe Dashboard.

Stripe cannot delete promotion codes. Each successful check leaves one deactivated
`TOGETHER-PROBE-<8 uppercase alphanumeric characters>` code. Probe objects carry
`togetherProbe=1` and `tenantId` metadata. A failed cleanup is reported as a failed
resource check; an object may remain if Stripe rejects its cleanup.

A Stripe status code of 403, `permission_denied` code, or message containing
`does not have the required permissions` is classified as `missing`. Other
failures are `error`, with Stripe's message. `allOk` is true only when every row is
`ok`. Listing Webhook Endpoints alone does not prove create/delete access.

## Cancelling one subscription

Verified owners/admins cancel one Stripe subscription from Studio, the session
API or CLI, without removing the member. Removing a member also attempts to
cancel subscriptions but erases personal data, so it is not an alternative. A
full refund cancels a subscription only under the existing refund-webhook
conditions; revoking a grant does not stop provider billing.

The [single-subscription cancellation contract](staff-subscription-cancellation.md)
implements the small event-backed form without a migration. A short transaction
locks member **FOR NO KEY UPDATE**, then subscription **FOR UPDATE**, and commits a typed
`member_events` request. The weaker member lock permits a webhook's member-event
foreign-key check instead of deadlocking with its subscription update. Provider
I/O runs outside every database transaction/lock, with a 10-second timeout and no
SDK retries; a second short transaction in the same compatible lock order
appends the immutable result. An operation table is only a later option; no
dispatcher or automatic recovery is added.

Read-only preview GET is separate from POST. After current authorization and
tenant-scoped target validation, a same-key POST resolves immutable input and
returns its stored result/progress/aged-out uncertainty **before freshness or
provider I/O**, with zero provider reads and writes. Recheck identity under the
admission locks for concurrent arrivals. The order is **identity, then the active
missing-result guard for a different key, then confirmation freshness**. A young
unfinished request therefore returns **Another attempt is in progress** even if
its insertion also made a concurrent caller's preview revision stale. A new
confirmation binds workspace, member, local/provider subscription ids, mode,
action kind, timing, source kind/owner/credential and configuration revision,
local/provider/access state, and a decision revision covering the latest request
and result sequences. Once the guard permits admission, compare the full binding
under lock before appending a request; differences require `state_changed` and
fresh confirmation, including a recorded schedule-confirm-resume cycle whose
visible fields returned to their old values. Read sequence directly from the
database, not timestamp-first generic history.

A missing result younger than two minutes refuses another request for that
subscription with **Another attempt is in progress**. At **exactly 120 seconds**
it blocks neither timing and shows **Not confirmed, try again**. An explicit
unconfirmed result also releases the guard. Use database time at admission after
locking, not preview time; another subscription of the same member has its own
guard. There is no automatic retry. A deliberate repeat needs fresh preview,
confirmation and request event/key. Only a later provider-confirmed decision can
supersede an earlier request; `now` always beats `period_end`.

A terminal unconfirmed result is never overwritten. Observation requires a valid
prior attempt: explicitly select preview `kind=observe` with that prior reference
and no timing parameter to obtain `expected.kind: observe`, timing null. That
preview can confirm an ended object **or a supported ordinary schedule**, including
its current changed date after an earlier `provider_state_mismatch`. An ended
object without a prior attempt is informational only, with no confirmation or
copyable observation command. Staff explicitly submit an **observation-only
POST** with a new key and linked request/result pair, `writeAttempted: false`.
It records independent `already_ended`/`already_scheduled` evidence without
claiming who caused the change or rewriting the earlier mismatch/uncertainty.
Observation never converts to mutation. Once identity and the guard permit
admission, binding/revision/ownership conflicts still refuse; after valid
admission, independently observed termination can complete without a write
despite ordinary state drift. GET never writes audit evidence.

A matching existing schedule completes only `cancel/period_end` or `observe`
without a provider write. Freshly confirmed **`cancel/now` still performs immediate
DELETE** on an eligible running subscription even if it is already scheduled to
end later: one provider read and one DELETE, not `already_scheduled`. A valid new
POST otherwise uses one provider read and at most one write; observation uses
one read and zero writes. The legacy adapter accepts `resource_missing`, 404 or
matching already-canceled message text as settled, but none proves termination
for the staff workflow; it needs a usable provider-object answer.

The implementation reuses `order:refund` for provider preview and cancellation or
observation POST, and `member:commerce:read` for local sanitized history, with
separate cancellation rate limits and no new role. Validate Stripe row/id/mode,
source identity and workspace ownership before exposing provider details and
again before mutation. A matching credential digest or readable object alone
is not ownership proof. Retained exact subscription bindings can support adopted
or erased members without tenant metadata; contradictory metadata, foreign
subscription/order evidence or ambiguity refuses. Shared customer ownership
alone must not reject an already-bound subscription. Locally canceled rows stay
visible: a still-running provider mismatch permits fresh confirmed cancellation,
without restoring erased data or silently repairing access. Staff references are
opaque; raw cancellation events/keys are excluded from general timeline/export
and telemetry, with only the dedicated authorized history exposing a safe view.

Confirm provider period/effective cancellation date, `cancel_at`, flag and
schedule state, not just `cancel_at_period_end`. Refuse custom, attached,
ambiguous or unsupported schedules instead of replacing them. Compare the
mutation response against the confirmed provider date separately from the
displayed access bound. Results label the actual provider cancellation date and
the observed provider period end separately; neither is a local access bound.
If renewal caused a later date, retain and display the accepted provider period
end, observed provider period end and actual cancellation date, the mismatch and
possible renewal, without automatic correction. Stripe
POST idempotency keys can replay stored responses/errors; they have no effect
on immediate DELETE cancellation, whose handler deduplication uses the local
ledger. Warn that cancellation can stop automatic collection of **other finalized
invoices for the customer**, without exposing unrelated invoice details. For
`period_end`, also warn that **until the provider cancellation date Stripe may
still collect an unpaid invoice**, under existing invoice/retry settings.
Scheduling an end does not pause collection. The command does not separately
update invoice `auto_advance` or retry settings; normal Stripe cancellation
effects still apply when the subscription actually ends. Neither timing forgives
invoices, refunds them or resumes collection automatically.

The confirmation shows the earlier stored/provider **access bound**, separately
from the provider cancellation date and actual grant, in **Europe/Warsaw** with
zone and UTC offset. Access **may end immediately when the update is applied**
if that bound is past; a received older non-deletion update can be consumed
without applying anything. Now can end access within minutes when applied, but
without an earlier provider end it can last to the recorded bound. Show latest
attempt, effective confirmed billing decision and actual product grant
separately. Product access is shared with other purchases; cancellation can
shorten or lengthen other dated access, including an upcoming grant's expiry,
even to before its start. Lifetime access stays, expired access is not revived,
and missing access is not created. Use separate active/upcoming/lifetime/expired/
absent copy and show the invoice warning for every state. Provider acceptance
alone never proves access loss. Existing access computation is unchanged. The
active-access period-end qualification says: "If that date has passed, access
may end when the provider change is
applied; processing a stale message alone does not confirm an access change."

## Staff refunds

Owners and admins refund a paid order from Studio or `order refund` with the
workspace's restricted key of the order's mode; see
[the shop guide](shop.md#staff-refunds). The key needs Charges and Refunds
(write), which the permission check above confirms. Without it a staff refund
waits as `blocked_permission`, staff get an alert e-mail and the dispatcher
retries hourly for 72 hours, as for the sold-out refund; staff refund alerts
have wording of their own and are stored pre-rendered like the buyer notice. Stripe
refund metadata carries `tenantId`, `orderId`, `reason: staff` and
`refundJobId`; never personal data or the staff note. A refund made outside
Together, including in the Stripe Dashboard, still reaches the platform through
`charge.refunded`, counts against the refundable remainder and makes waiting
staff refunds of that order due at once. The signed charge's refunded amount
proves coverage, not success. Before the fulfilment transaction, the adapter
uses the webhook's Stripe credentials and account to list refunds filtered by
charge. Automatic stock return needs the complete API list with unique refund
IDs, all succeeded and totaling the full refunded amount reported by the
charge. A complete legacy snapshot may corroborate the API, but it never
replaces it. A conflict with that snapshot, an incomplete list, a request
error, or an unconfirmed refund leaves stock committed and triggers staff
review for eligible orders. The dispatcher
reconciles platform jobs, not external refunds with no job. The buyer's refund
notice and the staff refund alerts are stored pre-rendered as
`m2m-transactional` messages with source `staff-refunds` (see
[the shop guide](shop.md#staff-refunds)). Refund failure messages lose Stripe
API keys and webhook secrets before they are stored or e-mailed. Refund lists
are read page by page (`starting_after`, 100 refunds a page, at most 10 pages);
the refund dispatcher gives the read a deadline and does not start a page
that could not finish before it. Sold-out and staff refund jobs both need the whole list; a list cut
short is retried like any list that could not be read (see
[the shop guide](shop.md#automatic-refund-of-a-cancelled-order)).

## Order and subscription e-mail subjects

Order e-mails to buyers lead with the outcome and the workspace and carry a short
order reference, the first eight characters of the order id upper-cased with a
`#`: "Purchase confirmation — <workspace> (#AB12CD34)", "Order shipped —
<workspace> (#AB12CD34)" and "Order cancelled, full refund on its way —
<workspace> (#AB12CD34)" (or "nothing charged") and "Refund of <amount> on its
way — <workspace> (#AB12CD34)", with Polish equivalents. The
body keeps the full order id on the order-number line so the seller can match
it. The payment-failed, direct-message and community notification subjects end
with " — <workspace>".

When a subscription payment fails, the e-mail says the access ends at the end of
the last paid period plus the grace days unless the payment goes through; a
`past_due` or `unpaid` subscription update never moves that date forward. It links the workspace billing portal when
one is configured. Otherwise it asks the member to contact the workspace to
settle the payment and links, in this order, the account page with its support
form open (`/account?support=open`) when the workspace has a support e-mail, the
workspace support page, or the workspace home page; it never promises a retry.

## Adopting existing Stripe subscriptions

Adoption connects a live subscription in the tenant's existing Stripe account to
an existing Together member and product. Together does not create or modify a
Stripe subscription, price, customer, payment method or billing schedule during
adoption. Subsequent invoices, payment failures and cancellations use the native
subscription lifecycle and the tenant's configured Stripe customer portal.

1. Connect the tenant's existing Stripe account in Studio. The restricted key must
   permit reading subscriptions and customers. Configure the Together webhook for
   that account, including `invoice.paid`, `invoice.payment_failed`,
   `customer.subscription.updated` and `customer.subscription.deleted`. Configure
   the account's customer portal login URL in the tenant's Stripe settings.
2. Import or create the members and products first. Confirm member email addresses
   match the corresponding Stripe customers. Stop the old platform from changing
   subscription access after the migration cutover; adoption itself leaves Stripe
   billing untouched.
3. Select the tenant and inventory its subscriptions:

   ```sh
   together --tenant acme --json subscriptions list-stripe --status active --unadopted
   together --tenant acme --json subscriptions list-stripe --status past_due --unadopted
   ```

   Each page contains at most 100 Stripe subscriptions and a `nextCursor`. Continue
   with `--starting-after <nextCursor>` until the cursor is null, including when a
   filtered page is empty. Each result includes the Stripe ID, status, provider
   price ID and an `adopted` flag. Customer emails are omitted from the inventory.
4. Adopt each subscription, selecting the Together product it grants:

   ```sh
   together --tenant acme --json subscriptions adopt \
     --subscription sub_example --member member-example --product product-example
   ```

   `--member` accepts a member ID or email. `--price` optionally selects an existing
   recurring price on that product; it must be either unlinked or already linked to
   the same Stripe price, and its amount, currency and interval may differ from
   Stripe. Without it, adoption reuses the price whose provider price ID equals the
   Stripe price, or creates an inactive price marked `imported`, with
   `provider_price_id` and Stripe's amount, currency, interval and interval count.
   Imported prices cannot be activated or used for new checkout sessions. No
   historical order is invented.
5. Review the result: `subscriptionCreated`, `priceCreated`, `grantCreated` and
   `grantExtended` distinguish new records from reused ones. Repeating the same
   adoption is both safe and the supported recovery: it keeps the existing records,
   refreshes status, period end and cancellation flag from Stripe, recreates a
   deleted price or grant, and re-applies the extend-never-shorten access rule, so
   revoked access and a renewal missed during the cutover are restored. A different
   member, product or explicit price for an already owned Stripe subscription is
   refused. When the stored subscription keeps changing during the adoption, for
   example through webhooks, it answers `conflict` after three reads from Stripe and
   saves nothing; repeat it. Status, period end and cancellation flag are refreshed
   only while Stripe reports `active` or `past_due`: a subscription canceled at
   Stripe while its first adoption runs can stay stored as active, and repeating the
   adoption does not correct that. Compare it with Stripe if a cancellation may have
   coincided with the adoption; the known remaining windows are listed in
   [Data atomicity](data-atomicity.md).
6. Check the member's access and timeline in Studio. Adoption records an immutable
   `subscription-adopted` event whose payload contains only subscription and
   product/price IDs. Existing longer or lifetime access is preserved. A new or
   shorter grant reaches the Stripe period end. Future paid invoices apply the
   normal renewal and grace-period policy; failures and cancellations follow the
   existing subscription lifecycle.

Listing and claiming are refused with `config_inherited` while the workspace
inherits live payments. Otherwise the subscription must be retrievable with the
workspace's live restricted key; a new claim accepts only `active` and `past_due`
subscriptions. Adoption supports a single fixed recurring price, including
daily, weekly, monthly and yearly prices and their interval counts. Multi-item
or tiered subscriptions are refused rather than represented with incomplete
price information.

An absent or mismatched Stripe customer email is refused by default. After
independently verifying the customer/member mapping, an operator can explicitly
pass `--allow-email-mismatch`. The Studio member access action, **Adopt Stripe
subscription**, asks for the subscription ID and product and always checks email.
Erased members cannot receive an adopted subscription. The product must be published,
including when repeating adoption to reconcile existing access.

For automation, append `--api-key <secret>` to either CLI command, using a tenant
API key with `subscriptions:read` for listing or `subscriptions:adopt` for adoption.
These scopes are independent; use both when both operations are needed. Legacy
unscoped keys and enrollment-only keys cannot use either endpoint. Subscription
scopes cannot be combined with import scopes. The corresponding HTTP endpoints are
`POST /api/m2m/subscriptions/adopt` and `GET /api/m2m/subscriptions/stripe`, with
`x-api-key` and the normal tenant selection header or hostname. The POST body is:

```json
{
  "subscriptionId": "sub_example",
  "memberId": "member-example",
  "productId": "product-example"
}
```

Use exactly one of `memberId` or `email`; optional fields are `priceId` and
`allowEmailMismatch`. The listing query accepts `status`, `unadopted=true` and
`startingAfter`. Both M2M endpoints share a tenant limit of 60 requests per minute.
Studio and signed-in CLI sessions require the corresponding `subscriptions:read`
or `subscriptions:adopt` capability, granted only to owners and admins.

Adoption does not replay invoices received before the local subscription existed.
Schedule the cutover so webhook delivery and adoption overlap as little as
possible, then reconcile any invoices delivered during the transition. Keep
existing customer portal configuration on the same Stripe account; customers
continue using their existing subscription and payment method.
