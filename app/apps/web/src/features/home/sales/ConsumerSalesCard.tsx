import { useState } from 'react';
import { Alert, Button, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { consumerSalesQuerySchema, SALES_LINK_TIME_ZONE } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { ResponsiveTable, SectionCard, StatusView } from '../../../components/layout/index.js';
import { localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatPrice } from '../../../lib/format.js';

const monthRange = (month: string) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const first = new Date(`${month}-01T00:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() + 1);
  first.setUTCDate(0);
  return consumerSalesQuerySchema.safeParse({ from: `${month}-01`, to: first.toISOString().slice(0, 10) }).data ?? null;
};

export const ConsumerSalesCard = () => {
  const t = useTranslations();
  const { language } = useLanguage();
  const queryClient = useQueryClient();
  const [month, setMonth] = useState('');
  const [submittedMonth, setSubmittedMonth] = useState('');
  const range = monthRange(submittedMonth);
  const draftRange = monthRange(month);
  const [downloading, setDownloading] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const summary = useQuery({ ...actions.consumerSalesSummary(range ?? { from: '', to: '' }), enabled: range !== null });
  const download = async () => {
    if (range === null) return;
    setDownloading(true);
    setExportError(null);
    try {
      const file = await queryClient.fetchQuery(actions.consumerSalesExport(range));
      const url = URL.createObjectURL(new Blob([file.content], { type: file.mimeType }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.filename;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(localizePanelError(error, t));
    } finally {
      setDownloading(false);
    }
  };
  const data = summary.data;
  return <SectionCard title={t.sales.consumerSalesTitle} data-testid="consumer-sales-card">
    <Stack spacing={2}>
      <Typography>{t.sales.consumerSalesHint}</Typography>
      <Typography variant="caption">{t.salesLinks.timezone}: {SALES_LINK_TIME_ZONE}</Typography>
      <Stack component="form" direction={{ xs: 'column', sm: 'row' }} spacing={2} onSubmit={(event) => {
        event.preventDefault();
        if (draftRange === null) return;
        setExportError(null);
        if (month === submittedMonth) void summary.refetch();
        else setSubmittedMonth(month);
      }}>
        <TextField type="month" label={t.sales.consumerSalesMonth} placeholder="YYYY-MM" value={month} onChange={(event) => setMonth(event.target.value)} slotProps={{ inputLabel: { shrink: true } }} />
        <Button type="submit" disabled={draftRange === null || summary.isFetching}>{t.sales.consumerSalesLoad}</Button>
        <Button disabled={range === null || month !== submittedMonth || summary.isPending || summary.isFetching || summary.isError || downloading} onClick={() => void download()}>{t.sales.consumerSalesDownload}</Button>
      </Stack>
      {range === null ? <Typography color="text.secondary">{t.sales.consumerSalesChooseMonth}</Typography> : <>
        <Typography data-testid="consumer-sales-range">{t.sales.consumerSalesRange({ from: range.from, to: range.to })}</Typography>
        {summary.isPending ? <StatusView state={{ kind: 'loading', label: t.sales.loading }} /> : summary.isError ? <StatusView state={{ kind: 'error', message: localizePanelError(summary.error, t), retry: { label: t.common.retry, onRetry: () => void summary.refetch() } }} /> : null}
      </>}
      {range !== null && data !== undefined ? <ResponsiveTable><Table aria-label={t.sales.consumerSalesTitle}>
        <TableHead><TableRow>{[t.sales.consumerSalesRate, t.sales.consumerSalesOrders, t.sales.consumerSalesLines, t.sales.consumerSalesNet, t.sales.consumerSalesVat, t.sales.consumerSalesGross].map((label) => <TableCell key={label}>{label}</TableCell>)}</TableRow></TableHead>
        <TableBody>{[...data.rates.map((row) => ({ ...row, label: row.rate === 'exempt' ? t.sales.consumerSalesExempt : `${row.rate}%` })), { ...data.totals, label: t.sales.consumerSalesTotal }].map((row) => <TableRow key={row.label}>
          <TableCell>{row.label}</TableCell><TableCell>{row.orderCount}</TableCell><TableCell>{row.lineCount}</TableCell><TableCell>{formatPrice(row.netCents, data.currency, language)}</TableCell><TableCell>{formatPrice(row.vatCents, data.currency, language)}</TableCell><TableCell>{formatPrice(row.grossCents, data.currency, language)}</TableCell>
        </TableRow>)}</TableBody>
      </Table></ResponsiveTable> : null}
      {range !== null && data !== undefined && data.crossBorderOrderIds.length > 0 ? <Alert severity="warning" data-testid="consumer-sales-cross-border">{t.sales.consumerSalesCrossBorderExcluded({ orderIds: data.crossBorderOrderIds.join(', ') })}</Alert> : null}
      {exportError === null ? null : <Alert severity="error">{exportError}</Alert>}
    </Stack>
  </SectionCard>;
};
