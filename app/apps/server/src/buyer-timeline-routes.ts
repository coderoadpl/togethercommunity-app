import type { Hono } from 'hono';

import { API_PATHS } from '#core/contract/index.js';
import { err, internal } from '#core/domain/index.js';
import { getContactTimeline, getOrderTimeline } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import type { AppDeps } from './composition.js';
import { ctxOf } from './ctx-of.js';
import { respond } from './respond.js';

export const registerBuyerTimelineRoutes = (app: Hono<AppVars>, deps: Pick<AppDeps, 'buyerTimeline'>): void => {
  app.get(API_PATHS.orderTimeline, async (c) => {
    if (deps.buyerTimeline === undefined) return respond(err(internal('Buyer timeline is unavailable')));
    return respond(await getOrderTimeline(ctxOf(c), c.req.param('orderId'), { timeline: deps.buyerTimeline },
      { cursor: c.req.query('cursor'), limit: c.req.query('limit') }));
  });
  app.get(API_PATHS.contactTimeline, async (c) => {
    if (deps.buyerTimeline === undefined) return respond(err(internal('Buyer timeline is unavailable')));
    return respond(await getContactTimeline(ctxOf(c), c.req.param('contactId'), { timeline: deps.buyerTimeline },
      { cursor: c.req.query('cursor'), limit: c.req.query('limit') }));
  });
};
