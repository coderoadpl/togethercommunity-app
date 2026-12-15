import { describe, expect, it, vi } from 'vitest';

import {
  awaitWorkflowRuns,
  collectIncludedPullRequests,
  countChangedAreas,
  defaultWaitPolicy,
  describeWait,
  evaluatePromotionSource,
  evaluateStagingFreeze,
  evaluateWorkflowRuns,
  renderPromotionComment,
  toWorkflowRuns,
  unfinishedWorkflows,
  workflowReasons,
  workflowRunQueryArgs,
  type WorkflowRun,
} from './promotion-guard.js';

const run = (
  workflow: WorkflowRun['workflow'],
  status: string,
  conclusion: string | null,
  id: number,
  event = 'push',
  created_at = new Date(Date.UTC(2026, 0, 1, 0, 0, id)).toISOString(),
): WorkflowRun => ({
  workflow,
  event,
  status,
  conclusion,
  url: `https://github.com/example/repo/actions/runs/${String(id)}`,
  created_at,
});

const ciSuccess = run('ci.yml', 'completed', 'success', 1);
const smokeSuccess = run('staging-smoke.yml', 'completed', 'success', 2);
const rawCiSuccess = {
  event: ciSuccess.event,
  status: ciSuccess.status,
  conclusion: ciSuccess.conclusion,
  html_url: ciSuccess.url,
  created_at: ciSuccess.created_at,
};

const waitHarness = (reads: WorkflowRun[][]) => {
  let clock = 0;
  let index = 0;
  const read = vi.fn(() => {
    const runs = reads[Math.min(index, reads.length - 1)] ?? [];
    index += 1;
    return runs;
  });
  const sleep = vi.fn(async (milliseconds: number) => { clock += milliseconds; });
  const deps = { read, now: () => clock, sleep, log: vi.fn() };
  return { deps, read, sleep };
};

const flakyHarness = (reads: (WorkflowRun[] | Error)[]) => {
  let clock = 0;
  let index = 0;
  const read = vi.fn((): WorkflowRun[] => {
    const next = reads[Math.min(index, reads.length - 1)] ?? [];
    index += 1;
    if (next instanceof Error) throw next;
    return next;
  });
  const sleep = vi.fn(async (milliseconds: number) => { clock += milliseconds; });
  const deps = { read, now: () => clock, sleep, log: vi.fn() };
  return { deps, read, sleep };
};

describe('promotion guard', () => {
  it('accepts a PR opened from the current staging tip', () => {
    expect(evaluatePromotionSource({
      headRef: 'staging',
      headSha: 'abc123',
      stagingTip: 'abc123',
    })).toEqual([]);
  });

  it('rejects promote branches because promotions come from staging itself', () => {
    expect(evaluatePromotionSource({
      headRef: 'promote-2026-09-10',
      headSha: 'abc123',
      stagingTip: 'abc123',
    })).toEqual([
      {
        check: 'promotion source',
        message: 'promotions are pull requests from the staging branch itself',
      },
    ]);
  });

  it('rejects a stale staging PR head after staging moves', () => {
    expect(evaluatePromotionSource({
      headRef: 'staging',
      headSha: 'abc123',
      stagingTip: 'def456',
    })).toEqual([
      {
        check: 'staging tip',
        message: 'staging moved on; wait for the freeze and re-run',
      },
    ]);
  });

  it('requires the explicit staging freeze variable', () => {
    expect(evaluateStagingFreeze('true')).toEqual([]);
    expect(evaluateStagingFreeze('false')).toEqual([
      {
        check: 'staging freeze',
        message: 'freeze staging first (STAGING_FREEZE=true) so auto-merge cannot move the tip during the promotion',
      },
    ]);
  });

  it.each(['ci.yml', 'staging-smoke.yml'] as const)('queries only staging push runs of %s for the exact head SHA', (workflow) => {
    expect(workflowRunQueryArgs('example/repo', workflow, 'abc1234')).toEqual([
      'api', '--method', 'GET', `/repos/example/repo/actions/workflows/${workflow}/runs`,
      '--field', 'branch=staging',
      '--field', 'head_sha=abc1234',
      '--field', 'event=push',
      '--field', 'per_page=100',
    ]);
  });

  it('does not pass a push run with a null status and a success conclusion', () => {
    const runs = toWorkflowRuns('ci.yml', {
      total_count: 1,
      workflow_runs: [{ ...rawCiSuccess, status: null }],
    });

    expect(runs).toEqual([{ ...ciSuccess, status: 'unknown' }]);
    expect(evaluateWorkflowRuns(runs)[0]).toMatchObject({ workflow: 'ci.yml', passed: false });
    expect(unfinishedWorkflows(runs)).toContainEqual({ workflow: 'ci.yml', state: 'running' });
  });

  it('rejects an incomplete list of push runs', () => {
    expect(() => toWorkflowRuns('ci.yml', {
      total_count: 2,
      workflow_runs: [rawCiSuccess],
    })).toThrow('ci.yml: the list of push runs is incomplete (1 returned of 2 reported), so the promotion cannot be judged');
  });

  it('accepts a page with all reported push runs', () => {
    expect(toWorkflowRuns('ci.yml', {
      total_count: 1,
      workflow_runs: [rawCiSuccess],
    })).toEqual([ciSuccess]);
  });

  it('requires successful ci and staging smoke runs for the staging branch head', () => {
    const evidence = evaluateWorkflowRuns([ciSuccess, run('staging-smoke.yml', 'completed', 'failure', 2)]);

    expect(evidence).toEqual([
      {
        workflow: 'ci.yml',
        passed: true,
        url: 'https://github.com/example/repo/actions/runs/1',
        conclusion: 'success',
      },
      {
        workflow: 'staging-smoke.yml',
        passed: false,
        url: 'https://github.com/example/repo/actions/runs/2',
        conclusion: 'failure',
      },
    ]);
    expect(workflowReasons(evidence)).toEqual([
      {
        check: 'staging-smoke.yml',
        message: 'No successful result from the latest staging push run for staging-smoke.yml at the PR head SHA.',
      },
    ]);
  });

  it('counts changed files in the promotion areas', () => {
    expect(countChangedAreas([
      'app/core/domain/user.ts',
      'app/core/server/user.ts',
      'app/apps/web/src/page.tsx',
      'app/docs/deployment-environments.md',
      '.github/workflows/promotion-guard.yml',
      'README.md',
    ])).toEqual([
      { area: 'app/core', count: 2 },
      { area: 'app/adapters', count: 0 },
      { area: 'app/apps/server', count: 0 },
      { area: 'app/apps/web', count: 1 },
      { area: 'app/apps/cli', count: 0 },
      { area: 'app/drizzle', count: 0 },
      { area: '.github', count: 1 },
      { area: 'docs', count: 1 },
    ]);
  });

  it('keeps unresolved pull request references as bare numbers', () => {
    expect(collectIncludedPullRequests([42, 999999], (number) => {
      if (number === 999999) throw new Error('Could not resolve to a PullRequest');
      return {
        number,
        title: 'Add member export',
        url: 'https://github.com/example/repo/pull/42',
      };
    })).toEqual([
      {
        number: 42,
        title: 'Add member export',
        url: 'https://github.com/example/repo/pull/42',
      },
      {
        number: 999999,
        title: null,
        url: null,
      },
    ]);
  });

  it('renders the single upserted PR comment with verdict, inventory, and run links', () => {
    expect(renderPromotionComment({
      passed: false,
      reasons: [
        {
          check: 'promotion source',
          message: 'promotions are pull requests from the staging branch itself',
        },
      ],
      includedPullRequests: [
        {
          number: 42,
          title: 'Add member export',
          url: 'https://github.com/example/repo/pull/42',
        },
        {
          number: 999999,
          title: null,
          url: null,
        },
      ],
      migrations: ['app/drizzle/0001_example.sql'],
      areas: [
        { area: 'app/core', count: 2 },
        { area: '.github', count: 1 },
      ],
      workflows: [
        {
          workflow: 'ci.yml',
          passed: true,
          url: 'https://github.com/example/repo/actions/runs/1',
          conclusion: 'success',
        },
        {
          workflow: 'staging-smoke.yml',
          passed: false,
          url: 'https://github.com/example/repo/actions/runs/2',
          conclusion: 'failure',
        },
      ],
    })).toBe([
      '<!-- promotion-guard -->',
      '**Verdict:** FAIL: promotions are pull requests from the staging branch itself',
      '',
      '**Included PRs**',
      '- [#42: Add member export](https://github.com/example/repo/pull/42)',
      '- #999999',
      '',
      '**Migrations Added**',
      '- `app/drizzle/0001_example.sql`',
      '',
      '**Changed Areas**',
      '| Area | Files |',
      '| --- | ---: |',
      '| `app/core` | 2 |',
      '| `.github` | 1 |',
      '',
      '**Staging Runs**',
      '- `ci.yml`: [successful staging run](https://github.com/example/repo/actions/runs/1)',
      '- `staging-smoke.yml`: missing successful staging run ([latest failure run](https://github.com/example/repo/actions/runs/2))',
    ].join('\n'));
  });
});

describe('promotion guard waiting for the staging runs', () => {
  it('evaluates at once when every required workflow already has a completed run', async () => {
    const { deps, read, sleep } = waitHarness([[ciSuccess, run('staging-smoke.yml', 'completed', 'failure', 2)]]);

    const wait = await awaitWorkflowRuns(deps);
    const evidence = evaluateWorkflowRuns(wait.runs);

    expect(read).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(wait.waitedMs).toBe(0);
    expect(describeWait(wait)).toBeNull();
    expect(workflowReasons(evidence, wait)).toEqual([{
      check: 'staging-smoke.yml',
      message: 'No successful result from the latest staging push run for staging-smoke.yml at the PR head SHA.',
    }]);
  });

  it('waits for a still-running run that then succeeds', async () => {
    const { deps, read, sleep } = waitHarness([
      [ciSuccess, run('staging-smoke.yml', 'in_progress', null, 2)],
      [ciSuccess, run('staging-smoke.yml', 'queued', null, 2)],
      [ciSuccess, smokeSuccess],
    ]);

    const wait = await awaitWorkflowRuns(deps);

    expect(read).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[30_000], [30_000]]);
    expect(wait).toMatchObject({ waitedMs: 60_000, unfinished: [] });
    expect(workflowReasons(evaluateWorkflowRuns(wait.runs), wait)).toEqual([]);
    expect(describeWait(wait)).toBe('Waited 1 min for the staging runs of the head SHA to finish.');
  });

  it('waits for a still-running run that then fails, and says how long it waited', async () => {
    const { deps } = waitHarness([
      [run('ci.yml', 'in_progress', null, 1), smokeSuccess],
      [run('ci.yml', 'completed', 'failure', 1), smokeSuccess],
    ]);

    const wait = await awaitWorkflowRuns(deps);

    expect(wait.waitedMs).toBe(30_000);
    expect(workflowReasons(evaluateWorkflowRuns(wait.runs), wait)).toEqual([{
      check: 'ci.yml',
      message: 'No successful result from the latest staging push run for ci.yml at the PR head SHA after waiting 30 s.',
    }]);
  });

  it('never waits on a completed failing run', async () => {
    const { deps, sleep } = waitHarness([[run('ci.yml', 'completed', 'failure', 1), smokeSuccess]]);

    expect((await awaitWorkflowRuns(deps)).waitedMs).toBe(0);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('waits only the grace period for a workflow without any run', async () => {
    const { deps, read } = waitHarness([[ciSuccess]]);

    const wait = await awaitWorkflowRuns(deps);

    expect(wait.waitedMs).toBe(defaultWaitPolicy.graceMs);
    expect(read).toHaveBeenCalledTimes(defaultWaitPolicy.graceMs / defaultWaitPolicy.pollMs + 1);
    expect(wait.unfinished).toEqual([{ workflow: 'staging-smoke.yml', state: 'missing' }]);
    expect(describeWait(wait)).toBe('Stopped waiting after 3 min: no staging-smoke.yml run created.');
    expect(workflowReasons(evaluateWorkflowRuns(wait.runs), wait)).toEqual([{
      check: 'staging-smoke.yml',
      message: 'No successful result from the latest staging push run for staging-smoke.yml at the PR head SHA after waiting 3 min; no run was created.',
    }]);
  });

  it('picks up a run created within the grace period and waits for it', async () => {
    const { deps } = waitHarness([
      [ciSuccess],
      [ciSuccess, run('staging-smoke.yml', 'queued', null, 2)],
      [ciSuccess, smokeSuccess],
    ]);

    const wait = await awaitWorkflowRuns(deps);

    expect(wait).toMatchObject({ waitedMs: 60_000, unfinished: [] });
  });

  it('stops at the bound while a run is still in progress and then evaluates as before', async () => {
    const { deps, read } = waitHarness([[ciSuccess, run('staging-smoke.yml', 'in_progress', null, 2)]]);

    const wait = await awaitWorkflowRuns(deps);

    expect(wait.waitedMs).toBe(defaultWaitPolicy.boundMs);
    expect(read).toHaveBeenCalledTimes(defaultWaitPolicy.boundMs / defaultWaitPolicy.pollMs + 1);
    expect(describeWait(wait)).toBe('Stopped waiting after 40 min: staging-smoke.yml still running.');
    expect(workflowReasons(evaluateWorkflowRuns(wait.runs), wait)).toEqual([{
      check: 'staging-smoke.yml',
      message: 'No successful result from the latest staging push run for staging-smoke.yml at the PR head SHA after waiting 40 min; its run is still in progress.',
    }]);
  });

  it('fails when a newer push run fails after an older push run succeeded', async () => {
    const latest = run('staging-smoke.yml', 'completed', 'failure', 3);
    const { deps, sleep } = waitHarness([[ciSuccess, smokeSuccess, latest]]);

    const wait = await awaitWorkflowRuns(deps);

    expect(sleep).not.toHaveBeenCalled();
    expect(evaluateWorkflowRuns(wait.runs)[1]).toEqual({
      workflow: 'staging-smoke.yml', passed: false, url: latest.url, conclusion: 'failure',
    });
  });

  it('reports the newest successful push run despite older failed and successful push runs', () => {
    const olderFailure = run('staging-smoke.yml', 'completed', 'failure', 5);
    const latest = run('staging-smoke.yml', 'completed', 'success', 4, 'push', '2026-01-01T00:00:06Z');

    expect(evaluateWorkflowRuns([ciSuccess, olderFailure, smokeSuccess, latest])[1]).toEqual({
      workflow: 'staging-smoke.yml', passed: true, url: latest.url, conclusion: 'success',
    });
  });

  it.each([true, false])('rejects a failure tied with a success at the newest instant (success first: %s)', async (successFirst) => {
    const failure = run('staging-smoke.yml', 'completed', 'failure', 3, 'push', '2026-01-01T00:00:02Z');
    const tiedRuns = successFirst ? [smokeSuccess, failure] : [failure, smokeSuccess];
    const { deps, sleep } = waitHarness([[ciSuccess, ...tiedRuns]]);

    const wait = await awaitWorkflowRuns(deps);

    expect(sleep).not.toHaveBeenCalled();
    expect(evaluateWorkflowRuns(wait.runs)[1]).toEqual({
      workflow: 'staging-smoke.yml', passed: false, url: failure.url, conclusion: 'failure',
    });
  });

  it.each([true, false])('reports a completed failure over a tied unfinished run (unfinished first: %s)', (unfinishedFirst) => {
    const running = run('staging-smoke.yml', 'in_progress', null, 3, 'push', smokeSuccess.created_at);
    const failure = { ...smokeSuccess, conclusion: 'failure' };
    const tiedRuns = unfinishedFirst ? [running, failure] : [failure, running];

    expect(evaluateWorkflowRuns([ciSuccess, ...tiedRuns])[1]).toEqual({
      workflow: 'staging-smoke.yml', passed: false, url: failure.url, conclusion: 'failure',
    });
  });

  it.each([true, false])('waits for an unfinished run tied with a success (success first: %s)', async (successFirst) => {
    const running = run('staging-smoke.yml', 'in_progress', null, 3, 'push', smokeSuccess.created_at);
    const tiedRuns = successFirst ? [smokeSuccess, running] : [running, smokeSuccess];
    const { deps, sleep } = waitHarness([
      [ciSuccess, ...tiedRuns],
      [ciSuccess, ...tiedRuns.map((candidate) => candidate === running
        ? { ...running, status: 'completed', conclusion: 'success' }
        : candidate)],
    ]);

    const wait = await awaitWorkflowRuns(deps);

    expect(evaluateWorkflowRuns([ciSuccess, ...tiedRuns])[1]).toEqual({
      workflow: 'staging-smoke.yml', passed: false, url: running.url, conclusion: null,
    });
    expect(sleep.mock.calls).toEqual([[30_000]]);
    expect(wait).toMatchObject({ waitedMs: 30_000, unfinished: [] });
    expect(evaluateWorkflowRuns(wait.runs)[1]).toEqual({
      workflow: 'staging-smoke.yml', passed: true, url: tiedRuns[0]?.url, conclusion: 'success',
    });
  });

  it('does not pass a run with a success conclusion until its status is completed', async () => {
    const running = { ...smokeSuccess, status: 'in_progress' };
    const initialRuns = [ciSuccess, running];
    const { deps, sleep } = waitHarness([initialRuns, [ciSuccess, smokeSuccess]]);

    expect(evaluateWorkflowRuns(initialRuns)[1]).toEqual({
      workflow: 'staging-smoke.yml', passed: false, url: running.url, conclusion: null,
    });

    const wait = await awaitWorkflowRuns(deps);

    expect(sleep.mock.calls).toEqual([[30_000]]);
    expect(wait).toMatchObject({ waitedMs: 30_000, unfinished: [] });
    expect(evaluateWorkflowRuns(wait.runs)[1]?.passed).toBe(true);
  });

  it.each(['success', 'failure'])('waits past an older success and follows a newer push run that ends in %s', async (conclusion) => {
    const running = run('staging-smoke.yml', 'in_progress', null, 3);
    const latest = { ...running, status: 'completed', conclusion };
    const { deps, sleep } = waitHarness([
      [ciSuccess, running, smokeSuccess],
      [ciSuccess, latest, smokeSuccess],
    ]);

    const wait = await awaitWorkflowRuns(deps);

    expect(sleep.mock.calls).toEqual([[30_000]]);
    expect(wait).toMatchObject({ waitedMs: 30_000, unfinished: [] });
    expect(evaluateWorkflowRuns(wait.runs)[1]).toEqual({
      workflow: 'staging-smoke.yml', passed: conclusion === 'success', url: latest.url, conclusion,
    });
  });

  it('does not wait for an older unfinished push run behind a newer completed run', async () => {
    const older = run('ci.yml', 'in_progress', null, 1);
    const latest = run('ci.yml', 'completed', 'failure', 3);
    const { deps, sleep } = waitHarness([[older, latest, smokeSuccess]]);

    const wait = await awaitWorkflowRuns(deps);

    expect(sleep).not.toHaveBeenCalled();
    expect(wait).toMatchObject({ waitedMs: 0, unfinished: [] });
    expect(evaluateWorkflowRuns(wait.runs)[0]).toEqual({
      workflow: 'ci.yml', passed: false, url: latest.url, conclusion: 'failure',
    });
  });

  it('ignores the promotion pull request run of ci.yml when the push run already failed', async () => {
    const pushFailure = run('ci.yml', 'completed', 'failure', 1);
    const { deps, sleep } = waitHarness([[pushFailure, run('ci.yml', 'in_progress', null, 3, 'pull_request'), smokeSuccess]]);

    const wait = await awaitWorkflowRuns(deps);

    expect(sleep).not.toHaveBeenCalled();
    expect(wait.waitedMs).toBe(0);
    expect(evaluateWorkflowRuns(wait.runs)).toEqual([
      { workflow: 'ci.yml', passed: false, url: pushFailure.url, conclusion: 'failure' },
      { workflow: 'staging-smoke.yml', passed: true, url: smokeSuccess.url, conclusion: 'success' },
    ]);
    expect(workflowReasons(evaluateWorkflowRuns(wait.runs), wait)).toEqual([{
      check: 'ci.yml',
      message: 'No successful result from the latest staging push run for ci.yml at the PR head SHA.',
    }]);
  });

  it.each(['pull_request', 'pull_request_target'])('never takes a successful %s run as staging evidence', (event) => {
    const pushFailure = run('ci.yml', 'completed', 'failure', 1);

    expect(evaluateWorkflowRuns([run('ci.yml', 'completed', 'success', 3, event), pushFailure, smokeSuccess])[0]).toEqual({
      workflow: 'ci.yml',
      passed: false,
      url: pushFailure.url,
      conclusion: 'failure',
    });
  });

  it('does not wait for a pull request run when no staging run exists beyond the grace period', async () => {
    const { deps } = waitHarness([[run('ci.yml', 'in_progress', null, 3, 'pull_request'), smokeSuccess]]);

    const wait = await awaitWorkflowRuns(deps);

    expect(wait.waitedMs).toBe(defaultWaitPolicy.graceMs);
    expect(wait.unfinished).toEqual([{ workflow: 'ci.yml', state: 'missing' }]);
  });

  it('ignores a successful manual staging smoke run when the push run failed', async () => {
    const pushFailure = run('staging-smoke.yml', 'completed', 'failure', 2);
    const manualSuccess = run('staging-smoke.yml', 'completed', 'success', 3, 'workflow_dispatch');
    const { deps, sleep } = waitHarness([[ciSuccess, manualSuccess, pushFailure]]);

    const wait = await awaitWorkflowRuns(deps);

    expect(sleep).not.toHaveBeenCalled();
    expect(evaluateWorkflowRuns(wait.runs)[1]).toEqual({
      workflow: 'staging-smoke.yml', passed: false, url: pushFailure.url, conclusion: 'failure',
    });
  });

  it.each(['schedule', 'workflow_dispatch'])('waits only the grace period when the only smoke run is a successful %s run', async (event) => {
    const { deps } = waitHarness([[ciSuccess, run('staging-smoke.yml', 'completed', 'success', 2, event)]]);

    const wait = await awaitWorkflowRuns(deps);
    const evidence = evaluateWorkflowRuns(wait.runs);

    expect(wait).toMatchObject({
      waitedMs: defaultWaitPolicy.graceMs,
      unfinished: [{ workflow: 'staging-smoke.yml', state: 'missing' }],
    });
    expect(evidence[1]).toEqual({
      workflow: 'staging-smoke.yml', passed: false, url: null, conclusion: null,
    });
    expect(workflowReasons(evidence, wait)).toHaveLength(1);
  });

  it('keeps the first read before any wait failing as before', async () => {
    const deps = {
      read: vi.fn((): WorkflowRun[] => { throw new Error('gh: Bad Gateway (HTTP 502)'); }),
      now: () => 0,
      sleep: vi.fn(async () => {}),
      log: vi.fn(),
    };

    await expect(awaitWorkflowRuns(deps)).rejects.toThrow('gh: Bad Gateway (HTTP 502)');
    expect(deps.sleep).not.toHaveBeenCalled();
  });

  it('tolerates a failed read during the wait and keeps polling', async () => {
    const { deps, read, sleep } = flakyHarness([
      [ciSuccess, run('staging-smoke.yml', 'in_progress', null, 2)],
      new Error('Command failed: gh api /repos/example/repo/actions/workflows/staging-smoke.yml/runs\ngh: Bad Gateway (HTTP 502)\n'),
      [ciSuccess, smokeSuccess],
    ]);

    const wait = await awaitWorkflowRuns(deps);

    expect(read).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[30_000], [30_000]]);
    expect(wait).toEqual({ runs: [ciSuccess, smokeSuccess], waitedMs: 60_000, unfinished: [] });
    expect(workflowReasons(evaluateWorkflowRuns(wait.runs), wait)).toEqual([]);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('gh: Bad Gateway (HTTP 502)'));
  });

  it('fails with the API error when the reads keep failing until the bound', async () => {
    const running = run('staging-smoke.yml', 'in_progress', null, 2);
    const { deps, read } = flakyHarness([[ciSuccess, running], new Error('Command failed: gh api\ngh: Server Error (HTTP 500)\n')]);

    const wait = await awaitWorkflowRuns(deps);
    const reasons = workflowReasons(evaluateWorkflowRuns(wait.runs), wait);

    expect(read).toHaveBeenCalledTimes(defaultWaitPolicy.boundMs / defaultWaitPolicy.pollMs + 1);
    expect(wait).toEqual({
      runs: [ciSuccess, running],
      waitedMs: defaultWaitPolicy.boundMs,
      unfinished: [{ workflow: 'staging-smoke.yml', state: 'running' }],
      readError: 'gh: Server Error (HTTP 500)',
    });
    expect(reasons).toEqual([
      {
        check: 'staging runs',
        message: 'Could not read the staging runs after waiting 40 min: gh: Server Error (HTTP 500).',
      },
      {
        check: 'staging-smoke.yml',
        message: 'No successful result from the latest staging push run for staging-smoke.yml at the PR head SHA after waiting 40 min; its run is still in progress.',
      },
    ]);
    expect(renderPromotionComment({
      passed: false,
      reasons,
      includedPullRequests: [],
      migrations: [],
      areas: [],
      workflows: evaluateWorkflowRuns(wait.runs),
      wait,
    })).toContain('**Verdict:** FAIL: Could not read the staging runs after waiting 40 min: gh: Server Error (HTTP 500).');
  });

  it('says in the comment how long it waited', () => {
    const comment = renderPromotionComment({
      passed: true,
      reasons: [],
      includedPullRequests: [],
      migrations: [],
      areas: [],
      workflows: evaluateWorkflowRuns([ciSuccess, smokeSuccess]),
      wait: { runs: [ciSuccess, smokeSuccess], waitedMs: 270_000, unfinished: [] },
    });

    expect(comment.split('\n').slice(-1)).toEqual(['Waited 4 min 30 s for the staging runs of the head SHA to finish.']);
  });

  it('renders an unfinished latest run as unfinished even with a success conclusion', () => {
    const comment = renderPromotionComment({
      passed: false,
      reasons: [],
      includedPullRequests: [],
      migrations: [],
      areas: [],
      workflows: evaluateWorkflowRuns([ciSuccess, { ...smokeSuccess, status: 'in_progress' }]),
    });

    expect(comment).toContain('- `staging-smoke.yml`: missing successful staging run ([latest unfinished run](https://github.com/example/repo/actions/runs/2))');
  });
});
