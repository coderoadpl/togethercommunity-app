import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { lintLanguage } from '../scripts/language-lint.js';

const scratchRepositories: string[] = [];

const dictionaries = {
  'app/core/domain/page.pl.ts': [
    'export const pagePl = {',
    "  notFoundTitle: 'Vorbel quindra lattix',",
    "  back: 'Brimtal foskerun',",
    "  close: 'Zorvexal',",
    "  integration: 'Stripe Checkout',",
    "  token: 'Token API',",
    "  pickup: 'Paczkomat InPost',",
    "  progress: 'Q zuvo',",
    "  contact: 'zorvex@example.com',",
    "  taxBasis: 'ustawy o podatku',",
    '  nested: { published: (date: string) => `Plindora meskit ${date} drovan \u00f3` },',
    "  steps: { 'first.step': 'Keldor umbrix sontal' },",
    '};',
  ].join('\n'),
  'app/core/domain/page.en.ts': [
    'export const pageEn = {',
    "  notFoundTitle: 'Page not found',",
    "  back: 'All courses',",
    "  integration: 'Stripe Checkout',",
    "  token: 'API token',",
    "  pickup: 'InPost parcel locker',",
    '};',
  ].join('\n'),
};

const lint = (files: Readonly<Record<string, string>>): string[] => {
  const root = mkdtempSync(join(tmpdir(), 'language-lint-'));
  scratchRepositories.push(root);
  for (const [name, content] of Object.entries({ ...dictionaries, ...files })) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  execFileSync('git', ['add', '--all'], { cwd: root });
  return lintLanguage(root).problems;
};

const lintSource = (source: string): string[] => lint({ 'app/probe.ts': source });

const problem = (location: string, phrase: string, key: string): string =>
  `${location}: Polish phrase "${phrase}" outside language allowlist; reference pagePl.${key} in app/core/domain/page.pl.ts`;

afterEach(() => {
  for (const root of scratchRepositories.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('language lint', () => {
  it('reports a Polish diacritic outside the allowlist', () => {
    expect(lint({ 'app/docs/guide.md': 'First line\n\u017c' })).toEqual([
      'app/docs/guide.md:2: Polish diacritic outside language allowlist',
    ]);
  });

  it('runs as a script when the checkout path is a symbolic link', { timeout: 30_000 }, () => {
    const appRoot = join(import.meta.dirname, '..');
    const directory = mkdtempSync(join(tmpdir(), 'language-lint-'));
    scratchRepositories.push(directory);
    symlinkSync(appRoot, join(directory, 'app'));
    const { stdout, stderr } = spawnSync(
      process.execPath,
      ['--import', 'tsx', join(directory, 'app/scripts/language-lint.ts')],
      { cwd: appRoot, encoding: 'utf8' },
    );
    expect(`${stdout}${stderr}`).toMatch(/^language-lint: /);
  });

  it.each(['app/apps/server/src/page.test.ts', 'app/apps/server/src/page.ts'])(
    'reports a dictionary phrase without diacritics in %s with its line and key',
    (file) => {
      expect(lint({ [file]: "const status = 404;\nexpect(html).toContain('<h1>Vorbel quindra lattix</h1>');" }))
        .toEqual([problem(`${file}:2`, 'Vorbel quindra lattix', 'notFoundTitle')]);
    },
  );

  it.each([
    'app/core/domain/other.pl.ts',
    'app/core/domain/page.expected.pl.ts',
    'app/apps/web/src/i18n/pl.ts',
    'app/core/domain/slug.ts',
    'app/adapters/invoicing/ksef-pdf.ts',
    'app/adapters/invoicing/xsd/schema.ts',
    'app/drizzle/0001_page.sql',
    'app/docs/terminology-glossary.md',
    'CLA.md',
  ])('accepts the phrase in the exempt file %s', (file) => {
    expect(lint({ [file]: "export const title = 'Vorbel quindra lattix';" })).toEqual([]);
  });

  it('accepts a phrase inside the exempt legal wording and reports it elsewhere', () => {
    expect(lintSource("const basis = 'ustawy o podatku od towar\u00f3w i us\u0142ug';")).toEqual([]);
    expect(lintSource("const basis = 'ustawy o podatku';")).toEqual([
      problem('app/probe.ts:1', 'ustawy o podatku', 'taxBasis'),
    ]);
  });

  it.each([
    ['identical in both languages', 'Stripe Checkout'],
    ['built only from words the English dictionaries use', 'Token API'],
    ['a product name', 'Paczkomat InPost'],
    ['a single word', 'Zorvexal'],
    ['too short', 'Q zuvo'],
    ['an address', 'zorvex@example.com'],
  ])('accepts a dictionary value that is %s', (_reason, value) => {
    expect(lintSource(`const label = '${value}';`)).toEqual([]);
  });

  it('takes no phrases from expected-result fixtures', () => {
    expect(lint({
      'app/core/domain/page.expected.pl.ts': "export const buyer = { street: 'Harnvex Doltrim 5' };",
      'app/probe.ts': "const street = 'Harnvex Doltrim 5';",
    })).toEqual([]);
  });

  it('reads string literals, template text and JSX text but no comments or identifiers', () => {
    expect(lint({
      'app/probe.tsx': [
        '// Vorbel quindra lattix',
        'const text = `${status}: Vorbel quindra lattix (${path})`;',
        'const view = <p>Vorbel quindra lattix</p>;',
        'const lines = `first',
        'second',
        'Vorbel quindra lattix`;',
        "const escaped = '\\nVorbel quindra lattix';",
      ].join('\n'),
      'app/docs/guide.md': 'Vorbel quindra lattix',
    })).toEqual([2, 3, 6, 7].map((line) =>
      problem(`app/probe.tsx:${String(line)}`, 'Vorbel quindra lattix', 'notFoundTitle')));
  });

  it('compares interpolated values on their static parts and names nested keys', () => {
    expect(lintSource("const line = 'Plindora meskit 24.12.2026';\nconst step = 'Keldor umbrix sontal!';")).toEqual([
      problem('app/probe.ts:1', 'Plindora meskit', 'nested.published'),
      problem('app/probe.ts:2', 'Keldor umbrix sontal', 'steps.first.step'),
    ]);
  });

  it('matches whole words only and a two-word phrase only when it stands alone', () => {
    expect(lintSource("const title = 'Vorbel quindra lattixX';")).toEqual([]);
    expect(lintSource("const title = 'Grelvo Brimtal foskerun nostrik';")).toEqual([]);
    expect(lintSource("const title = 'Acme: Brimtal foskerun (3)';")).toEqual([
      problem('app/probe.ts:1', 'Brimtal foskerun', 'back'),
    ]);
  });

  it('names every dictionary entry that holds the phrase', () => {
    expect(lint({
      'app/apps/web/src/i18n/pl.ts': "export const pl = { missing: 'Vorbel quindra lattix' };",
      'app/probe.ts': "const title = 'Vorbel quindra lattix';",
    })).toEqual([
      'app/probe.ts:1: Polish phrase "Vorbel quindra lattix" outside language allowlist; reference pl.missing in app/apps/web/src/i18n/pl.ts or pagePl.notFoundTitle in app/core/domain/page.pl.ts',
    ]);
  });
});
