# Custom domains

A workspace is always reachable at `<slug>.<APP_BASE_DOMAIN>`. A creator can
additionally connect up to six of their own domains from
**Panel → Settings → Addresses**. Only the workspace owner sees the controls;
administrators can read the section but cannot change it.

## Canonical address

Server-built email and notification links use the workspace's canonical origin.
The canonical address is the earliest verified active custom domain, ordered by
`verifiedAt`, with `createdAt` used for older verified rows without a verification
timestamp. Timestamps are compared as UTC milliseconds. Equal timestamps are
ordered by the domain's UTF-8 bytes, matching PostgreSQL `C` byte ordering.
Pending and unverified domains are excluded. In this schema, `verified` is the
active routing state.
Without a verified custom domain, links use the platform subdomain (or the
configured application origin in single-tenant mode).

The surface-assignment backfill uses this same millisecond and UTF-8 ordering.
The ordering is deliberately independent of the runtime's default locale and ICU
version. Current write paths normalize hostnames to lowercase ASCII, including
punycode, and write timestamps at millisecond precision. Legacy database text is
not constrained to that hostname format: uppercase, Unicode and punctuation are
compared as stored, without rewriting the domain rows. Such legacy ties can choose
a different domain than the previous locale-sensitive comparator. Timestamp offsets
represent the same instant, and sub-millisecond differences become domain-name ties,
as they already do when the database adapter converts timestamps to ISO strings.
The adapter requires timestamps representable by JavaScript `Date`; PostgreSQL
infinities and out-of-range dates do not produce an application canonical origin.

Settings → Addresses displays this derived address read-only as **Canonical address**
in the English UI. Removing the canonical domain makes the next eligible domain
canonical; removing the last one restores the platform address. Server-built
links do not read the surface assignments below yet.

## Surface assignments

A workspace can assign a verified custom domain as its `main` domain and as the
override of the `studio`, `member`, `storefront` and `checkout` surfaces. A
surface resolves to its override, then to `main`, then to the platform
subdomain. A verified domain without an assignment is an alias and serves every
surface without an override. One override host cannot serve both an account
surface (`studio`, `member`) and a public surface (`storefront`, `checkout`).

| Route | Who |
| --- | --- |
| `GET /api/tenant/surfaces` | Owner and administrators: each role's host and each surface's origin. |
| `POST /api/tenant/surfaces` `{ role, domain }` | Owner: assign a verified custom domain of the workspace to one role. |
| `POST /api/tenant/surfaces/clear` `{ role }` | Owner: clear one role. |

The CLI calls these routes with the signed-in session of the selected
workspace: `tenant surfaces show`, `tenant surfaces set <role> <domain>` and
`tenant surfaces clear <role>`; see [Surface assignments](cli.md#surface-assignments)
in the CLI guide.

Every change appends one event per changed role in the same transaction.
An unknown, foreign, pending or platform host is refused with the same
validation error.

- **First verification.** When a domain becomes verified and the workspace has
  no `main` and no other verified custom domain, the domain becomes `main` in
  the verification transaction.
- **Removal.** Removing a domain clears its assignments. If it was `main`,
  `main` moves to the canonical remaining alias (the ordering above, skipping
  override hosts); without an alias, the surfaces without an override fall back
  to the platform subdomain. Other overrides are kept.

The server caches each workspace's surface origins for 60 seconds per process.
The process that commits an assignment change, a verification or a removal
clears its own cache entry after commit; other processes see the change within
60 seconds.

**Stale assignment row.** Every change checks the workspace's whole set of
assignments, so a row whose domain is no longer a verified custom domain of the
workspace, for example after an operator unverified it in SQL, refuses every set
and every clear of another role with the validation error above. The query
below lists such rows for one workspace:

```sql
SELECT a.role, a.domain_id, d.domain, d.verified
FROM surface_assignments a LEFT JOIN tenant_domains d ON d.id = a.domain_id
WHERE a.tenant_id = 'tenant-acme'
  AND (d.id IS NULL OR d.tenant_id <> a.tenant_id OR d.kind <> 'custom' OR NOT d.verified);
```

When only one role is stale, clearing that role through the route repairs it:
`pnpm --silent run cli --tenant <slug> tenant surfaces clear <role>`.
Otherwise this statement removes the stale rows of that workspace under the
workspace lock and appends one event per removed role:

```sql
BEGIN;
SELECT 1 FROM tenants WHERE id = 'tenant-acme' FOR NO KEY UPDATE;
WITH stale AS (
  DELETE FROM surface_assignments a
  WHERE a.tenant_id = 'tenant-acme' AND NOT EXISTS (
    SELECT 1 FROM tenant_domains d
    WHERE d.id = a.domain_id AND d.tenant_id = a.tenant_id AND d.kind = 'custom' AND d.verified
  )
  RETURNING a.tenant_id, a.role, a.domain_id
)
INSERT INTO surface_assignment_events (id, tenant_id, role, previous_domain_id, new_domain_id, actor_user_id, at)
SELECT 'operator-repair:' || gen_random_uuid() || ':' || role, tenant_id, role, domain_id, NULL, NULL, date_trunc('milliseconds', now())
FROM stale;
COMMIT;
```

If the removed row was `main`, assign `main` again through the route with
`tenant surfaces set main <domain>`, and check the result with
`tenant surfaces show`. Running servers see the repair within 60 seconds.

Enrollment, subscription, support, erasure, notification and marketing emails,
including campaign unsubscribe and double opt-in fallbacks, use this origin.
Campaign unsubscribe addresses are resolved per tenant when sending, including
scheduled sends and test sends. SES webhook subscriptions ignore this resolver
and always point at the platform host. Auth and consent links that already
carry a resolved request origin retain it; tenant-header and single-tenant auth
fallbacks use the canonical origin.
Existing queued messages and registered SES subscriptions are not rewritten.

## Surface map of a host

`GET /api/public/surfaces` answers anonymously, for the workspace of the
request host, which surfaces that host serves and the resolved origin of each
surface:

```json
{
  "ok": true,
  "data": {
    "surfaces": ["storefront", "checkout"],
    "origins": {
      "member": "https://example.net",
      "storefront": "https://shop.example.net",
      "checkout": "https://shop.example.net"
    }
  }
}
```

A host with a surface override serves its assigned surfaces; the main domain,
an alias and the platform subdomain serve every surface without an override.
Once each of the four surfaces has its own domain, those hosts serve no surface
and the answer lists none (`"surfaces": []`).
A request resolved through the tenant header or in single-tenant mode is
answered as the platform address. Origins follow the resolution order override,
main domain, platform address. When a host the surface state knows serves no
account surface, the answer leaves out the Studio origin, so a public shop
address never names the Studio address. A host that resolves to the workspace
but is not yet in the cached surface state, such as a domain verified or
assigned in another process, is answered as a host serving every surface,
Studio origin included, as the document guard serves the page there. That lasts
until the workspace's cache entry expires after at most 60 seconds, and the
answer's own 30-second shared-cache lifetime can keep it for up to 90 seconds
in all. The answer never contains domain ids, verification state, pending
domains or another workspace's data. An unknown host gets the same uncached
`tenant_not_found` envelope as other public routes.

The answer is cacheable for 30 seconds (`Cache-Control: public, max-age=30`,
`Vary: Host, x-tenant`), the same shared-cache lifetime as storefront pages
built on the same resolver, whose in-process cache keeps a workspace's
assignments for up to 60 seconds. Read it from the command line with
`pnpm --silent run cli public surfaces` (`--json` prints the envelope).

## API on a public host

A verified custom domain whose surface set contains neither Studio nor the
Member area is a public host. The platform subdomain and every host that is not
a verified custom domain answer every API route whatever the surface map lists
for them. On a public host the API has no sign-in and no session:

- every path under `/api/auth/` and every account route answer `404` with the
  same body as a path that matches no route;
- every other route runs without the request's cookies, and every route other
  than provider webhooks and operator, scheduler and development routes also
  without its `Authorization` header, so a signed-in browser is anonymous there;
- no response sets a cookie or a `set-auth-token` header.

The public checkout routes, public reads, machine-key routes, provider webhooks
and scheduler routes answer on every host. On a verified custom domain, direct
sales-link checkout and the analytics consent decision answer only when its
surface set contains Checkout. A
workspace without surface assignments has no public host. Host classes follow
the 60-second surface cache above. [API host classes](security.md#api-host-classes)
describes the classes, the credentials and the failure behaviour.

## Origins on account hosts

An account host is a verified custom domain that serves Studio or the Member
area. A signed-in request is accepted only from the platform origins, the
workspace's platform subdomain and the workspace's account hosts. The origin of
a public host of the same workspace, such as the Storefront or Checkout
address, is refused, also when the two are sibling subdomains of one domain
that the browser treats as the same site. Sign-in and passkeys on a custom
domain follow the same rule: only an account host trusts its own origin and
gets its own passkey relying party. Session cookies stay host-only on every
verified custom domain. Right after a verification, the server process that
recorded it offers passkeys and sign-in on the domain at once when the domain is
an account host, and answers `404` for every sign-in path on it otherwise.
Another server process whose cached surfaces for the workspace predate the
verification answers `404` for every sign-in path on the domain, and sets no
session cookie there, for as long as that cache entry lives, up to 60 seconds; a
server process without a cache entry for the workspace behaves like the one that
recorded the verification. A workspace without surface assignments treats every verified
domain as an account host. A signed-in request reads whether a domain is
verified on each request, so the origin of a removed domain is refused at once.
Which verified domain is an account host follows the 60-second surface cache:
after an assignment change, another server process can keep the previous
answer for up to 60 seconds. Sign-in also takes the verified domains from that
cache, so another process can keep trusting a removed domain's origin for sign-in
for up to 60 seconds.
[Account host origins](security.md#account-host-origins) gives the exact rule
and its limits.

## DNS mode on a self-hosted edge

1. In **Settings → Addresses**, add your hostname, for example
   `shop.example.net`. Enter an international name in punycode (`xn--…`).
   If you use Cloudflare, leave the address record **DNS only** (grey cloud)
   while connecting the domain.
2. Publish both records shown in Studio: `TXT` at `_together.shop.example.net`
   with the displayed value, and `CNAME` at `shop.example.net` pointing to the
   configured edge hostname, for example `edge.example.org`. If the name is
   the apex of its DNS zone, Studio shows an `A` record with the operator's
   public IPv4 address instead. Where the DNS provider supports flattening, an
   `ALIAS` or `ANAME` at the apex pointing to the same edge is an alternative;
   a normal apex `CNAME` is not. If the deployment has no apex address
   configured, connect a subdomain instead. Remove stale `AAAA` records or
   correct them before checking. The check connects over IPv4 and will reject
   an unsafe address in either family.
3. Press **Check now**. The first check reads `TXT` directly from an
   authoritative DNS server; the second sends a fresh challenge by plain
   HTTP on port 80. The domain becomes **Active** only when both proofs pass
   in the same attempt. Do not redirect, rewrite, or cache
   `/.well-known/together-domain-check`; the edge forwards only this exact,
   unencoded path, with or without a query, preserving the original Host and
   query on the first HTTP hop. The main site can still
   redirect to HTTPS. If the scheduler is enabled, it checks pending domains
   every 15 minutes; DNS propagation and a check backlog can delay activation.
4. Open the domain over HTTPS and confirm that the edge serves a valid
   certificate before switching Cloudflare to **Proxied** (orange cloud) with
   **Full (strict)** TLS. After a CDN change, retest the HTTP transport and
   HTTPS from outside the edge; **Check now** on an active DNS domain returns
   its stored status and does not run the proofs again.

The `TXT` value is public, unique to this attachment, and changes if the
owner removes and adds the domain again. A check confirms control over TXT
publication and that HTTP can reach this installation, even through a proxy;
HTTPS issuance and later reachability are separate. Studio keeps the records
it showed when the domain was added, even if the configured target changes.
Verification persists until removal; DNS drift neither expires nor automatically
unverifies the domain. Removal deletes the attachment, not cached certificates.
Already verified manual and Vercel domains stay verified when DNS mode is enabled;
remove and re-add any pending legacy domain you want to check in DNS mode.

## Vercel mode

1. The owner types a domain and presses **Add domain**. The platform
   normalises it (lowercase, no scheme, no port, no trailing dot), refuses
   addresses under the platform's own base domain, refuses international
   domains that are not in punycode (`xn--…`) form, and refuses a domain that
   any workspace already holds. An expired pending attachment no longer holds
   its name.
2. The platform asks its domain provider to attach the host and stores the row
   as *pending* together with the DNS records the provider asks for. A new row
   is never stored as verified, even when the provider already holds the name:
   only a check that also sees DNS pointing at the deployment flips it.
3. The Studio shows the routing record (`CNAME` or, for a two-label apex, the
   configured `A` record) and — when the provider needs proof of ownership,
   typically because the domain is registered with another account there — a `TXT`
   record on `_vercel.<domain>`. Every record stays in the checklist with its
   type, copyable name and value, and a **Pending** or **Verified ✓** status.
   Ownership records become verified when the provider stops requiring them or
   confirms ownership. Routing records become verified when the domain is active.
   Re-checks retain all previous records and merge new ones without duplicates.
   Active domains collapse the checklist under **DNS records (N) ✓**; expanding
   it shows the same records, all verified.
4. Once the records are published, **Check now** re-reads the provider
   state immediately. When configured, the scheduled job also checks pending
   domains every 15 minutes.
5. When the domain resolves, the row flips to *Active*, and the owner gets an
   in-app notification. If a domain is still unresolved 24 hours after it was
   added, the owner gets a single warning notification.
   The address also appears in the [storage CORS configuration](storage.md);
   Settings keeps a reminder beside it until the bucket accepts its preflight.
6. **Remove** detaches the domain at the provider and deletes the row. If you
   are on the removed domain, the confirmation dialog says so, and Studio then
   opens the workspace's new canonical address, keeping the path, query and
   fragment; you may need to sign in again.

## Status chips

| Chip | Meaning |
|---|---|
| Waiting for DNS | The domain is pending. In DNS mode, the last check message identifies the missing proof; in manual mode, operator approval is still needed. |
| Provider verification | Vercel returned an ownership record that must be published before it will serve the domain. |
| Active | The app admits the custom hostname. DNS, HTTPS and the workspace must still be operational for visitors to reach it. |
| Error | The last legacy-provider check failed; the provider message is shown under the domain. |
| Expired | The pending attachment reached its seven-day deadline. Add it again to start a new verification; earlier records or approvals cannot activate it. |

An ownership record can show **Verified** while a domain is still pending.
In DNS mode, this means the last proof attempt found the expected TXT value,
but the HTTP proof still needs to pass. In Vercel mode it means the provider
confirmed ownership or stopped requesting that record. Routing records are
marked verified only when the domain becomes active. These statuses are
exposed as `routing.customDomains[].records[].status` in the API.

`together domain show` prints each domain and its records with statuses.
`together --json domain show` returns the same records in the standard
`{ "ok": true, "data": { "routing": ... } }` envelope.

## What changes for members

A custom domain is a separate credential world:

- members are signed out once and sign in again on the new address;
- passkeys are bound to a relying party: the platform host and workspace
  subdomains share one, but the verified custom domain has its own. Members
  add a separate passkey there. Each passkey is offered, accepted and listed
  in the Security panel only on the addresses of its own relying party; on the
  other address the browser finds no passkey and the sign-in page says that a
  passkey added on a workspace's own domain works only there. Passkeys added before
  this rule recorded their relying party stay usable and are bound at their
  next sign-in. A domain that is pending, failing, a public host or belongs
  to an inactive workspace offers no passkey ceremony at all;
- **Google sign-in is unavailable on a custom domain** — the OAuth callback is
  registered for a single origin. Members who signed up with Google use a magic
  link with the same e-mail address, or set a password.

Passwords, magic links and TOTP secrets are unaffected. The workspace
subdomain keeps working, so the switch can be gradual.

## Surfaces a host serves

A workspace can assign its surfaces (Studio, Member area, Storefront and
Checkout) to its verified custom domains. A host with its own assignment (an
override host) serves exactly its assigned surfaces. The main domain, any other
verified domain without an assignment (an alias) and the platform subdomain
serve every surface that has no override host. A workspace without assignments
serves every surface on each of its hosts, so its current web and server
document routes keep their previous answers, with three exceptions: `/shop`,
`/p/*`, `/cart` and `/brand.css` answer `404`; a path that still holds a `..`
segment after percent-decoding answers `404`; and when reading the surface
assignments fails, the documents that reach this rule answer `500`, as described
below.

The server answers each document request (`/api/*` excluded) by the path owner
and the surfaces the request host serves:

| Request | Answer |
|---|---|
| `/panel` or `/panel/*` on a host without Studio and without the Member area or sign-in pages (a public host) | `404` with no `Location`; the Studio address appears nowhere in the answer |
| `/panel` or `/panel/*` on another host without Studio | `302` to the same path and query on the Studio origin |
| a Member area path (`/start`, `/search`, `/my/*`, `/account`, `/notifications`, `/messages/*`, `/community/*`, `/survey/*`, `/register`, `/confirm-email-change`) on a host without the Member area | `302` to the same path and query on the Member area origin |
| `/login`, `/forgot-password` or `/reset-password` on a host without Studio and without the Member area | `302` to the same path and query on the Member area origin |
| `/checkout/*` or `/offer/<slug>` on a host without Checkout | `302` to the same path and query on the Checkout origin |
| `/shop`, `/p/*`, `/cart` or `/brand.css` | `404` on every host while the built-in storefront is off |
| `/` on a host with the Member area | the home page as before |
| `/` on a host serving only Studio | `302` to `/panel` on the Studio origin, with the query |
| `/` on a host serving only Checkout | `302` to `/` on the Member area origin, with the query |
| `/` on a host serving the Storefront without the Member area | `404` while the built-in storefront is off |
| `/` on a host that serves no surface, such as the main domain when each of the four surfaces has its own domain | `404` |

Redirects are temporary (`302`) because assignments can change, and they keep
the path and query string unchanged. The target origin comes from the
workspace's surface assignments only: the path is appended to that origin, so a
request path that starts with `//`, a backslash or an encoded form of either
still redirects to the surface origin. Dot segments that the URL itself
resolves (`/panel/../legal`, `/panel/%2e%2e/legal`) are resolved first. The path
is then percent-decoded up to three times, with `\` read as `/`; a path that
still holds a `..` segment, for example through an encoded separator
(`/panel/..%2Flegal`, `/panel/..%5Clegal`) or a doubly encoded dot segment
(`/panel/%252E%252E/x`), answers `404` without a redirect on every host, because
the web app routes it by its first segment while the decoded path names another
surface. A run of escapes that is not valid UTF-8, such as `%FF`, keeps its
escapes above `%7F` as written while the rest of the path is still decoded, so
`/%70anel/%FF` belongs to Studio. The redirects and `404` answers of this
rule carry `Cache-Control: no-store` and no `Vary` header, so caches are told
not to keep an answer that a later assignment change replaces.

Static files, `/assets/*`, `/legal/*`, `/marketing/*`, `/u/*`, `/link/*`,
`/courses/*`, `/robots.txt`, `/sitemap.xml`, `/manifest.webmanifest`,
`/.well-known/*` and paths that belong to no surface answer on every host as
an app without this rule answers them while the assignment lookup works. A file
path under a surface prefix, such as `/panel/app.js` or `/p/photo.png`, follows
the row of its surface. Stored redirect rows (see below) answer first, on every
host, including rows whose source path lies under a surface prefix such as
`/panel/`, `/my/`, `/shop`, `/p/` or `/cart`.

When reading the surface assignments fails, the server answers `500` for every
request that reaches this rule, also on a workspace without assignments: `/`,
the surface paths in the table, `/courses/*` and paths that belong to no
surface. Files under `/assets/`, files at the root that belong to no surface
(such as `/favicon.ico` and `/manifest.webmanifest`), `/legal/*`,
`/marketing/*`, `/u/*`, `/link/*` and `/.well-known/*` keep their answers,
because the server answers them without this rule. This is deliberate:
answering a document without knowing the assignments could serve Studio on a
public host. `/robots.txt` and `/sitemap.xml` answer `500` as well, because
they name the Member area origin, which the server reads from the same
assignments.

The checkout documents carry the content security policy that `app/CLAUDE.md`
decides for them, on a separate Checkout host and on a shared host alike.

The server reads the surface assignments through the per-process resolver cache,
which holds a workspace's assignments and verified domains for up to 60 seconds,
so a change becomes visible within that time. The process that writes a change
drops its own cache entry; every other server process can keep answering from
the previous assignments for up to 60 seconds, so during that window two
processes can redirect the same path in opposite directions. A domain verified
within that window keeps its previous answers until the cache refreshes. With
the built-in storefront on, the catalogue, product, cart and storefront offer documents are
rendered by the storefront document seam of the server composition; the
composition keeps the storefront off for now.

On legacy Vercel deployments the edge serves the web app for most paths without
asking the server, so there only the forwarded prefixes from `app/vercel.json`
reach these answers; on Kubernetes deployments every non-API path does.

### What the web app renders on a host

The web app decides with the same path-ownership table as the server
(`core/domain/surface-path.ts`). On a workspace host it reads the surface map
(`GET /api/public/surfaces`) before it renders any route, and it keeps a route
only when the table answers it on that host as a page or the home page. `/` on
a host that serves Studio but neither the Member area nor the Storefront, which
the table sends to `/panel` on the same host, moves to `/panel` in the app; a
signed-in account without a role in the workspace then sees the not-found
screen at `/panel` instead of being sent back to `/`. Every other path,
including a path the server would redirect, shows the not-found screen. Typing such a path or following an in-app link to it never renders
the foreign surface. The not-found screen offers a full-document link to `/` on
a host with the Member area, otherwise to `/panel` on a host with Studio, and
no link on a host that serves neither.

The platform host, single-workspace mode, every host of a workspace where no
surface has its own domain, and a host not yet in the cached surface state are
answered with every surface, so the web app renders every route there as
before. A known host that serves no surface is answered with an empty list:
the web app renders no surface route there, shows the not-found screen without
a link and, as on a public host, makes no session request.

While the surface map is loading, the boot splash stays. When the request
fails, the app shows the boot error card with a retry button and renders no
route; an unknown host shows the workspace not-found page. A host that serves
neither Studio nor the Member area (a public host) makes no session or sign-in
request: it reads neither `/api/me` nor the sign-in configuration. On such a
host the checkout treats the buyer as signed out and offers the Furgonetka
points map whenever the payment configuration carries it, because the server
already leaves it out for staff, impersonation and test-mode sessions; the
server-side checks for the InPost map are unaffected.

### Links between surfaces

Every link and programmatic navigation in the web app to a path owned by a
surface the current host may not serve goes through one helper (`surfaceLink` and its hooks in
`apps/web/src/host-surfaces.ts`). It asks the path-ownership table who owns the
path on the current host. When the host serves that surface, the link stays an
in-app transition. Otherwise it becomes a full-document link to the same path on
that surface's origin, taken from the `origins` of the surface map the app read
at start-up. The Studio and Member area switches, the account menu, checkout
and renewal buttons, sales-link offers, the sign-in links on a Checkout host,
notification targets and the links from Studio to spaces, proposals and messages
use it. When the map has no origin for the owning surface, which is the case for
Studio on a public host and for storefront paths while the web app treats the
storefront as off, the helper builds no link and the control is not shown;
sales-link offers and the way back to Studio after impersonation fall back to
the relative document link, which the server answers.

On a host the server answers with every surface, including a host missing from
the published map and every host off a workspace, each path is served on the
host, so every link stays in the app as before and none points to an address
that does not exist.

`apps/web/src/cross-surface-links.test.tsx` builds the route tree for every
possible surface set, follows each host's route modules to the source files they
render and fails when one of those files names a literal in-app target that the
host does not serve. A new page or link is checked without extending a list.
Targets computed at run time are outside that scan.

## Redirects for links minted elsewhere

A domain moved onto Together usually carries years of links that were minted by
the site it used to serve: links inside lesson content, bookmarks, and search
results. Together keeps a redirect table per workspace and answers it on every
tenant host — custom domains and workspace subdomains alike — so those links
keep landing on the right page instead of a not-found screen.

On legacy Vercel deployments, the edge serves the web app directly for most
paths and forwards only a fixed list of prefixes from `app/vercel.json` to the
server (for redirects, the ones that matter are `/courses/` and `/link/`, and
`/shop`, `/p` and `/cart` for rows stored before those roots were reserved): a
stored redirect outside a forwarded prefix never answers an ordinary browser
request there (the web app shows its not-found screen), while requests from the
social and search crawlers listed in `app/vercel.json` are forwarded on every
path so crawlers still receive the stored answer. On Kubernetes deployments,
`app/scripts/generate-caddy-routes.ts` compiles the header rules from
`app/vercel.json` into `deploy/k8s/base/edge/caddy/vercel-routes.caddy` and
Caddy proxies requests to the Node server (`entry.node.ts`), so stored redirects
answer on every non-asset path for browsers and crawlers alike. `/link/` is the
platform's short-link prefix (owner decision 2026-10-04): every workspace may
store `/link/<key>` entries for printed material and QR codes.

The platform knows nothing about the URL shapes of the site a workspace came
from. Each entry is one source path with one destination. Entries arrive two
ways: in bulk through the `redirect` kind of the [import API](import-api.md),
where the tool that reads the previous site decides which paths exist and what
they mean, and one at a time from Settings → Addresses → Redirects.

| Entry | Redirected to | Status |
|---|---|---|
| a source path under a forwarded prefix marked permanent, with an available target | its destination | `301` |
| a source path under a forwarded prefix left temporary, with an available target | its destination | `302` |
| an entry whose course or lesson target resolves to an archived or missing course | same as no entry for that path: the workspace home (`/`) for `/link/<key>`, or the not-found answer under `/courses/` for a browser; crawler behavior follows the no-entry rows below | same as no entry |
| a `/link/<key>` with no entry | the workspace home (`/`) | `302` |
| a path with an entry and an available target outside the forwarded prefixes | on Kubernetes/Node, redirected to its destination; on legacy Vercel deployments, unchanged for a browser (web app serves it) while a listed crawler gets the entry's destination | `301` / `302` (— on legacy Vercel browser) |
| a path with no entry outside the forwarded prefixes | unchanged — the web app serves it; a listed crawler gets the social-preview document for an extensionless path and `404` for a document-extension path such as `.html` | — |
| a path with no entry under `/courses/` | the server's not-found answer for a browser; a listed crawler gets the social-preview document for an extensionless path and `404` for a document-extension path | `404` |
| a static file path (`/assets/…`, `.js`, `.css`, `.png`, `.svg`, `.ico`, fonts) — under a forwarded prefix too | never redirected by an entry; under a surface prefix or at `/brand.css` it first follows [Surfaces a host serves](#surfaces-a-host-serves); where it is served, under a forwarded prefix or at `/brand.css` the server answers it, with `404` unless one of its routes serves that path, and elsewhere the web build serves it; for a static path the web build does not contain outside a forwarded prefix and `/brand.css`, a listed crawler gets the same answer as a browser on Kubernetes/Node (the web app document) and `404` on legacy Vercel deployments | — |

An unknown short link, or a stored redirect whose course or lesson target resolves to an archived or missing course, counts no hit. See [course management](courses.md) for archive and restore rules.

Document extensions are not static file paths: the `.html` and `.php` links a
previous site minted by the thousand redirect like any other source path under
a forwarded prefix.

A destination that keeps its identity across the move (a course or lesson page)
is usually imported as permanent. A destination that is derived and may change
with the content is imported as temporary, so a reader who followed the link
during the cutover is never pinned to a stale destination by their own browser
cache. The query string is carried over, so campaign parameters survive the hop.

The lookup normalises the request path before it matches: case is ignored,
repeated slashes collapse, and a trailing slash is dropped. Entries belong to
one workspace, so a path configured elsewhere never resolves on this host, and
the platform host — which resolves to no workspace — never redirects at all.

## Managing redirects

A short link for print is a redirect whose source path is `/link/<key>`; choose
a short, lowercase key (case is ignored on lookup).

Settings → Addresses counts the workspace's redirects and links to their page.
The page lists them ordered by source path, fifty at a time, with a search over
both the source and the destination. Each row carries its status — permanent
(`301`) or temporary (`302`) — and its origin: `Import` for a row the import API
wrote, `Manual` for one added here. It also shows how many matching `GET`
requests used the redirect. The counter stores only the aggregate hit count and
the time of the latest hit: it stores no IP address, user agent, referrer, member
identifier, or other visitor data. Requests that match no redirect perform no
counter update. Hit updates are limited to 600 per minute per redirect by
default, without using any visitor attribute. Exhausting that bucket or a
counter failure never prevents the redirect response, so counts are a lower
bound during a traffic flood.
`PUBLIC_RATE_LIMIT_REDIRECT_HITS_PER_REDIRECT_PER_MINUTE` overrides the limit,
and zero disables the bucket.
Adding, editing, and deleting need the same permission as editing the workspace
settings and custom domains, and each change is recorded in the team audit log.

Adding a redirect takes a source path, which is normalised as it is typed and
shown in its stored form before it is saved, and a destination: a course, a
lesson inside a course, or a path in this workspace. A path that another
redirect already answers is refused, and so is a redirect whose destination
normalises back to its own source. A source path the platform serves itself is
refused too: the workspace root `/`, and `/api`, `/panel`, `/my`, `/login`,
`/register`, `/account`, `/checkout`, `/community`, `/messages`,
`/notifications`, `/offer`, `/search`, `/start`, `/survey`, `/assets`,
`/forgot-password`, `/reset-password`, `/shop`, `/p` and `/cart`, each with
everything below it.

The same reservation applies to imports and import validation. An existing
imported row can be repeated or retargeted with the same import identity and
normalized source path; a new identity or a move to a reserved source is refused.
Existing rows under reserved roots keep answering until removed and appear in
Studio with a reserved-path conflict badge. They can still be retargeted,
unlocked and deleted; import requires the row to be unlocked. Once deleted, a
reserved source cannot be recreated manually or by import.

Editing retargets the existing row in place. Its identifier, source path,
creation time, and hit history do not change. A lesson destination may include a
section anchor selected from the lesson headings. The redirect preserves the
incoming query string and appends the anchor after it. Lesson headings receive
stable lowercase identifiers with diacritics removed and duplicate headings
numbered in document order.

Browsers cache permanent (`301`) redirects. A returning visitor may therefore
bypass both a later retarget and the hit counter. Use a temporary (`302`)
redirect for a retargetable or locked address printed on paper. The CLI requires
exactly one of `--permanent` or `--temporary` and exactly one of `--locked` or
`--unlocked` when updating a redirect.

A source path can be locked when it is created or edited. A locked source
cannot be deleted, but its destination, anchor, and redirect status remain
editable. Locking and unlocking require the workspace settings permission.

The import owns the rows it wrote and never creates locked rows, overwrites any
locked row regardless of origin, or overwrites a manual row. An incoming record
whose path a manual row already answers is reported as a conflict for that
record. Deleting an unlocked manual row hands the path back to the import.

Retargeting an unlocked imported row in the studio preserves its `import`
origin. The next import overwrites the studio edit when its payload differs.
Deleting an imported row is safe — the next import carrying its `importKey`
writes it again only if its source is not reserved.

## Limits

- six custom domains per workspace;
- ten add attempts and sixty checks per workspace per hour;
- domains must have at least two labels and no label longer than 63 characters;
  the total is limited to 253 characters, including the `_together.` prefix in DNS mode;
- IP addresses and names ending in an all-numeric label are refused;
- unverified custom-domain attachments expire seven days after creation, using
  `CUSTOM_DOMAIN_PENDING_TTL_MS`. Checking them does not extend their lifetime.

## Pending attachments and ownership

A hostname has at most one row across all workspaces. A pending attachment
holds its name against every other workspace until it is verified, removed or
expired. Adding a name that another workspace holds, verified or pending, gets
the generic conflict without naming that workspace. The add-attempt budget is
spent before that check.

Once a pending attachment has expired, any workspace may add the name. The add
removes the expired row, appends a `domain_expired` event to the trail of the
workspace that held it and stores the new attachment in one transaction. When
two workspaces add the same name at once, the database stores one row and the
other add gets the generic conflict.

Expiry frees a name only when its holder stops renewing it. The holder can
renew a pending attachment by removing it and adding it again, or by adding it
again once it reaches its deadline; each renewal starts a new seven-day
lifetime and spends an add attempt. A workspace that controls a name another
workspace keeps pending can ask the platform operator to release it. After
confirming that the requesting workspace controls the name, the operator first
reads the row that holds the name and notes its `id` and `created_at`:

```sql
SELECT id, tenant_id, verified, provider, created_at FROM tenant_domains
WHERE domain = 'shop.example.net';
```

In Vercel mode the operator then removes the name from the project's domains in
the hosting provider (its dashboard or the project-domain `DELETE` of its API),
and finally removes the noted row and records the removal in one statement:

```sql
WITH removed AS (
  DELETE FROM tenant_domains
  WHERE id = '<noted id>' AND kind = 'custom' AND verified = false
  RETURNING tenant_id, domain
)
INSERT INTO tenant_domain_events (id, tenant_id, domain, kind, actor_user_id, detail, at)
SELECT gen_random_uuid()::text, tenant_id, domain, 'domain_removed', NULL, 'operator release', now()
FROM removed;
```

The application has no way to hold the name for the operator: between the
provider step and the statement, the holding workspace can remove its row and
add the name again, a check can verify the row, and once the deadline has
passed the scheduled job can delete the row and any workspace can take the
name over. The operator runs the statement right after the provider step. When
it inserts no event, the noted row was not removed, and the operator reads the
name again with the first query and decides from what is there:

- **No row:** the holder removed it or it expired and the scheduled job
  deleted it. The provider step already cleared the attachment. The requesting
  workspace should add the name right away; until then any workspace may add
  it.
- **A row of the same workspace with another `id`:** the holder added the name
  again, which in Vercel mode attached the host again. The operator repeats the
  release with the new `id`.
- **A row of another workspace:** it took the name over after the deadline; its
  add attached the host again, and the operator leaves it. When that workspace
  is the requesting one, the release is done.
- **The noted row, now verified:** a check that read the provider before the
  provider step activated it. Its host no longer routes through the provider;
  the operator removes the row with the statement above without the
  `verified = false` condition. For a verified row prefer removal in Studio.
  This statement clears the row's surface assignments without an assignment
  event and does not move `main`; afterwards check `tenant surfaces show` for
  the workspace and, if needed, have its owner run
  `tenant surfaces set main <domain>`.

The provider step also clears any other provider attachment that outlived its
row. The scheduled job detaches only the hosts of expired rows it reads, so a
host whose row is gone stays attached until someone removes it at the provider.

### API outcomes

The existing routes and error codes are unchanged. Studio translates the
`pendingExpired` and `domainBusy` reasons from `DNS_DOMAIN_REASONS` in both
supported languages.

| Operation | Outcome | HTTP | CLI exit |
|---|---|---|---|
| Add a name held by a verified or unexpired pending row in any workspace | `conflict`: `This domain cannot be connected` | 409 | 6 |
| Add a name whose only row is an expired pending attachment | Normal pending routing response | 200 | 0 |
| Check the caller's expired attachment before cleanup | `validation`: `This pending domain has expired. Add it again.` | 400 | 2 |
| Check an attachment already removed by expiry | `not_found` | 404 | 5 |
| Add or check after its existing hourly budget is exhausted | `rate_limited` | 429 | 12 |
| Add while another operation holds the same name for longer than the five-second wait (Vercel and manual mode) | `conflict`: `This domain cannot be connected` | 409 | 6 |
| Remove while another operation holds the same name for longer than the five-second wait (Vercel and manual mode) | `conflict`: `This domain is being changed right now. Try again in a moment.` | 409 | 6 |
| Remove a name another removal or expiry already took off the workspace | `not_found`: `This domain is not connected to your workspace` | 404 | 5 |

An add or removal that waits for another operation on the same name proceeds
normally once that operation finishes within the wait.

At the deadline, Studio shows **Expired** and **Add again** while the row still
exists, without DNS records or a last-checked time. Adding again replaces the
expired row with a new attachment; in DNS mode it also gets a new ownership
value. Expired rows do not consume the six-domain allowance and cannot
activate on servers of this release, even if a DNS response started before
the deadline arrives later.
The scheduled job removes expired pending custom rows in bounded batches and
appends each `domain_expired` event in the deletion transaction. Rows without
a provider attachment are deleted without a provider step: DNS-mode rows in
every mode, and manual-mode rows outside Vercel mode. In Vercel mode the job
deletes an expired Vercel-mode or manual-mode row only after it has detached
the host at the provider. A failed detach keeps the row and logs
`[tenant-domain] expired domain detach failed domain=<name>`; later runs retry
it. The job orders the rows waiting for a detach by a hash of each row's `id`
with a seed that changes on every run, so their order varies from run to run.
That does not guarantee a different order in the next run: a host whose detach
keeps failing, or whose lock stays held, can come first in more than one run.
An expired row that is still waiting for its detach blocks no add and counts
toward no allowance. The scheduled job of this release does not pick an expired
row for a verification check. After cleanup the attachment disappears from
Studio; the normal add form remains available. Expiry cleanup needs no
operator step; a row whose detach keeps failing stays, holding nothing, until a
detach succeeds.

Each run deletes up to 25 expired rows without a provider step and, on top of
that, up to 25 more: in Vercel mode rows whose detach succeeded, and in DNS
and manual mode rows created in Vercel mode (see
[Changing the provisioner mode](#changing-the-provisioner-mode)). Expiry has a
deadline seven seconds after the run starts. The deadline covers the wait for
each name's lock (up to one second, started only while at least two and a half
seconds remain), the row lock (an expired row that another transaction
holds is skipped without a wait) and the detach itself, whose provider call is
aborted at the deadline. A detach that would start with less than one and a
half seconds left waits for a later run. The deadline does not cover the
expiry's database queries, its deletions and their commits, or a provider call
that does not stop when it is aborted. The verification checks of live pending
rows get the rest of the run's twenty-second budget, measured from the time
expiry actually ended: a check starts only while its full twelve seconds still
fit, so a run whose expiry took more than eight seconds checks no row and leaves
them to the next run.

A Vercel-mode host is detached at the provider when its row is removed, when
the scheduled job expires its row, and when an add's transaction fails after
the provider confirmed the attach (see
[When a commit fails after a provider call](#when-a-commit-fails-after-a-provider-call)).
Each request to the hosting provider is aborted after five seconds
(`VERCEL_REQUEST_TIMEOUT_MS` in the Vercel adapter), and the provider work of an
add, a removal or a check after twelve seconds
(`TENANT_DOMAIN_REFRESH_BUDGET_MS`), whichever comes first. When the provider
does not answer in time the removal fails and keeps the row. A detach that timed out answers an error
although the call may have reached the provider, so the host may already be
detached while the row stays, and no `unremoved-after-detach` line is logged;
removing the domain again repairs it. In Vercel and manual mode an add, a removal and the
expiry detach of one name hold a database lock on that name from the row read
through the provider call to the row change. The expiry also locks the expired
row itself before the detach: when a verification of that row committed first,
or still holds the row, the job skips the name in this run; a verification that
reaches the row after the job locked it waits for the job. When the detach
succeeded, the job has deleted the row and the verification finds nothing to
verify (**Check now** answers that the domain is no longer connected). When
the detach failed, or the deletion after it rolled back, the row stays. The
waiting verification checks the deadline only once it holds the row lock,
against its proof time plus the time its transaction waited for that lock, so it does not
activate a claim whose deadline passed while it waited; it leaves the row
pending. The host is usually still attached after a failed detach, but a
detach that timed out may have detached it. Among servers of this release, a
detach is requested only while the name's lock is held and after a read in
that transaction showed that the name still belongs to the row being removed
or expired, or, after a failed add, that no row holds it. Three cases fall
outside that: a transaction lost while its provider call is in flight releases
the lock with the call still running; a provider call the server aborted at its
deadline may still be carried out by the provider after the lock is released;
and servers of the previous release take no lock at all (see the rollout
effects below).
A request that finds the name locked waits up to five seconds; only when the
wait runs out does an add answer like a taken name and a removal answer that
the domain is being changed. The scheduled job waits one second and otherwise
leaves the name for a later run. DNS mode has no external provider attachment
to clean up, so its adds and removals take no lock and hold no database
connection during their DNS lookups; the unique index settles concurrent adds.

### When a commit fails after a provider call

A provider call cannot be rolled back with the database transaction around it.
When the transaction fails, or its outcome is unknown, after the call
succeeded:

- **Add:** the host may be attached with no row. Only when the hosting
  provider confirmed the attach does the server take the name's lock again in a
  new transaction, read the name afresh and detach the host when no row holds
  it. An add that failed before that confirmation makes no further provider
  call; when its attach request timed out but reached the provider, the host
  stays attached with no row and no line is logged, and only the project's
  domains in the hosting provider show it. The server logs
  `[tenant-domain] unreconciled-attachment domain=<name> reason=a row holds the name`
  when the fresh read finds a row: that row may be the one the attachment
  serves, for example when a commit reported as failed did store it, so the
  attachment stays. It logs
  `[tenant-domain] unreconciled-attachment domain=<name> error=<reason>` when
  the detach fails or the lock stays held. For each such name the operator runs
  `SELECT tenant_id, verified FROM tenant_domains WHERE domain = '<name>'`.
  When it returns a row, that row uses the attachment and the operator does
  nothing. When it returns nothing, the operator removes the name from the
  project's domains in the hosting provider if it is still listed there.
- **Removal:** the host is detached and no `domain_removed` event is written.
  The row usually stays, possibly verified; after a commit whose outcome is
  unknown it may be gone, and the lookup below then finds nothing. The server
  logs
  `[tenant-domain] unremoved-after-detach tenant=<workspace> domain=<name> error=<reason>`
  only after the hosting provider confirmed the detach; a removal whose detach
  failed, or that made no hosting-provider call (DNS and manual mode), logs no
  such line. Studio still lists the row;
  a pending row shows the provider's error on its next check. The scheduled job
  does not check a verified row, and a check of it requested in Studio records
  the provider's error without demoting it; it no longer routes through the
  provider but stays a trusted sign-in origin of its workspace until the row is
  removed.
  The operator acts only on the named workspace's row created before the
  marker was logged; a row created later, or held by another workspace, is a
  newer claim of the same name and stays:

  ```sql
  SELECT id, kind, verified, provider, created_at FROM tenant_domains
  WHERE domain = '<name>' AND tenant_id = '<workspace>' AND created_at < '<marker time>';
  SELECT at, kind, detail FROM tenant_domain_events
  WHERE domain = '<name>' AND tenant_id = '<workspace>' ORDER BY at DESC;
  ```

  When the first query returns a row, the workspace removes the domain again
  in Studio, which finishes the removal, or the operator deletes the row and
  records the removal in one statement:

  ```sql
  WITH removed AS (
    DELETE FROM tenant_domains
    WHERE domain = '<name>' AND tenant_id = '<workspace>' AND kind = 'custom'
      AND created_at < '<marker time>'
    RETURNING tenant_id, domain
  )
  INSERT INTO tenant_domain_events (id, tenant_id, domain, kind, actor_user_id, detail, at)
  SELECT gen_random_uuid()::text, tenant_id, domain, 'domain_removed', NULL, 'operator removal after detach', now()
  FROM removed;
  ```

  For a verified row prefer removal in Studio. This statement clears the row's
  surface assignments without an assignment event and does not move `main`;
  afterwards check `tenant surfaces show` for the workspace and, if needed,
  have its owner run `tenant surfaces set main <domain>`.
- **Expiry:** the row stays pending and past its deadline, and its host is
  detached at the provider. It blocks no add and counts toward no allowance, a
  verification that waited for the expiry's row lock does not activate it, and
  **Check now** answers that it has expired. A later run detaches again, which
  the adapter treats as success when the provider no longer knows the name, and
  deletes the row.

### Changing the provisioner mode

Switching the provisioner from Vercel to DNS or manual mode leaves every
attachment made in Vercel mode in place at the hosting provider. Neither mode
calls that provider, and a removal in those modes changes only the database.
Before changing the mode, clear the outstanding attachments: remove the names
in Studio while Vercel mode is still configured, or remove them from the
project's domains in the hosting provider.

Rows created in Vercel mode that expire or are removed after the switch are
deleted with the detail `provider attachment not removed` on their
`domain_expired` or `domain_removed` event, and the server logs
`[tenant-domain] attachment-left domain=<name> provider=vercel`. An expired
Vercel-mode row that an add in DNS or manual mode replaces gets the same detail
on its `domain_expired` event, without the log line. The query below is
evidence of names that may still need clearing at the provider, not a complete
inventory of the attachments there: it finds only names whose event carries
that detail, so an attachment whose event was never written (see the event
trail below) or that a failed add left behind is missing from it, and the
project's domains in the hosting provider are the complete list. It leaves out
a name that a later add in Vercel mode attached again, whose `domain_added`
event carries the detail `vercel`, but it cannot see a name someone already
removed at the provider, so the operator checks each listed name in the
project's domains first and removes only those still attached:

```sql
SELECT e.at, e.tenant_id, e.domain, e.kind FROM tenant_domain_events e
WHERE e.detail = 'provider attachment not removed'
  AND NOT EXISTS (
    SELECT 1 FROM tenant_domain_events later
    WHERE later.domain = e.domain AND later.kind = 'domain_added'
      AND later.detail = 'vercel' AND later.at > e.at
  )
ORDER BY e.at DESC;
```

### Migration and rollout

Migration **0215_pending_domain_claims.sql** only adds the
`tenant_domains_expiry_idx` index that the expiry job reads. It keeps the
global unique index on `domain`, so the previous release keeps working on the
migrated schema. Its number is provisional until the serialized merge queue
assigns the next contiguous number. This is a `window` migration: the index is
built without `CONCURRENTLY` on an existing table, which blocks writes to
`tenant_domains` while it builds.

While servers of both releases serve traffic, these effects are known:

- Servers of the previous release take no lock on the name. Their removal
  reads the row, detaches the host, deletes the row and then writes
  `domain_removed` without checking that its delete removed anything. Such a
  removal can detach the host of a newer claim that took the name over and
  write a removal event for a row it did not delete, and the races the lock
  closes stay possible whenever one side is a previous-release server. Drain
  the previous release's servers before relying on takeover and expiry.
- Servers of the previous release still pick expired pending rows for
  scheduled checks and can activate them, because their verification has no
  deadline. **Check now** served by the previous release activates an
  expired row the same way.
- An add served by the previous release answers the generic conflict for a
  name whose only row is an expired pending attachment, because that release
  never takes over a row.
- The previous release counts expired rows toward the domain limit.
- Web and CLI clients of the previous release reject a routing response that
  contains `status: 'expired'`, so the Addresses panel fails for a workspace
  with an expired row until the client is refreshed or the scheduled job has
  removed the row. Each run removes the per-run numbers above, and in Vercel
  mode a row whose detach keeps failing stays until a detach succeeds.

Adds, verifications, expiries and removals are appended to
`tenant_domain_events`. The application writes no update or delete to it; its
rows go only when their workspace is deleted. `domain_verified` and `domain_expired` are
written in the transaction that changes the row. `domain_added` and
`domain_removed` are separate writes after the row change has committed: a
removal writes `domain_removed` only when that call deleted the row, and a
failure between the two writes leaves the row change without its event. The table is evidence for the platform
operator and has no in-app reader; it is queried directly:

```sql
SELECT at, kind, domain, actor_user_id, detail FROM tenant_domain_events
WHERE tenant_id = '…' ORDER BY at DESC LIMIT 50;
```

## Platform operator setup

Set these only on the application process. The TLS edge routes the check request
without holding the signing key or any DNS-mode setting. DNS mode requires all
four hosting-provider settings (`DOMAIN_PROVISIONER_TOKEN`,
`DOMAIN_PROVISIONER_PROJECT_ID`, `DOMAIN_PROVISIONER_TEAM_ID` and
`DOMAIN_PROVISIONER_GIT_BRANCH`) to be unset:

| Key | Purpose |
|---|---|
| `DOMAIN_PROVISIONER` | Set to `dns` to opt in on a prepared self-hosted edge. When unset, the Vercel pair selects Vercel or, if absent, manual mode. |
| `APP_CUSTOM_DOMAIN_TARGET` | DNS mode requires an explicit public DNS hostname for the `CNAME` instructions. In other modes the platform host is the default. |
| `DOMAIN_PROVISIONER_APEX_A_RECORD` | Optional IPv4 address for `A` instructions. DNS mode requires a public address and uses actual DNS zones to identify apexes; legacy modes use the two-label rule. Without an apex address, connect a subdomain. |
| `DOMAIN_CHECK_SECRET` | Required in DNS mode only. Generate a dedicated key from 32 random bytes, for example with `openssl rand -hex 32`, and use the same value on all web replicas. It must differ from `CRON_SECRET`, `EMAIL_DISPATCH_SECRET`, `MARKETING_TICK_SECRET`, `OPERATOR_SECRET`, `PROD_OPERATOR_SECRET`, `STAGING_OPERATOR_SECRET` and `SECRET_FINGERPRINT_READ_SECRET`. |
| `DOMAIN_PROVISIONER_TOKEN` | Part of the Vercel configuration; leave unset in DNS mode. See the warning below. |
| `DOMAIN_PROVISIONER_PROJECT_ID` | The project the domains attach to. Required together with the token. |
| `DOMAIN_PROVISIONER_TEAM_ID` | Set when the project lives in a team. |
| `DOMAIN_PROVISIONER_GIT_BRANCH` | Legacy Vercel-mode deployments only: routes attached domains at a branch deployment (for example `staging` on legacy Vercel staging). Leave unset in DNS or manual mode on Kubernetes. |

These keys deliberately avoid the `VERCEL_` prefix: the platform injects its own
`VERCEL_*` system variables (including a project id) into every deployment, and
a name collision there would read as half-configured provisioning.

The scheduled check runs at `/api/internal/domain-check` every 15 minutes and
authenticates with `CRON_SECRET`.

A Vercel token carries every permission its owner has across the whole team —
it cannot be limited to one project or to domain operations. Anyone who reads
`DOMAIN_PROVISIONER_TOKEN` out of the runtime can read environment variables, trigger
deployments and delete projects. Issue it from a dedicated team member with the
narrowest role that can attach domains, never from the team owner's account,
and rotate it whenever anyone with runtime access leaves.

### Manual mode

With neither DNS nor Vercel selected, adding a domain stores the row and shows
routing instructions without calling an external provider. In manual mode, a
pending custom domain does not route to the workspace even on a single-workspace
installation. After confirming control of the name and that it points to this
installation, an operator can approve a manual row:

```sql
WITH approved AS (
  UPDATE tenant_domains SET verified = true, verified_at = date_trunc('milliseconds', now())
  WHERE domain = 'shop.example.net' AND kind = 'custom' AND provider = 'manual' AND verified = false
    AND created_at > now() - interval '7 days'
  RETURNING id, tenant_id, verified_at
), assigned AS (
  INSERT INTO surface_assignments (tenant_id, role, domain_id, updated_at)
  SELECT tenant_id, 'main', id, verified_at FROM approved
  WHERE NOT EXISTS (
    SELECT 1 FROM tenant_domains other
    WHERE other.tenant_id = approved.tenant_id AND other.kind = 'custom' AND other.verified AND other.id <> approved.id
  )
  ON CONFLICT (tenant_id, role) DO NOTHING
  RETURNING tenant_id, domain_id, updated_at
)
INSERT INTO surface_assignment_events (id, tenant_id, role, previous_domain_id, new_domain_id, actor_user_id, at)
SELECT 'manual-approval:' || domain_id || ':main', tenant_id, 'main', NULL, domain_id, NULL, updated_at FROM assigned;
```

The statement applies the first-verification policy above. Running servers see
the approval within 60 seconds. Change any other assignment afterwards with
`tenant surfaces set <role> <domain>` or `tenant surfaces clear <role>`, not in
SQL, so the role checks, the events and the cache clearing apply.

Do not use SQL to approve a DNS-mode attachment. Scheduled checks in manual mode
only expire old pending rows; they never verify a domain. For unrelated custom hostnames, the bundled Caddy configuration
requires a verified row at the private `/internal/domain-check` endpoint before
issuing a certificate.
