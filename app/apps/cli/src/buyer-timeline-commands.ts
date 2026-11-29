import type { Command } from 'commander';
import { z } from 'zod';

import type { ApiClient, BuyerTimelineScope } from '#core/client/index.js';
import { err, validation, type AppError, type Result } from '#core/domain/index.js';

import { emit } from './output.js';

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
      entry.deliveryStatus ?? entry.status, entry.subject ?? entry.bodyText].filter(Boolean).join('\t')),
    ...(page.hasHiddenContactHistory ? ['Earlier conversations are hidden because the address changed owner.'] : []),
    `next cursor: ${page.nextCursor ?? 'none'}`,
  ].join('\n'));
};

export const registerBuyerTimelineCommand = (group: Command, scope: BuyerTimelineScope, context: () => Result<TimelineCliContext, AppError>) => {
  group.command('timeline <id>').description('Read the buyer timeline, newest first')
    .option('--before <cursor>', 'continue from the previous page')
    .option('--limit <n>', 'entries per page, 1–100 (default 50)')
    .action(async (id: string, raw: unknown) => {
      const ctx = context();
      if (!ctx.ok) { emit(ctx, group.optsWithGlobals()['json'] === true, () => ''); return; }
      await runBuyerTimeline(ctx.value, scope, id, raw);
    });
};
