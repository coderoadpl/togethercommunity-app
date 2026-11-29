import { Fragment } from 'react';
import { Alert, Stack } from '@mui/material';

import {
  changeProposalChangesCourseReach,
  changeProposalCourseSummary,
  courseReachGroupSummary,
  courseReachSentences,
  type ChangeProposalCourseSummary,
  type ChangeProposalOwnerView,
  type CourseReachGroupSummary,
  type CourseReachLabel,
  type CourseReachSentence,
  type CourseSalesAddress,
} from '#core/domain/index.js';

import { useTranslations, type Messages } from '../../../i18n/index.js';
import { Eyebrow, FinePrint, WrapAnywhereText } from '../../../theme.js';
import { FieldDiffList, FieldDiffRow, FieldDiffText } from '../FieldDiff.js';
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

export const courseReachSentencesOf = (proposal: Omit<ReachFacts, 'id' | 'target'>, summarized?: ReadonlySet<string>): CourseReachSentence[] | null => {
  if (proposal.operation === undefined) return null;
  const item = { operation: proposal.operation, input: proposal.input, effect: proposal.effect };
  if (!changeProposalChangesCourseReach(item)) return null;
  return courseReachSentences(item, {
    labels: { modules: proposal.accessLabels?.modules ?? [], lessons: proposal.accessLabels?.lessons ?? [] },
    ...(summarized === undefined ? {} : { summarizedLessonIds: summarized }),
  });
};

export const courseReachGroupSummaryOf = (items: readonly ReachFacts[]): CourseReachGroupSummary | null =>
  courseReachGroupSummary(
    items.flatMap((item) => (item.operation === undefined ? [] : [{ ...item, operation: item.operation }])),
    {
      modules: items.flatMap((item) => item.accessLabels?.modules ?? []),
      lessons: items.flatMap((item) => item.accessLabels?.lessons ?? []),
    },
  );

const ReachName = ({ label }: { label: CourseReachLabel }) => {
  const t = useTranslations().changeProposals;
  return label.title === null
    ? <Isolated sentence={(id) => t.accessGone({ id })} value={label.id} />
    : <Isolated sentence={(name) => t.accessName({ name })} value={label.title} />;
};

const ReachNames = ({ labels }: { labels: readonly CourseReachLabel[] }) => (
  <>
    {labels.map((label, index) => (
      <Fragment key={label.id}>
        {index === 0 ? null : ', '}
        <ReachName label={label} />
      </Fragment>
    ))}
  </>
);

const NamesSentence = ({ text, labels }: { text: (params: { names: string; count: number }) => string; labels: readonly CourseReachLabel[] }) => (
  <Sentence text={(names) => text({ names, count: labels.length })} parts={[<ReachNames key="names" labels={labels} />]} />
);

const AddressSentence = ({ text, address }: { text: Messages['changeProposals']['courseReachSalesAddressActive']; address: CourseSalesAddress }) => (
  <Sentence
    text={(written, site, ascii) => text({ address: written, site: address.host === null ? null : site, ascii: address.asciiHost === null ? null : ascii })}
    parts={[<bdi key="address">{address.address}</bdi>, <bdi key="site">{address.host}</bdi>, <bdi key="ascii">{address.asciiHost}</bdi>]}
  />
);

const CourseReachSentenceText = ({ sentence }: { sentence: CourseReachSentence }) => {
  const t = useTranslations().changeProposals;
  switch (sentence.kind) {
    case 'renamed': {
      const renamed = sentence.publicPage ? t.courseReachRenamedPublic : t.courseReachRenamed;
      return <Sentence text={(before, after) => renamed({ before, after })} parts={[<bdi key="before">{sentence.before}</bdi>, <bdi key="after">{sentence.after}</bdi>]} />;
    }
    case 'page-opens':
      return (
        <>
          <Sentence
            text={(modules, lessons) => t.courseReachPageOpens({ modules, moduleCount: sentence.modules.length, lessons, lessonCount: sentence.previewLessons.length })}
            parts={[<ReachNames key="modules" labels={sentence.modules} />, <ReachNames key="lessons" labels={sentence.previewLessons} />]}
          />
          {` ${t.courseReachPageCheck}`}
        </>
      );
    case 'previews-already-open':
      return <NamesSentence text={t.courseReachPreviewsAlreadyOpen} labels={sentence.lessons} />;
    case 'page-closes':
      return <NamesSentence text={t.courseReachPageCloses} labels={sentence.previewLessons} />;
    case 'previews-stay-open':
      return <NamesSentence text={t.courseReachPreviewsStayOpen} labels={sentence.lessons} />;
    case 'no-page':
      return <>{sentence.archived ? t.courseReachNoPageArchived : t.courseReachNoPagePrivate}</>;
    case 'page-when-restored':
      return <>{sentence.opens ? t.courseReachOpensWhenRestored : t.courseReachClosedWhenRestored}</>;
    case 'sales-address-active':
      return <AddressSentence text={t.courseReachSalesAddressActive} address={sentence.address} />;
    case 'sales-address-unused':
      return <AddressSentence text={t.courseReachSalesAddressUnused} address={sentence.address} />;
    case 'sales-address-removed':
      return <>{sentence.pageShown ? t.courseReachSalesAddressRemovedShown : t.courseReachSalesAddressRemovedHidden}</>;
    case 'member-access-unchanged':
      return <>{t.courseReachMemberAccessUnchanged}</>;
    case 'members-without-page':
      return <>{sentence.archived ? t.courseReachMembersArchived : t.courseReachMembersPrivate}</>;
    case 'members-list-leaves':
      return <>{t.courseReachMembersListLeaves}</>;
    case 'members-list-returns':
      return <>{t.courseReachMembersListReturns}</>;
  }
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

export const GroupReachSummary = ({ summary, testId }: { summary: CourseReachGroupSummary | null; testId: string }) => {
  const t = useTranslations().changeProposals;
  if (summary === null) return null;
  const open = summary.lessons.filter((entry) => entry.openAfterGroup).map((entry) => entry.lesson);
  const closed = summary.lessons.filter((entry) => !entry.openAfterGroup).map((entry) => entry.lesson);
  return (
    <>
      {open.length === 0 ? null : (
        <WrapAnywhereText variant="body2" data-testid={`${testId}-open`}><NamesSentence text={t.courseReachGroupStayOpen} labels={open} /></WrapAnywhereText>
      )}
      {closed.length === 0 ? null : (
        <WrapAnywhereText variant="body2" data-testid={`${testId}-closed`}><NamesSentence text={t.courseReachGroupClosed} labels={closed} /></WrapAnywhereText>
      )}
    </>
  );
};

type GroupCourseItem = CourseFacts & ReachFacts & TargetFacts;

export const renamedLaterInGroup = (items: readonly GroupCourseItem[], index: number): boolean => {
  const item = items[index];
  return item !== undefined && item.operation === 'course.update' && items.slice(index + 1).some(
    (later) => later.operation === 'course.update' && later.target.id === item.target.id,
  );
};

export const GroupCourseSentences = ({ items, references }: { items: readonly GroupCourseItem[]; references?: GroupReferences }) => {
  const reach = courseReachGroupSummaryOf(items);
  return (
    <>
      {items.flatMap((item, index) => {
        const sentences = courseReachSentencesOf(item, reach?.summarizedLessonIds.get(item.id));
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
      <GroupReachSummary summary={reach} testId="proposal-approve-course-reach-summary" />
    </>
  );
};
