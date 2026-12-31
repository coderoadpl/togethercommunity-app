import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { collectDiff, detectors, InvalidPathError, isUtf8, logLocation, parsePolicy } from './oss-hygiene.js';
import type { Change, LogOrigin, Patch } from './oss-hygiene.js';

export const INPUT_BYTE_CAP = 150_000;
export const MAX_PARTS = 8;
const PATCH_BATCH_BYTES = 12_000;
const INITIAL_SPLIT_HEADROOM = 2_000;
const MAX_LOGGED_LINE = 999_999;
export const findingCategories: readonly string[] = [...detectors, 'deployment', 'personal-data', 'private-repository', 'incomplete-input'];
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

export type ReviewPart = { files: { name: string; content: string }[]; paths: string[] };
type Fragment = { path: string; transient: boolean; order: number };
type PartAssembly = ReviewPart & { fragments: Fragment[] };
const bytes = (value: string) => Buffer.byteLength(value, 'utf8');

function splitPatch(patch: Patch, limit: number): Patch[] {
  const hunks = patch.content.split(/(?=^@@ )/m);
  const pieces: Patch[] = [];
  let content = '';
  let length = 0;
  const flush = () => { if (content) pieces.push({ path: patch.path, content }); content = ''; length = 0; };
  for (const hunk of hunks) {
    const hunkSize = bytes(hunk);
    if (hunkSize <= limit) {
      if (length + hunkSize > limit) flush();
      content += hunk;
      length += hunkSize;
      continue;
    }
    flush();
    for (const line of hunk.split(/(?<=\n)/)) {
      const lineSize = bytes(line);
      if (length + lineSize <= limit) { content += line; length += lineSize; continue; }
      flush();
      if (lineSize <= limit) { content = line; length = lineSize; continue; }
      for (const character of line) {
        const width = bytes(character);
        if (length + width > limit) flush();
        content += character;
        length += width;
      }
    }
  }
  flush();
  return pieces;
}

const fragmentKey = (fragment: Pick<Fragment, 'path' | 'transient'>): string => `${fragment.transient ? 'transient' : 'patch'}:${fragment.path}`;

function indexContent(part: PartAssembly, index: number, total: number, fragments: string[]): string {
  const listing = part.files.map((file) => `${file.name}\t${String(bytes(file.content))} bytes`).join('\n');
  const content = `Part ${String(index + 1)} of ${String(total)}\nRead every file listed below completely.\n${listing}\n\nPath fragments (program metadata):\nPatches:\n${fragments.filter((fragment) => fragment.startsWith('patch:')).map((fragment) => fragment.slice('patch:'.length)).join('\n')}\nTransient additions:\n${fragments.filter((fragment) => fragment.startsWith('transient:')).map((fragment) => fragment.slice('transient:'.length)).join('\n')}\n\nPart paths (JSON strings):\n${part.paths.map((path) => JSON.stringify(path)).join('\n')}\n`;
  return content;
}

function indexedPart(part: PartAssembly, index: number, total: number, allParts: readonly PartAssembly[]): ReviewPart {
  const groups = new Map<string, Fragment[]>();
  for (const candidate of allParts.flatMap((candidatePart) => candidatePart.fragments)) {
    const key = fragmentKey(candidate);
    const group = groups.get(key) ?? [];
    group.push(candidate);
    groups.set(key, group);
  }
  const entries = part.fragments
    .map((fragment) => ({ fragment, group: groups.get(fragmentKey(fragment)) ?? [] }))
    .filter(({ group }) => group.length > 1)
    .map(({ fragment, group }) => {
      const piece = group.findIndex((candidate) => candidate.order === fragment.order) + 1;
      const remaining = [...new Set(group.filter((candidate) => candidate.order !== fragment.order)
        .map((candidate) => allParts.findIndex((candidatePart) => candidatePart.fragments.some((item) => item.order === candidate.order)) + 1))].sort((left, right) => left - right);
      const label = fragment.transient ? 'transient-additions' : 'patch';
      return `${JSON.stringify(fragment.path)}\t${label} piece ${String(piece)} of ${String(group.length)}; remaining in parts ${remaining.join(',')}`;
    });
  const content = indexContent(part, index, total, [
    ...entries.filter((entry) => entry.includes('\tpatch ')).map((entry) => `patch:${entry}`),
    ...entries.filter((entry) => entry.includes('\ttransient-additions ')).map((entry) => `transient:${entry}`),
  ]);
  return { files: [{ name: 'index.txt', content }, ...part.files], paths: part.paths };
}

const reservedFragment = (path: string): string => `${JSON.stringify(path)}\ttransient-additions piece ${String(Number.MAX_SAFE_INTEGER)} of ${String(Number.MAX_SAFE_INTEGER)}; remaining in parts 1,2,3,4,5,6,7,8`;

function reservedPart(part: PartAssembly, index: number): ReviewPart {
  const fragments = part.fragments.map((fragment) => `${fragment.transient ? 'transient' : 'patch'}:${reservedFragment(fragment.path)}`);
  return { ...part, files: [{ name: 'index.txt', content: indexContent(part, index, MAX_PARTS, fragments) }, ...part.files] };
}

export function partitionChange(change: Change): ReviewPart[] {
  const emptyPart = (): PartAssembly => ({ files: [{ name: 'transient-additions.patch', content: '\n' }], paths: [], fragments: [] });
  const parts: PartAssembly[] = [{ files: [
    { name: 'commit-messages.txt', content: change.messages + '\n' },
    { name: 'pull-request.txt', content: change.pullRequest + '\n' },
    { name: 'skipped.txt', content: change.skipped.join('\n') + '\n' },
    { name: 'change-paths.txt', content: change.paths.map((path) => JSON.stringify(path)).join('\n') + '\n' },
    ...emptyPart().files,
  ], paths: [], fragments: [] }];
  const size = (part: PartAssembly) => reservedPart(part, parts.length - 1).files.reduce((sum, file) => sum + bytes(file.content), 0);
  if (parts.some((part) => size(part) > INPUT_BYTE_CAP)) throw new Error('Review metadata exceeds the bounded input size.');
  const chunks = [
    ...change.patches.flatMap((patch) => splitPatch(patch, INPUT_BYTE_CAP - INITIAL_SPLIT_HEADROOM).map((piece) => ({ ...piece, transient: false }))),
    ...change.transient.flatMap((patch) => splitPatch(patch, INPUT_BYTE_CAP - INITIAL_SPLIT_HEADROOM).map((piece) => ({ ...piece, transient: true }))),
  ];
  let sequence = 0;
  let fragmentOrder = 0;
  while (chunks.length) {
    const chunk = chunks.shift();
    if (chunk === undefined) throw new Error('Missing chunk');
    const part = parts.at(-1);
    if (part === undefined) throw new Error('Missing part');
    const candidate: PartAssembly = { files: part.files.map((file) => ({ ...file })), paths: [...new Set([...part.paths, chunk.path])], fragments: [...part.fragments] };
    const content = `Path: ${JSON.stringify(chunk.path)}\n${chunk.content}`;
    if (chunk.transient) {
      const existing = candidate.files.find((file) => file.name === 'transient-additions.patch');
      if (existing === undefined) throw new Error('Missing transient file');
      existing.content += content;
    } else {
      const previous = candidate.files.at(-1);
      if (previous?.name.startsWith('patches/') && previous.content.endsWith('\n')
        && bytes(previous.content) + bytes(content) <= PATCH_BATCH_BYTES) {
        previous.content += content;
      } else {
        candidate.files.push({ name: `patches/${String(sequence + 1).padStart(4, '0')}.patch`, content });
      }
    }
    candidate.fragments.push({ path: chunk.path, transient: chunk.transient, order: fragmentOrder });
    const overflow = size(candidate) - INPUT_BYTE_CAP;
    if (overflow > 0) {
      const room = bytes(chunk.content) - overflow;
      if (room >= 2000) {
        chunks.unshift(...splitPatch(chunk, room).map((piece) => ({ ...piece, transient: chunk.transient })));
        continue;
      }
      if (!part.paths.length && parts.length > 1) throw new Error('Review manifest exceeds the bounded input size.');
      parts.push(emptyPart());
      if (parts.length > MAX_PARTS) throw new Error('OSS hygiene AI input exceeds eight parts; maintainer review is required.');
      chunks.unshift(chunk);
      continue;
    }
    parts[parts.length - 1] = candidate;
    fragmentOrder += 1;
    if (candidate.files.length > part.files.length) sequence += 1;
  }
  return parts.map((part, index) => indexedPart(part, index, parts.length, parts));
}

export function allPartsPassed(outcomes: readonly string[], expected: number): boolean {
  return Number.isSafeInteger(expected) && expected > 0 && expected <= MAX_PARTS
    && outcomes.length === expected && outcomes.every((outcome) => outcome === 'pass');
}

export function aiDisposition(event: unknown, eventName: string, repository: string, openPr = false): 'evaluate' | 'fork' | 'open-pr' | 'outside-repository' {
  if (!record(event)) throw new Error('Invalid event');
  if (eventName === 'pull_request_target') {
    const pr = event.pull_request;
    if (!record(pr) || !record(pr.head) || !record(pr.head.repo) || !record(pr.base) || !record(pr.base.repo)) throw new Error('Invalid pull request');
    if (pr.head.repo.full_name !== pr.base.repo.full_name) return 'fork';
    return 'evaluate';
  }
  if (repository !== 'coderoadpl/togethercommunity-app') return 'outside-repository';
  return openPr ? 'open-pr' : 'evaluate';
}

function output(name: string, value: string): void {
  const destination = process.env.GITHUB_OUTPUT;
  if (!destination) throw new Error('GITHUB_OUTPUT is required');
  const delimiter = `HYGIENE_${randomBytes(16).toString('hex')}`;
  appendFileSync(destination, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}

function eventInput(): unknown {
  return JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? '', 'utf8'));
}

function plan(): void {
  const disposition = aiDisposition(eventInput(), process.env.GITHUB_EVENT_NAME ?? '', process.env.GITHUB_REPOSITORY ?? '', process.env.OPEN_PR === 'true');
  output('mode', disposition);
  if (disposition !== 'evaluate') { output('planned', 'true'); return; }
  const parts = partitionChange(changeInput());
  output('matrix', JSON.stringify({ part: parts.map((_, index) => index + 1) }));
  output('count', String(parts.length));
  output('planned', 'true');
}

function changeInput(): Change {
  const event = eventInput();
  if (!record(event)) throw new Error('Invalid event');
  const pr = record(event.pull_request) ? event.pull_request : undefined;
  const metadata = pr === undefined ? '' : JSON.stringify({ title: pr.title, body: pr.body ?? '' });
  const policy = parsePolicy(JSON.parse(readFileSync(join(process.cwd(), '.github/oss-hygiene/policy.json'), 'utf8')));
  return collectDiff(process.cwd(), process.env.SCAN_BASE ?? '', process.env.HEAD_SHA ?? '', metadata, policy);
}

function prepare(): void {
  const root = process.cwd();
  if (!process.env.RUNNER_TEMP) throw new Error('RUNNER_TEMP is required');
  const directory = join(process.env.RUNNER_TEMP, 'oss-hygiene-input');
  const change = changeInput();
  const parts = partitionChange(change);
  const index = Number(process.env.PART) - 1;
  const part = parts[index];
  if (part === undefined || !Number.isSafeInteger(index) || parts.length !== Number(process.env.PART_COUNT)) throw new Error('Invalid part');
  mkdirSync(join(directory, 'patches'), { recursive: true });
  for (const file of part.files) writeFileSync(join(directory, file.name), file.content);
  writeFileSync(join(process.env.RUNNER_TEMP, 'oss-hygiene-manifest.json'), JSON.stringify(change.paths));
  const hook = join(root, '.github', 'scripts', 'review-tool-policy.sh');
  const settings = join(process.env.RUNNER_TEMP, 'oss-hygiene-settings.json');
  writeFileSync(settings, JSON.stringify({ hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `bash ${JSON.stringify(hook)}` }] }] } }));
  output('settings', settings);
  output('prompt', readFileSync(join(root, '.github', 'oss-hygiene', 'PROMPT.txt'), 'utf8'));
  output('prepared', 'true');
  console.log(`Prepared complete input part ${String(index + 1)} of ${String(parts.length)}.`);
}

type ReportedFinding = { kind: string; path: string; line: string; origin: LogOrigin };
const fixedLabels: readonly string[] = ['<commit-messages>', '<pull-request>'];

function reportedFindings(raw: string, manifest: readonly string[]): ReportedFinding[] {
  const value: unknown = JSON.parse(raw);
  if (!record(value) || !Array.isArray(value.findings)) throw new Error('Invalid verdict report');
  return value.findings.map((finding: unknown) => {
    if (!record(finding)) throw new Error('Invalid finding report');
    const kind = typeof finding.kind === 'string' && findingCategories.includes(finding.kind) ? finding.kind : 'unlisted-category';
    const line = typeof finding.line === 'number' && finding.line <= MAX_LOGGED_LINE ? String(finding.line) : '<unverified-line>';
    const path = typeof finding.path === 'string' ? finding.path : '';
    const file = manifest.includes(path);
    const fixed = fixedLabels.includes(path);
    if (!file && !fixed) return { kind, path: '<unverified-path>', line, origin: 'fixed' };
    return { kind, path, line, origin: file && fixed ? 'fixed-or-file' : file ? 'file' : 'fixed' };
  });
}

export function safeVerdictReport(raw: string, manifest: readonly string[]): string {
  const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return reportedFindings(raw, manifest).map(({ kind, path }) => `${escape(kind)}: ${escape(path)}`).join('\n');
}

function safeVerdictLog(raw: string, manifest: readonly string[]): string[] {
  return reportedFindings(raw, manifest).map(({ kind, path, line, origin }) => `OSS hygiene AI blocked finding: ${kind}: ${logLocation(path, origin)}:${line}`);
}

export function executionVerdict(log: string): string {
  try {
    let events: unknown;
    try { events = JSON.parse(log); } catch { events = log.split('\n').filter(Boolean).map((line): unknown => JSON.parse(line)); }
    const terminal: unknown = Array.isArray(events) ? events.at(-1) : events;
    if (record(terminal) && terminal.type === 'result' && terminal.is_error !== true
      && (terminal.subtype === undefined || terminal.subtype === 'success')) return JSON.stringify(terminal.structured_output) ?? '';
  } catch { return ''; }
  return '';
}

function classify(): void {
  let raw = '';
  if (process.env.EXECUTION_FILE) {
    try { raw = executionVerdict(readFileSync(process.env.EXECUTION_FILE, 'utf8')); } catch { raw = ''; }
  }
  const outcome = classifyVerdict(raw, process.env.TRY_OUTCOME ?? '');
  output('outcome', outcome);
  console.log(`OSS hygiene AI outcome: ${outcome}`);
  if (outcome === 'block') {
    const manifestBytes = readFileSync(join(process.env.RUNNER_TEMP ?? '', 'oss-hygiene-manifest.json'));
    if (!isUtf8(manifestBytes)) throw new Error('Invalid manifest');
    const manifest: unknown = JSON.parse(manifestBytes.toString('utf8'));
    if (!Array.isArray(manifest) || !manifest.every((path: unknown): path is string => typeof path === 'string')) throw new Error('Invalid manifest');
    const report = safeVerdictReport(raw, manifest);
    for (const line of safeVerdictLog(raw, manifest)) console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `OSS hygiene AI blocked operator-specific content.\n<pre>${report}</pre>\n`);
  }
}

export function main(mode: string | undefined): number {
  try {
    if (mode === 'plan') plan();
    else if (mode === 'prepare') prepare();
    else if (mode === 'classify') classify();
    else if (mode === 'gate') {
      const outcomes = Array.from({ length: 7 }, (_, index) => process.env[`OUTCOME_${String(index + 1)}`] ?? 'infra');
      const verdict = outcomes.find((outcome) => outcome === 'pass' || outcome === 'block');
      const message = `OSS hygiene AI: ${verdict ?? 'no verdict; missing capacity or invalid result'}`;
      console.log(message);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n`);
      if (verdict !== 'pass') return 1;
      output('verdict', 'pass');
    } else throw new Error('Invalid review command');
    return 0;
  } catch (error) {
    console.error(error instanceof InvalidPathError || (error instanceof Error && error.message === 'OSS hygiene AI input exceeds eight parts; maintainer review is required.') ? error.message : 'OSS hygiene review preparation or classification failed.');
    return 1;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv[2]);
}
