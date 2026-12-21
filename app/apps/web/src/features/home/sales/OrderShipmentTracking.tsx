import { SALES_LINK_TIME_ZONE, type ShipmentTrackingEvent } from '#core/domain/index.js';

import { Alert, Button, Chip, Divider, Stack, Typography } from '@mui/material';

import { useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatDateTime } from '../../../lib/format.js';

type OrderShipmentTrackingProps = {
  events: readonly ShipmentTrackingEvent[];
  isPending: boolean;
  error: string | null;
  onRetry: () => void;
};

const providerLabel = (provider: ShipmentTrackingEvent['provider']): string =>
  provider === 'inpost_shipx' ? 'InPost ShipX' : 'Furgonetka';

const detailText = (value: string | number | boolean | null): string => value === null ? '—' : String(value);

export const OrderShipmentTracking = ({ events, isPending, error, onRetry }: OrderShipmentTrackingProps) => {
  const t = useTranslations();
  const { language } = useLanguage();

  return (
    <Stack spacing="0.75rem" data-testid="order-shipment-tracking">
      <Typography component="h3" variant="subtitle1">{t.sales.shipmentTracking.heading}</Typography>
      {isPending ? <Typography color="textSecondary">{t.sales.shipmentTracking.loading}</Typography> : null}
      {error === null ? null : (
        <Alert severity="error" action={<Button color="inherit" size="small" onClick={onRetry}>{t.sales.shipmentTracking.retry}</Button>}>
          {error}
        </Alert>
      )}
      {!isPending && error === null && events.length === 0 ? <Typography color="textSecondary">{t.sales.shipmentTracking.empty}</Typography> : null}
      {events.map((event) => (
        <Stack key={event.id} spacing="0.35rem">
          <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <Chip size="small" label={t.sales.shipmentTracking.statuses[event.status]} />
            <Typography variant="body2" color="textSecondary">{formatDateTime(event.occurredAt, language, SALES_LINK_TIME_ZONE)}</Typography>
          </Stack>
          <Typography variant="body2">{event.rawStatus} · {providerLabel(event.provider)}</Typography>
          <Typography variant="body2" color="textSecondary">{t.sales.shipmentTracking.provider}: {event.providerShipmentId ?? '—'}</Typography>
          {Object.keys(event.details).length === 0 ? null : (
            <Stack spacing="0.15rem" sx={{ pl: 1 }}>
              {Object.entries(event.details).map(([key, value]) => (
                <Typography key={key} variant="body2" color="textSecondary">{key}: {detailText(value)}</Typography>
              ))}
            </Stack>
          )}
          <Divider />
        </Stack>
      ))}
    </Stack>
  );
};
