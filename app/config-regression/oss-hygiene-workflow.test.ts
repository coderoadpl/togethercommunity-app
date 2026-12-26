import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

import { renderOssHygieneWorkflow } from '../scripts/generate-oss-hygiene-workflow.js';
import { aiDisposition, allPartsPassed, classifyVerdict, executionVerdict, findingCategories, INPUT_BYTE_CAP, partitionChange, safeVerdictReport } from '../scripts/oss-hygiene-review.js';
import type { Change } from '../scripts/oss-hygiene.js';

const root = join(import.meta.dirname, '..', '..');
const source = readFileSync(join(root, '.github', 'workflows', 'oss-hygiene.yml'), 'utf8');
const step = z.object({
  id: z.string().optional(), name: z.string().optional(), uses: z.string().optional(),
  run: z.string().optional(), if: z.string().optional(),
  with: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
  env: z.record(z.string()).optional(), 'continue-on-error': z.boolean().optional(),
});
const workflowSchema = z.object({
  on: z.record(z.unknown()), permissions: z.record(z.string()),
  concurrency: z.object({ group: z.string(), 'cancel-in-progress': z.string() }),
  jobs: z.record(z.object({
    name: z.string(), permissions: z.record(z.string()), 'timeout-minutes': z.number(), steps: z.array(step),
    if: z.string().optional(), needs: z.union([z.string(), z.array(z.string())]).optional(),
    outputs: z.record(z.string()).optional(),
    strategy: z.object({ 'max-parallel': z.number(), 'fail-fast': z.boolean(), matrix: z.string() }).optional(),
  })),
});
const workflow = workflowSchema.parse(parse(source));
const pass = JSON.stringify({ verdict: 'pass', findings: [] });
const block = JSON.stringify({ verdict: 'block', findings: [{ path: 'example.txt', line: 1, kind: 'deployment', reason: 'Contains an operator endpoint.' }] });
const event = (same = true, changes: Record<string, unknown> = {}, action = 'opened') => ({
  action, changes, pull_request: { head: { repo: { full_name: same ? 'example/product' : 'example/fork' } }, base: { repo: { full_name: 'example/product' } } },
});
const tsxLoader = import.meta.resolve('tsx');
const runShell = (script: string, env: Record<string, string>) => {
  const directory = mkdtempSync(join(tmpdir(), 'hygiene-runtime-'));
  try {
    writeFileSync(join(directory, 'bun'), '#!/bin/sh\nexec "$OSS_HYGIENE_TEST_NODE" --import "$OSS_HYGIENE_TEST_TSX" "$@"\n', { mode: 0o755 });
    return spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
      cwd: root,
      env: { ...process.env, ...env, PATH: `${directory}:${process.env.PATH ?? ''}`, OSS_HYGIENE_TEST_NODE: process.execPath, OSS_HYGIENE_TEST_TSX: tsxLoader },
      encoding: 'utf8',
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const classifyRuntime = (raw: string, manifest: unknown, outcome: string, withSummary: boolean) =>
  classifyWithManifestFile(raw, JSON.stringify(manifest), outcome, withSummary);

const classifyWithManifestFile = (raw: string, manifestFile: string | Buffer | undefined, outcome: string, withSummary: boolean) => {
  const directory = mkdtempSync(join(tmpdir(), 'hygiene-output-'));
  try {
    const execution = join(directory, 'execution.json');
    const summary = join(directory, 'summary');
    const output = join(directory, 'output');
    writeFileSync(summary, '');
    if (manifestFile !== undefined) writeFileSync(join(directory, 'oss-hygiene-manifest.json'), manifestFile);
    writeFileSync(execution, raw === '' ? '' : JSON.stringify([{ type: 'result', subtype: 'success', structured_output: JSON.parse(raw) }]));
    const result = spawnSync(process.execPath, ['--import', tsxLoader, join(root, 'app/scripts/oss-hygiene-review.ts'), 'classify'], {
      encoding: 'utf8', env: { ...process.env, EXECUTION_FILE: execution, TRY_OUTCOME: outcome, RUNNER_TEMP: directory, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: withSummary ? summary : '' },
    });
    return { result, summary: readFileSync(summary, 'utf8'), output: readFileSync(output, 'utf8') };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const changeFixture = (patches: Change['patches']): Change => ({
  lines: [], patches, transient: [], messages: 'Generic contribution\n', pullRequest: 'Generic title\nGeneric body\n', skipped: [], paths: patches.map((patch) => patch.path),
});

describe('independent OSS hygiene workflow', () => {
  it('matches its generator and separates required PR names from informational push names', () => {
    expect(source).toBe(renderOssHygieneWorkflow());
    expect(workflow.on).toEqual({ push: { branches: ['**'] }, pull_request_target: { types: ['opened', 'synchronize', 'reopened', 'ready_for_review', 'edited'] } });
    for (const suffix of ['deterministic', 'ai']) {
      expect(workflow.jobs[`oss-hygiene-${suffix}`]?.name).toBe(`\${{ github.event_name == 'pull_request_target' && 'oss-hygiene-${suffix}' || 'oss-hygiene-push-${suffix}' }}`);
    }
    expect(workflow.concurrency.group).toContain('github.event.pull_request.number || github.run_id');
    expect(workflow.concurrency['cancel-in-progress']).toBe("\${{ github.event_name == 'pull_request_target' }}");
  });

  it('enforces base-only executables, inert SHA fetches and least privilege', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    for (const job of Object.values(workflow.jobs)) {
      expect(job.permissions).toEqual({ contents: 'read' });
      for (const entry of job.steps.filter((entry) => entry.uses !== undefined)) expect(entry.uses).toMatch(/@[0-9a-f]{40}$/);
      const checkout = job.steps.find((entry) => entry.uses?.startsWith('actions/checkout@'));
      if (!checkout) continue;
      expect(checkout.with).toEqual({ ref: '${{ steps.target.outputs.base }}', 'fetch-depth': 0, 'persist-credentials': false, submodules: false, lfs: false });
      const range = job.steps.find((entry) => entry.id === 'range')?.run;
      expect(range).toContain('git merge-base "$BASE_SHA" "$HEAD_SHA"');
      expect(range).toContain('[ "$NEW_BRANCH" = true ]');
      expect(range).toContain('fetch --no-tags --no-recurse-submodules origin "$HEAD_SHA"');
      for (const entry of job.steps) {
        expect(entry.run ?? '').not.toMatch(/(?:checkout|switch|reset|restore)\s+.*(?:HEAD_SHA|head\.sha|head\.ref)/i);
        expect(entry.run ?? '').not.toMatch(/(?:source|import|require|eval|exec|install).*HEAD_SHA|git\s+show.*\|\s*(?:bash|sh|bun|node)/i);
        expect(entry.run ?? '').not.toMatch(/pnpm install|npm install|bun install/);
      }
    }
    expect(source).not.toContain('refs/pull/');
    expect(source).not.toContain('pull_request.head.ref');
    const parts = workflow.jobs['oss-hygiene-parts'];
    expect(parts?.steps.find((entry) => entry.id === 'target')?.env?.PIN_BASE).toBe('${{ needs.oss-hygiene-plan.outputs.trusted-base }}');
    expect(parts?.steps.find((entry) => entry.id === 'target')?.env?.PIN_HEAD).toBe('${{ needs.oss-hygiene-plan.outputs.head }}');
  });

  it('proves runtime execution with exact version, two canaries and positive scan completion', () => {
    expect(source).not.toContain('--ignore-scripts');
    for (const job of Object.values(workflow.jobs).filter((job) => job.steps.some((entry) => entry.id === 'target'))) {
      const setup = job.steps.find((entry) => entry.uses?.startsWith('oven-sh/setup-bun@'));
      expect(setup?.uses).toBe('oven-sh/setup-bun@735343b667d3e6f658f44d0eca948eb6282f2b76');
      expect(setup?.with?.['bun-version']).toBe('1.3.6');
      expect(job.steps.some((entry) => entry.run === 'test "$(bun --version)" = 1.3.6')).toBe(true);
      const canary = job.steps.find((entry) => entry.name?.includes('canaries'))?.run ?? '';
      expect(canary).toContain('test "$bad" = 1');
      expect(canary).toContain('test "$good" = 0');
      const output = mkdtempSync(join(tmpdir(), 'hygiene-canary-'));
      try {
        const result = runShell(canary, { GITHUB_OUTPUT: join(output, 'output') });
        expect(result.status, result.stderr).toBe(0);
      } finally {
        rmSync(output, { recursive: true, force: true });
      }
    }
    const deterministic = workflow.jobs['oss-hygiene-deterministic'];
    expect(deterministic?.steps.find((entry) => entry.id === 'scan')?.run).toBe([
      `jq '{title: (.pull_request.title // ""), body: (.pull_request.body // "")}' "$GITHUB_EVENT_PATH" > "$RUNNER_TEMP/oss-hygiene-pr.json"`,
      'bun app/scripts/oss-hygiene.ts --diff "$SCAN_BASE" "$HEAD_SHA" --pr-file "$RUNNER_TEMP/oss-hygiene-pr.json"',
      '',
    ].join('\n'));
    expect(deterministic?.steps.at(-1)?.env?.COMPLETED).toBe('${{ steps.scan.outputs.completed }}');
    const completion = deterministic?.steps.at(-1)?.run ?? '';
    expect(runShell(completion, { COMPLETED: '', FINDINGS: '0', LINES: '1' }).status).not.toBe(0);
    expect(runShell(completion, { COMPLETED: 'true', FINDINGS: '0', LINES: '1' }).status).toBe(0);
  });

  it('keeps forks secret-free and red without a model call and suppresses redundant calls', () => {
    const scan = workflow.jobs['oss-hygiene-deterministic']?.steps.find((entry) => entry.id === 'scan');
    expect(scan?.env?.OSS_HYGIENE_PRIVATE_TERMS).toContain('github.event.pull_request.head.repo.full_name == github.event.pull_request.base.repo.full_name');
    expect(aiDisposition(event(false), 'pull_request_target', 'example/product')).toBe('fork');
    expect(aiDisposition(event(true, {}, 'edited'), 'pull_request_target', 'example/product')).toBe('evaluate');
    for (const field of ['base', 'title', 'body']) expect(aiDisposition(event(true, { [field]: {} }, 'edited'), 'pull_request_target', 'example/product')).toBe('evaluate');
    expect(aiDisposition({}, 'push', 'coderoadpl/togethercommunity-app', true)).toBe('open-pr');
    expect(aiDisposition({}, 'push', 'coderoadpl/togethercommunity-app', false)).toBe('evaluate');
    expect(aiDisposition({}, 'push', 'example/fork')).toBe('outside-repository');
    expect(workflow.jobs['oss-hygiene-parts']?.if).toBe("needs.oss-hygiene-plan.outputs.mode == 'evaluate'");
    const coverage = workflow.jobs['oss-hygiene-plan']?.steps.find((entry) => entry.id === 'coverage');
    expect(coverage?.run).toContain('.head.sha == $sha and .head.repo.full_name == $repo');
    expect(coverage?.run).toContain('.state == "open"');
  });

  it('gives the plan the read-only workflow token and passes its evidence to every part', () => {
    const generated = workflowSchema.parse(parse(renderOssHygieneWorkflow()));
    const plan = generated.jobs['oss-hygiene-plan'];
    const prepare = generated.jobs['oss-hygiene-parts']?.steps.find((entry) => entry.id === 'prepare');
    expect(plan?.permissions).toEqual({ contents: 'read' });
    expect(plan?.['timeout-minutes']).toBe(20);
    expect(plan?.steps.find((entry) => entry.id === 'plan')?.env?.GH_TOKEN).toBe('${{ github.token }}');
    expect(plan?.outputs?.evidence).toBe('${{ steps.plan.outputs.evidence }}');
    expect(prepare?.env?.EVIDENCE).toBe('${{ needs.oss-hygiene-plan.outputs.evidence }}');
    expect(prepare?.env?.GH_TOKEN).toBeUndefined();
  });

  it('partitions through a bounded matrix and gates on every successful positive part verdict', () => {
    const parts = workflow.jobs['oss-hygiene-parts'];
    expect(parts?.strategy).toEqual({ 'fail-fast': false, 'max-parallel': 2, matrix: '${{ fromJSON(needs.oss-hygiene-plan.outputs.matrix) }}' });
    expect(parts?.steps.find((entry) => entry.id === 'part-gate')?.run).toBe('bun app/scripts/oss-hygiene-review.ts gate');
    expect(parts?.steps.at(-1)?.run).toBe('test "$PREPARED" = true && test "$VERDICT" = pass');
    const gate = workflow.jobs['oss-hygiene-ai']?.steps[0]?.run ?? '';
    const env = { PLAN_RESULT: 'success', PLANNED: 'true', MODE: 'evaluate', COUNT: '5', PARTS_RESULT: 'success', EVENT_NAME: 'pull_request_target' };
    expect(runShell(gate, env).status).toBe(0);
    for (const state of ['failure', 'cancelled', 'skipped', '']) {
      expect(runShell(gate, { ...env, PARTS_RESULT: state }).status).not.toBe(0);
      expect(runShell(gate, { ...env, PLAN_RESULT: state }).status).not.toBe(0);
      expect(runShell(gate, { ...env, MODE: 'metadata-only', PARTS_RESULT: 'skipped', PLAN_RESULT: state }).status).not.toBe(0);
    }
    expect(runShell(gate, { ...env, PLANNED: '' }).status).not.toBe(0);
    expect(runShell(gate, { ...env, COUNT: '' }).status).not.toBe(0);
    const fork = runShell(gate, { ...env, MODE: 'fork', PARTS_RESULT: 'skipped' });
    expect(fork.status).toBe(1);
    expect(fork.stdout.trim()).toBe('OSS hygiene AI: a maintainer must import this change onto a branch of this repository.');
    expect(workflow.jobs['oss-hygiene-ai']?.steps[0]?.env?.EVENT_NAME).toBe('${{ github.event_name }}');
    for (const mode of ['metadata-only', 'open-pr', 'outside-repository']) {
      expect(runShell(gate, { ...env, MODE: mode, PARTS_RESULT: 'skipped' }).status).not.toBe(0);
    }
    for (const mode of ['open-pr', 'outside-repository']) {
      expect(runShell(gate, { ...env, MODE: mode, PARTS_RESULT: 'skipped', EVENT_NAME: 'push' }).status).toBe(0);
    }
  });

  it('requires evaluated replacement parts after synchronize is cancelled by an edited base', () => {
    const gate = workflow.jobs['oss-hygiene-ai']?.steps[0]?.run ?? '';
    const sequence = [event(true, {}, 'synchronize'), event(true, { base: {} }, 'edited')];
    const env = { PLAN_RESULT: 'success', PLANNED: 'true', COUNT: '2', EVENT_NAME: 'pull_request_target' };
    for (const delivery of sequence) {
      const mode = aiDisposition(delivery, 'pull_request_target', 'example/product');
      expect(mode).toBe('evaluate');
      for (const state of ['cancelled', 'skipped', 'failure', '']) {
        expect(runShell(gate, { ...env, MODE: mode, PARTS_RESULT: state }).status).not.toBe(0);
      }
      expect(runShell(gate, { ...env, MODE: mode, PARTS_RESULT: 'success' }).status).toBe(0);
    }
  });

  it('uses the seven-slot ladder in each part without publishing model text', () => {
    const ai = workflow.jobs['oss-hygiene-parts'];
    for (let slot = 1; slot <= 7; slot += 1) {
      const attempt = ai?.steps.find((entry) => entry.id === `try${String(slot)}`);
      expect(attempt?.with?.claude_code_oauth_token).toBe(`\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN_${String(slot)} }}`);
      expect(attempt?.with?.claude_args).toContain('--model claude-sonnet-5-5');
      expect(attempt?.with?.claude_args).toContain('--effort high');
      expect(attempt?.with?.claude_args).toContain('--tools "Read,Grep,Glob"');
      expect(attempt?.with?.claude_args).toContain('--strict-mcp-config');
      expect(attempt?.with?.claude_args).toContain('--setting-sources ""');
      expect(attempt?.with?.show_full_output).toBe(false);
      expect(attempt?.env?.AI_REVIEW_INPUT_ROOT).toBe('${{ runner.temp }}/oss-hygiene-input');
      expect(attempt?.env?.GH_TOKEN).toBeUndefined();
      const classifier = ai?.steps.find((entry) => entry.id === `classify${String(slot)}`);
      expect(classifier?.env?.EXECUTION_FILE).toBe(`\${{ steps.try${String(slot)}.outputs.execution_file }}`);
      expect(classifier?.env?.RAW).toBeUndefined();
      expect(classifier?.run).toBe('bun app/scripts/oss-hygiene-review.ts classify');
      for (let prior = 1; prior < slot; prior += 1) {
        expect(attempt?.if).toContain(`steps.classify${String(prior)}.outputs.outcome != 'pass'`);
        expect(attempt?.if).toContain(`steps.classify${String(prior)}.outputs.outcome != 'block'`);
      }
    }
    expect(source).not.toContain('outputs.structured_output');
    expect(ai?.steps.find((entry) => entry.name === 'Revalidate pull request metadata')?.run).toContain('$now.title == $event.title');
  });
});

describe('OSS hygiene policy configuration', () => {
  it('ships explicit binary and registry lists, empty path rules and justified exceptions', () => {
    const policy = z.object({
      binaryExtensions: z.array(z.string().startsWith('.')).nonempty(),
      registryHosts: z.array(z.string().min(1)).nonempty(),
      pathRules: z.array(z.unknown()),
      allowlist: z.array(z.object({ reason: z.string().trim().min(1) })),
    }).parse(JSON.parse(readFileSync(join(root, '.github/oss-hygiene/policy.json'), 'utf8')));
    expect(policy.pathRules).toEqual([]);
    expect(policy.allowlist.length).toBeGreaterThan(0);
  });
});

describe('OSS hygiene review prompt', () => {
  const prompt = readFileSync(join(root, '.github/oss-hygiene/PROMPT.txt'), 'utf8').replace(/\s+/g, ' ');
  const listedCategories = /Set kind to exactly one of: ([^.]+)\./.exec(prompt)?.[1]?.split(', ') ?? [];

  it('names every reserved example name', () => {
    const rule = /Examples must use reserved example names \(([^)]*)\)/.exec(prompt)?.[1] ?? '';
    for (const name of ['example.com', 'example.org', 'example.net', '.test', '.example', 'localhost']) {
      expect(rule.split(/,? or |, |\s/)).toContain(name);
    }
  });

  it('lists exactly the categories the job log can print', () => {
    expect(listedCategories).not.toEqual([]);
    expect(listedCategories).toEqual(findingCategories);
  });

  it('prints every listed category under its own name and any other as unlisted', () => {
    const kinds = [...listedCategories, 'synthetic-unknown-category'];
    const raw = JSON.stringify({ verdict: 'block', findings: kinds.map((kind) => ({ path: 'example.txt', line: 1, kind, reason: 'generic' })) });
    const { result } = classifyRuntime(raw, ['example.txt'], 'success', false);
    expect(result.status, result.stderr).toBe(0);
    const printed = [...result.stdout.matchAll(/^OSS hygiene AI blocked finding: ([^:]*):/gm)].map((match) => match[1]);
    expect(listedCategories).not.toEqual([]);
    expect(printed).toEqual([...listedCategories, 'unlisted-category']);
  });
});

describe('OSS hygiene fail-closed verdicts and readable inputs', () => {
  it.each(['', ' ', '{}', '[]', 'not json', '{"verdict":"pass"}', '{"verdict":"pass","findings":[{}]}', '{"verdict":"block","findings":[]}', '{"verdict":"pass","findings":[],"extra":true}'])('rejects invalid output %s', (raw) => {
    expect(classifyVerdict(raw, 'success')).toBe('infra');
  });
  it('requires an explicit terminal execution result and successful action', () => {
    expect(classifyVerdict(pass, 'success')).toBe('pass');
    for (const outcome of ['failure', 'skipped', '']) expect(classifyVerdict(pass, outcome)).toBe('infra');
    expect(classifyVerdict(block, 'failure')).toBe('block');
    expect(classifyVerdict(block, 'success')).toBe('block');
    expect(classifyVerdict(block.replace('"line":1', '"line":0'), 'success')).toBe('infra');
    expect(executionVerdict(JSON.stringify({ type: 'result', structured_output: JSON.parse(pass) }))).toBe(pass);
    expect(executionVerdict(JSON.stringify({ type: 'assistant', structured_output: JSON.parse(pass) }))).toBe('');
    expect(executionVerdict('')).toBe('');
    expect(allPartsPassed(['pass', 'pass'], 2)).toBe(true);
    expect(allPartsPassed(['pass', ''], 2)).toBe(false);
    expect(allPartsPassed(['pass'], 2)).toBe(false);
    expect(allPartsPassed([], 0)).toBe(false);
  });

  it('partitions a promotion-sized aggregate and blocks a last-part-only violation', () => {
    const change = changeFixture(Array.from({ length: 10 }, (_, index) => ({ path: `docs/part-${String(index)}.txt`, content: `diff --git a b\n@@ -0,0 +1,1000 @@\n${'+generic content\n'.repeat(4063)}` })));
    const last = change.patches.at(-1);
    if (last === undefined) throw new Error('Missing fixture patch');
    last.content += '+synthetic-private-marker\n';
    const parts = partitionChange(change);
    expect(parts.length).toBeGreaterThan(4);
    expect(parts.length).toBeLessThanOrEqual(8);
    for (const [index, part] of parts.entries()) {
      expect(part.files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0)).toBeLessThanOrEqual(INPUT_BYTE_CAP);
      expect(part.files[0]?.content).toContain(`Part ${String(index + 1)} of ${String(parts.length)}`);
      expect(part.files[0]?.content).toContain('bytes');
      expect(part.files.some((file) => file.name === 'transient-additions.patch')).toBe(true);
    }
    expect(parts[0]?.files.some((file) => file.name === 'commit-messages.txt')).toBe(true);
    expect(parts[1]?.files.some((file) => file.name === 'commit-messages.txt')).toBe(false);
    const outcomes = parts.map((part) => part.files.some((file) => file.content.includes('+synthetic-private-marker')) ? 'block' : 'pass');
    expect(outcomes.at(-1)).toBe('block');
    expect(allPartsPassed(outcomes, parts.length)).toBe(false);
    expect(allPartsPassed(outcomes.slice(0, -1), parts.length)).toBe(false);
    expect(partitionChange(change)).toEqual(parts);
  });

  it('fits many small patches into the read budget without losing any path or content', () => {
    const change = changeFixture(Array.from({ length: 120 }, (_, index) => ({
      path: `docs/item-${String(index)}.txt`, content: `+${String(index)} ${'é'.repeat(375)}\n`,
    })));
    const parts = partitionChange(change);
    expect(parts).toHaveLength(1);
    const part = parts[0];
    if (part === undefined) throw new Error('Missing review part');
    expect(part.files.length).toBeLessThan(30);
    expect(part.paths).toEqual(change.paths);
    const patches = part.files.filter((file) => file.name.startsWith('patches/'));
    for (const file of patches) {
      expect(Buffer.byteLength(file.content)).toBeLessThanOrEqual(12_000);
      expect(part.files[0]?.content).toContain(`${file.name}\t${String(Buffer.byteLength(file.content))} bytes`);
    }
    expect(patches.map((file) => file.content).join('')).toBe(
      change.patches.map((patch) => `Path: ${JSON.stringify(patch.path)}\n${patch.content}`).join(''),
    );
  });

  it('charges real per-part indexes for 650 kB across 200 paths and keeps change path validation', () => {
    const change = changeFixture(Array.from({ length: 200 }, (_, index) => ({
      path: `docs/ordinary-contribution-file-${String(index).padStart(3, '0')}.txt`,
      content: `diff --git a b\n@@ -0,0 +1,190 @@\n${'+generic content\n'.repeat(190)}`,
    })));
    expect(change.patches.reduce((sum, patch) => sum + Buffer.byteLength(patch.content), 0)).toBeGreaterThanOrEqual(650_000);
    const parts = partitionChange(change);
    expect(parts.length).toBeLessThanOrEqual(8);
    expect(parts.flatMap((part) => part.files).filter((file) => file.name === 'change-paths.txt')).toHaveLength(1);
    expect(parts[0]?.files.find((file) => file.name === 'change-paths.txt')?.content).toBe(change.paths.map((path) => JSON.stringify(path)).join('\n') + '\n');
    for (const part of parts) {
      expect(part.files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0)).toBeLessThanOrEqual(INPUT_BYTE_CAP);
      const index = part.files[0]?.content ?? '';
      for (const path of change.paths) expect(index.includes(JSON.stringify(path))).toBe(part.paths.includes(path));
      expect(part.paths.length).toBeLessThan(change.paths.length);
    }
    const valid = change.paths.at(-1) ?? '';
    const verdict = JSON.stringify({ findings: [{ path: valid, kind: 'credential' }, { path: 'unrelated.txt', kind: 'credential' }] });
    expect(safeVerdictReport(verdict, change.paths)).toBe(`credential: ${valid}\ncredential: &lt;unverified-path&gt;`);
  });

  it('splits oversized per-path hunks and fails closed above eight parts', () => {
    const patch = { path: 'large.txt', content: `diff --git a b\n@@ -0,0 +1,40000 @@\n${'+ééé\n'.repeat(40_000)}` };
    const parts = partitionChange(changeFixture([patch]));
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.files.map((file) => file.content).join('\n')).toContain('large.txt');
    const huge = changeFixture([{ path: 'huge.txt', content: '+generic\n'.repeat(150_000) }]);
    expect(() => partitionChange(huge)).toThrow('exceeds eight parts');
  });

  it.each([true, false])('prints only sanitized block findings with step summary enabled: %s', (withSummary) => {
    const marker = 'SYNTHETIC-NOT-PUBLIC-MARKER';
    const raw = JSON.stringify({ verdict: 'block', findings: [
      { path: 'example.txt', line: 12, kind: 'credential', reason: marker },
      { path: 'outside.txt', line: 23, kind: 'unknown-category', reason: marker },
    ] });
    const { result, summary, output } = classifyRuntime(raw, ['example.txt'], 'success', withSummary);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('OSS hygiene AI outcome: block\nOSS hygiene AI blocked finding: credential: "example.txt":12\nOSS hygiene AI blocked finding: unlisted-category: <unverified-path>:23\n');
    expect(result.stderr).toBe('');
    expect(summary).toBe(withSummary ? 'OSS hygiene AI blocked operator-specific content.\n<pre>credential: example.txt\nunlisted-category: &lt;unverified-path&gt;</pre>\n' : '');
    expect(output).toMatch(/^outcome<<(HYGIENE_[0-9a-f]{32})\nblock\n\1\n$/);
  });

  it('never logs model text or an implausible line number of a blocked finding', () => {
    const marker = 'SYNTHETIC-NOT-PUBLIC-MARKER';
    const raw = JSON.stringify({ verdict: 'block', findings: [
      { path: 'example.txt', line: 999_999, kind: marker, reason: marker },
      { path: marker, line: 1_000_000, kind: 'deployment', reason: marker },
    ] });
    const { result, summary } = classifyRuntime(raw, ['example.txt'], 'success', true);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe([
      'OSS hygiene AI outcome: block',
      'OSS hygiene AI blocked finding: unlisted-category: "example.txt":999999',
      'OSS hygiene AI blocked finding: deployment: <unverified-path>:<unverified-line>',
    ].join('\n') + '\n');
    expect(result.stdout + result.stderr + summary).not.toContain(marker);
  });

  it('keeps the step summary text for ordinary names, metadata sources and markup characters', () => {
    const manifest = ['docs/guide.md', 'src/a&b <c>.ts'];
    const raw = JSON.stringify({ verdict: 'block', findings: [
      { path: 'docs/guide.md', line: 1, kind: 'credential', reason: 'x' },
      { path: 'src/a&b <c>.ts', line: 2, kind: 'deployment', reason: 'x' },
      { path: '<commit-messages>', line: 3, kind: 'personal-data', reason: 'x' },
      { path: '<pull-request>', line: 4, kind: 'deployment', reason: 'x' },
    ] });
    const { result, summary } = classifyRuntime(raw, manifest, 'success', true);
    expect(result.status, result.stderr).toBe(0);
    expect(summary).toBe('OSS hygiene AI blocked operator-specific content.\n<pre>credential: docs/guide.md\ndeployment: src/a&amp;b &lt;c&gt;.ts\npersonal-data: &lt;commit-messages&gt;\ndeployment: &lt;pull-request&gt;</pre>\n');
    expect(result.stdout).toBe([
      'OSS hygiene AI outcome: block',
      'OSS hygiene AI blocked finding: credential: "docs/guide.md":1',
      'OSS hygiene AI blocked finding: deployment: "src/a&b <c>.ts":2',
      'OSS hygiene AI blocked finding: personal-data: <commit-messages>:3',
      'OSS hygiene AI blocked finding: deployment: <pull-request>:4',
    ].join('\n') + '\n');
  });

  it('names both readings when a change file is named like a fixed label and prints a bare label unquoted', () => {
    const raw = JSON.stringify({ verdict: 'block', findings: ['<pull-request>', '<commit-messages>', 'docs/guide.md'].map((path) => ({ path, line: 1, kind: 'deployment', reason: 'x' })) });
    const named = classifyRuntime(raw, ['<pull-request>', '<commit-messages>', 'docs/guide.md'], 'success', true);
    const bare = classifyRuntime(raw, ['docs/guide.md'], 'success', true);
    const commitFile = classifyRuntime(raw, ['<commit-messages>'], 'success', true);
    const lines = (stdout: string) => stdout.split('\n').slice(1, -1).map((line) => line.replace('OSS hygiene AI blocked finding: deployment: ', ''));
    expect(lines(named.result.stdout)).toEqual(['<pull-request> or "<pull-request>":1', '<commit-messages> or "<commit-messages>":1', '"docs/guide.md":1']);
    expect(lines(bare.result.stdout)).toEqual(['<pull-request>:1', '<commit-messages>:1', '"docs/guide.md":1']);
    expect(lines(commitFile.result.stdout)).toEqual(['<pull-request>:1', '<commit-messages> or "<commit-messages>":1', '<unverified-path>:1']);
    expect(named.summary).toBe('OSS hygiene AI blocked operator-specific content.\n<pre>deployment: &lt;pull-request&gt;\ndeployment: &lt;commit-messages&gt;\ndeployment: docs/guide.md</pre>\n');
    expect(bare.summary).toBe(named.summary);
  });

  const encodedPaths: [string, string, string][] = [
    ['a carriage return before an error command', '\r::error title=Forged::x', String.raw`"\u000d::error title=Forged::x"`],
    ['a carriage return before a mask command', '\r::add-mask::x', String.raw`"\u000d::add-mask::x"`],
    ['an ANSI escape sequence', 'ansi\x1b[2Kclear', String.raw`"ansi\u001b[2Kclear"`],
    ['a legacy command marker inside the name', 'docs/name##[error]x.txt', String.raw`"docs/name\u0023\u0023[error]x.txt"`],
    ['a line feed and a tab', 'first\nsecond\tthird', String.raw`"first\u000asecond\u0009third"`],
    ['DEL', 'del\x7fname', String.raw`"del\u007fname"`],
    ['a C1 control sequence introducer', 'csi\x9b2Jname', String.raw`"csi\u009b2Jname"`],
    ['Unicode line and paragraph separators', 'line\u2028para\u2029end', String.raw`"line\u2028para\u2029end"`],
    ['a bidirectional override', 'bidi\u202etxt.exe', String.raw`"bidi\u202etxt.exe"`],
    ['an astral format character', 'tag\u{e0041}name', String.raw`"tag\udb40\udc41name"`],
    ['an unpaired surrogate', 'lone\ud800name', String.raw`"lone\ud800name"`],
    ['a variation selector', 'emoji\u{fe0f}.txt', String.raw`"emoji\ufe0f.txt"`],
    ['a combining grapheme joiner', 'cgj\u034fname', String.raw`"cgj\u034fname"`],
    ['a no-break space', 'nbsp\u00a0name', String.raw`"nbsp\u00a0name"`],
    ['an ideographic space', 'wide\u3000name', String.raw`"wide\u3000name"`],
    ['a replacement character', 'replaced\ufffdname', String.raw`"replaced\ufffdname"`],
    ['a private-use character', 'private\ue000name', String.raw`"private\ue000name"`],
    ['an unassigned code point', 'unassigned\u0378name', String.raw`"unassigned\u0378name"`],
    ['an astral character', 'face\u{1f600}name', String.raw`"face\ud83d\ude00name"`],
    ['non-ASCII letters', 'za\u017c\u00f3\u0142\u0107.md', String.raw`"za\u017c\u00f3\u0142\u0107.md"`],
    ['a number sign', 'issue#1', String.raw`"issue\u00231"`],
    ['a literal escape sequence', 'literal\\u0023name', String.raw`"literal\\u0023name"`],
    ['backslashes', 'back\\\\slash\\', String.raw`"back\\\\slash\\"`],
    ['a double quote', 'quote"name', String.raw`"quote\"name"`],
  ];

  it.each(encodedPaths)('logs a change path with %s as one inert, reversible line', (_, path, log) => {
    const raw = JSON.stringify({ verdict: 'block', findings: [{ path, line: 1, kind: 'credential', reason: 'x' }] });
    const { result, summary } = classifyRuntime(raw, [path], 'success', true);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toBe(`OSS hygiene AI outcome: block\nOSS hygiene AI blocked finding: credential: ${log}:1\n`);
    expect(result.stdout).toMatch(/^[\x20-\x7e\n]*$/);
    expect(result.stdout).not.toContain('##[');
    expect(JSON.parse(log)).toBe(path);
    expect(summary).toBe(Buffer.from(`OSS hygiene AI blocked operator-specific content.\n<pre>${safeVerdictReport(raw, [path])}</pre>\n`).toString('utf8'));
  });

  it('logs every encoded change path on its own distinct line', () => {
    const manifest = encodedPaths.map(([, path]) => path);
    const raw = JSON.stringify({ verdict: 'block', findings: manifest.map((path, index) => ({ path, line: index + 1, kind: 'credential', reason: 'x' })) });
    const { result } = classifyRuntime(raw, manifest, 'success', false);
    expect(result.status, result.stderr).toBe(0);
    const lines = result.stdout.split('\n');
    expect(lines).toEqual(['OSS hygiene AI outcome: block', ...encodedPaths.map(([, , log], index) => `OSS hygiene AI blocked finding: credential: ${log}:${String(index + 1)}`), '']);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it.each([
    ['a missing manifest', undefined],
    ['malformed JSON', '["example.txt"'],
    ['a numeric element', '[1]'],
    ['a mixed array', '["example.txt",1,null]'],
    ['a non-array value', '{"0":"example.txt"}'],
    ['a null value', 'null'],
    ['invalid UTF-8 bytes', Buffer.from([0x5b, 0x22, 0x61, 0xc0, 0x22, 0x5d])],
  ])('fails closed on %s without printing findings', (_, manifestFile) => {
    for (const withSummary of [true, false]) {
      const { result, summary, output } = classifyWithManifestFile(block, manifestFile, 'success', withSummary);
      expect(result.status).not.toBe(0);
      expect(result.stdout).toBe('OSS hygiene AI outcome: block\n');
      expect(result.stderr).toBe('OSS hygiene review preparation or classification failed.\n');
      expect(output).toMatch(/^outcome<<(HYGIENE_[0-9a-f]{32})\nblock\n\1\n$/);
      expect(summary).toBe('');
    }
  });

  it('does not print a report for pass or infrastructure outcomes', () => {
    for (const [raw, outcome, expected] of [[pass, 'success', 'pass'], ['', 'skipped', 'infra'], [pass, 'failure', 'infra']] as const) {
      const { result, summary } = classifyRuntime(raw, null, outcome, true);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe(`OSS hygiene AI outcome: ${expected}\n`);
      expect(result.stderr).toBe('');
      expect(summary).toBe('');
    }
  });
});
