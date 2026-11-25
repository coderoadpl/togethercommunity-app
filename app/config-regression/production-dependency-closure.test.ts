import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

const importerDependencies = z.record(z.string(), z.object({ version: z.string() })).optional();
const snapshotDependencies = z.record(z.string(), z.string()).optional();

const lockfileSchema = z.object({
  lockfileVersion: z.literal('9.0'),
  importers: z.object({
    '.': z.object({
      dependencies: importerDependencies,
      optionalDependencies: importerDependencies,
    }),
  }),
  snapshots: z.record(z.string(), z.object({
    dependencies: snapshotDependencies,
    optionalDependencies: snapshotDependencies,
  }).nullable()),
});

const exactToolingNames = new Set([
  '@tanstack/eslint-plugin-query',
  '@tanstack/react-query-devtools',
  'chromatic',
  'dependency-cruiser',
  'jsdom',
  'knip',
  'msw',
  'pixelmatch',
  'typescript',
  'typescript-eslint',
  'vite',
  'vitest',
]);
const toolingPrefix = /^(?:playwright|storybook|eslint|@(?:vitest|testing-library|playwright|storybook|eslint|typescript-eslint|vitejs)\/)/u;

const snapshotIdOf = (name: string, reference: string): string => {
  const target = reference.replace(/^npm:/u, '');
  return /^(?:@[^/]+\/)?[^@(:/]+@/u.test(target) ? target : `${name}@${target}`;
};

const packageNameOf = (snapshotId: string): string =>
  snapshotId.slice(0, snapshotId.indexOf('@', snapshotId.startsWith('@') ? 1 : 0));

const findProductionTooling = ({ importers: { '.': app }, snapshots }: z.infer<typeof lockfileSchema>): string[] => {
  const pathsBySnapshot = new Map<string, string>();
  const offenders = new Set<string>();

  const enqueue = (name: string, reference: string, parentPath: string, parentName?: string): void => {
    const id = snapshotIdOf(name, reference);
    const resolvedName = packageNameOf(id);
    const step = resolvedName === name ? id : `${name} (${id})`;
    const dependencyPath = `${parentPath} -> ${step}`;

    if (parentName === 'pixelmatch' && resolvedName === 'pngjs') {
      offenders.add(dependencyPath);
    }
    if (!pathsBySnapshot.has(id)) {
      pathsBySnapshot.set(id, dependencyPath);
    }
  };

  for (const group of [app.dependencies, app.optionalDependencies]) {
    for (const [name, { version }] of Object.entries(group ?? {})) {
      enqueue(name, version, 'app (.)');
    }
  }

  for (const [id, dependencyPath] of pathsBySnapshot) {
    const name = packageNameOf(id);
    if (exactToolingNames.has(name) || toolingPrefix.test(name)) {
      offenders.add(dependencyPath);
    }

    const snapshot = snapshots[id];
    if (snapshot === undefined) {
      throw new Error(`Missing lockfile snapshot: ${dependencyPath}`);
    }
    for (const group of [snapshot?.dependencies, snapshot?.optionalDependencies]) {
      for (const [dependency, reference] of Object.entries(group ?? {})) {
        enqueue(dependency, reference, dependencyPath, name);
      }
    }
  }

  return [...offenders];
};

it('keeps test and build tooling out of the production dependency closure', () => {
  const path = join(import.meta.dirname, '..', 'pnpm-lock.yaml');
  const lockfile = lockfileSchema.parse(parse(readFileSync(path, 'utf8')));
  const offenders = findProductionTooling(lockfile);

  expect(offenders.length, `Production dependency closure contains test or build tooling:\n${offenders.join('\n')}`).toBe(0);
});

it('reports pixelmatch and its PNG dependency without rejecting shared PNG libraries', () => {
  const runtimeDependencies = { qrcode: { version: '1.5.4' } };
  const lockfile = {
    lockfileVersion: '9.0',
    importers: { '.': { dependencies: runtimeDependencies } },
    snapshots: {
      'qrcode@1.5.4': { dependencies: { pngjs: '7.0.0' } },
      'pixelmatch@7.2.0': { dependencies: { pngjs: '7.0.0' } },
      'pngjs@7.0.0': {},
    },
  } as const;

  expect(findProductionTooling(lockfile)).toEqual([]);
  expect(findProductionTooling({
    ...lockfile,
    importers: { '.': { dependencies: { ...runtimeDependencies, pixelmatch: { version: '7.2.0' } } } },
  })).toEqual([
    'app (.) -> pixelmatch@7.2.0',
    'app (.) -> pixelmatch@7.2.0 -> pngjs@7.0.0',
  ]);
});
