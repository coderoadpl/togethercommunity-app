export const BUYER_TIMELINE_ROUTES = {
  orderTimeline: { method: 'GET', path: '/api/orders/:orderId/timeline' },
  contactTimeline: { method: 'GET', path: '/api/marketing/contacts/:contactId/timeline' },
} as const;

export { buyerTimelinePageSchema as buyerTimelineOutputSchema } from '#core/domain/index.js';
