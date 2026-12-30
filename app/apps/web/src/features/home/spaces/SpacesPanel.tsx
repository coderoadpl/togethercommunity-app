import { useState } from 'react';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';

import type { PostReportReason, StaffSpace } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { PanelPage, StatusView } from '../../../components/layout/index.js';
import { PanelListSection } from '../../../components/layout/PanelListSection.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { FilterChips } from '../../../components/ui/FilterChips.js';
import { RowActionsMenu } from '../RowActionsMenu.js';
import { localizePanelError, useLanguage, useTranslations, type Messages } from '../../../i18n/index.js';
import { useSurfaceLink } from '../../../host-surfaces.js';
import { formatRelativeTime } from '../../../lib/format.js';
import { DashboardCard, DashboardCardLink, DataValue, ModerationItem, SpaceIdentity, StatusPill, StudioTableFrame, VisuallyHidden } from '../../../theme.js';
import { ActionIcon } from '../studio-action-icons.js';

type SpaceFilter = 'all' | 'active' | 'archived';

const MODERATION_PREVIEW = 3;

const matchesFilter = (space: StaffSpace, filter: SpaceFilter) =>
  filter === 'all' ? true : filter === 'archived' ? space.archivedAt !== null : space.archivedAt === null;

const reasonLabel = (reason: PostReportReason, t: Messages): string => {
  switch (reason) {
    case 'spam':
      return t.community.reportReasonSpam;
    case 'harassment':
      return t.community.reportReasonHarassment;
    case 'off-topic':
      return t.community.reportReasonOffTopic;
    case 'illegal':
      return t.community.reportReasonIllegal;
    case 'other':
      return t.community.reportReasonOther;
  }
};

const SpaceRow = ({ space, productTitles }: { space: StaffSpace; productTitles: ReadonlyMap<string, string> }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [confirmArchive, setConfirmArchive] = useState(false);
  const isArchived = space.archivedAt !== null;
  const buyerTitles = space.productIds.flatMap((id) => productTitles.get(id) ?? []);
  const access = space.visibility === 'members'
    ? t.spacesPanel.membersOnlyChip
    : buyerTitles.length > 0 ? t.spacesPanel.accessBuyers({ products: buyerTitles.join(', ') }) : t.spacesPanel.productGatedChip;

  const setArchived = useMutation({
    ...actions.archiveSpace,
    onSuccess: async () => {
      setConfirmArchive(false);
      await queryClient.invalidateQueries(actions.spacesInvalidates());
    },
  });

  return (
    <tr data-testid="space-row">
      <td>
        <SpaceIdentity seed={space.name}>
          <span className="SpaceIdentity-cover" aria-hidden>{space.name.trim().charAt(0).toUpperCase()}</span>
          <span className="SpaceIdentity-text">
            <Link className="SpaceIdentity-name" to="/panel/spaces/$spaceId" params={{ spaceId: space.id }} data-testid={`space-manage-${space.id}`}>
              {space.name}
            </Link>
            <span className="SpaceIdentity-access">{access}</span>
          </span>
        </SpaceIdentity>
        {space.publicReadOnly || isArchived ? (
          <Stack direction="row" useFlexGap spacing="0.375rem" sx={{ flexWrap: 'wrap', mt: '0.375rem', ml: '3.25rem' }}>
            {space.publicReadOnly ? <StatusPill tone="positive" data-testid={`space-public-${space.id}`}>{t.spacesPanel.publicChip}</StatusPill> : null}
            {isArchived ? <StatusPill tone="warning">{t.spacesPanel.statusArchived}</StatusPill> : null}
          </Stack>
        ) : null}
        <Box className="StudioTable-narrow StudioTable-muted" sx={{ ml: '3.25rem' }}>
          <span><DataValue>{space.stats.followers}</DataValue> {t.spacesPanel.followersNoun({ count: space.stats.followers })}</span>
          <span>·</span>
          <span><DataValue>{space.stats.posts}</DataValue> {t.spacesPanel.postsNoun({ count: space.stats.posts })}</span>
        </Box>
        {setArchived.isError ? <Alert severity="error" sx={{ mt: '0.5rem' }}>{localizePanelError(setArchived.error, t)}</Alert> : null}
      </td>
      <td className="StudioTable-wide StudioTable-numeric">{space.stats.followers}</td>
      <td className="StudioTable-wide StudioTable-numeric">{space.stats.posts}</td>
      <td className="StudioTable-actions">
        <RowActionsMenu
          label={t.common.rowActions({ name: space.name })}
          data-testid={`space-actions-${space.id}`}
          actions={[
            {
              label: t.events.manageEvents,
              to: `/panel/spaces/${encodeURIComponent(space.id)}/events`,
              'data-testid': `space-events-${space.id}`,
            },
            isArchived
              ? {
                  label: t.spacesPanel.restore,
                  disabled: setArchived.isPending,
                  onSelect: () => setArchived.mutate({ id: space.id, archived: false }),
                  'data-testid': `space-restore-${space.id}`,
                }
              : {
                  label: t.spacesPanel.archive,
                  destructive: true,
                  onSelect: () => setConfirmArchive(true),
                  'data-testid': `space-archive-${space.id}`,
                },
          ]}
        />
        <ConfirmDialog
          open={confirmArchive}
          title={t.spacesPanel.archiveConfirmTitle}
          body={<Typography variant="body1">{t.spacesPanel.archiveConfirmBody}</Typography>}
          confirmLabel={t.spacesPanel.archiveConfirmCta}
          cancelLabel={t.common.cancel}
          pending={setArchived.isPending}
          onConfirm={() => setArchived.mutate({ id: space.id, archived: true })}
          onClose={() => setConfirmArchive(false)}
          confirmTestId={`space-archive-confirm-${space.id}`}
        />
      </td>
    </tr>
  );
};

const ModerationCard = () => {
  const t = useTranslations();
  const { language } = useLanguage();
  const reports = useQuery(actions.reports({ status: 'open' }));
  const [nowMs] = useState(() => Date.now());
  if (!reports.isSuccess) return null;
  const items = reports.data.items.slice(0, MODERATION_PREVIEW);
  return (
    <DashboardCard component="section" aria-labelledby="spaces-moderation-heading" data-testid="spaces-moderation">
      <div className="DashboardCard-header">
        <h2 id="spaces-moderation-heading">{t.spacesPanel.moderationTitle}</h2>
        <DashboardCardLink component={Link} to="/panel/reports">{t.spacesPanel.moderationAll}</DashboardCardLink>
      </div>
      {items.length === 0 ? (
        <p className="DashboardCard-text">{t.spacesPanel.moderationEmpty}</p>
      ) : (
        <div className="DashboardCard-body">
          {items.map((item) => (
            <ModerationItem key={item.report.id}>
              <span className="ModerationItem-icon"><ActionIcon name="flag" /></span>
              <span className="ModerationItem-text">
                <span className="ModerationItem-reason">{reasonLabel(item.report.reason, t)}</span>
                <span className="ModerationItem-where">
                  {item.spaceName === null
                    ? t.spacesPanel.reportsOnPost({ count: item.openReportsForPost })
                    : `${item.spaceName} · ${t.spacesPanel.reportsOnPost({ count: item.openReportsForPost })}`}
                </span>
              </span>
              <time className="ModerationItem-time" dateTime={item.report.createdAt}>{formatRelativeTime(item.report.createdAt, language, nowMs)}</time>
            </ModerationItem>
          ))}
        </div>
      )}
    </DashboardCard>
  );
};

export const SpacesPanel = () => {
  const t = useTranslations();
  const community = useSurfaceLink()('/community');
  const spaces = useQuery(actions.staffSpaces);
  const products = useQuery(actions.products);
  const [filter, setFilter] = useState<SpaceFilter>('active');

  const all = spaces.data?.spaces ?? [];
  const visible = all.filter((space) => matchesFilter(space, filter));
  const active = all.filter((space) => space.archivedAt === null);
  const productTitles = new Map((products.data?.products ?? []).map((product) => [product.id, product.title]));
  const filterLabels: Record<SpaceFilter, string> = {
    all: t.spacesPanel.filterAll,
    active: t.spacesPanel.filterActive,
    archived: t.spacesPanel.filterArchived,
  };

  const headerActions = (
    <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ flexWrap: 'wrap' }}>
      {community === null ? null : (
        <Button component={Link} to={community} variant="outlined" startIcon={<ActionIcon name="openExternal" />}>{t.spacesPanel.openOnPlatform}</Button>
      )}
      <Button component={Link} to="/panel/spaces/new" variant="contained" startIcon={<ActionIcon name="plus" />}>{t.spacesPanel.newSpace}</Button>
    </Stack>
  );

  return (
    <PanelPage
      width="wide"
      title={t.navigationGroups.community}
      documentTitle={t.sections.spaces}
      description={spaces.isSuccess ? t.spacesPanel.headerSummary({ spaces: active.length, posts: active.reduce((sum, space) => sum + space.stats.posts, 0) }) : undefined}
      action={headerActions}
    >
      <Box sx={{ display: 'grid', gap: '1.5rem', alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) minmax(16rem, 23rem)' } }}>
        <Box sx={{ minWidth: 0 }}>
          <PanelListSection
            toolbar={{
              filters: (
                <FilterChips
                  label={t.spacesPanel.filterAria}
                  value={filter}
                  onChange={setFilter}
                  options={(['all', 'active', 'archived'] as const).map((value) => ({
                    value,
                    label: filterLabels[value],
                    count: spaces.isSuccess ? all.filter((space) => matchesFilter(space, value)).length : undefined,
                  }))}
                />
              ),
            }}
            status={
              spaces.isPending
                ? { kind: 'loading', label: t.spacesPanel.loading }
                : spaces.isError
                  ? {
                      kind: 'error',
                      message: localizePanelError(spaces.error, t),
                      retry: { label: t.common.retry, onRetry: () => void spaces.refetch() },
                    }
                  : undefined
            }
            isEmpty={spaces.isSuccess && all.length === 0}
            empty={
              <StatusView
                surface={false}
                state={{
                  kind: 'empty',
                  title: t.spacesPanel.empty,
                  body: t.spacesPanel.emptyHint,
                  action: (
                    <Button component={Link} to="/panel/spaces/new">
                      {t.spacesPanel.newSpace}
                    </Button>
                  ),
                }}
              />
            }
            noMatches={
              all.length > 0 && visible.length === 0 ? (
                <Typography variant="body1">{t.spacesPanel.noMatches}</Typography>
              ) : undefined
            }
          >
            <StudioTableFrame>
              <table aria-label={t.sections.spaces}>
                <thead>
                  <tr>
                    <th scope="col">{t.spacesPanel.columnSpace}</th>
                    <th scope="col" className="StudioTable-wide StudioTable-numeric">{t.spacesPanel.columnFollowers}</th>
                    <th scope="col" className="StudioTable-wide StudioTable-numeric">{t.spacesPanel.columnPosts}</th>
                    <th scope="col" className="StudioTable-actions"><VisuallyHidden>{t.spacesPanel.columnActions}</VisuallyHidden></th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((space) => (
                    <SpaceRow key={space.id} space={space} productTitles={productTitles} />
                  ))}
                </tbody>
              </table>
            </StudioTableFrame>
          </PanelListSection>
        </Box>
        <Stack useFlexGap spacing="1.5rem" sx={{ minWidth: 0 }}>
          <ModerationCard />
          <DashboardCard component="section" aria-labelledby="spaces-access-heading">
            <div className="DashboardCard-header"><h2 id="spaces-access-heading">{t.spacesPanel.accessInfoTitle}</h2></div>
            <p className="DashboardCard-text">
              {t.spacesPanel.accessInfoBody}{' '}
              <Link to="/panel/products">{t.spacesPanel.accessInfoLink}</Link>
            </p>
          </DashboardCard>
        </Stack>
      </Box>
    </PanelPage>
  );
};
