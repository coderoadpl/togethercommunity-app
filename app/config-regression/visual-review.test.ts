import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import { parse } from 'parse5';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVisualReviewCheckpoint } from '../scripts/storybook-visual-review-status.js';
import { generateVisualReview, readReviewIdentity, renderVisualReviewSummary } from '../scripts/visual-review.js';

const appRoot = fileURLToPath(new URL('../', import.meta.url));
const cli = fileURLToPath(new URL('../scripts/visual-review.ts', import.meta.url));
const golden = (file: string) => `app/tasks/visual-goldens/${file}`;
const current = (file: string) => `app/out/visual/current/${file}`;
const diff = (file: string) => `app/out/visual/diff/${file}`;
const checkpoint = 'app/out/visual-review-capture.json';
const identityFields = { repository: 'example/project', pr: '7', run: '102', attempt: '2' };
const png = (width = 16, height = 16, background = '#274060') => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
type Identity = Parameters<typeof generateVisualReview>[1];
type TestRecord = { file: string; comparison: 'pass' | 'changed' | 'size-mismatch' | 'golden-missing'; countedPixels?: number; fixture?: 'pending' | 'pass' | 'failure' };
let root: string;
let fixture: string;
let base: string;

const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
const commit = (title: string, ...parents: string[]) => {
  git('add', '--all');
  return git('commit-tree', git('write-tree'), '-m', title, ...parents.flatMap((parent) => ['-p', parent]));
};
const commitBase = () => {
  base = commit('event base');
  git('update-ref', 'HEAD', base);
  return base;
};
const identity = (head = base, eventBase = base): Identity => ({ ...identityFields, base: eventBase, head });
const put = (path: string, data: Buffer | string) => {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data);
};
const stage = (phase: string, records: TestRecord[], extra: { inventory?: string[] | null; reason?: string; active?: string; uncovered?: string[]; attempt?: string } = {}) => {
  put(checkpoint, JSON.stringify({ version: 1, run: '102', attempt: extra.attempt ?? '2', phase,
    inventory: extra.inventory === undefined ? records.map((record) => record.file) : extra.inventory,
    active: extra.active ?? null, reason: extra.reason ?? null, uncovered: extra.uncovered ?? [],
    records: records.map((record) => ({ fixture: 'pass', ...record })),
  }));
};
const event = (data: Identity, headRepository = data.repository, baseRef = 'staging', baseRepository = data.repository) => {
  const path = join(fixture, 'event.json');
  writeFileSync(path, JSON.stringify({ number: Number(data.pr), pull_request: {
    base: { ref: baseRef, sha: data.base, repo: { full_name: baseRepository } },
    head: { sha: data.head, repo: { full_name: headRepository } },
  } }));
  return path;
};
const environment = (data: Identity) => ({ VISUAL_REVIEW_ENABLED: 'true', GITHUB_EVENT_NAME: 'pull_request', GITHUB_REPOSITORY: data.repository,
  GITHUB_EVENT_PATH: event(data), GITHUB_RUN_ID: data.run, GITHUB_RUN_ATTEMPT: data.attempt, GITHUB_WORKSPACE: root, RUNNER_TEMP: fixture });
const capturePng = async (file: string, width = 16, height = 16) => {
  const image = await png(width, height);
  put(golden(file), image);
  put(current(file), image);
};

beforeEach(() => {
  const out = resolve(appRoot, 'out');
  mkdirSync(out, { recursive: true });
  fixture = mkdtempSync(join(realpathSync(out), 'visual-review-fixture-'));
  root = join(fixture, 'repo');
  mkdirSync(root);
  git('init', '-q', '--template=', '--initial-branch=fixture', `--separate-git-dir=${join(fixture, 'gitdata')}`);
  base = commitBase();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(fixture, { recursive: true, force: true });
});

describe('visual review gate evidence', () => {
  it('reuses comparison facts, sizes and diff but hides passing pixel counts and fixture diagnostics', async () => {
    for (const file of ['changed.png', 'size.png', 'minor.png', 'fixture.png']) await capturePng(file);
    put(current('size.png'), await png(12, 20));
    put(diff('changed.png'), await png(16, 16, '#eb4747'));
    put('app/out/visual/measurements.json', JSON.stringify({ diagnostics: 'not-for-reporting', path: root }));
    stage('complete', [
      { file: 'minor.png', comparison: 'pass', countedPixels: 10 },
      { file: 'changed.png', comparison: 'changed', countedPixels: 11 },
      { file: 'size.png', comparison: 'size-mismatch' },
      { file: 'fixture.png', comparison: 'pass', fixture: 'failure' },
    ]);
    const { state, html } = await generateVisualReview(root, identity(), 'failure');
    expect(state.gate).toMatchObject({ status: 'complete', total: 3, unseen: 0 });
    expect(state.gate.names.map((name) => name.path)).toEqual(['changed.png', 'fixture.png', 'size.png']);
    expect(html).toContain('11 differing pixels');
    expect(html).toContain('Diff · 16 × 16');
    expect(html).toContain('Actual · 12 × 20');
    expect(html).toContain('Fixture or capture checks failed');
    expect(html).not.toContain('minor.png');
    expect(html).not.toContain('not-for-reporting');
    expect(html).not.toContain(root);
  });

  it('marks a missing required golden in preflight without inventing capture results', async () => {
    stage('preflight', [], { reason: 'golden-missing', inventory: ['later.png', 'required.png'], active: 'required.png' });
    const { state, html } = await generateVisualReview(root, identity(), 'failure');
    expect(state.gate).toMatchObject({ status: 'partial', reason: 'golden-missing', total: 1, unseen: 1, unseenNames: ['later.png'] });
    expect(html).toContain('Required golden missing');
    expect(html).not.toContain('Actual for');
  });

  it('distinguishes an uncovered golden from a failed preparation with known or unknown inventory', async () => {
    put(golden('extra.png'), await png());
    stage('preflight', [], { reason: 'uncovered-golden', inventory: ['regular.png'], uncovered: ['extra.png'] });
    const uncovered = await generateVisualReview(root, identity(), 'failure');
    expect(uncovered.state.gate).toMatchObject({ status: 'partial', total: 1, unseen: 1, names: [{ reasons: ['uncovered-golden'] }] });
    expect(uncovered.html).toContain('Golden for extra.png');
    stage('preflight', [], { reason: 'raster-pin', inventory: ['regular.png'] });
    const preparation = await generateVisualReview(root, identity(), 'failure');
    expect(preparation.state.gate).toMatchObject({ status: 'partial', reason: 'raster-pin', total: 0, unseen: 1 });
    expect(preparation.html).toBeNull();
    stage('preflight', [], { reason: 'coverage-inventory', inventory: null });
    expect((await generateVisualReview(root, identity(), 'failure')).state.gate).toMatchObject({ status: 'unavailable', unseen: null });
  });

  it('keeps prior results after abort and decodes invalid PNG separately from an interrupted capture', async () => {
    await capturePng('changed.png');
    put(diff('changed.png'), await png());
    put(golden('bad.png'), (await png()).subarray(0, 40));
    put(current('bad.png'), await png());
    const records = [{ file: 'changed.png', comparison: 'changed', countedPixels: 27 }] as const;
    const inventory = ['changed.png', 'bad.png', 'unseen.png'];
    stage('compare', [...records], { reason: 'comparison-aborted', active: 'bad.png', inventory });
    const comparison = await generateVisualReview(root, identity(), 'failure');
    expect(comparison.state.gate).toMatchObject({ status: 'partial', reason: 'comparison-aborted', unseen: 1, total: 2 });
    expect(comparison.state.gate.names[0]?.reasons).toEqual(['comparison-aborted', 'invalid-png']);
    expect(comparison.html).toContain('27 differing pixels');
    stage('capture', [...records], { reason: 'capture-failed', active: 'bad.png', inventory });
    const capture = await generateVisualReview(root, identity(), 'failure');
    expect(capture.state.gate.reason).toBe('capture-failed');
    expect(capture.html).not.toContain('Actual for bad.png');
  });

  it('marks missing actual and diff, rejects linked files and directories, and rejects stale checkpoints', async () => {
    await capturePng('missing.png');
    await capturePng('linked.png');
    await capturePng('diff.png');
    unlinkSync(join(root, current('missing.png')));
    unlinkSync(join(root, current('linked.png')));
    symlinkSync(join(root, golden('linked.png')), join(root, current('linked.png')));
    stage('complete', [{ file: 'missing.png', comparison: 'pass' }, { file: 'linked.png', comparison: 'pass' }, { file: 'diff.png', comparison: 'changed' }]);
    const result = await generateVisualReview(root, identity(), 'failure');
    expect(result.state.gate).toMatchObject({ status: 'partial', total: 3 });
    expect(result.state.gate.names).toMatchObject([{ reasons: ['changed', 'image-missing'] }, { reasons: ['actual-unreadable'] }, { reasons: ['actual-missing'] }]);
    rmSync(join(root, 'app/out/visual/current'), { recursive: true });
    symlinkSync(join(root, 'app/tasks/visual-goldens'), join(root, 'app/out/visual/current'));
    const linkedDirectory = await generateVisualReview(root, identity(), 'failure');
    expect(linkedDirectory.html).not.toContain('Actual for');
    stage('complete', [], { attempt: '1' });
    expect((await generateVisualReview(root, identity(), 'success')).state.gate.reason).toBe('checkpoint-unavailable');
    unlinkSync(join(root, checkpoint));
    expect((await generateVisualReview(root, identity(), 'skipped')).state.gate.reason).toBe('capture-not-run');
  });

  it('checkpoints comparison before fixture completion and tolerates a broken checkpoint writer', () => {
    vi.stubEnv('GITHUB_RUN_ID', '102');
    vi.stubEnv('GITHUB_RUN_ATTEMPT', '2');
    mkdirSync(join(root, 'app/out'), { recursive: true });
    const output = join(root, 'app/out/visual');
    const review = createVisualReviewCheckpoint(output, () => ['first.png', 'second.png']);
    const snapshot = () => readFileSync(join(root, checkpoint), 'utf8');
    expect(snapshot()).toContain('"inventory":["first.png","second.png"]');
    review.compare('first.png');
    expect(snapshot()).toContain('"phase":"compare"');
    review.compared('first.png', 'changed', 21);
    expect(snapshot()).toContain('"fixture":"pending"');
    review.complete();
    expect(snapshot()).not.toContain('"phase":"complete"');
    review.fixture('first.png', false);
    review.compared('second.png', 'pass', 0);
    review.fixture('second.png', false);
    review.complete();
    expect(snapshot()).toContain('"phase":"complete"');
    expect(() => {
      const broken = createVisualReviewCheckpoint(join(root, 'absent/visual'), () => ['first.png']);
      broken.compared('first.png', 'changed', 21);
      broken.fixture('first.png', false);
      broken.complete();
    }).not.toThrow();
  });
});

describe('committed visual review evidence', () => {
  it('uses the merge base and tracked head blobs, not the current checkout or base tip', async () => {
    const first = await png();
    put(golden('nested/edit.png'), first);
    put(golden('removed.png'), first);
    put(golden('move.png'), first);
    const ancestor = commitBase();
    put(golden('nested/edit.png'), await png(17, 15, '#ded458'));
    put(golden('added.png'), first);
    put(golden('nested/moved.png'), first);
    unlinkSync(join(root, golden('removed.png')));
    unlinkSync(join(root, golden('move.png')));
    put('app/tasks/visual-goldens/skip.txt', 'not an image');
    put('app/tasks/visual-goldens-elsewhere/excluded.png', first);
    const head = commit('head', ancestor);
    put(golden('nested/edit.png'), await png(11, 11));
    const eventBase = commit('independent base tip', ancestor);
    const checkout = git('commit-tree', `${head}^{tree}`, '-m', 'synthetic merge', '-p', eventBase, '-p', head);
    git('update-ref', 'HEAD', checkout);
    put(golden('nested/edit.png'), 'working tree is not evidence');
    await capturePng('pass.png');
    stage('complete', [{ file: 'pass.png', comparison: 'pass', countedPixels: 2 }]);
    const result = await generateVisualReview(root, identity(head, eventBase), 'success');
    expect(result.state).toMatchObject({ capture: checkout, mergeBase: ancestor, gate: { status: 'complete', total: 0 }, pr: { status: 'complete', total: 5 } });
    expect(result.state.pr.names.map((name) => [name.path, name.reasons])).toEqual([
      ['added.png', ['added']], ['move.png', ['removed']], ['nested/edit.png', ['modified']], ['nested/moved.png', ['added']], ['removed.png', ['removed']],
    ]);
    expect(result.html).toContain('Base · 16 × 16');
    expect(result.html).toContain('Head · 17 × 15');
    expect(result.html).not.toContain('working tree is not evidence');
    expect(result.html).not.toContain('Diff ·');
  });

  it('keeps paths with missing, invalid and nonregular blobs as partial; refuses invalid immutable refs', async () => {
    const first = await png();
    put(golden('regular.png'), first);
    put(golden('broken.png'), 'not a PNG');
    put(golden('overlarge.png'), Buffer.concat([first.subarray(0, 16), Buffer.from([0, 0, 64, 1]), first.subarray(20)]));
    symlinkSync('regular.png', join(root, golden('linked.png')));
    put(golden('missing.png'), await png(20, 20));
    const head = commit('head containing broken evidence', base);
    const missing = git('rev-parse', `${head}:${golden('missing.png')}`);
    unlinkSync(join(fixture, 'gitdata/objects', missing.slice(0, 2), missing.slice(2)));
    const { state, html } = await generateVisualReview(root, identity(head), 'skipped');
    expect(state.pr).toMatchObject({ status: 'partial', total: 5, reason: 'incomplete-images' });
    expect(state.pr.names).toMatchObject([{ reasons: ['added', 'invalid-png'] }, { reasons: ['added', 'image-unreadable'] },
      { reasons: ['added', 'image-unreadable'] }, { reasons: ['added', 'png-limit'] }, { reasons: ['added'] }]);
    expect(html).toContain('Head for regular.png');
    for (const ref of ['f'.repeat(40), 'HEAD', '--all']) {
      const result = await generateVisualReview(root, identity(ref), 'skipped');
      expect(result.state.pr).toMatchObject({ status: 'unavailable', reason: 'missing-ref' });
      expect(result.html).toBeNull();
    }
  });

  it('distinguishes shallow uncertainty, a proven shallow base and ambiguous ancestry', async () => {
    const common = base;
    const left = git('commit-tree', `${common}^{tree}`, '-m', 'left', '-p', common);
    const right = git('commit-tree', `${common}^{tree}`, '-m', 'right', '-p', common);
    const topLeft = git('commit-tree', `${common}^{tree}`, '-m', 'top-left', '-p', left, '-p', right);
    const topRight = git('commit-tree', `${common}^{tree}`, '-m', 'top-right', '-p', right, '-p', left);
    expect((await generateVisualReview(root, identity(topRight, topLeft), 'skipped')).state.pr.reason).toBe('ambiguous-merge-base');
    writeFileSync(join(fixture, 'gitdata/shallow'), `${right}\n`);
    expect((await generateVisualReview(root, identity(right, left), 'skipped')).state.pr.reason).toBe('shallow-history');
    expect((await generateVisualReview(root, identity(topRight, left), 'skipped')).state.pr.reason).toBe('shallow-history');
    writeFileSync(join(fixture, 'gitdata/shallow'), `${common}\n`);
    const proven = await generateVisualReview(root, identity(right, left), 'skipped');
    expect(proven.state.pr).toMatchObject({ status: 'complete', total: 0 });
    expect(proven.state.mergeBase).toBe(common);
    expect(proven.html).toBeNull();
  });
});

describe('report boundaries', () => {
  it('rejects forks, other base branches, other events, invalid ids and anything but exact opt-in', () => {
    const data = identity();
    const env = environment(data);
    expect(readReviewIdentity(env)).toEqual(data);
    for (const change of [{ VISUAL_REVIEW_ENABLED: 'True' }, { VISUAL_REVIEW_ENABLED: 'true\n' }, { GITHUB_EVENT_NAME: 'pull_request_target' },
      { GITHUB_EVENT_NAME: 'push' }, { GITHUB_RUN_ATTEMPT: '2\n' }, { GITHUB_REPOSITORY: 'example/elsewhere' }]) {
      expect(readReviewIdentity({ ...env, ...change })).toBeNull();
    }
    expect(readReviewIdentity({ ...env, GITHUB_EVENT_PATH: event(data, 'fork/project') })).toBeNull();
    expect(readReviewIdentity({ ...env, GITHUB_EVENT_PATH: event(data, data.repository, 'main') })).toBeNull();
    expect(readReviewIdentity({ ...env, GITHUB_EVENT_PATH: event({ ...data, head: 'not-a-sha' }) })).toBeNull();
  });

  it('escapes inert metacharacters, including NUL-safe Git paths with newlines, and serves offline PNGs only', async () => {
    const path = "nested/été <label> & \"quote\" 'mark' ` @reader ![image](address)\n\t.png";
    put(golden(path), await png());
    const data = identity(commit('head with a metacharacter filename', base));
    const { state, html } = await generateVisualReview(root, data, 'success');
    expect(state.pr.names[0]?.path).toBe(path);
    expect(html).toContain('&lt;label&gt; &amp; &quot;quote&quot; &#39;mark&#39;');
    expect(html).toContain('\\u{a}\\u{9}');
    const document = JSON.stringify(parse(html ?? ''), (key, value: unknown) => key === 'parentNode' ? undefined : value);
    expect(document).not.toMatch(/"tagName":"(?:a|script|label)"/u);
    expect(html?.match(/src="data:image\/png;base64,/gu)).toHaveLength(1);
    const style = html?.match(/<style>(.*?)<\/style>/u)?.[1];
    expect(style).toBeTruthy();
    expect(html).toContain(`default-src 'none'; img-src data:; style-src 'sha256-${createHash('sha256').update(style ?? '').digest('base64')}'`);
    const markdown = renderVisualReviewSummary(data, 'success', state.capture, state, 'success', 'failure', undefined);
    const rendered = await marked(markdown);
    expect(rendered).not.toContain('<img');
    expect(rendered).not.toContain('<label>');
    expect(rendered).not.toContain('@reader');
    expect(rendered).not.toContain('href="address"');
    expect(rendered).toContain('＠reader');
    expect(rendered).toContain('upload failed');
  });

  it('keeps the first 50 gate-first rows and 10 names per section', async () => {
    const image = await png();
    for (let index = 0; index < 55; index += 1) put(golden(`pr-${String(index).padStart(2, '0')}.png`), image);
    const data = identity(commit('head with many PNGs', base));
    await capturePng('gate.png');
    stage('complete', [{ file: 'gate.png', comparison: 'size-mismatch' }]);
    const { state, html } = await generateVisualReview(root, data, 'failure');
    expect(state.gate).toMatchObject({ shown: 1, rowLimit: 0 });
    expect(state.pr).toMatchObject({ shown: 49, rowLimit: 6, byteLimit: 0, total: 55 });
    expect(state.pr.names).toHaveLength(10);
    expect(html?.match(/<article>/gu)).toHaveLength(50);
    expect(html?.indexOf('gate.png')).toBeLessThan(html?.indexOf('pr-00.png') ?? 0);
    expect(html).not.toContain('pr-49.png');
  });

  it('counts UTF-8 bytes and Base64 overhead, then continues with a smaller row', async () => {
    const noiseImage = await sharp(randomBytes(256 * 256 * 3), { raw: { width: 256, height: 256, channels: 3 } }).png().toBuffer();
    put(golden('a-big.png'), noiseImage);
    put(golden('z-é 🟦.png'), await png());
    const data = identity(commit('head with differently sized PNGs', base));
    const cap = 4096;
    const { state, html } = await generateVisualReview(root, data, 'success', { maxBytes: cap });
    expect(Buffer.byteLength(html ?? '')).toBeLessThanOrEqual(cap);
    expect(state.pr).toMatchObject({ shown: 1, rowLimit: 0, byteLimit: 1, total: 2 });
    expect(html).not.toContain('a-big.png');
    expect(html).toContain('z-é 🟦.png');
    expect(html).toContain('1 byte limit');
  });

  it('produces no HTML on complete green/no changes, without claiming clean when no evidence exists', async () => {
    await capturePng('pass.png');
    stage('complete', [{ file: 'pass.png', comparison: 'pass', countedPixels: 10 }]);
    const clean = await generateVisualReview(root, identity(), 'success');
    expect(clean).toMatchObject({ html: null, state: { hasReport: false, gate: { status: 'complete' }, pr: { status: 'complete' } } });
    const cleanSummary = renderVisualReviewSummary(identity(), 'success', clean.state.capture, clean.state, 'success', 'skipped', undefined);
    expect(cleanSummary).toContain('No committed changes');
    expect(cleanSummary).not.toContain('Download');
    const unknown = await generateVisualReview(root, identity('d'.repeat(40)), 'skipped');
    const summary = renderVisualReviewSummary(unknown.state.identity, 'skipped', unknown.state.capture, unknown.state, 'success', 'skipped', undefined);
    expect(summary).not.toContain('No committed changes');
    expect(summary).toContain('preparation did not complete');
  });

  it('exports a fresh report path and publishes a link only after the current attempt upload confirms', async () => {
    put(golden('changed.png'), await png());
    const data = identity(commit('head that changes a golden', base));
    const env = environment(data);
    const output = join(fixture, 'output');
    const summary = join(fixture, 'summary');
    const invoke = (command: string, additions: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, [cli, command], { cwd: fixture, encoding: 'utf8',
      env: { ...process.env, ...env, VISUAL_REVIEW_GATE_OUTCOME: 'failure', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...additions },
    });
    expect(invoke('generate').status).toBe(0);
    const paths = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((line) => line.split('=')));
    const statePath = paths['state_path'];
    const reportPath = paths['report_path'];
    expect(statePath).toMatch(/visual-review-102-attempt-2-.*\/state\.json$/u);
    expect(reportPath && existsSync(reportPath)).toBe(true);
    const successEnv = { VISUAL_REVIEW_GENERATION_OUTCOME: 'success', VISUAL_REVIEW_STATE_PATH: statePath, VISUAL_REVIEW_UPLOAD_OUTCOME: 'success', VISUAL_REVIEW_ARTIFACT_ID: '88' };
    expect(invoke('summary', successEnv).status).toBe(0);
    expect(readFileSync(summary, 'utf8')).toContain('/actions/runs/102/artifacts/88');
    expect(readFileSync(summary, 'utf8')).toContain('**Visual gate:** Failed');
    for (const override of [{ VISUAL_REVIEW_UPLOAD_OUTCOME: 'failure' }, { VISUAL_REVIEW_GENERATION_OUTCOME: 'failure' },
      { VISUAL_REVIEW_ARTIFACT_ID: '88\n' }, { GITHUB_RUN_ATTEMPT: '3' }, { VISUAL_REVIEW_STATE_PATH: undefined }]) {
      writeFileSync(summary, '');
      expect(invoke('summary', { ...successEnv, ...override }).status).toBe(0);
      expect(readFileSync(summary, 'utf8')).not.toContain('/artifacts/88');
    }
    expect(invoke('generate').status).toBe(0);
    expect(readdirSync(fixture).filter((entry) => entry.startsWith('visual-review-102-attempt-2-'))).toHaveLength(2);
    writeFileSync(summary, '');
    expect(invoke('summary', { GITHUB_WORKSPACE: join(fixture, 'no-checkout'), VISUAL_REVIEW_GATE_OUTCOME: 'skipped',
      VISUAL_REVIEW_GENERATION_OUTCOME: 'skipped', VISUAL_REVIEW_GENERATION_SKIP_REASON: 'budget' }).status).toBe(0);
    expect(readFileSync(summary, 'utf8')).toContain('Captured checkout: Unavailable');
    expect(readFileSync(summary, 'utf8')).toContain('job time budget too low');
  });
});
