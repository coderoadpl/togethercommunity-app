import { err, ok } from '#core/domain/index.js';
import { oauth2UniqueParamsSchema } from '#core/domain/oauth2.js';
import { signInClientIdSchema } from '#core/domain/sign-in-client.js';
import type { OAuth2TokenInput } from '#core/server/usecases/oauth2/token.js';

const formDecode = (value: string): string => decodeURIComponent(value.replaceAll('+', ' '));

const basicCredentials = (authorization: string): { id: string; secret: string } | null => {
  const [, encoded] = /^Basic +([A-Za-z0-9+/]+={0,2})$/iu.exec(authorization) ?? [];
  if (encoded === undefined || encoded.length > 1024) return null;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) return null;
  const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const separator = value.indexOf(':');
  if (separator <= 0) return null;
  return { id: formDecode(value.slice(0, separator)), secret: formDecode(value.slice(separator + 1)) };
};

export const oauth2TokenForm = (form: URLSearchParams, authorization: string | undefined) => {
  const parsed = oauth2UniqueParamsSchema.safeParse([...form]);
  if (!parsed.success) return err('invalid_request' as const);
  const { grant_type: grant, code, redirect_uri: redirectUri, code_verifier: verifier, client_id: id, client_secret: secret } = parsed.data;
  if (grant === undefined) return err('invalid_request' as const);
  if (grant !== 'authorization_code') return err('unsupported_grant_type' as const);
  if (authorization !== undefined && secret !== undefined) return err('invalid_request' as const);
  const credentials = authorization !== undefined ? (() => {
    try { return basicCredentials(authorization); } catch { return null; }
  })() : { id, secret };
  if (authorization !== undefined && credentials !== null && id !== undefined && id !== credentials.id) {
    return err('invalid_request' as const);
  }
  if (credentials === null || !signInClientIdSchema.safeParse(credentials.id).success || credentials.id === undefined || credentials.secret === undefined) {
    return err('invalid_client' as const);
  }
  if (code === undefined || code === '' || redirectUri === undefined || redirectUri === '' || verifier === undefined) return err('invalid_request' as const);
  const input: OAuth2TokenInput = { clientId: credentials.id, secret: credentials.secret, code, redirectUri, verifier };
  return ok(input);
};
