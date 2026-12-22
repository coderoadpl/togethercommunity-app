import { z } from 'zod';

import { normalizeEmail } from './email.js';

export const MAX_MEMBER_EMAIL_REASSIGNMENT_REASON_LENGTH = 500;

export type MemberEmailReassignmentMode = 'change' | 'transfer';

export const MEMBER_EMAIL_REASSIGNMENT_REFUSALS = [
  'unchanged',
  'self',
  'staff',
  'erased',
  'subscription',
  'nothing_to_transfer',
  'recipient_access',
  'recipient_subscription',
  'recipient_live_record',
] as const;

export type MemberEmailReassignmentRefusal = (typeof MEMBER_EMAIL_REASSIGNMENT_REFUSALS)[number];

const reasonSchema = z
  .string()
  .trim()
  .max(MAX_MEMBER_EMAIL_REASSIGNMENT_REASON_LENGTH)
  .refine((reason) => !reason.includes('@'), { message: 'reason_contains_address' })
  .transform((reason) => (reason === '' ? null : reason));

export const memberEmailReassignmentInputSchema = z.strictObject({
  memberId: z.string().min(1),
  email: z.string().transform(normalizeEmail).pipe(z.string().email().max(254)),
  reason: reasonSchema.optional(),
});

export type MemberEmailReassignmentInput = z.input<typeof memberEmailReassignmentInputSchema>;

export const memberEmailChangedSchema = z.object({
  memberId: z.string(),
});

export type MemberEmailChanged = z.infer<typeof memberEmailChangedSchema>;

export const memberAccessTransferredSchema = z.object({
  fromMemberId: z.string(),
  toMemberId: z.string(),
  createdMember: z.boolean(),
  movedGrants: z.number().int().nonnegative(),
});

export type MemberAccessTransferred = z.infer<typeof memberAccessTransferredSchema>;
