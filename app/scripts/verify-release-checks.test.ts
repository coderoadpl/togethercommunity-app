import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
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

const response = (overrides: { status?: string; exit?: number; body?: unknown } = {}) => ({
  status: '200', exit: 0, body: { workflow_runs: [run] }, ...overrides,
});

const shellVerification = (responses: readonly ReturnType<typeof response>[]) => {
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
    return { result, requests: Number(readFileSync(counter, 'utf8')), argumentsUsed: readFileSync(query, 'utf8') };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

describe('release CI verification', () => {
  it('accepts the successful main push workflow for the exact SHA', () => {
    expect(verifyReleaseChecks(sha, workflows, [run])).toEqual([]);
  });

  it.each(['queued', 'in_progress', 'waiting', 'pending'])('refuses CI that is %s', (status) => {
    expect(verifyReleaseChecks(sha, workflows, [{ ...run, status, conclusion: null }])).toEqual([
      `CI (${workflow}) run 100 for commit ${sha} is unfinished (${status}/no conclusion).`,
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

  it('refuses every rerun even when the latest result is green', () => {
    const failures = verifyReleaseChecks(sha, workflows, [{ ...run, run_attempt: 2 }]);
    expect(failures[0]).toContain(`for commit ${sha} is on attempt 2`);
    expect(failures[0]).toContain('a rerun is not release evidence');
    expect(failures[0]).toContain('Release a newer commit whose CI passes on its first attempt.');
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

  it('requires a newer commit after cancellation', () => {
    const failures = verifyReleaseChecks(sha, workflows, [{ ...run, conclusion: 'cancelled' }]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(`CI (${workflow}) run 100 for commit ${sha} was cancelled`);
    expect(failures[0]).toContain('Release a newer commit whose CI passes on its first attempt.');
  });

  it('requires every configured workflow to be successful', () => {
    expect(verifyReleaseChecks(sha, [...workflows, '.github/workflows/additional-ci.yml'], [run])).toEqual([
      `.github/workflows/additional-ci.yml (main push) is missing for commit ${sha}`,
    ]);
  });
});

describe('shared release evidence for both verifiers', () => {
  it.each([
    { name: 'successful first attempt', pages: [{ workflow_runs: [run] }], accepted: true, message: '' },
    { name: 'missing run', pages: [{ workflow_runs: [] }], accepted: false, message: 'is missing' },
    { name: 'unfinished run', pages: [{ workflow_runs: [{ ...run, status: 'in_progress', conclusion: null }] }], accepted: false, message: 'is unfinished' },
    { name: 'failed run', pages: [{ workflow_runs: [{ ...run, conclusion: 'failure' }] }], accepted: false, message: 'did not succeed (failure)' },
    { name: 'cancelled run', pages: [{ workflow_runs: [{ ...run, conclusion: 'cancelled' }] }], accepted: false, message: 'was cancelled' },
    { name: 'green second attempt without history', pages: [{ workflow_runs: [{ ...run, run_attempt: 2 }] }], accepted: false, message: 'is on attempt 2' },
    ...['cancelled', 'failure'].map((conclusion) => ({
      name: `green second attempt after ${conclusion}`,
      pages: [{ workflow_runs: [{ ...run, conclusion }, { ...run, run_attempt: 2 }] }],
      accepted: false, message: 'is on attempt 2',
    })),
    { name: 'older failed run and newer green run', pages: [{ workflow_runs: [{ ...run, id: 99, conclusion: 'failure' }, run] }], accepted: false, message: 'run 99' },
    { name: 'older unfinished run and newer green run', pages: [{ workflow_runs: [{ ...run, id: 99, status: 'queued', conclusion: null }, run] }], accepted: false, message: 'is unfinished' },
    { name: 'two successful first attempts', pages: [{ workflow_runs: [{ ...run, id: 99 }, run] }], accepted: true, message: '' },
    { name: 'different SHA', pages: [{ workflow_runs: [{ ...run, head_sha: otherSha }] }], accepted: false, message: 'is missing' },
    ...[
      { path: '.github/workflows/other-ci.yml' }, { event: 'pull_request' }, { head_branch: 'staging' }, { head_branch: null },
    ].map((overrides) => ({
      name: `mismatched identity ${JSON.stringify(overrides)}`,
      pages: [{ workflow_runs: [{ ...run, ...overrides }] }], accepted: false, message: 'is missing',
    })),
    { name: 'unrelated failed run and matching green run', pages: [{ workflow_runs: [{ ...run, id: 99, head_sha: otherSha, conclusion: 'failure' }, run] }], accepted: true, message: '' },
    { name: 'older failed page and newer green page', pages: [
      { workflow_runs: Array.from({ length: 100 }, (_, id) => ({ ...run, id: id + 1, conclusion: id === 0 ? 'failure' : 'success' })) },
      { workflow_runs: [{ ...run, id: 101 }] },
    ], accepted: false, message: 'run 1' },
    { name: 'two JSON documents', pages: [`${JSON.stringify({ workflow_runs: [run] })}\n${JSON.stringify({ workflow_runs: [run] })}`], accepted: false, message: 'JSON' },
    { name: 'empty response', pages: [''], accepted: false, message: 'JSON' },
  ])('judges the same evidence in TypeScript and shell: $name', async ({ pages, accepted, message }) => {
    let page = 0;
    const request = vi.fn<typeof fetch>(async () => {
      const body = pages[page];
      page += 1;
      return new Response(typeof body === 'string' ? body : JSON.stringify(body));
    });
    if (accepted) await expect(verifyRelease(env, request)).resolves.toBe(sha);
    else await expect(verifyRelease(env, request)).rejects.toThrow(message);
    expect(request.mock.calls.map(([url]) => String(url))).toEqual(pages.map((_, index) =>
      `https://api.github.com/repos/owner/repo/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&per_page=100&page=${String(index + 1)}`));
    expect(request.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true);

    const { result, requests, argumentsUsed } = shellVerification(pages.map((body) => response({ body })));
    expect(result.status === 0, result.stderr).toBe(accepted);
    expect(requests).toBe(pages.length);
    expect(argumentsUsed).not.toContain('/attempts/');
    if (accepted) expect(result.stdout).toContain(`Accepted CI run 100 (https://github.com/owner/repo/actions/runs/100) for commit ${sha}`);
    else {
      expect(result.stderr).toContain(message);
      expect(result.stderr).toContain(workflow);
      expect(result.stderr).toContain(sha);
      expect(result.stdout).not.toContain('Accepted CI run');
    }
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
    await expect(verifyRelease(env, request)).rejects.toThrow(`CI (${workflow}) run 101 for commit ${sha} did not succeed (failure)`);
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

  it('records each accepted run id, URL, SHA and first attempt in the job summary', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'release-ci-summary-'));
    try {
      const summary = join(directory, 'summary.md');
      const request = apiMock(() => ({ workflow_runs: [run, { ...run, id: 101 }] }));
      await expect(verifyRelease({ ...env, GITHUB_STEP_SUMMARY: summary }, request)).resolves.toBe(sha);
      const content = readFileSync(summary, 'utf8');
      expect(content).toContain('[100](https://github.com/owner/repo/actions/runs/100)');
      expect(content).toContain('[101](https://github.com/owner/repo/actions/runs/101)');
      expect(content.match(/Attempt: 1/g)).toHaveLength(2);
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
    { workflow_runs: [{ ...run, run_attempt: 2 }] },
    { workflow_runs: [{ ...run, id: 99, conclusion: 'failure' }, run] },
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
  it('delivers authorization through a header file without exposing the token in any curl argument', () => {
    const directory = mkdtempSync(join(tmpdir(), 'release-ci-header-'));
    const token = randomUUID();
    try {
      const bin = join(directory, 'bin');
      const argumentsFile = join(directory, 'arguments');
      const headerFile = join(directory, 'header');
      mkdirSync(bin);
      writeFileSync(join(directory, 'page.json'), JSON.stringify({ workflow_runs: [run] }));
      writeFileSync(join(bin, 'curl'), [
        '#!/bin/sh', 'set -eu', String.raw`printf '%s\0' "$@" > "$CURL_ARGUMENTS"`,
        'while [ "$#" -gt 0 ]; do', '  case "$1" in',
        '    --header)',
        '      case "$2" in @*) cat "${2#@}" > "$CURL_HEADER" ;; esac',
        '      shift 2 ;;',
        '    --output) cp "$CI_PAGE" "$2"; shift 2 ;;',
        '    *) shift ;;', '  esac', 'done', 'printf 200', '',
      ].join('\n'));
      chmodSync(join(bin, 'curl'), 0o755);
      const result = spawnSync('bash', [join(import.meta.dirname, 'verify-release-ci.sh')], {
        encoding: 'utf8', env: {
          ...process.env, ...env, GH_TOKEN: token, RUNNER_TEMP: directory,
          PATH: `${bin}:${process.env['PATH'] ?? ''}`, CI_PAGE: join(directory, 'page.json'),
          CURL_ARGUMENTS: argumentsFile, CURL_HEADER: headerFile,
        },
      });
      expect(result.status, result.stderr).toBe(0);
      const argumentsUsed = readFileSync(argumentsFile, 'utf8').split('\0').slice(0, -1);
      expect(argumentsUsed.every((argument) => !argument.includes(token))).toBe(true);
      expect(argumentsUsed.some((argument) => argument.startsWith('@/dev/fd/'))).toBe(true);
      expect(readFileSync(headerFile, 'utf8')).toBe(`Authorization: Bearer ${token}\n`);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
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
      ...run, id: id + 1,
    })) } }), response({ body: { workflow_runs: [{ ...run, id: 101 }] } })], accepted: true, requests: 2, pagination: true },
    { responses: [response({ body: { workflow_runs: Array.from({ length: 100 }, (_, id) => ({
      ...run, id: id + 1, conclusion: 'failure',
    })) } }), response({ body: { workflow_runs: [{ ...run, id: 101 }] } })], accepted: false, requests: 2, pagination: true },
    { responses: [response({ body: { workflow_runs: Array.from({ length: 100 }, (_, id) => ({
      ...run, id: id + 1,
    })) } }), response({ body: { workflow_runs: [{ ...run, id: 101, conclusion: 'failure' }] } })], accepted: false, requests: 2, pagination: true },
  ])('bounds transient retries, refuses invalid evidence and consumes every page: %o', (fixture) => {
    const { responses, accepted, requests } = fixture;
    const { result, requests: requestCount, argumentsUsed } = shellVerification(responses);
    expect(result.status === 0, result.stderr).toBe(accepted);
    expect(requestCount).toBe(requests);
    expect(argumentsUsed).toContain(`https://api.github.com/repos/owner/repo/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&per_page=100&page=1`);
    expect(argumentsUsed.match(/^--max-time$/gm)).toHaveLength(requests);
    expect(argumentsUsed).toContain('--max-time\n15\n');
    expect(argumentsUsed).toContain('--connect-timeout\n5\n');
    if ('pagination' in fixture) expect(argumentsUsed).toContain('&page=2');
    expect(argumentsUsed).not.toContain('/attempts/');
    if (accepted) expect(result.stdout).toContain(`Accepted CI run 100 (https://github.com/owner/repo/actions/runs/100) for commit ${sha}`);
    else expect(result.stdout).not.toContain('Accepted CI run');
    if (!accepted && (responses[0]?.status !== '200' || responses[0]?.exit !== 0)) {
      expect(result.stderr).toContain(workflow);
      expect(result.stderr).toContain(sha);
    }
  });
});
