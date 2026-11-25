import { z } from 'zod';

import { stripeModeSchema } from './integration.js';

export const organizationStripeConfigureInputSchema = z.object({
  mode: stripeModeSchema,
  restrictedKey: z.string().trim().min(1),
}).strict();

export type OrganizationStripeConfigureInput = z.infer<typeof organizationStripeConfigureInputSchema>;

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
