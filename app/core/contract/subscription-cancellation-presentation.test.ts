import { describe, expect, it } from 'vitest';
import { cancellationExamplePublicAttempt, cancellationExamplePreview } from '#core/domain/subscription-cancellation.fixture.js';
import { cancellationEn } from '#core/domain/subscription-cancellation-copy.en.js';
import { cancellationPl } from '#core/domain/subscription-cancellation-copy.pl.js';
import { cancellationAttemptLines, cancellationDate, cancellationPreviewLines } from './subscription-cancellation-presentation.js';

describe('subscription cancellation presentation in both languages', () => {
  it('localizes known provider/local statuses, payment modes and the scheduling flag in Polish', () => {
    for (const status of ['active', 'past_due', 'canceled'] as const) for (const mode of ['live', 'test'] as const) {
      const preview = cancellationExamplePreview(); preview.observed.localStatus = status; preview.observed.providerStatus = status;
      preview.observed.mode = mode; preview.observed.providerCancelAtPeriodEnd = true;
      const lines = cancellationPreviewLines(preview, cancellationPl, 'pl').join('\n');
      expect(lines).not.toMatch(/\b(?:active|past_due|canceled|live|test|cancel_at_period_end)\b/u);
      expect(lines).toContain(cancellationPl.localStatuses[status]); expect(lines).toContain(cancellationPl.modes[mode]); expect(lines).toContain(cancellationPl.scheduledFlag);
    }
  });
  it('warns about collection until provider date rather than the earlier access bound for every access state in both languages', () => {
    for (const language of ['en', 'pl'] as const) for (const state of ['active', 'upcoming', 'lifetime', 'expired', 'missing'] as const) {
      const copy = language === 'en' ? cancellationEn : cancellationPl;
      const preview = cancellationExamplePreview(); preview.timing = 'period_end'; preview.observed.grant.state = state;
      preview.observed.displayedPeriodEnd = '1998-07-15T00:00:00.000Z';
      const lines = cancellationPreviewLines(preview, copy, language);
      const date = cancellationDate(preview.observed.providerPeriodEnd, language);
      const position = lines.indexOf(`${copy.providerEnd}: ${date}`);
      expect(lines[position + 1]).toBe(copy.collectionUntil(date)); expect(lines).toContain(copy.collectionWarning);
      expect(lines).not.toContain(copy.collectionUntil(cancellationDate(preview.observed.displayedPeriodEnd, language)));
    }
  });
  it.each(['en', 'pl'] as const)('keeps actual cancellation, provider period and accepted period distinct in %s', (language) => {
    const copy = language === 'en' ? cancellationEn : cancellationPl;
    const attempt = cancellationExamplePublicAttempt();
    if (attempt.result === null) throw new Error('Missing fixture');
    const canceledAt = '1998-07-01T10:00:00.000Z'; const period = '1998-08-01T00:00:00.000Z';
    attempt.state = 'confirmed'; attempt.result.outcome = 'confirmed'; attempt.result.confirmedTiming = 'now';
    attempt.result.observedProviderPeriodEnd = period; attempt.result.observedCancellationAt = canceledAt;
    expect(cancellationAttemptLines(attempt, copy, language)).toContain(`${copy.providerEnd}: ${cancellationDate(canceledAt, language)}`);
    expect(cancellationAttemptLines(attempt, copy, language)).toContain(`${copy.providerPeriodEnd}: ${cancellationDate(period, language)}`);
    expect(cancellationAttemptLines(attempt, copy, language).some((line) => line.startsWith(`${copy.recordedEnd}:`))).toBe(false);
    attempt.state = 'state_changed'; attempt.result.outcome = 'state_changed'; attempt.result.confirmedTiming = null; attempt.result.observedCancellationAt = null;
    expect(cancellationAttemptLines(attempt, copy, language).some((line) => line.startsWith(`${copy.providerEnd}:`))).toBe(false);
    attempt.state = 'provider_state_mismatch'; attempt.result.outcome = 'provider_state_mismatch'; attempt.result.diagnostic = 'period_changed';
    attempt.result.requestedProviderPeriodEnd = period; attempt.result.observedProviderPeriodEnd = '1998-09-01T00:00:00.000Z';
    attempt.result.observedCancellationAt = '1998-09-02T00:00:00.000Z';
    const lines = cancellationAttemptLines(attempt, copy, language);
    expect(lines).toContain(`${copy.requestedProviderPeriodEnd}: ${cancellationDate(period, language)}`);
    expect(lines).toContain(`${copy.providerPeriodEnd}: ${cancellationDate(attempt.result.observedProviderPeriodEnd, language)}`);
    expect(lines).toContain(`${copy.providerEnd}: ${cancellationDate(attempt.result.observedCancellationAt, language)}`);
    expect(lines).toContain(copy.periodChanged);
  });
  it('names the Warsaw zone and the actual summer and winter offsets rather than the host zone', () => {
    for (const language of ['en', 'pl'] as const) {
      expect(cancellationDate('1998-07-01T10:00:00.000Z', language)).toContain('12:00:00 (Europe/Warsaw, UTC+02:00)');
      expect(cancellationDate('1998-01-01T10:00:00.000Z', language)).toContain('11:00:00 (Europe/Warsaw, UTC+01:00)');
    }
  });
  it.each(['en', 'pl'] as const)('shows both states, timing, exact earlier end and qualifications in %s', (language) => {
    const copy = language === 'en' ? cancellationEn : cancellationPl;
    const preview = cancellationExamplePreview(); preview.expected.providerStatus = 'past_due'; preview.mismatch = true;
    const lines = cancellationPreviewLines(preview, copy, language);
    expect(lines).toContain(`${copy.recordedEnd}: ${cancellationDate(preview.expected.displayedPeriodEnd, language)}`);
    expect(lines).toContain(copy.activeNow); expect(lines).toContain(copy.nowQualification(cancellationDate(preview.expected.displayedPeriodEnd, language)));
    expect(lines).toContain(copy.pastDue); expect(lines).toContain(copy.mismatch); expect(lines).toContain(copy.accessPending);
    expect(lines).toContain(copy.collectionWarning);
    preview.timing = 'period_end';
    const scheduled = cancellationPreviewLines(preview, copy, language);
    expect(scheduled).toContain(copy.activePeriodEnd(cancellationDate(preview.expected.displayedPeriodEnd, language)));
    expect(scheduled).not.toContain(copy.activeNow);
  });
  it.each(['lifetime', 'expired', 'missing', 'upcoming'] as const)('does not promise an access change for %s in either language', (state) => {
    for (const language of ['en', 'pl'] as const) {
      const copy = language === 'en' ? cancellationEn : cancellationPl;
      for (const timing of ['now', 'period_end'] as const) {
        const preview = cancellationExamplePreview(); preview.expected.grant.state = state; preview.timing = timing;
        const lines = cancellationPreviewLines(preview, copy, language);
        expect(lines).toContain(copy[state]); expect(lines).not.toContain(copy.activeNow);
        expect(lines).not.toContain(copy.activePeriodEnd(cancellationDate(preview.expected.displayedPeriodEnd, language)));
      }
    }
  });
  it('keeps unconfirmed, paused refusals and access processing explicit without raw diagnostics', () => {
    for (const language of ['en', 'pl'] as const) {
      const copy = language === 'en' ? cancellationEn : cancellationPl;
      const attempt = cancellationExamplePublicAttempt();
      expect(cancellationAttemptLines(attempt, copy, language)).toContain(copy.unconfirmed);
      if (attempt.result === null) throw new Error('Missing test result');
      attempt.state = 'refused'; attempt.result.outcome = 'refused'; attempt.result.diagnostic = 'paused_schedule_refused';
      expect(cancellationAttemptLines(attempt, copy, language)).toContain(copy.pausedRefused);
      attempt.state = 'state_changed'; attempt.result.outcome = 'state_changed'; attempt.result.diagnostic = 'period_changed';
      attempt.result.observedProviderPeriodEnd = '1998-09-01T00:00:00.000Z';
      const changed = cancellationAttemptLines(attempt, copy, language);
      expect(changed).toContain(copy.periodChanged);
      expect(changed.some((line) => line.includes(cancellationDate('1998-09-01T00:00:00.000Z', language)))).toBe(true);
      attempt.state = 'unconfirmed'; attempt.result.outcome = 'unconfirmed'; attempt.result.diagnostic = 'ambiguous_period';
      expect(cancellationAttemptLines(attempt, copy, language)).toContain(copy.ambiguousPeriod);
    }
  });
});
