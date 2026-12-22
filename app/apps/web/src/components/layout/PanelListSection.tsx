import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/material';

import { PanelListCard, PanelListFooter, PanelListMessage, PanelListToolbar } from '../../theme.js';
import { StatusView, type PageState } from './StatusView.js';

interface PanelListToolbarSlots {
  search?: ReactNode | undefined;
  filters?: ReactNode | undefined;
  actions?: ReactNode | undefined;
}

interface PanelListSectionProps {
  title?: ReactNode;
  toolbar?: PanelListToolbarSlots;
  pagination?: ReactNode | undefined;
  status?: PageState | undefined;
  isEmpty: boolean;
  empty: ReactNode;
  noMatches?: ReactNode | undefined;
  children?: ReactNode;
  'data-testid'?: string;
}

const hasToolbar = (toolbar: PanelListToolbarSlots | undefined): toolbar is PanelListToolbarSlots =>
  toolbar !== undefined && (toolbar.search !== undefined || toolbar.filters !== undefined || toolbar.actions !== undefined);

export const PanelListSection = ({
  title,
  toolbar,
  pagination,
  status,
  isEmpty,
  empty,
  noMatches,
  children,
  'data-testid': testId,
}: PanelListSectionProps) => {
  const blocked = status !== undefined && status.kind !== 'ready';
  return (
    <Box component="section" data-testid={testId}>
      {title !== undefined && (
        <Typography variant="h2" component="h2" sx={{ mb: '0.75rem' }}>
          {title}
        </Typography>
      )}
      <PanelListCard>
        {hasToolbar(toolbar) && (
          <PanelListToolbar>
            {toolbar.search !== undefined && <Box className="PanelList-search">{toolbar.search}</Box>}
            {toolbar.filters}
            {toolbar.actions !== undefined && <Box className="PanelList-actions">{toolbar.actions}</Box>}
          </PanelListToolbar>
        )}
        {blocked ? (
          <PanelListMessage><StatusView state={status} surface={false} /></PanelListMessage>
        ) : isEmpty ? (
          <PanelListMessage>{empty}</PanelListMessage>
        ) : noMatches === undefined ? <div>{children}</div> : (
          <PanelListMessage>{noMatches}</PanelListMessage>
        )}
        {!blocked && !isEmpty && pagination !== undefined && <PanelListFooter>{pagination}</PanelListFooter>}
      </PanelListCard>
    </Box>
  );
};
