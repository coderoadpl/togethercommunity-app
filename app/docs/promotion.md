# Production promotion

Production is promoted through a pull request from `staging` to `main`.
`promote-*` branches are no longer used.

## Runbook

0. One-time owner prerequisite: require `staging-freeze` in the `staging`
   branch ruleset. Until `staging-freeze` is required in the live ruleset,
   setting `STAGING_FREEZE=true` does not block merges to `staging`. Once it is
   required, setting `STAGING_FREEZE=true` fails new and re-run
   `staging-freeze` checks (changing the variable does not re-run checks or
   invalidate already-green runs on open pull requests).

1. Freeze staging merges before starting the promotion:

   ```bash
   gh variable set STAGING_FREEZE --body true
   ```

2. Wait for in-flight merges to finish. Confirm the newest `ci.yml` and
   `staging-smoke.yml` push runs are green for the current `staging` head.

3. Open the promotion pull request from `staging` to `main`. Use a title in the
   form `promote: ...`, and include the merged pull requests since `main`, any
   migrations, and verification links in the body.

4. Let the AI promotion review and `promotion-guard` run on the promotion pull
   request.

5. The owner approves the pull request on GitHub. Merge it after that approval.

6. Wait for the latest attempt of `.github/workflows/ci.yml` for a `push` to
   `main` with `head_sha` equal to the full commit being released to finish with
   `success`. Check that exact commit, not the latest branch run. The release
   verifier refuses immediately when CI is missing or unfinished; it does not
   wait. For a missing or cancelled run, follow [the recovery below](#recovery-the-merge-commit-is-on-main-but-nothing-ran).
   For a rerun, both release checks read every earlier attempt of that exact
   CI run. Each must be completed with `cancelled`; an earlier failure, timeout,
   unknown result, unfinished attempt or unreadable history refuses the release.
   Rerunning failed CI to obtain success is not release evidence. Both checks
   use the repository's shared `jq` filter and require `jq` on `PATH`.
   The owner then dispatches `.github/workflows/release-production.yml` on `main`
   with `edge_mode=default` and approves its protected signing environment. The
   workflow publishes signed app and edge images and a signed release artifact;
   it does not deploy. The owner then updates the pinned release digest in their
   cluster deployment manifests. For Kubernetes deployments, a Vercel build of
   `main` is not production delivery evidence.
   Always start a new release run; never rerun an old release run, because it
   retains its original workflow and may bypass the current verification.
   See the [release contract](kubernetes.md#release-workflows).

7. Once `/api/health` reports the promoted commit, confirm a measuring
   `prod-smoke` job passes for it. With `PROD_SMOKE_DELIVERY=cluster`, ten-minute
   polling measures verified served commits until a current pass marker exists;
   a green skipped tick is not smoke evidence. Manual dispatch repeats a passed
   commit in the active delivery mode. Use `main`, the canonical tenant origin
   and the full 40-character commit:

   ```bash
   gh workflow run prod-smoke.yml --ref main -f expected_sha=<commit>
   ```

   A merge alone does not dispatch the signed release or update the cluster
   manifest digest. Release publication and rollback approval do not start smoke.
   See [trigger semantics and limits](observability.md#post-deploy-remote-smoke).
   If the merge has no CI push run, follow
   [the recovery below](#recovery-the-merge-commit-is-on-main-but-nothing-ran).
   Then clear the freeze:

   ```bash
   gh variable set STAGING_FREEZE --body false
   ```

   Clearing `STAGING_FREEZE` does not re-run existing pull request checks by
   itself. Find pull request run IDs and re-run `staging-freeze` on open pull
   requests, or push to those branches so the pull request workflow runs again:

   ```bash
   gh run list --workflow staging-freeze.yml --event pull_request
   gh run rerun <run-id>
   ```

   `repository_dispatch` always runs against the default branch (`main`), so it
   cannot refresh a failing check on an open pull request targeting `staging`.
   `repository_dispatch` is not useful for re-running this check on open
   staging pull requests. `workflow_dispatch` and `repository_dispatch` also
   require the workflow file to already exist on the default branch before they
   can be triggered through the API or CLI. During the first promotion cycle,
   before this workflow file has been promoted to `main`, the only ways to
   refresh the check on open pull requests are `gh run rerun` or pushing a new
   commit to the pull request branch.

## Recovery: the merge commit is on `main` but nothing ran

GitHub can create the merge commit and still deliver no push event, for example
when the merge request itself answers with a server error. The `ci` push run is
then missing. `main-watchdog` reports `main-delivery` failing on its ci run part
from 10 minutes after the commit, and on its deployment part from 30 minutes if
production health reports another commit. It does not check Vercel build status
or dispatch a release. The two parts form one delivery incident: one FAILED SMS,
and nothing more while the owner fixes one part after the other; see
[Main watchdog](observability.md#main-watchdog).

1. Confirm on the commit page
   (`https://github.com/<owner>/<repo>/commit/<commit>`) that the merge commit
   has no `ci` push run, or from the command line:

   ```bash
   gh run list --workflow ci.yml --commit <commit> --event push
   ```

   An empty list confirms the missing CI event, not the production runtime state.

2. If the run is missing, a new reviewed promotion must create a new push to
   `main`. `ci.yml` has no manual trigger. Wait for the latest main-push CI
   attempt for that new full SHA to complete successfully, then release that
   new SHA through step 6 of the [runbook](#runbook). The missing run cannot be
   bypassed with a watchdog acknowledgement or a manual release dispatch.

   If an existing run was cancelled, inspect its cancellation first. CI uses
   `cancel-in-progress`, so a newer push to `main` can cancel an older commit's
   run. Only rerun CI when its SHA is still the current head of `main`, and
   wait for the newest attempt to finish with `success` before starting a new
   release run. If a newer push exists, wait for that newer commit's CI and
   release the newer commit instead: release dispatch uses the head of `main`.
   Rerunning an older commit's CI can cancel the newer commit's CI because
   both use the same concurrency group. Never rerun an unexplained failure
   merely to turn it green: investigate and fix the cause through a reviewed
   change instead.

3. The owner publishes the signed release only after that exact commit passes
   verification, then updates the deployed cluster manifest digest. Do not
   recover a Kubernetes production deployment through the Vercel dashboard.
   `rollback-production.yml` only verifies a signed rollback candidate; an
   actual manifest digest update remains an owner action outside this repository.

4. Once production serves the released commit, smoke it explicitly with its
   full 40-character SHA:

   ```bash
   gh workflow run prod-smoke.yml --ref main -f expected_sha=<released-commit>
   ```

A watchdog acknowledgement affects only watchdog reporting; it does not supply
CI evidence or allow signing. A missing CI run also means its release tag was
not produced. The next reviewed push to `main` has its own commit and release
number; it does not retroactively create CI evidence or a tag for the old SHA.

## Promotion Guard

The `promotion-guard` workflow rejects production promotion pull requests unless
the head branch is `staging`, the head SHA still matches `origin/staging`, and
`STAGING_FREEZE=true`. For `ci.yml` and `staging-smoke.yml`, only runs started
by a `push` to `staging` count for that exact SHA, and the newest such run of
each workflow must complete successfully. If runs tie at the newest creation
time, all of them must complete successfully. Runs started by hand, by a
schedule, or by a pull request never count.

A scheduled or manual `staging-smoke` run waits behind a smoke run in progress
without cancelling it. If a push run is still pending while its predecessor
stops, queuing a scheduled or manual run cancels the pending push run. The
promotion guard rejects the cancelled run, so re-run the push run. A push to
`staging` or a re-run of a push run cancels the smoke in progress. A push run is
re-run only when it was cancelled (for example by a scheduled or manual run
queued behind it) or after the identified cause of its failure has been fixed
(for example an operator has since
rolled the image out to staging). An unexplained failure is a P1
defect to fix, not to re-run. Re-run the newest push run for that commit with
`gh run rerun <run-id>`. A re-run keeps its run ID and creation time, so
re-running an older push run for the same commit never changes the verdict. If
several push runs tie at the newest creation time, the same rule applies to each
one that is not green, one at a time, before re-running the guard. Once the
newest push runs are green, re-run a failed `promotion-guard` with
`gh run rerun <guard-run-id>`, or mark a draft promotion ready instead. A smoke
re-run does not start the guard.

The guard runs when a promotion pull request is opened, reopened or receives a
new head, and again when it leaves draft. A promotion kept as a draft while
`staging` still moves is therefore judged once more at the moment it is marked
ready: freeze `staging` first, then mark the pull request ready, and the guard
re-evaluates without a manual re-run.

When the source, tip and freeze checks pass, the guard re-reads the runs every
30 seconds while waiting: up to 40 minutes if any of the newest push runs of a
required workflow is not completed, and up to 3 minutes if no push run exists
yet. The guard does not wait when every required workflow has a push run and
all of the newest push runs have completed, even if one failed. After the wait
it re-reads the staging tip and evaluates as before; the comment and the failure
message say how long it waited and what was still unfinished. A failed read of
the runs during the wait is logged and the next poll goes ahead while the bound
has not passed; when the last read before the bound fails, the guard fails with
a reason naming the API error and still updates its comment. A failed first
read, before any wait, fails the guard as before. The guard fails without judging
promotion evidence from an incomplete list when the API reports more push runs
for the commit than the one page it reads. The job's 50-minute timeout covers
the bound.

The guard comment inventories the merged pull requests between `main` and the
promotion head, added migrations under `app/drizzle`, changed top-level areas,
and links to the staging runs it evaluated.

`promote-*` branches are retired. Promotion pull requests come from `staging`
itself so the production candidate is the same commit that passed staging.

The owner keeps `promotion-guard`, `ai-review`, and `dispatch-ci` required in
the `main` branch ruleset (verify live ruleset state under go-live item 16).

## Required checks

In the target ruleset state described under
[Transition from per-job checks](#transition-from-per-job-checks),
the `staging` and `main` rulesets require one CI check, `dispatch-ci`, plus
their separate workflow checks (`staging-freeze` and `ai-review` on `staging`;
`promotion-guard` and `ai-review` on `main`). What CI runs and what blocks a
merge is decided in the repository by `app/ci/dispatch-ci.manifest.json`, so
adding, removing or relaxing a CI job never needs a ruleset edit.

### Manifest, plan and gate

The manifest is the single source of truth. It names the gate check, lists
every job of `.github/workflows/ci.yml` except the plan job and the gate, marks
each job `required` or `advisory`, carries an optional `runOn` filter by event
(`pull_request`, `push`) and target branch (`staging`, `main`) that defaults to
always, and holds the e2e suites as matrix entries (`suite` plus a `browser`
flag that installs Chrome for that leg). `afterGate` lists jobs that run only
after the gate succeeded (`release-tag`), `separateRequiredChecks` lists the
checks that stay outside the gate per branch with a reason each, and
`deletionProtectedBranches` lists the branches the drift check watches for
deletion protection. `postDeploy` is an empty slot per environment (`staging`,
`production`) reserved for jobs that will run after a deploy; nothing runs it
yet and validation keeps it empty.

`app/scripts/dispatch-ci.ts` runs with plain Node 24, without `pnpm install`,
and has two subcommands:

1. `plan` (the first job, `plan`) reads the manifest and the event, and writes
   the plan as JSON, one `run-<job>` flag per job and `matrix-<job>` for a
   matrix job. An event other than `pull_request` or `push`, or a branch other
   than `staging` or `main`, fails the plan, and with it the gate.
2. Every planned job has `needs: [plan]` and runs only when its flag is
   `true`. The e2e job takes its matrix from the plan and keeps reporting
   `e2e (<suite>)`.
3. `gate` (the last job, `dispatch-ci`, `if: always()`) matches every result
   in `needs` against the plan. It is red when the plan job did not succeed or
   its output is missing or unreadable, when any job was cancelled, when a
   required job failed, when a job planned to run and required was skipped,
   when a job the plan skipped ran anyway, or when `needs` and the plan do not
   list the same jobs. A failing advisory job never turns the gate red, and
   its own job page shows its failure.

The first line of the gate's log and of its step summary names what blocked,
for example
`dispatch-ci: RED — failed: check (step "pnpm run depcruise"), e2e (coupon) (step "Run E2E suite"); cancelled: none; skipped but required: none`.
Failures and cancellations are listed apart, so a red job is never read as a
cancellation. The step names and matrix legs come from a best-effort read of
the run's jobs API with `actions: read`; when that read fails the verdict
stands and the gate says the step names are unavailable. Steps listed in the
manifest's `advisorySteps` (optional steps with `continue-on-error: true`)
are never named as the failed step.

To avoid anonymous Amazon ECR Public pull limits on shared runners, CI can
sign in through GitHub OIDC before starting service containers. Set the
`ECR_PUBLIC_ROLE_ARN` repository secret to the role's ARN. A role ARN is an
identifier, not a credential; it is stored as a secret only so that the AWS
account number is masked in the public run logs; the `registry-login` action
registers the account number itself as a masked value as well. Only `check`, `smoke`, `e2e`,
and `telemetry-mongodb` have `id-token: write` in `ci.yml`. Any step of those
jobs, including code from a pull request branch of this repository, can
request that identity and so use the role's one ability: signed-in pulls of
public images, which AWS bills to the role's account above its free allowance.
Removing the secret turns the sign-in step off; the role stays usable by this
repository's workflow runs until it is deleted in AWS. The AWS role must
trust only this repository and grant only the actions needed to request a
registry sign-in ticket: `ecr-public:GetAuthorizationToken` and
`sts:GetServiceBearerToken`. The sign-in calls AWS in `us-east-1` because the
public registry issues sign-in tickets only there; the role and the identity
provider are account-wide IAM entries, so nothing regional is created. The short-lived role credentials are passed to
the sign-in step alone and never exported to the job environment, so the
steps that follow see no `AWS_*` variable; they only find the registry ticket
in the Docker client configuration. Pull requests from forks and unconfigured
repositories pull anonymously. A failed sign-in never fails the job; CI
continues with anonymous pulls.

The jobs that need a database (`check`, `smoke`, `e2e`, `telemetry-mongodb`)
declare no `services:`; they start Postgres or MongoDB with the composite action
`.github/actions/service-container`, which starts the image on the same
`localhost` port and waits for its health check. Service image keys
(`service-image-v3-…`) include runner OS and architecture, the Docker storage
driver and the pinned reference. Job image keys (`job-images-v2-…`) include
runner OS and architecture, the same driver, the job name and a hash of its
ordered image list from `app/ci/job-images.json`. The driver lookup has a
20-second deadline and leaves the driver empty on failure. To retire an entry,
raise the affected generation in both its restore and save keys in
`.github/actions/service-container/action.yml`. Each family has its own generation.
A successful save writes to the run's own cache scope; a pull request looks in
its scope before its base branch's.

Both paths reuse accepted IDs already in Docker. Otherwise, they read and load
only regular-file archives from exact cache hits, with a real index directory
for each job image. The archive must have valid member paths, one manifest
describing one untagged image, and no image names in its optional OCI index.
The script compares named references and IDs from
Docker's stdout before and after an attempted load. A failed or malformed
listing, failed load or new or moved name makes the entry unusable. The script
tries to remove new names and restore moved tags. Both paths save by verified
ID on a miss and check the resulting archives before upload. Each tar read and
Docker image inspection, listing, removal or re-tag command has a 30-second
limit; `docker load` and `docker save` each have a 60-second limit. Job image
planning is limited to 20 seconds; the job image load command budgets 110
seconds inside its two-minute limit and skips loads, pulls or saves that cannot
fit. The service path budgets 110 seconds for cache work before falling back to
a pinned pull; saving after health is outside that budget.
Cache restore and save failures are non-fatal, but a restore that stalls despite
the downloader's socket timeout and retries still fails the job at the calling
step's six-minute limit.

The service path accepts the pinned digest as well as the IDs listed for the
reference and runner architecture in `app/ci/service-images.json`. An unusable
entry warns and falls back to a pinned pull. The script logs the reported ID and
runs the pinned reference if verification fails. On a miss it saves the verified
ID to an empty directory only after the container is healthy. Service pulls use
the error patterns and bounded backoff of `app/scripts/docker-pull.ts` (six
attempts, about a minute of waiting). Tests compare these rules in both scripts.
The step is named `<serviceContainerStepPrefix>: <service>` (manifest
field, `Start service container`). Docker and tar output, when logged, is wrapped
with workflow command processing disabled. Fatal pull and run errors print the
full command output before the failure annotation. Only a pull that still fails
after the last retry on registry throttling or a network error is annotated as
CI infrastructure, not a test failure. A non-transient pull error (for example a
mistyped digest), a failed `docker run`, and a container that is unhealthy,
exited or never became healthy get a neutral `Service container` annotation
that names the cause and asks to check the image reference, the container
environment and the health command if the pull request changed them. The gate
shows any failure of that step as
`failed: check (service container: step "Start service container: postgres")`;
the verdict stays red.

The job image path accepts only the platform manifest and image config IDs
listed for the reference and runner architecture in `app/ci/service-images.json`,
not the reference digest itself. It tries at most two pulls per image and
uploads on a miss only if the directory reset and every checked save succeeded.
Job image preparation is best-effort: the Caddyfile test runs a verified local
image when present and otherwise pulls the pinned reference with its own
retries. To change the Caddy pin, update
`app/docker-compose.yml`. Add the new reference and both IDs for each
architecture to `app/ci/service-images.json`, then replace the reference in
`app/ci/job-images.json`.

The `check` job runs each sub-gate of `pnpm run check` as its own step named
after the command, so the gate can name the failing one. `pnpm run check`
stays the documented local static gate;
`app/config-regression/dispatch-ci-workflow.test.ts` keeps the workflow steps
equal to the script's chain, in order.

### Changing what CI runs

- Add a job: add it to `ci.yml` with `needs: [plan]` and
  `if: needs.plan.outputs.run-<job> == 'true'`, add `run-<job>` to the plan
  job's outputs, add the job to the gate's `needs`, and add it to the manifest
  `jobs`. The binding test fails until the four agree. No ruleset change.
- Make a job advisory: set `mode` to `advisory` in the manifest and
  `continue-on-error: true` on the job; the binding test keeps the two equal.
  Its failure never turns the gate red, and its own job page shows it.
- Run a job only for some events or branches: set `runOn` in the manifest.
- Add an e2e suite: add a matrix entry with its `browser` flag; the job name
  pattern `e2e (${{ matrix.suite }})` keeps the check name stable.

The plan runs in the pull request's merge context, like every other job, so a
pull request can change its own plan exactly as it can change any job today.
Nothing runs pull request code with base-branch privileges.

### Separate required checks

`ai-review` (both branches), `staging-freeze` (`staging`) and
`promotion-guard` (`main`) stay separate required checks because they run in
their own workflows on events that do not start a CI run, or are re-run on
their own; the manifest records the reason for each. The expected required
checks of a branch are the gate plus that branch's separate checks, pinned in
`app/config-regression/rulesets-required-checks.snapshot.json`, so the snapshot
test forces a reviewed change whenever the list moves.

`ungatedChecks` lists, per branch with a reason each, the checks that another
workflow reports on every pull request push but that neither the gate nor the
ruleset should cover; both lists start empty. A config-regression test fails
when any workflow file reports such a check that is not a job of the manifest,
not a separate required check and not listed in `ungatedChecks`, so a new
blocking job outside `ci.yml` cannot go unnoticed.

### Drift check

`app/scripts/rulesets-required-checks.ts` derives the produced checks, the
names a workflow reports on every push to a pull request for a branch, from
the workflow files. It resolves the plan-driven jobs and the e2e matrix through
the manifest. A workflow is left out when it cannot report on every push to a
pull request: no `pull_request` trigger for that branch, a `paths` or
`paths-ignore` filter, a `types` list without `synchronize`, or
`pull_request_target`. A job-level `continue-on-error: true` also leaves that
job out. `chromatic.yml` and `oss-hygiene.yml` are explicit exceptions in
`IGNORED_WORKFLOW_FILES`: the former depends on an optional project token, while
the latter reports PR checks through `pull_request_target` and uses informational
names for push checks.
A matrix or a job `name:` expression the derivation cannot resolve is a hard
error rather than a guess. A test asserts that each expected required check is
produced by exactly one job for its branch, and that only one job in
`.github/workflows` reports the gate name.

`pnpm run rulesets-drift` compares the expected and produced checks with the
live rulesets in four lists per branch:

- expected but not required: add these to the ruleset;
- required, not expected, and produced only by jobs of the manifest (legacy):
  a per-job check that now reports through the gate; remove it from the
  ruleset, but while the gate itself is still missing from that ruleset the
  report says to keep it until the gate is required there;
- required, not expected, and produced by another workflow file (ungated):
  neither the gate nor the manifest covers it; add it to
  `separateRequiredChecks` or remove it from the ruleset;
- required and produced by nothing (unknown): it blocks every pull request
  forever; remove it now.

It also checks deletion protection for every branch in
`deletionProtectedBranches`: the live branch rules must contain a `deletion`
rule from a ruleset other than the one that requires status checks, so the
branch stays undeletable while the gate ruleset is disabled. The owner creates
that as a separate ruleset with only "Restrict deletions" turned on; while
deletion is restricted only inside the gate ruleset the report lists it under
"Branch deletion protection".

Three surfaces run that comparison:

- `.github/workflows/ci.yml` runs it inside `check` on every pull request whose
  diff touches `.github/workflows/**`, `app/ci/dispatch-ci.manifest.json`,
  `app/scripts/dispatch-ci.ts`, `app/scripts/rulesets-required-checks.ts` or
  `app/scripts/rulesets-drift.ts`.
  It warns on expected, legacy, ungated and deletion-protection findings, and
  fails only on unknown checks.
- `.github/workflows/rulesets-drift.yml` runs it daily at 05:43 UTC and on
  demand, with `contents: read` + `issues: write`. It fails on any finding,
  opens one issue titled `Ruleset drift`, labelled `ruleset-drift`, updates its
  body while the drift lasts, closes it once the rulesets match, and closes any
  older duplicate carrying the same label. Do not edit that issue by hand; it is
  overwritten.
- `pnpm run rulesets-drift` locally, with `GITHUB_TOKEN` and `GITHUB_REPOSITORY`
  (or `REPO`) in the environment. It defaults to scheduled mode; pass
  `-- --mode=pull-request` to check the pull-request policy.

### Transition from per-job checks

`ci.yml` still reports every per-job check under its old name (`check`,
`visual`, `smoke`, `e2e (<suite>)`), because live rulesets may still require
them until the owner completes the swap to `dispatch-ci`. Until then,
`rulesets-drift.yml` lists `dispatch-ci` as expected and the per-job names as
legacy to keep until `dispatch-ci` is required on that branch, and keeps the
`Ruleset drift` issue open. Swap order: wait until `dispatch-ci` has reported
on a run of each branch, add it to both rulesets, then remove the legacy names,
and add the separate deletion-protection ruleset. Live GitHub ruleset state is
verified by the owner under go-live item 16 and checked daily by
`rulesets-drift.yml`; repository files alone do not establish whether the swap
is complete.

Rollout order matters in both directions. Add a check to a ruleset only after
a run of the branch has already reported it, otherwise every open pull request
waits on a check that never arrives. When removing a check, drop it from the
ruleset first and delete the job afterwards; if a pull request deletes or
renames a still-required check, the pull-request drift gate fails because the
live ruleset would otherwise block every pull request.
