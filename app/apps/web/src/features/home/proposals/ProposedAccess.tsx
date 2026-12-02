import { Fragment } from 'react';
import { Alert, Stack } from '@mui/material';

import { isChangeProposalReference, sameAccessItems, type AccessItem, type ChangeProposalAccessChange, type ChangeProposalAccessLabels } from '#core/domain/index.js';

import { useTranslations } from '../../../i18n/index.js';
import { WrapAnywhereText } from '../../../theme.js';
import { FieldDiffEmpty, FieldDiffList, FieldDiffRow } from '../FieldDiff.js';
import { referencedItem, renamedLiveCourse, type GroupItemReference, type GroupReferences } from './proposal-display.js';
import { Isolated, Sentence } from './proposal-text.js';

type Labels = ChangeProposalAccessLabels | undefined;

type References = GroupReferences | undefined;

const createdCourse = (references: References, id: string): GroupItemReference | null => {
  const item = references === undefined ? null : referencedItem(id, references);
  return item?.thing === 'course' ? item : null;
};

type NamedKind = keyof Pick<ChangeProposalAccessLabels, 'courses' | 'modules' | 'lessons'>;

const isGone = (labels: Labels, kind: NamedKind, id: string): boolean =>
  labels !== undefined && (labels[kind].find((entry) => entry.id === id)?.title ?? null) === null;

const namesGoneOrArchived = (items: readonly AccessItem[], labels: Labels, references: References): boolean => items.some((item) => {
  const courseGone = createdCourse(references, item.courseId) === null && isGone(labels, 'courses', item.courseId);
  if (courseGone || labels?.archivedCourses?.includes(item.courseId) === true) return true;
  switch (item.level) {
    case 'course':
      return (item.excludedModuleIds ?? []).some((id) => isGone(labels, 'modules', id));
    case 'modules':
      return item.moduleIds.some((id) => isGone(labels, 'modules', id));
    case 'lessons':
      return item.lessonIds.some((id) => isGone(labels, 'lessons', id));
  }
});

const titleShared = (labels: Labels, kind: NamedKind, id: string, title: string): boolean =>
  labels !== undefined && labels[kind].some((entry) => entry.id !== id && entry.title === title);

export const accessFacts = (change: ChangeProposalAccessChange, labels: Labels, references?: GroupReferences): { refused: boolean } => ({
  refused: namesGoneOrArchived(change.after, labels, references),
});

const CreatedCourseName = ({ course, applied }: { course: GroupItemReference; applied: boolean }) => {
  const t = useTranslations().changeProposals;
  return course.finalLabel === null
    ? <>{t.accessCreatedCourseUnnamed({ position: course.position, applied })}</>
    : <Isolated sentence={(name) => t.accessCreatedCourse({ name, position: course.position, applied })} value={course.finalLabel} />;
};

const CourseName = ({ id, labels, references }: { id: string; labels: Labels; references: References }) => {
  const t = useTranslations().changeProposals;
  const created = createdCourse(references, id);
  if (created !== null) return <span data-testid="access-created-course"><CreatedCourseName course={created} applied={references?.applied === true} /></span>;
  const renamed = references === undefined ? null : renamedLiveCourse(id, references);
  if (renamed === null || isGone(labels, 'courses', id) || labels?.archivedCourses?.includes(id) === true) {
    return <AccessName kind="courses" id={id} labels={labels} />;
  }
  return (
    <span data-testid="access-renamed-course">
      <Isolated sentence={(name) => t.accessRenamedCourse({ name, position: renamed.position, applied: references?.applied === true })} value={renamed.name} />
    </span>
  );
};

const AccessName = ({ kind, id, labels }: { kind: NamedKind; id: string; labels: Labels }) => {
  const t = useTranslations().changeProposals;
  if (isChangeProposalReference(id)) return <>{t.unresolvedGroupReference}</>;
  if (isGone(labels, kind, id)) {
    return <span data-testid="access-gone"><Isolated sentence={(slot) => t.accessGone({ id: slot })} value={id} /></span>;
  }
  const title = labels?.[kind].find((candidate) => candidate.id === id)?.title ?? id;
  const archived = kind === 'courses' && labels?.archivedCourses?.includes(id) === true;
  if (titleShared(labels, kind, id, title)) {
    const named = archived ? t.accessArchivedWithId : t.accessNameWithId;
    return <Sentence text={(name, idSlot) => named({ name, id: idSlot })} parts={[<bdi key="name">{title}</bdi>, <bdi key="id">{id}</bdi>]} />;
  }
  const name = archived ? t.accessArchived : t.accessName;
  return <Isolated sentence={(slot) => name({ name: slot })} value={title} />;
};

const AccessNames = ({ kind, ids, labels }: { kind: NamedKind; ids: readonly string[]; labels: Labels }) => (
  <>
    {ids.map((id, index) => (
      <Fragment key={id}>
        {index === 0 ? null : ', '}
        <AccessName kind={kind} id={id} labels={labels} />
      </Fragment>
    ))}
  </>
);

const AccessItemText = ({ item, labels, references }: { item: AccessItem; labels: Labels; references: References }) => {
  const t = useTranslations().changeProposals;
  const course = <CourseName id={item.courseId} labels={labels} references={references} />;
  switch (item.level) {
    case 'course': {
      const excluded = item.excludedModuleIds ?? [];
      return excluded.length === 0
        ? <Sentence text={(slot) => t.accessWholeCourse({ course: slot })} parts={[course]} />
        : (
          <Sentence
            text={(courseSlot, modules) => t.accessCourseWithout({ course: courseSlot, modules, count: excluded.length })}
            parts={[course, <AccessNames key="modules" kind="modules" ids={excluded} labels={labels} />]}
          />
        );
    }
    case 'modules':
      return (
        <Sentence
          text={(courseSlot, modules) => t.accessModules({ course: courseSlot, modules, count: item.moduleIds.length })}
          parts={[course, <AccessNames key="modules" kind="modules" ids={item.moduleIds} labels={labels} />]}
        />
      );
    case 'lessons':
      return (
        <Sentence
          text={(courseSlot, lessons) => t.accessLessons({ course: courseSlot, lessons, count: item.lessonIds.length })}
          parts={[course, <AccessNames key="lessons" kind="lessons" ids={item.lessonIds} labels={labels} />]}
        />
      );
  }
};

export const AccessList = ({ items, labels, references }: { items: readonly AccessItem[]; labels: Labels; references: References }) => {
  const t = useTranslations().changeProposals;
  return items.length === 0
    ? <FieldDiffEmpty>{t.accessNothing}</FieldDiffEmpty>
    : (
      <FieldDiffList
        items={items.map((item, index) => ({
          key: String(index),
          content: <WrapAnywhereText component="span" variant="body2"><AccessItemText item={item} labels={labels} references={references} /></WrapAnywhereText>,
        }))}
      />
    );
};

export const AccessRefusedNotice = () => {
  const t = useTranslations().changeProposals;
  return <Alert severity="warning" data-testid="proposal-access-refused">{t.accessListRefused}</Alert>;
};

export const AccessChangeRow = ({
  change,
  labels,
  references,
  label,
  labelComponent,
  pending,
}: {
  change: ChangeProposalAccessChange;
  labels: Labels;
  references?: References;
  label: string;
  labelComponent: 'h3' | 'h4';
  pending: boolean;
}) => {
  const t = useTranslations().changeProposals;
  return (
    <Stack useFlexGap spacing="0.5rem">
      <FieldDiffRow
        label={label}
        labelComponent={labelComponent}
        changed
        data-testid="proposal-access-changes"
        columns={[
          { label: t.columnNow, value: <AccessList items={change.before} labels={labels} references={references} /> },
          { label: t.columnAfter, value: <AccessList items={change.after} labels={labels} references={references} /> },
        ]}
      />
      {pending && accessFacts(change, labels, references).refused ? <AccessRefusedNotice /> : null}
    </Stack>
  );
};

export const AccessApprovalText = ({
  target,
  change,
  labels,
  references,
  newProduct,
  group,
  refused,
  conditional = false,
}: {
  target: string;
  change: ChangeProposalAccessChange;
  labels: Labels;
  references?: References;
  newProduct: boolean;
  group: boolean;
  refused: boolean;
  conditional?: boolean;
}) => {
  const t = useTranslations().changeProposals;
  const items = change.after;
  const unchanged = !newProduct && sameAccessItems(change.before, change.after);
  const nothing = conditional ? t.approveProposedAccessNothing : newProduct
    ? t.approveProductSetAccessNothingNewProduct
    : unchanged ? t.approveProductSetAccessUnchangedNothing : t.approveProductSetAccessNothing;
  const grants = conditional ? t.approveProposedAccess : newProduct
    ? t.approveProductSetAccessNewProduct
    : unchanged ? t.approveProductSetAccessUnchanged : t.approveProductSetAccess;
  const list = items.length === 0 ? <Isolated sentence={(slot) => nothing({ target: slot })} value={target} /> : (
    <Sentence
      text={(name, access) => grants({ target: name, access })}
      parts={[
        <bdi key="target">{target}</bdi>,
        <Fragment key="access">
          {items.map((item, index) => (
            <Fragment key={index}>
              {index === 0 ? null : '; '}
              <AccessItemText item={item} labels={labels} references={references} />
            </Fragment>
          ))}
        </Fragment>,
      ]}
    />
  );
  if (conditional) {
    if (newProduct || refused) return list;
    const effect = unchanged ? t.approveGroupAccessUnchanged
      : items.length === 0 ? t.approveGroupAccessRemoval : t.approveGroupAccessReplacement;
    return <>{list}{' '}{effect}</>;
  }
  if (!refused) return list;
  const warning = group ? t.approveGroupProductSetAccessRefused : t.approveProductSetAccessRefused;
  return <><Isolated sentence={(slot) => warning({ target: slot })} value={target} />{' '}{list}</>;
};
