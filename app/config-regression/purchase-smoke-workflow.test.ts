import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

const concurrencySchema = z.object({ group: z.string(), 'cancel-in-progress': z.boolean() });
const stepSchema = z.object({ id: z.string().optional(), name: z.string().optional(), 'working-directory': z.string().optional(), if: z.string().optional(), 'continue-on-error': z.boolean().optional(), uses: z.string().optional(), run: z.string().optional(), env: z.record(z.string()).optional(), with: z.record(z.unknown()).optional() });
const workflowSchema = z.object({
  on: z.record(z.unknown()), permissions: z.record(z.string()), env: z.record(z.string()).optional(),
  concurrency: concurrencySchema.optional(),
  jobs: z.record(z.object({ name: z.string().optional(), needs: z.union([z.string(), z.array(z.string())]).optional(), if: z.string().optional(), permissions: z.record(z.string()).optional(), concurrency: concurrencySchema.optional(), env: z.record(z.string()).optional(), 'timeout-minutes': z.number(), steps: z.array(stepSchema) })),
});
const readWorkflow = (name: string) => workflowSchema.parse(parse(readFileSync(
  join(import.meta.dirname, '..', '..', '.github', 'workflows', name), 'utf8',
)));
const readStatusAction = () => z.object({ runs: z.object({ steps: z.array(stepSchema) }) }).parse(parse(readFileSync(
  join(import.meta.dirname, '..', '..', '.github', 'actions', 'purchase-status', 'action.yml'), 'utf8',
)));
const evaluate = (expression: string, context: Record<string, unknown>): unknown =>
  runInNewContext(expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '').replace(/\b(needs|steps|inputs)\.([A-Za-z_][\w-]*-[\w-]+)/g, "$1['$2']"), {
    always: () => true, cancelled: () => false, success: () => true,
    format: (template: string, ...values: unknown[]) => template.replace(/\{(\d+)\}/g,
      (_match, index: string) => String(values[Number(index)])),
    ...context,
  });

const executeStatusScript = (script: string, values: Record<string, string>) => {
  const directory = mkdtempSync(join(tmpdir(), 'purchase-status-'));
  try {
    const output = join(directory, 'output');
    writeFileSync(output, '');
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
      encoding: 'utf8', timeout: 15_000,
      env: { ...process.env, ...values, GITHUB_OUTPUT: output },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    return readFileSync(output, 'utf8');
  } finally { rmSync(directory, { recursive: true, force: true }); }
};

describe('purchase smoke workflows', () => {
  it('reads the production origin only from repository configuration', () => {
    const workflow = readWorkflow('purchase-prod-smoke.yml');
    expect(workflow.env).toEqual({ PROD_BASE_URL: '${{ vars.PROD_BASE_URL }}' });
    const source = readFileSync(join(import.meta.dirname, '..', '..', '.github', 'workflows', 'purchase-prod-smoke.yml'), 'utf8');
    expect(source).not.toMatch(/https:\/\/[a-z0-9]/i);
    expect(source).not.toContain('PRODUCTION_FIXTURE_ORIGIN');
    const resolver = workflow.jobs['smoke']?.steps.find((step) => step.name === 'Resolve the deployment under test');
    expect(resolver?.run).toContain('[ "$base_url" != "$PROD_BASE_URL" ]');
  });

  it.each(['probe', 'status-start', 'smoke'])('rejects empty production configuration in %s without requests', (jobName) => {
    const job = readWorkflow('purchase-prod-smoke.yml').jobs[jobName];
    const step = jobName === 'smoke' ? job?.steps.find((candidate) => candidate.id === 'target') : job?.steps[0];
    if (step?.run === undefined) throw new Error('configuration step missing');
    const directory = mkdtempSync(join(tmpdir(), 'purchase-config-'));
    try {
      const bin = join(directory, 'bin');
      mkdirSync(bin);
      for (const command of ['curl', 'gh']) writeFileSync(join(bin, command), '#!/bin/bash\necho called >> "$CALLS_FILE"\nexit 9\n', { mode: 0o755 });
      const output = join(directory, 'output');
      writeFileSync(output, '');
      const calls = join(directory, 'calls');
      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run], {
        cwd: directory, encoding: 'utf8', timeout: 15_000,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, PROD_BASE_URL: '', GITHUB_OUTPUT: output, CALLS_FILE: calls },
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('configuration: PROD_BASE_URL is not configured; no purchase started');
      expect(result.stdout).toContain('purchase-e2e: STATUS error');
      expect(() => readFileSync(calls)).toThrow();
      if (jobName === 'smoke') expect(readFileSync(output, 'utf8')).toBe('failing=configuration\n');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it.each([
    { cancelled: false, attempted: '', records: true },
    { cancelled: true, attempted: '', records: false },
    { cancelled: true, attempted: 'true', records: true },
  ])('records setup failure and preserves queued cancellation retry ($cancelled / $attempted)', ({ cancelled, attempted, records }) => {
    const job = readWorkflow('purchase-prod-smoke.yml').jobs['smoke'];
    const write = job?.steps.find((step) => step.name === 'Write the cluster purchase target');
    const upload = job?.steps.find((step) => step.name === 'Record the cluster purchase attempt');
    if (write?.run === undefined || upload === undefined) throw new Error('attempt marker missing');
    const context = { cancelled: () => cancelled, github: { event_name: 'workflow_run' },
      needs: { probe: { outputs: { expected_sha: 'a'.repeat(40) } } }, steps: { smoke: { outputs: { attempted } }, deduplicate: { outputs: {}, outcome: 'success' } } };
    expect(evaluate(write.if ?? '', context)).toBe(records);
    expect(evaluate(upload.if ?? '', context)).toBe(records);
    expect(write.env?.['EXPECTED_SHA']).toBe('${{ needs.probe.outputs.expected_sha }}');
    expect(upload.with?.['path']).toBe('purchase-cluster-sha.txt');
    expect(write['working-directory']).toBe('.');
    const directory = mkdtempSync(join(tmpdir(), 'purchase-marker-'));
    try {
      if (records) {
        const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', write.run], {
          cwd: directory, encoding: 'utf8', env: { ...process.env, EXPECTED_SHA: 'a'.repeat(40) }, timeout: 15_000,
        });
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(0);
        expect(readFileSync(join(directory, 'purchase-cluster-sha.txt'), 'utf8')).toBe(`${'a'.repeat(40)}\n`);
      } else expect(() => readFileSync(join(directory, 'purchase-cluster-sha.txt'))).toThrow();
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('continues observing after a transient jobs API failure at a fifteen-second cadence', () => {
    const script = readWorkflow('purchase-prod-smoke.yml').jobs['purchase-progress']?.steps[0]?.run;
    if (script === undefined) throw new Error('execution observer missing');
    const directory = mkdtempSync(join(tmpdir(), 'purchase-observer-'));
    try {
      const bin = writeWorkflowStubs(directory);
      writeFileSync(join(bin, 'gh'), `#!/bin/bash
count=$(cat "$CALLS_FILE")
echo "$((count + 1))" > "$CALLS_FILE"
if [ "$count" = 0 ]; then exit 7; fi
printf '{"jobs":[{"name":"smoke","status":"in_progress","steps":[{"name":"Run the production purchase smoke","started_at":"2026-12-01T00:00:00Z","status":"in_progress"}]}]}'
`, { mode: 0o755 });
      writeFileSync(join(bin, 'sleep'), '#!/bin/bash\necho "$1" >> "$SLEEPS_FILE"\n', { mode: 0o755 });
      const calls = join(directory, 'calls');
      const sleeps = join(directory, 'sleeps');
      const output = join(directory, 'output');
      writeFileSync(calls, '0');
      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
        cwd: directory, encoding: 'utf8', timeout: 15_000,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, CLOCK_FILE: join(directory, 'clock'), CALLS_FILE: calls,
          SLEEPS_FILE: sleeps, GITHUB_OUTPUT: output, REPOSITORY: 'owner/repo', SOURCE_RUN: '10', RUN_ATTEMPT: '1' },
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(calls, 'utf8')).toBe('2\n');
      expect(readFileSync(sleeps, 'utf8')).toBe('15\n');
      expect(readFileSync(output, 'utf8')).toBe('started=true\n');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it.each([
    { event: 'deployment_status', state: 'success', environment: 'Production', delivery: '', ref: 'refs/heads/main', result: 'skipped', due: '', enabled: false },
    { event: 'deployment_status', state: 'pending', environment: 'Production', delivery: '', ref: 'refs/heads/main', result: 'skipped', due: '', enabled: false },
    { event: 'deployment_status', state: 'failure', environment: 'Production', delivery: '', ref: 'refs/heads/main', result: 'skipped', due: '', enabled: false },
    { event: 'deployment_status', state: 'success', environment: 'Preview', delivery: '', ref: 'refs/heads/main', result: 'skipped', due: '', enabled: false },
    { event: 'deployment_status', state: 'success', environment: 'Production', delivery: 'cluster', ref: 'refs/heads/main', result: 'skipped', due: '', enabled: false },
    { event: 'schedule', state: '', environment: '', delivery: 'cluster', ref: 'refs/heads/main', result: 'skipped', due: '', enabled: true },
    { event: 'workflow_dispatch', state: '', environment: '', delivery: 'cluster', ref: 'refs/heads/main', result: 'skipped', due: '', enabled: true },
    { event: 'workflow_dispatch', state: '', environment: '', delivery: '', ref: 'refs/heads/feature', result: 'skipped', due: '', enabled: false },
    { event: 'workflow_run', state: '', environment: '', delivery: 'cluster', ref: 'refs/heads/main', result: 'success', due: 'true', enabled: true },
    { event: 'workflow_run', state: '', environment: '', delivery: 'cluster', ref: 'refs/heads/main', result: 'success', due: 'false', enabled: false },
    { event: 'workflow_run', state: '', environment: '', delivery: 'cluster', ref: 'refs/heads/main', result: 'failure', due: '', enabled: true },
    { event: 'workflow_run', state: '', environment: '', delivery: 'cluster', ref: 'refs/heads/main', result: 'cancelled', due: '', enabled: false },
    { event: 'pull_request', state: '', environment: '', delivery: '', ref: 'refs/heads/main', result: 'skipped', due: '', enabled: false },
  ])('isolates skipped concurrency groups for $event / $state / $result / $due / $ref', ({ event, state, environment, delivery, ref, result, due, enabled }) => {
    const workflow = readWorkflow('purchase-prod-smoke.yml');
    const context = {
      github: { event_name: event, ref, run_id: '10', run_attempt: '2', event: { deployment_status: { state, environment } } },
      vars: { PROD_SMOKE_DELIVERY: delivery },
      needs: { probe: { result, outputs: { due } }, 'status-start': { outputs: { sha: enabled ? 'a'.repeat(40) : '', matched: String(enabled) } },
        'purchase-progress': { outputs: { started: String(enabled) } }, smoke: { outputs: { attempted: String(enabled) } } },
    };
    for (const [name, active] of [['smoke', 'purchase-prod-smoke'], ['status-progress', 'purchase-after-deploy-status'], ['status-finish', 'purchase-after-deploy-status']]) {
      const job = workflow.jobs[name ?? ''];
      if (job?.if === undefined || job.concurrency === undefined) throw new Error('conditional job missing');
      expect(evaluate(job.if, context), name).toBe(enabled);
      const group = evaluate(job.concurrency.group, context);
      if (enabled) expect(group, name).toBe(active);
      else {
        expect(group, name).not.toBe(active);
        const nextRun = { ...context, github: { ...context.github, run_id: '11' } };
        expect(evaluate(job.concurrency.group, nextRun), name).not.toBe(group);
      }
    }
  });

  it.each([
    { event: 'workflow_run', source: 'schedule', branch: 'main', repository: 'owner/repo', conclusion: 'success', enabled: true },
    { event: 'workflow_run', source: 'schedule', branch: 'main', repository: 'owner/repo', conclusion: 'failure', enabled: true },
    { event: 'workflow_run', source: 'pull_request', branch: 'main', repository: 'owner/repo', conclusion: 'success', enabled: false },
    { event: 'workflow_run', source: 'pull_request_target', branch: 'main', repository: 'owner/repo', conclusion: 'success', enabled: false },
    { event: 'workflow_run', source: 'schedule', branch: 'feature', repository: 'owner/repo', conclusion: 'success', enabled: false },
    { event: 'workflow_run', source: 'schedule', branch: 'main', repository: 'fork/repo', conclusion: 'success', enabled: false },
    { event: 'workflow_run', source: 'schedule', branch: 'main', repository: 'owner/repo', conclusion: 'cancelled', enabled: false },
    { event: 'schedule', source: 'schedule', branch: 'main', repository: 'owner/repo', conclusion: 'success', enabled: false },
  ])('evaluates the probe admission for $event / $source / $branch / $repository / $conclusion', ({ event, source, branch, repository, conclusion, enabled }) => {
    const condition = readWorkflow('purchase-prod-smoke.yml').jobs['probe']?.if;
    if (condition === undefined) throw new Error('probe condition missing');
    expect(evaluate(condition, { github: { event_name: event, repository: 'owner/repo', event: { workflow_run: {
      event: source, head_branch: branch, head_repository: { full_name: repository }, conclusion,
    } } } })).toBe(enabled);
  });

  it('reports a failed cluster probe without entering the purchase step', () => {
    const job = readWorkflow('purchase-prod-smoke.yml').jobs['smoke'];
    const purchase = job?.steps.find((step) => step.name === 'Run the production purchase smoke');
    const context = {
      github: { event_name: 'workflow_run' },
      needs: { probe: { result: 'failure' }, 'status-start': { result: 'success', outputs: { matched: 'true' } } },
      steps: { alias: { outputs: { matched: 'true' } }, deduplicate: { outputs: {}, outcome: 'success' } },
    };
    expect(evaluate(purchase?.if ?? '', context)).toBe(false);
    const collect = job?.steps.find((step) => step.name === 'Collect the failing checks')?.run;
    if (collect === undefined) throw new Error('failure collector missing');
    expect(executeStatusScript(collect, { PROBE_FAILED: 'true', CLUSTER_CHECKED: 'true',
      ALIAS_FAILING: '', SMOKE_FAILING: '', STATUS_READY: 'true', PRIOR_STATUS: 'failure',
      ALIAS_CHECKED: '', PURCHASE_OUTCOME: '' })).toContain('failing=cluster-probe\n');
  });
  it('keeps an empty host configuration named when the probe also failed', () => {
    const script = readWorkflow('purchase-prod-smoke.yml').jobs['smoke']?.steps.find((step) => step.name === 'Collect the failing checks')?.run;
    if (script === undefined) throw new Error('failure collector missing');
    const collected = executeStatusScript(script, { TARGET_FAILING: 'configuration', ALIAS_FAILING: '', SMOKE_FAILING: '',
      STATUS_READY: 'false', PRIOR_STATUS: 'failure', PROBE_FAILED: 'true', ALIAS_CHECKED: '', CLUSTER_CHECKED: 'true', PURCHASE_OUTCOME: '' });
    expect(collected).toContain('failing=configuration,commit-status\n');
    expect(collected).not.toContain('failing=cluster-probe');
  });
  it.each([
    { probe: 'true', ready: 'true', selected: 'a', message: 'cluster-probe failed' },
    { probe: 'false', ready: 'false', selected: 'a', message: 'status target is not ready' },
    { probe: 'false', ready: 'true', selected: 'b', message: 'status target does not match' },
    { probe: 'false', ready: 'true', selected: 'a', message: 'purchase target must be the production fixture origin', baseUrl: 'https://other.example.test' },
  ])('stops target resolution before setup for $message', ({ probe, ready, selected, message, baseUrl }) => {
    const script = readWorkflow('purchase-prod-smoke.yml').jobs['smoke']?.steps.find((step) => step.name === 'Resolve the deployment under test')?.run;
    if (script === undefined) throw new Error('target resolver missing');
    const directory = mkdtempSync(join(tmpdir(), 'purchase-target-'));
    try {
      const output = join(directory, 'output');
      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
        encoding: 'utf8', timeout: 15_000,
        env: { ...process.env, GITHUB_OUTPUT: output, EVENT_NAME: 'workflow_run',
          PROBE_FAILED: probe, STATUS_READY: ready, STATUS_SHA: 'a'.repeat(40), CLUSTER_SHA: selected.repeat(40),
          PROD_BASE_URL: 'https://acme.example.test', DISPATCH_BASE_URL: baseUrl ?? '' },
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(message);
      if (baseUrl !== undefined) expect(readFileSync(output, 'utf8')).toBe('failing=configuration\n');
      else expect(() => readFileSync(output)).toThrow();
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('separates status writers and waits for actual execution before publishing pending', () => {
    const workflow = readWorkflow('purchase-prod-smoke.yml');
    expect(workflow.jobs['smoke']?.permissions).toEqual({ contents: 'read', actions: 'read' });
    for (const name of ['status-progress', 'status-finish']) {
      const job = workflow.jobs[name];
      expect(job?.permissions).toEqual({ contents: 'read', statuses: 'write' });
      expect(job?.concurrency?.['cancel-in-progress']).toBe(false);
      expect(JSON.stringify(job)).not.toContain('secrets.');
    }
    expect(workflow.jobs['status-start']?.permissions).toEqual({ contents: 'read' });
    expect(workflow.jobs['purchase-progress']?.permissions).toEqual({ actions: 'read' });
    expect(workflow.jobs['purchase-progress']?.needs).toBe('status-start');
    expect(workflow.jobs['smoke']?.needs).toEqual(['probe', 'status-start']);
    expect(workflow.jobs['smoke']?.name).toBe('smoke');
    expect(workflow.jobs['status-finish']?.needs).toEqual(['status-start', 'smoke', 'purchase-progress', 'status-progress']);
    expect(workflow.jobs['status-start']?.steps.some((step) => step.uses === './.github/actions/purchase-status')).toBe(false);
    expect(workflow.jobs['status-progress']?.steps.find((step) => step.uses === './.github/actions/purchase-status')?.with?.['state']).toBe('pending');
  });

  it.each([
    { outcome: 'passed', failing: '', reported: 'success', state: 'success' },
    { outcome: 'failed', failing: 'paid-digital-course', reported: 'failure', state: 'failure' },
    { outcome: 'inconclusive', failing: 'provider-unavailable', reported: 'error', state: 'error' },
    { outcome: 'inconclusive', failing: 'deployment-changed', reported: 'error', state: 'error' },
    { outcome: 'failed', failing: 'preflight', reported: 'error', state: 'error' },
    { outcome: 'failed', failing: 'preflight', reported: 'failure', state: 'failure' },
    { outcome: 'failed', failing: 'shop-key', reported: 'failure', state: 'failure' },
    { outcome: 'failed', failing: 'target', reported: 'failure', state: 'failure' },
    { outcome: 'failed', failing: 'shop-key', reported: 'error', state: 'error' },
    { outcome: 'failed', failing: 'runner-timeout', reported: 'error', state: 'error' },
    { outcome: '', failing: 'monitor-setup', reported: '', state: 'error' },
  ])('classifies the commit status for $outcome / $failing / $reported', ({ outcome, failing, reported, state }) => {
    const script = readWorkflow('purchase-prod-smoke.yml').jobs['smoke']?.steps.find((step) => step.name === 'Classify the commit status')?.run;
    if (script === undefined) throw new Error('status classifier missing');
    expect(executeStatusScript(script, { OUTCOME: outcome, FAILING: failing, RUN_STATE: reported })).toBe(`state=${state}\n`);
  });

  it.each([
    { result: 'success', state: 'success', expected: 'success' },
    { result: 'failure', state: 'failure', expected: 'failure' },
    { result: 'cancelled', state: 'success', expected: 'error' },
    { result: 'failure', state: 'success', expected: 'error' },
    { result: 'skipped', state: '', expected: 'error' },
  ])('finalizes $result / $state without retaining a cancelled success', ({ result, state, expected }) => {
    const script = readWorkflow('purchase-prod-smoke.yml').jobs['status-finish']?.steps.find((step) => step.name === 'Resolve the terminal commit status')?.run;
    if (script === undefined) throw new Error('terminal status resolver missing');
    expect(executeStatusScript(script, { JOB_RESULT: result, RUN_STATE: state })).toBe(`state=${expected}\n`);
  });

  it.each([
    { state: 'pending', description: 'Purchase running', previous: '9', writes: true },
    { state: 'success', description: 'Purchase passed', previous: '9', writes: true },
    { state: 'failure', description: 'Purchase application failed', previous: '9', writes: true },
    { state: 'error', description: 'Purchase inconclusive', previous: '9', writes: true },
    { state: 'success', description: 'Purchase passed', previous: '11', writes: false },
  ])('publishes $state and preserves a newer run ($previous)', ({ state, description, previous, writes }) => {
    const script = readStatusAction().runs.steps[0]?.run;
    if (script === undefined) throw new Error('status action missing');
    const directory = mkdtempSync(join(tmpdir(), 'purchase-status-api-'));
    try {
      const bin = join(directory, 'bin');
      mkdirSync(bin);
      const payload = join(directory, 'payload');
      writeFileSync(join(bin, 'gh'), `#!/bin/bash
if [ "$2" = --method ]; then printf '%s\\n' "$@" > "$STATUS_PAYLOAD"; else
  printf '{"statuses":[{"context":"purchase-after-deploy","target_url":"https://github.example.test/owner/repo/actions/runs/%s"}]}' "$PREVIOUS_RUN"
fi
`, { mode: 0o755 });
      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
        encoding: 'utf8', timeout: 15_000,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, STATUS_PAYLOAD: payload,
          PREVIOUS_RUN: previous, PURCHASE_STATUS_SHA: 'b'.repeat(40), PURCHASE_STATUS_STATE: state,
          REPOSITORY: 'owner/repo', SOURCE_RUN: '10', SERVER_URL: 'https://github.example.test' },
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      if (writes) {
        const posted = readFileSync(payload, 'utf8');
        expect(posted).toContain(`repos/owner/repo/statuses/${'b'.repeat(40)}`);
        expect(posted).toContain('context=purchase-after-deploy');
        expect(posted).toContain(`state=${state}`);
        expect(posted).toContain(`description=${description}`);
        expect(posted).toContain('target_url=https://github.example.test/owner/repo/actions/runs/10');
      } else {
        expect(result.stdout).toContain('a newer purchase run');
        expect(() => readFileSync(payload)).toThrow();
      }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('runs production purchases after production deploys, daily and on demand', () => {
    const workflow = readWorkflow('purchase-prod-smoke.yml');
    expect(workflow.on).toMatchObject({
      workflow_run: { workflows: ['prod-smoke'], types: ['completed'], branches: ['main'] },
      schedule: [{ cron: '37 3 * * *' }],
      workflow_dispatch: { inputs: { base_url: {}, expected_sha: {} } },
    });
    expect(workflow.permissions).toEqual({ contents: 'read', actions: 'read' });
    const job = workflow.jobs['smoke'];
    if (job === undefined) throw new Error('production job missing');
    expect(job.concurrency?.['cancel-in-progress']).toBe(false);
    expect(job['timeout-minutes']).toBe(25);
    expect(workflow.on).not.toHaveProperty('deployment_status');
    expect(JSON.stringify(workflow)).not.toContain('deployment_status');
    const purchase = job.steps.find((step) => step.name === 'Run the production purchase smoke');
    if (purchase === undefined) throw new Error('production purchase step missing');
    expect(purchase.env).toMatchObject({
      PURCHASE_E2E_ENVIRONMENT: 'production',
      PURCHASE_E2E_PRODUCTION_SHOP_KEY: '${{ secrets.PURCHASE_E2E_PRODUCTION_SHOP_KEY }}',
      PURCHASE_E2E_PRODUCTION_STRIPE_KEY: '${{ secrets.PURCHASE_E2E_PRODUCTION_STRIPE_KEY }}',
      PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY: '${{ secrets.PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY }}',
    });
    for (const step of job.steps.slice(0, job.steps.indexOf(purchase))) {
      expect(step.env ?? {}).not.toHaveProperty('PURCHASE_E2E_PRODUCTION_SHOP_KEY');
      expect(step.env ?? {}).not.toHaveProperty('PURCHASE_E2E_PRODUCTION_STRIPE_KEY');
      expect(step.env ?? {}).not.toHaveProperty('PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY');
    }
    expect(job.steps.find((step) => step.name === 'Verify the served commit belongs to main')).toBeDefined();
    expect(JSON.stringify(workflow)).not.toMatch(/ALERT_|alert-gate|alert-sms|skip_alert|inventory|WAIT_CHECKED/);
  });

  it('keeps the base smoke concurrency separate from every purchase job and pending slot', () => {
    const base = parse(spawnSync('git', ['show', 'origin/staging:.github/workflows/prod-smoke.yml'], {
      cwd: join(import.meta.dirname, '..', '..'), encoding: 'utf8',
    }).stdout);
    expect(readWorkflow('prod-smoke.yml').jobs['smoke']?.concurrency).toEqual(workflowSchema.parse(base).jobs['smoke']?.concurrency);
    for (const job of Object.values(readWorkflow('purchase-prod-smoke.yml').jobs)) {
      expect(job.concurrency?.group ?? '').not.toMatch(/['"]prod-smoke['"]/);
    }
  });

  it.each(['true', 'false'])('rejects a foreign manual host even when status readiness is %s', (ready) => {
    const job = readWorkflow('purchase-prod-smoke.yml').jobs['smoke'];
    const target = job?.steps.find(({ id }) => id === 'target');
    if (target?.run === undefined) throw new Error('target missing');
    const directory = mkdtempSync(join(tmpdir(), 'purchase-manual-'));
    try {
      const output = join(directory, 'output');
      const run = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', target.run], {
        encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output, EVENT_NAME: 'workflow_dispatch',
          PROD_BASE_URL: 'https://acme.example.test', DISPATCH_BASE_URL: 'https://foreign.example.test', STATUS_READY: ready, PROBE_FAILED: 'false' },
      });
      expect(run.status).toBe(1);
      expect(readFileSync(output, 'utf8')).toBe('failing=configuration\n');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it.each(['idle', 'busy', 'timeout', 'runs-error', 'jobs-error', 'invalid-runs', 'invalid-jobs', 'transient-runs', 'transient-jobs', 'read-timeout'])(
    'waits for the real basic smoke job and fails closed on %s', (mode) => {
      const job = readWorkflow('purchase-prod-smoke.yml').jobs['smoke'];
      const wait = job?.steps.find(({ id }) => id === 'fixture-idle');
      if (wait?.run === undefined) throw new Error('fixture wait missing');
      const steps = job?.steps ?? [];
      expect(steps.indexOf(wait)).toBeLessThan(steps.findIndex(({ id }) => id === 'alias'));
      expect(steps.indexOf(wait)).toBeGreaterThan(steps.findIndex(({ run }) => run === 'pnpm install --frozen-lockfile'));
      expect(wait.env).toEqual({ GH_TOKEN: '${{ github.token }}', REPOSITORY: '${{ github.repository }}' });
      const directory = mkdtempSync(join(tmpdir(), 'purchase-idle-'));
      try {
        const bin = join(directory, 'bin'); mkdirSync(bin);
        writeFileSync(join(bin, 'gh'), `#!/bin/bash
echo "$*" >> "$READS_FILE"
if [ "$MODE" = read-timeout ]; then echo 1600 > "$CLOCK_FILE"; exit 124; fi
case "$*" in
  *prod-smoke.yml/runs*)
    if [ "$MODE" = transient-runs ] && [ ! -f "$TRANSIENT_FILE" ]; then touch "$TRANSIENT_FILE"; exit 7; fi
    if [ "$MODE" = runs-error ]; then exit 7; fi
    if [ "$MODE" = invalid-runs ]; then echo '{}'; else echo '[{"workflow_runs":[{"id":11,"status":"in_progress"}]}]'; fi ;;
  */jobs*)
    if [ "$MODE" = transient-jobs ] && [ ! -f "$TRANSIENT_FILE" ]; then touch "$TRANSIENT_FILE"; echo '[{"jobs":"invalid"}]'; exit 0; fi
    if [ "$MODE" = jobs-error ]; then exit 7; fi
    if [ "$MODE" = invalid-jobs ]; then echo '{}'; exit 0; fi
    count=$(cat "$CALLS_FILE"); echo "$((count + 1))" > "$CALLS_FILE"
    state=completed
    if [ "$MODE" = timeout ] || { [ "$MODE" = busy ] && [ "$count" -lt 2 ]; }; then state=queued; fi
    printf '[{"jobs":[{"name":"probe","status":"in_progress"},{"name":"smoke","status":"%s"}]}]' "$state" ;;
  *) exit 8 ;;
esac
`, { mode: 0o755 });
        writeFileSync(join(bin, 'date'), '#!/bin/bash\ncat "$CLOCK_FILE"\n', { mode: 0o755 });
        writeFileSync(join(bin, 'sleep'), '#!/bin/bash\nclock=$(cat "$CLOCK_FILE"); echo "$((clock + ${1:-15}))" > "$CLOCK_FILE"\n', { mode: 0o755 });
        writeFileSync(join(bin, 'timeout'), '#!/bin/bash\nshift\nexec "$@"\n', { mode: 0o755 });
        const output = join(directory, 'output'); const clock = join(directory, 'clock'); const calls = join(directory, 'calls');
        writeFileSync(clock, '1000'); writeFileSync(calls, '0');
        const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', wait.run], {
          encoding: 'utf8', timeout: 15_000, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, MODE: mode,
            GITHUB_OUTPUT: output, CLOCK_FILE: clock, CALLS_FILE: calls, REPOSITORY: 'owner/repo', READS_FILE: join(directory, 'reads'), TRANSIENT_FILE: join(directory, 'transient') },
        });
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(['idle', 'busy', 'transient-runs', 'transient-jobs'].includes(mode) ? 0 : 1);
        if (mode === 'busy') expect(readFileSync(calls, 'utf8')).toBe('3\n');
        const reads = readFileSync(join(directory, 'reads'), 'utf8').trim().split('\n');
        if (mode === 'runs-error' || mode === 'invalid-runs') expect(reads).toHaveLength(3);
        if (mode === 'jobs-error' || mode === 'invalid-jobs') expect(reads.filter((line) => line.includes('/jobs'))).toHaveLength(3);
        if (mode === 'transient-runs') expect(reads.filter((line) => line.includes('status=in_progress'))).toHaveLength(2);
        if (mode === 'transient-jobs') expect(reads.filter((line) => line.includes('/jobs'))).toHaveLength(2);
        if (result.status !== 0) {
          expect(result.stdout).toContain('no purchase started; commit status was not published');
          expect(readFileSync(output, 'utf8')).toBe('failing=fixture-idle\n');
          expect(result.stdout).toContain(['timeout', 'read-timeout'].includes(mode) ? 'timed out waiting for prod-smoke' : 'API unavailable or unreadable after three reads');
        }
      } finally { rmSync(directory, { recursive: true, force: true }); }
    });

  it('keeps the staging purchase workflow disabled until the exact-head owner approval is recorded', () => {
    const workflow = readWorkflow('staging-purchase-e2e.yml');
    const job = workflow.jobs['purchase'];
    if (job === undefined) throw new Error('staging job missing');
    expect(job.if).toBe('${{ false }}');
    const purchase = job.steps.find((step) => step.name === 'Run the staging purchase smoke after owner approval');
    if (purchase === undefined) throw new Error('staging purchase step missing');
    expect(purchase.env).not.toHaveProperty('VERCEL_AUTOMATION_BYPASS_SECRET');
    expect(job.env?.['PURCHASE_E2E_STAGING_HOST']).toBe('${{ vars.STAGING_HOST }}');
  });

  it.each(['purchase-prod-smoke.yml', 'staging-purchase-e2e.yml', 'prod-smoke.yml'])('pins actions and parses every shell step in %s', (name) => {
    const workflow = readWorkflow(name);
    expect(workflow.on).not.toHaveProperty('pull_request');
    expect(workflow.on).not.toHaveProperty('pull_request_target');
    for (const job of Object.values(workflow.jobs)) {
      for (const step of job.steps) {
        if (step.uses !== undefined && !step.uses.startsWith('./')) expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
        if (step.run !== undefined) {
          const parsed = spawnSync('bash', ['-n'], { input: step.run, encoding: 'utf8' });
          expect(parsed.stderr, step.name).toBe('');
          expect(parsed.status, step.name).toBe(0);
        }
      }
    }
  });

  it('only accepts a same-repository main smoke marker and never retries an application failure', () => {
    const workflow = readWorkflow('purchase-prod-smoke.yml');
    expect(workflow.jobs['probe']?.if).toContain("github.event.workflow_run.head_repository.full_name == github.repository");
    expect(workflow.jobs['probe']?.if).toContain("github.event.workflow_run.event != 'pull_request'");
    const job = workflow.jobs['smoke'];
    expect(job?.if).toContain("github.ref == 'refs/heads/main'");
    const checkout = job?.steps.find((step) => step.with?.['ref'] === '${{ steps.target.outputs.expected_sha }}');
    expect(checkout?.with?.['persist-credentials']).toBe(false);
    const purchase = job?.steps.find((step) => step.name === 'Run the production purchase smoke');
    expect(purchase?.run).toContain('[ "$status" = 3 ]');
    expect(purchase?.run).toContain('[ "$outcome" = inconclusive ]');
    expect(purchase?.run).toContain('provider-unavailable');
  });

  it('records a served cluster SHA before reseeding without changing the reseed outcome', () => {
    const smoke = readWorkflow('prod-smoke.yml').jobs['smoke'];
    const marker = smoke?.steps.findIndex((step) => step.name === 'Record the served cluster deployment for purchase checks');
    const reseed = smoke?.steps.findIndex((step) => step.name === 'Reseed the smoke tenant');
    expect(marker).toBeGreaterThan(-1);
    expect(reseed).toBeGreaterThan(marker ?? -1);
    expect(smoke?.steps[marker ?? -1]?.['continue-on-error']).toBe(true);
    expect(smoke?.steps[marker ?? -1]?.if).toContain("steps.target.outputs.production == 'true'");
    expect(readWorkflow('purchase-prod-smoke.yml').jobs['probe']?.if).not.toContain("conclusion == 'success'");
  });

  it.each([
    { previous: 'a'.repeat(40), due: false, marker: true, active: false, fail: false },
    { previous: 'b'.repeat(40), due: true, marker: true, active: false, fail: false },
    { previous: 'none', due: true, marker: true, active: false, fail: false },
    { previous: 'invalid', due: null, marker: true, active: false, fail: false },
    { previous: 'none', due: true, marker: false, active: false, fail: false },
    { previous: 'none', due: false, marker: false, active: true, fail: false },
    { previous: 'a'.repeat(40), due: false, marker: false, active: false, fail: false },
    { previous: 'none', due: null, marker: false, active: false, fail: true },
  ])('deduplicates and retries an unattempted deployment ($previous / $marker / $active / $fail)', ({ previous, due, marker, active, fail }) => {
    const script = readWorkflow('purchase-prod-smoke.yml').jobs['probe']?.steps[0]?.run;
    if (script === undefined) throw new Error('cluster probe missing');
    const directory = mkdtempSync(join(tmpdir(), 'purchase-cluster-'));
    try {
      const bin = join(directory, 'bin');
      mkdirSync(bin);
      const output = join(directory, 'output');
      writeFileSync(join(bin, 'gh'), `#!/bin/bash
if [ "$FAIL_PROBE" = true ]; then exit 7; fi
case "$2" in
  */runs/*/artifacts*)
    if [ "$HAS_MARKER" = true ]; then printf '{"artifacts":[{"expired":false,"name":"prod-smoke-cluster-target-%s"}]}' "$TARGET_SHA";
    else printf '{"artifacts":[]}'; fi ;;
  */workflows/purchase-prod-smoke.yml/runs*)
    if [ "$ACTIVE_RUN" = true ]; then printf '{"workflow_runs":[{"id":11,"head_branch":"main","status":"in_progress"},{"id":12,"head_branch":"main","status":"queued"}]}';
    else printf '{"workflow_runs":[{"id":11,"head_branch":"main","status":"in_progress"}]}'; fi ;;
  */artifacts?name=purchase-cluster-attempt*)
    if [ "$LAST_SHA" = none ]; then printf '{"artifacts":[]}'; else
      printf '{"artifacts":[{"id":42,"expired":false,"created_at":"2026-12-01T00:00:00Z","workflow_run":{"head_branch":"main","head_repository_id":17}}]}'
    fi ;;
  */artifacts/42/zip) printf zip ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 });
      writeFileSync(join(bin, 'unzip'), '#!/bin/bash\nprintf "%s" "$LAST_SHA"\n', { mode: 0o755 });
      writeFileSync(join(bin, 'curl'), '#!/bin/bash\nprintf \'{"data":{"sha":"%s"}}\' "$TARGET_SHA"\n', { mode: 0o755 });
      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
        cwd: directory, encoding: 'utf8', timeout: 15_000,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, LAST_SHA: previous,
          TARGET_SHA: 'a'.repeat(40), REPOSITORY: 'owner/repo', REPOSITORY_ID: '17', SOURCE_RUN: '10',
          PROD_BASE_URL: 'https://acme.example.test', CURRENT_RUN: '11', CLUSTER_DELIVERY: 'cluster', HAS_MARKER: String(marker), ACTIVE_RUN: String(active), FAIL_PROBE: String(fail),
          GITHUB_OUTPUT: output, RUNNER_TEMP: directory },
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(fail ? 7 : due === null ? 1 : 0);
      if (due !== null) expect(readFileSync(output, 'utf8')).toContain(`due=${due}`);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('rechecks the attempt marker inside the purchase lock after two probes found the same SHA due', () => {
    const job = readWorkflow('purchase-prod-smoke.yml').jobs['smoke'];
    const step = job?.steps[0];
    if (step?.id !== 'deduplicate' || step.run === undefined) throw new Error('locked deduplication missing');
    expect(job?.concurrency?.group).toContain('purchase-prod-smoke');
    for (const candidate of job?.steps ?? []) {
      if (candidate.if?.includes('always()') || candidate.id === 'deduplicate') {
        if (candidate.run !== undefined) expect(candidate['working-directory']).toBe('.');
      }
    }
    const directory = mkdtempSync(join(tmpdir(), 'purchase-deduplicate-'));
    try {
      const bin = join(directory, 'bin'); mkdirSync(bin);
      writeFileSync(join(bin, 'gh'), `#!/bin/bash
case "$2" in
  */artifacts[?]*) printf '{"artifacts":[{"id":42,"expired":false,"created_at":"2026-12-01T00:00:00Z","workflow_run":{"head_branch":"main","head_repository_id":17}}]}' ;;
  */zip) echo zip ;;
  *) exit 8 ;;
esac
`, { mode: 0o755 });
      writeFileSync(join(bin, 'unzip'), '#!/bin/bash\ncat "$MARKER_FILE"\n', { mode: 0o755 });
      writeFileSync(join(bin, 'timeout'), '#!/bin/bash\nshift\nexec "$@"\n', { mode: 0o755 });
      const marker = join(directory, 'marker');
      const execute = () => executeStatusScript(step.run ?? '', { PATH: `${bin}:${process.env.PATH ?? ''}`, MARKER_FILE: marker,
        EXPECTED_SHA: 'a'.repeat(40), REPOSITORY: 'owner/repo', REPOSITORY_ID: '17', RUNNER_TEMP: directory });
      writeFileSync(marker, 'b'.repeat(40));
      expect(execute()).toBe('skip=false\n');
      writeFileSync(marker, 'a'.repeat(40));
      expect(execute()).toBe('skip=false\nskip=true\n');
      const context = { github: { event_name: 'workflow_run' }, needs: { probe: { result: 'success' }, 'status-start': { result: 'success', outputs: { matched: 'true' } } },
        steps: { deduplicate: { outputs: { skip: 'true' } }, alias: { outputs: { matched: 'true' } }, smoke: { outputs: {} } } };
      for (const candidate of job?.steps ?? []) {
        if (candidate.run?.includes('pnpm run e2e:purchase:remote') || candidate.name === 'Record the cluster purchase attempt') {
          expect(evaluate(candidate.if ?? '', context)).toBe(false);
        }
      }
      const collector = job?.steps.find(({ id }) => id === 'failures')?.run;
      if (collector === undefined) throw new Error('collector missing');
      expect(executeStatusScript(collector, { DUPLICATE: 'true' })).toBe('failing=\n');
      expect(JSON.stringify(job)).not.toContain('alert');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it.each(['metadata', 'archive', 'sha', 'exhausted'])('retries locked marker %s reads and leaves exhausted reads unmeasured', (failure) => {
    const job = readWorkflow('purchase-prod-smoke.yml').jobs['smoke'];
    const script = job?.steps.find(({ id }) => id === 'deduplicate')?.run;
    if (script === undefined) throw new Error('deduplication missing');
    const directory = mkdtempSync(join(tmpdir(), 'purchase-dedup-retry-'));
    try {
      const bin = join(directory, 'bin'); mkdirSync(bin);
      const count = join(directory, 'count'); writeFileSync(count, '0');
      const output = join(directory, 'output'); writeFileSync(output, '');
      writeFileSync(join(bin, 'timeout'), '#!/bin/bash\nshift\nexec "$@"\n', { mode: 0o755 });
      writeFileSync(join(bin, 'sleep'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
      writeFileSync(join(bin, 'gh'), `#!/bin/bash
case "$2" in
  */artifacts[?]*)
    count=$(cat "$COUNT_FILE")
    count=$((count + 1))
    printf '%s' "$count" > "$COUNT_FILE"
    if [ "$FAILURE" = exhausted ] || { [ "$FAILURE" = metadata ] && [ "$count" -lt 3 ]; }; then exit 8; fi
    printf '{"artifacts":[{"id":42,"expired":false,"created_at":"2026-12-01T00:00:00Z","workflow_run":{"head_branch":"main","head_repository_id":17}}]}' ;;
  */zip)
    if [ "$FAILURE" = archive ] && [ "$(cat "$COUNT_FILE")" -lt 3 ]; then exit 8; fi
    echo zip ;;
  *) exit 8 ;;
esac
`, { mode: 0o755 });
      writeFileSync(join(bin, 'unzip'), `#!/bin/bash
if [ "$FAILURE" = sha ] && [ "$(cat "$COUNT_FILE")" -lt 3 ]; then echo unreadable; else printf '%s' "$EXPECTED_SHA"; fi
`, { mode: 0o755 });
      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
        cwd: directory, encoding: 'utf8', timeout: 15_000,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, COUNT_FILE: count, FAILURE: failure,
          EXPECTED_SHA: 'a'.repeat(40), REPOSITORY: 'owner/repo', REPOSITORY_ID: '17', RUNNER_TEMP: directory, GITHUB_OUTPUT: output },
      });
      expect(result.error).toBeUndefined();
      expect(readFileSync(count, 'utf8')).toBe('3');
      expect(result.status, result.stderr).toBe(failure === 'exhausted' ? 1 : 0);
      expect(readFileSync(output, 'utf8')).toBe(failure === 'exhausted' ? 'skip=false\n' : 'skip=false\nskip=true\n');
      if (failure === 'exhausted') {
        expect(result.stdout).toContain('deployment-marker: API unavailable or unreadable after three reads; no purchase started; next run may measure this SHA');
        const context = { github: { event_name: 'workflow_run' }, needs: { probe: { outputs: { expected_sha: 'a'.repeat(40) } } },
          steps: { smoke: { outputs: { attempted: '' } }, deduplicate: { outcome: 'failure', outputs: { skip: 'false' } } } };
        for (const step of job?.steps ?? []) {
          if (step.name === 'Write the cluster purchase target' || step.name === 'Record the cluster purchase attempt') expect(evaluate(step.if ?? '', context)).toBe(false);
        }
      }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('keeps the database fixture helper out of the production TypeScript inputs', () => {
    const config = z.object({ exclude: z.array(z.string()) }).parse(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'tsconfig.docker.json'), 'utf8')));
    expect(config.exclude).toContain('**/test/**');
    expect(readFileSync(join(import.meta.dirname, '..', 'apps/server/src/purchase-smoke.test.ts'), 'utf8')).toContain('#adapters/db/test/purchase-smoke-fixture.js');
    expect(() => readFileSync(join(import.meta.dirname, '..', 'adapters/db/testing/purchase-smoke-fixture.ts'))).toThrow();
  });

  it.each([
    { first: 0, calls: 1, outcome: 'passed' },
    { first: 1, calls: 1, outcome: 'failed' },
    { first: 2, calls: 1, outcome: 'failed' },
    { first: 124, calls: 1, outcome: 'failed' },
    { first: 3, calls: 1, outcome: 'inconclusive' },
    { first: 4, calls: 1, outcome: 'inconclusive' },
  ])('executes one purchase measurement for exit $first', ({ first, calls, outcome }) => {
    const script = readWorkflow('purchase-prod-smoke.yml').jobs['smoke']?.steps.find((step) => step.name === 'Run the production purchase smoke')?.run;
    if (script === undefined) throw new Error('purchase script missing');
    const directory = mkdtempSync(join(tmpdir(), 'purchase-workflow-'));
    try {
      const bin = join(directory, 'bin');
      mkdirSync(bin);
      const counter = join(directory, 'calls');
      const output = join(directory, 'output');
      const runIds = join(directory, 'run-ids');
      writeFileSync(counter, '0');
      writeFileSync(join(bin, 'sleep'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
      writeFileSync(join(bin, 'timeout'), '#!/bin/bash\nshift 3\nexec "$@"\n', { mode: 0o755 });
      writeFileSync(join(bin, 'pnpm'), `#!/bin/bash
count=$(cat "$COUNTER_FILE")
count=$((count + 1))
printf '%s' "$count" > "$COUNTER_FILE"
printf '%s\\n' "$PURCHASE_E2E_RUN_ID" >> "$RUN_IDS_FILE"
status="$FIRST_STATUS"
if [ "$count" -gt 1 ]; then exit 99; fi
case "$status" in
  0) echo 'purchase-e2e: STATUS success'; echo 'purchase-e2e: RESULT passed' ;;
  3) echo 'purchase-e2e: FAIL failing=cleanup'; echo 'purchase-e2e: STATUS error'; echo 'purchase-e2e: INCONCLUSIVE provider'; echo 'purchase-e2e: RESULT inconclusive' ;;
  4) echo 'purchase-e2e: FAIL failing=target-final'; echo 'purchase-e2e: STATUS error'; echo 'purchase-e2e: INCONCLUSIVE deployment'; echo 'purchase-e2e: RESULT inconclusive' ;;
  *) echo 'purchase-e2e: FAIL failing=preflight'; echo 'purchase-e2e: STATUS failure'; echo 'purchase-e2e: RESULT failed' ;;
esac
exit "$status"
`, { mode: 0o755 });
      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
        cwd: directory, encoding: 'utf8', timeout: 15_000,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, COUNTER_FILE: counter,
          GITHUB_OUTPUT: output, FIRST_STATUS: String(first), PURCHASE_E2E_RUN_ID: 'test-run',
          RUN_IDS_FILE: runIds },
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(counter, 'utf8')).toBe(String(calls));
      expect(readFileSync(runIds, 'utf8').trim().split('\n')).toEqual(Array.from({ length: calls }, () => 'test-run'));
      const recorded = readFileSync(output, 'utf8');
      expect(recorded).toContain(`outcome=${outcome}`);
      expect(recorded).toContain(`failed=${outcome !== 'passed'}`);
      if (outcome === 'inconclusive') expect(recorded).toContain(`failing=${first === 4 ? 'deployment-changed' : 'provider-unavailable'}`);
      if (first === 124) expect(recorded).toContain('failing=runner-timeout');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});

const outputValues = (value: string): Record<string, string> => Object.fromEntries(value.trim().split('\n').filter(Boolean).map((line) => {
  const separator = line.indexOf('=');
  return [line.slice(0, separator), line.slice(separator + 1)];
}));

const writeWorkflowStubs = (directory: string) => {
  const bin = join(directory, 'bin');
  mkdirSync(bin);
  writeFileSync(join(directory, 'clock'), '0');
  writeFileSync(join(bin, 'date'), '#!/bin/bash\nclock=$(cat "$CLOCK_FILE")\necho "$clock"\necho "$((clock + 60))" > "$CLOCK_FILE"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'sleep'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(bin, 'timeout'), '#!/bin/bash\nshift 3\nexec "$@"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'curl'), '#!/bin/bash\nif [ "$HEALTH_MODE" = error ]; then exit 7; fi\nprintf \'{"data":{"sha":"%s"}}\' "$HEALTH_SHA"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'gh'), `#!/bin/bash
case "$2" in
  */compare/*) printf '{"status":"%s"}' "$COMPARE_STATUS" ;;
  */attempts/*/jobs*) cat "$JOBS_FILE" ;;
  */commits/*/status) printf '{"statuses":[{"context":"purchase-after-deploy","state":"%s","target_url":"https://github.example.test/owner/repo/actions/runs/9"}]}' "$(cat "$STATE_FILE")" ;;
  --method)
    for value in "$@"; do case "$value" in state=*) echo "${'${value#state=}'}" >> "$WRITES_FILE"; echo "${'${value#state=}'}" > "$STATE_FILE" ;; esac; done ;;
  *) exit 8 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(bin, 'pnpm'), `#!/bin/bash
echo attempted >> "$PURCHASES_FILE"
echo '  [ok] target (1ms)'
echo 'purchase-e2e: STATUS success'
echo 'purchase-e2e: RESULT passed'
`, { mode: 0o755 });
  return bin;
};

describe('purchase workflow execution', () => {
  it.each(['matched', 'mismatched', 'displaced', 'start-error', 'non-main', 'alias-drift', 'cancelled-after-start'] as const)(
    'executes target, purchase and status publication for %s', (scenario) => {
      const directory = mkdtempSync(join(tmpdir(), 'purchase-path-'));
      try {
        const bin = writeWorkflowStubs(directory);
        const sha = 'a'.repeat(40);
        const workflow = readWorkflow('purchase-prod-smoke.yml');
        const start = workflow.jobs['status-start'];
        const smoke = workflow.jobs['smoke'];
        const observer = workflow.jobs['purchase-progress'];
        const progress = workflow.jobs['status-progress'];
        const finish = workflow.jobs['status-finish'];
        if (start === undefined || smoke === undefined || observer === undefined || progress === undefined || finish === undefined) throw new Error('purchase jobs missing');
        const steps: Record<string, { outputs: Record<string, string>; outcome: string }> = {};
        const needs: Record<string, { outputs: Record<string, string>; result: string }> = {
          probe: { result: 'skipped', outputs: { due: '' } },
        };
        for (const job of [start, smoke, observer, progress, finish]) {
          for (const step of job.steps) if (step.id !== undefined) steps[step.id] = { outputs: {}, outcome: 'skipped' };
        }
        const context = {
          github: { event_name: 'workflow_dispatch', ref: 'refs/heads/main', run_id: '10', run_attempt: '1', token: 'placeholder',
            repository: 'owner/repo', server_url: 'https://github.example.test', event: { deployment: {}, deployment_status: {} } },
          vars: { PROD_SMOKE_DELIVERY: 'cluster' }, inputs: { expected_sha: sha, base_url: '' },
          secrets: {}, env: { PROD_BASE_URL: 'https://acme.example.test', PRODUCTION_DATABASE_FINGERPRINT: '0123456789ab' },
          needs, steps, job: { status: 'success' },
        };
        const values: Record<string, string> = {
          PROD_BASE_URL: 'https://acme.example.test',
          PATH: `${bin}:${process.env.PATH ?? ''}`, CLOCK_FILE: join(directory, 'clock'),
          HEALTH_MODE: scenario === 'start-error' ? 'error' : '', HEALTH_SHA: scenario === 'mismatched' ? 'b'.repeat(40) : sha,
          COMPARE_STATUS: 'ahead', JOBS_FILE: join(directory, 'jobs'), STATE_FILE: join(directory, 'state'),
          WRITES_FILE: join(directory, 'writes'), PURCHASES_FILE: join(directory, 'purchases'), GITHUB_STEP_SUMMARY: join(directory, 'summary'),
        };
        writeFileSync(values['STATE_FILE'] ?? '', 'success');
        writeFileSync(values['WRITES_FILE'] ?? '', '');
        writeFileSync(values['PURCHASES_FILE'] ?? '', '');
        mkdirSync(join(directory, 'app'));
        let sequence = 0;
        const execute = (step: z.output<typeof stepSchema>, extra: Record<string, string> = {}) => {
          if (step.run === undefined) throw new Error('executable step missing');
          const output = join(directory, `output-${String(++sequence)}`);
          writeFileSync(output, '');
          const mapped = Object.fromEntries(Object.entries(step.env ?? {}).map(([name, value]) => [name,
            value.replace(/\$\{\{\s*([\s\S]*?)\s*\}\}/g, (_match, expression: string) => String(evaluate(expression, context) ?? ''))]));
          const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run], {
            cwd: directory, encoding: 'utf8', timeout: 15_000,
            env: { ...process.env, ...mapped, ...values, ...extra, GITHUB_OUTPUT: output },
          });
          expect(result.error).toBeUndefined();
          const outputs = outputValues(readFileSync(output, 'utf8'));
          if (step.id !== undefined) steps[step.id] = { outputs, outcome: result.status === 0 ? 'success' : 'failure' };
          return { ...result, outputs };
        };
        const named = (name: string) => {
          const step = smoke.steps.find((candidate) => candidate.name === name);
          if (step === undefined) throw new Error(`missing step ${name}`);
          return step;
        };
        expect(evaluate(start.if ?? '', context)).toBe(true);
        const target = execute(start.steps[0] ?? {});
        needs['status-start'] = { result: target.status === 0 ? 'success' : 'failure', outputs: target.outputs };
        if (scenario === 'mismatched' || scenario === 'start-error') {
          expect(target.status).toBe(1);
          expect(target.outputs['sha']).toBeUndefined();
        } else expect(target.outputs['sha']).toBe(sha);
        expect(readFileSync(values['WRITES_FILE'] ?? '', 'utf8')).toBe('');
        let jobResult = scenario === 'displaced' ? 'cancelled' : 'success';
        expect(evaluate(smoke.if ?? '', context)).toBe(true);
        if (scenario !== 'displaced') {
          const resolved = execute(named('Resolve the deployment under test'));
          if (resolved.status !== 0) jobResult = 'failure';
          else {
            values['COMPARE_STATUS'] = scenario === 'non-main' ? 'behind' : 'ahead';
            const member = execute(named('Verify the served commit belongs to main'));
            if (member.status !== 0) jobResult = 'failure';
            else {
              values['HEALTH_SHA'] = scenario === 'alias-drift' ? 'b'.repeat(40) : sha;
              execute(named('Verify the deployment still serves the expected commit'));
              const purchase = named('Run the production purchase smoke');
              if (evaluate(purchase.if ?? '', context)) execute(purchase);
            }
          }
          context.job.status = jobResult;
          const collected = execute(named('Collect the failing checks'));
          if (collected.outputs['failing']) jobResult = 'failure';
          execute(named('Classify the commit status'));
          const log = join(directory, 'purchase-e2e.log');
          if (steps['smoke']?.outputs['attempted'] === 'true') writeFileSync(join(directory, 'app', 'purchase-e2e.log'), readFileSync(log));
          execute(named('Summarize the purchase checks'));
        }
        if (scenario === 'cancelled-after-start') jobResult = 'cancelled';
        const attempted = steps['smoke']?.outputs['attempted'] === 'true';
        needs['smoke'] = { result: jobResult, outputs: { attempted: String(attempted), status_state: steps['status-result']?.outputs['state'] ?? '' } };
        const execution = attempted
          ? { name: 'Run the production purchase smoke', started_at: '2026-12-01T00:00:00Z', status: scenario === 'cancelled-after-start' ? 'in_progress' : 'completed', conclusion: scenario === 'cancelled-after-start' ? null : 'success' }
          : { name: 'Run the production purchase smoke', started_at: null, status: 'completed', conclusion: 'skipped' };
        writeFileSync(values['JOBS_FILE'] ?? '', JSON.stringify({ jobs: [{ name: 'smoke', status: 'completed', steps: [execution] }] }));
        let started = 'false';
        if (evaluate(observer.if ?? '', context)) started = execute(observer.steps[0] ?? {}).outputs['started'] ?? '';
        needs['purchase-progress'] = { result: 'success', outputs: { started } };
        const publish = (state: string) => {
          const action = readStatusAction().runs.steps[0];
          if (action === undefined) throw new Error('status action missing');
          return execute({ ...action, env: {} }, { PURCHASE_STATUS_SHA: sha, PURCHASE_STATUS_STATE: state,
            REPOSITORY: 'owner/repo', SOURCE_RUN: '10', SERVER_URL: 'https://github.example.test' });
        };
        if (evaluate(progress.if ?? '', context)) expect(publish('pending').status).toBe(0);
        if (evaluate(finish.if ?? '', context)) {
          const terminal = finish.steps.find((step) => step.name === 'Resolve the terminal commit status');
          if (terminal === undefined) throw new Error('terminal resolver missing');
          const resolved = execute(terminal);
          expect(publish(resolved.outputs['state'] ?? '').status).toBe(0);
        }
        expect(attempted).toBe(scenario === 'matched' || scenario === 'cancelled-after-start');
        expect(readFileSync(values['WRITES_FILE'] ?? '', 'utf8')).toBe(scenario === 'matched' ? 'pending\nsuccess\n'
          : scenario === 'cancelled-after-start' ? 'pending\nerror\n' : '');
        expect(readFileSync(values['STATE_FILE'] ?? '', 'utf8').trim()).toBe(scenario === 'cancelled-after-start' ? 'error' : 'success');
        expect(readFileSync(values['PURCHASES_FILE'] ?? '', 'utf8')).toBe(attempted ? 'attempted\n' : '');
        if (scenario !== 'displaced') {
          const summary = readFileSync(values['GITHUB_STEP_SUMMARY'] ?? '', 'utf8');
          expect(summary).toContain('Production purchase smoke');
          if (scenario === 'alias-drift') expect(summary).toContain('deployment-alias');
          if (scenario === 'matched') expect(summary).toContain('- [ok] target');
        }
      } finally { rmSync(directory, { recursive: true, force: true }); }
    },
  );

  it.each([false, true])('retries the status read and rechecks ownership after a failed write (%s)', (newer) => {
    const script = readStatusAction().runs.steps[0]?.run;
    if (script === undefined) throw new Error('status action missing');
    const directory = mkdtempSync(join(tmpdir(), 'purchase-status-retry-'));
    try {
      const bin = join(directory, 'bin');
      mkdirSync(bin);
      writeFileSync(join(directory, 'reads'), '0');
      writeFileSync(join(directory, 'writes'), '0');
      writeFileSync(join(bin, 'sleep'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
      writeFileSync(join(bin, 'gh'), `#!/bin/bash
if [ "$2" = --method ]; then
  count=$(cat "$WRITES_FILE"); echo "$((count + 1))" > "$WRITES_FILE"
  if [ "$NEWER_RUN" = true ]; then exit 7; fi
  exit 0
fi
count=$(cat "$READS_FILE"); count=$((count + 1)); echo "$count" > "$READS_FILE"
if [ "$count" = 1 ]; then exit 7; fi
previous=9
if [ "$count" = 3 ]; then previous=11; fi
printf '{"statuses":[{"context":"purchase-after-deploy","target_url":"https://github.example.test/owner/repo/actions/runs/%s"}]}' "$previous"
`, { mode: 0o755 });
      executeStatusScript(script, { PATH: `${bin}:${process.env.PATH ?? ''}`, READS_FILE: join(directory, 'reads'),
        WRITES_FILE: join(directory, 'writes'), NEWER_RUN: String(newer), PURCHASE_STATUS_SHA: 'a'.repeat(40), PURCHASE_STATUS_STATE: 'success',
        REPOSITORY: 'owner/repo', SOURCE_RUN: '10', SERVER_URL: 'https://github.example.test' });
      expect(readFileSync(join(directory, 'reads'), 'utf8').trim()).toBe(newer ? '3' : '2');
      expect(readFileSync(join(directory, 'writes'), 'utf8').trim()).toBe('1');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
