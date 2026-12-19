# Versioning

Deployment builds derive the application version from Git history. The
[version surfaces reference](version-surfaces.md) describes how the server,
browser, and CLI expose it.

## The rules

| Component | Counts |
|---|---|
| MAJOR | nothing — it stays at the major component of the `app/package.json` version until the owner raises it |
| MINOR | promotions to production: merge commits `Merge pull request #N from coderoadpl/staging` on `main` |
| PATCH | pull request merges into the trunk since that promotion: merge commits `Merge pull request #N from coderoadpl/<branch>` reachable from `HEAD` but not from the last promotion |

A promotion therefore raises MINOR and resets PATCH to zero, because after the
promotion no pull request merge is outside it yet. Nothing is bumped by hand,
no commit carries a version, and CI never writes a version back into the
repository.

For example, with MAJOR zero, the thirteenth promotion derives `0.13.0` and
five pull request merges after it derive `0.13.5`.

## Derivation

`app/scripts/derive-version.ts` counts merges using Git. From `app/`, with Node
24, run:

```bash
node scripts/derive-version.ts
node scripts/derive-version.ts --json
```

JSON mode returns the version, its three components, the commit SHA, whether
HEAD is a promotion, and whether the history is complete.

MINOR walks `git log --first-parent --merges` over the first `main` ref that
exists out of `refs/versioning/main`, `refs/remotes/origin/main`,
`refs/heads/main`. PATCH walks `git log --merges HEAD ^<last promotion>`. Both
pre-filter with `--grep` and then match the merge subject exactly, so a
`Merge branch …` commit never counts.

Given the same checkout commit and `main` history, the result is the same on
any machine.

## Where the number surfaces

On serverless deployments built through `vercel-build`, the first invocation
derives the version and writes it into that build's copy of `app/package.json`
before migrations and the build run. Later invocations reuse the artifact only
after verifying its entry hash and derived manifest version. Containerized
Kubernetes releases use the signed image build described below instead of
`vercel-build`. Both build routes stamp the manifest version read by these
surfaces:

- `/api/health` version and the OpenTelemetry service version;
- the browser build stamp `vX.Y.Z (<sha>)` in the footer and on the login
  screen, and the build info in settings;
- the CLI `--version` flag and `version` command.

The signed production workflow derives the version from a full checkout of the
`main` commit being released. It stops before building or pushing if derivation
is incomplete, the derived SHA differs from `GITHUB_SHA`, or the version fails
the SemVer check. It passes the verified version as the `APP_VERSION` build
argument because the Docker build context excludes `.git`. The
[Kubernetes guide](kubernetes.md#image) shows how to derive and pass it in a
local image build. Tests, local runs, and image builds without an explicit
version keep the committed manifest value.

## The history the derivation needs

- **CI** checks out with `fetch-depth: 0`, so every branch and the full history
  are present.
- **Vercel** clones the deployed branch about ten commits deep, with no other
  branches and no remote configured
  ([configuring a build](https://vercel.com/docs/builds/configure-a-build)).
  Set `VERCEL_DEEP_CLONE=true` in the project environment to get the full
  history. When the clone is still shallow, the script re-fetches
  `+refs/heads/*:refs/versioning/*` from
  `https://github.com/$VERCEL_GIT_REPO_OWNER/$VERCEL_GIT_REPO_SLUG.git`, which
  needs no credentials because the repository is public.
- **Docker and tests** have no promotion history to read and fall back to the
  manifest, unless the image build passes `APP_VERSION` derived outside the
  build context.

When history is incomplete, the derivation returns the manifest version with
`+unknown` build metadata and reports `complete: false`. If Git cannot supply
`HEAD`, the SHA falls back to `VERCEL_GIT_COMMIT_SHA` when available. The signed
release workflow rejects an incomplete result; a Vercel footer reading
`v0.1.0+unknown (abc1234)` means the build lacked history, not that the
application is at `0.1.0`.

## Tags and changelog

The `release-tag` job in `.github/workflows/ci.yml` runs after the gates on a
push to `main`. When that push is a promotion it creates the annotated tag
`vX.Y.Z` through the GitHub API and publishes a release whose notes are the
changelog. Tags are never moved: an existing tag succeeds only when it resolves
to the current `GITHUB_SHA`, dereferencing annotated tags through the GitHub
`git/tags` API until it reaches a commit. A tag pointing elsewhere fails the job.
Only an HTTP 404 from the initial ref lookup means the tag is missing; other API
failures, including failures while resolving an annotated tag, fail the job.

`app/scripts/changelog.ts` builds those notes from the pull request titles
carried in the merge commit bodies since the previous `v*` tag, grouped by the
`feat` / `fix` / `ui` / `docs` / `ci` title prefix, with anything else under
`Other`. No classification model is involved.

```bash
pnpm exec tsx scripts/changelog.ts --from v0.12.0 --version 0.13.0
```

The changelog is published with each release rather than committed as a
repository file, which keeps the promotion merge the only commit CI ever
produces on `main`.
