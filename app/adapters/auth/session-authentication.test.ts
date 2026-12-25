import { describe, expect, it } from 'vitest';

import type { SessionAuthenticationFactor } from '#core/server/session-authentication.js';

import { encodeSessionAuthentication, readSessionAuthentication } from './session-authentication.js';

const created = '2026-12-11T11:00:00.000Z';
const at = '2026-12-11T12:00:00.000Z';
const secret = 'fixture-session-authentication-key';
const session = { id: 'existing-session', createdAt: new Date(created), twoFactorEnabled: false };
const proof = (factor: SessionAuthenticationFactor, sessionId = session.id, when = at) =>
  encodeSessionAuthentication({ at: when, sessionId, factor }, secret);
const read = (cookie: string | undefined, current = session, now = at) => readSessionAuthentication(current, cookie, secret, now);

describe('session authentication evidence', () => {
  it('needs a session-bound proof and never falls back to the session creation time', () => {
    expect(read(undefined)).toBeNull();
    expect(read(undefined, session, created)).toBeNull();
    expect(read(proof('password'))).toBe(at);
    expect(read(proof('password', 'another-session'))).toBeNull();
    expect(read(proof('password'), { ...session, createdAt: new Date('2026-12-11T12:00:01.000Z') })).toBeNull();
  });

  it.each(['password', 'magic_link', 'social', 'passkey', 'totp'] as const)('accepts %s evidence for a single-factor account', (factor) => {
    expect(read(proof(factor))).toBe(at);
  });

  it('rejects tampered, future, expired and unknown-factor evidence', () => {
    const cookie = proof('password');
    expect(read(`${cookie[0] === 'A' ? 'B' : 'A'}${cookie.slice(1)}`)).toBeNull();
    expect(read(cookie, session, '2026-12-11T11:59:59.999Z')).toBeNull();
    expect(read(cookie, session, '2026-12-11T12:15:00.000Z')).toBe(at);
    expect(read(cookie, session, '2026-12-11T12:15:00.001Z')).toBeNull();
    const payload = Buffer.from(JSON.stringify({ sessionId: session.id, at, factor: 'sign_up' })).toString('base64url');
    const forged = `${payload}.${cookie.split('.')[1] ?? ''}`;
    expect(read(forged)).toBeNull();
  });

  it('requires passkey or TOTP evidence for a two-factor account', () => {
    const mfa = { ...session, twoFactorEnabled: true };
    expect(read(undefined, mfa)).toBeNull();
    expect(read(proof('password'), mfa)).toBeNull();
    expect(read(proof('magic_link'), mfa)).toBeNull();
    expect(read(proof('social'), mfa)).toBeNull();
    expect(read(proof('passkey'), mfa)).toBe(at);
    expect(read(proof('totp'), mfa)).toBe(at);
  });
});
