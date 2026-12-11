import type { OAuth2Error, OAuth2Scope } from '#core/domain/oauth2.js';
import type { SignInClientHosts } from '#core/domain/sign-in-client.js';
import type { OAuth2Client, OAuth2Repository, OAuth2User } from '#core/server/oauth2-ports.js';
import type { Clock } from '#core/server/ports.js';
import { SESSION_AUTHENTICATION_MAX_AGE_SECONDS } from '#core/server/session-authentication.js';

export interface OAuth2Deps {
  issuer: string;
  repository: OAuth2Repository;
  allowedHosts: SignInClientHosts;
  clock: Clock;
}

export const allowsOAuth2Host = (client: { workspaceSlug: string; redirectHost: string }, deps: OAuth2Deps): boolean =>
  deps.allowedHosts.get(client.workspaceSlug)?.has(client.redirectHost) === true;

export const findOAuth2Client = async (id: string, deps: OAuth2Deps): Promise<OAuth2Client | null> => {
  const client = await deps.repository.findActiveClient(id);
  return client !== null && allowsOAuth2Host(client, deps) && Date.parse(client.secretExpiresAt) > Date.parse(deps.clock.nowIso())
    ? client : null;
};

const authorizeErrorDescriptions = {
  invalid_request: 'A required authorization parameter is missing or invalid.',
  unsupported_response_type: 'Only the code response type is supported.',
  invalid_scope: 'The requested scope is not supported.',
  request_not_supported: 'Request objects are not supported.',
  access_denied: 'Authorization was denied.',
  login_required: 'Sign in is required.',
  consent_required: 'Consent is required.',
} satisfies Partial<Record<OAuth2Error, string>>;

export type AuthorizationError = keyof typeof authorizeErrorDescriptions;

export const callbackRedirect = (
  redirectUri: string, state: string | undefined, issuer: string,
  outcome: { code: string } | { error: AuthorizationError },
): string => {
  const params = new URLSearchParams('error' in outcome
    ? { error: outcome.error, error_description: authorizeErrorDescriptions[outcome.error] }
    : outcome);
  if (state !== undefined) params.set('state', state);
  params.set('iss', issuer);
  return `${redirectUri}?${params.toString()}`;
};

export const oauth2SessionIsFresh = (
  authenticatedAt: string, now: string, maxAge: number | null, notBefore?: string,
): boolean => {
  const time = Date.parse(authenticatedAt);
  const age = Date.parse(now) - time;
  const limit = Math.min(maxAge ?? SESSION_AUTHENTICATION_MAX_AGE_SECONDS, SESSION_AUTHENTICATION_MAX_AGE_SECONDS);
  return age >= 0 && age <= limit * 1000 && (notBefore === undefined || time >= Date.parse(notBefore));
};

export const oauth2ScopeClaims = (scopes: OAuth2Scope[], user: OAuth2User) => {
  const picture = user.image === null || !/^https:\/\//iu.test(user.image) ? null : URL.parse(user.image);
  const profile = scopes.includes('profile') ? {
    name: user.name,
    ...(picture?.protocol === 'https:' && picture.username === '' && picture.password === '' && user.image !== null ? { picture: user.image } : {}),
  } : undefined;
  const email = scopes.includes('email') ? user.email : undefined;
  return { profile, email };
};
