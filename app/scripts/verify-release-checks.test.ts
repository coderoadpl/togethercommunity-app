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
    expect(failures[0]).toContain('Only rerun CI if this commit is still the current main head');
    expect(failures[0]).toContain("If main has advanced, release its newer commit after that commit's CI succeeds");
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
  const response = (overrides: { status?: string; exit?: number; body?: unknown } = {}) => ({
    status: '200', exit: 0, body: { workflow_runs: [run] }, ...overrides,
  });

  it.each([
    { responses: [response()], accepted: true, requests: 1 },
    { responses: [response({ status: '502' }), response()], accepted: true, requests: 2 },
    { responses: [response({ exit: 6, status: '000' }), response()], accepted: true, requests: 2 },
    { responses: [response({ exit: 28, status: '000' }), response()], accepted: true, requests: 2 },
    { responses: [response({ exit: 28, status: '200' }), response()], accepted: true, requests: 2 },
    { responses: [response({ status: '503' })], accepted: false, requests: 3 },
    { responses: [response({ exit: 28, status: '000' })], accepted: false, requests: 3 },
    { responses: [response({ status: '403' }), response()], accepted: false, requests: 1 },
    { responses: [response({ status: '429' }), response()], accepted: false, requests: 1 },
    { responses: [response({ exit: 60, status: '000' }), response()], accepted: false, requests: 1 },
    { responses: [response({ body: { workflow_runs: {} } }), response()], accepted: false, requests: 1 },
    { responses: [response({ body: '{' }), response()], accepted: false, requests: 1 },
    { responses: [response({ body: { workflow_runs: [{ ...run, run_attempt: null }] } }), response()], accepted: false, requests: 1 },
    { responses: [response({ body: { workflow_runs: [] } })], accepted: false, requests: 1 },
    { responses: [response({ body: { workflow_runs: Array.from({ length: 100 }, (_, id) => ({
      ...run, id: id + 1, conclusion: 'failure',
    })) } }), response({ body: { workflow_runs: [{ ...run, run_attempt: 2 }] } })], accepted: true, requests: 2 },
    { responses: [response({ body: { workflow_runs: Array.from({ length: 100 }, (_, id) => ({
      ...run, id: id + 1,
    })) } }), response({ body: { workflow_runs: [{ ...run, id: 101, conclusion: 'failure' }] } })], accepted: false, requests: 2 },
  ])('bounds transient retries, refuses invalid evidence and consumes every page: %o', ({ responses, accepted, requests }) => {
    const directory = mkdtempSync(join(tmpdir(), 'release-ci-transport-'));
    try {
      const bin = join(directory, 'bin');
      const counter = join(directory, 'counter');
      const query = join(directory, 'query');
      mkdirSync(bin);
      writeFileSync(counter, '0');
      writeFileSync(join(directory, 'responses.json'), JSON.stringify(responses));
      writeFileSync(join(bin, 'curl'), [
        '#!/bin/sh', 'set -eu',
        String.raw`printf '%s\n' "$@" >> "$CI_QUERY"`,
        'counter=$(cat "$CI_COUNTER")', 'counter=$((counter + 1))',
        String.raw`printf '%s\n' "$counter" > "$CI_COUNTER"`,
        'output=', 'while [ "$#" -gt 0 ]; do',
        '  case "$1" in --output) output="$2"; shift 2 ;; *) shift ;; esac', 'done',
        String.raw`jq -c --argjson index "$((counter - 1))" '.[$index] // last' "$CI_RESPONSES" > "$CI_RESPONSE"`,
        String.raw`jq -r '.body | if type == "string" then . else tojson end' "$CI_RESPONSE" > "$output"`,
        String.raw`jq -r '.status' "$CI_RESPONSE"`,
        String.raw`exit "$(jq -r '.exit' "$CI_RESPONSE")"`, '',
      ].join('\n'));
      chmodSync(join(bin, 'curl'), 0o755);
      const result = spawnSync('bash', [join(import.meta.dirname, 'verify-release-ci.sh')], {
        encoding: 'utf8', env: {
          ...process.env, ...env, GH_TOKEN: 'test-token', RUNNER_TEMP: directory,
          PATH: `${bin}:${process.env['PATH'] ?? ''}`, CI_QUERY: query, CI_COUNTER: counter,
          CI_RESPONSES: join(directory, 'responses.json'), CI_RESPONSE: join(directory, 'response.json'),
        },
      });
      expect(result.status === 0, result.stderr).toBe(accepted);
      expect(Number(readFileSync(counter, 'utf8'))).toBe(requests);
      const argumentsUsed = readFileSync(query, 'utf8');
      expect(argumentsUsed).toContain(`https://api.github.com/repos/owner/repo/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&per_page=100&page=1`);
      expect(argumentsUsed.match(/^--max-time$/gm)).toHaveLength(requests);
      expect(argumentsUsed).toContain('--max-time\n15\n');
      expect(argumentsUsed).toContain('--connect-timeout\n5\n');
      if (responses.length > 1 && requests === 2 && responses[0]?.status === '200' && responses[0]?.exit === 0) {
        expect(argumentsUsed).toContain('&page=2');
      }
      if (accepted) expect(result.stdout).toContain(`Accepted CI run 100 (https://github.com/owner/repo/actions/runs/100) for commit ${sha}`);
      else expect(result.stdout).not.toContain('Accepted CI run');
      if (!accepted && (responses[0]?.status !== '200' || responses[0]?.exit !== 0)) {
        expect(result.stderr).toContain(workflow);
        expect(result.stderr).toContain(sha);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
