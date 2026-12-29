import type { CancellationAttemptPublic, CancellationHistory, CancellationPreview } from '#core/domain/index.js';
import type { CancellationCopy } from '#core/domain/subscription-cancellation-copy.en.js';

export const cancellationDate = (instant: string, language: 'en' | 'pl'): string => {
  const date = new Intl.DateTimeFormat(language === 'pl' ? 'pl-PL' : 'en-GB', {
    timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset',
  });
  const parts = date.formatToParts(new Date(instant));
  const offset = (parts.find((part) => part.type === 'timeZoneName')?.value ?? 'GMT').replace('GMT', 'UTC');
  return `${parts.filter((part) => part.type !== 'timeZoneName').map((part) => part.value).join('').trim()} (Europe/Warsaw, ${offset})`;
};
const providerStatus = (status: string, copy: CancellationCopy): string => Object.entries(copy.providerStatuses).find(([key]) => key === status)?.[1] ?? `${copy.providerCode}: ${status}`;
const timingLabel = (timing: 'now' | 'period_end' | null, copy: CancellationCopy): string => timing === null ? copy.observe : copy[timing];
export const cancellationPreviewLines = (preview: CancellationPreview, copy: CancellationCopy, language: 'en' | 'pl'): string[] => {
  const date = cancellationDate(preview.observed.displayedPeriodEnd, language);
  const access = preview.observed.grant.state;
  const timing = preview.timing;
  return [
    `${preview.subscriptionId} / ${preview.providerSubscriptionId}`,
    `${copy.mode}: ${copy.modes[preview.observed.mode]}`,
    `${copy.local}: ${copy.localStatuses[preview.observed.localStatus]}; ${copy.provider}: ${providerStatus(preview.observed.providerStatus, copy)}${preview.observed.providerCancelAtPeriodEnd ? ` / ${copy.scheduledFlag}` : ''}`,
    ...(timing === null ? [copy.observe] : [copy[timing]]), `${copy.recordedEnd}: ${date}`,
    ...(preview.mismatch ? [copy.mismatch] : []), ...(preview.blocker === null ? [] : [copy[preview.blocker]]),
    ...(access === 'active' ? timing === 'now' ? [copy.activeNow, copy.nowQualification(date)] : timing === 'period_end' ? [copy.activePeriodEnd(date)] : [] : [copy[access]]),
    ...(['past_due', 'unpaid'].includes(preview.observed.providerStatus) ? [copy.pastDue] : []),
    ...(preview.observed.grant.startsAt === null ? [] : [`${copy.grantStart}: ${cancellationDate(preview.observed.grant.startsAt, language)}`]),
    ...(preview.observed.grant.expiresAt === null ? [] : [`${copy.grantEnd}: ${cancellationDate(preview.observed.grant.expiresAt, language)}`]),
    ...(timing === 'now' || timing === 'period_end' ? [copy.collectionWarning] : []),
    ...(timing === 'period_end' ? [`${copy.providerEnd}: ${cancellationDate(preview.observed.providerPeriodEnd, language)}`, copy.collectionUntil(cancellationDate(preview.observed.providerPeriodEnd, language))] : []), copy.accessPending,
  ];
};
export const cancellationHistoryLines = (history: CancellationHistory, copy: CancellationCopy, language: 'en' | 'pl'): string[] => [
  `${copy.currentGrant}: ${history.currentGrant.id ?? '—'} / ${copy.grantStates[history.currentGrant.state]} / ${copy.grantEnd}: ${history.currentGrant.expiresAt === null ? '—' : cancellationDate(history.currentGrant.expiresAt, language)}`,
  ...(history.currentGrant.startsAt === null ? [] : [`${copy.grantStart}: ${cancellationDate(history.currentGrant.startsAt, language)}`]),
  ...(history.effectiveAttempt === null ? [] : [`${copy.historicalConfirmation}: ${timingLabel(history.effectiveAttempt.result?.confirmedTiming ?? history.effectiveAttempt.request.timing, copy)} / ${history.effectiveAttempt.id} / ${cancellationDate(history.effectiveAttempt.result?.observedAt ?? history.effectiveAttempt.requestedAt, language)}${history.effectiveAttempt.result?.observedCancellationAt == null ? '' : ` / ${cancellationDate(history.effectiveAttempt.result.observedCancellationAt, language)}`}`]),
];
export const cancellationAttemptLines = (attempt: CancellationAttemptPublic, copy: CancellationCopy, language: 'en' | 'pl'): string[] => [
  `${copy.reference}: ${attempt.id}`, `${attempt.request.timing === null ? copy.observe : copy[attempt.request.timing]} / ${cancellationDate(attempt.requestedAt, language)} / ${copy.states[attempt.state]}`,
  ...(attempt.result?.diagnostic === 'paused_schedule_refused' ? [copy.pausedRefused] : []), ...(attempt.result?.diagnostic === 'period_changed' ? [copy.periodChanged] : []),
  ...(attempt.result?.diagnostic === 'ambiguous_period' ? [copy.ambiguousPeriod] : []),
  ...(attempt.result?.requestedProviderPeriodEnd == null ? [] : [`${copy.requestedProviderPeriodEnd}: ${cancellationDate(attempt.result.requestedProviderPeriodEnd, language)}`]),
  ...(attempt.result?.observedProviderPeriodEnd == null ? [] : [`${copy.providerPeriodEnd}: ${cancellationDate(attempt.result.observedProviderPeriodEnd, language)}`]),
  ...(attempt.result?.observedCancellationAt == null ? [] : [`${copy.providerEnd}: ${cancellationDate(attempt.result.observedCancellationAt, language)}`]),
  ...(attempt.state === 'unconfirmed' ? [copy.unconfirmed] : []), ...(attempt.superseded ? [copy.superseded] : []), copy.accessPending,
];
