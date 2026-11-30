import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { decideAlert, type AlertGateState } from './alert-gate.js';
import {
  DEFAULT_SETTINGS,
  MAX_RETRY_WAIT_MS,
  READ_DEADLINE_MS,
  RETRY_DELAY_MS,
  WATCHDOG_CHECK,
  WATCHDOG_UNREACHABLE,
  decideWatchdog,
  readAndDecide,
  unreachableVerdict,
  watchdogOutputs,
  watchdogSummary,
  type ReadOptions,
  type ServedCommit,
  type WatchdogInput,
  type WatchdogVerdict,
  type WorkflowRun,
} from './main-watchdog.js';

const HEAD = '779b7198962c93afa06cd884be1bad3f13bd1780';
const PREVIOUS = '4c76b068c840a23fec1e462ed99de5311adf7125';
const NEXT = '0d4bd9e2a5c7f81b3e6a9c2d4f708192a3b4c5d6';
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

const serves = (sha: string): ServedCommit => ({ ok: true, sha });
const servesHead = serves(HEAD);
const servesPrevious = serves(PREVIOUS);
const unreachable: ServedCommit = { ok: false, error: 'TypeError ECONNREFUSED' };

const input = (overrides: Partial<WatchdogInput> = {}): WatchdogInput => ({
  head: { sha: HEAD, committedAt: COMMITTED_AT },
  now: minutesLater(60),
  runs: [run()],
  productionDeployments: 1,
  served: servesHead,
  acknowledgedSha: '',
  settings: DEFAULT_SETTINGS,
  ...overrides,
});

const partStates = (verdict: WatchdogVerdict) =>
  Object.fromEntries(verdict.parts.map((part) => [part.name, part.state]));

const part = (verdict: WatchdogVerdict, name: string) => verdict.parts.find((entry) => entry.name === name);

describe('decideWatchdog', () => {
  it.each([
    { label: 'one minute after the commit', minutes: 1, ci: 'not measured', deploy: 'not measured' },
    { label: 'just inside the ci grace', minutes: 9.9, ci: 'not measured', deploy: 'not measured' },
    { label: 'at the ci grace, inside the deployment grace', minutes: 10, ci: 'fail', deploy: 'not measured' },
    { label: 'past the old 20-minute deployment grace', minutes: 20, ci: 'fail', deploy: 'not measured' },
    { label: 'just inside the deployment grace', minutes: 29.9, ci: 'fail', deploy: 'not measured' },
    { label: 'at the deployment grace', minutes: 30, ci: 'fail', deploy: 'fail' },
    { label: 'a commit dated in the future', minutes: -3, ci: 'not measured', deploy: 'not measured' },
  ])('judges each part only after its grace: $label', ({ minutes, ci, deploy }) => {
    const verdict = decideWatchdog(input({ now: minutesLater(minutes), runs: [], served: servesPrevious }));

    expect(partStates(verdict)).toEqual({ 'ci run': ci, deployment: deploy });
    for (const entry of verdict.parts.filter((candidate) => candidate.state === 'not measured')) {
      expect(entry.reason).toMatch(/^not measured yet, /);
    }
  });

  it.each([
    { label: 'ci run missing, deployment inside its grace', minutes: 15, runs: [], served: servesPrevious, outcome: 'failing' },
    { label: 'ci run present, deployment inside its grace', minutes: 15, runs: [run()], served: servesHead, outcome: 'pending' },
    { label: 'nothing past its grace', minutes: 5, runs: [], served: servesPrevious, outcome: 'pending' },
    { label: 'both parts pass', minutes: 30, runs: [run()], served: servesHead, outcome: 'green' },
    { label: 'ci run present, production serves an older commit', minutes: 30, runs: [run()], served: servesPrevious, outcome: 'failing' },
    { label: 'ci run missing, production serves the head', minutes: 30, runs: [], served: servesHead, outcome: 'failing' },
    { label: 'ci run present, health unreadable', minutes: 60, runs: [run()], served: unreachable, outcome: 'pending' },
    { label: 'ci run missing, health unreadable', minutes: 60, runs: [], served: unreachable, outcome: 'failing' },
  ])('reports $outcome when $label', ({ minutes, runs, served, outcome }) => {
    const verdict = decideWatchdog(input({ now: minutesLater(minutes), runs, served }));

    expect(verdict.outcome).toBe(outcome);
    expect(verdict.checks).toEqual([WATCHDOG_CHECK]);
    expect(verdict.failing).toEqual(outcome === 'failing' ? [WATCHDOG_CHECK] : []);
  });

  it('names one gate check and keeps the two parts in the reason', () => {
    const verdict = decideWatchdog(input({ now: minutesLater(35), runs: [], served: servesPrevious, productionDeployments: 0 }));

    expect(verdict.checks).toEqual(['main-delivery']);
    expect(verdict.failing).toEqual(['main-delivery']);
    expect(verdict.reason).toBe([
      'ci run: no ci push run for 779b719 on main 35 min after the commit',
      'deployment: production serves 4c76b06, not 779b719, 35 min after the commit; no production deployment record',
    ].join('; '));
    expect(verdict.headline).toBe(`main-watchdog: main-delivery FAILING 779b719 — ${verdict.reason}`);
  });

  it.each([
    { status: 'queued', conclusion: null },
    { status: 'in_progress', conclusion: null },
    { status: 'completed', conclusion: 'success' },
    { status: 'completed', conclusion: 'failure' },
    { status: 'completed', conclusion: 'cancelled' },
  ])('counts a ci push run as present when it is $status / $conclusion', ({ status, conclusion }) => {
    const verdict = decideWatchdog(input({ runs: [run({ status, conclusion })] }));

    expect(part(verdict, 'ci run')?.state).toBe('pass');
    expect(verdict.outcome).toBe('green');
  });

  it.each([
    { label: 'a pull_request run', runs: [run({ event: 'pull_request', headBranch: 'staging' })] },
    { label: 'a workflow_dispatch run', runs: [run({ event: 'workflow_dispatch' })] },
    { label: 'a push run on another branch', runs: [run({ headBranch: 'staging' })] },
    { label: 'a push run of another workflow', runs: [run({ path: '.github/workflows/codeql.yml' })] },
  ])('does not count $label for the ci run part', ({ runs }) => {
    expect(part(decideWatchdog(input({ runs })), 'ci run')?.state).toBe('fail');
  });

  describe('deployment evidence', () => {
    it('passes only on the commit the health endpoint reports', () => {
      const verdict = decideWatchdog(input({ productionDeployments: 0 }));

      expect(part(verdict, 'deployment')).toEqual({
        name: 'deployment',
        state: 'pass',
        reason: 'production serves 779b719; no production deployment record',
      });
    });

    it('fails on an older served commit however many deployment records exist', () => {
      const verdict = decideWatchdog(input({ served: servesPrevious, productionDeployments: 3 }));

      expect(part(verdict, 'deployment')?.state).toBe('fail');
      expect(part(verdict, 'deployment')?.reason)
        .toBe('production serves 4c76b06, not 779b719, 60 min after the commit; 3 production deployment records');
      expect(verdict.outcome).toBe('failing');
    });

    it('leaves the part unmeasured when health is unreadable, with or without deployment records', () => {
      for (const productionDeployments of [0, 1]) {
        const verdict = decideWatchdog(input({ served: unreachable, productionDeployments }));

        expect(part(verdict, 'deployment')?.state).toBe('not measured');
        expect(verdict.outcome).toBe('pending');
      }
      expect(part(decideWatchdog(input({ served: unreachable })), 'deployment')?.reason)
        .toBe('health unreadable (TypeError ECONNREFUSED); 1 production deployment record');
    });
  });

  describe('owner acknowledgement', () => {
    it('passes the ci run part when the variable names the full head commit', () => {
      const verdict = decideWatchdog(input({ runs: [], acknowledgedSha: HEAD }));

      expect(part(verdict, 'ci run')).toEqual({
        name: 'ci run',
        state: 'pass',
        reason: 'no ci push run for 779b719, acknowledged by the owner',
      });
      expect(verdict.outcome).toBe('green');
    });

    it.each([
      { label: 'another commit', value: PREVIOUS },
      { label: 'the short head commit', value: HEAD.slice(0, 7) },
      { label: 'the head commit in upper case', value: HEAD.toUpperCase() },
      { label: 'an empty value', value: '' },
    ])('changes nothing for $label', ({ value }) => {
      expect(part(decideWatchdog(input({ runs: [], acknowledgedSha: value })), 'ci run')?.state).toBe('fail');
    });

    it('never affects the deployment part', () => {
      const verdict = decideWatchdog(input({ runs: [], served: servesPrevious, acknowledgedSha: HEAD }));

      expect(partStates(verdict)).toEqual({ 'ci run': 'pass', deployment: 'fail' });
      expect(verdict.outcome).toBe('failing');
    });
  });

  it('reports an API read failure as a failure outside the gate inventory', () => {
    const verdict = unreachableVerdict('GitHub API read failed: HTTP 502', HEAD);

    expect(verdict.outcome).toBe('failing');
    expect(verdict.checks).toEqual([]);
    expect(verdict.failing).toEqual([WATCHDOG_UNREACHABLE]);
    expect(verdict.reason).toBe('cannot measure: GitHub API read failed: HTTP 502');
    expect(verdict.headline).toMatch(/^main-watchdog: unreachable FAILING 779b719 — /);
  });
});

describe('watchdog outputs', () => {
  it('writes outcome, checks, failing and reason in the shape the workflow reads', () => {
    const verdict = decideWatchdog(input({ now: minutesLater(25), runs: [], served: servesPrevious }));

    expect(watchdogOutputs(verdict).split('\n')).toEqual([
      'outcome=failing',
      `head=${HEAD}`,
      'checks=main-delivery',
      'failing=main-delivery',
      `reason=${verdict.reason}`,
      '',
    ]);
  });

  it('keeps the reason on one line and escapes table cells', () => {
    const verdict = unreachableVerdict('bad\nline | pipe');

    expect(watchdogOutputs(verdict)).toContain('reason=cannot measure: bad line | pipe\n');
    expect(watchdogSummary(decideWatchdog(input()))).toContain('| main-delivery part | state | reason |');
    expect(watchdogSummary(verdict)).toContain('bad line \\| pipe');
  });
});

interface Route {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  advance?: number;
}
type Answer = Route | 'network-error';

const fakeClock = () => {
  let now = 0;
  return {
    clock: () => now,
    advance: (milliseconds: number) => { now += milliseconds; },
  };
};

const fakeFetch = (
  routes: Record<string, Answer | Answer[]>,
  seen: string[],
  advance: (milliseconds: number) => void = () => undefined,
): ReadOptions['fetch'] => {
  const calls = new Map<string, number>();
  return async (url, init) => {
    seen.push(`${url} auth=${init.headers['authorization'] === undefined ? 'none' : 'bearer'}`);
    const entry = routes[url];
    if (entry === undefined) throw new Error(`unexpected url ${url}`);
    const index = calls.get(url) ?? 0;
    calls.set(url, index + 1);
    const answer = Array.isArray(entry) ? entry[Math.min(index, entry.length - 1)] : entry;
    if (answer === undefined) throw new Error(`no answer for ${url}`);
    if (answer === 'network-error') throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    advance(answer.advance ?? 0);
    return {
      ok: answer.status < 400,
      status: answer.status,
      headers: { get: (name: string) => answer.headers?.[name] ?? null },
      json: () => Promise.resolve(answer.body),
    };
  };
};

const API = 'https://api.github.com/repos/example/app';
const COMMIT_URL = `${API}/commits/main`;
const RUNS_URL = `${API}/actions/workflows/ci.yml/runs?head_sha=${HEAD}&event=push&branch=main&per_page=100`;
const DEPLOYMENTS_URL = `${API}/deployments?sha=${HEAD}&environment=Production&per_page=100`;
const HEALTH_URL = 'https://prod.example.test/api/health';

const routesFor = (overrides: Record<string, Answer | Answer[]> = {}): Record<string, Answer | Answer[]> => ({
  [COMMIT_URL]: { status: 200, body: { sha: HEAD, commit: { committer: { date: COMMITTED_AT } } } },
  [RUNS_URL]: { status: 200, body: { workflow_runs: [] } },
  [DEPLOYMENTS_URL]: { status: 200, body: [] },
  [HEALTH_URL]: { status: 200, body: { ok: true, data: { sha: PREVIOUS } } },
  ...overrides,
});
const API_PUSH_RUN = {
  path: '.github/workflows/ci.yml',
  event: 'push',
  head_branch: 'main',
  status: 'completed',
  conclusion: 'success',
};
const SERVES_HEAD_ROUTE: Answer = { status: 200, body: { ok: true, data: { sha: HEAD } } };
const env = { GITHUB_REPOSITORY: 'example/app', PROD_HEALTH_HOST: 'prod.example.test', GITHUB_TOKEN: 'token' };
const noSleep = (): Promise<void> => Promise.resolve();

const readWith = async (
  routes: Record<string, Answer | Answer[]>,
  { env: readEnv = env }: { env?: Record<string, string> } = {},
) => {
  const seen: string[] = [];
  const sleeps: number[] = [];
  const verdict = await readAndDecide(readEnv, {
    fetch: fakeFetch(routes, seen),
    sleep: (milliseconds) => { sleeps.push(milliseconds); return Promise.resolve(); },
    now: () => minutesLater(35),
  });
  return { verdict, seen, sleeps };
};

describe('readAndDecide', () => {
  it('reads the incident end to end with one request per source', async () => {
    const { verdict, seen } = await readWith(routesFor());

    expect(verdict.outcome).toBe('failing');
    expect(verdict.failing).toEqual([WATCHDOG_CHECK]);
    expect(seen).toEqual([
      `${COMMIT_URL} auth=bearer`,
      `${RUNS_URL} auth=bearer`,
      `${DEPLOYMENTS_URL} auth=bearer`,
      `${HEALTH_URL} auth=none`,
    ]);
  });

  it('asks only for push runs of the head on main', async () => {
    const { seen } = await readWith(routesFor());
    const runsRequest = new URL(seen[1]?.split(' ')[0] ?? '');

    expect(runsRequest.searchParams.get('head_sha')).toBe(HEAD);
    expect(runsRequest.searchParams.get('event')).toBe('push');
    expect(runsRequest.searchParams.get('branch')).toBe('main');
  });

  it('counts production deployment records from one list without reading their statuses', async () => {
    const { verdict, seen } = await readWith(routesFor({
      [DEPLOYMENTS_URL]: { status: 200, body: [{ id: 7, environment: 'Production' }, { id: 8, environment: 'Production' }] },
    }));

    expect(seen.filter((entry) => entry.includes('/deployments'))).toEqual([`${DEPLOYMENTS_URL} auth=bearer`]);
    expect(part(verdict, 'deployment')?.reason).toContain('2 production deployment records');
    expect(part(verdict, 'deployment')?.state).toBe('fail');
  });

  it('reads the acknowledgement variable from the environment', async () => {
    const acknowledged = await readWith(
      routesFor({ [HEALTH_URL]: SERVES_HEAD_ROUTE }),
      { env: { ...env, MAIN_WATCHDOG_ACKNOWLEDGED_SHA: HEAD } },
    );

    expect(acknowledged.verdict.outcome).toBe('green');
    expect(part(acknowledged.verdict, 'ci run')?.reason).toContain('acknowledged by the owner');
  });

  it.each([
    { label: 'a server error', answer: { status: 502 }, wait: RETRY_DELAY_MS },
    { label: 'a network error', answer: 'network-error' as const, wait: RETRY_DELAY_MS },
    { label: 'a rate limit without retry-after', answer: { status: 429 }, wait: RETRY_DELAY_MS },
    { label: 'a rate limit with retry-after', answer: { status: 429, headers: { 'retry-after': '12' } }, wait: 12_000 },
    { label: 'a secondary rate limit 403 with retry-after', answer: { status: 403, headers: { 'retry-after': '7' } }, wait: 7_000 },
    { label: 'a retry-after above the bound', answer: { status: 403, headers: { 'retry-after': '600' } }, wait: MAX_RETRY_WAIT_MS },
  ])('retries $label once after a bounded wait', async ({ answer, wait }) => {
    const recovered = await readWith(routesFor({
      [RUNS_URL]: [answer, { status: 200, body: { workflow_runs: [API_PUSH_RUN] } }],
      [HEALTH_URL]: SERVES_HEAD_ROUTE,
    }));

    expect(recovered.verdict.outcome).toBe('green');
    expect(recovered.sleeps).toEqual([wait]);
    expect(recovered.seen.filter((entry) => entry.startsWith(RUNS_URL))).toHaveLength(2);

    const failed = await readWith(routesFor({ [RUNS_URL]: answer }));

    expect(failed.verdict.failing).toEqual([WATCHDOG_UNREACHABLE]);
    expect(failed.verdict.checks).toEqual([]);
    expect(failed.verdict.head).toBe(HEAD);
    expect(failed.verdict.reason).toMatch(/^cannot measure: GitHub API read failed: /);
    expect(failed.seen.filter((entry) => entry.startsWith(RUNS_URL))).toHaveLength(2);
  });

  it.each([
    { label: 'a 404', answer: { status: 404 } },
    { label: 'a 403 without retry-after', answer: { status: 403 } },
  ])('does not retry $label', async ({ answer }) => {
    const { verdict, seen, sleeps } = await readWith(routesFor({ [COMMIT_URL]: answer }));

    expect(verdict.failing).toEqual([WATCHDOG_UNREACHABLE]);
    expect(verdict.checks).toEqual([]);
    expect(verdict.reason).toBe(`cannot measure: GitHub API read failed: HTTP ${String(answer.status)}`);
    expect(verdict.head).toBeNull();
    expect(seen).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('names the malformed part of a GitHub answer', async () => {
    const { verdict } = await readWith(routesFor({ [COMMIT_URL]: { status: 200, body: [] } }));

    expect(verdict.failing).toEqual([WATCHDOG_UNREACHABLE]);
    expect(verdict.checks).toEqual([]);
    expect(verdict.reason).toBe('cannot measure: GitHub API read failed: the commit response is not an object');
  });

  it('reports a commit date it cannot parse as unreachable instead of waiting in grace forever', async () => {
    const commit = { sha: HEAD, commit: { committer: { date: 'soon' } } };
    const { verdict } = await readWith(routesFor({ [COMMIT_URL]: { status: 200, body: commit } }));

    expect(verdict.failing).toEqual([WATCHDOG_UNREACHABLE]);
    expect(verdict.checks).toEqual([]);
    expect(verdict.reason).toBe('cannot measure: GitHub API read failed: the commit response has no readable date');
  });

  it('reports a failed deployment list read as unreachable', async () => {
    const { verdict } = await readWith(routesFor({ [DEPLOYMENTS_URL]: { status: 500 } }));

    expect(verdict.failing).toEqual([WATCHDOG_UNREACHABLE]);
    expect(verdict.checks).toEqual([]);
  });

  describe('overall read deadline', () => {
    it('stays clearly below the three-minute step timeout', () => {
      expect(READ_DEADLINE_MS).toBeLessThanOrEqual(2 * 60_000);
    });

    it.each([
      { label: 'a failed read', answer: { status: 503, advance: READ_DEADLINE_MS + 1 } },
      { label: 'a successful read', answer: { status: 200, body: { workflow_runs: [] }, advance: READ_DEADLINE_MS + 1 } },
    ])('ends unreachable when $label finishes past the deadline', async ({ answer }) => {
      const time = fakeClock();
      const seen: string[] = [];
      const verdict = await readAndDecide(env, {
        fetch: fakeFetch(routesFor({ [RUNS_URL]: answer }), seen, time.advance),
        sleep: noSleep,
        clock: time.clock,
      });

      expect(verdict.failing).toEqual([WATCHDOG_UNREACHABLE]);
      expect(verdict.checks).toEqual([]);
      expect(verdict.reason).toBe('cannot measure: the 120-second read deadline passed');
      expect(seen.filter((entry) => entry.startsWith(RUNS_URL))).toHaveLength(1);
      expect(seen.filter((entry) => entry.startsWith(DEPLOYMENTS_URL))).toHaveLength(0);
    });

    it('does not start a retry wait that would end past the deadline', async () => {
      const time = fakeClock();
      const sleeps: number[] = [];
      const verdict = await readAndDecide(env, {
        fetch: fakeFetch(routesFor({ [COMMIT_URL]: { status: 502, advance: READ_DEADLINE_MS - 1_000 } }), [], time.advance),
        sleep: (milliseconds) => { sleeps.push(milliseconds); return Promise.resolve(); },
        clock: time.clock,
      });

      expect(verdict.failing).toEqual([WATCHDOG_UNREACHABLE]);
      expect(verdict.checks).toEqual([]);
      expect(verdict.reason).toBe('cannot measure: the 120-second read deadline passed');
      expect(sleeps).toEqual([]);
    });

    it('ends unreachable when the health read runs past the deadline', async () => {
      const time = fakeClock();
      const verdict = await readAndDecide(env, {
        fetch: fakeFetch(routesFor({ [HEALTH_URL]: { status: 502, advance: READ_DEADLINE_MS } }), [], time.advance),
        sleep: noSleep,
        clock: time.clock,
        now: () => minutesLater(35),
      });

      expect(verdict.failing).toEqual([WATCHDOG_UNREACHABLE]);
      expect(verdict.checks).toEqual([]);
      expect(verdict.head).toBe(HEAD);
    });
  });

  it('treats an unreadable health endpoint as an unmeasured part and never names the host', async () => {
    const { verdict } = await readWith(
      routesFor({ [RUNS_URL]: { status: 200, body: { workflow_runs: [API_PUSH_RUN] } }, [HEALTH_URL]: 'network-error' }),
    );

    expect(verdict.outcome).toBe('pending');
    expect(part(verdict, 'deployment')?.reason).toBe('health unreadable (TypeError ECONNREFUSED); no production deployment record');
    for (const text of [verdict.reason, verdict.headline, watchdogOutputs(verdict), watchdogSummary(verdict)]) {
      expect(text).not.toContain('prod.example');
    }
  });

  it('never names the host when production serves another commit', async () => {
    const { verdict } = await readWith(routesFor());

    for (const text of [verdict.reason, verdict.headline, watchdogOutputs(verdict), watchdogSummary(verdict)]) {
      expect(text).not.toContain('prod.example');
    }
    expect(verdict.reason).not.toContain('\n');
  });

  it('reads anonymously without a token', async () => {
    const { seen } = await readWith(routesFor(), { env: { ...env, GITHUB_TOKEN: '' } });

    expect(seen[0]).toBe(`${COMMIT_URL} auth=none`);
  });

  it('refuses to run without a repository or a health host', async () => {
    await expect(readAndDecide({ GITHUB_REPOSITORY: 'example/app' }, { fetch: fakeFetch({}, []) }))
      .rejects.toThrow('GITHUB_REPOSITORY and PROD_HEALTH_HOST must be set');
  });
});

type Sms = 'FAILED' | 'RECOVERED';

interface Monitor {
  state: AlertGateState | null;
  previousConclusion: string | null;
}

const armedGreenMonitor = (): Monitor => ({
  state: { green: true, paging: false, failing: [], cleared: [WATCHDOG_CHECK] },
  previousConclusion: 'success',
});

const outputsOf = (verdict: WatchdogVerdict): Record<string, string> =>
  Object.fromEntries(watchdogOutputs(verdict).split('\n').filter((line) => line !== '').map((line) => {
    const separator = line.indexOf('=');
    return [line.slice(0, separator), line.slice(separator + 1)];
  }));

const names = (value: string | undefined): string[] => (value ?? '').split(',').filter((name) => name !== '');

const GATED_OUTCOMES = ['failing', 'green'];

const runMonitor = (monitor: Monitor, verdict: WatchdogVerdict): { sms: Sms | null; conclusion: string } => {
  const outputs = outputsOf(verdict);
  const outcome = outputs['outcome'] ?? '';
  let sms: Sms | null = null;
  if (GATED_OUTCOMES.includes(outcome)) {
    const decision = decideAlert({
      previous: monitor.state,
      previousConclusion: monitor.previousConclusion,
      failing: names(outputs['failing']),
      checks: names(outputs['checks']),
    });
    monitor.state = decision.next;
    if (decision.shouldPage) sms = 'FAILED';
    if (decision.recovered) sms = 'RECOVERED';
  }
  const conclusion = outcome === 'failing' ? 'failure' : 'success';
  monitor.previousConclusion = conclusion;
  return { sms, conclusion };
};

interface World {
  head: string;
  committedAt: number;
  pushRun: (minute: number) => boolean;
  served: (minute: number) => ServedCommit;
  acknowledged: (minute: number) => string;
}

const verdictAt = (world: World, minute: number): WatchdogVerdict => decideWatchdog({
  head: { sha: world.head, committedAt: minutesLater(world.committedAt).toISOString() },
  now: minutesLater(minute),
  runs: world.pushRun(minute) ? [run()] : [],
  productionDeployments: 0,
  served: world.served(minute),
  acknowledgedSha: world.acknowledged(minute),
  settings: DEFAULT_SETTINGS,
});

const play = (monitor: Monitor, world: World, from: number, to: number) => {
  const pages: { minute: number; sms: Sms }[] = [];
  const outcomes = new Map<number, string>();
  for (let minute = from; minute <= to; minute += 1) {
    const verdict = verdictAt(world, minute);
    outcomes.set(minute, verdict.outcome);
    const { sms } = runMonitor(monitor, verdict);
    if (sms !== null) pages.push({ minute, sms });
  }
  return { pages, outcomes };
};

const healthyWorld = (servedFrom: number): World => ({
  head: HEAD,
  committedAt: 0,
  pushRun: () => true,
  served: (minute) => serves(minute >= servedFrom ? HEAD : PREVIOUS),
  acknowledged: () => '',
});

const MANUAL_DEPLOYMENT_MINUTE = 25;
const ACKNOWLEDGEMENT_MINUTE = 70;

const incidentWorld = (): World => ({
  head: HEAD,
  committedAt: 0,
  pushRun: () => false,
  served: (minute) => serves(minute >= MANUAL_DEPLOYMENT_MINUTE ? HEAD : PREVIOUS),
  acknowledged: (minute) => (minute >= ACKNOWLEDGEMENT_MINUTE ? HEAD : ''),
});

describe('SMS sequences on an armed, previously green monitor', () => {
  it('A: sends nothing for a normal promotion served 3 minutes after the commit', () => {
    const { pages, outcomes } = play(armedGreenMonitor(), healthyWorld(3), 0, 120);

    expect(pages).toEqual([]);
    expect(outcomes.get(120)).toBe('green');
  });

  it('B: sends nothing for a slow build served at minute 28', () => {
    const { pages, outcomes } = play(armedGreenMonitor(), healthyWorld(28), 0, 120);

    expect(pages).toEqual([]);
    expect(outcomes.get(29)).toBe('pending');
    expect(outcomes.get(30)).toBe('green');
  });

  it('C: pages once for the 2026-11-24 incident and recovers once after the acknowledgement', () => {
    const { pages, outcomes } = play(armedGreenMonitor(), incidentWorld(), 0, 150);

    expect(pages).toEqual([
      { minute: 10, sms: 'FAILED' },
      { minute: ACKNOWLEDGEMENT_MINUTE, sms: 'RECOVERED' },
    ]);
    expect(outcomes.get(30)).toBe('failing');
    expect(outcomes.get(ACKNOWLEDGEMENT_MINUTE - 1)).toBe('failing');
  });

  describe('D: a new push while the incident is still failing', () => {
    const NEW_PUSH_MINUTE = 50;
    const newHead = (servesNewHead: boolean): World => ({
      head: NEXT,
      committedAt: NEW_PUSH_MINUTE,
      pushRun: () => true,
      served: (minute) => serves(servesNewHead && minute >= NEW_PUSH_MINUTE + 5 ? NEXT : HEAD),
      acknowledged: () => '',
    });

    const replay = (servesNewHead: boolean) => {
      const monitor = armedGreenMonitor();
      const before = play(monitor, incidentWorld(), 0, NEW_PUSH_MINUTE - 1);
      const after = play(monitor, newHead(servesNewHead), NEW_PUSH_MINUTE, NEW_PUSH_MINUTE + 120);
      return { before, after };
    };

    it('recovers once at minute 30 of the new head when production serves it', () => {
      const { before, after } = replay(true);

      expect(before.pages).toEqual([{ minute: 10, sms: 'FAILED' }]);
      expect(after.pages).toEqual([{ minute: NEW_PUSH_MINUTE + 30, sms: 'RECOVERED' }]);
    });

    it('sends nothing more when production does not serve it', () => {
      const { after } = replay(false);

      expect(after.pages).toEqual([]);
      expect(after.outcomes.get(NEW_PUSH_MINUTE + 30)).toBe('failing');
    });
  });

  describe('E: GitHub API errors turn the run red and page as unreachable', () => {
    const apiError = async (): Promise<WatchdogVerdict> =>
      readAndDecide(env, { fetch: fakeFetch(routesFor({ [COMMIT_URL]: { status: 502 } }), []), sleep: noSleep });
    const quiet = (count: number): null[] => Array.from({ length: count }, () => null);

    it.each([1, 5])('while green: one page and one recovery for %i failed runs in a row', async (count) => {
      const monitor = armedGreenMonitor();
      const healthy = verdictAt(healthyWorld(3), 60);
      const results = [runMonitor(monitor, healthy)];
      for (let index = 0; index < count; index += 1) results.push(runMonitor(monitor, await apiError()));
      results.push(runMonitor(monitor, healthy));

      expect(results.map((result) => result.sms)).toEqual([null, 'FAILED', ...quiet(count - 1), 'RECOVERED']);
      expect(results.slice(1, -1).map((result) => result.conclusion)).toEqual(Array.from({ length: count }, () => 'failure'));
      expect(monitor.state?.cleared).toEqual([WATCHDOG_CHECK]);
    });

    it.each([1, 5])('while failing: the changed failing set pages once for %i failed runs, once when it changes back, and green recovers', async (count) => {
      const monitor = armedGreenMonitor();
      const failing = verdictAt(incidentWorld(), 40);
      const first = runMonitor(monitor, failing);
      const results = [];
      for (let index = 0; index < count; index += 1) results.push(runMonitor(monitor, await apiError()));
      results.push(runMonitor(monitor, failing));
      const closing = runMonitor(monitor, verdictAt(healthyWorld(3), 60));

      expect(first.sms).toBe('FAILED');
      expect(results.map((result) => result.sms)).toEqual(['FAILED', ...quiet(count - 1), 'FAILED']);
      expect(results.slice(0, -1).map((result) => result.conclusion)).toEqual(Array.from({ length: count }, () => 'failure'));
      expect(closing.sms).toBe('RECOVERED');
    });

    it('after pending runs: the first failed run pages', async () => {
      const monitor = armedGreenMonitor();
      const pending = verdictAt(healthyWorld(3), 5);
      const results = [];
      for (let index = 0; index < 3; index += 1) results.push(runMonitor(monitor, pending));
      results.push(runMonitor(monitor, await apiError()));

      expect(pending.outcome).toBe('pending');
      expect(results.map((result) => result.sms)).toEqual([...quiet(3), 'FAILED']);
    });

    it('before the first green run: sends nothing and does not arm the monitor', async () => {
      const monitor: Monitor = { state: null, previousConclusion: null };
      const results = [];
      for (let index = 0; index < 3; index += 1) results.push(runMonitor(monitor, await apiError()));

      expect(results.map((result) => result.sms)).toEqual(quiet(3));
      expect(monitor.state?.green).toBe(false);
      expect(monitor.state?.cleared).toEqual([]);

      const armed = runMonitor(monitor, verdictAt(healthyWorld(3), 60));
      const afterArming = runMonitor(monitor, await apiError());

      expect(armed.sms).toBeNull();
      expect(afterArming.sms).toBe('FAILED');
    });
  });

  it('F: sends nothing while the health endpoint is unreadable for an hour', () => {
    const world: World = { ...healthyWorld(0), served: () => unreachable };
    const { pages, outcomes } = play(armedGreenMonitor(), world, 0, 90);

    expect(pages).toEqual([]);
    expect(outcomes.get(90)).toBe('pending');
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
