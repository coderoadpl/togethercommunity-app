import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { knownChangeProposalTargetKind, type ChangeProposalOwnerView } from '#core/domain/index.js';

import { en } from '../../../i18n/en.js';
import { LanguageProvider } from '../../../i18n/index.js';
import type { Messages } from '../../../i18n/messages.js';
import { pl } from '../../../i18n/pl.js';
import { appliedStructureGroupProposals, lessonCreateProposal, structureGroupProposals } from '../../../test/course-proposal-fixtures.js';
import { renderWithProviders } from '../../../test/render.js';
import { languagePreference } from '../../../theme-mode.js';
import { ApprovalSummary } from './ProposalApproval.js';
import { ProposalFieldRows } from './ProposalChanges.js';
import { GroupCourseSentences, type CourseStructureGroup } from './ProposedCourse.js';

type Words = Messages['changeProposals'];

type Proposal = ChangeProposalOwnerView;

type Expected = ReadonlyArray<readonly [string, string]>;

const LANGUAGES = [['en', en.changeProposals], ['pl', pl.changeProposals]] as const;

const normalized = (text: string | null): string => (text ?? '').replace(/\s+/gu, ' ').trim();

const names = (t: Words, titles: readonly string[]): string => titles.map((name) => t.accessName({ name })).join(', ');

const items: readonly Proposal[] = structureGroupProposals;

const itemAt = (index: number): Proposal => {
  const item = items[index];
  if (item === undefined) throw new Error(`fixture item ${String(index)}`);
  return item;
};

const clay = itemAt(1);

const glaze = itemAt(2);

const kiln = itemAt(3);

const basics = itemAt(4);

const firing = itemAt(5);

const inGroup = (proposal: Proposal, members: readonly Proposal[] = items): CourseStructureGroup =>
  ({ items: members, index: members.findIndex((member) => member.id === proposal.id) });

const lessonSentences = (t: Words, name: string, placedLater: boolean): Expected => [
  ['lesson-created', t.courseStructureLessonCreated({ name })],
  ['lesson-unplaced', t.courseStructureLessonUnplaced],
  ...(placedLater ? [['lesson-placed-later', t.courseStructureLessonPlacedLater] as const] : []),
  ['staff-open-new-lessons', t.courseStructureStaffOpen],
];

const basicsSentences = (t: Words): Expected => [
  ['module-created', t.courseStructureModuleCreated({ name: 'Part 1 - Basics', step: 1 })],
  ['module-chapter', t.courseStructureChapter({ position: 1, name: 'Start', lessons: names(t, ['Glaze', 'Clay']) })],
  ['module-chapter', t.courseStructureChapterEmpty({ position: 2, name: 'Empty' })],
  ['module-position', t.courseStructureFirstModule],
  ['staff-open-new-lessons', t.courseStructureStaffOpen],
];

const firingSentences = (t: Words): Expected => [
  ['module-created', t.courseStructureModuleCreated({ name: 'Firing', step: 1 })],
  ['module-chapter', t.courseStructureChapter({ position: 1, name: 'Heat', lessons: names(t, ['Kiln']) })],
  ['module-position', t.courseStructureAfterSteps({ steps: [5] })],
  ['staff-open-new-lessons', t.courseStructureStaffOpen],
];

const renderCard = (proposal: Proposal, group: CourseStructureGroup | undefined, pending = true) => {
  const kind = knownChangeProposalTargetKind(proposal.target.kind);
  return renderWithProviders(
    <LanguageProvider>
      <ProposalFieldRows proposal={proposal} {...(kind === null ? {} : { targetKind: kind })} pendingProposalId={pending ? proposal.id : null} group={group} />
    </LanguageProvider>,
  );
};

const shownSentences = (): Array<[string, string]> =>
  within(screen.getByTestId('proposal-course-reach')).getAllByTestId(/^proposal-course-reach-/u)
    .map((element) => [String(element.dataset['testid']).replace('proposal-course-reach-', ''), normalized(element.textContent)]);

const sentencesOnCard = (proposal: Proposal, group: CourseStructureGroup | undefined): Array<[string, string]> => {
  const { unmount } = renderCard(proposal, group);
  const shown = shownSentences();
  unmount();
  return shown;
};

const asShown = (expected: Expected): Array<[string, string]> => expected.map(([kind, text]) => [kind, normalized(text)]);

const noChapters: Proposal = {
  ...basics,
  id: 'proposal-ceramics-bare',
  input: { ...basics.input, chapters: [] },
  effect: { ...basics.effect, chapters: { before: null, after: [] } },
};

afterEach(() => languagePreference.save('en'));

describe('the course structure review on the card', () => {
  it.each(LANGUAGES)('states each new lesson, that it is empty and unplaced, that a later step places it, and the staff sentence (%s)', (language, t) => {
    languagePreference.save(language);
    for (const [lesson, name] of [[clay, 'Clay'], [glaze, 'Glaze'], [kiln, 'Kiln']] as const) {
      expect(sentencesOnCard(lesson, inGroup(lesson)), lesson.id).toEqual(asShown(lessonSentences(t, name, true)));
    }
  });

  it.each(LANGUAGES)('says nothing of a later step for a lesson no later step places, alone or in a group (%s)', (language, t) => {
    languagePreference.save(language);
    expect(sentencesOnCard(lessonCreateProposal, undefined)).toEqual(asShown(lessonSentences(t, 'Wheel throwing', false)));
    const withoutModules = items.slice(0, 4);
    expect(sentencesOnCard(clay, inGroup(clay, withoutModules))).toEqual(asShown(lessonSentences(t, 'Clay', false)));
  });

  it.each(LANGUAGES)('states each new module with its course step, its chapters and lessons in order and its place after earlier modules (%s)', (language, t) => {
    languagePreference.save(language);
    expect(sentencesOnCard(basics, inGroup(basics))).toEqual(asShown(basicsSentences(t)));
    expect(sentencesOnCard(firing, inGroup(firing))).toEqual(asShown(firingSentences(t)));
  });

  it.each(LANGUAGES)('names the course and the earlier modules by the group when their steps are not at hand, and says a module without chapters has none (%s)', (language, t) => {
    languagePreference.save(language);
    const withoutBasics = items.filter((item) => item.id !== basics.id);
    expect(sentencesOnCard(firing, inGroup(firing, withoutBasics))).toEqual(asShown([
      ['module-created', t.courseStructureModuleCreated({ name: 'Firing', step: 1 })],
      ['module-chapter', t.courseStructureChapter({ position: 1, name: 'Heat', lessons: names(t, ['Kiln']) })],
      ['module-position', t.courseStructureAfterEarlierSteps],
      ['staff-open-new-lessons', t.courseStructureStaffOpen],
    ]));
    expect(sentencesOnCard(noChapters, undefined)).toEqual(asShown([
      ['module-created', t.courseStructureModuleCreatedInGroup({ name: 'Part 1 - Basics' })],
      ['module-no-chapters', t.courseStructureNoChapters],
      ['module-position', t.courseStructureFirstModule],
      ['staff-open-new-lessons', t.courseStructureStaffOpen],
    ]));
  });

  it('shows only the fields the sentences do not state as rows', () => {
    const shownRows = (proposal: Proposal): string[] => {
      const { unmount } = renderCard(proposal, inGroup(proposal));
      const rows = screen.queryAllByTestId(/^proposal-field-(?!rows)/u).map((row) => String(row.dataset['testid']));
      unmount();
      return rows;
    };
    expect(shownRows(clay)).toEqual(['proposal-field-isPreview']);
    expect(shownRows(basics)).toEqual(['proposal-field-title', 'proposal-field-prefix']);
    expect(shownRows(firing)).toEqual(['proposal-field-title']);
  });

  it('heads the sentences of a decided item as what the review stated', () => {
    const applied: readonly Proposal[] = appliedStructureGroupProposals;
    const decided = applied[4];
    if (decided === undefined) throw new Error('fixture');
    renderCard(decided, { items: applied, index: 4 }, false);
    expect(within(screen.getByTestId('proposal-course-reach')).getByText(en.changeProposals.courseReachStated)).toBeInTheDocument();
    expect(screen.queryByText(en.changeProposals.courseReachOnceApproved)).toBeNull();
    expect(shownSentences()).toEqual(asShown(basicsSentences(en.changeProposals)));
  });
});

interface Confirmation {
  lead: string;
  list: string[];
  closing: string | null;
}

const confirmationIn = (block: HTMLElement): Confirmation => {
  const [lead, list, closing] = Array.from(block.children);
  return {
    lead: normalized(lead?.textContent ?? null),
    list: Array.from(list?.querySelectorAll('li') ?? []).map((item) => normalized(item.textContent)),
    closing: closing === undefined ? null : normalized(closing.textContent),
  };
};

describe('the course structure confirmation', () => {
  it('confirms a single new lesson with the sentences of its card and the count of the field they do not state', () => {
    const t = en.changeProposals;
    render(<ApprovalSummary proposal={lessonCreateProposal} />);
    expect(confirmationIn(screen.getByTestId('proposal-approve-summary'))).toEqual({
      lead: t.approveCourseStructure,
      list: lessonSentences(t, 'Wheel throwing', false).map(([, text]) => normalized(text)),
      closing: t.approveOtherFields({ count: 1 }),
    });
  });

  it.each(LANGUAGES)('in a group, leads each lesson and module with its step and lists its sentences, and notes that later steps add modules to the course (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><GroupCourseSentences items={items} /></LanguageProvider>);
    const step = (proposal: Proposal) => confirmationIn(screen.getByTestId(`proposal-approve-course-${proposal.id}`));
    expect(step(clay)).toEqual({
      lead: t.groupStep({ position: 2, operation: t.operation['lesson.create'] }),
      list: lessonSentences(t, 'Clay', true).map(([, text]) => normalized(text)),
      closing: null,
    });
    expect(step(basics)).toEqual({
      lead: t.groupStep({ position: 5, operation: t.operation['module.create'] }),
      list: basicsSentences(t).map(([, text]) => normalized(text)),
      closing: null,
    });
    expect(step(firing).list).toEqual(firingSentences(t).map(([, text]) => normalized(text)));
    const course = normalized(screen.getByTestId('proposal-approve-course-proposal-ceramics-course').textContent);
    expect(course).toContain(normalized(t.courseLaterStepAddsModules));
    expect(course).not.toContain(normalized(t.courseCreatePrivate));
    expect(screen.queryByTestId('proposal-approve-course-proposal-ceramics-pack')).toBeNull();
  });
});
