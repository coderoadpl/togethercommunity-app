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

const guardedToolingFamilies = {
  browserAutomation: /^(?:playwright(?:-|$)|@playwright\/)/u,
  componentWorkshop: /^(?:storybook(?:-|$)|@storybook\/|chromatic$)/u,
  buildAndMigrations: /^(?:vite$|@vitejs\/|typescript$|drizzle-kit$)/u,
  sourceAnalysis: /^(?:eslint(?:-|$)|@eslint\/|typescript-eslint$|@typescript-eslint\/|@tanstack\/eslint-plugin-query$|dependency-cruiser$|knip$)/u,
  testAndDebug: /^(?:vitest$|@vitest\/|@testing-library\/|@tanstack\/react-query-devtools$|jsdom$|msw$|pixelmatch$)/u,
};

const isGuarded = (name: string): boolean => Object.values(guardedToolingFamilies).some((family) => family.test(name));

const snapshotIdOf = (name: string, reference: string): string => {
  const target = reference.replace(/^npm:/u, '');
  return /^(?:@[^/]+\/)?[^@(:/]+@/u.test(target) ? target : `${name}@${target}`;
};

const packageNameOf = (snapshotId: string): string =>
  snapshotId.slice(0, snapshotId.indexOf('@', snapshotId.startsWith('@') ? 1 : 0));

const findProductionTooling = ({ importers: { '.': app }, snapshots }: z.infer<typeof lockfileSchema>): string[] => {
  const queue = new Map<string, string>();
  const offenders = new Set<string>();
  const betterAuth = app.dependencies?.['better-auth'] ?? app.optionalDependencies?.['better-auth'];
  const betterAuthSnapshot = betterAuth === undefined ? undefined : snapshotIdOf('better-auth', betterAuth.version);

  const enqueue = (name: string, reference: string, parentPath: string, optionalPeerOfBetterAuth = false): void => {
    const id = snapshotIdOf(name, reference);
    const resolvedName = packageNameOf(id);
    const step = resolvedName === name ? id : `${name} (${id})`;
    const path = `${parentPath} -> ${step}`;
    if (isGuarded(resolvedName) && !(optionalPeerOfBetterAuth && resolvedName === 'drizzle-kit')) offenders.add(path);
    if (!queue.has(id)) queue.set(id, path);
  };

  for (const group of [app.dependencies, app.optionalDependencies]) {
    for (const [name, { version }] of Object.entries(group ?? {})) enqueue(name, version, 'app (.)');
  }

  for (const [id, path] of queue) {
    const snapshot = snapshots[id];
    if (snapshot === undefined) throw new Error(`Missing lockfile snapshot: ${path}`);
    for (const [name, reference] of Object.entries(snapshot?.dependencies ?? {})) enqueue(name, reference, path);
    for (const [name, reference] of Object.entries(snapshot?.optionalDependencies ?? {})) {
      const optionalPeerOfBetterAuth = id === betterAuthSnapshot && packageNameOf(id) === 'better-auth' && name === 'drizzle-kit';
      enqueue(name, reference, path, optionalPeerOfBetterAuth);
    }
  }

  return [...offenders];
};

it('keeps guarded development tools out of the production graph except for the declared optional peer', () => {
  const path = join(import.meta.dirname, '..', 'pnpm-lock.yaml');
  const lockfile = lockfileSchema.parse(parse(readFileSync(path, 'utf8')));
  const offenders = findProductionTooling(lockfile);

  expect(offenders.length, `Production dependency closure contains guarded development tooling:\n${offenders.join('\n')}`).toBe(0);
});

it('reports pixelmatch without rejecting shared PNG libraries', () => {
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
  })).toEqual(['app (.) -> pixelmatch@7.2.0']);
});

it('allows the app\'s Better Auth snapshot\'s optional peer but rejects an additional path to the same Drizzle Kit snapshot', () => {
  const dependencies = { 'better-auth': { version: '1.0.0' } };
  const lockfile = {
    lockfileVersion: '9.0',
    importers: { '.': { dependencies } },
    snapshots: {
      'better-auth@1.0.0': { optionalDependencies: { 'drizzle-kit': '0.31.10' } },
      'fixture-runtime@1.0.0': { dependencies: { 'drizzle-kit': '0.31.10' } },
      'drizzle-kit@0.31.10': {},
    },
  } as const;

  expect(findProductionTooling(lockfile)).toEqual([]);
  expect(findProductionTooling({
    ...lockfile,
    importers: { '.': { dependencies: { ...dependencies, 'fixture-runtime': { version: '1.0.0' } } } },
  })).toEqual(['app (.) -> fixture-runtime@1.0.0 -> drizzle-kit@0.31.10']);
});
