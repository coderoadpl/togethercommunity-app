import { z } from 'zod';

const tenantId = z.string().min(1).max(128);
const mode = z.enum(['dry-run', 'apply']);
const count = z.number().int().nonnegative();
const position = z.string().min(1);
export const ERASURE_BACKFILL_MAX_WORKSPACES = 250;
const cursor = z.string().min(1).max(64 * 1024);
const checkedWorkspace = z.object({ id: tenantId, keyConfirmed: z.boolean() }).strict();

export const erasureBackfillInputSchema = z.object({
  apply: z.boolean().default(false),
  tenantId: tenantId.optional(),
  cursor: cursor.optional(),
}).strict();

export const erasureBackfillSummarySchema = z.object({
  mode,
  tenants: count,
  unverifiedTenantIds: z.array(tenantId),
  addressKeys: count,
  suppressionsToScrub: count,
  receiptsToScrub: count,
  eventsToScrub: count,
  written: count,
  receiptsDeferred: count,
}).strict();

export const erasureBackfillChunkSchema = erasureBackfillSummarySchema.extend({
  cursor: cursor.nullable(),
}).strict();

const cursorBase = z.object({
  v: z.literal(1),
  mode,
  tenantFilter: tenantId.nullable(),
  runStartedAt: z.string().datetime(),
  runId: z.string().min(1),
  checked: z.boolean(),
  checkedWorkspaces: z.array(checkedWorkspace).max(ERASURE_BACKFILL_MAX_WORKSPACES),
  tenantId,
});

const eventsPosition = z.object({ refId: position, eventId: position.nullable() }).strict();

export const erasureBackfillCursorSchema = z.discriminatedUnion('phase', [
  cursorBase.extend({ phase: z.literal('verify'), tenantId: tenantId.nullable(), position: z.null() }).strict(),
  cursorBase.extend({ phase: z.literal('inbox'), position: position.nullable() }).strict(),
  cursorBase.extend({ phase: z.literal('events-marketing'), position: eventsPosition.nullable() }).strict(),
  cursorBase.extend({ phase: z.literal('events-transactional'), position: eventsPosition.nullable() }).strict(),
  cursorBase.extend({ phase: z.literal('suppressions'), position: position.nullable() }).strict(),
]);

export type ErasureBackfillInput = z.infer<typeof erasureBackfillInputSchema>;
export type ErasureBackfillSummary = z.infer<typeof erasureBackfillSummarySchema>;
export type ErasureBackfillChunk = z.infer<typeof erasureBackfillChunkSchema>;
export type ErasureBackfillCursor = z.infer<typeof erasureBackfillCursorSchema>;
export type ErasureBackfillEventPosition = z.infer<typeof eventsPosition>;
