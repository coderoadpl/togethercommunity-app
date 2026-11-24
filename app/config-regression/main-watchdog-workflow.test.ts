import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

import { unmeasuredVerdict, watchdogOutputs } from '../scripts/main-watchdog.js';

const stepSchema = z.object({
  name: z.string().optional(),
  id: z.string().optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  env: z.record(z.string()).optional(),
  with: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
  'timeout-minutes': z.number().optional(),
}).strict();

const jobSchema = z.object({
  'runs-on': z.string(),
  'timeout-minutes': z.number(),
  permissions: z.record(z.string()),
  env: z.record(z.string()).optional(),
  defaults: z.object({ run: z.object({ 'working-directory': z.string() }) }).optional(),
  steps: z.array(stepSchema),
});

const workflowSchema = z.object({
  name: z.string(),
  on: z.record(z.unknown()),
  permissions: z.record(z.string()),
  concurrency: z.object({ group: z.string(), 'cancel-in-progress': z.boolean() }),
  jobs: z.record(jobSchema),
});

const workflowsDir = join(import.meta.dirname, '..', '..', '.github', 'workflows');
const text = readFileSync(join(workflowsDir, 'main-watchdog.yml'), 'utf8');
const workflow = workflowSchema.parse(parse(text));
const healthWorkflow = z.object({
  jobs: z.record(z.object({ env: z.record(z.string()).optional(), steps: z.array(stepSchema.passthrough()) })),
}).parse(parse(readFileSync(join(workflowsDir, 'prod-health.yml'), 'utf8')));

const [jobId, job] = Object.entries(workflow.jobs)[0] ?? [];
if (job === undefined || jobId === undefined) throw new Error('main-watchdog.yml has no job');
const steps = job.steps;
const step = (id: string) => {
  const found = steps.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`main-watchdog.yml has no step "${id}"`);
  return found;
};
const alerts = steps.filter((entry) => entry.uses === './.github/actions/alert-sms');
const pinned = /^[^@]+@[0-9a-f]{40}$/;

describe('main-watchdog workflow', () => {
  it('runs on a schedule every ten minutes off the hour, and on demand', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    const schedule = z.array(z.object({ cron: z.string() })).length(1).parse(workflow.on['schedule']);
    const [minutes, ...rest] = (schedule[0]?.cron ?? '').split(' ');
    const values = (minutes ?? '').split(',').map(Number);

    expect(rest).toEqual(['*', '*', '*', '*']);
    expect(values).toHaveLength(6);
    expect(values).not.toContain(0);
    expect(values.map((value, index) => value - (values[index - 1] ?? value - 10))).toEqual([10, 10, 10, 10, 10, 10]);
  });

  it('runs one short job with read-only permissions stated on the job', () => {
    expect(Object.keys(workflow.jobs)).toHaveLength(1);
    expect(workflow.permissions).toEqual({});
    expect(job.permissions).toEqual({ contents: 'read', actions: 'read', deployments: 'read' });
    expect(job['timeout-minutes']).toBeLessThanOrEqual(10);
    expect(workflow.concurrency).toEqual({ group: 'main-watchdog', 'cancel-in-progress': false });
  });

  it('reads the production host the way prod-health does', () => {
    const health = Object.values(healthWorkflow.jobs)[0];

    expect(job.env?.['PROD_HEALTH_HOST']).toBeDefined();
    expect(job.env?.['PROD_HEALTH_HOST']).toBe(health?.env?.['PROD_HEALTH_HOST']);
  });

  it('measures with plain node, without credentials or a dependency install', () => {
    expect(steps.slice(0, 3).map((entry) => entry.uses?.split('@')[0] ?? entry.run)).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'node scripts/main-watchdog.ts',
    ]);
    expect(steps[0]?.with).toEqual({ 'persist-credentials': false });
    expect(steps[1]?.with).toEqual({ 'node-version': 24 });
    expect(job.defaults?.run['working-directory']).toBe('app');
    expect(step('watch').env).toEqual({ GITHUB_TOKEN: '${{ github.token }}' });
    expect(text).not.toMatch(/pnpm|npm (ci|install)|yarn/);
  });

  it('bounds every step to a numeric timeout of at most 10 minutes', () => {
    for (const entry of steps) {
      expect(entry['timeout-minutes'], entry.name ?? entry.uses ?? entry.run).toBeLessThanOrEqual(10);
    }
  });

  it('pins every external action to a full commit SHA', () => {
    for (const entry of steps) {
      if (entry.uses !== undefined && !entry.uses.startsWith('./')) expect(entry.uses).toMatch(pinned);
    }
  });

  it('hands every measured run to the alert gate under its own monitor name', () => {
    const gate = step('alert');

    expect(steps.filter((entry) => entry.uses === './.github/actions/alert-gate')).toHaveLength(1);
    expect(gate.uses).toBe('./.github/actions/alert-gate');
    expect(gate.if).toBe("steps.watch.outputs.outcome != 'pending'");
    expect(gate.with).toEqual({
      monitor: 'main-watchdog.yml',
      environment: 'production',
      failing: '${{ steps.watch.outputs.failing }}',
      checks: '${{ steps.watch.outputs.checks }}',
      'github-token': '${{ github.token }}',
    });
  });

  it('pages and announces recovery only on the gate, with the credentials prod-health uses', () => {
    const credentials = (entry: z.infer<typeof stepSchema>) =>
      ['aws-access-key-id', 'aws-secret-access-key', 'phone-number'].map((input) => entry.with?.[input]);
    const healthAlerts = Object.values(healthWorkflow.jobs).flatMap((entry) => entry.steps)
      .filter((entry) => entry.uses === './.github/actions/alert-sms');

    expect(alerts.map((entry) => entry.if)).toEqual([
      "steps.alert.outputs.should_page == 'true'",
      "steps.alert.outputs.recovered == 'true'",
    ]);
    expect(String(alerts[0]?.with?.['message'])).toBe('Together main watchdog FAILED: ${{ steps.watch.outputs.reason }}');
    expect(String(alerts[1]?.with?.['message'])).toContain('RECOVERED');
    for (const entry of [...alerts, ...healthAlerts]) {
      expect(credentials(entry)).toEqual(credentials(healthAlerts[0] ?? {}));
    }
  });

  it('fails the run last whenever a check fails or nothing could be measured', () => {
    const last = steps.at(-1);

    expect(last?.if).toBe("steps.watch.outputs.failing != ''");
    expect(last?.run).toContain('exit 1');
  });

  it('reads only outputs the script writes', () => {
    const written = watchdogOutputs(unmeasuredVerdict('probe')).split('\n')
      .filter((line) => line !== '')
      .map((line) => line.split('=')[0]);
    const read = [...text.matchAll(/steps\.watch\.outputs\.([a-z_]+)/g)].map((match) => match[1]);

    expect(read.length).toBeGreaterThan(0);
    for (const name of read) expect(written).toContain(name);
  });
});
