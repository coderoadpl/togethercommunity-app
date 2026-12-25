import { z } from 'zod';

export const FREE_CHECKOUT_FULFILMENT_STATUSES = ['pending', 'completed', 'failed'] as const;

export const FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS = 8;

export const freeCheckoutFulfilmentStatusSchema = z.enum(FREE_CHECKOUT_FULFILMENT_STATUSES);

export type FreeCheckoutFulfilmentStatus = z.output<typeof freeCheckoutFulfilmentStatusSchema>;

export const freeCheckoutEventSchema = z.object({
  id: z.string().min(1),
  type: z.literal('checkout.session.completed'),
  objectId: z.string().min(1),
  checkoutSession: z.object({
    email: z.string().nullable(),
    paymentStatus: z.literal('no_payment_required'),
    subscriptionId: z.string().min(1).nullable(),
    paymentIntentId: z.null(),
    invoiceId: z.null(),
    amountTotalCents: z.number().int().nonnegative(),
    discountTotalCents: z.number().int().nonnegative(),
    metadata: z.object({
      tenantId: z.string().min(1),
      productId: z.string().min(1),
      priceId: z.string().min(1).nullable(),
      memberEmail: z.string().nullable(),
      language: z.string().nullable(),
      checkoutConsentCaptureId: z.string().min(1),
      couponCheckoutSessionId: z.string().min(1).nullable(),
      checkoutSnapshotId: z.string().min(1).nullable(),
      salesLinkId: z.string().min(1).nullable(),
    }).strict(),
  }).strict(),
}).strict();

export type FreeCheckoutEvent = z.output<typeof freeCheckoutEventSchema>;

export const freeCheckoutFulfilmentSchema = z.object({
  tenantId: z.string().min(1),
  eventId: z.string().min(1),
  checkoutSnapshotId: z.string().min(1).nullable(),
  event: freeCheckoutEventSchema,
  status: freeCheckoutFulfilmentStatusSchema,
  attempts: z.number().int().nonnegative(),
  nextAttemptAt: z.string().datetime().nullable(),
  lockedAt: z.string().datetime().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type FreeCheckoutFulfilment = z.output<typeof freeCheckoutFulfilmentSchema>;
