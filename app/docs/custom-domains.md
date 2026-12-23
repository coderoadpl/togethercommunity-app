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

On legacy Vercel deployments, the edge serves the web app directly for most
paths and forwards only a fixed list of prefixes from `app/vercel.json` to the
server (for redirects, the ones that matter are `/courses/` and `/link/`): a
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
`/notifications`, `/offer`, `/search`, `/start`, `/survey`, `/assets`,
`/forgot-password` and `/reset-password`, each with everything below it.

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
  `verified = false` condition.

The provider step also clears any other provider attachment that outlived its
row. The scheduled job detaches only the hosts of expired rows it reads, so a
host whose row is gone stays attached until someone removes it at the provider.

### API outcomes

The existing routes and error codes are unchanged. Studio translates the
`pendingExpired` reason from `DNS_DOMAIN_REASONS` in both supported languages.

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
value. Expired rows do not consume the three-domain allowance and cannot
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

Migration **0206_pending_domain_claims.sql** only adds the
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
- The previous release counts expired rows toward the three-domain limit.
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
UPDATE tenant_domains SET verified = true, verified_at = now()
WHERE domain = 'shop.example.net' AND kind = 'custom' AND provider = 'manual' AND verified = false
  AND created_at > now() - interval '7 days';
```

Do not use SQL to approve a DNS-mode attachment. Scheduled checks in manual mode
only expire old pending rows; they never verify a domain. For unrelated custom hostnames, the bundled Caddy configuration
requires a verified row at the private `/internal/domain-check` endpoint before
issuing a certificate.
