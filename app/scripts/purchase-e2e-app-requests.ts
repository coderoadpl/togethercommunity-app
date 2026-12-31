import { z } from 'zod';

import type { AppError, Result } from '#core/domain/index.js';

export class PurchaseRateLimitError extends Error {}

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
    const retry = z.object({ retryAfterSeconds: z.number().finite().nonnegative() }).safeParse(result.error.details);
    const delay = Math.max(1000, (retry.success ? retry.data.retryAfterSeconds : 1) * 1000);
    const remaining = Math.max(0, deadline - timing.now());
    await timing.wait(Math.min(delay, remaining));
    if (timing.now() >= deadline) throw new PurchaseRateLimitError('application request capacity deadline reached; next run measures again');
  }
};
