import { blobContent, blobId, decodeText, git } from './oss-hygiene.js';
import type { Change, CollectedChange, Patch } from './oss-hygiene.js';

export const PROMPT_PATH = '.github/oss-hygiene/PROMPT.txt';
const HYGIENE_WORKFLOW = 'oss-hygiene.yml';
export const RELEASE_BASES: readonly unknown[] = ['main', 'staging'];
const TRUSTED_BASES: readonly unknown[] = [...RELEASE_BASES, 'staging-next'];
const BASE_CHANGES: readonly unknown[] = ['base_ref_changed', 'automatic_base_change_succeeded', 'base_ref_force_pushed'];
const BASE_CHANGE_MARGIN_MS = 5 * 60_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 100;
const CONCURRENT_LOOKUPS = 6;
const REQUEST_TIMEOUT_MS = 20_000;
const SERIALIZED_EVIDENCE_CAP = 100_000;
const CONTEXT_LINES = 10;
const LONGEST_CONTEXT_LINE = 1_000;
const SHA = /^[0-9a-f]{40}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export type EvaluatedRange = { base: string; head: string };
export type ReadApi = (path: string) => Promise<unknown>;
export type Evidence = { ranges: EvaluatedRange[]; failedLookups: number };
type Candidate = { number: number; branch: string; head: string; merge: string; baseRef: string; baseTip: string; text: string };
export type FitsAlone = (range: EvaluatedRange, pullRequest: string) => boolean;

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
    const title = field(pull, 'title');
    const body = field(pull, 'body');
    const baseRef = field(pull, 'base', 'ref');
    const baseTip = field(pull, 'base', 'sha');
    if (typeof number !== 'number' || typeof branch !== 'string' || !sha(head) || !sha(merge) || !sha(baseTip)
      || !inRange.has(head) || !timestamp(field(pull, 'merged_at')) || typeof baseRef !== 'string' || !TRUSTED_BASES.includes(baseRef)
      || typeof title !== 'string' || (body !== null && typeof body !== 'string')
      || field(pull, 'base', 'repo', 'full_name') !== repository) return [];
    const branchIsReused = ownPulls.some((other) => other !== pull && field(other, 'head', 'ref') === branch);
    return branchIsReused ? [] : [{ number, branch, head, merge, baseRef, baseTip, text: JSON.stringify({ title, body }) }];
  });
}

const latestBy = <T>(runs: readonly T[], order: (run: T) => number): T[] => {
  const latest = Math.max(...runs.map(order));
  return runs.filter((run) => order(run) === latest);
};

export function decidingRunTime(payload: unknown, repository: string, branch: string, head: string): string | undefined {
  const runs = field(payload, 'workflow_runs');
  if (!Array.isArray(runs) || runs.length !== field(payload, 'total_count')) return undefined;
  const trusted = runs.filter((run: unknown) => field(run, 'path') === `.github/workflows/${HYGIENE_WORKFLOW}`
    && field(run, 'event') === 'pull_request_target' && field(run, 'head_sha') === head && field(run, 'head_branch') === branch
    && field(run, 'repository', 'full_name') === repository && field(run, 'head_repository', 'full_name') === repository);
  const candidates = trusted.filter((run) => field(run, 'conclusion') !== 'cancelled').map((run) => {
    const number = field(run, 'run_number');
    const startedAt = field(run, 'run_started_at');
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1
      || typeof startedAt !== 'string' || !Number.isFinite(Date.parse(startedAt))) throw new Error('Invalid workflow run ordering');
    return { run, number, startedAt: Date.parse(startedAt) };
  });
  if (candidates.some(({ run }) => field(run, 'status') !== 'completed')) return undefined;
  const newest = latestBy(candidates, ({ number }) => number);
  const lastStarted = latestBy(candidates, ({ startedAt }) => startedAt);
  const creationTimes = newest.map(({ run }) => field(run, 'created_at'));
  if (!creationTimes.every(timestamp) || creationTimes.some((time) => !Number.isFinite(Date.parse(time)))) return undefined;
  return [...newest, ...lastStarted].every(({ run }) => field(run, 'conclusion') === 'success') ? creationTimes.sort()[0] : undefined;
}

function lastBaseChange(events: readonly unknown[]): number {
  return Math.max(0, ...events.filter((event) => BASE_CHANGES.includes(field(event, 'event'))).map((event) => {
    const createdAt = field(event, 'created_at');
    return timestamp(createdAt) ? Date.parse(createdAt) : Number.POSITIVE_INFINITY;
  }));
}

function evaluatedRange(root: string, candidate: Candidate, trustedPrompt: Buffer): EvaluatedRange | undefined {
  const [, mergedInto, mergedHead, ...otherParents] = git(root, ['rev-list', '--parents', '-n', '1', candidate.merge]).toString().trim().split(' ');
  if (mergedInto === undefined || mergedHead !== candidate.head || otherParents.length > 0) return undefined;
  const baseLine = revisions(root, ['--first-parent', `refs/remotes/origin/${candidate.baseRef}`]);
  if (!baseLine.includes(candidate.merge)) return undefined;
  const [start, ...otherStarts] = git(root, ['merge-base', '--all', mergedInto, candidate.head]).toString().split('\n').filter(Boolean);
  if (start === undefined || otherStarts.length > 0) return undefined;
  const possibleBases = baseLine.slice(baseLine.indexOf(mergedInto), baseLine.indexOf(start) + 1);
  if (!possibleBases.includes(candidate.baseTip)) return undefined;
  const promptChanges = revisions(root, ['--first-parent', `${start}..${mergedInto}`, '--', PROMPT_PATH]);
  if (promptChanges.length > 0 || !git(root, ['show', `${start}:${PROMPT_PATH}`]).equals(trustedPrompt)) return undefined;
  return { base: start, head: candidate.head };
}

async function hasPassingRun(read: ReadApi, repository: string, candidate: Candidate): Promise<boolean> {
  const runs = await read(`repos/${repository}/actions/workflows/${HYGIENE_WORKFLOW}/runs?head_sha=${candidate.head}&event=pull_request_target&per_page=${String(PAGE_SIZE)}`);
  const listing = field(runs, 'workflow_runs');
  if (!Array.isArray(listing) || listing.length !== field(runs, 'total_count')) throw new Error('Incomplete workflow run listing');
  const decidedAt = decidingRunTime(runs, repository, candidate.branch, candidate.head);
  if (decidedAt === undefined) return false;
  const events = await everyPage(read, `repos/${repository}/issues/${String(candidate.number)}/events`);
  return Date.parse(decidedAt) > lastBaseChange(events) + BASE_CHANGE_MARGIN_MS;
}

export async function findEvaluatedRanges({ root, base, head, repository, trustedPrompt, read, fitsAlone }: {
  root: string; base: string; head: string; repository: string; trustedPrompt: Buffer; read: ReadApi; fitsAlone: FitsAlone;
}): Promise<Evidence> {
  const inRange = new Set(revisions(root, [`${base}..${head}`]));
  const pulls = await everyPage(read, `repos/${repository}/pulls?state=all&sort=created&direction=asc`).catch(() => undefined);
  if (pulls === undefined) return { ranges: [], failedLookups: 1 };
  const pending = mergedCandidates(pulls, repository, inRange);
  const passed: Candidate[] = [];
  let failedLookups = 0;
  const worker = async () => {
    for (let next = pending.shift(); next !== undefined; next = pending.shift()) {
      try { if (await hasPassingRun(read, repository, next)) passed.push(next); } catch { failedLookups += 1; }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENT_LOOKUPS }, worker));
  const ranges = passed.flatMap((candidate) => {
    try {
      const range = evaluatedRange(root, candidate, trustedPrompt);
      return range === undefined || (RELEASE_BASES.includes(candidate.baseRef) && !fitsAlone(range, candidate.text)) ? [] : [range];
    } catch { failedLookups += 1; return []; }
  });
  return { ranges: ranges.sort((left, right) => left.head.localeCompare(right.head)), failedLookups };
}

export function serializeEvaluatedRanges(ranges: readonly EvaluatedRange[]): string {
  const serialized = JSON.stringify(ranges);
  return ranges.length === 0 || serialized.length > SERIALIZED_EVIDENCE_CAP ? '' : serialized;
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

type PatchLine = { raw: string; added: string | undefined; before: number; after: number };
type Hunk = { section: string; lines: PatchLine[] };
type ParsedPatch = { header: string; hunks: Hunk[] };

function parsePatch(content: string): ParsedPatch | undefined {
  const [header = '', ...sections] = content.split(/(?<=\n)(?=@@ )/);
  const hunks: Hunk[] = [];
  for (const text of sections) {
    const [title = '', ...rows] = text.split(/(?<=\n)/);
    const position = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(title);
    if (position === null) return undefined;
    let before = Number(position[1]);
    let after = Number(position[2]);
    const lines = rows.map((raw) => {
      const line = { raw, added: raw.startsWith('+') ? raw.slice(1).replace(/\n$/, '') : undefined, before, after };
      if (raw.startsWith('-') || raw.startsWith(' ')) before += 1;
      if (raw.startsWith('+') || raw.startsWith(' ')) after += 1;
      return line;
    });
    hunks.push({ section: title.slice(position[0].length).replace(/\n$/, ''), lines });
  }
  return { header, hunks };
}

function surroundings({ lines }: Hunk, unchecked: (line: PatchLine) => boolean): PatchLine[][] {
  const kept = new Set<number>();
  lines.forEach((line, index) => {
    if (!unchecked(line)) return;
    for (let near = Math.max(0, index - CONTEXT_LINES); near <= Math.min(lines.length - 1, index + CONTEXT_LINES); near += 1) {
      if (near === index || (lines[near]?.raw.length ?? 0) <= LONGEST_CONTEXT_LINE) kept.add(near);
    }
  });
  const groups: PatchLine[][] = [];
  lines.forEach((line, index) => {
    if (!kept.has(index)) return;
    if (kept.has(index - 1)) groups.at(-1)?.push(line);
    else groups.push([line]);
  });
  return groups;
}

function hunkText(section: string, lines: readonly PatchLine[]): string {
  const [first] = lines;
  const count = (prefix: string) => lines.filter(({ raw }) => raw.startsWith(prefix) || raw.startsWith(' ')).length;
  const body = lines.map(({ raw }) => raw).join('');
  return `@@ -${String(first?.before ?? 0)},${String(count('-'))} +${String(first?.after ?? 0)},${String(count('+'))} @@${section}\n${body}${body.endsWith('\n') ? '' : '\n'}`;
}

function introducingCommits(root: string, base: string, head: string, path: string): Map<number, string> {
  const commits = new Map<number, string>();
  for (const line of git(root, ['-c', 'blame.ignoreRevsFile=', 'blame', '--porcelain', '--no-textconv', `${base}..${head}`, '--', path]).toString().split('\n')) {
    const [, commit, number] = /^([0-9a-f]{40}) \d+ (\d+)(?: \d+)?$/.exec(line) ?? [];
    if (commit !== undefined && number !== undefined) commits.set(Number(number), commit);
  }
  return commits;
}

class EvaluatedText {
  private readonly rangesByCommit = new Map<string, EvaluatedRange[]>();
  private readonly shown = new Map<string, ReadonlySet<string> | undefined>();

  constructor(private readonly root: string, private readonly ranges: readonly EvaluatedRange[]) {
    for (const range of ranges) {
      for (const commit of revisions(root, [`${range.base}..${range.head}`])) this.rangesByCommit.set(commit, [...this.rangesByCommit.get(commit) ?? [], range]);
    }
  }

  covers(commit: string): boolean {
    return this.rangesByCommit.has(commit);
  }

  showedLine(commit: string, path: string, text: string): boolean {
    return (this.rangesByCommit.get(commit) ?? []).some((range) => this.shownLines(range, path)?.has(text) ?? false);
  }

  showedWholeFile(head: string, path: string): boolean {
    const blob = blobId(this.root, head, path);
    if (blob === undefined || decodeText(blobContent(this.root, blob)) !== undefined) return false;
    return this.ranges.some((range) => blobId(this.root, range.head, path) === blob && blobId(this.root, range.base, path) !== blob
      && this.shownLines(range, path) === undefined);
  }

  private shownLines(range: EvaluatedRange, path: string): ReadonlySet<string> | undefined {
    const key = JSON.stringify([range.base, range.head, path]);
    if (!this.shown.has(key)) this.shown.set(key, this.readShownLines(range, path));
    return this.shown.get(key);
  }

  private readShownLines(range: EvaluatedRange, path: string): ReadonlySet<string> | undefined {
    const patch = git(this.root, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--text', '--unified=0', range.base, range.head, '--', path]);
    if (patch.includes(0) || decodeText(patch) === undefined) return undefined;
    const lines = parsePatch(patch.toString())?.hunks.flatMap((hunk) => hunk.lines) ?? [];
    return new Set(lines.flatMap(({ added }) => added === undefined ? [] : [added]));
  }
}

function uncheckedPatch(root: string, base: string, head: string, { path, content }: Patch, evaluated: EvaluatedText): Patch[] {
  const parsed = parsePatch(content);
  if (parsed === undefined) return evaluated.showedWholeFile(head, path) ? [] : [{ path, content }];
  if (!parsed.hunks.some((hunk) => hunk.lines.some(({ added }) => added !== undefined))) return [];
  const commits = introducingCommits(root, base, head, path);
  const unchecked = ({ added, after }: PatchLine) => added !== undefined && added !== '' && !evaluated.showedLine(commits.get(after) ?? '', path, added);
  const kept = parsed.hunks.flatMap((hunk) => surroundings(hunk, unchecked).map((lines) => hunkText(hunk.section, lines)));
  return kept.length === 0 ? [] : [{ path, content: parsed.header + kept.join('') }];
}

export type Remainder = { change: Change; commits: number; uncheckedCommits: number };

export function uncheckedRemainder({ root, base, head, collected, evaluated }: {
  root: string; base: string; head: string; collected: CollectedChange; evaluated: readonly EvaluatedRange[];
}): Remainder {
  const { change, commits } = collected;
  const evaluatedText = new EvaluatedText(root, evaluated);
  const uncheckedCommits = commits.filter((commit) => !evaluatedText.covers(commit.sha));
  const patches = change.patches.flatMap((patch) => uncheckedPatch(root, base, head, patch, evaluatedText));
  const additionKey = (path: string, text: string) => JSON.stringify([path, text]);
  const sent = new Set(patches.flatMap(({ path, content }) => content.split('\n').filter((line) => line.startsWith('+')).map((line) => additionKey(path, line.slice(1)))));
  const transientByPath = new Map<string, Set<string>>();
  for (const { path, text } of uncheckedCommits.flatMap((commit) => commit.additions)) {
    if (text === '' || sent.has(additionKey(path, text))) continue;
    transientByPath.set(path, (transientByPath.get(path) ?? new Set<string>()).add(text));
  }
  return {
    change: {
      ...change,
      patches,
      transient: [...transientByPath].map(([path, texts]) => ({ path, content: `Path: ${JSON.stringify(path)}\n${[...texts].map((text) => `+${text}`).join('\n')}\n` })),
      messages: uncheckedCommits.map((commit) => commit.message).join(''),
    },
    commits: commits.length,
    uncheckedCommits: uncheckedCommits.length,
  };
}
