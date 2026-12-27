import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ESLint, Linter } from 'eslint';
import { buildSync } from 'esbuild';
import { resolveConfig } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DIRECT_SALES_LINK_SCRIPT } from '../apps/server/src/direct-sales-link-page.js';
import { focusAlertScript, submitPendingScript } from '../apps/server/src/public-marketing-pages.js';
import { STOREFRONT_PRODUCT_SCRIPT } from '../apps/server/src/storefront-product-script.js';

const appRoot = join(import.meta.dirname, '..');
const eslint = new ESLint({ cwd: appRoot });
const browserMessage = 'This API is unavailable';

const lintProbe = async (engine: ESLint, path: string, code: string) => {
  const config: Linter.Config = await engine.calculateConfigForFile(path);
  if (config.languageOptions === undefined) throw new Error('Missing language options');
  const rules: Linter.RulesRecord = {};
  for (const name of ['no-restricted-properties', 'no-restricted-syntax']) {
    const rule = config.rules?.[name];
    if (rule !== undefined) rules[name] = rule;
  }
  return new Linter().verify(code, [{
    files: ['**/*.{ts,tsx}'],
    languageOptions: { ...config.languageOptions, parserOptions: { tsconfigRootDir: appRoot, project: false, projectService: false } },
    rules,
  }], { filename: path });
};

const browserMessages = async (engine: ESLint, path: string, code: string) => {
  const messages = await lintProbe(engine, path, code);
  const fatal = messages.find((message) => message.fatal);
  if (fatal !== undefined) throw new Error(fatal.message);
  return messages.filter(({ message }) => message.includes(browserMessage));
};

const hasBrowserRule = (rule: unknown): boolean =>
  Array.isArray(rule) && (rule[0] === 2 || rule[0] === 'error') && JSON.stringify(rule).includes(browserMessage);

const staticApis = [
  ['URL', 'canParse'], ['URL', 'parse'], ['Object', 'groupBy'], ['Map', 'groupBy'],
  ['Array', 'fromAsync'], ['Promise', 'withResolvers'], ['Promise', 'try'],
  ['Intl', 'Segmenter'], ['Intl', 'DurationFormat'], ['AbortSignal', 'any'],
  ['RegExp', 'escape'], ['Math', 'sumPrecise'], ['Uint8Array', 'fromBase64'], ['Uint8Array', 'fromHex'],
];
const qualifiedAccesses = ['window', 'globalThis', 'self'].flatMap((global) => staticApis.flatMap(([object, property]) => [
  `${global}.${object}.${property}(value);`,
  `${global}['${object}']['${property}'](value);`,
  `const { ${property}: method } = ${global}.${object}; method(value);`,
  `const { '${property}': method } = ${global}['${object}']; method(value);`,
  `const { ${object}: { ${property}: method } } = ${global}; method(value);`,
  `let method; ({ ${property}: method } = ${global}.${object}); method(value);`,
]));
const banned = [
  ...staticApis.map(([object, property]) => `${object}.${property}(value);`),
  "URL['canParse'](value);", 'values.toSorted();', 'values.toReversed();', 'values.toSpliced(0, 1);',
  'bytes.toBase64();', 'headers.getSetCookie();', 'value.toWellFormed();', 'value.isWellFormed();',
  'new globalThis.Intl.Segmenter();', 'new window.Intl.DurationFormat();', "new self['Intl']['Segmenter']();",
];
const browserPaths = [
  'apps/web/src/features/home/studio-navigation.ts',
  'apps/web/src/query-client.ts',
  'core/domain/marketing-signup-form.ts',
  'core/contract/oauth2.ts',
  'core/client/http.ts',
  'adapters/auth/client-adapter.ts',
  'apps/server/src/storefront-cart-client.ts',
  'apps/server/src/storefront-live-stock-client.ts',
];
const serverOnlyExports = [
  { file: 'core/domain/network.ts', name: 'secureApiBaseUrl' },
  { file: 'core/domain/surface-domain.ts', name: 'canonicalTenantDomain' },
  { file: 'adapters/auth/client-adapter.ts', name: 'readTwoFactorChallengeCookie' },
];

const inspectBrowserBundle = async (engine: ESLint, root: string) => {
  const bundle = buildSync({
    absWorkingDir: root,
    entryPoints: ['apps/web/src/main.tsx', 'apps/server/src/storefront-cart-client.ts', 'apps/server/src/storefront-live-stock-client.ts'],
    bundle: true, packages: 'external', platform: 'browser', format: 'esm', metafile: true,
    write: false, outdir: 'out', external: ['*.css'],
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
  });
  const uncovered: string[] = [];
  for (const path of Object.keys(bundle.metafile.inputs)) {
    const config: Linter.Config | undefined = await engine.calculateConfigForFile(join(root, path));
    if (!hasBrowserRule(config?.rules?.['no-restricted-properties']) || !hasBrowserRule(config?.rules?.['no-restricted-syntax'])) uncovered.push(path);
  }
  const code = bundle.outputFiles.map((file) => file.text).join('\n');
  const serverExports = serverOnlyExports.filter(({ name }) => new RegExp(`\\b${name}\\d*\\b`, 'u').test(code));
  return { uncovered, serverExports, code };
};

describe('browser build target', () => {
  it('pins the existing supported browser versions and documents the same versions', async () => {
    const config = await resolveConfig({ configFile: join(appRoot, 'apps/web/vite.config.ts') }, 'build');
    expect(config.build.target).toEqual(['chrome107', 'edge107', 'firefox104', 'safari16']);
    expect(readFileSync(join(appRoot, 'README.md'), 'utf8')).toContain('Chrome 107, Edge 107, Firefox 104 and Safari 16');
  });

  it('covers every local browser import, excludes server-only exports and checks emitted calls with the lint rules', async () => {
    const bundle = await inspectBrowserBundle(eslint, appRoot);
    expect(bundle.uncovered).toEqual([]);
    expect(bundle.serverExports).toEqual([]);
    expect(await browserMessages(eslint, browserPaths[0] ?? '', bundle.code)).toEqual([]);
  });

  it('checks exported inline signup, embed, storefront and direct-checkout scripts with the same API restrictions', async () => {
    for (const script of [STOREFRONT_PRODUCT_SCRIPT, submitPendingScript, focusAlertScript, DIRECT_SALES_LINK_SCRIPT]) {
      expect(typeof script).toBe('string');
      expect(await browserMessages(eslint, browserPaths[0] ?? '', script)).toEqual([]);
    }
  });

  it.each(browserPaths)('rejects unsupported APIs in %s without losing existing syntax bans', async (path) => {
    for (const code of banned) expect((await browserMessages(eslint, path, code)).length, `${path}: ${code}`).toBeGreaterThan(0);
    expect((await lintProbe(eslint, path, 'const value = input as string;')).some(({ message }) => message.includes('Type assertions'))).toBe(true);
  });

  it.each(['apps/web/src/features/home/studio-navigation.ts', 'core/contract/oauth2.ts', 'adapters/auth/client-adapter.ts'])('rejects global-qualified static members, destructuring and constructors in %s', async (path) => {
    for (const code of qualifiedAccesses) expect((await browserMessages(eslint, path, code)).length, `${path}: ${code}`).toBeGreaterThan(0);
  });

  it.each([
    'apps/web/src/features/home/DashboardPanel.test.tsx', 'apps/web/src/test/course-proposal-fixtures.ts',
    'apps/server/src/app.ts', 'core/server/usecases/marketing-signup-forms.ts',
    'core/domain/sign-in-client-rollback-4850db01.fixture.ts',
  ])('does not impose browser restrictions on tests or server-only code: %s', async (path) => {
    expect(await browserMessages(eslint, path, 'URL.canParse(value); values.toSorted(); window.URL.parse(value);')).toEqual([]);
  });

  it('allows established APIs and ordinary builder and schema methods with ambiguous names', async () => {
    const code = 'values.findLast(predicate); values.at(-1); Object.hasOwn(value, key); structuredClone(value); new Intl.DisplayNames(); signal.throwIfAborted(); z.union(schemas); z.intersection(left, right); builder.with(value); builder.union(value); set.intersection(other); set.difference(other); set.symmetricDifference(other); set.isSubsetOf(other); set.isSupersetOf(other); set.isDisjointFrom(other); [...values].sort(compare); new URL(value);';
    expect(await lintProbe(eslint, browserPaths[0] ?? '', code)).toEqual([]);
  });

  it('does not track constructors through aliases or computed property values', async () => {
    expect(await browserMessages(eslint, browserPaths[0] ?? '', "const Constructor = URL; Constructor.parse(value); const name = 'parse'; URL[name](value);")).toEqual([]);
  });

  it.each([
    ['core/domain/network.ts', 'secureApiBaseUrl', 'URL.canParse(value)'],
    ['core/domain/surface-domain.ts', 'canonicalTenantDomain', 'values.toSorted()'],
    ['adapters/auth/client-adapter.ts', 'readTwoFactorChallengeCookie', 'response.headers.getSetCookie()'],
  ])('exempts only the named server export in %s', async (path, name, call) => {
    expect(await lintProbe(eslint, path, `export const ${name} = () => ${call};`)).toEqual([]);
    expect((await browserMessages(eslint, path, `export const browserProbe = () => ${call};`)).length).toBeGreaterThan(0);
    const property = call.includes('canParse') ? 'canParse' : call.includes('toSorted') ? 'toSorted' : 'getSetCookie';
    expect((await browserMessages(eslint, path, `const { ${property} } = value;`)).length).toBeGreaterThan(0);
  });
});

describe('browser graph coverage independent of ESLint configuration loading', () => {
  let fixtureRoot = '';
  let fixtureEslint: ESLint;
  beforeAll(() => {
    mkdirSync(join(appRoot, 'out'), { recursive: true });
    fixtureRoot = mkdtempSync(join(appRoot, 'out/browser-target-'));
    for (const file of ['eslint.config.js', 'eslint-plugin-together', 'package.json']) {
      cpSync(join(appRoot, file), join(fixtureRoot, file), { recursive: true });
    }
    symlinkSync(join(appRoot, 'node_modules'), join(fixtureRoot, 'node_modules'), 'dir');
    for (const directory of ['apps/web/src', 'apps/server/src', 'core/domain']) mkdirSync(join(fixtureRoot, directory), { recursive: true });
    writeFileSync(join(fixtureRoot, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, module: 'ESNext', moduleResolution: 'bundler' }, include: ['apps', 'core'] }));
    for (const file of ['apps/server/src/storefront-cart-client.ts', 'apps/server/src/storefront-live-stock-client.ts', 'apps/web/src/main.tsx']) {
      writeFileSync(join(fixtureRoot, file), 'export {};');
    }
    cpSync(join(appRoot, 'core/domain/network.ts'), join(fixtureRoot, 'core/domain/network.ts'));
    writeFileSync(join(fixtureRoot, 'apps/server/src/lint-probe.ts'), 'export const value = 1;');
    fixtureEslint = new ESLint({ cwd: fixtureRoot, overrideConfigFile: join(fixtureRoot, 'eslint.config.js') });
  });
  beforeEach(() => { writeFileSync(join(fixtureRoot, 'apps/web/src/main.tsx'), 'export {};'); });
  afterAll(() => { if (fixtureRoot !== '') rmSync(fixtureRoot, { recursive: true, force: true }); });

  it.each([
    "import './missing-browser-file.js';",
    'const invalid = ;',
  ])('lints an unrelated server file when web source cannot bundle: %s', (source) => {
    writeFileSync(join(fixtureRoot, 'apps/web/src/main.tsx'), source);
    const result = spawnSync(process.execPath, [join(appRoot, 'node_modules/eslint/bin/eslint.js'), 'apps/server/src/lint-probe.ts'], { cwd: fixtureRoot, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
  });

  it('keeps new shared files covered in an existing ESLint process and discovers their imports separately', async () => {
    await fixtureEslint.calculateConfigForFile('core/domain/network.ts');
    writeFileSync(join(fixtureRoot, 'core/domain/browser-probe.ts'), 'export const browserProbe = (value: string) => window.URL.canParse(value);');
    writeFileSync(join(fixtureRoot, 'apps/web/src/main.tsx'), "import { browserProbe } from '#core/domain/browser-probe.js'; browserProbe('https://example.test');");
    expect((await browserMessages(fixtureEslint, 'core/domain/browser-probe.ts', 'window.URL.canParse(value);')).length).toBeGreaterThan(0);
    const bundle = await inspectBrowserBundle(fixtureEslint, fixtureRoot);
    expect(bundle.uncovered).toEqual([]);
    expect((await browserMessages(fixtureEslint, 'core/domain/browser-probe.ts', bundle.code)).length).toBeGreaterThan(0);
  });

  it('finds an uncovered local import instead of adding it silently to the lint scope', async () => {
    writeFileSync(join(fixtureRoot, 'apps/server/src/browser-helper.ts'), 'export const value = 1;');
    writeFileSync(join(fixtureRoot, 'apps/web/src/main.tsx'), "import { value } from '../../server/src/browser-helper.js'; globalThis.value = value;");
    expect((await inspectBrowserBundle(fixtureEslint, fixtureRoot)).uncovered).toEqual(['apps/server/src/browser-helper.ts']);
  });

  it('fails the separate graph invariant if an excepted server export enters the browser bundle', async () => {
    writeFileSync(join(fixtureRoot, 'apps/web/src/main.tsx'), "import { secureApiBaseUrl } from '#core/domain/network.js'; secureApiBaseUrl('https://example.test');");
    expect((await inspectBrowserBundle(fixtureEslint, fixtureRoot)).serverExports).toEqual([{ file: 'core/domain/network.ts', name: 'secureApiBaseUrl' }]);
  });
});
