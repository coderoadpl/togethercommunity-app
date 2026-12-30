import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

import { migrationManifest } from '../../deploy/build-release.mjs';

const repo = join(import.meta.dirname, '..', '..');
const workflowSchema = z.object({ jobs: z.record(z.object({
  steps: z.array(z.object({ name: z.string().optional(), run: z.string().optional() })),
})) });
const workflow = (name: string) => workflowSchema.parse(parse(readFileSync(join(repo, '.github/workflows', name), 'utf8')));
const ci = workflow('ci.yml');
const publish = workflow('release-production.yml').jobs['publish']?.steps.find((step) => step.name === 'Publish and sign by digest')?.run ?? '';

const runBash = (script: string, env: Record<string, string> = {}) => spawnSync('bash', ['--noprofile', '--norc', '-c', script], {
  cwd: repo, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 20_000,
});

const postgresCheck = (job: string) => ci.jobs[job]?.steps.find((step) => step.name === 'Verify PostgreSQL 17')?.run ?? '';

describe('migration CI PostgreSQL version checks', () => {
  it('uses the database container tools for dump and restore tests', () => {
    const config = z.object({ jobs: z.object({ check: z.object({
      env: z.record(z.string()),
      steps: z.array(z.object({ uses: z.string().optional(), with: z.record(z.unknown()).optional() })),
    }) }) }).parse(parse(readFileSync(join(repo, '.github/workflows/ci.yml'), 'utf8')));
    const database = config.jobs.check.steps.find((step) => step.with?.['name'] === 'postgres');
    expect(database?.uses).toBe('./.github/actions/service-container');
    expect(config.jobs.check.env['MIGRATION_TEST_PG_CONTAINER']).toBe(database?.with?.['name']);
    expect(config.jobs.check.env['MIGRATION_TEST_PG_CONTAINER']).toBe('postgres');
  });

  it.each(['check', 'smoke', 'e2e'])('queries the running server before migrations in %s', (job) => {
    const steps = ci.jobs[job]?.steps ?? [];
    const versionIndex = steps.findIndex((step) => step.name === 'Verify PostgreSQL 17');
    const serviceIndex = steps.findIndex((step) => step.name === 'Start service container: postgres');
    expect(versionIndex).toBeGreaterThan(serviceIndex);
    expect(versionIndex).toBeLessThan(steps.findIndex((step) => step.run === 'pnpm install --frozen-lockfile'));
    expect(postgresCheck(job)).toContain("docker exec postgres psql --username together --dbname together --no-psqlrc --tuples-only --no-align --command 'SHOW server_version_num'");
    expect(postgresCheck(job)).toContain('server_version_num < 170000 || server_version_num > 179999');
  });

  it.each(['check', 'smoke', 'e2e'])('accepts only PostgreSQL 17 and fails on query errors in %s', (job) => {
    const script = postgresCheck(job);
    for (const version of ['170000', '170001', '179999']) {
      const result = runBash(`docker() { printf '%s' "$TEST_SERVER_VERSION"; }\n${script}`, { TEST_SERVER_VERSION: version });
      expect(result.status, result.stderr).toBe(0);
    }
    for (const version of ['169999', '180000', '160013', '', '17.1', 'garbage', '0170000']) {
      const result = runBash(`docker() { printf '%s' "$TEST_SERVER_VERSION"; }\n${script}`, { TEST_SERVER_VERSION: version });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('Expected PostgreSQL 17');
    }
    expect(runBash(`docker() { return 7; }\n${script}`).status).toBe(7);
  });
});

describe('temporary local E2E PostgreSQL images', () => {
  it.each(['poc-e2e.ts', 'subs-e2e.ts', 'marketing-e2e.ts'])('uses PostgreSQL 17 in %s without changing persistent Compose volumes', (file) => {
    const source = readFileSync(join(repo, 'app/scripts', file), 'utf8');
    const images = source.match(/public\.ecr\.aws\/docker\/library\/postgres:[^'"\s]+/gu) ?? [];
    expect(images).toHaveLength(2);
    expect([...new Set(images)]).toEqual(['public.ecr.aws/docker/library/postgres:17']);
    expect(source).toContain("if (!managesPostgres) return;");
  });
});

describe('release migration journal validation', () => {
  it.each([
    { name: 'empty journal', entries: [] },
    { name: 'duplicate tags', entries: [{ idx: 0, tag: 'same' }, { idx: 1, tag: 'same' }] },
    { name: 'duplicate idx', entries: [{ idx: 0, tag: 'first' }, { idx: 0, tag: 'second' }] },
    { name: 'gap in idx', entries: [{ idx: 0, tag: 'first' }, { idx: 2, tag: 'second' }] },
    { name: 'reordered entries', entries: [{ idx: 1, tag: 'second' }, { idx: 0, tag: 'first' }] },
    { name: 'negative idx', entries: [{ idx: -1, tag: 'first' }] },
    { name: 'fractional idx', entries: [{ idx: 0.5, tag: 'first' }] },
    { name: 'empty tag', entries: [{ idx: 0, tag: '' }] },
  ])('refuses $name', ({ entries }) => {
    expect(() => migrationManifest({ entries }, {})).toThrow(/Migration journal/u);
  });
});

const imageCommit = 'c'.repeat(40);
const imageDigest = `sha256:${'a'.repeat(64)}`;
const imageEntries = [{ idx: 0, tag: 'first' }, { idx: 1, tag: 'second' }];
const imageDeclarations = { 'first.sql': { class: 'alone' }, 'second.sql': { class: 'window' } };
const imageMigrations = [{ tag: 'first', class: 'alone' }, { tag: 'second', class: 'window' }];

interface ImageFixture {
  commit?: string;
  entries?: typeof imageEntries;
  declarations?: Record<string, { class: string }>;
  migrations?: typeof imageMigrations;
}

const runImageVerification = (fixture: ImageFixture = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'release-image-migrations-'));
  try {
    const drizzle = join(root, 'drizzle');
    mkdirSync(join(drizzle, 'meta'), { recursive: true });
    const journal = { entries: fixture.entries ?? imageEntries };
    const declarations = fixture.declarations ?? imageDeclarations;
    writeFileSync(join(drizzle, 'meta/_journal.json'), JSON.stringify(journal));
    writeFileSync(join(drizzle, 'release-classes.json'), JSON.stringify(declarations));
    writeFileSync(join(root, 'release.json'), JSON.stringify({ migrations: fixture.migrations ?? imageMigrations }));
    const loader = join(root, 'image-fs.mjs');
    writeFileSync(loader, `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const read = fs.readFileSync;
      fs.readFileSync = (path, ...args) => read(
        typeof path === 'string' && path.startsWith('/app/drizzle/')
          ? process.env.IMAGE_ROOT + path.slice('/app'.length) : path, ...args);
      syncBuiltinESMExports();
    `);
    const start = publish.indexOf('docker run --rm');
    const end = publish.indexOf('kubectl kustomize', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const stub = `docker() {
      printf '%s\\0' "$@" > "$RUNNER_TEMP/docker-args";
      while [[ $# -gt 0 && "$1" != --input-type=module ]]; do shift; done
      APP_COMMIT_SHA="$IMAGE_COMMIT" node --import "$IMAGE_FS_LOADER" "$@"
    }`;
    const result = runBash(`set -euo pipefail\n${stub}\n${publish.slice(start, end)}`, {
      RUNNER_TEMP: root, release: root, app: imageDigest,
      APP_IMAGE: 'registry.example/app', GITHUB_SHA: imageCommit,
      IMAGE_COMMIT: fixture.commit ?? imageCommit, IMAGE_FS_LOADER: loader, IMAGE_ROOT: root,
    });
    const args = readFileSync(join(root, 'docker-args'), 'utf8').split('\0').slice(0, -1);
    expect(args.slice(0, 12)).toEqual([
      'run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--entrypoint', 'node', `registry.example/app@${imageDigest}`,
    ]);
    const metadata = join(root, 'release-image-migrations.json');
    return { status: result.status, stderr: result.stderr, metadata: readFileSync(metadata, 'utf8'), journal, declarations };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

describe('release manifest image consistency', () => {
  it('executes the image inspection and verifies both journal and classes', () => {
    const result = runImageVerification();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.metadata)).toEqual({ journal: result.journal, declarations: result.declarations });
    expect(publish).toContain('"$GITHUB_RUN_NUMBER" "$EDGE_MODE" "$backup"');
    expect(publish.indexOf('release-image-migrations.json')).toBeLessThan(publish.indexOf('cosign sign'));
  });

  it('rejects a different baked image commit', () => {
    const result = runImageVerification({ commit: 'd'.repeat(40) });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Image commit differs from release commit');
  });

  it.each([
    { name: 'missing migration', migrations: imageMigrations.slice(0, 1) },
    { name: 'extra migration', migrations: [...imageMigrations, { tag: 'extra', class: 'alone' }] },
    { name: 'different tag', migrations: [{ tag: 'other', class: 'alone' }, imageMigrations[1] ?? { tag: '', class: '' }] },
    { name: 'different manifest order', migrations: [...imageMigrations].reverse() },
    { name: 'different class', declarations: { ...imageDeclarations, 'first.sql': { class: 'additive-safe' } } },
    { name: 'reordered image journal', entries: [...imageEntries].reverse() },
    { name: 'duplicate image tag', entries: [{ idx: 0, tag: 'first' }, { idx: 1, tag: 'first' }] },
    { name: 'empty image journal', entries: [] },
  ])('rejects $name', (fixture) => {
    const result = runImageVerification(fixture);
    expect(result.status, result.stderr).toBe(1);
  });

  it.each([{}, { 'first.sql': { class: 'unrecognized' } }])('normalizes missing or invalid classes from the image', (declarations) => {
    const result = runImageVerification({
      declarations,
      migrations: imageEntries.map(({ tag }) => ({ tag, class: 'unknown-needs-review' })),
    });
    expect(result.status, result.stderr).toBe(0);
  });
});

describe('release backup digest inputs', () => {
  it('can be imported when the process argument is not an existing path', () => {
    const root = mkdtempSync(join(tmpdir(), 'release-import-'));
    try {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { migrationManifest } from ${JSON.stringify(join(repo, 'deploy/build-release.mjs'))};
        if (typeof migrationManifest !== 'function') throw new Error('Missing migrationManifest export');
      `, join(root, 'missing-entrypoint')], { cwd: root, encoding: 'utf8', timeout: 10_000 });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe('');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('builds a release when invoked through a symlink', () => {
    const root = mkdtempSync(join(tmpdir(), 'release-symlink-'));
    try {
      const entry = join(root, 'build-release.mjs');
      const output = join(root, 'release');
      symlinkSync(join(repo, 'deploy/build-release.mjs'), entry);
      const result = spawnSync(process.execPath, [entry, output, imageDigest, `sha256:${'b'.repeat(64)}`, imageCommit, '7', 'default', `sha256:${'d'.repeat(64)}`], {
        encoding: 'utf8', timeout: 10_000,
      });
      expect(result.status, result.stderr).toBe(0);
      const release = z.object({ migrations: z.array(z.object({ tag: z.string() })) }).parse(JSON.parse(readFileSync(join(output, 'release.json'), 'utf8')));
      const journal = z.object({ entries: z.array(z.unknown()) }).parse(JSON.parse(readFileSync(join(repo, 'app/drizzle/meta/_journal.json'), 'utf8')));
      expect(release.migrations).toHaveLength(journal.entries.length);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([undefined, '', 'sha256:abc', `sha256:${'g'.repeat(64)}`, `sha256:${'a'.repeat(63)}`, `sha256:${'a'.repeat(65)}`, `sha256:${'0'.repeat(64)}`, `sha512:${'a'.repeat(64)}`])('rejects a missing or invalid backup digest: %s', (backup) => {
    const root = mkdtempSync(join(tmpdir(), 'release-backup-digest-'));
    try {
      const output = join(root, 'release');
      const args = [join(repo, 'deploy/build-release.mjs'), output, `sha256:${'a'.repeat(64)}`, `sha256:${'b'.repeat(64)}`, 'c'.repeat(40), '7', 'default'];
      if (backup !== undefined) args.push(backup);
      const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 5_000 });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toMatch(/Invalid release inputs|Usage:/u);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
