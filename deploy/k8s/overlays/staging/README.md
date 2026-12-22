# staging-1 overlay

This overlay runs Together on the dedicated staging-1 cluster, in namespace
`together`. It is not a staging cutover: the production overlay, Flux source,
existing staging links and existing staging smoke remain unchanged. Do not point
`STAGING_HOST` at these hosts yet. First deployment remains owner-only.

A plain apply of this overlay publishes nothing. The sibling overlay
[`../staging-public`](../staging-public) adds the one Ingress, and it renders
only after the cluster prerequisites in [Publishing](#publishing) have been
checked and recorded on the applying machine.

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
  publishing check refuses to record its prerequisites while such a policy
  exists.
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
They cannot pull. Before any owner deployment, resolve the database image digest,
verify its architecture/non-root UID and storage behavior, and replace both app
pins with the **same** image digest from the build artifact. Verify the artifact
SHA against the intended staging commit. Do not override `APP_COMMIT_SHA` at
runtime: `/api/health` must attest the image build, not a manifest-supplied claim.
Confirm anonymous GHCR pull availability or an approved staging-only read-only
image pull path; no registry credentials are supplied here. No actual image was
built or pulled as part of this local preparation.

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
actual resources must be explicitly configured and checked before public TLS;
LimitRange defaults are not evidence of cert-manager's effective resources.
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

## Sign-in on a public deployment

The app runs with `DEPLOYMENT_EXPOSURE=public`. The code, not this document,
enforces the preconditions for public sign-in:

| Precondition | Enforced by |
| --- | --- |
| The full demo seed never runs | `seed.ts` exits with an error |
| The demo reseed never runs | `reseed.ts` and the staging data reset refuse; the platform data reset route is not composed |
| The smoke-tenant reseed uses configured passwords | It refuses when `SMOKE_MEMBER_PASSWORD` or `SMOKE_CREATOR_PASSWORD` is missing or equals the shared demo password |
| No seeded account accepts the demo password, Studio included | Each smoke-tenant reseed deletes the password credential of every seeded account that accepts it, then refuses and rolls back if one still does |
| Sessions from before a reseed end | Each smoke-tenant reseed deletes the sessions of every seeded account |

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
On staging-1 the proxy is the cluster's Traefik, behind its ServiceLB load
balancer. That holds only when:

- Traefik does not trust client forwarding headers, so it replaces any
  `X-Forwarded-For` a client sends with the connection's address;
- the Traefik Service keeps the client address (`externalTrafficPolicy: Local`);
- the public hosts resolve straight to the Traefik load balancer, with no other
  proxy in front;
- nothing but Traefik reaches the app port.

These are cluster settings outside this overlay, so they are checked and
recorded rather than assumed; see [Publishing](#publishing).

## Operator routes

No `/api/internal/*` route is public. With `INTERNAL_ROUTES=unproxied-only` the
app answers 404 on those paths to every request that carries
`X-Forwarded-For`, which Traefik adds to each request it forwards. A loopback
port-forward to `svc/together-app` adds no such header and remains the way to
reach the reseed and other operator routes.

## Publishing

`../staging-public` renders the staging overlay plus one Ingress, `together-app`,
for exactly `${APP_BASE_DOMAIN}`, `acme.${APP_BASE_DOMAIN}` and
`start.${APP_BASE_DOMAIN}`, all on the app HTTP port, with one certificate
`together-app-tls` from the `letsencrypt` ClusterIssuer over HTTP-01. HTTP-01
gives no wildcard certificate, so a new tenant host needs its own rule and TLS
entry.

The render reads the ignored file `../staging-public/.env.edge-prerequisites`.
Without it, or with any of its five entries missing, `kubectl kustomize` fails,
so the Ingress cannot be applied by accident. Only
`../staging-public/record-edge-prerequisites.sh` writes the file: it first
deletes any earlier copy, checks each prerequisite against the current cluster
context and writes the file only when all of them pass. The recorded time is
copied onto the Ingress annotations. Run it again before every apply of the
public overlay.

| Prerequisite | Verified by |
| --- | --- |
| `TRAEFIK_IGNORES_CLIENT_FORWARDED_HEADERS` | `kubectl -n kube-system get deployment traefik -o jsonpath='{.spec.template.spec.containers[*].args} {.spec.template.spec.containers[*].env}'` shows no `forwardedHeaders`, `proxyProtocol` or `configFile` |
| `TRAEFIK_RECEIVES_CLIENT_ADDRESS` | `kubectl -n kube-system get service traefik -o jsonpath='{.spec.type}/{.spec.externalTrafficPolicy}'` prints `LoadBalancer/Local` |
| `HOSTS_RESOLVE_TO_TRAEFIK` | `dig +short A <host>` for each of the three hosts returns only addresses from `kubectl -n kube-system get service traefik -o jsonpath='{.status.loadBalancer.ingress[*].ip}'` |
| `APP_PORT_REACHABLE_ONLY_FROM_TRAEFIK` | `kubectl -n together get networkpolicy` lists only this overlay's policies, including `staging-app-ingress`; `kubectl -n kube-system get pods -l app.kubernetes.io/name=traefik` finds Traefik; a one-off pod in `default`, run from the app image, reaches cluster DNS but not `together-app.together:48730` |
| `CLUSTER_ISSUER_READY` | `kubectl get clusterissuer letsencrypt -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}'` prints `True` |

The one-off probe pod needs to pull the app image in `default` and reach cluster
DNS from there; when it cannot, the check fails rather than passes.

With the site addresses prepared (below) and the staging overlay applied:

```sh
deploy/k8s/overlays/staging-public/record-edge-prerequisites.sh
kubectl kustomize deploy/k8s/overlays/staging-public
```

Rollback: delete `ingress/together-app` and `configmap/together-edge-prerequisites`
in `together`; the workloads keep running cluster-only.

## Smoke is a separate step

Before opting in a new CI route, isolate it from the Vercel bypass secret, reject
arbitrary dispatch origins and credential-bearing redirects, provide dedicated
non-demo smoke credentials, and retain SHA, staging identity and production/
staging database fingerprint gates. Measure and pin the new database fingerprint;
do not reuse the existing staging pin. Preserve alert-gate/observe-only policy.
The existing `staging-smoke.yml` and `staging-links.yml` must keep serving their
current environment until that explicit cutover. This build workflow is not a
substitute for either required staging push check or promotion acceptance.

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

The public overlay renders only with recorded prerequisites, see
[Publishing](#publishing).

Targeted contracts require local `kubectl` (Kustomize only) and `jq`:

```sh
pnpm --dir app exec vitest run config-regression/staging-kubernetes.test.ts config-regression/staging-smoke-workflow.test.ts config-regression/kubernetes-environment.test.ts config-regression/k3s-release.test.ts --maxWorkers=1
```

After a deployment, check `/api/health` on each public host: HTTP 200 over a
verified certificate, the expected build commit, database up and schema
current. That is not full smoke acceptance.
