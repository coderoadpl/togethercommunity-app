import { z } from 'zod';
import { parsedUrl } from '#core/domain/web-address.js';

import {
  SIGN_IN_CLIENT_HOST_CHALLENGE_PREFIX,
  signInClientHostAttestationReasonSchema,
  signInClientHostProofMethodSchema,
  signInClientHostSchema,
  signInClientIdSchema,
  signInClientNameSchema,
  signInClientPublicSchema,
  signInClientRedirectUrisSchema,
} from '#core/domain/sign-in-client.js';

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

const platformPendingClientSchema = z.object({
  id: signInClientIdSchema,
  workspaceSlug: z.string().min(1),
  redirectHost: signInClientHostSchema,
  name: signInClientNameSchema,
  redirectUris: signInClientRedirectUrisSchema,
  hostProofMethod: signInClientHostProofMethodSchema,
}).strict().refine((client) => client.redirectUris.every((uri) => parsedUrl(uri)?.hostname === client.redirectHost));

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
