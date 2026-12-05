import type { AppError, BuyerNoteInput, BuyerNoteOutput, BuyerTimelinePage, BuyerTimelineQuery, Result } from '#core/domain/index.js';

export interface BuyerTimelineRepository {
  forOrder(tenantId: string, orderId: string, query: BuyerTimelineQuery): Promise<Result<BuyerTimelinePage, AppError>>;
  forContact(tenantId: string, contactId: string, query: BuyerTimelineQuery): Promise<Result<BuyerTimelinePage, AppError>>;
}

export interface BuyerConversationRepository {
  addNote(tenantId: string, target: BuyerConversationTarget, input: BuyerNoteInput & { authorUserId: string; authorEmail: string; at: string }): Promise<Result<BuyerNoteOutput, AppError>>;
}

export type BuyerConversationTarget = { scope: 'order'; id: string } | { scope: 'contact'; id: string };
