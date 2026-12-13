import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { writeBackupBundleNotices } from './bundle-notices.js';

const directories: string[] = [];

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'backup-bundle-notices-'));
  directories.push(root);
  const dist = join(root, 'dist', 'backup');
  mkdirSync(dist, { recursive: true });
  return {
    root,
    output: join(dist, 'THIRD-PARTY-NOTICES.txt'),
    install(directory: string, name: string, version: string, license: string, files: Record<string, string>) {
      const path = join(root, directory);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version, license }));
      for (const [file, text] of Object.entries(files)) writeFileSync(join(path, file), text);
    },
    build(inputs: Array<[string, number]>) {
      writeFileSync(join(dist, 'runner-meta.json'), JSON.stringify({
        inputs: { 'node_modules/unused/index.js': { bytes: 42, imports: [] } },
        outputs: { 'dist/backup/runner.cjs': { inputs: Object.fromEntries(inputs.map(([file, bytesInOutput]) => [file, { bytesInOutput }])) } },
      }));
      writeBackupBundleNotices(root);
    },
  };
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

it('lists only actual contributors and preserves full license and attribution texts in sorted order', () => {
  const { root, output, install, build } = sandbox();
  const scoped = 'node_modules/.pnpm/@scope+package@2.0.0/node_modules/@scope/package';
  install(scoped, '@scope/package', '2.0.0', 'Apache-2.0', {
    'NOTICE.txt': 'Copyright notice\nSecond line\n',
    'LICENSE.md': '\nLicense paragraph one.\n\nLicense paragraph two.\n\n',
    COPYING: 'Another license',
  });
  install('node_modules/schema', 'schema', '1.0.0', 'MIT', { LICENCE: 'MIT license text\n' });
  const inputs: Array<[string, number]> = [
    ['node_modules/schema/index.js', 20],
    [`${scoped}/dist/part.js`, 10],
    [`${scoped}/dist/index.js`, 5],
    ['scripts/backup-runner.ts', 30],
    ['node_modules/omitted/index.js', 0],
  ];
  build(inputs);
  const text = readFileSync(output, 'utf8');
  expect(text).toBe([
    'Bundled npm package notices', '',
    '@scope/package@2.0.0', 'License: Apache-2.0', '',
    'COPYING:', 'Another license', '',
    'LICENSE.md:', '', 'License paragraph one.', '', 'License paragraph two.', '', '',
    'NOTICE.txt:', 'Copyright notice', 'Second line', '',
    'schema@1.0.0', 'License: MIT', '', 'LICENCE:', 'MIT license text', '',
  ].join('\n'));
  expect(text).not.toContain(root);
  build(inputs.reverse());
  expect(readFileSync(output, 'utf8')).toBe(text);
});

it('keeps distinct versions and deduplicates identical installations of the same version', () => {
  const { output, install, build } = sandbox();
  const inputs: Array<[string, number]> = [];
  for (const [directory, version] of [
    ['node_modules/dep', '2.0.0'],
    ['node_modules/parent/node_modules/dep', '1.0.0'],
    ['node_modules/.pnpm/dep@1.0.0/node_modules/dep', '1.0.0'],
  ] as const) {
    install(directory, 'dep', version, 'MIT', { LICENSE: `License text ${version}` });
    inputs.push([`${directory}/index.js`, 10]);
  }
  build(inputs);
  expect(readFileSync(output, 'utf8').match(/^dep@.*$/gmu)).toEqual(['dep@1.0.0', 'dep@2.0.0']);
});

it('fails without writing notices for absent or empty license texts', () => {
  const { output, install, build } = sandbox();
  install('node_modules/absent', 'absent', '1.0.0', 'Apache-2.0', { NOTICE: 'Copyright notice' });
  install('node_modules/empty', 'empty', '1.0.0', 'MIT', { LICENSE: ' \n' });
  expect(() => build([['node_modules/empty/index.js', 1], ['node_modules/absent/index.js', 1]]))
    .toThrow('Missing bundled license file for: absent@1.0.0 (Apache-2.0), empty@1.0.0 (MIT)');
  expect(existsSync(output)).toBe(false);
});
