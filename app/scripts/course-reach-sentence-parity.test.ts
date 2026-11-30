import { describe, expect, it } from 'vitest';

import type { CourseReachLabel, CourseReviewSentence, CourseSalesAddress, CourseStructureSentence } from '#core/domain/index.js';

import { courseReachSentenceText, courseStructureSentenceText } from '../apps/cli/src/change-proposal-output.js';
import { courseReachMessageText } from '../apps/web/src/features/home/proposals/course-reach-message.js';
import { en } from '../apps/web/src/i18n/en.js';

const straightQuotes = (text: string): string => text.replaceAll(/[\u201C\u201D]/gu, '"');

const label = (id: string, title: string | null): CourseReachLabel => ({ id, title });

const ADDRESSES: readonly CourseSalesAddress[] = [
  { address: 'https://b\u00FCcher.example/kurs', site: 'xn--bcher-kva.example', writtenHost: 'b\u00FCcher.example' },
  { address: 'https://acme.example.test:8443/buy', site: 'acme.example.test:8443', writtenHost: null },
  { address: 'https://', site: null, writtenHost: null },
];

type SentenceFixtures = { [Kind in CourseReviewSentence['kind']]: ReadonlyArray<Extract<CourseReviewSentence, { kind: Kind }>> };

const FIXTURES: SentenceFixtures = {
  renamed: [
    { kind: 'renamed', before: 'A', after: 'B', publicPage: true },
    { kind: 'renamed', before: 'A', after: 'B', publicPage: false },
  ],
  'page-opens': [
    { kind: 'page-opens', modules: [], previewLessons: [] },
    { kind: 'page-opens', modules: [label('module-1', 'Basics')], previewLessons: [label('lesson-1', 'Taste')] },
    { kind: 'page-opens', modules: [label('module-1', 'Basics'), label('module-2', null)], previewLessons: [label('lesson-1', 'Taste'), label('lesson-2', 'Second')] },
  ],
  'previews-already-open': [
    { kind: 'previews-already-open', lessons: [label('lesson-1', 'Taste')] },
    { kind: 'previews-already-open', lessons: [label('lesson-1', 'Taste'), label('lesson-2', null)] },
  ],
  'page-closes': [
    { kind: 'page-closes', previewLessons: [] },
    { kind: 'page-closes', previewLessons: [label('lesson-1', 'Taste')] },
    { kind: 'page-closes', previewLessons: [label('lesson-1', 'Taste'), label('lesson-2', 'Second')] },
  ],
  'previews-stay-open': [
    { kind: 'previews-stay-open', lessons: [label('lesson-1', 'Taste')] },
    { kind: 'previews-stay-open', lessons: [label('lesson-1', 'Taste'), label('lesson-2', 'Second')] },
  ],
  'no-page': [{ kind: 'no-page', archived: true }, { kind: 'no-page', archived: false }],
  'page-when-restored': [{ kind: 'page-when-restored', opens: true }, { kind: 'page-when-restored', opens: false }],
  'sales-address-set': ADDRESSES.map((address) => ({ kind: 'sales-address-set' as const, address })),
  'sales-address-changed': ADDRESSES.flatMap((before) => ADDRESSES.map((address) => ({ kind: 'sales-address-changed' as const, before, address }))),
  'sales-address-kept': ADDRESSES.map((address) => ({ kind: 'sales-address-kept' as const, address })),
  'sales-address-removed': ADDRESSES.map((before) => ({ kind: 'sales-address-removed' as const, before })),
  'member-access-unchanged': [{ kind: 'member-access-unchanged' }],
  'members-see-outline': [{ kind: 'members-see-outline' }],
  'members-list-leaves': [{ kind: 'members-list-leaves' }],
  'members-list-returns': [{ kind: 'members-list-returns' }],
  'lesson-created': [{ kind: 'lesson-created', name: 'Clay' }],
  'lesson-unplaced': [{ kind: 'lesson-unplaced' }],
  'lesson-placed-later': [{ kind: 'lesson-placed-later' }],
  'module-created': [{ kind: 'module-created', name: 'Part 1 - Basics', courseStep: 1 }, { kind: 'module-created', name: 'Basics', courseStep: null }],
  'module-chapter': [
    { kind: 'module-chapter', position: 1, name: 'Start', lessons: [{ name: 'Glaze', step: 3 }, { name: 'Clay', step: 2 }] },
    { kind: 'module-chapter', position: 2, name: 'Heat', lessons: [{ name: 'Kiln', step: 4 }] },
    { kind: 'module-chapter', position: 3, name: 'Kept', lessons: [{ name: 'Kiln', step: null }, { name: 'Glaze', step: 3 }] },
    { kind: 'module-chapter', position: 4, name: 'Empty', lessons: [] },
  ],
  'module-no-chapters': [{ kind: 'module-no-chapters' }],
  'module-position': [
    { kind: 'module-position', afterSteps: [] },
    { kind: 'module-position', afterSteps: [5] },
    { kind: 'module-position', afterSteps: [5, 6] },
    { kind: 'module-position', afterSteps: [2, 3, 5] },
    { kind: 'module-position', afterSteps: [null] },
    { kind: 'module-position', afterSteps: [5, null] },
  ],
  'staff-open-new-lessons': [{ kind: 'staff-open-new-lessons' }],
};

const SENTENCES: readonly CourseReviewSentence[] = Object.values(FIXTURES).flat();

const STRUCTURE_KINDS: ReadonlySet<string> = new Set([
  'lesson-created', 'lesson-unplaced', 'lesson-placed-later', 'module-created', 'module-chapter', 'module-no-chapters', 'module-position', 'staff-open-new-lessons',
] satisfies ReadonlyArray<CourseStructureSentence['kind']>);

const isStructure = (sentence: CourseReviewSentence): sentence is CourseStructureSentence => STRUCTURE_KINDS.has(sentence.kind);

const cliText = (sentence: CourseReviewSentence): string => (isStructure(sentence) ? courseStructureSentenceText(sentence) : courseReachSentenceText(sentence));

describe('the owner CLI course review sentences', () => {
  it.each(SENTENCES)('say in English what the panel formatter says for %j', (sentence) => {
    expect(cliText(sentence)).toBe(straightQuotes(courseReachMessageText(en.changeProposals, sentence)));
  });
});

describe('a chapter of two lessons with one name', () => {
  const chapter = (steps: readonly [number, number]): CourseStructureSentence => ({
    kind: 'module-chapter', position: 1, name: 'Start', lessons: steps.map((step) => ({ name: 'Glaze', step })),
  });

  it.each([
    ['the CLI', (sentence: CourseStructureSentence) => courseStructureSentenceText(sentence)],
    ['the panel', (sentence: CourseStructureSentence) => courseReachMessageText(en.changeProposals, sentence)],
  ])('reads differently in %s when the lessons come in the other order', (_renderer, text) => {
    expect(straightQuotes(text(chapter([2, 3])))).toBe('Chapter 1, "Start", places in this order: "Glaze" (step 2), "Glaze" (step 3).');
    expect(straightQuotes(text(chapter([3, 2])))).toBe('Chapter 1, "Start", places in this order: "Glaze" (step 3), "Glaze" (step 2).');
  });
});

describe('a module after modules of earlier steps the group does not name', () => {
  const position = (afterSteps: Array<number | null>): CourseStructureSentence => ({ kind: 'module-position', afterSteps });

  it.each([
    ['the CLI', (sentence: CourseStructureSentence) => courseStructureSentenceText(sentence)],
    ['the panel', (sentence: CourseStructureSentence) => courseReachMessageText(en.changeProposals, sentence)],
  ])('reads in the singular in %s for one such module and in the plural for more', (_renderer, text) => {
    expect(text(position([null]))).toBe('It comes after the module that an earlier step of this group adds.');
    expect(text(position([5, null]))).toBe('It comes after the modules that earlier steps of this group add.');
  });
});
