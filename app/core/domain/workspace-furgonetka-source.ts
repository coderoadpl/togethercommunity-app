import { z } from 'zod';

import { furgonetkaCompanyIdSchema, furgonetkaDefaultsSchema } from './furgonetka.js';
import { configSourceSchema, type ConfigSource } from './organization.js';

export const FURGONETKA_CONFIG_GROUP = 'shipping_furgonetka' as const;

export const organizationWorkspaceFurgonetkaSourceInputSchema = z.object({
  group: z.literal(FURGONETKA_CONFIG_GROUP),
  source: configSourceSchema,
}).strict();

export type OrganizationWorkspaceFurgonetkaSourceInput = z.infer<typeof organizationWorkspaceFurgonetkaSourceInputSchema>;

export const workspaceFurgonetkaSourceInputSchema = z.object({
  group: z.literal(FURGONETKA_CONFIG_GROUP),
  source: z.literal('workspace'),
}).strict();

export type WorkspaceFurgonetkaSourceInput = z.infer<typeof workspaceFurgonetkaSourceInputSchema>;

export const furgonetkaSourceChangeSchema = z.object({ changed: z.boolean() }).strict();

export type FurgonetkaSourceChange = z.infer<typeof furgonetkaSourceChangeSchema>;

export const FURGONETKA_SOURCE_REFUSAL_REASONS = ['organization_furgonetka_unconfigured', 'configuration_changed'] as const;

export const furgonetkaSourceErrorDetailsSchema = z.object({ reason: z.enum(FURGONETKA_SOURCE_REFUSAL_REASONS) });

export type FurgonetkaSourceRefusalReason = z.infer<typeof furgonetkaSourceErrorDetailsSchema>['reason'];

export type FurgonetkaSourceChoice = ConfigSource;

export interface OrganizationFurgonetkaSlotState {
  hasApp: boolean;
  hasGrant: boolean;
  companyId: number | null;
  reconnectRequired: boolean;
  refreshClaimUntil: number | null;
  defaults: unknown;
}

export interface OrganizationFurgonetkaState {
  status: 'active' | 'suspended';
  nowMs: number;
  slots: readonly OrganizationFurgonetkaSlotState[];
}

export const organizationFurgonetkaSlotReady = (
  slot: OrganizationFurgonetkaSlotState,
  nowMs: number,
): boolean =>
  slot.hasApp
  && slot.hasGrant
  && furgonetkaCompanyIdSchema.safeParse(slot.companyId).success
  && !slot.reconnectRequired
  && (slot.refreshClaimUntil === null || slot.refreshClaimUntil > nowMs)
  && furgonetkaDefaultsSchema.safeParse(slot.defaults).success;

export const organizationFurgonetkaReady = (organization: OrganizationFurgonetkaState): boolean =>
  organization.status === 'active'
  && organization.slots.some((slot) => organizationFurgonetkaSlotReady(slot, organization.nowMs));
