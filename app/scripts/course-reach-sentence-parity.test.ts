import { describe, expect, it } from 'vitest';

import type { CourseDescriptionSentence, CourseReachLabel, CourseRenameSentence, CourseReviewSentence, CourseSalesAddress, CourseStructureSentence, LessonContentSentence, LessonFlagsSentence } from '#core/domain/index.js';

import { courseDescriptionSentenceText, courseReachSentenceText, courseRenameSentenceText, courseStructureSentenceText, lessonContentSentenceText, lessonFlagsSentenceText } from '../apps/cli/src/change-proposal-output.js';
import { courseReachMessageText, visibleLessonFlagsSentence } from '../apps/web/src/features/home/proposals/course-reach-message.js';
import { lessonContentSentenceText as lessonContentMessageText } from '../apps/web/src/features/home/proposals/lesson-content-message.js';
import { en } from '../apps/web/src/i18n/en.js';

const straightQuotes = (text: string): string => text.replaceAll(/[\u201C\u201D]/gu, '"');

const label = (id: string, title: string | null): CourseReachLabel => ({ id, title });

const ADDRESSES: readonly CourseSalesAddress[] = [
  { address: 'https://b\u00FCcher.example/kurs', site: 'xn--bcher-kva.example', writtenHost: 'b\u00FCcher.example' },
  { address: 'https://acme.example.test:8443/buy', site: 'acme.example.test:8443', writtenHost: null },
  { address: 'https://', site: null, writtenHost: null },
];

type ReviewSentence = CourseReviewSentence | CourseRenameSentence;

type SentenceFixtures = { [Kind in ReviewSentence['kind']]: ReadonlyArray<Extract<ReviewSentence, { kind: Kind }>> };

const ESCAPED = 'Clay[U+000A][U+202E]';

const HIDDEN = 'Clay\u000a\u202e';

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
  'lesson-renamed': [{ kind: 'lesson-renamed', before: 'Clay', after: 'Glaze' }, { kind: 'lesson-renamed', before: ESCAPED, after: 'Glaze' }],
  'lesson-name-shown': [{ kind: 'lesson-name-shown' }],
  'lesson-public-page-kept': [{ kind: 'lesson-public-page-kept' }],
  'lesson-copies-kept': [{ kind: 'lesson-copies-kept' }],
  'lesson-current-edition': [{ kind: 'lesson-current-edition' }],
  'module-title-changed': [{ kind: 'module-title-changed', before: 'Basics', after: 'Start' }, { kind: 'module-title-changed', before: ESCAPED, after: 'Start' }],
  'module-prefix-set': [{ kind: 'module-prefix-set', after: 'Part 1' }],
  'module-prefix-changed': [{ kind: 'module-prefix-changed', before: 'Part 1', after: 'Part 2' }, { kind: 'module-prefix-changed', before: ESCAPED, after: 'Part 2' }],
  'module-prefix-removed': [{ kind: 'module-prefix-removed', before: 'Part 1' }, { kind: 'module-prefix-removed', before: ESCAPED }],
  'module-shown-as': [{ kind: 'module-shown-as', before: 'Part 1 - Basics', after: 'Basics' }, { kind: 'module-shown-as', before: ESCAPED, after: 'Basics' }],
  'module-name-shown': [{ kind: 'module-name-shown' }],
  'module-public-page-kept': [{ kind: 'module-public-page-kept' }],
  'no-grants-change': [{ kind: 'no-grants-change' }],
};

const SENTENCES: readonly ReviewSentence[] = Object.values(FIXTURES).flat();

const STRUCTURE_KINDS: ReadonlySet<string> = new Set([
  'lesson-created', 'lesson-unplaced', 'lesson-placed-later', 'module-created', 'module-chapter', 'module-no-chapters', 'module-position', 'staff-open-new-lessons',
] satisfies ReadonlyArray<CourseStructureSentence['kind']>);

const RENAME_KINDS: ReadonlySet<string> = new Set([
  'lesson-renamed', 'lesson-name-shown', 'lesson-public-page-kept', 'lesson-copies-kept', 'lesson-current-edition', 'module-title-changed', 'module-prefix-set',
  'module-prefix-changed', 'module-prefix-removed', 'module-shown-as', 'module-name-shown', 'module-public-page-kept', 'no-grants-change',
] satisfies ReadonlyArray<CourseRenameSentence['kind']>);

const isStructure = (sentence: ReviewSentence): sentence is CourseStructureSentence => STRUCTURE_KINDS.has(sentence.kind);

const isRename = (sentence: ReviewSentence): sentence is CourseRenameSentence => RENAME_KINDS.has(sentence.kind);

const cliText = (sentence: ReviewSentence): string => {
  if (isRename(sentence)) return courseRenameSentenceText(sentence);
  return isStructure(sentence) ? courseStructureSentenceText(sentence) : courseReachSentenceText(sentence);
};

describe('the owner CLI course review sentences', () => {
  it.each(SENTENCES)('say in English what the panel formatter says for %j', (sentence) => {
    expect(cliText(sentence)).toBe(straightQuotes(courseReachMessageText(en.changeProposals, sentence)));
  });
});

const CONTENT_SENTENCES: { [Kind in LessonContentSentence['kind']]: Extract<LessonContentSentence, { kind: Kind }> } = {
  'content-unchanged': { kind: 'content-unchanged' },
  'content-replaced': { kind: 'content-replaced' },
  'content-cleared': { kind: 'content-cleared' },
  'content-kept': { kind: 'content-kept' },
  'content-html-source': { kind: 'content-html-source' },
  'content-external': { kind: 'content-external' },
  'content-reach-members': { kind: 'content-reach-members' },
  'content-reach-signed-in': { kind: 'content-reach-signed-in' },
  'content-reach-public': { kind: 'content-reach-public' },
  'content-editions-kept': { kind: 'content-editions-kept' },
  'content-current-edition': { kind: 'content-current-edition' },
  'content-stale-check': { kind: 'content-stale-check' },
  'no-grants-change': { kind: 'no-grants-change' },
};

describe('the owner CLI lesson content sentences', () => {
  it.each(Object.values(CONTENT_SENTENCES))('say in English what the panel says for %j', (sentence) => {
    expect(lessonContentSentenceText(sentence)).toBe(lessonContentMessageText(en.changeProposals, sentence));
  });
});

type FlagsFixtures = { [Kind in LessonFlagsSentence['kind']]: ReadonlyArray<Extract<LessonFlagsSentence, { kind: Kind }>> };

const FLAGS_FIXTURES: FlagsFixtures = {
  'duration-changed': [{ kind: 'duration-changed', before: 30, after: 45 }, { kind: 'duration-changed', before: 1, after: 1440 }],
  'duration-added': [{ kind: 'duration-added', after: 1 }, { kind: 'duration-added', after: 90 }],
  'duration-removed': [{ kind: 'duration-removed', before: 1 }, { kind: 'duration-removed', before: 25 }],
  'duration-readers': [{ kind: 'duration-readers' }],
  'duration-current-edition': [{ kind: 'duration-current-edition' }],
  'duration-stale-check': [{ kind: 'duration-stale-check' }],
  'preview-on': [{ kind: 'preview-on' }],
  'preview-public-courses': [
    { kind: 'preview-public-courses', courses: [label('course-1', 'Pottery')] },
    { kind: 'preview-public-courses', courses: [label('course-1', 'Pottery'), label('course-2', null)] },
  ],
  'preview-archived-courses': [
    { kind: 'preview-archived-courses', courses: [label('course-1', 'Pottery')] },
    { kind: 'preview-archived-courses', courses: [label('course-1', null), label('course-2', 'Glazing')] },
  ],
  'preview-on-stale-check': [{ kind: 'preview-on-stale-check' }],
  'preview-off': [{ kind: 'preview-off' }],
  'preview-off-stale-check': [{ kind: 'preview-off-stale-check' }],
  'no-grants-change': [{ kind: 'no-grants-change' }],
};

const panelFlagsText = (sentence: LessonFlagsSentence): string => courseReachMessageText(en.changeProposals, visibleLessonFlagsSentence(sentence));

const ARCHIVED_HIDDEN_ID = 'No public course that is not archived contains it, so anyone on the internet can open it only once such a course contains it; it is in the archived public course something that no longer exists';

describe('the owner CLI lesson duration and free preview lesson sentences', () => {
  it.each(Object.values(FLAGS_FIXTURES).flat())('use the wording of the panel for %j', (sentence) => {
    expect(lessonFlagsSentenceText(sentence)).toBe(straightQuotes(panelFlagsText(sentence)));
  });

  it.each([
    [
      'title',
      { kind: 'preview-public-courses', courses: [label('course-1', HIDDEN)] },
      `It is in this public course that is not archived: "${ESCAPED}".`,
      'It is in this public course that is not archived: "Clay\\u000a\\u202e".',
    ],
    [
      'fallback id',
      { kind: 'preview-archived-courses', courses: [label(`course-${HIDDEN}`, null)] },
      `${ARCHIVED_HIDDEN_ID} (course-${ESCAPED}), and restoring that course opens it to anyone on the internet.`,
      `${ARCHIVED_HIDDEN_ID} (course-Clay\\u000a\\u202e), and restoring that course opens it to anyone on the internet.`,
    ],
  ] satisfies ReadonlyArray<readonly [string, LessonFlagsSentence, string, string]>)('use equal wording and each escape a course %s the way its own surface does', (_part, sentence, panel, cli) => {
    expect(straightQuotes(panelFlagsText(sentence))).toBe(panel);
    expect(lessonFlagsSentenceText(sentence)).toBe(cli);
  });
});

type DescriptionFixtures = { [Kind in CourseDescriptionSentence['kind']]: ReadonlyArray<Extract<CourseDescriptionSentence, { kind: Kind }>> };

const DESCRIPTION_FIXTURES: DescriptionFixtures = {
  'description-set': [{ kind: 'description-set' }],
  'description-cleared': [{ kind: 'description-cleared' }],
  'description-unchanged': [{ kind: 'description-unchanged' }],
  'description-readers-public': [{ kind: 'description-readers-public' }],
  'description-readers-private': [{ kind: 'description-readers-private' }],
  'description-readers-archived': [{ kind: 'description-readers-archived', publiclyVisible: true }, { kind: 'description-readers-archived', publiclyVisible: false }],
  'description-stale-check': [{ kind: 'description-stale-check' }],
  'no-grants-change': [{ kind: 'no-grants-change' }],
};

describe('the owner CLI course description sentences', () => {
  it.each(Object.values(DESCRIPTION_FIXTURES).flat())('use the wording of the panel for %j', (sentence) => {
    expect(courseDescriptionSentenceText(sentence)).toBe(straightQuotes(courseReachMessageText(en.changeProposals, sentence)));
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
