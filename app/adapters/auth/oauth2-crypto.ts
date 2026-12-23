import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { oauth2PkceValueSchema } from '#core/domain/oauth2.js';

import { createSignInClientCrypto } from './sign-in-client-crypto.js';

const sha256 = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();
const randomId = (bytes: number): string => randomBytes(bytes).toString('base64url');
const domainSeparatedHash = (domain: string, value: string): string =>
  sha256(`together:${domain}\0${value}`).toString('base64url');

const equal = (left: string, right: string): boolean => {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
};

const signInClientSecretHash = createSignInClientCrypto().hash;

export const createOAuth2Crypto = () => ({
  verifyClientSecret: (secret: string, hash: string) => equal(signInClientSecretHash(secret), hash),
  generateRequestId: () => randomId(32),
  generateSubject: () => `u_${randomId(16)}`,
  generateCode: () => `tc_ac_${randomId(32)}`,
  hashCode: (code: string) => domainSeparatedHash('oauth-code', code),
  generateAccessToken: () => `tc_at_${randomId(32)}`,
  hashAccessToken: (token: string) => domainSeparatedHash('oauth-at', token),
  generateHostChallenge: () => `tc-host-proof=${randomId(32)}`,
  hashHostChallenge: (challenge: string) => domainSeparatedHash('host-challenge', challenge),
  verifyHostChallenge: (challenge: string, hash: string) => equal(domainSeparatedHash('host-challenge', challenge), hash),
  verifyPkceS256: (verifier: string, challenge: string) =>
    oauth2PkceValueSchema.safeParse(verifier).success && equal(sha256(verifier).toString('base64url'), challenge),
});

export const oidcAccessTokenHash = (accessToken: string): string => sha256(accessToken).subarray(0, 16).toString('base64url');
