import type { ReactNode } from 'react';
import { Chip } from '@mui/material';

import type { CampaignStatus } from '#core/domain/index.js';

import { ListRow } from '../../../components/ui/ListRow.js';

const statusColor: Record<CampaignStatus, 'default' | 'info' | 'primary' | 'warning' | 'error' | 'success'> = {
  draft: 'default',
  scheduled: 'info',
  running: 'primary',
  paused: 'warning',
  cancelled: 'error',
  finished: 'success',
};

export const CampaignStatusChip = ({ status, label }: { status: CampaignStatus; label: string }) => (
  <Chip size="small" color={statusColor[status]} variant="outlined" label={label} />
);

export const MarketingSummaryRow = ({
  title,
  chips,
  summary,
  date,
  actions,
  children,
  testId,
}: {
  title: ReactNode;
  chips?: ReactNode;
  summary?: ReactNode;
  date?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  testId?: string;
}) => (
  <ListRow
    data-testid={testId}
    title={title}
    secondary={summary === undefined && date === undefined ? undefined : (
      <>
        {summary === undefined ? null : <span>{summary}</span>}
        {summary !== undefined && date !== undefined ? ' · ' : null}
        {date === undefined ? null : <span>{date}</span>}
      </>
    )}
    status={chips}
    actions={actions}
  >
    {children}
  </ListRow>
);
