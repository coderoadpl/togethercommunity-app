# Backlog: Built-in storefront and per-surface domains

Task list for
[PRD: Built-in storefront and per-surface domains](prd-builtin-storefront-and-surface-domains.md).
User stories (`US-…`), requirements (`FR-…`) and decisions (`D…`) refer to that file.

## How to read this list

- Each task is one pull request against `staging`, reviewed locally first.
- Phases are ordered. Inside a phase, tasks are ordered; a task may start when the
  tasks in its "After" column are merged.
- Every task ends with the project's own checks passing. Tasks that change a screen or a
  server-rendered page are also verified in the running app and need visual baselines
  from the CI capture.
- Migration numbers come from the release coordinator.
- A task marked **Done** is merged into the integration branch.
- "Owner" in the "Needs" column means a step only the owner can take; everything else
  proceeds without waiting.

## Summary

| Phase | Tasks | Outcome |
| --- | --- | --- |
| 0. Groundwork | T-01 – T-03 | Decision record, public image resource policy, certificate check caching |
| 1. Surface model | T-04 – T-08 | Assignments stored, origins resolved, links built per surface |
| 2. Isolation | T-09 – T-14 | Each host serves its surfaces only; public hosts hold no session |
| 3. Owner controls | T-15 – T-18 | Surfaces card, CLI, recovery path, docs |
| 4. Built-in storefront | T-19 – T-26 | Catalogue, product page, cart, stock, branding, mode switch |
| 5. Cross-surface links in the web app | T-27 – T-28 | Home page and Studio link to the right address |
| 6. Migration | T-29 – T-32 | Comparison script, runbook, rehearsed switch, runbook follow-up |
| 7. Later | T-33 – T-35 | Sign-in handoff, storefront analytics proposal, passkeys of removed domains |

## Phase 0: groundwork

| # | Task | Done when | After | Needs |
| --- | --- | --- | --- | --- |
| T-01 | **Done (#720).** Decision record [`docs/decisions/2026-12-22-surface-domains-and-storefront.md`](../docs/decisions/2026-12-22-surface-domains-and-storefront.md) with D1–D11 | The record is merged and linked from `CLAUDE.md`; no behaviour changes | — | Owner: approve the record on the pull request that promotes it to `main` |
| T-02 | **Done (#721).** `Cross-Origin-Resource-Policy: cross-origin` on `GET /api/public/assets/:kind/:file` (US-011, FR-22) | A test asserts the header on the asset route and the default on two other routes; the storefront integration doc says that a page on another origin can embed images from the public asset route | — | — |
| T-03 | **Done (#730).** Cache and limit `/internal/domain-check` (US-010, FR-30) | Positive answers cached 60 s, negative 30 s; unknown-name lookups limited globally; a removed domain stops passing within 60 s; tests cover the cached window after a removal and an exhausted global limit, under which configured hosts and cached positive answers still pass; the known limit in the Kubernetes doc is rewritten | — | — |

## Phase 1: surface model

| # | Task | Done when | After | Needs |
| --- | --- | --- | --- | --- |
| T-04 | **Done (#725).** Domain types and rules in `core/domain`: surface keys, roles, host classes, assignment validation, path ownership table (US-001, FR-1, FR-2, D2) | Table tests cover the validation rules and every row of the path ownership and wrong-host tables in sections 4.4 and 4.5 of the PRD | T-01 | — |
| T-05 | **Done (#728).** Storage: assignment projection and append-only events, repository port and adapter, migration that assigns `main` to today's canonical domain (US-001, FR-5, FR-7) | The migration SQL is additive (new tables and rows only, nothing dropped or rewritten) and has its matching migration journal entry; a test proves every workspace with a verified domain resolves the same canonical origin before and after | T-04 | Migration number |
| T-06 | **Done (#731).** `resolveSurfaceOrigin` and `surfacesServedBy` in `core/server`, with a 60-second per-workspace cache (US-002, FR-3, FR-4) | Table test over the examples in section 4.2; single-tenant mode covered; the [temporary canonical-domain bridge decision of 2026-12-22](../docs/decisions/2026-12-22-surface-domains-and-storefront.md#implementation-decision-of-2026-12-22-temporary-canonical-domain-bridge) records `override → main → legacyDomain → platform subdomain` when there are no assignments, preserving first-verification behaviour until T-15 defines the policy and removes the bridge; table coverage pins the main-removal asymmetry: next canonical domain with no remaining assignment, platform fallback for surfaces without an override when any assignment remains | T-05 | — |
| T-07 | **Done (#745).** Move every server-built link to a surface (US-003, FR-9): order fulfilment, enrolment and access e-mails, refunds, stock alerts, team invites, erasure requests, support, Stripe confirmation links, payment-event rejection alerts, subscription payment-failed and access-ending e-mails, the logo address in branded e-mails, the order verification QR address (a Studio page), provider diagnostics and the Stripe permissions probe, the Furgonetka OAuth redirect address and pickup-point map origin, the Meta Conversions API event source address, member notification links, campaign and unsubscribe links, the `/panel/marketing` link, crawler files (canonical origin today), and the checkout success and cancel addresses, sales-link pages, the pickup-point map offer in the payment config, magic links and marketing confirmation links (request host today, `authLinkBaseUrl`) | The pull request lists the result of a fresh search for callers and adds an FR-9 row for any caller the table does not name; `resolveTenantOrigin`, `createTenantOriginResolver` and `authLinkBaseUrl` have no caller outside the surface module and a test fails on a new one; Studio shows the Furgonetka connection as needing a new registration when its Studio or Checkout origin changed; each call-site group has a test with four different surface hosts; callers must build one long-lived resolver dependency object and call `invalidateSurfaceOrigins` with that object after the commit of every assignment or domain change; assignment changes, domain verification and domain removal invalidate the cache in the process that commits them, and other processes see a change within at most 60 seconds | T-06 | — |
| T-08 | **Done (#750).** Raise the custom domain limit to 6 (FR-6, D7) | Limit, error text, Studio copy and the custom domains doc agree | T-05 | — |

## Phase 2: isolation

| # | Task | Done when | After | Needs |
| --- | --- | --- | --- | --- |
| T-09 | **Done (#743).** Public route `GET /api/public/surfaces` and its client method (FR-8) | Route in the contract, public route manifest, route table and inventories; cacheable with `Vary: Host`; CLI can print it | T-06 | — |
| T-10 | **Done (#749).** Host class on every API route with a start-up coverage check (US-005, FR-17, FR-18) | Every route declares `any`, `checkout`, `account` or `platform`; start-up fails on an undeclared route; public hosts answer `404` on `account` routes and on `/api/auth/*` and run `optional-session` routes as anonymous whatever credential the request carries; the public checkout routes answer on every host of the workspace; the playwright-core end-to-end suite covers sign-in and one account request on an account host and the `404` on a public host; callers must build one long-lived resolver dependency object and call `invalidateSurfaceOrigins` with that object after the commit of every assignment or domain change; assignment changes, domain verification and domain removal invalidate the cache in the process that commits them, and other processes see a change within at most 60 seconds | T-06 | — |
| T-11 | **Done (#751).** Surface-aware request origin check and trusted origins (US-005, FR-19, FR-20) | Account routes accept account hosts and platform origins only; tests cover sibling subdomains of one workspace; cookies stay host-only on custom domains; the playwright-core end-to-end suite covers an accepted and a rejected request origin for a signed-in session | T-10 | Independent security review before merge |
| T-12 | **Done (#747).** Server document guard for sections 4.4 and 4.5 (US-004, FR-12, FR-14, D4) | Table test for override host, main host, alias and platform subdomain; a workspace with no assignment answers every current route as before; stored redirect rows still answer on every host; a checkout document on a separate Checkout host carries the content security policy decided in `CLAUDE.md` (FR-23) | T-06 | — |
| T-13 | **Done (#752).** Web app renders only the host's surfaces (US-004, FR-13) | Route tree is filtered by the surface set from T-09; other paths show the not-found screen, except `/` on a Studio host without the Member area or the Storefront, which moves to `/panel`; Storybook and page fixtures updated | T-09 | — |
| T-14 | **Done (#754).** Test-mode purchase token for a separate Checkout host (US-006, FR-21) | Single-use, 10-minute token minted in Studio and redeemed on the Checkout host; live mode without it; same-host behaviour unchanged; the playwright-core end-to-end suite covers a test-mode purchase started in Studio and completed on a separate Checkout host | T-10 | — |

## Phase 3: owner controls

| # | Task | Done when | After | Needs |
| --- | --- | --- | --- | --- |
| T-15 | **Done (#744).** Use-cases and routes to read and change assignments, with capability checks and events (US-001, US-007) | Permission inventory and route inventories updated; validation and authorization errors mapped; define the first-verification and main-domain-removal policy, then remove T-06's [temporary canonical-domain bridge](../docs/decisions/2026-12-22-surface-domains-and-storefront.md#implementation-decision-of-2026-12-22-temporary-canonical-domain-bridge) and replace its asymmetry test (before this task, main removal selected the next canonical domain with no remaining assignment, but the platform subdomain for surfaces without an override when any assignment remained); callers must build one long-lived resolver dependency object and call `invalidateSurfaceOrigins` with that object after the commit of every assignment or domain change; assignment changes, domain verification and domain removal invalidate the cache in the process that commits them, and other processes see a change within at most 60 seconds | T-05 | — |
| T-16 | **Done (#748).** CLI `tenant surfaces show`, `set`, `clear`; smoke coverage (US-008, FR-33) | The smoke run sets and clears an assignment on a fixture workspace and asserts exit codes | T-15 | — |
| T-17 | **Done (#760).** Surfaces card in Settings → Addresses with the resolved-address preview and the "What will happen" list (US-007) | English and Polish copy; visual baselines; verified in the running app with two verified domains | T-15, T-13 | — |
| T-18 | **Done (#764).** Scheduled reachability check for the Studio override host (new; today only pending domains are checked), Studio recovery path on the platform subdomain and the banner (US-009, FR-34) | The check stores its latest result with the assignment and never changes the verified state; with a failing Studio override the platform subdomain serves `/panel`; with a healthy one it redirects, or answers `404` when the Member area has its own domain too; the banner has English and Polish copy and a visual baseline; in `manual` and `vercel` modes the operator CLI path is documented | T-12, T-17 | — |

After T-18 an owner can run Studio, the Member area and the Checkout on separate
addresses. Docs to update with T-17: custom domains, settings, security.

## Phase 4: built-in storefront

| # | Task | Done when | After | Needs |
| --- | --- | --- | --- | --- |
| T-19 | **Done (#746, merged through #747).** Workspace setting `storefront` (`mode`, external address) with its switch in Studio (Settings → Addresses, Storefront row), migration by `checkoutReturnOrigins`, implicit return origins (US-012, FR-11, FR-28, D6) | Setting in domain, contract, CLI and shop manifest; the Studio switch has English and Polish copy and visual baselines and is verified in the running app; the migration sets `external` only where return origins exist; Storefront and Checkout origins and the external address pass the return check without being listed, also on `/offer/<slug>`, which today honours `return` only on the origin of the link's own cancel return address; the storefront integration doc, which says `/offer/<slug>` takes no `return`, is corrected; tests prove that a Storefront, Checkout or external address of one workspace is rejected as a return origin for another workspace | T-06 | Migration number |
| T-20 | **Done (#727).** Forwarded paths `/shop`, `/p` and `/cart` (each with its subtree) and the exact file `/brand.css`; reserved redirect roots `shop`, `p`, `cart`; hosting rewrites and regenerated Caddy rules (FR-15, FR-16) | Forwarded-path test, generated rules and docs agree; existing rows under the new roots are listed as conflicts in Studio | T-01 | Owner: dated decision text in `CLAUDE.md`, proposed; approve it on the pull request that promotes it to `main` |
| T-21 | **Done (#757).** Storefront page shell: layout, `/brand.css`, English and Polish copy, not-found page, content security policy without third-party sources (US-017, FR-23, FR-26, FR-29) | A page renders for a fixture workspace with scripts disabled; no cookie and no third-party request | T-20, T-12 | — |
| T-22 | **Done (#766).** Catalogue at `/shop` and at `/` on a dedicated shop host, empty state (US-013, FR-24, FR-25, D5); stored covers, logo and favicon answered from the request host | Reads the public offer through a use-case; exposes no field the public offer route does not; serves only images the storefront pages show; visual baselines | T-21, T-19 | — |
| T-23 | **Done (#770).** Product page `/p/<slug>` with gallery, variants, quantity, "Buy now" and the sold-out state (US-014) | Variant choice works with and without scripts; handoff address matches the hosted checkout's parameters | T-22 | — |
| T-24 | **Done (#773).** Cart in browser storage and handoff to the hosted cart checkout (US-015) | Limits of 20 lines and 200 units enforced; a return with `status=paid` and the id of the checkout link followed last in that browser empties the cart, if the browser could store that id and unless the cart was opened in between; `status=paid` alone keeps it | T-23 | — |
| T-25 | **Done (#777).** Live stock: private browser cache of 30 seconds, entity tag from `contentVersion` and the rendered page, browser re-read on the product page and in the cart, return to the cart when the checkout refuses an order for lack of stock (US-016). The shared cache US-016 asks for is replaced for now by that private browser cache, because D9 requires a nonce per response; a shared copy waits for the owner's decision on D9: a hash-based policy on cached pages, a nonce shared by cached copies, or no shared copy | A stock change in Studio shows on an open product page after a reload within 30 seconds and blocks the handoff at once | T-23 | — |
| T-26 | **Done (#771).** Sales-link page on a shop host, sitemap, robots, structured data and link previews (US-017, FR-24) | `/offer/<slug>` renders the presentation page on a host without Checkout and keeps the handoff on a host with it; sitemap lists storefront pages on the Storefront origin | T-22 | — |

After T-26 every workspace in `builtin` mode has a shop. Docs to update with T-26: shop,
storefront integration (built-in and external side by side), sales links.

## Phase 5: cross-surface links in the web app

| # | Task | Done when | After | Needs |
| --- | --- | --- | --- | --- |
| T-27 | **Done (#761).** One link helper for cross-surface navigation; Studio ↔ Member area switch, checkout buttons and "View shop" use it (US-018, FR-10) | A test fails when a route owned by another surface is linked with an in-app transition | T-13 | — |
| T-28 | **Done (#769).** Anonymous home offer section links to the storefront by mode (US-018) | Built-in: product page and "Shop"; external with address: that address; external without address: checkout as today | T-27, T-22 | — |

## Phase 6: migration

| # | Task | Done when | After | Needs |
| --- | --- | --- | --- | --- |
| T-29 | **Done (#772).** Comparison script for two storefront origins and a list of paths (US-019) | Reports status on both origins, the final address and the product and price per path; non-zero exit on a path with no answer on the second origin; no address layout and no workspace value in the repository | T-26 | — |
| T-30 | **Done (#774).** Runbook in the docs for section 9.2 of the PRD, with checks and rollback per step (US-020, FR-35) | The runbook is linked from the Kubernetes and storefront integration docs | T-29 | — |
| T-31 | **In review (#822).** Rehearsal of the runbook in a test installation with a fixture workspace and a stand-in external storefront. Steps 1–7 passed and the result is [recorded in the runbook](../docs/storefront-switch-runbook.md#rehearsal-record). The first switch, the first rollback and the second switch had no failed request; the second rollback had two in each of two passes, so the zero-failure criterion is met for the runbook's own sequence and not for every edge reload (gap 11 there) | Steps 1–7 of the runbook pass with zero failed requests on the shop address; every address recorded before the switch answers with the same product after it; the result is recorded in the runbook | T-30 | — |
| T-32 | **In review (#822).** Runbook and comparison script follow-up after the rehearsal: every gap found in T-31 is closed, except gap 11: whether single failed requests during an edge reload are acceptable is the operator's decision. The comparison script needed no change | The runbook has a check and a rollback for each step that failed or was unclear in T-31; the comparison script handles every kind of answer the rehearsal met (direct page, redirect row, missing) | T-31 | — |

**Phase 6 closure gate.** After T-32, Phase 6 closes only when every separately
deployed storefront workload and its deployment definitions are removed from
the installation, the edge runs the Caddy configuration shipped with the
application release with no route to a separately deployed storefront, and live
sales on every migrated shop continued without interruption during its switch
([owner decision of 2026-12-22](../docs/decisions/2026-12-22-surface-domains-and-storefront.md#owner-decisions-of-2026-12-22-separately-deployed-storefronts)).
The switch and the retirement of each shop are operator steps outside
T-29–T-32 and need the installation owner's explicit go-ahead for each shop.

## Phase 7: later

| # | Task | Done when | After | Needs |
| --- | --- | --- | --- | --- |
| T-33 | One-time sign-in handoff between the account hosts of a workspace (D3) | Specified in a PRD addition first: single-use, short-lived, top-level navigation only, never to a public host; the addition names the playwright-core end-to-end coverage of the handoff and of a replayed token | T-18 | Security review; owner approval of the addition |
| T-34 | **Done (#763).** Proposal: analytics on storefront product pages (D9). Written: [`docs/decisions/2026-12-24-storefront-analytics-proposal.md`](../docs/decisions/2026-12-24-storefront-analytics-proposal.md); decision pending | A dated decision proposal in the style of the checkout analytics decision | T-26 | Owner: accept or reject the proposal on the pull request that promotes it to `main`; D9 stays in force until then |
| T-35 | **Done (#753).** Passkeys bound to a custom domain that was removed, is no longer verified or belongs to an inactive workspace: they are listed as no longer working on every host that serves the list and can only be deleted there; a domain removed and added again keeps its earlier passkeys unusable | Either the Security panel lists them for deletion only (no sign-in, no rename) on the workspace's other account hosts, or passkeys are bound to the domain record and removed with it; the security doc's paragraph on such passkeys is rewritten to match; a test covers a removed domain's passkey | — | Independent security review before merge |

## Checks every task repeats

- Documentation changes: `pnpm run doc-lint`, `pnpm run language-lint`,
  `pnpm run tenant-neutral-lint` and the config-regression run.
- A new route: the public route manifest, the request origin policy table, the
  permission inventory and the route inventory tests.
- A change under `core/server` or `apps/server`: `pnpm run permissions:check`.
- A new screen or server page: visual baselines from the CI capture, opened as a draft
  pull request first.
