# Server route table

Generated from the Hono route table by `pnpm exec tsx scripts/generate-route-table.mjs`.
Self-authenticating routes enforce their own session or credential before the shared tenant identity middleware.
Local-development-only routes are registered exclusively when the process runs locally (`NODE_ENV` other than `production` with `APP_ENV` unset or `development`); production, staging and preview never mount them.
The [Buyer timeline reference](buyer-timeline.md#staff-api) documents the staff API and its response envelopes.
Handlers that share a method, path, access and purpose — such as the two `GET /*` catch-alls — are listed once.
OAuth endpoints and the four platform sign-in client routes first require an enabled provider and its issuer host; they answer not-found everywhere with the provider disabled. The two workspace activation routes also answer not-found while it is disabled.

| Route | Access | Operation | Purpose |
|---|---|---|---|
| `GET /.well-known/together-domain-check` | public | read | Bounded DNS domain routing challenge without tenant or session access |
| `POST /api/webhooks/furgonetka/:capability` | public | mutating | Capability-scoped Furgonetka tracking signal |
| `GET /api/oauth2/.well-known/openid-configuration` | public | read | OpenID Connect discovery |
| `GET /api/oauth2/.well-known/jwks.json` | public | read | Public OIDC signing keys |
| `GET /api/oauth2/authorize` | public | mutating | Rate-limited authorization request for a registered client |
| `POST /api/oauth2/token` | self-authenticating | mutating | Confidential OAuth client exchanges a single-use authorization code |
| `GET /api/oauth2/userinfo` | self-authenticating | read | Scope-limited identity claims with an OAuth access token |
| `POST /api/oauth2/userinfo` | self-authenticating | read | Scope-limited identity claims with an OAuth access token |
| `GET /api/webhooks/shipx/:capability` | public | read | Capability-scoped InPost ShipX URL verification |
| `POST /api/webhooks/shipx/:capability` | public | mutating | Capability-scoped InPost ShipX tracking signal |
| `GET /offer/:slug` | public | read | Sales-link metadata and checkout redirect without creating sessions for crawlers |
| `POST /api/public/sales-links/:slug/checkout` | public | mutating | Rate-limited direct sales-link checkout session creation |
| `POST /api/public/meta-capi/consent` | public | mutating | Rate-limited JSON consent decision with an opaque checkout or order credential; no cross-origin writes |
| `POST /api/public/account/email-change/confirm` | public | mutating | Rate-limited single-use address change confirmation with an opaque token bound to the account, the new address and the workspace |
| `GET /manifest.webmanifest` | public | read | PWA web app manifest with tenant name |
| `GET /robots.txt` | public | read | Tenant crawler policy must bypass the SPA and social preview fallback |
| `GET /sitemap.xml` | public | read | Tenant public navigation must be discoverable at its canonical origin |
| `GET /api/health/live` | public | read | Process liveness check |
| `GET /api/health/ready` | public | read | Database and migration readiness check |
| `GET /api/health` | public | read | Runtime health check |
| `GET /api/health/deep` | public | read | Aggregated production readiness probe over every tenant |
| `OPTIONS /api/public/surveys/:slug` | public | read | Active workspace survey definition without an account |
| `OPTIONS /api/public/surveys/:slug/submit` | public | read | Tenant-origin survey submission preflight |
| `OPTIONS /api/public/offer` | public | read | Public offer discovery |
| `OPTIONS /api/public/sales-links/:slug` | public | read | Active workspace sales-link offer and product VAT lines |
| `OPTIONS /api/public/navigation` | public | read | Anonymous tenant-home navigation |
| `OPTIONS /api/public/surfaces` | public | read | Surfaces of the requesting host and their origins |
| `OPTIONS /api/public/courses/:courseId/structure` | public | read | Public course program without lesson content |
| `OPTIONS /api/public/spaces/:spaceId/feed` | public | read | Read-only feed of a publicly readable space |
| `OPTIONS /api/public/spaces/:spaceId/posts/:postId` | public | read | Read-only thread of a publicly readable space |
| `OPTIONS /api/public/spaces/:spaceId/events` | public | read | Read-only events of a publicly readable space |
| `OPTIONS /api/public/spaces/:spaceId/events/:eventId` | public | read | Read-only event of a publicly readable space |
| `OPTIONS /api/student/lessons/:lessonId` | public | read | Free lesson preview |
| `OPTIONS /api/student/lessons/:lessonId/editions` | public | read | Free lesson preview editions with the current lesson access check |
| `OPTIONS /api/student/lessons/:lessonId/editions/:number` | public | read | Free lesson preview edition with the current lesson access check |
| `OPTIONS /api/public/payment-config` | public | read | Checkout capability discovery |
| `OPTIONS /api/public/checkout/session-status` | public | read | Rate-limited checkout payment confirmation with opt-in purchase analytics and, for Meta conversions, the order consent state with locale-resolved consent copy; no buyer name, email or address |
| `OPTIONS /api/public/checkout/coupon` | public | read | Read-only coupon validation |
| `OPTIONS /api/public/checkout/session` | public | read | Checkout session start preflight |
| `OPTIONS /api/public/auth-config` | public | read | Login capability discovery |
| `OPTIONS /api/public/auth-resolve` | public | read | Constant sign-in method list; no identifier is read |
| `GET /api/public/assets/:kind/:file` | public | read | Tenant image assets (covers, branding) redirected from private BYO storage with cross-origin embedding allowed |
| `GET /api/public/orders/qr/:token` | public | read | Opaque order token QR image without order or buyer details; verification requires staff authorization |
| `GET /api/public/offer` | public | read | Public offer discovery |
| `GET /api/public/navigation` | public | read | Anonymous tenant-home navigation |
| `GET /api/public/surfaces` | public | read | Surfaces of the requesting host and their origins |
| `GET /api/public/courses/:courseId/structure` | public | read | Public course program without lesson content |
| `GET /api/public/spaces/:spaceId/feed` | public | read | Read-only feed of a publicly readable space |
| `GET /api/public/spaces/:spaceId/posts/:postId` | public | read | Read-only thread of a publicly readable space |
| `GET /api/public/spaces/:spaceId/events` | public | read | Read-only events of a publicly readable space |
| `GET /api/public/spaces/:spaceId/events/:eventId` | public | read | Read-only event of a publicly readable space |
| `GET /api/public/sales-links/:slug` | public | read | Active workspace sales-link offer and product VAT lines |
| `GET /api/public/surveys/:slug` | public | read | Active workspace survey definition without an account |
| `POST /api/public/surveys/:slug/submit` | public | mutating | Rate-limited survey responses with form token and honeypot checks |
| `GET /api/student/lessons/:lessonId/editions` | public | read | Free lesson preview editions with the current lesson access check |
| `GET /api/student/lessons/:lessonId/editions/:number` | public | read | Free lesson preview edition with the current lesson access check |
| `GET /api/student/lessons/:lessonId` | public | read | Free lesson preview |
| `GET /api/public/checkout/session-status` | public | read | Rate-limited checkout payment confirmation with opt-in purchase analytics and, for Meta conversions, the order consent state with locale-resolved consent copy; no buyer name, email or address |
| `GET /api/public/payment-config` | public | read | Checkout capability discovery |
| `GET /api/public/parcel-lockers/:code` | public | read | Rate-limited same-origin parcel locker lookup at the carrier for a workspace with a locker delivery option; code pattern-checked before the call |
| `POST /api/public/checkout/inline-retire` | public | mutating | Rate-limited expiry of the inline payment session recorded for a random checkout attempt id; reveals only whether one was retired |
| `POST /api/public/checkout/billing-lookup` | public | read | Rate-limited public JSON lookup of VAT register billing fields; no request-origin check and no changes to checkout |
| `POST /api/public/checkout/coupon` | public | read | Read-only coupon validation |
| `POST /api/public/checkout/session` | public | mutating | Checkout session start |
| `GET /api/public/auth-config` | public | read | Login capability discovery |
| `POST /api/public/auth-resolve` | public | read | Constant sign-in method list; no identifier is read |
| `POST /api/auth/sign-in/magic-link` | public | mutating | Login, recovery, and magic-link authentication surface |
| `POST /api/auth/request-password-reset` | public | mutating | Login, recovery, and magic-link authentication surface |
| `POST /api/auth/sign-up/email` | public | mutating | Login, recovery, and magic-link authentication surface |
| `POST /api/auth/send-verification-email` | public | mutating | Login, recovery, and magic-link authentication surface |
| `GET /api/auth/*` | public | read | Authentication callbacks and session reads |
| `POST /api/auth/*` | public | mutating | Login, recovery, and magic-link authentication surface |
| `POST /api/webhooks/ses/:webhookToken` | public | mutating | Amazon SNS delivery webhook |
| `POST /u/:token` | public | mutating | Unsubscribe preference changes |
| `POST /u/:token/confirm` | public | mutating | Unsubscribe preference changes |
| `POST /u/:token/all` | public | mutating | Unsubscribe preference changes |
| `POST /u/:token/preferences` | public | mutating | Unsubscribe preference changes from a form post; a body of another media type answers 415 and a malformed form 400 |
| `GET /u/:token` | public | read | Unsubscribe preference page |
| `GET /marketing/confirm/:token` | public | read | Double opt-in confirmation page |
| `POST /marketing/confirm/:token` | public | mutating | Double opt-in confirmation |
| `GET /legal/:slug` | public | read | Latest public legal document |
| `GET /legal/:slug/v/:version` | public | read | Versioned public legal document |
| `GET /marketing/forms/:slug` | public | read | Hosted tenant newsletter signup form with explicit consent wording |
| `GET /marketing/forms/:slug/thanks` | public | read | Generic signup acknowledgement without recipient information |
| `OPTIONS /api/public/marketing/forms/:slug/submit` | public | read | Form-specific allow-listed JSON submission preflight |
| `POST /api/public/marketing/forms/:slug/submit` | public | mutating | Rate-limited public signup recording contacts, consent evidence and confirmation mail requests |
| `POST /api/webhooks/stripe-organization/:organizationId` | public | mutating | Stripe payment webhook |
| `POST /api/webhooks/stripe/:tenantId` | public | mutating | Stripe payment webhook |
| `GET /api/oauth2/consent-requests/:id` | self-authenticating | mutating | Bind a pending OAuth authorization request to the browser session |
| `POST /api/oauth2/consent-requests/:id/decision` | self-authenticating | mutating | Record OAuth consent with recent authentication |
| `POST /api/internal/tenants/provision` | self-authenticating | mutating | operator tenant provision |
| `GET /api/internal/tenants/:slug/readiness` | self-authenticating | read | operator tenant readiness |
| `POST /api/internal/erasure/backfill-addresses` | self-authenticating | mutating | operator erasure backfill |
| `POST /api/internal/organizations` | self-authenticating | mutating | operator organization create |
| `POST /api/internal/organizations/:organizationId/limits` | self-authenticating | mutating | operator organization limits |
| `POST /api/internal/dispatch-email` | self-authenticating | mutating | email dispatch |
| `GET /api/internal/dispatch-email` | self-authenticating | read | api internal dispatch-email |
| `POST /api/internal/dispatch-auto-invoices` | self-authenticating | mutating | auto invoice dispatch |
| `GET /api/internal/dispatch-auto-invoices` | self-authenticating | read | api internal dispatch-auto-invoices |
| `POST /api/internal/domain-check` | self-authenticating | mutating | tenant domain dispatch |
| `POST /api/internal/reseed-acme` | self-authenticating | mutating | smoke tenant reseed |
| `POST /api/internal/sanitize-staging-secrets` | self-authenticating | mutating | sanitize staging secrets |
| `GET /api/internal/auth-send-log/latest` | self-authenticating | read | auth send log latest |
| `GET /api/internal/secret-fingerprints` | self-authenticating | read | secret fingerprints |
| `GET /api/internal/domain-check` | self-authenticating | read | api internal domain-check |
| `POST /api/internal/dispatch-ksef` | self-authenticating | mutating | ksef dispatch |
| `GET /api/internal/dispatch-ksef` | self-authenticating | read | api internal dispatch-ksef |
| `GET /api/internal/scheduler-runs` | self-authenticating | read | global scheduler runs |
| `GET /api/internal/scheduler-runs/:id` | self-authenticating | read | global scheduler run |
| `POST /api/public/terms-consent` | self-authenticating | mutating | terms consent |
| `POST /api/tenants` | self-authenticating | mutating | tenants create |
| `POST /api/dev/simulate-purchase` | local-development-only | mutating | dev simulate purchase |
| `GET /api/dev/magic-link` | local-development-only | read | dev magic link |
| `GET /api/dev/email` | local-development-only | read | dev email |
| `POST /api/dev/grant` | local-development-only | mutating | dev grant |
| `POST /api/dev/subscriptions/simulate-cycle` | local-development-only | mutating | dev subscription simulate cycle |
| `POST /api/dev/subscriptions/simulate-failure` | local-development-only | mutating | dev subscription simulate failure |
| `POST /api/m2m/enroll` | self-authenticating | mutating | m2m enroll |
| `POST /api/m2m/subscriptions/adopt` | self-authenticating | mutating | m2m adopt stripe subscription |
| `GET /api/m2m/subscriptions/stripe` | self-authenticating | read | m2m list stripe subscriptions |
| `POST /api/m2m/transactional/messages` | self-authenticating | mutating | m2m transactional messages create |
| `GET /api/m2m/transactional/messages/:id` | self-authenticating | read | m2m transactional message |
| `POST /api/m2m/marketing/messages` | self-authenticating | mutating | marketing messages create |
| `GET /api/m2m/marketing/eligibility` | self-authenticating | read | marketing eligibility |
| `POST /api/m2m/marketing/consents` | self-authenticating | mutating | marketing consents |
| `GET /api/m2m/marketing/suppressions` | self-authenticating | read | marketing suppressions |
| `POST /api/m2m/marketing/suppressions` | self-authenticating | mutating | marketing suppressions create |
| `GET /api/m2m/marketing/messages` | self-authenticating | read | marketing messages |
| `GET /api/m2m/marketing/messages/:id` | self-authenticating | read | marketing message |
| `GET /api/m2m/marketing/consent-definitions` | self-authenticating | read | api m2m marketing consent-definitions |
| `GET /api/m2m/marketing/templates` | self-authenticating | read | marketing templates |
| `POST /api/internal/marketing/tick` | self-authenticating | mutating | marketing tick |
| `GET /api/internal/marketing/tick` | self-authenticating | read | marketing worker |
| `GET /api/m2m/marketing/contacts` | self-authenticating | read | m2m list marketing contacts |
| `GET /api/m2m/marketing/contacts/export` | self-authenticating | read | m2m export marketing contacts |
| `POST /api/m2m/marketing/contacts` | self-authenticating | mutating | m2m upsert marketing contact |
| `GET /api/m2m/marketing/contacts/:id` | self-authenticating | read | m2m get marketing contact |
| `POST /api/m2m/marketing/contacts/:id/update` | self-authenticating | mutating | m2m update marketing contact |
| `POST /api/m2m/marketing/contacts/:id/archive` | self-authenticating | mutating | m2m archive marketing contact |
| `POST /api/m2m/marketing/contacts/:id/restore` | self-authenticating | mutating | m2m restore marketing contact |
| `GET /api/m2m/marketing/lists` | self-authenticating | read | m2m list marketing lists |
| `POST /api/m2m/marketing/lists` | self-authenticating | mutating | m2m create marketing list |
| `GET /api/m2m/marketing/lists/:id` | self-authenticating | read | m2m get marketing list |
| `POST /api/m2m/marketing/lists/:id/update` | self-authenticating | mutating | m2m update marketing list |
| `POST /api/m2m/marketing/lists/:id/archive` | self-authenticating | mutating | m2m archive marketing list |
| `POST /api/m2m/marketing/lists/:id/add` | self-authenticating | mutating | m2m add marketing list contacts |
| `POST /api/m2m/marketing/lists/:id/remove` | self-authenticating | mutating | m2m remove marketing list contacts |
| `POST /api/m2m/marketing/lists/:id/preview` | self-authenticating | mutating | m2m preview marketing list |
| `GET /api/m2m/marketing/lists/:id/contacts` | self-authenticating | read | m2m get marketing list contacts |
| `POST /api/m2m/marketing/contact-imports` | self-authenticating | mutating | m2m create marketing contact import |
| `POST /api/m2m/marketing/contact-imports/:id/rows` | self-authenticating | mutating | m2m append marketing contact import rows |
| `POST /api/m2m/marketing/contact-imports/:id/validate` | self-authenticating | mutating | m2m validate marketing contact import |
| `POST /api/m2m/marketing/contact-imports/:id/commit` | self-authenticating | mutating | m2m commit marketing contact import |
| `GET /api/m2m/marketing/contact-imports/:id` | self-authenticating | read | m2m get marketing contact import |
| `GET /api/m2m/marketing/contact-imports/:id/rows` | self-authenticating | read | m2m get marketing contact import rows |
| `POST /api/m2m/marketing/contact-imports/:id/retry` | self-authenticating | mutating | m2m retry marketing contact import |
| `POST /api/m2m/marketing/contact-imports/:id/cancel` | self-authenticating | mutating | m2m cancel marketing contact import |
| `POST /api/m2m/marketing/suppressions/import` | self-authenticating | mutating | m2m import marketing suppressions |
| `POST /api/m2m/marketing/contact-imports/:id/process` | self-authenticating | mutating | m2m process marketing contact import |
| `POST /api/m2m/marketing/contacts/sync` | self-authenticating | mutating | m2m sync marketing member contacts |
| `GET /api/internal/marketing/imports/tick` | self-authenticating | read | marketing imports tick |
| `POST /api/m2m/import/validate` | self-authenticating | mutating | m2m import validate |
| `POST /api/m2m/import/courses` | self-authenticating | mutating | m2m import courses |
| `POST /api/m2m/import/modules` | self-authenticating | mutating | m2m import modules |
| `POST /api/m2m/import/lessons` | self-authenticating | mutating | m2m import lessons |
| `POST /api/m2m/import/products` | self-authenticating | mutating | m2m import products |
| `POST /api/m2m/import/redirects` | self-authenticating | mutating | m2m import redirects |
| `POST /api/m2m/import/members` | self-authenticating | mutating | m2m import members |
| `POST /api/m2m/import/grants` | self-authenticating | mutating | m2m import grants |
| `POST /api/m2m/import/progress` | self-authenticating | mutating | m2m import progress |
| `GET /api/reports/activity-summary` | self-authenticating | read | activity summary |
| `GET /api/reports/member-activity` | self-authenticating | read | member activity |
| `POST /api/m2m/entitlements/check` | self-authenticating | mutating | m2m entitlement check |
| `GET /api/m2m/shop/products` | self-authenticating | read | api m2m shop products |
| `POST /api/m2m/shop/products` | self-authenticating | mutating | api m2m shop products |
| `POST /api/m2m/shop/products/update` | self-authenticating | mutating | api m2m shop products update |
| `POST /api/m2m/shop/products/publish` | self-authenticating | mutating | api m2m shop products publish |
| `POST /api/m2m/shop/products/unpublish` | self-authenticating | mutating | api m2m shop products unpublish |
| `POST /api/m2m/shop/products/delete` | self-authenticating | mutating | api m2m shop products delete |
| `POST /api/m2m/shop/products/access` | self-authenticating | mutating | api m2m shop products access |
| `GET /api/m2m/shop/products/:productId/prices` | self-authenticating | read | api m2m shop products productId prices |
| `POST /api/m2m/shop/products/prices` | self-authenticating | mutating | api m2m shop products prices |
| `POST /api/m2m/shop/products/prices/deactivate` | self-authenticating | mutating | api m2m shop products prices deactivate |
| `GET /api/m2m/shop/products/:productId/stock` | self-authenticating | read | api m2m shop products productId stock |
| `POST /api/m2m/shop/products/stock/enable` | self-authenticating | mutating | api m2m shop products stock enable |
| `POST /api/m2m/shop/products/stock/adjust` | self-authenticating | mutating | api m2m shop products stock adjust |
| `POST /api/m2m/shop/products/stock/threshold` | self-authenticating | mutating | api m2m shop products stock threshold |
| `GET /api/m2m/shop/orders` | self-authenticating | read | api m2m shop orders |
| `GET /api/m2m/shop/orders/export` | self-authenticating | read | api m2m shop orders export |
| `GET /api/m2m/shop/orders/packing-list` | self-authenticating | read | api m2m shop orders packing-list |
| `GET /api/m2m/shop/orders/verify/:reference` | self-authenticating | read | api m2m shop orders verify reference |
| `GET /api/m2m/shop/orders/:orderId` | self-authenticating | read | api m2m shop orders orderId |
| `POST /api/m2m/shop/orders/:orderId/ship` | self-authenticating | mutating | api m2m shop orders orderId ship |
| `POST /api/m2m/shop/orders/:orderId/lines/:productId/issue` | self-authenticating | mutating | api m2m shop orders orderId lines productId issue |
| `GET /api/m2m/shop/orders/:orderId/furgonetka` | self-authenticating | read | api m2m shop orders orderId furgonetka |
| `POST /api/m2m/shop/orders/:orderId/furgonetka/quote` | self-authenticating | mutating | api m2m shop orders orderId furgonetka quote |
| `POST /api/m2m/shop/orders/:orderId/furgonetka` | self-authenticating | mutating | api m2m shop orders orderId furgonetka |
| `POST /api/m2m/shop/orders/:orderId/furgonetka/refresh` | self-authenticating | mutating | api m2m shop orders orderId furgonetka refresh |
| `POST /api/m2m/shop/orders/:orderId/furgonetka/discard` | self-authenticating | mutating | api m2m shop orders orderId furgonetka discard |
| `POST /api/m2m/shop/orders/:orderId/furgonetka/label` | self-authenticating | mutating | api m2m shop orders orderId furgonetka label |
| `GET /api/m2m/shop/orders/:orderId/shipx` | self-authenticating | read | api m2m shop orders orderId shipx |
| `POST /api/m2m/shop/orders/:orderId/shipx` | self-authenticating | mutating | api m2m shop orders orderId shipx |
| `POST /api/m2m/shop/orders/:orderId/shipx/refresh` | self-authenticating | mutating | api m2m shop orders orderId shipx refresh |
| `POST /api/m2m/shop/orders/:orderId/shipx/discard` | self-authenticating | mutating | api m2m shop orders orderId shipx discard |
| `POST /api/m2m/shop/orders/:orderId/shipx/label` | self-authenticating | mutating | api m2m shop orders orderId shipx label |
| `GET /api/m2m/shop/settings` | self-authenticating | read | api m2m shop settings |
| `POST /api/m2m/shop/settings` | self-authenticating | mutating | api m2m shop settings |
| `POST /api/m2m/shop/image-assets/branding/upload` | self-authenticating | mutating | api m2m shop image-assets branding upload |
| `POST /api/m2m/shop/image-assets/branding/complete` | self-authenticating | mutating | api m2m shop image-assets branding complete |
| `POST /api/m2m/shop/image-assets/product-cover/upload` | self-authenticating | mutating | api m2m shop image-assets product-cover upload |
| `POST /api/m2m/shop/image-assets/product-cover/complete` | self-authenticating | mutating | api m2m shop image-assets product-cover complete |
| `POST /api/m2m/shop/image-assets/product-image/upload` | self-authenticating | mutating | api m2m shop image-assets product-image upload |
| `POST /api/m2m/shop/image-assets/product-image/complete` | self-authenticating | mutating | api m2m shop image-assets product-image complete |
| `GET /api/m2m/shop/sales-links` | self-authenticating | read | api m2m shop sales-links |
| `GET /api/m2m/shop/sales-links/:id` | self-authenticating | read | api m2m shop sales-links id |
| `POST /api/m2m/shop/sales-links` | self-authenticating | mutating | api m2m shop sales-links |
| `POST /api/m2m/shop/sales-links/:id` | self-authenticating | mutating | api m2m shop sales-links id |
| `DELETE /api/m2m/shop/sales-links/:id` | self-authenticating | mutating | api m2m shop sales-links id |
| `POST /api/m2m/shop/downloads/upload` | self-authenticating | mutating | api m2m shop downloads upload |
| `POST /api/m2m/shop/downloads/complete` | self-authenticating | mutating | api m2m shop downloads complete |
| `POST /api/m2m/shop/downloads/copy` | self-authenticating | mutating | api m2m shop downloads copy |
| `GET /api/m2m/shop/downloads/staged` | self-authenticating | read | api m2m shop downloads staged |
| `DELETE /api/m2m/shop/downloads/staged/:id` | self-authenticating | mutating | api m2m shop downloads staged id |
| `GET /api/m2m/shop/products/:productId/downloads` | self-authenticating | read | api m2m shop products productId downloads |
| `POST /api/m2m/shop/products/downloads` | self-authenticating | mutating | api m2m shop products downloads |
| `POST /api/m2m/shop/products/downloads/replace` | self-authenticating | mutating | api m2m shop products downloads replace |
| `POST /api/m2m/shop/products/downloads/remove` | self-authenticating | mutating | api m2m shop products downloads remove |
| `GET /api/m2m/shop/integrations/secrets` | self-authenticating | read | api m2m shop integrations secrets |
| `POST /api/m2m/shop/integrations/secrets` | self-authenticating | mutating | api m2m shop integrations secrets |
| `DELETE /api/m2m/shop/integrations/secrets/:key` | self-authenticating | mutating | api m2m shop integrations secrets key |
| `POST /api/m2m/shop/integrations/stripe/configure` | self-authenticating | mutating | api m2m shop integrations stripe configure |
| `POST /api/m2m/shop/integrations/stripe/probe` | self-authenticating | mutating | api m2m shop integrations stripe probe |
| `POST /api/m2m/shop/integrations/storage/configure` | self-authenticating | mutating | api m2m shop integrations storage configure |
| `GET /api/m2m/shop/integrations/shipx` | self-authenticating | read | api m2m shop integrations shipx |
| `POST /api/m2m/shop/integrations/shipx/configure` | self-authenticating | mutating | api m2m shop integrations shipx configure |
| `GET /api/m2m/shop/integrations/shipx/sender` | self-authenticating | read | api m2m shop integrations shipx sender |
| `POST /api/m2m/shop/integrations/shipx/sender` | self-authenticating | mutating | api m2m shop integrations shipx sender |
| `GET /api/m2m/shop/integrations/furgonetka` | self-authenticating | read | api m2m shop integrations furgonetka |
| `POST /api/m2m/shop/integrations/furgonetka/configure` | self-authenticating | mutating | api m2m shop integrations furgonetka configure |
| `GET /api/m2m/shop/integrations/furgonetka/services` | self-authenticating | read | api m2m shop integrations furgonetka services |
| `GET /api/m2m/shop/proposals` | self-authenticating | read | api m2m shop proposals |
| `GET /api/m2m/shop/proposals/:id` | self-authenticating | read | api m2m shop proposals id |
| `POST /api/m2m/shop/proposals/:id/withdraw` | self-authenticating | mutating | api m2m shop proposals id withdraw |
| `POST /api/m2m/shop/proposals/groups` | self-authenticating | mutating | api m2m shop proposals groups |
| `GET /api/m2m/shop/proposals/groups/:id` | self-authenticating | read | api m2m shop proposals groups id |
| `POST /api/m2m/shop/proposals/groups/:id/withdraw` | self-authenticating | mutating | api m2m shop proposals groups id withdraw |
| `GET /api/m2m/shop/courses` | self-authenticating | read | api m2m shop courses |
| `GET /api/m2m/shop/courses/:id` | self-authenticating | read | api m2m shop courses id |
| `GET /api/m2m/shop/modules` | self-authenticating | read | api m2m shop modules |
| `GET /api/m2m/shop/lessons` | self-authenticating | read | api m2m shop lessons |
| `GET /api/m2m/shop/lessons/:id` | self-authenticating | read | api m2m shop lessons id |
| `POST /api/m2m/shop/courses` | self-authenticating | mutating | api m2m shop courses |
| `POST /api/m2m/shop/courses/:id` | self-authenticating | mutating | api m2m shop courses id |
| `POST /api/m2m/shop/courses/:id/update` | self-authenticating | mutating | api m2m shop courses id update |
| `POST /api/m2m/shop/courses/:id/archive` | self-authenticating | mutating | api m2m shop courses id archive |
| `POST /api/m2m/shop/courses/:id/restore` | self-authenticating | mutating | api m2m shop courses id restore |
| `POST /api/m2m/shop/lessons` | self-authenticating | mutating | api m2m shop lessons |
| `POST /api/m2m/shop/modules` | self-authenticating | mutating | api m2m shop modules |
| `POST /api/m2m/shop/lessons/:id` | self-authenticating | mutating | api m2m shop lessons id |
| `POST /api/m2m/shop/lessons/:id/content` | self-authenticating | mutating | api m2m shop lessons id content |
| `POST /api/m2m/shop/lessons/:id/duration` | self-authenticating | mutating | api m2m shop lessons id duration |
| `POST /api/m2m/shop/lessons/:id/preview` | self-authenticating | mutating | api m2m shop lessons id preview |
| `POST /api/m2m/shop/modules/:id` | self-authenticating | mutating | api m2m shop modules id |
| `GET /api/m2m/shop/coupons` | self-authenticating | read | api m2m shop coupons |
| `GET /api/m2m/shop/coupons/:id` | self-authenticating | read | api m2m shop coupons id |
| `POST /api/m2m/shop/coupons` | self-authenticating | mutating | api m2m shop coupons |
| `POST /api/m2m/shop/coupons/:id/archive` | self-authenticating | mutating | api m2m shop coupons id archive |
| `POST /api/m2m/shop/purchase-smoke/checkouts` | self-authenticating | mutating | api m2m shop purchase-smoke checkouts |
| `GET /api/m2m/shop/purchase-smoke/checkouts/:reference/result` | self-authenticating | read | api m2m shop purchase-smoke checkouts reference result |
| `GET /api/marketing/consent-definitions` | authenticated | read | marketing consent definitions |
| `GET /api/marketing/scheduler-runs` | authenticated | read | tenant scheduler runs |
| `GET /api/marketing/scheduler-runs/:id` | authenticated | read | tenant scheduler run |
| `POST /api/marketing/contact-imports/upload` | authenticated | mutating | marketing contact import upload |
| `POST /api/marketing/contact-imports/:id/preview` | authenticated | mutating | marketing contact import preview |
| `GET /api/marketing/contacts` | authenticated | read | list marketing contacts |
| `GET /api/marketing/contacts/export` | authenticated | read | export marketing contacts |
| `POST /api/marketing/contacts` | authenticated | mutating | upsert marketing contact |
| `GET /api/marketing/contacts/:id` | authenticated | read | get marketing contact |
| `POST /api/marketing/contacts/:id/update` | authenticated | mutating | update marketing contact |
| `POST /api/marketing/contacts/:id/archive` | authenticated | mutating | archive marketing contact |
| `POST /api/marketing/contacts/:id/restore` | authenticated | mutating | restore marketing contact |
| `GET /api/marketing/lists` | authenticated | read | list marketing lists |
| `POST /api/marketing/lists` | authenticated | mutating | create marketing list |
| `GET /api/marketing/lists/:id` | authenticated | read | get marketing list |
| `POST /api/marketing/lists/:id/update` | authenticated | mutating | update marketing list |
| `POST /api/marketing/lists/:id/archive` | authenticated | mutating | archive marketing list |
| `POST /api/marketing/lists/:id/add` | authenticated | mutating | add marketing list contacts |
| `POST /api/marketing/lists/:id/remove` | authenticated | mutating | remove marketing list contacts |
| `POST /api/marketing/lists/:id/preview` | authenticated | mutating | preview marketing list |
| `GET /api/marketing/lists/:id/contacts` | authenticated | read | get marketing list contacts |
| `POST /api/marketing/contact-imports` | authenticated | mutating | create marketing contact import |
| `POST /api/marketing/contact-imports/:id/rows` | authenticated | mutating | append marketing contact import rows |
| `POST /api/marketing/contact-imports/:id/validate` | authenticated | mutating | validate marketing contact import |
| `POST /api/marketing/contact-imports/:id/commit` | authenticated | mutating | commit marketing contact import |
| `GET /api/marketing/contact-imports/:id` | authenticated | read | get marketing contact import |
| `GET /api/marketing/contact-imports/:id/rows` | authenticated | read | get marketing contact import rows |
| `POST /api/marketing/contact-imports/:id/retry` | authenticated | mutating | retry marketing contact import |
| `POST /api/marketing/contact-imports/:id/cancel` | authenticated | mutating | cancel marketing contact import |
| `POST /api/marketing/suppressions/import` | authenticated | mutating | import marketing suppressions |
| `POST /api/marketing/contact-imports/:id/process` | authenticated | mutating | process marketing contact import |
| `POST /api/marketing/contacts/sync` | authenticated | mutating | sync marketing member contacts |
| `GET /api/marketing/forms` | authenticated | read | list marketing signup forms |
| `GET /api/marketing/forms/:slug` | authenticated | read | get marketing signup form |
| `POST /api/marketing/forms` | authenticated | mutating | create marketing signup form |
| `POST /api/marketing/forms/:slug` | authenticated | mutating | update marketing signup form |
| `POST /api/surveys/preview` | authenticated | mutating | preview survey ending |
| `GET /api/surveys` | authenticated | read | list surveys |
| `GET /api/surveys/:id` | authenticated | read | get survey |
| `POST /api/surveys` | authenticated | mutating | create survey |
| `POST /api/surveys/:id` | authenticated | mutating | update survey |
| `DELETE /api/surveys/:id` | authenticated | mutating | delete survey |
| `GET /api/surveys/:id/results` | authenticated | read | get survey results |
| `GET /api/surveys/:id/export` | authenticated | read | export survey responses |
| `GET /api/panel/list-layouts/:listId` | authenticated | read | get list layout |
| `PUT /api/panel/list-layouts/:listId` | authenticated | mutating | save list layout |
| `DELETE /api/panel/list-layouts/:listId` | authenticated | mutating | reset list layout |
| `POST /api/push/devices` | authenticated | mutating | register push device |
| `POST /api/push/devices/remove` | authenticated | mutating | remove push device |
| `GET /api/sales-links` | authenticated | read | list sales links |
| `GET /api/sales-links/:id` | authenticated | read | get sales link |
| `POST /api/sales-links` | authenticated | mutating | create sales link |
| `POST /api/sales-links/:id` | authenticated | mutating | update sales link |
| `DELETE /api/sales-links/:id` | authenticated | mutating | delete sales link |
| `GET /api/orders/verify/:reference` | authenticated | read | verify order |
| `POST /api/orders/:orderId/lines/:productId/issue` | authenticated | mutating | issue order line |
| `GET /api/meta-capi/events` | authenticated | read | meta capi events |
| `GET /api/me/meta-capi/consents` | authenticated | read | meta capi consents |
| `POST /api/me/meta-capi/withdraw` | authenticated | mutating | withdraw meta capi consent |
| `GET /api/orders/packing-list` | authenticated | read | orders packing list |
| `POST /api/orders/:orderId/ship` | authenticated | mutating | ship order |
| `POST /api/orders/:orderId/delivery-details` | authenticated | mutating | correct order delivery |
| `POST /api/orders/:orderId/personalization` | authenticated | mutating | correct order personalization |
| `GET /api/orders/:orderId/refund-preview` | authenticated | read | order refund preview |
| `POST /api/orders/:orderId/refunds` | authenticated | mutating | order refund create |
| `POST /api/orders/:orderId/packing-list` | authenticated | mutating | order ship anyway |
| `GET /api/change-proposals` | authenticated | read | change proposals |
| `GET /api/change-proposals/summary` | authenticated | read | change proposal summary |
| `GET /api/change-proposals/:id` | authenticated | read | change proposal |
| `POST /api/change-proposals/:id/reject` | authenticated | mutating | change proposal reject |
| `POST /api/change-proposals/:id/approve` | authenticated | mutating | change proposal approve |
| `GET /api/change-proposals/:id/assets/:digest` | authenticated | read | change proposal image |
| `GET /api/change-proposals/:id/files/:fileId` | authenticated | read | change proposal file |
| `GET /api/change-proposals/groups/:id` | authenticated | read | change proposal group |
| `POST /api/change-proposals/groups/:id/reject` | authenticated | mutating | change proposal group reject |
| `POST /api/change-proposals/groups/:id/approve` | authenticated | mutating | change proposal group approve |
| `GET /api/sign-in-clients` | authenticated | read | sign in clients |
| `POST /api/sign-in-clients` | authenticated | mutating | sign in client create |
| `POST /api/sign-in-clients/:id/rotate-secret` | authenticated | mutating | sign in client rotate secret |
| `POST /api/sign-in-clients/:id/disable` | authenticated | mutating | sign in client disable |
| `POST /api/sign-in-clients/:id/activation-request` | authenticated | mutating | sign in client activation request |
| `POST /api/sign-in-clients/:id/activation-check` | authenticated | mutating | sign in client activation check |
| `GET /api/platform/sign-in-clients/pending` | authenticated | read | Issuer host only: platform sign in clients pending |
| `POST /api/platform/sign-in-clients/:id/attest-host` | authenticated | mutating | Issuer host only: platform sign in client attest host |
| `POST /api/platform/sign-in-clients/:id/approve` | authenticated | mutating | Issuer host only: platform sign in client approve |
| `POST /api/platform/sign-in-clients/:id/reject` | authenticated | mutating | Issuer host only: platform sign in client reject |
| `GET /api/orders/changes` | authenticated | read | order changes |
| `POST /api/me/email-change` | authenticated | mutating | account email change request |
| `GET /api/orders/:orderId/timeline` | authenticated | read | Staff session: buyer timeline (order:read) |
| `GET /api/marketing/contacts/:contactId/timeline` | authenticated | read | Staff session: buyer timeline (order:read and marketing:contact:read) |
| `POST /api/orders/:orderId/timeline/notes` | authenticated | mutating | Staff session: add internal note (order:write) |
| `POST /api/marketing/contacts/:contactId/timeline/notes` | authenticated | mutating | Staff session: add internal note (order:write) |
| `GET /api/integrations/shipx` | authenticated | read | shipx settings |
| `POST /api/integrations/shipx/configure` | authenticated | mutating | shipx configure |
| `GET /api/orders/:orderId/shipx` | authenticated | read | shipx shipment |
| `GET /api/orders/:orderId/shipment-tracking` | authenticated | read | shipment tracking history |
| `POST /api/orders/:orderId/shipx/refresh` | authenticated | mutating | shipx refresh |
| `POST /api/orders/:orderId/shipx` | authenticated | mutating | shipx create |
| `POST /api/orders/:orderId/shipx/discard` | authenticated | mutating | shipx discard |
| `POST /api/orders/:orderId/shipx/label` | authenticated | mutating | shipx label |
| `GET /api/integrations/shipx/webhook` | authenticated | read | shipx webhook |
| `POST /api/integrations/shipx/webhook` | authenticated | mutating | shipx webhook rotate |
| `GET /api/orders/:orderId/furgonetka` | authenticated | read | furgonetka shipment |
| `POST /api/orders/:orderId/furgonetka/quote` | authenticated | mutating | furgonetka quote |
| `POST /api/orders/:orderId/furgonetka` | authenticated | mutating | furgonetka buy |
| `POST /api/orders/:orderId/furgonetka/refresh` | authenticated | mutating | furgonetka refresh |
| `POST /api/orders/:orderId/furgonetka/discard` | authenticated | mutating | furgonetka discard |
| `POST /api/orders/:orderId/furgonetka/label` | authenticated | mutating | furgonetka label |
| `POST /api/orders/:orderId/furgonetka/sending-code` | authenticated | mutating | furgonetka sending code |
| `POST /api/orders/:orderId/furgonetka/regulations/accept` | authenticated | mutating | furgonetka consent |
| `GET /api/integrations/furgonetka` | authenticated | read | furgonetka settings |
| `POST /api/integrations/furgonetka/configure` | authenticated | mutating | furgonetka configure |
| `GET /api/integrations/furgonetka/services` | authenticated | read | furgonetka services |
| `POST /api/integrations/furgonetka/oauth/start` | authenticated | mutating | furgonetka oauth start |
| `GET /api/integrations/furgonetka/oauth/callback` | authenticated | mutating | furgonetka oauth callback |
| `POST /api/integrations/furgonetka/disconnect` | authenticated | mutating | furgonetka disconnect |
| `POST /api/integrations/furgonetka/map-client` | authenticated | mutating | furgonetka map client |
| `GET /api/integrations/furgonetka/webhook` | authenticated | read | furgonetka webhook |
| `POST /api/integrations/furgonetka/webhook` | authenticated | mutating | furgonetka webhook rotate |
| `GET /api/organizations` | authenticated | read | organizations |
| `GET /api/organizations/:organizationId` | authenticated | read | organization |
| `POST /api/organizations/:organizationId/update` | authenticated | mutating | organization update |
| `GET /api/organizations/:organizationId/secrets` | authenticated | read | organization secrets |
| `POST /api/organizations/:organizationId/secrets` | authenticated | mutating | organization secret set |
| `DELETE /api/organizations/:organizationId/secrets/:key` | authenticated | mutating | organization secret delete |
| `GET /api/organizations/:organizationId/members` | authenticated | read | organization members |
| `POST /api/organizations/:organizationId/members` | authenticated | mutating | organization member add |
| `POST /api/organizations/:organizationId/members/role` | authenticated | mutating | organization member role |
| `POST /api/organizations/:organizationId/members/remove` | authenticated | mutating | organization member remove |
| `GET /api/organizations/:organizationId/audit-events` | authenticated | read | organization audit events |
| `GET /api/organizations/:organizationId/workspaces` | authenticated | read | organization workspaces |
| `POST /api/organizations/:organizationId/workspaces/link` | authenticated | mutating | organization workspace link |
| `POST /api/organizations/:organizationId/workspaces/unlink` | authenticated | mutating | organization workspace unlink |
| `POST /api/tenant/organization/unlink` | authenticated | mutating | tenant organization unlink |
| `GET /api/organizations/:organizationId/workspaces/:tenantId/sources` | authenticated | read | organization workspace sources |
| `POST /api/organizations/:organizationId/stripe` | authenticated | mutating | organization stripe configure |
| `GET /api/organizations/:organizationId/stripe` | authenticated | read | organization stripe status |
| `DELETE /api/organizations/:organizationId/stripe/:mode` | authenticated | mutating | organization stripe remove |
| `GET /api/organizations/:organizationId/furgonetka` | authenticated | read | organization furgonetka settings |
| `POST /api/organizations/:organizationId/furgonetka/configure` | authenticated | mutating | organization furgonetka configure |
| `GET /api/organizations/:organizationId/furgonetka/services` | authenticated | read | organization furgonetka services |
| `POST /api/organizations/:organizationId/furgonetka/oauth/start` | authenticated | mutating | organization furgonetka oauth start |
| `GET /api/organizations/:organizationId/furgonetka/oauth/callback` | authenticated | mutating | organization furgonetka oauth callback |
| `POST /api/organizations/:organizationId/furgonetka/disconnect` | authenticated | mutating | organization furgonetka disconnect |
| `GET /api/organizations/:organizationId/furgonetka/webhook` | authenticated | read | organization furgonetka webhook |
| `POST /api/organizations/:organizationId/furgonetka/webhook` | authenticated | mutating | organization furgonetka webhook rotate |
| `GET /api/organizations/:organizationId/storage` | authenticated | read | organization storage |
| `POST /api/organizations/:organizationId/storage/probe` | authenticated | mutating | organization storage probe |
| `POST /api/organizations/:organizationId/storage/configure` | authenticated | mutating | organization storage configure |
| `GET /api/tenant/config-sources/storage` | authenticated | read | tenant storage source |
| `POST /api/organizations/:organizationId/workspaces/:tenantId/sources` | authenticated | mutating | organization workspace source set |
| `GET /api/tenant/config-sources` | authenticated | read | tenant config sources |
| `POST /api/tenant/config-sources` | authenticated | mutating | tenant config source set |
| `POST /api/organizations/:organizationId/workspaces/:tenantId/email-source` | authenticated | mutating | organization workspace email source set |
| `GET /api/tenant/email-source` | authenticated | read | tenant email source |
| `POST /api/tenant/email-source` | authenticated | mutating | tenant email source set |
| `POST /api/organizations/:organizationId/workspaces/:tenantId/sources/invoicing` | authenticated | mutating | organization workspace invoicing source set |
| `GET /api/tenant/config-sources/invoicing` | authenticated | read | tenant invoicing source |
| `POST /api/tenant/config-sources/invoicing` | authenticated | mutating | tenant invoicing source set |
| `POST /api/marketing/consent-definitions` | authenticated | mutating | marketing consent definitions create |
| `GET /api/marketing/consent-definitions/:id` | authenticated | read | marketing consent definition |
| `POST /api/marketing/consent-definitions/update` | authenticated | mutating | marketing consent definition update |
| `GET /api/marketing/campaigns` | authenticated | read | marketing campaigns |
| `POST /api/marketing/campaigns` | authenticated | mutating | marketing campaigns create |
| `POST /api/marketing/campaigns/schedule` | authenticated | mutating | marketing campaign schedule |
| `GET /api/marketing/campaigns/:id` | authenticated | read | marketing campaign |
| `GET /api/marketing/campaigns/:id/uncertain` | authenticated | read | marketing campaign uncertain |
| `POST /api/marketing/campaigns/:id/uncertain` | authenticated | mutating | marketing campaign uncertain resolve |
| `POST /api/marketing/campaigns/:id/uncertain/retry` | authenticated | mutating | marketing campaign uncertain retry |
| `POST /api/marketing/campaigns/update` | authenticated | mutating | marketing campaign update |
| `POST /api/marketing/campaigns/action` | authenticated | mutating | marketing campaign action |
| `POST /api/marketing/campaigns/test` | authenticated | mutating | marketing campaign test |
| `POST /api/marketing/campaigns/audience` | authenticated | mutating | marketing campaign audience |
| `POST /api/marketing/audience-preview` | authenticated | mutating | marketing audience preview |
| `GET /api/marketing/documents` | authenticated | read | marketing documents |
| `POST /api/marketing/documents` | authenticated | mutating | marketing documents create |
| `GET /api/marketing/documents/:id` | authenticated | read | marketing document |
| `POST /api/marketing/documents/update` | authenticated | mutating | marketing document update |
| `POST /api/marketing/documents/publish` | authenticated | mutating | marketing document publish |
| `GET /api/marketing/layouts` | authenticated | read | marketing layouts |
| `POST /api/marketing/layouts` | authenticated | mutating | marketing layouts save |
| `GET /api/marketing/sns-inbox` | authenticated | read | marketing sns inbox |
| `POST /api/marketing/sns-inbox/retry` | authenticated | mutating | marketing sns retry |
| `GET /api/marketing/ses-settings` | authenticated | read | marketing ses settings |
| `GET /api/marketing/reputation` | authenticated | read | marketing reputation |
| `POST /api/marketing/ses-settings` | authenticated | mutating | marketing ses settings update |
| `POST /api/marketing/ses-onboarding/poll` | authenticated | mutating | marketing ses onboarding |
| `GET /api/marketing/ses-onboarding/identities` | authenticated | read | marketing ses identities |
| `POST /api/marketing/ses-onboarding/identity` | authenticated | mutating | marketing ses identity start |
| `POST /api/marketing/ses-onboarding/infrastructure` | authenticated | mutating | marketing ses provision |
| `POST /api/marketing/ses-onboarding/simulator` | authenticated | mutating | marketing ses simulator |
| `GET /api/marketing/suppressions` | authenticated | read | marketing staff suppressions |
| `GET /api/marketing/sends/export` | authenticated | read | email sends export |
| `GET /api/marketing/sends` | authenticated | read | email sends |
| `GET /api/marketing/sends/:kind/:id` | authenticated | read | email send |
| `GET /api/members/:id/emails` | authenticated | read | member email sends |
| `POST /api/marketing/suppressions` | authenticated | mutating | marketing staff suppressions create |
| `GET /api/me` | authenticated | read | me |
| `POST /api/impersonation/start` | authenticated | mutating | impersonation start |
| `POST /api/impersonation/stop` | authenticated | mutating | impersonation stop |
| `GET /api/tenant/audit-events` | authenticated | read | tenant audit events |
| `POST /api/me/profile` | authenticated | mutating | me profile |
| `POST /api/me/avatar/upload` | authenticated | mutating | avatar upload |
| `POST /api/me/avatar/complete` | authenticated | mutating | avatar complete |
| `POST /api/me/avatar/remove` | authenticated | mutating | avatar remove |
| `GET /api/me/sessions` | authenticated | read | account sessions |
| `POST /api/me/sessions/revoke` | authenticated | mutating | account session revoke |
| `POST /api/me/sessions/revoke-others` | authenticated | mutating | account sessions revoke others |
| `GET /api/me/billing-orders` | authenticated | read | member billing orders |
| `GET /api/me/data-export` | authenticated | read | member data export |
| `GET /api/me/erasure-request` | authenticated | read | member erasure request |
| `POST /api/me/erasure-request` | authenticated | mutating | member erasure request create |
| `DELETE /api/me/erasure-request` | authenticated | mutating | member erasure request cancel |
| `GET /api/members/erasure-requests` | authenticated | read | member erasure requests |
| `POST /api/members/erasure-requests/:requestId/reject` | authenticated | mutating | member erasure reject |
| `GET /api/tenants` | authenticated | read | tenants |
| `GET /api/products` | authenticated | read | products |
| `GET /api/products/:productId/downloads` | authenticated | read | product download assets |
| `POST /api/products/:productId/downloads/upload` | authenticated | mutating | product download upload |
| `POST /api/products/:productId/downloads/:assetId/complete` | authenticated | mutating | product download complete |
| `DELETE /api/products/:productId/downloads/:assetId` | authenticated | mutating | product download delete |
| `GET /api/member/navigation` | authenticated | read | member navigation |
| `GET /api/member/home-feed` | authenticated | read | member home feed |
| `POST /api/image-assets/course-cover/upload` | authenticated | mutating | course cover upload |
| `POST /api/image-assets/course-cover/complete` | authenticated | mutating | course cover complete |
| `POST /api/image-assets/product-cover/upload` | authenticated | mutating | product cover upload |
| `POST /api/image-assets/product-cover/complete` | authenticated | mutating | product cover complete |
| `POST /api/image-assets/product-image/upload` | authenticated | mutating | product image upload |
| `POST /api/image-assets/product-image/complete` | authenticated | mutating | product image complete |
| `POST /api/image-assets/branding/upload` | authenticated | mutating | branding asset upload |
| `POST /api/image-assets/branding/complete` | authenticated | mutating | branding asset complete |
| `GET /api/my/products` | authenticated | read | my products |
| `GET /api/download-copies` | authenticated | read | download copies |
| `GET /api/my/products/:productId/downloads/:assetId` | authenticated | read | member product download |
| `GET /api/members` | authenticated | read | members |
| `POST /api/members` | authenticated | mutating | member create |
| `GET /api/members/export` | authenticated | read | members export |
| `POST /api/members/ban` | authenticated | mutating | member ban |
| `GET /api/members/:memberId/grants` | authenticated | read | member grants |
| `GET /api/members/:memberId/commerce` | authenticated | read | member commerce |
| `GET /api/members/:memberId/timeline` | authenticated | read | member timeline |
| `GET /api/members/:memberId/learning-summary` | authenticated | read | member learning summary |
| `POST /api/members/:memberId/progress-reset` | authenticated | mutating | member progress reset |
| `DELETE /api/members/:memberId` | authenticated | mutating | member remove |
| `POST /api/subscriptions/adopt` | authenticated | mutating | adopt stripe subscription |
| `GET /api/subscriptions/stripe` | authenticated | read | list stripe subscriptions |
| `POST /api/grants` | authenticated | mutating | grants create |
| `DELETE /api/grants/:grantId` | authenticated | mutating | grant revoke |
| `GET /api/api-keys` | authenticated | read | api keys |
| `POST /api/api-keys` | authenticated | mutating | api keys create |
| `DELETE /api/api-keys/:id` | authenticated | mutating | api key revoke |
| `GET /api/api-keys/shop-management` | authenticated | read | api keys shop management |
| `POST /api/api-keys/shop-management` | authenticated | mutating | api keys shop management create |
| `DELETE /api/api-keys/shop-management/:id` | authenticated | mutating | api keys shop management revoke |
| `POST /api/api-keys/shop-management/purge` | authenticated | mutating | api keys shop management purge |
| `GET /api/api-keys/shop-management/events` | authenticated | read | api keys shop management events |
| `GET /api/api-keys/application` | authenticated | read | api keys application |
| `POST /api/api-keys/application` | authenticated | mutating | api keys application create |
| `DELETE /api/api-keys/application/:id` | authenticated | mutating | api keys application revoke |
| `GET /api/api-keys/:id/import-audit` | authenticated | read | api key import audit |
| `GET /api/tenant-secrets` | authenticated | read | tenant secrets |
| `POST /api/tenant-secrets` | authenticated | mutating | tenant secret set |
| `DELETE /api/tenant-secrets/:key` | authenticated | mutating | tenant secret delete |
| `GET /api/member/settings` | authenticated | read | member settings |
| `GET /api/tenant/settings` | authenticated | read | staff-only tenant settings |
| `GET /api/tenant/team` | authenticated | read | tenant team |
| `POST /api/tenant/team` | authenticated | mutating | tenant team add |
| `POST /api/tenant/team/remove` | authenticated | mutating | tenant team remove |
| `GET /api/tenant/redirects` | authenticated | read | tenant redirects |
| `POST /api/tenant/redirects` | authenticated | mutating | tenant redirect create |
| `POST /api/tenant/redirects/update` | authenticated | mutating | tenant redirect update |
| `POST /api/tenant/redirects/remove` | authenticated | mutating | tenant redirect delete |
| `GET /api/tenant/routing` | authenticated | read | tenant routing |
| `POST /api/tenant/domains` | authenticated | mutating | tenant domain add |
| `POST /api/tenant/domains/check` | authenticated | mutating | tenant domain check |
| `POST /api/tenant/domains/storage-cors/check` | authenticated | mutating | tenant domain storage cors check |
| `POST /api/tenant/domains/remove` | authenticated | mutating | tenant domain remove |
| `GET /api/tenant/surfaces` | authenticated | read | surface assignments |
| `POST /api/tenant/surfaces` | authenticated | mutating | surface assignment set |
| `POST /api/tenant/surfaces/clear` | authenticated | mutating | surface assignment clear |
| `POST /api/tenant/settings` | authenticated | mutating | tenant settings update |
| `GET /api/onboarding` | authenticated | read | onboarding |
| `POST /api/onboarding/dismiss` | authenticated | mutating | onboarding dismiss |
| `GET /api/onboarding/setup` | authenticated | read | onboarding setup |
| `POST /api/integrations/test` | authenticated | mutating | integration test |
| `GET /api/integrations/telemetry` | authenticated | read | telemetry store |
| `POST /api/integrations/telemetry/connect` | authenticated | mutating | telemetry connect |
| `POST /api/integrations/telemetry/probe` | authenticated | mutating | telemetry probe |
| `POST /api/integrations/telemetry/disconnect` | authenticated | mutating | telemetry disconnect |
| `POST /api/integrations/storage/probe` | authenticated | mutating | storage probe |
| `POST /api/integrations/storage/configure` | authenticated | mutating | storage configure |
| `POST /api/checkout/stripe-test-session` | authenticated | mutating | stripe test session |
| `POST /api/integrations/stripe/test-mode/remove` | authenticated | mutating | stripe test remove |
| `POST /api/integrations/stripe/probe` | authenticated | mutating | stripe probe permissions |
| `POST /api/integrations/stripe/configure` | authenticated | mutating | stripe configure |
| `POST /api/integrations/ifirma/test` | authenticated | mutating | ifirma test connection |
| `POST /api/integrations/ksef/test` | authenticated | mutating | ksef test connection |
| `GET /api/integrations/bunny/videos` | authenticated | read | bunny videos |
| `POST /api/integrations/bunny/test` | authenticated | mutating | bunny test connection |
| `POST /api/products` | authenticated | mutating | products create |
| `POST /api/products/update` | authenticated | mutating | products update |
| `POST /api/products/delete` | authenticated | mutating | products delete |
| `POST /api/products/publish` | authenticated | mutating | products publish |
| `POST /api/products/unpublish` | authenticated | mutating | products unpublish |
| `POST /api/products/access-items` | authenticated | mutating | products access items |
| `GET /api/products/access-issues` | authenticated | read | products access issues |
| `GET /api/products/:productId/prices` | authenticated | read | product prices |
| `POST /api/products/prices` | authenticated | mutating | product prices create |
| `GET /api/products/:productId/stock` | authenticated | read | product stock |
| `POST /api/products/stock/enable` | authenticated | mutating | product stock enable |
| `POST /api/products/stock/adjust` | authenticated | mutating | product stock adjust |
| `POST /api/products/stock/threshold` | authenticated | mutating | product stock threshold |
| `POST /api/products/prices/deactivate` | authenticated | mutating | product price deactivate |
| `GET /api/orders` | authenticated | read | orders |
| `GET /api/orders/reconciliation` | authenticated | read | orders reconciliation |
| `GET /api/orders/rejected-payments` | authenticated | read | payment event rejections |
| `GET /api/orders/consumer-sales-summary` | authenticated | read | consumer sales summary |
| `GET /api/orders/export` | authenticated | read | orders export |
| `GET /api/orders/:orderId` | authenticated | read | order |
| `POST /api/orders/:orderId/billing-details/lookup` | authenticated | mutating | order billing lookup |
| `POST /api/orders/:orderId/billing-details` | authenticated | mutating | order billing correction |
| `POST /api/orders/:orderId/invoice` | authenticated | mutating | invoice issue |
| `POST /api/orders/:orderId/invoice/send` | authenticated | mutating | invoice send |
| `GET /api/orders/:orderId/invoice/preview` | authenticated | read | invoice preview |
| `GET /api/orders/:orderId/invoice/preview/pdf` | authenticated | read | invoice preview pdf |
| `POST /api/invoices/:invoiceId/refresh` | authenticated | mutating | invoice refresh |
| `GET /api/invoices/:invoiceId/download` | authenticated | read | invoice download |
| `GET /api/invoices/:invoiceId/upo` | authenticated | read | invoice upo download |
| `GET /api/me/invoices/:invoiceId/download` | authenticated | read | member invoice download |
| `GET /api/sales/summary` | authenticated | read | sales summary |
| `GET /api/coupons/export` | authenticated | read | coupon stats export |
| `POST /api/coupons/archive` | authenticated | mutating | coupon archive |
| `GET /api/coupons/options` | authenticated | read | coupon options |
| `GET /api/coupons` | authenticated | read | coupon stats |
| `POST /api/coupons` | authenticated | mutating | coupons create |
| `GET /api/coupons/:couponId` | authenticated | read | coupon stats detail |
| `GET /api/courses` | authenticated | read | courses |
| `POST /api/courses` | authenticated | mutating | courses create |
| `POST /api/courses/archive` | authenticated | mutating | courses archive |
| `POST /api/courses/restore` | authenticated | mutating | courses restore |
| `POST /api/courses/update` | authenticated | mutating | courses update |
| `POST /api/courses/history/edition/mark` | authenticated | mutating | lesson edition mark |
| `POST /api/courses/history/edition/unmark` | authenticated | mutating | lesson edition unmark |
| `GET /api/courses/history/version` | authenticated | read | courses history version |
| `POST /api/courses/history/restore` | authenticated | mutating | courses history restore |
| `GET /api/courses/history` | authenticated | read | courses history |
| `GET /api/modules` | authenticated | read | modules |
| `POST /api/modules` | authenticated | mutating | modules create |
| `POST /api/modules/update` | authenticated | mutating | modules update |
| `POST /api/modules/attach` | authenticated | mutating | modules attach |
| `POST /api/modules/detach` | authenticated | mutating | modules detach |
| `GET /api/lessons` | authenticated | read | lessons |
| `POST /api/lessons` | authenticated | mutating | lessons create |
| `POST /api/lessons/update` | authenticated | mutating | lessons update |
| `GET /api/lessons/references` | authenticated | read | lesson references |
| `DELETE /api/lessons/:lessonId` | authenticated | mutating | lessons delete |
| `GET /api/lessons/:lessonId/attachments` | authenticated | read | lesson attachments |
| `POST /api/lessons/:lessonId/attachments/upload` | authenticated | mutating | lesson attachment upload |
| `POST /api/lessons/:lessonId/attachments/:attachmentId/complete` | authenticated | mutating | lesson attachment complete |
| `DELETE /api/lessons/:lessonId/attachments/:attachmentId` | authenticated | mutating | lesson attachment delete |
| `GET /api/student/courses` | authenticated | read | student courses |
| `GET /api/student/courses/:courseId/structure` | authenticated | read | student course structure |
| `GET /api/student/lessons/:lessonId/attachments` | authenticated | read | student lesson attachments |
| `GET /api/student/lessons/:lessonId/attachments/:attachmentId/download` | authenticated | read | student lesson attachment download |
| `GET /api/student/lessons/:lessonId/playback` | authenticated | read | student lesson playback |
| `POST /api/student/lessons/complete` | authenticated | mutating | student lesson complete |
| `POST /api/student/lessons/uncomplete` | authenticated | mutating | student lesson uncomplete |
| `POST /api/student/progress/last-viewed` | authenticated | mutating | student last viewed |
| `GET /api/student/lessons/next` | authenticated | read | student lesson next |
| `GET /api/student/progress` | authenticated | read | student progress |
| `POST /api/posts` | authenticated | mutating | posts create |
| `POST /api/support/message` | authenticated | mutating | support message |
| `POST /api/platform/data-reset` | authenticated | mutating | platform data reset |
| `POST /api/posts/pin` | authenticated | mutating | posts pin |
| `POST /api/posts/report` | authenticated | mutating | posts report |
| `GET /api/reports` | authenticated | read | reports |
| `POST /api/reports/resolve` | authenticated | mutating | report resolve |
| `GET /api/dm-reports` | authenticated | read | dm reports |
| `POST /api/dm-reports/resolve` | authenticated | mutating | dm report resolve |
| `POST /api/posts/update` | authenticated | mutating | posts update |
| `DELETE /api/posts/:postId/permanent` | authenticated | mutating | posts purge |
| `DELETE /api/posts/:postId` | authenticated | mutating | posts delete |
| `GET /api/discussion` | authenticated | read | discussion |
| `GET /api/discussion/threads/:postId` | authenticated | read | discussion thread |
| `POST /api/discussion/subscribe` | authenticated | mutating | thread subscribe |
| `POST /api/discussion/mute` | authenticated | mutating | thread mute |
| `GET /api/posts/search` | authenticated | read | posts search |
| `POST /api/posts/react` | authenticated | mutating | posts react |
| `POST /api/posts/unreact` | authenticated | mutating | posts unreact |
| `GET /api/spaces` | authenticated | read | spaces |
| `GET /api/spaces/staff` | authenticated | read | spaces staff |
| `POST /api/spaces/archive` | authenticated | mutating | spaces archive |
| `POST /api/spaces` | authenticated | mutating | spaces create |
| `POST /api/spaces/update` | authenticated | mutating | spaces update |
| `DELETE /api/spaces/:spaceId` | authenticated | mutating | spaces delete |
| `GET /api/spaces/:spaceId/feed` | authenticated | read | space feed |
| `POST /api/spaces/follow` | authenticated | mutating | space follow |
| `POST /api/spaces/unfollow` | authenticated | mutating | space unfollow |
| `POST /api/spaces/:spaceId/seen` | authenticated | mutating | space seen |
| `GET /api/spaces/:spaceId/events` | authenticated | read | events by space |
| `GET /api/member/upcoming-events` | authenticated | read | member upcoming events |
| `POST /api/events` | authenticated | mutating | events create |
| `POST /api/events/update` | authenticated | mutating | events update |
| `POST /api/events/rsvp` | authenticated | mutating | event rsvp |
| `GET /api/events/:eventId/ics` | authenticated | read | event ics |
| `GET /api/events/:eventId` | authenticated | read | event get |
| `DELETE /api/events/:eventId` | authenticated | mutating | events delete |
| `GET /api/notifications` | authenticated | read | notifications |
| `POST /api/notifications/read` | authenticated | mutating | notification read |
| `POST /api/notifications/read-all` | authenticated | mutating | notifications read all |
| `GET /api/notifications/unread-count` | authenticated | read | notifications unread |
| `GET /api/messages` | authenticated | read | messages list |
| `GET /api/messages/unread-count` | authenticated | read | messages unread |
| `POST /api/messages/start` | authenticated | mutating | messages start |
| `POST /api/messages/send` | authenticated | mutating | messages send |
| `POST /api/messages/read` | authenticated | mutating | messages read |
| `POST /api/messages/block` | authenticated | mutating | messages block |
| `POST /api/messages/unblock` | authenticated | mutating | messages unblock |
| `POST /api/messages/report` | authenticated | mutating | messages report |
| `GET /api/messages/:conversationId` | authenticated | read | messages thread |
| `GET /api/notifications/stream` | authenticated | read | notifications stream |
| `GET /*` | public | mutating | Tenant redirects increment a rate-limited aggregate hit counter; social previews remain read-only |
