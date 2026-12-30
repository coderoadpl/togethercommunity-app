# Surface domains and the built-in storefront (2026-12-22)

**Status: proposed. Implementation proceeds on the integration branch on the
owner's instruction of 2026-12-22. The repository owner's personal approving
review of the pull request that promotes this record to `main` approves it; the
review date is the decision date. Passing checks, an AI PASS or a merge into an
integration branch are not approval.**

This record collects decisions D1–D11 and the proposed D12 of the
[PRD: Built-in storefront and per-surface domains](../../tasks/prd-builtin-storefront-and-surface-domains.md)
(section 15) and the owner decisions of 2026-12-22 about retiring separately deployed
storefronts. It is task T-01 of
[the backlog](../../tasks/backlog-builtin-storefront-and-surface-domains.md).
The PRD is the source for every decision below; where it leaves something open,
the item is listed under [Open questions](#open-questions) and not decided
here. The record changes no behaviour. The built-in storefront stays inside the
[shop scope boundary of 2026-12-21](2026-12-21-shop-scope-boundary.md).

Each decision keeps the revert phrase of the PRD. Changing a decision after
approval needs a new dated owner decision.

## Terms

- **Surfaces**: Studio (`studio`), Member area (`member`), Storefront
  (`storefront`) and Checkout (`checkout`). Studio and Member area are account
  surfaces; Storefront and Checkout are public surfaces (PRD section 4.1).
- **Main domain** and **override**: a workspace has at most one main domain and
  one override per surface, each a verified custom domain of that workspace. A
  surface resolves to its override, then the main domain, then the platform
  subdomain (PRD section 4.2).
- **Account host** and **public host**: a host whose surface set contains no
  account surface is a public host; every other host is an account host (PRD
  section 4.3).

## D1. The built-in storefront is rendered by the Together server as HTML

**Context.** Together has the catalogue, stock, hosted cart, checkout and
payment, but the shop page a buyer browses has to be an external storefront
that somebody builds, deploys and routes for each workspace. The server already
renders complete HTML documents with English and Polish copy for sales links
and marketing pages.

**Decision.** The storefront (catalogue, product pages, cart, `/brand.css` and
its not-found page) is rendered by `apps/server` as complete HTML, following the
sales-link page. Catalogue reads go through a use-case that returns the public
offer; the route layer only maps and renders. One small first-party script
handles the cart, variant choice and live stock.

**Consequences.**

- Pages are readable and navigable without scripts and by crawlers (FR-26).
- No session-aware code runs on a shop address.
- A self-hosted installation needs no extra container for a shop.
- Storefront pages read the same data as `GET /api/public/offer` and expose no
  field that route does not (FR-27).
- On an edge that serves the web app statically and forwards only a prefix
  list, the storefront paths must be forwarded (FR-16), which needs its own
  dated owner decision (see [Open questions](#open-questions)).

**Alternatives rejected.** Routes in the web app; a separate storefront service
shared by all workspaces. Both lose at least one of the consequences above.

Revert: "revert D1 → web app routes".

## D2. Two host classes: account hosts and public hosts

**Context.** Two custom hosts of one workspace are often sibling subdomains,
which browsers treat as the same site, so cookie rules alone do not separate
them. Today the request origin check treats every verified domain of a
workspace as one group.

**Decision.** Studio and Member area are account surfaces; Storefront and
Checkout are public surfaces. One domain may be the override of several
surfaces, but not of an account surface and a public surface at the same time.
A mixed host exists only by inheritance (the main domain or the platform
subdomain), which is today's behaviour.

**Consequences.**

- An assignment that would combine both classes on one override is refused
  (FR-2).
- A public host serves no `/api/auth/*`, no `session` or `auth` route, runs
  `optional-session` routes as anonymous and never sets a session cookie
  (FR-17).
- Every API route declares the host classes it answers on (`any`, `checkout`,
  `account`, `platform`); start-up fails on an undeclared route (FR-18, PRD
  section 7.2).
- On an account host the request origin check and the sign-in library's trusted
  origins accept only the workspace's account hosts and the platform origins
  (FR-19).
- Version 1 does not split the API between Studio and Member area hosts; the
  capability matrix keeps deciding what a person may do.

**Alternatives rejected.** Any combination of surfaces on one override. It
loses the guarantee that a shop address cannot hold a session, which this rule
gives with one simple check.

Revert: "revert D2 → any combination".

## D3. Separate sign-in per account host in the first version

**Context.** A verified custom domain is already a separate credential world: a
host-only cookie and its own passkey relying party. The session cookie on the
platform subdomains is set for the base domain.

**Decision.** Each account host is its own sign-in. A person who uses Studio
and the Member area on two addresses signs in twice, registers a passkey per
address and cannot use Google sign-in on a custom domain. A one-time sign-in
handoff between the account hosts of a workspace is a later slice (backlog
T-33).

**Consequences.**

- This matches what changes for members on a custom domain today.
- Changing the Studio or Member area address in Studio shows these effects in a
  "What will happen" list before confirming (US-007).
- Session cookies stay host-only on every custom domain (FR-20); the passkey
  relying party stays per host.

**Alternatives rejected.** A handoff now; a shared parent-domain cookie. A
parent-domain cookie needs public-suffix data the core does not carry and would
reach the shop address.

Revert: "revert D3 → handoff in phase 3".

## D4. `/panel` answers `404` on public hosts and redirects from other account hosts

**Context.** Today every host of a workspace serves the whole application,
including Studio.

**Decision.** `/panel*` on a public host answers `404`. On an account host that
does not serve Studio it answers `302` to the same path and query on the Studio
origin (PRD section 4.5).

**Consequences.**

- A public shop address never reveals or links to the Studio address.
- Staff who open the member address still reach Studio.
- Every redirect between surfaces is temporary, because assignments can change,
  and keeps the query string.

**Alternatives rejected.** Redirect everywhere (a shop address would advertise
Studio); `404` everywhere (staff on the member address would lose their way to
Studio).

Revert: "revert D4 → redirect everywhere".

## D5. Catalogue at `/shop` on a host shared with the Member area, at `/` on a dedicated shop host

**Context.** `/` on every host is today's home: the signed-in home or the
anonymous home with an offer section.

**Decision.** On a host that serves the Member area, the catalogue is at `/shop`
and `/` stays today's home. On a host that serves the Storefront without the
Member area, the catalogue is at `/` and `/shop` redirects to `/` (FR-25). A
Studio-only host redirects `/` to `/panel`; a Checkout-only host redirects `/`
to the Storefront origin, or to the Member area origin when the storefront is
off and has no external address (PRD section 4.4).

**Consequences.**

- No workspace loses its current home page.
- A dedicated shop address shows the catalogue at its root.
- T-20's [proposed forwarded-path decision](../../CLAUDE.md#storefront-forwarded-paths-2026-12-22-proposed-for-owner-approval-at-promotion)
  does not change root routing. On the static edge, the web-app document answers
  `/` before rewrites; Kubernetes already sends `/` to Node. T-22 adds
  no static-edge mechanism for the dedicated-host catalogue at `/`: server
  environment validation refuses the built-in storefront there. Owner approval is reserved for promotion.
- The same proposal covers FR-11, implemented by T-19: every workspace
  publishes and accepts its own Storefront and Checkout origins, and in
  `external` mode its saved external address, as checkout return origins
  without a separate opt-in (see [Open questions](#open-questions), item 2).

**Alternatives rejected.** The catalogue replaces the anonymous home
everywhere.

Revert: "revert D5 → catalogue at / everywhere".

## D6. Storefront mode `builtin` or `external`, set by the migration

**Context.** Some workspaces run their own storefront on the public interfaces
today. The workspace setting `checkoutReturnOrigins` lists up to five exact
`https` origins a buyer may be sent back to after checkout.

**Decision.** The workspace setting `storefront` has `mode` (`builtin` or
`external`) and, for `external`, an optional `https` address of the owner's
storefront. New workspaces start with `builtin`. The migration sets `external`
for a workspace with at least one `checkoutReturnOrigins` entry and `builtin`
for every other workspace. The switch is in Studio (Settings → Addresses,
Storefront row) and in the CLI.

**Consequences.**

- Nobody who runs their own storefront gets a second public shop; every other
  workspace gets `/shop`, `/p/<slug>` and `/cart` on its existing address at
  once, with `/` unchanged (PRD section 9.1).
- With `external`, every Storefront path answers `404` on every host, the
  Storefront override cannot be assigned, and the public offer API, checkout,
  sales links and `checkoutReturnOrigins` work unchanged (FR-28).
- With `external` and an address, that address is the Storefront origin for
  links. It is accepted as a checkout return origin without being listed
  (FR-11, implemented by T-19, see [Open questions](#open-questions)); using
  it for links is not implemented yet.

**Alternatives rejected.** `builtin` for everyone (a second shop next to an
owner's own); off for every existing workspace (existing workspaces without a
storefront would get none).

Revert: "revert D6 → off for existing".

## D7. The custom domain limit rises from 3 to 6

**Context.** A workspace holds at most three custom domains today, and the
certificate admission check is not cached.

**Decision.** `MAX_CUSTOM_DOMAINS_PER_TENANT` becomes 6: one main domain, four
overrides and one spare, which a migration needs while an old and a new address
coexist.

**Consequences.**

- The limit, its error text, Studio copy and the custom domains doc change
  together (T-08).
- `/internal/domain-check` keeps its rule but caches answers (60 seconds
  positive, 30 seconds negative) and limits lookups for unknown names globally
  (FR-30, T-03).
- Certificates stay per host; six hosts are far below the certificate
  authority's weekly quota for one registrable domain.

**Alternatives rejected.** 5 (no spare for a migration); 10.

Revert: "revert D7 → 10".

## D8. A verified domain without an assignment behaves like the main host

**Context.** Workspaces with several verified domains today serve the whole
application on each of them.

**Decision.** A verified custom domain with no assignment is an alias and
behaves like the main host: it serves every surface that has no verified
override. The platform subdomain behaves the same way (FR-4).

**Consequences.**

- No behaviour change for workspaces with several domains today.
- A workspace with no assignment answers every current route as before
  (T-12).

**Alternatives rejected.** An alias redirects to the main domain.

Revert: "revert D8 → redirect aliases".

## D9. No third-party scripts on storefront pages in the first version

**Context.** The checkout analytics and parcel-locker decisions in
`app/CLAUDE.md` limit vendor code to checkout documents.

**Decision.** Storefront documents load no third-party script and set no cookie
(FR-29). They send a content security policy with a per-response nonce, no
third-party source, `frame-ancestors 'none'` and `form-action` of `'self'`
plus the Checkout origin. The checkout document rules stay as decided, are
tied to document kinds rather than hosts, and apply on whichever host serves
Checkout (FR-23).

**Consequences.**

- No analytics pixel on the catalogue or product pages.
- Extending the checkout analytics decision to product pages needs a new dated
  owner decision; backlog T-34 prepares the proposal.

**Alternatives rejected.** Extending the checkout analytics decision to product
pages now.

Revert: "revert D9 → analytics on product pages".

## D10. A signed-in buyer is anonymous on a separate Checkout host

**Context.** Purchases are already matched by e-mail address. Today a staff
member starts a test-mode purchase through their staff session on the same
host.

**Decision.** On a Checkout host separate from the account hosts, a buyer is
anonymous and types their e-mail address. No session is handed over.

**Consequences.**

- The Checkout host stays free of sessions. Vendor code allowed on checkout
  documents then runs on a host with no session and outside the account hosts'
  accepted origins; the settings card names this as the recommended set-up for
  an owner who wants vendor scripts away from staff sessions.
- A test-mode purchase from Studio on a separate Checkout host follows US-006:
  Studio opens the Checkout origin with a random single-use value whose
  digest is stored with the workspace, the minting account and the Checkout
  host, valid for 10 minutes and redeemable once; the Checkout host exchanges it for
  a host-only test-mode marker that grants payment test mode for that
  workspace and nothing else. Without a valid marker, a public host always
  runs live mode (US-006, FR-21).
- When Studio and Checkout share a host, today's behaviour is unchanged.

**Alternatives rejected.** Handing the session over to the Checkout host.

Revert: "revert D10 → session handoff to checkout".

## D11. The backlog is a file next to the PRD, not GitHub issues

**Context.** Feature plans in this repository live in `app/tasks/`; issues are
used for defects and CI.

**Decision.** The task list is
[the backlog file](../../tasks/backlog-builtin-storefront-and-surface-domains.md)
next to the PRD, and its tasks are not opened as GitHub issues.

**Consequences.**

- Scope, order, dependencies and completion checks of every task live in one
  reviewed file; each task is one pull request.

**Alternatives rejected.** One issue per task.

Revert: "revert D11 → issues".

## D12. `platform` routes answer on every host of the workspace

**Status.** Proposed by the pull request of backlog task T-10 (API host-class
enforcement, PRD section 7.2) and awaiting the owner's dated approval at the
promotion to `main`. It replaces the rule of PRD section 7.2 that `platform`
routes answer only on the platform host and the platform subdomain.

**Context.** Provider webhooks, operator routes and scheduler routes answer
today on every host that reaches the server. ShipX and Furgonetka webhook
addresses are issued on the workspace's canonical origin, which can be a custom
domain, and scheduler calls use the deployment or cluster host.

**Decision.** The `platform` class covers provider webhooks, `/api/internal/*`
operator and scheduler routes and local development routes, and these routes
answer on every host of the workspace, public hosts included.

**Consequences.**

- Webhook and scheduler addresses that were already issued keep working.
- These routes authenticate with a signature, a path token or a secret, never
  with a session. On a public host they run without cookies and keep the
  `Authorization` header that carries an operator or scheduler secret.

**Alternatives rejected.** Platform routes only on the platform host and the
platform subdomain. It breaks webhook addresses issued on a custom domain until
they are reissued.

Revert: "revert D12 → platform routes only on platform addresses", after
reissuing those webhook addresses on the platform subdomain.

## Implementation decision of 2026-12-22: temporary canonical-domain bridge

**Context.** Section 4.2 of the PRD and the main-domain definition above specify
`override → main → platform subdomain`. Before assignment management exists, a
workspace can verify its first custom domain without gaining an assignment.
D8 requires a workspace with no assignment to answer every current route as
before.

**Decision.** T-06 keeps the existing `legacyDomain` bridge:
`override → main → legacyDomain → platform subdomain`. `legacyDomain` is the
workspace's canonical verified custom domain, available only when the workspace
has no assignment at all. This preserves today's behaviour for a workspace that
verifies its first custom domain before assignments can be managed. This entry
records the current resolver behaviour; it does not change it.

**Consequences.**

- The bridge is temporary. T-15 must define what happens on first verification
  and on removal of the main domain, then remove `legacyDomain` from resolution
  so the PRD's three-step rule applies.
- Until then, removing the main domain exposes an asymmetry: a workspace with
  no remaining assignment falls back to its next canonical verified custom
  domain; a workspace with any other assignment still present falls back to
  the platform subdomain for surfaces without an override. Its assigned
  overrides continue to resolve normally.
- T-06 pins both removal outcomes in a table test. T-15 must replace that
  expectation with the final first-verification and main-removal policy.

**Alternatives rejected.** Remove the bridge before assignment management;
that would change today's origin after first verification without a way to
manage the assignment.

Revert: "remove the temporary canonical-domain bridge after defining the T-15 policy".

T-15 removed the bridge under the implementation decision of 2026-12-23 below.

## Implementation decision of 2026-12-23: first verification and main-domain removal

**Context.** Removing the temporary bridge leaves the three-step rule of section
4.2 of the PRD: `override → main → platform subdomain`. Without a policy, a
workspace that verifies its first custom domain would keep resolving to the
platform subdomain, and removing the main domain would move every inheriting
surface to the platform subdomain even when other verified domains remain.
Both would change today's origin. FR-5 and section 4.2 require only that a
removed domain's assignments are cleared in the removal transaction and that
the affected surfaces then resolve by the rule.

**Decision.**

- First verification: when a custom domain becomes verified, the workspace has
  no `main` assignment and no other verified custom domain, the domain becomes
  `main` in the verification transaction, with its assignment event. The event
  carries the verifier, or no actor for the scheduled check.
- Main-domain removal: the removal transaction clears every assignment of the
  removed domain. If that domain was `main`, `main` moves to the next canonical
  domain among the workspace's remaining aliases, by the ordering of the T-05
  backfill (verification time, then the UTF-8 byte order of the host name). If
  no alias remains, the workspace has no `main` and inheriting surfaces fall
  back to the platform subdomain. Overrides of other domains are kept.
- An override host is never chosen as the new `main`. This differs from
  choosing the next canonical domain of all remaining domains: an override
  host serves exactly the surfaces it is assigned to (PRD section 4.3), and
  making a public override host `main` would turn it into an account host.
- Migration `0209_surface_main_first_verified` assigns `main` to the canonical
  verified custom domain of every workspace that has a verified custom domain
  and no assignment row: the workspaces that verified their first domain after
  the T-05 backfill and resolved through the bridge.
- Assignment and domain changes invalidate the resolver cache of the changing
  process after commit. Other processes see the change within the 60-second
  cache lifetime.

**Consequences.**

- Every workspace resolves the same canonical origin before and after the
  bridge removal; a test covers the T-05 backfill cases.
- A workspace that has only overrides and no `main` does not gain `main` when
  it verifies another domain: that domain is an alias and serves the surfaces
  without an override, as D8 requires, but links use the platform subdomain
  until an owner assigns `main`.
- No path expires or demotes a verified domain today; a verified domain stays
  verified until it is removed. A future demotion path must apply the removal
  policy and invalidate the cache.

**Alternatives rejected.** Keep the bridge (two resolution rules for the same
state); let main removal fall back to the platform subdomain (changes the
origin of workspaces with several domains); move `main` to an override host
(breaks D2 and PRD section 4.3).

Revert: "revert the T-15 main-domain policy → clear main on removal without a successor".

## Owner decisions of 2026-12-22: separately deployed storefronts

These decisions add to the PRD's migration plan (PRD section 9.2) and do not
change D1–D11. They apply to every installation that serves a workspace's shop
address through a storefront deployed separately from Together.

**Separately deployed storefronts are retired, not relocated.** A storefront
that an installation runs as a deployment separate from the Together
application is not moved to other infrastructure. Its shop moves to the
built-in storefront through Phases 4–6 of the backlog, after which the
installation runs only the Together application.

**Closure criterion for Phase 6 (T-29–T-32).** Phase 6 is closed only when all
of the following hold:

- every separately deployed storefront workload and its deployment
  definitions are removed from the installation;
- the edge runs the Caddy configuration shipped with the application release,
  with no route to a separately deployed storefront;
- live sales on every migrated shop continued without interruption during its
  switch.

The backlog states this as the
[Phase 6 closure gate](../../tasks/backlog-builtin-storefront-and-surface-domains.md#phase-6-migration),
in the paragraph after the Phase 6 table.

Consequences:

- The runbook's retirement step (PRD section 9.2, step 8) becomes part of the
  closure, not an option: a separately deployed storefront is shut down and
  removed once its 14 days without a rollback have passed.
- Until that removal the rollback of step 7 (restore the previous edge route)
  stays available; after it, a rollback is no longer possible by restoring the
  route alone.
- Phase 6 cannot close earlier than 14 days after the last migrated shop's
  switch.
- The switch and the retirement of each shop are operator steps outside
  T-29–T-32 and need the installation owner's explicit go-ahead for each shop.

## Open questions

These are not decided by this record.

1. **External landing page and Together paths on one apex host** (owner
   question of 2026-12-22, for the owner). An owner may want an external
   landing page at `/` of an apex host while the checkout or account paths of
   the same apex host are served by Together. The PRD does not deliver this:
   under D2 an override host serves only surfaces of one class, and the main
   host serves `/` as the Member area home (D5), so no Together host leaves `/`
   to another site. Two candidate routes:
   - **Brand subdomain for the shop.** The apex stays the landing host; the
     shop, and if wanted the checkout and account surfaces, get their own
     subdomains as overrides. This fits D2 and needs no edge change when a host
     is added (FR-31).
   - **Path splitter in front of the landing host.** An edge in front of the
     apex sends Together's paths to Together and everything else to the
     landing host. This needs per-installation edge configuration outside the
     repository and an explicit list of Together's paths kept in step with the
     path ownership table (PRD section 4.4). Known constraint: both the
     application and a static landing host answer unknown paths with `200`, so
     a splitter cannot fall back on a `404` from one side to choose the other.
2. **Forwarded paths for the storefront** (PRD section 15). T-20 supplies the
   [dated proposal in `app/CLAUDE.md`](../../CLAUDE.md#storefront-forwarded-paths-2026-12-22-proposed-for-owner-approval-at-promotion)
   for `/shop`, `/p` and `/cart` (each exact path and its subtree) and the
   exact file `/brand.css` (FR-16). The static-edge root
   remains a static web-app response; T-22 adds no root mechanism there, and server
   environment validation refuses the built-in storefront on that edge. Implementation proceeds
   on the integration branch under the owner's
   2026-12-22 instruction. Approval requires the owner's personal approving
   review on the later promotion pull request to `main`, not integration merge,
   AI review or checks. The proposal also covers FR-11, implemented by T-19
   in `core/server/checkout-return-origins.ts`: the accepted checkout return
   origins are the listed `checkoutReturnOrigins` plus the workspace's own
   Storefront and Checkout origins and, only in `external` mode, its saved
   external address; only `https` origins are kept. Only the workspace owner
   saves that address; a shop management key cannot. On save it is refused on
   the platform domain or when another workspace has registered its host; on
   read it is dropped once another workspace registers that host.
   `/offer/<slug>` honours `return` on these workspace origins and its own
   cancel return address's origin, not on the listed origins. Risk proposed
   for acceptance: every workspace now publishes (in the public payment
   configuration) and accepts these origins without a separate opt-in,
   outside the five-entry limit of the listed origins.
3. **Sign-in handoff between account hosts** (D3). Specified first in a PRD
   addition that needs a security review and owner approval (backlog T-33).
4. **Analytics on storefront product pages** (D9). Backlog T-34. The
   [proposal of 2026-12-24](2026-12-24-storefront-analytics-proposal.md) awaits
   the owner's decision; D9 stays in force until then.
5. **Production switch of each migrated shop.** T-31 rehearses the runbook in a
   test installation; no backlog task runs the switch and the retirement in a
   production installation, which the Phase 6 closure criterion requires. Who
   runs them and where each result is recorded is not decided.
