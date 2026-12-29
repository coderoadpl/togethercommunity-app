import type { QueryFunctionContext } from '@tanstack/query-core';

import type { OAuth2ConsentDecision } from '#core/contract/oauth2.js';
import type { AppError, Result } from '#core/domain/index.js';

import { unwrap, type ApiClient } from './http.js';
import type { SignInClientApi } from './sign-in-clients.js';

export const signInClientActions = (api: Pick<ApiClient, 'listSignInClients'>, loadSignInClients: () => Promise<SignInClientApi>) => {
  const platformPendingKey = ['platform-sign-in-clients', 'pending'] as const;
  const workspaceKey = (tenantId: string) => ['sign-in-clients', tenantId] as const;
  const call = async <T>(use: (client: SignInClientApi) => Promise<Result<T, AppError>>) => unwrap(await use(await loadSignInClients()));
  return {
    consent: (id: string) => ({
      queryKey: ['oauth-consent', id] as const,
      queryFn: ({ signal }: QueryFunctionContext) => call((client) => client.getOAuth2ConsentRequest(id, signal)),
    }),
    decide: { mutationFn: (input: { id: string; decision: OAuth2ConsentDecision }) => call((client) => client.decideOAuth2Consent(input)) },
    workspace: (tenantId: string, cursor?: string) => ({
      queryKey: [...workspaceKey(tenantId), cursor ?? null] as const,
      queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await api.listSignInClients(cursor === undefined ? {} : { cursor }, signal)),
    }),
    workspaceInvalidates: (tenantId: string) => ({ queryKey: workspaceKey(tenantId) }),
    requestActivation: { mutationFn: (id: string) => call((client) => client.requestSignInClientActivation(id)) },
    checkActivation: { mutationFn: (id: string) => call((client) => client.checkSignInClientActivation(id)) },
    pending: {
      queryKey: platformPendingKey,
      queryFn: ({ signal }: QueryFunctionContext) => call((client) => client.listPendingPlatformSignInClients(signal)),
    },
    pendingInvalidates: () => ({ queryKey: platformPendingKey }),
    approve: { mutationFn: (id: string) => call((client) => client.approvePlatformSignInClient(id)) },
    reject: { mutationFn: (id: string) => call((client) => client.rejectPlatformSignInClient(id)) },
    attest: { mutationFn: (input: Parameters<SignInClientApi['attestPlatformSignInClientHost']>[0]) => call((client) => client.attestPlatformSignInClientHost(input)) },
  };
};
