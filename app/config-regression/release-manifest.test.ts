import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

const repo = join(import.meta.dirname, '..', '..');
const workflowSchema = z.object({ jobs: z.record(z.object({
  steps: z.array(z.object({ name: z.string().optional(), run: z.string().optional() })),
})) });
const workflow = (name: string) => workflowSchema.parse(parse(readFileSync(join(repo, '.github/workflows', name), 'utf8')));
const ci = workflow('ci.yml');
const publish = workflow('release-production.yml').jobs['publish']?.steps.find((step) => step.name === 'Publish and sign by digest')?.run ?? '';

const runBash = (script: string, env: Record<string, string> = {}) => spawnSync('bash', ['--noprofile', '--norc', '-c', script], {
  env: { ...process.env, ...env }, encoding: 'utf8', timeout: 5_000,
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

describe('release manifest image consistency', () => {
  it('reads the journal from the digest-pinned image and checks the baked commit', () => {
    expect(publish).toContain('docker run --rm --network none --entrypoint node "$APP_IMAGE@$app"');
    expect(publish).toContain('process.env.APP_COMMIT_SHA !== process.argv[1]');
    expect(publish).toContain('readFileSync("/app/drizzle/meta/_journal.json", "utf8")');
    expect(publish).toContain("' \"$GITHUB_SHA\" > \"$RUNNER_TEMP/release-image-journal.json\"");
    expect(publish).toContain('"$GITHUB_RUN_NUMBER" "$EDGE_MODE" "$backup"');
    expect(publish.indexOf('release-image-journal.json')).toBeLessThan(publish.indexOf('cosign sign'));
  });

  it.each([
    { tags: ['first', 'second'], expected: 0 },
    { tags: ['first'], expected: 1 },
    { tags: ['first', 'second', 'extra'], expected: 1 },
    { tags: ['first', 'different'], expected: 1 },
    { tags: ['second', 'first'], expected: 1 },
  ])('checks image journal count and ordered tags: $tags', ({ tags, expected }) => {
    const root = mkdtempSync(join(tmpdir(), 'release-image-journal-'));
    try {
      writeFileSync(join(root, 'release-image-journal.json'), JSON.stringify({ entries: [
        { idx: 1, tag: 'second' }, { idx: 0, tag: 'first' },
      ] }));
      writeFileSync(join(root, 'release.json'), JSON.stringify({ migrations: tags.map((tag) => ({ tag, class: 'alone' })) }));
      const start = publish.indexOf('jq -e --slurpfile journal');
      const end = publish.indexOf('kubectl kustomize', start);
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      const result = runBash(`set -euo pipefail\n${publish.slice(start, end)}`, { RUNNER_TEMP: root, release: root });
      expect(result.status, result.stderr).toBe(expected);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('release backup digest inputs', () => {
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
