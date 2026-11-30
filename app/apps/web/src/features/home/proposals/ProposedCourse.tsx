import { Fragment } from 'react';
import { Alert, Stack } from '@mui/material';

import {
  changeProposalChangesCourseReach,
  changeProposalCourseSummary,
  courseGroupFollowUp,
  courseReachSentences,
  type ChangeProposalCourseSummary,
  type CourseGroupFollowUp,
  type ChangeProposalOwnerView,
  type CourseReachLabel,
  type CourseReachSentence,
} from '#core/domain/index.js';

import { useTranslations, type Messages } from '../../../i18n/index.js';
import { Eyebrow, FinePrint, WrapAnywhereText } from '../../../theme.js';
import { FieldDiffList, FieldDiffRow, FieldDiffText } from '../FieldDiff.js';
import { COURSE_REACH_NAME_SEPARATOR, courseReachMessage, courseReachNameMessage } from './course-reach-message.js';
import { proposalTarget, targetName, type GroupReferences, type TargetFacts } from './proposal-display.js';
import { Isolated, Sentence } from './proposal-text.js';

type CourseFacts = Pick<ChangeProposalOwnerView, 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'operation' | 'targetCourse'>>;

export type CourseRename = Extract<ChangeProposalCourseSummary, { operation: 'course.update' }>;

export const courseSummaryOf = (proposal: CourseFacts): ChangeProposalCourseSummary | null =>
  proposal.operation === undefined ? null : changeProposalCourseSummary({
    operation: proposal.operation,
    input: proposal.input,
    effect: proposal.effect,
    ...(proposal.targetCourse === undefined ? {} : { targetCourse: proposal.targetCourse }),
  });

export const CourseName = ({ name }: { name: string }) => <FieldDiffText breakAnywhere><bdi>{name}</bdi></FieldDiffText>;

const publicPageSentence = (t: Messages['changeProposals'], rename: CourseRename): string | null => {
  switch (rename.publicPage) {
    case 'shown':
      return t.courseRenamePublic;
    case 'unknown':
      return t.courseRenameMaybePublic;
    case 'none':
    case 'changed':
      return null;
  }
};

const PublicPageNote = ({ rename }: { rename: CourseRename }) => {
  const sentence = publicPageSentence(useTranslations().changeProposals, rename);
  return sentence === null ? null : <Alert severity="info" data-testid="proposal-course-public">{sentence}</Alert>;
};

const RenameNotes = ({ rename, followUp }: { rename: CourseRename; followUp: CourseGroupFollowUp }) => {
  const t = useTranslations().changeProposals;
  if (rename.publicPage === 'changed') return <Alert severity="warning" data-testid="proposal-course-changed">{t.courseRenameReachChanged}</Alert>;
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
  pending,
  followUp = null,
}: {
  rename: CourseRename;
  labelComponent: 'h3' | 'h4';
  pending: boolean;
  followUp?: CourseGroupFollowUp;
}) => {
  const t = useTranslations().changeProposals;
  return (
    <Stack useFlexGap spacing="0.5rem" data-testid="proposal-course-review">
      <FieldDiffRow
        label={t.fields.courseName}
        labelComponent={labelComponent}
        changed
        data-testid="proposal-course-name"
        columns={[
          { label: t.columnNow, value: <CourseName name={rename.nameBefore} /> },
          { label: t.columnAfter, value: <CourseName name={rename.nameAfter} /> },
        ]}
      />
      {pending ? <RenameNotes rename={rename} followUp={followUp} /> : null}
    </Stack>
  );
};

export const courseCreateNote = (t: Messages['changeProposals'], summary: Extract<ChangeProposalCourseSummary, { operation: 'course.create' }>, followUp: CourseGroupFollowUp): string | null => {
  if (followUp === 'page-changes') return t.courseLaterStepChangesPage;
  if (followUp === 'gets-modules') return t.courseLaterStepAddsModules;
  return summary.privateAndEmpty ? t.courseCreatePrivate : null;
};

const renameNotes = (t: Messages['changeProposals'], summary: CourseRename, followUp: CourseGroupFollowUp): string[] => {
  if (summary.publicPage === 'changed') return [t.courseRenameReachChanged];
  if (followUp === 'page-changes') return [t.courseLaterStepChangesPage];
  if (followUp === 'renamed') return [];
  const publicPage = publicPageSentence(t, summary);
  return publicPage === null ? [t.courseRenameSeen] : [t.courseRenameSeen, publicPage];
};

export const CourseApprovalText = ({ summary, followUp = null }: { summary: ChangeProposalCourseSummary; followUp?: CourseGroupFollowUp }) => {
  const t = useTranslations().changeProposals;
  if (summary.operation === 'course.create') {
    const note = courseCreateNote(t, summary, followUp);
    return (
      <>
        <Isolated sentence={(name) => t.approveCourseCreate({ name })} value={summary.name} />
        {note === null ? null : ` ${note}`}
      </>
    );
  }
  return (
    <>
      <Sentence
        text={(before, after) => t.approveCourseRename({ before, after })}
        parts={[<bdi key="before">{summary.nameBefore}</bdi>, <bdi key="after">{summary.nameAfter}</bdi>]}
      />
      {renameNotes(t, summary, followUp).map((note) => ` ${note}`).join('')}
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

const CourseReachSentenceText = ({ sentence }: { sentence: CourseReachSentence }) => {
  const message = courseReachMessage(useTranslations().changeProposals, sentence);
  return (
    <Sentence
      text={message.text}
      parts={message.parts.map((part, index) => (part.kind === 'text' ? <bdi key={index}>{part.value}</bdi> : <ReachNames key={index} labels={part.labels} />))}
    />
  );
};

export const CourseReachSentenceList = ({ sentences, testIdPrefix }: { sentences: readonly CourseReachSentence[]; testIdPrefix: string }) => (
  <FieldDiffList
    items={sentences.map((sentence) => ({
      key: sentence.kind,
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
  sentences: readonly CourseReachSentence[];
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
  return course === null ? t.approveCourseReachUnnamed : <Isolated sentence={(name) => t.approveCourseReach({ course: name })} value={course} />;
};

export const COURSE_REACH_APPROVAL_LIST = 'proposal-approve-course-reach';

const CourseReachApprovalBlock = ({ sentences, course, testId }: { sentences: readonly CourseReachSentence[]; course: string | null; testId: string }) => (
  <Stack useFlexGap spacing="0.35rem" data-testid={testId}>
    <WrapAnywhereText variant="body2"><CourseReachApprovalLead course={course} /></WrapAnywhereText>
    <CourseReachSentenceList sentences={sentences} testIdPrefix={COURSE_REACH_APPROVAL_LIST} />
  </Stack>
);

type GroupCourseItem = CourseFacts & ReachFacts & TargetFacts & Pick<ChangeProposalOwnerView, 'operation'>;

export const GroupCourseSentences = ({ items, references }: { items: readonly GroupCourseItem[]; references?: GroupReferences }) => (
    <>
      {items.flatMap((item, index) => {
        const sentences = courseReachSentencesOf(item);
        if (sentences !== null) {
          return [
            <CourseReachApprovalBlock
              key={item.id}
              sentences={sentences}
              course={targetName(proposalTarget(item, references))}
              testId={`proposal-approve-course-${item.id}`}
            />,
          ];
        }
        const summary = courseSummaryOf(item);
        return summary === null ? [] : [
          <WrapAnywhereText key={item.id} variant="body2" data-testid={`proposal-approve-course-${item.id}`}>
            <CourseApprovalText summary={summary} followUp={courseGroupFollowUp(items, index)} />
          </WrapAnywhereText>,
        ];
      })}
    </>
);
