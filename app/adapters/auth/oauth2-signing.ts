import { randomBytes } from 'node:crypto';

import { exportJWK, generateKeyPair, importJWK, SignJWT } from 'jose';
import { z } from 'zod';

import { oidcAccessTokenHash } from './oauth2-crypto.js';

const ALGORITHM = 'RS256';
const MIN_MODULUS_LENGTH = 3072;
const ID_TOKEN_LIFETIME_SECONDS = 600;
const INVALID_SIGNING_KEYS = 'OIDC_SIGNING_KEYS must contain 1–3 valid RS256 private JWKs with unique kids and RSA moduli of at least 3072 bits';

const base64urlUInt = z.string().regex(/^[A-Za-z0-9_-]+$/u).refine((value) => {
  const decoded = Buffer.from(value, 'base64url');
  return decoded[0] !== 0 && decoded.toString('base64url') === value;
});
const publicJwkSchema = z.object({
  kty: z.literal('RSA'),
  kid: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/u),
  alg: z.literal(ALGORITHM),
  use: z.literal('sig'),
  n: base64urlUInt,
  e: base64urlUInt,
});
const privateJwkSchema = publicJwkSchema.extend({
  d: base64urlUInt,
  p: base64urlUInt,
  q: base64urlUInt,
  dp: base64urlUInt,
  dq: base64urlUInt,
  qi: base64urlUInt,
}).strict();
const signingJwksSchema = z.array(privateJwkSchema).min(1).max(3)
  .refine((keys) => new Set(keys.map(({ kid }) => kid)).size === keys.length);

type PublicJwk = z.infer<typeof publicJwkSchema>;

type OidcIdTokenInput = {
  issuer: string;
  subject: string;
  clientId: string;
  issuedAt: number;
  authTime: number;
  nonce: string;
  accessToken: string;
  profile?: { name: string; picture?: string };
  email?: string;
};

export type OidcSigning = {
  jwks: () => { keys: PublicJwk[] };
  signIdToken: (input: OidcIdTokenInput) => Promise<string>;
};

const importSigningKey = async (jwk: z.infer<typeof privateJwkSchema>) => {
  const publicJwk = publicJwkSchema.parse(jwk);
  const key = await importJWK(jwk, ALGORITHM, { extractable: false });
  if (key instanceof Uint8Array || !('modulusLength' in key.algorithm)
    || typeof key.algorithm.modulusLength !== 'number' || key.algorithm.modulusLength < MIN_MODULUS_LENGTH) {
    throw new Error(INVALID_SIGNING_KEYS);
  }
  const verifier = await importJWK(publicJwk, ALGORITHM);
  if (verifier instanceof Uint8Array) throw new Error(INVALID_SIGNING_KEYS);
  const challenge = new TextEncoder().encode('together:oidc-signing-key-check');
  const signature = await crypto.subtle.sign(key.algorithm.name, key, challenge);
  if (!await crypto.subtle.verify(key.algorithm.name, verifier, signature, challenge)) {
    throw new Error(INVALID_SIGNING_KEYS);
  }
  return { key, publicJwk };
};

export const loadOidcSigningKeys = async (value: string): Promise<OidcSigning> => {
  try {
    const parsed: unknown = JSON.parse(value);
    const { data: keys, success } = signingJwksSchema.safeParse(parsed);
    if (!success) throw new Error(INVALID_SIGNING_KEYS);
    const imported = await Promise.all(keys.map(importSigningKey));
    const active = imported[0];
    if (active === undefined) throw new Error(INVALID_SIGNING_KEYS);
    const { key, publicJwk: { kid } } = active;
    const publicKeys = imported.map(({ publicJwk }) => publicJwk);
    return {
      jwks: () => ({ keys: publicKeys.map((publicKey) => ({ ...publicKey })) }),
      signIdToken: async ({ issuer, subject, clientId, issuedAt, authTime, nonce, accessToken, profile, email }) => {
        try {
          return await new SignJWT({
            auth_time: authTime,
            nonce,
            at_hash: oidcAccessTokenHash(accessToken),
            ...(profile === undefined ? {} : { name: profile.name, picture: profile.picture }),
            ...(email === undefined ? {} : { email, email_verified: true }),
          })
            .setProtectedHeader({ alg: ALGORITHM, kid, typ: 'JWT' })
            .setIssuer(issuer)
            .setSubject(subject)
            .setAudience(clientId)
            .setIssuedAt(issuedAt)
            .setExpirationTime(issuedAt + ID_TOKEN_LIFETIME_SECONDS)
            .sign(key);
        } catch {
          throw new Error('OIDC ID token signing failed');
        }
      },
    };
  } catch {
    throw new Error(INVALID_SIGNING_KEYS);
  }
};

export const generateOidcSigningKey = async (): Promise<z.infer<typeof privateJwkSchema>> => {
  try {
    const { privateKey } = await generateKeyPair(ALGORITHM, { modulusLength: MIN_MODULUS_LENGTH, extractable: true });
    const { n, e, d, p, q, dp, dq, qi } = await exportJWK(privateKey);
    return privateJwkSchema.parse({
      kty: 'RSA', kid: randomBytes(16).toString('base64url'), alg: ALGORITHM, use: 'sig', n, e, d, p, q, dp, dq, qi,
    });
  } catch {
    throw new Error('OIDC signing key generation failed');
  }
};
