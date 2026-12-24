import { createRemoteJWKSet, jwtVerify } from 'jose';

export const verifyRelyingPartyIdToken = (
  token: string,
  jwksUri: string,
  expected: { issuer: string; audience: string },
) => jwtVerify(token, createRemoteJWKSet(new URL(jwksUri)), {
  ...expected,
  algorithms: ['RS256'],
  requiredClaims: ['sub', 'iat', 'exp', 'nonce'],
});
