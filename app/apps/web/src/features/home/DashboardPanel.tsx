import { useEffect, useState, type ReactNode } from 'react';
import { Box, Button, Stack } from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';

import { actions } from '../../api.js';
import { PanelPage, StatusView } from '../../components/layout/index.js';
import { localizePanelError, useLanguage, useTranslations } from '../../i18n/index.js';
import { formatLongDate, formatPrice, formatElapsedTime } from '../../lib/format.js';
import { CountPillLink, DashboardCard, DashboardCardLink, KpiTile, KpiTileIcon, QueueList, QueueRowLink, QuickActionLink, RecentMemberLink, type KpiTone } from '../../theme.js';
import { MemberAvatar } from './members/MemberIdentity.js';
import { SALES_ICON_PATH } from './panel-icons.js';
import { usePanelContext } from './panel-context.js';
import { ActionGlyph, ActionIcon } from './studio-action-icons.js';

const NEW_MEMBER_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

const KPI_ICONS: Record<KpiTone, string> = {
  revenue: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 5h3v2h-5a1 1 0 0 0 0 2h2a3 3 0 0 1 0 6v2h-2v-2H8v-2h5a1 1 0 0 0 0-2h-2a3 3 0 0 1 0-6V5h2v2z',
  orders: SALES_ICON_PATH,
  members: 'M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm-9-2V7H4v3H1v2h3v3h2v-3h3v-2H6zm9 4c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z',
  subscriptions: 'M12 4a8 8 0 0 1 7 4h3l-4 4-4-4h3a6 6 0 0 0-10 0L5 7a8 8 0 0 1 7-3zm-6 8 4 4H7a6 6 0 0 0 10 0l2 1a8 8 0 0 1-14-1H2l4-4z',
};

const DashboardTile = ({ tone, label, value, caption, to, testId }: {
  tone: KpiTone; label: string; value: ReactNode; caption?: ReactNode; to: string; testId: string;
}) => {
  const t = useTranslations();
  const navigate = useNavigate();
  return (
    <KpiTile aria-label={t.dashboard.openSection({ section: label })} onClick={() => void navigate({ to })} data-testid={testId}>
      <span className="KpiTile-head">
        <KpiTileIcon tone={tone}><svg viewBox="0 0 24 24" aria-hidden focusable="false"><path d={KPI_ICONS[tone]} /></svg></KpiTileIcon>
        <span className="KpiTile-label">{label}</span>
      </span>
      <span className="KpiTile-value">{value}</span>
      {caption === undefined ? null : <span className="KpiTile-caption">{caption}</span>}
    </KpiTile>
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
    { key: 'packing', icon: 'box', label: t.dashboard.toPack, hint: t.dashboard.toPackHint, to: '/panel/sales?fulfilmentStatus=to_pack', query: packing, count: packing.data?.total },
    { key: 'requested', icon: 'document', label: t.dashboard.invoiceRequests, hint: t.dashboard.invoiceRequestsHint, to: '/panel/sales?invoiceRequested=yes&invoice=without', query: requested, count: requested.data?.total },
    { key: 'reports', icon: 'flag', label: t.dashboard.contentReports, hint: t.dashboard.contentReportsHint, to: '/panel/reports', query: reports, count: reports.data?.openCount },
    ...(decidesProposals ? [{ key: 'proposals', icon: 'bulb', label: t.dashboard.decisions, hint: t.dashboard.decisionsHint, to: '/panel/proposals', query: proposals, count: proposals.data?.pending }] as const : []),
  ] as const;
  const loadedCounts = rows.map((row) => row.count);
  const queueTotal = loadedCounts.every((count) => count !== undefined) ? loadedCounts.reduce<number>((sum, count) => sum + (count ?? 0), 0) : null;
  const showKsef = ksef || settings.isError;
  return (
    <DashboardCard component="section" aria-labelledby="dashboard-todo-heading">
      <div className="DashboardCard-header">
        <h2 id="dashboard-todo-heading">{t.dashboard.todo}{queueTotal === null ? null : <span className="DashboardCard-count">{queueTotal}</span>}</h2>
      </div>
      <QueueList>
        {rows.map((row) => (
          <li key={row.key}>
            <QueueRowLink component={Link} to={row.to} data-testid={`dashboard-queue-${row.key}`}>
              <span className="QueueRow-icon"><ActionGlyph name={row.icon} /></span>
              <span className="QueueRow-text"><span className="QueueRow-title">{row.label}</span><span className="QueueRow-hint">{row.hint}</span></span>
              <span className="QueueRow-count">{row.query.isError ? t.dashboard.queueFailed : row.query.isPending ? '…' : row.count}</span>
              <ActionGlyph name="chevronRight" />
            </QueueRowLink>
            {row.query.isError ? <div className="QueueList-extra"><Button size="small" onClick={() => void row.query.refetch()}>{t.common.retry}</Button></div> : null}
          </li>
        ))}
        {showKsef ? (
          <li data-testid="dashboard-queue-ksef">
            <QueueRowLink component={Link} to="/panel/sales?invoice=with">
              <span className="QueueRow-icon"><ActionGlyph name="send" /></span>
              <span className="QueueRow-text"><span className="QueueRow-title">{t.dashboard.heldInvoices}</span><span className="QueueRow-hint">{t.dashboard.heldDerived}</span></span>
              <span className="QueueRow-count">{held.kind !== 'error' && !settings.isError ? (held.kind === 'loading' ? '…' : held.reason !== null ? t.dashboard.atLeast({ count: held.count }) : held.count) : null}</span>
              <ActionGlyph name="chevronRight" />
            </QueueRowLink>
            {held.kind === 'error' || settings.isError ? (
              <div className="QueueList-extra"><StatusView surface={false} state={{ kind: 'error', message: t.dashboard.scanFailed, retry: { label: t.common.retry, onRetry: () => { void settings.refetch(); setScanAttempt((attempt) => attempt + 1); } } }} /></div>
            ) : held.kind === 'success' && held.reason !== null ? <div className="QueueList-extra">{held.reason === 'unstable' ? t.dashboard.scanUnstable({ count: held.count }) : t.dashboard.scanLimited}</div> : null}
          </li>
        ) : null}
      </QueueList>
    </DashboardCard>
  );
};

export const DashboardPanel = ({ setup, gettingStarted }: { setup?: ReactNode; gettingStarted?: ReactNode }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const { tenant } = usePanelContext();
  const products = useQuery(actions.products);
  const courses = useQuery(actions.courses);
  const members = useQuery(actions.members);
  const sales = useQuery(actions.salesSummary);
  const spaces = useQuery(actions.staffSpaces);
  const [nowMs] = useState(() => Date.now());
  const error = products.error ?? courses.error ?? members.error ?? sales.error;
  if (error !== null) return <PanelPage title={t.dashboard.heading} state={{ kind: 'error', message: localizePanelError(error, t), retry: { label: t.common.retry, onRetry: () => { void products.refetch(); void courses.refetch(); void members.refetch(); void sales.refetch(); } } }} />;
  if (!products.isSuccess || !courses.isSuccess || !members.isSuccess || !sales.isSuccess) return <PanelPage title={t.dashboard.heading} state={{ kind: 'loading', label: t.dashboard.loading }} />;

  const activeMembers = members.data.members.filter((member) => member.deletedAt === null);
  const removedMembers = members.data.members.length - activeMembers.length;
  const newMembers = activeMembers.filter((member) => nowMs - new Date(member.createdAt).getTime() <= NEW_MEMBER_WINDOW_MS).length;
  const recent = [...activeMembers].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);
  const productTitles = new Map(products.data.products.map((product) => [product.id, product.title]));
  const published = products.data.products.filter((product) => product.published).length;
  const activeSpaces = spaces.data?.spaces.filter((space) => space.archivedAt === null).length;
  const counts = [
    { key: 'products', count: published, label: t.dashboard.publishedProductsNoun({ count: published }), to: '/panel/products' },
    { key: 'courses', count: courses.data.courses.length, label: t.dashboard.coursesNoun({ count: courses.data.courses.length }), to: '/panel/courses' },
    ...(activeSpaces === undefined ? [] : [{ key: 'spaces', count: activeSpaces, label: t.dashboard.spacesNoun({ count: activeSpaces }), to: '/panel/spaces' }]),
  ];
  const quickActions = [
    { icon: 'box', label: t.dashboard.createProduct, to: '/panel/products/new' },
    { icon: 'campaign', label: t.dashboard.createCampaign, to: '/panel/marketing/campaigns/new' },
    { icon: 'link', label: t.dashboard.createSalesLink, to: '/panel/products/sales-links?new=1' },
    { icon: 'personAdd', label: t.members.grantProduct, to: '/panel/members?grant=1' },
  ] as const;
  const headerActions = (
    <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ flexWrap: 'wrap' }}>
      <Button component={Link} to="/panel/orders/verify" variant="outlined" startIcon={<ActionIcon name="shield" />}>{t.orderVerification.title}</Button>
      <Button component={Link} to="/panel/products/new" variant="contained" startIcon={<ActionIcon name="plus" />}>{t.dashboard.createProduct}</Button>
    </Stack>
  );
  return (
    <PanelPage
      title={t.dashboard.heading}
      description={t.dashboard.subtitle({ name: tenant.name, date: formatLongDate(new Date(nowMs).toISOString(), language) })}
      action={headerActions}
      width="wide"
    >
      <Stack useFlexGap spacing="1.25rem" data-testid="dashboard-grid" sx={{ minWidth: 0 }}>
        {setup === undefined ? null : <Box data-testid="dashboard-setup" sx={{ minWidth: 0 }}>{setup}</Box>}
        <Box data-testid="dashboard-tiles" sx={{ display: 'grid', gap: '1rem', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' }, '& > :first-of-type, & > :last-of-type': { gridColumn: { xs: '1 / -1', sm: 'auto' } } }}>
          <DashboardTile tone="revenue" label={t.dashboard.revenue30Days} to="/panel/sales" testId="dashboard-tile-revenue" caption={t.dashboard.revenueCaption} value={sales.data.summary.revenueLast30Days.length === 0 ? <span>{formatPrice(0, 'PLN', language)}</span> : sales.data.summary.revenueLast30Days.map((entry) => <span key={entry.currency} data-testid="dashboard-revenue-currency">{formatPrice(entry.amountCents, entry.currency, language)}</span>)} />
          <DashboardTile tone="orders" label={t.dashboard.orders30Days} to="/panel/sales" testId="dashboard-tile-orders" value={sales.data.summary.ordersLast30Days} />
          <DashboardTile tone="members" label={t.dashboard.newMembers30Days} to="/panel/members" testId="dashboard-tile-members" value={newMembers} caption={removedMembers === 0 ? t.dashboard.membersTotal({ count: activeMembers.length }) : `${t.dashboard.membersTotal({ count: activeMembers.length })} · ${t.dashboard.membersRemoved({ count: removedMembers })}`} />
          <DashboardTile tone="subscriptions" label={t.dashboard.activeSubscriptions} to="/panel/sales" testId="dashboard-tile-subscriptions" value={sales.data.summary.activeSubscriptions} />
        </Box>
        <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ flexWrap: 'wrap' }}>
          {counts.map((item) => (
            <CountPillLink key={item.key} component={Link} to={item.to} data-testid={`dashboard-tile-${item.key}`}>
              <span className="CountPill-value">{item.count}</span>{' '}
              <span>{item.label}</span>
              <ActionGlyph name="chevronRight" />
            </CountPillLink>
          ))}
        </Stack>
        <Box
          sx={(theme) => ({
            display: 'grid',
            gap: '1.25rem',
            alignItems: 'start',
            gridTemplateColumns: 'minmax(0, 1fr)',
            gridTemplateAreas: '"todo" "quick" "started" "members"',
            [theme.breakpoints.up('lg')]: { gridTemplateColumns: 'minmax(0, 1fr) minmax(16rem, 23rem)', gridTemplateAreas: '"todo quick" "members started"' },
            [theme.breakpoints.up('xl')]: {
              gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr) minmax(16rem, 0.8fr)',
              gridTemplateAreas: '"todo members started" "quick quick quick"',
              '&:not(:has(> [data-testid="dashboard-getting-started"]:not(:empty)))': { gridTemplateAreas: '"todo members members" "quick quick quick"' },
              '& > [data-testid="dashboard-quick-actions"] > .DashboardCard-body': { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' },
            },
          })}
        >
          <Box sx={{ gridArea: 'todo', minWidth: 0 }}><OperationalQueue /></Box>
          <DashboardCard component="nav" aria-labelledby="dashboard-quick-heading" data-testid="dashboard-quick-actions" sx={{ gridArea: 'quick', alignSelf: 'start' }}>
            <div className="DashboardCard-header"><h2 id="dashboard-quick-heading">{t.dashboard.quickActions}</h2></div>
            <div className="DashboardCard-body">
              {quickActions.map((action) => (
                <QuickActionLink key={action.to} component={Link} to={action.to}>
                  <span className="QuickAction-icon"><ActionGlyph name={action.icon} /></span>
                  {action.label}
                </QuickActionLink>
              ))}
            </div>
          </DashboardCard>
          {gettingStarted === undefined ? null : <Box data-testid="dashboard-getting-started" sx={{ gridArea: 'started', alignSelf: 'start', minWidth: 0, '&:empty': { display: 'none' } }}>{gettingStarted}</Box>}
          <DashboardCard component="section" aria-labelledby="dashboard-members-heading" data-testid="dashboard-recent-members" sx={{ gridArea: 'members' }}>
            <div className="DashboardCard-header">
              <h2 id="dashboard-members-heading">{t.dashboard.recentMembers}</h2>
              <DashboardCardLink component={Link} to="/panel/members">{t.dashboard.viewAllMembers}</DashboardCardLink>
            </div>
            {recent.length === 0 ? <StatusView state={{ kind: 'empty', title: t.members.empty }} surface={false} /> : recent.map((member) => {
              const titles = member.activeProductIds.flatMap((id) => productTitles.get(id) ?? []);
              return (
                <RecentMemberLink key={member.id} component={Link} to={`/panel/members/${encodeURIComponent(member.id)}`} data-testid="dashboard-member-row">
                  <MemberAvatar member={member} />
                  <span className="RecentMember-text">
                    <span className="RecentMember-name">{member.displayName ?? member.email}</span>
                    <span className="RecentMember-detail">{titles.length > 0 ? titles.join(', ') : member.email}</span>
                  </span>
                  <time dateTime={member.createdAt} className="RecentMember-time">{formatElapsedTime(member.createdAt, language, nowMs)}</time>
                </RecentMemberLink>
              );
            })}
          </DashboardCard>
        </Box>
      </Stack>
    </PanelPage>
  );
};
