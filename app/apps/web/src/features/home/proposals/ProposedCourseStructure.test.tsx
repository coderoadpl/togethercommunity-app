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
import { GroupItems } from './ProposalCards.js';
import { GroupCourseSentences, ProposalFieldRows } from './ProposalChanges.js';
import { groupReferences } from './proposal-display.js';
import { type CourseStructureGroup } from './ProposedCourse.js';

type Words = Messages['changeProposals'];

type Proposal = ChangeProposalOwnerView;

type Expected = ReadonlyArray<readonly [string, string]>;

const LANGUAGES = [['en', en.changeProposals], ['pl', pl.changeProposals]] as const;

const normalized = (text: string | null): string => (text ?? '').replace(/\s+/gu, ' ').trim();

const inSteps = (t: Words, lessons: ReadonlyArray<readonly [string, number]>): string =>
  lessons.map(([name, step]) => t.courseStructureChapterLessonInStep({ name, step })).join(', ');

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
  ['module-chapter', t.courseStructureChapter({ position: 1, name: 'Start', lessons: inSteps(t, [['Glaze', 3], ['Clay', 2]]) })],
  ['module-chapter', t.courseStructureChapterEmpty({ position: 2, name: 'Empty' })],
  ['module-position', t.courseStructureFirstModule],
  ['staff-open-new-lessons', t.courseStructureStaffOpen],
];

const firingSentences = (t: Words): Expected => [
  ['module-created', t.courseStructureModuleCreated({ name: 'Firing', step: 1 })],
  ['module-chapter', t.courseStructureChapterOne({ position: 1, name: 'Heat', lesson: inSteps(t, [['Kiln', 4]]) })],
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
  effect: { ...basics.effect, chapters: { before: null, after: [] }, courseModuleOrder: { before: [], after: ['$proposal:proposal-ceramics-bare'] } },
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
      ['module-chapter', t.courseStructureChapterOne({ position: 1, name: 'Heat', lesson: inSteps(t, [['Kiln', 4]]) })],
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

  it('lists only the fields the sentences do not state, in the table of what is created', () => {
    const shownRows = (proposal: Proposal): string[] => {
      const { unmount } = renderCard(proposal, inGroup(proposal));
      const table = screen.queryByTestId('proposal-new-record');
      const rows = table === null ? [] : within(table).queryAllByTestId(/^proposal-field-/u).map((row) => normalized(row.textContent));
      expect(screen.queryAllByTestId(/^proposal-field-(?!rows)/u)).toHaveLength(rows.length);
      unmount();
      return rows;
    };
    expect(shownRows(clay)).toEqual([]);
    expect(shownRows(basics)).toEqual([`${en.changeProposals.fields.title}Basics`, `${en.changeProposals.fields.prefix}Part 1`]);
    expect(shownRows(firing)).toEqual([`${en.changeProposals.fields.title}Firing`]);
  });

  it('shows a timestamp-shaped title and prefix as the literal text', () => {
    const stamp = '2026-11-30T10:00:00.000Z';
    const stamped: Proposal = {
      ...basics,
      input: { ...basics.input, title: stamp, prefix: stamp },
      effect: { ...basics.effect, title: { before: null, after: stamp }, prefix: { before: null, after: stamp }, name: { before: null, after: `${stamp} - ${stamp}` } },
    };
    renderCard(stamped, inGroup(stamped));
    for (const field of ['title', 'prefix']) expect(normalized(screen.getByTestId(`proposal-field-${field}`).textContent)).toContain(stamp);
    expect(normalized(screen.getByTestId('proposal-course-reach-module-created').textContent)).toContain(`${stamp} - ${stamp}`);
  });

  const unreadable: ReadonlyArray<readonly [string, Proposal]> = [
    ['an effect it cannot read', { ...basics, id: 'proposal-ceramics-odd', effect: { title: { before: null, after: 'Basics' } } }],
    ['a target kind this version does not know', { ...clay, id: 'proposal-ceramics-chapter', target: { kind: 'chapter', id: null } }],
  ];

  it.each(unreadable)('labels %s and lists its stored fields instead of any sentence', (_name, proposal) => {
    renderCard(proposal, inGroup(proposal, [...items, proposal]));
    expect(screen.getByTestId('proposal-structure-unreadable')).toHaveTextContent(en.changeProposals.courseStructureUnreadable);
    expect(screen.queryByTestId('proposal-course-reach')).toBeNull();
    expect(screen.queryAllByTestId(/^proposal-field-(?!rows)/u).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain('$proposal:');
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
      closing: t.approveNothingElse,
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

  it.each(LANGUAGES)('leads an unreadable step with its step and lists its stored fields with no sentence (%s)', (language, t) => {
    languagePreference.save(language);
    const odd: Proposal = { ...basics, effect: { title: { before: null, after: 'Basics' } } };
    renderWithProviders(<LanguageProvider><GroupCourseSentences items={items.map((item) => (item.id === odd.id ? odd : item))} /></LanguageProvider>);
    const step = screen.getByTestId(`proposal-approve-course-${odd.id}`);
    expect(normalized(step.firstElementChild?.textContent ?? null)).toBe(t.groupStep({ position: 5, operation: t.operation['module.create'] }));
    expect(within(step).getByTestId('proposal-structure-unreadable')).toHaveTextContent(t.courseStructureUnreadable);
    expect(within(step).getByTestId('proposal-field-title')).toHaveTextContent('Basics');
    expect(within(step).queryAllByTestId(/^proposal-approve-course-reach-/u)).toEqual([]);
    expect(document.body.textContent).not.toContain('$proposal:');
  });
});

describe('the group card the stories render', () => {
  it.each(LANGUAGES)('notes the later modules on the course step, names the new course of the product by its step and keeps an unknown target kind (%s)', (language, t) => {
    languagePreference.save(language);
    const chapter: Proposal = { ...kiln, target: { kind: 'chapter', id: null } };
    const shown = items.map((item) => (item.id === kiln.id ? chapter : item));
    renderWithProviders(<LanguageProvider><GroupItems items={shown} references={groupReferences(shown)} live /></LanguageProvider>);
    const step = (id: string) => screen.getByTestId(`proposal-group-item-${id}`);
    expect(within(step('proposal-ceramics-course')).getByTestId('proposal-new-record-note')).toHaveTextContent(t.courseLaterStepAddsModules);
    expect(within(step('proposal-ceramics-pack')).getByTestId('proposal-field-accessItems')).toHaveTextContent(normalized(t.accessCreatedCourse({ name: 'Ceramics', position: 1 })));
    expect(within(step(kiln.id)).getByTestId('proposal-structure-unreadable')).toHaveTextContent(t.courseStructureUnreadable);
    expect(within(step(kiln.id)).getByTestId('proposal-target')).toHaveTextContent(normalized(t.unknownTargetKind({ kind: 'chapter' })));
    expect(within(step(kiln.id)).queryByText(t.targetKind.course, { exact: false })).toBeNull();
    expect(document.body.textContent).not.toContain('$proposal:');
  });
});

describe('the follow-ups of a group step', () => {
  const course = itemAt(0);
  const pottery: Proposal = { ...course, id: 'proposal-pottery-course', input: { name: 'Pottery' }, effect: { ...course.effect, name: { before: null, after: 'Pottery' } } };
  const clayRef = '$proposal:proposal-ceramics-clay';
  const heat: Proposal = {
    ...firing,
    groupPosition: 5,
    input: { courseId: '$proposal:proposal-ceramics-course', title: 'Firing', chapters: [{ name: 'Heat', lessons: [clayRef] }] },
    effect: {
      ...firing.effect,
      chapters: { before: null, after: [{ id: 'proposal-ceramics-firing.c1', name: 'Heat', contents: [{ id: 'proposal-ceramics-firing.c1.e1', name: 'Clay', lessonId: clayRef }] }] },
      courseModuleOrder: { before: [], after: ['$proposal:proposal-ceramics-firing'] },
    },
  };
  const group: readonly Proposal[] = [
    { ...pottery, groupPosition: 1 },
    { ...course, groupPosition: 2 },
    { ...clay, groupPosition: 3 },
    { ...kiln, groupPosition: 4 },
    heat,
  ];

  it.each(LANGUAGES)('notes later modules only on the course they go to, by its step, and a later placement only on the lesson placed (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><GroupCourseSentences items={group} /></LanguageProvider>);
    const text = (id: string) => normalized(screen.getByTestId(`proposal-approve-course-${id}`).textContent);
    expect(text(pottery.id)).toContain(normalized(t.courseCreatePrivate));
    expect(text(pottery.id)).not.toContain(normalized(t.courseLaterStepAddsModules));
    expect(text(course.id)).toContain(normalized(t.courseLaterStepAddsModules));
    expect(text(course.id)).not.toContain(normalized(t.courseCreatePrivate));
    const list = (id: string) => confirmationIn(screen.getByTestId(`proposal-approve-course-${id}`)).list;
    expect(list(clay.id)).toEqual(lessonSentences(t, 'Clay', true).map(([, sentence]) => normalized(sentence)));
    expect(list(kiln.id)).toEqual(lessonSentences(t, 'Kiln', false).map(([, sentence]) => normalized(sentence)));
    expect(list(heat.id)).toEqual([
      t.courseStructureModuleCreated({ name: 'Firing', step: 2 }),
      t.courseStructureChapterOne({ position: 1, name: 'Heat', lesson: inSteps(t, [['Clay', 3]]) }),
      t.courseStructureFirstModule,
      t.courseStructureStaffOpen,
    ].map(normalized));
  });

  it.each(LANGUAGES)('states the same follow-ups on each card of the group (%s)', (language, t) => {
    languagePreference.save(language);
    const at = (proposal: Proposal) => ({ items: group, index: group.findIndex((member) => member.id === proposal.id) });
    expect(sentencesOnCard(clay, at(clay))).toEqual(asShown(lessonSentences(t, 'Clay', true)));
    expect(sentencesOnCard(kiln, at(kiln))).toEqual(asShown(lessonSentences(t, 'Kiln', false)));
    expect(sentencesOnCard(heat, at(heat))[0]).toEqual(['module-created', normalized(t.courseStructureModuleCreated({ name: 'Firing', step: 2 }))]);
  });
});
