import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

import { renderOssHygieneWorkflow } from '../scripts/generate-oss-hygiene-workflow.js';
import { cappedInput, classifyVerdict, INPUT_BYTE_CAP, safeVerdictReport } from '../scripts/oss-hygiene-review.js';

const root = join(import.meta.dirname, '..', '..');
const source = readFileSync(join(root, '.github', 'workflows', 'oss-hygiene.yml'), 'utf8');
const step = z.object({
  id: z.string().optional(), name: z.string().optional(), uses: z.string().optional(),
  run: z.string().optional(), if: z.string().optional(),
  with: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
  env: z.record(z.string()).optional(), 'continue-on-error': z.boolean().optional(),
});
const workflow = z.object({
  on: z.record(z.unknown()), permissions: z.record(z.string()),
  concurrency: z.object({ group: z.string(), 'cancel-in-progress': z.boolean() }),
  jobs: z.record(z.object({ name: z.string(), permissions: z.record(z.string()), 'timeout-minutes': z.number(), steps: z.array(step) })),
}).parse(parse(source));
const pass = JSON.stringify({ verdict: 'pass', findings: [] });
const block = JSON.stringify({ verdict: 'block', findings: [{ path: 'example.txt', line: 1, kind: 'deployment', reason: 'Contains an operator endpoint.' }] });

describe('independent OSS hygiene workflow', () => {
  it('matches its generator and exposes two stable names on every push and PR edit', () => {
    expect(source).toBe(renderOssHygieneWorkflow());
    expect(workflow.on).toEqual({ push: null, pull_request: { types: ['opened', 'synchronize', 'reopened', 'ready_for_review', 'edited'] } });
    expect(Object.keys(workflow.jobs)).toEqual(['oss-hygiene-deterministic', 'oss-hygiene-ai']);
    expect(Object.entries(workflow.jobs).every(([name, job]) => job.name === name)).toBe(true);
    expect(source).not.toContain('pull_request_target');
    expect(source).not.toMatch(/paths-ignore|branches-ignore|branches:/);
    expect(workflow.concurrency.group).toContain('github.ref');
    expect(workflow.concurrency['cancel-in-progress']).toBe(true);
  });

  it('uses least privilege, pinned actions and trusted-base executables in both jobs', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    for (const job of Object.values(workflow.jobs)) {
      expect(job.permissions).toEqual({ contents: 'read' });
      expect(job['timeout-minutes']).toBeGreaterThan(0);
      const checkout = job.steps.find((entry) => entry.uses?.startsWith('actions/checkout@'));
      expect(checkout?.with).toEqual({ ref: '${{ steps.target.outputs.base }}', 'fetch-depth': 0, 'persist-credentials': false, submodules: false, lfs: false });
      for (const entry of job.steps.filter((entry) => entry.uses !== undefined)) expect(entry.uses).toMatch(/@[0-9a-f]{40}$/);
      expect(job.steps.find((entry) => entry.id === 'range')?.run).toContain('git merge-base "$BASE_SHA" "$HEAD_SHA"');
      expect(job.steps.find((entry) => entry.id === 'range')?.run).toContain('fetch --no-tags --no-recurse-submodules origin "$HEAD_SHA"');
      expect(job.steps.some((entry) => entry.run?.includes('pnpm install') || entry.run?.includes('checkout "$HEAD_SHA"'))).toBe(false);
    }
  });

  it('exhausts the seven OAuth slots without allowing a second opinion', () => {
    const ai = workflow.jobs['oss-hygiene-ai'];
    expect(ai).toBeDefined();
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
      for (let prior = 1; prior < slot; prior += 1) {
        expect(attempt?.if).toContain(`steps.classify${String(prior)}.outputs.outcome != 'pass'`);
        expect(attempt?.if).toContain(`steps.classify${String(prior)}.outputs.outcome != 'block'`);
      }
    }
    expect(ai?.steps.at(-1)?.if).toBe('${{ always() }}');
    expect(ai?.steps.at(-1)?.run).toBe('bun app/scripts/oss-hygiene-review.ts gate');
    expect(ai?.steps.find((entry) => entry.name === 'Revalidate pull request metadata')?.run).toContain('$now.title == $event.title');
    expect(ai?.steps.find((entry) => entry.name === 'Revalidate pull request metadata')?.run).toContain('($now.body // "") == ($event.body // "")');
    const prep = readFileSync(join(root, 'app/scripts/oss-hygiene-review.ts'), 'utf8');
    expect(prep).toContain('review-tool-policy.sh');
    expect(prep).toContain("'PROMPT.txt'");
  });

  it('ships empty path rules and requires reasons for every policy exception', () => {
    const policy = z.object({ pathRules: z.array(z.unknown()), allowlist: z.array(z.object({ reason: z.string().trim().min(1) })) }).parse(JSON.parse(readFileSync(join(root, '.github/oss-hygiene/policy.json'), 'utf8')));
    expect(policy.pathRules).toEqual([]);
    expect(policy.allowlist.length).toBeGreaterThan(0);
  });
});

describe('OSS hygiene fail-closed verdicts', () => {
  it.each(['', ' ', '{}', '[]', 'not json', '{"verdict":"pass"}', '{"verdict":"pass","findings":[{}]}', '{"verdict":"block","findings":[]}', '{"verdict":"pass","findings":[],"extra":true}'])('rejects invalid output %s', (raw) => {
    expect(classifyVerdict(raw, 'success')).toBe('infra');
  });
  it('requires a successful action for a pass and preserves a valid block', () => {
    expect(classifyVerdict(pass, 'success')).toBe('pass');
    expect(classifyVerdict(pass, 'failure')).toBe('infra');
    expect(classifyVerdict(pass, 'skipped')).toBe('infra');
    expect(classifyVerdict(block, 'success')).toBe('block');
    expect(classifyVerdict(block, 'failure')).toBe('block');
    expect(classifyVerdict(block.replace('"line":1', '"line":0'), 'success')).toBe('infra');
  });
  it('escapes report markup and suppresses recognized sensitive values in model reasons', () => {
    const token = `ghp_${'a'.repeat(36)}`;
    const report = safeVerdictReport(JSON.stringify({ verdict: 'block', findings: [
      { path: 'example.txt', line: 1, kind: 'deployment', reason: '<b>Contains deployment wiring.</b>' },
      { path: 'sample.txt', line: 2, kind: 'credential', reason: `Contains ${token}.` },
    ] }));
    expect(report).toContain('&lt;b&gt;');
    expect(report).not.toContain(token);
    expect(report).toContain('Operator-specific data is not allowed');
  });
  it('counts UTF-8 bytes and fails closed before invoking a model for oversized text', () => {
    expect(cappedInput('x'.repeat(INPUT_BYTE_CAP))).toHaveLength(INPUT_BYTE_CAP);
    expect(() => cappedInput('x'.repeat(INPUT_BYTE_CAP + 1))).toThrow('truncated');
    expect(() => cappedInput('\u{00e9}'.repeat(INPUT_BYTE_CAP))).toThrow('truncated');
  });
});
