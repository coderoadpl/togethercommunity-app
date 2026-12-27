# Public contribution hygiene

The public repository contains the product, its generic container build and reusable
self-host templates. Configuration and instructions for a particular operator's
hosted instance belong outside this repository.

## Checks and events

Pull requests use `pull_request_target` for opened, synchronize, reopened,
ready_for_review and edited events. The workflow definition comes from the default
branch. The executed guard scripts, policy and prompt come from the pull request's
base revision, explicitly checked out by SHA. These sources can differ for a
non-default target. The workflow must be installed on the default branch, and
compatible executable guard files must be present on every protected target before
enforcement is enabled there. Head commits are fetched by SHA as inert Git objects,
never checked out, installed, sourced or imported. The workflow has only
`contents: read` and checkout disables credential persistence.

The two required pull-request names are:

- `oss-hygiene-deterministic`: scans the net diff and additions of every commit
  reachable from head but not base, plus all commit messages and the PR title and
  body as real lines. Per-commit additions exclude occurrences already in the base
  version of that path; merge additions must be new relative to every parent.
  Identical path/text pairs are deduplicated. A value added and subsequently removed
  still fails. Path rules run before content filters.
- `oss-hygiene-ai`: independently evaluates readable, bounded parts of the same
  change. Only explicit successful pass verdicts for every part make the final gate
  green. Missing capacity, incomplete input, invalid output and missing verdicts fail
  closed. This is separate from the general `ai-review` check.

Every branch push runs deterministic coverage under `oss-hygiene-push-deterministic`.
AI push runs use `oss-hygiene-push-ai`, so they cannot decide a required PR check on
the same SHA. Push definitions come from the pushed revision and are informational,
not a substitute for trusted PR enforcement. Existing push ranges start at the
previous head; new branches start at the merge base with the default branch. Push
ranges are never cancelled by a later push. PR runs cancel older runs of that PR.

The AI push evaluation runs only in the project repository. When the exact pushed
head already belongs to an open same-repository PR, the push AI gate exits with a
fixed success message without a model call; that PR run covers it. Every edited PR
event evaluates the change again, including base retargets and events with an empty
changes object. No PR event can turn the required AI name green without successful
explicit verdicts from all planned parts. The deterministic check also runs.

Fork-owned PRs always run the deterministic scanner without private terms. They
receive no model call and a red AI gate with a fixed message requiring a maintainer
to import the contribution onto a branch of the repository, matching the general
review gate's posture. Dependabot can also lack OAuth capacity and remain red.
Never expose secrets to head code to get a green check.

## Examples and local scans

Use `example.com`, `example.org`, `example.net`, any name under `.test` or
`.example`, `localhost` and angle-bracket placeholders. Address examples use
`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24` or `2001:db8::/32`. A generic secret reference is
`op://<vault>/<item>/<field>`. Generic home directories use `/home/user/` or
`/Users/example/`. Product identity, public project metadata, legal information,
public vendor documentation and synthetic product fixtures are allowed.

With Bun 1.3.6 installed, run from the repository root:

```sh
bun app/scripts/oss-hygiene.ts --diff origin/staging HEAD
bun app/scripts/oss-hygiene.ts --tree HEAD --json
```

`--pr-file <file>` accepts a JSON object with string `title` and string or null
`body`. Only committed changes are scanned. Text output masks public evidence to its
first four characters. Exit codes are 0 for no finding, 1 for findings or a blocked
path that is not valid UTF-8 and 2 for usage or internal failure. JSON output contains
public findings, counts and skipped paths. A JSON finding does not say whether its
path is a fixed label or a file, so a finding on `<pull-request>` and one on a file of
that name can be two identical objects. CI also requires an explicit completion
marker and counts, preceded by exact runtime-version verification and
known-bad/known-good scanner canaries.

UTF-8 text including embedded NULs and UTF-16 text with BOM or recognizable NUL
patterns are scanned together with their raw printable byte runs, so a BOM cannot
hide printable content. Other undecodable blobs fail with `unscanned-content` unless
their extension is explicitly listed in policy. Allowed binary blobs still have
printable ASCII and UTF-16LE runs of at least eight characters scanned. Lockfiles
are recognized only at known basenames with a sibling manifest in the inspected
tree. All detectors apply; IPv4 checks are limited to URL/host fields, and network
hosts must belong to the registry allowlist, including Git/SSH transports and
scp-style sources. Lockfile patches are included in AI input.

## Exceptions and private patterns

An exception must land **first in its own maintainer-reviewed change**, then the
content change is evaluated against that approved base policy. Adding an exception
and the consuming content in one contribution cannot unblock that contribution.
Use a narrow `.github/oss-hygiene/policy.json` entry: `path` glob, `detector`, exact
`value` or fully anchored `pattern`, and a mandatory `reason`. Explain why the value
is reusable public product data, not an operator detail. Exceptions apply only to
deterministic shapes, not AI policy. Policy literals also need approved coverage.
Path rules map `glob` to a forbidden path with a `message`; the shipped list is
empty. Globs support `*`, `?` and `**`.

`OSS_HYGIENE_PRIVATE_TERMS` optionally supplies newline-separated extended regular
expressions, evaluated case-insensitively as text with `grep -a -i -E` under the C
locale. On PRs it is passed only when the head and base repositories are identical.
An absent value does not prevent public shape checks. Public private-term output
is a count only: no matching path, line or evidence. Maintainers must run the scanner
locally with the terms file for diagnosis. Private terms cannot be allowlisted.
Never put private patterns or their values in a contribution.

## Evidence for release pull requests

**Proposed; no owner approval is recorded. Pull request #907 may merge only after
owner approval.** The [decision proposal](decisions/2026-12-27-release-hygiene-evidence.md)
records the alternative, limits and revert procedure.

A release pull request (same repository, base `main` or `staging`) can hold more than
eight parts although each change in it was evaluated in its own pull request. When,
and only when, the whole change does not fit, the AI plan looks for evidence and gives
the model only the rest. The same refusal applies when the rest does not fit either.
The deterministic check never uses evidence: it always reads the whole change. Pull
requests into other branches, fork-owned pull requests and push runs never use it.

Evidence is one merged pull request, and it covers the commits between that pull
request's merge base and its exact final head. All of these must hold:

- Its head and base are in this repository, its base is `main`, `staging` or
  `staging-next`, and no other pull request ever used the same head branch name. A
  workflow run names its branch, not its pull request.
- It was merged by a merge commit with exactly two parents, the second being that
  head, and that merge commit lies on the first-parent line of the base branch. A pull
  request merged into another branch first gives no evidence.
- There is one merge base, it lies on the same line, and so does the base revision
  GitHub recorded for the pull request, between the merge base and the merge. Every
  base on that stretch gives the same range, so the range is certain.
- GitHub returns the complete list of runs of `.github/workflows/oss-hygiene.yml` for
  that head SHA and the `pull_request_target` event. A check name alone is never
  evidence, because any workflow can report one; `oss-hygiene-push-*` results are not
  evidence either. No matching run may be unfinished. Cancelled runs are ignored.
  Each remaining run must have a positive safe-integer `run_number` and a string
  `run_started_at` that parses to a finite time; invalid fields give no evidence and
  count as a failed lookup. All runs tied for the highest number or latest start time
  must have succeeded, and the deciding time is the earliest creation time among runs
  tied for the highest number.
- The base of the pull request did not change after that run, nor in the five minutes
  before it.
- The prompt is byte for byte the same in every revision of that stretch of the base
  line and equals the prompt in force on the release pull request's base. Commit dates
  play no part.
- A pull request into `main` or `staging` must fit by itself: its commit messages, paths,
  skipped inventory, title and body in the first part, and everything in six parts, two
  fewer than allowed. The title and body are measured as GitHub lists them now, and never
  as shorter than 65793 bytes, the longest title and body in single-byte characters.
  Otherwise its own run may have relied on earlier evidence, so it gives none: its
  commits count through their own pull requests and the rest is evaluated again. A
  release pull request that relied on evidence therefore does not keep it alive after
  that evidence is withdrawn, within the limits below.

Anything missing, expired, unexpected or unreadable (an API error, a rate limit, an
incomplete listing) means no evidence for that pull request; if the list of pull requests
cannot be read, there is none at all. Pull requests and issue events are read until an
empty page, even after a page with fewer than 100 items. Each listing is limited to 100
pages; if page 100 is nonempty, it gives no evidence and counts as a failed lookup.
For ordinary API pagination (full pages followed by at most one short page), this adds
one request per listing whose last nonempty page has fewer than 100 items, and none for
an empty listing or one ending with exactly 100 items. Short intermediate pages can
require more requests. A release of about 200 commits represented by 100 candidate
pull requests with nonempty, short event listings costs 101 extra requests: one for
pull requests and 100 for events, assuming the pull-request listing also ends short.
With 200 such candidates it costs 201. Commit count alone does not determine the cost;
workflow-run lookups are unchanged, and the parts make no evidence API calls.
An evidence list longer than 100000 bytes is not used. The change is then evaluated or
refused as before.

What the model still receives:

- The title and body of the release pull request, the full path list, the full skipped
  inventory and the message of every commit without evidence.
- Every added line of the net change, unless Git attributes this occurrence of the line
  to a commit inside an evaluated range **and** the diff of that range showed the same
  text as added in the same file. A repeated line, such as a closing brace, is therefore
  judged where it stands. Up to ten lines around each line sent are included when they
  are at most 1000 characters long.
- Every other text that a commit without evidence added, once per file, even when a
  later commit removed it or an evaluated line repeats it.
- A changed file that cannot be decoded as text, unless an evaluated range showed the
  same bytes in full. Decodable text that Git reports as binary is always sent.

The content a merge commit adds beyond all its parents belongs to the merge commit, so a
conflict resolution or a hand-made release branch is evaluated. The same commits
arriving through another branch keep their evidence; a cherry-picked or squashed copy is
a different commit and is evaluated.

Evidence follows commits, not text fragments. An evaluation leaves out text that was
already in its base, so a fragment match could treat text as evaluated that nobody
evaluated.

A prompt change withdraws all evidence given under the older prompt. A policy change
does not: policy drives the deterministic check, which reads the whole change under the
current policy. A change to the scripts or the model does not withdraw evidence by
itself; change the prompt in the same contribution when older verdicts must not count.
The first release after a prompt change is mostly evaluated again, because evidence
under the older prompt no longer counts; the rest can still exceed eight parts.

Limits to know:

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
  text, which matters only when the evaluated text was longer than 65793 bytes; the size
  limits and the way the input is assembled are those of the current scripts; and the
  current policy decides how the skipped inventory labels a file.

The measured seven-part result for #906 belongs to commit `41142196`, not its present
head `dc26ae22`. That head still exceeds eight parts after applying evidence and is
refused. These measurements do not predict a model verdict.

The plan step reads pull requests, workflow runs and issue events with the workflow's
own read-only token. The log shows only counts: evaluated pull requests, commits left to
evaluate and evidence lookups that failed. An incomplete run listing, including more
than 100 runs for one head, gives no evidence and counts as a failed lookup. A failed
lookup next to a refusal points to a token, API, run-order metadata or listing-limit
problem, not to the change size alone. The scripts, policy, prompt and evidence rule
come from the release pull request's base; the workflow definition comes from the
default branch. A promotion is therefore judged by what `main` held before it: the
promotion that first brings a change of these files to `main` runs under the previous
version.

## AI input and configuration

The workflow is generated by `app/scripts/generate-oss-hygiene-workflow.ts`.
Regenerate it with Bun and commit the generator and workflow together. The initial
installation needs the default-branch workflow and compatible guard files on each
protected PR base before a contribution can pass. PR scans
compare the merge base to the head; matrix legs reuse the same pinned SHAs and the
same evidence list from the plan. Re-running only failed jobs reuses the evidence
list of the original plan; it does not look up later changes to that evidence. Re-run
the entire workflow to produce a fresh plan and evidence list.

The AI uses `claude-sonnet-5-5` at high effort with read-only tools confined to a
runner-temporary input directory. `index.txt` lists every input file with its size
and part number, plus only the paths with content in that part. The complete change
path list appears once in `change-paths.txt` in part 1 and is used separately for
verdict path validation. Indexes and that full list count toward the byte cap.
Adjacent small patches share `patches/NNNN.patch` files up to 12000 UTF-8 bytes
so a wide change can be read within the 50-turn budget. Each patch retains its
own `Path:` header and real newlines. Larger patches stay separate; oversized paths
are split by hunks, then lines when a hunk itself is too large. Intermediate additions
absent from the net diff appear in `transient-additions.patch`. Commit messages,
PR text and skipped-content inventory appear in part 1. Each part is at most 150000
UTF-8 bytes; more than eight parts fails closed with a fixed message, after the
[evidence rule](#evidence-for-release-pull-requests) has been applied to a release
pull request. A matrix
re-derives each part from Git objects without artifact transfer, at most two at a
time. Every leg uses the seven-slot OAuth ladder. The first valid verdict ends the
ladder; a block is never retried as a second opinion. Only infrastructure failures
advance to the next slot.

Verdicts are read from the action's execution file, never logged step environments.
Public summaries contain fixed messages, enumerated categories and validated change
paths only, never model prose. A category outside the enumerated list appears as
`unlisted-category`. For each finding a block also prints the category, the path and
the line number to the job log, as in `deployment: "docs/guide.md":12`. The line number
is the model's own count in the new version of the file and is not checked against it.
Where the input carries no line numbers (transient additions, commit messages,
pull-request text and pieces of a split hunk), the prompt asks the model for line 1;
the script does not check this and prints the number the model gave. A value above
999999 appears as `<unverified-line>`. A path that is not in the change appears as
`<unverified-path>`. Neither the matched text nor the model's reason is printed.
Each validated change path is a quoted string of printable ASCII: `"` and `\` are
written as `\"` and `\\`, and `#` and every other UTF-16 code unit outside U+0020 to
U+007E as `\uXXXX`.
The deterministic job prints its finding paths the same way. Both jobs print fixed
labels such as `<pull-request>` unquoted and files quoted, so a file literally named
`<pull-request>` appears quoted in the log. When the model reports a finding on a
fixed label's name and the change also holds a file of that name, the AI job cannot
tell which was meant and prints both readings, as in
`<pull-request> or "<pull-request>":1`; the change stays blocked either way. The job
summary shows paths as raw text, where a label and a file of the same name, or two
look-alike names, can coincide; the job log, not the summary, is the authoritative
form of a blocked path. When a blocked file name is itself sensitive, cleanup
includes deleting the affected workflow runs and their logs.
A non-image binary or a lockfile without its manifest in the skipped inventory
requires the model to block.

Git paths are read as bytes. A path that is not valid UTF-8 is named in a fixed
message by its exact bytes, quoted, with `"` and `\` written as `\"` and `\\`, and
`#` and every byte outside printable ASCII as `\xHH`. The diff checks fail closed on
such a path when the change as a whole, or any one of its commits, adds it or changes
its entry (content, mode or type). An entry counts as changed unless it equals the
entry at that name in the base or, for a merge commit, in one of its parents:

- A name whose entry stays as it is in the base needs nothing; changes beside it are
  examined as usual.
- A pull request may delete such a file or give it a valid name; the new name and its
  content are examined like any other change. To change the file's content, mode or
  type, give it a valid name in the commit that makes the change, so that no commit
  changes the entry under the old name.
- Each commit is examined on its own, so a commit that adds such a path or changes its
  entry blocks the change even when a later commit restores or removes it. Amend or
  squash the branch's commits so that none of them does, then push the branch again.
- The tree check fails closed on any such path in the scanned tree; rename it.

None of these cases needs a bypass of required checks.

At least one Actions secret named `CLAUDE_CODE_OAUTH_TOKEN_1` through
`CLAUDE_CODE_OAUTH_TOKEN_7` must be available; later slots are optional. No hosting
credentials are needed. `OSS_HYGIENE_PRIVATE_TERMS` is optional.

After the workflow is on both protected branches and live pass, block, fork,
privacy, missing-capacity and matrix rehearsals pass, a maintainer adds
`oss-hygiene-deterministic` and `oss-hygiene-ai` to each protected branch's required
checks, with branches required to be up to date. A follow-up change declares both
names in the dispatch manifest and required-check snapshot together with derivation
support for their producer. The manifest does not change repository settings. A
ruleset-level required workflow sourced from the default branch is a separate
maintainer configuration step.

These checks reduce accidental disclosure, not prove absence. Visual content of
images is not inspected. Encoded values, archives, unfamiliar provider naming,
indirect identifiers and model misses need human review. Protect base workflow and
policy changes with independent human review. Never bypass missing or failing
required checks. Push runs use the pushed definition and remain informational.
