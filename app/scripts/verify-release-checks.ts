import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { expectedRequiredChecks, loadManifest } from './dispatch-ci.js';
import { deriveMainPushChecks } from './rulesets-required-checks.js';

const shaSchema = z.string().regex(/^[0-9a-f]{40}$/);
const requiredCheckSchema = z.object({
  context: z.string().min(1),
  integration_id: z.number().int().nullable(),
});
const rulesSchema = z.array(z.object({
  type: z.string(),
  parameters: z.unknown().optional(),
}));
const checkSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  head_sha: shaSchema,
  status: z.string(),
  conclusion: z.string().nullable(),
  app: z.object({ id: z.number().int() }),
});
const workflowRunSchema = z.object({
  id: z.number().int().positive(),
  path: z.string(),
  event: z.string(),
  head_branch: z.string().nullable(),
  head_sha: shaSchema,
  run_attempt: z.number().int().positive(),
  status: z.string(),
  conclusion: z.string().nullable(),
});
const jobSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  head_sha: shaSchema,
  run_id: z.number().int().positive(),
  run_attempt: z.number().int().positive(),
  status: z.string(),
  conclusion: z.string().nullable(),
});

type RequiredCheck = z.output<typeof requiredCheckSchema>;
type CheckRun = z.output<typeof checkSchema>;
type WorkflowRun = z.output<typeof workflowRunSchema>;
type WorkflowJob = z.output<typeof jobSchema>;
type Env = Readonly<Record<string, string | undefined>>;
type Fetch = typeof fetch;

interface ReleaseRequirements {
  workflow: string;
  ciChecks: string[];
  branchChecks: RequiredCheck[];
}

interface ReleaseEvidence {
  checks: CheckRun[];
  runs: WorkflowRun[];
  jobs: WorkflowJob[];
}

export const deriveReleaseRequirements = (repoRoot: string, rulesPayload: unknown): ReleaseRequirements => {
  const rules = rulesSchema.parse(rulesPayload);
  const branchChecks = rules.filter((rule) => rule.type === 'required_status_checks')
    .flatMap((rule) => {
      return z.object({ required_status_checks: z.array(requiredCheckSchema) }).parse(rule.parameters).required_status_checks;
    });
  const manifest = loadManifest(join(repoRoot, 'app/ci/dispatch-ci.manifest.json'));
  for (const context of expectedRequiredChecks(manifest).main) {
    if (!branchChecks.some((check) => check.context === context)) {
      throw new Error(`main rules are missing expected required check ${context}`);
    }
  }
  const workflow = `.github/workflows/${manifest.workflow}`;
  const ciChecks = deriveMainPushChecks({
    file: manifest.workflow,
    text: readFileSync(join(repoRoot, workflow), 'utf8'),
  }, manifest);
  if (ciChecks.length === 0) throw new Error(`${workflow} has no required main push checks`);
  return { workflow, ciChecks, branchChecks };
};

const latestById = <T extends { id: number }>(runs: readonly T[]): T | undefined =>
  runs.reduce<T | undefined>((latest, run) => latest === undefined || run.id > latest.id ? run : latest, undefined);

const latestCiRun = (sha: string, workflow: string, runs: readonly WorkflowRun[]): WorkflowRun | undefined =>
  latestById(runs.filter((run) => run.head_sha === sha && run.path === workflow
    && run.event === 'push' && run.head_branch === 'main'));

const failure = (
  sha: string,
  name: string,
  result: { status: string; conclusion: string | null } | undefined,
): string[] => {
  if (result === undefined) return [`${name} is missing for commit ${sha}`];
  if (result.status !== 'completed' || result.conclusion !== 'success') {
    return [`${name} is ${result.status}/${result.conclusion ?? 'no conclusion'} for commit ${sha}`];
  }
  return [];
};

export const verifyReleaseChecks = (
  sha: string,
  requirements: ReleaseRequirements,
  evidence: ReleaseEvidence,
): string[] => {
  shaSchema.parse(sha);
  const failures = requirements.branchChecks.flatMap((required) => failure(sha, required.context,
    latestById(evidence.checks.filter((check) => check.head_sha === sha && check.name === required.context
      && (required.integration_id === null || check.app.id === required.integration_id)))));
  const ciRun = latestCiRun(sha, requirements.workflow, evidence.runs);
  failures.push(...failure(sha, `${requirements.workflow} (main push)`, ciRun));
  for (const name of requirements.ciChecks) {
    const jobs = evidence.jobs.filter((job) => ciRun !== undefined && job.name === name && job.head_sha === sha
      && job.run_id === ciRun.id && job.run_attempt <= ciRun.run_attempt);
    const latestJob = jobs.sort((left, right) => right.run_attempt - left.run_attempt || right.id - left.id)[0];
    failures.push(...failure(sha, `${requirements.workflow}: ${name}`, latestJob));
  }
  return failures;
};

export const verifyRelease = async (env: Env, request: Fetch = fetch): Promise<string> => {
  const sha = shaSchema.parse(env['GITHUB_SHA']);
  const repository = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).parse(env['GITHUB_REPOSITORY']);
  const token = z.string().min(1).parse(env['GITHUB_TOKEN']);
  const get = async (path: string): Promise<unknown> => {
    const response = await request(`https://api.github.com/repos/${repository}/${path}`, {
      method: 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Cannot verify commit ${sha}: GitHub GET ${path} returned HTTP ${String(response.status)}`);
    return await response.json();
  };
  const pages = async <T>(path: string, parsePage: (payload: unknown) => T[]): Promise<T[]> => {
    const all: T[] = [];
    for (let page = 1; ; page += 1) {
      const entries = parsePage(await get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${String(page)}`));
      all.push(...entries);
      if (entries.length < 100) return all;
    }
  };
  const requirements = deriveReleaseRequirements(join(import.meta.dirname, '..', '..'), await get('rules/branches/main'));
  const [checks, runs] = await Promise.all([
    pages(`commits/${sha}/check-runs?filter=all`, (payload) =>
      z.object({ check_runs: z.array(checkSchema) }).parse(payload).check_runs),
    pages(`actions/workflows/${requirements.workflow.split('/').at(-1) ?? ''}/runs?head_sha=${sha}&event=push`, (payload) =>
      z.object({ workflow_runs: z.array(workflowRunSchema) }).parse(payload).workflow_runs),
  ]);
  const ciRun = latestCiRun(sha, requirements.workflow, runs);
  const jobs = ciRun === undefined ? [] : await pages(`actions/runs/${String(ciRun.id)}/jobs?filter=latest`,
    (payload) => z.object({ jobs: z.array(jobSchema) }).parse(payload).jobs);
  const failures = verifyReleaseChecks(sha, requirements, { checks, runs, jobs });
  if (failures.length > 0) throw new Error(failures.join('\n'));
  process.stdout.write(`Release checks are green for commit ${sha}\n`);
  return sha;
};

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  verifyRelease(process.env).then((sha) => {
    const output = process.env['GITHUB_OUTPUT'];
    if (output !== undefined && output !== '') appendFileSync(output, `verified_sha=${sha}\n`);
  }, (cause: unknown) => {
    const message = cause instanceof Error ? cause.message : String(cause);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
