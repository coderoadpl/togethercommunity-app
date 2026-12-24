# Staging

Staging is the `staging` branch Vercel Preview deployment backed by an empty
database on a protected Neon branch. It is not a copy of production data.

For the Kubernetes staging template, which its publication command
(`app/scripts/publish-staging-edge.ts`) exposes through one public Ingress after
its checks pass, and its opt-in image build workflow
(`.github/workflows/build-staging-image.yml`, gated by `STAGING_IMAGE_BUILDS`
and `STAGING_APP_BASE_DOMAIN`), see
[the Kubernetes staging README](../../deploy/k8s/overlays/staging/README.md).

## Owner Runbook

1. Clear the `STAGING_DATABASE_FINGERPRINT` repository variable so the next
   staging smoke run treats the new fingerprint as unpinned, not mismatched.
2. In Neon, create a branch named `preview/staging` from `main` and keep it
   PROTECTED so the Neon <-> Vercel integration cannot garbage-collect it.
   Deleting this branch takes staging down. On that branch, create an empty
   database through Neon -> branch -> Databases -> New database.
3. In Vercel, scope `DATABASE_URL` and `DATABASE_URL_UNPOOLED` for the staging
   Preview environment to that empty database. Use the pooled URL for
   `DATABASE_URL` and the direct URL for `DATABASE_URL_UNPOOLED`.
4. Redeploy the `staging` branch. Migrations run from `0000` and the deployed
   seed populates the empty database.
5. Verify `https://acme.staging.togethercommunity.app/api/health` reports
   `environment: "staging"`, `production: false`, `database: "up"`, and a
   `databaseFingerprint` different from production.
6. Sign in on the seeded `acme` tenant with
   `kontakt+smoke-creator@togethercommunity.app` and `demo-password-15`, or
   inspect the database for the seeded smoke users.
7. Set or update the `STAGING_DATABASE_FINGERPRINT` repository variable from
   the verified staging health response.
8. Keep `STAGING_SMS_ALERTS` unset unless staging SMS are explicitly rearmed;
   unset or anything but `true` = no SMS from staging; production alerts are
   unaffected.
9. Delete the old data-copied staging branch after the new deployment and smoke
   are green.

## Troubleshooting

If the staging build refuses to migrate because the database has tables but no
migration journal, it has no rows in `public.__drizzle_migrations` (or, before
the journal moved, in `drizzle.__drizzle_migrations`). That means it was
created as a schema-only copy of `main`, so the migrator sees no baseline and
would run every migration again from `0000`. Recreate staging as an empty
database on the protected staging branch. See
[migration journal](deployment-environments.md#migration-journal).

If a push to `staging` gets no build from the hosting provider, the commit
shows no build status and the `staging-smoke` run fails its `deployment-alias`
check because the alias still serves the previous commit. Nothing in the
repository can start a staging deployment and agents hold no hosting access, so
the owner redeploys the `staging` branch in the hosting provider's dashboard.
After the redeploy, re-run the newest `staging-smoke` push run for that commit
with `gh run rerun <run-id>` so it checks again that the alias serves that
commit. To probe by hand, use
`gh workflow run staging-smoke.yml --ref staging -f expected_sha=<commit>`.
A scheduled or manual run waits behind a smoke run in progress without
cancelling it. If a push run is still pending while its predecessor stops,
queuing a scheduled or manual run cancels the pending push run. The promotion
guard rejects the cancelled run, so re-run the push run. See
[Promotion Guard](promotion.md#promotion-guard). A push to `staging` or a re-run
of a push run cancels the smoke in progress. Re-run a cancelled push run with
`gh run rerun <run-id>`; a manual run cannot replace it as promotion evidence.
A push run is re-run only when it was cancelled or after the identified cause of
its failure has been fixed, as with the redeploy above. An unexplained failure
is a P1 defect to fix, not to re-run. If several push runs tie at the newest
creation time, the same rule applies to each one that is not green, one at a
time, before re-running the guard. Once the newest push runs are green, re-run
the failed `promotion-guard` with `gh run rerun <guard-run-id>`, or mark a draft
promotion ready instead. A smoke re-run does not start the guard. A later push
to `staging` also deploys and makes the stale commit moot.

## Promotion to Production

Production promotions are pull requests from `staging` itself to `main` while
`STAGING_FREEZE=true`. The `promotion-guard` workflow rejects retired
`promote-*` branches, stale staging heads, and unfrozen staging. The newest
push run of each of `ci.yml` and `staging-smoke.yml` must have succeeded for the
exact staging commit; if creation times tie, all the newest runs must succeed.
See [Promotion](promotion.md) for the owner runbook.

## Deployed Seed Behavior

On the first `app/scripts/vercel-build.ts` invocation per deployment, the
version is derived, migrations run, staging seed markers are inspected, and the
app is built. The staging Preview deployment runs `pnpm run db:seed` only when
the staging database has no seed markers; production never runs that seed path.
After success, the invocation writes a non-served build-once marker keyed by the
deployment id with the derived manifest version and a hash of
`dist/web/index.html`. Later invocations skip migrations, seed inspection,
typecheck, and the web build only when that artifact evidence still matches;
otherwise the invocation builds as the first runner. A waiter fails when the
lock disappears without a verified marker or when its wait times out.

The manual reset path remains `POST /api/platform/data-reset`, exposed only for
`APP_ENV=staging` and `APP_ENV=preview` and guarded by platform-owner access.
Use it to reset staging data from the deployed seed after staging already
exists; do not use build-time seed as a reset mechanism.

`POST /api/internal/sanitize-staging-secrets` remains available for the
transition from an old copied staging branch. On an empty staging database
populated by the deployed seed, it has nothing to delete. It keeps OAuth state;
after a copy, remove copied sign-in state with
`?copied-sign-in-state=remove`, as described in
[OIDC provider](oidc-provider.md#staging-sanitation-and-copied-sign-in-state).
