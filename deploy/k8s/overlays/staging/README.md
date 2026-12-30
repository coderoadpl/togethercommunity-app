# Staging cluster overlay

This overlay runs Together on the dedicated staging cluster, in namespace
`together`. Staging runs from it: the `STAGING_HOST` repository variable names
its `acme` host, which the staging smoke measures and the staging links publish.
The production overlay and the Flux source are separate. No workflow applies
this overlay; every rollout is a manual step of an operator with cluster access.
See [Staging](../../../../app/docs/staging.md#how-a-commit-gets-there) for the
path of a commit.

A plain apply of this overlay publishes nothing. The sibling overlay
[`../staging-public`](../staging-public) adds only the TLS certificate and its
solver policy. No file in the repository declares an Ingress: the publication
command in [Publishing](#publishing) builds the one public Ingress in memory and
applies it only after its checks pass.

## What the slice contains

- One app replica using the production Node entrypoint, schema gate and shutdown
  contract. `Recreate` avoids the production replica/surge budget; downtime is
  acceptable here. Background tickers and all inherited CronJobs stay stopped.
- A fresh PostgreSQL 17 StatefulSet and a 2 GiB PVC. It has no import, restore,
  seed, production connection or external database egress. The image digest is
  deliberately unresolved, not a claim that a particular PostgreSQL image works.
  The read-only root filesystem keeps `/tmp` on a 32 MiB `emptyDir` and the
  default socket directory `/var/run/postgresql` on a separate 1 MiB `emptyDir`.
  The image entrypoint's initialization client expects that default socket path;
  the server must not redirect its socket to `/tmp`.
- A separate `migrate/` overlay, using the same staging app image digest but a
  separate migration Secret. It is not included in the workload bundle.
- Default-deny networking with explicit allowances for cluster DNS,
  same-namespace database clients and the mail sink. All Services are
  ClusterIP. `staging-app-ingress` admits only the Traefik pods in `kube-system`
  and only on the app HTTP port; the internal domain-check port stays
  cluster-only. NetworkPolicies add up, so a policy from outside this overlay
  that admits this namespace or all of `kube-system` widens that allowance; the
  publication command refuses while the applied policies differ from the
  rendered ones in name or spec.
- An in-namespace mail sink (Mailpit, digest-pinned, non-root, read-only root
  filesystem, no egress) on SMTP port 1025. Only the app may send to it.
- An opt-in build-only workflow, `build-staging-image.yml`, restricted to the
  `staging` branch and a separate GHCR image. When the repository owner sets
  `STAGING_IMAGE_BUILDS=true` and supplies the repository variable
  `STAGING_APP_BASE_DOMAIN`, a push to `staging` builds the image. An empty domain
  stops the build before Docker runs. Manual dispatch also requires the workflow
  to exist on the default branch. The build
  uses `app/Dockerfile`, embeds the exact build commit and domain, pulls the
  resulting digest, checks its revision label and runtime SHA/domain, and
  records `staging-release.json`. It does not deploy, dispatch smoke, change
  links, or use a hosting/cluster/operator secret. This is build evidence, not
  production release signing or runtime acceptance.

Both app-image pins and the PostgreSQL 17 pin intentionally use an all-zero digest.
They cannot pull. Before a rollout, set the PostgreSQL pin to the digest the
cluster already runs. Only for a first rollout, resolve one and verify its
architecture/non-root UID and storage behavior. Replace both app
pins with the **same** image digest from the build artifact. Verify the artifact
SHA against the intended staging commit. Do not override `APP_COMMIT_SHA` at
runtime: `/api/health` must attest the image build, not a manifest-supplied claim.
Confirm anonymous GHCR pull availability or an approved staging-only read-only
image pull path; no registry credentials are supplied here.

## Budget, including the HTTP-01 solver

The fleet-managed namespace, quota and LimitRange must already exist and are
not applied by this overlay. Namespace maximum: requests **500m / 512 MiB**,
limits **1 CPU / 1 GiB**, at most **2 PVCs / 5 GiB**. Only one 2 GiB PVC is
currently requested.

| Concurrent pod | CPU request / limit | Memory request / limit |
| --- | --- | --- |
| App, including schema init maximum | 100m / 400m | 192 / 384 MiB |
| PostgreSQL | 50m / 200m | 64 / 192 MiB |
| One migration | 100m / 200m | 128 / 256 MiB |
| Mail sink | 10m / 100m | 32 / 64 MiB |
| HTTP-01 solver, during issuance only | 50m / 100m | 64 / 128 MiB |
| Total | **310m / 1000m** | **480 / 1024 MiB** |

The solver reservation is arithmetic, not a cert-manager configuration. Its
actual resources must be explicitly configured, and the operator checks them
before the first publication; the publication command does not read them.
LimitRange defaults are not evidence of cert-manager's effective resources.
During publication the edge probe pod (10m / 100m, 32 / 64 MiB) runs in
`together` after the certificate is issued and uses the migration reservation,
so do not run a migration while publishing.
There is no capacity for a second app replica or simultaneous migration jobs.
These are scheduling envelopes, not measured safe runtime limits. Migration
memory, application startup and PostgreSQL load must be tested before exposure.

## Staging-only credentials and data

There are no Secret values or provisioning commands in this slice. An owner
must provision new, random staging-only values through the approved path:

- `together-staging-postgres`: `password` for initial local database bootstrap;
  database `together_staging`, bootstrap role `together_staging_owner`.
- `together-staging-migrate-env`: `DATABASE_URL`, local database only, with the
  migration role. Its credentials never enter the application container.
- `together-staging-app-env`: `DATABASE_URL` for a separate least-privilege app
  role, `BETTER_AUTH_SECRET`, `SECRETS_MASTER_KEY` (32 random bytes, base64),
  `EMAIL_DISPATCH_SECRET`, `MARKETING_TICK_SECRET`, `CRON_SECRET`,
  `SMOKE_MEMBER_PASSWORD`, `SMOKE_CREATOR_PASSWORD`, `OPERATOR_SECRET`.

Database role creation/grants are not implemented here. Do not use the bootstrap
superuser for the application or copy production data, credentials or URLs.
The app imports only named secret keys; unexpected keys cannot override routing
or the image SHA. Do not provision the inherited `together-cron` Secret or
unsuspend CronJobs here; `staging-app-ingress` would not admit them either.
Mail goes to `together-staging-mail-sink`. It delivers nothing and keeps at most
200 messages in an `emptyDir`, lost on restart; its web view listens on
loopback only, so reach it with a port-forward to the pod.
[Sign in to Studio](../../../../app/docs/staging.md#sign-in-to-studio) gives the
command and the steps for the seeded Studio account.

## Sign-in on a public deployment

The app runs with `DEPLOYMENT_EXPOSURE=public`. A release from before that
variable ignores it and has none of the seed, reseed and data reset protections
below. Each precondition for public
sign-in below names what enforces it and when; what the code does not enforce
is listed under [operator preconditions](#first-run-operator-preconditions):

| Precondition | Enforced by | When |
| --- | --- | --- |
| The app process runs with `DEPLOYMENT_EXPOSURE=public` | The publication command reads the environment of process 1 in each app pod and refuses otherwise | At each publication, before the Ingress is applied |
| The full demo seed never runs | `seed.ts` exits with an error when its own environment has `DEPLOYMENT_EXPOSURE=public` | At each start of `seed.ts` |
| The demo reseed never runs | `reseed.ts` and the staging data reset refuse under the same condition; the app does not compose the platform data reset route | At each start of the script; the route at each app start |
| The smoke-tenant reseed uses configured passwords | The reseed refuses when `SMOKE_MEMBER_PASSWORD` or `SMOKE_CREATOR_PASSWORD` is missing or equals the shared demo password | At each smoke-tenant reseed |
| No seeded account accepts the demo password, Studio included | The smoke-tenant reseed deletes the password credential of every seeded account that accepts it, then refuses and rolls back if one still does | At each smoke-tenant reseed |
| No seeded account accepts the demo password, Studio included | The publication command counts, read-only and with the reseed's own definition, the seeded accounts that accept it in the database of each app pod, and refuses unless the count is zero | At each publication, before the Ingress is applied |
| Sessions of seeded accounts from before a reseed end | The smoke-tenant reseed deletes the sessions of every seeded account | At each smoke-tenant reseed; the publication command does not check sessions |

The flag defaults to `private`; any value other than empty or `private` counts
as public. A script run without the variable therefore assumes a private
deployment: seed only through the reseed route below, which reads the app's own
environment. Production behaviour does not depend on the flag.

There is no automatic fixture seeding. The only seed path is the smoke-tenant
reseed route, `POST /api/internal/reseed-acme`, which requires `OPERATOR_SECRET`
in the scheduler operator header and seeds only the synthetic `acme` workspace.
Call it through a loopback port-forward to `svc/together-app`.

## Client address

Authentication rate limits key on `X-Forwarded-For`, which must hold exactly one
address written by the proxy ([client address](../../../../app/docs/kubernetes.md#client-address)).
On the staging cluster the proxy is the cluster's Traefik, behind its ServiceLB load
balancer. That holds only when:

- Traefik does not trust client forwarding headers, so it replaces any
  `X-Forwarded-For` a client sends with the connection's address;
- the Traefik Service keeps the client address (`externalTrafficPolicy: Local`);
- the public hosts resolve straight to the Traefik load balancer, with no other
  proxy in front;
- nothing but Traefik reaches the app port.

These are cluster settings outside this overlay. The publication command reads
the first two from Traefik's own API and the Service, checks the third against
DNS as seen from the applying machine, and probes the fourth from one pod in
`default`; [What a run observes](#what-a-run-observes) lists exactly what that
covers and what it does not.

## Operator routes

From the first release that contains `INTERNAL_ROUTES`, no `/api/internal/*`
route is public; an older release ignores the variable. With
`INTERNAL_ROUTES=unproxied-only` the app answers 404 on those paths to every
request that carries `X-Forwarded-For`, which Traefik adds to each request it
forwards. A loopback
port-forward to `svc/together-app` adds no such header and remains the way to
reach the reseed and other operator routes. The staging smoke reads its sign-in
mail evidence from `GET /api/me/sign-in-mail/latest` with the smoke member's own
session, so it needs no operator route.

## Publishing

`../staging-public` adds to the staging overlay one Certificate,
`together-app-tls`, for exactly `${APP_BASE_DOMAIN}`, `acme.${APP_BASE_DOMAIN}`
and `start.${APP_BASE_DOMAIN}` from the `letsencrypt` ClusterIssuer over
HTTP-01, and `staging-acme-solver-ingress`, which admits only the Traefik pods
to the solver pods on TCP 8089. It renders and applies without an Ingress and
publishes nothing. The one Ingress, `together-app`, for the same three hosts on
the app HTTP port, served only on Traefik's `websecure` entrypoint, exists only
in the publication command, which builds it in memory and sends it to
`kubectl apply -f -`. HTTP-01 gives no wildcard certificate, so a new tenant
host needs its own name in the certificate and in the command.
An operator who writes an Ingress by hand bypasses every check below; that is
outside what this overlay and the command can prevent.

### First run: operator preconditions

The command cannot establish these. The operator confirms them before the
first run; they are preconditions, not facts the command has proven:

- sessions of seeded accounts from before the deployment became public can
  outlast it, because each ends only at sign-out or revocation, at the session
  lifetime, or at a smoke-tenant reseed, so the operator runs one reseed with
  configured passwords before the first publication; the command counts
  password credentials, not sessions;
- the HTTP-01 solver's actual resources are explicitly configured and fit the
  [budget](#budget-including-the-http-01-solver); the command does not read them;
- nothing writes a demo-password credential into the database outside the
  seed and reseed paths above, and after publication seeding runs only through
  the reseed route, because a script run without `DEPLOYMENT_EXPOSURE` assumes a
  private deployment; the command counts once per app pod before the apply and
  does not watch the database afterwards;
- the kube context names the intended staging cluster;
- no other Ingress, IngressRoute or TLSStore exists for the three hosts (the
  command refuses on any other Traefik router it can see for them, but a
  TLSStore default certificate is not inspected);
- the issuer's HTTP-01 solver is served on Traefik's plain-HTTP entrypoint;
- the command runs from a machine outside the cluster, whose public addresses
  are the ones passed as `--client-ipv4` and `--client-ipv6`;
- no migration and no second run of the command happen at the same time; the
  command takes no lock.

Traefik must serve its API on its internal `traefik` entrypoint (`api.insecure`
or the dashboard enabled); without it the command refuses, because it cannot
read the effective configuration. Enabling it is a change to the cluster-wide
Traefik installation, outside this overlay.

### Run

Run from the repository root with the site addresses prepared (below) and the
staging overlay applied:

```sh
pnpm --dir app exec tsx scripts/publish-staging-edge.ts --context <staging cluster kube context> --cluster <kube-system namespace UID> --client-ipv4 <this machine's public IPv4> [--client-ipv6 <its public IPv6>]
```

`--cluster` is the UID of the cluster's `kube-system` namespace, recorded once
from a context the operator has verified
(`kubectl --context <context> get namespace kube-system -o jsonpath='{.metadata.uid}'`).
The command reads that UID before its first change and refuses, having
changed nothing, when the context reaches a different cluster.

Every run takes the public site offline from its start until its final apply:
the first change it makes is removing the Ingress, and the site is published
again only after every check before the apply has passed.

Every cluster call uses the given context. The command needs `kubectl` and
`curl` on the applying machine, and the probe pods need to pull the app image
in `together` and `default`. Each `kubectl` request has
`--request-timeout=30s`, and every `kubectl` or `curl` process is stopped after
90 seconds and counts as a failed step. `curl` runs with
`--disable --noproxy '*'` and without the proxy variables of the environment,
so it ignores `.curlrc` and proxies and connects directly to the address it is
given. It stops at the first failed step:

| Step | Refuses when |
| --- | --- |
| Pin the cluster | the `kube-system` UID differs from `--cluster` |
| Inspect earlier probes (read-only) | an object labelled `togethercommunity.app/edge-probe` in `together` or `default` is not exactly a probe this command creates (name from its label, kind, the full label set, no owner, and for an Ingress only its own probe path and Service); the object is named, left untouched, and nothing is changed |
| Unpublish and sweep | an Ingress `together-app` left by an earlier run cannot be removed in three attempts, or the probes of earlier runs are not confirmed gone within a minute after their removal; what it removed is printed |
| Inspect the Traefik Service | it is not `LoadBalancer` with `externalTrafficPolicy: Local`, or has no address |
| Check the client addresses | `--client-ipv4` or `--client-ipv6` equals a node or load-balancer address, or a node reports no IP address of its own (a host name alone does not count) |
| Resolve the three hosts | a host has no A record, an A or AAAA record is not a Traefik address, or an AAAA record exists without `--client-ipv6` |
| Read Traefik's effective configuration | for any running Traefik pod, through the API-server pod proxy, reading the entrypoint, HTTP router and TCP router lists page by page, 100 entries a page, until Traefik refuses a page, then confirming that end with two more answers (after N entries, a single page of N+1 entries must hold exactly the N names read, in order, which an empty list answers with an empty page; and for N above zero, at one entry a page, page N must hold exactly the last entry read and page N+1 must be refused); each read takes the router totals from `/api/overview`, walks the three lists twice and takes the totals again. These stop the command at once: the API does not answer the overview or a page of the walk; the first page is refused or a later page fails in any other way than a refusal; such an answer has an unknown shape; a list holds more than 6400 entries. A read is not proven complete when the end is not confirmed by both answers, a failed or unknown-shaped answer to one of those confirming requests included, a page after the first comes back empty or repeats a name, the two walks differ, or the HTTP or TCP router totals before and after differ from each other or from the count read, since each of these can also come from a list that changed while it was read; the lists are read up to three times, 2 seconds apart, and the command stops when none is proven complete, naming the reason of the last one (before any change that is the first read; while the command waits for its own routers to appear, such a read counts as not yet, and a wait that runs out names it); an answer lacks a field a decision depends on (router name, provider, rule, service and status; entrypoint name, address and `forwardedHeaders`; TCP router name and rule; the overview's router totals); a router for the three hosts reports no entrypoint; `websecure` is missing, is not what Service port 443 reaches, or trusts `forwardedHeaders` or `proxyProtocol` from any address; a Service port maps to no entrypoint; an HTTP or TCP router on a public entrypoint serves one of the three hosts, other than the command's own probe and cert-manager's HTTP-01 solver. A solver router is accepted only when its Ingress is named `cm-acme-http-solver-*`, has exactly one owner, a live `acme.cert-manager.io/v1` Challenge of type HTTP-01 for one of the three hosts from the `letsencrypt` ClusterIssuer, and routes exactly that host and `/.well-known/acme-challenge/<token>` to a `cm-acme-http-solver-*` Service on 8089; anything less specific could hide a foreign router behind a solver's name |
| Check the issuer | ClusterIssuer `letsencrypt` is not Ready |
| Apply the solver policy and the Certificate, then wait | the Certificate is not Ready for its current generation within ten minutes, or Secret `together-app-tls` holds no readable certificate |
| Read the app's settings | an app pod has no ready endpoint, does not answer its own health check, its process 1 is not the app server, or that process's environment does not have `DEPLOYMENT_EXPOSURE=public`, `INTERNAL_ROUTES=unproxied-only` and one trusted proxy header shared by every pod |
| Count demo-password accounts | in an app pod, `node --max-old-space-size=48 adapters/db/demo-password-check.js`, which counts in a read-only transaction against the `DATABASE_URL` of process 1 with the smoke-tenant reseed's own definition of a seeded account that accepts the shared demo password, reports any such account, gives no readable answer, does not finish (it stops itself after 25 seconds), exits with an error, finds no `DATABASE_URL`, or the pod's UID or app container differs from the one whose settings were read; the run prints only the count, and every refusal names the remedy: run the smoke-tenant reseed with configured passwords, then publish again. The check's heap is capped at 48 MB because it shares the `app` container's memory limit with the running server |
| Edge probe | one of its four objects cannot be created under a fresh name, the probe is not ready within three minutes, or is not confirmed removed afterwards; an echo backend behind an Ingress built by the same function as the app's, requested for every host through every resolved Traefik address over verified TLS, without the trusted header, with a forged one, with a forged chain and with repeated headers, does not see exactly the client address in that header each time; or its routers are not enabled, TLS-only on `websecure` with no middleware, identical across hosts and pods |
| Negative control | a one-off pod in `default`, run from the app image, cannot be created under a fresh name, is replaced under its name by a pod with another UID or is gone at any read up to and including the one after its log is read, does not complete within five minutes, cannot reach cluster DNS, reaches the app Service or any app pod on 48730, or is not confirmed removed afterwards |
| Policies | the applied NetworkPolicies in `together` differ in name from the rendered set, or `kubectl diff` reports a spec difference |
| Apply the Ingress, then check | Traefik does not show the app routers in 24 tries, each failed one followed by a 5-second pause, or they differ from the probe router; another router for the hosts appears; for any host at any resolved address, `/api/health` does not answer 200 over HTTPS with exactly the leaf certificate in Secret `together-app-tls`; plain HTTP to `/api/health` gives any outcome other than the accepted set below, a failed connection included; or `/api/internal/secret-fingerprints` does not answer 404 for each of the four header cases |

What the list reading proves, and what it does not. Through the API-server
proxy, `kubectl` reports any refused page only as
`Error from server (BadRequest)`, without Traefik's message, and it does not
show Traefik's `X-Next-Page` header, so a refused page alone does not prove
that a list ended. Traefik refuses a page only when it starts at or past the
end of the list, never refuses the first page, and sets no upper limit on
`per_page` (`pagination()` in `pkg/api/criterion.go`, lines 59-86 in v2.11.31
and 96-123 in v3.6.4). The end of every list therefore rests on an answer with
data: one page of N+1 entries starts at the first entry and cannot be refused,
so it holds more than the N names read when the list is longer, whatever N is,
0 and exact multiples of 100 included, and an empty page proves an empty list.
The check at one entry a page also catches an API that ignores `per_page`. For
the HTTP and TCP routers the overview totals check the count as well; Traefik
reports no total for entrypoints, so for them the two answers after the walk
are the evidence of the end. Each wait for the command's own routers makes 24
tries and pauses 5 seconds after every try that fails, the last one included,
and each try reads every Traefik pod up to three times, 2 seconds apart. When
the routers never appear, its pauses add up to exactly 120 seconds if every
first read is proven complete and, with one Traefik pod, to 216 seconds
(120 + 24 × 4) if every read has to be repeated; the requests come on top, each
bounded by `kubectl`'s 30-second request timeout and its process by 90 seconds,
so a slow API makes the wait longer. Matching totals and two identical walks are not an atomic snapshot:
a router that exists only between two reads, changes that alter both walks in
the same way, or an API that consistently answers as if a list ended early can
still go unseen. This was established against the Traefik v2.11.31 and v3.6.4
source and `kubectl` v1.38.0; check it again after upgrading Traefik on the
cluster or `kubectl` on the applying machine.

Plain HTTP is accepted only as Traefik's own not-found answer (status 404 with
the body `404 page not found`, meaning no router serves the host on the
plain-HTTP entrypoint) or as a 301, 302, 307 or 308 redirect to
`https://<host>/api/health` or `https://<host>:443/api/health`. Any other
status, a redirect elsewhere, an empty answer, a timeout or a refused
connection is a refusal, since it proves neither that the app is unreachable
over plain HTTP nor that the client is sent to HTTPS.

The internal-route check expects 404 rather than 401 because Traefik writes
`X-Forwarded-For` with the client address on every request it forwards, the
app's trusted header. With `INTERNAL_ROUTES=unproxied-only`, which this overlay
sets, the app answers 404 to any internal route that carries that header: in
`buildApp` (`app/apps/server/src/app.ts`) the `unproxiedInternalRoutes`
middleware is registered before the host-class guard and before
`secretFingerprintsGuard`, the secret check on the fingerprint route, so
through the edge the secret check is never reached. A 401 there would mean that
the request reached the app without the header, which is the port-forward path;
`app/apps/server/src/app.test.ts` checks both answers. Each of the four header
cases (none, forged, forged chain, repeated) must therefore answer 404.

The time of the run and the cluster (the `kube-system` namespace UID) are
written onto the Ingress annotations. The probe pods carry
`activeDeadlineSeconds` (600 for the echo, 300 for the negative control), and
the echo backend is removed as soon as its last request has been checked.
Each probe object is created on its own, and the command removes only the
objects it created, each by the UID its creation returned (a delete with a UID
precondition), and earlier probes by the UID read when they were inspected. An
object that already held the name, or one that replaced a probe under its
name, is left in place. Each removal is confirmed by reading the name back; a
probe that is not confirmed gone is named in the refusal, stops at its
deadline, and the next run removes it. Until Traefik drops their routers, routers of removed probes
are accepted only by their exact route.

### On refusal and interruption

Once the cluster is pinned and the earlier probes are inspected, the command
registers the removal of the public Ingress, before its first change, and drops
that registration only after every check after the apply has passed. A refusal
before that point changes nothing.
Any refusal, unexpected error, SIGINT, SIGTERM or SIGHUP therefore removes the
Ingress, retrying three times, and the message says which of these is true: the
Ingress was removed, none exists, or it could not be removed, with the command
that removes it by hand. A run that found an Ingress from an earlier run and
then refuses leaves none. A run that is killed with SIGKILL, or whose machine
loses power, leaves whatever it had applied; the next run removes it first.

Rollback: delete `ingress/together-app` in `together`; the workloads keep
running cluster-only. The Certificate and the solver policy may stay.

### What a run observes

Observed directly: Traefik's effective entrypoints and routers as its own API
reports them for each running pod at the time of reading; the client address
the echo backend receives through each resolved address; the leaf certificate
served at each address; the plain-HTTP and internal-route answers of the
published app at each address; the environment of the app process; the number
of seeded accounts accepting the shared demo password in the app's database at
the time of the count; NetworkPolicy names and specs; one pod in `default`
reaching the app port.

Not observed: the app's own view of the client address (no endpoint reports it,
and none is added; the internal-route 404 with forged headers is the only check
against the published app); DNS as other resolvers see it; clients on other
networks; pods in namespaces other than `default`; a TLSStore default
certificate; Traefik's state between reads or after the run; sessions of
seeded accounts; the database between the count and the apply; any change made
after the run ends.

## Smoke is a separate step

Applying this overlay starts no smoke. `staging-smoke.yml` starts on the push to
`staging` and waits about 15 minutes for the `STAGING_HOST` host to serve the
pushed commit. Roll the new digest out within that time, or re-run the push run
after the rollout as described in
[Troubleshooting](../../../../app/docs/staging.md#troubleshooting). The build
workflow is not a substitute for either required staging push check or promotion
acceptance.

The smoke pins this database with `STAGING_DATABASE_FINGERPRINT`, a fingerprint
of the host in `DATABASE_URL`; a different host needs a new pin. It still
requires the `VERCEL_AUTOMATION_BYPASS_SECRET`
repository secret and sends it as a header, a leftover from the retired
serverless staging that this deployment does not read. The secret is not an
access wall for these hosts.

With the operator secret configured, the smoke workflow also calls one operator
route, the secret sanitize, through the public host, which this overlay closes.
The refused call does not fail the run. See
[Operator routes and the smoke](../../../../app/docs/staging.md#operator-routes-and-the-smoke).

## Local verification only

From the repository root, set `STAGING_APP_BASE_DOMAIN` to the same operator
value as the repository variable, then prepare the ignored local input and render
without contacting a cluster. The input must contain exactly the three explicit
`KEY=VALUE` entries below, with no trailing slash on the URL. A missing input file
stops the workload render; it does not select a default installation.
Always produce the file with this preparation step; do not edit it by hand.

```bash
: "${STAGING_APP_BASE_DOMAIN:?required}"
if [[ "$STAGING_APP_BASE_DOMAIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?([.][a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]; then
  printf 'APP_BASE_URL=https://%s\nAPP_BASE_DOMAIN=%s\nAPP_CUSTOM_DOMAIN_TARGET=%s\n' "$STAGING_APP_BASE_DOMAIN" "$STAGING_APP_BASE_DOMAIN" "$STAGING_APP_BASE_DOMAIN" > deploy/k8s/overlays/staging/app/.env.site-addresses
else
  printf '%s\n' 'STAGING_APP_BASE_DOMAIN must be a plain lowercase DNS name with at least two labels' >&2
fi
```

After successful preparation, render the overlays:

```bash
kubectl kustomize deploy/k8s/overlays/staging
kubectl kustomize deploy/k8s/overlays/staging/migrate
```

The public overlay renders the certificate and its solver policy and no
Ingress; publishing is described in [Publishing](#publishing):

```bash
kubectl kustomize deploy/k8s/overlays/staging-public
```

Targeted contracts require local `kubectl` (Kustomize only) and `jq`:

```sh
pnpm --dir app exec vitest run config-regression/staging-kubernetes.test.ts config-regression/staging-smoke-workflow.test.ts config-regression/kubernetes-environment.test.ts config-regression/k3s-release.test.ts scripts/publish-staging-edge.test.ts --maxWorkers=1
```

After a deployment, check `/api/health` on each public host: HTTP 200 over a
verified certificate, the expected build commit, database up and schema
current. That is not full smoke acceptance.
