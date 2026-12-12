# Custom domains

A workspace is always reachable at `<slug>.<APP_BASE_DOMAIN>`. A creator can
additionally connect up to three of their own domains from
**Panel → Settings → Addresses**. Only the workspace owner sees the controls;
administrators can read the section but cannot change it.

## Canonical address

Server-built email and notification links use the workspace's canonical origin.
The canonical address is the earliest verified active custom domain, ordered by
`verifiedAt`, with `createdAt` used for older verified rows without a verification
timestamp. Equal timestamps are ordered by domain name. Pending and unverified
domains are excluded. In this schema, `verified` is the active routing state.
Without a verified custom domain, links use the platform subdomain (or the
configured application origin in single-tenant mode).

Settings → Addresses displays this derived address read-only as **Canonical address**
in the English UI. There is no primary flag or manual selection. Removing the canonical
domain makes the next eligible domain canonical; removing the last one restores
the platform address.

Enrollment, subscription, support, erasure, notification and marketing emails,
including campaign unsubscribe and double opt-in fallbacks, use this origin.
Campaign unsubscribe addresses are resolved per tenant when sending, including
scheduled sends and test sends. SES webhook subscriptions ignore this resolver
and always point at the platform host. Auth and consent links that already
carry a resolved request origin retain it; tenant-header and single-tenant auth
fallbacks use the canonical origin.
Existing queued messages and registered SES subscriptions are not rewritten.

## How it works

1. The owner types a domain and presses **Add domain**. The platform
   normalises it (lowercase, no scheme, no port, no trailing dot), refuses
   addresses under the platform's own base domain, refuses international
   domains that are not in punycode (`xn--…`) form, and refuses a domain that
   any workspace already holds.
2. The platform asks its domain provider to attach the host and stores the row
   as *pending* together with the DNS records the provider asks for. A new row
   is never stored as verified, even when the provider already holds the name:
   only a check that also sees DNS pointing at the deployment flips it.
3. The Studio shows the exact records. There is always a `CNAME` for routing,
   and — when the provider needs proof of ownership, typically because the
   domain is already registered with another account there — an extra `TXT`
   record on `_vercel.<domain>`. Every record stays in the checklist with its
   type, copyable name and value, and a **Pending** or **Verified ✓** status.
   Ownership records become verified when the provider stops requiring them or
   confirms ownership. Routing records become verified when the domain is active.
   Re-checks retain all previous records and merge new ones without duplicates.
   Active domains collapse the checklist under **DNS records (N) ✓**; expanding
   it shows the same records, all verified.
4. Once the records are published, **Check now** re-reads the provider
   state immediately. A scheduled job repeats the same check every 15 minutes
   for every pending domain, so a domain also goes live on its own.
5. When the domain resolves, the row flips to *Active*, and the owner gets an
   in-app notification. If a domain is still unresolved 24 hours after it was
   added, the owner gets a single warning notification.
   The address also appears in the [storage CORS configuration](storage.md);
   Settings keeps a reminder beside it until the bucket accepts its preflight.
6. **Remove** detaches the domain at the provider and deletes the row. If you
   are on the removed domain, Studio opens the workspace's new canonical
   address, keeping the path, query and fragment; you may need to sign in again.

The Studio always shows the routing record as a `CNAME`, which DNS forbids at a
zone apex. A bare `example.com` therefore needs either the `ALIAS`/`ANAME`
flattening its registrar offers, pointed at the same value, or an `A` record with
the address the platform operator provides. A subdomain such as
`kurs.example.com` takes the `CNAME` as shown.

## Status chips

| Chip | Meaning |
|---|---|
| Waiting for DNS | The records are published in the Studio; DNS does not point at the deployment yet. |
| Provider verification | The provider returned an ownership record that must be published before it will serve the domain. |
| Active | The domain resolves and serves the workspace. |
| Error | The last check failed; the provider message is shown under the domain. |

The domain row stores the full DNS record set in `records` (JSONB), including
`purpose` (`ownership` or `routing`). Current ownership requirements remain in
`verification`, unchanged even when the provider confirms ownership. The separate
`provider_verified` flag records that confirmation so ownership records can show
verified without changing the domain status chip. Record statuses are derived on
read and exposed as `routing.customDomains[].records[].status` in the API. Existing ownership
requirements are retained by the migration; records already discarded before
this migration cannot be recovered. Existing rows receive their routing record
on read and persist it on their next check.

`together domain show` prints each domain and its records with statuses.
`together --json domain show` returns the same records in the standard
`{ "ok": true, "data": { "routing": ... } }` envelope.

## What changes for members

A custom domain is a separate credential world:

- members are signed out once and sign in again on the new address;
- passkeys are bound to a relying party: the platform host and workspace
  subdomains share one, but the verified custom domain has its own. Members
  register a separate passkey there;
- **Google sign-in is unavailable on a custom domain** — the OAuth callback is
  registered for a single origin. Members who signed up with Google use a magic
  link with the same e-mail address, or set a password.

Passwords, magic links and TOTP secrets are unaffected. The workspace
subdomain keeps working, so the switch can be gradual.

## Redirects for links minted elsewhere

A domain moved onto Together usually carries years of links that were minted by
the site it used to serve: links inside lesson content, bookmarks, and search
results. Together keeps a redirect table per workspace and answers it on every
tenant host — custom domains and workspace subdomains alike — so those links
keep landing on the right page instead of a not-found screen.

The deployment's edge serves the web app directly for most paths and forwards a
fixed list of prefixes to the server; `app/vercel.json` is the source of truth,
and for redirects the ones that matter are `/courses/` and `/link/`. A stored
redirect outside a forwarded prefix never answers an ordinary browser request on
this deployment; the web app shows its not-found screen. Requests from the
social and search crawlers listed in `app/vercel.json` are forwarded on every
path, so such a crawler does receive the stored answer. `/link/` is the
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
| a path with an entry and an available target outside the forwarded prefixes | unchanged for a browser — the web app serves it; a listed crawler gets the entry's destination | — / `301` / `302` |
| a path with no entry outside the forwarded prefixes | unchanged — the web app serves it; a listed crawler gets the social-preview document for an extensionless path and `404` for a document-extension path such as `.html` | — |
| a path with no entry under `/courses/` | the server's not-found answer for a browser; a listed crawler gets the social-preview document for an extensionless path and `404` for a document-extension path | `404` |
| a static file path (`/assets/…`, `.js`, `.css`, `.png`, `.svg`, `.ico`, fonts) — under a forwarded prefix too | never redirected; under `/courses/` or `/link/` the server answers `404`, elsewhere the web build serves it; a listed crawler gets `404` for a static path the web build does not contain | — |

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
`/notifications`, `/search`, `/start`, `/assets`, `/forgot-password` and
`/reset-password`, each with everything below it.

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
writes it again.

## Limits

- three custom domains per workspace;
- ten add attempts and sixty checks per workspace per hour;
- domains must be at least two labels (`courses.example.com`), 253 characters
  or fewer, with no label longer than 63 characters;
- IP addresses and names ending in an all-numeric label are refused;
- a pending domain holds the name against every other workspace until it is
  removed, so a workspace that adds a domain it does not own blocks the real
  owner. There is no automatic expiry yet; the platform operator deletes the
  stale row (`DELETE FROM tenant_domains WHERE domain = '…' AND verified = false`)
  after checking who controls the name.

Every add, verification and removal is appended to `tenant_domain_events`,
which is never updated or deleted. The table is evidence for the platform
operator and has no in-app reader; it is queried directly:

```sql
SELECT at, kind, domain, actor_user_id, detail FROM tenant_domain_events
WHERE tenant_id = '…' ORDER BY at DESC LIMIT 50;
```

## Platform operator setup

Set these on the deployment that terminates TLS:

| Key | Purpose |
|---|---|
| `APP_CUSTOM_DOMAIN_TARGET` | The `CNAME` value shown to creators. Defaults to the platform host. |
| `DOMAIN_PROVISIONER_APEX_A_RECORD` | Optional IPv4 `A` record shown for two-label apex domains. Without it, apex domains are rejected and creators must connect a subdomain. |
| `DOMAIN_PROVISIONER_TOKEN` | Enables provider mode. See the warning below. |
| `DOMAIN_PROVISIONER_PROJECT_ID` | The project the domains attach to. Required together with the token. |
| `DOMAIN_PROVISIONER_TEAM_ID` | Set when the project lives in a team. |
| `DOMAIN_PROVISIONER_GIT_BRANCH` | Routes attached domains at a branch deployment. Set to `staging` on the staging environment; leave unset in production so domains serve the production deployment. |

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

With no `DOMAIN_PROVISIONER_TOKEN` the platform runs the manual provisioner: adding a
domain records the row and shows the `CNAME` to `APP_CUSTOM_DOMAIN_TARGET`, and
nothing else contacts an external API. The domain stays *Waiting for DNS* until an
operator flips it:

```sql
UPDATE tenant_domains SET verified = true, verified_at = now()
WHERE domain = 'kurs.example.com';
```

The scheduled check does nothing in this mode: no provider can report DNS, so a
pass could only mistake a missing operator flip for a misconfigured domain and
alert the workspace about correct records. It also never demotes a verified row,
so an operator decision survives every later pass. This is the mode self-hosted installs behind their
own proxy run on permanently; the bundled Caddy configuration asks
`/internal/domain-check` whether a host is allowed before issuing a
certificate.
