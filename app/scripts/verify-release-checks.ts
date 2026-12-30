import { appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

const shaSchema = z.string().regex(/^[0-9a-f]{40}$/);
const workflowsSchema = z.array(z.string().regex(/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/)).min(1)
  .refine((workflows) => new Set(workflows).size === workflows.length, 'Required CI workflows must be unique');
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

type WorkflowRun = z.output<typeof workflowRunSchema>;
type Env = Readonly<Record<string, string | undefined>>;
type Fetch = typeof fetch;

const latestCiRun = (sha: string, workflow: string, runs: readonly WorkflowRun[]): WorkflowRun | undefined =>
  runs.filter((run) => run.head_sha === sha && run.path === workflow
    && run.event === 'push' && run.head_branch === 'main')
    .sort((left, right) => right.id - left.id || right.run_attempt - left.run_attempt)[0];

export const verifyReleaseChecks = (sha: string, workflows: readonly string[], runs: readonly WorkflowRun[]): string[] => {
  shaSchema.parse(sha);
  return workflows.flatMap((workflow) => {
    const run = latestCiRun(sha, workflow, runs);
    if (run === undefined) return [`${workflow} (main push) is missing for commit ${sha}`];
    if (run.conclusion === 'cancelled') {
      return [`CI (${workflow}) for commit ${sha} was cancelled. Newer pushes to main cancel CI for earlier commits through the ci-refs/heads/main concurrency group. CI must be run again for this commit and complete successfully before it can be released.`];
    }
    if (run.status !== 'completed' || run.conclusion !== 'success') {
      return [`${workflow} (main push) is ${run.status}/${run.conclusion ?? 'no conclusion'} for commit ${sha}`];
    }
    return [];
  });
};

export const verifyRelease = async (env: Env, request: Fetch = fetch): Promise<string> => {
  const sha = shaSchema.parse(env['GITHUB_SHA']);
  const repository = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).parse(env['GITHUB_REPOSITORY']);
  const token = z.string().min(1).parse(env['GITHUB_TOKEN']);
  const workflows = workflowsSchema.parse(JSON.parse(z.string().min(1).parse(env['REQUIRED_CI_WORKFLOWS'])));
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
  const pages = async (path: string): Promise<WorkflowRun[]> => {
    const all: WorkflowRun[] = [];
    for (let page = 1; ; page += 1) {
      const entries = z.object({ workflow_runs: z.array(workflowRunSchema) })
        .parse(await get(`${path}&per_page=100&page=${String(page)}`)).workflow_runs;
      all.push(...entries);
      if (entries.length < 100) return all;
    }
  };
  const runs = (await Promise.all(workflows.map((workflow) => pages(
    `actions/workflows/${workflow.slice(workflow.lastIndexOf('/') + 1)}/runs?head_sha=${sha}&event=push`,
  )))).flat();
  const failures = verifyReleaseChecks(sha, workflows, runs);
  if (failures.length > 0) throw new Error(failures.join('\n'));
  const acceptedRuns = workflows.flatMap((workflow) => {
    const run = latestCiRun(sha, workflow, runs);
    return run === undefined ? [] : [run];
  });
  const runUrl = (run: WorkflowRun): string => `https://github.com/${repository}/actions/runs/${String(run.id)}`;
  const summary = env['GITHUB_STEP_SUMMARY'];
  if (summary !== undefined && summary !== '') {
    appendFileSync(summary, [
      '### Verified release CI', '', `- Commit: \`${sha}\``,
      ...acceptedRuns.flatMap((run) => [
        `- Workflow: \`${run.path}\` (push to main)`,
        `- Accepted CI run: [${String(run.id)}](${runUrl(run)})`,
        `- Attempt: ${String(run.run_attempt)}`,
      ]), '',
    ].join('\n'));
  }
  for (const run of acceptedRuns) {
    process.stdout.write(`Accepted CI run ${String(run.id)} (${runUrl(run)}) for commit ${sha}\n`);
  }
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
