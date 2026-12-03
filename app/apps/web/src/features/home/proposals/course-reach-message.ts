import {
  visibleUntrustedText,
  type CourseDescriptionSentence,
  type CourseReachLabel,
  type CourseRenameSentence,
  type CourseReviewSentence,
  type CourseSalesAddress,
  type CourseStructureChapterLesson,
  type LessonFlagsSentence,
} from '#core/domain/index.js';

import type { Messages } from '../../../i18n/index.js';
import type { CourseReachAddressParams } from '../../../i18n/messages.js';

type Translations = Messages['changeProposals'];

type CourseReachPart =
  | { kind: 'text'; value: string }
  | { kind: 'names'; labels: readonly CourseReachLabel[] }
  | { kind: 'lessons'; lessons: readonly CourseStructureChapterLesson[] };

type CourseReachTemplate = (...slots: string[]) => string;

export type CourseSentence = CourseReviewSentence | CourseRenameSentence | LessonFlagsSentence | CourseDescriptionSentence;

export interface CourseReachMessage {
  text: CourseReachTemplate;
  parts: CourseReachPart[];
}

export const COURSE_REACH_NAME_SEPARATOR = ', ';

export const courseReachNameMessage = (t: Translations, label: CourseReachLabel): { sentence: (slot: string) => string; value: string } =>
  label.title === null
    ? { sentence: (id) => t.accessGone({ id }), value: label.id }
    : { sentence: (name) => t.accessName({ name }), value: label.title };

export const chapterLessonMessage = (t: Translations, lesson: CourseStructureChapterLesson): { sentence: (slot: string) => string; value: string } => {
  const { step } = lesson;
  return step === null
    ? { sentence: (name) => t.accessName({ name }), value: lesson.name }
    : { sentence: (name) => t.courseStructureChapterLessonInStep({ name, step }), value: lesson.name };
};

const visibleLabel = ({ id, title }: CourseReachLabel): CourseReachLabel =>
  ({ id: visibleUntrustedText(id), title: title === null ? null : visibleUntrustedText(title) });

export const visibleLessonFlagsSentence = (sentence: LessonFlagsSentence): LessonFlagsSentence =>
  'courses' in sentence ? { ...sentence, courses: sentence.courses.map(visibleLabel) } : sentence;

const text = (value: string): CourseReachPart => ({ kind: 'text', value });

const names = (labels: readonly CourseReachLabel[]): CourseReachPart => ({ kind: 'names', labels });

const plain = (message: string): CourseReachMessage => ({ text: () => message, parts: [] });

const namesMessage = (
  sentence: (params: { names: string; count: number }) => string,
  labels: readonly CourseReachLabel[],
): CourseReachMessage => ({ text: (slot = '') => sentence({ names: slot, count: labels.length }), parts: [names(labels)] });

const addressParts = (address: CourseSalesAddress): CourseReachPart[] =>
  [text(address.address), text(address.site ?? ''), text(address.writtenHost ?? '')];

const addressParams = (address: CourseSalesAddress, stored: string, site: string, written: string): CourseReachAddressParams => ({
  address: stored,
  site: address.site === null ? null : site,
  written: address.writtenHost === null ? null : written,
});

const addressMessage = (sentence: (params: CourseReachAddressParams) => string, address: CourseSalesAddress): CourseReachMessage => ({
  text: (stored = '', site = '', written = '') => sentence(addressParams(address, stored, site, written)),
  parts: addressParts(address),
});

const addressChangeMessage = (t: Translations, before: CourseSalesAddress, after: CourseSalesAddress): CourseReachMessage => ({
  text: (stored = '', site = '', written = '', earlier = '', earlierSite = '', earlierWritten = '') => t.courseReachSalesAddressChanged({
    before: addressParams(before, earlier, earlierSite, earlierWritten),
    after: addressParams(after, stored, site, written),
  }),
  parts: [...addressParts(after), ...addressParts(before)],
});

const modulePositionMessage = (t: Translations, afterSteps: ReadonlyArray<number | null>): CourseReachMessage => {
  if (afterSteps.length === 0) return plain(t.courseStructureFirstModule);
  if (afterSteps.length === 1 && afterSteps[0] === null) return plain(t.courseStructureAfterEarlierStep);
  const steps = afterSteps.filter((step): step is number => step !== null);
  return plain(steps.length < afterSteps.length ? t.courseStructureAfterEarlierSteps : t.courseStructureAfterSteps({ steps }));
};

const beforeAfter = (sentence: (params: { before: string; after: string }) => string, before: string, after: string): CourseReachMessage => ({
  text: (earlier = '', later = '') => sentence({ before: earlier, after: later }),
  parts: [text(before), text(after)],
});

const prefixMessage = (sentence: (params: { prefix: string }) => string, prefix: string): CourseReachMessage => ({
  text: (slot = '') => sentence({ prefix: slot }),
  parts: [text(prefix)],
});

export const courseReachMessage = (t: Translations, sentence: CourseSentence): CourseReachMessage => {
  switch (sentence.kind) {
    case 'renamed': {
      const renamed = sentence.publicPage ? t.courseReachRenamedPublic : t.courseReachRenamed;
      return { text: (before = '', after = '') => renamed({ before, after }), parts: [text(sentence.before), text(sentence.after)] };
    }
    case 'page-opens':
      return {
        text: (modules = '', previews = '') => [
          t.courseReachPageOpens({ names: modules, count: sentence.modules.length }),
          t.courseReachPagePreviews({ names: previews, count: sentence.previewLessons.length }),
          t.courseReachPageCheck,
        ].join(' '),
        parts: [names(sentence.modules), names(sentence.previewLessons)],
      };
    case 'previews-already-open':
      return namesMessage(t.courseReachPreviewsAlreadyOpen, sentence.lessons);
    case 'page-closes':
      return namesMessage(t.courseReachPageCloses, sentence.previewLessons);
    case 'previews-stay-open':
      return namesMessage(t.courseReachPreviewsStayOpen, sentence.lessons);
    case 'no-page':
      return plain(sentence.archived ? t.courseReachNoPageArchived : t.courseReachNoPagePrivate);
    case 'page-when-restored':
      return plain(sentence.opens ? t.courseReachOpensWhenRestored : t.courseReachClosedWhenRestored);
    case 'sales-address-set':
      return addressMessage(t.courseReachSalesAddressSet, sentence.address);
    case 'sales-address-changed':
      return addressChangeMessage(t, sentence.before, sentence.address);
    case 'sales-address-kept':
      return addressMessage(t.courseReachSalesAddressKept, sentence.address);
    case 'sales-address-removed':
      return addressMessage(t.courseReachSalesAddressRemoved, sentence.before);
    case 'member-access-unchanged':
      return plain(t.courseReachMemberAccessUnchanged);
    case 'members-see-outline':
      return plain(t.courseReachMembersSeeOutline);
    case 'members-list-leaves':
      return plain(t.courseReachMembersListLeaves);
    case 'members-list-returns':
      return plain(t.courseReachMembersListReturns);
    case 'lesson-created':
      return { text: (name = '') => t.courseStructureLessonCreated({ name }), parts: [text(sentence.name)] };
    case 'lesson-unplaced':
      return plain(t.courseStructureLessonUnplaced);
    case 'lesson-placed-later':
      return plain(t.courseStructureLessonPlacedLater);
    case 'module-created': {
      const step = sentence.courseStep;
      return {
        text: (name = '') => (step === null ? t.courseStructureModuleCreatedInGroup({ name }) : t.courseStructureModuleCreated({ name, step })),
        parts: [text(sentence.name)],
      };
    }
    case 'module-chapter': {
      const { position, lessons } = sentence;
      if (lessons.length === 0) return { text: (name = '') => t.courseStructureChapterEmpty({ position, name }), parts: [text(sentence.name)] };
      const parts: CourseReachPart[] = [text(sentence.name), { kind: 'lessons', lessons }];
      return lessons.length === 1
        ? { text: (name = '', lesson = '') => t.courseStructureChapterOne({ position, name, lesson }), parts }
        : { text: (name = '', list = '') => t.courseStructureChapter({ position, name, lessons: list }), parts };
    }
    case 'module-no-chapters':
      return plain(t.courseStructureNoChapters);
    case 'module-position':
      return modulePositionMessage(t, sentence.afterSteps);
    case 'staff-open-new-lessons':
      return plain(t.courseStructureStaffOpen);
    case 'lesson-renamed':
      return beforeAfter(t.courseRenameLessonRenamed, sentence.before, sentence.after);
    case 'lesson-name-shown':
      return plain(t.courseRenameLessonShown);
    case 'lesson-public-page-kept':
      return plain(t.courseRenameLessonPublicPageKept);
    case 'lesson-copies-kept':
      return plain(t.courseRenameLessonCopiesKept);
    case 'lesson-current-edition':
      return plain(t.courseRenameLessonCurrentEdition);
    case 'module-title-changed':
      return beforeAfter(t.courseRenameModuleTitle, sentence.before, sentence.after);
    case 'module-prefix-set':
      return prefixMessage(t.courseRenameModulePrefixSet, sentence.after);
    case 'module-prefix-changed':
      return beforeAfter(t.courseRenameModulePrefixChanged, sentence.before, sentence.after);
    case 'module-prefix-removed':
      return prefixMessage(t.courseRenameModulePrefixRemoved, sentence.before);
    case 'module-shown-as':
      return beforeAfter(t.courseRenameModuleShownAs, sentence.before, sentence.after);
    case 'module-name-shown':
      return plain(t.courseRenameModuleShown);
    case 'module-public-page-kept':
      return plain(t.courseRenameModulePublicPageKept);
    case 'no-grants-change':
      return plain(t.courseRenameNoGrants);
    case 'duration-changed':
      return plain(t.lessonFlagsDurationChanged({ before: sentence.before, after: sentence.after }));
    case 'duration-added':
      return plain(t.lessonFlagsDurationAdded({ after: sentence.after }));
    case 'duration-removed':
      return plain(t.lessonFlagsDurationRemoved({ before: sentence.before }));
    case 'duration-readers':
      return plain(t.lessonFlagsDurationReaders);
    case 'duration-current-edition':
      return plain(t.lessonFlagsDurationCurrentEdition);
    case 'duration-stale-check':
      return plain(t.lessonFlagsDurationStaleCheck);
    case 'preview-on':
      return plain(t.lessonFlagsPreviewOn);
    case 'preview-public-courses':
      return namesMessage(t.lessonFlagsPreviewPublicCourses, sentence.courses);
    case 'preview-archived-courses':
      return namesMessage(t.lessonFlagsPreviewArchivedCourses, sentence.courses);
    case 'preview-on-stale-check':
      return plain(t.lessonFlagsPreviewOnStaleCheck);
    case 'preview-off':
      return plain(t.lessonFlagsPreviewOff);
    case 'preview-off-stale-check':
      return plain(t.lessonFlagsPreviewOffStaleCheck);
    case 'description-set':
      return plain(t.courseDescriptionSet);
    case 'description-cleared':
      return plain(t.courseDescriptionCleared);
    case 'description-unchanged':
      return plain(t.courseDescriptionUnchanged);
    case 'description-readers-public':
      return plain(t.courseDescriptionReadersPublic);
    case 'description-readers-private':
      return plain(t.courseDescriptionReadersPrivate);
    case 'description-readers-archived':
      return plain(sentence.publiclyVisible ? t.courseDescriptionReadersArchivedPublic : t.courseDescriptionReadersArchivedPrivate);
    case 'description-stale-check':
      return plain(t.courseDescriptionStaleCheck);
  }
};

const plainPart = (t: Translations, part: CourseReachPart): string => {
  switch (part.kind) {
    case 'text':
      return part.value;
    case 'names':
      return part.labels.map((label) => {
        const name = courseReachNameMessage(t, label);
        return name.sentence(name.value);
      }).join(COURSE_REACH_NAME_SEPARATOR);
    case 'lessons':
      return part.lessons.map((lesson) => {
        const name = chapterLessonMessage(t, lesson);
        return name.sentence(name.value);
      }).join(COURSE_REACH_NAME_SEPARATOR);
  }
};

export const courseReachMessageText = (t: Translations, sentence: CourseSentence): string => {
  const message = courseReachMessage(t, sentence);
  return message.text(...message.parts.map((part) => plainPart(t, part)));
};
