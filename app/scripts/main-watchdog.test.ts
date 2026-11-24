import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SETTINGS,
  UNMEASURED_FAILURE,
  decideWatchdog,
  readAndDecide,
  unmeasuredVerdict,
  watchdogOutputs,
  watchdogSummary,
  type DeploymentRecord,
  type ServedCommit,
  type WatchdogInput,
  type WorkflowRun,
} from './main-watchdog.js';

const HEAD = '779b7198962c93afa06cd884be1bad3f13bd1780';
const PREVIOUS = '4c76b068c840a23fec1e462ed99de5311adf7125';
const COMMITTED_AT = '2026-11-24T18:32:18Z';

const minutesLater = (minutes: number): Date => new Date(Date.parse(COMMITTED_AT) + minutes * 60_000);

const run = (overrides: Partial<WorkflowRun> = {}): WorkflowRun => ({
  path: '.github/workflows/ci.yml',
  event: 'push',
  headBranch: 'main',
  status: 'completed',
  conclusion: 'success',
  ...overrides,
});

const deployment = (state: string | null, environment = 'Production'): DeploymentRecord => ({ environment, state });

const servesHead: ServedCommit = { ok: true, sha: HEAD };
const servesPrevious: ServedCommit = { ok: true, sha: PREVIOUS };
const unreachable: ServedCommit = { ok: false, error: 'TypeError ECONNREFUSED' };

const input = (overrides: Partial<WatchdogInput> = {}): WatchdogInput => ({
  head: { sha: HEAD, committedAt: COMMITTED_AT },
  now: minutesLater(60),
  runs: [run()],
  deployments: [deployment('success')],
  served: servesHead,
  settings: DEFAULT_SETTINGS,
  ...overrides,
});

const stateOf = (overrides: Partial<WatchdogInput>) => {
  const verdict = decideWatchdog(input(overrides));
  return Object.fromEntries(verdict.results.map((result) => [result.name, result.state]));
};

describe('decideWatchdog', () => {
  it.each([
    { label: 'one minute after the commit', minutes: 1, ci: 'pending', deploy: 'pending' },
    { label: 'just inside the ci grace', minutes: 9.9, ci: 'pending', deploy: 'pending' },
    { label: 'at the ci grace, inside the deployment grace', minutes: 10, ci: 'fail', deploy: 'pending' },
    { label: 'just inside the deployment grace', minutes: 19.9, ci: 'fail', deploy: 'pending' },
    { label: 'at the deployment grace', minutes: 20, ci: 'fail', deploy: 'fail' },
    { label: 'a commit dated in the future', minutes: -3, ci: 'pending', deploy: 'pending' },
  ])('never fails a check inside its grace period: $label', ({ minutes, ci, deploy }) => {
    const verdict = decideWatchdog(input({ now: minutesLater(minutes), runs: [], deployments: [], served: servesPrevious }));

    expect(Object.fromEntries(verdict.results.map((result) => [result.name, result.state])))
      .toEqual({ 'main-ci-run': ci, 'main-deployment': deploy });
    for (const result of verdict.results.filter((entry) => entry.state === 'pending')) {
      expect(result.reason).toMatch(/^not measured yet: /);
    }
  });

  it('reports nothing measured as pending, with an empty inventory and no failure', () => {
    const verdict = decideWatchdog(input({ now: minutesLater(5), runs: [], deployments: [], served: servesPrevious }));

    expect(verdict.outcome).toBe('pending');
    expect(verdict.checks).toEqual([]);
    expect(verdict.failing).toEqual([]);
    expect(verdict.headline).toMatch(/^main-watchdog: PENDING 779b719 — /);
  });

  it.each([
    { status: 'queued', conclusion: null },
    { status: 'in_progress', conclusion: null },
    { status: 'completed', conclusion: 'success' },
    { status: 'completed', conclusion: 'failure' },
    { status: 'completed', conclusion: 'cancelled' },
    { status: 'completed', conclusion: 'skipped' },
  ])('counts a ci push run as present when it is $status / $conclusion', ({ status, conclusion }) => {
    const verdict = decideWatchdog(input({ runs: [run({ status, conclusion })] }));

    expect(verdict.results.find((result) => result.name === 'main-ci-run')?.state).toBe('pass');
    expect(verdict.failing).toEqual([]);
  });

  it('fails main-ci-run when no ci run exists after the grace', () => {
    const verdict = decideWatchdog(input({ runs: [] }));

    expect(verdict.failing).toEqual(['main-ci-run']);
    expect(verdict.reason).toBe('main-ci-run: no ci push run for 779b719 on main 60 min after the commit');
  });

  it.each([
    { label: 'a pull_request run', runs: [run({ event: 'pull_request', headBranch: 'staging' })] },
    { label: 'a workflow_dispatch run', runs: [run({ event: 'workflow_dispatch' })] },
    { label: 'a push run on another branch', runs: [run({ headBranch: 'staging' })] },
    { label: 'a push run of another workflow', runs: [run({ path: '.github/workflows/codeql.yml' })] },
  ])('does not count $label for main-ci-run', ({ runs }) => {
    expect(stateOf({ runs })['main-ci-run']).toBe('fail');
  });

  it('names the other events it saw when only those exist', () => {
    const verdict = decideWatchdog(input({ runs: [run({ event: 'workflow_dispatch' }), run({ event: 'pull_request' })] }));

    expect(verdict.reason).toContain('(ci runs of other events only: pull_request, workflow_dispatch)');
  });

  it('passes main-deployment when production serves the head', () => {
    const verdict = decideWatchdog(input({ deployments: [] }));

    expect(verdict.outcome).toBe('measured');
    expect(verdict.checks).toEqual(['main-ci-run', 'main-deployment']);
    expect(verdict.failing).toEqual([]);
    expect(verdict.headline).toMatch(/^main-watchdog: GREEN 779b719 — /);
  });

  it.each(['queued', 'pending', 'in_progress', null])(
    'does not fail main-deployment while a production deployment of the head is %s',
    (state) => {
      const verdict = decideWatchdog(input({ served: servesPrevious, deployments: [deployment(state)] }));

      expect(verdict.failing).toEqual([]);
      expect(verdict.results.find((result) => result.name === 'main-deployment')?.reason)
        .toBe(`production serves 4c76b06; the production deployment of 779b719 is ${state ?? 'created'}`);
    },
  );

  it('fails main-deployment when production serves an older commit and no deployment exists', () => {
    const verdict = decideWatchdog(input({ served: servesPrevious, deployments: [] }));

    expect(verdict.failing).toEqual(['main-deployment']);
    expect(verdict.reason)
      .toBe('main-deployment: production serves 4c76b06, not 779b719, 60 min after the commit; no production deployment');
  });

  it('ignores deployments of other environments', () => {
    expect(stateOf({ served: servesPrevious, deployments: [deployment('in_progress', 'github-pages')] })['main-deployment'])
      .toBe('fail');
  });

  it.each(['success', 'failure', 'error', 'inactive'])(
    'fails main-deployment when production serves an older commit although the deployment reports %s',
    (state) => {
      const verdict = decideWatchdog(input({ served: servesPrevious, deployments: [deployment(state)] }));

      expect(verdict.failing).toEqual(['main-deployment']);
      expect(verdict.reason).toContain(`; production deployment ${state}`);
    },
  );

  it('falls back to a successful deployment record when health is unreachable', () => {
    const verdict = decideWatchdog(input({ served: unreachable, deployments: [deployment('success')] }));

    expect(verdict.failing).toEqual([]);
    expect(verdict.results.find((result) => result.name === 'main-deployment')?.reason)
      .toBe('health unreadable (TypeError ECONNREFUSED); the production deployment of 779b719 reports success');
  });

  it('fails main-deployment when health is unreachable and no deployment succeeded', () => {
    const verdict = decideWatchdog(input({ served: unreachable, deployments: [deployment('failure')] }));

    expect(verdict.failing).toEqual(['main-deployment']);
    expect(verdict.reason).toContain('health unreadable (TypeError ECONNREFUSED), not 779b719');
  });

  it('keeps an API read failure apart from a production fault', () => {
    const verdict = unmeasuredVerdict('HTTP 502', HEAD);

    expect(verdict.outcome).toBe('unmeasured');
    expect(verdict.checks).toEqual([]);
    expect(verdict.failing).toEqual([UNMEASURED_FAILURE]);
    expect(verdict.checks).not.toContain(UNMEASURED_FAILURE);
    expect(verdict.reason).toBe('cannot measure, GitHub API read failed: HTTP 502');
    expect(verdict.headline).toMatch(/^main-watchdog: UNMEASURED 779b719 — /);
  });

  describe('the 2026-11-24 incident: no push run, no deployment, the previous commit served', () => {
    const incident = (minutes: number) => decideWatchdog(input({
      now: minutesLater(minutes),
      runs: [],
      deployments: [],
      served: servesPrevious,
    }));

    it('fails only main-ci-run 15 minutes after the commit', () => {
      const verdict = incident(15);

      expect(verdict.outcome).toBe('measured');
      expect(verdict.checks).toEqual(['main-ci-run']);
      expect(verdict.failing).toEqual(['main-ci-run']);
      expect(verdict.reason).toBe('main-ci-run: no ci push run for 779b719 on main 15 min after the commit');
    });

    it('fails both checks 25 minutes after the commit', () => {
      const verdict = incident(25);

      expect(verdict.checks).toEqual(['main-ci-run', 'main-deployment']);
      expect(verdict.failing).toEqual(['main-ci-run', 'main-deployment']);
      expect(verdict.reason).toBe([
        'main-ci-run: no ci push run for 779b719 on main 25 min after the commit',
        'main-deployment: production serves 4c76b06, not 779b719, 25 min after the commit; no production deployment',
      ].join('; '));
      expect(verdict.headline).toMatch(/^main-watchdog: RED 779b719 — /);
    });
  });
});

describe('watchdog outputs', () => {
  it('writes checks, failing and reason in the shape alert-gate reads', () => {
    const verdict = decideWatchdog(input({ now: minutesLater(25), runs: [], deployments: [], served: servesPrevious }));

    expect(watchdogOutputs(verdict).split('\n')).toEqual([
      'outcome=measured',
      `head=${HEAD}`,
      'checks=main-ci-run,main-deployment',
      'failing=main-ci-run,main-deployment',
      `reason=${verdict.reason}`,
      '',
    ]);
  });

  it('keeps the reason on one line and escapes table cells', () => {
    const verdict = unmeasuredVerdict('bad\nline | pipe');

    expect(watchdogOutputs(verdict)).toContain('reason=cannot measure, GitHub API read failed: bad line | pipe\n');
    expect(watchdogSummary(decideWatchdog(input()))).toContain('| check | state | reason |');
    expect(watchdogSummary(verdict)).toContain('bad line \\| pipe');
  });
});

type Route = { status: number; body: unknown } | 'network-error';

const fakeFetch = (routes: Record<string, Route>, seen: string[]) =>
  async (url: string, init: { headers: Record<string, string> }) => {
    seen.push(`${url} auth=${init.headers['authorization'] === undefined ? 'none' : 'bearer'}`);
    const route = routes[url];
    if (route === undefined) throw new Error(`unexpected url ${url}`);
    if (route === 'network-error') throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    return { ok: route.status < 400, status: route.status, json: () => Promise.resolve(route.body) };
  };

const API = 'https://api.github.com/repos/example/app';
const incidentRoutes = (): Record<string, Route> => ({
  [`${API}/commits/main`]: { status: 200, body: { sha: HEAD, commit: { committer: { date: COMMITTED_AT } } } },
  [`${API}/actions/workflows/ci.yml/runs?head_sha=${HEAD}&per_page=100`]: { status: 200, body: { workflow_runs: [] } },
  [`${API}/deployments?sha=${HEAD}&environment=Production&per_page=100`]: { status: 200, body: [] },
  'https://prod.example.test/api/health': { status: 200, body: { ok: true, data: { sha: PREVIOUS } } },
});
const env = { GITHUB_REPOSITORY: 'example/app', PROD_HEALTH_HOST: 'prod.example.test', GITHUB_TOKEN: 'token' };
const noSleep = (): Promise<void> => Promise.resolve();

describe('readAndDecide', () => {
  it('reads the incident end to end and fails both checks', async () => {
    const seen: string[] = [];
    const verdict = await readAndDecide(env, {
      fetch: fakeFetch(incidentRoutes(), seen),
      sleep: noSleep,
      now: () => minutesLater(25),
    });

    expect(verdict.failing).toEqual(['main-ci-run', 'main-deployment']);
    expect(seen).toEqual([
      `${API}/commits/main auth=bearer`,
      `${API}/actions/workflows/ci.yml/runs?head_sha=${HEAD}&per_page=100 auth=bearer`,
      `${API}/deployments?sha=${HEAD}&environment=Production&per_page=100 auth=bearer`,
      'https://prod.example.test/api/health auth=none',
    ]);
  });

  it('reads the latest status of each production deployment', async () => {
    const routes = incidentRoutes();
    routes[`${API}/deployments?sha=${HEAD}&environment=Production&per_page=100`] = {
      status: 200,
      body: [{ id: 7, environment: 'Production' }],
    };
    routes[`${API}/deployments/7/statuses?per_page=1`] = { status: 200, body: [{ state: 'in_progress' }] };

    const verdict = await readAndDecide(env, { fetch: fakeFetch(routes, []), sleep: noSleep, now: () => minutesLater(25) });

    expect(verdict.failing).toEqual(['main-ci-run']);
  });

  it('reports a GitHub API failure as unmeasured after one retry', async () => {
    const routes = incidentRoutes();
    routes[`${API}/actions/workflows/ci.yml/runs?head_sha=${HEAD}&per_page=100`] = { status: 502, body: {} };
    const seen: string[] = [];

    const verdict = await readAndDecide(env, { fetch: fakeFetch(routes, seen), sleep: noSleep, now: () => minutesLater(25) });

    expect(verdict.outcome).toBe('unmeasured');
    expect(verdict.head).toBe(HEAD);
    expect(verdict.failing).toEqual([UNMEASURED_FAILURE]);
    expect(verdict.reason).toBe('cannot measure, GitHub API read failed: HTTP 502');
    expect(seen.filter((url) => url.includes('/runs?'))).toHaveLength(2);
  });

  it('does not retry a client error', async () => {
    const routes = incidentRoutes();
    routes[`${API}/commits/main`] = { status: 404, body: {} };
    const seen: string[] = [];

    const verdict = await readAndDecide(env, { fetch: fakeFetch(routes, seen), sleep: noSleep });

    expect(verdict.reason).toBe('cannot measure, GitHub API read failed: HTTP 404');
    expect(verdict.head).toBeNull();
    expect(seen).toHaveLength(1);
  });

  it('treats an unreachable health endpoint as evidence, not as an API failure', async () => {
    const routes = incidentRoutes();
    routes['https://prod.example.test/api/health'] = 'network-error';

    const verdict = await readAndDecide(env, { fetch: fakeFetch(routes, []), sleep: noSleep, now: () => minutesLater(25) });

    expect(verdict.outcome).toBe('measured');
    expect(verdict.reason).toContain('health unreadable (TypeError ECONNREFUSED)');
    expect(verdict.reason).not.toContain('prod.example.test');
  });

  it('reads anonymously without a token', async () => {
    const seen: string[] = [];
    await readAndDecide({ ...env, GITHUB_TOKEN: '' }, { fetch: fakeFetch(incidentRoutes(), seen), sleep: noSleep });

    expect(seen[0]).toBe(`${API}/commits/main auth=none`);
  });

  it('refuses to run without a repository or a health host', async () => {
    await expect(readAndDecide({ GITHUB_REPOSITORY: 'example/app' }, { fetch: fakeFetch({}, []) }))
      .rejects.toThrow('GITHUB_REPOSITORY and PROD_HEALTH_HOST must be set');
  });
});

describe('main-watchdog entry point', () => {
  it('runs on plain node through a symlinked directory and fails on missing settings', () => {
    const directory = mkdtempSync(join(tmpdir(), 'main-watchdog-link-'));
    try {
      const linked = join(directory, 'scripts');
      symlinkSync(import.meta.dirname, linked, 'dir');
      const result = spawnSync(process.execPath, [join(linked, 'main-watchdog.ts')], {
        encoding: 'utf8',
        timeout: 20_000,
        env: { PATH: process.env['PATH'] },
      });

      expect(result.status).toBe(1);
      expect(result.stdout).toContain('main-watchdog: GITHUB_REPOSITORY and PROD_HEALTH_HOST must be set');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
