import { z } from 'zod';

export const tenantSecretKeySchema = z.enum([
  'analyticsMetaCapiAccessToken',
  'stripe.restrictedKey',
  'stripe.publishableKey',
  'stripe.webhookSecret',
  'stripe.webhookEndpointId',
  'stripe.testRestrictedKey',
  'stripe.testPublishableKey',
  'stripe.testWebhookSecret',
  'stripe.testWebhookEndpointId',
  'stripe.testLastEventAt',
  'bunny.apiKey',
  'bunny.securityKey',
  's3.accessKeyId',
  's3.secretAccessKey',
  's3.configuration',
  'telemetry.mongodb',
  'ses.accessKeyId',
  'ses.secretAccessKey',
  'ses.region',
  'smtp.host',
  'smtp.port',
  'smtp.user',
  'smtp.password',
  'smtp.secure',
  'resend.apiKey',
  'ifirma.invoiceApiKey',
  'ifirma.username',
  'ksef.token',
  'ksef.contextNip',
  'ksef.test.token',
  'ksef.test.contextNip',
  'shipx.organizationId',
  'shipx.token',
  'shipx.sandbox.organizationId',
  'shipx.sandbox.token',
  'shipx.production.organizationId',
  'shipx.production.token',
  'shipx.sandbox.webhookSecret',
  'shipx.production.webhookSecret',
  'furgonetka.sandbox.clientId',
  'furgonetka.sandbox.clientSecret',
  'furgonetka.production.clientId',
  'furgonetka.production.clientSecret',
]);

export type TenantSecretKey = z.infer<typeof tenantSecretKeySchema>;

export const tenantSecretSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  key: tenantSecretKeySchema,
  ciphertext: z.string(),
  iv: z.string(),
  authTag: z.string(),
  maskedPreview: z.string(),
  updatedAt: z.string().datetime(),
});

export type TenantSecret = z.infer<typeof tenantSecretSchema>;

export const tenantSecretMaskedSchema = tenantSecretSchema.pick({
  key: true,
  maskedPreview: true,
  updatedAt: true,
});

export type TenantSecretMasked = z.infer<typeof tenantSecretMaskedSchema>;

const storageSecretFlowMessage =
  'Storage credentials are stored by the storage configuration flow (POST /api/integrations/storage/configure), which probes the connection before saving';

const telemetrySecretFlowMessage =
  'Telemetry credentials are stored by the telemetry connect flow (POST /api/integrations/telemetry/connect), which probes the store before saving';

export const setTenantSecretInputSchema = z.object({
  key: tenantSecretKeySchema
    .refine((key) => !key.startsWith('s3.'), storageSecretFlowMessage)
    .refine((key) => key !== 'telemetry.mongodb', telemetrySecretFlowMessage)
    .refine((key) => !key.startsWith('furgonetka.'), 'Use the Furgonetka configuration flow'),
  value: z.string().trim().min(1),
});

export type SetTenantSecretInput = z.input<typeof setTenantSecretInputSchema>;
