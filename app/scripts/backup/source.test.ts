import { describe, expect, it } from 'vitest';

import { majorVersion, normalizeSourceUrl, parseProbe, postgresEnvironment, readOnlyFailures, validateRecipient } from './source.js';

const role = 'backup_reader';
const uri = `postgresql://${role}:fake%3Avalue@db.example.invalid/example`;

describe('normalizeSourceUrl', () => {
  it('adds sslmode=require when the URL has none', () => {
    expect(normalizeSourceUrl(uri, role)).toBe(`${uri}?sslmode=require`);
  });

  it('keeps an existing query string and a percent-encoded password', () => {
    expect(normalizeSourceUrl(`${uri}?connect_timeout=8`, role)).toBe(`${uri}?connect_timeout=8&sslmode=require`);
  });

  it.each(['verify-ca', 'verify-full'])('keeps the stronger TLS mode %s', (mode) => {
    expect(normalizeSourceUrl(`${uri}?sslmode=${mode}`, role)).toBe(`${uri}?sslmode=${mode}`);
  });

  it.each(['disable', 'allow', 'prefer', 'require&sslmode=disable'])('rejects unusable SSL options %s', (mode) => {
    expect(() => normalizeSourceUrl(`${uri}?sslmode=${mode}`, role)).toThrow('must not weaken TLS');
  });

  it('requires the expected database role', () => {
    expect(() => normalizeSourceUrl(uri, 'other_role')).toThrow('expected read-only role');
  });

  it('rejects a URL without credentials', () => {
    expect(() => normalizeSourceUrl('postgres://db.example.invalid/example', role)).toThrow('expected read-only role');
  });

  it('rejects a non-Postgres scheme', () => {
    expect(() => normalizeSourceUrl('https://db.example.invalid/example', role)).toThrow('must be a postgres:// url');
  });

  it.each(['', 'not a URL'])('rejects an empty or unparseable value (%s)', (value) => {
    expect(() => normalizeSourceUrl(value, role)).toThrow('BACKUP_DATABASE_URL');
  });
});

describe('postgresEnvironment', () => {
  it('decodes discrete libpq variables, including TLS and channel binding', () => {
    expect(postgresEnvironment(`${uri}?sslmode=verify-full&sslrootcert=system&channel_binding=require`, role)).toMatchObject({
      PGHOST: 'db.example.invalid', PGPORT: '5432', PGUSER: role, PGDATABASE: 'example', PGPASSWORD: 'fake:value',
      PGSSLMODE: 'verify-full', PGSSLROOTCERT: 'system', PGCHANNELBINDING: 'require', PGGSSENCMODE: 'disable', PGPASSFILE: '/dev/null',
    });
  });

  it.each(['user=other', 'host=other', 'sslkey=elsewhere', 'connect_timeout=3&connect_timeout=0'])('rejects %s instead of silently applying or ignoring it', (query) => {
    expect(() => postgresEnvironment(`${uri}?${query}`, role)).toThrow('unsupported or duplicate');
  });

  it.each(['%2Fwork', '%40socket', 'one.example.invalid,two.example.invalid'])('requires one TCP host (%s)', (host) => {
    expect(() => postgresEnvironment(`postgresql://${role}:fake@${host}/example`, role)).toThrow('single TCP host');
  });
});

describe('parseProbe', () => {
  it('reads the five fields psql prints', () => {
    expect(parseProbe('t|on|backup_reader|f|170005\n')).toEqual({
      inRecovery: true, transactionReadOnly: true, currentUser: role, superuser: false, serverVersionNum: 170005,
    });
  });

  it('rejects a truncated probe', () => {
    expect(() => parseProbe('t|on|backup_reader')).toThrow('five fields');
  });

  it('rejects an unusable boolean', () => {
    expect(() => parseProbe('maybe|on|backup_reader|f|170005')).toThrow('invalid read-only probe boolean for pg_is_in_recovery');
  });

  it('rejects a server version older than Postgres 10', () => {
    expect(() => parseProbe('t|on|backup_reader|f|90601')).toThrow('server_version_num');
  });
});

describe('readOnlyFailures', () => {
  it('passes a replica session held by the read-only role', () => {
    expect(readOnlyFailures(parseProbe('t|on|backup_reader|f|170005'), role)).toEqual([]);
  });

  it('catches a connection to the primary in replica mode', () => {
    expect(readOnlyFailures(parseProbe('f|on|backup_reader|f|170005'), role)).toEqual(['pg_is_in_recovery() is false']);
  });

  it('passes a read-only non-replica in single-node mode', () => {
    expect(readOnlyFailures(parseProbe('f|on|backup_reader|f|170005'), role, 'single-node-read-only')).toEqual([]);
  });

  it('catches a writable session', () => {
    expect(readOnlyFailures(parseProbe('t|off|backup_reader|f|170005'), role)).toEqual(['transaction_read_only is off']);
  });

  it('catches a powerful role even on a replica', () => {
    expect(readOnlyFailures(parseProbe('t|on|other|t|170005'), role)).toEqual([
      'current_user does not match the read-only role', 'the database role is a superuser',
    ]);
  });

  it('reports all four problems with a misconfigured replica', () => {
    expect(readOnlyFailures(parseProbe('f|off|other|t|170005'), role)).toHaveLength(4);
  });

  it('reports the other three problems on a single node', () => {
    expect(readOnlyFailures(parseProbe('f|off|other|t|170005'), role, 'single-node-read-only')).toHaveLength(3);
  });
});

it('derives the major from server_version_num', () => {
  expect([100023, 160010, 170005, 180000].map(majorVersion)).toEqual([10, 16, 17, 18]);
});

it('accepts a public-recipient format and rejects other input without echoing it', () => {
  const sample = 'age1fakepublicrecipient';
  expect(validateRecipient(sample)).toBe(sample);
  for (const invalid of ['', 'ssh-fake', 'AGE-SECRET-KEY-', 'age1-AGE-SECRET-KEY-']) {
    expect(() => validateRecipient(invalid)).toThrow('must be an age public recipient');
  }
});
