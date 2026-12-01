import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { normalizeEmail } from './email.js';
import { emailOutboxPayloadSchema, prerenderedTransactionalPayload } from './email-outbox.js';
import { campaignSendSchema } from './marketing-email.js';
import { memberEventSchema } from './member-event.js';

import { DEFAULT_LANGUAGE } from './language.js';
import { ORDER_REFUND_ALERTS } from './order-refund-job.js';
import { currencySchema } from './product.js';
import { SOCIAL_LINKS_MAX_COUNT, tenantSocialLinkSchema } from './tenant.js';
import { orderShippedEmailDetailsSchema, purchaseEmailDetailsSchema, welcomeSignInProductTypeSchema } from './transactional-email.js';

const brandingSchema = z.object({
  logoUrl: z.string().url().nullable(),
  accentColor: z.string().nullable(),
  socialLinks: z.array(tenantSocialLinkSchema).max(SOCIAL_LINKS_MAX_COUNT).optional(),
});

const M2M_SUBJECT_MAX_LENGTH = 200;

const m2mTransactionalMessageFields = {
  to: z.string().email(),
  subject: z.string().trim().min(1).max(M2M_SUBJECT_MAX_LENGTH),
  html: z.string().min(1).max(1_000_000).optional(),
  text: z.string().min(1).max(500_000).optional(),
  replyTo: z.string().email().optional(),
  idempotencyKey: z.string().trim().min(1).max(200),
};

const m2mTransactionalPayloadSchema = z.object({
  kind: z.literal('m2m-transactional'),
  subject: m2mTransactionalMessageFields.subject,
  html: m2mTransactionalMessageFields.html,
  text: m2mTransactionalMessageFields.text,
  replyTo: m2mTransactionalMessageFields.replyTo,
}).strict();

const previousOutboxPayloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('auth-magic-link') }).strict(),
  z.object({ kind: z.literal('auth-password-reset') }).strict(),
  z.object({ kind: z.literal('auth-email-verification') }).strict(),
  z.object({ kind: z.literal('welcome-sign-in'), language: z.string(), tenantName: z.string(), actionUrl: z.string().url(), productType: welcomeSignInProductTypeSchema.default('course'), purchase: purchaseEmailDetailsSchema.optional(), branding: brandingSchema.optional() }),
  z.object({ kind: z.literal('reset-password'), language: z.string(), actionUrl: z.string().url() }),
  z.object({ kind: z.literal('verify-email'), language: z.string(), actionUrl: z.string().url() }),
  z.object({ kind: z.literal('magic-link'), language: z.string(), tenantName: z.string(), url: z.string().url(), branding: brandingSchema.optional() }),
  z.object({ kind: z.literal('thread-reply'), language: z.string(), tenantName: z.string(), lessonName: z.string(), authorDisplay: z.string(), snippet: z.string(), url: z.string().url() }),
  z.object({ kind: z.literal('lesson-question'), language: z.string(), tenantName: z.string(), lessonName: z.string(), authorDisplay: z.string(), snippet: z.string(), url: z.string().url() }),
  z.object({ kind: z.literal('space-post'), language: z.string(), tenantName: z.string(), spaceName: z.string(), authorDisplay: z.string(), snippet: z.string(), url: z.string().url() }),
  z.object({ kind: z.literal('direct-message'), language: z.string(), tenantName: z.string(), senderDisplay: z.string(), snippet: z.string(), url: z.string().url() }),
  z.object({ kind: z.literal('space-event'), language: z.string(), tenantName: z.string(), spaceName: z.string(), authorDisplay: z.string(), snippet: z.string(), url: z.string().url() }),
  z.object({ kind: z.literal('subscription-payment-failed'), language: z.string(), tenantName: z.string(), productTitle: z.string(), accessEndsAt: z.string().datetime(), billingPortalUrl: z.string().url().nullable(), contactUrl: z.string().url().nullable().optional(), workspaceUrl: z.string().url().nullable().optional(), branding: brandingSchema.optional() }),
  z.object({ kind: z.literal('subscription-ended'), language: z.string(), tenantName: z.string(), productTitle: z.string(), accessEndsAt: z.string().datetime(), offerUrl: z.string().url(), branding: brandingSchema.optional() }),
  z.object({ kind: z.literal('order-shipped'), language: z.string(), tenantName: z.string(), shipment: orderShippedEmailDetailsSchema, branding: brandingSchema.optional() }),
  z.object({ kind: z.literal('support-message'), language: z.string(), tenantName: z.string(), memberEmail: z.string().email(), memberDisplay: z.string(), subject: z.string(), body: z.string(), branding: brandingSchema.optional() }),
  z.object({ kind: z.literal('member-erasure-request'), language: z.string(), tenantName: z.string(), memberEmail: z.string().email(), requestedAt: z.string().datetime(), dueAt: z.string().datetime(), panelUrl: z.string().url() }),
  z.object({ kind: z.literal('reputation-alert'), language: z.string(), tenantName: z.string(), status: z.enum(['warn', 'critical']), hardBounceRate: z.number().nonnegative().nullable(), complaintRate: z.number().nonnegative().nullable(), windowStart: z.string().datetime(), windowEnd: z.string().datetime(), dashboardUrl: z.string().url() }),
  z.object({ kind: z.literal('order-out-of-stock'), language: z.string(), tenantName: z.string(), orderId: z.string().min(1), buyerEmail: z.string().email(), amountCents: z.number().int().nonnegative(), currency: currencySchema, productTitles: z.array(z.string()).min(1), orderUrl: z.string().url() }),
  z.object({ kind: z.literal('order-sold-out-refund'), language: z.string(), tenantName: z.string(), orderId: z.string().min(1), amountCents: z.number().int().nonnegative(), currency: currencySchema, productTitles: z.array(z.string()).min(1), shopUrl: z.string().url(), branding: brandingSchema.optional() }),
  z.object({ kind: z.literal('order-refund-alert'), language: z.string(), tenantName: z.string(), alert: z.enum(ORDER_REFUND_ALERTS), orderId: z.string().min(1), amountCents: z.number().int().nonnegative(), currency: currencySchema, error: z.string(), orderUrl: z.string().url() }),
  z.object({ kind: z.literal('stock-low'), language: z.string(), tenantName: z.string(), productTitle: z.string(), available: z.number().int().nonnegative(), threshold: z.number().int().nonnegative().nullable(), oversold: z.boolean(), studioUrl: z.string().url() }),
  z.object({ kind: z.literal('marketing-consent-confirmation'), language: z.string().default(DEFAULT_LANGUAGE), wording: z.string().min(1), confirmationUrl: z.string().url() }),
  m2mTransactionalPayloadSchema,
]);

const isoDateTimeSchema = z.string().datetime();
const marketingAudienceSkipReasonSchema = z.enum(['suppressed', 'unsubscribed', 'not_consented', 'pending_confirmation', 'contact_archived', 'contact_address_changed']);

const previousCampaignSendSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1).nullable().optional(),
  contactId: z.string().nullable().optional(),
  audienceSnapshotId: z.string().nullable().optional(),
  tenantId: z.string().min(1),
  campaignId: z.string().nullable(),
  source: z.enum(['broadcast', 'api']),
  memberId: z.string().nullable(),
  email: z.string().email().transform(normalizeEmail),
  subject: z.string().min(1),
  consentRowId: z.string().min(1).nullable(),
  unsubscribeTokenId: z.string().nullable(),
  status: z.enum(['pending', 'sending', 'sent', 'failed', 'skipped']),
  skipReason: marketingAudienceSkipReasonSchema.nullable(),
  sesMessageId: z.string().nullable(),
  deliveryStatus: z.enum(['delivered', 'bounced', 'complained']).nullable(),
  deliveryOccurredAt: isoDateTimeSchema.nullable(),
  idempotencySource: z.string().nullable(),
  renderedBodyPurgedAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
  sentAt: isoDateTimeSchema.nullable(),
});

const previousEmailSentSchema = z.object({
    sendId: z.string().min(1),
    mailKind: z.enum(['transactional', 'marketing']),
    subject: z.string().min(1),
    source: z.string().min(1),
    transport: z.enum(['tenant-ses', 'smtp', 'resend', 'platform']),
  }).strict();

const at = '2026-11-28T00:00:00.000Z';

describe('send ownership wire compatibility', () => {
  it('keeps payload kinds and does not put ownership in strict transactional payloads', () => {
    expect(emailOutboxPayloadSchema.options.map((schema) => schema.shape.kind.value))
      .toEqual(previousOutboxPayloadSchema.options.map((schema) => schema.shape.kind.value));
    const payload = prerenderedTransactionalPayload({ subject: 'Your receipt', html: '<p>Receipt</p>', text: 'Receipt' });
    expect(previousOutboxPayloadSchema.parse(payload)).toEqual(payload);
    expect(previousOutboxPayloadSchema.safeParse({ ...payload, ownerMemberId: 'buyer' }).success).toBe(false);
    const integration = emailOutboxPayloadSchema.parse({ kind: 'm2m-transactional', subject: 'Welcome', text: 'Welcome', replyTo: 'reply@example.org' });
    expect(previousOutboxPayloadSchema.parse(integration)).toEqual(integration);
  });

  it('preserves the campaign send schema and the strict five-key sent event payload', () => {
    const campaign = {
      id: 'send', tenantId: 'workspace', campaignId: null, source: 'api', memberId: null, email: 'member@example.org',
      subject: 'Update', consentRowId: null, unsubscribeTokenId: null, status: 'sent', skipReason: null, sesMessageId: null,
      deliveryStatus: null, deliveryOccurredAt: null, idempotencySource: null, renderedBodyPurgedAt: null, createdAt: at, sentAt: at,
    };
    expect(previousCampaignSendSchema.parse(campaignSendSchema.parse(campaign))).toEqual(campaign);
    const payload = { sendId: 'send', mailKind: 'marketing', subject: 'Update', source: 'api', transport: 'tenant-ses' };
    const event = memberEventSchema.parse({ id: 'event', tenantId: 'workspace', memberId: 'buyer', type: 'email-sent', payload, occurredAt: at });
    expect(previousEmailSentSchema.parse(event.payload)).toEqual(payload);
    expect(previousEmailSentSchema.safeParse({ ...event.payload, ownerMemberId: 'buyer' }).success).toBe(false);
  });
});
