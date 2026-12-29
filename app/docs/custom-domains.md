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
| `GET /api/tenant/surfaces` | Owner and administrators: each role's host, each surface's origin and, while the Studio override is unreachable, its address as `unreachableStudioOrigin`. |
| `POST /api/tenant/surfaces` `{ role, domain }` | Owner: assign a verified custom domain of the workspace to one role. |
| `POST /api/tenant/surfaces/clear` `{ role }` | Owner: clear one role. |

The CLI calls these routes with the signed-in session of the selected
workspace: `tenant surfaces show`, `tenant surfaces set <role> <domain>` and
`tenant surfaces clear <role>`; see [Surface assignments](cli.md#surface-assignments)
in the CLI guide.

### Surfaces card

Studio shows the same assignments in **Settings → Addresses → Surfaces**
(`/panel/settings#surfaces`), below the custom domains. Each role has a
selector whose first entry inherits: the workspace address for `main`, the
main address for the four surfaces. Domains that are not verified, and a
domain that a surface of the other host class already uses, are listed but
cannot be chosen.

Before saving, the card shows the resolved address of every surface today and
after the save, and a **What will happen** list for the pending choice:

- the new Studio address, when the address in the browser stops serving
  Studio; after the save the browser opens Studio settings there;
- signing in again and registering passkeys again when Studio or the Member
  area moves, and that Google sign-in is unavailable when either lands on a
  custom domain;
- the new Furgonetka OAuth redirect address when Studio moves while a slot of
  the workspace's own connection is connected (a connection taken from the
  organization keeps its redirect address on the platform base address, which
  surfaces do not move), and that the pickup-point map turns off until
  it is registered for the new Checkout address when Checkout moves while a
  map is configured.

Saving sends the changed roles one by one and stops at the first refusal.
Steps saved before a refusal stay saved: the card shows them as today's
addresses, shows the refusal and keeps the pending choice, so saving again
sends only the remaining steps. When an earlier step already moved Studio
away from the address in the browser, the card links the new Studio address,
and once saving again finishes the change, the browser opens Studio settings
at the final Studio address, unless the address in the browser serves Studio
again.

The server answers the surface routes, like every account route, only on an
address that serves Studio or the Member area. The card therefore orders the
steps so that the address in the browser keeps serving one of them until the
last step, clearing first where that works. It considers only orders made of
clears and the chosen values. When no such order does, for example when the
change gives both public surfaces to the address Studio is open on, the card
does not start the save. It says why, links an address that can save the whole
change when one serves Studio today, and suggests saving one change at a time,
setting a part to inherit before giving it its new address.
Staff without `tenant:settings:write` see the assignments and the resolved
addresses read-only. The card does not check that a new Studio address
answers before moving there. If it does not, the owner can come back through
the platform subdomain; see
[Recover Studio when its address breaks](#recover-studio-when-its-address-breaks).

Every change appends one event per changed role in the same transaction.
An unknown, foreign, pending or platform host is refused with the same
validation error. Giving the Storefront a new or different domain is refused
with its own validation error while the workspace's
[storefront mode](settings.md#storefront) is `external`; keeping the domain it
already has, clearing the Storefront and changing every other role stay
possible.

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

### Recover Studio when its address breaks

A `studio` override can stop answering after it was verified, for example when
its DNS record is removed or its edge no longer forwards requests here. Without
recovery the owner would be locked out, because every other host redirects
`/panel` there or, when it serves neither Studio nor the Member area, answers
`404`.

**In DNS mode** the scheduled check (`/api/internal/domain-check`, every 15
minutes) also checks the host that holds the `studio` override of each workspace. It
resolves the host and sends the same signed HTTP challenge on
port 80 as the first verification, without reading the `TXT` record. The latest
result, reached or not, and its time are stored with the assignment. The check
never changes the domain's verified state, the assignments or their events.
Moving `studio` to another domain, or clearing it, discards the result. A
result that arrives from a check started before that is discarded too, even if
the same domain has been assigned again since; the new assignment waits for its
own check.

- Only a verified domain attached in DNS mode is checked, and only the `studio`
  override: a Studio that inherits `main` is not checked, and neither is a
  domain verified in manual or Vercel mode before DNS mode was enabled.
- Any unsuccessful challenge is a failure: no address, an unsafe address, a
  refused connection, a redirect or a foreign answer. One failure starts
  recovery and one success ends it. A challenge that the check itself cut off at
  its time limit stores nothing.
- One run checks up to 50 hosts in parallel for at most 8 seconds, the least
  recently checked first. With more hosts than that they take turns: a stable
  set of `N` hosts normally needs `ceil(N / 50)` runs for one check each, as long
  as every selected check stores its result. A check that was cut off keeps its
  place at the front, and a new assignment joins there, so either can make other
  hosts wait for more runs. The route's answer counts the stored results as
  `studioOverrides: { checked, unreachable }`.
- The challenge proves plain HTTP on port 80 only. A host with a broken
  certificate that still answers it counts as reached; use the operator path
  below.

While the latest result is a failure, the platform subdomain serves Studio
itself instead of redirecting `/panel`, or instead of answering `404` when the
Member area has its own domain too, and the surface map of that host lists
`studio`. The owner opens `/panel` there and signs in; a passkey registered on
the custom domain does not work there, so use a password, a magic link or a
passkey of the platform address. Studio shows a banner that names the failing
address, and the owner's banner links the Surfaces card, where `studio` can be
cleared or given another domain. Every other host answers `/panel` as before the
failure, and links to Studio in e-mails keep pointing to the failing address. In
single-workspace mode the configured application address takes the place of the
platform subdomain.

When the Member area has its own domain too, the platform subdomain normally
redirects `/login` there. During the failure it serves `/login` itself, and a
sign-in link requested on it points to it. That session does not reach the
Member area's domain: a member who signs in on the platform subdomain has to
sign in again on the domain of the Member area.

A failure shows after the next check of that host that stores a result, plus up
to 60 seconds in server processes other than the one that ran it, whose cached
assignments expire by then. That check normally comes in the next scheduled run
while the deployment has at most 50 hosts to check, and within `ceil(N / 50)`
runs with `N` of them. Checks that were cut off and assignment changes can
lengthen the wait, so there is no fixed upper limit. A recovered address takes
the same time. The web app
reads the surface map when it starts and shared caches keep it for up to 30
seconds, so reload an open tab to see the change.

**In manual and Vercel modes**, which have no such challenge, the check does not
run, and the platform subdomain keeps redirecting to a broken Studio address, or
answering `404` when the Member area has its own domain too. An
operator recovers it with a CLI session of the workspace owner on the platform
address, because clearing a role needs the owner's `tenant:settings:write`:

```bash
pnpm --silent run cli --tenant <slug> tenant surfaces show
pnpm --silent run cli --tenant <slug> tenant surfaces clear studio
```

Studio then resolves to the `main` domain, or to the platform subdomain without
one. If `main` is broken as well, clear it too with
`tenant surfaces clear main`. The change shows within 60 seconds. Assign the
address again with `tenant surfaces set studio <domain>` once it answers. The
same commands work in DNS mode when waiting for the check is not an option.

A deployment that leaves DNS mode keeps the last stored result, because nothing
checks the host any more. If that result was a failure, clear the `studio`
override, or clear it and set it again, to end the recovery.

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
    },
    "storefront": { "mode": "builtin", "externalOrigin": null }
  }
}
```

`storefront` holds the workspace's [storefront setting](settings.md#storefront):
its mode, and the address of the external storefront or `null`. The field is
present only while the deployment sets `BUILTIN_STOREFRONT=enabled`. The address
is left out (`null`) under the rule the checkout return origins follow: when it
is not `https`, or while another workspace has registered its host.

A host with a surface override serves its assigned surfaces; the main domain,
an alias and the platform subdomain serve every surface without an override.
While [the Studio override is unreachable](#recover-studio-when-its-address-breaks),
the platform subdomain lists `studio` as well, which tells the web app to keep
sign-in and `/panel` on that host. Its `origins` stay as they are while Studio is
reachable: when Studio and the Member area each have their own domain, they leave
the Studio address out during the failure too. The answer has no field for the
failing address; Studio's banner and the Surfaces card read it from the surface
assignments.
Once each of the four surfaces has its own domain, those hosts serve no surface
and the answer lists none (`"surfaces": []`).
A request resolved through the tenant header or in single-tenant mode is
answered as the platform address. Origins follow the resolution order override,
main domain, platform address. When a host the surface state knows serves no
account surface apart from a Studio recovery, the answer leaves out the Studio
origin, so a public shop address never names the Studio address. A host that resolves to the workspace
but is not yet in the cached surface state, such as a domain verified or
assigned in another process, is answered as a host serving every surface,
Studio origin included, as the document guard serves the page there. That lasts
until the workspace's cache entry expires after at most 60 seconds, and the
answer's own 30-second shared-cache lifetime can keep it for up to 90 seconds
in all. The answer never contains domain ids, verification state, pending
domains or another workspace's data. An unknown host gets the same uncached
`tenant_not_found` envelope as other public routes.

The answer is cacheable for 30 seconds (`Cache-Control: public, max-age=30`,
`Vary: Host, x-tenant`). A browser may keep the catalogue and the product page of the
storefront equally long, but a shared cache must not store them. Those pages are built
on the same resolver, whose in-process cache keeps a workspace's assignments for up to
60 seconds. Read it from the command line with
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
HTTPS issuance and later reachability are separate; only the host of a `studio`
override is [checked again](#recover-studio-when-its-address-breaks). Studio keeps the records
it showed when the domain was added, even if the configured target changes.
Verification persists until removal; DNS drift neither expires nor automatically
unverifies the domain. Removal deletes the attachment, not cached certificates.
Certificate admission keeps positive answers and verified-name snapshots for up
to 60 seconds per server process. A removed or unverified domain can therefore
still be allowed to obtain a new TLS certificate for up to 60 seconds after the
change, even though its attachment is gone or no longer verified. A newer
snapshot that omits it can end that window earlier. Removal does not revoke a
certificate already issued, including one issued during that window. See the
[certificate-admission limits](kubernetes.md#known-limits).
Already verified manual and Vercel domains stay verified when DNS mode is enabled;
remove and re-add any pending legacy domain you want to check in DNS mode.

## Pending reservations expire

An unproved custom-domain attachment is reserved for 14 days from its stored
`createdAt`, including in manual mode. Settings → Addresses and `domain show`
show the deadline. DNS TXT ownership, a completed Vercel ownership challenge, or
a Vercel check that reports both verified ownership and configured DNS ends
expiry permanently. A Vercel add-time `verified: true` alone is not ownership
proof and does not stop expiry. An active domain, prior activation timestamp or
stored ownership evidence remains protected after later routing or DNS failure.

For older rows whose `provider_verified` flag is true but no ownership timestamp
exists, the platform cannot tell whether the older release established control
or merely accepted an add-time provider claim. It conservatively preserves this
legacy evidence, dating it with the previous check time or creation time, before
a new check clears the flag. This can preserve an unproved legacy reservation;
it never expires a working domain on that ambiguous evidence alone.

At the deadline another workspace can request the name without waiting for the
scheduler. Before expiry, a DNS-mode row is checked again for its attachment's TXT
proof, and a Vercel-mode row for ownership and routing, when that provider is
selected. A successful proof protects the row; an unavailable check defers expiry
rather than assuming no ownership. Manual mode has no automatic proof. The old
workspace and domain row locks then serialize deletion with proof writes.
Deletion, assignment cleanup, its events, the old workspace's `domain_removed`
event with `detail = 'pending_expired'`, and replacement insertion commit together.
A losing verification cannot update the replacement attachment.

The scheduled check removes at most 25 reservations per run, including manual
mode, within an eight-second cleanup budget and a shared four-second deadline
for each cleanup observation and provider retirement. Deferred provider failures
returned as `Result` errors update `lastCheckedAt` when that write succeeds;
unobserved rows run first, followed by the least recently observed, so unavailable
names rotate through the bounded batch. Live pending
checks retain their separate twenty-second budget. Expired rows are excluded
before ranking live pending checks; crossing a deadline during a live check
causes no extra deletion. Each locked expiry decision uses one timestamp for
its final proof check, recorded ownership evidence and deletion eligibility.
A successful proof ends that expiry path without requesting deletion locks.
Expected provider failures are counted without stopping the remaining names.
A database, lock or programming rejection stops the entire expiry/live-check run
and reaches the shared server error boundary as a failed job, not a successful
summary. The use-case writes no additional failure stamp and does not reschedule
the affected row. If it failed before writing a stamp, that row retains its old
queue priority and can be selected first again. Earlier committed rows remain
committed; the remaining names wait for a later run. An owner check can also
expire its requested row. Until cleanup, an overdue row may remain listed; a new
add can reclaim it subject to the final ownership check above. Addresses shows
up to six names only while expiry is their latest lifecycle event in this
workspace, with re-add instructions. Re-adding an expired entry of this workspace
is possible with all six slots occupied. Six expired entries still prevent adding
a different hostname until cleanup frees a slot; the renewal allowance applies
only to the same expired hostname. A new DNS attachment has a fresh id,
token and checklist. Refusals reveal neither another workspace nor its deadline.
An expected final-observation failure on another workspace's reservation retains
the ordinary held-name conflict rather than exposing the provider failure.

This policy bounds one attachment, not reservations across its manual removal
and re-addition by the same workspace. A new attachment starts a new period.
Enforcing one continuing lease across removals needs a durable reservation
identity: the existing audit entries are not a transactional lease ledger,
particularly for older writers. Such a migration is a separate follow-up, not
part of this repair.

Pending domains cannot route requests, become sign-in origins, admit certificates
or be assigned to surfaces. Expiry clears stale assignments and invalidates the
committing process's surface cache; other processes retain the 60-second limit.
Storage CORS and certificate caches never admit a pending reservation.
Independent sign-in clients retain their separate host proof.

Attachment add, reclamation and manual detach use one transaction-scoped host
lock. It uses a dedicated connection outside the application pool, with at most
two such sessions per pool; callers waiting for that capacity hold no connection.
Rate-limit claims run before the host operation and response routing reads after
it commits. A detach re-reads the attachment id and workspace under that lock
before calling the provider, so it cannot detach a replacement.
Standalone Vercel expiry retires its attachment after staging the eligible row's
deletion under workspace and domain locks. If retirement fails, database deletion,
assignment changes and audit events roll back; a separate attempt stamp allows
retry. A crash or commit failure after successful external retirement cannot undo
that external action, but leaves the unproved reservation available for retry.
Inline reclamation instead reuses the attachment without detaching it.
Reuse is disabled by default:
only an add directly reclaiming a still-recorded expired Vercel reservation
explicitly enables it. A fresh add or a reservation recorded with another provider
retains the original conflict without reading the existing project attachment.
On the documented HTTP 409 from
[Add a domain to a project](https://vercel.com/docs/rest-api/projects/add-a-domain-to-a-project),
an explicitly authorized reuse uses
[Get a project domain](https://vercel.com/docs/rest-api/projects/get-a-project-domain)
with the same token, project and team. Reuse requires HTTP success, an exact
hostname and `projectId`, the requested `gitBranch` (including no branch), and
a boolean `verified` in that read. Malformed ownership responses defer expiry;
they are not evidence of an absent proof. A documented project-domain HTTP 404
during an ownership observation carries no proof only after a successful project
read confirms the exact configured project remains visible with the same token
and team. A missing or mismatched project defers expiry. This absence check does
not authorize reuse. Compensation after a failed insert
can remove only an attachment reported as created by that add, never one reused.
A missing,
foreign, mismatched or malformed read retains the original conflict; other
HTTP errors never enter reuse. The reference documents HTTP status codes but
no stable conflict-body code schema, so the adapter does not infer ownership
from error text or an undocumented string code. Reuse still creates a pending
workspace row, not an active route, and does not itself establish new proof.

No schema or index changes are needed. Legacy inserts keep the unique hostname
invariant. Partial proof events are append-only and keyed by attachment id;
new patches preserve existing proof atomically before a negative observation.
An older server that already cleared a proof without retaining a timestamp or
event left nothing recoverable; no deployment can reconstruct that evidence.
Before upgrading, pause domain-check workers and prevent domain add/check/remove
requests reaching older processes. Drain all older domain writers before
resuming the scheduler and workspace domain operations on the new version.
Older writers do not take the new host lock, so do not mix their attachment
mutations with new reclamation. Rollback stops expiry on the rolled-back server;
it does not restore deleted reservations. Older clients ignore optional routing
fields `heldUntil` and `expiredCustomDomains`; newer clients accept their absence.

## Vercel mode

1. The owner types a domain and presses **Add domain**. The platform
   normalises it (lowercase, no scheme, no port, no trailing dot), refuses
   addresses under the platform's own base domain, refuses international
   domains that are not in punycode (`xn--…`) form, and refuses a domain that
   any workspace already holds.
2. The platform asks its domain provider to attach the host and stores the row
   as *pending* together with the DNS records the provider asks for. A new row
   is never stored as verified, even when the provider already holds the name:
   only a check that also sees DNS pointing at the deployment flips it.
3. The Studio shows the routing record (`CNAME` or, for a two-label apex, the
   configured `A` record) and — when the provider needs proof of ownership,
   typically because the domain is registered with another account there — a `TXT`
   record on `_vercel.<domain>`. Every record stays in the checklist with its
   type, copyable name and value, and a **Pending** or **Verified ✓** status.
   Ownership records become verified after a check confirms ownership and no longer
   requires that record. Routing records become verified when the domain is active.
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

An ownership record can show **Verified** while a domain is still pending.
In DNS mode, this means the last proof attempt found the expected TXT value,
but the HTTP proof still needs to pass. In Vercel mode it means a check confirmed ownership and the provider no longer
requests that record. Routing records are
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
serve every surface that has no override host. The platform subdomain also
serves Studio while
[the Studio override is unreachable](#recover-studio-when-its-address-breaks).
A workspace without assignments
serves every surface on each of its hosts, so its current web and server
document routes keep their previous answers, with three exceptions: `/shop`,
`/p/*`, `/cart` and `/brand.css` answer as the built-in storefront rows below
say (`404` while it is off); a path that still holds a `..`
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
| `/checkout/*` on a host without Checkout | `302` to the same path and query on the Checkout origin |
| `/offer/<slug>` on a host without Checkout | `302` to the same path and query on the Checkout origin while the built-in storefront is off; while it is on, `302` to the Storefront origin, and a Storefront host without Checkout answers the [sales-link page](shop.md#sales-link-page), or `302` to the same path and query on the Checkout origin with `status=success` or `status=cancelled` |
| `/shop`, `/p/*`, `/cart` or `/brand.css` while the built-in storefront is off | `404` on every host |
| `/shop`, `/p/*`, `/cart` or `/brand.css` on a host without the Storefront while it is on | `302` to the same path and query on the Storefront origin |
| `/shop` on a Storefront host while it is on | the catalogue page when the host also serves the Member area, otherwise `302` to `/` with the query |
| `/shop/images/*` on a Storefront host while it is on | a [stored image](shop.md#stored-images) the storefront pages show, or the storefront not-found page, `404` |
| `/p/<slug>` on a Storefront host while it is on | the [product page](shop.md#product-page), `302` to the hosted checkout on the Checkout origin for "Buy now", or the storefront not-found page, `404`, for an unknown product |
| `/cart` on a Storefront host while it is on | the [cart](shop.md#cart), `200`; with a `host` parameter that names another host serving this workspace's Storefront, `302` to `/cart` on that host with the rest of the query unchanged |
| `/p`, a path below `/p/<slug>` or `/cart`, or another `/shop/*` path on a Storefront host while it is on | the storefront not-found page, `404` |
| `/brand.css` on a Storefront host while it is on | the workspace's brand stylesheet |
| `/` on a host with the Member area | the home page as before |
| `/` on a host serving only Studio | `302` to `/panel` on the Studio origin, with the query |
| `/` on a host serving only Checkout | `302` to `/` on the Member area origin, with the query, while the built-in storefront is off; `302` to `/` on the Storefront origin while it is on |
| `/` on a host serving the Storefront without the Member area | `404` while the built-in storefront is off; the catalogue page while it is on |
| `/` on a host that serves no surface, such as the main domain when each of the four surfaces has its own domain | `404` |

Redirects are temporary (`302`) because assignments can change, and they keep
the path and query string unchanged, except that the cart's redirect to another
host drops the `host` parameter. The target origin comes from the workspace's
domains, platform address and surface assignments only: the path is appended to that origin, so a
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
they name surface origins, which the server reads from the same
assignments.

The checkout documents carry the content security policy that `app/CLAUDE.md`
decides for them, on a separate Checkout host and on a shared host alike.

The server reads the surface assignments through the per-process resolver cache,
which holds a workspace's assignments and verified domains for up to 60 seconds,
so a change becomes visible within that time. The process that writes a change
drops its own cache entry; every other server process can keep answering from
the previous assignments for up to 60 seconds, so during that window two
processes can redirect the same path in opposite directions. A domain verified
within that window keeps its previous answers until the cache refreshes.

The built-in storefront is on for a workspace when the deployment sets
`BUILTIN_STOREFRONT=enabled` and the workspace's [storefront
setting](settings.md#storefront) is `builtin`. The deployment setting defaults
to `disabled`, which keeps every answer above at its storefront-off value for
every workspace. A workspace whose storefront setting is `external` keeps the
storefront-off answers as well; the redirect to its external address is not
built yet. The server reads the storefront setting for these answers only while
the deployment setting is on, and only where the setting can change the answer:
for the Storefront paths on every host, for `/` on a Storefront host without the
Member area and on a host serving only Checkout, for `/offer/*` on a host
without Checkout, and for `/robots.txt` and `/sitemap.xml` on a Storefront host. The storefront pages are described in
[Shop](shop.md#built-in-storefront).

On legacy Vercel deployments the edge serves the web app for most paths without
asking the server, so there only the forwarded prefixes from `app/vercel.json`
reach these answers; on Kubernetes deployments every non-API path does.

### Robots and sitemap per host

| Host | `/robots.txt` | `/sitemap.xml` |
|---|---|---|
| serves only Studio | disallows everything and names no sitemap | the Member area entries |
| serves the Storefront while the built-in storefront is on | the shared rules, with a `Sitemap:` line for the Storefront origin | the catalogue and product pages on the Storefront origin, then the Member area entries only when both share one origin |
| any other host, and every host except a Studio-only one while the built-in storefront is off or the storefront is external | the shared rules, with a `Sitemap:` line for the Member area origin | the Member area entries |
| belongs to no workspace | `404` | `404` |

The shared rules allow `/` and disallow the signed-in Member area, `/panel`,
`/api` and `/login`. Under `/api` they allow only `/api/public/assets/`, the
images uploaded to the workspace (course and product covers, product images,
logos, favicons and share images), including those link previews name, and keep
member avatars (`/api/public/assets/avatar/`) disallowed. A crawler that follows
the robots standard applies the longest matching rule, so the order of the lines
does not matter to it. The Member area entries are its home page, public courses
and public community spaces, on the Member area origin. A Studio-only host
disallows everything whether or not the built-in storefront is on. A request that
names its workspace only through the `x-tenant` header gets the answers of a
deployment without the built-in storefront. Both files carry
`Cache-Control: public, max-age=300` and `Vary: Host, x-tenant`. The storefront
entries, the size limit and the time a change takes are described in
[Shop](shop.md#search-engines-and-link-previews).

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

The links into the storefront from the offer section of the anonymous home are
chosen by the workspace's storefront mode, in `storefrontLink` in the same file.
They are always absolute document links, on a host that serves every surface
too, because the storefront pages are rendered by the server and are no routes of
the web app. [The anonymous home](shop.md#links-from-the-anonymous-home) lists
them.

On a host the server answers with every surface, including a host missing from
the published map and every host off a workspace, each path is served on the
host, so every link stays in the app as before and none points to an address
that does not exist.

`apps/web/src/cross-surface-links.test.tsx` builds the route tree for every
possible surface set, follows each host's route modules to the source files they
render and fails when one of those files names a literal in-app target that the
host does not serve, or any in-app target owned by the storefront. A new page or link is checked without extending a list.
Targets computed at run time are outside that scan.

## Redirects for links minted elsewhere

A domain moved onto Together usually carries years of links that were minted by
the site it used to serve: links inside lesson content, bookmarks, and search
results. Together keeps a redirect table per workspace and answers it on every
tenant host — custom domains and workspace subdomains alike — so those links
keep landing on the right page instead of a not-found screen. For a shop address
that an external storefront serves today, the [switch
runbook](storefront-switch-runbook.md) says when to add the redirects and how to
check them.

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

A destination written directly to the database can contain whitespace, `?` or
`#`. The list shows these characters percent-encoded, as the redirect answers
them, and the search compares that shown form: `/a%20b` and `/a b` both find a
stored `/a b`.

After that encoding, a directly written row whose field values fail the redirect
schema (for example a destination that is not a local path, or an invalid anchor)
is left out of the list, and visits are answered as if the row did not exist. The
count still includes the row, and the row blocks only its exact stored source
path: an otherwise valid create request answers `409` when its normalised source
path equals the stored one. When the two differ (for example because the stored
path has uppercase letters, no leading slash, an extra slash or a query part),
the request can succeed and store its normalised path beside the row. Editing or
deleting the row answers `500`, so correct or remove it in the database.

A row whose creation or last-hit time cannot be read as a date (for example
`infinity`) is not left out: the list pages that include it answer `500`, and so
does a visit, a create request, an edit or a deletion that reads the row. A visit
or a create request reads it only when its normalised path equals the stored
source path.

Adding, editing, and deleting need the same permission as editing the workspace
settings and custom domains, and each change is recorded in the team audit log.

Adding a redirect takes a source path, which is normalised as it is typed and
shown in its stored form before it is saved, and a destination: a course, a
lesson inside a course, or a path in this workspace. A path that another
redirect already answers is refused, and so is a redirect whose destination
normalises back to its own source. A NUL character or an unpaired surrogate in
the source path or the destination is refused as an invalid payload (`400`), and
so is one in the destination when a redirect is edited. The source path is
checked before it is normalised, so this includes a query or fragment that
normalisation would drop. A source path the platform serves itself is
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
- a domain without any verified ownership holds the name for 14 days from
  creation; at that boundary a new add can reclaim it atomically, and scheduled
  checks also remove expired reservations in batches of at most 25;
- a domain whose ownership was ever verified does not expire by this rule.

Every add, verification and removal is appended to `tenant_domain_events`,
which is never updated or deleted. Addresses reads only the workspace's recent
expiry removals. The complete trail is evidence for the platform operator and
can be queried directly:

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

Changing `DOMAIN_PROVISIONER_GIT_BRANCH` does not retarget existing provider
attachments. Ordinary status reads and reuse require the configured branch;
a different branch remains unavailable and its ownership observation defers
expiry. Changing this setting requires a separately planned migration of the
provider attachments, not just a configuration edit.

These keys deliberately avoid the `VERCEL_` prefix: the platform injects its own
`VERCEL_*` system variables (including a project id) into every deployment, and
a name collision there would read as half-configured provisioning.

The scheduled check runs at `/api/internal/domain-check` every 15 minutes and
authenticates with `CRON_SECRET`. In DNS mode each run also checks whether up to
50 Studio override hosts still answer, the least recently checked first; see
[Recover Studio when its address breaks](#recover-studio-when-its-address-breaks).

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
installation, an operator can approve the exact manual attachment they checked.
Approve within its 14-day reservation period; if it expired and was re-added,
confirm the new workspace and attachment id again. Substitute both the confirmed
workspace id and attachment id below, never just the hostname:

```sql
WITH approved AS (
  UPDATE tenant_domains SET verified = true, verified_at = date_trunc('milliseconds', now())
  WHERE tenant_id = 'tenant-acme' AND id = 'domain-attachment-id'
    AND domain = 'shop.example.net' AND kind = 'custom' AND provider = 'manual' AND verified = false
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

Do not use SQL to approve a DNS-mode attachment. Scheduled checks in manual
mode only remove expired reservations; they do not verify DNS. For unrelated custom hostnames, the bundled Caddy configuration
requires a verified row at the private `/internal/domain-check` endpoint before
issuing a certificate.
