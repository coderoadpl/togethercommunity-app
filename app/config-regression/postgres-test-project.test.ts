import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import pkg from '../package.json' with { type: 'json' };
import postgresTestFiles from '../postgres-test-files.json' with { type: 'json' };

const appRoot = join(import.meta.dirname, '..');
const sourceFiles = (directory: string): string[] => readdirSync(join(appRoot, directory), { withFileTypes: true })
  .filter((entry) => !['node_modules', 'dist', 'storybook-static'].includes(entry.name))
  .flatMap((entry) => {
    const path = `${directory}/${entry.name}`;
    return entry.isDirectory() ? sourceFiles(path) : /\.tsx?$/.test(path) ? [path] : [];
  });

const databaseTests = (): string[] => {
  const sources = new Map(['adapters', 'apps', 'scripts'].flatMap(sourceFiles)
    .filter((path) => /\.test\.tsx?$|test-fixture\.ts$/.test(path))
    .map((path) => [path, readFileSync(join(appRoot, path), 'utf8')]));
  const databaseSources = new Set([...sources].filter(([, source]) =>
    /process\.env\[['"]DATABASE_URL['"]\]|\bcreateTestDatabase\(/.test(source)).map(([path]) => path));
  let previousSize = -1;
  while (previousSize !== databaseSources.size) {
    previousSize = databaseSources.size;
    const fixtureNames = [...databaseSources].filter((path) => path.endsWith('test-fixture.ts'))
      .map((path) => path.split('/').at(-1)?.replace(/\.ts$/, '.js'));
    for (const [path, source] of sources) {
      if (fixtureNames.some((name) => name !== undefined && source.includes(name))) databaseSources.add(path);
    }
  }
  return [...databaseSources].filter((path) => /\.test\.tsx?$/.test(path)).sort();
};

const vitestCommands = (script: string): string[][] => script.split(' && ')
  .filter((command) => command.startsWith('vitest run'))
  .map((command) => command.split(/\s+/).slice(2));

const fileSelections = new Map<string, string[]>();
const listTestFiles = (args: string[]): string[] => {
  const key = JSON.stringify(args);
  const cached = fileSelections.get(key);
  if (cached !== undefined) return cached;
  const files = execFileSync(process.execPath,
    [join(appRoot, 'node_modules/vitest/vitest.mjs'), 'list', '--filesOnly', ...args],
    { cwd: appRoot, encoding: 'utf8', timeout: 60_000, maxBuffer: 10 * 1024 * 1024 })
    .trim().split('\n').filter(Boolean).map((line) => line.replace(/^\[[^\]]+\] /, '')).sort();
  fileSelections.set(key, files);
  return files;
};

const duplicateFiles = (files: string[]): string[] => files.filter((file, index) => files.indexOf(file) !== index);

const testCommands = vitestCommands(pkg.scripts.test);
const parallelArguments = testCommands.find((args) => args.includes('--exclude')) ?? [];

describe('package test command selections', () => {
  it('runs every file exactly once across the real serial and parallel commands', { timeout: 120_000 }, () => {
    const selected = testCommands.flatMap(listTestFiles).sort();
    expect(duplicateFiles(selected)).toEqual([]);
    expect(selected).toEqual(listTestFiles([]));
  });

  it.each(['coverage', 'coverage:baseline'] as const)('preserves file selection and CLI exclusions for %s', { timeout: 120_000 }, (script) => {
    const commands = vitestCommands(pkg.scripts[script]);
    const selected = commands.flatMap(listTestFiles).sort();
    expect(duplicateFiles(selected)).toEqual([]);
    expect(selected).toEqual(listTestFiles([]));
    const serialFiles = testCommands.filter((args) => !args.includes('--exclude')).flatMap(listTestFiles);
    expect(commands.flatMap((args) => listTestFiles([...args, ...parallelArguments])).sort())
      .toEqual(listTestFiles([]).filter((file) => !serialFiles.includes(file)));
  });
});

describe('PostgreSQL test project inventory', () => {
  it('covers database URL readers, database factories, and shared fixture consumers exactly once', () => {
    expect(postgresTestFiles).toEqual(databaseTests());
    expect(new Set(postgresTestFiles).size).toBe(postgresTestFiles.length);
  });

  it('keeps core, web, and the MongoDB CI command out of PostgreSQL setup', () => {
    expect(postgresTestFiles.some((path) => path.startsWith('core/') || path.startsWith('apps/web/'))).toBe(false);
    expect(postgresTestFiles).not.toContain('adapters/telemetry/mongodb/store.test.ts');
  });
});
