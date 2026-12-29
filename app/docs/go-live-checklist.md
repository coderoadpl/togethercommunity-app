# Go-live checklist

This checklist is for the owner performing the production launch. Complete every
owner action and pre-launch verification against the production configuration or
the named staging environment.

### 1. Magic-link exposure

**STATUS:** done

Magic-link exposure fails closed at boot. `AUTH_DEV_EXPOSE_MAGIC_LINKS` defaults
to `false` (`envSchema` in `apps/server/src/env.ts`), and every environment
except local development rejects `true`. Local development means `NODE_ENV`
other than `production` with `APP_ENV` unset, empty or `development`
(`isLocalDevelopmentEnvironment` in `apps/server/src/env.ts`), so staging and
preview refuse to boot with the flag on. In local development the auth adapter
writes issued links to `dev_magic_links` (`adapters/auth/create-auth.ts`), the
dev magic-link endpoint returns them (`apps/server/src/internal-app.ts`), and
the simulated-purchase response includes the issued link
(`apps/server/src/internal-app.ts`).

Verify the deployed environment has `AUTH_DEV_EXPOSE_MAGIC_LINKS` unset or set
to `false`.

### 2. Dev and simulation endpoints

**STATUS:** done

Simulation endpoints fail closed at boot and are mounted only in local
development. `SIMULATED_PAYMENTS` defaults to `false` (`envSchema` in
`apps/server/src/env.ts`) and is rejected outside local development;
`selectDevEndpoints` (`apps/server/src/composition.ts`) additionally forces both
dev flags off whenever the process is not a local development one, so no
`/api/dev/*` route is registered on production, staging or preview. The
resulting flag gates the complete `/api/dev/*` block, including purchase, grant,
magic-link, e-mail, and subscription-cycle simulation endpoints
(`apps/server/src/internal-app.ts`).

Verify the deployed environment has `SIMULATED_PAYMENTS` unset or set to
`false`.

### 3. Tenant self-signup

**STATUS:** done

`TENANT_CREATION=open` is interpreted as `bootstrap` in production
(`apps/server/src/composition.ts`). In bootstrap mode, the tenant
creation use-case allows the first workspace only while the tenant store is
empty and rejects later attempts (`tenantCreationPolicy` in
`core/server/usecases/create-tenant.ts`).
The repository also makes the first-workspace write atomic, so concurrent
requests cannot create a second workspace.

For a new installation, verify the first workspace can be created exactly once,
then set `TENANT_CREATION=closed` for steady state. For an installation that is
provisioned before launch, set it to `closed` before the first production boot.

### 4. Secrets that must not stay at development defaults

**STATUS:** owner-action

Production boot rejects development defaults for `BETTER_AUTH_SECRET`,
`SECRETS_MASTER_KEY`, `EMAIL_DISPATCH_SECRET`, `MARKETING_TICK_SECRET`, and
`CRON_SECRET` (`envSchema` in `apps/server/src/env.ts`).

Set `OPERATOR_SECRET` too: it is the one name every environment uses for the
internal operator routes the workflows call, and the per-environment names it
falls back to are deprecated.

Generate and set every secret before deployment. Generate the master key with:

```sh
openssl rand -base64 32
```

Set `SECRETS_MASTER_KEY` before storing any Stripe, SES, Bunny, or S3 tenant
secret. Rotating it later requires re-encrypting `tenant_secrets`, and the
repository has no rotation tool.

### 5. Stripe payment provider

**STATUS:** enforced-by-env-schema

Production boot rejects every `PAYMENT_PROVIDER` value except `stripe`. The
fake adapter remains available outside production for local and staging use.

**OWNER ACTION:** Confirm that the production runtime carries
`PAYMENT_PROVIDER=stripe`. The packaged Kubernetes production manifests set it (see the
[Kubernetes environment contract](kubernetes.md#environment)); any override is
applied through the operator's deployment configuration.

Open **Integrations → Payments** and save an `rk_live_…` restricted key with write
access to Checkout Sessions, Coupons, Promotion Codes, Subscriptions, Webhook
Endpoints, and Charges and Refunds (`charge_write`), plus read access to Invoices
(`invoice_read`). When cross-border VAT decisions or invoice previews are needed,
also grant PaymentIntents (read) and ensure Charges (read) is available under the
Charges and Refunds write grant. The card-country reader retrieves the payment
intent with `latest_charge` expanded; it makes no separate Charges request. With
cross-border VAT off, no stored decision and no continuing destination-taxation
choice covering the order, invoice handling does not call that reader. Existing
pending decisions and a continuing choice can still need it after the switch is
off. A completed stored decision is reused without a new card-country read.
These conditional read permissions are not tested by **Check key permissions**;
see [card-country evidence](cross-border-vat.md#how-together-applies-the-rules).
Do not request or save a publishable key for go-live:
inline checkout is limited to local development and automated tests, and server
environment validation refuses its flag on every deployment. SetupIntents write
access is needed only for that local inline key-pair check, not for hosted
checkout. The permission probe includes an Invoices (read) row, which must be `ok`. The refund permission lets Together return the
payment automatically when an order is cancelled because the
goods sold out before the payment arrived. **Check key permissions** reports
the refund permission definitively: the Charges and Refunds row is `ok` when the
key has it and `missing` when it does not; an `error` row means Stripe gave
another answer, so run the check again. Every row, refund included, must be `ok`
(`allOk` is `true`) before go-live; without the refund permission the first
sold-out refund is blocked with a staff
alert. The live card refuses `rk_test_…` keys; a sandbox key belongs
to the separate test-mode card described in the
[payments guide](payments.md). Alternatively, configure a headless deployment
with the CLI. Together registers the webhook and stores its signing secret. The
webhook URL is on the tenant platform host:
`https://<slug>.<APP_BASE_DOMAIN>/api/webhooks/stripe/<tenantId>`. In
single-tenant deployments it stays on `APP_BASE_URL`. If a webhook was
registered manually with another URL, update it in the Stripe Dashboard before
accepting payments. Then run:

```sh
pnpm --silent run cli --tenant <slug> stripe configure rk_live_…
pnpm --silent run cli --tenant <slug> stripe test-connection
```

**OWNER ACTION:** In the workspace's Stripe Dashboard open **Settings → Business
→ Public details** and set **Terms of service** to the workspace terms URL, in
live mode and again in test mode. Stripe needs it to collect the terms on the
checkout; without it the Together page still sells, but asks for the terms on
the page instead (see
[Payments](payments.md#stripe-accounts-without-a-dashboard-terms-url)).

A deployment that already stores an `rk_test_…` key in the live slot keeps
serving Studio but cannot start a checkout. Move that key to the test-mode card
and save a live key here before accepting payments.

Complete item 11 before accepting payments.

#### Configured-price repair cutover

Before accepting new purchases, configure an active, non-imported product price
for every sellable product. An intentionally free product needs an explicit
zero price; the legacy product amount is not a configured price. Use the
read-only [unpriced-product inventory](predeploy-unpriced-products.sql) before
cutover and the read-only [stale-session inventory](open-stale-sessions.sql)
afterward; cross-check its results with the provider's session status.
Adding a configured price before deployment does not rescue sessions opened
before that price existed: expire those sessions and start a new checkout.
After a demo reseed, wait one minute before a test purchase because seeded price
creation timestamps can be a few seconds in the future.

After the last old application instance stops, inventory its open provider
sessions immediately. Expire invalid sessions and ask their buyers to start a
new checkout. Include both stale positive product amounts and zero product
amounts with paid delivery; a positive order total does not prove that the
products were correctly priced. Catalogue price changes do not universally
expire already open sessions. Observe the longest old-session expiry window,
delayed settlements and webhook retries as well as the cutover itself.

Every product line in a stored checkout snapshot must match a non-imported
configured price in the same workspace, for that product and currency, including
its quantity and pre-discount gross amount. The price row must have existed when
the snapshot was captured. A recorded price ID can prove a valid original quote
even after that price is deactivated and replaced: the buyer keeps that quoted
price, not the current replacement price. Old lines without a price ID need an
unambiguous matching active price, or a matching price ID recovered from the
single-product checkout metadata. A stale or synthetic amount that was never
configured is refused, even if it matches the snapshot and provider total.
Fully discounted configured products and intentional configured zero prices
remain valid, including a separate delivery charge. Paid historical events
without a stored snapshot retain a separate provider-amount compatibility path;
that path is not configured-price evidence.

**OWNER ACTION:** Reconcile every configured-price refusal with the provider's
payment status. A provider can collect payment before the webhook refuses a
stale session. This refusal does not create its order, access grants or coupon
redemption, and does not automatically refund the payment. Expire still-open
invalid sessions and manually refund paid refused sessions through the provider.
Search webhook validation logs for `Checkout does not match its configured
prices`, `Checkout requires configured price evidence`, and
`Stripe checkout metadata references an unknown price` (a single-product
checkout's price row may have been removed). An event retry does not repair an
invalid quote. Do not silently rewrite the captured amount or invent a historical
price row to make it pass. Rolling back reopens the original
price-integrity defect.

### 6. Production e-mail provider

**STATUS:** enforced-by-env-schema

Production boot rejects the default `EMAIL_PROVIDER=dev` and requires `ses` or
`smtp`. The selected real provider also requires `EMAIL_FROM`.

**OWNER ACTION:** Set `EMAIL_PROVIDER=ses` or `EMAIL_PROVIDER=smtp` and set
`EMAIL_FROM` in the production runtime configuration through the operator's
deployment configuration.

Send a transactional test message from the production deployment.

Queued messages leave the outbox only when something drains it. The packaged
Kubernetes app configuration sets `NODE_BACKGROUND_TICKERS_ENABLED=false`, so
production relies on Kubernetes CronJobs; the packaged Kubernetes production
manifests suspend those jobs until operator activation. Verify that the CronJobs are
active in the cluster and confirm that a test message reaches the inbox
rather than staying queued. The
[scheduled-endpoint contract](kubernetes.md#scheduled-endpoints) describes
`GET /api/internal/dispatch-email` and its `Authorization: Bearer $CRON_SECRET`
authentication. Vercel's `vercel.json` cron configuration is not proof that the
production scheduler is running.

### 7. Secure cookies

**STATUS:** enforced-by-env-schema

Production boot rejects the default `SECURE_COOKIES=false` and requires `true`.

**OWNER ACTION:** Confirm that the production runtime carries
`SECURE_COOKIES=true`. The packaged Kubernetes app configuration sets it; any
override is applied through the operator's deployment configuration.

Sign in on the production origin, open the browser developer tools, and confirm
the session cookie has `Secure`, `HttpOnly`, and `SameSite=Lax`.

### 8. Secrets rotation, including the legacy AWS key

**STATUS:** owner-action

A read-capable AWS key carried over from a previous platform may sit in the
development database of an imported tenant as `s3.accessKeyId` and
`s3.secretAccessKey`. The SigV4 presigner consumes those
secrets through `core/server/usecases/lesson-media.ts` and
`adapters/storage/s3.ts`.

Create a fresh IAM user for the media bucket and store it on the production
tenant through the storage flow, which probes the connection before saving:

```sh
pnpm --silent run cli --tenant <slug> storage configure --provider aws_s3 \
  --endpoint https://s3.<region>.amazonaws.com --region <region> \
  --bucket <bucket> --access-key-id '<id>' --secret-access-key '<secret>'
```

The generic `tenant-secret set` command rejects every `s3.*` key, so storage
credentials always pass the probe first — the key needs write, read and delete
on one scratch object, not only `s3:GetObject`. Endpoint, region, bucket and
both keys end up in the single encrypted `s3.configuration` secret, which also
backs imported lesson media playback when the legacy pair is absent.

Deactivate and then delete the legacy key in IAM. Delete the development copy
with:

```sh
pnpm --silent run cli --tenant <slug> tenant-secret delete s3.accessKeyId
pnpm --silent run cli --tenant <slug> tenant-secret delete s3.secretAccessKey
```

Deletion is implemented in `apps/cli/src/main.ts` (`tenant-secret delete`). Open an imported
PDF lesson as a member to verify the replacement. Rotate
`stripe.restrictedKey`, `stripe.webhookSecret`, `ses.*`, and `bunny.*` in the
same pass if they were ever copied into development.

### 9. Tokenized e-mail unsubscribe

**STATUS:** done

Every send mints an opaque token from 24 random bytes (`tokens.nextToken` in
`apps/server/src/composition.ts`). Tokens are stored per send with a unique
index in `unsubscribe_tokens` (`unsubscribeTokens` in `adapters/db/app-schema.ts`)
and issued for broadcasts and test sends (`enqueueMarketingMessagesExecution`
and `testSendCampaignToSelf` in `core/server/usecases/marketing-email.ts`).
Links use `<workspace origin>/u/<token>`, where the workspace origin is the
workspace's earliest verified custom domain or, without one, its own subdomain of
the platform's base domain, or `APP_BASE_URL` itself in single-tenant mode (`unsubscribeBaseUrl` in
`apps/server/src/composition.ts`, `resolveTenantOrigin` in
`core/server/tenant-url.ts`); a workspace on a custom domain therefore gets
links on that host, not on `APP_BASE_URL`. Messages carry both one-click unsubscribe
headers (`canonicalMarketingHeaders` in `core/domain/marketing-email.ts`).
Consumption marks `used_at` (`UnsubscribeTokenRepository.consume` in
`core/server/ports.ts`, `unsubscribeOneClick` in
`core/server/usecases/marketing-email.ts`). No address appears in the URL.

Verify once in production by sending a campaign to a controlled Gmail address.
Gmail's native one-click control (`POST /u/:token`) and the preference page's
Unsubscribe button (`POST /u/:token/confirm`) withdraw only the consent named by
the production token's `consent:<id>` scope (`unsubscribeOneClick` in
`core/server/usecases/marketing-email.ts`, routes in
`apps/server/src/marketing-routes.ts`). For each action, verify that the latest
consent projection is withdrawn:

```sql
select definition_id, status, occurred_at
from marketing_consents
where email = lower(trim('<controlled-address>'))
order by occurred_at desc, id desc
limit 1;
```

The row must have `status = 'withdrawn'` for the campaign's consent definition.
For a campaign send, the `email_events` lifecycle also records
`mail_kind = 'marketing'` and `type = 'unsubscribed'`. Neither action writes a
suppression row for a production consent-scoped token.

Then open the preference page and use Unsubscribe from all marketing emails.
That button is the separate `/u/:token/all` path and writes
`unsubscribe_global` unconditionally (`POST /u/:token/all` in
`apps/server/src/marketing-routes.ts`, `unsubscribeAllMarketing` in
`core/server/usecases/marketing-email.ts`, the form in
`apps/server/src/public-marketing-pages.ts`). Verify it with:

```sql
select email, reason
from suppressions
where email = '<controlled-address>'
  and reason = 'unsubscribe_global';
```

This query must return the controlled address. Its plaintext `email` predicate
is valid only for unsubscribe suppressions. Erasure suppressions store
`email = null` and only `email_hmac` (`createMemberErasureRepository` in
`adapters/db/repositories.ts`).

### 10. Rate limiting

**STATUS:** done; edge control remains owner-action

The only request limiter is Better Auth's built-in limiter. Custom rules allow
20 requests per 60 seconds for `/sign-in/magic-link`,
`/request-password-reset`, `/magic-link/verify`, and `/sign-in/email`
(`adapters/auth/create-auth.ts`). Its windows use database storage, backed by
`rate_limit`, so restarts and concurrent serverless instances share buckets.
The auth edge discards client-supplied forwarding input. Set
`AUTH_TRUSTED_PROXY_HEADER=direct` when Node receives traffic directly; the
socket peer is then authoritative. The shipped Caddy configuration overwrites
`X-Forwarded-For`, so its sanctioned value is `x-forwarded-for`. Other
production reverse proxies must overwrite the selected header. Vercel
deployments use the platform-written `x-vercel-forwarded-for` header.

Unauthenticated write routes carry a second application limiter: fixed windows
in `rate_limit_buckets`, keyed by scope and subject and claimed with one upsert
per request (`core/server/usecases/public-rate-limit.ts`,
`apps/server/src/public-rate-limit.ts`). Checkout session creation, sales-link
checkout (`POST /api/public/sales-links/:slug/checkout`), coupon validation,
survey submissions (`POST /api/public/surveys/:slug/submit`), the marketing
unsubscribe, preference and double opt-in confirmation forms and Meta
conversion consent decisions (`POST /api/public/meta-capi/consent`) spend the
`public-write:ip` and
`public-write:tenant` windows: 30 requests per minute per client address and
300 per minute per resolved tenant; magic-link,
password-reset, sign-up and verification requests share that per-address budget
and allow 5 per ten minutes per e-mail address. The direct offer page's coupon
preview spends its own `coupon-preview:ip` and `coupon-preview:tenant` windows
with the same 30-per-minute-per-address and 300-per-minute-per-tenant budgets
(they reuse the public-write limits), so an exhausted preview budget hides the
discount line but never blocks checkout. The sign-in method lookup
(`/api/public/auth-resolve`) spends its own `auth-resolve:ip` and
`auth-resolve:tenant` windows — 60 per minute per client address and 1000 per
minute per resolved tenant — so a shared address exhausting the lookup cannot
block checkout. The sign-in IP default preserves that 60-request budget for
visitors sharing a NAT address.
Sign-in lookups, magic links and password attempts also spend separate
`sign-in:<method>:ip` and `sign-in:<method>:email` buckets. Production defaults
are 60 per minute per IP and 10 per ten minutes per normalized email hash;
magic links use only the existing `auth-link:email` budget of 5 per ten minutes.
The existing 30/min public-write IP budget also applies to magic links, and the
authentication provider retains its password sign-in limits. The new budgets
are configurable with `PUBLIC_RATE_LIMIT_SIGN_IN_PER_IP_PER_MINUTE` and
`PUBLIC_RATE_LIMIT_SIGN_IN_PER_EMAIL_PER_10_MINUTES`.
Image requests the built-in storefront answers itself (`GET` and `HEAD` of the paths
in [Stored images](shop.md#stored-images)) spend `storefront-image:ip`, 600 per five
minutes per client address; redirects and other paths under `/shop/images/` do not.
The bucket has its own count but takes its limit from
`PUBLIC_RATE_LIMIT_CHECKOUT_STATUS_PER_IP_PER_5_MINUTES`.
The existing six limits are configurable
(`PUBLIC_RATE_LIMIT_WRITES_PER_IP_PER_MINUTE`,
`PUBLIC_RATE_LIMIT_WRITES_PER_TENANT_PER_MINUTE`,
`PUBLIC_RATE_LIMIT_AUTH_LINKS_PER_EMAIL_PER_10_MINUTES`,
`PUBLIC_RATE_LIMIT_AUTH_RESOLVES_PER_IP_PER_MINUTE`,
`PUBLIC_RATE_LIMIT_AUTH_RESOLVES_PER_TENANT_PER_MINUTE`,
`PUBLIC_RATE_LIMIT_DEEP_HEALTH_PER_IP_PER_MINUTE`), relax outside
production so the end-to-end suites are unaffected, and switch off per bucket
at `0`. Rejections answer `429` with `Retry-After`, and the KSeF
dispatch run deletes expired windows.

`marketing_throttle_buckets` remains a per-tenant SES sending budget rather
than a request limiter (`marketingThrottleBuckets` in `adapters/db/app-schema.ts`).

Before launch, add an edge or WAF rule in front of `/api/auth/*` and
`POST /api/public/auth-resolve`. The durable application limiter is defense in
depth and does not replace the launch edge control.

`POST /api/public/auth-resolve` answers CORS only to the platform host, the
tenant subdomains of `APP_BASE_DOMAIN` and the `custom` `tenant_domains` rows
already marked verified (`apps/server/src/tenant-cors.ts`). A preflight from any
other origin answers `403` and no response ever carries a wildcard
`Access-Control-Allow-Origin`, so pointing a new custom domain at Together also
requires verifying it before a browser on that domain can read the lookup.

### 11. Real Stripe verification runbook

**STATUS:** pre-launch-verify

Only `PAYMENT_PROVIDER=fake` has been exercised end to end. Steps a-i below use
Stripe test clocks and test cards, which only exist against a Stripe test-mode
account; run them with `PAYMENT_PROVIDER=stripe` on staging through the
[test-mode card](payments.md#test-mode-for-staff) (an `rk_test_…` key) and its
`?mode=test` endpoint. Because a test-mode purchase does not unlock member
access, does not send a fulfillment e-mail, and is excluded from sales lists,
exports and invoicing, adjust each step's expectation accordingly — the
lettered steps verify Stripe signature handling, event correlation and
subscription-lifecycle mechanics, not the live money path.

Afterward, repeat step a (a real purchase) and step d (a refund) once more
against **production** with an `rk_live_…` key saved in the **live** card and a
1 PLN product — the live card refuses an `rk_test_…` key, so this repeat is
the only way to confirm the actual member, grant, paid order and fulfillment
e-mail. Steps b, c, e, f and g depend on Stripe test clocks and decline/dispute
test cards that do not exist in live mode, so they are not repeated live.

Save the restricted key through **Integrations → Payments** or `stripe configure`.
Confirm that the panel shows the expected test/live badge and that Stripe
contains the generated tenant endpoint on the tenant platform host. If Stripe
already contains a manually registered endpoint on another URL, update that URL
in the Stripe Dashboard. Together enables exactly
`checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`,
`customer.subscription.updated`, `customer.subscription.deleted`,
`charge.refunded`, and `charge.dispute.created`
(`core/server/usecases/stripe-webhook.ts`).

Confirm credentials with:

```sh
pnpm --silent run cli --tenant <slug> stripe test-connection
```

The command creates and immediately expires a session
(`stripe test-connection` in `apps/cli/src/main.ts`,
`core/server/usecases/provider-diagnostics.ts`).

Use real signed Stripe deliveries. Do not use `stripe deliver-webhook`, which
uses the CLI's own signer (`apps/cli/src/main.ts`).

a. Buy a subscription product with card `4242 4242 4242 4242`. Confirm a member,
grant, paid order, fulfillment e-mail, and a webhook 2xx in Stripe.

b. Advance a Stripe test clock until `invoice.paid`. Confirm a renewed period
and a second paid order (`core/server/usecases/stripe-webhook.ts`).

c. Force a renewal failure with card `4000 0000 0000 0341`. Confirm the
subscription becomes `past_due` and the order becomes `failed`
(`failSubscriptionPayment` in `core/server/usecases/subscription-lifecycle.ts`).

d. Refund the charge in Stripe. Confirm the order becomes `refunded` and the
grant is revoked when no other paid access remains
(`core/server/usecases/stripe-webhook.ts`).

e. Open a dispute with card `4000 0000 0000 0259`. Confirm
`charge.dispute.created` follows the same adjustment path.

f. Cancel the subscription at period end in Stripe. Confirm the grant expiry
drops to the reported `current_period_end` with no retry grace, and that
`customer.subscription.deleted` then makes the local row `canceled` while
keeping that expiry. Cancel another subscription immediately and confirm the
grant expiry drops to Stripe's reported `ended_at` rather than the later
`current_period_end` (`core/server/usecases/subscription-lifecycle.ts`,
`syncGrantToSubscription`).

g. Remove that member in the staff panel. Confirm the Stripe subscription is
immediately canceled, `subscriptionCancellations` reports `canceled`, and a
later test-clock tick does not revive access.

h. Change one byte in a payload and replay it. Confirm HTTP 400 with no state
change (`adapters/payment/stripe.ts`, `apps/server/src/public-app.ts`,
`core/contract/http-status.ts`). Redeliver an already processed
event from Stripe and confirm `processed=false` with no duplicate order
(`core/server/usecases/stripe-webhook.ts`,
`stripeWebhookEvents` in `adapters/db/app-schema.ts`).

i. After the run, execute the SQL in item 15 and call
`GET /api/orders/reconciliation`
(`listPaidOrdersWithoutGrant` in `core/server/usecases/order-reconciliation.ts`).

### 12. Bunny token authentication

**STATUS:** pre-launch-verify

Signing activates only when the tenant stores `bunny.securityKey`.
`getPlayableLesson` (`core/server/usecases/lesson-media.ts`) resolves the key
and appends `token` and `expires` with a one-hour lifetime
(`BUNNY_EMBED_URL_TTL_SECONDS` in `core/server/usecases/lesson-media.ts`). The
HMAC implementation is in `adapters/crypto/bunny-token-signer.ts`.

For every production tenant with `bunny.securityKey`, open Bunny dashboard,
then Stream, the library, Security, and Token Authentication. Enable Token
Authentication. Request an embed URL, remove its query string, and confirm
Bunny rejects the unsigned URL. If no production tenant stores the key, mark
this item not applicable rather than done.

### 13. Dev sink purge

**STATUS:** done

PR #21 shipped in commits `2b7ce55` and `3b79a22`, merged as `544b489`.
`createDevSinkPurge` deletes both sink tables (`adapters/db/repositories.ts`).
Node startup runs it once outside tests (`apps/server/src/entry.node.ts`), while
`selectDevSinkPurge` returns no capability in production
(`apps/server/src/composition.ts`).

`apps/server/src/entry.vercel.ts` has no purge step. This matches the production
guard, but a non-production Vercel deployment never purges its sinks. The sinks
are written only when items 1 or 6 are misconfigured.

Verify once on the production database:

```sql
select count(*) from dev_emails;
select count(*) from dev_magic_links;
```

Both results must be zero.

### 14. Demo credentials

**STATUS:** owner-action

The seed creates `creator@together.dev` and
`kontakt+smoke-creator@togethercommunity.app` with `demo-password-15` (`adapters/db/seed.ts:62`; applied on creation at
`adapters/db/seed.ts:127` and converged for existing local fixtures at
`adapters/db/seed.ts:129`; `CLAUDE.md`). Kubernetes staging is
[seeded by an operator](staging.md#seeding); from the first release that reads
`DEPLOYMENT_EXPOSURE`, each reseed removes the credentials that accept the demo
password. On a
serverless deployment of the `staging` branch built through `vercel-build`, the
build runs migrations, checks for seed markers, and
applies `db:seed` only when those markers are absent. Existing seeded staging
data is left in place; Kubernetes production releases follow the
[signed release workflow](promotion.md#runbook) with migrations separate from
the image build and no demo seed step.

Never point `db:seed` or `db:reseed` at the production `DATABASE_URL`. Verify:

```sql
select email
from "user"
where email like '%@together.dev';
```

The query must return no rows (`user` table in `adapters/db/auth-schema.ts`).

### 15. Provider-side subscription cancel on member removal

**STATUS:** done

Member removal now cancels Stripe subscriptions before pseudonymization in
[`core/server/usecases/members.ts`](../core/server/usecases/members.ts). The
Stripe adapter performs immediate provider cancellation and treats missing or
already canceled subscriptions as settled
([`adapters/payment/stripe.ts`](../adapters/payment/stripe.ts)). The retention
and retry behavior is documented in
[`docs/member-erasure.md`](member-erasure.md).

Cancellation failures do not block erasure. The response includes
`subscriptionCancellations`, the server logs failures with the
`[member-removal]` prefix, and the staff panel names provider subscription IDs
that returned `failed`. These records are not durable by themselves: the server
uses `process.stderr.write` for a short-retention runtime log, the response is
seen once, and the panel warning is transient component state overwritten by
the next successful removal (`apps/server/src/composition.ts`,
`apps/web/src/features/home/members/MembersPanel.tsx`). Before launch,
configure a log drain and alert for `[member-removal]`, and capture failures from
the response array or panel warning when they occur.

Before launch, also alert on `[stripe-webhook] ignored ... reason=ownership conflict`,
on `[payment-webhook-rejected]` (a paid checkout that could not be recorded) and on
`[stripe-webhook] could not record outcome` (a failed write of that record or its
resolution), and follow the recovery steps in [`docs/payments.md`](payments.md).

The `already_canceled` outcome is also an operational risk. The Stripe adapter
maps `resource_missing` and every 404 to that outcome, although either can mean
a stale subscription ID or credentials for the wrong Stripe account, and the
staff panel warns only for `failed` (`adapters/payment/stripe.ts`,
`apps/web/src/features/home/members/MembersPanel.tsx`). Surface
`already_canceled` provider IDs in the staff panel too and check them directly
in the intended Stripe account.

Re-running the same removal is the retry. The flow ignores local subscription
status, so tombstoned members and locally canceled rows are retried. The
cancel-before-pseudonymize path is unreachable through `pnpm run smoke`: smoke
uses the fake adapter and never removes the created member
(`adapters/payment/fake.ts`, `scripts/smoke.ts`). Item 11g is the
only execution of this path before launch and must not be skipped.

Run this periodic safety-net query:

```sql
select s.id, s.provider_subscription_id, s.member_id
from member_subscriptions s
join members m on m.id = s.member_id and m.tenant_id = s.tenant_id
where m.deleted_at is not null
  and s.provider = 'stripe'
  and s.provider_subscription_id is not null;
```

The query has no provider-cancellation completion discriminator and grows with
every erased member, because local erasure marks every subscription canceled
regardless of the provider result. It is not a worklist. Use the response array,
panel warning, and `[member-removal]` alert as the primary failure signals; use
this SQL periodically to catch missed signals. For every row, check whether the
subscription is still active in Stripe. If it is, re-run member removal. This
reconcile pass must complete before the next billing cycle.

If provider cancellation fails and a late `invoice.paid` arrives:

- the erased member continues to be charged;
- the webhook flips the local subscription from `canceled` back to `active`,
  undoing the erasure transaction's local cancel;
- it creates or renews the product grant for the tombstoned member; and
- it appends a new paid order after the erasure date with the retained company
  name, address, postal code, city, and NIP copied from the previous order.

The webhook finds the unchanged `provider_subscription_id`, sources billing
from `previousOrder?.billing`, and calls `renewSubscriptionPeriod`
(`core/server/usecases/stripe-webhook.ts`,
`core/server/usecases/subscription-lifecycle.ts`,
`core/domain/commerce.ts`). The member row remains tombstoned and its auth
user remains severed, so nobody can log in with the restored grant. Because the
grant is restored, `listPaidOrdersWithoutGrant` remains empty and does not
surface the incident.

Durable retry scheduling, cancel-at-period-end or refund policy, Stripe customer
deletion, and self-service member deletion are outside this change. Production
guards for payment, e-mail, and secure-cookie defaults remain the owner actions
in items 5 through 7. Other audited backlog items remain in the
post-convergence backlog (owner's private archive) and are not added to this
launch checklist.

### 16. Production branch and approval wall

**STATUS:** owner-action

The release topology targets an owner-approved `staging` to `main` pull
request, but repository files do not prove that wall is live. `main` is the
default and production branch; `staging` is the integration trunk where feature
pull requests merge. Later on 2026-08-04, this model was
switched to the platform's
default convention precisely because the previous inverted model (`main` as
staging and `production` as production) fought the hosting and database
integrations, which assume the default branch is production.

The earlier 2026-08-04 warning remains relevant history: the remote then had no
`production` branch and no ruleset, so the former target wall was not live.
GitHub enforces rulesets and branch protection on public repositories on the
Free plan, but the requirement remains procedural until the owner configures
the new wall; an agent must not be described as technically unable to approve
or release its own work.

Before launch, create `staging` from the owner-approved `main` commit. Protect
`staging` so ordinary work merges through reviewed pull requests, and protect
`main` so production changes require a pull request from `staging`, independent
owner approval, and the required CI checks. `.github/workflows/ci.yml` triggers
on both `staging` and `main`, so feature and promotion pull requests produce the
required statuses. Disallow direct pushes, force pushes, deletion, and
unreviewed bypasses. The legacy `production` branch is not a deployment or
promotion target. Inspect the live rules through the GitHub UI or API and
record them, the approving owner, promotion pull request, `staging` SHA, and
resulting `main` SHA in the launch record.

Until those steps are complete, do not claim an enforced production-promotion
wall. Any rehearsal remains subject to the documented owner-approval procedure
and does not satisfy the SIL-3-shaped launch requirement by itself. The target
topology and the checks needed to verify live configuration are described in
[deployment environments](deployment-environments.md).

### 17. Production hosting account boundary

**STATUS:** owner-action

Keep production under a paid commercial hosting account whose membership the
owner reviews. Verify the operator-controlled production signing and cluster
rollout boundary. The [signed release workflow](promotion.md#runbook)
requires owner dispatch and approval, then an owner update of the deployed
release digest. Because this repository still ships `app/vercel.json` and
`vercel-build` (which runs `db:migrate` unconditionally and handles
`VERCEL_ENV=production`), explicitly verify and record in the launch record
that any linked Vercel project's Production environment and Production Branch
Tracking either cannot deploy or migrate `main`, or hold no production
`DATABASE_URL` or production secrets (so no unapproved Vercel build can migrate
or serve production outside `k3s-release-signing`). Verify that
no agent has a production hosting login, CLI session, deployment token, database
credential, or production secret. Preview and staging must not reuse the
production hosting, database, or credential boundary.

The following hosting integration checks apply when running serverless
deployments on Vercel (including verifying any Production Branch setting
above). Staging itself runs on Kubernetes, as described in
[staging.md](staging.md): a `staging` merge builds an image and deploys nothing.
Verify that no linked project deploys a `staging` merge to production. If a
linked project still builds the `staging` branch, that Preview deployment must
carry `APP_ENV=staging` scoped to Preview with branch `staging`, and its pooled
and unpooled database URLs must point at an empty database on a protected Neon
branch. Migrations must run from `0000` at build time, the deployed seed must
populate that database, and the build must refuse a schema-only copy. A fourth
verified trap is member-role mapping on the hosting team: when a git identity
that pushes or merges (including a machine account merging pull requests) maps
to a hosting-team member whose role cannot create deployments (a read-only
viewer seat), the platform silently drops every deployment that identity
triggers — no record, no error. An UNMAPPED git identity deploys fine, so adding
a viewer seat for an active git account is strictly worse than no seat. Keep
deploy-triggering git identities either unmapped or mapped to a role that may
create deployments, and re-test a push after any team-membership change. A third
verified trap sits on the GitHub side: when the
hosting provider's GitHub App requests updated permissions, the pending
request can silently stop ALL deployment creation for the installation —
pushes produce no deployment records and deploy-hook jobs die without a
trace, while billing and the project's git connection look healthy. Check
the organization's installed GitHub Apps for a "Permission updates
requested" badge before any deeper debugging, and re-approve deliberately
(restrict the app to the repositories that need it). Two verified database
traps: the integration only participates in
push-triggered deployments, so a manual redeploy silently falls back to
whatever static database variable is in scope, and a static Preview-scoped
production database URL therefore must not exist at all. Such a `staging`-branch
Preview may carry its own static database URLs, but they must be scoped only to the
staging branch Preview environment. Review the
live hosting-team membership, Git integration, Production Branch setting, and
environment scopes; repository files cannot prove any of them. Record
the owner who performed the review and the target project and team in the
launch record.

### 18. Manual deployed-SHA attestation

**STATUS:** pre-launch-verify

`smoke:remote` silently skips its SHA comparison when `EXPECTED_SHA` is absent.
Today's Kubernetes path is manual `workflow_dispatch` with the full
40-character `expected_sha` until `PROD_SMOKE_DELIVERY` is switched to `cluster`
under the [switching prerequisites](observability.md#prod_smoke_delivery).
With `PROD_SMOKE_DELIVERY=cluster`, `prod-smoke` polls verified served commits
every ten minutes until a current pass marker exists; manual `workflow_dispatch`
on `main` with the full 40-character `expected_sha` repeats a passed commit.
A green skipped tick is not a measurement. Unset or `hosting` preserves
successful `Production` deployment-status and manual triggers, with scheduled
ticks skipped before credentials. Neither release publication nor rollback
approval deploys or starts smoke. See
[trigger semantics and limits](observability.md#post-deploy-remote-smoke).
The `staging-smoke` workflow runs the same script as `smoke:staging` on
`staging` pushes, daily, and on manual dispatch. Those runs are post-deployment
monitors that do not block a deployment, not this attestation. For launch,
`EXPECTED_SHA` is mandatory. Fetch the promoted branch, resolve its exact head,
and run the command against the deployed production URL:

```sh
git fetch origin main
BASE_URL=https://deployment.example \
SMOKE_TENANT=acme \
EXPECTED_SHA="$(git rev-parse origin/main)" \
pnpm run smoke:remote
```

Do not accept the deployment if the command fails, if `EXPECTED_SHA` was
omitted, or if the health attestation reports another commit. Retain the
command result together with the deployment URL, expected SHA, actual health
SHA, and approving owner. Repeat the same mandatory-SHA check on staging before
promotion and on production after promotion. This owner sign-off is a manual
post-deployment attestation, not an automated CI or hosting gate.

Migration `0105_record_skipped_0080` repairs a historical Drizzle registry gap
by recording the already-rescued `0080_next_martin_li` row with its original
hash and timestamp when that row is absent. It is a migration because the
registry is production database state owned by the migrator, and applying the
repair through the same ordered path makes health counts converge without a
special-case offset. The file names `drizzle.__drizzle_migrations`; the
migration runner executes it against `public.__drizzle_migrations`, where the
journal now lives (see [migration journal](deployment-environments.md#migration-journal)).

### 19. Realtime listener connection

**STATUS:** pre-launch-verify

`REALTIME_TRANSPORT` defaults to `pg`, so the realtime bus holds a dedicated
`LISTEN` connection resolved from `REALTIME_DATABASE_URL`, then
`DATABASE_URL_UNPOOLED`, then `DATABASE_URL`
(`apps/server/src/realtime-transport.ts`). Transaction-mode poolers accept
`LISTEN` and never deliver a notification, so a pooled URL degrades in-app
notifications and direct messages to the 25 s stream rotation without any error.

Confirm which URL the managed database integration injects into each deployed
environment. If `DATABASE_URL` points at a pooler, set `REALTIME_DATABASE_URL`
or `DATABASE_URL_UNPOOLED` to the direct connection for staging and production.
The listener logs `[realtime] listener connection targets a pooled host` at boot
when the hostname contains `pooler` or the port is 6543 or 6432; check the
deployment log after the first request. That heuristic cannot see every pooler
(RDS Proxy and PgBouncer on 5432 look like a direct host), so confirm the URL
against the provider console rather than relying on the absence of the warning.

Each warm instance holds one direct connection, which counts against the
database `max_connections` budget. Verify that the compute size can carry the
expected number of concurrent streams.
