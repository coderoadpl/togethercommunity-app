import { useEffect, useRef, useState } from 'react';
import { Alert, Avatar, Box, Button, Checkbox, Chip, IconButton, Menu, MenuItem, Paper, Snackbar, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { PanelTextLink } from '../PanelBackLink.js';
import type { Product, ProductAccessIssues, ProductStock, StaffSpace } from '#core/domain/index.js';
import { actions } from '../../../api.js';
import { ListSection, PanelPage, StatusView } from '../../../components/layout/index.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { CopyField } from '../../../components/ui/CopyField.js';
import { ListPagination, usePagedList } from '../../../components/ui/ListPagination.js';
import { matchesQuery, SearchField, useDebouncedValue } from '../../../components/ui/SearchField.js';
import { localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { copyText } from '../../../lib/clipboard.js';
import { formatPrice } from '../../../lib/format.js';
import { DeleteProductDraftAction } from './DeleteProductDraftAction.js';
import { productTypeLabel } from './product-type.js';
import { productStockSummary } from './ProductStockSection.js';

const ProductRow = ({ product, issue, stock, spaces, spacesPending, spacesError, accessIssuesUnknown, selected, disabled, onSelect }: {
  product: Product;
  issue?: ProductAccessIssues | undefined;
  stock?: ProductStock | undefined;
  spaces: StaffSpace[];
  spacesPending: boolean;
  spacesError: boolean;
  accessIssuesUnknown: boolean;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const queryClient = useQueryClient();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFallbackUrl, setCopyFallbackUrl] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<'publish' | 'unpublish' | null>(null);
  const prices = useQuery(actions.productPrices(product.id));
  const downloads = useQuery({ ...actions.productDownloadAssets(product.id), enabled: product.type === 'digital_download' });
  const refresh = async () => {
    setConfirmation(null);
    await Promise.all([queryClient.invalidateQueries(actions.productsInvalidates()), queryClient.invalidateQueries(actions.publicOfferInvalidates())]);
  };
  const publishProduct = useMutation({ ...actions.publishProduct, onSuccess: refresh });
  const unpublishProduct = useMutation({ ...actions.unpublishProduct, onSuccess: refresh });
  const activePrice = prices.data?.prices.find((price) => price.active && price.imported !== true);
  const spaceCount = spaces.filter((space) => space.visibility === 'product' && space.productIds.includes(product.id)).length;
  const fileCount = downloads.data?.assets.filter((asset) => asset.status === 'ready' && !asset.supersededAt).length ?? 0;
  const hasDelivery = product.type === 'physical' || product.accessItems.length > 0 || spaceCount > 0 || fileCount > 0;
  const deliveryPending = !hasDelivery && (spacesPending || (product.type === 'digital_download' && downloads.isPending));
  const deliveryError = !hasDelivery && !deliveryPending && (spacesError || (product.type === 'digital_download' && downloads.isError));
  const blockers = product.published ? [] : [
    ...(!hasDelivery ? [deliveryPending ? t.products.publishCheckingDelivery : deliveryError ? t.products.publishDeliveryUnavailable : t.products.publishNeedsDelivery] : []),
    ...(prices.isPending ? [t.products.publishCheckingPrice] : prices.isError ? [t.products.publishPriceUnavailable] : activePrice === undefined ? [t.products.publishNeedsActivePrice] : []),
  ];
  const checkoutUrl = `${window.location.origin}/checkout/${encodeURIComponent(product.id)}`;
  const copy = async () => {
    if (await copyText(checkoutUrl)) { setCopied(true); setCopyFallbackUrl(null); }
    else setCopyFallbackUrl(checkoutUrl);
  };
  return <Paper variant="outlined" data-testid="product-row" sx={{ px: 1, py: 0.75 }}>
    <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} sx={{ alignItems: { md: 'center' }, minHeight: 48 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', minWidth: 0, flex: 1 }}>
        <Checkbox checked={selected} disabled={disabled} onChange={onSelect} slotProps={{ input: { 'aria-label': `${t.studioEditor.select}: ${product.title}` } }} />
        <Avatar variant="rounded" src={product.coverUrl ?? undefined} alt="" sx={{ width: 40, height: 40 }}>{product.title.slice(0, 1)}</Avatar>
        <Stack sx={{ minWidth: 0, flex: 1 }}>
          <PanelTextLink to="/panel/products/$productId" params={{ productId: product.id }} variant="subtitle2">{product.title}</PanelTextLink>
          <Typography variant="caption" color="text.secondary" data-testid={`product-type-${product.id}`}>{productTypeLabel(product.type, t)} · {product.accessItems.length} {t.products.accessItemNoun({ count: product.accessItems.length })}{spaceCount > 0 ? ` · ${t.studioEditor.spaces}: ${spaceCount}` : ''}{fileCount > 0 ? ` · ${t.studioEditor.readyFiles}: ${fileCount}` : ''}</Typography>
          {stock === undefined ? null : <Typography variant="caption" data-testid={`product-stock-${product.id}`}>{productStockSummary(stock, t)}</Typography>}
        </Stack>
      </Stack>
      <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', flexShrink: 0, pl: { xs: 6, md: 0 } }}>
        {activePrice === undefined ? null : <Typography variant="body2">{formatPrice(activePrice.amountCents, activePrice.currency, language)}</Typography>}
        <Chip size="small" color={product.published ? 'success' : 'default'} label={product.published ? t.products.published : t.products.draft} />
        {product.visibility === 'unlisted' ? <Chip size="small" label={t.products.unlisted} /> : null}
        {product.salesChannel === 'sales_links_only' ? <Chip size="small" label={t.products.salesChannelSalesLinksOnly} data-testid={`product-sales-links-only-${product.id}`} /> : <IconButton size="small" aria-label={t.products.copyCheckoutLink} data-testid={`copy-checkout-${product.id}`} onClick={() => void copy()}>↗</IconButton>}
        <Button size="small" component={Link} to={`/panel/products/${encodeURIComponent(product.id)}`}>{t.products.manage}</Button>
        {!product.published ? <Button size="small" disabled={disabled || publishProduct.isPending || blockers.length > 0} onClick={() => setConfirmation('publish')}>{t.products.publish}</Button> : null}
        <IconButton aria-label={`${t.studioEditor.more}: ${product.title}`} onClick={(event) => setMenu(event.currentTarget)}>⋯</IconButton>
      </Stack>
    </Stack>
    <Menu open={menu !== null} anchorEl={menu} onClose={() => setMenu(null)}>
      {product.published ? <MenuItem disabled={disabled || unpublishProduct.isPending} onClick={() => { setMenu(null); setConfirmation('unpublish'); }}>{t.products.unpublish}</MenuItem> : <Box sx={{ px: 2 }}><DeleteProductDraftAction product={product} /></Box>}
    </Menu>
    {product.published && !hasDelivery && !deliveryPending && !deliveryError ? <Alert severity="warning">{t.studioEditor.noDelivery}</Alert> : null}
    {deliveryError ? <Typography variant="caption">{t.studioEditor.deliveryUnknown}</Typography> : null}
    {blockers.length > 0 ? <Box component="details" data-testid={`publish-blockers-${product.id}`}><Typography component="summary" variant="caption">{t.studioEditor.next}</Typography>{blockers.map((reason) => <Typography key={reason} variant="caption" component="p">{reason}</Typography>)}</Box> : null}
    {issue ? <Box component="details" data-testid="product-access-issues"><Typography component="summary">{t.products.accessIssuesChip}</Typography>{[
      { label: t.products.missingCoursesLabel, ids: issue.missingCourseIds },
      { label: t.products.missingModulesLabel, ids: issue.missingModuleIds },
      { label: t.products.missingLessonsLabel, ids: issue.missingLessonIds },
      { label: t.products.unreachableModulesLabel, ids: issue.unreachableModuleIds },
      { label: t.products.unreachableLessonsLabel, ids: issue.unreachableLessonIds },
    ].filter((row) => row.ids.length > 0).map((row) => <Typography key={row.label} component="p" variant="caption">{row.label}: {row.ids.join(', ')}</Typography>)}</Box> : null}
    {accessIssuesUnknown ? <Typography variant="caption">{t.products.accessIssuesUnknownChip}</Typography> : null}
    {copyFallbackUrl === null ? null : <Stack data-testid={`copy-fallback-${product.id}`}><Alert severity="warning">{t.products.checkoutLinkCopyFailed}</Alert><CopyField label={t.products.publishPublicUrl} hint={t.products.checkoutLinkManualHint} value={copyFallbackUrl} testId={`checkout-url-${product.id}`} /></Stack>}
    {publishProduct.isError || unpublishProduct.isError ? <Alert severity="error">{localizePanelError(publishProduct.error ?? unpublishProduct.error, t)}</Alert> : null}
    <Snackbar open={copied} autoHideDuration={3000} onClose={() => setCopied(false)} message={t.products.checkoutLinkCopied} />
    <ConfirmDialog open={confirmation === 'publish'} title={t.products.publishConfirmTitle} body={<Stack spacing={1}><Typography>{t.products.publishConfirmIntro}</Typography>{product.salesChannel === 'sales_links_only' ? <Typography>{t.products.salesChannelSalesLinksOnly}</Typography> : <CopyField label={t.products.publishPublicUrl} value={checkoutUrl} testId={`publish-url-${product.id}`} />}<Typography>{t.products.publishActivePrice}: {activePrice === undefined ? '—' : formatPrice(activePrice.amountCents, activePrice.currency, language)}</Typography></Stack>} cancelLabel={t.common.cancel} confirmLabel={t.products.publishConfirm} pending={publishProduct.isPending} onClose={() => setConfirmation(null)} onConfirm={() => publishProduct.mutate({ id: product.id })} />
    <ConfirmDialog open={confirmation === 'unpublish'} title={t.products.unpublishConfirmTitle} body={t.products.unpublishConfirmBody} cancelLabel={t.common.cancel} confirmLabel={t.products.unpublishConfirm} pending={unpublishProduct.isPending} onClose={() => setConfirmation(null)} onConfirm={() => unpublishProduct.mutate({ id: product.id })} />
  </Paper>;
};

export const ProductsPanel = () => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const products = useQuery(actions.products);
  const accessIssues = useQuery(actions.productAccessIssues);
  const spaces = useQuery(actions.staffSpaces);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft'>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkConfirmation, setBulkConfirmation] = useState<boolean | null>(null);
  const [bulkPending, setBulkPending] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const query = useDebouncedValue(search);
  const visibleProducts = (products.data?.products ?? [])
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .filter((product) => matchesQuery(query, product.title))
    .filter((product) => statusFilter === 'all' || (statusFilter === 'published' ? product.published : !product.published));
  const paged = usePagedList(visibleProducts, `${query}|${statusFilter}`);
  const selectedOnPage = selected.filter((id) => paged.pageItems.some((product) => product.id === id));
  if (selectedOnPage.length !== selected.length) setSelected(selectedOnPage);
  const bulkPublish = useMutation(actions.publishProduct);
  const bulkUnpublish = useMutation(actions.unpublishProduct);
  const runBulk = async (publish: boolean) => {
    const queue = paged.pageItems.filter((product) => selectedOnPage.includes(product.id) && product.published !== publish);
    setBulkConfirmation(null); setBulkPending(true); setBulkError(null); setBulkProgress({ done: 0, total: queue.length });
    let done = 0;
    try {
      for (const product of queue) {
        if (!mounted.current) break;
        try {
          await (publish ? bulkPublish : bulkUnpublish).mutateAsync({ id: product.id });
          done += 1;
          setSelected((current) => current.filter((id) => id !== product.id));
          setBulkProgress({ done, total: queue.length });
        } catch (error) { setBulkError(`${product.title}: ${localizePanelError(error, t)}`); break; }
      }
      await Promise.all([queryClient.invalidateQueries(actions.productsInvalidates()), queryClient.invalidateQueries(actions.publicOfferInvalidates())]);
    } finally { setBulkPending(false); }
  };
  const filterLabels = {
    all: t.products.filterAll,
    published: t.products.filterPublished,
    draft: t.products.filterDraft,
  } as const;

  return (
    <PanelPage
      width="studio"
      title={t.sections.products}
      action={<Stack direction="row" spacing={1}><Button component={Link} to="/panel/products/sales-links">{t.salesLinks.heading}</Button><Button component={Link} to="/panel/products/new" variant="contained">+ {t.common.add}</Button></Stack>}
    >
      {accessIssues.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(accessIssues.error, t), retry: { label: t.common.retry, onRetry: () => void accessIssues.refetch() } }} /> : null}
      {spaces.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(spaces.error, t), retry: { label: t.common.retry, onRetry: () => void spaces.refetch() } }} /> : null}
      <Box id="product-actions" sx={{ scrollMarginTop: '1rem' }}>
      <ListSection
        toolbar={{
          search: (
          <SearchField
            value={search}
            onChange={(value) => { setSearch(value); setSelected([]); }}
            label={t.products.searchPlaceholder}
            placeholder={t.products.searchPlaceholder}
            testId="products-search"
          />
          ),
          filters: (
            <Stack direction="row" useFlexGap spacing="0.4rem" role="group" aria-label={t.products.statusFilterAria}>
              {(['all', 'published', 'draft'] as const).map((value) => (
                <Chip
                  key={value}
                  size="small"
                  clickable
                  variant={statusFilter === value ? 'filled' : 'outlined'}
                  color={statusFilter === value ? 'primary' : 'default'}
                  label={filterLabels[value]}
                  aria-pressed={statusFilter === value}
                  onClick={() => { setStatusFilter(value); setSelected([]); }}
                />
              ))}
            </Stack>
          ),
        }}
        pagination={products.isSuccess && visibleProducts.length > 0 ? <ListPagination paged={paged} testId="products-pagination" /> : undefined}
        isEmpty={products.isSuccess && products.data.products.length === 0}
        empty={<StatusView state={{ kind: 'empty', title: t.products.empty, action: <Button component={Link} to="/panel/products/new">+ {t.common.add}</Button> }} />}
        noMatches={products.isSuccess && products.data.products.length > 0 && visibleProducts.length === 0 ? <Typography variant="body1">{t.products.noMatches}</Typography> : undefined}
      >
        {products.isPending ? (
          <StatusView state={{ kind: 'loading', label: t.products.loading }} />
        ) : products.isError ? (
          <StatusView state={{ kind: 'error', message: localizePanelError(products.error, t), retry: { label: t.common.retry, onRetry: () => void products.refetch() } }} />
        ) : (
          <Stack useFlexGap spacing="1rem">
            {paged.pageItems.map((product) => (
              <ProductRow
                key={product.id}
                product={product}
                issue={accessIssues.data?.issues.find((entry) => entry.productId === product.id)}
                stock={products.data.stock.find((entry) => entry.productId === product.id)}
                spaces={spaces.data?.spaces ?? []}
                spacesPending={spaces.isPending}
                spacesError={spaces.isError}
                accessIssuesUnknown={accessIssues.isError}
                selected={selected.includes(product.id)}
                disabled={bulkPending}
                onSelect={() => setSelected((current) => current.includes(product.id) ? current.filter((id) => id !== product.id) : [...current, product.id])}
              />
            ))}
          </Stack>
        )}
      </ListSection>
      </Box>
    {bulkProgress === null ? null : <Typography role="status">{t.studioEditor.progress(bulkProgress)}</Typography>}
    {bulkError === null ? null : <Alert severity="error">{bulkError}</Alert>}
    {selected.length === 0 ? null : <Paper data-testid="product-bulk-actions" elevation={4} sx={{ position: 'sticky', bottom: 0, p: 2, zIndex: 5 }}><Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}><Typography sx={{ flex: 1 }}>{t.studioEditor.selected({ count: selected.length })}</Typography><Button disabled={bulkPending || !products.data?.products.some((product) => selected.includes(product.id) && !product.published)} onClick={() => setBulkConfirmation(true)}>{t.products.publish}</Button><Button disabled={bulkPending || !products.data?.products.some((product) => selected.includes(product.id) && product.published)} onClick={() => setBulkConfirmation(false)}>{t.products.unpublish}</Button><Button disabled={bulkPending} onClick={() => setSelected([])}>{t.studioEditor.clear}</Button></Stack></Paper>}
    <ConfirmDialog open={bulkConfirmation !== null} title={bulkConfirmation ? t.products.publishConfirmTitle : t.products.unpublishConfirmTitle} body={bulkConfirmation ? t.products.publishConfirmIntro : t.products.unpublishConfirmBody} cancelLabel={t.common.cancel} confirmLabel={bulkConfirmation ? t.products.publish : t.products.unpublish} onClose={() => setBulkConfirmation(null)} onConfirm={() => { if (bulkConfirmation !== null) void runBulk(bulkConfirmation); }} />
    </PanelPage>
  );
};
