# Backup jobs in the cluster (2026-12-13)

**Status: both exceptions below are approved. The repository owner approved
them on 2026-12-14 with a personal approving review on PR #640 for the exact
head commit `43cd0b770d0916823da1e5d1340c19712ae3711b`:
[the approving review](https://github.com/coderoadpl/togethercommunity-app/pull/640#pullrequestreview-6332729372).
The [required checks of PR #640](https://github.com/coderoadpl/togethercommunity-app/pull/640/checks)
(`staging-freeze`, `ai-review`, `dispatch-ci`) and its `check` job passed on
that head on 2026-12-13, and PR #640 merged into staging with that head as
`4415918a4b9f866bac167e788796b0a08cec8f5a`. The review date is the decision
date. One review approves both exceptions.**

The review came before the merge, so the proposal did not lapse. Review
`6332729372` by the account `chomamateusz` has the state `APPROVED` on commit
`43cd0b770d0916823da1e5d1340c19712ae3711b` and was submitted at
2026-12-14T14:39:13Z. PR #640 merged at 2026-12-14T14:41:42Z. Both facts can be
read from the GitHub API:
[the review](https://api.github.com/repos/coderoadpl/togethercommunity-app/pulls/640/reviews/6332729372)
and [the pull request](https://api.github.com/repos/coderoadpl/togethercommunity-app/pulls/640).

The approved SHA, review link and date are recorded in `app/CLAUDE.md`
(Alerting, and Licensing & IP policy). The approval covers the scope and the
conditions below as they stood at that head; since then the status and
introductory wording changed and the extension at the end was added, and the
scope lists and conditions are unchanged apart from their status labels. Changing the scope or
a condition needs a new dated owner decision. Passing checks, an AI PASS or a
merge are not approval. Outside these exceptions both rules of `app/CLAUDE.md`
apply unchanged.

The scope below follows two comments the owner wrote on 2026-12-13, one
[on PR #636](https://github.com/coderoadpl/togethercommunity-app/pull/636#issuecomment-7676500807)
for alerting and one
[on PR #637](https://github.com/coderoadpl/togethercommunity-app/pull/637#issuecomment-7676507481)
for licensing. Each says it is not approval of any commit, merge or deployment.
Neither is the approval: the approving review above is.

Neither the jobs nor the image are in the repository yet. The change that adds
them describes the jobs in `app/docs/observability.md` and records what the
image ships in `THIRD-PARTY-LICENSES.md`.

## Exception 1 (approved 2026-12-14): SMS from the backup jobs outside the alert gate

Approved scope:

- The four database backup jobs that run `app/scripts/backup-runner.ts` in the
  cluster: backup, monitor, integrity and retention-check. They cannot use
  `.github/actions/alert-gate`, which runs only inside GitHub Actions.
- Each job attempts one SMS directly through SNS on every handled failed run.
- The jobs do not start observe-only, keep no page state between runs and send
  no `RECOVERED` SMS. A failure that repeats pages on every scheduled run until
  it is fixed.
- Every other monitor still pages only through the gate. Any other sender of
  SMS outside the gate needs a new dated decision.

Conditions this repository adds, which the owner's comment does not state:

- A run that is killed or never starts sends nothing. A check of backup age
  that runs outside the cluster, on its own schedule, must alert on a missing
  or stale backup for as long as these jobs are the backup path.
- The jobs send that SMS with their own identity, which may only publish SMS
  through SNS. The access keys of the GitHub monitors,
  `ALERT_AWS_ACCESS_KEY_ID` and `ALERT_AWS_SECRET_ACCESS_KEY` in
  `app/docs/observability.md` (Repository secrets the owner must add), must
  never be stored in the cluster.

## Exception 2 (approved 2026-12-14): system libraries in the backup image

Approved scope:

- The database backup image built from `deploy/backup.Dockerfile` may ship
  the Debian system libraries on the closed list below, which the programs in
  the image load as unmodified, separately packaged shared libraries.
- Each library stays unmodified, the image carries its copyright notice,
  licence text and exact source version, and no code from these libraries is
  copied into the application.
- Any other copyleft dependency, including any AGPL library, needs a new dated
  decision.

Conditions this repository adds, which the owner's comment does not state:

- The owner's comment names GNU Readline, the GNU C Library and the GCC runtime
  libraries as examples. This repository narrows the exception to this closed
  list: GNU Readline `libreadline8` (GPL-3.0-or-later), the GNU C Library
  `libc6` (LGPL-2.1-or-later), the GCC runtime libraries `libgcc-s1` and
  `libstdc++6` (GPL-3.0-or-later WITH GCC-exception-3.1), GnuTLS `libgnutls30`
  (LGPL-2.1-or-later), Libtasn1 `libtasn1-6` (LGPL-2.1-or-later), Nettle
  `libnettle8` and `libhogweed6` (LGPL-3.0-or-later OR GPL-2.0-or-later), GMP
  `libgmp10` (LGPL-3.0-or-later OR GPL-2.0-or-later), Libidn2 `libidn2-0`
  (LGPL-3.0-or-later OR GPL-2.0-or-later), libunistring `libunistring2`
  (LGPL-3.0-or-later OR GPL-2.0-or-later) and keyutils `libkeyutils1`
  (LGPL-2.0-or-later).
- The notices in the image give clear directions to where the corresponding
  source of each exact version can be obtained, and the source stays obtainable
  there for as long as the image is offered.

## Extension of exception 2 (owner decision 2026-12-14): CA certificates and licence texts

The text of the approving review above carries a further decision by the
owner, quoted here in full:

> Owner decision for PR #640: I extend the dated exception of 2026-12-13 for
> the database backup image built from deploy/backup.Dockerfile to the CA
> certificate bundle from the Debian ca-certificates package (Mozilla
> certificate data, MPL-2.0), shipped unmodified with its copyright notice and
> exact source version, and to the Debian licence texts from base-files. This
> is not approval of any commit, merge or deployment. Any other copyleft
> dependency needs a new dated decision.

Scope of the extension:

- The same image may ship the CA certificate bundle from the Debian
  `ca-certificates` package (Mozilla certificate data, MPL-2.0), unmodified,
  with its copyright notice and exact source version.
- The same image may ship the Debian licence texts from `base-files`.
- Any other copyleft dependency needs a new dated decision.

How this repository reads that review, which the owner did not write:

- The review has the approving state and was submitted on the exact head.
  That is the act this record required to approve the two exceptions. The
  sentence "This is not approval of any commit, merge or deployment" is read
  as in the owner's two comments of 2026-12-13 and the other dated decisions
  in `app/CLAUDE.md`: the review approves the two exceptions and the extension
  as decisions, and it approves no commit, merge or deployment.
- The extension was not part of the approved head. It is recorded here on the
  owner's written word in that review.
