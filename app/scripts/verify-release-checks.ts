import { spawnSync } from 'node:child_process';
import { appendFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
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

const judgeReleaseChecks = (sha: string, workflows: readonly string[], runs: readonly WorkflowRun[], attempts: readonly WorkflowRun[] = []) => {
  const result = spawnSync('jq', ['-c', '-f', join(import.meta.dirname, 'verify-release-ci.jq')], {
    input: JSON.stringify({ sha, workflows, runs, attempts }), encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`Cannot verify commit ${sha}: release CI filter failed`);
  return z.object({
    accepted: z.array(workflowRunSchema), failures: z.array(z.string()),
    required_attempts: z.array(z.object({ workflow: z.string(), run_id: z.number().int().positive(), run_attempt: z.number().int().positive() })),
  }).parse(JSON.parse(result.stdout));
};

export const verifyReleaseChecks = (sha: string, workflows: readonly string[], runs: readonly WorkflowRun[], attempts: readonly WorkflowRun[] = []): string[] =>
  judgeReleaseChecks(sha, workflows, runs, attempts).failures;

export const verifyRelease = async (env: Env, request: Fetch = fetch): Promise<string> => {
  const sha = shaSchema.parse(env['GITHUB_SHA']);
  const repository = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).parse(env['GITHUB_REPOSITORY']);
  const token = z.string().min(1).parse(env['GITHUB_TOKEN']);
  const workflows = workflowsSchema.parse(JSON.parse(z.string().min(1).parse(env['REQUIRED_CI_WORKFLOWS'])));
  const get = async (path: string): Promise<unknown> => {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      let response: Response;
      try {
        response = await request(`https://api.github.com/repos/${repository}/${path}`, {
          method: 'GET',
          headers: {
            accept: 'application/vnd.github+json',
            authorization: `Bearer ${token}`,
            'x-github-api-version': '2022-11-28',
          },
          signal: AbortSignal.timeout(15_000),
        });
        if (response.ok) return await response.json();
      } catch (cause) {
        if (cause instanceof SyntaxError) throw new Error(`Cannot verify commit ${sha}: GitHub GET ${path} returned malformed JSON`);
        if (attempt === 3) throw new Error(`Cannot verify commit ${sha}: GitHub GET ${path} failed after 3 network attempts`);
        await new Promise<void>((resolve) => setTimeout(resolve, 250 * attempt));
        continue;
      }
      if (response.status >= 500 && response.status <= 599 && attempt < 3) {
        await new Promise<void>((resolve) => setTimeout(resolve, 250 * attempt));
        continue;
      }
      if (!response.ok) throw new Error(`Cannot verify commit ${sha}: GitHub GET ${path} returned HTTP ${String(response.status)}`);
    }
    throw new Error(`Cannot verify commit ${sha}: GitHub GET ${path} exhausted its attempts`);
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
  const required = judgeReleaseChecks(sha, workflows, runs).required_attempts;
  const attempts = await Promise.all(required.map(async (prior) => {
    try {
      return workflowRunSchema.parse(await get(`actions/runs/${String(prior.run_id)}/attempts/${String(prior.run_attempt)}`));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`Cannot verify CI (${prior.workflow}) for commit ${sha}: earlier attempt ${String(prior.run_attempt)} could not be read; a rerun to green is not release evidence. ${message}`);
    }
  }));
  const { accepted: acceptedRuns, failures } = judgeReleaseChecks(sha, workflows, runs, attempts);
  if (failures.length > 0) throw new Error(failures.join('\n'));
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
