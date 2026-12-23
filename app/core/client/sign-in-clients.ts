import type { QueryFunctionContext } from '@tanstack/query-core';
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

import { request, unwrap, type ApiClient, type ApiClientOptions, type UnenvelopedJson } from './http.js';

const withId = (path: string, id: string) => path.replace(':id', encodeURIComponent(id));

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
  getOAuth2ConsentRequest: (id: string, signal?: AbortSignal) => {
    const route = OAUTH2_ROUTES.consentRequest;
    return request(options, route.method, withId(route.path, id), oauth2ConsentRequestOutputSchema, undefined, signal,
      consentCall(oauth2ConsentRequestOutputSchema));
  },
  decideOAuth2Consent: ({ id, decision }: { id: string; decision: OAuth2ConsentDecision }) => {
    const route = OAUTH2_ROUTES.consentDecision;
    return request(options, route.method, withId(route.path, id), oauth2ConsentDecisionOutputSchema, { decision }, undefined,
      consentCall(oauth2ConsentDecisionOutputSchema));
  },
  requestSignInClientActivation: (id: string) => {
    const route = SIGN_IN_CLIENT_ACTIVATION_ROUTES.signInClientActivationRequest;
    return request(options, route.method, withId(route.path, id), signInClientActivationRequestOutputSchema, {});
  },
  checkSignInClientActivation: (id: string) => {
    const route = SIGN_IN_CLIENT_ACTIVATION_ROUTES.signInClientActivationCheck;
    return request(options, route.method, withId(route.path, id), signInClientActivationCheckOutputSchema, {});
  },
  listPendingPlatformSignInClients: (signal?: AbortSignal) => {
    const route = PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientsPending;
    return request(options, route.method, route.path, platformSignInClientsPendingOutputSchema, undefined, signal);
  },
  approvePlatformSignInClient: (id: string) => {
    const route = PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientApprove;
    return request(options, route.method, withId(route.path, id), platformSignInClientApproveOutputSchema, {});
  },
  rejectPlatformSignInClient: (id: string) => {
    const route = PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientReject;
    return request(options, route.method, withId(route.path, id), platformSignInClientRejectOutputSchema, {});
  },
  attestPlatformSignInClientHost: ({ id, reason }: { id: string; reason: string }) => {
    const route = PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientAttestHost;
    return request(options, route.method, withId(route.path, id), platformSignInClientAttestHostOutputSchema, { reason });
  },
});

export type SignInClientApi = ReturnType<typeof createSignInClientApi>;

export const signInClientActions = (api: Pick<ApiClient, 'listSignInClients'>, signInClients: SignInClientApi) => {
  const platformPendingKey = ['platform-sign-in-clients', 'pending'] as const;
  const workspaceKey = (tenantId: string) => ['sign-in-clients', tenantId] as const;
  return {
    consent: (id: string) => ({
      queryKey: ['oauth-consent', id] as const,
      queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await signInClients.getOAuth2ConsentRequest(id, signal)),
    }),
    decide: { mutationFn: async (input: { id: string; decision: OAuth2ConsentDecision }) => unwrap(await signInClients.decideOAuth2Consent(input)) },
    workspace: (tenantId: string, cursor?: string) => ({
      queryKey: [...workspaceKey(tenantId), cursor ?? null] as const,
      queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await api.listSignInClients(cursor === undefined ? {} : { cursor }, signal)),
    }),
    workspaceInvalidates: (tenantId: string) => ({ queryKey: workspaceKey(tenantId) }),
    requestActivation: { mutationFn: async (id: string) => unwrap(await signInClients.requestSignInClientActivation(id)) },
    checkActivation: { mutationFn: async (id: string) => unwrap(await signInClients.checkSignInClientActivation(id)) },
    pending: {
      queryKey: platformPendingKey,
      queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await signInClients.listPendingPlatformSignInClients(signal)),
    },
    pendingInvalidates: () => ({ queryKey: platformPendingKey }),
    approve: { mutationFn: async (id: string) => unwrap(await signInClients.approvePlatformSignInClient(id)) },
    reject: { mutationFn: async (id: string) => unwrap(await signInClients.rejectPlatformSignInClient(id)) },
    attest: { mutationFn: async (input: Parameters<SignInClientApi['attestPlatformSignInClientHost']>[0]) => unwrap(await signInClients.attestPlatformSignInClientHost(input)) },
  };
};
