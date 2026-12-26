import { BackupFailure } from './contracts.js';
import type { Env, FailureDetails, LogEvent, ManifestOrigin } from './contracts.js';

export const DIAGNOSTIC_LIMIT = 4 * 1024;
const AGE_SECRET_KEY = /AGE-SECRET-KEY-1[0-9A-Z]{58}/giu;

function decodedPassword(raw: string): string {
  try {
    return decodeURIComponent(new URL(raw).password);
  } catch {
    return '';
  }
}

export function secretRedactor(env: Env) {
  const secrets = new Set<string>();
  const add = (value: string | undefined) => {
    if (value) secrets.add(value);
  };
  add(env['PGPASSWORD']);
  for (const [name, value] of Object.entries(env)) {
    if (/(?:^|_)(?:SECRET_ACCESS_KEY|SESSION_TOKEN|SECURITY_TOKEN)$/u.test(name)) add(value);
    for (const key of value?.match(AGE_SECRET_KEY) ?? []) add(key);
  }
  const raw = env['BACKUP_DATABASE_URL'];
  if (raw) {
    if (URL.canParse(raw)) add(new URL(raw).password);
    add(decodedPassword(raw));
  }
  for (const secret of [...secrets]) {
    add(encodeURIComponent(secret));
    add(encodeURIComponent(secret).replace(/%[0-9A-F]{2}/gu, (escape) => escape.toLowerCase()));
  }
  const values = [...secrets].sort((a, b) => b.length - a.length);
  return {
    padding: Math.max(128, ...values.map((value) => Buffer.byteLength(value))),
    redact(value: string): string {
      let text = value;
      for (const secret of values) text = text.replaceAll(secret, '[REDACTED]');
      return text.replace(AGE_SECRET_KEY, '[REDACTED]');
    },
  };
}

function boundedDetail(text: string): string {
  return Buffer.from(text).subarray(-DIAGNOSTIC_LIMIT).toString('utf8').replace(/^\uFFFD/u, '');
}

export function stderrCapture(env: Env) {
  const { redact, padding } = secretRedactor(env);
  const limit = DIAGNOSTIC_LIMIT + padding;
  let tail = Buffer.alloc(0);
  let truncated = false;
  return {
    append(data: Buffer) {
      const combined = Buffer.concat([tail, data]);
      truncated ||= combined.length > limit;
      tail = Buffer.from(combined.subarray(-limit));
    },
    detail() {
      const text = redact(tail.toString('utf8'));
      return boundedDetail(truncated ? text.slice(padding) : text);
    },
  };
}

export function failureDetails(error: unknown): FailureDetails {
  if (error instanceof BackupFailure) return error.diagnostics;
  if (!(error instanceof Error)) return { errorName: typeof error, detail: String(error) };
  const details: FailureDetails = { errorName: error.name, detail: error.message };
  if ('$metadata' in error) {
    const metadata = error.$metadata;
    if (typeof metadata === 'object' && metadata !== null && 'httpStatusCode' in metadata && typeof metadata.httpStatusCode === 'number') {
      details.httpStatus = metadata.httpStatusCode;
    }
  }
  return details;
}

function redactOrigin(origin: ManifestOrigin, redact: (text: string) => string): ManifestOrigin {
  return typeof origin === 'object' ? {
    ...(origin.pod !== undefined ? { pod: redact(origin.pod) } : {}),
    ...(origin.job !== undefined ? { job: redact(origin.job) } : {}),
  } : origin;
}

export function redactLogEvent(event: LogEvent, redact: (text: string) => string): LogEvent {
  const manifest = event.manifest;
  return {
    ...event,
    ...(event.reason !== undefined ? { reason: redact(event.reason) } : {}),
    ...(event.detail !== undefined ? { detail: boundedDetail(redact(event.detail)) } : {}),
    ...(event.errorName !== undefined ? { errorName: redact(event.errorName) } : {}),
    ...(event.region !== undefined ? { region: redact(event.region) } : {}),
    ...(event.signal !== undefined && event.signal !== null ? { signal: redact(event.signal) } : {}),
    ...(event.backupKey !== undefined ? { backupKey: redact(event.backupKey) } : {}),
    ...(event.backupKeys !== undefined ? { backupKeys: event.backupKeys.map(redact) } : {}),
    ...(event.origin !== undefined ? { origin: redactOrigin(event.origin, redact) } : {}),
    ...(event.objects !== undefined ? { objects: event.objects.map((object) => ({
      key: redact(object.key), bytes: object.bytes, sha256: redact(object.sha256),
    })) } : {}),
    ...(manifest !== undefined ? { manifest: {
      timestamp: redact(manifest.timestamp), source: redact(manifest.source), database: redact(manifest.database),
      serverVersion: redact(manifest.serverVersion), pgMajor: manifest.pgMajor,
      dumpBytes: manifest.dumpBytes, encryptedBytes: manifest.encryptedBytes,
      sha256Dump: redact(manifest.sha256Dump), sha256Encrypted: redact(manifest.sha256Encrypted), recipientSha256: redact(manifest.recipientSha256),
      rowCounts: Object.fromEntries(Object.entries(manifest.rowCounts).map(([table, count]) => [redact(table), count])),
      origin: redactOrigin(manifest.origin, redact),
    } } : {}),
  };
}
