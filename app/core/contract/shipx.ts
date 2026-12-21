import { z } from 'zod';
import {
  configureShipxInputSchema,
  orderListItemSchema,
  shipxCreateInputSchema,
  shipxDiscardOutputSchema,
  shipxOrderInputSchema,
  shipxOrderViewSchema,
  shipxSettingsViewSchema,
  shipxShipmentSchema,
  shipxEnvironmentSchema,
  shipmentTrackingHistoryOutputSchema,
} from '#core/domain/index.js';

const shipxLabelFileSchema = z.object({
  filename: z.string().min(1),
  contentType: z.string().min(1),
  bytes: z.instanceof(Uint8Array),
});

export const shipxContracts = {
  shipxShipment: { input: shipxOrderInputSchema, output: shipxOrderViewSchema },
  shipmentTrackingHistory: { input: shipxOrderInputSchema, output: shipmentTrackingHistoryOutputSchema },
  shipxRefresh: { input: shipxOrderInputSchema, output: shipxOrderViewSchema },
  shipxCreate: { input: shipxCreateInputSchema, output: z.object({ order: orderListItemSchema, shipment: shipxShipmentSchema }) },
  shipxDiscard: { input: shipxOrderInputSchema, output: shipxDiscardOutputSchema },
  shipxLabel: { input: shipxOrderInputSchema, output: shipxLabelFileSchema },
  shipxSettings: { input: z.object({}).strict(), output: shipxSettingsViewSchema },
  shipxConfigure: { input: configureShipxInputSchema, output: shipxSettingsViewSchema },
  shipxWebhook: { input: z.object({ environment: shipxEnvironmentSchema }).strict(), output: z.object({ url: z.string().url().nullable() }) },
} as const;

export const SHIPX_WEBHOOK_PREFIX = '/api/webhooks/shipx/';

export const SHIPX_ROUTES = {
  shipxShipment: { method: 'GET', path: '/api/orders/:orderId/shipx' },
  shipmentTrackingHistory: { method: 'GET', path: '/api/orders/:orderId/shipment-tracking' },
  shipxRefresh: { method: 'POST', path: '/api/orders/:orderId/shipx/refresh' },
  shipxCreate: { method: 'POST', path: '/api/orders/:orderId/shipx' },
  shipxDiscard: { method: 'POST', path: '/api/orders/:orderId/shipx/discard' },
  shipxLabel: { method: 'POST', path: '/api/orders/:orderId/shipx/label' },
  shipxSettings: { method: 'GET', path: '/api/integrations/shipx' },
  shipxConfigure: { method: 'POST', path: '/api/integrations/shipx/configure' },
  shipxWebhook: { method: 'GET', path: '/api/integrations/shipx/webhook' },
  shipxWebhookRotate: { method: 'POST', path: '/api/integrations/shipx/webhook' },
  shipxWebhookProbe: { method: 'GET', path: `${SHIPX_WEBHOOK_PREFIX}:capability` },
  shipxWebhookReceiver: { method: 'POST', path: `${SHIPX_WEBHOOK_PREFIX}:capability` },
} as const;
