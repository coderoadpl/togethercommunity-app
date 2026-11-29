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

const TimelinePages = ({ scope, tenantId, scopeId, canWrite, firstRevision }: TimelineProps & { firstRevision: string }) => {
  const t = useTranslations().buyerTimeline;
  const cache = useQueryClient();
  const [replacement, setReplacement] = useState<string | null>(null);
  const revision = replacement ?? firstRevision;
  const timeline = useInfiniteQuery(actions.buyerTimeline(scope, tenantId, scopeId, revision));
  const nextRevision = timelineReplacementRevision(timeline.error);
  useEffect(() => {
    if (nextRevision === null) return;
    cache.removeQueries(actions.buyerTimelineRevisionFilter(scope, tenantId, scopeId, revision));
    setReplacement(nextRevision);
  }, [cache, nextRevision, scope, tenantId, scopeId, revision]);
  if (timeline.isPending || nextRevision !== null) return <Typography role="status">{t.loading}</Typography>;
  if (timeline.isError) return <Alert severity="error" action={<Button onClick={() => void timeline.refetch()}>{t.retry}</Button>}>{t.error}</Alert>;
  const entries = timeline.data.pages.flatMap((page) => page.entries);
  return <>
    {canWrite === true ? <BuyerNoteComposer key={revision} scope={scope} scopeId={scopeId} revision={revision}
      onSaved={() => { void timeline.refetch(); }} onRevisionChanged={(newRevision) => {
        cache.removeQueries(actions.buyerTimelineRevisionFilter(scope, tenantId, scopeId, revision));
        setReplacement(newRevision);
      }} /> : null}
    {timeline.data.pages[0]?.hasHiddenContactHistory ? <Alert severity="info">{t.hidden}</Alert> : null}
    {entries.length === 0 ? <Typography color="text.secondary">{t.empty}</Typography>
      : <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0 }}>{entries.map((entry) => <TimelineEntry key={JSON.stringify([entry.author === 'automatic', entry.id])} entry={entry} />)}</Box>}
    {timeline.hasNextPage ? <Button disabled={timeline.isFetching} onClick={() => void timeline.fetchNextPage()}>{t.loadMore}</Button> : null}
  </>;
};

export const BuyerTimeline = ({ scope, tenantId, scopeId, canWrite = false }: TimelineProps) => {
  const t = useTranslations().buyerTimeline;
  const initial = useQuery(actions.initialBuyerTimeline(scope, tenantId, scopeId));
  return <SectionCard title={t.title}>
    {initial.isPending || initial.isFetching ? <Typography role="status">{t.loading}</Typography>
      : initial.isError ? <Alert severity="error" action={<Button onClick={() => void initial.refetch()}>{t.retry}</Button>}>{t.error}</Alert>
        : <TimelinePages key={initial.data} firstRevision={initial.data} canWrite={canWrite} scope={scope} tenantId={tenantId} scopeId={scopeId} />}
  </SectionCard>;
};
