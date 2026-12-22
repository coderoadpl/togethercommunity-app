import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

import { API_PATHS } from '#core/contract/index.js';

const workflowSchema = z.object({
  permissions: z.record(z.string()).optional(),
  on: z.object({
    push: z.object({ branches: z.array(z.string()) }),
    schedule: z.array(z.object({ cron: z.string() })),
    workflow_dispatch: z.object({
      inputs: z.record(z.object({ description: z.string(), default: z.string() })),
    }),
  }),
  concurrency: z.object({ group: z.string(), 'cancel-in-progress': z.string() }).strict(),
  jobs: z.object({
    smoke: z.object({
      if: z.string().optional(),
      'timeout-minutes': z.number(),
      env: z.record(z.string()),
      steps: z.array(z.object({
        name: z.string().optional(),
        id: z.string().optional(),
        if: z.string().optional(),
        uses: z.string().optional(),
        'continue-on-error': z.boolean().optional(),
        env: z.record(z.string()).optional(),
        run: z.string().optional(),
        with: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
      })),
    }),
  }),
});

const workflow = workflowSchema.parse(parse(readFileSync(
  join(import.meta.dirname, '..', '..', '.github', 'workflows', 'staging-smoke.yml'),
  'utf8',
)));

const job = workflow.jobs.smoke;

const step = (name: string) => {
  const found = job.steps.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`staging-smoke has no step named "${name}"`);
  return found;
};

const runStep = (name: string, env: Record<string, string>, files: Record<string, string> = {}) => {
  const script = step(name).run;
  if (script === undefined) throw new Error(`staging-smoke step "${name}" runs no script`);
  const directory = mkdtempSync(join(tmpdir(), 'staging-smoke-workflow-'));
  try {
    for (const [file, content] of Object.entries(files)) writeFileSync(join(directory, file), content);
    const output = join(directory, 'github-output');
    writeFileSync(output, '');
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
      cwd: directory,
      encoding: 'utf8',
      timeout: 5_000,
      env: { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: output, ...env },
    });
    if (result.error !== undefined) throw result.error;
    expect(result.status, result.stderr).toBe(0);
    return Object.fromEntries(readFileSync(output, 'utf8').split('\n')
      .filter((line) => line.includes('='))
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const pollMinutes = Number(job.env['ALIAS_POLL_ATTEMPTS']) * Number(job.env['ALIAS_POLL_SECONDS'])
  / 60;

describe('staging-smoke workflow', () => {
  it('runs on every push to staging without waiting for a deployment event', () => {
    expect(workflow.on.push.branches).toEqual(['staging']);
    expect(job.if).toBeUndefined();
    expect(JSON.stringify(workflow.on)).not.toContain('deployment_status');
  });

  it('only lets a push cancel a smoke run in progress', () => {
    expect(workflow.concurrency).toEqual({
      group: 'staging-smoke',
      'cancel-in-progress': "${{ github.event_name == 'push' }}",
    });
  });

  it('also runs on a schedule and on demand, so a missing push cannot silence it', () => {
    expect(workflow.on.schedule.map((entry) => entry.cron)).toEqual(['17 6 * * *']);
    expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toEqual(['base_url', 'expected_sha']);
    expect(workflow.on.workflow_dispatch.inputs['base_url']?.default).toBe('');
    expect(workflow.on.workflow_dispatch.inputs['expected_sha']?.default).toBe('');
  });

  it('smokes the pushed commit and lets a dispatch name its own target', () => {
    const resolve = step('Resolve the deployment under test');

    expect(resolve.env).toMatchObject({
      EVENT_NAME: '${{ github.event_name }}',
      DISPATCH_BASE_URL: '${{ inputs.base_url }}',
      DISPATCH_SHA: '${{ inputs.expected_sha }}',
      PUSH_SHA: '${{ github.sha }}',
    });
    expect(resolve.run).toContain([
      'elif [ "$EVENT_NAME" = "push" ]; then',
      '  echo "base_url=$STAGING_HOST_URL" >> "$GITHUB_OUTPUT"',
      '  echo "expected_sha=$PUSH_SHA" >> "$GITHUB_OUTPUT"',
    ].join('\n'));
    expect(resolve.run).toContain([
      'else',
      '  echo "base_url=$STAGING_HOST_URL" >> "$GITHUB_OUTPUT"',
      '  echo "expected_sha=" >> "$GITHUB_OUTPUT"',
      'fi',
    ].join('\n'));
    expect(resolve.run).toContain('echo "base_url=${DISPATCH_BASE_URL:-$STAGING_HOST_URL}"');
  });

  it('hands the smoke member password only to the smoke step', () => {
    const smoke = step('Smoke the staging deployment');
    const smokeIndex = job.steps.indexOf(smoke);

    expect(smoke.env?.['SMOKE_MEMBER_PASSWORD']).toBe('${{ secrets.STAGING_SMOKE_MEMBER_PASSWORD }}');
    expect(job.env).not.toHaveProperty('SMOKE_MEMBER_PASSWORD');
    for (const earlier of job.steps.slice(0, smokeIndex)) {
      expect(earlier.env ?? {}).not.toHaveProperty('SMOKE_MEMBER_PASSWORD');
    }
  });

  it('waits for the staging alias to serve the expected commit before smoking', () => {
    const wait = step('Wait for the staging alias to serve the expected commit');

    expect(pollMinutes).toBe(15);
    expect(wait.if).toBe("steps.gate.outputs.run == 'true'");
    expect(wait.run).toContain('x-vercel-protection-bypass: $VERCEL_AUTOMATION_BYPASS_SECRET');
    expect(wait.run).toContain('"$STAGING_BASE_URL/api/health"');
    expect(wait.run).toContain("jq -r '.data.sha // \"\"'");
    expect(wait.run).toContain('sleep "$ALIAS_POLL_SECONDS"');
    expect(job['timeout-minutes']).toBeGreaterThan(pollMinutes);
  });

  it('reports a stale alias as its own failure without running the smoke', () => {
    const fail = step('Fail the run on a stale staging alias');

    expect(step('Smoke the staging deployment').if)
      .toBe("steps.gate.outputs.run == 'true' && steps.alias.outputs.matched == 'true'");
    expect(fail.if).toBe("steps.alias.outputs.matched == 'false'");
    expect(fail.run?.trimEnd()).toMatch(/(?:^|\n)\s*exit 1$/);
    expect(step('Collect the failing checks').run).toContain('failing="deployment-alias"');
  });

  it('gates alerts only after the alias step reported a result, even if the job fails', () => {
    expect(step('Gate the alert on a state change').if)
      .toBe("always() && steps.alias.outputs.matched != ''");
  });

  it('pages only on a state change, through the one gate every monitor shares', () => {
    const gate = step('Gate the alert on a state change');

    expect(step('Send an SMS alert').if).toBe(
      "steps.alert.outputs.should_page == 'true' && vars.STAGING_SMS_ALERTS == 'true'",
    );
    expect(gate.uses).toBe('./.github/actions/alert-gate');
    expect(gate.with)
      .toMatchObject({ monitor: 'staging-smoke.yml', environment: 'staging' });
    expect(job.steps.indexOf(gate)).toBeLessThan(job.steps.indexOf(step('Send an SMS alert')));
    expect(workflow.permissions?.['actions']).toBe('read');
  });

  it('sends recovery SMS only when the alert gate reports recovery and staging SMS is enabled', () => {
    expect(step('Send a recovery SMS').if)
      .toBe("steps.alert.outputs.recovered == 'true' && vars.STAGING_SMS_ALERTS == 'true'");
  });

  it('passes the expected commit to the smoke so it can catch an alias change after waiting', () => {
    expect(step('Smoke the staging deployment').env?.['EXPECTED_SHA'])
      .toBe('${{ steps.target.outputs.expected_sha }}');
  });

  it('smokes the staging tenant host against both database fingerprints', () => {
    expect(job.env['STAGING_HOST_URL']).toBe(
      "https://${{ vars.STAGING_HOST || 'acme.staging.togethercommunity.app' }}",
    );
    expect(job.env).not.toHaveProperty('SMOKE_TENANT');
    expect(step('Smoke the staging deployment').env?.['STAGING_BASE_URL'])
      .toBe('${{ steps.target.outputs.base_url }}');
    expect(job.env['PRODUCTION_DATABASE_FINGERPRINT'])
      .toBe('${{ vars.PRODUCTION_DATABASE_FINGERPRINT }}');
    expect(job.env['STAGING_DATABASE_FINGERPRINT'])
      .toBe('${{ vars.STAGING_DATABASE_FINGERPRINT }}');
  });

  it('drops the secrets staging cannot decrypt before measuring its health', () => {
    const sanitize = step('Sanitize the staging tenant secrets');

    expect(job.steps.indexOf(sanitize))
      .toBeLessThan(job.steps.indexOf(step('Smoke the staging deployment')));
    expect(sanitize.if)
      .toBe("steps.gate.outputs.run == 'true' && steps.alias.outputs.matched == 'true'");
    expect(sanitize.env?.['OPERATOR_SECRET'])
      .toBe('${{ secrets.OPERATOR_SECRET_STAGING || secrets.STAGING_OPERATOR_SECRET }}');
    expect(sanitize.run).toContain('x-vercel-protection-bypass: $VERCEL_AUTOMATION_BYPASS_SECRET');
    expect(sanitize.run).toContain('x-scheduler-operator-secret: $OPERATOR_SECRET');
    expect(sanitize.run).toContain(API_PATHS.sanitizeStagingSecrets);
  });

  it('skips the sanitize with a notice instead of failing when the operator secret is absent', () => {
    const sanitize = step('Sanitize the staging tenant secrets');

    expect(sanitize.run).toContain('if [ -z "$OPERATOR_SECRET" ]');
    expect(sanitize.run).toContain('::notice::');
    expect(sanitize['continue-on-error']).toBe(true);
  });

  it('tells the smoke whether the sanitize step ran', () => {
    const sanitize = step('Sanitize the staging tenant secrets');

    expect(sanitize.run).toContain('sanitized=false');
    expect(sanitize.run).toContain('sanitized=true');
    expect(step('Smoke the staging deployment').env?.['SANITIZED'])
      .toBe('${{ steps.sanitize.outputs.sanitized }}');
  });

  it('sends the protection bypass secret to the smoke only', () => {
    expect(step('Smoke the staging deployment').env?.['VERCEL_AUTOMATION_BYPASS_SECRET'])
      .toBe('${{ secrets.VERCEL_AUTOMATION_BYPASS_SECRET }}');
    expect(step('Smoke the staging deployment').run).toContain('pnpm run smoke:staging');
  });

  it('reads the resolved target and skips a foreign target only for a manual dispatch', () => {
    const gate = step('Decide whether the smoke can run');

    expect(gate.env?.['STAGING_BASE_URL']).toBe('${{ steps.target.outputs.base_url }}');
    expect(gate.env?.['EVENT_NAME']).toBe('${{ github.event_name }}');
    expect(gate.run).toContain([
      'if [ "$STAGING_BASE_URL" != "$STAGING_HOST_URL" ]; then',
      '  if [ "$EVENT_NAME" = "workflow_dispatch" ]; then',
      '    echo "::notice::$STAGING_BASE_URL is not the staging host; the bypass secret stays here"',
      '    echo "run=false" >> "$GITHUB_OUTPUT"',
      '    exit 0',
      '  fi',
      '  echo "::error::the resolved target is not the staging host; the staging deployment could not be measured"',
      '  exit 1',
      'fi',
    ].join('\n'));
  });

  it('requires the bypass secret after checking the target and before enabling the smoke', () => {
    const run = step('Decide whether the smoke can run').run ?? '';
    const foreignTarget = 'if [ "$STAGING_BASE_URL" != "$STAGING_HOST_URL" ]; then';
    const missingSecret = 'if [ -z "$VERCEL_AUTOMATION_BYPASS_SECRET" ]; then';

    expect(run).toContain(foreignTarget);
    expect(run).toContain([
      missingSecret,
      '  echo "::error::VERCEL_AUTOMATION_BYPASS_SECRET is missing; the staging deployment could not be measured"',
      '  exit 1',
      'fi',
    ].join('\n'));
    expect(run.indexOf(foreignTarget)).toBeLessThan(run.indexOf(missingSecret));
    expect(run.trimEnd().endsWith('echo "run=true" >> "$GITHUB_OUTPUT"')).toBe(true);
  });

  it('decides whether to smoke before installing dependencies', () => {
    const gate = step('Decide whether the smoke can run');
    const install = job.steps.findIndex((candidate) => candidate.run === 'pnpm install --frozen-lockfile');

    expect(job.steps.indexOf(gate)).toBeLessThan(install);
  });

  it('only lets staging secret sanitization fail without failing the job', () => {
    expect(step('Decide whether the smoke can run')['continue-on-error']).toBeUndefined();
    expect(job.steps.filter((candidate) => candidate['continue-on-error'] !== undefined))
      .toEqual([step('Sanitize the staging tenant secrets')]);
  });

  it('prints failing checks from an environment variable instead of interpolating shell code', () => {
    const fail = step('Fail the run on a failing smoke');

    expect(fail.env?.['SMOKE_FAILING']).toBe('${{ steps.smoke.outputs.failing }}');
    expect(fail.run).toContain('echo "::error::staging smoke failing checks: $SMOKE_FAILING"');
    expect(fail.run?.trimEnd()).toMatch(/(?:^|\n)\s*exit 1$/);
  });

  it('does not interpolate workflow expressions into any shell script', () => {
    for (const { name, run } of job.steps) {
      if (run !== undefined) expect(run, name).not.toContain('${{');
    }
  });

  it('passes green with the pin instruction while the staging fingerprint is unpinned', () => {
    expect(step('Smoke the staging deployment').run)
      .toContain("grep -q '^smoke:staging: unpinned=true' staging-smoke.log");
    expect(step('Fail the run on a failing smoke').if)
      .toBe("steps.smoke.outputs.failed == 'true' && steps.smoke.outputs.unpinned != 'true'");
    expect(step('Summarize the staging smoke').run).toContain('STAGING_DATABASE_FINGERPRINT');
    expect(step('Collect the failing checks').run).toContain('[ "$UNPINNED" != "true" ]');
  });

  it('counts only passed and failed checks as measured, so a skipped one stays observe-only', () => {
    const outputs = runStep('Collect the failing checks', {
      ALIAS_MATCHED: 'true',
      ALIAS_CHECKED: 'true',
      SMOKE_FAILING: 'health-deep',
      UNPINNED: '',
    }, {
      'staging-smoke.log': [
        '  [ok] health-attestation (120ms)',
        '  [failed] health-deep (40ms) — deep health returned HTTP 503',
        '  [warning] storage-presign (15ms) — unsanitized secrets',
        '  [skipped] auth-mail-serverless (0ms) — OPERATOR_SECRET is not configured',
        'smoke:staging: FAIL failing=health-deep',
        '',
      ].join('\n'),
    });

    expect(outputs).toEqual({
      failing: 'health-deep',
      checks: 'deployment-alias,health-attestation,health-deep',
    });
  });

  it('measures the alias only when it compared a commit', () => {
    const collect = step('Collect the failing checks');

    expect(collect.env?.['ALIAS_CHECKED']).toBe('${{ steps.alias.outputs.checked }}');
    expect(runStep('Collect the failing checks', {
      ALIAS_MATCHED: 'true',
      ALIAS_CHECKED: 'false',
      SMOKE_FAILING: '',
      UNPINNED: '',
    })).toEqual({ failing: '', checks: '' });
    expect(runStep('Collect the failing checks', {
      ALIAS_MATCHED: 'false',
      ALIAS_CHECKED: 'true',
      SMOKE_FAILING: '',
      UNPINNED: '',
    })).toEqual({ failing: 'deployment-alias', checks: 'deployment-alias' });
    expect(runStep('Wait for the staging alias to serve the expected commit', {
      STAGING_BASE_URL: 'https://acme.staging.togethercommunity.app',
      EXPECTED_SHA: '',
      VERCEL_AUTOMATION_BYPASS_SECRET: '',
    })).toEqual({ checked: 'false', matched: 'true' });
  });

  it('leaves the alias wait only on a full commit id and records anything else as empty', () => {
    const expected = '0123456789abcdef0123456789abcdef01234567';
    const stubs = mkdtempSync(join(tmpdir(), 'staging-smoke-stubs-'));
    try {
      const commands = {
        curl: '#!/bin/sh\nexit 0\n',
        jq: `#!/bin/sh\ncat > /dev/null\nprintf '%s\\n' '${expected}' 'matched=true'\n`,
        sleep: '#!/bin/sh\nexit 0\n',
      };
      for (const [command, content] of Object.entries(commands)) {
        writeFileSync(join(stubs, command), content);
        chmodSync(join(stubs, command), 0o755);
      }
      const output = join(stubs, 'github-output');
      writeFileSync(output, '');
      const result = spawnSync('bash', [
        '--noprofile', '--norc', '-eo', 'pipefail', '-c',
        step('Wait for the staging alias to serve the expected commit').run ?? '',
      ], {
        cwd: stubs,
        encoding: 'utf8',
        timeout: 5_000,
        env: {
          PATH: `${stubs}:${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: output,
          ALIAS_POLL_ATTEMPTS: '2',
          ALIAS_POLL_SECONDS: '0',
          STAGING_BASE_URL: 'https://acme.staging.togethercommunity.app',
          EXPECTED_SHA: expected,
          VERCEL_AUTOMATION_BYPASS_SECRET: 'bypass',
        },
      });

      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(output, 'utf8')).toBe('checked=true\nserved=\nmatched=false\n');
    } finally {
      rmSync(stubs, { recursive: true, force: true });
    }
  });

  it('keeps an unpinned database fingerprint out of the measured and the failing checks', () => {
    expect(runStep('Collect the failing checks', {
      ALIAS_MATCHED: 'true',
      ALIAS_CHECKED: 'true',
      SMOKE_FAILING: 'database-fingerprint',
      UNPINNED: 'true',
    }, {
      'staging-smoke.log': [
        '  [ok] health-attestation (120ms)',
        '  [failed] database-fingerprint (1ms) — STAGING_DATABASE_FINGERPRINT is not set',
        'smoke:staging: unpinned=true',
        'smoke:staging: FAIL failing=database-fingerprint',
        '',
      ].join('\n'),
    })).toEqual({ failing: '', checks: 'deployment-alias,health-attestation' });
  });

  it('pages the on-call number with the failing checks', () => {
    const alert = step('Send an SMS alert');

    expect(String(alert.with?.['message']))
      .toBe('Together STAGING smoke FAILED: ${{ steps.alert.outputs.pageable }}');
    expect(alert.with?.['aws-access-key-id']).toBe('${{ secrets.ALERT_AWS_ACCESS_KEY_ID }}');
    expect(alert.with?.['aws-secret-access-key'])
      .toBe('${{ secrets.ALERT_AWS_SECRET_ACCESS_KEY }}');
    expect(alert.with?.['phone-number']).toBe('${{ secrets.ALERT_SMS_PHONE }}');
  });
});
