import type * as ChildProcess from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

import { loadManifest } from '../scripts/dispatch-ci.js';
import {
  deriveCheckProducersFromWorkflowSources,
  readWorkflowSources,
  ungatedCheckViolations,
} from '../scripts/rulesets-required-checks.js';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof ChildProcess>(),
  spawnSync: spawn,
}));

const stepSchema = z.object({
  name: z.string().optional(),
  id: z.string().optional(),
  if: z.union([z.string(), z.boolean()]).optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  env: z.record(z.string()).optional(),
  with: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
  'continue-on-error': z.boolean().optional(),
  'timeout-minutes': z.number().optional(),
});

const jobSchema = z.object({
  name: z.string().optional(),
  if: z.union([z.string(), z.boolean()]).optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  'continue-on-error': z.boolean().optional(),
  'timeout-minutes': z.number().optional(),
  permissions: z.record(z.string()).optional(),
  outputs: z.record(z.string()).optional(),
  strategy: z.object({
    'fail-fast': z.boolean().optional(),
    matrix: z.record(z.unknown()),
  }).optional(),
  defaults: z.object({ run: z.object({ 'working-directory': z.string() }) }).optional(),
  steps: z.array(stepSchema),
}).passthrough();

const workflowSchema = z.object({
  on: z.unknown(),
  jobs: z.record(jobSchema),
}).passthrough();

const anyWorkflowSchema = z.object({
  jobs: z.record(z.object({ name: z.string().optional() }).passthrough()),
}).passthrough();

const workflowsDir = join(import.meta.dirname, '..', '..', '.github', 'workflows');
const manifest = loadManifest();
const ciText = readFileSync(join(workflowsDir, manifest.workflow), 'utf8');
const ci = workflowSchema.parse(parse(ciText));

const packageJson = z.object({ scripts: z.record(z.string()) }).parse(JSON.parse(readFileSync(
  join(import.meta.dirname, '..', 'package.json'),
  'utf8',
)));

const job = (id: string) => {
  const found = ci.jobs[id];
  if (found === undefined) throw new Error(`ci.yml has no job "${id}"`);
  return found;
};

const needsOf = (id: string): string[] => {
  const needs = job(id).needs;
  if (needs === undefined) return [];
  return typeof needs === 'string' ? [needs] : needs;
};

const plannedIds = manifest.jobs.map((entry) => entry.id);
const planOutput = (key: string): string => `needs.${manifest.planJob}.outputs.${key}`;
const pinned = /^[^@]+@[0-9a-f]{40}$/;
const projectCommandMarkers = [
  'pnpm run',
  'pnpm exec',
  'pnpm --silent exec',
  'pnpm audit',
  'node scripts/',
] as const;

const isProjectCommand = (run: string): boolean =>
  projectCommandMarkers.some((marker) => run.includes(marker));

const stepLabel = (step: z.infer<typeof stepSchema>, index: number): string =>
  step.name ?? step.id ?? step.uses ?? step.run?.split('\n')[0] ?? `#${String(index + 1)}`;

describe('dispatch-ci workflow binding', () => {
  it('declares exactly the plan job, the manifest jobs, the gate and the after-gate jobs', () => {
    expect(Object.keys(ci.jobs).sort()).toEqual(
      [manifest.planJob, ...plannedIds, manifest.gate, ...manifest.afterGate].sort(),
    );
    expect(Object.keys(ci.jobs)[0]).toBe(manifest.planJob);
  });

  it('adds staging-next only to pull requests, retaining the main and staging push triggers', () => {
    expect(ci.on).toEqual({
      pull_request: { branches: ['main', 'staging', 'staging-next'] },
      push: { branches: ['main', 'staging'] },
    });
    expect(ciText).not.toContain('pull_request_target');
    expect(ciText).not.toMatch(/paths(-ignore)?:|branches-ignore:/);
  });

  it('adds staging-next only to CodeQL pull requests, retaining push and schedule triggers', () => {
    const codeql = workflowSchema.parse(parse(readFileSync(join(workflowsDir, 'codeql.yml'), 'utf8')));

    expect(codeql.on).toEqual({
      pull_request: { branches: ['main', 'staging', 'staging-next'] },
      push: { branches: ['main', 'staging'] },
      schedule: [{ cron: '17 3 * * 1' }],
    });
    expect(codeql.jobs['codeql-advisory']?.if).toBe("github.repository == 'coderoadpl/togethercommunity-app'");
    expect(codeql.jobs['codeql-advisory']?.['continue-on-error']).toBe(true);
  });

  it('plans with plain node, without credentials or a dependency install', () => {
    const plan = job(manifest.planJob);

    expect(needsOf(manifest.planJob)).toEqual([]);
    expect(plan.if).toBeUndefined();
    expect(plan.permissions).toEqual({ contents: 'read' });
    expect(plan.defaults?.run['working-directory']).toBe('app');
    expect(plan.steps.map((step) => step.uses?.split('@')[0] ?? step.run)).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'node scripts/dispatch-ci.ts plan',
    ]);
    expect(plan.steps[0]?.with?.['persist-credentials']).toBe(false);
    expect(plan.steps[1]?.with).toEqual({ 'node-version': 24 });
    expect(plan.steps[2]?.id).toBe('plan');
  });

  it('exposes the plan, one run flag per job and the matrix of each matrix job', () => {
    const expected: Record<string, string> = { plan: '${{ steps.plan.outputs.plan }}' };
    for (const entry of manifest.jobs) {
      expected[`run-${entry.id}`] = `\${{ steps.plan.outputs.run-${entry.id} }}`;
      if (entry.matrix !== null) expected[`matrix-${entry.id}`] = `\${{ steps.plan.outputs.matrix-${entry.id} }}`;
    }

    expect(job(manifest.planJob).outputs).toEqual(expected);
  });

  it.each(manifest.jobs)('runs $id only when the plan says so, with its manifest mode', (entry) => {
    const ciJob = job(entry.id);
    const runFlag = `${planOutput(`run-${entry.id}`)} == 'true'`;

    expect(needsOf(entry.id)).toEqual([manifest.planJob]);
    expect(ciJob['continue-on-error'] === true).toBe(entry.mode === 'advisory');
    if (entry.matrix === null) {
      expect(ciJob.if).toBe(runFlag);
      expect(ciJob.name).toBeUndefined();
      expect(ciJob.strategy).toBeUndefined();
      return;
    }
    expect(ciJob.if).toBe(`${runFlag} && ${planOutput(`matrix-${entry.id}`)} != '[]'`);
    expect(ciJob.name).toBe(`${entry.id} (\${{ matrix.suite }})`);
    expect(ciJob.strategy).toEqual({
      'fail-fast': false,
      matrix: { include: `\${{ fromJSON(${planOutput(`matrix-${entry.id}`)}) }}` },
    });
  });

  it('builds and checks the backup image with bounded registry access', () => {
    const backup = job('backup-image');
    expect(Object.keys(backup).sort()).toEqual(['needs', 'if', 'runs-on', 'timeout-minutes', 'permissions', 'defaults', 'steps'].sort());
    expect(backup['runs-on']).toBe('ubuntu-24.04');
    expect(backup['timeout-minutes']).toBe(45);
    expect(backup.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    expect(backup.defaults?.run['working-directory']).toBe('app');
    expect(backup.steps.map((step) => step.uses?.split('@')[0] ?? step.run)).toEqual([
      'actions/checkout', 'pnpm/action-setup', 'actions/setup-node', './.github/actions/registry-login', 'docker/setup-buildx-action',
      'pnpm install --frozen-lockfile', 'pnpm run backup:image:check',
    ]);
    expect(backup.steps[0]?.with?.['persist-credentials']).toBe(false);
    expect(backup.steps[1]?.with).toEqual({ package_json_file: 'app/package.json' });
    expect(backup.steps[2]?.with).toEqual({ 'node-version': 24, cache: 'pnpm', 'cache-dependency-path': 'app/pnpm-lock.yaml' });
    expect(backup.steps[3]).toMatchObject({
      name: 'Sign in to the image registry',
      uses: './.github/actions/registry-login',
      'continue-on-error': true,
      'timeout-minutes': 2,
      with: { 'role-arn': '${{ secrets.ECR_PUBLIC_ROLE_ARN }}' },
    });
    for (const step of backup.steps) {
      expect(step['timeout-minutes']).toBeGreaterThan(0);
      expect(step['timeout-minutes']).toBeLessThanOrEqual(30);
      expect(step.if).toBeUndefined();
      if (step.name === 'Sign in to the image registry') {
        expect(step['continue-on-error']).toBe(true);
        expect(step['timeout-minutes']).toBe(2);
      } else {
        expect(step['continue-on-error']).toBeUndefined();
      }
      if (step.uses !== undefined && !step.uses.startsWith('./')) expect(step.uses).toMatch(pinned);
    }
    expect(JSON.stringify(backup).match(/secrets\.[A-Za-z0-9_]+/gu)).toEqual(['secrets.ECR_PUBLIC_ROLE_ARN']);
    expect(packageJson.scripts['backup:image:check']).toBe('tsx scripts/backup-image-ci.ts');
    expect(manifest.jobs.find((entry) => entry.id === 'backup-image')).toEqual({
      id: 'backup-image', mode: 'required', matrix: null,
      runOn: { events: ['pull_request', 'push'], branches: ['staging', 'main'] },
    });
  });

  it('runs the previous release compatibility check with full history, PostgreSQL 17 and fork-safe permissions', () => {
    const previous = job('previous-release');
    expect(Object.keys(previous).sort()).toEqual(['needs', 'if', 'runs-on', 'timeout-minutes', 'permissions', 'defaults', 'env', 'steps'].sort());
    expect(previous['runs-on']).toBe('ubuntu-24.04');
    expect(previous['timeout-minutes']).toBe(45);
    expect(previous.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    expect(needsOf('previous-release')).toEqual([manifest.planJob]);
    expect(previous.if).toBe(`${planOutput('run-previous-release')} == 'true'`);
    expect(previous.env).toEqual({ E2E_DATABASE_URL: 'postgres://together:together@localhost:5432/together' });
    expect(JSON.stringify(previous).match(/secrets\.[A-Za-z0-9_]+/gu)).toEqual(['secrets.ECR_PUBLIC_ROLE_ARN']);

    const checkout = previous.steps.find((step) => step.uses?.startsWith('actions/checkout@') === true);
    expect(checkout?.with).toMatchObject({
      'persist-credentials': false,
      'fetch-depth': 0,
      'fetch-tags': true,
    });
    expect(previous.steps.map((step) => step.uses?.split('@')[0] ?? step.run?.split('\n')[0])).toEqual([
      'actions/checkout', 'pnpm/action-setup', 'actions/setup-node', './.github/actions/registry-login',
      './.github/actions/service-container', 'set -euo pipefail',
      'pnpm install --frozen-lockfile', 'pnpm run e2e:previous-release',
    ]);
    const service = previous.steps.find((step) => step.uses === './.github/actions/service-container');
    expect(service?.with?.image).toBe('public.ecr.aws/docker/library/postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57');
    expect(previous.steps.find((step) => step.name === 'Verify PostgreSQL 17')?.run).toContain("SHOW server_version_num");
    expect(previous.steps.find((step) => step.name === 'Run previous release E2E')?.['timeout-minutes']).toBe(30);
  });

  it('validates the release backup Dockerfile, build context and platform with the same buildx setup', async () => {
    const release = workflowSchema.parse(parse(readFileSync(join(workflowsDir, 'release-production.yml'), 'utf8')));
    const publish = release.jobs['publish'];
    const releaseBuilds = (publish?.steps.find((step) => step.name === 'Publish and sign by digest')?.run ?? '')
      .replace(/\\\r?\n\s*/gu, ' ').split('\n').map((line) => line.trim())
      .filter((line) => line.startsWith('docker buildx build ') && line.includes('"$BACKUP_IMAGE:$tag"'));
    expect(releaseBuilds).toHaveLength(1);
    const releaseArgs = (releaseBuilds[0] ?? '').split(/\s+/u);
    const option = (args: string[], name: string) => {
      const index = args.indexOf(name);
      const value = index < 0 ? undefined : args[index + 1];
      if (value === undefined) throw new Error(`Missing build option: ${name}`);
      return value;
    };
    const buildx = (steps: z.infer<typeof stepSchema>[]) => steps.find((step) => step.uses?.startsWith('docker/setup-buildx-action@'));
    const validationBuildx = buildx(job('backup-image').steps);
    const releaseBuildx = buildx(publish?.steps ?? []);
    expect(validationBuildx?.uses).toBeDefined();
    expect(validationBuildx?.uses).toBe(releaseBuildx?.uses);
    expect(validationBuildx?.with?.['version']).toBe(releaseBuildx?.with?.['version']);
    expect(ciText).toContain(`${validationBuildx?.uses ?? ''} # v4.4.1`);

    const calls: string[][] = [];
    spawn.mockImplementation((_command: string, args: string[]) => {
      calls.push(args);
      return { status: args.includes('--load') ? 1 : 0, stdout: '', stderr: 'synthetic build stop' };
    });
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const exitCode = process.exitCode;
    try {
      await import('../scripts/backup-image-ci.js');
      expect(process.exitCode).toBe(1);
      const builds = calls.filter((args) => args[0] === 'buildx' && args[1] === 'build');
      expect(builds).toHaveLength(1);
      const validationArgs = builds[0] ?? [];
      const repo = join(workflowsDir, '..', '..');
      expect(relative(repo, option(validationArgs, '--file'))).toBe(option(releaseArgs, '--file'));
      expect(relative(repo, validationArgs.at(-1) ?? '')).toBe(releaseArgs.at(-1));
      expect(option(validationArgs, '--platform')).toBe(option(releaseArgs, '--platform'));
    } finally {
      process.exitCode = exitCode;
      write.mockRestore();
      spawn.mockReset();
    }
  });

  it('marks a job advisory in the manifest exactly when ci.yml lets it continue on error', () => {
    const advisory = manifest.jobs.filter((entry) => entry.mode === 'advisory').map((entry) => entry.id);
    const continueOnError = Object.entries(ci.jobs)
      .filter(([, entry]) => entry['continue-on-error'] === true)
      .map(([id]) => id);

    expect(advisory.length).toBeGreaterThan(0);
    expect(continueOnError.sort()).toEqual(advisory.sort());
  });

  it('lists exactly the names of steps allowed to continue on error as advisory', () => {
    const steps = Object.values(ci.jobs).flatMap((entry) => entry.steps);
    const continueOnErrorNames = steps.filter((step) => step['continue-on-error'] === true).map((step) => step.name);

    expect(new Set(continueOnErrorNames)).toEqual(new Set(manifest.advisorySteps));
    for (const step of steps) {
      if (step.name !== undefined && manifest.advisorySteps.includes(step.name)) {
        expect(step['continue-on-error'], step.name).toBe(true);
      }
    }
  });

  it('starts Chrome in an e2e leg from the matrix browser flag', () => {
    const e2e = job('e2e');
    const chromeSteps = e2e.steps.filter((step) =>
      step.id === 'setup-chrome' || step.run === '"$CHROME_PATH" --version');

    expect(chromeSteps).toHaveLength(2);
    for (const step of chromeSteps) expect(step.if).toBe('matrix.browser');
    expect(ciText).not.toContain("matrix.suite == 'team-admins'");
  });

  it('runs every sub-gate of the check script as its own step, in order', () => {
    const chain = (packageJson.scripts['check'] ?? '').split(' && ');
    const steps = job('check').steps.filter((step) => step.name?.startsWith('pnpm run ') === true);

    expect(chain.length).toBeGreaterThan(1);
    expect(chain.every((command) => command.startsWith('pnpm run '))).toBe(true);
    expect(steps.map((step) => step.run)).toEqual(chain);
    expect(steps.map((step) => step.name)).toEqual(chain);
    expect(job('check').steps.some((step) => step.run === 'pnpm run check')).toBe(false);
  });

  it('runs the gate after every other job except the after-gate jobs', () => {
    const gate = job(manifest.gate);

    expect(gate.name).toBe(manifest.gate);
    expect(gate.if).toBe('always()');
    expect(needsOf(manifest.gate).sort()).toEqual([manifest.planJob, ...plannedIds].sort());
    expect(gate.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(gate['timeout-minutes']).toBeLessThanOrEqual(10);
    expect(gate.defaults?.run['working-directory']).toBe('app');
  });

  it('gates with plain node on a sparse checkout, passing needs and the plan through the environment', () => {
    const steps = job(manifest.gate).steps;
    const checkout = steps.find((step) => step.uses?.startsWith('actions/checkout@') === true);
    const gateStep = steps.at(-1);

    expect(checkout?.with?.['persist-credentials']).toBe(false);
    expect(checkout?.with?.['sparse-checkout-cone-mode']).toBe(false);
    expect(String(checkout?.with?.['sparse-checkout']).trim().split('\n').sort()).toEqual([
      'app/ci/dispatch-ci.manifest.json',
      'app/package.json',
      'app/scripts/dispatch-ci.ts',
    ]);
    expect(steps.some((step) => step.run?.includes('pnpm') === true)).toBe(false);
    expect(gateStep?.run).toBe('node scripts/dispatch-ci.ts gate');
    expect(gateStep?.env).toEqual({
      DISPATCH_CI_NEEDS: '${{ toJSON(needs) }}',
      DISPATCH_CI_PLAN: `\${{ ${planOutput('plan')} }}`,
      GITHUB_TOKEN: '${{ github.token }}',
    });
  });

  it.each(manifest.afterGate)('runs %s only after the gate succeeded', (id) => {
    const condition = String(job(id).if);

    expect(needsOf(id)).toEqual([manifest.gate]);
    expect(condition).toContain(`!cancelled() && needs.${manifest.gate}.result == 'success'`);
    expect(condition).not.toContain('always()');
  });

  it('pins every action of the plan and gate jobs to a full commit SHA and checks version comments in composites', () => {
    for (const id of [manifest.planJob, manifest.gate]) {
      for (const step of job(id).steps) {
        if (step.uses !== undefined) expect(step.uses).toMatch(pinned);
      }
    }

    const actionsDir = join(workflowsDir, '..', 'actions');
    const actionFiles = readdirSync(actionsDir, { encoding: 'utf8', recursive: true })
      .filter((file) => /(?:^|\/)action\.ya?ml$/.test(file));
    for (const file of actionFiles) {
      const text = readFileSync(join(actionsDir, file), 'utf8');
      for (const [, reference] of text.matchAll(/^[ \t]*(?:- +)?uses: *(.*)$/gm)) {
        if (reference?.startsWith('./') === true) continue;
        expect(reference, file).toMatch(/^[^@\s]+@[0-9a-f]{40} +# v\d+\.\d+\.\d+$/);
      }
    }
  });

  it('reports the gate name from exactly one job across every workflow file', () => {
    const producers = readdirSync(workflowsDir)
      .filter((file) => /\.ya?ml$/.test(file))
      .flatMap((file) => {
        const workflow = anyWorkflowSchema.parse(parse(readFileSync(join(workflowsDir, file), 'utf8')));
        return Object.entries(workflow.jobs)
          .filter(([id, entry]) => (entry.name ?? id).includes(manifest.gate))
          .map(([id]) => `${file}:${id}`);
      });

    expect(producers).toEqual([`${manifest.workflow}:${manifest.gate}`]);
  });

  it('accounts for every check any workflow file reports on a pull request push', () => {
    const producers = deriveCheckProducersFromWorkflowSources(
      readWorkflowSources(join(workflowsDir, '..', '..')),
      manifest,
    );

    expect(ungatedCheckViolations(producers, manifest)).toEqual([]);
  });

  it('bounds every setup step to a numeric timeout of at most 10 minutes', () => {
    const unbounded: string[] = [];

    for (const [jobId, ciJob] of Object.entries(ci.jobs)) {
      const firstProject = ciJob.steps.findIndex((step) => {
        const run = step.run;
        return run !== undefined && isProjectCommand(run);
      });
      ciJob.steps.forEach((step, index) => {
        const beforeProject = firstProject === -1 || index < firstProject;
        const limited = step.uses !== undefined || (step.run !== undefined && beforeProject);
        if (!limited) return;
        const timeout = step['timeout-minutes'];
        if (typeof timeout === 'number' && timeout <= 10) return;
        unbounded.push(`${jobId}: ${stepLabel(step, index)}`);
      });
    }

    expect(unbounded, unbounded.join('\n')).toEqual([]);
  });
});
