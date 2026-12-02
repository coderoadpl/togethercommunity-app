import { useId, useState, type ReactNode } from 'react';
import { Box, Button, Paper, Stack, Typography } from '@mui/material';

import {
  changeProposalAccessChange,
  changeProposalCreatedProductAccess,
  stockAdjustmentEventType,
  type ChangeProposalOwnerView,
  type ChangeProposalTargetKind,
} from '#core/domain/index.js';

import { useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatDateTime, formatFileSize, formatPrice } from '../../../lib/format.js';
import { FinePrint, PreLineText } from '../../../theme.js';
import { FieldDiffEmpty, FieldDiffImage, FieldDiffList, FieldDiffRow, FieldDiffText } from '../FieldDiff.js';
import {
  priceOf,
  proposalCreatesRecord,
  proposalFileChanges,
  proposalRemovesRecord,
  proposalRows,
  shortProposedImagePath,
  stockAdjustmentReason,
  type DisplayRow,
  type DisplayValue,
  type GroupItemReference,
  type GroupReferences,
} from './proposal-display.js';
import { enumValueLabel, fieldLabel, Isolated, priceTerms } from './proposal-text.js';
import { accessFacts, AccessChangeRow, AccessList, AccessRefusedNotice } from './ProposedAccess.js';
import { CourseName, CourseRenameRows, courseSummaryOf } from './ProposedCourse.js';
import { FileChangeRows } from './ProposedFiles.js';
import { ContentAddress, ProposedImage } from './ProposedImage.js';
import { isSenderEffectField, senderReviewOf, SenderReviewRows } from './ProposedSender.js';

const COLLAPSED_LENGTH = 280;

const contentAddressCaption = (path: string): ReactNode => {
  const short = shortProposedImagePath(path);
  return short === null ? undefined : <ContentAddress path={path} short={short} />;
};

export const ReferenceText = ({ reference }: { reference: GroupItemReference }) => {
  const t = useTranslations().changeProposals;
  const thing = t.referenceKind[reference.thing];
  return reference.label === null
    ? <>{t.reference({ thing, position: reference.position })}</>
    : <Isolated sentence={(label) => t.referenceWithLabel({ thing, position: reference.position, label })} value={reference.label} />;
};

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
  label: string;
  value: ReactNode;
}

const NewRecord = ({ entries, note, state = 'pending' }: {
  entries: readonly NewRecordEntry[];
  note?: string | null;
  state?: 'pending' | 'proposed' | 'created';
}) => {
  const t = useTranslations().changeProposals;
  return (
    <Paper variant="outlined" sx={{ p: '1rem' }} data-testid="proposal-new-record">
      <FinePrint component="p">{state === 'proposed' ? t.proposedRecordCaption : state === 'created' ? t.createdCourseCaption : t.newRecordCaption}</FinePrint>
      <Box
        component="dl"
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(8rem, 13rem) minmax(0, 1fr)' },
          columnGap: '1rem',
          rowGap: { xs: '0.15rem', sm: '0.6rem' },
          m: 0,
          mt: '0.75rem',
        }}
      >
        {entries.map((entry) => (
          <Box key={entry.field} sx={{ display: 'contents' }} data-testid={`proposal-field-${entry.field}`}>
            <Typography component="dt" variant="body2" color="text.secondary" sx={{ pt: { xs: '0.5rem', sm: 0 } }}>
              {entry.label}
            </Typography>
            <Box component="dd" sx={{ m: 0, minWidth: 0 }}>
              {entry.value}
            </Box>
          </Box>
        ))}
      </Box>
      {note === undefined || note === null ? null : <Typography variant="body2" sx={{ mt: '0.75rem' }} data-testid="proposal-new-record-note">{note}</Typography>}
    </Paper>
  );
};

export const ProposalFieldRows = ({
  proposal,
  targetKind,
  references,
  stockNow,
  labelComponent = 'h3',
  pendingProposalId = null,
  audience = true,
  liveNameChangedTo,
}: {
  proposal: Pick<ChangeProposalOwnerView, 'effect' | 'input'> & Partial<Pick<ChangeProposalOwnerView, 'operation' | 'proposedFiles' | 'accessLabels' | 'targetCourse' | 'targetLabel' | 'groupId' | 'status'>>;
  targetKind?: ChangeProposalTargetKind;
  references?: GroupReferences;
  stockNow?: StockNow | undefined;
  labelComponent?: HeadingLevel;
  pendingProposalId?: string | null;
  audience?: boolean;
  liveNameChangedTo?: string | null | undefined;
}) => {
  const t = useTranslations().changeProposals;
  const { language } = useLanguage();
  const files = proposalFileChanges(proposal);
  const access = proposal.operation === undefined ? null : changeProposalAccessChange({ operation: proposal.operation, effect: proposal.effect });
  const sender = senderReviewOf(proposal);
  const course = courseSummaryOf(proposal, liveNameChangedTo);
  const renameState = pendingProposalId === null
    ? proposal.status === 'applied' ? 'applied' : 'not-applied'
    : proposal.groupId == null ? 'pending-single' : 'pending-group';
  const creates = proposalCreatesRecord(proposal) || course?.operation === 'course.create';
  const grants = !creates || proposal.operation === undefined ? null : changeProposalCreatedProductAccess({ operation: proposal.operation, effect: proposal.effect });
  const rows = proposalRows(proposal, references, pendingProposalId)
    .filter((row) => (files?.complete !== true || row.field !== 'files') && ((access === null && grants === null) || row.field !== 'accessItems')
      && (sender === null || !isSenderEffectField(row.field)) && (course === null || !course.reviewedFields.includes(row.field)));
  const removal = proposalRemovesRecord(proposal);
  const newPrice = proposal.operation === 'price.create' ? priceOf(proposal.input) : null;
  if (newPrice !== null) {
    return <NewRecord entries={[{ field: 'price', label: t.fields.priceCents, value: <FieldDiffText breakAnywhere>{priceTerms(t, newPrice, language)}</FieldDiffText> }]} />;
  }
  if (rows.length === 0 && files === null && access === null && sender === null && course === null) return <FinePrint component="p">{t.noFieldChanges}</FinePrint>;
  if (creates) {
    const entries = [
      ...rows.flatMap((row): NewRecordEntry[] => row.kind === 'change' && row.after !== null
        ? [{ field: row.field, label: fieldLabel(t, row.field, targetKind), value: <ProposalValue value={row.after} /> }]
        : []),
      ...(grants === null ? [] : [{
        field: 'accessItems',
        label: fieldLabel(t, 'accessItems', targetKind),
        value: <AccessList items={grants} labels={proposal.accessLabels} references={references} />,
      }]),
    ];
    if (course?.operation !== 'course.create') {
      const refused = pendingProposalId !== null && grants !== null && accessFacts({ before: [], after: grants }, proposal.accessLabels, references).refused;
      return (
        <>
          <NewRecord entries={entries} state={refused ? 'proposed' : 'pending'} />
          {refused ? <AccessRefusedNotice /> : null}
        </>
      );
    }
    return (
      <NewRecord
        entries={[{ field: 'name', label: t.fields.courseName, value: <CourseName name={course.name} /> }, ...entries]}
        state={pendingProposalId !== null ? 'pending' : proposal.status === 'applied' ? 'created' : 'proposed'}
        note={course.privateAndEmpty && pendingProposalId !== null ? t.courseCreatePrivate : null}
      />
    );
  }
  return (
    <Stack useFlexGap spacing="0.5rem" data-testid="proposal-field-rows">
      {sender === null ? null : <SenderReviewRows review={sender} labelComponent={labelComponent} pending={pendingProposalId !== null} />}
      {course?.operation === 'course.update' ? <CourseRenameRows rename={course} labelComponent={labelComponent} state={renameState} audience={audience} /> : null}
      {access === null ? null : (
        <AccessChangeRow
          change={access}
          labels={proposal.accessLabels}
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
    </Stack>
  );
};
