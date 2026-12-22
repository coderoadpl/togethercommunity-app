import { useEffect, useState } from 'react';
import { z } from 'zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProductPrice } from '#core/domain/index.js';
import { actions } from '../../../api.js';
import { resolveInvoiceVat, resolveSellableOneTimePrice } from '#core/domain/index.js';
import { Alert, Button, FormControlLabel, MenuItem, Stack, Switch, TextField, Typography } from '@mui/material';
import { SALES_LINK_TIME_ZONE, salesLinkInputSchema, type Product, type SalesLink } from '#core/domain/index.js';
import { SectionCard } from '../../../components/layout/index.js';
import { MarkdownEditor } from '../../../components/ui/MarkdownEditor.js';
import { useTranslations } from '../../../i18n/index.js';
import { formatValidityTime, parseValidityTime } from './validity-time.js';

type SalesLinkInput = Parameters<typeof salesLinkInputSchema.parse>[0];

const useBundlePrices = (productIds: string[]) => {
  const queryClient = useQueryClient();
  const key = JSON.stringify(productIds);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; attempt: number; prices: ProductPrice[][]; error: boolean } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const ids = z.array(z.string()).parse(JSON.parse(key));
    void Promise.all(ids.map((id) => queryClient.fetchQuery(actions.productPrices(id))))
      .then((results) => { if (!cancelled) setResult({ key, attempt, prices: results.map((value) => value.prices), error: false }); })
      .catch(() => { if (!cancelled) setResult({ key, attempt, prices: [], error: true }); });
    return () => { cancelled = true; };
  }, [queryClient, key, attempt]);
  const current = result?.key === key && result.attempt === attempt ? result : null;
  return { prices: current?.prices ?? [], pending: current === null, error: current?.error === true, retry: () => setAttempt((value) => value + 1) };
};

export const SalesLinkEditor = ({ salesLink, products, initialProductId, onSave, onCancel, pending = false, error }: {
  initialProductId?: string | undefined;
  salesLink: SalesLink | null;
  products: Product[];
  onSave: (input: ReturnType<typeof salesLinkInputSchema.parse>) => void;
  onCancel: () => void;
  pending?: boolean;
  error?: string | undefined;
}) => {
  const t = useTranslations();
  const [title, setTitle] = useState(salesLink?.title ?? '');
  const [heading, setHeading] = useState(salesLink?.heading ?? '');
  const [slug, setSlug] = useState(salesLink?.slug ?? '');
  const [description, setDescription] = useState(salesLink?.description ?? '');
  const [productIds, setProductIds] = useState(salesLink?.productIds ?? (products.some((product) => product.id === initialProductId && product.type !== 'membership') && initialProductId !== undefined ? [initialProductId] : []));
  const settings = useQuery(actions.tenantSettings);
  const bundlePrices = useBundlePrices(productIds);
  const selectedProducts = productIds.map((id) => products.find((product) => product.id === id));
  const resolutions = selectedProducts.map((product, index) => resolveSellableOneTimePrice(bundlePrices.prices[index] ?? [], undefined, product?.currency));
  const prices = resolutions.flatMap((resolution) => resolution.kind === 'selected' ? [resolution.price] : []);
  const prerequisites = [
    ...(productIds.length === 0 || selectedProducts.some((product) => product === undefined || !product.published || product.type === 'membership') ? [t.studioEditor.unpublished] : []),
    ...(bundlePrices.pending || settings.isPending ? [t.studioEditor.checking] : []),
    ...(bundlePrices.error || settings.isError ? [t.studioEditor.priceUnavailable] : []),
    ...(!bundlePrices.pending && !bundlePrices.error && resolutions.some((resolution) => resolution.kind !== 'selected') ? [t.studioEditor.singlePrice] : []),
    ...(new Set(prices.map((price) => price.currency)).size > 1 ? [t.studioEditor.currencies] : []),
    ...(selectedProducts.some((product) => product?.vatRate == null && (settings.data === undefined || !resolveInvoiceVat(settings.data.settings).ok)) ? [t.studioEditor.vatMissing] : []),
  ];
  const [active, setActive] = useState(salesLink?.active ?? false);
  const [listed, setListed] = useState(salesLink?.listed ?? false);
  const [validFrom, setValidFrom] = useState(formatValidityTime(salesLink?.validFrom ?? null, SALES_LINK_TIME_ZONE));
  const [validTo, setValidTo] = useState(formatValidityTime(salesLink?.validTo ?? null, SALES_LINK_TIME_ZONE));
  const [variantGroup, setVariantGroup] = useState(salesLink?.variantGroup ?? '');
  const [variantLabel, setVariantLabel] = useState(salesLink?.variantLabel ?? '');
  const [coverUrl, setCoverUrl] = useState(salesLink?.coverUrl ?? '');
  const [cancelReturnUrl, setCancelReturnUrl] = useState(salesLink?.cancelReturnUrl ?? '');
  const [invalid, setInvalid] = useState(false);
  const move = (index: number, step: number) => setProductIds((current) => {
    const result = [...current];
    const selected = result.splice(index, 1)[0];
    if (selected !== undefined) result.splice(index + step, 0, selected);
    return result;
  });
  const save = () => {
    const from = parseValidityTime(validFrom, SALES_LINK_TIME_ZONE);
    const to = parseValidityTime(validTo, SALES_LINK_TIME_ZONE);
    const input: SalesLinkInput = {
      title, heading, slug, description, productIds, active, listed, validFrom: from, validTo: to,
      variantGroup: variantGroup.trim() || null, variantLabel: variantLabel.trim() || null, coverUrl: coverUrl.trim() || null,
      cancelReturnUrl: cancelReturnUrl.trim() === '' ? null : cancelReturnUrl,
    };
    const parsed = salesLinkInputSchema.safeParse(input);
    setInvalid(!parsed.success || from === undefined || to === undefined);
    if (parsed.success && from !== undefined && to !== undefined && (!active || prerequisites.length === 0)) onSave(parsed.data);
  };
  return <SectionCard title={salesLink === null ? t.salesLinks.create : t.salesLinks.edit} description={t.salesLinks.activationHelp} onSubmit={(event) => { event.preventDefault(); save(); }} data-testid="sales-link-editor">
    <TextField label={t.salesLinks.internalTitle} value={title} onChange={(event) => setTitle(event.target.value)} required />
    <TextField label={t.salesLinks.publicHeading} value={heading} onChange={(event) => setHeading(event.target.value)} required />
    <TextField label={t.salesLinks.slug} value={slug} onChange={(event) => setSlug(event.target.value)} required />
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
      <TextField label={t.salesLinks.variantGroup} value={variantGroup} onChange={(event) => setVariantGroup(event.target.value)} fullWidth />
      <TextField label={t.salesLinks.variantLabel} value={variantLabel} onChange={(event) => setVariantLabel(event.target.value)} fullWidth />
    </Stack>
    <Typography variant="caption" color="text.secondary">{t.salesLinks.variantHelp}</Typography>
    <TextField label={t.salesLinks.coverUrl} value={coverUrl} onChange={(event) => setCoverUrl(event.target.value)} slotProps={{ htmlInput: { inputMode: 'url' } }} />
    <Typography component="h3">{t.salesLinks.description}</Typography>
    <MarkdownEditor aria-label={t.salesLinks.description} value={description} onChange={setDescription} minRows={3} maxLength={50000} />
    <Typography component="h3">{t.salesLinks.products}</Typography>
    {productIds.map((id, index) => <Stack key={id} direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
      <Typography sx={{ flex: 1 }}>{index + 1}. {products.find((product) => product.id === id)?.title ?? id}</Typography>
      <Stack direction="row" spacing={1}>
        <Button disabled={index === 0} onClick={() => move(index, -1)} aria-label={`${t.salesLinks.moveUp}: ${index + 1}`}>↑</Button>
        <Button disabled={index === productIds.length - 1} onClick={() => move(index, 1)} aria-label={`${t.salesLinks.moveDown}: ${index + 1}`}>↓</Button>
        <Button color="error" onClick={() => setProductIds((current) => current.filter((value) => value !== id))}>{t.common.remove}</Button>
      </Stack>
    </Stack>)}
    <TextField select label={t.salesLinks.addProduct} value="" onChange={(event) => setProductIds((current) => [...current, event.target.value])}>
      {products.filter((product) => !productIds.includes(product.id) && product.type !== 'membership').map((product) => <MenuItem key={product.id} value={product.id}>{product.title}{product.published ? '' : ` · ${t.products.filterDraft}`}</MenuItem>)}
    </TextField>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
      <TextField type="datetime-local" label={t.salesLinks.validFrom} value={validFrom} onChange={(event) => setValidFrom(event.target.value)} slotProps={{ inputLabel: { shrink: true } }} fullWidth />
      <TextField type="datetime-local" label={t.salesLinks.validTo} value={validTo} onChange={(event) => setValidTo(event.target.value)} slotProps={{ inputLabel: { shrink: true } }} fullWidth />
    </Stack>
    <Typography variant="caption">{t.salesLinks.timezone}: {SALES_LINK_TIME_ZONE}</Typography>
    <TextField label={t.salesLinks.cancelReturnUrl} helperText={t.salesLinks.cancelReturnHelp} value={cancelReturnUrl} onChange={(event) => setCancelReturnUrl(event.target.value)} fullWidth />
    <FormControlLabel control={<Switch checked={listed} onChange={(_, checked) => setListed(checked)} />} label={t.salesLinks.listed} />
    {prerequisites.map((reason) => <Alert role="status" key={reason} severity="info">{reason}</Alert>)}
    {bundlePrices.error || settings.isError ? <Button onClick={() => { bundlePrices.retry(); void settings.refetch(); }}>{t.common.retry}</Button> : null}
    <FormControlLabel control={<Switch checked={active} disabled={!active && prerequisites.length > 0} onChange={(_, checked) => setActive(checked)} />} label={t.salesLinks.active} />
    {invalid ? <Alert severity="error">{t.salesLinks.invalid}</Alert> : null}
    {error === undefined ? null : <Alert severity="error">{error}</Alert>}
    <Stack direction="row" spacing={1}><Button type="submit" variant="contained" disabled={pending || (active && prerequisites.length > 0)}>{t.salesLinks.save}</Button><Button onClick={onCancel} disabled={pending}>{t.common.cancel}</Button></Stack>
  </SectionCard>;
};
