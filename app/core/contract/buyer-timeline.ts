export const BUYER_TIMELINE_ROUTES = {
  orderTimeline: { method: 'GET', path: '/api/orders/:orderId/timeline' },
  orderNoteAdd: { method: 'POST', path: '/api/orders/:orderId/timeline/notes' },
  contactNoteAdd: { method: 'POST', path: '/api/marketing/contacts/:contactId/timeline/notes' },
  contactTimeline: { method: 'GET', path: '/api/marketing/contacts/:contactId/timeline' },
} as const;

export { buyerNoteInputSchema, buyerNoteOutputSchema, buyerTimelinePageSchema as buyerTimelineOutputSchema } from '#core/domain/index.js';
