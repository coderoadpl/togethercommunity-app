import {
  oauth2AuthorizeClientParamsSchema, oauth2AuthorizeParamsSchema, oauth2ScopeParamSchema, oauth2StateSchema,
  oauth2UniqueParamsSchema,
} from '#core/domain/oauth2.js';
import type { OAuth2Crypto } from '#core/server/oauth2-ports.js';
import type { AuthenticatedUser } from '#core/server/ports.js';

import { callbackRedirect, findOAuth2Client, oauth2SessionIsFresh, type AuthorizationError, type OAuth2Deps } from './shared.js';

interface AuthorizeSession {
  user: AuthenticatedUser;
  authenticatedAt: string | null;
}

type AuthorizeDeps = OAuth2Deps & {
  crypto: Pick<OAuth2Crypto, 'generateRequestId' | 'generateCode' | 'hashCode'>;
};

const localError = (error: 'invalid_client' | 'invalid_request'): string => `/oauth/error?code=${error}`;

export const authorizeOAuth2 = async (
  params: URLSearchParams, deps: AuthorizeDeps, readSession: () => Promise<AuthorizeSession | null>,
): Promise<string> => {
  if (params.getAll('client_id').length !== 1 || params.getAll('redirect_uri').length !== 1) return localError('invalid_request');
  const { data: target, success } = oauth2AuthorizeClientParamsSchema.safeParse({
    client_id: params.get('client_id'), redirect_uri: params.get('redirect_uri'),
  });
  if (!success) return localError('invalid_request');
  const client = await findOAuth2Client(target.client_id, deps);
  if (client === null) return localError('invalid_client');
  if (!client.redirectUris.includes(target.redirect_uri)) return localError('invalid_request');

  const unique = oauth2UniqueParamsSchema.safeParse([...params]);
  const rawState = oauth2StateSchema.safeParse(params.get('state'));
  const state = params.getAll('state').length === 1 && rawState.success ? rawState.data : undefined;
  const refuse = (error: AuthorizationError) => callbackRedirect(target.redirect_uri, state, deps.issuer, { error });
  if (!unique.success) return refuse('invalid_request');
  const raw = unique.data;
  if ('request' in raw || 'request_uri' in raw) return refuse('request_not_supported');
  if (raw.response_type !== 'code') return refuse('unsupported_response_type');
  if (!oauth2ScopeParamSchema.safeParse(raw.scope).success) return refuse('invalid_scope');
  const parsed = oauth2AuthorizeParamsSchema.safeParse(raw);
  if (!parsed.success) return refuse('invalid_request');
  const { scope: scopes, nonce, state: confirmedState, code_challenge: codeChallenge, prompt = [], max_age: maxAge = null } = parsed.data;

  const session = await readSession();
  const authTime = session?.authenticatedAt ?? null;
  const now = deps.clock.nowIso();
  const requiresLogin = session === null || prompt.includes('login') || maxAge === 0 || (maxAge !== null
    && (authTime === null || Date.parse(now) - Date.parse(authTime) > maxAge * 1000));
  const silent = prompt.includes('none');
  const freshAuthentication = authTime !== null && oauth2SessionIsFresh(authTime, now, maxAge);
  if (silent && requiresLogin) return refuse('login_required');
  const authorization = { redirectUri: target.redirect_uri, scopes, nonce, codeChallenge };
  const signedIn = requiresLogin ? null : session;
  const binding = signedIn === null ? null : { sessionId: signedIn.user.sessionId, userId: signedIn.user.userId };
  if (signedIn !== null) {
    const { user } = signedIn;
    if (!user.emailVerified || await deps.repository.findEligibleUser(client.tenantId, user.userId) === null) {
      return refuse('access_denied');
    }
    if (silent && !freshAuthentication) return refuse('login_required');
    if (authTime !== null && freshAuthentication && !prompt.includes('consent')) {
      const code = deps.crypto.generateCode();
      if (await deps.repository.issueCodeForGrant(client.tenantId, client.id, {
        ...authorization, sessionId: user.sessionId, userId: user.userId, authTime, codeHash: deps.crypto.hashCode(code),
      })) return callbackRedirect(target.redirect_uri, confirmedState, deps.issuer, { code });
    }
    if (silent) return refuse('consent_required');
  }

  const id = deps.crypto.generateRequestId();
  const request = await deps.repository.createRequest(client.tenantId, {
    ...authorization, id, clientId: client.id, state: confirmedState, prompt, maxAge, binding,
  });
  if (request === null) return localError('invalid_client');
  const consent = `/oauth/consent?${new URLSearchParams({ request: request.id }).toString()}`;
  return requiresLogin ? `/login?${new URLSearchParams({ returnTo: consent }).toString()}` : consent;
};
