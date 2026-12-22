import { z } from 'zod';

import { OAUTH2_ACCESS_TOKEN_LIFETIME_SECONDS, OAUTH2_AUTHORIZE_PATH, OAUTH2_ISSUER_PATH, oauth2ErrorSchema, oauth2ScopeParamSchema, oauth2ScopesSchema } from '#core/domain/oauth2.js';
import { signInClientHostSchema, signInClientNameSchema } from '#core/domain/sign-in-client.js';

export { OAUTH2_ISSUER_PATH } from '#core/domain/oauth2.js';

export const OAUTH2_ROUTES = {
  discovery: { method: 'GET', path: `${OAUTH2_ISSUER_PATH}/.well-known/openid-configuration` },
  jwks: { method: 'GET', path: `${OAUTH2_ISSUER_PATH}/.well-known/jwks.json` },
  authorize: { method: 'GET', path: OAUTH2_AUTHORIZE_PATH },
  consentRequest: { method: 'GET', path: `${OAUTH2_ISSUER_PATH}/consent-requests/:id` },
  consentDecision: { method: 'POST', path: `${OAUTH2_ISSUER_PATH}/consent-requests/:id/decision` },
  token: { method: 'POST', path: `${OAUTH2_ISSUER_PATH}/token` },
  userinfo: { method: 'GET', path: `${OAUTH2_ISSUER_PATH}/userinfo` },
  userinfoPost: { method: 'POST', path: `${OAUTH2_ISSUER_PATH}/userinfo` },
} as const;

export const oauth2ConsentRequestIdSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
export const OAUTH2_CONSENT_PATH = '/oauth/consent';
export const OAUTH2_ERROR_PATH = '/oauth/error';

export const oauth2ConsentRequestOutputSchema = z.object({
  clientName: signInClientNameSchema,
  redirectHost: signInClientHostSchema,
  workspaceName: z.string().min(1),
  email: z.string().email(),
  scopes: oauth2ScopesSchema,
  restartTo: z.string().startsWith(`${OAUTH2_ROUTES.authorize.path}?`),
}).strict();

export type OAuth2ConsentRequest = z.output<typeof oauth2ConsentRequestOutputSchema>;
export type OAuth2ConsentDecision = z.input<typeof oauth2ConsentDecisionInputSchema>['decision'];

export const oauth2ConsentDecisionInputSchema = z.object({ decision: z.enum(['allow', 'deny']) }).strict();
export const oauth2ConsentDecisionOutputSchema = z.object({
  redirectTo: z.string().refine((value) => {
    const url = URL.parse(value);
    return url?.protocol === 'https:' && url.username === '' && url.password === '' && url.hash === '';
  }),
}).strict();

export const oauth2TokenOutputSchema = z.object({
  access_token: z.string().regex(/^tc_at_[A-Za-z0-9_-]{43}$/u),
  token_type: z.literal('Bearer'),
  expires_in: z.literal(OAUTH2_ACCESS_TOKEN_LIFETIME_SECONDS),
  id_token: z.string().min(1),
  scope: z.string().refine((scope) => oauth2ScopeParamSchema.safeParse(scope).success),
}).strict();

export const oauth2UserinfoOutputSchema = z.object({
  sub: z.string().regex(/^u_[A-Za-z0-9_-]{22}$/u),
  name: z.string().optional(),
  picture: z.string().refine((picture) => URL.parse(picture)?.protocol === 'https:').optional(),
  email: z.string().email().optional(),
  email_verified: z.literal(true).optional(),
}).strict().refine((claims) => (claims.email === undefined) === (claims.email_verified === undefined));

export const oauth2ErrorOutputSchema = z.object({
  error: oauth2ErrorSchema,
  error_description: z.string().optional(),
}).strict();

export const oauth2ConsentDeniedOutputSchema = oauth2ErrorOutputSchema.extend({
  error: z.literal('access_denied'),
  redirectTo: oauth2ConsentDecisionOutputSchema.shape.redirectTo.optional(),
});
