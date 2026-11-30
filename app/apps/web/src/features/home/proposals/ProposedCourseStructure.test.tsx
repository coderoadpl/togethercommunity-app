import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { knownChangeProposalTargetKind, type ChangeProposalOwnerView } from '#core/domain/index.js';

import { expectedCourseReviewPl } from '../../../i18n/course-review-copy.expected.pl.js';
import { en } from '../../../i18n/en.js';
import { LanguageProvider } from '../../../i18n/index.js';
import type { Messages } from '../../../i18n/messages.js';
import { pl } from '../../../i18n/pl.js';
import { appliedStructureGroupProposals, lessonCreateProposal, structureGroupProposals } from '../../../test/course-proposal-fixtures.js';
import { renderWithProviders } from '../../../test/render.js';
import { languagePreference } from '../../../theme-mode.js';
import { ApprovalSummary } from './ProposalApproval.js';
import { GroupItems, ProposalBody } from './ProposalCards.js';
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

  it.each(LANGUAGES)('names the course and the earlier modules by the group when the group is not at hand, and says a module without chapters has none (%s)', (language, t) => {
    languagePreference.save(language);
    expect(sentencesOnCard(firing, undefined)).toEqual(asShown([
      ['module-created', t.courseStructureModuleCreatedInGroup({ name: 'Firing' })],
      ['module-chapter', t.courseStructureChapterOne({ position: 1, name: 'Heat', lesson: t.accessName({ name: 'Kiln' }) })],
      ['module-position', t.courseStructureAfterEarlierStep],
      ['staff-open-new-lessons', t.courseStructureStaffOpen],
    ]));
    const { container, unmount } = renderCard(firing, inGroup(firing, items.filter((item) => item.id !== basics.id)));
    expect(within(container).getByTestId('proposal-structure-unreadable')).toHaveTextContent(t.courseStructureUnreadable);
    unmount();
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
    const courseStep = screen.getByTestId('proposal-approve-course-proposal-ceramics-course');
    expect(normalized(courseStep.firstElementChild?.textContent ?? null)).toBe(t.groupStep({ position: 1, operation: t.operation['course.create'] }));
    const course = normalized(courseStep.lastElementChild?.textContent ?? null);
    expect(course).toContain(normalized(t.courseLaterStepAddsModules));
    expect(course).not.toContain(normalized(t.courseCreatePrivate));
    expect(screen.queryByTestId('proposal-approve-course-proposal-ceramics-pack')).toBeNull();
  });

  it('gives the course step no step lead in a group without a lesson or module', () => {
    const t = en.changeProposals;
    renderWithProviders(<LanguageProvider><GroupCourseSentences items={items.filter((item) => item.operation !== 'lesson.create' && item.operation !== 'module.create')} /></LanguageProvider>);
    const courseStep = screen.getByTestId('proposal-approve-course-proposal-ceramics-course');
    expect(courseStep.tagName).toBe('P');
    expect(normalized(courseStep.textContent)).not.toContain(t.groupStep({ position: 1, operation: t.operation['course.create'] }));
  });

  it.each(LANGUAGES)('leads an unreadable step with its step and lists its stored fields with no sentence (%s)', (language, t) => {
    languagePreference.save(language);
    const odd: Proposal = { ...basics, effect: { title: { before: null, after: 'Basics' } } };
    renderWithProviders(<LanguageProvider><GroupCourseSentences items={items.map((item) => (item.id === odd.id ? odd : item))} /></LanguageProvider>);
    const step = screen.getByTestId(`proposal-approve-course-${odd.id}`);
    expect(normalized(step.firstElementChild?.textContent ?? null)).toBe(t.groupStep({ position: 5, operation: t.operation['module.create'] }));
    expect(within(step).getByTestId('proposal-structure-unreadable')).toHaveTextContent(t.courseStructureUnreadable);
    expect(storedRowsIn(step)).toEqual([['title', t.courseStructureStoredBefore({ value: 'null' }), t.courseStructureStoredAfter({ value: '"Basics"' })]]);
    expect(within(step).queryAllByTestId(/^proposal-approve-course-reach-/u)).toEqual([]);
  });
});

const STAMP = '2026-11-30T10:00:00.000Z';

const lessonRows = (name: string): string[][] => [
  ['exists', 'Before: false', 'After: true'],
  ['name', 'Before: null', `After: ${name}`],
  ['isPreview', 'Before: null', 'After: false'],
  ['contentBlocks', 'Before: null', 'After: 0'],
];

const storedCases: ReadonlyArray<readonly [string, Proposal, string[][]]> = [
  ['a creation envelope with an extra delta entry', { ...clay, effect: { ...clay.effect, stock: { delta: 3 } } }, [...lessonRows('"Clay"'), ['stock', 'Change by: 3']]],
  [
    'a contradictory before value',
    { ...clay, effect: { ...clay.effect, name: { before: 'Old\u2028\u202eclay', after: 'Clay' } } },
    lessonRows('"Clay"').map((row) => (row[0] === 'name' ? ['name', 'Before: "Old\\u2028\\u202eclay"', 'After: "Clay"'] : row)),
  ],
  [
    'a chapter name shaped like a timestamp',
    { ...basics, effect: { exists: { before: false, after: true }, title: { before: null, after: STAMP }, chapters: { before: null, after: [{ id: 'proposal-ceramics-basics.c1', name: STAMP }] } } },
    [
      ['exists', 'Before: false', 'After: true'],
      ['title', 'Before: null', `After: "${STAMP}"`],
      ['chapters', 'Before: null', `After: [{"id":"proposal-ceramics-basics.c1","name":"${STAMP}"}]`],
    ],
  ],
  [
    'a reference under a target kind this version does not know',
    { ...clay, target: { kind: 'chapter', id: null }, effect: { ...clay.effect, name: { before: null, after: '$proposal:proposal-ceramics-glaze' } } },
    lessonRows('"$proposal:proposal-ceramics-glaze"'),
  ],
];

const storedRowsIn = (scope: HTMLElement): string[][] => within(scope).queryAllByTestId('proposal-stored-field').map((row) =>
  Array.from(row.children).flatMap((cell) => (cell.tagName === 'DT' ? [normalized(cell.textContent)] : Array.from(cell.children).map((line) => normalized(line.textContent)))));

const withItem = (proposal: Proposal): readonly Proposal[] => items.map((item) => (item.id === proposal.id ? proposal : item));

const PLACES = ['card', 'history', 'group confirmation'] as const;

const renderStored = (place: typeof PLACES[number], proposal: Proposal): HTMLElement => {
  const members = withItem(proposal);
  const group = inGroup(proposal, members);
  if (place === 'card') return renderCard(proposal, group).container;
  if (place === 'history') {
    return renderWithProviders(<LanguageProvider><ProposalBody proposal={proposal} references={groupReferences(members)} live={false} labelComponent="h3" group={group} /></LanguageProvider>).container;
  }
  renderWithProviders(<LanguageProvider><GroupCourseSentences items={members} references={groupReferences(members)} /></LanguageProvider>);
  return screen.getByTestId(`proposal-approve-course-${proposal.id}`);
};

describe('an unreadable lesson or module', () => {
  it.each(PLACES.flatMap((place) => storedCases.map(([name, proposal, rows]) => [place, name, proposal, rows] as const)))(
    'on the %s lists every stored entry of %s literally, with no sentence',
    (place, _name, proposal, rows) => {
      const scope = renderStored(place, proposal);
      expect(within(scope).getByTestId('proposal-structure-unreadable')).toHaveTextContent(en.changeProposals.courseStructureUnreadable);
      expect(storedRowsIn(scope)).toEqual(rows);
      expect(within(scope).queryByTestId('proposal-course-reach')).toBeNull();
      expect(within(scope).queryAllByTestId(/^proposal-approve-course-reach-/u)).toEqual([]);
      expect(within(scope).queryByTestId('proposal-new-record')).toBeNull();
      expect(within(scope).queryAllByTestId(/^proposal-field-(?!rows)/u)).toEqual([]);
    },
  );

  it('says so in one message when no entry was stored, in both languages', () => {
    for (const [language, t] of LANGUAGES) {
      languagePreference.save(language);
      const { container, unmount } = renderCard({ ...clay, effect: {} }, undefined);
      expect(normalized(within(container).getByTestId('proposal-structure-unreadable').textContent)).toBe(t.courseStructureUnreadableEmpty);
      expect(storedRowsIn(container)).toEqual([]);
      unmount();
    }
  });

  it('keeps every space of a stored key and value, and quotes a key that is not a plain word', () => {
    const t = en.changeProposals;
    const { container } = renderCard({ ...clay, effect: { ...clay.effect, ' odd  key ': { before: null, after: '  two  spaces ' }, '   ': { delta: 1 } } }, undefined);
    const rows = within(container).getAllByTestId('proposal-stored-field').map((row) => {
      const [key, value] = Array.from(row.children);
      const label = key?.firstElementChild;
      const lines = Array.from(value?.children ?? []);
      for (const element of [label, ...lines]) expect(element).toHaveStyle({ whiteSpace: 'pre-wrap' });
      return [label?.textContent, ...lines.map((line) => line.textContent)];
    });
    expect(rows.slice(-3)).toEqual([
      ['contentBlocks', t.courseStructureStoredBefore({ value: 'null' }), t.courseStructureStoredAfter({ value: '0' })],
      ['" odd  key "', t.courseStructureStoredBefore({ value: 'null' }), t.courseStructureStoredAfter({ value: '"  two  spaces "' })],
      ['"   "', t.courseStructureStoredDelta({ value: '1' })],
    ]);
  });

  it('words the note and the stored lines in Polish', () => {
    languagePreference.save('pl');
    const { container } = renderCard({ ...clay, effect: { name: { before: null, after: 'Clay' }, stock: { delta: -2 } } }, undefined);
    const polish = expectedCourseReviewPl.storedFields;
    expect(normalized(within(container).getByTestId('proposal-structure-unreadable').textContent)).toMatch(polish.unreadable);
    const [name, stock] = storedRowsIn(container);
    expect(name?.[0]).toBe('name');
    expect(name?.[1]?.replace('null', 'VALUE')).toMatch(polish.before);
    expect(name?.[2]?.replace('"Clay"', 'VALUE')).toMatch(polish.after);
    expect(stock?.[0]).toBe('stock');
    expect(stock?.[1]?.replace('-2', 'VALUE')).toMatch(polish.delta);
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

  it.each(LANGUAGES)('names the applied course and product by what was created, never as gone (%s)', (language, t) => {
    languagePreference.save(language);
    const applied: readonly Proposal[] = appliedStructureGroupProposals;
    renderWithProviders(<LanguageProvider><GroupItems items={applied} references={groupReferences(applied)} live={false} /></LanguageProvider>);
    for (const [id, name] of [['proposal-ceramics-course', 'Ceramics'], ['proposal-ceramics-pack', 'Ceramics pack']] as const) {
      const [target] = within(screen.getByTestId(`proposal-group-item-${id}`)).getAllByTestId('proposal-target');
      expect(normalized(target?.textContent ?? null)).toContain(name);
      expect(target).not.toHaveTextContent(t.targetGone);
    }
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
