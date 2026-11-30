import { Fragment } from 'react';
import { Alert, Stack } from '@mui/material';

import {
  changeProposalChangesCourseReach,
  changeProposalCourseSummary,
  courseReachSentences,
  type ChangeProposalCourseSummary,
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

const RenameNotes = ({ rename, audience }: { rename: CourseRename; audience: boolean }) => {
  const t = useTranslations().changeProposals;
  if (rename.publicPage === 'changed') return <Alert severity="warning" data-testid="proposal-course-changed">{t.courseRenameReachChanged}</Alert>;
  return audience ? (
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
  audience = true,
}: {
  rename: CourseRename;
  labelComponent: 'h3' | 'h4';
  pending: boolean;
  audience?: boolean;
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
      {pending ? <RenameNotes rename={rename} audience={audience} /> : null}
    </Stack>
  );
};

export const CourseApprovalText = ({ summary, audience = true }: { summary: ChangeProposalCourseSummary; audience?: boolean }) => {
  const t = useTranslations().changeProposals;
  if (summary.operation === 'course.create') {
    return (
      <>
        <Isolated sentence={(name) => t.approveCourseCreate({ name })} value={summary.name} />
        {summary.privateAndEmpty ? ` ${t.courseCreatePrivate}` : null}
      </>
    );
  }
  const changed = summary.publicPage === 'changed';
  const publicPage = audience ? publicPageSentence(t, summary) : null;
  return (
    <>
      <Sentence
        text={(before, after) => t.approveCourseRename({ before, after })}
        parts={[<bdi key="before">{summary.nameBefore}</bdi>, <bdi key="after">{summary.nameAfter}</bdi>]}
      />
      {changed ? ` ${t.courseRenameReachChanged}` : null}
      {audience && !changed ? ` ${t.courseRenameSeen}` : null}
      {publicPage === null ? null : ` ${publicPage}`}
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
      <FieldDiffList
        items={sentences.map((sentence) => ({
          key: sentence.kind,
          content: (
            <WrapAnywhereText component="span" variant="body2" data-testid={`proposal-course-reach-${sentence.kind}`}>
              <CourseReachSentenceText sentence={sentence} />
            </WrapAnywhereText>
          ),
        }))}
      />
    </Stack>
  );
};

export const CourseReachApprovalText = ({ sentences, course }: { sentences: readonly CourseReachSentence[]; course: string | null }) => {
  const t = useTranslations().changeProposals;
  return (
    <>
      {course === null ? t.approveCourseReachUnnamed : <Isolated sentence={(name) => t.approveCourseReach({ course: name })} value={course} />}
      {sentences.map((sentence) => (
        <Fragment key={sentence.kind}>
          {' '}
          <CourseReachSentenceText sentence={sentence} />
        </Fragment>
      ))}
    </>
  );
};

type GroupCourseItem = CourseFacts & ReachFacts & TargetFacts;

export const renamedLaterInGroup = (items: readonly GroupCourseItem[], index: number): boolean => {
  const item = items[index];
  return item !== undefined && item.operation === 'course.update' && items.slice(index + 1).some(
    (later) => later.operation === 'course.update' && later.target.id === item.target.id && typeof later.input['name'] === 'string',
  );
};

export const GroupCourseSentences = ({ items, references }: { items: readonly GroupCourseItem[]; references?: GroupReferences }) => (
    <>
      {items.flatMap((item, index) => {
        const sentences = courseReachSentencesOf(item);
        if (sentences !== null) {
          return [
            <WrapAnywhereText key={item.id} variant="body2" data-testid={`proposal-approve-course-${item.id}`}>
              <CourseReachApprovalText sentences={sentences} course={targetName(proposalTarget(item, references))} />
            </WrapAnywhereText>,
          ];
        }
        const summary = courseSummaryOf(item);
        return summary === null ? [] : [
          <WrapAnywhereText key={item.id} variant="body2" data-testid={`proposal-approve-course-${item.id}`}>
            <CourseApprovalText summary={summary} audience={!renamedLaterInGroup(items, index)} />
          </WrapAnywhereText>,
        ];
      })}
    </>
);
