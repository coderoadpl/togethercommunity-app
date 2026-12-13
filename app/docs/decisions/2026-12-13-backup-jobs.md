# Backup jobs in the cluster (2026-12-13)

**Status: both exceptions below are proposed. Only the repository owner's
personal approving review on PR #640 for the exact proposed head commit can
approve them. That same head must pass the applicable repository merge gates.
The review date is the decision date. One review approves both exceptions.**

Record the approved SHA, review link and date in `app/CLAUDE.md` (Alerting, and
Licensing & IP policy) before a change that adds such a job or this image
merges. Approval does not carry over to another head. Passing checks, an AI
PASS or merging without that review is not approval. If PR #640 merges without
that review, the proposal lapses and has to be proposed again in a new pull
request. This proposal changes neither rule: until that record exists, both
rules of `app/CLAUDE.md` apply without exception, and neither such a job nor
this image may be added.

The scope below follows two comments the owner wrote on 2026-12-13, one
[on PR #636](https://github.com/coderoadpl/togethercommunity-app/pull/636#issuecomment-7676500807)
for alerting and one
[on PR #637](https://github.com/coderoadpl/togethercommunity-app/pull/637#issuecomment-7676507481)
for licensing. Each says it is not approval of any commit, merge or deployment.
Neither is the approving review this record requires.

Neither the jobs nor the image are in the repository yet. The change that adds
them describes the jobs in `app/docs/observability.md` and records what the
image ships in `THIRD-PARTY-LICENSES.md`.

## Exception 1 (proposed): SMS from the backup jobs outside the alert gate

Proposed scope:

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

## Exception 2 (proposed): system libraries in the backup image

Proposed scope:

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
