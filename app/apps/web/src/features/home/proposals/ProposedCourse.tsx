import { Alert, Stack } from '@mui/material';

import { changeProposalCourseSummary, type ChangeProposalCourseSummary, type ChangeProposalOwnerView } from '#core/domain/index.js';

import { useTranslations, type Messages } from '../../../i18n/index.js';
import { FinePrint, WrapAnywhereText } from '../../../theme.js';
import { FieldDiffRow, FieldDiffText } from '../FieldDiff.js';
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

type GroupCourseItem = CourseFacts & Pick<ChangeProposalOwnerView, 'id' | 'target'>;

export const renamedLaterInGroup = (items: readonly GroupCourseItem[], index: number): boolean => {
  const item = items[index];
  return item !== undefined && item.operation === 'course.update' && items.slice(index + 1).some(
    (later) => later.operation === 'course.update' && later.target.id === item.target.id,
  );
};

export const GroupCourseSentences = ({ items }: { items: readonly GroupCourseItem[] }) => (
  <>
    {items.flatMap((item, index) => {
      const summary = courseSummaryOf(item);
      return summary === null ? [] : [
        <WrapAnywhereText key={item.id} variant="body2" data-testid={`proposal-approve-course-${item.id}`}>
          <CourseApprovalText summary={summary} audience={!renamedLaterInGroup(items, index)} />
        </WrapAnywhereText>,
      ];
    })}
  </>
);
