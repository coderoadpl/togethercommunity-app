import { describe, expect, it, vi } from 'vitest';

import type { OAuth2Repository, OAuth2Request } from '#core/server/oauth2-ports.js';
import type { AuthenticatedUser } from '#core/server/ports.js';

import { decideOAuth2Consent, getOAuth2Consent } from './consent.js';

const now = '2026-03-01T10:00:00.000Z';
const expiresAt = '2026-03-01T10:10:00.000Z';
const issuer = 'https://issuer.example.test/api/oauth2';
const redirectHost = 'client.example.test';
const redirectUri = `https://${redirectHost}/callback`;
const binding = { sessionId: 'session', userId: 'account' };
const authUser: AuthenticatedUser = { ...binding, email: 'account@example.test', name: 'Account', image: null, emailVerified: true };
const request: OAuth2Request = {
  id: 'request', clientId: 'client', tenantId: 'workspace', scopes: ['openid'], nonce: 'nonce', state: 'request state',
  redirectUri, codeChallenge: 'challenge', prompt: ['login'], maxAge: 0, binding, createdAt: now, expiresAt,
};

const fixture = () => {
  const repository = {
    findRequestTenant: vi.fn<OAuth2Repository['findRequestTenant']>().mockResolvedValue(request.tenantId),
    bindRequest: vi.fn<OAuth2Repository['bindRequest']>().mockResolvedValue(request),
    findActiveClient: vi.fn<OAuth2Repository['findActiveClient']>().mockResolvedValue({
      id: request.clientId, tenantId: request.tenantId, redirectHost, redirectUris: [redirectUri],
      workspaceName: 'Workspace', name: 'Client', secretHash: 'hash', secretExpiresAt: expiresAt, credentialVersion: 1,
    }),
    findEligibleUser: vi.fn<OAuth2Repository['findEligibleUser']>().mockResolvedValue(null),
    decideRequest: vi.fn<OAuth2Repository['decideRequest']>().mockResolvedValue(request),
    createRequest: vi.fn<OAuth2Repository['createRequest']>(),
    issueCodeForGrant: vi.fn<OAuth2Repository['issueCodeForGrant']>(),
    exchangeCode: () => { throw new Error('Consent must not exchange a code'); },
    findAccessToken: vi.fn<OAuth2Repository['findAccessToken']>(),
  } satisfies OAuth2Repository;
  const crypto = { generateCode: vi.fn<() => string>(), hashCode: vi.fn<() => string>(), generateSubject: vi.fn<() => string>() };
  const deps = { repository, crypto, issuer, clock: { nowIso: () => now }, allowedHosts: new Map([[request.tenantId, new Set([redirectHost])]]) };
  return { deps, repository, crypto, readAuthentication: vi.fn<() => Promise<string | null>>().mockResolvedValue(null) };
};

describe('OAuth consent denial', () => {
  it.each([[true, 'read'], [false, 'read'], [true, 'decide'], [false, 'decide']] as const)(
    'consumes a bound denial (verified: %s, operation: %s) without freshness or code issuance', async (emailVerified, operation) => {
      const { deps, repository, crypto, readAuthentication } = fixture();
      const user = { ...authUser, emailVerified };
      const outcome = await (operation === 'read' ? getOAuth2Consent(request.id, user, deps)
        : decideOAuth2Consent({ id: request.id, user, decision: 'allow', readAuthentication }, deps));
      expect(outcome).toEqual({ ok: false, error: { error: 'access_denied', redirectTo: `${redirectUri}?${new URLSearchParams({
        error: 'access_denied', error_description: 'Authorization was denied.', state: request.state, iss: issuer,
      }).toString()}` } });
      expect(repository.decideRequest).toHaveBeenCalledExactlyOnceWith(request.tenantId, request.id, binding, { kind: 'deny' });
      expect(repository.findEligibleUser).toHaveBeenCalledTimes(emailVerified ? 1 : 0);
      expect(readAuthentication).not.toHaveBeenCalled();
      expect(crypto.generateCode).not.toHaveBeenCalled();
      expect(crypto.generateSubject).not.toHaveBeenCalled();
    },
  );

  it.each(['findRequestTenant', 'bindRequest', 'findActiveClient', 'decideRequest'] as const)('does not disclose a callback when %s misses', async (lookup) => {
    const { deps, repository } = fixture();
    repository[lookup].mockResolvedValue(null);
    expect(await getOAuth2Consent(request.id, authUser, deps)).toEqual({ ok: false, error: { error: 'not_found' } });
    expect(repository.decideRequest).toHaveBeenCalledTimes(lookup === 'decideRequest' ? 1 : 0);
  });
});
