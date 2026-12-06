import { z } from 'zod';

export const buyerTimelineOwnerRevisionSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const buyerTimelineDeliveryStatusSchema = z.enum(['delivered', 'bounced', 'complained']);
const buyerTimelineSendStatusSchema = z.enum(['queued', 'sending', 'sent', 'failed']);
const buyerTimelineAtSchema = z.string().datetime();

export const buyerTimelineEntrySchema = z.object({
  id: z.string().min(1),
  channel: z.enum(['note', 'email', 'sms']),
  direction: z.enum(['internal', 'outbound', 'inbound']),
  author: z.enum(['staff', 'buyer', 'automatic']).nullable(),
  authorEmail: z.string().nullable(),
  createdAt: buyerTimelineAtSchema,
  subject: z.string().nullable(),
  bodyText: z.string().nullable(),
  previewText: z.string().min(1).optional(),
  status: buyerTimelineSendStatusSchema.nullable(),
  deliveryStatus: buyerTimelineDeliveryStatusSchema.nullable(),
});

const buyerTimelinePositionSchema = z.object({
  ownerRevision: buyerTimelineOwnerRevisionSchema,
  at: buyerTimelineAtSchema,
  rank: z.union([z.literal(0), z.literal(1)]),
  id: z.string().min(1).max(512).refine((id) => !id.includes('\0')),
});

export const encodeBuyerTimelineCursor = (position: z.infer<typeof buyerTimelinePositionSchema>) =>
  encodeURIComponent(JSON.stringify(position));

const decodeBuyerTimelineCursor = (cursor: string): unknown => {
  try {
    return JSON.parse(decodeURIComponent(cursor));
  } catch {
    return null;
  }
};

const buyerTimelineCursorSchema = z.string().max(4096)
  .transform(decodeBuyerTimelineCursor)
  .pipe(buyerTimelinePositionSchema);

export const buyerTimelinePageSchema = z.object({
  entries: z.array(buyerTimelineEntrySchema),
  nextCursor: z.string().nullable(),
  ownerRevision: buyerTimelineOwnerRevisionSchema,
  hasHiddenContactHistory: z.literal(true).optional(),
});

export const buyerTimelineQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: buyerTimelineCursorSchema.optional(),
});

export type BuyerTimelineEntry = z.infer<typeof buyerTimelineEntrySchema>;
export type BuyerTimelinePage = z.infer<typeof buyerTimelinePageSchema>;
export type BuyerTimelineQuery = z.infer<typeof buyerTimelineQuerySchema>;

export const buyerNoteInputSchema = z.object({
  ownerRevision: buyerTimelineOwnerRevisionSchema,
  body: z.string().trim().min(1).max(10_000).refine((body) => !body.includes('\0')),
});

export const buyerNoteOutputSchema = z.object({ entry: buyerTimelineEntrySchema, ownerRevision: buyerTimelineOwnerRevisionSchema });
export type BuyerNoteInput = z.infer<typeof buyerNoteInputSchema>;
export type BuyerNoteOutput = z.infer<typeof buyerNoteOutputSchema>;
