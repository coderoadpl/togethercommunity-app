import { createHash } from 'node:crypto';

import { createLocalJWKSet, exportJWK, generateKeyPair, jwtVerify, SignJWT } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { generateOidcSigningKey, loadOidcSigningKeys } from './oauth2-signing.js';

const input = {
  issuer: 'https://platform.example/api/oauth2',
  subject: 'u_opaque-subject',
  clientId: 'sc_confidential-client',
  issuedAt: 1_800_000_000,
  authTime: 1_799_999_900,
  nonce: 'request-nonce',
  accessToken: 'tc_at_opaque-value',
};
const profile = { name: 'Test User', picture: 'https://platform.example/picture' };
const email = 'user@example.test';
const verify = (token: string, keys: ReturnType<Awaited<ReturnType<typeof loadOidcSigningKeys>>['jwks']>) =>
  jwtVerify(token, createLocalJWKSet(keys), {
    algorithms: ['RS256'], issuer: input.issuer, audience: input.clientId, currentDate: new Date(input.issuedAt * 1000),
  });

let oldKey: Awaited<ReturnType<typeof generateOidcSigningKey>>;
let newKey: typeof oldKey;

beforeAll(async () => {
  [oldKey, newKey] = await Promise.all([generateOidcSigningKey(), generateOidcSigningKey()]);
}, 15_000);

describe('OIDC signing keys', () => {
  it('signs with the first key and publishes only the public key members for rotation', async () => {
    const oldFirst = await loadOidcSigningKeys(JSON.stringify([oldKey, newKey]));
    const newFirst = await loadOidcSigningKeys(JSON.stringify([newKey, oldKey]));
    const jwks = oldFirst.jwks();
    expect(jwks).toEqual({ keys: [oldKey, newKey].map(({ kty, kid, alg, use, n, e }) => ({ kty, kid, alg, use, n, e })) });
    expect(Buffer.from(oldKey.n, 'base64url')).toHaveLength(384);
    expect(Buffer.from(newKey.n, 'base64url')).toHaveLength(384);
    expect(oldKey.kid).not.toBe(newKey.kid);

    const oldToken = await oldFirst.signIdToken({ ...input, profile, email });
    const newToken = await newFirst.signIdToken(input);
    const current = await verify(oldToken, newFirst.jwks());
    const rotated = await verify(newToken, jwks);
    expect(current.protectedHeader).toEqual({ alg: 'RS256', kid: oldKey.kid, typ: 'JWT' });
    expect(rotated.protectedHeader).toEqual({ alg: 'RS256', kid: newKey.kid, typ: 'JWT' });
    const commonClaims = {
      iss: input.issuer,
      sub: input.subject,
      aud: input.clientId,
      iat: input.issuedAt,
      exp: input.issuedAt + 600,
      auth_time: input.authTime,
      nonce: input.nonce,
      at_hash: createHash('sha256').update(input.accessToken).digest().subarray(0, 16).toString('base64url'),
    };
    expect(current.payload).toEqual({ ...commonClaims, ...profile, email, email_verified: true });
    expect(rotated.payload).toEqual(commonClaims);
    jwks.keys.length = 0;
    expect(oldFirst.jwks().keys).toHaveLength(2);
  });

  it('rejects malformed, weak, duplicate, non-RS256 and public-only keys without exposing key material', async () => {
    const { privateKey } = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
    const weakKey = { ...oldKey, ...await exportJWK(privateKey) };
    const { kty, kid, alg, use, n, e } = oldKey;
    const invalidValues = [
      `{"d":"${oldKey.d}"`,
      JSON.stringify([]),
      JSON.stringify([oldKey, oldKey]),
      JSON.stringify([oldKey, newKey, { ...oldKey, kid: 'anotherKid' }, { ...oldKey, kid: 'fourthKid' }]),
      JSON.stringify([{ ...oldKey, kid: 'short' }]),
      JSON.stringify([{ ...oldKey, alg: 'none' }]),
      JSON.stringify([{ ...oldKey, alg: 'HS256' }]),
      JSON.stringify([{ ...oldKey, use: 'enc' }]),
      JSON.stringify([{ kty, kid, alg, use, n, e }]),
      JSON.stringify([{ ...oldKey, q: '!!' }]),
      JSON.stringify([{ ...oldKey, n: newKey.n }]),
      JSON.stringify([oldKey, weakKey]),
    ];
    for (const value of invalidValues) {
      const invalid = loadOidcSigningKeys(value);
      await expect(invalid).rejects.toThrow(new Error(
        'OIDC_SIGNING_KEYS must contain 1–3 valid RS256 private JWKs with unique kids and RSA moduli of at least 3072 bits',
      ));
      await expect(invalid).rejects.not.toHaveProperty('cause');
    }
  });

  it('replaces signing errors with a fixed message and no underlying cause', async () => {
    const signing = await loadOidcSigningKeys(JSON.stringify([oldKey]));
    const sign = vi.spyOn(SignJWT.prototype, 'sign').mockRejectedValue(new Error(oldKey.d));
    try {
      const failure = signing.signIdToken(input);
      await expect(failure).rejects.toThrow(new Error('OIDC ID token signing failed'));
      await expect(failure).rejects.not.toHaveProperty('cause');
    } finally {
      sign.mockRestore();
    }
  });
});
