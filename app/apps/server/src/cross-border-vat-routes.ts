import type { Hono } from 'hono';
import { API_PATHS } from '#core/contract/index.js';
import { err, internal } from '#core/domain/index.js';
import { getOrderVatDecision, getOssThresholdCounter } from '#core/server/index.js';
import type { AppDeps } from './composition.js';
import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { respond } from './respond.js';

export const registerCrossBorderVatRoutes = (app: Hono<AppVars>, deps: Pick<AppDeps, 'crossBorder' | 'clock'>): void => {
  app.get(API_PATHS.ossThresholdCounter, async (c) => {
    if (deps.crossBorder === undefined) return respond(err(internal('Cross-border VAT is unavailable')));
    return respond(await getOssThresholdCounter(ctxOf(c), { decisions: deps.crossBorder.decisions, tenants: deps.crossBorder.settings, clock: deps.clock }));
  });
  app.get(API_PATHS.orderVatDecision, async (c) => {
    if (deps.crossBorder === undefined) return respond(err(internal('Cross-border VAT is unavailable')));
    return respond(await getOrderVatDecision(ctxOf(c), c.req.param('orderId'), { decisions: deps.crossBorder.decisions }));
  });
};
