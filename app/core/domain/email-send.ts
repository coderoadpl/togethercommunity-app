import { z } from 'zod';

import { emailEventMailKindSchema } from './email-event.js';
import { ERROR_CODES } from './errors.js';
import { normalizeEmail } from './email.js';
import { storableText } from './storable-text.js';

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

export const EMAIL_SEND_SOURCE_KINDS = emailSendSourceKindSchema.options;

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

const emailSendCursorSchema = z.string().min(1).superRefine((value, ctx) => {
  const parts = value.split('~');
  try {
    if (
      parts.length !== 3
      || !emailEventMailKindSchema.safeParse(parts[1]).success
      || !z.string().datetime().safeParse(decodeURIComponent(parts[0] ?? '')).success
      || decodeURIComponent(parts[2] ?? '').length === 0
      || !storableText(decodeURIComponent(value))
    ) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid e-mail send cursor' });
    }
  } catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid e-mail send cursor' });
  }
});

export const emailSendProjectionSchema = z.object({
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

export const emailSendListQuerySchema = z.object({
  kind: emailEventMailKindSchema.optional(),
  status: emailSendStatusSchema.optional(),
  deliveryStatus: emailDeliveryStatusSchema.optional(),
  transport: transactionalEmailTransportSchema.optional(),
  campaignId: z.string().min(1).optional(),
  contactId: z.string().min(1).optional(),
  runId: z.string().min(1).optional(),
  sourceApp: z.string().trim().min(1).max(120).optional(),
  recipient: z.string().trim().min(1).max(320).transform(normalizeEmail).optional(),
  search: z.string().trim().min(1).max(200).optional(),
  cursor: emailSendCursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const emailSendPersonContextSchema = z.object({
  contactId: z.string().trim().min(1).optional(),
  memberId: z.string().trim().min(1).optional(),
}).refine(({ contactId, memberId }) => contactId === undefined || memberId === undefined, {
  message: 'Choose either a contact or a member',
});

export const emailSendExportQuerySchema = emailSendListQuerySchema
  .omit({ cursor: true, limit: true })
  .extend({ format: z.literal('csv') });

export const emailSendExportFileSchema = z.object({
  filename: z.string().min(1),
  mimeType: z.string().min(1),
  content: z.string(),
});

export type EmailSendStatus = z.output<typeof emailSendStatusSchema>;
export type EmailDeliveryStatus = z.output<typeof emailDeliveryStatusSchema>;
export type TransactionalEmailTransport = z.output<typeof transactionalEmailTransportSchema>;
export type EmailSendSourceKind = z.output<typeof emailSendSourceKindSchema>;
export type EmailSendProjection = z.output<typeof emailSendProjectionSchema>;
export type EmailSendListQuery = z.output<typeof emailSendListQuerySchema>;
export type EmailSendExportFile = z.output<typeof emailSendExportFileSchema>;
export type EmailSendPersonContext = z.output<typeof emailSendPersonContextSchema>;
