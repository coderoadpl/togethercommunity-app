import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ESLint, Linter } from 'eslint';
import { buildSync } from 'esbuild';
import { resolveConfig } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { STOREFRONT_PRODUCT_SCRIPT } from '../apps/server/src/storefront-product-script.js';

const appRoot = join(import.meta.dirname, '..');
const eslint = new ESLint({ cwd: appRoot });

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

const banned = [
  'URL.canParse(value)', 'URL.parse(value)', "URL['canParse'](value)",
  'values.toSorted()', 'values.toReversed()', 'values.toSpliced(0, 1)', 'values.with(0, value)',
  'Object.groupBy(values, key)', 'Map.groupBy(values, key)', 'Promise.withResolvers()',
  'Promise.try(work)', 'Array.fromAsync(values)', 'set.union(other)', 'set.intersection(other)',
  'set.difference(other)', 'set.symmetricDifference(other)', 'set.isSubsetOf(other)',
  'set.isSupersetOf(other)', 'set.isDisjointFrom(other)', 'new Intl.Segmenter()',
  'new Intl.DurationFormat()', 'AbortSignal.any(signals)', 'RegExp.escape(value)',
  'Math.sumPrecise(values)', 'Uint8Array.fromBase64(value)', 'bytes.toBase64()', 'headers.getSetCookie()',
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

describe('browser build target', () => {
  it('pins the existing supported browser versions and documents the same versions', async () => {
    const config = await resolveConfig({ configFile: join(appRoot, 'apps/web/vite.config.ts') }, 'build');
    expect(config.build.target).toEqual(['chrome107', 'edge107', 'firefox104', 'safari16']);
    expect(readFileSync(join(appRoot, 'README.md'), 'utf8')).toContain('Chrome 107, Edge 107, Firefox 104 and Safari 16');
  });

  it('keeps unsupported calls out of the local browser bundles, including standalone clients', () => {
    const bundle = buildSync({
      absWorkingDir: appRoot,
      entryPoints: ['apps/web/src/main.tsx', 'apps/server/src/storefront-cart-client.ts', 'apps/server/src/storefront-live-stock-client.ts'],
      bundle: true, packages: 'external', platform: 'browser', format: 'esm',
      write: false, outdir: 'out', external: ['*.css'],
      define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    });
    for (const file of bundle.outputFiles) {
      expect(file.text).not.toMatch(/\bURL\.(?:canParse|parse)\b|\.(?:toSorted|toReversed|toSpliced|withResolvers|fromAsync|groupBy|getSetCookie)\s*\(/u);
    }
  });

  it('checks inline signup, embed, storefront and direct-checkout scripts with the same API restrictions', async () => {
    const marketing = readFileSync(join(appRoot, 'apps/server/src/public-marketing-pages.ts'), 'utf8');
    const salesLink = readFileSync(join(appRoot, 'apps/server/src/direct-sales-link-page.ts'), 'utf8');
    const scripts = [STOREFRONT_PRODUCT_SCRIPT];
    for (const name of ['submitPendingScript', 'focusAlertScript']) {
      const literal = new RegExp(`const ${name} = ("(?:[^"\\\\]|\\\\.)*");`, 'u').exec(marketing)?.[1];
      if (literal === undefined) throw new Error(`Missing ${name}`);
      const script: unknown = JSON.parse(literal);
      if (typeof script !== 'string') throw new Error(`Invalid ${name}`);
      scripts.push(script);
    }
    const checkout = /<script[^>]*>([\s\S]*?)<\/script>/u.exec(salesLink)?.[1];
    if (checkout === undefined) throw new Error('Missing direct-checkout script');
    scripts.push(checkout);
    for (const script of scripts) expect(await lintProbe(eslint, browserPaths[0] ?? '', script)).toEqual([]);
  });

  it.each(browserPaths)('rejects unsupported APIs in %s without losing existing syntax bans', async (path) => {
    for (const code of banned) {
      const messages = await lintProbe(eslint, path, `${code};`);
      expect(messages.some(({ message }) => message.includes('This API is unavailable')), `${path}: ${code}`).toBe(true);
    }
    expect((await lintProbe(eslint, path, 'const value = input as string;')).some(({ message }) => message.includes('Type assertions'))).toBe(true);
  });

  it.each([
    'apps/web/src/features/home/DashboardPanel.test.tsx',
    'apps/web/src/test/course-proposal-fixtures.ts',
    'apps/server/src/app.ts',
    'core/server/usecases/marketing-signup-forms.ts',
    'core/domain/sign-in-client-rollback-4850db01.fixture.ts',
  ])('does not impose browser restrictions on tests or server-only code: %s', async (path) => {
    expect((await lintProbe(eslint, path, 'URL.canParse(value); values.toSorted();')).filter(({ message }) => message.includes('This API is unavailable'))).toEqual([]);
  });

  it('allows established APIs and existing schema unions', async () => {
    const code = 'values.findLast(predicate); values.findLastIndex(predicate); values.at(-1); Object.hasOwn(value, key); structuredClone(value); new Intl.DisplayNames(); signal.throwIfAborted(); z.union(schemas); [...values].sort(compare); new URL(value);';
    expect(await lintProbe(eslint, browserPaths[0] ?? '', code)).toEqual([]);
  });

  it.each([
    ['core/domain/network.ts', 'secureApiBaseUrl', 'URL.canParse(value)'],
    ['core/domain/surface-domain.ts', 'canonicalTenantDomain', 'values.toSorted()'],
    ['adapters/auth/client-adapter.ts', 'readTwoFactorChallengeCookie', 'response.headers.getSetCookie()'],
  ])('exempts only the tree-shaken server export in %s', async (path, name, call) => {
    expect(await lintProbe(eslint, path, `export const ${name} = () => ${call};`)).toEqual([]);
    expect((await lintProbe(eslint, path, `export const browserProbe = () => ${call};`)).some(({ message }) => message.includes('This API is unavailable'))).toBe(true);
    const property = call.includes('canParse') ? 'canParse' : call.includes('toSorted') ? 'toSorted' : 'getSetCookie';
    expect((await lintProbe(eslint, path, `const { ${property} } = value;`)).some(({ message }) => message.includes('This API is unavailable'))).toBe(true);
  });
});

describe('browser runtime import discovery', () => {
  let fixtureRoot = '';
  beforeAll(() => {
    mkdirSync(join(appRoot, 'out'), { recursive: true });
    fixtureRoot = mkdtempSync(join(appRoot, 'out/browser-target-'));
    cpSync(join(appRoot, 'eslint.config.js'), join(fixtureRoot, 'eslint.config.js'));
    cpSync(join(appRoot, 'eslint-plugin-together'), join(fixtureRoot, 'eslint-plugin-together'), { recursive: true });
    cpSync(join(appRoot, 'package.json'), join(fixtureRoot, 'package.json'));
    symlinkSync(join(appRoot, 'node_modules'), join(fixtureRoot, 'node_modules'), 'dir');
    for (const directory of ['apps/web/src', 'apps/server/src', 'core/domain']) mkdirSync(join(fixtureRoot, directory), { recursive: true });
    writeFileSync(join(fixtureRoot, 'apps/server/src/storefront-cart-client.ts'), 'export {};');
    writeFileSync(join(fixtureRoot, 'apps/server/src/storefront-live-stock-client.ts'), 'export {};');
    cpSync(join(appRoot, 'core/domain/network.ts'), join(fixtureRoot, 'core/domain/network.ts'));
    writeFileSync(join(fixtureRoot, 'core/domain/browser-probe.ts'), 'export const browserProbe = (value: string) => URL.canParse(value);');
    writeFileSync(join(fixtureRoot, 'apps/web/src/main.tsx'), "import { browserProbe } from '#core/domain/browser-probe.js'; import { secureApiBaseUrl } from '#core/domain/network.js'; browserProbe('https://example.test'); secureApiBaseUrl('https://example.test');");
  });
  afterAll(() => { if (fixtureRoot !== '') rmSync(fixtureRoot, { recursive: true, force: true }); });

  it('discovers a new shared import and revokes an exemption when a server export enters the browser', async () => {
    const fixtureEslint = new ESLint({ cwd: fixtureRoot, overrideConfigFile: join(fixtureRoot, 'eslint.config.js') });
    for (const path of ['core/domain/browser-probe.ts', 'core/domain/network.ts']) {
      const messages = await lintProbe(fixtureEslint, path, readFileSync(join(fixtureRoot, path), 'utf8'));
      expect(messages.some(({ message }) => message.includes('This API is unavailable')), `${path}: ${JSON.stringify(messages)}`).toBe(true);
    }
  });
});
