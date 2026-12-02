import { Alert, Stack } from '@mui/material';

import { changeProposalCourseSummary, changeProposalGroupCourseNameDrift, type ChangeProposalCourseSummary, type ChangeProposalOwnerView } from '#core/domain/index.js';

import { useTranslations, type Messages } from '../../../i18n/index.js';
import { FinePrint, WrapAnywhereText } from '../../../theme.js';
import { FieldDiffRow, FieldDiffText } from '../FieldDiff.js';
import { Isolated, Sentence } from './proposal-text.js';

type CourseFacts = Pick<ChangeProposalOwnerView, 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'operation' | 'targetLabel' | 'targetCourse'>>;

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
      {rename.liveNameChangedTo === null ? null : (
        <Isolated sentence={(name) => t.courseRenameNameChanged({ name })} value={rename.liveNameChangedTo} />
      )}
      {rename.liveNameChangedTo !== null && rename.publicPage === 'changed' ? ' ' : null}
      {rename.publicPage === 'changed' ? t.courseRenameReachChanged : null}
    </>
  );
};

const RenameNotes = ({ rename, audience }: { rename: CourseRename; audience: boolean }) => {
  const t = useTranslations().changeProposals;
  if (renameRefused(rename)) return <Alert severity="warning" data-testid="proposal-course-changed"><RenameWarning rename={rename} /></Alert>;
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
  state,
  audience = true,
}: {
  rename: CourseRename;
  labelComponent: 'h3' | 'h4';
  state: 'pending-single' | 'pending-group' | 'applied' | 'not-applied';
  audience?: boolean;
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
      {pending ? <RenameNotes rename={rename} audience={audience} /> : null}
    </Stack>
  );
};

export const CourseApprovalText = ({
  summary,
  audience = true,
  grouped = false,
  conditional = false,
}: {
  summary: ChangeProposalCourseSummary;
  audience?: boolean;
  grouped?: boolean;
  conditional?: boolean;
}) => {
  const t = useTranslations().changeProposals;
  if (summary.operation === 'course.create') {
    return (
      <>
        <Isolated sentence={(name) => t.approveCourseCreate({ name, conditional })} value={summary.name} />
        {summary.privateAndEmpty ? ` ${conditional ? t.courseCreateGroupPrivate : t.courseCreatePrivate}` : null}
      </>
    );
  }
  const refused = renameRefused(summary);
  const sentence = refused || grouped ? t.approveCourseRenameRecorded : t.approveCourseRename;
  const publicPage = audience && !refused ? publicPageSentence(t, summary, conditional) : null;
  return (
    <>
      <Sentence
        text={(before, after) => sentence({ before, after })}
        parts={[<bdi key="before">{summary.nameBefore}</bdi>, <bdi key="after">{summary.nameAfter}</bdi>]}
      />
      {refused ? <>{' '}<RenameWarning rename={summary} /></> : null}
      {audience && !refused ? ` ${conditional ? t.courseRenameGroupSeen : t.courseRenameSeen}` : null}
      {publicPage === null ? null : ` ${publicPage}`}
    </>
  );
};

type GroupCourseItem = CourseFacts & Pick<ChangeProposalOwnerView, 'id' | 'operation' | 'target'>;

export const renamedLaterInGroup = (items: readonly GroupCourseItem[], index: number): boolean => {
  const item = items[index];
  return item !== undefined && item.operation === 'course.update' && items.slice(index + 1).some(
    (later) => later.operation === 'course.update' && later.target.id === item.target.id,
  );
};

export const GroupCourseSentences = ({ items, drift = changeProposalGroupCourseNameDrift(items), conditional = false }: {
  items: readonly GroupCourseItem[];
  drift?: ReadonlyMap<string, string>;
  conditional?: boolean;
}) => {
  return (
    <>
      {items.flatMap((item, index) => {
        const summary = courseSummaryOf(item, drift.get(item.target.id ?? '') ?? null);
        return summary === null ? [] : [
          <WrapAnywhereText key={item.id} variant="body2" data-testid={`proposal-approve-course-${item.id}`}>
            <CourseApprovalText summary={summary} audience={!renamedLaterInGroup(items, index)} grouped conditional={conditional} />
          </WrapAnywhereText>,
        ];
      })}
    </>
  );
};
