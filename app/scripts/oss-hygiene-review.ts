import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { collectDiff, scanLines } from './oss-hygiene.js';

export const INPUT_BYTE_CAP = 180_000;
export const verdictSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    verdict: { type: 'string', enum: ['pass', 'block'] },
    findings: {
      type: 'array', items: {
        type: 'object', additionalProperties: false,
        properties: { path: { type: 'string' }, line: { type: 'integer', minimum: 1 }, kind: { type: 'string' }, reason: { type: 'string' } },
        required: ['path', 'line', 'kind', 'reason'],
      },
    },
  },
  required: ['verdict', 'findings'],
};

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

export function classifyVerdict(raw: string, outcome: string): 'pass' | 'block' | 'infra' {
  try {
    const value: unknown = JSON.parse(raw);
    if (!record(value) || Object.keys(value).sort().join(',') !== 'findings,verdict'
      || !Array.isArray(value.findings) || !['pass', 'block'].includes(String(value.verdict))) return 'infra';
    for (const finding of value.findings) {
      if (!record(finding) || Object.keys(finding).sort().join(',') !== 'kind,line,path,reason'
        || !nonempty(finding.path) || !nonempty(finding.kind) || !nonempty(finding.reason)
        || typeof finding.line !== 'number' || !Number.isSafeInteger(finding.line) || finding.line < 1) return 'infra';
    }
    if (value.verdict === 'block' && value.findings.length > 0) return 'block';
    return value.verdict === 'pass' && value.findings.length === 0 && outcome === 'success' ? 'pass' : 'infra';
  } catch { return 'infra'; }
}

export function cappedInput(context: string): string {
  if (Buffer.byteLength(context, 'utf8') > INPUT_BYTE_CAP) throw new Error('truncated: nonexempt review input exceeds 180000 bytes; split the change');
  return context;
}

function output(name: string, value: string): void {
  const destination = process.env.GITHUB_OUTPUT;
  if (!destination) throw new Error('GITHUB_OUTPUT is required');
  const delimiter = `HYGIENE_${randomBytes(16).toString('hex')}`;
  appendFileSync(destination, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}

function prepare(): void {
  const root = process.cwd();
  const directory = join(process.env.RUNNER_TEMP ?? '', 'oss-hygiene-input');
  if (!process.env.RUNNER_TEMP) throw new Error('RUNNER_TEMP is required');
  const event: unknown = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? '', 'utf8'));
  if (!record(event)) throw new Error('Invalid event');
  const pr = record(event.pull_request) ? event.pull_request : undefined;
  const metadata = pr === undefined ? '' : JSON.stringify({ title: pr.title, body: pr.body ?? '' });
  const change = collectDiff(root, process.env.SCAN_BASE ?? '', process.env.HEAD_SHA ?? '', metadata);
  const context = cappedInput(change.context);
  mkdirSync(directory, { recursive: false });
  writeFileSync(join(directory, 'change.json'), context);
  const hook = join(root, '.github', 'scripts', 'review-tool-policy.sh');
  const settings = join(process.env.RUNNER_TEMP, 'oss-hygiene-settings.json');
  writeFileSync(settings, JSON.stringify({ hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `bash ${JSON.stringify(hook)}` }] }] } }));
  output('settings', settings);
  output('prompt', readFileSync(join(root, '.github', 'oss-hygiene', 'PROMPT.txt'), 'utf8'));
  output('prepared', 'true');
  console.log(`Prepared complete input: ${String(Buffer.byteLength(context))} bytes; ${String(change.skipped.length)} binary/AI-lockfile exclusions listed in input.`);
}

export function safeVerdictReport(raw: string): string {
  const value: unknown = JSON.parse(raw);
  if (!record(value) || !Array.isArray(value.findings)) throw new Error('Invalid verdict report');
  const safe = (text: string) => scanLines([{ path: '<report>', line: 1, text }], { detectors: {}, pathRules: [], allowlist: [] }).length === 0;
  const rows = value.findings.map((finding: unknown) => {
    if (!record(finding) || !nonempty(finding.path) || !nonempty(finding.kind) || !nonempty(finding.reason)) throw new Error('Invalid finding report');
    return {
      path: safe(finding.path) ? finding.path : '<masked-path>', line: finding.line,
      kind: /^[a-z][a-z-]{0,40}$/.test(finding.kind) ? finding.kind : 'deployment',
      reason: safe(finding.reason) ? finding.reason : 'Operator-specific data is not allowed in the public product.',
    };
  });
  return JSON.stringify(rows, null, 2).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function classify(): void {
  let raw = process.env.RAW ?? '';
  if (!raw.trim() && process.env.EXECUTION_FILE) {
    try {
      const log = readFileSync(process.env.EXECUTION_FILE, 'utf8');
      let events: unknown;
      try { events = JSON.parse(log); } catch { events = log.split('\n').filter(Boolean).map((line): unknown => JSON.parse(line)); }
      const terminal: unknown = Array.isArray(events) ? events.at(-1) : events;
      if (record(terminal) && terminal.type === 'result' && terminal.is_error !== true
        && (terminal.subtype === undefined || terminal.subtype === 'success')) raw = JSON.stringify(terminal.structured_output);
    } catch { raw = ''; }
  }
  const outcome = classifyVerdict(raw, process.env.TRY_OUTCOME ?? '');
  output('outcome', outcome);
  console.log(`OSS hygiene AI outcome: ${outcome}`);
  if (outcome === 'block' && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `OSS hygiene AI findings\n<pre>${safeVerdictReport(raw)}</pre>\n`);
  }
}

export function main(mode: string | undefined): number {
  try {
    if (mode === 'prepare') prepare();
    else if (mode === 'classify') classify();
    else if (mode === 'gate') {
      const outcomes = Array.from({ length: 7 }, (_, index) => process.env[`OUTCOME_${String(index + 1)}`] ?? 'infra');
      const verdict = outcomes.find((outcome) => outcome === 'pass' || outcome === 'block');
      const message = `OSS hygiene AI: ${verdict ?? 'no verdict; missing capacity or invalid result'}`;
      console.log(message);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n`);
      return verdict === 'pass' ? 0 : 1;
    } else throw new Error('Invalid review command');
    return 0;
  } catch (error) {
    console.error(error instanceof Error && error.message.startsWith('truncated:') ? error.message : 'OSS hygiene review preparation or classification failed.');
    return 1;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv[2]);
}
