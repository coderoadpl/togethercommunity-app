import type { Readable } from 'node:stream';

export class BackupFailure extends Error {}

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

type LogEvent = {
  level: 'info' | 'warn' | 'error';
  mode: Mode | 'invalid';
  event: string;
  reason?: string;
  origin?: ManifestOrigin;
  backupKeys?: string[];
  incompleteSets?: number;
};

export type Effects = LocalEffects & {
  now: () => Date;
  writer: (settings: Settings) => Writer;
  reader: (settings: Settings) => Reader;
  alert: (message: string) => Promise<void>;
  log: (event: LogEvent) => void;
};

export function optional(env: Env, name: string): string | undefined {
  const value = env[name];
  return value?.trim() ? value : undefined;
}

export function required(env: Env, name: string): string {
  const value = optional(env, name);
  if (value === undefined) throw new BackupFailure(`missing ${name}`);
  return value;
}

function awsRegion(name: string, value: string): string {
  if (!/^[a-z]{2,4}(?:-[a-z]+)+-[1-9]\d*$/u.test(value)) throw new BackupFailure(`invalid ${name}`);
  return value;
}

export function alertRegion(env: Env): string {
  return awsRegion('ALERT_AWS_REGION', optional(env, 'ALERT_AWS_REGION') ?? 'eu-central-1');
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

export function parseMode(args: readonly string[]): Mode {
  const [mode] = args;
  if (args.length === 1 && (mode === 'backup' || mode === 'monitor' || mode === 'integrity' || mode === 'retention-check')) return mode;
  throw new BackupFailure('expected exactly one backup mode');
}

export function isSourceKind(value: unknown): value is SourceKind {
  return value === 'read-replica' || value === 'single-node-read-only';
}

export function settingsFrom(env: Env): Settings {
  validateEndpointOverrides(env);
  alertRegion(env);
  const prefix = optional(env, 'BACKUP_S3_PREFIX') ?? 'neon';
  if (prefix !== 'neon' && prefix !== 'ovh') throw new BackupFailure('invalid BACKUP_S3_PREFIX');
  const coreTables = (optional(env, 'CORE_TABLES') ?? 'tenants,members,products').split(',');
  if (coreTables.some((name) => !/^[a-z_][a-z0-9_]{0,62}$/u.test(name)) || new Set(coreTables).size !== coreTables.length) {
    throw new BackupFailure('invalid CORE_TABLES');
  }
  return {
    bucket: required(env, 'BACKUP_S3_BUCKET'),
    region: awsRegion('BACKUP_AWS_REGION', required(env, 'BACKUP_AWS_REGION')), prefix, coreTables,
    accessKeyId: required(env, 'AWS_ACCESS_KEY_ID'), secretAccessKey: required(env, 'AWS_SECRET_ACCESS_KEY'),
    endpoint: rehearsalEndpoint(env, 'BACKUP_S3_ENDPOINT'), rehearsal: env['BACKUP_REHEARSAL'] === 'true',
  };
}

export const AGE_HEADER = Buffer.from('age-encryption.org/v1\n');
export const METADATA_LIMIT = 64 * 1024;
export const SHA256_HEX = /^[a-f0-9]{64}$/u;
