import { z } from 'zod';

const blankText = z.string().regex(/^\s*$/);

export const repairInstantSchema = z.string().datetime({ offset: true });

export const storedOrderBillingSchema = z.object({
  nip: z.string().nullable().optional(),
  companyName: z.string().optional(),
  address: z.string().optional(),
  postalCode: z.string().optional(),
  city: z.string().optional(),
  country: z.string().optional(),
}).strict();

export type StoredOrderBilling = z.output<typeof storedOrderBillingSchema>;

export const placeholderOrderBillingSchema = z.object({
  nip: z.union([z.null(), blankText]).optional(),
  companyName: z.string(),
  address: blankText,
  postalCode: blankText,
  city: blankText,
  country: z.string(),
}).strict();

export const stripeCheckoutSessionBillingSchema = z.object({
  id: z.string(),
  metadata: z.record(z.string()),
  customer_details: z.object({ tax_ids: z.array(z.unknown()) }).passthrough(),
});
