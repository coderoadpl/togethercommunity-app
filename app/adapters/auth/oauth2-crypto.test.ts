import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createOAuth2Crypto } from './oauth2-crypto.js';

const oauthCrypto = createOAuth2Crypto();

describe('OAuth crypto', () => {
  it('generates opaque IDs and credentials with the required formats', () => {
    expect(oauthCrypto.generateRequestId()).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(oauthCrypto.generateSubject()).toMatch(/^u_[A-Za-z0-9_-]{22}$/u);
    expect(oauthCrypto.generateCode()).toMatch(/^tc_ac_[A-Za-z0-9_-]{43}$/u);
    expect(oauthCrypto.generateAccessToken()).toMatch(/^tc_at_[A-Za-z0-9_-]{43}$/u);
    expect(oauthCrypto.generateHostChallenge()).toMatch(/^tc-host-proof=[A-Za-z0-9_-]{43}$/u);
    expect(oauthCrypto.generateCode()).not.toBe(oauthCrypto.generateCode());
  });

  it('stores independently domain-separated digests and verifies the TXT proof', () => {
    const value = 'tc-host-proof=example';
    const expected = (context: string) => createHash('sha256').update(`together:${context}\0${value}`).digest('base64url');
    expect(oauthCrypto.hashCode(value)).toBe(expected('oauth-code'));
    expect(oauthCrypto.hashAccessToken(value)).toBe(expected('oauth-at'));
    const challengeHash = oauthCrypto.hashHostChallenge(value);
    expect(challengeHash).toBe(expected('host-challenge'));
    expect(oauthCrypto.verifyHostChallenge(value, challengeHash)).toBe(true);
    expect(oauthCrypto.verifyHostChallenge('different', challengeHash)).toBe(false);
    expect(oauthCrypto.verifyHostChallenge(value, expected('oauth-code'))).toBe(false);
    expect(oauthCrypto.verifyHostChallenge(value, 'bad')).toBe(false);
  });

  it('accepts the RFC 7636 S256 example but not a plain or invalid verifier', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
    expect(oauthCrypto.verifyPkceS256(verifier, challenge)).toBe(true);
    expect(oauthCrypto.verifyPkceS256(verifier, verifier)).toBe(false);
    expect(oauthCrypto.verifyPkceS256(`x${verifier}`, challenge)).toBe(false);
    expect(oauthCrypto.verifyPkceS256('x', createHash('sha256').update('x').digest('base64url'))).toBe(false);
  });
});
