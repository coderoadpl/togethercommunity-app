import { appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const WATCHDOG_CHECK = 'main-delivery';
export const WATCHDOG_UNREACHABLE = 'unreachable';

type PartName = 'ci run' | 'deployment';
type PartState = 'pass' | 'fail' | 'not measured';
export const WATCHDOG_OUTCOMES = ['failing', 'green', 'pending'] as const;
export type Outcome = (typeof WATCHDOG_OUTCOMES)[number];
type Env = Readonly<Record<string, string | undefined>>;

export interface HeadCommit {
  sha: string;
  committedAt: string;
}

export interface WorkflowRun {
  path: string;
  event: string;
  headBranch: string | null;
  status: string;
  conclusion: string | null;
}

export type ServedCommit = { ok: true; sha: string } | { ok: false; error: string };

export interface WatchdogSettings {
  branch: string;
  ciWorkflowPath: string;
  productionEnvironment: string;
  ciGraceMinutes: number;
  deploymentGraceMinutes: number;
}

export const DEFAULT_SETTINGS: WatchdogSettings = {
  branch: 'main',
  ciWorkflowPath: '.github/workflows/ci.yml',
  productionEnvironment: 'Production',
  ciGraceMinutes: 10,
  deploymentGraceMinutes: 30,
};

export interface WatchdogInput {
  head: HeadCommit;
  now: Date;
  runs: readonly WorkflowRun[];
  productionDeployments: number;
  served: ServedCommit;
  acknowledgedSha: string;
  settings: WatchdogSettings;
}

export interface PartResult {
  name: PartName;
  state: PartState;
  reason: string;
}

export interface WatchdogVerdict {
  outcome: Outcome;
  head: string | null;
  parts: PartResult[];
  checks: string[];
  failing: string[];
  reason: string;
  headline: string;
}

const short = (sha: string): string => sha.slice(0, 7);

const minutesSince = (head: HeadCommit, now: Date): number =>
  (now.getTime() - Date.parse(head.committedAt)) / 60_000;

const age = (minutes: number): string => `${String(Math.floor(minutes))} min after the commit`;

const insideGrace = (name: PartName, minutes: number, grace: number): PartResult => ({
  name,
  state: 'not measured',
  reason: `not measured yet, ${age(Math.max(minutes, 0))}, inside the ${String(grace)}-minute grace`,
});

const judgeCiRun = (input: WatchdogInput, minutes: number): PartResult => {
  const { settings, head } = input;
  if (!(minutes >= settings.ciGraceMinutes)) return insideGrace('ci run', minutes, settings.ciGraceMinutes);
  const pushRun = input.runs.find((run) =>
    run.path.split('@')[0] === settings.ciWorkflowPath && run.event === 'push' && run.headBranch === settings.branch);
  if (pushRun !== undefined) {
    const result = pushRun.conclusion === null ? pushRun.status : `${pushRun.status}, ${pushRun.conclusion}`;
    return { name: 'ci run', state: 'pass', reason: `the ci push run for ${short(head.sha)} exists (${result})` };
  }
  if (input.acknowledgedSha === head.sha) {
    return { name: 'ci run', state: 'pass', reason: `no ci push run for ${short(head.sha)}, acknowledged by the owner` };
  }
  return { name: 'ci run', state: 'fail', reason: `no ci push run for ${short(head.sha)} on ${settings.branch} ${age(minutes)}` };
};

const deploymentRecords = (count: number): string =>
  count === 0 ? 'no production deployment record' : `${String(count)} production deployment record${count === 1 ? '' : 's'}`;

const judgeDeployment = (input: WatchdogInput, minutes: number): PartResult => {
  const { settings, head, served } = input;
  if (!(minutes >= settings.deploymentGraceMinutes)) {
    return insideGrace('deployment', minutes, settings.deploymentGraceMinutes);
  }
  const records = deploymentRecords(input.productionDeployments);
  if (!served.ok) {
    return { name: 'deployment', state: 'not measured', reason: `health unreadable (${served.error}); ${records}` };
  }
  if (served.sha === head.sha) {
    return { name: 'deployment', state: 'pass', reason: `production serves ${short(head.sha)}; ${records}` };
  }
  return {
    name: 'deployment',
    state: 'fail',
    reason: `production serves ${short(served.sha)}, not ${short(head.sha)}, ${age(minutes)}; ${records}`,
  };
};

const outcomeOf = (parts: readonly PartResult[]): Outcome => {
  if (parts.some((part) => part.state === 'fail')) return 'failing';
  return parts.every((part) => part.state === 'pass') ? 'green' : 'pending';
};

const summarize = (
  name: string,
  checks: string[],
  outcome: Outcome,
  head: string | null,
  parts: PartResult[],
  reason: string,
): WatchdogVerdict => {
  const subject = head === null ? '' : ` ${short(head)}`;
  return {
    outcome,
    head,
    parts,
    checks,
    failing: outcome === 'failing' ? [name] : [],
    reason,
    headline: `main-watchdog: ${name} ${outcome.toUpperCase()}${subject} — ${reason}`,
  };
};

export const decideWatchdog = (input: WatchdogInput): WatchdogVerdict => {
  const minutes = minutesSince(input.head, input.now);
  const parts = [judgeCiRun(input, minutes), judgeDeployment(input, minutes)];
  const reason = parts.map((part) => `${part.name}: ${part.reason}`).join('; ');
  return summarize(WATCHDOG_CHECK, [WATCHDOG_CHECK], outcomeOf(parts), input.head.sha, parts, reason);
};

export const unreachableVerdict = (problem: string, head: string | null = null): WatchdogVerdict =>
  summarize(WATCHDOG_UNREACHABLE, [], 'failing', head, [], `cannot measure: ${problem}`);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

class ResponseShapeError extends Error {}

const stringField = (record: Record<string, unknown>, field: string): string => {
  const value = record[field];
  if (typeof value !== 'string' || value === '') throw new ResponseShapeError(`the response has no ${field}`);
  return value;
};

const optionalString = (value: unknown): string | null => typeof value === 'string' ? value : null;

export const parseHeadCommit = (payload: unknown): HeadCommit => {
  if (!isRecord(payload)) throw new ResponseShapeError('the commit response is not an object');
  const commit = payload['commit'];
  const committer = isRecord(commit) ? commit['committer'] : undefined;
  if (!isRecord(committer)) throw new ResponseShapeError('the commit response has no committer');
  const committedAt = stringField(committer, 'date');
  if (Number.isNaN(Date.parse(committedAt))) throw new ResponseShapeError('the commit response has no readable date');
  return { sha: stringField(payload, 'sha'), committedAt };
};

export const parseWorkflowRuns = (payload: unknown): WorkflowRun[] => {
  const runs = isRecord(payload) ? payload['workflow_runs'] : undefined;
  if (!Array.isArray(runs)) throw new ResponseShapeError('the runs response has no workflow_runs list');
  return runs.filter(isRecord).map((run) => ({
    path: optionalString(run['path']) ?? '',
    event: optionalString(run['event']) ?? '',
    headBranch: optionalString(run['head_branch']),
    status: optionalString(run['status']) ?? 'unknown',
    conclusion: optionalString(run['conclusion']),
  }));
};

export const parseServedCommit = (payload: unknown): ServedCommit => {
  const data = isRecord(payload) ? payload['data'] : undefined;
  const sha = isRecord(data) ? data['sha'] : undefined;
  return typeof sha === 'string' && sha !== ''
    ? { ok: true, sha }
    : { ok: false, error: 'the health answer carries no sha' };
};

type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export interface ReadOptions {
  fetch: Fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => Date;
  clock?: () => number;
  deadlineMs?: number;
  settings?: WatchdogSettings;
}

export const READ_DEADLINE_MS = 120_000;
export const RETRY_DELAY_MS = 5_000;
export const MAX_RETRY_WAIT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 15_000;

class HttpError extends Error {
  readonly status: number;
  readonly retryAfter: string | null;

  constructor(status: number, retryAfter: string | null) {
    super(`HTTP ${String(status)}`);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

class DeadlineError extends Error {
  constructor(deadlineMs: number) {
    super(`the ${String(Math.round(deadlineMs / 1000))}-second read deadline passed`);
  }
}

const describeError = (cause: unknown): string => {
  if (cause instanceof HttpError || cause instanceof DeadlineError || cause instanceof ResponseShapeError) return cause.message;
  if (!(cause instanceof Error)) return String(cause);
  const inner: unknown = cause.cause;
  const code = isRecord(inner) && typeof inner['code'] === 'string' ? inner['code'] : null;
  return code === null ? cause.name : `${cause.name} ${code}`;
};

const retryAfterMs = (header: string | null): number | null => {
  if (header === null) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(date - Date.now(), 0);
};

const retryWait = (cause: unknown): number | null => {
  if (!(cause instanceof HttpError)) return RETRY_DELAY_MS;
  const requested = retryAfterMs(cause.retryAfter);
  const retryable = cause.status >= 500 || cause.status === 429 || (cause.status === 403 && requested !== null);
  if (!retryable) return null;
  return Math.min(requested ?? RETRY_DELAY_MS, MAX_RETRY_WAIT_MS);
};

const defaultSleep = async (milliseconds: number): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
};

type Reader = (url: string, headers: Record<string, string>) => Promise<unknown>;

const createReader = (options: ReadOptions): Reader => {
  const clock = options.clock ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const deadlineMs = options.deadlineMs ?? READ_DEADLINE_MS;
  const deadlineAt = clock() + deadlineMs;
  const remaining = (): number => {
    const left = deadlineAt - clock();
    if (left <= 0) throw new DeadlineError(deadlineMs);
    return left;
  };
  const attempt = async (url: string, headers: Record<string, string>): Promise<unknown> => {
    const signal = AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, remaining()));
    try {
      const response = await options.fetch(url, { headers, signal });
      if (!response.ok) throw new HttpError(response.status, response.headers.get('retry-after'));
      return await response.json();
    } catch (cause) {
      remaining();
      throw cause;
    }
  };
  return async (url, headers) => {
    try {
      return await attempt(url, headers);
    } catch (cause) {
      const wait = retryWait(cause);
      if (cause instanceof DeadlineError || wait === null) throw cause;
      if (wait >= remaining()) throw new DeadlineError(deadlineMs);
      await sleep(wait);
      return attempt(url, headers);
    }
  };
};

export const readAndDecide = async (env: Env, options: ReadOptions): Promise<WatchdogVerdict> => {
  const settings = options.settings ?? DEFAULT_SETTINGS;
  const repository = env['GITHUB_REPOSITORY'] ?? '';
  const host = env['PROD_HEALTH_HOST'] ?? '';
  if (repository === '' || host === '') throw new Error('GITHUB_REPOSITORY and PROD_HEALTH_HOST must be set');
  const api = `${env['GITHUB_API_URL'] ?? 'https://api.github.com'}/repos/${repository}`;
  const token = env['GITHUB_TOKEN'] ?? '';
  const githubHeaders: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': 'main-watchdog',
    'x-github-api-version': '2022-11-28',
    ...token === '' ? {} : { authorization: `Bearer ${token}` },
  };
  const read = createReader(options);
  const github = (path: string): Promise<unknown> => read(`${api}${path}`, githubHeaders);

  let head: HeadCommit | null = null;
  let runs: WorkflowRun[];
  let productionDeployments: number;
  try {
    head = parseHeadCommit(await github(`/commits/${settings.branch}`));
    const workflowFile = settings.ciWorkflowPath.split('/').at(-1) ?? '';
    const branch = encodeURIComponent(settings.branch);
    runs = parseWorkflowRuns(
      await github(`/actions/workflows/${workflowFile}/runs?head_sha=${head.sha}&event=push&branch=${branch}&per_page=100`),
    );
    const records = await github(
      `/deployments?sha=${head.sha}&environment=${encodeURIComponent(settings.productionEnvironment)}&per_page=100`,
    );
    if (!Array.isArray(records)) throw new ResponseShapeError('the deployments response is not a list');
    productionDeployments = records.length;
  } catch (cause) {
    const problem = cause instanceof DeadlineError ? cause.message : `GitHub API read failed: ${describeError(cause)}`;
    return unreachableVerdict(problem, head?.sha ?? null);
  }

  let served: ServedCommit;
  try {
    served = parseServedCommit(await read(`https://${host}/api/health`, { accept: 'application/json' }));
  } catch (cause) {
    if (cause instanceof DeadlineError) return unreachableVerdict(cause.message, head.sha);
    served = { ok: false, error: describeError(cause) };
  }

  return decideWatchdog({
    head,
    now: (options.now ?? (() => new Date()))(),
    runs,
    productionDeployments,
    served,
    acknowledgedSha: env['MAIN_WATCHDOG_ACKNOWLEDGED_SHA'] ?? '',
    settings,
  });
};

const oneLine = (value: string): string => value.replaceAll('\r', ' ').replaceAll('\n', ' ');

export const watchdogOutputs = (verdict: WatchdogVerdict): string => [
  `outcome=${verdict.outcome}`,
  `head=${verdict.head ?? ''}`,
  `checks=${verdict.checks.join(',')}`,
  `failing=${verdict.failing.join(',')}`,
  `reason=${oneLine(verdict.reason)}`,
  '',
].join('\n');

const tableCell = (value: string): string => oneLine(value).replaceAll('|', '\\|');

export const watchdogSummary = (verdict: WatchdogVerdict): string => [
  `### ${tableCell(verdict.headline)}`,
  '',
  ...verdict.parts.length === 0
    ? []
    : [
      `| ${WATCHDOG_CHECK} part | state | reason |`,
      '| --- | --- | --- |',
      ...verdict.parts.map((part) => `| ${part.name} | ${part.state} | ${tableCell(part.reason)} |`),
      '',
    ],
].join('\n');

const appendIfSet = (path: string | undefined, text: string): void => {
  if (path !== undefined && path !== '') appendFileSync(path, text);
};

const main = async (env: Env): Promise<void> => {
  const verdict = await readAndDecide(env, { fetch });
  process.stdout.write(`${oneLine(verdict.headline)}\n`);
  appendIfSet(env['GITHUB_OUTPUT'], watchdogOutputs(verdict));
  appendIfSet(env['GITHUB_STEP_SUMMARY'], watchdogSummary(verdict));
};

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  main(process.env).catch((cause: unknown) => {
    process.stdout.write(`main-watchdog: ${cause instanceof Error ? cause.message : String(cause)}\n`);
    process.exitCode = 1;
  });
}
