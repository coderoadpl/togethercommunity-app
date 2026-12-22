import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { lintTenantNeutrality, parseAllowlist, scanFile } from '../scripts/tenant-neutral-lint.js';

const root = join(import.meta.dirname, '..', '..');

const scratchRepositories: string[] = [];

const scratchRepository = (files: Record<string, string>): string => {
  const directory = mkdtempSync(join(tmpdir(), 'tenant-neutral-lint-'));
  scratchRepositories.push(directory);
  execFileSync('git', ['init', '--quiet'], { cwd: directory });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(directory, name), content);
  return directory;
};

afterEach(() => {
  for (const directory of scratchRepositories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('tenant-neutral lint', () => {
  it('reports a tenant name, domain, legacy path shape, course title, and legacy slug', () => {
    const source = [
      'const host = "course.coderoad.pl";',
      'const legacy = "/courses/656b8fa6e74246956889b096/modules/65a52510b5bd26b9d2ab3aa1";',
      'const title = "Course front-end od A do Z";',
      'const bundle = "akademia-samouka";',
    ].join('\n');

    expect(scanFile('probe.ts', source).map((finding) => `${finding.rule}:${finding.line}`)).toEqual([
      'tenant name:1',
      'tenant domain:1',
      'legacy path shape:2',
      'tenant course title:3',
      'legacy tenant slug:4',
    ]);
  });

  it('accepts the organisation name and the platform course routes', () => {
    const source = [
      'https://github.com/coderoadpl/togethercommunity-app',
      "const route = '/panel/courses/$courseId/modules/new';",
      "const member = '/my/courses/course-1/lessons/lesson-1';",
    ].join('\n');

    expect(scanFile('probe.ts', source)).toEqual([]);
  });

  it('reads an allowlist entry with its justification', () => {
    expect(parseAllowlist('# comment\n\nSECURITY.md # licence contact\n')).toEqual([
      { file: 'SECURITY.md', justification: 'licence contact' },
    ]);
  });

  it('keeps the repository free of tenant references', () => {
    expect(lintTenantNeutrality(root)).toEqual([]);
  });

  it('skips a file that is removed after the listing and still scans the rest', () => {
    const repository = scratchRepository({
      'a-kept.ts': 'const first = "/courses/first/modules/intro";\n',
      'b-export.csv': 'email\n',
      'c-kept.ts': 'const second = "/courses/second/modules/intro";\n',
    });
    const readWhileTheExportIsRemoved = (path: string): string => {
      rmSync(join(repository, 'b-export.csv'), { force: true });
      return readFileSync(path, 'utf8');
    };

    expect(lintTenantNeutrality(repository, readWhileTheExportIsRemoved)).toEqual([
      '[tenant-neutral] a-kept.ts:1 legacy path shape "/courses/first/modules/"',
      '[tenant-neutral] c-kept.ts:1 legacy path shape "/courses/second/modules/"',
    ]);
  });

  it('skips a tracked file that is missing from the working tree', () => {
    const repository = scratchRepository({ 'a-kept.ts': 'const a = 1;\n', 'b-export.csv': 'email\n' });
    execFileSync('git', ['add', 'b-export.csv'], { cwd: repository });
    rmSync(join(repository, 'b-export.csv'));

    expect(lintTenantNeutrality(repository)).toEqual([]);
  });

  it('still fails on a listed file it cannot read for another reason', () => {
    const repository = scratchRepository({ 'a-kept.ts': 'const a = 1;\n' });
    const refuseToRead = (): string => {
      throw new Error('permission denied');
    };

    expect(() => lintTenantNeutrality(repository, refuseToRead)).toThrow('permission denied');
  });
});
