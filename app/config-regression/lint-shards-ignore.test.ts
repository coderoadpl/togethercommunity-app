import { join } from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

import { LINT_SHARDS, planLintProcesses } from '../scripts/lint-shards.js';

const appRoot = join(import.meta.dirname, '..');

const remainderIgnorePatterns = (): string[] => {
  const remainder = planLintProcesses(LINT_SHARDS, []).at(-1);
  if (remainder === undefined) throw new Error('empty plan');
  return remainder.args.flatMap((arg, index) => (remainder.args[index - 1] === '--ignore-pattern' ? [arg] : []));
};

const ignoredPaths = async (ignorePatterns: string[], paths: readonly string[]): Promise<string[]> => {
  const eslint = new ESLint({ cwd: appRoot, ignorePatterns });
  const ignored: string[] = [];
  for (const path of paths) {
    if (await eslint.isPathIgnored(path)) ignored.push(path);
  }
  return ignored;
};

const directlyUnderShards = LINT_SHARDS.map((shard) => `${shard}/lint-shards-probe.ts`);

const deeperNamesakes = [
  'packages/client-sdk/scripts/build.ts',
  'apps/cli/src/scripts/probe.ts',
  'apps/cli/src/server/probe.ts',
  'core/client/web/probe.ts',
  'packages/client-sdk/apps/web/probe.ts',
  'packages/client-sdk/core/server/probe.ts',
  'core/contract/domain/probe.ts',
  'packages/client-sdk/adapters/probe.ts',
];

const remainderFiles = ['apps/cli/src/change-proposal-output.ts', 'core/client/probe.ts', 'eslint.config.js'];

describe('lint shard ignore patterns as the pinned ESLint reads them', () => {
  it('ignores a file directly under each listed directory in the remainder process', async () => {
    expect(await ignoredPaths(remainderIgnorePatterns(), directlyUnderShards)).toEqual(directlyUnderShards);
  }, 30_000);

  it('keeps deeper directories that share a listed directory name in the remainder process', async () => {
    expect(await ignoredPaths(remainderIgnorePatterns(), deeperNamesakes)).toEqual([]);
  }, 30_000);

  it('keeps the files of the remainder in the remainder process', async () => {
    expect(await ignoredPaths(remainderIgnorePatterns(), remainderFiles)).toEqual([]);
  }, 30_000);

  it('ignores none of the listed-directory files without the generated patterns', async () => {
    expect(await ignoredPaths([], directlyUnderShards)).toEqual([]);
  }, 30_000);
});
