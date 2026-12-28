import { useState, type FormEvent } from 'react';
import { Alert, Button, Checkbox, Divider, FormControlLabel, Link, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { furgonetkaSlotSchema, type FurgonetkaSlot, type FurgonetkaSlotView } from '#core/domain/furgonetka.js';
import { actions } from '../../../api.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { SectionCard } from '../../../components/layout/index.js';
import { errorCodeOf, localizePanelError, useTranslations } from '../../../i18n/index.js';

const senderFields = ['name', 'company', 'email', 'phone', 'street', 'city', 'postcode'] as const;
const dimensions = ['lengthCm', 'widthCm', 'heightCm', 'weightKg'] as const;
const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

const SlotSettings = ({ slot, view, canEdit, inherited, organizationSuspended, redirectUri, checkoutOrigin, refresh }: {
  slot: FurgonetkaSlot;
  view: FurgonetkaSlotView;
  canEdit: boolean;
  inherited: boolean;
  organizationSuspended: boolean;
  redirectUri: string;
  checkoutOrigin: string;
  refresh(): Promise<unknown>;
}) => {
  const t = useTranslations();
  const m = t.furgonetka;
  const [replaceCompany, setReplaceCompany] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ severity: 'error' | 'success' | 'warning'; text: string } | null>(null);
  const origin = new URL(redirectUri).origin;
  const canonical = window.location.origin === origin;
  const [confirmRotation, setConfirmRotation] = useState(false);
  const showWebhook = canEdit && !inherited && canonical && view.status === 'connected';
  const webhook = useQuery({ ...actions.furgonetka.webhook(slot), enabled: showWebhook, retry: false, gcTime: 0 });
  const rerun = async (action: () => Promise<unknown>, warning?: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await action();
      setNotice(warning === undefined ? { severity: 'success', text: t.common.saved } : { severity: 'warning', text: warning });
      await refresh();
    } catch (error) {
      setNotice((current) => current?.severity === 'warning' ? current : { severity: 'error', text: localizePanelError(error, t) });
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>, action: (form: FormData) => Promise<unknown>) => {
    event.preventDefault();
    const target = event.currentTarget;
    const form = new FormData(target);
    void rerun(async () => { await action(form); target.reset(); });
  };
  const defaults = view.defaults;
  const senderLabels = { name: t.shipx.senderName, company: t.shipx.senderCompany, email: t.shipx.senderEmail, phone: t.shipx.senderPhone,
    street: t.shipx.senderStreet, city: t.shipx.senderCity, postcode: t.shipx.senderPostCode };
  const connect = async () => {
    const { url } = await actions.furgonetka.start({ slot, ...(replaceCompany ? { replaceCompany: true } : {}) });
    window.location.assign(url);
  };
  const rotateWebhook = async () => {
    try {
      await actions.furgonetka.rotateWebhook(slot);
    } finally {
      await webhook.refetch();
    }
  };
  const disabled = !canEdit || busy;
  const connectionDisabled = disabled || inherited;
  const mapDisabled = disabled || organizationSuspended || (inherited && view.companyId === null);
  return (
    <Stack spacing={2}>
      <Typography data-testid={`furgonetka-${slot}-status`}>{m[view.status]}</Typography>
      {view.companyId === null ? null : (
        <Typography variant="body2" color="text.secondary" data-testid={`furgonetka-${slot}-company-id`}>
          {`${m.companyIdLabel}: ${String(view.companyId)}`}
        </Typography>
      )}
      {view.registration === 'renew_required' ? <Alert severity="warning" data-testid={`furgonetka-${slot}-registration`}>{m.registrationRenew}</Alert> : null}
      {notice === null ? null : <Alert severity={notice.severity}>{notice.text}</Alert>}
      {!canEdit ? null : <>
        <form method="post" onSubmit={(event) => submit(event, (form) => actions.furgonetka.configure({ slot, app: { clientId: text(form, 'clientId'), clientSecret: text(form, 'clientSecret') } }))}>
          <Stack spacing={1.5}>
            <TextField name="clientId" label={m.clientId} helperText={view.clientId ?? undefined} required disabled={connectionDisabled} />
            <TextField name="clientSecret" label={m.clientSecret} helperText={view.clientSecret ?? undefined} required type="password" autoComplete="new-password" disabled={connectionDisabled} />
            <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} type="submit" disabled={connectionDisabled}>{m.saveApp}</Button>
          </Stack>
        </form>
        {inherited ? null : canonical ? <Stack spacing={1} direction="row" useFlexGap sx={{ flexWrap: 'wrap' }}>
          <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => void rerun(connect)} disabled={connectionDisabled || view.status === 'not_configured'}>{m.connect}</Button>
          {view.companyId === null ? null : <FormControlLabel control={<Checkbox checked={replaceCompany} onChange={(_, checked) => setReplaceCompany(checked)} disabled={connectionDisabled} />} label={m.replaceCompany} />}
          {view.status !== 'connected' && view.status !== 'reconnect_required' ? null : <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => void rerun(() => actions.furgonetka.disconnect({ slot }), m.disconnectUnconfirmed)} disabled={connectionDisabled}>{m.disconnect}</Button>}
        </Stack> : <Link href={`${origin}/panel/integrations#carriers`}>{m.openCanonical}</Link>}
        <Divider />
        <Typography variant="subtitle1">{m.mapHeading}</Typography>
        {view.map === null ? null : <Typography>{m[view.map.status]}</Typography>}
        {canonical && checkoutOrigin.startsWith('https://') ? <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => void rerun(() => actions.furgonetka.createMapClient({ slot }))} disabled={mapDisabled || view.status !== 'connected' || view.map?.status === 'configured'}>{m.createMap}</Button> : null}
        <form method="post" onSubmit={(event) => submit(event, (form) => actions.furgonetka.configure({ slot, map: { apiKey: text(form, 'apiKey'), origin: checkoutOrigin } }))}>
          <Stack spacing={1.5}>
            <TextField name="apiKey" label={m.mapKey} type="password" autoComplete="new-password" required disabled={mapDisabled} />
            <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} type="submit" disabled={mapDisabled}>{m.saveMap}</Button>
          </Stack>
        </form>
        <Divider />
        {showWebhook && !(webhook.isError && errorCodeOf(webhook.error) === 'integration_not_configured') ? <>
          <Typography variant="subtitle1">{m.webhookHeading}</Typography>
          <Typography variant="body2">{m.webhookHelp}</Typography>
          {webhook.isError ? <Alert severity="error">{localizePanelError(webhook.error, t)}</Alert> : null}
          {webhook.data?.url == null ? null : <TextField label={m.webhookUrl} value={webhook.data.url} slotProps={{ htmlInput: { readOnly: true } }} />}
          {webhook.data?.url == null ? null : <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => void navigator.clipboard?.writeText(webhook.data?.url ?? '')}>{m.copyWebhook}</Button>}
          {webhook.data === undefined ? null : <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} disabled={disabled} onClick={() => {
            if (webhook.data.url !== null) { setConfirmRotation(true); return; }
            void rerun(rotateWebhook);
          }}>{webhook.data.url === null ? m.generateWebhook : m.rotateWebhook}</Button>}
          <ConfirmDialog open={confirmRotation} title={m.rotateWebhook} body={m.rotateWebhookWarning} cancelLabel={t.common.cancel} confirmLabel={m.rotateWebhook} pending={busy}
            onClose={() => setConfirmRotation(false)} onConfirm={() => {
              setConfirmRotation(false);
              void rerun(rotateWebhook);
            }} />
          <Divider />
        </> : null}
        <Typography variant="subtitle1">{m.defaultsHeading}</Typography>
        <Typography variant="body2" color="text.secondary">{t.integrations.sellerIdentityFurgonetka}</Typography>
        <form method="post" onSubmit={(event) => submit(event, (form) => {
          const company = text(form, 'company');
          const sendingPoints = Object.fromEntries(text(form, 'sendingPoints').split('\n').filter(Boolean).map((line) => {
            const separator = line.indexOf('=');
            const carrier = separator < 0 ? '' : line.slice(0, separator).trim();
            return [carrier, line.slice(separator + 1).trim() || null];
          }));
          return actions.furgonetka.configure({ slot, defaults: {
            sender: { name: text(form, 'name'), ...(company ? { company } : {}), email: text(form, 'email'), phone: text(form, 'phone'), street: text(form, 'street'), city: text(form, 'city'), postcode: text(form, 'postcode') },
            sendingPoints,
            parcel: { lengthCm: Number(text(form, 'lengthCm')), widthCm: Number(text(form, 'widthCm')), heightCm: Number(text(form, 'heightCm')), weightKg: Number(text(form, 'weightKg')), contents: text(form, 'contents') || undefined },
            labelMode: text(form, 'labelMode') === 'digital' ? 'digital' : 'printed',
            printFormat: text(form, 'printFormat') === 'zpl' ? 'zpl' : 'pdf_a6',
          } });
        })}>
          <Stack key={JSON.stringify(defaults)} spacing={1.5}>
            {senderFields.map((field) => <TextField key={field} name={field} label={senderLabels[field]} defaultValue={defaults?.sender[field] ?? ''} required={field !== 'company'} disabled={connectionDisabled} />)}
            <TextField name="sendingPoints" label={m.sendingPoints} helperText={m.sendingPointsHint} defaultValue={Object.entries(defaults?.sendingPoints ?? {}).map(([carrier, point]) => `${carrier}=${point ?? ''}`).join('\n')} multiline disabled={connectionDisabled} />
            <Stack spacing={1} direction={{ xs: 'column', sm: 'row' }}>
              {dimensions.map((field) => <TextField key={field} name={field} label={m[field]} defaultValue={defaults?.parcel[field] ?? ''} type="number" slotProps={{ htmlInput: { step: 'any', min: '0.01' } }} required disabled={connectionDisabled} />)}
            </Stack>
            <TextField name="contents" label={m.contents} defaultValue={defaults?.parcel.contents ?? ''} disabled={connectionDisabled} />
            <TextField select name="labelMode" label={m.labelMode} defaultValue={defaults?.labelMode ?? 'printed'} disabled={connectionDisabled}>
              <MenuItem value="printed">{m.printed}</MenuItem><MenuItem value="digital">{m.digital}</MenuItem>
            </TextField>
            <TextField select name="printFormat" label={m.printFormat} defaultValue={defaults?.printFormat ?? 'pdf_a6'} disabled={connectionDisabled}>
              <MenuItem value="pdf_a6">{m.pdf}</MenuItem><MenuItem value="zpl">{m.zpl}</MenuItem>
            </TextField>
            <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} type="submit" disabled={connectionDisabled}>{m.saveDefaults}</Button>
          </Stack>
        </form>
      </>}
    </Stack>
  );
};

export const FurgonetkaSettingsCard = ({ canEdit, initialSlot = 'production' }: { canEdit: boolean; initialSlot?: FurgonetkaSlot }) => {
  const t = useTranslations();
  const m = t.furgonetka;
  const [slot, setSlot] = useState<FurgonetkaSlot>(initialSlot);
  const queryClient = useQueryClient();
  const settings = useQuery({ ...actions.furgonetka.settings, retry: false });
  const refresh = () => Promise.all([
    settings.refetch(), queryClient.invalidateQueries(actions.furgonetka.services(slot)),
    queryClient.invalidateQueries(actions.publicPaymentConfig),
  ]);
  const result = new URLSearchParams(window.location.search).get('furgonetka');
  if (settings.isError && errorCodeOf(settings.error) === 'integration_not_configured') return null;
  const inherited = settings.data?.source === 'organization';
  const organizationSuspended = inherited && settings.data?.organizationStatus === 'suspended';
  return <SectionCard title={m.name} description={m.description} data-testid="furgonetka-settings">
    {settings.isError ? <Alert severity="error">{localizePanelError(settings.error, t)}</Alert> : null}
    {settings.data === undefined ? null : <Stack spacing={2}>
      {result === 'failed' ? <Alert severity="warning">{m.connectFailed}</Alert> : result === 'denied' ? <Alert severity="info">{m.connectDenied}</Alert> : result === 'connected' ? <Alert severity="success">{m.connected}</Alert> : null}
      {inherited ? (
        <Alert severity={organizationSuspended ? 'warning' : 'info'} data-testid="furgonetka-inherited-notice">
          {organizationSuspended ? m.inheritedSuspendedNotice : m.inheritedNotice}
        </Alert>
      ) : <>
        <TextField label={m.redirectUri} value={settings.data.redirectUri} slotProps={{ htmlInput: { readOnly: true } }} />
        <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => void navigator.clipboard?.writeText(settings.data?.redirectUri ?? '')}>{m.copyUri}</Button>
      </>}
      <TextField select label={m.connection} value={slot} onChange={(event) => setSlot(furgonetkaSlotSchema.parse(event.target.value))}>
        <MenuItem value="production">{m.production}</MenuItem><MenuItem value="sandbox">{m.sandbox}</MenuItem>
      </TextField>
      <SlotSettings
        key={slot}
        slot={slot}
        view={settings.data.slots[slot]}
        canEdit={canEdit}
        inherited={inherited}
        organizationSuspended={organizationSuspended}
        redirectUri={settings.data.redirectUri}
        checkoutOrigin={settings.data.checkoutOrigin ?? new URL(settings.data.redirectUri).origin}
        refresh={refresh}
      />
    </Stack>}
  </SectionCard>;
};
