import { describe, expect, it } from 'vitest';

import { endedByConcurrentSession, queryCanceled, uniqueViolation, uniqueViolationIn } from './pg-errors.js';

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
