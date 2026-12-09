import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

import { API_PATHS, SCHEDULER_OPERATOR_SECRET_HEADER, SECRET_FINGERPRINT_READ_SECRET_HEADER } from '#core/contract/index.js';
import { SMOKE_TENANT_SLUG } from '#core/domain/index.js';

const workflowSchema = z.object({
  jobs: z.object({
    smoke: z.object({
      env: z.record(z.string()),
      steps: z.array(z.object({
        name: z.string().optional(),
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

const source = readFileSync(
  join(import.meta.dirname, '..', '..', '.github', 'workflows', 'prod-smoke.yml'),
  'utf8',
);
const workflow = workflowSchema.parse(parse(source));

const step = (name: string) => {
  const found = workflow.jobs.smoke.steps.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`prod-smoke has no step named "${name}"`);
  return found;
};

const runStep = (name: string, env: Record<string, string>, files: Record<string, string> = {}) => {
  const script = step(name).run;
  if (script === undefined) throw new Error(`prod-smoke step "${name}" runs no script`);
  const directory = mkdtempSync(join(tmpdir(), 'prod-smoke-workflow-'));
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

describe('prod-smoke workflow', () => {
  it('reseeds the smoke tenant with the operator secret before the checks', () => {
    const steps = workflow.jobs.smoke.steps.map((candidate) => candidate.name);
    const reseed = step('Reseed the smoke tenant');

    expect(steps.indexOf('Reseed the smoke tenant'))
      .toBeLessThan(steps.indexOf('Smoke the deployment'));
    expect(reseed.env?.['OPERATOR_SECRET'])
      .toBe('${{ secrets.OPERATOR_SECRET_PRODUCTION || secrets.PROD_OPERATOR_SECRET }}');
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
      DISPATCH_SHA: '',
      DEPLOYMENT_SHA: 'abc123',
      PROD_BASE_URL: prodBaseUrl,
      SMOKE_TENANT: SMOKE_TENANT_SLUG,
    });

    expect(outputs['tenant_base_url']).toBe(`https://${SMOKE_TENANT_SLUG}.togethercommunity.app`);
    expect(outputs['production']).toBe(production);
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

    expect(failures.env?.['ALIAS_MATCHED']).toBe('${{ steps.alias.outputs.matched }}');
    expect(failures.run).toContain('smoke.log');
    expect(failures.run).toContain('echo "checks=$measured"');
    expect(step('Gate the alert on a state change').with)
      .toMatchObject({ checks: '${{ steps.failures.outputs.checks }}' });
  });

  it('counts only passed and failed checks as measured, so a skipped one stays observe-only', () => {
    const outputs = runStep('Collect the failing checks', {
      RESEED_OUTCOME: 'success',
      ALIAS_MATCHED: 'true',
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

  it('signs the smoke member in with the secret it is seeded with', () => {
    const env = step('Smoke the deployment').env ?? {};

    expect(workflow.jobs.smoke.env['SMOKE_TENANT'])
      .toBe(`\${{ vars.SMOKE_TENANT || '${SMOKE_TENANT_SLUG}' }}`);
    expect(env['SMOKE_MEMBER_EMAIL']).toBe('${{ secrets.SMOKE_MEMBER_EMAIL }}');
    expect(env['SMOKE_MEMBER_PASSWORD']).toBe('${{ secrets.SMOKE_MEMBER_PASSWORD }}');
    expect(env).not.toHaveProperty('SMOKE_CREATOR_PASSWORD');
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
