import { z } from 'zod';

export const integrationProviderSchema = z.enum(['storage', 'email', 'payment']);

export type IntegrationProvider = z.infer<typeof integrationProviderSchema>;

export const emailIntegrationTransportSchema = z.enum(['smtp', 'ses', 'resend']);

export type EmailIntegrationTransport = z.infer<typeof emailIntegrationTransportSchema>;

export const stripeModeSchema = z.enum(['test', 'live']);

export type StripeMode = z.infer<typeof stripeModeSchema>;

export const stripeModeFromKey = (restrictedKey: string): StripeMode | null => {
  if (restrictedKey.startsWith('rk_test_')) return 'test';
  if (restrictedKey.startsWith('rk_live_')) return 'live';
  return null;
};

export const stripePublishableKeyMode = (publishableKey: string): StripeMode | null => {
  if (/^pk_test_[A-Za-z0-9_]+$/u.test(publishableKey)) return 'test';
  if (/^pk_live_[A-Za-z0-9_]+$/u.test(publishableKey)) return 'live';
  return null;
};

// A stored key may carry no recognisable prefix, so only a positively
// identified opposite mode counts as a conflict when the key is read back.
export const stripeKeyModeConflicts = (restrictedKey: string, mode: StripeMode): boolean => {
  const detected = stripeModeFromKey(restrictedKey);
  return detected !== null && detected !== mode;
};

export const configureStripeInputSchema = z.object({
  mode: stripeModeSchema.default('live'),
  restrictedKey: z.string().trim().min(1),
  publishableKey: z.string().trim().min(1).max(255).optional(),
});

export type ConfigureStripeInput = z.input<typeof configureStripeInputSchema>;

const providerDiagnosticCodeSchema = z.enum([
  'storage.available',
  'email.available',
  'payment.available',
]);

export type ProviderDiagnosticCode = z.infer<typeof providerDiagnosticCodeSchema>;

export const providerDiagnosticSchema = z.object({
  code: providerDiagnosticCodeSchema,
  message: z.string().min(1),
  details: z.object({ transport: z.string().min(1) }).optional(),
  signedResponseOverrides: z.enum(['honoured', 'ignored', 'refused']).optional(),
});

export type ProviderDiagnostic = z.infer<typeof providerDiagnosticSchema>;

export const stripeTestSessionEncryptedSchema = z.object({ ciphertext: z.string(), iv: z.string(), authTag: z.string() });
export const stripeTestSessionPayloadSchema = z.object({ userId: z.string(), tenantId: z.string(), expiresAt: z.number() });

export const stripeProbePermissionsInputSchema = z.object({ mode: stripeModeSchema });
export type StripeProbePermissionsInput = z.infer<typeof stripeProbePermissionsInputSchema>;

const stripePermissionCheckSchema = z.object({
  resource: z.enum(['Webhook Endpoints', 'Subscriptions', 'Coupons', 'Promotion Codes', 'Checkout Sessions', 'Charges and Refunds', 'Invoices']),
  permission: z.enum(['write', 'read']),
  status: z.enum(['ok', 'missing', 'error']),
  reason: z.enum(['coupon-probe-failed']).optional(),
  detail: z.string().optional(),
});
export type StripePermissionCheck = z.infer<typeof stripePermissionCheckSchema>;

export const stripeProbePermissionsOutputSchema = z.object({
  mode: stripeModeSchema,
  checks: z.array(stripePermissionCheckSchema),
  allOk: z.boolean(),
  checkedAt: z.string().datetime(),
});
export type StripeProbePermissionsOutput = z.infer<typeof stripeProbePermissionsOutputSchema>;
