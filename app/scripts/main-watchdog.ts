import { appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const WATCHDOG_CHECKS = ['main-ci-run', 'main-deployment'] as const;
export const UNMEASURED_FAILURE = 'github-api';
const IN_PROGRESS_STATES = ['queued', 'pending', 'in_progress'] as const;

type CheckName = typeof WATCHDOG_CHECKS[number];
type CheckState = 'pass' | 'fail' | 'pending';
type Outcome = 'measured' | 'pending' | 'unmeasured';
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

export interface DeploymentRecord {
  environment: string;
  state: string | null;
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
  deploymentGraceMinutes: 20,
};

export interface WatchdogInput {
  head: HeadCommit;
  now: Date;
  runs: readonly WorkflowRun[];
  deployments: readonly DeploymentRecord[];
  served: ServedCommit;
  settings: WatchdogSettings;
}

export interface CheckResult {
  name: CheckName;
  state: CheckState;
  reason: string;
}

export interface WatchdogVerdict {
  outcome: Outcome;
  head: string | null;
  results: CheckResult[];
  checks: string[];
  failing: string[];
  reason: string;
  headline: string;
}

const short = (sha: string): string => sha.slice(0, 7);

const minutesSince = (head: HeadCommit, now: Date): number =>
  (now.getTime() - Date.parse(head.committedAt)) / 60_000;

const age = (minutes: number): string => `${String(Math.floor(minutes))} min after the commit`;

const pendingResult = (name: CheckName, minutes: number, grace: number): CheckResult => ({
  name,
  state: 'pending',
  reason: `not measured yet: ${age(Math.max(minutes, 0))}, inside the ${String(grace)}-minute grace`,
});

const isInProgress = (state: string | null): boolean =>
  state === null || IN_PROGRESS_STATES.some((candidate) => candidate === state);

const judgeCiRun = (input: WatchdogInput, minutes: number): CheckResult => {
  const { settings, head } = input;
  if (!(minutes >= settings.ciGraceMinutes)) return pendingResult('main-ci-run', minutes, settings.ciGraceMinutes);
  const ciRuns = input.runs.filter((run) => run.path.split('@')[0] === settings.ciWorkflowPath);
  const pushRun = ciRuns.find((run) => run.event === 'push' && run.headBranch === settings.branch);
  if (pushRun !== undefined) {
    const result = pushRun.conclusion === null ? pushRun.status : `${pushRun.status}, ${pushRun.conclusion}`;
    return { name: 'main-ci-run', state: 'pass', reason: `the ci push run for ${short(head.sha)} exists (${result})` };
  }
  const otherEvents = [...new Set(ciRuns.map((run) => run.event))].sort();
  const others = otherEvents.length === 0 ? '' : ` (ci runs of other events only: ${otherEvents.join(', ')})`;
  return {
    name: 'main-ci-run',
    state: 'fail',
    reason: `no ci push run for ${short(head.sha)} on ${settings.branch} ${age(minutes)}${others}`,
  };
};

const judgeDeployment = (input: WatchdogInput, minutes: number): CheckResult => {
  const { settings, head, served } = input;
  if (!(minutes >= settings.deploymentGraceMinutes)) {
    return pendingResult('main-deployment', minutes, settings.deploymentGraceMinutes);
  }
  if (served.ok && served.sha === head.sha) {
    return { name: 'main-deployment', state: 'pass', reason: `production serves ${short(head.sha)}` };
  }
  const production = input.deployments.filter((record) => record.environment === settings.productionEnvironment);
  const servedText = served.ok ? `production serves ${short(served.sha)}` : `health unreadable (${served.error})`;
  const building = production.find((record) => isInProgress(record.state));
  if (building !== undefined) {
    return {
      name: 'main-deployment',
      state: 'pass',
      reason: `${servedText}; the production deployment of ${short(head.sha)} is ${building.state ?? 'created'}`,
    };
  }
  const latest = production[0];
  if (!served.ok && latest?.state === 'success') {
    return {
      name: 'main-deployment',
      state: 'pass',
      reason: `${servedText}; the production deployment of ${short(head.sha)} reports success`,
    };
  }
  const record = latest === undefined ? 'no production deployment' : `production deployment ${latest.state ?? 'created'}`;
  return {
    name: 'main-deployment',
    state: 'fail',
    reason: `${servedText}, not ${short(head.sha)}, ${age(minutes)}; ${record}`,
  };
};

const summarize = (outcome: Outcome, head: string | null, results: CheckResult[], failing: string[], reason: string): WatchdogVerdict => {
  const checks = results.filter((result) => result.state !== 'pending').map((result) => result.name);
  const label = outcome === 'unmeasured' ? 'UNMEASURED' : failing.length > 0 ? 'RED' : outcome === 'pending' ? 'PENDING' : 'GREEN';
  const subject = head === null ? '' : ` ${short(head)}`;
  return { outcome, head, results, checks, failing, reason, headline: `main-watchdog: ${label}${subject} — ${reason}` };
};

export const decideWatchdog = (input: WatchdogInput): WatchdogVerdict => {
  const minutes = minutesSince(input.head, input.now);
  const results = [judgeCiRun(input, minutes), judgeDeployment(input, minutes)];
  const failed = results.filter((result) => result.state === 'fail');
  const measured = results.some((result) => result.state !== 'pending');
  const reason = failed.length > 0
    ? failed.map((result) => `${result.name}: ${result.reason}`).join('; ')
    : results.map((result) => `${result.name}: ${result.reason}`).join('; ');
  return summarize(measured ? 'measured' : 'pending', input.head.sha, results, failed.map((result) => result.name), reason);
};

export const unmeasuredVerdict = (problem: string, head: string | null = null): WatchdogVerdict =>
  summarize('unmeasured', head, [], [UNMEASURED_FAILURE], `cannot measure, GitHub API read failed: ${problem}`);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const stringField = (record: Record<string, unknown>, field: string): string => {
  const value = record[field];
  if (typeof value !== 'string' || value === '') throw new Error(`the response has no ${field}`);
  return value;
};

const optionalString = (value: unknown): string | null => typeof value === 'string' ? value : null;

export const parseHeadCommit = (payload: unknown): HeadCommit => {
  if (!isRecord(payload)) throw new Error('the commit response is not an object');
  const commit = payload['commit'];
  const committer = isRecord(commit) ? commit['committer'] : undefined;
  if (!isRecord(committer)) throw new Error('the commit response has no committer');
  return { sha: stringField(payload, 'sha'), committedAt: stringField(committer, 'date') };
};

export const parseWorkflowRuns = (payload: unknown): WorkflowRun[] => {
  const runs = isRecord(payload) ? payload['workflow_runs'] : undefined;
  if (!Array.isArray(runs)) throw new Error('the runs response has no workflow_runs list');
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
  json(): Promise<unknown>;
}>;

export interface ReadOptions {
  fetch: Fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => Date;
  settings?: WatchdogSettings;
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`HTTP ${String(status)}`);
    this.status = status;
  }
}

const describeError = (cause: unknown): string => {
  if (cause instanceof HttpError) return cause.message;
  if (!(cause instanceof Error)) return String(cause);
  const inner: unknown = cause.cause;
  const code = isRecord(inner) && typeof inner['code'] === 'string' ? inner['code'] : null;
  return code === null ? cause.name : `${cause.name} ${code}`;
};

const defaultSleep = async (milliseconds: number): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
};

const getJson = async (
  url: string,
  headers: Record<string, string>,
  options: ReadOptions,
): Promise<unknown> => {
  const attempt = async (): Promise<unknown> => {
    const response = await options.fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new HttpError(response.status);
    return response.json();
  };
  try {
    return await attempt();
  } catch (cause) {
    if (cause instanceof HttpError && cause.status < 500) throw cause;
    await (options.sleep ?? defaultSleep)(5_000);
    return attempt();
  }
};

const MAX_DEPLOYMENT_STATUS_READS = 5;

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
  const github = (path: string): Promise<unknown> => getJson(`${api}${path}`, githubHeaders, options);

  let head: HeadCommit | null = null;
  let runs: WorkflowRun[];
  let deployments: DeploymentRecord[];
  try {
    head = parseHeadCommit(await github(`/commits/${settings.branch}`));
    const workflowFile = settings.ciWorkflowPath.split('/').at(-1) ?? '';
    runs = parseWorkflowRuns(await github(`/actions/workflows/${workflowFile}/runs?head_sha=${head.sha}&per_page=100`));
    const records = await github(
      `/deployments?sha=${head.sha}&environment=${encodeURIComponent(settings.productionEnvironment)}&per_page=100`,
    );
    if (!Array.isArray(records)) throw new Error('the deployments response is not a list');
    deployments = [];
    for (const record of records.filter(isRecord).slice(0, MAX_DEPLOYMENT_STATUS_READS)) {
      const id = record['id'];
      if (typeof id !== 'number') throw new Error('a deployment in the response has no id');
      const statuses = await github(`/deployments/${String(id)}/statuses?per_page=1`);
      const latest = Array.isArray(statuses) ? statuses[0] : undefined;
      deployments.push({
        environment: optionalString(record['environment']) ?? '',
        state: isRecord(latest) ? optionalString(latest['state']) : null,
      });
    }
  } catch (cause) {
    return unmeasuredVerdict(describeError(cause), head?.sha ?? null);
  }

  let served: ServedCommit;
  try {
    served = parseServedCommit(await getJson(`https://${host}/api/health`, { accept: 'application/json' }, options));
  } catch (cause) {
    served = { ok: false, error: describeError(cause) };
  }

  return decideWatchdog({ head, now: (options.now ?? (() => new Date()))(), runs, deployments, served, settings });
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
  ...verdict.results.length === 0
    ? []
    : [
      '| check | state | reason |',
      '| --- | --- | --- |',
      ...verdict.results.map((result) => `| ${result.name} | ${result.state} | ${tableCell(result.reason)} |`),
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
