import type { QueryFunctionContext } from '@tanstack/query-core';
import type { ParcelTemplate, ShipxEnvironment, ShipxSendingMethod } from '#core/domain/index.js';
import { unwrap, type ApiClient } from './http.js';

const shipxScopes = {
  orders: () => ['sales', 'shipx'] as const,
  order: (orderId: string) => [...shipxScopes.orders(), orderId] as const,
  tracking: (orderId: string) => [...shipxScopes.order(orderId), 'tracking'] as const,
  settings: () => ['shipx-settings'] as const,
};

export const shipxShipmentQuery = (api: ApiClient, orderId: string) => ({
  queryKey: shipxScopes.order(orderId),
  queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await api.shipxShipment({ orderId }, signal)),
});

export const refreshedShipxShipmentQuery = (api: ApiClient, orderId: string) => ({
  queryKey: shipxScopes.order(orderId),
  queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await api.shipxRefresh({ orderId }, signal)),
});

export const shipmentTrackingHistoryQuery = (api: ApiClient, orderId: string) => ({
  queryKey: shipxScopes.tracking(orderId),
  queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await api.shipmentTrackingHistory({ orderId }, signal)),
});

export const createShipxShipmentMutation = (api: ApiClient) => ({
  mutationFn: async (input: Parameters<ApiClient['shipxCreate']>[0]) => unwrap(await api.shipxCreate(input)),
});

interface ShipxDiscardMutationInput {
  orderId: string;
  parcelTemplate: ParcelTemplate | undefined;
  sendingMethod: ShipxSendingMethod | undefined;
}

export const discardShipxAttemptMutation = (api: ApiClient) => ({
  mutationFn: async ({ orderId }: ShipxDiscardMutationInput) => unwrap(await api.shipxDiscard({ orderId })),
});

export const downloadShipxLabelMutation = (api: ApiClient) => ({
  mutationFn: async (orderId: string) => unwrap(await api.shipxLabel({ orderId })),
});

export const shipxShipmentInvalidates = (orderId?: string) => ({ queryKey: orderId === undefined ? shipxScopes.orders() : shipxScopes.order(orderId) });

export const shipxSettingsQuery = (api: ApiClient) => ({
  queryKey: shipxScopes.settings(),
  queryFn: async ({ signal }: QueryFunctionContext) => unwrap(await api.shipxSettings(signal)),
});

export const configureShipxMutation = (api: ApiClient) => ({
  mutationFn: async (input: Parameters<ApiClient['shipxConfigure']>[0]) => unwrap(await api.shipxConfigure(input)),
});

export const shipxSettingsInvalidates = () => ({ queryKey: shipxScopes.settings() });

export const shipxWebhookMutation = (api: ApiClient) => ({
  mutationFn: async ({ environment, rotate }: { environment: ShipxEnvironment; rotate: boolean }) =>
    unwrap(await (rotate ? api.shipxWebhookRotate({ environment }) : api.shipxWebhook({ environment }))),
});
