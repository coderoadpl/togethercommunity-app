import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const detectors = [
  'ipv4', 'shared-ipv4', 'ipv6', 'address-host', 'tailnet-host', 'provider-host',
  'secret-reference', 'home-path', 'credential', 'private-term', 'forbidden-path',
] as const;
export type Detector = typeof detectors[number];
export type Finding = { path: string; line: number; detector: Detector; evidence: string };
export type Policy = {
  detectors: Partial<Record<Detector, boolean>>;
  pathRules: { glob: string; message: string }[];
  allowlist: { path: string; detector: Detector; value?: string; pattern?: string; reason: string }[];
};
export type TextLine = { path: string; line: number; text: string };
export type Change = { lines: TextLine[]; context: string; skipped: string[] };

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const detectorName = (value: unknown): value is Detector => detectors.some((name) => name === value);

export function parsePolicy(input: unknown): Policy {
  if (!record(input) || !record(input.detectors) || !Array.isArray(input.pathRules)
    || !Array.isArray(input.allowlist)) throw new Error('Invalid policy');
  const switches: Policy['detectors'] = {};
  for (const [key, value] of Object.entries(input.detectors)) {
    if (!detectorName(key) || typeof value !== 'boolean') throw new Error('Invalid detector switch');
    switches[key] = value;
  }
  const pathRules = input.pathRules.map((item: unknown) => {
    if (!record(item) || !nonempty(item.glob) || !nonempty(item.message)) throw new Error('Invalid path rule');
    return { glob: item.glob, message: item.message };
  });
  const allowlist = input.allowlist.map((item: unknown) => {
    if (!record(item) || !nonempty(item.path) || !detectorName(item.detector) || !nonempty(item.reason)
      || (nonempty(item.value) === nonempty(item.pattern))) throw new Error('Invalid allowlist entry');
    if (item.detector === 'private-term') throw new Error('Private terms cannot be allowlisted');
    const entry: Policy['allowlist'][number] = { path: item.path, detector: item.detector, reason: item.reason };
    if (nonempty(item.value)) entry.value = item.value;
    if (nonempty(item.pattern)) {
      new RegExp(`^(?:${item.pattern})$`, 'u');
      entry.pattern = item.pattern;
    }
    return entry;
  });
  return { detectors: switches, pathRules, allowlist };
}

export function globMatches(path: string, glob: string): boolean {
  let pattern = '^';
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index] ?? '';
    if (character === '*' && glob[index + 1] === '*') {
      index += 1;
      if (glob[index + 1] === '/') { pattern += '(?:.*/)?'; index += 1; }
      else pattern += '.*';
    } else if (character === '*') pattern += '[^/]*';
    else if (character === '?') pattern += '[^/]';
    else pattern += character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`${pattern}$`, 'u').test(path);
}

function ipv4Kind(value: string): 'ipv4' | 'shared-ipv4' | undefined {
  if (isIP(value) !== 4) return undefined;
  const [a = 0, b = 0, c = 0] = value.split('.').map(Number);
  if (a === 100 && b >= 64 && b <= 127) return 'shared-ipv4';
  if (a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 192 && b === 0 && c === 2)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return undefined;
  return 'ipv4';
}

const shapes: readonly [Detector, RegExp][] = [
  ['address-host', /\b(?:[a-z0-9-]+\.)*[a-z0-9-]*(?:\d{1,3}[.-]){3}\d{1,3}(?:\.[a-z0-9-]+)*\.(?:sslip\.io|nip\.io|xip\.io|traefik\.me)\b/gi],
  ['address-host', /\b(?:[a-z0-9-]+\.)*[a-f0-9]{1,4}(?:-[a-f0-9]{0,4}){2,}(?:\.[a-z0-9-]+)*\.(?:sslip\.io|nip\.io|xip\.io|traefik\.me)\b/gi],
  ['tailnet-host', /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+ts\.net\b/gi],
  ['provider-host', /\b(?:vps-[a-f0-9]+\.vps\.ovh\.net|ep-[a-z0-9-]+(?:\.[a-z0-9-]+)+\.neon\.tech|[a-z0-9-]+-[a-z0-9]{6,}-[a-z0-9-]+\.vercel\.app)\b/gi],
  ['secret-reference', /\bop:\/\/(?!<[^>]+>\/)[^\s/"'`<>]+\/[^\s"'`]+/g],
  ['home-path', /\/(?:Users|home)\/(?!(?:runner|node|app|user|example)(?:\/|$))[^\s/<>"'`]+\//g],
  ['credential', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/g],
  ['credential', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|sk-ant-[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|glpat-[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{35}|npm_[A-Za-z0-9]{36,}|sk-proj-[A-Za-z0-9_-]{30,}|xox[baprs]-[A-Za-z0-9-]{20,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/g],
];

const indicators: Partial<Record<Detector, readonly string[]>> = {
  'address-host': ['.sslip.io', '.nip.io', '.xip.io', '.traefik.me'],
  'tailnet-host': ['.ts.net'],
  'provider-host': ['.vps.ovh.net', '.neon.tech', '.vercel.app'],
  'secret-reference': ['op://'],
  'home-path': ['/Users/', '/home/'],
  credential: ['PRIVATE KEY', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_', 'sk-ant-', 'sk_live_', 'sk_test_', 'AKIA', 'ASIA', 'glpat-', 'AIza', 'npm_', 'sk-proj-', 'xox', 'eyJ'],
};

const lockfile = (path: string) => /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock)$/.test(path);
const masked = (value: string) => `${value.slice(0, 4)}…`;
const credentialType = (value: string) => {
  if (value.includes('PRIVATE KEY')) return 'private-key';
  if (/^(?:gh[pousr]_|github_pat_)/.test(value)) return 'github-token';
  if (value.startsWith('sk-ant-')) return 'anthropic-token';
  if (/^sk_(?:live|test)_/.test(value)) return 'stripe-token';
  if (/^(?:AKIA|ASIA)/.test(value)) return 'aws-access-key';
  if (value.startsWith('xox')) return 'slack-token';
  if (value.startsWith('eyJ')) return 'jwt';
  if (value.startsWith('glpat-')) return 'gitlab-token';
  if (value.startsWith('AIza')) return 'google-api-key';
  if (value.startsWith('npm_')) return 'npm-token';
  return 'api-token';
};

function privateLineNumbers(text: string, terms: string): Set<number> {
  const patterns = terms.split('\n').filter((line) => line.trim() !== '').join('\n');
  if (!patterns) return new Set();
  const result = spawnSync('grep', ['-En', '-e', patterns, '--'], {
    input: text, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error !== undefined || (result.status !== 0 && result.status !== 1)) throw new Error('Invalid private-term expression or unavailable grep');
  return new Set(result.stdout.split('\n').filter(Boolean).map((line) => Number(line.split(':', 1)[0])));
}

export function scanLines(lines: readonly TextLine[], policy: Policy, privateTerms = ''): Finding[] {
  const findings: Finding[] = [];
  const privateMatches = privateTerms ? privateLineNumbers(lines.map((line) => line.text).join('\n'), privateTerms) : new Set<number>();
  const add = (source: TextLine, detector: Detector, value: string) => {
    if (policy.detectors[detector] === false) return;
    if (policy.allowlist.some((entry) => entry.detector === detector && globMatches(source.path, entry.path)
      && (entry.value === value || (entry.pattern !== undefined && new RegExp(`^(?:${entry.pattern})$`, 'u').test(value))))) return;
    const evidence = detector === 'private-term' ? '' : detector === 'credential' ? `${credentialType(value)}:${masked(value)}` : masked(value);
    const finding = { path: source.path, line: source.line, detector, evidence };
    if (!findings.some((item) => item.path === finding.path && item.line === finding.line
      && item.detector === detector && item.evidence === finding.evidence)) findings.push(finding);
  };
  const paths = new Set<string>();
  lines.forEach((source, index) => {
    if (!paths.has(source.path)) {
      paths.add(source.path);
      for (const rule of policy.pathRules) {
        if (globMatches(source.path, rule.glob)) add(source, 'forbidden-path', rule.message);
      }
    }
    const lowerText = source.text.toLowerCase();
    for (const [detector, shape] of shapes) {
      const hints = indicators[detector];
      if (hints !== undefined && !hints.some((hint) => lowerText.includes(hint.toLowerCase()))) continue;
      for (const match of source.text.matchAll(shape)) add(source, detector, match[0]);
    }
    if (privateMatches.has(index + 1)) add(source, 'private-term', '');
    if (lockfile(source.path)) return;
    const addressText = source.text.replace(/(<(?:path|glyph)\b[^>]*\bd\s*=\s*)["'][^"']*["']/g, '$1""');
    for (const match of addressText.matchAll(/(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g)) {
      const prefix = addressText.slice(Math.max(0, (match.index ?? 0) - 30), match.index);
      if (/(?:version["'\s:=]*|\bv|\b(?:Chrome|Chromium|Firefox|Safari|Edg|OPR)\/)\s*$/i.test(prefix)) continue;
      const kind = ipv4Kind(match[0]);
      if (kind !== undefined) add(source, kind, match[0]);
    }
    for (const match of addressText.matchAll(/(?<![\w:])(?:[a-f0-9]{0,4}:){2,}[a-f0-9:.]{0,39}(?![\w:])/gi)) {
      const value = match[0].replace(/\.$/, '');
      if (isIP(value) === 6 && /^[23]/.test(value) && !/^2001:0?db8:/i.test(value)) add(source, 'ipv6', value);
    }
  });
  return findings;
}

export function git(root: string, args: readonly string[], input?: string): Buffer {
  const result = spawnSync('git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'diff.external=', '-c', 'protocol.file.allow=never',
    ...args,
  ], { cwd: root, input, maxBuffer: 512 * 1024 * 1024, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' } });
  if (result.error !== undefined || result.status !== 0) throw new Error('Git input could not be read');
  return result.stdout;
}

export function commit(root: string, ref: string): string {
  return git(root, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).toString().trim();
}

function text(data: Buffer): string | undefined {
  if (data.includes(0)) return undefined;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { return undefined; }
}

export function collectTree(root: string, ref: string): Change {
  const sha = commit(root, ref);
  const lines: TextLine[] = [];
  const skipped: string[] = [];
  const entries = git(root, ['ls-tree', '-r', '-z', sha]).toString().split('\0').filter(Boolean).map((entry) => {
    const separator = entry.indexOf('\t');
    const header = entry.slice(0, separator).split(' ');
    return { kind: header[1], oid: header[2] ?? '', path: entry.slice(separator + 1) };
  });
  const blobs = entries.filter((entry) => entry.kind === 'blob');
  const data = git(root, ['cat-file', '--batch'], blobs.map((entry) => entry.oid).join('\n') + '\n');
  let offset = 0;
  for (const entry of blobs) {
    const end = data.indexOf(10, offset);
    const header = data.subarray(offset, end).toString().split(' ');
    const size = Number(header[2]);
    if (end < 0 || header[0] !== entry.oid || header[1] !== 'blob' || !Number.isSafeInteger(size) || size < 0) throw new Error('Invalid blob stream');
    offset = end + 1;
    if (offset + size >= data.length || data[offset + size] !== 10) throw new Error('Incomplete blob stream');
    const content = text(data.subarray(offset, offset + size));
    offset += size + 1;
    if (content === undefined) { skipped.push(entry.path); continue; }
    content.split('\n').forEach((value, index) => lines.push({ path: entry.path, line: index + 1, text: value }));
  }
  skipped.push(...entries.filter((entry) => entry.kind !== 'blob').map((entry) => entry.path));
  return { lines, context: '', skipped };
}

export function collectDiff(root: string, base: string, head: string, prText = ''): Change {
  const baseSha = commit(root, base);
  const headSha = commit(root, head);
  const lines: TextLine[] = [];
  const patches: string[] = [];
  const skipped: string[] = [];
  const paths = git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '--diff-filter=ACMT', '-z', baseSha, headSha, '--']).toString().split('\0').filter(Boolean);
  for (const path of paths) {
    const patch = text(git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=3', baseSha, headSha, '--', path]));
    if (patch === undefined || /^Binary files /m.test(patch)) { skipped.push(`binary:${path}`); continue; }
    if (lockfile(path)) skipped.push(`ai-lockfile:${path}`);
    else patches.push(patch);
    const added = git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', baseSha, headSha, '--', path]).toString();
    let number = 0;
    for (const line of added.split('\n')) {
      const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (header !== null) { number = Number(header[1]); continue; }
      if (line.startsWith('+++') && number === 0) continue;
      if (line.startsWith('+')) { lines.push({ path, line: number, text: line.slice(1) }); number += 1; }
      else if (line.startsWith(' ')) number += 1;
    }
    if (!lines.some((line) => line.path === path)) lines.push({ path, line: 1, text: '' });
  }
  const messages = git(root, ['log', '--format=%B', `${baseSha}..${headSha}`, '--']).toString();
  for (const [path, content] of [['<commit-messages>', messages], ['<pull-request>', prText]]) {
    (content ?? '').split('\n').forEach((value, index) => lines.push({ path: path ?? '', line: index + 1, text: value }));
  }
  return { lines, context: JSON.stringify({ patches, commitMessages: messages, pullRequest: prText, skipped }), skipped };
}

export function main(argv: readonly string[]): number {
  try {
    const args = [...argv];
    const root = process.cwd();
    let policyPath = join(fileURLToPath(new URL('../..', import.meta.url)), '.github', 'oss-hygiene', 'policy.json');
    let mode: 'tree' | 'diff' | undefined;
    let base = '';
    let head = 'HEAD';
    let prText = '';
    let json = false;
    while (args.length > 0) {
      const arg = args.shift();
      if (arg === '--json') json = true;
      else if (arg === '--policy' || arg === '--pr-file') {
        const value = args.shift();
        if (!value) throw new Error('Missing file argument');
        if (arg === '--policy') policyPath = resolve(value);
        else prText = readFileSync(value, 'utf8');
      } else if (arg === '--tree' && mode === undefined) {
        mode = 'tree';
        if (args[0] !== undefined && !args[0].startsWith('--')) head = args.shift() ?? 'HEAD';
      } else if (arg === '--diff' && mode === undefined) {
        mode = 'diff'; base = args.shift() ?? ''; head = args.shift() ?? '';
        if (!base || !head || base.startsWith('--') || head.startsWith('--')) throw new Error('Missing diff refs');
      } else throw new Error('Usage: oss-hygiene.ts --diff <base> <head> | --tree [ref] [--pr-file file] [--policy file] [--json]');
    }
    if (mode === undefined) throw new Error('A scan mode is required');
    const policy = parsePolicy(JSON.parse(readFileSync(policyPath, 'utf8')));
    const change = mode === 'tree' ? collectTree(root, head) : collectDiff(root, base, head, prText);
    const terms = process.env.OSS_HYGIENE_PRIVATE_TERMS ?? '';
    const findings = scanLines(change.lines, policy, terms);
    const privateTerms = terms ? 'enabled' : 'absent; continuing without private terms';
    const summary = { findings: findings.length, lines: change.lines.length, skipped: change.skipped.length, privateTerms };
    if (json) console.log(JSON.stringify({ findings, summary, skipped: change.skipped }));
    else {
      console.log(`OSS_HYGIENE_PRIVATE_TERMS: ${privateTerms}`);
      for (const finding of findings) console.log(`${JSON.stringify(finding.path)}:${String(finding.line)} ${finding.detector}${finding.evidence ? ` ${finding.evidence}` : ''}`);
      console.log(`Summary: ${String(findings.length)} findings; ${String(change.lines.length)} lines; ${String(change.skipped.length)} skipped (binary files in tree; binary or AI-only lockfiles in diff)`);
    }
    return findings.length > 0 ? 1 : 0;
  } catch {
    console.error('OSS hygiene usage or internal error; check arguments, policy, refs and private-term expressions.');
    return 2;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
