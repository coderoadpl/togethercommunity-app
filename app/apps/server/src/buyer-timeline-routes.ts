import type { Hono } from 'hono';

import { API_PATHS, buyerTimelineOutputSchema } from '#core/contract/index.js';
import { err, internal, ok, type AppError, type BuyerTimelinePage, type Result } from '#core/domain/index.js';
import { addContactBuyerNote, addOrderBuyerNote, getContactTimeline, getOrderTimeline } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import type { AppDeps } from './composition.js';
import { ctxOf } from './ctx-of.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';

const respondTimeline = (result: Result<BuyerTimelinePage, AppError>): Response =>
  respond(result.ok ? ok(buyerTimelineOutputSchema.parse(result.value)) : result);

export const registerBuyerTimelineRoutes = (app: Hono<AppVars>, deps: Pick<AppDeps, 'buyerTimeline' | 'buyerConversations' | 'clock'>): void => {
  app.get(API_PATHS.orderTimeline, async (c) => {
    if (deps.buyerTimeline === undefined) return respond(err(internal('Buyer timeline is unavailable')));
    return respondTimeline(await getOrderTimeline(ctxOf(c), c.req.param('orderId'), { timeline: deps.buyerTimeline },
      { cursor: c.req.query('cursor'), limit: c.req.query('limit') }));
  });
  app.get(API_PATHS.contactTimeline, async (c) => {
    if (deps.buyerTimeline === undefined) return respond(err(internal('Buyer timeline is unavailable')));
    return respondTimeline(await getContactTimeline(ctxOf(c), c.req.param('contactId'), { timeline: deps.buyerTimeline },
      { cursor: c.req.query('cursor'), limit: c.req.query('limit') }));
  });
  app.post(API_PATHS.orderNoteAdd, async (c) => {
    if (deps.buyerConversations === undefined) return respond(err(internal('Buyer notes are unavailable')));
    return respond(await addOrderBuyerNote(ctxOf(c), c.req.param('orderId'), await readJson(c.req.raw),
      { conversations: deps.buyerConversations, clock: deps.clock }), { successStatus: 201 });
  });
  app.post(API_PATHS.contactNoteAdd, async (c) => {
    if (deps.buyerConversations === undefined) return respond(err(internal('Buyer notes are unavailable')));
    return respond(await addContactBuyerNote(ctxOf(c), c.req.param('contactId'), await readJson(c.req.raw),
      { conversations: deps.buyerConversations, clock: deps.clock }), { successStatus: 201 });
  });
};
