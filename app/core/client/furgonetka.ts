import type { FurgonetkaSlot } from '#core/domain/furgonetka.js';
import type { QueryFunctionContext } from '@tanstack/query-core';
import { unwrap, type ApiClient } from './http.js';

export const furgonetkaActions = (api: ApiClient) => ({
  shipment: (orderId: string) => ({
    queryKey: ['furgonetka-order', orderId] as const,
    queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await api.furgonetkaShipment({ orderId }, signal)),
  }),
  quote: async (input: Parameters<ApiClient['furgonetkaQuote']>[0]) => unwrap(await api.furgonetkaQuote(input)),
  buy: async (input: Parameters<ApiClient['furgonetkaBuy']>[0]) => unwrap(await api.furgonetkaBuy(input)),
  refresh: async (input: Parameters<ApiClient['furgonetkaRefresh']>[0]) => unwrap(await api.furgonetkaRefresh(input)),
  discard: async (orderId: string) => unwrap(await api.furgonetkaDiscard({ orderId })),
  label: async (orderId: string) => unwrap(await api.furgonetkaLabel({ orderId })),
  sendingCode: async (orderId: string) => unwrap(await api.furgonetkaSendingCode({ orderId })),
  accept: async (input: Parameters<ApiClient['furgonetkaConsent']>[0]) => unwrap(await api.furgonetkaConsent(input)),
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
  webhook: (slot: FurgonetkaSlot) => ({
    queryKey: ['furgonetka-webhook', slot] as const,
    queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await api.furgonetkaWebhook({ slot }, signal)),
  }),
  rotateWebhook: async (slot: FurgonetkaSlot) => unwrap(await api.furgonetkaWebhookRotate({ slot })),
  createMapClient: async (input: Parameters<ApiClient['furgonetkaMapClient']>[0]) => unwrap(await api.furgonetkaMapClient(input)),
});
