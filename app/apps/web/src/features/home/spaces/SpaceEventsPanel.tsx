import { useState } from 'react';
import { Alert, Button, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';

import type { PublicSpaceEvent } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { PanelPage, StatusView } from '../../../components/layout/index.js';
import { PanelListSection } from '../../../components/layout/PanelListSection.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { FilterChips } from '../../../components/ui/FilterChips.js';
import { ListRow } from '../../../components/ui/ListRow.js';
import { RowActionsMenu } from '../RowActionsMenu.js';
import { localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatDateTime } from '../../../lib/format.js';
import { DataValue } from '../../../theme.js';
import { PanelBackLink } from '../PanelBackLink.js';

type EventScope = 'upcoming' | 'past';

const PAGE_SIZE = 20;

const EventRow = ({ spaceId, event }: { spaceId: string; event: PublicSpaceEvent }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const queryClient = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const remove = useMutation({
    ...actions.deleteEvent,
    onSuccess: async () => {
      setConfirmDelete(false);
      await queryClient.invalidateQueries(actions.eventsInvalidates());
    },
  });

  return (
    <ListRow
      data-testid={`panel-event-${event.id}`}
      title={event.title}
      secondary={
        <>
          <time dateTime={event.startsAt}>{formatDateTime(event.startsAt, language)}</time> ·{' '}
          <DataValue>{event.goingCount}</DataValue> {t.events.rsvpGoing} ·{' '}
          <DataValue>{event.notGoingCount}</DataValue> {t.events.rsvpNotGoing}
          {event.location === null ? null : ` · ${event.location}`}
        </>
      }
      actions={
        <>
          <Button
            size="small"
            variant="text"
            component={Link}
            to={`/panel/spaces/${encodeURIComponent(spaceId)}/events/${encodeURIComponent(event.id)}`}
            data-testid={`panel-event-edit-${event.id}`}
          >
            {t.events.edit}
          </Button>
          <RowActionsMenu
            label={t.common.rowActions({ name: event.title })}
            data-testid={`panel-event-actions-${event.id}`}
            actions={[
              {
                label: t.common.remove,
                destructive: true,
                onSelect: () => setConfirmDelete(true),
                'data-testid': `panel-event-delete-${event.id}`,
              },
            ]}
          />
        </>
      }
    >
      {remove.isError ? <Alert severity="error">{localizePanelError(remove.error, t)}</Alert> : null}

      <ConfirmDialog
        open={confirmDelete}
        title={t.events.deleteConfirmTitle}
        body={<Typography variant="body1">{t.events.deleteConfirmBody}</Typography>}
        confirmLabel={t.events.deleteEvent}
        cancelLabel={t.common.cancel}
        pending={remove.isPending}
        onConfirm={() => remove.mutate({ eventId: event.id })}
        onClose={() => setConfirmDelete(false)}
        confirmTestId={`panel-event-delete-confirm-${event.id}`}
      />
    </ListRow>
  );
};

export const SpaceEventsPanel = ({ spaceId }: { spaceId: string }) => {
  const t = useTranslations();
  const [scope, setScope] = useState<EventScope>('upcoming');
  const spaces = useQuery(actions.staffSpaces);
  const events = useQuery({
    ...actions.spaceEvents({ spaceId, scope, limit: PAGE_SIZE }),
    placeholderData: (previous) => previous,
  });

  const space = spaces.data?.spaces.find((candidate) => candidate.id === spaceId);
  const listed = events.data?.events ?? [];
  const scopeLabels: Record<EventScope, string> = {
    upcoming: t.events.upcoming,
    past: t.events.past,
  };

  return (
    <PanelPage
      width="studio"
      title={t.events.panelTitle}
      description={space?.name}
      backTo={<PanelBackLink to="/panel/spaces">{t.spacesPanel.allSpaces}</PanelBackLink>}
    >
      <PanelListSection
        toolbar={{
          filters: (
            <FilterChips
              label={t.events.sectionTitle}
              value={scope}
              onChange={setScope}
              options={(['upcoming', 'past'] as const).map((value) => ({
                value,
                label: scopeLabels[value],
                'data-testid': `panel-events-scope-${value}`,
              }))}
            />
          ),
          actions: (
            <Button
              component={Link}
              to={`/panel/spaces/${encodeURIComponent(spaceId)}/events/new`}
              variant="contained"
              data-testid="panel-event-new"
            >
              + {t.events.newEvent}
            </Button>
          ),
        }}
        status={
          events.isPending
            ? { kind: 'loading', label: t.events.loading }
            : events.isError
              ? {
                  kind: 'error',
                  message: localizePanelError(events.error, t),
                  retry: { label: t.common.retry, onRetry: () => void events.refetch() },
                }
              : undefined
        }
        isEmpty={false}
        empty={null}
        noMatches={
          events.isSuccess && listed.length === 0 ? (
            <StatusView
              surface={false}
              state={{
                kind: 'empty',
                title: t.events.panelEmpty,
                body: t.events.panelEmptyHint,
                action: (
                  <Button component={Link} to={`/panel/spaces/${encodeURIComponent(spaceId)}/events/new`}>
                    + {t.events.newEvent}
                  </Button>
                ),
              }}
              data-testid="panel-events-empty"
            />
          ) : undefined
        }
      >
        {listed.map((event) => (
          <EventRow key={event.id} spaceId={spaceId} event={event} />
        ))}
      </PanelListSection>
    </PanelPage>
  );
};
