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

const exactToolingNames = new Set(['vitest', 'vite', 'jsdom', 'msw', 'typescript', 'typescript-eslint']);
const toolingPrefix = /^(?:playwright|storybook|eslint|@(?:vitest|testing-library|playwright|storybook|eslint|typescript-eslint|vitejs)\/)/u;

const snapshotIdOf = (name: string, reference: string): string => {
  const target = reference.replace(/^npm:/u, '');
  return /^(?:@[^/]+\/)?[^@(:/]+@/u.test(target) ? target : `${name}@${target}`;
};

const packageNameOf = (snapshotId: string): string =>
  snapshotId.slice(0, snapshotId.indexOf('@', snapshotId.startsWith('@') ? 1 : 0));

it('keeps test and build tooling out of the production dependency closure', () => {
  const path = join(import.meta.dirname, '..', 'pnpm-lock.yaml');
  const { importers: { '.': app }, snapshots } = lockfileSchema.parse(parse(readFileSync(path, 'utf8')));
  const pathsBySnapshot = new Map<string, string>();
  const offenders: string[] = [];

  const enqueue = (name: string, reference: string, parentPath: string): void => {
    const id = snapshotIdOf(name, reference);
    if (!pathsBySnapshot.has(id)) {
      const step = packageNameOf(id) === name ? id : `${name} (${id})`;
      pathsBySnapshot.set(id, `${parentPath} -> ${step}`);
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
      offenders.push(dependencyPath);
    }

    const snapshot = snapshots[id];
    if (snapshot === undefined) {
      throw new Error(`Missing lockfile snapshot: ${dependencyPath}`);
    }
    for (const group of [snapshot?.dependencies, snapshot?.optionalDependencies]) {
      for (const [dependency, reference] of Object.entries(group ?? {})) {
        enqueue(dependency, reference, dependencyPath);
      }
    }
  }

  expect(offenders.length, `Production dependency closure contains test or build tooling:\n${offenders.join('\n')}`).toBe(0);
});
