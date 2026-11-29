import { Alert, Box, Button, Chip, Stack, Typography } from '@mui/material';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';

import { buyerTimelinePagesFilter, timelineAccessRefused, timelineReplacementRevision, type BuyerTimelineConfirmation, type BuyerTimelineScope } from '#core/client/index.js';
import type { BuyerTimelineEntry } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { SectionCard } from '../../../components/layout/index.js';
import { useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatDateTime } from '../../../lib/format.js';
import { PostBody } from '../../../theme.js';
import { BuyerNoteComposer } from './BuyerNoteComposer.js';
import { deliveryStatusColor, deliveryStatusLabel, sendStatusColor, sendStatusLabel } from '../marketing/EmailSendSummary.js';

type TimelineProps = { scope: BuyerTimelineScope; tenantId: string; scopeId: string; canWrite?: boolean };
type ContactHeader = {
  revision: string | null;
  fetching: boolean;
  refetch: () => Promise<unknown>;
  isCurrent: (revision: string) => boolean;
};
type BuyerTimelineProps = Omit<TimelineProps, 'scope'> & (
  { scope: 'order'; contactHeader?: never } | { scope: 'contact'; contactHeader: ContactHeader }
);

const TimelineEntry = ({ entry }: { entry: BuyerTimelineEntry }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  return <Box component="li" sx={{ py: 2 }}>
    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
      <Typography variant="subtitle2">{t.buyerTimeline[entry.channel]}</Typography>
      <Chip size="small" label={t.buyerTimeline[entry.direction]} />
      {entry.deliveryStatus !== null ? <Chip size="small" color={deliveryStatusColor(entry.deliveryStatus)} label={deliveryStatusLabel(entry.deliveryStatus, t)} />
        : entry.status !== null ? <Chip size="small" color={sendStatusColor(entry.status)} label={sendStatusLabel(entry.status, t)} /> : null}
    </Stack>
    <Typography variant="caption" color="text.secondary" component="p">
      {formatDateTime(entry.createdAt, language)}{entry.author !== null ? ` · ${entry.authorEmail ?? t.buyerTimeline[entry.author]}` : ''}
    </Typography>
    {entry.subject !== null ? <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{entry.subject}</Typography> : null}
    {entry.bodyText !== null ? <PostBody variant="body2">{entry.bodyText}</PostBody> : null}
  </Box>;
};

type TimelinePagesProps = TimelineProps & {
  revision: string;
  visible: boolean;
  refreshing: boolean;
  onAccessRefused: () => void;
  replaceRevision: (previous: string, next: string) => void;
  isCurrentRevision: (revision: string) => boolean;
};

const TimelinePages = ({ scope, tenantId, scopeId, canWrite, revision, visible, refreshing, onAccessRefused, replaceRevision, isCurrentRevision }: TimelinePagesProps) => {
  const t = useTranslations().buyerTimeline;
  const cache = useQueryClient();
  const [previousRevision, setPreviousRevision] = useState(revision);
  const [ownerChanged, setOwnerChanged] = useState(false);
  const timeline = useInfiniteQuery({ ...actions.buyerTimeline(scope, tenantId, scopeId, revision), enabled: visible });
  const accessRefused = timelineAccessRefused(timeline.error);
  const nextRevision = timelineReplacementRevision(timeline.error);
  useEffect(() => {
    if (previousRevision === revision) return;
    cache.removeQueries(actions.buyerTimelineRevisionFilter(scope, tenantId, scopeId, previousRevision));
    setPreviousRevision(revision);
    setOwnerChanged(true);
  }, [cache, previousRevision, revision, scope, tenantId, scopeId]);
  useEffect(() => {
    if (visible && nextRevision !== null) replaceRevision(revision, nextRevision);
  }, [visible, nextRevision, replaceRevision, revision]);
  useEffect(() => {
    if (visible && accessRefused) onAccessRefused();
  }, [visible, accessRefused, onAccessRefused]);
  if (!visible || accessRefused) return null;
  return <>
    {ownerChanged ? <Alert severity="warning">{t.ownerChanged}</Alert> : null}
    {nextRevision !== null || timeline.isPending ? <Typography role="status">{t.loading}</Typography>
      : timeline.data === undefined ? <Alert severity="error" action={<Button onClick={() => void timeline.refetch()}>{t.retry}</Button>}>{t.error}</Alert>
        : <>
          {canWrite === true ? <BuyerNoteComposer key={revision} scope={scope} scopeId={scopeId} revision={revision}
            canSubmit={() => isCurrentRevision(revision)} onSaved={() => {
              if (!isCurrentRevision(revision)) return;
              setOwnerChanged(false);
              void timeline.refetch();
            }} onRevisionChanged={(next) => replaceRevision(revision, next)} /> : null}
          {timeline.data.pages[0]?.hasHiddenContactHistory ? <Alert severity="info">{t.hidden}</Alert> : null}
          {timeline.data.pages.every((page) => page.entries.length === 0) ? <Typography color="text.secondary">{t.empty}</Typography>
            : <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0 }}>
              {timeline.data.pages.flatMap((page) => page.entries).map((entry) => <TimelineEntry key={JSON.stringify([entry.author === 'automatic', entry.id])} entry={entry} />)}
            </Box>}
          {timeline.hasNextPage ? <Button disabled={refreshing || timeline.isFetching} onClick={() => void timeline.fetchNextPage()}>{t.loadMore}</Button> : null}
          {timeline.isError ? <Alert severity="error" action={<Button disabled={refreshing || timeline.isFetching}
            onClick={() => void (timeline.isFetchNextPageError ? timeline.fetchNextPage() : timeline.refetch())}>{t.retry}</Button>}>{t.error}</Alert> : null}
        </>}
  </>;
};

export const BuyerTimeline = ({ scope, tenantId, scopeId, canWrite = false, contactHeader }: BuyerTimelineProps) => {
  const t = useTranslations().buyerTimeline;
  const cache = useQueryClient();
  const initial = useQuery(actions.initialBuyerTimeline(scope, tenantId, scopeId));
  const { refetch: reloadTimeline } = initial;
  const [refused, setRefused] = useState<BuyerTimelineConfirmation>();
  const lastAgreement = useRef<string>(undefined);
  const revision = initial.data?.revision;
  const headerRevision = contactHeader?.revision;
  const reloadHeader = contactHeader?.refetch;
  const denied = timelineAccessRefused(initial.error) || (refused !== undefined && refused === initial.data);
  const confirming = headerRevision !== undefined && revision !== undefined && headerRevision !== revision;
  const nextRevision = denied ? null : timelineReplacementRevision(initial.error);
  const refetchOutdatedOwner = useCallback(() => {
    if (headerRevision === null || headerRevision === lastAgreement.current) {
      void reloadHeader?.();
    } else if (revision === lastAgreement.current) {
      void reloadTimeline();
    } else {
      void reloadTimeline();
      void reloadHeader?.();
    }
  }, [headerRevision, revision, reloadHeader, reloadTimeline]);
  useEffect(() => {
    if (denied || revision === undefined || headerRevision === undefined) return;
    if (headerRevision === revision) lastAgreement.current = revision;
    else refetchOutdatedOwner();
  }, [denied, headerRevision, refetchOutdatedOwner, revision]);
  useEffect(() => {
    if (denied) cache.removeQueries(buyerTimelinePagesFilter(scope, tenantId, scopeId));
  }, [cache, denied, scope, tenantId, scopeId]);
  const currentConfirmation = useCallback((expected: string) => {
    const filter = actions.buyerTimelineRevisionFilter(scope, tenantId, scopeId, null);
    const state = cache.getQueryState<BuyerTimelineConfirmation>(filter.queryKey);
    return state?.data?.revision === expected && !timelineAccessRefused(state.error) ? state.data : undefined;
  }, [cache, scope, tenantId, scopeId]);
  const replaceRevision = useCallback((previous: string, next: string) => {
    if (next === previous || currentConfirmation(previous) === undefined || denied) return;
    const filter = actions.buyerTimelineRevisionFilter(scope, tenantId, scopeId, null);
    void cache.cancelQueries(filter);
    cache.setQueryData(filter.queryKey, { revision: next });
  }, [cache, currentConfirmation, denied, scope, tenantId, scopeId]);
  useEffect(() => {
    if (nextRevision !== null && revision !== undefined) replaceRevision(revision, nextRevision);
  }, [revision, nextRevision, replaceRevision]);
  const loading = initial.isPending || nextRevision !== null || (confirming && (initial.isFetching || contactHeader?.fetching === true));
  const unavailable = denied || confirming || (revision === undefined && initial.isError);
  return <SectionCard title={t.title}>
    {loading ? <Typography role="status">{t.loading}</Typography>
      : unavailable ? <Alert severity="error" action={<Button onClick={() => confirming && !denied ? refetchOutdatedOwner() : void reloadTimeline()}>{t.retry}</Button>}>{t.error}</Alert> : null}
    {revision !== undefined ? <TimelinePages key={JSON.stringify([scope, tenantId, scopeId])} revision={revision} canWrite={canWrite}
      visible={!loading && !unavailable} refreshing={initial.isFetching} onAccessRefused={() => setRefused(initial.data)}
      replaceRevision={replaceRevision} isCurrentRevision={(expected) => currentConfirmation(expected) !== undefined && (contactHeader === undefined || contactHeader.isCurrent(expected))}
      scope={scope} tenantId={tenantId} scopeId={scopeId} /> : null}
  </SectionCard>;
};
