# staging-1 overlay

This overlay runs Together on the dedicated staging-1 cluster, in namespace
`together`, behind three public HTTPS hosts. It is not a staging cutover: the
production overlay, Flux source, existing staging links and existing staging
smoke remain unchanged. Do not point `STAGING_HOST` at these hosts yet.

## What the overlay contains

- One app replica using the production Node entrypoint, schema gate and shutdown
  contract. `Recreate` avoids the production replica/surge budget; downtime is
  acceptable here. Background tickers and all inherited CronJobs stay stopped.
- A fresh PostgreSQL 17 StatefulSet and a 2 GiB PVC. It has no import, restore,
  seed, production connection or external database egress. The image is pinned
  to the multi-architecture `postgres:17` index digest; the pin is not a claim
  that its storage behaviour has been tested on this cluster.
- A separate `migrate/` overlay, using the same staging app image digest but a
  separate migration Secret. It is not included in the workload bundle.
- Default-deny networking with explicit allowances for cluster DNS and
  same-namespace database clients. All Services are ClusterIP. One Ingress
  publishes only the app port; the internal domain-check port stays
  cluster-only. The existing fleet ingress policy still allows traffic from this namespace and
  `kube-system`; the overlay does not revoke those allowances. Verify effective
  connectivity before relying on these policies as an isolation boundary.
- An opt-in build-only workflow, `build-staging-image.yml`, restricted to the
  `staging` branch and a separate GHCR image. When the repository owner sets
  `STAGING_IMAGE_BUILDS=true`, a push to `staging` builds the image. Manual
  dispatch also requires the workflow to exist on the default branch. The build
  uses `app/Dockerfile`, embeds the exact build commit and domain, pulls the
  resulting digest, checks its revision label and runtime SHA/domain, and
  records `staging-release.json`. It does not deploy, dispatch smoke, change
  links, or use a hosting/cluster/operator secret. This is build evidence, not
  production release signing or runtime acceptance.

Both app-image pins use the digest from build-staging-image run 49380950572,
built from staging commit `922123c6ca3a14f732afba28ad95ead9a35c8444`:
`ghcr.io/coderoadpl/togethercommunity-app-staging@sha256:883b613c9645667ab3411891de9b58cdc966dfd75c5d8f95d8675051bb986b11`.
The build pulled that digest and checked its revision label, runtime SHA and
domain. The GHCR package answers an anonymous pull, so no registry credentials
are supplied. The PostgreSQL 17 pin is the `public.ecr.aws` index digest
`sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9`,
which includes `linux/amd64` for the x86_64 node. Its non-root UID 999 start and
storage were verified at the first deployment. Replace both app
pins together with the same digest from a later build artifact. Do not override
`APP_COMMIT_SHA` at runtime: `/api/health` must attest the image build, not a
manifest-supplied claim.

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

The solver row is a reservation, not a cert-manager configuration; the first
issuance for all three hosts fitted the quota with the app and PostgreSQL
running. There is no capacity for a second app replica or simultaneous
migration jobs. At the 400m app limit, startup takes about 40 seconds, inside
the 120-second startup probe.

## Staging-only credentials and data

There are no Secret values or provisioning commands in this overlay. An owner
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
unsuspend CronJobs here. Mail goes to `together-staging-mail-sink`, a pinned
Mailpit on SMTP port 1025. The overlay grants SMTP egress only to the app, but
the fleet ingress policy above still admits this namespace and `kube-system`
to the sink. It has no egress and delivers nothing; it keeps at most 200 messages in an `emptyDir`, lost on
restart. Its web view listens on loopback only; reach it with a port-forward to
the pod.

There is no automatic fixture seeding. The only seed path is the smoke-tenant
reseed route, `POST /api/internal/reseed-acme`, which requires
`OPERATOR_SECRET` in the scheduler operator header, seeds only the synthetic
`acme` workspace and uses the configured non-demo smoke passwords. Call it
through a loopback port-forward to `svc/together-app`.

## Public hosts and TLS

The Ingress serves exactly three hosts, all on the app port:

- `together.51-91-58-195.sslip.io`, the base host;
- `acme.together.51-91-58-195.sslip.io`, the seeded tenant;
- `start.together.51-91-58-195.sslip.io`, the platform host.

Certificates come from cert-manager over ACME HTTP-01 through the
`letsencrypt` ClusterIssuer, into the `together-app-tls` Secret. Issuance was
first validated for the same three hosts with `letsencrypt-staging`. HTTP-01
gives no wildcard certificate, so a new tenant host needs its own rule and TLS
entry. The `togethercommunity.app` staging hosts keep pointing at the existing
staging environment until a deliberate cutover.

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

From the repository root, render without contacting a cluster:

```sh
kubectl kustomize deploy/k8s/overlays/staging
kubectl kustomize deploy/k8s/overlays/staging/migrate
```

Targeted contracts require local `kubectl` (Kustomize only) and `jq`:

```sh
pnpm --dir app exec vitest run config-regression/staging-kubernetes.test.ts config-regression/staging-smoke-workflow.test.ts config-regression/kubernetes-environment.test.ts config-regression/k3s-release.test.ts --maxWorkers=1
```

After a deployment, check `/api/health` on each public host: HTTP 200 over a
verified certificate, the expected build commit, database up and schema
current. That is not full smoke acceptance.
