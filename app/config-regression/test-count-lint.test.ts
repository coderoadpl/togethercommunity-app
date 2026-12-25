import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { collectTestCountProblems } from '../scripts/test-count-lint.js';

const readmePath = 'app/README.md';
const readme = readFileSync(join(import.meta.dirname, '..', 'README.md'), 'utf8');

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

  it('refuses a count token of any other name', () => {
    expect(lint('<!--count:routes-->12<!--/count--> routes')).toEqual([
      expect.stringContaining('stores a number in count:routes'),
    ]);
  });

  it.each(['12 test files', '1 test file', '12\ntest files'])('refuses the plain claim %j', (claim) => {
    expect(lint(`The projects discover ${claim}.`)).toEqual([
      expect.stringContaining('[count] app/docs/guide.md states a numeric test count'),
    ]);
  });

  it('accepts a plain count in a dated task document', () => {
    expect(lint('This step added 12 test files.', 'app/tasks/plan.md')).toEqual([]);
  });
});
