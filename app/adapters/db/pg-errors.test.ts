import pg from 'pg';
import { describe, expect, it } from 'vitest';

import { endedByConcurrentSession, queryCanceled, safePgFailure, uniqueViolation, uniqueViolationIn } from './pg-errors.js';

describe('queryCanceled', () => {
  it.each([
    { name: 'a driver error', cause: { code: '57014' } },
    { name: 'a wrapped driver error', cause: { cause: { code: '57014' } } },
  ])('recognizes $name', ({ cause }) => {
    expect(queryCanceled(cause)).toBe(true);
  });

  it.each([
    { name: 'another driver code', cause: { code: '23505' } },
    { name: 'a plain error', cause: new Error('canceling statement due to statement timeout') },
    { name: 'a nullish cause', cause: null },
  ])('rejects $name', ({ cause }) => {
    expect(queryCanceled(cause)).toBe(false);
  });
});

describe('uniqueViolation', () => {
  it.each([
    { name: 'any constraint', cause: { code: '23505', constraint: 'members_pkey' }, constraint: undefined, expected: true },
    { name: 'the named constraint', cause: { code: '23505', constraint: 'members_pkey' }, constraint: 'members_pkey', expected: true },
    { name: 'another constraint', cause: { code: '23505', constraint: 'members_pkey' }, constraint: 'members_email_key', expected: false },
    { name: 'another driver code', cause: { code: '57014' }, constraint: undefined, expected: false },
  ])('matches $name', ({ cause, constraint, expected }) => {
    expect(uniqueViolation(cause, constraint)).toBe(expected);
  });
});

describe('uniqueViolationIn', () => {
  it.each([
    { name: 'a listed constraint', cause: { cause: { code: '23505', constraint: 'members_email_key' } }, expected: true },
    { name: 'an unlisted constraint', cause: { code: '23505', constraint: 'members_pkey' }, expected: false },
    { name: 'a missing constraint', cause: { code: '23505' }, expected: false },
  ])('matches $name', ({ cause, expected }) => {
    expect(uniqueViolationIn(cause, ['members_email_key'])).toBe(expected);
  });
});

describe('endedByConcurrentSession', () => {
  it.each(['40001', '40P01', '55P03'])('recognizes %s at every depth of the cause chain', (code) => {
    const driverError = Object.assign(new Error('driver'), { code });
    const queryError = new Error('query', { cause: driverError });
    const codedWrapper = Object.assign(new Error('wrapper', { cause: queryError }), { code: 'WRAPPED' });

    for (const error of [driverError, queryError, codedWrapper]) expect(endedByConcurrentSession(error)).toBe(true);
  });

  it.each([
    { name: 'a statement timeout', error: { cause: { code: '57014' } } },
    { name: 'a unique violation', error: { code: '23505' } },
    { name: 'a message that only names a code', error: new Error('40P01') },
    { name: 'a nullish error', error: null },
  ])('rejects $name', ({ error }) => {
    expect(endedByConcurrentSession(error)).toBe(false);
  });

  it('ends on a cause chain that points back to itself', () => {
    const error = new Error('first');
    error.cause = new Error('second', { cause: error });

    expect(endedByConcurrentSession(error)).toBe(false);
  });
});

describe('safePgFailure', () => {
  it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'ENOENT', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID'])('prints only the fixed fields for nested %s', (code) => {
    const error = new AggregateError([new Error('MARKER-1', {
      cause: Object.assign(new Error('MARKER-2'), { code }),
    })], 'MARKER-3');
    expect(safePgFailure(error, { fixedFields: true })).toBe(`class=Error code=${code}`);
  });

  it.each(['22P02', 'ABCDE', 'ERR_TLS_MARKER', 'MARKER-1'])('omits an unrecognized non-driver code %s', (code) => {
    expect(safePgFailure(Object.assign(new Error('MARKER-2'), { code }), { fixedFields: true })).toBe('class=Error');
  });

  it.each(['12', 12, 'MARKER-1', '12 MARKER-1', -1, 1.5, Infinity, undefined])('prints only a numeric driver position: %s', (position) => {
    const error = Object.assign(new pg.DatabaseError('MARKER-2', 0, 'error'), { code: '42601', position });
    expect(safePgFailure(error, { fixedFields: true, migrationTag: '0001_probe', statement: 2 })).toBe(
      'migration=0001_probe statement=2 class=DatabaseError sqlstate=42601' + (position === '12' || position === 12 ? ' position=12' : ''),
    );
  });

  it('prints only the fixed fields through nested causes and aggregate members', () => {
    const driver = Object.assign(new pg.DatabaseError('MARKER-1', 0, 'error'), {
      code: '23505', detail: 'MARKER-2', where: 'MARKER-3', hint: 'MARKER-4',
      query: 'MARKER-5', parameters: ['MARKER-6'],
      schema: 'public', table: 'members', column: 'email', constraint: 'members_email_key',
    });
    const aggregate = new AggregateError([
      new Error('MARKER-7', { cause: driver }),
      Object.assign(new pg.DatabaseError('MARKER-8', 0, 'error'), { code: '22P02', constraint: 'MARKER-9' }),
    ], 'MARKER-10');
    const output = safePgFailure(new Error('MARKER-11', { cause: aggregate }), { fixedFields: true, migrationTag: '0001_probe' });
    expect(output).toBe('migration=0001_probe class=DatabaseError sqlstate=22P02\n'
      + 'migration=0001_probe class=DatabaseError sqlstate=23505 schema=public table=members column=email constraint=members_email_key');
    expect(output).not.toContain('MARKER-');
  });

  it('prints only the fixed fields for a cyclic cause', () => {
    const error = Object.assign(new pg.DatabaseError('MARKER-1', 0, 'error'), { code: '22P02' });
    error.cause = new AggregateError([error], 'MARKER-2', { cause: error });
    expect(safePgFailure(error, { fixedFields: true })).toBe('class=DatabaseError sqlstate=22P02');
  });

  it('prints only the fixed fields without reading other properties', () => {
    const error = Object.assign(new pg.DatabaseError('MARKER-1', 0, 'error'), { code: '22P02' });
    for (const key of ['message', 'detail', 'hint', 'where', 'query', 'parameters', 'stack']) {
      Object.defineProperty(error, key, { get: () => { throw new Error('MARKER-2'); } });
    }
    expect(safePgFailure(error, { fixedFields: true })).toBe('class=DatabaseError sqlstate=22P02');
  });

  it.each([null, undefined, 'MARKER-1', 42])('prints only the fixed fields for a thrown value %s', (value) => {
    expect(safePgFailure(value, { fixedFields: true })).toBe('class=UnknownError');
  });

  it('quotes identifiers that need delimiters', () => {
    const error = Object.assign(new pg.DatabaseError('MARKER-1', 0, 'error'), {
      code: '23505', schema: 'Example Schema', table: 'Example Table',
      column: 'Example Column', constraint: 'Example Constraint',
    });
    expect(safePgFailure(error, { fixedFields: true, migrationTag: '0001-probe' })).toBe(
      'migration="0001-probe" class=DatabaseError sqlstate=23505 schema="Example Schema" table="Example Table" column="Example Column" constraint="Example Constraint"',
    );
  });

  it('preserves the default summary format', () => {
    expect(safePgFailure({ code: '23505', constraint: 'members_email_key' })).toBe('unique violation: members_email_key');
    expect(safePgFailure({ code: '57014' })).toBe('database error 57014');
  });
});
