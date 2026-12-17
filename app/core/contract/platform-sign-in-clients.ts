import { z } from 'zod';

import {
  signInClientHostAttestationReasonSchema,
  signInClientHostProofMethodSchema,
  signInClientHostSchema,
  signInClientIdSchema,
  signInClientNameSchema,
  signInClientPublicSchema,
  signInClientRedirectUrisSchema,
} from '#core/domain/sign-in-client.js';

export const PLATFORM_SIGN_IN_CLIENT_ROUTES = {
  platformSignInClientsPending: { method: 'GET', path: '/api/platform/sign-in-clients/pending' },
  platformSignInClientAttestHost: { method: 'POST', path: '/api/platform/sign-in-clients/:id/attest-host' },
  platformSignInClientApprove: { method: 'POST', path: '/api/platform/sign-in-clients/:id/approve' },
  platformSignInClientReject: { method: 'POST', path: '/api/platform/sign-in-clients/:id/reject' },
} as const;

const platformPendingClientSchema = z.object({
  id: signInClientIdSchema,
  workspaceSlug: z.string().min(1),
  redirectHost: signInClientHostSchema,
  name: signInClientNameSchema,
  redirectUris: signInClientRedirectUrisSchema,
  hostProofMethod: signInClientHostProofMethodSchema,
}).strict().refine((client) => client.redirectUris.every((uri) => URL.parse(uri)?.hostname === client.redirectHost));

export const platformSignInClientsPendingOutputSchema = z.object({ clients: z.array(platformPendingClientSchema) }).strict();
export const platformSignInClientAttestHostBodySchema = z.object({ reason: signInClientHostAttestationReasonSchema }).strict();
export const platformSignInClientDecisionBodySchema = z.object({}).strict();

export const platformSignInClientAttestHostOutputSchema = z.object({
  client: signInClientPublicSchema.refine((client) => client.state === 'pending_activation' && client.hostProofMethod === 'operator_attested'),
}).strict();

export const platformSignInClientApproveOutputSchema = z.object({
  client: signInClientPublicSchema.refine((client) => client.state === 'active'),
}).strict();

export const platformSignInClientRejectOutputSchema = z.object({
  client: signInClientPublicSchema.refine((client) => client.state === 'pending_activation' && client.hostVerifiedAt === null),
}).strict();
