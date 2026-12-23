import { z } from 'zod';

import { signInClientIdSchema, signInClientRedirectUriSchema, signInClientSecretSchema } from './sign-in-client.js';

export const OAUTH2_ISSUER_PATH = '/api/oauth2';
export const OAUTH2_AUTHORIZE_PATH = `${OAUTH2_ISSUER_PATH}/authorize`;

export const OAUTH2_ACCESS_TOKEN_LIFETIME_SECONDS = 600;

export const OAUTH2_SCOPES = ['openid', 'profile', 'email'] as const;
export const OAUTH2_PROMPTS = ['none', 'login', 'consent'] as const;

const oauth2ScopeSchema = z.enum(OAUTH2_SCOPES);
export const oauth2ScopesSchema = z.array(oauth2ScopeSchema).min(1).max(OAUTH2_SCOPES.length)
  .refine((scopes) => scopes.includes('openid') && new Set(scopes).size === scopes.length);
export const oauth2ScopeParamSchema = z.string().transform((scope) => [...new Set(scope.split(' '))]).pipe(oauth2ScopesSchema);

const oauth2PromptSchema = z.enum(OAUTH2_PROMPTS);
const oauth2PromptParamSchema = z.string().transform((prompt) => [...new Set(prompt.split(' '))])
  .pipe(z.array(oauth2PromptSchema).refine((prompts) => !prompts.includes('none') || prompts.length === 1));
const oauth2MaxAgeParamSchema = z.string().regex(/^[0-9]+$/u).transform(Number)
  .pipe(z.number().int().min(0).max(2_592_000));
const printableAscii = (max: number) => z.string().min(1).max(max).regex(/^[ -~]+$/u);

export const oauth2PkceValueSchema = z.string().min(43).max(128).regex(/^[A-Za-z0-9._~-]+$/u);
const oauth2S256ChallengeSchema = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u);
export const oauth2NonceSchema = printableAscii(255);
export const oauth2StateSchema = printableAscii(512);

export const oauth2UniqueParamsSchema = z.array(z.tuple([z.string(), z.string()])).transform((entries, ctx) => {
  const params = new Map<string, string>();
  for (const [name, value] of entries) {
    if (params.has(name)) {
      ctx.addIssue({ code: 'custom', message: 'Duplicate OAuth parameter' });
      return z.NEVER;
    }
    params.set(name, value);
  }
  return Object.fromEntries(params);
});

export const oauth2AuthorizeClientParamsSchema = z.object({
  client_id: signInClientIdSchema,
  redirect_uri: signInClientRedirectUriSchema,
});

export const oauth2AuthorizeParamsSchema = oauth2AuthorizeClientParamsSchema.extend({
  response_type: z.literal('code'),
  response_mode: z.literal('query').optional(),
  scope: oauth2ScopeParamSchema,
  code_challenge_method: z.literal('S256'),
  code_challenge: oauth2S256ChallengeSchema,
  nonce: oauth2NonceSchema,
  state: oauth2StateSchema,
  prompt: oauth2PromptParamSchema.optional(),
  max_age: oauth2MaxAgeParamSchema.optional(),
  request: z.never().optional(),
  request_uri: z.never().optional(),
  claims: z.never().optional(),
  registration: z.never().optional(),
});

export const oauth2TokenParamsSchema = z.object({
  grant_type: z.literal('authorization_code'),
  code: z.string().min(1),
  redirect_uri: signInClientRedirectUriSchema,
  code_verifier: oauth2PkceValueSchema,
  client_id: signInClientIdSchema.optional(),
  client_secret: signInClientSecretSchema.optional(),
}).refine(({ client_id, client_secret }) => client_secret === undefined || client_id !== undefined, {
  message: 'Body client secret requires a client ID',
});

export const oauth2ErrorSchema = z.enum([
  'invalid_request', 'invalid_client', 'invalid_grant', 'invalid_scope', 'unsupported_response_type',
  'unsupported_grant_type', 'request_not_supported', 'access_denied', 'login_required', 'consent_required', 'invalid_token', 'temporarily_unavailable',
]);

export type OAuth2Scope = z.infer<typeof oauth2ScopeSchema>;
export type OAuth2Prompt = z.infer<typeof oauth2PromptSchema>;
export type OAuth2Error = z.infer<typeof oauth2ErrorSchema>;
