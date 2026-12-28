import { expect, it } from 'vitest';

import {
  OAUTH2_ROUTES,
  oauth2ConsentDecisionInputSchema,
  oauth2ConsentDecisionOutputSchema,
  oauth2ConsentRequestIdSchema,
  oauth2ConsentRequestOutputSchema,
  oauth2ErrorOutputSchema,
  oauth2TokenOutputSchema,
  oauth2UserinfoOutputSchema,
} from './oauth2.js';
import {
  platformSignInClientApproveOutputSchema,
  platformSignInClientAttestHostBodySchema,
  platformSignInClientAttestHostOutputSchema,
  platformSignInClientDecisionBodySchema,
  platformSignInClientRejectOutputSchema,
  platformSignInClientsPendingOutputSchema,
  signInClientActivationBodySchema,
  signInClientActivationCheckOutputSchema,
  signInClientActivationRequestOutputSchema,
} from './sign-in-client-activation.js';
import { PLATFORM_SIGN_IN_CLIENT_ROUTES, SIGN_IN_CLIENT_ACTIVATION_ROUTES } from './sign-in-clients.js';
import { tenantListOutputSchema } from './routes.js';

const at = '2026-12-11T08:00:00.000Z';
const id = `sc_${'a'.repeat(22)}`;
const redirectHost = 'client.example.org';
const redirectUris = [`https://${redirectHost}/callback`];
const name = 'Example client';
const pending = {
  id, redirectHost, redirectUris, name, credentialVersion: 1, state: 'pending_activation',
  createdAt: at, updatedAt: at, secretExpiresAt: at, secretRotatedAt: null, retiredAt: null, activatedAt: null,
};

it('preserves a public issuer origin in workspace listings without accepting a path or credentials', () => {
  const listing = { tenants: [], canCreateTenant: false, oidcProviderEnabled: true, oidcIssuerOrigin: 'https://issuer.example.test' };
  expect(tenantListOutputSchema.parse(listing).oidcIssuerOrigin).toBe(listing.oidcIssuerOrigin);
  for (const oidcIssuerOrigin of ['invalid', 'https://issuer.example.test/api/oauth2', 'https://account:password@issuer.example.test', 'ftp://issuer.example.test']) {
    expect(tenantListOutputSchema.safeParse({ ...listing, oidcIssuerOrigin }).success).toBe(false);
  }
});

it('validates workspace listings without the newer URL.parse API', () => {
  const descriptor = Object.getOwnPropertyDescriptor(URL, 'parse');
  try {
    Reflect.deleteProperty(URL, 'parse');
    expect('parse' in URL).toBe(false);
    const listing = { tenants: [], canCreateTenant: false, oidcProviderEnabled: true, oidcIssuerOrigin: 'https://issuer.example.test' };
    expect(tenantListOutputSchema.parse(listing).oidcIssuerOrigin).toBe(listing.oidcIssuerOrigin);
    expect(tenantListOutputSchema.safeParse({ ...listing, oidcIssuerOrigin: 'https://issuer.example.test/api/oauth2' }).success).toBe(false);
    expect(tenantListOutputSchema.safeParse({ ...listing, oidcIssuerOrigin: 'invalid' }).success).toBe(false);
  } finally {
    if (descriptor !== undefined) Object.defineProperty(URL, 'parse', descriptor);
  }
});

it('validates sign-in clients and consent responses without newer URL functions', () => {
  const descriptors = ['canParse', 'parse'].map((key) => [key, Object.getOwnPropertyDescriptor(URL, key)] as const);
  try {
    for (const [key] of descriptors) Object.defineProperty(URL, key, { configurable: true, value: undefined });
    expect(URL.canParse).toBeUndefined();
    expect(URL.parse).toBeUndefined();
    const client = { id, workspaceSlug: 'acme', redirectHost, redirectUris, name, hostProofMethod: 'dns_txt' };
    expect(platformSignInClientsPendingOutputSchema.parse({ clients: [client] }).clients).toEqual([client]);
    expect(platformSignInClientsPendingOutputSchema.safeParse({ clients: [{ ...client, redirectHost: 'other.example.org' }] }).success).toBe(false);
    expect(oauth2ConsentDecisionOutputSchema.parse({ redirectTo: redirectUris[0] }).redirectTo).toBe(redirectUris[0]);
    for (const redirectTo of ['invalid', 'http://client.example.org/callback', 'https://user:password@client.example.org/callback', 'https://client.example.org/callback#fragment']) {
      expect(oauth2ConsentDecisionOutputSchema.safeParse({ redirectTo }).success).toBe(false);
    }
    const claims = { sub: `u_${'a'.repeat(22)}`, picture: 'https://example.org/avatar.png' };
    expect(oauth2UserinfoOutputSchema.parse(claims)).toEqual(claims);
    expect(oauth2UserinfoOutputSchema.safeParse({ ...claims, picture: 'invalid' }).success).toBe(false);
    expect(oauth2UserinfoOutputSchema.safeParse({ ...claims, picture: 'http://example.org/avatar.png' }).success).toBe(false);
  } finally {
    for (const [key, descriptor] of descriptors) {
      if (descriptor !== undefined) Object.defineProperty(URL, key, descriptor);
      else Reflect.deleteProperty(URL, key);
    }
  }
});

it('pins the discovery, authorization, consent, token and userinfo paths and verbs', () => {
  expect(Object.values(OAUTH2_ROUTES).map(({ method, path }) => `${method} ${path}`)).toEqual([
    'GET /api/oauth2/.well-known/openid-configuration', 'GET /api/oauth2/.well-known/jwks.json',
    'GET /api/oauth2/authorize', 'GET /api/oauth2/consent-requests/:id', 'POST /api/oauth2/consent-requests/:id/decision',
    'POST /api/oauth2/token', 'GET /api/oauth2/userinfo', 'POST /api/oauth2/userinfo',
  ]);
});

it('declares strict consent requests, decisions and responses', () => {
  expect(oauth2ConsentRequestIdSchema.parse('a'.repeat(43))).toHaveLength(43);
  expect(oauth2ConsentRequestIdSchema.safeParse(id).success).toBe(false);
  const ui = { clientName: name, redirectHost, workspaceName: 'Example workspace', email: 'account@example.org', scopes: ['openid', 'email'], restartTo: '/api/oauth2/authorize?client_id=client&state=state' };
  expect(oauth2ConsentRequestOutputSchema.parse(ui)).toEqual(ui);
  expect(oauth2ConsentRequestOutputSchema.safeParse({ ...ui, code: 'private' }).success).toBe(false);
  expect(oauth2ConsentRequestOutputSchema.safeParse({ ...ui, restartTo: 'https://example.org/api/oauth2/authorize?state=state' }).success).toBe(false);
  expect(oauth2ConsentDecisionInputSchema.parse({ decision: 'deny' })).toEqual({ decision: 'deny' });
  expect(oauth2ConsentDecisionInputSchema.safeParse({ decision: 'allow', redirectTo: redirectUris[0] }).success).toBe(false);
  const redirect = { redirectTo: `${redirectUris[0]}?error=access_denied&state=state&iss=https%3A%2F%2Fexample.org%2Fapi%2Foauth2` };
  expect(oauth2ConsentDecisionOutputSchema.parse(redirect)).toEqual(redirect);
  expect(oauth2ConsentDecisionOutputSchema.safeParse({ redirectTo: 'http://client.example.org/callback' }).success).toBe(false);
});

it('defines an opaque token response and limits the userinfo and error payloads', () => {
  const token = { access_token: `tc_at_${'a'.repeat(43)}`, token_type: 'Bearer', expires_in: 600, id_token: 'signed', scope: 'openid email' };
  expect(oauth2TokenOutputSchema.parse(token)).toEqual(token);
  expect(oauth2TokenOutputSchema.safeParse({ ...token, refresh_token: 'private' }).success).toBe(false);
  const userinfo = { sub: `u_${'a'.repeat(22)}`, email: 'account@example.org', email_verified: true };
  expect(oauth2UserinfoOutputSchema.parse(userinfo)).toEqual(userinfo);
  for (const patch of [{ email_verified: false }, { email_verified: undefined }, { role: 'owner' }, { picture: 'http://example.org/a.png' }]) {
    expect(oauth2UserinfoOutputSchema.safeParse({ ...userinfo, ...patch }).success).toBe(false);
  }
  expect(oauth2ErrorOutputSchema.parse({ error: 'invalid_grant' })).toEqual({ error: 'invalid_grant' });
  expect(oauth2ErrorOutputSchema.safeParse({ error: 'invalid_grant', token: 'private' }).success).toBe(false);
});

it('declares owner activation and operator review endpoints without publishing private fields', () => {
  expect(Object.values(SIGN_IN_CLIENT_ACTIVATION_ROUTES).map(({ method, path }) => `${method} ${path}`)).toEqual([
    'POST /api/sign-in-clients/:id/activation-request', 'POST /api/sign-in-clients/:id/activation-check',
  ]);
  expect(Object.values(PLATFORM_SIGN_IN_CLIENT_ROUTES).map(({ method, path }) => `${method} ${path}`)).toEqual([
    'GET /api/platform/sign-in-clients/pending', 'POST /api/platform/sign-in-clients/:id/attest-host',
    'POST /api/platform/sign-in-clients/:id/approve', 'POST /api/platform/sign-in-clients/:id/reject',
  ]);
  for (const schema of [signInClientActivationBodySchema, platformSignInClientDecisionBodySchema]) {
    expect(schema.parse({})).toEqual({});
    expect(schema.safeParse({ state: 'active' }).success).toBe(false);
  }
  const challenge = { txtName: `_together-sign-in.${redirectHost}`, txtValue: `tc-host-proof=${'a'.repeat(43)}`, expiresAt: at };
  expect(signInClientActivationRequestOutputSchema.parse(challenge)).toEqual(challenge);
  expect(signInClientActivationRequestOutputSchema.safeParse({ ...challenge, challengeHash: 'private' }).success).toBe(false);
  const verified = { ...pending, hostVerifiedAt: at, hostProofMethod: 'dns_txt' };
  const attested = { ...verified, hostProofMethod: 'operator_attested' };
  expect(signInClientActivationCheckOutputSchema.parse({ client: verified })).toEqual({ client: verified });
  expect(signInClientActivationCheckOutputSchema.safeParse({ client: attested }).success).toBe(false);
  expect(platformSignInClientAttestHostOutputSchema.parse({ client: attested })).toEqual({ client: attested });
  expect(platformSignInClientApproveOutputSchema.safeParse({ client: verified }).success).toBe(false);
  expect(platformSignInClientApproveOutputSchema.safeParse({ client: { ...verified, state: 'active', activatedAt: at } }).success).toBe(true);
  expect(platformSignInClientRejectOutputSchema.safeParse({ client: verified }).success).toBe(false);
  expect(platformSignInClientRejectOutputSchema.safeParse({ client: { ...pending, hostVerifiedAt: null } }).success).toBe(true);
});

it('limits the pending approval queue and validates attestation input', () => {
  const entry = { id, workspaceSlug: 'example', redirectHost, name, redirectUris, hostProofMethod: 'dns_txt' };
  expect(platformSignInClientsPendingOutputSchema.parse({ clients: [entry] })).toEqual({ clients: [entry] });
  for (const patch of [{ hostProofMethod: undefined }, { redirectHost: 'other.example.org' }, { secretHash: 'private' }]) {
    expect(platformSignInClientsPendingOutputSchema.safeParse({ clients: [{ ...entry, ...patch }] }).success).toBe(false);
  }
  expect(platformSignInClientAttestHostBodySchema.parse({ reason: 'a'.repeat(10) }).reason).toHaveLength(10);
  expect(platformSignInClientAttestHostBodySchema.parse({ reason: 'a'.repeat(500) }).reason).toHaveLength(500);
  expect(platformSignInClientAttestHostBodySchema.safeParse({ reason: 'a'.repeat(9) }).success).toBe(false);
  expect(platformSignInClientAttestHostBodySchema.safeParse({ reason: 'a'.repeat(501) }).success).toBe(false);
  expect(platformSignInClientAttestHostBodySchema.safeParse({ reason: `${' '.repeat(491)}${'a'.repeat(10)}` }).success).toBe(false);
});
