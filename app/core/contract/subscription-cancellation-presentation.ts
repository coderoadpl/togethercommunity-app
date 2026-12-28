import type { CancellationAttemptPublic, CancellationHistory, CancellationPreview } from '#core/domain/index.js';
import type { CancellationCopy } from '#core/domain/subscription-cancellation-copy.en.js';

export const cancellationDate = (instant: string, language: 'en' | 'pl'): string => {
  const date = new Intl.DateTimeFormat(language === 'pl' ? 'pl-PL' : 'en-GB', {
    timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset',
  });
  const parts = date.formatToParts(new Date(instant));
  const offset = (parts.find((part) => part.type === 'timeZoneName')?.value ?? 'GMT').replace('GMT', 'UTC');
  return `${parts.filter((part) => part.type !== 'timeZoneName').map((part) => part.value).join('').trim()} (Europe/Warsaw, ${offset})`;
};
export const cancellationPreviewLines = (preview: CancellationPreview, copy: CancellationCopy, language: 'en' | 'pl'): string[] => {
  const date = cancellationDate(preview.expected.displayedPeriodEnd, language);
  const access = preview.expected.grant.state;
  return [
    `${preview.subscriptionId} / ${preview.providerSubscriptionId}`,
    `${copy.mode}: ${preview.expected.mode}`,
    `${copy.local}: ${preview.expected.localStatus}; ${copy.provider}: ${preview.expected.providerStatus}${preview.expected.providerCancelAtPeriodEnd ? ' / cancel_at_period_end' : ''}`,
    copy[preview.timing], `${copy.recordedEnd}: ${date}`,
    ...(preview.mismatch ? [copy.mismatch] : []),
    ...(preview.blocker === null ? [] : [copy[preview.blocker]]),
    ...(access === 'active' ? preview.timing === 'now' ? [copy.activeNow, copy.nowQualification(date)] : [copy.activePeriodEnd(date)] : [copy[access]]),
    ...(['past_due', 'unpaid'].includes(preview.expected.providerStatus) ? [copy.pastDue] : []),
    ...(preview.timing === 'now' ? [copy.collectionWarning] : []), copy.accessPending,
  ];
};
export const cancellationHistoryLines = (history: CancellationHistory, copy: CancellationCopy, language: 'en' | 'pl'): string[] => [
  `${copy.currentGrant}: ${history.currentGrant.id ?? '—'} / ${copy.grantStates[history.currentGrant.state]} / ${history.currentGrant.expiresAt === null ? '—' : cancellationDate(history.currentGrant.expiresAt, language)}`,
  ...(history.effectiveAttempt === null ? [] : [`${copy.historicalConfirmation}: ${copy[history.effectiveAttempt.result?.confirmedTiming ?? history.effectiveAttempt.request.timing]} / ${history.effectiveAttempt.id}`]),
];
export const cancellationAttemptLines = (attempt: CancellationAttemptPublic, copy: CancellationCopy, language: 'en' | 'pl'): string[] => [
  `${copy.reference}: ${attempt.id}`, `${copy[attempt.request.timing]} / ${cancellationDate(attempt.requestedAt, language)} / ${copy.states[attempt.state]}`,
  ...(attempt.result?.diagnostic === 'paused_schedule_refused' ? [copy.pausedRefused] : []),
  ...(attempt.result?.diagnostic === 'period_changed' ? [copy.periodChanged] : []),
  ...(attempt.result?.diagnostic === 'ambiguous_period' ? [copy.ambiguousPeriod] : []),
  ...(attempt.result?.observedProviderPeriodEnd == null ? [] : [`${copy.provider}: ${cancellationDate(attempt.result.observedProviderPeriodEnd, language)}`]),
  ...(attempt.result?.observedCancellationAt == null ? [] : [`${copy.recordedEnd}: ${cancellationDate(attempt.result.observedCancellationAt, language)}`]),
  ...(attempt.state === 'unconfirmed' ? [copy.unconfirmed] : []), ...(attempt.superseded ? [copy.superseded] : []), copy.accessPending,
];
