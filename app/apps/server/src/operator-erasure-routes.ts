import type { Hono } from 'hono';
import { z } from 'zod';

import { API_PATHS, SCHEDULER_OPERATOR_SECRET_HEADER, erasureBackfillInputSchema } from '#core/contract/index.js';
import { err, internal, unauthorized, validation } from '#core/domain/index.js';
import { runErasureBackfillChunk, type ErasureBackfillDeps } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import { operatorContext } from './marketing-worker-context.js';
import { respond } from './respond.js';
import { secretEquals } from './secret-equals.js';

const errorClass = z.enum(['Error', 'TypeError', 'RangeError', 'DatabaseError', 'DrizzleQueryError']).catch('Error');

export const registerOperatorErasureRoutes = (
  app: Hono<AppVars>, deps: { erasureBackfill: ErasureBackfillDeps; operatorSecret: string; logger: { error(message: string): void } },
): void => {
  app.post(API_PATHS.operatorErasureBackfill, async (c) => {
    if (!secretEquals(c.req.header(SCHEDULER_OPERATOR_SECRET_HEADER), deps.operatorSecret)) {
      return respond(err(unauthorized('Invalid operator secret')));
    }
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = erasureBackfillInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid erasure backfill payload')));
    try {
      return respond(await runErasureBackfillChunk(operatorContext(), parsed.data, deps.erasureBackfill));
    } catch (cause) {
      deps.logger.error(`[erasure-backfill] class=${errorClass.parse(cause instanceof Error ? cause.constructor.name : undefined)} code=internal`);
      return respond(err(internal('Erasure backfill failed')));
    }
  });
};
