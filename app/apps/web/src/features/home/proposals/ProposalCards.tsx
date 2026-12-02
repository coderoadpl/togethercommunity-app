import { useId, useState, type ReactNode } from 'react';
import { Alert, Button, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { z } from 'zod';

import { ApiError } from '#core/client/index.js';
import {
  CHANGE_PROPOSAL_LIMITS,
  changeProposalApplicable,
  changeProposalGroupCourseNameDrift,
  changeProposalImageReferences,
  changeProposalNotApplicableNote,
  changeProposalRefusalOf,
  changeProposalStagedFileId,
  isChangeProposalFileMissingNote,
  isChangeProposalImageMissingNote,
  isChangeProposalReference,
  knownChangeProposalTargetKind,
  type ChangeProposalEventView,
  type ChangeProposalGroupOwnerView,
  type ChangeProposalOwnerView,
} from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { SectionCard, StatusView } from '../../../components/layout/index.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { useToast } from '../../../components/ui/Toast.js';
import { localizePanelError, useLanguage, useTranslations, type Messages } from '../../../i18n/index.js';
import { formatDateTime } from '../../../lib/format.js';
import { FinePrint, WrapAnywhereText } from '../../../theme.js';
import { ApprovalFilesNote, ApprovalImagesNote, ApprovalSummary, GroupAccessSentences, GroupFileSentences, groupHasRefusedCreationGrant } from './ProposalApproval.js';
import { ProposalFieldRows, ReferenceText, type StockNow } from './ProposalChanges.js';
import { courseSummaryOf, GroupCourseSentences, renamedLaterInGroup } from './ProposedCourse.js';
import { GroupSenderSentences } from './ProposedSender.js';
import {
  groupReferences,
  proposalTarget,
  stockAdjustmentProductId,
  type GroupReferences,
  type TargetFacts,
} from './proposal-display.js';
import { Isolated, proposalTitle, targetPriceTerms } from './proposal-text.js';

type Translations = Messages['changeProposals'];

export type SettledStatus = 'stale' | 'failed' | 'expired';

export type MissingAsset = 'image' | 'file';

export type StaleCause = MissingAsset | 'unconfirmed' | 'not_applicable' | 'undetermined';

export interface Failure {
  operation: string;
  message: string;
}

export interface SettledOutcome {
  key: string;
  title: string;
  status: SettledStatus;
  failure: Failure | null;
  missing: StaleCause | null;
}

export const failureOf = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'failureMessage'>): Failure | null =>
  proposal.failureMessage === null ? null : { operation: proposal.operation, message: proposal.failureMessage };

const UNWORDED_REFUSALS: ReadonlySet<string> = new Set(['product.set-access', 'download.add', 'download.replace', 'download.remove']);

const failureReason = (t: Translations, failure: Failure | null): string | null => {
  if (failure === null) return null;
  const refusal = changeProposalRefusalOf(failure.message);
  if (refusal !== null) return t.refusal[refusal];
  return UNWORDED_REFUSALS.has(failure.operation) ? null : failure.message;
};

export interface DecisionCallbacks {
  onSettled: (outcome: SettledOutcome) => void;
  onDecided: () => void;
}

const groupItemsChangedSchema = z.object({ changeProposalGroupItemIds: z.array(z.string()) });

const errorCode = (error: unknown): string | null => error instanceof ApiError ? error.appError.code : null;

const groupItemsChanged = (error: unknown): boolean =>
  error instanceof ApiError && error.appError.code === 'conflict' && groupItemsChangedSchema.safeParse(error.appError.details).success;

const staleExplanation = (t: Translations, missing: StaleCause | null): string => {
  if (missing === 'image') return t.outcomeImageUnavailable;
  if (missing === 'file') return t.outcomeFileUnavailable;
  if (missing === 'not_applicable') return t.outcomeStaleNotApplicable;
  if (missing === 'undetermined') return t.outcomeStaleUndetermined;
  return missing === 'unconfirmed' ? t.outcomeStaleUnconfirmed : t.outcomeStale;
};

export const outcomeExplanation = (t: Translations, status: string, failure: Failure | null, missing: StaleCause | null = null): string | null => {
  if (status === 'stale') return staleExplanation(t, missing);
  if (status === 'failed') {
    const reason = failureReason(t, failure);
    return reason === null ? t.outcomeFailedUnknown : t.outcomeFailed({ reason });
  }
  if (status === 'expired') return t.outcomeExpired;
  return null;
};

export const missingAssetOf = (event: Pick<ChangeProposalEventView, 'kind' | 'note'>): MissingAsset | null => {
  if (event.kind !== 'stale') return null;
  if (isChangeProposalImageMissingNote(event.note)) return 'image';
  return isChangeProposalFileMissingNote(event.note) ? 'file' : null;
};

export const staleForMissingAsset = (events: readonly ChangeProposalEventView[]): MissingAsset | null =>
  events.map(missingAssetOf).find((missing) => missing !== null) ?? null;

export const staleForNotApplicable = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'target'> & { events: readonly ChangeProposalEventView[] }): boolean => {
  const note = changeProposalNotApplicableNote(proposal);
  return note !== null && proposal.events.some((event) => event.kind === 'stale' && event.note === note);
};

export const staleBesideNotApplicable = (
  proposal: Pick<ChangeProposalOwnerView, 'status' | 'operation' | 'target' | 'groupId'>,
  siblings: readonly Pick<ChangeProposalOwnerView, 'operation' | 'target' | 'groupId'>[],
): boolean => proposal.status === 'stale' && (!changeProposalApplicable(proposal)
  || (proposal.groupId !== null && siblings.some((sibling) => sibling.groupId === proposal.groupId && !changeProposalApplicable(sibling))));

export const mayBeStaleForMissingAsset = (proposal: Pick<ChangeProposalOwnerView, 'status' | 'operation' | 'input'>): boolean =>
  proposal.status === 'stale'
  && (changeProposalImageReferences(proposal.operation, proposal.input).length > 0 || changeProposalStagedFileId(proposal.operation, proposal.input) !== null);

const isSettledStatus = (status: string): status is SettledStatus =>
  status === 'stale' || status === 'failed' || status === 'expired';

const titleNamesTarget = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'target'>): boolean =>
  (proposal.operation === 'settings.update' || proposal.operation === 'shipx.set-sender') && proposal.target.kind === 'settings';

type TargetLineFacts = TargetFacts & Pick<ChangeProposalOwnerView, 'operation' | 'targetPrice' | 'groupId' | 'effect' | 'targetCourse'>;

const TargetText = ({ proposal, references }: { proposal: TargetLineFacts; references: GroupReferences | undefined }) => {
  const t = useTranslations().changeProposals;
  const { language } = useLanguage();
  const knownKind = knownChangeProposalTargetKind(proposal.target.kind);
  if (knownKind === null) return <Isolated sentence={(kind) => t.unknownTargetKind({ kind })} value={proposal.target.kind} />;
  const kind = t.targetKind[knownKind];
  if (knownKind === 'settings') return <>{kind}</>;
  const target = proposalTarget(proposal, references);
  const rename = proposal.groupId !== null && proposal.operation === 'course.update' ? courseSummaryOf(proposal) : null;
  switch (target.kind) {
    case 'reference':
      return <>{`${kind}: `}<ReferenceText reference={rename === null ? target.reference : { ...target.reference, label: null }} /></>;
    case 'unresolved-reference':
      return <>{`${kind}: ${t.unresolvedGroupReference}`}</>;
    case 'label': {
      if (rename?.operation === 'course.update') return <>{`${kind}: `}<bdi>{rename.nameBefore}</bdi></>;
      const price = proposal.targetPrice;
      if (price === null) return <>{`${kind}: `}<bdi>{target.label}</bdi></>;
      const terms = targetPriceTerms(t, price, language);
      return <Isolated sentence={(product) => t.targetWithPrice({ product, price: terms })} value={target.label} />;
    }
    case 'pending':
      return target.label === null ? <>{`${kind}: ${t.targetPending}`}</> : <>{`${kind}: `}<bdi>{target.label}</bdi></>;
    case 'gone':
      return <>{`${kind}: ${t.targetGone}`}</>;
  }
};

export const TargetLine = ({
  proposal,
  references,
  inline = false,
}: {
  proposal: TargetLineFacts;
  references?: GroupReferences;
  inline?: boolean;
}) => titleNamesTarget(proposal) ? null : (
  <WrapAnywhereText variant="body2" color="text.secondary" component={inline ? 'span' : 'p'} data-testid="proposal-target">
    <TargetText proposal={proposal} references={references} />
  </WrapAnywhereText>
);

type Proposer = Pick<ChangeProposalOwnerView['proposedBy'], 'keyState' | 'issuerIsVerifiedOwner' | 'issuerIsFormerTeamMember'>;

const ProposerWarnings = ({ proposer }: { proposer: Proposer }) => {
  const t = useTranslations().changeProposals;
  const issuerWarning = proposer.issuerIsFormerTeamMember
    ? t.warningIssuerFormerTeamMember
    : proposer.issuerIsVerifiedOwner ? null : t.warningIssuerNotOwner;
  const warnings = [
    proposer.keyState === 'revoked' ? t.warningKeyRevoked : null,
    proposer.keyState === 'purged' ? t.warningKeyPurged : null,
    proposer.keyState === 'expired' ? t.warningKeyExpired : null,
    issuerWarning,
  ].filter((warning): warning is string => warning !== null);
  return warnings.length === 0 ? null : (
    <Stack useFlexGap spacing="0.5rem" data-testid="proposal-warnings">
      {warnings.map((warning) => <Alert key={warning} severity="warning">{warning}</Alert>)}
    </Stack>
  );
};

export const ProposedBy = ({ keyName }: { keyName: string }) => {
  const t = useTranslations().changeProposals;
  return <Isolated sentence={(key) => t.proposedBy({ key })} value={keyName} />;
};

const ProposalMeta = ({
  keyName,
  createdAt,
  expiresAt,
}: {
  keyName: string | null;
  createdAt: string;
  expiresAt: string | null;
}) => {
  const t = useTranslations().changeProposals;
  const { language } = useLanguage();
  return (
    <Stack useFlexGap spacing="0.15rem">
      {keyName === null ? null : <WrapAnywhereText variant="body2" component="p"><ProposedBy keyName={keyName} /></WrapAnywhereText>}
      <FinePrint component="p">
        {t.proposedAt({ date: formatDateTime(createdAt, language) })}
        {expiresAt === null ? null : ` · ${t.expiresAt({ date: formatDateTime(expiresAt, language) })}`}
      </FinePrint>
    </Stack>
  );
};

export const GroupTitle = ({ title, keyLabel, compact = false }: { title: string; keyLabel: string; compact?: boolean }) => {
  const t = useTranslations().changeProposals;
  return (
    <Stack useFlexGap spacing="0.15rem">
      <FinePrint component="p">
        <Isolated sentence={(key) => t.groupTitleAttribution({ key })} value={keyLabel} />
      </FinePrint>
      <WrapAnywhereText variant={compact ? 'body2' : 'body1'} component="p" data-testid="proposal-group-title">
        <bdi>{title}</bdi>
      </WrapAnywhereText>
    </Stack>
  );
};

const useStockNow = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'input'>, live: boolean): StockNow | undefined => {
  const productId = live ? stockAdjustmentProductId(proposal) : null;
  const stock = useQuery({ ...actions.productStock(productId ?? ''), enabled: productId !== null });
  if (productId === null || stock.data === undefined) return undefined;
  return stock.data.stock === null ? { tracked: false } : { tracked: true, onHand: stock.data.stock.onHand };
};

export const ProposalBody = ({
  proposal,
  references,
  live,
  labelComponent,
  audience = true,
  liveNameChangedTo,
}: {
  proposal: Pick<ChangeProposalOwnerView, 'id' | 'groupId' | 'operation' | 'input' | 'effect' | 'target' | 'proposedFiles' | 'accessLabels' | 'targetCourse' | 'targetLabel' | 'status'>;
  references?: GroupReferences;
  live: boolean;
  labelComponent: 'h3' | 'h4';
  audience?: boolean;
  liveNameChangedTo?: string | null | undefined;
}) => {
  const t = useTranslations().changeProposals;
  const stockNow = useStockNow(proposal, live);
  const targetKind = knownChangeProposalTargetKind(proposal.target.kind);
  return (
    <Stack useFlexGap spacing="0.75rem">
      {changeProposalApplicable(proposal) ? null : (
        <Stack useFlexGap spacing="0.25rem" data-testid="proposal-unknown-operation">
          <FinePrint component="p"><Isolated sentence={(operation) => t.unknownOperationName({ operation })} value={proposal.operation} /></FinePrint>
          <FinePrint component="p"><Isolated sentence={(kind) => t.unknownTargetKindName({ kind })} value={proposal.target.kind} /></FinePrint>
          {live
            ? <Typography variant="body2">{proposal.groupId === null ? t.unknownOperationNotApprovable : t.unknownOperationNotApprovableInGroup}</Typography>
            : null}
        </Stack>
      )}
      <ProposalFieldRows
        proposal={proposal}
        {...(targetKind === null ? {} : { targetKind })}
        {...(references === undefined ? {} : { references })}
        stockNow={stockNow}
        labelComponent={labelComponent}
        pendingProposalId={live ? proposal.id : null}
        audience={audience}
        liveNameChangedTo={liveNameChangedTo}
      />
    </Stack>
  );
};

const RejectNoteField = ({ note, onChange }: { note: string; onChange: (note: string) => void }) => {
  const t = useTranslations().changeProposals;
  return (
    <TextField
      label={t.rejectNoteLabel}
      helperText={t.rejectNoteHelp}
      value={note}
      onChange={(event) => onChange(event.target.value)}
      multiline
      minRows={2}
      fullWidth
      slotProps={{ htmlInput: { maxLength: CHANGE_PROPOSAL_LIMITS.decisionNoteMaxLength, 'data-testid': 'proposal-reject-note' } }}
    />
  );
};

const DecisionDialogs = ({
  dialog,
  onClose,
  approveTitle,
  approveBody,
  approveDisabled = false,
  rejectTitle,
  pending,
  onApprove,
  onReject,
}: {
  dialog: 'approve' | 'reject' | null;
  onClose: () => void;
  approveTitle: string;
  approveBody: ReactNode;
  approveDisabled?: boolean;
  rejectTitle: string;
  pending: boolean;
  onApprove: () => void;
  onReject: (note: string) => void;
}) => {
  const t = useTranslations();
  const [note, setNote] = useState('');
  return (
    <>
      <ConfirmDialog
        open={dialog === 'approve'}
        title={approveTitle}
        body={approveBody}
        confirmLabel={t.changeProposals.approveConfirm}
        cancelLabel={t.common.cancel}
        confirmColor="primary"
        pending={pending}
        confirmDisabled={approveDisabled}
        onConfirm={onApprove}
        onClose={onClose}
        confirmTestId="proposal-approve-confirm"
        data-testid="proposal-approve-dialog"
      />
      <ConfirmDialog
        open={dialog === 'reject'}
        title={rejectTitle}
        body={(
          <>
            <Typography variant="body2">{t.changeProposals.rejectBody}</Typography>
            <RejectNoteField note={note} onChange={setNote} />
          </>
        )}
        confirmLabel={t.changeProposals.rejectConfirm}
        cancelLabel={t.common.cancel}
        pending={pending}
        onConfirm={() => onReject(note.trim())}
        onClose={onClose}
        confirmTestId="proposal-reject-confirm"
        data-testid="proposal-reject-dialog"
      />
    </>
  );
};

const useDecisionFeedback = () => {
  const t = useTranslations();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const refreshLists = () => queryClient.invalidateQueries(actions.changeProposalsInvalidates());
  const refreshAfterApproval = () =>
    Promise.all(actions.approveChangeProposalInvalidates().map((filter) => queryClient.invalidateQueries<QueryKey>(filter)));
  const failed = async (error: unknown): Promise<void> => {
    if (errorCode(error) === 'unavailable') {
      setBusy(true);
      toast.error(t.changeProposals.busy);
      return;
    }
    if (errorCode(error) === 'conflict') {
      toast.info(t.changeProposals.alreadyDecided);
      await refreshLists();
      return;
    }
    toast.error(localizePanelError(error, t));
  };
  const missingAsset = async (decided: ChangeProposalOwnerView): Promise<StaleCause | null> => {
    if (!mayBeStaleForMissingAsset(decided)) return null;
    try {
      const detail = await queryClient.fetchQuery(actions.changeProposal(decided.id));
      return staleForMissingAsset(detail.proposal.events);
    } catch {
      return 'unconfirmed';
    }
  };
  return { t, toast, busy, setBusy, refreshLists, refreshAfterApproval, failed, missingAsset };
};

const DecisionActions = ({
  approveLabel,
  rejectLabel,
  approvable,
  pending,
  onApprove,
  onReject,
  testIdPrefix,
}: {
  approveLabel: string;
  rejectLabel: string;
  approvable: boolean;
  pending: boolean;
  onApprove: () => void;
  onReject: () => void;
  testIdPrefix: string;
}) => (
  <>
    <Button variant="outlined" color="error" disabled={pending} onClick={onReject} data-testid={`${testIdPrefix}-reject`}>
      {rejectLabel}
    </Button>
    <Button variant="contained" disabled={pending || !approvable} onClick={onApprove} data-testid={`${testIdPrefix}-approve`}>
      {approveLabel}
    </Button>
  </>
);

const CardNotice = ({ children, testId }: { children: ReactNode; testId: string }) => (
  <Alert severity="info" data-testid={testId}>{children}</Alert>
);

export const SingleProposalCard = ({
  proposal,
  onSettled,
  onDecided,
}: { proposal: ChangeProposalOwnerView } & DecisionCallbacks) => {
  const { t, toast, busy, setBusy, refreshLists, refreshAfterApproval, failed, missingAsset } = useDecisionFeedback();
  const [dialog, setDialog] = useState<'approve' | 'reject' | null>(null);
  const title = proposalTitle(t.changeProposals, proposal);
  const known = changeProposalApplicable(proposal);

  const approve = useMutation({
    ...actions.approveChangeProposal,
    onSuccess: async ({ proposal: decided }) => {
      setDialog(null);
      await refreshAfterApproval();
      if (decided.status === 'applied') {
        toast.success(t.changeProposals.outcomeApplied);
        onDecided();
        return;
      }
      if (isSettledStatus(decided.status)) {
        const missing = await missingAsset(decided);
        const failure = failureOf(decided);
        const explanation = outcomeExplanation(t.changeProposals, decided.status, failure, missing);
        if (explanation !== null) toast.info(explanation);
        onSettled({ key: decided.id, title, status: decided.status, failure, missing });
      }
    },
    onError: async (error) => {
      setDialog(null);
      await failed(error);
    },
  });
  const reject = useMutation({
    ...actions.rejectChangeProposal,
    onSuccess: async () => {
      setDialog(null);
      await refreshLists();
      toast.success(t.changeProposals.outcomeRejected);
      onDecided();
    },
    onError: async (error) => {
      setDialog(null);
      await failed(error);
    },
  });
  const pending = approve.isPending || reject.isPending;

  return (
    <SectionCard
      title={title}
      description={titleNamesTarget(proposal) ? undefined : <TargetLine proposal={proposal} inline />}
      data-testid={`proposal-card-${proposal.id}`}
      actions={(
        <DecisionActions
          approveLabel={t.changeProposals.approve}
          rejectLabel={t.changeProposals.reject}
          approvable={known}
          pending={pending}
          onApprove={() => { setBusy(false); setDialog('approve'); }}
          onReject={() => { setBusy(false); setDialog('reject'); }}
          testIdPrefix="proposal"
        />
      )}
    >
      <ProposalMeta keyName={proposal.proposedBy.keyName} createdAt={proposal.createdAt} expiresAt={proposal.expiresAt} />
      <ProposerWarnings proposer={proposal.proposedBy} />
      {busy ? <CardNotice testId="proposal-busy">{t.changeProposals.busy}</CardNotice> : null}
      <ProposalBody proposal={proposal} live labelComponent="h3" />
      <DecisionDialogs
        dialog={dialog}
        onClose={() => setDialog(null)}
        approveTitle={t.changeProposals.approveTitle}
        approveBody={<ApprovalSummary proposal={proposal} />}
        rejectTitle={t.changeProposals.rejectTitle}
        pending={pending}
        onApprove={() => approve.mutate({ id: proposal.id })}
        onReject={(note) => reject.mutate({ id: proposal.id, ...(note === '' ? {} : { note }) })}
      />
    </SectionCard>
  );
};

const groupStatusLabel = (t: Translations, status: ChangeProposalGroupOwnerView['status']): string =>
  status === 'open' ? t.status.pending : t.status[status];

const orderedItems = (group: ChangeProposalGroupOwnerView) =>
  group.items.toSorted((left, right) => (left.groupPosition ?? 0) - (right.groupPosition ?? 0));

const GroupItem = ({
  item,
  position,
  references,
  live,
  audience,
  liveNameChangedTo,
}: {
  item: ChangeProposalOwnerView;
  position: number;
  references: GroupReferences;
  live: boolean;
  audience: boolean;
  liveNameChangedTo: string | null;
}) => {
  const t = useTranslations().changeProposals;
  return (
    <Stack useFlexGap spacing="0.5rem" component="li" data-testid={`proposal-group-item-${item.id}`} sx={{ listStyle: 'none' }}>
      <Typography variant="h3" component="h3">
        {t.groupStep({ position, operation: proposalTitle(t, item) })}
      </Typography>
      <TargetLine proposal={item} references={references} />
      <ProposalBody proposal={item} references={references} live={live} labelComponent="h4" audience={audience} liveNameChangedTo={liveNameChangedTo} />
    </Stack>
  );
};

const ID_SEPARATOR = '\n';

type GroupChange = 'while-reviewing' | 'while-deciding';

export const GroupProposalCard = ({
  groupId,
  itemCount,
  onSettled,
  onDecided,
}: { groupId: string; itemCount: number } & DecisionCallbacks) => {
  const { t, toast, busy, setBusy, refreshLists, refreshAfterApproval, failed } = useDecisionFeedback();
  const group = useQuery(actions.changeProposalGroup(groupId));
  const [dialog, setDialog] = useState<'approve' | 'reject' | null>(null);
  const [changed, setChanged] = useState<GroupChange | null>(null);
  const [observedIds, setObservedIds] = useState<string | null>(null);
  const [shownIds, setShownIds] = useState<readonly string[]>([]);
  const groupView = group.data?.group;
  const items = groupView === undefined ? [] : orderedItems(groupView);
  const itemIds = items.map((item) => item.id);
  const currentIds = itemIds.join(ID_SEPARATOR);
  const count = groupView === undefined ? itemCount : items.length;
  const heading = t.changeProposals.groupHeading({ count });

  if (groupView !== undefined && observedIds !== currentIds) {
    setObservedIds(currentIds);
    if (observedIds !== null) {
      setChanged(dialog === null && changed !== 'while-deciding' ? 'while-reviewing' : 'while-deciding');
      setDialog(null);
    }
  }
  if (groupView !== undefined && groupView.status !== 'open' && dialog !== null) setDialog(null);

  const acknowledge = (next: 'approve' | 'reject') => {
    setBusy(false);
    setChanged(null);
    setShownIds(itemIds);
    setDialog(next);
  };

  const groupFailed = async (error: unknown): Promise<void> => {
    setDialog(null);
    if (groupItemsChanged(error)) {
      setChanged('while-deciding');
      toast.info(t.changeProposals.groupChanged);
      await Promise.all([group.refetch(), refreshLists()]);
      return;
    }
    await failed(error);
  };
  const approve = useMutation({
    ...actions.approveChangeProposalGroup,
    onSuccess: async ({ group: decided }) => {
      setDialog(null);
      await refreshAfterApproval();
      if (decided.status === 'applied') {
        toast.success(t.changeProposals.outcomeGroupApplied({ count: decided.items.length }));
        onDecided();
        return;
      }
      const offending = decided.items.find((item) => item.status === 'failed') ?? decided.items.find((item) => item.status === 'stale');
      const status = decided.status === 'failed' ? 'failed' : 'stale';
      const failure = status === 'failed' && offending !== undefined ? failureOf(offending) : null;
      const missing = status === 'stale' ? staleForMissingAsset(decided.items.flatMap((item) => item.events)) : null;
      const explanation = outcomeExplanation(t.changeProposals, status, failure, missing);
      if (explanation !== null) toast.info(explanation);
      onSettled({ key: decided.id, title: t.changeProposals.groupHeading({ count: decided.items.length }), status, failure, missing });
    },
    onError: groupFailed,
  });
  const reject = useMutation({
    ...actions.rejectChangeProposalGroup,
    onSuccess: async () => {
      setDialog(null);
      await refreshLists();
      toast.success(t.changeProposals.outcomeGroupRejected);
      onDecided();
    },
    onError: groupFailed,
  });
  const pending = approve.isPending || reject.isPending;
  const open = groupView?.status === 'open';
  const approvable = open && items.length > 0 && items.every(changeProposalApplicable);
  const courseNameDrift = open ? changeProposalGroupCourseNameDrift(items) : new Map<string, string>();
  const references = groupReferences(items, { courseNameDrift, applied: groupView?.status === 'applied' });
  const shownItems = items.filter((item) => shownIds.includes(item.id));
  const reachDrift = open && shownItems.some((item) => {
    const id = item.target.id;
    if (item.operation !== 'course.update' || id === null || isChangeProposalReference(id)) return false;
    const summary = courseSummaryOf(item, null);
    return summary?.operation === 'course.update' && summary.publicPage === 'changed';
  });
  const nameDrift = open && shownItems.some((item) => item.operation === 'course.update' && courseNameDrift.has(item.target.id ?? ''));
  const conditional = nameDrift || reachDrift || groupHasRefusedCreationGrant(shownItems, references);
  const consequencesId = useId();
  const consequences = (
    <>
      <GroupCourseSentences items={shownItems} drift={courseNameDrift} conditional={conditional} />
      <GroupAccessSentences items={shownItems} references={references} conditional={conditional} />
      <GroupFileSentences items={shownItems} references={references} conditional={conditional} />
      <GroupSenderSentences items={shownItems} conditional={conditional} />
      <ApprovalImagesNote proposals={shownItems} group conditional={conditional} />
      <ApprovalFilesNote proposals={shownItems} group conditional={conditional} />
    </>
  );

  return (
    <SectionCard
      title={heading}
      data-testid={`proposal-group-card-${groupId}`}
      actions={groupView === undefined || !open ? undefined : (
        <DecisionActions
          approveLabel={t.changeProposals.approveGroup({ count })}
          rejectLabel={t.changeProposals.rejectGroup}
          approvable={approvable}
          pending={pending || group.isFetching}
          onApprove={() => acknowledge('approve')}
          onReject={() => acknowledge('reject')}
          testIdPrefix="proposal-group"
        />
      )}
    >
      {group.data === undefined ? (
        group.isError
          ? <StatusView state={{ kind: 'error', message: localizePanelError(group.error, t), retry: { label: t.common.retry, onRetry: () => void group.refetch() } }} />
          : <StatusView state={{ kind: 'loading', label: t.changeProposals.groupLoading }} />
      ) : (
        <>
          <GroupTitle title={group.data.group.title} keyLabel={group.data.group.proposedBy.keyName ?? group.data.group.proposedBy.keyId} />
          <ProposalMeta keyName={group.data.group.proposedBy.keyName} createdAt={group.data.group.createdAt} expiresAt={group.data.group.expiresAt} />
          <ProposerWarnings proposer={group.data.group.proposedBy} />
          {changed === null ? null : (
            <CardNotice testId="proposal-group-changed">
              {changed === 'while-deciding' ? t.changeProposals.groupChanged : t.changeProposals.groupChangedWhileReviewing}
            </CardNotice>
          )}
          {busy ? <CardNotice testId="proposal-busy">{t.changeProposals.busy}</CardNotice> : null}
          {open ? <Typography variant="body2">{t.changeProposals.groupAllOrNothing}</Typography> : (
            <Typography variant="body2">{groupStatusLabel(t.changeProposals, group.data.group.status)}</Typography>
          )}
          <Stack component="ol" useFlexGap spacing="1.25rem" sx={{ m: 0, p: 0 }}>
            {items.map((item, index) => (
              <GroupItem
                key={item.id}
                item={item}
                position={item.groupPosition ?? index + 1}
                references={references}
                live={open}
                audience={!renamedLaterInGroup(items, index)}
                liveNameChangedTo={courseNameDrift.get(item.target.id ?? '') ?? null}
              />
            ))}
          </Stack>
        </>
      )}
      <DecisionDialogs
        dialog={dialog}
        onClose={() => setDialog(null)}
        approveTitle={t.changeProposals.approveGroupTitle({ count: shownIds.length })}
        approveBody={(
          <>
            {nameDrift || reachDrift ? <Typography variant="body2">{t.changeProposals.approveGroupCourseChanged}</Typography> : null}
            {conditional ? (
              <Stack useFlexGap spacing="0.75rem" role="group" aria-labelledby={consequencesId}>
                <Typography id={consequencesId} variant="body2">{t.changeProposals.approveGroupConditional}</Typography>
                {consequences}
              </Stack>
            ) : (
              <>
                <Typography variant="body2">{t.changeProposals.approveGroupBody({ count: shownIds.length })}</Typography>
                {consequences}
              </>
            )}
          </>
        )}
        approveDisabled={group.isFetching || changed !== null}
        rejectTitle={t.changeProposals.rejectGroupTitle}
        pending={pending}
        onApprove={() => approve.mutate({ id: groupId, itemIds: [...shownIds] })}
        onReject={(note) => reject.mutate({ id: groupId, ...(note === '' ? {} : { note }) })}
      />
    </SectionCard>
  );
};
