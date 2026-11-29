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
            onSaved={() => {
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

export const BuyerTimeline = ({ scope, tenantId, scopeId, canWrite = false, contactOwnerKey = null }: TimelineProps & { contactOwnerKey?: string | null }) => {
  const t = useTranslations().buyerTimeline;
  const cache = useQueryClient();
  const initial = useQuery(actions.initialBuyerTimeline(scope, tenantId, scopeId, contactOwnerKey));
  const [refused, setRefused] = useState<BuyerTimelineConfirmation>();
  const previousContactOwner = useRef(contactOwnerKey);
  const denied = timelineAccessRefused(initial.error) || (refused !== undefined && refused === initial.data);
  const confirming = initial.data !== undefined && initial.data.contactOwnerKey !== contactOwnerKey;
  const nextRevision = denied || confirming ? null : timelineReplacementRevision(initial.error);
  useEffect(() => {
    if (previousContactOwner.current === contactOwnerKey) return;
    previousContactOwner.current = contactOwnerKey;
    const filter = actions.buyerTimelineRevisionFilter(scope, tenantId, scopeId, null);
    void cache.cancelQueries(filter);
    void cache.invalidateQueries(filter);
  }, [cache, contactOwnerKey, scope, tenantId, scopeId]);
  useEffect(() => {
    if (denied) cache.removeQueries(buyerTimelinePagesFilter(scope, tenantId, scopeId));
  }, [cache, denied, scope, tenantId, scopeId]);
  const currentConfirmation = useCallback((revision: string) => {
    const filter = actions.buyerTimelineRevisionFilter(scope, tenantId, scopeId, null);
    const confirmation = cache.getQueryData<BuyerTimelineConfirmation>(filter.queryKey);
    return confirmation?.revision === revision && confirmation.contactOwnerKey === contactOwnerKey ? confirmation : undefined;
  }, [cache, contactOwnerKey, scope, tenantId, scopeId]);
  const replaceRevision = useCallback((previous: string, next: string) => {
    const confirmation = currentConfirmation(previous);
    if (next === previous || confirmation === undefined || denied) return;
    const filter = actions.buyerTimelineRevisionFilter(scope, tenantId, scopeId, null);
    void cache.cancelQueries(filter);
    cache.setQueryData(filter.queryKey, { ...confirmation, revision: next });
  }, [cache, currentConfirmation, denied, scope, tenantId, scopeId]);
  useEffect(() => {
    if (nextRevision !== null && initial.data !== undefined) replaceRevision(initial.data.revision, nextRevision);
  }, [initial.data, nextRevision, replaceRevision]);
  const loading = initial.isPending || nextRevision !== null || (confirming && (!initial.isError || initial.isFetching));
  const unavailable = denied || (confirming && initial.isError) || (initial.data === undefined && initial.isError);
  return <SectionCard title={t.title}>
    {loading ? <Typography role="status">{t.loading}</Typography>
      : unavailable ? <Alert severity="error" action={<Button onClick={() => void initial.refetch()}>{t.retry}</Button>}>{t.error}</Alert> : null}
    {initial.data !== undefined ? <TimelinePages key={JSON.stringify([scope, tenantId, scopeId])} revision={initial.data.revision} canWrite={canWrite}
      visible={!loading && !unavailable} refreshing={initial.isFetching} onAccessRefused={() => setRefused(initial.data)}
      replaceRevision={replaceRevision} isCurrentRevision={(revision) => currentConfirmation(revision) !== undefined}
      scope={scope} tenantId={tenantId} scopeId={scopeId} /> : null}
  </SectionCard>;
};
