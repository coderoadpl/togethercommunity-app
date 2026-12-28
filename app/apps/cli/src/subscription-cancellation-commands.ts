import type { Command } from 'commander';
import { z } from 'zod';
import type { ApiClient } from '#core/client/index.js';
import { cancellationEn, cancellationAttemptLines, cancellationHistoryLines, cancellationPreviewLines } from '#core/contract/index.js';
import { cancellationExpectedSchema, cancellationRequestKeySchema, cancellationTimingSchema, err, ok, validation, type AppError, type Result } from '#core/domain/index.js';
import { emit } from './output.js';

type CancellationCliContext = {
  api: Pick<ApiClient, 'subscriptionCancelPreview' | 'createSubscriptionCancellation' | 'subscriptionCancellations'>;
  json: boolean; tenant: string | null; apiUrl: string;
};
const optionsSchema = z.object({ timing: cancellationTimingSchema, requestKey: cancellationRequestKeySchema.optional(), expected: z.string().optional(), yes: z.boolean().optional() });
const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
const parseExpected = (value: string): Result<z.output<typeof cancellationExpectedSchema>, AppError> => {
  let raw: unknown;
  try { raw = JSON.parse(value); } catch { return err(validation('--expected must be the confirmation JSON from a fresh preview')); }
  const parsed = cancellationExpectedSchema.safeParse(raw);
  return parsed.success ? ok(parsed.data) : err(validation('--expected must be the confirmation JSON from a fresh preview'));
};
export const runSubscriptionCancellation = async (
  ctx: CancellationCliContext, subscriptionId: string, raw: unknown, newKey: () => string = () => `cli-${crypto.randomUUID()}`,
): Promise<void> => {
  const parsed = optionsSchema.safeParse(raw);
  if (!parsed.success) { emit(err(validation('Choose --timing now or period_end and a valid request key')), ctx.json, () => ''); return; }
  if (ctx.tenant === null) { emit(err(validation('Select a workspace with --tenant')), ctx.json, () => ''); return; }
  if (ctx.json && parsed.data.requestKey === undefined) { emit(err(validation('With --json, supply your own --request-key and retain the exact confirmation for same-key re-delivery')), ctx.json, () => ''); return; }
  const { timing, expected, yes } = parsed.data;
  const requestKey = parsed.data.requestKey ?? newKey();
  if (yes !== true) {
    const preview = await ctx.api.subscriptionCancelPreview(subscriptionId, timing);
    if (!preview.ok) { emit(preview, ctx.json, () => ''); return; }
    const command = `together --api-url ${quote(ctx.apiUrl)} --tenant ${quote(ctx.tenant)} subscriptions cancel ${quote(subscriptionId)} --timing ${timing} --request-key ${quote(requestKey)} --expected ${quote(JSON.stringify(preview.value.expected))} --yes`;
    emit(ok({ preview: preview.value, requestKey, command }), ctx.json, (value) => [...cancellationPreviewLines(value.preview, cancellationEn, 'en'), value.command].join('\n'));
    return;
  }
  if (expected === undefined) { emit(err(validation('With --yes, supply --expected with the exact confirmation JSON from cancel-preview; a new decision needs a fresh preview and key')), ctx.json, () => ''); return; }
  const confirmation = parseExpected(expected);
  if (!confirmation.ok) { emit(confirmation, ctx.json, () => ''); return; }
  if (!ctx.json) console.error(`request key: ${requestKey}; transport re-delivery uses this key and the same --expected. A new decision needs a fresh preview and a new key.`);
  const result = await ctx.api.createSubscriptionCancellation(subscriptionId, { timing, requestKey, expected: confirmation.value });
  emit(result, ctx.json, (value) => [...cancellationAttemptLines(value.attempt, cancellationEn, 'en'),
    ...(value.preview === null ? [] : cancellationPreviewLines(value.preview, cancellationEn, 'en'))].join('\n'));
};

export const registerSubscriptionCancellationCommands = (subscriptions: Command, context: () => Result<CancellationCliContext, AppError>): void => {
  const withContext = (action: (ctx: CancellationCliContext, id: string, raw: unknown) => Promise<void>) => async (id: unknown, raw: unknown) => {
    const ctx = context();
    if (!ctx.ok) { emit(ctx, subscriptions.parent?.opts()['json'] === true, () => ''); return; }
    if (typeof id !== 'string' || id.trim() === '' || ctx.value.tenant === null) { emit(err(validation('Select a workspace and provide the local subscription id')), ctx.value.json, () => ''); return; }
    await action(ctx.value, id, raw);
  };
  subscriptions.command('cancel-preview <subscriptionId>').requiredOption('--timing <now|period_end>').action(withContext(async (ctx, id, raw) => {
    const parsed = optionsSchema.pick({ timing: true }).safeParse(raw);
    if (!parsed.success) { emit(err(validation('Choose --timing now or period_end')), ctx.json, () => ''); return; }
    emit(await ctx.api.subscriptionCancelPreview(id, parsed.data.timing), ctx.json, (preview) => cancellationPreviewLines(preview, cancellationEn, 'en').join('\n'));
  }));
  subscriptions.command('cancel <subscriptionId>').requiredOption('--timing <now|period_end>')
    .option('--request-key <key>', 'Keep for transport re-delivery; a deliberate repeat needs a fresh preview and key')
    .option('--expected <json>', 'Exact confirmation JSON from cancel-preview')
    .option('--yes', 'Confirm this single-subscription decision without removing the member')
    .action(withContext((ctx, id, raw) => runSubscriptionCancellation(ctx, id, raw)));
  subscriptions.command('cancellations <subscriptionId>').option('--before <cursor>').action(withContext(async (ctx, id, raw) => {
    const parsed = z.object({ before: z.string().optional() }).safeParse(raw);
    if (!parsed.success) { emit(err(validation('Invalid history cursor')), ctx.json, () => ''); return; }
    emit(await ctx.api.subscriptionCancellations(id, parsed.data.before), ctx.json, (history) => [
      ...cancellationHistoryLines(history, cancellationEn, 'en'),
      ...history.attempts.flatMap((attempt) => cancellationAttemptLines(attempt, cancellationEn, 'en')),
      ...(history.nextCursor === null ? [] : [`next cursor: ${history.nextCursor}`]),
    ].join('\n'));
  }));
};
