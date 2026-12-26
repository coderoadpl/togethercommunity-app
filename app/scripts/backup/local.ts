import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { addAbortSignal } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { AGE_HEADER, BackupFailure, METADATA_LIMIT } from './contracts.js';
import type { Env, LocalEffects } from './contracts.js';
import { failureDetails, stderrCapture } from './diagnostics.js';

export function watchTermination(events: NodeJS.EventEmitter): AbortSignal {
  const controller = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    events.on(signal, () => controller.abort(new BackupFailure(`received ${signal}`)));
  }
  for (const event of ['uncaughtException', 'unhandledRejection']) {
    events.on(event, (error: unknown) => controller.abort(new BackupFailure('unexpected backup process error', failureDetails(error))));
  }
  return controller.signal;
}

export function localEffects(
  signal: AbortSignal, root = '/work', onDiscard?: () => void, binDirectory = '/usr/local/bin', secrets: Env = process.env,
): LocalEffects & { discardWorkspaces: () => void } {
  const workspaces = new Set<string>();
  const remove = (path: string) => rmSync(path, { force: true });
  const discard = (directory: string) => {
    rmSync(directory, { force: true, recursive: true });
    workspaces.delete(directory);
    onDiscard?.();
  };
  return {
    discardWorkspaces() {
      for (const directory of workspaces) discard(directory);
    },
    run(command, args, pgEnv) {
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        const child = spawn(join(binDirectory, command), args, {
          cwd: root,
          env: { HOME: root, TMPDIR: root, LANG: 'C.UTF-8', ...pgEnv },
          stdio: ['ignore', 'pipe', 'pipe'],
          signal,
          killSignal: 'SIGKILL',
        });
        const chunks: Buffer[] = [];
        let bytes = 0;
        let failed = false;
        let processError: unknown;
        const stderr = stderrCapture({ ...secrets, ...pgEnv });
        child.stderr.on('data', (data: Buffer) => stderr.append(data));
        child.on('error', (error) => { failed = true; processError = error; });
        child.stdout.on('data', (data: Buffer) => {
          bytes += data.length;
          if (bytes > METADATA_LIMIT) {
            failed = true;
            child.kill('SIGKILL');
          } else chunks.push(data);
        });
        child.on('close', (code, exitSignal) => {
          if (failed || code !== 0) {
            const diagnostics = processError === undefined ? {} : failureDetails(processError);
            reject(new BackupFailure(`${command} failed`, {
              ...diagnostics,
              detail: stderr.detail() || (bytes > METADATA_LIMIT ? 'command output exceeded metadata limit' : diagnostics.detail ?? 'command failed without stderr'),
              exitCode: code, signal: exitSignal,
            }));
          } else resolve(Buffer.concat(chunks).toString('utf8'));
        });
      });
    },
    async withWorkspace(run) {
      signal.throwIfAborted();
      const directory = mkdtempSync(join(root, 'backup-'));
      workspaces.add(directory);
      try {
        return await run({
          path: (name) => join(directory, name),
          async inspect(path) {
            const hash = createHash('sha256');
            let bytes = 0;
            const header = Buffer.alloc(AGE_HEADER.length);
            for await (const chunk of addAbortSignal(signal, createReadStream(path))) {
              const data: Buffer = chunk;
              if (bytes < header.length) data.copy(header, bytes, 0, header.length - bytes);
              bytes += data.length;
              hash.update(data);
            }
            return { hex: hash.digest('hex'), bytes, header };
          },
          remove,
          async download(body, path) {
            await pipeline(body, createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal });
          },
        });
      } finally {
        discard(directory);
      }
    },
  };
}
