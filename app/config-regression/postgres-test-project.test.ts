import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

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
    .filter((path) => path !== 'adapters/db/test-database-url.test.ts')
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
