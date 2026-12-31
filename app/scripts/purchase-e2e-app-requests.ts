import { z } from 'zod';

import type { AppError, Result } from '#core/domain/index.js';

export class PurchaseRateLimitError extends Error {}
export class PurchaseMeasurementDeadlineError extends Error {}

interface RequestTiming {
  now: () => number;
  wait: (ms: number) => Promise<void>;
}

export const waitForAppCapacity = async <T>(
  operation: () => Promise<Result<T, AppError>>,
  timing: RequestTiming,
  deadline: number,
): Promise<Result<T, AppError>> => {
  while (true) {
    const result = await operation();
    if (result.ok || result.error.code !== 'rate_limited') return result;
    const retry = z.object({ retryAfterSeconds: z.number().finite().int().positive() }).safeParse(result.error.details);
    if (!retry.success) return result;
    const delay = retry.data.retryAfterSeconds * 1000;
    const remaining = Math.max(0, deadline - timing.now());
    if (delay >= remaining) throw new PurchaseRateLimitError('application request capacity deadline reached; next run measures again');
    await timing.wait(delay);
    if (timing.now() >= deadline) throw new PurchaseRateLimitError('application request capacity deadline reached; next run measures again');
  }
};
