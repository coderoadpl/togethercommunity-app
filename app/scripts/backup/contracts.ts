import type { Readable } from 'node:stream';

import { z } from 'zod';

const awsNames = z.enum(['AccessDenied', 'AccessDeniedException', 'AuthorizationErrorException', 'NoSuchBucket',
  'PermanentRedirect', 'AuthorizationHeaderMalformed', 'IllegalLocationConstraintException', 'PreconditionFailed',
  'ConditionalRequestConflict', 'RequestTimeout', 'RequestTimeoutException', 'SlowDown', 'ServiceUnavailable',
  'InternalError', 'InvalidAccessKeyId', 'SignatureDoesNotMatch', 'ExpiredToken', 'InvalidToken']);
export const failureDetailsSchema = z.object({
  cause: z.enum(['unknown', 'unreachable', 'timeout', 'dns', 'tls', 'wrong-password', 'missing-connect',
    'missing-schema-usage', 'missing-select-table', 'missing-select-sequence', 'server-version-mismatch',
    'disk-full', 'missing-binary', 'age-recipient', 's3-access-denied', 'missing-bucket', 'wrong-region', 'existing-object']).catch('unknown'),
  tool: z.enum(['psql', 'pg_dump', 'age', 's3', 'sns']).optional().catch(undefined),
  sqlstate: z.string().regex(/^[0-9A-Z]{5}$/u).optional().catch(undefined),
  attempt: z.number().int().min(1).max(3).optional().catch(undefined),
  errorName: awsNames.optional().catch(undefined),
  exitCode: z.number().int().min(-65535).max(255).nullable().optional().catch(undefined),
  signal: z.enum(['SIGTERM', 'SIGINT', 'SIGKILL', 'SIGABRT', 'SIGSEGV', 'SIGBUS', 'SIGPIPE', 'SIGHUP']).nullable().optional().catch(undefined),
  httpStatus: z.number().int().min(100).max(599).optional().catch(undefined),
});

export type FailureDetails = z.infer<typeof failureDetailsSchema>;
export type FailureCause = FailureDetails['cause'];

export class BackupFailure extends Error {
  constructor(message: string, readonly diagnostics: FailureDetails = { cause: 'unknown' }) {
    super(message);
  }
}

export type Mode = 'backup' | 'monitor' | 'integrity' | 'retention-check';
export type SourceKind = 'read-replica' | 'single-node-read-only';
export type Env = Readonly<Record<string, string | undefined>>;
export type Settings = {
  bucket: string;
  region: string;
  prefix: 'neon' | 'ovh';
  coreTables: string[];
  accessKeyId: string;
  secretAccessKey: string;
  endpoint: string | undefined;
  rehearsal: boolean;
};

export type ListedObject = { key: string; size: number };
export type ObjectBody = { text: string } | { path: string; size: number };
export type Writer = { put: (key: string, body: ObjectBody, checksum: string) => Promise<string | undefined> };
export type Reader = {
  list: () => AsyncIterable<ListedObject>;
  get: (key: string) => Promise<Readable>;
};

type Inspection = { hex: string; bytes: number; header: Buffer };
type Workspace = {
  path: (name: string) => string;
  inspect: (path: string) => Promise<Inspection>;
  remove: (path: string) => void;
  download: (body: Readable, path: string) => Promise<void>;
};
export type LocalEffects = {
  run: (command: 'psql' | 'pg_dump' | 'age', args: string[], env?: Env) => Promise<string>;
  withWorkspace: <T>(run: (work: Workspace) => Promise<T>) => Promise<T>;
};
export type ManifestOrigin = { pod?: string; job?: string } | 'legacy' | 'unknown';

export type BackupObjectLog = { key: string; bytes: number; sha256: string };
type BackupManifestLog = {
  timestamp: string;
  source: string;
  database: string;
  serverVersion: string;
  pgMajor: number;
  dumpBytes: number;
  encryptedBytes: number;
  sha256Dump: string;
  sha256Encrypted: string;
  recipientSha256: string;
  rowCounts: Record<string, number>;
  origin: ManifestOrigin;
};

export type ResultDetails = {
  origin?: ManifestOrigin;
  incompleteSets?: number;
  backupKey?: string;
  encryptedBytes?: number;
  ageHours?: number;
};

export type LogEvent = ResultDetails & Omit<FailureDetails, 'cause'> & {
  level: 'info' | 'warn' | 'error';
  mode: Mode | 'invalid';
  event: string;
  reason?: string;
  cause?: FailureCause | 'invalid-mode' | 'outside-cluster';
  backupKeys?: string[];
  objects?: BackupObjectLog[];
  manifest?: BackupManifestLog;
  region?: string;
};

export type Effects = LocalEffects & {
  now: () => Date;
  writer: (settings: Settings) => Writer;
  reader: (settings: Settings) => Reader;
  alert: (message: string) => Promise<void>;
  log: (event: LogEvent) => void;
};

export function optional(env: Env, name: string): string | undefined {
  return env[name]?.trim() || undefined;
}

export function required(env: Env, name: string): string {
  const value = env[name];
  if (!value?.trim()) throw new BackupFailure(`missing ${name}`);
  return value;
}

export const BACKUP_TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;
const AWS_REGION = /^[a-z]{2,4}(?:-[a-z]+)+-[1-9]\d*$/u;
const DEFAULT_ALERT_REGION = 'eu-central-1';

export function alertRegionFrom(env: Env) {
  const configured = optional(env, 'ALERT_AWS_REGION');
  if (configured !== undefined && !AWS_REGION.test(configured)) return { region: DEFAULT_ALERT_REGION, malformed: true };
  return { region: configured ?? DEFAULT_ALERT_REGION, malformed: false };
}

const ENDPOINT_OVERRIDES = ['BACKUP_S3_ENDPOINT', 'ALERT_SNS_ENDPOINT'] as const;

export function rehearsalEndpoint(env: Env, name: typeof ENDPOINT_OVERRIDES[number]): string | undefined {
  return env['BACKUP_REHEARSAL'] === 'true' ? optional(env, name) : undefined;
}

function validateEndpointOverrides(env: Env): void {
  if (Object.keys(env).some((name) => name.startsWith('AWS_ENDPOINT_URL') || name === 'AWS_IGNORE_CONFIGURED_ENDPOINT_URLS')) {
    throw new BackupFailure('AWS SDK endpoint environment variables are not allowed');
  }
  for (const name of ENDPOINT_OVERRIDES) {
    if (optional(env, name) && !rehearsalEndpoint(env, name)) throw new BackupFailure(`${name} requires BACKUP_REHEARSAL=true`);
  }
}

function modeForArgs(args: readonly string[]): Mode | 'invalid' {
  const [mode] = args;
  if (args.length === 1 && (mode === 'backup' || mode === 'monitor' || mode === 'integrity' || mode === 'retention-check')) return mode;
  return 'invalid';
}

export function parseMode(args: readonly string[]): Mode {
  const mode = modeForArgs(args);
  if (mode === 'invalid') throw new BackupFailure('expected exactly one backup mode');
  return mode;
}

export function isSourceKind(value: unknown): value is SourceKind {
  return value === 'read-replica' || value === 'single-node-read-only';
}

export function settingsFrom(env: Env): Settings {
  validateEndpointOverrides(env);
  const prefix = optional(env, 'BACKUP_S3_PREFIX') ?? 'neon';
  if (prefix !== 'neon' && prefix !== 'ovh') throw new BackupFailure('invalid BACKUP_S3_PREFIX');
  const coreTables = (optional(env, 'CORE_TABLES') ?? 'tenants,members,products').split(',');
  if (coreTables.some((name) => !BACKUP_TABLE_NAME.test(name)) || new Set(coreTables).size !== coreTables.length) {
    throw new BackupFailure('invalid CORE_TABLES');
  }
  const bucket = required(env, 'BACKUP_S3_BUCKET');
  const region = required(env, 'BACKUP_AWS_REGION');
  if (!AWS_REGION.test(region)) throw new BackupFailure('invalid BACKUP_AWS_REGION');
  return {
    bucket, region, prefix, coreTables,
    accessKeyId: required(env, 'AWS_ACCESS_KEY_ID'), secretAccessKey: required(env, 'AWS_SECRET_ACCESS_KEY'),
    endpoint: rehearsalEndpoint(env, 'BACKUP_S3_ENDPOINT'), rehearsal: env['BACKUP_REHEARSAL'] === 'true',
  };
}

export const AGE_HEADER = Buffer.from('age-encryption.org/v1\n');
export const METADATA_LIMIT = 64 * 1024;
export const SHA256_HEX = /^[a-f0-9]{64}$/u;
