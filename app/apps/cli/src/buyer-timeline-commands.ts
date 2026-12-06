import type { Command } from 'commander';
import { z } from 'zod';

import type { ApiClient, BuyerTimelineScope } from '#core/client/index.js';
import { buyerTimelineOwnerRevisionSchema, err, validation, type AppError, type Result } from '#core/domain/index.js';

import { emit, terminalSafeText } from './output.js';

type TimelineCliContext = { api: Pick<ApiClient, 'getOrderTimeline' | 'getContactTimeline'>; json: boolean };
const optionsSchema = z.object({ before: z.string().min(1).optional(), limit: z.coerce.number().int().min(1).max(100).optional() });

export const runBuyerTimeline = async (ctx: TimelineCliContext, scope: BuyerTimelineScope, id: string, raw: unknown) => {
  const options = optionsSchema.safeParse(raw);
  if (!options.success) { emit(err(validation('Invalid timeline options', options.error.flatten())), ctx.json, () => ''); return; }
  const { api, json } = ctx;
  const { before: cursor, limit } = options.data;
  const query = { ...(cursor === undefined ? {} : { cursor }), ...(limit === undefined ? {} : { limit }) };
  const result = scope === 'order' ? await api.getOrderTimeline(id, query) : await api.getContactTimeline(id, query);
  emit(result, json, (page) => [
    ...page.entries.map((entry) => [entry.createdAt, entry.channel, entry.direction, entry.authorEmail ?? entry.author,
      entry.deliveryStatus ?? entry.status, entry.subject ?? entry.bodyText]
      .filter((field): field is string => field !== null && field !== '').map(terminalSafeText).join('\t')),
    ...(page.hasHiddenContactHistory ? ['Earlier conversations are hidden because the address changed owner.'] : []),
    `owner revision: ${terminalSafeText(page.ownerRevision)}`,
    `next cursor: ${terminalSafeText(page.nextCursor ?? 'none')}`,
  ].join('\n'));
};

export const registerBuyerTimelineCommand = (group: Command, scope: BuyerTimelineScope, context: () => Result<TimelineCliContext, AppError>) => {
  group.command('timeline <id>').description('Read the buyer timeline, newest first')
    .option('--before <cursor>', 'use the next cursor printed by the previous page')
    .option('--limit <n>', 'entries per page, 1–100 (default 50)')
    .action(async (id: string, raw: unknown) => {
      const ctx = context();
      if (!ctx.ok) { emit(ctx, group.optsWithGlobals()['json'] === true, () => ''); return; }
      await runBuyerTimeline(ctx.value, scope, id, raw);
    });
};

type NoteCliContext = { json: boolean; api: Pick<ApiClient, 'addOrderBuyerNote' | 'addContactBuyerNote'> };
const noteOptions = z.object({ body: z.string(), revision: buyerTimelineOwnerRevisionSchema });

export const runBuyerNote = async (ctx: NoteCliContext, scope: BuyerTimelineScope, id: string, raw: unknown) => {
  const options = noteOptions.safeParse(raw);
  if (!options.success) { emit(err(validation('Invalid note options', options.error.flatten())), ctx.json, () => ''); return; }
  const input = { ownerRevision: options.data.revision, body: options.data.body };
  const saved = scope === 'order' ? await ctx.api.addOrderBuyerNote(id, input) : await ctx.api.addContactBuyerNote(id, input);
  if (!saved.ok && saved.error.code === 'owner_revision_stale') {
    emit(err({ ...saved.error, message: 'Buyer timeline owner changed. Rerun timeline without --before and review it before writing a new note.' }), ctx.json, () => '');
    return;
  }
  emit(saved, ctx.json, ({ entry }) => `Saved internal note ${terminalSafeText(entry.id)}`);
};

export const registerBuyerNoteCommand = (group: Command, scope: BuyerTimelineScope, context: () => Result<NoteCliContext, AppError>) => {
  group.command('note').description('Add internal staff notes to the buyer timeline').command('add <id>').description('Save an internal staff note')
    .requiredOption('--revision <ownerRevision>', 'the owner revision from the timeline you reviewed')
    .requiredOption('--body <text>', 'internal note text, 1–10,000 characters after trimming; not sent to the buyer')
    .action(async (id: string, raw: unknown) => {
      const ctx = context();
      if (!ctx.ok) { emit(ctx, group.optsWithGlobals()['json'] === true, () => ''); return; }
      await runBuyerNote(ctx.value, scope, id, raw);
    });
};
