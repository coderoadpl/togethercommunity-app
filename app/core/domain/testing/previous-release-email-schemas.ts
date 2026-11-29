import { z } from 'zod';

// Literal copies from the previous release 0.50.0 (def74c6b0); they must not follow this release's schemas.
export const previousReleaseEmailSchemas = (() => {
  const ERROR_CODES = [
    'unauthorized',
    'invalid_credentials',
    'forbidden',
    'banned',
    'not_found',
    'validation',
    'conflict',
    'tenant_not_found',
    'integration_not_configured',
    'integration_auth',
    'integration_unavailable',
    'unavailable',
    'rate_limited',
    'not_consented',
    'suppressed',
    'unsubscribed',
    'pending_confirmation',
    'ses_not_configured',
    'broadcasts_disabled',
    'transactional_platform_cap_reached',
    'slug_reserved',
    'invoice_exemption_basis_missing',
    'impersonation_read_only',
    'shipping_required',
    'locker_phone_invalid',
    'sold_out',
    'fulfilment_conflict',
    'delivery_correction_shipped',
    'delivery_correction_shipment_bought',
    'delivery_correction_shipment_exists',
    'delivery_correction_member_erased',
    'delivery_correction_conflict',
    'shipx_unavailable',
    'shipx_rejected',
    'feed_cursor_reset',
    'workspace_quota_exceeded',
    'organization_managed',
    'internal',
  ] as const;
  const normalizeEmail = (email: string): string => email.trim().toLowerCase();
  const isoDateTimeSchema = z.string().datetime();

  const suppressionReasonSchema = z.enum([
    'hard_bounce',
    'complaint',
    'manual',
    'unsubscribe_global',
    'erasure',
  ]);
  const suppressionSchema = z.object({
    id: z.string().min(1),
    tenantId: z.string().min(1),
    email: z.string().email().transform(normalizeEmail).nullable(),
    emailHmac: z.string().min(1),
    reason: suppressionReasonSchema,
    sourceRef: z.string().nullable(),
    meta: z.unknown().nullable().default(null),
    createdAt: isoDateTimeSchema,
    liftedAt: isoDateTimeSchema.nullable(),
    liftedBy: z.string().nullable(),
  });

  const emailEventMailKindSchema = z.enum(['transactional', 'marketing']);
  const baseEmailEventSchema = z.object({
    id: z.string().min(1),
    tenantId: z.string().min(1),
    mailKind: emailEventMailKindSchema,
    refId: z.string().min(1),
    occurredAt: z.string().datetime(),
    createdAt: z.string().datetime(),
  });
  const emailEventSchema = z.discriminatedUnion('type', [
    baseEmailEventSchema.extend({ type: z.literal('queued'), meta: z.record(z.unknown()).nullable() }),
    baseEmailEventSchema.extend({ type: z.literal('claimed'), meta: z.record(z.unknown()).nullable() }),
    baseEmailEventSchema.extend({ type: z.literal('rendered'), meta: z.record(z.unknown()).nullable() }),
    baseEmailEventSchema.extend({
      type: z.literal('accepted'),
      meta: z.object({ sesMessageId: z.string().min(1) }).passthrough(),
    }),
    baseEmailEventSchema.extend({ type: z.literal('delivered'), meta: z.record(z.unknown()).nullable() }),
    baseEmailEventSchema.extend({ type: z.literal('opened'), meta: z.record(z.unknown()).nullable() }),
    baseEmailEventSchema.extend({
      type: z.literal('clicked'),
      meta: z.object({
        linkUrl: z.string().min(1),
        rawProviderPayload: z.unknown().optional(),
      }).passthrough(),
    }),
    baseEmailEventSchema.extend({
      type: z.literal('bounced'),
      meta: z.object({
        classification: z.string().min(1),
        rawProviderPayload: z.unknown(),
      }).passthrough(),
    }),
    baseEmailEventSchema.extend({ type: z.literal('complained'), meta: z.record(z.unknown()).nullable() }),
    baseEmailEventSchema.extend({
      type: z.literal('skipped'),
      meta: z.object({ reason: z.string().min(1) }).passthrough(),
    }),
    baseEmailEventSchema.extend({
      type: z.literal('failed'),
      meta: z.object({ error: z.string().min(1) }).passthrough(),
    }),
    baseEmailEventSchema.extend({ type: z.literal('retried'), meta: z.record(z.unknown()).nullable() }),
    baseEmailEventSchema.extend({ type: z.literal('uncertain'), meta: z.object({ error: z.string().min(1) }).passthrough() }),
    baseEmailEventSchema.extend({ type: z.literal('suppressed_written'), meta: z.record(z.unknown()).nullable() }),
    baseEmailEventSchema.extend({ type: z.literal('unsubscribed'), meta: z.record(z.unknown()).nullable() }),
  ]);

  const emailSendSourceKindSchema = z.enum([
    'auth-magic-link',
    'auth-password-reset',
    'auth-email-verification',
    'welcome-sign-in',
    'reset-password',
    'verify-email',
    'magic-link',
    'thread-reply',
    'lesson-question',
    'space-post',
    'direct-message',
    'space-event',
    'subscription-payment-failed',
    'subscription-ended',
    'order-shipped',
    'support-message',
    'member-erasure-request',
    'reputation-alert',
    'stock-low',
    'order-out-of-stock',
    'order-refund-alert',
    'order-sold-out-refund',
    'marketing-consent-confirmation',
    'm2m-transactional',
    'marketing-campaign',
  ]);
  const emailSendStatusSchema = z.enum([
    'queued',
    'pending',
    'sending',
    'sent',
    'failed',
    'skipped',
  ]);
  const emailDeliveryStatusSchema = z.enum(['delivered', 'bounced', 'complained']);
  const transactionalEmailTransportSchema = z.enum(['tenant-ses', 'smtp', 'resend', 'platform']);
  const emailSendProjectionSchema = z.object({
    id: z.string().min(1),
    tenantId: z.string().min(1),
    kind: emailEventMailKindSchema,
    recipient: z.string().transform(normalizeEmail),
    subject: z.string().min(1),
    subjectRedacted: z.literal(true).optional(),
    sourceKind: emailSendSourceKindSchema,
    source: z.string().min(1),
    sourceApp: z.string().min(1).nullable(),
    status: emailSendStatusSchema,
    skipReason: z.string().nullable(),
    failureCode: z.enum(ERROR_CODES).nullable(),
    failureMessage: z.string().nullable(),
    deliveryStatus: emailDeliveryStatusSchema.nullable(),
    deliveryOccurredAt: z.string().datetime().nullable(),
    campaignId: z.string().nullable(),
    campaignName: z.string().nullable(),
    contactId: z.string().nullable().optional(),
    audienceSnapshotId: z.string().nullable().optional(),
    sesMessageId: z.string().nullable(),
    transport: transactionalEmailTransportSchema,
    createdAt: z.string().datetime(),
    sentAt: z.string().datetime().nullable(),
  });

  const m2mTransactionalMessageStatusOutputSchema = z.object({
    send: emailSendProjectionSchema,
    events: z.array(emailEventSchema),
  });
  const marketingSuppressionsOutputSchema = z.object({ suppressions: z.array(suppressionSchema), nextCursor: z.string().nullable() });
  const emailSendDetailOutputSchema = z.object({
    send: emailSendProjectionSchema,
    events: z.array(emailEventSchema),
  });
  return {
    suppressionSchema, emailEventSchema, emailSendProjectionSchema,
    m2mTransactionalMessageStatusOutputSchema, marketingSuppressionsOutputSchema, emailSendDetailOutputSchema,
  };
})();

export type PreviousReleaseSuppressionInput = z.input<typeof previousReleaseEmailSchemas.suppressionSchema>;
