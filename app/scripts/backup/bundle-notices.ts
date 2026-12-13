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

export function writeBackupBundleNotices(root: string): void {
  const dist = join(root, 'dist', 'backup');
  const metafile = metafileSchema.parse(JSON.parse(readFileSync(join(dist, 'runner-meta.json'), 'utf8')));
  const missing = new Set<string>();
  const notices = new Set<string>();
  for (const directory of bundledPackagePaths(root, metafile)) {
    const { name, version, license } = packageSchema.parse(JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')));
    const identifier = `${name}@${version}`;
    const files = readdirSync(directory, { withFileTypes: true });
    const filenames = files.filter((file) => file.isFile() || file.isSymbolicLink()).map((file) => file.name).sort();
    const licenses = filenames.filter((file) => licenseFile.test(file)).map((file) => ({ file, text: readFileSync(join(directory, file), 'utf8') }));
    if (!licenses.some(({ text }) => text.trim().length > 0)) {
      missing.add(`${identifier} (${license})`);
      continue;
    }
    const attributions = filenames.filter((file) => noticeFile.test(file)).map((file) => ({ file, text: readFileSync(join(directory, file), 'utf8') }));
    const texts = [...licenses, ...attributions].map(({ file, text }) => `${file}:\n${text}${text.endsWith('\n') ? '' : '\n'}`);
    notices.add(`${identifier}\nLicense: ${license}\n\n${texts.join('\n')}`);
  }
  if (missing.size > 0) throw new Error(`Missing bundled license file for: ${[...missing].sort().join(', ')}`);
  writeFileSync(join(dist, 'THIRD-PARTY-NOTICES.txt'), ['Bundled npm package notices\n', ...[...notices].sort()].join('\n'));
}

if (import.meta.main) writeBackupBundleNotices(process.cwd());
