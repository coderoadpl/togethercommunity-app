import { describe, expect, it } from 'vitest';
import { cancellationExamplePublicAttempt, cancellationExamplePreview } from '#core/domain/subscription-cancellation.fixture.js';
import { cancellationEn } from '#core/domain/subscription-cancellation-copy.en.js';
import { cancellationPl } from '#core/domain/subscription-cancellation-copy.pl.js';
import { cancellationAttemptLines, cancellationDate, cancellationPreviewLines } from './subscription-cancellation-presentation.js';

describe('subscription cancellation presentation in both languages', () => {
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
