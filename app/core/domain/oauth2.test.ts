import { describe, expect, it } from 'vitest';

import {
  oauth2AuthorizeClientParamsSchema,
  oauth2AuthorizeParamsSchema,
  oauth2ErrorSchema,
  oauth2NonceSchema,
  oauth2PkceValueSchema,
  oauth2StateSchema,
  oauth2TokenParamsSchema,
  oauth2UniqueParamsSchema,
} from './oauth2.js';

const clientId = `sc_${'a'.repeat(22)}`;
const clientSecret = `tc_sc_${'b'.repeat(43)}`;
const redirectUri = 'https://client.example.org/Callback/a%2Fb';
const pkce = 'a'.repeat(43);
const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pkce))).toString('base64url');
const authorize = {
  client_id: clientId,
  redirect_uri: redirectUri,
  response_type: 'code',
  scope: 'openid profile email openid',
  code_challenge_method: 'S256',
  code_challenge: challenge,
  nonce: 'raw nonce',
  state: ' state + % ',
};

const token = { grant_type: 'authorization_code', code: 'opaque', redirect_uri: redirectUri, code_verifier: pkce };

describe('authorization parameters', () => {
  it('deduplicates scopes and keeps the redirect, state and nonce byte-exact', () => {
    expect(oauth2AuthorizeParamsSchema.parse({ ...authorize, unknown: 'ignored', prompt: 'login consent', max_age: '0' }))
      .toEqual({ ...authorize, scope: ['openid', 'profile', 'email'], prompt: ['login', 'consent'], max_age: 0 });
    expect(oauth2AuthorizeParamsSchema.parse({ ...authorize, response_mode: 'query', prompt: 'none', max_age: '2592000' }))
      .toMatchObject({ response_mode: 'query', prompt: ['none'], max_age: 2_592_000 });
  });

  it('validates the client and redirect separately from the other parameters', () => {
    expect(oauth2AuthorizeClientParamsSchema.parse({ ...authorize, scope: 'offline_access' }))
      .toEqual({ client_id: clientId, redirect_uri: redirectUri });
    for (const patch of [{ client_id: 'invalid' }, { redirect_uri: `${redirectUri}?extra=1` }]) {
      expect(oauth2AuthorizeClientParamsSchema.safeParse({ ...authorize, ...patch }).success).toBe(false);
    }
  });

  it.each([
    { response_type: 'token' }, { response_type: 'code id_token' }, { response_mode: 'fragment' },
    { scope: 'profile email' }, { scope: 'openid offline_access' }, { scope: 'openid\tprofile' },
    { code_challenge_method: 'plain' }, { code_challenge_method: undefined }, { code_challenge: 'short' },
    { code_challenge: pkce }, { code_challenge: 'a'.repeat(44) }, { code_challenge: `${'a'.repeat(42)}.` }, { code_challenge: `${'a'.repeat(42)}~` },
    { nonce: undefined }, { state: undefined }, { prompt: 'none login' }, { prompt: 'select_account' },
    { max_age: '2592001' }, { max_age: '1.0' }, { max_age: '1e2' }, { max_age: '-1' }, { max_age: '' },
    { request: '' }, { request_uri: '' }, { claims: '' }, { registration: '' },
  ])('rejects invalid or unsupported input %j', (patch) => {
    expect(oauth2AuthorizeParamsSchema.safeParse({ ...authorize, ...patch }).success).toBe(false);
  });
});

it('rejects duplicate parameters before collapsing them to an object', () => {
  const parse = (query: string) => oauth2UniqueParamsSchema.safeParse([...new URLSearchParams(query)]);
  expect(parse('scope=openid&scope=openid').success).toBe(false);
  expect(parse('unknown=a&%75nknown=b').success).toBe(false);
  expect(parse('scope=openid+profile&state=%2B')).toMatchObject({ success: true, data: { scope: 'openid profile', state: '+' } });
  expect(parse('__proto__=value')).toMatchObject({ success: true, data: { ['__proto__']: 'value' } });
});

it('enforces the PKCE alphabet and inclusive bounds', () => {
  expect(oauth2PkceValueSchema.safeParse(`${'A'.repeat(124)}-._~`).success).toBe(true);
  for (const value of ['a'.repeat(42), 'a'.repeat(129), `${pkce}=`, `${pkce}\n`, `${pkce}+`]) {
    expect(oauth2PkceValueSchema.safeParse(value).success).toBe(false);
  }
});

it('accepts only nonempty printable ASCII nonce and state within their limits', () => {
  for (const [schema, size] of [[oauth2NonceSchema, 255], [oauth2StateSchema, 512]] as const) {
    expect(schema.parse('a'.repeat(size))).toHaveLength(size);
    for (const value of ['', 'a'.repeat(size + 1), 'a\n', 'é', String.fromCharCode(127)]) {
      expect(schema.safeParse(value).success).toBe(false);
    }
  }
});

it('validates authorization-code forms and ignores unknown token parameters', () => {
  expect(oauth2TokenParamsSchema.parse({ ...token, unknown: 'ignored' })).toEqual(token);
  expect(oauth2TokenParamsSchema.parse({ ...token, client_id: clientId })).toMatchObject({ client_id: clientId });
  expect(oauth2TokenParamsSchema.parse({ ...token, client_id: clientId, client_secret: clientSecret }))
    .toMatchObject({ client_id: clientId, client_secret: clientSecret });
  for (const patch of [
    { grant_type: 'refresh_token' }, { grant_type: 'client_credentials' }, { code_verifier: 'short' },
    { code: '' }, { redirect_uri: '' }, { client_secret: 'malformed' }, { client_secret: clientSecret },
  ]) {
    expect(oauth2TokenParamsSchema.safeParse({ ...token, ...patch }).success).toBe(false);
  }
});

it('limits protocol errors to a fixed vocabulary', () => {
  expect(oauth2ErrorSchema.parse('invalid_scope')).toBe('invalid_scope');
  expect(oauth2ErrorSchema.parse('invalid_grant')).toBe('invalid_grant');
  expect(oauth2ErrorSchema.safeParse('untrusted_error').success).toBe(false);
});
