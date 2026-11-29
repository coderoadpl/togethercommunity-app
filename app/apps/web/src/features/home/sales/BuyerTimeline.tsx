import { Alert, Box, Button, Chip, Stack, Typography } from '@mui/material';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { timelineReplacementRevision, type BuyerTimelineScope } from '#core/client/index.js';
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
  replaceRevision: (previous: string, next: string) => void;
  isCurrentRevision: (revision: string) => boolean;
};

const TimelinePages = ({ scope, tenantId, scopeId, canWrite, revision, replaceRevision, isCurrentRevision }: TimelinePagesProps) => {
  const t = useTranslations().buyerTimeline;
  const cache = useQueryClient();
  const [previousRevision, setPreviousRevision] = useState(revision);
  const [ownerChanged, setOwnerChanged] = useState(false);
  const timeline = useInfiniteQuery(actions.buyerTimeline(scope, tenantId, scopeId, revision));
  const nextRevision = timelineReplacementRevision(timeline.error);
  useEffect(() => {
    if (previousRevision === revision) return;
    cache.removeQueries(actions.buyerTimelineRevisionFilter(scope, tenantId, scopeId, previousRevision));
    setPreviousRevision(revision);
    setOwnerChanged(true);
  }, [cache, previousRevision, revision, scope, tenantId, scopeId]);
  useEffect(() => {
    if (nextRevision !== null) replaceRevision(revision, nextRevision);
  }, [nextRevision, replaceRevision, revision]);
  return <>
    {ownerChanged ? <Alert severity="warning">{t.ownerChanged}</Alert> : null}
    {nextRevision !== null || timeline.isPending ? <Typography role="status">{t.loading}</Typography>
      : timeline.isError ? <Alert severity="error" action={<Button onClick={() => void timeline.refetch()}>{t.retry}</Button>}>{t.error}</Alert>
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
          {timeline.hasNextPage ? <Button disabled={timeline.isFetching} onClick={() => void timeline.fetchNextPage()}>{t.loadMore}</Button> : null}
        </>}
  </>;
};

export const BuyerTimeline = ({ scope, tenantId, scopeId, canWrite = false }: TimelineProps) => {
  const t = useTranslations().buyerTimeline;
  const cache = useQueryClient();
  const options = actions.initialBuyerTimeline(scope, tenantId, scopeId);
  const initial = useQuery(options);
  const isCurrentRevision = (revision: string) => cache.getQueryData(options.queryKey) === revision;
  const replaceRevision = (previous: string, next: string) => {
    if (next === previous || !isCurrentRevision(previous)) return;
    void cache.cancelQueries(actions.buyerTimelineRevisionFilter(scope, tenantId, scopeId, null));
    cache.setQueryData(options.queryKey, next);
  };
  return <SectionCard title={t.title}>
    {initial.isPending ? <Typography role="status">{t.loading}</Typography>
      : initial.data === undefined ? <Alert severity="error" action={<Button onClick={() => void initial.refetch()}>{t.retry}</Button>}>{t.error}</Alert>
        : <TimelinePages key={JSON.stringify([scope, tenantId, scopeId])} revision={initial.data} canWrite={canWrite}
          replaceRevision={replaceRevision} isCurrentRevision={isCurrentRevision} scope={scope} tenantId={tenantId} scopeId={scopeId} />}
  </SectionCard>;
};
