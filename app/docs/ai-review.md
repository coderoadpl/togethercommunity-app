# AI review gate

The `ai-review` workflow is a fail-closed doctrine and code-review check for pull requests targeting `staging`, `staging-next`, or `main`. It reviews the pinned pull-request diff from inert snapshots; it never checks out or executes files from the pull-request head.

For `staging` and `staging-next`, the review checks tenant isolation and authorization, layer boundaries, English/Polish i18n parity, public-repository and tenant-neutrality rules, secrets and deployment separation, additive migration safety, WHY-only comments, meaningful tests, and truthful documentation. For `main`, it applies the same rules to the cumulative `staging` promotion and also reports blast radius, hard-to-reverse changes, coverage, rollback, and confidence. A main review with low confidence cannot pass.

## Blocking behavior

Only the first valid `PASS` makes the check green. A model `FAIL`, invalid or empty structured output, authentication rejection, usage limit, unavailable model, timeout, provider failure, missing credentials, draft PR, stale target, cancellation, or preparation failure leaves the check red. A valid `FAIL` ends the run; later models and tokens are infrastructure fallbacks, not second opinions.

The primary model depends on the PR base. Both `staging` and `staging-next` use `AI_REVIEW_MODEL`, while `main` uses `AI_REVIEW_MODEL_MAIN`; all use `AI_REVIEW_MODEL_FALLBACK`. A `staging-next` pull request uses the `staging` review mode and `PROMPT-staging.md`, but fetching, SHA pinning, and revalidation retain its actual `staging-next` base. Main promotions still require the same-repository `staging` source branch. Attempts run in this order:

1. Slot 1 primary (`try1p`, `try1pr`).
2. Slot 2 primary (`try2p`, `try2pr`).
3. Slot 3 primary (`try3p`, `try3pr`).
4. Slot 4 primary (`try4p`, `try4pr`).
5. Slot 5 primary (`try5p`, `try5pr`).
6. Slot 6 primary (`try6p`, `try6pr`).
7. Slot 7 primary (`try7p`, `try7pr`).
8. Slot 1 fallback (`try1f`, `try1fr`).
9. Slot 2 fallback (`try2f`, `try2fr`).
10. Slot 3 fallback (`try3f`, `try3fr`).
11. Slot 4 fallback (`try4f`, `try4fr`).
12. Slot 5 fallback (`try5f`, `try5fr`).
13. Slot 6 fallback (`try6f`, `try6fr`).
14. Slot 7 fallback (`try7f`, `try7fr`).

Each attempt first uses the action’s structured output. When that output is empty, it reads the structured-output object only if the terminal event in that attempt’s execution log is a result with no error flag or error subtype. The recovered object goes through the same verdict validation and is passed to the review comment. A recovered PASS still requires a successful action; a genuine FAIL remains blocking even if the action failed. Missing, malformed, or error-only logs cannot create a verdict.

Each model/slot pair receives one immediate retry only when the execution log proves the model was never called. Missing slots are skipped. Every attempt requires all earlier attempts to have produced neither `PASS` nor `FAIL`. Primary-model capacity is per account, so usage-limit and model-unavailable errors advance through all available primary token slots before any fallback-model attempt.

The post and gate steps receive the attempt ids in this execution order as `AI_REVIEW_ATTEMPTS` and read each attempt's outcome from it. A missing or malformed list produces no verdict, so the check stays red.

The single `ai-review` job's `github.token` holds `contents: read` and `pull-requests: write` (used read-only during preparation and to post the deterministic sticky comment) and is never passed to model steps. The model receives one OAuth credential at a time, no GitHub token, no shell, no network tools, no write tools, no plugins, and no repository or user configuration. Its reads are confined to the prepared runner-temporary input directory.

## Failure Reasons

| Reason | Meaning | Operator action |
| --- | --- | --- |
| `base_moved` | The pinned pull-request metadata no longer matches the fetched base or head ref. | Update the pull request branch with `gh pr update-branch`; the `pull_request` `synchronize` event starts a new review. |
| `turn_limit` | The reviewer exceeded `AI_REVIEW_MAX_TURNS` before producing an accepted verdict. | Raise `AI_REVIEW_MAX_TURNS` or split the pull request. |
| `auth_rejected` | The OAuth token was rejected by the provider. | Rotate or replace the affected token slot. |
| `usage_limit` | The provider reported a quota, rate-limit, or credit-capacity failure. | Wait for capacity or use another available slot. |
| `model_unavailable` | The configured model was unavailable or inaccessible. | Correct the model variable or provider access. |
| `timeout` | The action or provider hit a time limit. | Re-run after checking capacity, or reduce the pull-request scope. |
| `cold_start` | The action failed before calling the model. | The workflow retries that model/slot pair once automatically. |
| `empty_output` / `invalid_output` / `action_failure` | The action returned no accepted structured verdict. | Inspect the attempt diagnostics in the workflow log. |

## Owner setup

Land the workflow, scripts, prompts, tests, and this document on `staging`, then promote them to `main` under the existing controls before making `ai-review` required. The introducing pull request is expected to be red because its trusted base does not contain the gate yet. The same trusted-base constraint applies when adding support for a new PR base such as `staging-next`: the workflow validates the target, but preparation still runs the script from the pinned base SHA. A base script that does not yet accept the new branch fails closed; neither a head-side script nor a diagnostic dispatch can substitute for a normal green PR review.

In repository **Settings → Secrets and variables → Actions → Variables**, preserve these values:

- `AI_REVIEW_MODEL=claude-opus-5`
- `AI_REVIEW_MAX_TURNS=120`
- `AI_REVIEW_TIMEOUT_MINUTES=90`

Add:

- `AI_REVIEW_MODEL_MAIN=claude-fable-5-1`
- `AI_REVIEW_MODEL_FALLBACK=claude-opus-5`

The organization secret `CLAUDE_CODE_OAUTH_TOKEN_1` is already granted to this repository. Slots `_2` to `_7` are optional organization secrets granted to this repository; an empty or absent secret means the slot is skipped. To fill one later, open **coderoadpl → Settings → Secrets and variables → Actions**, create the organization secret, choose **Selected repositories**, and add `togethercommunity-app` without changing sibling grants. Use Claude Code OAuth credentials only and rotate slots independently. Slots above `_3` run only when the trusted base branch's gate and post scripts read `AI_REVIEW_ATTEMPTS`; until then the ladder stays on slots `_1` to `_3`, whose outcomes older base scripts understand, so new secrets are safe to create right away.

`.github/workflows/ai-review.yml` is rendered by `app/scripts/generate-ai-review-workflow.ts` and is never edited by hand; a config-regression test fails `check` when the committed file differs from the generator output. To add an eighth slot, raise `AI_REVIEW_SLOT_COUNT` in that script, run `pnpm exec tsx scripts/generate-ai-review-workflow.ts` from `app/`, commit the script and the regenerated workflow together, and create the matching `CLAUDE_CODE_OAUTH_TOKEN_8` organization secret as above. Each attempt step receives only its own slot's secret, so a new slot adds four attempt steps and one preflight entry.

After recording both a normal green `PASS` and a normal red `FAIL`, configure branch rulesets:

- `staging-gates`: Active, target `refs/heads/staging`, empty bypass list, pull request required with 0 approvals, resolved conversations, merge commits only, no force pushes or deletions, and required checks with branches up to date.
- `main-protection`: Active, target `refs/heads/main`, empty bypass list, the same history and up-to-date protections, 1 code-owner approval, stale approvals dismissed, resolved conversations, and `require_last_push_approval=true` (live value read on 2026-11-12).

A read-only GitHub API reading on 2026-11-12 showed that `staging-gates` (20889930) and `main-protection` (20889929) are active and require `ai-review`. The reading did not include the rulesets' bypass lists, so the empty bypass lists above are not confirmed. The configuration above remains the requirement. Two live gaps remain open: `main-protection` has `strict_required_status_checks_policy=false`, and `staging-gates` has `required_review_thread_resolution=false`. Until the owner corrects them, `main` does not require branches to be up to date before merging and `staging` does not require resolved conversations. The reading is not owner evidence: no enforced review or promotion wall is claimed, and the owner-approval wall stays procedural, until the owner records the live rules under [go-live item 16](go-live-checklist.md#16-production-branch-and-approval-wall).

Add the exact GitHub Actions check `ai-review` to both rulesets. It stays a separate required check next to the CI gate `dispatch-ci`, which covers every CI job; `staging` also requires `staging-freeze` and `main` requires `promotion-guard`. The full list and the transition from the per-job checks are in [promotion: required checks](promotion.md#required-checks). Verify the exact emitted names in the Checks UI before saving. Keep `.github/CODEOWNERS` with the owner rule on `main`; a promotion authored by the owner needs an independent contributor identity because authors cannot approve their own pull requests.

Verify that red or missing review checks block both branches, a green review does not bypass the main approval, new pushes dismiss stale approval and start a new review, and direct pushes, force pushes, and branch deletion remain blocked for administrators. Record the live ruleset IDs and probe evidence in the private implementation handoff.

## Re-running

A new push, reopening the pull request, marking it ready, retargeting it, or editing its promotion evidence starts a new review. For a transient provider or capacity failure, use **Actions → ai-review → Re-run jobs** after capacity returns.

Once the workflow exists on the default `main` branch, `workflow_dispatch` accepts a PR number. Keep `dry_run=true` to validate metadata, snapshots, inventories, prompts, and security wiring without calling a model or posting a comment. Set it to false only for an owner-controlled OAuth rehearsal. Dispatch runs are diagnostic and never satisfy the pull request's required `ai-review` check.

Fork and Dependabot pull requests do not receive OAuth secrets and remain blocked. A maintainer must import reviewed commits into a same-repository branch, preserving authorship and CLA history, and open a replacement pull request.

## Reading the verdict

The sticky `<!-- ai-review-gate -->` comment names the reviewed base and head SHAs and links to the workflow run. `PASS` means the model found no blocker in the evidence it reviewed; it does not replace deterministic checks or the owner's production approval. `FAIL` lists blocking issues with a path or symbol, violated rule, consequence, and smallest correction. `NO VERDICT — infrastructure failure` means no model decision was accepted and lists the classified reason for each attempted pair.

Below the verdict line the comment shows a `TL;DR` of at most three sentences, taken from the model's `tldr` field and falling back to the first paragraph of its summary. Blocking issues stay expanded. The rest of the summary is collapsed: one `<details>` block per `### ` heading it contains, or a single `Full report` block when it has none.

The collapsed `Run details` footer identifies the observed model, token slot, and attempt that produced the verdict. If the runtime does not report its model, the configured model is labeled as requested. Requested and observed models are both shown when they differ. Turns, input tokens including cache inputs, output tokens, and API-equivalent cost appear only when present; the cost is not an OAuth billing statement.
