import { z } from 'zod';

import { BACKUP_TABLE_NAME, BackupFailure, failureDetailsSchema } from './contracts.js';
import type { Env, FailureCause, FailureDetails, LogEvent } from './contracts.js';

export const DIAGNOSTIC_LIMIT = 4 * 1024;

const sqlstateCauses = new Map<string, FailureCause>([
  ['28P01', 'wrong-password'], ['42501', 'unknown'], ['53100', 'disk-full'],
]);
const transient = new Set<FailureCause>(['unreachable', 'timeout', 'dns']);

function postgresSqlstate(value: unknown, tool: FailureDetails['tool']): string | undefined {
  return (tool === 'psql' || tool === 'pg_dump') && typeof value === 'string' && sqlstateCauses.has(value) ? value : undefined;
}

function classify(line: string, tool: FailureDetails['tool']): FailureDetails {
  const text = line.replace(/^(?:psql|pg_dump|age): (?:(?:error|fatal): )?/u, '')
    .replace(/^connection to server at "[^"\r\n]*"(?: \([^\r\n]*\))?(?:, port \d+)? failed: /u, '')
    .replace(/^query failed: /u, '').replace(/^(?:ERROR|FATAL):\s+/u, '');
  const statePrefix = /^(?:[^:\r\n]+:\s+)?([0-9A-Z]{5}):\s*/u.exec(text);
  const sqlstate = postgresSqlstate(statePrefix?.[1], tool);
  const message = sqlstate && statePrefix ? text.slice(statePrefix[0].length) : text;
  let cause: FailureCause = sqlstateCauses.get(sqlstate ?? '') ?? 'unknown';
  if (/^password authentication failed\b/u.test(message)) cause = 'wrong-password';
  else if (/^permission denied for database\b/u.test(message)) cause = 'missing-connect';
  else if (/^permission denied for schema\b/u.test(message)) cause = 'missing-schema-usage';
  else if (/^permission denied for table\b/u.test(message)) cause = 'missing-select-table';
  else if (/^permission denied for sequence\b/u.test(message)) cause = 'missing-select-sequence';
  else if (/^(?:SSL error:|SSL connection has been closed|certificate verify failed|root certificate file|server certificate|could not (?:read|load) (?:root )?certificate)/iu.test(message)) cause = 'tls';
  else if (/^(?:could not translate host name|could not resolve host|temporary failure in name resolution)\b/iu.test(message)) cause = 'dns';
  else if (/^(?:Connection refused|Network is unreachable|No route to host)\b/iu.test(message)) cause = 'unreachable';
  else if (/^(?:timeout expired|connection timed out)\b/iu.test(message)) cause = 'timeout';
  else if (/^(?:aborting because of server version mismatch|server version:.*pg_dump version:)/u.test(message)) cause = 'server-version-mismatch';
  else if (/^(?:could not write[^\r\n]*: )?No space left on device\b/iu.test(message)
    || (tool === 'age' && /^(?:failed to (?:write (?:output|header|nonce)|open output file)[^\r\n]*: |write [^\r\n]*: )no space left on device$/iu.test(message))) cause = 'disk-full';
  else if (tool === 'age' && /^(?:malformed|invalid|unknown|failed to parse|no matching).*recipient\b/iu.test(message)) cause = 'age-recipient';
  if (sqlstate && transient.has(cause)) cause = sqlstateCauses.get(sqlstate) ?? 'unknown';
  return { cause, ...(sqlstate ? { sqlstate } : {}) };
}

export function stderrCapture(tool: FailureDetails['tool']) {
  let pending = Buffer.alloc(0);
  let overflow = false;
  let permanent = false;
  let retryBlocked = false;
  let networkContinuation = false;
  const postgres = tool === 'psql' || tool === 'pg_dump';
  let details: FailureDetails = { cause: 'unknown' };
  const line = (complete = true) => {
    const text = pending.toString('utf8').replace(/\r$/u, '');
    const neutral = postgres && complete && (text === 'WARNING: password file "/dev/null" is not a plain file'
      || (networkContinuation && text === '\tIs the server running on that host and accepting TCP/IP connections?'));
    networkContinuation = false;
    if (overflow) retryBlocked = true;
    else if (!permanent && text.length > 0 && !neutral) {
      const next = classify(text, tool);
      permanent = (next.cause !== 'unknown' && !transient.has(next.cause))
        || !!next.sqlstate || /\b(?:ERROR|FATAL):/u.test(text);
      if (next.cause === 'unknown' || permanent) retryBlocked = true;
      networkContinuation = !permanent && (next.cause === 'unreachable' || next.cause === 'timeout');
      if (permanent || next.cause !== 'unknown') details = next;
    }
    pending = Buffer.alloc(0);
    overflow = false;
  };
  return {
    append(data: Buffer) {
      let start = 0;
      for (let end = 0; end < data.length; end++) {
        if (data[end] !== 10) continue;
        if (pending.length + end - start > DIAGNOSTIC_LIMIT) overflow = true;
        if (!overflow) pending = Buffer.concat([pending, data.subarray(start, end)]);
        line();
        start = end + 1;
      }
      if (pending.length + data.length - start > DIAGNOSTIC_LIMIT) overflow = true;
      if (!overflow) pending = Buffer.concat([pending, data.subarray(start)]);
    },
    details(): FailureDetails {
      line(false);
      return { ...details, ...(retryBlocked && transient.has(details.cause) ? { cause: 'unknown' } : {}), tool };
    },
  };
}

export function failureDetails(error: unknown, tool?: FailureDetails['tool']): FailureDetails {
  try {
    if (error instanceof BackupFailure) {
      const details = failureDetailsSchema.parse({ ...error.diagnostics, ...(tool ? { tool } : {}) });
      const sqlstate = postgresSqlstate(details.sqlstate, details.tool);
      delete details.sqlstate;
      return { ...details, ...(sqlstate ? { sqlstate } : {}) };
    }
    const details: FailureDetails = { cause: 'unknown', ...(tool ? { tool } : {}) };
    if (typeof error !== 'object' || error === null) return details;
    if ('code' in error) {
      if (error.code === 'ENOENT') details.cause = 'missing-binary';
      if (error.code === 'ENOSPC') details.cause = 'disk-full';
      if (error.code === 'ETIMEDOUT') details.cause = 'timeout';
      if (error.code === 'ECONNREFUSED' || error.code === 'EHOSTUNREACH' || error.code === 'ENETUNREACH') details.cause = 'unreachable';
      if (error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN') details.cause = 'dns';
      if (['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'].some((code) => code === error.code)) details.cause = 'tls';
      const sqlstate = postgresSqlstate(error.code, tool);
      if (sqlstate) {
        details.sqlstate = sqlstate;
        details.cause = sqlstateCauses.get(sqlstate) ?? 'unknown';
      }
    }
    const name = failureDetailsSchema.shape.errorName.safeParse('name' in error ? error.name : undefined);
    if (name.success && name.data) {
      details.errorName = name.data;
      if (tool === 's3' && ['AccessDenied', 'AccessDeniedException'].includes(name.data)) details.cause = 's3-access-denied';
      if (name.data === 'NoSuchBucket') details.cause = 'missing-bucket';
      if (['PermanentRedirect', 'AuthorizationHeaderMalformed', 'IllegalLocationConstraintException'].includes(name.data)) details.cause = 'wrong-region';
      if (name.data === 'PreconditionFailed') details.cause = 'existing-object';
      if (tool === 's3' && ['RequestTimeout', 'RequestTimeoutException'].includes(name.data)) details.cause = 'timeout';
    }
    if ('$metadata' in error) {
      const metadata = error.$metadata;
      const parsed = z.object({ httpStatusCode: z.number().int().min(100).max(599) }).safeParse(metadata);
      if (parsed.success) {
        details.httpStatus = parsed.data.httpStatusCode;
        if (tool === 's3' && details.httpStatus === 412) details.cause = 'existing-object';
      }
    }
    return details;
  } catch {
    return { cause: 'unknown', ...(tool ? { tool } : {}) };
  }
}

export function secretRedactor(env: Env) {
  const values = Object.entries(env).filter(([name]) => /(?:PASSWORD|SECRET_ACCESS_KEY|SESSION_TOKEN|SECURITY_TOKEN)$/u.test(name)).map(([, value]) => value).filter((value): value is string => !!value);
  const protect = (value: string): string => values.some((secret) => value.includes(secret)) || /AGE-SECRET-KEY-/iu.test(value) ? '[REDACTED]' : value;
  try {
    const password = new URL(env['BACKUP_DATABASE_URL'] ?? '').password;
    if (password) values.push(password, decodeURIComponent(password));
  } catch {
    return protect;
  }
  return protect;
}

export function safeMetadataEvent(event: LogEvent, protect: (text: string) => string): LogEvent {
  const origin = (value: NonNullable<LogEvent['origin']>) => typeof value === 'string' ? value : Object.fromEntries(Object.entries(value).map(([key, text]) => [key, protect(text)]));
  const manifest = event.manifest;
  const field = (value: string, pattern: RegExp) => {
    const protectedValue = protect(value);
    return protectedValue === '[REDACTED]' || pattern.test(protectedValue) ? protectedValue : 'unknown';
  };
  return {
    ...event,
    ...(event.origin ? { origin: origin(event.origin) } : {}),
    ...(manifest ? { manifest: {
      ...manifest,
      database: field(manifest.database, BACKUP_TABLE_NAME),
      serverVersion: field(manifest.serverVersion, /^\d{1,2}\.\d{1,2}(?:\.\d{1,2})?$/u),
      origin: origin(manifest.origin),
    } } : {}),
  };
}

const reasons = new Set([
  'ALERT_SNS_ENDPOINT requires BACKUP_REHEARSAL=true', 'AWS SDK endpoint environment variables are not allowed',
  'BACKUP_AGE_RECIPIENT must be an age public recipient', 'BACKUP_DATABASE_URL carries no host',
  'BACKUP_DATABASE_URL does not use the expected read-only role', 'BACKUP_DATABASE_URL is empty',
  'BACKUP_DATABASE_URL is not a parseable connection string', 'BACKUP_DATABASE_URL must be a postgres:// url',
  'BACKUP_DATABASE_URL must use a single TCP host', 'BACKUP_DATABASE_URL requires sslmode=verify-full',
  'BACKUP_RETENTION_START_DATE is later than the current UTC day', 'BACKUP_S3_ENDPOINT requires BACKUP_REHEARSAL=true',
  'PostgreSQL dump is empty', 'S3 backup object already exists',
  'S3 did not confirm the uploaded SHA-256', 'S3 download failed',
  'S3 listing did not paginate correctly', 'S3 listing failed',
  'S3 returned invalid backup object metadata', 'S3 returned no readable object body',
  'S3 upload failed', 'SNS alert timed out',
  'age failed', 'age recipient does not match BACKUP_AGE_RECIPIENT_SHA256',
  'backup checksum file does not match the manifest', 'backup is more than five minutes in the future',
  'backup manifest does not match BACKUP_AGE_RECIPIENT_SHA256', 'backup manifest does not match the PostgreSQL 17 artefacts',
  'backup manifest has an empty core table', 'backup manifest is missing core tables',
  'backup manifest records no row counts', 'backup metadata is too large',
  'backup object is outside the retention window', 'backup source is not PostgreSQL 17',
  'encrypted backup SHA-256 or size does not match the manifest', 'encrypted backup has no age v1 header',
  'expected exactly one backup mode', 'incomplete or empty backup in retention inventory without a complete set on the same UTC day',
  'invalid BACKUP_AGE_RECIPIENT_SHA256', 'invalid BACKUP_AWS_REGION',
  'invalid BACKUP_RETENTION_START_DATE', 'invalid BACKUP_S3_PREFIX',
  'invalid BACKUP_SOURCE_KIND', 'invalid CORE_TABLES',
  'invalid PostgreSQL database metadata or row counts', 'invalid URL encoding in BACKUP_DATABASE_URL',
  'invalid backup manifest JSON', 'invalid backup manifest fields',
  'invalid read-only probe boolean for pg_is_in_recovery', 'invalid read-only probe boolean for rolsuper',
  'invalid read-only probe boolean for transaction_read_only', 'invalid read-only probe server_version_num',
  'missing ALERT_AWS_ACCESS_KEY_ID', 'missing ALERT_AWS_SECRET_ACCESS_KEY',
  'missing ALERT_SMS_PHONE', 'missing AWS_ACCESS_KEY_ID',
  'missing AWS_SECRET_ACCESS_KEY', 'missing BACKUP_AGE_RECIPIENT',
  'missing BACKUP_AGE_RECIPIENT_SHA256', 'missing BACKUP_AWS_REGION',
  'missing BACKUP_DATABASE_URL', 'missing BACKUP_S3_BUCKET',
  'missing daily backup in the 35-day retention window', 'newest backup is incomplete or empty',
  'newest backup is more than five minutes in the future', 'newest backup is not younger than 36 hours',
  'no complete backup with recipientSha256 within the allowed clock skew', 'no encrypted backup',
  'pg_dump failed', 'psql failed',
  'read-only probe must return five fields', 'reader must not receive BACKUP_AGE_RECIPIENT',
  'reader must not receive BACKUP_DATABASE_URL', 'received SIGINT',
  'received SIGTERM', 'rehearsal backup requires BACKUP_REHEARSAL=true',
  'unexpected backup object name', 'unexpected backup process error',
  'unsupported or duplicate BACKUP_DATABASE_URL option', 'uploaded backup is missing core tables',
]);
const guards = new Set([
  'pg_is_in_recovery() is false', 'transaction_read_only is off',
  'current_user does not match the read-only role', 'the database role is a superuser',
]);

export function failureReason(error: unknown): string {
  try {
    if (error instanceof BackupFailure) {
      const message = error.message;
      if (reasons.has(message) || (message.length <= 256 && message.split('; ').every((part) => guards.has(part)))) return message;
    }
  } catch {
    return 'unknown backup failure';
  }
  return 'unknown backup failure';
}
