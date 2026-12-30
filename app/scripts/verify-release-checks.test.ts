import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { deriveReleaseRequirements, verifyRelease, verifyReleaseChecks } from './verify-release-checks.js';

const repoRoot = join(import.meta.dirname, '..', '..');
const sha = 'a'.repeat(40);
const otherSha = 'b'.repeat(40);
const requiredCheck = { context: 'dispatch-ci', integration_id: 15368 };
const requirements = {
  workflow: '.github/workflows/ci.yml',
  branchChecks: [requiredCheck],
};
const check = {
  id: 1, name: 'dispatch-ci', head_sha: sha, status: 'completed', conclusion: 'success', app: { id: 15368 },
};
const run = {
  id: 100, path: requirements.workflow, event: 'push', head_branch: 'main', head_sha: sha,
  run_attempt: 1, status: 'completed', conclusion: 'success',
};
const green = (): Parameters<typeof verifyReleaseChecks>[2] => ({
  checks: [{ ...check }],
  runs: [{ ...run }],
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
  throw new Error(`Unexpected API request: ${path}`);
});

describe('release check verification', () => {
  it('accepts all required results for the exact SHA', () => {
    expect(verifyReleaseChecks(sha, requirements, green())).toEqual([]);
  });

  it.each(['queued', 'in_progress', 'waiting', 'pending'])('refuses a required check that is %s', (status) => {
    const evidence = green();
    evidence.checks[0] = { ...check, status, conclusion: null };
    expect(verifyReleaseChecks(sha, requirements, evidence)).toEqual([
      expect.stringContaining(`dispatch-ci is ${status}/no conclusion for commit ${sha}`),
    ]);
  });

  it.each(['failure', 'cancelled', 'skipped', 'neutral', 'timed_out', 'action_required', 'stale', null])(
    'refuses a completed required check with conclusion %s', (conclusion) => {
      const evidence = green();
      evidence.checks[0] = { ...check, conclusion };
      expect(verifyReleaseChecks(sha, requirements, evidence)).toHaveLength(1);
    },
  );

  it('refuses a required check absent from the exact SHA', () => {
    expect(verifyReleaseChecks(sha, requirements, { ...green(), checks: [] })).toContain(
      `dispatch-ci is missing for commit ${sha}`,
    );
  });

  it('accepts the latest green rerun after an older failed attempt', () => {
    const evidence = green();
    evidence.checks.unshift({ ...check, id: 0, conclusion: 'failure' });
    evidence.runs = [{ ...run, conclusion: 'failure' }, { ...run, run_attempt: 2 }];
    expect(verifyReleaseChecks(sha, requirements, evidence)).toEqual([]);
  });

  it('refuses a newer red rerun after an older green attempt', () => {
    const evidence = green();
    evidence.runs = [run, { ...run, run_attempt: 2, conclusion: 'failure' }];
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
    expect(verifyReleaseChecks(sha, requirements, evidence)).toHaveLength(1);
  });

  it('refuses a green workflow belonging to another SHA', () => {
    const evidence = green();
    evidence.runs = [{ ...run, head_sha: otherSha }];
    evidence.checks = [{ ...check, head_sha: otherSha }];
    expect(verifyReleaseChecks(sha, requirements, evidence)).toHaveLength(2);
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
    expect(verifyReleaseChecks(sha, requirements, { ...green(), runs: [{ ...run, ...overrides }] })).toHaveLength(1);
  });

  it.each(['queued', 'in_progress'])('refuses a required CI workflow that is %s', (status) => {
    const evidence = green();
    evidence.runs = [{ ...run, status, conclusion: null }];
    expect(verifyReleaseChecks(sha, requirements, evidence)).toEqual([
      `${requirements.workflow} (main push) is ${status}/no conclusion for commit ${sha}`,
    ]);
  });

  it.each(['failure', 'skipped', 'neutral', 'timed_out', null])('refuses an unsuccessful CI workflow: %s', (conclusion) => {
    expect(verifyReleaseChecks(sha, requirements, { ...green(), runs: [{ ...run, conclusion }] })).toHaveLength(1);
  });

  it('explains cancellation by newer main pushes and refuses release without rerunning CI', () => {
    const failures = verifyReleaseChecks(sha, requirements, { ...green(), runs: [{ ...run, conclusion: 'cancelled' }] });
    expect(failures).toEqual([
      `CI (${requirements.workflow}) for commit ${sha} was cancelled. Newer pushes to main cancel CI for earlier commits through the ci-refs/heads/main concurrency group. This commit cannot be released until CI has run successfully for it.`,
    ]);
  });
});

describe('release requirements', () => {
  it('requires live main checks and the CI workflow file stored in the repository', () => {
    expect(actualRequirements.branchChecks.map(({ context }) => context)).toEqual(['dispatch-ci', 'ai-review', 'promotion-guard']);
    expect(actualRequirements.workflow).toBe('.github/workflows/ci.yml');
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

  it('refuses a different workflow file even when its workflow and check names match', async () => {
    const request = apiMock((path) => path.startsWith('actions/workflows/ci.yml/runs?') ? {
      workflow_runs: [{ ...run, path: '.github/workflows/other-ci.yml', name: 'ci' }],
    } : undefined);
    await expect(verifyRelease(env, request)).rejects.toThrow(`${requirements.workflow} (main push) is missing for commit ${sha}`);
  });

  it('records the accepted run id, URL and latest attempt in the job summary', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'release-ci-summary-'));
    try {
      const summary = join(directory, 'summary.md');
      const request = apiMock((path) => path.startsWith('actions/workflows/ci.yml/runs?') ? {
        workflow_runs: [{ ...run, conclusion: 'failure' }, { ...run, run_attempt: 2 }],
      } : undefined);
      await expect(verifyRelease({ ...env, GITHUB_STEP_SUMMARY: summary }, request)).resolves.toBe(sha);
      const content = readFileSync(summary, 'utf8');
      expect(content).toContain(`[100](https://github.com/owner/repo/actions/runs/100)`);
      expect(content).toContain('Attempt: 2');
      expect(content).toContain(sha);
      expect(content).toContain(requirements.workflow);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('does not write an accepted run summary or rerun CI after cancellation', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'release-ci-cancelled-'));
    try {
      const summary = join(directory, 'summary.md');
      const request = apiMock((path) => path.startsWith('actions/workflows/ci.yml/runs?') ? {
        workflow_runs: [{ ...run, conclusion: 'cancelled' }],
      } : undefined);
      await expect(verifyRelease({ ...env, GITHUB_STEP_SUMMARY: summary }, request)).rejects.toThrow(`CI (${requirements.workflow}) for commit ${sha} was cancelled`);
      expect(existsSync(summary)).toBe(false);
      expect(request.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
