import type { QueryFunctionContext } from '@tanstack/query-core';

import type { OAuth2ConsentDecision } from '#core/contract/oauth2.js';

import { unwrap, type ApiClient } from './http.js';

export const signInClientActions = (api: ApiClient) => {
  const platformPendingKey = ['platform-sign-in-clients', 'pending'] as const;
  const workspaceKey = (tenantId: string) => ['sign-in-clients', tenantId] as const;
  return {
    consent: (id: string) => ({
      queryKey: ['oauth-consent', id] as const,
      queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await api.getOAuth2ConsentRequest(id, signal)),
    }),
    decide: { mutationFn: async (input: { id: string; decision: OAuth2ConsentDecision }) => unwrap(await api.decideOAuth2Consent(input)) },
    workspace: (tenantId: string, cursor?: string) => ({
      queryKey: [...workspaceKey(tenantId), cursor ?? null] as const,
      queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await api.listSignInClients(cursor === undefined ? {} : { cursor }, signal)),
    }),
    workspaceInvalidates: (tenantId: string) => ({ queryKey: workspaceKey(tenantId) }),
    requestActivation: { mutationFn: async (id: string) => unwrap(await api.requestSignInClientActivation(id)) },
    checkActivation: { mutationFn: async (id: string) => unwrap(await api.checkSignInClientActivation(id)) },
    pending: {
      queryKey: platformPendingKey,
      queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await api.listPendingPlatformSignInClients(signal)),
    },
    pendingInvalidates: () => ({ queryKey: platformPendingKey }),
    approve: { mutationFn: async (id: string) => unwrap(await api.approvePlatformSignInClient(id)) },
    reject: { mutationFn: async (id: string) => unwrap(await api.rejectPlatformSignInClient(id)) },
    attest: { mutationFn: async (input: Parameters<ApiClient['attestPlatformSignInClientHost']>[0]) => unwrap(await api.attestPlatformSignInClientHost(input)) },
  };
};
