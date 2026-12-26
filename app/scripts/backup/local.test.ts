import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, expect, it, vi } from 'vitest';

import { METADATA_LIMIT } from './contracts.js';
import type { LocalEffects } from './contracts.js';
import { DIAGNOSTIC_LIMIT, secretRedactor, stderrCapture } from './diagnostics.js';
import { localEffects } from './local.js';

const exec = promisify(execFile);
const directories: string[] = [];

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'backup-process-test-'));
  directories.push(root);
  const work = join(root, 'work');
  const bin = join(root, 'bin');
  mkdirSync(work);
  mkdirSync(bin);
  const controller = new AbortController();
  return {
    work, bin, controller,
    local: localEffects(controller.signal, work, undefined, bin),
    stub(command: Parameters<LocalEffects['run']>[0], program: string) {
      writeFileSync(join(bin, command), `#!${process.execPath}\n${program}`, { mode: 0o700 });
    },
  };
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

it('passes exactly the per-tool environment and keeps child stderr out of the parent streams', async () => {
  const { work, bin, stub } = sandbox();
  const inspect = `
process.stderr.write('mock child stderr\\n');
process.stdout.write(JSON.stringify({ env: process.env, args: process.argv.slice(2) }));`;
  stub('psql', inspect);
  stub('age', inspect);
  const parent = `
import { localEffects } from ${JSON.stringify(new URL('./local.ts', import.meta.url).href)};
import { postgresEnvironment } from ${JSON.stringify(new URL('./source.ts', import.meta.url).href)};
const [work, bin] = process.argv.slice(1);
const local = localEffects(new AbortController().signal, work, undefined, bin);
const pg = postgresEnvironment(process.env.BACKUP_DATABASE_URL, 'backup_reader', 'read-replica');
const psql = await local.run('psql', ['-X', '-w'], pg);
const age = await local.run('age', ['--encrypt', '--recipient', 'age1fakepublicrecipient', '--output', 'fake.age', 'fake.dump']);
process.stdout.write(JSON.stringify([JSON.parse(psql), JSON.parse(age)]) + '\\n');`;
  const { stdout, stderr } = await exec(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', parent, work, bin], {
    cwd: resolve(import.meta.dirname, '../..'),
    env: {
      AWS_ACCESS_KEY_ID: 'fake-access-id', AWS_SECRET_ACCESS_KEY: 'fake-access-secret', ALERT_AWS_SECRET_ACCESS_KEY: 'fake-alert-secret',
      BACKUP_DATABASE_URL: 'postgresql://backup_reader:fake-password@db.example.invalid/example', BACKUP_AGE_RECIPIENT: 'age1fakepublicrecipient',
    },
    timeout: 5_000,
  });
  const baseEnv = { HOME: work, TMPDIR: work, LANG: 'C.UTF-8' };
  expect(stderr).toBe('');
  expect(stdout.trimEnd().split('\n')).toHaveLength(1);
  expect(JSON.parse(stdout)).toEqual([
    { env: {
      ...baseEnv, PGHOST: 'db.example.invalid', PGPORT: '5432', PGUSER: 'backup_reader', PGDATABASE: 'example', PGPASSWORD: 'fake-password',
      PGPASSFILE: '/dev/null', PGGSSENCMODE: 'disable', PGCONNECT_TIMEOUT: '15', PGSSLMODE: 'verify-full',
      PGSSLROOTCERT: '/etc/ssl/certs/ca-certificates.crt', PGTARGETSESSIONATTRS: 'standby',
    }, args: ['-X', '-w'] },
    { env: baseEnv, args: ['--encrypt', '--recipient', 'age1fakepublicrecipient', '--output', 'fake.age', 'fake.dump'] },
  ]);
});

it('disables both shared AWS files when the runner entrypoint starts', async () => {
  const entrypoint = new URL('../backup-runner.ts', import.meta.url).href;
  const parent = `
await import(${JSON.stringify(entrypoint)});
process.stdout.write(JSON.stringify([process.env.AWS_CONFIG_FILE, process.env.AWS_SHARED_CREDENTIALS_FILE]) + '\\n');`;
  await expect(exec(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', parent], {
    cwd: resolve(import.meta.dirname, '../..'),
    env: { AWS_CONFIG_FILE: '/test/example-config', AWS_SHARED_CREDENTIALS_FILE: '/test/example-credentials' },
    timeout: 5_000,
  })).rejects.toMatchObject({
    code: 1,
    stdout: '["/dev/null","/dev/null"]\n',
    stderr: expect.stringContaining('expected exactly one backup mode'),
  });
});

it('returns exactly the output cap but kills a child before it can exit after an overflow', async () => {
  const { local, stub, work } = sandbox();
  const survived = 'survived-overflow';
  stub('psql', `
const bytes = Number(process.argv[2]);
process.stdout.write(Buffer.alloc(bytes, 120), () => {
  if (bytes > ${METADATA_LIMIT}) setTimeout(() => require('node:fs').writeFileSync('survived-overflow', ''), 2_000);
});`);
  expect(await local.run('psql', [String(METADATA_LIMIT)])).toHaveLength(METADATA_LIMIT);
  await expect(local.run('psql', [String(METADATA_LIMIT + 1)])).rejects.toThrow('psql failed');
  expect(existsSync(join(work, survived))).toBe(false);
});

it.each(['psql', 'pg_dump', 'age'] as const)('captures bounded %s stderr and exit status without stdout', async (command) => {
  const { local, stub } = sandbox();
  stub(command, `
process.stdout.write('query output or dump content');
process.stderr.write('old diagnostic\\n' + 'x'.repeat(${DIAGNOSTIC_LIMIT * 3}) + '\\npermission denied for table members\\n');
process.exitCode = 1;`);
  try {
    await local.run(command, []);
    throw new Error('test expected a command failure');
  } catch (error) {
    expect(error).toMatchObject({ message: `${command} failed`, diagnostics: {
      exitCode: 1, signal: null, detail: expect.stringContaining('permission denied for table members'),
    } });
    const serialized = JSON.stringify(error);
    expect(serialized).not.toContain('query output or dump content');
    expect(serialized).not.toContain('old diagnostic');
    if (!(error instanceof Error) || !('diagnostics' in error)) throw error;
    expect(serialized.length).toBeLessThan(DIAGNOSTIC_LIMIT + 200);
  }
});

it('redacts secrets across chunks and at the capture boundary before limiting diagnostics', () => {
  const password = 'fake:password';
  const secretKey = 'AGE-SECRET-KEY-1' + 'A'.repeat(58);
  const config = {
    BACKUP_DATABASE_URL: `postgresql://backup_reader:${encodeURIComponent(password)}@db.example.invalid/example`,
    AWS_SECRET_ACCESS_KEY: 'fake-storage-secret', AWS_SESSION_TOKEN: 'fake-session-token',
    ALERT_AWS_SECRET_ACCESS_KEY: 'fake-alert-secret', ALERT_AWS_SESSION_TOKEN: 'fake-alert-session',
    AGE_IDENTITY: secretKey,
  };
  const values = [password, encodeURIComponent(password), encodeURIComponent(password).toLowerCase(),
    config.AWS_SECRET_ACCESS_KEY, config.AWS_SESSION_TOKEN, config.ALERT_AWS_SECRET_ACCESS_KEY, config.ALERT_AWS_SESSION_TOKEN, secretKey];
  const message = values.join(' ') + ' db.example.invalid:5432 backup_reader example members';
  const capture = stderrCapture(config);
  for (const byte of Buffer.from(message)) capture.append(Buffer.from([byte]));
  const detail = capture.detail();
  for (const value of values) expect(detail).not.toContain(value);
  expect(detail).toContain('db.example.invalid:5432 backup_reader example members');
  const { padding } = secretRedactor(config);
  for (const value of values) {
    const boundary = stderrCapture(config);
    boundary.append(Buffer.from('prefix ' + value + 'x'.repeat(DIAGNOSTIC_LIMIT + padding - Math.floor(value.length / 2))));
    expect(boundary.detail()).not.toContain(value.slice(Math.floor(value.length / 2)));
    expect(Buffer.byteLength(boundary.detail())).toBeLessThanOrEqual(DIAGNOSTIC_LIMIT);
  }
});

it('keeps spawn errors and termination signals in the failure diagnostics', async () => {
  const { local, stub } = sandbox();
  await expect(local.run('psql', [])).rejects.toMatchObject({ diagnostics: {
    errorName: 'Error', detail: expect.stringContaining('ENOENT'), exitCode: -2, signal: null,
  } });
  stub('age', "process.kill(process.pid, 'SIGTERM');");
  await expect(local.run('age', [])).rejects.toMatchObject({ diagnostics: { exitCode: null, signal: 'SIGTERM' } });
});

it('kills an active child when the runner aborts, even if the child ignores SIGTERM', async () => {
  const { work, local, stub, controller } = sandbox();
  const ready = join(work, 'ready');
  stub('pg_dump', `
const fs = require('node:fs');
process.on('SIGTERM', () => undefined);
fs.writeFileSync('ready.tmp', String(process.pid));
fs.renameSync('ready.tmp', 'ready');
setTimeout(() => process.exit(0), 4_000);`);
  const result = Promise.allSettled([local.run('pg_dump', [])]);
  try {
    await vi.waitFor(() => expect(existsSync(ready)).toBe(true), { timeout: 3_000 });
    const childPid = Number(readFileSync(ready, 'utf8'));
    expect(process.kill(childPid, 0)).toBe(true);
    controller.abort();
    expect(await result).toEqual([{ status: 'rejected', reason: expect.objectContaining({ message: 'pg_dump failed' }) }]);
    expect(() => process.kill(childPid, 0)).toThrow(/ESRCH/u);
  } finally {
    controller.abort();
    await result;
  }
});
