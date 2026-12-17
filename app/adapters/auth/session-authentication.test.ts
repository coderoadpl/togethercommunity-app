import { describe, expect, it } from 'vitest';

import { encodeSessionAuthentication, readSessionAuthentication } from './session-authentication.js';

const created = '2026-12-11T11:00:00.000Z';
const at = '2026-12-11T12:00:00.000Z';
const secret = 'fixture-session-authentication-key';
const session = { id: 'existing-session', createdAt: new Date(created), twoFactorEnabled: false };
const proof = (factor: 'password' | 'passkey' | 'totp', sessionId = session.id) =>
  encodeSessionAuthentication({ at, sessionId, factor }, secret);
const read = (cookie: string | undefined, current = session, now = at) => readSessionAuthentication(current, cookie, secret, now);

describe('session authentication evidence', () => {
  it('uses the creation time or a newer session-bound password step-up', () => {
    expect(read(undefined)).toBe(created);
    expect(read(proof('password'))).toBe(at);
    expect(read(proof('password', 'another-session'))).toBe(created);
    expect(read(proof('password'), { ...session, createdAt: new Date('2026-12-11T12:00:01.000Z') })).toBe('2026-12-11T12:00:01.000Z');
  });

  it('rejects tampered, future and expired evidence', () => {
    const cookie = proof('password');
    expect(read(`${cookie[0] === 'A' ? 'B' : 'A'}${cookie.slice(1)}`)).toBe(created);
    expect(read(cookie, session, '2026-12-11T11:59:59.999Z')).toBe(created);
    expect(read(cookie, session, '2026-12-11T12:15:00.000Z')).toBe(at);
    expect(read(cookie, session, '2026-12-11T12:15:00.001Z')).toBe(created);
  });

  it('requires passkey or TOTP evidence for a two-factor account', () => {
    const mfa = { ...session, twoFactorEnabled: true };
    expect(read(undefined, mfa)).toBeNull();
    expect(read(proof('password'), mfa)).toBeNull();
    expect(read(proof('passkey'), mfa)).toBe(at);
    expect(read(proof('totp'), mfa)).toBe(at);
  });
});
