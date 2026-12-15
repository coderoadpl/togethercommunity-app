# Runtime checks

Portable health, smoke and synthetic-fixture contracts. Choose target hosts,
credentials, schedules and alert routing in your deployment configuration.

## Database connection faults

- `[database-pool] Idle client removed: … total=… idle=… waiting=…` means
  the query pool discarded a broken idle connection. The counters describe the
  remaining total connections, idle connections and callers waiting for a client.
- `[trusted-origins] Using cached origins after domain lookup failed: … cold=…`
  is logged once per outage with a sanitized error chain. `cold=true` means no
  domain lookup has succeeded and only configured origins are trusted;
  `cold=false` means the last successfully loaded custom origins remain trusted.
- `[trusted-origins] Domain lookup recovered after N failures` means a refresh
  succeeded after the reported number of failed lookups. It replaces the cached
  custom origins and starts the normal 60-second freshness window.

A connection-fault symptom is an auth 403 `INVALID_CALLBACK_URL` on a custom domain
next to a trusted-origins failure line in the same minute. Failed lookups impose
a one-second backoff instead of renewing the 60-second success cache. Once the
database answers again, custom-domain sign-in recovers on the next request after
the backoff, with at most one second of backoff remaining; no background retry
runs. A link rejected by origin validation remains usable after recovery.
Unknown origins remain rejected. These diagnostics do not configure alert delivery.

## `GET /api/health` instance description

Besides the attestation fields (`version`, `sha`, `commit`, `environment`,
`production`, `databaseFingerprint`, the migration and schema fields), the
unauthenticated health answer carries one `instance` object that lets a client
tell instances of the same release apart:

- `baseDomain`: the configured `APP_BASE_DOMAIN`, or `null` on a single-tenant
  instance, which runs without it.
- `singleTenant`: `true` when the instance runs without `APP_BASE_DOMAIN`.
- `databaseIdentity`: the first 16 hex characters of a SHA-256 hash of the
  database host, port and database name that the PostgreSQL driver resolves
  for the application's own pool: the same SSL-mode-normalised `DATABASE_URL`,
  passed as the pool's `connectionString`, so the `host` and `port` query
  parameters override the URL authority and a nested `connectionString`
  parameter is ignored. The port follows the driver: a URL that names none
  takes `PGPORT`, then 5432. The database name is hashed as the driver decodes
  it (`%C3%A9` becomes `é`, `%2F` stays as written). The value is `null` when
  the URL itself names no host or database (a value the driver would take from
  `PGHOST`, `PGDATABASE` or the user name does not count), selects a Unix
  socket, or does not parse. It never contains a credential or the connection
  string, and unlike `databaseFingerprint` it differs for two databases on one
  server.

The object is additive: `databaseFingerprint` keeps its value (a hash of the
database host name only), so monitors that pin it are unaffected. Releases
before this field answer without `instance`. `shop plan`, `shop apply` and
`shop drift` use it to derive and verify workspace hosts
([shop-manifest.md](shop-manifest.md)).

The same response reports `ksefValidator` as `ok` when the process can
validate a built-in FA(3) document, or `unavailable` otherwise. The first
health call on a cold process loads the validator and compiles the schema set,
so it is slower than later calls. Only `ok` is cached for the life of the
process; a failed schema compilation is retried no sooner than 30 seconds later.
The result does not change the HTTP status, `status`, liveness, or readiness.
Older releases omit it. The staging runner mode requires `ok`; the production runner mode does not
judge the field.

## `GET /api/health/deep`

Unauthenticated, rate-limited to 12 requests per minute per address
(`deep-health:ip` bucket, `deepHealthPerIp` policy in
`apps/server/src/public-rate-limit.ts`, overridable with
`PUBLIC_RATE_LIMIT_DEEP_HEALTH_PER_IP_PER_MINUTE`), and cached in process for
60 seconds. The endpoint reads production data but returns none of it:

- Check names are fixed and tenants are never named.
- Only a message a probe wrote itself is returned, truncated to 200 characters.
  Any other cause — a driver error, which would carry the failed SQL and the
  values bound to it — is reported as `unexpected <ErrorType>`.
- No count reaches the caller: how many tenants exist, and how many of them have
  storage, stored secrets or a dedicated transport, stay server-side.
- Nothing derived from a decrypted secret ever reaches the response.

The whole report is bounded by a 20-second budget (`DEEP_HEALTH_BUDGET_MS`),
comfortably inside the 60-second function limit in `vercel.json`. A probe that
outlives the remaining budget is abandoned and the report gains a failing
`deadline` check naming every probe that did not finish, so a hanging
dependency is reported by name instead of returning a 504.

- **200** — every check is green.
- **500** — at least one check failed; `data.failing` lists their names.
- **429** — the address exhausted its bucket.

The envelope is the standard one: `{ "ok": true, "data": … }` in both the 200
and the 500 case, because the envelope reports whether a report could be
produced while the HTTP status reports whether production is healthy.

```json
{
  "ok": true,
  "data": {
    "ok": false,
    "checkedAt": "2026-09-05T09:12:00.000Z",
    "failing": ["tenant-settings"],
    "warnings": [],
    "storageCors": "not-applicable",
    "checks": [
      { "name": "tenant-directory", "ok": true, "ms": 4, "error": null },
      { "name": "scheduler-freshness", "ok": true, "ms": 6, "error": null },
      { "name": "tenant-settings", "ok": false, "ms": 11, "error": "…" },
      { "name": "public-offer", "ok": true, "ms": 38, "error": null },
      { "name": "course-content", "ok": true, "ms": 52, "error": null },
      { "name": "tenant-secret-decryption", "ok": true, "ms": 3, "error": null },
      { "name": "email-transport", "ok": true, "ms": 9, "error": null },
      { "name": "storage-presign", "ok": true, "ms": 2, "error": null },
      { "name": "storage-cors", "ok": true, "ms": 8, "error": null }
    ]
  }
}
```

A per-tenant check aggregates every tenant into one entry: `ok` is false as soon
as one tenant fails it, `ms` is the summed duration and `error` is the first
failure. A tenant with no stored secret, no storage configuration and no
dedicated e-mail transport is skipped by those probes instead of failing them —
the response cannot distinguish "nothing to check" from "checked and fine", and
that is deliberate; the per-check subject counts stay internal (they are
asserted in `core/server/usecases/deep-health.test.ts`, so an inert probe is
caught by the suite rather than by reading production output). The public
`storageCors` field is only an aggregate status: `ok`, `warning`, or
`not-applicable`. Per-tenant CORS results, tenant counts, and origins stay in the
server-side report available to operator-authenticated code paths.

### What each check does

| Check | Scope | What it exercises |
| --- | --- | --- |
| `tenant-directory` | platform | Enumerates every tenant; nothing else can run without it. |
| `scheduler-freshness` | platform | Newest `schedulerRuns` row started less than 2 hours ago. A deployment that has never scheduled anything (fresh database, self-host without cron) has no age to compare and is skipped; only a scheduler that ran and then stopped fails. |
| `tenant-settings` | per tenant | Loads the settings row and parses it through `tenantSettingsSchema` — the same parse the Studio settings response goes through. |
| `public-offer` | per tenant | Builds the public offer (products, prices, preview lessons, branding). |
| `course-content` | per tenant | Loads a course and the first lesson it references: the first publicly visible course through the anonymous structure, or — when every course is members-only — the first course through its modules. |
| `tenant-secret-decryption` | per tenant | Decrypts every stored secret with the master key. The operator report names keys with decryption failures or empty values; the public report exposes only a generic failure. Secret values are never returned or logged. |
| `email-transport` | per tenant | Resolves the transactional transport (tenant SES → SMTP → Resend). Tenants on the platform pool are skipped. |
| `storage-presign` | per tenant | Signs a GET URL for the configured bucket. No request is sent to the bucket. |
| `storage-cors` | per tenant | Sends a presigned `PUT` preflight for the platform origin and every verified custom domain. Database-backed results and rate limits are shared for ten minutes; blocked, unknown, and budget-limited origins add a warning without failing deep health. The public response exposes only the aggregate `storageCors` status, never origins or per-tenant entries. |
| `deadline` | platform | Present only when the 20-second budget ran out; names the probes that did not finish. |

## Remote smoke outcomes

Checks, in order:

1. `health-attestation` — `sha` matches `EXPECTED_SHA`, database up, schema current.
2. `health-deep` — `/api/health/deep` answers 200 with `ok: true`.
3. `public-offer` — the anonymous offer for the tenant; on the smoke tenant it must list at least one published product.
4. `public-page` — the tenant storefront returns HTML.
5. `member-sign-in` — password sign-in of the synthetic member.
6. `member-identity` — `/api/me` reports a membership on the tenant.
7. `student-courses` — the member's course list; on the smoke tenant the seeded `Acme Course` must appear, and its structure must expose an accessible lesson.
8. `lesson-playback` — the accessible lesson loads with HTTP 200 and a valid student lesson envelope, and resolves a playback URL that is not `unavailable`; on the smoke tenant the seeded lesson carries a Bunny Stream video, so a `bunny` playback URL must resolve.
9. `studio-tenant-settings` — **skipped**. Tenant API key scopes cover marketing, transactional, enrollment, import, report, `subscriptions:read`, and `subscriptions:adopt` capabilities only; none of them grants `tenant:settings:read`. Shop management keys are a separate credential class: they live in their own table (`shop_management_keys`), pass their own authenticator (`core/server/usecases/shop-machine-auth.ts`) and are accepted only on the routes under `/api/m2m/shop`. For a direct-mode key their scopes map to capabilities in `capabilitiesByShopManagementScope` (`core/domain/shop-management-key.ts`; a propose-mode key uses `proposeModeCapabilitiesByShopManagementScope` in the same file), intersected with the capabilities of the issuing owner: `shop:catalog:read` grants `product:read` and `product:price:read`; `shop:catalog:write` grants `product:write`, `product:price:write` and `product:publish`; `shop:orders:read` grants `order:read` and `order:export`; `shop:fulfilment:write` grants `order:write`; `shop:settings:read` grants `tenant:settings:read`; `shop:settings:write` grants `tenant:settings:write`; `shop:integrations:read` grants `tenant:secret:read`; `shop:integrations:write` grants `tenant:secret:write`, held only for the integration operations on the allow-list in the same file; `shop:courses:read` grants `course:catalog:read`, in both modes, which the five course structure routes under `/api/m2m/shop` need, and which the twelve course proposal routes check beside `proposal:submit:courses`; `shop:courses:write` grants nothing in direct mode, because only a propose-mode key may hold it. `shop:coupons:read` grants `coupon:catalog:read` in both modes; `shop:coupons:write` grants only `proposal:submit:coupons` in propose mode and grants nothing in direct mode, where it cannot be held. A shop management key with `shop:settings:read` therefore holds `tenant:settings:read`, but only on `/api/m2m/shop` routes; the Studio settings read (`GET /api/tenant/settings`) is a session route that no key authenticates, so this check still cannot be driven by a key from a workflow. No `SMOKE_STUDIO_API_KEY` secret is needed today. `scripts/remote-smoke.ts` skips this check on every path, so re-enabling it needs a settings read that a key authenticates, such as a read scope in `capabilitiesByScope` (`core/domain/api-key.ts`) on a route that accepts that key, and a probe for it wired into that script; a scope or capability alone does not run the check.
The production runner mode does not judge `ksefValidator`; the staging mode does.
A staging result does not verify a separately built production bundle.

### Member checks without credentials

Checks 5–8 need the synthetic member. When **both** `SMOKE_MEMBER_EMAIL` and
`SMOKE_MEMBER_PASSWORD` are absent the smoke reports all four as `skipped` with
the reason `SMOKE_MEMBER_EMAIL and SMOKE_MEMBER_PASSWORD are not configured`,
prints `smoke:remote: NOTICE member checks skipped — set SMOKE_MEMBER_EMAIL and
SMOKE_MEMBER_PASSWORD`, and exits 0. The public surface is still smoked, but
member flows were not exercised.

The staging mode also checks `auth-mail-serverless`: it requests a magic link
without following it and polls an operator-authenticated redacted auth-send
projection for up to 90 seconds. A `sent` result proves that off-request mail
delivery completed in the serverless runtime. Without an operator credential the
check is explicitly skipped; other staging checks still run.

Only configure synthetic member credentials for an independently trusted target.
When only one member credential is set, `member-sign-in` fails and names the
missing variable. Always inspect skip reasons alongside a green result.

## Purchase end-to-end on a deployed host

Run `pnpm run e2e:purchase:remote` only against a synthetic fixture. Set
`PURCHASE_E2E_PLATFORM_DOMAIN=example.com` and explicitly set
`PURCHASE_E2E_BASE_URL=https://acme.example.com` for production mode or
`https://acme.staging.example.com` for staging mode. The configured domain is
validated independently of the untrusted target URL and health response. Origins
must be canonical HTTPS with no credentials, port, path, query, hash, trailing
slash or redirect. Both modes pin `PRODUCTION_DATABASE_FINGERPRINT`: production
must match it and staging must differ. Health checks run before credentials.

Production uses `PURCHASE_E2E_PRODUCTION_SHOP_KEY`,
`PURCHASE_E2E_PRODUCTION_STRIPE_KEY` and
`PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY`. It never signs in or sends a
password, session cookie or edge bypass. Staging uses a fixture staff session,
`STRIPE_TEST_RESTRICTED_KEY_STAGING` and `STRIPE_TEST_PUBLISHABLE_KEY_STAGING`.
An optional `PURCHASE_E2E_STAFF_PASSWORD_STAGING` overrides the seeded demo
password. A session is broader than a purchase key; restrict its roles and target.
Staging can forward stored provider events with its own HMAC secret; that proves
ingestion, not direct provider delivery or the exact received provider body.
Keep bypass credentials confined to the independently validated staging origin.

Both modes require `rk_test_` and `pk_test_` keys, reject live-mode provider
objects, and require the fixed fixture test slot with an empty live slot.
`PURCHASE_E2E_RUN_ID` defaults to Unix milliseconds. Staging also accepts
`PURCHASE_E2E_STAFF_EMAIL`, `PURCHASE_E2E_EXPECTED_DATABASE_FINGERPRINT`,
`PURCHASE_E2E_LOCKER_CODE` (default `WAW01M`) and `PURCHASE_E2E_TEST_ORDER_CAP`
(default 300). The fixture account allowlist is not configurable through these
caller settings.

### How a test payment completes without a person

The provider documents that its hosted Checkout page has security measures that
prevent automated testing
([Automated testing](https://docs.stripe.com/automated-testing)). The runner
instead creates a card payment method from `tok_visa` and confirms it via
`/v1/payment_pages/<session>/confirm`, the method used by the provider CLI's
`checkout.session.completed` trigger. Before confirming, it checks the test
session ID and that the total matches the fixture price, including any required
delivery. It supplies a delivery address and rate when the session collects
them and accepts provider terms when required. The confirmation endpoint is not
in the public API reference; a provider-side change fails the purchase checks
with the provider's error code and parameter name. Keep the run volume low:
test mode is rate-limited more strictly than live mode
([Testing](https://docs.stripe.com/testing)).

### Production checks

1. `target` — `/api/health` reports production and the pinned database fingerprint.
2. `start <scenario>` and `pay <scenario>` — one run ID covers `digital-course`, `parcel-courier`, `parcel-locker` and `bundle-locker`. The machine key starts each fixed test checkout; the sandbox publishable key completes it. Expected totals are 99.00, 40.99, 37.99 and 136.99 PLN respectively.
3. `paid <scenario>` — polls the return page's public `GET /api/public/checkout/session-status?session_id=…` and the machine-key result. The public response must say `paid`; the own-checkout result must say `paid: true` and include an applied paying receipt (`checkout.session.completed`, or `checkout.session.async_payment_succeeded` when the payment settles after an unpaid completion) whose event ID and type match a stored provider event for that session that records the session as paid.
4. `delivery` — reports `pending_webhooks` for the checkout events; the count is informational, not a pass condition.
5. `api version` — reports the received API version recorded on each checkout receipt (missing versions fail) and the test endpoint's configured version from the provider's Webhook Endpoints API (read only).
6. `refund full` and `refund partial` — use the provider API to refund all of the digital course and 5.00 PLN of the courier parcel. The runner re-reads the test session it paid and refuses an unrelated payment intent. The provider retry key is derived from the run ID and scenario. The own-checkout result must show the expected refund state and amount and an applied `charge.refunded` receipt for that amount.
7. `replay` — reads the confirmed parcel-locker session in API version `2020-03-02` and in the pinned webhook version. It runs both payloads through the local adapter and checks the total, the 12.99 PLN delivery fee and the Polish delivery address. The replay posts nothing to the deployed host.

`pending_webhooks = 0` means the provider stopped retrying, not that the
platform applied the event; the applied state is proven only by the receipt,
which the server writes in the same transaction that applies the event.
An event fetched from the Events API is the provider's stored object, not the
body the endpoint received; the receipt's event id and API version are what
the server recorded on application.
The production refund check proves inbound refund reconciliation (a
provider-side refund reaches the order), NOT the staff refund flow.

#### Not covered by the production runner mode

- The staff refund flow.
- Test-mode coupon refusal.
- Stock movement.
- Fixture provisioning through staff routes.
- Purchase e-mail and invoicing.

### Staging checks and forwarding

The staging runner checks target identity and signs in as fixture staff. It
confirms the workspace (`tenant-acme`) and an owner or admin role, and stops
before writing if four new orders would exceed `PURCHASE_E2E_TEST_ORDER_CAP`
(default 300). It checks that the live slot is empty, configures the test slot
and provisions the rates, product, prices, stock and bundle. It verifies the
specific test-mode coupon refusal. Both InPost rates require a Polish mobile
number: the locker, courier and sales-link bundle checkouts send the fixture
number `+48500000000`, and the digital checkout sends no shipping. For each
purchase the runner checks the paid test order's amount, product lines, delivery
(including the fixture number and locker code where applicable) and sales link,
and confirms that stock did not move. It checks that the run's events
were signature-verified, reads the endpoint's pinned version, and replays the
parcel-locker payment locally as in production. The staging refunds are staff
refunds: the whole digital order and 5.00 PLN of the parcel-locker order. The
runner checks both the order's reconciled refund and the provider refund of the
same payment naming the staff refund job.

### Provider sandbox permissions

Use one provider sandbox **only for this production fixture**, with two
separate restricted `rk_test_` keys and the same sandbox's `pk_test_` key.
The provider keys do not inherit the shop key's workspace/checkout limits.
See the provider's [key permissions reference](https://docs.stripe.com/keys/permissions-reference).

**Deployment key: `SMOKE_PURCHASE_STRIPE_TEST_KEY`.** The reseed configures
webhooks and the server uses this key for checkout sessions and reconciliation.

| Resource (Dashboard) | Level | Permission | Calls it covers |
| --- | --- | --- | --- |
| Webhook Endpoints | Write | `webhook_write` | `POST /v1/webhook_endpoints`, `DELETE /v1/webhook_endpoints/{id}`, `GET /v1/webhook_endpoints` (slot configuration and cleanup) |
| Checkout Sessions | Write | `checkout_session_write` | `POST /v1/checkout/sessions`, `POST /v1/checkout/sessions/{id}/expire` |
| Charges and Refunds | Read | `charge_read` | `GET /v1/refunds`, `GET /v1/refunds/{id}` (refund reconciliation) |
| everything else | None | | |

Studio's permission check reports the coupon, promotion-code and refund-write
permissions as missing for this key. These permissions are not needed here.

**Runner key: `PURCHASE_E2E_PRODUCTION_STRIPE_KEY`.** Only the runner holds
this key; it never reaches the deployed application.

| Resource (Dashboard) | Level | Permission | Calls it covers |
| --- | --- | --- | --- |
| Checkout Sessions | Read | `checkout_session_read` | `GET /v1/checkout/sessions/{id}` |
| Events | Read | `event_read` | `GET /v1/events` |
| Charges and Refunds | Write | `charge_write` | `POST /v1/refunds` (the provider-side refund), `GET /v1/refunds` |
| Webhook Endpoints | Read | `webhook_read` | `GET /v1/webhook_endpoints` (reports the endpoint's API version) |
| everything else | None | | |

The runner key cannot configure webhooks or create Checkout Sessions. The
publishable key completes payment via `POST /v1/payment_methods` with `tok_visa`
and `GET`/`POST /v1/payment_pages/{id}[/confirm]`.

## The smoke tenant

The fixed synthetic fixture is `tenant-acme`, slug `acme`, name `Acme Courses`.
Its creator is `smoke-creator@example.com`, and its member is
`smoke-member@example.com` with access to `product-acme-course` (`Acme Course`).
The passwordless member is `student2@together.dev`; course `course-acme` has one
module and one lesson. These are synthetic identities, not operator mailboxes.

`DEMO_BUNNY_LIBRARY_ID` and `DEMO_BUNNY_VIDEO_ID` are an optional validated pair.
With neither configured the demo lesson keeps its HTML sample and omits video;
a partial pair fails preparation before database writes. Supply both when remote
smoke requires Bunny playback: missing media must fail fixture preparation, not
silently skip `lesson-playback`. In production, seed preparation requires
non-demo `SMOKE_MEMBER_PASSWORD` and `SMOKE_CREATOR_PASSWORD`.

### What is hidden

The tenant is marked by its identity (`SMOKE_TENANT_ID` in
`core/domain/smoke-tenant.ts`), not by a column — no migration, and the marking
travels with the fixture:

- **Tenant directory.** `createTenantDirectory(db, production)` drops it from
  `listAll()`. That is the only cross-tenant enumeration reaching a public
  surface (`/api/health/deep`), so on production the synthetic tenant is neither
  listed nor probed there. The platform exposes no other public tenant listing;
  `GET /api/tenants` returns the caller's own staff workspaces and member communities.
- **Marketing.** On production the marketing SES credential resolver refuses the
  tenant with `broadcasts_disabled`, and every marketing send — campaign
  dispatch, the M2M send API, the send-to-self test — resolves credentials
  before it reaches SES, so none of them can leave the platform. `campaignTick`
  additionally returns an empty, no-op result for the tenant so no campaign is
  even leased. Off production the tenant is an ordinary demo tenant and
  campaigns run.
- **Transactional e-mail.** On production the layered sender routes its messages
  to `createSinkEmailPort`, which logs `[email-sink] to=… subject=…` and drops
  the message. Sends are recorded with the `platform` transport, because no
  tenant integration ran.

### Purchase smoke fixtures and machine key

Set `SMOKE_PURCHASE_STRIPE_TEST_KEY` to an `rk_test_` restricted key from a
sandbox dedicated to the synthetic workspace. The operator reseed seeds two
shipping rates (courier: 15.99 PLN; parcel locker: 12.99 PLN), terms and privacy
URLs, the 25.00 PLN physical product with its active price and 1000 units of
stock, the course VAT rate (23%), and the unlisted parcel-and-course bundle
sales link. It configures only the TEST payment slot through the shared Stripe
configuration path, including provider-managed webhook registration. Without
this variable, the normal smoke seed is unchanged. A malformed key is ignored
with a warning. The reseed response includes `testPayments`: `configured`,
`not-configured`, or `failed`; check this field before running purchases.
A provider refusal is `failed`, and the audit detail names only its error code.

Configuration runs after the reseed transaction commits, so the reseed writes
its `reseed-acme` audit row first with the detail `test payments pending`, then
a second row with `test payments configured` or `test payments failed: <code>`.
A thrown failure while storing the payment secrets removes the new webhook
endpoint and reaches the server error seam: the route answers a bare `internal`
error, and the pending row is the only audit record. The reseeded workspace
stays in place; reseed again once the cause is fixed.

A verified owner of `tenant-acme` issues a shop management key with
`purpose: "purchase-smoke"`, `scopes: []`, `mode: "direct"`, a name and
an absolute expiry no more than 30 days away. The existing owner key-revocation
and purge controls apply. The secret is returned once. Neither issuance nor
renewal is available to machine keys. Issue it signed in as the seeded fixture
owner: authentication checks that the issuer still owns the workspace, and the
reseed re-creates only that owner's grant, so a key issued by another owner
stops authenticating after the next reseed.

The key grants only two routes:

- `POST /api/m2m/shop/purchase-smoke/checkouts`: JSON `{runId, scenario}`;
  scenario is `digital-course`, `parcel-courier`, `parcel-locker`, or
  `bundle-locker`. Returns `{runId, scenario, reference, sessionId, url}`.
- `GET /api/m2m/shop/purchase-smoke/checkouts/:reference/result`: returns
  that key's checkout identity, paid state, refund state, the largest cumulative
  refunded amount among applied refund events, and applied-event receipts
  (received event id, type and API version, application time and observed refund
  amount). A missing version remains null, not an inferred provider version.

All checkouts use the existing synthetic smoke member, TEST mode and fixed
fixtures. Locker scenarios use `WAW01M`. No caller-selected buyer, product,
price, amount, workspace, return URL or payment mode is accepted. A missing test
slot or any configured live slot refuses checkout. The workspace cap is 40
checkouts per UTC day, including pending checkouts; a repeated key/run/scenario
returns the existing checkout rather than creating another. That retry still
needs a valid key, an unchanged test slot and no live slot, but not unchanged
fixture settings or products.

Reseeding preserves existing purchase-purpose keys, revocation state, original
absolute expiry, request and lifecycle audit, rate-limit buckets and checkout
bindings inside the same transaction. It does not mint, extend or un-revoke a
key. Other shop keys are removed. Key mutations and checkout creation serialize
with reseeding. The reseed still removes orders: an old binding is not a fresh
purchase, and its result is unavailable after that order is removed. Use a new
run id after reseeding; retained bindings keep the daily cap from resetting.

Receipts are written in the same transaction that applies a payment or refund
event to that order (a state change, or a larger cumulative refunded amount),
never on signature acceptance or event handling alone. An unpaid completion
writes none; its later asynchronous settlement writes the paying receipt. A late
partial refund after a full refund and a duplicate full refund produce no new
receipt.
A provider refund tests
inbound refund reconciliation, not staff refund authorization or dispatch.
The runner needs a separate restricted provider key from this same exclusive
sandbox, without webhook-configuration permissions. It does not receive the
operator secret or server configuration credential.

### Reseeding the smoke tenant

`POST /api/internal/reseed-acme`, authenticated by the
`x-scheduler-operator-secret` header, wipes and re-applies **only**
`tenant-acme`. Calling it changes fixture data; it is not a read-only probe.

The header is matched against `OPERATOR_SECRET`, the one name every environment
uses for the internal operator routes. `PROD_OPERATOR_SECRET`,
`STAGING_OPERATOR_SECRET`, `CRON_SECRET` and `EMAIL_DISPATCH_SECRET` are still
accepted, in that order, so a deployment can be migrated without downtime; all
four are deprecated and exist only until every environment sets `OPERATOR_SECRET`.
A deployment that gives its smoke runner a separate operator secret can rotate it
without touching the secret its scheduled jobs authenticate with.

The run is transactional, takes the same class of advisory lock as the full
reseed, and writes a `reseed-acme` row into `platform_audit_events`. Unlike
`POST /api/platform/data-reset` it is allowed on production by design — the
tenant is synthetic — so it deliberately skips `productionResetRefusal`. The
fingerprint guard still protects the full reset. Three checks stand in its place
and refuse the run with a `conflict` error carrying the reason:

- `tenant-acme` exists under a slug other than `acme`;
- `tenant-acme` has any member whose e-mail is neither on `@together.dev` nor
  one of the two smoke accounts;
- `tenant-acme` holds a marketing consent from an address outside that same set
  — a public surface the fixture never uses, so the row belongs to a real person
  and its consent evidence must not be wiped.

Alongside those refusals, note what the run rewrites beyond the tenant: the wipe
is tenant-scoped, but the re-seed is not entirely. `user` and `account` carry no
tenant column, so re-creating the fixture resets the password and timestamps of
the global rows of both smoke accounts,
`smoke-creator@example.com` and
`smoke-member@example.com`. Both are synthetic fixture addresses
the guard allow-lists, so no real person's credential is in reach — but the run
is "only `tenant-acme`" in the tenant-scoped tables, not in the auth tables.

The script decides whether it is writing to production from the process
environment **and** from the fingerprint of `DATABASE_URL` against
`PRODUCTION_DATABASE_FINGERPRINT`, so an operator laptop with no `NODE_ENV` set
still cannot write the demo password to the production database. On any other
database both passwords may be omitted and the demo password is used.
`pnpm run db:seed` uses the same test and refuses outright, because the full
demo fixture has no business on production.

## Alert gate algorithm

The reusable gate starts observe-only until a monitor and each check have been
green in that environment. A page requires a transition from green or a changed
failing set; repeated identical failures do not page again. A green recovery
closes an outstanding page.

`.github/actions/alert-gate` is the single place that decides. Each monitor hands
it the failing set and the full inventory of checks the run measured; the action
reads the workflow's previous completed run through the Actions API, tries to
restore the last recorded state, and outputs `should_page`, `recovered`,
`observe_only`, `pageable` and `reason`. The SMS steps are gated on those outputs
and on nothing else.

Only a check with a real result is measured. Callers hand the gate the
checks their log reports as `ok` or `failed`. A `skipped` or `warning` check has
no pass or fail result, so it neither clears nor pages and stays observe-only
until it passes on that environment.

State travels between runs as one workflow artifact per monitor and environment,
`alert-gate-<workflow>-<environment>`, holding a format version, whether the
monitor has ever been green, whether a page is still outstanding, the failing set
that was last paged for, and the names cleared to page (every check that has been
green here at least once). The artifact is overwritten by every run that records
state and kept for the repository's artifact retention period.

Clearances recorded before the format version existed are dropped on the first
green run that reads them: that run keeps only the checks that passed in it and
records the current version. A check that run did not measure is observe-only
again until it passes. Until that green run, a red run decides with the recorded
clearances and keeps the state in its old format.

If the artifact list answers and its newest entries hold no unexpired state, the
gate starts in observe-only. If it reads the recorded state, it uses it and records the next
state. The gate checks the downloaded archive against the digest GitHub reports
for the artifact and holds if they differ or it cannot compute the digest. If
GitHub reports no usable digest, the gate skips the comparison.

The gate treats the recorded state as damaged only if the archive cannot be
unpacked because it is malformed, truncated or uses an unsupported format, or
if `state.json` is missing or does not contain a JSON object. It warns, replaces
the damaged state and starts in observe-only. Any other failure to unpack the
archive, such as a full disk, makes the gate hold. The gate also holds when the
list call or download fails, or when reading the extracted file fails for a
reason other than a missing file. On hold, it warns in the log and summary and
sends no SMS. If every read fails (for example, the token cannot list artifacts),
every run stays on hold and warns.

A hold records nothing. A green result seen only during a hold does not arm the
monitor or clear a check to page. If an armed monitor still has pageable failures
on the first run that can read the state again, it pages if that failing set
changed from the recorded set, not from the held run.

A hold preserves the recorded state for as long as the artifact is retained. If
the hold outlasts the repository's artifact retention period, it does not end by
itself. The gate starts again in observe-only on the first run whose list call
succeeds and finds no unexpired state. Any outstanding page gets no `RECOVERED`
SMS. An expired, deleted or damaged artifact has always had this effect. It is a
limit of storing the state in an artifact, not a change to the alerting doctrine.

A run that was skipped or died before its checks also leaves the recorded failing
set untouched — an intervening skipped run cannot turn a still-unchanged failure
back into a page.

The decision itself is `app/scripts/alert-gate.ts` — a pure function with no
dependencies, run by the composite action under Node's own type stripping and
unit-tested in `app/scripts/alert-gate.test.ts`. The workflow wiring is asserted
in `app/config-regression/alert-gate-action.test.ts`, which fails when any SMS
step in the monitors is conditioned on anything other than the gate.
