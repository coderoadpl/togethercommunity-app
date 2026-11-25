import { z } from 'zod';

import { stripeModeSchema } from './integration.js';

export const organizationStripeConfigureInputSchema = z.object({
  mode: stripeModeSchema,
  restrictedKey: z.string().trim().min(1),
}).strict();

export type OrganizationStripeConfigureInput = z.infer<typeof organizationStripeConfigureInputSchema>;

export const organizationStripeErrorDetailsSchema = z.object({
  reason: z.enum(['configuration_changed', 'provider_account_mismatch', 'config_inherited', 'stripe_permissions_missing']),
});

export const organizationStripeEndpointSchema = z.object({
  organizationId: z.string().min(1),
  mode: stripeModeSchema,
  endpointId: z.string().min(1),
  ciphertext: z.string(),
  iv: z.string(),
  authTag: z.string(),
  previousCiphertext: z.string().nullable(),
  previousIv: z.string().nullable(),
  previousAuthTag: z.string().nullable(),
  previousExpiresAt: z.string().datetime().nullable(),
  apiVersion: z.string().min(1),
  updatedAt: z.string().datetime(),
  updatedByUserId: z.string().min(1),
});

export type OrganizationStripeEndpoint = z.infer<typeof organizationStripeEndpointSchema>;

export const organizationStripeModeStatusSchema = z.object({
  mode: stripeModeSchema,
  maskedKeyPreview: z.string().nullable(),
  endpointConfigured: z.boolean(),
  apiVersion: z.string().nullable(),
  updatedAt: z.string().datetime().nullable(),
}).strict();

export type OrganizationStripeModeStatus = z.infer<typeof organizationStripeModeStatusSchema>;

export const organizationStripeStatusSchema = z.object({
  modes: z.array(organizationStripeModeStatusSchema),
}).strict();

const metadataContainerSchema = z.record(z.string(), z.unknown());

export const organizationStripeMetadataTenantIds = (object: unknown): string[] => {
  const pending: unknown[] = [object];
  const ids = new Set<string>();
  while (pending.length > 0) {
    const value = pending.pop();
    if (Array.isArray(value)) {
      for (const nested of value) pending.push(nested);
      continue;
    }
    const container = metadataContainerSchema.safeParse(value);
    if (!container.success) continue;
    const metadata = metadataContainerSchema.safeParse(container.data['metadata']);
    if (metadata.success && typeof metadata.data['tenantId'] === 'string') ids.add(metadata.data['tenantId']);
    for (const nested of Object.values(container.data)) pending.push(nested);
  }
  return [...ids];
};
