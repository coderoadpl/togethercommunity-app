import { z } from 'zod';

import { listSignInClientsInputSchema, signInClientPublicSchema } from '#core/domain/index.js';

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

export const PLATFORM_SIGN_IN_CLIENT_ROUTES = {
  platformSignInClientsPending: { method: 'GET', path: '/api/platform/sign-in-clients/pending' },
  platformSignInClientAttestHost: { method: 'POST', path: '/api/platform/sign-in-clients/:id/attest-host' },
  platformSignInClientApprove: { method: 'POST', path: '/api/platform/sign-in-clients/:id/approve' },
  platformSignInClientReject: { method: 'POST', path: '/api/platform/sign-in-clients/:id/reject' },
} as const;
