import { useState } from 'react';
import { Alert, Button, Chip, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';

import type { StaffSpace } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { PanelPage, StatusView } from '../../../components/layout/index.js';
import { PanelListSection } from '../../../components/layout/PanelListSection.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { FilterChips } from '../../../components/ui/FilterChips.js';
import { ListCover, ListRow } from '../../../components/ui/ListRow.js';
import { RowActionsMenu } from '../RowActionsMenu.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';
import { DataValue } from '../../../theme.js';

type SpaceFilter = 'all' | 'active' | 'archived';

const matchesFilter = (space: StaffSpace, filter: SpaceFilter) =>
  filter === 'all' ? true : filter === 'archived' ? space.archivedAt !== null : space.archivedAt === null;

const SpaceRow = ({ space }: { space: StaffSpace }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [confirmArchive, setConfirmArchive] = useState(false);
  const isArchived = space.archivedAt !== null;

  const setArchived = useMutation({
    ...actions.archiveSpace,
    onSuccess: async () => {
      setConfirmArchive(false);
      await queryClient.invalidateQueries(actions.spacesInvalidates());
    },
  });

  return (
    <ListRow
      data-testid="space-row"
      cover={<ListCover src={null} name={space.name} />}
      title={space.name}
      secondary={
        <>
          {space.slug} · <DataValue>{space.stats.posts}</DataValue> {t.spacesPanel.postsNoun({ count: space.stats.posts })} ·{' '}
          <DataValue>{space.stats.followers}</DataValue> {t.spacesPanel.followersNoun({ count: space.stats.followers })}
        </>
      }
      status={
        <>
          <Chip
            size="small"
            variant="outlined"
            label={space.visibility === 'members' ? t.spacesPanel.membersOnlyChip : t.spacesPanel.productGatedChip}
          />
          {space.publicReadOnly ? (
            <Chip
              size="small"
              color="info"
              variant="outlined"
              label={t.spacesPanel.publicChip}
              data-testid={`space-public-${space.id}`}
            />
          ) : null}
          {isArchived ? (
            <Chip size="small" color="warning" variant="outlined" label={t.spacesPanel.statusArchived} />
          ) : null}
        </>
      }
      actions={
        <>
          <Button
            size="small"
            variant="text"
            component={Link}
            to={`/panel/spaces/${encodeURIComponent(space.id)}`}
            data-testid={`space-manage-${space.id}`}
          >
            {t.spacesPanel.manage}
          </Button>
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
        </>
      }
    >
      {setArchived.isError ? <Alert severity="error">{localizePanelError(setArchived.error, t)}</Alert> : null}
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
    </ListRow>
  );
};

export const SpacesPanel = () => {
  const t = useTranslations();
  const spaces = useQuery(actions.staffSpaces);
  const [filter, setFilter] = useState<SpaceFilter>('active');

  const all = spaces.data?.spaces ?? [];
  const visible = all.filter((space) => matchesFilter(space, filter));
  const filterLabels: Record<SpaceFilter, string> = {
    all: t.spacesPanel.filterAll,
    active: t.spacesPanel.filterActive,
    archived: t.spacesPanel.filterArchived,
  };

  const addSpace = (
    <Button component={Link} to="/panel/spaces/new" variant="contained">
      + {t.common.add}
    </Button>
  );

  return (
    <PanelPage width="studio" title={t.sections.spaces}>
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
          actions: addSpace,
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
                  + {t.common.add}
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
        {visible.map((space) => (
          <SpaceRow key={space.id} space={space} />
        ))}
      </PanelListSection>
    </PanelPage>
  );
};
