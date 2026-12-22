import { z } from 'zod';
import {
  configureFurgonetkaSchema,
  FURGONETKA_CALLBACK_PATH,
  furgonetkaServiceSchema,
  furgonetkaSettingsViewSchema,
  furgonetkaSlotSchema,
  furgonetkaSlotViewSchema,
  organizationFurgonetkaConfigureSchema,
  organizationFurgonetkaSettingsViewSchema,
  organizationFurgonetkaSlotViewSchema,
} from '#core/domain/furgonetka.js';

import { furgonetkaBuyInputSchema, furgonetkaConsentInputSchema, furgonetkaOrderInputSchema, furgonetkaQuoteInputSchema, furgonetkaQuoteSchema, furgonetkaRefreshInputSchema, furgonetkaSendingCodeSchema, furgonetkaShipmentViewSchema } from '#core/domain/furgonetka-fulfilment.js';

const orderBase = '/api/orders/:orderId/furgonetka';

const base = '/api/integrations/furgonetka';

export const FURGONETKA_WEBHOOK_PREFIX = '/api/webhooks/furgonetka/';

export const FURGONETKA_PATHS = {
  settings: base,
  configure: `${base}/configure`,
  services: `${base}/services`,
  start: `${base}/oauth/start`,
  callback: FURGONETKA_CALLBACK_PATH,
  webhook: `${base}/webhook`,
  webhookReceiver: `${FURGONETKA_WEBHOOK_PREFIX}:capability`,
  disconnect: `${base}/disconnect`,
  mapClient: `${base}/map-client`,
} as const;

export const furgonetkaSlotInputSchema = z.object({ slot: furgonetkaSlotSchema }).strict();
export const furgonetkaOAuthStartSchema = furgonetkaSlotInputSchema.extend({ replaceCompany: z.literal(true).optional() });
export const furgonetkaCallbackSchema = z.object({
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code: z.string().min(1).max(4096).regex(/^[^\p{Cc}\p{Cf}]+$/u).optional(),
  error: z.string().min(1).max(256).optional(),
  error_description: z.string().max(1024).optional(),
  error_uri: z.string().max(1024).optional(),
}).strict().refine(({ code, error, error_description, error_uri }) =>
  error === undefined ? code !== undefined && error_description === undefined && error_uri === undefined : code === undefined);

export const FURGONETKA_ROUTES = {
  furgonetkaShipment: { method: 'GET', path: orderBase },
  furgonetkaBuy: { method: 'POST', path: orderBase },
  furgonetkaQuote: { method: 'POST', path: `${orderBase}/quote` },
  furgonetkaRefresh: { method: 'POST', path: `${orderBase}/refresh` },
  furgonetkaDiscard: { method: 'POST', path: `${orderBase}/discard` },
  furgonetkaLabel: { method: 'POST', path: `${orderBase}/label` },
  furgonetkaSendingCode: { method: 'POST', path: `${orderBase}/sending-code` },
  furgonetkaConsent: { method: 'POST', path: `${orderBase}/regulations/accept` },
  furgonetkaSettings: { method: 'GET', path: FURGONETKA_PATHS.settings },
  furgonetkaConfigure: { method: 'POST', path: FURGONETKA_PATHS.configure },
  furgonetkaServices: { method: 'GET', path: FURGONETKA_PATHS.services },
  furgonetkaOAuthStart: { method: 'POST', path: FURGONETKA_PATHS.start },
  furgonetkaOAuthCallback: { method: 'GET', path: FURGONETKA_PATHS.callback },
  furgonetkaDisconnect: { method: 'POST', path: FURGONETKA_PATHS.disconnect },
  furgonetkaWebhook: { method: 'GET', path: FURGONETKA_PATHS.webhook },
  furgonetkaWebhookRotate: { method: 'POST', path: FURGONETKA_PATHS.webhook },
  furgonetkaWebhookReceiver: { method: 'POST', path: FURGONETKA_PATHS.webhookReceiver },
  furgonetkaMapClient: { method: 'POST', path: FURGONETKA_PATHS.mapClient },
} as const;

export const furgonetkaContracts = {
  settings: { output: furgonetkaSettingsViewSchema },
  configure: { input: configureFurgonetkaSchema, output: furgonetkaSlotViewSchema },
  services: { input: furgonetkaSlotInputSchema, output: z.array(furgonetkaServiceSchema) },
  start: { input: furgonetkaOAuthStartSchema, output: z.object({ url: z.string().url().regex(/^https?:\/\//u) }) },
  disconnect: { input: furgonetkaSlotInputSchema, output: z.object({ disconnected: z.literal(true), providerRevocation: z.literal('unconfirmed') }) },
  webhook: { output: z.object({ url: z.string().url().nullable() }) },
  mapClient: { input: furgonetkaSlotInputSchema, output: furgonetkaSlotViewSchema },
} as const;

export const organizationFurgonetkaContracts = {
  settings: { output: organizationFurgonetkaSettingsViewSchema },
  configure: { input: organizationFurgonetkaConfigureSchema, output: organizationFurgonetkaSlotViewSchema },
  services: { input: furgonetkaSlotInputSchema, output: z.array(furgonetkaServiceSchema) },
  start: furgonetkaContracts.start,
  disconnect: furgonetkaContracts.disconnect,
  webhook: furgonetkaContracts.webhook,
} as const;


export const FURGONETKA_LABEL_MIME_TYPES = ['application/pdf', 'text/plain; charset=utf-8'] as const;

export const furgonetkaOrderContracts = {
  furgonetkaShipment: { input: furgonetkaOrderInputSchema, output: furgonetkaShipmentViewSchema },
  furgonetkaBuy: { input: furgonetkaBuyInputSchema, output: furgonetkaShipmentViewSchema },
  furgonetkaQuote: { input: furgonetkaQuoteInputSchema, output: furgonetkaQuoteSchema },
  furgonetkaRefresh: { input: furgonetkaRefreshInputSchema, output: furgonetkaShipmentViewSchema },
  furgonetkaDiscard: { input: furgonetkaOrderInputSchema, output: furgonetkaShipmentViewSchema },
  furgonetkaLabel: { input: furgonetkaOrderInputSchema, output: z.object({
    filename: z.string().regex(/^furgonetka-[1-9][0-9]{0,19}\.(?:pdf|zpl)$/),
    contentType: z.enum(FURGONETKA_LABEL_MIME_TYPES), bytes: z.instanceof(Uint8Array),
  }).nullable() },
  furgonetkaSendingCode: { input: furgonetkaOrderInputSchema, output: furgonetkaSendingCodeSchema },
  furgonetkaConsent: { input: furgonetkaConsentInputSchema, output: furgonetkaShipmentViewSchema },
} as const;
