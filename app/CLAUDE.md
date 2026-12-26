# together — rules for agents

Together PoC on the strictly layered full-stack TypeScript foundation (§3 of the
architecture spec is normative).

## Language of repository artifacts

This is a public repository. Everything that lands in it or on GitHub is written in
**English**: code, identifiers, comments, commit messages, pull request titles and
bodies, review comments, issue text, workflow output (bot comments, deployment
descriptions), docs. English is the product default. Polish is allowed only in
`apps/web/src/i18n/pl.ts`, `*.pl.ts` translation dictionaries, official KSeF/FA(3)
XSD schemas, immutable SQL migrations, `CLA.md`, and legally required Polish
invoicing/VAT wording. Tests, fixtures, stories, scripts, and seed content use English. Commits and pull requests carry
no tool or session attribution (no generated-by footers, no session links); the
provenance trail lives in the private notes.

## Shop scope boundary

Before proposing or adding a shop or e-commerce feature, read
[`app/docs/decisions/2026-12-21-shop-scope-boundary.md`](docs/decisions/2026-12-21-shop-scope-boundary.md), the canonical dated owner decision for the built-in shop's scope and non-goals.

## Surface domains and the built-in storefront

Before building per-surface domains, host isolation or the built-in storefront,
read [`app/docs/decisions/2026-12-22-surface-domains-and-storefront.md`](docs/decisions/2026-12-22-surface-domains-and-storefront.md):
decisions D1–D11 and the proposed D12 of the
[PRD](tasks/prd-builtin-storefront-and-surface-domains.md), the migration of
separately deployed storefronts with the Phase 6 closure criterion, and the
questions still open. The owner approves it on the pull request that promotes
it to `main`; its status line says whether that has happened. Changing a
decision needs a new dated owner decision. Analytics on storefront pages:
[`app/docs/decisions/2026-12-24-storefront-analytics-proposal.md`](docs/decisions/2026-12-24-storefront-analytics-proposal.md)
is a proposal awaiting the owner; D9 stays in force until it is accepted.

## The two gates

- `pnpm run check` = `typecheck` + `typecheck:islands` + `lint` + `lock-lint` +
  `license-lint` + `migration-lint` + `tenant-scope-check` + `tenant-neutral-lint` +
  `depcruise` + `knip` + `doc-lint` + `language-lint` + `test` —
  the **static** gate.
  Its PostgreSQL suites refuse to start without an exported `DATABASE_URL`; Vitest does not load `.env`.
- `pnpm run smoke` = the **runtime** gate: it verifies the installed dependency
  tree matches `pnpm-lock.yaml`, drops+recreates an isolated
  `together_smoke` database (never touches your dev-seeded data), migrates
  and seeds it, boots the real server (`entry.node.ts`) on an ephemeral port and
  drives health → sign-in → products → simulated purchase → magic-link sign-in
  through the CLI, asserting taxonomy exit codes (including unauthorized =
  exit 3), then learning, M2M enrollment, community, messaging, spaces, events,
  and anonymous public flows. It also verifies canonical reseeding.
  Assumes `pnpm run db:up`.

**Done = `check` green AND `smoke` green.** Static-green is not done; the app
must actually run. Do not weaken lint rules to make either green.
Set `E2E_ALLOW_REMOTE_DATABASE_RESET=true` only for disposable CI database
servers; local runs should use the default local Postgres target.

The toolchain is pinned to Node 24 by `.nvmrc` and `engines.node`, and to pnpm
10.34.5 by `packageManager`. Run `nvm use` before installing dependencies or
executing gates.

Dependency audit policy (owner decision 2026-10-07): the production dependency
audit (`pnpm audit --prod --audit-level=moderate`) blocks a merge for a pull
request that changes `app/package.json`, `app/pnpm-lock.yaml`,
`app/pnpm-workspace.yaml` (advisory allowlist and release-age settings) or
`app/.pnpmfile.cjs`, for a promotion pull request into `main`, and on `main`
itself. On every other run it is advisory: a separate CI job reports the finding
without blocking. Accepting an advisory requires both the `auditConfig.ignoreGhsas`
entry in `app/pnpm-workspace.yaml` and its written justification under the
accepted advisories in `app/docs/security.md`; otherwise a newly published
advisory in an unchanged dependency is handled by a dependency bump before the
next promotion, so production never receives an unaccepted advisory. Changing
this policy needs a new dated owner decision here.

## Flake doctrine

Gates are deterministic. A flake is a P1 bug; rerun-to-green is prohibited.
Investigate the failed run and fix the commit or the gate. If a known flaky
suite fails during a broader gate, rerun only that suite to isolate and
diagnose it before deciding whether the stage failed:

- `adapters/db/post-search.test.ts`
- `adapters/auth/create-auth.test.ts`
- `apps/web/src/features/member/DiscussionSection.test.tsx`
- the module-editor cases in
  `apps/web/src/features/home/courses/CoursesPanel.test.tsx`

Visual verification has zero retries.

## Storybook and visual verification

Story titles, names, descriptions, and fixtures must be English. Localized Polish
product copy comes from translation dictionaries.

Visual baselines from the CI capture (owner decision 2026-11-22): a pull request
may take its baselines from the `visual` job artifact of a `pull_request` CI run
for its own head commit (the run renders that head merged into its base), under
the conditions in `docs/visual-regression.md` (Baselines from the CI capture);
`pnpm run visual:update` stays the authoring command on a macOS host.
The ten baselines changed by #448 and #450 and re-recorded in #452 were authored
this way and are accepted. Risk accepted by the owner: the conditions are checked
by a reviewer instead of being enforced by the command.

The conditions in `docs/visual-regression.md` name the commits to record and
what a moved base requires. The ten baselines are six changed by #448 and four
changed by #450 and re-recorded in #452.

## Alerting (owner decision 2026-09-06 — HARD RULE)

Every monitor that can page starts observe-only — summary and `::notice::`, no
SMS — until its first green run on that environment, and a check added to an
armed monitor inherits observe-only until it is green there too.
A page needs a state change: the previous completed run was green, or the failing
set changed; never two pages in a row for the same failing set, and a `RECOVERED`
SMS closes every incident.
Every SMS goes through `.github/actions/alert-gate`; a monitor that decides for
itself when to page is a bug — see `app/docs/observability.md`.

Backup jobs in the cluster (owner decision 2026-12-14, approved for PR #640):
the four database backup jobs that run `app/scripts/backup-runner.ts` in the
cluster (backup, monitor, integrity, retention-check) each attempt one SMS
directly through SNS on every handled failed run, outside the gate, with no
observe-only start, no page state between runs and no `RECOVERED` SMS. The
repository owner approved this on 2026-12-14 with a personal approving review
on PR #640 for the exact head commit
`43cd0b770d0916823da1e5d1340c19712ae3711b`:
https://github.com/coderoadpl/togethercommunity-app/pull/640#pullrequestreview-6332729372
The full scope and the conditions are in
`app/docs/decisions/2026-12-13-backup-jobs.md`; changing them needs a new dated
owner decision.

This exception covers only those four jobs. Every other monitor still pages
only through the gate, and any other sender of SMS outside the gate needs a new
dated decision.

## Tenant neutrality (owner decision 2026-09-06 — HARD RULE)

This is a public multi-tenant platform. It must not contain references to any
specific tenant: no tenant names, no tenant domains (production or legacy), no
course titles, no legacy platform URL shapes or ids, no export logic written for
one tenant's previous stack, and no tenant hosts hardcoded in CI.

Allowed: the GitHub organisation name in remote and package metadata, the
licence and copyright holder with its contact address, the platform's own
domain (`togethercommunity.app`), and the seed and demo fixtures (`acme`,
`studio`, `akademia`).

Tenant specifics live outside the repository: in environment variables, in
GitHub repository variables and secrets, or in import datasets produced by
tooling the owner keeps privately. A tenant's legacy URLs reach the platform as
`redirect` import records, never as code that knows their shape.

Forwarded prefixes (owner decision 2026-10-04): the hosted deployment's edge
serves the web app for most paths and forwards a fixed prefix list to the server
(`app/vercel.json`), so for ordinary browser requests the per-workspace redirect
table can answer only under a forwarded prefix; the social and search crawlers
listed in that file are forwarded on every path and do receive the stored answer.
`/link/` is reserved platform-wide as the short-link prefix: a workspace stores
`/link/<key>` redirect rows for printed material and QR codes.
`/courses/` is forwarded so redirect rows for course paths minted by a previous
site can answer. The platform owns the prefixes, never the keys: keys stay
workspace data and `link` is not a reserved redirect root. Adding a forwarded
prefix needs a dated owner decision here.

### Storefront forwarded paths (2026-12-22, proposed for owner approval at promotion)

Under the owner's implementation instruction of 2026-12-22, T-20 proceeds on
an integration branch with `/shop`, `/p` and `/cart` (each exact path and its
subtree), and the exact file `/brand.css`, forwarded to the server. The roots
`shop`, `p` and `cart` are reserved against new manual and imported redirects.
Existing rows keep answering until removed; Studio marks them as reserved-path
conflicts and still permits retargeting and deletion under the existing lock rules.
An unlocked imported row may be repeated or retargeted with the same import
identity and normalized source, but never recreated or moved to a reserved source.

On the static edge, `/` still serves the static web-app document: the filesystem
has precedence over rewrites. A root rewrite alone cannot route a dedicated
Storefront host to the server. A `/` to `/shop` redirect would loop with
`/shop` to `/` (D5 and FR-25). Neither T-20 nor T-22 adds a root-routing mechanism:
server environment validation refuses the built-in storefront on the static edge.
Caddy already proxies every path, including `/`, to Node; its rules are
regenerated from `vercel.json`.

This proposal also covers FR-11, implemented by T-19 in
`core/server/checkout-return-origins.ts`: the accepted checkout return origins
are the listed `checkoutReturnOrigins` plus the workspace's own Storefront and
Checkout origins (as `resolveSurfaceOrigin` resolves them) and, only while the
storefront setting is `external`, its saved external address. Only `https`
origins are kept. The external address is saved only by the workspace owner
(`tenant:settings:write` is owner-only, and the shop-management-key settings patch
does not include `storefront`); on save it must be an `https` origin without a
port, IP address or local host name, and is refused when it is on the platform
domain or registered to another workspace, verified or not. On read it is
dropped once another workspace registers its host. `/offer/<slug>` honours
`return` on these workspace origins and on its own cancel return address's
origin, not on the listed origins. Risk proposed for acceptance: the additional
forwarded browser paths execute server code; old redirect rows retain ownership
until removed; and every workspace now publishes (in the public payment
configuration) and accepts its own Storefront and Checkout origins, and in
`external` mode its saved external address, as checkout return origins without a
separate opt-in, outside the five-entry limit of the listed origins.

Approval requires the repository owner's personal approving review on the later
promotion pull request to `main`. Integration merge, AI review and passing checks
are not owner approval. Until that review, this decision remains proposed.
Revert: remove the T-20 forwarding and new reservations together,
regenerate Caddy, and restore the preceding Studio presentation; do not delete
stored redirects. Reverting FR-11 separately means making
`workspaceReturnOrigins` return no origins, so checkout and the public payment
configuration fall back to the listed origins and `/offer/<slug>` again honours
`return` only on its own cancel return address's origin; the stored storefront
setting stays.

Checkout analytics (owner decision 2026-10-14, approved and implemented): a
workspace owner may
configure a Google Analytics 4 measurement id, a Meta Pixel id and a
consent-cookie rule (cookie name, optional value fragment, and a bypass switch
for workspaces that collect consent outside the platform). The live checkout
success document — the `/offer/*` and `/checkout/*` documents requested with
`status=success`, and no other document — is the only platform document
permitted to load third-party scripts (subject to the parcel-locker amendment
below), and only these two vendor sources:
Google's tag library under `https://www.googletagmanager.com/gtag/` and Meta's
pixel library with its configuration scripts under
`https://connect.facebook.net`. On that document the `script-src` directive of
the content security policy (the server middleware and the static hosting
headers, both conditioned on `status=success`) adds exactly those two sources.
`connect-src` on those documents is `'self' https:`, as on other web-app
documents, in both the static hosting headers and the server middleware.
Other `/offer/*` server responses retain `'self' https://*.sentry.io`.
`img-src` already permits `https:`. The policy is static per
document; the libraries load only when the workspace has configured analytics
and its consent rule passes. After a vendor library loads, leaving the success
document uses a full document navigation (no in-app router transition), so the
vendor scripts never run in sign-in or signed-in
views. Workspace-authored scripts and tag-manager containers are never loaded.
Risk accepted by the owner: the session cookie is set for the base domain and
covers the platform host and every workspace subdomain, so a vendor script on
one workspace's success document runs with a credential that is valid for
every workspace where the buyer has roles and can reach same-origin
account-level auth endpoints; the owner accepts this platform-wide exposure on
the strength of the two vendors' libraries being the only foreign code, the
success document being the only place they run (subject to the parcel-locker
amendment below), and the full-navigation exit.
Consent: a matching consent cookie grants all four Google consent categories
and enables the pixel; the bypass switch grants Google analytics storage only
and enables the pixel without a consent gate, with the workspace owner
carrying that responsibility.

Parcel locker map (owner decision 2026-11-05, approved for PR #386): this
amends the two statements above that the success document is the only
document where foreign code runs. The checkout form documents (`/checkout/*`
without `status=success`, `/offer/*?checkout=together` and
`/offer/*?status=cancelled`) may additionally allow one vendor source,
`https://geowidget.inpost.pl`, in `script-src` and `style-src`; no other
directive and no other document changes, and the success document keeps its
own rule. Load conditions: the InPost script and stylesheet load only when the
workspace has configured a Geowidget token, the buyer has chosen a
parcel-locker delivery option, the checkout runs in live mode and the viewer
holds no staff session for the workspace; a staff member or a test-mode
purchase never injects the vendor code and uses the typed locker code instead,
and a typed locker code stays available for every buyer without the script.
Exit rule: once the vendor script has been injected, leaving the document uses
a full document navigation (no in-app router transition), so the vendor code
never runs in sign-in views, Studio or member views; the server middleware and
the static hosting headers each list the origin only for the three document
kinds above, and regression tests assert the headers and the load conditions.
Risk accepted by the owner: the
InPost library runs on buyer checkout documents where the buyer types
delivery data and where the session cookie, set for the base domain, is valid
for the platform host and every workspace subdomain, so a signed-in buyer
runs the vendor script with a credential that is valid for every workspace
where that buyer has roles, including staff roles in other workspaces, and
that can reach same-origin account-level auth endpoints; the load conditions
keep only the current workspace's staff and test-mode purchases away from the
script. The owner accepts this platform-wide exposure on the strength of
InPost being the only foreign code on those documents, the load conditions
and the full-navigation exit.

Inline Stripe payment form (owner decision 2026-12-22): this amends the
statements above about foreign code on checkout form documents. The decision
allows finishing the inline checkout outside production. It does not name the
origins below, and no approval of them for production is recorded. Only the
server middleware lists them, only when the deployment enables the inline form,
and only on the three checkout form document kinds in the parcel-locker amendment:
`https://js.stripe.com` and `https://*.js.stripe.com` in `script-src`,
`https://api.stripe.com` in `connect-src`, and `https://js.stripe.com`,
`https://*.js.stripe.com` and `https://hooks.stripe.com` in `frame-src`.
No other directive or document changes. Static hosting headers and the default
policies in the generated edge routes list no Stripe origin; the edge keeps a
policy that the server sent. With the inline form off, every document
keeps its existing policy, including the parcel-locker map allowance.
Load conditions: the inline form is off unless the deployment sets
`STRIPE_ELEMENTS_ENABLED=true`, which server environment validation refuses in
production, and the workspace has saved a verified publishable key; hosted
Stripe Checkout stays the default and the fallback. Exit rule: once Stripe.js
has been requested, leaving the document uses a full document navigation (no
in-app router transition). This decision does not authorise a merge to `main`,
a production deployment or live payments. Enabling the form behind static hosting
or the edge, or in production, requires a separate change with the owner's recorded approval
and acceptance of the residual risk: Stripe.js runs on buyer checkout documents
under the same base-domain session cookie exposure as the parcel-locker map
above. This is a rule for operators, not a technical barrier: outside production
the edge does not stop the form.

Furgonetka checkout uses typed pickup-point codes. The provider switch does
not enable the buyer map or change the checkout document policy above. See
[the separate map proposal and bundle evidence](docs/shop.md#furgonetka-points-map).

Direct sales-link checkout (owner decision 2026-10-11): `/offer/` is forwarded
so public sales links can render the server checkout handoff and crawler metadata.
The explicit `checkout=together` fallback and `status=success|cancelled` return
pages serve the existing web app and never restart the automatic handoff.

Shop management keys (owner decision 2026-11-14, approved for PR #410 and #411): a program may add,
configure and operate a workspace's shop with tokens and without manual steps,
including delivery, carrier and payment configuration. Workspace-bound,
expiring, revocable keys with explicit scopes may therefore call the shop
management routes under `/api/m2m/shop`; a direct-mode key with `shop:integrations:write`
may configure the payment account of its workspace, including the live slot,
its carrier credentials, sender and the two ShipX sending methods, its
invoicing credentials and its object storage connection, and nothing else: a key never writes webhook signing
secrets or webhook endpoint ids directly (the payment configuration creates
them), the Meta Conversions API token, video-hosting, marketing or telemetry
credentials, or any secret not on the allow-list in
`core/domain/shop-management-key.ts`.
On a propose-mode key `shop:integrations:write` grants only the InPost sender
proposal and its narrow read.
A key with `shop:fulfilment:write` can create carrier shipments (InPost ShipX)
for its workspace's orders, which the carrier charges for.
Keys are created and revoked only by a verified owner in their own session,
never by another key. Risk accepted by the owner: whoever holds such a key can
change that workspace's shop and, with the integration scope on a direct-mode
key, its payment configuration, until the key expires or is revoked.

Purchase smoke key (owner decision 2026-11-29, approved for PR #500 and #493): a
program may buy and refund in payment test mode on production to prove that
payments work. A shop management key with the purpose `purchase-smoke` therefore
exists for the synthetic `tenant-acme` workspace only. It carries no scope,
holds only the closed `purchase-smoke:run` capability, which no session, role or
other key holds, and is admitted on exactly two routes: starting one of four
fixed test-mode checkouts for the seeded synthetic member, and reading the
result of a checkout the same key started. The caller chooses no buyer, product,
amount, mode, workspace or URL. It is issued, revoked and expires like any shop
management key (a verified owner in their own session, 30 days at most), and the
fixture reseed keeps it without minting, extending or restoring it. The
workspace's payment slot uses a provider sandbox that serves only this fixture;
the runner holds a separate restricted key of that sandbox, which the owner must
restrict to reading checkouts, events and webhook endpoints and to creating and
reading refunds. Risk accepted by the owner: whoever holds the key can start up
to 40 test-mode checkouts per day in the fixture workspace and read their
results, and whoever holds the runner's provider key can refund test payments in
that sandbox, until the keys expire or are revoked; neither reaches live money.

Application keys ([owner decision of 2026-11-29, confirmed 2026-12-05 for PR #496](https://github.com/coderoadpl/togethercommunity-app/pull/496#issuecomment-7445441787)):
a verified owner with a direct workspace grant may issue a rate-limited key
for that workspace in their own session. The key must expire within 90 days.
The shop management key kill switch and purge also apply to application keys.
Risk accepted by the owner: a holder with the required `entitlements:check`
scope learns whether a named person currently has access to a product and
receives related subscription information when available. The optional
`entitlements:members:read` scope also allows lookup by member ID and reveals
a matching person's workspace membership and member ID even without active
access, including lapsed subscription information when present. This decision
covers entitlement reads only. It does not authorize checkout, access to
payment or order records, or deployment.

Sign-in client registry ([owner decision of 2026-12-06 for PR #508](https://github.com/coderoadpl/togethercommunity-app/pull/508#issuecomment-7464804075)):
the approved scope is the dormant registry and its four verified, direct-owner
session operations, as described in [Sign-in clients](docs/sign-in-clients.md).
This scope decision is not approval of any commit, merge, or deployment. It does
not authorize live credential issuance, host-control claims, activation, or use
of the client credential for authentication.

OIDC provider ([owner decision of 2026-12-17 for PR #633](https://github.com/coderoadpl/togethercommunity-app/pull/633#issuecomment-7812455628)):
the approved scope is the dormant provider, client activation with host-control
domain proof, the platform approval queue and client-secret authentication at
the token endpoint, as described in [OIDC provider](docs/oidc-provider.md). Everything is behind
`OIDC_PROVIDER=disabled`, the default, which answers 404 on every OAuth route.
Risk accepted by the owner: the release carries a new identity-provider
credential surface (authorization, token and userinfo routes that sign ID
tokens for Together accounts) and the `platform:sign-in-client:activate`
capability, both unreachable while the provider stays disabled. This scope
decision is not approval of any deployment. It does not authorize enabling the
provider in any deployment, issuing live client credentials or activating a
client; each needs the owner's separate dated decision recorded here.

Staging purchase run (proposed): only the repository owner's personal approving
review on PR #548 for the exact proposed head commit can approve this decision.
That same head must pass the applicable repository merge gates. The review date
is the decision date; before enabling a job, record the approved SHA, review
link and date here. Approval does not carry over to another head. An AI PASS,
green checks or a merge without that review do not constitute owner approval.

This proposal does not change current credential rules or enable a job. The
staging review gate keeps existing bypass credentials in their current jobs. A
separate, owner-approved change to that rule must be in effect and permit
exactly one additional job before a follow-up workflow may read the staging
bypass value.

If these conditions are met, one additional CI job could run the purchase
end-to-end runner (`pnpm run e2e:purchase:remote`) in payment test mode against
`acme.staging.togethercommunity.app` after the staging smoke. It would send the
staging deployment-protection bypass value only to that fixture host. It would
sign in as the staging fixture creator/owner, hold that account's full staging
session and use the owner's tenant secret API to store its own signing secret
as the `tenant-acme` test-slot webhook secret. It would forward its own provider
events, signed with that secret, to the staging webhook route. Its
purchase-specific secrets would be the staging sandbox test-mode keys
(`STRIPE_TEST_RESTRICTED_KEY_STAGING`, `STRIPE_TEST_PUBLISHABLE_KEY_STAGING`)
and the optional `PURCHASE_E2E_STAFF_PASSWORD_STAGING` for the synthetic fixture
owner. No production access, live-mode key, hosting login, hosting session or
deployment token is in scope. The bypass value must stay out of provider URLs
and any job other than the existing staging smoke and the separately authorized
purchase job. The proposal does not change how the application registers
webhook endpoints.

Risk for the owner to approve: the full session can change any fixture workspace
secret or setting, create test orders and refunds there, and carry any other
staging roles the account holds. The proposal authorizes use only in the fixture
workspace. The bypass value lets the job send requests past staging deployment
protection. The runner checks the fixture target and payment test mode, but
those checks do not restrict what the job can do with the full session. The
proposed job must not override the fixture account email. Production data and
live payments are outside the grant. Without a configured password the runner
tries the publicly seeded demo password.

Stop in-flight purchase runs and remove the workflow or its access to the
staging bypass value to stop future delivery. Removal does not invalidate a
copy already obtained. If credentials were disclosed, revoke or rotate the
affected staging bypass value, sandbox key and fixture webhook signing secret
at their respective sources; preserve the staging smoke's authorized access
when replacing its bypass value. Deleting the optional password secret alone
is not revocation. To revoke fixture-owner access already obtained, persist a
non-demo `SMOKE_CREATOR_PASSWORD` on the staging deployment, rotate the fixture
owner's account to that password and invalidate existing sessions. Without the
deployment setting, a fixture reseed can restore the public demo password. If a
purchase job is later authorized again, its `PURCHASE_E2E_STAFF_PASSWORD_STAGING`
must match the configured fixture password.

`pnpm run tenant-neutral-lint` (part of `pnpm run check`) fails on the denied
patterns across every tracked file. An exception needs a line in
`.tenant-neutral-allow` with a written justification.

## Licensing & IP policy (owner decision 2026-07-21 — HARD RULES)

- Together targets a Fair Source license (FSL/BSL family). 100% ownership of
  the application code; the foundation synchronized from
  coderoadpl/agentproofarch is included under its MIT license
  (© 2026 Mateusz Choma) — see THIRD-PARTY-LICENSES.md. NO third-party
  copyleft (GPL/AGPL) code may enter the repo — including "translated" or
  ported code.
- Dependencies: permissive licenses only (MIT / Apache-2.0 / BSD / ISC).
  CHECK THE LICENSE of every new dependency before adding it; if it is not
  clearly permissive, do not add it — flag to the owner instead.
  Accepted exception: sharp's prebuilt libvips binaries
  (`@img/sharp-libvips-*`, LGPL-3.0-or-later) — platform-specific shared
  libraries installed under `node_modules` alongside sharp and loaded by it
  through dynamic linking; the LGPL obligations are satisfied by that dynamic
  linking together with upstream source availability
  (sharp.pixelplumbing.com) — recorded in THIRD-PARTY-LICENSES.md.
  Backup image (owner decision 2026-12-14, approved for PR #640): the database
  backup image built from `deploy/backup.Dockerfile` may ship the closed list
  of Debian system libraries under GPL and LGPL terms in
  `app/docs/decisions/2026-12-13-backup-jobs.md`, which the programs in the
  image load as unmodified, separately packaged shared libraries. The
  repository owner approved this on 2026-12-14 with a personal approving review
  on PR #640 for the exact head commit
  `43cd0b770d0916823da1e5d1340c19712ae3711b`:
  https://github.com/coderoadpl/togethercommunity-app/pull/640#pullrequestreview-6332729372
  In the text of that review the owner extended the exception to the CA
  certificate bundle from the Debian `ca-certificates` package (Mozilla
  certificate data, MPL-2.0), shipped unmodified with its copyright notice and
  exact source version, and to the Debian licence texts from `base-files`. The
  full scope and the conditions are in that record. Any other copyleft
  dependency, including any AGPL library, needs a new dated decision.
- Clean-room discipline for AGPL inspiration sources (inventory in the owner's
  private materials): reading agents produce behavioral specs in their own
  words; implementing agents work from specs only and never open those sources.
  No naming derived from those tools.

## Layer rules and enforcement boundaries

- `core/**` is pure TypeScript: no hono, react, drizzle, better-auth, pg, commander.
- `core/domain` depends on zod only. `core/server` = use-cases + ports.
  `core/contract` = the only bridge between server and clients.
  `core/client` = the only way clients make request/response HTTP calls.
- `apps/web/src/notifications-stream.ts` is the one streaming exception: it uses
  native `EventSource` directly for SSE notifications.
- `adapters/**` implement server and client ports.
  `apps/server/src/composition.ts` wires runtime server adapters and delegates
  realtime construction to `realtime-transport.ts`. Auth client adapters are
  constructed in the web API module and CLI context; operational scripts also
  compose adapters. Import gates do not enforce a sole construction site.
- The DB factory retains `node-postgres` and `neon-http` branches, but server
  environment validation accepts only `node-postgres` for interactive transactions.
- `apps/web` and `apps/cli` import `core/client` (+ auth client adapter), never
  `core/server`, never `adapters/db`.
- `@vercel/*` / `@neondatabase/*` only inside `adapters/` and the reviewed
  `apps/server/src/entry.vercel.ts` platform boundary.
- No `any`. No `as` (except `as const`). Parse with zod at every boundary.
- Expected domain and application failures return `Result<T, AppError>`. Infrastructure
  promise rejections propagate to the server error seam, which normalizes them to
  `internal`, or to `unavailable` for a PostgreSQL lock error on a route that is
  safe to repeat ([Answers to lock errors](docs/data-atomicity.md#answers-to-lock-errors));
  do not catch them separately in each use-case.
  New error kinds go into `ERROR_CODES` in `core/domain/errors.ts` and get an
  HTTP status + exit code mapping in `core/contract/http-status.ts` (exhaustive).
- Authenticated application entry points use `ctx: Ctx` and the capability
  matrix in `core/domain/authorization.ts` through `core/server/authorize.ts`.
  Public checkout, terms-consent helpers, and Stripe webhook processing accept
  explicit tenant inputs without `Ctx`. The permission inventory classifies
  exported `Ctx` functions, not every function under `core/server/usecases/`.
  Tenant-scoped repository methods require `tenantId`, and a query-builder
  `select`, `update` or `delete` on a table with a `tenant_id` column needs a
  condition on that column; exceptions, each with a reason, are recorded in
  `scripts/tenant-scope-check.ts`. The check does not read raw `sql` statements
  or inserts.

### Lifecycle data

Lifecycle-bearing records use a current-state projection row plus append-only
events by default. Projections serve lists, filters, and deduplication; events
are the immutable ordered history. Event rows are never updated or deleted
except by an explicit retention purge.

This is the lifecycle requirement, not a verified universal property: grant
history currently deduplicates by resulting window, and member erasure updates
stored email-event metadata in place (`adapters/db/repositories.ts`).
`SpaceEvent` is a mutable calendar entity, not an append-only lifecycle event.

Scheduler run records are operational telemetry, not lifecycle projections.
A run row is finalized once from `running` to `completed` or `failed`; its
per-tenant rows are written at finalization and are not mutated afterward.

Checkout billing repair ([owner decision of 2026-12-09 for PR #621](https://github.com/coderoadpl/togethercommunity-app/pull/621#issuecomment-7562975915)):
this scope decision is not approval of any commit, merge or deployment.
A paid order's billing snapshot stays immutable for the application: no route,
session, key, scheduled job or other script writes it, and the database trigger
that rejects such a write stays enabled. One operator-run script,
`scripts/repair-order-billing.ts`, may rewrite the stored `billing` and
`invoice_requested` of the paid, partially refunded and refunded orders of one
workspace, and only in the four ways described in
[Repair older checkout billing](docs/invoicing.md#repair-older-checkout-billing):
restoring a NIP held by the order's own Stripe checkout session, clearing the
billing stub the checkout once stored, backfilling an unknown
`invoice_requested`, and undoing its own apply from the restore file it wrote
(`--restore`), which writes back the recorded previous values only on orders
whose current values still equal what the apply wrote. It skips orders of
erased members in every mode (dry run, apply and restore), never changes
billing on an order that has an invoice record,
works on one workspace per run from an operator's terminal, saves the previous
values to a restore file before the first write and adds every change to the
order change log. On production the owner takes a restore point and runs it.
Risk accepted by the owner: a stored snapshot changes after payment; an order
that gains a NIP leaves the uninvoiced consumer sales summary, also for months
already exported, so the accountant must be told which orders changed; a
platform checkout form order without billing, or with a cleared stub, created
before recording began is recorded as no request when the run is given that
instant, including a checkout started
through the API, which the live rule leaves unknown; and an `invoice_requested`
value stored on a cleared stub, yes or no, is lost with the stub and becomes
unknown, or no on such a form order. Any further writer of paid-order billing needs a new dated owner
decision here.

## Verify features through the CLI first

The CLI is the default verification path because its envelopes and exit codes
are exact, cheap, and fast. Browser and vision checks are available and
legitimate when rendered behavior matters.

```bash
pnpm run db:up && pnpm run db:migrate && pnpm run db:seed
pnpm run dev:server &          # port 48730
pnpm --silent run cli --json health
pnpm --silent run cli login --email kontakt+smoke-creator@togethercommunity.app --password demo-password-15
pnpm --silent run cli --tenant acme product list
```

`--json` prints exactly one JSON envelope on stdout; exit codes come from
`EXIT_CODE_BY_ERROR_CODE`. Adding a resource = domain schema → contract route →
port + use-case → adapter repo → server route → `core/client` method →
CLI command → web page, in that order, with tests at the core layer.

CLI sessions and tenant selections are stored per canonical API origin. Origin
selection resolves `--api-url` → `TOGETHER_CLI_API_URL` → the repo-local
`http://localhost:48730` default → the stored current origin; tenant selection
resolves `--tenant` → `TOGETHER_CLI_TENANT` → the selected profile.

## Dev notes

- Ports: API 48730, Vite dev 48731, Postgres 48912, optional Mailpit SMTP
  48925 and UI/API 48980 (never 3000/8080/5432).
- Tenants live on subdomains: `acme.localhost:48730`. Browsers reject
  `Domain=.localhost` cookies → per-subdomain login in dev only.
- Better Auth CSRF requires an `Origin` header on auth POSTs (CLI sends its API URL).
- Seed is idempotent; demo credentials `creator@together.dev` (studio) and
  `kontakt+smoke-creator@togethercommunity.app` (acme), both `demo-password-15`.
