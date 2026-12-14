import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { imageFile, readImageArchive, type ImageFile } from './image-archive.js';
import { assertExpectedLibraryRejection, checkBackupImage, withoutReadline, type CommandRunner } from './image-build.js';
import { assertBackupRootfs, backupPrograms } from './image-policy.js';

const imageId = `sha256:${'a'.repeat(64)}`;
const containerId = 'b'.repeat(64);
const inspect = [{ Id: imageId, Architecture: 'amd64', Os: 'linux', Config: { User: '65532:65532', WorkingDir: '/work' } }];
const allowlist = 'libc6\tcopyleft\nlibreadline8\tcopyleft\n';
const guardOutput = [
  '#18 [runtime-files 7/8] RUN sh /tmp/backup-library-guard.sh /runtime /tmp/backup-library-allowlist.tsv /tmp',
  '#18 0.123 Unapproved backup library package: libreadline8',
  '#18 ERROR: process "guard" did not complete successfully: exit code: 1',
].join('\n');

function file(path: string, data = 'synthetic', overrides: Partial<ImageFile> = {}): ImageFile {
  return { path, data: Buffer.from(data), mode: 0o644, uid: 0, gid: 0, type: 'file', link: '', ...overrides };
}

function rootfs(): Map<string, ImageFile> {
  const paths = [
    'etc/passwd', 'etc/group', 'etc/ssl/certs/ca-certificates.crt', 'opt/backup/runner.cjs',
    'usr/share/licenses/NOTICE', 'usr/share/licenses/postgresql', 'usr/share/licenses/node',
    'usr/share/licenses/age', 'usr/share/licenses/age-go-modules',
    'usr/share/licenses/runner/THIRD-PARTY-NOTICES.txt', 'usr/share/licenses/SOURCES.tsv',
    'usr/share/common-licenses/GPL-2', 'usr/share/common-licenses/GPL-3',
    'usr/share/common-licenses/LGPL-2.1', 'usr/share/common-licenses/LGPL-3',
    'usr/share/licenses/base-files', 'usr/share/licenses/ca-certificates',
    'usr/share/licenses/postgresql-client-17', 'usr/share/licenses/libc6',
  ];
  const entries = [
    ...paths.map((path) => file(path)),
    ...backupPrograms.map((name) => file(`usr/local/bin/${name}`, 'synthetic executable', { mode: 0o755 })),
    file('work', '', { type: 'directory', mode: 0o755, uid: 65532, gid: 65532 }),
    file('usr/share/licenses/PACKAGES.tsv', ['base-files', 'ca-certificates', 'libc6', 'postgresql-client-17']
      .map((name) => `${name}\t1\t${name}\t1\n`).join('')),
  ];
  return new Map(entries.map((entry) => [entry.path, entry]));
}

function archive(entries: Iterable<ImageFile>): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const header = Buffer.alloc(512);
    const number = (offset: number, length: number, value: number) => header.write(`${value.toString(8).padStart(length - 1, '0')}\0`, offset);
    header.write(entry.path, 0, 100);
    number(100, 8, entry.mode);
    number(108, 8, entry.uid);
    number(116, 8, entry.gid);
    number(124, 12, entry.data.length);
    header.fill(32, 148, 156);
    header.write(entry.type === 'directory' ? '5' : entry.type === 'symlink' ? '2' : entry.type === 'hardlink' ? '1' : '0', 156);
    header.write(entry.link, 157, 100);
    header.write('ustar\0', 257);
    number(148, 8, header.reduce((sum, byte) => sum + byte, 0));
    blocks.push(header, entry.data, Buffer.alloc((512 - entry.data.length % 512) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

const policy = (files: Map<string, ImageFile>, metadata: unknown = inspect) => assertBackupRootfs(files, metadata, imageId, allowlist);

describe('backup root filesystem', () => {
  it('accepts a synthetic archive with executable programs, notices and an approved inventory', () => {
    const files = readImageArchive(archive(rootfs().values()));
    expect(policy(files)).toEqual({ files: files.size, packages: 4 });
  });

  it.each(['usr/local/bin/age', 'usr/share/licenses/NOTICE', 'usr/share/licenses/ca-certificates', 'usr/share/common-licenses/GPL-3'])(
    'rejects a missing or empty required file: %s', (path) => {
      const files = rootfs();
      files.delete(path);
      expect(() => policy(files)).toThrow('Missing image file');
      files.set(path, file(path, ''));
      expect(() => policy(files)).toThrow('Empty or non-regular');
    },
  );

  it.each(['bin/sh', 'usr/bin/apt-get', 'usr/local/bin/pnpm', 'bin/busybox'])('rejects a shell or package manager: %s', (path) => {
    const files = rootfs();
    files.set(path, file(path));
    expect(() => policy(files)).toThrow('Forbidden image program');
  });

  it('checks executable access and writable working directory for the image user', () => {
    const files = rootfs();
    files.set('usr/local/bin/node', file('usr/local/bin/node', 'binary', { mode: 0o744 }));
    expect(() => policy(files)).toThrow('not executable');
    files.set('usr/local/bin/node', file('usr/local/bin/node', 'binary', { mode: 0o755 }));
    files.set('work', file('work', '', { type: 'directory', mode: 0o755 }));
    expect(() => policy(files)).toThrow('not writable');
  });

  it.each([
    [{ ...inspect[0], Config: { User: '0:0', WorkingDir: '/work' } }],
    [{ ...inspect[0], Config: { User: '65532:65532', WorkingDir: '/' } }],
    [{ ...inspect[0], Architecture: 'arm64' }],
    [{ ...inspect[0], Id: `sha256:${'c'.repeat(64)}` }],
  ])('rejects incorrect image configuration %o', (metadata) => {
    expect(() => policy(rootfs(), [metadata])).toThrow();
  });

  it.each([
    'unapproved\t1\tunapproved\t1\n',
    'libc6\t\tlibc6\t1\n',
    'libc6\t1\tlibc6\t1\nlibc6\t1\tlibc6\t1\n',
  ])('rejects unapproved, incomplete or duplicate inventory rows', (row) => {
    const files = rootfs();
    files.set('usr/share/licenses/PACKAGES.tsv', file('usr/share/licenses/PACKAGES.tsv', row));
    expect(() => policy(files)).toThrow('inventory');
  });

  it('requires the independently expected non-library packages', () => {
    const files = rootfs();
    files.set('usr/share/licenses/PACKAGES.tsv', file('usr/share/licenses/PACKAGES.tsv', 'libc6\t1\tlibc6\t1\n'));
    expect(() => policy(files)).toThrow('Missing expected backup package');
  });
});

describe('image archive parsing', () => {
  it('resolves safe relative, absolute and hard links without extracting or executing files', () => {
    const files = readImageArchive(archive([
      file('usr/value', 'synthetic value'),
      file('usr/link', '', { type: 'symlink', link: 'value' }),
      file('absolute', '', { type: 'symlink', link: '/usr/link' }),
      file('hard', '', { type: 'hardlink', link: 'usr/value' }),
    ]));
    for (const path of ['usr/link', 'absolute', 'hard']) expect(imageFile(files, path).data.toString()).toBe('synthetic value');
  });

  it('reads a local PAX path without extracting a long filename', () => {
    const path = `usr/${'x'.repeat(120)}`;
    const value = `path=${path}\n`;
    let length = value.length + 2;
    while (`${length} ${value}`.length !== length) length = `${length} ${value}`.length;
    const data = archive([file('PaxHeader', `${length} ${value}`), file('short', 'synthetic')]);
    const header = data.subarray(0, 512);
    header[156] = 120;
    header.fill(32, 148, 156);
    header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(7, '0')}\0`, 148);
    expect(readImageArchive(data).get(path)?.data.toString()).toBe('synthetic');
  });

  it.each(['../outside', '/absolute', 'usr/../outside'])('rejects unsafe archive path %s', (path) => {
    expect(() => readImageArchive(archive([file(path)]))).toThrow('Unsafe image archive path');
  });

  it('rejects duplicate entries, truncated data and corrupted headers', () => {
    expect(() => readImageArchive(archive([file('same'), file('same')]))).toThrow('Duplicate');
    expect(() => readImageArchive(archive([file('large', 'x'.repeat(600))]).subarray(0, 600))).toThrow('Truncated');
    const corrupted = archive([file('value')]);
    corrupted[0] = 0;
    expect(() => readImageArchive(corrupted)).toThrow('checksum');
  });

  it.each(['../../outside', 'loop'])('rejects escaping and cyclic links: %s', (link) => {
    const files = readImageArchive(archive([file('loop', '', { type: 'symlink', link })]));
    expect(() => imageFile(files, 'loop')).toThrow();
  });
});

describe('negative backup build', () => {
  it('removes just one approved line without changing the source input', () => {
    expect(withoutReadline(allowlist)).toBe('libc6\tcopyleft\n');
    expect(allowlist).toContain('libreadline8\tcopyleft\n');
    expect(() => withoutReadline('libc6\tcopyleft\n')).toThrow('exactly one');
  });

  it('requires a nonzero exit and the exact message and failure of the guard build step', () => {
    expect(() => assertExpectedLibraryRejection({ status: 1, stdout: '', stderr: guardOutput })).not.toThrow();
  });

  it.each([
    { status: 0, stdout: '', stderr: guardOutput },
    { status: null, stdout: '', stderr: guardOutput },
    { status: 1, stdout: '', stderr: 'network unavailable' },
    { status: 1, stdout: '', stderr: guardOutput.replace('libreadline8', 'different-library') },
    { status: 1, stdout: '', stderr: guardOutput.replace('[runtime-files 7/8]', '[builder 7/8]') },
    { status: 1, stdout: '', stderr: guardOutput.replace('#18 0.123', '#19 0.123') },
    { status: 1, stdout: '', stderr: guardOutput.replace('#18 ERROR:', '#19 ERROR:') },
  ])('rejects success, timeout and unrelated build failures', (result) => {
    expect(() => assertExpectedLibraryRejection(result)).toThrow('expected guard');
  });
});

function simulatedCheck(failure?: 'engine' | 'build' | 'version' | 'timeout' | 'negative') {
  const app = mkdtempSync(join(tmpdir(), 'backup-image-input-'));
  const dockerfile = join(app, 'backup.Dockerfile');
  const source = 'FROM synthetic AS builder\nFROM scratch\n';
  writeFileSync(dockerfile, source);
  writeFileSync(join(app, 'backup-image-libraries.tsv'), allowlist);
  const calls: string[][] = [];
  const timeouts: number[] = [];
  const run: CommandRunner = (args, timeout) => {
    calls.push(args);
    timeouts.push(timeout);
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    if (failure === 'engine') return { status: null, stdout: '', stderr: 'docker is not installed' };
    if (args.includes('--iidfile')) {
      if (failure === 'build') return { status: 1, stdout: '', stderr: 'build failed' };
      writeFileSync(args[args.indexOf('--iidfile') + 1] ?? '', imageId);
    }
    if (args[0] === 'image') return ok(JSON.stringify(inspect));
    if (args[0] === 'create') return ok(containerId);
    if (args[0] === 'export') writeFileSync(args[2] ?? '', archive(rootfs().values()));
    if (args[0] === 'run' && args.includes('--version')) {
      if (failure === 'timeout') return { status: null, stdout: '', stderr: 'timed out' };
      return ok(failure === 'version' ? 'no version' : 'synthetic v1.2.3');
    }
    if (args.includes('--target')) {
      const mutant = args.at(-1) ?? '';
      expect(readFileSync(join(mutant, 'backup-image-libraries.tsv'), 'utf8')).toBe('libc6\tcopyleft\n');
      expect(readFileSync(dockerfile, 'utf8')).toBe(source);
      return { status: failure === 'negative' ? 0 : 1, stdout: '', stderr: guardOutput };
    }
    return ok();
  };
  try {
    const report = checkBackupImage(run, app, dockerfile);
    expect(readFileSync(join(app, 'backup-image-libraries.tsv'), 'utf8')).toBe(allowlist);
    return { calls, timeouts, report };
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
}

describe('backup image driver', () => {
  it('uses one loaded amd64 image ID for export and all bounded offline probes, without publishing', () => {
    const { calls, timeouts, report } = simulatedCheck();
    const builds = calls.filter((args) => args[0] === 'buildx' && args[1] === 'build');
    expect(builds).toHaveLength(2);
    expect(builds[0]).toContain('--load');
    expect(builds[0]).toContain('linux/amd64');
    expect(builds[1]).toContain('runtime-files');
    expect(calls.flat()).not.toContain('--push');
    expect(calls.flat()).not.toContain('--no-cache');
    const probes = calls.filter((args) => args[0] === 'run');
    expect(probes).toHaveLength(5);
    for (const args of probes) {
      expect(args).toContain(imageId);
      expect(args).toContain('none');
      expect(args).toContain('--cap-drop');
      expect(args).not.toContain('--user');
    }
    for (const args of probes.slice(0, 4)) expect(args).toContain('--read-only');
    expect(probes[4]).not.toContain('--read-only');
    expect(probes[4]).not.toContain('--tmpfs');
    expect(calls.filter((args) => args[0] === 'rm')).toHaveLength(6);
    expect(timeouts.every((timeout) => timeout > 0 && timeout <= 20 * 60_000)).toBe(true);
    expect(report).toContain(imageId);
    expect(report).toContain('Inventory SHA-256:');
    expect(report).toContain('expected rejection');
  });

  it.each(['engine', 'build', 'version', 'timeout', 'negative'] as const)('fails closed on %s failure', (failure) => {
    expect(() => simulatedCheck(failure)).toThrow();
  });
});
