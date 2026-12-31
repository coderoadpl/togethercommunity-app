import { z } from 'zod';

export const purchaseSmokeScenarioSchema = z.enum(['digital-course', 'parcel-courier', 'parcel-locker', 'bundle-locker']);
export type PurchaseSmokeScenario = z.infer<typeof purchaseSmokeScenarioSchema>;

export const purchaseSmokeStartSchema = z.object({
  runId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  scenario: purchaseSmokeScenarioSchema,
}).strict();
export type PurchaseSmokeStart = z.infer<typeof purchaseSmokeStartSchema>;

export const purchaseSmokeCheckoutSchema = purchaseSmokeStartSchema.extend({
  reference: z.string().uuid(),
  sessionId: z.string().startsWith('cs_test_'),
  url: z.string().url(),
  keyExpiresAt: z.string().datetime().optional(),
}).strip();
export type PurchaseSmokeCheckout = z.infer<typeof purchaseSmokeCheckoutSchema>;

export const purchaseSmokeReceiptSchema = z.object({
  eventId: z.string().min(1),
  type: z.enum(['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'charge.refunded']),
  apiVersion: z.string().nullable(),
  appliedAt: z.string().datetime(),
  refundedAmountCents: z.number().int().nonnegative().nullable(),
});
export type PurchaseSmokeReceipt = z.infer<typeof purchaseSmokeReceiptSchema>;

export const purchaseSmokeStoredReceiptSchema = purchaseSmokeReceiptSchema.extend({
  accessEvidence: z.object({ orderId: z.string(), grantId: z.string(), productId: z.string() }).optional(),
});
export type PurchaseSmokeStoredReceipt = z.infer<typeof purchaseSmokeStoredReceiptSchema>;

const purchaseSmokeOrderSchema = z.object({
  mode: z.literal('test'),
  status: z.string(),
  amountCents: z.number().int().nonnegative(),
  currency: z.string(),
  salesLinkId: z.string().nullable(),
  lines: z.array(z.object({
    productId: z.string(), productType: z.string(), quantity: z.number().int().positive(),
    grossCents: z.number().int().nonnegative(), unitPriceCents: z.number().nonnegative(),
  })),
  shipping: z.object({
    kind: z.enum(['courier', 'locker']),
    pickupPoint: z.object({ code: z.string() }).nullable(),
    addressMatches: z.boolean(), phoneMatches: z.boolean(),
  }).nullable(),
});

export const purchaseSmokeResultSchema = purchaseSmokeCheckoutSchema.omit({ url: true }).extend({
  order: purchaseSmokeOrderSchema.nullable(),
  courseAccess: z.object({
    productId: z.string(), courseId: z.string(), linkedToOrder: z.boolean(), active: z.boolean(), retainedByOtherOrder: z.boolean(),
  }).nullable(),
  paid: z.boolean(),
  refundState: z.enum(['none', 'partial', 'full']),
  refundedAmountCents: z.number().int().nonnegative(),
  receipts: z.array(purchaseSmokeReceiptSchema),
});
export type PurchaseSmokeResult = z.infer<typeof purchaseSmokeResultSchema>;

export const PURCHASE_SMOKE_DAILY_CHECKOUT_LIMIT = 40;
export const PURCHASE_SMOKE_LOCKER_CODE = 'WAW01M';
export const PURCHASE_SMOKE_PHONE = '+48500000000';

export const PURCHASE_SMOKE_BUYER_ADDRESS = {
  name: 'Purchase Test Buyer',
  line1: 'Test Street 1',
  city: 'Warsaw',
  postalCode: '00-001',
  country: 'PL',
} as const;
