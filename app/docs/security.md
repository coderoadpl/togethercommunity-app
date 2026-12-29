# Server edge security

Potential vulnerabilities must be reported privately through the repository
[security policy](../../SECURITY.md), not through a public issue or pull request.

Together serves its SPA and API on the same origin. Session-backed API routes do
not expose CORS headers. Better Auth validates `Origin` on its authentication
POST routes, and its session cookies remain `HttpOnly` and `SameSite=Lax`;
production enables the `Secure` flag. Cookie scope and the passkey relying
party are derived from the host of each request: a host under the base domain
gets `Domain=.<baseDomain>` and the base domain as its relying party, so one
session and one passkey cover the platform host and every tenant subdomain,
while a verified custom domain gets host-only cookies and its own relying
party and therefore remains a separate credential world. A `localhost` base
domain and single-tenant deployments keep host-only cookies and the configured
host as the relying party. Non-local authentication origins are HTTPS-only. HTTP origins are composed only
for `localhost` and its subdomains, and boot rejects an HTTP `APP_BASE_URL`
outside local development.

The relying party of a passkey request comes from the host of the request
being served, never from a client value. The platform host and hosts one label
under the base domain get the shared base-domain relying party by the
base-domain rule. Any other host gets a relying party only when the workspace
domain lookup resolves it to a verified custom domain of an active workspace
and that domain is an account host, one that serves Studio or the Member area
(see [Surface assignments](custom-domains.md#surface-assignments)); that domain
is then its own relying party. The domain lookup runs on each passkey request,
so removing a domain or suspending its workspace reaches passkey requests at
once. Whether the domain serves an account surface comes from the per-process
surface cache described under [Account host origins](#account-host-origins).
A ceremony on a custom domain also needs that domain's own origin in the
trusted-origin list, which reads the same cache. Any
other host — a pending or failing domain, a public host, a domain of an
inactive workspace, a deeper subdomain or an unrelated host — gets no relying
party: in the sign-in adapter the passkey registration and sign-in ceremonies
and the passkey list answer `403` with `PASSKEY_UNAVAILABLE_ON_HOST`. On a
public host a request never gets that far: at the application boundary every
`/api/auth/*` path is an account route, which answers `404` there before the
adapter runs (see [API host classes](#api-host-classes)). The application's
request-origin check also runs before the sign-in adapter and refuses a
state-changing request from a host and origin it does not admit with its own
`403` and `forbidden` code, so on a removed custom domain verifying a
registration or a sign-in, renaming and deleting never reach the sign-in
adapter. Renaming and deleting a passkey are not scoped to a relying party;
they act on one of the signed-in member's own passkeys by its ID on any host
the application admits. Deleting, like registering, also needs a signed proof
cookie that the password check sets for five minutes, and every passkey change
is refused in an impersonated view.

Passkey registration and sign-in check the origin together with the relying
party. On the shared relying party they accept the configured platform origin
and origins trusted explicitly for the request that fall inside the base
domain. On a host one label under the base domain, they also accept that host's
own origin at the configured scheme and port when an existing workspace
wildcard already covers it. A wildcard does not make other workspace origins
eligible for that ceremony. The added entry comes from the host of the request
being served, not the `Origin` header or the origin the credential reports. On
a custom domain only that domain's own trusted origin is accepted; the platform
origin and other workspace origins are not. This narrowing applies only to the
origins a passkey ceremony expects in the credential; the general origin check
of auth requests uses the unchanged trusted-origin list on every route.

Each passkey records the relying party it was registered under (`rp_id`).
Registration excludes, and sign-in offers, only passkeys of the current
relying party, and a sign-in that presents a passkey of another relying party
answers `401` with `PASSKEY_NOT_FOUND` before any verification. Passkeys
registered before the column existed have no recorded relying party; WebAuthn
still binds each of them to the relying party it was created for, and its
first successful sign-in records that relying party. A new passkey is stored
with its relying party in the same insert that creates it; a registration
whose request has no relying party stores nothing.

A custom domain's relying party also accepts only passkeys registered while
its current domain record existed: a passkey whose creation time is earlier
than the creation time of the verified domain record serving the host, or
unknown, is treated like a passkey of another relying party. Removing a domain
deletes its record, and adding the domain again, by the same workspace or by
another one, creates a new record, so a passkey registered under the earlier
record never signs in again, and never signs in to a workspace that verifies
the domain after another workspace removed it. Members register a new passkey
on that host instead. When this rule is first deployed, it stops every passkey
on a custom domain whose creation time is earlier than the creation time of
that domain's current record, both after a domain was removed and added again
and where a domain record's creation time was written later than the record
really came into being; such a member signs in another way and registers a new
passkey on that host.

When a custom domain is removed, its record loses its verification through a
change made outside the application, the domain no longer serves Studio or the
Member area, or its workspace becomes inactive, the passkeys registered under it keep that relying party and cannot
sign anyone in, because no host serves that relying party. A passkey that no
host can use any more stays in its holder's passkey list on every host that
serves the list, marked as no longer working; deleting it is the only action
the Security panel offers for it. The list holds at most 100 passkeys of an
account, the page size the sign-in library applies when it reads them in no
defined order, and the marking applies to those rows only; a member with more
passkeys sees further ones after removing listed ones. The list shows a
passkey of a relying party that another host can still use only on that
host. If the same domain record
becomes a verified account host of an active workspace again, its passkeys work
again; a domain that was removed and added again keeps its earlier passkeys
unusable, as described above.

A passkey without a recorded relying party is never marked as no longer
working, even when it was registered on a custom domain that has since been
removed. The platform host and hosts one label under the base domain list it
as working, and its holder can delete it there after a fresh password check.
The host of a verified custom domain that is an account host of an active
workspace lists it as working only when its creation time is not earlier than the creation time of
that host's domain record, and does not list it otherwise. A host without a
relying party, such as the removed domain itself, serves no list.

A custom domain serves only the surfaces assigned to it, as listed in
[Surfaces a host serves](custom-domains.md#surfaces-a-host-serves). When the
request reaches the server, a public host, one that serves neither Studio nor
the Member area, answers `/panel` and paths below it, including encoded and
mixed-case forms, with `404` and no `Location` header, so the answer does not
reveal or link to the Studio address. On legacy Vercel deployments only the
paths that `app/vercel.json` forwards reach the server; for other paths, `/panel`
among them, the web app answers there instead of this rule. Dot segments that
the URL itself resolves (`/panel/../legal`, `/panel/%2e%2e/legal`) are resolved
first. The path is then percent-decoded up to three times, with `\` read as `/`;
a path that still holds a `..` segment, for example through an encoded
separator (`/panel/..%2Flegal`, `/panel/..%5Clegal`) or a doubly encoded dot
segment (`/panel/%252E%252E/x`), answers `404` on every host. A run of escapes
that is not valid UTF-8, such as `%FF`, keeps its escapes above `%7F` as written
while the rest of the path is still decoded, so `/%70anel/%FF` belongs to
Studio. A document on a host that does not serve it is redirected only to an origin resolved from the workspace's own
surface assignments, with the request path appended to that origin. While the latest scheduled check of
the Studio override host failed, the platform subdomain
[serves Studio itself](custom-domains.md#recover-studio-when-its-address-breaks)
instead of redirecting, or instead of the `404` it answers as a public host when
the Member area has its own domain too; sign-in, sessions and capabilities there are the ones the
platform subdomain always has, no other host changes what it serves, and the
check never changes a domain's verified state. During such a failure the anonymous
surface map of the platform subdomain lists `studio` among its surfaces, but
still leaves the Studio address out if it does so while Studio is reachable.
Studio reads the failing address from the surface assignments,
`GET /api/tenant/surfaces`, which require `tenant:domain:read`. These
redirects and `404` answers carry `Cache-Control: no-store`. API routes are
outside this rule.

An ordinary sign-up or resend verification link carrying an account ID is
refused if that ID does not match the account holding the address when the link
is opened. Links already issued without an account ID remain usable until they
expire. On a rollback to Better Auth 1.7.15, the account-ID check is not applied
to outstanding links. They retain their original expiry: one hour from issue,
the [library default](https://github.com/better-auth/better-auth/blob/v1.7.28/packages/better-auth/src/api/routes/email-verification.ts#L17-L27),
which this app does not override. The library's change-of-address flow is disabled.

A remembered sign-in clears any stale session-only marker. The authentication
library's revocation routes expire the browser's session cookie when revoking
the current session or all sessions, using the same scope and security attributes
as when it was issued. The web account pages use the application's own
session-management routes (`listMyAccountSessions`, `revokeMyAccountSession`,
and `revokeMyOtherAccountSessions` in `apps/server/src/internal-app.ts`). Those
routes revoke the stored sessions through `revokeSessions` in
`adapters/auth/create-auth.ts` and do not send an expiry cookie; that behaviour
is unchanged.

On every API route, a path or query parameter that decodes to a NUL, which
PostgreSQL cannot store, keeps the text `%00`: permission checks run as for any
other value, then the route answers as for any unknown value. A list cursor or
tag list that a route decodes again, and a course, lesson, module or coupon id on
a shop management route, is refused with `400` instead.

## Session tokens and browsers

Better Auth's bearer plugin copies the session cookie value into a readable
`set-auth-token` response header (listed in `Access-Control-Expose-Headers`)
whenever a response sets the session cookie, and its sign-in, sign-up,
two-factor, session and session-list JSON bodies carry the session `token`.
A script on the page could read either and replay it as
`Authorization: Bearer` from anywhere for the rest of the session's lifetime,
on the platform host and on every workspace where the user has a role, which
defeats the cookie's `HttpOnly` flag. The auth adapter (`adapters/auth/browser-session-token.ts`,
applied to every Better Auth response by `createAuth`) therefore strips them
from responses to browser requests. A request counts as a browser when it
carries `Sec-Fetch-Site` or a cookie under the Better Auth session cookie name
(with or without the `__Secure-` prefix, whatever its value, so an empty one
under one name cannot mask the other). Current browsers send `Sec-Fetch-Site` on HTTPS and
`localhost` origins, and page scripts cannot set or remove it; Chrome before
76, Firefox before 90 and Safari before 16.4 (on macOS and iOS), browsers and
in-app webviews built on those engine versions, and plain-HTTP local
development hosts a browser does not treat as potentially trustworthy do not
send it, which is why a cookie-bearing request is treated as a browser too.
Such a request gets no `set-auth-token` header, no
`Access-Control-Expose-Headers` entry for it, no top-level `token`, no
`session.token` and no `token` on session-list entries.
Cookies, status codes and every other field stay unchanged, so browser
sign-in, sign-out, magic-link, passkey, two-factor and impersonation flows run
on the `HttpOnly` cookie alone; the web app never reads the token. The CLI,
the auth end-to-end harness and server-to-server smoke checks send neither
header nor session cookie (they authenticate with `Authorization: Bearer`) and
still receive the token they authenticate with. A non-browser client that keeps
a cookie jar (a cookie-keeping HTTP session object, `curl -b`/`-c`) is treated
as a browser once its jar holds the session cookie: a later sign-in that still
sends that cookie gets the new session cookie but no `set-auth-token` header and
no body `token`. Such a client keeps using the session cookie it holds, or signs
in from a client without a cookie jar. A backend that signs in to obtain a
bearer token gets no token to hand on when that request carries
`Sec-Fetch-Site` or a session cookie, the only two triggers of the strip.
Separately, such a backend should forward no other browser metadata either
(the remaining `Sec-Fetch-*` headers), even though they do not trigger it.
The auth end-to-end run (`scripts/auth-e2e.ts`) signs a browser in with a
virtual passkey, by identifier and as a discoverable credential, and asserts
that each `/passkey/verify-authentication` response (whose unstripped body
carries `session.token`) has no `set-auth-token` header, no
`Access-Control-Expose-Headers` entry for it, no `token` and no
`session.token`. It also signs in without `Sec-Fetch-Site` while sending an
empty secure-prefixed session cookie next to a valid plain one, and asserts the
same for that response.
Nothing stored changes; removing the wrapper restores the previous responses.

Remaining gaps (not closed by this change):

- A response that creates a session (sign-up, sign-in, two-factor, magic-link,
  passkey or One Tap) to a browser that sends no `Sec-Fetch-Site` (Chrome
  before 76, Firefox before 90, Safari before 16.4, browsers and in-app
  webviews built on those engine versions, or a plain-HTTP local development
  host the browser does not treat as potentially trustworthy) still carries the
  token, because that request has no session cookie yet. Every later
  cookie-bearing response is stripped.
- Google One Tap hands its credential (a Google ID token) to page JavaScript
  before the page posts it to `/api/auth/one-tap/callback`. A script already
  running on the page can intercept that credential and exchange it for a
  session. A server-issued nonce bound to the One Tap prompt would close this
  and is the follow-up. The One Tap leg of `scripts/two-factor-e2e.ts` bypasses
  the login document's content security policy and uses a fake Google provider,
  so it proves the callback and the response it gets, not that the production
  prompt loads (see [the Google smoke notes](social-google-smoke.md)).

Better Auth's provider-token routes `/get-access-token`, `/refresh-token` and
`/account-info` are disabled (`disabledPaths`, answering 404): the app never
calls them, and they would hand a page script the stored Google ID token,
which could then be exchanged for a fresh session. For the same reason the
Google provider sets `disableIdTokenSignIn`, so `/sign-in/social` accepts only
the redirect flow the web app uses; One Tap keeps its own callback route.

Follow-up (defence in depth, not needed to close the browser leak):
`bearer({ requireSignature: true })` would stop a raw `session.token` read
from the session table (a backup, a replica, read-only SQL access) from
working as a bearer credential without the auth secret. Before it can be
enabled, the clients and harnesses that send the unsigned body `token` as
`Authorization: Bearer` must switch to the signed `set-auth-token` header:
`apps/server/src/request-origin.auth.test.ts`,
`shop-management-switch.test.ts`, `shop-integration-routes.test.ts`,
`shop-settings-routes.test.ts`, `shop-proposal-groups.test.ts`,
`shop-propose-mode.test.ts`, `change-proposal-panel.test.ts`,
`shop-assets-routes.test.ts`, `shop-catalog-routes.test.ts`,
`shop-order-routes.test.ts`, `shop-management-keys-legacy-isolation.test.ts`
and `sign-in-events.test.ts` under `apps/server/src/`, plus `scripts/stripe-webhook-old-api-redelivery.test.ts`,
`scripts/change-proposal-replay.test.ts` and `scripts/shop-machine-replay.test.ts`.
Outside integrators that copied the body token would need the header too.

## Unsafe request origins

Every `/api/*` request other than `GET`, `HEAD` and `OPTIONS` passes an origin
guard before impersonation, identity resolution or route mutations. The explicit
method/path inventory in `apps/server/src/request-origin-policy.ts` classifies
session, optional-session, authentication and independently authorized routes.
Application construction and coverage tests reject an unclassified unsafe route;
the runtime fallback is protected, not exempt. There is no public/internal prefix
exemption and no exemption based on a credential-shaped header alone.

For cookie-authorized operations, `Origin` must be an exact HTTP(S) origin from
the request target's trust set: the configured application/platform origin,
the target tenant's generated subdomain, and its verified custom domains that
are account hosts (see [Account host origins](#account-host-origins)). Scheme
and effective port matter. Domain verification is read on each decision,
without a stale allowlist cache; only which verified domain is an account host
comes from the surface cache. Host routing takes precedence over `X-Tenant`; an unknown host cannot
become trusted by supplying that header. Account/authentication endpoints on the
platform host do not expand their trust set using a tenant header. A configured
application, platform or deployment authentication host that does not resolve to
a tenant (for example an `APP_BASE_URL` host shaped like a subdomain of the base
domain) is treated as tenantless and trusts only the configured origins; any
other host whose tenant resolution fails is rejected. A sibling tenant's origin
is never implicitly trusted.

The request authority must itself match one of those configured/verified origins.
The scheme and port come from `APP_BASE_URL` (custom domains use HTTPS), not
`Forwarded` or `X-Forwarded-*`. This also supports TLS-terminating deployments
without trusting client-supplied proxy headers. In local development only, the
shipped `http://localhost:48730` API configuration composes the explicit Vite
`http://localhost:48731` origin and corresponding tenant subdomains. The Vite
proxy preserves `Host`. Other ports are not implicitly accepted.

A missing `Origin` is accepted only with `Sec-Fetch-Site: same-origin` for a
validated target. `same-site`, `cross-site` and `none` require an allowed Origin;
`same-site` alone does not protect sibling tenants. Contradictory same-origin
metadata, malformed/multiple/opaque (`null`) origins and missing browser metadata
on cookie-authorized mutations fail closed. Rejections use the normal JSON error
seam, HTTP 403 and the stable `forbidden` code. Installed PWAs follow the same
rules. Origin permission does not grant CORS access, tenant capabilities or
cross-site cookie availability.

The independently authorized exceptions retain their own mandatory checks:
tenant API keys for import/M2M/automation and shop management, Stripe and SNS/SES provider signatures,
and scheduler/operator shared secrets. Session-backed API routes also accept a
successfully verified CLI bearer token without browser metadata: verification
runs with cookies removed, and downstream processing receives no ambient cookies
on this path. An invalid bearer that falls back to a cookie is not exempt.
Requests without any session authority still receive the route's ordinary
unauthorized response rather than gaining a session from the guard.

Better Auth browser mutations, including sign-in, password recovery, passkeys and
two-factor challenges, remain protected even when a bearer header is supplied.
CLI authentication POSTs already send their canonical API Origin, including
provisional two-factor cookie requests. Better Auth's own CSRF and callback
validation remain enabled; its trusted-origins list, which keeps the configured
base-domain wildcards, is not the tenant trust set. Safe OAuth/magic-link GET
callbacks retain their protocol validation. A new POST callback needs an
individually reviewed protocol exception, not a wildcard.

Guest checkout and survey submissions that carry no credentials, or credentials
that resolve to no signed-in user, pass the guard from any origin, including a
sales page hosted elsewhere, because they hold no ambient authority. When they
carry the session of a signed-in user, they use the exact-origin policy before
checkout test-mode authority or member attribution. The sign-in resolver, coupon
lookup and direct sales-link guest handoff keep their existing public validation; the direct
handoff retains its local-origin restriction. Embedded newsletter/signup forms
keep their explicit JSON/CORS allowlists and external HTML form-post flow and do
not consume session authority. Development-only writes retain their composition
gate and headerless automation support but reject foreign browser origins.
Scoped-token mail endpoints outside `/api` are inventoried separately: RFC 8058
one-click unsubscribe POSTs, confirmation, preference and double-opt-in POSTs
continue to accept server-to-server delivery without browser metadata.

This boundary does not isolate account-level cookies from trusted scripts already
running on a tenant's own origin. The shared-cookie vendor-script exposure
accepted in the repository policy remains; solving it requires cookie/account
isolation rather than a broader claim about CSRF protection. Such a script can
act with the cookie while the page is open, but apart from the remaining gaps
listed in [Session tokens and browsers](#session-tokens-and-browsers) it cannot
read the session token from auth responses or take a stored Google ID token to
mint a new session.

### Account host origins

An **account host** of a workspace is a verified custom domain whose surface set
contains Studio or the Member area; a public host (see
[API host classes](#api-host-classes)) is not one. In a workspace without
surface assignments every verified custom domain is an account host, as before
surface assignments existed. A pending domain, a domain of another workspace and
an unregistered sibling subdomain are never account hosts, even when the
browser treats them as the same site.

The request origin check above, the sign-in library's trusted origins and the
passkey host check all take the surface assignments from the one per-process
surface cache that the host-class guard uses. They differ in where the verified
domains come from:

- The trust set of the request origin check contains the platform origins, the
  workspace's generated subdomain and its account hosts. The check reads the
  workspace's verified custom domains from the database on each decision and
  uses the cached assignments only to decide which of them are account hosts.
  It refuses the origin
  of a public host of the same workspace, including a checkout return origin,
  of a sibling subdomain that is not an account host, of another workspace's
  domain and of a pending domain. The same trust set applies to every
  origin-checked route class (`account`, `checkout` and `any`): a public host
  is never in it, so a request that needs an allowed origin and targets a public
  host is refused. On a public host the host-class guard has already removed
  the cookie, so guest checkout passes as a request without credentials.
- The trusted origins of the sign-in library are computed for each request from
  the request host: the configured origins and the account hosts of the
  workspace that host resolves to; a host that resolves to no workspace gets
  the configured origins only, and `X-Tenant` does not change the result.
  Without a request (server-side calls) the list is the configured origins.
  The account hosts in the list come from the surface cache, verified domains
  included.
- A custom domain gets a passkey relying party only when it is an account host.
  The domain lookup runs on each request; whether the domain serves an account
  surface comes from the surface cache.

When a lookup fails, each of the three refuses, adds no origin, and the next
request reads again. How the refusal reaches the client differs by path:

- The request origin check rejects when either the domain list or the surface
  assignments cannot be read, and the request ends in `500` through the server
  error seam, or in a retryable `503` for a lock error on a request that is safe
  to repeat ([Answers to lock errors](data-atomicity.md#answers-to-lock-errors)).
- When the trusted-origin list cannot be computed as the sign-in handler
  starts, the handler rejects and the request also ends in `500` through the
  server error seam.
- The passkey host check and the sign-in library's own origin check run inside
  the library's router. A failure there ends in the router's own `500`
  response, which does not pass through the server error seam; no passkey
  challenge, credential or session cookie is issued.

Only a session holding `tenant:settings:write` (the workspace owner) changes
surface assignments; the [Surfaces card](custom-domains.md#surfaces-card) in
Studio shows other staff a read-only view and the routes refuse them with
`forbidden`. When a change moves Studio off the host in the browser, the card
leaves with a full document navigation to the new Studio origin, which comes
from the workspace's own verified domains as listed by the routing view; no
session or token travels with it, so the owner signs in again there.

Session cookies stay host-only on every verified custom domain (no `Domain`
attribute). That decision reads only whether the host is a verified custom
domain and does not depend on surface assignments. The base domain and its
workspace subdomains never reach this lookup. Any other host that is not a verified custom domain is
looked up again on every request, because a negative answer is never kept, so
every sign-in request that reaches the sign-in adapter on a domain after its
verification gets a host-only cookie. A positive answer is kept per process for up to five seconds:
after a removal or an unverification the cookie decision can stay host-only for
up to five seconds, while the passkey host check that follows it reads the
domain again and refuses at once.

Stated limits: the surface cache keeps a workspace's verified domains and
assignments for up to 60 seconds per process. The process that commits a
verification, a removal or an assignment change clears its entry at once.
For the request origin check, whether a domain is verified is never cached: in
every process, the origin of a removed or no longer verified domain is refused
on the next request. What another process can keep for up to 60 seconds is
which verified domain is an account host: after an assignment change it can
keep accepting the origin of a host that has just become public, and keep
refusing the origin of a host that has just become an account host. The sign-in
library's trusted origins also take the verified domains from the cache, so
another process keeps trusting the origin of a removed domain on the
workspace's other hosts for up to 60 seconds. The passkey host check refuses a
removed domain at once. A request to a domain verified in another process does
not reach it when this process's surface cache entry for the workspace was
filled before the verification: that entry has no row for the domain, so the
host class guard answers `404` for every `/api/auth/*` path there for as long as
the entry lives, up to 60 seconds. A process that holds no entry for the
workspace reads the domains and assignments on that request and treats the
domain like the committing process. A host that has just become public stays an account host for the host
class guard and the passkey host check for up to 60 seconds. A direct database change outside the
application has the same windows in every process.

In the first moments after a verification, the process that commits it serves
the domain on the next request when the domain is an account host, that is when
its surface set contains Studio or the Member area: sign-in and passkeys work
there, its origin is trusted for sign-in and every session cookie it sets there
is host-only. When the surface set contains neither, the domain is a public host
and that process answers `404` at the application boundary for every
`/api/auth/*` path on it, as on every public host. Another process whose
surface cache entry for the workspace was filled before the verification
answers `404` at the application boundary for every `/api/auth/*` path on the
domain, passkey ceremonies and sign-in included, for as long as that entry
lives, up to 60 seconds, and issues no session cookie there in that time; after
that it behaves like the committing process. A process that holds no entry for
the workspace reads the domains and assignments on the first request and
behaves like the committing process at once.
In every process, the request origin check accepts the domain's origin on a
request to another account host of the workspace as soon as the assignments in
the process's surface cache make the domain an account host.

## Unverified custom-domain reservations

A new custom-domain attachment without proof is eligible for expiry 14 days
after creation. A final ownership check in the selected provider mode can preserve
it; an unavailable check defers cleanup. Ambiguous provider-verified flags from
older releases are preserved conservatively, not treated as fresh proof for new
attachments. A new attachment reclaims an expired name atomically under the old workspace and
domain locks, with removal evidence in the old workspace; the scheduled check
also removes at most 25 expired reservations per run. A domain with a successful
ownership proof, including TXT ownership without working HTTP routing, never
expires under this rule. Pending names remain excluded from host routing,
sign-in origins, passkey relying parties, surface assignments and certificate
admission. Re-adding a DNS name creates a new attachment and token. Neither a
stale verification nor expiry can change a replacement attachment. The refusal
for a name still held reveals neither its holder nor its deadline.
See [Pending reservations expire](custom-domains.md#pending-reservations-expire)
for the audit, cache and rolling-release behaviour.

## API host classes

Every `/api/*` registration with a concrete method has a declared host class
in `apps/server/src/route-host-class.ts`. All-method registrations under
`/api/` are limited to the mounts named there (`ALL_METHOD_API_MOUNTS`): the
middleware mounts and the terminal fallback that serves the sign-in paths and
the unknown-route answer. The fallback's sign-in paths, every path under
`/api/auth/`, are classified by that prefix as `account`. Building the
application throws, in the same way as for an unsafe route without an origin
policy, when a registration with a concrete method has no class, when a class
is declared for a route that is not registered, when an all-method registration
under `/api/` is not a named mount and when a named mount is not registered.
The [route table](route-table.md) lists the class of each route.

| Class | Answers on | Routes |
| --- | --- | --- |
| `any` | Every host | Public reads, the public checkout routes, survey submission, the marketing signup submission and its preflight, the e-mail change confirmation, the free lesson reader, health, and the machine-key routes under `/api/m2m/` and `/api/reports/` |
| `checkout` | Hosts that serve Checkout | Direct sales-link checkout, the analytics consent decision, the [test purchase link](#test-purchases-on-a-separate-checkout-host) exchange |
| `account` | Account hosts | Every path under `/api/auth/`, every session route, sign-in discovery (`/api/public/auth-config`, `/api/public/auth-resolve`), terms consent, workspace creation |
| `platform` | Every host | Provider webhooks, `/api/internal/*` operator and scheduler routes, local development routes |

Provider webhooks and scheduler calls keep the addresses they were issued with:
Stripe and SES addresses on the platform host or platform subdomain, ShipX and
Furgonetka addresses on the canonical origin, which can be a custom domain, and
scheduler calls on the deployment or cluster host. They authenticate with a
signature, a path token or a secret, never with a session.

The host class guard (`apps/server/src/host-class-guard.ts`) decides every
`/api/*` request that reaches it, before the origin guard, impersonation,
identity resolution and every handler. Five checks are registered before it
and run in this order: the sign-in provider boundary (`/api/oauth2/*` and the
sign-in client routes), the shop management keys switch, the body-size limit,
the public rate limiter and the unknown-route check. Their answers, for example
the rate limiter's `429` or the body-size refusal, come first on every host, so
the `404` of this section is the answer to a request those checks admit. When
it resolves the host, it uses the `Host` header and the `x-tenant` header with
the same function as every route (`resolveTenant`); the next paragraph says
when it resolves the host. A verified custom domain resolves from `Host`
alone, so `x-tenant` cannot change its class. The guard never reads
`X-Forwarded-Host` or `Forwarded`.

The guard resolves the host for every `account` and `checkout` route (a route
without a declared class counts as `account`). For an `any` or `platform` route
it resolves the host only when the request carries a header it would remove on
a public host (`Cookie`, and for an `any` route also `Authorization`), or, after
the handler, when the response sets `Set-Cookie` or `set-auth-token`. For every
other request the guard makes no lookup. A liveness request of
`GET /api/health/live` that carries `Cookie` or `Authorization` is resolved
like any other; the [liveness probe](kubernetes.md#probes) sends neither.

A **public host** is a verified custom domain whose surface set (see
[Surface assignments](custom-domains.md#surface-assignments)) contains neither
Studio nor the Member area. The surface set decides the API class only on a
verified custom domain. The platform host, a platform subdomain, a host
resolved through `x-tenant` or in single-tenant mode, and a host that resolves
to no workspace (an unknown host, a pending domain, an inactive workspace)
answer every API class whatever the surface map lists for them, also when every
surface has its own domain: the surface map's list for the platform subdomain
describes documents, not API routes. A host that resolves to no workspace is
then handled by the route as before. A workspace without surface assignments
has no public host, so its routes answer as before on every host.

On a public host:

- an `account` route and every path under `/api/auth/` answer `404` with the
  same body as a path that matches no route; the eight `/api/oauth2/*` routes
  instead answer their own `404` with `OAuth endpoint not found` on every host
  except the issuer host, because that check runs before the guard, and the
  four platform sign-in client routes also require the issuer host, whether
  the provider is on or off; the two workspace activation routes answer the
  same way while the provider is off;
- the request reaches every other route without its `Cookie` header, so the
  session cookie, the impersonation cookie and the staff checkout test-mode
  cookie are not seen, and every route that is not `platform` also loses its
  `Authorization` header, a `checkout` route answered on a public host
  included, so a bearer session is not seen; optional-session routes run as
  anonymous; on a host whose surface set contains Checkout, the
  [test-purchase marker](#test-purchases-on-a-separate-checkout-host) is the
  one cookie that stays;
- a `platform` route keeps `Authorization` for operator and scheduler secrets,
  and every route keeps `x-api-key`, so tenant API keys, shop management keys,
  application keys and the purchase smoke key work as on other hosts; because
  the browser credentials are already removed, their refusal of a request that
  also carries a cookie or `Authorization` does not apply there;
- the response, an error answer included, leaves without `Set-Cookie` and
  `set-auth-token`, except the test-purchase marker's own `Set-Cookie` on a
  host whose surface set contains Checkout.

A `checkout` route answers the same `404` on a verified custom domain whose
surface set does not contain Checkout. On a verified custom domain whose surface
set contains Studio or the member area but not Checkout, only the test-purchase
marker is removed, from the request's `Cookie` header and, as its own
`Set-Cookie`, from the response, and every other credential is kept in both
directions.

When the surface lookup fails, an `account` or `checkout` route answers `500`
(or the retryable `503` of [Answers to lock errors](data-atomicity.md#answers-to-lock-errors))
and never reaches its handler. An `any` or `platform` route that needs the
lookup is then handled as on a public host, so health checks and webhooks keep
answering.

The guard reads the same per-process surface cache as the surface map
([Surface assignments](custom-domains.md#surface-assignments)). After an
assignment change, a verification or a removal, the process that commits it
sees the new host classes at once; other processes see them within 60 seconds.
In another process, a domain verified after that process filled its cache
entry is a public host until the entry expires.

### Test purchases on a separate Checkout host

When Studio and Checkout are on different hosts, the staff test-mode cookie,
which belongs only to the host where it was set, never reaches the Checkout
host. The staff session reaches it only where it is valid there: a session
signed in on a platform host of a multi-tenant installation is scoped to the
platform's base domain and also
reaches a Checkout host that is the workspace's platform subdomain, a session
signed in on a verified custom domain is host-only, and a custom domain that
serves Checkout without Studio or the member area receives no cookie but the
test-purchase marker. Where the staff session reaches the Checkout host, a
staff test-mode cookie set on that host decides the mode before the marker. A staff member starts a
test purchase from the product editor instead. The `account` route
`POST /api/checkout/test-purchase-token` requires a signed-in owner or admin
with `product:write`, refuses impersonation and every key, and mints a random
256-bit token only where the Checkout host the workspace resolves differs from
the Studio host the request arrived on; on a shared host, and for a request
whose `Host` is missing or unreadable, it refuses with a `validation` error,
and on a shared host the product editor offers no **Test purchase** button.
The token is bound to the workspace, to the name of the Checkout host the
workspace resolves at that moment and to the minting account. Like any
same-origin session write, the request must come from the Studio page's own
origin: a request whose `Origin` is not the host it arrived on is refused with
the origin guard's `403`, whatever its credential. A verified bearer session
without an `Origin` still mints. The token is valid for 10
minutes and can be redeemed once. The database stores only its SHA-256 digest;
the plain value appears in no log line, telemetry attribute or error text.

The token travels in the URL fragment of the Checkout link
(`#test_purchase_token=…`). Browsers never send a fragment to a server, so the
token does not reach access logs, the edge, the `Referer` header or analytics.
The web app removes the token from the address bar and history when it starts,
before error telemetry and the router read the address, and the checkout page
then sends it once, in the JSON body of a same-origin
`POST /api/public/checkout/test-purchase`. A request body is acceptable for the
same reason as a password form: it is encrypted in transit and request bodies
are not logged.

The exchange route is a `checkout` route, rate-limited like the other public
writes, and requires an `Origin` equal to the request host. It marks the row
redeemed in one conditional database update, so of two concurrent exchanges
exactly one succeeds. An expired, used, unknown, malformed, other-workspace or
other-host token and a cross-origin request all get the same `404` answer.

A successful exchange sets the test-purchase marker: an encrypted, host-only
cookie (`__Host-together_checkout_test` over HTTPS) that is `HttpOnly`,
`SameSite=Strict` and `Path=/`, has no `Domain` and lasts one hour. It names the
workspace, the host and the minting account and grants payment test mode for
that workspace's checkout on that host and nothing else: it is not a session
and signs nobody in. Every use checks again that the minting account still holds
a staff grant. The marker and the staff test-mode cookie are both cleared when a redirect
test checkout session is created; for an inline payment form it stays until the test payment is
confirmed as paid, and otherwise it lapses after its hour. Without a valid marker a public host always
runs live mode; a live purchase neither needs nor accepts the token, and a
token cannot turn a live checkout into a test one by itself. Where Studio and
Checkout share a host, the staff switch works as before and needs no token.
A marker can still sit on such a host, for example one set before the
workspace moved Checkout onto the Studio host; turning the switch off clears
the marker too, so selecting live runs live. Every single-product, sales-link
and cart checkout request of the web app names the mode the page displays
(`expectedMode`); a server that resolves another mode refuses it with
`Checkout mode changed` and creates no session, and the page reads the mode
again. This also holds after the browser's Back button: the redirect test
session cleared the marker, so a page restored in test mode is refused instead
of opening a live session. A server whose cart request schema predates the field
refuses a cart request that names it, so during a rolling deploy from such a
release, or after a rollback to it, a cart page of the newer release gets a
validation error and starts no payment until a retry reaches a newer server or
a reload brings the older page. The server still accepts a request that names no
mode.
Stored tokens are removed by the scheduled purge one day after they expire.

### Absolute links between surfaces

The web app builds an absolute link to another surface only from the origin the
server published for that surface in `GET /api/public/surfaces`, never from user
input, a query parameter or the page's own host. The helper accepts only a path
that starts with one `/` followed by neither `/` nor a backslash and that holds
no tab or line break, which browsers strip from a URL before they read it, and
it keeps the result only when its origin equals the published origin. A public host is never
given a Studio origin, so it can link to no Studio address
([Links between surfaces](custom-domains.md#links-between-surfaces)).

The address of an external storefront is workspace data. The server publishes it
only when it is an `https` origin whose host no other workspace has registered,
and the web app puts it in a link only after the web-address filter of the
storefront pages, which accepts `http` and `https` addresses and drops any other
scheme.

## Account and delivery boundaries

A signed-in account visiting another platform tenant without a staff grant or
membership receives a successful `/api/me` response with `tenantAccess: "none"`
and null tenant fields. The web shell presents that tenant’s public visitor
experience with an account notice, a workspace-picker link, and an account-switch
action; studio routes redirect to the visitor home. The picker includes both staff
workspaces and member communities. Tenant membership and staff grants remain
mandatory for tenant-scoped capabilities; a staff grant is either a direct
workspace grant or a role derived from the organization the workspace is linked
to (see [Organization-derived workspace roles](#organization-derived-workspace-roles)).
Custom-domain cookies remain host-scoped,
and visiting a tenant never creates a membership.

Magic-link, password-reset, e-mail-verification and marketing-confirmation
links are built from the resolved tenant, never from the request `Host` or a
client `x-forwarded-proto`. A tenant resolved by subdomain — including one
matched through a `subdomain` domain row — gets its own subdomain origin on
the scheme and port of `APP_BASE_URL`, a tenant resolved through a verified
custom domain gets `https://<domain>` on the HTTPS port of `APP_BASE_URL`, and
`X-Tenant` routing and single-tenant mode use that tenant's canonical verified
custom origin or generated tenant origin. Tenantless delivery uses `APP_BASE_URL`;
unsafe authentication requests on unknown hosts are rejected by the origin guard
before delivery context is installed. Delivery contexts for the three
authentication flows are keyed by e-mail address, capped at 512 entries per
flow, and cleared once the request finishes, so a rejected request leaves no
residue for the next legitimate one.

Better Auth stores rate-limit windows in PostgreSQL so deployments, process
restarts, and serverless isolates share one bucket. Production boot requires an
explicit client-address mode. Set `AUTH_TRUSTED_PROXY_HEADER=direct` when Node
receives traffic directly and the socket peer is authoritative. The shipped
Caddy proxy overwrites `X-Forwarded-For` and uses `x-forwarded-for`; other
proxies must overwrite the selected header. Vercel uses the platform-written
`x-vercel-forwarded-for` header. Missing, malformed, and multi-hop configured
values are not treated as client addresses and emit one diagnostic per process.

A non-production deployment reachable without an access wall in front of it
sets `DEPLOYMENT_EXPOSURE=public`. Seeding and the demo reseeds then refuse, the
platform data reset is not composed, and the smoke-tenant reseed requires
configured non-demo passwords, deletes the password credential of every seeded
account that still accepts the shared demo password, ends the sessions of
seeded accounts and refuses if any seeded account still accepts it. The staging
publication command refuses to apply its public Ingress unless a read-only
count in each app pod finds no seeded account accepting the shared demo
password. Becoming public does not end existing sessions: they end at sign-out
or revocation, or when seven days pass without a renewal
(`AUTH_POLICY.sessionExpiresInSeconds` in `adapters/auth/create-auth.ts`), and
use renews them. The smoke-tenant reseed ends the sessions of seeded accounts at
once, so the operator runs one before the first publication. With
`INTERNAL_ROUTES=unproxied-only`, `/api/internal/*` answers 404 to every request
carrying the configured proxy header, so operator routes stay reachable only
around the proxy, for example through a port-forward.

Unauthenticated write routes carry their own PostgreSQL fixed-window limiter in
`rate_limit_buckets`: checkout session creation, sales-link checkout, coupon
validation, survey submissions, the marketing unsubscribe, preference and double
opt-in confirmation forms and Meta conversion consent decisions are limited per
client address and per resolved tenant,
and magic-link, password-reset, sign-up and verification requests are limited
per client address and per e-mail address. The client address comes from the
same trusted forwarding resolution as authentication, never from a raw
`x-forwarded-for`, and a request whose address cannot be attributed falls back
to one shared bucket. Rejections
answer `429` with `Retry-After` and a message that does not reveal which bucket
was exhausted. Public checkout session-status polling uses a separate per-IP
`checkout-status:ip` bucket of 600 requests per five minutes in production
(60,000 in development and staging), so several buyers behind one NAT can poll
without consuming checkout-start or coupon-validation capacity. The public
parcel locker lookup has its own `parcel-locker:ip` (30 per minute in
production) and `parcel-locker:tenant` (600 per minute) buckets, and every
call to the carrier, from that route or from checkout, draws on the
platform-wide `parcel-locker:global` budget (1,200 per minute), of which the
route may use at most its `parcel-locker:public` share (600 per minute), see
[Parcel locker lookup](#parcel-locker-lookup). The public VAT register lookup
claims `billing-lookup:ip` (5 per minute) and `billing-lookup:ip:daily` (10
per Warsaw day) per client address, and it and the staff lookup draw on the
daily `vat-register:tenant:daily` (30 per workspace), `vat-register:public:daily`
(60, public route only) and `vat-register:daily` (80) budgets, see
[VAT register lookup](#vat-register-lookup). Expired windows
are deleted by the KSeF dispatch run, which is scheduled every minute.

New passwords require at least 15 characters, with no character-class rules.
The 15-character floor is required because MFA remains optional; it applies to
registration, password reset, and password change. Existing imported accounts
with shorter passwords may still sign in, but any replacement password must
meet the current floor.

Open CORS covers public offer and payment configuration reads, coupon
validation, checkout-session start, auth configuration, and free lesson
previews so external creator sites can use the public checkout contract.
Sign-in method resolution (`/api/public/auth-resolve`) is excluded: it answers
CORS only to the platform host, the tenant subdomains of `APP_BASE_DOMAIN` and
the verified custom domains held in `tenant_domains`, never with a wildcard, and
a preflight from any other origin is refused. It answers every address on every
tenant with the same constant list — password, passkey and magic link — without
reading account records, so the answer carries no signal about an account.
Passkeys use discoverable credentials, including conditional browser autofill.
Password sign-in answers an unknown address and a stored credential given the
wrong password with the same status and the same body, and a magic-link request
answers a known and an unknown address the same way. These three POST endpoints
have a 300 ms response floor on accepted and rejected outcomes alike. The floor
does not bound database or delivery latency above 300 ms.

Administrator invitations activate after any successful mailbox-proving
magic-link sign-in on the tenant host, including completion of required
two-factor authentication; the link need not come from the invitation e-mail.
Ordinary e-mail verification and password sign-in do not activate invitations.
When magic-link sign-in verifies a previously unverified account, the same
locked transaction removes its password credentials, passkeys, two-factor
enrollment and pending user-bound verification values, including two-factor
challenges, revokes all existing sessions and resets two-factor status before
invitation activation. This invalidates authenticators and challenges created
before mailbox ownership was proved. Already verified accounts are untouched,
and ordinary e-mail verification preserves passwords and sessions. The mailbox
owner can set a password through the e-mailed reset flow and enroll new
authenticators. Invitation activation errors are logged without blocking
sign-in.

A magic link is consumed before the user is looked up or created and before the
session is written. When one of those steps fails with an infrastructure error
(not a refusal), the same unexpired link is stored again so the buyer can retry
it; a failed restore is logged with `reason=restore_failed` and only the name
and code of the error. Once the session exists, the link stays consumed. The
address comparisons under the account lock are refusals: when one finds that the
account moved to another address or no longer exists, the answer redirects with
`error=INVALID_TOKEN` and the link stays consumed; see
[the transaction guide](data-atomicity.md).

A zero-value checkout never reaches the payment provider, so nothing would
redeliver its completion. The checkout stores the synthetic event before it
records the order and redelivers it with the same event id on the retry
schedule of the stored event, for at most 8 attempts; see
[the payments guide](payments.md#terms-acceptance-on-the-together-checkout-page).
Once the stored event is final, the buyer e-mail is removed from it.

Each endpoint has separate IP and normalized email-hash buckets: production
defaults are 60 requests per minute per IP and 10 per 10 minutes per email,
with magic links limited to 5 per 10 minutes per email. Existing public auth
limits still apply. `PUBLIC_RATE_LIMIT_SIGN_IN_PER_IP_PER_MINUTE`,
`PUBLIC_RATE_LIMIT_SIGN_IN_PER_EMAIL_PER_10_MINUTES` and
`PUBLIC_RATE_LIMIT_AUTH_LINKS_PER_EMAIL_PER_10_MINUTES` override these budgets.
Development and staging retain higher defaults for automated suites. Rejections
return `429` with `Retry-After`. Sign-in telemetry records only the normalized
email's HMAC-SHA-256 digest keyed with `BETTER_AUTH_SECRET`, outcome and reason
codes. Provider logging retains errors while suppressing warnings and lower
levels. Magic links use the existing `auth-link:email` bucket without a second
sign-in email counter.

Anonymous tenant redirects increment only an aggregate hit counter after a
per-redirect minute bucket accepts the request. The default is 600 and
`PUBLIC_RATE_LIMIT_REDIRECT_HITS_PER_REDIRECT_PER_MINUTE` overrides it. The
bucket key contains only the tenant and redirect identifiers, so the counter
stores no visitor data. Exhausting the bucket skips the counter update without
blocking the redirect, making counts a lower bound during a traffic flood.

Webhook, unsubscribe, confirmation, and authenticated routes do not inherit
that policy. The lesson read resolves a session when one is present and falls
back to anonymous public capabilities, which reach lessons flagged as free
previews and nothing else.

All responses receive the secure-header baseline. The CSP permits Emotion's
runtime styles, HTTPS images and HTTPS lesson embeds. SPA documents allow HTTPS
network requests; other responses permit same-origin connections and Sentry
envelope delivery.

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
(which `app/scripts/generate-caddy-routes.ts` compiles into
`deploy/k8s/base/edge/caddy/vercel-routes.caddy` for the Kubernetes Caddy edge,
alongside the server middleware in `apps/server/src/app.ts`),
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
verified. The page injects the map script and stylesheet only
when the workspace has a Geowidget token, the buyer has chosen a parcel locker
option and opened the parcel locker picker, the checkout runs in live mode and the viewer holds no staff session
(owner or admin) for the workspace (owner decision 2026-11-05), so the map code
never runs next to a staff session or a Stripe test-mode purchase. Success,
sign-in, member and Studio documents never list that origin. Once the map
script has been injected, leaving the form document by any in-app navigation
becomes a full document navigation, as on the analytics success document, so the
map code never runs in sign-in or signed-in views. See [Shop](shop.md#content-security-policy-for-the-parcel-locker-map).
For the InPost map no other directive changes: `connect-src` and
`img-src 'self' data: https:` keep their base values. Routes and rewrites are
unchanged. Enabling the Furgonetka provider does not add any CSP source or
serve a buyer map key. Checkout still verifies typed Furgonetka pickup-point
codes through the server. See [the separate map proposal](shop.md#furgonetka-points-map).
The inline payment form is available only in local development and automated
tests. On the same three checkout form document kinds, the server middleware
conditionally lists `https://js.stripe.com` and `https://*.js.stripe.com` in
`script-src`, `https://api.stripe.com` in `connect-src`, and `https://js.stripe.com`,
`https://*.js.stripe.com` and `https://hooks.stripe.com` in `frame-src`, only when
`STRIPE_ELEMENTS_ENABLED=true`. No other directive or document changes. The flag
defaults to false; environment validation refuses true everywhere else:
`NODE_ENV` must not be `production` and `APP_ENV` must be unset, empty or `development`.
With it off, every document keeps its existing policy, including the parcel-locker
map allowance. Static hosting headers and the default policies in the generated
edge routes list no Stripe origin. The edge keeps a policy that the server sent.
Regression tests cover the flag and document scope as well as both static policy
files. No owner approval of these origins for any deployment is recorded.
Enabling the form on any deployment requires a separate change that links the
owner's recorded approval and accepts the residual base-domain session-cookie
exposure described in `app/CLAUDE.md`.
The page requests Stripe.js only when the local/test server enables the inline form,
the workspace has a verified publishable key and the buyer has submitted a
payable order; once requested, leaving the document becomes a full document
navigation. When a policy blocks Stripe.js, the page offers hosted checkout in
its place. For the limits of that fallback, see
[the inline payment form](payments.md#inline-payment-form).
Static headers cannot resolve tenant settings, test mode or cookie consent.
Their script allowance does not load either library: the client still requires a
configured ID, a live success return and the consent rule before loading.

Storefront documents — the shop pages, the sales-link page, the storefront not-found page and
`/brand.css` that the server renders while the [built-in
storefront](shop.md#built-in-storefront) is on — replace the whole policy
instead of extending it:
`default-src 'self'; script-src 'self' 'nonce-<nonce>'; style-src 'self' 'nonce-<nonce>'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self' <Checkout origin>; frame-ancestors 'none'`.
Two redirects (302) to the Checkout origin carry the same policy: the
`/offer/<slug>` one that a Storefront host without Checkout answers with for
`status=success` and `status=cancelled`, and the one that answers "Buy now" on the
product page.
No third-party source of any kind is listed, no `data:` or `https:` scheme is
allowed, and the only address outside the document's own origin is the
workspace's Checkout origin as a form target. The pages carry no
inline style attribute and no event handler; their only inline stylesheet
carries the request nonce. Only the product page and the cart carry an executable
script, one inline element with the same nonce, which on the product page stands
beside its structured data block: it contains no workspace data, requests only
`/p/<slug>` and `/cart` addresses and `GET /api/public/offer` of its own origin,
writes what the offer answers as text and never executes scripts from
the page it loads. The offer state it compares with is public offer data in escaped
data attributes. The cart in the browser's local storage is untrusted input. The
script keeps only lines whose product id is a UUID and whose quantity is within the
limits of the hosted cart, and sends them to `/cart`. The server parses them again
with the hosted cart's own rule, renders the products from the public offer with
HTML escaping, and builds the checkout and return addresses from the workspace's
own origins. The return address of a buyer on another host of the workspace
names that host in the `host` parameter of `/cart` on the Storefront origin.
`/cart` answers the parameter with a redirect (302) only when it names another
host that serves this workspace's storefront according to its domains and
surface assignments, which the server can hold for up to 60 seconds after a
change, and takes the host of the target from the workspace's stored domains or
its platform address, never from the parameter as written; any other value is
ignored, so the parameter cannot send a buyer outside the workspace. The script
itself opens another origin in one case: when the browser is not at the origin
the server wrote into the page, which comes from the same stored domains or
platform address and never from the request as written. Before it moves, it
writes only a note to the session storage of the tab, whose key holds the path
and query of the page. While the note is there, the tab does not move from the
same path and query at that origin again, whatever fragment the address carries,
and when the note cannot be kept the page does not move. The note is never
sent anywhere and only decides whether the page moves. The cart holds no
address, title or price, and `status` in the address of the cart only selects a
message (for `sold_out`, together with `product`, about a line that is already in
the cart) and, for `paid`, empties the cart of that browser when the address
carries the id that the browser stored when the buyer last followed a checkout
link there and the cart has not been opened since. The server makes a random id
each time it renders the cart with a checkout link, and the return address
carries it in `handoff`. The id belongs to the link of that one rendered cart
page: two openings of the same link share it, and if the browser stored it and
unless the cart was opened or another checkout link was followed in between, the
first paid return of either empties the cart, also while the other checkout is
still open. The script records the id of the followed link in a second local
storage value, in place of an earlier one, compares it with `handoff` and
removes it on every visit to `/cart` on the host that keeps the cart. When the
browser cannot store the id, an earlier one or none stays and the paid return of
that checkout keeps the cart, unless the earlier one is the same id. A link with
`status=paid` alone, or with an id other than the stored one, keeps the cart,
but like every such visit it removes the stored id, so the paid return of a
checkout that is open at that moment then keeps the cart too, unless the link of
that checkout is followed again after that visit. The id grants no access. The
server keeps it as part of the return address stored with the checkout and
decides nothing from it. The origin of that stored address is checked again when
the paid page reads the session status: once the workspace no longer accepts it,
the buyer gets no return link. A match proves only that this checkout link was
followed in this browser, not that a checkout opened from it was paid. The
product identifiers and quantities of a cart are therefore part of request
addresses and can appear in request logs.

The checkout sends a buyer back to the cart after a stock refusal only when the
`return` parameter it was opened with, once decoded, has exactly the form the cart
writes: `/cart` on the workspace's own Storefront origin with a non-empty `handoff`,
alone or after a non-empty `host`. The comparison uses the parameter as received, so an
address with a further parameter or a fragment is refused.
The checkout builds the new address from that origin and the refused product, and
copies nothing but the value of `host`, URL-encoded; the cart then applies the
rule for `host` described above.

The server renders the catalogue and the product page for every request, and every
answer with a page carries a new nonce. Only the browser that asked may keep the
answer, for 30 seconds (`Cache-Control: private, max-age=30`); a shared cache must not
store it, so no copy with its nonce reaches a second browser that way. The browser
reuses its own copy with the nonce of that copy. The 30 seconds are the time until it
has to ask the server again: when the page is the same at that moment, a `304` makes
the same copy fresh for another 30 seconds. The answer to a submitted "Buy now" form,
the cart, the sales-link page, the not-found page and the redirects stay `no-store`.

The entity tag names the copy, and the application sends a `304` for these pages
without a policy. A browser stores the headers of a `304` over those of its copy, so a
policy added on the way would replace the one that names the nonce of the copy and
block its script. When the application answers for these pages without a policy, the
Caddy edge in this repository adds its default policy, except to a `304`, so the
browser keeps the policy its copy came with. An error the edge raises itself, such as
a `502` when the application does not answer or a `413` for a request body that is too
large, carries neither this policy nor the other headers of the generated rules. In a
deployment without this edge the browser keeps the policy of its copy only while no
other proxy adds a policy to a `304`.

The "Buy now" form targets the page itself, and the server builds the address of
the redirect to the Checkout origin from the product and the workspace's own
origins, never from an address in the request. The storefront responses never set a cookie, also when the
request carries a session cookie, and their content does not depend on it.
Workspace-controlled text
is HTML-escaped, product titles and page tags included. The exceptions are the
description on the sales-link page, which is the sanitised Markdown the checkout
page shows, and the description and safety warnings on the product page, which
pass the server's HTML sanitizer.
Each output format has one escaping function: `escapeHtml` in
`apps/server/src/storefront-markup.ts` for markup, and `escapeXmlText` for the
sitemap and `serializeJsonForScript` for the structured data block, both in
`core/domain/markup-escape.ts`. The last one writes `<`, `>` and `&` as JSON
escapes, so a value cannot close the script element; the block has the type
`application/ld+json`, which browsers do not execute, and carries the request
nonce. Slugs are percent-encoded in addresses. Logo, favicon, cover and product
gallery addresses, also as preview images, are kept only
when they are paths on the request host:
the host name must match without regard to letter case and the port must be the
same, where a missing port counts as 443 for the request host and an `https:`
address and as 80 for an `http:` address. `img-src 'self'` also stops an image
whose address redirects to another origin. Images held in the workspace's file
storage are answered from the request host by [`/shop/images/*`](shop.md#stored-images),
so the policy lists no storage origin. That route takes a product identifier or a
fixed branding name, never a storage key or an address, and for a product page image
its position in the gallery; it reads only the cover and gallery images of
a product in the public offer of the request host's workspace and that workspace's
own logo and favicon, within the 5 MB image limit. It serves raster types
recognised from the file's bytes, never SVG, with `X-Content-Type-Options: nosniff`
and the policy `default-src 'none'; frame-ancestors 'none'; sandbox`, so an image
opened directly cannot run anything; a `304` keeps that policy. An image request
reads at most one product, scoped to the workspace, and at most one file. The
`storefront-image:ip` bucket allows 600 of them per five minutes and client address
in production, the window of the checkout status read. It is spent after the
workspace, its stored redirects and the surface that owns the path are known, only
for a path that names an image the built-in storefront answers on that host, and
answers `429` with `Retry-After` before a product or a file is read. A redirect and
the not-found page of any other path under `/shop/images/` spend nothing and stay
the same once the limit is reached. A storage failure answers without the storage
address or key. The catalogue, the product page, the sales-link page and the
sitemap use only fields that the public offer and public sales-link routes answer
for the same workspace; product descriptions and safety warnings pass the
server's HTML sanitizer, which keeps no script, style, event handler or image;
legal, support and social links and the safety instructions link on the product
page are kept only with an `http:` or `https:`
scheme and are rendered as plain links; and the accent colours in
`/brand.css` pass the same `#rrggbb` validation as the settings, falling back
to the default accent otherwise. The checkout document policies above are
unchanged.

The platform never loads tenant-authored scripts: checkout analytics is limited
to Google's GA4 `gtag.js` and Meta's `fbevents.js` libraries for tenant-configured
measurement and Pixel IDs, on the checkout success document only, after the
consent rule passes. The member session is not otherwise isolated from those
libraries, as on any site using GA4 or Meta Pixel.

After a checkout tag loads, navigation away from the return page forces a full
document load for the sign-in button, router links, programmatic navigation and
browser history before member or Studio content renders. Consent Mode first denies
all four categories. A matching consent cookie grants all four; explicitly
bypassing the cookie check grants only `analytics_storage`, leaving advertising
storage, advertising user data and advertising personalization denied. The public
payment configuration computes `cookieScope` from the request host: `parent`
only for a verified custom domain belonging to the tenant, and `host` on the
platform base domain and every other host. For `parent`, GA4 omits `cookie_domain`
and `cookie_prefix`, so its default automatic domain selection shares the
standard parent-domain `_ga` identifier with the creator's website. For `host`,
GA4 sets `cookie_domain` to the current document hostname and uses a host-specific
cookie prefix, so it neither shares identifiers across workspace subdomains nor
adopts an existing parent-domain `_ga` identifier.
Meta still uses its vendor-default first-party cookie behavior; the
loader does not yet isolate its identifiers across workspace subdomains. The
accepted session-cookie exposure does not authorize shared vendor tracking
cookies. A consent cookie is separate from these vendor identifiers: it must
be readable on the checkout host. A creator's unrelated domain cannot set a
consent cookie for a platform subdomain; a custom checkout subdomain can read a
consent cookie set for its shared parent domain. Meta's consent API is binary: it grants
consent once before initialization and events when the rule passes, including the
bypass path, which loads Meta Pixel in full. When the rule does not pass, Meta
consent is revoked without loading or initializing the Pixel. The owner is
responsible for applicable consent rules when enabling the bypass. Each configured
library sends page-view and purchase events independently. See [checkout analytics](payments.md#checkout-analytics).

Ordinary API request bodies are limited to 100 KiB. Public HTML mutations and
Furgonetka webhooks (`FURGONETKA_WEBHOOK_BODY_LIMIT`) are limited to 16 KiB,
ShipX webhooks (`SHIPX_WEBHOOK_BODY_LIMIT`) to 64 KiB, Stripe and SES webhooks
to 512 KiB, and layout, document and lesson authoring payloads to 2 MiB.
JSON errors and authenticated successes are always `no-store`;
only successful public-offer responses opt into revalidated shared caching.

Exception (owner decision 2026-10-14, approved, implemented and recorded in
`CLAUDE.md`): on the checkout success documents
(`/offer/*` and `/checkout/*` requested with `status=success`) `script-src`
additionally lists the two vendor script sources named there, Google's tag
library and Meta's pixel library, and `connect-src` is `'self' https:` as on
other web-app documents, in both the static hosting headers and the server
middleware. Other `/offer/*` server responses retain `'self'
https://*.sentry.io`, including the checkout form documents. The
policy is static per document; the libraries are loaded
only when the workspace has configured analytics and its consent rule passes,
and leaving that document after a vendor library loads uses a full document
navigation. The accepted session exposure is platform-wide, because the base-domain
session cookie is valid on every workspace subdomain. Every other document
keeps the same-origin script policy, except the checkout form documents, which
also list the InPost parcel locker map origin as described above.

## Self-service e-mail change

A signed-in account changes its own sign-in address in two steps. The request
(`POST /api/me/email-change`, capability `account:email:self-change`) is open
only to the account's own real session: impersonation and machine actors are
refused, and so is an account without a password, because the only proof of
the current credential the platform can check again is the password, which the
request checks against the stored credential with the same verifier as
password sign-in. Passwordless
accounts set a password first. A second factor is not asked for, so a stolen
password alone is enough to start a change; the confirmation link still has to
be opened from the new inbox.

The request answers the same way whether or not the new address already
belongs to another account. For a taken address nothing is stored and no mail
is sent, so no usable link exists; the remaining signal is the difference in
work done, which is small but not padded. The current address and malformed
addresses fail validation. A new request deletes every earlier pending request
of the account.

The link carries 32 bytes from the platform's cryptographically secure random
source, encoded in the URL fragment (`/confirm-email-change#token=…`), so the
token is not sent to the server on the page load, is not written to access
logs and does not leak through the `Referer` header. Only its SHA-256 digest is
stored, in `account_email_change_requests`, together with the account, the
workspace the request came from, the normalized new address and an expiry 30
minutes after the request. An expired request that nobody used is kept for one
more day, so the first use of its link in that day reads as expired rather than
invalid. That first use deletes the request, so any later use reads as invalid.
The run that purges expired rate-limit windows deletes the unused ones after
that day. The lookup is an equality match on the digest
through a unique index, never a comparison of the token itself. The link origin
is computed from the workspace's canonical origin like the other
authentication links (see [Account and delivery boundaries](#account-and-delivery-boundaries));
nothing in the request chooses it, and the flow never redirects.

Opening the link shows a confirmation page that only reads the fragment and
removes it from the address bar and history; the change happens when the page
sends `POST /api/public/account/email-change/confirm`. That route needs no
session, because the link may be opened in another browser, and is bound
instead to the workspace resolved from the request host: a token issued in one
workspace is refused on another, before anything is consumed, and still works
on its own workspace. It is classified `auth:use`, uses the
`optional-session` origin policy and the public write limits per client
address and per workspace. `confirm-email-change` is a reserved redirect root, so a
workspace redirect row cannot shadow the page.

The confirmation runs in one transaction. It first takes the tenant erasure
lock of the confirming workspace, which member removal in that workspace also
takes first, so the two run one after the other there. It then deletes the
request row, so a token works at most once, and refuses an expired one. The
delete matches the token digest and the confirming workspace together, so a
request of another workspace is not matched and stays pending. It then
locks every member row of the account in all workspaces, in `tenant_id, id`
order, and only then the account row. Member removal in another workspace holds
that workspace's erasure lock, not this one, and locks its member row before
the account row. The matching member-then-account order means the two can wait
on a row lock but never in opposite orders, so they cannot deadlock. Member
rows of other workspaces are therefore written under their row locks, not under
those workspaces' erasure locks. With the rows locked, the confirmation checks
again that no other account holds the new address (the unique index on the
address is the final guard), writes the new address marked as verified,
rotates the account's sign-in incarnation, copies the address into the
account's live memberships, deletes its member sign-in proofs, its pending
password-reset, verification and magic-link tokens for the old and the new
address and its other pending change requests, and deletes every session of
the account, including the one that confirmed. The confirming browser
therefore has to sign in again with the new address; keeping one session
alive would leave a session that was created on the old credential. The same
transaction queues a notice to the old address in the transactional outbox,
in the request's language, showing the new address only masked (the first
character of the local part and of the domain name, and the top-level domain).
Delivery starts only after the commit. If the notice cannot be queued, the
whole transaction rolls back: the address, sessions, tokens and memberships
stay as they were, the request row is kept, and the same link can be used again
until it expires. An address never changes without its notice queued.

Rate limits: requests are limited to five per account and three per new
address an hour; confirmations to ten per account and ten per new address an
hour, in addition to the public write limits of the confirmation route.
The address buckets are keyed by the address digest.

Staff grants and organization roles, linked Google accounts, passkeys and
two-factor settings stay attached to the account id and are not changed. A pending admin
invitation addressed to the old address can no longer be accepted, because
acceptance matches the signed-in address. A Google sign-in with the old
address that is not linked to the account does not reach it any more and is
treated like any other unknown Google account. A magic link requested for the
old address is handled like one for any unknown address and never signs in to
the changed account. Marketing contacts and suppressions keyed by the old
address are not rewritten.

The auth end-to-end run (`scripts/auth-e2e.ts`, through
`scripts/email-change-e2e.ts`) drives the flow in a browser. It requests the
change from the account page, opens the captured links and asserts that a link
opened on another workspace changes nothing and stays pending, that an expired
link changes nothing, that a confirmed change signs every session out and
notifies the old address with the new one masked, that the used link is
refused, that the old address no longer reaches the account by password or
magic link, and that the new address does.

## Staff e-mail change and access transfer

Workspace staff can point a member at another address from the member card or
the CLI (`member change-email`, `member transfer-access`). Both routes
(`POST /api/members/email-change`, `POST /api/members/access-transfer`) need
the `member:email:reassign` capability, held by the workspace `owner` and
`admin` only, with a verified e-mail address, in the same tier as banning and
removing members. They take session credentials only and answer `404
not_found` for a member of another workspace. Staff never change the global
account address (`user.email`): an account can belong to several workspaces,
and only its holder changes it, through the self-service flow above.

Changing the e-mail re-points the membership. In one transaction, under the
workspace's member lock, it locks the member row, finds or creates the account
of the new address and moves the member's `user_id` and address to it. Data
keyed by the member moves with it to the account of the new address: orders,
invoices and billing snapshots, grants, member subscriptions, coupon
redemptions, member events, download copies, course progress and the member
profile. Data keyed by the account stays with the old account: posts, direct
messages, notifications, blocks and reports, and consents. Marketing consents
are read by e-mail address and stay with the old address. Re-pointing
`user_id` fires the membership trigger, which deletes the member's sign-in
proofs and rotates the membership's sign-in incarnation. The old account's
sessions, passkeys and second factor are unchanged, and it keeps its other
workspaces but has no membership here any more, so it loses member access to
this workspace, and an application-key entitlement check of the old address
finds no member. The new account signs in with its own credentials, and
entitlement checks report it as signed in only after that sign-in. The change
is refused when the new address already belongs to a member of this workspace
(the dialog offers a transfer instead), when either account holds a staff
seat here or is the acting staff member, and for an erased member.

Accepted property: the holder of the new address is not asked to confirm.
Staff assert that the address belongs to the same person. When an account
with that address already exists and belongs to someone else, that person
sees the member's orders and invoices in this workspace. Only accounts with a
staff seat in this workspace and the acting person are refused; the account
of a platform owner is not.

A ban refuses neither action. It is stored on the member row and keeps its
effect there: a banned member whose address changes stays banned under the
new account, a banned receiver stays banned with the moved access, and access
moved away from a banned member reaches the receiver without the ban.

Transferring access moves every current grant of member A to member B,
adding B as a member when nobody here uses the address. It never merges
access: the whole transfer is refused, with nothing moved and no activity
entry, when B holds an unexpired grant of any source in either mode for a
product being moved, or has a subscription for one that is active, past due
or cancelled with the paid period still running. When B has only an expired
or revoked grant row for the product in the same mode, that row is reused
with the moved window; a test grant is not moved onto an expired live row
of B. Each moved grant is revoked on A as of now, keeps its window on B, gets
the `manual` source, and records the member it was first transferred away
from; a grant moved on again keeps that first member. Each moved grant
appends a revoke event for A, at the next event revision of A's row, and one
grant event for B whose payload matches the stored row: a fresh row of B
starts at revision zero, and a reused row of B takes its window, the `manual`
source and the origin in one write at its next revision. A stays a member. Access paid by a subscription of A that is active, past
due or cancelled with the paid period still running is refused, because the
subscription stays bound to A and would renew or revoke the wrong member.
Orders stay with A, and a refund or chargeback of A's order follows the
moved access. For each product and mode the refund covers, A's remaining
payments are counted: every other paid or partially refunded one-time order
of A counts once, and a subscription of A counts once while its latest order
keeps access and its paid period is still running. The access those payments
fund is A's own unexpired grant plus every unexpired grant of that product
and mode that was transferred away from A, at whichever member holds it now.
In the same payment transaction the refund revokes as many of them as exceed
the remaining payments: moved grants before A's own grant, keeping the moved
grants that come first in grant id order, and A's own grant only when no
payment remains. So A keeps the access a remaining
order pays for, and when A holds no grant of their own, a moved grant covered
by a remaining order stays where it is. Grants of other products and grants
that were never transferred away from A are not counted or touched.
A transfer never records its receiver as the origin: a grant that returns
to the member it was first moved away from holds no origin again, and the
refund never counts a grant held by A as moved away from A. Refunds and
transfers in a workspace take the same per-workspace transaction lock, so they
are fully serialized: each one sees every grant the other committed. A refund
locks the moved rows it counts and re-reads them until no more than the
funded number remains; a re-read that still finds a grant it already revoked
fails the payment transaction instead of retrying.

Access a member obtains on their own is never revoked by a refund of another
member's order. Only the transfer records the member a grant was first moved
away from. These writes of the grant's window clear it: a purchase or simulated
purchase, a manual grant, a subscription start or renewal, a provider update of
a subscription applied to the grant, the adoption or reconciliation of a
subscription that is active, past due or cancelled with its paid period still
running (also when the grant already covers that period), a users import that
changes the grant, and a legacy import that adopts the row. A revocation, a
member erasure, the reconciliation of a subscription that backs no access any
more, and a users import that repeats an unchanged grant keep it. A grant
moved on after such an acquisition records the member who acquired it. Accepted
limits, all because a member holds one grant row per product and mode: once B
acquires the product on their own, a refund of A's order no longer removes the
rest of the access moved from A; a users import that repeats an unchanged grant
writes nothing and keeps the provenance; a refund of B's own order for the
product, or the end of B's subscription for it, also ends the access moved to
B, as it would end B's own. A transfer gives every moved grant the `manual`
source and records only the member it was first moved away from, not how that
member got it, so a refund counts a moved grant as access A's payments fund even when it was
a manual grant or an import of A before the transfer: when A later buys the
product and that order is refunded with no other payment left, the moved
grant is revoked as well. The other way round, a grant B received from A
counts as B's own access in the refund rule for B's orders, because B holds
it in their one row: when B moved access paid by their own orders on to C
before receiving A's grant, a refund of one of B's orders leaves the remaining
payment funding the grant B holds and ends C's access. The grant B received
from A and moved on to C keeps A as its origin, so a refund of B's own order
does not end C's access, while a refund of A's order still does when A's
remaining payments no longer fund it.

Both actions share the lock order of the self-service address change: the
workspace lock, then member rows, then an account row, and neither locks a
member row after an account row. A change of address locks the member, then
share-locks the account it found or created for the new address. A transfer
locks the source member, then the receiving member (the member listed under
the address, or else the member of the account that holds the address, created
when that account has none here), and only after that share-locks the account
when it found it by the address. An account looked up by address must still
hold that address under the share lock, so a holder who moved it away
meanwhile gets the request refused as a conflict instead of a member row
with a stale address. A confirmation of the member's own address change in
the same workspace waits for the workspace lock. One from another workspace
locks every member row of its account before the account row, so either it
waits on a member row the staff action holds or the staff action waits on
one it holds; neither side holds the account while it waits for a member row.
Whichever commits first wins: after a staff change
the confirmation changes the account's address everywhere but no longer
touches the re-pointed membership; after a confirmation the staff action
sees the new address. A transfer leaves the source account in place, so a
confirmation that waited for it still updates the source member.

Both actions take an optional staff reason of at most 500 characters, which
may not contain an address. Each writes one team activity entry
(`member.email_changed` or `member.access_transferred`) that references the
affected members by member id, never by address; the labels shown in the log
are read from the members at display time. Like every other team activity
entry, it also records the account id and e-mail address of the acting staff
member; both stay in the entry after that person's data is erased (see
[Member erasure](member-erasure.md)). The same transaction queues a notice
to the old and to the new address in the transactional outbox: the old address
sees the new one only masked, the new address sees no old one, and neither
notice carries a link. As in the self-service flow, if either notice cannot be
queued, the whole transaction rolls back: the membership, the grants and the
activity log stay as they were, no notice is queued, and staff can repeat the
action. A stored change always has both notices queued. Delivery starts only
after the commit and can still fail: the outbox retries a failed send a limited
number of times and then gives up, which does not undo the change, so the old
address may not be told. The activity entry still records the actor, the time,
the action and the member ids.

## Staff subscription cancellation

The account-host cancellation preview and write require verified owner/admin
`order:refund`, a staff session and no impersonation. The write has the session
origin policy; neither M2M subscription nor shop key scopes grant it. Reads and
writes scope the local subscription/member/events to the resolved workspace and
return not found for a foreign ID. Current account/role authorization precedes
local same-key replay and is rechecked at admission. History requires
`member:commerce:read` and never reads the provider.

The preview confirmation binds target IDs, timing, source kind/reference/digest,
mode, local/access/provider observations and the revision of ordered requests
and results. It is not ownership evidence: the use case independently verifies
the stored provider binding, provider ID/mode, non-conflicting metadata and the
absence of foreign subscription/customer ownership. Missing metadata is allowed
only with that unambiguous stored binding. An effective organization credential
failure never falls back to a workspace key.

Cancellation has independent actor/workspace rate buckets: previews 60/300 and
writes 10/60 per minute. Same-key delivery checks immutable actor/input and
returns the retained local answer before provider I/O; no automatic recovery or
transaction-handler replay is enabled. Events retain stable staff IDs and keys
after member erasure, without addresses, secrets, notes or raw provider errors.
Public history exposes only opaque references, timing/mode/time, fixed results
and observed dates, plus current access and historical proof. Raw payloads do
not enter the general member timeline or telemetry. A retained erased member
can receive this narrowly authorized billing cancellation without identity or
access restoration. See [the full contract](staff-subscription-cancellation.md).

## Staff refunds

Refunding money is the `order:refund` capability, held by the workspace
`owner` and `admin` only and only with a verified e-mail address. It is not an
impersonation read capability, so every refund route, the preview included, is
refused while staff view the workspace as a member, and no tenant API key or
shop management key scope grants it: a shop key never refunds and a
propose-mode key never refunds (the use-cases also refuse a machine actor
explicitly). The three routes (`GET /api/orders/:orderId/refund-preview`,
`POST /api/orders/:orderId/refunds`, `POST /api/orders/:orderId/packing-list`)
take session credentials only, are classified `session` in the origin policy
and answer `404 not_found` for an order of another workspace. They are
rate-limited per staff member and per workspace with the shared rate buckets.

Money guards: the request locks the order row, re-reads the committed refunds,
refuses an amount above the remainder or a full refund confirmed for a
remainder that changed, and allows one refund waiting to reach Stripe per
order; each refund issues exactly its stored amount once; the request key and the Stripe idempotency key generations
make retries and lost responses safe, and Stripe refuses an amount above the
charge. The dispatcher saves a create attempt and its key generation under the
job's lease before every create call, so a worker lost after Stripe accepted a
refund leaves it recorded; a create call whose outcome is unknown (no answer, a
request still executing or a Stripe server error) keeps its key, no failed
refund list after such an attempt counts as Stripe refusing the refund, and a
refund that never saw its own Stripe refund ends `unconfirmed` rather than
`failed`. A request confirmed for a packing-list or label state that changed
since its preview is refused, so no goods return to stock behind a bought
label. The CLI refuses
any refund without the confirmed `--remainder` and, with `--json`, any
refund without `--request-key`. Each refund row keeps the requesting user's id and e-mail address
after the account is removed, as audit evidence of who moved money. The staff
note refuses control characters other than line breaks and tabs, and the
dispatcher's log lines replace Stripe object ids and keys in provider messages
with `[provider id]`. Every refund failure message has Stripe API keys and
webhook secrets replaced with `[credential]` before it is stored on the
refund, returned in the order detail or copied into a staff alert e-mail.

## Accepted dependency advisories

`pnpm audit --prod --audit-level=moderate` blocks merges through `check` only
when a pull request changes `app/package.json`, `app/pnpm-lock.yaml`,
`app/pnpm-workspace.yaml`, or `app/.pnpmfile.cjs`,
targets `main` for promotion, or runs on a push to `main`. The independent
`dependency-audit` job runs on every CI run and is advisory
(`continue-on-error`, so it cannot block): a failed run shows as a warning with
an error annotation and an advisory count in the job summary rather than a red
required check, and on an unrelated pull request it means a dependency bump
pull request is due. Owner decision 2026-10-07 (recorded in `app/CLAUDE.md`,
section on the dependency audit): the production dependency audit blocks merges
only for pull requests that change dependencies and for promotions into main;
on every other run the advisory `dependency-audit` job reports the
finding without blocking, and an unaccepted advisory is handled by a dependency
bump or acceptance before the next promotion. Accepting an advisory requires both
an `auditConfig.ignoreGhsas` entry in `app/pnpm-workspace.yaml` and its written
justification under Accepted dependency advisories.
`app/.pnpmfile.cjs` removes the optional `vitest` peer that `better-auth`
declares (and any `@better-auth/*` package that declares it), so the test
runner stays out of the production graph the audit sees;
`config-regression/auth-library-test-peer.test.ts` fails when the lockfile
carries that peer again.
The audit allowlist contains these reviewed advisories:

- `GHSA-67mh-4wv8-2f99` affects esbuild's development server. The production
  audit reaches the old esbuild through `better-auth` and `drizzle-kit`.
  Together does not invoke esbuild's development server from application code.
  `drizzle-kit` resolves esbuild 0.25 only from 1.0, which in turn requires
  `drizzle-orm` 1.0 while `better-auth` still declares a `drizzle-orm` 0.45
  peer, so revisit when `better-auth` supports `drizzle-orm` 1.0.
- `GHSA-mrhx-c7xc-m3w5` (zod, high): parsing a very large array against an
  array schema without a length constraint accumulates one validation issue per
  failing element with no cap, so an attacker can drive the process out of
  memory. The fix exists only in zod 4.6.6; Together runs zod 3 and nested zod 4
  copies are overridden to 4.6.7. `apps/server/src/body-limits.ts` caps request
  bodies before parsing: 16 KiB on public forms and Furgonetka webhooks
  (`FURGONETKA_WEBHOOK_BODY_LIMIT`), 64 KiB on ShipX webhooks
  (`SHIPX_WEBHOOK_BODY_LIMIT`), 100 KiB on ordinary API bodies, 512 KiB on
  Stripe and SES webhooks and transactional M2M calls, 1 MiB on contact-import
  row pages, 2 MiB on content and M2M import bodies, 4 MiB on the contact-import
  upload and 10 MiB on authenticated M2M import validation. These caps bound
  the array length and therefore the issue list independently of signatures.
  Furgonetka and direct ShipX webhooks authenticate by capability and parse
  bounded payloads without a signature. With a custom signing secret, ShipX
  additionally verifies the timestamp and signature before parsing the payload.
  Provider responses come from the tenant's own configured integrations, and
  browser-side parsing can only exhaust the visitor's own tab. A zod 3 `.max()`
  on the array schema is not a mitigation: it records one `too_big` issue and
  still validates every element. Revisit with the zod 4 migration; until then a
  new parse of unbounded, unauthenticated input must stay behind a route body
  limit in `body-limits.ts` or check the array length before the schema runs.

## Organization-derived workspace roles

A workspace linked to an organization gives the organization's members a
workspace role without storing a workspace grant. The staff-grant lookup
(`TenantAccessReader.findStaffGrant`) is one query that maps an organization
`owner` to the workspace role `owner` and an organization `admin` to the
workspace role `admin`, and returns the higher of the direct workspace grant
and the derived role together with its source: `direct`, or `organization` when
only the derived role is higher (a tie keeps `direct`). The resolved identity
carries that source. A role is derived only for the organization the workspace
is linked to and only while that organization is `active`; the same lookup
lists linked workspaces among the member's staff workspaces. No workspace role
holds an `organization:*` capability.

- **Revocation.** Nothing is cached: each request reads the membership, its
  role, the workspace link and the organization's status again, so removing a
  member, demoting an owner to admin, unlinking the workspace or suspending the
  organization takes effect on the next request, for sessions and for shop
  management keys issued by a derived owner alike.
- **Suspension.** A `suspended` organization derives no workspace role. Its own
  session routes (`/api/organizations/:organizationId/...`) keep their reads
  (the organization, its workspaces and their configuration sources, members,
  masked secrets and audit) and refuse every write with `forbidden` until it is
  reactivated. The operator organization routes and the workspace-side unlink
  by a direct owner do not use the organization context and are unaffected. No
  route or CLI command changes an organization's status.
- **Members without an invitation.** Organization owners add members only from
  existing accounts with a verified e-mail address; no invitation is sent.
  This is acceptable because a member reaches only workspaces that were linked
  with a direct owner's consent: linking needs an organization owner who also
  holds a direct owner grant in the workspace. Any direct owner of a linked
  workspace can take it out of the organization at any time with
  `POST /api/tenant/organization/unlink`, organization member or not, and any
  organization owner can unlink it from the organization side; both are
  refused with `conflict` only while the workspace takes a configuration group
  from the organization.
- **Direct-only readers.** The workspace staff list (`listStaffForTenant`),
  which supplies staff notification recipients, and the team members of the
  team list read direct grants only, so neither includes derived staff; the
  team list shows them in a separate read-only organization section. Removing a user whose only access is derived answers
  `organization_managed` (HTTP 409, CLI exit 32).
- **Results that outlive the request.** Creating a tenant API key, issuing or
  managing application keys and sign-in clients, adding or removing a team
  administrator, the workspace-side unlink, and workspace-side config-source
  restores require the owner role to come from a direct workspace grant; an
  owner whose role comes from the organization is `forbidden`. Shop management
  keys stay open to such an owner because the issuer's role is checked again on
  every request with the key (below).
- **What remains after a derived role ends or is lowered.** Removal from the
  organization, unlinking the workspace and suspending the organization end
  the derived role on the next request. Demoting an organization owner to
  organization admin does not end it: the derived workspace role becomes
  `admin` (source `organization`). In every one of these cases the shop
  management keys the person issued stop on the next request, because a key
  needs its issuer to hold the workspace owner role; only a direct owner grant
  in the workspace keeps them working. None of them undoes what the person did
  with the role. Workspace changes made in the meantime stay in force: the
  payment account configuration, object storage and other workspace secrets,
  custom domains, products, coupons, sales links and scheduled marketing
  sends. Legacy tenant API keys are not affected by organization changes:
  organization-derived roles and the direct-grant requirement for creating
  such a key (above) arrive in the same release, so a role that comes only
  from the organization has never been able to create one, and every key in
  `tenant_api_keys` was created by a direct owner of the workspace. After
  removing or demoting an organization member, a direct owner of each linked
  workspace should review those settings.

## Organization Stripe credentials

The organization's Stripe configuration routes require a member's session;
application, tenant and shop management keys do not authorize them. The
`organization:secret:write` capability grants configuration and removal only
to organization owners. `organization:secret:read` grants masked status to
owners and admins. Suspension blocks writes without blocking reads. Each
write takes the lock of its organization and mode, then locks the organization
and rechecks the actor's owner membership and the organization's status inside
its database transaction.

Keys use the existing organization secret keys and encryption envelope.
Endpoint signing secrets use that envelope in a separate table, with one
organization-and-mode slot and an expiring previous-secret envelope.
Configuration returns the mode, masked key preview, endpoint presence, API
version and timestamp; status returns the same fields for both modes.
Neither a signing secret nor an endpoint id is part of the wire view, logs or
audit. `stripe.credential_configured` records the mode, masked preview and
rotation flag; removal uses the existing `secret.deleted` kind.

Rotation requires a same-account proof while any linked workspace inherits
the mode, and the transaction checks both the endpoint snapshot and inheritance
again. Removal is refused for an inherited mode. These operations do not write
workspace secrets, select a source, or change workspace webhook verification.
The organization webhook is authorized by its signing secret, not a session or
application key. Signature verification precedes workspace resolution and any
provider lookup. All signed workspace ids must agree and identify a workspace
currently linked to the route's organization; this link is checked before any
tenant read, lock or workspace credential lookup. Admission and fulfillment
rechecks scope their SQL to that organization and accept its current source or
valid organization-route grace after a return to the workspace. Without
workspace metadata, stored ownership supplies candidates only from this
organization and mode; at most two are taken and exactly one must remain.
The current source is then checked for that workspace, and a handled refusal
can be recorded for it. Selection precedes admission; only the previous owner
inside valid grace is admitted despite an inactive current source. A source-inactive
workspace receives `200` with `processed: false`; failure to save its refusal
returns a server error so Stripe retries. An unresolved event is acknowledged
without workspace writes. The current secret and the unexpired previous secret are accepted;
live and test slots remain separate. Resolved events retain the existing
workspace ownership and duplicate checks. Invoice lookups use the explicit
organization key, while the workspace webhook retains its own key and secret.
See [payments](payments.md#organization-stripe-configuration) for configuration,
readiness and the rollback boundary.

## Workspace payment source switch

Switching a linked workspace's payment mode to the organization is an
organization-owner action (`organization:config-source:write`, requiring an
active organization and a verified e-mail address); switching it
back is also open to a direct workspace owner (`tenant:config-source:write`,
verified e-mail address, owner grant made in the workspace and checked again in
the transaction). Admins, owners whose role comes only from the organization,
keys and impersonated views are refused. Both routes pass the unsafe-request
origin guard: a cookie session needs the first-party origin, and a verified
explicit bearer session (the CLI) passes without browser origin metadata, with
its cookies removed (see [Unsafe request origins](#unsafe-request-origins)). The
workspace side names no workspace and can only choose the workspace's own
configuration. The organization side checks the workspace's link to the
organization before it reads any of the workspace's credential rows.

A switch never trusts a request value about the provider account. The
same-account proof, when required, retrieves the workspace's stored webhook endpoint with the
organization's stored key and with the workspace's stored key, before the
transaction, and accepts it only with this workspace's id, no organization id,
the requested mode, an enabled status, this workspace's webhook address built
on the server and the platform's event types. The transaction compares the
stored source and encrypted rows the decision used and makes no provider call.
Answers and logs carry no raw request body and no provider diagnostic; no
answer, log, span or audit row carries a key, a signing secret or an endpoint
id. Refusals of the switch's own preconditions carry a fixed reason token;
authorization, not-found and provider-unavailable refusals carry their fixed
message without one. The audit rows record the validated group, the source
before and after the change (from the locked state), whether the proof was made,
the subject workspace and the acting user. The stored credential fingerprint is
internal audit evidence used to check webhook grace; it is never returned,
exported or logged.

The workspace webhook never fulfills while the mode inherits, even when both
keys passed same-account proof. Only the previous organization route can have
grace after a proven return to the workspace, for less than one hour with the
same credential fingerprint and current organization link. An unproven return
has no grace. On the organization route, before a new claim, outcome or receipt,
the transaction locks the workspace row for share and checks the captured link.
The workspace's own route does not depend on that link. Existing claim release
and settlement of a provider cancellation already performed remain separate.
The proof cannot authenticate a separately stored signing secret; a mismatched
secret can still prevent signatures from working after a return.

A handled source refusal with one confirmed owner commits to the existing
rejection register before 2xx; a failed write returns 500. On the organization
route, only the previous source after a valid return to the workspace can create
this row; if the workspace never returned from the organization source, that
route writes nothing. A checkout session must carry the workspace id in signed
metadata, and a signed object naming another workspace is never recorded.
Processed, unsupported, foreign, unknown-owner and ambiguous events create no
refusal row. Positive ownership requires signed metadata naming exactly this
workspace or its own stored subscription, invoice, payment intent, charge or
checkout session in the delivery mode, with no foreign owner in either case.
Ownership may come from tenantId on a nested object of the signed event.
Customer ownership alone is not positive evidence. Rows contain fixed reasons,
not payloads or provider diagnostics, and send no staff e-mail. They appear in
the existing unresolved Sales alert and CLI list until a proper copy processes
or terminally consumes the event; proper duplicates retry resolution, and
inactive duplicates cannot reopen a resolved row. The list excludes rows whose
checkout session already has a live order. No manual dismissal action exists.
Resolved and test-mode refusal rows conservatively count as live provider
objects for switching; returning live after a test refusal still needs an
enabled workspace endpoint on the same account and same-account proof. Event
identifiers in source-refusal, rejection, checkout-consent and Stripe fulfillment
log markers are bounded, single-line and allowlisted; invalid values become
`invalid`. Stored identifiers are unchanged. Checkout session and consent capture
identifiers in these markers are bounded the same way; the payment failure
marker prints only the error code and keeps the message inside the serialized
error chain.

Ordinary checkout creation and pending markers take the shared workspace-and-mode
lock in short transactions; switches take it exclusively. The marker commits
before resolving the effective key or calling Stripe, and a lock timeout makes
no provider call. This also applies to workspaces that never switch. Purchase
smoke is the exception: the outer transaction retains its fixture lock across
the provider call, and nested marker locks last until the outer commit.
Diagnostics from a resolved payment client redact its exact key before generic
credential masking; failures before key resolution have no resolved key to mask.

`GET /api/tenant/config-sources` answers only the linked organization's slug and
name and, per mode, the source and two usability flags; it carries no key,
preview, endpoint id, member or other workspace. While the live mode is
inherited, subscription adoption is refused, so a workspace cannot list or
claim subscriptions of the organization's account through the organization key;
a claim checks the source again inside its write transaction.
See [payments](payments.md#switching-the-payment-source).

## Workspace e-mail source switch

Switching a linked workspace's `email_transport` group to the organization is an
organization-owner action (`organization:config-source:write`, verified e-mail
address, active organization, own session with no impersonation or machine key);
switching it back is also open to a direct workspace owner
(`tenant:config-source:write`, verified e-mail address, direct workspace owner
grant re-checked inside the transaction, also while the organization is
suspended). Admins, owners whose role comes only from the organization, machine
keys and impersonated views are refused. Both routes pass the unsafe-request
origin guard (see [Unsafe request origins](#unsafe-request-origins)). The
workspace side names no workspace and operates only on the resolved workspace;
the organization side checks the workspace's link to the organization before
reading its configuration.

Inheritance currently activates organization AWS SES only. Shared organization
SMTP and Resend remain unactivated while `source === 'organization'` (withheld
from runtime resolvers, status readiness and switch usability) pending their own
rollout. Switching to the organization requires complete organization AWS SES
credentials (`ses.accessKeyId`, `ses.secretAccessKey`, `ses.region`), a valid
workspace sender display name (trimmed, 1 to 120 characters, rejecting CR/LF,
control characters, `<`, `>` and `@`), a sender address covered by the SES
identity, ownership of both the SES identity domain and the sender address
domain by a verified custom domain of that workspace in `tenant_domains` (exact
match or subdomain), and no overlap with any sibling inheriting workspace's
claimed SES identity or sender address domain (whether verified or pending).

Every switch runs inside a transaction locked by the per-workspace advisory lock
and row locks on the organization, workspace and sender settings. It re-checks
the actor's ownership, organization status, expected source, organization
secrets, sender fields, verified custom domain ownership and sibling domain
non-overlap, and refuses switching in either direction with
`email_delivery_in_progress` while a marketing campaign is `running` or any
marketing outbox row is `pending`, `dispatching` or `retry` (serialized against
campaign start, outbox enqueue and the operator retry of uncertain messages on
the workspace row lock). Switching resets
account-bound SES state (identity verification, configuration set, SNS topic and
subscription, webhook verification, quota, sandbox flag, tracking and
broadcasts) atomically and writes `config_source.changed` audit events to both
the organization and the workspace audit logs. Deleting any organization `ses.*`
secret is refused while any linked workspace inherits `email_transport`; rotating
an organization `ses.*` secret clears inherited SES verification and broadcasts
and invalidates the SES state fingerprint.

While a workspace inherits `email_transport`, a suspended organization yields no
organization credentials and fails closed without falling back to dormant
workspace credentials or the platform pool. Changing protected sender or
resource fields (`fromAddress`, `identity`, `configurationSet`, `snsTopicArn`)
in `POST /api/marketing/ses-settings` and running AWS control-plane mutating or
simulator operations (`startSesIdentityVerification`,
`provisionSesInfrastructure`, `pollSesOnboarding`, `sendSesSimulatorTest`)
require `organization:config-source:write` through `authorizeOrganization`
(active organization, verified organization owner, no impersonation, no machine
key) in addition to `marketing:ses:write`. In production composition, every write
that persists inherited sender or verification state
(`POST /api/marketing/ses-settings`, `provisionSesInfrastructure`,
`pollSesOnboarding`, `recheckSesIdentity`, and transactional repair error
persistence) guards the update with `upsertIfSesStateMatches` and the CAS SES
state fingerprint inside the transaction (skipping transactional repair error
persistence rather than falling back to an unconditional upsert if CAS is
unavailable), and protected-field updates in
`POST /api/marketing/ses-settings` also re-verify active organization status and
organization ownership under the organization-then-workspace row lock. Inherited
SES resources are fenced to
workspace-derived names, the configured region and the bound account, and stored
`identityCheckError` and repair messages are sanitized to keep only allow-listed
AWS error codes so raw AWS account IDs, ARNs and SDK error bodies are never
persisted. See
[Organization e-mail source](deliverability.md#organization-e-mail-source).

## Workspace invoicing source switch

Switching a linked workspace's `invoicing` configuration group to the
organization is an organization-owner action
(`POST /api/organizations/:organizationId/workspaces/:tenantId/sources/invoicing`,
capability `organization:config-source:write`, active organization, verified
e-mail address, session only); switching it back is also open to a direct
workspace owner (`POST /api/tenant/config-sources/invoicing`, capability
`tenant:config-source:write`, verified e-mail address, direct workspace grant,
session only, staying open while the organization is suspended). Admins,
organization-derived owners, keys, and impersonated views are refused.

Every switch takes an exclusive per-workspace advisory lock serialized with KSeF
number allocation, refuses while any KSeF submission job of the workspace is
`queued` or `running`, and refuses when iFirma invoices bound to the current
account exist (`ifirma_invoices_present`). The first switch to `organization`
reserves a globally unique permanent KSeF series identifier in
`ksef_invoice_series`, and completed switches write audit events to both the
organization and workspace audit logs. While `invoicing` is `organization`,
resolution fails closed on a suspended organization or missing organization
credentials without falling back to dormant workspace settings or secrets. See
[Organization invoicing and collision-free KSeF numbering](invoicing.md#organization-invoicing-and-collision-free-ksef-numbering).

## Tenant API keys

The `report:read` scope grants only the `report:read` capability through the
`report-api-key` principal. It cannot be combined with enrollment, marketing,
transactional, or either import scope. Legacy unscoped keys do not gain reporting
access. Import scope combinations and expiry rules remain unchanged.

Report keys may omit expiry, like other non-import keys; no separate maximum
lifetime is imposed. Owners can revoke them through the existing key controls.
Creating a tenant API key requires the owner role to come from a direct
workspace grant, because the key outlives an organization-derived role; an
owner whose role comes from the organization is `forbidden`.
Studio supports exclusive report keys and both English and Polish copy.

The [activity reports API](reports-api.md) accepts API-key authentication only.
Every lookup uses the resolved tenant. Sign-in activity comes only from that
tenant's `member_events`, joined to its current members. Global auth sessions
are never a report data source. Session credentials alone cannot access reports.
An API key issued for one tenant cannot be used for another. Both endpoints use
the existing API-key minute/day policy and atomic PostgreSQL rate buckets before
reading reports. Revocation and expiry are checked on each request.

Report responses contain member email addresses and use `Cache-Control: no-store`.
Report telemetry records route templates and status, without response rows or
query strings. Database exceptions are sanitized at the report adapter boundary
because driver exceptions can include bound email filters. Reporting uses the
normal application repository connection and requires no database role changes.

### Shop management keys

A program may operate a workspace's shop with a token instead of a session
(owner decision 2026-11-14, recorded in `CLAUDE.md`). Such a token is a shop
management key stored in its own table, `shop_management_keys`; the existing
tenant API keys (`tenant_api_keys`, the legacy keys) are not changed in shape,
rows or code path. The two never cross: the legacy authenticator looks keys up
only in `tenant_api_keys`, so it refuses a shop key on every existing API-key
route, and the shop authenticator looks keys up only in
`shop_management_keys`, so a legacy key is unknown on a shop route. The
database requires an issuer, an expiry and a non-empty array of known shop
scopes on every shop key.

- **Binding.** A key belongs to one workspace and records the verified owner
  who created it; that owner role may be direct or derived from the
  organization the workspace is linked to. Only that kind of owner, in their own session (no member
  view, no capability override, no API key), creates, revokes or purges shop
  keys or reads their history. Each request selects the workspace by host or
  `X-Tenant` like the other API-key routes, and the key lookup is scoped to
  that workspace.
- **Revalidation.** Every request re-reads the key and the issuer: the key must
  be unrevoked and unexpired, and the issuer must still exist, have a verified
  e-mail address and hold the owner role in that workspace, read through the
  same staff-grant lookup as a session. Nothing is cached between requests, so revocation, expiry,
  demotion, removal or account deletion takes effect on the next request; for
  an issuer whose owner role is organization-derived, so do leaving the
  organization, losing its owner role, unlinking the workspace and suspending
  the organization.
- **Expiry.** An expiry is mandatory and at most 30 days after creation; there
  is no renewal.
- **Scopes.** `shop:catalog:read|write`, `shop:orders:read`,
  `shop:fulfilment:write`, `shop:settings:read|write`,
  `shop:integrations:read|write`, `shop:courses:read|write` and
  `shop:coupons:read|write` map to a fixed
  capability list. The request
  acts as the issuer's real account with the capabilities of its scopes
  intersected with the owner's, so `authorize()` stays default-deny and a key
  never exceeds its issuer.
- **Course write scope.** `shop:courses:write` grants nothing live in any
  mode. Key creation refuses it on a direct-mode key, the default mode
  included, a database check (`shop_management_keys_direct_courses_write_check`)
  refuses such a row, and the twelve course write routes
  (`POST /api/m2m/shop/courses`, `POST /api/m2m/shop/courses/:id` and its
  `update`, `archive` and `restore` routes, `POST /api/m2m/shop/lessons`,
  `POST /api/m2m/shop/modules`, their `/:id` routes and
  `POST /api/m2m/shop/lessons/:id/content`, `…/duration` and `…/preview`)
  refuse a direct-mode key with
  `403` before any handler runs; the server refuses to
  start when a route that needs the scope lacks that refusal. On a
  propose-mode key it grants only `proposal:submit:courses`, needs
  `shop:courses:read` (creation and a database check), and its proposals are
  authorized with `course:catalog:read` through the same family function as
  every other proposal. A key proposes a new course by its name, created
  private, not archived and without modules or lessons, and off the public
  course list, or a new name for a course of the workspace; staff see a new
  course in the panel at once, and a signed-in member of the workspace who has
  its id can read its name. It also proposes who can see a course: making it
  public, which, unless the course is archived, opens its page, outline and
  preview lessons to anyone on the internet, or private, a sales address the page's offer link sends visitors
  to, and archiving or restoring it; and a new lesson by its name, without
  content, not a preview and in no module, and, in a group, a new module that
  places lessons the group creates in a course the group creates
  ([Lessons and modules](change-proposals.md#lessons-and-modules)), and a new
  name for a lesson or a new title or prefix for a module, or the removal of
  its prefix ([Lesson and module
  renames](change-proposals.md#lesson-and-module-renames)), and the whole
  content of a lesson from new text, link and embedded video blocks and kept
  blocks of the current content
  ([Lesson content](change-proposals.md#lesson-content)); keys
  issued with the scope earlier can propose these too. The approving owner's session applies each, and the
  approval of a course rename writes the name and no other column. The
  receipt of a lesson or module rename carries the key's own input, the
  status, a generic failure code and the note the owner writes when rejecting
  it; its outcomes tell the key that the lesson or module id exists in the
  workspace, whether a proposed value equals the stored one and, through the
  size refusal, that the stored effect of the rename is over the size cap;
  that effect records the earlier and the new values and, for a module, also
  the title or prefix the rename keeps. A new HTML block holds only the
  formatting elements of an allow-list and `href` on links, in the form the
  HTML parser writes back, nested at most 32 deep; a link address and every
  `href` start with a literal lowercase `https://`, are printable ASCII
  without a backslash, a user name or a password, hold no `%` between
  `https://` and the first `/`, `?` or `#`, and their path, query and
  fragment, percent-decoded as written, are UTF-8 text the review would not
  label; an embed is a YouTube, Vimeo or Bunny Stream address whose scheme,
  read from the parsed address, is `http` or `https` in any letter case, on a
  host of that provider and holding a video id in the form the provider
  uses, and is stored as the
  `https` embed address built from that id, a Vimeo privacy hash or a Bunny
  Stream query included; every new block must be one the lesson page
  accepts, and text the review would label is refused. The key
  cannot read lesson content: the receipt of a content proposal carries its
  own input with its kept positions, never the blocks they name, and its
  refusals tell it that the lesson id exists and that a kept position is past
  the block count its lesson list shows. The receipt does not state whether
  the change can be applied; how long a submission takes is not made uniform.
  Its approval writes only the content. Before it
  writes, it compares the lesson's stored content and preview flag, read under
  a lock of the lesson row, and the set of ids of the public, not archived
  courses that contain the lesson, read after that lock, with the content,
  the flag and the set the proposal stored when it was submitted; any
  difference ends the proposal stale. A key that also holds
  `shop:catalog:write` can learn from the refusal of a group that a product
  access list names the lesson or module. When a rename follows a product item,
  that list is the one recorded in the earlier item, the list it proposes or
  the one it replaces or deletes, and can differ from the product's current
  list when staff changed it since. When a product item follows a rename, that
  list is the one the item would set, or the one it would replace or delete as
  read when it is submitted, and nothing of the refused item is stored. The
  key's `shop:catalog:read` scope returns the current list. A rename of a
  course that is publicly visible and not archived changes its public page:
  the effect records both facts as they were at submission, the review states
  the public page only then, and an approval ends `stale` when the stored
  name or either fact at approval differs from the one recorded. A proposal
  of who can see a course records every fact about the course its review
  states, the modules and preview lessons that would open with the page
  included, and its approval compares them after locking the course row and
  its module rows, so the owner approves exactly those facts or nothing; the
  titles the review shows are read when the owner views it. A proposed sales
  address must be an `https` address without a user name or password, and a
  stored address the rule refuses cannot become active through such a
  proposal: a visibility change must propose a new one in the same item, and
  a restore needs an approved address change first
  ([Course reach](change-proposals.md#course-reach)). The key's receipt and
  errors carry none of those facts, no product id, title or count, and no
  module or lesson it did not send; three refusals still let it infer a fact:
  a change of nothing whether a proposed address equals the stored one or
  whether one is stored, an archive that at least one product names the
  course, and an opening that the stored address fails the rule. A course id of another workspace answers
  the same `404` as an id that does not exist and is never touched. A key
  also proposes a course's description, as plain text of at most 5,000
  characters, or its removal, on the course update route and on its own;
  keys issued with the scope earlier can propose this too. The text keeps
  its line feeds, and a tab, a carriage return and every character the review
  would show as a label are refused. The key cannot read course descriptions.
  The submission receipt carries the key's own input and does not state whether
  the description would change. The owner's review shows the current and the proposed
  text as plain text, never as markup, and its approval writes only the
  description, after it compares the description, the public flag and the
  archive state of the course, read under a lock of the course row, with the
  ones recorded at submission; any difference ends the proposal stale
  ([Course description](change-proposals.md#course-description)).
- **Coupon scopes.** `shop:coupons:read` grants `coupon:catalog:read` in
  both modes. The two coupon reads under `/api/m2m/shop/coupons` need it and
  answer only a shop management key: a request that reaches the key check
  with a missing, invalid or legacy key, a session or mixed credentials gets
  `401`, and one that reaches the scope check without the scope gets `403`
  ([order of the checks](shop-management-keys.md#authenticating-a-request)).
  They
  answer every coupon of the workspace, archived ones included, with its code,
  discount, products, subscription rule, window, limits, status and creation
  time, and never a partner label, a payment provider id, a redemption, a
  count or anything about members or buyers. Anyone who learns an active code
  can enter it at checkout, so such a key can hand out discounts.
  `shop:coupons:write` grants nothing live in any mode: key creation refuses
  it on a direct-mode key, the default mode included, a database check
  (`shop_management_keys_direct_coupons_write_check`) refuses such a row, the
  coupon create and archive routes answer `403` to a direct-mode key at their
  scope and mode checks, and the server
  refuses to start when a route that needs the scope
  lacks that refusal. On a propose-mode key it grants only
  `proposal:submit:coupons` and needs `shop:coupons:read` and
  `shop:catalog:read` (creation and a database check); its proposals are
  authorized with `coupon:catalog:read` through the same family function as
  every other proposal. A key proposes a new coupon for every product or for
  products named by id, or the archive of an active coupon by its id, never
  in a group; the approving owner's session writes it, and no payment
  provider is called until a checkout that uses the code goes through the
  provider; an approved archive changes only the coupon's status and writes
  one archived event. Its coupon refusals tell the key whether a
  code is used by a coupon of the workspace, archived ones included,
  whether a product id exists, and whether a coupon id exists in the
  workspace and is active, which its two read scopes already answer (a coupon
  of another workspace answers as a missing one), and
  that it already holds 50 pending coupon proposals, which its own receipts
  show; the refusal of a group tells it nothing about the group. The count limits it
  shares with every proposal kind answer as for every operation: the
  workspace limit tells it that the workspace queue is full, nothing about
  another key's proposals ([Coupons](change-proposals.md#coupons),
  [Coupon archive](change-proposals.md#coupon-archive)).
- **Course structure scope.** `shop:courses:read` grants `course:catalog:read`
  in both modes. The five course structure routes under `/api/m2m/shop` need
  it, and so do the twelve course proposal routes, where it is the read
  capability of the courses family checked beside `proposal:submit:courses`.
  The use-cases of the five read routes refuse every caller that is not a
  shop management key, an owner, admin or member session and a view as a
  member included, although the owner role lists the capability so that the
  key's intersection with its issuing owner keeps it. A key never holds
  `course:read`, which the staff course routes need. The routes answer the
  names and structure of every course, module and lesson of the workspace,
  unpublished, unattached and archived ones and those of paid courses
  included: a course without its description, image or sales address, a
  module with its chapters as lesson ids, and a lesson with the types of its
  blocks and the number of its ready attachments. Names and titles are
  answered exactly as written. The answers have no field for a lesson body, a
  field of a block other than its type, an attachment name, type or size, or
  an address, and none about members, buyers, grants, products, progress,
  legacy ids or storage. A stored row the answer cannot hold (an unknown block
  type, malformed chapters, a stored creation time that is not a timestamp)
  answers `500` with a fixed message that names at most its id, and only an id
  of plain characters, so no other stored value reaches the answer or the
  request span; converting a stored creation time cannot fail on its value.
  Every lookup, join, count and page boundary carries the workspace, a
  course or lesson id of another workspace answers the same `404` as a missing
  id, and a list cursor
  is opaque and bound to its workspace and list, but not signed: it holds a
  position that is validated before any read, and another valid position only
  skips or repeats rows of that list the key may read anyway. The routes write
  no course data and no proposal; as every keyed `GET`, a request counts
  against the key's rate limit and writes no key history row. Revoking a key
  does not take back what it read.
- **Fulfilment scope.** `shop:fulfilment:write` grants `order:write`, which
  includes creating carrier shipments (InPost ShipX), a paid action at the
  carrier charged to the workspace's carrier account, as well as Furgonetka
  fulfilment actions. A key reaches InPost ShipX through
  `POST /api/m2m/shop/orders/<orderId>/shipx` (see
  [InPost ShipX credentials](#inpost-shipx-credentials)) and Furgonetka
  fulfilment through `POST /api/m2m/shop/orders/<orderId>/furgonetka` (with
  quote, refresh, discard, and label routes under the same prefix; see
  [Furgonetka](shop.md#furgonetka)).
- **Uniform refusal.** A missing key answers `401 Missing API key`; an unknown,
  revoked, expired, legacy or other-workspace key and an issuer who no longer
  qualifies all answer the same `401 Invalid API key`. A missing scope answers
  `403` after the rate limit.
- **No mixed credentials.** A shop route refuses any request that also carries
  a `Cookie` or an `Authorization` header with `401` before any key lookup,
  records only `app.api_key.match=mixed_credentials` on its span, never falls
  back to a session and never upgrades one. The routes live only under `/api/m2m/shop`,
  each needs a "Shop management key" entry in the self-authenticating route
  manifest, and their unsafe methods are classified `api-key` in
  `apps/server/src/request-origin-policy.ts`; registration fails otherwise.
- **Client.** The typed client and the CLI send the key only in `x-api-key`,
  read it from an environment variable, never from an argument, and never
  follow a redirect, so the key cannot reach another URL.
- **Rate limits.** Each key has atomic PostgreSQL buckets of 60 requests a
  minute and 10,000 a day with `Retry-After`, in their own table
  `shop_management_key_rate_limit_buckets` whose rows go with their key. A request refused by the minute
  bucket does not consume the day bucket, and a day refusal returns its minute
  unit.
- **Download files.** A direct-mode `shop:catalog:write` key holds
  `product:write`, the capability every download file write checks, so every
  existing direct-mode key with that scope now also reaches the files of every
  digital product of its workspace: it stages files and attaches, replaces and
  removes file versions live, files the owner uploaded included, and buyers
  with access receive an attached file on their next download. Its capability
  list did not change, and a key still lives at most 30 days. No key reads
  original bytes, in either mode: no shop route answers a signed `GET`, a
  storage address or file content of a download file, the only presigned
  request a key receives for one is the `PUT` to its own upload object under
  `key-uploads/`, signed for the declared size, and a key duplicates a file only through
  `POST /api/m2m/shop/downloads/copy`, a copy the storage makes, which the key
  never downloads. A staged copy shows the key only its name, type, size and
  source (product, file and version), never a fingerprint. The answers of a
  copy depend on the file row and the key's usage until the copy is reserved:
  an unknown or not ready file answers `404`, a source above 256 MiB its own
  `400`, a source whose type or name a key could not upload the copy refusal,
  storage that is not configured its own error, a limit `409 conflict` with its
  cap, and a busy workspace `503 unavailable`. From the reservation on, every
  failure of the copy answers one refusal without details (a missing, larger,
  smaller or mistyped stored object, or an unanswered storage request alike),
  so the answer tells the key from the bytes only whether the copy was staged.
  The response time is not uniform. A missing source object is refused after
  the copy request's answer. A stored object larger than its file row is
  refused after the copy and the headers of the following read. A smaller or
  mistyped one is refused only after the server read all of it, which takes
  longer the more bytes it holds. A refusal after a definite failure also
  waits for one attempt to delete the copy's destination; a refusal after a
  storage answer that was not confirmed records the attempt as interrupted and
  answers at once, without a delete, and the minute sweep deletes the
  destination later. A key that times its copies can therefore
  tell a missing or larger stored object from a smaller one or one of the full
  size that failed the type check, and estimate how many bytes a smaller one
  holds; it never receives a byte, a fingerprint, a size or a type of the
  stored object. Completion copies an upload on the server to a
  staged object only the server writes, with its metadata replaced
  (`application/octet-stream`, `attachment`, `no-store`), hashes that copy
  while streaming it and checks its size and its first bytes against the
  declared type, one of an allow-list of eight, whose extension the file name
  must end in, at the start and for the source of a copy. That check reads
  only a signature in the first bytes (a `%PDF-` anywhere in the first KiB, for
  example), not the whole format, so a file can pass it and still hold content
  of another kind; the name keeps a buyer's saved file opening as the checked
  type. A second `PUT` through the
  still valid URL changes nothing staged. Exactly one request completes an
  upload: completion first claims its record in a committed transaction, and a
  concurrent completion answers `409`; a new claim takes an upload over only
  after the previous attempt's 10-minute lease has ended. A copy whose storage
  outcome is unknown (no answer in time, a server error, a copy answer without
  a copy result) deletes nothing and keeps its destination owned and counted
  until the minute sweep deletes it, once the record is 20 minutes old and
  30 minutes have passed since that attempt started, because the storage may
  still write it until then. Settling an upload also owes its upload object a
  second delete a day after the upload URL expired, so a `PUT` the storage
  accepted before the URL expired and finished after the sweep does not stay;
  the daily limit counts those bytes for the day after the upload started and
  the owed delete from when it is due. A key attaches only files it staged itself, and no route
  takes a storage key as input. Per-file, per-key, per-workspace and per-window
  limits are reserved from database rows, counted in one statement, when an
  upload or copy starts, under the workspace's staging lock and then the
  key's. The limits count current objects only, so they hold only on a bucket
  that keeps no object versions ([Download file prefixes](storage.md#download-file-prefixes)).
  A completion that takes over an interrupted upload owes the earlier
  destination and writes a new one, so it takes the same two locks and is
  refused with the cap when that extra file or its bytes would pass a limit.
  Owed deletions count against the key whose prefix holds the object;
  removing an attached file is never refused, so that debt can exceed a limit
  by what the key attached before and by the upload objects whose second
  delete, a day after their upload URL expired, is due and not yet confirmed (an
  upload object written again after the first delete is not counted before
  then); a new upload or copy is refused only while its own share does not fit
  beside that debt. A completion's or a copy's source check (its size and
  entity tag; the `CopyObject` is conditioned on that tag only when it is a
  strong one, and a weak, malformed or absent tag leaves the copy guarded by
  the size and first-bytes checks alone, so a same-size replacement of a valid
  type between the check and the copy is not detected), `CopyObject` and digest run
  after the transaction that claimed the record or reserved the copy has
  committed; no row lock is held across them: the attempt id of the claim and
  the destination only that attempt's record owns fence them, and a later
  attempt writes a destination of its own. The release of a failed attempt and
  the minute sweep of a record hold the record row until the storage answers
  their deletes; the key's discard and removal and the
  minute sweep of a staged file first move the file to the owed deletions in a
  committed transaction, so no attach or proposal takes a file whose delete
  was sent, also when its answer is lost; an owner's removal or draft
  deletion deletes an attached object once after its commit without that row,
  and the minute sweep, which has its own time budget and never holds back
  e-mail or refund dispatch, retries owed deletions
  ([Download file prefixes](storage.md#download-file-prefixes)). A propose-mode
  key stages files through the same routes and limits (route class `direct`,
  with `proposal:asset:upload` and `proposal:submit:catalog`), but changes no
  file: its attach, replace and remove requests become `download.add`,
  `download.replace` and `download.remove` proposals that only an owner
  approval applies. A staged file is held by at most one pending proposal,
  checked before the dry run and again under the staged row's lock in the
  transaction that stores the proposal; a removal may name only a ready file,
  and a file proposal whose dry run changes nothing is refused. The approval
  asks the storage about each attached object before its transaction, at most
  4 at a time within an explicit 25-second server-side pre-check budget
  (originally sized to leave the rest of the 60-second legacy Vercel server
  function to the transaction; on Kubernetes Caddy sets
  `response_header_timeout 310s`), so none of these file checks
  waits under the workspace's approval lock, then locks the staged row and
  checks it is the same file
  (key, object, size, SHA-256, held by that proposal); a gone file ends the
  proposal or its whole group `stale` and nothing is attached. A key cannot
  write the staged object, which only the server writes by a copy, and the row
  stays locked until the commit; the storage is asked only for the object's
  length, and the SHA-256 is compared between the two reads of the row, not
  with the bytes. Each request resolves the current storage connection, and a
  staged row names no bucket. Known limits, by when they happen: an object
  that is missing or has another length when the approval asks the storage,
  also after the workspace owner switched the connection to a bucket that
  lacks it, ends the proposal `stale` and nothing is attached; bytes replaced
  outside the application with others of the same length pass that check, in
  the current bucket or in one switched to before it, so the approval can
  attach other bytes than the owner downloaded; and a connection change or a
  loss of the object after that check, before the commit, is not detected, so
  the approval can attach an object the storage no longer holds. The
  owner downloads them through `GET /api/change-proposals/:id/files/:fileId`
  (verified owner session, `proposal:read`, a file the pending proposal holds
  whose object the storage reports with the recorded size, else `404`):
  a 60-second signed `GET` that forces a download of type
  `application/octet-stream` with `no-store`, answered `private, no-store` with
  `referrer-policy: no-referrer`. It is a bearer link: whoever holds the
  address can fetch the file until it expires, so the server never logs it and
  the CLI never prints it. Rejection, withdrawal, expiry and revocation discard
  the held files. See
  [Download files](shop-management-keys.md#download-files) and
  [Change proposals](change-proposals.md#download-files).
- **Propose mode.** A key created with `mode: "propose"` (immutable) never
  changes live state. Its catalogue and settings write scopes grant only
  `proposal:submit:catalog` and `proposal:submit:settings`, each with
  `proposal:asset:upload` for images that stay private until an approval, in
  place of the live write capabilities. Its `shop:integrations:write` grants
  only `proposal:submit:integrations` and `integration:settings:read` (the
  InPost sender and a configured flag per carrier connection, never a secret
  read or write), and cannot be held together with `shop:integrations:read`,
  whose read lists secret names and masked previews: the creation schema and a
  database check on `shop_management_keys` refuse the pair.
  `shop:fulfilment:write` cannot be granted to it. A catalogue or settings
  write scope requires its read scope (`shop:catalog:write` needs
  `shop:catalog:read`, `shop:settings:write` needs `shop:settings:read`,
  `shop:courses:write` needs `shop:courses:read`, `shop:coupons:write` needs
  `shop:coupons:read` and `shop:catalog:read`): the
  creation schema, a database check on `shop_management_keys` and the
  submission use-case, which also authorizes the family's read capability
  (`product:read`, `tenant:settings:read`, `course:catalog:read`,
  `coupon:catalog:read`, and
  `integration:settings:read` for
  integration data, which `shop:integrations:write` carries itself) through one
  function for single and grouped proposals, each enforce it; for a coupon
  proposal the use-case checks `coupon:catalog:read`, and the
  `shop:catalog:read` beside it rests on the creation schema and the database
  check. A settings write or proposal that introduces an unlocking coupon id
  not already stored on the delivery option with the same id also requires
  `coupon:catalog:read`; without it, a pair absent on the first read is refused before any coupon
  lookup, identically for an own, missing or foreign id. Existing stored ids
  may be retained on that same option or removed without that capability.
  Retention is checked again under the settings lock, after earlier items of
  the same group; a direct settings write may by then have verified ownership
  of an id it retained at first. Whether a dry run accepts
  or refuses a proposal depends on live state (a negative stock adjustment, the
  effect size), so a write-only key could otherwise probe values it cannot read;
  with the rule, a propose-mode key learns nothing from a refused or accepted
  proposal that it could not read with its read scope.
  The course, module and lesson checks of a product's access list therefore run
  only at the approval, for every propose-mode key, whether or not it holds
  `shop:courses:read`: the submission picks the approval-time check from its
  stage alone and never reads the key's scopes (`accessCheckOf` in
  `core/server/usecases/change-proposal-operations.ts`), and the
  `product.create` and `product.set-access` submissions need only the
  catalogue scopes. A submission can still wait on, or answer busy for, a
  course its list names that is being edited at that moment, which an id
  naming no course never does, also for a key without `shop:courses:read`:
  the timing difference described under
  [What a product grants](#shop-management-keys), below. Every shop write route declares a propose-mode class in
  `apps/server/src/shop-machine-auth.ts` and the server refuses to start
  without one: the eleven catalogue write routes, the three sales-link write
  routes, the settings update, the three product file write routes, the
  InPost sender route, the twelve course write routes and the coupon create
  and archive routes store a
  [change proposal](change-proposals.md) instead of running their handler,
  the four product cover and branding image routes and the four download file
  staging routes (class `direct`) run their handler: the image routes upload
  into the key's private quarantine, the upload, completion and copy routes
  stage a file in the key's private staging, and
  `DELETE /api/m2m/shop/downloads/staged/:id` discards one of the key's staged
  files and deletes its object; every other write route (fulfilment, the other integration routes) answers `403`,
  and a test drives a propose-mode key over every registered shop route and
  asserts that no live row changed, no product file appeared and no object
  appeared under the public image prefix. A quarantined image is stored under
  `image-asset-quarantine/<workspace>/<key id>/<kind>/<sha256>.<ext>`, a
  private prefix the public asset route never serves; its address names its
  SHA-256, the owner preview checks the hash of what it serves, and approval
  checks the hash of the quarantined bytes again before it writes the public
  copy. A public copy already at the address is reused without a write when its
  bytes hashed to the digest before the approval transaction; under the lock it
  is checked again by its size and strong entity tag, or read and hashed again
  when the first read carried none, so at the commit a reused copy matches only
  as far as the storage's entity tag says. The owner
  reads it only through `GET /api/change-proposals/:id/assets/:digest`
  (verified owner session, `proposal:read`, an image the pending proposal
  attaches), with `nosniff`, `private, no-store` and SVG always as an
  attachment; the same route serves the already published copy of an attached
  address that is no longer quarantined but that a live field shows. The owner
  panel never renders a proposed SVG. No key can read
  quarantined bytes. A propose-mode key cannot propose a new checkout
  appearance logo or icon address (`checkoutAppearance.logoUrl`, `iconUrl`):
  submit refuses it with `400`, since those fields take any `https` address. Each key holds at most 100 quarantined images and 50 MiB, released images whose object is not deleted yet included,
  and starts at most 60 uploads in 15 minutes, each presigned for exactly its
  declared size; decisions, revocation and a sweep on the minute tick remove
  them, and the sweep also removes the key's upload candidates and the public
  copies of approvals that did not end applied. An approval writes a public
  copy before its commit, so a copy can be in storage after an approval whose
  commit failed, until its withdrawal or the minute sweep deletes it. The
  public asset route signs a link for a content-addressed address only on
  committed evidence of the same workspace, a live field showing the address or
  an applied proposal whose input names it in an image field of its kind (an
  unchanged address the input repeats counts too), and answers `404`
  otherwise, also for a content-addressed name outside the proposal image
  kinds. The evidence is for an address, not for one write: a copy written
  before a commit at an address without other evidence is served only once
  that approval committed, and never after one that did not end applied, while
  a copy written again at an address that already has committed evidence (a
  repair, a second proposal of identical bytes) is served at once. The
  quarantined upload itself is never public. A refused request for a proposal
  image address reads the workspace's product covers, its branding row and its
  applied proposals without an index on the image value, and the refusal is not
  cached (`no-store`). A
  proposal's effect comes from a dry run of the live use-case in a transaction
  that is always rolled back, with non-database effects deferred to a commit
  that never happens. The key's receipt never carries the effect, a before
  value, a live label, the issuer's state or the deciding account; after an
  approval it names only the id of the applied resource, which the key can
  already read with its read scope. The owner view adds a display label read
  from live state at read time (never used by a decision), the issuing
  account's e-mail and whether it is still a verified owner of the
  workspace, and the deciding account's e-mail.
  Only the verified owner in their own session reads, approves and
  rejects proposals (`proposal:read`, `proposal:decide`, owner-only); an admin, an
  impersonating owner, a direct-mode key, a propose-mode key and a legacy key
  are refused. Proposals carry no foreign key to their key, so the history
  survives a purge, and revoking or purging a key withdraws its pending,
  unexpired proposals in the same transaction. Pending proposals are capped at
  200 per key and 1,000 per workspace and creation at 500 per key a day,
  checked read-only before the dry run and again atomically at insert. A dry
  run never takes a second database connection (the storage credentials of a
  draft deletion are read through the transaction) and locks a product target
  with `FOR NO KEY UPDATE` so it cannot deadlock with a live stock write; a
  course target is locked `FOR UPDATE`, as the live course writers lock it, and
  a draft deletion and the file operations take stronger product locks. Every
  lock wait of a dry run or an approval transaction, the workspace lock, the
  proposal row, the target rows, the rows the live use-case locks and the
  sales-link workspace lock, is bounded by a transaction-local 5-second
  `lock_timeout`; a wait that runs out rolls the whole transaction back and is
  answered `503` with a `retry-after` on the keyed routes and on the owner
  approve route, so queued proposals cannot hold pool connections without
  bound and nothing is applied. Approval runs in one transaction: it locks the
  pending, unexpired proposal row, re-reads the clock (a proposal that expired
  during the wait is recorded as expired and not applied), re-validates the
  stored input strictly (an unknown operation, a stored target kind other than
  the one its operation changes, or an unknown key at any depth such as a
  retired field or a settings field outside the key's allow-list, makes it
  `stale` without running anything), locks the target and re-reads
  the clock again, runs the live use-case as the approving owner inside a
  savepoint, recomputes the effect and commits the change only when it equals
  the stored effect the owner saw; otherwise the savepoint is rolled back and
  the proposal becomes `stale`, or `failed` when the live use-case refuses the
  command itself. Any other error of the live use-case (an infrastructure,
  configuration or caller code, see `describesTheRequest` in
  `core/domain/errors.ts`) rolls the whole transaction back, leaves the
  proposal or the whole group pending and answers that error. A reject and a
  withdrawal lock the proposal row before they read the clock, so a proposal
  that expired during the wait is recorded as expired, never decided. A draft
  deletion's effect lists everything it destroys (every price, every download
  file, the stock), read under the exclusive locks the deletion takes, so a
  file uploaded after the proposal makes it `stale`. Settings writes lock the
  workspace row `FOR NO KEY UPDATE`, which does not conflict with the key-share
  lock a key event's foreign key takes, so a settings approval and a key
  revocation share only the proposal row lock and cannot deadlock. There is no intermediate state, so a
  repeated or concurrent approve finds no pending row and gets `409`; an
  infrastructure failure rolls back every database change and leaves the
  proposal pending. Non-database effects of an applied change run only after
  the commit, except the public copies of proposed images, which the approval
  writes before its commit and which a rollback does not undo: such a copy
  stays in storage until the withdrawal or the minute sweep deletes it
  (above), and the public asset route answers `404` for it meanwhile. The
  rollback undoes only that approval's own changes: when other committed
  evidence names the same address, the route serves it and the cleanup keeps
  it. The database checks only the shape of a stored operation name; a
  row whose operation the running release does not know stays readable and is
  never applied. A writer that read the row before the approval took its lock can
  still overwrite the applied change afterwards, as between two writers that
  replace the same field from an older read. A retention purge of settled proposals is a follow-up. The owner
  panel's summary (`GET /api/change-proposals/summary`) is owner-only like the
  list and returns `{ pending, pendingGroups, hasProposals }`: the pending and
  pending-group counts and whether the workspace holds any proposal at all,
  whatever its status. A submitted proposal raises an in-app notification for
  the workspace owners (direct and organisation-derived, the same effective
  grant as the owner session), at most one unread per owner and key (the
  notification's unique source key, which is per key, makes it atomic); a group
  raises it once, with its first item; its later items signal the owner's open
  panel and never make a read notification unread again. It names only the key and the group title, carries no
  effect, and is written after the proposal committed, in its own transaction
  with a 500 ms bound on every lock wait and statement, and the submission
  stops waiting for it after 500 ms in any case, so a held or failing
  notification is logged and never fails, changes or holds up the submission
  beyond that bound. Each re-armed
  notification gets a new id, so a late "mark read" of an earlier one cannot
  clear it. The owner view shows an account's e-mail only while that account
  holds a staff grant in the workspace; a former team member or a deleted
  account is shown as such, without its address.
- **What a product grants.** No scope of a shop management key grants
  `product:access:write`. `POST /api/m2m/shop/products/access` runs the
  owner's access editor use-case, which needs that capability, so a
  direct-mode key gets `403` there and changes nothing. A propose-mode key with
  `shop:catalog:write` can only propose the whole new list as
  `product.set-access`; its input is strict (`{ id, accessItems }`, no checkout
  consent definitions), and only an owner approval applies it, running the
  use-case with the approving owner's session after locking the courses the
  list names and then the product, and ending `stale` when the product's list
  no longer grants what it granted when the proposal was made. A direct-mode
  key can still set what a new product grants with `accessItems` on product
  creation. The owner's editor, product creation for a session or a key, and
  the approval of a `product.create` or `product.set-access` proposal run one
  check, `checkProductAccessItems`: every course exists in the workspace and is
  not archived, every module is attached to its item's course, and every lesson
  sits in a chapter of a module attached to its item's course; a course,
  module or lesson of another workspace is never found. The submission of
  those proposals, alone or in a group, does not run it, and its dry run writes
  a list that names an archived course: a refused or accepted submission would
  otherwise tell the key whether a course exists or is archived and where a
  module or lesson sits, which no read of a key without `shop:courses:read`
  shows. A list that fails the
  check ends its proposal, or its group, `failed` at the approval; the key's
  receipt shows that outcome only after an owner chose to approve. A key that
  creates a product gets one refusal message for every reason the check or the
  write refuses its list; an owner or admin session gets the specific message. The owner's editor
  skips the check and the list write when the list it is sent names the same
  items as the stored one (items and the ids within an item compared in any
  order, repeats ignored), so a consent save writes only the consents, does not
  fail on a stored list the check would refuse, an archived course included,
  and never writes back a list another editor changed after it was read. It
  compares items, not what they grant: a list that grants the same through
  differently shaped items, such as one `modules` item split into two, is
  checked and written. A module
  or lesson item opens that module or lesson wherever it is used, so the check
  only keeps the course shown next to it true. It is a point-in-time check:
  of the rows it reads, the write locks only the courses (and the product row
  it writes), and a later module detach or lesson move is not prevented. The content import, the legacy importer and lesson
  deletion write access items without this check; an import key can thereby
  change, with no owner approval, what members with active grants to an
  unpublished product it imported open. An excluded module stays closed only
  inside the course whose `course` items all exclude it (`buildAccessLookup`),
  so one product's exclusion never closes a module inside a course another
  item grants as a whole. Access is resolved from a product's current list on
  every request, so an applied change reaches everyone who already holds the
  product at once. Only a key with `shop:courses:read` reads courses, modules
  and lessons, and the receipt carries only the ids the key sent. A direct-mode key that creates a product still learns
  whether the list it sent passes the check as a whole, as any write does.
  Two timing differences remain, both on ids a key without
  `shop:courses:read` cannot list: a
  propose-mode submission still locks the course rows its list names, so it
  can wait on, or answer busy for, a course that is being edited at that
  moment, which an id naming no course never does; and a direct-mode key gets
  one refusal text, but the check does different database work for different
  reasons (a course refusal skips the later queries, and a lesson that exists
  outside its course reads the workspace's module list where a missing lesson
  does not). The course, module and
  lesson titles of the owner view (`accessLabels`) and its `archivedCourses`
  are read at read time for display only and never take part in a decision. See
  [Product access](change-proposals.md#product-access).
- **Proposal groups.** A propose-mode key may group proposals that depend on
  each other; the owner approves or rejects the group as one unit. Only the
  key that created a group joins, reads or withdraws it: the
  `x-proposal-group` header is read once by the shared shop dispatch,
  validated as an identifier, ignored for a direct-mode key, and the group is
  looked up by workspace and key, so another key's or another workspace's
  group answers `404` like an unknown id. A later item names what an earlier
  item of its group creates only as `$proposal:<proposal id>` and only in the
  id positions of its operation; such a reference resolves only to an earlier
  item of the same group, key and workspace that creates that kind of
  resource, never to a live id, and anything else is refused with `400`.
  Submitting an item replays the group's earlier items and the new item in
  one transaction that always rolls back and keeps only the new item's
  effect, so it leaves nothing behind; an earlier item that no longer applies,
  or that this release cannot apply, answers `409` and stores nothing. At the
  id positions of an operation's stored snapshots whose kind matches, a
  created id appears in the stored effect only in its reference form, which
  names the creating item, so swapping references between items changes the
  effect; a string anywhere else, such as a title equal to a created id, is
  stored and compared as written. A proposal outside a group is refused with
  `400` when any string of its validated input starts with `$proposal:`. The owner's approval names
  the ordered item ids they were shown; any other list answers `409`, so an
  item added after the owner looked is never applied, and the owner CLI
  approves only with the digest of the item ids that `proposals group show`
  printed, sending nothing when the group changed since. One transaction locks
  the group and its items, applies each item with every check of a single
  approval and commits only when every item matches; otherwise all live work
  is rolled back and every item is recorded `stale` or `failed`. The live
  courses the items name, renamed ones included, are locked first in course-id
  order, then the modules and then the lessons that rename or content items
  name, each in id order; the other targets are then locked in item order; two groups locking the same rows in opposite orders
  end on the bounded lock wait or the database's deadlock detection and are
  answered busy with nothing applied. A grouped item cannot be decided on its
  own. A group holds at most 50 items and a key at most 20 open groups; with
  the key's rate limit, one dry run per group at a time and the per-statement
  time bounds of dry runs and approvals, that bounds the cost of the
  replaying dry runs.
- **Off switch.** The server variable `SHOP_MANAGEMENT_KEYS` set to `disabled`
  answers every request under `/api/m2m/shop` and `/api/m2m/entitlements` with `404` before any session,
  cookie or key is read, records only the switch state on the span, performs
  no key lookup and refuses key creation; existing keys stay listable,
  revocable and purgeable. An unknown value stops the server from booting.
- **Purge.** `POST /api/api-keys/shop-management/purge` is the owner's kill
  switch for one workspace: it deletes every shop key and every application key
  of the workspace, revoked or not, with their rate-limit buckets, in one
  transaction. The legacy keys are untouched. It needs a verified owner in
  their own session, and an owner whose role comes from an organization may
  run it too: it is the stop action, so it deliberately does not require the
  direct workspace grant that creating, listing and revoking application keys
  require.
- **Rollback.** Migration 0159 only adds the three shop tables and leaves
  `tenant_api_keys` untouched, and a release that predates 0159 never reads
  the new tables, so a retreat to it needs no purge; the off switch and the
  purge stay owner controls, not rollback steps. A release that predates
  migration 0163 reads shop keys but not their mode, and refuses a propose-mode
  key with `401`: the key's stored hash is taken in a separate propose-mode
  hash domain, so the plain hash of the presented secret finds no row. Such a
  key never gains live write access, direct-mode keys whose scopes that release
  knows keep working, and pending change proposals stay untouched until the
  roll forward; no purge is needed. A key holding `shop:courses:read` meets
  four ranges of releases: one that predates 0159 has no shop keys and reads
  none; one from 0159 on that predates `6befddc8` reads key scopes with a
  closed list and fails on the key; `6befddc8` and the later releases that
  predate `a4a2e295` read a scope they do not
  know and do not know `shop:courses:read`, so it grants nothing there;
  `a4a2e295` and the later releases grant `course:catalog:read` for it.
  `a4a2e295` keeps
  `shop:courses:write` as stored and grants nothing for it, and it ends a
  `course.create` or `course.update` proposal `stale` before any target lock
  ([Release order](shop-management-keys.md#course-structure-routes),
  [Rollback](shop-management-keys.md#rollback)). `4c7512f0`, the release
  before the proposals of who can see a course, refuses their inputs of
  `course.update` by its strict schema and does not know `course.archive` and
  `course.restore`, so it applies none of them
  ([Rolling back](change-proposals.md#rolling-back)). Build `bdb6f525`, which
  predates the lesson and module proposals, does not know `lesson.create`
  and `module.create`; its approval, as read from its code,
  applies no item of a group that holds one. Such rows keep their stored
  status there, and a pending single proposal or an open group holding one
  can still be rejected by the owner or withdrawn by its key. `1bcd3dfd`, the
  release before the coupon proposals, keeps both coupon scopes as stored and
  grants nothing for them, refuses them at key creation, does not know
  `coupon.create` and finds such a proposal not applicable; its single
  decision returns the supplied rejection or withdrawal, its approval outcome
  step returns stale and stores no coupon, and its revocation passes a
  recording repository one withdrawal request for a key holding the coupon
  scopes, each shown on literal copies of that code ([Rolling back](change-proposals.md#rolling-back)).
  `cae873d9`, the release before the coupon archive proposals, knows
  `coupon.create` but not `coupon.archive` and finds such a proposal not
  applicable; its approval outcome step returns stale and leaves the coupon
  active, shown on literal copies of that code.
  Migration 0164 widens the operation check to a shape check and is not
  undone by a code rollback: a release with 0163 and only the ten catalogue
  operations answers `500` on every proposal read that meets a sales-link or
  settings proposal, and applies nothing; count those rows before such a
  rollback (the query is in [change proposals](change-proposals.md#rolling-back)).
- **Attribution.** Creation, revocation, purge and every keyed `POST`, `PUT`,
  `PATCH` or `DELETE` to a shop route that passed every check write a row to
  the dedicated `shop_management_key_events` table with the key id, never the
  secret or its hash; the workspace audit list is unchanged. A request row is
  written before the handler runs: if it cannot be written the request answers
  `503` with `Retry-After` and nothing changes, so no keyed change commits
  without its row, and no write follows the handler, so a committed change is
  never answered as an error. A request refused before the handler (the off
  switch, the body size limit, mixed credentials, the key or issuer checks, the
  rate limit or a missing scope) writes no row and is recorded in its request
  span only, so those refusals cannot grow the table. A refusal returned by the
  handler (a validation error, an id of another workspace, a conflict) does
  have a request row when the request is one of those keyed `POST`, `PUT`,
  `PATCH` or `DELETE` requests, written before the handler ran, which does not
  record the refusal. A keyed `GET` writes no row, answered or refused, and is
  recorded in its request span only. The rate limits bound the rows of one key to 10,000 a day; the
  bound multiplies by the number of keys, which is not capped per workspace,
  and a retention job for `shop_management_key_events` is a follow-up, so the
  history grows until its workspace is deleted. A row keeps a resource id
  only when it is an identifier of at most 200 characters matching
  `^[A-Za-z0-9][A-Za-z0-9._:-]*$`; the database enforces the length and the
  pattern with its own checks. Every shop request span records `app.api_key.match` and, when the secret matched a key
  row, `app.api_key.id` and `app.api_key.issuer.id`.
  Changes the reused use-cases record elsewhere (product versions, stock
  events, order fulfilment and shipment events, stored secrets) are
  attributed to the issuing owner's account; the key history row is what
  tells a key's change apart from the owner's own. A request row names the
  resource from the path, else the body's `id` or `productId`, and for the
  generic secret routes the secret's name only when it is one of the
  allow-listed names below; the Stripe configuration and probe, the storage
  configuration, the ShipX configuration and the InPost sender route record no
  resource id, whatever their body holds; a row never copies a credential, a credential
  identifier such as the storage access key id or the ShipX organization id,
  or a signed storage URL.
- **Hash secrecy on failure.** A database driver error carries the query's
  bound parameters, and the key hash is one of them. Every shop key query that
  takes a key hash (the lookup and the insert) replaces a database error with
  a parameter-free `API key lookup failed` or `API key write failed` in the
  repository, before it can reach the error handler, telemetry, a log or a
  response. The legacy key repository is unchanged.
- **Integration scope.** On a direct-mode key `shop:integrations:write` grants
  `tenant:secret:write` and nothing else, and a key ctx holds that capability only for an operation
  on the allow-list in `core/domain/shop-management-key.ts`, checked in
  `core/server/authorize.ts` below every route: the Stripe configure and
  permission probe use-cases (the payment account, including the live slot;
  configuring creates the webhook signing secret and endpoint id), the ShipX
  configure use-case (the credentials of both carrier connections, the sender
  and the shared `lockerSendingMethod` and `courierSendingMethod` settings),
  the Furgonetka configure use-case (`furgonetka:configure`, covering the
  sandbox and production OAuth client credentials), the storage configure
  use-case (the object storage connection) and the generic secret write or
  delete of the invoicing credentials (`ifirma.invoiceApiKey`,
  `ifirma.username`, `ksef.token`, `ksef.contextNip`, `ksef.test.token`,
  `ksef.test.contextNip`). A key never writes a webhook signing secret or
  endpoint id directly, the Meta Conversions API token, a video-hosting,
  marketing, mail or telemetry credential or any other secret name, and never
  runs a connection test (`integration:test`), whichever route calls the
  use-case; owner sessions keep every write they have. Within its workspace a
  key with this scope reaches those use-cases only through these routes:
  `POST /api/m2m/shop/integrations/stripe/configure`, the live Stripe slot
  included (owner decision 2026-11-14), and
  `POST /api/m2m/shop/integrations/stripe/probe`, which checks the stored
  Stripe key; `POST /api/m2m/shop/integrations/storage/configure`, which
  probes the bucket against the workspace origins before it stores anything;
  `POST /api/m2m/shop/integrations/shipx/configure` (see
  [InPost ShipX credentials](#inpost-shipx-credentials));
  `POST /api/m2m/shop/integrations/furgonetka/configure` (with `slot` as its
  `resourceIdField`, refusing propose mode with `reason: 'secret'`); and
  `POST /api/m2m/shop/integrations/secrets` and
  `DELETE /api/m2m/shop/integrations/secrets/:key`, whose accepted names are
  that same domain allow-list (`SHOP_MANAGEMENT_KEY_SECRET_KEYS`) and whose
  use-cases name the secret to the guard. Any other secret name answers `400`
  and changes nothing, so the keyed generic route never reaches the Stripe,
  storage, ShipX, Furgonetka, Meta, video, mail or telemetry secrets.
  `POST /api/m2m/shop/integrations/shipx/sender` saves the InPost sender alone
  for a direct-mode key under the same ShipX configure grant, and its strict
  body holds no credential field. On a propose-mode key the scope grants no
  secret capability at all: it reads the sender through
  `GET /api/m2m/shop/integrations/shipx/sender`, which answers the sender and a
  configured flag per connection without decrypting a credential row, and
  proposes the sender as `shipx.set-sender`; the operation is written against a
  scope holding only the sender column of the workspace, so neither its dry run
  nor its approval reaches the secret resolver, object storage or a provider.
  The guarantee that secrets are typed by the owner and never proposed covers
  propose-mode keys and the proposal engine: no proposal input has a credential
  field and nothing is copied from secret storage into a proposal, while a
  credential pasted into a sender text field is still text the owner reads
  before approving. A direct-mode key with this scope keeps its owner-granted
  behaviour on the configuration routes, credentials included
  ([Integration data](change-proposals.md#integration-data)).
  The routes with a session counterpart reuse the owner session's use-cases
  and validation; the two sender routes have use-cases of their own and the
  stricter sender body. Every body they take refuses unknown fields, and
  `shop:integrations:read` returns masked previews only. Each accepted call writes its key history row before the use-case
  runs, so a configure or secret call whose row cannot be written answers
  `503` and stores nothing. A stolen direct-mode key with this scope can
  therefore redirect the workspace's live payments and storage until it
  expires, is revoked or the off switch is set.
  `shop:settings:write` grants `tenant:settings:write`, and a key ctx holds
  that capability only when the use-case names the shop settings update or
  the branding asset upload with fields from the allow-list
  `SHOP_MANAGEMENT_KEY_SETTINGS_FIELDS` in `core/domain/shop-management-key.ts`,
  checked in `core/server/authorize.ts`; a grant naming any other field is
  refused, and the settings update refuses a change to a field its grant does
  not name. `POST /api/m2m/shop/settings` names exactly the fields present in
  its body, and its strict body schema is derived from that same allow-list.
  Every other use-case that needs `tenant:settings:write` (team,
  domains, surface assignments, redirects, Meta Conversions API settings,
  telemetry store) refuses
  a key ctx; owner and admin sessions are unchanged.

Whoever holds a key can change that workspace's shop within its scopes and,
with `shop:integrations:write` on a direct-mode key, its payment configuration,
until the key expires or is revoked; the owner accepted this risk. See
[Shop management keys](shop-management-keys.md) for the procedure.

### Application keys

Another application of the workspace owner may ask whether a person currently
has access to the workspace's products ([integration guide](entitlement-check.md)).
It uses an application key: a separate key kind in its own table,
`application_keys`, next to shop management keys and the legacy keys, and it
reaches exactly one route, `POST /api/m2m/entitlements/check`.

- **Separate kind.** The stored hash is taken over the secret in its own hash
  domain, and every other machine route looks keys up in its own table, so an
  application key is unknown on every other route and a shop or legacy key is
  unknown on the check route. A release without application keys never reads
  their table, so after a rollback each such key fails closed by itself and the
  shop key list and authentication are unchanged (no closed scope list of an
  older release meets a new value).
- **Binding and revalidation.** A key belongs to one workspace. Only a verified
  owner in their own session with a direct workspace grant (no member view, no
  key, no organization-derived role) creates, lists or revokes keys one by
  one. The purge, the stop action, stays open to every verified owner in their
  own session, an organization-derived owner included, and deletes application
  keys with the shop keys. Every
  check re-reads the key and the issuer: unrevoked, unexpired, issuer verified
  and still a direct owner. A missing key answers `401 Missing API key`; every
  other failure answers the same `401 Invalid API key`.
- **Scopes.** `entitlements:check` (required; grants only `entitlement:check`)
  and `entitlements:members:read` (optional; grants `entitlement:member:read`),
  intersected with the owner's capabilities. The use-case also refuses any
  caller that is not an application key, so an owner session or a shop key
  cannot reach it. A key may carry a product allow-list of at most 50 products
  of its workspace; a request naming another product is `403` without a partial
  answer. Expiry is mandatory and at most 90 days.
- **Read-only, no session, no CORS.** The route refuses a `Cookie` or an
  `Authorization` header with `401`, is classified `api-key` in the request
  origin policy and sends no CORS headers. It writes nothing but its history
  row and its rate-limit bucket.
- **Matching.** An e-mail address is looked up as an account first: the
  account must have a verified e-mail address, and the member is the
  workspace's member row of that account (unique per workspace and account),
  never a row matched by its stored e-mail. Deleted, erased and banned members
  never match. A member id is accepted only from a key holding
  `entitlements:members:read`, the scope that hands member ids out; imported
  member ids can be chosen by the importer, so they are not treated as secret.
  A member found by id must belong to an existing account with a verified
  e-mail address, the same rule as for an e-mail lookup, and a lookup that
  matches nobody runs the same sequence of queries as one that matches.
  Either way the member must have a sign-in recorded for the currently linked,
  verified account in the answering workspace. An import may set the verified
  flag, so that flag alone is not proof. The private evidence is recorded at
  sign-in, never returned by event APIs, and not backfilled for earlier events.
  A buyer or a member with only older sign-ins needs one verified sign-in to
  this workspace, for example through a purchase e-mail. The check reads the
  account, membership, proof and access data from the same database snapshot.
- **Indistinguishability.** Without `entitlements:members:read` an unknown
  person, an unverified address, a member without a recorded sign-in, a
  deleted or erased member and a known person without access give the same
  entry (`access: false`, `source`, `subscription` and `member` null) or the
  same empty list. A subject that matches nobody runs the same sequence of
  queries as one that matches, with placeholder ids whose results are
  discarded. Staff roles are ignored: the answer comes from live grants only,
  so it never reveals who is staff.
- **Answer.** Per product: `access`, `source`, the subscription status, period
  end and cancel flag, and the check time. Per person, `identity` is
  `verified` only when the answer already reveals the match (access to an
  answered product, or a key with `entitlements:members:read`), otherwise
  `null`. Never a name, an address, an order, an amount, a coupon or a
  provider id. The answer echoes the selector that was sent and returns no
  other address. A subscription is named as the source of the access, and
  shown to a key without `entitlements:members:read`, only when the grant has
  an expiry and the newest subscription for the product is active or past due
  or paid through the check time.
- **`source` is informational.** It is the origin recorded on the grant when
  the grant was created (a payment, staff, an import); a payment origin is
  reported as `subscription` while a current subscription keeps the window
  moving, under the rule above. A later renewal of the same grant through
  another route keeps the recorded origin: `createOrRenewGrant` in
  `core/server/usecases/grant-window.ts` changes the window, not the source.
  So `source` is not proof of what paid for the current window; `access` is
  the answer to rely on.
- **What `entitlements:members:read` reveals.** With this scope a person who
  matches (a verified account whose member in the workspace has a recorded
  sign-in) is named with the member id, independently of product access, and
  a lapsed subscription is shown. A `null` member does not prove that the
  person is not a member: a member whose account is unverified or who has no
  recorded sign-in answers like an unknown person.
- **Scopes a later release adds.** Reading a stored key (listing,
  authentication, revocation) drops scope values this release does not know,
  so such a key only lacks their capabilities and never breaks the list;
  creating a key still refuses an unknown scope. The table's scope check
  (migration 0193) lists the two scopes, so a release that adds a scope widens
  it in an additive migration first.
- **Rate limits.** Per key, weighted by the number of people in the request
  (at most 25): 300 a minute and 20,000 a day, in
  `application_key_rate_limit_buckets`, with `Retry-After`. The key is
  authenticated before the body is parsed. A request refused before parsing
  (wrong media type, over the size limit) is not counted against the key and
  writes no history row; a body that is not valid JSON costs one unit.
- **History without the identifier.** Each check that passed authentication
  and the rate limit writes one `request` row to `shop_management_key_events`
  (route, method, key id, issuer) before it reads anything, and answers `503`
  with `Retry-After` if the row cannot be written, even if reversing the quota
  claim also fails. Those two failures are recorded without exception payloads.
  The row holds no identifier and no count. A
  salted hash was rejected: with the salt in the same database, a hash of an
  e-mail address is a stable pseudonym that anyone with database access can
  confirm by guessing, and the history needs only which key was used and when.
- **Identifiers kept out of errors and logs.** E-mail addresses travel only in
  the `POST` body, never in a URL. The queries that carry the checked
  person's e-mail address or member id run in the subject reader
  (`adapters/db/entitlement-subjects.ts`), which replaces a database error,
  whose message carries the bound parameters, with `Entitlement check
  database query failed` plus the SQLSTATE when the driver gave one. The key
  lookup has its own boundary that drops the driver error, because it carries
  the key hash. The rate-limit and history writes carry no identifier of the
  person checked. Validation errors of the check carry field paths and issue codes
  only, never request text. Telemetry records the route, the status, the key
  attribution and, exactly as on the shop management key routes, the identity
  of the owner who issued the key; never the person checked.
- **Sign-in evidence and erasure.** Unlinking the membership (including
  tenant erasure) or deleting the account removes the private proof, not
  the immutable sign-in event. A later membership link requires a new
  qualifying sign-in. If the event is purged, its private proof is removed too.
- **Known limitation: rate-limit release after a window change.** A request
  computes its windows when it starts. When another request has already moved
  the key's bucket to a newer window by the time the claim is stored, the
  claim is charged to that newer window, and a later release of that request
  (history unavailable, or the day limit refused after the minute claim) does
  not find its window, so the weight stays charged. Each such request can
  leave its own weight behind, always in the limiting direction.
- **Rollback.** Migration 0193 adds `application_keys` (with timezone-aware
  dates), `application_key_rate_limit_buckets` and the private companion table
  `member_sign_in_proofs`. The previous release writes sign-in events as
  before, without creating proof. Its membership and account erasures still
  remove existing proof through database rules. Its purge does not delete
  application keys, and it has no
  route that revokes them. After a retreat to it, purge or revoke the
  application keys again as soon as this release is back; a key known to have
  leaked is revoked before the retreat.

Whoever holds an application key learns, within its products, whether a named
person has current access, with related subscription information when
available. The optional member-read scope also reveals a matching person's
membership and member ID without active access, including lapsed subscription
information when present. This exposure lasts until the key expires or is
revoked, subject to rate limits. The owner accepted this risk for entitlement
reads only ([public confirmation of the 2026-11-29 decision, dated 2026-12-05](https://github.com/coderoadpl/togethercommunity-app/pull/496#issuecomment-7445441787),
recorded in [`CLAUDE.md`](../CLAUDE.md)). The decision does not authorize
checkout, access to payment or order records, or deployment.

## Sign-in client secrets

A sign-in client secret (`tc_sc_…`) belongs to one external application and
one workspace. The registry does not accept it as a credential. The enabled
OIDC token endpoint uses it only to authenticate an active confidential client.
It grants no user session, workspace management, platform or operator access,
or any shop, billing, or entitlement permission.

Creation, listing, rotation, retirement and workspace activation steps require
a verified owner in their own session with a direct workspace grant. The exact
deployment allowlist `SIGN_IN_CLIENT_HOSTS` is required for creation, rotation,
activation request, host verification, attestation and approval and for ongoing OIDC use. It does not prove
host control or grant approval. A return host stays reserved for the life of
the deployment, including after retirement and workspace deletion.

The server generates 32 random bytes for each secret and stores only a
versioned, domain-separated SHA-256 digest. Only the successful create and
rotate responses contain the fresh value, with `Cache-Control: no-store`.
A lost value is replaced by rotating, not recovered. The issuer enforces the
90-day expiry and rotation replaces the previous digest without overlap.
Activation events identify the acting user, but events do not store secrets
or their digests.

See [sign-in clients](sign-in-clients.md) for host verification, operator
approval and terminal retirement.

## Recent authentication

Consent and the platform sign-in client operations accept only positive
evidence that the current session's account authenticated recently: a signed
`recent_authentication` cookie naming the session, the factor and the time.
The time of session creation never counts. The cookie is written by a
successful password, magic-link or social sign-in that creates the session, and
by a step-up with the account password, a passkey or a TOTP code. The web
client's password check refuses a redirected response, and registering or
removing a passkey reuses that check for its password step, so it refuses a
redirect too. A sign-up, an email verification or a session refresh writes
none. For an account with 2FA, only a passkey or TOTP counts. The factor list is
`SESSION_AUTHENTICATION_FACTORS` in `core/server/session-authentication.ts`; the
sign-in paths that write it are `primarySignInFactor` in
`adapters/auth/create-auth.ts`. Evidence for another session, from before the
session was created, older than 15 minutes, or with a bad signature is
ignored. The proof is read from the request's cookies and must name the
session that authenticated the request. On a state-changing request that a
verified bearer token authenticates, the origin guard removes the cookies
first, so such a request cannot prove recent authentication; a read such as
the pending list keeps the cookies it was sent.

## OIDC provider tokens and signing keys

The provider is disabled by default and serves only the canonical platform
host when enabled. Authorization uses the browser's Together cookie session,
requires PKCE `S256`, state and nonce, and trusts only a byte-exact registered
redirect URI. No authorization error is sent to an unvalidated URI. The
consent POST requires the issuer browser origin and the bound browser session.
A request started while signed in is bound to that session and account when it
is created; one started signed out is bound at the first consent read after
sign-in. For an account without a verified email or active workspace access,
reading consent returns `access_denied` without finalizing the request, and the
POST finalizes a denial and returns the client callback with `access_denied`
without step-up, whichever decision was submitted. An eligible account needs
authentication within 15 minutes (or the tighter `max_age`), proven as
described in [recent authentication](#recent-authentication). The consent SPA document has `frame-ancestors 'none'` and
a `same-origin` referrer policy: it sends no referrer to other origins while
preserving the issuer origin for same-origin step-up requests. The authorize
redirect and consent API responses keep `Referrer-Policy: no-referrer`.
The token endpoint authenticates the client before choosing its rate-limit
budget. Failed authentication allows 5 responses per `client_id` and trusted
source IP per minute and 30 per `client_id` across source IPs; further failures
receive `429`. Both failure claims are atomic. These budgets limit responses,
not the preceding credential lookup and digest verification, so a correct
secret is accepted even after they are used up. Resistance to guessing comes
from the secret itself: the server generates 256 random bits. A verified client
has a separate budget of 1,000 token exchanges per minute across source IPs,
including exchanges that return `invalid_grant`. Only verified credentials can
charge that budget; failures do not block ordinary authenticated traffic.

Codes expire after 60 seconds and are single-use; replay revokes access tokens
issued from that code. Opaque access tokens expire after 10 minutes and are
accepted only as header bearers at `/api/oauth2/userinfo`. They confer no
Together session, API-key, platform, operator, workspace, shop, billing or
entitlement authority. UserInfo rechecks the client and the user's eligibility.
Codes and access tokens are stored as separate domain-separated digests, not
as plaintext. Keep authorization queries, callback queries and token bodies
out of logs. Subjects are stable within one workspace and are not internal
user IDs. Only the agreed `openid`, `profile` and `email` claims are exposed;
no workspace roles or entitlements are exposed.

`OIDC_SIGNING_KEYS` is a fingerprinted runtime secret, independent of
`BETTER_AUTH_SECRET` and `SECRETS_MASTER_KEY`. The first RSA key signs ID tokens
with `RS256`; JWKS publishes public fields only, including overlap keys during
rotation. Invalid key configuration fails startup when the provider is enabled
without including private material in the error. See the
[operator runbook](oidc-provider.md#generate-and-rotate-signing-keys) for
private generation, planned overlap and compromise response.

## Public newsletter signup

`POST /api/public/marketing/forms/:slug/submit` resolves the tenant from the
request host and ignores tenant-selection headers. Only active forms and
active optional marketing consent definitions can collect signups. The
16 KiB body limit is applied before parsing or rate-limit email extraction;
oversized signup requests return 413. Names are limited to 120 characters.
Addresses are normalized and never included in route logs or error details.
When the sign-up step returns a server failure, a JSON post gets the generic
`internal` error and an HTML post gets the form page with its generic alert
while the form is still active (otherwise the unavailable page). The cause goes
only to the server log, on one line with the workspace id and the form slug;
query parameters, email addresses, link parameters and control characters are
removed from it first. Other server errors reach the shared error handler and
answer the generic `internal` error.

The shared public rate-limit repository enforces separate signup buckets:
`PUBLIC_RATE_LIMIT_SIGNUPS_PER_IP_PER_MINUTE` defaults to 10 in production,
and `PUBLIC_RATE_LIMIT_SIGNUPS_PER_EMAIL_PER_10_MINUTES` defaults to 3. The
email bucket uses a SHA-256 digest scoped to the tenant; the IP comes only from
the trusted connection/proxy policy. Development defaults are 1000 and 100.
Environment overrides follow the existing rate-limit convention, including
zero to disable a bucket. Rejections carry `Retry-After`. HTML form posts
over the per-IP limit get a minimal 429 page from the rate-limit middleware;
over the per-address limit, the submit handler reads the limiter result before
submitting and answers with the form page and its rate-limit error.

Browser JSON requests and preflights require an exact origin in the form's
allow-list. No credentials or wildcard origins are enabled. Ordinary HTML
form posts support cross-site embeds without CORS. Every real submission must
carry the form revision's public token. The token binds an embed to its wording
snapshot; it is public and is not an authentication credential. A filled
honeypot silently succeeds without creating contact, consent, or mail records.
`MarketingSignupDeps.abuseCheck` is an optional pre-write integration point
for a future abuse-verification provider.

The response status is determined solely by the consent definition, including
for existing and suppressed addresses. Submission responses have a minimum
500 ms duration, and confirmation delivery is asynchronous. This reduces the
usefulness of timing differences without promising constant database latency.
The hosted success URL contains no recipient information. Redirect targets
must use HTTPS without embedded credentials; users cannot override them in a
submission. Consent, submission history, and mail enqueueing share the submission
transaction; deferred contact and list effects commit in the confirmation
transaction. Public submissions never lift a suppression.


## Operator tenant provisioning

- `POST /api/internal/tenants/provision` requires the operator secret and the
  `tenant:provision` capability. It creates a tenant, the existing verified owner's
  grant, and an audit event atomically, with retries deduplicated by slug and owner.
- `GET /api/internal/tenants/:slug/readiness` requires the same secret and
  `tenant:readiness`. It returns only configuration booleans, a probe timestamp,
  the Stripe mode and the published-product count.

Both routes compare `x-scheduler-operator-secret` with `deps.operatorSecret`
using `secretEquals` before parsing input or accessing repositories. An early
route-specific guard also rejects invalid secrets before the global impersonation
middleware can resolve a session cookie. They are
registered on the internal app and excluded from public manifests. Session roles
have neither capability. Like neighboring operator routes, they have no separate
rate limiter. Public `TENANT_CREATION` policy is unchanged.

The provisioning body rejects unknown fields, including storage and Stripe
credentials. The owner configures those integrations in the panel or with the
existing owner CLI commands after creation. Operator tenant commands read the
secret only from `OPERATOR_SECRET`, never a flag, and redact transport
exceptions. Before reading it they, and the fingerprint command below, refuse,
with exit 2, an API URL that is not `https` (plain `http` only on a local host),
or that carries credentials, a query or a fragment, whether it comes from
`--api-url`, `TOGETHER_CLI_API_URL` or the stored origin; `secrets:verify`
applies the same rule to `--base-url`. A path prefix of the URL is kept.
Requests carrying the operator secret or the fingerprint read secret refuse
redirects, preventing the header from being forwarded to another origin.
See [operator tenant provisioning](tenant-provisioning.md) for the procedure,
readiness evidence limits and recovery behavior.

## Operator erasure backfill

`POST /api/internal/erasure/backfill-addresses` requires the `erasure:backfill`
capability and the `x-scheduler-operator-secret` header. The route-specific
operator-secret guard rejects invalid secrets before session resolution, and
the endpoint checks the secret before parsing input or accessing repositories.
Session roles cannot run the backfill. The CLI limits its scope only when given
`--tenant-id <id>`; global workspace settings do not narrow an instance-wide run.

The server encrypts and authenticates its continuation cursor. The cursor binds
mode, workspace scope, the checked workspaces, and progress, and expires after
six hours. Like neighboring operator routes, this route has no separate rate
limiter. The instance-level privilege of this maintenance operation is why it
reuses `OPERATOR_SECRET` rather than introducing a second operator credential.
See [the operator backfill procedure](member-erasure.md#operator-erased-address-backfill).

## Secret fingerprints

A secret manager is write-only, so the owner checks a deployment's secrets by
fingerprint: the deployment never returns a value, and the owner compares
fingerprints computed on both sides.

The fingerprinted variables are the secrets the server environment schema reads:
`BETTER_AUTH_SECRET`, `SECRETS_MASTER_KEY`, `EMAIL_DISPATCH_SECRET`,
`MARKETING_TICK_SECRET`, `CRON_SECRET`, `OPERATOR_SECRET`, `PROD_OPERATOR_SECRET`,
`STAGING_OPERATOR_SECRET`, `SECRET_FINGERPRINT_READ_SECRET`, `DATABASE_URL`,
`DATABASE_URL_UNPOOLED`,
`REALTIME_DATABASE_URL`, `DOMAIN_PROVISIONER_TOKEN`, `DOMAIN_CHECK_SECRET`, `SMTP_PASSWORD`,
`GOOGLE_CLIENT_SECRET`, `OIDC_SIGNING_KEYS`, `SMOKE_MEMBER_PASSWORD`, `SMOKE_CREATOR_PASSWORD`,
`SMOKE_PURCHASE_STRIPE_TEST_KEY` and `APNS_KEY_P8`, followed by `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, which the AWS SDK
reads for platform SES mail straight from the process environment, outside the
schema. A test classifies every schema variable as fingerprinted or not, so a
new variable fails it until someone decides; a second list pins the
out-of-schema names. Other secrets that libraries read outside
`apps/server/src/env.ts`, such as OTLP exporter headers
(`OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_EXPORTER_OTLP_TRACES_HEADERS`) or an
`AWS_SESSION_TOKEN`, are not fingerprinted, so this check does not cover them.

```text
fingerprint(name, value) = first 16 lowercase hex characters of
  HMAC-SHA256(key = UTF-8 bytes of value, message = "together-secret-fingerprint-v1:" + name)
```

The key is the value exactly as the process parsed it (for the AWS pair, as the
process received it), without trimming or decoding, so a stray space or line
break changes the fingerprint. The name in the message keeps one value stored
under two names from producing equal fingerprints. A variable that is absent,
empty or equal to its schema default reports `set: false` and a null
fingerprint, so a deployment that never set `DATABASE_URL` shows it as not set
instead of fingerprinting the localhost default the schema falls back to.

`DOMAIN_CHECK_SECRET` is a dedicated key for DNS custom-domain routing checks.
Generate it from 32 random bytes, install the same value on all web replicas,
and never reuse it as a scheduler, operator or fingerprint-reader credential.
Without explicit DNS mode the public routing probe does not sign, even if a key
was supplied.

`GET /api/internal/secret-fingerprints` returns
`{ secrets: [{ name, set, fingerprint }] }`. The fingerprints are computed once
at composition, so the route never sees a value, and nothing about a value, its
prefix or its length is returned or logged. Like the operator routes it has no
separate rate limiter.

### The read credential

The route accepts exactly one credential: `SECRET_FINGERPRINT_READ_SECRET`, a
dedicated read-only secret of at least 16 characters, sent in the
`x-secret-fingerprint-read-secret` header and compared in constant time through
`secretEquals`. An early route guard checks it before the impersonation
middleware, and the handler checks it again. Every rejection returns the same
401 body as the operator routes (`Invalid operator secret`).

- **The route is off until the variable is set.** A deployment without
  `SECRET_FINGERPRINT_READ_SECRET` answers every request with that 401, whatever
  the request carries.
- **No other secret opens it.** The operator secret is refused in
  `x-scheduler-operator-secret` and in the new header alike, and so are
  `CRON_SECRET`, `EMAIL_DISPATCH_SECRET` and the operator fallbacks. A
  deployment whose read secret equals any other fingerprinted secret, or the
  operator secret the server selected (including the public dispatch default it
  falls back to), keeps the route off.
- **It grants nothing else.** The route table classifies the route under its
  own principal, `secret-fingerprint-reader`, with its own capability,
  `secret:fingerprint:read`; no other principal holds that capability and the
  credential is accepted on no other route.

**The credential lives only in the owner's 1Password item and on the
deployment, never in CI.** It is not a GitHub Actions secret, and a
config-regression test (`config-regression/prod-smoke-workflow.test.ts`) fails
when any file under `.github/workflows` mentions `SECRET_FINGERPRINT_READ_SECRET`
or its header. The operator secret stays in GitHub Actions for the smoke
workflows and gives no access to fingerprints. Whoever holds the read secret,
which is the owner and any copy of it, can read the fingerprint list of the
deployment that sets it. The variable is itself fingerprinted, so the owner can
check that the deployment holds the value stored in 1Password.

A fingerprint does not reveal the value, but anyone holding it can test guesses
offline, without the server seeing an attempt. A long random secret stays out of
reach; a low-entropy value such as a short password does not. Fingerprints
therefore belong where the read secret is kept, never in tickets or public logs.

To rotate the read secret, generate a new random value of at least 16
characters, store it in the 1Password item's `SECRET_FINGERPRINT_READ_SECRET`
field, set the same value on the deployment and redeploy; the old value stops
working with that deployment. To switch the route off, remove the variable and
redeploy. Never reuse another secret's value: the route would stay off.

### Reading and verifying fingerprints

The CLI prints the server's list, one `NAME=fingerprint` line per variable
(`not-set` when absent), or the usual envelope with `--json`. The command sits
in the `operator` group but reads its credential only from
`SECRET_FINGERPRINT_READ_SECRET`, never from `OPERATOR_SECRET` or a flag, and
replaces the sent value in a server error before printing it. It does not send
the saved session bearer or workspace header. The API URL must match
`SECRET_FINGERPRINT_BASE_URL`, loaded with the read credential from the same
trusted 1Password item:

```bash
pnpm --silent run cli --api-url https://platform.example operator secrets fingerprints
```

The owner verifies a deployment against 1Password with
[`scripts/secrets-verify.ts`](../scripts/secrets-verify.ts). There is one env
example per environment, and each references only its own 1Password item:

- [`scripts/secrets-verify.production.env.example`](../scripts/secrets-verify.production.env.example)
  reads the item `togethercommunity-app prod secrets`, including its
  `SECRET_FINGERPRINT_READ_SECRET` and `SECRET_FINGERPRINT_BASE_URL` fields, and carries `PROD_OPERATOR_SECRET`,
  with no staging operator field.
- [`scripts/secrets-verify.staging.env.example`](../scripts/secrets-verify.staging.env.example)
  reads the item `togethercommunity-app preview secrets`, for staging and
  preview, including its own `SECRET_FINGERPRINT_READ_SECRET` and
  `SECRET_FINGERPRINT_BASE_URL` fields, and carries
  no production operator field. Its field names are assumed to mirror the
  production item; a field named differently in the preview item needs a
  one-line edit of the owner's local copy.

In each 1Password item, set `SECRET_FINGERPRINT_BASE_URL` to the canonical
HTTPS base URL of that deployment, including its path prefix if any. Keep the
read credentials and their base URLs distinct. Copy the env example for the
target environment and replace `<vault>`. Both tools compare the selected URL
with that trusted value before sending any request; a mismatch exits with code 2.

For production, start from a clean checkout of the exact approved release.
Independently verify that `git rev-parse HEAD` matches the approved release SHA
and that `git status --porcelain` is empty. Run `pnpm install --frozen-lockfile`
from `app/` before injecting any credentials. Never run this procedure from a
pull request, agent checkout, or other unapproved code. From that trusted
checkout, use `op run` to inject the values only into the local verifier process:

```bash
op run --env-file secrets-verify.production.env -- pnpm --silent run secrets:verify -- --base-url https://platform.example
```

The staging example is for a staging or preview endpoint reachable by the
owner without an additional edge credential (for example, on a private
network). The verifier does not support endpoints fronted by edge deployment
protection (such as legacy Vercel preview/staging endpoints; see
[staging smoke](observability.md#staging-smoke)); do not use a CI bypass value
with it. Never copy a production field into a staging item.

The tool authenticates only with `SECRET_FINGERPRINT_READ_SECRET` and exits 2
before any request when it is absent. The operator secrets in the env file are
compared like every other entry and are never sent. A wrong read secret, or a
deployment that has not set one, ends the run with `FAIL unauthorized` before
anything is compared.

The tool accepts only an `https` base URL (or `http` on a local host) without a
query or fragment, keeps its path prefix, and prints one line per server
variable: `MATCH`, `MISMATCH`, `NOT SET ON SERVER` or `NOT IN LOCAL ENV`. A
`MISMATCH` also says whether the trimmed local value matches, which points at
surrounding whitespace, and whether the server value is the local value followed
by a line break. A fingerprinted name that is set locally but missing from the
server's list gets its own `NOT LISTED BY SERVER` line; the tool and the server
read the fingerprinted names from one list in
`core/contract/secret-fingerprints.ts`. It exits 0 only when at least one
variable matched and every fingerprinted name present locally is listed by the
server and matched; otherwise it exits 1. A line for a variable the deployment
does not set reports `NOT SET ON SERVER` and fails the run; when that is
intended, remove the line from the env file. The items have no AWS fields, so
the AWS pair reports `NOT IN LOCAL ENV` until the env file gets lines for it.

## Download copy privacy

The copy registry is tenant-scoped and requires `order:read`. Public and member
read models do not expose identifiers, hashes, order links or registry rows.
The member download path retains its active-grant and ready-asset checks. It
serves the unchanged original through a signed link during member impersonation
without reading, personalising or issuing a copy, so operator downloads cannot
be attributed to the member. For ordinary member requests, it
checks recorded size before fetching, enforces the storage Content-Length
ceiling before reading a body, and writes the registry before sending a file
or signed redirect. Personalised files are private, `no-store` responses.
Member erasure removes registry rows; see [copy identifiers](storage.md#copy-identifiers).
A shop management key never reaches this path, which needs a member, and no
shop route answers a signed link or the content of a product file.

## Staff push devices

Only an owner or admin of the resolved workspace registers a device, in their
own session or with a bearer session token; machine keys and impersonation are
refused, and a `tenantId` in the body must equal the resolved workspace. The
device token is the primary key. A registration moves a token only between
workspaces of the same person: it first deletes that person's own row for the
token in other workspaces, and its upsert updates an existing row only when
the row belongs to the same person and workspace. When the token belongs to
another person, in any workspace, the registration answers `conflict` and
leaves that row unchanged, so one workspace can neither cut off another
workspace's alerts nor point another person's device at itself; the previous
person must remove the device first with `POST /api/push/devices/remove`.
No route returns stored tokens and logs show at most the first eight
characters. Removal deletes only the caller's own row, and Apple's
invalid-token answer deletes the row only in the workspace that sent to it.

A notification carries the buyer name, or the buyer e-mail when there is no
name, and the order total to Apple's push service and the registered device,
together with the workspace and order ids. Nothing is sent until the operator
sets the `APNS_*` credentials, and erasing a member deletes their devices in
that workspace.

## Parcel locker lookup

`GET /api/public/parcel-lockers/<code>` is one of two dedicated public lookup
endpoints that ask a third party on an anonymous request; the other is the
[VAT register lookup](#vat-register-lookup). Other public routes can contact a
third party too, for example checkout session creation, which asks the carrier
as described below. The limits of the parcel locker lookup:

- The outbound call goes to one fixed host,
  `https://api-shipx-pl.easypack24.net/v1/points/`, for live and test mode; no
  part of the URL comes from configuration or from the request except the code.
- The code must match `^[A-Z0-9]{4,12}$` after trimming and upper-casing before
  any call, and is URL-encoded anyway. The route reads only its `:code` segment;
  a query string or extra path segments are never forwarded.
- The call sends no credentials (the Points resource is public), follows no
  redirects, times out after 3 seconds and is never retried. Any failure answers
  `unavailable`; the checkout then stores the code as unverified instead of
  blocking the sale.
- The answer is parsed with zod and reduced to the code, a name, an address and
  a usable verdict; nothing else from the carrier reaches the caller.
- The route answers only in a workspace with an active parcel locker option
  offered without a discount code (a `not_found` error otherwise, with no
  carrier call; a code-only locker option does not open it), is same-origin only (no
  open CORS), returns `Cache-Control: no-store` and is limited per client
  address (`parcel-locker:ip`, 30 per minute) and per workspace
  (`parcel-locker:tenant`, 600 per minute). The per-address bucket keys a
  single address, also for IPv6. Known limit: a client holding an IPv6 /64 can
  rotate addresses and get a fresh per-address bucket each time; the
  per-workspace bucket and the public share below still cap it.
- Every call to the carrier, from the public route and from checkout session
  creation alike, first claims the platform-wide `parcel-locker:global` budget
  (1,200 per minute) in a wrapper around
  the adapter, so lookups from many addresses, workspaces and checkouts cannot
  add up at the carrier from the platform's one egress address. A lookup
  refused before the carrier would be asked (malformed code, no parcel locker
  option, a per-address or per-workspace limit) does not use the budget. When
  the budget is spent the lookup answers `unavailable` without asking the
  carrier, so checkout stores the code as unverified.
- The public route also claims a platform-wide `parcel-locker:public` share
  (600 per minute) right before the carrier
  call, after every local refusal, so anonymous lookups can use at most half of
  the global budget and checkout session creation always keeps the other half.
  When the share is spent the route answers `unavailable` without asking the
  carrier. Checkout never claims this share.
- These four figures hold on every deployment that asks the real carrier
  (`PAYMENT_PROVIDER=stripe`), whatever its `APP_ENV`, so a staging that runs
  Stripe test mode cannot send InPost more than production does. Only a
  deployment with the fake directory (`PAYMENT_PROVIDER=fake`) uses the
  development values (3,000 per address, 60,000 per workspace, 120,000 global,
  60,000 public), and none of them reaches the carrier.
- A claim on either budget that throws (a lock or statement timeout on the
  shared row) counts as a spent budget (`lookupBudgetSpentOnError` in
  `apps/server/src/parcel-locker-budget.ts`): the carrier is not asked, the
  error goes to the request span and the server log, and the lookup answers
  `unavailable`, so checkout stores the code as unverified instead of answering
  500. The claim itself has no time bound of its own; it waits as long as any
  other database statement. The per-address and per-workspace limits and the
  checkout write limits are not wrapped: a throw there still fails the request.

Checkout session creation asks the carrier through the same adapter, also
within the existing checkout write limits. See [the shop guide](shop.md#parcel-locker-lookup-at-the-carrier).

## VAT register lookup

Two routes fill invoice billing fields from the public VAT taxpayer register of
the Polish Ministry of Finance:

- `POST /api/public/checkout/billing-lookup` takes `{ "nip": "..." }` from an
  anonymous checkout buyer. The workspace comes from the standard tenant
  resolver (host or tenant header); an unknown workspace answers
  `tenant_not_found` (HTTP 404) before anything else. The body must be
  `application/json` and match a strict schema; the route is classified
  `public` in the request-origin policy, so it has no request-origin check, and
  it sends no open CORS headers.
- `POST /api/orders/:orderId/billing-details/lookup` is the staff variant for
  the billing correction dialog. It needs a session with `invoice:write` in the
  workspace, passes the standard session request-origin check, and looks up the
  NIP recorded on the order at payment; the request body is ignored. The order
  must be a paid business order with a NIP whose invoice records still allow a
  billing correction, checked before any budget is claimed.

Both answer with `Cache-Control: no-store`. What reaches the register:

- The adapter (`adapters/invoicing/vat-register.ts`) calls one fixed HTTPS
  origin, `https://wykazpodatnikowvat.mf.gov.pl`, with
  `GET /api/search/nip/<nip>?date=<YYYY-MM-DD>`. The request carries only the
  NIP and the current Warsaw date: no buyer, order, workspace or address data,
  and no credentials.
- The NIP is normalised (spaces and hyphens removed, at most 64 input
  characters) and must be ten digits with a valid checksum before any budget is
  claimed or any call is made; the adapter checks the digit and date shapes
  again before building the URL.
- Redirects are refused (`redirect: 'error'`, and a redirected response is
  discarded), the call times out after 5 seconds and is never retried.
- The body is read as a stream and dropped above 128 KiB (also when
  `Content-Length` announces more), must be valid UTF-8 JSON, and is parsed
  with zod into the subject's name and its working and residence addresses;
  every other field the register returns is dropped. The route answers only a
  company name, a street address, a postal code, a city and the country `PL`.
- A register status other than 200, a redirect, a timeout, an oversize or
  unparsable body, or a schema mismatch answers `integration_unavailable`; a
  register `429` answers `rate_limited`, carrying the register's
  `Retry-After` only when it is a whole number of seconds (one to five digits,
  from 1 to 86,400); an HTTP date or any other value is dropped. An empty
  subject answers `not_found`.
- Deployments in local development, in tests and with `PAYMENT_PROVIDER=fake`
  use a fake register that never leaves the process.

Every lookup claims PostgreSQL fixed-window buckets in `rate_limit_buckets`
before the register is asked. The figures are fixed in code and do not depend
on `APP_ENV` or any environment variable:

| Scope | Key | Limit | Window | Routes |
| --- | --- | --- | --- | --- |
| `billing-lookup:ip` | client address and minute start | 5 | the fixed UTC minute | public |
| `billing-lookup:ip:daily` | client address and Warsaw date | 10 | the Warsaw day | public |
| `vat-register:tenant:daily` | workspace id and Warsaw date | 30 | the Warsaw day | public and staff |
| `vat-register:public:daily` | `platform` and Warsaw date | 60 | the Warsaw day | public |
| `vat-register:daily` | `platform` and Warsaw date | 80 | the Warsaw day | public and staff |

- The public route claims in this order: per-address minute, per-address day,
  workspace, public share, total. The staff route claims the workspace bucket
  and then the total, so the public route can never use the last 20 of the
  deployment-wide 80; staff of a workspace whose own bucket is not spent can
  use them. Each key carries its own window (the minute start or the
  Warsaw date), so a delayed claim of the previous window never resets the
  current one.
- Claims are not refunded: a refusal by a later bucket, a failed register call
  or a `not_found` answer keeps every claim made before it. A claim that throws
  fails the request.
- The Warsaw date is read once before the daily claims; if Warsaw midnight
  passes while they run, the lookup answers `rate_limited` with
  `Retry-After: 1` instead of asking the register with the old date.
- Every `rate_limited` answer carries `Retry-After`: until the refusing
  bucket's window ends (the next minute or the next Warsaw midnight). For a
  register `429` it is the register's own delay when the register named a
  valid one (see above), and otherwise the whole seconds until the next Warsaw
  midnight, at least 1. The message does not name the bucket.

Known limits:

- Requests without a trusted client address (see the forwarding resolution
  above) share one `unattributed` per-address key.
- IPv6 clients are keyed by the full address, so a client holding a /64 can
  rotate addresses; the workspace, public-share and total buckets still cap it.
- The public share and the total are deployment-wide: anonymous lookups in one
  workspace can spend the public share of every workspace, within that
  workspace's own daily cap of 30.
- The workspace bucket of 30 is shared by anonymous checkout lookups and staff
  lookups of that workspace, and the public route claims it before the public
  share and the total. Anonymous traffic can therefore use all 30 lookups of a
  workspace and leave its staff without lookups until the next Warsaw
  midnight, and a checkout lookup that the public share or the total refuses
  afterwards still counts against the workspace bucket. Staff then type the
  billing details by hand: the lookup only fills form fields, and saving a
  billing correction or issuing an invoice does not depend on it.

## InPost ShipX credentials

Each workspace keeps two ShipX connections, `production` for live orders and
`sandbox` for test-mode orders, unless its `shipping_carrier` configuration
group inherits the connection from its organization (see
[Organization connection](shop.md#organization-connection)). Workspace
organization ids and API tokens are encrypted tenant secrets
(`shipx.production.organizationId`, `shipx.production.token`,
`shipx.sandbox.organizationId`, `shipx.sandbox.token`), written only through
the owner-only session route `POST /api/integrations/shipx/configure` (or the
owner-only generic tenant-secret route) and through the keyed
`POST /api/m2m/shop/integrations/shipx/configure` with a
[shop management key](#shop-management-keys) holding
`shop:integrations:write`. A shop management key may write them only through
the ShipX configure use-case, never through the generic tenant-secret write;
the keyed generic secret route refuses all four names, which stay off the
shop-key secret allow-list, and the configure route writes no other secret
name. Saving or clearing one connection never touches the other's rows.
Organization ShipX credentials are stored per environment under the same four
keys in `organization_secrets` (with strict numeric organization id and token
validation); legacy single-connection keys (`shipx.organizationId`,
`shipx.token`) are refused on organization secret writes and are ignored when a
workspace inherits.

All ShipX secrets are returned only as masked previews. They are not part of
tenant settings, the public offer or the public payment configuration. A single
SQL read (`readShipx`) loads the active `shipping_carrier` source, organization
status, sender and per-environment secrets together so a workspace never mixes
organization values with dormant workspace values. When the workspace uses its
own connection, legacy single-connection rows (`shipx.organizationId`,
`shipx.token`) keep serving only the connection that the workspace's stored
environment names, for each value that connection has no row of; a connection
row that cannot be decrypted never falls back to them, an order of the other
mode never reads them, and removing the credentials of that connection deletes
the legacy rows as well (see
[Upgrade from the single connection](shop.md#upgrade-from-the-single-connection)).
When `shipping_carrier` is switched to `organization`, the workspace reads only
the organization's sender and the organization secret pair for the order's
mode, failing closed without falling back to dormant workspace rows whenever
the organization is suspended, the workspace is no longer linked, the
organization sender is missing, or the organization has no usable credentials
for that mode. Workspace settings reads retain `source: "organization"` but
return no sender, credential previews or configured connections while the
organization is not active. The narrow sender read follows the same rule.

Switching `shipping_carrier` to `organization` is restricted to organization
owners with a verified e-mail address
(`organization:config-source:write`, `POST /api/organizations/:organizationId/workspaces/:tenantId/sources`)
and restoring `workspace` to direct workspace owners with a verified e-mail
address (`tenant:config-source:write`, `POST /api/tenant/config-sources`). Both run under the organization-then-workspace
row lock and audit both sides; switching to `organization` decrypts the
organization's ShipX secrets inside the switch transaction solely to verify
that the organization's configured environment is ready before activating
inheritance. Webhook setup and receipt also resolve the selected connection's
credentials to check its organization binding. For order operations the server
uses only the connection of the order's mode: a test-mode order never resolves
the production credentials or the production URL, and a live order never
resolves the sandbox ones. The readiness check on
the order page inspects the effective `readShipx` snapshot (key presence,
organization status and sender) without decrypting credentials. While a workspace inherits `shipping_carrier`, `configureShipx` and
`saveShipxSender` re-check the source under the workspace row lock and refuse
credential or sender writes and clears with `409 config_inherited`, while still
permitting workspace-local sending-method updates. The generic workspace secret
routes and an approved `shipx.set-sender` proposal still write or delete only
the workspace's own retained values, which stay unused until the workspace
switches back; deleting an organization ShipX secret or clearing the
organization sender while any workspace inherits is refused with `409 conflict`
under the organization row lock.

Each `order_shipments` row keeps a plain copy of the organization id it was created
with (an identifier that also appears in every ShipX URL), so later calls for
that shipment can refuse to run against another organization or another
connection than the order's mode; the shipment
view returned to staff omits it, and the token is never copied. Error envelopes carry
only the ShipX error key, a description cut to 300 characters with control
characters removed and the field keys of the validation details, never the raw
body or the token. The adapter refuses redirects, so the bearer token is only
sent to the configured ShipX host.

Among staff order routes, only POST routes call ShipX or write shipment state:
creating the shipment (`POST /api/orders/<orderId>/shipx`), refreshing a stored
shipment before or after purchase (`POST /api/orders/<orderId>/shipx/refresh`), fetching the label
(`POST /api/orders/<orderId>/shipx/label`) and discarding an unconfirmed attempt
(`POST /api/orders/<orderId>/shipx/discard`). Each requires `order:write`, records
an `order_shipment_events` row with the staff user for each lifecycle change,
and is classified `session` in `apps/server/src/request-origin-policy.ts`, so a
cookie-authenticated request from a foreign origin is refused before the handler
runs. `GET /api/orders/<orderId>/shipx` (`order:read`) is read-only: it returns
the readiness, the stored shipment, `sendingMethod` and, for an unconfirmed
InPost attempt that can be recreated, the optional `sendingMethodAfterDiscard`. It does not call ShipX, decrypt
credentials or write anything, so a cross-site GET, which the origin guard
does not inspect, cannot cause a carrier call or an event.

The same four calls exist for shop management keys under
`/api/m2m/shop/orders/<orderId>/shipx` (`POST` to create, `/refresh`, `/label`
and `/discard`) and require `shop:fulfilment:write`, which grants only
`order:write`. They are classified `api-key` in
`apps/server/src/request-origin-policy.ts`, refuse any request that carries a
cookie or an `Authorization` header, run the same use-cases with the same lease
rules, and act as the key's issuer: each shipment lifecycle change records
an `order_shipment_events` row with the issuing owner as the staff user, and
the key history records the key id, the route and the order id of every call
that passed the key checks, before the use-case runs, so a call the use-case
then refuses (a lease conflict, a missing configuration, an order of another
workspace) keeps its history row. A call refused by the key checks writes no
history row, and when the row cannot be written the call answers `503` with
`Retry-After` without calling ShipX or changing the order. `POST` to create
buys the shipment at InPost, charged to the workspace's carrier account, so
a key with `shop:fulfilment:write` can spend carrier money (owner decision
2026-11-14).
`GET /api/m2m/shop/orders/<orderId>/shipx` (`shop:orders:read`) is read-only
like its session twin.

Labels are proxied: `POST /api/orders/<orderId>/shipx/label` returns the PDF with
`Content-Disposition: attachment` and `Cache-Control: private, no-store`, so no
ShipX origin is added to any content security policy and the browser never
contacts ShipX. Deployments with `PAYMENT_PROVIDER=fake` use the in-process
fake client for every order and never call InPost; with `PAYMENT_PROVIDER=stripe`
the real client serves every order, against the sandbox for test-mode orders and
against production for paid orders, and a missing connection refuses the
order. See [Which ShipX client answers](shop.md#which-shipx-client-answers).

## ShipX tracking webhook

`POST /api/webhooks/shipx/:capability` accepts a nested ShipX notification.
The receiver reads at most 64 KiB of UTF-8 JSON, then applies IP and workspace
rate limits and checks the capability against the active connection before
parsing the payload. The stored hash binds the URL to one workspace, ShipX
environment and organization. Manager Paczek verifies the same URL with a
rate-limited `GET`. A valid probe returns an empty `200` without recording an
event or scheduling a refresh.

Direct ShipX notifications use the capability without a signature. Only set a
signing secret for a [custom signing relay](shop.md#tracking-webhooks-and-history).
Every `POST` for that environment must then include a fresh timestamp and an
HMAC-SHA256 signature over `${timestamp}.${body}`. Missing, stale or invalid
signatures are rejected, as are signature headers when no secret is configured.

Treat the URL as a bearer credential. Redact the capability path in proxy and
hosting access logs. The public receiver never returns it. Reading or rotating
it requires a verified owner browser session, a session cookie and the canonical
workspace origin; admins and API keys cannot read it.

A matched notification appears in the append-only history and schedules a
ShipX REST refresh. Only the authoritative observation can trigger automatic
dispatch. The fulfilment event names `shipment-tracking` as the actor even
when staff or a shop management key initiated the refresh. Scheduling and
observation timestamps alone do not create shipment lifecycle events.
Polling covers missed notifications. The history key includes tenant,
environment, provider and provider event id, so an event cannot suppress one
in another tenant or environment. The provider event key is internal: it can
contain a ShipX organization id or Furgonetka company id. Staff history and
CLI JSON expose the local event id and shipment reference instead. Only the
carrier event name is included from the stored details. Both workspace and
organization signing secrets are specific to sandbox or production.

## Organization Furgonetka inheritance

Workspaces can inherit Furgonetka from their organization through the
`shipping_furgonetka` configuration group, independent of `shipping_carrier`
(InPost ShipX). Organization credentials (`furgonetka.<slot>.clientId`,
`furgonetka.<slot>.clientSecret`) are dedicated-flow organization secrets stored
only through `POST /api/organizations/:organizationId/furgonetka/configure`;
the generic organization secret setter refuses them, and
`createEffectiveTenantSecretResolver` refuses inherited `furgonetka.*` lookups
so workspace code never reads or falls back to dormant workspace secrets.

- **Browser and origin enforcement:** Organization OAuth start, callback,
  disconnect, and webhook routes require an active organization owner with a
  verified e-mail address in a cookie-authenticated session (no `Authorization`
  or `x-api-key` headers, no impersonation), matching the canonical
  `APP_BASE_URL` host and (on POST) origin. All organization Furgonetka paths
  set `Cache-Control: private, no-store`, and OAuth start/callback set
  `Referrer-Policy: no-referrer`.
- **Single-flight token refresh and lock ordering:** All inheriting workspaces
  serialize OAuth refresh through the single `organization_furgonetka_slots`
  row (`SELECT ... FOR UPDATE`, atomic `refresh_version` increment, 30 s lease,
  fail-closed lease expiry to `reconnect_required`, and up to 8 wait retries x
  250 ms). Every transaction touching both `organizations` and `tenants` or
  `organization_furgonetka_slots` locks `organizations` (`FOR NO KEY UPDATE`)
  before `tenants` (`FOR NO KEY UPDATE`) to prevent deadlocks.
- **Workspace write locks and shared-account mutations:** While inherited,
  workspace `configure` (Studio and shop management key) with `app` or
  `defaults`, plus workspace `oauth/start`, `oauth/callback`, `disconnect`, and
  `webhook` GET/POST, are refused under the workspace row lock with `409` and
  `details.reason: "config_inherited"`. Workspace checkout map keys remain
  workspace-local and stamped with the organization `companyId`. Operations
  that mutate the shared organization Furgonetka account
  (`POST /api/integrations/furgonetka/map-client` and
  `POST /api/orders/:orderId/furgonetka/regulations/accept`) additionally
  require `organization:config-source:write` through `authorizeOrganization`.
- **Organization destructive guards and webhook isolation:** Deleting
  `furgonetka.*` organization secrets, disconnecting an organization slot,
  clearing defaults, replacing app credentials on a connected slot, or
  replacing the linked company are refused with `409 config_inherited` while
  any workspace inherits `shipping_furgonetka`. Organization tracking webhooks
  use a domain-separated `org-tracking-webhook-v1` capability fingerprint,
  dormant workspace webhooks stop resolving immediately on switch, package-ID
  lookups fail closed on cross-workspace conflicts
  (`[organization-furgonetka-webhook] package-owner-conflict`), and suspended
  organizations fail closed across settings, checkout, fulfilment, and queued
  tracking refreshes.

## Organization storage inheritance

A workspace can take its object storage from its organization as the `storage`
configuration group ([Organization storage](storage.md#organization-storage)).
The organization connection is one encrypted `s3.configuration` organization
secret holding the provider, endpoint, region, bucket, access keys and an
optional root prefix. It is written only by
`POST /api/organizations/:organizationId/storage/configure` after a live probe;
the generic organization secret setter refuses the key. Reads return the
location and never the access key id or the secret access key.

- **Isolation between workspaces:** the effective secret resolver builds the
  configuration of an inheriting workspace from the organization secret, the
  workspace's subfolder and its id, and adds the key prefix
  `[<root prefix>/][<subfolder>/]workspaces/<workspace id>`. The domain schema
  rejects a root prefix or subfolder that is not a short list of plain
  segments or that contains `..` or the reserved `workspaces` segment, and a
  database check repeats it for the stored subfolder; the workspace id is
  taken from the request's workspace and never from input. Two workspaces
  therefore never share a prefix, also without a subfolder or with the same
  one. The storage adapter applies the prefix in one place to every signed
  object address, copy source and listing, strips it from listed keys, refuses
  a listing answer with a key outside the prefix and refuses to scope a key
  with a `.` or `..` segment. Use cases keep working with workspace-relative
  keys and their existing workspace checks.
- **No fallback and no credential exposure:** while the source is
  `organization`, the resolver never reads the workspace's saved connection:
  a missing, unreadable or invalid organization connection answers as storage
  not configured. `s3.accessKeyId` and `s3.secretAccessKey` stay
  workspace-only keys, so no workspace lookup returns the organization's
  access keys on their own; legacy lesson PDF addresses are signed only with
  the workspace's saved keys. Workspace storage configuration (Studio and
  shop management key) is refused with `409` and
  `details.reason: "config_inherited"` while inherited.
- **Who switches:** an active organization's owner switches a linked workspace
  in either direction and sets the subfolder
  (`organization:config-source:write`; a workspace of another organization
  answers `404` before any storage request). A direct workspace owner can
  only return the workspace to its own storage. Both writes re-check the
  link, the ownership and the source the caller saw under the organization
  and workspace row locks, in that order, and record `config_source.changed`
  in both audit logs.
- **Stored objects:** a switch moves no objects. It is refused while the
  storage in force lists an object under the workspace's prefixes, or cannot be
  listed, unless the caller confirms the objects were copied. A change of the
  organization's provider, endpoint, bucket or root prefix is refused the same
  way while a workspace inherits. Deleting the organization connection is
  refused while a workspace inherits.
- **Switch fence:** the stored-object check runs inside the switch
  transaction under an exclusive per-workspace advisory lock
  (`storage-source-switch:<workspace id>`). Every storage resolution of that
  workspace first takes the same lock shared, without waiting, in a short
  transaction and reads the source in a later statement; when the lock is not
  free it answers `503 integration_unavailable`. Between the check and the
  commit no object address is therefore resolved for the storage being left,
  and a resolution after the commit reads the new source. A transaction that
  resolved the storage (the change-proposal transaction) holds the shared lock
  to its end; the switch waits for it up to five seconds and otherwise answers
  `503` without writing. Limits: the lock covers resolution, not the provider.
  An upload address signed before the switch stays usable until it expires;
  an object sent to it later is an unrecorded upload candidate in the storage
  that was left, because its completion is answered from the new storage. A
  request that resolved the storage immediately before the lock closed can
  still finish a write there. The objects-copied confirmation skips the check
  and relies on the caller having paused uploads for the copy.
- **Shared credential:** every inheriting workspace is served with one access
  key pair. The key prefix is enforced by the platform, not by the storage
  provider, so the pair must be limited to the bucket (and, where the provider
  allows, to the root prefix). Presigned upload and download addresses carry
  the bucket and full key of one object and no credential.
- **Suspension:** a suspended organization cannot change its connection or
  switch a workspace to it; inheriting workspaces keep reading and writing.

## Meta conversions credentials

The Meta Conversions API access token is the tenant secret
`analyticsMetaCapiAccessToken`, not a tenant setting. It is encrypted at rest
with AES-256-GCM under `SECRETS_MASTER_KEY` and written or removed only through
the owner-only tenant-secret routes (`POST /api/tenant-secrets`,
`DELETE /api/tenant-secrets/:key`). A shop management key never writes or
removes it: the token is not on the shop management key allow-list, so the
keyed `POST /api/m2m/shop/integrations/secrets` and
`DELETE /api/m2m/shop/integrations/secrets/:key` refuse it and no other keyed
route writes it. Reads return only the key, the update time
and the literal `configured`, never a token fragment. The server decrypts it
when the checkout status decides whether to offer the consent prompt, when a
new consent decision is recorded and when a dispatch builds a request. It is sent only to
`https://graph.facebook.com/<version>/<pixel id>/events`, in the `Authorization`
header and never in the URL; the request refuses redirects and times out after
5 seconds.

Capturing a decision makes no Meta request. The dispatch tick calls Meta only
for an order whose buyer granted consent for that order and has not withdrawn
it. Before every attempt it rechecks that the workspace still has the feature
enabled with a pixel id and a stored token; that the order is a live-mode
Stripe order from a `cs_live_` checkout session with status paid, partially
refunded or refunded and a paid time in the past and less than seven days ago;
and that the buyer's member record exists, has not been erased and has an
email address. The request carries one `Purchase` event with the order id, the
paid time, the workspace's offer or checkout URL without a query string, the
SHA-256 of the trimmed, lower-case buyer email and, when available, the IP
address, user agent and `_fbp` value captured with the consent request, an
`fbc` value built from the stored `fbclid`, the SHA-256 of the customer country
captured from Stripe, and the order's amount, currency and product ids; the
workspace's test event code is added when configured. The
[field table](integrations/meta-capi.md#delivery-and-fields) lists the sources.

Meta's response body is never stored. A receipt keeps the status, the field
names sent, Meta's trace id only when it is at most 100 letters, digits, `_` or
`-` and does not contain the access token, and a fixed error label
(`http_<status>`, `invalid_response`, `network_or_timeout`, `invalid_pixel_id`
or `invalid_tenant`); dispatch failures log a fixed message without request or
response data. Consent, retention and
retry rules are described in [Meta Conversions API](integrations/meta-capi.md).

## Purchase smoke machine purpose

The exclusive `purchase-smoke` purpose belongs only to `tenant-acme`. Verified
owners issue and revoke it through the existing shop key flow, with no ordinary
scopes and no propose mode; it holds only the closed `purchase-smoke:run`
capability, which no session, role or other key holds. The maximum lifetime
remains 30 days. Authentication
rechecks the issuer's verified owner grant, expiry and revocation; machine keys
never become human sessions. The machine registrar denies every route except
`POST /api/m2m/shop/purchase-smoke/checkouts` and
`GET /api/m2m/shop/purchase-smoke/checkouts/:reference/result` for this purpose.
Ordinary shop keys cannot call either route.

Worst case for the platform key alone: create up to 40 fixed-fixture test
checkouts per UTC day, including pending checkouts, and read only the results
bound to that key. It cannot select buyers, amounts, products, prices, workspaces
or modes, configure integrations, read generic orders, request platform refunds
or create carrier shipments. The workspace's own test slot must be configured;
organization-inherited test payments are refused, and the live slot must be
empty. Checkout creation and cleanup use the exact local credential checked
inside the checkout transaction, without a second provider credential lookup.
The fixed buyer is the existing synthetic smoke member; provider events
with a different buyer are rejected. Test purchases do not reserve live stock
or grant live access. Applied-event evidence commits with order reconciliation;
a valid signature or merely claimed event is not an application receipt.

The provider credential is a separate security boundary: it must belong to a
sandbox/account used exclusively for the fixture workspace. Provider test keys
are not workspace-scoped by platform metadata. Give the runner only the provider
permissions needed to complete/read test payments and issue/read test refunds,
not the server's webhook-configuration credential. Refund checks cover inbound
provider reconciliation, not the staff refund workflow.

Storage is additive and rollback-safe. The purpose and its absolute expiry have
new columns; ordinary key rows keep their original representation. A purpose
row stores a legacy-compatible scope marker and a permanently expired legacy
expiry. The current adapter exposes an empty scope list and the actual purpose
expiry. The previous release lists the row without a parse failure but never
authenticates the key: the stored hash is domain-separated and the stored
legacy expiry is already in the past. The purpose grants no staff capabilities.
Reseeds preserve purpose keys and their original
expiry, revocation, audit, quotas and bindings transactionally; they never
restore a purged key or clear revocation. Rolling back leaves the additive
schema in place and leaves these keys inert.
