import { describe, expect, it } from 'vitest';

import { majorVersion, parseProbe, postgresEnvironment, readOnlyFailures, validateRecipient } from './source.js';

const role = 'backup_reader';
const uri = `postgresql://${role}:fake%3Avalue@db.example.invalid/example`;
const replicaEnvironment = (url: string) => postgresEnvironment(url, role, 'read-replica');

describe('postgresEnvironment', () => {
  it('requires full TLS verification with the bundled CA by default', () => {
    expect(replicaEnvironment(uri)).toEqual({
      PGHOST: 'db.example.invalid', PGPORT: '5432', PGUSER: role, PGDATABASE: 'example', PGPASSWORD: 'fake:value',
      PGSSLMODE: 'verify-full', PGSSLROOTCERT: '/etc/ssl/certs/ca-certificates.crt', PGTARGETSESSIONATTRS: 'standby',
      PGGSSENCMODE: 'disable', PGPASSFILE: '/dev/null', PGCONNECT_TIMEOUT: '15',
    });
  });

  it('asks a single node for a read-only session and leaves a replica session untouched', () => {
    expect(postgresEnvironment(uri, role, 'single-node-read-only')).toEqual({
      ...replicaEnvironment(uri), PGTARGETSESSIONATTRS: 'read-only', PGOPTIONS: '-c default_transaction_read_only=on',
    });
    expect(replicaEnvironment(uri)).not.toHaveProperty('PGOPTIONS');
  });

  it.each(['disable', 'allow', 'prefer', 'require', 'verify-ca', ''])('rejects a weaker TLS mode (%s)', (mode) => {
    expect(() => replicaEnvironment(`${uri}?sslmode=${mode}`)).toThrow('requires sslmode=verify-full');
  });

  it('requires the expected database role', () => {
    expect(() => postgresEnvironment(uri, 'other_role', 'read-replica')).toThrow('expected read-only role');
    expect(() => replicaEnvironment('postgres://db.example.invalid/example')).toThrow('expected read-only role');
  });

  it('rejects a non-Postgres scheme', () => {
    expect(() => replicaEnvironment('https://db.example.invalid/example')).toThrow('must be a postgres:// url');
  });

  it.each(['', 'not a URL'])('rejects an empty or unparseable value (%s)', (value) => {
    expect(() => replicaEnvironment(value)).toThrow('BACKUP_DATABASE_URL');
  });

  it('honors explicit connection options without relaxing TLS or the session guard', () => {
    const query = 'sslmode=verify-full&sslrootcert=/certs/example.crt&sslcrl=/certs/example.crl&sslcrldir=/certs'
      + '&channel_binding=require&connect_timeout=8&application_name=backup-test&sslnegotiation=direct&ssl_min_protocol_version=TLSv1.3';
    expect(postgresEnvironment(`${uri}?${query}`, role, 'single-node-read-only')).toMatchObject({
      PGSSLMODE: 'verify-full', PGSSLROOTCERT: '/certs/example.crt', PGSSLCRL: '/certs/example.crl', PGSSLCRLDIR: '/certs',
      PGCHANNELBINDING: 'require', PGCONNECT_TIMEOUT: '8', PGAPPNAME: 'backup-test', PGSSLNEGOTIATION: 'direct',
      PGSSLMINPROTOCOLVERSION: 'TLSv1.3', PGTARGETSESSIONATTRS: 'read-only',
    });
    expect(replicaEnvironment(`${uri}?sslnegotiation=postgres&ssl_min_protocol_version=TLSv1.2`)).toMatchObject({
      PGSSLNEGOTIATION: 'postgres', PGSSLMINPROTOCOLVERSION: 'TLSv1.2',
    });
  });

  it.each([
    'user=other', 'host=other', 'sslkey=elsewhere', 'connect_timeout=3&connect_timeout=0', 'sslmode=verify-full&sslmode=verify-full',
    'options=-c', 'client_encoding=UTF8', 'ssl_max_protocol_version=TLSv1.3', 'target_session_attrs=any',
    'channel_binding=disable', 'channel_binding=prefer', 'sslnegotiation=other', 'ssl_min_protocol_version=TLSv1.1',
  ])('rejects unsupported or duplicate option %s', (query) => {
    expect(() => replicaEnvironment(`${uri}?${query}`)).toThrow('unsupported or duplicate');
  });

  it.each(['%2Fwork', '%40socket', 'one.example.invalid,two.example.invalid'])('requires one TCP host (%s)', (host) => {
    expect(() => replicaEnvironment(`postgresql://${role}:fake@${host}/example`)).toThrow('single TCP host');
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
