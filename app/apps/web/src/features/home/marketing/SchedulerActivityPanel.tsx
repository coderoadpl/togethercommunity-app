import { useState } from 'react';
import {
  Box,
  Button,
  Chip,
  FormControl,
  FormControlLabel,
  InputLabel,
  LinearProgress,
  MenuItem,
  Select,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useParams } from '@tanstack/react-router';

import { ApiError } from '#core/client/index.js';
import type { SchedulerRunKind, SchedulerRunStatus } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { ListSection, PanelPage, ResponsiveTable, SectionCard, StatusView } from '../../../components/layout/index.js';
import { localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { PanelBackLink } from '../PanelBackLink.js';
import { SchedulerActivitySummary, SchedulerRunStatusChip } from './SchedulerActivitySummary.js';
import { CampaignStatusChip } from './MarketingSummaryRow.js';

const PAGE_SIZES = [10, 25, 50, 100];

const isRunKind = (value: string): value is SchedulerRunKind =>
  value === 'marketing_tick' || value === 'marketing_maintenance' || value === 'outbox_dispatch' || value === 'consent_evidence_purge';

const isRunStatus = (value: string): value is SchedulerRunStatus =>
  value === 'running' || value === 'completed' || value === 'failed';

const SCHEDULER_LOCALES: Record<string, string> = { pl: 'pl-PL', en: 'en-GB' };

const schedulerLocaleFor = (language: string): string => SCHEDULER_LOCALES[language] ?? language;

export const formatSchedulerDateTime = (value: string, language: string): string =>
  new Intl.DateTimeFormat(schedulerLocaleFor(language), { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));

export const formatSchedulerDuration = (durationMs: number, language: string): string => {
  const numberFormat = new Intl.NumberFormat(schedulerLocaleFor(language), { maximumFractionDigits: 1 });
  if (durationMs < 1_000) return `${numberFormat.format(durationMs)} ms`;
  const seconds = durationMs / 1_000;
  if (seconds < 60) return `${numberFormat.format(seconds)} s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds - minutes * 60;
  if (minutes < 60) return `${numberFormat.format(minutes)} min ${numberFormat.format(remainingSeconds)} s`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes - hours * 60;
  return `${numberFormat.format(hours)} h ${numberFormat.format(remainingMinutes)} min`;
};

const failedSendsPath = (runId: string): string =>
  `/panel/marketing/sends?runId=${encodeURIComponent(runId)}&status=failed`;

const isNotFoundError = (error: unknown): boolean =>
  error instanceof ApiError && error.appError.code === 'not_found';

const isIdleCampaignRun = ({ run, tenant }: { run: { kind: SchedulerRunKind; status: SchedulerRunStatus }; tenant: { batchSize: number; sent: number; failed: number; skipped: number; errors: string[] } }): boolean =>
  run.kind === 'marketing_tick' && run.status === 'completed' && tenant.errors.length === 0 && tenant.batchSize === 0 && tenant.sent === 0 && tenant.failed === 0 && tenant.skipped === 0;

export const SchedulerActivityPanel = () => {
  const t = useTranslations();
  const { language } = useLanguage();
  const [kind, setKind] = useState<'all' | SchedulerRunKind>('all');
  const [status, setStatus] = useState<'all' | SchedulerRunStatus>('all');
  const [showIdleRuns, setShowIdleRuns] = useState(false);
  const [pageSize, setPageSize] = useState(25);
  const [cursor, setCursor] = useState<string | undefined>();
  const [previousCursors, setPreviousCursors] = useState<Array<string | undefined>>([]);
  const filters = {
    ...(kind === 'all' ? {} : { kind }),
    ...(status === 'all' ? {} : { status }),
  };
  const activity = useQuery(actions.schedulerRuns({
    ...filters,
    ...(showIdleRuns ? { includeIdle: true } : {}),
    ...(cursor === undefined ? {} : { cursor }),
    limit: pageSize,
  }));
  const campaigns = useQuery(actions.marketingCampaigns);
  const resetPagination = () => {
    setCursor(undefined);
    setPreviousCursors([]);
  };
  const allItems = activity.data?.items ?? [];
  const items = showIdleRuns ? allItems : allItems.filter((item) => !isIdleCampaignRun(item));
  const activeCampaigns = campaigns.data?.campaigns.filter((campaign) => ['running', 'scheduled', 'paused'].includes(campaign.status)) ?? [];
  const summary = activity.data?.summary;
  const lastRun = summary?.lastRun ?? null;

  return (
    <PanelPage width="studio" title={t.marketing.activity.title} description={t.marketing.activity.description}>
      {summary === undefined ? null : (
        <SchedulerActivitySummary
          runs={{ label: t.marketing.activity.runsLast24Hours, value: String(summary.runsLast24Hours) }}
          sent={{ label: t.marketing.activity.sentLast24Hours, value: String(summary.sentLast24Hours) }}
          failed={{
            label: t.marketing.activity.failedLast24Hours,
            value: String(summary.failedLast24Hours),
            count: summary.failedLast24Hours,
            to: '/panel/marketing/sends?status=failed',
          }}
          lastRun={{
            label: t.marketing.activity.lastRun,
            value: lastRun === null ? t.marketing.activity.noLastRun : formatSchedulerDateTime(lastRun.startedAt, language),
            ...(lastRun === null
              ? {}
              : { status: lastRun.status, statusLabel: t.marketing.activity.statuses[lastRun.status] }),
          }}
        />
      )}
      <SectionCard title={t.marketing.activity.campaignsInProgress}>
        {campaigns.isPending ? <StatusView surface={false} state={{ kind: 'loading', label: t.marketing.campaignsLoading }} /> : campaigns.isError ? (
          <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(campaigns.error, t), retry: { label: t.common.retry, onRetry: () => void campaigns.refetch() } }} />
        ) : activeCampaigns.length === 0 ? <Typography color="text.secondary">{t.marketing.activity.noCampaignsInProgress}</Typography> : (
          <Stack useFlexGap spacing="1rem">
            {activeCampaigns.map((campaign) => {
              if ('statisticsUnavailable' in campaign) return <Stack key={campaign.id} spacing="0.5rem"><Typography>{campaign.name}</Typography><CampaignStatusChip status={campaign.status} label={t.marketing.status[campaign.status]} /><Typography>{t.telemetryStore.unavailable}</Typography></Stack>;
              const candidates = campaign.candidateCount === 0 ? campaign.results.candidates : campaign.candidateCount;
              const progress = candidates === 0 ? 0 : Math.min(100, campaign.results.sent / candidates * 100);
              return (
                <Stack key={campaign.id} useFlexGap spacing="0.5rem">
                  <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="0.5rem" sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between' }}>
                    <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                      <Typography component="p" variant="h3">{campaign.name}</Typography>
                      <CampaignStatusChip status={campaign.status} label={t.marketing.status[campaign.status]} />
                    </Stack>
                    <Button component={Link} size="small" to={`/panel/marketing/campaigns/${encodeURIComponent(campaign.id)}`}>{t.marketing.activity.openCampaignReport}</Button>
                  </Stack>
                  <Box>
                    <LinearProgress variant="determinate" value={progress} aria-label={t.marketing.activity.campaignProgressLabel({ name: campaign.name })} />
                    <Typography variant="caption" color="text.secondary">{t.marketing.activity.campaignProgress({ sent: campaign.results.sent, candidates })}</Typography>
                  </Box>
                </Stack>
              );
            })}
          </Stack>
        )}
      </SectionCard>
      <ListSection
        data-testid="scheduler-activity-list"
        isEmpty={activity.isSuccess && allItems.length === 0 && kind === 'all' && status === 'all' && cursor === undefined}
        empty={<StatusView state={{ kind: 'empty', title: t.marketing.activity.empty }} />}
        noMatches={activity.isSuccess && items.length === 0
          ? <StatusView state={{ kind: 'empty', title: t.marketing.activity.noMatches }} />
          : undefined}
        toolbar={{
          filters: (
            <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="0.5rem">
              <FormControl size="small" sx={{ minWidth: '11rem' }}>
                <InputLabel id="scheduler-kind-label">{t.marketing.activity.runKind}</InputLabel>
                <Select
                  labelId="scheduler-kind-label"
                  label={t.marketing.activity.runKind}
                  value={kind}
                  onChange={(event) => {
                    setKind(isRunKind(event.target.value) ? event.target.value : 'all');
                    resetPagination();
                  }}
                >
                  <MenuItem value="all">{t.marketing.all}</MenuItem>
                  {(['marketing_tick', 'marketing_maintenance', 'outbox_dispatch', 'consent_evidence_purge'] as const).map((value) => (
                    <MenuItem key={value} value={value}>{t.marketing.activity.kinds[value]}</MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControl size="small" sx={{ minWidth: '10rem' }}>
                <InputLabel id="scheduler-status-label">{t.marketing.statusLabel}</InputLabel>
                <Select
                  labelId="scheduler-status-label"
                  label={t.marketing.statusLabel}
                  value={status}
                  onChange={(event) => {
                    setStatus(isRunStatus(event.target.value) ? event.target.value : 'all');
                    resetPagination();
                  }}
                >
                  <MenuItem value="all">{t.marketing.all}</MenuItem>
                  {(['running', 'completed', 'failed'] as const).map((value) => (
                    <MenuItem key={value} value={value}>{t.marketing.activity.statuses[value]}</MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControlLabel
                control={<Switch checked={showIdleRuns} onChange={(_event, checked) => setShowIdleRuns(checked)} />}
                label={t.marketing.activity.showIdleRuns}
              />
            </Stack>
          ),
        }}
        pagination={(
          <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="0.75rem" sx={{ alignItems: { sm: 'center' }, justifyContent: 'flex-end' }}>
            <FormControl size="small" sx={{ minWidth: '7rem' }}>
              <InputLabel id="scheduler-page-size-label">{t.pagination.rowsPerPage}</InputLabel>
              <Select
                labelId="scheduler-page-size-label"
                label={t.pagination.rowsPerPage}
                value={pageSize}
                onChange={(event) => {
                  setPageSize(Number(event.target.value));
                  resetPagination();
                }}
              >
                {PAGE_SIZES.map((size) => <MenuItem key={size} value={size}>{size}</MenuItem>)}
              </Select>
            </FormControl>
            <Button
              disabled={previousCursors.length === 0}
              onClick={() => {
                setCursor(previousCursors.at(-1));
                setPreviousCursors(previousCursors.slice(0, -1));
              }}
            >
              {t.pagination.previousPage}
            </Button>
            <Button
              disabled={activity.data?.nextCursor === null || activity.data?.nextCursor === undefined}
              onClick={() => {
                setPreviousCursors((history) => [...history, cursor]);
                setCursor(activity.data?.nextCursor ?? undefined);
              }}
            >
              {t.pagination.nextPage}
            </Button>
          </Stack>
        )}
      >
        {activity.isPending ? (
          <StatusView state={{ kind: 'loading', label: t.marketing.activity.loading }} />
        ) : activity.isError ? (
          <StatusView state={{ kind: 'error', message: localizePanelError(activity.error, t), retry: { label: t.common.retry, onRetry: () => void activity.refetch() } }} />
        ) : (
          <ResponsiveTable>
            <Table size="small" aria-label={t.marketing.activity.title}>
              <TableHead>
                <TableRow>
                  <TableCell>{t.marketing.activity.runKind}</TableCell>
                  <TableCell>{t.marketing.activity.trigger}</TableCell>
                  <TableCell>{t.marketing.activity.started}</TableCell>
                  <TableCell>{t.marketing.activity.duration}</TableCell>
                  <TableCell>{t.marketing.activity.tenantCounts}</TableCell>
                  <TableCell>{t.marketing.statusLabel}</TableCell>
                  <TableCell />
                </TableRow>
              </TableHead>
              <TableBody>
                {items.map(({ run, tenant }) => (
                  <TableRow key={run.id} data-testid="scheduler-activity-row">
                    <TableCell><Chip size="small" variant="outlined" label={t.marketing.activity.kinds[run.kind]} /></TableCell>
                    <TableCell>{t.marketing.activity.triggers[run.trigger]}</TableCell>
                    <TableCell>{formatSchedulerDateTime(run.startedAt, language)}</TableCell>
                    <TableCell>{run.durationMs === null ? '—' : formatSchedulerDuration(run.durationMs, language)}</TableCell>
                    <TableCell>{run.kind === 'consent_evidence_purge'
                      ? t.marketing.activity.purgeCount({ purged: tenant.purged ?? 0 })
                      : t.marketing.activity.counts(tenant)}</TableCell>
                    <TableCell>
                      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                        <SchedulerRunStatusChip status={run.status} label={t.marketing.activity.statuses[run.status]} />
                        {run.idle ? <Chip size="small" variant="outlined" label={t.marketing.activity.idle} /> : null}
                      </Stack>
                    </TableCell>
                    <TableCell align="right">
                      <Button component={Link} size="small" to={`/panel/marketing/activity/${encodeURIComponent(run.id)}`}>
                        {t.marketing.activity.details}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </ResponsiveTable>
        )}
      </ListSection>
    </PanelPage>
  );
};

export const SchedulerActivityDetailPage = () => {
  const t = useTranslations();
  const { language } = useLanguage();
  const runId = useParams({ strict: false }).runId;
  const detail = useQuery({
    ...actions.schedulerRun(runId ?? ''),
    enabled: runId !== undefined,
  });

  if (runId === undefined) return <Navigate to="/panel/marketing/activity" />;
  const detailTitle = t.marketing.activity.detailTitle({ runId });
  if (detail.isPending) {
    return <PanelPage title={detailTitle} state={{ kind: 'loading', label: t.marketing.activity.loading }} />;
  }
  if (detail.isError) {
    if (isNotFoundError(detail.error)) {
      return (
        <PanelPage title={detailTitle} backTo={<PanelBackLink to="/panel/marketing/activity">{t.marketing.activity.allRuns}</PanelBackLink>}>
          <StatusView
            state={{
              kind: 'empty',
              title: t.marketing.activity.runNotFoundTitle,
              body: t.marketing.activity.runNotFoundBody,
              action: (
                <Button component={Link} variant="outlined" to="/panel/marketing/activity">
                  {t.marketing.activity.backToRuns}
                </Button>
              ),
            }}
          />
        </PanelPage>
      );
    }
    return <PanelPage title={detailTitle}><StatusView state={{ kind: 'error', message: localizePanelError(detail.error, t), retry: { label: t.common.retry, onRetry: () => void detail.refetch() } }} /></PanelPage>;
  }

  const { run, tenant } = detail.data;
  return (
    <PanelPage
      title={t.marketing.activity.kinds[run.kind]}
      backTo={<PanelBackLink to="/panel/marketing/activity">{t.marketing.activity.allRuns}</PanelBackLink>}
      action={<SchedulerRunStatusChip status={run.status} label={t.marketing.activity.statuses[run.status]} />}
    >
      <SectionCard title={t.marketing.activity.details}>
        <Stack component="dl" useFlexGap spacing="0.75rem" sx={{ m: 0 }}>
          {[
            [t.marketing.activity.runId, run.id],
            [t.marketing.activity.trigger, t.marketing.activity.triggers[run.trigger]],
            [t.marketing.activity.started, formatSchedulerDateTime(run.startedAt, language)],
            [
              t.marketing.activity.finished,
              run.finishedAt === null ? '—' : formatSchedulerDateTime(run.finishedAt, language),
            ],
            [t.marketing.activity.duration, run.durationMs === null ? '—' : formatSchedulerDuration(run.durationMs, language)],
            ...(run.error === null ? [] : [[t.marketing.activity.runError, run.error]]),
          ].map(([label, value]) => (
            <Stack key={label} direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="0.25rem">
              <Typography component="dt" variant="body2" color="text.secondary" sx={{ minWidth: { sm: '11rem' } }}>{label}</Typography>
              <Typography component="dd" variant="body2" sx={{ m: 0 }}>{value}</Typography>
            </Stack>
          ))}
        </Stack>
      </SectionCard>
      <SectionCard title={t.marketing.activity.breakdown}>
        <Stack component="dl" useFlexGap spacing="0.75rem" sx={{ m: 0 }}>
          {(run.kind === 'consent_evidence_purge'
            ? [[t.marketing.activity.evidencePurged, String(tenant.purged ?? 0)]]
            : [
                [t.marketing.activity.campaignsTouched, String(tenant.campaignsTouched)],
                [t.marketing.activity.batchSize, String(tenant.batchSize)],
                [t.marketing.activity.tenantCounts, t.marketing.activity.counts(tenant)],
                [t.marketing.activity.budget, t.marketing.activity.budgetUsage({ computed: tenant.budgetComputed, used: tenant.budgetUsed })],
              ]).map(([label, value]) => (
            <Stack key={label} direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="0.25rem">
              <Typography component="dt" variant="body2" color="text.secondary" sx={{ minWidth: { sm: '11rem' } }}>{label}</Typography>
              <Typography component="dd" variant="body2" sx={{ m: 0 }}>{value}</Typography>
            </Stack>
          ))}
        </Stack>
        <Typography variant="h3" sx={{ mt: '1.25rem', mb: '0.5rem' }}>{t.marketing.activity.errors}</Typography>
        {tenant.errors.length > 0
          ? (
            <Stack component="ul" useFlexGap spacing="0.35rem" sx={{ m: 0, pl: '1.25rem' }}>
              {tenant.errors.map((error, index) => <Typography component="li" key={`${String(index)}:${error}`}>{error}</Typography>)}
            </Stack>
          )
          : tenant.failed > 0
            ? (
              <Stack useFlexGap spacing="0.75rem" sx={{ alignItems: 'flex-start' }}>
                <Typography color="text.secondary">{t.marketing.activity.failedWithoutRecordedErrors}</Typography>
                <Button component={Link} variant="outlined" to={failedSendsPath(run.id)}>
                  {t.marketing.activity.viewFailedSends}
                </Button>
              </Stack>
            )
            : <Typography color="text.secondary">{t.marketing.activity.noErrors}</Typography>}
      </SectionCard>
      {run.kind === 'consent_evidence_purge' ? null : (
        <Button component={Link} variant="outlined" to={`/panel/marketing/sends?runId=${encodeURIComponent(run.id)}`}>
          {t.marketing.activity.viewSends}
        </Button>
      )}
    </PanelPage>
  );
};
