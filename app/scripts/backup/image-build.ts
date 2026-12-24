import { createHash, randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { blockingSleep, pinnedBaseImages, registryWaiter, type RegistryWaitOptions } from './base-image-registry.js';
import { readImageArchive } from './image-archive.js';
import { assertBackupBuilderCertificatePolicy, assertBackupRootfs, backupPrograms, inspectedBackupImageId } from './image-policy.js';

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (args: string[], timeoutMs: number) => CommandResult;

function diagnostics(result: CommandResult): string {
  return `exit status ${String(result.status)}\n${`${result.stdout}\n${result.stderr}`.slice(-4000)}`;
}

function checked(run: CommandRunner, args: string[], timeoutMs: number): string {
  const result = run(args, timeoutMs);
  if (result.status !== 0) throw new Error(`Docker ${args[0] ?? 'command'} failed: ${diagnostics(result)}`);
  return result.stdout;
}

function bestEffort(cleanup: () => unknown): void {
  try {
    cleanup();
  } catch {
    return;
  }
}

export function assertExpectedLibraryRejection(result: CommandResult): void {
  const output = `${result.stdout}\n${result.stderr}`;
  const step = /^#(\d+) \[runtime-files [^\]]+\] RUN sh \/tmp\/backup-library-guard\.sh(?: .*)?$/mu.exec(output)?.[1];
  if (result.status === null || result.status === 0 || step === undefined
    || !new RegExp(`^#${step} [0-9.]+ Unapproved backup library package: libreadline8$`, 'mu').test(output)
    || !new RegExp(`^#${step} ERROR: .*exit code: 1$`, 'mu').test(output)) {
    throw new Error(`Negative backup build did not fail at the expected guard: Unapproved backup library package: libreadline8; ${diagnostics(result)}`);
  }
}

export function withoutReadline(allowlist: string): string {
  const lines = allowlist.trimEnd().split('\n');
  if (lines.filter((line) => line.startsWith('libreadline8\t')).length !== 1) throw new Error('Expected exactly one approved libreadline8 line');
  return `${lines.filter((line) => !line.startsWith('libreadline8\t')).join('\n')}\n`;
}

function containerProbe(run: CommandRunner, imageId: string, entrypoint: string, args: string[], readonly: boolean): string {
  const name = `backup-image-ci-${randomUUID()}`;
  try {
    return checked(run, [
      'run', '--name', name, '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      ...(readonly ? ['--read-only'] : []), '--entrypoint', entrypoint, imageId, ...args,
    ], 30_000);
  } finally {
    bestEffort(() => run(['rm', '--force', name], 30_000));
  }
}

const defaultRegistryWaits: RegistryWaitOptions = {
  sleep: blockingSleep,
  log: (line) => process.stderr.write(`${line}\n`),
};

export function checkBackupImage(run: CommandRunner, app: string, dockerfile: string, registryWaits = defaultRegistryWaits): string {
  const source = readFileSync(dockerfile, 'utf8');
  const allowlist = readFileSync(join(app, 'backup-image-libraries.tsv'), 'utf8');
  const temporary = mkdtempSync(join(tmpdir(), 'backup-image-ci-'));
  const summary: string[] = [];
  let container: string | undefined;
  let imageTag: string | undefined;
  try {
    assertBackupBuilderCertificatePolicy(source);
    checked(run, ['version'], 30_000);
    checked(run, ['buildx', 'version'], 30_000);
    const waitForRegistry = registryWaiter(pinnedBaseImages(source), registryWaits);
    const build = ['buildx', 'build', '--file', dockerfile, '--platform', 'linux/amd64', '--progress', 'plain'];
    const tag = `backup-image-ci:${randomUUID()}`;
    imageTag = tag;
    const loaded = waitForRegistry('image build', () => run([...build, '--load', '--tag', tag, app], 20 * 60_000));
    if (loaded.status !== 0) throw new Error(`Docker buildx failed: ${diagnostics(loaded)}`);
    const inspect: unknown = JSON.parse(checked(run, ['image', 'inspect', tag], 30_000));
    const imageId = inspectedBackupImageId(inspect);
    container = checked(run, ['create', '--network', 'none', imageId], 30_000).trim();
    if (!/^[a-f0-9]{64}$/u.test(container)) throw new Error('Docker did not return a valid container ID');
    const archive = join(temporary, 'rootfs.tar');
    checked(run, ['export', '--output', archive, container], 60_000);
    const files = readImageArchive(readFileSync(archive));
    const counts = assertBackupRootfs(files, inspect, imageId, allowlist);
    const inventory = files.get('usr/share/licenses/PACKAGES.tsv');
    if (inventory === undefined) throw new Error('Missing backup package inventory');
    summary.push(`Image: ${imageId}`, 'Platform: linux/amd64', ...source.split('\n').filter((line) => line.startsWith('FROM ')),
      `Rootfs: ${counts.files} files, ${counts.packages} packages`,
      `Inventory SHA-256: ${createHash('sha256').update(inventory.data).digest('hex')}`);
    for (const program of backupPrograms) {
      const output = containerProbe(run, imageId, `/usr/local/bin/${program}`, ['--version'], true).trim();
      if (!/(?:^|\s)v?\d+\.\d+/u.test(output)) throw new Error(`Backup program did not print a version: ${program}`);
      summary.push(`${program}: ${output}`);
    }
    containerProbe(run, imageId, '/usr/local/bin/node', ['-e',
      "const fs = require('node:fs'); if (process.getuid() !== 65532 || process.getgid() !== 65532 || process.cwd() !== '/work') process.exit(1); fs.writeFileSync('/work/ci-write-check', 'ok', { flag: 'wx' }); fs.unlinkSync('/work/ci-write-check');",
    ], false);
    summary.push('Working directory: writable by image user');
    const mutant = join(temporary, 'context');
    cpSync(app, mutant, {
      recursive: true,
      filter: (path) => !['node_modules', '.git', '.env', 'dist', 'coverage', 'storybook-static', 'test-results'].includes(path.slice(app.length + 1).split('/')[0] ?? ''),
    });
    writeFileSync(join(mutant, 'backup-image-libraries.tsv'), withoutReadline(allowlist));
    const rejection = waitForRegistry('negative build', () => run([...build, '--target', 'runtime-files', mutant], 5 * 60_000));
    assertExpectedLibraryRejection(rejection);
    summary.push(`Negative build: expected rejection at runtime-files library guard (exit ${String(rejection.status)})`);
    return summary.join('\n');
  } finally {
    const exportContainer = container;
    const loadedTag = imageTag;
    if (exportContainer !== undefined && /^[a-f0-9]{64}$/u.test(exportContainer)) {
      bestEffort(() => run(['rm', '--force', exportContainer], 30_000));
    }
    if (loadedTag !== undefined) bestEffort(() => run(['image', 'rm', loadedTag], 30_000));
    bestEffort(() => rmSync(temporary, { recursive: true, force: true }));
  }
}
