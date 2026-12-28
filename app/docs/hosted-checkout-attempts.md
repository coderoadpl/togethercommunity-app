# Hosted checkout replacement: schema-dependent proposal

Status: design only for item 1 of
[#902](https://github.com/coderoadpl/togethercommunity-app/issues/902).
No migration or server-side replacement implementation is included. This is not
approval to deploy or to call a real payment account. Earlier unbound hosted
sessions can still be paid; a browser return alone does not close one.

## Five-sentence protocol

The server mints an opaque attempt capability and persists its workspace,
browser/buyer binding, canonical checkout identity and provider-account binding;
a browser-supplied UUID, e-mail, price or session id is not proof of the same
attempt, and another buyer cannot claim it.
Under that attempt's generation fence, a replacement confirms expiry of the
previous open session before creating another, using the existing expiry/listing
mechanism to reconcile a lost creation response.
If payment wins the expiry race, including a completed but asynchronously pending
payment, replacement is refused and the original session remains eligible for
normal order/access fulfilment; a confirmed paid result is retained rather than
cleared on a time limit.
An unavailable, ambiguous or refused expiry keeps the old binding and returns a
retryable uncertain/in-progress answer without creating another session.
Single-product, cart, sales-link and subscription checkouts share this protocol,
with the server validating their product/price/quantity/currency selection and
the same workspace or organization account in the session's recorded mode.

## No-migration boundary

The existing `checkout_inline_attempts` row stores a provider generation, key
version, claim time and session id. It has no server-owned buyer/selection
binding or durable terminal paid result. The current mechanism drops an old
claim after 75 minutes. Binding an attempt also refuses an organization-inherited
payment source. Simply sending the browser-selected `inlineAttemptId` for all
hosted checkouts would not establish buyer ownership or implement this protocol.

The smallest additive extension is one typed structured binding on the existing
attempt row: server-issued capability digest, buyer/browser owner, canonical
checkout identity, provider account/source identity and terminal session/result.
The capability is delivered only to its buyer, is workspace-bound and is not put
in return addresses, logs, analytics or a shared cache. Signed-in identity alone
is not an attempt id; anonymous attempts need their own server-issued browser
binding. Two buyers of the same product, also behind one IP address or using the
same typed e-mail, never replace each other's session. Separate purchases of the
same buyer are not merged merely because their product ids match.

Claim, generation and terminal-state changes commit with immutable lifecycle
evidence. A rollout must reject unproved use of server-owned attempts while
preserving the separately named legacy inline protocol. A request may replace a
changed selection only within its owned attempt; the server resolves amounts,
products, quantities and allowed return origins again and stores the new frozen
snapshot. A repeat with an uncertain provider creation reconciles that same
generation before it can create or return anything else. No stock hold is
released until the old payable session is confirmed closed, following the
existing expiry rule.

A confirmed paid or asynchronously pending session is not discarded, refunded,
relabelled as abandoned or prevented from reaching the ordinary webhook path.
Its order, grants, consent and fulfilment remain governed by that path. The page
receives its existing status reference, not another payment session. An expiry
failure never means that payment failed. An unknown provider-account binding
fails closed; resolving the currently selected key is not proof of ownership of
an older session. Organization inheritance uses the same recorded-account rule,
never a fallback to a workspace key.

This explicit storage/protocol change requires a separately reviewed additive
migration. No workflow state is encoded in the provider-session id, key-version
string, a synthetic provider event or an audit reason to avoid that review.

## Browser fixes are not server deduplication

A returned `free: true` response means the free checkout was accepted, not that
the retryable fulfilment has necessarily recorded its order already. A restored
form must not submit it again and must offer the original status address. This
is a page-lifetime safeguard, not request deduplication across reloads, tabs or
API clients. The HTTP/PostgreSQL characterization of repeated free requests in
`apps/server/src/organization-payment-switch.test.ts` remains applicable.

A stopped hosted navigation can resume its returned payment address without
creating another session. Ignoring an obsolete answer after unmount is checked
separately from invalidating a pending parcel-locker lookup; neither closes a
session that the provider already created. No claim about a real browser's
back-forward cache follows from a component test's synthetic `pageshow` event.

## Required server regression coverage

Before implementation, add failing barrier-controlled tests for each checkout
kind, same-attempt concurrent starts, independent buyers, forged/cross-workspace
capabilities, changed selections, late creation, lost creation and expiry
responses, payment completing during expiry, asynchronous pending payment,
confirmed paid results beyond the old lifetime, key rotation/account changes,
organization inheritance, stock retention and both webhook delivery orders.
Both paid sessions must remain fulfilable when reproducing the current defect;
no repair may delete the earlier order or revoke its access to hide a second
charge. New PostgreSQL files must be listed in `postgres-test-files.json`.
