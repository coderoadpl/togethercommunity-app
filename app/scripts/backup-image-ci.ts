import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

import { checkBackupImage, type CommandRunner } from './backup/image-build.js';

const run: CommandRunner = (args, timeout) => {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024 });
  return { status: result.status, stdout: result.stdout ?? '', stderr: [result.stderr, result.error?.message].filter(Boolean).join('\n') };
};

try {
  const app = join(import.meta.dirname, '..');
  const report = `Checkout: ${process.env['GITHUB_SHA'] ?? 'local checkout'}\n${checkBackupImage(run, app, join(app, '..', 'deploy', 'backup.Dockerfile'))}`;
  process.stdout.write(`${report}\n`);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary !== undefined) appendFileSync(summary, `\n## Backup image check\n\n\`\`\`text\n${report}\n\`\`\`\n`);
} catch (error) {
  process.stderr.write(`Backup image check failed (Docker and buildx are required): ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
