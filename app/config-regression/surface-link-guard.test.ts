import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const appRoot = join(import.meta.dirname, '..');
const LEGACY_ORIGIN_HELPERS = /\b(resolveTenantOrigin|createTenantOriginResolver|authLinkBaseUrl)\b/;
const SURFACE_MODULE = new Set(['core/server/surface-origin.ts', 'core/server/surface-links.ts', 'config-regression/surface-link-guard.test.ts']);

const sourceFiles = (): string[] => execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '--', '*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.mjs', '*.cjs'],
  { cwd: appRoot, encoding: 'utf8' },
).split('\n').filter((path) => path !== '');

describe('server-built links', () => {
  it('build origins only through the surface module', () => {
    const callers = sourceFiles()
      .filter((path) => !SURFACE_MODULE.has(path))
      .filter((path) => {
        try {
          return LEGACY_ORIGIN_HELPERS.test(readFileSync(join(appRoot, path), 'utf8'));
        } catch {
          return false;
        }
      });
    expect(callers).toEqual([]);
  });
});
