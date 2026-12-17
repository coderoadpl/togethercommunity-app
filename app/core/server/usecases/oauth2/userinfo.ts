import { err, ok } from '#core/domain/index.js';
import type { OAuth2Crypto } from '#core/server/oauth2-ports.js';

import { allowsOAuth2Host, oauth2ScopeClaims, type OAuth2Deps } from './shared.js';

export const oauth2Userinfo = async (authorization: string | undefined, deps: OAuth2Deps & {
  crypto: Pick<OAuth2Crypto, 'hashAccessToken'>;
}) => {
  const [, token] = /^Bearer (tc_at_[A-Za-z0-9_-]{43})$/iu.exec(authorization ?? '') ?? [];
  if (token === undefined || !token.startsWith('tc_at_')) return err('invalid_token' as const);
  const access = await deps.repository.findAccessToken(deps.crypto.hashAccessToken(token));
  if (access === null || !allowsOAuth2Host(access, deps)) return err('invalid_token' as const);
  const user = await deps.repository.findEligibleUser(access.tenantId, access.userId);
  if (user === null) return err('invalid_token' as const);
  const { profile, email } = oauth2ScopeClaims(access.scopes, user);
  return ok({ sub: access.subject, ...profile, ...(email === undefined ? {} : { email, email_verified: true as const }) });
};
