# Sign-in clients

A sign-in client belongs to one workspace and registers one external
application. New clients start in `pending_activation` and cannot authenticate.
Only the [OIDC provider](oidc-provider.md), disabled by default, uses active
clients. Creating a client or adding a host pair does not activate it.

## Register and list

Registration, listing, secret rotation, retirement and the workspace activation
steps require a verified owner acting in their own session with a direct grant
on the workspace. An organization-derived owner, machine key, or impersonated
session cannot manage or list clients.

The deployment must allow the exact `workspace-id=host` pair in
[`SIGN_IN_CLIENT_HOSTS`](deployment-environments.md#runtime-and-build-configuration)
for creation, rotation, activation and OIDC. Use the immutable workspace ID,
not its slug. An unset or empty list blocks those operations but does not prevent an
otherwise authorized owner from listing or retiring a client.

Register 1–5 distinct absolute HTTPS return addresses on the same host.
Use a lowercase ASCII DNS host, the implicit HTTPS port, and an explicit
path. The host is at most 235 characters, so that its activation record name
`_together-sign-in.<host>` fits the 253-character DNS limit. IP addresses, IDNs, trailing dots, user info, fragments, queries,
wildcards, whitespace, backslashes, and addresses the URL parser would rewrite
are not accepted. The platform base domain and its subdomains, the configured
application URL host, the configured custom-domain target, and any already
verified custom workspace domain cannot be registered. There is no edit or
transfer and the host cannot be assigned again, even after workspace deletion.
Registry reservations and custom-domain verification are independent.

The list returns metadata with a 50-item default and 100-item maximum page
size, ordered by creation time then ID. Use the returned cursor to continue.
The list never returns a secret or its digest.

## Activate a client

1. With the provider enabled in this environment, open **Sign-in clients** in
   workspace settings and request activation. This verifies the host allowlist
   and exclusions and returns a one-time display of the DNS challenge. Publish
   the displayed `tc-host-proof=…` value as a TXT record at
   `_together-sign-in.<redirect-host>`. The challenge expires after 72 hours;
   if the displayed value is lost or expires, request a new one and replace
   the record.
2. Select **Check DNS** once DNS resolves. A match records `dns_txt` proof but the
   client stays pending. Leave the record in place until approval; the operator
   step checks it again. In an explicitly approved nonproduction environment
   where TXT cannot be published, a platform owner can instead record
   `operator_attested` proof with a 10–500 character reason. Use the client's
   ID in the attestation form; the pending list shows only verified records.
   Never include a credential in the reason.
3. A verified platform owner uses `/platform/sign-in-clients` on the platform
   origin to review the full registered host, redirect addresses and proof.
   These actions require the owner's own recently authenticated browser
   session (at most 15 minutes); a bearer session cannot provide it, and a
   sign-up or email verification does not count. Accounts with 2FA must use a
   passkey or TOTP for step-up, not a password alone. See
   [recent authentication](security.md#recent-authentication). A platform owner who belongs to the workspace cannot
   approve unless the dated decision explicitly waives that client ID via
   `OIDC_SELF_APPROVAL_CLIENT_IDS`. If that approver also attested the host,
   authentication newer than the attestation is required. Any waiver used is
   recorded in the platform audit event.
4. **Approve** rechecks the host allowlist and exclusions and verifies the TXT
   record (or checks that attestation is still allowed). It moves the client
   to `active`. **Reject** leaves the client pending and clears the proof and
   challenge. A missing record or expired challenge must be resolved before
   approval. Active clients cannot return to pending.

Removing the approved host pairs suspends use and rotation without changing
client state. Setting `OIDC_PROVIDER=disabled` suspends OIDC across the
environment without otherwise disabling the registry.

## Rotate or retire

Creation and rotation return the new secret once and mark the response
`Cache-Control: no-store`. Store the secret outside the CLI session profile.
If the answer is lost, list the current credential version and rotate; the
old value cannot be retrieved. Rotation requires the expected version and
replaces the stored digest and 90-day expiry atomically, without overlap.
The issuer rejects expired client secrets at authorize and token exchange.

Disable (retire) is terminal. It clears the name, the return addresses, the
secret digest and its expiry, the DNS challenge, the host proof and its method,
and the activation time and activating user; it increments the credential
version, sets the retirement time, removes the client's OAuth requests, codes
and grants, and revokes its access tokens. The host, client ID, creation time
and last rotation time stay on the retired record.
Repeating disable returns the same retired metadata. There is no purge or host
reuse. Registry events record changes without storing credentials; activation
events also identify the acting user, and platform actions are audited.
Workspace deletion removes the client and its events but not the reservation
(host, opaque client ID, timestamp).

See the [CLI commands](cli.md#sign-in-clients) and the
[credential boundary](security.md#sign-in-client-secrets).
