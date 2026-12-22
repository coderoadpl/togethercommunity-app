import { z } from 'zod';

import {
  listSignInClientsInputSchema, SIGN_IN_CLIENT_HOST_CHALLENGE_PREFIX, signInClientHostSchema, signInClientPublicSchema,
} from '#core/domain/index.js';

export {
  createSignInClientInputSchema,
  rotateSignInClientSecretInputSchema,
  signInClientCredentialSchema,
  signInClientIdSchema,
  signInClientPageSchema,
  type CreateSignInClientInput,
  type ListSignInClientsInput,
  type RotateSignInClientSecretInput,
} from '#core/domain/index.js';

export const SIGN_IN_CLIENT_ROUTES = {
  signInClients: { method: 'GET', path: '/api/sign-in-clients' },
  signInClientCreate: { method: 'POST', path: '/api/sign-in-clients' },
  signInClientRotateSecret: { method: 'POST', path: '/api/sign-in-clients/:id/rotate-secret' },
  signInClientDisable: { method: 'POST', path: '/api/sign-in-clients/:id/disable' },
} as const;

export const signInClientListQuerySchema = listSignInClientsInputSchema.extend({
  limit: z.string().regex(/^[1-9][0-9]{0,2}$/u).transform(Number).optional()
    .pipe(listSignInClientsInputSchema.shape.limit),
});

export const signInClientDisableBodySchema = z.object({}).strict();

export const signInClientDisableOutputSchema = z.object({ client: signInClientPublicSchema }).strict();

export const SIGN_IN_CLIENT_ACTIVATION_ROUTES = {
  signInClientActivationRequest: { method: 'POST', path: '/api/sign-in-clients/:id/activation-request' },
  signInClientActivationCheck: { method: 'POST', path: '/api/sign-in-clients/:id/activation-check' },
} as const;

export const signInClientActivationBodySchema = z.object({}).strict();

export const signInClientActivationRequestOutputSchema = z.object({
  txtName: z.string().refine((name) => name.startsWith(SIGN_IN_CLIENT_HOST_CHALLENGE_PREFIX)
    && signInClientHostSchema.safeParse(name.slice(SIGN_IN_CLIENT_HOST_CHALLENGE_PREFIX.length)).success),
  txtValue: z.string().regex(/^tc-host-proof=[A-Za-z0-9_-]{43}$/u),
  expiresAt: z.string().datetime(),
}).strict();

export const signInClientActivationCheckOutputSchema = z.object({
  client: signInClientPublicSchema.refine((client) => client.state === 'pending_activation' && client.hostProofMethod === 'dns_txt'),
}).strict();
