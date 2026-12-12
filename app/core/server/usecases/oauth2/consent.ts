import { OAUTH2_AUTHORIZE_PATH } from '#core/domain/oauth2.js';
import { err, ok } from '#core/domain/index.js';
import type { OAuth2Crypto, OAuth2Request, OAuth2SessionBinding } from '#core/server/oauth2-ports.js';
import type { AuthenticatedUser } from '#core/server/ports.js';

import { callbackRedirect, findOAuth2Client, oauth2SessionIsFresh, type OAuth2Deps } from './shared.js';

const readConsent = async (id: string, user: AuthenticatedUser, deps: OAuth2Deps) => {
  const binding: OAuth2SessionBinding = { sessionId: user.sessionId, userId: user.userId };
  const tenantId = await deps.repository.findRequestTenant(id);
  if (tenantId === null) return err({ error: 'not_found' } as const);
  const request = await deps.repository.bindRequest(tenantId, id, binding);
  if (request === null) return err({ error: 'not_found' } as const);
  const client = await findOAuth2Client(request.clientId, deps);
  if (client === null || client.tenantId !== tenantId) return err({ error: 'not_found' } as const);
  const account = user.emailVerified ? await deps.repository.findEligibleUser(tenantId, user.userId) : null;
  return ok({ request, client, account, binding });
};

const restartAuthorization = (request: OAuth2Request) => {
  const query = new URLSearchParams({
    client_id: request.clientId, redirect_uri: request.redirectUri, response_type: 'code',
    scope: request.scopes.join(' '), nonce: request.nonce, state: request.state,
    code_challenge_method: 'S256', code_challenge: request.codeChallenge,
    prompt: request.prompt.includes('login') ? 'login consent' : 'consent',
  });
  if (request.maxAge !== null) query.set('max_age', String(request.maxAge));
  return `${OAUTH2_AUTHORIZE_PATH}?${query.toString()}`;
};

export const getOAuth2Consent = async (id: string, user: AuthenticatedUser, deps: OAuth2Deps) => {
  const consent = await readConsent(id, user, deps);
  if (!consent.ok) return consent;
  const { client, request, account } = consent.value;
  if (account === null) return err({ error: 'access_denied' } as const);
  return ok({ clientName: client.name, redirectHost: client.redirectHost, workspaceName: client.workspaceName, email: account.email, scopes: request.scopes, restartTo: restartAuthorization(request) });
};

export const decideOAuth2Consent = async (input: {
  id: string; user: AuthenticatedUser; decision: 'allow' | 'deny'; readAuthentication: () => Promise<string | null>;
}, deps: OAuth2Deps & { crypto: Pick<OAuth2Crypto, 'generateCode' | 'hashCode' | 'generateSubject'> }) => {
  const consent = await readConsent(input.id, input.user, deps);
  if (!consent.ok) return consent;
  const { request, account, binding } = consent.value;
  if (account === null) {
    const denied = await deps.repository.decideRequest(request.tenantId, input.id, binding, { kind: 'deny' });
    if (denied === null) return err({ error: 'not_found' } as const);
    const redirectTo = callbackRedirect(denied.redirectUri, denied.state, deps.issuer, { error: 'access_denied' });
    return err({ error: 'access_denied', redirectTo } as const);
  }
  const authTime = await input.readAuthentication();
  const renewed = request.prompt.includes('login') || request.maxAge === 0;
  const maxAge = request.maxAge === 0 ? null : request.maxAge;
  if (authTime === null || !oauth2SessionIsFresh(authTime, deps.clock.nowIso(), maxAge, renewed ? request.createdAt : undefined)) {
    return err({ error: 'reauthentication_required' } as const);
  }
  const code = input.decision === 'allow' ? deps.crypto.generateCode() : null;
  const decided = await deps.repository.decideRequest(request.tenantId, input.id, binding, code === null ? { kind: 'deny' } : {
    kind: 'allow', code: { codeHash: deps.crypto.hashCode(code), authTime }, newSubject: deps.crypto.generateSubject(),
  });
  if (decided === null) return err({ error: 'not_found' } as const);
  return ok({ redirectTo: callbackRedirect(decided.redirectUri, decided.state, deps.issuer, code === null ? { error: 'access_denied' } : { code }) });
};
