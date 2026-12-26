import { disableSharedAwsConfig, publishAlert, s3Client, s3Reader, s3Writer } from './backup/cloud.js';
import type { Settings } from './backup/contracts.js';
import { failureDetails } from './backup/diagnostics.js';
import { localEffects, watchTermination } from './backup/local.js';
import { runBackupJob } from './backup/run.js';

process.umask(0o077);
disableSharedAwsConfig(process.env);
process.stderr.on('error', () => undefined);
const signal = watchTermination(process);
const log = (event: { level: 'info' | 'warn' | 'error' } & Record<string, unknown>): void => {
  const stream = event.level === 'info' ? process.stdout : process.stderr;
  stream.write(`${JSON.stringify(event)}\n`);
};
const local = localEffects(signal, '/work', () => {
  log({ level: 'info', event: 'workspace-removed' });
});
const clients = new Set<ReturnType<typeof s3Client>>();
const client = (settings: Settings) => {
  const s3 = s3Client(settings);
  clients.add(s3);
  return s3;
};

process.once('exit', () => {
  try {
    local.discardWorkspaces();
  } catch (error) {
    log({ level: 'error', event: 'workspace-cleanup-failed', ...failureDetails(error) });
    process.exitCode = 1;
  }
});

void runBackupJob(process.argv.slice(2), process.env, {
  ...local,
  now: () => new Date(),
  writer: (settings) => s3Writer(settings, client(settings), signal),
  reader: (settings) => s3Reader(settings, client(settings), signal),
  alert: (message) => publishAlert(process.env, message),
  log,
}, signal).then((code) => {
  process.exitCode = code;
}).finally(() => {
  for (const s3 of clients) s3.destroy();
}).catch((error: unknown) => {
  process.exitCode = 1;
  log({ level: 'error', event: 'runner-failed', reason: 'unknown backup failure', ...failureDetails(error) });
});
