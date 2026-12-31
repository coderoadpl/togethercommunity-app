import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { verifyRelease, verifyReleaseChecks } from './verify-release-checks.js';

const sha = 'a'.repeat(40);
const otherSha = 'b'.repeat(40);
const workflow = '.github/workflows/ci.yml';
const workflows = [workflow];
const run = {
  id: 100, path: workflow, event: 'push', head_branch: 'main', head_sha: sha,
  run_attempt: 1, status: 'completed', conclusion: 'success',
};
const env = {
  GITHUB_SHA: sha, GITHUB_REPOSITORY: 'owner/repo', GITHUB_TOKEN: 'test-token',
  REQUIRED_CI_WORKFLOWS: JSON.stringify(workflows),
};
const apiMock = (override: (path: string) => unknown | undefined = () => undefined) => vi.fn<typeof fetch>(async (url) => {
  const path = String(url).replace('https://api.github.com/repos/owner/repo/', '');
  const payload = override(path);
  if (payload !== undefined) return Response.json(payload);
  if (path.startsWith(`actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&`)) {
    return Response.json({ workflow_runs: [run] });
  }
  throw new Error(`Unexpected API request: ${path}`);
});

describe('release CI verification', () => {
  it('accepts the successful main push workflow for the exact SHA', () => {
    expect(verifyReleaseChecks(sha, workflows, [run])).toEqual([]);
  });

  it.each(['queued', 'in_progress', 'waiting', 'pending'])('refuses CI that is %s', (status) => {
    expect(verifyReleaseChecks(sha, workflows, [{ ...run, status, conclusion: null }])).toEqual([
      `${workflow} (main push) is ${status}/no conclusion for commit ${sha}`,
    ]);
  });

  it.each(['failure', 'skipped', 'neutral', 'timed_out', 'action_required', 'stale', null])(
    'refuses a completed workflow with conclusion %s', (conclusion) => {
      expect(verifyReleaseChecks(sha, workflows, [{ ...run, conclusion }])).toHaveLength(1);
    },
  );

  it('refuses a missing workflow and names its path and the commit', () => {
    expect(verifyReleaseChecks(sha, workflows, [])).toEqual([`${workflow} (main push) is missing for commit ${sha}`]);
  });

  it('accepts the latest green rerun after an older failed attempt', () => {
    expect(verifyReleaseChecks(sha, workflows, [{ ...run, conclusion: 'failure' }, { ...run, run_attempt: 2 }])).toEqual([]);
  });

  it('refuses the latest red rerun after an older green attempt', () => {
    expect(verifyReleaseChecks(sha, workflows, [run, { ...run, run_attempt: 2, conclusion: 'failure' }])).toEqual([
      `${workflow} (main push) is completed/failure for commit ${sha}`,
    ]);
  });

  it('does not use a prior successful workflow when a newer run is queued', () => {
    expect(verifyReleaseChecks(sha, workflows, [run, { ...run, id: 101, status: 'queued', conclusion: null }])).toHaveLength(1);
  });

  it('refuses green CI belonging to another SHA', () => {
    expect(verifyReleaseChecks(sha, workflows, [{ ...run, head_sha: otherSha }])).toEqual([
      `${workflow} (main push) is missing for commit ${sha}`,
    ]);
  });

  it.each([
    { event: 'pull_request' },
    { head_branch: 'staging' },
    { head_branch: null },
    { path: '.github/workflows/other-ci.yml' },
  ])('refuses evidence from another event, branch or workflow: %o', (overrides) => {
    expect(verifyReleaseChecks(sha, workflows, [{ ...run, ...overrides }])).toHaveLength(1);
  });

  it('explains cancellation and requires CI to be run again for the same commit', () => {
    const failures = verifyReleaseChecks(sha, workflows, [{ ...run, conclusion: 'cancelled' }]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(`CI (${workflow}) for commit ${sha} was cancelled`);
    expect(failures[0]).toContain('Newer pushes to main cancel CI');
    expect(failures[0]).toContain('CI must be run again for this commit and complete successfully before it can be released');
  });

  it('requires every configured workflow to be successful', () => {
    expect(verifyReleaseChecks(sha, [...workflows, '.github/workflows/additional-ci.yml'], [run])).toEqual([
      `.github/workflows/additional-ci.yml (main push) is missing for commit ${sha}`,
    ]);
  });
});

describe('GitHub API verification', () => {
  it('reads only exact-SHA workflow runs and accepts a verified release without PR checks or rules', async () => {
    const request = apiMock();
    await expect(verifyRelease(env, request)).resolves.toBe(sha);
    expect(request.mock.calls.map(([url]) => String(url))).toEqual([
      `https://api.github.com/repos/owner/repo/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&per_page=100&page=1`,
    ]);
    expect(request.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true);
  });

  it('paginates runs so an old green result cannot hide a newer failed run', async () => {
    const request = apiMock((path) => path.endsWith('page=1')
      ? { workflow_runs: Array.from({ length: 100 }, (_, id) => ({ ...run, id: id + 1 })) }
      : { workflow_runs: [{ ...run, id: 101, conclusion: 'failure' }] });
    await expect(verifyRelease(env, request)).rejects.toThrow(`${workflow} (main push) is completed/failure for commit ${sha}`);
    expect(request.mock.calls.some(([url]) => String(url).endsWith('page=2'))).toBe(true);
  });

  it.each([undefined, '', '[]', '{}', 'invalid', '["ci.yml"]', JSON.stringify([workflow, workflow])])(
    'fails closed before requesting GitHub when the configured list is invalid: %s', async (configured) => {
      const request = apiMock();
      await expect(verifyRelease({ ...env, REQUIRED_CI_WORKFLOWS: configured }, request)).rejects.toThrow();
      expect(request).not.toHaveBeenCalled();
    },
  );

  it('retries a server error before accepting CI', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ workflow_runs: [run] }));
    await expect(verifyRelease(env, request)).resolves.toBe(sha);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('refuses CI after three server errors', async () => {
    const request = vi.fn<typeof fetch>(async () => new Response('', { status: 502 }));
    await expect(verifyRelease(env, request)).rejects.toThrow('HTTP 502');
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('retries a network failure before accepting CI', async () => {
    const request = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('Network unavailable'))
      .mockResolvedValueOnce(Response.json({ workflow_runs: [run] }));
    await expect(verifyRelease(env, request)).resolves.toBe(sha);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('refuses CI after three request timeouts', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
      .mockImplementation(() => AbortSignal.abort(new DOMException('Request timed out', 'TimeoutError')));
    try {
      const request = vi.fn<typeof fetch>(async (_url, options) => {
        options?.signal?.throwIfAborted();
        return Response.json({ workflow_runs: [run] });
      });
      await expect(verifyRelease(env, request)).rejects.toThrow(`Cannot verify commit ${sha}`);
      expect(request).toHaveBeenCalledTimes(3);
      expect(timeout).toHaveBeenCalledTimes(3);
    } finally {
      timeout.mockRestore();
    }
  });

  it('retries timeouts while reading the response body and then refuses CI', async () => {
    const request = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({
      start(controller) { controller.error(new DOMException('Response body timed out', 'TimeoutError')); },
    })));
    await expect(verifyRelease(env, request)).rejects.toThrow('failed after 3 network attempts');
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('fails closed without retrying malformed response JSON', async () => {
    const request = vi.fn<typeof fetch>(async () => new Response('{'));
    await expect(verifyRelease(env, request)).rejects.toThrow('returned malformed JSON');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('fails closed without retrying when GitHub denies access', async () => {
    const request = vi.fn<typeof fetch>(async () => new Response('', { status: 403 }));
    await expect(verifyRelease(env, request)).rejects.toThrow(`Cannot verify commit ${sha}`);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('fails closed if GitHub returns malformed run data', async () => {
    await expect(verifyRelease(env, apiMock(() => ({ workflow_runs: [{ name: 'ci' }] })))).rejects.toThrow();
  });

  it('refuses a different workflow file even when its displayed name matches', async () => {
    const request = apiMock(() => ({ workflow_runs: [{ ...run, path: '.github/workflows/other-ci.yml', name: 'ci' }] }));
    await expect(verifyRelease(env, request)).rejects.toThrow(`${workflow} (main push) is missing for commit ${sha}`);
  });

  it('records the accepted run id, URL, SHA and latest attempt in the job summary', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'release-ci-summary-'));
    try {
      const summary = join(directory, 'summary.md');
      const request = apiMock(() => ({ workflow_runs: [{ ...run, conclusion: 'failure' }, { ...run, run_attempt: 2 }] }));
      await expect(verifyRelease({ ...env, GITHUB_STEP_SUMMARY: summary }, request)).resolves.toBe(sha);
      const content = readFileSync(summary, 'utf8');
      expect(content).toContain('[100](https://github.com/owner/repo/actions/runs/100)');
      expect(content).toContain('Attempt: 2');
      expect(content).toContain(sha);
      expect(content).toContain(workflow);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    { workflow_runs: [{ ...run, conclusion: 'failure' }] },
    { workflow_runs: [{ ...run, status: 'in_progress', conclusion: null }] },
    { workflow_runs: [{ ...run, conclusion: 'cancelled' }] },
    { workflow_runs: [] },
  ])('does not emit success evidence or rerun CI after refusal: %o', async (payload) => {
    const directory = mkdtempSync(join(tmpdir(), 'release-ci-refused-'));
    try {
      const summary = join(directory, 'summary.md');
      const request = apiMock(() => payload);
      await expect(verifyRelease({ ...env, GITHUB_STEP_SUMMARY: summary }, request)).rejects.toThrow(sha);
      expect(existsSync(summary)).toBe(false);
      expect(request.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});


describe('pre-signing API transport', () => {
  it.each([
    { pages: [{ workflow_runs: [run] }], apiExit: 1, accepted: false },
    { pages: { workflow_runs: [run] }, apiExit: 0, accepted: false },
    { pages: [{ workflow_runs: [{ ...run, run_attempt: null }] }], apiExit: 0, accepted: false },
    { pages: [{ workflow_runs: [] }], apiExit: 0, accepted: false },
    { pages: [{ workflow_runs: [{ ...run, conclusion: 'failure' }] },
      { workflow_runs: [{ ...run, run_attempt: 2 }] }], apiExit: 0, accepted: true },
    { pages: [{ workflow_runs: [run] },
      { workflow_runs: [{ ...run, id: 101, conclusion: 'failure' }] }], apiExit: 0, accepted: false },
  ])('fails closed on transport or invalid evidence and consumes every page: %o', ({ pages, apiExit, accepted }) => {
    const directory = mkdtempSync(join(tmpdir(), 'release-ci-transport-'));
    try {
      const bin = join(directory, 'bin');
      mkdirSync(bin);
      writeFileSync(join(directory, 'pages.json'), JSON.stringify(pages));
      writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncat "$CI_RUN_PAGES"\nexit "$CI_API_EXIT"\n`);
      chmodSync(join(bin, 'gh'), 0o755);
      const result = spawnSync('bash', [join(import.meta.dirname, 'verify-release-ci.sh')], {
        encoding: 'utf8', env: {
          ...process.env, ...env, GH_TOKEN: 'test-token', RUNNER_TEMP: directory,
          PATH: `${bin}:${process.env['PATH'] ?? ''}`,
          CI_RUN_PAGES: join(directory, 'pages.json'), CI_API_EXIT: String(apiExit),
        },
      });
      expect(result.status === 0, result.stderr).toBe(accepted);
      if (accepted) expect(result.stdout).toContain(`Accepted CI run 100 (https://github.com/owner/repo/actions/runs/100) for commit ${sha}`);
      else expect(result.stdout).not.toContain('Accepted CI run');
      if (apiExit !== 0) {
        expect(result.stderr).toContain(workflow);
        expect(result.stderr).toContain(sha);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
