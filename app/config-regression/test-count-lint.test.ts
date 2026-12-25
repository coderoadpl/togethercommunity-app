import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { collectTestCountProblems } from '../scripts/test-count-lint.js';

const readmePath = 'app/README.md';
const appRoot = join(import.meta.dirname, '..');
const readme = readFileSync(join(appRoot, 'README.md'), 'utf8');
const scratchRepositories: string[] = [];

const scratchCheckoutWith = (markdownName: string, content: string): string => {
  const root = mkdtempSync(join(tmpdir(), 'test-count-lint-'));
  scratchRepositories.push(root);
  mkdirSync(join(root, 'app'));
  for (const entry of readdirSync(appRoot)) {
    if (entry !== 'scripts') symlinkSync(join(appRoot, entry), join(root, 'app', entry));
  }
  cpSync(join(appRoot, 'scripts'), join(root, 'app', 'scripts'), { recursive: true });
  writeFileSync(join(root, markdownName), content);
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  return root;
};

afterEach(() => {
  for (const root of scratchRepositories.splice(0)) rmSync(root, { recursive: true, force: true });
});

const lint = (content: string, rel = 'app/docs/guide.md') =>
  collectTestCountProblems(new Map([[rel, content]]));

describe('test count lint', () => {
  it('finds the listing command and no stored count in the README', () => {
    expect(readme).toContain('`pnpm exec vitest list --filesOnly`');
    expect(collectTestCountProblems(new Map([[readmePath, readme]]))).toEqual([]);
  });

  it.each(['app/README.md', 'app/tasks/plan.md'])('refuses a count token in %s whatever number it holds', (rel) => {
    expect(lint('The projects discover <!--count:test-files-->12<!--/count-->\ntest files.', rel)).toEqual([
      `[count] ${rel} stores a number in count:test-files; name the command that prints it instead`,
    ]);
  });

  it('reports a stored count through the doc-lint script', { timeout: 30_000 }, () => {
    const root = scratchCheckoutWith('guide.md', '<!--count:test-files-->12<!--/count-->\n\nThis adds 2 test files.\n');
    const { stderr } = spawnSync(
      process.execPath,
      ['--import', 'tsx', join(root, 'app', 'scripts', 'doc-lint.ts')],
      { cwd: appRoot, encoding: 'utf8' },
    );
    expect(stderr).toContain('[count] guide.md stores a number in count:test-files');
    expect(stderr).toContain('[count] guide.md states a number of test files; leave the number out');
  });

  it('refuses a count token of any other name', () => {
    expect(lint('<!--count:routes-->12<!--/count--> routes')).toEqual([
      expect.stringContaining('stores a number in count:routes'),
    ]);
  });

  it.each(['12 test files', '1 test file', '12\ntest files'])('refuses the plain claim %j', (claim) => {
    expect(lint(`The projects discover ${claim}.`)).toEqual([
      expect.stringContaining('[count] app/docs/guide.md states a number of test files; leave the number out'),
    ]);
  });

  it('accepts a plain count in a dated task document', () => {
    expect(lint('This step added 12 test files.', 'app/tasks/plan.md')).toEqual([]);
  });
});
