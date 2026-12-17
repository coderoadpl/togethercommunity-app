import { Alert, Button, Link, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { orderShipmentAllowed, type OrderListItem } from '#core/domain/index.js';
import { furgonetkaPackageIdSchema, furgonetkaQuoteInputSchema, type FurgonetkaShipmentView } from '#core/domain/furgonetka-fulfilment.js';
import { actions } from '../../../api.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { errorCodeOf, localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatPrice } from '../../../lib/format.js';
import { saveShipmentLabel } from './shipment-label-download.js';

const dimensions = ['lengthCm', 'widthCm', 'heightCm', 'weightKg'] as const;
const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
type QuoteInput = Parameters<typeof actions.furgonetka.quote>[0];
type Quote = Awaited<ReturnType<typeof actions.furgonetka.quote>>;

export const OrderFurgonetka = ({ order, canWrite, canAccept }: { order: OrderListItem; canWrite: boolean; canAccept: boolean }) => {
  const t = useTranslations();
  const m = t.furgonetkaOrder;
  const { language } = useLanguage();
  const queryClient = useQueryClient();
  const orderId = order.id;
  const query = actions.furgonetka.shipment(orderId);
  const stored = useQuery(query);
  const [terms, setTerms] = useState<Pick<FurgonetkaShipmentView, 'packageId' | 'regulations' | 'consent'> | null>(null);
  const [packageInput, setPackageInput] = useState('');
  const [quote, setQuote] = useState<{ input: QuoteInput; price: Quote } | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [confirmDispatch, setConfirmDispatch] = useState(false);
  const [confirmBuy, setConfirmBuy] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; severity: 'success' | 'warning' | 'error' } | null>(null);
  const view = stored.data;
  const displayedTerms = view?.state === 'staged' && terms?.packageId === view.packageId ? terms : null;
  const state = displayedTerms === null ? view?.state : 'regulations_required';
  const canceled = view?.trackingState === 'canceled';
  const quotedPrice = quote === null ? null : formatPrice(quote.price.grossCents, 'PLN', language);
  const disabled = stored.isError && errorCodeOf(stored.error) === 'integration_not_configured';
  if (disabled) return null;
  const canQuote = canWrite && orderShipmentAllowed(order).ok && (state === 'none' || state === 'staged' || state === 'staging' || state === 'charge_failed');
  const canDispatch = !canceled && canWrite && orderShipmentAllowed(order).ok && state === 'bought' && view?.trackingNumber != null;
  const simulation = order.mode === 'test' || order.provider === 'simulated';
  const setShipment = (data: FurgonetkaShipmentView) => {
    const { consent, regulations, ...persisted } = data;
    setTerms(data.state === 'regulations_required' ? { packageId: data.packageId, regulations, consent } : null);
    queryClient.setQueryData(query.queryKey, { ...persisted, state: data.state === 'regulations_required' ? 'staged' : data.state });
  };
  const run = async (op: () => Promise<void>) => {
    setBusy(true);
    setNotice(null);
    try { await queryClient.cancelQueries(query); await op(); }
    catch (error) {
      setNotice({ severity: 'error', text: localizePanelError(error, t) });
      setTerms(null);
      await stored.refetch();
    }
    finally { setBusy(false); }
  };
  const requestQuote = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const contents = text(form, 'contents');
    const receiverCompany = text(form, 'receiverCompany');
    const format = text(form, 'format');
    const parcel = Object.fromEntries(dimensions.flatMap((key) => text(form, key) === '' ? [] : [[key, Number(text(form, key))]]));
    const input = furgonetkaQuoteInputSchema.safeParse({ orderId, parcel: { ...parcel, ...(contents === '' ? {} : { contents }) },
      ...(receiverCompany === '' ? {} : { receiverCompany }), ...(format === '' ? {} : { format }) });
    if (!input.success) { setNotice({ severity: 'error', text: m.invalid }); return; }
    void run(async () => { setQuote({ input: input.data, price: await actions.furgonetka.quote(input.data) }); });
  };
  const refresh = (markShipped = false) => run(async () => {
    setQuote(null);
    setShipment(await actions.furgonetka.refresh({ orderId, markShipped }));
    if (markShipped) await queryClient.invalidateQueries(actions.ordersInvalidates());
  });
  const reconcile = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = furgonetkaPackageIdSchema.safeParse(packageInput.trim());
    if (!parsed.success) { setNotice({ severity: 'error', text: m.invalidPackageId }); return; }
    void run(async () => {
      setQuote(null);
      setShipment(await actions.furgonetka.refresh({ orderId, reconcilePackageId: parsed.data }));
      setPackageInput('');
    });
  };
  const buy = (confirmed: NonNullable<typeof quote>) => run(async () => {
    setQuote(null);
    setShipment(await actions.furgonetka.buy({ ...confirmed.input, confirmation: confirmed.price.handle }));
  });
  return (
    <Stack spacing={1.5} data-testid="order-furgonetka">
      <Typography variant="subtitle1">{m.name}</Typography>
      {stored.isError ? <Alert severity="error">{localizePanelError(stored.error, t)}</Alert> : null}
      {notice === null ? null : <Alert severity={notice.severity}>{notice.text}</Alert>}
      {state === 'staged' || state === 'bought' ? <Typography>{m[state]}</Typography> : null}
      {state === 'reconciliation_required' || state === 'charge_pending' || state === 'charge_failed' ? <Alert severity="warning">{m[state]}</Alert> : null}
      {view?.trackingState === undefined ? null : <Typography>{m.trackingStatus}: {m.trackingStates[view.trackingState]}</Typography>}
      {view?.trackingNumber == null ? null : <Typography>{m.tracking}: {view.trackingNumber}</Typography>}
      {canQuote || state === 'regulations_required' ? <form onSubmit={requestQuote} onChange={() => setQuote(null)}>
        <Stack spacing={1}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            {dimensions.map((key) => <TextField key={key} name={key} label={t.furgonetka[key]} type="number" size="small" disabled={!canQuote || busy}
              slotProps={{ htmlInput: { step: key === 'weightKg' ? 'any' : '1', min: key === 'weightKg' ? '0.01' : '1' } }} />)}
          </Stack>
          <TextField name="contents" label={t.furgonetka.contents} size="small" disabled={!canQuote || busy} />
          {order.shipping?.furgonetka?.carrierCode === 'dpd' && order.shipping.pickupPoint !== null ? <TextField name="receiverCompany" label={m.receiverCompany} size="small" required disabled={!canQuote || busy} /> : null}
          <TextField select onChange={() => setQuote(null)} name="format" label={t.furgonetka.labelMode} defaultValue="" size="small" disabled={!canQuote || busy} slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}>
            <MenuItem value="">{m.workspaceDefault}</MenuItem><MenuItem value="pdf_a6">{t.furgonetka.pdf}</MenuItem>
            <MenuItem value="zpl">{t.furgonetka.zpl}</MenuItem><MenuItem value="digital">{t.furgonetka.digital}</MenuItem>
          </TextField>
          <Button type="submit" variant="outlined" disabled={!canQuote || busy}>{m.quote}</Button>
        </Stack>
      </form> : null}
      {canQuote && quote !== null ? <Stack spacing={1}>
        <Typography>{m.quotePrice}: {quotedPrice}</Typography>
        <Typography variant="body2" color="text.secondary">{m.quoteExpired}</Typography>
        <Button variant="contained" disabled={busy} onClick={() => setConfirmBuy(true)}>{m.buy}</Button>
      </Stack> : null}
      {state === 'regulations_required' ? <Alert severity="warning">
        <Stack spacing={1}>
          <Typography variant="subtitle2">{m.carrierTerms}</Typography>
          {displayedTerms?.regulations?.map((term) => <Stack spacing={0.5} key={`${term.service}-${term.version}`}>
            <Typography>{term.name} · {term.version}</Typography>
            {term.content == null ? null : <Typography variant="body2">{term.content}</Typography>}
            {term.documents.map((document) => <Stack key={`${document.url}-${document.name}`}>
              <Link href={document.url} target="_blank" rel="noreferrer noopener">{document.name}</Link>
              {document.additionalContent === null ? null : <Typography variant="body2">{document.additionalContent}</Typography>}
            </Stack>)}
          </Stack>)}
          {canAccept && displayedTerms?.consent !== undefined ? <>
            <Typography variant="body2">{m.buyAfterTerms}</Typography>
            <Button disabled={busy} onClick={() => {
              if (displayedTerms.consent === undefined) return;
              const consent = displayedTerms.consent;
              void run(async () => {
                setQuote(null);
                const result = await actions.furgonetka.accept({ orderId, consent });
                setShipment(result);
                if (result.state === 'staged' || result.state === 'charge_failed') setNotice({ severity: 'success', text: m.accepted });
              });
            }}>{m.accept}</Button>
          </> : <Typography variant="body2">{m.ownerMustAccept}</Typography>}
        </Stack>
      </Alert> : null}
      {canWrite && state === 'reconciliation_required' && view?.packageId === null ? <form onSubmit={reconcile}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <TextField size="small" label={m.packageId} value={packageInput} onChange={(event) => setPackageInput(event.target.value)} disabled={busy} />
          <Button type="submit" variant="outlined" disabled={busy || packageInput.trim() === ''}>{m.reconcilePackage}</Button>
        </Stack>
      </form> : null}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
        {canWrite && state !== undefined && state !== 'none' ? <Button disabled={busy} onClick={() => void refresh()}>{m.refresh}</Button> : null}
        {canWrite && state === 'staging' ? <Button disabled={busy} onClick={() => setConfirmDiscard(true)}>{m.discard}</Button> : null}
        {canWrite && state === 'bought' && !canceled ? <Button disabled={busy} onClick={() => void run(async () => {
          if (view?.format === 'digital') {
            const data = await actions.furgonetka.sendingCode(orderId);
            setCode(data.code);
            if (data.code === null) setNotice({ severity: 'warning', text: m.codePending });
          } else {
            const file = await actions.furgonetka.label(orderId);
            if (file === null) setNotice({ severity: 'warning', text: m.labelPending });
            else saveShipmentLabel(file);
          }
        })}>{view?.format === 'digital' ? m.showCode : m.label}</Button> : null}
        {canDispatch ? <Button disabled={busy} variant="outlined" onClick={() => setConfirmDispatch(true)}>{m.markShipped}</Button> : null}
      </Stack>
      {code === null || canceled ? null : <Typography component="output">{m.code}: {code}</Typography>}
      <ConfirmDialog open={confirmBuy && canQuote && quote !== null} title={m.buy} body={t.sales.confirmShipmentPurchase({ price: quotedPrice ?? '' })}
        cancelLabel={t.common.cancel} confirmLabel={m.buy} pending={busy} onClose={() => setConfirmBuy(false)}
        onConfirm={() => { setConfirmBuy(false); if (quote !== null) void buy(quote); }} />
      <ConfirmDialog open={confirmDiscard && state === 'staging'} title={m.discard} body={t.sales.discardLocalShipment}
        cancelLabel={t.common.cancel} confirmLabel={m.discard} pending={busy} onClose={() => setConfirmDiscard(false)}
        onConfirm={() => { setConfirmDiscard(false); void run(async () => { setQuote(null); setShipment(await actions.furgonetka.discard(orderId)); }); }} />
      <ConfirmDialog open={confirmDispatch && canDispatch} title={m.dispatchTitle} body={<Stack spacing={1}>
        <Typography>{simulation ? m.dispatchTest : m.dispatchLive}</Typography>
        <TextField label={t.shipping.shipCarrier} value={t.shipping.carriers.furgonetka} slotProps={{ input: { readOnly: true } }} />
        <TextField label={t.shipping.shipTracking} value={view?.trackingNumber ?? ''} slotProps={{ input: { readOnly: true } }} />
      </Stack>}
        cancelLabel={t.common.cancel} confirmLabel={m.markShipped} pending={busy} onClose={() => setConfirmDispatch(false)}
        onConfirm={() => { setConfirmDispatch(false); void refresh(true); }} />
    </Stack>
  );
};
