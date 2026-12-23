import { OfferLines } from '../../../components/ui/OfferLines.js';
import { DownloadCopies } from '../downloads/DownloadCopies.js';
import { Alert, AlertTitle, Box, Button, Chip, Link, Stack, Typography, useMediaQuery, useTheme } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  INVOICE_BILLING_DETAILS_INCOMPLETE,
  SALES_LINK_TIME_ZONE,
  SHIPX_STATUS_CANCELED,
  capabilitiesForPrincipal,
  effectiveInvoiceBilling,
  invoiceAllowsBillingCorrection,
  invoiceAllowsKsefPreview,
  needsInvoiceBillingDetails,
  isActiveStaffRefundStatus,
  orderFulfilmentDisplay,
  orderLabel,
  orderLineLabel,
  orderShipmentAllowed,
  shipxServiceFor,
  staffRefundPreviewReadable,
  type OrderLine,
  type ParcelTemplate,
  type ShipxSendingMethod,
} from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { PanelPage, SectionCard, StatusView } from '../../../components/layout/index.js';
import { errorCodeOf, localizeInvoiceError, localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatDateTime, formatPrice } from '../../../lib/format.js';
import { OrderDetailValue } from '../../../theme.js';
import { usePanelContext } from '../panel-context.js';
import { PanelBackLink } from '../PanelBackLink.js';
import { BuyerTimeline } from './BuyerTimeline.js';
import { OrderMemberIdentity, orderMemberTitle } from './OrderMemberIdentity.js';
import { OrderNumber } from './OrderNumber.js';
import { OrderInvoiceRequestState } from './OrderInvoiceCells.js';
import { OrderShipment } from './OrderShipment.js';
import { OrderRefundJob, RefundStatusChip } from './OrderRefundJob.js';
import { OrderCancelledChip } from './OrderCancelledChip.js';
import { OrderBillingCorrection } from './OrderBillingCorrection.js';
import { OrderKsefInvoicePreview } from './OrderKsefInvoicePreview.js';
import { OrderDeliveryCorrection } from './OrderDeliveryCorrection.js';
import { OrderFurgonetka } from './OrderFurgonetka.js';
import { saveShipmentLabel } from './shipment-label-download.js';
import { OrderShipx } from './OrderShipx.js';
import { OrderShipmentTracking } from './OrderShipmentTracking.js';
import { OrderPersonalization } from './OrderPersonalization.js';
import { OffPackingListNote, OrderPaymentCard, OrderStaffRefundHistory, type RefundActionState } from './OrderStaffRefunds.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { LazySection } from '../../../components/ui/LazySection.js';
import { StaffRefundDialog, newRefundRequestKey } from './StaffRefundDialog.js';

const OrderVatDecisionSummary = lazy(() => import('./OrderVatDecision.js').then((module) => ({ default: module.OrderVatDecisionSummary })));

const OrderSurface = ({ title, inspector, children, action, backTo, state }: { title: string; inspector: boolean; children?: ReactNode; action?: ReactNode; backTo?: ReactNode; state?: Parameters<typeof PanelPage>[0]['state'] }) => {
  if (!inspector) return <PanelPage title={title} width="detail" action={action} backTo={backTo} {...(state === undefined ? {} : { state })}>{children}</PanelPage>;
  return <Box sx={{ p: 1.5, minWidth: 0 }}>
    <Typography component="h2" variant="h6" sx={{ overflowWrap: 'anywhere', mb: 1 }}>{title}</Typography>
    {state === undefined ? children : <StatusView state={state} />}
  </Box>;
};

const Slot = ({ order, children }: { order: number; children: ReactNode }) => (
  <Box sx={{ order: { xs: order, lg: 0 }, minWidth: 0 }}>{children}</Box>
);

const SecondaryDetails = ({ title, collapsed, children, onOpen }: { title: string; collapsed: boolean; children: ReactNode; onOpen?: () => void }) => {
  const [expanded, setExpanded] = useState(!collapsed);
  if (!collapsed) return children;
  return <Box component="details" onToggle={(event) => { if (event.currentTarget.open) { setExpanded(true); onOpen?.(); } }}>
    <Typography component="summary" variant="subtitle2">{title}</Typography>
    {expanded ? children : null}
  </Box>;
};

export const OrderDetailPage = ({ orderId, inspector = false, onQueueActionComplete }: { orderId: string; inspector?: boolean; onQueueActionComplete?: (action: 'ship' | 'invoice') => void }) => {
  const t = useTranslations();
  const [invoiceConfirmation, setInvoiceConfirmation] = useState<'issue' | 'send' | null>(null);
  const columnSx = { display: inspector ? 'flex' : { xs: 'contents', lg: 'flex' }, flexDirection: 'column', gap: inspector ? '0.75rem' : '1.5rem', minWidth: 0 } as const;
  const { language } = useLanguage();
  const { tenant, emailVerified, impersonating = false } = usePanelContext();
  const theme = useTheme();
  const railViewport = useMediaQuery(theme.breakpoints.only('lg'), { noSsr: true });
  const detailsInRail = !inspector && railViewport;
  const queryClient = useQueryClient();
  const canWriteInvoice = tenant.staffRole === 'owner' || tenant.staffRole === 'admin';
  const detail = useQuery(actions.order(orderId));
  const canCheckKsef = canWriteInvoice && !impersonating && detail.data?.order.status === 'paid'
    && detail.data.order.cancelReason == null && detail.data.order.hasMultipleInvoices !== true
    && invoiceAllowsKsefPreview(detail.data.invoice);
  const invoiceSettings = useQuery({ ...actions.tenantSettings, enabled: canCheckKsef });
  const issueInvoice = useMutation({
    ...actions.issueInvoice,
    onSettled: async () => {
      await queryClient.invalidateQueries(actions.ordersInvalidates());
    },
  });
  const sendInvoice = useMutation({
    ...actions.sendInvoice,
    onSuccess: async () => {
      onQueueActionComplete?.('invoice');
      await queryClient.invalidateQueries(actions.ordersInvalidates());
    },
  });
  const shipOrder = useMutation({
    ...actions.shipOrder,
    onSuccess: async () => {
      onQueueActionComplete?.('ship');
      await queryClient.invalidateQueries(actions.ordersInvalidates());
    },
  });
  const canShip = capabilitiesForPrincipal(tenant.staffRole ?? 'member').includes('order:write');
  const canRefund = tenant.staffRole !== null && capabilitiesForPrincipal(tenant.staffRole).includes('order:refund') && emailVerified && !impersonating;
  const refundPreviewShown = canRefund && detail.data !== undefined && staffRefundPreviewReadable(detail.data.order);
  const refundPreview = useQuery({ ...actions.orderRefundPreview(orderId), enabled: refundPreviewShown });
  const [refundDialog, setRefundDialog] = useState({ open: false, requestKey: '' });
  const shipAnyway = useMutation({
    ...actions.shipOrderAnyway,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.ordersInvalidates());
    },
  });
  const correctPersonalization = useMutation({
    ...actions.correctOrderPersonalization,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.ordersInvalidates());
    },
  });
  const shipping = detail.data?.order.shipping;
  const inpostOrder = shipping != null && shipxServiceFor(shipping) !== null;
  const shipx = useQuery({ ...actions[canShip ? 'shipxRefreshedShipment' : 'shipxShipment'](orderId), enabled: inpostOrder });
  const furgonetka = useQuery({ ...actions.furgonetka.shipment(orderId), enabled: shipping?.carrier === 'furgonetka' });
  const trackingHistory = useQuery({
    ...actions.shipmentTrackingHistory(orderId),
    enabled: shipping != null && !shipx.isFetching,
  });
  const integratedDispatch = canShip && !impersonating && detail.data !== undefined && orderShipmentAllowed(detail.data.order).ok
    && furgonetka.data?.state === 'bought' && furgonetka.data.trackingNumber != null && furgonetka.data.trackingState !== 'canceled';
  const shipxShipment = shipx.data?.shipment;
  const refreshedAt = shipx.dataUpdatedAt;
  const refreshOrder = detail.refetch;
  useEffect(() => {
    if (!canShip || !inpostOrder || !refreshedAt || shipxShipment?.boughtAt == null) return;
    void refreshOrder();
  }, [canShip, inpostOrder, refreshOrder, refreshedAt, shipxShipment?.boughtAt]);
  const queriedLabel = orderLabel(shipxShipment);
  const detailLabel = detail.data?.order.label;
  const discoveredTracking = detail.data !== undefined && detailLabel == null ? queriedLabel?.trackingNumber : undefined;
  const lastInvalidatedLabel = useRef<string | null>(null);
  useEffect(() => {
    if (discoveredTracking === undefined) return;
    const labelKey = `${orderId}:${discoveredTracking}`;
    if (lastInvalidatedLabel.current === labelKey) return;
    lastInvalidatedLabel.current = labelKey;
    void queryClient.invalidateQueries(actions.ordersInvalidates('list'));
  }, [discoveredTracking, orderId, queryClient]);
  const createShipment = useMutation({
    ...actions.shipxCreate,
    onSettled: async () => {
      await queryClient.invalidateQueries(actions.ordersInvalidates());
    },
  });
  const createShipmentWith = (shipmentOrderId: string, parcelTemplate: ParcelTemplate | undefined, sendingMethod: ShipxSendingMethod | undefined, markShipped = false) => {
    createShipment.mutate({ orderId: shipmentOrderId, markShipped, ...(parcelTemplate === undefined ? {} : { parcelTemplate }), ...(sendingMethod === undefined ? {} : { sendingMethod }) });
  };
  const discardShipment = useMutation({
    ...actions.shipxDiscard,
    onSuccess: async (_result, { orderId: discardOrderId, parcelTemplate, sendingMethod }) => {
      await queryClient.invalidateQueries(actions.shipxShipmentInvalidates(discardOrderId));
      createShipmentWith(discardOrderId, parcelTemplate, sendingMethod);
    },
  });
  const downloadLabel = useMutation({
    ...actions.shipxLabel,
    onSuccess: (file) => {
      saveShipmentLabel(file);
    },
  });
  const refreshInvoice = useMutation({
    ...actions.refreshInvoice,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.ordersInvalidates());
    },
  });
  const statusLabels = {
    paid: t.sales.paid,
    pending: t.sales.pending,
    failed: t.sales.failed,
    refunded: t.sales.refunded,
    partially_refunded: t.sales.partially_refunded,
  };

  if (detail.isPending) {
    return <OrderSurface inspector={inspector} title={t.sections.sales} state={{ kind: 'loading', label: t.sales.loading }} />;
  }
  if (detail.isError) {
    return (
      <OrderSurface inspector={inspector}
        title={t.sections.sales}
        state={{ kind: 'error', message: localizePanelError(detail.error, t), retry: { label: t.common.retry, onRetry: () => void detail.refetch() } }}
      />
    );
  }

  const order = { ...detail.data.order, label: shipxShipment?.status === SHIPX_STATUS_CANCELED ? null : queriedLabel ?? detailLabel };
  const billing = effectiveInvoiceBilling(order);
  const billingIncomplete = needsInvoiceBillingDetails(order);
  const hasBillingCorrection = order.billingCorrection != null;
  const canCorrectBilling = canWriteInvoice && !impersonating && order.status === 'paid'
    && order.hasMultipleInvoices !== true && invoiceAllowsBillingCorrection(detail.data.invoice);
  const showFailedInvoiceBillingHint = canCorrectBilling && billingIncomplete
    && detail.data.invoice?.error === INVOICE_BILLING_DETAILS_INCOMPLETE;
  const clearResolvedIssueError = () => {
    if (errorCodeOf(issueInvoice.error) === 'validation') issueInvoice.reset();
  };
  const fulfilmentDisplay = orderFulfilmentDisplay(order);
  const attributionRows = [
    [t.sales.utmSource, order.attribution?.utmSource],
    [t.sales.utmMedium, order.attribution?.utmMedium],
    [t.sales.utmCampaign, order.attribution?.utmCampaign],
    [t.sales.utmContent, order.attribution?.utmContent],
    [t.sales.utmTerm, order.attribution?.utmTerm],
    [t.sales.fbclid, order.attribution?.fbclid],
    [t.sales.gclid, order.attribution?.gclid],
  ].filter(([, value]) => value !== undefined);
  const paidAt = order.paidAt ?? (order.status === 'paid' ? order.createdAt : null);
  const rows: Array<[string, ReactNode]> = [
    [t.sales.placed, formatDateTime(order.createdAt, language, SALES_LINK_TIME_ZONE)],
    [t.sales.paid, paidAt === null ? '—' : formatDateTime(paidAt, language, SALES_LINK_TIME_ZONE)],
    [t.sales.member, <OrderMemberIdentity order={order} />],
    [t.sales.product, order.productTitle],
    [t.salesLinks.salesLink, order.salesLinkTitle ?? order.salesLinkId ?? '—'],
    [t.sales.kind, order.kind === 'one_time' ? t.sales.oneTime : t.sales.recurring],
    [t.sales.coupon, order.couponCode ?? '—'],
    [t.sales.provider, order.provider],
  ];

  const linePersonalization = (line: OrderLine) => line.personalization === undefined ? null : (
    <OrderPersonalization
      personalization={line.personalization}
      testId={`order-personalization-${line.productId}`}
      canCorrect={canShip}
      pending={correctPersonalization.isPending && correctPersonalization.variables.productId === line.productId}
      error={correctPersonalization.isError && correctPersonalization.variables.productId === line.productId ? localizePanelError(correctPersonalization.error, t) : null}
      onCorrect={(text, done) => correctPersonalization.mutate({ orderId: order.id, productId: line.productId, text }, { onSuccess: done })}
    />
  );

  const staffRefunds = detail.data.staffRefunds;
  const latestStaffRefund = staffRefunds[0];
  const activeStaffRefund = latestStaffRefund !== undefined && isActiveStaffRefundStatus(latestStaffRefund.status) ? latestStaffRefund : null;
  const offPackingRefund = order.shipping != null && order.fulfilmentStatus == null && order.cancelReason == null
    ? staffRefunds.find((refund) => refund.removedFromPackingList) ?? null
    : null;
  const refundAction: RefundActionState = !refundPreviewShown
    ? { kind: 'hidden' }
    : refundPreview.isPending
      ? { kind: 'loading' }
      : refundPreview.isError
        ? { kind: 'error', message: localizePanelError(refundPreview.error, t) }
        : { kind: 'ready', preview: refundPreview.data };
  const paymentChips = (
    <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: '0.5rem' }} data-testid="order-status-chips">
      <Chip size="small" label={statusLabels[order.status]} color={order.status === 'paid' ? 'success' : 'default'} />
      {order.mode === 'test' ? <Chip size="small" label={t.sales.testChip} /> : null}
      <OrderCancelledChip cancelReason={order.cancelReason} refundJobStatus={detail.data.refundJob?.status} />
      {activeStaffRefund === null ? null : (
        <RefundStatusChip
          status={activeStaffRefund.status}
          label={t.sales.staffRefund.stateChip({ state: t.sales.staffRefund.states[activeStaffRefund.status] })}
          data-testid="order-staff-refund-chip"
        />
      )}
    </Stack>
  );
  const fulfilmentChip = fulfilmentDisplay == null
    ? offPackingRefund === null ? undefined : <Chip size="small" variant="outlined" label={t.sales.staffRefund.offPackingChip} data-testid="order-off-packing-chip" />
    : (
      <Chip size="small" color={fulfilmentDisplay === 'to_pack' ? 'warning' : fulfilmentDisplay === 'label_ready' ? 'info' : 'success'}
        label={t.shipping.fulfilmentStatuses[fulfilmentDisplay]} data-testid={`order-${fulfilmentDisplay.replace('_', '-')}`} />
    );
  const preview = refundAction.kind === 'ready' ? refundAction.preview : null;
  const detailsCard = (
    <Slot order={6}>
      <SectionCard title={t.sales.orderDetailsHeading}>
        <Stack useFlexGap spacing="0.75rem">
          {rows.map(([label, value]) => (
            <Stack
              key={label}
              direction={{ xs: 'column', sm: 'row' }}
              useFlexGap
              spacing="0.5rem"
              sx={{ justifyContent: 'space-between' }}
            >
              <Typography color="textSecondary">{label}</Typography>
              <OrderDetailValue component="div">{value}</OrderDetailValue>
            </Stack>
          ))}
        </Stack>
      </SectionCard>
    </Slot>
  );

  return (
    <OrderSurface inspector={inspector}
      title={`${orderMemberTitle(order, t.deletedContent.member).split('\n')[0]} · ${order.productTitle} · ${formatDateTime(order.createdAt, language, SALES_LINK_TIME_ZONE)}`}
      action={<Button href={`/panel/orders/verify/${encodeURIComponent(order.verificationToken ?? order.id)}`} variant="outlined">{t.orderVerification.title}</Button>}
      backTo={<PanelBackLink to="/panel/sales">{t.sales.allOrders}</PanelBackLink>}
    >
      <OrderNumber id={order.id} />
      <Box
        data-testid="order-detail-layout"
        sx={{
          display: inspector ? 'flex' : { xs: 'flex', lg: 'grid' },
          flexDirection: 'column',
          gap: '1.5rem',
          alignItems: { lg: 'start' },
          gridTemplateColumns: { lg: 'minmax(0, 1fr) 24rem', xl: 'minmax(0, 3fr) minmax(0, 2fr) 26rem' },
        }}
      >
        <Box sx={{ ...columnSx, display: inspector ? 'flex' : { xs: 'contents', lg: 'flex', xl: 'contents' } }}>
          <Box sx={columnSx}>
            {order.lines === undefined || order.lines.length === 0 ? null : (
              <Slot order={2}><SectionCard title={t.salesLinks.products}><OfferLines lines={order.lines} currency={order.currency} lineName={orderLineLabel} afterName={linePersonalization} /></SectionCard></Slot>
            )}
            {staffRefunds.length === 0 ? null : <Slot order={3}><OrderStaffRefundHistory refunds={staffRefunds} order={order} /></Slot>}
            {detail.data.refundJob === null ? null : <Slot order={4}><OrderRefundJob job={detail.data.refundJob} /></Slot>}
            {tenant.staffRole !== null && capabilitiesForPrincipal(tenant.staffRole).includes('order:read') ?
              <Slot order={8}><SecondaryDetails collapsed={inspector} title={t.buyerTimeline.title} onOpen={() => void queryClient.refetchQueries(actions.initialBuyerTimeline('order', tenant.id, orderId))}><BuyerTimeline key={JSON.stringify([tenant.id, orderId])} scope="order" tenantId={tenant.id} scopeId={orderId} canWrite={canShip && emailVerified && !impersonating} /></SecondaryDetails></Slot> : null}
            <Slot order={8}><SecondaryDetails collapsed={inspector} title={t.downloadCopies.title}><DownloadCopies query={{ orderId }} /></SecondaryDetails></Slot>
          </Box>
          <Box sx={columnSx}>
            {detailsInRail ? null : detailsCard}
            {attributionRows.length === 0 ? null : (
              <Slot order={7}>
                <SectionCard title={t.sales.source}>
                  <Stack useFlexGap spacing="0.75rem">
                    {order.attribution?.utmSource && order.attribution.utmMedium ? (
                      <Typography>{order.attribution.utmSource} / {order.attribution.utmMedium}</Typography>
                    ) : null}
                    {attributionRows.map(([label, value]) => (
                      <Stack key={label} direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="0.5rem" sx={{ justifyContent: 'space-between' }}>
                        <Typography color="textSecondary">{label}</Typography>
                        <Typography sx={{ overflowWrap: 'anywhere' }}>{value}</Typography>
                      </Stack>
                    ))}
                  </Stack>
                </SectionCard>
              </Slot>
            )}
            {billing === null ? null : (
              <Slot order={9}>
                <SectionCard title={t.sales.billingDetails}>
                  <Stack useFlexGap spacing="0.25rem">
                    <Typography>{billing.companyName}</Typography>
                    <Typography>{billing.nip ?? ''}</Typography>
                    <Typography>{billing.address}</Typography>
                    <Typography>
                      {billing.postalCode} {billing.city}, {billing.country}
                    </Typography>
                  </Stack>
                </SectionCard>
              </Slot>
            )}
            <Slot order={10}>
              <SectionCard title={t.sales.invoiceStatus}>
                <OrderInvoiceRequestState order={order} variant="labelled" />
                <Stack
                  direction={{ xs: 'column', sm: 'row' }}
                  useFlexGap
                  spacing="0.75rem"
                  sx={{ alignItems: 'flex-start' }}
                >
                  {detail.data.invoice !== null && order.mode === 'test' ? <Chip size="small" label={t.sales.testChip} /> : null}
                  {detail.data.invoice === null ? null : (
                    <Chip
                      size="small"
                      label={t.sales.invoiceStatuses[detail.data.invoice.status]}
                      color={detail.data.invoice.status === 'failed' || detail.data.invoice.status === 'conflict'
                        ? 'error'
                        : 'default'}
                    />
                  )}
                  {detail.data.invoice?.provider === 'ksef' && detail.data.invoice.ksef !== null
                    && detail.data.invoice.ksef !== undefined ? (
                      <Stack useFlexGap spacing="0.35rem">
                        <Typography variant="body2">
                          {t.sales.ksefStates[detail.data.invoice.ksef.state]}
                        </Typography>
                        {detail.data.invoice.ksef.ksefNumber === null ? null : (
                          <Typography variant="body2">
                            {t.sales.ksefNumber}: {detail.data.invoice.ksef.ksefNumber}
                          </Typography>
                        )}
                        {detail.data.invoice.ksef.state === 'numbering_conflict' ? (
                          <Typography color="error" variant="body2">
                            {t.sales.ksefConflictHelp}
                          </Typography>
                        ) : null}
                      </Stack>
                    ) : null}
                  {detail.data.invoice?.provider === 'ksef'
                    && detail.data.invoice.ksef?.ksefNumber !== null
                    && detail.data.invoice.ksef?.ksefNumber !== undefined ? (
                      <Link
                        href={`/api/invoices/${encodeURIComponent(detail.data.invoice.id)}/download`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {t.sales.ksefPdfDownload}
                      </Link>
                    ) : null}
                  {detail.data.invoice?.provider === 'ksef'
                    && detail.data.invoice.ksef?.upoArtifactKey != null ? (
                      <Link
                        href={`/api/invoices/${encodeURIComponent(detail.data.invoice.id)}/upo`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {t.sales.ksefUpoDownload}
                      </Link>
                    ) : null}
                  {detail.data.invoice?.provider !== 'ksef'
                    && detail.data.invoice?.providerInvoiceId != null ? (
                      <Link
                        href={`/api/invoices/${encodeURIComponent(detail.data.invoice.id)}/download`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {t.sales.invoiceDownload}
                      </Link>
                    ) : null}
                  {detail.data.invoice?.provider !== 'ksef'
                    && detail.data.invoice?.providerInvoiceId != null ? (
                      <Button
                        variant="outlined"
                        disabled={refreshInvoice.isPending}
                        onClick={() => refreshInvoice.mutate(detail.data.invoice?.id ?? '')}
                      >
                        {refreshInvoice.isPending ? t.sales.refreshingInvoice : t.sales.refreshInvoice}
                      </Button>
                    ) : null}
                  {canCorrectBilling && (billingIncomplete || hasBillingCorrection) && billing !== null ? (
                    <OrderBillingCorrection orderId={order.id} billing={billing} editing={hasBillingCorrection} onSaved={clearResolvedIssueError} />
                  ) : null}
                  {canCheckKsef && invoiceSettings.data?.settings.invoicingProvider === 'ksef' ? (
                    <OrderKsefInvoicePreview orderId={order.id} />
                  ) : null}
                  {invoiceSettings.data?.settings.crossBorderVat?.enabled === true ? <LazySection><OrderVatDecisionSummary orderId={order.id} /></LazySection> : null}
                  {canWriteInvoice && !billingIncomplete && detail.data.invoice?.ksef?.state === 'held' ? (
                    <Button variant="contained" disabled={sendInvoice.isPending}
                      onClick={() => setInvoiceConfirmation('send')}>
                      {t.sales.sendToKsef}
                    </Button>
                  ) : null}
                  {canWriteInvoice && billing !== null && !(canCorrectBilling && billingIncomplete) && (detail.data.invoice === null || detail.data.invoice.status === 'failed') ? (
                    <Button
                      variant="contained"
                      disabled={issueInvoice.isPending}
                      onClick={() => setInvoiceConfirmation('issue')}
                    >
                      {issueInvoice.isPending ? t.sales.issuingInvoice : t.sales.issueInvoice}
                    </Button>
                  ) : null}
                </Stack>
                {sendInvoice.isError ? <Alert severity="error">{localizeInvoiceError(sendInvoice.error, t)}</Alert> : null}
                {showFailedInvoiceBillingHint ? <Alert severity="error">{t.sales.invoiceBillingDetailsIncomplete}</Alert>
                  : issueInvoice.isError ? <Alert severity="error">{localizeInvoiceError(issueInvoice.error, t)}</Alert> : null}
                {refreshInvoice.isError ? <Alert severity="error">{localizePanelError(refreshInvoice.error, t)}</Alert> : null}
              </SectionCard>
            </Slot>
          </Box>
        </Box>
        <Box sx={columnSx}>
          <Slot order={1}>
            <OrderPaymentCard
              order={order}
              totals={detail.data.refundTotals}
              soldOutRefund={detail.data.refundJob}
              staffRefunds={staffRefunds}
              chips={paymentChips}
              action={refundAction}
              onRefund={() => setRefundDialog({ open: true, requestKey: newRefundRequestKey() })}
            />
          </Slot>
          {order.shipping == null ? null : (
            <Slot order={5}>
              <SectionCard title={t.shipping.orderDeliveryHeading} headerActions={fulfilmentChip} data-testid="order-delivery">
                <Stack useFlexGap spacing="0.75rem">
                  {[
                    { label: t.shipping.orderRate, value: order.shipping.label, stacked: false },
                    { label: t.shipping.orderPrice, value: formatPrice(order.shipping.amountCents, order.currency, language), stacked: false },
                    ...(order.shipping.pickupPoint === null ? [] : [{ label: order.shipping.pickupPoint.provider === 'dpd' ? t.shipping.orderDpdPickupPoint : t.shipping.orderPickupPoint, value: [order.shipping.pickupPoint.code, order.shipping.pickupPoint.name, order.shipping.pickupPoint.address].filter((value) => value !== null && value !== '').join(', '), stacked: true }]),
                    { label: t.shipping.orderAddress, value: [
                      order.shipping.address.name,
                      [order.shipping.address.line1, order.shipping.address.line2].filter((value) => value !== null && value !== '').join(', '),
                      `${order.shipping.address.postalCode} ${order.shipping.address.city}`.trim(),
                      order.shipping.address.country,
                    ].filter((value) => value !== '').join(', '), stacked: true },
                    { label: t.shipping.orderPhone, value: order.shipping.phone ?? '—', stacked: false },
                  ].map(({ label, value, stacked }) => (
                    <Stack key={label} direction={stacked ? 'column' : { xs: 'column', sm: 'row' }} useFlexGap spacing={stacked ? '0.25rem' : '0.5rem'} sx={{ justifyContent: 'space-between' }}>
                      <Typography color="textSecondary">{label}</Typography>
                      <Typography sx={{ overflowWrap: 'anywhere' }}>{value}</Typography>
                    </Stack>
                  ))}
                  {order.shipping.pickupPoint?.provider !== 'dpd' && order.shipping.pickupPoint?.verified === false ? (
                    <Alert severity="warning" data-testid="order-locker-unverified">
                      <AlertTitle>{t.shipping.orderLockerUnverified}</AlertTitle>
                      {t.shipping.orderLockerUnverifiedHint}
                    </Alert>
                  ) : null}
                  <OrderDeliveryCorrection order={order} view={shipx.data} canCorrect={canShip}>
                    {(onCorrectDelivery) => <OrderShipx
                    onCorrectDelivery={onCorrectDelivery}
                    order={order}
                    view={shipx.data}
                    canCreate={canShip}
                    pending={createShipment.isPending}
                    error={createShipment.error ?? discardShipment.error ?? downloadLabel.error}
                    discarding={discardShipment.isPending}
                    downloading={downloadLabel.isPending}
                    refreshing={shipx.isFetching}
                    onRefresh={() => void shipx.refetch()}
                    onCreate={(parcelTemplate, markShipped, sendingMethod) => {
                      downloadLabel.reset();
                      discardShipment.reset();
                      createShipmentWith(order.id, parcelTemplate, sendingMethod, markShipped);
                    }}
                    onDiscard={(parcelTemplate, sendingMethod) => {
                      createShipment.reset();
                      downloadLabel.reset();
                      discardShipment.mutate({ orderId: order.id, parcelTemplate, sendingMethod });
                    }}
                    onDownloadLabel={() => {
                      createShipment.reset();
                      downloadLabel.mutate(order.id);
                    }}
                  />}
                  </OrderDeliveryCorrection>
                  {order.shipping.carrier === 'furgonetka' ? <OrderFurgonetka key={order.id} order={order}
                    canWrite={canShip && !impersonating} canAccept={tenant.staffRole === 'owner' && emailVerified && !impersonating} /> : null}
                  <OrderShipment
                    order={order}
                    canShip={canShip && !integratedDispatch && (shipping?.carrier !== 'furgonetka' || !furgonetka.isPending)}
                    pending={shipOrder.isPending}
                    error={shipOrder.isError ? localizePanelError(shipOrder.error, t) : null}
                    onShip={(input) => shipOrder.mutate({ orderId: order.id, ...input })}
                  />
                  <OrderShipmentTracking
                    events={trackingHistory.data?.events ?? []}
                    isPending={trackingHistory.isPending}
                    error={trackingHistory.isError ? localizePanelError(trackingHistory.error, t) : null}
                    onRetry={() => void trackingHistory.refetch()}
                  />
                  {offPackingRefund === null ? null : (
                    <OffPackingListNote
                      restocked={offPackingRefund.restocked}
                      canShip={canRefund}
                      pending={shipAnyway.isPending}
                      error={shipAnyway.isError ? localizePanelError(shipAnyway.error, t) : null}
                      onShipAnyway={() => shipAnyway.mutate(order.id)}
                    />
                  )}
                </Stack>
              </SectionCard>
            </Slot>
          )}
          {detailsInRail ? detailsCard : null}
        </Box>
      </Box>
      <ConfirmDialog open={invoiceConfirmation !== null} title={invoiceConfirmation === 'send' ? t.sales.sendToKsef : t.sales.issueInvoice} body={invoiceConfirmation === 'send' ? t.sales.invoiceActionConfirm : t.sales.invoiceIssueConfirm} confirmLabel={invoiceConfirmation === 'send' ? t.sales.sendToKsef : t.sales.issueInvoice} cancelLabel={t.common.cancel} onClose={() => setInvoiceConfirmation(null)} onConfirm={() => {
        const confirmed = invoiceConfirmation;
        setInvoiceConfirmation(null);
        if (confirmed === 'send') sendInvoice.mutate(order.id);
        if (confirmed === 'issue') issueInvoice.mutate(order.id);
      }} />
      {preview === null || refundDialog.requestKey === '' ? null : (
        <StaffRefundDialog
          key={refundDialog.requestKey}
          open={refundDialog.open}
          order={order}
          preview={preview}
          requestKey={refundDialog.requestKey}
          onClose={() => setRefundDialog((current) => ({ ...current, open: false }))}
        />
      )}
    </OrderSurface>
  );
};
