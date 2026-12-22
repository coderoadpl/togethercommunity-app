import { ConsumerSalesCard } from './ConsumerSalesCard.js';
import { OrderCancelledChip } from './OrderCancelledChip.js';
import { OrderBillingState, OrderInvoiceRequestState, OrderInvoiceState } from './OrderInvoiceCells.js';
import { OrderMemberIdentity, orderMemberTitle } from './OrderMemberIdentity.js';
import { hasOrderMarkers, OrderMarkers, OrderProductSummary } from './OrderProductSummary.js';
import { RejectedPaymentsSection } from './RejectedPaymentsSection.js';
import { RefundStatusChip } from './OrderRefundJob.js';
import { ChevronIcon } from './refund-icons.js';
import { hasOrderFilters, ORDER_FILTER_KEYS, ORDER_FILTER_VALIDATORS, normalizeOrdersSearchText, orderListFilters, validateOrdersSearch, type OrderFilterKey, type OrderFilters, type OrderSort } from './order-filters.js';
import { lazy, Suspense, useEffect, useRef, useState, type MouseEvent } from 'react';
import { OrderNumber } from './OrderNumber.js';
import { useHeldInvoiceScan } from './use-held-invoice-scan.js';
import type { OrderView } from './order-filters.js';
import {
  Alert,
  Box,
  Button,
  Chip,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  InputLabel,
  Menu,
  MenuItem,
  Paper,
  Select,
  Skeleton,
  Stack,
  TablePagination,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';

import type { FulfilmentStatus, ListLayout, OrderExportFile, OrderExportFormat, OrderListItem } from '#core/domain/index.js';
import { ORDER_SOURCE_FILTER_PREFIX, SALES_LINK_TIME_ZONE, needsInvoiceBillingDetails, orderFulfilmentDisplay } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { GridColumnsDialog } from '../../../components/ui/data-grid/GridColumnsDialog.js';
import { GridFilterBar, type GridFilterChip } from '../../../components/ui/data-grid/GridFilterBar.js';
import type { StudioDataGridProps, StudioGridColumn, StudioGridLeadingColumn } from '../../../components/ui/data-grid/StudioDataGrid.js';
import { loadStudioDataGrid, reloadStudioGridPage } from '../../../components/ui/data-grid/load-studio-data-grid.js';
import { GRID_PAGE_SIZE_OPTIONS, validGridFilters, type GridLayoutSchema } from '../../../components/ui/data-grid/grid-layout.js';
import { useSavedGridLayout } from '../data-grid/use-saved-grid-layout.js';
import { PanelPage, StatusView } from '../../../components/layout/index.js';
import { PanelListSection } from '../../../components/layout/PanelListSection.js';
import { ChevronDownIcon, DownloadIcon, ShieldCheckIcon } from '../../../components/ui/account-icons.js';
import { FilterChips } from '../../../components/ui/FilterChips.js';
import { ListCover } from '../../../components/ui/ListRow.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { ErrorBoundary } from '../../../components/ui/ErrorBoundary.js';
import { SearchField, useDebouncedValue } from '../../../components/ui/SearchField.js';
import { localizeInvoiceError, localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatDateTime, formatPrice } from '../../../lib/format.js';
import { SalesCardAmount, SalesCardControl, SalesCardLine, SalesCardMember, SalesCardOrderLink, SalesCardSummary, SalesDateLink, SalesDateTime, SalesGridMember, SalesListBody, SalesOrderCard, SalesOrderCardList, SalesProductCell, SalesProductText, SalesProductType, StatusPill, type StatusTone, STUDIO_GRID_CONTROL_CLASS, STUDIO_GRID_WRAP_CHIPS_CLASS, StudioGridCellStack, StudioGridChipRow, StudioGridEllipsis, StudioGridNoWrap, StudioGridSkeleton, StudioGridSkeletonFooter, StudioGridSkeletonHeader, StudioGridSkeletonRow, VisuallyHidden } from '../../../theme.js';
import { usePanelContext } from '../panel-context.js';
import { productTypeLabel } from '../products/product-type.js';

const canSendHeldInvoice = (order: OrderListItem): boolean => order.invoice?.ksef?.state === 'held' && !needsInvoiceBillingDetails(order);

const ORDER_COLUMNS = ['member', 'product', 'date', 'kind', 'amount', 'coupon', 'source', 'status', 'fulfilment', 'invoice', 'invoiceRequested', 'billing', 'orderNumber'] as const;
type OrderColumn = (typeof ORDER_COLUMNS)[number];
const OPTIONAL_COLUMNS: readonly OrderColumn[] = ['kind', 'coupon', 'source', 'invoiceRequested', 'billing', 'orderNumber'];
const SORT_FIELDS = { date: 'createdAt', amount: 'amountCents' } as const;
const ORDER_VIEWS = ['all', 'to_pack', 'invoice_requested', 'refunded', 'held'] as const satisfies readonly OrderView[];
const STATUS_TONES: Record<OrderListItem['status'], StatusTone> = { paid: 'positive', pending: 'warning', failed: 'negative', refunded: 'neutral', partially_refunded: 'warning' };
const FULFILMENT_TONES: Record<NonNullable<ReturnType<typeof orderFulfilmentDisplay>>, StatusTone> = { to_pack: 'warning', label_ready: 'info', shipped: 'positive' };

const ORDERS_LAYOUT_SCHEMA: GridLayoutSchema = {
  columns: ORDER_COLUMNS.map((field) => ({ field, visible: !OPTIONAL_COLUMNS.includes(field) })),
  sortFields: Object.keys(SORT_FIELDS),
  filters: ORDER_FILTER_VALIDATORS,
};

const orderSort = (layout: ListLayout): OrderSort | null => {
  const sort = layout.sort;
  if (sort === null) return null;
  return sort.field === 'date' || sort.field === 'amount' ? { field: SORT_FIELDS[sort.field], direction: sort.direction } : null;
};

const saveFile = (file: OrderExportFile) => {
  const url = URL.createObjectURL(new Blob([file.content], { type: file.mimeType }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.filename;
  anchor.click();
  URL.revokeObjectURL(url);
};

const createLazyOrdersGrid = () => lazy(async () => {
  const { StudioDataGrid } = await loadStudioDataGrid();
  return { default: StudioDataGrid<OrderListItem> };
});

const OrdersGridSkeleton = ({ rowCount }: { rowCount: number }) => {
  const t = useTranslations();
  const cells = [12, 34, 18, 12].map((width, index) => (
    <Skeleton key={index} width={`${width}%`} animation={false} />
  ));
  return (
    <StudioGridSkeleton role="status" className="SalesList-flush">
      <VisuallyHidden>{t.dataGrid.loading}</VisuallyHidden>
      <StudioGridSkeletonHeader aria-hidden>{cells}</StudioGridSkeletonHeader>
      {Array.from({ length: Math.min(rowCount, 3) }, (_, index) => (
        <StudioGridSkeletonRow key={index} aria-hidden>{cells}</StudioGridSkeletonRow>
      ))}
      <StudioGridSkeletonFooter aria-hidden><Skeleton width="20%" animation={false} /></StudioGridSkeletonFooter>
    </StudioGridSkeleton>
  );
};

const OrdersGridLoadError = () => {
  const t = useTranslations();
  return <StatusView state={{ kind: 'error', message: t.dataGrid.loadFailed, retry: { label: t.dataGrid.reloadPage, onRetry: reloadStudioGridPage } }} />;
};

const renderOrdersGridLoadError = () => <OrdersGridLoadError />;

const LazyOrdersGrid = (props: StudioDataGridProps<OrderListItem>) => {
  const [OrdersGrid] = useState(createLazyOrdersGrid);
  return (
    <ErrorBoundary fallback={renderOrdersGridLoadError}>
      <Suspense fallback={<OrdersGridSkeleton rowCount={props.rows.length} />}>
        <OrdersGrid {...props} />
      </Suspense>
    </ErrorBoundary>
  );
};

const LazyOrderDetailPage = lazy(async () => ({ default: (await import('./OrderDetailPage.js')).OrderDetailPage }));

export const SalesPanel = () => {
  const t = useTranslations();
  const { language } = useLanguage();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { tenant, userId, impersonating = false } = usePanelContext();
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const docked = useMediaQuery('(min-width:1208px)', { noSsr: true });
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [inspectorLoading, setInspectorLoading] = useState(false);
  const [inspectorError, setInspectorError] = useState<string | null>(null);
  const inspectorVersion = useRef(0);
  const selectInspector = (id: string | null) => { inspectorVersion.current += 1; setInspectorId(id); setInspectorLoading(false); setInspectorError(null); };
  const compact = docked && inspectorId !== null;
  const [exportAnchor, setExportAnchor] = useState<HTMLElement | null>(null);
  const [consumerOpen, setConsumerOpen] = useState(false);
  const [batch, setBatch] = useState<{ sent: number; total: number; failedId: string | null } | null>(null);
  const [batchReturn, setBatchReturn] = useState<{ page: number; pageSize: number; ids: string[]; query: string } | null>(null);
  const canWriteInvoice = tenant.staffRole === 'owner' || tenant.staffRole === 'admin';
  const urlSearch = validateOrdersSearch(useSearch({ strict: false }));
  const saved = useSavedGridLayout({ tenantId: tenant.id, userId, listId: 'orders', schema: ORDERS_LAYOUT_SCHEMA, readOnly: impersonating });
  const layout = saved.layout;
  const [selected, setSelected] = useState<string[]>([]);
  const [sendingSelected, setSendingSelected] = useState(false);
  const [sendConfirmation, setSendConfirmation] = useState<{ ids: string[]; bulk: boolean } | null>(null);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const products = useQuery(actions.products);
  const coupons = useQuery(actions.couponOptions);
  const urlSearchText = urlSearch.search ?? '';
  const [searchDraft, setSearchDraft] = useState({ url: urlSearchText, value: urlSearchText });
  const search = searchDraft.url === urlSearchText || normalizeOrdersSearchText(searchDraft.value) === urlSearchText
    ? searchDraft.value
    : urlSearchText;
  const [packing, setPacking] = useState(false);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [exporting, setExporting] = useState<OrderExportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const debouncedSearch = useDebouncedValue(urlSearchText);
  const [pageSearch, setPageSearch] = useState(debouncedSearch);
  const searchPending = debouncedSearch !== urlSearchText;
  if (searchDraft.url !== urlSearchText) {
    setSearchDraft({ url: urlSearchText, value: search });
  }
  if (searchDraft.url !== urlSearchText || pageSearch !== debouncedSearch) {
    setPageSearch(debouncedSearch);
    selectInspector(null);
    setPage(0);
    setSelected([]);
  }

  const heldView = urlSearch.view === 'held';
  const storedFilters: OrderFilters = hasOrderFilters(urlSearch)
    ? Object.fromEntries(ORDER_FILTER_KEYS.flatMap((key) => (urlSearch[key] === undefined ? [] : [[key, urlSearch[key]]])))
    : validGridFilters(layout.filters, ORDERS_LAYOUT_SCHEMA);
  const filters: OrderFilters = heldView ? Object.fromEntries(Object.entries(storedFilters).filter(([key]) => key !== 'invoice')) : storedFilters;
  useEffect(() => {
    if (heldView && urlSearch.invoice === 'without') void navigate({ to: '/panel/sales', search: { ...urlSearch, invoice: 'with' }, replace: true });
  }, [heldView, urlSearch, navigate]);
  const sort = orderSort(layout);
  const listFilters = orderListFilters(filters, debouncedSearch, sort);
  const inspectorQuery = JSON.stringify({ heldView, listFilters });
  const batchQuery = JSON.stringify({ inspectorQuery, search: urlSearchText });
  const currentBatchView = useRef({ page, pageSize, inspectorOpen: compact, inspectorLoading, query: batchQuery });
  useEffect(() => { currentBatchView.current = { page, pageSize, inspectorOpen: compact, inspectorLoading, query: batchQuery }; }, [page, pageSize, compact, inspectorLoading, batchQuery]);
  if (batchReturn !== null && batchReturn.query !== batchQuery) setBatchReturn(null);
  const [previousInspectorQuery, setPreviousInspectorQuery] = useState({ query: inspectorQuery, hydrated: saved.hydrated });
  if (previousInspectorQuery.query !== inspectorQuery || previousInspectorQuery.hydrated !== saved.hydrated) {
    setPreviousInspectorQuery({ query: inspectorQuery, hydrated: saved.hydrated });
    if (previousInspectorQuery.query !== inspectorQuery && (previousInspectorQuery.hydrated || !saved.hydrated)) selectInspector(null);
  }
  const scan = useHeldInvoiceScan(listFilters, heldView);
  const heldRows = [...scan.rows].sort((a, b) => {
    const difference = sort?.field === 'amountCents' ? a.amountCents - b.amountCents : Date.parse(a.createdAt) - Date.parse(b.createdAt);
    return difference * (sort?.direction === 'asc' ? 1 : -1);
  });
  const orders = useQuery({ ...actions.orders({ ...listFilters, page: page + 1, pageSize }), enabled: !heldView, placeholderData: keepPreviousData });
  const orderPage = heldView ? { orders: heldRows.slice(page * pageSize, (page + 1) * pageSize), total: heldRows.length } : orders.data;
  const listPending = heldView ? scan.isPending : orders.isPending;
  const listError = heldView ? scan.isError && scan.data === undefined : orders.isError;
  const listSuccess = heldView ? scan.data !== undefined : orders.isSuccess;
  const listLoading = heldView ? scan.isFetching : orders.isPlaceholderData;
  const reconciliation = useQuery(actions.orderReconciliation);

  const resetPage = () => { setPage(0); setSelected([]); selectInspector(null); setBatch(null); setBatchReturn(null); };
  const writeUrl = (nextFilters: OrderFilters, nextSearch: string, view?: OrderView) => {
    const value = normalizeOrdersSearchText(nextSearch);
    void navigate({
      to: '/panel/sales',
      search: { ...nextFilters, ...(value === '' ? {} : { search: value }), ...(view === undefined ? {} : { view }) },
      replace: true,
    });
  };
  const changeLayout = (next: ListLayout) => {
    if (orderSort(next)?.field !== sort?.field || orderSort(next)?.direction !== sort?.direction) resetPage();
    saved.change({ ...next, filters });
  };
  const setFilters = (next: OrderFilters) => {
    const clean = validGridFilters(next, ORDERS_LAYOUT_SCHEMA);
    writeUrl(clean, search, urlSearch.view);
    saved.change({ ...layout, filters: clean });
    resetPage();
  };
  const setFilter = (key: OrderFilterKey, value: string) => {
    const rest = Object.fromEntries(Object.entries(filters).filter(([candidate]) => candidate !== key));
    setFilters(value === '' ? rest : { ...rest, [key]: value });
  };

  const sendInvoice = useMutation({
    ...actions.sendInvoice,
    onSuccess: async (_invoice, orderId) => {
      setSelected((current) => current.filter((id) => id !== orderId));
      await queryClient.invalidateQueries(actions.ordersInvalidates());
    },
  });
  const sendSelected = async (orderIds: string[]) => {
    const batchPage = page;
    const batchPageSize = pageSize;
    setBatchReturn(null);
    setSendingSelected(true);
    setBatch({ sent: 0, total: orderIds.length, failedId: null });
    try {
      for (const [index, orderId] of orderIds.entries()) {
        try {
          await sendInvoice.mutateAsync(orderId);
          setBatch({ sent: index + 1, total: orderIds.length, failedId: null });
        } catch {
          setBatch({ sent: index, total: orderIds.length, failedId: orderId });
          const current = currentBatchView.current;
          if (current.query === batchQuery) {
            const ids = orderIds.slice(index);
            if ((current.page !== batchPage || current.pageSize !== batchPageSize) && current.inspectorOpen) {
              setBatchReturn({ page: batchPage, pageSize: batchPageSize, ids, query: batchQuery });
            } else {
              if (current.inspectorLoading) { inspectorVersion.current += 1; setInspectorLoading(false); }
              setSelected(ids);
              setPageSize(batchPageSize);
              setPage(batchPage);
            }
          }
          break;
        }
      }
    } finally {
      setSendingSelected(false);
    }
  };
  const rows = orderPage?.orders ?? [];
  const selectedHeld = rows
    .filter((order) => canSendHeldInvoice(order) && selected.includes(order.id))
    .map((order) => order.id);
  const selectionReady = selected.length > 0 && selectedHeld.length === selected.length;
  const inspectorIndex = rows.findIndex((order) => order.id === inspectorId);
  const inspectorPosition = page * pageSize + inspectorIndex;
  const moveInspector = async (direction: -1 | 1) => {
    const nextPosition = inspectorPosition + direction;
    if (inspectorIndex < 0 || nextPosition < 0 || nextPosition >= (orderPage?.total ?? 0)) return;
    const nextPage = Math.floor(nextPosition / pageSize);
    if (nextPage === page) { selectInspector(rows[inspectorIndex + direction]?.id ?? null); return; }
    if (heldView) { setSelected([]); setPage(nextPage); selectInspector(heldRows[nextPosition]?.id ?? null); return; }
    const version = ++inspectorVersion.current;
    setInspectorLoading(true);
    setInspectorError(null);
    try {
      const next = await queryClient.fetchQuery(actions.orders({ ...listFilters, page: nextPage + 1, pageSize }));
      if (version !== inspectorVersion.current) return;
      setSelected([]);
      setPage(nextPage);
      selectInspector(next.orders[nextPosition % pageSize]?.id ?? null);
    } catch (error) {
      if (version === inspectorVersion.current) setInspectorError(localizePanelError(error, t));
    } finally { if (version === inspectorVersion.current) setInspectorLoading(false); }
  };
  const selectionVersion = inspectorVersion.current;
  const finishQueueAction = (action: 'ship' | 'invoice') => {
    if (selectionVersion === inspectorVersion.current && ((action === 'invoice' && heldView) || (action === 'ship' && filters.fulfilmentStatus === 'to_pack'))) selectInspector(rows[inspectorIndex + 1]?.id ?? rows[inspectorIndex - 1]?.id ?? null);
  };
  const openInspector = (event: MouseEvent<HTMLAnchorElement>, id: string) => {
    if (!docked || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    selectInspector(id);
  };
  const chooseView = (view: OrderView) => {
    const preset: OrderFilters = {
      ...(filters.mode === undefined ? {} : { mode: filters.mode }),
      ...(view === 'to_pack' ? { fulfilmentStatus: 'to_pack' } : view === 'invoice_requested' ? { invoiceRequested: 'yes' } : view === 'refunded' ? { status: 'refunded' } : {}),
    };
    writeUrl(preset, search, view === 'held' ? view : undefined);
    saved.change({ ...layout, filters: preset });
    resetPage();
  };
  const sending = sendInvoice.isPending || sendingSelected;
  const download = async (format: OrderExportFormat) => {
    setExporting(format);
    setExportError(null);
    try {
      saveFile(await queryClient.fetchQuery(actions.ordersExport({ format, ...listFilters })));
    } catch (error) {
      setExportError(localizePanelError(error, t));
    } finally {
      setExporting(null);
    }
  };

  const downloadPackingList = async (fulfilmentStatus: FulfilmentStatus) => {
    setPacking(true);
    setExportError(null);
    try {
      saveFile(await queryClient.fetchQuery(actions.packingList({ format: 'csv', fulfilmentStatus, mode: listFilters.mode ?? 'live' })));
    } catch (error) {
      setExportError(localizePanelError(error, t));
    } finally {
      setPacking(false);
    }
  };

  const statusLabels = {
    paid: t.sales.paid,
    pending: t.sales.pending,
    failed: t.sales.failed,
    refunded: t.sales.refunded,
    partially_refunded: t.sales.partially_refunded,
  } as const;

  const orderStage = (order: OrderListItem): { label: string; tone: StatusTone } => {
    if (order.status !== 'paid') return { label: statusLabels[order.status], tone: STATUS_TONES[order.status] };
    if (order.invoice?.ksef?.state === 'held') return { label: t.sales.waitingForKsef, tone: 'info' };
    const displayFulfilment = orderFulfilmentDisplay(order);
    return displayFulfilment == null
      ? { label: statusLabels.paid, tone: STATUS_TONES.paid }
      : { label: t.shipping.fulfilmentStatuses[displayFulfilment], tone: FULFILMENT_TONES[displayFulfilment] };
  };

  const filterLabels: Record<OrderFilterKey, string> = {
    mode: t.sales.mode,
    status: t.sales.status,
    productId: t.sales.product,
    kind: t.sales.kind,
    couponId: t.sales.coupon,
    source: t.sales.source,
    fulfilmentStatus: t.shipping.fulfilmentFilter,
    invoice: t.sales.invoiceColumn,
    invoiceRequested: t.sales.invoiceRequestedColumn,
    billing: t.sales.invoiceData,
  };
  const filterOptions = (key: OrderFilterKey): { value: string; label: string }[] => {
    switch (key) {
      case 'mode': return [{ value: 'live', label: t.integrations.stripeLiveMode }, { value: 'test', label: t.integrations.stripeTestMode }];
      case 'status': return Object.entries(statusLabels).map(([value, label]) => ({ value, label }));
      case 'productId': return (products.data?.products ?? []).map((product) => ({ value: product.id, label: product.title }));
      case 'kind': return [{ value: 'one_time', label: t.sales.oneTime }, { value: 'recurring', label: t.sales.recurring }];
      case 'couponId': return (coupons.data?.coupons ?? []).map((coupon) => ({ value: coupon.id, label: coupon.code }));
      case 'source': return [{ value: 'none', label: t.sales.noSource }, ...((heldView ? scan.data : orders.data)?.sources ?? []).map((value) => ({ value: `${ORDER_SOURCE_FILTER_PREFIX}${value}`, label: value }))];
      case 'fulfilmentStatus': return [{ value: 'to_pack', label: t.shipping.fulfilmentStatuses.to_pack }, { value: 'shipped', label: t.shipping.fulfilmentStatuses.shipped }];
      case 'invoice': return [{ value: 'with', label: t.sales.invoiceWith }, { value: 'without', label: t.sales.invoiceWithout }];
      case 'invoiceRequested': return (['yes', 'no', 'unknown'] as const).map((value) => ({ value, label: t.sales.invoiceRequestedStates[value] }));
      case 'billing': return [
        { value: 'requested', label: t.sales.withBillingData },
        { value: 'company', label: t.sales.billings.company },
        { value: 'private', label: t.sales.billings.private },
        { value: 'none', label: t.sales.billings.none },
      ];
    }
  };
  const filterValueLabel = (key: OrderFilterKey, value: string): string =>
    filterOptions(key).find((option) => option.value === value)?.label ?? (key === 'source' && value.startsWith(ORDER_SOURCE_FILTER_PREFIX) ? value.slice(ORDER_SOURCE_FILTER_PREFIX.length) : value);
  const isFilterKey = (key: string): key is OrderFilterKey => ORDER_FILTER_KEYS.some((candidate) => candidate === key);
  const renderFilters = (keys: readonly string[]) => keys.filter(isFilterKey).map((key) => {
    const value = filters[key] ?? '';
    const options = filterOptions(key);
    const labelId = `sales-filter-${key}-label`;
    return (
      <FormControl key={key} size="small" fullWidth>
        <InputLabel id={labelId} shrink>{filterLabels[key]}</InputLabel>
        <Select labelId={labelId} label={filterLabels[key]} displayEmpty notched value={options.some((option) => option.value === value) || value === '' ? value : ''}
          onChange={(event) => setFilter(key, event.target.value)} data-testid={`sales-filter-${key}`}>
          <MenuItem value="">{key === 'fulfilmentStatus' ? t.shipping.fulfilmentAll : key === 'invoice' ? t.sales.invoiceAny : t.sales.all}</MenuItem>
          {options.map((option) => <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>)}
        </Select>
      </FormControl>
    );
  });
  const chips: GridFilterChip[] = ORDER_FILTER_KEYS.flatMap((key) => {
    const value = filters[key];
    return value === undefined ? [] : [{
      key,
      label: t.dataGrid.filterChip({ label: filterLabels[key], value: filterValueLabel(key, value) }),
      onRemove: () => setFilter(key, ''),
    }];
  });
  const viewLabels: Record<OrderView, string> = { all: t.sales.all, to_pack: t.shipping.fulfilmentStatuses.to_pack, invoice_requested: t.sales.invoiceRequestedColumn, refunded: t.sales.refunded, held: t.sales.waitingForKsef };
  const activeView: OrderView = urlSearch.view ?? (filters.invoiceRequested === 'yes' ? 'invoice_requested' : filters.fulfilmentStatus === 'to_pack' ? 'to_pack' : filters.status === 'refunded' ? 'refunded' : 'all');
  const productById = new Map((products.data?.products ?? []).map((product) => [product.id, product]));

  const orderLink = (order: OrderListItem) => (
    <SalesDateLink component={Link} to={`/panel/sales/${encodeURIComponent(order.id)}`} onClick={(event: MouseEvent<HTMLAnchorElement>) => openInspector(event, order.id)} aria-label={formatDateTime(order.createdAt, language, SALES_LINK_TIME_ZONE)} data-testid="sales-order-link">
      <SalesDateTime>{formatDateTime(order.createdAt, language, SALES_LINK_TIME_ZONE)}</SalesDateTime>
    </SalesDateLink>
  );
  const orderSource = (order: OrderListItem) => [order.attribution?.utmSource, order.attribution?.utmMedium].filter(Boolean).join(' / ');
  const staffRefundChipLabel = (order: OrderListItem, state: string) => order.staffRefundAmountCents === undefined
    ? t.sales.staffRefund.stateChip({ state })
    : t.sales.staffRefund.listChip({ amount: formatPrice(order.staffRefundAmountCents, order.currency, language), state });
  const statusChips = (order: OrderListItem) => (
    <>
      <StatusPill tone={STATUS_TONES[order.status]} data-tone={STATUS_TONES[order.status]}>{statusLabels[order.status]}</StatusPill>
      <OrderCancelledChip cancelReason={order.cancelReason} refundJobStatus={order.refundJobStatus} />
      {order.cancelReason != null || order.staffRefundStatus === undefined ? null : (
        <RefundStatusChip
          status={order.staffRefundStatus}
          label={staffRefundChipLabel(order, t.sales.staffRefund.states[order.staffRefundStatus])}
          data-testid="sales-staff-refund-chip"
        />
      )}
    </>
  );
  const fulfilmentChip = (order: OrderListItem) => {
    const state = orderFulfilmentDisplay(order);
    return state == null ? null : (
      <StatusPill tone={FULFILMENT_TONES[state]} data-tone={FULFILMENT_TONES[state]} data-testid="sales-fulfilment-chip">{t.shipping.fulfilmentStatuses[state]}</StatusPill>
    );
  };
  const selectBox = (order: OrderListItem) => (
    <SalesCardControl data-testid="sales-ksef-control">
      <Checkbox checked={selected.includes(order.id)} disabled={sending || searchPending}
        slotProps={{ input: { 'aria-label': `${t.sales.sendSelectedToKsef}: ${order.id}` } }}
        onChange={(event) => setSelected((current) => event.target.checked
          ? [...current, order.id] : current.filter((id) => id !== order.id))} />
    </SalesCardControl>
  );
  const billingVisible = layout.columns.some((column) => column.field === 'billing' && column.visible);
  const invoiceRequestedVisible = layout.columns.some((column) => column.field === 'invoiceRequested' && column.visible);
  const invoiceCell = (order: OrderListItem, captions?: { request: boolean; billing: boolean }, testChip = true) => (
    <StudioGridCellStack>
      <OrderInvoiceState order={order} />
      {captions?.request === true ? <OrderInvoiceRequestState order={order} variant="caption" /> : null}
      {captions?.billing === true ? <OrderBillingState order={order} caption /> : null}
      {testChip && order.invoice != null && order.mode === 'test' ? <Chip size="small" label={t.sales.testChip} /> : null}
      {canWriteInvoice && canSendHeldInvoice(order) ? (
        <SalesCardControl data-testid="sales-ksef-control">
          <Button size="small" disabled={sending} onClick={() => setSendConfirmation({ ids: [order.id], bulk: false })}>
            {t.sales.sendToKsef}
          </Button>
        </SalesCardControl>
      ) : null}
    </StudioGridCellStack>
  );
  const sourceVisible = layout.columns.some((column) => column.field === 'source' && column.visible);

  const columnLabels: Record<OrderColumn, string> = {
    orderNumber: t.sales.orderNumber,
    date: t.sales.date,
    member: t.sales.member,
    product: t.sales.product,
    kind: t.sales.kind,
    amount: t.sales.amount,
    coupon: t.sales.coupon,
    source: t.sales.source,
    status: t.sales.status,
    fulfilment: t.shipping.fulfilmentColumn,
    invoice: t.sales.invoiceColumn,
    invoiceRequested: t.sales.invoiceRequestedColumn,
    billing: t.sales.invoiceData,
  };
  const column = (field: OrderColumn, definition: Omit<StudioGridColumn<OrderListItem>, 'field' | 'headerName'>): StudioGridColumn<OrderListItem> =>
    ({ field, headerName: columnLabels[field], sortable: false, ...definition });
  const columns: StudioGridColumn<OrderListItem>[] = [
    column('orderNumber', { width: 152, renderCell: ({ row }) => <OrderNumber id={row.id} shortened copyable={false} /> }),
    column('date', { width: 148, sortable: true, renderCell: ({ row }) => orderLink(row) }),
    column('member', { flex: 1, minWidth: 120, maxWidth: 240, renderCell: ({ row }) => (
      <SalesGridMember title={orderMemberTitle(row, t.deletedContent.member)}><OrderMemberIdentity order={row} /></SalesGridMember>
    ) }),
    column('product', { flex: 3, minWidth: 180, filterKeys: ['productId'], renderCell: ({ row }) => {
      const product = productById.get(row.productId);
      return (
        <SalesProductCell>
          <ListCover src={product?.coverUrl ?? null} name={row.productTitle} />
          <SalesProductText>
            <OrderProductSummary order={row} />
            {product === undefined ? null : <SalesProductType>{productTypeLabel(product.type, t)}</SalesProductType>}
            {!sourceVisible && orderSource(row) !== '' ? <Typography variant="caption" color="textSecondary" sx={{ display: 'block' }} data-testid="sales-row-source">{t.sales.source}: {orderSource(row)}</Typography> : null}
          </SalesProductText>
        </SalesProductCell>
      );
    } }),
    column('kind', { width: 108, filterKeys: ['kind'], renderCell: ({ row }) => <StudioGridNoWrap>{row.kind === 'one_time' ? t.sales.oneTime : t.sales.recurring}</StudioGridNoWrap> }),
    column('amount', { width: 96, sortable: true, filterKeys: ['mode'], renderCell: ({ row }) => <StudioGridNoWrap>{formatPrice(row.amountCents, row.currency, language)}</StudioGridNoWrap> }),
    column('coupon', { flex: 0.6, minWidth: 104, maxWidth: 180, filterKeys: ['couponId'], renderCell: ({ row }) => <StudioGridEllipsis title={row.couponCode ?? undefined} data-testid="sales-row-coupon">{row.couponCode ?? '—'}</StudioGridEllipsis> }),
    column('source', { flex: 0.6, minWidth: 96, maxWidth: 200, filterKeys: ['source'], renderCell: ({ row }) => <StudioGridEllipsis title={orderSource(row) || undefined}>{orderSource(row) || '—'}</StudioGridEllipsis> }),
    column('status', { width: 100, cellClassName: STUDIO_GRID_WRAP_CHIPS_CLASS, filterKeys: ['status'], renderCell: ({ row }) => <StudioGridChipRow>{statusChips(row)}</StudioGridChipRow> }),
    column('fulfilment', { width: 128, filterKeys: ['fulfilmentStatus'], renderCell: ({ row }) => fulfilmentChip(row) ?? '—' }),
    column('invoice', {
      width: 136,
      filterKeys: [...(heldView ? [] : ['invoice']), ...(invoiceRequestedVisible ? [] : ['invoiceRequested']), ...(billingVisible ? [] : ['billing'])],
      renderCell: ({ row }) => invoiceCell(row, { request: !invoiceRequestedVisible, billing: !billingVisible }),
    }),
    column('invoiceRequested', { width: 120, filterKeys: ['invoiceRequested'], renderCell: ({ row }) => <OrderInvoiceRequestState order={row} /> }),
    column('billing', { width: 108, filterKeys: ['billing'], renderCell: ({ row }) => <OrderBillingState order={row} /> }),
  ];
  const leadingColumns: StudioGridLeadingColumn<OrderListItem>[] = canWriteInvoice ? [{
    field: '__ksef',
    headerName: t.sales.sendSelectedToKsef,
    width: 44,
    minWidth: 44,
    cellClassName: STUDIO_GRID_CONTROL_CLASS,
    headerClassName: STUDIO_GRID_CONTROL_CLASS,
    sortable: false,
    resizable: false,
    hideable: false,
    disableColumnMenu: true,
    renderHeader: () => <VisuallyHidden>{t.sales.sendSelectedToKsef}</VisuallyHidden>,
    renderCell: ({ row }) => selectBox(row),
  }] : [];

  const filterKeysWithoutMode = ORDER_FILTER_KEYS.filter((key) => key !== 'mode');
  const isEmpty = listSuccess && !heldView && (orderPage?.total ?? 0) === 0 && filterKeysWithoutMode.every((key) => filters[key] === undefined) && debouncedSearch.length === 0;
  const fulfilment = filters.fulfilmentStatus === 'to_pack' ? 'to_pack' : null;

  return (
    <PanelPage title={t.sections.sales} width="wide" action={<Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
      <Button href="/panel/orders/verify" variant="outlined" startIcon={<ShieldCheckIcon />}>{t.orderVerification.title}</Button>
      <Button variant="outlined" startIcon={<DownloadIcon />} endIcon={<ChevronDownIcon />} aria-haspopup="menu" aria-expanded={exportAnchor !== null} onClick={(event) => setExportAnchor(event.currentTarget)}>{t.sales.exportMenu}</Button>
    </Stack>}>
      <Menu anchorEl={exportAnchor} open={exportAnchor !== null} onClose={() => setExportAnchor(null)}>
        <MenuItem disabled={exporting !== null || searchPending || listFilters.mode === 'test' || heldView} onClick={() => { setExportAnchor(null); void download('csv'); }} data-testid="sales-export-csv">
          <Stack><Typography>{exporting === 'csv' ? t.sales.exporting : t.sales.exportCsv}</Typography><Typography variant="caption">{heldView ? t.sales.exportHeldUnavailable : t.sales.exportFilterScope}</Typography></Stack>
        </MenuItem>
        <MenuItem disabled={exporting !== null || searchPending || listFilters.mode === 'test' || heldView} onClick={() => { setExportAnchor(null); void download('json'); }} data-testid="sales-export-json">
          <Stack><Typography>{exporting === 'json' ? t.sales.exporting : t.sales.exportJson}</Typography><Typography variant="caption">{heldView ? t.sales.exportHeldUnavailable : t.sales.exportFilterScope}</Typography></Stack>
        </MenuItem>
        <MenuItem disabled={packing || fulfilment === null} onClick={() => { if (fulfilment !== null) { setExportAnchor(null); void downloadPackingList(fulfilment); } }} data-testid="sales-packing-list">
          <Stack><Typography>{packing ? t.shipping.packingListDownloading : t.shipping.packingListDownload}</Typography><Typography variant="caption" sx={{ maxWidth: '24rem' }}>{t.shipping.packingListFilterHint}</Typography>{listFilters.mode === undefined ? <Typography variant="caption" data-testid="sales-packing-list-live-only">{t.shipping.packingListLiveOnly}</Typography> : null}</Stack>
        </MenuItem>
        <MenuItem disabled={listFilters.mode === 'test'} onClick={() => { setExportAnchor(null); setConsumerOpen(true); }}>{t.sales.consumerSalesMenu}</MenuItem>
      </Menu>
      <Dialog open={consumerOpen} onClose={() => setConsumerOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle>{t.sales.consumerSalesMenu}</DialogTitle>
        <DialogContent>{consumerOpen ? <ConsumerSalesCard /> : null}</DialogContent>
        <DialogActions><Button onClick={() => setConsumerOpen(false)}>{t.common.close}</Button></DialogActions>
      </Dialog>
      {products.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(products.error, t), retry: { label: t.common.retry, onRetry: () => void products.refetch() } }} /> : null}
      {coupons.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(coupons.error, t), retry: { label: t.common.retry, onRetry: () => void coupons.refetch() } }} /> : null}
      {reconciliation.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(reconciliation.error, t), retry: { label: t.common.retry, onRetry: () => void reconciliation.refetch() } }} /> : null}
      {reconciliation.data !== undefined && reconciliation.data.rows.length > 0 ? (
        <Alert severity="warning" data-testid="order-reconciliation">
          <Typography variant="subtitle2">{t.sales.reconciliationHeading}</Typography>
          <Typography variant="body2">{t.sales.reconciliationHint}</Typography>
          {reconciliation.data.rows.map((row) => (
            <Typography key={row.orderId} variant="body2">
              {row.orderId.slice(0, 8)} · {row.memberEmail} · {row.productTitle} ·{' '}
              {formatPrice(row.amountCents, row.currency, language)} ·{' '}
              {t.sales.reconciliationAge({ date: formatDateTime(row.createdAt, language) })} ·{' '}
              {JSON.stringify(row.providerObjectIds)}
            </Typography>
          ))}
        </Alert>
      ) : null}
      {canWriteInvoice ? <RejectedPaymentsSection /> : null}
      <Box sx={{ display: 'grid', gridTemplateColumns: compact ? 'minmax(0, 1fr) 420px' : 'minmax(0, 1fr)', '@media (min-width:1920px)': { gridTemplateColumns: compact ? 'minmax(0, 1fr) 480px' : 'minmax(0, 1fr)' }, gap: '1rem', alignItems: 'start', minWidth: 0 }}>
      <Box sx={{ minWidth: 0 }}>
      <PanelListSection
        data-testid="sales-list"
        toolbar={{
          search: (
            <SearchField
              value={search}
              onChange={(value) => {
                setSearchDraft({ url: urlSearchText, value });
                if (normalizeOrdersSearchText(value) !== urlSearchText) writeUrl(filters, value, urlSearch.view);
              }}
              label={t.sales.searchPlaceholder}
              placeholder={t.sales.searchPlaceholder}
              testId="sales-search"
            />
          ),
          filters: (
            <FilterChips
              label={t.sales.viewsAria}
              options={ORDER_VIEWS.map((view) => ({ value: view, label: viewLabels[view], 'data-testid': view === 'invoice_requested' ? 'sales-quick-invoice' : `sales-quick-${view}` }))}
              value={activeView}
              onChange={chooseView}
            />
          ),
        }}
        pagination={
          phone && listSuccess && (orderPage?.total ?? 0) > 0 ? (
            <TablePagination
              component="div"
              sx={{ '& .MuiTablePagination-toolbar': { flexWrap: 'wrap', justifyContent: 'flex-end', px: '0.5rem' }, '& .MuiTablePagination-spacer': { display: 'none' } }}
              count={orderPage?.total ?? 0}
              page={page}
              rowsPerPage={pageSize}
              rowsPerPageOptions={GRID_PAGE_SIZE_OPTIONS}
              onPageChange={(_event, nextPage) => { setSelected([]); selectInspector(null); setPage(nextPage); }}
              onRowsPerPageChange={(event) => {
                setSelected([]);
                selectInspector(null);
                setPageSize(Number.parseInt(event.target.value, 10));
                setPage(0);
              }}
              labelRowsPerPage={t.pagination.rowsPerPage}
              labelDisplayedRows={({ from, to, count }) => t.pagination.displayedRows({ from, to, count })}
            />
          ) : undefined
        }
        isEmpty={isEmpty}
        empty={
          <StatusView
            state={{
              kind: 'empty',
              title: t.sales.empty,
              body: t.sales.emptyBody,
              action: <Button component={Link} to="/panel/products">{t.sales.checkoutLinks}</Button>,
            }}
          />
        }
      >
        <SalesListBody>
        <Box className="SalesList-inset">
          <GridFilterBar
            count={listSuccess ? heldView && scan.incomplete ? t.sales.heldScanAtLeast({ count: scan.rows.length }) : t.sales.orderCount({ count: orderPage?.total ?? 0 }) : null}
            chips={chips}
            onClearAll={() => setFilters({})}
            renderAllFilters={() => renderFilters(heldView ? ORDER_FILTER_KEYS.filter((key) => key !== 'invoice') : ORDER_FILTER_KEYS)}
            {...(phone ? {} : { onOpenColumns: () => setColumnsOpen(true) })}
          />
          {heldView ? <Stack spacing={1} sx={{ mb: 1 }}>
            <Chip size="small" variant="outlined" label={t.sales.heldScanDerived} sx={{ alignSelf: 'flex-start' }} />
            {scan.isError && !listError ? <Alert severity="warning" action={<Button onClick={() => void scan.refetch()}>{t.common.retry}</Button>}>{t.sales.heldScanIncomplete}</Alert> : null}
            {scan.truncated ? <Alert severity="info">{t.sales.heldScanCap}</Alert> : null}
            {scan.isFetching ? <Typography role="status">{t.sales.heldScanLoading}</Typography> : null}
          </Stack> : null}
        </Box>
        {listPending ? (
          <StatusView surface={false} state={{ kind: 'loading', label: t.sales.loading }} />
        ) : listError ? (
          <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(heldView ? scan.error : orders.error, t), retry: { label: t.common.retry, onRetry: () => void (heldView ? scan.refetch() : orders.refetch()) } }} />
        ) : (orderPage?.total ?? 0) === 0 ? (
          <Box className="SalesList-inset"><Typography sx={{ pb: '1rem' }}>{t.sales.noMatches}</Typography></Box>
        ) : compact ? (
          <Box><SalesOrderCardList data-testid="sales-compact" className="SalesList-flush">
            {rows.map((order) => <SalesOrderCard key={order.id} data-testid="sales-row">
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', minWidth: 0 }}>
                {canWriteInvoice ? selectBox(order) : null}
                <SalesDateLink component={Link} to={`/panel/sales/${encodeURIComponent(order.id)}`} onClick={(event: MouseEvent<HTMLAnchorElement>) => openInspector(event, order.id)} aria-current={inspectorId === order.id ? 'true' : undefined} sx={{ flex: 1, minWidth: 0 }}>
                  <Stack direction="row" spacing={1} sx={{ justifyContent: 'space-between', minWidth: 0 }}>
                    <Typography noWrap title={orderMemberTitle(order, t.deletedContent.member)} sx={{ minWidth: 0 }}>{orderMemberTitle(order, t.deletedContent.member).split('\n')[0]}</Typography>
                    <Typography sx={{ flexShrink: 0 }}>{formatPrice(order.amountCents, order.currency, language)}</Typography>
                  </Stack>
                  <Stack direction="row" spacing={1} sx={{ justifyContent: 'space-between', minWidth: 0 }}>
                    <Typography variant="caption" noWrap title={order.id} sx={{ minWidth: 0 }}>{order.id.length > 16 ? `${order.id.slice(0, 8)}…${order.id.slice(-6)}` : order.id}</Typography>
                    <Typography variant="caption" noWrap sx={{ minWidth: 0 }}>{orderStage(order).label}</Typography>
                  </Stack>
                </SalesDateLink>
              </Stack>
            </SalesOrderCard>)}
            </SalesOrderCardList>
            <TablePagination component="div" count={orderPage?.total ?? 0} page={page} rowsPerPage={pageSize} rowsPerPageOptions={GRID_PAGE_SIZE_OPTIONS} onPageChange={(_event, next) => { setSelected([]); selectInspector(null); setPage(next); }} onRowsPerPageChange={(event) => { setSelected([]); selectInspector(null); setPageSize(Number(event.target.value)); setPage(0); }} labelRowsPerPage={t.pagination.rowsPerPage} labelDisplayedRows={({ from, to, count }) => t.pagination.displayedRows({ from, to, count })} sx={{ '& .MuiTablePagination-toolbar': { flexWrap: 'wrap' }, '& .MuiTablePagination-spacer': { display: 'none' } }} />
          </Box>
        ) : phone ? (
          <SalesOrderCardList data-testid="sales-cards" className="SalesList-flush">
            {rows.map((order) => {
              const stage = orderStage(order);
              const [firstLine = order.productTitle, ...moreLines] = order.lines?.map((line) => line.name) ?? [];
              const summary = [moreLines.length === 0 ? firstLine : `${firstLine} ${t.sales.moreItems({ count: moreLines.length })}`, formatDateTime(order.createdAt, language, SALES_LINK_TIME_ZONE)].join(' · ');
              return (
                <SalesOrderCard key={order.id} data-testid="sales-row">
                  <SalesCardLine>
                    <SalesCardMember><OrderMemberIdentity order={order} underline="always" nameOnly /></SalesCardMember>
                    <SalesCardAmount>{formatPrice(order.amountCents, order.currency, language)}</SalesCardAmount>
                  </SalesCardLine>
                  <SalesCardOrderLink component={Link} to={`/panel/sales/${encodeURIComponent(order.id)}`} variant="body2" underline="none" data-testid="sales-card-order-link">
                    <SalesCardSummary title={summary}>{summary}</SalesCardSummary>
                    <StatusPill tone={stage.tone}>{stage.label}</StatusPill>
                    <ChevronIcon />
                  </SalesCardOrderLink>
                  {order.cancelReason != null || order.staffRefundStatus !== undefined || hasOrderMarkers(order) ? (
                    <StudioGridChipRow>
                      <OrderMarkers order={order} />
                      <OrderCancelledChip cancelReason={order.cancelReason} refundJobStatus={order.refundJobStatus} />
                      {order.cancelReason != null || order.staffRefundStatus === undefined ? null : (
                        <RefundStatusChip status={order.staffRefundStatus} label={staffRefundChipLabel(order, t.sales.staffRefund.states[order.staffRefundStatus])} data-testid="sales-staff-refund-chip" />
                      )}
                    </StudioGridChipRow>
                  ) : null}
                  {order.invoice != null || order.invoiceRequested === true ? (
                    <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                      {canWriteInvoice ? selectBox(order) : null}
                      <SalesCardControl>{invoiceCell(order, undefined, false)}</SalesCardControl>
                      <SalesCardControl><OrderInvoiceRequestState order={order} variant="labelled" /></SalesCardControl>
                    </Stack>
                  ) : null}
                </SalesOrderCard>
              );
            })}
          </SalesOrderCardList>
        ) : (
          <LazyOrdersGrid
            data-testid="sales-grid"
            rowTestId="sales-row"
            label={t.sections.sales}
            rows={rows}
            getRowId={(order) => order.id}
            leadingColumns={leadingColumns}
            columns={columns}
            layout={layout}
            onLayoutChange={changeLayout}
            rowCount={orderPage?.total ?? 0}
            paginationModel={{ page, pageSize }}
            onPaginationModelChange={(model) => {
              setSelected([]);
              selectInspector(null);
              if (model.pageSize !== pageSize) { setPageSize(model.pageSize); setPage(0); } else setPage(model.page);
            }}
            loading={listLoading}
            onOpenColumns={() => setColumnsOpen(true)}
            renderFilters={renderFilters}
          />
        )}
        </SalesListBody>
      </PanelListSection>
      </Box>
      {compact && inspectorId !== null ? <Paper variant="outlined" component="aside" aria-label={t.sales.inspector} data-testid="order-inspector" sx={{ minWidth: 0, position: 'sticky', top: '1rem', maxHeight: 'calc(100dvh - 5rem)', overflowY: 'auto', overflowX: 'hidden' }}>
        <Paper square elevation={0} sx={{ position: 'sticky', top: 0, zIndex: 1 }}>
          <Stack direction="row" spacing={0.5} useFlexGap sx={{ p: 1, flexWrap: 'wrap' }}>
            <Button size="small" disabled={inspectorIndex < 0 || inspectorPosition <= 0 || listLoading || inspectorLoading} onClick={() => void moveInspector(-1)}>{t.sales.previousOrder}</Button>
            <Button size="small" disabled={inspectorIndex < 0 || inspectorPosition >= (orderPage?.total ?? 0) - 1 || listLoading || inspectorLoading} onClick={() => void moveInspector(1)}>{t.sales.nextOrder}</Button>
            <Button size="small" component={Link} to={`/panel/sales/${encodeURIComponent(inspectorId)}`}>{t.sales.openFullPage}</Button>
            <Button size="small" onClick={() => selectInspector(null)}>{t.common.close}</Button>
          </Stack>
        </Paper>
        {inspectorError === null ? null : <Alert severity="error" sx={{ mx: 1, mb: 1 }}>{inspectorError}</Alert>}
        <Suspense fallback={<Skeleton variant="rounded" height={320} sx={{ m: 2 }} />}>
          <LazyOrderDetailPage key={inspectorId} orderId={inspectorId} inspector onQueueActionComplete={finishQueueAction} />
        </Suspense>
      </Paper> : null}
      </Box>
      {canWriteInvoice && (selected.length > 0 || batch !== null) ? <Paper variant="outlined" data-testid="sales-bulk-bar" sx={{ position: 'sticky', bottom: 0, zIndex: 2, p: 1.5 }}>
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography>{t.sales.selectedCount({ count: selected.length })}</Typography>
          <Button variant="contained" disabled={sending || searchPending || listLoading || !selectionReady} onClick={() => setSendConfirmation({ ids: selectedHeld, bulk: true })}>{t.sales.sendSelectedToKsef}</Button>
          <Button disabled={sending || (selected.length === 0 && batch === null)} onClick={() => { setSelected([]); setBatch(null); setBatchReturn(null); }}>{t.dataGrid.clearAll}</Button>
          {batchReturn?.query === batchQuery ? <Button disabled={compact || sending || searchPending} onClick={() => { selectInspector(null); setPageSize(batchReturn.pageSize); setPage(batchReturn.page); setSelected(batchReturn.ids); setBatchReturn(null); }}>{t.sales.returnToBatch}</Button> : null}
        </Stack>
        {selected.length > 0 && !selectionReady ? <Typography variant="caption">{t.sales.bulkNotReady}</Typography> : null}
        {batchReturn?.query === batchQuery && compact ? <Typography variant="caption">{t.sales.returnToBatchHint}</Typography> : null}
        {batch === null ? null : <Typography role="status">{t.sales.bulkProgress(batch)}</Typography>}
        {batch?.failedId == null ? null : <Alert severity="error">{t.sales.bulkStopped({ id: batch.failedId })}</Alert>}
      </Paper> : null}
      <ConfirmDialog open={sendConfirmation !== null} title={t.sales.sendToKsef} body={<Stack spacing={1}><Typography>{t.sales.invoiceActionConfirm}</Typography><Typography>{t.sales.selectedCount({ count: sendConfirmation?.ids.length ?? 0 })}</Typography></Stack>} confirmLabel={t.sales.sendToKsef} cancelLabel={t.common.cancel} onClose={() => setSendConfirmation(null)} onConfirm={() => {
        const confirmed = sendConfirmation;
        setSendConfirmation(null);
        if (confirmed === null) return;
        if (confirmed.bulk) { if (selectionReady) void sendSelected(confirmed.ids); } else if (confirmed.ids[0] !== undefined) sendInvoice.mutate(confirmed.ids[0]);
      }} />
      <GridColumnsDialog
        open={columnsOpen}
        onClose={() => setColumnsOpen(false)}
        labels={columnLabels}
        layout={layout}
        onChange={changeLayout}
        onReset={() => { saved.reset(); writeUrl({}, search); resetPage(); }}
      />
      {saved.saveError === null ? null : <Alert severity="warning">{t.dataGrid.layoutSaveFailed({ message: localizePanelError(saved.saveError, t) })}</Alert>}
      {sendInvoice.isError ? <Alert severity="error">{localizeInvoiceError(sendInvoice.error, t)}</Alert> : null}
      {exportError === null ? null : <Alert severity="error">{exportError}</Alert>}
    </PanelPage>
  );
};
