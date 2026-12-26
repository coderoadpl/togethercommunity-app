import { createHash } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import { z } from 'zod';

import { AGE_HEADER, alertRegionFrom, BackupFailure, isSourceKind, optional, parseMode, required, settingsFrom, SHA256_HEX } from './contracts.js';
import type { BackupObjectLog, Effects, Env, LocalEffects, Mode, ObjectBody, Reader, ResultDetails, Settings, Writer } from './contracts.js';
import { failureDetails, redactLogEvent, secretRedactor } from './diagnostics.js';
import { backupAgeHours, backupName, checkRetention, checksumFile, completeBackups, isFutureBackup, manifestOrigin, newestBackup, objectText, readManifest, readManifestJson, requireFresh, retentionStartDate, rowCountsSchema, utcStamp, validateManifest } from './inventory.js';
import { DEFAULT_BACKUP_ROLE, majorVersion, parseProbe, postgresEnvironment, readOnlyFailures, validateRecipient } from './source.js';

const PROBE_SQL = `SELECT pg_is_in_recovery(), current_setting('transaction_read_only'), current_user,
  EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper), current_setting('server_version_num')`;

const countQuery = (tables: string[]) => `SELECT json_build_object(
  'serverVersion', current_setting('server_version'), 'database', current_database(),
  'rowCounts', coalesce(json_object_agg(name, row_count), '{}'::json))::text
  FROM (
    SELECT name, (xpath('/row/row_count/text()',
      query_to_xml(format('select count(*) as row_count from public.%I', name), false, true, '')))[1]::text::bigint AS row_count
    FROM unnest('{${tables.join(',')}}'::text[]) AS name
    WHERE to_regclass('public.' || quote_ident(name)) IS NOT NULL
  ) counted`;

const sourceMetadata = z.object({ serverVersion: z.string().min(1), database: z.string().min(1), rowCounts: rowCountsSchema });

type WriterEffects = Pick<Effects, 'now' | 'run' | 'withWorkspace' | 'writer' | 'log'>;

function recipientPin(env: Env): string {
  const pin = required(env, 'BACKUP_AGE_RECIPIENT_SHA256');
  if (!SHA256_HEX.test(pin)) throw new BackupFailure('invalid BACKUP_AGE_RECIPIENT_SHA256');
  return pin;
}

function parseSourceMetadata(text: string) {
  try {
    return sourceMetadata.parse(JSON.parse(text));
  } catch {
    throw new BackupFailure('invalid PostgreSQL database metadata or row counts');
  }
}

async function psql(effects: LocalEffects, pgEnv: Env, sql: string): Promise<string> {
  return effects.run('psql', ['-X', '-w', '-Atq', '-F', '|', '-v', 'ON_ERROR_STOP=1', '-c', sql], pgEnv);
}

async function connectionProbe(effects: WriterEffects, pgEnv: Env, signal: AbortSignal): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await psql(effects, { ...pgEnv, PGCONNECT_TIMEOUT: '2' }, PROBE_SQL);
    } catch (error) {
      const diagnostics = failureDetails(error);
      const detail = diagnostics.detail ?? '';
      if (signal.aborted || attempt >= 3 || !(error instanceof BackupFailure) || error.message !== 'psql failed'
        || diagnostics.signal || diagnostics.exitCode !== 2
        || /FATAL:|permission denied|authentication|password|certificate/iu.test(detail)
        || !/connection refused|network is unreachable|no route to host|timeout expired|connection timed out|temporary failure in name resolution/iu.test(detail)) throw error;
      effects.log({ level: 'warn', mode: 'backup', event: 'connection-probe-retry', reason: error.message, ...diagnostics });
      await setTimeout(500, undefined, { signal });
    }
  }
}

async function upload(writer: Writer, key: string, body: ObjectBody, digest: string): Promise<void> {
  if (await writer.put(key, body, digest) !== digest) throw new BackupFailure('S3 did not confirm the uploaded SHA-256');
}

async function uploadText(writer: Writer, key: string, text: string): Promise<BackupObjectLog> {
  const sha256 = createHash('sha256').update(text).digest('hex');
  await upload(writer, key, { text }, Buffer.from(sha256, 'hex').toString('base64'));
  return { key, bytes: Buffer.byteLength(text), sha256 };
}

async function writeBackup(effects: WriterEffects, env: Env, settings: Settings, signal: AbortSignal): Promise<void> {
  const kind = optional(env, 'BACKUP_SOURCE_KIND') ?? 'read-replica';
  if (!isSourceKind(kind)) throw new BackupFailure('invalid BACKUP_SOURCE_KIND');
  const recipient = validateRecipient(required(env, 'BACKUP_AGE_RECIPIENT'));
  const recipientSha256 = recipientPin(env);
  if (createHash('sha256').update(recipient).digest('hex') !== recipientSha256) {
    throw new BackupFailure('age recipient does not match BACKUP_AGE_RECIPIENT_SHA256');
  }
  const role = optional(env, 'BACKUP_DB_ROLE') ?? DEFAULT_BACKUP_ROLE;
  const pgEnv = postgresEnvironment(required(env, 'BACKUP_DATABASE_URL'), role, kind);
  const stamp = utcStamp(effects.now());
  const name = backupName(stamp);
  const base = `${settings.prefix}/${stamp.slice(0, 10)}/${name}`;
  const probe = parseProbe(await connectionProbe(effects, pgEnv, signal));
  const guardFailures = readOnlyFailures(probe, role, kind);
  if (guardFailures.length) throw new BackupFailure(guardFailures.join('; '));
  const pgMajor = majorVersion(probe.serverVersionNum);
  if (pgMajor !== 17) throw new BackupFailure('backup source is not PostgreSQL 17');
  const metadata = parseSourceMetadata(await psql(effects, pgEnv, countQuery(settings.coreTables)));

  await effects.withWorkspace(async (work) => {
    const dumpFile = `${name}.dump`;
    const plain = work.path(dumpFile);
    const encrypted = work.path(`${dumpFile}.age`);
    let dump;
    try {
      await effects.run('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--schema=public', '--schema=drizzle', '--no-password', '--file', plain], pgEnv);
      dump = await work.inspect(plain);
      if (!dump.bytes) throw new BackupFailure('PostgreSQL dump is empty');
      await effects.run('age', ['--encrypt', '--recipient', recipient, '--output', encrypted, plain]);
    } finally {
      work.remove(plain);
    }
    effects.log({ level: 'info', mode: 'backup', event: 'plaintext-removed' });
    const ciphertext = await work.inspect(encrypted);
    if (!ciphertext.header.equals(AGE_HEADER)) throw new BackupFailure('encrypted backup has no age v1 header');

    const manifest = {
      timestamp: name.slice('backup--'.length), source: kind, role, dumpFile, pgMajor,
      dumpBytes: dump.bytes, encryptedBytes: ciphertext.bytes, sha256Dump: dump.hex, sha256Encrypted: ciphertext.hex, recipientSha256,
      ...metadata,
      origin: { pod: optional(env, 'POD_NAME'), job: optional(env, 'JOB_NAME') },
      ...(settings.rehearsal ? { rehearsal: true } : {}),
    };
    const writer = effects.writer(settings);
    const encryptedObject = { key: `${base}.dump.age`, bytes: ciphertext.bytes, sha256: ciphertext.hex };
    await upload(writer, encryptedObject.key, { path: encrypted, size: ciphertext.bytes }, Buffer.from(ciphertext.hex, 'hex').toString('base64'));
    const checksumObject = await uploadText(writer, `${base}.sha256`, checksumFile(name, dump.hex, ciphertext.hex));
    const manifestObject = await uploadText(writer, `${base}.manifest.json`, `${JSON.stringify(manifest)}\n`);
    effects.log({ level: 'info', mode: 'backup', event: 's3-checksum-sha256-confirmed' });
    if (settings.coreTables.some((table) => !Object.hasOwn(metadata.rowCounts, table))) {
      throw new BackupFailure('uploaded backup is missing core tables');
    }
    effects.log({
      level: 'info', mode: 'backup', event: 'backup-completed',
      objects: [encryptedObject, checksumObject, manifestObject],
      manifest: {
        timestamp: manifest.timestamp, source: manifest.source, database: manifest.database, serverVersion: manifest.serverVersion,
        pgMajor: manifest.pgMajor, dumpBytes: manifest.dumpBytes, encryptedBytes: manifest.encryptedBytes,
        sha256Dump: manifest.sha256Dump, sha256Encrypted: manifest.sha256Encrypted, recipientSha256: manifest.recipientSha256,
        rowCounts: manifest.rowCounts, origin: manifestOrigin({ origin: manifest.origin, runUrl: undefined }),
      },
    });
  });
}

async function selectIntegrityBackup(reader: Reader, settings: Settings, effects: Pick<Effects, 'now' | 'log'>) {
  const backups = await completeBackups(reader, settings);
  const now = effects.now();
  const future: string[] = [];
  const withoutPin: string[] = [];
  try {
    for (const set of backups) {
      if (isFutureBackup(set, now)) {
        future.push(set.base);
        continue;
      }
      const raw = await readManifestJson(reader, set, settings);
      if (Object.hasOwn(raw, 'recipientSha256')) return { set, raw };
      withoutPin.push(set.base);
    }
    throw new BackupFailure('no complete backup with recipientSha256 within the allowed clock skew');
  } finally {
    if (future.length) {
      effects.log({ level: 'warn', mode: 'integrity', event: 'future-backups-skipped', backupKeys: future });
    }
    if (withoutPin.length) {
      effects.log({ level: 'warn', mode: 'integrity', event: 'backups-without-recipient-pin-skipped', backupKeys: withoutPin });
    }
  }
}

async function verifyIntegrity(
  reader: Reader, { set: latest, raw }: Awaited<ReturnType<typeof selectIntegrityBackup>>,
  settings: Settings, withWorkspace: Effects['withWorkspace'], pin: string, now: Date,
): Promise<void> {
  const manifest = validateManifest(raw, latest, settings.coreTables);
  requireFresh(latest, now);
  if (manifest.recipientSha256 !== pin) throw new BackupFailure('backup manifest does not match BACKUP_AGE_RECIPIENT_SHA256');
  if (settings.coreTables.some((table) => (manifest.rowCounts[table] ?? 0) <= 0)) {
    throw new BackupFailure('backup manifest has an empty core table');
  }
  const checksums = await objectText(reader, `${latest.base}.sha256`);
  if (checksums !== checksumFile(latest.name, manifest.sha256Dump, manifest.sha256Encrypted)) {
    throw new BackupFailure('backup checksum file does not match the manifest');
  }
  await withWorkspace(async (work) => {
    const path = work.path(`${latest.name}.dump.age`);
    await work.download(await reader.get(`${latest.base}.dump.age`), path);
    const ciphertext = await work.inspect(path);
    if (!ciphertext.header.equals(AGE_HEADER)) throw new BackupFailure('encrypted backup has no age v1 header');
    if (ciphertext.hex !== manifest.sha256Encrypted || ciphertext.bytes !== manifest.encryptedBytes) {
      throw new BackupFailure('encrypted backup SHA-256 or size does not match the manifest');
    }
  });
}

export function alertSkipCause(mode: Mode | 'invalid', env: Env): 'invalid-mode' | 'outside-cluster' | undefined {
  if (mode === 'invalid') return 'invalid-mode';
  if (!env['KUBERNETES_SERVICE_HOST']) return 'outside-cluster';
  return undefined;
}

export async function runBackupJob(args: readonly string[], env: Env, unsafeEffects: Effects, signal: AbortSignal): Promise<number> {
  const { redact } = secretRedactor(env);
  const effects: Effects = { ...unsafeEffects, log: (event) => unsafeEffects.log(redactLogEvent(event, redact)) };
  let mode: Mode | 'invalid' = 'invalid';
  let details: ResultDetails = {};
  try {
    try {
      mode = parseMode(args);
    } finally {
      const alertRegion = alertRegionFrom(env);
      if (alertRegion.malformed) {
        effects.log({ level: 'warn', mode, event: 'invalid-alert-region', region: alertRegion.region });
      }
    }
    if (mode !== 'backup') {
      if (Object.hasOwn(env, 'BACKUP_DATABASE_URL')) throw new BackupFailure('reader must not receive BACKUP_DATABASE_URL');
      if (Object.hasOwn(env, 'BACKUP_AGE_RECIPIENT')) throw new BackupFailure('reader must not receive BACKUP_AGE_RECIPIENT');
    }
    signal.throwIfAborted();
    const settings = settingsFrom(env);
    switch (mode) {
      case 'backup':
        await writeBackup(effects, env, settings, signal);
        break;
      case 'monitor': {
        const reader = effects.reader(settings);
        const latest = await newestBackup(reader, settings);
        const manifest = await readManifest(reader, latest, settings);
        const now = effects.now();
        details = { origin: manifestOrigin(manifest), backupKey: latest.base, encryptedBytes: manifest.encryptedBytes, ageHours: backupAgeHours(latest, now) };
        requireFresh(latest, now);
        break;
      }
      case 'integrity': {
        const pin = recipientPin(env);
        const reader = effects.reader(settings);
        const selected = await selectIntegrityBackup(reader, settings, effects);
        const now = effects.now();
        details = { backupKey: selected.set.base, ageHours: backupAgeHours(selected.set, now) };
        await verifyIntegrity(reader, selected, settings, effects.withWorkspace, pin, now);
        break;
      }
      case 'retention-check': {
        const now = effects.now();
        const start = retentionStartDate(optional(env, 'BACKUP_RETENTION_START_DATE'), now);
        const incomplete = await checkRetention(effects.reader(settings), settings, now, start);
        details = { incompleteSets: incomplete.length };
        if (incomplete.length) {
          effects.log({ level: 'warn', mode, event: 'incomplete-backups-skipped', backupKeys: incomplete });
        }
        break;
      }
    }
    signal.throwIfAborted();
    effects.log({ level: 'info', mode, event: 'healthy', ...details });
    return 0;
  } catch (error) {
    const failure: unknown = signal.aborted ? signal.reason : error;
    const reason = redact(failure instanceof BackupFailure ? failure.message : 'unexpected backup failure');
    effects.log({ level: 'error', mode, event: 'failed', reason, ...failureDetails(failure), ...details });
    const cause = alertSkipCause(mode, env);
    if (cause) {
      effects.log({ level: 'error', mode, event: 'alert-skipped', cause });
    } else {
      try {
        await effects.alert(`Together database backup (${mode}) failed: ${reason}`);
      } catch (alertError) {
        effects.log({ level: 'error', mode, event: 'alert-failed', ...failureDetails(alertError) });
      }
    }
    return 1;
  }
}
