import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { ChangeProposalOwnerView, LessonFlagsSentence } from '#core/domain/index.js';

import { en } from '../../../i18n/en.js';
import { LanguageProvider } from '../../../i18n/index.js';
import type { Messages } from '../../../i18n/messages.js';
import { pl } from '../../../i18n/pl.js';
import {
  archivedLessonPreviewOnProposal,
  lessonDurationProposal,
  lessonFlagsGroupProposals,
  lessonPreviewOffProposal,
  lessonPreviewOnProposal,
} from '../../../test/course-proposal-fixtures.js';
import { renderWithProviders } from '../../../test/render.js';
import { languagePreference } from '../../../theme-mode.js';
import { courseReachMessageText } from './course-reach-message.js';
import { ApprovalSummary } from './ProposalApproval.js';
import { GroupItems } from './ProposalCards.js';
import { GroupCourseSentences, ProposalFieldRows } from './ProposalChanges.js';
import { groupReferences } from './proposal-display.js';

type Words = Messages['changeProposals'];

const LANGUAGES = [['en', en.changeProposals], ['pl', pl.changeProposals]] as const;

const normalized = (text: string | null): string => (text ?? '').replace(/\s+/gu, ' ').trim();

const POTTERY = { id: 'course-studio-pottery', title: 'Studio pottery' };

const DURATION: LessonFlagsSentence[] = [
  { kind: 'duration-changed', before: 30, after: 45 },
  { kind: 'duration-readers' },
  { kind: 'duration-current-edition' },
  { kind: 'duration-stale-check' },
  { kind: 'no-grants-change' },
];

const PREVIEW_ON: LessonFlagsSentence[] = [
  { kind: 'preview-on' },
  { kind: 'preview-public-courses', courses: [POTTERY] },
  { kind: 'preview-on-stale-check' },
  { kind: 'no-grants-change' },
];

const HIDDEN_ID = 'course-‮yrettop\u000a';

const withPlacingCourse = (id: string, title: string | null): ChangeProposalOwnerView => {
  const placing = [{ id, publiclyVisible: true, archived: false }];
  return {
    ...lessonPreviewOnProposal,
    effect: { isPreview: { before: false, after: true }, placingCourses: { before: placing, after: placing } },
    accessLabels: { courses: title === null ? [] : [{ id, title }], modules: [], lessons: [] },
  };
};

const HIDDEN_NAMES = [
  ['a course title', withPlacingCourse('course-studio-pottery', 'Studio\u000a‮yrettop'), en.changeProposals.accessName({ name: 'Studio[U+000A][U+202E]yrettop' })],
  ['the id of a course whose title is gone', withPlacingCourse(HIDDEN_ID, null), en.changeProposals.accessGone({ id: 'course-[U+202E]yrettop[U+000A]' })],
] as const;

const expected = (t: Words, sentences: readonly LessonFlagsSentence[]): Array<[string, string]> =>
  sentences.map((sentence) => [sentence.kind, normalized(courseReachMessageText(t, sentence))]);

const sentencesIn = (container: HTMLElement, prefix: string): Array<[string, string]> =>
  within(container).getAllByTestId(new RegExp(`^${prefix}-`, 'u'))
    .map((element) => [String(element.dataset['testid']).replace(`${prefix}-`, ''), normalized(element.textContent)]);

const renderCard = (proposal: ChangeProposalOwnerView) =>
  renderWithProviders(<LanguageProvider><ProposalFieldRows proposal={proposal} pendingProposalId={proposal.id} labelComponent="h3" /></LanguageProvider>);

afterEach(() => languagePreference.save('en'));

describe('the lesson duration and free preview lesson review on the card', () => {
  it.each(LANGUAGES)('states a duration change with who reads it, the edition marker and the stale rule (%s)', (language, t) => {
    languagePreference.save(language);
    renderCard(lessonDurationProposal);
    const review = screen.getByTestId('proposal-course-reach');
    expect(normalized(review.firstElementChild?.textContent ?? null)).toBe(normalized(t.courseReachOnceApproved));
    expect(sentencesIn(review, 'proposal-course-reach')).toEqual(expected(t, DURATION));
  });

  it.each(LANGUAGES)('names the public course of a preview turned on by its title and leaves out the private one (%s)', (language, t) => {
    languagePreference.save(language);
    renderCard(lessonPreviewOnProposal);
    const review = screen.getByTestId('proposal-course-reach');
    expect(sentencesIn(review, 'proposal-course-reach')).toEqual(expected(t, PREVIEW_ON));
    expect(normalized(review.textContent)).toContain('Studio pottery');
    expect(normalized(review.textContent)).not.toContain('course-studio-drafts');
  });

  it.each(LANGUAGES)('names an archived public course and what restoring it opens when no open public course holds the lesson (%s)', (language, t) => {
    languagePreference.save(language);
    renderCard(archivedLessonPreviewOnProposal);
    const review = screen.getByTestId('proposal-course-reach');
    expect(normalized(within(review).getByTestId('proposal-course-reach-preview-archived-courses').textContent))
      .toBe(normalized(courseReachMessageText(t, { kind: 'preview-archived-courses', courses: [POTTERY] })));
    expect(within(review).queryByTestId('proposal-course-reach-preview-public-courses')).toBeNull();
  });

  it('names a course whose title is gone by its id', () => {
    renderCard({ ...lessonPreviewOnProposal, accessLabels: { courses: [], modules: [], lessons: [] } });
    expect(normalized(screen.getByTestId('proposal-course-reach-preview-public-courses').textContent))
      .toBe(normalized(en.changeProposals.lessonFlagsPreviewPublicCourses({ names: en.changeProposals.accessGone({ id: 'course-studio-pottery' }), count: 1 })));
  });

  it.each(HIDDEN_NAMES)('shows the hidden characters of %s as visible text on the card and in the confirmation', (_label, proposal, shown) => {
    const t = en.changeProposals;
    const sentence = t.lessonFlagsPreviewPublicCourses({ names: shown, count: 1 });
    const { unmount } = renderCard(proposal);
    const card = screen.getByTestId('proposal-course-reach-preview-public-courses').textContent ?? '';
    expect(card).toBe(sentence);
    unmount();
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={proposal} /></LanguageProvider>);
    const confirmation = screen.getByTestId('proposal-approve-course-reach-preview-public-courses').textContent ?? '';
    expect(confirmation).toBe(sentence);
    for (const text of [card, confirmation]) expect(text).not.toMatch(/[\u000a‮]/u);
  });

  it.each(LANGUAGES)('states a preview turned off with its stale rule (%s)', (language, t) => {
    languagePreference.save(language);
    renderCard(lessonPreviewOffProposal);
    expect(sentencesIn(screen.getByTestId('proposal-course-reach'), 'proposal-course-reach'))
      .toEqual(expected(t, [{ kind: 'preview-off' }, { kind: 'preview-off-stale-check' }, { kind: 'no-grants-change' }]));
  });

  it.each(LANGUAGES)('lists the stored fields literally when the change cannot be read (%s)', (language, t) => {
    languagePreference.save(language);
    renderCard({ ...lessonDurationProposal, effect: { durationMinutes: { before: 30, after: 60 } } });
    expect(screen.queryByTestId('proposal-course-reach')).toBeNull();
    expect(normalized(screen.getByTestId('proposal-structure-unreadable').textContent)).toBe(normalized(t.lessonFlagsUnreadable));
  });

  it('lists the stored fields literally when the rows receive no target', () => {
    const { id, operation, input, effect } = lessonDurationProposal;
    renderWithProviders(<LanguageProvider><ProposalFieldRows proposal={{ id, operation, input, effect }} pendingProposalId={id} labelComponent="h3" /></LanguageProvider>);
    expect(screen.queryByTestId('proposal-course-reach')).toBeNull();
    expect(screen.getByTestId('proposal-structure-unreadable')).toBeTruthy();
  });
});

describe('the lesson duration and free preview lesson confirmation', () => {
  it.each(LANGUAGES)('leads with the approval sentence and repeats the sentences of the card (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={lessonPreviewOnProposal} /></LanguageProvider>);
    const summary = screen.getByTestId('proposal-approve-summary');
    expect(normalized(summary.firstElementChild?.textContent ?? null)).toBe(normalized(t.approveCourseStructure));
    expect(sentencesIn(summary, 'proposal-approve-course-reach')).toEqual(expected(t, PREVIEW_ON));
    expect(normalized(summary.textContent)).not.toContain(normalized(t.approveNothingElse));
  });

  it('lists the stored fields and confirms no sentence when the change cannot be read', () => {
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={{ ...lessonPreviewOnProposal, target: { kind: 'lesson', id: 'lesson-studio-other' } }} /></LanguageProvider>);
    const summary = screen.getByTestId('proposal-approve-summary');
    expect(within(summary).queryByTestId(/^proposal-approve-course-reach-/u)).toBeNull();
    expect(within(summary).getByTestId('proposal-structure-unreadable')).toBeTruthy();
  });
});

describe('a group with a lesson duration and a free preview lesson change', () => {
  it.each(LANGUAGES)('shows the sentences on each group item and in each confirmation step (%s)', (language, t) => {
    languagePreference.save(language);
    const references = groupReferences(lessonFlagsGroupProposals);
    renderWithProviders(
      <LanguageProvider>
        <GroupItems items={lessonFlagsGroupProposals} references={references} live />
        <GroupCourseSentences items={lessonFlagsGroupProposals} references={references} />
      </LanguageProvider>,
    );
    const added: LessonFlagsSentence[] = [{ kind: 'duration-added', after: 20 }, ...DURATION.slice(1)];
    expect(sentencesIn(screen.getByTestId('proposal-group-item-proposal-clay-duration'), 'proposal-course-reach')).toEqual(expected(t, added));
    expect(sentencesIn(screen.getByTestId('proposal-group-item-proposal-clay-preview'), 'proposal-course-reach')).toEqual(expected(t, PREVIEW_ON));
    const step = screen.getByTestId('proposal-approve-course-proposal-clay-preview');
    expect(normalized(step.firstElementChild?.textContent ?? null)).toBe(normalized(t.groupStep({ position: 2, operation: t.operation['lesson.set-preview'] })));
    expect(sentencesIn(step, 'proposal-approve-course-reach')).toEqual(expected(t, PREVIEW_ON));
    expect(sentencesIn(screen.getByTestId('proposal-approve-course-proposal-clay-duration'), 'proposal-approve-course-reach')).toEqual(expected(t, added));
  });

  it('lists the stored fields of a group item it cannot read on the item and in its confirmation step', () => {
    const items = lessonFlagsGroupProposals.map((item) => (item.id === 'proposal-clay-preview' ? { ...item, target: { kind: 'module' as const, id: 'lesson-studio-clay' } } : item));
    const references = groupReferences(items);
    renderWithProviders(
      <LanguageProvider>
        <GroupItems items={items} references={references} live />
        <GroupCourseSentences items={items} references={references} />
      </LanguageProvider>,
    );
    expect(within(screen.getByTestId('proposal-group-item-proposal-clay-preview')).getByTestId('proposal-structure-unreadable')).toBeTruthy();
    const step = screen.getByTestId('proposal-approve-course-proposal-clay-preview');
    expect(within(step).queryByTestId(/^proposal-approve-course-reach-/u)).toBeNull();
    expect(within(step).getByTestId('proposal-structure-unreadable')).toBeTruthy();
  });
});
