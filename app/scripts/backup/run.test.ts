import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { publishAlert, s3Reader, s3Writer } from './cloud.js';
import { BackupFailure, settingsFrom } from './contracts.js';
import type { Effects, Env, ListedObject, LocalEffects, ObjectBody, Reader } from './contracts.js';
import { stderrCapture } from './diagnostics.js';
import { localEffects, watchTermination } from './local.js';
import { alertSkipCause, runBackupJob } from './run.js';

function commandFailure(detail: string, exitCode: number, tool: 'psql' | 'pg_dump' | 'age' = 'psql') {
  const capture = stderrCapture(tool);
  capture.append(Buffer.from(detail));
  return new BackupFailure(`${tool} failed`, { ...capture.details(), exitCode, signal: null });
}

const captured = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', `${name}.stderr`), 'utf8');
const now = new Date('2026-03-02T07:00:00Z');
const asKey = (day: string, time = '023700') => `neon/${day}/backup--${day.replace(/-/gu, '')}T${time}Z`;
const base = asKey('2026-03-02');
const name = 'backup--20260302T023700Z';
const suffixes = ['.dump.age', '.sha256', '.manifest.json'];
const dbUrl = 'postgresql://backup_reader:fake%3Apass@db.example.invalid/example';
const env = {
  BACKUP_S3_BUCKET: 'fake-backup-bucket', BACKUP_AWS_REGION: 'zz-test-1', AWS_ACCESS_KEY_ID: 'fake-access-id',
  AWS_SECRET_ACCESS_KEY: 'fake-access-secret', KUBERNETES_SERVICE_HOST: 'fake-cluster-marker',
};
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const recipient = 'age1fakepublicrecipient';
const recipientSha256 = hash(recipient);
const malformedAlertRegion = 'fake invalid region';
const integrityEnv = { ...env, BACKUP_AGE_RECIPIENT_SHA256: recipientSha256 };
const writerEnv = { ...integrityEnv, BACKUP_DATABASE_URL: dbUrl, BACKUP_AGE_RECIPIENT: recipient };
const core = { tenants: 1, members: 2, products: 3 };
const cipher = Buffer.from('age-encryption.org/v1\nmock encrypted bytes');
const dumpHex = hash('mock plain bytes');
const cipherHex = hash(cipher);
const manifest = {
  timestamp: '20260302T023700Z', source: 'read-replica', role: 'backup_reader', database: 'example', dumpFile: `${name}.dump`,
  serverVersion: '17.5', pgMajor: 17, dumpBytes: 16, encryptedBytes: cipher.length, sha256Dump: dumpHex, sha256Encrypted: cipherHex,
  rowCounts: core, recipientSha256,
};
const checksums = `${dumpHex}  ${name}.dump\n${cipherHex}  ${name}.dump.age\n`;

function earlierBackupAt(key: string, rowCounts: Record<string, number> = { tenants: 1, members: 2, products: 3 }) {
  const run = basename(key);
  return {
    [`${key}.dump.age`]: cipher,
    [`${key}.sha256`]: `${dumpHex}  ${run}.dump\n${cipherHex}  ${run}.dump.age\n`,
    [`${key}.manifest.json`]: JSON.stringify({
      timestamp: run.slice('backup--'.length), source: 'read-replica', role: 'fake_reader', database: 'example',
      dumpFile: `${run}.dump`, serverVersion: '17.5', pgMajor: 17, dumpBytes: 16, encryptedBytes: cipher.length,
      sha256Dump: dumpHex, sha256Encrypted: cipherHex, rowCounts,
      runUrl: 'https://origin.example.invalid/example/sample/actions/runs/42',
    }, null, 2) + '\n',
  };
}

const hexToS3Checksum = (hex: string) => Buffer.from(hex, 'hex').toString('base64');
const workspaces: string[] = [];

afterEach(() => {
  for (const dir of workspaces.splice(0)) rmSync(dir, { force: true, recursive: true });
});

function triplet(key: string): ListedObject[] {
  return suffixes.map((suffix) => ({ key: key + suffix, size: suffix === '.dump.age' ? cipher.length : 100 }));
}

const history = (days: number) => Array.from({ length: days }, (_, offset) =>
  new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10)).flatMap((day) => triplet(asKey(day)));

function fakeReader(list: ListedObject[] = triplet(base), content: Record<string, Buffer | string> = {}) {
  const manifests = Object.fromEntries(list.filter(({ key }) => key.endsWith('.manifest.json')).map(({ key }) => {
    const run = basename(key, '.manifest.json');
    return [key, JSON.stringify({ ...manifest, timestamp: run.slice('backup--'.length), dumpFile: `${run}.dump` })];
  }));
  const blobs: Record<string, string | Buffer> = {
    [`${base}.dump.age`]: cipher, [`${base}.sha256`]: checksums, ...manifests, ...content,
  };
  return {
    list: vi.fn(async function* () { yield* list; }),
    get: vi.fn(async (key: string) => {
      const blob = blobs[key];
      if (blob === undefined) throw new Error('test requested a missing object');
      const data = Buffer.from(blob);
      return Readable.from([data.subarray(0, 7), data.subarray(7)]);
    }),
  } satisfies Reader;
}

function harness({ reader = fakeReader(), probe = 't|on|backup_reader|f|170005', rowCounts = core, clock = now }: {
  reader?: Reader; probe?: string; rowCounts?: Record<string, number>; clock?: Date;
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'backup-test-'));
  workspaces.push(root);
  const events = new EventEmitter();
  const signal = watchTermination(events);
  const onDiscard = vi.fn(() => expect(readdirSync(root)).toEqual([]));
  const local = localEffects(signal, root, onDiscard);
  const run = vi.fn<LocalEffects['run']>(async (command, args) => {
    switch (command) {
      case 'psql':
        return args.at(-1)?.includes('pg_is_in_recovery') ? probe : JSON.stringify({ serverVersion: '17.5', database: 'example', rowCounts });
      case 'pg_dump':
        writeFileSync(args.at(-1) ?? '', 'mock plain bytes');
        break;
      case 'age':
        writeFileSync(args.at(-2) ?? '', cipher);
        break;
    }
    return '';
  });
  const put = vi.fn(async (_key: string, body: ObjectBody, checksum: string) => {
    if ('path' in body) expect(readdirSync(dirname(body.path))).toEqual([`${name}.dump.age`]);
    return checksum;
  });
  const effects = {
    ...local,
    now: () => clock,
    run,
    writer: vi.fn<Effects['writer']>(() => ({ put })),
    reader: vi.fn(() => reader),
    log: vi.fn<Effects['log']>(),
    alert: vi.fn<Effects['alert']>().mockResolvedValue(undefined),
  } satisfies Effects;
  const job = (mode: string, config: Env = mode === 'integrity' ? integrityEnv : env) => runBackupJob([mode], config, {
    ...effects,
    now: mode === 'backup' ? () => new Date('2026-03-02T02:37:00Z') : effects.now,
  }, signal);
  return { job, effects, root, events, put, onDiscard };
}

describe('backup', () => {
  it('probes first, encrypts, removes plaintext before any upload, and writes the compatible artefacts', async () => {
    const h = harness();
    expect(await h.job('backup', { ...writerEnv, POD_NAME: 'fake-pod', JOB_NAME: 'fake-job' })).toBe(0);
    expect(h.effects.run.mock.calls.map(([command]) => command)).toEqual(['psql', 'psql', 'pg_dump', 'age']);
    expect(h.effects.run.mock.calls[0]?.[1].at(-1)).toMatch(/pg_is_in_recovery.*transaction_read_only.*current_user[\s\S]*rolsuper[\s\S]*server_version_num/u);
    expect(h.effects.run.mock.calls[1]?.[1].at(-1)).toContain('{tenants,members,products}');
    const [, args, pgEnv] = h.effects.run.mock.calls[2] ?? [];
    expect(args).toEqual(expect.arrayContaining(['--format=custom', '--no-owner', '--no-privileges', '--schema=public', '--schema=drizzle']));
    expect(args?.join(' ')).not.toContain('fake');
    expect(pgEnv).toMatchObject({ PGHOST: 'db.example.invalid', PGDATABASE: 'example', PGPASSWORD: 'fake:pass' });
    for (const [, , connection] of h.effects.run.mock.calls.slice(0, 3)) {
      expect(connection).toMatchObject({ PGSSLMODE: 'verify-full', PGTARGETSESSIONATTRS: 'standby' });
    }
    const uploadBody = h.put.mock.calls[0]?.[1];
    if (!uploadBody || !('path' in uploadBody)) throw new Error('test expected an encrypted file upload');
    expect(h.effects.run.mock.calls[3]).toEqual([
      'age', ['--encrypt', '--recipient', recipient, '--output', uploadBody.path, args?.at(-1)],
    ]);
    expect(h.put.mock.calls.map(([key]) => key)).toEqual(suffixes.map((suffix) => base + suffix));
    expect(h.put.mock.calls[0]?.[2]).toBe(hexToS3Checksum(cipherHex));
    expect(h.put.mock.calls[1]?.slice(1)).toEqual([{ text: checksums }, hexToS3Checksum(hash(checksums))]);
    const [, body, checksum] = h.put.mock.calls[2] ?? [];
    if (!body || !('text' in body)) throw new Error('test expected a manifest upload');
    expect(JSON.parse(body.text)).toMatchObject({ ...manifest, origin: { pod: 'fake-pod', job: 'fake-job' } });
    expect(checksum).toBe(hexToS3Checksum(hash(body.text)));
    expect(h.effects.reader).not.toHaveBeenCalled();
    expect(h.effects.alert).not.toHaveBeenCalled();
    expect(h.onDiscard).toHaveBeenCalledTimes(1);
    expect(h.effects.log.mock.calls.map(([event]) => event.event)).toEqual([
      'plaintext-removed', 's3-checksum-sha256-confirmed', 'backup-completed', 'healthy',
    ]);
    expect(h.effects.log).toHaveBeenCalledWith({ level: 'info', mode: 'backup', event: 's3-checksum-sha256-confirmed' });
    expect(h.effects.log).toHaveBeenLastCalledWith({ level: 'info', mode: 'backup', event: 'healthy' });
    expect(h.effects.log).toHaveBeenCalledWith({
      level: 'info', mode: 'backup', event: 'backup-completed',
      objects: [
        { key: `${base}.dump.age`, bytes: cipher.length, sha256: cipherHex },
        { key: `${base}.sha256`, bytes: Buffer.byteLength(checksums), sha256: hash(checksums) },
        { key: `${base}.manifest.json`, bytes: Buffer.byteLength(body.text), sha256: hash(body.text) },
      ],
      manifest: {
        timestamp: manifest.timestamp, source: manifest.source, database: manifest.database, serverVersion: manifest.serverVersion,
        pgMajor: manifest.pgMajor, dumpBytes: manifest.dumpBytes, encryptedBytes: manifest.encryptedBytes,
        sha256Dump: dumpHex, sha256Encrypted: cipherHex, recipientSha256, rowCounts: core,
        origin: { pod: 'fake-pod', job: 'fake-job' },
      },
    });
    expect(readdirSync(h.root)).toEqual([]);
  });

  it.each([1, 2, 3])('waits for upload %i to confirm before logging completion', async (index) => {
    const h = harness();
    let confirm: (() => void) | undefined;
    let uploads = 0;
    h.put.mockImplementation(async (_key, _body, sum) => {
      if (++uploads !== index) return sum;
      return await new Promise<string>((resolve) => { confirm = () => resolve(sum); });
    });
    const job = h.job('backup', writerEnv);
    await vi.waitFor(() => expect(h.put).toHaveBeenCalledTimes(index));
    expect(h.effects.log.mock.calls.map(([event]) => event.event)).toEqual(['plaintext-removed']);
    if (!confirm) throw new Error('test expected a pending upload');
    confirm();
    expect(await job).toBe(0);
    expect(h.effects.log.mock.calls.map(([event]) => event.event)).toEqual([
      'plaintext-removed', 's3-checksum-sha256-confirmed', 'backup-completed', 'healthy',
    ]);
  });

  it('records UTF-8 byte sizes and excludes connection settings, credentials and unlisted manifest fields', async () => {
    const h = harness();
    const ageKey = 'AGE-SECRET-KEY-1' + 'A'.repeat(58);
    const config = {
      ...writerEnv, AWS_SESSION_TOKEN: 'fake-storage-token', ALERT_AWS_SESSION_TOKEN: 'fake-alert-token',
      ALERT_AWS_ACCESS_KEY_ID: 'fake-alert-id', ALERT_AWS_SECRET_ACCESS_KEY: 'fake-alert-secret', AGE_IDENTITY: ageKey,
      BACKUP_REHEARSAL: 'true', BACKUP_S3_ENDPOINT: 'https://storage.example.invalid', UNRELATED_CONFIG: 'fake-unrelated-env',
    };
    h.effects.run.mockResolvedValueOnce('t|on|backup_reader|f|170005').mockResolvedValueOnce(JSON.stringify({
      serverVersion: '17.5', database: 'example_é', rowCounts: core,
      host: 'db.example.invalid', port: 5432, url: dbUrl, password: 'fake:pass', futureField: 'fake-future-secret',
    }));
    expect(await h.job('backup', { ...config, POD_NAME: 'fake-pod', JOB_NAME: 'fake-job' })).toBe(0);
    const body = h.put.mock.calls[2]?.[1];
    if (!body || !('text' in body)) throw new Error('test expected a manifest upload');
    expect(Buffer.byteLength(body.text)).toBeGreaterThan(body.text.length);
    const completed = h.effects.log.mock.calls.find(([event]) => event.event === 'backup-completed')?.[0];
    expect(completed?.manifest?.database).toBe('unknown');
    expect(completed?.objects?.[2]).toEqual({ key: `${base}.manifest.json`, bytes: Buffer.byteLength(body.text), sha256: hash(body.text) });
    expect(Object.keys(completed?.manifest ?? {}).sort()).toEqual([
      'timestamp', 'source', 'database', 'serverVersion', 'pgMajor', 'dumpBytes', 'encryptedBytes',
      'sha256Dump', 'sha256Encrypted', 'recipientSha256', 'rowCounts', 'origin',
    ].sort());
    const logs = JSON.stringify(h.effects.log.mock.calls);
    for (const value of [
      dbUrl, 'db.example.invalid', '5432', 'backup_reader', 'fake:pass', 'fake%3Apass', recipient, ageKey,
      config.AWS_ACCESS_KEY_ID, config.AWS_SECRET_ACCESS_KEY, config.AWS_SESSION_TOKEN,
      config.ALERT_AWS_ACCESS_KEY_ID, config.ALERT_AWS_SECRET_ACCESS_KEY, config.ALERT_AWS_SESSION_TOKEN,
      config.BACKUP_S3_ENDPOINT, config.UNRELATED_CONFIG, 'fake-future-secret', 'mock plain bytes', cipher.toString(), 'rehearsal',
    ]) expect(logs).not.toContain(value);
  });

  it.each(['POD_NAME', 'JOB_NAME'])('does not log a URL or arbitrary text supplied as %s', async (field) => {
    const h = harness();
    const value = 'https://origin.example.invalid:5432/backup_reader';
    expect(await h.job('backup', { ...writerEnv, [field]: value })).toBe(0);
    expect(h.effects.log).toHaveBeenCalledWith(expect.objectContaining({ event: 'backup-completed', manifest: expect.objectContaining({ origin: 'unknown' }) }));
    expect(JSON.stringify(h.effects.log.mock.calls)).not.toContain(value);
  });

  it.each(['database', 'serverVersion', 'pod', 'job'])('redacts known secrets echoed in the completion manifest %s', async (field) => {
    const h = harness();
    const config = { ...writerEnv, AWS_SESSION_TOKEN: 'fake-storage-token' };
    const token = config.AWS_SESSION_TOKEN;
    const metadata = { serverVersion: '17.5', database: 'example', rowCounts: core, ...(['database', 'serverVersion'].includes(field) ? { [field]: token } : {}) };
    h.effects.run.mockResolvedValueOnce('t|on|backup_reader|f|170005').mockResolvedValueOnce(JSON.stringify(metadata));
    expect(await h.job('backup', { ...config, POD_NAME: field === 'pod' ? token : 'fake-pod', JOB_NAME: field === 'job' ? token : 'fake-job' })).toBe(0);
    const completed = h.effects.log.mock.calls.find(([event]) => event.event === 'backup-completed')?.[0];
    expect(JSON.stringify(completed)).toContain('[REDACTED]');
    expect(JSON.stringify(h.effects.log.mock.calls)).not.toContain(token);
  });

  it.each([
    ['wrong password', 'FATAL: password authentication failed for user "backup_reader"', 2],
    ['missing privilege', 'ERROR: permission denied for table members', 1],
    ['authentication after an unreachable address', 'Connection refused\nFATAL: password authentication failed for user "backup_reader"', 2],
    ...[
      'server does not support SSL, but SSL was required',
      'fe_sendauth: no password supplied',
      'unrecognised connection diagnostic',
      'FATAL: ' + 'x'.repeat(5_000),
    ].flatMap((message) => [
      ['permanent diagnostic after an unreachable address', 'connection to server at "db.example.invalid" failed: Connection refused\nconnection to server at "db.example.invalid" failed: ' + message, 2] as const,
      ['permanent diagnostic before an unreachable address', 'connection to server at "db.example.invalid" failed: ' + message + '\nconnection to server at "db.example.invalid" failed: Connection refused', 2] as const,
    ]),
  ] as const)('logs %s without retrying or putting detail in the alert', async (_title, detail, exitCode) => {
    const h = harness();
    h.effects.run.mockRejectedValueOnce(commandFailure(detail, exitCode));
    expect(await h.job('backup', writerEnv)).toBe(1);
    expect(h.effects.run).toHaveBeenCalledTimes(1);
    expect(h.effects.log).toHaveBeenCalledExactlyOnceWith({
      level: 'error', mode: 'backup', event: 'failed', reason: 'psql failed', ...commandFailure(detail, exitCode).diagnostics,
    });
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith('Together database backup (backup) failed: psql failed');
  });

  it.each([
    ['refused', 'unreachable'], ['unreachable', 'unreachable'], ['no-route', 'unreachable'],
    ['connection-timed-out', 'timeout'], ['timeout', 'timeout'], ['timeout-no-password', 'timeout'],
    ['dns', 'dns'], ['dns-no-password', 'dns'], ['multi-address', 'unreachable'],
  ] as const)('retries the complete captured %s probe failure and completes on attempt two', async (name, cause) => {
    const h = harness();
    const detail = captured(name);
    h.effects.run.mockRejectedValueOnce(commandFailure(detail, 2));
    expect(await h.job('backup', writerEnv)).toBe(0);
    expect(h.effects.run.mock.calls.map(([command]) => command)).toEqual(['psql', 'psql', 'psql', 'pg_dump', 'age']);
    expect(h.effects.run.mock.calls[0]?.[2]).toMatchObject({ PGCONNECT_TIMEOUT: '15' });
    expect(h.effects.run.mock.calls[1]?.[2]).toMatchObject({ PGCONNECT_TIMEOUT: '15' });
    expect(h.effects.run.mock.calls[2]?.[2]).toMatchObject({ PGCONNECT_TIMEOUT: '15' });
    expect(h.effects.log).toHaveBeenCalledWith({
      level: 'warn', mode: 'backup', event: 'connection-probe-retry', reason: 'psql failed',
      cause, tool: 'psql', exitCode: 2, signal: null, attempt: 1,
    });
    expect(h.put).toHaveBeenCalledTimes(3);
    expect(h.effects.log.mock.calls.map(([event]) => event.event)).toEqual([
      'connection-probe-retry', 'plaintext-removed', 's3-checksum-sha256-confirmed', 'backup-completed', 'healthy',
    ]);
    const logs = JSON.stringify(h.effects.log.mock.calls);
    for (const value of ['192.0.2.', '198.51.100.', '2001:db8:', 'example.invalid', 'Is the server running', '/dev/null']) expect(logs).not.toContain(value);
    expect(h.effects.alert).not.toHaveBeenCalled();
  });

  it.each([
    captured('no-password'),
    '\tIs the server running on that host and accepting TCP/IP connections?\n',
    captured('refused').replace('connections?', 'connections? extra'),
    captured('refused').slice(0, captured('refused').indexOf('\t') + 1),
    captured('refused').slice(0, -3),
    captured('refused').slice(0, -1),
    captured('dns') + '\tIs the server running on that host and accepting TCP/IP connections?\n',
    'FATAL: password authentication failed for user "backup_reader"\n\tIs the server running on that host and accepting TCP/IP connections?\n',
    captured('refused').replace('\n\t', '\n\n\t'),
    captured('refused') + '\tIs the server running on that host and accepting TCP/IP connections?\n',
    captured('refused') + 'LOCALIZED: 28P01: connection timed out\n',
    'LOCALIZED: 28P01: connection timed out\n' + captured('refused'),
    'LOCALIZED: 28P01: connection timed out\n',
    'FATAL: connection timed out\n' + captured('refused'),
    captured('refused') + 'ERROR: Connection refused\n',
    'WARNING: password file "/dev/null" is not a plain fil\n' + captured('dns'),
  ])('does not retry a permanent, orphaned, altered or truncated captured diagnostic %#', async (detail) => {
    const h = harness();
    h.effects.run.mockRejectedValueOnce(commandFailure(detail, 2));
    expect(await h.job('backup', writerEnv)).toBe(1);
    expect(h.effects.run).toHaveBeenCalledTimes(1);
    expect(h.put).not.toHaveBeenCalled();
    expect(h.effects.log).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: 'failed' }));
    expect(h.effects.alert).toHaveBeenCalledTimes(1);
  });

  it.each(['age-header', 'age-nonce', 'age-body'])('exits one without completion for captured %s disk exhaustion', async (name) => {
    const h = harness();
    const run = h.effects.run.getMockImplementation();
    h.effects.run.mockImplementation(async (command, args, pgEnv) => {
      if (command === 'age') throw commandFailure(captured(name), 1, 'age');
      return await run?.(command, args, pgEnv) ?? '';
    });
    expect(await h.job('backup', writerEnv)).toBe(1);
    expect(h.put).not.toHaveBeenCalled();
    expect(h.effects.log).toHaveBeenCalledExactlyOnceWith({
      level: 'error', mode: 'backup', event: 'failed', reason: 'age failed', cause: 'disk-full', tool: 'age', exitCode: 1, signal: null,
    });
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith('Together database backup (backup) failed: age failed');
  });

  it('stops after three unreachable probes without dumping or uploading', async () => {
    const h = harness();
    h.effects.run.mockRejectedValue(commandFailure('timeout expired', 2));
    expect(await h.job('backup', writerEnv)).toBe(1);
    expect(h.effects.run).toHaveBeenCalledTimes(3);
    expect(h.put).not.toHaveBeenCalled();
    expect(h.effects.alert).toHaveBeenCalledTimes(1);
  });

  it('aborts the wait between connection probes on termination', async () => {
    const h = harness();
    h.effects.run.mockRejectedValueOnce(commandFailure('Connection refused', 2));
    const job = h.job('backup', writerEnv);
    await vi.waitFor(() => expect(h.effects.log).toHaveBeenCalledWith(expect.objectContaining({ event: 'connection-probe-retry' })));
    h.events.emit('SIGTERM');
    expect(await job).toBe(1);
    expect(h.effects.run).toHaveBeenCalledTimes(1);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('SIGTERM'));
  });

  it.each([2, 3])('never retries a network failure at command %i after the first probe', async (step) => {
    const h = harness();
    const run = h.effects.run.getMockImplementation();
    let calls = 0;
    h.effects.run.mockImplementation(async (command, args, pgEnv) => {
      if (++calls === step) throw commandFailure('Connection refused', 2, command);
      return await run?.(command, args, pgEnv) ?? '';
    });
    expect(await h.job('backup', writerEnv)).toBe(1);
    expect(h.effects.run).toHaveBeenCalledTimes(step);
    expect(h.effects.log).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'connection-probe-retry' }));
  });

  it('allows single-node-read-only and records that source', async () => {
    const h = harness({ probe: 'f|on|backup_reader|f|170005' });
    expect(await h.job('backup', { ...writerEnv, BACKUP_SOURCE_KIND: 'single-node-read-only' })).toBe(0);
    for (const [, , connection] of h.effects.run.mock.calls.slice(0, 3)) {
      expect(connection).toMatchObject({
        PGSSLMODE: 'verify-full', PGTARGETSESSIONATTRS: 'read-only', PGOPTIONS: '-c default_transaction_read_only=on',
      });
    }
    const body = h.put.mock.calls[2]?.[1];
    expect(body && 'text' in body && JSON.parse(body.text)).toMatchObject({ source: 'single-node-read-only' });
  });

  it.each([
    ['read-replica', 'f|on|backup_reader|f|170005', 'pg_is_in_recovery() is false'],
    ['single-node-read-only', 'f|off|backup_reader|f|170005', 'transaction_read_only is off'],
    ['single-node-read-only', 'f|on|other|f|170005', 'current_user does not match'],
    ['single-node-read-only', 'f|on|backup_reader|t|170005', 'superuser'],
    ['read-replica', 't|on|backup_reader|f|160005', 'not PostgreSQL 17'],
  ])('stops %s before dumping for failed probe %s', async (kind, probe, reason) => {
    const h = harness({ probe });
    expect(await h.job('backup', { ...writerEnv, BACKUP_SOURCE_KIND: kind })).toBe(1);
    expect(h.effects.run).toHaveBeenCalledTimes(1);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(reason));
  });

  it.each([['BACKUP_SOURCE_KIND', 'primary'], ['BACKUP_AGE_RECIPIENT', 'AGE-SECRET-KEY-']])('refuses invalid %s before making a connection', async (key, value) => {
    const h = harness();
    expect(await h.job('backup', { ...writerEnv, [key]: value })).toBe(1);
    expect(h.effects.run).not.toHaveBeenCalled();
    expect(h.effects.alert).toHaveBeenCalledTimes(1);
  });

  it.each([
    [undefined, 'missing'], [' ', 'missing'], ['A'.repeat(64), 'invalid'],
    ['a'.repeat(64), 'age recipient does not match'], [hash(`${recipient}\n`), 'age recipient does not match'],
  ])('does not connect with a missing, invalid or mismatched recipient pin (%j)', async (pin, reason) => {
    const h = harness();
    expect(await h.job('backup', { ...writerEnv, BACKUP_AGE_RECIPIENT_SHA256: pin })).toBe(1);
    expect(h.effects.run).not.toHaveBeenCalled();
    expect(h.effects.writer).not.toHaveBeenCalled();
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`${reason} BACKUP_AGE_RECIPIENT_SHA256`));
  });

  it('uploads all three objects before alerting on a missing core table', async () => {
    const h = harness({ rowCounts: { members: 2, tenants: 1 } });
    expect(await h.job('backup', writerEnv)).toBe(1);
    expect(h.put).toHaveBeenCalledTimes(3);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('missing core tables'));
    expect(h.effects.log.mock.calls.map(([event]) => event.event)).toEqual([
      'plaintext-removed', 's3-checksum-sha256-confirmed', 'failed',
    ]);
  });

  it('lets just one of two interleaved jobs create the three backup objects', async () => {
    const stored = new Map<string, string>();
    let releaseFirst: (() => void) | undefined;
    const send = vi.fn().mockImplementation(async ({ input }: {
      input: { Key?: string; Body: unknown; IfNoneMatch?: string; ChecksumSHA256: string };
    }) => {
      const { Key, Body, IfNoneMatch, ChecksumSHA256 } = input;
      expect(IfNoneMatch).toBe('*');
      if (Key === undefined) throw new Error('test expected an object key');
      const content = Body instanceof Readable ? await text(Body) : String(Body);
      if (Key === `${base}.dump.age`) {
        if (releaseFirst) releaseFirst();
        else await new Promise<void>((resolve) => { releaseFirst = resolve; });
      }
      if (stored.has(Key)) {
        throw Object.assign(new Error('test precondition failure'), { $metadata: { httpStatusCode: 412 } });
      }
      stored.set(Key, content);
      return { ChecksumSHA256 };
    });
    const jobs = [harness(), harness()];
    const signal = new AbortController().signal;
    for (const h of jobs) h.effects.writer.mockImplementation((settings) => s3Writer(settings, { send }, signal));
    const results = await Promise.all(jobs.map((h, index) => h.job('backup', { ...writerEnv, POD_NAME: `fake-pod-${index}` })));
    expect(results.toSorted()).toEqual([0, 1]);
    expect(send.mock.calls.map(([command]) => command.input.Key)).toEqual([
      `${base}.dump.age`, `${base}.dump.age`, `${base}.sha256`, `${base}.manifest.json`,
    ]);
    expect(stored.get(`${base}.dump.age`)).toBe(cipher.toString());
    expect(stored.get(`${base}.sha256`)).toBe(checksums);
    expect(JSON.parse(stored.get(`${base}.manifest.json`) ?? '')).toMatchObject({ origin: { pod: `fake-pod-${results.indexOf(0)}` } });
    expect(jobs[results.indexOf(1)]?.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('S3 backup object already exists'));
    expect(jobs[results.indexOf(0)]?.effects.alert).not.toHaveBeenCalled();
  });

  it.each([1, 2, 3])('fails if upload %i does not receive a matching SHA-256', async (index) => {
    const h = harness();
    let n = 0;
    h.put.mockImplementation(async (_key, _body, sum) => ++n === index ? 'wrong' : sum);
    expect(await h.job('backup', writerEnv)).toBe(1);
    expect(h.put).toHaveBeenCalledTimes(index);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('did not confirm the uploaded SHA-256'));
    expect(h.effects.log.mock.calls.map(([event]) => event.event)).toEqual(['plaintext-removed', 'failed']);
    expect(readdirSync(h.root)).toEqual([]);
  });

  it.each([1, 2, 3])('never logs completion when upload %i rejects', async (index) => {
    const h = harness();
    let uploads = 0;
    h.put.mockImplementation(async (_key, _body, sum) => {
      if (++uploads === index) throw new BackupFailure('S3 upload failed');
      return sum;
    });
    expect(await h.job('backup', writerEnv)).toBe(1);
    expect(h.put).toHaveBeenCalledTimes(index);
    expect(h.effects.log.mock.calls.map(([event]) => event.event)).toEqual(['plaintext-removed', 'failed']);
    expect(readdirSync(h.root)).toEqual([]);
  });

  it('removes plaintext and partial ciphertext when age fails', async () => {
    const h = harness();
    const run = h.effects.run.getMockImplementation();
    h.effects.run.mockImplementation(async (command, args, pgEnv) => {
      if (command !== 'age') return await run?.(command, args, pgEnv) ?? '';
      expect(readdirSync(dirname(args.at(-1) ?? ''))).toEqual([`${name}.dump`]);
      writeFileSync(args.at(-2) ?? '', 'partial ciphertext');
      throw new Error('test encryption failure');
    });
    expect(await h.job('backup', writerEnv)).toBe(1);
    expect(readdirSync(h.root)).toEqual([]);
    expect(h.put).not.toHaveBeenCalled();
    expect(h.effects.alert).toHaveBeenCalledTimes(1);
  });

  it.each(['error', 'SIGTERM', 'SIGINT', 'uncaughtException'])('removes partial plaintext after %s', async (failure) => {
    const h = harness();
    h.effects.run.mockImplementationOnce(async () => 't|on|backup_reader|f|170005');
    h.effects.run.mockImplementationOnce(async () => JSON.stringify({ serverVersion: '17.5', database: 'example', rowCounts: core }));
    h.effects.run.mockImplementationOnce(async (_command, args) => {
      writeFileSync(args.at(-1) ?? '', 'partial plaintext');
      if (failure === 'error') throw new Error(dbUrl);
      h.events.emit(failure, new Error(dbUrl));
      return '';
    });
    expect(await h.job('backup', writerEnv)).toBe(1);
    expect(readdirSync(h.root)).toEqual([]);
    expect(h.onDiscard).toHaveBeenCalledTimes(1);
    expect(h.put).not.toHaveBeenCalled();
    expect(h.effects.alert).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([...h.effects.log.mock.calls, ...h.effects.alert.mock.calls])).not.toContain(dbUrl);
    if (failure.startsWith('SIG')) expect(h.effects.alert).toHaveBeenCalledWith(expect.stringContaining(failure));
  });
});

describe('monitor', () => {
  it('passes a fresh triplet and reads its legacy manifest without fetching the dump', async () => {
    const r = fakeReader(triplet(base), earlierBackupAt(base));
    const h = harness({ reader: r });
    expect(await h.job('monitor')).toBe(0);
    expect(r.get).toHaveBeenCalledExactlyOnceWith(`${base}.manifest.json`);
    expect(h.effects.writer).not.toHaveBeenCalled();
    expect(h.effects.log).toHaveBeenCalledExactlyOnceWith({
      level: 'info', mode: 'monitor', event: 'healthy', origin: 'legacy', backupKey: base, encryptedBytes: cipher.length, ageHours: 4,
    });
  });

  it('logs the origin identifiers without copying other manifest fields', async () => {
    const origin = { pod: 'fake-pod', job: 'fake-job', extra: 'fake-secret' };
    const r = fakeReader(triplet(base), { [`${base}.manifest.json`]: JSON.stringify({ ...manifest, origin }) });
    const h = harness({ reader: r });
    expect(await h.job('monitor')).toBe(0);
    expect(h.effects.log).toHaveBeenCalledExactlyOnceWith({
      level: 'info', mode: 'monitor', event: 'healthy', origin: { pod: 'fake-pod', job: 'fake-job' },
      backupKey: base, encryptedBytes: cipher.length, ageHours: 4,
    });
  });

  it.each([
    ['absent', []],
    ['incomplete', [...triplet(asKey('2026-03-01')), ...triplet(base).slice(0, 2)]],
    ['empty', triplet(base).map((obj) => ({ ...obj, size: 0 }))],
    ['stale at 36 hours', triplet(asKey('2026-02-28', '190000'))],
    ['more than five minutes in the future', triplet(asKey('2026-03-02', '070501'))],
  ])('alerts when the newest dump is %s', async (_title, objects) => {
    const h = harness({ reader: fakeReader(objects) });
    expect(await h.job('monitor')).toBe(1);
    expect(h.effects.alert).toHaveBeenCalledTimes(1);
  });

  it('accepts a run up to five minutes in the future', async () => {
    const h = harness({ reader: fakeReader(triplet(asKey('2026-03-02', '070500'))) });
    expect(await h.job('monitor')).toBe(0);
  });

  it.each([false, true])('uses timestamps in the keys even after an old set is copied (fresh set present: %s)', async (hasFreshSet) => {
    const old = asKey('2026-02-28');
    const list = [...triplet(old), ...(hasFreshSet ? triplet(base) : [])];
    const data = fakeReader(list);
    const send = vi.fn().mockImplementation(async (command: { constructor: { name: string }; input: { Key?: string } }) => {
      if (command.constructor.name === 'GetObjectCommand') return { Body: await data.get(command.input.Key ?? '') };
      return { Contents: list.map(({ key, size }) => ({ Key: key, Size: size, LastModified: key.startsWith(old) ? now : new Date(0) })) };
    });
    const signal = new AbortController().signal;
    const h = harness({ reader: s3Reader(settingsFrom(env), { send }, signal) });
    expect(await h.job('monitor')).toBe(hasFreshSet ? 0 : 1);
    expect(data.get).toHaveBeenCalledExactlyOnceWith(`${hasFreshSet ? base : old}.manifest.json`);
    if (!hasFreshSet) expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('not younger than 36 hours'));
  });

  it.each([
    ['invalid JSON', '{'],
    ['invalid fields', JSON.stringify({ ...manifest, sha256Encrypted: 'bad' })],
    ['mismatched object', JSON.stringify({ ...manifest, timestamp: '20260101T000000Z' })],
    ['wrong size', JSON.stringify({ ...manifest, encryptedBytes: 1 })],
    ['missing table', JSON.stringify({ ...manifest, rowCounts: { tenants: 1, products: 1 } })],
    ['oversized body', ' '.repeat(64 * 1024 + 1)],
  ])('rejects a manifest with %s', async (_title, text) => {
    const h = harness({ reader: fakeReader(triplet(base), { [`${base}.manifest.json`]: text }) });
    expect(await h.job('monitor')).toBe(1);
    expect(h.effects.alert).toHaveBeenCalledTimes(1);
  });
});

describe('integrity', () => {
  it('checks the newest complete triplet, then removes the downloaded file', async () => {
    const r = fakeReader([...triplet(base), ...triplet(asKey('2026-03-03')).slice(0, 1)]);
    const h = harness({ reader: r });
    expect(await h.job('integrity')).toBe(0);
    expect(r.get.mock.calls.flat()).toEqual([`${base}.manifest.json`, `${base}.sha256`, `${base}.dump.age`]);
    expect(h.effects.run).not.toHaveBeenCalled();
    expect(h.effects.writer).not.toHaveBeenCalled();
    expect(readdirSync(h.root)).toEqual([]);
  });

  it('requires a valid pin before creating the storage reader', async () => {
    for (const [config, reason] of [[env, 'missing'], [{ ...env, BACKUP_AGE_RECIPIENT_SHA256: 'not-a-pin' }, 'invalid']] as const) {
      const h = harness();
      expect(await h.job('integrity', config)).toBe(1);
      expect(h.effects.reader).not.toHaveBeenCalled();
      expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`${reason} BACKUP_AGE_RECIPIENT_SHA256`));
    }
  });

  it.each(['013700', '033700'])('selects the pinned set when the legacy set ran at %s UTC', async (time) => {
    const legacy = asKey('2026-03-02', time);
    const r = fakeReader([...triplet(base), ...triplet(legacy)], earlierBackupAt(legacy));
    const h = harness({ reader: r });
    expect(await h.job('integrity')).toBe(0);
    const checked = [`${base}.manifest.json`, `${base}.sha256`, `${base}.dump.age`];
    expect(r.get.mock.calls.flat()).toEqual(time === '033700' ? [`${legacy}.manifest.json`, ...checked] : checked);
    const skipped = { level: 'warn', mode: 'integrity', event: 'backups-without-recipient-pin-skipped', backupKeys: [legacy] };
    if (time === '033700') expect(h.effects.log).toHaveBeenCalledWith(skipped);
    else expect(h.effects.log).not.toHaveBeenCalledWith(skipped);
  });

  it('fails when the only pinned set is three days old even with newer complete sets', async () => {
    const earlier = asKey('2026-03-05', '010000');
    const latest = asKey('2026-03-05', '020000');
    const r = fakeReader([...triplet(base), ...triplet(earlier), ...triplet(latest)], {
      ...earlierBackupAt(earlier), ...earlierBackupAt(latest),
    });
    const h = harness({ reader: r, clock: new Date('2026-03-05T02:37:00Z') });
    expect(await h.job('integrity')).toBe(1);
    expect(r.get.mock.calls.flat()).toEqual([`${latest}.manifest.json`, `${earlier}.manifest.json`, `${base}.manifest.json`]);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('not younger than 36 hours'));
    expect(h.effects.log).toHaveBeenLastCalledWith({
      level: 'error', mode: 'integrity', event: 'failed', cause: 'unknown', backupKey: base, ageHours: 72,
      reason: 'newest backup is not younger than 36 hours',
    });
  });

  it('checks a pinned set one second inside the 36-hour limit', async () => {
    const h = harness({ clock: new Date('2026-03-03T14:36:59Z') });
    expect(await h.job('integrity')).toBe(0);
    expect(h.effects.alert).not.toHaveBeenCalled();
    expect(h.effects.log).toHaveBeenCalledExactlyOnceWith({
      level: 'info', mode: 'integrity', event: 'healthy', backupKey: base, ageHours: 35,
    });
  });

  it('rejects a pinned set that reaches 36 hours while reading its manifest', async () => {
    let clock = new Date('2026-03-03T14:36:59Z');
    const r = fakeReader();
    const h = harness({ reader: {
      ...r,
      get: async (key) => {
        const body = await r.get(key);
        if (key === `${base}.manifest.json`) clock = new Date('2026-03-03T14:37:00Z');
        return body;
      },
    } });
    h.effects.now = () => clock;
    const reason = 'newest backup is not younger than 36 hours';
    expect(await h.job('integrity')).toBe(1);
    expect(r.get).toHaveBeenCalledExactlyOnceWith(`${base}.manifest.json`);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(reason));
    expect(h.effects.log).toHaveBeenLastCalledWith({
      level: 'error', mode: 'integrity', event: 'failed', cause: 'unknown', backupKey: base, ageHours: 36, reason,
    });
  });

  it('skips a newer set without a pin even when its recorded table list differs', async () => {
    const legacy = asKey('2026-03-02', '033700');
    const r = fakeReader([...triplet(legacy), ...triplet(base)], earlierBackupAt(legacy, { tenants: 1 }));
    const h = harness({ reader: r });
    expect(await h.job('integrity')).toBe(0);
    expect(r.get.mock.calls.flat()).toEqual([`${legacy}.manifest.json`, `${base}.manifest.json`, `${base}.sha256`, `${base}.dump.age`]);
    expect(h.effects.log).toHaveBeenCalledWith({
      level: 'warn', mode: 'integrity', event: 'backups-without-recipient-pin-skipped', backupKeys: [legacy],
    });
  });

  it.each([
    ['invalid JSON', '{', 'invalid backup manifest JSON'],
    ['a JSON array', '[]', 'invalid backup manifest fields'],
    ['a JSON null', 'null', 'invalid backup manifest fields'],
    ['a JSON string', '"example"', 'invalid backup manifest fields'],
    ['a pinned invalid object', JSON.stringify({ recipientSha256 }), 'invalid backup manifest fields'],
    ['an object with a null pin', JSON.stringify({ recipientSha256: null }), 'invalid backup manifest fields'],
    ['an unpinned rehearsal object', '{"rehearsal":true}', 'rehearsal backup requires BACKUP_REHEARSAL=true'],
  ])('stops at a newer manifest containing %s', async (_title, body, reason) => {
    const latest = asKey('2026-03-02', '033700');
    const r = fakeReader([...triplet(latest), ...triplet(base)], { [`${latest}.manifest.json`]: body });
    const h = harness({ reader: r });
    expect(await h.job('integrity')).toBe(1);
    expect(r.get).toHaveBeenCalledExactlyOnceWith(`${latest}.manifest.json`);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(reason));
  });

  it('refuses a prefix with no pinned set', async () => {
    const r = fakeReader(triplet(base), earlierBackupAt(base));
    const h = harness({ reader: r });
    expect(await h.job('integrity')).toBe(1);
    expect(r.get).toHaveBeenCalledExactlyOnceWith(`${base}.manifest.json`);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('no complete backup with recipientSha256'));
    expect(h.effects.log).toHaveBeenCalledWith({
      level: 'warn', mode: 'integrity', event: 'backups-without-recipient-pin-skipped', backupKeys: [base],
    });
  });

  it('refuses a mismatching pin rather than falling back to an older pinned set', async () => {
    const r = fakeReader([...triplet(base), ...triplet(asKey('2026-03-01'))], {
      [`${base}.manifest.json`]: JSON.stringify({ ...manifest, recipientSha256: 'a'.repeat(64) }),
    });
    const h = harness({ reader: r });
    expect(await h.job('integrity')).toBe(1);
    expect(r.get).toHaveBeenCalledExactlyOnceWith(`${base}.manifest.json`);
    const reason = 'backup manifest does not match BACKUP_AGE_RECIPIENT_SHA256';
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(reason));
    expect(h.effects.log).toHaveBeenCalledExactlyOnceWith({
      level: 'error', mode: 'integrity', event: 'failed', cause: 'unknown', backupKey: base, ageHours: 4, reason,
    });
  });

  it('skips complete sets beyond the clock skew in integrity but rejects the newest in monitor', async () => {
    const future = asKey('2026-03-02', '070501');
    const r = fakeReader([...triplet(future), ...triplet(base)]);
    const integrity = harness({ reader: r });
    expect(await integrity.job('integrity')).toBe(0);
    expect(r.get.mock.calls.flat()).toEqual([`${base}.manifest.json`, `${base}.sha256`, `${base}.dump.age`]);
    expect(integrity.effects.log).toHaveBeenCalledWith({
      level: 'warn', mode: 'integrity', event: 'future-backups-skipped', backupKeys: [future],
    });
    r.get.mockClear();
    const monitor = harness({ reader: r });
    expect(await monitor.job('monitor')).toBe(1);
    expect(r.get).toHaveBeenCalledExactlyOnceWith(`${future}.manifest.json`);
    expect(monitor.effects.log).toHaveBeenCalledExactlyOnceWith({
      level: 'error', mode: 'monitor', event: 'failed', cause: 'unknown', reason: 'newest backup is more than five minutes in the future', origin: 'unknown',
      backupKey: future, encryptedBytes: cipher.length, ageHours: 0,
    });
  });

  it.each([
    ['wrong pgMajor', '.manifest.json', JSON.stringify({ ...manifest, pgMajor: 16 })],
    ['zero count', '.manifest.json', JSON.stringify({ ...manifest, rowCounts: { ...core, tenants: 0 } })],
    ['wrong checksum line', '.sha256', checksums.replace(dumpHex, 'a'.repeat(64))],
    ['wrong ciphertext SHA', '.dump.age', Buffer.concat([cipher.subarray(0, -1), Buffer.from('!')])],
    ['missing age header', '.dump.age', Buffer.alloc(cipher.length, 0x41)],
  ])('alerts and cleans up for %s', async (_title, suffix, value) => {
    const h = harness({ reader: fakeReader(triplet(base), { [`${base}${suffix}`]: value }) });
    expect(await h.job('integrity')).toBe(1);
    expect(h.effects.alert).toHaveBeenCalledTimes(1);
    expect(readdirSync(h.root)).toEqual([]);
  });
});

describe('retention-check', () => {
  it('requires 35 UTC days and tolerates two additional complete days, fetching only manifests', async () => {
    for (const length of [35, 37]) {
      const objects = history(length);
      const r = fakeReader(objects);
      expect(await harness({ reader: r }).job('retention-check')).toBe(0);
      expect(r.get.mock.calls.flat()).toEqual(objects.map(({ key }) => key).filter((key) => key.endsWith('.manifest.json')));
    }
  });

  it('accepts a prefix that started today when the expected day is complete', async () => {
    const h = harness({ reader: fakeReader(history(1)) });
    expect(await h.job('retention-check', { ...env, BACKUP_RETENTION_START_DATE: '2026-03-02' })).toBe(0);
  });

  it('counts a set exactly five minutes ahead on the current UTC day', async () => {
    const h = harness({ reader: fakeReader(triplet(asKey('2026-03-02', '070500'))) });
    expect(await h.job('retention-check', { ...env, BACKUP_RETENTION_START_DATE: '2026-03-02' })).toBe(0);
    expect(h.effects.alert).not.toHaveBeenCalled();
  });

  it.each([true, false])('rejects a set five minutes and one second ahead on the same UTC day (complete: %s)', async (complete) => {
    const future = triplet(asKey('2026-03-02', '070501'));
    const h = harness({ reader: fakeReader([...triplet(base), ...(complete ? future : future.slice(0, 2))]) });
    expect(await h.job('retention-check', { ...env, BACKUP_RETENTION_START_DATE: '2026-03-02' })).toBe(1);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('more than five minutes in the future'));
  });

  it('requires the extended table list only from the newest complete set', async () => {
    const incomplete = asKey('2026-03-02', '033700');
    const r = fakeReader([...triplet(asKey('2026-03-01')), ...triplet(incomplete).slice(0, 2), ...triplet(base)], {
      [`${base}.manifest.json`]: JSON.stringify({ ...manifest, rowCounts: { ...core, example_extra: 4 } }),
    });
    const h = harness({ reader: r });
    expect(await h.job('retention-check', {
      ...env, BACKUP_RETENTION_START_DATE: '2026-03-01', CORE_TABLES: 'tenants,members,products,example_extra',
    })).toBe(0);
    expect(h.effects.alert).not.toHaveBeenCalled();
  });

  it('fails when the newest complete set is missing a configured table', async () => {
    const latest = asKey('2026-03-02', '033700');
    const r = fakeReader([...triplet(base), ...triplet(latest)], earlierBackupAt(latest, { tenants: 1, members: 2 }));
    const h = harness({ reader: r });
    expect(await h.job('retention-check', { ...env, BACKUP_RETENTION_START_DATE: '2026-03-02' })).toBe(1);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('backup manifest is missing core tables'));
  });

  it.each<[string, Record<string, number>, string]>([
    ['no row counts', {}, 'backup manifest records no row counts'],
    ['an invalid row count', { tenants: -1 }, 'invalid backup manifest fields'],
    ['only a count for an empty table name', { '': 1 }, 'invalid backup manifest fields'],
  ])('fails when an older complete set has %s', async (_title, rowCounts, reason) => {
    const older = asKey('2026-03-01');
    const r = fakeReader([...triplet(base), ...triplet(older)], earlierBackupAt(older, rowCounts));
    const h = harness({ reader: r });
    expect(await h.job('retention-check', { ...env, BACKUP_RETENTION_START_DATE: '2026-03-01' })).toBe(1);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(reason));
  });

  it.each([
    ['empty prefix', '2026-03-02', []],
    ['gap after start', '2026-02-28', [...history(1), ...triplet(asKey('2026-02-28'))]],
    ['no backup today', '2026-03-01', triplet(asKey('2026-03-01'))],
    ['blank start date', ' \t', history(1)],
    ['start date outside the window', '2024-02-29', history(34)],
  ])('does not waive required backups for %s', async (_title, date, objects) => {
    const h = harness({ reader: fakeReader(objects) });
    expect(await h.job('retention-check', { ...env, BACKUP_RETENTION_START_DATE: date })).toBe(1);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('missing daily backup in the 35-day retention window'));
  });

  it('refuses a future start date before opening storage even if yesterday has a complete set', async () => {
    const h = harness({ reader: fakeReader(triplet(asKey('2026-03-01'))) });
    expect(await h.job('retention-check', { ...env, BACKUP_RETENTION_START_DATE: '2026-03-03' })).toBe(1);
    expect(h.effects.reader).not.toHaveBeenCalled();
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('BACKUP_RETENTION_START_DATE is later than the current UTC day'));
  });

  it('warns about an incomplete set when a valid complete set covers the same UTC day', async () => {
    const incomplete = asKey('2026-03-02', '013700');
    const r = fakeReader([...triplet(incomplete).slice(0, 2), ...history(35)], earlierBackupAt(base));
    const h = harness({ reader: r });
    expect(await h.job('retention-check')).toBe(0);
    expect(r.get).not.toHaveBeenCalledWith(`${incomplete}.manifest.json`);
    expect(h.effects.log.mock.calls.flat()).toEqual([
      { level: 'warn', mode: 'retention-check', event: 'incomplete-backups-skipped', backupKeys: [incomplete] },
      { level: 'info', mode: 'retention-check', event: 'healthy', incompleteSets: 1 },
    ]);
    expect(h.effects.alert).not.toHaveBeenCalled();
  });

  it('alerts when a UTC day only has an incomplete set', async () => {
    const h = harness({ reader: fakeReader(history(35).filter(({ key }) => key !== `${base}.manifest.json`)) });
    expect(await h.job('retention-check')).toBe(1);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('without a complete set on the same UTC day'));
  });

  it.each([
    ['empty fields', '{}', 'invalid backup manifest fields'],
    ['a manifest from another day', JSON.stringify(manifest), 'does not match the PostgreSQL 17 artefacts'],
  ])('alerts for %s in the middle of the window even with another complete set on that day', async (_title, body, reason) => {
    const middle = '2026-02-13';
    const invalid = asKey(middle);
    const r = fakeReader([...triplet(asKey(middle, '010000')), ...history(35)], { [`${invalid}.manifest.json`]: body });
    const h = harness({ reader: r });
    expect(await h.job('retention-check')).toBe(1);
    expect(r.get).toHaveBeenCalledWith(`${invalid}.manifest.json`);
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(reason));
  });

  it.each(['2026-02-29', '2026-04-31', '2026-3-02', '2026-03-02T00:00:00Z'])('rejects invalid UTC start date %s before listing', async (date) => {
    const h = harness();
    expect(await h.job('retention-check', { ...env, BACKUP_RETENTION_START_DATE: date })).toBe(1);
    expect(h.effects.reader).not.toHaveBeenCalled();
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('invalid BACKUP_RETENTION_START_DATE'));
  });

  it.each([
    ['missing day', history(34)],
    ['expired object', history(38)],
    ['future day', [...history(35), ...triplet(asKey('2026-03-03'))]],
    ['unknown suffix', [...history(35), { key: `${base}.dump`, size: 10 }]],
    ['invalid date', [...history(35), ...triplet(asKey('2026-02-31'))]],
  ])('alerts for %s', async (_title, objects) => {
    const h = harness({ reader: fakeReader(objects) });
    expect(await h.job('retention-check')).toBe(1);
    expect(h.effects.writer).not.toHaveBeenCalled();
    expect(h.effects.alert).toHaveBeenCalledTimes(1);
  });
});

it.each(['', ' \t\n'])('uses defaults for blank optional variables (%j)', async (blank) => {
  const h = harness();
  expect(await h.job('backup', {
    ...writerEnv, BACKUP_SOURCE_KIND: blank, BACKUP_DB_ROLE: blank, BACKUP_S3_PREFIX: blank, CORE_TABLES: blank,
    BACKUP_S3_ENDPOINT: blank, ALERT_SNS_ENDPOINT: blank, ALERT_AWS_REGION: blank, POD_NAME: blank, JOB_NAME: blank,
  })).toBe(0);
  expect(h.effects.writer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prefix: 'neon', endpoint: undefined, rehearsal: false }));
  expect(h.effects.log).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'invalid-alert-region' }));
  const body = h.put.mock.calls[2]?.[1];
  expect(body && 'text' in body && JSON.parse(body.text)).toMatchObject({ source: 'read-replica', role: 'backup_reader', origin: {} });
});

it.each([
  ['BACKUP_AWS_REGION', 'invalid region', 'invalid BACKUP_AWS_REGION'],
  ['BACKUP_AWS_REGION', ' \t', 'missing BACKUP_AWS_REGION'],
])('rejects %s=%j before making a connection', async (key, value, reason) => {
  const h = harness();
  expect(await h.job('backup', { ...writerEnv, [key]: value })).toBe(1);
  expect(h.effects.run).not.toHaveBeenCalled();
  expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(reason));
});

it.each([
  ['backup', writerEnv], ['monitor', env], ['integrity', integrityEnv], ['retention-check', env],
] as const)('lets a healthy %s job run with an invalid alert region', async (mode, config) => {
  const h = harness({ reader: fakeReader(history(35)) });
  expect(await h.job(mode, { ...config, ALERT_AWS_REGION: ` ${malformedAlertRegion}\t` })).toBe(0);
  const logs = h.effects.log.mock.calls.flat();
  expect(logs[0]).toEqual({ level: 'warn', mode, event: 'invalid-alert-region', region: 'eu-central-1' });
  expect(logs.filter(({ event }) => event === 'invalid-alert-region')).toHaveLength(1);
  expect(JSON.stringify(logs)).not.toContain(malformedAlertRegion);
  expect(h.effects.alert).not.toHaveBeenCalled();
  if (mode === 'backup') expect(h.put).toHaveBeenCalledTimes(3);
});

it('logs the alert fallback and publishes once in the default region after a backup failure', async () => {
  const h = harness({ probe: 'f|on|backup_reader|f|170005' });
  const config = {
    ...writerEnv, ALERT_AWS_REGION: malformedAlertRegion, ALERT_SMS_PHONE: 'fake-phone-for-mock',
    ALERT_AWS_ACCESS_KEY_ID: 'fake-alert-id', ALERT_AWS_SECRET_ACCESS_KEY: 'fake-alert-secret',
  };
  const send = vi.fn().mockResolvedValue({});
  const factory = vi.fn(() => ({ send, destroy: vi.fn() }));
  h.effects.alert.mockImplementation((message) => publishAlert(config, message, factory));
  expect(await h.job('backup', config)).toBe(1);
  expect(factory).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ region: 'eu-central-1' }));
  const logs = h.effects.log.mock.calls.flat();
  expect(logs).toEqual([
    { level: 'warn', mode: 'backup', event: 'invalid-alert-region', region: 'eu-central-1' },
    { level: 'error', mode: 'backup', event: 'failed', cause: 'unknown', reason: expect.stringContaining('pg_is_in_recovery() is false') },
  ]);
  expect(JSON.stringify(logs)).not.toContain(malformedAlertRegion);
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input: expect.objectContaining({
    Message: expect.stringContaining('pg_is_in_recovery() is false'),
  }) }), { abortSignal: expect.any(AbortSignal) });
  expect(h.effects.alert).toHaveBeenCalledTimes(1);
});

it('warns about the alert region before reporting an invalid mode', async () => {
  const h = harness();
  expect(await h.job('unknown-mode', { ...env, ALERT_AWS_REGION: malformedAlertRegion })).toBe(1);
  expect(h.effects.log.mock.calls.flat()).toEqual([
    { level: 'warn', mode: 'invalid', event: 'invalid-alert-region', region: 'eu-central-1' },
    { level: 'error', mode: 'invalid', event: 'failed', cause: 'unknown', reason: 'expected exactly one backup mode' },
    { level: 'error', mode: 'invalid', event: 'alert-skipped', cause: 'invalid-mode' },
  ]);
  expect(h.effects.alert).not.toHaveBeenCalled();
});

it.each(['backup', 'monitor', 'integrity', 'retention-check'])('refuses SDK endpoint variables in %s even in rehearsal', async (mode) => {
  for (const variable of ['AWS_ENDPOINT_URL', 'AWS_ENDPOINT_URL_S3', 'AWS_ENDPOINT_URL_OTHER', 'AWS_IGNORE_CONFIGURED_ENDPOINT_URLS']) {
    const h = harness();
    const valid = mode === 'backup' ? writerEnv : env;
    expect(await h.job(mode, { ...valid, BACKUP_REHEARSAL: 'true', [variable]: '' })).toBe(1);
    expect(h.effects.reader).not.toHaveBeenCalled();
    expect(h.effects.run).not.toHaveBeenCalled();
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('AWS SDK endpoint environment variables are not allowed'));
  }
});

it.each(['BACKUP_S3_ENDPOINT', 'ALERT_SNS_ENDPOINT'])('requires literal rehearsal opt-in for %s', async (variable) => {
  for (const flag of [undefined, 'TRUE', 'true ']) {
    const h = harness();
    expect(await h.job('backup', { ...writerEnv, BACKUP_REHEARSAL: flag, [variable]: 'https://storage.example.invalid' })).toBe(1);
    expect(h.effects.run).not.toHaveBeenCalled();
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`${variable} requires BACKUP_REHEARSAL=true`));
  }
});

it('uses the explicit S3 endpoint and marks the manifest in rehearsal', async () => {
  const h = harness();
  const endpoint = 'https://storage.example.invalid';
  expect(await h.job('backup', { ...writerEnv, BACKUP_REHEARSAL: 'true', BACKUP_S3_ENDPOINT: endpoint })).toBe(0);
  expect(h.effects.writer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ endpoint, rehearsal: true }));
  const body = h.put.mock.calls[2]?.[1];
  expect(body && 'text' in body && JSON.parse(body.text)).toMatchObject({ rehearsal: true });
});

it.each(['monitor', 'integrity', 'retention-check'])('only accepts rehearsal manifests in rehearsal %s', async (mode) => {
  const r = fakeReader(mode === 'retention-check' ? history(35) : triplet(base), {
    [`${base}.manifest.json`]: JSON.stringify({ ...manifest, rehearsal: true }),
  });
  const production = harness({ reader: r });
  expect(await production.job(mode)).toBe(1);
  expect(production.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('rehearsal backup requires BACKUP_REHEARSAL=true'));
  const config = mode === 'integrity' ? integrityEnv : env;
  expect(await harness({ reader: r }).job(mode, { ...config, BACKUP_REHEARSAL: 'true' })).toBe(0);
});

it.each(['monitor', 'integrity', 'retention-check'])('rejects even empty writer-only variables before %s starts', async (mode) => {
  for (const variable of ['BACKUP_DATABASE_URL', 'BACKUP_AGE_RECIPIENT']) {
    const h = harness();
    expect(await h.job(mode, { ...env, [variable]: '' })).toBe(1);
    expect(h.effects.reader).not.toHaveBeenCalled();
    expect(h.effects.run).not.toHaveBeenCalled();
    expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`must not receive ${variable}`));
  }
});

it('logs SDK names, HTTP status and messages for S3 and SNS failures without putting detail in alerts', async () => {
  const sdkError = (name: string, message: string) => Object.assign(new Error(message), { name, $metadata: { httpStatusCode: 403 } });
  const send = vi.fn().mockRejectedValue(sdkError('AccessDenied', 'Access Denied for backup objects'));
  const h = harness({ reader: s3Reader(settingsFrom(env), { send }, new AbortController().signal) });
  h.effects.alert.mockRejectedValueOnce(sdkError('AuthorizationErrorException', 'Not authorized to publish'));
  expect(await h.job('monitor')).toBe(1);
  expect(h.effects.log.mock.calls.flat()).toEqual([
    { level: 'error', mode: 'monitor', event: 'failed', reason: 'S3 listing failed',
      cause: 's3-access-denied', tool: 's3', errorName: 'AccessDenied', httpStatus: 403 },
    { level: 'error', mode: 'monitor', event: 'alert-failed',
      cause: 'unknown', tool: 'sns', errorName: 'AuthorizationErrorException', httpStatus: 403 },
  ]);
  expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith('Together database backup (monitor) failed: S3 listing failed');
});

it.each(['command', 'unexpected', 'process', 'alert'] as const)('redacts every known secret value in %s failure logs', async (kind) => {
  const ageKey = 'AGE-SECRET-KEY-1' + 'A'.repeat(58);
  const config = {
    ...writerEnv, AWS_SESSION_TOKEN: 'fake-storage-token', ALERT_AWS_SESSION_TOKEN: 'fake-alert-token',
    ALERT_AWS_SECRET_ACCESS_KEY: 'fake-alert-secret', AGE_IDENTITY: ageKey,
  };
  const secrets = ['fake:pass', 'fake%3Apass', 'fake%3apass', config.AWS_SECRET_ACCESS_KEY, config.AWS_SESSION_TOKEN,
    config.ALERT_AWS_SECRET_ACCESS_KEY, config.ALERT_AWS_SESSION_TOKEN, ageKey, 'AGE-SECRET-KEY-1' + 'Q'.repeat(58)];
  const message = secrets.join(' ') + ' db.example.invalid:5432 backup_reader example members';
  const h = harness();
  h.effects.run.mockImplementationOnce(async () => {
    if (kind === 'process') h.events.emit('uncaughtException', new TypeError(message));
    if (kind === 'command') throw commandFailure(message, 2);
    throw new TypeError(message);
  });
  if (kind === 'alert') h.effects.alert.mockRejectedValueOnce(new Error(message));
  expect(await h.job('backup', config)).toBe(1);
  for (const [event] of h.effects.log.mock.calls) {
    const line = JSON.stringify(event);
    for (const secret of secrets) expect(line).not.toContain(secret);
    for (const value of ['db.example.invalid', 'backup_reader', 'example members']) expect(line).not.toContain(value);
    expect(event).not.toHaveProperty('detail');
  }
  if (kind === 'unexpected') expect(h.effects.log).toHaveBeenCalledWith(expect.objectContaining({ cause: 'unknown' }));
  const alerts = JSON.stringify(h.effects.alert.mock.calls);
  for (const secret of secrets) expect(alerts).not.toContain(secret);
  expect(alerts).not.toContain('db.example.invalid');
});

it('logs alert-failed without retrying when the SNS response is lost', async () => {
  const received = vi.fn();
  const stub = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => { body += chunk; });
    request.on('end', () => {
      received(request.method, body);
      response.destroy();
    });
  });
  stub.listen(0, '127.0.0.1');
  try {
    await once(stub, 'listening');
    const address = stub.address();
    if (!address || typeof address === 'string') throw new Error('test expected a TCP endpoint');
    const config = {
      ...env, BACKUP_REHEARSAL: 'true', ALERT_SNS_ENDPOINT: `http://127.0.0.1:${address.port}`,
      ALERT_SMS_PHONE: 'fake-phone-for-mock', ALERT_AWS_ACCESS_KEY_ID: 'fake-alert-id', ALERT_AWS_SECRET_ACCESS_KEY: 'fake-alert-secret',
    };
    const h = harness({ reader: fakeReader([]) });
    h.effects.alert.mockImplementation((message) => publishAlert(config, message));
    expect(await h.job('monitor', config)).toBe(1);
    expect(received).toHaveBeenCalledExactlyOnceWith('POST', expect.stringContaining('Action=Publish'));
    expect(h.effects.alert).toHaveBeenCalledTimes(1);
    expect(h.effects.log.mock.calls.flat()).toEqual([
      { level: 'error', mode: 'monitor', event: 'failed', cause: 'unknown', reason: 'no encrypted backup' },
      expect.objectContaining({ level: 'error', mode: 'monitor', event: 'alert-failed', cause: expect.any(String), tool: 'sns' }),
    ]);
  } finally {
    await new Promise<void>((resolve) => { stub.close(() => resolve()); });
  }
});

describe.each([undefined, '', 'fake-cluster-marker'])('alert scope with cluster marker %j', (marker) => {
  it.each(['invalid', 'backup', 'monitor', 'integrity', 'retention-check'] as const)('decides whether %s may alert', (mode) => {
    expect(alertSkipCause(mode, { KUBERNETES_SERVICE_HOST: marker })).toBe(
      mode === 'invalid' ? 'invalid-mode' : marker ? undefined : 'outside-cluster',
    );
  });

  it.each([{ args: [] }, { args: ['unknown-mode'] }, { args: ['monitor', 'backup'] }])('rejects unrecognized arguments $args without alerting', async ({ args }) => {
    const h = harness();
    expect(await runBackupJob(args, { ...env, KUBERNETES_SERVICE_HOST: marker }, h.effects, new AbortController().signal)).toBe(1);
    expect(h.effects.alert).not.toHaveBeenCalled();
    expect(h.effects.log.mock.calls.flat()).toEqual([
      { level: 'error', mode: 'invalid', event: 'failed', cause: 'unknown', reason: 'expected exactly one backup mode' },
      { level: 'error', mode: 'invalid', event: 'alert-skipped', cause: 'invalid-mode' },
    ]);
  });

  it.each(['backup', 'monitor', 'integrity', 'retention-check'])('handles failing %s with a broken setting', async (mode) => {
    const h = harness();
    expect(await h.job(mode, { ...env, BACKUP_AWS_REGION: 'invalid region', KUBERNETES_SERVICE_HOST: marker })).toBe(1);
    expect(h.effects.reader).not.toHaveBeenCalled();
    expect(h.effects.run).not.toHaveBeenCalled();
    if (marker) {
      expect(h.effects.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('invalid BACKUP_AWS_REGION'));
      expect(h.effects.log).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'alert-skipped' }));
    } else {
      expect(h.effects.alert).not.toHaveBeenCalled();
      expect(h.effects.log.mock.calls.flat()).toEqual([
        { level: 'error', mode, event: 'failed', cause: 'unknown', reason: 'invalid BACKUP_AWS_REGION' },
        { level: 'error', mode, event: 'alert-skipped', cause: 'outside-cluster' },
      ]);
    }
  });

  it.each([
    ['backup', writerEnv], ['monitor', env], ['integrity', integrityEnv], ['retention-check', env],
  ] as const)('does not alert or log a skip for healthy %s', async (mode, config) => {
    const h = harness({ reader: fakeReader(history(35)) });
    expect(await h.job(mode, { ...config, KUBERNETES_SERVICE_HOST: marker })).toBe(0);
    expect(h.effects.alert).not.toHaveBeenCalled();
    expect(h.effects.log).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'alert-skipped' }));
    expect(h.effects.log).toHaveBeenCalledWith(expect.objectContaining({ event: 'healthy' }));
  });
});

it.each(['cleanup', 'last-confirmation-abort'])('never logs completion on %s', async (failure) => {
  const h = harness();
  if (failure === 'cleanup') {
    const withWorkspace = h.effects.withWorkspace;
    h.effects.withWorkspace = async (run) => {
      await withWorkspace(run);
      throw new Error('private cleanup failure');
    };
  } else {
    let count = 0;
    h.put.mockImplementation(async (_key, _body, checksum) => {
      if (++count === 3) h.events.emit('SIGTERM');
      return checksum;
    });
  }
  expect(await h.job('backup', writerEnv)).toBe(1);
  expect(h.effects.log).toHaveBeenCalledWith(expect.objectContaining({ event: 's3-checksum-sha256-confirmed' }));
  expect(h.effects.log).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'backup-completed' }));
  expect(h.effects.log).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'healthy' }));
});

it('handles a null-prototype rejection as a visible failed run', async () => {
  const h = harness();
  h.effects.run.mockRejectedValueOnce(Object.create(null));
  expect(await h.job('backup', writerEnv)).toBe(1);
  expect(h.effects.log).toHaveBeenCalledWith(expect.objectContaining({ event: 'failed', cause: 'unknown' }));
});

it('retries independently of an authentication word inside the host name', async () => {
  const h = harness();
  h.effects.run.mockRejectedValueOnce(commandFailure('connection to server at "authentication-db", port 5432 failed: Connection refused', 2));
  expect(await h.job('backup', writerEnv)).toBe(0);
  expect(h.effects.run).toHaveBeenCalledTimes(5);
});
