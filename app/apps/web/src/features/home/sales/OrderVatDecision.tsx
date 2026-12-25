import { Alert, Chip, Stack, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';

import { SALES_LINK_TIME_ZONE } from '#core/domain/index.js';
import { listedLaterSales, type OrderVatDecision } from '#core/domain/cross-border-vat.js';

import { actions } from '../../../api.js';
import { useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatDateTime, formatPrice } from '../../../lib/format.js';

const LaterSales = ({ item }: { item: OrderVatDecision['manualReasons'][number] }) => {
  const copy = useTranslations().crossBorder;
  const listed = listedLaterSales(item);
  return listed === null ? null : ` ${copy.laterSales(listed.shown, listed.total)}`;
};

export const OrderVatDecisionSummary = ({ orderId }: { orderId: string }) => {
  const copy = useTranslations().crossBorder;
  const { language } = useLanguage();
  const decision = useQuery(actions.orderVatDecision(orderId));
  if (decision.isError) return <Alert severity="error" data-testid="vat-decision-unavailable">{copy.decisionUnavailable}</Alert>;
  if (decision.data == null) return null;
  const value = decision.data;
  const thresholdValue = value.thresholdNetPlnCents === null ? null : formatPrice(value.thresholdNetPlnCents, 'PLN', language);
  return (
    <Stack useFlexGap spacing="0.35rem" data-testid="order-vat-decision">
      <Typography variant="subtitle1" component="h3">{copy.decisionHeading}</Typography>
      <Alert severity={value.status === 'decided' ? 'info' : 'warning'} data-testid="vat-decision-status">{copy.statuses[value.status]}</Alert>
      {value.pendingReason === null ? null : (
        <Alert severity="warning" data-testid={`vat-pending-${value.pendingReason}`}>{copy.pendingReasons[value.pendingReason]}</Alert>
      )}
      {value.manualReasons.map((item) => (
        <Alert key={`${item.reason}-${String(item.lineIndex)}`} severity="warning" data-testid={`vat-manual-${item.reason}`}>
          {copy.manualReasons[item.reason]}
          {item.lineIndex === null ? '' : ` · ${copy.manualLine(item.lineIndex + 1)}`}
          {item.country === null ? '' : ` · ${item.country}`}
          <LaterSales item={item} />
        </Alert>
      ))}
      <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ flexWrap: 'wrap' }}>
        {[...new Set(value.lines.map((line) => line.row))].map((row) => <Chip key={row} size="small" label={`${row} · ${copy.rows[row]}`} />)}
      </Stack>
      <Typography variant="body2">{copy.buyerCountry}: {value.buyerCountry ?? '—'} · {copy.taxYear}: {String(value.taxYear)}</Typography>
      {thresholdValue === null ? null : <Typography variant="body2">{copy.thresholdValue}: {thresholdValue}</Typography>}
      <Typography variant="body2">
        {copy.vies}: {copy.viesStatuses[value.vies.status]}
        {value.vies.requestIdentifier === null ? '' : ` · ${copy.viesReference}: ${value.vies.requestIdentifier}`}
        {value.vies.checkedAt === null ? '' : ` · ${formatDateTime(value.vies.checkedAt, language, SALES_LINK_TIME_ZONE)}`}
      </Typography>
      {value.evidence.length === 0 ? null : (
        <Typography variant="body2">
          {copy.evidence}: {value.evidence.map((item) => `${copy.evidenceKinds[item.kind]} ${item.country}`).join(', ')}
        </Typography>
      )}
      {value.flags.map((flag) => <Alert key={flag} severity="warning" data-testid={`vat-flag-${flag}`}>{copy.flags[flag]}</Alert>)}
    </Stack>
  );
};
