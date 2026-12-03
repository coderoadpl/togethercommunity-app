import { useId, useState, type ReactNode } from 'react';
import { Box, Button, Paper, Stack, Typography } from '@mui/material';

import {
  changeProposalAccessChange,
  changeProposalChangesCourseStructure,
  changeProposalGroupCourseNameDrift,
  changeProposalGroupStepAccess,
  changeProposalSetsCourseDescription,
  changeProposalSetsLessonFlag,
  changeProposalCreatedProductAccess,
  couponArchiveReview,
  courseGroupFollowUp,
  knownChangeProposalTargetKind,
  stockAdjustmentEventType,
  visibleUntrustedText,
  type ChangeProposalOwnerView,
  type ChangeProposalTargetKind,
  type CourseGroupFollowUp,
} from '#core/domain/index.js';

import { useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatDateTime, formatFileSize, formatPrice } from '../../../lib/format.js';
import { FinePrint, PreLineText, PreWrapText, WrapAnywhereText } from '../../../theme.js';
import { FieldDiffEmpty, FieldDiffImage, FieldDiffList, FieldDiffRow, FieldDiffText } from '../FieldDiff.js';
import {
  priceOf,
  proposalCreatesRecord,
  proposalFileChanges,
  proposalRemovesRecord,
  proposalRows,
  proposalTarget,
  shortProposedImagePath,
  stockAdjustmentReason,
  targetName,
  type DisplayRow,
  type DisplayValue,
  type GroupItemReference,
  type GroupReferences,
  type TargetFacts,
} from './proposal-display.js';
import { enumValueLabel, fieldLabel, Isolated, itemOperationTitle, operationTitle, priceTerms, targetPriceTerms } from './proposal-text.js';
import { accessFacts, AccessChangeRow, AccessList, AccessRefusedNotice } from './ProposedAccess.js';
import {
  CourseApprovalText,
  courseCreateNote,
  CourseName,
  CourseReachApprovalBlock,
  CourseReachApprovalLead,
  courseDescriptionReviewOf,
  CourseReachRows,
  courseReachSentencesOf,
  CourseRenameRows,
  courseRenameSentencesOf,
  COURSE_STRUCTURE_REVIEWED_FIELDS,
  courseStructureSentencesOf,
  COURSE_REACH_APPROVAL_LIST,
  courseSummaryOf,
  isCourseRename,
  lessonFlagsSentencesOf,
  ProposedCourseDescription,
  type CourseStructureGroup,
} from './ProposedCourse.js';
import { CouponRows, couponSentencesOf } from './ProposedCoupon.js';
import { lessonContentReviewOf, ProposedLessonContent } from './ProposedLessonContent.js';
import { FileChangeRows } from './ProposedFiles.js';
import { ContentAddress, ProposedImage } from './ProposedImage.js';
import { isSenderEffectField, senderReviewOf, SenderReviewRows } from './ProposedSender.js';

const COLLAPSED_LENGTH = 280;

const contentAddressCaption = (path: string): ReactNode => {
  const short = shortProposedImagePath(path);
  return short === null ? undefined : <ContentAddress path={path} short={short} />;
};

const STORED_NAME_KINDS: ReadonlySet<string> = new Set(['course', 'lesson', 'module']);

const ReferenceText = ({ reference }: { reference: GroupItemReference }) => {
  const t = useTranslations().changeProposals;
  const thing = t.referenceKind[reference.thing];
  const label = reference.label !== null && STORED_NAME_KINDS.has(reference.thing) ? visibleUntrustedText(reference.label) : reference.label;
  return label === null
    ? <>{t.reference({ thing, position: reference.position })}</>
    : <Isolated sentence={(slot) => t.referenceWithLabel({ thing, position: reference.position, label: slot })} value={label} />;
};

export const titleNamesTarget = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'target'>): boolean =>
  (proposal.operation === 'settings.update' || proposal.operation === 'shipx.set-sender') && proposal.target.kind === 'settings';

type TargetLineFacts = TargetFacts & Pick<ChangeProposalOwnerView, 'operation'> & Partial<Pick<ChangeProposalOwnerView, 'targetPrice' | 'groupId' | 'targetCourse'>>;

const couponNamedByCode = (proposal: TargetLineFacts): boolean =>
  proposal.operation === 'coupon.archive' && proposal.effect !== undefined
  && couponArchiveReview({ operation: proposal.operation, effect: proposal.effect }) !== null;

const namesLessonById = (proposal: Pick<ChangeProposalOwnerView, 'operation'>): boolean =>
  proposal.operation === 'lesson.update-content' || changeProposalSetsLessonFlag(proposal);

const namesTargetById = (proposal: TargetLineFacts): boolean =>
  isCourseRename(proposal) || namesLessonById(proposal) || couponNamedByCode(proposal) || changeProposalSetsCourseDescription(proposal);

const TargetId = ({ proposal }: { proposal: TargetLineFacts }) => {
  const t = useTranslations().changeProposals;
  const { id } = proposal.target;
  if (!namesTargetById(proposal) || id === null) return null;
  return (
    <FinePrint component="span" data-testid="proposal-target-id">
      <Isolated sentence={(slot) => t.targetId({ id: slot })} value={visibleUntrustedText(id)} />
    </FinePrint>
  );
};

const TargetText = ({ proposal, references }: { proposal: TargetLineFacts; references: GroupReferences | undefined }) => {
  const t = useTranslations().changeProposals;
  const { language } = useLanguage();
  const knownKind = knownChangeProposalTargetKind(proposal.target.kind);
  if (knownKind === null) return <Isolated sentence={(kind) => t.unknownTargetKind({ kind })} value={proposal.target.kind} />;
  const kind = t.targetKind[knownKind];
  if (knownKind === 'settings') return <>{kind}</>;
  const shown = (label: string): string => STORED_NAME_KINDS.has(knownKind) ? visibleUntrustedText(label) : label;
  const target = proposalTarget(proposal, references);
  const rename = proposal.groupId == null || proposal.effect === undefined ? null : courseSummaryOf({ ...proposal, effect: proposal.effect }, null);
  switch (target.kind) {
    case 'reference':
      return <>{`${kind}: `}<ReferenceText reference={rename?.operation === 'course.update' ? { ...target.reference, label: null } : target.reference} /></>;
    case 'unresolved-reference':
      return <>{`${kind}: ${t.unresolvedGroupReference}`}</>;
    case 'label': {
      if (rename?.operation === 'course.update') return <>{`${kind}: `}<bdi>{rename.nameBefore}</bdi></>;
      const price = proposal.targetPrice ?? null;
      if (price === null) {
        const label = knownKind === 'coupon'
          ? <PreWrapText component="bdi" variant="inherit" data-testid="proposal-target-code">{target.label}</PreWrapText>
          : <bdi>{shown(target.label)}</bdi>;
        return <>{`${kind}: `}{label}<TargetId proposal={proposal} /></>;
      }
      const terms = targetPriceTerms(t, price, language);
      return <Isolated sentence={(product) => t.targetWithPrice({ product, price: terms })} value={target.label} />;
    }
    case 'pending':
      return target.label === null ? <>{`${kind}: ${t.targetPending}`}</> : <>{`${kind}: `}<bdi>{shown(target.label)}</bdi></>;
    case 'created':
      return target.label === null
        ? <>{t.targetCreatedUnnamed({ kind })}</>
        : <Isolated sentence={(name) => t.targetCreated({ kind, name })} value={shown(target.label)} />;
    case 'gone':
      return <>{`${kind}: ${t.targetGone}`}<TargetId proposal={proposal} /></>;
  }
};

export const TargetLine = ({
  proposal,
  references,
  inline = false,
}: {
  proposal: TargetLineFacts;
  references?: GroupReferences | undefined;
  inline?: boolean;
}) => titleNamesTarget(proposal) ? null : (
  <WrapAnywhereText variant="body2" color="text.secondary" component={inline ? 'span' : 'p'} data-testid="proposal-target">
    <TargetText proposal={proposal} references={references} />
  </WrapAnywhereText>
);

const amountText = (amountCents: number, currency: string | null, language: string): string =>
  currency === null ? (amountCents / 100).toFixed(2) : formatPrice(amountCents, currency, language);

const ValueText = ({ value }: { value: DisplayValue }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const proposals = t.changeProposals;
  switch (value.kind) {
    case 'empty':
      return <>{proposals.emptyValue}</>;
    case 'text':
      return <bdi>{value.text}</bdi>;
    case 'boolean':
      return <>{value.value ? proposals.yes : proposals.no}</>;
    case 'number':
      return <>{String(value.value)}</>;
    case 'money':
      return <>{amountText(value.amountCents, value.currency, language)}</>;
    case 'enum':
      return <>{enumValueLabel(t, value.field, value.value)}</>;
    case 'price':
      return <>{priceTerms(proposals, value, language)}</>;
    case 'date':
      return <>{formatDateTime(value.iso, language)}</>;
    case 'image':
      return <bdi>{value.path}</bdi>;
    case 'unavailable-image':
      return <>{`${proposals.imageUnavailableInThisVersion} `}<bdi>{value.path}</bdi></>;
    case 'reference':
      return <ReferenceText reference={value} />;
    case 'file':
      return value.sizeBytes === null
        ? <bdi>{value.fileName}</bdi>
        : <><bdi>{value.fileName}</bdi>{` · ${formatFileSize(value.sizeBytes, language)}`}</>;
    case 'list':
      return <>{value.items.map((item, index) => <span key={index}>{index === 0 ? null : ', '}<ValueText value={item} /></span>)}</>;
    case 'record':
      return <RecordText entries={value.entries} />;
  }
};

const RecordText = ({ entries }: { entries: Extract<DisplayValue, { kind: 'record' }>['entries'] }) => {
  const t = useTranslations().changeProposals;
  return (
    <>
      {entries.map((entry, index) => (
        <span key={entry.field}>
          {index === 0 ? null : '; '}
          {`${fieldLabel(t, entry.field)}: `}
          <ValueText value={entry.value} />
        </span>
      ))}
    </>
  );
};

const LongText = ({ text, initiallyExpanded }: { text: string; initiallyExpanded: boolean }) => {
  const t = useTranslations().changeProposals;
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const id = useId();
  const collapsible = text.length > COLLAPSED_LENGTH;
  return (
    <Stack useFlexGap spacing="0.25rem" sx={{ alignItems: 'flex-start' }}>
      <PreLineText id={id} variant="body2">
        <bdi>{collapsible && !expanded ? `${text.slice(0, COLLAPSED_LENGTH)}…` : text}</bdi>
      </PreLineText>
      {collapsible ? (
        <Button size="small" variant="text" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
          {expanded ? t.showLess : t.showMore}
        </Button>
      ) : null}
    </Stack>
  );
};

type RecordEntries = Extract<DisplayValue, { kind: 'record' }>['entries'];

const RecordWithImages = ({ entries }: { entries: RecordEntries }) => {
  const t = useTranslations().changeProposals;
  return (
    <Stack useFlexGap spacing="0.25rem">
      {entries.map((entry) => (
        <Box key={entry.field}>
          {`${fieldLabel(t, entry.field)}: `}
          {entry.value.kind === 'image' ? <ProposalValue value={entry.value} /> : <ValueText value={entry.value} />}
        </Box>
      ))}
    </Stack>
  );
};

const ListItemValue = ({ value }: { value: DisplayValue }) =>
  value.kind === 'record' && value.entries.some((entry) => entry.value.kind === 'image')
    ? <RecordWithImages entries={value.entries} />
    : <ValueText value={value} />;

const ProposalValue = ({ value, initiallyExpanded = false }: { value: DisplayValue; initiallyExpanded?: boolean }) => {
  const t = useTranslations().changeProposals;
  switch (value.kind) {
    case 'empty':
      return <FieldDiffEmpty>{t.emptyValue}</FieldDiffEmpty>;
    case 'text':
      return value.long
        ? <LongText text={value.text} initiallyExpanded={initiallyExpanded} />
        : <FieldDiffText breakAnywhere={value.breakAnywhere}><bdi>{value.text}</bdi></FieldDiffText>;
    case 'image':
      return value.awaitingApproval === null
        ? <FieldDiffImage key={value.path} url={value.path} failedNote={t.imageNotShown} caption={contentAddressCaption(value.path)} />
        : <ProposedImage image={value.awaitingApproval} path={value.path} />;
    case 'unavailable-image':
      return (
        <Stack useFlexGap spacing="0.25rem" data-testid="proposal-image-unavailable">
          <FinePrint component="p">{t.imageUnavailableInThisVersion}</FinePrint>
          <FieldDiffText breakAnywhere><bdi>{value.path}</bdi></FieldDiffText>
        </Stack>
      );
    case 'list':
      return <FieldDiffList items={value.items.map((item, index) => ({ key: String(index), content: <ListItemValue value={item} /> }))} />;
    case 'record':
      return (
        <FieldDiffList
          items={value.entries.map((entry) => ({
            key: entry.field,
            content: <>{`${fieldLabel(t, entry.field)}: `}<ValueText value={entry.value} /></>,
          }))}
        />
      );
    case 'boolean':
    case 'number':
    case 'money':
    case 'enum':
    case 'price':
    case 'date':
    case 'reference':
    case 'file':
      return <FieldDiffText breakAnywhere><ValueText value={value} /></FieldDiffText>;
  }
};

const sameCollapsedStart = (row: Extract<DisplayRow, { kind: 'change' }>): boolean =>
  row.before?.kind === 'text' && row.after?.kind === 'text' && (row.before.long || row.after.long)
  && row.before.text.slice(0, COLLAPSED_LENGTH) === row.after.text.slice(0, COLLAPSED_LENGTH);

export type StockNow = { tracked: false } | { tracked: true; onHand: number };

type HeadingLevel = 'h3' | 'h4';

const StockDeltaRow = ({
  row,
  proposal,
  stockNow,
  labelComponent,
}: {
  row: Extract<DisplayRow, { kind: 'delta' }>;
  proposal: Pick<ChangeProposalOwnerView, 'input'>;
  stockNow: StockNow | undefined;
  labelComponent: HeadingLevel;
}) => {
  const t = useTranslations().changeProposals;
  const reason = stockAdjustmentReason(proposal);
  const returned = reason !== null && stockAdjustmentEventType(row.delta, reason) === 'returned';
  return (
    <FieldDiffRow
      label={t.stockDeltaLabel}
      labelComponent={labelComponent}
      changed
      data-testid="proposal-stock-delta"
      columns={[{
        label: t.columnAfter,
        value: (
          <Stack useFlexGap spacing="0.25rem">
            <Typography variant="body1" component="p">{t.stockDelta({ delta: row.delta })}</Typography>
            {reason === null ? null : (
              <FieldDiffText breakAnywhere>
                {returned ? t.stockReason({ reason: t.stockReasonReturned }) : <Isolated sentence={(slot) => t.stockReason({ reason: slot })} value={reason} />}
              </FieldDiffText>
            )}
            {stockNow === undefined ? null : (
              <FinePrint component="p">
                {stockNow.tracked ? t.stockOnHandNow({ count: stockNow.onHand }) : t.stockNotTrackedNow}
              </FinePrint>
            )}
            <FinePrint component="p">{t.stockDeltaRule}</FinePrint>
          </Stack>
        ),
      }]}
    />
  );
};

interface NewRecordEntry {
  field: string;
  label: ReactNode;
  value: ReactNode;
}

const RecordList = ({ entries, testIdOf, mt = 0 }: { entries: readonly NewRecordEntry[]; testIdOf: (field: string) => string; mt?: string | number }) => (
  <Box
    component="dl"
    sx={{
      display: 'grid',
      gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(8rem, 13rem) minmax(0, 1fr)' },
      columnGap: '1rem',
      rowGap: { xs: '0.15rem', sm: '0.6rem' },
      m: 0,
      mt,
    }}
  >
    {entries.map((entry) => (
      <Box key={entry.field} sx={{ display: 'contents' }} data-testid={testIdOf(entry.field)}>
        <Typography component="dt" variant="body2" color="text.secondary" sx={{ pt: { xs: '0.5rem', sm: 0 }, overflowWrap: 'anywhere' }}>
          {entry.label}
        </Typography>
        <Box component="dd" sx={{ m: 0, minWidth: 0 }}>
          {entry.value}
        </Box>
      </Box>
    ))}
  </Box>
);

const NewRecord = ({ entries, note, state = 'pending' }: { entries: readonly NewRecordEntry[]; note?: string | null; state?: 'pending' | 'proposed' | 'created' }) => {
  const t = useTranslations().changeProposals;
  return (
    <Paper variant="outlined" sx={{ p: '1rem' }} data-testid="proposal-new-record">
      <FinePrint component="p">{state === 'proposed' ? t.proposedRecordCaption : state === 'created' ? t.createdCourseCaption : t.newRecordCaption}</FinePrint>
      <RecordList entries={entries} testIdOf={(field) => `proposal-field-${field}`} mt="0.75rem" />
      {note === undefined || note === null ? null : <Typography variant="body2" sx={{ mt: '0.75rem' }} data-testid="proposal-new-record-note">{note}</Typography>}
    </Paper>
  );
};

const createdEntries = (t: ReturnType<typeof useTranslations>['changeProposals'], rows: readonly DisplayRow[], targetKind: ChangeProposalTargetKind | undefined): NewRecordEntry[] =>
  rows.flatMap((row): NewRecordEntry[] => row.kind === 'change' && row.after !== null
    ? [{ field: row.field, label: fieldLabel(t, row.field, targetKind), value: <ProposalValue value={row.after} /> }]
    : []);

// The bundler's transform fails on a regular expression literal holding these escapes.
const HIDDEN_CHARACTERS = new RegExp(
  String.raw`[\u007f-\u009f\u00ad\u034f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]`,
  'gu',
);

const escapeOf = (character: string): string => {
  const code = character.codePointAt(0) ?? 0;
  return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`;
};

const literalText = (value: unknown): string => JSON.stringify(value).replaceAll(HIDDEN_CHARACTERS, escapeOf);

const PLAIN_KEY = /^\w+$/u;

const literalKey = (key: string): string => (PLAIN_KEY.test(key) ? key : literalText(key));

type UnreadableKind = 'structure' | 'rename' | 'coupon' | 'coupon-archive' | 'lesson-content' | 'lesson-flags' | 'course-description';

export const StoredFields = ({ effect, kind }: { effect: ChangeProposalOwnerView['effect']; kind: UnreadableKind }) => {
  const t = useTranslations().changeProposals;
  const stored = Object.entries(effect);
  const note = {
    structure: { some: t.courseStructureUnreadable, none: t.courseStructureUnreadableEmpty },
    rename: { some: t.courseRenameUnreadable, none: t.courseRenameUnreadableEmpty },
    coupon: { some: t.couponUnreadable, none: t.couponUnreadableEmpty },
    'coupon-archive': { some: t.couponArchiveUnreadable, none: t.couponArchiveUnreadableEmpty },
    'lesson-content': { some: t.courseContentUnreadable, none: t.courseContentUnreadableEmpty },
    'lesson-flags': { some: t.lessonFlagsUnreadable, none: t.lessonFlagsUnreadableEmpty },
    'course-description': { some: t.courseDescriptionUnreadable, none: t.courseDescriptionUnreadableEmpty },
  }[kind];
  if (stored.length === 0) {
    return <FinePrint component="p" data-testid="proposal-structure-unreadable">{note.none}</FinePrint>;
  }
  const entries = stored.map(([field, change]): NewRecordEntry => {
    const lines = 'delta' in change
      ? [{ sentence: t.courseStructureStoredDelta, value: change.delta }]
      : [{ sentence: t.courseStructureStoredBefore, value: change.before }, { sentence: t.courseStructureStoredAfter, value: change.after }];
    return {
      field,
      label: <PreWrapText component="bdi" variant="inherit">{literalKey(field)}</PreWrapText>,
      value: lines.map(({ sentence, value }, index) => (
        <PreWrapText key={index} variant="body2" component="p">
          <Isolated sentence={(slot) => sentence({ value: slot })} value={literalText(value)} />
        </PreWrapText>
      )),
    };
  });
  return (
    <>
      <FinePrint component="p" data-testid="proposal-structure-unreadable">{note.some}</FinePrint>
      <RecordList entries={entries} testIdOf={() => 'proposal-stored-field'} />
    </>
  );
};

const structureTableRows = (rows: readonly DisplayRow[]): DisplayRow[] => rows.filter((row) => !COURSE_STRUCTURE_REVIEWED_FIELDS.includes(row.field));

export const ProposalFieldRows = ({
  proposal,
  targetKind,
  references,
  stockNow,
  labelComponent = 'h3',
  pendingProposalId = null,
  followUp = null,
  group,
  liveNameChangedTo = proposal.groupId == null ? undefined : null,
}: {
  proposal: Pick<ChangeProposalOwnerView, 'effect' | 'input'> & Partial<Pick<ChangeProposalOwnerView, 'id' | 'operation' | 'target' | 'proposedFiles' | 'accessLabels' | 'targetCourse' | 'scopeProducts' | 'groupId' | 'status' | 'targetLabel'>>;
  targetKind?: ChangeProposalTargetKind;
  references?: GroupReferences;
  stockNow?: StockNow | undefined;
  labelComponent?: HeadingLevel;
  pendingProposalId?: string | null;
  followUp?: CourseGroupFollowUp;
  group?: (Omit<CourseStructureGroup, 'items'> & {
    items: readonly (CourseStructureGroup['items'][number] & Partial<Pick<ChangeProposalOwnerView, 'target'>>)[];
  }) | undefined;
  liveNameChangedTo?: string | null | undefined;
}) => {
  const t = useTranslations().changeProposals;
  const { language } = useLanguage();
  const files = proposalFileChanges(proposal);
  const access = proposal.operation === undefined ? null : changeProposalAccessChange({ operation: proposal.operation, effect: proposal.effect });
  const earlier = group?.items.slice(0, group.index).flatMap(({ operation, target }) => target === undefined ? [] : [{ operation, target }]) ?? [];
  const { labels: accessLabels, archivedCourses } = changeProposalGroupStepAccess(proposal.accessLabels, pendingProposalId === null ? [] : earlier);
  const sender = senderReviewOf(proposal);
  const course = courseSummaryOf(proposal, liveNameChangedTo);
  const renameState = pendingProposalId === null
    ? proposal.status === 'applied' ? 'applied' : 'not-applied'
    : proposal.groupId == null && group === undefined ? 'pending-single' : 'pending-group';
  const structure = courseStructureSentencesOf(proposal, group);
  const renamed = courseRenameSentencesOf(proposal);
  const unreadable = structure === null && proposal.operation !== undefined && changeProposalChangesCourseStructure({ operation: proposal.operation });
  const reach = courseReachSentencesOf(proposal);
  const creates = structure === null && (proposalCreatesRecord(proposal) || course?.operation === 'course.create');
  const grants = !creates || proposal.operation === undefined ? null : changeProposalCreatedProductAccess({ operation: proposal.operation, effect: proposal.effect });
  const rows = proposalRows(proposal, references, pendingProposalId)
    .filter((row) => (files?.complete !== true || row.field !== 'files') && ((access === null && grants === null) || row.field !== 'accessItems')
      && (sender === null || !isSenderEffectField(row.field)) && (course === null || !course.reviewedFields.includes(row.field))
      && (structure === null || !COURSE_STRUCTURE_REVIEWED_FIELDS.includes(row.field)));
  const removal = proposalRemovesRecord(proposal);
  if (structure !== null) {
    const entries = createdEntries(t, rows, targetKind);
    return (
      <Stack useFlexGap spacing="0.5rem" data-testid="proposal-field-rows">
        {entries.length === 0 ? null : <NewRecord entries={entries} />}
        <CourseReachRows sentences={structure} labelComponent={labelComponent} pending={pendingProposalId !== null} />
      </Stack>
    );
  }
  if (renamed !== null) {
    return (
      <Stack useFlexGap spacing="0.5rem" data-testid="proposal-field-rows">
        <CourseReachRows sentences={renamed} labelComponent={labelComponent} pending={pendingProposalId !== null} />
      </Stack>
    );
  }
  if (unreadable || isCourseRename(proposal)) {
    return <Stack useFlexGap spacing="0.5rem" data-testid="proposal-field-rows"><StoredFields effect={proposal.effect} kind={unreadable ? 'structure' : 'rename'} /></Stack>;
  }
  if (proposal.operation === 'lesson.update-content') {
    const content = lessonContentReviewOf(proposal);
    return (
      <Stack useFlexGap spacing="0.5rem" data-testid="proposal-field-rows">
        {content === null
          ? <StoredFields effect={proposal.effect} kind="lesson-content" />
          : <ProposedLessonContent review={content} labelComponent={labelComponent} pending={pendingProposalId !== null} />}
      </Stack>
    );
  }
  if (proposal.operation !== undefined && changeProposalSetsLessonFlag({ operation: proposal.operation })) {
    const flags = lessonFlagsSentencesOf(proposal);
    return (
      <Stack useFlexGap spacing="0.5rem" data-testid="proposal-field-rows">
        {flags === null
          ? <StoredFields effect={proposal.effect} kind="lesson-flags" />
          : <CourseReachRows sentences={flags} labelComponent={labelComponent} pending={pendingProposalId !== null} />}
      </Stack>
    );
  }
  if (proposal.operation !== undefined && changeProposalSetsCourseDescription({ operation: proposal.operation, input: proposal.input })) {
    const description = courseDescriptionReviewOf(proposal);
    return (
      <Stack useFlexGap spacing="0.5rem" data-testid="proposal-field-rows">
        {description === null
          ? <StoredFields effect={proposal.effect} kind="course-description" />
          : <ProposedCourseDescription review={description} labelComponent={labelComponent} pending={pendingProposalId !== null} />}
      </Stack>
    );
  }
  if (proposal.operation === 'coupon.create' || proposal.operation === 'coupon.archive') {
    const coupon = couponSentencesOf(proposal);
    return (
      <Stack useFlexGap spacing="0.5rem" data-testid="proposal-field-rows">
        {coupon === null
          ? <StoredFields effect={proposal.effect} kind={proposal.operation === 'coupon.create' ? 'coupon' : 'coupon-archive'} />
          : <CouponRows sentences={coupon} labelComponent={labelComponent} pending={pendingProposalId !== null} />}
      </Stack>
    );
  }
  const newPrice = proposal.operation === 'price.create' ? priceOf(proposal.input) : null;
  if (newPrice !== null) {
    return <NewRecord entries={[{ field: 'price', label: t.fields.priceCents, value: <FieldDiffText breakAnywhere>{priceTerms(t, newPrice, language)}</FieldDiffText> }]} />;
  }
  if (rows.length === 0 && files === null && access === null && sender === null && course === null && reach === null) {
    return <FinePrint component="p">{t.noFieldChanges}</FinePrint>;
  }
  if (creates) {
    const entries = [
      ...createdEntries(t, rows, targetKind),
      ...(grants === null ? [] : [{
        field: 'accessItems',
        label: fieldLabel(t, 'accessItems', targetKind),
        value: <AccessList items={grants} labels={accessLabels} references={references} />,
      }]),
    ];
    if (course?.operation !== 'course.create') {
      const refused = pendingProposalId !== null && grants !== null && accessFacts({ before: [], after: grants }, accessLabels, archivedCourses).refused;
      return <><NewRecord entries={entries} state={refused ? 'proposed' : 'pending'} />{refused ? <AccessRefusedNotice /> : null}</>;
    }
    return (
      <NewRecord
        entries={[{ field: 'name', label: t.fields.courseName, value: <CourseName name={course.name} /> }, ...entries]}
        state={pendingProposalId !== null ? 'pending' : proposal.status === 'applied' ? 'created' : 'proposed'}
        note={pendingProposalId === null ? null : courseCreateNote(t, course, followUp)}
      />
    );
  }
  return (
    <Stack useFlexGap spacing="0.5rem" data-testid="proposal-field-rows">
      {sender === null ? null : <SenderReviewRows review={sender} labelComponent={labelComponent} pending={pendingProposalId !== null} />}
      {course?.operation === 'course.update' ? <CourseRenameRows rename={course} labelComponent={labelComponent} state={renameState} followUp={followUp} /> : null}
      {access === null ? null : (
        <AccessChangeRow
          change={access}
          labels={accessLabels}
          archivedCourses={archivedCourses}
          references={references}
          label={fieldLabel(t, 'accessItems', targetKind)}
          labelComponent={labelComponent}
          pending={pendingProposalId !== null}
        />
      )}
      {files === null ? null : (
        <FileChangeRows
          files={files}
          proposedFiles={proposal.proposedFiles ?? []}
          pendingProposalId={pendingProposalId}
          label={fieldLabel(t, 'files', targetKind)}
          labelComponent={labelComponent}
        />
      )}
      {rows.map((row) => {
        if (row.kind === 'delta') {
          return <StockDeltaRow key={row.field} row={row} proposal={proposal} stockNow={stockNow} labelComponent={labelComponent} />;
        }
        const expanded = sameCollapsedStart(row);
        const columns = [
          ...(row.before === null ? [] : [{
            label: removal ? t.columnRemoved : t.columnNow,
            value: <ProposalValue value={row.before} initiallyExpanded={expanded} />,
          }]),
          ...(row.after === null ? [] : [{ label: t.columnAfter, value: <ProposalValue value={row.after} initiallyExpanded={expanded} /> }]),
        ];
        return (
          <FieldDiffRow
            key={row.field}
            label={fieldLabel(t, row.field, targetKind)}
            labelComponent={labelComponent}
            changed={row.before !== null && row.after !== null}
            data-testid={`proposal-field-${row.field}`}
            columns={columns}
          />
        );
      })}
      {reach === null ? null : <CourseReachRows sentences={reach} labelComponent={labelComponent} pending={pendingProposalId !== null} />}
    </Stack>
  );
};

type GroupCourseItem = Pick<ChangeProposalOwnerView, 'id' | 'operation' | 'input' | 'effect'> & TargetFacts
  & Partial<Pick<ChangeProposalOwnerView, 'groupPosition' | 'accessLabels' | 'targetCourse'>>;

const GroupStructureStep = ({ item, index, items, references }: {
  item: GroupCourseItem;
  index: number;
  items: readonly GroupCourseItem[];
  references: GroupReferences | undefined;
}) => {
  const t = useTranslations().changeProposals;
  const testId = `proposal-approve-course-${item.id}`;
  const lead = t.groupStep({ position: item.groupPosition ?? index + 1, operation: operationTitle(t, item.operation) });
  const steps = items.map((entry) => ({ ...entry, groupPosition: entry.groupPosition ?? null }));
  const sentences = courseStructureSentencesOf(item, { items: steps, index });
  const targetKind = knownChangeProposalTargetKind(item.target.kind) ?? undefined;
  if (sentences === null) {
    return (
      <Stack useFlexGap spacing="0.35rem" data-testid={testId}>
        <WrapAnywhereText variant="body2">{lead}</WrapAnywhereText>
        <ProposalFieldRows proposal={item} {...(targetKind === undefined ? {} : { targetKind })} {...(references === undefined ? {} : { references })} labelComponent="h4" group={{ items: steps, index }} />
      </Stack>
    );
  }
  const entries = createdEntries(t, structureTableRows(proposalRows(item, references)), targetKind);
  return (
    <Stack useFlexGap spacing="0.5rem">
      <CourseReachApprovalBlock sentences={sentences} lead={lead} testId={testId} />
      {entries.length === 0 ? null : <NewRecord entries={entries} />}
    </Stack>
  );
};

const GroupRenameStep = ({ item, index, references }: { item: GroupCourseItem; index: number; references: GroupReferences | undefined }) => {
  const t = useTranslations().changeProposals;
  const testId = `proposal-approve-course-${item.id}`;
  const lead = t.groupStep({ position: item.groupPosition ?? index + 1, operation: itemOperationTitle(t, item) });
  const sentences = changeProposalSetsLessonFlag(item) ? lessonFlagsSentencesOf(item) : courseRenameSentencesOf(item);
  const target = <TargetLine proposal={item} references={references} />;
  const content = item.operation === 'lesson.update-content' ? lessonContentReviewOf(item) : null;
  const description = courseDescriptionReviewOf(item);
  if (description !== null) {
    return (
      <Stack useFlexGap spacing="0.35rem" data-testid={testId}>
        <WrapAnywhereText variant="body2">{lead}</WrapAnywhereText>
        {target}
        <ProposedCourseDescription review={description} pending testIdPrefix={COURSE_REACH_APPROVAL_LIST} />
      </Stack>
    );
  }
  if (content !== null) {
    return (
      <Stack useFlexGap spacing="0.35rem" data-testid={testId}>
        <WrapAnywhereText variant="body2">{lead}</WrapAnywhereText>
        {target}
        <ProposedLessonContent review={content} pending />
      </Stack>
    );
  }
  if (sentences !== null) return <CourseReachApprovalBlock sentences={sentences} lead={lead} target={target} testId={testId} />;
  return (
    <Stack useFlexGap spacing="0.35rem" data-testid={testId}>
      <WrapAnywhereText variant="body2">{lead}</WrapAnywhereText>
      {target}
      <ProposalFieldRows proposal={item} {...(references === undefined ? {} : { references })} labelComponent="h4" />
    </Stack>
  );
};

export const GroupCourseSentences = ({ items, references, drift = changeProposalGroupCourseNameDrift(items), conditional = false }: {
  items: readonly GroupCourseItem[];
  references?: GroupReferences;
  drift?: ReadonlyMap<string, string>;
  conditional?: boolean;
}) => {
  const t = useTranslations().changeProposals;
  const holdsStructure = items.some(changeProposalChangesCourseStructure);
  return (
    <>
      {items.flatMap((item, index) => {
        if (isCourseRename(item) || namesLessonById(item) || changeProposalSetsCourseDescription(item)) {
          return [<GroupRenameStep key={item.id} item={item} index={index} references={references} />];
        }
        if (changeProposalChangesCourseStructure(item)) {
          return [<GroupStructureStep key={item.id} item={item} index={index} items={items} references={references} />];
        }
        const testId = `proposal-approve-course-${item.id}`;
        const sentences = courseReachSentencesOf(item);
        if (sentences !== null) {
          const lead = <CourseReachApprovalLead course={targetName(proposalTarget(item, references))} />;
          return [<CourseReachApprovalBlock key={item.id} sentences={sentences} lead={lead} testId={testId} />];
        }
        const summary = courseSummaryOf(item, drift.get(item.target.id ?? '') ?? null);
        if (summary === null) return [];
        const text = <CourseApprovalText summary={summary} followUp={courseGroupFollowUp(items, index)} grouped conditional={conditional} />;
        if (!holdsStructure || item.operation !== 'course.create') {
          return [<WrapAnywhereText key={item.id} variant="body2" data-testid={testId}>{text}</WrapAnywhereText>];
        }
        return [
          <Stack key={item.id} useFlexGap spacing="0.35rem" data-testid={testId}>
            <WrapAnywhereText variant="body2">{t.groupStep({ position: item.groupPosition ?? index + 1, operation: operationTitle(t, item.operation) })}</WrapAnywhereText>
            <WrapAnywhereText variant="body2">{text}</WrapAnywhereText>
          </Stack>,
        ];
      })}
    </>
  );
};
