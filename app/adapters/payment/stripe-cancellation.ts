import {
  cancellationProviderStateSchema, cancellationStripeObjectSchema, cancellationStripeFailureSchema, type CancellationProviderOutcome,
} from '#core/domain/subscription-cancellation.js';
export const cancellationObservation = (raw: unknown): CancellationProviderOutcome => {
  const parsed = cancellationStripeObjectSchema.safeParse(raw);
  if (!parsed.success) return { kind: 'unknown', diagnostic: 'invalid_observation' };
  const value = parsed.data;
  const ends = value.items?.data.map((item) => item.current_period_end) ?? [];
  const periods = new Set([...ends, ...(value.current_period_end === undefined ? [] : [value.current_period_end])]);
  if ([...periods].some((period) => period * 1000 > 8_640_000_000_000_000)) return { kind: 'unknown', diagnostic: 'invalid_observation' };
  if (periods.size > 1) return { kind: 'unknown', diagnostic: 'ambiguous_period' };
  const periodEnd = value.current_period_end ?? ends[0] ?? (['canceled', 'incomplete_expired'].includes(value.status) ? value.ended_at : null);
  if (periodEnd === null || periodEnd * 1000 > 8_640_000_000_000_000 ||
    [value.cancel_at, value.ended_at].some((date) => date != null && date * 1000 > 8_640_000_000_000_000)) return { kind: 'unknown', diagnostic: 'invalid_observation' };
  const state = cancellationProviderStateSchema.safeParse({
    scheduleId: typeof value.schedule === 'string' ? value.schedule : value.schedule?.id ?? null,
    id: value.id, status: value.status, mode: value.livemode ? 'live' : 'test',
    cancelAtPeriodEnd: value.cancel_at_period_end, currentPeriodEnd: new Date(periodEnd * 1000).toISOString(),
    cancelAt: value.cancel_at == null ? null : new Date(value.cancel_at * 1000).toISOString(),
    endedAt: value.ended_at == null ? null : new Date(value.ended_at * 1000).toISOString(),
    customerId: typeof value.customer === 'string' ? value.customer : value.customer?.id ?? null,
    metadataTenantId: value.metadata?.tenantId ?? null,
  });
  return state.success ? { kind: 'observed', state: state.data } : { kind: 'unknown', diagnostic: 'invalid_observation' };
};
export const cancellationFailure = (cause: unknown): CancellationProviderOutcome => {
  const parsed = cancellationStripeFailureSchema.safeParse(cause);
  if (!parsed.success) return { kind: 'unknown', diagnostic: 'provider_unavailable' };
  const { statusCode, code, message } = parsed.data;
  if (statusCode === 404 || code === 'resource_missing' || /already canceled|canceled subscription/iu.test(message ?? '')) {
    return { kind: 'missing', diagnostic: 'provider_missing' };
  }
  return statusCode !== undefined && statusCode >= 400 && statusCode < 500 && statusCode !== 408 && statusCode !== 409 && statusCode !== 429
    ? { kind: 'refused', diagnostic: 'provider_refused' }
    : { kind: 'unknown', diagnostic: 'provider_unavailable' };
};
