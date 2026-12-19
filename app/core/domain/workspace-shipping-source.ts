import { z } from 'zod';

import { configSourceSchema, type ConfigSource } from './organization.js';
import {
  SHIPX_SLOT_SECRET_KEYS,
  shipxSenderSchema,
  shipxStoredOrganizationIdSchema,
  shipxStoredTokenSchema,
  type ShipxEnvironment,
} from './shipx.js';

export const SHIPPING_CONFIG_GROUP = 'shipping_carrier' as const;

export const organizationWorkspaceShippingSourceInputSchema = z.object({
  group: z.literal(SHIPPING_CONFIG_GROUP),
  source: configSourceSchema,
}).strict();

export type OrganizationWorkspaceShippingSourceInput = z.infer<typeof organizationWorkspaceShippingSourceInputSchema>;

export const workspaceShippingSourceInputSchema = z.object({
  group: z.literal(SHIPPING_CONFIG_GROUP),
  source: z.literal('workspace'),
}).strict();

export type WorkspaceShippingSourceInput = z.infer<typeof workspaceShippingSourceInputSchema>;

export const shippingSourceChangeSchema = z.object({ changed: z.boolean() }).strict();

export type ShippingSourceChange = z.infer<typeof shippingSourceChangeSchema>;

export const SHIPPING_SOURCE_REFUSAL_REASONS = ['organization_shipping_unconfigured', 'configuration_changed'] as const;

export const shippingSourceErrorDetailsSchema = z.object({ reason: z.enum(SHIPPING_SOURCE_REFUSAL_REASONS) });

export type ShippingSourceRefusalReason = z.infer<typeof shippingSourceErrorDetailsSchema>['reason'];

export type ShippingSourceChoice = ConfigSource;

export interface OrganizationShippingState {
  status: 'active' | 'suspended';
  shipxEnvironment: ShipxEnvironment;
  shipxSender: unknown;
  secrets: Readonly<Partial<Record<string, string>>>;
}

export const organizationShippingReady = (organization: OrganizationShippingState): boolean => {
  const keys = SHIPX_SLOT_SECRET_KEYS[organization.shipxEnvironment];
  return organization.status === 'active'
    && shipxSenderSchema.safeParse(organization.shipxSender).success
    && shipxStoredOrganizationIdSchema.safeParse(organization.secrets[keys.organizationId]).success
    && shipxStoredTokenSchema.safeParse(organization.secrets[keys.token]).success;
};
