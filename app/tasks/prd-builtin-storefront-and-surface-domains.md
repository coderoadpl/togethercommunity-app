# PRD: Built-in storefront and per-surface domains

## 1. Introduction

Two gaps make a shop on Together more manual than it should be.

**Together has no shop page of its own.** Together has the catalogue, stock, hosted
cart, checkout and payment, but the public shop a buyer browses has to be an external
storefront: a separate application built on the public interfaces (see
[Storefront integration](../docs/shop-integration.md)), which somebody has to build,
deploy and route for each workspace. A new workspace therefore has no shop page until
that work is done.

**A workspace has one address for everything.** A workspace answers on
`<slug>.togethercommunity.app` and on up to three verified custom domains, and every one
of those hosts serves the whole application: Studio, the member area, the anonymous home
and the checkout. No link Together builds knows a purpose: staff notifications and most
e-mails link to the earliest verified custom domain, while payment return addresses,
sign-in links and sign-up confirmations link to the host the request arrived on. An
owner cannot put
the shop on `shop.example.net`, the checkout on `pay.example.net` and Studio on
`studio.example.net`, and cannot keep Studio off the public shop address.

This PRD specifies:

1. **A built-in default storefront**: catalogue, product pages with variants, cart, live
   stock and workspace branding, served by Together itself for every workspace with no
   extra deployment, and a per-workspace switch that turns it off for owners who run
   their own storefront on the public API.
2. **Per-surface domains with inheritance**: four surfaces (Studio, Member area,
   Storefront, Checkout), each of which may get its own domain; a surface without its
   own domain inherits the workspace's main domain, and without a main domain the
   platform subdomain.
3. **The security and edge rules that make both safe**: session boundaries, request
   origin checks, cross-origin headers, routing isolation, automatic certificates and a
   migration path for a workspace whose shop address is served by an external
   storefront today.

The built-in storefront stays inside the
[shop scope boundary of 2026-12-21](../docs/decisions/2026-12-21-shop-scope-boundary.md):
a small shop for 1–10 physical products alongside digital products and courses. It is
not a large-catalogue experience.

The phase-ordered task list is in
[the backlog for this PRD](backlog-builtin-storefront-and-surface-domains.md).

## 2. Goals

- A new workspace with at least one published product has a working public shop page
  with no operator action and no deployment or edge change.
- An owner can attach a domain to any of the four surfaces in Studio, and every
  unassigned surface resolves to the main domain or the platform subdomain by one rule.
- A host that serves only the Storefront or the Checkout never creates, accepts or
  exposes a signed-in session, and never serves Studio.
- Every link Together builds points at the origin of the surface that owns the target
  page, with no per-call-site knowledge of domains.
- Adding a host to a workspace needs only DNS records and a click in Studio: the
  certificate is issued on demand and no edge configuration is edited.
- An owner with their own storefront can turn the built-in one off and keep the public
  offer API, checkout, sales links and checkout return addresses.
- A workspace whose shop address is served by an external storefront can move that
  address to the built-in one without downtime, and its existing links keep landing on
  the same product.

## 3. What exists today (read before building)

| Area | Where | What it does today |
| --- | --- | --- |
| Tenant resolution | `core/server/usecases/resolve-tenant.ts` | Host → workspace: verified `tenant_domains` row, `<slug>.<base domain>`, `x-tenant` header, single-tenant mode. An unverified custom domain resolves nothing. |
| Custom domains | `core/domain/custom-domain.ts`, `core/server/usecases/tenant-domains.ts`, table `tenant_domains` and append-only `tenant_domain_events` | At most 3 custom domains per workspace (`MAX_CUSTOM_DOMAINS_PER_TENANT`); modes `manual`, `vercel`, `dns`; `TXT` at `_together.<domain>` proves ownership; in `dns` mode a signed HTTP challenge sent to the address the name resolves to proves routing, and the `CNAME` (or apex `A`) record is the setup instruction. A scheduled job checks pending domains only; a verified domain is never checked again and stays verified until it is removed. A domain row carries no role. See [Custom domains](../docs/custom-domains.md). |
| Canonical origin | `core/server/tenant-url.ts`, `core/server/usecases/resolve-tenant.ts` | `canonicalTenantDomain` = earliest verified custom domain; `resolveTenantOrigin` returns it or the platform subdomain. `authLinkBaseUrl` returns the host the request arrived on (a verified custom domain or the platform subdomain), the application base URL when no workspace resolved or the custom domain is unverified, and the canonical origin otherwise. Neither knows a purpose. `tenantUrl` returns the platform subdomain, or the configured application origin in single-tenant mode, where a verified custom domain still wins in `resolveTenantOrigin`. `tenantUrl` is used for the Stripe and e-mail provider webhook addresses, for the workspace's own origin in the request origin check and in the storage and probe CORS lists, and in the custom-domain use case. The ShipX and Furgonetka tracking webhook addresses use the canonical origin: the earliest verified custom domain, otherwise the platform subdomain. |
| Link call sites | `resolveTenantOrigin`, directly or through `createTenantOriginResolver` in `apps/server/src/composition.ts`: order fulfilment, enrolment and access e-mails (`fulfill-enrollment.ts`), refunds, stock alerts, team invites, erasure requests, support, Stripe webhook confirmation links, payment-event rejection alerts (`/panel/sales`), subscription payment-failed and access-ending e-mails (`stripe-webhook.ts`: `workspaceUrl`, `contactUrl`, `offerUrl`), the base address of the logo in branded e-mails (`emailBrandingFrom`), the order verification QR address (`public-order-qr.ts`, a `/panel/orders/verify/…` page for staff), provider diagnostics and the Stripe permissions probe, the Furgonetka OAuth redirect address and the origin its pickup-point map must be registered for (`furgonetka-settings.ts`), the Meta Conversions API event source address (`adapters/db/meta-capi.ts`), lesson, community, conversation and event notification links, the campaign unsubscribe base (`/u`) and campaign send links, the `/panel/marketing` staff link, crawler files and part of the marketing confirmation links. `authLinkBaseUrl`: the checkout session route (`checkoutPath` and the payment success and cancel addresses in `core/server/usecases/checkout.ts`), the sales-link pages, the pickup-point map offer in the public payment config (`public-app.ts`), magic links and the other marketing confirmation links | The first group uses the canonical origin, the second the request host. The list is the result of a search at the time of writing; US-003 repeats the search before moving anything. |
| Certificate admission | `Caddyfile`, `apps/server/src/caddy-domain-check.ts` | Caddy issues certificates on demand and asks `/internal/domain-check`; the answer is yes for a configured host, an existing workspace subdomain, or a verified `tenant_domains` row. Each replica refreshes a name-only admissibility snapshot independently of the shared unknown-name allowance, with absolute expiry and bounded point-lookup caches ([known limits](../docs/kubernetes.md#known-limits)). |
| Sessions | `adapters/auth/create-auth.ts` | The session cookie is set for the base domain and shared by the platform host and every workspace subdomain. A verified custom domain is a separate credential world: host-only cookie and its own passkey relying party (`hostScopedCredentials`). |
| Request origin check | `apps/server/src/request-origin.ts`, `request-origin-policy.ts`, `trusted-origins.ts` | Unsafe `/api/*` requests on `auth` routes, and on `session` and `optional-session` routes when the request carries a valid session, are accepted only from the platform origins, the workspace subdomain and every verified custom domain of the workspace. Routes classified `public`, `token`, `signature`, `api-key` or `secret` are not origin-checked. Outside `auth` routes, a request with a verified bearer credential skips the check and loses its cookie; a `development` route accepts a request that carries no origin metadata. The accepted set also holds the deployment's configured auth origins that match the request host and, in development, the local web origin. Every unsafe route is classified (`session`, `auth`, `optional-session`, `public`, `token`, …) and coverage is asserted at start-up. |
| Cross-origin reads | `apps/server/src/public-app.ts` (`registerOpenCors`) | The public shop JSON routes, including `/api/public/offer`, payment config, sales links, coupon check, checkout session and its status, answer any origin without credentials. |
| Response headers | `apps/server/src/app.ts`, `vercel.json`, generated Caddy rules | One content security policy for every host, amended for the checkout success and checkout form documents (owner decisions in `CLAUDE.md`). Since T-21 the built-in storefront documents carry their own policy (`storefrontDocumentPolicy`). The header middleware's default `Cross-Origin-Resource-Policy: same-origin` applies to every response, including the public image redirect at `/api/public/assets/:kind/:file`. |
| Checkout return | `core/domain/checkout-return.ts`, workspace setting `checkoutReturnOrigins` | Up to 5 exact `https` origins a buyer may be sent back to; `?return=` on `/checkout/cart/pay` and `/checkout/<product>`; `returnUrl` and `cancelUrl` on the checkout session route. |
| Checkout test mode | `apps/server/src/internal-app.ts` sets the `together_stripe_test` cookie; `public-app.ts` (`checkoutIdentity`) and `stripe-test-checkout-identity.ts` read it | A staff member starts a test-mode purchase through their staff session on the same host. |
| Web routes | `apps/web/src/main.tsx` | One route tree for every host: `/` (signed-in home or anonymous home with an offer section), sign-in pages, `/offer/$slug`, `/checkout/cart/pay`, `/checkout/$productRef`, the member shell, `/panel` and its children, `/survey/$slug`. |
| Server-owned paths | `apps/server/src/forwarded-paths.ts`, `tenant-redirects.ts`, `core/domain/tenant-redirect.ts` | Forwarded prefixes `/api/`, `/u/`, `/marketing/`, `/legal/`, `/courses/`, `/link/`, `/offer/`, and since T-20 `/shop/`, `/p/` and `/cart/` with the exact paths `/shop`, `/p`, `/cart` and `/brand.css` (`SERVER_FORWARDED_PREFIXES` and `SERVER_FORWARDED_PATHS`). The per-workspace redirect table answers on every tenant host. Reserved redirect roots protect application paths. |
| Server-rendered pages | `apps/server/src/direct-sales-link-page.ts`, `public-marketing-pages.ts`, `social-preview.ts` | The server already renders complete HTML documents with English and Polish copy. |
| External storefronts | [Storefront integration](../docs/shop-integration.md), section 6 | Applications outside this repository that read the public offer and hand the buyer to the hosted checkout or cart from another origin. Together defines no address layout for them. Because of the resource policy above, a page on another origin cannot embed images from the public asset route today. |

## 4. Target model

### 4.1 Surfaces

| Surface | Key | What it is |
| --- | --- | --- |
| Studio | `studio` | Staff workspace under `/panel`. |
| Member area | `member` | Signed-in home, courses, community, messages, account, and the sign-in pages. |
| Storefront | `storefront` | Public catalogue, product pages and cart. |
| Checkout | `checkout` | Checkout form, sales-link handoff, payment return and confirmation pages. |

Studio and Member area are **account surfaces**: people sign in there. Storefront and
Checkout are **public surfaces**: nobody signs in there.

### 4.2 Domain assignment and inheritance

A workspace has, at most, one **main domain** and one **override** per surface. Each is a
verified custom domain of that workspace.

The origin of a surface is resolved by one function, in this order:

1. the surface's override, if it is assigned and verified;
2. the main domain, if it is assigned and verified;
3. the platform subdomain `https://<slug>.togethercommunity.app`.

Examples for the fixture workspace `acme`:

| Main | Overrides | Studio | Member area | Storefront | Checkout |
| --- | --- | --- | --- | --- | --- |
| none | none | `acme.togethercommunity.app` | same | same | same |
| `example.net` | none | `example.net` | `example.net` | `example.net` | `example.net` |
| `example.net` | Storefront `shop.example.net` | `example.net` | `example.net` | `shop.example.net` | `example.net` |
| `example.net` | Studio `studio.example.net`, Storefront and Checkout `shop.example.net` | `studio.example.net` | `example.net` | `shop.example.net` | `shop.example.net` |
| none | Checkout `pay.example.net` | `acme.togethercommunity.app` | same | same | `pay.example.net` |

Rules:

- One domain may be the override of several surfaces, with one restriction: a domain
  may not be the override of an account surface and of a public surface at the same
  time. A mixed host exists only by inheritance (the main domain or the platform
  subdomain), which is today's behaviour.
- A verified custom domain with no assignment is an **alias**: it behaves like the main
  host. This keeps every workspace that has several domains today working unchanged.
- The platform subdomain always resolves the workspace and behaves like the main host.
- Removing a domain clears its assignments in the same transaction; the affected
  surfaces fall back by the rule above.

### 4.3 What a host serves

For a request, the server computes the **surface set** of the host:

- an override host serves exactly the surfaces it is assigned to;
- the main host, an alias and the platform subdomain serve every surface that has no
  verified override.

A host whose set contains no account surface is a **public host**. Every other host is
an **account host**.

### 4.4 Path ownership

| Paths | Owner |
| --- | --- |
| `/panel`, `/panel/*` | Studio |
| Member shell routes (`/start`, `/search`, `/my/*`, `/account`, `/notifications`, `/messages`, `/community` and the other member routes), `/survey/*`, `/register` | Member area |
| `/login`, `/forgot-password`, `/reset-password` | Studio and Member area (served on any account host) |
| `/shop`, `/shop/*`, `/p`, `/p/*`, `/cart`, `/cart/*`, `/brand.css` | Storefront |
| `/checkout/*` | Checkout |
| `/offer/<slug>` | Checkout on a host that serves Checkout; otherwise Storefront (see FR-24) |
| `/` | See the table below |
| `/api/*` | Per route class (section 7.2) |
| Static files, `/assets/*`, `/legal/*`, `/marketing/*`, `/u/*`, `/link/*`, `/courses/*`, stored redirect rows, `/robots.txt`, `/sitemap.xml`, `/manifest.webmanifest`, `/.well-known/*` | Every host |

The Storefront paths `/shop`, `/p/<slug>` and `/cart` are Together's own layout. They
are short, keyed by the product slug of the public offer, and clash with no existing
route. They copy no external site; an address from another site reaches them through a
stored redirect row.

The root path `/`:

| Host serves | `/` answers with |
| --- | --- |
| Member area | Today's home: signed-in home or anonymous home |
| Storefront but not Member area | The catalogue (the same document as `/shop`) |
| Studio only | Redirect to `/panel` |
| Checkout only | Redirect to the Storefront origin, or to the Member area origin when the storefront is off and has no external address |

### 4.5 A request for a path the host does not serve

| Request | Answer |
| --- | --- |
| `/panel*` on a public host | `404`. A public shop address never reveals or links to the Studio address. |
| `/panel*` on an account host that does not serve Studio | `302` to the same path and query on the Studio origin |
| A Member area path or a sign-in page on a host that does not serve it | `302` to the same path and query on the Member area origin |
| A Storefront path on a host that does not serve Storefront, built-in storefront on | `302` to the same path and query on the Storefront origin |
| A Storefront path, built-in storefront off | `404`, on every host |
| A Checkout path on a host that does not serve Checkout | `302` to the same path and query on the Checkout origin |

Redirects are temporary because assignments can change, and they always keep the query
string, so campaign parameters survive.

## 5. User stories

### Part A: surface domains

### US-001: Store surface assignments

**Description:** As a developer, I need to store which domain is the main domain and
which domain overrides each surface, so that every other part can resolve a surface
origin.

**Acceptance criteria:**

- [ ] A workspace has at most one assignment per role (`main`, `studio`, `member`,
      `storefront`, `checkout`), each pointing at one of its own `tenant_domains` rows.
- [ ] Assignment changes follow the lifecycle rule: a current-state row plus an
      append-only event with the actor, the role, the previous and the new domain.
- [ ] The migration assigns `main` to the domain `canonicalTenantDomain` returns today
      for every workspace that has one, so no existing link changes origin.
- [ ] Assigning a domain that is unverified, belongs to another workspace, or would
      combine an account surface with a public surface returns a validation error.
- [ ] Removing a domain clears its assignments and appends the events.
- [ ] The project's own checks pass.

### US-002: Resolve the origin of a surface

**Description:** As a developer, I need one function that returns the origin of a
surface for a workspace, so that no call site knows about domains.

**Acceptance criteria:**

- [ ] `resolveSurfaceOrigin(tenant, surface)` implements the order in section 4.2 and is
      covered by a table test with every row of the examples table.
- [ ] `surfacesServedBy(tenant, host)` implements section 4.3, including aliases and the
      platform subdomain.
- [ ] `resolveTenantOrigin`, `createTenantOriginResolver` and `authLinkBaseUrl` no
      longer have callers outside the new module; a lint rule or a test fails when a new
      one appears.
- [ ] In single-tenant mode the last step of the order is the configured application
      origin instead of a platform subdomain; an override or a main domain still
      wins, as a verified custom domain does today.
- [ ] The project's own checks pass.

### US-003: Build every server-made link for the right surface

**Description:** As a buyer, member or staff member, I want the links in e-mails and
notifications to open the page on the address where it lives.

**Acceptance criteria:**

- [ ] The work starts with a fresh search for every caller of `resolveTenantOrigin`,
      `createTenantOriginResolver` and `authLinkBaseUrl`. A caller that FR-9 does not
      name gets a row in the FR-9 table in the same pull request before it is moved.
- [ ] Each call site passes the surface from the table in FR-9.
- [ ] Both groups of call sites in section 3 are moved: those that use the canonical
      origin today and those that use the request host (`authLinkBaseUrl`).
- [ ] The Furgonetka OAuth redirect address uses the Studio origin, and the origin its
      pickup-point map is registered for and offered on is the Checkout origin (FR-9).
- [ ] The Stripe success and cancel addresses use the Checkout origin, whatever host the
      checkout request arrived on.
- [ ] Stripe and e-mail provider webhook addresses keep using the platform subdomain; the ShipX
      and Furgonetka tracking webhook addresses keep the canonical workspace origin as before,
      which no assignment moves (FR-9).
- [ ] A test per call-site group asserts the origin with a workspace that has four
      different surface hosts.
- [ ] The project's own checks pass.

### US-004: Serve only the surfaces of the host

**Description:** As an owner, I want each address to serve only what I assigned to it,
so that the shop address is not also a door to Studio.

**Acceptance criteria:**

- [ ] Document requests follow the tables in sections 4.4 and 4.5 on the Kubernetes
      edge; a table test covers every row for an override host, the main host, an alias
      and the platform subdomain.
- [ ] The web app registers and renders only the routes of the host's surface set and
      shows its not-found screen for the rest (covers an edge that serves the web app
      document without asking the server).
- [ ] A workspace with no assignment behaves exactly as today on every path (regression
      test over the current route list).
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-005: Keep sessions off public hosts

**Description:** As an owner, I want the shop and checkout addresses to be unable to
hold a staff or member session.

**Acceptance criteria:**

- [ ] On a public host, `/api/auth/*` and every route classified `session` or `auth`
      answer `404`, and no response sets a session cookie.
- [ ] On a public host, routes classified `optional-session` ignore any credential and
      run as anonymous.
- [ ] On an account host, the request origin check and the sign-in library's trusted
      origins accept the workspace's account hosts and the platform origins, and reject
      the workspace's public hosts and its checkout return origins.
- [ ] Start-up fails when a route has no host class (same mechanism as
      `assertRequestOriginCoverage`).
- [ ] A test signs in on a Studio host and proves the Storefront and Checkout hosts
      report an anonymous visitor.
- [ ] The project's own checks pass.

### US-006: Start a test purchase from Studio on a separate Checkout host

**Description:** As a staff member, I want "test purchase" to keep working when the
checkout lives on another address than Studio.

**Acceptance criteria:**

- [ ] Studio opens the Checkout origin with a random single-use value whose digest is
      stored with the workspace, the minting account and the Checkout host, is valid for 10 minutes and can be
      redeemed once.
- [ ] The Checkout host exchanges it for a host-only test-mode marker that grants
      payment test mode for that workspace and nothing else.
- [ ] Without a valid marker a public host always runs live mode.
- [ ] When Studio and Checkout share a host, today's behaviour is unchanged.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-007: Assign domains to surfaces in Studio

**Description:** As an owner, I want to choose in Settings → Addresses which address
each part of my workspace uses.

**Acceptance criteria:**

- [ ] A "Surfaces" card lists Main, Studio, Member area, Storefront and Checkout. Each
      row offers "Inherit" (showing the address it resolves to) and every verified
      domain that is allowed for that row.
- [ ] The card shows the resulting address of all four surfaces before saving.
- [ ] Changing the Studio or Member area address shows a "What will happen" list before
      confirming: people sign in again on the new address, passkeys must be registered
      again there, Google sign-in is unavailable on a custom domain.
- [ ] When the workspace has Furgonetka connected, the list also says: a new Studio
      address changes the OAuth redirect address that has to be registered with the
      provider again, and a new Checkout address turns the pickup-point map off until
      it is registered for that address (typed pickup-point codes keep working).
- [ ] A domain that is not verified yet is listed as unavailable with its status.
- [ ] Only a role that may manage domains today may change assignments.
- [ ] Texts exist in English and Polish.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-008: Manage assignments from the CLI

**Description:** As an operator or an automated check, I want to read and change
surface assignments from the CLI.

**Acceptance criteria:**

- [ ] `tenant surfaces show` prints the assignment and the resolved origin of each
      surface in one JSON envelope.
- [ ] `tenant surfaces set <role> <domain>` and `tenant surfaces clear <role>` return
      the taxonomy exit codes for validation and authorization failures.
- [ ] The smoke run covers show, set and clear on a fixture workspace.
- [ ] The project's own checks pass.

### US-009: Recover Studio when its address breaks

**Description:** As an owner, I want to reach Studio when the DNS of my Studio address
is broken, so that I can fix the assignment.

**Acceptance criteria:**

- [ ] A new scheduled reachability check runs for the host that holds the Studio
      override. Today the scheduled job checks pending domains only and a verified
      domain is never checked again, so this check is new work. It reuses the signed
      HTTP challenge of `dns` mode, stores its latest result with the assignment and
      never changes the domain's verified state.
- [ ] While the latest result is a failure, the platform subdomain serves Studio itself
      instead of redirecting, with a banner that names the failing address.
      The banner text exists in English and Polish.
- [ ] In `manual` and `vercel` modes, which have no such challenge, the check does not
      run and recovery is the operator path below.
- [ ] An operator can clear an assignment with the CLI.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-010: Certificates for more hosts per workspace

**Description:** As an operator, I want a workspace to hold enough domains for one main
address and four surfaces without the certificate check becoming a load risk.

**Acceptance criteria:**

- [ ] The custom domain limit per workspace is 6.
- [ ] `/internal/domain-check` keeps its rule (any verified row passes; an assignment is
      not required) and caches positive answers for 60 seconds and negative answers for
      30 seconds.
- [ ] Lookups for unknown names are limited globally; above the limit the endpoint
      answers "no" without a database query.
- [ ] A removed domain stops passing within the positive cache time.
- [ ] No edge configuration changes when a workspace adds a host.
- [ ] The project's own checks pass.

### US-011: Public images load on another origin

**Description:** As an owner of an external storefront, I want product images from the
workspace to load directly on my site.

**Acceptance criteria:**

- [ ] `GET /api/public/assets/:kind/:file` answers with
      `Cross-Origin-Resource-Policy: cross-origin`.
- [ ] No other route changes its resource policy; a test asserts both.
- [ ] [Storefront integration](../docs/shop-integration.md) says that a page on another
      origin can embed images from the public asset route.
- [ ] The project's own checks pass.

### Part B: built-in storefront

### US-012: Storefront mode per workspace

**Description:** As an owner, I want to choose between the built-in storefront and my
own, so that Together does not publish a second shop next to mine.

**Acceptance criteria:**

- [ ] The workspace setting `storefront` has `mode` (`builtin` or `external`) and, for
      `external`, an optional `https` address of the owner's storefront.
- [ ] New workspaces start with `builtin`.
- [ ] The migration sets `external` for a workspace that has at least one
      `checkoutReturnOrigins` entry today, and `builtin` for every other workspace.
- [ ] With `external`: every Storefront path answers `404` on every host; the public
      offer API, checkout, sales links and `checkoutReturnOrigins` work unchanged; the
      Storefront override cannot be assigned; the external address is the Storefront
      origin for links and is accepted as a checkout return origin without being listed.
- [ ] The switch is in Studio (Settings → Addresses, Storefront row) and in the CLI.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-013: Catalogue page

**Description:** As a buyer, I want to see what the shop sells on one page.

**Acceptance criteria:**

- [ ] The catalogue lists every product of the public offer with cover image, title,
      price (with "from" when variants differ), and a stock state (available, low,
      sold out). A cover held in the workspace's file storage is answered from the
      request host, so the content security policy lists no storage origin.
- [ ] The page is a complete HTML document rendered by the server; it is readable and
      navigable with scripts disabled.
- [ ] The language follows the workspace's default language (English or Polish).
- [ ] The header shows the workspace logo and name; the footer shows legal, support and
      social links from the public offer.
- [ ] A workspace with no public product gets an empty-state page with a link to the
      Member area, not an error.
- [ ] There is no search, filter, category tree or comparison (scope boundary).
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-014: Product page with variants

**Description:** As a buyer, I want to choose a variant and see its price and
availability before I add it to the cart.

**Acceptance criteria:**

- [ ] `/p/<slug>` shows the gallery, description, price, VAT note where the offer has
      one, delivery methods and compliance information from the public offer.
- [ ] Choosing a variant updates price, image and availability; a sold-out variant
      cannot be added.
- [ ] The quantity control respects `maxQuantity` and available stock.
- [ ] "Buy now" opens `<Checkout origin>/checkout/<product>` with the chosen variant and
      a `return` address of this product page. A quantity of two or more hands off
      through `/checkout/cart/pay` with `lines` and the same `return`, because the
      single-product checkout sells one unit.
- [ ] A sold-out product shows a "Sold out" label and no purchase control.
- [ ] An unknown slug answers `404` with the storefront's not-found page.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-015: Cart and checkout handoff

**Description:** As a buyer, I want to collect several products and pay for them in one
checkout.

**Acceptance criteria:**

- [ ] The cart lives in browser storage, per storefront origin; no cookie is set and
      nothing is stored on the server before checkout.
- [ ] The cart accepts 1–20 lines and at most 200 units, the limits of the hosted cart.
- [ ] "Go to checkout" opens `<Checkout origin>/checkout/cart/pay` with the `lines` and
      `return` parameters the hosted cart accepts today.
- [ ] Returning with `status=paid` and the id of the checkout link followed last in that
      browser empties the cart, if the browser could store that id and unless the cart was
      opened in between; `status=paid` alone and returning from a cancelled payment keep it.
- [ ] A product that became unavailable is marked in the cart and blocks the handoff
      until removed.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-016: Live stock

**Description:** As a buyer, I want the availability I see to be current.

**Acceptance criteria:**

- [ ] Pages are served with a short shared cache (30 seconds) and an entity tag derived
      from the offer's `contentVersion`.
- [ ] In the browser, the product page and the cart re-read
      `/api/public/offer?productRef=` on load and before a handoff, and correct stock
      state and prices.
- [ ] Checkout remains the authority: a handoff that fails on stock returns the buyer to
      the cart with the message the checkout gives today.
- [ ] The project's own checks pass.

### US-017: Branding, search engines and link previews

**Description:** As an owner, I want the shop to look like my brand and to be found.

**Acceptance criteria:**

- [ ] `/brand.css` exposes the workspace's branding as CSS variables; pages use the
      logo, the dark-background logo and the favicon from workspace branding.
- [ ] Each page has a title, description, canonical address on the Storefront origin,
      Open Graph tags and, on product pages, `Product` structured data with price and
      availability.
- [ ] `/sitemap.xml` on a host that serves Storefront lists the catalogue and product
      pages; `/robots.txt` on a Studio-only host disallows everything.
- [ ] Storefront documents load no third-party script and send a content security
      policy with a per-response nonce.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### US-018: Links from the member area to the shop

**Description:** As a visitor of the workspace home, I want its offer section to lead
to the shop.

**Acceptance criteria:**

- [ ] With the built-in storefront, the anonymous home's offer cards open the product
      page on the Storefront origin, and a "Shop" link opens the catalogue.
- [ ] With an external storefront address, they open that address; with `external` and
      no address they open the checkout directly, as today.
- [ ] Cross-surface links in the web app are plain absolute links built by one helper,
      never in-app router transitions.
- [ ] The project's own checks pass.
- [ ] Verified in the running app.

### Part C: migration

### US-019: Compare the built-in storefront with a running one

**Description:** As an operator, I want proof that every address the external
storefront answers on a shop address has an answer on the built-in storefront before I
switch it.

**Acceptance criteria:**

- [ ] A script takes two origins and a list of paths (a file, or the sitemap of the
      first origin) and reports for each path: the status on both origins, the final
      address after redirects on the second, and whether the same product and price
      are present.
- [ ] The script exits non-zero on any path that answers on the first origin and has
      no answer on the second.
- [ ] The script knows no address layout and contains no workspace-specific value;
      origins and paths come from arguments.
- [ ] The project's own checks pass.

### US-020: Switch a workspace without downtime

**Description:** As an owner, I want my shop address to move to the built-in storefront
without a moment when it does not answer.

**Acceptance criteria:**

- [ ] The runbook in section 9 is published in the docs and names every step, its
      check and its rollback.
- [ ] The shop address can be verified as a custom domain while the external storefront
      still serves it.
- [ ] After the switch, every address recorded from the shop address before it leads
      to the page of the same product: directly where the built-in storefront has that
      path, otherwise through a stored redirect row the owner added or imported. Query
      parameters are preserved in both cases.
- [ ] The project's own checks pass.

## 6. Functional requirements

### Surface model

- FR-1: The system must store, per workspace, at most one domain for each of the roles
  `main`, `studio`, `member`, `storefront` and `checkout`, as a current-state row with
  append-only events.
- FR-2: The system must refuse an assignment when the domain is not verified, belongs to
  another workspace, or would make one domain the override of an account surface and of
  a public surface.
- FR-3: The system must resolve a surface origin in the order override → main domain →
  platform subdomain, using only verified domains.
- FR-4: The system must treat a verified, unassigned domain and the platform subdomain
  as the main host.
- FR-5: The system must clear the assignments of a removed domain in the same
  transaction as the removal.
- FR-6: The system must raise `MAX_CUSTOM_DOMAINS_PER_TENANT` to 6.
- FR-7: The migration must assign `main` to each workspace's current canonical domain.
- FR-8: The system must expose the surface map of the requesting host on a public,
  cacheable route (`GET /api/public/surfaces`: origin per surface, surface set of the
  host, storefront mode and external address) for the web app and for integrators.

### Links

- FR-9: Server-built links must use the surface in this table.

  | Link | Surface |
  | --- | --- |
  | Order and purchase confirmation pages, payment success and cancel addresses, sales-link addresses shown in Studio, pay links, the Meta Conversions API event source address, the origin used by provider diagnostics and the Stripe permissions probe for checkout branding, the origin the Furgonetka pickup-point map is registered for and offered on | Checkout |
  | "Go to your course", access granted, enrolment, sign-in links inside e-mails the server sends on its own (after a purchase or an enrolment), lesson, community, conversation and event notification links, digest links, marketing confirmation links, campaign links and the unsubscribe base (`/u`), support replies to a member, the workspace and contact links of subscription e-mails (`workspaceUrl`, `contactUrl`), the base address of the logo in branded e-mails, the `Sitemap:` line of the robots file and the home, course and community entries of the sitemap | Member area |
  | Team invitations, staff notifications (`/panel/sales/…`, `/panel/products/…`, `/panel/members`, `/panel/marketing`, `/panel/settings…`), payment-event rejection alerts, the order verification QR address (`/panel/orders/verify/…`, a page for staff), the Furgonetka OAuth redirect address (its callback needs the staff session and returns to `/panel/integrations`) | Studio |
  | "Back to shop", the shop link in buyer e-mails, the offer link of the access-ending subscription e-mail (`offerUrl`), storefront entries in the sitemap | Storefront (the external address when the mode is `external` and one is set; the Member area origin when it is not) |
  | The account e-mail change confirmation link, the order QR image and the sign-in and contact links of purchase e-mails, the sign-in link sent after a purchase, the confirmation link of a marketing consent given at checkout or through the API | Member area |
  | The origin the owner's browser must send to change ShipX and Furgonetka settings and to show or rotate their tracking webhook addresses | Studio |
  | Sign-in and password reset links requested on an account host (a public host serves no sign-in, FR-17) | The requesting host |
  | Stripe and e-mail provider webhook addresses, the ShipX and Furgonetka tracking webhook addresses shown in Studio | Unchanged: the platform subdomain for Stripe and e-mail providers; for ShipX and Furgonetka the canonical origin as before, which no assignment moves |

  Two rows name an address that is also registered with a provider. When an assignment
  changes the Studio origin, Studio must show the new Furgonetka OAuth redirect address
  and mark the connection as needing it registered again. When an assignment changes
  the Checkout origin, a stored pickup-point map origin that no longer matches turns
  the map off (typed pickup-point codes stay available) and Studio must show the
  integration as needing the map registered for the new address.

- FR-10: The web app must build every link to a path owned by a surface the current host
  does not serve as an absolute link through one helper.
- FR-11: The Storefront origin and the Checkout origin of a workspace must be accepted
  as checkout return origins without being listed in `checkoutReturnOrigins`. The
  5-entry limit applies to listed origins only. `/offer/<slug>` honours a `return`
  address today only on the origin of the link's own cancel return address; it must
  also honour one on the workspace's Storefront origin.
  Implemented by T-19 in `core/server/checkout-return-origins.ts`: the accepted origins
  are the listed ones plus the workspace's Storefront and Checkout origins and, only in
  `external` storefront mode, its saved external address; only `https` origins are
  kept, and the external address is dropped once another workspace registers its host.
  Every workspace gets them without a separate opt-in, and the public payment
  configuration publishes them. `/offer/<slug>` honours `return` on these workspace
  origins and on its own cancel return address's origin, not on the listed origins.

### Routing isolation

- FR-12: The server must answer document requests according to sections 4.4 and 4.5.
- FR-13: The web app must render only the routes of the host's surface set.
- FR-14: Stored redirect rows must keep answering on every host of the workspace.
- FR-15: `shop`, `p` and `cart` must become reserved redirect roots. An existing row
  under one of them keeps answering until removed, and Studio lists it as a conflict.
  No new row can be added or imported under these roots.
- FR-16: The server paths `/shop`, `/p` and `/cart`, each with its subtree, and the
  exact file `/brand.css` must be added to the forwarded prefix list and to the hosting
  rewrites, with the Caddy rules regenerated (needs the dated owner decision named in
  section 15).

### Sessions and request origins

- FR-17: A public host must not serve `/api/auth/*`, must not serve routes classified
  `session` or `auth`, must run `optional-session` routes as anonymous and must never
  set a session cookie.
- FR-18: Every route must declare the host classes it answers on; start-up must fail on
  an undeclared route.
- FR-19: The request origin check and the sign-in library's trusted origins on an
  account host must accept only the workspace's account hosts and the platform origins.
- FR-20: Session cookies must stay host-only on every custom domain, as today.
- FR-21: Test-mode checkout on a public host must require the single-use token of
  US-006.

### Headers

- FR-22: `GET /api/public/assets/:kind/:file` must send
  `Cross-Origin-Resource-Policy: cross-origin`; every other route keeps the default.
- FR-23: The content security policy must stay as decided in `CLAUDE.md` for checkout
  documents, apply to those documents on whichever host serves Checkout, and be asserted
  by tests on a separate Checkout host. Storefront documents get a policy without any
  third-party source.

### Storefront

- FR-24: With mode `builtin`, the server must render the catalogue (`/shop`, and `/` as
  defined in section 4.4), `/p/<slug>`, `/cart`, `/brand.css` and the storefront
  not-found page. On a host that serves Storefront and not Checkout, `/offer/<slug>`
  must render a sales-link page (heading, description, price, availability, "Buy") whose
  button opens `<Checkout origin>/offer/<slug>` with a `return` address on the
  Storefront origin (accepted through FR-11). On a host that serves Checkout,
  `/offer/<slug>` keeps today's behaviour.
- FR-25: On a host where the catalogue is at `/`, `/shop` must redirect to `/`.
- FR-26: Storefront pages must work without scripts for reading and navigation; the
  cart, variant choice and live stock use one small first-party script.
- FR-27: Storefront pages must read the same data as `GET /api/public/offer` and must
  not expose any field that route does not expose.
- FR-28: With mode `external`, Storefront paths must answer `404` and the Storefront
  override must not be assignable.
- FR-29: The storefront must set no cookie and load no third-party script.

### Edge and certificates

- FR-30: `/internal/domain-check` must approve configured hosts, existing one-level
  workspace subdomains and verified `tenant_domains` rows of either kind
  independently of hostile unknown-name traffic. Each replica reads a
  single-statement projection containing only workspace slugs and verified domain
  names. Requests trigger a coalesced
  refresh at most once per 30 seconds, independently of the unknown-name allowance;
  the snapshot expires absolutely 60 seconds after its read starts. With healthy
  database reads and continuing retries, a brand-new admissible name must pass
  within 60 seconds even under exhausted allowance or a cached negative answer.
  Between refreshes it may be refused if the allowance is exhausted. An idle
  replica refreshes on its next request rather than running a background timer.
  Snapshot memory is proportional to stored admissible names, not requested names.
  Single-name answers have separate bounded positive (60 seconds) and negative
  (30 seconds) caches, keyed by normalized hostname. Their absolute expiry starts
  with the request and is never extended by hits; removal or unverification must
  stop passing on every replica within 60 seconds without shared invalidation.
  A single-name answer whose read the replica started before the newest
  successful snapshot read, even within the same clock millisecond, cannot
  admit or stay cached for a name that snapshot lacks.
  Names absent from the snapshot share a PostgreSQL-backed allowance of 120
  single-name lookups per fixed 60-second window across replicas. Older-window
  claims consume spare allowance in the stored newer window without resetting it.
  Each replica coalesces same-name misses, runs at most four distinct lookups,
  queues at most 32 more, and limits total refresh/queue/lookup waiting to two
  seconds. Overflow and deadlines reject; late results cannot approve or cache.
  A timed-out request is reported once, and a denied, failed or timed-out claim
  stops further claims on that replica for the rest of its window.
  Runtime admission database work uses its own five-connection pool with bounded
  connection, statement and driver-query times. Limiter failure rejects unknown
  names for the remaining window; lookup failures reject without caching. Snapshot
  failures retain only still-fresh names, never extend expiry, and retry no more
  often than every 30 seconds. All failures are reported through the existing
  logger without hostnames. Configured hosts and unexpired positive or snapshot
  answers remain independent of these failures.
- FR-31: Adding, assigning or removing a host must require no change to edge
  configuration.
- FR-32: `strict_sni_host` and the HTTP challenge route at
  `/.well-known/together-domain-check` must stay as they are.

### Operations

- FR-33: The CLI must provide `tenant surfaces show|set|clear` and the storefront mode
  switch.
- FR-34: A scheduled reachability check must run for the host that holds the Studio
  override (new: today only pending domains are checked), store its latest result with
  the assignment and leave the domain's verified state alone. While that result is a
  failure, the platform subdomain must serve Studio.
- FR-35: The docs must be updated: custom domains, storefront integration, shop,
  security, Kubernetes routing and settings.

## 7. Security requirements

### 7.1 Sessions and cookies

Today the session cookie covers the base domain, so the platform host and every
workspace subdomain share it; the owner accepted that exposure in the checkout analytics
and parcel-locker decisions in `CLAUDE.md`. A verified custom domain is already a
host-only credential world. This PRD keeps both facts and adds:

- A public host has no sign-in endpoint and no session-reading route, so it cannot hold
  or use a session, whatever cookies a browser sends it (FR-17).
- Two custom hosts of the same workspace are often sibling subdomains, which browsers
  treat as the same site. Cookie rules alone therefore do not separate them; the request
  origin check does. It must stop treating all verified domains of a workspace as one
  group and accept only account hosts on account routes (FR-19).
- The checkout documents are the only ones that may load vendor code (analytics on the
  success document, the parcel-locker map on the form documents). When Checkout has its
  own domain, that code runs on a host with no session and outside the account hosts'
  accepted origins. This is the recommended set-up for an owner who wants vendor scripts
  away from staff sessions, and the settings card says so.
- On the platform subdomain and on a main domain that serves everything, behaviour and
  the accepted risk are unchanged.
- Each account host is its own sign-in: a person who uses Studio and the Member area on
  two addresses signs in twice, registers a passkey per address and cannot use Google
  sign-in on a custom domain. This matches
  [what changes for members](../docs/custom-domains.md#what-changes-for-members) today.
  A one-time sign-in handoff between the two account hosts is a later slice (backlog
  phase 7).

### 7.2 API host classes

Every API route declares where it answers:

| Class | Answers on | Examples |
| --- | --- | --- |
| `any` | Every host of the workspace | Public reads (offer, navigation, payment config, sales links, image assets, surfaces), the public checkout routes (`/api/public/checkout/coupon`, `/session`, `/session-status`), health |
| `checkout` | Hosts that serve Checkout | Direct sales-link checkout, test-mode token exchange (US-006), analytics consent |
| `account` | Account hosts | Sign-in, every `session` and `auth` route |
| `platform` | Every host (D12, proposed) | Provider webhooks, operator and scheduler routes |

The `platform` row is D12, proposed by the pull request of backlog task T-10 and
awaiting the owner's dated approval at the promotion to `main`. It replaces the rule
that `platform` routes answer only on the platform host and the platform subdomain.
Revert: "revert D12 → platform routes only on platform addresses", after reissuing
provider webhook addresses on the platform subdomain.

The public checkout routes stay in `any` because an external storefront calls them on
the workspace address it already uses. Every address in their answers is built for the
Checkout origin (FR-9), and a `checkoutPath` opened on a host without Checkout is
redirected there (section 4.5). On a public host they run as anonymous (FR-17).

Version 1 does not split the API between Studio and Member area hosts: both are account
hosts, and the capability matrix keeps deciding what a person may do.

### 7.3 Cross-origin reads and resource policy

- The built-in storefront reads the offer and images from its own host, so it needs no
  cross-origin permission.
- The public shop JSON routes keep answering any origin without credentials, for
  external storefronts.
- The public image route gets `Cross-Origin-Resource-Policy: cross-origin` (FR-22). The
  files are public by definition; the route already answers anonymous requests on every
  host of the workspace.
- No route gains credentialed cross-origin access.

### 7.4 Content security policy

- The checkout analytics and parcel-locker rules are tied to document kinds, not to
  hosts, and stay unchanged (FR-23).
- `form-action` on Storefront documents is `'self'` plus the Checkout origin, computed
  per response as the marketing sign-up redirect origin is today.
- Storefront documents send `frame-ancestors 'none'` and no third-party source.

## 8. Edge, DNS and TLS

- Verification is unchanged: `TXT` at `_together.<domain>` proves ownership. In `dns`
  mode a signed HTTP challenge on port 80, sent to the address the name resolves to,
  proves routing; the `CNAME` to the operator's target (or the apex `A` record) is the
  setup instruction and its value is not compared. Every host of a workspace, whatever
  its role, is verified the same way and shown with the same status chips.
- A role is assigned only after verification. Verification does not depend on a role.
- The catch-all HTTPS site in `Caddyfile` already serves every admitted name. With
  FR-30 the admission check is safe for more names. No per-workspace site block and no
  extra deployment is needed for a shop.
- A workspace may hold 6 domains: main, four overrides and one spare, which is what a
  migration needs while an old and a new address coexist.
- Certificates are per host. Hosts under one registrable domain share the certificate
  authority's weekly quota for that domain; 6 hosts are far below it.
- Apex handling is unchanged: in `dns` mode an apex is the apex of its DNS zone and uses
  the operator's `A` record when one is configured; in `manual` and `vercel` modes it
  is a two-label name.

## 9. Migration plan

### 9.1 Every workspace (no action by the owner)

1. Release the surface model with `main` assigned to today's canonical domain (FR-7).
   Nothing changes for any host or link.
2. Release routing isolation. With no overrides, every host still serves everything.
3. Release the built-in storefront with the mode set by the migration (US-012).
   Workspaces that list checkout return origins are treated as having their own
   storefront and get `external`; all others get `builtin` and gain `/shop`, `/p/<slug>`
   and `/cart` on their existing address. `/` is unchanged for them.

### 9.2 A workspace that replaces an external storefront on its shop address

The steps assume an installation whose edge routes the shop address to an external
storefront and every other admitted name to Together, as the catch-all site in
`Caddyfile` does. How an operator's edge is configured and released is specific to the
installation and stays outside this repository; step 5 names only what has to change.

1. **Prepare.** In Studio, add the shop address as a custom domain while the external
   storefront keeps serving it. Publish the `TXT` record. When the routing record
   already points at the same edge and that edge proxies the challenge path on public
   HTTP to Together ([routing](../docs/kubernetes.md#routing)), verification completes
   without touching the shop. If the route for the shop address answers that path
   itself, send the path to Together first.
2. **Shadow.** Switch the mode to `builtin` without assigning the Storefront override.
   The built-in storefront now answers on the workspace's main address under `/shop`.
   The shop address is still served by the external storefront.
3. **Compare.** Run the comparison script (US-019) between the shop address and the
   main address. For every path that has no answer on the built-in storefront, add or
   import a stored redirect row to the built-in page of the same product. On an edge
   that forwards only the prefix list, such a row answers ordinary browser requests
   only under a forwarded prefix (forwarded prefixes in `CLAUDE.md`). A row cannot be
   stored under the reserved roots `shop`, `p` and `cart` (FR-15): an old address there
   that is not a built-in page answers `404`, and the runbook lists such addresses for
   the owner before the switch. Check a test-mode purchase from the built-in cart.
4. **Assign.** Assign the shop address as the Storefront override. Together now treats
   it as the Storefront origin for links; the edge still routes the address to the
   external storefront, which keeps working because the checkout accepts the Storefront
   origin as a return origin (FR-11).
5. **Switch (operator).** Change the edge so that the shop address reaches Together
   instead of the external storefront. DNS does not change, the edge keeps the
   certificate it holds for the name or issues one on demand because the domain is
   verified, and requests in flight finish on the old upstream.
6. **Verify.** Run the comparison script against a saved result of step 3, open one
   sample of the recorded links, complete one test-mode purchase.
7. **Roll back if needed.** Restore the previous edge route; the external storefront is
   still running. Nothing in Together has to change for the rollback.
8. **Retire.** After 14 days without a rollback, the external storefront can be shut
   down.

Why existing links survive: the built-in storefront has its own address layout
(section 4.4), chosen for Together and independent of any external site. An address of
the external storefront that the built-in one does not answer is covered by a stored
redirect row, which is workspace data, answers on every host of the workspace (FR-14)
and keeps the query string. The platform never learns the layout of the old site.

### 9.3 A workspace with an external storefront it keeps

Nothing to do. The mode is `external`. The owner may store the storefront's address so
that "Back to shop" and e-mail links use it, and may remove it from
`checkoutReturnOrigins` because it is accepted implicitly.

## 10. Non-goals

- No search, filters, category trees, attribute facets or product comparison in the
  storefront (shop scope boundary of 2026-12-21).
- No page builder, custom templates, custom CSS or custom HTML for the storefront.
  Branding comes from workspace branding.
- No third-party scripts on storefront pages (no analytics pixel on the catalogue or
  product pages). The checkout analytics decision stays as it is; extending it needs a
  new dated owner decision.
- No shared session between hosts and no single sign-on in the first version.
- No separate API permission split between Studio and Member area hosts.
- No change to how provider webhooks are addressed.
- No per-surface language, currency or product selection.
- No blog, content pages or navigation editor for the storefront.
- No change for external storefronts: the public interfaces they use stay supported.
- No wildcard certificates and no DNS provider integrations.
- No implementation in this PRD's pull request.

## 11. Design considerations

- The storefront has a catalogue grid, a product page with gallery and variant picker,
  a cart drawer or page, and sold-out and low-stock labels.
- Copy lives in `*.en.ts` and `*.pl.ts` files next to the server pages, as the
  sales-link page does.
- The Surfaces card reuses the Addresses settings layout and the domain status chips.
  The irreversible-looking changes (moving Studio or the Member area) use the
  "What will happen" list pattern from the refund dialog.
- New screens and server pages need visual baselines from the CI capture.

## 12. Technical considerations

- **Rendering.** The storefront is rendered by the server (`apps/server`) as complete
  HTML, following `direct-sales-link-page.ts`. Catalogue reads go through a use-case
  that returns the public offer; the route layer only maps and renders.
- **Edges.** On the Kubernetes edge every request reaches the server, so the tables in
  section 4 are enforced there. On an edge that serves the web app document statically
  and forwards only the prefix list (`vercel.json`), the web app enforces the surface
  set (US-004) and the forwarded prefixes carry the storefront paths (FR-16).
  The static edge still answers `/` with the static web-app document because
  the filesystem takes precedence over rewrites. A root rewrite alone does not
  deliver the dedicated-host catalogue. T-22 adds no root mechanism: server
  environment validation refuses the built-in storefront on that edge. The web app must not replace `/` with
  `/shop`, which would loop with FR-25. T-20 adds no root-routing mechanism;
  its [proposed dated decision](../CLAUDE.md#storefront-forwarded-paths-2026-12-22-proposed-for-owner-approval-at-promotion)
  remains pending the owner's approving review at promotion.
- **Layering.** Surface types and rules belong in `core/domain`; resolution in
  `core/server`; the public surfaces route in `core/contract`; storage in `adapters/db`;
  guards and pages in `apps/server`; the link helper and route filtering in `apps/web`.
- **Caching.** Surface assignments are read on every request. Cache them in the process
  for at most 60 seconds, the lifetime of the one process-wide surface state cache
  today (`CACHE_TTL_MS` in `core/server/surface-origin.ts`), and invalidate on change in the same
  process.
- **Inventories.** New routes change the public route manifest, the request origin
  policy table, the permission inventory and the route table doc. A new environment
  variable is not expected.
- **Tenant neutrality.** No workspace name or address enters the repository; migration
  inputs are arguments, environment values or workspace data.
- **Passkeys.** The relying party stays per host. A shared relying party for sibling
  hosts needs public-suffix data the core does not carry.

## 13. Delivery plan

Each task is one pull request against `staging`. The full list with scope, dependencies
and completion checks is in
[the backlog](backlog-builtin-storefront-and-surface-domains.md).

| Phase | Outcome | Owner sees after merge | Needs |
| --- | --- | --- | --- |
| 0 | Decision record, public image resource policy, certificate check caching | A page on another origin can embed public product images | Owner approval of the decision record |
| 1 | Surface model, resolver, links by surface | Nothing visible; links unchanged | Migration number |
| 2 | Routing isolation, public hosts without sessions, test-mode token | Nothing visible without assignments | Independent security review of the request origin change |
| 3 | Surfaces card in Studio, CLI, recovery path, docs | An owner assigns a domain to a surface | — |
| 4 | Built-in storefront and its mode switch | Every workspace in `builtin` mode has `/shop` | Migration number; dated owner decision for the forwarded paths (section 15) |
| 5 | Cross-surface links in the web app and offer section | "Shop" links from the home page | — |
| 6 | Comparison script, runbook, rehearsed switch | A documented and tested way to move a shop address to Together | — |
| 7 | Later: sign-in handoff between account hosts; storefront analytics proposal | One sign-in for Studio and Member area | New PRD section, approved by the owner; security review of the handoff; owner decision (D9) |

## 14. Success metrics

- A new workspace with one published product has a public catalogue with zero operator
  actions.
- Adding a shop needs no edge or deployment change.
- The rehearsed switch (backlog T-31) completes with zero failed requests on the shop
  address, and every address recorded before it answers with the same product after it.
- A sign-in on an account host never produces a signed-in response on a public host
  (asserted by an end-to-end test on every release).
- The storefront's product page answers in under 300 ms at the server for a warm cache
  and transfers less than 100 kB before images.

## 15. Decisions taken for the owner

- D1. The built-in storefront is rendered by the Together server as HTML (alternatives:
  routes in the web app; a separate storefront service shared by all workspaces).
  Why: fast and readable by crawlers without scripts, no session-aware code on a shop
  address, works for self-hosted installs with no extra container, and the server
  already renders pages this way. Revert: "revert D1 → web app routes".
- D2. Two host classes instead of four: account hosts (Studio, Member area) and public
  hosts (Storefront, Checkout). One domain may not override surfaces of both classes
  (alternative: any combination). Why: it gives the guarantee that a shop address cannot
  hold a session, with one simple rule. Revert: "revert D2 → any combination".
- D3. Separate sign-in per account host in the first version; a one-time handoff later
  (alternatives: handoff now; a shared parent-domain cookie). Why: this is today's
  custom-domain behaviour, and a parent-domain cookie needs public-suffix data and would
  reach the shop address. Revert: "revert D3 → handoff in phase 3".
- D4. `/panel` answers `404` on public hosts and redirects to Studio from other account
  hosts (alternatives: redirect everywhere; `404` everywhere). Why: the shop address
  never advertises Studio, while staff on the member address still get there. Revert:
  "revert D4 → redirect everywhere".
- D5. On a host shared with the Member area the catalogue is at `/shop` and `/` stays
  today's home; on a host that serves Storefront without the Member area the catalogue
  is `/` (alternative: the catalogue replaces the anonymous home everywhere). Why: no
  workspace loses its current home page, and a dedicated shop address shows the
  catalogue at its root. Revert: "revert D5 → catalogue at / everywhere".
- D6. Storefront mode has two values, `builtin` and `external`; existing workspaces with
  checkout return origins start as `external`, all others as `builtin` (alternatives:
  `builtin` for everyone; off for every existing workspace). Why: nobody with their own
  storefront gets a second public shop, and everyone else gets one at once. Revert:
  "revert D6 → off for existing".
- D7. The custom domain limit rises from 3 to 6 (alternatives: 5, 10). Why: main, four
  overrides and one spare for a migration. Revert: "revert D7 → 10".
- D8. A verified domain without an assignment behaves like the main host (alternative:
  it redirects to the main domain). Why: no behaviour change for workspaces with several
  domains today. Revert: "revert D8 → redirect aliases".
- D9. No third-party scripts on storefront pages in the first version (alternative:
  extend the checkout analytics decision to product pages). Why: the existing decision
  limits vendor code to checkout documents. Revert: "revert D9 → analytics on product
  pages".
- D10. A signed-in buyer is anonymous on a separate Checkout host and types their
  e-mail address (alternative: hand the session over). Why: purchases are matched by
  e-mail address already, and the checkout host stays free of sessions. Revert:
  "revert D10 → session handoff to checkout".
- D11. The backlog is a file next to this PRD, and tasks are not opened as GitHub issues
  (alternative: one issue per task). Why: feature plans in this repository live in
  `tasks/`; issues are used for defects and CI. Revert: "revert D11 → issues".
- D12 (proposed by the pull request of backlog task T-10, awaiting the owner's dated
  approval at the promotion to `main`; it replaces the rule that `platform` routes answer
  only on the platform host and the platform subdomain). `platform` routes answer on
  every host of the workspace, as today. Why: ShipX and Furgonetka webhook
  addresses are issued on the canonical origin, which can be a custom domain, and
  scheduler calls use the deployment or cluster host; these routes authenticate with a
  signature, a path token or a secret, never a session, and on a public host they run
  without cookies. Revert: "revert D12 → platform routes only on platform addresses",
  after reissuing those webhook addresses on the platform subdomain.

Open, needs the owner (nothing else waits on it):

- A dated owner decision in `CLAUDE.md` for the new forwarded paths `/shop`, `/p` and
  `/cart` (each with its subtree) and the exact file `/brand.css` (FR-16); the text
  ships as a [proposal](../CLAUDE.md#storefront-forwarded-paths-2026-12-22-proposed-for-owner-approval-at-promotion)
  and approval is asked for on the promotion pull request to `main`. The same proposal
  covers FR-11, already implemented by T-19: every workspace publishes and accepts its
  own Storefront and Checkout origins, and in `external` mode its saved external
  storefront address, as checkout return origins without a separate opt-in; only the
  workspace owner saves that address.
