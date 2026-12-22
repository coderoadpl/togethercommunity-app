import { useState } from 'react';
import { Alert, Button, Checkbox, Chip, FormControl, FormControlLabel, FormLabel, OutlinedInput, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { actions } from '../../../api.js';
import { SectionCard, StatusView } from '../../../components/layout/index.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatDateTime } from '../../../lib/format.js';

type Pending = 'mark_not_sent' | 'retry' | null;

export const CampaignUncertainCard = ({ campaignId }: { campaignId: string }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const queryClient = useQueryClient();
  const summary = useQuery(actions.marketingCampaignUncertain(campaignId));
  const [pending, setPending] = useState<Pending>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [typedCount, setTypedCount] = useState('');
  const close = () => {
    setPending(null);
    setAcknowledged(false);
    setTypedCount('');
  };
  const resolve = useMutation({
    ...actions.resolveMarketingCampaignUncertain,
    onSuccess: async () => {
      close();
      await queryClient.invalidateQueries(actions.marketingInvalidates());
    },
    onError: async () => {
      await summary.refetch();
    },
  });
  const copy = t.marketing.uncertain;

  if (summary.isPending) return <SectionCard title={copy.title}><StatusView surface={false} state={{ kind: 'loading', label: copy.loading }} /></SectionCard>;
  if (summary.isError) {
    return (
      <SectionCard title={copy.title}>
        <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(summary.error, t), retry: { label: t.common.retry, onRetry: () => void summary.refetch() } }} />
      </SectionCard>
    );
  }

  const data = summary.data;
  if (data.open === 0 && data.closed === 0) return null;
  const retryBlocked = data.retry.blockedBy;
  const retryCount = data.retry.eligible;
  const retryConfirmable = acknowledged && typedCount.trim() === String(retryCount);

  return (
    <SectionCard title={copy.title} description={copy.description} data-testid="campaign-uncertain-card">
      <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ flexWrap: 'wrap' }}>
        <Chip color={data.open > 0 ? 'warning' : 'default'} label={copy.openCount({ count: data.open })} />
        <Chip variant="outlined" label={copy.closedCount({ count: data.closed })} />
      </Stack>
      {data.autoCloseAt === null ? null : <Typography variant="body2">{copy.autoCloseAt({ date: formatDateTime(data.autoCloseAt, language) })}</Typography>}
      {Object.keys(data.byCause).length === 0 ? null : (
        <Stack useFlexGap spacing="0.4rem">
          <Typography variant="body2" color="text.secondary">{copy.causesLabel}</Typography>
          <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ flexWrap: 'wrap' }}>
            {Object.entries(data.byCause).map(([cause, count]) => <Chip key={cause} size="small" variant="outlined" label={`${copy.cause(cause)}: ${count}`} />)}
          </Stack>
        </Stack>
      )}
      <Typography variant="body2" data-testid="campaign-uncertain-feedback">
        {data.feedback.subscriptionConfirmed ? copy.feedbackConfirmed : copy.feedbackUnconfirmed}
        {' · '}
        {copy.feedbackBacklog({ backlog: data.feedback.backlog, deadLetters: data.feedback.deadLetters })}
      </Typography>
      {data.open === 0 ? null : (
        <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="0.75rem" sx={{ alignItems: { sm: 'center' } }}>
          <Button variant="outlined" disabled={resolve.isPending} onClick={() => setPending('mark_not_sent')}>{copy.markNotSent}</Button>
          <Button variant="outlined" color="warning" disabled={retryBlocked !== null || resolve.isPending} onClick={() => setPending('retry')}>{copy.retry}</Button>
        </Stack>
      )}
      {data.open > 0 && retryBlocked !== null ? (
        <Alert severity="info" data-testid="campaign-uncertain-retry-blocked">
          {copy.blockedBy[retryBlocked]}
          {retryBlocked === 'quarantine' && data.retry.availableAt !== null ? ` ${copy.retryAvailableAt({ date: formatDateTime(data.retry.availableAt, language) })}` : null}
        </Alert>
      ) : null}
      {resolve.isSuccess ? <Alert severity="success">{copy.resolved(resolve.data)}</Alert> : null}
      <ConfirmDialog
        open={pending === 'mark_not_sent'}
        title={copy.markNotSentTitle}
        body={(
          <>
            <Typography>{copy.markNotSentBody({ count: data.open })}</Typography>
            {resolve.isError ? <Alert severity="error">{localizePanelError(resolve.error, t)}</Alert> : null}
          </>
        )}
        confirmLabel={copy.markNotSent}
        cancelLabel={t.common.cancel}
        confirmColor="primary"
        pending={resolve.isPending}
        onClose={close}
        onConfirm={() => resolve.mutate({ campaignId, action: 'mark_not_sent', expectedCount: data.open })}
        confirmTestId="campaign-uncertain-mark-confirm"
      />
      <ConfirmDialog
        open={pending === 'retry'}
        title={copy.retryTitle}
        body={(
          <Stack useFlexGap spacing="1rem">
            <Alert severity="warning">{copy.retryBody({ count: retryCount })}</Alert>
            <FormControlLabel
              control={<Checkbox checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />}
              label={copy.acknowledgeDuplicateRisk}
            />
            <FormControl fullWidth>
              <FormLabel htmlFor="campaign-uncertain-retry-count">{copy.typeCount({ count: retryCount })}</FormLabel>
              <OutlinedInput id="campaign-uncertain-retry-count" inputMode="numeric" value={typedCount} onChange={(event) => setTypedCount(event.target.value)} />
            </FormControl>
            {resolve.isError ? <Alert severity="error">{localizePanelError(resolve.error, t)}</Alert> : null}
          </Stack>
        )}
        confirmLabel={copy.retryConfirm}
        cancelLabel={t.common.cancel}
        confirmColor="warning"
        confirmDisabled={!retryConfirmable}
        pending={resolve.isPending}
        onClose={close}
        onConfirm={() => resolve.mutate({ campaignId, action: 'retry', expectedCount: retryCount, acknowledgeDuplicateRisk: true })}
        confirmTestId="campaign-uncertain-retry-confirm"
      />
    </SectionCard>
  );
};
