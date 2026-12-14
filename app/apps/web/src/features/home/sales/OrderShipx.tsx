import { Alert, Button, Checkbox, FormControlLabel, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useState } from 'react';
import { z } from 'zod';
import { PARCEL_TEMPLATES, parcelTemplateSchema, SHIPX_SETUP_GAPS, SHIPX_STATUS_CANCELED, shipxAllowedSendingMethods, shipxAttemptUnconfirmed, shipxErrorStateSchema, shipxLabelUsable, shipxLockerSendingMethodSchema, type OrderListItem, type ParcelTemplate, type ShipxOrderView, type ShipxSendingMethod } from '#core/domain/index.js';

import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { errorDetailsOf, localizeShipxError, useTranslations } from '../../../i18n/index.js';

interface OrderShipxProps {
  order: OrderListItem;
  view: ShipxOrderView | undefined;
  canCreate: boolean;
  pending: boolean;
  discarding: boolean;
  downloading: boolean;
  error: unknown;
  onCorrectDelivery?: (() => void) | undefined;
  onCreate: (parcelTemplate: ParcelTemplate | undefined, markShipped: boolean, sendingMethod: ShipxSendingMethod | undefined) => void;
  onDiscard: (parcelTemplate: ParcelTemplate | undefined, sendingMethod: ShipxSendingMethod | undefined) => void;
  onDownloadLabel: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
}

const AUTOMATIC = 'automatic';
const receiverRejectionSchema = z.object({ error: z.literal('validation_failed'), fields: z.record(z.unknown()) });
const editableReceiverFields = new Set([
  'receiver.phone', 'receiver.first_name', 'receiver.last_name', 'receiver.address.street',
  'receiver.address.building_number', 'receiver.address.post_code', 'receiver.address.city',
]);
const readOnlyReceiverFields = new Set(['receiver.email', 'receiver.country', 'receiver.country_code', 'receiver.address.country', 'receiver.address.country_code']);
const receiverRejection = (error: unknown, usesLocker: boolean): 'editable' | 'email_or_country' | null => {
  const details = errorDetailsOf(error);
  const state = shipxErrorStateSchema.safeParse(details);
  if (state.success && state.data.state === 'receiver_invalid') return 'editable';
  const rejected = receiverRejectionSchema.safeParse(details);
  if (!rejected.success) return null;
  const fields = Object.keys(rejected.data.fields);
  if (fields.some((field) => editableReceiverFields.has(field) || (usesLocker && (field === 'target_point' || field === 'custom_attributes.target_point')))) return 'editable';
  return fields.length > 0 && fields.every((field) => readOnlyReceiverFields.has(field)) ? 'email_or_country' : null;
};

const hintReason = (reason: ShipxOrderView['reason']): (typeof SHIPX_SETUP_GAPS)[number] | null =>
  SHIPX_SETUP_GAPS.find((candidate) => candidate === reason) ?? null;

export const OrderShipx = ({ order, view, canCreate, pending, discarding, downloading, error, onCorrectDelivery, onCreate, onDiscard, onDownloadLabel, onRefresh, refreshing = false }: OrderShipxProps) => {
  const t = useTranslations();
  const [markShipped, setMarkShipped] = useState(false);
  const [confirming, setConfirming] = useState<'create' | 'discard' | null>(null);
  const [parcelTemplate, setParcelTemplate] = useState<ParcelTemplate | undefined>(undefined);
  const [sendingMethodOverride, setSendingMethodOverride] = useState<ShipxSendingMethod>();
  const shipment = view?.shipment ?? null;
  const labelCanceled = shipment?.status === SHIPX_STATUS_CANCELED;
  const labelReady = !labelCanceled && (order.label?.carrier === 'inpost' || (shipment?.shipxShipmentId != null && shipxLabelUsable(shipment)));
  const canPrint = labelReady && (order.fulfilmentStatus !== 'shipped' || (
    order.shipment?.carrier === 'inpost' && order.shipment.trackingNumber.trim() === (shipment?.trackingNumber ?? order.label?.trackingNumber)?.trim()
  ));
  const shipped = order.fulfilmentStatus === 'shipped';
  const showCreate = !shipped && canCreate && view?.available === true && view.service !== null && !labelReady && !labelCanceled && shipment?.shipxShipmentId == null;
  if (!showCreate && confirming !== null) setConfirming(null);
  if (view === undefined || view.service === null) return null;
  const unconfirmed = shipment !== null && shipxAttemptUnconfirmed(shipment);
  const discardable = shipment !== null && shipment.shipxShipmentId === null;
  const awaitingPayment = shipment?.shipxShipmentId != null && !labelReady && !labelCanceled && view.reason === null;
  const failure = error === null ? null : localizeShipxError(error, t);
  const rejection = receiverRejection(error, view.service === 'inpost_locker_standard');
  const service = t.shipx.services[view.service];
  const createsShipment = shipment?.shipxShipmentId == null && !unconfirmed;
  const chosenTemplate = createsShipment ? parcelTemplate : undefined;
  const size = t.shipx.parcelTemplates[chosenTemplate ?? view.parcelTemplate];
  const createConfirmBody = order.mode === 'test'
    ? t.shipx.createConfirmBodyTest({ service, size })
    : markShipped
      ? t.shipx.createConfirmBodyShipped({ service, size, email: order.memberEmail })
      : t.shipx.createConfirmBody({ service, size });
  const reason = canCreate ? hintReason(view.reason) : null;
  const hint = reason === null ? null : t.shipx.unavailableReasons[reason][view.environment];
  const defaultMethod = createsShipment ? view.sendingMethod : null;
  const sendingMethodSummary = defaultMethod === null ? null : t.shipx.sendingMethodSummary[defaultMethod];
  const allowedMethods = shipxAllowedSendingMethods(view.service);
  const availableOverride = sendingMethodOverride !== undefined && allowedMethods.includes(sendingMethodOverride) ? sendingMethodOverride : undefined;
  const createMethod = defaultMethod === null ? undefined : availableOverride ?? defaultMethod;
  const discardDefault = view.sendingMethodAfterDiscard ?? defaultMethod;
  const discardMethod = discardDefault === null ? undefined : availableOverride ?? discardDefault;
  const sendingMethodField = (selected: ShipxSendingMethod, id: string) => (
    <TextField
      select
      fullWidth
      id={id}
      label={t.shipx.sendingMethodOverrideLabel}
      value={selected}
      onChange={(event) => setSendingMethodOverride(shipxLockerSendingMethodSchema.parse(event.target.value))}
    >
      {allowedMethods.map((method) => <MenuItem key={method} value={method}>{t.shipx.sendingMethods[method]}</MenuItem>)}
    </TextField>
  );
  const busy = pending || discarding;
  if (!labelReady && !showCreate && hint === null && shipment === null) return null;
  const parcelTemplateField = (
    <TextField
      select
      fullWidth
      id="order-shipx-parcel-template"
      label={t.shipx.parcelTemplateOverrideLabel}
      value={parcelTemplate ?? AUTOMATIC}
      onChange={(event) => setParcelTemplate(event.target.value === AUTOMATIC ? undefined : parcelTemplateSchema.parse(event.target.value))}
      slotProps={{ htmlInput: { 'data-testid': 'order-shipx-parcel-template' } }}
    >
      <MenuItem value={AUTOMATIC}>{t.shipx.parcelTemplateAutomatic({ size: t.shipx.parcelTemplates[view.parcelTemplate] })}</MenuItem>
      {PARCEL_TEMPLATES.map((template) => <MenuItem key={template} value={template}>{t.shipx.parcelTemplates[template]}</MenuItem>)}
    </TextField>
  );

  return (
    <Stack useFlexGap spacing="0.75rem" data-testid="order-shipx">
      {!labelReady && !unconfirmed && !labelCanceled && !shipped ? <Typography variant="subtitle2" data-testid="order-delivery-state">{shipment?.shipxShipmentId != null ? t.sales.shipmentInProgress : t.sales.noShipment}</Typography> : null}
      {shipment === null || unconfirmed ? null : (
        <Typography color="text.secondary" data-testid="order-shipx-status">{t.shipx.shipmentStatus({ status: shipment.status })}</Typography>
      )}
      {unconfirmed ? <Alert severity="warning" data-testid="order-shipx-unconfirmed">{t.shipx.attemptUnconfirmed}</Alert> : null}
      {labelCanceled ? <Alert severity="warning" data-testid="order-shipx-label-canceled">{order.fulfilmentStatus === 'to_pack' ? t.shipx.labelCanceled : t.shipx.labelCanceledEarlier}</Alert> : null}
      {awaitingPayment ? <Typography color="text.secondary" data-testid="order-shipx-pending">{t.shipx.paymentPending}</Typography> : null}
      {showCreate && sendingMethodSummary !== null ? <Typography color="text.secondary">{sendingMethodSummary}</Typography> : null}
      <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="0.75rem">
        {showCreate ? (
          <Button variant="contained" disabled={busy} onClick={() => { setMarkShipped(false); setSendingMethodOverride(undefined); setConfirming('create'); }} data-testid="order-shipx-create">
            {pending ? t.shipx.creating : unconfirmed ? t.sales.continueShipment : t.shipx.create}
          </Button>
        ) : null}
        {showCreate && discardable ? (
          <Button variant="outlined" color="warning" disabled={busy} onClick={() => { setSendingMethodOverride(undefined); setConfirming('discard'); }} data-testid="order-shipx-discard">
            {t.shipx.discardAttempt}
          </Button>
        ) : null}
        {awaitingPayment && onRefresh !== undefined ? <Button variant="outlined" disabled={refreshing} onClick={onRefresh}>{t.sales.refreshInvoice}</Button> : null}
        {canPrint ? (
          <Button variant="outlined" disabled={downloading} onClick={onDownloadLabel} data-testid="order-shipx-label">
            {downloading ? t.shipx.downloadingLabel : t.shipx.printLabel}
          </Button>
        ) : null}
      </Stack>
      {hint === null ? null : <Typography color="text.secondary" data-testid="order-shipx-hint">{hint}</Typography>}
      {failure === null || (labelCanceled && failure.message === t.shipx.labelCanceled) ? null : (
        <Alert severity="error" data-testid="order-shipx-error">
          {failure.message}
          {onCorrectDelivery !== undefined && rejection === 'editable' ? <Button onClick={onCorrectDelivery}>{t.deliveryCorrection.action}</Button> : null}
          {rejection === 'email_or_country' ? <Typography component="div" variant="body2">{t.deliveryCorrection.receiverEmailOrCountry}</Typography> : null}
          {failure.detail === null ? null : <Typography component="div" variant="body2">{t.shipx.errorDetail({ detail: failure.detail })}</Typography>}
        </Alert>
      )}
      <ConfirmDialog
        open={showCreate && confirming === 'create'}
        title={t.shipx.createConfirmTitle}
        body={(
          <>
            {createsShipment ? parcelTemplateField : null}
            {createMethod === undefined ? null : sendingMethodField(createMethod, "order-shipx-create-sending-method")}
            <Typography>{createConfirmBody}</Typography>
            <FormControlLabel
              control={<Checkbox checked={markShipped} onChange={(_event, checked) => setMarkShipped(checked)} />}
              label={order.mode === 'test' ? t.shipx.markShippedTest : t.shipx.markShipped}
            />
          </>
        )}
        confirmLabel={t.shipx.createConfirm}
        cancelLabel={t.common.cancel}
        confirmColor="primary"
        pending={pending}
        onConfirm={() => {
          setConfirming(null);
          onCreate(chosenTemplate, markShipped, createMethod);
        }}
        onClose={() => setConfirming(null)}
        confirmTestId="order-shipx-confirm"
      />
      <ConfirmDialog
        open={showCreate && confirming === 'discard'}
        title={unconfirmed ? t.shipx.discardConfirmTitle : t.shipx.discardClaimConfirmTitle}
        body={(
          <>
            <Typography>{unconfirmed ? t.shipx.discardConfirmBody : t.shipx.discardClaimConfirmBody}</Typography>
            {parcelTemplateField}
            {discardMethod === undefined ? null : sendingMethodField(discardMethod, "order-shipx-discard-sending-method")}
          </>
        )}
        confirmLabel={t.shipx.discardConfirm}
        cancelLabel={t.common.cancel}
        confirmColor="warning"
        pending={discarding}
        onConfirm={() => {
          setConfirming(null);
          onDiscard(parcelTemplate, discardMethod);
        }}
        onClose={() => setConfirming(null)}
        confirmTestId="order-shipx-discard-confirm"
      />
    </Stack>
  );
};
