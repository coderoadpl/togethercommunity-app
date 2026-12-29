import { BackupFailure } from './contracts.js';
import type { Env, SourceKind } from './contracts.js';

const PG_OPTIONS = new Map([
  ['sslmode', { variable: 'PGSSLMODE' }], ['sslrootcert', { variable: 'PGSSLROOTCERT' }],
  ['sslcrl', { variable: 'PGSSLCRL' }], ['sslcrldir', { variable: 'PGSSLCRLDIR' }],
  ['connect_timeout', { variable: 'PGCONNECT_TIMEOUT' }], ['application_name', { variable: 'PGAPPNAME' }],
  ['channel_binding', { variable: 'PGCHANNELBINDING', allowed: ['require'] }],
  ['sslnegotiation', { variable: 'PGSSLNEGOTIATION', allowed: ['direct', 'postgres'] }],
  ['ssl_min_protocol_version', { variable: 'PGSSLMINPROTOCOLVERSION', allowed: ['TLSv1.2', 'TLSv1.3'] }],
]);

export const DEFAULT_BACKUP_ROLE = 'backup_reader';

function sourceUrl(raw: string, expectedRole: string): URL {
  const value = raw.trim();
  if (!value) throw new BackupFailure('BACKUP_DATABASE_URL is empty');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BackupFailure('BACKUP_DATABASE_URL is not a parseable connection string');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new BackupFailure('BACKUP_DATABASE_URL must be a postgres:// url');
  }
  if (!url.hostname) throw new BackupFailure('BACKUP_DATABASE_URL carries no host');
  const user = decodeConnectionField(url.username);
  if (!user || user !== expectedRole) throw new BackupFailure('BACKUP_DATABASE_URL does not use the expected read-only role');

  return url;
}

function decodeConnectionField(value: string): string {
  try {
    const decoded = decodeURIComponent(value);
    if (!decoded.includes('\0')) return decoded;
  } catch {
    throw new BackupFailure('invalid URL encoding in BACKUP_DATABASE_URL');
  }
  throw new BackupFailure('invalid URL encoding in BACKUP_DATABASE_URL');
}

export function postgresEnvironment(raw: string, expectedRole: string, kind: SourceKind): Env {
  const url = sourceUrl(raw, expectedRole);
  const host = decodeConnectionField(url.hostname.replace(/^\[|\]$/gu, ''));
  if (host.startsWith('/') || host.startsWith('@') || host.includes(',')) {
    throw new BackupFailure('BACKUP_DATABASE_URL must use a single TCP host');
  }
  const env: Record<string, string> = {
    PGHOST: host,
    PGPORT: url.port || '5432',
    PGUSER: expectedRole,
    PGPASSWORD: decodeConnectionField(url.password),
    PGDATABASE: decodeConnectionField(url.pathname.slice(1)) || expectedRole,
    PGPASSFILE: '/dev/null',
    PGGSSENCMODE: 'disable',
    PGCONNECT_TIMEOUT: '15',
    PGSSLMODE: 'verify-full',
    PGSSLROOTCERT: '/etc/ssl/certs/ca-certificates.crt',
    PGTARGETSESSIONATTRS: kind === 'read-replica' ? 'standby' : 'read-only',
  };
  if (kind === 'single-node-read-only') env.PGOPTIONS = '-c default_transaction_read_only=on';
  const seen = new Set<string>();
  for (const [name, value] of url.searchParams) {
    const option = PG_OPTIONS.get(name);
    if (name === 'sslmode' && value !== 'verify-full') throw new BackupFailure('BACKUP_DATABASE_URL requires sslmode=verify-full');
    if (!option || seen.has(name) || !value.trim() || value.includes('\0') || (option.allowed && !option.allowed.includes(value))) {
      throw new BackupFailure('unsupported or duplicate BACKUP_DATABASE_URL option');
    }
    seen.add(name);
    env[option.variable] = value;
  }
  return env;
}

export function validateRecipient(recipient: string): string {
  if (!/^age1[0-9a-z]+$/u.test(recipient) || /AGE-SECRET-KEY-/iu.test(recipient)) {
    throw new BackupFailure('BACKUP_AGE_RECIPIENT must be an age public recipient', { cause: 'age-recipient', tool: 'age' });
  }
  return recipient;
}

type ReadOnlyProbe = {
  inRecovery: boolean;
  transactionReadOnly: boolean;
  currentUser: string;
  superuser: boolean;
  serverVersionNum: number;
};

function asBoolean(raw: string, field: string): boolean {
  if (raw === 't' || raw === 'on' || raw === 'true') return true;
  if (raw === 'f' || raw === 'off' || raw === 'false') return false;
  throw new BackupFailure(`invalid read-only probe boolean for ${field}`);
}

export function parseProbe(raw: string): ReadOnlyProbe {
  const [recovery, transaction, currentUser, superuser, version, ...extra] = raw.trim().split('|');
  if (recovery === undefined || transaction === undefined || currentUser === undefined || superuser === undefined || version === undefined || extra.length > 0) {
    throw new BackupFailure('read-only probe must return five fields');
  }
  const serverVersionNum = Number(version);
  if (!/^\d+$/u.test(version) || !Number.isSafeInteger(serverVersionNum) || serverVersionNum < 100000) {
    throw new BackupFailure('invalid read-only probe server_version_num');
  }
  return {
    inRecovery: asBoolean(recovery, 'pg_is_in_recovery'),
    transactionReadOnly: asBoolean(transaction, 'transaction_read_only'),
    currentUser,
    superuser: asBoolean(superuser, 'rolsuper'),
    serverVersionNum,
  };
}

export function readOnlyFailures(probe: ReadOnlyProbe, expectedRole: string, kind: SourceKind = 'read-replica'): string[] {
  const failures: string[] = [];
  if (kind === 'read-replica' && !probe.inRecovery) failures.push('pg_is_in_recovery() is false');
  if (!probe.transactionReadOnly) failures.push('transaction_read_only is off');
  if (probe.currentUser !== expectedRole) failures.push('current_user does not match the read-only role');
  if (probe.superuser) failures.push('the database role is a superuser');
  return failures;
}

export const majorVersion = (serverVersionNum: number): number => Math.floor(serverVersionNum / 10000);
