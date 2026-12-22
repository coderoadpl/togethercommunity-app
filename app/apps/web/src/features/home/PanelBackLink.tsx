import type { MouseEvent, ReactNode } from 'react';
import { Link as MuiLink } from '@mui/material';
import { createLink, Link } from '@tanstack/react-router';

export const PanelTextLink = createLink(MuiLink);

export const PanelBackLink = ({
  to,
  hash,
  children,
  onClick,
}: {
  to: string;
  hash?: string;
  children: ReactNode;
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
}) => <MuiLink component={Link} to={to} {...(hash === undefined ? {} : { hash })} onClick={onClick}>{children}</MuiLink>;
