import type { ReactNode } from 'react';
import { Box, Stack } from '@mui/material';

import { ListCoverRoot, ListRowRoot, ListRowSecondary, ListRowTitle } from '../../theme.js';

export const ListCover = ({ src, name }: { src: string | null; name: string }) => (
  <ListCoverRoot aria-hidden>
    {src === null ? name.trim().charAt(0).toLocaleUpperCase() : <img src={src} alt="" loading="lazy" />}
  </ListCoverRoot>
);

interface ListRowProps {
  title: ReactNode;
  titleTag?: 'h2' | 'h3' | 'p';
  cover?: ReactNode | undefined;
  secondary?: ReactNode | undefined;
  status?: ReactNode | undefined;
  actions?: ReactNode | undefined;
  children?: ReactNode | undefined;
  'data-testid'?: string | undefined;
}

export const ListRow = ({
  title,
  titleTag = 'h2',
  cover,
  secondary,
  status,
  actions,
  children,
  'data-testid': testId,
}: ListRowProps) => (
  <ListRowRoot twoLine={secondary !== undefined} data-testid={testId}>
    {cover}
    <Box sx={{ flex: '1 1 12rem', minWidth: 0 }}>
      <ListRowTitle component={titleTag}>{title}</ListRowTitle>
      {secondary === undefined ? null : <ListRowSecondary component="p">{secondary}</ListRowSecondary>}
      {children}
    </Box>
    {status === undefined ? null : (
      <Stack direction="row" useFlexGap sx={{ flexShrink: 0, gap: '6px', alignItems: 'center' }}>
        {status}
      </Stack>
    )}
    {actions === undefined ? null : (
      <Stack direction="row" useFlexGap sx={{ flexShrink: 0, gap: '4px', alignItems: 'center' }}>
        {actions}
      </Stack>
    )}
  </ListRowRoot>
);
