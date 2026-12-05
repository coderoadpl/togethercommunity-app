import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { z } from 'zod';

const marker = '<!-- promotion-guard -->';
const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const repositoryRoot = dirname(appRoot);

export type GuardReason = {
  check: string;
  message: string;
};

export type PromotionSourceInputs = {
  headRef: string;
  headSha: string;
  stagingTip: string;
};

export type RequiredWorkflow = 'ci.yml' | 'staging-smoke.yml';

export type WorkflowRun = {
  workflow: RequiredWorkflow;
  event: string;
  status: string;
  conclusion: string | null;
  url: string;
  created_at: string;
};

export type WaitPolicy = {
  pollMs: number;
  boundMs: number;
  graceMs: number;
};

export type UnfinishedWorkflow = {
  workflow: RequiredWorkflow;
  state: 'running' | 'missing';
};

export type WaitOutcome = {
  runs: WorkflowRun[];
  waitedMs: number;
  unfinished: UnfinishedWorkflow[];
  readError?: string;
};

export type WaitDeps = {
  read: () => WorkflowRun[];
  now: () => number;
  sleep: (milliseconds: number) => Promise<void>;
  log: (line: string) => void;
};

export type WorkflowEvidence = {
  workflow: RequiredWorkflow;
  passed: boolean;
  url: string | null;
  conclusion: string | null;
};

export type IncludedPullRequest = {
  number: number;
  title: string | null;
  url: string | null;
};

export type AreaCount = {
  area: string;
  count: number;
};

export type RenderInput = {
  passed: boolean;
  reasons: GuardReason[];
  includedPullRequests: IncludedPullRequest[];
  migrations: string[];
  areas: AreaCount[];
  workflows: WorkflowEvidence[];
  wait?: WaitOutcome | null;
};

type RuntimeEnv = {
  GITHUB_TOKEN: string;
  PR_NUMBER: string;
  HEAD_SHA: string;
  HEAD_REF: string;
  REPO: string;
  STAGING_FREEZE: string | undefined;
};

const runtimeEnvSchema = z.object({
  GITHUB_TOKEN: z.string().min(1),
  PR_NUMBER: z.string().regex(/^[1-9][0-9]*$/),
  HEAD_SHA: z.string().min(7),
  HEAD_REF: z.string().min(1),
  REPO: z.string().regex(/^[^/\s]+\/[^/\s]+$/),
  STAGING_FREEZE: z.string().optional(),
});

const workflowRunResponseSchema = z.object({
  total_count: z.number().int().nonnegative(),
  workflow_runs: z.array(z.object({
    event: z.string(),
    conclusion: z.string().nullable(),
    status: z.string().nullable(),
    html_url: z.string().url(),
    created_at: z.string().datetime(),
  })),
});

const pullRequestSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string().url(),
});

const issueCommentsSchema = z.array(z.object({
  id: z.number(),
  body: z.string().nullable(),
}));
const paginatedIssueCommentsSchema = z.array(issueCommentsSchema);

const requiredWorkflows: RequiredWorkflow[] = ['ci.yml', 'staging-smoke.yml'];

export const defaultWaitPolicy: WaitPolicy = {
  pollMs: 30_000,
  boundMs: 40 * 60_000,
  graceMs: 3 * 60_000,
};

const trackedAreas = [
  'app/core',
  'app/adapters',
  'app/apps/server',
  'app/apps/web',
  'app/apps/cli',
  'app/drizzle',
  '.github',
  'docs',
] as const;

export function evaluatePromotionSource(inputs: PromotionSourceInputs): GuardReason[] {
  if (inputs.headRef !== 'staging') {
    return [{
      check: 'promotion source',
      message: 'promotions are pull requests from the staging branch itself',
    }];
  }

  if (inputs.headSha !== inputs.stagingTip) {
    return [{
      check: 'staging tip',
      message: 'staging moved on; wait for the freeze and re-run',
    }];
  }

  return [];
}

export function evaluateStagingFreeze(value: string | undefined): GuardReason[] {
  return value === 'true'
    ? []
    : [{
      check: 'staging freeze',
      message: 'freeze staging first (STAGING_FREEZE=true) so auto-merge cannot move the tip during the promotion',
    }];
}

function latestStagingPushRuns(runs: WorkflowRun[], workflow: RequiredWorkflow): WorkflowRun[] {
  let latest: WorkflowRun[] = [];
  let latestCreatedAt = -Infinity;
  for (const run of runs) {
    if (run.workflow !== workflow || run.event !== 'push') continue;
    const createdAt = Date.parse(run.created_at);
    if (createdAt > latestCreatedAt) {
      latest = [run];
      latestCreatedAt = createdAt;
    } else if (createdAt === latestCreatedAt) {
      latest.push(run);
    }
  }
  return latest;
}

export function evaluateWorkflowRuns(runs: WorkflowRun[]): WorkflowEvidence[] {
  return requiredWorkflows.map((workflow) => {
    const latest = latestStagingPushRuns(runs, workflow);
    const firstNonPassing = latest.find((run) => run.status === 'completed' && run.conclusion !== 'success')
      ?? latest.find((run) => run.status !== 'completed');
    const reported = firstNonPassing ?? latest[0];

    return {
      workflow,
      passed: latest.length > 0 && firstNonPassing === undefined,
      url: reported?.url ?? null,
      conclusion: reported?.status === 'completed' ? reported.conclusion : null,
    };
  });
}

export function unfinishedWorkflows(runs: WorkflowRun[]): UnfinishedWorkflow[] {
  return requiredWorkflows.flatMap((workflow): UnfinishedWorkflow[] => {
    const latest = latestStagingPushRuns(runs, workflow);
    if (latest.length === 0) return [{ workflow, state: 'missing' }];
    return latest.some((run) => run.status !== 'completed') ? [{ workflow, state: 'running' }] : [];
  });
}

export function worthWaitingFor(unfinished: UnfinishedWorkflow[], elapsedMs: number, policy: WaitPolicy): UnfinishedWorkflow[] {
  return unfinished.filter((entry) =>
    elapsedMs < (entry.state === 'running' ? policy.boundMs : policy.graceMs));
}

export async function awaitWorkflowRuns(deps: WaitDeps, policy: WaitPolicy = defaultWaitPolicy): Promise<WaitOutcome> {
  const start = deps.now();
  let runs = deps.read();
  let readError: string | null = null;
  for (;;) {
    const waitedMs = deps.now() - start;
    const unfinished = unfinishedWorkflows(runs);
    const pending = worthWaitingFor(unfinished, waitedMs, policy);
    if (pending.length === 0) return readError === null ? { runs, waitedMs, unfinished } : { runs, waitedMs, unfinished, readError };
    const waiting = `${pending.map(describeUnfinished).join(', ')} (${formatDuration(waitedMs)} so far)`;
    deps.log(readError === null
      ? `promotion-guard: waiting for ${waiting}`
      : `promotion-guard: could not read the staging runs (${readError}); still waiting for ${waiting}`);
    await deps.sleep(policy.pollMs);
    try {
      runs = deps.read();
      readError = null;
    } catch (cause) {
      readError = describeReadError(cause);
    }
  }
}

function describeReadError(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  return lines(text).at(-1) ?? 'unknown error';
}

export function formatDuration(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes === 0) return `${String(rest)} s`;
  return rest === 0 ? `${String(minutes)} min` : `${String(minutes)} min ${String(rest)} s`;
}

export function describeWait(wait: WaitOutcome | null): string | null {
  if (wait === null || wait.waitedMs === 0) return null;
  const waited = formatDuration(wait.waitedMs);
  if (wait.unfinished.length === 0) return `Waited ${waited} for the staging runs of the head SHA to finish.`;
  return `Stopped waiting after ${waited}: ${wait.unfinished.map(describeUnfinished).join(', ')}.`;
}

export function workflowReasons(evidence: WorkflowEvidence[], wait: WaitOutcome | null = null): GuardReason[] {
  const readReasons = wait?.readError === undefined
    ? []
    : [{
      check: 'staging runs',
      message: `Could not read the staging runs after waiting ${formatDuration(wait.waitedMs)}: ${wait.readError}.`,
    }];
  return [
    ...readReasons,
    ...evidence
      .filter((run) => !run.passed)
      .map((run) => ({
        check: run.workflow,
        message: `No successful result from the latest staging push run for ${run.workflow} at the PR head SHA${waitSuffix(run.workflow, wait)}`,
      })),
  ];
}

export function parseMergedPullNumbers(logText: string): number[] {
  const numbers: number[] = [];
  const seen = new Set<number>();

  for (const match of logText.matchAll(/#([1-9][0-9]*)\b/g)) {
    const raw = match[1];
    if (raw === undefined) continue;
    const number = Number(raw);
    if (seen.has(number)) continue;
    seen.add(number);
    numbers.push(number);
  }

  return numbers;
}

export function collectIncludedPullRequests(
  numbers: number[],
  lookup: (number: number) => IncludedPullRequest | null,
): IncludedPullRequest[] {
  return numbers.map((number) => {
    try {
      return lookup(number) ?? bareIncludedPullRequest(number);
    } catch {
      return bareIncludedPullRequest(number);
    }
  });
}

export function countChangedAreas(files: string[]): AreaCount[] {
  return trackedAreas.map((area) => ({
    area,
    count: files.filter((file) => fileBelongsToArea(file, area)).length,
  }));
}

export function renderPromotionComment(input: RenderInput): string {
  const verdict = input.passed
    ? 'PASS'
    : `FAIL: ${input.reasons.map((reason) => reason.message).join(' ')}`;

  return [
    marker,
    `**Verdict:** ${verdict}`,
    '',
    '**Included PRs**',
    renderPullRequests(input.includedPullRequests),
    '',
    '**Migrations Added**',
    renderList(input.migrations),
    '',
    '**Changed Areas**',
    '| Area | Files |',
    '| --- | ---: |',
    ...input.areas.map((area) => `| \`${area.area}\` | ${area.count} |`),
    '',
    '**Staging Runs**',
    ...input.workflows.map(renderWorkflowRun),
    ...waitLine(input.wait ?? null),
  ].join('\n');
}

async function main(): Promise<void> {
  const env = parseRuntimeEnv(process.env);
  const freezeReasons = evaluateStagingFreeze(env.STAGING_FREEZE);
  const readSource = (): GuardReason[] => {
    fetchBranchRefs();
    return evaluatePromotionSource({
      headRef: env.HEAD_REF,
      headSha: env.HEAD_SHA,
      stagingTip: git(['rev-parse', 'origin/staging']).trim(),
    });
  };

  let ancestryReasons = readSource();
  let wait: WaitOutcome | null = null;
  let runs: WorkflowRun[];
  if (ancestryReasons.length === 0 && freezeReasons.length === 0) {
    wait = await awaitWorkflowRuns({
      read: () => readWorkflowRuns(env),
      now: Date.now,
      sleep: async (milliseconds) => { await delay(milliseconds); },
      log: (line) => { console.log(line); },
    });
    runs = wait.runs;
    if (wait.waitedMs > 0) ancestryReasons = readSource();
  } else {
    runs = readWorkflowRuns(env);
  }
  const workflowEvidence = evaluateWorkflowRuns(runs);
  const runReasons = workflowReasons(workflowEvidence, wait);
  const reasons = [...ancestryReasons, ...freezeReasons, ...runReasons];
  const includedPullRequests = readIncludedPullRequests(env);
  const migrations = lines(git([
    'diff',
    '--name-only',
    '--diff-filter=A',
    `origin/main...${env.HEAD_SHA}`,
    '--',
    'app/drizzle',
  ]));
  const areas = countChangedAreas(lines(git([
    'diff',
    '--name-only',
    `origin/main...${env.HEAD_SHA}`,
  ])));
  const comment = renderPromotionComment({
    passed: reasons.length === 0,
    reasons,
    includedPullRequests,
    migrations,
    areas,
    workflows: workflowEvidence,
    wait,
  });

  upsertComment(env, comment);

  if (reasons.length > 0) {
    console.error(`promotion-guard failed: ${reasons.map((reason) => reason.message).join(' ')}`);
    process.exitCode = 1;
    return;
  }

  console.log('promotion-guard passed');
}

function describeUnfinished(entry: UnfinishedWorkflow): string {
  return entry.state === 'running' ? `${entry.workflow} still running` : `no ${entry.workflow} run created`;
}

function waitSuffix(workflow: RequiredWorkflow, wait: WaitOutcome | null): string {
  if (wait === null || wait.waitedMs === 0) return '.';
  const unfinished = wait.unfinished.find((entry) => entry.workflow === workflow);
  const state = unfinished === undefined
    ? ''
    : unfinished.state === 'running' ? '; its run is still in progress' : '; no run was created';
  return ` after waiting ${formatDuration(wait.waitedMs)}${state}.`;
}

function waitLine(wait: WaitOutcome | null): string[] {
  const text = describeWait(wait);
  return text === null ? [] : ['', text];
}

function fileBelongsToArea(file: string, area: string): boolean {
  if (area === 'docs') return file.startsWith('docs/') || file.startsWith('app/docs/');
  return file === area || file.startsWith(`${area}/`);
}

function renderPullRequests(pulls: IncludedPullRequest[]): string {
  if (pulls.length === 0) return '- None';
  return pulls.map((pull) => {
    if (pull.title === null || pull.url === null) return `- #${pull.number}`;
    return `- [#${pull.number}: ${pull.title}](${pull.url})`;
  }).join('\n');
}

function renderList(items: string[]): string {
  if (items.length === 0) return '- None';
  return items.map((item) => `- \`${item}\``).join('\n');
}

function renderWorkflowRun(run: WorkflowEvidence): string {
  if (run.url === null) return `- \`${run.workflow}\`: missing successful staging run`;
  if (run.passed) return `- \`${run.workflow}\`: [successful staging run](${run.url})`;
  return `- \`${run.workflow}\`: missing successful staging run ([latest ${run.conclusion ?? 'unfinished'} run](${run.url}))`;
}

function parseRuntimeEnv(env: NodeJS.ProcessEnv): RuntimeEnv {
  const parsed = runtimeEnvSchema.parse({
    GITHUB_TOKEN: env['GITHUB_TOKEN'],
    PR_NUMBER: env['PR_NUMBER'] ?? env['PROMOTION_GUARD_PR_NUMBER'],
    HEAD_SHA: env['HEAD_SHA'] ?? env['PROMOTION_GUARD_HEAD_SHA'],
    HEAD_REF: env['HEAD_REF'] ?? env['PROMOTION_GUARD_HEAD_REF'],
    REPO: env['REPO'] ?? env['PROMOTION_GUARD_REPO'] ?? env['GITHUB_REPOSITORY'],
    STAGING_FREEZE: env['STAGING_FREEZE'],
  });

  return {
    GITHUB_TOKEN: parsed.GITHUB_TOKEN,
    PR_NUMBER: parsed.PR_NUMBER,
    HEAD_SHA: parsed.HEAD_SHA,
    HEAD_REF: parsed.HEAD_REF,
    REPO: parsed.REPO,
    STAGING_FREEZE: parsed.STAGING_FREEZE,
  };
}

function fetchBranchRefs(): void {
  git([
    'fetch',
    '--no-tags',
    'origin',
    '+refs/heads/main:refs/remotes/origin/main',
    '+refs/heads/staging:refs/remotes/origin/staging',
  ]);
}

export function workflowRunQueryArgs(repo: string, workflow: RequiredWorkflow, headSha: string): string[] {
  return [
    'api',
    '--method',
    'GET',
    `/repos/${repo}/actions/workflows/${workflow}/runs`,
    '--field',
    'branch=staging',
    '--field',
    `head_sha=${headSha}`,
    '--field',
    'event=push',
    '--field',
    'per_page=100',
  ];
}

export function toWorkflowRuns(workflow: RequiredWorkflow, response: unknown): WorkflowRun[] {
  const { total_count: totalCount, workflow_runs: runs } = workflowRunResponseSchema.parse(response);
  if (totalCount > runs.length) {
    throw new Error(`${workflow}: the list of push runs is incomplete (${String(runs.length)} returned of ${String(totalCount)} reported), so the promotion cannot be judged`);
  }

  return runs.map((run) => ({
    workflow,
    event: run.event,
    status: run.status ?? 'unknown',
    conclusion: run.conclusion,
    url: run.html_url,
    created_at: run.created_at,
  }));
}

function readWorkflowRuns(env: RuntimeEnv): WorkflowRun[] {
  return requiredWorkflows.flatMap((workflow) =>
    toWorkflowRuns(workflow, ghJson(env, workflowRunQueryArgs(env.REPO, workflow, env.HEAD_SHA))));
}

function readIncludedPullRequests(env: RuntimeEnv): IncludedPullRequest[] {
  const logText = git(['log', '--merges', '--reverse', '--format=%B', `origin/main..${env.HEAD_SHA}`]);
  const numbers = parseMergedPullNumbers(logText);

  return collectIncludedPullRequests(numbers, (number) => {
    const response = ghJson(env, [
      'pr',
      'view',
      String(number),
      '--repo',
      env.REPO,
      '--json',
      'number,title,url',
    ]);

    return pullRequestSchema.parse(response);
  });
}

function upsertComment(env: RuntimeEnv, body: string): void {
  const commentsResponse = ghJson(env, [
    'api',
    '--paginate',
    '--slurp',
    '--method',
    'GET',
    `/repos/${env.REPO}/issues/${env.PR_NUMBER}/comments`,
    '--field',
    'per_page=100',
  ]);
  const comments = paginatedIssueCommentsSchema.parse(commentsResponse).flat();
  const existing = comments.find((comment) => comment.body?.includes(marker) ?? false);

  if (existing === undefined) {
    gh(env, [
      'api',
      '--method',
      'POST',
      `/repos/${env.REPO}/issues/${env.PR_NUMBER}/comments`,
      '--raw-field',
      `body=${body}`,
    ]);
    return;
  }

  gh(env, [
    'api',
    '--method',
    'PATCH',
    `/repos/${env.REPO}/issues/comments/${existing.id}`,
    '--raw-field',
    `body=${body}`,
  ]);
}

function ghJson(env: RuntimeEnv, args: string[]): unknown {
  return JSON.parse(gh(env, args));
}

function gh(env: RuntimeEnv, args: string[]): string {
  return execFileSync('gh', args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      GH_TOKEN: env.GITHUB_TOKEN,
      GITHUB_TOKEN: env.GITHUB_TOKEN,
    },
  });
}

function git(args: string[]): string {
  return execFileSync('git', args, { cwd: repositoryRoot, encoding: 'utf8' });
}

function lines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
}

function bareIncludedPullRequest(number: number): IncludedPullRequest {
  return {
    number,
    title: null,
    url: null,
  };
}

const mainModuleUrl = process.argv[1] === undefined ? null : pathToFileURL(process.argv[1]).href;
if (mainModuleUrl === import.meta.url) {
  await main();
}
