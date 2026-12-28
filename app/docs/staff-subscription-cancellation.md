# Single-subscription staff cancellation: schema-dependent proposal

Status: design only for [#890](https://github.com/coderoadpl/togethercommunity-app/issues/890).
No cancellation action, route, CLI command, permission or database migration is
implemented by this proposal. It is not approval to deploy or to call a payment
provider. Staff still use the Stripe Dashboard to cancel one subscription;
removing a member is not a substitute because it also erases personal data.

## Why the no-migration implementation stops here

`member_subscriptions` stores the provider projection: status, paid period and
`cancel_at_period_end`. It stores neither a staff command nor its actor, chosen
timing, request identity, provider account binding, lease or uncertain outcome.
Its append-only `subscription-change` member events describe that projection,
not who requested a provider operation. `tenant_audit_events` records activity,
not a typed cancellation workflow. The refund queue belongs to an order and an
amount, and processed payment events belong to inbound provider events.

A lock alone cannot preserve a command when the process stops after Stripe
accepts it. Writing the provider projection before the call would claim an
unconfirmed cancellation; writing only an audit after the call would lose the
actor and chosen timing in that window. Encoding a mutable operation in an
audit reason, inventing an inbound payment event or putting a cancellation into
the refund queue would give unrelated storage a second meaning. None is used
here. The requested durable uncertainty, audit and concurrency behavior needs
an explicit storage extension before the action is built.

## Smallest storage extension

Add a cancellation operation projection and its append-only events, without
changing the subscription or access schema:

- The projection has a UUID operation id, workspace and local subscription id,
  live/test mode, immutable timing (`now` or `period_end`), immutable request key
  and requesting account id and e-mail, creation time, state, monotonically
  increasing attempt number, lease token and expiry, and fixed failure code.
- It also binds the provider subscription and the payment source/account identity
  used for the operation. Store no credential. A retry resolves a usable key for
  that same account and mode; it never silently moves to the currently selected
  account. Rotation within that account remains possible.
- A unique workspace/request-key constraint reuses an identical request and
  rejects different input under the same key. A partial unique constraint permits
  at most one unfinished operation for a workspace/subscription. Ended and
  already-scheduled outcomes are explicit, not inferred from a missing response.
- Events record requested, claimed, uncertain, confirmed and refused outcomes,
  with operation id, actor, timing, attempt and timestamp. Projection and event
  writes commit together. An operation's actor evidence survives member erasure,
  like a staff refund's evidence; member-facing history contains no copied staff
  e-mail. Retention and workspace deletion are specified with the migration.

The account binding needs a concrete representation in the additive migration
review: a credential version alone proves which stored key was used, not which
provider account owns an older subscription. Do not copy secret material into
an operation or assume a provider `404` proves cancellation.

## Command and provider boundary

Use one `cancelSubscription` payment port, extending the mechanism already used
by member removal and full-refund handling with a timing option. Existing callers
keep immediate cancellation. Stripe implements immediate cancellation with its
existing subscription cancellation call and scheduled cancellation with a
subscription update setting `cancel_at_period_end: true`. Do not add a separate
staff-only cancellation adapter or a direct Stripe call in a route.

The API, CLI and Studio call one use case with the local subscription id, timing
and request key. It uses a session capability in the same tier as `order:refund`:
verified workspace owner or admin, no impersonation and no machine actor. The
route is an account-host, session-origin-checked write. It uses the refund
staff/workspace rate-limit policy. Every subscription, member, operation and
history lookup includes the resolved workspace; a foreign id answers as missing.
The server selects payment mode and account from stored evidence, not the body.
An organization-owned subscription uses that organization's account binding.

Before any provider call, a short `READ COMMITTED` transaction locks the
subscription's cancellation decision, rechecks eligibility and commits the
operation and requested event. Concurrent identical requests get the same
operation; a different choice while it is unfinished is a conflict, not a second
provider operation. A confirmed period-end cancellation may subsequently be
escalated to immediate cancellation through a new, explicit command, never by
reinterpreting the earlier command.

The worker claims the operation in a committed, fenced lease, then calls the
shared payment port outside the database transaction with a stable key derived
from the operation id. Confirmed cancellation and its event commit together in
a short transaction conditional on that lease. A stale worker never overwrites
a later claim. Network failure, timeout, provider server error, an unfinished
provider request or a lost local acknowledgement remains uncertain. Retrying
reconciles the same subscription and account before another write; it keeps the
operation, timing and provider key. A provider response that merely says an
object is missing is not confirmation from the intended account. Neither
uncertainty nor lease expiry makes a new command or claims that billing stopped.

A subscription already ended locally gets a clear already-ended result without
a provider write. A subscription whose provider state has ended is reconciled
under the normal lifecycle rules. An already-scheduled request returns that
state; it never removes the cancellation flag. The command does not refund,
erase the member, settle unpaid invoices or directly rewrite access. Outstanding
invoices may still need a separate check in Stripe.

## What the confirmation must actually promise

Access remains governed by `applySubscriptionEvent`,
`updateSubscriptionFromProvider` and `syncGrantToSubscription`, not the staff
command. The current behavior is:

- A scheduled cancellation keeps the stored paid period, or adopts an earlier
  provider period; its provider update removes the grace buffer from an
  unexpired finite grant and sets that grant's end to the stored paid period.
- A cancellation/deletion uses the earlier stored/provider paid period and, when
  present and earlier, the provider's `ended_at`. An unexpired finite grant ends
  there. If the event omits those earlier dates, access can remain until the
  stored paid-period end; an immediate provider cancellation alone is not proof
  of immediate access loss.
- A lifetime grant is left unchanged. A missing grant is not created and an
  already-expired grant is not revived. The grant row is shared with other
  access sources, so cancellation can shorten a longer finite grant; this
  proposal neither promises to preserve it nor changes that rule.
- The change follows successful webhook processing. An unreceived or failed
  event does not update access merely because a provider call succeeded.

The Studio confirmation and interactive CLI must explain both choices before
submission. English and Polish wording belongs in the translation dictionaries
when the action is implemented. Suggested meaning, not active product copy:

**Now:** stop the subscription at Stripe now; once its event is processed,
finite access ends at the earlier recorded paid-period or reported termination
time. Missing termination data can leave access until the recorded period end.
Lifetime access stays. No refund is made; check outstanding invoices separately.

**End of paid period:** stop renewal at Stripe; once its event is processed,
unexpired finite access ends at the recorded paid-period end without the grace
buffer. Lifetime access stays. No refund is made; check outstanding invoices
separately.

An uncertain result must say cancellation is not confirmed, show the operation
reference and offer a retry of that operation, not another purchase or a claim
that access was removed. Noninteractive CLI output includes the same timing and
access explanation and requires an explicit confirmation flag and request key.

## Required regression evidence before implementation

Existing tests establish the access behavior, not completion of #890:
`core/server/usecases/subscription-lifecycle.test.ts` covers scheduled grace
removal, earlier termination, omitted dates, lifetime access and expired grants;
`core/server/usecases/stripe-webhook.test.ts` covers provider cancellation and
its local settlement; `core/server/usecases/members.test.ts` covers stable
member-removal keys and already-settled provider results.

The future repair starts with failing tests at the use-case, adapter,
PostgreSQL, HTTP, client, CLI and web boundaries. Barriers must cover two staff
requests choosing the same timing, conflicting timings, timeout after provider
acceptance, process loss before local settlement, lease takeover, webhook
arrival during the call, provider/account changes, organization inheritance,
already-ended state, workspace isolation and audit rollback. It must prove one
operation and one provider cancellation, preserve the original actor/timing,
and leave access computation unchanged. New PostgreSQL files must be listed in
`postgres-test-files.json`; use-case edits require `pnpm run permissions:check`.
