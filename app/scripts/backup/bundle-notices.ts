import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { z } from 'zod';

const metafileSchema = z.object({
  outputs: z.record(z.string(), z.object({
    inputs: z.record(z.string(), z.object({ bytesInOutput: z.number().int().nonnegative() })),
  })),
});
const packageSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  license: z.string().min(1),
  repository: z.union([z.string(), z.object({ url: z.string() })]).optional().catch(undefined),
});
const packagePath = /^((?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/@]+)\//u;
const licenseFile = /^(?:licen[cs]e|copying)(?:[.-].+)?$/iu;
const noticeFile = /^notice(?:[.-].+)?$/iu;

function bundledPackagePaths(root: string, metafile: z.infer<typeof metafileSchema>) {
  const paths = new Set<string>();
  for (const { inputs } of Object.values(metafile.outputs)) {
    for (const [file, { bytesInOutput }] of Object.entries(inputs)) {
      if (bytesInOutput === 0) continue;
      const directory = packagePath.exec(file)?.[1];
      if (directory !== undefined) paths.add(resolve(root, directory));
    }
  }
  return paths;
}

function readPackageNotices(directory: string) {
  const { name, version, license, repository } = packageSchema.parse(JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')));
  const url = typeof repository === 'string' ? repository : repository?.url;
  const source = url?.trim().replace(/^git\+/u, '').replace(/\.git$/u, '') || undefined;
  const identifier = `${name}@${version}`;
  const files = readdirSync(directory, { withFileTypes: true });
  const filenames = files.filter((file) => file.isFile() || file.isSymbolicLink()).map((file) => file.name).sort();
  const readFiles = (pattern: RegExp) => filenames.filter((file) => pattern.test(file))
    .map((file) => ({ file, text: readFileSync(join(directory, file), 'utf8') }));
  const licenses = readFiles(licenseFile);
  const texts = licenses.some(({ text }) => text.trim().length > 0)
    ? [...licenses, ...readFiles(noticeFile)].map(({ file, text }) => `${file}:\n${text}${text.endsWith('\n') ? '' : '\n'}`).join('\n')
    : undefined;
  return { identifier, license, source, texts };
}

export function writeBackupBundleNotices(root: string): void {
  const dist = join(root, 'dist', 'backup');
  const metafile = metafileSchema.parse(JSON.parse(readFileSync(join(dist, 'runner-meta.json'), 'utf8')));
  const packages = [...bundledPackagePaths(root, metafile)].sort().map(readPackageNotices)
    .sort((a, b) => {
      if (a.identifier === b.identifier) return 0;
      return a.identifier < b.identifier ? -1 : 1;
    });
  const missing = new Set<string>();
  const notices = new Set<string>();
  for (const { identifier, license, source, texts } of packages) {
    const header = `${identifier}\nLicense: ${license}\n`;
    if (texts !== undefined) {
      notices.add(`${header}\n${texts}`);
      continue;
    }
    const donor = source === undefined ? undefined : packages.find((candidate) =>
      candidate.license === license && candidate.source === source && candidate.texts !== undefined);
    if (donor?.texts === undefined) {
      missing.add(`${identifier} (${license})`);
      continue;
    }
    notices.add(`${header}License text: from ${donor.identifier} (same source repository ${source})\n\n${donor.texts}`);
  }
  if (missing.size > 0) throw new Error(`Missing bundled license file for: ${[...missing].sort().join(', ')}`);
  writeFileSync(join(dist, 'THIRD-PARTY-NOTICES.txt'), ['Bundled npm package notices\n', ...[...notices].sort()].join('\n'));
}

if (import.meta.main) writeBackupBundleNotices(process.cwd());
