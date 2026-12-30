# Analytics on storefront product pages (proposal, 2026-12-24)

**Status: proposal awaiting the repository owner's decision. D9 stays in force
until then: storefront pages load no third-party script and set no cookie. The
owner's personal approving review of the pull request that promotes this record
to `main` accepts the recommendation below; the review date is the decision
date. To choose another option or reject the proposal, the owner says so in that
review and the record is changed before promotion. Passing checks, an AI PASS or
a merge into an integration branch are not approval.**

This is task T-34 of
[the backlog](../../tasks/backlog-builtin-storefront-and-surface-domains.md) and
answers open question 4 of the
[record of 2026-12-22](2026-12-22-surface-domains-and-storefront.md#open-questions).
It changes no behaviour, no requirement of the
[PRD](../../tasks/prd-builtin-storefront-and-surface-domains.md) and no existing
decision.

## The decision in short

| Option | What a workspace owner gets | Third-party code on shop pages | Work |
| --- | --- | --- | --- |
| A. Keep D9 as it is | Orders and purchase analytics, as today; nothing about product pages | None | None |
| B. First-party counts | Views per product and day in Studio, without visitor data | None | 3 tasks |
| C. The workspace's own Google Analytics 4 and Meta Pixel | Product views in the workspace's own vendor accounts | Two vendors, after consent | 3–4 tasks and a security review |
| D. Carry campaign parameters to checkout | Orders from the shop keep their campaign source | None | 1 task |

**Recommended: B and D, built after T-26. Not C. D9 stays as written.**

## The question

D9 keeps third-party scripts off storefront pages in the first version and says
that extending the checkout analytics decision to product pages needs a new
dated owner decision. The question comes up now because the built-in storefront
is being built (T-21 to T-26). Once it serves a shop, the workspace owner sees
completed orders but not how many people looked at a product first. A separately
deployed storefront could measure that in its own way; the built-in one cannot.

## What exists today

### Storefront pages

The server renders the catalogue, the product page, the cart and the sales-link page.

- **Documents.** `/shop`, `/p`, `/cart` and `/brand.css` are storefront paths
  (`core/domain/surface-path.ts`). While `BUILTIN_STOREFRONT` is `disabled`, the
  default (`apps/server/src/env.ts`), or the workspace's storefront setting is
  `external`, they answer `404` with `Cache-Control: no-store`
  (`core/server/usecases/surface-document.ts`,
  `apps/server/src/surface-document-guard.ts`). With the variable `enabled` and
  the setting `builtin`, a Storefront host answers with the catalogue of the
  workspace's products, a page per product at `/p/<slug>`, the cart, the storefront
  not-found page for any other address below `/p`, and `/brand.css`. A Storefront
  host without Checkout also answers `/offer/<slug>` with the sales-link page
  (`apps/server/src/storefront-documents.ts` answers the request,
  `apps/server/src/storefront-pages.ts` renders the page).
- **Scripts.** The catalogue, the sales-link page and the not-found page carry none.
  The product page carries one inline first-party script for variant choice, live
  stock and "Add to cart"; the cart page carries one for the cart and its live stock
  (`apps/server/src/storefront-product-script.ts`,
  `apps/server/src/storefront-live-stock-script.ts` and
  `apps/server/src/storefront-cart-script.ts`). The catalogue and the product page
  can be read, and a product bought, without scripts; the cart needs them (FR-26).
  Beside its script, the product page carries a structured data block that browsers do
  not execute.
  The scripts send requests only to the page's own origin: the public offer, the
  product page and the cart.
- **Content security policy.** Storefront documents carry their own policy: the
  page's own origin, a per-response nonce for scripts and styles, and no
  third-party source (`storefrontDocumentPolicy` in `apps/server/src/app.ts`;
  FR-23, D9). A request from the page to its own origin fits that policy; a
  vendor script does not.
- **Caching.** The browser may keep its own copy of the catalogue and the product page
  for 30 seconds; a shared cache must not store them, because every answer carries its
  own nonce. Both carry an entity tag that covers the workspace's `contentVersion`
  and the rendered page (US-016); `/brand.css` may be cached for 30 seconds. The
  cart, the sales-link page, the not-found page, the redirects and the answer to a
  submitted form are `no-store` (`apps/server/src/storefront-documents.ts`). Public
  API responses send `Vary: Host` plus the tenant header (`publicHeaders` in
  `apps/server/src/public-app.ts`). Apart from the nonce, the server renders the same
  page for every visitor and decides nothing per visitor in it, including consent.
- **Sessions.** On a workspace's platform subdomain the session cookie is set for
  the base domain; on a verified custom domain it is bound to that host
  (`adapters/auth/create-auth.ts`). A host that serves only Storefront or
  Checkout holds no session (PRD section 7.1). A shop can therefore run either
  on a host with sessions or on one without.

### What is measured already

- **Purchases, by vendors.** A workspace owner can set a Google Analytics 4
  measurement id, a Meta Pixel id and a consent-cookie rule. The libraries load
  only on the live checkout success document, only from
  `https://www.googletagmanager.com/gtag/` and `https://connect.facebook.net`,
  and never for a test purchase (the checkout analytics decision in
  [`CLAUDE.md`](../../CLAUDE.md), `apps/server/src/app.ts`,
  `apps/web/src/features/checkout/analytics.ts`, and
  [Checkout analytics](../payments.md#checkout-analytics)).
- **The consent rule.** The libraries load when a cookie with the configured name
  is present and contains the configured value, or when the owner turned on the
  bypass because consent is collected elsewhere (`shouldLoadCheckoutAnalytics` in
  `core/domain/checkout-analytics.ts`). The browser evaluates it.
- **Purchases, by the server.** A Meta conversion can be sent from the server
  under a separate per-order consent
  ([Meta Conversions API](../integrations/meta-capi.md)).
- **Campaign source of an order.** Checkout reads `utm_*`, `fbclid` and `gclid`
  from its own address and stores them with the order; Studio shows, filters and
  exports them (`core/domain/attribution.ts`,
  [Order campaign attribution](../payments.md#order-campaign-attribution)). The
  handoff from a product page or the cart to checkout names the variant, lines and
  `return` address, not these parameters (US-014, US-015;
  `core/domain/storefront-product.ts`, `core/domain/storefront-cart.ts`). A visitor who lands on a product page from a
  campaign therefore produces an order without a source. The "Buy" link of the
  sales-link page keeps the query of the page, these parameters included
  (`core/domain/storefront-sales-link.ts`).
- **First-party counts.** Tenant redirects already have an aggregate hit counter
  without visitor data. A per-minute limit makes it a lower bound during a flood
  (`apps/server/src/tenant-redirects.ts`,
  [Account and delivery boundaries](../security.md#account-and-delivery-boundaries)).

## Option A: keep D9 unchanged

| Area | Effect |
| --- | --- |
| Code, policy, caching | None |
| Consent and privacy | Nothing new is collected |
| Workspace owner sees | Orders and, if configured, purchases in the vendor accounts |
| Work | None |

**Benefits.** The simplest shop to explain, secure and cache.

**Costs.** No answer to "people look but do not buy". Orders that start on a
product page lose their campaign source unless option D is added.

## Option B: first-party counts without cookies

The storefront's own script reports one view after a product page loads. The
server adds one to a counter for that workspace, product and day.

| Area | Effect |
| --- | --- |
| Code | A counter table, a public recording route with its own rate limit, a call in the storefront script, a read route, a Studio view and a CLI command |
| Content security policy | No change: the request goes to the page's own origin |
| Caching | No change: the page stays the same for everyone apart from the nonce, and views of the copy a browser keeps still count |
| Consent and privacy | Stores workspace, product, day and a number. No cookie or browser storage, and no IP address, user agent, referrer or visitor identifier in the counter. The request itself still reaches the server, and a per-address limit would use the address briefly, as other public limits do |
| Workspace owner sees | Views per product and day in Studio, next to paid orders |
| Work | 3 tasks: storage and recording; storefront call; Studio, CLI and docs |

**Benefits.** Answers the main question for every workspace without a vendor
account, and keeps D9, FR-23 and FR-29 as written.

**Costs.** These are page views, not people: no unique visitors, no paths and no
remarketing. The number is approximate. Visitors without scripts or with a
blocker are missing, automated browsers may be included, and anyone can send
false views up to the limit. It must not be used for billing or payouts.

**Variant not recommended.** Counting while the server renders the page needs no
script, but misses every view answered from the browser's own copy and counts crawlers.
Making the page uncacheable to fix that would give up that copy and rule out the shared
cache US-016 asks for.

## Option C: the workspace's own analytics tag under consent

Product pages load Google Analytics 4 and the Meta Pixel with the settings and
the consent rule that checkout already uses. Tag-manager containers and
workspace-authored scripts stay excluded.

| Area | Effect |
| --- | --- |
| Code | A loader for storefront pages, product-view events, changed wording in the analytics settings, browser tests |
| Content security policy | `script-src` gains the two vendor sources, and `connect-src` and `img-src` must allow the vendors' endpoints. This could apply only where a workspace has configured analytics |
| Caching | A copy shared between visitors stays possible only if the browser evaluates consent and the page is identical for every visitor. Vendor downloads come on top of the 100 kB page target in the PRD |
| Consent and privacy | The vendors receive data about people who only browse, and their libraries can set cookies. The consent cookie must be readable on the shop's host, so the workspace needs a consent banner there; the platform does not provide one |
| Workspace owner sees | Product views in their own vendor accounts; nothing new in Studio |
| Work | 3–4 tasks (policy, loader and events, settings and docs, browser tests) and an independent security review |

**Benefits.** Funnels and remarketing audiences in tools that the workspace
already uses for purchases.

**Costs.**

- It reverts D9 and changes FR-23 and FR-29. It also changes the checkout
  analytics decision, which names the checkout success document as the only place
  for these two libraries.
- Vendor code would run on every product view instead of only after a purchase.
  Where the shop shares a host with the Member area or Studio, it would run with
  the visitor's session. The owner accepted that risk for the success document
  only.
- Without a banner on the shop's host the numbers stay empty, or the workspace
  uses the bypass and carries that responsibility on far more page views.

**Narrower variant.** Allow it only on a host that serves no account surface.
That removes the session risk, but not the consent, weight or policy costs, and
workspaces without a separate shop domain would not get it.

## Option D: carry campaign parameters to checkout

When a visitor opens a shop page with campaign parameters in its address, the
storefront script adds the same parameters to links within the shop and to the
checkout address.

| Area | Effect |
| --- | --- |
| Code | The storefront script copies the parameters that `core/domain/attribution.ts` already accepts. Checkout, orders and Studio need no change |
| Content security policy | No change |
| Caching | No change to the page. Addresses with different parameters may be cached separately, as with any campaign link |
| Consent and privacy | No cookie or browser storage. Click identifiers would reach an order from one more entry point; checkout already stores them, and member erasure already clears them |
| Workspace owner sees | The existing **Source** of an order also works for visits that start in the shop |
| Work | 1 task, after T-24 |

**Benefits.** Shows which campaign sold, using data and screens that exist.

**Costs.** The source is lost when the visitor closes the page and comes back
later without the parameters. Keeping it longer would need browser storage and
is not proposed. D says nothing about visits that end without an order.

## Options left out

- **Sending product views to a vendor from the server.** It would pass data
  about visitors to a vendor without the browser-side consent check, for people
  who have not ordered anything.
- **The customer-owned telemetry store.** It holds marketing-message statistics,
  and operator-hosted analytics are outside its current slice
  ([Telemetry store](../telemetry-store.md)).

## Recommendation: proposed D13

**Decision proposed.** D9 stays as written. After T-26, the built-in storefront
gets first-party product view counts (option B) and carries campaign parameters
to checkout (option D). No analytics vendor is loaded on storefront pages.

**Why.**

- Together, B and D answer the two questions a shop owner asks first: which
  products are looked at, and which campaigns sell.
- Neither needs a cookie, a vendor account, a weaker content security policy or
  an uncacheable page.
- C costs the most, carries a session risk that was accepted for one document
  only, and gives nothing to a workspace without a consent banner.
- C remains possible later. B shows first whether owners need more than counts.

**Consequences.**

- The backlog gains four tasks after acceptance: three for B and one for D. None
  is added before.
- Studio describes the numbers as approximate page views, not visitors.
- Funnels and remarketing for product pages stay unavailable. A workspace that
  needs them can keep an external storefront (D6).

Revert: "revert D13 → no storefront measurement". This returns to option A. The
phrase for option C remains the one in D9: "revert D9 → analytics on product
pages".

## What stays open

| Question | Who decides |
| --- | --- |
| Which option is chosen | Repository owner, as described in the status |
| Whether option B needs consent, or a notice to visitors, although it stores nothing in the browser and no visitor data | Repository owner, after confirmation by a data-protection adviser, before the first B task is released |
| Whether passing click identifiers through shop pages needs consent, or a change in privacy notices | The same, before the D task is released |
| For option C only: whether the consent rule used at checkout is sufficient for people who only browse | The same, and each workspace owner for their own shop |
| How long daily counts are kept. Proposed: 24 months | Repository owner, with the first B task |
| Whether the catalogue and cart are counted too. Proposed: product pages only | Repository owner, with the first B task |

This record draws no legal conclusion. The descriptions of consent and privacy
above say what the software would do, not whether the law permits it.
