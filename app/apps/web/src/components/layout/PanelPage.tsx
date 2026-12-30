import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';

import { PanelPageHeader } from '../../theme.js';
import { usePageDocumentTitle } from './document-title.js';
import { BrandLoader } from './BrandLoader.js';
import { ClaimedPageTabs, usePageTabs } from './page-tabs.js';
import { StatusView, type PageState } from './StatusView.js';
import { PAGE_WIDTH } from './widths.js';

interface PanelPageProps {
  title: ReactNode;
  documentTitle?: string;
  description?: ReactNode;
  action?: ReactNode;
  backTo?: ReactNode;
  width?: 'panel' | 'detail' | 'wide' | 'studio';
  state?: PageState;
  children?: ReactNode;
  'data-testid'?: string;
}

export const PanelPage = ({
  title,
  documentTitle,
  description,
  action,
  backTo,
  width = 'panel',
  state,
  children,
  'data-testid': testId,
}: PanelPageProps) => {
  usePageDocumentTitle(documentTitle ?? title, true);
  const tabs = usePageTabs();
  const statusOnly = state !== undefined && state.kind !== 'ready';

  return (
    <Box data-testid={testId} sx={{ width: '100%', maxWidth: width === 'panel' ? PAGE_WIDTH.panel : PAGE_WIDTH.studio, mx: 'auto' }}>
      {backTo !== undefined && <Box sx={{ mb: '0.75rem' }}>{backTo}</Box>}
      <PanelPageHeader component="header">
        <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
          <Typography variant="h1">{title}</Typography>
          {description !== undefined && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: '2px' }}>
              {description}
            </Typography>
          )}
        </Box>
        {action !== undefined && (
          <Box sx={{ flexShrink: 0, maxWidth: '100%', '& .MuiButton-root': { minHeight: { xs: '44px', md: '36px' } } }}>{action}</Box>
        )}
      </PanelPageHeader>
      {tabs}
      <ClaimedPageTabs>
        <Stack useFlexGap sx={{ rowGap: '1.5rem' }}>
          {state?.kind === 'loading' ? (
            <BrandLoader scope="container" caption={state.label} />
          ) : statusOnly ? (
            <StatusView state={state} />
          ) : children}
        </Stack>
      </ClaimedPageTabs>
    </Box>
  );
};
