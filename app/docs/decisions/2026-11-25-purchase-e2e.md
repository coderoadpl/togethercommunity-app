# Purchase end-to-end on deployed hosts (2026-11-25)

**Status: Decision 2 confirmed by the owner on 2026-11-29 and recorded in
`app/CLAUDE.md` (Purchase smoke key). Decision 1 and its staging CI credentials
are described in `app/CLAUDE.md` (Staging purchase run) and take effect with the
repository owner's approving review on PR #548. The date of that review is the
decision date.**

## Decision 1: provider webhooks on the protected staging host

Once approved, one CI job may run the staging purchase mode and forward the
provider's webhooks. The deployment-protection bypass value never reaches the
provider. The owner may also run the staging mode by hand from their own machine.
The staging workflow that runs it is delivered separately
(`app/docs/observability.md`, Purchase end-to-end on a deployed host).

Grants:

- The job signs in as the staging fixture creator/owner account and holds that
  account's full staging session for the fixture workspace. It uses the session
  to store a signing secret of its own as the `tenant-acme` test-slot webhook
  secret through the owner's tenant secret API. It reads its own events from the
  provider's Events API with a staging sandbox key and posts them signed to the
  staging webhook route with the existing staging bypass header
  (`app/docs/observability.md`, Purchase end-to-end on a deployed host).

Does not grant:

- A hosting login, a hosting session or a deployment token; any change to how
  the application registers webhook endpoints; any bypass value in a URL
  registered with the provider; or the bypass value in any job other than the
  staging smoke and the staging purchase run.

Risk accepted upon approval: whoever controls that job can use the full owner
session to change any tenant secret or setting in the staging fixture workspace,
create test-mode orders and refunds there, and send requests past staging
deployment protection. The session would also carry any other staging roles
assigned to that account, but the grant authorizes use only in the fixture
workspace. It reaches neither production data nor live money.

Revoke: remove the staging purchase workflow or its repository secrets
`STRIPE_TEST_RESTRICTED_KEY_STAGING` and `STRIPE_TEST_PUBLISHABLE_KEY_STAGING`.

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

Each new purchase-specific repository secret below is read only by its purchase
job and never by review, deployment or other smoke jobs.

- Production run (confirmed with Decision 2 on 2026-11-29):
  `PURCHASE_E2E_PRODUCTION_SHOP_KEY`, the two-route key of Decision 2, and
  `PURCHASE_E2E_PRODUCTION_STRIPE_KEY`, the restricted runner key of the
  fixture's own provider sandbox, both recorded in `app/CLAUDE.md`, and
  `PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY`, that sandbox's publishable
  `pk_test_` key.
- Staging run (subject to approval of Decision 1 as described above):
  `STRIPE_TEST_RESTRICTED_KEY_STAGING` and `STRIPE_TEST_PUBLISHABLE_KEY_STAGING`,
  test-mode keys of the staging provider sandbox, the optional
  `PURCHASE_E2E_STAFF_PASSWORD_STAGING` for the synthetic fixture owner account
  on staging, and the existing staging bypass value, which only passes the
  staging deployment protection, in that one additional job.

These credentials include no hosting login, no hosting session, no deployment
token, no production database credential and no live-mode payment key. Revoke:
delete the secret, or revoke the shop key in the owner's session.
