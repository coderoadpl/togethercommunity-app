import type { AppError, BuyerTimelinePage, BuyerTimelineQuery, Result } from '#core/domain/index.js';

export interface BuyerTimelineRepository {
  forOrder(tenantId: string, orderId: string, query: BuyerTimelineQuery): Promise<Result<BuyerTimelinePage, AppError>>;
  forContact(tenantId: string, contactId: string, query: BuyerTimelineQuery): Promise<Result<BuyerTimelinePage, AppError>>;
}
