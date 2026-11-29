import { z } from 'zod';
import { configureFurgonetkaSchema, FURGONETKA_CALLBACK_PATH, furgonetkaServiceSchema, furgonetkaSettingsViewSchema, furgonetkaSlotSchema, furgonetkaSlotViewSchema } from '#core/domain/furgonetka.js';

const base = '/api/integrations/furgonetka';

export const FURGONETKA_PATHS = {
  settings: base,
  configure: `${base}/configure`,
  services: `${base}/services`,
  start: `${base}/oauth/start`,
  callback: FURGONETKA_CALLBACK_PATH,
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
  furgonetkaSettings: { method: 'GET', path: FURGONETKA_PATHS.settings },
  furgonetkaConfigure: { method: 'POST', path: FURGONETKA_PATHS.configure },
  furgonetkaServices: { method: 'GET', path: FURGONETKA_PATHS.services },
  furgonetkaOAuthStart: { method: 'POST', path: FURGONETKA_PATHS.start },
  furgonetkaOAuthCallback: { method: 'GET', path: FURGONETKA_PATHS.callback },
  furgonetkaDisconnect: { method: 'POST', path: FURGONETKA_PATHS.disconnect },
  furgonetkaMapClient: { method: 'POST', path: FURGONETKA_PATHS.mapClient },
} as const;

export const furgonetkaContracts = {
  settings: { output: furgonetkaSettingsViewSchema },
  configure: { input: configureFurgonetkaSchema, output: furgonetkaSlotViewSchema },
  services: { input: furgonetkaSlotInputSchema, output: z.array(furgonetkaServiceSchema) },
  start: { input: furgonetkaOAuthStartSchema, output: z.object({ url: z.string().url().regex(/^https?:\/\//u) }) },
  disconnect: { input: furgonetkaSlotInputSchema, output: z.object({ disconnected: z.literal(true), providerRevocation: z.literal('unconfirmed') }) },
  mapClient: { input: furgonetkaSlotInputSchema, output: furgonetkaSlotViewSchema },
} as const;
