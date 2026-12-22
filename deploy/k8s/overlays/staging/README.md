# Isolated staging-1 preparation

This is an **offline workload slice**, not a deployment or a staging cutover.
Use it only on the dedicated staging-1 cluster, in namespace `together`.
The production overlay, Flux source, existing staging links and existing staging
smoke remain unchanged. Do not point `STAGING_HOST` at this host yet.
First deployment remains owner-only.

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
- Default-deny networking with explicit allowances for cluster DNS and
  same-namespace database clients. All Services are ClusterIP. This overlay
  grants no application ingress and defines no public route or certificate.
  The existing fleet ingress policy still allows traffic from this namespace and
  `kube-system`; the overlay does not revoke those allowances. Verify effective
  connectivity before relying on these policies as an isolation boundary.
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

## Budget, including a future HTTP-01 solver

The fleet-managed namespace, quota and LimitRange must already exist and are
not applied by this overlay. Namespace maximum: requests **500m / 512 MiB**,
limits **1 CPU / 1 GiB**, at most **2 PVCs / 5 GiB**. Only one 2 GiB PVC is
currently requested.

| Concurrent pod | CPU request / limit | Memory request / limit |
| --- | --- | --- |
| App, including schema init maximum | 100m / 400m | 192 / 384 MiB |
| PostgreSQL | 50m / 200m | 64 / 192 MiB |
| One migration | 100m / 200m | 128 / 256 MiB |
| Reserved future solver | 50m / 100m | 64 / 128 MiB |
| Total | **300m / 900m** | **448 / 960 MiB** |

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
  `SMOKE_MEMBER_PASSWORD`, `SMOKE_CREATOR_PASSWORD`.

Database role creation/grants are not implemented here. Do not use the bootstrap
superuser for the application or copy production data, credentials or URLs.
The app imports only named secret keys; unexpected keys cannot override routing
or the image SHA. Do not provision the inherited `together-cron` Secret or
unsuspend CronJobs in this slice. Mail points to an intentionally unavailable
loopback SMTP endpoint and has no external egress; mail smoke cannot pass yet.

There is no automatic fixture seeding. Required password references do **not**
prove that stored accounts lack the public demo password. Before enabling any
public login, implement and run a fail-closed account/password verification for
all seeded accounts (including Studio), use persisted non-demo fixture passwords
on every reseed path, and invalidate old sessions. An empty fresh database is
not a seeded end-to-end staging environment. Do not expose login to inspect it.

## Public ingress and smoke are a separate step

The planned exact host is `${STAGING_APP_BASE_DOMAIN}`. With the supplied
`APP_BASE_DOMAIN`, it is the base host, not the seeded `acme` tenant. The actual
resolver returns no tenant there without an explicit tenant header or a domain
mapping; browser flows and generated links do not acquire that header. The
normal tenant/platform hosts would be `acme.${STAGING_APP_BASE_DOMAIN}` and
`start.${STAGING_APP_BASE_DOMAIN}`. This slice does not serve or certify them.
Do not silently remove tenant assertions, switch single-tenant mode or claim the
single planned host passes the existing staging smoke.

A follow-up must settle real host routing and every required exact TLS host,
then validate ACME **HTTP-01 with the staging issuer first**, followed by the
trusted issuer, for the exact planned host. Neither HTTP-01 nor this slice
provides wildcard TLS; wildcard DNS is not a solution to that separate problem.
No public ingress enablement manifest is included until these prerequisites,
credential checks, solver budget and runtime checks are resolved.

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

After successful preparation, render both overlays:

```bash
kubectl kustomize deploy/k8s/overlays/staging
kubectl kustomize deploy/k8s/overlays/staging/migrate
```

Targeted contracts require local `kubectl` (Kustomize only) and `jq`:

```sh
pnpm --dir app exec vitest run config-regression/staging-kubernetes.test.ts config-regression/staging-smoke-workflow.test.ts config-regression/kubernetes-environment.test.ts config-regression/k3s-release.test.ts --maxWorkers=1
```

After owner-only workload deployment becomes separately ready, initial HTTP
verification must stay behind an authenticated, loopback-only port-forward and
send **no credentials**, testing only health/live, readiness, build SHA and
observed fingerprint. That is not public ingress or full smoke acceptance.
No deployment command is ready until the unresolved prerequisites above are met.
