import { z } from 'zod';

import { normalizeEmail } from './email.js';

export const MAX_MEMBER_CREATION_PRODUCTS = 100;

export const memberCreateInputSchema = z.strictObject({
  email: z.string().transform(normalizeEmail).pipe(z.string().email().max(254)),
  displayName: z.string().trim().min(1).max(200).optional(),
  productIds: z.array(z.string().min(1)).max(MAX_MEMBER_CREATION_PRODUCTS)
    .refine((ids) => new Set(ids).size === ids.length, 'Product IDs must be unique')
    .optional(),
});

export type MemberCreateInput = z.input<typeof memberCreateInputSchema>;
