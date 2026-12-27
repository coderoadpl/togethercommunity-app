import { useState, type ReactNode } from 'react';
import { Alert, Button, MenuItem, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { consumerSalesQuerySchema, consumerSalesRefusalSchema, SALES_LINK_TIME_ZONE } from '#core/domain/index.js';
import type { ConsumerSalesQuery, ConsumerSalesSummary } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { ResponsiveTable, SectionCard, StatusView } from '../../../components/layout/index.js';
import { errorDetailsOf, localizePanelError, reasonOf, useLanguage, useTranslations, type Messages } from '../../../i18n/index.js';
import { formatDateTime, formatPrice } from '../../../lib/format.js';

type PeriodPreset = 'previous' | 'current' | 'custom';

const calendarDayInTimeZone = (value: Date): string => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    day: '2-digit',
    month: '2-digit',
    timeZone: SALES_LINK_TIME_ZONE,
    year: 'numeric',
  }).formatToParts(value);
  const year = parts.find((part) => part.type === 'year')?.value ?? '';
  const month = parts.find((part) => part.type === 'month')?.value ?? '';
  const day = parts.find((part) => part.type === 'day')?.value ?? '';
  return `${year}-${month}-${day}`;
};

const shiftMonth = (month: string, offset: number): string => {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
};

const currentMonth = (): string => calendarDayInTimeZone(new Date()).slice(0, 7);
const previousMonth = (): string => shiftMonth(currentMonth(), -1);

const monthRange = (month: string): ConsumerSalesQuery | null => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const first = new Date(`${month}-01T00:00:00Z`);
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
  return consumerSalesQuerySchema.safeParse({ from: `${month}-01`, to: last.toISOString().slice(0, 10) }).data ?? null;
};

const customRange = (from: string, to: string): ConsumerSalesQuery | null =>
  consumerSalesQuerySchema.safeParse({ from, to }).data ?? null;

const presetValue = (value: string): PeriodPreset | null =>
  value === 'previous' || value === 'current' || value === 'custom' ? value : null;

const periodRange = (preset: PeriodPreset | null, from: string, to: string): ConsumerSalesQuery | null => {
  if (preset === null) return null;
  if (preset === 'previous') return monthRange(previousMonth());
  if (preset === 'current') return monthRange(currentMonth());
  return customRange(from, to);
};

const emptySummary = (summary: ConsumerSalesSummary): boolean => summary.totals.lineCount === 0
  && summary.refundsNeedingManualAllocation.rows.length === 0
  && summary.foreignOrders.length === 0
  && summary.crossBorderOrders.length === 0
  && summary.refundsToReconcile.length === 0
  && summary.ordersNeedingManualHandling.length === 0;

const localizeConsumerSalesError = (error: unknown, t: Messages): string => {
  if (reasonOf(error) === 'report_version_unavailable') return t.sales.consumerSalesUpdating;
  const refusal = consumerSalesRefusalSchema.safeParse(errorDetailsOf(error));
  if (!refusal.success) return localizePanelError(error, t);
  return `${t.sales.consumerSalesRefusals[refusal.data.reason]} ${t.sales.consumerSalesRefusalOrders({ orderIds: refusal.data.orderIds.join(', ') })}`;
};

const OrderLink = ({ id }: { id: string }) => <a href={`/panel/sales/${encodeURIComponent(id)}`}>{id}</a>;

const SectionTable = ({ title, hint, headers, rows }: {
  title: string;
  hint: string;
  headers: string[];
  rows: { key: string; cells: ReactNode[] }[];
}) => rows.length === 0 ? null : <Stack spacing={1}>
  <Typography variant="h6">{title}</Typography>
  <Typography variant="body2">{hint}</Typography>
  <ResponsiveTable><Table aria-label={title}>
    <TableHead><TableRow>{headers.map((header) => <TableCell key={header}>{header}</TableCell>)}</TableRow></TableHead>
    <TableBody>{rows.map((row) => <TableRow key={row.key}>{row.cells.map((cell, index) => <TableCell key={headers[index] ?? index}>{cell}</TableCell>)}</TableRow>)}</TableBody>
  </Table></ResponsiveTable>
</Stack>;

const vatRateLabel = (rate: ConsumerSalesSummary['rates'][number]['rate'], exemptLabel: string): string => rate === 'exempt' ? exemptLabel : `${rate}%`;

const SummarySections = ({ data, language, t }: { data: ConsumerSalesSummary; language: string; t: Messages }) => <>
  <SectionTable
    title={t.sales.consumerSalesManualRefunds}
    hint={t.sales.consumerSalesManualRefundsRowsHint}
    headers={[t.sales.consumerSalesOrders, t.sales.consumerSalesRefundDate, t.sales.consumerSalesGross, t.sales.consumerSalesPossibleRates]}
    rows={data.refundsNeedingManualAllocation.rows.map((row, index) => ({
      key: `${row.orderId}-${row.refundDate}-${index}`,
      cells: [<OrderLink key="order" id={row.orderId} />, row.refundDate, formatPrice(row.refundedGrossCents, data.currency, language), row.rates.map((rate) => vatRateLabel(rate, t.sales.consumerSalesExempt)).join(', ')],
    }))}
  />
  <SectionTable
    title={t.sales.consumerSalesReconcileTitle}
    hint={t.sales.consumerSalesReconcileHint}
    headers={[t.sales.consumerSalesOrders, t.sales.consumerSalesPaidDate, t.sales.consumerSalesAmountPaid, t.sales.consumerSalesRecordedRefunds, t.sales.consumerSalesUnrecordedRefunds, t.sales.consumerSalesForeignReason]}
    rows={data.refundsToReconcile.map((row) => ({
      key: row.orderId,
      cells: [
        <OrderLink key="order" id={row.orderId} />,
        row.paidDate,
        formatPrice(row.paidGrossCents, row.currency, language),
        formatPrice(row.recordedRefundCents, row.currency, language),
        row.unrecordedRefundCents === null ? t.sales.consumerSalesUnknownAmount : formatPrice(row.unrecordedRefundCents, row.currency, language),
        t.sales.consumerSalesReconcileReasons[row.reason],
      ],
    }))}
  />
  <SectionTable
    title={t.sales.consumerSalesManualHandlingTitle}
    hint={t.sales.consumerSalesManualHandlingHint}
    headers={[t.sales.consumerSalesOrders, t.sales.consumerSalesPaidDate, t.sales.consumerSalesAmountPaid, t.sales.consumerSalesLineTotal, t.sales.consumerSalesRefundedInPeriod]}
    rows={data.ordersNeedingManualHandling.map((row) => ({
      key: row.orderId,
      cells: [
        <OrderLink key="order" id={row.orderId} />,
        row.paidDate,
        formatPrice(row.paidGrossCents, data.currency, language),
        formatPrice(row.lineGrossCents, data.currency, language),
        formatPrice(row.refundedInPeriodCents, data.currency, language),
      ],
    }))}
  />
  <SectionTable
    title={t.sales.consumerSalesForeignTitle}
    hint={t.sales.consumerSalesForeignHint}
    headers={[t.sales.consumerSalesOrders, t.sales.consumerSalesPaidDate, t.sales.consumerSalesGross, t.sales.consumerSalesForeignReason]}
    rows={data.foreignOrders.map((order) => ({
      key: order.orderId,
      cells: [<OrderLink key="order" id={order.orderId} />, order.paidDate, formatPrice(order.grossCents, order.currency, language), order.reasons.map((reason) => t.sales.consumerSalesForeignReasons[reason]).join(', ')],
    }))}
  />
  <SectionTable
    title={t.sales.consumerSalesCrossBorderTitle}
    hint={t.sales.consumerSalesCrossBorderHint}
    headers={[t.sales.consumerSalesOrders, t.sales.consumerSalesPaidDate, t.sales.status, t.sales.consumerSalesGross]}
    rows={data.crossBorderOrders.map((order) => ({
      key: order.orderId,
      cells: [<OrderLink key="order" id={order.orderId} />, order.paidDate, t.sales[order.status], formatPrice(order.grossCents, order.currency, language)],
    }))}
  />
</>;

const OrderNumbers = ({ ids, label }: { ids: string[]; label: string }) => ids.length === 0 ? null : <Stack spacing={0.25}>
  <Typography variant="caption" color="text.secondary">{label}</Typography>
  <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
    {ids.map((id) => <OrderLink key={id} id={id} />)}
  </Stack>
</Stack>;

const SummaryTable = ({ data, language, manualLabel, manualHint, exemptLabel, totalLabel, rateLabel, ordersLabel, linesLabel, netLabel, vatLabel, grossLabel, orderNumbersLabel }: {
  data: ConsumerSalesSummary;
  language: string;
  manualLabel: string;
  manualHint: string;
  exemptLabel: string;
  totalLabel: string;
  rateLabel: string;
  ordersLabel: string;
  linesLabel: string;
  netLabel: string;
  vatLabel: string;
  grossLabel: string;
  orderNumbersLabel: string;
}) => <ResponsiveTable><Table aria-label={totalLabel}>
  <TableHead><TableRow>{[rateLabel, ordersLabel, linesLabel, netLabel, vatLabel, grossLabel].map((label) => <TableCell key={label}>{label}</TableCell>)}</TableRow></TableHead>
  <TableBody>{[...data.rates.map((row) => ({ ...row, label: vatRateLabel(row.rate, exemptLabel), isTotal: false })), { ...data.totals, label: totalLabel, orderIds: [], isTotal: true }].map((row) => <TableRow key={row.label}>
    <TableCell>{row.label}</TableCell>
    <TableCell>{row.orderCount}{row.isTotal ? null : <OrderNumbers ids={row.orderIds} label={orderNumbersLabel} />}</TableCell>
    <TableCell>{row.lineCount}</TableCell>
    <TableCell>{formatPrice(row.netCents, data.currency, language)}</TableCell>
    <TableCell>{formatPrice(row.vatCents, data.currency, language)}</TableCell>
    <TableCell>{formatPrice(row.grossCents, data.currency, language)}{row.isTotal ? <Typography variant="caption" sx={{ display: 'block' }} color="text.secondary">{manualLabel}: {manualHint}</Typography> : null}</TableCell>
  </TableRow>)}</TableBody>
</Table></ResponsiveTable>;

export const ConsumerSalesCard = () => {
  const t = useTranslations();
  const { language } = useLanguage();
  const queryClient = useQueryClient();
  const [preset, setPreset] = useState<PeriodPreset | null>(null);
  const [draftFrom, setDraftFrom] = useState('');
  const [draftTo, setDraftTo] = useState('');
  const [submittedRange, setSubmittedRange] = useState<ConsumerSalesQuery | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const draftRange = periodRange(preset, draftFrom, draftTo);
  const summary = useQuery({ ...actions.consumerSalesSummary(submittedRange ?? { from: '', to: '' }), enabled: submittedRange !== null });
  const download = async () => {
    if (submittedRange === null) return;
    setDownloading(true);
    setExportError(null);
    try {
      const file = await queryClient.fetchQuery(actions.consumerSalesExport(submittedRange));
      const url = URL.createObjectURL(new Blob([file.content], { type: file.mimeType }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.filename;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(localizeConsumerSalesError(error, t));
    } finally {
      setDownloading(false);
    }
  };
  const data = summary.isError ? undefined : summary.data;
  const manualRefunds = data?.refundsNeedingManualAllocation;
  const manualHint = manualRefunds === undefined || data === undefined ? t.sales.consumerSalesNoRows : t.sales.consumerSalesManualRefundsHint({ count: manualRefunds.count, gross: formatPrice(manualRefunds.grossCents, data.currency, language) });
  return <SectionCard title={t.sales.consumerSalesTitle} data-testid="consumer-sales-card">
    <Stack spacing={2}>
      <Typography>{t.sales.consumerSalesHint}</Typography>
      <Typography variant="caption">{t.sales.consumerSalesTimezone}: {SALES_LINK_TIME_ZONE}</Typography>
      <Stack component="form" direction={{ xs: 'column', sm: 'row' }} spacing={2} onSubmit={(event) => {
        event.preventDefault();
        if (draftRange === null) return;
        setExportError(null);
        if (submittedRange?.from === draftRange.from && submittedRange.to === draftRange.to) void summary.refetch();
        else setSubmittedRange(draftRange);
      }}>
        <TextField select label={t.sales.consumerSalesPreset} value={preset ?? ''} onChange={(event) => {
          const nextPreset = presetValue(event.target.value);
          if (nextPreset === null) return;
          setPreset(nextPreset);
          const nextRange = periodRange(nextPreset, draftFrom, draftTo);
          if (nextPreset !== 'custom' && nextRange !== null) {
            setDraftFrom(nextRange.from);
            setDraftTo(nextRange.to);
          }
        }}>
          <MenuItem value="previous">{t.sales.consumerSalesPreviousMonth}</MenuItem>
          <MenuItem value="current">{t.sales.consumerSalesCurrentMonth}</MenuItem>
          <MenuItem value="custom">{t.sales.consumerSalesCustomRange}</MenuItem>
        </TextField>
        <TextField type="date" label={t.sales.consumerSalesFrom} value={draftFrom} onChange={(event) => setDraftFrom(event.target.value)} disabled={preset !== 'custom'} slotProps={{ inputLabel: { shrink: true } }} />
        <TextField type="date" label={t.sales.consumerSalesTo} value={draftTo} onChange={(event) => setDraftTo(event.target.value)} disabled={preset !== 'custom'} slotProps={{ inputLabel: { shrink: true } }} />
        <Button type="submit" disabled={draftRange === null || summary.isFetching}>{preset === 'custom' ? t.sales.consumerSalesLoadRange : t.sales.consumerSalesLoad}</Button>
        <Button disabled={submittedRange === null || submittedRange.from !== draftRange?.from || submittedRange.to !== draftRange?.to || summary.isPending || summary.isFetching || summary.isError || downloading} onClick={() => void download()}>{t.sales.consumerSalesDownload}</Button>
      </Stack>
      {submittedRange === null ? <Typography color="text.secondary">{t.sales.consumerSalesChooseMonth}</Typography> : <>
        <Typography data-testid="consumer-sales-range">{t.sales.consumerSalesRange({ from: submittedRange.from, to: submittedRange.to })}</Typography>
        {summary.isPending ? <StatusView state={{ kind: 'loading', label: t.sales.loading }} /> : summary.isError ? <StatusView state={{ kind: 'error', message: localizeConsumerSalesError(summary.error, t), retry: { label: t.common.retry, onRetry: () => void summary.refetch() } }} /> : null}
      </>}
      {submittedRange !== null && data !== undefined ? <>
        <Typography variant="caption">{t.sales.consumerSalesGeneratedAt}: {formatDateTime(data.generatedAt, language, data.timezone)}</Typography>
        {emptySummary(data) ? <Typography color="text.secondary">{t.sales.consumerSalesEmpty}</Typography> : null}
        <SummaryTable data={data} language={language} manualLabel={t.sales.consumerSalesManualRefunds} manualHint={manualHint} exemptLabel={t.sales.consumerSalesExempt} totalLabel={t.sales.consumerSalesTotal} rateLabel={t.sales.consumerSalesRate} ordersLabel={t.sales.consumerSalesOrders} linesLabel={t.sales.consumerSalesLines} netLabel={t.sales.consumerSalesNet} vatLabel={t.sales.consumerSalesVat} grossLabel={t.sales.consumerSalesGross} orderNumbersLabel={t.sales.consumerSalesOrderNumbers} />
        <SummarySections data={data} language={language} t={t} />
      </> : null}
      {exportError === null ? null : <Alert severity="error">{exportError}</Alert>}
    </Stack>
  </SectionCard>;
};
