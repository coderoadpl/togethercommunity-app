import js from '@eslint/js';
import tanstackQuery from '@tanstack/eslint-plugin-query';
import react from 'eslint-plugin-react';
import reactCompiler from 'eslint-plugin-react-compiler';
import reactHooks from 'eslint-plugin-react-hooks';
import i18next from 'eslint-plugin-i18next';
import tseslint from 'typescript-eslint';
import boundaries from 'eslint-plugin-boundaries';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import together from './eslint-plugin-together/index.js';

const sxLayoutBaseline = JSON.parse(
  readFileSync(
    join(import.meta.dirname, 'eslint-plugin-together/sx-layout-baseline.json'),
    'utf8',
  ),
);

const BROWSER_SHARED_FILES = [
  'core/{domain,contract,client}/**/*.ts',
  'adapters/auth/client-adapter.ts',
  'adapters/auth/two-factor-challenge.ts',
  'apps/server/src/direct-sales-link-money.ts',
  'apps/server/src/storefront-cart-client.ts',
  'apps/server/src/storefront-live-copy.ts',
  'apps/server/src/storefront-live-stock-client.ts',
  'apps/server/src/storefront-markup.ts',
  'apps/server/src/storefront-offer-read.ts',
];
const BROWSER_FILES = ['apps/web/src/**/*.{ts,tsx}', ...BROWSER_SHARED_FILES];
const BROWSER_IGNORES = ['**/*.test.*', '**/*.stories.*', '**/*.fixture.*', 'apps/web/src/test/**', 'apps/web/src/stories/**'];
const BROWSER_TARGET_MESSAGE = 'This API is unavailable in Chrome 107, Edge 107, Firefox 104 or Safari 16. Use an established API without mutating shared data.';
const BROWSER_STATIC_APIS = [
  { object: 'URL', property: 'canParse' },
  { object: 'URL', property: 'parse' },
  { object: 'Array', property: 'fromAsync' },
  { object: 'Promise', property: 'withResolvers' },
  { object: 'Object', property: 'groupBy' },
  { object: 'Map', property: 'groupBy' },
  { object: 'Promise', property: 'try' },
  { object: 'RegExp', property: 'escape' },
  { object: 'Math', property: 'sumPrecise' },
  { object: 'Intl', property: 'Segmenter' },
  { object: 'Intl', property: 'DurationFormat' },
  { object: 'AbortSignal', property: 'any' },
  { object: 'Uint8Array', property: 'fromBase64' },
  { object: 'Uint8Array', property: 'fromHex' },
];
const BROWSER_API_BANS = [
  ...BROWSER_STATIC_APIS,
  ...['toSorted', 'toReversed', 'toSpliced', 'toWellFormed', 'isWellFormed', 'toBase64', 'setFromBase64', 'toHex', 'setFromHex', 'getSetCookie'].map((property) => ({ property })),
].map((restriction) => ({ ...restriction, message: BROWSER_TARGET_MESSAGE }));
const SERVER_ONLY_BROWSER_EXPORTS = [
  { file: 'core/domain/network.ts', name: 'secureApiBaseUrl', property: 'canParse' },
  { file: 'core/domain/surface-domain.ts', name: 'canonicalTenantDomain', property: 'toSorted' },
  { file: 'adapters/auth/client-adapter.ts', name: 'readTwoFactorChallengeCookie', property: 'getSetCookie' },
];
const staticPropertySelector = (name, field = 'property', owner = '') => {
  const prefix = owner === '' ? '' : `${owner}.`;
  const key = `${prefix}${field}`;
  return `:matches([${prefix}computed=false][${key}.type="Identifier"][${key}.name="${name}"], [${key}.type="Literal"][${key}.value="${name}"], [${key}.type="TemplateLiteral"][${key}.expressions.length=0][${key}.quasis.0.value.cooked="${name}"])`;
};
const browserStaticSyntaxBans = (exception) => BROWSER_STATIC_APIS.map(({ object, property }) => {
  const globals = '/^(window|globalThis|self)$/';
  const objectKey = staticPropertySelector(object, 'key');
  const propertyKey = staticPropertySelector(property, 'key');
  const propertyAccess = staticPropertySelector(property);
  const qualified = (value) => `[${value}.object.name=${globals}]${staticPropertySelector(object, 'property', value)}`;
  const selectors = [
    `MemberExpression[object.name="${object}"]${propertyAccess}`,
    `MemberExpression${qualified('object')}${propertyAccess}`,
    `VariableDeclarator${qualified('init')} > ObjectPattern > Property${propertyKey}`,
    `AssignmentExpression${qualified('right')} > ObjectPattern > Property${propertyKey}`,
    `:matches(VariableDeclarator[init.name=${globals}], AssignmentExpression[right.name=${globals}]) > ObjectPattern > Property${objectKey} > ObjectPattern > Property${propertyKey}`,
  ];
  const outsideException = exception?.property === property ? `:not(VariableDeclarator[id.name="${exception.name}"] *)` : '';
  return { selector: `:matches(${selectors.join(', ')})${outsideException}`, message: BROWSER_TARGET_MESSAGE };
});

const AS_BAN = {
  selector: 'TSAsExpression:not([typeAnnotation.typeName.name="const"])',
  message: 'Type assertions (`as`) are forbidden; parse or narrow instead. `as const` is allowed.',
};

const AUTH_API_LITERAL_BAN = {
  selector: 'Literal[value=/api\\/auth/], TemplateElement[value.raw=/api\\/auth/]',
  message: 'Do not call or spell Better Auth HTTP routes outside adapters/auth; use the auth adapter port.',
};

const REACT_API_BANS = [
  {
    selector: 'TSQualifiedName[left.name="React"][right.name=/^(FC|FunctionComponent)$/]',
    message: 'React.FC is banned: type props explicitly with `({ ... }: Props)` (React 19 conventions).',
  },
  {
    selector: 'CallExpression[callee.name="forwardRef"], CallExpression[callee.property.name="forwardRef"]',
    message: 'forwardRef is banned: `ref` is a normal prop in React 19.',
  },
  {
    selector: 'MemberExpression[property.name="defaultProps"]',
    message: 'Component defaultProps are banned: use default parameter values instead.',
  },
  {
    selector: 'JSXMemberExpression[property.name="Provider"]',
    message: '<Context.Provider> is banned: render <Context> directly (React 19).',
  },
];

const QUERY_HOOK_BANS = [
  {
    selector: 'CallExpression[typeArguments][callee.name=/^(useQuery|useQueries|useMutation)$/]',
    message: 'No explicit type arguments on useQuery/useQueries/useMutation: types flow from core/client descriptors.',
  },
  {
    selector: 'VariableDeclarator[id.type="ObjectPattern"][init.callee.name="useQueryClient"]',
    message: 'Do not destructure useQueryClient(): QueryClient methods depend on `this` binding.',
  },
  {
    selector: 'Property[key.name="defaultOptions"] Property[key.name="queryFn"]',
    message: 'No global defaultOptions.queries.queryFn: it bypasses the typed core/client.',
  },
];

const NEW_QUERY_CLIENT_BAN = {
  selector: 'NewExpression[callee.name="QueryClient"]',
  message: 'new QueryClient() lives only in apps/web/src/query-client.ts and the test harness.',
};

const QUERY_KEY_BAN = {
  selector: 'Property[key.name="queryKey"]',
  message: 'Inline query definitions are banned in apps/web: keys live in core/client descriptors.',
};

const VI_MOCK_BAN = {
  selector:
    'CallExpression[callee.object.name=/^(vi|jest)$/][callee.property.name="mock"][arguments.0.value=/@tanstack\\/react-query|core\\/client/]',
  message: 'Mocking @tanstack/react-query or core/client is banned: use a real QueryClient + MSW.',
};

const NO_HTTP = 'No direct HTTP in apps/web: go through core/client descriptors via TanStack Query.';
const HTTP_GLOBALS = ['fetch', 'XMLHttpRequest', 'EventSource', 'WebSocket'].map((name) => ({
  name,
  message: NO_HTTP,
}));

const STORAGE_MESSAGE =
  'localStorage/sessionStorage are banned outside the designated persistence helper (theme-mode.tsx).';
const STORAGE_GLOBALS = ['localStorage', 'sessionStorage'].map((name) => ({
  name,
  message: STORAGE_MESSAGE,
}));

const HTTP_IMPORT_BANS = ['axios', 'ky', 'got'].map((name) => ({ name, message: NO_HTTP }));

const CLIENT_CONSTRUCTION_BANS = [
  {
    name: '#core/client/index.js',
    importNames: ['createApiClient', 'request'],
    message:
      'createApiClient and request are bound once in apps/web/src/api.ts: import bound actions from api.ts, never construct a client.',
  },
  {
    name: '#core/client/http.js',
    importNames: ['createApiClient', 'request'],
    message:
      'createApiClient and request are bound once in apps/web/src/api.ts: import bound actions from api.ts, never construct a client.',
  },
  {
    name: '#core/client/sign-in-clients.js',
    importNames: ['createSignInClientApi'],
    message:
      'createSignInClientApi is bound once in apps/web/src/api.ts: import bound actions from api.ts, never construct a client.',
  },
  {
    name: '#adapters/auth/client-adapter.js',
    message:
      'The auth client adapter is instantiated only in apps/web/src/api.ts: import bound actions from api.ts.',
  },
];

const DEVTOOLS_BAN = [
  {
    name: '@tanstack/react-query-devtools',
    message: 'Query Devtools are wired only in main.tsx (dev-only composition root).',
  },
];

const STATE_LIB_MESSAGE =
  'Global state libraries are banned: server state lives in TanStack Query, UI state stays local (React 19 / compiler).';
const STATE_LIB_BANS = [
  'redux',
  '@reduxjs/toolkit',
  'zustand',
  'jotai',
  'mobx',
  'valtio',
  'recoil',
].map((name) => ({ name, message: STATE_LIB_MESSAGE }));

const QUERY_CLIENT_SINGLETON_PATTERN = {
  regex: 'query-client\\.js$',
  message:
    'Do not import the QueryClient singleton: reach it via useQueryClient(). Only main.tsx wires it.',
};

const ISLAND_CORE_PURITY =
  'Island cores are pure TypeScript: React and TanStack React Query stay outside the core seam.';
const ISLAND_CORE_IMPORT_BANS = ['react', 'react-dom', '@tanstack/react-query'].map((name) => ({
  name,
  message: ISLAND_CORE_PURITY,
}));
const ISLAND_CORE_PORTABILITY_PATTERN = {
  group: ['../*', '../**'],
  message:
    'Island cores are portable and DOM-free: inject web dependencies outside core instead of using parent-relative imports.',
};
const AUTH_ADAPTER_EXTERNALS = ['@better-auth/passkey', 'better-auth', 'drizzle-orm', 'jose', 'node:crypto', 'pg', 'zod'];

/**
 * Layer boundaries (PRD §3.2). `boundaries/element-types` denies everything by
 * default; each rule below is an explicit permission. dependency-cruiser
 * double-checks the same graph plus vendor bans in `pnpm run depcruise`.
 */
export default tseslint.config(
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'packages/client-sdk/dist/**',
      'drizzle/**',
      'storybook-static/**',
      'out/**',
    ],
  },
  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  {
    files: ['apps/web/src/**/*.tsx'],
    ignores: ['apps/web/src/**/*.test.tsx', 'apps/web/src/**/*.stories.tsx', 'apps/web/src/i18n/**'],
    plugins: { i18next },
    rules: {
      'i18next/no-literal-string': [
        'error',
        {
          framework: 'react',
          mode: 'jsx-only',
          'jsx-attributes': {
            include: ['aria-label', 'title'],
          },
          words: {
            exclude: ['^[^A-Za-z]+$'],
          },
          callees: {
            exclude: [
              'i18n(ext)?', 't', 'require', 'addEventListener', 'removeEventListener',
              'postMessage', 'getElementById', 'dispatch', 'commit', 'includes',
              'indexOf', 'endsWith', 'startsWith', '^field$',
            ],
          },
          'jsx-components': {
            exclude: ['Trans', '^DemoValue$'],
          },
        },
      ],
    },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        console: 'readonly',
        document: 'readonly',
        localStorage: 'readonly',
        matchMedia: 'readonly',
        process: 'readonly',
      },
    },
    rules: js.configs.recommended.rules,
  },
  {
    files: ['**/*.cjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: {
        console: 'readonly',
        module: 'readonly',
        process: 'readonly',
        require: 'readonly',
      },
    },
    rules: js.configs.recommended.rules,
  },
  ...tseslint.configs.strict,
  {
    files: ['**/*.ts', '**/*.tsx'],
    plugins: { boundaries },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    settings: {
      'boundaries/dependency-nodes': ['import', 'export', 'dynamic-import'],
      'boundaries/elements': [
        { type: 'core-domain', pattern: 'core/domain/**', mode: 'full' },
        { type: 'core-contract', pattern: 'core/contract/**', mode: 'full' },
        { type: 'core-server', pattern: 'core/server/**', mode: 'full' },
        { type: 'core-client', pattern: 'core/client/**', mode: 'full' },
        { type: 'adapter-db', pattern: 'adapters/db/**', mode: 'full' },
        { type: 'adapter-auth', pattern: 'adapters/auth/**', mode: 'full' },
        { type: 'adapter-crypto', pattern: 'adapters/crypto/**', mode: 'full' },
        { type: 'adapter-domains', pattern: 'adapters/domains/**', mode: 'full' },
        { type: 'adapter-email', pattern: 'adapters/email/**', mode: 'full' },
        { type: 'adapter-invoicing', pattern: 'adapters/invoicing/**', mode: 'full' },
        { type: 'adapter-notifications', pattern: 'adapters/notifications/**', mode: 'full' },
        { type: 'adapter-qr', pattern: 'adapters/qr/**', mode: 'full' },
        { type: 'adapter-scheduler', pattern: 'adapters/scheduler/**', mode: 'full' },
        { type: 'adapter-marketing', pattern: 'adapters/marketing/**', mode: 'full' },
        { type: 'adapter-furgonetka', pattern: 'adapters/furgonetka/**', mode: 'full' },
        { type: 'adapter-shipx', pattern: 'adapters/shipx/**', mode: 'full' },
        { type: 'adapter-payment', pattern: 'adapters/payment/**', mode: 'full' },
        { type: 'adapter-video', pattern: 'adapters/video/**', mode: 'full' },
        { type: 'adapter-telemetry', pattern: 'adapters/telemetry/**', mode: 'full' },
        { type: 'adapter-personalisation', pattern: 'adapters/personalisation/**', mode: 'full' },
        { type: 'adapter-currency-rates', pattern: 'adapters/currency-rates/**', mode: 'full' },
        { type: 'adapter-storage', pattern: 'adapters/storage/**', mode: 'full' },
        {
          type: 'platform-entry',
          pattern: 'apps/server/src/entry.vercel.ts',
          mode: 'full',
        },
        {
          type: 'platform-entry-test',
          pattern: 'apps/server/src/entry.vercel.test.ts',
          mode: 'full',
        },
        {
          type: 'vercel-function',
          pattern: ['api/index.ts', 'api/platform-reset.ts'],
          mode: 'full',
        },
        { type: 'app-server', pattern: 'apps/server/**', mode: 'full' },
        { type: 'web-story-module-test', pattern: 'apps/web/src/stories/stories.test.tsx', mode: 'full' },
        { type: 'visual-support', pattern: ['scripts/story-clock.ts', 'scripts/visual-request-policy.ts'], mode: 'full' },
        { type: 'story-play-outcome', pattern: 'scripts/story-play-outcome.ts', mode: 'full' },
        { type: 'web-fixture', pattern: ['apps/web/src/stories/fixture-client.ts', 'apps/web/src/stories/fixture-key.ts'], mode: 'full' },
        { type: 'web-page-decorator', pattern: 'apps/web/src/stories/page-decorators.tsx', mode: 'full' },
        { type: 'web-fixture-api', pattern: 'apps/web/src/stories/api.fixtures.ts', mode: 'full' },
        { type: 'web-main-test', pattern: ['apps/web/src/app-router.test.tsx', 'apps/web/src/cross-surface-links.test.tsx'], mode: 'full' },
        { type: 'web-main', pattern: ['apps/web/src/main.tsx', 'apps/web/src/app-router.tsx'], mode: 'full' },
        { type: 'web-api', pattern: 'apps/web/src/api.ts', mode: 'full' },
        { type: 'web-routes', pattern: 'apps/web/src/routes/**', mode: 'full' },
        {
          type: 'web-island-core',
          pattern: 'apps/web/src/features/(*)/core/**',
          mode: 'full',
          capture: ['feature'],
        },
        {
          type: 'web-features',
          pattern: 'apps/web/src/features/(*)/**',
          mode: 'full',
          capture: ['feature'],
        },
        { type: 'web-layout', pattern: 'apps/web/src/components/layout/**', mode: 'full' },
        { type: 'web-ui', pattern: 'apps/web/src/components/ui/**', mode: 'full' },
        { type: 'web-lib', pattern: 'apps/web/src/lib/**', mode: 'full' },
        { type: 'web-test', pattern: 'apps/web/src/test/**', mode: 'full' },
        { type: 'web-theme', pattern: 'apps/web/src/theme*', mode: 'full' },
        { type: 'web-i18n', pattern: 'apps/web/src/i18n/**', mode: 'full' },
        {
          type: 'web-notifications',
          pattern: [
            'apps/web/src/NotificationBell*',
            'apps/web/src/NotificationList*',
            'apps/web/src/notification-icons*',
            'apps/web/src/notification-links*',
            'apps/web/src/notifications-data*',
            'apps/web/src/notifications-stream*',
            'apps/web/src/notifications-transport*',
          ],
          mode: 'full',
        },
        { type: 'web-preferences', pattern: 'apps/web/src/EmailLanguageSwitcher*', mode: 'full' },
        { type: 'web-branding', pattern: 'apps/web/src/branding*', mode: 'full' },
        { type: 'web-host-surfaces', pattern: 'apps/web/src/host-surfaces*', mode: 'full' },
        { type: 'app-web', pattern: 'apps/web/**', mode: 'full' },
        { type: 'app-cli', pattern: 'apps/cli/**', mode: 'full' },
        { type: 'config', pattern: '*.config.ts', mode: 'full' },
      ],
      'import/resolver': {
        typescript: { project: './tsconfig.json' },
      },
    },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: false }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      'no-restricted-syntax': ['error', AS_BAN, AUTH_API_LITERAL_BAN],
      'boundaries/element-types': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import ${dependency.type} (see PRD §3.2)',
          rules: [
            { from: ['web-page-decorator'], allow: ['core-contract', 'web-routes', 'visual-support', 'web-fixture', 'web-theme', 'web-i18n', 'web-ui', 'web-notifications', 'web-branding', 'web-host-surfaces', 'web-features'] },
            { from: ['visual-support'], allow: ['visual-support', 'core-client', 'core-contract'] },
            { from: ['web-fixture'], allow: ['visual-support', 'web-fixture', 'core-client', 'core-contract'] },
            { from: ['web-fixture-api'], allow: ['web-api', 'web-fixture'] },
            { from: ['core-domain'], allow: ['core-domain'] },
            { from: ['core-contract'], allow: ['core-domain', 'core-contract'] },
            { from: ['core-server'], allow: ['core-domain', 'core-server'] },
            { from: ['core-client'], allow: ['core-domain', 'core-contract', 'core-client'] },
            { from: ['adapter-currency-rates'], allow: ['core-domain', 'core-server', 'adapter-currency-rates'] },
            {
              from: [
                'adapter-db',
                'adapter-auth',
                'adapter-crypto',
                'adapter-domains',
                'adapter-email',
                'adapter-invoicing',
                'adapter-notifications',
                'adapter-qr',
                'adapter-scheduler',
                'adapter-marketing',
                'adapter-shipx',
                'adapter-furgonetka',
                'adapter-payment',
                'adapter-video',
                'adapter-storage',
                'adapter-telemetry',
                'adapter-personalisation',
              ],
              allow: [
                'core-domain',
                'core-server',
                'core-client',
                'adapter-db',
                'adapter-auth',
                'adapter-crypto',
                'adapter-domains',
                'adapter-email',
                'adapter-invoicing',
                'adapter-notifications',
                'adapter-qr',
                'adapter-scheduler',
                'adapter-marketing',
                'adapter-shipx',
                'adapter-furgonetka',
                'adapter-payment',
                'adapter-video',
                'adapter-storage',
                'adapter-telemetry',
                'adapter-personalisation',
                'adapter-currency-rates',
              ],
            },
            {
              from: ['vercel-function'],
              allow: ['platform-entry'],
            },
            {
              from: ['platform-entry'],
              allow: ['app-server'],
            },
            {
              from: ['platform-entry-test'],
              allow: ['platform-entry', 'app-server'],
            },
            {
              from: ['app-server'],
              allow: [
                'core-domain',
                'core-contract',
                'core-server',
                'adapter-db',
                'adapter-auth',
                'adapter-crypto',
                'adapter-domains',
                'adapter-email',
                'adapter-invoicing',
                'adapter-notifications',
                'adapter-qr',
                'adapter-scheduler',
                'adapter-marketing',
                'adapter-shipx',
                'adapter-furgonetka',
                'adapter-payment',
                'adapter-video',
                'adapter-storage',
                'adapter-telemetry',
                'adapter-personalisation',
                'adapter-currency-rates',
                'app-server',
              ],
            },
            {
              from: ['app-web'],
              allow: ['core-domain', 'core-contract', 'core-client', 'adapter-auth', 'app-web', 'web-i18n'],
            },
            {
              from: ['web-main'],
              allow: [
                'web-main',
                'web-api',
                'web-routes',
                'web-features',
                'web-layout',
                'web-ui',
                'web-lib',
                'web-theme',
                'web-i18n',
                'web-notifications',
                'web-preferences',
                'web-branding',
                'web-host-surfaces',
                'app-web',
                'core-domain',
                'core-contract',
                'core-client',
                'adapter-auth',
              ],
            },
            {
              from: ['web-api'],
              allow: ['web-api', 'core-domain', 'core-contract', 'core-client', 'adapter-auth'],
            },
            {
              from: ['web-routes'],
              allow: ['web-routes', 'web-features', 'web-layout', 'web-ui', 'web-lib'],
            },
            {
              from: ['web-island-core'],
              allow: [
                ['web-island-core', { feature: '${from.feature}' }],
                'core-domain',
                'core-contract',
                'core-client',
              ],
            },
            {
              from: ['web-features'],
              allow: [
                ['web-features', { feature: '${from.feature}' }],
                ['web-island-core', { feature: '${from.feature}' }],
                'web-api',
                'web-layout',
                'web-ui',
                'web-lib',
                'web-theme',
                'web-i18n',
                'web-notifications',
                'web-preferences',
                'web-branding',
                'web-host-surfaces',
                'web-test',
                'core-domain',
                'core-contract',
                'core-client',
              ],
            },
            {
              from: ['web-main-test'],
              allow: ['web-main', 'web-host-surfaces', 'web-i18n', 'web-theme', 'web-test', 'core-domain'],
            },
            {
              from: ['web-host-surfaces'],
              allow: ['web-host-surfaces', 'web-api', 'web-test', 'core-domain', 'core-contract', 'core-client'],
            },
            {
              from: ['web-notifications'],
              allow: [
                'web-notifications',
                'web-api',
                'web-host-surfaces',
                'web-ui',
                'web-lib',
                'web-theme',
                'web-i18n',
                'web-test',
                'core-domain',
                'core-contract',
                'core-client',
              ],
            },
            {
              from: ['web-preferences'],
              allow: [
                'web-preferences',
                'web-api',
                'web-ui',
                'web-lib',
                'web-theme',
                'web-i18n',
                'web-test',
                'core-domain',
                'core-contract',
                'core-client',
              ],
            },
            {
              from: ['web-branding'],
              allow: [
                'web-branding',
                'web-api',
                'web-layout',
                'web-ui',
                'web-lib',
                'web-theme',
                'web-i18n',
                'web-test',
                'core-domain',
                'core-contract',
                'core-client',
              ],
            },
            {
              from: ['web-test'],
              allow: ['web-test'],
            },
            {
              from: ['web-layout'],
              allow: ['web-layout', 'web-theme'],
            },
            {
              from: ['web-ui'],
              allow: ['web-ui', 'web-lib', 'web-theme', 'web-i18n', 'core-domain'],
            },
            {
              from: ['web-lib'],
              allow: ['web-lib'],
            },
            {
              from: ['web-theme'],
              allow: ['web-theme', 'core-domain'],
            },
            {
              from: ['web-i18n'],
              allow: ['web-i18n', 'web-theme', 'core-domain'],
            },
            {
              from: ['app-cli'],
              allow: ['core-domain', 'core-contract', 'core-client', 'adapter-auth', 'app-cli'],
            },
          ],
        },
      ],
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [
            { from: ['web-story-module-test'], allow: ['node:fs', 'vite', 'vitest'] },
            { from: ['web-fixture', 'story-play-outcome'], allow: ['zod'] },
            { from: ['web-page-decorator'], allow: ['@storybook/react-vite', '@mui/material', '@tanstack/react-query', '@tanstack/react-router', 'react', 'zod'] },
            {
              from: ['core-domain', 'core-contract'],
              allow: ['zod'],
            },
            {
              from: ['core-client'],
              allow: ['@tanstack/query-core', 'zod'],
            },
            {
              from: ['core-server'],
              allow: ['marked', 'parse5'],
            },
            {
              from: ['adapter-db'],
              allow: ['@neondatabase/serverless', 'drizzle-orm', 'pg'],
            },
            {
              from: ['adapter-auth'],
              allow: AUTH_ADAPTER_EXTERNALS,
            },
            {
              from: ['adapter-crypto'],
              allow: ['node:crypto'],
            },
            {
              from: ['adapter-email'],
              allow: ['@aws-sdk/client-ses', '@aws-sdk/client-sns', 'parse5', 'nodemailer'],
            },
            {
              from: ['adapter-invoicing'],
              allow: ['libxml2-wasm', 'node:crypto', 'node:url', 'qrcode', 'zod'],
            },
            { from: ['adapter-notifications'], allow: [] },
            { from: ['adapter-qr'], allow: ['qrcode'] },
            { from: ['adapter-scheduler'], allow: [] },
            { from: ['adapter-marketing'], allow: ['zod'] },
            { from: ['adapter-shipx'], allow: ['zod'] },
            { from: ['adapter-furgonetka'], allow: ['node:crypto', 'zod'] },
            {
              from: ['adapter-payment'],
              allow: ['node:crypto', 'stripe'],
            },
            {
              from: ['adapter-domains'],
              allow: ['dns-packet', 'node:crypto', 'node:dgram', 'node:dns', 'node:http', 'node:net', 'zod'],
            },
            {
              from: ['adapter-video'],
              allow: ['zod'],
            },
            { from: ['adapter-personalisation'], allow: ['pdf-lib', 'fflate', '@xmldom/xmldom'] },
            {
              from: ['adapter-currency-rates'],
              allow: ['@xmldom/xmldom', 'node:crypto', 'zod'],
            },
            {
              from: ['adapter-telemetry'],
              allow: ['mongodb', 'node:crypto', 'node:dns', 'node:net'],
            },
            {
              from: ['adapter-storage'],
              allow: ['node:crypto', 'node:dns', 'node:net', 'sharp', 'undici'],
            },
            {
              from: ['vercel-function'],
              allow: [],
            },
            {
              from: ['platform-entry'],
              allow: ['@hono/node-server', '@vercel/functions', 'node:http'],
            },
            {
              from: ['platform-entry-test'],
              allow: ['vitest'],
            },
            {
              from: ['app-server'],
              allow: [
                '@hono/node-server',
                '@opentelemetry/api',
                '@opentelemetry/exporter-trace-otlp-http',
                '@opentelemetry/resources',
                '@opentelemetry/sdk-trace-base',
                '@opentelemetry/sdk-trace-node',
                '@opentelemetry/semantic-conventions',
                'hono',
                'node:crypto',
                'vitest',
                'zod',
              ],
            },
            {
              from: ['web-main'],
              allow: [
                '@fontsource/fraunces',
                '@fontsource/inter',
                '@fontsource/jetbrains-mono',
                '@fontsource/manrope',
                '@fontsource/poppins',
                '@fontsource/space-grotesk',
                '@mui/material',
                '@tanstack/react-query',
                '@tanstack/react-query-devtools',
                '@tanstack/react-router',
                'react',
                'react-dom',
              ],
            },
            {
              from: ['web-api'],
              allow: ['@opentelemetry/api'],
            },
            {
              from: ['web-routes'],
              allow: ['@tanstack/react-router'],
            },
            {
              from: ['web-island-core'],
              allow: [],
            },
            {
              from: ['web-features'],
              allow: [
                '@mui/material',
                '@mui/x-tree-view',
                '@tanstack/react-query',
                '@tanstack/react-router',
                '@testing-library/react',
                '@testing-library/user-event',
                'dompurify',
                'marked',
                'msw',
                'react',
                'vitest',
                'zod',
              ],
            },
            {
              from: ['web-layout'],
              allow: [
                '@mui/material',
                '@testing-library/react',
                '@testing-library/user-event',
                'react',
                'vitest',
              ],
            },
            {
              from: ['web-ui'],
              allow: [
                '@mui/material',
                '@mui/x-data-grid',
                '@tiptap/extension-code-block',
                '@tiptap/extension-image',
                '@tiptap/extension-italic',
                '@tiptap/extension-link',
                '@tiptap/extension-placeholder',
                '@tiptap/markdown',
                '@tiptap/react',
                '@tiptap/starter-kit',
                '@testing-library/react',
                '@testing-library/user-event',
                'dompurify',
                'qrcode',
                'react',
                'vitest',
              ],
            },
            {
              from: ['web-test'],
              allow: [
                '@tanstack/react-query',
                '@testing-library/jest-dom',
                '@testing-library/react',
                'msw',
                'react',
                'vitest',
              ],
            },
            {
              from: ['web-theme'],
              allow: ['@mui/material', '@mui/x-tree-view', 'react', 'vitest'],
            },
            {
              from: ['web-i18n'],
              allow: ['react', 'vitest'],
            },
            {
              from: ['web-notifications'],
              allow: [
                '@mui/material',
                '@tanstack/react-query',
                '@tanstack/react-router',
                '@testing-library/react',
                '@testing-library/user-event',
                'msw',
                'react',
                'vitest',
              ],
            },
            {
              from: ['web-preferences'],
              allow: [
                '@mui/material',
                '@tanstack/react-query',
                '@testing-library/react',
                '@testing-library/user-event',
                'msw',
                'react',
                'vitest',
              ],
            },
            {
              from: ['web-main-test'],
              allow: ['@tanstack/react-router', '@testing-library/react', 'vitest'],
            },
            {
              from: ['web-host-surfaces'],
              allow: ['@tanstack/react-query', '@tanstack/react-router', '@testing-library/react', 'msw', 'react', 'vitest'],
            },
            {
              from: ['web-branding'],
              allow: [
                '@mui/material',
                '@tanstack/react-query',
                '@testing-library/react',
                'msw',
                'react',
                'vitest',
              ],
            },
            {
              from: ['app-web'],
              allow: [
                '@mui/material',
                '@opentelemetry/api',
                '@sentry/react',
                '@tanstack/react-query',
                '@testing-library/react',
                '@vitejs/plugin-react',
                'node:url',
                'react',
                'vite',
                'vitest',
              ],
            },
            {
              from: ['app-cli'],
              allow: ['commander', 'node:fs', 'node:fs/promises', 'node:os', 'node:path', 'zod'],
            },
            {
              from: ['config'],
              allow: ['@vitejs/plugin-react', 'drizzle-kit', 'node:url', 'vite', 'vitest'],
            },
          ],
        },
      ],
    },
  },
  {
    files: ['{core,adapters,apps,packages,api}/**/*.{ts,tsx}'],
    rules: {
      'boundaries/no-unknown-files': 'error',
    },
  },
  {
    files: ['core/**/*.test.ts', 'core/**/*.test.tsx'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [
            {
              from: ['core-domain', 'core-contract'],
              allow: ['node:fs', 'node:path', 'vitest', 'zod'],
            },
            { from: ['core-client'], allow: ['@tanstack/query-core', 'vitest', 'zod'] },
            { from: ['core-server'], allow: ['vitest'] },
          ],
        },
      ],
    },
  },
  {
    files: ['adapters/auth/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', AS_BAN],
    },
  },
  {
    files: ['adapters/auth/host-control-dns.ts'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [{ from: ['adapter-auth'], allow: [...AUTH_ADAPTER_EXTERNALS, 'node:dns'] }],
        },
      ],
    },
  },
  {
    files: ['adapters/auth/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [{ from: ['adapter-auth'], allow: [...AUTH_ADAPTER_EXTERNALS, 'vitest'] }],
        },
      ],
    },
  },
  {
    files: ['adapters/auth/create-auth.ts'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [
            {
              from: ['adapter-auth'],
              allow: ['@better-auth/passkey', 'better-auth', 'drizzle-orm', 'node:async_hooks', 'node:crypto', 'pg', 'zod'],
            },
          ],
        },
      ],
    },
  },
  {
    files: ['adapters/email/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [{ from: ['adapter-email'], allow: ['@aws-sdk/client-ses', '@aws-sdk/client-sns', 'parse5', 'nodemailer', 'vitest'] }],
        },
      ],
    },
  },
  {
    files: ['adapters/crypto/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [{ from: ['adapter-crypto'], allow: ['node:crypto', 'vitest'] }],
        },
      ],
    },
  },
  {
    files: ['adapters/{invoicing,notifications,qr}/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [
            {
              from: ['adapter-invoicing'],
              allow: ['node:crypto', 'node:fs', 'node:os', 'node:path', 'node:url', 'vitest', 'zod'],
            },
            { from: ['adapter-notifications'], allow: ['vitest'] },
            { from: ['adapter-qr'], allow: ['qrcode', 'vitest'] },
          ],
        },
      ],
    },
  },
  {
    files: ['adapters/notifications/apns.ts'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [{ from: ['adapter-notifications'], allow: ['node:crypto', 'node:http2'] }],
        },
      ],
    },
  },
  {
    files: ['adapters/notifications/apns.test.ts'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [{ from: ['adapter-notifications'], allow: ['node:crypto', 'node:http2', 'vitest'] }],
        },
      ],
    },
  },
  {
    files: ['adapters/{marketing,shipx,furgonetka,currency-rates}/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [
            { from: ['adapter-marketing'], allow: ['vitest'] },
            { from: ['adapter-shipx'], allow: ['node:fs', 'node:path', 'vitest', 'zod'] },
            { from: ['adapter-furgonetka'], allow: ['vitest'] },
            { from: ['adapter-currency-rates'], allow: ['node:fs', 'vitest'] },
          ],
        },
      ],
    },
  },
  {
    files: ['adapters/payment/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [{ from: ['adapter-payment'], allow: ['node:crypto', 'stripe', 'vitest'] }],
        },
      ],
    },
  },
  {
    files: ['adapters/domains/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [{ from: ['adapter-domains'], allow: ['dns-packet', 'node:events', 'node:http', 'node:net', 'vitest', 'zod'] }],
        },
      ],
    },
  },
  {
    files: ['adapters/video/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [{ from: ['adapter-video'], allow: ['vitest', 'zod'] }],
        },
      ],
    },
  },
  {
    files: ['adapters/telemetry/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [{ from: ['adapter-telemetry'], allow: ['mongodb', 'node:crypto', 'node:dns', 'node:net', 'vitest'] }],
        },
      ],
    },
  },
  {
    files: ['adapters/personalisation/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [{ from: ['adapter-personalisation'], allow: ['pdf-lib', 'fflate', '@xmldom/xmldom', 'vitest'] }],
        },
      ],
    },
  },
  {
    files: ['adapters/storage/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [{ from: ['adapter-storage'], allow: ['node:crypto', 'sharp', 'vitest'] }],
        },
      ],
    },
  },
  {
    files: ['adapters/db/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [
            {
              from: ['adapter-db'],
              allow: ['@neondatabase/serverless', 'better-auth', 'drizzle-orm', 'pg', 'vitest'],
            },
          ],
        },
      ],
    },
  },
  {
    // Migration tests stage a partial `drizzle/` folder on disk so the schema
    // can be replayed at the previous revision before the migration under test.
    files: ['adapters/db/**/*-migration.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [
            {
              from: ['adapter-db'],
              allow: [
                '@neondatabase/serverless',
                'drizzle-orm',
                'node:fs',
                'node:os',
                'node:path',
                'pg',
                'vitest',
              ],
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/cli/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [
            {
              from: ['app-cli'],
              allow: ['node:child_process', 'node:fs', 'node:os', 'node:path', 'vitest'],
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    plugins: {
      '@tanstack/query': tanstackQuery,
      together,
      react,
      'react-compiler': reactCompiler,
      'react-hooks': reactHooks,
    },
    settings: {
      react: {
        version: 'detect',
      },
    },
    languageOptions: {
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    rules: {
      '@tanstack/query/exhaustive-deps': 'error',
      '@tanstack/query/no-rest-destructuring': 'error',
      '@tanstack/query/stable-query-client': 'error',
      'together/query-descriptors-only': 'error',
      'together/sx-layout-only': ['error', { baseline: sxLayoutBaseline }],
      'react-compiler/react-compiler': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'react/no-unstable-nested-components': 'error',
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'no-restricted-globals': ['error', ...HTTP_GLOBALS, ...STORAGE_GLOBALS],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...HTTP_IMPORT_BANS,
            ...STATE_LIB_BANS,
            ...CLIENT_CONSTRUCTION_BANS,
            ...DEVTOOLS_BAN,
          ],
          patterns: [QUERY_CLIENT_SINGLETON_PATTERN],
        },
      ],
      'no-restricted-syntax': [
        'error',
        AS_BAN,
        AUTH_API_LITERAL_BAN,
        ...REACT_API_BANS,
        ...QUERY_HOOK_BANS,
        NEW_QUERY_CLIENT_BAN,
        QUERY_KEY_BAN,
      ],
    },
  },
  {
    files: ['apps/web/src/features/checkout/InlineStripePayment.tsx'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [
            {
              from: ['web-features'],
              allow: ['@mui/material', '@stripe/react-stripe-js', '@stripe/stripe-js', 'react'],
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/web/src/theme-mode.tsx'],
    rules: {
      'no-restricted-globals': ['error', ...HTTP_GLOBALS],
    },
  },
  {
    files: ['apps/web/src/features/*/core/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...HTTP_IMPORT_BANS,
            ...STATE_LIB_BANS,
            ...CLIENT_CONSTRUCTION_BANS,
            ...DEVTOOLS_BAN,
            ...ISLAND_CORE_IMPORT_BANS,
          ],
          patterns: [QUERY_CLIENT_SINGLETON_PATTERN, ISLAND_CORE_PORTABILITY_PATTERN],
        },
      ],
    },
  },
  {
    files: ['apps/web/src/features/*/core/events.ts'],
    rules: {
      'together/event-suffix-taxonomy': 'error',
    },
  },
  {
    files: ['apps/web/src/features/*/core/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/external': [
        'error',
        {
          default: 'disallow',
          message:
            '${file.type} is not allowed to import external package "${dependency.source}" (PRD §3.2)',
          rules: [{ from: ['web-island-core'], allow: ['vitest'] }],
        },
      ],
    },
  },
  {
    // Scoped exception: the SSE wrapper is the single EventSource owner in apps/web.
    files: ['apps/web/src/notifications-stream.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...HTTP_GLOBALS.filter((global) => global.name !== 'EventSource'),
        ...STORAGE_GLOBALS,
      ],
    },
  },
  {
    files: ['apps/web/src/query-client.ts', 'apps/web/src/stories/page-decorators.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        AS_BAN,
        AUTH_API_LITERAL_BAN,
        ...REACT_API_BANS,
        ...QUERY_HOOK_BANS,
        QUERY_KEY_BAN,
      ],
    },
  },
  {
    files: ['apps/web/src/api.ts', 'apps/web/src/stories/fixture-client.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...HTTP_IMPORT_BANS, ...STATE_LIB_BANS, ...DEVTOOLS_BAN],
          patterns: [QUERY_CLIENT_SINGLETON_PATTERN],
        },
      ],
    },
  },
  {
    files: ['apps/web/src/main.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [...HTTP_IMPORT_BANS, ...STATE_LIB_BANS, ...CLIENT_CONSTRUCTION_BANS] },
      ],
    },
  },
  {
    files: ['apps/web/src/test/**/*.{ts,tsx}', 'apps/web/**/*.test.{ts,tsx}'],
    rules: {
      'together/query-descriptors-only': 'off',
      'no-restricted-syntax': [
        'error',
        AS_BAN,
        AUTH_API_LITERAL_BAN,
        ...REACT_API_BANS,
        ...QUERY_HOOK_BANS,
        VI_MOCK_BAN,
      ],
    },
  },
  {
    files: BROWSER_FILES,
    ignores: BROWSER_IGNORES,
    rules: {
      'no-restricted-properties': ['error', ...BROWSER_API_BANS],
    },
  },
  {
    files: BROWSER_SHARED_FILES,
    ignores: BROWSER_IGNORES,
    rules: {
      'no-restricted-syntax': ['error', AS_BAN, AUTH_API_LITERAL_BAN, ...browserStaticSyntaxBans()],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: BROWSER_IGNORES,
    rules: {
      'no-restricted-syntax': [
        'error', AS_BAN, AUTH_API_LITERAL_BAN, ...REACT_API_BANS, ...QUERY_HOOK_BANS,
        NEW_QUERY_CLIENT_BAN, QUERY_KEY_BAN, ...browserStaticSyntaxBans(),
      ],
    },
  },
  {
    files: ['apps/web/src/query-client.ts'],
    rules: {
      'no-restricted-syntax': [
        'error', AS_BAN, AUTH_API_LITERAL_BAN, ...REACT_API_BANS, ...QUERY_HOOK_BANS,
        QUERY_KEY_BAN, ...browserStaticSyntaxBans(),
      ],
    },
  },
  {
    files: ['adapters/auth/{client-adapter,two-factor-challenge}.ts'],
    rules: {
      'no-restricted-syntax': ['error', AS_BAN, ...browserStaticSyntaxBans()],
    },
  },
  ...SERVER_ONLY_BROWSER_EXPORTS.map((exception) => ({
    files: [exception.file],
    rules: {
      'no-restricted-properties': ['error', ...BROWSER_API_BANS.filter((ban) => ban.property !== exception.property)],
      'no-restricted-syntax': [
        'error', AS_BAN, ...(exception.file.startsWith('adapters/auth/') ? [] : [AUTH_API_LITERAL_BAN]),
        ...browserStaticSyntaxBans(exception),
        {
          selector: `:matches(MemberExpression${staticPropertySelector(exception.property)}, ObjectPattern > Property${staticPropertySelector(exception.property, 'key')}):not(VariableDeclarator[id.name="${exception.name}"] *)`,
          message: BROWSER_TARGET_MESSAGE,
        },
      ],
    },
  })),
  {
    // The wide event is the log: no step-logging in the server request path.
    files: ['apps/server/**/*.ts'],
    rules: {
      'no-console': 'error',
    },
  },
  {
    // Scoped exception (Observability §Enforcement): composition-root startup/fatal path.
    files: [
      'apps/server/src/entry.node.ts',
      'apps/server/src/entry.vercel.ts',
      'apps/server/src/env.ts',
    ],
    rules: {
      'no-console': 'off',
    },
  },
  {
    // Storybook stories are dev-only visual fixtures, not part of the layered
    // runtime graph: they compose layout primitives with inline mock data and
    // therefore opt out of the app-web boundary and layout-sx conventions.
    files: ['apps/web/src/stories/**/*.stories.tsx', 'apps/server/src/**/*.stories.tsx'],
    rules: {
      'boundaries/element-types': 'off',
      'boundaries/external': 'off',
      'together/query-descriptors-only': 'off',
      'together/sx-layout-only': 'off',
      'no-restricted-globals': 'off',
    },
  },
  {
    // Storybook config files live outside the layered graph.
    files: ['.storybook/**/*.{ts,tsx}'],
    rules: {
      'boundaries/element-types': 'off',
      'boundaries/external': 'off',
    },
  },
);
