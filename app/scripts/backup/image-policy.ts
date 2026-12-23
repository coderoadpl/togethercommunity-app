import { posix } from 'node:path';

import { z } from 'zod';

import { imageFile, type ImageFile } from './image-archive.js';

export const backupPrograms = ['node', 'psql', 'pg_dump', 'age'] as const;

const imageSchema = z.array(z.object({
  Id: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  Architecture: z.literal('amd64'),
  Os: z.literal('linux'),
  Config: z.object({ User: z.literal('65532:65532'), WorkingDir: z.literal('/work') }),
})).length(1);

const forbiddenPrograms = new Set([
  'sh', 'bash', 'dash', 'ash', 'zsh', 'ksh', 'csh', 'tcsh', 'fish', 'busybox',
  'apt', 'apt-get', 'apt-cache', 'dpkg', 'dpkg-deb', 'apk', 'rpm', 'yum', 'dnf', 'microdnf', 'pacman',
  'npm', 'npx', 'pnpm', 'yarn', 'corepack',
]);
const expectedPackages = ['base-files', 'ca-certificates', 'postgresql-client-17'];

export function inspectedBackupImageId(inspect: unknown): string {
  const image = imageSchema.parse(inspect)[0];
  if (image === undefined) throw new Error('Missing inspected backup image');
  return image.Id;
}

function nonemptyFile(files: Map<string, ImageFile>, path: string): ImageFile {
  const file = imageFile(files, path);
  if (file.type !== 'file' || file.data.length === 0) throw new Error(`Empty or non-regular image file: ${path}`);
  return file;
}

function userMode(file: ImageFile): number {
  return file.mode >> (file.uid === 65532 ? 6 : file.gid === 65532 ? 3 : 0) & 7;
}

export function assertBackupRootfs(files: Map<string, ImageFile>, inspect: unknown, imageId: string, allowlist: string): { files: number; packages: number } {
  const image = imageSchema.parse(inspect)[0];
  if (image?.Id !== imageId) throw new Error('Inspected backup image ID changed');
  for (const [path, entry] of files) {
    if ((entry.mode & 0o6000) !== 0) throw new Error(`Setuid or setgid image entry: ${path}`);
    if (forbiddenPrograms.has(posix.basename(path))) throw new Error(`Forbidden image program: ${path}`);
  }
  for (const program of backupPrograms) {
    const binary = nonemptyFile(files, `usr/local/bin/${program}`);
    if ((userMode(binary) & 1) === 0) throw new Error(`Backup program is not executable: ${program}`);
  }
  const work = imageFile(files, 'work');
  if (work.type !== 'directory' || (userMode(work) & 3) !== 3) throw new Error('Image working directory is not writable by its user');
  for (const path of [
    'etc/passwd', 'etc/group', 'etc/ssl/certs/ca-certificates.crt', 'opt/backup/runner.cjs',
    'usr/share/licenses/NOTICE', 'usr/share/licenses/postgresql', 'usr/share/licenses/node',
    'usr/share/licenses/age', 'usr/share/licenses/age-go-modules',
    'usr/share/licenses/runner/THIRD-PARTY-NOTICES.txt', 'usr/share/licenses/SOURCES.tsv',
    'usr/share/common-licenses/GPL-2', 'usr/share/common-licenses/GPL-3',
    'usr/share/common-licenses/LGPL-2.1', 'usr/share/common-licenses/LGPL-3',
  ]) nonemptyFile(files, path);
  const inventory = nonemptyFile(files, 'usr/share/licenses/PACKAGES.tsv').data.toString();
  const packages = assertBackupPackageInventory(inventory, allowlist);
  for (const name of packages) nonemptyFile(files, `usr/share/licenses/${name}`);
  for (const path of files.keys()) {
    if (path.startsWith('usr/share/common-licenses/') && imageFile(files, path).type !== 'directory') nonemptyFile(files, path);
  }
  return { files: files.size, packages: packages.size };
}

function assertBackupPackageInventory(inventory: string, allowlist: string): Set<string> {
  const allowed = new Set([...expectedPackages, ...allowlist.trim().split('\n').map((line) => line.split('\t')[0])]);
  const packages = new Set<string>();
  for (const row of inventory.trim().split('\n')) {
    const columns = row.split('\t');
    const name = columns[0] ?? '';
    if (columns.length !== 4 || columns.some((column) => column.trim() === '') || !allowed.has(name) || packages.has(name)) {
      throw new Error('Unapproved or invalid backup package inventory');
    }
    packages.add(name);
  }
  for (const name of expectedPackages) {
    if (!packages.has(name)) throw new Error(`Missing expected backup package: ${name}`);
  }
  return packages;
}

export function assertBackupBuilderCertificatePolicy(dockerfile: string): void {
  const instructions = dockerfile
    .replace(/\\\r?\n/gu, ' ')
    .split(/\r?\n/u)
    .map((line) => line.trim().replace(/\s+/gu, ' '))
    .filter((line) => line !== '' && !line.startsWith('#'));
  let inBuilder = false;
  let builders = 0;
  for (const instruction of instructions) {
    if (/^FROM /iu.test(instruction)) {
      inBuilder = / AS builder$/iu.test(instruction);
      if (inBuilder) builders += 1;
      continue;
    }
    if (!inBuilder) continue;
    const [operation, ...arguments_] = instruction.split(' ');
    const normalized = `${operation?.toUpperCase() ?? ''} ${arguments_.join(' ')}`;
    if (/\bupdate-ca-certificates\b/iu.test(normalized)) {
      throw new Error(`Backup builder must not regenerate the CA bundle: ${normalized}`);
    }
    if (/(?:\betc\/ssl\b|\busr\/(?:local\/)?share\/ca-certificates\b|\bca-certificates\.crt\b)/iu.test(normalized)
      && normalized !== 'RUN test -s /etc/ssl/certs/ca-certificates.crt && pnpm run build:backup') {
      throw new Error(`Backup builder must not modify or extend certificate inputs: ${normalized}`);
    }
  }
  if (builders !== 1) throw new Error('Expected exactly one backup builder stage');
}
