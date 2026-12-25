import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { baseImageRegistryFailure, pinnedBaseImages, registryWaitSeconds } from './base-image-registry.js';
import { imageFile, readImageArchive, type ImageFile } from './image-archive.js';
import { assertExpectedLibraryRejection, checkBackupImage, withoutReadline, type CommandResult, type CommandRunner } from './image-build.js';
import { assertBackupRootfs, backupPrograms } from './image-policy.js';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawnSync: spawn }));

const imageId = `sha256:${'a'.repeat(64)}`;
const buildDigest = `sha256:${'c'.repeat(64)}`;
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

  it.each([0o4755, 0o2755])('rejects setuid or setgid modes preserved by the archive reader: %o', (mode) => {
    const files = rootfs();
    const path = 'usr/local/bin/node';
    files.set(path, file(path, 'synthetic executable', { mode }));
    expect(() => policy(readImageArchive(archive(files.values())))).toThrow(`Setuid or setgid image entry: ${path}`);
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
  it.each([
    { status: 1, stdout: 'synthetic build stdout', stderr: 'synthetic registry failure' },
    { status: null, stdout: 'synthetic build stdout', stderr: 'synthetic build tail\nspawnSync docker ETIMEDOUT' },
  ])('keeps bounded diagnostics for an unexpected build failure: $status', (result) => {
    try {
      assertExpectedLibraryRejection({ ...result, stderr: `${'x'.repeat(5000)}${result.stderr}` });
      expect.unreachable('Expected the negative build to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      if (!(error instanceof Error)) throw error;
      expect(error.message).toContain(`exit status ${String(result.status)}`);
      expect(error.message).toContain(result.stderr);
      expect(error.message).not.toContain('x'.repeat(4001));
      expect(error.message.length).toBeLessThan(4200);
    }
  });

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

const slimBase = `registry.example/library/node:24-slim@sha256:${'d'.repeat(64)}`;
const runtimeBase = `registry.example/library/postgres:17@sha256:${'e'.repeat(64)}`;
const throttledBuild: CommandResult = {
  status: 1,
  stdout: '',
  stderr: [
    `#4 [internal] load metadata for ${slimBase}`,
    `#4 ERROR: failed to copy: httpReadSeeker: failed open: unexpected status from GET request to https://registry.example/v2/library/node/manifests/sha256:${'f'.repeat(64)}: 429 Too Many Requests`,
    'toomanyrequests: Rate exceeded',
    '',
    `#6 [internal] load metadata for ${runtimeBase}`,
    '#6 CANCELED',
    '------',
    ` > [internal] load metadata for ${slimBase}:`,
    '------',
    `ERROR: failed to build: failed to solve: ${slimBase}: failed to resolve source metadata for ${slimBase}: 429 Too Many Requests`,
    'toomanyrequests: Rate exceeded',
  ].join('\n'),
};

function simulatedCheck(failure?: 'engine' | 'build' | 'version' | 'timeout' | 'negative' | 'inspect', options: {
  calls?: string[][];
  cleanupFailure?: 'status' | 'throw';
  loadResults?: CommandResult[];
  negativeResults?: CommandResult[];
  waits?: { sleeps: number[]; lines: string[] };
} = {}) {
  const app = mkdtempSync(join(tmpdir(), 'backup-image-input-'));
  const dockerfile = join(app, 'backup.Dockerfile');
  const source = `FROM synthetic AS builder\nFROM ${slimBase} AS node\nFROM ${runtimeBase} AS runtime-files\nFROM scratch\n`;
  const waits = options.waits ?? recordedWaits();
  writeFileSync(dockerfile, source);
  writeFileSync(join(app, 'backup-image-libraries.tsv'), allowlist);
  const calls = options.calls ?? [];
  const timeouts: number[] = [];
  const run: CommandRunner = (args, timeout) => {
    calls.push(args);
    timeouts.push(timeout);
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    if (failure === 'engine') return { status: null, stdout: '', stderr: 'docker is not installed' };
    if (args[0] === 'rm' || (args[0] === 'image' && args[1] === 'rm')) {
      if (options.cleanupFailure === 'throw') throw new Error('cleanup failed');
      if (options.cleanupFailure === 'status') return { status: 1, stdout: '', stderr: 'cleanup failed' };
      return ok();
    }
    if (args.includes('--load')) {
      const scripted = options.loadResults?.shift();
      if (scripted !== undefined) return scripted;
      if (failure === 'build') return { status: 1, stdout: 'synthetic build output', stderr: 'build failed' };
      return ok(buildDigest);
    }
    if (args[0] === 'image' && args[1] === 'inspect') {
      return ok(JSON.stringify(failure === 'inspect' ? [{ ...inspect[0], Id: 'invalid' }] : inspect));
    }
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
      const scripted = options.negativeResults?.shift();
      if (scripted !== undefined) return scripted;
      return { status: failure === 'negative' ? 0 : 1, stdout: '', stderr: guardOutput };
    }
    return ok();
  };
  try {
    const report = checkBackupImage(run, app, dockerfile, {
      sleep: (milliseconds) => waits.sleeps.push(milliseconds),
      log: (line) => waits.lines.push(line),
    });
    expect(readFileSync(join(app, 'backup-image-libraries.tsv'), 'utf8')).toBe(allowlist);
    return { calls, timeouts, report };
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
}

describe('backup image driver', () => {
  it.each(['dockerfile', 'allowlist'] as const)('does not create temporary output before reading the %s input', (missing) => {
    const app = mkdtempSync(join(tmpdir(), 'backup-image-input-'));
    const dockerfile = join(app, 'backup.Dockerfile');
    const temporaryDirectories = () => readdirSync(tmpdir()).filter((name) => name.startsWith('backup-image-ci-')).sort();
    const before = temporaryDirectories();
    if (missing === 'allowlist') writeFileSync(dockerfile, 'FROM synthetic AS builder\nFROM scratch\n');
    const run = vi.fn<CommandRunner>();
    try {
      expect(() => checkBackupImage(run, app, dockerfile)).toThrow('ENOENT');
      expect(run).not.toHaveBeenCalled();
      expect(temporaryDirectories()).toEqual(before);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it('uses one loaded amd64 image ID for export and all bounded offline probes, without publishing', () => {
    const { calls, timeouts, report } = simulatedCheck();
    const builds = calls.filter((args) => args[0] === 'buildx' && args[1] === 'build');
    expect(builds).toHaveLength(2);
    expect(builds[0]).toContain('--load');
    expect(builds[0]).toContain('linux/amd64');
    expect(builds[1]).toContain('runtime-files');
    expect(calls.flat()).not.toContain('--push');
    expect(calls.flat()).not.toContain('--no-cache');
    expect(calls.flat()).not.toContain('--iidfile');
    const tag = builds[0]?.[(builds[0]?.indexOf('--tag') ?? -1) + 1];
    expect(tag).toMatch(/^backup-image-ci:[a-f0-9-]{36}$/u);
    expect(calls).toContainEqual(['image', 'inspect', tag]);
    expect(calls).toContainEqual(['create', '--network', 'none', imageId]);
    expect(calls.at(-1)).toEqual(['image', 'rm', tag]);
    expect(calls.flat()).not.toContain(buildDigest);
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

  it.each([
    ['engine', 'Docker version failed: exit status null\n\ndocker is not installed'],
    ['build', 'Docker buildx failed: exit status 1\nsynthetic build output\nbuild failed'],
    ['version', 'Backup program did not print a version: node'],
    ['timeout', 'Docker run failed: exit status null\n\ntimed out'],
    ['negative', 'Negative backup build did not fail at the expected guard'],
  ] as const)('fails closed on %s failure', (failure, message) => {
    expect(() => simulatedCheck(failure)).toThrow(message);
  });

  it('rejects an invalid inspected digest before creating any container', () => {
    const calls: string[][] = [];
    expect(() => simulatedCheck('inspect', { calls })).toThrow('Invalid');
    expect(calls.some((args) => args[0] === 'create' || args[0] === 'run')).toBe(false);
  });

  it.each(['status', 'throw'] as const)('preserves the original probe error when cleanup fails by %s', (cleanupFailure) => {
    const calls: string[][] = [];
    expect(() => simulatedCheck('timeout', { calls, cleanupFailure })).toThrow('Docker run failed: exit status null\n\ntimed out');
    expect(calls.filter((args) => args[0] === 'rm')).toHaveLength(2);
    expect(calls.at(-1)?.slice(0, 2)).toEqual(['image', 'rm']);
    expect(() => simulatedCheck(undefined, { cleanupFailure })).not.toThrow();
  });

  it.each(['version', 'negative'] as const)('removes only its own unique tag after %s failure and after containers', (failure) => {
    const calls: string[][] = [];
    expect(() => simulatedCheck(failure, { calls })).toThrow(failure === 'version' ? 'did not print a version' : 'expected guard');
    const build = calls.find((args) => args.includes('--load')) ?? [];
    const tag = build[build.indexOf('--tag') + 1];
    expect(calls.at(-1)).toEqual(['image', 'rm', tag]);
    expect(calls.at(-2)).toEqual(['rm', '--force', containerId]);
    expect(calls.filter((args) => args[0] === 'image' && args[1] === 'rm')).toHaveLength(1);
  });

  it('does not remove an image before this invocation attempts its build', () => {
    const calls: string[][] = [];
    expect(() => simulatedCheck('engine', { calls })).toThrow('docker is not installed');
    expect(calls.some((args) => args[0] === 'image' && args[1] === 'rm')).toBe(false);
  });

  it('uses a different tag for each invocation', () => {
    const first = simulatedCheck().calls.at(-1)?.at(-1);
    const second = simulatedCheck().calls.at(-1)?.at(-1);
    expect(first).not.toBe(second);
  });

  it('retains captured logs and the spawn error on timeout, with bounded diagnostics', async () => {
    spawn.mockImplementation((_command: string, args: string[]) => args.includes('--load')
      ? { status: null, stdout: 'synthetic stdout', stderr: `${'x'.repeat(5000)}synthetic build tail`, error: new Error('spawnSync docker ETIMEDOUT') }
      : { status: 0, stdout: '', stderr: '' });
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const exitCode = process.exitCode;
    try {
      await import('../backup-image-ci.js');
      expect(process.exitCode).toBe(1);
      const output = write.mock.calls.flat().join('');
      expect(output).toContain('exit status null');
      expect(output).toContain('synthetic build tail\nspawnSync docker ETIMEDOUT');
      expect(output).not.toContain('x'.repeat(4001));
    } finally {
      process.exitCode = exitCode;
      write.mockRestore();
      spawn.mockReset();
    }
  });
});

function recordedWaits(): { sleeps: number[]; lines: string[] } {
  return { sleeps: [], lines: [] };
}

describe('base image registry waits', () => {
  const pinned = [slimBase, runtimeBase];
  const buildStepFailure: CommandResult = {
    status: 1,
    stdout: '',
    stderr: [
      `#4 [internal] load metadata for ${slimBase}`,
      '#4 DONE 0.5s',
      '#9 [builder 3/5] RUN curl --fail https://registry.example/archive.tar.gz',
      '#9 1.234 curl: (22) The requested URL returned error: 429 Too Many Requests',
      '#9 ERROR: process "/bin/sh -c curl" did not complete successfully: exit code: 22',
    ].join('\n'),
  };

  it('waits for a throttled base image lookup and then passes with the same build command', () => {
    const calls: string[][] = [];
    const waits = recordedWaits();
    const { report } = simulatedCheck(undefined, { calls, waits, loadResults: [throttledBuild] });
    const loads = calls.filter((args) => args.includes('--load'));
    expect(loads).toHaveLength(2);
    expect(loads[1]).toEqual(loads[0]);
    expect(waits.sleeps).toEqual([registryWaitSeconds[0] * 1000]);
    expect(waits.lines).toEqual([expect.stringContaining(
      `Base image registry wait 1 of 5: image build attempt 1 could not resolve or pull ${slimBase}; registry answer: `,
    )]);
    expect(waits.lines[0]).toContain('429 Too Many Requests | toomanyrequests: Rate exceeded; retrying in 10 s');
    expect(report).toContain('expected rejection');
  });

  it('fails with the registry answer once the bounded waits are used up', () => {
    const calls: string[][] = [];
    const waits = recordedWaits();
    const loadResults = Array.from({ length: registryWaitSeconds.length + 2 }, () => throttledBuild);
    expect(() => simulatedCheck(undefined, { calls, waits, loadResults }))
      .toThrow(`Base image registry did not serve ${slimBase} within 5 waits (270 s); last registry answer: `
        + `failed to copy: httpReadSeeker: failed open: unexpected status from GET request to https://registry.example/v2/library/node/manifests/sha256:${'f'.repeat(64)}: `
        + '429 Too Many Requests | toomanyrequests: Rate exceeded; image build attempt 6, exit status 1');
    expect(calls.filter((args) => args.includes('--load'))).toHaveLength(registryWaitSeconds.length + 1);
    expect(waits.sleeps).toEqual(registryWaitSeconds.map((seconds) => seconds * 1000));
    expect(waits.lines.map((line) => /wait (\d) of 5: image build attempt (\d)/u.exec(line)?.slice(1))).toEqual(
      registryWaitSeconds.map((_, index) => [String(index + 1), String(index + 1)]),
    );
    expect(calls.some((args) => args.includes('--target'))).toBe(false);
  });

  it('shares one wait budget between the image build and the negative build', () => {
    const calls: string[][] = [];
    const waits = recordedWaits();
    const loadResults = Array.from({ length: 3 }, () => throttledBuild);
    const negativeResults = Array.from({ length: 3 }, () => throttledBuild);
    expect(() => simulatedCheck(undefined, { calls, waits, loadResults, negativeResults }))
      .toThrow('within 5 waits (270 s); last registry answer: ');
    expect(waits.sleeps).toHaveLength(registryWaitSeconds.length);
    expect(waits.lines.at(-1)).toContain('wait 5 of 5: negative build attempt 2');
  });

  it.each([
    ['a failed build step', { status: 1, stdout: 'synthetic build output', stderr: 'build failed' }],
    ['a failed build step that saw a throttling answer', buildStepFailure],
    ['a base image that the registry does not have', {
      status: 1, stdout: '', stderr: `#4 [internal] load metadata for ${slimBase}\n#4 ERROR: ${slimBase}: not found\n`,
    }],
    ['a timed-out build', { ...throttledBuild, status: null }],
  ])('fails at once without another attempt on %s', (_name, result) => {
    const calls: string[][] = [];
    const waits = recordedWaits();
    expect(() => simulatedCheck(undefined, { calls, waits, loadResults: [result] }))
      .toThrow(`Docker buildx failed: exit status ${String(result.status)}\n`);
    expect(calls.filter((args) => args.includes('--load'))).toHaveLength(1);
    expect(waits).toEqual({ sleeps: [], lines: [] });
  });

  it('keeps the negative build verdict on its first rejection', () => {
    const calls: string[][] = [];
    const waits = recordedWaits();
    expect(() => simulatedCheck(undefined, { calls, waits, negativeResults: [buildStepFailure] })).toThrow('expected guard');
    expect(calls.filter((args) => args.includes('--target'))).toHaveLength(1);
    expect(waits.sleeps).toEqual([]);
  });

  it('recognises only transient answers on base image steps of pinned references', () => {
    const layerPull = (answer: string, reference = runtimeBase): CommandResult => ({
      status: 1, stdout: '', stderr: `#7 [runtime-files 1/9] FROM ${reference}\n#7 resolve ${reference} done\n#7 ERROR: failed to copy: ${answer}\n`,
    });
    expect(baseImageRegistryFailure(layerPull('read tcp: read: connection reset by peer'), pinned))
      .toEqual({ reference: runtimeBase, answer: 'failed to copy: read tcp: read: connection reset by peer' });
    expect(baseImageRegistryFailure(layerPull('httpReadSeeker: 503 Service Unavailable'), pinned)?.reference).toBe(runtimeBase);
    expect(baseImageRegistryFailure({
      status: 1, stdout: '', stderr: '#3 [auth] library/postgres:pull token for registry.example\n#3 ERROR: unexpected status: 502 Bad Gateway\n',
    }, pinned)?.reference).toBe('[auth] library/postgres:pull token for registry.example');
    expect(baseImageRegistryFailure(layerPull('httpReadSeeker: 401 Unauthorized'), pinned)).toBeUndefined();
    expect(baseImageRegistryFailure(layerPull('429 Too Many Requests', 'registry.example/unpinned:latest'), pinned)).toBeUndefined();
    expect(baseImageRegistryFailure({ ...throttledBuild, stderr: `${throttledBuild.stderr}\n${buildStepFailure.stderr}` }, pinned)).toBeUndefined();
    expect(baseImageRegistryFailure({ ...throttledBuild, status: 0 }, pinned)).toBeUndefined();
  });

  it('reads the pinned base images of the release Dockerfile', () => {
    const images = pinnedBaseImages(readFileSync(join(import.meta.dirname, '..', '..', '..', 'deploy', 'backup.Dockerfile'), 'utf8'));
    expect(images).toHaveLength(4);
    for (const image of images) expect(image).toMatch(/^(?:public\.ecr\.aws|docker\.io)\/\S+@sha256:[a-f0-9]{64}$/u);
  });
});
