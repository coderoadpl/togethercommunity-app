import type { z } from 'zod';

import {
  OAUTH2_ROUTES, oauth2ConsentDecisionOutputSchema, oauth2ConsentRequestOutputSchema,
  oauth2ConsentDeniedOutputSchema, type OAuth2ConsentDecision,
} from '#core/contract/oauth2.js';
import {
  platformSignInClientApproveOutputSchema, platformSignInClientAttestHostOutputSchema,
  platformSignInClientRejectOutputSchema, platformSignInClientsPendingOutputSchema,
  signInClientActivationCheckOutputSchema, signInClientActivationRequestOutputSchema,
} from '#core/contract/sign-in-client-activation.js';
import { PLATFORM_SIGN_IN_CLIENT_ROUTES, SIGN_IN_CLIENT_ACTIVATION_ROUTES } from '#core/contract/sign-in-clients.js';
import {
  appError, err, forbidden, internal, notFound, ok, unauthorized, type AppError, type Result,
} from '#core/domain/index.js';

import { request, type ApiClientOptions, type ReadResult, type UnenvelopedJson, type WriteResult } from './http.js';

const withId = (path: string, id: string) => path.replace(':id', encodeURIComponent(id));

const REFUSE_REDIRECT = { headers: {}, refuseRedirect: true };

const requiresReauthentication = (payload: unknown) =>
  typeof payload === 'object' && payload !== null && 'error' in payload && payload.error === 'reauthentication_required';

const consentFailure = (status: number, payload: unknown): AppError => {
  if (status === 401) return unauthorized();
  if (status === 404) return notFound();
  if (status === 409 && requiresReauthentication(payload)) {
    return appError('conflict', 'Recent authentication required', { reason: 'reauthentication_required' });
  }
  const denied = oauth2ConsentDeniedOutputSchema.safeParse(payload);
  if (status === 403 && denied.success) {
    return denied.data.redirectTo === undefined
      ? forbidden()
      : appError('forbidden', 'OAuth consent denied', { redirectTo: denied.data.redirectTo });
  }
  return internal('OAuth consent request failed');
};

const consentCall = <S extends z.ZodTypeAny>(outputSchema: S): { headers: Record<string, string>; unenveloped: UnenvelopedJson<z.output<S>> } => ({
  headers: {},
  unenveloped: {
    label: 'OAuth consent',
    init: { referrerPolicy: 'origin', cache: 'no-store' },
    decode: (response: Response, payload: unknown): Result<z.output<S>, AppError> => {
      if (!response.ok) return err(consentFailure(response.status, payload));
      const data = outputSchema.safeParse(payload);
      return data.success ? ok(data.data) : err(internal('Invalid OAuth consent response'));
    },
  },
});

export const createSignInClientApi = (options: ApiClientOptions) => ({
  getOAuth2ConsentRequest: (id: string, signal?: AbortSignal): Promise<ReadResult<z.output<typeof oauth2ConsentRequestOutputSchema>>> => {
    const route = OAUTH2_ROUTES.consentRequest;
    return request(options, route.method, withId(route.path, id), oauth2ConsentRequestOutputSchema, undefined, signal,
      consentCall(oauth2ConsentRequestOutputSchema));
  },
  decideOAuth2Consent: ({ id, decision }: { id: string; decision: OAuth2ConsentDecision }): Promise<WriteResult<z.output<typeof oauth2ConsentDecisionOutputSchema>>> => {
    const route = OAUTH2_ROUTES.consentDecision;
    return request(options, route.method, withId(route.path, id), oauth2ConsentDecisionOutputSchema, { decision }, undefined,
      consentCall(oauth2ConsentDecisionOutputSchema));
  },
  requestSignInClientActivation: (id: string): Promise<WriteResult<z.output<typeof signInClientActivationRequestOutputSchema>>> => {
    const route = SIGN_IN_CLIENT_ACTIVATION_ROUTES.signInClientActivationRequest;
    return request(options, route.method, withId(route.path, id), signInClientActivationRequestOutputSchema, {}, undefined, REFUSE_REDIRECT);
  },
  checkSignInClientActivation: (id: string): Promise<WriteResult<z.output<typeof signInClientActivationCheckOutputSchema>>> => {
    const route = SIGN_IN_CLIENT_ACTIVATION_ROUTES.signInClientActivationCheck;
    return request(options, route.method, withId(route.path, id), signInClientActivationCheckOutputSchema, {}, undefined, REFUSE_REDIRECT);
  },
  listPendingPlatformSignInClients: (signal?: AbortSignal): Promise<ReadResult<z.output<typeof platformSignInClientsPendingOutputSchema>>> => {
    const route = PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientsPending;
    return request(options, route.method, route.path, platformSignInClientsPendingOutputSchema, undefined, signal);
  },
  approvePlatformSignInClient: (id: string): Promise<WriteResult<z.output<typeof platformSignInClientApproveOutputSchema>>> => {
    const route = PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientApprove;
    return request(options, route.method, withId(route.path, id), platformSignInClientApproveOutputSchema, {}, undefined, REFUSE_REDIRECT);
  },
  rejectPlatformSignInClient: (id: string): Promise<WriteResult<z.output<typeof platformSignInClientRejectOutputSchema>>> => {
    const route = PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientReject;
    return request(options, route.method, withId(route.path, id), platformSignInClientRejectOutputSchema, {}, undefined, REFUSE_REDIRECT);
  },
  attestPlatformSignInClientHost: ({ id, reason }: { id: string; reason: string }): Promise<WriteResult<z.output<typeof platformSignInClientAttestHostOutputSchema>>> => {
    const route = PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientAttestHost;
    return request(options, route.method, withId(route.path, id), platformSignInClientAttestHostOutputSchema, { reason }, undefined, REFUSE_REDIRECT);
  },
});

export type SignInClientApi = ReturnType<typeof createSignInClientApi>;
