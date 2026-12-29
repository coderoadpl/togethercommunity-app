import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

import { afterAll, describe, expect, it } from 'vitest';

import { decidingRunTime, findEvaluatedRanges, parseEvaluatedRanges, PROMPT_PATH, serializeEvaluatedRanges, uncheckedRemainder } from './oss-hygiene-evidence.js';
import type { ReadApi } from './oss-hygiene-evidence.js';
import { isReleasePullRequest, partitionChange } from './oss-hygiene-review.js';
import { collectDiffByCommit } from './oss-hygiene.js';
import type { Policy } from './oss-hygiene.js';

const repository = 'example/product';
const policy: Policy = { detectors: {}, pathRules: [], allowlist: [] };
const prompt = 'Generic instructions\n';
const directories: string[] = [];
const temporaryDirectory = () => {
  const directory = mkdtempSync(join(tmpdir(), 'oss-hygiene-evidence-'));
  directories.push(directory);
  return directory;
};
afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

type Fixture = Record<string, unknown>;
type Overrides = { pull?: Fixture; run?: Fixture; events?: Fixture[] };
const day = (number: number, time = '00:00:00') => `2026-01-${String(number).padStart(2, '0')}T${time}Z`;
const PR_CREATED = day(3);
const RUN_CREATED = day(3, '01:00:00');

class Project {
  readonly root = temporaryDirectory();
  readonly pulls: Fixture[] = [];
  readonly runs = new Map<string, Fixture[]>();
  readonly events = new Map<number, Fixture[]>();
  readonly base: string;

  constructor() {
    this.git(['init', '-q', '-b', 'main']);
    this.write(PROMPT_PATH, prompt);
    this.write('.github/oss-hygiene/policy.json', JSON.stringify(policy));
    this.write('shared.txt', 'first line\nsecond line\n');
    this.base = this.commit('Generic base', 1);
    this.git(['branch', 'staging-next']);
  }

  git(args: string[], date = day(1)): string {
    const result = spawnSync('git', ['-c', 'user.name=Example', '-c', 'user.email=user@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: this.root, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
    if (result.status !== 0) throw new Error(`Fixture Git command failed: ${result.stderr}`);
    return result.stdout.trim();
  }

  write(path: string, content: string) {
    mkdirSync(dirname(join(this.root, path)), { recursive: true });
    writeFileSync(join(this.root, path), content);
  }

  commit(message: string, date = 2): string {
    this.git(['add', '.']);
    this.git(['commit', '-q', '-m', message], day(date));
    return this.git(['rev-parse', 'HEAD']);
  }

  branch(name: string, from: string, files: Record<string, string>): string {
    this.git(['checkout', '-q', '-b', name, from]);
    for (const [path, content] of Object.entries(files)) this.write(path, content);
    return this.commit(`Change on ${name}`);
  }

  merge(branch: string, into: string, resolution: Record<string, string> = {}): string {
    this.git(['checkout', '-q', into]);
    this.git(['merge', '-q', '--no-ff', '--no-commit', branch], day(4));
    for (const [path, content] of Object.entries(resolution)) this.write(path, content);
    return this.commit(`Merge ${branch}`, 4);
  }

  mergedPull(branch: string, files: Record<string, string>, { pull = {}, run = {}, events = [] }: Overrides = {}): string {
    const head = this.branch(branch, 'staging-next', files);
    this.recordPull(branch, head, this.merge(branch, 'staging-next'), pull);
    this.runs.set(head, [this.run(branch, head, run)]);
    this.events.set(this.pulls.length, events);
    return head;
  }

  recordPull(branch: string, head: string, merge: string, overrides: Fixture = {}) {
    this.pulls.push({
      number: this.pulls.length + 1, title: 'Example change', body: null, merged_at: day(4), merge_commit_sha: merge,
      head: { ref: branch, sha: head, repo: { full_name: repository } }, base: this.pullBase('staging-next', this.git(['rev-parse', `${merge}^1`])), ...overrides,
    });
  }

  pullBase(ref: string, sha = this.base): Fixture {
    return { ref, sha, repo: { full_name: repository } };
  }

  run(branch: string, head: string, overrides: Fixture = {}): Fixture {
    return {
      path: '.github/workflows/oss-hygiene.yml', event: 'pull_request_target', status: 'completed', conclusion: 'success',
      head_sha: head, head_branch: branch, run_number: 10, created_at: RUN_CREATED, run_started_at: RUN_CREATED,
      repository: { full_name: repository }, head_repository: { full_name: repository }, ...overrides,
    };
  }

  readonly read: ReadApi = (path) => {
    const url = new URL(path, 'https://api.example.com/');
    const page = Number(url.searchParams.get('page') ?? '1');
    const size = Number(url.searchParams.get('per_page') ?? '30');
    const pageOf = (items: Fixture[]) => items.slice((page - 1) * size, page * size);
    if (url.pathname === `/repos/${repository}/pulls`) return Promise.resolve(pageOf(this.pulls));
    if (url.pathname === `/repos/${repository}/actions/workflows/oss-hygiene.yml/runs`) {
      const runs = this.runs.get(url.searchParams.get('head_sha') ?? '') ?? [];
      return Promise.resolve({ total_count: runs.length, workflow_runs: pageOf(runs) });
    }
    const number = /\/issues\/(\d+)\/events$/.exec(url.pathname)?.[1];
    return number === undefined ? Promise.reject(new Error('Unknown path')) : Promise.resolve(pageOf(this.events.get(Number(number)) ?? []));
  };

  publishBranches() {
    for (const branch of ['main', 'staging', 'staging-next']) {
      if (this.git(['branch', '--list', branch]) !== '') this.git(['update-ref', `refs/remotes/origin/${branch}`, branch]);
    }
  }

  lookup({ head = 'staging-next', read = this.read, trustedPrompt = prompt, fitsAlone = (): boolean => true } = {}) {
    this.publishBranches();
    return findEvaluatedRanges({
      root: this.root, base: this.base, head: this.git(['rev-parse', head]), repository, trustedPrompt: Buffer.from(trustedPrompt), read, fitsAlone,
    });
  }

  async evidence(options: Parameters<Project['lookup']>[0] = {}) {
    return (await this.lookup(options)).ranges;
  }

  async remainder(head = 'staging-next') {
    const evaluated = await this.evidence({ head });
    const range = { root: this.root, base: this.base, head: this.git(['rev-parse', head]) };
    const pullRequest = JSON.stringify({ title: 'Release title', body: 'Release body' });
    const { change, uncheckedCommits } = uncheckedRemainder({ ...range, collected: collectDiffByCommit(range.root, range.base, range.head, pullRequest, policy), evaluated });
    const reviewText = partitionChange(change).flatMap((part) => part.files).filter((file) => file.name !== 'index.txt').map((file) => file.content).join('\n');
    return { change, uncheckedCommits, reviewText, evaluated };
  }
}

const projectWith = (overrides: Overrides = {}) => {
  const project = new Project();
  const head = project.mergedPull('feature/one', { 'one.txt': 'evaluated text\n' }, overrides);
  return { project, head };
};

describe('evidence that a merged pull request was evaluated', () => {
  it('accepts the exact head of a merged pull request with a successful trusted run', async () => {
    const { project, head } = projectWith();
    expect(await project.evidence()).toEqual([{ base: project.base, head }]);
    const { reviewText, change } = await project.remainder();
    expect(reviewText).not.toContain('evaluated text');
    expect(change.paths).toContain('one.txt');
  });

  it.each<[string, Fixture]>([
    ['another workflow file', { path: '.github/workflows/ci.yml' }],
    ['a workflow file selected at a branch', { path: '.github/workflows/oss-hygiene.yml@refs/heads/feature/one' }],
    ['a pull_request run', { event: 'pull_request' }],
    ['an informational push run', { event: 'push' }],
    ['another repository', { repository: { full_name: 'example/fork' } }],
    ['a fork head', { head_repository: { full_name: 'example/fork' } }],
    ['another head', { head_sha: 'a'.repeat(40) }],
    ['another branch', { head_branch: 'feature/two' }],
    ['a run in progress', { status: 'in_progress', conclusion: null }],
    ['a failure', { conclusion: 'failure' }],
    ['a cancelled run', { conclusion: 'cancelled' }],
    ['a skipped run', { conclusion: 'skipped' }],
    ['a run without a creation time', { created_at: null }],
  ])('rejects %s', async (_name, run) => {
    expect(await projectWith({ run }).project.evidence()).toEqual([]);
  });

  it.each<[string, Fixture]>([
    ['an unmerged pull request', { merged_at: null }],
    ['a missing base revision', { base: { ref: 'staging-next', repo: { full_name: repository } } }],
    ['a base revision away from the base branch', { base: { ref: 'staging-next', sha: 'b'.repeat(40), repo: { full_name: repository } } }],
    ['a merge commit that is not available', { merge_commit_sha: 'b'.repeat(40) }],
  ])('rejects %s', async (_name, pull) => {
    expect(await projectWith({ pull }).project.evidence()).toEqual([]);
  });

  it.each([['feature/base', repository], ['staging-next', 'example/fork']])('rejects the base %s in %s', async (ref, owner) => {
    const { project } = projectWith();
    project.git(['update-ref', 'refs/remotes/origin/feature/base', 'staging-next']);
    project.pulls[0] = { ...project.pulls[0], base: { ref, sha: project.base, repo: { full_name: owner } } };
    expect(await project.evidence()).toEqual([]);
  });

  it('rejects a fork-owned pull request', async () => {
    const { project, head } = projectWith();
    project.pulls[0] = { ...project.pulls[0], head: { ref: 'feature/one', sha: head, repo: { full_name: 'example/fork' } } };
    expect(await project.evidence()).toEqual([]);
  });

  it('rejects a squashed pull request, whose merge has one parent', async () => {
    const project = new Project();
    const head = project.branch('feature/one', 'staging-next', { 'one.txt': 'evaluated text\n' });
    project.git(['checkout', '-q', 'staging-next']);
    project.git(['merge', '-q', '--squash', 'feature/one']);
    project.recordPull('feature/one', head, project.commit('Squashed change', 4));
    project.runs.set(head, [project.run('feature/one', head)]);
    project.git(['merge', '-q', '--no-ff', '-s', 'ours', '-m', 'Join histories', 'feature/one'], day(5));
    expect(await project.evidence()).toEqual([]);
  });

  it('rejects a branch name shared by two pull requests, because a run names only its branch', async () => {
    const { project, head } = projectWith();
    project.recordPull('feature/one', head, head, { merged_at: null, base: { ref: 'feature/base', repo: { full_name: repository } } });
    expect(await project.evidence()).toEqual([]);
  });

  it.each(['base_ref_changed', 'automatic_base_change_succeeded', 'base_ref_force_pushed'])('rejects a run that %s may have outdated', async (event) => {
    expect(await projectWith({ events: [{ event, created_at: day(3, '02:00:00') }] }).project.evidence()).toEqual([]);
    expect(await projectWith({ events: [{ event, created_at: day(3, '00:58:00') }] }).project.evidence()).toEqual([]);
    expect(await projectWith({ events: [{ event }] }).project.evidence()).toEqual([]);
    expect(await projectWith({ events: [{ event, created_at: day(3, '00:30:00') }] }).project.evidence()).toHaveLength(1);
  });
});

describe('the range an evaluation really covered', () => {
  const throughOlderBranch = (staleBase = false) => {
    const project = new Project();
    project.branch('fix/older', 'staging-next', { 'older.txt': 'older text\n' });
    project.git(['checkout', '-q', 'staging-next']);
    project.write('landed.txt', 'text nobody read\n');
    const landed = project.commit('Land without an evaluation', 2);
    const head = project.branch('feature/one', 'staging-next', { 'one.txt': 'evaluated text\n' });
    project.recordPull('feature/one', head, project.merge('feature/one', 'fix/older'), { base: project.pullBase('staging-next', staleBase ? project.base : landed) });
    project.runs.set(head, [project.run('feature/one', head)]);
    return project;
  };

  it.each([false, true])('gives no evidence for a pull request merged into another branch first (stale base: %s)', async (staleBase) => {
    const project = throughOlderBranch(staleBase);
    project.merge('fix/older', 'staging-next');
    expect(await project.evidence()).toEqual([]);
    expect((await project.remainder()).reviewText).toContain('+text nobody read');
  });

  it('gives no evidence when that other branch became the base branch', async () => {
    const project = throughOlderBranch();
    project.git(['checkout', '-q', 'staging-next']);
    project.git(['merge', '-q', '--ff-only', 'fix/older']);
    expect(await project.evidence()).toEqual([]);
    expect((await project.remainder()).reviewText).toContain('+text nobody read');
  });

  it('gives no evidence for a pull request that starts away from the base branch line', async () => {
    const project = new Project();
    const first = project.branch('feature/first', 'staging-next', { 'first.txt': 'first text\n' });
    const second = project.branch('feature/second', 'feature/first', { 'second.txt': 'second text\n' });
    for (const [branch, head] of [['feature/first', first], ['feature/second', second]] as const) {
      project.recordPull(branch, head, project.merge(branch, 'staging-next'));
      project.runs.set(head, [project.run(branch, head)]);
    }
    expect((await project.evidence()).map((range) => range.head)).toEqual([first]);
  });
});

describe('several runs on one head', () => {
  const head = 'c'.repeat(40);
  const run = (overrides: Fixture = {}): Fixture => ({
    path: '.github/workflows/oss-hygiene.yml', event: 'pull_request_target', status: 'completed', conclusion: 'success', head_sha: head, head_branch: 'feature/one',
    run_number: 10, created_at: RUN_CREATED, run_started_at: RUN_CREATED, repository: { full_name: repository }, head_repository: { full_name: repository }, ...overrides,
  });
  const decide = (runs: Fixture[], total = runs.length) => decidingRunTime({ total_count: total, workflow_runs: runs }, repository, 'feature/one', head);

  it('lets a later failure or unfinished run withdraw an earlier success', () => {
    expect(decide([run()])).toBe(RUN_CREATED);
    expect(decide([run(), run({ run_number: 11, conclusion: 'failure', run_started_at: day(5) })])).toBeUndefined();
    expect(decide([run(), run({ run_number: 11, status: 'queued', conclusion: null })])).toBeUndefined();
    expect(decide([run(), run({ run_number: 9, conclusion: 'failure', run_started_at: day(5) })])).toBeUndefined();
    expect(decide([run({ run_number: 9, run_started_at: day(5) }), run({ conclusion: 'failure' })])).toBeUndefined();
    expect(decide([run(), run({ run_number: 9, status: 'queued', conclusion: null, run_started_at: day(2) })])).toBeUndefined();
  });

  it('uses a later success and skips cancelled runs without counting them', () => {
    expect(decide([run({ run_number: 9, conclusion: 'failure', run_started_at: day(2) }), run()])).toBe(RUN_CREATED);
    expect(decide([run(), run({ run_number: 11, conclusion: 'cancelled', run_started_at: day(5) })])).toBe(RUN_CREATED);
  });

  it('rejects a failed run tied for the latest start time in either response order', () => {
    const green = run({ run_number: 11 });
    const red = run({ conclusion: 'failure' });
    expect([[green, red], [red, green]].map((runs) => decide(runs))).toEqual([undefined, undefined]);
  });

  it('rejects a failed run tied for the highest run number in either response order', () => {
    const green = run();
    const red = run({ conclusion: 'failure', run_started_at: day(2) });
    expect([[green, red], [red, green]].map((runs) => decide(runs))).toEqual([undefined, undefined]);
  });

  it('uses the earliest creation time of all green runs tied for the highest run number', () => {
    const earlier = run({ run_started_at: day(5) });
    const later = run({ created_at: day(4), run_started_at: day(4) });
    expect([[later, earlier], [earlier, later]].map((runs) => decide(runs))).toEqual([RUN_CREATED, RUN_CREATED]);
  });

  it('accepts all green runs tied only for the latest start time', () => {
    const newer = run({ run_number: 11, created_at: day(4), run_started_at: day(5) });
    const older = run({ run_started_at: day(5) });
    expect([[newer, older], [older, newer]].map((runs) => decide(runs))).toEqual([day(4), day(4)]);
  });

  it.each(['queued', 'in_progress'])('rejects an unfinished tied run with status %s in either response order', (status) => {
    const green = run();
    const unfinished = run({ status, conclusion: null });
    expect([[green, unfinished], [unfinished, green]].map((runs) => decide(runs))).toEqual([undefined, undefined]);
  });

  it.each<[string, unknown]>([
    ['no runs', { total_count: 0, workflow_runs: [] }], ['an incomplete listing', { total_count: 2, workflow_runs: [run()] }],
    ['no total', { workflow_runs: [run()] }], ['no listing', {}], ['no object', null],
  ])('finds no evidence in %s', (_name, payload) => {
    expect(decidingRunTime(payload, repository, 'feature/one', head)).toBeUndefined();
  });
});

describe('run ordering metadata', () => {
  it.each<[string, Fixture]>([
    ['a missing run number', { run_number: undefined }],
    ['a zero run number', { run_number: 0 }],
    ['a negative run number', { run_number: -1 }],
    ['a fractional run number', { run_number: 1.5 }],
    ['an unsafe run number', { run_number: Number.MAX_SAFE_INTEGER + 1 }],
    ['an infinite run number', { run_number: Number.POSITIVE_INFINITY }],
    ['a string run number', { run_number: '10' }],
    ['a missing start time', { run_started_at: undefined }],
    ['a null start time', { run_started_at: null }],
    ['a numeric start time', { run_started_at: 123 }],
    ['an unparsable start time', { run_started_at: 'not-a-time' }],
    ['a non-finite start time', { run_started_at: '2026-99-99T00:00:00Z' }],
  ])('counts %s as a failed lookup and gives no evidence', async (_name, run) => {
    expect(await projectWith({ run }).project.lookup()).toEqual({ ranges: [], failedLookups: 1 });
  });

  it('validates older candidates even when they cannot decide either ordering', async () => {
    const { project, head } = projectWith();
    project.runs.set(head, [project.run('feature/one', head), project.run('feature/one', head, { run_number: 9, run_started_at: 'not-a-time' })]);
    expect(await project.lookup()).toEqual({ ranges: [], failedLookups: 1 });
  });

  it('ignores malformed ordering fields on cancelled or unrelated runs', async () => {
    const { project, head } = projectWith();
    const malformed = { run_number: undefined, run_started_at: undefined };
    project.runs.set(head, [project.run('feature/one', head), project.run('feature/one', head, { ...malformed, conclusion: 'cancelled' }),
      project.run('feature/one', head, { ...malformed, event: 'push' })]);
    expect(await project.lookup()).toEqual({ ranges: [{ base: project.base, head }], failedLookups: 0 });
  });

  it('accepts a positive safe run number and any string with a finite parsed start time', async () => {
    const { project, head } = projectWith({ run: { run_number: Number.MAX_SAFE_INTEGER, run_started_at: '2026-01-03T02:00:00.000+01:00' } });
    expect(await project.lookup()).toEqual({ ranges: [{ base: project.base, head }], failedLookups: 0 });
  });

  it('keeps all-green ties as evidence and rejects base changes after their earliest deciding time', async () => {
    const { project, head } = projectWith();
    const earlier = project.run('feature/one', head, { run_started_at: day(5) });
    const later = project.run('feature/one', head, { created_at: day(4), run_started_at: day(4) });
    const evidence = { ranges: [{ base: project.base, head }], failedLookups: 0 };
    const results = [];
    for (const runs of [[later, earlier], [earlier, later]]) {
      project.runs.set(head, runs);
      project.events.set(1, []);
      results.push(await project.lookup());
      project.events.set(1, [{ event: 'base_ref_changed', created_at: day(3, '02:00:00') }]);
      results.push(await project.lookup());
    }
    expect(results).toEqual([evidence, { ranges: [], failedLookups: 0 }, evidence, { ranges: [], failedLookups: 0 }]);
  });
});

describe('GitHub API failures and pagination', () => {
  it.each(['/pulls?', '/runs?', '/events?'])('finds no evidence when %s fails', async (fragment) => {
    const { project } = projectWith();
    const read: ReadApi = (path) => path.includes(fragment) ? Promise.reject(new Error('rate limit')) : project.read(path);
    expect(await project.lookup({ read })).toEqual({ ranges: [], failedLookups: 1 });
  });

  it('reads every page and drops all evidence when one page of the pull request list fails', async () => {
    const { project } = projectWith();
    const target = project.pulls[0];
    if (target === undefined) throw new Error('Missing fixture pull request');
    project.pulls.unshift(...Array.from({ length: 100 }, (_, index) => ({ number: index + 1000, head: { ref: `other-${String(index)}`, repo: { full_name: repository } } })));
    expect(await project.evidence()).toHaveLength(1);
    const read: ReadApi = (path) => path.includes('/pulls?') && path.endsWith('page=2') ? Promise.reject(new Error('rate limit')) : project.read(path);
    expect(await project.evidence({ read })).toEqual([]);
  });

  it('finds a base change on the second page of events', async () => {
    const labels = Array.from({ length: 100 }, () => ({ event: 'labeled', created_at: PR_CREATED }));
    expect(await projectWith({ events: labels }).project.evidence()).toHaveLength(1);
    expect(await projectWith({ events: [...labels, { event: 'base_ref_changed', created_at: day(5) }] }).project.evidence()).toEqual([]);
  });

  it('finds a base change after a short first page of events', async () => {
    const { project } = projectWith();
    const read: ReadApi = (path) => {
      const url = new URL(path, 'https://api.example.com/');
      if (!url.pathname.endsWith('/events')) return project.read(path);
      const page = url.searchParams.get('page');
      return Promise.resolve(page === '1' ? [{ event: 'labeled', created_at: PR_CREATED }]
        : page === '2' ? [{ event: 'base_ref_changed', created_at: day(5) }] : []);
    };
    expect(await project.lookup({ read })).toEqual({ ranges: [], failedLookups: 0 });
  });

  it('finds a reused branch name after a short first page of pull requests', async () => {
    const { project, head } = projectWith();
    project.recordPull('feature/one', head, head, { merged_at: null });
    const read: ReadApi = (path) => {
      const url = new URL(path, 'https://api.example.com/');
      if (!url.pathname.endsWith('/pulls')) return project.read(path);
      const page = Number(url.searchParams.get('page'));
      return Promise.resolve(project.pulls.slice(page - 1, page));
    };
    expect(await project.lookup({ read })).toEqual({ ranges: [], failedLookups: 0 });
  });

  it.each(['/pulls?', '/events?'])('counts a nonempty listing at the page bound for %s as a failed lookup', async (fragment) => {
    const { project } = projectWith();
    const requestedPages: number[] = [];
    const read: ReadApi = (path) => {
      if (!path.includes(fragment)) return project.read(path);
      requestedPages.push(Number(new URL(path, 'https://api.example.com/').searchParams.get('page')));
      return Promise.resolve(fragment === '/pulls?' ? project.pulls : [{ event: 'labeled', created_at: PR_CREATED }]);
    };
    expect(await project.lookup({ read })).toEqual({ ranges: [], failedLookups: 1 });
    expect(requestedPages).toEqual(Array.from({ length: 100 }, (_, index) => index + 1));
  });

  it.each(['/pulls?', '/events?'])('accepts a listing ending with an empty page at the bound for %s', async (fragment) => {
    const { project, head } = projectWith();
    const requestedPages: number[] = [];
    const read: ReadApi = (path) => {
      if (!path.includes(fragment)) return project.read(path);
      const page = Number(new URL(path, 'https://api.example.com/').searchParams.get('page'));
      requestedPages.push(page);
      return Promise.resolve(page === 1 ? (fragment === '/pulls?' ? project.pulls : [{ event: 'labeled', created_at: PR_CREATED }])
        : page < 100 ? [{}] : []);
    };
    expect(await project.lookup({ read })).toEqual({ ranges: [{ base: project.base, head }], failedLookups: 0 });
    expect(requestedPages).toEqual(Array.from({ length: 100 }, (_, index) => index + 1));
  });

  it('counts an incomplete run listing as a failed lookup', async () => {
    const { project, head } = projectWith();
    project.runs.set(head, Array.from({ length: 101 }, () => project.run('feature/one', head)));
    expect(await project.lookup()).toEqual({ ranges: [], failedLookups: 1 });
  });

  it('keeps the evidence of other pull requests when one lookup fails', async () => {
    const { project, head } = projectWith();
    const second = project.mergedPull('feature/two', { 'two.txt': 'second text\n' });
    const read: ReadApi = (path) => path.includes(`head_sha=${head}`) ? Promise.reject(new Error('unavailable')) : project.read(path);
    const { ranges, failedLookups } = await project.lookup({ read });
    expect(ranges.map((range) => range.head)).toEqual([second]);
    expect(failedLookups).toBe(1);
  });
});

describe('prompt changes', () => {
  it('drops evidence given under a prompt other than the one in force', async () => {
    expect(await projectWith().project.evidence({ trustedPrompt: 'Stricter instructions\n' })).toEqual([]);
  });

  it('drops evidence when the prompt changed on the base line, whatever the commit dates say', async () => {
    const project = new Project();
    const head = project.branch('feature/one', 'staging-next', { 'one.txt': 'evaluated text\n' });
    project.git(['checkout', '-q', 'staging-next']);
    project.write(PROMPT_PATH, 'Stricter instructions\n');
    project.commit('Change the prompt with an old date', 1);
    project.recordPull('feature/one', head, project.merge('feature/one', 'staging-next'), { base: project.pullBase('staging-next') });
    project.runs.set(head, [project.run('feature/one', head)]);
    expect(await project.evidence({ trustedPrompt: 'Stricter instructions\n' })).toEqual([]);
    expect(await project.evidence()).toEqual([]);
    const later = project.mergedPull('feature/two', { 'two.txt': 'second text\n' });
    expect((await project.evidence({ trustedPrompt: 'Stricter instructions\n' })).map((range) => range.head)).toEqual([later]);
  });
});

describe('content that still needs an evaluation', () => {
  it('keeps text that only a merge commit adds', async () => {
    const project = new Project();
    const head = project.branch('feature/one', 'staging-next', { 'one.txt': 'evaluated text\n' });
    project.recordPull('feature/one', head, project.merge('feature/one', 'staging-next', { 'shared.txt': 'first line\nsecond line\nresolution text\n', 'one.txt': 'evaluated text\nadded in the merge\n' }));
    project.runs.set(head, [project.run('feature/one', head)]);
    const { reviewText, uncheckedCommits } = await project.remainder();
    expect(uncheckedCommits).toBe(1);
    expect(reviewText).toContain('+resolution text');
    expect(reviewText).toContain('+added in the merge');
    expect(reviewText).toContain('Merge feature/one');
    expect(reviewText).not.toContain('Change on feature/one');
  });

  it('accepts the same commits through a composed release branch and keeps its own content', async () => {
    const { project, head } = projectWith();
    project.git(['checkout', '-q', '-b', 'release/composed', 'main']);
    project.merge('feature/one', 'release/composed', { 'composed.txt': 'composed by hand\n' });
    const { reviewText, evaluated } = await project.remainder('release/composed');
    expect(evaluated.map((range) => range.head)).toEqual([head]);
    expect(reviewText).toContain('+composed by hand');
    expect(reviewText).not.toContain('evaluated text');
  });

  it('evaluates a cherry-picked copy, whose commit no evaluated pull request contains', async () => {
    const { project, head } = projectWith();
    project.git(['checkout', '-q', '-b', 'release/picked', 'main']);
    project.git(['cherry-pick', head], day(5));
    const { reviewText, evaluated } = await project.remainder('release/picked');
    expect(evaluated).toEqual([]);
    expect(reviewText).toContain('+evaluated text');
  });

  it('keeps a pull request without evidence next to one with evidence, even in the same file', async () => {
    const { project } = projectWith();
    project.mergedPull('feature/two', { 'one.txt': 'evaluated text\nunchecked text\n', 'gone.txt': 'transient text\n' }, { run: { conclusion: 'failure' } });
    project.git(['rm', '-q', 'gone.txt']);
    project.commit('Remove a file', 5);
    const { reviewText } = await project.remainder();
    expect(reviewText).toContain('+unchecked text');
    expect(reviewText).toContain('+transient text');
    expect(reviewText).toContain('Change on feature/two');
  });

  it('keeps the same text added again by a commit without evidence, where it was added', async () => {
    const { project } = projectWith();
    const lines = `evaluated text\n${Array.from({ length: 40 }, (_, index) => `line ${String(index)}\n`).join('')}`;
    project.mergedPull('feature/lines', { 'one.txt': lines });
    project.mergedPull('feature/two', { 'one.txt': `${lines}evaluated text\n` }, { run: { conclusion: 'failure' } });
    const { change } = await project.remainder();
    const content = change.patches.map((patch) => patch.content).join('');
    expect(content).toContain('+line 39\n+evaluated text\n');
    expect(content).not.toContain('+line 20\n');
  });

  it('keeps unchecked text that imitates a hunk header after a carriage return', async () => {
    const { project } = projectWith();
    project.mergedPull('feature/two', { 'two.txt': 'before\r@@ hidden text\n' }, { run: { conclusion: 'failure' } });
    const { change } = await project.remainder();
    expect(change.patches.find((patch) => patch.path === 'two.txt')?.content).toContain('before\r@@ hidden text');
  });

  it('keeps the first line of a file with a byte order mark, also when a later commit removes it', async () => {
    const { project } = projectWith();
    project.mergedPull('feature/two', { 'bom.txt': '\uFEFFunchecked first line\n', 'gone.txt': '\uFEFFremoved first line\n' }, { run: { conclusion: 'failure' } });
    project.git(['rm', '-q', 'gone.txt']);
    project.commit('Remove a file', 5);
    const { reviewText } = await project.remainder();
    expect(reviewText).toContain('unchecked first line');
    expect(reviewText).toContain('removed first line');
  });

  it('attributes repeated lines by occurrence and keeps only the surroundings of unchecked ones', async () => {
    const blocks = Array.from({ length: 5000 }, (_, index) => `evaluated block ${String(index)} {\n}\n`);
    const project = new Project();
    project.mergedPull('feature/one', { 'one.txt': blocks.join('') });
    project.mergedPull('feature/two', { 'one.txt': blocks.with(2500, 'evaluated block 2500 {\n}\nunchecked block {\n}\n').join('') }, { run: { conclusion: 'failure' } });
    const { change } = await project.remainder();
    const content = change.patches.map((patch) => patch.content).join('');
    expect(content).toContain('+unchecked block {\n+}\n');
    expect(content).toContain('+evaluated block 2500 {');
    expect(content).toMatch(/^@@ -0,0 \+4993,22 @@$/m);
    expect(Buffer.byteLength(content)).toBeLessThan(2000);
  });

  it('leaves out long evaluated lines next to an unchecked one', async () => {
    const project = new Project();
    const long = 'evaluated '.repeat(5000);
    project.mergedPull('feature/one', { 'one.txt': `${long}\nlast\n` });
    project.mergedPull('feature/two', { 'one.txt': `${long}\nunchecked text\nlast\n` }, { run: { conclusion: 'failure' } });
    const { reviewText } = await project.remainder();
    expect(reviewText).toContain('+unchecked text\n+last');
    expect(reviewText).not.toContain('evaluated evaluated');
  });

  it('sends text an evaluated pull request only moved back to where unchecked work had put it', async () => {
    const { project } = projectWith();
    const lines = Array.from({ length: 12 }, (_, index) => `line ${String(index)}\n`).join('');
    project.mergedPull('feature/lines', { 'moved.txt': lines });
    project.mergedPull('feature/two', { 'moved.txt': `unchecked text\n${lines}` }, { run: { conclusion: 'failure' } });
    project.branch('feature/three', 'staging-next', { 'moved.txt': `${lines}unchecked text\n`, 'three.txt': 'third text\n' });
    project.write('moved.txt', `unchecked text\n${lines}last evaluated line\n`);
    const head = project.commit('Move the line back');
    project.recordPull('feature/three', head, project.merge('feature/three', 'staging-next'));
    project.runs.set(head, [project.run('feature/three', head)]);
    const { change, reviewText } = await project.remainder();
    expect(change.patches.find((patch) => patch.path === 'moved.txt')?.content).toContain('+unchecked text');
    expect(reviewText).not.toContain('third text');
  });

  it('sends unchecked text that a later commit removed although an evaluated line repeats it', async () => {
    const { project } = projectWith();
    project.mergedPull('feature/two', { 'one.txt': 'evaluated text\nother\nevaluated text\n' }, { run: { conclusion: 'failure' } });
    project.mergedPull('feature/three', { 'one.txt': 'evaluated text\n' });
    const { change } = await project.remainder();
    expect(change.patches).toEqual([]);
    expect(change.transient.map((patch) => patch.content).join('')).toContain('+evaluated text');
  });

  it('leaves out an undecodable file only when an evaluation read the same bytes', async () => {
    const picture = (label: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0x80, 0]), Buffer.from(`printable ${label}`)]);
    const project = new Project();
    const save = (path: string, label: string) => { writeFileSync(join(project.root, path), picture(label)); };
    project.git(['checkout', '-q', '-b', 'feature/one', 'staging-next']);
    save('same.bin', 'evaluated bytes');
    save('changed.bin', 'evaluated bytes');
    const head = project.commit('Add files');
    project.recordPull('feature/one', head, project.merge('feature/one', 'staging-next'));
    project.runs.set(head, [project.run('feature/one', head)]);
    save('changed.bin', 'unchecked bytes');
    project.commit('Replace a file', 5);
    const { change } = await project.remainder();
    expect(change.patches.map((patch) => patch.path)).toEqual(['changed.bin']);
    expect(change.patches[0]?.content).toContain('+printable unchecked bytes');
  });

  it('always keeps the release title, body, full path list and skipped inventory', async () => {
    const { project } = projectWith();
    project.write('blob.bin', '');
    writeFileSync(join(project.root, 'blob.bin'), Buffer.from([0xff, 0xfe, 0xfd, 0x80, 0x81]));
    project.commit('Add a blob', 5);
    const { change, reviewText } = await project.remainder();
    expect(change.pullRequest).toBe('Release title\nRelease body');
    expect(reviewText).toContain('Release title\nRelease body');
    expect(change.paths).toEqual(['blob.bin', 'one.txt']);
    expect(change.skipped).toEqual(['unscanned:blob.bin']);
  });

  it('refuses when the content without evidence is still too large', async () => {
    const { project } = projectWith();
    project.write('large.txt', Array.from({ length: 60_000 }, (_, index) => `unchecked line number ${String(index)}`).join('\n'));
    project.commit('Add a large file', 5);
    await expect(project.remainder()).rejects.toThrow('OSS hygiene AI input exceeds eight parts; maintainer review is required.');
  });
});

describe('evidence that relied on other evidence', () => {
  it('gives none for a pull request into a release branch that did not fit by itself', async () => {
    const { project } = projectWith();
    expect(await project.evidence({ fitsAlone: () => false })).toHaveLength(1);
    project.git(['branch', 'staging', 'main']);
    project.git(['checkout', '-q', '-b', 'release/composed', 'staging-next']);
    project.write('composed.txt', 'composed by hand\n');
    const head = project.commit('Compose the release');
    project.recordPull('release/composed', head, project.merge('release/composed', 'staging'), { base: project.pullBase('staging') });
    project.runs.set(head, [project.run('release/composed', head)]);
    expect((await project.evidence({ head: 'staging' })).map((range) => range.head)).toContain(head);
    expect((await project.evidence({ head: 'staging', fitsAlone: () => false })).map((range) => range.head)).not.toContain(head);
  });
});

describe('evidence handed from the plan to the parts', () => {
  it('drops a list too long for one environment variable', () => {
    const range = { base: 'a'.repeat(40), head: 'b'.repeat(40) };
    expect(parseEvaluatedRanges(serializeEvaluatedRanges(Array.from({ length: 900 }, () => range)))).toHaveLength(900);
    expect(serializeEvaluatedRanges(Array.from({ length: 1300 }, () => range))).toBe('');
    expect(serializeEvaluatedRanges([])).toBe('');
  });

  it.each(['{}', '[{}]', '[{"base":"main","head":"HEAD"}]', '[null]', 'text'])('rejects %s', (raw) => {
    expect(() => parseEvaluatedRanges(raw)).toThrow();
  });

  it('limits evidence to same-repository pull requests into the release branches', () => {
    const event = (base: string, headRepository = repository) => ({ pull_request: { head: { repo: { full_name: headRepository } }, base: { ref: base, repo: { full_name: repository } } } });
    for (const base of ['main', 'staging']) expect(isReleasePullRequest(event(base), 'pull_request_target', repository)).toBe(true);
    expect(isReleasePullRequest(event('staging-next'), 'pull_request_target', repository)).toBe(false);
    expect(isReleasePullRequest(event('main', 'example/fork'), 'pull_request_target', repository)).toBe(false);
    expect(isReleasePullRequest(event('main'), 'push', repository)).toBe(false);
    expect(isReleasePullRequest({}, 'pull_request_target', repository)).toBe(false);
  });
});

describe('planning and preparing a release pull request', () => {
  const large = Array.from({ length: 60_000 }, (_, index) => `evaluated line number ${String(index)}`).join('\n');
  const releaseProject = (content: string) => {
    const project = new Project();
    project.mergedPull('feature/large', { 'large.txt': content });
    project.write('late.txt', 'unchecked text\n');
    project.commit('Add late text', 5);
    return project;
  };

  const review = async (project: Project, mode: 'plan' | 'prepare', { base = 'main', head = 'staging-next', headRepository = repository, token = 'synthetic', read = project.read, env = {} }: {
    base?: string; head?: string; headRepository?: string; token?: string; read?: ReadApi; env?: Record<string, string>;
  } = {}) => {
    project.publishBranches();
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? '');
      read((request.url ?? '').slice(1)).then(
        (body) => { response.end(JSON.stringify(body)); },
        () => { response.writeHead(500).end(); },
      );
    });
    await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Missing server port');
    const temporary = temporaryDirectory();
    const eventPath = join(temporary, 'event.json');
    const outputPath = join(temporary, 'output');
    writeFileSync(outputPath, '');
    writeFileSync(eventPath, JSON.stringify({ pull_request: {
      title: 'Release title', body: 'Release body', head: { repo: { full_name: headRepository } }, base: { ref: base, repo: { full_name: repository } },
    } }));
    try {
      const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), join(import.meta.dirname, 'oss-hygiene-review.ts'), mode], {
        cwd: project.root, stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env, GH_TOKEN: token, GITHUB_API_URL: `http://127.0.0.1:${String(address.port)}`, GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_EVENT_PATH: eventPath,
          GITHUB_REPOSITORY: repository, GITHUB_OUTPUT: outputPath, RUNNER_TEMP: temporary, SCAN_BASE: project.base, HEAD_SHA: project.git(['rev-parse', head]), ...env,
        },
      });
      let log = '';
      child.stdout.on('data', (chunk: Buffer) => { log += chunk.toString(); });
      child.stderr.on('data', (chunk: Buffer) => { log += chunk.toString(); });
      const status = await new Promise<number | null>((done) => { child.on('close', done); });
      const outputs = new Map([...readFileSync(outputPath, 'utf8').matchAll(/^(\w+)<<(HYGIENE_\w+)\n([\s\S]*?)\n\2$/gm)].map((match) => [match[1], match[3]]));
      return { status, log, outputs, requests, temporary };
    } finally {
      await new Promise((done) => { server.close(done); });
    }
  };

  it('plans only the unchecked rest of an oversized release and prepares the same rest', async () => {
    const project = releaseProject(large);
    const plan = await review(project, 'plan');
    expect(plan.log).toBe('OSS hygiene AI: evaluated pull requests: 1; commits left to evaluate: 2 of 3.\n');
    expect(plan.status).toBe(0);
    expect(plan.outputs.get('count')).toBe('1');
    const evidence = plan.outputs.get('evidence') ?? '';
    const prepared = await review(project, 'prepare', { env: { PART: '1', PART_COUNT: '1', EVIDENCE: evidence } });
    expect(prepared.status, prepared.log).toBe(0);
    expect(prepared.requests).toEqual([]);
    const input = join(prepared.temporary, 'oss-hygiene-input');
    expect(readFileSync(join(input, 'patches', '0001.patch'), 'utf8')).toContain('+unchecked text');
    expect(readFileSync(join(input, 'pull-request.txt'), 'utf8')).toContain('Release title\nRelease body');
    expect(readFileSync(join(input, 'change-paths.txt'), 'utf8')).toBe('"large.txt"\n"late.txt"\n');
    expect((await review(project, 'prepare', { env: { PART: '1', PART_COUNT: '1' } })).status).toBe(1);
  });

  it('refuses an oversized change without a token, outside the release branches or without evidence', async () => {
    const project = releaseProject(large);
    const refusal = 'OSS hygiene AI input exceeds eight parts; maintainer review is required.\n';
    for (const options of [{ token: '' }, { base: 'staging-next' }]) {
      const plan = await review(project, 'plan', options);
      expect(plan).toMatchObject({ status: 1, log: refusal, requests: [] });
      expect(plan.outputs.has('planned')).toBe(false);
    }
    project.runs.clear();
    expect(await review(project, 'plan')).toMatchObject({ status: 1, log: refusal });
  });

  it('withdraws an oversized composed pull request together with the evidence it relied on', async () => {
    const project = new Project();
    const evaluated = project.mergedPull('feature/large', { 'large.txt': large });
    project.git(['branch', 'staging', 'main']);
    project.git(['branch', 'release/composed', 'staging-next']);
    const composed = project.git(['rev-parse', 'release/composed']);
    project.recordPull('release/composed', composed, project.merge('release/composed', 'staging'), { base: project.pullBase('staging') });
    project.runs.set(composed, [project.run('release/composed', composed)]);
    expect((await review(project, 'plan', { head: 'staging' })).status).toBe(0);
    project.runs.set(evaluated, [project.run('feature/large', evaluated, { conclusion: 'failure' })]);
    expect((await review(project, 'plan', { head: 'staging' })).status).toBe(1);
  });

  it('keeps evidence for a composed pull request whose multi-byte text already exceeds the byte floor', async () => {
    const project = new Project();
    project.git(['checkout', '-q', '-b', 'feature/one', 'staging-next']);
    project.write('one.txt', 'one\n');
    project.commit('m'.repeat(50_000));
    project.merge('feature/one', 'staging-next');
    project.git(['branch', 'staging', 'main']);
    project.git(['branch', 'release/composed', 'staging-next']);
    const composed = project.git(['rev-parse', 'release/composed']);
    const text = { title: 'Release', body: '€'.repeat(30_000) };
    project.recordPull('release/composed', composed, project.merge('release/composed', 'staging'), { base: project.pullBase('staging'), ...text });
    project.runs.set(composed, [project.run('release/composed', composed)]);
    const { change } = collectDiffByCommit(project.root, project.base, composed, JSON.stringify(text), policy);
    expect(Buffer.byteLength(change.pullRequest, 'utf8')).toBe(90_008);
    const parts = partitionChange(change);
    expect(parts).toHaveLength(1);
    expect(parts[0]?.files.reduce((sum, file) => sum + Buffer.byteLength(file.content, 'utf8'), 0)).toBe(140_444);
    project.mergedPull('feature/large', { 'large.txt': large });
    project.merge('staging-next', 'staging');
    const plan = await review(project, 'plan', { head: 'staging' });
    expect(plan.status, plan.log).toBe(0);
    expect(parseEvaluatedRanges(plan.outputs.get('evidence') ?? '').map((range) => range.head)).toContain(composed);
  });

  it.each([
    ['a body of many bytes', 65_000, '€'.repeat(30_000)],
    ['a long body shortened after the evaluation', 106_000, 'Short body'],
  ])('withdraws a composed pull request whose commit messages and text did not fit together: %s', async (_name, messageLength, body) => {
    const project = new Project();
    const message = `Evaluated message ${'m'.repeat(messageLength)}`;
    project.git(['checkout', '-q', '-b', 'feature/one', 'staging-next']);
    project.write('one.txt', 'evaluated text\n');
    const evaluated = project.commit(message);
    project.recordPull('feature/one', evaluated, project.merge('feature/one', 'staging-next'));
    project.git(['branch', 'staging', 'main']);
    project.git(['branch', 'release/composed', 'staging-next']);
    const composed = project.git(['rev-parse', 'release/composed']);
    project.recordPull('release/composed', composed, project.merge('release/composed', 'staging'), { base: project.pullBase('staging'), title: 'Composed release', body });
    project.runs.set(composed, [project.run('release/composed', composed)]);
    project.runs.set(evaluated, [project.run('feature/one', evaluated, { conclusion: 'failure' })]);
    project.mergedPull('feature/large', { 'large.txt': large });
    project.merge('staging-next', 'staging');
    const plan = await review(project, 'plan', { head: 'staging' });
    expect(plan.status, plan.log).toBe(0);
    const parts = plan.outputs.get('count') ?? '';
    const prepared = await review(project, 'prepare', { head: 'staging', env: { PART: '1', PART_COUNT: parts, EVIDENCE: plan.outputs.get('evidence') ?? '' } });
    const input = join(prepared.temporary, 'oss-hygiene-input');
    expect(readFileSync(join(input, 'commit-messages.txt'), 'utf8').includes(message)).toBe(true);
    expect(readFileSync(join(input, 'patches', '0001.patch'), 'utf8')).toContain('+evaluated text');
  });

  it('reports failed lookups by count and refuses', async () => {
    const plan = await review(releaseProject(large), 'plan', { read: () => Promise.reject(new Error('refused')) });
    expect(plan.status).toBe(1);
    expect(plan.log).toBe('OSS hygiene AI: evidence lookups that failed: 1.\nOSS hygiene AI input exceeds eight parts; maintainer review is required.\n');
  });

  it('keeps fork-owned and ordinary-sized pull requests away from evidence', async () => {
    const fork = await review(releaseProject(large), 'plan', { headRepository: 'example/fork' });
    expect(fork).toMatchObject({ status: 0, requests: [] });
    expect(fork.outputs.get('mode')).toBe('fork');
    const small = await review(releaseProject('evaluated text\n'), 'plan');
    expect(small).toMatchObject({ status: 0, log: '', requests: [] });
    expect(small.outputs.get('evidence')).toBe('');
  });
});
