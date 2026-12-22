import { useId, useRef, useState, type ReactNode } from 'react';
import { IconButton, Menu, MenuItem } from '@mui/material';
import { Link } from '@tanstack/react-router';

import { DestructiveMenuItem, OutlineIcon } from '../../theme.js';

type RowAction = {
  label: ReactNode;
  disabled?: boolean;
  destructive?: boolean;
  'data-testid'?: string;
} & ({ to: string; onSelect?: never } | { onSelect: () => void; to?: never });

interface RowActionsMenuProps {
  label: string;
  actions: readonly (RowAction | false | null)[];
  'data-testid'?: string;
}

export const RowActionsMenu = ({ label, actions, 'data-testid': testId }: RowActionsMenuProps) => {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const pending = useRef<(() => void) | null>(null);
  const menuId = useId();
  const items = actions.filter((action): action is RowAction => action !== false && action !== null);
  if (items.length === 0) return null;

  return (
    <>
      <IconButton
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-controls={anchor === null ? undefined : menuId}
        onClick={(event) => setAnchor(event.currentTarget)}
        data-testid={testId}
        sx={{ minWidth: { md: 32 }, minHeight: { md: 32 } }}
      >
        <OutlineIcon aria-hidden viewBox="0 0 24 24">
          <path d="M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM19 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM5 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z" />
        </OutlineIcon>
      </IconButton>
      <Menu
        anchorEl={anchor}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{
          list: { id: menuId },
          transition: {
            // A dialog opened from the menu must capture the trigger, not the unmounting item, as its focus-return target.
            onExited: () => {
              const run = pending.current;
              pending.current = null;
              run?.();
            },
          },
        }}
      >
        {items.map((action, index) => {
          const ActionItem = action.destructive === true ? DestructiveMenuItem : MenuItem;
          return action.to === undefined ? (
            <ActionItem
              key={index}
              disabled={action.disabled}
              data-testid={action['data-testid']}
              onClick={() => {
                pending.current = action.onSelect;
                setAnchor(null);
              }}
            >
              {action.label}
            </ActionItem>
          ) : (
            <MenuItem
              key={index}
              component={Link}
              to={action.to}
              disabled={action.disabled}
              data-testid={action['data-testid']}
              onClick={() => setAnchor(null)}
            >
              {action.label}
            </MenuItem>
          );
        })}
      </Menu>
    </>
  );
};
