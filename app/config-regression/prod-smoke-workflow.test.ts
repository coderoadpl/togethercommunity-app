import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

import { API_PATHS, SCHEDULER_OPERATOR_SECRET_HEADER, SECRET_FINGERPRINT_READ_SECRET_HEADER } from '#core/contract/index.js';
import { SMOKE_TENANT_SLUG } from '#core/domain/index.js';

import { decideAlert, type AlertGateState } from '../scripts/alert-gate.js';

const stepSchema = z.object({
  name: z.string().optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  'continue-on-error': z.boolean().optional(),
  env: z.record(z.string()).optional(),
  run: z.string().optional(),
  shell: z.string().optional(),
  with: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
});
const workflowSchema = z.object({
  on: z.object({
    deployment_status: z.null(),
    schedule: z.array(z.object({ cron: z.string() })),
    workflow_dispatch: z.object({ inputs: z.record(z.unknown()) }),
  }),
  permissions: z.record(z.string()),
  jobs: z.object({
    probe: z.object({ if: z.string(), steps: z.array(stepSchema) }),
    smoke: z.object({
      if: z.string(),
      needs: z.string(),
      concurrency: z.object({ group: z.string(), 'cancel-in-progress': z.boolean() }),
      env: z.record(z.string()),
      steps: z.array(stepSchema),
    }),
  }),
});

const source = readFileSync(
  join(import.meta.dirname, '..', '..', '.github', 'workflows', 'prod-smoke.yml'),
  'utf8',
);
const rawWorkflow = z.object({
  on: z.record(z.unknown()),
  jobs: z.record(z.record(z.unknown())),
}).passthrough().parse(parse(source));
const workflow = workflowSchema.parse(rawWorkflow);

const step = (name: string) => {
  const found = [...workflow.jobs.probe.steps, ...workflow.jobs.smoke.steps]
    .find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`prod-smoke has no step named "${name}"`);
  return found;
};

const executeStep = (name: string, env: Record<string, string>, files: Record<string, string> = {}) => {
  const script = step(name).run;
  if (script === undefined) throw new Error(`prod-smoke step "${name}" runs no script`);
  const directory = mkdtempSync(join(tmpdir(), 'prod-smoke-workflow-'));
  try {
    for (const [file, content] of Object.entries(files)) writeFileSync(join(directory, file), content);
    const output = join(directory, 'github-output');
    const summary = join(directory, 'github-summary');
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const args = step(name).shell === 'bash'
      ? ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script]
      : ['-e', '-c', script];
    const result = spawnSync('bash', args, {
      cwd: directory,
      encoding: 'utf8',
      timeout: 5_000,
      env: { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...env },
    });
    if (result.error !== undefined) throw result.error;
    const written = readFileSync(output, 'utf8');
    return {
      status: result.status,
      log: `${result.stdout}${result.stderr}`,
      summary: readFileSync(summary, 'utf8'),
      written,
      outputs: Object.fromEntries(written.split('\n')
        .filter((line) => line.includes('='))
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const runStep = (name: string, env: Record<string, string>, files: Record<string, string> = {}) => {
  const result = executeStep(name, env, files);
  expect(result.status, result.log).toBe(0);
  return result.outputs;
};

const DEPLOYED_SHA = '0123456789abcdef0123456789abcdef01234567';
const TENANT_HOST = `https://${SMOKE_TENANT_SLUG}.togethercommunity.app`;

const resolveTarget = (overrides: Record<string, string>) => executeStep('Resolve the deployment under test', {
  EVENT_NAME: 'workflow_dispatch',
  DISPATCH_BASE_URL: '',
  DISPATCH_SHA: DEPLOYED_SHA,
  DEPLOYMENT_SHA: DEPLOYED_SHA,
  PROD_BASE_URL: TENANT_HOST,
  SMOKE_TENANT: SMOKE_TENANT_SLUG,
  WORKFLOW_REF: 'refs/heads/main',
  ACTIVE_DELIVERY: '',
  ...overrides,
});

const waitForAlias = (servedLines: readonly string[], event = 'workflow_dispatch', curlExit = 0) => {
  if (event === 'schedule') {
    return waitForAliasHealth(JSON.stringify({ data: { sha: servedLines.join('\n') } }), event, curlExit);
  }
  const stubs = mkdtempSync(join(tmpdir(), 'prod-smoke-stubs-'));
  try {
    const quoted = servedLines.map((line) => `'${line}'`).join(' ');
    const commands = {
      curl: '#!/bin/sh\nexit "$CURL_EXIT"\n',
      jq: `#!/bin/sh\ncat > /dev/null\nprintf '%s\\n' ${quoted}\n`,
      sleep: '#!/bin/sh\nexit 0\n',
    };
    for (const [command, content] of Object.entries(commands)) {
      writeFileSync(join(stubs, command), content);
      chmodSync(join(stubs, command), 0o755);
    }
    return executeStep('Wait for the deployment to serve the expected commit', {
      PATH: `${stubs}:${process.env.PATH ?? ''}`,
      BASE_URL: TENANT_HOST,
      EXPECTED_SHA: DEPLOYED_SHA,
      EVENT_NAME: event,
      CURL_EXIT: String(curlExit),
    });
  } finally {
    rmSync(stubs, { recursive: true, force: true });
  }
};

const waitForAliasHealth = (health: string, event = 'schedule', curlExit = 0, httpStatus = 200) => {
  const jq = spawnSync('/usr/bin/jq', ['--version'], { encoding: 'utf8' });
  if (jq.error !== undefined || jq.status !== 0) throw new Error('Alias response tests require the real /usr/bin/jq binary');
  const stubs = mkdtempSync(join(tmpdir(), 'prod-smoke-alias-health-'));
  try {
    const calls = join(stubs, 'calls');
    const sleeps = join(stubs, 'sleeps');
    writeFileSync(calls, '');
    writeFileSync(sleeps, '');
    writeFileSync(join(stubs, 'curl'), `#!/bin/sh
printf 'curl\\n' >> "$CALLS"
printf '%s' "$HEALTH"
case "$*" in *--write-out*) printf '\\n%s' "$HTTP_STATUS" ;; esac
exit "$CURL_EXIT"
`, { mode: 0o755 });
    writeFileSync(join(stubs, 'sleep'), '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$SLEEPS"\n', { mode: 0o755 });
    const result = executeStep('Wait for the deployment to serve the expected commit', {
      PATH: `${stubs}:/usr/bin:${process.env.PATH ?? ''}`,
      BASE_URL: TENANT_HOST,
      EXPECTED_SHA: DEPLOYED_SHA,
      EVENT_NAME: event,
      HEALTH: health,
      CURL_EXIT: String(curlExit),
      HTTP_STATUS: String(httpStatus),
      CALLS: calls,
      SLEEPS: sleeps,
    });
    return {
      ...result,
      requests: readFileSync(calls, 'utf8').split('\n').filter(Boolean),
      sleeps: readFileSync(sleeps, 'utf8').split('\n').filter(Boolean).map(Number),
    };
  } finally {
    rmSync(stubs, { recursive: true, force: true });
  }
};

const STATE_NAME = 'alert-gate-prod-smoke-production';
const STATE_TIME = '2026-01-02T03:04:05Z';
const PASS_TIME = '2026-01-02T03:04:06Z';
const clusterState = (overrides: Record<string, unknown> = {}) => ({
  name: STATE_NAME, expired: false, created_at: STATE_TIME, ...overrides,
});

const probeMarker = (
  artifacts: readonly Record<string, unknown>[],
  {
    sha = DEPLOYED_SHA, failures = 0, malformed = false, historySize = 0,
    states = [clusterState()], stateFailures = 0, malformedState = false,
  } = {},
) => {
  const stubs = mkdtempSync(join(tmpdir(), 'prod-smoke-marker-'));
  try {
    const calls = join(stubs, 'calls');
    writeFileSync(calls, '');
    writeFileSync(join(stubs, 'gh'), `#!/bin/bash
printf '%s\\n' "$*" >> "$CALLS"
if [[ "$*" == *"name=$STATE_NAME&"* ]]; then
  count=$(grep -cF "name=$STATE_NAME&" "$CALLS")
  if [ "$count" -le "$STATE_FAILURES" ]; then exit 1; fi
  printf '%s' "$STATES"
else
  count=$(grep -cvF "name=$STATE_NAME&" "$CALLS")
  if [ "$count" -le "$FAILURES" ]; then exit 1; fi
  printf '%s' "$ARTIFACTS"
fi
`, { mode: 0o755 });
    writeFileSync(join(stubs, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const result = executeStep('Check for a recorded cluster pass of this commit', {
      PATH: `${stubs}:${process.env.PATH ?? ''}`,
      REPOSITORY: 'owner/repo',
      REPOSITORY_ID: '123',
      EXPECTED_SHA: sha,
      FAILURES: String(failures),
      ARTIFACTS: malformed ? '{}' : JSON.stringify({ artifacts, total_count: historySize }),
      STATES: malformedState ? '{}' : JSON.stringify({ artifacts: states, total_count: historySize }),
      STATE_NAME,
      STATE_FAILURES: String(stateFailures),
      MONITOR: 'prod-smoke.yml',
      ENVIRONMENT: 'production',
      CALLS: calls,
    });
    return { ...result, calls: readFileSync(calls, 'utf8').trim().split('\n') };
  } finally {
    rmSync(stubs, { recursive: true, force: true });
  }
};

const probeHealth = (health: string, tenant = SMOKE_TENANT_SLUG, curlExit = 0) => {
  const stubs = mkdtempSync(join(tmpdir(), 'prod-smoke-health-'));
  try {
    writeFileSync(join(stubs, 'curl'), '#!/bin/sh\nprintf \'%s\' "$HEALTH"\nexit "$CURL_EXIT"\n', { mode: 0o755 });
    return executeStep('Read the canonical served commit', {
      PATH: `${stubs}:${process.env.PATH ?? ''}`,
      SMOKE_TENANT: tenant,
      HEALTH: health,
      CURL_EXIT: String(curlExit),
    });
  } finally {
    rmSync(stubs, { recursive: true, force: true });
  }
};

const clusterPass = (overrides: Record<string, unknown> = {}) => ({
  name: `prod-smoke-cluster-pass-${DEPLOYED_SHA}`,
  expired: false,
  created_at: PASS_TIME,
  workflow_run: { head_branch: 'main', head_repository_id: 123 },
  ...overrides,
});

const evaluate = (expression: string, context: Record<string, unknown>): unknown =>
  runInNewContext(expression.replace(/^\$\{\{\s*|\s*\}\}$/g, ''), {
    always: () => true,
    cancelled: () => false,
    success: () => true,
    format: (template: string, ...values: unknown[]) => template.replace(/\{(\d+)\}/g,
      (_match, index: string) => String(values[Number(index)])),
    ...context,
  });

const enabledJobs = (event: string, delivery = '', state = 'success', environment = 'Production', due = '', result = 'skipped') => {
  const context = {
    github: { event_name: event, run_id: '17', run_attempt: '2', event: { deployment_status: { state, environment } } },
    vars: { PROD_SMOKE_DELIVERY: delivery },
    needs: { probe: { result, outputs: { due } } },
  };
  const probe = evaluate(workflow.jobs.probe.if, context);
  const smoke = evaluate(workflow.jobs.smoke.if, context);
  const group = evaluate(workflow.jobs.smoke.concurrency.group, context);
  expect(group).toBe(smoke === true ? 'prod-smoke' : 'prod-smoke-skipped-17-2');
  return { probe, smoke };
};

const measureCluster = (
  previous: AlertGateState | null,
  previousConclusion: string | null,
  failing: readonly string[],
  additionalChecks: readonly string[] = [],
  event = 'schedule',
) => {
  const checks = ['health-attestation', 'public-offer', ...additionalChecks];
  const collected = runStep('Collect the failing checks', {
    RESEED_OUTCOME: 'success', RESEED_ATTEMPTED: 'true', ALIAS_CHECKED: 'true',
    ALIAS_FAILING: '', SMOKE_FAILING: failing.join(','),
  }, {
    'smoke.log': checks.map((name) => `  [${failing.includes(name) ? 'failed' : 'ok'}] ${name} (1ms)`).join('\n'),
  });
  const decision = decideAlert({
    previous, previousConclusion,
    failing: (collected['failing'] ?? '').split(',').filter(Boolean),
    checks: (collected['checks'] ?? '').split(',').filter(Boolean),
  });
  const context = {
    github: { event_name: event, ref: 'refs/heads/main' },
    vars: { PROD_SMOKE_DELIVERY: 'cluster' },
    steps: {
      target: { outputs: { production: 'true' } },
      alias: { outputs: { matched: 'true' } },
      smoke: { outcome: 'success', outputs: { failed: String(failing.length > 0) } },
      failures: { outputs: collected },
      alert: { outputs: {
        should_page: String(decision.shouldPage), recovered: String(decision.recovered), state_written: 'true',
      } },
    },
  };
  expect(evaluate(step('Gate the alert on a state change').if ?? '', context)).toBe(true);
  return {
    decision,
    marker: evaluate(step('Record the cluster pass').if ?? '', context),
    failed: evaluate(step('Fail the run on a failing smoke').if ?? '', context),
    page: evaluate(step('Send an SMS alert').if ?? '', context),
    recovery: evaluate(step('Send a recovery SMS').if ?? '', context),
  };
};

describe('prod-smoke workflow', () => {
  it.each(['', 'hosting'])('preserves successful Production provider events in delivery=%j', (delivery) => {
    expect(enabledJobs('deployment_status', delivery)).toEqual({ probe: false, smoke: true });
    expect(enabledJobs('deployment_status', delivery, 'failure')).toEqual({ probe: false, smoke: false });
    expect(enabledJobs('deployment_status', delivery, 'success', 'Preview')).toEqual({ probe: false, smoke: false });
    expect(enabledJobs('schedule', delivery)).toEqual({ probe: false, smoke: false });
    expect(enabledJobs('workflow_dispatch', delivery)).toEqual({ probe: false, smoke: true });
    for (const ref of ['refs/heads/main', 'refs/heads/feature']) {
      const target = resolveTarget({ ACTIVE_DELIVERY: delivery, DISPATCH_SHA: '', WORKFLOW_REF: ref });
      expect(target).toMatchObject({ status: 0, outputs: {
        production: 'true', delivery: 'hosting', expected_sha: '', base_url: TENANT_HOST,
      } });
    }
    expect(resolveTarget({ ACTIVE_DELIVERY: delivery, EVENT_NAME: 'deployment_status' }).outputs)
      .toMatchObject({ production: 'true', delivery: 'hosting', expected_sha: DEPLOYED_SHA, base_url: TENANT_HOST });
    const inputs = z.object({ expected_sha: z.object({ default: z.literal(''), required: z.boolean().optional() }) })
      .parse(workflow.on.workflow_dispatch.inputs);
    expect(inputs.expected_sha.required ?? false).toBe(false);
  });

  it.each(['', 'hosting'])('skips scheduled jobs before any credential can be read in delivery=%j', (delivery) => {
    for (const ref of ['refs/heads/main', 'refs/heads/feature']) {
      const context = {
        github: {
          event_name: 'schedule', ref,
          get token(): string { throw new Error('A skipped schedule read github.token'); },
        },
        vars: { PROD_SMOKE_DELIVERY: delivery },
        needs: { probe: { result: 'skipped', outputs: { due: '' } } },
        secrets: new Proxy({}, { get: () => { throw new Error('A skipped schedule read secrets'); } }),
      };
      expect(evaluate(workflow.jobs.probe.if, context)).toBe(false);
      expect(evaluate(workflow.jobs.smoke.if, context)).toBe(false);
      expect(rawWorkflow).not.toHaveProperty('env');
      expect(rawWorkflow.jobs['probe']).not.toHaveProperty('env');
      expect(JSON.stringify(workflow.jobs.smoke.env)).not.toMatch(/secrets\.|github\.token/);
    }
  });

  it('skips all provider events in cluster mode and measures only due successful probes', () => {
    expect(enabledJobs('deployment_status', 'cluster')).toEqual({ probe: false, smoke: false });
    expect(enabledJobs('schedule', 'cluster', '', '', 'false', 'success')).toEqual({ probe: true, smoke: false });
    expect(enabledJobs('schedule', 'cluster', '', '', 'true', 'success')).toEqual({ probe: true, smoke: true });
    expect(enabledJobs('schedule', 'cluster', '', '', 'true', 'failure')).toEqual({ probe: true, smoke: false });
    expect(enabledJobs('workflow_dispatch', 'cluster')).toEqual({ probe: false, smoke: true });
    expect(workflow.jobs.smoke.needs).toBe('probe');
  });

  it('has only provider, ten-minute polling and manual triggers without new privileges or secrets', () => {
    expect(Object.keys(rawWorkflow.on)).toEqual(['deployment_status', 'schedule', 'workflow_dispatch']);
    expect(workflow.on.schedule).toEqual([{ cron: '*/10 * * * *' }]);
    expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toEqual(['base_url', 'expected_sha']);
    expect(workflow.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(rawWorkflow).not.toHaveProperty('concurrency');
    expect(rawWorkflow.jobs['probe']).not.toHaveProperty('concurrency');
    expect(rawWorkflow.jobs['smoke']).not.toHaveProperty('name');
    expect(workflow.jobs.smoke.concurrency['cancel-in-progress']).toBe(false);
    expect([...new Set([...source.matchAll(/secrets\.([A-Z_]+)/g)].map((match) => match[1]))].sort()).toEqual([
      'ALERT_AWS_ACCESS_KEY_ID', 'ALERT_AWS_SECRET_ACCESS_KEY', 'ALERT_SMS_PHONE',
      'OPERATOR_SECRET_PRODUCTION', 'PROD_OPERATOR_SECRET', 'SMOKE_MEMBER_EMAIL', 'SMOKE_MEMBER_PASSWORD',
    ]);
  });

  it('ignores a tick without smoke in every alert history and writes no alert state in its probe', () => {
    expect(step('Gate the alert on a state change').with).toEqual({
      monitor: 'prod-smoke.yml', environment: 'production',
      failing: '${{ steps.failures.outputs.failing }}', checks: '${{ steps.failures.outputs.checks }}',
      'github-token': '${{ github.token }}',
    });
    expect(workflow.jobs.probe.steps.every((candidate) => candidate.uses === undefined)).toBe(true);
    expect(JSON.stringify(workflow.jobs.probe)).not.toMatch(/secrets\.|alert-sms|upload-artifact|\/zip/);
    expect(enabledJobs('schedule', 'cluster', '', '', 'false', 'success').smoke).toBe(false);
  });

  it('accepts only an unexpired exact-name pass from main in this repository', () => {
    expect(probeMarker([clusterPass()]).outputs).toEqual({ due: 'false' });
    for (const artifacts of [[], [clusterPass({ expired: true })], [clusterPass({
      name: `prod-smoke-cluster-pass-${'a'.repeat(40)}`,
    })], [clusterPass({ workflow_run: { head_branch: 'feature', head_repository_id: 123 } })], [
      clusterPass({ workflow_run: { head_branch: 'main', head_repository_id: 456 } }),
    ], [clusterPass({ workflow_run: null })]]) {
      expect(probeMarker(artifacts).outputs).toEqual({ due: 'true' });
    }
  });

  it('measures new and unseen rollback commits with a constant request count at any history size', () => {
    for (const historySize of [0, 13_000]) {
      const result = probeMarker([], { historySize });
      expect(result.outputs).toEqual({ due: 'true' });
      expect(result.calls).toEqual([
        `api repos/owner/repo/actions/artifacts?name=prod-smoke-cluster-pass-${DEPLOYED_SHA}&per_page=100`,
        `api repos/owner/repo/actions/artifacts?name=${STATE_NAME}&per_page=100`,
      ]);
    }
    const rollback = '0'.repeat(40);
    expect(probeMarker([clusterPass()], { sha: rollback }).outputs).toEqual({ due: 'true' });
    expect(resolveTarget({ EVENT_NAME: 'schedule', ACTIVE_DELIVERY: 'cluster', SERVED_SHA: rollback }).outputs)
      .toMatchObject({ expected_sha: rollback, base_url: TENANT_HOST, delivery: 'cluster' });
  });

  it('bounds retries and measures on unavailable or malformed marker lookup', () => {
    for (const historySize of [0, 13_000]) {
      const result = probeMarker([], { failures: 3, historySize });
      expect(result).toMatchObject({ status: 0, outputs: { due: 'true' } });
      expect(result.calls).toHaveLength(3);
    }
    expect(probeMarker([clusterPass()], { failures: 2 })).toMatchObject({ outputs: { due: 'false' } });
    const malformed = probeMarker([], { malformed: true });
    expect(malformed.outputs).toEqual({ due: 'true' });
    expect(malformed.calls).toHaveLength(3);
  });

  it('pages a due failure once, keeps failed ticks due, recovers once and then skips', () => {
    const first = measureCluster(null, null, []);
    expect(first).toMatchObject({ marker: true, failed: false, page: false, recovery: false });
    const pass = clusterPass();
    const beforeFailure = probeMarker([pass]);
    expect(beforeFailure.outputs['due']).toBe('false');
    expect(enabledJobs('schedule', 'cluster', '', '', beforeFailure.outputs['due'], 'success').smoke).toBe(false);

    const failed = measureCluster(first.decision.next, 'success', ['public-offer']);
    expect(failed).toMatchObject({ marker: false, failed: true, page: true, recovery: false });
    expect(failed.decision.next).toMatchObject({ paging: true, failing: ['public-offer'] });
    const failureState = clusterState({ created_at: '2026-01-02T03:04:07Z' });
    const repeatedDue = probeMarker([pass], { states: [failureState] }).outputs['due'];
    expect(repeatedDue).toBe('true');
    expect(enabledJobs('schedule', 'cluster', '', '', repeatedDue, 'success').smoke).toBe(true);
    const repeated = measureCluster(failed.decision.next, 'failure', ['public-offer']);
    expect(repeated).toMatchObject({ marker: false, failed: true, page: false, recovery: false });
    expect(repeated.decision.next).toMatchObject({ paging: true, failing: ['public-offer'] });
    const repeatedState = clusterState({ created_at: '2026-01-02T03:04:08Z' });
    expect(probeMarker([pass], { states: [repeatedState] }).outputs['due']).toBe('true');

    const recovered = measureCluster(repeated.decision.next, 'failure', []);
    expect(recovered).toMatchObject({ marker: true, failed: false, page: false, recovery: true });
    expect(recovered.decision.next).toMatchObject({ paging: false, failing: [] });
    const recoveryState = clusterState({ created_at: '2026-01-02T03:04:09Z' });
    const recoveryPass = clusterPass({ created_at: '2026-01-02T03:04:10Z' });
    const afterRecovery = probeMarker([recoveryPass], { states: [recoveryState] });
    expect(afterRecovery.outputs['due']).toBe('false');
    expect(enabledJobs('schedule', 'cluster', '', '', afterRecovery.outputs['due'], 'success').smoke).toBe(false);
    expect(measureCluster(recovered.decision.next, 'success', []))
      .toMatchObject({ marker: true, failed: false, page: false, recovery: false });
  });

  it('writes no pass marker for a green cluster manual dispatch on main', () => {
    expect(measureCluster(null, null, [], [], 'workflow_dispatch'))
      .toMatchObject({ marker: false, failed: false, page: false, recovery: false });
    expect(evaluate(step('Verify the served commit belongs to main').if ?? '', {
      github: { event_name: 'workflow_dispatch', ref: 'refs/heads/main' },
    })).toBe(false);
  });

  it('keeps new monitors and newly added checks observe-only until their first measured green', () => {
    const cold = measureCluster(null, null, ['public-offer']);
    expect(cold).toMatchObject({ marker: false, failed: true, page: false, recovery: false });
    expect(cold.decision.observeOnly).toBe(true);
    const firstGreen = measureCluster(cold.decision.next, 'failure', []);
    expect(firstGreen).toMatchObject({ marker: true, failed: false, page: false, recovery: false });
    const newCheck = measureCluster(firstGreen.decision.next, 'success', ['new-check'], ['new-check']);
    expect(newCheck).toMatchObject({ marker: false, failed: true, page: false, recovery: false });
    expect(newCheck.decision.observeOnly).toBe(true);
    const cleared = measureCluster(newCheck.decision.next, 'failure', [], ['new-check']);
    expect(cleared.decision.next.cleared).toContain('new-check');
    expect(measureCluster(cleared.decision.next, 'success', ['new-check'], ['new-check']))
      .toMatchObject({ marker: false, failed: true, page: true, recovery: false });
  });

  it('requires a pass at or after the newest unexpired alert state, including rollback and failed repeats', () => {
    const laterState = clusterState({ created_at: '2026-01-02T03:04:07Z' });
    const firstPass = clusterPass();
    expect(probeMarker([firstPass]).outputs).toEqual({ due: 'false' });
    expect(probeMarker([firstPass], { states: [laterState] }).outputs).toEqual({ due: 'true' });
    const changedCommit = 'a'.repeat(40);
    expect(probeMarker([clusterPass({ name: `prod-smoke-cluster-pass-${changedCommit}` })], {
      sha: changedCommit, states: [laterState],
    }).outputs).toEqual({ due: 'true' });
    expect(probeMarker([firstPass], { states: [clusterState({ created_at: PASS_TIME })] }).outputs)
      .toEqual({ due: 'false' });
    expect(probeMarker([firstPass, clusterPass({ created_at: '2026-01-02T03:04:08Z' })], {
      states: [laterState, clusterState()],
    }).outputs).toEqual({ due: 'false' });
    expect(probeMarker([firstPass], { states: [clusterState(), laterState] }).outputs).toEqual({ due: 'true' });
    expect(probeMarker([firstPass], { states: [laterState, clusterState()] }).outputs).toEqual({ due: 'true' });
    expect(step('Check for a recorded cluster pass of this commit').run).toContain('fromdateiso8601');
  });

  it('measures when alert state is missing, expired, malformed or unavailable with independent bounded retries', () => {
    for (const states of [[], [clusterState({ expired: true })], [clusterState({ name: 'other' })],
      [clusterState({ created_at: 'invalid' })]]) {
      expect(probeMarker([clusterPass()], { states }).outputs).toEqual({ due: 'true' });
    }
    expect(probeMarker([clusterPass({ created_at: 'invalid' })]).outputs).toEqual({ due: 'true' });
    for (const historySize of [0, 13_000]) {
      const unavailable = probeMarker([clusterPass()], { stateFailures: 3, historySize });
      expect(unavailable).toMatchObject({ status: 0, outputs: { due: 'true' } });
      expect(unavailable.calls).toHaveLength(4);
      expect(unavailable.calls.filter((call) => call.includes(`name=${STATE_NAME}&`))).toHaveLength(3);
      const recovered = probeMarker([clusterPass()], { failures: 2, stateFailures: 2, historySize });
      expect(recovered.outputs).toEqual({ due: 'false' });
      expect(recovered.calls).toHaveLength(6);
    }
    const malformed = probeMarker([clusterPass()], { malformedState: true });
    expect(malformed.outputs).toEqual({ due: 'true' });
    expect(malformed.calls).toHaveLength(4);
  });

  it('derives the exact alert state name with the gate action formula and matching inputs', () => {
    const gate = step('Gate the alert on a state change');
    const probe = step('Check for a recorded cluster pass of this commit');
    expect(probe.env?.['MONITOR']).toBe(gate.with?.['monitor']);
    expect(probe.env?.['ENVIRONMENT']).toBe(gate.with?.['environment']);
    expect(`alert-gate-${String(gate.with?.['monitor']).replace(/\.yml$/, '')}-${gate.with?.['environment']}`)
      .toBe(STATE_NAME);
    const action = readFileSync(join(import.meta.dirname, '..', '..', '.github', 'actions', 'alert-gate', 'action.yml'), 'utf8');
    expect(action).toContain('artifact="alert-gate-${MONITOR%.yml}-$ENVIRONMENT"');
    expect(probe.run).toContain('state_name="alert-gate-${MONITOR%.yml}-$ENVIRONMENT"');
  });

  it('respects cancellation while allowing a skipped probe for dispatch and provider events', () => {
    expect(workflow.jobs.smoke.if).toMatch(/^!cancelled\(\) &&/);
    for (const event of ['workflow_dispatch', 'deployment_status', 'schedule']) {
      const context = {
        github: { event_name: event, event: { deployment_status: { state: 'success', environment: 'Production' } } },
        vars: { PROD_SMOKE_DELIVERY: event === 'schedule' ? 'cluster' : 'hosting' },
        needs: { probe: { result: event === 'schedule' ? 'success' : 'skipped', outputs: { due: 'true' } } },
      };
      expect(evaluate(workflow.jobs.smoke.if, context)).toBe(true);
      expect(evaluate(workflow.jobs.smoke.if, { ...context, cancelled: () => true })).toBe(false);
      expect(evaluate(workflow.jobs.smoke.concurrency.group, context)).toBe('prod-smoke');
    }
  });

  it('shows cluster delivery for repository variables differing only in letter case', () => {
    expect(resolveTarget({ ACTIVE_DELIVERY: 'ClUsTeR' }).outputs['delivery']).toBe('cluster');
  });

  it('proves scheduled checkout ancestry with bounded comparison retries before checkout or production secrets', () => {
    const steps = workflow.jobs.smoke.steps;
    const verify = step('Verify the served commit belongs to main');
    const checkout = steps.find((candidate) => candidate.uses?.startsWith('actions/checkout@'));
    expect(checkout).toBeDefined();
    expect(steps.indexOf(verify)).toBeLessThan(steps.indexOf(checkout ?? {}));
    expect(verify.if).toBe("github.event_name == 'schedule'");
    expect(checkout?.with?.['ref']).toBe("${{ github.event_name == 'schedule' && steps.target.outputs.expected_sha || github.event.deployment.sha || github.sha }}");
    const stubs = mkdtempSync(join(tmpdir(), 'prod-smoke-compare-'));
    try {
      const calls = join(stubs, 'calls');
      const sleeps = join(stubs, 'sleeps');
      writeFileSync(join(stubs, 'gh'), `#!/bin/sh
printf '%s\\n' "$*" >> "$CALLS"
count=$(wc -l < "$CALLS")
if [ "$count" -le "$FAILURES" ]; then exit 1; fi
printf '%s' "$COMPARISON"
`, { mode: 0o755 });
      writeFileSync(join(stubs, 'sleep'), '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$SLEEPS"\n', { mode: 0o755 });
      expect(verify.run).toContain('timeout 20s gh api');
      for (const status of ['identical', 'ahead', 'behind', 'diverged', 'unknown']) {
        writeFileSync(calls, '');
        writeFileSync(sleeps, '');
        const valid = ['identical', 'ahead'].includes(status);
        const result = executeStep('Verify the served commit belongs to main', {
          PATH: `${stubs}:${process.env.PATH ?? ''}`, REPOSITORY: 'owner/repo', EXPECTED_SHA: DEPLOYED_SHA,
          COMPARISON: JSON.stringify({ status }), FAILURES: '0', CALLS: calls, SLEEPS: sleeps,
        });
        expect(result.status === 0).toBe(valid);
        expect(readFileSync(calls, 'utf8')).toBe(`api repos/owner/repo/compare/${DEPLOYED_SHA}...main\n`.repeat(valid ? 1 : 3));
        expect(readFileSync(sleeps, 'utf8')).toBe(valid ? '' : '2\n2\n');
      }
      for (const failures of [2, 3]) {
        writeFileSync(calls, '');
        writeFileSync(sleeps, '');
        const result = executeStep('Verify the served commit belongs to main', {
          PATH: `${stubs}:${process.env.PATH ?? ''}`, REPOSITORY: 'owner/repo', EXPECTED_SHA: DEPLOYED_SHA,
          COMPARISON: JSON.stringify({ status: 'identical' }), FAILURES: String(failures), CALLS: calls, SLEEPS: sleeps,
        });
        expect(result.status === 0).toBe(failures < 3);
        expect(readFileSync(calls, 'utf8')).toBe(`api repos/owner/repo/compare/${DEPLOYED_SHA}...main\n`.repeat(3));
        expect(readFileSync(sleeps, 'utf8')).toBe('2\n2\n');
      }
    } finally {
      rmSync(stubs, { recursive: true, force: true });
    }
    const beforeCheckout = steps.slice(0, steps.indexOf(checkout ?? {}));
    expect(JSON.stringify(beforeCheckout)).not.toContain('secrets.');
  });

  it('reads only a full served SHA at the canonical origin before its history credential step', () => {
    expect(probeHealth(JSON.stringify({ data: { sha: DEPLOYED_SHA } })).outputs)
      .toEqual({ expected_sha: DEPLOYED_SHA });
    for (const health of ['{}', '{', JSON.stringify({ data: { sha: 'abc' } }),
      ...[`${DEPLOYED_SHA}\n`, ` ${DEPLOYED_SHA}`, `${DEPLOYED_SHA} `, `${DEPLOYED_SHA}\ndue=false`, DEPLOYED_SHA.toUpperCase()]
        .map((sha) => JSON.stringify({ data: { sha } }))]) {
      const result = probeHealth(health);
      expect(result.status).not.toBe(0);
      expect(result.written).toBe('');
    }
    expect(probeHealth('{}', 'staging')).toMatchObject({ status: 1, written: '' });
    expect(probeHealth(JSON.stringify({ data: { sha: DEPLOYED_SHA } }), SMOKE_TENANT_SLUG, 22))
      .toMatchObject({ status: 22, written: '' });
    expect(step('Read the canonical served commit').shell).toBe('bash');
    expect(workflow.jobs.probe.steps[0]?.env).not.toHaveProperty('GH_TOKEN');
    expect(step('Read the canonical served commit').run).not.toContain('PROD_BASE_URL');
  });

  it('validates dispatch identity before checkout or any credential-bearing step', () => {
    expect(workflow.jobs.smoke.steps[0]?.name).toBe('Resolve the deployment under test');
    expect(workflow.jobs.smoke.steps[0]?.env).not.toHaveProperty('GH_TOKEN');
    expect(resolveTarget({ ACTIVE_DELIVERY: 'cluster', DISPATCH_SHA: '' })).toMatchObject({ status: 1, written: '' });
    expect(resolveTarget({ ACTIVE_DELIVERY: 'cluster', DISPATCH_SHA: 'abc123' }))
      .toMatchObject({ status: 1, written: '' });
    expect(resolveTarget({ ACTIVE_DELIVERY: 'cluster' }).outputs)
      .toMatchObject({ expected_sha: DEPLOYED_SHA, delivery: 'cluster', production: 'true' });
    expect(step('Resolve the deployment under test').env?.['ACTIVE_DELIVERY']).toBe('${{ vars.PROD_SMOKE_DELIVERY }}');
    expect(source).not.toContain('inputs.delivery');
  });

  it('records a pass only after scheduled green production checks on main and a written gate state', () => {
    const marker = step('Record the cluster pass');
    const eligible = (overrides: Record<string, unknown> = {}) => evaluate(marker.if ?? '', {
      github: { event_name: 'schedule', ref: 'refs/heads/main' },
      vars: { PROD_SMOKE_DELIVERY: 'cluster' },
      steps: {
        target: { outputs: { production: 'true' } },
        alias: { outputs: { matched: 'true' } },
        smoke: { outcome: 'success', outputs: { failed: 'false' } },
        failures: { outputs: { failing: '', checks: 'deployment-alias,health-attestation' } },
        alert: { outputs: { state_written: 'true' } },
      },
      ...overrides,
    });
    expect(eligible()).toBe(true);
    expect(eligible({ github: { event_name: 'schedule', ref: 'refs/heads/feature' } })).toBe(false);
    expect(eligible({ github: { event_name: 'workflow_dispatch', ref: 'refs/heads/main' } })).toBe(false);
    expect(eligible({ vars: { PROD_SMOKE_DELIVERY: 'hosting' } })).toBe(false);
    expect(eligible({ success: () => false })).toBe(false);
    const greenSteps = {
      target: { outputs: { production: 'true' } }, alias: { outputs: { matched: 'true' } },
      smoke: { outcome: 'success', outputs: { failed: 'false' } },
      failures: { outputs: { failing: '', checks: 'health-attestation' } },
      alert: { outputs: { state_written: 'true' } },
    };
    for (const delta of [
      { target: { outputs: { production: 'false' } } },
      { alias: { outputs: { matched: 'false' } } },
      { smoke: { outcome: 'skipped', outputs: { failed: '' } } },
      { smoke: { outcome: 'success', outputs: { failed: 'true' } } },
      { failures: { outputs: { failing: 'reseed', checks: 'reseed' } } },
      { failures: { outputs: { failing: '', checks: '' } } },
      { alert: { outputs: { state_written: 'false' } } },
    ]) {
      expect(eligible({ steps: { ...greenSteps, ...delta } })).toBe(false);
    }
    expect(marker.uses).toBe('actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a');
    expect(marker.with?.['retention-days']).toBe(90);
    expect(marker.with?.['overwrite']).toBe(true);
    expect(String(marker.with?.['name']).replace('${{ steps.target.outputs.expected_sha }}', DEPLOYED_SHA))
      .toBe(clusterPass().name);
    expect(workflow.jobs.smoke.steps.filter((candidate) => String(candidate.with?.['name']).startsWith('prod-smoke-cluster-pass-')))
      .toEqual([marker]);
    expect(probeMarker([]).outputs).toEqual({ due: 'true' });
    expect(probeMarker([clusterPass()]).outputs).toEqual({ due: 'false' });
  });

  it.each([
    { WORKFLOW_REF: 'refs/heads/feature', DISPATCH_BASE_URL: TENANT_HOST },
    { WORKFLOW_REF: 'refs/heads/main', DISPATCH_BASE_URL: 'https://preview.example.test' },
  ])('keeps diagnostic dispatches out of production credentials, gate and marker: %j', (target) => {
    const resolved = resolveTarget({ ACTIVE_DELIVERY: 'cluster', ...target });
    expect(resolved.outputs['production']).toBe('false');
    const context = {
      github: { ref: target.WORKFLOW_REF }, vars: { PROD_SMOKE_DELIVERY: 'cluster' },
      steps: {
        target: { outputs: resolved.outputs }, alias: { outputs: { matched: 'true' } },
        smoke: { outcome: 'success', outputs: { failed: 'false' } },
        failures: { outputs: { failing: '', checks: 'health-attestation' } },
        alert: { outputs: { state_written: 'true' } },
      },
      secrets: { OPERATOR_SECRET_PRODUCTION: 'synthetic', SMOKE_MEMBER_EMAIL: 'synthetic', SMOKE_MEMBER_PASSWORD: 'synthetic' },
    };
    expect(evaluate(step('Gate the alert on a state change').if ?? '', context)).toBe(false);
    expect(evaluate(step('Record the cluster pass').if ?? '', context)).toBe(false);
    const operator = step('Reseed the smoke tenant').env?.['OPERATOR_SECRET'] ?? '';
    expect(evaluate(operator, context)).toBe('');
    for (const name of ['SMOKE_MEMBER_EMAIL', 'SMOKE_MEMBER_PASSWORD']) {
      expect(evaluate(step('Smoke the deployment').env?.[name] ?? '', context)).toBe('');
    }
    const reseed = executeStep('Reseed the smoke tenant', { PRODUCTION: 'false', OPERATOR_SECRET: '' });
    expect(reseed).toMatchObject({ status: 0, written: '' });
    expect(reseed.log).toContain('diagnostic measurement');
    expect(reseed.log).not.toContain('OPERATOR_SECRET_PRODUCTION is absent');
  });

  it('reseeds the smoke tenant with the operator secret before the checks', () => {
    const steps = workflow.jobs.smoke.steps.map((candidate) => candidate.name);
    const reseed = step('Reseed the smoke tenant');

    expect(steps.indexOf('Reseed the smoke tenant'))
      .toBeLessThan(steps.indexOf('Smoke the deployment'));
    expect(reseed.env?.['OPERATOR_SECRET'])
      .toBe("${{ steps.target.outputs.production == 'true' && (secrets.OPERATOR_SECRET_PRODUCTION || secrets.PROD_OPERATOR_SECRET) || '' }}");
    expect(reseed.run).toContain(API_PATHS.smokeTenantReseed);
    expect(reseed.run).toContain(SCHEDULER_OPERATOR_SECRET_HEADER);
  });

  it('reseeds only once the alias serves the commit under test', () => {
    const steps = workflow.jobs.smoke.steps.map((candidate) => candidate.name);
    const wait = step('Wait for the deployment to serve the expected commit');

    expect(steps.indexOf('Wait for the deployment to serve the expected commit'))
      .toBeLessThan(steps.indexOf('Reseed the smoke tenant'));
    expect(wait.run).toContain('$EXPECTED_SHA');
    expect(step('Reseed the smoke tenant').if).toContain("steps.alias.outputs.matched == 'true'");
    expect(step('Smoke the deployment').if).toContain("steps.alias.outputs.matched == 'true'");
    expect(step('Collect the failing checks').env?.['ALIAS_FAILING'])
      .toBe('${{ steps.alias.outputs.failing }}');
  });

  it('reseeds acme only while acme is the tenant under test', () => {
    expect(step('Reseed the smoke tenant').run)
      .toContain(`if [ "$SMOKE_TENANT" != "${SMOKE_TENANT_SLUG}" ]`);
  });

  it('skips the reseed with a notice when the operator secret is absent', () => {
    const reseed = step('Reseed the smoke tenant');

    expect(reseed.run).toContain('if [ -z "$OPERATOR_SECRET" ]');
    expect(reseed.run).toContain('::notice::');
  });

  it('derives every target host from the tenant under test', () => {
    const target = step('Resolve the deployment under test');

    expect(target.run).toContain('tenant_base_url="https://$SMOKE_TENANT.togethercommunity.app"');
    expect(target.run).toContain('base_url="${DISPATCH_BASE_URL:-$PROD_BASE_URL}"');
    expect(source).not.toContain(['coder', 'oad'].join(''));
  });

  it.each([
    { event: 'deployment_status', dispatched: '', prodBaseUrl: 'https://acme.togethercommunity.app', production: 'true' },
    { event: 'workflow_dispatch', dispatched: '', prodBaseUrl: 'https://acme.togethercommunity.app', production: 'true' },
    { event: 'workflow_dispatch', dispatched: 'https://acme.togethercommunity.app', prodBaseUrl: '', production: 'true' },
    { event: 'workflow_dispatch', dispatched: 'https://preview.example.test', prodBaseUrl: 'https://acme.togethercommunity.app', production: 'false' },
    { event: 'workflow_dispatch', dispatched: '', prodBaseUrl: 'https://other.example.test', production: 'false' },
  ])('treats a $event run against "$dispatched" as production=$production', ({ event, dispatched, prodBaseUrl, production }) => {
    const outputs = runStep('Resolve the deployment under test', {
      EVENT_NAME: event,
      DISPATCH_BASE_URL: dispatched,
      DISPATCH_SHA: DEPLOYED_SHA,
      DEPLOYMENT_SHA: DEPLOYED_SHA,
      PROD_BASE_URL: prodBaseUrl,
      SMOKE_TENANT: SMOKE_TENANT_SLUG,
      WORKFLOW_REF: 'refs/heads/main',
      ACTIVE_DELIVERY: '',
    });

    expect(outputs['tenant_base_url']).toBe(`https://${SMOKE_TENANT_SLUG}.togethercommunity.app`);
    expect(outputs['production']).toBe(production);
  });

  it('passes a full commit through and keeps the deployment commit on a deployment event', () => {
    expect(resolveTarget({ DISPATCH_SHA: DEPLOYED_SHA }).outputs).toEqual({
      tenant_base_url: TENANT_HOST,
      expected_sha: DEPLOYED_SHA,
      base_url: TENANT_HOST,
      production: 'true',
      delivery: 'hosting',
    });
    expect(resolveTarget({ EVENT_NAME: 'deployment_status' }).outputs['expected_sha']).toBe(DEPLOYED_SHA);
  });

  it.each([
    { name: 'a trailing slash', value: `${TENANT_HOST}/`, variable: 'DISPATCH_BASE_URL' },
    { name: 'a port', value: `${TENANT_HOST}:443`, variable: 'DISPATCH_BASE_URL' },
    { name: 'a path', value: `${TENANT_HOST}/api`, variable: 'DISPATCH_BASE_URL' },
    { name: 'a query', value: `${TENANT_HOST}?probe=1`, variable: 'DISPATCH_BASE_URL' },
    { name: 'credentials', value: 'https://user@preview.example.test', variable: 'DISPATCH_BASE_URL' },
    { name: 'an upper-case host', value: `https://${SMOKE_TENANT_SLUG.toUpperCase()}.togethercommunity.app`, variable: 'DISPATCH_BASE_URL' },
    { name: 'a second output line', value: `${TENANT_HOST}\nproduction=true`, variable: 'DISPATCH_BASE_URL' },
    { name: 'surrounding whitespace', value: ` ${TENANT_HOST}`, variable: 'DISPATCH_BASE_URL' },
    { name: 'the http scheme', value: 'http://preview.example.test', variable: 'DISPATCH_BASE_URL' },
    { name: 'a trailing slash in PROD_BASE_URL', value: `${TENANT_HOST}/`, variable: 'PROD_BASE_URL' },
    { name: 'a short SHA', value: 'abc123', variable: 'DISPATCH_SHA' },
    { name: 'an upper-case SHA', value: DEPLOYED_SHA.toUpperCase(), variable: 'DISPATCH_SHA' },
    { name: 'a SHA with a second output line', value: `${DEPLOYED_SHA}\nproduction=true`, variable: 'DISPATCH_SHA' },
  ])('rejects $name loudly before writing any output', ({ value, variable }) => {
    const result = resolveTarget({ [variable]: value });

    expect(result.status).not.toBe(0);
    expect(result.written).toBe('');
    expect(result.log).toMatch(/^::error::/m);
    expect(result.log).not.toContain(value);
  });

  it.each([
    { name: 'a dotted value', value: `${SMOKE_TENANT_SLUG}.staging` },
    { name: 'a trailing hyphen', value: `${SMOKE_TENANT_SLUG}-` },
    { name: 'a leading hyphen', value: `-${SMOKE_TENANT_SLUG}` },
    { name: 'an empty value', value: '' },
    { name: 'an upper-case value', value: SMOKE_TENANT_SLUG.toUpperCase() },
    { name: 'a second line', value: `${SMOKE_TENANT_SLUG}\nproduction=true` },
    { name: 'more than 63 characters', value: 'a'.repeat(64) },
    { name: 'the staging platform label', value: 'staging' },
  ])('rejects a SMOKE_TENANT with $name before writing any output', ({ value }) => {
    const result = resolveTarget({ SMOKE_TENANT: value });

    expect(result.status).not.toBe(0);
    expect(result.written).toBe('');
    expect(result.log.trim())
      .toBe('::error::SMOKE_TENANT is not one lower-case tenant label; nothing was smoked');
  });

  it.each([SMOKE_TENANT_SLUG, 'akademia-2', 'a', 'a'.repeat(63)])('accepts the tenant label %s', (tenant) => {
    const result = resolveTarget({ EVENT_NAME: 'deployment_status', SMOKE_TENANT: tenant });

    expect(result.status, result.log).toBe(0);
    expect(result.outputs['tenant_base_url']).toBe(`https://${tenant}.togethercommunity.app`);
    expect(result.outputs['production']).toBe('true');
  });

  it('reads and records production alert state only for a run against the production smoke host', () => {
    const steps = workflow.jobs.smoke.steps;
    const gate = step('Gate the alert on a state change');

    expect(gate.if).toBe(
      "always() && steps.alias.outputs.matched != '' && steps.target.outputs.production == 'true'",
    );
    for (const alert of steps.filter((candidate) => candidate.uses === './.github/actions/alert-sms')) {
      expect(steps.indexOf(alert)).toBeGreaterThan(steps.indexOf(gate));
      expect(alert.if).toMatch(/^steps\.alert\.outputs\.(should_page|recovered) == 'true'$/);
    }
    expect(step('Summarize the smoke checks').env?.['PRODUCTION'])
      .toBe('${{ steps.target.outputs.production }}');
    expect(step('Fail the run on a failing smoke').if).toBe("steps.failures.outputs.failing != ''");
  });

  it('keeps the operator secret away from a dispatched foreign host', () => {
    const reseed = step('Reseed the smoke tenant');

    expect(reseed.env?.['TENANT_BASE_URL']).toBe('${{ steps.target.outputs.tenant_base_url }}');
    expect(reseed.run).toContain('if [ "$BASE_URL" != "$TENANT_BASE_URL" ]');
    expect(reseed.run).toContain('::notice::');
  });

  it('smokes and pages even when the reseed fails', () => {
    const reseed = step('Reseed the smoke tenant');
    const failures = step('Collect the failing checks');

    expect(reseed['continue-on-error']).toBe(true);
    expect(failures.env?.['RESEED_OUTCOME']).toBe('${{ steps.reseed.outcome }}');
    expect(failures.run).toContain('failing="reseed"');
    expect(failures.run).toContain('failing="${failing:+$failing,}$name"');
    expect(step('Summarize the smoke checks').run).toContain('$RESEED_OUTCOME');
  });

  it('fails on the whole failing list assembled in one place and pages on the gated part', () => {
    expect(step('Fail the run on a failing smoke').if).toBe("steps.failures.outputs.failing != ''");
    expect(step('Send an SMS alert').if).toBe("steps.alert.outputs.should_page == 'true'");
    expect(String(step('Send an SMS alert').with?.['message']))
      .toContain('failing=${{ steps.alert.outputs.pageable }}');
  });

  it('names every check it measured so a new one cannot page before it is green', () => {
    const failures = step('Collect the failing checks');

    expect(failures.env?.['ALIAS_CHECKED']).toBe('${{ steps.alias.outputs.checked }}');
    expect(failures.env?.['RESEED_ATTEMPTED']).toBe('${{ steps.reseed.outputs.attempted }}');
    expect(failures.run).toContain('smoke.log');
    expect(failures.run).toContain('echo "checks=$measured"');
    expect(step('Gate the alert on a state change').with)
      .toMatchObject({ checks: '${{ steps.failures.outputs.checks }}' });
  });

  it('counts only passed and failed checks as measured, so a skipped one stays observe-only', () => {
    const outputs = runStep('Collect the failing checks', {
      RESEED_OUTCOME: 'success',
      RESEED_ATTEMPTED: 'true',
      ALIAS_CHECKED: 'true',
      ALIAS_FAILING: '',
      SMOKE_FAILING: 'public-offer',
    }, {
      'smoke.log': [
        '  [ok] health-attestation (120ms)',
        '  [failed] public-offer (40ms) — offer returned HTTP 500',
        '  [skipped] member-sign-in (0ms) — SMOKE_MEMBER_EMAIL and SMOKE_MEMBER_PASSWORD are not configured',
        '  [warning] health-deep (15ms) — tenant-secret-decryption failed',
        'smoke:remote: FAIL failing=public-offer',
        '',
      ].join('\n'),
    });

    expect(outputs).toEqual({
      failing: 'public-offer',
      checks: 'reseed,deployment-alias,health-attestation,public-offer',
    });
  });

  it('signs the smoke member in with the secret it is seeded with, on the production smoke host only', () => {
    const env = step('Smoke the deployment').env ?? {};

    expect(workflow.jobs.smoke.env['SMOKE_TENANT'])
      .toBe(`\${{ vars.SMOKE_TENANT || '${SMOKE_TENANT_SLUG}' }}`);
    expect(env['SMOKE_MEMBER_EMAIL'])
      .toBe("${{ steps.target.outputs.production == 'true' && secrets.SMOKE_MEMBER_EMAIL || '' }}");
    expect(env['SMOKE_MEMBER_PASSWORD'])
      .toBe("${{ steps.target.outputs.production == 'true' && secrets.SMOKE_MEMBER_PASSWORD || '' }}");
    expect(env['SMOKE_MEMBER_CHECKS'])
      .toBe("${{ steps.target.outputs.production == 'true' && 'run' || 'skip' }}");
    expect(env).not.toHaveProperty('SMOKE_CREATOR_PASSWORD');
  });

  it.each([
    { name: 'a reseed skipped without a request', env: { RESEED_OUTCOME: 'success' }, failing: '', checks: '' },
    { name: 'an attempted reseed', env: { RESEED_OUTCOME: 'success', RESEED_ATTEMPTED: 'true' }, failing: '', checks: 'reseed' },
    { name: 'a failed reseed', env: { RESEED_OUTCOME: 'failure', RESEED_ATTEMPTED: 'true' }, failing: 'reseed', checks: 'reseed' },
    { name: 'an alias with no commit to compare', env: { ALIAS_CHECKED: 'false' }, failing: '', checks: '' },
    { name: 'a compared alias', env: { ALIAS_CHECKED: 'true' }, failing: '', checks: 'deployment-alias' },
  ])('measures $name only when it really ran', ({ env, failing, checks }) => {
    expect(runStep('Collect the failing checks', {
      RESEED_OUTCOME: 'skipped',
      RESEED_ATTEMPTED: '',
      ALIAS_CHECKED: '',
      ALIAS_FAILING: '',
      SMOKE_FAILING: '',
      ...env,
    })).toEqual({ failing, checks });
  });

  it('marks the reseed attempted only on the path that sends the request', () => {
    const reseed = (env: Record<string, string>) => executeStep('Reseed the smoke tenant', {
      BASE_URL: 'http://127.0.0.1:9',
      TENANT_BASE_URL: 'http://127.0.0.1:9',
      OPERATOR_SECRET: 'operator-secret',
      PRODUCTION: 'true',
      SMOKE_TENANT: SMOKE_TENANT_SLUG,
      ...env,
    });

    expect(reseed({ OPERATOR_SECRET: '' })).toMatchObject({ status: 0, written: '' });
    expect(reseed({ TENANT_BASE_URL: 'https://preview.example.test' })).toMatchObject({ status: 0, written: '' });
    expect(reseed({ SMOKE_TENANT: 'studio' })).toMatchObject({ status: 0, written: '' });
    const attempted = reseed({});
    expect(attempted.status).not.toBe(0);
    expect(attempted.outputs).toEqual({ attempted: 'true' });
  });

  const reseedAnswering = (answer: string, curlExit = 0) => {
    const stubs = mkdtempSync(join(tmpdir(), 'prod-smoke-reseed-'));
    try {
      writeFileSync(join(stubs, 'curl'), '#!/bin/sh\nprintf \'%s\' "$ANSWER"\nexit "$CURL_EXIT"\n', { mode: 0o755 });
      return executeStep('Reseed the smoke tenant', {
        PATH: `${stubs}:/usr/bin:${process.env.PATH ?? ''}`,
        BASE_URL: TENANT_HOST,
        TENANT_BASE_URL: TENANT_HOST,
        OPERATOR_SECRET: 'operator-secret',
        PRODUCTION: 'true',
        SMOKE_TENANT: SMOKE_TENANT_SLUG,
        ANSWER: answer,
        CURL_EXIT: String(curlExit),
      });
    } finally {
      rmSync(stubs, { recursive: true, force: true });
    }
  };
  const reseedAnswer = (testPayments: unknown) => JSON.stringify({ ok: true, data: { tenantId: 'private-detail', testPayments } });
  const testPaymentsSummary = (outputs: Record<string, string>) => executeStep('Summarize the smoke checks', {
    BASE_URL: TENANT_HOST, PRODUCTION: 'true', FAILING: '', RESEED_OUTCOME: 'success', DELIVERY: 'cluster',
    EXPECTED_SHA: DEPLOYED_SHA, SUPERSEDED: '',
    RESEED_ATTEMPTED: outputs['attempted'] ?? '', TEST_PAYMENTS: outputs['test_payments'] ?? '',
  }).summary.split('\n').filter((line) => line.includes('test payments'));

  it('reports test payments as set up only when the reseed says configured', () => {
    const configured = reseedAnswering(reseedAnswer('configured'));
    expect(configured).toMatchObject({
      status: 0, log: 'testPayments: configured\n', outputs: { attempted: 'true', test_payments: 'configured' },
    });
    expect(testPaymentsSummary(configured.outputs)).toEqual(['- [ok] test payments — configured']);
  });

  it.each(['not-configured', 'failed'])('keeps the reseed green but warns when test payments are %s', (status) => {
    const result = reseedAnswering(reseedAnswer(status));
    expect(result).toMatchObject({
      status: 0,
      log: `::warning::testPayments: ${status}; the smoke tenant is reseeded, but test payments are NOT set up\n`,
      outputs: { attempted: 'true', test_payments: status },
    });
    expect(testPaymentsSummary(result.outputs)).toEqual([`- [NOT set up] test payments — ${status}`]);
  });

  it.each([
    { name: 'an empty body', answer: '' },
    { name: 'a missing field', answer: JSON.stringify({ ok: true, data: { tenantId: 'private-detail' } }) },
    { name: 'no data', answer: JSON.stringify({ ok: true }) },
    { name: 'null', answer: reseedAnswer(null) },
    { name: 'an unknown value', answer: reseedAnswer('private-detail') },
    { name: 'a workflow command', answer: reseedAnswer('configured\n::set-output name=x::private-detail') },
    { name: 'a trailing newline', answer: reseedAnswer('configured\n') },
    { name: 'another type', answer: reseedAnswer(['configured']) },
    { name: 'two answers', answer: reseedAnswer('configured') + reseedAnswer('configured') },
    { name: 'configured followed by an empty document', answer: `${reseedAnswer('configured')}\n{}` },
    { name: 'configured followed by an unknown status', answer: `${reseedAnswer('configured')}\n${reseedAnswer('unknown')}` },
    { name: 'an HTML page', answer: '<html>private-detail</html>' },
    { name: 'a cut answer', answer: reseedAnswer('configured').slice(0, -1) },
  ])('fails the reseed step with one fixed message on $name', ({ answer }) => {
    const result = reseedAnswering(answer);
    expect(result).toMatchObject({
      status: 1,
      log: '::error::testPayments: unreadable; the reseed answer carries no known testPayments value\n',
      outputs: { attempted: 'true' },
    });
    expect(result.outputs).not.toHaveProperty('test_payments');
    expect(testPaymentsSummary(result.outputs)).toEqual(['- [UNKNOWN] test payments — the reseed gave no readable answer']);
  });

  it.each([22, 28, 6])('preserves curl exit %i without printing the reseed body', (curlExit) => {
    const refused = reseedAnswering(reseedAnswer('configured'), curlExit);
    expect(refused).toMatchObject({ status: curlExit, log: '', outputs: { attempted: 'true' } });
    expect(refused.outputs).not.toHaveProperty('test_payments');
  });

  it('does not claim the reseed was absent after an unconfirmed response', () => {
    const result = executeStep('Summarize the smoke checks', {
      BASE_URL: TENANT_HOST, PRODUCTION: 'true', FAILING: 'reseed', RESEED_OUTCOME: 'failure',
      DELIVERY: 'cluster', EXPECTED_SHA: DEPLOYED_SHA, SUPERSEDED: '', RESEED_ATTEMPTED: 'true',
    });
    expect(result.summary).toContain('- [failed] reseed — the reseed result was NOT CONFIRMED before the checks');
    expect(result.summary).not.toContain('was not reseeded');
    expect(result.summary).toContain('- [UNKNOWN] test payments');
  });

  it('feeds the summary from the reseed step and says nothing about a reseed that was not sent', () => {
    expect(step('Summarize the smoke checks').env).toMatchObject({
      RESEED_ATTEMPTED: '${{ steps.reseed.outputs.attempted }}',
      TEST_PAYMENTS: '${{ steps.reseed.outputs.test_payments }}',
    });
    expect(testPaymentsSummary({})).toEqual([]);
  });

  it('lets an alias with no commit to compare through without marking it compared', () => {
    expect(runStep('Wait for the deployment to serve the expected commit', {
      BASE_URL: TENANT_HOST,
      EXPECTED_SHA: '',
    })).toEqual({ checked: 'false', matched: 'true' });
  });

  it('bounds scheduled alias requests and sleeps to 300 seconds including request time', () => {
    const result = waitForAliasHealth('', 'schedule', 28);
    expect(result).toMatchObject({ status: 0, outputs: {
      checked: 'true', failing: 'deployment-alias', matched: 'false',
    } });
    expect(result.requests).toHaveLength(12);
    const script = step('Wait for the deployment to serve the expected commit').run ?? '';
    const maxTime = z.coerce.number().positive().parse(script.match(/--max-time (\d+)/)?.[1]);
    const sleep = z.coerce.number().positive().parse(script.match(/\bsleep (\d+)/)?.[1]);
    expect(result.sleeps).toEqual(Array.from({ length: result.requests.length }, () => sleep));
    expect(result.requests.length * (maxTime + sleep)).toBeLessThanOrEqual(300);
    expect((result.requests.length + 1) * (maxTime + sleep)).toBeGreaterThan(300);
  });

  it.each(['workflow_dispatch', 'deployment_status'])('keeps 30 unsuccessful alias requests for %s', (event) => {
    const result = waitForAliasHealth('', event, 28);
    expect(result).toMatchObject({ status: 0, outputs: {
      checked: 'true', failing: 'deployment-alias', matched: 'false',
    } });
    expect(result.requests).toHaveLength(30);
    expect(result.sleeps).toHaveLength(30);
  });

  it.each([
    { name: 'an HTTP error', sha: 'a'.repeat(40), httpStatus: 503, curlExit: 0 },
    { name: 'a redirect', sha: 'a'.repeat(40), httpStatus: 302, curlExit: 0 },
    { name: 'a failed request with a valid body', sha: 'a'.repeat(40), httpStatus: 200, curlExit: 28 },
    { name: 'a trailing line feed', sha: `${'a'.repeat(40)}\n`, httpStatus: 200, curlExit: 0 },
    { name: 'leading whitespace', sha: ` ${'a'.repeat(40)}`, httpStatus: 200, curlExit: 0 },
    { name: 'trailing whitespace', sha: `${'a'.repeat(40)} `, httpStatus: 200, curlExit: 0 },
    { name: 'a number', sha: 123, httpStatus: 200, curlExit: 0 },
    { name: 'an object', sha: { value: 'a'.repeat(40) }, httpStatus: 200, curlExit: 0 },
    { name: 'an expected commit with an HTTP error', sha: DEPLOYED_SHA, httpStatus: 500, curlExit: 0 },
  ])('treats scheduled health with $name as an alias failure using real jq', ({ sha, httpStatus, curlExit }) => {
    const result = waitForAliasHealth(JSON.stringify({ data: { sha } }), 'schedule', curlExit, httpStatus);
    expect(result.status, result.log).toBe(0);
    expect(result.outputs).toEqual({ checked: 'true', failing: 'deployment-alias', matched: 'false' });
    expect(result.requests).toHaveLength(12);
    expect(result.log).toContain(`still serves "" instead of ${DEPLOYED_SHA}`);
  });

  it.each([200, 201, 299])('accepts a clean different scheduled commit with HTTP %s using real jq', (httpStatus) => {
    const result = waitForAliasHealth(JSON.stringify({ data: { sha: 'a'.repeat(40) } }), 'schedule', 0, httpStatus);
    expect(result.status, result.log).toBe(0);
    expect(result.outputs).toEqual({ checked: 'true', superseded: 'true' });
    expect(result.requests).toHaveLength(12);
  });

  it('matches the expected scheduled commit from a successful read using real jq', () => {
    const result = waitForAliasHealth(JSON.stringify({ data: { sha: DEPLOYED_SHA } }));
    expect(result.status, result.log).toBe(0);
    expect(result.outputs).toEqual({ checked: 'true', matched: 'true' });
    expect(result.requests).toHaveLength(1);
    expect(result.sleeps).toEqual([]);
  });

  it('ends a superseded scheduled measurement green without gate, SMS, state or marker', () => {
    const alias = waitForAlias(['a'.repeat(40)], 'schedule');
    expect(alias).toMatchObject({ status: 0, outputs: { checked: 'true', superseded: 'true' } });
    expect(alias.outputs).not.toHaveProperty('matched');
    expect(alias.outputs).not.toHaveProperty('failing');
    expect(alias.log).toContain('::notice::scheduled measurement superseded');
    expect(step('Wait for the deployment to serve the expected commit').env?.['EVENT_NAME'])
      .toBe('${{ github.event_name }}');
    const failures = runStep('Collect the failing checks', {
      RESEED_OUTCOME: 'skipped', RESEED_ATTEMPTED: '', ALIAS_CHECKED: alias.outputs['checked'] ?? '',
      ALIAS_FAILING: alias.outputs['failing'] ?? '', SMOKE_FAILING: '',
    });
    expect(failures['failing']).toBe('');
    const context = {
      github: { ref: 'refs/heads/main' }, vars: { PROD_SMOKE_DELIVERY: 'cluster' },
      steps: {
        alias: { outputs: { matched: '', ...alias.outputs } },
        target: { outputs: { production: 'true' } }, failures: { outputs: failures },
        smoke: { outcome: 'skipped', outputs: { failed: '' } },
        alert: { outputs: { should_page: '', recovered: '', state_written: '' } },
      },
    };
    for (const name of ['Reseed the smoke tenant', 'Smoke the deployment', 'Gate the alert on a state change',
      'Send an SMS alert', 'Send a recovery SMS', 'Record the cluster pass', 'Fail the run on a failing smoke']) {
      expect(evaluate(step(name).if ?? '', context), name).toBe(false);
    }
    expect(step('Summarize the smoke checks').env?.['SUPERSEDED']).toBe('${{ steps.alias.outputs.superseded }}');
    const summary = executeStep('Summarize the smoke checks', {
      BASE_URL: TENANT_HOST, PRODUCTION: 'true', FAILING: '', RESEED_OUTCOME: 'skipped',
      DELIVERY: 'cluster', EXPECTED_SHA: DEPLOYED_SHA, SUPERSEDED: alias.outputs['superseded'] ?? '',
    });
    expect(summary.status).toBe(0);
    expect(summary.summary).toContain('Scheduled measurement superseded');
    expect(summary.summary).toContain('no alert state, SMS or pass marker');
  });

  it('keeps schedule outages and invalid commits, and strict dispatch/provider mismatches, as alias failures', () => {
    for (const result of [waitForAlias([], 'schedule', 7), waitForAlias(['invalid'], 'schedule'),
      waitForAlias([], 'schedule'), waitForAlias([DEPLOYED_SHA.toUpperCase()], 'schedule'),
      waitForAlias(['a'.repeat(40)], 'workflow_dispatch'), waitForAlias(['a'.repeat(40)], 'deployment_status')]) {
      expect(result).toMatchObject({ status: 0, outputs: {
        checked: 'true', failing: 'deployment-alias', matched: 'false',
      } });
      expect(result.outputs).not.toHaveProperty('superseded');
    }
    expect(waitForAlias([DEPLOYED_SHA], 'schedule').outputs).toEqual({ checked: 'true', matched: 'true' });
  });

  it('leaves the alias wait only on a full commit id and shows anything else as empty', () => {
    const forged = waitForAlias([DEPLOYED_SHA, 'matched=true']);

    expect(forged.status, forged.log).toBe(0);
    expect(forged.written).toBe('checked=true\nfailing=deployment-alias\nmatched=false\n');
    expect(forged.log).toContain(`still serves "" instead of ${DEPLOYED_SHA}`);
    expect(forged.log).not.toContain('matched=true');

    const served = waitForAlias([DEPLOYED_SHA]);

    expect(served.status, served.log).toBe(0);
    expect(served.written).toBe('checked=true\nmatched=true\n');
  });
});

describe('secret fingerprint read credential', () => {
  const workflowsDir = join(import.meta.dirname, '..', '..', '.github', 'workflows');
  const workflowFiles = readdirSync(workflowsDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

  it('never reaches a GitHub Actions workflow', () => {
    expect(workflowFiles).toContain(join(workflowsDir, 'prod-smoke.yml'));
    const mentions = workflowFiles.filter((file) => {
      const text = readFileSync(file, 'utf8').toLowerCase();
      return text.includes('secret_fingerprint_read_secret') || text.includes(SECRET_FINGERPRINT_READ_SECRET_HEADER);
    });
    expect(mentions).toEqual([]);
  });
});
