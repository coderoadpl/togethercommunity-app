# Release checks

Public release checks describe contribution acceptance, not deployment authority.
Operators select release approvals, backups, rollout and recovery in their deployment configuration.
The release guard uses exact source-head CI evidence; a deployment-specific smoke
requirement must be rebound to your own release gate before that smoke job is removed
or renamed. A green public CI gate is not proof of deployment acceptance.

## Required checks

The `staging` and `main` rulesets should require one CI check, `dispatch-ci`, plus
their separate workflow checks. What CI runs and what blocks a merge is decided
in the repository by `app/ci/dispatch-ci.manifest.json`, so adding, removing or
relaxing a CI job never needs a ruleset edit.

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
job out. `chromatic.yml` is an explicit exception in `IGNORED_WORKFLOW_FILES`.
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

Add a required check only after it has reported on a run of each target branch.
Require the aggregate gate before dropping its legacy per-job requirements.
When removing or renaming a check, drop its ruleset requirement before deleting
the job, or pull requests can wait forever on a check that cannot arrive.
Keep branch deletion protection in a separate ruleset. Verify configured rules
instead of treating repository documentation as a live-state attestation.
