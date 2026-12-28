import type { Hono } from 'hono';
import { API_PATHS, cancellationHistoryQuerySchema, cancellationPreviewQuerySchema } from '#core/contract/index.js';
import { err, internal, validation, type AppError, type Result } from '#core/domain/index.js';
import { claimRateLimitWindow, createSubscriptionCancellation, listSubscriptionCancellations, previewSubscriptionCancellation, type SubscriptionCancellationDeps } from '#core/server/index.js';
import type { AppDeps } from './composition.js';
import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { readJson } from './read-json.js';
import { respond, retryAfterHeaders } from './respond.js';

type RouteDeps = Pick<AppDeps, 'subscriptionCancellations' | 'subscriptionCancellationCredentials' | 'payment' | 'stripeWebhookOwnership' | 'clock' | 'contentHash' | 'rateLimitBuckets' | 'ids'>;
export const SUBSCRIPTION_CANCELLATION_LIMITS = { preview: { actor: 60, workspace: 300 }, write: { actor: 10, workspace: 60 } } as const;
const limitCancellation = (deps: RouteDeps): NonNullable<SubscriptionCancellationDeps['rateLimit']> => async ({ kind, tenantId, actorUserId }) => {
  const limiter = { buckets: deps.rateLimitBuckets, clock: deps.clock };
  const actor = await claimRateLimitWindow({ scope: `subscription-cancel-${kind}:actor`, key: `${tenantId}:${actorUserId}`, window: { limit: SUBSCRIPTION_CANCELLATION_LIMITS[kind].actor, windowMs: 60_000 } }, limiter);
  return actor.ok ? claimRateLimitWindow({ scope: `subscription-cancel-${kind}:workspace`, key: tenantId, window: { limit: SUBSCRIPTION_CANCELLATION_LIMITS[kind].workspace, windowMs: 60_000 } }, limiter) : actor;
};
const answer = <T>(result: Result<T, AppError>) => respond(result, result.ok ? {} : { headers: retryAfterHeaders(result.error) });
export const registerSubscriptionCancellationRoutes = (app: Hono<AppVars>, deps: RouteDeps): void => {
  const resolved = (): SubscriptionCancellationDeps | null => deps.subscriptionCancellations === undefined || deps.subscriptionCancellationCredentials === undefined ? null : ({
    repository: deps.subscriptionCancellations, credentials: deps.subscriptionCancellationCredentials,
    payment: deps.payment, ownership: deps.stripeWebhookOwnership, clock: deps.clock, hash: deps.contentHash, ids: deps.ids,
    rateLimit: limitCancellation(deps),
  });
  app.get(API_PATHS.subscriptionCancelPreview, async (c) => {
    const parsed = cancellationPreviewQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return answer(err(validation('Invalid cancellation preview query')));
    const dependencies = resolved();
    return answer(dependencies === null ? err(internal('Subscription cancellation is unavailable'))
      : await previewSubscriptionCancellation(ctxOf(c), c.req.param('subscriptionId') ?? '', parsed.data, dependencies));
  });
  app.post(API_PATHS.subscriptionCancellationCreate, async (c) => {
    const dependencies = resolved();
    return answer(dependencies === null ? err(internal('Subscription cancellation is unavailable'))
      : await createSubscriptionCancellation(ctxOf(c), c.req.param('subscriptionId') ?? '', await readJson(c.req.raw), dependencies));
  });
  app.get(API_PATHS.subscriptionCancellations, async (c) => {
    const parsed = cancellationHistoryQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return answer(err(validation('Invalid cancellation history query')));
    if (deps.subscriptionCancellations === undefined) return answer(err(internal('Subscription cancellation history is unavailable')));
    return answer(await listSubscriptionCancellations(ctxOf(c), c.req.param('subscriptionId') ?? '', parsed.data, { repository: deps.subscriptionCancellations, clock: deps.clock, hash: deps.contentHash }));
  });
};
