import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { ChangeProposalOwnerView, CourseDescriptionSentence } from '#core/domain/index.js';

import { en } from '../../../i18n/en.js';
import { LanguageProvider } from '../../../i18n/index.js';
import type { Messages } from '../../../i18n/messages.js';
import { pl } from '../../../i18n/pl.js';
import {
  courseDescriptionClearedProposal,
  courseDescriptionGroupProposals,
  courseDescriptionProposal,
} from '../../../test/course-proposal-fixtures.js';
import { renderWithProviders } from '../../../test/render.js';
import { languagePreference } from '../../../theme-mode.js';
import { courseReachMessageText } from './course-reach-message.js';
import { ApprovalSummary } from './ProposalApproval.js';
import { GroupItems } from './ProposalCards.js';
import { GroupCourseSentences, ProposalFieldRows, TargetLine } from './ProposalChanges.js';
import { groupReferences } from './proposal-display.js';

type Words = Messages['changeProposals'];

const LANGUAGES = [['en', en.changeProposals], ['pl', pl.changeProposals]] as const;

const normalized = (text: string | null): string => (text ?? '').replace(/\s+/gu, ' ').trim();

const TAIL: CourseDescriptionSentence[] = [{ kind: 'description-stale-check' }, { kind: 'no-grants-change' }];

const SET_PUBLIC: CourseDescriptionSentence[] = [{ kind: 'description-set' }, { kind: 'description-readers-public' }, ...TAIL];

const expected = (t: Words, sentences: readonly CourseDescriptionSentence[]): Array<[string, string]> =>
  sentences.map((sentence) => [sentence.kind, normalized(courseReachMessageText(t, sentence))]);

const sentencesIn = (container: HTMLElement, prefix: string): Array<[string, string]> =>
  within(container).getAllByTestId(new RegExp(`^${prefix}-`, 'u'))
    .map((element) => [String(element.dataset['testid']).replace(`${prefix}-`, ''), normalized(element.textContent)]);

const columnTexts = (container: HTMLElement): string[] =>
  Array.from(within(container).getByTestId('proposal-course-description-text').querySelectorAll('bdi'), (element) => element.textContent ?? '');

const renderCard = (proposal: ChangeProposalOwnerView) =>
  renderWithProviders(<LanguageProvider><ProposalFieldRows proposal={proposal} pendingProposalId={proposal.id} labelComponent="h3" /></LanguageProvider>);

const withDescription = (before: string, after: string): ChangeProposalOwnerView => ({
  ...courseDescriptionProposal,
  input: { id: 'course-studio-sketching', description: after },
  effect: { ...courseDescriptionProposal.effect, description: { before, after } },
});

afterEach(() => languagePreference.save('en'));

describe('the course description review on the card', () => {
  it.each(LANGUAGES)('states the new text, who reads it on a public course, the stale rule and the grants, then both texts (%s)', (language, t) => {
    languagePreference.save(language);
    renderCard(courseDescriptionProposal);
    const review = screen.getByTestId('proposal-course-description');
    expect(normalized(review.firstElementChild?.textContent ?? null)).toBe(normalized(t.courseReachOnceApproved));
    expect(sentencesIn(review, 'proposal-course-reach')).toEqual(expected(t, SET_PUBLIC));
    expect(columnTexts(review)).toEqual(['Draw people from life.', 'Draw people from life.\nBring a pencil & a <b>sketchbook</b>.']);
    expect(review.querySelector('b')).toBeNull();
  });

  it.each(LANGUAGES)('states a removed description of an archived private course and shows the empty text as empty (%s)', (language, t) => {
    languagePreference.save(language);
    renderCard(courseDescriptionClearedProposal);
    const review = screen.getByTestId('proposal-course-description');
    expect(sentencesIn(review, 'proposal-course-reach'))
      .toEqual(expected(t, [{ kind: 'description-cleared' }, { kind: 'description-readers-archived', publiclyVisible: false }, ...TAIL]));
    expect(normalized(within(review).getByTestId('proposal-course-description-text').textContent)).toContain(normalized(t.emptyValue));
  });

  it('shows line-control and bidi characters of the current text as visible labels and keeps its line breaks', () => {
    renderCard(withDescription('Akademia\r\nclay\u2066\u2028glaze\u202e', 'Studio <i>pottery</i>\n<script>alert(1)</script>'));
    const review = screen.getByTestId('proposal-course-description');
    expect(columnTexts(review)).toEqual(['Akademia[U+000D]\nclay[U+2066][U+2028]glaze[U+202E]', 'Studio <i>pottery</i>\n<script>alert(1)</script>']);
    expect(review.querySelector('i, script')).toBeNull();
    expect(review.textContent).not.toMatch(/[\r\u2066\u2028\u202e]/u);
  });

  it.each(LANGUAGES)('labels the stored text as the text at submission and the target line names the course and its id (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><TargetLine proposal={courseDescriptionProposal} inline /><ProposalFieldRows proposal={courseDescriptionProposal} pendingProposalId={courseDescriptionProposal.id} labelComponent="h3" /></LanguageProvider>);
    const text = normalized(screen.getByTestId('proposal-course-description-text').textContent);
    expect(text).toContain(normalized(t.columnAtSubmission));
    expect(text).not.toContain(normalized(t.columnNow));
    expect(normalized(screen.getByTestId('proposal-target-id').textContent)).toBe(normalized(t.targetId({ id: 'course-studio-sketching' })));
  });

  it.each(LANGUAGES)('lists the stored fields literally when the change cannot be read (%s)', (language, t) => {
    languagePreference.save(language);
    const opened = { ...courseDescriptionProposal.effect, publiclyVisible: { before: false, after: true } };
    renderCard({ ...courseDescriptionProposal, effect: opened });
    expect(screen.queryByTestId('proposal-course-description')).toBeNull();
    expect(normalized(screen.getByTestId('proposal-structure-unreadable').textContent)).toBe(normalized(t.courseDescriptionUnreadable));
  });
});

describe('the course description confirmation', () => {
  it.each(LANGUAGES)('leads with the course and repeats the sentences and both texts of the card (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={courseDescriptionProposal} /></LanguageProvider>);
    const summary = screen.getByTestId('proposal-approve-summary');
    expect(normalized(summary.firstElementChild?.textContent ?? null)).toBe(normalized(t.approveCourseReach({ course: 'Sketching from life' })));
    expect(sentencesIn(summary, 'proposal-approve-course-reach')).toEqual(expected(t, SET_PUBLIC));
    expect(columnTexts(summary)).toEqual(['Draw people from life.', 'Draw people from life.\nBring a pencil & a <b>sketchbook</b>.']);
    expect(normalized(summary.textContent)).not.toContain(normalized(t.approveNothingElse));
  });

  it('names the course id on the confirmation target line', () => {
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={courseDescriptionProposal} /></LanguageProvider>);
    expect(normalized(screen.getByTestId('proposal-target-id').textContent)).toBe(normalized(en.changeProposals.targetId({ id: 'course-studio-sketching' })));
  });

  it('shows a stored row that sets the description beside a reach field as unreadable, with its stored fields and no reach sentence', () => {
    const mixed: ChangeProposalOwnerView = {
      ...courseDescriptionProposal,
      input: { id: 'course-studio-sketching', description: 'Weekly studio sessions.', salesUrl: 'https://example.test/sale' },
      effect: { ...courseDescriptionProposal.effect, salesUrl: { before: null, after: 'https://example.test/sale' } },
    };
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={mixed} /></LanguageProvider>);
    const summary = screen.getByTestId('proposal-approve-summary');
    expect(normalized(within(summary).getByTestId('proposal-structure-unreadable').textContent)).toBe(normalized(en.changeProposals.courseDescriptionUnreadable));
    expect(summary.textContent).toContain('https://example.test/sale');
    expect(within(summary).queryByTestId(/^proposal-approve-course-reach-/u)).toBeNull();
    expect(normalized(summary.textContent)).not.toContain(normalized(en.changeProposals.approveCourseReach({ course: 'Sketching from life' })));
  });

  it('lists the stored fields and confirms no sentence when the change cannot be read', () => {
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={{ ...courseDescriptionProposal, target: { kind: 'course', id: 'course-studio-other' } }} /></LanguageProvider>);
    const summary = screen.getByTestId('proposal-approve-summary');
    expect(within(summary).queryByTestId(/^proposal-approve-course-reach-/u)).toBeNull();
    expect(within(summary).getByTestId('proposal-structure-unreadable')).toBeTruthy();
  });
});

describe('a group with a course description change and a rename of the same course', () => {
  it.each(LANGUAGES)('shows the description review on its item and in its confirmation step, beside the rename review (%s)', (language, t) => {
    languagePreference.save(language);
    const references = groupReferences(courseDescriptionGroupProposals);
    renderWithProviders(
      <LanguageProvider>
        <GroupItems items={courseDescriptionGroupProposals} references={references} live />
        <GroupCourseSentences items={courseDescriptionGroupProposals} references={references} />
      </LanguageProvider>,
    );
    const item = screen.getByTestId('proposal-group-item-proposal-sketching-description');
    expect(sentencesIn(within(item).getByTestId('proposal-course-description'), 'proposal-course-reach')).toEqual(expected(t, SET_PUBLIC));
    expect(normalized(within(item).getByTestId('proposal-course-description-text').textContent)).toContain(normalized(t.emptyValue));
    const step = screen.getByTestId('proposal-approve-course-proposal-sketching-description');
    expect(normalized(step.firstElementChild?.textContent ?? null)).toBe(normalized(t.groupStep({ position: 1, operation: t.courseDescriptionUpdateTitle })));
    expect(sentencesIn(step, 'proposal-approve-course-reach')).toEqual(expected(t, SET_PUBLIC));
    expect(screen.getByTestId('proposal-approve-course-proposal-sketching-rename')).toBeTruthy();
  });

  it('lists the stored fields of a description item it cannot read on the item and in its confirmation step', () => {
    const items = courseDescriptionGroupProposals.map((entry) => (entry.id === 'proposal-sketching-description' ? { ...entry, target: { kind: 'course' as const, id: 'course-studio-other' } } : entry));
    const references = groupReferences(items);
    renderWithProviders(
      <LanguageProvider>
        <GroupItems items={items} references={references} live />
        <GroupCourseSentences items={items} references={references} />
      </LanguageProvider>,
    );
    expect(within(screen.getByTestId('proposal-group-item-proposal-sketching-description')).getByTestId('proposal-structure-unreadable')).toBeTruthy();
    const step = screen.getByTestId('proposal-approve-course-proposal-sketching-description');
    expect(within(step).queryByTestId(/^proposal-approve-course-reach-/u)).toBeNull();
  });
});
