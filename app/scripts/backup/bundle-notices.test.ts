import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { writeBackupBundleNotices } from './bundle-notices.js';

const directories: string[] = [];
type Repository = string | { url: string };

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'backup-bundle-notices-'));
  directories.push(root);
  const dist = join(root, 'dist', 'backup');
  mkdirSync(dist, { recursive: true });
  return {
    root,
    output: join(dist, 'THIRD-PARTY-NOTICES.txt'),
    install(directory: string, name: string, version: string, license: string, files: Record<string, string>, repository?: Repository) {
      const path = join(root, directory);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version, license, repository }));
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

const sourceRepository = 'https://example.com/source';
const recipient = '@aws-sdk/credential-provider-http';
const donor = '@aws-sdk/client-s3';
const recipientPath = `node_modules/${recipient}`;
const donorPath = `node_modules/${donor}`;

it('uses the named donor’s licenses but keeps each package’s own notice and produces identical bytes', () => {
  const { output, install, build } = sandbox();
  install(recipientPath, recipient, '1.0.0', 'MIT', { LICENSE: ' \n', NOTICE: 'Recipient attribution' }, ` git+${sourceRepository}.git `);
  install(donorPath, donor, '2.0.0', 'MIT', {
    COPYING: 'Donor copying terms', LICENSE: 'Donor license', NOTICE: 'Donor attribution',
  }, { url: `${sourceRepository}.git` });
  install('node_modules/@aws-sdk/alternate', '@aws-sdk/alternate', '1.0.0', 'MIT', { LICENSE: 'Unlisted license' }, sourceRepository);
  const inputs: Array<[string, number]> = [
    [`${recipientPath}/index.js`, 1], [`${donorPath}/index.js`, 1], ['node_modules/@aws-sdk/alternate/index.js', 1],
  ];
  build(inputs);
  const text = readFileSync(output);
  const entries = text.toString('utf8');
  const donorStart = entries.indexOf(`${donor}@2.0.0\n`);
  const recipientStart = entries.indexOf(`${recipient}@1.0.0\n`);
  expect(entries.slice(donorStart, recipientStart)).toContain('NOTICE:\nDonor attribution\n');
  expect(entries.slice(recipientStart)).toBe([
    `${recipient}@1.0.0`, 'License: MIT', `License text: from ${donor}@2.0.0 (same source repository ${sourceRepository})`,
    '', 'COPYING:', 'Donor copying terms', '', 'LICENSE:', 'Donor license', '', 'NOTICE:', 'Recipient attribution', '',
  ].join('\n'));
  build(inputs.reverse());
  expect(readFileSync(output)).toEqual(text);
});

it('rejects an unmapped package even when a same-license package from the same repository is bundled', () => {
  const { output, install, build } = sandbox();
  install(donorPath, donor, '2.0.0', 'MIT', { LICENSE: 'Donor license' }, sourceRepository);
  install('node_modules/unmapped', 'unmapped', '1.0.0', 'MIT', {}, sourceRepository);
  expect(() => build([[`${donorPath}/index.js`, 1], ['node_modules/unmapped/index.js', 1]]))
    .toThrow('Missing bundled license file for: unmapped@1.0.0 (MIT)');
  expect(existsSync(output)).toBe(false);
});

it.each([
  { reason: 'zero bundle bytes', bytes: 0, license: 'MIT', donorSource: sourceRepository, text: 'Donor license' },
  { reason: 'only blank license text', bytes: 1, license: 'MIT', donorSource: sourceRepository, text: ' \n' },
  { reason: 'a different repository', bytes: 1, license: 'MIT', donorSource: 'https://example.com/other', text: 'Donor license' },
  { reason: 'a different declared license', bytes: 1, license: 'Apache-2.0', donorSource: sourceRepository, text: 'Donor license' },
  { reason: 'missing repository metadata', bytes: 1, license: 'MIT', donorSource: undefined, text: 'Donor license' },
])('rejects the named donor with $reason', ({ bytes, license, donorSource, text }) => {
  const { output, install, build } = sandbox();
  install(donorPath, donor, '2.0.0', license, { LICENSE: text, NOTICE: 'Donor attribution' }, donorSource);
  install(recipientPath, recipient, '1.0.0', 'MIT', {}, sourceRepository);
  expect(() => build([[`${donorPath}/index.js`, bytes], [`${recipientPath}/index.js`, 1]]))
    .toThrow(`Invalid bundled license donor for ${recipient}@1.0.0: ${donor}`);
  expect(existsSync(output)).toBe(false);
});

it('uses a mapped package’s own license and notice files even without the named donor', () => {
  const { output, install, build } = sandbox();
  install(recipientPath, recipient, '1.0.0', 'MIT', {
    LICENSE: 'Own license', NOTICE: 'Own attribution',
  }, sourceRepository);
  build([[`${recipientPath}/index.js`, 1]]);
  const text = readFileSync(output, 'utf8');
  expect(text).toContain(`${recipient}@1.0.0\nLicense: MIT\n\nLICENSE:\nOwn license\n\nNOTICE:\nOwn attribution\n`);
  expect(text).not.toContain('License text: from');
});

it.each([{}, { 'dist/other.cjs': { inputs: { 'node_modules/other/index.js': { bytesInOutput: 1 } } } }])(
  'rejects build metadata without the runner output before writing notices', (outputs) => {
    const { root, output } = sandbox();
    writeFileSync(join(root, 'dist/backup/runner-meta.json'), JSON.stringify({ outputs }));
    expect(() => writeBackupBundleNotices(root)).toThrow('Missing backup runner output in build metadata');
    expect(existsSync(output)).toBe(false);
  },
);

it.each<{ inputs: Array<[string, number]> }>([
  { inputs: [] },
  { inputs: [['scripts/backup-runner.ts', 30], ['node_modules/omitted/index.js', 0]] },
])(
  'rejects an empty bundled package inventory before writing notices: %j', ({ inputs }) => {
    const { output, build } = sandbox();
    expect(() => build(inputs)).toThrow('Empty bundled backup package inventory');
    expect(existsSync(output)).toBe(false);
  },
);

it('fails without writing notices for absent or empty license texts', () => {
  const { output, install, build } = sandbox();
  install('node_modules/absent', 'absent', '1.0.0', 'Apache-2.0', { NOTICE: 'Copyright notice' });
  install('node_modules/empty', 'empty', '1.0.0', 'MIT', { LICENSE: ' \n' });
  expect(() => build([['node_modules/empty/index.js', 1], ['node_modules/absent/index.js', 1]]))
    .toThrow('Missing bundled license file for: absent@1.0.0 (Apache-2.0), empty@1.0.0 (MIT)');
  expect(existsSync(output)).toBe(false);
});
