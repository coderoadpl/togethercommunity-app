import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ConfirmDialog } from '../../components/ui/ConfirmDialog.js';
import { RowActionsMenu } from './RowActionsMenu.js';

const RowWithDialog = () => {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <RowActionsMenu
        label="Actions: Intro lesson"
        actions={[
          { label: 'Duplicate', onSelect: vi.fn() },
          { label: 'Delete', destructive: true, onSelect: () => setConfirming(true), 'data-testid': 'delete' },
        ]}
      />
      <ConfirmDialog
        open={confirming}
        title="Delete lesson?"
        body={<p>This cannot be undone.</p>}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        onConfirm={() => setConfirming(false)}
        onClose={() => setConfirming(false)}
      />
    </>
  );
};

describe('RowActionsMenu', () => {
  it('opens a labelled menu from an icon button', async () => {
    const user = userEvent.setup();
    render(<RowWithDialog />);

    const trigger = screen.getByRole('button', { name: 'Actions: Intro lesson' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await user.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menu')).toHaveAttribute('id', trigger.getAttribute('aria-controls'));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Duplicate', 'Delete']);
  });

  it('runs the action after the menu closes and returns focus to the trigger when its dialog closes', async () => {
    const user = userEvent.setup();
    render(<RowWithDialog />);

    const trigger = screen.getByRole('button', { name: 'Actions: Intro lesson' });
    await user.click(trigger);
    await user.click(screen.getByTestId('delete'));

    const dialog = await screen.findByRole('dialog', { name: 'Delete lesson?' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it('returns focus to the trigger when the menu is dismissed with Escape', async () => {
    const user = userEvent.setup();
    render(<RowWithDialog />);

    const trigger = screen.getByRole('button', { name: 'Actions: Intro lesson' });
    trigger.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('menu')).toBeInTheDocument();
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it('skips hidden actions and renders nothing without any', () => {
    const onSelect = vi.fn();
    const { container } = render(<RowActionsMenu label="Actions" actions={[false, null]} />);
    expect(container).toBeEmptyDOMElement();

    render(<RowActionsMenu label="Actions: Draft" actions={[false, { label: 'Archive', onSelect }]} />);
    expect(screen.getByRole('button', { name: 'Actions: Draft' })).toBeInTheDocument();
  });
});
