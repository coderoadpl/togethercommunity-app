import { alpha, styled } from '@mui/material/styles';
import { SimpleTreeView } from '@mui/x-tree-view/SimpleTreeView';
import { TreeItem, TreeItemContent } from '@mui/x-tree-view/TreeItem';

import { COURSE_TREE_SCROLL_PADDING_REM } from './theme.js';

const MODULE_HEADER_HEIGHT_PX = 46;

const opaqueTint = (tint: string) => `linear-gradient(${tint}, ${tint})`;

export const CourseTreeRoot = styled(SimpleTreeView)({
  paddingTop: `${COURSE_TREE_SCROLL_PADDING_REM}rem`,
});

export const CourseTreeItemContent = styled(TreeItemContent)<{ to?: string | undefined }>({
  color: 'inherit',
  textDecoration: 'none',
});

export const CourseTreeItem = styled(TreeItem, {
  shouldForwardProp: (prop) => prop !== 'kind',
})<{ kind: 'module' | 'chapter' | 'lesson' }>(({ theme, kind }) => ({
  ...(kind === 'module' ? {} : { scrollMarginTop: MODULE_HEADER_HEIGHT_PX }),
  '& > .MuiTreeItem-content': {
    width: '100%',
    margin: 0,
    borderRadius: 0,
    overflow: 'hidden',
    paddingRight: '0.75rem',
    paddingLeft: 'calc(0.75rem + 0.65rem * var(--TreeView-itemDepth))',
    paddingTop: kind === 'module' ? '0.5rem' : kind === 'chapter' ? '0.45rem' : '0.4rem',
    paddingBottom: kind === 'module' ? '0.5rem' : kind === 'chapter' ? '0.45rem' : '0.4rem',
    minHeight: kind === 'module' ? MODULE_HEADER_HEIGHT_PX : 44,
    gap: '0.4rem',
    '&[data-focused]': {
      ...(kind === 'module' ? {
        backgroundColor: theme.palette.background.paper,
        backgroundImage: opaqueTint(theme.palette.action.focus),
      } : {}),
      boxShadow: `inset 0 0 0 2px ${theme.focusRing ?? theme.palette.primary.main}`,
    },
    '&[data-selected]': {
      backgroundColor: alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity),
      '&[data-focused]': {
        backgroundColor: alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity + theme.palette.action.focusOpacity),
      },
      '&:hover': {
        backgroundColor: alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity + theme.palette.action.hoverOpacity),
        '@media (hover: none)': {
          backgroundColor: alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity),
        },
      },
    },
    ...(kind === 'module' ? {
      position: 'sticky',
      top: 0,
      zIndex: 1,
      backgroundColor: theme.palette.background.paper,
      '&:hover': {
        backgroundColor: theme.palette.background.paper,
        backgroundImage: opaqueTint(theme.palette.action.hover),
      },
    } : {}),
    ...(kind === 'lesson' ? {
      '& > .MuiTreeItem-iconContainer': { display: 'none' },
      '&[data-disabled]': { opacity: 0.6 },
    } : {}),
    '& > .MuiTreeItem-label': {
      display: 'flex',
      alignItems: 'center',
      gap: '0.35rem',
    },
  },
}));
