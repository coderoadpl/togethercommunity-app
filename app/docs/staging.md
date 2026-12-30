# Staging

Staging runs on Kubernetes, from the overlay in
[`deploy/k8s/overlays/staging`](../../deploy/k8s/overlays/staging/README.md):
one app replica, its own PostgreSQL 17 database and a mail sink, all in the
namespace `together`. It holds synthetic data only, never a copy of production.
The overlay README is the reference for credentials, publication and network
rules; this page is the short guide for using staging.

| What | Where |
| --- | --- |
| Platform host | `https://<staging-domain>` |
| Seeded workspace | `https://acme.<staging-domain>` |
| Studio | `https://acme.<staging-domain>/panel` (there is no `/studio` page) |
| Served commit | `https://acme.<staging-domain>/api/health` |

`<staging-domain>` is the `STAGING_APP_BASE_DOMAIN` repository variable. Every
`kubectl` command below needs access to the staging cluster and names its
context explicitly.

## How a Commit Gets There

1. A pull request is merged into `staging`.
2. The push starts `.github/workflows/build-staging-image.yml` when the
   repository variables `STAGING_IMAGE_BUILDS=true` and `STAGING_APP_BASE_DOMAIN`
   are set. It builds one image with the commit embedded, checks it, and records
   the image digest and commit in the `staging-release.json` artifact. It
   deploys nothing.
3. An operator with cluster access puts that digest into the `app` and
   `migrate` overlays (the same digest in both) and sets the PostgreSQL digest
   in `database.yaml` to the one the cluster already runs, or for a first
   rollout to a [verified one](../../deploy/k8s/overlays/staging/README.md).
   They then run the [migration](#migrations) and apply the workload overlay; a
   first rollout reverses these two steps. All three committed digests are
   placeholders that cannot be pulled.
4. A first publication, or a change to the public edge, goes through
   `app/scripts/publish-staging-edge.ts`. See
   [Publishing](../../deploy/k8s/overlays/staging/README.md#publishing).

No workflow in this repository rolls an image out to the staging cluster, so a
merge alone does not change what staging serves.

## Which Commit Is Served

```bash
curl -s https://acme.<staging-domain>/api/health | jq '.data | {sha, version, environment, production, database}'
```

`sha` is the commit built into the running image. Compare it with
`git rev-parse origin/staging`. Expect `environment` to be `staging`,
`production` to be `false` and `database` to be `up`.

## Sign In to Studio

The seeded Studio account is `kontakt+smoke-creator@togethercommunity.app`, the
owner of the `acme` workspace. Do not use the public demo password here. From
the first release that reads `DEPLOYMENT_EXPOSURE`, the reseed removes every
credential that accepts it, and publication is refused while one exists. Do not
restore it and do not share the configured seed password.

Staging sends no mail to the outside. Every message stays in the mail sink,
which is reachable only through a port-forward. The person who will use the
account therefore sets their own password once, on a computer with cluster
access, and then signs in from any device:

1. On the computer, open the mail sink and leave the command running:

   ```bash
   kubectl --context <staging-context> --namespace together port-forward deployment/together-staging-mail-sink 48980:8025
   ```

2. Open `https://acme.<staging-domain>/forgot-password?returnTo=%2Fpanel` and
   request a reset for the seeded Studio account.
3. Open `http://127.0.0.1:48980`, open the newest message and follow its link in
   the same browser. The link works once and for one hour. Never paste it into
   a chat, an issue or a log.
4. Set a new, unique password and save it in a password manager that syncs with
   the phone. Stop the port-forward.
5. On the phone, open `https://acme.<staging-domain>/login?returnTo=%2Fpanel`
   and sign in with the saved password.

A session lasts seven days and is extended while it is in use, so a device that
opens staging at least once a week stays signed in. Setting a password through
the reset link ends every earlier session of that account.

A [reseed](#seeding) replaces the password and, from the first release that reads
`DEPLOYMENT_EXPOSURE`, ends the sessions, so repeat the steps after one. To
avoid that, add a passkey on the phone at
`/panel/settings#security`; adding it asks for the current password. A reseed
does not delete passkeys.

A sign-in link requested on `/login` ends in the same mail sink and is also
valid once, for one hour. It suits a single visit, because the port-forward is
needed again for the next sign-in. Google sign-in is not configured in the
staging overlay.

## Migrations

Migrations run as the separate Job `together-migrate` from
`deploy/k8s/overlays/staging/migrate`, with its own database credentials. The
workload overlay does not include it. Run it with the new image digest before
applying the workload; it does not retry and stops after 15 minutes. The app's
`schema-gate` init container keeps a new pod from starting while the database
is behind the image. An empty database is migrated from `0000`.

Delete the finished Job of the previous release first. It stays in the
namespace, and its image cannot be changed, so applying a new digest over it is
refused:

```bash
kubectl --context <staging-context> --namespace together delete job together-migrate --ignore-not-found
```

On a first rollout the workload overlay creates the database, so apply it
first, create the database roles, then run the Job. The app waits in
`schema-gate` until the migration is done.

Do not run a migration while the publication command runs. The namespace has no
room for both.

## Seeding

Nothing seeds staging automatically. The only seed path to use is
`POST /api/internal/reseed-acme`, called by an operator with `OPERATOR_SECRET`
through a loopback port-forward to `svc/together-app`. It rebuilds only the
synthetic `acme` workspace and sets the passwords of the two smoke accounts from
`SMOKE_MEMBER_PASSWORD` and `SMOKE_CREATOR_PASSWORD`. Anything created in `acme`
by hand is lost.

The overlay sets `INTERNAL_ROUTES` and `DEPLOYMENT_EXPOSURE`, but only a release
that contains them acts on them; an older release ignores both. From the first
release that contains them:

- the public hosts answer 404 on every `/api/internal/*` path;
- the reseed removes credentials that accept the demo password, ends the
  sessions of all seeded accounts, and refuses when either password is missing
  or equals the demo password;
- the full demo seed, the demo reseed and `POST /api/platform/data-reset` are
  not available while the deployment is public.

See
[Sign-in on a public deployment](../../deploy/k8s/overlays/staging/README.md#sign-in-on-a-public-deployment).

## What the Smoke Checks

`.github/workflows/staging-smoke.yml` runs on every push to `staging`, daily,
and on demand. It targets the host in the `STAGING_HOST` repository variable.
The built-in default, `acme.staging.togethercommunity.app`, belonged to the
retired serverless staging and answers 404, so the smoke measures staging only
while the variable is set. A push run first waits about 15 minutes for the host
to serve the pushed commit, then checks:

- the deployment: health, staging identity, current schema, a database
  fingerprint that is pinned and differs from production, the KSeF validator
  and the deep health report;
- the public offer and storefront page of `acme`;
- the seeded member: password sign-in, membership, course list and lesson
  playback;
- acceptance of a sign-in message by the mail transport, checked with the
  member's own session.

It signs in as the seeded member, not as the Studio account, and does not open
Studio. [Staging smoke](observability.md#staging-smoke) lists every check, secret
and variable.

The smoke still refuses to run without the `VERCEL_AUTOMATION_BYPASS_SECRET`
repository secret and sends it with every request. This is a leftover: the
secret opened the retired serverless staging, and nothing in the Kubernetes
deployment reads it. Keep the secret set until the workflow stops requiring it.

Some workflow text is a leftover too. The comment that `staging-links` pins on
the promotion pull request, and its deployment description, still call staging a
Vercel preview that needs a Vercel login; the staging host needs none. The smoke
calls the staging host "the alias", and the image build summary calls the first
deployment owner-only although staging already runs from these images.

### Operator Routes and the Smoke

With the operator secret configured, the smoke workflow calls one operator route
through the public host: `POST /api/internal/sanitize-staging-secrets`, before the
checks. The staging overlay sets `INTERNAL_ROUTES=unproxied-only`, and a release
that reads that variable answers 404 on it. The failed sanitize call does not fail
the run.

The sign-in message check (`auth-mail-serverless`) uses no operator route. It
reads `GET /api/me/sign-in-mail/latest` with the session of the member it signed
in, so `INTERNAL_ROUTES` does not affect it. The smoke of a release that reads the
variable but does not have that member route still reads the closed
`GET /api/internal/auth-send-log/latest`: with the operator secret configured the
check fails, and `promotion-guard` then rejects the commit.

## Troubleshooting

If a migration refuses to run because the database has tables but no migration
journal, it has no rows in `public.__drizzle_migrations` (or, before the journal
moved, in `drizzle.__drizzle_migrations`). That means it was created as a
schema-only copy, so the migrator sees no baseline and would run every migration
again from `0000`. Recreate staging as an empty database. See
[migration journal](deployment-environments.md#migration-journal).

If the host still serves the previous commit about 15 minutes after a push to
`staging`, the `staging-smoke` push run fails its `deployment-alias` check. A
rollout that finishes within the wait needs no re-run. Otherwise compare the
[served commit](#which-commit-is-served) with the pushed one, then check that the
image build succeeded and that an operator rolled its digest out. After the
rollout, re-run the newest `staging-smoke` push run for that commit with
`gh run rerun <run-id>` so it checks again that the host serves that commit.
`promotion-guard` reads only push runs. To probe by hand, use
`gh workflow run staging-smoke.yml --ref staging -f expected_sha=<commit>`.

A scheduled or manual run waits behind a smoke run in progress without
cancelling it. If a push run is still pending while its predecessor stops,
queuing a scheduled or manual run cancels the pending push run. The promotion
guard rejects the cancelled run, so re-run the push run. See
[Promotion Guard](promotion.md#promotion-guard). A push to `staging` or a re-run
of a push run cancels the smoke in progress. Re-run a cancelled push run with
`gh run rerun <run-id>`; a manual run cannot replace it as promotion evidence.
A push run is re-run only when it was cancelled or after the identified cause of
its failure has been fixed, as with the rollout above. An unexplained failure
is a P1 defect to fix, not to re-run. If several push runs tie at the newest
creation time, the same rule applies to each one that is not green, one at a
time, before re-running the guard. Once the newest push runs are green, re-run
the failed `promotion-guard` with `gh run rerun <guard-run-id>`, or mark a draft
promotion ready instead. A smoke re-run does not start the guard. A later push
to `staging` makes the stale commit moot once its own image is rolled out.

## Promotion to Production

Production promotions are pull requests from `staging` itself to `main` while
`STAGING_FREEZE=true`. The `promotion-guard` workflow rejects retired
`promote-*` branches, stale staging heads, and unfrozen staging. The newest
push run of each of `ci.yml` and `staging-smoke.yml` must have succeeded for the
exact staging commit; if creation times tie, all the newest runs must succeed.
See [Promotion](promotion.md) for the owner runbook.

## Retired: Serverless Staging

Staging was previously a serverless preview of the `staging` branch with a
hosted database branch. Its runbook no longer applies: do not create a database
branch, scope preview variables or redeploy a preview to update staging. The
build script `app/scripts/vercel-build.ts` remains in the repository and still
migrates and seeds a serverless staging build; see
[deployment environments](deployment-environments.md).
`POST /api/internal/sanitize-staging-secrets` removes secrets left by a copied
database and has nothing to delete on a database that was never copied. It keeps
OAuth state unless called as described in
[OIDC provider](oidc-provider.md#staging-sanitation-and-copied-sign-in-state).
