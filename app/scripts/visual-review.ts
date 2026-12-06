import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdtempSync, openSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';

import { loadVisualReviewPngNormalizer, maxVisualReviewPngBytes, readVisualReviewPngHeader } from '../adapters/storage/visual-review-png.mjs';

const goldenRoot = 'app/tasks/visual-goldens';
const captureRoot = 'app/out/visual';
const checkpointPath = 'app/out/visual-review-capture.json';
const zeroOid = '0'.repeat(40);
const oid = z.string().length(40).regex(/^[a-f0-9]+$/u);
const sha = oid.refine((value) => value !== zeroOid);
const id = z.string().regex(/^[1-9][0-9]{0,19}(?![\s\S])/u);
const repository = z.string().max(200).regex(/^[\w-]+\/[\w.-]+(?![\s\S])/u)
  .refine((value) => !value.endsWith('/.') && !value.endsWith('/..'));
const repoField = z.object({ full_name: repository });
const eventSchema = z.object({
  number: z.number().int().positive().safe(),
  pull_request: z.object({
    base: z.object({ ref: z.literal('staging'), sha, repo: repoField }),
    head: z.object({ sha, repo: repoField }),
  }),
});
const identitySchema = z.object({ repository, pr: id, base: sha, head: sha, run: id, attempt: id });
type Identity = z.infer<typeof identitySchema>;
const outcomes = z.enum(['success', 'failure', 'skipped', 'cancelled']);
type Outcome = z.infer<typeof outcomes> | 'unknown';
const outcome = (value: string | undefined): Outcome => outcomes.safeParse(value).data ?? 'unknown';
const outcomeLabels: Record<Outcome, string> = {
  success: 'Passed', failure: 'Failed', skipped: 'Not run (preparation did not complete)', cancelled: 'Cancelled', unknown: 'Unavailable',
};

const maxHtmlRows = 50;
const maxHtmlBytes = 20 * 1024 * 1024;
const maxNames = 10;
const maxMetadataBytes = 2 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const byPath = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const pngPath = (value: string) => value.endsWith('.png') && Buffer.byteLength(value) <= 1024 &&
  !value.includes('\0') && value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const gatePath = z.string().refine((value) => pngPath(value) && !value.includes('/'));

const messages = {
  'capture-startup': 'Capture startup did not complete',
  'raster-pin': 'Raster pin check did not complete',
  'coverage-inventory': 'Capture inventory could not be resolved',
  'storybook-index': 'Storybook index check did not complete',
  'golden-inventory': 'Golden inventory could not be read',
  'missing-story': 'Required story missing',
  'duplicate-mapping': 'Duplicate golden mapping',
  'golden-missing': 'Required golden missing',
  'golden-unreadable': 'Required golden unreadable',
  'uncovered-golden': 'Uncovered golden',
  'selection-check': 'Capture selection check did not complete',
  'capture-failed': 'Capture in progress or stopped',
  'comparison-aborted': 'Comparator did not complete',
  'fixture-failed': 'Fixture or capture checks failed or did not complete',
  'changed': 'Above the gate’s pixel limit',
  'size-mismatch': 'Size mismatch',
  'actual-missing': 'Actual missing for a capture that reached comparison',
  'actual-unreadable': 'Captured actual could not be read',
  'invalid-png': 'Invalid PNG',
  'png-limit': 'PNG exceeds the reporting size limit',
  'image-missing': 'Image missing',
  'image-unreadable': 'Image unreadable or not a regular file',
  'invalid-git-path': 'Git path could not be represented safely',
  'capture-not-run': 'Capture did not run',
  'checkpoint-unavailable': 'Capture checkpoint missing, incomplete, or from a different attempt',
  'no-merge-base': 'Event commits have no known common ancestor',
  'missing-ref': 'An immutable event commit is unavailable',
  'shallow-history': 'Shallow history could hide the merge base',
  'ambiguous-merge-base': 'More than one merge base was found',
  'git-diff-unavailable': 'Git could not enumerate the committed PNG changes',
  'incomplete-images': 'One or more images could not be verified',
  'report-budget': 'Some images could not be read within the reporting time budget',
  'added': 'Added',
  'removed': 'Removed',
  'modified': 'Modified',
} as const;
const reasonSchema = z.custom<keyof typeof messages>((value) => typeof value === 'string' && Object.hasOwn(messages, value));
type Reason = z.infer<typeof reasonSchema>;
const captureStop = z.enum(['capture-startup', 'raster-pin', 'coverage-inventory', 'storybook-index', 'golden-inventory', 'missing-story',
  'duplicate-mapping', 'golden-missing', 'golden-unreadable', 'uncovered-golden', 'selection-check', 'capture-failed', 'comparison-aborted', 'fixture-failed']);
const checkpointSchema = z.object({
  version: z.literal(1), run: id, attempt: id,
  inventory: z.array(gatePath).max(2048).nullable(),
  phase: z.enum(['preflight', 'capture', 'compare', 'fixture', 'complete']),
  reason: captureStop.nullable(), active: gatePath.nullable(), uncovered: z.array(gatePath).max(2048),
  records: z.array(z.object({ file: gatePath, comparison: z.enum(['pass', 'changed', 'size-mismatch', 'golden-missing']),
    countedPixels: z.number().int().nonnegative().safe().optional(), fixture: z.enum(['pending', 'pass', 'failure']),
  })).max(2048),
});
const rowLabelSchema = z.object({ path: z.string().max(1024), reasons: z.array(reasonSchema).max(8), pixels: z.number().int().nonnegative().safe().optional() });
const sectionSchema = z.object({
  status: z.enum(['complete', 'partial', 'unavailable']), reason: reasonSchema.nullable(), total: z.number().int().nonnegative(),
  shown: z.number().int().nonnegative(), rowLimit: z.number().int().nonnegative(), byteLimit: z.number().int().nonnegative(),
  names: z.array(rowLabelSchema).max(maxNames), unseen: z.number().int().nonnegative().nullable(),
  unseenNames: z.array(z.string().max(1024)).max(maxNames),
});
const reportSchema = z.object({
  version: z.literal(1), identity: identitySchema, capture: sha.nullable(), mergeBase: sha.nullable(), hasReport: z.boolean(),
  gate: sectionSchema, pr: sectionSchema,
});
type ReportState = z.infer<typeof reportSchema>;
type Section = z.infer<typeof sectionSchema>;
type RowLabel = z.infer<typeof rowLabelSchema>;
type ReadImage = { bytes: Buffer } | { issue: Reason };
type Image = { data: Buffer; width: number; height: number } | { issue: Reason };
type NormalizePng = Awaited<ReturnType<typeof loadVisualReviewPngNormalizer>>;
type Source = { role: 'Golden' | 'Actual' | 'Diff' | 'Base' | 'Head'; read: () => ReadImage };
type Row = RowLabel & { sources: Source[] };
type Evidence = Pick<Section, 'status' | 'reason'> & { rows: Row[]; unseen: string[] | null };

const errorCode = (error: unknown) => error instanceof Error && 'code' in error ? error.code : undefined;
const readRegular = (path: string, limit: number, headerOnly = false) => {
  if (!lstatSync(path).isFile()) throw new Error('Not a regular file');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new RangeError('File exceeds the read limit');
    const bytes = Buffer.alloc(headerOnly ? Math.min(stat.size, 24) : stat.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const count = readSync(fd, bytes, used, bytes.length - used, null);
      if (count === 0) break;
      used += count;
    }
    if (used !== (headerOnly ? bytes.length : stat.size)) throw new Error('File changed during read');
    return bytes.subarray(0, used);
  } finally { closeSync(fd); }
};

const within = (root: string, path: string) => {
  const parts = path.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..') || !isAbsolute(root) || realpathSync(root) !== root) {
    throw new Error('Path outside the evidence root');
  }
  let parent = root;
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    if (!lstatSync(parent).isDirectory()) throw new Error('Not a regular directory');
  }
  return join(root, path);
};

const pathEnv = (value: string | undefined) => value !== undefined && isAbsolute(value) && !/[\p{Cc}\p{Cf}]/u.test(value) ? resolve(value) : null;
const json = (path: string): unknown => JSON.parse(readRegular(path, maxMetadataBytes).toString('utf8'));

export const readReviewIdentity = (env: NodeJS.ProcessEnv): Identity | null => {
  if (env['VISUAL_REVIEW_ENABLED'] !== 'true' || env['GITHUB_EVENT_NAME'] !== 'pull_request') return null;
  const eventPath = pathEnv(env['GITHUB_EVENT_PATH']);
  if (!eventPath) return null;
  try {
    const event = eventSchema.parse(json(eventPath));
    const { base, head } = event.pull_request;
    if (base.repo.full_name !== env['GITHUB_REPOSITORY'] || head.repo.full_name !== base.repo.full_name) return null;
    return identitySchema.parse({ repository: base.repo.full_name, pr: String(event.number), base: base.sha, head: head.sha,
      run: env['GITHUB_RUN_ID'], attempt: env['GITHUB_RUN_ATTEMPT'] });
  } catch { return null; }
};

const localImage = (workspace: string, root: string, file: string, headerOnly = false): ReadImage => {
  try { return { bytes: readRegular(within(workspace, `${root}/${file}`), maxVisualReviewPngBytes, headerOnly) }; }
  catch (error) {
    return { issue: errorCode(error) === 'ENOENT' ? 'image-missing' : error instanceof RangeError ? 'png-limit' : 'image-unreadable' };
  }
};

const toImage = async (normalizePng: NormalizePng, input: ReadImage): Promise<Image> =>
  'issue' in input ? input : normalizePng(input.bytes);

const gitAt = (workspace: string, deadline: number) => (args: string[], limit = maxMetadataBytes, timeout = 3000) => {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return null;
  return spawnSync('git', ['--git-dir', join(workspace, '.git'), '--work-tree', workspace, '--no-replace-objects', '-c', 'credential.helper=',
    '-c', 'http.extraHeader=', '-c', 'http.https://github.com/.extraHeader=', '-c', 'http.followRedirects=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: workspace, maxBuffer: limit, timeout: Math.min(timeout, remaining), killSignal: 'SIGKILL',
    env: { PATH: process.env['PATH'], GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0' },
  });
};
type Git = ReturnType<typeof gitAt>;
const gitText = (git: Git, args: string[]) => {
  const result = git(args);
  return result?.status === 0 ? result.stdout.toString('utf8').trim() : null;
};
const captureSha = (git: Git) => sha.safeParse(gitText(git, ['rev-parse', '--verify', 'HEAD^{commit}'])).data ?? null;

const resolveMergeBase = (git: Git, identity: Identity, allowFetch: boolean) => {
  const { base, head } = identity;
  if (!sha.safeParse(base).success || !sha.safeParse(head).success || !repository.safeParse(identity.repository).success) return { reason: 'missing-ref' } as const;
  const resolvable = () => [base, head].every((ref) => gitText(git, ['cat-file', '-t', ref]) === 'commit');
  const shallow = () => gitText(git, ['rev-parse', '--is-shallow-repository']);
  if (allowFetch && (shallow() === 'true' || !resolvable())) {
    git(['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--no-auto-maintenance', '--refmap=', '--depth=128',
      `https://github.com/${identity.repository}.git`, base, head], maxMetadataBytes, 8000);
  }
  if (!resolvable()) return { reason: 'missing-ref' } as const;
  const shallowState = shallow();
  if (shallowState !== 'true' && shallowState !== 'false') return { reason: 'shallow-history' } as const;
  const candidates = gitText(git, ['merge-base', '--all', base, head])?.split('\n');
  if (candidates === undefined || !candidates.every((candidate) => sha.safeParse(candidate).success)) {
    return { reason: shallowState === 'true' ? 'shallow-history' : 'no-merge-base' } as const;
  }
  const [mergeBase, competing] = candidates;
  if (mergeBase === undefined || competing !== undefined) return { reason: 'ambiguous-merge-base' } as const;
  if (shallowState === 'true') {
    try {
      const shallowFile = gitText(git, ['rev-parse', '--path-format=absolute', '--git-path', 'shallow']);
      if (shallowFile === null || !isAbsolute(shallowFile)) return { reason: 'shallow-history' } as const;
      const boundaries = readRegular(shallowFile, maxMetadataBytes).toString('utf8').trim().split('\n');
      const above = gitText(git, ['rev-list', base, head, '--not', mergeBase]);
      if (above === null || !boundaries.every((boundary) => sha.safeParse(boundary).success)) return { reason: 'shallow-history' } as const;
      const truncated = new Set(boundaries);
      if (above.split('\n').some((commit) => truncated.has(commit))) return { reason: 'shallow-history' } as const;
    } catch { return { reason: 'shallow-history' } as const; }
  }
  return { mergeBase } as const;
};

const unavailable = (reason: Reason): Evidence => ({ status: 'unavailable', reason, rows: [], unseen: null });
const rawDiffHeader = z.tuple([z.string().regex(/^:[0-7]{6}$/u), z.string().regex(/^[0-7]{6}$/u), oid, oid, z.enum(['A', 'D', 'M', 'T'])]);
const blob = (git: Git, mode: string, oid: string): ReadImage => {
  if (!['100644', '100755'].includes(mode) || !sha.safeParse(oid).success) return { issue: 'image-unreadable' };
  const result = git(['cat-file', 'blob', oid], maxVisualReviewPngBytes);
  if (result?.status === 0) return { bytes: result.stdout };
  return { issue: errorCode(result?.error) === 'ENOBUFS' ? 'png-limit' : 'image-unreadable' };
};

const committedEvidence = (git: Git, identity: Identity, allowFetch: boolean): { evidence: Evidence; mergeBase: string | null } => {
  const ancestry = resolveMergeBase(git, identity, allowFetch);
  if ('reason' in ancestry) return { evidence: unavailable(ancestry.reason), mergeBase: null };
  const { mergeBase } = ancestry;
  const invalidDiff = { mergeBase, evidence: unavailable('git-diff-unavailable') };
  const diff = git(['diff-tree', '--raw', '-z', '-r', '--no-commit-id', '--no-abbrev', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none',
    mergeBase, identity.head, '--', `${goldenRoot}/`], 4 * maxMetadataBytes);
  if (diff?.status !== 0) return invalidDiff;
  const rows: Row[] = [];
  for (let offset = 0; offset < diff.stdout.length;) {
    const headerEnd = diff.stdout.indexOf(0, offset);
    const pathEnd = headerEnd < 0 ? -1 : diff.stdout.indexOf(0, headerEnd + 1);
    if (pathEnd < 0 || rows.length >= 4096) return invalidDiff;
    const header = rawDiffHeader.safeParse(diff.stdout.toString('ascii', offset, headerEnd).split(' '));
    if (!header.success) return invalidDiff;
    const rawPath = diff.stdout.subarray(headerEnd + 1, pathEnd);
    offset = pathEnd + 1;
    if (!rawPath.subarray(-4).equals(Buffer.from('.png'))) continue;
    const [beforeMode, afterMode, before, after, change] = header.data;
    const reasons: Reason[] = [change === 'A' ? 'added' : change === 'D' ? 'removed' : 'modified'];
    const sources: Source[] = [];
    let path = rawPath.toString('utf8').slice(goldenRoot.length + 1, goldenRoot.length + 1 + 1024);
    try {
      const decoded = decoder.decode(rawPath);
      if (!decoded.startsWith(`${goldenRoot}/`) || !pngPath(decoded.slice(goldenRoot.length + 1))) throw new Error('Invalid diff path');
      path = decoded.slice(goldenRoot.length + 1);
      if (change !== 'A') sources.push({ role: 'Base', read: () => blob(git, beforeMode.slice(1), before) });
      if (change !== 'D') sources.push({ role: 'Head', read: () => blob(git, afterMode, after) });
    } catch { reasons.push('invalid-git-path'); }
    rows.push({ path, reasons, sources });
  }
  return { mergeBase, evidence: { status: 'complete', reason: null, rows, unseen: [] } };
};

const gateEvidence = (workspace: string, identity: Identity, gate: Outcome): Evidence => {
  if (gate === 'skipped') return unavailable('capture-not-run');
  if (gate !== 'success' && gate !== 'failure') return unavailable('checkpoint-unavailable');
  try {
    const checkpoint = checkpointSchema.parse(json(within(workspace, checkpointPath)));
    if (checkpoint.run !== identity.run || checkpoint.attempt !== identity.attempt) return unavailable('checkpoint-unavailable');
    const rows: Row[] = [];
    const records = new Map(checkpoint.records.map((record) => [record.file, record]));
    const inventory = checkpoint.inventory === null ? null : new Set(checkpoint.inventory);
    const unseen = inventory === null ? null : [...inventory].filter((file) => !records.has(file) && file !== checkpoint.active);
    const complete = checkpoint.phase === 'complete' && checkpoint.reason === null && checkpoint.active === null &&
      inventory !== null && inventory.size > 0 && inventory.size === records.size && unseen?.length === 0 &&
      [...records.values()].every((record) => record.fixture !== 'pending');
    const source = (file: string, role: Source['role'], root: string): Source => ({ role, read: () => localImage(workspace, root, file) });
    const collect = (file: string, reasons: Reason[], options: { actual: boolean; diff?: boolean; pixels?: number }) => {
      const sources = [source(file, 'Golden', goldenRoot)];
      if (options.actual) sources.push(source(file, 'Actual', `${captureRoot}/current`));
      if (options.diff) sources.push(source(file, 'Diff', `${captureRoot}/diff`));
      rows.push({ path: file, reasons, sources, ...(options.pixels === undefined ? {} : { pixels: options.pixels }) });
    };
    const probe = (file: string, root: string, missing: Reason, unreadable: Reason): Reason | null => {
      const image = localImage(workspace, root, file, true);
      if ('issue' in image) return image.issue === 'image-missing' ? missing : image.issue === 'image-unreadable' ? unreadable : image.issue;
      const bounds = readVisualReviewPngHeader(image.bytes);
      return 'issue' in bounds ? bounds.issue : null;
    };
    for (const record of records.values()) {
      const reasons: Reason[] = [];
      if (record.comparison !== 'pass') reasons.push(record.comparison);
      if (record.fixture !== 'pass') reasons.push('fixture-failed');
      if (reasons.length === 0) {
        const actual = probe(record.file, `${captureRoot}/current`, 'actual-missing', 'actual-unreadable');
        const golden = probe(record.file, goldenRoot, 'golden-missing', 'golden-unreadable');
        if (actual) reasons.push(actual);
        if (golden) reasons.push(golden);
      }
      if (reasons.length) collect(record.file, reasons, { actual: true, diff: record.comparison === 'changed',
        ...(record.comparison === 'changed' && record.countedPixels !== undefined ? { pixels: record.countedPixels } : {}) });
    }
    if (checkpoint.active && !records.has(checkpoint.active) && checkpoint.reason) {
      collect(checkpoint.active, [checkpoint.reason], { actual: checkpoint.phase === 'compare' });
    }
    for (const file of checkpoint.uncovered) collect(file, ['uncovered-golden'], { actual: false });
    return { status: complete ? 'complete' : inventory === null && rows.length === 0 ? 'unavailable' : 'partial',
      reason: complete ? null : checkpoint.reason ?? 'checkpoint-unavailable', rows, unseen };
  } catch { return unavailable('checkpoint-unavailable'); }
};

const controls = (value: string) => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) => `\\u{${char.codePointAt(0)?.toString(16)}}`);
const htmlText = (value: string) => controls(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const markdownName = (value: string) => `\` ${controls(value).replaceAll('`', 'ˋ').replaceAll('@', '＠')} \``;
const rowDescription = (row: RowLabel) => [...new Set(row.reasons)].map((reason) => messages[reason]).join(' · ') +
  (row.pixels === undefined ? '' : ` · ${row.pixels} differing pixels`);
const titles = ['Gate evidence: checked-out golden → actual', 'PR goldens: merge base → head'] as const;
const sectionStatus = (section: Section, clean: string) => section.status === 'complete' && section.total === 0 ? clean :
  `${section.status[0]?.toUpperCase()}${section.status.slice(1)}${section.reason === null ? '' : ` — ${messages[section.reason]}`}`;
const omitted = (section: Section) => `${section.rowLimit + section.byteLimit} omitted from HTML (${section.rowLimit} row limit, ${section.byteLimit} byte limit)`;
const statusFor = (index: number) => index === 0 ? 'No gate evidence rows' : 'No committed changes';
const stylesheet = `:root{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif}body{max-width:90rem;margin:auto;padding:1.5rem}header,section{margin-bottom:2.5rem}h1,h2,h3,p{overflow-wrap:anywhere}h1,h2,h3{line-height:1.2}dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:.25rem 1rem}dd{margin:0;overflow-wrap:anywhere}article{border-top:1px solid GrayText;padding:1rem 0}.images{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr));gap:1rem}figure{margin:0;min-width:0}figcaption{margin-bottom:.4rem;font-weight:600}img{width:auto;max-width:100%;height:auto;border:1px solid GrayText;vertical-align:top}code{overflow-wrap:anywhere}`;
const styleHash = createHash('sha256').update(stylesheet).digest('base64');
const evidenceGap = (role: Source['role'], reason: Reason, pr: boolean) => {
  if (!pr && reason === 'image-missing') return role === 'Actual' ? 'actual-missing' : role === 'Golden' ? 'golden-missing' : reason;
  if (!pr && reason === 'image-unreadable') return role === 'Actual' ? 'actual-unreadable' : role === 'Golden' ? 'golden-unreadable' : reason;
  return reason;
};

const renderRow = async (normalizePng: NormalizePng, row: Row, pr: boolean, deadline: number) => {
  let incomplete = row.reasons.includes('invalid-git-path');
  const blocks: string[] = [];
  for (const source of row.sources) {
    const image: Image = Date.now() >= deadline ? { issue: 'report-budget' } : await toImage(normalizePng, source.read());
    const { role } = source;
    if ('issue' in image) {
      const reason = evidenceGap(role, image.issue, pr);
      const expectedMissingGolden = reason === 'golden-missing' && row.reasons.includes('golden-missing');
      if (!row.reasons.includes(reason)) row.reasons.push(reason);
      if (!expectedMissingGolden) incomplete = true;
      blocks.push(`<figure><figcaption>${role}</figcaption><p>${htmlText(messages[reason])}</p></figure>`);
    } else {
      blocks.push(`<figure><figcaption>${role} · ${image.width} × ${image.height}</figcaption><img alt="${role} for ${htmlText(row.path)}" src="data:image/png;base64,${image.data.toString('base64')}"></figure>`);
    }
  }
  return { incomplete, html: `<article><h3>${htmlText(row.path)}</h3><p>${htmlText(rowDescription(row))}</p><div class="images">${blocks.join('')}</div></article>` };
};

const renderHtml = (state: ReportState, gate: Outcome, rows: [string[], string[]]) => {
  const i = state.identity;
  const fields = [['Pull request', `#${i.pr}`], ['Event base', i.base], ['Reviewed head', i.head], ['Captured checkout', state.capture],
    ['Merge base', state.mergeBase], ['Run / attempt', `${i.run} / ${i.attempt}`], ['Visual gate', outcomeLabels[gate]]];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'sha256-${styleHash}'; base-uri 'none'; form-action 'none'"><title>Visual Review</title><style>${stylesheet}</style></head><body><header><h1>Visual Review</h1><dl>${fields.map(([label, value]) => `<dt>${label}</dt><dd>${value === null || value === undefined ? 'Unavailable' : htmlText(value)}</dd>`).join('')}</dl></header><main>${[state.gate, state.pr].map((section, index) => `<section><h2>${titles[index]}</h2><p>${htmlText(sectionStatus(section, statusFor(index)))}. ${section.total} evidence rows; ${section.shown} shown; ${omitted(section)}.</p>${index === 0 ? `<p>${section.unseen === null ? 'Capture inventory unknown' : `${section.unseen} not captured${section.unseenNames.length ? `, including ${section.unseenNames.map((file) => `<code>${htmlText(file)}</code>`).join(', ')}` : ''}`}. See the run’s visual logs or raw visual artifact for other gate diagnostics.</p>` : '<p>See PR Files or the Before/After gallery for other committed images.</p>'}${rows[index]?.join('')}</section>`).join('')}</main></body></html>`;
};

const summarize = (evidence: Evidence): Section => {
  const unseen = evidence.unseen?.sort(byPath);
  return { status: evidence.status, reason: evidence.reason, total: evidence.rows.length, shown: 0, rowLimit: 0, byteLimit: 0,
    names: [], unseen: unseen?.length ?? null, unseenNames: unseen?.slice(0, Math.max(0, maxNames - evidence.rows.length)) ?? [] };
};

export const generateVisualReview = async (workspace: string, identity: Identity, gate: Outcome,
  options: { allowFetch?: boolean; maxRows?: number; maxBytes?: number } = {}) => {
  const normalizePng = await loadVisualReviewPngNormalizer();
  const deadline = Date.now() + 24_000;
  const git = gitAt(workspace, deadline);
  const capture = captureSha(git);
  const gateRows = gateEvidence(workspace, identity, gate);
  const { evidence: prRows, mergeBase } = committedEvidence(git, identity, options.allowFetch === true);
  const state: ReportState = { version: 1, identity, capture, mergeBase, hasReport: gateRows.rows.length + prRows.rows.length > 0,
    gate: summarize(gateRows), pr: summarize(prRows) };
  if (!state.hasReport) return { state, html: null };
  const maxRows = Math.min(maxHtmlRows, options.maxRows ?? maxHtmlRows);
  const maxBytes = Math.min(maxHtmlBytes, options.maxBytes ?? maxHtmlBytes);
  const htmlRows: [string[], string[]] = [[], []];
  let bytes = 0;
  let shown = 0;
  const sections = [{ evidence: gateRows, state: state.gate, html: htmlRows[0], pr: false }, { evidence: prRows, state: state.pr, html: htmlRows[1], pr: true }];
  const layoutBytes = Buffer.byteLength(renderHtml(state, gate, htmlRows)) + Buffer.byteLength(messages['report-budget']) * 2 + 160;
  for (const section of sections) {
    for (const [index, row] of section.evidence.rows.sort((a, b) => byPath(a.path, b.path)).entries()) {
      const result = await renderRow(normalizePng, row, section.pr, deadline);
      if (index < maxNames) section.state.names.push({ path: row.path, reasons: row.reasons, pixels: row.pixels });
      if (result.incomplete) {
        section.state.status = 'partial';
        section.state.reason ??= row.reasons.includes('report-budget') ? 'report-budget' : 'incomplete-images';
      }
      const rowBytes = Buffer.byteLength(result.html);
      if (shown >= maxRows) section.state.rowLimit += 1;
      else if (layoutBytes + bytes + rowBytes > maxBytes) section.state.byteLimit += 1;
      else {
        section.html.push(result.html);
        section.state.shown += 1;
        bytes += rowBytes;
        shown += 1;
      }
    }
  }
  const html = renderHtml(state, gate, htmlRows);
  if (Buffer.byteLength(html) > maxBytes) throw new Error('HTML exceeded the report budget');
  return { state, html };
};

const summarySection = (section: Section | undefined, index: number) => {
  const heading = `### ${titles[index]}\n\n`;
  if (!section) return `${heading}Evidence unavailable.\n\n`;
  const total = `${section.total} known evidence rows. ${omitted(section)}.`;
  const names = section.names.map((row) => `- ${markdownName(row.path)} — ${rowDescription(row)}`);
  const other = section.total > names.length ? `\n${section.total - names.length} more evidence rows not listed here.\n` : '';
  const unseen = section.unseenNames.map(markdownName).join(', ');
  const inventory = index === 0 ? section.unseen === null ? '\nCapture inventory unknown.\n' :
    `\n${section.unseen} not captured${unseen ? `, including ${unseen}` : ''}.\n` : '';
  return `${heading}${sectionStatus(section, statusFor(index))}. ${total}\n\n${names.join('\n')}\n${other}${inventory}\n`;
};

export const renderVisualReviewSummary = (identity: Identity, gate: Outcome, capture: string | null, state: ReportState | null,
  generation: Outcome, upload: Outcome, artifactId: string | undefined, skipped: string | undefined = undefined) => {
  const repo = `https://github.com/${identity.repository}`;
  const run = `${repo}/actions/runs/${identity.run}`;
  const pr = `${repo}/pull/${identity.pr}`;
  const uploaded = generation === 'success' && state?.hasReport === true && upload === 'success' && id.safeParse(artifactId).success;
  let availability = 'Unavailable — generation failed, timed out, or did not leave current-attempt evidence.';
  if (generation === 'skipped') availability = skipped === 'budget' ? 'Unavailable — job time budget too low.' : 'Unavailable — report generation was skipped.';
  if (generation === 'cancelled') availability = 'Unavailable — report generation was cancelled.';
  if (generation === 'success' && state) {
    if (uploaded) availability = `[Download visual-review-attempt-${identity.attempt}](${run}/artifacts/${artifactId}) → unzip → open \`index.html\` offline.`;
    else if (state.hasReport) availability = 'Unavailable — upload failed, timed out, or did not confirm an artifact for this attempt.';
    else availability = state.gate.status === 'complete' && state.pr.status === 'complete' ?
      'Not needed — no gate failure rows and no committed changes.' : 'No HTML uploaded — no evidence rows were available to render.';
  }
  return `## Visual Review\n\nPR #${identity.pr} · [Run ${identity.run}, attempt ${identity.attempt}](${run}/attempts/${identity.attempt})\n\nEvent base: \`${identity.base}\` · Reviewed head: \`${identity.head}\`\n\nCaptured checkout: ${capture ? `\`${capture}\`` : 'Unavailable'} · Merge base: ${state?.mergeBase ? `\`${state.mergeBase}\`` : 'Unavailable'}\n\n**Visual gate:** ${outcomeLabels[gate]}. **Offline report:** ${availability}\n\n${summarySection(state?.gate, 0)}${summarySection(state?.pr, 1)}[Run jobs and raw visual artifact](${run}) · [Current PR Files](${pr}/files) · [Conversation (Before/After gallery when present)](${pr})\n\nCompare the stamped head and attempt with the current PR and selected run. A rerun reuses its event base and head. For a newer base, use a fresh PR event; for expired or unavailable evidence, use the links above.\n`;
};

const runPrefix = (identity: Identity) => `visual-review-${identity.run}-attempt-${identity.attempt}-`;
const loadReportState = (env: NodeJS.ProcessEnv, identity: Identity, capture: string | null): ReportState | null => {
  const temp = pathEnv(env['RUNNER_TEMP']);
  const path = pathEnv(env['VISUAL_REVIEW_STATE_PATH']);
  if (!temp || !path || dirname(dirname(path)) !== temp || basename(path) !== 'state.json' || !basename(dirname(path)).startsWith(runPrefix(identity))) return null;
  try {
    const state = reportSchema.parse(json(within(temp, relative(temp, path))));
    if (Object.keys(identity).some((key) => {
      const field = identitySchema.keyof().parse(key);
      return state.identity[field] !== identity[field];
    }) || state.capture !== capture) return null;
    return state;
  } catch { return null; }
};

const main = async (command: string | undefined, env: NodeJS.ProcessEnv) => {
  if (command !== 'generate' && command !== 'summary') throw new Error('Unknown report command');
  const identity = readReviewIdentity(env);
  if (identity === null) return;
  const workspace = pathEnv(env['GITHUB_WORKSPACE']);
  const gate = outcome(env['VISUAL_REVIEW_GATE_OUTCOME']);
  if (command === 'summary') {
    const summary = pathEnv(env['GITHUB_STEP_SUMMARY']);
    if (summary === null) throw new Error('Summary destination unavailable');
    const capture = workspace === null ? null : captureSha(gitAt(workspace, Date.now() + 3000));
    const generation = outcome(env['VISUAL_REVIEW_GENERATION_OUTCOME']);
    const state = generation === 'success' ? loadReportState(env, identity, capture) : null;
    appendFileSync(summary, renderVisualReviewSummary(identity, gate, capture, state, generation, outcome(env['VISUAL_REVIEW_UPLOAD_OUTCOME']),
      env['VISUAL_REVIEW_ARTIFACT_ID'], env['VISUAL_REVIEW_GENERATION_SKIP_REASON']));
    return;
  }
  const temp = pathEnv(env['RUNNER_TEMP']);
  const output = pathEnv(env['GITHUB_OUTPUT']);
  if (workspace === null || temp === null || output === null) throw new Error('Report paths unavailable');
  const timeout = setTimeout(() => { process.exit(1); }, 29_000).unref();
  try {
    const { state, html } = await generateVisualReview(workspace, identity, gate, { allowFetch: true });
    const directory = mkdtempSync(join(temp, runPrefix(identity)));
    const statePath = join(directory, 'state.json');
    const reportPath = html === null ? '' : join(directory, 'index.html');
    if (html !== null) writeFileSync(reportPath, html, { flag: 'wx' });
    writeFileSync(statePath, JSON.stringify(state), { flag: 'wx' });
    appendFileSync(output, `state_path=${statePath}\nreport_path=${reportPath}\n`);
  } finally { clearTimeout(timeout); }
};

if (import.meta.main) {
  await main(process.argv[2], process.env).catch(() => {
    console.error('Visual Review could not complete; the visual gate conclusion is unchanged.');
    process.exitCode = 1;
  });
}
