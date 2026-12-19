import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';

import { LedgerHeader } from '../../theme.js';
import { usePageDocumentTitle } from './document-title.js';
import { BrandLoader } from './BrandLoader.js';
import { StatusView, type PageState } from './StatusView.js';
import { PAGE_WIDTH } from './widths.js';

interface PanelPageProps {
  /** Quiet h1 (decision D1): title + optional description, no eyebrow. */
  title: ReactNode;
  documentTitle?: string;
  description?: ReactNode;
  /** Primary action, top-right; wraps under the title on narrow viewports. */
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
  const statusOnly = state !== undefined && state.kind !== 'ready';

  return (
    <Box data-testid={testId} sx={{ width: '100%', maxWidth: width === 'panel' || width === 'detail' ? PAGE_WIDTH[width] : PAGE_WIDTH.studio, mx: 'auto' }}>
      <LedgerHeader component="header" sx={{ pb: '1rem', mb: '1.5rem' }}>
        {backTo !== undefined && <Box sx={{ mb: '0.75rem' }}>{backTo}</Box>}
        <Stack
          direction="row"
          useFlexGap
          sx={{ flexWrap: 'wrap', alignItems: 'center', columnGap: '1rem', rowGap: '0.75rem' }}
        >
          <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
            <Typography variant="h1">{title}</Typography>
            {description !== undefined && (
              <Typography variant="body1" color="text.secondary" sx={{ mt: '0.35rem' }}>
                {description}
              </Typography>
            )}
          </Box>
          {action !== undefined && (
            <Box sx={{ flexShrink: 0, maxWidth: '100%', '& .MuiButtonBase-root': { minHeight: '44px' } }}>{action}</Box>
          )}
        </Stack>
      </LedgerHeader>
      <Stack useFlexGap sx={{ rowGap: '1.5rem' }}>
        {state?.kind === 'loading' ? (
          <BrandLoader scope="container" caption={state.label} />
        ) : statusOnly ? (
          <StatusView state={state} />
        ) : children}
      </Stack>
    </Box>
  );
};
