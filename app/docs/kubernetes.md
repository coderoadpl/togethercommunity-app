# Running Together on Kubernetes

This is the contract between the application image and a Kubernetes
deployment: what to build, which commands to run, which ports and probes to
wire, which environment variables the processes read, and which scheduled
calls replace the platform crons in [`vercel.json`](../vercel.json). The
[packaged manifests](../../deploy/k8s) live here; the production delivery
repository pins the signed release separately. The
[self-host guide](self-host.md) covers the single-machine Compose stack. It
runs the same Node entry, so the shutdown sequence and the not-found answers
described here apply there too. Its guide covers the separate Compose runtime
configuration.

## Image

The signed production workflow builds a new app image for the `main` commit
identified by `GITHUB_SHA`; it does not reuse an image from `staging`. It checks
out the full Git history and runs the same [version derivation](versioning.md)
as the hosted build. Before building or pushing images it requires complete
history, a matching derived SHA, and a valid version string.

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
  --build-arg APP_BASE_DOMAIN=togethercommunity.app \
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

## PostgreSQL socket directory

The PostgreSQL workload retains a read-only root filesystem and uses a bounded,
writable `emptyDir` at `/var/run/postgresql`, so the server and its image
entrypoint's initialization client use the same default socket directory.
This documents the configuration and regression tests; runtime behavior is not
verified here.

## Database backup runner

The alerting and backup image exceptions were approved by the repository owner
on 2026-12-14; [the backup jobs record](decisions/2026-12-13-backup-jobs.md)
holds the approved SHA, review link, scope and conditions, including the CA
certificate bundle and Debian licence texts extension. The repository holds a
runner and an image recipe, not scheduled cluster jobs. The decision approves
these exceptions, not any commit, merge or deployment.

Build the PostgreSQL 17 and age backup image from `deploy/backup.Dockerfile`
with `app/` as the build context. The production release workflow publishes it
as `ghcr.io/coderoadpl/togethercommunity-app-backup` from the release commit and
signs it with the same identity as the app image; reference it by the digest in
the release summary. Run it with exactly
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
  (without logging the URL), or `unknown`. Once the manifest is validated, the
  result also includes the key base (`backupKey`), encrypted byte size
  (`encryptedBytes`) and age in whole hours (`ageHours`), on success or failure.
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

After S3 confirms the SHA-256 of all three uploaded objects, the core-table
check passes, workspace cleanup finishes and the termination signal is checked,
`backup` writes one structured `info` event, `backup-completed`.
Its `objects` list records each full object `key`, `bytes` and lowercase hex
`sha256` for the encrypted dump (`.dump.age`), checksum file (`.sha256`) and
manifest (`.manifest.json`). Sizes and digests cover the exact uploaded bytes,
including the final newline of each text object. Its `manifest` object logs
only this explicit field list: `timestamp`, `source`, `database`, `serverVersion`,
`pgMajor`, `dumpBytes`, `encryptedBytes`, `sha256Dump`, `sha256Encrypted`,
`recipientSha256`, `rowCounts` and `origin`. Origin contains validated pod/job
names when present, otherwise `unknown`. This event contains no connection host,
port, URL, login, credentials, recipient key, environment or row contents;
known secret values echoed in its descriptive fields are replaced as whole
fields. Database names must match the strict lowercase table-name pattern above,
and server versions must be dotted numbers; other values log `unknown`. Role,
dump file name, rehearsal marker and future manifest fields are not copied into
the log. Event names, modes and other protocol constants are never redacted.
The existing `s3-checksum-sha256-confirmed` and backup `healthy` events are
unchanged. A failed or unconfirmed upload emits neither of these success
events nor `backup-completed`; a missing core table can emit the checksum
confirmation but never `backup-completed` or `healthy`.

Failures log an allowlisted internal `reason`, a fixed `cause` category and safe
structured fields only: `tool`, `exitCode`, `signal`, `sqlstate`, `errorName`,
`httpStatus` and retry `attempt`, when available. Unknown failures log cause
`unknown`; arbitrary exception names and messages are never copied. AWS names
come from a finite SDK error-name allowlist. HTTP status, exit status, signals
are validated. SQLSTATE is accepted only from PostgreSQL tools and only for the
classifier's closed list (`28P01`, `42501`, `53100`); all other codes are omitted.
SMS text contains only the allowlisted short reason.
A rejection outside the job handler logs `runner-failed` and sets exit code 1,
including rejections that cannot be converted to strings.

Cause categories distinguish unreachable hosts (`unreachable`), timeouts
(`timeout`), DNS (`dns`), TLS or certificates (`tls`), wrong passwords
(`wrong-password`), missing database CONNECT (`missing-connect`), missing schema
USAGE (`missing-schema-usage`), missing table or sequence SELECT
(`missing-select-table`, `missing-select-sequence`), PostgreSQL version mismatch
(`server-version-mismatch`), full disks (`disk-full`), missing executables
(`missing-binary`), age recipients (`age-recipient`), S3 access denial
(`s3-access-denied`), missing buckets (`missing-bucket`), wrong regions
(`wrong-region`) and existing objects (`existing-object`).
Failure diagnostic fields carry no object identifiers.

Subprocess stderr is classified line by line with at most 4 KiB of retained
bytes per line; overlong lines are discarded. No stderr tail, SQL, PostgreSQL
DETAIL or CONTEXT, row values, hosts, addresses, URLs, signed query strings,
phone numbers or ARNs enter failure logs. Query output and dump content are
never diagnostics. `psql` uses verbose errors to obtain SQLSTATE while preserving
the successful stdout format used by the probe and metadata parser. PostgreSQL
children run with `LC_ALL=C`; server-localized messages still use known SQLSTATE
codes where available. A permanent SQLSTATE takes precedence over transient text,
including text on the same line. age write failures are classified as `disk-full`
only when the diagnostic explicitly says that no space is left on the device.
A closed parent stderr does not abort a recoverable job.

Only the initial PostgreSQL connection probe retries classified `unreachable`,
`timeout` or `dns` failures: at most three attempts with the shared 15-second
connection timeout and 500 ms between attempts. Retries log `connection-probe-retry` with
the safe diagnostic and attempt number. Classification does not depend on host
names. Authentication, permission and certificate errors fail immediately,
even when another address reports a network failure. Any server `FATAL` or `ERROR`
is not retried, even when its text mentions a timeout. Any unrecognised non-empty
stderr line or discarded overlong line blocks a connection retry. The exact
libpq line `Is the server running on that host and accepting TCP/IP connections?`,
preceded by one tab, is neutral only immediately after a recognised transient
network error, separately for each address. An orphaned, altered or truncated hint
blocks retry. `PGPASSFILE=/dev/null` prevents reading a user's real password file;
only its exact `WARNING: password file "/dev/null" is not a plain file` line is
neutral when no password was supplied. Neither line is logged. Later metadata
queries, dumps, encryption, uploads and alerts are not retried. Termination interrupts
the retry wait. Cleanup failures and termination after the last confirmation
prevent `backup-completed` and `healthy`; the existing checksum-confirmation
event remains immediately after the three upload confirmations.

On a handled failure, the runner attempts one SMS only when its argument
parsed to one of the four modes and `KUBERNETES_SERVICE_HOST` is present and
non-empty, as injected by the kubelet into a cluster pod. The SNS request is
attempted once, without SDK retries, even if the response is lost. A failed run
outside a cluster pod, or any run with an unknown mode, sends no SMS itself: it
logs `alert-skipped` with cause `outside-cluster` or `invalid-mode` (invalid
mode takes precedence) and exits with code 1. A healthy run sends nothing and
logs no alert skip.

A kill that bypasses the runner's handlers, such as an out-of-memory kill,
forced eviction, or enforced job deadline, sends no SMS from the runner. This
repository ships no check of backup age scheduled outside the cluster. Such a
check must run on its own schedule with read-only object storage access and
page only through `.github/actions/alert-gate`, like every other monitor, so it
can still alert when a backup is missed or the cluster is unreachable. The
[approved exception](decisions/2026-12-13-backup-jobs.md) covers only the four
cluster jobs, not an external sender. Running this runner's
`monitor` mode outside the cluster sends no SMS itself and only reports failure
through its exit code and structured logs.

The cluster jobs' alert settings hold a separate identity that may only publish
SMS through SNS. Never store the access keys of the GitHub monitors in
the cluster, even though the setting names `ALERT_AWS_ACCESS_KEY_ID` and
`ALERT_AWS_SECRET_ACCESS_KEY` are the same. Those monitors do not check backup
age. Provision the cluster identity separately from both those monitors and the
object storage identities.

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

`release-production.yml` publishes signed releases. Its `edge_mode` input uses
`default` for production candidates; `wildcard` packages the DNS-01 overlay for
non-production rehearsal only, and the delivery repository must reject that
artifact for production. `rollback-production.yml` verifies an older signed
candidate with `edgeMode: default` in `release.json`; it does not deploy it.
Both workflows accept only `workflow_dispatch` (manual dispatch).
Neither deploys the artifact or starts a production smoke.

With repository variable `PROD_SMOKE_DELIVERY=cluster`, `prod-smoke.yml` polls the
canonical tenant origin's public health commit every ten minutes. It measures
served commits without an unexpired cluster pass marker at or after the newest
unexpired alert state, including a previously passed rollback target after a
newer recorded failure. Before scheduled checkout, one comparison proves the
served commit belongs to `main`; the checks then use that commit. The marker
requires all measured checks green, alert state written, active cluster delivery
and a canonical measurement on `main`. The probe uses one health request and two
exact-name artifacts requests (at most three attempts each, six total), independent
of history size. Missing state, expiry or a failed lookup makes the commit due.
If the alias wait ends on a different valid commit, only a scheduled measurement
is superseded and ends green without gate, SMS, state or marker; the next tick
decides again. Unreachable or invalid health remains an alias failure.
A served tree predating `state_written` is measured on every tick until a newer
commit is served, even after a pass: one configured fixture reset and member
sign-in each time, six per hour. This is expected after rollback to such a tree.
Provider deployment events then skip; unset or `hosting` preserves the provider
trigger. Manual dispatch on `main` at the canonical origin with a full lower-case
`expected_sha` repeats an already-passed commit in the active delivery mode.
Off-main cluster dispatches and noncanonical dispatches are diagnostic, without
production credentials, alert gate or pass marker. Schedule delays are measured
in minutes, a same-SHA re-release is not detected automatically, and health cannot
attest an image digest. See
[the trigger and alert-state contract](observability.md#post-deploy-remote-smoke).

## Production overlay ownership

The owner-controlled signed bootstrap reconciles only the migration, app and
standard edge workload overlays from the OCI artifact, in that order. Their
namespaces are `together-migration`, `together` and `together-edge`,
respectively. The platform overlay owns the namespaces and default NetworkPolicies,
including the policies for app and Caddy. It starts with database and general
app egress closed; the owner supplies narrowly scoped rules before activation.
The signed workload reconcilers do not prune. The packaged Flux resources are
not the signed bootstrap: their secret and workload reconciliations start
suspended. Per-resource prune protection covers all four platform namespaces,
the app, edge, and migration default-deny policies, and Caddy data.

The platform overlay sets Pod Security enforcement to `privileged` for
`together-edge` so Caddy can bind node ports 80 and 443 using `hostPort`.
Caddy itself still runs as non-root with all Linux capabilities dropped.

The secrets overlay uses a 1Password ClusterSecretStore restricted to
`together` and `together-migration`. The owner supplies
`ONEPASSWORD_CLUSTER_VAULT_ID` through Flux and the operator authentication
Secret in `together-secret-operator`. The app and cron secrets materialize in
`together`; only the migration namespace receives `together-migrate-env`.
If the database uses a private CA, provide the `together-database-ca`
ConfigMap separately in both database-client namespaces. Flux supplies the
prefixed `SECRETS_GENERATION` and `APP_ROLLOUT_GENERATION` annotation values
so the overlays do not add a prefix themselves.

The [wildcard edge overlay](../../deploy/k8s/overlays/prod/edge-wildcard/README.md)
is for non-production rehearsal under the current signed bootstrap. It is not
a production activation path.

### Opt in to custom-domain DNS verification

The signed release ships the [domain-check runtime overlay](../../deploy/k8s/overlays/prod/domain-check-runtime/)
without referencing it from the production umbrella or a default reconciler.
Use the owner-controlled deployment path to opt in:

1. Deploy the HTTP routing change before enabling DNS mode. Rehearse the
   standard and wildcard edge configurations in their intended environments.
   Verify the exact check path reaches the app on port 80 without redirecting,
   the ACME challenge prefix stays with Caddy, and ordinary HTTP still redirects.
2. Generate `DOMAIN_CHECK_SECRET` with `openssl rand -hex 32` and set that field
   on the existing `together-app-env` item in the secret store. Reconcile the
   opt-in overlay with the same `SECRETS_GENERATION` convention as the main
   secrets overlay; this triggers pickup without waiting for the daily refresh.
   Confirm the `together-domain-check-env` Secret syncs.
   The signer key is optional at the app's Secret reference, but DNS mode
   refuses to boot without it. It is not part of the shared app Secret,
   CronJob credentials or migration credentials.
3. The opt-in policy adds web-pod egress to public IPv4 on TCP 80 and UDP/TCP
   53, plus a narrow in-cluster allowance from `together-app` to pods labelled
   `app.kubernetes.io/name: caddy` in namespace `together-edge` on TCP 8080.
   That Caddy HTTP port is only needed where CNI `portmap` rewrites the public
   edge address to the edge pod (hairpin NAT) and is the only private
   destination allowed by the policy. It does not replace cluster DNS, database
   or HTTPS policies. Add any site-reserved CIDRs as exceptions in the owner
   overlay; NetworkPolicy allowances are additive, so no other policy should
   reopen those paths. From a web pod, confirm recursive DNS, authoritative DNS
   over UDP and TCP, and the public edge on port 80 (including CNI/NAT hairpin
   routing). Confirm that probe traffic to all other private destinations is
   denied.
4. Supply `DOMAIN_PROVISIONER=dns` and the public `APP_CUSTOM_DOMAIN_TARGET`
   through app substitution. Set `DOMAIN_PROVISIONER_APEX_A_RECORD` to the
   public edge IPv4 only to offer apex attachments. Roll web replicas with the
   same signing key. Coordinate secret rotation with an app rollout; a mix of
   old and new keys can temporarily fail pending checks, but does not demote
   a verified row.
5. Rehearse a pending attachment from the [workspace guide](custom-domains.md#dns-mode-on-a-self-hosted-edge)
   through both proofs and its first successful HTTPS request. Activate only
   one 15-minute scheduler through the existing cutover procedure; the signed
   overlay keeps CronJobs suspended.

To stop DNS checks without undoing stored verification, unset
`DOMAIN_PROVISIONER`, roll the app, and withdraw the optional egress and
signer wiring through the same deployment path. Existing DNS-mode rows stay
verified, but a build older than DNS mode may not manage those attachments;
account for them before downgrading.

## Commands

Every container uses the working directory `/app` and runs as the unprivileged
`node` user. The image entrypoint migrates and then serves, which suits Compose;
Kubernetes overrides `command` so that the two steps run separately.

| Workload | `command` | Notes |
|---|---|---|
| Server Deployment | `["node", "apps/server/src/entry.node.js"]` | Serves HTTP and never migrates. |
| Migration Job | `["node", "adapters/db/migrate.js"]` | Applies pending migrations from `/app/drizzle` and exits 0. Run it once per release before the Deployment rolls out, with `parallelism: 1` and `backoffLimit: 0`. A second run started while one is in progress waits up to five minutes for the migration lock, then exits non-zero without applying anything. Migration SQL and journal operations have a separate default 5000 ms lock-wait limit, including row locks in data migrations; exceeding it reports `55P03` and rolls back that transaction. Other errors use the fixed fields documented below. Every controlled refusal prints one line without a stack trace and exits non-zero with no migration applied; the [migration journal](deployment-environments.md#migration-journal) section lists each message and its recovery, and [failure fields](deployment-environments.md#migration-statement-limits-and-failure-fields) describes `class`, driver `sqlstate`, allowlisted `code`, migration tag, statement ordinal, and commit phase. |

The migration Job reads `DATABASE_URL`, which points at the migration role, and
optionally `APP_ENV` for its log line and the `MIGRATION_*` settings of the
[migration preflight](deployment-environments.md#optional-migration-preflight).
It needs no other configuration. The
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
| Liveness | `GET /api/health/live` | The process answers. It never touches the database: it is an `any` route and the probe sends no credentials, so the host class guard resolves no host for it (see [API host classes](security.md#api-host-classes)), and a database outage does not restart pods. |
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
- Paid-order push notifications: `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_KEY_P8` (optional `APNS_BUNDLE_ID`; see [shop](shop.md#paid-order-push-notifications))
- Enabled OpenID Connect provider: `OIDC_SIGNING_KEYS` (see [notes below](#oidc-signing-keys))
- Trace export: `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_SERVICE_NAME`
- A non-production deployment reachable without an access wall in front of it: `DEPLOYMENT_EXPOSURE=public`
  and `INTERNAL_ROUTES=unproxied-only` (see the
  [staging cluster overlay](../../deploy/k8s/overlays/staging/README.md))

The packaged production overlay wires the SES settings. Supply the SMTP
settings in a separate overlay if using SMTP instead.

Optional: `DATABASE_POOL_MAX`, `OPERATOR_SECRET`, `SECRET_FINGERPRINT_READ_SECRET`, `PLATFORM_OWNER_EMAILS`,
`PRODUCTION_DATABASE_FINGERPRINT`, `APP_CUSTOM_DOMAIN_TARGET`,
`DOMAIN_PROVISIONER_APEX_A_RECORD`, `TENANT_CREATION`, `SHOP_MANAGEMENT_KEYS`,
`BUILTIN_STOREFRONT` (see [Shop](shop.md#built-in-storefront)),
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

### OIDC signing keys

The manifests in this repository do not wire `OIDC_SIGNING_KEYS`. Delivering
the signing key to the app container only requires a separate dated change in
the delivery configuration when the owner decides to enable the provider.
Until then, the provider stays disabled and the app starts without the key.
An enabled app refuses to start without valid keys.
Do not put key material in a ConfigMap, a committed Secret manifest, the image, or the migration and cron workloads.

Set `OIDC_PROVIDER` and the non-secret `OIDC_HOST_ATTESTATION` and
`OIDC_SELF_APPROVAL_CLIENT_IDS` settings in app runtime configuration, not as
build arguments. They default to disabled, disabled and empty respectively.
Environment variables in existing pods do not update when a Secret or
ConfigMap changes. Use the supported app rollout after reconciling changes,
check rollout completion before starting a rotation wait, and verify only the
public JWKS and secret fingerprint, not the Secret contents. Follow the
[OIDC runbook](oidc-provider.md) for enabling, rotation and suspension.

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
(10 when unset) plus one direct `LISTEN` connection for the realtime bus,
plus up to 2 host-operation connections outside the application pool. When
`INTERNAL_PORT` is set, the certificate-admission check on the internal
listener uses its own pool of at most 5 connections in addition; without the
internal listener that pool does not exist and the admission term below is 0.
The migration Job holds one connection while it runs.

A terminating pod keeps its pool and its `LISTEN` connection until its drain
and release steps finish, at most 75 seconds after the signal, and the
Deployment controller does not count terminating pods against `maxSurge`. During
one rolling update the pods holding connections are therefore at most
`replicas + maxSurge` running pods plus up to `replicas` terminating ones. Size
the database's connection limit to at least

`(2 × replicas + maxSurge) × (DATABASE_POOL_MAX + 1 + 2 + admission pool) + 1 + reserve`

where the admission pool is 5 with the internal listener and 0 without it, the
`1` is the migration Job and the reserve covers administrative sessions. With
2 replicas, `maxSurge: 1` and the internal listener enabled, the default pool
needs 5 × 18 + 1 = 91 connections and the shipped `DATABASE_POOL_MAX=5` needs
5 × 13 + 1 = 66, each plus the reserve; without the internal listener the
default pool needs 5 × 13 + 1 = 66.

A `Recreate` Deployment removes its old pods before it starts new ones, so its
peak is `replicas` pods. One replica with `DATABASE_POOL_MAX=5` and the internal
listener enabled therefore needs 1 × 13 + 1 = 14 connections plus the reserve.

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

The staging cluster overlay meets these with the cluster's Traefik as the one proxy.
Its publication command reads Traefik's effective configuration, observes the
client address an echo backend receives through each public address, and
probes the app port from one pod outside the namespace before it publishes
anything; it does not observe the address the app itself sees. See
[Client address](../../deploy/k8s/overlays/staging/README.md#client-address)
and [What a run observes](../../deploy/k8s/overlays/staging/README.md#what-a-run-observes)
there.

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
| `/api/internal/domain-check` | `*/15 * * * *` | Avoid. The scan takes no lease; it checks pending domains and, in DNS mode, the [Studio override hosts](custom-domains.md#recover-studio-when-its-address-breaks); in the manual activation mode it does no work. | None. |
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

By default, the Node server runs the three in-process tickers named in the
last column outside test mode. The packaged K3s app sets
`NODE_BACKGROUND_TICKERS_ENABLED=false`, so it relies on the CronJobs for this
scheduled work. The production overlay uses the `suspend-app-crons` component
to set every CronJob to `suspend: true` before cutover. Flux substitution cannot
remove that hold. While the CronJobs are suspended, neither scheduler runs that
work in K3s. The tickers cannot replace the CronJobs: the HTTP calls also
drain notification fan-out and purge rate-limit windows, and three endpoints
have no ticker at all.

## Routing

Run `pnpm run caddy-routes:generate` from `app/` after changing `vercel.json`.
The generated Caddy rules supply static response headers and rewrite no path:
the server judges which host may show a document from its path, so it must
receive the path the browser asked for. The generator accepts two kinds of
conditional rewrite in `vercel.json` as routes Node answers itself: a catch-all
rewrite to the function with exactly one `user-agent` condition in the supported
form (`.*(Name|Name).*`), currently used for crawlers, and an `/offer/` rewrite
to the web app whose only condition is one of the two queries named below. It
refuses any other conditional rewrite. The Node upstream
serves static files, handles application routes, and supplies the general SPA
fallback. There are no Vercel edge redirects; a new one needs an explicit
translation before the generator will accept it.

The server owns the paths the hosted platform forwards to its function:
`/api/`, `/u/`, `/marketing/`, `/legal/`, `/courses/`, `/link/`, `/offer/`,
`/shop/`, `/p/` and `/cart/`, plus exact `/shop`, `/p`, `/cart` and `/brand.css`
([`forwarded-paths.ts`](../apps/server/src/forwarded-paths.ts), checked
against [`vercel.json`](../vercel.json)). A `GET` under one of them that no
route answers gets the server's `404` instead of the web app document. The
exceptions are `/offer/` requests with `checkout=together` or
`status=success|cancelled`, which the web app renders, as on the hosted
platform. On Node they first pass the same host check as every other document,
so a host without Checkout redirects them or, on a built-in Storefront host, can
show the sales-link page for `checkout=together`, as described in
[Custom domains](custom-domains.md). On the Checkout host, `checkout=together`
with an unavailable offer or a missing terms or privacy address gets the
server's own error page, unless the request also carries
`status=success|cancelled`: a browser then gets the web app document without
that check. Every other unmatched `GET` serves the web app document on Node.

On the static edge, `/` is still answered by the static web-app document: the
[filesystem takes precedence over rewrites](https://vercel.com/docs/project-configuration/vercel-json#rewrites).
A root rewrite alone cannot deliver the dedicated Storefront host's catalogue,
and redirecting `/` to `/shop` would loop with that host's required `/shop` to
`/` redirect. The built-in storefront is therefore not available on the static
edge: server environment validation refuses `BUILTIN_STOREFRONT=enabled` when
`VERCEL_URL` is set. Caddy already proxies every
request, including `/`, to Node and needs no root or storefront rewrite.
Regenerate its output rather than adding a second SPA fallback.

On public HTTP, both production edge modes proxy only the exact, unencoded
`/.well-known/together-domain-check` path, with or without a query, to port
`48730`, preserving the original Host, path and query. The `/.well-known/acme-challenge/*` prefix
is reserved for Caddy, and the remaining HTTP paths redirect to HTTPS.
The private certificate admission endpoint remains on `48732`.

When the edge sends a workspace's shop address to an external storefront, the
[switch runbook](storefront-switch-runbook.md) describes how to move that address
to the built-in storefront, which route changes, and how to put it back.

Both production edge modes send JSON access logs to stdout without the request
object, response headers, or user ID. The default Caddy logger also removes the
request object from runtime logs, including HTTP errors.

## Known limits

- The private certificate-admission check at `/internal/domain-check` admits
  configured hosts without database work. Each app replica also holds a snapshot
  of existing one-level workspace subdomains and every verified
  `tenant_domains` name of either kind (custom domains and `subdomain` rows),
  read in one SQL statement. A name outside the fresh snapshot goes to the
  single-name lookup, which admits the same rows with one precedence rule: in
  multi-workspace mode a one-level name under the platform domain is checked
  against workspace slugs only, so a verified `subdomain` row for such a name
  without a matching workspace is refused there and admitted only once a
  snapshot holds it. Requests trigger at most one snapshot refresh every
  30 seconds, coalesced per replica and independent of the shared unknown-name
  allowance. Snapshot expiry is absolute, 60 seconds from the read's start;
  hits and refresh failures never extend it. Snapshot memory is O(workspaces +
  verified domains), including temporary read/replacement copies, with no
  attacker-requested names retained in it. There is no idle refresh timer.
  Names already in the fresh snapshot need no single-name query or allowance,
  even when first requested after hostile traffic exhausts the allowance.
  A brand-new verified domain or workspace may be refused between snapshot
  refreshes when allowance is exhausted. The next request at least 30 seconds
  after the last refresh triggers a new read with a two-second deadline. With
  healthy database reads and frequent retries, the new name becomes admissible
  within the required 60-second bound. An idle replica refreshes on its next
  request. Snapshot names take precedence over negative cache entries.
  Single-name positive answers expire after 60 seconds and negatives after
  30 seconds from request start, never renewed on hits. Each replica keeps
  separate caches of at most 512 entries each; negative traffic cannot evict
  positives. Snapshot and single-name answers are ordered by the order in
  which the replica started their reads, also within one clock millisecond;
  expiry alone uses the clock. A successful snapshot drops cached positives
  read before it started for names it lacks, and a single-name read that started before the
  newest successful snapshot cannot admit or cache a name that snapshot lacks.
  A single-name read that started after it is newer evidence and still admits
  a name verified a moment ago. A removed or unverified domain is therefore
  admitted at most 60 seconds after its removal on every replica, without
  cross-replica invalidation, and no longer once that replica installs a
  snapshot whose read started after the removal. Already issued edge
  certificates are not revoked by removal. Capacity eviction can cause an
  earlier query but cannot extend the removal window.
  Names absent from the snapshot share one PostgreSQL-backed allowance of 120
  single-name lookups per fixed 60-second window across replicas, not per host
  or client address. Older-window claims consume the stored newer window's spare
  allowance without resetting it or moving its expiry backwards. A replica stops
  claiming until that window ends once a claim is denied (whenever its result
  arrives), fails, or has not returned by its request's deadline; up to four
  already-started claims may still complete. Snapshot refreshes
  remain independent of this suppression.
  Each replica coalesces misses for the same normalized name, runs at most four
  distinct lookups and queues at most 32 more. Overflow rejects immediately.
  The total refresh, queue and lookup budget is two seconds from request start;
  deadlines reject, release logical slots and discard late results without
  caching. A request that reaches its deadline is settled in one place and
  logs exactly one line naming the step it was in (queue, snapshot, claim or
  lookup), whether a result arrives just before the timer, at it or later; a
  snapshot read that misses its own deadline is reported once by the refresh,
  however many requests were waiting for it. The runtime uses a separate pool of five connections, a 500 ms
  connection/acquisition timeout, a 750 ms PostgreSQL statement timeout and a
  1,000 ms driver-query timeout, so slow statements cannot accumulate behind
  expired logical tasks or exhaust the main application pool.
  Limiter, lookup and snapshot failures are logged without hostnames and fail
  closed for names without an unexpired positive or snapshot answer. Lookup
  failures are not cached; snapshot failures are retried at most once per
  30 seconds. Restarts clear local state, not the shared allowance.
- Social and search crawlers reach the server on every path on the hosted
  platform. Here a crawler request outside the paths above that the server does
  not answer still gets the web app document.
