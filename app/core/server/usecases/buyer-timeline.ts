import { buyerNoteInputSchema, buyerTimelineQuerySchema, err, forbidden, validation, type AppError, type BuyerTimelineQuery, type Result } from '#core/domain/index.js';

import { authorize, authorizeRequiredTenant } from '../authorize.js';
import type { BuyerConversationRepository, BuyerConversationTarget, BuyerTimelineRepository } from '../buyer-timeline-ports.js';
import type { Ctx } from '../context.js';
import type { Clock } from '../ports.js';

const parseQuery = (query: unknown): Result<BuyerTimelineQuery, AppError> => {
  const parsed = buyerTimelineQuerySchema.safeParse(query);
  return parsed.success ? { ok: true, value: parsed.data } : err(validation('Invalid buyer timeline query', parsed.error.flatten()));
};

const staffSessionDenial = (ctx: Ctx) => ctx.machineActor !== undefined || ctx.identity.staffRole === null
  ? forbidden('Buyer timelines are only available to staff sessions')
  : null;

export const getOrderTimeline = async (ctx: Ctx, orderId: string, deps: { timeline: BuyerTimelineRepository }, query: unknown = {}) => {
  const tenant = authorizeRequiredTenant(ctx, 'order:read');
  if (!tenant.ok) return tenant;
  const denial = staffSessionDenial(ctx);
  if (denial !== null) return err(denial);
  const input = parseQuery(query);
  return input.ok ? deps.timeline.forOrder(tenant.value, orderId, input.value) : input;
};

export const getContactTimeline = async (ctx: Ctx, contactId: string, deps: { timeline: BuyerTimelineRepository }, query: unknown = {}) => {
  const tenant = authorizeRequiredTenant(ctx, 'marketing:contact:read');
  if (!tenant.ok) return tenant;
  const denial = authorize(ctx, 'order:read') ?? staffSessionDenial(ctx);
  if (denial !== null) return err(denial);
  const input = parseQuery(query);
  return input.ok ? deps.timeline.forContact(tenant.value, contactId, input.value) : input;
};

type BuyerNoteDeps = { conversations: BuyerConversationRepository; clock: Clock };

const saveBuyerNote = (ctx: Ctx, tenantId: string, target: BuyerConversationTarget, raw: unknown, deps: BuyerNoteDeps) => {
  const denial = staffSessionDenial(ctx);
  if (denial !== null) return Promise.resolve(err(denial));
  const parsed = buyerNoteInputSchema.safeParse(raw);
  if (!parsed.success) return Promise.resolve(err(validation('Invalid buyer note', parsed.error.flatten())));
  return deps.conversations.addNote(tenantId, target, { ...parsed.data, at: deps.clock.nowIso(), authorUserId: ctx.identity.userId, authorEmail: ctx.identity.email });
};

export const addOrderBuyerNote = async (ctx: Ctx, orderId: string, input: unknown, deps: BuyerNoteDeps) => {
  const tenant = authorizeRequiredTenant(ctx, 'order:write');
  return tenant.ok ? saveBuyerNote(ctx, tenant.value, { scope: 'order', id: orderId }, input, deps) : tenant;
};

export const addContactBuyerNote = async (ctx: Ctx, contactId: string, input: unknown, deps: BuyerNoteDeps) => {
  const tenant = authorizeRequiredTenant(ctx, 'order:write');
  return tenant.ok ? saveBuyerNote(ctx, tenant.value, { scope: 'contact', id: contactId }, input, deps) : tenant;
};
