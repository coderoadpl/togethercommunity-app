# OpenID Connect provider

Together can sign users in to registered external applications. The provider
ships disabled; the existing sign-in client registry does not enable it. The
[owner decision for PR #633](https://github.com/coderoadpl/togethercommunity-app/pull/633#issuecomment-7812455628)
approves the dormant provider scope, not deployment or enablement. A separate
dated repository-owner decision is required before enabling each environment
(staging first, then production), issuing live credentials or activating a client.
See the [registration and activation lifecycle](sign-in-clients.md).

## Issuer and protocol

The issuer is `<platform-origin>/api/oauth2`: use `https://start.<APP_BASE_DOMAIN>`
as the platform origin on multi-tenant deployments, or the origin of
`APP_BASE_URL` on single-tenant deployments. Use this canonical URL in the
relying party's configuration. All `/api/oauth2/*` routes return `404` when the
provider is disabled or on a noncanonical host, including tenant subdomains
and custom domains. No edge rewrite changes are required.

| Relative to the issuer | Use |
| --- | --- |
| `GET /.well-known/openid-configuration` | Discovery: read supported endpoints and algorithms. |
| `GET /.well-known/jwks.json` | Public signing keys, cacheable for five minutes. |
| `GET /authorize` | Browser start; uses Together's cookie session, not a bearer header. |
| `GET /consent-requests/:id`, `POST /consent-requests/:id/decision` | Internal consent UI, bound to the browser session. |
| `POST /token` | Form-encoded back-channel code exchange. |
| `GET` or `POST /userinfo` | Back-channel identity read with the OAuth access token in the `Authorization: Bearer` header. |

Only confidential web or backend-for-frontend (BFF) clients are supported.
Use `response_type=code`, PKCE `S256`, `state`, `nonce`, and an exact registered
HTTPS redirect URI. Use the same byte-for-byte redirect URI at token exchange.
Authenticate the client with `client_secret_basic` (preferred) or
`client_secret_post`, never both. Only users with a verified email and active
access to the client's workspace may consent. For an ineligible account, reading
consent returns `access_denied` without finalizing the request or returning a
callback URL. The return button submits a denial, which finalizes the request
and returns the client callback without step-up. A stale authentication for an
eligible account triggers step-up; sign-up and email verification alone do not
count as authentication (see
[recent authentication](security.md#recent-authentication)). A request started
while signed in is bound to that browser session at creation; a change of
browser session requires a fresh authorization request.
The authorization response includes `iss`; verify it and `state` before
exchange. Validate the ID token against discovery and JWKS, including the
signature, issuer, client ID audience, expiry and nonce. The single-use code
expires after 60 seconds; ID and access tokens expire after 10 minutes.

The token endpoint verifies the client secret first and then applies a limit.
Failed client authentications are limited to 5 per minute for each `client_id`
and trusted source IP, and to 30 per minute for each `client_id` across source
IPs. An authenticated client may make 1,000 token requests per minute across
source IPs, including requests that end in `invalid_grant`. Failures do not use
up that budget, and a correct secret is accepted even after the failure limits
are reached; the secret, generated from 256 random bits, is what resists
guessing. A throttled token request returns HTTP 429 with the OAuth error
`temporarily_unavailable`, `Retry-After`, and `Cache-Control: no-store`.

| Scope | Claims disclosed in the ID token and UserInfo |
| --- | --- |
| `openid` (required) | `sub`, an opaque subject stable within the workspace, not a Together user ID. Erasing and re-creating an account yields a new subject. |
| `profile` | `name` and optionally `picture` (absolute HTTPS only). |
| `email` | `email` and `email_verified` (always `true`). |

Discovery advertises `subject_types_supported: ["pairwise"]`: the workspace is
the sector, so the same account has a different `sub` in every workspace, and
every client of one workspace sees the same `sub`. No value is shared across
workspaces, as a `public` subject would be.

Use the `(iss, sub)` pair as the account key, not the email address. ID tokens
also contain standard protocol claims (`iss`, `aud`, `iat`, `exp`, `auth_time`,
`nonce` and `at_hash`). There are no workspace roles or entitlements, refresh
tokens or `offline_access`, public/native OAuth clients, or provider-driven
logout. The relying party manages its own sessions and logout. An OIDC token
cannot log in to Together or authorize any other Together API.

## Enable an environment

The [migration review](oidc-migration-review.md) records the SQL hash, lock and
compatibility analysis, scheduling conditions and historical evidence. It does
not authorize executing the migration before its predecessors are committed.
Related documents are the reviews of
[`0206`](surface-assignments-migration-review.md),
[`0207`](checkout-inline-attempts-migration-review.md) and
[`0209`](surface-main-first-verified-migration-review.md), and the
[release preparation](release-preparation-0212-0216.md) for `0212`, `0213`, `0214`
and `0216`, which explains the effect of several migrations in one run. The
[promotion preparation](promotion-preparation-staging-next.md) names the release
in which `0210` can run alone.

1. Record the dated decision for the target environment. It must cover the
   exact host pairs and permanent host reservations, proof method, who will
   approve (or explicitly waived client IDs), disclosures, workspace-scoped
   subjects and the 90-day client secret with no-overlap rotation. Provision
   a separate signing key set for each environment.
2. Apply migration `0210` with the provider disabled. Configure the canonical
   HTTPS platform origin, secure cookies in production and the exact
   [`SIGN_IN_CLIENT_HOSTS`](deployment-environments.md#runtime-and-build-configuration)
   pairs as `workspace-id=host`, using the immutable ID rather than the slug.
   Configure `PLATFORM_OWNER_EMAILS` for the approvers. Leave
   `OIDC_HOST_ATTESTATION=disabled` unless explicitly approved outside
   production; production rejects `enabled`. Leave
   `OIDC_SELF_APPROVAL_CLIENT_IDS` empty unless the decision names specific
   client IDs for exemption. Every environment needs a valid RSA signing key
   set and an HTTPS platform origin to boot with the provider enabled; plain
   HTTP is accepted only for a local host in local development. Production
   also needs `SECURE_COOKIES=true`.
3. Deliver `OIDC_SIGNING_KEYS` to the app container only through the delivery
   configuration as a separate dated change before enabling the provider.
   This repository does not wire the key. Use the environment's write-only
   secret management path; see the [Kubernetes notes](kubernetes.md#oidc-signing-keys).
4. Set `OIDC_PROVIDER=enabled` and complete the app rollout. Confirm that
   canonical discovery and JWKS return `200`, the advertised issuer is exact,
   JWKS exposes only public fields and `/api/oauth2/*` still returns `404` on
   noncanonical hosts. Verify the provisioned value by
   [fingerprint](security.md#secret-fingerprints), not by reading it back.
5. Register and activate one client per relying-party environment through the
   [owner and operator lifecycle](sign-in-clients.md#activate-a-client).
   Confirm the full browser-to-BFF sign-in before enabling the relying party
   for users. Don't copy keys, client secrets, token bodies or callback queries
   to logs while testing.

## Generate and rotate signing keys

Use a trusted operator machine with the checkout and dependencies installed.
Run the generator as the operator, not in CI. From `app/`, pass the path of a
new file in a private directory outside any repository:

```sh
mkdir -m 700 /path/to/private-directory
pnpm exec tsx scripts/oidc-generate-signing-key.ts /path/to/private-directory/oidc-signing-keys.json
```

The script creates that file exclusively with owner-only permissions (`0600`)
and writes a one-element JSON array containing a private RSA-3072 JWK. It
prints only the key id and the path. It refuses to run without exactly one
path, refuses `-` and any `/dev/` path such as standard output, never
overwrites an existing file and refuses a parent directory that does not
exist, is not owned by the operator, or grants any permission to its group or
to others (it must be `chmod 700`).

Import the array through the write-only secret manager. Do not pipe the file
through a viewer, put its contents into command arguments, or commit it. The
first element signs with `RS256`; all configured keys are published as public
JWKs. The array accepts one to three keys with distinct `kid` values. Handle
any private copies under the environment's secret handling policy.

For planned rotation, generate a fresh key, then deploy the following ordered
arrays. Start each waiting period **after** the rollout is complete on every
replica. Verify public `kid` values at JWKS, and the signing `kid` in a controlled
exchange without logging the token.

| Deploy | Effect | Wait before moving on |
| --- | --- | --- |
| `[old, new]` | Old key signs; both public keys are visible. | At least 15 minutes (JWKS cache: 5 minutes). |
| `[new, old]` | New key signs; both public keys are visible. | At least 1 hour (ID token lifetime: 10 minutes). |
| `[new]` | Only the new key signs and is published. | No further planned step. |

If a signing key is compromised, deploy `[new]` immediately without overlap;
if replacement is not ready, disable the provider while preparing it. Alert
relying-party operators so they can refresh cached JWKS and respond to any
sessions they issued. Removing a key or disabling the provider does not revoke
previously issued relying-party sessions or force remote JWKS caches to refresh.

## Example client registration and secret rotation

Use one confidential client record and its own secret for each environment of the
client application. Web and native mobile front ends both use the client
application's backend-for-frontend for the HTTPS callback; Together never
redirects to a custom URL scheme or an app link.

The following hosts are documentation examples, not deployment targets.
Register the exact callback URI supplied by each environment's operator.

| Client environment | Example redirect URI | Together issuer environment | Host proof |
| --- | --- | --- | --- |
| Non-production | `https://private-test.example/auth/oidc/callback` | Non-production | Approved operator attestation if DNS TXT is unavailable |
| Pre-release | `https://staging-client.example/auth/oidc/callback` | Pre-release | DNS TXT, or separately approved operator attestation |
| Production | `https://client.example/auth/oidc/callback` | Production | DNS TXT |

Before registering a shared host, accept that its permanent reservation
prevents any other Together sign-in client on that host, regardless of path.
Configure the client application's issuer, client id and client-secret file
settings (for example `OIDC_ISSUER`, `OIDC_CLIENT_ID` and
`OIDC_CLIENT_SECRET_FILE`) separately for each deployment.
Request `openid profile email`.

Rotate the client secret **before day 90** and coordinate the new file and
relying-party rollout with the Together rotation. The old secret fails at once;
in-flight exchanges using it may fail and may need to restart authorization.
There is no overlap or restoration of the previous secret. Already issued
access tokens remain valid until expiry if the client and user are otherwise
still eligible. This is separate from the provider's overlapping signing-key
rotation.

## Staging sanitation and copied sign-in state

The routine `POST /api/internal/sanitize-staging-secrets` call, which the
staging smoke attempts before its checks when the operator secret is configured
(see [Operator routes and the smoke](staging.md#operator-routes-and-the-smoke)),
removes unreadable tenant secrets only.
It keeps the environment's own OAuth state: pending authorization requests,
codes, access tokens and host challenges. A smoke run therefore never breaks a
sign-in or an activation in progress on staging.

Sign-in state that arrived with a database copy is removed by a separate,
explicit call on the same guarded route:
`POST /api/internal/sanitize-staging-secrets?copied-sign-in-state=remove`.
Run it once, right after a staging database has been populated from a copy. It
deletes every authorization request, code and access token, clears every host
challenge and the DNS host proofs of clients still awaiting activation, and
keeps clients, grants and subjects. The audit event records `copied-sign-in-state=removed`. Any other
value of the parameter is refused with `400`. Like the routine call, it refuses
on production.

## Suspend or roll back

Prefer keeping the current binary and setting `OIDC_PROVIDER=disabled`
(environment-wide), or removing the client's `workspace-id=host` pair from
`SIGN_IN_CLIENT_HOSTS` (one client). Complete the rollout and confirm the
provider returns `404` or the affected client can no longer authorize,
exchange codes or use UserInfo, respectively. Neither switch changes stored
client state. To terminate a client permanently, use the current release's
retirement operation; do not retire a client simply to suspend it.

The release before this change can run its reseed against migration `0210`;
OAuth rows cascade when a workspace is wiped. It can create, list, rotate and
retire pending clients, including those with verified hosts. That release
ignores the new pending-proof columns, which are tolerated on retired rows.
It cannot list a workspace with an active client: its response parser rejects
the active state. For an active client, the schema accepts the old retirement
write, but the old parser rejects the returned metadata and the transaction
rolls back. If a binary rollback is unavoidable, inventory active clients
while the current binary is available. Keep that binary with the provider
disabled until an approved plan resolves the active-client limit; ad hoc SQL
retirement would not do the current release's OAuth cleanup. Toggling the flag
or rolling back the image does not reverse the migration.
