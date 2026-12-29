# Evidence for oversized release hygiene checks (proposal)

**Status: proposed. No owner approval is recorded. Pull request #907 may merge only
after the repository owner personally approves this record in a review or comment on
it. The approval covers the rule and limits described here; a change to either needs a
new one. Passing checks, independent reviews and an integration merge are not owner
approval.**

The date in this proposal's filename identifies the proposal, not an owner decision.
This record proposes a change to the model check in
[public contribution hygiene](../oss-hygiene.md#evidence-for-release-pull-requests).
It grants no exception to a failed check and authorizes no merge or deployment.

## Present behaviour

The model check refuses a change that exceeds eight parts of 150000 bytes, even when
its constituent pull requests were evaluated separately. A release therefore remains
red without a model verdict on that release. The deterministic check still reads the
whole change. The part count and byte cap are not changed by this proposal.

## Proposed rule

Only an oversized, same-repository pull request into `main` or `staging` may use evidence
from earlier merged pull requests. The model evaluates the rest. If that rest still
exceeds eight parts, the check refuses it. Smaller pull requests, other target branches,
forks and pushes keep their existing behaviour and do not look up evidence.

Evidence covers a merged pull request's exact commit range, not matching text alone.
The head and base must belong to this repository; the base must be `main`, `staging` or
`staging-next`; the head branch name must not have been used by another pull request.
The merge must have exactly two parents and lie on the base branch's first-parent line.
The unique merge base and GitHub's recorded base must lie on that same stretch.

The complete workflow-run listing must identify this repository's trusted hygiene
workflow, `pull_request_target`, exact final head and branch. Non-cancelled runs must
have valid ordering metadata; none may be unfinished, and all tied for the highest
run number or latest start time must have succeeded. The earliest creation time among
runs tied for the highest number decides whether a base-change event invalidates them,
including the five-minute margin. Pull-request and event listings continue to an empty
page, never stop at a short nonempty page, and fail closed at the 100-page bound.
Missing, incomplete or unreadable evidence is not used.

The prompt must be byte-identical across the relevant base stretch and equal the
release base's prompt. A prompt change withdraws older evidence: the first release
after it is evaluated again except for changes already evaluated under the new prompt,
and may still exceed eight parts. A pull request
into `main` or `staging` gives evidence only if its whole input fits independently in
six parts, including its commit messages, paths, skipped inventory and its title and
body in the first part, measured at no less than 65793 bytes for title and body.
Otherwise only its constituent pull requests can supply evidence; a composed release
does not preserve withdrawn evidence through a chain.

An added non-empty line is omitted only when Git attributes that occurrence to a commit
in an evaluated range and that range's own diff added the same text in the same file. The
model still gets unchecked non-empty additions and transient text, merge-only
additions, the release title and body, all paths and skipped inventory, and messages of
commits without evidence. An added empty line is sent only as context. Cherry-picked
and squashed copies are evaluated again. The exact conditions and the handling of
unreadable files remain in the linked hygiene rule.
The plan pins the evidence list for all parts. Re-running only failed jobs
after a successful plan reuses its list; only a new plan looks up later evidence
changes.

## Limits to know

- A meaning that appears only when separately evaluated lines are read together is not
  evaluated again.
- Changes that only delete lines are left out of the rest.
- Someone who may delete workflow runs could remove a later red run. Cancelled runs
  are ignored, even when one of their parts had already blocked before cancellation.
- The rule trusts the base revision GitHub records and the first-parent line of the base
  branch. A direct push that replaces that line is outside this proof; a force push
  recorded for an open pull request counts as a base change. When a base branch is
  reset or deleted, pull requests merged into its old line lose their evidence.
- A change to the scripts or the model does not withdraw evidence by itself; a prompt
  change does.
- Whether an old release pull request fitted by itself is measured again, because GitHub
  does not record it. Its commits and base are certain. Three inputs are not: a title or
  body edited after the last evaluation without a new run is measured with the edited
  text, which can wrongly keep evidence only when the evaluated text was longer than
  65793 bytes, while a longer edited text can only withdraw it; the size limits and the
  way the input is assembled are those of the current scripts; and the current policy
  decides how the skipped inventory labels a file.

These are the same limits as the hygiene rule. The model no longer sees all separately
evaluated content together in the release input; this proposal does not claim that
separate verdicts prove the combined meaning safe.

## What still reads the whole change

`oss-hygiene-deterministic` never uses evidence. It scans the full net diff, per-commit
additions, commit messages and release title and body under the current policy. It
still sees additions later removed. Evidence changes only the model input, not that
deterministic coverage; deterministic shapes do not replace a model's semantic review.

## Alternative: keep the refusal

Keep refusing every oversized release without looking up earlier verdicts. This avoids
the additional trust and loss of combined model context above, keeps API usage unchanged
and preserves the existing fail-closed behaviour. It also leaves such releases red even
when their separate pull requests passed. Red is not permission to bypass a required
check. If the owner does not approve the proposed trade-off, keep this alternative.

## Revert

Before merge, leave #907 unmerged; the current refusal remains. After merge, revert the
change that enables evidence and its generator changes, and restore the matching workflow
through a maintainer-applied patch. Keep the existing eight-part and byte limits and the
deterministic check. Without evidence the model again evaluates the whole change or
refuses it as oversized. Re-run the entire workflow to create a fresh plan; re-running
only failed jobs can retain an earlier evidence list. Reverting does not retroactively
evaluate content omitted from earlier runs and is not approval of any earlier release.
