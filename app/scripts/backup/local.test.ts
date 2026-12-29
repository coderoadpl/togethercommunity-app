import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { BackupFailure, METADATA_LIMIT } from './contracts.js';
import type { LocalEffects } from './contracts.js';
import { DIAGNOSTIC_LIMIT, failureDetails, failureReason, stderrCapture } from './diagnostics.js';
import { localEffects } from './local.js';

const captured = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', `${name}.stderr`), 'utf8');
const exec = promisify(execFile);
const directories: string[] = [];
const compiled = mkdtempSync(join(tmpdir(), 'backup-compiled-test-'));
const moduleUrl = (name: string) => pathToFileURL(join(compiled, `${name}.cjs`)).href;

beforeAll(async () => {
  const entrypoint = resolve(import.meta.dirname, '../backup-runner.ts');
  const entries = ['local', 'source'].map((name) => resolve(import.meta.dirname, `${name}.ts`)).concat(entrypoint);
  for (const [name, contents] of [
    ['reject-job', 'export function runBackupJob() { return Promise.reject(Object.create(null)); }'],
    ['healthy-job', 'export function runBackupJob(args, env, effects) { effects.log({ level: "info", mode: "backup", event: "healthy" }); return Promise.resolve(0); }'],
    ['retry-job', 'export async function runBackupJob(args, env, effects, signal) { effects.log({ level: "warn", mode: "backup", event: "connection-probe-retry" }); await new Promise(resolve => setTimeout(resolve, 30)); signal.throwIfAborted(); effects.log({ level: "info", mode: "backup", event: "healthy" }); return 0; }'],
  ] as const) {
    const implementation = join(compiled, `${name}-implementation.ts`);
    const fixture = join(compiled, `${name}.ts`);
    writeFileSync(implementation, contents);
    writeFileSync(fixture, readFileSync(entrypoint, 'utf8')
      .replaceAll("from './backup/", `from '${import.meta.dirname}/`)
      .replace(`from '${import.meta.dirname}/run.js'`, `from '${implementation}'`));
    entries.push(fixture);
  }
  await exec(resolve(import.meta.dirname, '../../node_modules/.bin/esbuild'), [
    ...entries, '--entry-names=[name]', '--bundle', '--platform=node', '--target=node24', '--format=cjs', `--outdir=${compiled}`, '--out-extension:.js=.cjs',
  ]);
});
afterAll(() => { rmSync(compiled, { recursive: true, force: true }); });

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
import { localEffects } from ${JSON.stringify(moduleUrl('local'))};
import { postgresEnvironment } from ${JSON.stringify(moduleUrl('source'))};
const [work, bin] = process.argv.slice(1);
const local = localEffects(new AbortController().signal, work, undefined, bin);
const pg = postgresEnvironment(process.env.BACKUP_DATABASE_URL, 'backup_reader', 'read-replica');
const psql = await local.run('psql', ['-X', '-w'], pg);
const age = await local.run('age', ['--encrypt', '--recipient', 'age1fakepublicrecipient', '--output', 'fake.age', 'fake.dump']);
process.stdout.write(JSON.stringify([JSON.parse(psql), JSON.parse(age)]) + '\\n');`;
  const { stdout, stderr } = await exec(process.execPath, ['--input-type=module', '-e', parent, work, bin], {
    cwd: resolve(import.meta.dirname, '../..'),
    env: {
      AWS_ACCESS_KEY_ID: 'fake-access-id', AWS_SECRET_ACCESS_KEY: 'fake-access-secret', ALERT_AWS_SECRET_ACCESS_KEY: 'fake-alert-secret',
      BACKUP_DATABASE_URL: 'postgresql://backup_reader:fake-password@db.example.invalid/example', BACKUP_AGE_RECIPIENT: 'age1fakepublicrecipient',
    },
    timeout: 5_000,
  });
  const macOsRuntimeEnvironment = process.platform === 'darwin'
    ? { __CF_USER_TEXT_ENCODING: process.env['__CF_USER_TEXT_ENCODING'] }
    : {};
  const baseEnv = { HOME: work, TMPDIR: work, LANG: 'C.UTF-8', ...macOsRuntimeEnvironment };
  expect(stderr).toBe('');
  expect(stdout.trimEnd().split('\n')).toHaveLength(1);
  const children = z.array(z.object({ env: z.record(z.string()), args: z.array(z.string()) }).strict()).parse(JSON.parse(stdout));
  if (process.platform === 'darwin') {
    for (const child of children) delete child.env['__CF_USER_TEXT_ENCODING'];
  }
  expect(children).toEqual([
    { env: {
      ...baseEnv, LC_ALL: 'C', PGHOST: 'db.example.invalid', PGPORT: '5432', PGUSER: 'backup_reader', PGDATABASE: 'example', PGPASSWORD: 'fake-password',
      PGPASSFILE: '/dev/null', PGGSSENCMODE: 'disable', PGCONNECT_TIMEOUT: '15', PGSSLMODE: 'verify-full',
      PGSSLROOTCERT: '/etc/ssl/certs/ca-certificates.crt', PGTARGETSESSIONATTRS: 'standby',
    }, args: ['-X', '-w'] },
    { env: baseEnv, args: ['--encrypt', '--recipient', 'age1fakepublicrecipient', '--output', 'fake.age', 'fake.dump'] },
  ]);
});

it('disables both shared AWS files when the runner entrypoint starts', async () => {
  const entrypoint = moduleUrl('backup-runner');
  const parent = `
await import(${JSON.stringify(entrypoint)});
process.stdout.write(JSON.stringify([process.env.AWS_CONFIG_FILE, process.env.AWS_SHARED_CREDENTIALS_FILE]) + '\\n');`;
  await expect(exec(process.execPath, ['--input-type=module', '-e', parent], {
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
      exitCode: 1, signal: null, cause: 'missing-select-table', tool: command,
    } });
    const serialized = JSON.stringify(error);
    expect(serialized).not.toContain('query output or dump content');
    expect(serialized).not.toContain('old diagnostic');
    if (!(error instanceof Error) || !('diagnostics' in error)) throw error;
    expect(serialized.length).toBeLessThan(DIAGNOSTIC_LIMIT + 200);
  }
});

it.each([
  ['psql', 'refused', 'unreachable', 2],
  ['psql', 'unreachable', 'unreachable', 2],
  ['psql', 'no-route', 'unreachable', 2],
  ['psql', 'connection-timed-out', 'timeout', 2],
  ['psql', 'timeout', 'timeout', 2],
  ['psql', 'timeout-no-password', 'timeout', 2],
  ['psql', 'dns', 'dns', 2],
  ['psql', 'dns-no-password', 'dns', 2],
  ['psql', 'multi-address', 'unreachable', 2],
  ['psql', 'no-password', 'unknown', 2],
  ['age', 'age-header', 'disk-full', 1],
  ['age', 'age-nonce', 'disk-full', 1],
  ['age', 'age-body', 'disk-full', 1],
] as const)('classifies complete captured %s stderr for %s without retaining raw text', async (tool, name, cause, exitCode) => {
  const detail = captured(name);
  const capture = stderrCapture(tool);
  for (const byte of Buffer.from(detail)) capture.append(Buffer.from([byte]));
  expect(capture.details()).toEqual({ cause, tool });
  const { local, stub } = sandbox();
  stub(tool, `process.stderr.write(${JSON.stringify(detail)}); process.exitCode = ${exitCode};`);
  const error = await local.run(tool, []).catch((failure: unknown) => failure);
  expect(error).toMatchObject({ message: `${tool} failed`, diagnostics: { cause, tool, exitCode, signal: null } });
  const serialized = JSON.stringify(error);
  for (const value of ['192.0.2.', '198.51.100.', '2001:db8:', 'example.invalid', 'Is the server running', '/dev/null', 'filippo.io']) {
    expect(serialized).not.toContain(value);
  }
});

it.each([
  '\tIs the server running on that host and accepting TCP/IP connections?\n',
  captured('refused').replace('\tIs the server', 'Is the server'),
  captured('refused').replace('connections?', 'connections? extra'),
  captured('refused').slice(0, -3),
  captured('refused').slice(0, -1),
  captured('dns') + '\tIs the server running on that host and accepting TCP/IP connections?\n',
  captured('refused').replace('\n\t', '\n\n\t'),
  captured('refused').replace('\n\t', '\nWARNING: password file "/dev/null" is not a plain file\n\t'),
  captured('refused') + '\tIs the server running on that host and accepting TCP/IP connections?\n',
  captured('refused') + 'unrecognised diagnostic\n',
  captured('refused') + 'x'.repeat(DIAGNOSTIC_LIMIT + 1),
  'FATAL: connection timed out\n' + captured('refused'),
  captured('refused') + 'ERROR: Connection refused\n',
  'WARNING: password file "/dev/null" is not a plain fil\n' + captured('dns'),
  'WARNING: password file "/work/.pgpass" is not a plain file\n' + captured('dns'),
])('blocks retries for an orphaned, altered, truncated or non-adjacent continuation %#', (detail) => {
  const capture = stderrCapture('psql');
  capture.append(Buffer.from(detail));
  expect(capture.details()).toEqual({ cause: 'unknown', tool: 'psql' });
});

it.each([
  ['28P01', 'wrong-password'], ['42501', 'unknown'], ['53100', 'disk-full'],
] as const)('preserves permanent SQLSTATE %s before, after and within transient text', (sqlstate, cause) => {
  for (const message of ['connection timed out', 'Connection refused', 'temporary failure in name resolution']) {
    const permanent = `LOCALIZED: ${sqlstate}: ${message}\n`;
    for (const detail of [permanent, permanent + captured('refused'), captured('refused') + permanent]) {
      const capture = stderrCapture('psql');
      capture.append(Buffer.from(detail));
      expect(capture.details()).toEqual({ cause, sqlstate, tool: 'psql' });
    }
  }
});

it.each(['failed to write header', 'failed to write nonce', 'write /work/private.age'])('does not infer disk exhaustion from %s alone', (message) => {
  const capture = stderrCapture('age');
  capture.append(Buffer.from(`age: error: ${message}: permission denied\n`));
  expect(capture.details()).toEqual({ cause: 'unknown', tool: 'age' });
});

it('classifies split chunks and discards all raw text at the capture boundary', () => {
  const capture = stderrCapture('psql');
  for (const byte of Buffer.from('ERROR: 42501: permission denied for table members\nDETAIL: private row\n')) capture.append(Buffer.from([byte]));
  expect(capture.details()).toEqual({ cause: 'missing-select-table', sqlstate: '42501', tool: 'psql' });
  const boundary = stderrCapture('psql');
  boundary.append(Buffer.from('é'.repeat(DIAGNOSTIC_LIMIT) + 'private suffix\nERROR: permission denied for table members\n'));
  expect(boundary.details()).toEqual({ cause: 'missing-select-table', tool: 'psql' });
});

it('keeps spawn errors and termination signals in the failure diagnostics', async () => {
  const { local, stub } = sandbox();
  await expect(local.run('psql', [])).rejects.toMatchObject({ diagnostics: {
    cause: 'missing-binary', tool: 'psql', exitCode: -2, signal: null,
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

it.each([
  ['psql', 'psql: error: connection to server at "authentication-db", port 5432 failed: Connection refused', 'unreachable'],
  ['psql', 'psql: error: could not translate host name "db.example.invalid" to address: Name or service not known', 'dns'],
  ['psql', 'psql: error: connection to server at "db.example.invalid" failed: SSL error: certificate verify failed', 'tls'],
  ['psql', 'FATAL: password authentication failed for user "reader"', 'wrong-password'],
  ['psql', 'FATAL: permission denied for database example', 'missing-connect'],
  ['psql', 'ERROR: permission denied for schema public', 'missing-schema-usage'],
  ['pg_dump', 'pg_dump: error: query failed: ERROR: permission denied for table members', 'missing-select-table'],
  ['pg_dump', 'pg_dump: error: query failed: ERROR: permission denied for sequence members_id_seq', 'missing-select-sequence'],
  ['pg_dump', 'pg_dump: error: aborting because of server version mismatch', 'server-version-mismatch'],
  ['pg_dump', 'pg_dump: error: could not write to output file: No space left on device', 'disk-full'],
  ['age', 'age: error: malformed recipient "secret"', 'age-recipient'],
] as const)('logs only a safe cause for %s failures: %s', async (command, message, cause) => {
  const { local, stub } = sandbox();
  stub(command, `process.stderr.write(${JSON.stringify(message + '\n')}); process.exitCode = 2;`);
  await expect(local.run(command, [])).rejects.toMatchObject({ diagnostics: { cause, tool: command, exitCode: 2 } });
  stub(command, `process.stderr.write(${JSON.stringify(message + '\nDETAIL: row contains (+48123456789, person@example.invalid)\nCONTEXT: SELECT secret FROM members\nhttps://storage.example.invalid?X-Amz-Signature=private\n')}); process.exitCode = 2;`);
  const error = await local.run(command, []).catch((failure: unknown) => failure);
  const logged = JSON.stringify(error);
  for (const value of ['authentication-db', 'db.example.invalid', 'person@', 'SELECT', 'private', '+48123456789']) expect(logged).not.toContain(value);
});

it.each([Object.create(null), { toString() { throw new Error('private'); } }, new Proxy({}, { get() { throw new Error('private'); } })])('totally normalizes unprintable rejection %#', (error: unknown) => {
  expect(failureDetails(error)).toEqual({ cause: 'unknown' });
});

it('never emits arbitrary SDK messages or error names', () => {
  const error = Object.assign(new Error('arn:aws:iam::123456789012:user/private +48123456789 https://example.invalid/signed?token=private'), {
    name: 'PrivateAccountName', $metadata: { httpStatusCode: 403 },
  });
  expect(failureDetails(error)).toEqual({ cause: 'unknown', httpStatus: 403 });
});

it('discards overlong UTF-8 lines and invalid bytes instead of logging a text tail', () => {
  const capture = stderrCapture('psql');
  capture.append(Buffer.from('é'.repeat(DIAGNOSTIC_LIMIT)));
  capture.append(Buffer.from([0xff]));
  expect(capture.details()).toEqual({ cause: 'unknown', tool: 'psql' });
});

it.each(['backup', 'healthy'])('keeps protocol constants when a password equals %s', async (password) => {
  const parent = `process.argv = ['node', 'runner', 'backup']; await import(${JSON.stringify(moduleUrl('backup-runner'))});`;
  await expect(exec(process.execPath, ['--input-type=module', '-e', parent], {
    cwd: resolve(import.meta.dirname, '../..'), env: { PGPASSWORD: password }, timeout: 5000,
  })).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('"mode":"backup"') });
});

it('sets a failed process exit code and logs a total fallback if the job rejects outside its handler', async () => {
  await expect(exec(process.execPath, [join(compiled, 'reject-job.cjs')], { env: {}, timeout: 5000 })).rejects.toMatchObject({
    code: 1, stderr: '{"level":"error","event":"runner-failed","reason":"unknown backup failure","cause":"unknown"}\n',
  });
});

it.each([
  ['AccessDenied', 's3-access-denied'], ['NoSuchBucket', 'missing-bucket'], ['PermanentRedirect', 'wrong-region'],
  ['AuthorizationHeaderMalformed', 'wrong-region'], ['PreconditionFailed', 'existing-object'],
] as const)('maps AWS %s without logging signed URLs or account data', (name, cause) => {
  const error = Object.assign(new Error('arn:aws:iam::123456789012:user/private +48123456789 https://example.invalid?X-Amz-Signature=private'), {
    name, $metadata: { httpStatusCode: 403 },
  });
  expect(failureDetails(error, 's3')).toEqual({ cause, tool: 's3', errorName: name, httpStatus: 403 });
});

it('keeps only SQLSTATE and structured fields from driver errors', () => {
  expect(failureDetails(Object.assign(new Error('private SQL and row values'), { code: '42501' }), 'psql')).toEqual({
    cause: 'unknown', tool: 'psql', sqlstate: '42501',
  });
});

it.each(['DETAIL: row contains (secret)', 'CONTEXT: COPY members, line 1: private', 'SELECT private FROM members', 'arn:aws:iam::123456789012:user/private'])('does not classify or emit arbitrary text: %s', (message) => {
  const capture = stderrCapture('psql');
  capture.append(Buffer.from(message));
  expect(capture.details()).toEqual({ cause: 'unknown', tool: 'psql' });
});

it('preserves a permanent error even when later addresses report network failures', () => {
  const capture = stderrCapture('psql');
  capture.append(Buffer.from('FATAL: password authentication failed for user "private"\nconnection to server at "password-db" failed: Connection refused\n'));
  expect(capture.details()).toEqual({ cause: 'wrong-password', tool: 'psql' });
});

it.each(['backup', 'healthy'])('does not replace successful protocol fields when the password equals %s', async (password) => {
  const { stdout, stderr } = await exec(process.execPath, [join(compiled, 'healthy-job.cjs')], { env: { PGPASSWORD: password }, timeout: 5000 });
  expect(stderr).toBe('');
  expect(stdout).toBe('{"level":"info","mode":"backup","event":"healthy"}\n');
});

it('omits a PostgreSQL SQLSTATE that the classifier does not use', () => {
  const capture = stderrCapture('psql');
  capture.append(Buffer.from('ERROR:  42P01: relation "private_table" does not exist\nLOCATION: private_source\n'));
  expect(capture.details()).toEqual({ cause: 'unknown', tool: 'psql' });
});

it('does not retry a network failure combined with an unknown fatal PostgreSQL error', () => {
  const capture = stderrCapture('psql');
  capture.append(Buffer.from('Connection refused\nFATAL:  3D000: database "private" does not exist\nConnection refused\n'));
  expect(capture.details()).toEqual({ cause: 'unknown', tool: 'psql' });
});

it('rejects unallowlisted fields even on a backup failure object', () => {
  const error = new BackupFailure('private arbitrary reason');
  Object.assign(error.diagnostics, { cause: 'private', tool: 'private', signal: 'private', errorName: 'private', detail: 'private', httpStatus: 403 });
  expect(JSON.stringify(failureDetails(error))).toBe('{"cause":"unknown","httpStatus":403}');
  expect(failureReason(error)).toBe('unknown backup failure');
});

it.each(['psql', 'pg_dump', 'age', 's3', 'sns'] as const)('omits arbitrary SQLSTATE-like codes from %s', (tool) => {
  const capture = stderrCapture(tool);
  capture.append(Buffer.from('ERROR: MARKR: private message\n'));
  expect(capture.details()).toEqual({ cause: 'unknown', tool });
  expect(failureDetails({ code: 'MARKR' }, tool)).toEqual({ cause: 'unknown', tool });
  expect(failureDetails(new BackupFailure('psql failed', { cause: 'unknown', tool, sqlstate: 'MARKR' }))).toEqual({ cause: 'unknown', tool });
});

it.each(['age', 's3', 'sns'] as const)('omits even known PostgreSQL codes from %s', (tool) => {
  const capture = stderrCapture(tool);
  capture.append(Buffer.from('ERROR: 28P01: private message\n'));
  expect(capture.details()).toEqual({ cause: 'unknown', tool });
  expect(failureDetails({ code: '28P01' }, tool)).toEqual({ cause: 'unknown', tool });
  expect(failureDetails(new BackupFailure('age failed', { cause: 'unknown', tool, sqlstate: '28P01' }))).toEqual({ cause: 'unknown', tool });
});

it.each(['psql', 'pg_dump'] as const)('classifies known SQLSTATE from localized %s messages', (tool) => {
  const capture = stderrCapture(tool);
  capture.append(Buffer.from('LOCALIZED: 28P01: private translated message\n'));
  expect(capture.details()).toEqual({ cause: 'wrong-password', tool, sqlstate: '28P01' });
  expect(failureDetails({ code: '28P01' }, tool)).toEqual({ cause: 'wrong-password', tool, sqlstate: '28P01' });
});

it.each([
  'failed to write output: write /work/private.age: no space left on device',
  'failed to open output file: open /work/private.age: no space left on device',
])('classifies the age disk-full diagnostic: %s', (message) => {
  const capture = stderrCapture('age');
  capture.append(Buffer.from(`age: error: ${message}\n`));
  expect(capture.details()).toEqual({ cause: 'disk-full', tool: 'age' });
});

it.each(['RequestTimeout', 'RequestTimeoutException'])('classifies S3 %s as a timeout', (name) => {
  expect(failureDetails({ name }, 's3')).toEqual({ cause: 'timeout', tool: 's3', errorName: name });
});

it('does not equate an S3 conditional request conflict with an existing object', () => {
  expect(failureDetails({ name: 'ConditionalRequestConflict', $metadata: { httpStatusCode: 409 } }, 's3')).toEqual({
    cause: 'unknown', tool: 's3', errorName: 'ConditionalRequestConflict', httpStatus: 409,
  });
});

it('preserves a stderr cause when abort emits an unclassified child error', async () => {
  const { local, stub, work, controller } = sandbox();
  stub('psql', `process.stderr.write('FATAL: password authentication failed for user "private"\\n', () => require('node:fs').writeFileSync('ready', '')); setInterval(() => {}, 1_000);`);
  const result = local.run('psql', []).catch((error: unknown) => error);
  try {
    await vi.waitFor(() => expect(existsSync(join(work, 'ready'))).toBe(true), { timeout: 3_000 });
    controller.abort();
    expect(await result).toMatchObject({ diagnostics: { cause: 'wrong-password', tool: 'psql' } });
  } finally {
    controller.abort();
    await result;
  }
});

it('does not abort a recoverable job when the retry warning writes to closed parent stderr', async () => {
  const parent = `const stderr = process.stderr; require('node:fs').closeSync(stderr.fd); require(${JSON.stringify(join(compiled, 'retry-job.cjs'))});`;
  const { stdout } = await exec(process.execPath, ['-e', parent], { env: {}, timeout: 5_000 });
  expect(stdout).toBe('{"level":"info","mode":"backup","event":"healthy"}\n');
});

it('documents object-identifier exclusion only for failure diagnostic fields', () => {
  const doc = readFileSync(resolve(import.meta.dirname, '../../docs/kubernetes.md'), 'utf8');
  expect(doc).toContain('Failure diagnostic fields carry no object identifiers.');
  expect(doc).not.toContain('not included in failure logs.');
});

it.each(['psql', 'pg_dump'] as const)('fixes the %s message locale even if the supplied environment overrides it', async (command) => {
  const { local, stub } = sandbox();
  stub(command, 'process.stdout.write(process.env.LC_ALL);');
  expect(await local.run(command, [], { LC_ALL: 'pl_PL.UTF-8', LC_MESSAGES: 'pl_PL.UTF-8' })).toBe('C');
});

it('requires a PostgreSQL tool even for allowlisted driver SQLSTATE', () => {
  expect(failureDetails({ code: '28P01' })).toEqual({ cause: 'unknown' });
});

it('classifies disk-full SQLSTATE without depending on the message language', () => {
  const capture = stderrCapture('pg_dump');
  capture.append(Buffer.from('pg_dump: error: query failed: LOCALIZED: 53100: private translated message\n'));
  expect(capture.details()).toEqual({ cause: 'disk-full', tool: 'pg_dump', sqlstate: '53100' });
});
