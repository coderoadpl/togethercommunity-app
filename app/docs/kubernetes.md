# Running Together on Kubernetes

This is the contract between the application image and a Kubernetes
deployment: what to build, which commands to run, which ports and probes to
wire, which environment variables the processes read, and which scheduled
calls replace the platform crons in [`vercel.json`](../vercel.json). The
[packaged manifests](../../deploy/k8s) describe the container interface; keep
installation-specific delivery resources in your deployment configuration. The
[self-host guide](self-host.md) covers the single-machine Compose stack. It
runs the same Node entry, so the shutdown sequence and the not-found answers
described here apply there too. Its guide covers the separate Compose runtime
configuration.

## Image

Build the app image from the commit you intend to run. Check out full Git
history and use [version derivation](versioning.md) to supply a matching
version and SHA. Select image publication and signature policy in your deployment
configuration.

The browser bundle embeds its configuration at build time, so the values
below are build arguments, not runtime settings. None of them is a secret;
never pass a secret as a build argument, because build arguments are visible in
the image history.

| Build argument | Value | Effect |
|---|---|---|
| `APP_VERSION` | Derived from full Git history before the build | Stamped into the image's `package.json`, so `/api/health`, trace metadata and the browser stamp report it. In local builds, empty keeps the committed manifest version. |
| `APP_COMMIT_SHA` | `git rev-parse HEAD` | Embedded in the browser bundle and kept as the image's runtime default, so the server and the browser report the same commit. |
| `APP_BASE_DOMAIN` | The multi-tenant base domain | Embedded in the browser bundle for tenant and sign-in routing, and kept as the runtime default. Empty builds a single-tenant bundle. |
| `VITE_SENTRY_DSN` | The public browser DSN, or empty | Enables browser error reporting. It ships to every browser and is not a credential. |

For a local build from a full clone, with Node 24:

```bash
cd app
docker buildx build --platform linux/amd64 --load \
  --build-arg APP_VERSION="$(node scripts/derive-version.ts)" \
  --build-arg APP_COMMIT_SHA="$(git rev-parse HEAD)" \
  --build-arg APP_BASE_DOMAIN=example.com \
  --tag together:"$(git rev-parse --short HEAD)" .
```

Name the nodes' platform with `--platform`; without it the image gets the
workstation's architecture, and an `arm64` image does not start on `amd64`
nodes. The `builder` stage runs on the build machine's own platform
(`FROM --platform=$BUILDPLATFORM`), because its output is JavaScript and the
web bundle; only the dependency and runtime stages are built for the target
platform, so a cross-build does not run the web build under emulation. That
needs BuildKit (`docker buildx`, the default builder of current Docker and
Compose releases); the deprecated legacy builder rejects `$BUILDPLATFORM`.

The Docker build context excludes `.git`, so the version has to be derived
before the build. Do not set `APP_COMMIT_SHA` in the pod environment: the image
already carries it, and a different runtime value would make the server and the
browser disagree. `APP_BASE_DOMAIN` in the pod environment must equal the build
argument. The image labels `org.opencontainers.image.version` and
`org.opencontainers.image.revision` repeat the two identity values.

## Database backup runner

The [backup image licensing reference](decisions/2026-12-13-backup-jobs.md)
lists the closed shared-library set, CA certificate bundle, Debian licence
texts and exact-source obligations. The repository supplies a runner and image
recipe; choose backup schedules and alert policy in your deployment configuration.

Build the PostgreSQL 17 and age backup image from `deploy/backup.Dockerfile`
with `app/` as the build context. No release workflow publishes or signs it yet;
reference the image you built by digest in the deployment. Run it with exactly
one argument: `backup`, `monitor`, `integrity`, or `retention-check`. The image
sets UID/GID `65532:65532`. In the pod spec, set the container's
`readOnlyRootFilesystem` to `true` and mount a writable `emptyDir` at `/work`,
so any plaintext dump left by a forcibly terminated run is removed with the pod.
Only `backup` receives the database connection and age public recipient; the
other modes use read-only object storage credentials. No mode decrypts or
removes stored backups.

The image stores Debian package copyright notices under
`/usr/share/licenses/<package>`. Use `/usr/share/licenses/PACKAGES.tsv` for the
exact source package versions, `/usr/share/licenses/SOURCES.tsv` for the
exact-version source download addresses, and `/usr/share/licenses/NOTICE` for
retrieval instructions; bundled npm package notices are in
`/usr/share/licenses/runner/THIRD-PARTY-NOTICES.txt`.

- `backup` requires PostgreSQL TLS with `sslmode=verify-full` and uses the
  image's CA bundle unless `sslrootcert` is supplied in the database URL. It
  creates new objects only; an existing key fails the job. The manifest's row
  counts describe the source just before the dump: the query finishes before
  `pg_dump` opens its own session, so intervening changes can make the counts
  differ from the dump.
- `backup` and `integrity` take `BACKUP_AGE_RECIPIENT_SHA256` from a ConfigMap,
  separate from the Secret carrying the recipient. Use the lowercase SHA-256
  hex digest of the exact recipient string without an added newline.
- `integrity` checks the newest complete set that carries `recipientSha256` and
  is no more than five minutes ahead of the runner's clock. It logs the key
  bases of skipped future sets and newer sets without that field. The job fails
  without trying an older set if none qualifies, if the selected set is at least
  36 hours old by its key timestamp, or if its digest differs from the configured
  digest. It requires positive manifest counts for every configured core table
  without comparing them with the dump. Once a set is selected, the result
  includes its key base (`backupKey`) and age in whole hours (`ageHours`), on
  both success and failure.
- `monitor` checks the newest set with an encrypted dump and accepts manifests
  without `recipientSha256`. It uses the timestamp in the object key, which
  must match the manifest, rather than the time S3 last modified the object. It
  fails if the set is incomplete, at least 36 hours old, or more than five
  minutes in the future. The result includes the validated manifest's origin:
  pod or job names when available, `legacy` for older manifests with a run URL
  (without logging the URL), or `unknown`.
- `retention-check` requires a complete set for each of the latest 35 UTC days,
  including today, so run it after today's backup. It also fails if any object's
  key is dated more than 36 UTC days before the current UTC day. The coverage
  window spans today through 34 days ago; the upper age limit tolerates two
  extra UTC days (35 and 36 days ago), not indefinite retention. The runner
  never deletes objects. Configure expiry with a lifecycle rule in the storage
  itself and account for its deletion lag so objects do not exceed that limit.
  For a new prefix, set `BACKUP_RETENTION_START_DATE` (`YYYY-MM-DD`) to exempt
  earlier days within that window. A start date after the current UTC day or an
  empty prefix fails. An incomplete set is logged and counted as a warning when
  that UTC day also has a complete, valid set; a day with only incomplete sets
  fails. Sets dated more than five minutes ahead of the runner's clock fail,
  even on the current UTC day. Each complete set must have a valid PostgreSQL 17
  manifest whose timestamp, dump file name and encrypted size match the stored
  artefacts. Only the newest complete set must include the configured
  `CORE_TABLES`. Older complete sets must record at least one table. All
  recorded counts must be non-negative safe integers; the check does not
  compare them with the dump. A missing core table fails `backup` only after
  it stores the encrypted dump, checksum file and manifest; an identified
  cluster run then attempts to send an alert. `retention-check` uses the
  older-set rules for that set only once a newer complete set exists. The
  recipient digest is optional. Allow the checker to read manifests as well as
  list objects.
- In every manifest that `monitor`, `integrity`, or `retention-check`
  validates, row-count keys must be table names of at most 63 characters made
  of lowercase letters, digits and underscores, starting with a lowercase
  letter or underscore. An invalid key fails the run. `monitor` validates
  only the newest set with an encrypted dump, and fails before reading its
  manifest if that set is incomplete. `integrity` validates only the newest
  complete set within the allowed clock skew that records `recipientSha256`;
  it skips manifests without that field after checking their JSON and rehearsal
  marker, without validating their row-count keys. `retention-check` validates
  complete sets and skips manifest validation for incomplete sets.
- `ALERT_AWS_REGION` is trimmed. If it is unset or blank, SMS uses the default
  `eu-central-1`. If a supplied value has an invalid format, every mode logs one
  warning at startup without the supplied value and uses the default for any
  SMS. Fallback delivery requires the deployment to allow the default region.
  A well-formed name is used as supplied; the runner cannot tell if it names the
  wrong region for the deployment.
- Only `BACKUP_REHEARSAL=true` enables endpoint overrides via
  `BACKUP_S3_ENDPOINT` or `ALERT_SNS_ENDPOINT`. Set none of these in production.
  Production readers reject rehearsal manifests.

On a handled failure, the runner attempts one SMS only when its argument
parsed to one of the four modes and `KUBERNETES_SERVICE_HOST` is present and
non-empty, as injected by the kubelet into a cluster pod. The SNS request is
attempted once, without SDK retries, even if the response is lost. A failed run
outside a cluster pod, or any run with an unknown mode, sends no SMS itself: it
logs `alert-skipped` with cause `outside-cluster` or `invalid-mode` (invalid
mode takes precedence) and exits with code 1. A healthy run sends nothing and
logs no alert skip.

A kill that bypasses the runner's handlers, such as an out-of-memory kill,
eviction or job deadline, cannot send an alert. Use an independently scheduled
backup-age check with read-only object storage access to detect missed runs.
Outside a cluster, `monitor` reports failure through its exit code and logs
without sending SMS. Provision separate least-privilege identities for object
storage, the runner's SNS publishing and any external monitor. Never share
monitor credentials across these boundaries.

These settings apply only to the backup runner. All means all four modes. A
dash in the last column means no mode rejects the variable just because it is
set.

| Setting | Read by | Requirement or default | Refused by |
|---|---|---|---|
| `BACKUP_DATABASE_URL` | `backup` | Required | `monitor`, `integrity`, `retention-check` (even if empty) |
| `BACKUP_DB_ROLE` | `backup` | Optional; `backup_reader` | — |
| `BACKUP_SOURCE_KIND` | `backup` | Optional; `read-replica` | — |
| `BACKUP_AGE_RECIPIENT` | `backup` | Required | `monitor`, `integrity`, `retention-check` (even if empty) |
| `BACKUP_AGE_RECIPIENT_SHA256` | `backup`, `integrity` | Required | — |
| `BACKUP_S3_BUCKET` | All | Required | — |
| `BACKUP_AWS_REGION` | All | Required | — |
| `BACKUP_S3_PREFIX` | All | Optional; `neon` | — |
| `CORE_TABLES` | All | Optional; `tenants,members,products` | — |
| `AWS_ACCESS_KEY_ID` | All | Required | — |
| `AWS_SECRET_ACCESS_KEY` | All | Required | — |
| `KUBERNETES_SERVICE_HOST` | All, after failure | Kubelet-injected; non-empty to attempt SMS | — |
| `ALERT_AWS_REGION` | All | Optional; `eu-central-1` | — |
| `ALERT_SMS_PHONE` | All, when sending an alert | Required to send an alert | — |
| `ALERT_AWS_ACCESS_KEY_ID` | All, when sending an alert | Required to send an alert | — |
| `ALERT_AWS_SECRET_ACCESS_KEY` | All, when sending an alert | Required to send an alert | — |
| `BACKUP_REHEARSAL` | All | Optional; off unless exactly `true` | — |
| `BACKUP_S3_ENDPOINT` | All | Optional; no override | All if non-blank without `BACKUP_REHEARSAL=true` |
| `ALERT_SNS_ENDPOINT` | All; used when sending an alert | Optional; no override | All if non-blank without `BACKUP_REHEARSAL=true` |
| Names starting with `AWS_ENDPOINT_URL` | All; presence only | Leave unset | All (even if empty) |
| `AWS_IGNORE_CONFIGURED_ENDPOINT_URLS` | All; presence only | Leave unset | All (even if empty) |
| `BACKUP_RETENTION_START_DATE` | `retention-check` | Optional; no days exempted | — |
| `POD_NAME` | `backup` | Optional; omitted from manifest | — |
| `JOB_NAME` | `backup` | Optional; omitted from manifest | — |

## Release workflows

Build and verify an immutable image, run migrations once, then roll the app.
Choose release automation, approvals and reconciliation in your deployment configuration.

## Production overlay ownership

Your deployment configuration owns namespaces, network policy, secret delivery
and activation order. Keep runtime and migration database credentials separate,
and supply private CA certificates to each database client when required.

### Opt in to custom-domain DNS verification

Before enabling DNS mode, route only the exact domain-check HTTP path to the
application on port 80 without redirecting. Keep the ACME challenge prefix with
the certificate proxy and redirect ordinary HTTP to HTTPS. Use
`DOMAIN_PROVISIONER=dns`, `APP_CUSTOM_DOMAIN_TARGET` and a strong
`DOMAIN_CHECK_SECRET`; DNS mode refuses to boot without its signer key.
Set `DOMAIN_PROVISIONER_APEX_A_RECORD` only when offering apex attachments.

DNS checks need public IPv4 egress on TCP 80 and authoritative DNS over UDP/TCP
53, alongside cluster DNS and database connectivity. Exclude private and
site-reserved destinations; network-policy allowances are additive. Verify
public edge access including CNI/NAT hairpin routing and denial of private probes.
Use the same signing key on every web replica. Rotate the key with a rollout;
mixed keys can fail pending checks but do not demote verified rows.

Rehearse both proofs and HTTPS using the
[workspace guide](custom-domains.md#dns-mode-on-a-self-hosted-edge). Run only one
15-minute scheduler for domain checks. To stop checks, unset
`DOMAIN_PROVISIONER`, roll the app and withdraw optional egress and signer
wiring. Existing DNS-mode rows stay verified, but a build older than DNS mode
may not manage them; account for those rows before downgrading.

DNS-01 credentials should be limited to the required zone and record types.
Certificate checks prove issuance for the tested host, not arbitrary future names.
## Commands

Every container uses the working directory `/app` and runs as the unprivileged
`node` user. The image entrypoint migrates and then serves, which suits Compose;
Kubernetes overrides `command` so that the two steps run separately.

| Workload | `command` | Notes |
|---|---|---|
| Server Deployment | `["node", "apps/server/src/entry.node.js"]` | Serves HTTP and never migrates. |
| Migration Job | `["node", "adapters/db/migrate.js"]` | Applies pending migrations from `/app/drizzle` and exits 0. Run it once per release before the Deployment rolls out, with `parallelism: 1` and `backoffLimit: 0`. A second run started while one is in progress waits up to five minutes for the migration lock, then exits non-zero without applying anything. Every refusal prints one line without a stack trace and exits non-zero with nothing applied; the [migration journal](deployment-environments.md#migration-journal) section lists each message and its recovery. |

The migration Job reads `DATABASE_URL`, which points at the migration role, and
optionally `APP_ENV` for its log line. It reads no other configuration. The
migration role owns schema `public` and needs no `CREATE` privilege on the
database: the journal is `public.__drizzle_migrations` and the runner never
creates a schema. The server pods use a separate runtime role, which needs
nothing in any other schema. Besides its grants on the application tables, the
readiness probe and the health attestation need it to read the journal; run as
the migration role, after the first migration Job created the journal:

```sql
GRANT USAGE ON SCHEMA public TO <runtime role>;
GRANT SELECT ON public.__drizzle_migrations TO <runtime role>;
```

The first statement is already true where `PUBLIC` keeps its default `USAGE` on
`public`. Default privileges that the migration role sets for tables in
`public` cover the journal only when they were set before the journal was
created. A database moved from an earlier release must be dumped as described
in [cutover dump](deployment-environments.md#cutover-dump). Where a database
still has the earlier release's `drizzle` schema, the migration role must own
`drizzle.__drizzle_migrations` until the first run has fenced it, as described
under [journal fence](deployment-environments.md#journal-fence).

## Ports

| Port | Listener | Exposure |
|---|---|---|
| `48730` | Application HTTP (`PORT`) | Reached only by the edge proxy, the scheduled calls and the kubelet probes. |
| `48732` | Certificate-admission check (`INTERNAL_PORT`) at `/internal/domain-check` | Reached only by the edge proxy's on-demand TLS `ask`. Unauthenticated by design; never route it publicly. |

The admission listener starts only when `INTERNAL_PORT` is set.

## Probes

| Probe | Endpoint | Meaning |
|---|---|---|
| Liveness | `GET /api/health/live` | The process answers. It never touches the database, so a database outage does not restart pods. |
| Readiness | `GET /api/health/ready` | 200 only when the database answers, holds at least as many applied migrations as this release ships, and its newest applied migration is not older than this release's last one (the check `/api/health` reports as `schemaCurrent`), so a duplicated journal row cannot stand in for a pending migration. A pod that starts before the migration Job finishes stays unready with `503` and a message naming both counts. A database ahead of the release stays ready, so old pods keep serving while a newer release migrates. |
| Startup | `GET /api/health/live` | Boot reads the environment and builds the dependency graph before listening. |

The `503` message from readiness names the cause:

| Message begins with | Cause | Action |
|---|---|---|
| `Database is not reachable` | The server cannot run a query at all. | Check the database endpoint, credentials, TLS and the connection budget. |
| `Database migrations are behind this release: no migration journal yet` | The journal table does not exist. | Run the migration Job. |
| `Database migrations are behind this release: <applied> of <expected> applied` | The journal lists fewer migrations than the release ships. | Run the migration Job, or wait for the running one. |
| `The migration journal could not be read` | The journal query failed for another reason: the runtime role lacks the grants above, the statement timed out or no pooled connection was free. | Check the grants first; rerunning the migration Job does not help. |

`GET /api/health` is the promotion attestation (version, SHA, database
fingerprint, migration counts and schema fingerprint); it answers 200 even when
the database is down, so it is not a probe. When it cannot count the journal,
`appliedMigrations` is `null` and `migrationJournal` is `missing` or
`unreadable`, with the same causes and actions as the two readiness messages
above. The remote smoke reports those two cases by name instead of as a stale
schema.

## Shutdown

On `SIGTERM` or `SIGINT` the server stops accepting connections on both
listeners, closes idle keep-alive connections, stops the in-process tickers and
stops reusing connections: every response still to be written carries
`Connection: close`, and a connection whose response had already started is
closed as soon as that response ends, so a pooled upstream connection from the
edge cannot keep feeding new requests to a terminating pod. Requests a client
pipelined on one connection before the signal are answered in order, and the
connection closes after the last of them. A request pipelined after the signal
behind a response that is still being written never reaches the application,
because its answer could not be delivered on a connection that is closing. The
client gets no answer for it: the connection closes after the earlier
response, and the client retries the request on a new connection. Only when
the earlier response had already started streaming before the signal does the
client receive a `503` for the pipelined request before the connection closes.
The server then waits for the work already in
progress: open requests, request handlers that
are still running after their client disconnected, ticker runs, and background
work a request started after it answered (opportunistic e-mail dispatch,
authentication e-mail, the sign-in event recorded after a sign-in, KSeF
dispatch). A repeated signal does not interrupt the
drain, which ends as soon as that work ends. After 60 seconds, the longest a
scheduled endpoint may run on the hosted platform, it stops waiting and closes
the connections that are still open. It
then flushes pending authentication e-mail, closes the realtime `LISTEN`
connection and the database pool, flushes trace export, and exits 0; each of
those steps, at most 3 of them, gets at most 5 seconds.

The worst case from the signal to exit is therefore 75 seconds. Set
`terminationGracePeriodSeconds` to at least 75 plus the length of any `preStop`
delay; 90 plus the `preStop` delay leaves a margin.

## Connection timeouts

Both listeners keep an idle keep-alive connection open for 125 seconds
(`keepAliveTimeout`) and wait up to 126 seconds for a request's headers
(`headersTimeout`). The edge proxy must close idle upstream connections sooner
than 125 seconds, so that it never reuses a connection the server is closing;
set its upstream keep-alive explicitly, for example to 60 seconds.

## Environment

Only variable names are listed here; the values come from the secret store.
[`env.ts`](../apps/server/src/env.ts) validates every one of them and refuses to
boot on an invalid production configuration.

Required in production (`NODE_ENV=production` is the image default):

- `APP_ENV=production`, `APP_BASE_URL` (HTTPS), `APP_BASE_DOMAIN`
- `DATABASE_URL`, `DB_DRIVER=node-postgres` (see the TLS note below)
- `AUTH_TRUSTED_PROXY_HEADER`
- `BETTER_AUTH_SECRET`, `SECRETS_MASTER_KEY`
- `PAYMENT_PROVIDER=stripe`, `SECURE_COOKIES=true`, `KSEF_ENVIRONMENT=production`
- `EMAIL_PROVIDER` (`ses` or `smtp`) and `EMAIL_FROM`
- `EMAIL_DISPATCH_SECRET`, `MARKETING_TICK_SECRET`, `CRON_SECRET`

Required by the chosen configuration:

- SMTP mail: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`
- SES mail: `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`
- On-demand TLS admission: `INTERNAL_PORT=48732`
- DNS verification: `DOMAIN_PROVISIONER=dns`, `APP_CUSTOM_DOMAIN_TARGET`, `DOMAIN_CHECK_SECRET`
- A pooled `DATABASE_URL`: `REALTIME_DATABASE_URL` with a direct connection for `LISTEN`
- Google sign-in: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- Trace export: `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_SERVICE_NAME`

Supply the settings for the selected e-mail adapter in your deployment configuration.

Optional: `DATABASE_POOL_MAX`, `OPERATOR_SECRET`, `SECRET_FINGERPRINT_READ_SECRET`, `PLATFORM_OWNER_EMAILS`,
`PRODUCTION_DATABASE_FINGERPRINT`, `APP_CUSTOM_DOMAIN_TARGET`,
`DOMAIN_PROVISIONER_APEX_A_RECORD`, `TENANT_CREATION`, `SHOP_MANAGEMENT_KEYS`,
`SIGN_IN_CLIENT_HOSTS` (see [deployment environments](deployment-environments.md)), `PLATFORM_EGRESS_IP`,
`SMOKE_MEMBER_PASSWORD`, `SMOKE_CREATOR_PASSWORD`, `PERSONALISATION_MAX_BYTES`
and the tuning variables in [`.env.example`](../.env.example).

Leave unset: `APP_COMMIT_SHA` (the image carries it), every `VERCEL_*`
variable, `TOGETHER_VISUAL_CLOCK`, `SNS_TEST_CERT_PEM_BASE64`, and the
`DOMAIN_PROVISIONER_TOKEN`, `DOMAIN_PROVISIONER_PROJECT_ID`,
`DOMAIN_PROVISIONER_TEAM_ID` and `DOMAIN_PROVISIONER_GIT_BRANCH` quartet,
which would hand custom-domain provisioning back to the previous hosting
provider. By default, the DNS selector is also unset and custom domains use
[manual activation](custom-domains.md#manual-mode).

### Database TLS

The server pool and the migration Job rewrite `sslmode=require`, `prefer` and
`verify-ca` in `DATABASE_URL` to `verify-full`, and node-postgres treats those
modes the same way for the realtime `LISTEN` connection. Every connection therefore verifies the server certificate and its
host name against Node's public certificate store. When the managed database
presents a certificate from a private or provider-specific authority, mount
that authority's certificate into the pods and the migration Job and add
`sslrootcert=<path>` to the URL, or TLS verification fails.

### Connection budget

Each server process opens at most `DATABASE_POOL_MAX` pooled connections
(10 when unset) plus one direct `LISTEN` connection for the realtime bus. The
migration Job holds one connection while it runs.

A terminating pod keeps its pool and its `LISTEN` connection until its drain
and release steps finish, at most 75 seconds after the signal, and the
Deployment controller does not count terminating pods against `maxSurge`. During
one rolling update the pods holding connections are therefore at most
`replicas + maxSurge` running pods plus up to `replicas` terminating ones. Size
the database's connection limit to at least

`(2 × replicas + maxSurge) × (DATABASE_POOL_MAX + 1) + 1 + reserve`

where the `1` is the migration Job and the reserve covers administrative
sessions. With 2 replicas, `maxSurge: 1` and the default pool that is
5 × 11 + 1 = 56 connections plus the reserve.

## Client address

The application trusts exactly one header for the client address, named by
`AUTH_TRUSTED_PROXY_HEADER`. The header must carry a single IP address; a
comma-separated forwarding chain is rejected and authentication rate limits
fall back to a shared bucket, which is reported once on stderr. Therefore:

- exactly one proxy terminates public traffic and sets that header by
  overwriting whatever the client sent (the bundled
  [`Caddyfile`](../Caddyfile) does this with
  `header_up X-Forwarded-For {remote_host}` and
  `AUTH_TRUSTED_PROXY_HEADER=x-forwarded-for`);
- that proxy sees the real client address, so no second proxy or load balancer
  that rewrites the source address sits in front of it;
- nothing else can reach port `48730`, so no client can supply the header
  itself.

## Scheduled endpoints

Each row is one platform cron from [`vercel.json`](../vercel.json) and becomes
one Kubernetes CronJob with `concurrencyPolicy: Forbid`, `timeZone: Etc/UTC`
and the same schedule. The job sends a `GET` to the server Service on port
`48730` with the header `Authorization: Bearer <CRON_SECRET>` and succeeds on a
2xx answer. The request must be allowed to run longer than the endpoint's own
budget, because the server keeps working after a client disconnects: give the
HTTP client at least 90 seconds and `activeDeadlineSeconds` at least 120.

<!-- scheduled-endpoints:start -->
| Path | Schedule | Overlapping calls | In-process ticker |
|---|---|---|---|
| `/api/internal/marketing/tick` | `* * * * *` | Avoid. Campaign sends are leased, but the maintenance scan (SES inbox, retention, identity refresh, telemetry drain) starts when the last completed maintenance run is old enough, without a claim, so two scans can repeat provider calls. Budget `MARKETING_WORKER_SECONDS` (at most 55 s). | None. |
| `/api/internal/dispatch-ksef` | `* * * * *` | Safe. Jobs are claimed with `FOR UPDATE SKIP LOCKED` and a unique index allows one running job per tenant ([`ksef-repositories.ts`](../adapters/db/ksef-repositories.ts)). | KSeF dispatch every `KSEF_DISPATCH_INTERVAL_MS`. The HTTP call additionally purges expired rate-limit windows. |
| `/api/internal/domain-check` | `*/15 * * * *` | Avoid. The scan takes no lease; in the manual activation mode it does no work. | None. |
| `/api/internal/dispatch-email` | `* * * * *` | Safe. Outbox rows are claimed with `FOR UPDATE SKIP LOCKED` and marked `sending` in the same transaction ([`email-outbox.ts`](../adapters/db/email-outbox.ts)); fan-out jobs are leased the same way ([`notification-fanout-jobs.ts`](../adapters/db/notification-fanout-jobs.ts)); a stock reservation is released by an update conditioned on its `active` status ([`stock.ts`](../adapters/db/stock.ts)); a quarantined change proposal image is marked released under the workspace's proposal lock; its removal then marks the released row with the time of the coming delete under the key's lock and commits, sends the object delete with no lock held, and removes the row under the key's lock again only while the row still carries that mark, and while the mark exists a release leaves the row alone, a completion of the same image answers busy and another sweep run deletes again only once the mark is 10 minutes old, replacing it ([`change-proposal-images.ts`](../adapters/db/change-proposal-images.ts)); the staged download file sweep takes an upload record or an owed deletion row `FOR UPDATE` with a bounded lock wait, re-checks that it still exists and, for a record, that it still matches the sweep's conditions, and holds that lock until the storage delete has answered, while a staged file is locked, re-checked, removed and turned into an owed deletion in one committed transaction, and its object is deleted afterwards under the lock of that owed deletion row, so a concurrent run waits for the row or skips it as busy, then finds it changed or gone and deletes nothing, and no attach can take over an object whose delete was sent; settled upload records are purged by a delete conditioned on their state and age ([`key-download-files.ts`](../adapters/db/key-download-files.ts)). | E-mail dispatch and the expired-reservation sweep every `EMAIL_DISPATCH_INTERVAL_MS`, and the quarantined image sweep and the staged download file sweep each at most once every 50 seconds per process. The HTTP call additionally drains notification fan-out. |
| `/api/internal/dispatch-auto-invoices` | `0 * * * *` | Safe. Jobs are claimed with `FOR UPDATE SKIP LOCKED` and moved to `running` by an update conditioned on `queued` ([`auto-invoice-jobs.ts`](../adapters/db/auto-invoice-jobs.ts)). | Automatic invoicing every `KSEF_DISPATCH_INTERVAL_MS`; the CronJob only adds an hourly pass. |
| `/api/internal/marketing/imports/tick` | `* * * * *` | Safe. Each import is held by a 30-second worker lease checked against the worker id and attempt before every write; a second worker yields with a conflict. Budget 20 s. | None. |
<!-- scheduled-endpoints:end -->

A tenant whose own configuration is incomplete (no SES settings, a missing SES
secret, or marketing broadcasts disabled) does not fail
`/api/internal/marketing/tick`: the answer stays 2xx, lists the tenant, the
step and the error code under `tenantErrors`, and the server logs one warning
line per tenant. The other tenants are processed as usual. A message already
waiting in a tenant's outbox when its SES secret is missing or fails decryption
stays queued for a later tick before the failure is reported. Any other failure,
such as an unreachable database, an error from the e-mail provider or a stored
SES secret that fails decryption, still answers with an error status and fails
the Job; a failure in one tenant's step is also logged as an error line naming
the tenant, the step and the error code.

Production refuses to boot without `CRON_SECRET`, and
`/api/internal/marketing/imports/tick` accepts no other credential, so the
CronJobs need only that one secret.

By default the Node server runs the in-process tickers outside test mode.
Set `NODE_BACKGROUND_TICKERS_ENABLED=false` when your deployment uses CronJobs
instead, and ensure the scheduler is active. Tickers cannot replace all scheduled
HTTP calls: those also drain notification fan-out and purge rate-limit windows,
and three endpoints have no ticker at all. The packaged base sets
`NODE_BACKGROUND_TICKERS_ENABLED=false`, and the bundled overlays include
`suspend-app-crons`, which suspends every CronJob. Enable one scheduler before
scheduled work runs: remove that component or set `suspend: false` on the CronJobs.

## Routing

Run `pnpm run caddy-routes:generate` from `app/` after changing `vercel.json`.
The generated Caddy rules supply static response headers and keep the offer
SPA rewrites from taking precedence over crawler requests. The Node upstream
serves static files, handles application routes, and supplies the general SPA
fallback. There are no Vercel edge redirects; a new one needs an explicit
translation before the generator will accept it.

The server owns the paths the hosted platform forwards to its function:
`/api/`, `/u/`, `/marketing/`, `/legal/`, `/courses/`, `/link/` and `/offer/`
([`forwarded-paths.ts`](../apps/server/src/forwarded-paths.ts), checked
against [`vercel.json`](../vercel.json)). A `GET` under one of them that no
route answers gets the server's `404` instead of the web app document. The
exceptions are `/offer/` requests with `checkout=together` or
`status=success|cancelled`, which the web app renders, as on the hosted
platform. Every other unmatched `GET` serves the web app document.

A self-hosted edge should proxy only the exact, unencoded
`/.well-known/together-domain-check` HTTP path, with or without a query, to
port `48730`, preserving Host, path and query. Reserve
`/.well-known/acme-challenge/*` for certificate challenges and redirect other
HTTP paths to HTTPS. Keep certificate admission private on `48732`.

The sample edge logger sends JSON to stdout without request objects, response
headers or user IDs, including runtime HTTP errors.

## Known limits

- The certificate-admission check at `/internal/domain-check` caches nothing.
  Every TLS handshake for an unknown name makes the edge ask again, and each
  ask is a database lookup, so a flood of handshakes with random names becomes
  a flood of database queries. Rate limiting or negative caching in front of it
  is planned, not built.
- Social and search crawlers reach the server on every path on the hosted
  platform. Here a crawler request outside the paths above that the server does
  not answer still gets the web app document.
