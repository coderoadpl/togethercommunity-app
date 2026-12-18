import { z } from 'zod';

import type { StripeMode } from './integration.js';

export const PAYMENT_CONFIG_GROUPS = ['payments_live', 'payments_test'] as const;

// The window must outlast a single checkout's provider calls, including retries and cleanup.
export const CHECKOUT_IN_FLIGHT_WINDOW_MINUTES = 60;
export const PAYMENT_SOURCE_WEBHOOK_GRACE_MINUTES = 60;

const paymentConfigGroupSchema = z.enum(PAYMENT_CONFIG_GROUPS);

export type PaymentConfigGroup = z.infer<typeof paymentConfigGroupSchema>;

export const stripeModeOfPaymentGroup = (group: PaymentConfigGroup): StripeMode =>
  group === 'payments_test' ? 'test' : 'live';

export const paymentGroupOfStripeMode = (mode: StripeMode): PaymentConfigGroup =>
  mode === 'test' ? 'payments_test' : 'payments_live';

const paymentSourceSchema = z.enum(['organization', 'workspace']);

export const paymentSourceWebhookSwitchSchema = z.object({
  to: paymentSourceSchema,
  sameAccountProof: z.boolean(),
  credentialDigest: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
});

export type PaymentSourceChoice = z.infer<typeof paymentSourceSchema>;

export const organizationWorkspacePaymentSourceInputSchema = z.object({
  group: paymentConfigGroupSchema,
  source: paymentSourceSchema,
}).strict();

export type OrganizationWorkspacePaymentSourceInput = z.infer<typeof organizationWorkspacePaymentSourceInputSchema>;

export const workspacePaymentSourceInputSchema = z.object({
  group: paymentConfigGroupSchema,
  source: z.literal('workspace'),
}).strict();

export type WorkspacePaymentSourceInput = z.infer<typeof workspacePaymentSourceInputSchema>;

export const paymentSourceChangeSchema = z.object({ changed: z.boolean() }).strict();

export type PaymentSourceChange = z.infer<typeof paymentSourceChangeSchema>;

const workspacePaymentSourceSchema = z.object({
  group: paymentConfigGroupSchema,
  source: paymentSourceSchema,
  workspaceConfigured: z.boolean(),
  effectiveConfigured: z.boolean(),
}).strict();

export const workspacePaymentSourcesSchema = z.object({
  organization: z.object({ slug: z.string(), name: z.string() }).strict().nullable(),
  payments: z.array(workspacePaymentSourceSchema),
}).strict();

export type WorkspacePaymentSources = z.infer<typeof workspacePaymentSourcesSchema>;

export const paymentSourceErrorDetailsSchema = z.object({
  reason: z.enum([
    'configuration_changed',
    'provider_account_mismatch',
    'organization_payments_unconfigured',
    'workspace_payments_unconfigured',
    'provider_objects_present',
    'checkout_in_progress',
  ]),
});

export type PaymentSourceRefusalReason = z.infer<typeof paymentSourceErrorDetailsSchema>['reason'];
