import { z } from 'zod';
import { parsedUrl } from './web-address.js';
import { storableText } from './storable-text.js';

export const furgonetkaSlotSchema = z.enum(['sandbox', 'production']);
export type FurgonetkaSlot = z.infer<typeof furgonetkaSlotSchema>;

export const FURGONETKA_CALLBACK_PATH = '/api/integrations/furgonetka/oauth/callback';
export const ORGANIZATION_FURGONETKA_CALLBACK_PATH = (organizationId: string): string =>
  `/api/organizations/${encodeURIComponent(organizationId)}/furgonetka/oauth/callback`;

export const FURGONETKA_APP_KEYS = {
  sandbox: { clientId: 'furgonetka.sandbox.clientId', clientSecret: 'furgonetka.sandbox.clientSecret' },
  production: { clientId: 'furgonetka.production.clientId', clientSecret: 'furgonetka.production.clientSecret' },
} as const;

const text = (max: number) => z.string().trim().min(1).max(max).refine(storableText);
const credential = z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/);
export const furgonetkaCheckoutMapSchema = z.object({ apiKey: credential });

export const furgonetkaAppSchema = z.object({
  clientId: credential.refine((id) => !id.includes(':')),
  clientSecret: credential,
}).strict();

export const furgonetkaCarrierCodeSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/);
export const furgonetkaCompanyIdSchema = z.number().int().safe().positive();
const labelMode = z.enum(['printed', 'digital']);
const printFormat = z.enum(['pdf_a6', 'zpl']);
const siteOrigin = z.string().url().refine((value) => {
  const url = parsedUrl(value);
  if (url === null) return false;
  return url.protocol === 'https:' && url.origin === value;
});
const dimension = z.number().finite().positive();

export const furgonetkaDefaultsSchema = z.object({
  sender: z.object({
    name: text(128), company: text(128).optional(), email: z.string().email().max(254),
    phone: z.string().regex(/^\+48[1-9]\d{8}$/), street: text(160), city: text(128),
    postcode: z.string().regex(/^\d{2}-\d{3}$/),
  }).strict(),
  sendingPoints: z.record(furgonetkaCarrierCodeSchema, text(100).refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value)).nullable()),
  parcel: z.object({ lengthCm: dimension, widthCm: dimension, heightCm: dimension, weightKg: dimension, contents: text(256).optional() }).strict(),
  labelMode,
  printFormat: printFormat.default('pdf_a6'),
}).strict();

export const configureFurgonetkaSchema = z.object({
  slot: furgonetkaSlotSchema,
  app: furgonetkaAppSchema.optional(),
  defaults: furgonetkaDefaultsSchema.nullable().optional(),
  map: z.object({ origin: siteOrigin, apiKey: credential }).strict().optional(),
}).strict();

export const organizationFurgonetkaConfigureSchema = z.object({
  slot: furgonetkaSlotSchema,
  app: furgonetkaAppSchema.optional(),
  defaults: furgonetkaDefaultsSchema.nullable().optional(),
}).strict();

export const furgonetkaSlotViewSchema = z.object({
  status: z.enum(['not_configured', 'disconnected', 'connected', 'reconnect_required']),
  clientId: z.string().nullable(), clientSecret: z.string().nullable(),
  companyId: furgonetkaCompanyIdSchema.nullable(),
  defaults: furgonetkaDefaultsSchema.nullable(),
  registration: z.enum(['current', 'renew_required']).optional(),
  map: z.object({ origin: siteOrigin, status: z.enum(['configured', 'recovery_required', 'origin_changed']), managed: z.boolean() }).nullable(),
});
export type FurgonetkaSlotView = z.infer<typeof furgonetkaSlotViewSchema>;

export const organizationFurgonetkaSlotViewSchema = furgonetkaSlotViewSchema.omit({ map: true, registration: true });
export type OrganizationFurgonetkaSlotView = z.infer<typeof organizationFurgonetkaSlotViewSchema>;

export const furgonetkaSettingsViewSchema = z.object({
  source: z.enum(['workspace', 'organization']),
  organizationStatus: z.enum(['active', 'suspended']).optional(),
  redirectUri: z.string().url(),
  checkoutOrigin: z.string().url().optional(),
  slots: z.object({ sandbox: furgonetkaSlotViewSchema, production: furgonetkaSlotViewSchema }),
});
export type FurgonetkaSettingsView = z.infer<typeof furgonetkaSettingsViewSchema>;

export const organizationFurgonetkaSettingsViewSchema = z.object({
  redirectUri: z.string().url(),
  slots: z.object({ sandbox: organizationFurgonetkaSlotViewSchema, production: organizationFurgonetkaSlotViewSchema }),
});
export type OrganizationFurgonetkaSettingsView = z.infer<typeof organizationFurgonetkaSettingsViewSchema>;

export const furgonetkaServiceSchema = z.object({
  serviceId: z.number().int().safe().positive(),
  companyId: furgonetkaCompanyIdSchema,
  carrierCode: furgonetkaCarrierCodeSchema,
  carrierLabel: text(128),
  owner: z.enum(['furgonetka', 'client']),
  configuration: z.object({ national_only: z.boolean().optional(), additional_services: z.object({ cod_enabled: z.boolean().optional(), insurance_set_default_override_enabled: z.boolean().optional() }).optional() }).nullable(),
});
export type FurgonetkaService = z.infer<typeof furgonetkaServiceSchema>;

export const furgonetkaEnvelopeSchema = z.object({ ciphertext: z.string(), iv: z.string(), authTag: z.string() });
export const furgonetkaGrantRedirectSchema = z.object({ redirectUri: z.string().url() });
export const furgonetkaTokensSchema = z.object({
  accessToken: z.string().regex(/^[\x21-\x7e]+$/).max(16384),
  refreshToken: z.string().regex(/^[\x21-\x7e]+$/).max(16384),
});
export const furgonetkaMapSchema = z.object({
  origin: z.string(), uuid: z.string().uuid().nullable(), envelope: furgonetkaEnvelopeSchema.nullable(),
  claimUntil: z.number().nullable(),
  companyId: furgonetkaCompanyIdSchema.nullable().optional(),
});

export type FurgonetkaTokens = z.infer<typeof furgonetkaTokensSchema>;
export type FurgonetkaApp = z.infer<typeof furgonetkaAppSchema>;
export type FurgonetkaEnvelope = z.infer<typeof furgonetkaEnvelopeSchema>;
export type FurgonetkaMap = z.infer<typeof furgonetkaMapSchema>;
export type FurgonetkaDefaults = z.infer<typeof furgonetkaDefaultsSchema>;
