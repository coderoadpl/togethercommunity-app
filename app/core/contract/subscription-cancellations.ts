import { z } from 'zod';
import { cancellationHistorySchema, cancellationPreviewSchema, cancellationResponseSchema, cancellationTimingSchema, createSubscriptionCancellationSchema } from '#core/domain/index.js';

export const cancellationHistoryQuerySchema = z.object({
  before: z.string().min(1).max(2048).optional(), limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();
export const cancellationPreviewQuerySchema = z.object({ timing: cancellationTimingSchema }).strict();
export const subscriptionCancellationContracts = {
  preview: { input: cancellationPreviewQuerySchema, output: cancellationPreviewSchema },
  create: { input: createSubscriptionCancellationSchema, output: cancellationResponseSchema },
  history: { input: cancellationHistoryQuerySchema, output: cancellationHistorySchema },
} as const;
export const SUBSCRIPTION_CANCELLATION_ROUTES = {
  subscriptionCancelPreview: { method: 'GET', path: '/api/subscriptions/:subscriptionId/cancel-preview' },
  subscriptionCancellationCreate: { method: 'POST', path: '/api/subscriptions/:subscriptionId/cancellations' },
  subscriptionCancellations: { method: 'GET', path: '/api/subscriptions/:subscriptionId/cancellations' },
} as const;
