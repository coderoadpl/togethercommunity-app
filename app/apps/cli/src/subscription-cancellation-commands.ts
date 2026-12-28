import type { Command } from 'commander';
import { z } from 'zod';
import type { ApiClient } from '#core/client/index.js';
import { cancellationEn, cancellationAttemptLines, cancellationHistoryLines, cancellationPreviewLines } from '#core/contract/index.js';
import { cancellationExpectedSchema, cancellationRequestKeySchema, cancellationSelectionSchema, cancellationTimingSchema, createSubscriptionCancellationSchema, err, ok, validation, type AppError, type CancellationSelection, type Result } from '#core/domain/index.js';
import { emit } from './output.js';

type CancellationCliContext = {
  api: Pick<ApiClient, 'subscriptionCancelPreview' | 'createSubscriptionCancellation' | 'subscriptionCancellations'>;
  json: boolean; tenant: string | null; apiUrl: string;
};
const optionsSchema = z.object({ kind: z.enum(['cancel', 'observe']).default('cancel'), timing: cancellationTimingSchema.optional(),
  priorAttempt: z.string().uuid().optional(), requestKey: cancellationRequestKeySchema.optional(), expected: z.string().optional(), yes: z.boolean().optional() });
const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
const selectionOf = (options: z.output<typeof optionsSchema>) => cancellationSelectionSchema.safeParse({
  kind: options.kind, ...(options.timing === undefined ? {} : { timing: options.timing }),
  ...(options.priorAttempt === undefined ? {} : { priorAttemptReference: options.priorAttempt }),
});
const selectionFlags = (selection: CancellationSelection): string => `${selection.kind === 'cancel' ? ` --timing ${selection.timing}` : ''}${selection.priorAttemptReference === undefined ? '' : ` --prior-attempt ${quote(selection.priorAttemptReference)}`}`;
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
  if (!parsed.success) { emit(err(validation('Choose a cancellation timing or an observation with --prior-attempt')), ctx.json, () => ''); return; }
  const selection = selectionOf(parsed.data);
  if (!selection.success) { emit(err(validation('Observation requires --prior-attempt and no timing; cancellation requires --timing')), ctx.json, () => ''); return; }
  if (ctx.tenant === null) { emit(err(validation('Select a workspace with --tenant')), ctx.json, () => ''); return; }
  if (ctx.json && parsed.data.requestKey === undefined) { emit(err(validation('With --json, supply your own --request-key and retain the exact confirmation for same-key re-delivery')), ctx.json, () => ''); return; }
  const { expected, yes } = parsed.data;
  const requestKey = parsed.data.requestKey ?? newKey();
  if (yes !== true) {
    const preview = await ctx.api.subscriptionCancelPreview(subscriptionId, selection.data);
    if (!preview.ok) { emit(preview, ctx.json, () => ''); return; }
    const command = preview.value.expected === null ? null : `together --api-url ${quote(ctx.apiUrl)} --tenant ${quote(ctx.tenant)} subscriptions ${selection.data.kind === 'cancel' ? 'cancel' : 'cancellation-observe'} ${quote(subscriptionId)}${selectionFlags(selection.data)} --request-key ${quote(requestKey)} --expected ${quote(JSON.stringify(preview.value.expected))} --yes`;
    emit(ok({ preview: preview.value, requestKey, command }), ctx.json, (value) => [...cancellationPreviewLines(value.preview, cancellationEn, 'en'), ...(value.command === null ? [] : [value.command])].join('\n'));
    return;
  }
  if (expected === undefined) { emit(err(validation('With --yes, supply --expected from the matching fresh preview; a new decision needs a fresh preview and key')), ctx.json, () => ''); return; }
  const confirmation = parseExpected(expected);
  if (!confirmation.ok) { emit(confirmation, ctx.json, () => ''); return; }
  const decision = createSubscriptionCancellationSchema.safeParse({ ...selection.data, requestKey, expected: confirmation.value });
  if (!decision.success || confirmation.value.kind !== selection.data.kind || confirmation.value.timing !== (selection.data.kind === 'cancel' ? selection.data.timing : null) ||
    confirmation.value.priorAttemptReference !== (selection.data.priorAttemptReference ?? null)) { emit(err(validation('The confirmation must match kind, timing and --prior-attempt')), ctx.json, () => ''); return; }
  if (!ctx.json) console.error(`request key: ${requestKey}; transport re-delivery uses this key and the same --expected. A new decision needs a fresh preview and a new key.`);
  emit(await ctx.api.createSubscriptionCancellation(subscriptionId, decision.data), ctx.json, (value) => cancellationAttemptLines(value.attempt, cancellationEn, 'en').join('\n'));
};

export const registerSubscriptionCancellationCommands = (subscriptions: Command, context: () => Result<CancellationCliContext, AppError>): void => {
  const withContext = (action: (ctx: CancellationCliContext, id: string, raw: unknown) => Promise<void>) => async (id: unknown, raw: unknown) => {
    const ctx = context();
    if (!ctx.ok) { emit(ctx, subscriptions.parent?.opts()['json'] === true, () => ''); return; }
    if (typeof id !== 'string' || id.trim() === '' || ctx.value.tenant === null) { emit(err(validation('Select a workspace and provide the local subscription id')), ctx.value.json, () => ''); return; }
    await action(ctx.value, id, raw);
  };
  subscriptions.command('cancel-preview <subscriptionId>').option('--kind <cancel|observe>').option('--timing <now|period_end>').option('--prior-attempt <reference>').action(withContext(async (ctx, id, raw) => {
    const parsed = optionsSchema.safeParse(raw);
    const selection = parsed.success ? selectionOf(parsed.data) : null;
    if (selection === null || !selection.success) { emit(err(validation('Choose cancellation timing or observe with --prior-attempt and no timing')), ctx.json, () => ''); return; }
    emit(await ctx.api.subscriptionCancelPreview(id, selection.data), ctx.json, (preview) => cancellationPreviewLines(preview, cancellationEn, 'en').join('\n'));
  }));
  const cancellation = subscriptions.command('cancel <subscriptionId>').requiredOption('--timing <now|period_end>');
  const observation = subscriptions.command('cancellation-observe <subscriptionId>').requiredOption('--prior-attempt <reference>');
  for (const command of [cancellation, observation]) {
    if (command === cancellation) command.option('--prior-attempt <reference>');
    command.option('--request-key <key>', 'Keep for transport re-delivery; a new decision needs a fresh preview and key')
      .option('--expected <json>', 'Exact confirmation JSON from the matching preview').option('--yes', 'Confirm this explicit decision')
      .action(withContext((ctx, id, raw) => runSubscriptionCancellation(ctx, id, { ...z.record(z.unknown()).parse(raw), kind: command === cancellation ? 'cancel' : 'observe' })));
  }
  subscriptions.command('cancellations <subscriptionId>').option('--before <cursor>').action(withContext(async (ctx, id, raw) => {
    const parsed = z.object({ before: z.string().optional() }).safeParse(raw);
    if (!parsed.success) { emit(err(validation('Invalid history cursor')), ctx.json, () => ''); return; }
    emit(await ctx.api.subscriptionCancellations(id, parsed.data.before), ctx.json, (history) => [
      ...cancellationHistoryLines(history, cancellationEn, 'en'), ...history.attempts.flatMap((attempt) => cancellationAttemptLines(attempt, cancellationEn, 'en')),
      ...(history.nextCursor === null ? [] : [`next cursor: ${history.nextCursor}`]),
    ].join('\n'));
  }));
};
