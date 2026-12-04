# Purchase end-to-end on deployed hosts (2026-11-25)

**Status: Decision 2 confirmed by the owner on 2026-11-29 and recorded in
`app/CLAUDE.md` (Purchase smoke key). Decision 1 and its staging CI credentials
remain proposed. Only the repository owner's personal approving review on
PR #548 for the exact proposed head commit can approve Decision 1. That same
head must pass the applicable repository merge gates. The review date is the
decision date.**

## Decision 1 (proposed): provider webhooks on the protected staging host

Record the approved SHA, review link and date in `app/CLAUDE.md` (Staging
purchase run) before any job is enabled. Approval does not carry over to another
head. Passing checks, an AI PASS or merging without that review is not
approval. The existing staging review gate does not allow bypass credentials to
be shared with another job. This proposal neither changes that rule nor
authorizes a workflow to use the bypass value under it. A separate,
owner-approved gate change must be in effect and permit exactly one additional
job before a follow-up workflow may read it. The owner may run the staging mode
by hand from their own machine.

Proposed scope:

- One additional staging CI job, after the staging smoke, runs purchases in
  payment test mode and sends the staging bypass value only to the fixture
  host. It signs in as the staging fixture creator/owner account and holds that
  account's full staging session for the fixture workspace. It uses the session
  to store its own signing secret as the `tenant-acme` test-slot webhook secret
  through the owner's tenant secret API. It reads its own events from the
  provider's Events API with a staging sandbox key and posts them signed to the
  staging webhook route with the existing staging bypass header
  ([runner details](../observability.md#staging-checks-and-forwarding)).

Out of scope:

- Production access, a live-mode key, a hosting login, a hosting session or a
  deployment token; changes to how the application registers webhook endpoints;
  the bypass value in a URL registered with the provider or in any job other
  than the staging smoke and the proposed staging purchase job.

Risk for the owner to approve: whoever controls that job could use the full
owner session to change any fixture workspace secret or setting and create test
orders and refunds there. The session would carry any other staging roles
assigned to that account, but the proposed grant is for the fixture workspace
only. The job could send requests past staging deployment protection. The
runner checks the fixture target and payment test mode, but those checks do
not restrict what the job can do with the full session. The proposed job must
not override the fixture account email. Production data and live payments are
outside the grant. If the optional password secret is absent, the runner tries
the publicly seeded demo password.

Stop in-flight purchase runs and remove the workflow or its access to the
staging bypass value to stop future delivery. Removal does not invalidate a
copy already obtained. If credentials were disclosed, revoke or rotate the
affected staging bypass value, sandbox key and fixture webhook signing secret
at their respective sources; preserve the staging smoke's authorized access
when replacing its bypass value. Deleting the optional password secret alone
does not revoke sign-in. To revoke fixture-owner access already obtained,
persist a non-demo `SMOKE_CREATOR_PASSWORD` on the staging deployment, rotate
the account to that password and invalidate existing sessions. Without the
deployment setting, a fixture reseed can restore the public demo password. If
a purchase job is later authorized again, its `PURCHASE_E2E_STAFF_PASSWORD_STAGING`
must match the configured fixture password.

## Decision 2: a machine credential limited to two routes

Confirmed by the owner on 2026-11-29. The production runner uses an exclusive `purchase-smoke` shop
management credential for the fixture workspace. It grants exactly:

- `POST /api/m2m/shop/purchase-smoke/checkouts`: start one of four fixed test
  checkouts (`digital-course`, `parcel-courier`, `parcel-locker`,
  `bundle-locker`) in the fixture workspace.
- `GET /api/m2m/shop/purchase-smoke/checkouts/:reference/result`: read the result
  and applied-event receipts of a checkout the same credential created.

It grants no other route, no staff session, and no access to settings or
secrets. The caller cannot choose the buyer identity, product, amount,
workspace or payment mode. Live mode is not available.

A verified owner issues the key in their own session with an absolute expiry no
more than 30 days after issue. An expired key no longer authenticates. The owner
can revoke it in their session; a revoked key no longer authenticates. The
fixture reseed preserves the key, its original expiry and its revocation state.
The reseed never mints, extends or reactivates a key.

The separate runner Stripe credentials come from the production fixture's own
test sandbox. Its provider-side refund check proves inbound refund
reconciliation (a provider-side refund reaches the order), NOT the staff refund
flow. See [Purchase end-to-end on a deployed host](../observability.md#purchase-end-to-end-on-a-deployed-host)
for the sandbox permissions and receipt requirements.

## CI credentials

Each purchase-specific repository secret below may be passed only to its
corresponding purchase job, never to review, deployment or other smoke jobs.

- Production run (confirmed with Decision 2 on 2026-11-29):
  `PURCHASE_E2E_PRODUCTION_SHOP_KEY`, the two-route key of Decision 2, and
  `PURCHASE_E2E_PRODUCTION_STRIPE_KEY`, the restricted runner key of the
  fixture's own provider sandbox, both recorded in `app/CLAUDE.md`, and
  `PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY`, that sandbox's publishable
  `pk_test_` key.
- Staging run (proposed; subject to the approval and gate requirements above):
  `STRIPE_TEST_RESTRICTED_KEY_STAGING` and `STRIPE_TEST_PUBLISHABLE_KEY_STAGING`,
  test-mode keys of the staging provider sandbox, and the optional
  `PURCHASE_E2E_STAFF_PASSWORD_STAGING` for the synthetic fixture owner account.
  The existing staging bypass value is separate and stays in its current job
  unless the gate permits its use in one additional job.

These credentials include no hosting login, no hosting session, no deployment
token, no production database credential and no live-mode payment key. The
owner can revoke the production shop key in their own session. Staging
revocation is described in Decision 1.
