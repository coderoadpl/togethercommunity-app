# Server route table

Generated from the Hono route table by `pnpm exec tsx scripts/generate-route-table.mjs`.
Self-authenticating routes enforce their own session or credential before the shared tenant identity middleware.
Local-development-only routes are registered exclusively when the process runs locally (`NODE_ENV` other than `production` with `APP_ENV` unset or `development`); production, staging and preview never mount them.
The [Buyer timeline reference](buyer-timeline.md#staff-api) documents the staff API and its response envelopes.
Handlers that share a method, path, access and purpose — such as the two `GET /*` catch-alls — are listed once.
Host class says which hosts of a workspace answer an API route; [API host classes](security.md#api-host-classes) defines the classes. Routes outside `/api/` have no host class and show `—`.
An `issuer only` qualifier identifies the earlier provider boundary: these routes answer only on the issuer host when the provider is enabled, and answer not-found everywhere when it is disabled. Their account class applies only after that boundary admits the request.

| Route | Access | Host class | Operation | Purpose |
|---|---|---|---|---|
| `GET /.well-known/together-domain-check` | public | — | read | Bounded DNS domain routing challenge without tenant or session access |
| `POST /api/webhooks/furgonetka/:capability` | public | platform | mutating | Capability-scoped Furgonetka tracking signal |
| `GET /api/oauth2/.well-known/openid-configuration` | public | account (issuer only) | read | OpenID Connect discovery |
| `GET /api/oauth2/.well-known/jwks.json` | public | account (issuer only) | read | Public OIDC signing keys |
| `GET /api/oauth2/authorize` | public | account (issuer only) | mutating | Rate-limited authorization request for a registered client |
| `POST /api/oauth2/token` | self-authenticating | account (issuer only) | mutating | Confidential OAuth client exchanges a single-use authorization code |
| `GET /api/oauth2/userinfo` | self-authenticating | account (issuer only) | read | Scope-limited identity claims with an OAuth access token |
| `POST /api/oauth2/userinfo` | self-authenticating | account (issuer only) | read | Scope-limited identity claims with an OAuth access token |
| `GET /api/webhooks/shipx/:capability` | public | platform | read | Capability-scoped InPost ShipX URL verification |
| `POST /api/webhooks/shipx/:capability` | public | platform | mutating | Capability-scoped InPost ShipX tracking signal |
| `GET /offer/:slug` | public | — | read | Sales-link metadata and checkout redirect without creating sessions for crawlers; hosts without Checkout redirect to the Checkout origin or, with the built-in storefront, to the Storefront origin unless they serve the Storefront |
| `POST /api/public/sales-links/:slug/checkout` | public | checkout | mutating | Rate-limited direct sales-link checkout session creation |
| `POST /api/public/meta-capi/consent` | public | checkout | mutating | Rate-limited JSON consent decision with an opaque checkout or order credential; no cross-origin writes |
| `POST /api/public/account/email-change/confirm` | public | any | mutating | Rate-limited single-use address change confirmation with an opaque token bound to the account, the new address and the workspace |
| `GET /manifest.webmanifest` | public | — | read | PWA web app manifest with tenant name |
| `GET /robots.txt` | public | — | read | Tenant crawler policy must bypass the SPA and social preview fallback |
| `GET /sitemap.xml` | public | — | read | Tenant public navigation must be discoverable at its canonical origin |
| `GET /api/health/live` | public | any | read | Process liveness check |
| `GET /api/health/ready` | public | any | read | Database and migration readiness check |
| `GET /api/health` | public | any | read | Runtime health check |
| `GET /api/health/deep` | public | any | read | Aggregated production readiness probe over every tenant |
| `OPTIONS /api/public/surveys/:slug` | public | any | read | Active workspace survey definition without an account |
| `OPTIONS /api/public/surveys/:slug/submit` | public | any | read | Tenant-origin survey submission preflight |
| `OPTIONS /api/public/offer` | public | any | read | Public offer discovery |
| `OPTIONS /api/public/sales-links/:slug` | public | any | read | Active workspace sales-link offer and product VAT lines |
| `OPTIONS /api/public/navigation` | public | any | read | Anonymous tenant-home navigation |
| `OPTIONS /api/public/surfaces` | public | any | read | Surfaces of the requesting host and their origins |
| `OPTIONS /api/public/courses/:courseId/structure` | public | any | read | Public course program without lesson content |
| `OPTIONS /api/public/spaces/:spaceId/feed` | public | any | read | Read-only feed of a publicly readable space |
| `OPTIONS /api/public/spaces/:spaceId/posts/:postId` | public | any | read | Read-only thread of a publicly readable space |
| `OPTIONS /api/public/spaces/:spaceId/events` | public | any | read | Read-only events of a publicly readable space |
| `OPTIONS /api/public/spaces/:spaceId/events/:eventId` | public | any | read | Read-only event of a publicly readable space |
| `OPTIONS /api/student/lessons/:lessonId` | public | any | read | Free lesson preview |
| `OPTIONS /api/student/lessons/:lessonId/editions` | public | any | read | Free lesson preview editions with the current lesson access check |
| `OPTIONS /api/student/lessons/:lessonId/editions/:number` | public | any | read | Free lesson preview edition with the current lesson access check |
| `OPTIONS /api/public/payment-config` | public | any | read | Checkout capability discovery |
| `OPTIONS /api/public/checkout/session-status` | public | any | read | Rate-limited checkout payment confirmation with opt-in purchase analytics and, for Meta conversions, the order consent state with locale-resolved consent copy; no buyer name, email or address |
| `OPTIONS /api/public/checkout/coupon` | public | any | read | Read-only coupon validation |
| `OPTIONS /api/public/checkout/session` | public | any | read | Checkout session start preflight |
| `OPTIONS /api/public/auth-config` | public | account | read | Login capability discovery |
| `OPTIONS /api/public/auth-resolve` | public | account | read | Constant sign-in method list; no identifier is read |
| `GET /api/public/assets/:kind/:file` | public | any | read | Tenant image assets (covers, branding) redirected from private BYO storage with cross-origin embedding allowed |
| `GET /api/public/orders/qr/:token` | public | any | read | Opaque order token QR image without order or buyer details; verification requires staff authorization |
| `GET /api/public/offer` | public | any | read | Public offer discovery |
| `GET /api/public/navigation` | public | any | read | Anonymous tenant-home navigation |
| `GET /api/public/surfaces` | public | any | read | Surfaces of the requesting host and their origins |
| `GET /api/public/courses/:courseId/structure` | public | any | read | Public course program without lesson content |
| `GET /api/public/spaces/:spaceId/feed` | public | any | read | Read-only feed of a publicly readable space |
| `GET /api/public/spaces/:spaceId/posts/:postId` | public | any | read | Read-only thread of a publicly readable space |
| `GET /api/public/spaces/:spaceId/events` | public | any | read | Read-only events of a publicly readable space |
| `GET /api/public/spaces/:spaceId/events/:eventId` | public | any | read | Read-only event of a publicly readable space |
| `GET /api/public/sales-links/:slug` | public | any | read | Active workspace sales-link offer and product VAT lines |
| `GET /api/public/surveys/:slug` | public | any | read | Active workspace survey definition without an account |
| `POST /api/public/surveys/:slug/submit` | public | any | mutating | Rate-limited survey responses with form token and honeypot checks |
| `GET /api/student/lessons/:lessonId/editions` | public | any | read | Free lesson preview editions with the current lesson access check |
| `GET /api/student/lessons/:lessonId/editions/:number` | public | any | read | Free lesson preview edition with the current lesson access check |
| `GET /api/student/lessons/:lessonId` | public | any | read | Free lesson preview |
| `GET /api/public/checkout/session-status` | public | any | read | Rate-limited checkout payment confirmation with opt-in purchase analytics and, for Meta conversions, the order consent state with locale-resolved consent copy; no buyer name, email or address |
| `GET /api/public/payment-config` | public | any | read | Checkout capability discovery |
| `GET /api/public/parcel-lockers/:code` | public | any | read | Rate-limited same-origin parcel locker lookup at the carrier for a workspace with a locker delivery option; code pattern-checked before the call |
| `POST /api/public/checkout/inline-retire` | public | any | mutating | Rate-limited expiry of the inline payment session recorded for a random checkout attempt id; reveals only whether one was retired |
| `POST /api/public/checkout/test-purchase` | public | checkout | mutating | Rate-limited single-use exchange of a test purchase token minted in Studio for a host-only test-mode marker of the same workspace and host; one answer for every refusal |
| `POST /api/public/checkout/billing-lookup` | public | any | read | Rate-limited public JSON lookup of VAT register billing fields; no request-origin check and no changes to checkout |
| `POST /api/public/checkout/coupon` | public | any | read | Read-only coupon validation |
| `POST /api/public/checkout/session` | public | any | mutating | Checkout session start |
| `GET /api/public/auth-config` | public | account | read | Login capability discovery |
| `POST /api/public/auth-resolve` | public | account | read | Constant sign-in method list; no identifier is read |
| `POST /api/auth/sign-in/magic-link` | public | account | mutating | Login, recovery, and magic-link authentication surface |
| `POST /api/auth/request-password-reset` | public | account | mutating | Login, recovery, and magic-link authentication surface |
| `POST /api/auth/sign-up/email` | public | account | mutating | Login, recovery, and magic-link authentication surface |
| `POST /api/auth/send-verification-email` | public | account | mutating | Login, recovery, and magic-link authentication surface |
| `GET /api/auth/*` | public | account | read | Authentication callbacks and session reads |
| `POST /api/auth/*` | public | account | mutating | Login, recovery, and magic-link authentication surface |
| `POST /api/webhooks/ses/:webhookToken` | public | platform | mutating | Amazon SNS delivery webhook |
| `POST /u/:token` | public | — | mutating | Unsubscribe preference changes |
| `POST /u/:token/confirm` | public | — | mutating | Unsubscribe preference changes |
| `POST /u/:token/all` | public | — | mutating | Unsubscribe preference changes |
| `POST /u/:token/preferences` | public | — | mutating | Unsubscribe preference changes from a form post; a body of another media type answers 415 and a malformed form 400 |
| `GET /u/:token` | public | — | read | Unsubscribe preference page |
| `GET /marketing/confirm/:token` | public | — | read | Double opt-in confirmation page |
| `POST /marketing/confirm/:token` | public | — | mutating | Double opt-in confirmation |
| `GET /legal/:slug` | public | — | read | Latest public legal document |
| `GET /legal/:slug/v/:version` | public | — | read | Versioned public legal document |
| `GET /marketing/forms/:slug` | public | — | read | Hosted tenant newsletter signup form with explicit consent wording |
| `GET /marketing/forms/:slug/thanks` | public | — | read | Generic signup acknowledgement without recipient information |
| `OPTIONS /api/public/marketing/forms/:slug/submit` | public | any | read | Form-specific allow-listed JSON submission preflight |
| `POST /api/public/marketing/forms/:slug/submit` | public | any | mutating | Rate-limited public signup recording contacts, consent evidence and confirmation mail requests |
| `POST /api/webhooks/stripe-organization/:organizationId` | public | platform | mutating | Stripe payment webhook |
| `POST /api/webhooks/stripe/:tenantId` | public | platform | mutating | Stripe payment webhook |
| `GET /api/oauth2/consent-requests/:id` | self-authenticating | account (issuer only) | mutating | Bind a pending OAuth authorization request to the browser session |
| `POST /api/oauth2/consent-requests/:id/decision` | self-authenticating | account (issuer only) | mutating | Record OAuth consent with recent authentication |
| `POST /api/internal/tenants/provision` | self-authenticating | platform | mutating | operator tenant provision |
| `GET /api/internal/tenants/:slug/readiness` | self-authenticating | platform | read | operator tenant readiness |
| `POST /api/internal/erasure/backfill-addresses` | self-authenticating | platform | mutating | operator erasure backfill |
| `POST /api/internal/organizations` | self-authenticating | platform | mutating | operator organization create |
| `POST /api/internal/organizations/:organizationId/limits` | self-authenticating | platform | mutating | operator organization limits |
| `POST /api/internal/dispatch-email` | self-authenticating | platform | mutating | email dispatch |
| `GET /api/internal/dispatch-email` | self-authenticating | platform | read | api internal dispatch-email |
| `POST /api/internal/dispatch-auto-invoices` | self-authenticating | platform | mutating | auto invoice dispatch |
| `GET /api/internal/dispatch-auto-invoices` | self-authenticating | platform | read | api internal dispatch-auto-invoices |
| `POST /api/internal/domain-check` | self-authenticating | platform | mutating | tenant domain dispatch |
| `POST /api/internal/reseed-acme` | self-authenticating | platform | mutating | smoke tenant reseed |
| `POST /api/internal/sanitize-staging-secrets` | self-authenticating | platform | mutating | sanitize staging secrets |
| `GET /api/internal/auth-send-log/latest` | self-authenticating | platform | read | auth send log latest |
| `GET /api/internal/secret-fingerprints` | self-authenticating | platform | read | secret fingerprints |
| `GET /api/internal/domain-check` | self-authenticating | platform | read | api internal domain-check |
| `POST /api/internal/dispatch-ksef` | self-authenticating | platform | mutating | ksef dispatch |
| `GET /api/internal/dispatch-ksef` | self-authenticating | platform | read | api internal dispatch-ksef |
| `GET /api/internal/scheduler-runs` | self-authenticating | platform | read | global scheduler runs |
| `GET /api/internal/scheduler-runs/:id` | self-authenticating | platform | read | global scheduler run |
| `POST /api/public/terms-consent` | self-authenticating | account | mutating | terms consent |
| `POST /api/tenants` | self-authenticating | account | mutating | tenants create |
| `POST /api/dev/simulate-purchase` | local-development-only | platform | mutating | dev simulate purchase |
| `GET /api/dev/magic-link` | local-development-only | platform | read | dev magic link |
| `GET /api/dev/email` | local-development-only | platform | read | dev email |
| `POST /api/dev/grant` | local-development-only | platform | mutating | dev grant |
| `POST /api/dev/subscriptions/simulate-cycle` | local-development-only | platform | mutating | dev subscription simulate cycle |
| `POST /api/dev/subscriptions/simulate-failure` | local-development-only | platform | mutating | dev subscription simulate failure |
| `POST /api/m2m/enroll` | self-authenticating | any | mutating | m2m enroll |
| `POST /api/m2m/subscriptions/adopt` | self-authenticating | any | mutating | m2m adopt stripe subscription |
| `GET /api/m2m/subscriptions/stripe` | self-authenticating | any | read | m2m list stripe subscriptions |
| `POST /api/m2m/transactional/messages` | self-authenticating | any | mutating | m2m transactional messages create |
| `GET /api/m2m/transactional/messages/:id` | self-authenticating | any | read | m2m transactional message |
| `POST /api/m2m/marketing/messages` | self-authenticating | any | mutating | marketing messages create |
| `GET /api/m2m/marketing/eligibility` | self-authenticating | any | read | marketing eligibility |
| `POST /api/m2m/marketing/consents` | self-authenticating | any | mutating | marketing consents |
| `GET /api/m2m/marketing/suppressions` | self-authenticating | any | read | marketing suppressions |
| `POST /api/m2m/marketing/suppressions` | self-authenticating | any | mutating | marketing suppressions create |
| `GET /api/m2m/marketing/messages` | self-authenticating | any | read | marketing messages |
| `GET /api/m2m/marketing/messages/:id` | self-authenticating | any | read | marketing message |
| `GET /api/m2m/marketing/consent-definitions` | self-authenticating | any | read | api m2m marketing consent-definitions |
| `GET /api/m2m/marketing/templates` | self-authenticating | any | read | marketing templates |
| `POST /api/internal/marketing/tick` | self-authenticating | platform | mutating | marketing tick |
| `GET /api/internal/marketing/tick` | self-authenticating | platform | read | marketing worker |
| `GET /api/m2m/marketing/contacts` | self-authenticating | any | read | m2m list marketing contacts |
| `GET /api/m2m/marketing/contacts/export` | self-authenticating | any | read | m2m export marketing contacts |
| `POST /api/m2m/marketing/contacts` | self-authenticating | any | mutating | m2m upsert marketing contact |
| `GET /api/m2m/marketing/contacts/:id` | self-authenticating | any | read | m2m get marketing contact |
| `POST /api/m2m/marketing/contacts/:id/update` | self-authenticating | any | mutating | m2m update marketing contact |
| `POST /api/m2m/marketing/contacts/:id/archive` | self-authenticating | any | mutating | m2m archive marketing contact |
| `POST /api/m2m/marketing/contacts/:id/restore` | self-authenticating | any | mutating | m2m restore marketing contact |
| `GET /api/m2m/marketing/lists` | self-authenticating | any | read | m2m list marketing lists |
| `POST /api/m2m/marketing/lists` | self-authenticating | any | mutating | m2m create marketing list |
| `GET /api/m2m/marketing/lists/:id` | self-authenticating | any | read | m2m get marketing list |
| `POST /api/m2m/marketing/lists/:id/update` | self-authenticating | any | mutating | m2m update marketing list |
| `POST /api/m2m/marketing/lists/:id/archive` | self-authenticating | any | mutating | m2m archive marketing list |
| `POST /api/m2m/marketing/lists/:id/add` | self-authenticating | any | mutating | m2m add marketing list contacts |
| `POST /api/m2m/marketing/lists/:id/remove` | self-authenticating | any | mutating | m2m remove marketing list contacts |
| `POST /api/m2m/marketing/lists/:id/preview` | self-authenticating | any | mutating | m2m preview marketing list |
| `GET /api/m2m/marketing/lists/:id/contacts` | self-authenticating | any | read | m2m get marketing list contacts |
| `POST /api/m2m/marketing/contact-imports` | self-authenticating | any | mutating | m2m create marketing contact import |
| `POST /api/m2m/marketing/contact-imports/:id/rows` | self-authenticating | any | mutating | m2m append marketing contact import rows |
| `POST /api/m2m/marketing/contact-imports/:id/validate` | self-authenticating | any | mutating | m2m validate marketing contact import |
| `POST /api/m2m/marketing/contact-imports/:id/commit` | self-authenticating | any | mutating | m2m commit marketing contact import |
| `GET /api/m2m/marketing/contact-imports/:id` | self-authenticating | any | read | m2m get marketing contact import |
| `GET /api/m2m/marketing/contact-imports/:id/rows` | self-authenticating | any | read | m2m get marketing contact import rows |
| `POST /api/m2m/marketing/contact-imports/:id/retry` | self-authenticating | any | mutating | m2m retry marketing contact import |
| `POST /api/m2m/marketing/contact-imports/:id/cancel` | self-authenticating | any | mutating | m2m cancel marketing contact import |
| `POST /api/m2m/marketing/suppressions/import` | self-authenticating | any | mutating | m2m import marketing suppressions |
| `POST /api/m2m/marketing/contact-imports/:id/process` | self-authenticating | any | mutating | m2m process marketing contact import |
| `POST /api/m2m/marketing/contacts/sync` | self-authenticating | any | mutating | m2m sync marketing member contacts |
| `GET /api/internal/marketing/imports/tick` | self-authenticating | platform | read | marketing imports tick |
| `POST /api/m2m/import/validate` | self-authenticating | any | mutating | m2m import validate |
| `POST /api/m2m/import/courses` | self-authenticating | any | mutating | m2m import courses |
| `POST /api/m2m/import/modules` | self-authenticating | any | mutating | m2m import modules |
| `POST /api/m2m/import/lessons` | self-authenticating | any | mutating | m2m import lessons |
| `POST /api/m2m/import/products` | self-authenticating | any | mutating | m2m import products |
| `POST /api/m2m/import/redirects` | self-authenticating | any | mutating | m2m import redirects |
| `POST /api/m2m/import/members` | self-authenticating | any | mutating | m2m import members |
| `POST /api/m2m/import/grants` | self-authenticating | any | mutating | m2m import grants |
| `POST /api/m2m/import/progress` | self-authenticating | any | mutating | m2m import progress |
| `GET /api/reports/activity-summary` | self-authenticating | any | read | activity summary |
| `GET /api/reports/member-activity` | self-authenticating | any | read | member activity |
| `POST /api/m2m/entitlements/check` | self-authenticating | any | mutating | m2m entitlement check |
| `GET /api/m2m/shop/products` | self-authenticating | any | read | api m2m shop products |
| `POST /api/m2m/shop/products` | self-authenticating | any | mutating | api m2m shop products |
| `POST /api/m2m/shop/products/update` | self-authenticating | any | mutating | api m2m shop products update |
| `POST /api/m2m/shop/products/publish` | self-authenticating | any | mutating | api m2m shop products publish |
| `POST /api/m2m/shop/products/unpublish` | self-authenticating | any | mutating | api m2m shop products unpublish |
| `POST /api/m2m/shop/products/delete` | self-authenticating | any | mutating | api m2m shop products delete |
| `POST /api/m2m/shop/products/access` | self-authenticating | any | mutating | api m2m shop products access |
| `GET /api/m2m/shop/products/:productId/prices` | self-authenticating | any | read | api m2m shop products productId prices |
| `POST /api/m2m/shop/products/prices` | self-authenticating | any | mutating | api m2m shop products prices |
| `POST /api/m2m/shop/products/prices/deactivate` | self-authenticating | any | mutating | api m2m shop products prices deactivate |
| `GET /api/m2m/shop/products/:productId/stock` | self-authenticating | any | read | api m2m shop products productId stock |
| `POST /api/m2m/shop/products/stock/enable` | self-authenticating | any | mutating | api m2m shop products stock enable |
| `POST /api/m2m/shop/products/stock/adjust` | self-authenticating | any | mutating | api m2m shop products stock adjust |
| `POST /api/m2m/shop/products/stock/threshold` | self-authenticating | any | mutating | api m2m shop products stock threshold |
| `GET /api/m2m/shop/orders` | self-authenticating | any | read | api m2m shop orders |
| `GET /api/m2m/shop/orders/export` | self-authenticating | any | read | api m2m shop orders export |
| `GET /api/m2m/shop/orders/packing-list` | self-authenticating | any | read | api m2m shop orders packing-list |
| `GET /api/m2m/shop/orders/verify/:reference` | self-authenticating | any | read | api m2m shop orders verify reference |
| `GET /api/m2m/shop/orders/:orderId` | self-authenticating | any | read | api m2m shop orders orderId |
| `POST /api/m2m/shop/orders/:orderId/ship` | self-authenticating | any | mutating | api m2m shop orders orderId ship |
| `POST /api/m2m/shop/orders/:orderId/lines/:productId/issue` | self-authenticating | any | mutating | api m2m shop orders orderId lines productId issue |
| `GET /api/m2m/shop/orders/:orderId/furgonetka` | self-authenticating | any | read | api m2m shop orders orderId furgonetka |
| `POST /api/m2m/shop/orders/:orderId/furgonetka/quote` | self-authenticating | any | mutating | api m2m shop orders orderId furgonetka quote |
| `POST /api/m2m/shop/orders/:orderId/furgonetka` | self-authenticating | any | mutating | api m2m shop orders orderId furgonetka |
| `POST /api/m2m/shop/orders/:orderId/furgonetka/refresh` | self-authenticating | any | mutating | api m2m shop orders orderId furgonetka refresh |
| `POST /api/m2m/shop/orders/:orderId/furgonetka/discard` | self-authenticating | any | mutating | api m2m shop orders orderId furgonetka discard |
| `POST /api/m2m/shop/orders/:orderId/furgonetka/label` | self-authenticating | any | mutating | api m2m shop orders orderId furgonetka label |
| `GET /api/m2m/shop/orders/:orderId/shipx` | self-authenticating | any | read | api m2m shop orders orderId shipx |
| `POST /api/m2m/shop/orders/:orderId/shipx` | self-authenticating | any | mutating | api m2m shop orders orderId shipx |
| `POST /api/m2m/shop/orders/:orderId/shipx/refresh` | self-authenticating | any | mutating | api m2m shop orders orderId shipx refresh |
| `POST /api/m2m/shop/orders/:orderId/shipx/discard` | self-authenticating | any | mutating | api m2m shop orders orderId shipx discard |
| `POST /api/m2m/shop/orders/:orderId/shipx/label` | self-authenticating | any | mutating | api m2m shop orders orderId shipx label |
| `GET /api/m2m/shop/settings` | self-authenticating | any | read | api m2m shop settings |
| `POST /api/m2m/shop/settings` | self-authenticating | any | mutating | api m2m shop settings |
| `POST /api/m2m/shop/image-assets/branding/upload` | self-authenticating | any | mutating | api m2m shop image-assets branding upload |
| `POST /api/m2m/shop/image-assets/branding/complete` | self-authenticating | any | mutating | api m2m shop image-assets branding complete |
| `POST /api/m2m/shop/image-assets/product-cover/upload` | self-authenticating | any | mutating | api m2m shop image-assets product-cover upload |
| `POST /api/m2m/shop/image-assets/product-cover/complete` | self-authenticating | any | mutating | api m2m shop image-assets product-cover complete |
| `POST /api/m2m/shop/image-assets/product-image/upload` | self-authenticating | any | mutating | api m2m shop image-assets product-image upload |
| `POST /api/m2m/shop/image-assets/product-image/complete` | self-authenticating | any | mutating | api m2m shop image-assets product-image complete |
| `GET /api/m2m/shop/sales-links` | self-authenticating | any | read | api m2m shop sales-links |
| `GET /api/m2m/shop/sales-links/:id` | self-authenticating | any | read | api m2m shop sales-links id |
| `POST /api/m2m/shop/sales-links` | self-authenticating | any | mutating | api m2m shop sales-links |
| `POST /api/m2m/shop/sales-links/:id` | self-authenticating | any | mutating | api m2m shop sales-links id |
| `DELETE /api/m2m/shop/sales-links/:id` | self-authenticating | any | mutating | api m2m shop sales-links id |
| `POST /api/m2m/shop/downloads/upload` | self-authenticating | any | mutating | api m2m shop downloads upload |
| `POST /api/m2m/shop/downloads/complete` | self-authenticating | any | mutating | api m2m shop downloads complete |
| `POST /api/m2m/shop/downloads/copy` | self-authenticating | any | mutating | api m2m shop downloads copy |
| `GET /api/m2m/shop/downloads/staged` | self-authenticating | any | read | api m2m shop downloads staged |
| `DELETE /api/m2m/shop/downloads/staged/:id` | self-authenticating | any | mutating | api m2m shop downloads staged id |
| `GET /api/m2m/shop/products/:productId/downloads` | self-authenticating | any | read | api m2m shop products productId downloads |
| `POST /api/m2m/shop/products/downloads` | self-authenticating | any | mutating | api m2m shop products downloads |
| `POST /api/m2m/shop/products/downloads/replace` | self-authenticating | any | mutating | api m2m shop products downloads replace |
| `POST /api/m2m/shop/products/downloads/remove` | self-authenticating | any | mutating | api m2m shop products downloads remove |
| `GET /api/m2m/shop/integrations/secrets` | self-authenticating | any | read | api m2m shop integrations secrets |
| `POST /api/m2m/shop/integrations/secrets` | self-authenticating | any | mutating | api m2m shop integrations secrets |
| `DELETE /api/m2m/shop/integrations/secrets/:key` | self-authenticating | any | mutating | api m2m shop integrations secrets key |
| `POST /api/m2m/shop/integrations/stripe/configure` | self-authenticating | any | mutating | api m2m shop integrations stripe configure |
| `POST /api/m2m/shop/integrations/stripe/probe` | self-authenticating | any | mutating | api m2m shop integrations stripe probe |
| `POST /api/m2m/shop/integrations/storage/configure` | self-authenticating | any | mutating | api m2m shop integrations storage configure |
| `GET /api/m2m/shop/integrations/shipx` | self-authenticating | any | read | api m2m shop integrations shipx |
| `POST /api/m2m/shop/integrations/shipx/configure` | self-authenticating | any | mutating | api m2m shop integrations shipx configure |
| `GET /api/m2m/shop/integrations/shipx/sender` | self-authenticating | any | read | api m2m shop integrations shipx sender |
| `POST /api/m2m/shop/integrations/shipx/sender` | self-authenticating | any | mutating | api m2m shop integrations shipx sender |
| `GET /api/m2m/shop/integrations/furgonetka` | self-authenticating | any | read | api m2m shop integrations furgonetka |
| `POST /api/m2m/shop/integrations/furgonetka/configure` | self-authenticating | any | mutating | api m2m shop integrations furgonetka configure |
| `GET /api/m2m/shop/integrations/furgonetka/services` | self-authenticating | any | read | api m2m shop integrations furgonetka services |
| `GET /api/m2m/shop/proposals` | self-authenticating | any | read | api m2m shop proposals |
| `GET /api/m2m/shop/proposals/:id` | self-authenticating | any | read | api m2m shop proposals id |
| `POST /api/m2m/shop/proposals/:id/withdraw` | self-authenticating | any | mutating | api m2m shop proposals id withdraw |
| `POST /api/m2m/shop/proposals/groups` | self-authenticating | any | mutating | api m2m shop proposals groups |
| `GET /api/m2m/shop/proposals/groups/:id` | self-authenticating | any | read | api m2m shop proposals groups id |
| `POST /api/m2m/shop/proposals/groups/:id/withdraw` | self-authenticating | any | mutating | api m2m shop proposals groups id withdraw |
| `GET /api/m2m/shop/courses` | self-authenticating | any | read | api m2m shop courses |
| `GET /api/m2m/shop/courses/:id` | self-authenticating | any | read | api m2m shop courses id |
| `GET /api/m2m/shop/modules` | self-authenticating | any | read | api m2m shop modules |
| `GET /api/m2m/shop/lessons` | self-authenticating | any | read | api m2m shop lessons |
| `GET /api/m2m/shop/lessons/:id` | self-authenticating | any | read | api m2m shop lessons id |
| `POST /api/m2m/shop/courses` | self-authenticating | any | mutating | api m2m shop courses |
| `POST /api/m2m/shop/courses/:id` | self-authenticating | any | mutating | api m2m shop courses id |
| `POST /api/m2m/shop/courses/:id/update` | self-authenticating | any | mutating | api m2m shop courses id update |
| `POST /api/m2m/shop/courses/:id/archive` | self-authenticating | any | mutating | api m2m shop courses id archive |
| `POST /api/m2m/shop/courses/:id/restore` | self-authenticating | any | mutating | api m2m shop courses id restore |
| `POST /api/m2m/shop/lessons` | self-authenticating | any | mutating | api m2m shop lessons |
| `POST /api/m2m/shop/modules` | self-authenticating | any | mutating | api m2m shop modules |
| `POST /api/m2m/shop/lessons/:id` | self-authenticating | any | mutating | api m2m shop lessons id |
| `POST /api/m2m/shop/lessons/:id/content` | self-authenticating | any | mutating | api m2m shop lessons id content |
| `POST /api/m2m/shop/lessons/:id/duration` | self-authenticating | any | mutating | api m2m shop lessons id duration |
| `POST /api/m2m/shop/lessons/:id/preview` | self-authenticating | any | mutating | api m2m shop lessons id preview |
| `POST /api/m2m/shop/modules/:id` | self-authenticating | any | mutating | api m2m shop modules id |
| `GET /api/m2m/shop/coupons` | self-authenticating | any | read | api m2m shop coupons |
| `GET /api/m2m/shop/coupons/:id` | self-authenticating | any | read | api m2m shop coupons id |
| `POST /api/m2m/shop/coupons` | self-authenticating | any | mutating | api m2m shop coupons |
| `POST /api/m2m/shop/coupons/:id/archive` | self-authenticating | any | mutating | api m2m shop coupons id archive |
| `POST /api/m2m/shop/purchase-smoke/checkouts` | self-authenticating | any | mutating | api m2m shop purchase-smoke checkouts |
| `GET /api/m2m/shop/purchase-smoke/checkouts/:reference/result` | self-authenticating | any | read | api m2m shop purchase-smoke checkouts reference result |
| `GET /api/marketing/consent-definitions` | authenticated | account | read | marketing consent definitions |
| `GET /api/marketing/scheduler-runs` | authenticated | account | read | tenant scheduler runs |
| `GET /api/marketing/scheduler-runs/:id` | authenticated | account | read | tenant scheduler run |
| `POST /api/marketing/contact-imports/upload` | authenticated | account | mutating | marketing contact import upload |
| `POST /api/marketing/contact-imports/:id/preview` | authenticated | account | mutating | marketing contact import preview |
| `GET /api/marketing/contacts` | authenticated | account | read | list marketing contacts |
| `GET /api/marketing/contacts/export` | authenticated | account | read | export marketing contacts |
| `POST /api/marketing/contacts` | authenticated | account | mutating | upsert marketing contact |
| `GET /api/marketing/contacts/:id` | authenticated | account | read | get marketing contact |
| `POST /api/marketing/contacts/:id/update` | authenticated | account | mutating | update marketing contact |
| `POST /api/marketing/contacts/:id/archive` | authenticated | account | mutating | archive marketing contact |
| `POST /api/marketing/contacts/:id/restore` | authenticated | account | mutating | restore marketing contact |
| `GET /api/marketing/lists` | authenticated | account | read | list marketing lists |
| `POST /api/marketing/lists` | authenticated | account | mutating | create marketing list |
| `GET /api/marketing/lists/:id` | authenticated | account | read | get marketing list |
| `POST /api/marketing/lists/:id/update` | authenticated | account | mutating | update marketing list |
| `POST /api/marketing/lists/:id/archive` | authenticated | account | mutating | archive marketing list |
| `POST /api/marketing/lists/:id/add` | authenticated | account | mutating | add marketing list contacts |
| `POST /api/marketing/lists/:id/remove` | authenticated | account | mutating | remove marketing list contacts |
| `POST /api/marketing/lists/:id/preview` | authenticated | account | mutating | preview marketing list |
| `GET /api/marketing/lists/:id/contacts` | authenticated | account | read | get marketing list contacts |
| `POST /api/marketing/contact-imports` | authenticated | account | mutating | create marketing contact import |
| `POST /api/marketing/contact-imports/:id/rows` | authenticated | account | mutating | append marketing contact import rows |
| `POST /api/marketing/contact-imports/:id/validate` | authenticated | account | mutating | validate marketing contact import |
| `POST /api/marketing/contact-imports/:id/commit` | authenticated | account | mutating | commit marketing contact import |
| `GET /api/marketing/contact-imports/:id` | authenticated | account | read | get marketing contact import |
| `GET /api/marketing/contact-imports/:id/rows` | authenticated | account | read | get marketing contact import rows |
| `POST /api/marketing/contact-imports/:id/retry` | authenticated | account | mutating | retry marketing contact import |
| `POST /api/marketing/contact-imports/:id/cancel` | authenticated | account | mutating | cancel marketing contact import |
| `POST /api/marketing/suppressions/import` | authenticated | account | mutating | import marketing suppressions |
| `POST /api/marketing/contact-imports/:id/process` | authenticated | account | mutating | process marketing contact import |
| `POST /api/marketing/contacts/sync` | authenticated | account | mutating | sync marketing member contacts |
| `GET /api/marketing/forms` | authenticated | account | read | list marketing signup forms |
| `GET /api/marketing/forms/:slug` | authenticated | account | read | get marketing signup form |
| `POST /api/marketing/forms` | authenticated | account | mutating | create marketing signup form |
| `POST /api/marketing/forms/:slug` | authenticated | account | mutating | update marketing signup form |
| `POST /api/surveys/preview` | authenticated | account | mutating | preview survey ending |
| `GET /api/surveys` | authenticated | account | read | list surveys |
| `GET /api/surveys/:id` | authenticated | account | read | get survey |
| `POST /api/surveys` | authenticated | account | mutating | create survey |
| `POST /api/surveys/:id` | authenticated | account | mutating | update survey |
| `DELETE /api/surveys/:id` | authenticated | account | mutating | delete survey |
| `GET /api/surveys/:id/results` | authenticated | account | read | get survey results |
| `GET /api/surveys/:id/export` | authenticated | account | read | export survey responses |
| `GET /api/panel/list-layouts/:listId` | authenticated | account | read | get list layout |
| `PUT /api/panel/list-layouts/:listId` | authenticated | account | mutating | save list layout |
| `DELETE /api/panel/list-layouts/:listId` | authenticated | account | mutating | reset list layout |
| `POST /api/push/devices` | authenticated | account | mutating | register push device |
| `POST /api/push/devices/remove` | authenticated | account | mutating | remove push device |
| `GET /api/sales-links` | authenticated | account | read | list sales links |
| `GET /api/sales-links/:id` | authenticated | account | read | get sales link |
| `POST /api/sales-links` | authenticated | account | mutating | create sales link |
| `POST /api/sales-links/:id` | authenticated | account | mutating | update sales link |
| `DELETE /api/sales-links/:id` | authenticated | account | mutating | delete sales link |
| `GET /api/orders/verify/:reference` | authenticated | account | read | verify order |
| `POST /api/orders/:orderId/lines/:productId/issue` | authenticated | account | mutating | issue order line |
| `GET /api/meta-capi/events` | authenticated | account | read | meta capi events |
| `GET /api/me/meta-capi/consents` | authenticated | account | read | meta capi consents |
| `POST /api/me/meta-capi/withdraw` | authenticated | account | mutating | withdraw meta capi consent |
| `GET /api/orders/packing-list` | authenticated | account | read | orders packing list |
| `POST /api/orders/:orderId/ship` | authenticated | account | mutating | ship order |
| `POST /api/orders/:orderId/delivery-details` | authenticated | account | mutating | correct order delivery |
| `POST /api/orders/:orderId/personalization` | authenticated | account | mutating | correct order personalization |
| `GET /api/orders/:orderId/refund-preview` | authenticated | account | read | order refund preview |
| `POST /api/orders/:orderId/refunds` | authenticated | account | mutating | order refund create |
| `POST /api/orders/:orderId/packing-list` | authenticated | account | mutating | order ship anyway |
| `GET /api/subscriptions/:subscriptionId/cancel-preview` | authenticated | account | read | subscription cancel preview |
| `POST /api/subscriptions/:subscriptionId/cancellations` | authenticated | account | mutating | subscription cancellation create |
| `GET /api/subscriptions/:subscriptionId/cancellations` | authenticated | account | read | subscription cancellations |
| `GET /api/change-proposals` | authenticated | account | read | change proposals |
| `GET /api/change-proposals/summary` | authenticated | account | read | change proposal summary |
| `GET /api/change-proposals/:id` | authenticated | account | read | change proposal |
| `POST /api/change-proposals/:id/reject` | authenticated | account | mutating | change proposal reject |
| `POST /api/change-proposals/:id/approve` | authenticated | account | mutating | change proposal approve |
| `GET /api/change-proposals/:id/assets/:digest` | authenticated | account | read | change proposal image |
| `GET /api/change-proposals/:id/files/:fileId` | authenticated | account | read | change proposal file |
| `GET /api/change-proposals/groups/:id` | authenticated | account | read | change proposal group |
| `POST /api/change-proposals/groups/:id/reject` | authenticated | account | mutating | change proposal group reject |
| `POST /api/change-proposals/groups/:id/approve` | authenticated | account | mutating | change proposal group approve |
| `GET /api/sign-in-clients` | authenticated | account | read | sign in clients |
| `POST /api/sign-in-clients` | authenticated | account | mutating | sign in client create |
| `POST /api/sign-in-clients/:id/rotate-secret` | authenticated | account | mutating | sign in client rotate secret |
| `POST /api/sign-in-clients/:id/disable` | authenticated | account | mutating | sign in client disable |
| `POST /api/sign-in-clients/:id/activation-request` | authenticated | account | mutating | sign in client activation request |
| `POST /api/sign-in-clients/:id/activation-check` | authenticated | account | mutating | sign in client activation check |
| `GET /api/platform/sign-in-clients/pending` | authenticated | account (issuer only) | read | platform sign in clients pending |
| `POST /api/platform/sign-in-clients/:id/attest-host` | authenticated | account (issuer only) | mutating | platform sign in client attest host |
| `POST /api/platform/sign-in-clients/:id/approve` | authenticated | account (issuer only) | mutating | platform sign in client approve |
| `POST /api/platform/sign-in-clients/:id/reject` | authenticated | account (issuer only) | mutating | platform sign in client reject |
| `GET /api/orders/changes` | authenticated | account | read | order changes |
| `POST /api/me/email-change` | authenticated | account | mutating | account email change request |
| `GET /api/sales/oss-threshold` | authenticated | account | read | oss threshold counter |
| `GET /api/orders/:orderId/vat-decision` | authenticated | account | read | order vat decision |
| `GET /api/orders/:orderId/timeline` | authenticated | account | read | Staff session: buyer timeline (order:read) |
| `GET /api/marketing/contacts/:contactId/timeline` | authenticated | account | read | Staff session: buyer timeline (order:read and marketing:contact:read) |
| `POST /api/orders/:orderId/timeline/notes` | authenticated | account | mutating | Staff session: add internal note (order:write) |
| `POST /api/marketing/contacts/:contactId/timeline/notes` | authenticated | account | mutating | Staff session: add internal note (order:write) |
| `GET /api/integrations/shipx` | authenticated | account | read | shipx settings |
| `POST /api/integrations/shipx/configure` | authenticated | account | mutating | shipx configure |
| `GET /api/orders/:orderId/shipx` | authenticated | account | read | shipx shipment |
| `GET /api/orders/:orderId/shipment-tracking` | authenticated | account | read | shipment tracking history |
| `POST /api/orders/:orderId/shipx/refresh` | authenticated | account | mutating | shipx refresh |
| `POST /api/orders/:orderId/shipx` | authenticated | account | mutating | shipx create |
| `POST /api/orders/:orderId/shipx/discard` | authenticated | account | mutating | shipx discard |
| `POST /api/orders/:orderId/shipx/label` | authenticated | account | mutating | shipx label |
| `GET /api/integrations/shipx/webhook` | authenticated | account | read | shipx webhook |
| `POST /api/integrations/shipx/webhook` | authenticated | account | mutating | shipx webhook rotate |
| `GET /api/orders/:orderId/furgonetka` | authenticated | account | read | furgonetka shipment |
| `POST /api/orders/:orderId/furgonetka/quote` | authenticated | account | mutating | furgonetka quote |
| `POST /api/orders/:orderId/furgonetka` | authenticated | account | mutating | furgonetka buy |
| `POST /api/orders/:orderId/furgonetka/refresh` | authenticated | account | mutating | furgonetka refresh |
| `POST /api/orders/:orderId/furgonetka/discard` | authenticated | account | mutating | furgonetka discard |
| `POST /api/orders/:orderId/furgonetka/label` | authenticated | account | mutating | furgonetka label |
| `POST /api/orders/:orderId/furgonetka/sending-code` | authenticated | account | mutating | furgonetka sending code |
| `POST /api/orders/:orderId/furgonetka/regulations/accept` | authenticated | account | mutating | furgonetka consent |
| `GET /api/integrations/furgonetka` | authenticated | account | read | furgonetka settings |
| `POST /api/integrations/furgonetka/configure` | authenticated | account | mutating | furgonetka configure |
| `GET /api/integrations/furgonetka/services` | authenticated | account | read | furgonetka services |
| `POST /api/integrations/furgonetka/oauth/start` | authenticated | account | mutating | furgonetka oauth start |
| `GET /api/integrations/furgonetka/oauth/callback` | authenticated | account | mutating | furgonetka oauth callback |
| `POST /api/integrations/furgonetka/disconnect` | authenticated | account | mutating | furgonetka disconnect |
| `POST /api/integrations/furgonetka/map-client` | authenticated | account | mutating | furgonetka map client |
| `GET /api/integrations/furgonetka/webhook` | authenticated | account | read | furgonetka webhook |
| `POST /api/integrations/furgonetka/webhook` | authenticated | account | mutating | furgonetka webhook rotate |
| `GET /api/organizations` | authenticated | account | read | organizations |
| `GET /api/organizations/:organizationId` | authenticated | account | read | organization |
| `POST /api/organizations/:organizationId/update` | authenticated | account | mutating | organization update |
| `GET /api/organizations/:organizationId/secrets` | authenticated | account | read | organization secrets |
| `POST /api/organizations/:organizationId/secrets` | authenticated | account | mutating | organization secret set |
| `DELETE /api/organizations/:organizationId/secrets/:key` | authenticated | account | mutating | organization secret delete |
| `GET /api/organizations/:organizationId/members` | authenticated | account | read | organization members |
| `POST /api/organizations/:organizationId/members` | authenticated | account | mutating | organization member add |
| `POST /api/organizations/:organizationId/members/role` | authenticated | account | mutating | organization member role |
| `POST /api/organizations/:organizationId/members/remove` | authenticated | account | mutating | organization member remove |
| `GET /api/organizations/:organizationId/audit-events` | authenticated | account | read | organization audit events |
| `GET /api/organizations/:organizationId/workspaces` | authenticated | account | read | organization workspaces |
| `POST /api/organizations/:organizationId/workspaces/link` | authenticated | account | mutating | organization workspace link |
| `POST /api/organizations/:organizationId/workspaces/unlink` | authenticated | account | mutating | organization workspace unlink |
| `POST /api/tenant/organization/unlink` | authenticated | account | mutating | tenant organization unlink |
| `GET /api/organizations/:organizationId/workspaces/:tenantId/sources` | authenticated | account | read | organization workspace sources |
| `POST /api/organizations/:organizationId/stripe` | authenticated | account | mutating | organization stripe configure |
| `GET /api/organizations/:organizationId/stripe` | authenticated | account | read | organization stripe status |
| `DELETE /api/organizations/:organizationId/stripe/:mode` | authenticated | account | mutating | organization stripe remove |
| `GET /api/organizations/:organizationId/furgonetka` | authenticated | account | read | organization furgonetka settings |
| `POST /api/organizations/:organizationId/furgonetka/configure` | authenticated | account | mutating | organization furgonetka configure |
| `GET /api/organizations/:organizationId/furgonetka/services` | authenticated | account | read | organization furgonetka services |
| `POST /api/organizations/:organizationId/furgonetka/oauth/start` | authenticated | account | mutating | organization furgonetka oauth start |
| `GET /api/organizations/:organizationId/furgonetka/oauth/callback` | authenticated | account | mutating | organization furgonetka oauth callback |
| `POST /api/organizations/:organizationId/furgonetka/disconnect` | authenticated | account | mutating | organization furgonetka disconnect |
| `GET /api/organizations/:organizationId/furgonetka/webhook` | authenticated | account | read | organization furgonetka webhook |
| `POST /api/organizations/:organizationId/furgonetka/webhook` | authenticated | account | mutating | organization furgonetka webhook rotate |
| `GET /api/organizations/:organizationId/storage` | authenticated | account | read | organization storage |
| `POST /api/organizations/:organizationId/storage/probe` | authenticated | account | mutating | organization storage probe |
| `POST /api/organizations/:organizationId/storage/configure` | authenticated | account | mutating | organization storage configure |
| `GET /api/tenant/config-sources/storage` | authenticated | account | read | tenant storage source |
| `POST /api/organizations/:organizationId/workspaces/:tenantId/sources` | authenticated | account | mutating | organization workspace source set |
| `GET /api/tenant/config-sources` | authenticated | account | read | tenant config sources |
| `POST /api/tenant/config-sources` | authenticated | account | mutating | tenant config source set |
| `POST /api/organizations/:organizationId/workspaces/:tenantId/email-source` | authenticated | account | mutating | organization workspace email source set |
| `GET /api/tenant/email-source` | authenticated | account | read | tenant email source |
| `POST /api/tenant/email-source` | authenticated | account | mutating | tenant email source set |
| `POST /api/organizations/:organizationId/workspaces/:tenantId/sources/invoicing` | authenticated | account | mutating | organization workspace invoicing source set |
| `GET /api/tenant/config-sources/invoicing` | authenticated | account | read | tenant invoicing source |
| `POST /api/tenant/config-sources/invoicing` | authenticated | account | mutating | tenant invoicing source set |
| `POST /api/marketing/consent-definitions` | authenticated | account | mutating | marketing consent definitions create |
| `GET /api/marketing/consent-definitions/:id` | authenticated | account | read | marketing consent definition |
| `POST /api/marketing/consent-definitions/update` | authenticated | account | mutating | marketing consent definition update |
| `GET /api/marketing/campaigns` | authenticated | account | read | marketing campaigns |
| `POST /api/marketing/campaigns` | authenticated | account | mutating | marketing campaigns create |
| `POST /api/marketing/campaigns/schedule` | authenticated | account | mutating | marketing campaign schedule |
| `GET /api/marketing/campaigns/:id` | authenticated | account | read | marketing campaign |
| `GET /api/marketing/campaigns/:id/uncertain` | authenticated | account | read | marketing campaign uncertain |
| `POST /api/marketing/campaigns/:id/uncertain` | authenticated | account | mutating | marketing campaign uncertain resolve |
| `POST /api/marketing/campaigns/:id/uncertain/retry` | authenticated | account | mutating | marketing campaign uncertain retry |
| `POST /api/marketing/campaigns/update` | authenticated | account | mutating | marketing campaign update |
| `POST /api/marketing/campaigns/action` | authenticated | account | mutating | marketing campaign action |
| `POST /api/marketing/campaigns/test` | authenticated | account | mutating | marketing campaign test |
| `POST /api/marketing/campaigns/audience` | authenticated | account | mutating | marketing campaign audience |
| `POST /api/marketing/audience-preview` | authenticated | account | mutating | marketing audience preview |
| `GET /api/marketing/documents` | authenticated | account | read | marketing documents |
| `POST /api/marketing/documents` | authenticated | account | mutating | marketing documents create |
| `GET /api/marketing/documents/:id` | authenticated | account | read | marketing document |
| `POST /api/marketing/documents/update` | authenticated | account | mutating | marketing document update |
| `POST /api/marketing/documents/publish` | authenticated | account | mutating | marketing document publish |
| `GET /api/marketing/layouts` | authenticated | account | read | marketing layouts |
| `POST /api/marketing/layouts` | authenticated | account | mutating | marketing layouts save |
| `GET /api/marketing/sns-inbox` | authenticated | account | read | marketing sns inbox |
| `POST /api/marketing/sns-inbox/retry` | authenticated | account | mutating | marketing sns retry |
| `GET /api/marketing/ses-settings` | authenticated | account | read | marketing ses settings |
| `GET /api/marketing/reputation` | authenticated | account | read | marketing reputation |
| `POST /api/marketing/ses-settings` | authenticated | account | mutating | marketing ses settings update |
| `POST /api/marketing/ses-onboarding/poll` | authenticated | account | mutating | marketing ses onboarding |
| `GET /api/marketing/ses-onboarding/identities` | authenticated | account | read | marketing ses identities |
| `POST /api/marketing/ses-onboarding/identity` | authenticated | account | mutating | marketing ses identity start |
| `POST /api/marketing/ses-onboarding/infrastructure` | authenticated | account | mutating | marketing ses provision |
| `POST /api/marketing/ses-onboarding/simulator` | authenticated | account | mutating | marketing ses simulator |
| `GET /api/marketing/suppressions` | authenticated | account | read | marketing staff suppressions |
| `GET /api/marketing/sends/export` | authenticated | account | read | email sends export |
| `GET /api/marketing/sends` | authenticated | account | read | email sends |
| `GET /api/marketing/sends/:kind/:id` | authenticated | account | read | email send |
| `GET /api/members/:id/emails` | authenticated | account | read | member email sends |
| `POST /api/marketing/suppressions` | authenticated | account | mutating | marketing staff suppressions create |
| `GET /api/me` | authenticated | account | read | me |
| `POST /api/impersonation/start` | authenticated | account | mutating | impersonation start |
| `POST /api/impersonation/stop` | authenticated | account | mutating | impersonation stop |
| `GET /api/tenant/audit-events` | authenticated | account | read | tenant audit events |
| `POST /api/me/profile` | authenticated | account | mutating | me profile |
| `POST /api/me/avatar/upload` | authenticated | account | mutating | avatar upload |
| `POST /api/me/avatar/complete` | authenticated | account | mutating | avatar complete |
| `POST /api/me/avatar/remove` | authenticated | account | mutating | avatar remove |
| `GET /api/me/sessions` | authenticated | account | read | account sessions |
| `GET /api/me/sign-in-mail/latest` | authenticated | account | read | own sign in mail latest |
| `POST /api/me/sessions/revoke` | authenticated | account | mutating | account session revoke |
| `POST /api/me/sessions/revoke-others` | authenticated | account | mutating | account sessions revoke others |
| `GET /api/me/billing-orders` | authenticated | account | read | member billing orders |
| `GET /api/me/data-export` | authenticated | account | read | member data export |
| `GET /api/me/erasure-request` | authenticated | account | read | member erasure request |
| `POST /api/me/erasure-request` | authenticated | account | mutating | member erasure request create |
| `DELETE /api/me/erasure-request` | authenticated | account | mutating | member erasure request cancel |
| `GET /api/members/erasure-requests` | authenticated | account | read | member erasure requests |
| `POST /api/members/erasure-requests/:requestId/reject` | authenticated | account | mutating | member erasure reject |
| `GET /api/tenants` | authenticated | account | read | tenants |
| `GET /api/products` | authenticated | account | read | products |
| `GET /api/products/:productId/downloads` | authenticated | account | read | product download assets |
| `POST /api/products/:productId/downloads/upload` | authenticated | account | mutating | product download upload |
| `POST /api/products/:productId/downloads/:assetId/complete` | authenticated | account | mutating | product download complete |
| `DELETE /api/products/:productId/downloads/:assetId` | authenticated | account | mutating | product download delete |
| `GET /api/member/navigation` | authenticated | account | read | member navigation |
| `GET /api/member/home-feed` | authenticated | account | read | member home feed |
| `POST /api/image-assets/course-cover/upload` | authenticated | account | mutating | course cover upload |
| `POST /api/image-assets/course-cover/complete` | authenticated | account | mutating | course cover complete |
| `POST /api/image-assets/product-cover/upload` | authenticated | account | mutating | product cover upload |
| `POST /api/image-assets/product-cover/complete` | authenticated | account | mutating | product cover complete |
| `POST /api/image-assets/product-image/upload` | authenticated | account | mutating | product image upload |
| `POST /api/image-assets/product-image/complete` | authenticated | account | mutating | product image complete |
| `POST /api/image-assets/branding/upload` | authenticated | account | mutating | branding asset upload |
| `POST /api/image-assets/branding/complete` | authenticated | account | mutating | branding asset complete |
| `GET /api/my/products` | authenticated | account | read | my products |
| `GET /api/download-copies` | authenticated | account | read | download copies |
| `GET /api/my/products/:productId/downloads/:assetId` | authenticated | account | read | member product download |
| `GET /api/members` | authenticated | account | read | members |
| `POST /api/members` | authenticated | account | mutating | member create |
| `GET /api/members/export` | authenticated | account | read | members export |
| `POST /api/members/ban` | authenticated | account | mutating | member ban |
| `POST /api/members/email-change` | authenticated | account | mutating | member email change |
| `POST /api/members/access-transfer` | authenticated | account | mutating | member access transfer |
| `GET /api/members/:memberId/grants` | authenticated | account | read | member grants |
| `GET /api/members/:memberId/commerce` | authenticated | account | read | member commerce |
| `GET /api/members/:memberId/timeline` | authenticated | account | read | member timeline |
| `GET /api/members/:memberId/learning-summary` | authenticated | account | read | member learning summary |
| `POST /api/members/:memberId/progress-reset` | authenticated | account | mutating | member progress reset |
| `DELETE /api/members/:memberId` | authenticated | account | mutating | member remove |
| `POST /api/subscriptions/adopt` | authenticated | account | mutating | adopt stripe subscription |
| `GET /api/subscriptions/stripe` | authenticated | account | read | list stripe subscriptions |
| `POST /api/grants` | authenticated | account | mutating | grants create |
| `DELETE /api/grants/:grantId` | authenticated | account | mutating | grant revoke |
| `GET /api/api-keys` | authenticated | account | read | api keys |
| `POST /api/api-keys` | authenticated | account | mutating | api keys create |
| `DELETE /api/api-keys/:id` | authenticated | account | mutating | api key revoke |
| `GET /api/api-keys/shop-management` | authenticated | account | read | api keys shop management |
| `POST /api/api-keys/shop-management` | authenticated | account | mutating | api keys shop management create |
| `DELETE /api/api-keys/shop-management/:id` | authenticated | account | mutating | api keys shop management revoke |
| `POST /api/api-keys/shop-management/purge` | authenticated | account | mutating | api keys shop management purge |
| `GET /api/api-keys/shop-management/events` | authenticated | account | read | api keys shop management events |
| `GET /api/api-keys/application` | authenticated | account | read | api keys application |
| `POST /api/api-keys/application` | authenticated | account | mutating | api keys application create |
| `DELETE /api/api-keys/application/:id` | authenticated | account | mutating | api keys application revoke |
| `GET /api/api-keys/:id/import-audit` | authenticated | account | read | api key import audit |
| `GET /api/tenant-secrets` | authenticated | account | read | tenant secrets |
| `POST /api/tenant-secrets` | authenticated | account | mutating | tenant secret set |
| `DELETE /api/tenant-secrets/:key` | authenticated | account | mutating | tenant secret delete |
| `GET /api/member/settings` | authenticated | account | read | member settings |
| `GET /api/tenant/settings` | authenticated | account | read | staff-only tenant settings |
| `GET /api/tenant/team` | authenticated | account | read | tenant team |
| `POST /api/tenant/team` | authenticated | account | mutating | tenant team add |
| `POST /api/tenant/team/remove` | authenticated | account | mutating | tenant team remove |
| `GET /api/tenant/redirects` | authenticated | account | read | tenant redirects |
| `POST /api/tenant/redirects` | authenticated | account | mutating | tenant redirect create |
| `POST /api/tenant/redirects/update` | authenticated | account | mutating | tenant redirect update |
| `POST /api/tenant/redirects/remove` | authenticated | account | mutating | tenant redirect delete |
| `GET /api/tenant/routing` | authenticated | account | read | tenant routing |
| `POST /api/tenant/domains` | authenticated | account | mutating | tenant domain add |
| `POST /api/tenant/domains/check` | authenticated | account | mutating | tenant domain check |
| `POST /api/tenant/domains/storage-cors/check` | authenticated | account | mutating | tenant domain storage cors check |
| `POST /api/tenant/domains/remove` | authenticated | account | mutating | tenant domain remove |
| `GET /api/tenant/surfaces` | authenticated | account | read | surface assignments |
| `POST /api/tenant/surfaces` | authenticated | account | mutating | surface assignment set |
| `POST /api/tenant/surfaces/clear` | authenticated | account | mutating | surface assignment clear |
| `POST /api/tenant/settings` | authenticated | account | mutating | tenant settings update |
| `GET /api/onboarding` | authenticated | account | read | onboarding |
| `POST /api/onboarding/dismiss` | authenticated | account | mutating | onboarding dismiss |
| `GET /api/onboarding/setup` | authenticated | account | read | onboarding setup |
| `POST /api/integrations/test` | authenticated | account | mutating | integration test |
| `GET /api/integrations/telemetry` | authenticated | account | read | telemetry store |
| `POST /api/integrations/telemetry/connect` | authenticated | account | mutating | telemetry connect |
| `POST /api/integrations/telemetry/probe` | authenticated | account | mutating | telemetry probe |
| `POST /api/integrations/telemetry/disconnect` | authenticated | account | mutating | telemetry disconnect |
| `POST /api/integrations/storage/probe` | authenticated | account | mutating | storage probe |
| `POST /api/integrations/storage/configure` | authenticated | account | mutating | storage configure |
| `POST /api/checkout/stripe-test-session` | authenticated | account | mutating | stripe test session |
| `POST /api/checkout/test-purchase-token` | authenticated | account | mutating | checkout test token mint |
| `POST /api/integrations/stripe/test-mode/remove` | authenticated | account | mutating | stripe test remove |
| `POST /api/integrations/stripe/probe` | authenticated | account | mutating | stripe probe permissions |
| `POST /api/integrations/stripe/configure` | authenticated | account | mutating | stripe configure |
| `POST /api/integrations/ifirma/test` | authenticated | account | mutating | ifirma test connection |
| `POST /api/integrations/ksef/test` | authenticated | account | mutating | ksef test connection |
| `GET /api/integrations/bunny/videos` | authenticated | account | read | bunny videos |
| `POST /api/integrations/bunny/test` | authenticated | account | mutating | bunny test connection |
| `POST /api/products` | authenticated | account | mutating | products create |
| `POST /api/products/update` | authenticated | account | mutating | products update |
| `POST /api/products/delete` | authenticated | account | mutating | products delete |
| `POST /api/products/publish` | authenticated | account | mutating | products publish |
| `POST /api/products/unpublish` | authenticated | account | mutating | products unpublish |
| `POST /api/products/access-items` | authenticated | account | mutating | products access items |
| `GET /api/products/access-issues` | authenticated | account | read | products access issues |
| `GET /api/products/:productId/prices` | authenticated | account | read | product prices |
| `POST /api/products/prices` | authenticated | account | mutating | product prices create |
| `GET /api/products/:productId/stock` | authenticated | account | read | product stock |
| `POST /api/products/stock/enable` | authenticated | account | mutating | product stock enable |
| `POST /api/products/stock/adjust` | authenticated | account | mutating | product stock adjust |
| `POST /api/products/stock/threshold` | authenticated | account | mutating | product stock threshold |
| `POST /api/products/prices/deactivate` | authenticated | account | mutating | product price deactivate |
| `GET /api/orders` | authenticated | account | read | orders |
| `GET /api/orders/reconciliation` | authenticated | account | read | orders reconciliation |
| `GET /api/orders/rejected-payments` | authenticated | account | read | payment event rejections |
| `GET /api/orders/consumer-sales-summary` | authenticated | account | read | consumer sales summary |
| `GET /api/orders/export` | authenticated | account | read | orders export |
| `GET /api/orders/:orderId` | authenticated | account | read | order |
| `POST /api/orders/:orderId/billing-details/lookup` | authenticated | account | mutating | order billing lookup |
| `POST /api/orders/:orderId/billing-details` | authenticated | account | mutating | order billing correction |
| `POST /api/orders/:orderId/invoice` | authenticated | account | mutating | invoice issue |
| `POST /api/orders/:orderId/invoice/send` | authenticated | account | mutating | invoice send |
| `GET /api/orders/:orderId/invoice/preview` | authenticated | account | read | invoice preview |
| `GET /api/orders/:orderId/invoice/preview/pdf` | authenticated | account | read | invoice preview pdf |
| `POST /api/invoices/:invoiceId/refresh` | authenticated | account | mutating | invoice refresh |
| `GET /api/invoices/:invoiceId/download` | authenticated | account | read | invoice download |
| `GET /api/invoices/:invoiceId/upo` | authenticated | account | read | invoice upo download |
| `GET /api/me/invoices/:invoiceId/download` | authenticated | account | read | member invoice download |
| `GET /api/sales/summary` | authenticated | account | read | sales summary |
| `GET /api/coupons/export` | authenticated | account | read | coupon stats export |
| `POST /api/coupons/archive` | authenticated | account | mutating | coupon archive |
| `GET /api/coupons/options` | authenticated | account | read | coupon options |
| `GET /api/coupons` | authenticated | account | read | coupon stats |
| `POST /api/coupons` | authenticated | account | mutating | coupons create |
| `GET /api/coupons/:couponId` | authenticated | account | read | coupon stats detail |
| `GET /api/courses` | authenticated | account | read | courses |
| `POST /api/courses` | authenticated | account | mutating | courses create |
| `POST /api/courses/archive` | authenticated | account | mutating | courses archive |
| `POST /api/courses/restore` | authenticated | account | mutating | courses restore |
| `POST /api/courses/update` | authenticated | account | mutating | courses update |
| `POST /api/courses/history/edition/mark` | authenticated | account | mutating | lesson edition mark |
| `POST /api/courses/history/edition/unmark` | authenticated | account | mutating | lesson edition unmark |
| `GET /api/courses/history/version` | authenticated | account | read | courses history version |
| `POST /api/courses/history/restore` | authenticated | account | mutating | courses history restore |
| `GET /api/courses/history` | authenticated | account | read | courses history |
| `GET /api/modules` | authenticated | account | read | modules |
| `POST /api/modules` | authenticated | account | mutating | modules create |
| `POST /api/modules/update` | authenticated | account | mutating | modules update |
| `POST /api/modules/attach` | authenticated | account | mutating | modules attach |
| `POST /api/modules/detach` | authenticated | account | mutating | modules detach |
| `GET /api/lessons` | authenticated | account | read | lessons |
| `POST /api/lessons` | authenticated | account | mutating | lessons create |
| `POST /api/lessons/update` | authenticated | account | mutating | lessons update |
| `GET /api/lessons/references` | authenticated | account | read | lesson references |
| `DELETE /api/lessons/:lessonId` | authenticated | account | mutating | lessons delete |
| `GET /api/lessons/:lessonId/attachments` | authenticated | account | read | lesson attachments |
| `POST /api/lessons/:lessonId/attachments/upload` | authenticated | account | mutating | lesson attachment upload |
| `POST /api/lessons/:lessonId/attachments/:attachmentId/complete` | authenticated | account | mutating | lesson attachment complete |
| `DELETE /api/lessons/:lessonId/attachments/:attachmentId` | authenticated | account | mutating | lesson attachment delete |
| `GET /api/student/courses` | authenticated | account | read | student courses |
| `GET /api/student/courses/:courseId/structure` | authenticated | account | read | student course structure |
| `GET /api/student/lessons/:lessonId/attachments` | authenticated | account | read | student lesson attachments |
| `GET /api/student/lessons/:lessonId/attachments/:attachmentId/download` | authenticated | account | read | student lesson attachment download |
| `GET /api/student/lessons/:lessonId/playback` | authenticated | account | read | student lesson playback |
| `POST /api/student/lessons/complete` | authenticated | account | mutating | student lesson complete |
| `POST /api/student/lessons/uncomplete` | authenticated | account | mutating | student lesson uncomplete |
| `POST /api/student/progress/last-viewed` | authenticated | account | mutating | student last viewed |
| `GET /api/student/lessons/next` | authenticated | account | read | student lesson next |
| `GET /api/student/progress` | authenticated | account | read | student progress |
| `POST /api/posts` | authenticated | account | mutating | posts create |
| `POST /api/support/message` | authenticated | account | mutating | support message |
| `POST /api/platform/data-reset` | authenticated | account | mutating | platform data reset |
| `POST /api/posts/pin` | authenticated | account | mutating | posts pin |
| `POST /api/posts/report` | authenticated | account | mutating | posts report |
| `GET /api/reports` | authenticated | account | read | reports |
| `POST /api/reports/resolve` | authenticated | account | mutating | report resolve |
| `GET /api/dm-reports` | authenticated | account | read | dm reports |
| `POST /api/dm-reports/resolve` | authenticated | account | mutating | dm report resolve |
| `POST /api/posts/update` | authenticated | account | mutating | posts update |
| `DELETE /api/posts/:postId/permanent` | authenticated | account | mutating | posts purge |
| `DELETE /api/posts/:postId` | authenticated | account | mutating | posts delete |
| `GET /api/discussion` | authenticated | account | read | discussion |
| `GET /api/discussion/threads/:postId` | authenticated | account | read | discussion thread |
| `POST /api/discussion/subscribe` | authenticated | account | mutating | thread subscribe |
| `POST /api/discussion/mute` | authenticated | account | mutating | thread mute |
| `GET /api/posts/search` | authenticated | account | read | posts search |
| `POST /api/posts/react` | authenticated | account | mutating | posts react |
| `POST /api/posts/unreact` | authenticated | account | mutating | posts unreact |
| `GET /api/spaces` | authenticated | account | read | spaces |
| `GET /api/spaces/staff` | authenticated | account | read | spaces staff |
| `POST /api/spaces/archive` | authenticated | account | mutating | spaces archive |
| `POST /api/spaces` | authenticated | account | mutating | spaces create |
| `POST /api/spaces/update` | authenticated | account | mutating | spaces update |
| `DELETE /api/spaces/:spaceId` | authenticated | account | mutating | spaces delete |
| `GET /api/spaces/:spaceId/feed` | authenticated | account | read | space feed |
| `POST /api/spaces/follow` | authenticated | account | mutating | space follow |
| `POST /api/spaces/unfollow` | authenticated | account | mutating | space unfollow |
| `POST /api/spaces/:spaceId/seen` | authenticated | account | mutating | space seen |
| `GET /api/spaces/:spaceId/events` | authenticated | account | read | events by space |
| `GET /api/member/upcoming-events` | authenticated | account | read | member upcoming events |
| `POST /api/events` | authenticated | account | mutating | events create |
| `POST /api/events/update` | authenticated | account | mutating | events update |
| `POST /api/events/rsvp` | authenticated | account | mutating | event rsvp |
| `GET /api/events/:eventId/ics` | authenticated | account | read | event ics |
| `GET /api/events/:eventId` | authenticated | account | read | event get |
| `DELETE /api/events/:eventId` | authenticated | account | mutating | events delete |
| `GET /api/notifications` | authenticated | account | read | notifications |
| `POST /api/notifications/read` | authenticated | account | mutating | notification read |
| `POST /api/notifications/read-all` | authenticated | account | mutating | notifications read all |
| `GET /api/notifications/unread-count` | authenticated | account | read | notifications unread |
| `GET /api/messages` | authenticated | account | read | messages list |
| `GET /api/messages/unread-count` | authenticated | account | read | messages unread |
| `POST /api/messages/start` | authenticated | account | mutating | messages start |
| `POST /api/messages/send` | authenticated | account | mutating | messages send |
| `POST /api/messages/read` | authenticated | account | mutating | messages read |
| `POST /api/messages/block` | authenticated | account | mutating | messages block |
| `POST /api/messages/unblock` | authenticated | account | mutating | messages unblock |
| `POST /api/messages/report` | authenticated | account | mutating | messages report |
| `GET /api/messages/:conversationId` | authenticated | account | read | messages thread |
| `GET /api/notifications/stream` | authenticated | account | read | notifications stream |
| `GET /*` | public | — | mutating | Tenant redirects increment a rate-limited aggregate hit counter; documents of a surface the host does not serve answer 302 or 404; storefront paths answer 404 without the built-in storefront and, with it, Storefront hosts answer public HTML pages, the cart included (200 or the storefront 404 page; the cart is kept in the browser and never stored), the 302 of a product page to the hosted checkout, the /brand.css stylesheet and, under /shop/images, the bytes of the stored logo, favicon and public offer images those pages show, with an entity tag (304 when unchanged) and a request limit per client address, all built from workspace settings and the public offer; /cart?host= answers 302 to /cart on another host that serves the storefront of this workspace, passes on the rest of the query and takes the target host from the stored domains of the workspace or its platform address, never from the parameter as written; social previews remain read-only |
