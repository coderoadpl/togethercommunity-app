import { emailEventSchema, emailOutboxPayloadSchema, emailSendError, isAuthBearingEmailPayload, err, internal, ok, renderEmailOutboxPayload, type AppError, type EmailSendError, type Result } from '#core/domain/index.js';

import type { Clock, EmailOutboxDeferral, EmailEventRepository, EmailOutboxRepository, IdGenerator, SchedulerRunRepository, TransactionalEmailSender } from '../ports.js';
import { EMAIL_AUTH_USEFUL_AGE_MS, emailDeadline, emailFailurePolicy, emailTokenIssuedAt } from './email-outbox-policy.js';

export interface DispatchEmailBatchResult {
  attemptsMade: number;
  sentCount: number;
  failedCount: number;
}

export interface DispatchEmailBatchDeps {
  emailOutbox: EmailOutboxRepository;
  events: EmailEventRepository;
  email: TransactionalEmailSender;
  clock: Clock;
  logger: { error(message: string): void };
  batchSize: number;
  attemptsCap: number;
  backoffBaseMs: number;
  backoffCapMs: number;
  ids: IdGenerator;
  runs: SchedulerRunRepository;
  trigger: 'cron' | 'dev' | 'manual';
}

const transportFromError = (details: unknown) => {
  if (typeof details !== 'object' || details === null) return null;
  const transport = Reflect.get(details, 'transport');
  return transport === 'tenant-ses' || transport === 'smtp' || transport === 'resend' || transport === 'platform' ? transport : null;
};

export const dispatchEmailBatch = async (deps: DispatchEmailBatchDeps): Promise<Result<DispatchEmailBatchResult, AppError>> => {
  const startedAt = deps.clock.nowIso();
  const runId = deps.ids.nextId();
  const emptyTotals = { campaignsTouched: 0, sendsAttempted: 0, sent: 0, failed: 0, skipped: 0, reEnqueued: false };
  await deps.runs.start({ id: runId, kind: 'outbox_dispatch', trigger: deps.trigger, startedAt, finishedAt: null, durationMs: null,
    status: 'running', idle: false, error: null, totals: emptyTotals, createdAt: startedAt });
  const tenantMetrics = new Map<string, { batchSize: number; sent: number; failed: number; errors: string[] }>();
  const deferredRoutes: EmailOutboxDeferral[] = [];
  const claimedIds: string[] = [];
  let attemptsMade = 0;
  let sentCount = 0;
  let failedCount = 0;
  let result: Result<DispatchEmailBatchResult, AppError> | undefined;
  let thrown: unknown;
  try {
    for (let index = 0; index < deps.batchSize; index += 1) {
      const claimed = await deps.emailOutbox.claimBatch({ now: deps.clock.nowIso(), limit: 1, attemptsCap: deps.attemptsCap, runId, excludedRoutes: deferredRoutes, excludedIds: claimedIds,
        onTerminal: (row) => {
          failedCount += 1;
          deps.logger.error(`[email-outbox] terminal failure id=${row.id} attempts=${String(row.attempts)} code=internal`);
        } });
      if (!claimed.ok) { result = claimed; break; }
      const item = claimed.value[0];
      if (item === undefined) break;
      attemptsMade += 1;
      claimedIds.push(item.id);
      if (item.tenantId !== null) {
        const metrics = tenantMetrics.get(item.tenantId) ?? { batchSize: 0, sent: 0, failed: 0, errors: [] };
        metrics.batchSize += 1;
        tenantMetrics.set(item.tenantId, metrics);
      }
      const parsed = emailOutboxPayloadSchema.safeParse(item.payload);
      const initiallyRendered = parsed.success ? renderEmailOutboxPayload(parsed.data) : null;
      if (initiallyRendered?.success && item.tenantId !== null) {
        const now = deps.clock.nowIso();
        await deps.events.append(item.tenantId, emailEventSchema.parse({ id: `${item.id}:rendered:${String(item.attempts)}`,
          tenantId: item.tenantId, mailKind: 'transactional', refId: item.id, type: 'rendered', occurredAt: now,
          meta: { attempt: item.attempts + 1, runId }, createdAt: now }));
      }
      const now = deps.clock.nowIso();
      const deadline = parsed.success ? emailDeadline(item, parsed.data, now) : Date.parse(now);
      let sent: Awaited<ReturnType<TransactionalEmailSender['send']>>;
      if (!parsed.success) {
        sent = err(emailSendError(internal(`Invalid email outbox payload: ${parsed.error.message}`), { kind: 'rejected' }));
      } else if (Date.parse(now) >= deadline) {
        sent = err(emailSendError(internal('Email outbox message exceeded its useful delivery age'), { kind: 'rejected' }));
      } else {
        const rendered = renderEmailOutboxPayload(parsed.data, {
          omitExpiredSignIn: Date.parse(now) >= emailTokenIssuedAt(parsed.data, item.createdAt ?? now) + EMAIL_AUTH_USEFUL_AGE_MS,
        });
        sent = rendered.success ? await deps.email.send({ tenantId: item.tenantId, forcePlatformTransport: isAuthBearingEmailPayload(rendered.payload),
          disableProviderRetries: true, to: item.to, tenantTransportRequired: item.tenantTransportRequired, ...rendered.data })
          : err(emailSendError(internal(`Invalid email outbox payload: ${rendered.error.message}`), { kind: 'rejected' }));
      }
      if (sent.ok) {
        const marked = await deps.emailOutbox.markSent({ id: item.id, sentAt: deps.clock.nowIso(), sesMessageId: sent.value.messageId, transport: sent.value.transport, runId, claimedAttempts: item.attempts, cleanThroughAttempt: item.cleanThroughAttempt ?? (item.attempts === 0 ? 0 : null) });
        if (!marked.ok) { result = marked; break; }
        sentCount += 1;
        if (item.tenantId !== null) {
          const metrics = tenantMetrics.get(item.tenantId);
          if (metrics !== undefined) metrics.sent += 1;
        }
        continue;
      }
      const error: EmailSendError = sent.error;
      const failure = error.sendFailure ?? { kind: 'ambiguous' as const };
      const failedAt = deps.clock.nowIso();
      const policy = emailFailurePolicy({ item, failure, now: failedAt, deadline, attemptsCap: deps.attemptsCap,
        backoffBaseMs: deps.backoffBaseMs, backoffCapMs: deps.backoffCapMs });
      const transport = transportFromError(error.details) ?? item.transport;
      const marked = await deps.emailOutbox.markFailed({ id: item.id, ...policy, failedAt,
        error: error.message, errorCode: error.code, transport, runId, failureKind: failure.kind });
      if (!marked.ok) { result = marked; break; }
      failedCount += 1;
      if (item.tenantId !== null) {
        const metrics = tenantMetrics.get(item.tenantId);
        if (metrics !== undefined) { metrics.failed += 1; metrics.errors.push(marked.value.redacted ? error.code : error.message); }
      }
      if (!policy.retryable || failure.kind === 'blocked' && marked.value.firstBlocked === true) {
        const label = policy.retryable ? 'provider blocked' : 'terminal failure';
        deps.logger.error(marked.value.redacted
          ? `[email-outbox] ${label} id=${item.id} attempts=${String(policy.attempts)} code=${error.code}`
          : `[email-outbox] ${label} id=${item.id} to=${item.to} attempts=${String(policy.attempts)} error=${error.message}`);
      }
      const route = error.deferralRoute ?? (transport !== 'platform' ? 'tenant' : null);
      if (policy.retryable && item.tenantId !== null && route !== null
        && (failure.kind === 'retry_later' || failure.kind === 'blocked') && failure.scope === 'account') {
        const deferral = { tenantId: item.tenantId, ...(route === 'tenant' ? {} : { tenantTransportRequired: route === 'required' }) };
        deferredRoutes.push(deferral);
        await deps.emailOutbox.deferTenant(item.tenantId, { now: failedAt, nextAttemptAt: policy.nextAttemptAt, attemptsCap: deps.attemptsCap,
          ...(deferral.tenantTransportRequired === undefined ? {} : { tenantTransportRequired: deferral.tenantTransportRequired }) });
      }
    }
    result ??= ok({ attemptsMade, sentCount, failedCount });
  } catch (cause) {
    thrown = cause;
  } finally {
    const finishedAt = deps.clock.nowIso();
    const resultError = result !== undefined && !result.ok ? result.error.message : null;
    const thrownError = thrown instanceof Error ? thrown.message : thrown === undefined ? null : String(thrown);
    const error = thrownError ?? resultError;
    await deps.runs.finalize(runId, { finishedAt, durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)),
      status: error === null ? 'completed' : 'failed', idle: attemptsMade === 0 && sentCount === 0 && failedCount === 0 && error === null,
      error, totals: { ...emptyTotals, sendsAttempted: attemptsMade, sent: sentCount, failed: failedCount },
      tenants: [...tenantMetrics.entries()].map(([tenantId, metrics]) => ({ id: deps.ids.nextId(), runId, tenantId, campaignsTouched: 0,
        batchSize: metrics.batchSize, sent: metrics.sent, failed: metrics.failed, skipped: 0,
        budgetComputed: metrics.batchSize, budgetUsed: metrics.batchSize, errors: metrics.errors, createdAt: finishedAt })) });
  }
  if (thrown !== undefined) throw thrown;
  if (result === undefined) throw new Error('Outbox dispatch did not produce a result');
  return result;
};
