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
  it.each([[true, 'allow'], [false, 'allow'], [true, 'deny'], [false, 'deny']] as const)(
    'keeps repeat reads pending and consumes only the decision (verified: %s, choice: %s)', async (emailVerified, decision) => {
      const { deps, repository, crypto, readAuthentication } = fixture();
      const user = { ...authUser, emailVerified };
      const submit = () => decideOAuth2Consent({ id: request.id, user, decision, readAuthentication }, deps);
      repository.decideRequest.mockImplementationOnce(async () => {
        repository.findRequestTenant.mockResolvedValue(null);
        return request;
      });
      const denial = { ok: false, error: { error: 'access_denied' } };
      expect(await getOAuth2Consent(request.id, user, deps)).toEqual(denial);
      expect(await getOAuth2Consent(request.id, user, deps)).toEqual(denial);
      expect(repository.decideRequest).not.toHaveBeenCalled();
      expect(await submit()).toEqual({ ok: false, error: { error: 'access_denied', redirectTo: `${redirectUri}?${new URLSearchParams({
        error: 'access_denied', error_description: 'Authorization was denied.', state: request.state, iss: issuer,
      }).toString()}` } });
      expect(await submit()).toEqual({ ok: false, error: { error: 'not_found' } });
      expect(repository.decideRequest).toHaveBeenCalledExactlyOnceWith(request.tenantId, request.id, binding, { kind: 'deny' });
      expect(repository.findEligibleUser).toHaveBeenCalledTimes(emailVerified ? 3 : 0);
      expect(readAuthentication).not.toHaveBeenCalled();
      expect(crypto.generateCode).not.toHaveBeenCalled();
      expect(crypto.generateSubject).not.toHaveBeenCalled();
    },
  );

  it.each(['findRequestTenant', 'bindRequest', 'findActiveClient'] as const)('does not disclose a callback when %s misses', async (lookup) => {
    const { deps, repository } = fixture();
    repository[lookup].mockResolvedValue(null);
    expect(await getOAuth2Consent(request.id, authUser, deps)).toEqual({ ok: false, error: { error: 'not_found' } });
    expect(repository.decideRequest).not.toHaveBeenCalled();
  });

  it('does not disclose a callback when the bound decision cannot be finalized', async () => {
    const { deps, repository, readAuthentication } = fixture();
    repository.decideRequest.mockResolvedValue(null);
    expect(await decideOAuth2Consent({ id: request.id, user: authUser, decision: 'deny', readAuthentication }, deps))
      .toEqual({ ok: false, error: { error: 'not_found' } });
    expect(repository.decideRequest).toHaveBeenCalledExactlyOnceWith(request.tenantId, request.id, binding, { kind: 'deny' });
    expect(readAuthentication).not.toHaveBeenCalled();
  });
});
