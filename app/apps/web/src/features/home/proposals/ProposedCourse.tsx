import { Fragment, type ReactNode } from 'react';
import { Alert, Stack } from '@mui/material';

import {
  changeProposalApplicable,
  changeProposalChangesCourseReach,
  changeProposalCourseSummary,
  changeProposalRenamesCourseStructure,
  courseDescriptionReview,
  courseReachSentences,
  courseRenameSentences,
  courseStructureSentences,
  lessonFlagsSentences,
  type ChangeProposalCourseSummary,
  type CourseGroupFollowUp,
  type ChangeProposalOwnerView,
  type CourseDescriptionReview,
  type CourseReachLabel,
  type CourseReachSentence,
  type CourseRenameSentence,
  type CourseStructureChapterLesson,
  type CourseStructureSentence,
  type CourseStructureSentenceOptions,
  type LessonFlagsSentence,
  visibleUntrustedText,
} from '#core/domain/index.js';

import { useTranslations, type Messages } from '../../../i18n/index.js';
import { Eyebrow, FinePrint, PreWrapText, WrapAnywhereText } from '../../../theme.js';
import { FieldDiffEmpty, FieldDiffList, FieldDiffRow, FieldDiffText } from '../FieldDiff.js';
import { chapterLessonMessage, COURSE_REACH_NAME_SEPARATOR, courseReachMessage, courseReachNameMessage, visibleLessonFlagsSentence, type CourseSentence } from './course-reach-message.js';
import { Isolated, Sentence } from './proposal-text.js';

type CourseFacts = Pick<ChangeProposalOwnerView, 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'operation' | 'targetCourse' | 'targetLabel'>>;

export type CourseRename = Extract<ChangeProposalCourseSummary, { operation: 'course.update' }>;

export const courseSummaryOf = (proposal: CourseFacts, liveNameChangedTo?: string | null): ChangeProposalCourseSummary | null =>
  proposal.operation === undefined ? null : changeProposalCourseSummary({
    operation: proposal.operation,
    input: proposal.input,
    effect: proposal.effect,
    targetLabel: proposal.targetLabel ?? null,
    ...(proposal.targetCourse === undefined ? {} : { targetCourse: proposal.targetCourse }),
  }, liveNameChangedTo);

export const CourseName = ({ name }: { name: string }) => <FieldDiffText breakAnywhere><bdi>{name}</bdi></FieldDiffText>;

const publicPageSentence = (t: Messages['changeProposals'], rename: CourseRename, conditional = false): string | null => {
  switch (rename.publicPage) {
    case 'shown':
      return conditional ? t.courseRenameGroupPublic : t.courseRenamePublic;
    case 'unknown':
      return conditional ? t.courseRenameGroupMaybePublic : t.courseRenameMaybePublic;
    case 'none':
    case 'changed':
      return null;
  }
};

const PublicPageNote = ({ rename }: { rename: CourseRename }) => {
  const sentence = publicPageSentence(useTranslations().changeProposals, rename);
  return sentence === null ? null : <Alert severity="info" data-testid="proposal-course-public">{sentence}</Alert>;
};

const renameRefused = (rename: CourseRename): boolean => rename.liveNameChangedTo !== null || rename.publicPage === 'changed';

const RenameWarning = ({ rename }: { rename: CourseRename }) => {
  const t = useTranslations().changeProposals;
  return (
    <>
      {rename.liveNameChangedTo === null ? null : <Isolated sentence={(name) => t.courseRenameNameChanged({ name })} value={rename.liveNameChangedTo} />}
      {rename.liveNameChangedTo !== null && rename.publicPage === 'changed' ? ' ' : null}
      {rename.publicPage === 'changed' ? t.courseRenameReachChanged : null}
    </>
  );
};

const RenameNotes = ({ rename, followUp }: { rename: CourseRename; followUp: CourseGroupFollowUp }) => {
  const t = useTranslations().changeProposals;
  if (renameRefused(rename)) return <Alert severity="warning" data-testid="proposal-course-changed"><RenameWarning rename={rename} /></Alert>;
  if (followUp === 'page-changes') return <FinePrint component="p" data-testid="proposal-course-later-step">{t.courseLaterStepChangesPage}</FinePrint>;
  return followUp === null ? (
    <>
      <FinePrint component="p" data-testid="proposal-course-seen">{t.courseRenameSeen}</FinePrint>
      <PublicPageNote rename={rename} />
    </>
  ) : null;
};

export const CourseRenameRows = ({
  rename,
  labelComponent,
  state,
  followUp = null,
}: {
  rename: CourseRename;
  labelComponent: 'h3' | 'h4';
  state: 'pending-single' | 'pending-group' | 'applied' | 'not-applied';
  followUp?: CourseGroupFollowUp;
}) => {
  const t = useTranslations().changeProposals;
  const pending = state === 'pending-single' || state === 'pending-group';
  const liveColumns = state === 'pending-single' && !renameRefused(rename);
  return (
    <Stack useFlexGap spacing="0.5rem" data-testid="proposal-course-review">
      <FieldDiffRow
        label={t.fields.courseName}
        labelComponent={labelComponent}
        changed
        data-testid="proposal-course-name"
        columns={[
          { label: liveColumns ? t.columnNow : t.courseRenameRecordedBefore, value: <CourseName name={rename.nameBefore} /> },
          { label: liveColumns ? t.columnAfter : state === 'applied' ? t.courseRenameAfter : t.courseRenameProposed, value: <CourseName name={rename.nameAfter} /> },
        ]}
      />
      {pending ? <RenameNotes rename={rename} followUp={followUp} /> : null}
    </Stack>
  );
};

export const courseCreateNote = (t: Messages['changeProposals'], summary: Extract<ChangeProposalCourseSummary, { operation: 'course.create' }>, followUp: CourseGroupFollowUp, conditional = false): string | null => {
  if (followUp === 'page-changes') return t.courseLaterStepChangesPage;
  if (followUp === 'gets-modules' && summary.privateAndEmpty) return t.courseLaterStepAddsModules;
  return summary.privateAndEmpty ? (conditional ? t.courseCreateGroupPrivate : t.courseCreatePrivate) : null;
};

const renameNotes = (t: Messages['changeProposals'], summary: CourseRename, followUp: CourseGroupFollowUp, conditional: boolean): string[] => {
  if (renameRefused(summary)) return [];
  if (followUp === 'page-changes') return [t.courseLaterStepChangesPage];
  if (followUp === 'renamed') return [];
  const publicPage = publicPageSentence(t, summary, conditional);
  const seen = conditional ? t.courseRenameGroupSeen : t.courseRenameSeen;
  return publicPage === null ? [seen] : [seen, publicPage];
};

export const CourseApprovalText = ({ summary, followUp = null, grouped = false, conditional = false }: {
  summary: ChangeProposalCourseSummary;
  followUp?: CourseGroupFollowUp;
  grouped?: boolean;
  conditional?: boolean;
}) => {
  const t = useTranslations().changeProposals;
  if (summary.operation === 'course.create') {
    const note = courseCreateNote(t, summary, followUp, conditional);
    return (
      <>
        <Isolated sentence={(name) => t.approveCourseCreate({ name, conditional })} value={summary.name} />
        {note === null ? null : ` ${note}`}
      </>
    );
  }
  const refused = renameRefused(summary);
  const sentence = refused || grouped ? t.approveCourseRenameRecorded : t.approveCourseRename;
  return (
    <>
      <Sentence
        text={(before, after) => sentence({ before, after })}
        parts={[<bdi key="before">{summary.nameBefore}</bdi>, <bdi key="after">{summary.nameAfter}</bdi>]}
      />
      {refused ? <>{' '}<RenameWarning rename={summary} /></> : null}
      {renameNotes(t, summary, followUp, conditional).map((note) => ` ${note}`).join('')}
    </>
  );
};

type ReachFacts = Pick<ChangeProposalOwnerView, 'id' | 'input' | 'effect' | 'target'> & Partial<Pick<ChangeProposalOwnerView, 'operation' | 'accessLabels'>>;

export const COURSE_REACH_REVIEWED_FIELDS: readonly string[] = ['name', 'publiclyVisible', 'archived', 'salesUrl'];

export const courseReachSentencesOf = (proposal: Omit<ReachFacts, 'id' | 'target'>): CourseReachSentence[] | null => {
  if (proposal.operation === undefined) return null;
  const item = { operation: proposal.operation, input: proposal.input, effect: proposal.effect };
  if (!changeProposalChangesCourseReach(item)) return null;
  return courseReachSentences(item, {
    labels: { modules: proposal.accessLabels?.modules ?? [], lessons: proposal.accessLabels?.lessons ?? [] },
  });
};

export const COURSE_STRUCTURE_REVIEWED_FIELDS: readonly string[] = ['name', 'isPreview', 'contentBlocks', 'courseIds', 'chapters', 'courseModuleOrder'];

export type CourseStructureGroup = NonNullable<CourseStructureSentenceOptions['group']>;

export type StructureFacts = Pick<ChangeProposalOwnerView, 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'id' | 'operation' | 'target'>>;

export const courseStructureSentencesOf = (proposal: StructureFacts, group?: CourseStructureGroup): CourseStructureSentence[] | null => {
  const { operation, target } = proposal;
  if (operation === undefined || (target !== undefined && !changeProposalApplicable({ operation, target }))) return null;
  return courseStructureSentences(
    { operation, input: proposal.input, effect: proposal.effect, ...(proposal.id === undefined ? {} : { id: proposal.id }) },
    group === undefined ? {} : { group },
  );
};

export const COURSE_RENAME_REVIEWED_FIELDS: readonly string[] = ['name', 'title', 'prefix'];

export const isCourseRename = (proposal: Partial<Pick<ChangeProposalOwnerView, 'operation'>>): boolean =>
  proposal.operation !== undefined && changeProposalRenamesCourseStructure({ operation: proposal.operation });

export const courseRenameSentencesOf = (proposal: StructureFacts): CourseRenameSentence[] | null => {
  const { operation, target } = proposal;
  if (operation === undefined || (target !== undefined && !changeProposalApplicable({ operation, target }))) return null;
  return courseRenameSentences({ operation, input: proposal.input, effect: proposal.effect });
};

export const lessonFlagsSentencesOf = (
  proposal: StructureFacts & Partial<Pick<ChangeProposalOwnerView, 'accessLabels'>>,
): LessonFlagsSentence[] | null => {
  const { operation, target } = proposal;
  if (operation === undefined || target === undefined || !changeProposalApplicable({ operation, target })) return null;
  const sentences = lessonFlagsSentences(
    { operation, target, input: proposal.input, effect: proposal.effect },
    { courses: proposal.accessLabels?.courses ?? [] },
  );
  return sentences === null ? null : sentences.map(visibleLessonFlagsSentence);
};

export const courseDescriptionReviewOf = (proposal: StructureFacts): CourseDescriptionReview | null => {
  const { operation, target } = proposal;
  if (operation === undefined || target === undefined || !changeProposalApplicable({ operation, target })) return null;
  return courseDescriptionReview({ operation, target, input: proposal.input, effect: proposal.effect });
};

const ReachName = ({ label }: { label: CourseReachLabel }) => {
  const name = courseReachNameMessage(useTranslations().changeProposals, label);
  return <Isolated sentence={name.sentence} value={name.value} />;
};

const ReachNames = ({ labels }: { labels: readonly CourseReachLabel[] }) => (
  <>
    {labels.map((label, index) => (
      <Fragment key={label.id}>
        {index === 0 ? null : COURSE_REACH_NAME_SEPARATOR}
        <ReachName label={label} />
      </Fragment>
    ))}
  </>
);

const ChapterLessons = ({ lessons }: { lessons: readonly CourseStructureChapterLesson[] }) => {
  const t = useTranslations().changeProposals;
  return (
    <>
      {lessons.map((lesson, index) => {
        const name = chapterLessonMessage(t, lesson);
        return (
          <Fragment key={index}>
            {index === 0 ? null : COURSE_REACH_NAME_SEPARATOR}
            <Isolated sentence={name.sentence} value={name.value} />
          </Fragment>
        );
      })}
    </>
  );
};

const CourseReachSentenceText = ({ sentence }: { sentence: CourseSentence }) => {
  const message = courseReachMessage(useTranslations().changeProposals, sentence);
  return (
    <Sentence
      text={message.text}
      parts={message.parts.map((part, index) => {
        switch (part.kind) {
          case 'text':
            return <bdi key={index}>{part.value}</bdi>;
          case 'names':
            return <ReachNames key={index} labels={part.labels} />;
          case 'lessons':
            return <ChapterLessons key={index} lessons={part.lessons} />;
        }
      })}
    />
  );
};

export const CourseReachSentenceList = ({ sentences, testIdPrefix }: { sentences: readonly CourseSentence[]; testIdPrefix: string }) => (
  <FieldDiffList
    items={sentences.map((sentence, index) => ({
      key: `${sentence.kind}-${String(index)}`,
      content: (
        <WrapAnywhereText component="span" variant="body2" data-testid={`${testIdPrefix}-${sentence.kind}`}>
          <CourseReachSentenceText sentence={sentence} />
        </WrapAnywhereText>
      ),
    }))}
  />
);

export const CourseReachRows = ({
  sentences,
  labelComponent,
  pending,
}: {
  sentences: readonly CourseSentence[];
  labelComponent: 'h3' | 'h4';
  pending: boolean;
}) => {
  const t = useTranslations().changeProposals;
  return (
    <Stack useFlexGap spacing="0.35rem" data-testid="proposal-course-reach">
      <Eyebrow variant="overline" component={labelComponent}>{pending ? t.courseReachOnceApproved : t.courseReachStated}</Eyebrow>
      <CourseReachSentenceList sentences={sentences} testIdPrefix="proposal-course-reach" />
    </Stack>
  );
};

export const CourseReachApprovalLead = ({ course }: { course: string | null }) => {
  const t = useTranslations().changeProposals;
  return course === null ? t.approveCourseReachUnnamed : <Isolated sentence={(name) => t.approveCourseReach({ course: name })} value={visibleUntrustedText(course)} />;
};

export const COURSE_REACH_APPROVAL_LIST = 'proposal-approve-course-reach';

export const CourseReachApprovalBlock = ({ sentences, lead, target = null, testId }: {
  sentences: readonly CourseSentence[];
  lead: ReactNode;
  target?: ReactNode;
  testId: string;
}) => (
  <Stack useFlexGap spacing="0.35rem" data-testid={testId}>
    <WrapAnywhereText variant="body2">{lead}</WrapAnywhereText>
    {target}
    <CourseReachSentenceList sentences={sentences} testIdPrefix={COURSE_REACH_APPROVAL_LIST} />
  </Stack>
);

const DescriptionText = ({ lines }: { lines: readonly string[] }) => {
  const t = useTranslations().changeProposals;
  return lines.length === 0
    ? <FieldDiffEmpty>{t.emptyValue}</FieldDiffEmpty>
    : <PreWrapText component="p" variant="body2"><bdi>{lines.join('\n')}</bdi></PreWrapText>;
};

export const ProposedCourseDescription = ({ review, labelComponent = null, pending, testIdPrefix = 'proposal-course-reach' }: {
  review: CourseDescriptionReview;
  labelComponent?: 'h3' | 'h4' | null;
  pending: boolean;
  testIdPrefix?: string;
}) => {
  const t = useTranslations().changeProposals;
  return (
    <Stack useFlexGap spacing="0.5rem" data-testid="proposal-course-description">
      {labelComponent === null ? null : <Eyebrow variant="overline" component={labelComponent}>{pending ? t.courseReachOnceApproved : t.courseReachStated}</Eyebrow>}
      <CourseReachSentenceList sentences={review.sentences} testIdPrefix={testIdPrefix} />
      <FieldDiffRow
        label={t.fields.description}
        labelComponent={labelComponent ?? 'h4'}
        changed
        data-testid="proposal-course-description-text"
        columns={[
          { label: t.columnAtSubmission, value: <DescriptionText lines={review.before} /> },
          { label: t.columnAfter, value: <DescriptionText lines={review.after} /> },
        ]}
      />
    </Stack>
  );
};
