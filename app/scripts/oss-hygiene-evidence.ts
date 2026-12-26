import { contentLines, git, novelLines } from './oss-hygiene.js';
import type { Change, CollectedChange, CommitAdditions, Policy } from './oss-hygiene.js';

export const PROMPT_PATH = '.github/oss-hygiene/PROMPT.txt';
const HYGIENE_WORKFLOW = 'oss-hygiene.yml';
const TRUSTED_BASES: readonly unknown[] = ['main', 'staging', 'staging-next'];
const BASE_CHANGES: readonly unknown[] = ['base_ref_changed', 'automatic_base_change_succeeded', 'base_ref_force_pushed'];
const BASE_CHANGE_MARGIN_MS = 5 * 60_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 100;
const CONCURRENT_LOOKUPS = 6;
const REQUEST_TIMEOUT_MS = 20_000;
const SHA = /^[0-9a-f]{40}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export type EvaluatedRange = { base: string; head: string };
export type ReadApi = (path: string) => Promise<unknown>;
type Candidate = { number: number; branch: string; head: string; merge: string; createdAt: string };

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const field = (value: unknown, ...names: string[]): unknown =>
  names.reduce<unknown>((current, name) => record(current) ? current[name] : undefined, value);
const sha = (value: unknown): value is string => typeof value === 'string' && SHA.test(value);
const timestamp = (value: unknown): value is string => typeof value === 'string' && TIMESTAMP.test(value);
const revisions = (root: string, args: readonly string[]): string[] =>
  git(root, ['rev-list', ...args]).toString().split('\n').filter(Boolean);

export const githubApi = (token: string, origin: string): ReadApi => async (path) => {
  const response = await fetch(`${origin}/${path}`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': 'oss-hygiene', 'x-github-api-version': '2022-11-28' },
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error('GitHub API request failed');
  return response.json();
};

async function everyPage(read: ReadApi, path: string): Promise<unknown[]> {
  const items: unknown[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const batch = await read(`${path}${path.includes('?') ? '&' : '?'}per_page=${String(PAGE_SIZE)}&page=${String(page)}`);
    if (!Array.isArray(batch)) throw new Error('Unexpected GitHub API response');
    items.push(...batch);
    if (batch.length < PAGE_SIZE) return items;
  }
  throw new Error('GitHub API listing is too long');
}

function mergedCandidates(pulls: readonly unknown[], repository: string, inRange: ReadonlySet<string>): Candidate[] {
  const ownPulls = pulls.filter((pull) => field(pull, 'head', 'repo', 'full_name') === repository);
  return ownPulls.flatMap((pull) => {
    const number = field(pull, 'number');
    const branch = field(pull, 'head', 'ref');
    const head = field(pull, 'head', 'sha');
    const merge = field(pull, 'merge_commit_sha');
    const createdAt = field(pull, 'created_at');
    if (typeof number !== 'number' || typeof branch !== 'string' || !sha(head) || !sha(merge) || !timestamp(createdAt)
      || !inRange.has(head) || !timestamp(field(pull, 'merged_at')) || !TRUSTED_BASES.includes(field(pull, 'base', 'ref'))
      || field(pull, 'base', 'repo', 'full_name') !== repository) return [];
    const branchIsReused = ownPulls.some((other) => other !== pull && field(other, 'head', 'ref') === branch);
    return branchIsReused ? [] : [{ number, branch, head, merge, createdAt }];
  });
}

const latestBy = (runs: readonly unknown[], order: (run: unknown) => number): unknown =>
  [...runs].sort((left, right) => Number(order(right) > order(left)) - Number(order(right) < order(left)))[0];

export function decidingRunTime(payload: unknown, repository: string, branch: string, head: string): string | undefined {
  const runs = field(payload, 'workflow_runs');
  if (!Array.isArray(runs) || runs.length !== field(payload, 'total_count')) return undefined;
  const trusted = runs.filter((run: unknown) => field(run, 'path') === `.github/workflows/${HYGIENE_WORKFLOW}`
    && field(run, 'event') === 'pull_request_target' && field(run, 'head_sha') === head && field(run, 'head_branch') === branch
    && field(run, 'repository', 'full_name') === repository && field(run, 'head_repository', 'full_name') === repository);
  if (trusted.some((run) => field(run, 'status') !== 'completed')) return undefined;
  const finished = trusted.filter((run) => field(run, 'conclusion') !== 'cancelled');
  const newest = latestBy(finished, (run) => {
    const number = field(run, 'run_number');
    return typeof number === 'number' ? number : Number.POSITIVE_INFINITY;
  });
  const lastStarted = latestBy(finished, (run) => {
    const startedAt = field(run, 'run_started_at');
    return timestamp(startedAt) ? Date.parse(startedAt) : Number.POSITIVE_INFINITY;
  });
  const createdAt = field(newest, 'created_at');
  return [newest, lastStarted].every((run) => field(run, 'conclusion') === 'success') && timestamp(createdAt) ? createdAt : undefined;
}

function lastBaseChange(events: readonly unknown[]): number {
  return Math.max(0, ...events.filter((event) => BASE_CHANGES.includes(field(event, 'event'))).map((event) => {
    const createdAt = field(event, 'created_at');
    return timestamp(createdAt) ? Date.parse(createdAt) : Number.POSITIVE_INFINITY;
  }));
}

function evaluatedRange(root: string, candidate: Candidate, trustedPrompt: Buffer): EvaluatedRange | undefined {
  const [, mergedInto, mergedHead, ...others] = git(root, ['rev-list', '--parents', '-n', '1', candidate.merge]).toString().trim().split(' ');
  if (mergedInto === undefined || mergedHead !== candidate.head || others.length > 0) return undefined;
  const [oldestPossibleBase] = revisions(root, ['-1', '--first-parent', `--before=${candidate.createdAt}`, mergedInto]);
  if (oldestPossibleBase === undefined) return undefined;
  const promptChanges = revisions(root, ['--first-parent', `${oldestPossibleBase}..${mergedInto}`, '--', PROMPT_PATH]);
  if (promptChanges.length > 0 || !git(root, ['show', `${mergedInto}:${PROMPT_PATH}`]).equals(trustedPrompt)) return undefined;
  const mergeBases = git(root, ['merge-base', '--all', mergedInto, candidate.head]).toString().split('\n').filter(Boolean);
  const [base] = mergeBases;
  return base === undefined || mergeBases.length > 1 ? undefined : { base, head: candidate.head };
}

export async function findEvaluatedRanges({ root, base, head, repository, trustedPrompt, read }: {
  root: string; base: string; head: string; repository: string; trustedPrompt: Buffer; read: ReadApi;
}): Promise<EvaluatedRange[]> {
  const inRange = new Set(revisions(root, [`${base}..${head}`]));
  const pulls = await everyPage(read, `repos/${repository}/pulls?state=all&sort=created&direction=asc`).catch(() => []);
  const pending = mergedCandidates(pulls, repository, inRange);
  const accepted: EvaluatedRange[] = [];
  const evaluate = async (candidate: Candidate) => {
    const runs = await read(`repos/${repository}/actions/workflows/${HYGIENE_WORKFLOW}/runs?head_sha=${candidate.head}&event=pull_request_target&per_page=${String(PAGE_SIZE)}`);
    const decidedAt = decidingRunTime(runs, repository, candidate.branch, candidate.head);
    if (decidedAt === undefined) return;
    const events = await everyPage(read, `repos/${repository}/issues/${String(candidate.number)}/events`);
    if (Date.parse(decidedAt) <= lastBaseChange(events) + BASE_CHANGE_MARGIN_MS) return;
    const range = evaluatedRange(root, candidate, trustedPrompt);
    if (range !== undefined) accepted.push(range);
  };
  const worker = async () => {
    for (let next = pending.shift(); next !== undefined; next = pending.shift()) await evaluate(next).catch(() => undefined);
  };
  await Promise.all(Array.from({ length: CONCURRENT_LOOKUPS }, worker));
  return accepted.sort((left, right) => left.head.localeCompare(right.head));
}

export function parseEvaluatedRanges(raw: string): EvaluatedRange[] {
  if (raw === '') return [];
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value)) throw new Error('Invalid evidence');
  return value.map((item: unknown) => {
    const base = field(item, 'base');
    const head = field(item, 'head');
    if (!sha(base) || !sha(head)) throw new Error('Invalid evidence');
    return { base, head };
  });
}

const additionKey = (path: string, text: string) => JSON.stringify([path, text]);
const patchHunks = (content: string) => content.split(/(?<=\n)(?=@@ )/);
const addedTexts = (hunk: string) => hunk.split('\n').slice(1).filter((line) => line.startsWith('+')).map((line) => line.slice(1));

function withoutEvaluatedHunks(change: Change, unchecked: ReadonlySet<string>): Change['patches'] {
  return change.patches.flatMap(({ path, content }) => {
    const [header = '', ...hunks] = patchHunks(content);
    const kept = hunks.filter((hunk) => addedTexts(hunk).some((text) => unchecked.has(additionKey(path, text))));
    return kept.length === 0 ? [] : [{ path, content: header + kept.join('') }];
  });
}

export type Remainder = { change: Change; commits: number; uncheckedCommits: number };

export function uncheckedRemainder({ root, base, head, policy, collected, evaluated }: {
  root: string; base: string; head: string; policy: Policy; collected: CollectedChange; evaluated: readonly EvaluatedRange[];
}): Remainder {
  const { change, commits } = collected;
  const checkedCommits = new Set(evaluated.flatMap((range) => revisions(root, [`${range.base}..${range.head}`])));
  const uncheckedCommits = commits.filter((commit) => !checkedCommits.has(commit.sha));
  const attributed = new Set(additionKeys(commits));
  const unchecked = new Set(additionKeys(uncheckedCommits));
  const netAdditions = new Set<string>();
  for (const { path, content } of change.patches) {
    const added = patchHunks(content).slice(1).flatMap(addedTexts);
    const novel = new Set(novelLines(
      contentLines(root, head, path, policy, new Set<string>()), contentLines(root, base, path, policy, new Set<string>()),
    ).map((line) => line.text));
    for (const text of added) {
      const key = additionKey(path, text);
      netAdditions.add(key);
      if (text !== '' && novel.has(text) && !attributed.has(key)) unchecked.add(key);
    }
  }
  const transientByPath = new Map<string, Set<string>>();
  for (const { path, text } of uncheckedCommits.flatMap((commit) => commit.additions)) {
    if (text === '' || netAdditions.has(additionKey(path, text))) continue;
    transientByPath.set(path, (transientByPath.get(path) ?? new Set<string>()).add(text));
  }
  return {
    change: {
      ...change,
      patches: withoutEvaluatedHunks(change, unchecked),
      transient: [...transientByPath].map(([path, texts]) => ({ path, content: `Path: ${JSON.stringify(path)}\n${[...texts].map((text) => `+${text}`).join('\n')}\n` })),
      messages: uncheckedCommits.map((commit) => commit.message).join(''),
    },
    commits: commits.length,
    uncheckedCommits: uncheckedCommits.length,
  };
}

function additionKeys(commits: readonly CommitAdditions[]): string[] {
  return commits.flatMap((commit) => commit.additions).filter(({ text }) => text !== '').map(({ path, text }) => additionKey(path, text));
}
