import { OAUTH2_ACCESS_TOKEN_LIFETIME_SECONDS } from '#core/domain/oauth2.js';
import { err } from '#core/domain/index.js';
import { signInClientSecretSchema } from '#core/domain/sign-in-client.js';
import type { OAuth2Crypto, OAuth2Signing } from '#core/server/oauth2-ports.js';

import { findOAuth2Client, oauth2ScopeClaims, type OAuth2Deps } from './shared.js';

export interface OAuth2TokenInput {
  clientId: string;
  secret: string;
  code: string;
  redirectUri: string;
  verifier: string;
}

export const exchangeOAuth2Token = async (input: OAuth2TokenInput, deps: OAuth2Deps & {
  crypto: Pick<OAuth2Crypto, 'verifyClientSecret' | 'hashCode' | 'verifyPkceS256' | 'generateAccessToken' | 'hashAccessToken'>;
  signing: OAuth2Signing;
}) => {
  const client = await findOAuth2Client(input.clientId, deps);
  if (client === null || !signInClientSecretSchema.safeParse(input.secret).success
    || !deps.crypto.verifyClientSecret(input.secret, client.secretHash)) return err('invalid_client' as const);

  const accessToken = deps.crypto.generateAccessToken();
  return deps.repository.exchangeCode(client.tenantId, client.id, {
    credentialVersion: client.credentialVersion,
    codeHash: deps.crypto.hashCode(input.code),
    redirectUri: input.redirectUri,
    verifyPkce: (challenge) => deps.crypto.verifyPkceS256(input.verifier, challenge),
    tokenHash: deps.crypto.hashAccessToken(accessToken),
    issue: async (code, subject, user) => {
      const { profile, email } = oauth2ScopeClaims(code.scopes, user);
      const idToken = await deps.signing.signIdToken({
        issuer: deps.issuer, subject, clientId: client.id, accessToken, nonce: code.nonce,
        issuedAt: Math.floor(Date.parse(deps.clock.nowIso()) / 1000), authTime: Math.floor(Date.parse(code.authTime) / 1000),
        ...(profile === undefined ? {} : { profile }), ...(email === undefined ? {} : { email }),
      });
      return { access_token: accessToken, token_type: 'Bearer' as const, expires_in: OAUTH2_ACCESS_TOKEN_LIFETIME_SECONDS, id_token: idToken, scope: code.scopes.join(' ') };
    },
  });
};
