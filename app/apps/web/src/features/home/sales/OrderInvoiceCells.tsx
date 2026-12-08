import { Tooltip } from '@mui/material';

import { effectiveInvoiceBilling, type OrderListItem } from '#core/domain/index.js';

import { useTranslations } from '../../../i18n/index.js';
import { StudioGridCaptionHint, StudioGridHint, StudioGridMutedHint } from '../../../theme.js';

type OrderBillingKind = 'company' | 'private' | 'none';

type InvoiceBillingOrder = Parameters<typeof effectiveInvoiceBilling>[0];

const orderBillingKind = (order: InvoiceBillingOrder): OrderBillingKind => {
  const billing = effectiveInvoiceBilling(order);
  return billing === null ? 'none' : billing.nip === null ? 'private' : 'company';
};

const useOrderInvoiceState = () => {
  const t = useTranslations();
  return (order: Pick<OrderListItem, 'invoice'>): { label: string; hint: string; missing: boolean } => {
    if (order.invoice == null) return { label: t.sales.noInvoice, hint: t.sales.noInvoiceHint, missing: true };
    const ksef = order.invoice.ksef;
    return ksef == null
      ? { label: t.sales.invoiceStatuses[order.invoice.status], hint: t.sales.invoiceStatusHints[order.invoice.status], missing: false }
      : { label: t.sales.ksefStates[ksef.state], hint: t.sales.ksefStateHints[ksef.state], missing: false };
  };
};

export const OrderInvoiceState = ({ order }: { order: Pick<OrderListItem, 'invoice'> }) => {
  const state = useOrderInvoiceState()(order);
  const Hint = state.missing ? StudioGridMutedHint : StudioGridHint;
  return (
    <Tooltip title={state.hint} describeChild>
      <Hint tabIndex={0} data-testid="sales-invoice-state">{state.label}</Hint>
    </Tooltip>
  );
};

export const OrderBillingState = ({ order, caption = false }: { order: InvoiceBillingOrder; caption?: boolean }) => {
  const t = useTranslations();
  const kind = orderBillingKind(order);
  const Hint = caption ? StudioGridCaptionHint : kind === 'none' ? StudioGridMutedHint : StudioGridHint;
  return (
    <Tooltip title={t.sales.billingHints[kind]} describeChild>
      <Hint tabIndex={0} data-testid={caption ? 'sales-billing-caption' : 'sales-billing-state'}>{t.sales.billings[kind]}</Hint>
    </Tooltip>
  );
};

type OrderInvoiceRequestKind = 'yes' | 'no' | 'unknown';

export const orderInvoiceRequestKind = (order: Pick<OrderListItem, 'invoiceRequested'>): OrderInvoiceRequestKind =>
  order.invoiceRequested === true ? 'yes' : order.invoiceRequested === false ? 'no' : 'unknown';

export const OrderInvoiceRequestState = ({ order, variant = 'cell' }: {
  order: Pick<OrderListItem, 'invoiceRequested'>;
  variant?: 'cell' | 'caption' | 'labelled';
}) => {
  const t = useTranslations();
  const kind = orderInvoiceRequestKind(order);
  if (variant === 'caption' && kind === 'unknown') return null;
  const value = t.sales.invoiceRequestedStates[kind];
  const Hint = variant === 'caption' ? StudioGridCaptionHint : kind === 'unknown' ? StudioGridMutedHint : StudioGridHint;
  return (
    <Tooltip title={t.sales.invoiceRequestedHints[kind]} describeChild>
      <Hint tabIndex={0} data-testid={`sales-invoice-request-${variant === 'cell' ? 'state' : variant}`}>
        {variant === 'cell' ? value : variant === 'caption' ? t.sales.invoiceRequestedCaption({ value }) : t.sales.invoiceRequestedLabelled({ value })}
      </Hint>
    </Tooltip>
  );
};
