import { useState } from 'react';
import { Alert, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  DEFAULT_SHIPX_COURIER_SENDING_METHOD,
  DEFAULT_SHIPX_LOCKER_SENDING_METHOD,
  SHIPX_COURIER_SENDING_METHODS,
  SHIPX_LOCKER_SENDING_METHODS,
  shipxCourierSendingMethodSchema,
  shipxLockerSendingMethodSchema,
  shipxSenderSchema,
  type ConfigureShipxSlotInput,
  type ShipxEnvironment,
  type ShipxSettingsView,
  type ShipxSlotView,
  type ShipxWorkspaceSettings,
} from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { SectionCard, StatusView } from '../../../components/layout/index.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { useToastOutcome } from '../../../components/ui/Toast.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';

const SENDER_FIELDS = ['name', 'company', 'email', 'phone', 'street', 'buildingNumber', 'city', 'postCode'] as const;

const SLOT_ORDER = ['production', 'sandbox'] as const satisfies readonly ShipxEnvironment[];

type SenderField = (typeof SENDER_FIELDS)[number];

type SenderDraft = Record<SenderField, string>;

interface SlotDraft {
  organizationId: string;
  token: string;
}

interface ShipxDraft extends Partial<Pick<ShipxWorkspaceSettings, 'lockerSendingMethod' | 'courierSendingMethod'>> {
  slots: Record<ShipxEnvironment, SlotDraft>;
  sender: SenderDraft;
}

const emptySender: SenderDraft = { name: '', company: '', email: '', phone: '', street: '', buildingNumber: '', city: '', postCode: '' };

const emptySlot: SlotDraft = { organizationId: '', token: '' };

const draftFrom = (view: ShipxSettingsView | undefined): ShipxDraft => ({
  slots: { sandbox: emptySlot, production: emptySlot },
  sender: view?.sender == null ? emptySender : { ...view.sender, company: view.sender.company ?? '' },
});

const senderBlank = (sender: SenderDraft): boolean => SENDER_FIELDS.every((field) => sender[field].trim() === '');

const slotInput = (slot: SlotDraft): ConfigureShipxSlotInput | undefined => {
  const organizationId = slot.organizationId.trim();
  const token = slot.token.trim();
  if (organizationId === '' && token === '') return undefined;
  return { ...(organizationId === '' ? {} : { organizationId }), ...(token === '' ? {} : { token }) };
};

const slotStored = (view: ShipxSlotView | undefined): boolean => view?.organizationId != null || view?.token != null;

const TrackingWebhook = ({ environment }: { environment: ShipxEnvironment }) => {
  const t = useTranslations();
  const m = t.furgonetka;
  const [confirm, setConfirm] = useState(false);
  const webhook = useMutation({ ...actions.shipxWebhook, gcTime: 0, retry: false });
  const url = webhook.data?.url;
  const request = (rotate: boolean) => webhook.mutate({ environment, rotate });
  return (
    <Stack spacing="0.5rem">
      <Typography variant="body2">{t.shipx.webhookHelp}</Typography>
      {webhook.isError ? <Alert severity="error">{localizePanelError(webhook.error, t)}</Alert> : null}
      {url == null ? null : <TextField label={m.webhookUrl} value={url} slotProps={{ htmlInput: { readOnly: true } }} />}
      <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap' }}>
        {url == null ? null : <Button onClick={() => void navigator.clipboard?.writeText(url)}>{m.copyWebhook}</Button>}
        <Button disabled={webhook.isPending} onClick={() => url == null ? request(url === null) : setConfirm(true)}>
          {url === undefined ? m.webhookHeading : url === null ? m.generateWebhook : m.rotateWebhook}
        </Button>
      </Stack>
      <ConfirmDialog open={confirm} title={m.rotateWebhook} body={t.shipx.rotateWebhookWarning} cancelLabel={t.common.cancel}
        confirmLabel={m.rotateWebhook} pending={webhook.isPending} onClose={() => setConfirm(false)}
        onConfirm={() => { setConfirm(false); request(true); }} />
    </Stack>
  );
};

export const ShipxSettingsCard = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.shipxSettings);
  const [draft, setDraft] = useState<ShipxDraft | null>(null);
  const [invalid, setInvalid] = useState(false);
  const value = draft ?? draftFrom(settings.data);
  const save = useMutation({
    ...actions.shipxConfigure,
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries(actions.shipxSettingsInvalidates()),
      queryClient.invalidateQueries(actions.shipxShipmentInvalidates()),
    ]),
  });
  const clearSlot = (slot: ShipxEnvironment) => save.mutate({ [slot]: { clearCredentials: true } }, {
    onSuccess: () => setDraft((current) => (current === null ? null : { ...current, slots: { ...current.slots, [slot]: emptySlot } })),
  });
  useToastOutcome(save.isSuccess, t.common.saved, save.error === null ? null : localizePanelError(save.error, t));
  const disabled = !canEdit || !settings.isSuccess || save.isPending;
  const inherited = settings.data?.source === 'organization';
  const connectionDisabled = disabled || inherited;
  const senderLabels: Record<SenderField, string> = {
    name: t.shipx.senderName,
    company: t.shipx.senderCompany,
    email: t.shipx.senderEmail,
    phone: t.shipx.senderPhone,
    street: t.shipx.senderStreet,
    buildingNumber: t.shipx.senderBuildingNumber,
    city: t.shipx.senderCity,
    postCode: t.shipx.senderPostCode,
  };
  const change = (patch: Partial<ShipxDraft>) => {
    setInvalid(false);
    setDraft({ ...value, ...patch });
  };
  const changeSlot = (slot: ShipxEnvironment, patch: Partial<SlotDraft>) =>
    change({ slots: { ...value.slots, [slot]: { ...value.slots[slot], ...patch } } });
  const credentialHelper = (stored: ShipxSlotView['token']) =>
    stored === null ? t.shipx.credentialMissing : t.shipx.credentialSaved({ preview: stored.maskedPreview });

  return (
    <SectionCard
      title={t.shipx.settingsHeading}
      description={t.shipx.settingsIntro}
      data-testid="shipx-settings"
      actions={canEdit ? <Button type="submit" variant="contained" disabled={disabled}>{t.shipx.save}</Button> : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (inherited) {
          save.mutate({
            ...(value.lockerSendingMethod === undefined ? {} : { lockerSendingMethod: value.lockerSendingMethod }),
            ...(value.courierSendingMethod === undefined ? {} : { courierSendingMethod: value.courierSendingMethod }),
          }, { onSuccess: () => setDraft(null) });
          return;
        }
        const sender = senderBlank(value.sender)
          ? null
          : shipxSenderSchema.safeParse({ ...value.sender, company: value.sender.company.trim() === '' ? null : value.sender.company });
        if (sender !== null && !sender.success) {
          setInvalid(true);
          return;
        }
        const sandbox = slotInput(value.slots.sandbox);
        const production = slotInput(value.slots.production);
        save.mutate({
          sender: sender === null ? null : sender.data,
          ...(value.lockerSendingMethod === undefined ? {} : { lockerSendingMethod: value.lockerSendingMethod }),
          ...(value.courierSendingMethod === undefined ? {} : { courierSendingMethod: value.courierSendingMethod }),
          ...(sandbox === undefined ? {} : { sandbox }),
          ...(production === undefined ? {} : { production }),
        }, { onSuccess: () => setDraft(null) });
      }}
    >
      {SLOT_ORDER.map((slot) => {
        const stored = settings.data?.[slot];
        return (
          <Stack key={slot} useFlexGap spacing="0.75rem" data-testid={`shipx-slot-${slot}`}>
            <Typography variant="subtitle2" component="h3">{t.shipx.slotHeadings[slot]}</Typography>
            {stored === undefined ? null : (
              <Typography color={stored.configured ? 'success.main' : 'text.secondary'} data-testid={`shipx-${slot}-status`}>
                {stored.configured ? t.shipx.slotConnected : t.shipx.slotNotConnected}
              </Typography>
            )}
            <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="0.75rem">
              <TextField
                label={t.shipx.organizationId}
                value={value.slots[slot].organizationId}
                disabled={connectionDisabled}
                autoComplete="off"
                helperText={credentialHelper(stored?.organizationId ?? null)}
                onChange={(event) => changeSlot(slot, { organizationId: event.target.value })}
                slotProps={{ htmlInput: { inputMode: 'numeric', 'data-testid': `shipx-${slot}-organization-id` } }}
                sx={{ flex: 1 }}
              />
              <TextField
                type="password"
                label={t.shipx.token}
                value={value.slots[slot].token}
                disabled={connectionDisabled}
                autoComplete="new-password"
                helperText={credentialHelper(stored?.token ?? null)}
                onChange={(event) => changeSlot(slot, { token: event.target.value })}
                slotProps={{ htmlInput: { 'data-testid': `shipx-${slot}-token` } }}
                sx={{ flex: 2 }}
              />
            </Stack>
            {canEdit && stored?.configured === true ? <TrackingWebhook key={stored.organizationId?.updatedAt} environment={slot} /> : null}
            {canEdit && !inherited && slotStored(stored) ? (
              <Stack direction="row">
                <Button color="error" variant="outlined" disabled={disabled} onClick={() => clearSlot(slot)} data-testid={`shipx-${slot}-clear-credentials`}>
                  {t.shipx.clearCredentials}
                </Button>
              </Stack>
            ) : null}
          </Stack>
        );
      })}
      <TextField
        select
        id="shipx-locker-sending-method"
        label={t.shipx.lockerSendingMethodLabel}
        helperText={t.shipx.sendingMethodHint}
        value={value.lockerSendingMethod ?? settings.data?.lockerSendingMethod ?? DEFAULT_SHIPX_LOCKER_SENDING_METHOD}
        disabled={disabled}
        onChange={(event) => change({ lockerSendingMethod: shipxLockerSendingMethodSchema.parse(event.target.value) })}
      >
        {SHIPX_LOCKER_SENDING_METHODS.map((method) => <MenuItem key={method} value={method}>{t.shipx.sendingMethods[method]}</MenuItem>)}
      </TextField>
      <TextField
        select
        id="shipx-courier-sending-method"
        label={t.shipx.courierSendingMethodLabel}
        helperText={t.shipx.sendingMethodHint}
        value={value.courierSendingMethod ?? settings.data?.courierSendingMethod ?? DEFAULT_SHIPX_COURIER_SENDING_METHOD}
        disabled={disabled}
        onChange={(event) => change({ courierSendingMethod: shipxCourierSendingMethodSchema.parse(event.target.value) })}
      >
        {SHIPX_COURIER_SENDING_METHODS.map((method) => <MenuItem key={method} value={method}>{t.shipx.sendingMethods[method]}</MenuItem>)}
      </TextField>
      <Typography variant="subtitle2" component="h3">{t.shipx.senderHeading}</Typography>
      <Typography variant="body2" color="text.secondary">{t.integrations.sellerIdentityShipx}</Typography>
      <Typography variant="body2" color="text.secondary" data-testid="shipx-sender-hint">{t.shipx.senderHint}</Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="0.75rem" sx={{ flexWrap: 'wrap' }}>
        {SENDER_FIELDS.map((field) => (
          <TextField
            key={field}
            size="small"
            label={senderLabels[field]}
            value={value.sender[field]}
            disabled={connectionDisabled}
            onChange={(event) => change({ sender: { ...value.sender, [field]: event.target.value } })}
            slotProps={{ htmlInput: { 'data-testid': `shipx-sender-${field}` } }}
            sx={{ minWidth: '12rem', flex: 1 }}
          />
        ))}
      </Stack>
      {invalid ? <Alert severity="error" role="alert">{t.errors.messageValidation}</Alert> : null}
      {settings.isError ? (
        <StatusView state={{ kind: 'error', message: localizePanelError(settings.error, t), retry: { label: t.common.retry, onRetry: () => void settings.refetch() } }} />
      ) : null}
    </SectionCard>
  );
};
