const external = 'node_modules';
const coreDomainExternal = 'node_modules/zod(/|$)';
const coreContractExternal = 'node_modules/zod(/|$)';
const coreClientExternal = 'node_modules/(@tanstack/query-core|zod)(/|$)';
const coreClientTestExternal = 'node_modules/(@tanstack/query-core|zod|vitest)(/|$)';
const coreServerExternal = 'node_modules/(marked|parse5)(/|$)';
const coreServerTestExternal = 'node_modules/vitest(/|$)';
const adapterDbExternal = 'node_modules/(@neondatabase/serverless|drizzle-orm|pg)(/|$)';
const adapterDbTestExternal =
  'node_modules/(@neondatabase/serverless|better-auth|drizzle-orm|pg|vitest)(/|$)';
const adapterAuthExternal = 'node_modules/(@better-auth/passkey|better-auth|drizzle-orm|jose|pg|zod)(/|$)';
const adapterAuthTestExternal =
  'node_modules/(@better-auth/passkey|better-auth|drizzle-orm|jose|pg|vitest|zod)(/|$)';
const adapterEmailExternal = 'node_modules/(@aws-sdk/client-ses|@aws-sdk/client-sns|parse5|nodemailer)(/|$)';
const adapterEmailTestExternal = 'node_modules/(@aws-sdk/client-ses|@aws-sdk/client-sns|parse5|nodemailer|vitest)(/|$)';
const adapterCryptoExternal = 'node_modules/zod(/|$)';
const adapterCryptoTestExternal = 'node_modules/vitest(/|$)';
const adapterPaymentExternal = 'node_modules/stripe(/|$)';
const adapterPaymentTestExternal = 'node_modules/(stripe|vitest)(/|$)';
const adapterVideoExternal = 'node_modules/zod(/|$)';
const adapterVideoTestExternal = 'node_modules/(vitest|zod)(/|$)';
const adapterInvoicingExternal = 'node_modules/(libxml2-wasm|qrcode|zod)(/|$)';
const adapterInvoicingTestExternal = 'node_modules/(vitest|zod)(/|$)';
const adapterNotificationsTestExternal = 'node_modules/vitest(/|$)';
const adapterQrExternal = 'node_modules/qrcode(/|$)';
const adapterQrTestExternal = 'node_modules/(qrcode|vitest)(/|$)';
const adapterStorageExternal = 'node_modules/(sharp|undici)(/|$)';
const adapterDomainsExternal = 'node_modules/(dns-packet|zod)(/|$)';
const adapterDomainsTestExternal = 'node_modules/(dns-packet|vitest|zod)(/|$)';
const adapterStorageTestExternal = 'node_modules/(sharp|vitest)(/|$)';
const adapterShipxExternal = 'node_modules/zod(/|$)';
const adapterShipxTestExternal = 'node_modules/(vitest|zod)(/|$)';
const adapterMarketingExternal = 'node_modules/zod(/|$)';
const adapterMarketingTestExternal = 'node_modules/vitest(/|$)';
const coreDomainTestExternal = 'node_modules/(vitest|zod)(/|$)';
const coreContractTestExternal = 'node_modules/(vitest|zod)(/|$)';
const appCliTestExternal = 'node_modules/vitest(/|$)';
const appServerExternal =
  'node_modules/(@hono/node-server|@opentelemetry/(api|exporter-trace-otlp-http|resources|sdk-trace-base|sdk-trace-node|semantic-conventions)|@vercel/functions|hono|vitest|zod)(/|$)';
const webExternal =
  'node_modules/(@fontsource/(fraunces|inter|jetbrains-mono|manrope|poppins|space-grotesk)|@mui/(material|x-data-grid|x-tree-view)|@opentelemetry/api|@sentry/react|@stripe/(react-stripe-js|stripe-js)|@tanstack/react-query|@tanstack/react-query-devtools|@tanstack/react-router|@testing-library/(jest-dom|react|user-event)|@tiptap/(extension-code-block|extension-image|extension-italic|extension-link|extension-placeholder|markdown|react|starter-kit)|@vitejs/plugin-react|dompurify|marked|msw|qrcode|react|react-dom|vite|vitest|zod)(/|$)';
const cliExternal = 'node_modules/(commander|zod)(/|$)';
const scriptsExternal =
  'node_modules/(@xmldom/xmldom|drizzle-orm|otplib|parse5|pg|pixelmatch|playwright-core|pngjs|sharp|typescript|yaml|zod)(/|$)';
const scriptsTestExternal =
  'node_modules/(vitest|zod)(/|$)';

module.exports = {
  forbidden: [
    { name: 'mongodb-only-in-telemetry', severity: 'error', from: { pathNot: '^adapters/telemetry/' }, to: { path: 'node_modules/(mongodb|mongodb-memory-server)(/|$)' } },
    { name: 'telemetry-external-allowlist', severity: 'error', from: { path: '^adapters/telemetry/', pathNot: '\\.test\\.ts$' }, to: { path: external, pathNot: 'node_modules/mongodb(/|$)' } },
    { name: 'telemetry-test-external-allowlist', severity: 'error', from: { path: '^adapters/telemetry/.*\\.test\\.ts$' }, to: { path: external, pathNot: 'node_modules/(mongodb|mongodb-memory-server|vitest)(/|$)' } },
    {
      name: 'adapter-personalisation-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/personalisation', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: 'node_modules/(pdf-lib|fflate|@xmldom/xmldom)(/|$)' },
    },
    {
      name: 'adapter-personalisation-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/personalisation/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: 'node_modules/(pdf-lib|fflate|@xmldom/xmldom|vitest)(/|$)' },
    },
    {
      name: 'visual-support-only-client-contract',
      severity: 'error',
      from: { path: '^scripts/(story-clock|visual-request-policy)\\.ts$' },
      to: { pathNot: '^(core/(client|contract)/|scripts/(story-clock|visual-request-policy)\\.ts$)' },
    },
    {
      name: 'story-play-outcome-only-zod',
      severity: 'error',
      from: { path: '^scripts/story-play-outcome\\.ts$' },
      to: { pathNot: 'node_modules/zod(/|$)' },
    },
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'core-domain-depends-on-nothing',
      severity: 'error',
      from: { path: '^core/domain' },
      to: { path: '^(core/(contract|server|client)|adapters|apps)' },
    },
    {
      name: 'core-server-pure',
      severity: 'error',
      from: { path: '^core/server' },
      to: { path: '^(core/(contract|client)|adapters|apps)' },
    },
    {
      name: 'core-contract-only-domain',
      severity: 'error',
      from: { path: '^core/contract' },
      to: { path: '^(core/(server|client)|adapters|apps)' },
    },
    {
      name: 'core-client-never-server-side',
      severity: 'error',
      from: { path: '^core/client' },
      to: { path: '^(core/server|adapters|apps)' },
    },
    {
      name: 'adapters-never-import-apps',
      severity: 'error',
      from: { path: '^adapters' },
      to: { path: '^apps' },
    },
    {
      name: 'marketing-transports-never-use-smtp',
      severity: 'error',
      from: { path: '^adapters/email/(marketing-ses|dev-marketing)' },
      to: { path: '^(adapters/email/(smtp|transactional-resolvers)|node_modules/nodemailer)' },
    },
    {
      name: 'web-never-server-side',
      severity: 'error',
      from: { path: '^apps/web' },
      to: { path: '^(core/server|adapters/(db|domains)|apps/(server|cli))' },
    },
    {
      name: 'web-layout-structure-only',
      severity: 'error',
      comment:
        'Layout primitives carry structure only: theme atoms in, feature data / api / i18n / core out',
      from: { path: '^apps/web/src/components/layout' },
      to: {
        pathNot: '^(apps/web/src/(components/layout/|theme[^/]*$)|node_modules/)',
      },
    },
    {
      name: 'island-core-is-framework-agnostic',
      severity: 'error',
      from: { path: '^apps/web/src/features/[^/]+/core/' },
      to: {
        path: 'node_modules/(react|react-dom|@tanstack/react-query)(/|$)',
      },
    },
    {
      name: 'island-core-is-portable',
      severity: 'error',
      from: { path: '^apps/web/src/features/([^/]+)/core/' },
      to: { path: '^apps/web/src/', pathNot: '^apps/web/src/features/$1/core/' },
    },
    {
      name: 'cli-is-a-pure-api-client',
      severity: 'error',
      from: { path: '^apps/cli' },
      to: { path: '^(core/server|adapters/(db|domains)|apps/(server|web))' },
    },
    {
      name: 'vercel-and-neon-only-in-adapters',
      severity: 'error',
      comment: 'Zero platform lock-in outside adapters and the reviewed platform entry',
      from: { pathNot: '^(adapters|apps/server/src/entry\\.vercel\\.ts$)' },
      to: { path: 'node_modules/(@vercel|@neondatabase)' },
    },
    {
      name: 'no-frameworks-in-core',
      severity: 'error',
      from: { path: '^core' },
      to: { path: 'node_modules/(hono|react|react-dom|drizzle-orm|better-auth|pg|commander)(/|$)' },
    },
    {
      name: 'auth-provider-sdk-only-in-adapters-auth',
      severity: 'error',
      from: { pathNot: '^(adapters/auth|adapters/db/seed\\.integration\\.test\\.ts$)' },
      to: { path: 'node_modules/(better-auth|@better-auth)(/|$)' },
    },
    {
      name: 'smtp-sdk-only-in-adapters-email',
      severity: 'error',
      from: { pathNot: '^adapters/email' },
      to: { path: 'node_modules/nodemailer(/|$)' },
    },
    {
      name: 'aws-sdk-only-in-adapters-email-and-backup-cloud',
      severity: 'error',
      from: { pathNot: '^(adapters/email/|scripts/backup/cloud\\.ts$)' },
      to: { path: 'node_modules/@aws-sdk(/|$)' },
    },
    {
      name: 'core-domain-external-allowlist',
      severity: 'error',
      from: { path: '^core/domain', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: coreDomainExternal },
    },
    {
      name: 'core-domain-test-external-allowlist',
      severity: 'error',
      from: { path: '^core/domain/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: coreDomainTestExternal },
    },
    {
      name: 'core-contract-external-allowlist',
      severity: 'error',
      from: { path: '^core/contract', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: coreContractExternal },
    },
    {
      name: 'core-contract-test-external-allowlist',
      severity: 'error',
      from: { path: '^core/contract/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: coreContractTestExternal },
    },
    {
      name: 'core-client-external-allowlist',
      severity: 'error',
      from: { path: '^core/client', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: coreClientExternal },
    },
    {
      name: 'core-client-test-external-allowlist',
      severity: 'error',
      from: { path: '^core/client/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: coreClientTestExternal },
    },
    {
      name: 'core-server-external-allowlist',
      severity: 'error',
      from: { path: '^core/server', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: coreServerExternal },
    },
    {
      name: 'core-server-test-external-allowlist',
      severity: 'error',
      from: { path: '^core/server/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: coreServerTestExternal },
    },
    {
      name: 'adapter-db-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/db', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterDbExternal },
    },
    {
      name: 'adapter-db-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/db/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterDbTestExternal },
    },
    {
      name: 'adapter-auth-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/auth', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterAuthExternal },
    },
    {
      name: 'adapter-auth-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/auth/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterAuthTestExternal },
    },
    {
      name: 'adapter-email-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/email', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterEmailExternal },
    },
    {
      name: 'adapter-email-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/email/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterEmailTestExternal },
    },
    {
      name: 'adapter-crypto-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/crypto', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterCryptoExternal },
    },
    {
      name: 'adapter-crypto-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/crypto/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterCryptoTestExternal },
    },
    {
      name: 'adapter-payment-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/payment', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterPaymentExternal },
    },
    {
      name: 'adapter-payment-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/payment/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterPaymentTestExternal },
    },
    {
      name: 'adapter-video-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/video', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterVideoExternal },
    },
    {
      name: 'adapter-video-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/video/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterVideoTestExternal },
    },
    {
      name: 'adapter-invoicing-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/invoicing/', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterInvoicingExternal },
    },
    {
      name: 'adapter-invoicing-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/invoicing/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterInvoicingTestExternal },
    },
    {
      name: 'adapter-invoicing-builtin-allowlist',
      severity: 'error',
      from: { path: '^adapters/invoicing/', pathNot: '\\.test\\.tsx?$' },
      to: { dependencyTypes: ['core'], pathNot: '^(node:)?(crypto|url)$' },
    },
    {
      name: 'adapter-invoicing-test-builtin-allowlist',
      severity: 'error',
      from: { path: '^adapters/invoicing/.*\\.test\\.tsx?$' },
      to: { dependencyTypes: ['core'], pathNot: '^(node:)?(crypto|fs|os|path|url)$' },
    },
    {
      name: 'adapter-qr-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/qr/', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterQrExternal },
    },
    {
      name: 'adapter-qr-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/qr/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterQrTestExternal },
    },
    {
      name: 'adapter-scheduler-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/scheduler/' },
      to: { path: external },
    },
    {
      name: 'notification-qr-scheduler-no-builtins',
      severity: 'error',
      from: { path: '^adapters/(notifications|qr|scheduler)/', pathNot: '^adapters/notifications/apns(\\.test)?\\.ts$' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'adapter-notifications-apns-builtins',
      severity: 'error',
      from: { path: '^adapters/notifications/apns(\\.test)?\\.ts$' },
      to: { dependencyTypes: ['core'], pathNot: '^(node:)?(crypto|http2)$' },
    },
    {
      name: 'adapter-notifications-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/notifications', pathNot: '\\.test\\.tsx?$' },
      to: { path: external },
    },
    {
      name: 'adapter-notifications-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/notifications/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterNotificationsTestExternal },
    },
    {
      name: 'adapter-domains-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/domains', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterDomainsExternal },
    },
    {
      name: 'adapter-domains-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/domains/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterDomainsTestExternal },
    },
    {
      name: 'adapter-storage-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/storage', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterStorageExternal },
    },
    {
      name: 'adapter-storage-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/storage/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterStorageTestExternal },
    },
    {
      name: 'adapter-shipx-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/shipx', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterShipxExternal },
    },
    {
      name: 'adapter-shipx-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/shipx/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterShipxTestExternal },
    },
    {
      name: 'adapter-furgonetka-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/furgonetka', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterShipxExternal },
    },
    {
      name: 'adapter-furgonetka-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/furgonetka/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterShipxTestExternal },
    },
    {
      name: 'adapter-marketing-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/marketing', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterMarketingExternal },
    },
    {
      name: 'adapter-marketing-test-external-allowlist',
      severity: 'error',
      from: { path: '^adapters/marketing/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: adapterMarketingTestExternal },
    },
    {
      name: 'app-server-external-allowlist',
      severity: 'error',
      from: { path: '^apps/server' },
      to: { path: external, pathNot: appServerExternal },
    },
    {
      name: 'app-web-external-allowlist',
      severity: 'error',
      from: { path: '^apps/web', pathNot: '^apps/web/src/stories/page-decorators\\.tsx$' },
      to: { path: external, pathNot: webExternal },
    },
    {
      name: 'page-decorator-external-allowlist',
      severity: 'error',
      from: { path: '^apps/web/src/stories/page-decorators\\.tsx$' },
      to: { path: external, pathNot: 'node_modules/(@storybook/react-vite|@mui/material|@tanstack/react-query|@tanstack/react-router|react|zod)(/|$)' },
    },
    {
      name: 'app-cli-external-allowlist',
      severity: 'error',
      from: { path: '^apps/cli', pathNot: '\\.test\\.tsx?$' },
      to: { path: external, pathNot: cliExternal },
    },
    {
      name: 'app-cli-test-external-allowlist',
      severity: 'error',
      from: { path: '^apps/cli/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: appCliTestExternal },
    },
    {
      name: 'scripts-external-allowlist',
      severity: 'error',
      from: { path: '^scripts', pathNot: '(\\.test\\.tsx?$|^scripts/backup/cloud\\.ts$|^scripts/generate-storefront-(live-stock|cart)-script\\.ts$)' },
      to: { path: external, pathNot: scriptsExternal },
    },
    {
      name: 'backup-cloud-external-allowlist',
      severity: 'error',
      from: { path: '^scripts/backup/cloud\\.ts$' },
      to: { path: external, pathNot: 'node_modules/@aws-sdk/(client-s3|client-sns)(/|$)' },
    },
    {
      name: 'storefront-script-generators-external-allowlist',
      severity: 'error',
      from: { path: '^scripts/generate-storefront-(live-stock|cart)-script\\.ts$' },
      to: { path: external, pathNot: 'node_modules/esbuild(/|$)' },
    },
    {
      name: 'scripts-test-external-allowlist',
      severity: 'error',
      from: { path: '^scripts/.*\\.test\\.tsx?$' },
      to: { path: external, pathNot: scriptsTestExternal },
    },
    {
      name: 'web-ui-is-presentational',
      severity: 'error',
      from: { path: '^apps/web/src/components/ui' },
      to: {
        path: '^(core|adapters|apps/web/src/(features|routes))|node_modules/@tanstack/react-(query|router)(/|$)',
        pathNot: '^core/domain/password\\.ts$',
      },
    },
    {
      name: 'web-lib-no-react',
      severity: 'error',
      comment: 'lib is pure TypeScript: no react (frontend-lint-plan Phase 2)',
      from: { path: '^apps/web/src/lib' },
      to: { path: 'node_modules/(react|react-dom)(/|$)' },
    },
    {
      name: 'web-lib-has-no-app-internal-deps',
      severity: 'error',
      comment: 'lib is a pure utility leaf: no app-internal imports (frontend-lint-plan Phase 2)',
      from: { path: '^apps/web/src/lib' },
      to: { path: '^(core|adapters|apps)', pathNot: '^apps/web/src/lib' },
    },
    {
      name: 'web-routes-stay-thin',
      severity: 'error',
      comment: 'routes render features only: no core, adapters or api wiring (frontend-lint-plan Phase 2)',
      from: { path: '^apps/web/src/routes' },
      to: { path: '^(core|adapters)|^apps/web/src/api\\.' },
    },
    {
      name: 'web-features-consume-bound-actions',
      severity: 'error',
      comment:
        'features consume bound actions from api.ts, never adapters directly (frontend-lint-plan Phase 2)',
      from: { path: '^apps/web/src/features' },
      to: { path: '^adapters' },
    },
    {
      name: 'web-features-are-islands',
      severity: 'error',
      comment:
        'a feature imports only itself, never a sibling feature (frontend-lint-plan Phase 2)',
      from: { path: '^apps/web/src/features/([^/]+)/' },
      to: {
        path: '^apps/web/src/features/([^/]+)/',
        pathNot: '^apps/web/src/features/$1/',
      },
    },
    {
      name: 'web-api-is-the-only-client-construction-site',
      severity: 'error',
      comment:
        'api.ts is the only web module besides main.tsx that binds adapters (frontend-lint-plan Phase 2)',
      from: {
        path: '^apps/web/src',
        pathNot: '^apps/web/src/(api\\.ts|main\\.tsx)',
      },
      to: { path: '^adapters/auth' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '\\.stories\\.tsx$' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
  },
};
