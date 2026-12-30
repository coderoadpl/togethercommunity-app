import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

import { deriveReleaseRequirements, verifyRelease, verifyReleaseChecks } from './verify-release-checks.js';

const repoRoot = join(import.meta.dirname, '..', '..');
const sha = 'a'.repeat(40);
const otherSha = 'b'.repeat(40);
const requiredCheck = { context: 'dispatch-ci', integration_id: 15368 };
const requirements = {
  workflow: '.github/workflows/ci.yml',
  ciChecks: ['check', 'smoke', 'e2e (auth)'],
  branchChecks: [requiredCheck],
};
const check = {
  id: 1, name: 'dispatch-ci', head_sha: sha, status: 'completed', conclusion: 'success', app: { id: 15368 },
};
const run = {
  id: 100, path: requirements.workflow, event: 'push', head_branch: 'main', head_sha: sha,
  run_attempt: 1, status: 'completed', conclusion: 'success',
};
const job = {
  id: 2, name: 'check', head_sha: sha, run_id: 100, run_attempt: 1, status: 'completed', conclusion: 'success',
};
const green = (): Parameters<typeof verifyReleaseChecks>[2] => ({
  checks: [{ ...check }],
  runs: [{ ...run }],
  jobs: requirements.ciChecks.map((name, index) => ({ ...job, id: index + 2, name })),
});
const rules = [{ type: 'required_status_checks', parameters: { required_status_checks: [
  requiredCheck,
  { context: 'ai-review', integration_id: 15368 },
  { context: 'promotion-guard', integration_id: 15368 },
] } }];

const actualRequirements = deriveReleaseRequirements(repoRoot, rules);

const env = { GITHUB_SHA: sha, GITHUB_REPOSITORY: 'owner/repo', GITHUB_TOKEN: 'test-token' };
const apiMock = (override: (path: string) => unknown | undefined = () => undefined) => vi.fn<typeof fetch>(async (url) => {
  const path = String(url).replace('https://api.github.com/repos/owner/repo/', '');
  const payload = override(path);
  if (payload !== undefined) return Response.json(payload);
  if (path === 'rules/branches/main') return Response.json(rules);
  if (path.startsWith(`commits/${sha}/check-runs?`)) return Response.json({ check_runs: rules[0]?.parameters.required_status_checks
    .map((required, index) => ({ ...check, id: index + 1, name: required.context })) });
  if (path.startsWith('actions/workflows/ci.yml/runs?')) return Response.json({ workflow_runs: [run] });
  if (path.startsWith('actions/runs/100/jobs?')) return Response.json({ jobs: actualRequirements.ciChecks
    .map((name, index) => ({ ...job, id: index + 10, name })) });
  throw new Error(`Unexpected API request: ${path}`);
});

describe('release check verification', () => {
  it('accepts all required results for the exact SHA', () => {
    expect(verifyReleaseChecks(sha, requirements, green())).toEqual([]);
  });

  it.each(['queued', 'in_progress', 'waiting', 'pending'])('refuses a required job that is %s', (status) => {
    const evidence = green();
    evidence.jobs[0] = { ...job, status, conclusion: null };
    expect(verifyReleaseChecks(sha, requirements, evidence)).toEqual([
      expect.stringContaining(`check is ${status}/no conclusion for commit ${sha}`),
    ]);
  });

  it.each(['failure', 'cancelled', 'skipped', 'neutral', 'timed_out', 'action_required', 'stale', null])(
    'refuses a completed required job with conclusion %s', (conclusion) => {
      const evidence = green();
      evidence.jobs[0] = { ...job, conclusion };
      expect(verifyReleaseChecks(sha, requirements, evidence)).toHaveLength(1);
    },
  );

  it('refuses a required check absent from the exact SHA', () => {
    expect(verifyReleaseChecks(sha, requirements, { ...green(), checks: [] })).toContain(
      `dispatch-ci is missing for commit ${sha}`,
    );
  });

  it('refuses a required CI matrix job that is absent even if the workflow is successful', () => {
    const evidence = green();
    evidence.jobs = evidence.jobs.filter(({ name }) => name !== 'e2e (auth)');
    expect(verifyReleaseChecks(sha, requirements, evidence)).toContain(
      `${requirements.workflow}: e2e (auth) is missing for commit ${sha}`,
    );
  });

  it('accepts the latest green rerun after an older failed attempt', () => {
    const evidence = green();
    evidence.checks.unshift({ ...check, id: 0, conclusion: 'failure' });
    evidence.runs = [{ ...run, run_attempt: 2 }];
    evidence.jobs.unshift({ ...job, conclusion: 'failure' });
    evidence.jobs.push({ ...job, id: 20, run_attempt: 2 });
    expect(verifyReleaseChecks(sha, requirements, evidence)).toEqual([]);
  });

  it('refuses a newer red rerun after an older green attempt', () => {
    const evidence = green();
    evidence.runs = [{ ...run, run_attempt: 2 }];
    evidence.jobs.push({ ...job, id: 20, run_attempt: 2, conclusion: 'failure' });
    expect(verifyReleaseChecks(sha, requirements, evidence)).toHaveLength(1);
  });

  it('refuses a newer required check that is still in progress', () => {
    const evidence = green();
    evidence.checks.push({ ...check, id: 20, status: 'in_progress', conclusion: null });
    expect(verifyReleaseChecks(sha, requirements, evidence)).toHaveLength(1);
  });

  it('does not use a prior successful workflow when a newer run is queued', () => {
    const evidence = green();
    evidence.runs.push({ ...run, id: 101, status: 'queued', conclusion: null });
    expect(verifyReleaseChecks(sha, requirements, evidence)).toHaveLength(4);
  });

  it('refuses a green workflow belonging to another SHA', () => {
    const evidence = green();
    evidence.runs = [{ ...run, head_sha: otherSha }];
    evidence.checks = [{ ...check, head_sha: otherSha }];
    evidence.jobs = evidence.jobs.map((entry) => ({ ...entry, head_sha: otherSha }));
    expect(verifyReleaseChecks(sha, requirements, evidence)).toHaveLength(5);
  });

  it('refuses a check with the same name from another integration', () => {
    const evidence = green();
    evidence.checks = [{ ...check, app: { id: 999 } }];
    expect(verifyReleaseChecks(sha, requirements, evidence)).toContain(`dispatch-ci is missing for commit ${sha}`);
  });

  it.each([
    { event: 'pull_request' },
    { head_branch: 'staging' },
    { path: '.github/workflows/prod-smoke.yml' },
  ])('refuses workflow evidence from another event, branch or workflow: %o', (overrides) => {
    expect(verifyReleaseChecks(sha, requirements, { ...green(), runs: [{ ...run, ...overrides }] })).toHaveLength(4);
  });

  it('does not accept an unrelated successful smoke job', () => {
    const evidence = green();
    evidence.jobs = evidence.jobs.map((entry) => entry.name === 'smoke' ? { ...entry, run_id: 200 } : entry);
    expect(verifyReleaseChecks(sha, requirements, evidence)).toContain(`${requirements.workflow}: smoke is missing for commit ${sha}`);
  });
});

describe('release requirements', () => {
  it('includes live main requirements and the full CI push suite, including advisory jobs', () => {
    expect(actualRequirements.branchChecks.map(({ context }) => context)).toEqual(['dispatch-ci', 'ai-review', 'promotion-guard']);
    expect(actualRequirements.ciChecks).toEqual([
      'plan', 'check', 'dependency-audit', 'telemetry-mongodb', 'visual', 'smoke',
      'e2e (auth)', 'e2e (team-admins)', 'e2e (poc)', 'e2e (subs)', 'e2e (marketing)', 'e2e (coupon)',
      'e2e (public-authz)', 'e2e (member-activity)', 'e2e (member-shell)', 'e2e (impersonation)',
      'e2e (two-factor)', 'e2e (image-assets)', 'e2e (custom-domain)', 'e2e (meta-capi)',
      'backup-image', 'dispatch-ci', 'release-tag',
    ]);
  });

  it('includes additional required branch checks instead of relying on a frozen allowlist', () => {
    const result = deriveReleaseRequirements(repoRoot, [
      ...rules, { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'new-gate', integration_id: null }] } },
    ]);
    expect(result.branchChecks).toContainEqual({ context: 'new-gate', integration_id: null });
  });

  it('fails closed if a known main branch requirement disappears', () => {
    expect(() => deriveReleaseRequirements(repoRoot, [])).toThrow('main rules are missing expected required check');
  });

  it('fails closed on malformed required check rules', () => {
    expect(() => deriveReleaseRequirements(repoRoot, [{ type: 'required_status_checks', parameters: {} }])).toThrow();
  });
});

describe('GitHub API verification', () => {
  it('uses GET and exact SHA filters and accepts a verified release', async () => {
    const request = apiMock();
    await expect(verifyRelease(env, request)).resolves.toBe(sha);
    expect(request.mock.calls.map(([url]) => String(url))).toContain(
      `https://api.github.com/repos/owner/repo/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&per_page=100&page=1`,
    );
    expect(request.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true);
  });

  it('paginates checks so an old green result cannot hide a new failed one', async () => {
    const request = apiMock((path) => {
      if (path.startsWith(`commits/${sha}/check-runs?`) && path.endsWith('page=1')) {
        return { check_runs: Array.from({ length: 100 }, (_, id) => ({ ...check, id: id + 1, name: 'unrelated' })) };
      }
      if (path.startsWith(`commits/${sha}/check-runs?`) && path.endsWith('page=2')) {
        return { check_runs: [{ ...check, id: 101, conclusion: 'failure' }] };
      }
      return undefined;
    });
    await expect(verifyRelease(env, request)).rejects.toThrow(`dispatch-ci is completed/failure for commit ${sha}`);
    expect(request.mock.calls.some(([url]) => String(url).endsWith('page=2'))).toBe(true);
  });

  it('fails closed if GitHub denies access', async () => {
    await expect(verifyRelease(env, vi.fn<typeof fetch>(async () => new Response('', { status: 403 }))))
      .rejects.toThrow(`Cannot verify commit ${sha}`);
  });

  it('fails closed if GitHub returns malformed check data', async () => {
    const request = apiMock((path) => path.startsWith('commits/') ? { check_runs: [{ name: 'dispatch-ci' }] } : undefined);
    await expect(verifyRelease(env, request)).rejects.toThrow();
  });

  it('refuses a failed advisory test job even when the CI workflow conclusion is successful', async () => {
    const request = apiMock((path) => path.startsWith('actions/runs/100/jobs?') ? {
      jobs: actualRequirements.ciChecks.map((name, index) => ({
        ...job, id: index + 10, name, conclusion: name === 'telemetry-mongodb' ? 'failure' : 'success',
      })),
    } : undefined);
    await expect(verifyRelease(env, request)).rejects.toThrow(
      `${requirements.workflow}: telemetry-mongodb is completed/failure for commit ${sha}`,
    );
  });
});

it('gates signing and approval on verification and pins both checkouts to the same SHA', () => {
  const workflow = z.object({
    jobs: z.record(z.object({
      needs: z.array(z.string()).optional(),
      environment: z.string().optional(),
      permissions: z.record(z.string()),
      outputs: z.record(z.string()).optional(),
      steps: z.array(z.object({
        uses: z.string().optional(),
        with: z.record(z.unknown()).optional(),
        run: z.string().optional(),
      }).passthrough()),
    }).passthrough()),
  }).parse(parse(readFileSync(join(repoRoot, '.github/workflows/release-production.yml'), 'utf8')));
  const verify = workflow.jobs['verify'];
  const publish = workflow.jobs['publish'];
  expect(verify?.environment).toBeUndefined();
  expect(verify?.permissions).toEqual({ contents: 'read', checks: 'read', actions: 'read' });
  expect(publish?.permissions).toEqual({ contents: 'read', packages: 'write', 'id-token': 'write' });
  expect(publish?.needs).toEqual(['verify']);
  expect(publish?.environment).toBe('k3s-release-signing');
  expect(verify?.outputs?.['verified_sha']).toBe('${{ steps.verify.outputs.verified_sha }}');
  for (const target of [verify, publish]) {
    const checkout = target?.steps.find(({ uses }) => uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['ref']).toBe('${{ github.sha }}');
  }
  const signing = publish?.steps.find(({ run: command }) => command?.includes('cosign sign'))?.run ?? '';
  expect(signing).toContain('assert_verified_commit\n          cosign sign'.replace(/          /g, ''));
  expect(signing.match(/^assert_verified_commit$/gm)).toHaveLength(2);
});

it.each([
  { checkout: sha, verified: sha, workflow: sha, expected: 0 },
  { checkout: otherSha, verified: sha, workflow: sha, expected: 1 },
  { checkout: sha, verified: otherSha, workflow: sha, expected: 1 },
  { checkout: sha, verified: sha, workflow: otherSha, expected: 1 },
  { checkout: sha, verified: '', workflow: sha, expected: 1 },
])('checks the actual signing guard against mismatched revisions: %o', ({ checkout, verified, workflow, expected }) => {
  const parsed = z.object({ jobs: z.object({ publish: z.object({ steps: z.array(z.object({
    run: z.string().optional(),
  })) }) }) }).parse(parse(readFileSync(join(repoRoot, '.github/workflows/release-production.yml'), 'utf8')));
  const signing = parsed.jobs.publish.steps.find(({ run: command }) => command?.includes('cosign sign'))?.run ?? '';
  const firstAssertion = signing.indexOf('assert_verified_commit\n');
  expect(firstAssertion).toBeGreaterThan(0);
  const guard = signing.slice(0, firstAssertion + 'assert_verified_commit\n'.length);
  const result = spawnSync('bash', ['--noprofile', '--norc', '-c', `git() { printf '%s\\n' "$CHECKOUT_SHA"; }\n${guard}`], {
    encoding: 'utf8',
    env: { ...process.env, CHECKOUT_SHA: checkout, VERIFIED_SHA: verified, GITHUB_SHA: workflow },
  });
  expect(result.status, result.stderr).toBe(expected);
  if (expected !== 0) expect(result.stdout).toContain(`does not match verified commit ${verified}`);
});
