# Observability

Production is watched by five monitoring layers. Each answers a different
question; the purchase monitor waits for the basic smoke before buying.

| Layer | Surface | Question |
| --- | --- | --- |
| Liveness and readiness | `/api/health/live`, `/api/health/ready`, `/api/health` | Does the process answer and is its schema current? |
| Deep health | `/api/health/deep` | Does every tenant still parse, load and sign? |
| Post-deploy smoke | `.github/workflows/prod-smoke.yml` | Can a real member sign in and play a lesson on the deployed commit? |
| Sandbox purchase | `.github/workflows/purchase-prod-smoke.yml` | Does a test payment reach a paid order, course access and refund reconciliation? |
| Main watchdog | `.github/workflows/main-watchdog.yml` | Did the head of `main` start its CI run and reach production? |

## Alerting doctrine

An SMS wakes a person up. A monitor that pages for something the owner cannot
act on — a check that has never worked here, a failure already known and being
worked on — teaches the owner to ignore the channel, and the next real outage
arrives on a phone nobody reads. So paging is governed by one rule set, applied
identically by `prod-health.yml`, `prod-smoke.yml`, `staging-smoke.yml` and
`main-watchdog.yml`:

1. **Observe-only until green.** Every monitor that can page starts silent on an
   environment it has never been green on. It writes its verdict to the job
   summary and to a `::notice::`, fails the run when it should, and sends no SMS.
   The first green run on that environment arms it.
2. **Page on a state change only.** A page needs the previous completed run of
   the same workflow to have been green, or the failing set to have changed since
   the last red one.
3. **Never twice in a row for the same failing set.** A monitor that keeps
   failing the same way stays quiet after the first page; the run still goes red,
   which is what a dashboard is for.
4. **Recovery is announced.** The first green run after a page sends a `RECOVERED`
   SMS, so an incident always has a closing message on the same channel.
5. **A new check inherits observe-only.** A check added to an armed monitor is
   silent until it has been green on that environment once. Adding a probe can
   therefore never page the owner about the probe itself.

The one exception is a failure outside the monitor's own check inventory — the
run could not measure its checks at all (`unreachable`). It pages as soon as the
monitor is armed, because "never green" cannot be distinguished from "never ran"
and silence would be the wrong default for a monitor that stopped working.

### Backup jobs in the cluster (owner decision 2026-12-14)

[The backup jobs record](decisions/2026-12-13-backup-jobs.md) holds one more
exception: the four database backup jobs that run
`app/scripts/backup-runner.ts` in the cluster (backup, monitor, integrity,
retention-check) each attempt one SMS directly through SNS on every handled
failed run, because `.github/actions/alert-gate` runs only inside GitHub
Actions. The record holds the full scope and the conditions.

The repository owner approved it on 2026-12-14 with a personal approving review
on PR #640 for the exact head commit; the approved SHA, review link and date
are in `app/CLAUDE.md` (Alerting). The exception covers only those four jobs:
every other monitor still pages only through the gate, and any other sender of
SMS outside the gate needs a new dated decision. The four runner modes, their
cluster-only direct SMS path, and their settings are documented in
[Database backup runner](kubernetes.md#database-backup-runner); the repository
holds no schedules for them yet.

### How it is implemented

`.github/actions/alert-gate` is the single place that decides. Each monitor hands
it the failing set and the full inventory of checks the run measured; the action
reads the workflow's previous completed run through the Actions API, tries to
restore the last recorded state, and outputs `should_page`, `recovered`,
`observe_only`, `pageable` and `reason`. The SMS steps are gated on those outputs
and on nothing else.

Only a check with a real result is measured. The smoke monitors hand the gate the
checks their log reports as `ok` or `failed`. A `skipped` or `warning` check has
no pass or fail result, so it neither clears nor pages and stays observe-only
until it passes on that environment. A skipped reseed and an alias wait that had
no commit to compare are not measured either. When the missing pin is a staging
run's only failure, `database-fingerprint` is neither measured nor failing;
beside another failure it is a measured failure like any other.

State travels between runs as one workflow artifact per monitor and environment,
`alert-gate-<workflow>-<environment>`, holding a format version, whether the
monitor has ever been green, whether a page is still outstanding, the failing set
that was last paged for, and the names cleared to page (every check that has been
green here at least once). The artifact is overwritten by every run that records
state and kept for the repository's artifact retention period.

Clearances recorded before the format version existed are dropped on the first
green run that reads them: that run keeps only the checks that passed in it and
records the current version. A check that run did not measure is observe-only
again until it passes. Until that green run, a red run decides with the recorded
clearances and keeps the state in its old format.

If the artifact list answers and its newest entries hold no unexpired state, the
gate starts in observe-only. If it reads the recorded state, it uses it and records the next
state. The gate checks the downloaded archive against the digest GitHub reports
for the artifact and holds if they differ or it cannot compute the digest. If
GitHub reports no usable digest, the gate skips the comparison.

The gate treats the recorded state as damaged only if the archive cannot be
unpacked because it is malformed, truncated or uses an unsupported format, or
if `state.json` is missing or does not contain a JSON object. It warns, replaces
the damaged state and starts in observe-only. Any other failure to unpack the
archive, such as a full disk, makes the gate hold. The gate also holds when the
list call or download fails, or when reading the extracted file fails for a
reason other than a missing file. On hold, it warns in the log and summary and
sends no SMS. If every read fails (for example, the token cannot list artifacts),
every run stays on hold and warns.

A hold records nothing. A green result seen only during a hold does not arm the
monitor or clear a check to page. If an armed monitor still has pageable failures
on the first run that can read the state again, it pages if that failing set
changed from the recorded set, not from the held run.

A hold preserves the recorded state for as long as the artifact is retained. If
the hold outlasts the repository's artifact retention period, it does not end by
itself. The gate starts again in observe-only on the first run whose list call
succeeds and finds no unexpired state. Any outstanding page gets no `RECOVERED`
SMS. An expired, deleted or damaged artifact has always had this effect. It is a
limit of storing the state in an artifact, not a change to the alerting doctrine.

A run that was skipped or died before its checks also leaves the recorded failing
set untouched — an intervening skipped run cannot turn a still-unchanged failure
back into a page.

The decision itself is `app/scripts/alert-gate.ts` — a pure function with no
dependencies, run by the composite action under Node's own type stripping and
unit-tested in `app/scripts/alert-gate.test.ts`. The workflow wiring is asserted
in `app/config-regression/alert-gate-action.test.ts`, which fails when any SMS
step in the monitors is conditioned on anything other than the gate.

Because the state starts empty, the first run of each monitor after this doctrine
landed is observe-only, and the monitor arms itself on its next green run.

## Database connection faults

- `[database-pool] Idle client removed: … total=… idle=… waiting=…` means
  the query pool discarded a broken idle connection. The counters describe the
  remaining total connections, idle connections and callers waiting for a client.

A failed verified-domain lookup during sign-in or the request origin check
ends that request in `500` with the error code `internal`; a lock error on a
request that is safe to repeat ends in a retryable `503` instead
([Answers to lock errors](data-atomicity.md#answers-to-lock-errors)). On a custom domain
every `/api/auth/*` request fails at the host class guard, before the sign-in
adapter runs. On the platform host and workspace subdomains the sign-in handler
fails while it computes its trusted origins, and a signed-in request fails at
the request origin check. These failures pass through the server error seam,
which writes no log line and records the exception on the request's trace span.
A lookup that fails inside the sign-in library's router (the passkey host check
and the library's own origin check) gets the router's own `500` and the general
`[Better Auth] error: …` line. A failed read is never cached and nothing retries
in the background: sign-in recovers on the first request after the database
answers again. These diagnostics do not change alerts; owner-side monitors
follow the observe-only doctrine above.

## `GET /api/health` instance description

Besides the attestation fields (`version`, `sha`, `commit`, `environment`,
`production`, `databaseFingerprint`, the migration and schema fields), the
unauthenticated health answer carries one `instance` object that lets a client
tell instances of the same release apart:

- `baseDomain`: the configured `APP_BASE_DOMAIN`, or `null` on a single-tenant
  instance, which runs without it.
- `singleTenant`: `true` when the instance runs without `APP_BASE_DOMAIN`.
- `databaseIdentity`: the first 16 hex characters of a SHA-256 hash of the
  database host, port and database name that the PostgreSQL driver resolves
  for the application's own pool: the same SSL-mode-normalised `DATABASE_URL`,
  passed as the pool's `connectionString`, so the `host` and `port` query
  parameters override the URL authority and a nested `connectionString`
  parameter is ignored. The port follows the driver: a URL that names none
  takes `PGPORT`, then 5432. The database name is hashed as the driver decodes
  it (`%C3%A9` becomes `é`, `%2F` stays as written). The value is `null` when
  the URL itself names no host or database (a value the driver would take from
  `PGHOST`, `PGDATABASE` or the user name does not count), selects a Unix
  socket, or does not parse. It never contains a credential or the connection
  string, and unlike `databaseFingerprint` it differs for two databases on one
  server.

The object is additive: `databaseFingerprint` keeps its value (a hash of the
database host name only), so monitors that pin it are unaffected. Releases
before this field answer without `instance`. `shop plan`, `shop apply` and
`shop drift` use it to derive and verify workspace hosts
([shop-manifest.md](shop-manifest.md)).

The same response reports `ksefValidator` as `ok` when the process can
validate a built-in FA(3) document, or `unavailable` otherwise. The first
health call on a cold process loads the validator and compiles the schema set,
so it is slower than later calls. Only `ok` is cached for the life of the
process; a failed schema compilation is retried no sooner than 30 seconds later.
The result does not change the HTTP status, `status`, liveness, or readiness.
Older releases omit it. Staging smoke requires `ok`; production smoke does not
judge the field.

## `GET /api/health/deep`

Unauthenticated, rate-limited to 12 requests per minute per address
(`deep-health:ip` bucket, `deepHealthPerIp` policy in
`apps/server/src/public-rate-limit.ts`, overridable with
`PUBLIC_RATE_LIMIT_DEEP_HEALTH_PER_IP_PER_MINUTE`), and cached in process for
60 seconds. The endpoint reads production data but returns none of it:

- Check names are fixed and tenants are never named.
- Only a message a probe wrote itself is returned, truncated to 200 characters.
  Any other cause — a driver error, which would carry the failed SQL and the
  values bound to it — is reported as `unexpected <ErrorType>`.
- No count reaches the caller: how many tenants exist, and how many of them have
  storage, stored secrets or a dedicated transport, stay server-side.
- Nothing derived from a decrypted secret ever reaches the response.

The whole report is bounded by a 20-second budget (`DEEP_HEALTH_BUDGET_MS`),
comfortably inside the 60-second function limit in `vercel.json`. A probe that
outlives the remaining budget is abandoned and the report gains a failing
`deadline` check naming every probe that did not finish, so a hanging
dependency pages with a name instead of a 504.

- **200** — every check is green.
- **500** — at least one check failed; `data.failing` lists their names.
- **429** — the address exhausted its bucket.

The envelope is the standard one: `{ "ok": true, "data": … }` in both the 200
and the 500 case, because the envelope reports whether a report could be
produced while the HTTP status reports whether production is healthy.

```json
{
  "ok": true,
  "data": {
    "ok": false,
    "checkedAt": "2026-09-05T09:12:00.000Z",
    "failing": ["tenant-settings"],
    "warnings": [],
    "storageCors": "not-applicable",
    "checks": [
      { "name": "tenant-directory", "ok": true, "ms": 4, "error": null },
      { "name": "scheduler-freshness", "ok": true, "ms": 6, "error": null },
      { "name": "tenant-settings", "ok": false, "ms": 11, "error": "…" },
      { "name": "public-offer", "ok": true, "ms": 38, "error": null },
      { "name": "course-content", "ok": true, "ms": 52, "error": null },
      { "name": "tenant-secret-decryption", "ok": true, "ms": 3, "error": null },
      { "name": "email-transport", "ok": true, "ms": 9, "error": null },
      { "name": "storage-presign", "ok": true, "ms": 2, "error": null },
      { "name": "storage-cors", "ok": true, "ms": 8, "error": null }
    ]
  }
}
```

A per-tenant check aggregates every tenant into one entry: `ok` is false as soon
as one tenant fails it, `ms` is the summed duration and `error` is the first
failure. A tenant with no stored secret, no storage configuration and no
dedicated e-mail transport is skipped by those probes instead of failing them —
the response cannot distinguish "nothing to check" from "checked and fine", and
that is deliberate; the per-check subject counts stay internal (they are
asserted in `core/server/usecases/deep-health.test.ts`, so an inert probe is
caught by the suite rather than by reading production output). A tenant whose
inherited organization e-mail source has no usable transport is not skipped: it
adds the `email-transport` warning without failing deep health. The public
`storageCors` field is only an aggregate status: `ok`, `warning`, or
`not-applicable`. Per-tenant CORS results, tenant counts, and origins stay in the
server-side report available to operator-authenticated code paths.

### What each check does

| Check | Scope | What it exercises |
| --- | --- | --- |
| `tenant-directory` | platform | Enumerates every tenant; nothing else can run without it. |
| `scheduler-freshness` | platform | Newest `schedulerRuns` row started less than 2 hours ago. A deployment that has never scheduled anything (fresh database, self-host without cron) has no age to compare and is skipped; only a scheduler that ran and then stopped fails. |
| `tenant-settings` | per tenant | Loads the settings row and parses it through `tenantSettingsSchema` — the same parse the Studio settings response goes through. |
| `public-offer` | per tenant | Builds the public offer (products, prices, preview lessons, branding). |
| `course-content` | per tenant | Loads a course and the first lesson it references: the first publicly visible course through the anonymous structure, or — when every course is members-only — the first course through its modules. |
| `tenant-secret-decryption` | per tenant | Decrypts every stored secret with the master key. The operator report names keys with decryption failures or empty values; the public report exposes only a generic failure. Secret values are never returned or logged. |
| `email-transport` | per tenant | Resolves the transactional transport (tenant SES → SMTP → Resend). Tenants on the platform pool are skipped. A tenant whose inherited organization source has no usable transport adds a warning without failing deep health. |
| `storage-presign` | per tenant | Signs a GET URL for the configured bucket. No request is sent to the bucket. |
| `storage-cors` | per tenant | Sends a presigned `PUT` preflight for the platform origin and every verified custom domain. Database-backed results and rate limits are shared for ten minutes; blocked, unknown, and budget-limited origins add a warning without failing deep health. The public response exposes only the aggregate `storageCors` status, never origins or per-tenant entries. |
| `deadline` | platform | Present only when the 20-second budget ran out; names the probes that did not finish. |

`prod-health.yml` probes `/api/health` first and `/api/health/deep` second; the
scheduled run fails when the deep probe answers anything other than 200, and
reports `health` or `deep-health` as its failing check to the alert gate, which
decides whether that failure pages.

## Post-deploy remote smoke

`.github/workflows/prod-smoke.yml` selects its automatic trigger with the
repository Actions variable `PROD_SMOKE_DELIVERY`:

- Unset or `hosting`: successful `Production` deployment statuses keep starting
  smoke, and manual dispatch remains available. Scheduled ticks skip both jobs
  before checkout, network requests or credentials. An empty manual
  `expected_sha` still skips the match and is not sufficient promotion evidence.
- `cluster`: provider deployment events skip. Every ten minutes a probe reads
  the canonical tenant origin's public `/api/health` commit and looks up
  `prod-smoke-cluster-pass-<sha>` and `alert-gate-prod-smoke-production` by exact
  artifact name. A pass must be unexpired, from `main` in this repository, and
  created at or after the newest unexpired alert state. Otherwise the commit
  is due, including a passed rollback target after a newer recorded failure.
  Each lookup has at most three 20-second attempts with two-second delays:
  at most six artifact requests, independent of history size. Missing, expired
  or unavailable state or markers make the commit due rather than silent.

A pass marker requires a scheduled canonical production measurement on `main`,
active cluster delivery, all measured checks green, and `state_written=true`
from the shared alert gate. The marker is retained for 90 days. Manual dispatch
never writes a pass marker. A failed repeat writes no marker; its newer alert
state invalidates an older pass. Repeated failures remain due
but the gate suppresses duplicate pages. A real green recovery clears the
incident through the gate before a new marker makes subsequent ticks skip.
If the gate holds because it cannot read state, no marker is written and the
next tick can retry recovery. A served tree predating `state_written` cannot
record a marker and is measured every tick even when green: with configured
credentials this means one fixture reset and member sign-in per tick, six per
hour. Older trees must remain compatible with current smoke dependencies.

Before scheduled checkout, a comparison must prove the served commit belongs
to `main`, with at most three 20-second attempts and two-second delays between
attempts. Scheduled checks use that verified tree, not the current `main` head.
The scheduled alias wait is bounded to 300 seconds including request time:
12 attempts with a 15-second request timeout and a ten-second sleep each.
Invalid public health commits or failed health reads fail the probe without
changing alert state. A health SHA must be exactly 40 lower-case hex characters.
An unreachable health endpoint at the initial probe, or a served commit that
is not on `main`, produces a red scheduled run without a page: cluster smoke
no longer covers outage paging at those pre-measurement steps. Outage paging
is left to the hourly `prod-health.yml` workflow. Red scheduled runs notify by
e-mail whoever last changed the schedule line.

Publishing a release or approving a rollback does not deploy or start smoke.
The first cluster tick may measure the current commit without a new release;
GitHub may delay or skip scheduled ticks. A same-SHA re-release with a current
marker is not detected automatically: repeat it by manual dispatch. Health
attests neither an image digest nor every replica's identity.

Manual cluster dispatch requires a full lower-case `expected_sha`; off-main
cluster dispatches are diagnostic and cannot use production credentials or
alert state. Delivery always follows the repository variable, with no override
input. A provider or scheduled run smokes the tenant smoke host
`https://<SMOKE_TENANT>.togethercommunity.app`; a manual dispatch smokes its
`base_url` input, or `PROD_BASE_URL` when the input is empty. Both the wait and
the checks target that one host — every tenant host serves `/api/health`, so the
commit attestation holds on the tenant's own host and the smoke never signs a
member of one tenant in on another's. It waits until that host reports the
deployment's commit, reseeds the smoke tenant, then runs
`pnpm run smoke:remote` (`app/scripts/remote-smoke.ts`) with `EXPECTED_SHA` set
to that commit.

The resolved host must be one canonical https origin: `https://`, a lower-case
host name, and nothing after it (no credentials, port, path, query or trailing
slash). `SMOKE_TENANT` must be one lower-case label of at most 63 characters:
letters, digits and inner hyphens, with no dot, and never `staging`, the label
of the staging platform host. A nonempty expected SHA, and every cluster dispatch
SHA, must be a full 40-character lower-case SHA. Invalid inputs fail before
checkout or any credential-bearing step, and
never reach the alert gate. The wait keeps only a full commit id from the health
response; anything else is treated as not matching. On schedule only, if the
wait ends serving a different valid full lower-case commit, the measurement is
superseded: a notice and summary explain it, the run ends green, and no alert
gate, SMS, state or pass marker is produced. The next tick decides for the commit
then served. An unreachable endpoint, empty or invalid value remains a
`deployment-alias` failure; provider and dispatch mismatches remain strict.

A scheduled tick that finds nothing due skips the entire smoke job, including
reseed, credentials and alert actions. It cannot recover, reset, hide or page an
earlier failure. The shared alert-gate history and state-change policy are
unchanged. Only smoke jobs whose condition is true use the `prod-smoke`
concurrency group with `cancel-in-progress: false`; non-measuring jobs get a
unique group per run and attempt, and probes have no concurrency group. Thus
skipped events cannot replace a pending measurement. Measuring jobs still share
GitHub's single pending slot, not an unlimited FIFO: check that an intended
manual repeat actually ran. Delivery-mode switching prerequisites are recorded
in the [`PROD_SMOKE_DELIVERY` section](#prod_smoke_delivery). Restore hosting
mode only after draining queued and running smokes and the approved routing
rollback.

Only a run against the tenant smoke host reads and records production alert
state and may send an SMS; a cluster dispatch must also run on `refs/heads/main`.
Every other dispatch, including a cluster dispatch off `main` or one with a different `PROD_BASE_URL`,
is diagnostic: it still fails on a failing check and reports to its summary,
but reads no production credentials, runs no alert gate and creates no pass
marker. It cannot arm, clear or page a production check. Its reseed and member
checks are skipped, with a diagnostic notice rather than a missing-secret notice.

While a served commit keeps failing, nominal ten-minute polling can perform six
fixture resets and six member password sign-ins per hour (144 each per day).
That rate alone does not trip the configured production defaults: password
sign-in is limited to 60 requests per IP per minute and 10 per normalized email
per ten minutes in `apps/server/src/public-rate-limit.ts`, plus 20 per 60 seconds
in `adapters/auth/create-auth.ts`. `scripts/remote-smoke.ts` makes one password
sign-in attempt per measurement, with no retry or email-link request. No back-off
is needed for those defaults. Lower environment overrides, additional manual
runs or other traffic sharing the member/IP can still exhaust a budget.

The wait comes first so the reseed always reaches the build under test — on the
deployment the alias would otherwise still be answering from the previous one,
which need not know the reseed route at all.

Checks, in order:

1. `health-attestation` — `sha` matches `EXPECTED_SHA`, database up, schema current.
2. `health-deep` — `/api/health/deep` answers 200 with `ok: true`.
3. `public-offer` — the anonymous offer for the tenant; on the smoke tenant it must list at least one published product.
4. `public-page` — the tenant storefront returns HTML.
5. `member-sign-in` — password sign-in of the synthetic member.
6. `member-identity` — `/api/me` reports a membership on the tenant.
7. `student-courses` — the member's course list; on the smoke tenant the seeded `Acme Course` must appear, and its structure must expose an accessible lesson.
8. `lesson-playback` — the accessible lesson loads with HTTP 200 and a valid student lesson envelope, and resolves a playback URL that is not `unavailable`; on the smoke tenant the seeded lesson carries a Bunny Stream video, so a `bunny` playback URL must resolve.
9. `studio-tenant-settings` — **skipped**. Tenant API key scopes cover marketing, transactional, enrollment, import, report, `subscriptions:read`, and `subscriptions:adopt` capabilities only; none of them grants `tenant:settings:read`. Shop management keys are a separate credential class: they live in their own table (`shop_management_keys`), pass their own authenticator (`core/server/usecases/shop-machine-auth.ts`) and are accepted only on the routes under `/api/m2m/shop`. For a direct-mode key their scopes map to capabilities in `capabilitiesByShopManagementScope` (`core/domain/shop-management-key.ts`; a propose-mode key uses `proposeModeCapabilitiesByShopManagementScope` in the same file), intersected with the capabilities of the issuing owner: `shop:catalog:read` grants `product:read` and `product:price:read`; `shop:catalog:write` grants `product:write`, `product:price:write` and `product:publish`; `shop:orders:read` grants `order:read` and `order:export`; `shop:fulfilment:write` grants `order:write`; `shop:settings:read` grants `tenant:settings:read`; `shop:settings:write` grants `tenant:settings:write`; `shop:integrations:read` grants `tenant:secret:read`; `shop:integrations:write` grants `tenant:secret:write`, held only for the integration operations on the allow-list in the same file; `shop:courses:read` grants `course:catalog:read`, in both modes, which the five course structure routes under `/api/m2m/shop` need, and which the twelve course proposal routes check beside `proposal:submit:courses`; `shop:courses:write` grants nothing in direct mode, because only a propose-mode key may hold it. `shop:coupons:read` grants `coupon:catalog:read` in both modes; `shop:coupons:write` grants only `proposal:submit:coupons` in propose mode and grants nothing in direct mode, where it cannot be held. A shop management key with `shop:settings:read` therefore holds `tenant:settings:read`, but only on `/api/m2m/shop` routes; the Studio settings read (`GET /api/tenant/settings`) is a session route that no key authenticates, so this check still cannot be driven by a key from a workflow. No `SMOKE_STUDIO_API_KEY` secret is needed today. `scripts/remote-smoke.ts` skips this check on every path, so re-enabling it needs a settings read that a key authenticates, such as a read scope in `capabilitiesByScope` (`core/domain/api-key.ts`) on a route that accepts that key, and a probe for it wired into that script; a scope or capability alone does not run the check.

Production smoke does not report a `ksef-validator` check. Staging smoke carries
it and checks the release candidate before promotion. Production builds the
promoted commit separately, so the staging result does not prove the production
bundle: `/api/health` on production shows the validator state, and production
smoke does not judge it. A production check is left to a follow-up.

### Member checks without credentials

Checks 5–8 need the synthetic member. When **both** `SMOKE_MEMBER_EMAIL` and
`SMOKE_MEMBER_PASSWORD` are absent the smoke reports all four as `skipped` with
the reason `SMOKE_MEMBER_EMAIL and SMOKE_MEMBER_PASSWORD are not configured`,
prints `smoke:remote: NOTICE member checks skipped — set SMOKE_MEMBER_EMAIL and
SMOKE_MEMBER_PASSWORD`, and exits 0. The public surface is still smoked, the run
stays green and no SMS is sent. A run against any target other than the tenant
smoke host, or a cluster dispatch off `main`, skips the four checks the same way,
whatever secrets are set.

When only **one** of the two is set the smoke fails `member-sign-in` with the
name of the missing variable: a half-configured secret pair is a
misconfiguration, not a deliberate opt-out, and it pages like any other failure.

Every run appends its check list — statuses and skip reasons — to the job
summary, so a green run still shows what was not exercised.

On failure the workflow asks `.github/actions/alert-gate` whether the failure may
page and, when it may, sends one SMS through the shared
`.github/actions/alert-sms` composite action — the same SNS credentials
`prod-health.yml` uses — carrying only the check names cleared to page. Skipped
checks never trigger an SMS. Credentials are never printed: the script reports
check names and messages, never request bodies or headers.

The reseed step is `continue-on-error`, so a refused or unreachable reseed still
lets the checks run. One step then assembles the whole failing list — `reseed`
first, then the alias and check names — and the summary, the SMS and the run
failure all quote it, so `failing=reseed,public-offer` names both the checks
that broke and the reseed that probably broke them. A broken reseed must never
cost the deployment its smoke and its alert.

### Repository secrets the owner must add

Settings → Secrets and variables → Actions → repository secrets:

| Secret | Used by | Purpose |
| --- | --- | --- |
| `ALERT_AWS_ACCESS_KEY_ID` | prod-health, prod-smoke, staging-smoke, main-watchdog | IAM user allowed to `sns:Publish` only. |
| `ALERT_AWS_SECRET_ACCESS_KEY` | prod-health, prod-smoke, staging-smoke, main-watchdog | Its secret key. |
| `ALERT_SMS_PHONE` | prod-health, prod-smoke, staging-smoke, main-watchdog | On-call number in E.164 form. |
| `SMOKE_MEMBER_EMAIL` | prod-smoke | Optional override; defaults to `kontakt+smoke-member@togethercommunity.app`. Absent (with no default) → member checks skipped. |
| `SMOKE_MEMBER_PASSWORD` | prod-smoke | Password the smoke member is seeded with **and** signed in with. Must equal the deployment's `SMOKE_MEMBER_PASSWORD` environment variable. Set exactly one of the pair and the smoke fails. |
| `OPERATOR_SECRET_PRODUCTION` | prod-smoke | Operator secret for `POST /api/internal/reseed-acme`; must equal the production deployment's `OPERATOR_SECRET`. Falls back to the deprecated `PROD_OPERATOR_SECRET` repository secret. Absent → the reseed step prints a notice and is skipped. Sent only to the tenant host, so a dispatch against another host skips the reseed instead of leaking the secret to it. |

The creator account never signs in from the workflow, so its password lives on
the deployment only, as `SMOKE_CREATOR_PASSWORD`.

`SECRET_FINGERPRINT_READ_SECRET`, the credential of the secret fingerprint route,
is never a repository secret: no workflow reads fingerprints, and the operator
secrets above give no access to them (see
[secret fingerprints](security.md#secret-fingerprints)).

The first three already exist for `prod-health.yml`; the smoke reuses them.

### Repository variables the owner must add

Settings → Secrets and variables → Actions → repository variables. No host is
hard-coded in a workflow: every one of these falls back to the `acme` fixture on
`togethercommunity.app`, so an unset variable makes the workflow watch the
synthetic demo tenant instead of the deployment that matters.

| Variable | Used by | Fallback when unset |
| --- | --- | --- |
| `SMOKE_TENANT` | prod-health, prod-smoke, main-watchdog | `acme` — the tenant slug the production smoke variables build their default host from. |
| `PROD_HEALTH_HOST` | prod-health, main-watchdog | `<SMOKE_TENANT>.togethercommunity.app` — the host `/api/health` and `/api/health/deep` are probed on. |
| `MAIN_WATCHDOG_ACKNOWLEDGED_SHA` | main-watchdog | Empty — nothing is acknowledged. The owner sets it to the full commit at the head of `main` when that commit can get no `ci` push run (see [Main watchdog](#main-watchdog)). |
| `PROD_SMOKE_DELIVERY` | prod-smoke | Unset or `hosting`: successful Production provider events; `cluster`: ten-minute served-SHA polling instead. Manual dispatch repeats a measurement in the active delivery mode; only canonical targets count as production, and cluster dispatch also requires `main`. |
| `PROD_BASE_URL` | prod-smoke, purchase-prod-smoke | `https://<SMOKE_TENANT>.togethercommunity.app` — the deployment smoked by a dispatch that leaves `base_url` empty; `deployment_status` runs always smoke the tenant smoke host. It must be a canonical https origin, and any value other than the tenant smoke host makes such a dispatch summary-only. The purchase monitor has no fallback and rejects an empty variable before buying. |
| `STAGING_HOST` | staging-smoke, staging-links | `acme.staging.togethercommunity.app`, a host of the retired serverless staging that answers 404. Set the variable to the seeded tenant host of the Kubernetes staging: the smoke measures it, and it is published as the deployment's environment URL and pinned on the promotion pull request. |
| `STAGING_IMAGE_BUILDS` | build-staging-image | Unset / non-`true` — opt-in gate for building and publishing the Kubernetes staging image on pushes to `staging` (see [Kubernetes staging README](../../deploy/k8s/overlays/staging/README.md)). |
| `STAGING_APP_BASE_DOMAIN` | build-staging-image | Empty — required base domain embedded into the Kubernetes staging image when `STAGING_IMAGE_BUILDS=true`; an empty value stops the build before Docker runs. |
| `VERCEL_DEPLOYMENTS_URL` | staging-links | `https://vercel.com/dashboard` — the hosting provider's deployments list linked from the same places. Staging rollouts do not appear there. |

Kubernetes trigger behavior follows the `PROD_SMOKE_DELIVERY` row above and
its switching prerequisites below. Pointing `SMOKE_TENANT` at another tenant
also skips the reseed with a notice: the route rebuilds `tenant-acme` only, and
wiping it would serve no run that checks something else.

### PROD_SMOKE_DELIVERY

Today's Kubernetes path remains manual `workflow_dispatch` with the full
40-character `expected_sha` until the repository variable is switched to
`cluster`. Change it only after all three prerequisites are satisfied:

1. Production already serves a commit containing this change, including the
   alert-gate `state_written` output, so a scheduled measurement can record a
   pass marker rather than repeat a green commit every tick.
2. Drain queued and running smokes, then complete public routing and sole-writer
   acceptance before enabling cluster delivery.
3. CI is green on the promoted head for
   `app/config-regression/prod-smoke-workflow.test.ts`,
   `app/config-regression/alert-gate-action.test.ts`, and
   `app/config-regression/k3s-release.test.ts`.

## Main watchdog

`.github/workflows/main-watchdog.yml` checks whether the head of `main` has a
`ci` push run and whether production health reports that commit. It detects a
missing CI push event and a production SHA mismatch. It does not inspect Vercel
builds, signed releases or cluster manifest digests directly, so an unpublished
release or unapplied digest update shows up only as a SHA mismatch from 30
minutes after the commit. Production delivery follows the
[signed release workflow](promotion.md#runbook); the watchdog does not
perform it. It runs every ten minutes (at minutes 7, 17, … 57) and on
`workflow_dispatch`, on plain Node without an install
(`app/scripts/main-watchdog.ts`). The job is conditioned on `main`, so a
manual run from another ref that carries this workflow unchanged does nothing.
The condition is read from the dispatched ref's own copy of the workflow, so it
is a guard against accidents, not against a ref that edits it.

Its check inventory is one check, `main-delivery`, with two parts that appear
only in the reason text:

| Part | Judged from | Passes when |
| --- | --- | --- |
| ci run | 10 minutes after the commit time | A `ci` run with event `push` on `main` exists for the head commit, in any status (a red run belongs to CI; a missing one means no release tag), or the owner acknowledged the head commit (below). |
| deployment | 30 minutes after the commit time | `/api/health` on `PROD_HEALTH_HOST` reports the head commit as its `sha`. |

The health endpoint's commit is the only deployment evidence. The `Production`
deployment records for the head are read as one list only to say in the reason
how many exist; a record never passes the part, and an empty list never fails it
when health reports the expected SHA. The script applies its fixed 30-minute
grace to every head of `main`, regardless of owner release timing. It does not
inspect hosting builds, image signatures or cluster manifests. With the
ten-minute schedule a measured SHA mismatch is reported 30 to 40 minutes after
the commit; this is not a guarantee that an owner-controlled release has run.

Each run ends in one outcome:

| Outcome | When | Alert gate and SMS | Run |
| --- | --- | --- | --- |
| `failing` | At least one part is past its grace and fails (`main-delivery`), or the run could not measure (`unreachable`): a GitHub API read failed (retried once after a short delay on a network error, a server error, a 429, or a 403 that carries `retry-after`, with a bounded wait) or its answer could not be read (for example a commit date that does not parse), or the reads did not finish inside their two-minute deadline (a retry wait that would end past it is not started). | Yes | Red |
| `green` | Both parts are past their grace and pass. | Yes | Green |
| `pending` | No part fails and at least one is not measured: inside its grace, or the health read failed for a reason other than the two-minute deadline. | No | Green |

Only `failing` and `green` reach the gate. Because the inventory is one check,
a delivery incident is one stable failing set: it pages once, and fixing one
part while the other still fails sends nothing; the `RECOVERED` SMS follows the
first green run. A run that could not measure hands the gate `unreachable` with
an empty inventory, the failure outside the inventory that the rule set above
pages for as soon as the monitor is armed: a GitHub API outage that outlasts the
retry sends one SMS, stays quiet while it repeats, and is closed by the
`RECOVERED` SMS of the first green run. `unreachable` and `main-delivery` are
different failing sets, so a run that cannot measure during an open delivery
incident pages, and so does the next run that measures the incident again. A
`pending` run neither arms nor recovers the monitor. The production host never
appears in the reason, the outputs, the summary or the SMS.

Nothing can produce a `ci` push run for an old head until the next push to
`main`, so the owner can acknowledge one: the repository variable
`MAIN_WATCHDOG_ACKNOWLEDGED_SHA` set to the full head commit makes the ci run
part pass with the reason "acknowledged by the owner". It never affects the
deployment part, and a value for any other commit changes nothing.

The monitor pages through the alert gate as `main-watchdog.yml` on
`production`. It starts observe-only, and the first green run arms it.
Scheduled workflows run from the default branch, so the watchdog, and its
manual dispatch, start working only once this workflow reaches `main` with a
promotion; when that promotion is built and deployed normally, its first run
after the grace periods arms the monitor. Recovery steps are in
[promotion.md](promotion.md#recovery-the-merge-commit-is-on-main-but-nothing-ran).

## Staging smoke

`.github/workflows/staging-smoke.yml` answers the question production's smoke
cannot: *is staging still its own deployment?* It runs on every `push` to
`staging`, on a daily `schedule`, and on `workflow_dispatch` with `base_url` and
`expected_sha` inputs. The push is the primary trigger because it is the one
event this repository emits itself: a rollout to the staging cluster is a manual
step that starts no workflow. It runs
`pnpm run smoke:staging` (`app/scripts/remote-smoke.ts --staging`) against
`https://` + the `STAGING_HOST` variable, which names the Kubernetes staging host,
and always sends requests as the seeded `acme` tenant. The built-in default,
`acme.staging.togethercommunity.app`, belonged to the retired serverless staging
and answers 404. A scheduled run always uses the workflow file on the default
branch (`main`), so a change to this workflow governs scheduled runs only
after it is promoted to `main`. A manual run uses the file on the ref it is
dispatched from, so dispatch manual probes from `staging`.

A push only starts the image build; an operator then
[rolls the image out by hand](staging.md#how-a-commit-gets-there). The job
therefore first waits for the host to serve the pushed commit. It makes up to 45
requests to `/api/health` with the bypass header, stopping when `data.sha`
equals the expected commit. Each request can take up to 15 seconds, and the job
pauses for 20 seconds after each unsuccessful attempt, including the last, so
the wait lasts at least 15 minutes. A host still serving the previous commit is
a rollout that has not happened yet, not a regression, so those attempts only
wait. If none of the attempts matches, the job fails on `deployment-alias` and
reports the commit it observed without running the smoke. After a later rollout,
re-run that push run; see [Staging troubleshooting](staging.md#troubleshooting).
Once the monitor and that check have both been green, a stale alias can page on
a state change if `STAGING_SMS_ALERTS` is `true`. A scheduled run or a manual
run with an empty `expected_sha` smokes whatever the host serves.

All runs share one concurrency group, so only one measures staging at a time.
A push to `staging` or a re-run of a push run cancels a smoke run in progress,
while a scheduled or manual run waits without cancelling it. If a push run is
still pending while its predecessor stops, queuing a scheduled or manual run
cancels the pending push run. The promotion guard rejects the cancelled run,
so re-run the push run. See [Promotion Guard](promotion.md#promotion-guard).

Checks, in order:

1. `health-attestation` — `/api/health` answers a parseable attestation. If an
   expected commit was supplied, the attestation must report that commit when
   the smoke measures the deployment, even if the alias matched earlier.
2. `staging-environment` — the database is `up`, `environment` is `staging`, `production` is `false`, the schema is current.
3. `database-fingerprint` — `databaseFingerprint` differs from `PRODUCTION_DATABASE_FINGERPRINT` **and** equals `STAGING_DATABASE_FINGERPRINT`.
4. `ksef-validator` — the attestation reports `ksefValidator` as `ok`. This
   check is reported only when `staging-environment` passes in the same run,
   so a runtime that is not staging cannot clear it to page. It starts
   observe-only like any new check, and it is not reported at all when
   `health-attestation` fails.
5. `health-deep` — `/api/health/deep` answers 200 with `ok: true`.
6. `public-offer` — the seeded tenant offer lists at least one published product.
7. `public-page` — the seeded tenant storefront returns HTML.
8. `member-sign-in` — password sign-in of the seeded smoke member.
9. `member-identity` — `/api/me` reports a membership on the seeded tenant.
10. `student-courses` — the seeded smoke member sees `Acme Course` and has an accessible lesson.
11. `lesson-playback` — the seeded lesson loads with HTTP 200 and a valid student lesson envelope, and resolves a playable Bunny Stream URL.
12. `studio-tenant-settings` — skipped for the same API-key scope reason as production smoke.
13. `auth-mail-serverless` — requests a magic link for the seeded member and waits up to 90 seconds for its redacted platform send-log row to settle as `sent`. Skipped when `member-sign-in` failed, which already fails the run.

The evidence behind `auth-mail-serverless` comes from `GET /api/me/sign-in-mail/latest`,
which the smoke reads with the session of the member it has just signed in. The
route takes only `since`. The server resolves the workspace from the request,
checks the signed-in account's access there and uses that account's member ID and
current address. A row counts only when its recorded owner is that member and it
was sent to that address, so a person who takes over an address does not
see the earlier holder's mail. A row without a recorded member counts for nobody:
mail requested by an account that has no member row in the workspace yet, staff
included, reads as nothing found. The route returns only `status`, `kind`,
`queuedAt` and `settledAt`: never an address, a subject, a provider message id or
a link. `settledAt` is the time the mail transport accepted a `sent` row, not
proof of delivery to the mailbox, and is null for every other status. Unless
`APP_ENV` is `staging`, an authenticated and authorized request with a valid
`since` gets 404; other requests get their usual 401, 403 or 400.

`GET /api/internal/auth-send-log/latest` reports the same fields for the seeded
smoke member behind the operator secret. A deployment with
`INTERNAL_ROUTES=unproxied-only` answers 404 on it, and on
`POST /api/internal/sanitize-staging-secrets`, to every request that came through
the proxy, so the staging smoke does not depend on it; see
[Operator routes and the smoke](staging.md#operator-routes-and-the-smoke).

A staging deployment wired to the production database therefore fails within a
deploy instead of within days. The fingerprint is asserted against both ends:
"not production" alone would pass on a third, unknown database, and "equals
staging" alone would pass a variable someone pinned to the production value.

Until `STAGING_DATABASE_FINGERPRINT` is set, `database-fingerprint` fails with
`the staging database is unpinned: set STAGING_DATABASE_FINGERPRINT=<value>`, the
smoke prints `smoke:staging: unpinned=true` when the missing pin is its only
failure, and the workflow turns that into a green run carrying the observed
fingerprint as a `::notice::`, in the job summary and with the steps that pin it.
The owner therefore pins it once from a passing run instead of reading it out of
the database. A missing pin alone sends no failure SMS. If an earlier incident
is still open, the alert gate can send a recovery SMS when `STAGING_SMS_ALERTS`
is `true`.

Once the variable is set, any mismatch fails `database-fingerprint`. A
fingerprint matching production fails the check even without a pin. For a
mismatch to be included in a failure SMS, the monitor and check must be armed,
the alert gate must detect a change in the pageable failing set, and
`STAGING_SMS_ALERTS` must be `true`.

### Secrets copied with a database

Legacy staging databases were copied from production, so every tenant secret
they carried — SES, S3, Stripe, Bunny, iFirma, KSeF — was encrypted with the
production `SECRETS_MASTER_KEY`. Staging holds a different key, so those rows
decrypt to nothing there: `/api/health/deep` fails `tenant-secret-decryption`,
and `storage-presign` fails with it because the S3 configuration is one of the
unreadable rows. The Kubernetes staging database is not a copy: the
[migration Job](staging.md#migrations) builds it from `0000` and an operator
[seeds the `acme` workspace](staging.md#seeding), so it has no copied secrets to
sanitize.

`POST /api/internal/sanitize-staging-secrets` resolves that. Guarded by the same
`x-scheduler-operator-secret` header the acme reseed uses, it scans every stored
tenant secret, attempts to decrypt each one, deletes the ones that fail, and
records a `sanitize-staging-secrets` platform audit event carrying the counts. It
refuses with `403` when the deployment identity reports production **or** when
`DATABASE_URL` fingerprints as the production database, so the route cannot reach
production data even if someone aims it there. The routine call leaves OAuth
state alone; removing sign-in state copied with a database is the explicit
`?copied-sign-in-state=remove` mode described in
[OIDC provider](oidc-provider.md#staging-sanitation-and-copied-sign-in-state).

Once the unreadable rows are gone, `tenant-secret-decryption` and
`storage-presign` report the same "nothing configured here" result they report
for a tenant that never configured an integration: green, with no subject
measured. That is the intended staging steady state — staging then holds only the
secrets an operator entered on staging.

`staging-smoke.yml` calls the route before its checks, using the
`OPERATOR_SECRET_STAGING` repository secret. Absent secret → the step prints a
notice and the smoke runs against staging as it stands; a failing call does not
fail the job, so a sanitize problem never masquerades as a staging outage. On a
database that was never copied the route has nothing to delete.

Kubernetes staging cannot use external integrations: its network policies let
the app reach only cluster DNS, its database and the mail sink, so calls to the
providers fail. A save that checks the provider first, such as object storage,
is refused. Other credentials entered in Studio are stored with staging's key
but do not work. A [reseed](staging.md#seeding) wipes every secret of the `acme`
workspace.

### The scheduler check on a non-production deployment

Kubernetes production scheduling follows the
[Kubernetes scheduled-endpoint contract](kubernetes.md#scheduled-endpoints):
the packaged Kubernetes app configuration disables in-process tickers and the
packaged Kubernetes production manifests suspend CronJobs until operator activation.
Vercel's `app/vercel.json` is not evidence that Kubernetes production
scheduling is active, and non-production serverless deployments run without
production cron invocations. `scheduler-freshness` reports `skipped`
with `scheduler runs only on production` on every non-production deployment
instead of ageing out into a failure. The check stays
`ok`, measures no subject, and carries its reason in the report; only production
compares the last run's age against the two-hour ceiling.

Kubernetes staging has no access wall in front of it: its hosts are public, and
[sign-in is protected separately](../../deploy/k8s/overlays/staging/README.md#sign-in-on-a-public-deployment).
The smoke nevertheless still requires the automation bypass secret of the
retired serverless staging and sends it with every request as
`x-vercel-protection-bypass`. The current host ignores the header, so the
requirement is a leftover. The secret is sent only to
`STAGING_HOST_URL`. A manual dispatch targeting another host skips the smoke
with a notice. If any other event resolves to a different host, the run fails
with an error saying the staging deployment could not be measured.

A push, scheduled or manual run targeting the staging host fails before
installing dependencies if `VERCEL_AUTOMATION_BYPASS_SECRET` is missing. The
error names the secret and says the staging deployment could not be measured.
No SMS is sent, and the alert gate records no state for that run. Failures
reported by measured checks go through the gate and, when it may page, send one
SMS through `.github/actions/alert-sms` using the same credentials as
`prod-smoke.yml` and carrying `Together STAGING smoke FAILED: <failing checks>`.

The requirement lives in the workflow, not in the script:
`pnpm run smoke:staging` sends the bypass header only when
`VERCEL_AUTOMATION_BYPASS_SECRET` is set, so it can also probe a staging
deployment without deployment protection.

### Repository secret and variables the owner must add

| Name | Kind | Purpose |
| --- | --- | --- |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | secret | Leftover from the retired serverless staging: the current host ignores it, but the workflow still requires it. If absent, any run targeting `STAGING_HOST_URL` fails without measuring it. Only a manual dispatch may skip the smoke when the target is another host; no run sends the secret there. |
| `PRODUCTION_DATABASE_FINGERPRINT` | variable | The fingerprint staging must **not** answer with. Required: unset → the smoke stops before any request, the run fails and alerts as `unreachable`. |
| `STAGING_DATABASE_FINGERPRINT` | variable | The fingerprint staging must answer with. If the missing pin is the only failure, the run passes and prints the value to pin. It sends no failure SMS but can send a recovery SMS for an open incident if `STAGING_SMS_ALERTS` is `true`. |
| `STAGING_HOST` | variable | Host the smoke targets, without a scheme. Required in practice: unset → `acme.staging.togethercommunity.app`, which answers 404. |
| `OPERATOR_SECRET_STAGING` | secret | The staging deployment's `OPERATOR_SECRET`, used to sanitize secrets. Falls back to the deprecated `STAGING_OPERATOR_SECRET` repository secret. Unset → the sanitize is skipped with a notice and every check still runs. |
| `STAGING_SMOKE_MEMBER_PASSWORD` | secret | Password of the seeded smoke member, passed to the smoke as `SMOKE_MEMBER_PASSWORD`. Unset → the smoke signs in with the public demo seed password, which a staging deployment that disables it rejects. |

The workflow checks only that the bypass secret is not empty; its value no longer
opens anything on staging. Keep it set until the workflow stops requiring it.

## Purchase end-to-end on a deployed host

`pnpm run e2e:purchase:remote` (`app/scripts/purchase-e2e.ts`) buys, pays and
refunds in the payment provider's **test mode**, only in the `acme` fixture
workspace. Local e2e runs use the fake provider. Choose the deployed target
with `PURCHASE_E2E_ENVIRONMENT`:

| | staging | production |
| --- | --- | --- |
| Host | `https://<fixture host>` from repository configuration | `https://<fixture host>` from repository configuration |
| Health | `staging`, a database other than `PRODUCTION_DATABASE_FINGERPRINT` | `production`, on `PRODUCTION_DATABASE_FINGERPRINT` |
| Credential | fixture staff session (default: the seeded fixture owner) | exclusive purchase-smoke shop management key, sent in `X-API-Key` to the two purchase-smoke routes only |
| Test slot and fixtures | the runner configures the slot and provisions fixtures | the [operator reseed](#purchase-smoke-fixtures-and-machine-key) configures the slot and provisions fixtures; the runner changes neither |
| Event delivery | the runner forwards events | the provider delivers events to the registered test endpoint |
| Deployment bypass | optional; sent to the staging origin only when configured | never read or sent |

The staging mode takes its host from `STAGING_HOST` and accepts only a host of the
fixture workspace below the platform domain, never the production host. A staging
host elsewhere is refused before any request or credential is sent. The prepared
`staging-purchase-e2e.yml` workflow is
disabled until the owner records the exact-head approval required by Decision 1;
the existing staging smoke remains the only job that reads the deployment
bypass secret.

The separate `purchase-prod-smoke.yml` monitor runs after a completed
`prod-smoke`, daily, and by manual dispatch from `main`. It checks out the served SHA only
after verifying that it belongs to `main`, waits for that SHA and checks it again
in the runner. Its own `purchase-prod-smoke` concurrency group cannot displace
basic smoke jobs. Immediately before buying it waits up to ten minutes for
active basic smoke runs with a pending or running `smoke` job; an unreadable
Actions API or deadline stops the purchase before any commit status is published.
API reads allow three attempts with two-second pauses; timeout and API failure
have distinct messages. A new deployment can
still start reseeding during purchase: a missing order after a successful checkout
start (fixture reseed or a lost order) or a changed served SHA makes the result inconclusive, and provider cleanup
still runs. The cluster marker is recorded before reseeding,
so a failed reseed does not hide a deployed SHA; an attempt marker, including handled failures before purchase, prevents the
same cluster SHA from buying again on every smoke poll. The purchase job rechecks
that marker after acquiring its concurrency group, with three read attempts. A
failed marker read records no attempt, so the next run can measure that SHA. Two probes for the same SHA cannot both start purchases. After a recorded failure
before purchase, that commit is next measured by a daily or manual run; a newer
served commit can supersede it. Without a marker, the
probe reads health and retries an unattempted SHA after queued cancellation,
unless another purchase run is active. It stores the most recent target, so a
rollback to a previously tested SHA is measured again. Skipped purchase and
status jobs use unique concurrency groups. Purchases share only their own single
pending slot; verify that an intended manual repeat actually ran.
A failed probe or a foreign manual dispatch host fails without buying. This
workflow has no alert secrets, alert state or SMS steps; failures appear in the
workflow and, after an actual purchase attempt, in the commit status.
Set repository variable `PROD_BASE_URL` to `https://<fixture host>` from repository
configuration. An empty value stops before buying with a configuration error.
Cluster delivery mode uses the
existing `PROD_SMOKE_DELIVERY=cluster` health-polling path. Four orders per run
fit the application limit of 40 new checkouts per UTC day; a 300-test-order cap
requires reseeding after at most 75 complete runs without reseeding. Refunded
orders still count. The runner is invoked once per job. The next daily, manual
or deployment run performs the next measurement.

The monitor publishes commit status `purchase-after-deploy` on the SHA read from
production health: `success` / `Purchase passed`, `failure` / `Purchase application
failed`, or `error` / `Purchase inconclusive`. Application HTTP, network, timeout
and redirect failures produce `failure`, including at target, key and purchase
preflight. Configuration errors, provider-only outages, deployment changes,
cancellation, cleanup-only failures and execution deadlines produce `error`.
An expected-SHA mismatch publishes no status on the unrelated served SHA. Separate status writers hold
`statuses: write`; the purchase job and execution observer have read permissions
only. The target resolver waits up to five minutes for the expected SHA; the
purchase job checks it once more after setup, without another wait window.
A read-only observer checks the current run attempt's jobs and permits `pending`
only after the purchase step starts. A queued or displaced run writes no status
and preserves the previous terminal result. The terminal writer runs only after
an actual attempt; cancellation after an observed start produces `error`.
The observer allows 35 minutes for queueing and execution and holds no
purchase execution lock. A newer run's status takes precedence. Status API reads and
writes share three retries, with ownership rechecked before each write. If
health exposes no SHA or the GitHub API is unavailable, status publication
cannot be guaranteed; the workflow reports the setup failure instead of guessing a commit.

Exit codes are 0 (passed), 1 (failed check), 2 (invalid configuration),
3 (provider-only inconclusive) and 4 (deployment changed during the run). No
inconclusive result is retried in the same job. Provider-only failures name
`provider-unavailable`. Production paid-event polls allow 45 seconds per scenario
and refund polls 60 seconds each. `rate_limited` responses wait for
`retryAfterSeconds` only when it is a valid positive integer and the full wait
fits in the current request/poll deadline; otherwise no wait is started. Business
caps without that field immediately produce their named preflight `error`. This repeats a rate-limited request, not the purchase measurement.
The invocation has a four-minute measurement deadline and a seven-minute outer
limit, within a 25-minute job budget including setup and up to ten minutes waiting
for basic smoke. The remaining three minutes reserve 60 seconds for four parallel
cleanup lanes (each at most four requests of 15 seconds), 60 seconds for the final
access poll, 15 seconds for final health and 45 seconds of margin. Cleanup uses the
original request budget even after measurement ends. The final health
check after cleanup must still report the initial SHA; drift prevents success for that SHA. Logs contain
check names and safe configuration guidance,
without provider identifiers or response bodies. `--validate-config` makes no
requests.

The runner refuses redirects, refuses a missing pinned production fingerprint,
and checks `/api/health` before issuing credentials. Both modes require
`rk_test_` and `pk_test_` provider keys and reject live-mode provider objects.
Production never signs in and sends no password, session cookie or deployment
bypass. The purchase-smoke route requires the fixture's own test slot and an
empty live slot.

### How a test payment completes without a person

The provider documents that its hosted Checkout page has security measures that
prevent automated testing
([Automated testing](https://docs.stripe.com/automated-testing)). The runner
instead creates a card payment method from `tok_visa` and confirms it via
`/v1/payment_pages/<session>/confirm`, the method used by the provider CLI's
`checkout.session.completed` trigger. Before confirming, it checks the test
session ID and that the total matches the fixture price, including any required
delivery. It supplies a delivery address and rate when the session collects
them and accepts provider terms when required. The confirmation endpoint is not
in the public API reference; a provider-side change fails the named payment
step. Provider response details stay out of CI logs. Keep the run volume low:
test mode is rate-limited more strictly than live mode
([Testing](https://docs.stripe.com/testing)).

### Production checks

1. `target` — `/api/health` reports production and the pinned database fingerprint.
2. `shop-key`, `cleanup-previous`, `preflight`, `key-expiry` — authenticate through the own-result route, refund tagged paid leftovers owned by the same key, then start the fixed digital checkout. The server validates all four fixture selections, the empty live slot, workspace-owned test slot, member and legal settings before confirmation. Missing keys, refused keys and missing fixtures/test slot have distinct safe guidance; the server does not say whether a refused key is unknown, revoked or expired. A leftover paid course order stops the run before buying with `leftover paid test order; reseed required`. A key expiring within seven days prints a rotation notice; reseeding never extends it.
3. `start-<scenario>` and `pay-<scenario>` — one run ID covers `digital-course`, `parcel-courier`, `parcel-locker` and `bundle-locker`. The machine key starts each fixed test checkout; the sandbox publishable key completes it. Expected totals are 99.00, 40.99, 37.99 and 136.99 PLN respectively.
4. `paid-<scenario>` — polls the return page's public `GET /api/public/checkout/session-status?session_id=…` and the machine-key result. The public response must say `paid`, `mode: test`, `purchaseKind: one_time`, and bind `clientReference` to the started checkout reference; the own-checkout result must say `paid: true` and include an applied paying receipt (`checkout.session.completed`, or `checkout.session.async_payment_succeeded` when the payment settles after an unpaid completion) whose event ID and type match a stored provider event for that session that records the session as paid.
5. `order-content` and `course-access` — validate saved test order totals, PLN currency, fixture product IDs, quantities, unit prices, shipping fee/kind, locker code and bundle sales link. Address and phone are compared on the server and returned only as matching booleans. Digital access must be active and linked to this order by the grant ID recorded during fulfillment in the same payment transaction; pre-existing access alone is insufficient. Purchase fixtures use a separate course, with no seeded grant, so the existing learning smoke access does not mask a missing purchase grant.
6. `delivery` — collects `pending_webhooks` for the checkout events in the program result; the count is informational, not a pass condition. CI logs print only safe check summaries.
7. `api-version` — checks the received API version recorded on each checkout receipt (missing versions fail) and requires the test endpoint's configured version to equal the pinned webhook API version from the provider's Webhook Endpoints API.
8. `refund-full` and `refund-partial` — use the provider API to refund all of the digital course and 5.00 PLN of the courier parcel. The runner re-reads the test session it paid and refuses an unrelated payment intent. The provider retry key is derived from the run ID and scenario. The own-checkout result must show the expected refund state and amount and an applied `charge.refunded` receipt for that amount. Full digital refunds must retain access while another paid fixture order funds it.
9. `replay` — reads the confirmed parcel-locker session in API version `2020-03-02` and in the pinned webhook version. It runs both payloads through the local adapter and checks the total, the 12.99 PLN delivery fee and the Polish delivery address. The replay posts nothing to the deployed host.
10. `cleanup` — finally refunds the remaining paid amount of every started scenario and checks successful provider refunds. Interrupted cleanup is retried by the next run's owned-session sweep, including after reseeding removed its order. It retains checkout/order records and does not expire unpaid sessions or recover older sessions without the new reference metadata. The scan uses a seven-day creation window,
   capped at 2,000 sandbox sessions. A separate, paginated refund inventory over the same creation window sums only
   successful refunds by payment intent and filters out fully refunded sessions
   older than ten minutes without application reads. Both inventories have a
   2,000-record page bound; an overflowing refund inventory produces `error`. Ten minutes
   covers the seven-minute runner plus webhook settling; fresh refunds still get
   reconciled. Unrefunded sessions take priority, newest first. At most eight
   owned sessions and 32 application requests (including rate-limited attempts) are
   handled per sweep. Results returning `not_found` consume requests, but no owned
   session slot. Additional owned unrefunded sessions stop buying with `error`;
   the next run continues cleanup. A preserved full-refund receipt avoids creating
   another refund. Older sessions require operator cleanup.
   The listing and refund sweep is bounded to 90 seconds; only afterwards does
   one shared 60-second application reconciliation window start. Missing orders
   after reseed need no reconciliation, but their provider payment must still be
   fully refunded. A missing result during polling also resolves that entry.
   A provider refund not yet applied stops new purchases with `error`. Sessions
   older than ten minutes are no longer checked against application state once
   fully refunded at the provider: parcel reconciliation then needs operator
   inspection; the retaining paid-course-order guard still protects course
   purchases. The 32-request budget can shorten reconciliation for a large backlog,
   and webhooks at the polling boundary can miss the window; both produce `error`.
11. `course-access-refunded` — after cleanup, waits for the full digital refund and verifies that no other paid test order funds the course and the linked grant is inactive. The bundle contains the same course, so revocation is checked after its cleanup refund too.

`pending_webhooks = 0` means the provider stopped retrying, not that the
platform applied the event; the applied state is proven only by the receipt,
which the server writes in the same transaction that applies the event.
An event fetched from the Events API is the provider's stored object, not the
body the endpoint received; the receipt's event id and API version are what
the server recorded on application.
The production refund check proves inbound refund reconciliation (a
provider-side refund reaches the order), NOT the staff refund flow.

#### Not verified on production

- The public purchase entry point and browser checkout flow: production starts
  purchases through the dedicated purchase-smoke route.
- The staff refund flow.
- Test-mode coupon refusal.
- Stock movement.
- Fixture provisioning through staff routes.
- Purchase e-mail and invoicing.
- Carrier shipment creation and label purchase for parcel orders.
- Application reconciliation of every parcel cleanup refund (the digital grant revocation is checked).
- Cleanup of checkout/order records; refunds leave test records by design.

The own-result projection is limited to the fixture workspace, test mode and the
same key's checkout reference. An order outside those boundaries is not found.
Only fixture identifiers, amounts, delivery kind/locker code and matching
booleans are returned; buyer details and internal grant/order identifiers are
omitted. Reseed the purchase fixtures after this change to provision the separate purchase course and update its bundle. Older receipts without fulfillment provenance cannot prove linked
access.

Test fulfillment suppresses purchase e-mail and live stock effects. The run
does not assert invoice/accounting state, purchase e-mail, notifications,
shipment/label creation, legal URL availability or browser checkout behavior.
Those require separate fixture-only mail/accounting/carrier sandbox tests;
actual live delivery cannot be inferred from a payment sandbox. The first production run must still prove that the
registered test webhook endpoint delivers events.

### Staging checks and forwarding

The staging runner checks target identity and signs in as fixture staff. It
confirms the workspace (`tenant-acme`) and an owner or admin role, and stops
before writing if four new orders would exceed `PURCHASE_E2E_TEST_ORDER_CAP`
(default 300). It checks that the live slot is empty, configures the test slot
and provisions the rates, product, prices, stock and bundle. It verifies the
specific test-mode coupon refusal. Both InPost rates require a Polish mobile
number: the locker, courier and sales-link bundle checkouts send the fixture
number `+48500000000`, and the digital checkout sends no shipping. For each
purchase the runner checks the paid test order's amount, product lines, delivery
(including the fixture number and locker code where applicable) and sales link,
and confirms that stock did not move. It checks that the run's events
were signature-verified, reads the endpoint's pinned version, and replays the
parcel-locker payment locally as in production. The staging refunds are staff
refunds: the whole digital order and 5.00 PLN of the parcel-locker order. The
runner checks both the order's reconciled refund and the provider refund of the
same payment naming the staff refund job.

Running the staging mode from CI is proposed in Decision 1 of
[the purchase end-to-end record](decisions/2026-11-25-purchase-e2e.md). Only the
repository owner's personal approving review on PR #548 for the exact proposed
head commit can approve the decision. That same head must pass the applicable
repository merge gates. Approval does not carry over to another head. Record
the approved SHA, review link and date in `app/CLAUDE.md` (Staging purchase run)
before enabling a job. Decision 1 does not change the staging review gate or
allow a new job to read the bypass value under the current rule. A separate,
owner-approved gate change must be in effect and permit exactly one additional
job before a follow-up workflow may read it. The owner may run the staging mode
by hand from their own machine.

The proposed job would hold the staging fixture creator/owner account's full
session. The runner uses that session to write the fixture's test webhook
secret. Whoever controls the job could change any fixture workspace secret or
setting, create test orders and refunds there, and send requests past staging
deployment protection. The session would carry any other staging roles assigned
to the account, but the proposed grant is for the fixture workspace only. The
runner checks the fixture target and payment test mode, but those checks do
not restrict the full session. The proposed job must not override the fixture
account email. Production data, live payments and hosting credentials are
outside the grant. The runner tries the publicly seeded demo password if the
optional password secret is absent. Removing that secret alone does not
revoke sign-in, and removing the job does not revoke copies already obtained.
A fixture reseed can restore the demo password unless staging has a non-demo
`SMOKE_CREATOR_PASSWORD`; see Decision 1 for stopping runs, rotating affected
credentials and revoking existing sessions.

The provider cannot deliver to staging behind deployment protection. The
runner generates a signing secret, stores it as `stripe.testWebhookSecret`,
reads its own checkout and refund events from the Events API, then signs the
stored objects and posts them to
`/api/webhooks/stripe/tenant-acme?mode=test` with the staging bypass header.
This tests ingestion of the stored-event payload, not the provider's delivery,
signature or exact received body. The registered test endpoint stays in the
sandbox; the provider's direct deliveries to the protected host fail until it
stops retrying. The forwarder signs `<timestamp>.<body>` with HMAC-SHA256 and
sends `t=<timestamp>,v1=<signature>`.

The staging restricted key needs the permissions listed for the test-mode
card, including Charges and Refunds write access, and Events read access. Its
sandbox is separate from production. Test-slot configuration removes previous
endpoints for the workspace and slot in its sandbox.

### Configuration and production sandbox permissions

The staging and production credentials are independent. Neither environment
falls back to the other environment's secrets. Staging purchases use values
from the environment of a run started by hand. The proposed job would read the
staging values from repository secrets only once the approval and gate
requirements above are met.

| Variable | staging | production |
| --- | --- | --- |
| `PURCHASE_E2E_BASE_URL` | `https://<fixture host>` from repository configuration | `https://<fixture host>` from repository configuration |
| `PURCHASE_E2E_ENVIRONMENT` | `staging` | `production` |
| `PRODUCTION_DATABASE_FINGERPRINT` | database staging must not use | pinned production database |
| `STRIPE_TEST_RESTRICTED_KEY_STAGING` | staging sandbox restricted test key | not read |
| `STRIPE_TEST_PUBLISHABLE_KEY_STAGING` | staging sandbox publishable test key | not read |
| `PURCHASE_E2E_STAFF_PASSWORD_STAGING` | optional fixture owner password; defaults to the public seeded demo password | not read |
| `PURCHASE_E2E_STAGING_HOST` | configured staging fixture host, without scheme; supplied from `STAGING_HOST` | not read |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | staging bypass value; the staging smoke is its only current CI reader | not read |
| `PURCHASE_E2E_PRODUCTION_SHOP_KEY` | not read | exclusive purchase-smoke machine key issued by the fixture workspace's verified owner |
| `PURCHASE_E2E_PRODUCTION_STRIPE_KEY` | not read | runner restricted `rk_test_` key of the dedicated production fixture sandbox |
| `PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY` | not read | `pk_test_` key of that same sandbox |

`PURCHASE_E2E_RUN_ID` is optional in both modes and defaults to the current
Unix time in milliseconds. Production uses `https://<fixture host>` from repository configuration, checked against the runner's fixed fixture origin; staging targets the configured `STAGING_HOST` when it is a staging host of the fixture workspace below the platform domain.
Also optional on staging only:
`PURCHASE_E2E_STAFF_EMAIL`, `PURCHASE_E2E_EXPECTED_DATABASE_FINGERPRINT`,
`PURCHASE_E2E_LOCKER_CODE` (default `WAW01M`) and `PURCHASE_E2E_TEST_ORDER_CAP`.

Use one provider sandbox **only for this production fixture**, with two
separate restricted `rk_test_` keys and the same sandbox's `pk_test_` key.
The provider keys do not inherit the shop key's workspace/checkout limits.
See the provider's [key permissions reference](https://docs.stripe.com/keys/permissions-reference).

**Deployment key: `SMOKE_PURCHASE_STRIPE_TEST_KEY`.** The reseed configures
webhooks and the server uses this key for checkout sessions and reconciliation.

| Resource (Dashboard) | Level | Permission | Calls it covers |
| --- | --- | --- | --- |
| Webhook Endpoints | Write | `webhook_write` | `POST /v1/webhook_endpoints`, `DELETE /v1/webhook_endpoints/{id}`, `GET /v1/webhook_endpoints` (slot configuration and cleanup) |
| Checkout Sessions | Write | `checkout_session_write` | `POST /v1/checkout/sessions`, `POST /v1/checkout/sessions/{id}/expire` |
| Charges and Refunds | Read | `charge_read` | `GET /v1/refunds`, `GET /v1/refunds/{id}` (refund reconciliation) |
| everything else | None | | |

Studio's permission check reports the coupon, promotion-code, Invoices (read,
`invoice_read`) and refund-write permissions as missing for this key. These
permissions are not needed here.

**Runner key: `PURCHASE_E2E_PRODUCTION_STRIPE_KEY`.** Only the runner holds
this key; it never reaches the deployed application.

| Resource (Dashboard) | Level | Permission | Calls it covers |
| --- | --- | --- | --- |
| Checkout Sessions | Read | `checkout_session_read` | `GET /v1/checkout/sessions`, `GET /v1/checkout/sessions/{id}` (without expansion) |
| Events | Read | `event_read` | `GET /v1/events` |
| Charges and Refunds | Write | `charge_write` | `POST /v1/refunds` (the provider-side refund), `GET /v1/refunds` |
| Webhook Endpoints | Read | `webhook_read` | `GET /v1/webhook_endpoints` (reports the endpoint's API version) |
| everything else | None | | |

The runner key cannot configure webhooks or create Checkout Sessions. The
publishable key completes payment via `POST /v1/payment_methods` with `tok_visa`
and `GET`/`POST /v1/payment_pages/{id}[/confirm]`.

### Records and scheduling

Both modes create test orders and checkout snapshots in `tenant-acme`; the
records stay out of live access, revenue, exports and reconciliation. Production
uses the synthetic smoke member and produces checkout bindings and applied-event
receipts. Its refunds originate at the provider and never create a staff refund
job. Staging writes fixture settings, registers a test webhook and stores the
forwarder's signing secret; its orders use the `purchase-e2e:<run id>` reference
and its staff refunds may wake the shared refund dispatcher. Production orders
are removed by the next fixture reseed and staging orders by the next reseed of
the `acme` workspace. A test-mode purchase never sends Together e-mail.

The production monitor uses a separate concurrency group from the read/sign-in
smoke. The staging workflow stays disabled until Decision 1's
exact-head approval and applicable gates are recorded. It references no bypass
secret. No purchase workflow runs on a pull request.

## The smoke tenant

Production carries one permanent synthetic tenant, `acme` (`tenant-acme`). It is
the seed's acme fixture — the same rows local development and the e2e suites
get — so smoke assertions can name known content:

| Fixture | Value |
| --- | --- |
| Tenant | `tenant-acme`, slug `acme`, name `Acme Courses` |
| Creator | `kontakt+smoke-creator@togethercommunity.app` |
| Smoke member | `kontakt+smoke-member@togethercommunity.app`, granted `product-acme-course` |
| Passwordless member | `student2@together.dev` |
| Published product | `product-acme-course` — `Acme Course` |
| Course | `course-acme` — `Acme Course`, one module, one lesson with a Bunny Stream video |

Only the password source differs by environment. Locally and in e2e both
accounts are seeded with the shared demo password; on production the seed reads
`SMOKE_MEMBER_PASSWORD` and `SMOKE_CREATOR_PASSWORD` and refuses to run when
either is unset or equal to the demo password, so the demo password can never
reach a production database.

### What is hidden

The tenant is marked by its identity (`SMOKE_TENANT_ID` in
`core/domain/smoke-tenant.ts`), not by a column — no migration, and the marking
travels with the fixture:

- **Tenant directory.** `createTenantDirectory(db, production)` drops it from
  `listAll()`. That is the only cross-tenant enumeration reaching a public
  surface (`/api/health/deep`), so on production the synthetic tenant is neither
  listed nor probed there. The platform exposes no other public tenant listing;
  `GET /api/tenants` returns the caller's own staff workspaces and member communities.
- **Marketing.** On production the marketing SES credential resolver refuses the
  tenant with `broadcasts_disabled`, and every marketing send — campaign
  dispatch, the M2M send API, the send-to-self test — resolves credentials
  before it reaches SES, so none of them can leave the platform. `campaignTick`
  additionally returns an empty, no-op result for the tenant so no campaign is
  even leased. Off production the tenant is an ordinary demo tenant and
  campaigns run.
- **Transactional e-mail.** On production the layered sender routes its messages
  to `createSinkEmailPort`, which logs `[email-sink] to=… subject=…` and drops
  the message. Sends are recorded with the `platform` transport, because no
  tenant integration ran.

### Purchase smoke fixtures and machine key

Set `SMOKE_PURCHASE_STRIPE_TEST_KEY` to an `rk_test_` restricted key from a
sandbox dedicated to the synthetic workspace. The operator reseed seeds two
shipping rates (courier: 15.99 PLN; parcel locker: 12.99 PLN), terms and privacy
URLs, the 25.00 PLN physical product with its active price and 1000 units of
stock, a separate 99.00 PLN purchase course (23% VAT, no seeded access), and
the unlisted parcel-and-course bundle sales link. It configures only the TEST payment slot through the shared Stripe
configuration path, including provider-managed webhook registration. Without
this variable, the normal smoke seed is unchanged. A malformed key is ignored
with a warning. The reseed response includes `testPayments`: `configured`,
`not-configured`, or `failed`; check this field before running purchases.
A provider refusal is `failed`, and the audit detail names only its error code.
`prod-smoke` logs and summarizes only these fixed values. `failed` and
`not-configured` warn that test payments are NOT set up without making the
reseed a production outage; an unreadable response fails with the reseed result
NOT CONFIRMED. A green smoke therefore does not prove payment setup. The separate
purchase monitor always validates the fixtures and slot itself before paying.

Configuration runs after the reseed transaction commits, so the reseed writes
its `reseed-acme` audit row first with the detail `test payments pending`, then
a second row with `test payments configured` or `test payments failed: <code>`.
A thrown failure while storing the payment secrets removes the new webhook
endpoint and reaches the server error seam: the route answers a bare `internal`
error, and the pending row is the only audit record. The reseeded workspace
stays in place; reseed again once the cause is fixed.

A verified owner of `tenant-acme` issues a shop management key with
`purpose: "purchase-smoke"`, `scopes: []`, `mode: "direct"`, a name and
an absolute expiry no more than 30 days away. The existing owner key-revocation
and purge controls apply. The secret is returned once. Neither issuance nor
renewal is available to machine keys. Issue it signed in as the seeded fixture
owner: authentication checks that the issuer still owns the workspace, and the
reseed re-creates only that owner's grant, so a key issued by another owner
stops authenticating after the next reseed.

The key grants only two routes:

- `POST /api/m2m/shop/purchase-smoke/checkouts`: JSON `{runId, scenario}`;
  scenario is `digital-course`, `parcel-courier`, `parcel-locker`, or
  `bundle-locker`. Returns `{runId, scenario, reference, sessionId, url}`.
- `GET /api/m2m/shop/purchase-smoke/checkouts/:reference/result`: returns
  that key's checkout identity, paid state, refund state, the largest cumulative
  refunded amount among applied refund events, and applied-event receipts
  (received event id, type and API version, application time and observed refund
  amount). It also returns the saved fixture order projection and order-linked
  course access, with address/phone matching booleans instead of buyer details.
  A missing version remains null, not an inferred provider version.

All checkouts use the existing synthetic smoke member, TEST mode and fixed
fixtures. Locker scenarios use `WAW01M`. No caller-selected buyer, product,
price, amount, workspace, return URL or payment mode is accepted. A missing test
slot or any configured live slot refuses checkout. The workspace cap is 40
checkouts per UTC day, including pending checkouts; a repeated key/run/scenario
returns the existing checkout rather than creating another. That retry still
needs a valid key, an unchanged test slot and no live slot, but not unchanged
fixture settings or products.

Reseeding preserves existing purchase-purpose keys, revocation state, original
absolute expiry, request and lifecycle audit, rate-limit buckets and checkout
bindings inside the same transaction. It does not mint, extend or un-revoke a
key. Other shop keys are removed. Key mutations and checkout creation serialize
with reseeding. The reseed still removes orders: an old binding is not a fresh
purchase, and its result is unavailable after that order is removed. Use a new
run id after reseeding; retained bindings keep the daily cap from resetting.

Receipts are written in the same transaction that applies a payment or refund
event to that order (a state change, or a larger cumulative refunded amount),
never on signature acceptance or event handling alone. An unpaid completion
writes none; its later asynchronous settlement writes the paying receipt. A late
partial refund after a full refund and a duplicate full refund produce no new
receipt.
A provider refund tests
inbound refund reconciliation, not staff refund authorization or dispatch.
The runner needs a separate restricted provider key from this same exclusive
sandbox, without webhook-configuration permissions. It does not receive the
operator secret or server configuration credential.

### Reseeding the smoke tenant

`POST /api/internal/reseed-acme`, authenticated by the
`x-scheduler-operator-secret` header, wipes and re-applies **only**
`tenant-acme`. `prod-smoke.yml` calls it before the checks.

The header is matched against `OPERATOR_SECRET`, the one name every environment
uses for the internal operator routes. `PROD_OPERATOR_SECRET`,
`STAGING_OPERATOR_SECRET`, `CRON_SECRET` and `EMAIL_DISPATCH_SECRET` are still
accepted, in that order, so a deployment can be migrated without downtime; all
four are deprecated and exist only until every environment sets `OPERATOR_SECRET`.
A deployment that gives the workflow its own operator secret can rotate it
without touching the secret its scheduled jobs authenticate with.

The run is transactional, takes the same class of advisory lock as the full
reseed, and writes a `reseed-acme` row into `platform_audit_events`. Unlike
`POST /api/platform/data-reset` it is allowed on production by design — the
tenant is synthetic — so it deliberately skips `productionResetRefusal`. The
fingerprint guard still protects the full reset.

Before any run, the passwords are resolved. On production, and on any database
when `DEPLOYMENT_EXPOSURE=public`, both `SMOKE_MEMBER_PASSWORD` and
`SMOKE_CREATOR_PASSWORD` must be set and must differ from the shared demo
password. Otherwise the server logs the reason at startup and the route answers
an authenticated call with an `internal` error saying the reseed is not
configured, and `pnpm run reseed:acme` prints the reason and exits with code 1.

Four checks inside the transaction refuse the run with a `conflict` error
carrying the reason; a refusal rolls the whole run back, wipe included:

- `tenant-acme` exists under a slug other than `acme`;
- `tenant-acme` has any member whose e-mail is neither on `@together.dev` nor
  one of the two smoke accounts;
- `tenant-acme` holds a marketing consent from an address outside that same set
  — a public surface the fixture never uses, so the row belongs to a real person
  and its consent evidence must not be wiped;
- with `DEPLOYMENT_EXPOSURE=public` only: after the removals listed below, a
  seeded account still accepts the shared demo password.

What the run removes and rewrites depends on the exposure mode.

With `DEPLOYMENT_EXPOSURE=private` (or unset):

- every row of `tenant-acme` in the tenant-scoped wipe tables, and the
  `tenants` row itself. The `purchase-smoke` shop management keys, their
  events, rate-limit buckets, checkouts and receipts are read first and
  written back after the re-seed;
- the global `user` and `account` rows of the two smoke accounts,
  `kontakt+smoke-creator@togethercommunity.app` and
  `kontakt+smoke-member@togethercommunity.app`, are not removed but rewritten:
  `user` and `account` carry no tenant column, so re-creating the fixture
  resets their password and timestamps.

With `DEPLOYMENT_EXPOSURE=public`, the same, and then across all workspaces,
for every seeded account — every `user` whose e-mail ends in `@together.dev`,
plus the two smoke accounts:

- each `account` row of the `credential` provider whose password hash matches
  the shared demo password is deleted. The smoke accounts carry their
  configured passwords by then, so this hits the other seeded accounts;
- each `session` row is deleted, the smoke accounts' sessions included.

The run reports these two deletions as `account` and `session` entries in its
summary. All of these addresses are platform-owned and allow-listed by the
guard, so no real person's credential is in reach — but the run is "only
`tenant-acme`" in the tenant-scoped tables, not in the auth tables.

Manually, against any database:

```bash
DATABASE_URL=… SMOKE_MEMBER_PASSWORD=… SMOKE_CREATOR_PASSWORD=… pnpm run reseed:acme
```

The script decides whether it is writing to production from the process
environment **and** from the fingerprint of `DATABASE_URL` against
`PRODUCTION_DATABASE_FINGERPRINT`, so an operator laptop with no `NODE_ENV` set
still cannot write the demo password to the production database. On any other
database both passwords may be omitted and the demo password is used.
`pnpm run db:seed` uses the same test and refuses outright, because the full
demo fixture has no business on production.

## External monitor (owner-side, no code)

Configure one uptime monitor per URL in Better Stack or UptimeRobot. Both
endpoints are unauthenticated, so no header or credential is needed.

| URL | Expected | Interval | Timeout | Confirm before alerting |
| --- | --- | --- | --- | --- |
| `https://<tenant-host>/api/health` | HTTP 200 and body contains `"database":"up"` | 5 min | 15 s | 2 consecutive failures |
| `https://<tenant-host>/api/health/deep` | HTTP 200 | 5 min | 30 s | 2 consecutive failures |

Notes for the monitor configuration:

- Keep the interval at 5 minutes or slower. The deep endpoint is capped at 12
  requests per minute per address and answers from a 60-second cache, so a
  faster poll buys no freshness and only risks a 429.
- Treat 429 as "monitor misconfigured", not as an incident.
- Route both monitors to SMS on the same on-call number as
  `ALERT_SMS_PHONE`, so every alert path lands in one place.
- The GitHub-scheduled `prod-health.yml` probe runs hourly and stays as the
  backstop if the external monitor account lapses; the two are deliberately
  independent.
