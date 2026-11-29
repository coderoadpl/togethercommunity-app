# CI-security audit

## Purpose

Assess Together's CI/CD trust boundaries, effective privileges, required-check
behavior, and artifact evidence without treating advisory scanners as gates.

## Run contract

- **Cadence:** monthly, after any workflow or repository-ruleset change, and
  before a release. The advisory Scorecard and CodeQL collections run weekly;
  CodeQL also runs on pull requests to `staging` and `main`.
- **Owner:** the repository owner is accountable; a maintainer with GitHub
  ruleset and Actions visibility performs the external-state review.
- **Output format:** a Markdown audit record using the fields required by the
  [roster doctrine](README.md), plus a control/evidence/status table. Attach the
  Scorecard SARIF artifact or workflow-run URL, CodeQL alerts or workflow-run
  URL, and separate repository findings from GitHub-configuration findings.
- **Standard anchor:**
  [OpenSSF Scorecard 5.5.0](https://github.com/ossf/scorecard/releases/tag/v5.5.0)
  supplies check names and supply-chain risk vocabulary.
  [SLSA v1.2](https://slsa.dev/spec/v1.2/) supplies Build-track vocabulary.
  Together currently makes no SLSA level claim; without assessed provenance,
  the audit records Build L0 as the baseline rather than implying L1.

## Tool-performed checks

| Check | Evidence and limit |
| --- | --- |
| Weekly/manual advisory Scorecard workflow | Retains the SARIF artifact for 30 days and attempts an advisory Security-tab upload. The upload is unavailable for private repositories without GitHub Advanced Security. It publishes no public result and blocks no pull request. A score is evidence, not a verdict. |
| Pull-request/weekly advisory CodeQL workflow | Analyzes JavaScript and TypeScript and uploads SARIF to the Security tab. CodeQL for a private repository requires GitHub Advanced Security; without it, record the unavailable upload or run rather than claiming scanner evidence. The status is not required, and findings require reachability and severity triage. |
| GitHub Actions workflow files | Reviewable evidence for declared triggers, permissions, action pins, checkout credential persistence, advisory steps, and repository guards. The ruleset drift monitor compares live required-check contexts with the contexts declared in `app/ci/dispatch-ci.manifest.json` and produced by the workflows, but files cannot prove other live ruleset settings or secret configuration. |
| `pnpm audit --prod --audit-level=moderate` | Production-tree advisory check. It is a conditional gate in `check` (pull requests changing `app/package.json`, `app/pnpm-lock.yaml`, `app/pnpm-workspace.yaml`, or `app/.pnpmfile.cjs`, pull requests targeting `main`, pushes to `main`) and an advisory `dependency-audit` job (`continue-on-error`) on every run; accepted findings remain governed by the [security posture](../security.md). |
| `pnpm run lock-lint` and `pnpm run license-lint` | Check lockfile and license policy encoded in the repository. They do not assess workflow trust boundaries. |

## Pinned action releases

Every workflow pins immutable commits. At this roster revision, those commits
map to these release tags:

- [`actions/checkout` v4.3.0](https://github.com/actions/checkout/releases/tag/v4.3.0) — `08eba0b27e820071cde6df949e0beb9ba4906955`
- [`ossf/scorecard-action` v2.4.4](https://github.com/ossf/scorecard-action/releases/tag/v2.4.4) — `2d1146689b8cda280b9bc96326124645441f03bc`
- [`actions/upload-artifact` v4.6.2](https://github.com/actions/upload-artifact/releases/tag/v4.6.2) — `ea165f8d65b6e75b540449e92b4886f43607fa02`
- [`github/codeql-action` v3.37.4](https://github.com/github/codeql-action/releases/tag/v3.37.4) — `a2983b8bed1923f44751c5c43237f479442827b3`, providing `upload-sarif` in `scorecard.yml`
- [`github/codeql-action` v4.37.4](https://github.com/github/codeql-action/releases/tag/v4.37.4) — `f205ea1c3313d32999d8d6a48b4f6530d4437b38`, providing `init` and `analyze` in `codeql.yml`. The v4 scanning workflow deliberately leaves the existing Scorecard upload on v3 pending its separate migration.
- [`pnpm/action-setup` v6.0.9](https://github.com/pnpm/action-setup/releases/tag/v6.0.9) — `0ebf47130e4866e96fce0953f49152a61190b271`
- [`actions/setup-node` v4.4.0](https://github.com/actions/setup-node/releases/tag/v4.4.0) — `49933ea5288caeca8642d1e84afbd3f7d6820020`
- [`browser-actions/setup-chrome` v2.1.2](https://github.com/browser-actions/setup-chrome/releases/tag/v2.1.2) — `2e1d749697dd1612b833dba4a722266286fbefcd`
- [`contributor-assistant/github-action` v2.6.1](https://github.com/contributor-assistant/github-action/releases/tag/v2.6.1) — `ca4a40a7d1004f18d9960b404b97e5f30a505a08`
- [`actions/github-script` v8.0.0](https://github.com/actions/github-script/releases/tag/v8.0.0) — `ed597411d8f924073f98dfc5c65a23a2325f34cd`
- [`aws-actions/configure-aws-credentials` v6.3.0](https://github.com/aws-actions/configure-aws-credentials/releases/tag/v6.3.0) — `e1253824e5c10ff9df46874f81ed3ec929e19cfd`

## Manual checks

1. Inspect the live default-branch ruleset, required checks, review requirements,
   bypass actors, Actions policy, and default workflow-token permissions.
2. Compare each workflow's effective permissions and secret access with its
   purpose. Verify each action SHA resolves to the release recorded above and
   update the mapping with every pin change. Review third-party action ownership
   and the meaning of every `continue-on-error` or advisory path.
3. Confirm CodeQL remains advisory rather than required.
4. Confirm forks and untrusted pull requests cannot reach privileged events,
   write tokens, deployment credentials, or repository-owner-only secrets.
5. Triage Scorecard 5.5.0 and CodeQL findings against Together's actual threat
   model and the existing [security posture](../security.md). Do not replace
   manual review with an aggregate score or unexamined scanner severity.
6. Inventory produced artifacts and provenance. If no distributable artifact
   has SLSA v1.2 Build provenance, retain the L0 baseline and file the gap rather
   than assigning a higher level.
7. Record settings that could not be observed as blind spots. The repository
   workflow alone cannot establish branch-protection or secret posture.
8. Build a per-workflow inventory, following reusable workflows and composite
   actions where they cross a trust boundary. Record each trigger and ref/event
   guard, effective top-level and job permissions, fork/untrusted checkout path,
   checkout credential persistence, and every secret consumer. Identify whether
   untrusted code can run before a privileged action or consume its artifacts.
   Jobs that sign in to the public image registry keep the registry ticket in
   the Docker client configuration for the rest of the job, where later steps
   in the same job, including code from a pull request branch of this repository,
   can use it. With the role limited as `promotion.md` requires, the ticket
   only allows pulls of public images. Separately, `id-token: write` applies to
   the whole job: any of its steps can request the repository's identity token,
   before the sign-in step and whether or not that step runs.
9. Inspect every `run` step for user-controlled shell interpolation, including
   pull-request titles/bodies, issue text, branch names, and workflow inputs.
   Trace values through environment variables and quoting to the actual shell
   consumer; a declared read-only token alone does not make injection safe.
10. Read the latest available Scorecard and CodeQL artifacts before judging
    their results. Record run, date, commit, and coverage; if artifacts expired
    or access is unavailable, record unverified evidence rather than a pass.
11. Inspect observable AI-review credential metadata and rotation evidence
    against the subscription-only boundary in the [AI-review guide](../ai-review.md).
    Check actual scope, consumers, and blast radius without reading or recording
    secret values. Record unavailable scope or rotation evidence as unverified.
12. Compare actual advisory/blocking behavior and live required checks with the
    dated dependency-audit policy in [agent instructions](../../CLAUDE.md) and
    the [security posture](../security.md). Record implementation drift without
    changing that policy, immutable pins, job-specific write grants, rulesets,
    or the advisory scanner status.

## Finding criteria

- A demonstrated path from fork or other untrusted input/code/artifacts to
  secrets, write tokens, deployments, or privileged shell execution beyond the
  documented trust boundary; cite the trigger, checkout, and consumer steps.
- Missing or excessive effective permissions, unjustified secret consumers,
  mutable action references, or credential scope inconsistent with the
  documented job purpose and subscription boundary.
- Observable required-check or advisory/blocking behavior that contradicts the
  dated policy or documented ruleset. An inaccessible setting is unverified,
  not evidence of misconfiguration.
- A triaged Scorecard/CodeQL result with affected workflow or artifact evidence,
  or a provenance gap supported by the artifact inventory. An aggregate score
  or a scanner label alone is not a finding or a SLSA-level assessment.

## Known blind spots

- Repository files cannot prove live rulesets, secret scope, rotation history,
  runner isolation, or scanner execution; visibility and artifact retention
  constrain the result even when the source review passes.
- Immutable action pins do not establish the safety of an action's transitive
  dependencies or every external service it invokes.
- This audit reviews CI/CD, not product security as a whole. Advisory scanner
  coverage and Build L0 evidence do not establish conformance or higher SLSA
  levels.
