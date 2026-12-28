import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Checkbox, MenuItem, Paper, Select, Snackbar, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { PanelTextLink } from '../PanelBackLink.js';
import { PRODUCT_TYPES, type Product, type ProductAccessIssues, type ProductStock, type ProductType, type StaffSpace } from '#core/domain/index.js';
import { actions } from '../../../api.js';
import { PanelPage, ResponsiveTable, StatusView } from '../../../components/layout/index.js';
import { PanelListSection } from '../../../components/layout/PanelListSection.js';
import { FilterChips } from '../../../components/ui/FilterChips.js';
import { ListCover } from '../../../components/ui/ListRow.js';
import { PlusIcon } from '../../../components/ui/account-icons.js';
import { RowActionsMenu } from '../RowActionsMenu.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { CopyField } from '../../../components/ui/CopyField.js';
import { ListPagination, usePagedList } from '../../../components/ui/ListPagination.js';
import { matchesQuery, SearchField, useDebouncedValue } from '../../../components/ui/SearchField.js';
import { localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { copyText } from '../../../lib/clipboard.js';
import { formatPrice } from '../../../lib/format.js';
import { DeleteProductDraftDialog } from './DeleteProductDraftAction.js';
import { productTypeLabel } from './product-type.js';
import { productStockSummary } from './ProductStockSection.js';
import { ListRowSecondary, ListRowTitle, OfferMutedText, OfferTag, OfferTagList, ProductsTableFrame, ProductsTableProduct, ProductsTableText, StatusPill, VisuallyHidden } from '../../../theme.js';

const parseTypeFilter = (value: string): ProductType | 'all' => PRODUCT_TYPES.find((type) => type === value) ?? 'all';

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
  const [copied, setCopied] = useState(false);
  const [copyFallbackUrl, setCopyFallbackUrl] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<'publish' | 'unpublish' | 'delete' | null>(null);
  const prices = useQuery(actions.productPrices(product.id));
  const downloads = useQuery({ ...actions.productDownloadAssets(product.id), enabled: product.type === 'digital_download' });
  const refresh = async () => {
    setConfirmation(null);
    await Promise.all([queryClient.invalidateQueries(actions.productsInvalidates()), queryClient.invalidateQueries(actions.publicOfferInvalidates())]);
  };
  const publishProduct = useMutation({ ...actions.publishProduct, onSuccess: refresh });
  const unpublishProduct = useMutation({ ...actions.unpublishProduct, onSuccess: refresh });
  const activePrice = prices.data?.prices.find((price) => price.active && price.imported !== true);
  const productSpaces = spaces.filter((space) => space.visibility === 'product' && space.productIds.includes(product.id));
  const fileCount = downloads.data?.assets.filter((asset) => asset.status === 'ready' && !asset.supersededAt).length ?? 0;
  const hasDelivery = product.type === 'physical' || product.accessItems.length > 0 || productSpaces.length > 0 || fileCount > 0;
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
  const priceLabel = activePrice === undefined ? null : formatPrice(activePrice.amountCents, activePrice.currency, language);
  const statusLabel = product.published ? t.products.published : t.products.draft;
  const nothingAfterPurchase = !hasDelivery && !deliveryPending && !deliveryError;
  const mutationError = publishProduct.isError || unpublishProduct.isError;
  return <>
    <TableRow data-testid="product-row" hover selected={selected}>
      <TableCell padding="checkbox" className="ProductsTable-select">
        <Checkbox checked={selected} disabled={disabled} onChange={onSelect} slotProps={{ input: { 'aria-label': `${t.studioEditor.select}: ${product.title}` } }} />
      </TableCell>
      <TableCell>
        <ProductsTableProduct>
          <ListCover src={product.coverUrl ?? null} name={product.title} />
          <ProductsTableText>
            <ListRowTitle component="p"><PanelTextLink to="/panel/products/$productId" params={{ productId: product.id }}>{product.title}</PanelTextLink></ListRowTitle>
            <ListRowSecondary component="p" className="ProductsTable-narrow">{[productTypeLabel(product.type, t), priceLabel, statusLabel].filter((part) => part !== null).join(' · ')}</ListRowSecondary>
            {product.published && nothingAfterPurchase ? <OfferTag warning className="ProductsTable-givesNarrow" title={t.studioEditor.noDelivery}>{t.products.givesNothing}</OfferTag> : null}
          </ProductsTableText>
        </ProductsTableProduct>
        {blockers.length > 0 ? <Box component="details" data-testid={`publish-blockers-${product.id}`}><OfferMutedText component="summary">{t.studioEditor.next}</OfferMutedText>{blockers.map((reason) => <OfferMutedText key={reason} component="p">{reason}</OfferMutedText>)}</Box> : null}
        {issue ? <Box component="details" data-testid="product-access-issues"><OfferMutedText component="summary">{t.products.accessIssuesChip}</OfferMutedText>{[
          { label: t.products.missingCoursesLabel, ids: issue.missingCourseIds },
          { label: t.products.missingModulesLabel, ids: issue.missingModuleIds },
          { label: t.products.missingLessonsLabel, ids: issue.missingLessonIds },
          { label: t.products.unreachableModulesLabel, ids: issue.unreachableModuleIds },
          { label: t.products.unreachableLessonsLabel, ids: issue.unreachableLessonIds },
        ].filter((row) => row.ids.length > 0).map((row) => <OfferMutedText key={row.label} component="p">{row.label}: {row.ids.join(', ')}</OfferMutedText>)}</Box> : null}
        {accessIssuesUnknown ? <OfferMutedText component="p">{t.products.accessIssuesUnknownChip}</OfferMutedText> : null}
      </TableCell>
      <TableCell className="ProductsTable-md">
        <Typography variant="body2" component="span" data-testid={`product-type-${product.id}`}>{productTypeLabel(product.type, t)}</Typography>
      </TableCell>
      <TableCell className="ProductsTable-lg">
        <OfferTagList>
          {product.type === 'physical' ? <OfferTag>{t.shipping.deliveryMethods[product.deliveryMethod]}</OfferTag> : null}
          {product.accessItems.length > 0 ? <OfferTag>{product.accessItems.length} {t.products.accessItemNoun({ count: product.accessItems.length })}</OfferTag> : null}
          {productSpaces.map((space) => <OfferTag key={space.id} title={`${t.studioEditor.spaces}: ${space.name}`}>{space.name}</OfferTag>)}
          {fileCount > 0 ? <OfferTag title={t.studioEditor.readyFiles}>{t.products.readyFileCount({ count: fileCount })}</OfferTag> : null}
          {nothingAfterPurchase ? product.published ? <OfferTag warning title={t.studioEditor.noDelivery}>{t.products.givesNothing}</OfferTag> : <OfferMutedText component="span">{t.products.givesNothingYet}</OfferMutedText> : null}
        </OfferTagList>
        {stock === undefined ? null : <OfferMutedText component="p" data-testid={`product-stock-${product.id}`}>{productStockSummary(stock, t)}</OfferMutedText>}
        {deliveryError ? <OfferMutedText component="p">{t.studioEditor.deliveryUnknown}</OfferMutedText> : null}
      </TableCell>
      <TableCell className="ProductsTable-md" align="right">
        {priceLabel === null ? <OfferMutedText component="span">—</OfferMutedText> : <Typography variant="body2" component="span">{priceLabel}</Typography>}
      </TableCell>
      <TableCell className="ProductsTable-lg">
        {product.salesChannel === 'sales_links_only'
          ? <Typography variant="body2" component="p" data-testid={`product-sales-links-only-${product.id}`}>{t.products.salesChannelSalesLinksOnly}</Typography>
          : <Typography variant="body2" component="p">{t.products.salesChannelPublic}</Typography>}
        {product.visibility === 'unlisted' ? <OfferMutedText component="p">{t.products.unlisted}</OfferMutedText> : null}
      </TableCell>
      <TableCell className="ProductsTable-md">
        <StatusPill tone={product.published ? 'positive' : 'neutral'}>{statusLabel}</StatusPill>
      </TableCell>
      <TableCell align="right" className="ProductsTable-actions">
        <RowActionsMenu
          label={`${t.studioEditor.more}: ${product.title}`}
          actions={[
            { label: t.products.manage, to: `/panel/products/${encodeURIComponent(product.id)}` },
            product.salesChannel === 'sales_links_only' ? null : { label: t.products.copyCheckoutLink, 'data-testid': `copy-checkout-${product.id}`, onSelect: () => void copy() },
            product.published ? null : { label: t.products.publish, disabled: disabled || publishProduct.isPending || blockers.length > 0, onSelect: () => setConfirmation('publish') },
            product.published
              ? { label: t.products.unpublish, disabled: disabled || unpublishProduct.isPending, onSelect: () => setConfirmation('unpublish') }
              : { label: t.products.deleteDraft, destructive: true, onSelect: () => setConfirmation('delete') },
          ]}
        />
        <Snackbar open={copied} autoHideDuration={3000} onClose={() => setCopied(false)} message={t.products.checkoutLinkCopied} />
        <ConfirmDialog open={confirmation === 'publish'} title={t.products.publishConfirmTitle} body={<Stack spacing={1}><Typography>{t.products.publishConfirmIntro}</Typography>{product.salesChannel === 'sales_links_only' ? <Typography>{t.products.salesChannelSalesLinksOnly}</Typography> : <CopyField label={t.products.publishPublicUrl} value={checkoutUrl} testId={`publish-url-${product.id}`} />}<Typography>{t.products.publishActivePrice}: {priceLabel ?? '—'}</Typography></Stack>} cancelLabel={t.common.cancel} confirmLabel={t.products.publishConfirm} pending={publishProduct.isPending} onClose={() => setConfirmation(null)} onConfirm={() => publishProduct.mutate({ id: product.id })} />
        <DeleteProductDraftDialog product={product} open={confirmation === 'delete'} onClose={() => setConfirmation(null)} />
        <ConfirmDialog open={confirmation === 'unpublish'} title={t.products.unpublishConfirmTitle} body={t.products.unpublishConfirmBody} cancelLabel={t.common.cancel} confirmLabel={t.products.unpublishConfirm} pending={unpublishProduct.isPending} onClose={() => setConfirmation(null)} onConfirm={() => unpublishProduct.mutate({ id: product.id })} />
      </TableCell>
    </TableRow>
    {copyFallbackUrl === null && !mutationError ? null : (
      <TableRow className="ProductsTable-notice">
        <TableCell colSpan={PRODUCT_COLUMN_COUNT}>
          {copyFallbackUrl === null ? null : <Stack data-testid={`copy-fallback-${product.id}`}><Alert severity="warning">{t.products.checkoutLinkCopyFailed}</Alert><CopyField label={t.products.publishPublicUrl} hint={t.products.checkoutLinkManualHint} value={copyFallbackUrl} testId={`checkout-url-${product.id}`} /></Stack>}
          {mutationError ? <Alert severity="error">{localizePanelError(publishProduct.error ?? unpublishProduct.error, t)}</Alert> : null}
        </TableCell>
      </TableRow>
    )}
  </>;
};

const PRODUCT_COLUMN_COUNT = 8;

export const ProductsPanel = () => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const products = useQuery(actions.products);
  const accessIssues = useQuery(actions.productAccessIssues);
  const spaces = useQuery(actions.staffSpaces);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft'>('all');
  const [typeFilter, setTypeFilter] = useState<ProductType | 'all'>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkConfirmation, setBulkConfirmation] = useState<boolean | null>(null);
  const [bulkPending, setBulkPending] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const query = useDebouncedValue(search);
  const visibleProducts = [...(products.data?.products ?? [])]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .filter((product) => matchesQuery(query, product.title))
    .filter((product) => statusFilter === 'all' || (statusFilter === 'published' ? product.published : !product.published))
    .filter((product) => typeFilter === 'all' || product.type === typeFilter);
  const paged = usePagedList(visibleProducts, `${query}|${statusFilter}|${typeFilter}`);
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
  const loadedProducts = products.data?.products ?? [];
  const changeStatusFilter = (value: 'all' | 'published' | 'draft') => { setStatusFilter(value); setSelected([]); };
  const pageSelected = paged.pageItems.length > 0 && paged.pageItems.every((product) => selected.includes(product.id));
  const togglePage = (checked: boolean) => setSelected(checked ? paged.pageItems.map((product) => product.id) : []);

  return (
    <PanelPage
      width="studio"
      title={t.navigationGroups.offer}
      description={t.products.pageDescription}
      action={<Button component={Link} to="/panel/products/new" variant="contained" startIcon={<PlusIcon />}>{t.products.create}</Button>}
    >
      {accessIssues.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(accessIssues.error, t), retry: { label: t.common.retry, onRetry: () => void accessIssues.refetch() } }} /> : null}
      {spaces.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(spaces.error, t), retry: { label: t.common.retry, onRetry: () => void spaces.refetch() } }} /> : null}
      <Box id="product-actions" sx={{ scrollMarginTop: '1rem' }}>
      <PanelListSection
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
            <FilterChips
              label={t.products.statusFilterAria}
              value={statusFilter}
              onChange={changeStatusFilter}
              options={[
                { value: 'all', label: t.products.filterAll, count: loadedProducts.length },
                { value: 'published', label: t.products.filterPublished, count: loadedProducts.filter((product) => product.published).length },
                { value: 'draft', label: t.products.filterDraft, count: loadedProducts.filter((product) => !product.published).length },
              ]}
            />
          ),
          actions: (
            <Select
              size="small"
              value={typeFilter}
              onChange={(event) => { setTypeFilter(parseTypeFilter(event.target.value)); setSelected([]); }}
              inputProps={{ 'aria-label': t.products.typeLabel }}
              data-testid="products-type-filter"
            >
              <MenuItem value="all">{t.products.typeFilterAll}</MenuItem>
              {PRODUCT_TYPES.map((type) => <MenuItem key={type} value={type}>{productTypeLabel(type, t)}</MenuItem>)}
            </Select>
          ),
        }}
        status={products.isPending
          ? { kind: 'loading', label: t.products.loading }
          : products.isError
            ? { kind: 'error', message: localizePanelError(products.error, t), retry: { label: t.common.retry, onRetry: () => void products.refetch() } }
            : undefined}
        pagination={visibleProducts.length > 0 ? <ListPagination paged={paged} testId="products-pagination" /> : undefined}
        isEmpty={products.isSuccess && loadedProducts.length === 0}
        empty={<StatusView surface={false} state={{ kind: 'empty', title: t.products.empty }} />}
        noMatches={visibleProducts.length === 0 ? <Typography variant="body1">{t.products.noMatches}</Typography> : undefined}
      >
        <ProductsTableFrame>
        <ResponsiveTable>
        <Table size="small" aria-label={t.navigationGroups.offer}>
          <TableHead>
            <TableRow>
              <TableCell padding="checkbox" className="ProductsTable-select">
                <Checkbox checked={pageSelected} indeterminate={!pageSelected && selected.length > 0} disabled={bulkPending} onChange={(_event, checked) => togglePage(checked)} slotProps={{ input: { 'aria-label': t.products.selectPage } }} />
              </TableCell>
              <TableCell>{t.products.colProduct}</TableCell>
              <TableCell className="ProductsTable-md ProductsTable-type">{t.products.colType}</TableCell>
              <TableCell className="ProductsTable-lg">{t.products.colGives}</TableCell>
              <TableCell className="ProductsTable-md ProductsTable-price" align="right">{t.products.colPrice}</TableCell>
              <TableCell className="ProductsTable-lg ProductsTable-sales">{t.products.colSales}</TableCell>
              <TableCell className="ProductsTable-md ProductsTable-status">{t.products.colStatus}</TableCell>
              <TableCell className="ProductsTable-actions"><VisuallyHidden>{t.products.colActions}</VisuallyHidden></TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
        {paged.pageItems.map((product) => (
          <ProductRow
            key={product.id}
            product={product}
            issue={accessIssues.data?.issues.find((entry) => entry.productId === product.id)}
            stock={products.data?.stock.find((entry) => entry.productId === product.id)}
            spaces={spaces.data?.spaces ?? []}
            spacesPending={spaces.isPending}
            spacesError={spaces.isError}
            accessIssuesUnknown={accessIssues.isError}
            selected={selected.includes(product.id)}
            disabled={bulkPending}
            onSelect={() => setSelected((current) => current.includes(product.id) ? current.filter((id) => id !== product.id) : [...current, product.id])}
          />
        ))}
          </TableBody>
        </Table>
        </ResponsiveTable>
        </ProductsTableFrame>
      </PanelListSection>
      </Box>
    {bulkProgress === null ? null : <Typography role="status">{t.studioEditor.progress(bulkProgress)}</Typography>}
    {bulkError === null ? null : <Alert severity="error">{bulkError}</Alert>}
    {selected.length === 0 ? null : <Paper data-testid="product-bulk-actions" elevation={4} sx={{ position: 'sticky', bottom: 0, p: 2, zIndex: 5 }}><Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}><Typography sx={{ flex: 1 }}>{t.studioEditor.selected({ count: selected.length })}</Typography><Button disabled={bulkPending || !products.data?.products.some((product) => selected.includes(product.id) && !product.published)} onClick={() => setBulkConfirmation(true)}>{t.products.publish}</Button><Button disabled={bulkPending || !products.data?.products.some((product) => selected.includes(product.id) && product.published)} onClick={() => setBulkConfirmation(false)}>{t.products.unpublish}</Button><Button disabled={bulkPending} onClick={() => setSelected([])}>{t.studioEditor.clear}</Button></Stack></Paper>}
    <ConfirmDialog open={bulkConfirmation !== null} title={bulkConfirmation ? t.products.publishConfirmTitle : t.products.unpublishConfirmTitle} body={bulkConfirmation ? t.products.publishConfirmIntro : t.products.unpublishConfirmBody} cancelLabel={t.common.cancel} confirmLabel={bulkConfirmation ? t.products.publish : t.products.unpublish} onClose={() => setBulkConfirmation(null)} onConfirm={() => { if (bulkConfirmation !== null) void runBulk(bulkConfirmation); }} />
    </PanelPage>
  );
};
