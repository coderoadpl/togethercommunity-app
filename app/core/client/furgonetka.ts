import type { FurgonetkaSlot } from '#core/domain/furgonetka.js';
import type { QueryFunctionContext } from '@tanstack/query-core';
import { unwrap, type ApiClient } from './http.js';

export const furgonetkaActions = (api: ApiClient) => ({
  settings: {
    queryKey: ['furgonetka-settings'] as const,
    queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await api.furgonetkaSettings(signal)),
  },
  services: (slot: FurgonetkaSlot) => ({
    queryKey: ['furgonetka-services', slot] as const,
    queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await api.furgonetkaServices({ slot }, signal)),
  }),
  configure: async (input: Parameters<ApiClient['furgonetkaConfigure']>[0]) => unwrap(await api.furgonetkaConfigure(input)),
  start: async (input: Parameters<ApiClient['furgonetkaOAuthStart']>[0]) => unwrap(await api.furgonetkaOAuthStart(input)),
  disconnect: async (input: Parameters<ApiClient['furgonetkaDisconnect']>[0]) => unwrap(await api.furgonetkaDisconnect(input)),
  createMapClient: async (input: Parameters<ApiClient['furgonetkaMapClient']>[0]) => unwrap(await api.furgonetkaMapClient(input)),
});
