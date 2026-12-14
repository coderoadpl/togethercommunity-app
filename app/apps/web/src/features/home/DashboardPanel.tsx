import type { ReactNode } from 'react';
import { Box, Button, ListItem, ListItemText, Paper, Stack, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';

import { actions } from '../../api.js';
import { PanelPage, StatusView } from '../../components/layout/index.js';
import { localizePanelError, useLanguage, useTranslations } from '../../i18n/index.js';
import { formatDate, formatPrice } from '../../lib/format.js';
import { DividedList, EntryDate, StatTileButton, StatTileIcon, StatTileLabel, StatTileValue } from '../../theme.js';
import {
  COURSES_ICON_PATH,
  MEMBERS_ICON_PATH,
  PRODUCTS_ICON_PATH,
  SALES_ICON_PATH,
} from './panel-icons.js';

const RECENT_MEMBERS_LIMIT = 5;

const DashboardTile = ({
  iconPath,
  label,
  value,
  detail,
  to,
  testId,
}: {
  iconPath: string;
  label: string;
  value: ReactNode;
  detail?: string | undefined;
  to: string;
  testId: string;
}) => {
  const t = useTranslations();
  const navigate = useNavigate();

  return (
    <StatTileButton
      data-testid={testId}
      aria-label={t.dashboard.openSection({ section: label })}
      onClick={() => void navigate({ to })}
    >
      <Stack
        direction="row"
        useFlexGap
        spacing="0.55rem"
        sx={{ alignItems: 'baseline' }}
        data-testid={`${testId}-headline`}
      >
        <StatTileIcon aria-hidden viewBox="0 0 24 24">
          <path d={iconPath} />
        </StatTileIcon>
        <StatTileValue component="span">{value}</StatTileValue>
      </Stack>
      <StatTileLabel component="span" data-testid={`${testId}-label`}>{label}</StatTileLabel>
      <Typography variant="caption" sx={{ minHeight: '1.125rem' }} data-testid={`${testId}-detail`}>
        {detail ?? ''}
      </Typography>
    </StatTileButton>
  );
};

export const DashboardPanel = ({ aside }: { aside?: ReactNode }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const navigate = useNavigate();
  const products = useQuery(actions.products);
  const courses = useQuery(actions.courses);
  const members = useQuery(actions.members);
  const sales = useQuery(actions.salesSummary);

  if (products.isPending || courses.isPending || members.isPending || sales.isPending) {
    return <PanelPage title={t.dashboard.heading} state={{ kind: 'loading', label: t.dashboard.loading }} />;
  }
  if (products.isError) return <PanelPage title={t.dashboard.heading} state={{ kind: 'error', message: localizePanelError(products.error, t), retry: { label: t.common.retry, onRetry: () => void products.refetch() } }} />;
  if (courses.isError) return <PanelPage title={t.dashboard.heading} state={{ kind: 'error', message: localizePanelError(courses.error, t), retry: { label: t.common.retry, onRetry: () => void courses.refetch() } }} />;
  if (members.isError) return <PanelPage title={t.dashboard.heading} state={{ kind: 'error', message: localizePanelError(members.error, t), retry: { label: t.common.retry, onRetry: () => void members.refetch() } }} />;
  if (sales.isError) return <PanelPage title={t.dashboard.heading} state={{ kind: 'error', message: localizePanelError(sales.error, t), retry: { label: t.common.retry, onRetry: () => void sales.refetch() } }} />;

  const published = products.data.products.filter((product) => product.published).length;
  const draft = products.data.products.length - published;
  const activeGrants = members.data.members.reduce(
    (sum, member) => sum + member.activeProductIds.length,
    0,
  );
  const activeMembers = members.data.members.filter((member) => member.deletedAt === null);
  const removedMembers = members.data.members.length - activeMembers.length;
  const recentMembers = members.data.members
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, RECENT_MEMBERS_LIMIT);
  const revenue = sales.data.summary.revenueLast30Days.length === 0
    ? formatPrice(0, 'PLN', language)
    : sales.data.summary.revenueLast30Days
        .map((entry) => formatPrice(entry.amountCents, entry.currency, language))
        .join(' + ');

  return (
    <PanelPage title={t.dashboard.heading} width="wide">
      <Box
        data-testid="dashboard-grid"
        sx={{
          display: 'grid',
          gap: '1.5rem',
          alignItems: 'start',
          gridTemplateColumns: 'minmax(0, 1fr)',
          '&:has(> aside:not(:empty))': {
            gridTemplateColumns: { lg: 'minmax(0, 1fr) clamp(16rem, 27%, 22rem)' },
          },
        }}
      >
        <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', rowGap: '1.5rem' }}>
          <Box
            data-testid="dashboard-tiles"
            sx={{
              display: 'grid',
              gap: '0.9rem',
              gridAutoRows: '1fr',
              gridTemplateColumns: {
                xs: 'minmax(0, 1fr)',
                sm: 'repeat(2, minmax(0, 1fr))',
                lg: 'repeat(3, minmax(0, 1fr))',
              },
              '@media (min-width: 1360px)': { gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' },
            }}
          >
            <DashboardTile
              iconPath={PRODUCTS_ICON_PATH}
              label={t.sections.products}
              value={products.data.products.length}
              detail={t.dashboard.publishedDraft({ published, draft })}
              to="/panel/products"
              testId="dashboard-tile-products"
            />
            <DashboardTile
              iconPath={COURSES_ICON_PATH}
              label={t.sections.courses}
              value={courses.data.courses.length}
              to="/panel/courses"
              testId="dashboard-tile-courses"
            />
            <DashboardTile
              iconPath={MEMBERS_ICON_PATH}
              label={t.sections.members}
              value={activeMembers.length}
              detail={removedMembers === 0 ? undefined : t.dashboard.membersRemoved({ count: removedMembers })}
              to="/panel/members"
              testId="dashboard-tile-members"
            />
            <DashboardTile
              iconPath={SALES_ICON_PATH}
              label={t.dashboard.activeGrants}
              value={activeGrants}
              to="/panel/members"
              testId="dashboard-tile-grants"
            />
            <DashboardTile
              iconPath={SALES_ICON_PATH}
              label={t.dashboard.revenue30Days}
              value={revenue}
              to="/panel/sales"
              testId="dashboard-tile-revenue"
            />
            <DashboardTile
              iconPath={SALES_ICON_PATH}
              label={t.dashboard.activeSubscriptions}
              value={sales.data.summary.activeSubscriptions}
              to="/panel/sales"
              testId="dashboard-tile-subscriptions"
            />
            <DashboardTile
              iconPath={SALES_ICON_PATH}
              label={t.dashboard.orders30Days}
              value={sales.data.summary.ordersLast30Days}
              to="/panel/sales"
              testId="dashboard-tile-orders"
            />
          </Box>

          <Paper elevation={1} sx={{ p: '1.25rem' }} data-testid="dashboard-recent-members">
            <Stack
              direction="row"
              useFlexGap
              sx={{ flexWrap: 'wrap', alignItems: 'baseline', columnGap: '1rem', rowGap: '0.5rem' }}
            >
              <Typography variant="h2" component="h2">
                {t.dashboard.recentMembers}
              </Typography>
              <Box sx={{ flex: 1 }} />
              <Button variant="text" onClick={() => void navigate({ to: '/panel/members' })}>
                {t.dashboard.viewAllMembers}
              </Button>
            </Stack>
            {recentMembers.length === 0 ? (
              <StatusView state={{ kind: 'empty', title: t.members.empty }} surface={false} />
            ) : (
              <DividedList disablePadding>
                {recentMembers.map((member) => (
                  <ListItem
                    key={member.id}
                    data-testid="dashboard-member-row"
                    disableGutters
                    secondaryAction={
                      <Button
                        size="small"
                        variant="text"
                        onClick={() =>
                          void navigate({ to: '/panel/members/$memberId', params: { memberId: member.id } })
                        }
                      >
                        {t.members.manage}
                      </Button>
                    }
                  >
                    <ListItemText
                      primary={member.displayName ?? member.email}
                      slotProps={{ secondary: { component: 'div' } }}
                      secondary={
                        <Box sx={{ display: 'grid', gap: '0.1rem' }}>
                          {member.displayName === null ? null : <span>{member.email}</span>}
                          <EntryDate component="time" dateTime={member.createdAt}>
                            {formatDate(member.createdAt, language)}
                          </EntryDate>
                        </Box>
                      }
                    />
                  </ListItem>
                ))}
              </DividedList>
            )}
          </Paper>
        </Box>

        {aside === undefined ? null : (
          <Box
            component="aside"
            data-testid="dashboard-aside"
            sx={{ display: { xs: 'none', lg: 'block' }, minWidth: 0, '&:empty': { display: 'none' } }}
          >
            {aside}
          </Box>
        )}
      </Box>
    </PanelPage>
  );
};
