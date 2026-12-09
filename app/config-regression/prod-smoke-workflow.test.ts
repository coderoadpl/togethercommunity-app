import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

const executeStep = (name: string, env: Record<string, string>, files: Record<string, string> = {}) => {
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
    const written = readFileSync(output, 'utf8');
    return {
      status: result.status,
      log: `${result.stdout}${result.stderr}`,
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
  DISPATCH_SHA: '',
  DEPLOYMENT_SHA: DEPLOYED_SHA,
  PROD_BASE_URL: TENANT_HOST,
  SMOKE_TENANT: SMOKE_TENANT_SLUG,
  ...overrides,
});

const waitForAlias = (servedLines: readonly string[]) => {
  const stubs = mkdtempSync(join(tmpdir(), 'prod-smoke-stubs-'));
  try {
    const quoted = servedLines.map((line) => `'${line}'`).join(' ');
    const commands = {
      curl: '#!/bin/sh\nexit 0\n',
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
    });
  } finally {
    rmSync(stubs, { recursive: true, force: true });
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
      DEPLOYMENT_SHA: DEPLOYED_SHA,
      PROD_BASE_URL: prodBaseUrl,
      SMOKE_TENANT: SMOKE_TENANT_SLUG,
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

  it('lets an alias with no commit to compare through without marking it compared', () => {
    expect(runStep('Wait for the deployment to serve the expected commit', {
      BASE_URL: TENANT_HOST,
      EXPECTED_SHA: '',
    })).toEqual({ checked: 'false', matched: 'true' });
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
