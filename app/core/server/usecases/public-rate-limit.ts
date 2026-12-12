import { appError, err, internal, ok, type AppError, type Result } from '#core/domain/index.js';

import type { Clock, PublicRateLimitRepository, PublicRateLimitReservationRepository } from '../ports.js';

export interface RateLimitWindow {
  limit: number;
  windowMs: number;
}

export interface PublicRateLimitDeps {
  buckets: PublicRateLimitRepository;
  clock: Clock;
}

const windowStart = (now: string, windowMs: number): string =>
  new Date(Math.floor(Date.parse(now) / windowMs) * windowMs).toISOString();

const retryAfterSeconds = (now: string, startedAt: string, windowMs: number): number =>
  Math.max(1, Math.ceil((Date.parse(startedAt) + windowMs - Date.parse(now)) / 1_000));

type WindowInput = { scope: string; key: string; window: RateLimitWindow };
type BucketInput = Parameters<PublicRateLimitRepository['claim']>[0];

const claimWindow = async (input: WindowInput, deps: PublicRateLimitDeps): Promise<Result<BucketInput | null, AppError>> => {
  if (input.window.limit <= 0 || input.window.windowMs <= 0) return ok(null);
  const now = deps.clock.nowIso();
  const startedAt = windowStart(now, input.window.windowMs);
  const bucket = {
    scope: input.scope,
    key: input.key,
    windowStartedAt: startedAt,
    expiresAt: new Date(Date.parse(startedAt) + input.window.windowMs).toISOString(),
    limit: input.window.limit,
  };
  return await deps.buckets.claim(bucket)
    ? ok(bucket)
    : err(appError('rate_limited', 'Too many requests', {
        retryAfterSeconds: retryAfterSeconds(now, startedAt, input.window.windowMs),
      }));
};

export const claimRateLimitWindow = async (input: WindowInput, deps: PublicRateLimitDeps) => {
  const claim = await claimWindow(input, deps);
  return claim.ok ? ok(undefined) : claim;
};

export const reserveRateLimitWindow = async (input: WindowInput, deps: { buckets: PublicRateLimitReservationRepository; clock: Clock }) => {
  const claim = await claimWindow(input, deps);
  if (!claim.ok) return claim;
  const bucket = claim.value;
  return ok(() => bucket === null ? Promise.resolve() : deps.buckets.release(bucket));
};

export const purgeExpiredRateLimitWindows = async (
  deps: PublicRateLimitDeps,
): Promise<Result<{ purged: number }, AppError>> => {
  try {
    return ok({ purged: await deps.buckets.purgeExpired(deps.clock.nowIso()) });
  } catch (cause) {
    return err(internal(cause instanceof Error ? cause.message : String(cause)));
  }
};
