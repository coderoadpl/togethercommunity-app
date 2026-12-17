import { useEffect, useState, type ReactNode } from 'react';
import { Box, Button, ListItem, ListItemButton, ListItemText, Paper, Stack, Typography } from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';

import { actions } from '../../api.js';
import { PanelPage, StatusView } from '../../components/layout/index.js';
import { localizePanelError, useLanguage, useTranslations } from '../../i18n/index.js';
import { formatDate, formatPrice } from '../../lib/format.js';
import { DividedList, EntryDate, StatTileButton, StatTileIcon, StatTileLabel, StatTileValue } from '../../theme.js';
import { COURSES_ICON_PATH, MEMBERS_ICON_PATH, PRODUCTS_ICON_PATH, SALES_ICON_PATH } from './panel-icons.js';
import { usePanelContext } from './panel-context.js';

const KPI_ICONS = {
  revenue: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 5h3v2h-5a1 1 0 0 0 0 2h2a3 3 0 0 1 0 6v2h-2v-2H8v-2h5a1 1 0 0 0 0-2h-2a3 3 0 0 1 0-6V5h2v2z',
  orders: SALES_ICON_PATH,
  subscriptions: 'M12 4a8 8 0 0 1 7 4h3l-4 4-4-4h3a6 6 0 0 0-10 0L5 7a8 8 0 0 1 7-3zm-6 8 4 4H7a6 6 0 0 0 10 0l2 1a8 8 0 0 1-14-1H2l4-4z',
  grants: 'M12 2 3 6v6c0 5 9 10 9 10s9-5 9-10V6l-9-4zm-1 14-4-4 1.4-1.4 2.6 2.6 4.6-4.6L17 10l-6 6z',
};

const DashboardTile = ({ iconPath, label, value, to, testId }: {
  iconPath: string; label: string; value: ReactNode; to: string; testId: string;
}) => {
  const t = useTranslations();
  const navigate = useNavigate();
  return (
  <StatTileButton aria-label={t.dashboard.openSection({ section: label })} onClick={() => void navigate({ to })} data-testid={testId}>
    <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ alignItems: 'center' }}>
      <StatTileIcon aria-hidden viewBox="0 0 24 24"><path d={iconPath} /></StatTileIcon>
      <StatTileLabel component="span">{label}</StatTileLabel>
    </Stack>
    <StatTileValue component="span">{value}</StatTileValue>
  </StatTileButton>
  );
};

const OperationalQueue = () => {
  const t = useTranslations();
  const { tenant, emailVerified, impersonating } = usePanelContext();
  const decidesProposals = tenant.staffRole === 'owner' && emailVerified && !impersonating;
  const cache = useQueryClient();
  const packing = useQuery(actions.orders({ fulfilmentStatus: 'to_pack', page: 1, pageSize: 1 }));
  const requested = useQuery(actions.orders({ invoiceRequested: 'yes', invoice: 'without', page: 1, pageSize: 1 }));
  const reports = useQuery(actions.reports({ status: 'open' }));
  const proposals = useQuery({ ...actions.changeProposalSummary, enabled: decidesProposals });
  const settings = useQuery(actions.tenantSettings);
  const ksef = settings.data?.settings.invoicingProvider === 'ksef';
  const [scanAttempt, setScanAttempt] = useState(0);
  const [held, setHeld] = useState<{ kind: 'loading' } | { kind: 'error' } | { kind: 'success'; count: number; reason: 'unstable' | 'limit' | null }>({ kind: 'loading' });
  useEffect(() => {
    if (!ksef) return;
    const controller = new AbortController();
    const scan = async () => {
      setHeld({ kind: 'loading' });
      try {
        let count = 0;
        let scanned = 0;
        let total = 0;
        const seen = new Set<string>();
        let unstable = false;
        for (let page = 1; page <= 5; page += 1) {
          controller.signal.throwIfAborted();
          const result = await cache.fetchQuery({
            ...actions.orders({ invoice: 'with', sortBy: 'createdAt', sortDirection: 'desc', page, pageSize: 100 }),
            staleTime: 0,
            retry: false,
          });
          for (const order of result.orders) {
            if (seen.has(order.id)) { unstable = true; continue; }
            seen.add(order.id);
            if (order.invoice?.ksef?.state === 'held') count += 1;
          }
          scanned = seen.size;
          if (page > 1 && total !== result.total) unstable = true;
          total = result.total;
          if (scanned >= total) break;
        }
        if (!controller.signal.aborted) setHeld({ kind: 'success', count, reason: unstable ? 'unstable' : scanned < total ? 'limit' : null });
      } catch {
        if (!controller.signal.aborted) setHeld({ kind: 'error' });
      }
    };
    void scan();
    return () => controller.abort();
  }, [cache, ksef, scanAttempt, tenant.id]);
  const rows = [
    { key: 'packing', label: t.dashboard.toPack, to: '/panel/sales?fulfilmentStatus=to_pack', query: packing, count: packing.data?.total },
    { key: 'requested', label: t.dashboard.invoiceRequests, to: '/panel/sales?invoiceRequested=yes&invoice=without', query: requested, count: requested.data?.total },
    { key: 'reports', label: t.dashboard.contentReports, to: '/panel/reports', query: reports, count: reports.data?.openCount },
    ...(decidesProposals ? [{ key: 'proposals', label: t.dashboard.decisions, to: '/panel/proposals', query: proposals, count: proposals.data?.pending }] : []),
  ];
  return (
    <Paper elevation={1} sx={{ p: '1.25rem', minWidth: 0 }}>
      <Typography variant="h2" component="h2">{t.dashboard.todo}</Typography>
      <DividedList disablePadding>
        {rows.map((row) => (
          <ListItem key={row.key} disablePadding>
            <ListItemButton component={Link} to={row.to} data-testid={`dashboard-queue-${row.key}`}>
              <ListItemText primary={row.label} />
              <Typography>{row.query.isError ? t.dashboard.queueFailed : row.query.isPending ? '…' : row.count}</Typography>
            </ListItemButton>
            {row.query.isError ? <Button onClick={() => void row.query.refetch()}>{t.common.retry}</Button> : null}
          </ListItem>
        ))}
        {ksef || settings.isError ? (
          <ListItem disablePadding sx={{ flexWrap: 'wrap' }} data-testid="dashboard-queue-ksef">
            <ListItemButton component={Link} to="/panel/sales?invoice=with">
              <ListItemText primary={t.dashboard.heldInvoices} secondary={t.dashboard.heldDerived} />
              {held.kind !== 'error' && !settings.isError ? <Typography>{held.kind === 'loading' ? '…' : held.reason !== null ? t.dashboard.atLeast({ count: held.count }) : held.count}</Typography> : null}
            </ListItemButton>
            {held.kind === 'error' || settings.isError ? (
              <StatusView surface={false} state={{ kind: 'error', message: t.dashboard.scanFailed, retry: { label: t.common.retry, onRetry: () => { void settings.refetch(); setScanAttempt((attempt) => attempt + 1); } } }} />
            ) : held.kind === 'success' && held.reason !== null ? <Typography variant="caption">{held.reason === 'unstable' ? t.dashboard.scanUnstable({ count: held.count }) : t.dashboard.scanLimited}</Typography> : null}
          </ListItem>
        ) : null}
      </DividedList>
    </Paper>
  );
};

export const DashboardPanel = ({ aside }: { aside?: ReactNode }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const products = useQuery(actions.products);
  const courses = useQuery(actions.courses);
  const members = useQuery(actions.members);
  const sales = useQuery(actions.salesSummary);
  const error = products.error ?? courses.error ?? members.error ?? sales.error;
  if (error !== null) return <PanelPage title={t.dashboard.heading} state={{ kind: 'error', message: localizePanelError(error, t), retry: { label: t.common.retry, onRetry: () => { void products.refetch(); void courses.refetch(); void members.refetch(); void sales.refetch(); } } }} />;
  if (!products.isSuccess || !courses.isSuccess || !members.isSuccess || !sales.isSuccess) return <PanelPage title={t.dashboard.heading} state={{ kind: 'loading', label: t.dashboard.loading }} />;

  const activeMembers = members.data.members.filter((member) => member.deletedAt === null);
  const recent = activeMembers.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);
  const published = products.data.products.filter((product) => product.published).length;
  const counts = [
    { key: 'products', icon: PRODUCTS_ICON_PATH, label: t.sections.products, count: products.data.products.length, to: '/panel/products', detail: t.dashboard.publishedDraft({ published, draft: products.data.products.length - published }) },
    { key: 'courses', icon: COURSES_ICON_PATH, label: t.sections.courses, count: courses.data.courses.length, to: '/panel/courses', detail: '' },
    { key: 'members', icon: MEMBERS_ICON_PATH, label: t.sections.members, count: activeMembers.length, to: '/panel/members', detail: activeMembers.length === members.data.members.length ? '' : t.dashboard.membersRemoved({ count: members.data.members.length - activeMembers.length }) },
  ];
  const quickActions = [
    { label: t.dashboard.createProduct, to: '/panel/products/new' },
    { label: t.dashboard.createCampaign, to: '/panel/marketing/campaigns/new' },
    { label: t.dashboard.createSalesLink, to: '/panel/products/sales-links?new=1' },
    { label: t.members.grantProduct, to: '/panel/members?grant=1' },
  ];
  return (
    <PanelPage title={t.dashboard.heading} width="wide">
      <Stack useFlexGap spacing="1.5rem" data-testid="dashboard-grid" sx={{ minWidth: 0 }}>
        <Box data-testid="dashboard-tiles" sx={{ display: 'grid', gap: '1rem', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' } }}>
          <DashboardTile iconPath={KPI_ICONS.revenue} label={t.dashboard.revenue30Days} to="/panel/sales" testId="dashboard-tile-revenue" value={<Stack component="span">{sales.data.summary.revenueLast30Days.length === 0 ? formatPrice(0, 'PLN', language) : sales.data.summary.revenueLast30Days.map((entry) => <span key={entry.currency} data-testid="dashboard-revenue-currency">{formatPrice(entry.amountCents, entry.currency, language)}</span>)}</Stack>} />
          <DashboardTile iconPath={KPI_ICONS.orders} label={t.dashboard.orders30Days} to="/panel/sales" testId="dashboard-tile-orders" value={sales.data.summary.ordersLast30Days} />
          <DashboardTile iconPath={KPI_ICONS.subscriptions} label={t.dashboard.activeSubscriptions} to="/panel/sales" testId="dashboard-tile-subscriptions" value={sales.data.summary.activeSubscriptions} />
          <DashboardTile iconPath={KPI_ICONS.grants} label={t.dashboard.activeGrants} to="/panel/members" testId="dashboard-tile-grants" value={activeMembers.reduce((sum, member) => sum + member.activeProductIds.length, 0)} />
        </Box>
        <Stack direction="row" useFlexGap spacing="1rem" sx={{ flexWrap: 'wrap' }}>
          {counts.map((item) => <Button key={item.key} component={Link} to={item.to} startIcon={<StatTileIcon aria-hidden viewBox="0 0 24 24"><path d={item.icon} /></StatTileIcon>} data-testid={`dashboard-tile-${item.key}`} title={item.detail}>{item.label}: {item.count}{item.detail ? <Typography component="span" variant="caption" sx={{ ml: '0.5rem' }}>{item.detail}</Typography> : null}</Button>)}
        </Stack>
        <Stack direction="row" useFlexGap spacing="0.75rem" sx={{ flexWrap: 'wrap' }} aria-label={t.dashboard.quickActions}>
          {quickActions.map((action) => <Button key={action.label} component={Link} to={action.to} variant="outlined">{action.label}</Button>)}
        </Stack>
        <Box sx={{ display: 'grid', gap: '1.5rem', alignItems: 'start', gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 1fr) minmax(0, 1fr)' } }}>
          <OperationalQueue />
          <Paper elevation={1} sx={{ p: '1.25rem', minWidth: 0 }} data-testid="dashboard-recent-members">
            <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
              <Typography variant="h2" component="h2">{t.dashboard.recentMembers}</Typography>
              <Button component={Link} to="/panel/members">{t.dashboard.viewAllMembers}</Button>
            </Stack>
            {recent.length === 0 ? <StatusView state={{ kind: 'empty', title: t.members.empty }} surface={false} /> : <DividedList disablePadding>{recent.map((member) => <ListItem key={member.id} disablePadding><ListItemButton component={Link} to={`/panel/members/${encodeURIComponent(member.id)}`} data-testid="dashboard-member-row"><ListItemText primary={member.displayName ?? member.email} secondary={member.displayName === null ? undefined : member.email} /><EntryDate component="time" dateTime={member.createdAt}>{formatDate(member.createdAt, language)}</EntryDate></ListItemButton></ListItem>)}</DividedList>}
          </Paper>
        </Box>
        {aside === undefined ? null : <Box component="aside" data-testid="dashboard-aside" sx={{ minWidth: 0 }}>{aside}</Box>}
      </Stack>
    </PanelPage>
  );
};
